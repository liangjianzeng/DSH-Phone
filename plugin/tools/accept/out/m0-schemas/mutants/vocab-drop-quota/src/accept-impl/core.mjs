// 判据装配适配器（`--impl core=/abs/path/.../accept-impl/core.mjs` 的加载点）
// ────────────────────────────────────────────────────────────────────────────
// 这里**只做形状适配**，不放业务判定：所有闸门/状态机/配额/准入的真身在 `src/core/**`。
// 与 `tools/accept/lib/contract.mjs` 的 `createMediaCore(opts) → MediaCore` 契约对齐：
//   · `opts.domains` 是判据侧的假 storageDomain（六张域，KvTable 形状），直接喂给 core 的 store；
//   · `opts.approval` 是 `{requests, decide}`，core 的确认票只认它；
//   · `opts.providers` 由判据注入 provider 替身（§2.2 那七个函数）；
//   · `complianceResolver` 在这里给"确认票签过的授权/许可"——真宿主里它来自 `ctx.credentials` + 卡片确认，
//     agent 无法自签（§2.7 合规块），判据里由夹具代签，**不代表产品可以自填**。
//   · `gcSkipStep / persistSkipStep` 是判据的 negative-control 注入位（缺步骤必须被识破）。
'use strict';
import { createMediaKernel } from '../core/kernel.mjs';
import { LICENSE_ENUM } from '../core/manifest.mjs';
import { err } from '../core/errors.mjs';

/** 判据夹具的"已授权"合规位（真宿主＝确认票 + 凭据 ref；这里由夹具代签，见文件头）。 */
const FIXTURE_COMPLIANCE = Object.freeze({
  aiLabel: true,
  watermark: false,
  licenseModel: 'commercial-ok',
  licenseUsage: 'commercial-ok',
  music: [],
  consent: { granted: true, scope: ['store', 'render'], evidenceRef: 'cred:consent/accept-fixture', grantedAt: null, revokedAt: null },
  visibility: 'private',
  ttlMs: null,
  purgedAt: null,
});

/**
 * @param {object} opts
 * @param {{objects:string, workspace:string, temp:string}} opts.home
 * @param {Record<string, any>} opts.domains
 * @param {(level:string, text:string)=>void} [opts.log]
 * @param {() => number} [opts.clock]
 * @param {any[]} [opts.providers]
 * @param {any[]} [opts.models]
 * @param {{requests:any[], decide:(t:any)=>any}} [opts.approval]
 * @param {string|null} [opts.gcSkipStep]
 * @param {string|null} [opts.persistSkipStep]
 * @param {any[]} [opts.egressLog]
 * @param {any} [opts.egress]
 * @param {any} [opts.fleet]
 * @param {any} [opts.probeMedia]
 * @param {object} [opts.config]
 * @returns {any} 契约要求的 `MediaCore`
 */
