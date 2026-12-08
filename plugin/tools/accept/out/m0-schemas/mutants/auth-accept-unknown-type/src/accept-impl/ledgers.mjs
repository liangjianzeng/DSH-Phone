// 验收适配层：把**两本账的真实现**挂到 `tools/accept` 的实现装配点上
// ────────────────────────────────────────────────────────────────────────────
// 装配点（`tools/accept/lib/contract.mjs` 的解析顺序）认 `core` 这个被测物名：
//
//   node tools/accept/m0_ledgers.mjs --case stats \
//        --impl core=$(pwd)/dsh-media-core/src/accept-impl/ledgers.mjs
//   或 DSH_ACCEPT_IMPL_CORE=<同上绝对路径>
//
// 导出口：
//   · `createMediaCore(opts)` —— 满足 `CONTRACT.core` 的形状（缺成员＝BAD_SPEC，装配即拒）。
//   · `createLedgers(opts)`   —— 预留给 `ledgers` 独立槽位（harness 现在还没有这个槽，
//     见交给 lead 的 harness 改动清单）。
//
// **诚实边界**（这条是本文件的存在理由）：本适配层只把 **M0-04/05/12/13 名下的成员**
// 换成真实现（两本账 + 导出面 + 指标 + 落库前的 producer/required 矩阵校验 + 缓存回放
// 不算生成的闸门）。`tools / hostMethods / callHost / publish / gc / compute /
// classifyAttribution` 属 M0-14/16/17/18 与 §2.9（另两条线名下），本层**不代打替身**：
// 调用它们会抛 `DEPENDENCY_MISSING` 并点名归属，而不是悄悄拿 Lane A 的骨架替身判绿。
// 想让整条 core 面一起变真，就显式注入组合底座（见 `resolveBase`）。
'use strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { createLedgers } from '../ledgers/index.mjs';
import { validateForProducer, assertValidForProducer, scanSettlement, columnsOutOfWhitelist } from '../ledgers/validate.mjs';
import { mediaError } from '../ledgers/errors.mjs';
import { PHYSICAL_COLUMNS } from '../ledgers/vocab.mjs';

/** 本适配层真正落地的成员（判据里"我负责的"就是这些）。 */
export const REAL_MEMBERS = Object.freeze([
  'appendStat', 'reconcileRuns', 'metrics', 'exportEvents', 'recomputeAgg', 'statAppender',
  'putRun', 'getRun', 'listRuns', 'transition', 'attachExternalId', 'registerRefPaths',
  'recordUsage', 'acquireLease', 'releaseLease', 'markCancelling', 'commitGeneration',
  'assertCountableForPersist', 'archiveOldRuns', 'validateManifest',
]);
/** 契约要求存在、但归属另两条线的成员（调用即 DEPENDENCY_MISSING，除非注入底座）。 */
export const DELEGATED_MEMBERS = Object.freeze([
  'tools', 'hostMethods', 'callHost', 'publish', 'gc', 'compute', 'classifyAttribution',
  // 判据会无条件调用的 core 面辅助成员：没有底座时**照实抛 DEPENDENCY_MISSING**，
  // 不能留 TypeError（`core.seedModels is not a function` → 用例 exit 3，比判红更难读）。
  'seedModels', 'seedServices', 'seedDerivatives', 'registerProvider', 'chargeQuota',
  'submitIdempotent', 'watchWorker', 'withTimeout', 'manifestsTable', 'deletedTable',
]);
const OWNER = {
  tools: 'M0-14（四工具）', hostMethods: 'M0-14', callHost: 'M0-14',
  publish: 'M0-17（publish fail-closed）', gc: 'M0-18（资产 GC）',
  compute: 'M0-14/§2.9（显存准入）', classifyAttribution: '§2.9（归因）',
  persistArtifactWrite: 'M0-16（落库闸门：实体字节落盘 / media_models 对账 / 墓碑）',
  seedModels: 'M0-16（media_models 播种）', seedServices: 'M0-17（service 托管播种）',
  seedDerivatives: 'M0-16（派生产物）', registerProvider: 'M0-15（provider 注册）',
  chargeQuota: 'M0-14（配额）', submitIdempotent: 'M0-06/15（幂等提交）',
  watchWorker: 'M0-08（worker 心跳）', withTimeout: 'M0-06（超时兜底）',
  manifestsTable: 'M0-16（media_assets.manifests）', deletedTable: 'M0-18（墓碑表）',
};

