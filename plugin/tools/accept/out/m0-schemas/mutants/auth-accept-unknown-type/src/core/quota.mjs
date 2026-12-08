// 配额护栏（§2.10 · 对齐主方案 §11）—— 语义收在 core 唯一出口，provider 不参与判定。
// ────────────────────────────────────────────────────────────────────────────
// 三条实测/拍板纪律，都是本模块的机检对象：
//   ① **×1.2 只拦出队与新提交**：累计用量 > 会话配额 ×1.2 → `paused` 该会话媒体调度 + 新提交直接
//      `{code:'QUOTA'}`；**已 in-flight 的 job 跑完当前这一个再停，不做 hard cancel**（代价收益不对称）。
//      ⇒ 真实峰值 ＝ 1.2× 配额 ＋ 一个最大 job 的用量，这条必须出现在确认票的"预计用量"里。
//   ② **配额归还是诚实表述**：只回退 `media_quota` 自家计数，已烧掉的 `gpuMs` 不从任何地方回来；
//      失败回队重跑**会再消耗一次配额**（设计意图，防"永远失败也永远免费"）。
//   ③ **无静默降级 / 无后端偷换**：超配额只给"三选一"（等 / 换 / 降），core 绝不自己减 variants、
//      降 quality、或换一家 provider 把这条 spec 蒙过去。
'use strict';
import { err } from './errors.mjs';
import { byteLength } from './util.mjs';

export const DEFAULT_SESSION_LIMITS = Object.freeze({ maxGpuMs: 0, maxVramPeakMiB: 0, concurrency: 2, dailyReruns: 20 });
export const QUOTA_RULES = Object.freeze(['charge', 'return', 'pause', 'resume', 'ask', 'deny']);

/**
 * @typedef {object} QuotaRecord
 * @property {string} sessionId
 * @property {string} day                     日界（dailyReruns 的口径），UTC yyyy-mm-dd
 * @property {number} gpuMsUsed
 * @property {number} vramPeakMaxMiB
 * @property {number} rerunsToday
 * @property {Record<string,string>} active    runId → provider，用于并发计数
 * @property {Record<string,number>} charged    idemKey → gpuMs，幂等去重（续传/重放不得重复扣）
 * @property {boolean} paused
 * @property {number|null} pausedAt
 * @property {string|null} pausedReason
 */

export class QuotaGuard {
  /**
   * @param {object} p
   * @param {{quotaSessions:()=>any, quotaGlobal:()=>any}} p.store 注入的表访问器（真宿主＝ctx.storageDomain）
   * @param {() => number} p.clock
   * @param {(body:any)=>Promise<any>} p.appendStat
   * @param {{pauseFactor?:number, maxConcurrentPerProvider?:number, chargeFailedRerun?:boolean}} [p.config]
   * @param {(level:string, text:string)=>void} [p.log]
   */
  constructor({ store, clock, appendStat, config = {}, log = () => {} }) {
    if (!store?.quotaSessions || !store?.quotaGlobal) throw new Error('QuotaGuard 需要 store.quotaSessions / store.quotaGlobal');
    this.store = store;
    this.clock = clock || (() => Date.now());
    this.appendStat = appendStat || (async () => {});
    this.log = log;
    this.inflight = new Map();   // `sessionId|idemKey` → 在途 charge Promise（并发续传不得各扣一次）
    this.pauseFactor = Number.isFinite(config.pauseFactor) && config.pauseFactor > 1 ? config.pauseFactor : 1.2;
    this.maxConcurrentPerProvider = Number.isFinite(config.maxConcurrentPerProvider) ? config.maxConcurrentPerProvider : 1;
    this.chargeFailedRerun = config.chargeFailedRerun !== false;
  }