export function createMediaCore(opts = {}) {
  const { home, domains, log = () => {}, clock = () => Date.now(), providers = [], models = [], approval, gcSkipStep = null, persistSkipStep = null, egressLog = [], egress = null, fleet = null, probeMedia = null, config = {} } = opts;

  const kernel = createMediaKernel({
    home, domains, clock, log, providers, egress, fleet, probeMedia,
    approval: approval ?? { requests: [], decide: () => false },
    complianceResolver: () => ({ ...FIXTURE_COMPLIANCE, consent: { ...FIXTURE_COMPLIANCE.consent, grantedAt: clock() } }),
    faults: { gcSkipStep, persistSkipStep },
    config,
  });
  if (models?.length) void kernel.seedModels(models);

  return {
    // ── contract.mjs 必需成员 ────────────────────────────────────────────
    tools: () => kernel.tools(),
    hostMethods: () => kernel.hostMethods(),
    callHost: (name, args, caller) => kernel.callHost(name, args, caller),
    persistArtifact: (input) => kernel.persistArtifact(input),
    publish: (input) => kernel.publish(input),
    gc: (input) => kernel.gc(input),
    compute: kernel.compute,
    appendStat: (body) => kernel.appendStat(body),
    reconcileRuns: (o) => kernel.reconcileRuns(o),
    metrics: (o) => kernel.metrics(o),
    exportEvents: (o) => kernel.exportEvents(o),
    classifyAttribution: (body) => kernel.classifyAttribution(body),
    recomputeAgg: () => kernel.recomputeAgg(),

    // ── 判据辅助（契约不要求存在，多余成员允许）────────────────────────
    putRun: (r) => kernel.queue.putRun(r),
    getRun: (id) => kernel.queue.getRun(id),
    runsTable: domains.runs.table('runs'),
    eventsTable: domains.stats.table('events'),
    aggTable: domains.stats.table('agg'),
    manifestsTable: domains.assets.table('manifests'),
    deletedTable: domains.assets.table('deleted'),
    bySessionTable: domains.assets.table('bySession'),
    modelsTable: domains.models.table('refs'),
    usedBy: (id) => kernel.usedBy(id),
    seedModels: (list) => kernel.seedModels(list),
    seedServices: (list) => kernel.seedServices(list),
    seedDerivatives: (id, p) => kernel.writeDerivatives(id, p),
    // IPC err.code 的唯一入账口（映射归 core；null 也必须有去处，见 core/ipc_failure_map.mjs）
  recordIpcError: (p) => kernel.recordIpcError(p),
  assertIpcObserved: (ipcCode, ledger) => kernel.assertIpcObserved(ipcCode, ledger),
  // 编排方拿 worker 通道的唯一包装点：出口错误先过唯一入账口再原样抛（core/ipc_ingest.mjs）
  wrapWorkerChannel: (channel, o) => kernel.wrapWorkerChannel(channel, o),
  ingestWorkerError: (err, ctx, o) => kernel.ingestWorkerError(err, ctx, o),
  ipcIngestNotes: () => kernel.ipcIngestNotes(),
  jobSeed: (id, text) => kernel.jobSeed(id, text),
    jobOutputStats: () => kernel.jobOutput,
    /**
     * 扣费**只认调用方给的 `idemKey`**（§2.10：续传/重放不得重复扣 —— 判据 `m0_cloud t2i-offline`
     * 就是同 idemKey 连扣两次断言第二次 `charged:false`）。
     * 没有 idemKey 就退到 `runId`；两个都没有 ⇒ **拒绝扣费**（`DEPENDENCY_MISSING`）。
     * 这里绝不现场生成随机 key：随机 key ＝ 每次都算新的一次生成 ＝ 弱网下反复续传被反复扣，
     * 正是"偷扣"，也是本适配层曾经的真实事故（2026-12-04 lead 复现，见 git 记录）。
     */
    chargeQuota: ({ sessionId = 'ses', idemKey = null, runId = null, amount = 0, rerun = false, provider = null } = {}) => {
      const key = idemKey ?? runId;
      if (!key) {
        return Promise.reject(err('DEPENDENCY_MISSING', 'chargeQuota 需要 idemKey（或 runId 兜底）——无幂等键不许扣费，否则 SSE 续传会重复扣配额', {
          reasons: ['missing:idemKey'], nextAction: '把 RunRecord.idemKey 传进来（§2.6），别指望适配层现场编一个',
        }));
      }
      return kernel.quota.charge({ sessionId, idemKey: key, runId, provider, usage: { gpuMs: amount }, rerun });
    },
    quotaOf: (sessionId = 'ses') => kernel.quota.snapshot(sessionId),
    submitIdempotent: ({ run, doSubmit }) => kernel.queue.submitIdempotent({ run, doSubmit }),
    watchWorker: (o) => kernel.queue.watchWorker(o),
    withTimeout: (o) => kernel.queue.withTimeout(o),
    registerProvider: (name, provider) => kernel.registerProvider(provider, { name }),
    counters: () => kernel.counters(),
    approvalRequests: () => kernel.approvalRequests(),
    statAppender: kernel.store.statAppender,
    egressLog,
    /** 判据可读的内部件（不参与判定，只为把断言写清楚）。 */
    kernel,
  };
}

export const ACCEPT_IMPL_META = Object.freeze({
  name: 'dsh-media-core/accept-impl',
  kind: 'real',
  note: '真实现（core 内核）经判据适配器暴露；LICENSE_ENUM 供夹具自检引用。',
  LICENSE_ENUM,
});
