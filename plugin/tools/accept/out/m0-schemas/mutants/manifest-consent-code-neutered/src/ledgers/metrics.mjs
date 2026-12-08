// §17.2 三指标口径（M0-13）—— 唯一数据源是 `media_stats.events`
// ────────────────────────────────────────────────────────────────────────────
// 三个口径的**分母/分子**都是判据逐条钉死的，改一个就要同步设计文档：
//
//   · FPYR（首发即通过率）＝ 首发成功 / 分母
//       分母排除：① 提交前被拒的五类 code（QUOTA／BAD_SPEC／CONSENT_MISSING／
//       VRAM_DENIED／EGRESS_DENIED）—— 根本没提交，不算一次生成的机会；
//                 ② `taxonomy ∈ {asr, vision-eval, dataset}` 的端侧感知/数据集类 —— 不是生成；
//                 ③ 全节点缓存回放（`settle.rule=CACHE_REPLAY` 的那条 run）—— 没生成就不占分母。
//   · 评审耗时 ＝ `card_act.at − card_shown.at`；**缺 card_shown 的样本计"未曝光"，不记 0**，
//     只报 P50 + P95 原始值（未实测前不得对外承诺 ≤25 s 达成率，§2.10 末段）。
//   · 取消率 ＝ `cancelledBy:'user'` 的 cancel / 分母；core 侧（配额挂起／租约回收／
//     owner 析构／超时兜底）另列，**不进分子**。
//   · 样本 < {@link MIN_SAMPLES} 只报数不判达标（`judged:false` + note 说明）。
//
// 写入者纪律：`card_shown` 由 **core** 落库（Client 半不持 storageDomain，只能经
// core 暴露的 Host 方法回报"首次取用"）。
'use strict';
import { PRE_SUBMIT_REJECT_CODES, NON_GENERATIVE_TAXA, MIN_SAMPLES, FPYR_TARGET, CACHE_REPLAY_RULE, USAGE_FIELDS, USAGE_ALIAS, DEPRECATED_USAGE_FIELDS } from './vocab.mjs';

/** 分位数（最近秩）。空样本 → null（不返回 0，0 会被读成"零耗时"）。 */
function pct(sorted, p) {
  if (!sorted.length) return null;
  const i = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, i)];
}
const round4 = (n) => (Number.isFinite(n) ? +n.toFixed(4) : null);

/**
 * @param {object} o
 * @param {import('./stats_ledger.mjs').StatsLedger} o.stats
 * @param {(level:string,text:string)=>void} [o.log]
 * @param {boolean} [o.telemetryOff] 遥测默认关闭；这里只影响"是否额外上报"，口径不变
 */
