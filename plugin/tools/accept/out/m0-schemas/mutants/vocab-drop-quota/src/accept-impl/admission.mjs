/**
 * `createAdmission` —— 显存准入 + 配额护栏的验收实现（契约槽位 `admission`，
 * 判据侧 `tools/accept/lib/contract.mjs` 要求：factory `createAdmission`，
 * 方法 `decide / degrade / classifyUnobserved / reconcileDenominator / suspendChoice / acquire / release`）。
 *
 * 这里**只做装配与转调**，实现都在 core 侧我名下：
 *  · `src/admission/observe.mjs`   四级降级 + 分母对账 + "未知就是未知"
 *  · `src/admission/estimate.mjs`  数值收口(NaN) / usage.source / 1.2× 护栏 / 账本事件数机判
 *  · `src/core/admission.mjs`      grant 状态机（`reserved→submitting→running→released`）+ 悲观扣水位
 * 验收实现不许自带第二份逻辑（同 M0-14 工具面那条纪律）。
 */
import { collectObservation, reconcileDenominator, assertNoGuesswork, OBSERVATION_LEVELS } from '../admission/observe.mjs';
import {
  finiteOrNull, requireFinite, usageRecord, vramProfileFromAttest, assertProfileHonest,
  evaluateQuotaGuardrail, assertChargeAccounting, threeOptions,
} from '../admission/estimate.mjs';
import { createCompute } from '../core/admission.mjs';

export const ADMISSION_METHODS = Object.freeze(['decide', 'degrade', 'classifyUnobserved', 'reconcileDenominator', 'suspendChoice', 'acquire', 'release']);

/**
 * @param {object} deps
 * @param {() => Promise<any>|any} [deps.nvml]         NVML 探针
 * @param {() => Promise<any>|any} [deps.nvidiaSmi]    `nvidia-smi` 探针
 * @param {() => Promise<any>|any} [deps.systemStats]  ComfyUI `/system_stats`
 * @param {() => Promise<any>|any} [deps.studioSystem] Studio `/api/system`
 * @param {()=>number} [deps.clock]
 * @param {(body:any)=>any} [deps.appendStat]
 * @param {object} [deps.config]  `{safetyFactor, grantTtlMs, unobservedMaxConcurrent, quotaFactor, ...}`
 * @param {(level:string, text:string)=>void} [deps.log]
 */
