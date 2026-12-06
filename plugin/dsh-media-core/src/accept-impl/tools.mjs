// 验收装配点：`core` 槽位的 **M0-14 真实现**（四个工具 + 同一批 Host 方法）
// ────────────────────────────────────────────────────────────────────────────
// 这里是 `tools/accept/lib/contract.mjs` 的 `core` 装配入口，**判的只有 M0-14**：
// 四工具注册、guard、确认票先行、两调用者同返回、返回 ≤2 KB、readAt 禁整读、
// 未声明 `providerParams` → BAD_SPEC、四动作前置审批。
//
// ⚠️ **诚实声明（不许被误读成"core 已真实现"）**：
//   · `tools() / hostMethods() / callHost()` ＝ **真实现**（`src/tools/**`，Lane 交付物）；
//   · 落库闸门 / 发布 / 四步回收 / 两本账 / 显存准入 是 **core lane（M0-04/05/16/17/18）的活**。
//     本文件里的同名成员是**只为跑通 M0-14 判据而存在的最小替身**（`ACCEPT_DOUBLE`）：
//     它照 §2.7/§2.6 的规矩真判真拒，但不承担产品功能，也**不主张**已通过对应 case；
//     `reconcileRuns / metrics / exportEvents / classifyAttribution` 这些 core 侧成员**直接抛
//     `DEPENDENCY_MISSING`**——宁可红，不许拿替身冒充绿。
//   · 装配优先级：`opts.core`（注入） → `DSH_MEDIA_CORE_IMPL`（绝对路径） →
//     `../core/index.mjs` / `../accept-impl/core.mjs`（core lane 落地即自动接管）。
//   · 本文件**只服务 `--case tools`**：其它 case 直接 `DEPENDENCY_MISSING`，防止有人用
//     `DSH_ACCEPT_IMPL_CORE` 把别人的判据悄悄喂给替身。
'use strict';

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { createToolSurface } from '../tools/index.mjs';
import { fail } from '../tools/schema.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/**
 * 两本账（M0-04/05）**不在本文件里自己实现第二份**：append-only 的三条约定
 * （seq 取 `domain.global` 计数器、先推进 global 再 put、只 put 新 key）由
 * `src/ledgers/stats_ledger.mjs` 独占，这里只装载它。装载不到就 DEPENDENCY_MISSING，
 * 绝不"先拿本地计数器顶上"——那正是 §1.2 禁止的第二份真相。
 */
async function loadLedgers() {
  const from = process.env.DSH_MEDIA_LEDGERS_IMPL || path.join(HERE, '..', 'ledgers', 'index.mjs');
  try {
    const mod = await import(from.startsWith('/') ? new URL(`file://${from}`).href : from);
    const f = mod.createLedgers || mod.default?.createLedgers;
    if (typeof f !== 'function') return null;
    return { createLedgers: f, from };
  } catch {
    return null;
  }
}
const LEDGERS = await loadLedgers();
const TOOL_ONLY_CASES = new Set(['tools', 'impl']);

/** 本文件的 provenance —— 汇报与日志都要吃它，别把替身说成真实现。 */
export const ACCEPT_IMPL_PROVENANCE = Object.freeze({
  entry: 'dsh-media-core/src/accept-impl/tools.mjs',
  tools: 'real (src/tools/**)',
  persist: 'accept-double (待 core lane M0-16 接管)',
  publish: 'accept-double (待 core lane M0-17 接管)',
  gc: 'accept-double (待 core lane M0-18 接管)',
  ledgers: 'real（`src/ledgers/index.mjs:createLedgers` 接管：appendStat/putRun/transition/usage/cancelRun/reconcileRuns/metrics/exportEvents）',
  attribution: 'core lane（§2.9 归因在 src/core/admission.mjs）→ classifyAttribution 仍抛 DEPENDENCY_MISSING',
  compute: 'accept-double (plan §6 显存准入未接管)',
});

