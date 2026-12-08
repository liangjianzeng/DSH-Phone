// 显存/算力准入（§2.9 · 对齐主方案 §12.4）：两态准入 + grant 状态机 + 观测四级降级 + 归因。
// ────────────────────────────────────────────────────────────────────────────
// 四条不许漂的口径（全部来自实测，不是风格）：
//   ① **观测四级降级**：`/system_stats` → Studio `/api/system` → `nvidia-smi --query-gpu` → 全不可用
//      ⇒ `admission:'unobserved'`，准入退化为"互斥组 + maxConcurrent=1 串行"，**绝不猜数**；
//      本机 `:8188` 是 `0.46.0-fake`，它报的任何显存数**不可用作准入依据**（⇒ usableForAdmission:false）。
//   ② **归因**：`--query-compute-apps` → 与 `media_runs` 的 PID 对账 → 对不上标 `foreign` → 拿不到 PID
//      退化为按端口反查 → 再拿不到只报总量 + `attribution:'unknown'`。**外来占用绝不记到自家服务头上**
//      （会误导抢占审批），Windows `used_memory=[N/A]` 一律 `miB:null + attribution:'unknown'`，
//      **禁止按进程数均分**。
//   ③ **`submitting` 串行**：`reserve` 同步扣水位，`submitting` 期间同 device 的其它 reserve 被串行；
//      提交失败/异常一律走 `release`（finally 语义 + owner 析构兜底）。grant 带 TTL，心跳断了自己过期，
//      防预留泄漏锁死卡。
//   ④ **共享机上预留 ≠ 安全**：ComfyUI 默认零鉴权，邻居可直接 `POST /prompt`，我们的 grant 对他无约束力
//      ⇒ 共享机只给"悲观预留 + 熔断"，面板必须这么写；独占机（全部引擎 managed 且 observationOnly:false）
//      才是强制准入：无 grant 不许提交。
'use strict';
import { err } from './errors.mjs';

export const GRANT_STATES = Object.freeze(['reserved', 'submitting', 'running', 'released', 'serialized']);
export const ADMISSION_STATES = Object.freeze(['observed', 'unobserved']);
/** 观测源优先级（四级降级的顺序本身，导出给面板与自检验用）。 */
export const OBSERVATION_SOURCES = Object.freeze(['/system_stats', '/api/system', 'nvidia-smi --query-gpu', 'unobserved']);

// grantTtlMs 的依据（同上真机数）：1024² P95 排队 119.4 s + service 19.3 s ≈ 139 s。
// TTL 只是"崩溃兜底"（正常路径靠 finally 里的 release），但 300 s 只剩 2.2× 余量：
// 一次冷启动 + 邻居抢占就可能让**在跑的** grant 被 sweep 回收 ⇒ 水位被少算，共享机更危险。取 ~3× 全路径。
const DEFAULTS = { safetyFactor: 1.15, grantTtlMs: 420_000, unobservedMaxConcurrent: 1, reserveUnattributed: false };

/**
 * 把观测结果归因成 `devices[]`。三个入参都可选，按四级降级顺序取第一个可用的：
 * `systemStats`（ComfyUI `/system_stats`）→ `studioSystem`（Studio `/api/system`）→ `nvidia`（`nvidia-smi`）。
 *
 * @param {object} p
 * @param {object} [p.nvidia]      `{nvml_ok, memory_total_MiB, memory_used_MiB, memory_free_MiB, compute_apps:[{pid,process_name,used_memory_MiB}], observedAt}`
 * @param {object} [p.systemStats] `/system_stats` 归一化后的同形对象
 * @param {object} [p.studioSystem] Studio `/api/system` 归一化后的同形对象
 * @param {number[]} [p.ownedPids] 我方 fleet 起的 PID 集（与 media_runs 对账得出）
 * @param {boolean} [p.usableForAdmission] 观测源是否可信（假服务／NVML 失败 ⇒ false）
 * @param {string} [p.device]
 * @param {string[]} [p.portHintPids] 拿不到 compute-apps 时按端口反查到的 PID（归因第三级）
 */