/**
 * 解析"组合底座"：另两条线的真 core 落地后，注入它即可让整条 core 面一起变真。
 * 优先级：`opts.base`（对象）→ `DSH_MEDIA_ACCEPT_BASE_CORE=<绝对路径>` → 同包兄弟模块。
 * 找不到就返回 null —— 那时非账本成员一律抛错，**绝不退回 Lane A 替身**。
 */
async function resolveBase(opts) {
  if (opts && opts.base && typeof opts.base.persistArtifact === 'function') return { base: opts.base, from: 'opts.base' };
  const env = process.env.DSH_MEDIA_ACCEPT_BASE_CORE;
  const cands = [];
  if (env) cands.push({ p: env, from: 'DSH_MEDIA_ACCEPT_BASE_CORE' });
  for (const rel of ['../core/accept-impl.mjs', '../core/index.mjs', '../index.mjs']) {
    cands.push({ p: path.resolve(path.dirname(new URL(import.meta.url).pathname), rel), from: 'sibling' });
  }
  for (const c of cands) {
    if (!c.p || !fs.existsSync(c.p)) continue;
    try {
      const mod = await import(pathToFileURL(c.p).href);
      const factory = mod.createMediaCore;
      if (typeof factory !== 'function') continue;
      const obj = factory({ ...opts, __composedBy: 'ledgers-accept-impl' });
      if (obj && typeof obj.persistArtifact === 'function') return { base: obj, from: `${c.from}=${c.p}` };
    } catch { /* 兄弟模块还没落地：忽略，非账本成员会照实抛错 */ }
  }
  return { base: null, from: null };
}

/**
 * 契约工厂（`CONTRACT.core.factory`）。
 * @param {object} opts `{home, domains, clock, log, telemetry, base}`
 */