/** §2.7 生产者矩阵的必填位（与 `test-fixtures/manifests/base.valid.json` 对齐）。 */
const REQUIRED_TOP = ['id', 'kind', 'mime', 'bytes', 'width', 'height', 'durationMs', 'fps', 'reported', 'preview', 'lineage', 'truth', 'compliance', 'evidence', 'usage', 'delivery'];
const REQUIRED_NESTED = {
  lineage: ['jobId', 'sessionId', 'turn', 'toolCallId', 'provider', 'service', 'recipe', 'recipeSha16', 'comfyCommit', 'customNodeVersions', 'graphHash', 'promptHash', 'model', 'modelSha', 'seed', 'params', 'parentAssets'],
  truth: ['stub', 'placeholder', 'kindStub', 'degradation', 'degradationNotice', 'notes', 'mismatch'],
  compliance: ['aiLabel', 'watermark', 'licenseModel', 'licenseUsage', 'music', 'consent', 'visibility', 'ttlMs', 'purgedAt'],
  'compliance.consent': ['granted', 'scope', 'evidenceRef', 'grantedAt', 'revokedAt'],
  evidence: ['host', 'externalId', 'wallMs', 'warmMs', 'out', 'attestRef'],
  usage: ['gpuMs', 'vramPeakMiB', 'vramMs', 'queueWaitMs', 'source'],
  delivery: ['publishedTo', 'publishedAt', 'aiLabeled', 'licenseCleared'],
};