  /** @returns {Promise<QuotaRecord>} 读（并按日界重置 rerunsToday）*/
  async load(sessionId) {
    const t = this.store.quotaSessions();
    const g = (await this.store.quotaGlobal().get()) || {};
    const day = new Date(this.clock()).toISOString().slice(0, 10);
    const rec = (await t.get(sessionId)) || blankQuota(sessionId);
    if (rec.day !== day) return { ...rec, day, rerunsToday: 0 };
    return rec;
  }
  async save(sessionId, rec) {
    await this.store.quotaSessions().put(sessionId, rec);
    const g = (await this.store.quotaGlobal().get()) || {};
    if (g.day !== rec.day) await this.store.quotaGlobal().set({ ...g, day: rec.day });
    return rec;
  }

  /** 生效上限：域里的会话上限 ← spec.quota 覆盖（§2.1"会话级配额"），0/null 视作"未设限"。 */
  limitsOf(rec, spec) {
    const stored = rec?.limits || {};
    const fromSpec = spec?.quota || {};
    const pick = (k, dflt) => {
      const v = fromSpec[k] !== undefined ? fromSpec[k] : (stored[k] !== undefined ? stored[k] : dflt);
      return v == null ? null : Number(v);
    };
    return {
      maxGpuMs: pick('maxGpuMs', DEFAULT_SESSION_LIMITS.maxGpuMs) || null,
      maxVramPeakMiB: pick('maxVramPeakMiB', DEFAULT_SESSION_LIMITS.maxVramPeakMiB) || null,
      concurrency: pick('concurrency', DEFAULT_SESSION_LIMITS.concurrency) || null,
      dailyReruns: pick('dailyReruns', DEFAULT_SESSION_LIMITS.dailyReruns) == null ? null : pick('dailyReruns', DEFAULT_SESSION_LIMITS.dailyReruns),
    };
  }

  /** 确认票要展示的"预计用量"（含 ① 的真实峰值口径，不许只报 1.2×）。 */
  async projection({ sessionId, spec, estimate }) {
    const rec = await this.load(sessionId);
    const limits = this.limitsOf(rec, spec);
    const projectedGpuMs = (rec.gpuMsUsed || 0) + (estimate?.gpuMs ?? 0);
    const ceiling = limits.maxGpuMs ? Math.round(limits.maxGpuMs * this.pauseFactor) : null;
    return {
      usedGpuMs: rec.gpuMsUsed || 0,
      requestGpuMs: estimate?.gpuMs ?? null,
      projectedGpuMs,
      ceilingGpuMs: ceiling,
      maxGpuMs: limits.maxGpuMs,
      // 写死在确认票里的一条实话：×1.2 不拦在途 ⇒ 峰值还可能再加一个最大 job
      peakHonesty: ceiling == null ? '本会话未设 gpuMs 上限' : `真实峰值 ≈ 1.2× 配额（${ceiling} ms）＋ 一个最大 job 的用量：在途作业不做 hard cancel，跑完当前这一个再停`,
      queueWaitMs: estimate?.queueWaitMs ?? null,
      paused: !!rec.paused,
      bytes: byteLength({ usedGpuMs: rec.gpuMsUsed, projectedGpuMs, ceiling, limits }),
    };
  }

