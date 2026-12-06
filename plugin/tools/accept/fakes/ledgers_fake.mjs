// fakes/ledgers_fake.mjs · 两本账的**骨架替身**（Lane A）
// ────────────────────────────────────────────────────────────────────────────
// 存在理由：`CONTRACT.ledgers` 是个独立被测物槽位，真实现是
//   `dsh-media-core/src/ledgers/index.mjs:createLedgers`（适配层 `src/accept-impl/ledgers.mjs`）。
// 真实现没落地时，自动发现必须能兜到一份**形状齐全但不冒充真判据**的替身，并且输出里
// 明打 `impl ledgers=fake`（--strict 下计红）。
//
// 实现取向：能借 `core_fake` 的 ledger 面就借（同一份 append-only 约定，别在两处各写一套），
// 借不到的（listRuns/transition/commitGeneration/asCoreStore…）给最小可用实现。
// 装配优先级由 `composeLedgerCore` 决定：**账本成员只要 ledgers 是真实现就用 ledgers**，
// 两边都是替身时保持用 core 的那份（不改变历史判据行为）。
'use strict';
import { createMediaCore as fakeCore } from './core_fake.mjs';

export function createLedgers(opts = {}) {
  const core = fakeCore(opts);
  const { runsTable, eventsTable, aggTable, statAppender } = core;
  const clock = opts.clock || (() => Date.now());
  let runSeq = 0;

  const runs = {
    runsTable, archiveTable: runsTable,
    putRun: (r, o) => core.putRun(r, o),
    getRun: (id) => core.getRun(id),
    listRuns: async (o = {}) => (await runsTable.entries()).map(([, v]) => v)
      .filter((r) => !o.state || r.state === o.state).slice(0, o.limit ?? 500),
    transition: async (id, next, patch = {}) => {
      const cur = await core.getRun(id);
      if (!cur) return { ok: false, reason: 'RUN_NOT_FOUND' };
      await runsTable.put(id, { ...cur, ...patch, state: next, updatedAt: clock() });
      return { ok: true, run: { ...cur, ...patch, state: next } };
    },
    attachExternalId: async (id, externalId) => {
      const cur = await core.getRun(id);
      if (!cur) return { ok: false, reason: 'RUN_NOT_FOUND' };
      await runsTable.put(id, { ...cur, externalId });
      return { ok: true };
    },
    registerRefPaths: async (id, entries) => {
      const cur = (await core.getRun(id)) || {};
      await runsTable.put(id, { ...cur, refPaths: entries });
      return { ok: true, count: entries.length };
    },
    recordUsage: async (id, usage) => ({ ok: true, runId: id, usage: (await core.getRun(id))?.usage || usage }),
    acquireLease: async (id, o = {}) => ({ ok: true, runId: id, holder: o.holder || 'fake', until: clock() + (o.ttlMs || 30000) }),
    releaseLease: async (id) => ({ ok: true, runId: id }),
    markCancelling: async (id) => ({ ok: true, runId: id, state: 'cancelling' }),
    commitGeneration: async (id, c = {}) => ({ ok: true, runId: id, counted: true, ...c }),
    assertCountableForPersist: async (id) => {
      const r = await core.getRun(id);
      if (!r) return { ok: false, reason: 'RUN_NOT_FOUND' };
      return { ok: r.state !== 'failed', state: r.state };
    },
    archiveOldRuns: async () => ({ moved: 0, kept: (await runsTable.entries()).length }),
    nextRunId: (tag = 'mr') => `${tag}-${String(++runSeq).padStart(6, '0')}`,
    counters: () => ({ runs: null, stats: null, note: '骨架替身不维护全局计数器（真实现由账本线给）' }),
  };
  const stats = {
    eventsTable, aggTable,
    append: (b) => core.appendStat(b),
    seqKey: (n, p, w) => statAppender.seqKey(n, p, w),
    appendRaw: (b) => statAppender.append(b),
    heal: () => statAppender.heal(),
    gaps: (o) => statAppender.gaps(o),
    recomputeAgg: () => core.recomputeAgg(),
    exportEvents: (o) => core.exportEvents(o),
    readAfter: (o) => core.exportEvents(o),
    counters: () => (typeof core.counters === 'function' ? core.counters() : { events: null, note: '骨架替身不维护全局计数器' }),
  };
  // 真实现的 metrics 是**可调用的**（createMetrics 返回 metrics 函数），替身同形
  const metrics = Object.assign(() => core.metrics(), { summary: () => core.metrics(), threeCalibers: () => core.metrics() });

  return {
    runs, stats, metrics,
    // 平铺面（契约要求的那批）
    appendStat: (b) => core.appendStat(b),
    reconcileRuns: (o) => core.reconcileRuns(o),
    exportEvents: (o) => core.exportEvents(o),
    recomputeAgg: () => core.recomputeAgg(),
    gaps: (o) => statAppender.gaps(o),
    heal: () => statAppender.heal(),
    putRun: (r, o) => runs.putRun(r, o),
    getRun: (id) => runs.getRun(id),
    listRuns: (o) => runs.listRuns(o),
    transition: (id, n, p, o) => runs.transition(id, n, p, o),
    assertCountableForPersist: (id) => runs.assertCountableForPersist(id),
    commitGeneration: (id, c) => runs.commitGeneration(id, c),
    asCoreStore: () => ({
      runsTable: () => runsTable, archiveTable: () => runsTable, eventsTable: () => eventsTable, aggTable: () => aggTable,
      appendStat: (b) => core.appendStat(b), heal: () => statAppender.heal(), gaps: () => statAppender.gaps(),
      statAppender, recomputeAgg: () => core.recomputeAgg(),
      putRun: (r, o) => runs.putRun(r, o), getRun: (id) => runs.getRun(id),
      reconcileRuns: (o) => core.reconcileRuns(o), commitGeneration: (id, c) => runs.commitGeneration(id, c),
    }),
    /** 替身自证：判据/报告里能看出这一路是骨架而不是账本线真实现。 */
    implSurface: () => ({ name: 'ledgers(骨架替身)', fake: true, real: [], delegated: ['append-only 约定', 'reconcile', 'metrics 三口径', '导出词表'] }),
  };
}