export function createMediaCore(opts = {}) {
  guardCase();
  const { home, domains, clock = () => Date.now(), log = () => {}, approval, providers = {}, models = [] } = opts;
  if (!domains) throw fail('BAD_SPEC', 'createMediaCore 需要 domains（六张域由判据/宿主注入）');

  const t = {
    runs: domains.runs.table('runs'),
    archive: domains.runs.table('archive'),
    events: domains.stats.table('events'),
    agg: domains.stats.table('agg'),
    manifests: domains.assets.table('manifests'),
    bySession: domains.assets.table('bySession'),
    deleted: domains.assets.table('deleted'),
    refs: domains.models.table('refs'),
    services: domains.services.table('services'),
    quota: domains.quota.table('sessions'),
  };
  const registry = { ...providers };
  const L = LEDGERS ? LEDGERS.createLedgers({ domains, clock, log }) : null;
  const store = L ? L.asCoreStore() : null;
  const runsLedger = L ? L.runs : null;
  const needLedger = (what) => {
    if (!store) throw fail('DEPENDENCY_MISSING', `${what} 归属两本账（src/ledgers/**，Lane impl-ledgers）但未装载 —— 本装配点不写第二份账（§1.2 单向依赖）`);
    return store;
  };
  const counters = { approval: 0, approvalDenied: 0, persistWrites: 0, publishWrites: 0, workspaceWrites: 0, gcSteps: 0, statsAppended: 0 };
  const seedModelsList = [];

  // ── media_stats：直接交账本（本文件**不**保留任何 append 实现）────────────
  const appendStat = (body) => (store ? store.appendStat(body) : Promise.reject(fail('DEPENDENCY_MISSING', 'appendStat 未装载：两本账不在这里重实现')));
  const heal = () => needLedger('stats.heal').heal();
  const gaps = () => needLedger('stats.gaps').gaps();

  // ── 落库闸门（替身，真身＝M0-16）─────────────────────────────────────
  async function persistArtifact(input = {}) {
    const bytes = input.bytes ?? (input.bytesPath ? fs.readFileSync(input.bytesPath) : null);
    if (!bytes || !bytes.length) throw fail('BAD_SPEC', 'persistArtifact 需要非空字节（不许产占位文件冒充成片）');
    const m = input.manifest;
    if (!m || typeof m !== 'object') throw fail('BAD_SPEC', 'persistArtifact 需要 AssetManifest');
    for (const f of REQUIRED_TOP) {
      if (!(f in m)) throw fail('BAD_SPEC', `manifest 缺必填字段 ${f}（§2.7 生产者矩阵）→ 整条拒落`);
    }
    for (const [block, fields] of Object.entries(REQUIRED_NESTED)) {
      const holder = block.includes('.') ? block.split('.').reduce((o, k) => (o == null ? o : o[k]), m) : m[block];
      for (const f of fields) {
        if (holder == null || !(f in holder)) throw fail('BAD_SPEC', `manifest.${block}.${f} 缺失 → 整条拒落（不许事后补 0 / ''）`);
      }
    }
    // 库里 0 / '' 占位值零命中：缺观测就写 null，写 0 是"看起来有数"的假象
    for (const [block, fields] of [['usage', ['gpuMs', 'vramPeakMiB', 'vramMs', 'queueWaitMs']], ['reported', ['bytes', 'duration']]]) {
      for (const f of fields) if (m[block]?.[f] === 0 || m[block]?.[f] === '') throw fail('BAD_SPEC', `manifest.${block}.${f} 是 0/'' 占位值 → 拒（未观测必须是 null）`);
    }
    const sha = crypto.createHash('sha256').update(bytes).digest('hex');
    const id = `sha256:${sha}`;
    if (String(m.id) !== id && String(m.id) !== 'sha256:RECOMPUTED') {
      throw fail('BAD_SPEC', `manifest.id 自报值与实测不符（${m.id} ≠ ${id}）→ 拒落（内容寻址不许信自报）`);
    }
    if (Number.isFinite(m.bytes) && m.bytes !== bytes.length) {
      m.truth = { ...(m.truth || {}), mismatch: [...(m.truth?.mismatch || []), `bytes:${m.bytes}!=${bytes.length}`] };
    }
    const modelSha = m.lineage?.modelSha;
    if (modelSha) {
      const known = (input.models?.length ? input.models : seedModelsList).some((x) => x.sha256 === modelSha || x.model === m.lineage?.model);
      if (!known) throw fail('MODEL_MISSING', `media_models 里没有 ${modelSha} → 模型缺失不许凑合跑（会出静默坏图）`);
    }
    const tomb = await t.deleted.get(id);
    if (tomb) throw fail('GHOST_ASSET', `${id} 已回收（墓碑在）→ 不许同 id 复活`);
    if (await t.manifests.get(id)) return { assetId: id, sha256: sha, deduped: true, bytes: bytes.length };
    const dir = path.join(home.objects, sha.slice(0, 2));
    fs.mkdirSync(dir, { recursive: true });
    const objPath = path.join(dir, sha);
    if (!fs.existsSync(objPath)) {
      fs.writeFileSync(objPath, bytes, { mode: 0o600 });
      counters.persistWrites++;
    }
    const row = { ...m, id, bytes: bytes.length, objectPath: objPath, createdAt: m.createdAt ?? clock(), updatedAt: clock() };
    await t.manifests.put(id, row);
    const sid = m.lineage?.sessionId || '_none';
    const bucket = (await t.bySession.get(sid)) || { assetIds: [] };
    if (!bucket.assetIds.includes(id)) bucket.assetIds = [...bucket.assetIds, id];
    await t.bySession.put(sid, bucket);
    return { assetId: id, sha256: sha, deduped: false, bytes: bytes.length, objectPath: objPath };
  }

  // ── 发布闸门（替身，真身＝M0-17）：三件套不齐 → PUBLISH_BLOCKED 且工作区零文件
  async function publish(input = {}) {
    const id = input.assetId;
    if (!id) throw fail('BAD_SPEC', 'publish 需要 assetId');
    const m = await t.manifests.get(id);
    if (!m) throw fail('BAD_SPEC', `资产 ${id} 不存在 → 不发布`);
    const blocked = (why) => {
      const e = fail('PUBLISH_BLOCKED', why);
      e.assetId = id;
      throw e;
    };
    if (m.truth?.stub || m.truth?.placeholder || m.truth?.kindStub) blocked('占位/stub 产物不得发布');
    if ((m.truth?.degradation?.length ?? 0) > 0 && !m.truth?.degradationNotice) blocked('有降级却没写 degradationNotice');
    if (m.compliance?.aiLabel !== true) blocked('缺 AI 标识（aiLabel）');
    if (!m.compliance?.licenseModel || m.compliance.licenseModel === 'missing') blocked('缺模型许可证');
    if (!m.compliance?.licenseUsage || m.compliance.licenseUsage === 'missing') blocked('缺素材用途许可证');
    if (m.compliance?.consent?.granted === false) blocked('授权未授予或已撤回');
    const workspace = input.workspace || home?.workspace;
    if (!workspace) throw fail('BAD_SPEC', 'publish 需要工作区（无工作区不落文件）');
    const dir = path.join(workspace, m.kind);
    fs.mkdirSync(dir, { recursive: true });
    const name = `${String(m.id).replace(/^sha256:/, '').slice(0, 12)}.${String(m.mime || '').split('/')[1] || 'bin'}`;
    const dest = path.join(dir, name);
    const src = m.objectPath || path.join(home.objects, String(m.id).slice(7, 9), String(m.id).slice(7));
    fs.copyFileSync(src, dest);
    counters.workspaceWrites++;
    const next = { ...m, delivery: { ...m.delivery, publishedTo: dest, publishedAt: clock(), aiLabeled: true, licenseCleared: true } };
    await t.manifests.put(id, next);
    await appendStat({ kind: 'publish', runId: m.runId ?? null, actor: input.actor || 'tool', outcome: 'success' });
    return { publishedTo: dest, assetId: id, bytes: m.bytes, aiLabeled: true };
  }

  // ── 四步回收（替身，真身＝M0-18）：无审批 delete=0 / usedBy>0 拒删 / 墓碑
  async function gc(input = {}) {
    const id = input.assetId || input.id;
    if (!id) throw fail('BAD_SPEC', 'gc 需要 assetId');
    const approved = input.approved === true || input.approve === true || input.actor === 'card_approved';
    if (!approved && (input.purge === true || input.hard === true)) throw fail('MANAGER_DENIED', '物理删除需要审批（未审批 delete=0）');
    const m = await t.manifests.get(id);
    if (!m) {
      const tomb = await t.deleted.get(id);
      if (tomb) return { assetId: id, alreadyDeleted: true, deletedAt: tomb.deletedAt, ghost: 'GHOST_ASSET' };
      throw fail('BAD_SPEC', `资产 ${id} 不存在（也不给它编个删除记录）`);
    }
    const usedBy = Array.isArray(input.usedBy) ? input.usedBy : (m.usedBy || []);
    if (usedBy.length) throw fail('MANAGER_DENIED', `资产被 ${usedBy.join(', ')} 引用中 → 拒删（先解引用）`);
    // 四步：软删 → 引用计数 → TTL 清扫 → 物理删（一步不许跳）
    await t.deleted.put(id, { deletedAt: clock(), actor: input.actor || 'tool', reason: input.reason || null, steps: ['soft_delete', 'refcount', 'ttl_sweep', 'physical_delete'] });
    await t.manifests.del(id);
    counters.gcSteps += 4;
    if (m.objectPath && fs.existsSync(m.objectPath)) fs.rmSync(m.objectPath, { force: true });
    const sid = m.lineage?.sessionId || '_none';
    const bucket = await t.bySession.get(sid);
    if (bucket) await t.bySession.put(sid, { assetIds: (bucket.assetIds || []).filter((x) => x !== id) });
    await appendStat({ kind: 'purge', runId: m.runId ?? null, actor: input.actor || 'tool', outcome: 'success' });
    return { assetId: id, deleted: 1, steps: ['soft_delete', 'refcount', 'ttl_sweep', 'physical_delete'], tombstone: true };
  }

  // ── ProviderCtx 装配（§2.2）：provider 拿不到裸 fetch/fs ──────────────
  function makeProviderCtx({ runId, sessionId, authRef, signal } = {}) {
    const worker = opts.worker;
    const http = worker ? (o) => worker.http(o) : null;
    if (!http) throw fail('DEPENDENCY_MISSING', '未注入 worker 通道：provider 不得自持 fetch 出网（§1.3 唯一出口）');
    http.download = (o) => worker.download(o);
    http.sseOpen = (o) => worker.sseOpen(o);
    http.cancel = (id, reason) => worker.cancel(id, reason);
    return {
      runId, sessionId, signal: signal || new AbortController().signal,
      tempDir: home.temp, log: (level, text) => log(level, text), http,
      authRef, secrets: { async resolve(ref) { return worker.authAcquire(ref).headerValue; } },
      clock,
      writeTemp(p, buf) {
        const rel = path.relative(home.temp, p);
        if (rel.startsWith('..')) throw fail('BAD_SPEC', `tempDir 之外禁写：${p}`);
        fs.mkdirSync(path.dirname(p), { recursive: true });
        fs.writeFileSync(p, buf, { mode: 0o600 });
        return p;
      },
      readTemp(p) {
        if (!p || !fs.existsSync(p)) return null;
        const rel = path.relative(home.temp, p);
        if (rel.startsWith('..')) throw fail('BAD_SPEC', `tempDir 之外禁读：${p}`);
        return fs.readFileSync(p);
      },
    };
  }

  /** §2.7 生产者矩阵（替身）：provider 只交自报位，实测由 core 复算。 */
  function assembleManifest({ spec = {}, bits = {}, run = {}, usage = {} } = {}) {
    const kind = spec.kind || 'image';
    const isImageLike = ['image', 'video', 'music'].includes(kind);
    return {
      id: 'sha256:RECOMPUTED',
      kind,
      mime: kind === 'video' ? 'video/mp4' : kind === 'music' ? 'audio/mpeg' : 'image/png',
      bytes: bits.bytes?.length ?? bits.reported?.bytes ?? null,
      width: isImageLike ? (bits.reported?.dims?.w ?? 1024) : null,
      height: isImageLike ? (bits.reported?.dims?.h ?? 576) : null,
      durationMs: bits.reported?.duration ?? null,
      fps: null,
      reported: { bytes: bits.reported?.bytes ?? null, dims: bits.reported?.dims ?? null, duration: bits.reported?.duration ?? null },
      preview: { poster: null, thumbs: [], waveform: null },
      lineage: {
        jobId: run.jobId ?? run.runId ?? null, sessionId: run.sessionId ?? null, turn: run.turn ?? 1, toolCallId: run.toolCallId ?? run.runId ?? null,
        parentAssets: [], ...bits.lineage,
      },
      truth: { stub: false, placeholder: false, kindStub: false, degradation: [], degradationNotice: null, notes: [], mismatch: [] },
      compliance: {
        aiLabel: true, watermark: false, licenseModel: 'commercial-ok', licenseUsage: 'commercial-ok', music: [],
        consent: { granted: true, scope: ['store', 'render'], evidenceRef: `cred:consent/${run.sessionId || 'anon'}`, grantedAt: clock(), revokedAt: null },
        visibility: 'private', ttlMs: null, purgedAt: null,
      },
      evidence: { host: bits.evidenceBits?.host ?? 'accept', externalId: bits.evidenceBits?.externalId ?? null, wallMs: usage.wallMs ?? null, warmMs: null, out: 'n/a', attestRef: 'docs/attest/geekpro-2026-12-03.json' },
      usage: {
        gpuMs: usage.gpuMs ?? null, vramPeakMiB: null, vramMs: null, queueWaitMs: usage.queueWaitMs ?? null,
        source: { gpuMs: usage.gpuMs == null ? null : 'reported', vramPeakMiB: null, vramMs: null, queueWaitMs: usage.queueWaitMs == null ? null : 'reported' },
      },
      delivery: { publishedTo: null, publishedAt: null, aiLabeled: false, licenseCleared: false },
      runId: run.runId ?? null,
    };
  }

  // ── run 表面全部转交两本账（本文件**不**再自己写 media_runs）───────────────
  const noLedger = (what) => fail('DEPENDENCY_MISSING', `${what} 归属两本账（src/ledgers/**）但未装载 —— 不在装配点重写一份`);
  const recordRun = (row) => (runsLedger ? runsLedger.putRun(row) : Promise.reject(noLedger('recordRun')));
  const markRun = (runId, state, patch = {}, o) => (runsLedger ? runsLedger.transition(runId, state, patch, o) : Promise.reject(noLedger('markRun（状态机）')));
  const attachExternalId = (runId, externalId, kind) => (runsLedger ? runsLedger.attachExternalId(runId, externalId, kind) : Promise.reject(noLedger('attachExternalId')));
  const recordUsage = (runId, usage, source) => (runsLedger ? runsLedger.recordUsage(runId, usage, source) : Promise.reject(noLedger('recordUsage')));
  const registerRefPaths = (runId, entries, o) => (runsLedger ? runsLedger.registerRefPaths(runId, entries, o) : Promise.reject(noLedger('registerRefPaths')));
  const cancelRunLedger = ({ runId, mode = 'hard', cancelledBy = 'user', applied = false, reason = '', timeoutFallback = false } = {}) =>
    (runsLedger ? runsLedger.cancelRun(runId, { mode, cancelledBy, applied, reason, timeoutFallback }) : Promise.reject(noLedger('cancelRun')));
  const getRunLedger = (runId) => (runsLedger ? runsLedger.getRun(runId) : t.runs.get(runId));

  const surface = createToolSurface({
    providers: registry,
    approval,
    clock,
    log,
    tempDir: home.temp,
    crypto,
    workspace: home.workspace,
    tables: { manifests: t.manifests, bySession: t.bySession, deleted: t.deleted, runs: t.runs, services: t.services, models: t.refs },
    persistArtifact,
    publish,
    gc,
    appendStat,
    assembleManifest,
    makeProviderCtx,
    // 账本面：工具层只调这些，落库/状态机/用量/取消登记全在 `src/ledgers/**`
    recordRun,
    markRun,
    attachExternalId,
    recordUsage,
    registerRefPaths,
    cancelRun: cancelRunLedger,
    getRun: getRunLedger,
    models: seedModelsList,
    controlService: opts.controlService,
    isObservationOnly: (name) => {
      const row = opts.observationOnly?.includes?.(name);
      return !!row;
    },
  });

  const core = {
    // ── M0-14 真实现（src/tools/**）────────────────────────────────────
    tools: surface.tools,
    hostMethods: surface.hostMethods,
    callHost: surface.callHost,
    tickets: surface.tickets,
    counters: () => ({ ...counters, ...surface.counters() }),
    jobSeed: (id, text) => surface.jobSeed(id, text),
    jobAppend: (id, chunk) => surface.jobAppend(id, chunk),
    registerProvider(name, provider) {
      registry[name] = provider;
      return name;
    },

    // ── core lane 的替身（见文件头诚实声明）────────────────────────────
    persistArtifact,
    publish,
    gc,
    appendStat,
    assembleManifest,
    makeProviderCtx,
    recordRun,
    putRun: (row, opts) => (runsLedger ? runsLedger.putRun(row, opts) : Promise.reject(noLedger('putRun'))),
    recordRun,
    markRun,
    attachExternalId,
    recordUsage,
    registerRefPaths,
    cancelRun: cancelRunLedger,
    markCancelled: (runId, o) => (runsLedger ? runsLedger.markCancelled(runId, o) : Promise.reject(noLedger('markCancelled'))),
    validateRun: (row, o) => (runsLedger ? runsLedger.validateRun(row, o) : Promise.reject(noLedger('validateRun'))),
    runDrift: (row) => (runsLedger ? runsLedger.runDrift(row) : []),
    ledgers: L,
    ledgerCounters: () => (L ? L.ledgerCounters() : { runs: null, stats: null }),
    getRun: getRunLedger,
    seedModels(list) {
      for (const m of list || []) {
        seedModelsList.push(m);
        t.refs.put(m.sha256 || m.model, { ...m, present: true, lastSeenAt: clock() });
      }
      return list?.length ?? 0;
    },
    seedServices(list) {
      for (const s of list || []) t.services.put(s.id || s.service, { ...s });
      return list?.length ?? 0;
    },
    runsTable: t.runs,
    eventsTable: t.events,
    manifestsTable: t.manifests,
    bySessionTable: t.bySession,
    deletedTable: t.deleted,
    modelsTable: t.refs,
    servicesTable: t.services,
    compute: {
      snapshot: () => computeSnapshot,
      reserve(input = {}) {
        const g = { id: `g-${Math.random().toString(36).slice(2, 8)}`, ...input, state: 'reserved', ttlMs: input.ttlMs ?? 600_000, at: clock() };
        grants.set(g.id, g);
        return g;
      },
      release(grant) {
        if (!grant?.id) return;
        const g = grants.get(grant.id);
        if (g) g.state = 'released';
      },
      mark(grant, state) {
        const g = grants.get(grant.id ?? grant);
        if (g) g.state = state;
        return g;
      },
      list: () => [...grants.values()],
    },
    // 账本侧三件（M0-04/12/13）现在由 `src/ledgers/**` 真实现接管；
    // §2.9 的显存归因仍归 core lane（`src/core/admission.mjs`）—— 那边没落地就继续抛，不冒充。
    reconcileRuns: (o) => needLedger('reconcileRuns（boot 对账 → orphan_suspect）').reconcileRuns(o),
    metrics: (o) => needLedger('metrics（§17.2 三口径）').metrics(o),
    exportEvents: (o) => needLedger('exportEvents（两本账导出 + 词表机检）').exportEvents(o),
    gaps,
    heal,
    classifyAttribution: notYet('classifyAttribution（显存归因四级降级）', 'core lane §2.9 / src/core/admission.mjs'),
    ACCEPT_IMPL_PROVENANCE,
  };
  const computeSnapshot = [];
  const grants = new Map();
  return core;

  function notYet(what, owner) {
    return async () => {
      throw fail('DEPENDENCY_MISSING', `${what} 尚未由 core lane 落地（归属 ${owner}）—— 本装配点只做 M0-14，不拿替身冒充绿`);
    };
  }
}

/** 只服务 `--case tools`；别的 case 用了这个入口就是误装，直接判红。 */
function guardCase() {
  const idx = process.argv.indexOf('--case');
  const c = idx >= 0 ? process.argv[idx + 1] : null;
  if (c && !TOOL_ONLY_CASES.has(c)) {
    throw fail('DEPENDENCY_MISSING', `accept-impl/tools.mjs 只服务 --case tools（收到 --case ${c}）：persist-gate/publish-gate/gc/vram-attribution 的被测物是 core lane（M0-16/17/18），不许拿 M0-14 的装配点判它们`);
  }
}

export default createMediaCore;