  /**
   * 出队/新提交前的准入。**不硬失败**：介于 1× 与 1.2× 之间返回 `{ask:true}` 交 `ctx.approval`；
   * 超过 1.2× 或已 paused ⇒ 抛 `QUOTA`（只拦新提交，绝不去 cancel 在途）。
   * @returns {Promise<{allowed:true, ask:boolean, why?:string, projection:object, options?:string[]}>}
   */
  async admit({ sessionId = 'ses', spec, estimate, provider, runId, rerun = false } = {}) {
    const rec = await this.load(sessionId);
    const limits = this.limitsOf(rec, spec);
    const projection = await this.projection({ sessionId, spec, estimate });
    const opts = { actor: 'core', sessionId, runId, provider };

    if (rec.paused) {
      throw err('QUOTA', `会话媒体调度已挂起（${rec.pausedReason || '超 1.2× 配额'}）：新提交直接拒，在途作业仍会跑完当前这一个（不做 hard cancel）`, {
        ...opts, reasons: [`paused:${rec.pausedReason || 'quota'}`], options: THREE_OPTIONS, nextAction: THREE_OPTIONS[0],
      });
    }

    // 并发：会话级 + 每 provider（ComfyUI 单实例内部串行 ⇒ 实例数＝并行度）
    const active = Object.keys(rec.active || {});
    if (limits.concurrency != null && active.length >= limits.concurrency) {
      return { allowed: true, ask: true, why: `会话在途 ${active.length} 已达并发上限 ${limits.concurrency}，继续要人点头`, projection, options: THREE_OPTIONS };
    }
    const activeHere = active.filter((rid) => rec.active[rid] === provider).length;
    if (provider && this.maxConcurrentPerProvider != null && activeHere >= this.maxConcurrentPerProvider) {
      return { allowed: true, ask: true, why: `provider ${provider} 在途 ${activeHere} 已达 maxConcurrent ${this.maxConcurrentPerProvider}`, projection, options: THREE_OPTIONS };
    }

    // 日重跑次数（失败回队重跑同样计，防"永远失败也永远免费"）
    if (rerun && limits.dailyReruns != null && (rec.rerunsToday || 0) >= limits.dailyReruns) {
      throw err('QUOTA', `本日重跑次数已用尽（${rec.rerunsToday}/${limits.dailyReruns}）`, {
        ...opts, reasons: ['daily_reruns_exhausted'], options: THREE_OPTIONS, nextAction: THREE_OPTIONS[2],
      });
    }

    // gpuMs：>1.2× 挂起并拒新提交；1×~1.2× 走确认票
    if (limits.maxGpuMs) {
      const hard = limits.maxGpuMs * this.pauseFactor;
      if (rec.gpuMsUsed > hard) {
        await this.pause(sessionId, `gpuMs ${rec.gpuMsUsed} > 1.2×${limits.maxGpuMs}`);
        throw err('QUOTA', `会话 gpuMs 累计 ${rec.gpuMsUsed} ms 已超 1.2× 配额（${Math.round(hard)} ms）⇒ 调度挂起，新提交一律拒；在途作业不取消`, {
          ...opts, reasons: [`gpuMs_over_1_2x:${rec.gpuMsUsed}>${Math.round(hard)}`], options: THREE_OPTIONS, nextAction: THREE_OPTIONS[0],
        });
      }
      if (rec.gpuMsUsed > limits.maxGpuMs || projection.projectedGpuMs > limits.maxGpuMs) {
        return { allowed: true, ask: true, why: `预计用量 ${projection.projectedGpuMs} ms 将越过会话配额 ${limits.maxGpuMs} ms（未超 1.2×，仍可提交）`, projection, options: THREE_OPTIONS };
      }
    }
    if (limits.maxVramPeakMiB && (rec.vramPeakMaxMiB || 0) > limits.maxVramPeakMiB * this.pauseFactor) {
      await this.pause(sessionId, `vramPeakMiB ${rec.vramPeakMaxMiB} > 1.2×${limits.maxVramPeakMiB}`);
      throw err('QUOTA', `会话显存峰值 ${rec.vramPeakMaxMiB} MiB 已超 1.2× 上限 ⇒ 调度挂起`, {
        ...opts, reasons: ['vram_peak_over_1_2x'], options: THREE_OPTIONS, nextAction: THREE_OPTIONS[2],
      });
    }
    return { allowed: true, ask: false, projection };
  }

  async pause(sessionId, reason) {
    const rec = await this.load(sessionId);
    rec.paused = true; rec.pausedAt = this.clock(); rec.pausedReason = reason;
    await this.save(sessionId, rec);
    await this.appendStat({ kind: 'quota', rule: 'pause', sessionId, actor: 'core', outcome: 'paused', taxonomy: 'QUOTA' });
    this.log('warn', `quota paused session=${sessionId}: ${reason}`);
    return rec;
  }
  /** 人工/次日解锁。只动自家记录，不涉及任何"退还"。 */
  async resume(sessionId) {
    const rec = await this.load(sessionId);
    rec.paused = false; rec.pausedAt = null; rec.pausedReason = null;
    await this.save(sessionId, rec);
    await this.appendStat({ kind: 'quota', rule: 'resume', sessionId, actor: 'core', outcome: 'resumed' });
    return rec;
  }