export async function classifyAttribution(p = {}) {
  const {
    nvidia = null, systemStats = null, studioSystem = null,
    ownedPids = [], usableForAdmission = true, device = 'cuda:0',
  } = p;
  const source = pickSource({ nvidia, systemStats, studioSystem });
  const degraded = OBSERVATION_SOURCES.indexOf(source.kind);

  const unobserved = (note) => ({
    devices: [{
      device, vramTotalMiB: null, vramFreeMiB: null, vramUsedMiB: null,
      mode: 'shared', admission: 'unobserved', holders: [],
      observation: { source: 'unobserved', level: degraded, sourceChain: OBSERVATION_SOURCES },
      note,
    }],
  });

  if (!source.obs) return unobserved('观测四级降级到底：只按互斥组 + maxConcurrent=1 串行，绝不猜数');
  if (source.obs.nvml_ok === false) return unobserved('NVML_UNAVAILABLE（观测态，不入 taxonomy）：不重试成风暴，退化串行');
  if (usableForAdmission === false) return unobserved('观测源不可信（假服务／未通过反作弊）⇒ 其显存数不得用作准入依据');

  const apps = Array.isArray(source.obs.compute_apps) ? source.obs.compute_apps : [];
  const perProcessAvailable = apps.length > 0 && apps.every((a) => a.used_memory_MiB != null);
  const owned = new Set((ownedPids || []).map(Number));

  let holders = apps.map((a) => {
    const mine = owned.has(Number(a.pid));
    const known = a.used_memory_MiB != null;
    return {
      service: mine ? `own:${a.pid}` : 'foreign',
      pid: a.pid,
      kind: mine ? 'managed' : 'external',
      since: a.observedAt ?? source.obs.observedAt ?? null,
      miB: known ? Number(a.used_memory_MiB) : null,          // Windows [N/A] ⇒ null，**不折算**
      attribution: known ? (mine ? 'mine' : 'foreign') : 'unknown',
      source: source.kind,
    };
  });

  // 归因第三级：拿不到逐进程数但有按端口反查到的 PID ⇒ 只标归属，不编数
  if (!perProcessAvailable && Array.isArray(p.portHintPids) && holders.length === 0) {
    holders = p.portHintPids.map((pid) => ({
      service: owned.has(Number(pid)) ? `own:${pid}` : 'foreign', pid, kind: owned.has(Number(pid)) ? 'managed' : 'external',
      since: null, miB: null, attribution: 'unknown', note: '端口反查（归因第三级）：只有归属，没有量',
    }));
  }

  const attributed = holders.reduce((s, h) => s + (h.miB || 0), 0);
  const used = source.obs.memory_used_MiB ?? null;
  const unattributed = used == null ? 0 : Math.max(0, used - attributed);
  if (!perProcessAvailable && apps.length) {
    holders.push({
      service: 'unattributed', pid: undefined, kind: 'unknown', since: source.obs.observedAt ?? null,
      miB: null, attribution: 'unknown',
      note: `${apps.length} 个进程的 used_memory 不可得（Windows 常见 [N/A]）：${unattributed} MiB 未归因，**不折算成我方**`,
    });
  }

  const mineSum = holders.filter((h) => h.attribution === 'mine').reduce((s, h) => s + (h.miB || 0), 0);
  const foreignSum = holders.filter((h) => h.attribution === 'foreign').reduce((s, h) => s + (h.miB || 0), 0);
  const hasForeign = holders.some((h) => h.attribution === 'foreign' || h.service === 'foreign');

  return {
    devices: [{
      device,
      vramTotalMiB: source.obs.memory_total_MiB ?? null,
      vramFreeMiB: source.obs.memory_free_MiB ?? null,
      vramUsedMiB: used,
      // 存在外来服务／非我方 PID ⇒ 共享机（悲观预留 + 熔断）；全是我方且非 observationOnly ⇒ 独占＝强制准入
      mode: hasForeign ? 'shared' : 'exclusive',
      admission: perProcessAvailable ? 'observed' : 'unobserved',
      holders,
      observation: { source: source.kind, level: degraded, sourceChain: OBSERVATION_SOURCES, perProcessAvailable },
      // 判定用不变式（判据断言 Σ自家 ≤ used − Σ外来 就吃它）
      invariants: { attributedMine: mineSum, attributedForeign: foreignSum, unattributedMiB: unattributed, perProcessAvailable },
    }],
  };
}

function pickSource({ nvidia, systemStats, studioSystem }) {
  if (systemStats && typeof systemStats === 'object') return { kind: '/system_stats', obs: systemStats };
  if (studioSystem && typeof studioSystem === 'object') return { kind: '/api/system', obs: studioSystem };
  if (nvidia && typeof nvidia === 'object') return { kind: 'nvidia-smi --query-gpu', obs: nvidia };
  return { kind: 'unobserved', obs: null };
}

/**
 * `ctx.media.compute` 的实现体（§2.9 签名）。
 * @param {object} p
 * @param {() => number} p.clock
 * @param {(body:any)=>Promise<any>} [p.appendStat]  写 `media_stats{kind:'vram_grant'}`
 * @param {typeof DEFAULTS} [p.config]
 * @param {(level:string, text:string)=>void} [p.log]
 */