export function createMetrics({ stats, log = () => {}, telemetryOff = true } = {}) {
  if (!stats || typeof stats.readAll !== 'function') throw new Error('metrics 需要 stats 账本（events 是唯一真相）');

  /**
   * 计算三指标。
   * @returns {Promise<{
   *   sampleSize:number, judged:boolean, note:string,
   *   fpyr:number|null, firstPass:number, reruns:number, rerunRate:number|null,
   *   excluded:{preSubmitRejects:number, nonGenerative:number, cacheReplay:number},
   *   reviewLatencyMs:{p50:number|null,p95:number|null,samples:number,unexposed:number},
   *   cancelRate:{numeratorUser:number,denominator:number,coreSide:number,rate:number|null},
   *   failureTaxonomy:Record<string,number>, usage:{gpuMs:number,queueWaitMs:number},
   *   targets:{minSamples:number,fpyr:number,claimed:boolean}, telemetryDefault:'off'
   * }>}
   */
  async function metrics() {
    const events = await stats.readAll();                       // 已按 seq 升序
    const submits = events.filter((e) => e.kind === 'submit');

    // 缓存回放的 run（真生成 vs 回放的唯一信号是 settle.rule）→ 整条 run 不占分母
    const replayRuns = new Set(events.filter((e) => e.kind === 'settle' && e.rule === CACHE_REPLAY_RULE && e.runId).map((e) => e.runId));

    const nonGenerative = submits.filter((e) => NON_GENERATIVE_TAXA.includes(e.taxonomy) || NON_GENERATIVE_TAXA.includes(e.kind));
    const nonGenSet = new Set(nonGenerative);
    const preReject = submits.filter(
      (e) => !nonGenSet.has(e) && e.outcome === 'rejected' && PRE_SUBMIT_REJECT_CODES.includes(e.taxonomy),
    );
    const preRejectSet = new Set(preReject);
    const cacheReplay = submits.filter((e) => !nonGenSet.has(e) && !preRejectSet.has(e) && e.runId && replayRuns.has(e.runId));
    const excludedSet = new Set([...nonGenSet, ...preRejectSet, ...cacheReplay]);
    const denom = submits.filter((e) => !excludedSet.has(e));

    const firstPass = denom.filter((e) => e.outcome === 'succeeded' && !e.rerun);
    const reruns = denom.filter((e) => e.outcome === 'succeeded' && e.rerun);
    const n = denom.length;

    // —— 评审耗时 ——
    const shownAt = new Map();                                   // runId → 首次 card_shown
    for (const e of events) if (e.kind === 'card_shown' && e.runId && !shownAt.has(e.runId)) shownAt.set(e.runId, e.ts);
    const durations = [];
    let unexposed = 0;
    for (const e of events) {
      if (e.kind !== 'card_act' || !e.runId) continue;
      const start = shownAt.get(e.runId);
      if (start == null) { unexposed++; continue; }               // 缺 card_shown → 未曝光，**不记 0**
      const d = e.ts - start;
      if (Number.isFinite(d) && d >= 0) durations.push(d);
    }
    durations.sort((a, b) => a - b);

    // —— 取消率 ——
    const cancels = events.filter((e) => e.kind === 'cancel');
    const userCancels = cancels.filter((e) => e.cancelledBy === 'user').length;
    const coreCancels = cancels.filter((e) => e.cancelledBy === 'core').length;
    const unattributedCancels = cancels.length - userCancels - coreCancels;

    // —— 失败分布 + 物理量合计（只报物理量，无结算字段）——
    const failureTaxonomy = {};
    for (const e of denom) if (e.outcome === 'failed') {
      const t = e.taxonomy || 'unknown';
      failureTaxonomy[t] = (failureTaxonomy[t] || 0) + 1;
    }
    const num = (v) => (typeof v === 'number' ? v : 0);
    const usage = denom.reduce((s, e) => ({
      // gpuMs 是弃用别名（= 服务端执行墙钟跨度），仍然汇总以便读历史行；权威字段是 execSpanMs。
      gpuMs: s.gpuMs + num(e.usage?.gpuMs),
      execSpanMs: s.execSpanMs + num(e.usage?.execSpanMs),
      gpuBusyMs: s.gpuBusyMs + num(e.usage?.gpuBusyMs),
      gpuBusySamples: s.gpuBusySamples + (typeof e.usage?.gpuBusyMs === 'number' ? 1 : 0),
      vramMs: s.vramMs + num(e.usage?.vramMs),
      vramPeakMiB: Math.max(s.vramPeakMiB, num(e.usage?.vramPeakMiB)),
      queueWaitMs: s.queueWaitMs + num(e.usage?.queueWaitMs),
    }), { gpuMs: 0, execSpanMs: 0, gpuBusyMs: 0, gpuBusySamples: 0, vramMs: 0, vramPeakMiB: 0, queueWaitMs: 0 });
    // **未观测 ≠ 0**：没有任何 busy 样本时合计给 null（写 0 会被下游读成"测到了零占用"，
    // 而真机线 2026-12-04 的结论是真实 GPU busy 未观测：GPU Engine 计数器给出 9.2e14 这类不可用值）。
    if (usage.gpuBusySamples === 0) usage.gpuBusyMs = null;
    // 弃用别名要在**指标面上就看得见**（Lane A 2026-12-04）：只写在注释里，新写路径误用判不到。
    const usageCaliber = {
      deprecated: [...DEPRECATED_USAGE_FIELDS],
      alias: { ...USAGE_ALIAS },
      authoritative: USAGE_FIELDS.filter((f) => !DEPRECATED_USAGE_FIELDS.includes(f)),
      unobserved: usage.gpuBusySamples === 0 ? ['gpuBusyMs'] : [],
      // **口径要说清**：这里的合计只算分母内的 submit（attempt 口径，与 fpyr 同分母）。
      // "Σ 全部事件"是 `recomputeAgg().totals` 的口径，两者本来就不同 —— 不写出来，
      // 下游一定会拿这两个数互相对账然后报"账不平"（Lane A 要做 Σ 对账，必须先看见这句）。
      scope: 'denominator_submits_only（attempt 口径）；要 Σ 全部事件请走 recomputeAgg().totals',
    };

    const judged = n >= MIN_SAMPLES;
    const out = {
      sampleSize: n,
      judged,
      note: judged ? '' : `样本 < ${MIN_SAMPLES}：只报数，不判达标（§17.2）`,
      usageCaliber,
      fpyr: n ? round4(firstPass.length / n) : null,
      firstPass: firstPass.length,
      reruns: reruns.length,
      rerunRate: n ? round4(reruns.length / n) : null,
      excluded: {
        preSubmitRejects: preReject.length,
        nonGenerative: nonGenerative.length,
        cacheReplay: cacheReplay.length,
      },
      reviewLatencyMs: { p50: pct(durations, 50), p95: pct(durations, 95), samples: durations.length, unexposed },
      cancelRate: {
        numeratorUser: userCancels,
        denominator: n,
        coreSide: coreCancels,
        unattributed: unattributedCancels,
        rate: n ? round4(userCancels / n) : null,
      },
      failureTaxonomy,
      usage,
      targets: { minSamples: MIN_SAMPLES, fpyr: FPYR_TARGET, claimed: judged },
      telemetryDefault: 'off',
      writtenBy: { card_shown: 'core', card_act: 'core（Client 经 Host 方法回报，Client 不直写 storageDomain）' },
    };
    log('metrics', `n=${n} judged=${judged} FPYR=${out.fpyr} P50=${out.reviewLatencyMs.p50} P95=${out.reviewLatencyMs.p95} 未曝光=${unexposed}`);
    return out;
  }

  return { metrics };
}
