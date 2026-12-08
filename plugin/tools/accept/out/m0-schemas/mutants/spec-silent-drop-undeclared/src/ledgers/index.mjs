// 两本账的对外装配面（M0-04 + M0-05 + M0-12 + M0-13）
// ────────────────────────────────────────────────────────────────────────────
// 纯 ESM + JSDoc 类型，**零运行时依赖、零构建**：只准用 `node:*` 与相对路径，
// 不引 `@deepseek-ai/*`，也不引验收基座（`tools/accept/**`）—— 被测物反过来依赖判据脚本
// 是循环依赖，宿主里根本没有那个目录。
//
// 宿主接法（Lane B/C 的 core 在插件 context 里就这么接）：
//
//   const { createLedgers } = await import('./ledgers/index.mjs');
//   const ledgers = createLedgers({
//     domains: {
//       runs:  ctx.storageDomain.defineDomain({ name:'media_runs',  version:1, layout:'per-record',
//                global:{ seq:0, lastReconcileAt:0 }, tables:['runs','archive'] }).open(),
//       stats: ctx.storageDomain.defineDomain({ name:'media_stats', version:1, layout:'per-record',
//                global:{ seq:0 }, tables:['events','agg'] }).open(),
//     },
//   });
//
// 传进来的 `domains.*` 只需满足宿主 KvTable 签名（`table(k).{put,get,entries,keys,size,delete,update}`
// + `global.{get,set}`）。宿主两个坑已在实现里按现实处理：**无 append 原语**（→ 靠
// global 计数器 + 零填充键 + 只 put 的约定）、**update 要求 key 已存在**（→ 只在已存在的
// run 上 update，events 表则一次 update 都不用）。
'use strict';
import { createStatsLedger } from './stats_ledger.mjs';
import { createRunsLedger } from './runs_ledger.mjs';
import { createMetrics } from './metrics.mjs';
import { mediaError } from './errors.mjs';
import { validateForProducer } from './validate.mjs';

export * from './vocab.mjs';
export { createStatsLedger } from './stats_ledger.mjs';
export { createRunsLedger } from './runs_ledger.mjs';
export { createMetrics } from './metrics.mjs';
export { mediaError, pickCode } from './errors.mjs';
export {
  REQUIRED_MATRIX, PRODUCERS, MANIFEST_KINDS,
  validateForProducer, assertValidForProducer,
  scanPlaceholders, scanSettlement, columnsOutOfWhitelist,
} from './validate.mjs';

/**
 * 装配两本账。
 * @param {object} o
 * @param {{runs:any, stats:any}} o.domains        已 open 的两个 storageDomain 域对象
 * @param {() => number} [o.clock]                 可注入时钟（判据用固定 clock，产品用 Date.now）
 * @param {(level:string,text:string)=>void} [o.log]
 * @param {boolean} [o.telemetry]                  遥测开关，**默认关闭**（关闭≠不落库，只是不外发）
 * @param {boolean} [o.healOnBoot]                 默认 true：`global.seq = max(现存 keys)`
 * @returns {{
 *   runs: ReturnType<typeof createRunsLedger>,
 *   stats: ReturnType<typeof createStatsLedger>,
 *   metrics: () => Promise<any>,
 *   appendStat: (body:any) => Promise<any>,
 *   recomputeAgg: () => Promise<any>,
 *   exportEvents: (o?:any) => Promise<any>,
 *   reconcileRuns: (o?:any) => Promise<any>,
 *   putRun: (r:any, o?:any) => Promise<any>,
 *   getRun: (id:string) => Promise<any>,
 *   commitGeneration: (id:string, c:any) => Promise<any>,
 *   validateForProducer: typeof import('./validate.mjs').validateForProducer,
 *   heal: () => Promise<any>,
 *   counters: () => any,
 * }}
 */