export function createMediaCore(opts = {}) {
  const { home, domains, clock = () => Date.now(), log = () => {} } = opts;
  if (!domains || !domains.runs || !domains.stats) {
    throw mediaError('DEPENDENCY_MISSING', 'accept-impl/ledgers：需要 domains.runs / domains.stats（判据的 makeDomains 提供）');
  }
  const ledgers = createLedgers({ domains, clock, log, telemetry: opts.telemetry === true });
  const { runs, stats } = ledgers;
  /** 底座是异步解析的：第一次用到非账本成员时再等它（不影响账本用例的同步启动）。 */
  let basePromise = null;
  const getBase = () => (basePromise || (basePromise = resolveBase(opts)));

  const notLanded = (member) => async function (...args) {
    const { base, from } = await getBase();
    const lookup = (o, p) => p.split('.').reduce((cur, k) => (cur == null ? undefined : cur[k]), o);
    const fn = base ? lookup(base, member) : undefined;
    if (typeof fn === 'function') return fn.apply(member.startsWith('compute.') ? base.compute : base, args);
    const owner = OWNER[member.split('.')[0]] || OWNER[member] || '另两条线';
    throw mediaError(
      'DEPENDENCY_MISSING',
      `${member}() 属 ${owner}，尚未落地；两本账适配层不代打替身。` +
      `想跑通整条 core 面：注入 DSH_MEDIA_ACCEPT_BASE_CORE=<core lane 的 accept 实现路径>`,
      { member, owner, base: from || null },
    );
  };

  /**
   * 表型成员（`core.manifestsTable()` 这种"访问器返回 KvTable"）：底座在就转给它，
   * 不在就每个方法各自抛 DEPENDENCY_MISSING —— 判据拿到的是可读的归属点名，不是 TypeError。
   */
  const notLandedTable = (name) => {
    const call = (method) => async function (...args) {
      const { base, from } = await getBase();
      const t = typeof base?.[name] === 'function' ? base[name]() : base?.[name];
      if (t && typeof t[method] === 'function') return t[method](...args);
      throw mediaError(
        'DEPENDENCY_MISSING',
        `${name}().${method}() 属 ${OWNER[name] || '另两条线'}，尚未落地；两本账不代打替身。` +
        `注入 DSH_MEDIA_ACCEPT_BASE_CORE=<core lane 的 accept 实现路径> 即转真`,
        { member: `${name}().${method}`, base: from || null },
      );
    };
    return Object.fromEntries(['get', 'put', 'entries', 'keys', 'size', 'delete', 'deleteMany', 'update'].map((m) => [m, call(m)]));
  };

  // ── 落库闸门的**账本半边**（M0-16 的矩阵校验与缓存回放判据归这里）──────
  const persistArtifact = async (input = {}) => {
    const { bytes, manifest, models, runId, cacheReplay } = input;
    if (!Buffer.isBuffer(bytes)) throw mediaError('BAD_SPEC', 'persistArtifact 需要产物字节 Buffer（core 实测，不信 provider 自报）');
    if (!manifest || typeof manifest !== 'object') throw mediaError('BAD_SPEC', 'persistArtifact 需要 manifest 对象');
    // ① 缓存回放不算一次生成：真相取自 media_stats 的最后一条 settle（唯一数据源）
    if (cacheReplay === true) {
      throw mediaError('BAD_SPEC', '该提交是全节点缓存回放（execution_cached 全命中）：不得计为一次生成，拒绝落库资产', {
        reasons: [`CACHE_REPLAY_NOT_A_GENERATION:${runId || 'unknown'}`],
      });
    }
    if (runId) await runs.assertCountableForPersist(runId);
    // ② 身份块由 core 实测（sha256）：自报不符即丢弃，bytes 由实测补齐
    const m = structuredClone(manifest);
    const computedId = 'sha256:' + crypto.createHash('sha256').update(bytes).digest('hex');
    if (m.id && m.id !== 'sha256:RECOMPUTED' && m.id !== computedId) {
      throw mediaError('BAD_SPEC', `manifest.id 与实测 sha256 不符（${m.id} ≠ ${computedId}）→ 丢弃`);
    }
    m.id = computedId;
    m.bytes = bytes.length;
    // ③ 自报 vs 实测：以 core 为准，差异写 truth.mismatch[]（publish 随后 fail-closed）
    m.truth = m.truth || {};
    m.truth.mismatch = Array.isArray(m.truth.mismatch) ? [...m.truth.mismatch] : [];
    const rep = m.reported || {};
    if (rep.bytes != null && rep.bytes !== bytes.length) m.truth.mismatch.push(`reported.bytes=${rep.bytes}!=measured=${bytes.length}`);
    if (rep.dims?.w != null && m.width != null && rep.dims.w !== m.width) m.truth.mismatch.push(`reported.dims.w=${rep.dims.w}!=measured=${m.width}`);
    if (rep.duration != null && m.durationMs != null && rep.duration !== m.durationMs) m.truth.mismatch.push(`reported.duration=${rep.duration}!=measured=${m.durationMs}`);
    // ④ **申报面**先过一道（不同 producer 的必填集不同），再按 core 终稿面全量卡
    const declared = validateForProducer(m, { producer: 'provider' });
    log('gate', `申报面校验 ${declared.ok ? 'ok' : declared.reasons.join(', ')}`);
    assertValidForProducer(m, { producer: 'core' });
    // ⑤ 结算字段不得混进入库面（开源定位：只有物理量）
    const settleHits = scanSettlement(Object.keys(m), 'manifest');
    if (settleHits.length) throw mediaError('BAD_SPEC', `manifest 混进结算类字段：${settleHits.join(', ')}`, { reasons: settleHits });
    // ⑥ 实体落盘 / media_models 对账 / 墓碑命中属 M0-16 —— 交给底座，没有底座就照实抛错
    const { base, from } = await getBase();
    if (base && typeof base.persistArtifact === 'function') return base.persistArtifact({ ...input, manifest: m });
    throw mediaError(
      'DEPENDENCY_MISSING',
      `矩阵校验已通过，但"实体字节落盘 / media_models 对账 / 墓碑"属 ${OWNER.persistArtifactWrite}，` +
      `尚未落地 → 适配层不代写资产。校验结论：checked=${m ? Object.keys(m).length : 0} id=${computedId.slice(0, 18)}…`,
      { member: 'persistArtifactWrite', validated: true, manifest: m },
    );
  };

  const core = {
    // ── 契约成员（账本名下：真实现）────────────────────────────────────
    appendStat: (body) => ledgers.appendStat(body),
    reconcileRuns: (o) => ledgers.reconcileRuns(o),
    metrics: () => ledgers.metrics(),
    exportEvents: (o) => ledgers.exportEvents(o),
    // ── 契约成员（另两条线名下：注入底座才可用，否则照实抛错）──────────
    tools: notLanded('tools'),
    hostMethods: notLanded('hostMethods'),
    callHost: notLanded('callHost'),
    publish: notLanded('publish'),
    gc: notLanded('gc'),
    classifyAttribution: notLanded('classifyAttribution'),
    // 判据会无条件调用的 core 面辅助成员（缺了会让用例 exit 3 而不是判红）
    seedModels: notLanded('seedModels'), seedServices: notLanded('seedServices'),
    seedDerivatives: notLanded('seedDerivatives'), registerProvider: notLanded('registerProvider'),
    chargeQuota: notLanded('chargeQuota'), submitIdempotent: notLanded('submitIdempotent'),
    watchWorker: notLanded('watchWorker'), withTimeout: notLanded('withTimeout'),
    manifestsTable: () => notLandedTable('manifestsTable'),
    deletedTable: () => notLandedTable('deletedTable'),
    log: (level, text) => log(typeof level === 'string' ? level : 'info', String(text ?? '')),
    compute: {
      snapshot: notLanded('compute.snapshot'),
      reserve: notLanded('compute.reserve'),
      release: notLanded('compute.release'),
    },
    persistArtifact,

    // ── 契约不要求、但判据/宿主需要的账本成员 ─────────────────────────
    recomputeAgg: () => ledgers.recomputeAgg(),
    statAppender: {
      seqKey: (n) => stats.seqKey(n),
      append: (b) => stats.append(b),
      heal: () => stats.heal(),
      gaps: () => stats.gaps(),
    },
    runsTable: runs.runsTable,
    archiveTable: runs.archiveTable,
    eventsTable: stats.eventsTable,
    aggTable: stats.aggTable,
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
    nextRunId: (tag) => runs.nextRunId(tag),
    validateManifest: (m, o) => validateForProducer(m, o),
    heal: () => stats.heal(),
    gaps: () => stats.gaps(),
    readEventsAfter: (o) => stats.readAfter(o),
    ledgerCounters: () => ledgers.counters(),
    // 导出面的词表机检结论单独给一份（判据要"抓到注入的结算字段"，所以只报不抛）
    auditVocabulary: async () => {
      const exp = await ledgers.exportEvents();
      const keys = new Set();
      for (const r of exp.rows) for (const k of Object.keys(r)) keys.add(k);
      return {
        columns: exp.columns,
        settlementHits: scanSettlement([...keys], 'rows'),
        outOfWhitelist: columnsOutOfWhitelist(exp.columns),
        whitelist: PHYSICAL_COLUMNS,
        telemetryDefault: exp.telemetryDefault,
      };
    },
    implSurface: () => ({
      name: 'ledgers(M0-04/05/12/13)',
      real: [...REAL_MEMBERS],
      delegated: DELEGATED_MEMBERS.map((m) => ({ member: m, owner: OWNER[m] })),
      home: home ? home.root : null,
    }),
  };
  return core;
}

/** 预留给 harness 的 `ledgers` 独立槽位（`CONTRACT.ledgers.factory`）。 */
export { createLedgers };
export const DSH_ACCEPT_IMPL = {
  name: 'ledgers',
  covers: ['M0-04', 'M0-05', 'M0-12', 'M0-13'],
  realMembers: REAL_MEMBERS,
  delegatedMembers: DELEGATED_MEMBERS,
};