export function createCompute({ clock, appendStat, config = {}, log = () => {} } = {}) {
  const cfg = { ...DEFAULTS, ...config };
  const now = clock || (() => Date.now());
  /** @type {Map<string, object>} */
  /** @type {Map<string, object>} */
  const grants = new Map();
  let snapshot = null;

  const makeGrant = ({ device, state, intent, ttlMs }) => {
    const g = {
      id: `gr-${Math.random().toString(16).slice(2, 8)}`,
      device, state, intent: { ...intent }, ttlMs,
      grantedAt: now(), renewAt: now(), expired: false,
    };
    grants.set(g.id, g);                                    // 同步扣水位：reserve→submit 竞态锁
    return g;
  };

  const live = (device, exclusiveGroup) => [...grants.values()].filter((g) =>
    g.state !== 'released' && g.device === device && (g.intent?.exclusiveGroup ?? null) === (exclusiveGroup ?? null) && !expired(g));

  function expired(g) {
    return g.state !== 'released' && now() - (g.renewAt ?? g.grantedAt) > g.ttlMs;
  }

  const compute = {
    /** 灌一次观测快照（`classifyAttribution(...).devices`）。 */
    setSnapshot(devices) {
      if (!Array.isArray(devices) || !devices.length) throw err('BAD_SPEC', 'setSnapshot 需要 classifyAttribution 产出的 devices[] 数组', { reasons: ['bad_type:devices'] });
      snapshot = devices.map((d) => ({ ...d }));
      return snapshot;
    },
    /** 无快照时**不编数**：返回一个 unobserved 设备 ⇒ 下游自动走串行。 */
    snapshot() {
      return snapshot ? snapshot.map((d) => ({ ...d })) : [{
        device: 'cuda:0', vramTotalMiB: null, vramFreeMiB: null, vramUsedMiB: null,
        mode: 'shared', admission: 'unobserved', holders: [], invariants: { perProcessAvailable: false },
      }];
    },
    /** 观测源是否可信（假服务 ⇒ 面板要显示"未观测"）。 */
    observationState() {
      return compute.snapshot()[0]?.admission === 'observed' ? 'observed' : 'unobserved';
    },

    /**
     * 悲观扣水位。
     * @param {{provider:string, model:string, peakMiB:number, exclusiveGroup?:string, runId?:string}} intent
     * @returns {{id:string, device:string, state:'reserved'|'serialized', intent:object, ttlMs:number, grantedAt:number}}
     */
    reserve(intent = {}) {
      if (intent.peakMiB != null && (!Number.isFinite(intent.peakMiB) || intent.peakMiB <= 0)) {
        throw err('BAD_SPEC', `reserve 的 peakMiB 必须是正数或省略（不得按 0 放行）：${intent.peakMiB}`, {
          reasons: ['bad_number:peakMiB'],
        });
      }
      const [dev] = compute.snapshot();
      compute.sweep();                                     // TTL 回收在扣水位之前，防泄漏锁死卡
      const group = intent.exclusiveGroup ?? null;

      // ── 观测不可用 ⇒ 不看数，只按互斥组串行（plan §6：**喂假服务的显存数也不得产出 reserved grant**）
      //    没画像也不许"按 0 放行"，但也不许编一个数：这里靠串行闸兜住，peakMiB 缺席是合法输入。
      if (dev.admission !== 'observed') {
        const busy = live(dev.device, group);
        const cap = Math.max(1, Number(cfg.unobservedMaxConcurrent) || 1);
        if (busy.length >= cap) {
          throw err('VRAM_DENIED', `unobserved 串行模式下已有 ${busy.length} 个在途作业（上限 ${cap}）：等它跑完，或改走 comfy-remote`, {
            nextAction: '等当前作业完成／换另一台机（不猜显存数）', reasons: ['unobserved_serialized'], options: threeOptions(),
          });
        }
        return makeGrant({ device: dev.device, state: 'serialized', intent, ttlMs: cfg.grantTtlMs });
      }

      // ── 观测可用 ⇒ 必须带显存画像；没画像就不许提交（**不猜数**）
      if (intent.peakMiB == null) {
        throw err('BAD_SPEC', `${dev.device} 已可观测，但 intent.peakMiB 缺失 ⇒ 无法做悲观预留，拒绝提交（也不许按 0 放行）`, {
          reasons: ['missing:peakMiB'], nextAction: '给 recipe.vramProfile.peakMiB，或先跑一次带 nvidia-smi/system_stats 的 probe',
        });
      }
      const held = live(dev.device, group).reduce((s, g) => s + (g.intent?.peakMiB || 0) * cfg.safetyFactor, 0);
      const need = Math.ceil(intent.peakMiB * cfg.safetyFactor);
      const unattributed = cfg.reserveUnattributed ? (dev.invariants?.unattributedMiB || 0) : 0;
      const free = (dev.vramFreeMiB ?? 0) - unattributed - held;
      if (need > free) {
        throw err('VRAM_DENIED', `${dev.mode === 'exclusive' ? '独占机' : '共享机'}准入不足：需 ${need} MiB（含 ×${cfg.safetyFactor}），可支配 ${Math.max(0, Math.round(free))} MiB（${dev.invariants?.perProcessAvailable === false ? '逐进程显存不可得 ⇒ 外来占用记 unknown（不折算成我方、也不报 0）' : `外来已占 ${dev.invariants?.attributedForeign ?? 0} MiB／未归因 ${dev.invariants?.unattributedMiB ?? 0} MiB`}）`, {
          nextAction: '降到能装下的档／改用另一台独占机／等外来进程释放',
          reasons: [`vram_shortfall:${need}>${Math.round(free)}`], options: threeOptions(), device: dev.device,
        });
      }
      const g = makeGrant({ device: dev.device, state: 'reserved', intent, ttlMs: cfg.grantTtlMs });
      // 共享机的实话写进 grant，面板直接显示
      if (dev.mode === 'shared') g.note = '共享机上预留 ≠ 安全：ComfyUI 默认零鉴权，邻居可直接 POST /prompt，本 grant 对他无约束力';
      return g;
    },
    /** grant 状态机：reserved/serialized → submitting → running → released。 */
    mark(grant, state) {
      const g = grant ? grants.get(grant.id) : null;
      if (!g) throw err('BAD_SPEC', `未知 grant：${grant?.id}`, { reasons: ['grant_unknown'] });
      const allowed = { reserved: ['submitting', 'running', 'released'], serialized: ['submitting', 'running', 'released'], submitting: ['running', 'released'], running: ['released'], released: [] };
      if (!allowed[g.state]?.includes(state)) {
        throw err('BAD_SPEC', `非法 grant 转移 ${g.state} → ${state}`, { reasons: [`illegal_grant_transition:${g.state}->${state}`] });
      }
      g.state = state;
      g.renewAt = now();
      void appendStat?.({ kind: 'vram_grant', rule: state, runId: g.intent?.runId ?? null, provider: g.intent?.provider ?? null, outcome: state, actor: 'core' });
      return g;
    },
    /** `finally` 语义的唯一出口：提交失败/异常/取消都必须走到这里。 */
    release(grant) {
      if (!grant) return;
      const g = grants.get(grant.id);
      if (!g || g.state === 'released') return;
      g.state = 'released';
      g.releasedAt = now();
      void appendStat?.({ kind: 'vram_grant', rule: 'released', runId: g.intent?.runId ?? null, provider: g.intent?.provider ?? null, outcome: 'released', actor: 'core' });
    },
    /** 心跳断了的 grant 自动过期（防预留泄漏锁死卡）。 */
    sweep() {
      const dropped = [];
      for (const g of grants.values()) {
        if (expired(g)) {
          g.state = 'released';
          g.expired = true;
          dropped.push(g.id);
        }
      }
      if (dropped.length) log('warn', `grant TTL 到期自动回收：${dropped.join(', ')}`);
      return dropped;
    },
    list() { return [...grants.values()].map((g) => ({ ...g })); },
    /** 独占机的强制准入：没有活着的 grant 不许提交（§2.9"无 grant 不许提交"）。 */
    assertGrantedFor(runId) {
      const g = [...grants.values()].find((x) => x.intent?.runId === runId && x.state !== 'released');
      const [dev] = compute.snapshot();
      if (dev.mode === 'exclusive' && !g) {
        throw err('VRAM_DENIED', `独占机 ${dev.device} 强制准入：run ${runId} 没有有效显存 grant，不许提交`, {
          nextAction: '先 ctx.media.compute.reserve 拿到 grant（提交失败必须 release）', reasons: ['grant_missing'],
        });
      }
      return g || null;
    },
    config: cfg,
  };
  return compute;
}

export const threeOptions = () => [
  '等：等当前作业跑完（在途作业不被硬取消）',
  '换：改用另一台独占机／comfy-remote',
  '降：把 peakMiB 降到能装下的档（尺寸／分辨率／批量）',
];