  async markActive({ sessionId = 'ses', runId, provider }) {
    if (!runId) throw err('BAD_SPEC', 'markActive 需要 runId', { reasons: ['missing:runId'] });
    const rec = await this.load(sessionId);
    rec.active = { ...(rec.active || {}), [runId]: provider || 'unknown' };
    await this.save(sessionId, rec);
    return rec;
  }
  async markIdle({ sessionId = 'ses', runId }) {
    const rec = await this.load(sessionId);
    if (rec.active && rec.active[runId]) {
      const next = { ...rec.active };
      delete next[runId];
      rec.active = next;
      await this.save(sessionId, rec);
    }
    return rec;
  }

  /**
   * 扣减（幂等）：`idemKey` 命中即不重复扣 —— SSE 续传 / worker 掉线重放 / 夜间档重试都靠这条。
   * @param {{sessionId?:string, idemKey:string, usage?:{gpuMs?:number,vramPeakMiB?:number}, runId?:string, provider?:string, rerun?:boolean}} p
   */
  async charge({ sessionId = 'ses', idemKey, usage = {}, runId, provider, rerun = false } = {}) {
    if (!idemKey) throw err('BAD_SPEC', '配额扣减必须带 idemKey（续传/重放不得重复扣）', { reasons: ['missing:idemKey'] });
    // **在途去重**：`load → 判 charged → save` 之间有 await，同 idemKey 的并发调用（SSE 断流后客户端
    // 同时重开三条 SSE / 重试风暴）会双双穿过 `charged[idemKey] == null` 的判断，各落一条 quota 事件
    // ⇒ 账上"扣了两次"。判据现在数账本事件（自报没用），所以这里必须串行化，不能只靠事后判重。
    const flightKey = `${sessionId}|${idemKey}`;
    const running = this.inflight?.get(flightKey);
    if (running) {
      const r = await running;
      return { charged: false, deduped: true, raced: true, amount: r?.amount ?? 0, total: r?.total, idemKey };
    }
    const task = this._chargeOnce({ sessionId, idemKey, usage, runId, provider, rerun });
    this.inflight.set(flightKey, task);
    try {
      return await task;
    } finally {
      this.inflight.delete(flightKey);
    }
  }

  async _chargeOnce({ sessionId = 'ses', idemKey, usage = {}, runId, provider, rerun = false } = {}) {
    const rec = await this.load(sessionId);
    if (rec.charged && rec.charged[idemKey] != null) {
      // **去重路径不落 media_stats**：账本是"扣了几次"的唯一真相（判据 `m0_cloud t2i-offline`
      // 直接数 `kind==='quota'` 的行数），写一条 dedupe 审计行会让"一次扣费"在账上变成两行 ——
      // 那正是 SSE 弱网续传看起来像重复扣的原因。可观测性走返回值与日志，不走账本。
      this.log?.('stat', `quota.charge 去重：session=${sessionId} idemKey=${idemKey}（已在账 ${rec.charged[idemKey]}ms，不再落事件）`);
      return { charged: false, deduped: true, amount: rec.charged[idemKey], idemKey };
    }
    const gpuMs = Number(usage.gpuMs || 0);
    rec.charged = { ...(rec.charged || {}), [idemKey]: gpuMs };
    rec.gpuMsUsed = (rec.gpuMsUsed || 0) + gpuMs;
    if (Number.isFinite(usage.vramPeakMiB)) rec.vramPeakMaxMiB = Math.max(rec.vramPeakMaxMiB || 0, usage.vramPeakMiB);
    if (rerun) rec.rerunsToday = (rec.rerunsToday || 0) + 1;
    await this.save(sessionId, rec);
    // 事件上必须带 `idemKey`：账本是"扣了几次"的唯一真相，而**没带幂等键的 charge 事件无法回答
    // "这条是哪个键扣的"** ⇒ 机判（admission/estimate.mjs:assertChargeAccounting）只能看到一堆
    // `(null)` 键，重复扣费就查不出来。这条是我自己吃过亏的地方，别再留洞。
    // 同 release 的纪律：金额未观测（缺失或 0）时事件里写显式 null，不写 0 —— 账本拒无 measured
    // 来源的 0（PLACEHOLDER_ZERO），写 0 会让整条 charge 抛 BAD_SPEC。内部计数不受影响：
    // charged 表 / gpuMsUsed / 返回值仍按 0 计（0 的扣费就记 0，只是"0 不是观测事实"）。
    const observedGpuMs = Number.isFinite(gpuMs) && gpuMs !== 0 ? gpuMs : null;
    await this.appendStat({ kind: 'quota', rule: 'charge', sessionId, runId, provider, actor: 'core', outcome: 'charged', idemKey, usage: { gpuMs: observedGpuMs } });
    return { charged: true, amount: gpuMs, total: rec.gpuMsUsed, rerunsToday: rec.rerunsToday || 0 };
  }