export function createLedgers({ domains, clock = () => Date.now(), log = () => {}, telemetry = false, healOnBoot = true } = {}) {
  if (!domains || !domains.runs || !domains.stats) {
    throw mediaError('DEPENDENCY_MISSING', 'createLedgers 需要 domains.runs 与 domains.stats（宿主 storageDomain open 出来的域对象）');
  }
  const stats = createStatsLedger({ domain: domains.stats, clock, log });
  const runs = createRunsLedger({ domain: domains.runs, stats, clock, log, telemetryOff: telemetry !== true });
  const { metrics } = createMetrics({ stats, log, telemetryOff: telemetry !== true });

  if (healOnBoot) {
    // boot 自愈：计数器落后于盘上现实时抬平它（只抬不降 → 与空洞共存，永不回退撞号）
    stats.heal().catch((e) => log('warn', `stats.heal 失败：${(e && e.message) || e}`));
  }

  return {
    // 两个账本本体（宿主里 core 直接拿它们拼工具面）
    runs,
    stats,
    metrics,
    // 平铺一份常用面，调用方不必记住"这个归哪本账"
    appendStat: (body) => stats.append(body),
    recomputeAgg: () => stats.recomputeAgg(),
    exportEvents: (o) => stats.exportEvents(o),
    gaps: (o) => stats.gaps(o),
    heal: () => stats.heal(),
    readEventsAfter: (o) => stats.readAfter(o),
    seqKey: (n) => stats.seqKey(n),
    reconcileRuns: (o) => runs.reconcileRuns(o),
    putRun: (r, o) => runs.putRun(r, o),
    getRun: (id) => runs.getRun(id),
    listRuns: (o) => runs.listRuns(o),
    transition: (id, next, patch, o) => runs.transition(id, next, patch, o),
    attachExternalId: (id, e, k) => runs.attachExternalId(id, e, k),
    registerRefPaths: (id, entries, o) => runs.registerRefPaths(id, entries, o),
    recordUsage: (id, u, s) => runs.recordUsage(id, u, s),
    acquireLease: (id, o) => runs.acquireLease(id, o),
    releaseLease: (id, holder) => runs.releaseLease(id, holder),
    markCancelling: (id, o) => runs.markCancelling(id, o),
    commitGeneration: (id, c) => runs.commitGeneration(id, c),
    assertCountableForPersist: (id) => runs.assertCountableForPersist(id),
    archiveOldRuns: (o) => runs.archiveOldRuns(o),
    cancelRun: (id, o) => runs.cancelRun(id, o),
    markCancelled: (id, o) => runs.markCancelled(id, o),
    nextRunId: (tag) => runs.nextRunId(tag),
    validateForProducer,
    runDrift: (r) => runs.runDrift(r),
    counters: () => ({ runs: runs.counters(), stats: stats.counters() }),
    // —— 装配点契约名（`tools/accept/lib/contract.mjs:LEDGER_MEMBERS` 按这些名字取）——
    // 少一个名字，装配就"谁真用谁"地悄悄留着 core 那份 → 判据看着像账本真实现，其实不是。
    ledgerCounters: () => ({ runs: runs.counters(), stats: stats.counters() }),
    validateManifest: (m, o) => validateForProducer(m, o),
    statAppender: {
      seqKey: (n, p, w) => stats.seqKey(n, p, w),
      append: (b) => stats.append(b),
      heal: () => stats.heal(),
      gaps: () => stats.gaps(),
    },
    runsTable: runs.runsTable,
    archiveTable: runs.archiveTable,
    eventsTable: stats.eventsTable,
    aggTable: stats.aggTable,
    /**
     * core lane 的 `src/core/kernel.mjs` 有 `opts.ledgers` 注入点，吃的是
     * `src/core/store.mjs:createStore()` 那个形状（**惰性表访问器** + appendStat/heal/gaps/
     * statAppender）。这里给一份同形壳，真宿主里直接 `opts.ledgers = ledgers.asCoreStore()`
     * 就把 core 自带的默认写入面换成两本账真实现（append-only 三条约定由本模块保证）。
     */
    asCoreStore: () => ({
      runsTable: () => runs.runsTable,
      archiveTable: () => runs.archiveTable,
      runsGlobal: () => domains.runs.global,
      eventsTable: () => stats.eventsTable,
      aggTable: () => stats.aggTable,
      statsGlobal: () => domains.stats.global,
      appendStat: (body) => stats.append(body),        // ← seq 取 global 计数器、先推进再 put、只 put 新 key
      heal: () => stats.heal(),
      gaps: () => stats.gaps(),
      statAppender: { seqKey: (n, p, w) => stats.seqKey(n, p, w), append: (b) => stats.append(b), heal: () => stats.heal(), gaps: () => stats.gaps() },
      recomputeAgg: () => stats.recomputeAgg(),
      // M0-12/M0-13 的口径也在账本侧：壳必须自带 metrics/exportEvents，
      // core 的 `src/index.mjs:ledgersForCore()` 才不必降级去吃账本本体（它留了 warn 分支）。
      metrics: () => metrics(),
      exportEvents: (o) => stats.exportEvents(o),
      readEventsAfter: (o) => stats.readAfter(o),
      seqKey: (n, p, w) => stats.seqKey(n, p, w),
      // 账本侧独有的能力（core 自带的那份没有）：boot 对账 / 缓存回放闸门
      reconcileRuns: (o) => runs.reconcileRuns(o),
      putRun: (r, o) => runs.putRun(r, o),
      getRun: (id) => runs.getRun(id),
      // M2-02 补（core 侧 refTTL 闭环确需）：壳上原来**没有**这个口 ⇒ kernel 的 registerRefPaths
      // 包装器一直走 queue.updateRun 兜底，把 `{ttlMs}` 第三参吞掉 ⇒ 登记的 refPaths 全成
      // expiresAt:null（无期限），TTL 清扫器永远扫不到。壳必须把账本这个口透传出来。
      registerRefPaths: (id, entries, o) => runs.registerRefPaths(id, entries, o),
      commitGeneration: (id, c) => runs.commitGeneration(id, c),
      assertCountableForPersist: (id) => runs.assertCountableForPersist(id),
      cancelRun: (id, o) => runs.cancelRun(id, o),
      markCancelled: (id, o) => runs.markCancelled(id, o),
      ledgerCounters: () => ({ runs: runs.counters(), stats: stats.counters() }),
      validateManifest: (m, o) => validateForProducer(m, o),
      counters: () => ({ runs: runs.counters(), stats: stats.counters() }),
    }),
    telemetryDefault: 'off',
  };
}