export function createAdmission(deps = {}) {
  const clock = deps.clock ?? (() => Date.now());
  const log = deps.log ?? (() => {});
  const compute = createCompute({ clock, appendStat: deps.appendStat, config: deps.config ?? {}, log });
  const attemptState = { counts: {}, at: {} };          // 防风暴闸门状态：一个 admission 实例一套
  const cache = { lastGood: null };
  const cfg = { quotaFactor: 1.2, denominatorTolerancePct: 1, ...(deps.config ?? {}) };

  const collect = async (opts = {}) => {
    const obs = await collectObservation({
      nvml: deps.nvml, nvidiaSmi: deps.nvidiaSmi, systemStats: deps.systemStats, studioSystem: deps.studioSystem,
      now: opts.now ?? clock(), retryAfterMs: opts.retryAfterMs ?? cfg.retryAfterMs ?? 15_000,
      attemptState, cache,
    });
    assertNoGuesswork(obs);                              // 任何一级结论都要过"不许倒推/不许把未知当 0"
    return obs;
  };

  /** 观测 → `createCompute.setSnapshot()` 需要的 devices[]（分母对账不过 ⇒ 降级 unobserved）。 */
  const toDevices = (obs) => {
    const rec = obs.admission === 'observed'
      ? reconcileDenominator({ nvidiaTotalMiB: obs.vramTotalMiB, systemStatsVramTotalGiB: obs.systemStatsVramTotalGiB, tolerancePct: cfg.denominatorTolerancePct })
      : { status: 'unknown' };
    const observed = obs.admission === 'observed' && !['conflict', 'unit_error'].includes(rec.status);
    return [{
      device: obs.device ?? 'cuda:0',
      vramTotalMiB: observed ? obs.vramTotalMiB : null,
      vramUsedMiB: observed ? obs.vramUsedMiB : null,
      vramFreeMiB: observed ? obs.vramFreeMiB : null,
      mode: deps.mode ?? 'shared',
      admission: observed ? 'observed' : 'unobserved',
      holders: obs.holders ?? [],
      observation: { source: obs.source, sourceKind: obs.sourceKind ?? null, chain: obs.chain, cached: !!obs.cached, denominator: rec },
      invariants: { perProcessAvailable: !!obs.perProcessAvailable, denominatorStatus: rec.status, denominatorConflict: ['conflict', 'unit_error'].includes(rec.status) ? rec : null },
    }];
  };

  return {
    /**
     * 一次完整准入：采集观测 → 对账分母 → 灌快照 → 悲观扣水位。
     * @returns {Promise<{admitted:boolean, code:string|null, reason:string|null, grant:any, observation:any, options?:string[]}>}
     */
    async decide(intent = {}) {
      let obs;
      try {
        obs = await collect({ now: intent.now });
      } catch (e) {
        // 观测本身违规 ⇒ 响亮失败，不"降级放行"（静默降级就是另一种猜数）
        return { admitted: false, code: 'BAD_SPEC', reason: String(e?.message || e), grant: null, observation: null };
      }
      const devices = toDevices(obs);
      compute.setSnapshot(devices);
      if (devices[0].invariants.denominatorStatus === 'conflict' || devices[0].invariants.denominatorStatus === 'unit_error') {
        log('warn', `分母对账不过 ⇒ 本轮按 unobserved 串行：${devices[0].invariants.denominatorConflict?.reason}`);
      }
      try {
        const grant = compute.reserve({ ...intent, peakMiB: finiteOrNull(intent.peakMiB, { min: 1 }) });
        return { admitted: true, code: null, reason: null, grant, observation: obs, mode: devices[0].mode, admission: devices[0].admission };
      } catch (e) {
        return {
          admitted: false, code: e?.code || 'VRAM_DENIED', reason: String(e?.message || e),
          grant: null, observation: obs, options: e?.options ?? threeOptions(), reasons: e?.reasons ?? null,
        };
      }
    },
    /** 显式降级：交出四级链与"为什么降级"，不返回猜的数（面板/工具面显示"未观测"就吃这个）。 */
    async degrade(opts = {}) {
      const obs = await collect(opts);
      return {
        levels: OBSERVATION_LEVELS,
        chain: obs.chain,
        admission: obs.admission,
        source: obs.source,
        reason: obs.admission === 'observed' ? null : obs.note,
        cached: !!obs.cached,
      };
    },
    /** 「未知就是未知」的分类：拿不到逐进程显存/探针不可用 ⇒ unobserved，绝不折算成我方占用。 */
    classifyUnobserved(obs = {}) {
      const perProcess = Array.isArray(obs.computeApps) && obs.computeApps.length > 0 && obs.computeApps.every((a) => finiteOrNull(a.usedMiB ?? a.used_memory_MiB) != null);
      const nvmlDown = obs.nvml_ok === false || /Failed to initialize/i.test(String(obs.error || obs.reason || ''));
      return {
        admission: obs.admission ?? (perProcess && obs.vramTotalMiB != null ? 'observed' : 'unobserved'),
        perProcessAvailable: perProcess,
        reason: nvmlDown ? 'NVML_UNAVAILABLE（观测态，不入 taxonomy）' : perProcess ? null : '逐进程显存不可得（Windows used_memory=[N/A] 或探针缺失）⇒ 归因 unknown，不折算成我方占用',
        // holders 缺省时从 computeApps 现场归一（判据/宿主常常只给原始 compute_apps）
      holdersUnknown: (obs.holders?.length ? obs.holders : (obs.computeApps || []).map((a) => ({ processName: a.process_name ?? a.processName ?? a, miB: a.usedMiB ?? a.used_memory_MiB ?? a.memoryUsed })))
        .filter((h) => finiteOrNull(h.miB) == null).map((h) => h.processName ?? h.pid ?? '(null)'),
      };
    },
    /** 分母对账（nvidia-smi MiB vs ComfyUI GiB，>1% 不猜数；GiB 当 MiB 的单位陷阱也在这里判）。 */
    reconcileDenominator,
    /** 1.2× 挂起 + 三选一（§2.10）：新提交直接 `{code:'QUOTA'}`，在途不 hard cancel。 */
    suspendChoice({ usedGpuMs, quotaGpuMs, maxJobGpuMs, paused } = {}) {
      return evaluateQuotaGuardrail({ usedGpuMs, quotaGpuMs, maxJobGpuMs, paused, factor: cfg.quotaFactor });
    },
    /** 已灌过快照后的显式扣水位（判据要单测 grant 状态机时用这条）。 */
    acquire(intent = {}) { return compute.reserve(intent); },
    /** `finally` 语义的唯一出口：失败/异常/取消都必须走到这里（TTL 只兜崩溃）。 */
    release(grant) { compute.release(grant); },

    /* ── 供判据/宿主复用的附带面（契约只要求上面七个，多给不违规） ───────── */
    compute,
    usageRecord,
    vramProfileFromAttest,
    assertProfileHonest,
    assertChargeAccounting,
    assertNoGuesswork,
    requireFinite,
    mark: (grant, state) => compute.mark(grant, state),
    sweep: () => compute.sweep(),
    list: () => compute.list(),
    threeOptions,
  };
}

export { collectObservation, reconcileDenominator, assertNoGuesswork, OBSERVATION_LEVELS } from '../admission/observe.mjs';
export * from '../admission/estimate.mjs';