  /**
   * **配额归还**（诚实表述）：只回退 `media_quota` 自家计数，`gpuMs` 已烧掉的不从任何地方回来。
   * 失败回队重跑会再 `charge` 一次 —— 这里不做任何豁免（除非 config.chargeFailedRerun 显式关掉，
   * 关掉只是"不再计 rerunsToday"，已扣的 gpuMs 依然不回）。
   */
  async release({ sessionId = 'ses', idemKey, runId, provider, reason = 'unknown' } = {}) {
    // 归还前先把**同键在途的 charge 等完**：否则 release 先跑、charge 后落账，等于"退了但账上又扣一次"
    //（取消/失败回队重跑正是这个时序）。不这么做，配额就会在并发取消时凭空多一笔。
    const flight = this.inflight?.get(`${sessionId}|${idemKey}`);
    if (flight) await flight.catch(() => {});
    const rec = await this.load(sessionId);
    const had = rec.charged && rec.charged[idemKey] != null ? rec.charged[idemKey] : null;
    if (had != null) {
      const next = { ...rec.charged };
      delete next[idemKey];
      rec.charged = next;
      rec.gpuMsUsed = Math.max(0, (rec.gpuMsUsed || 0) - had);
      await this.save(sessionId, rec);
    }
    // 未观测金额必须显式 null：账本 PLACEHOLDER_ZERO 拒"无数值来源的 0"（stats_ledger 只认
    // source=measured 的 0），配额路径没有 measured 来源 ⇒ 没扣过的键写 0 会让整条 release 抛
    // BAD_SPEC，连 outcome:'noop' 这条实现自己定义的路都走不通。写 null 才是"未观测"的诚实表述。
    await this.appendStat({
      kind: 'quota', rule: 'return', sessionId, runId, provider, actor: 'core', outcome: had == null ? 'noop' : 'returned',
      usage: { gpuMs: had ?? null }, taxonomy: null,
    });
    return { returnedGpuMs: had ?? 0, burnedGpuMsNotReturned: had ?? 0, honesty: '配额归还只是回退 media_quota 自家计数；已在 GPU 上烧掉的时间不从任何地方回来，失败重跑会再消耗一次配额' , reason };
  }

  async snapshot(sessionId = 'ses') {
    const rec = await this.load(sessionId);
    return { sessionId, ...rec, limits: this.limitsOf(rec, null) };
  }
}

/** "三选一"：core 只给这三条可执行出路，其余一律人决定。 */
export const THREE_OPTIONS = Object.freeze([
  '等：等当前在途作业跑完（在途作业不会被硬取消，产物照旧交付）',
  '换：换一台机器／换一个已启用的 provider（含改用 comfy-remote 独占机）',
  '降：把要求降到能装下的档（尺寸／步数／变体数），由你明确改参数后重提',
]);

function blankQuota(sessionId) {
  return {
    sessionId, day: '', gpuMsUsed: 0, vramPeakMaxMiB: 0, rerunsToday: 0,
    active: {}, charged: {}, paused: false, pausedAt: null, pausedReason: null, limits: null,
  };
}
