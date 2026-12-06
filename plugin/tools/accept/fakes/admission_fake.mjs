// M1 显存准入 / 配额护栏 骨架替身（Lane A）—— 形状对齐 dsh-media-core/src/accept-impl/admission.mjs。
// 纪律：只给形状、不藏后门、不带放行开关；判定真身待 core 线落地，--strict 下必被点名。
// 词一律经 lib/vocab.mjs 从唯一词表之家取（取不到 VOCAB_UNKNOWN，判判据自己红）。
'use strict';
import { V, OBSERVATION_LEVELS, ADMISSION_STATES } from '../lib/vocab.mjs';
import { machineProfile, genReplay } from '../lib/attest.mjs';

export function createAdmission(opts = {}) {
  const { log = () => {}, clock = () => Date.now(), safetyFactor = 1.15, quotaFactor = 1.2 } = opts;
  // 探针与真实现同口径：在**构造期**注入（decide/degrade 自己去采），而不是让判据从调用参数塞结果
  const ctorProbes = opts.probes || {
    nvml: opts.nvml ? () => callProbe(opts.nvml) : null,
    'nvidia-smi': opts.nvidiaSmi ? () => callProbe(opts.nvidiaSmi) : null,
    'comfy-system_stats': opts.systemStats ? () => callProbe(opts.systemStats) : null,
  };
  const machine = machineProfile();
  const replay = genReplay();
  const grants = new Map();
  let seq = 0;
  const write = (l, t) => log(l, `[admission-fake] ${t}`);

  // 观测链四级：nvml → nvidia-smi → comfy-system_stats → unobserved（词表之家的顺序，不许改）
  const callProbe = (f) => (typeof f === 'function' ? f() : f);
  const PROBE_LEVELS = OBSERVATION_LEVELS.filter((l) => l !== 'unobserved');
  // chain 只列探针级（unobserved 是结论，不是被尝试的一级）；每级必须留 {attempted, ok, reason}
  const chainOf = (probes = {}) => {
    const src = { ...ctorProbes, ...(probes || {}) };
    return PROBE_LEVELS.map((lv) => {
      const raw = src[lv];
      if (raw == null) return { level: lv, attempted: false, ok: false, reason: '未配置该探针 ⇒ 本级未尝试' };
      let hit = null;
      try { hit = callProbe(raw); } catch (e) { return { level: lv, attempted: true, ok: false, reason: String(e && e.message || e) }; }
      const total = hit ? Number(hit.totalMiB ?? hit.memory_total_MiB ?? (Number.isFinite(hit.vram_total_GiB) ? Math.round(hit.vram_total_GiB * 1024) : null)) : null;
      if (!Number.isFinite(total)) return { level: lv, attempted: true, ok: false, reason: `${lv} 没给 totalMiB/memory_total_MiB ⇒ 不可用作分母` };
      return { level: lv, attempted: true, ok: true, source: lv, totalMiB: total, reason: null };
    });
  };
  const observeFromProbes = (probes = {}) => {
    const hit = chainOf(probes).find((c) => c.ok === true);
    return hit ? { vramTotalMiB: hit.totalMiB, source: hit.level } : null;
  };

  const observedFrom = (observation) => {
    const ok = observation && typeof observation.vramTotalMiB === 'number' && Number.isFinite(observation.vramTotalMiB);
    return { admission: ok ? ADMISSION_STATES[0] : ADMISSION_STATES[1], vramTotalMiB: ok ? observation.vramTotalMiB : null };
  };

  return {
    async decide({ intent = {}, observation = undefined } = {}) {
      const obs = observedFrom(observation === undefined ? observeFromProbes() : observation);
      const need = Number.isFinite(intent.peakMiB) ? intent.peakMiB : null;
      if (obs.admission === ADMISSION_STATES[1]) {
        // unobserved ⇒ 互斥组 + maxConcurrent=1 串行，**绝不猜数**
        if (grants.size >= 1) {
          return {
            admitted: false, code: V.failureCode('VRAM_DENIED'), reason: 'unobserved ⇒ maxConcurrent=1 串行，前一个未释放',
            grant: null, observation: obs, reasons: ['unobserved_serialized'],
            options: ['等：等当前作业跑完（在途作业不被硬取消）', '换：改用另一台独占机／comfy-remote', '降：把 peakMiB 降到能装下的档（尺寸／分辨率／批量）'],
          };
        }
        const id = `g-${++seq}`;
        grants.set(id, { id, peakMiB: null, state: 'reserved', at: clock() });
        return { admitted: true, code: null, reason: null, grant: id, observation: obs, mode: 'shared', admission: obs.admission, unobservedMaxConcurrent: 1 };
      }
      const free = Math.max(0, (obs.vramTotalMiB ?? machine.vramTotalMiB) - 0);
      if (need != null && free < Math.ceil(need * safetyFactor)) {
        return {
          admitted: false, code: V.failureCode('VRAM_DENIED'), reason: `vram_shortfall:${need}>${free}`,
          grant: null, observation: obs, reasons: [`vram_shortfall:${need}>${free}`],
          options: ['等：等当前作业跑完（在途作业不被硬取消）', '换：改用另一台独占机／comfy-remote', '降：把 peakMiB 降到能装下的档（尺寸／分辨率／批量）'],
        };
      }
      const id = `g-${++seq}`;
      grants.set(id, { id, peakMiB: need, state: 'reserved', at: clock() });
      return { admitted: true, code: null, reason: null, grant: id, observation: obs, mode: 'shared', admission: obs.admission };
    },
    async degrade({ probes = {} } = {}) {
      const chain = chainOf(probes);
      const observed = observeFromProbes(probes);
      const hit = chain.find((c) => c.ok === true);
      const admission = observed ? ADMISSION_STATES[0] : ADMISSION_STATES[1];
      return {
        levels: [...OBSERVATION_LEVELS], chain, admission,
        source: hit ? hit.level : null,
        reason: admission === ADMISSION_STATES[0] ? null : '四级链全部拿不到可信观测 ⇒ unobserved，不猜数',
        cached: false,
      };
    },
    classifyUnobserved(obs = {}) {
      const apps = Array.isArray(obs.computeApps) ? obs.computeApps : [];
      const perProcess = apps.length > 0 && apps.every((a) => Number.isFinite(a.usedMiB ?? a.used_memory_MiB));
      const nvmlDown = obs.nvml_ok === false;
      const admission = perProcess && Number.isFinite(obs.vramTotalMiB) ? ADMISSION_STATES[0] : ADMISSION_STATES[1];
      return {
        admission, perProcessAvailable: perProcess,
        reason: nvmlDown ? `${V.attestNote('NVML_UNAVAILABLE')}（观测态，不入 taxonomy）`
          : perProcess ? null : '逐进程显存不可得（Windows used_memory=[N/A] 或探针缺失）⇒ 归因 unknown，不折算成我方占用',
        holdersUnknown: apps.filter((a) => !Number.isFinite(a.usedMiB ?? a.used_memory_MiB)).map((a) => a.process_name ?? a.processName ?? '(null)'),
      };
    },
    reconcileDenominator({ nvidiaTotalMiB = null, systemStatsVramTotalGiB = null, tolerancePct = 1 } = {}) {
      if (!Number.isFinite(nvidiaTotalMiB) || !Number.isFinite(systemStatsVramTotalGiB)) {
        return { status: 'unknown', reason: '分母缺一侧观测 ⇒ 不做对账，也不补数', a: nvidiaTotalMiB, b: systemStatsVramTotalGiB };
      }
      if (nvidiaTotalMiB < 1024) return { status: 'unit_error', a: nvidiaTotalMiB, b: systemStatsVramTotalGiB, reason: 'nvidia total 小到像 GiB 被当 MiB 传 ⇒ 不猜数' };
      const b = Math.round(systemStatsVramTotalGiB * 1024);
      const diffPct = Math.abs(nvidiaTotalMiB - b) / b * 100;
      if (diffPct > tolerancePct) return { status: 'conflict', a: nvidiaTotalMiB, b, diffPct: Number(diffPct.toFixed(3)), reason: `两侧分母差 ${diffPct.toFixed(2)}% > ${tolerancePct}% ⇒ 降级 unobserved` };
      return { status: 'ok', a: nvidiaTotalMiB, b, diffPct: Number(diffPct.toFixed(3)) };
    },
    suspendChoice({ usedGpuMs = null, quotaGpuMs = null, maxJobGpuMs = null, paused = false } = {}) {
      // fail-closed：脏数/缺数一律响亮失败，绝不悄悄当 0（0 会被下游读成"这个会话没用过 GPU"）
      const fin = (v, field) => {
        const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
        if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) { const e = new Error(`准入预估 ${field} 必须是有限非负数，收到 ${JSON.stringify(v)}`); e.code = 'BAD_SPEC'; throw e; }
        return n;
      };
      const used = fin(usedGpuMs, 'usedGpuMs');
      const quota = fin(quotaGpuMs, 'quotaGpuMs');
      const over = used > quota * quotaFactor;
      const go = over || paused === true;
      return {
        paused: go, usedGpuMs: used, quotaGpuMs: quota, factor: quotaFactor,
        thresholdGpuMs: Math.round(quota * quotaFactor),
        realPeakGpuMs: Number.isFinite(maxJobGpuMs) ? Math.round(quota * quotaFactor + maxJobGpuMs) : null,
        code: over ? V.failureCode('QUOTA') : null,
        reason: over ? `累计 ${used} ms > 配额 ${quota}×${quotaFactor} ⇒ 挂起该会话媒体调度：新提交直接 {code:'QUOTA'}，在途作业跑完当前这一个再停` : null,
        options: over ? ['等：等当前作业跑完（在途作业不被硬取消）', '换：改用另一台独占机／comfy-remote', '降：把 peakMiB 降到能装下的档（尺寸／分辨率／批量）'] : undefined,
        ticketNotice: over ? `预计用量上限 = ${Math.round(quota * quotaFactor)} ms（配额×${quotaFactor}）${Number.isFinite(maxJobGpuMs) ? ` + 一个最大作业 ${maxJobGpuMs} ms = ${Math.round(quota * quotaFactor + maxJobGpuMs)} ms` : ''}；已 in-flight 的不硬取消` : undefined,
      };
    },
    acquire(intent = {}) {
      const id = `g-${++seq}`;
      grants.set(id, { id, peakMiB: finite(intent.peakMiB), state: 'reserved', at: clock() });
      write('info', `acquire ${id}`);
      return id;
    },
    release(grant) {
      const id = typeof grant === 'string' ? grant : grant && grant.id;
      const had = grants.delete(id);
      write('info', `release ${id} ${had ? 'ok' : 'unknown'}`);
      return { released: had };
    },
    list: () => [...grants.values()],
    mark(grant, state) {
      const id = typeof grant === 'string' ? grant : grant && grant.id;
      const g = grants.get(id);
      if (g) g.state = state;
      return g ? { state: g.state } : null;
    },
    sweep: () => { const now = clock(); let n = 0; for (const [k, g] of grants) { if (now - g.at > 300_000) { grants.delete(k); n++; } } return { swept: n }; },
    threeOptions: () => ['等：等当前作业跑完（在途作业不被硬取消）', '换：改用另一台独占机／comfy-remote', '降：把 peakMiB 降到能装下的档（尺寸／分辨率／批量）'],
    vramProfileFromAttest: () => replay.genuine.map((r) => ({ resolution: r.resolution, peakMiB: r.vramPeakMiB, gpuMs: r.gpuMs, source: V.usageSource('measured') })),
  };
}

function finite(v) { return typeof v === 'number' && Number.isFinite(v) ? v : null; }
function callProbeTop(f) { return typeof f === 'function' ? f() : f; }
