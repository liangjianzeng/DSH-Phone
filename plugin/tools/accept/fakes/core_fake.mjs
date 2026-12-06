// 注入式替身：`MediaCore`（Lane A 写的**骨架替身**，不是产品实现）
// ────────────────────────────────────────────────────────────────────────────
// 判据要能在 Lane 的真实现落地之前就把"断言路径"跑通，所以这里按
// design-implementation.md §2.7（生产者矩阵）/§2.9（准入与归因）/§2.10（配额）
// 与 §2.6/§2.6a（两本账）实现一份**够用且讲规矩**的替身：闸门是真判、真拒、真落盘，
// 只是不承担产品功能。真实现落到 contract.mjs 的候选路径后，同一批判据直接换人判定。
//
// 替身里每一条 `if (…) throw {code}` 都对应设计文档里一条判据；删掉它，对应断言就该红。
// （negative control 用 opts.gcSkipStep / opts.persistSkipStep 注入，见 m0_core.mjs。）
'use strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { makeAppender } from '../lib/store_fake.mjs';
import * as vocabMod from '../lib/vocab.mjs';   // 第 662 行用过它却没 import（只在兜底分支才炸，已进元审计 M4 粗筛）
import { buildManifest as assembleManifest } from './manifest_builder.mjs';

const LICENSE_ENUM = ['commercial-ok', 'non-commercial', 'no-redistribution', 'attribution', 'missing'];
const SETTLEMENT_WORDS = [...vocabMod.SETTLEMENT_WORDS];   // 同上：结算词禁入物理量列，词表之家是唯一出处
// 列名**不在这里抄第二份**（抄了就是恒等式判据：导出与白名单同源 ⇒ 永远真，账本加了列也看不见）。
// 唯一出处＝dsh-media-core/src/ledgers/vocab.mjs，经 ./lib/vocab.mjs 转出来。
const PHYSICAL_COLUMNS = [...vocabMod.PHYSICAL_COLUMNS];
const PRE_SUBMIT_REJECT_CODES = [...vocabMod.PRE_SUBMIT_REJECT_CODES];   // 同上：只认词表之家
const NON_GENERATIVE_KINDS = ['asr', 'vision-eval', 'dataset'];
const APPROVAL_WORDS = ['出网', '第三方费用', '删模型', '起服务'];

const R = (block, fields) => ({ block, fields });
const REQUIRED = {
  top: ['id', 'kind', 'mime', 'bytes', 'width', 'height', 'durationMs', 'fps', 'reported', 'preview', 'lineage', 'truth', 'compliance', 'evidence', 'usage', 'delivery'],
  nested: [
    R('lineage', ['jobId', 'sessionId', 'turn', 'toolCallId', 'provider', 'service', 'recipe', 'recipeSha16', 'comfyCommit', 'customNodeVersions', 'graphHash', 'promptHash', 'model', 'modelSha', 'seed', 'params', 'parentAssets']),
    R('truth', ['stub', 'placeholder', 'kindStub', 'degradation', 'degradationNotice', 'notes', 'mismatch']),
    R('compliance', ['aiLabel', 'watermark', 'licenseModel', 'licenseUsage', 'music', 'consent', 'visibility', 'ttlMs', 'purgedAt']),
    R('compliance.consent', ['granted', 'scope', 'evidenceRef', 'grantedAt', 'revokedAt']),
    R('evidence', ['host', 'externalId', 'wallMs', 'warmMs', 'out', 'attestRef']),
    R('usage', ['gpuMs', 'vramPeakMiB', 'vramMs', 'queueWaitMs', 'source']),
    R('delivery', ['publishedTo', 'publishedAt', 'aiLabeled', 'licenseCleared']),
  ],
  usageSource: ['gpuMs', 'vramPeakMiB', 'vramMs', 'queueWaitMs'],
};

export function createMediaCore(opts = {}) {
  const {
    home, domains, clock = () => Date.now(), log = () => {},
    providers = {}, models = [], approval = { requests: [], decide: () => true },
    gcSkipStep = null, persistSkipStep = null, egressLog = [],
  } = opts;

  const runsT = domains.runs.table('runs');
  const archiveT = domains.runs.table('archive');
  const eventsT = domains.stats.table('events');
  const aggT = domains.stats.table('agg');
  const manifestsT = domains.assets.table('manifests');
  const bySessionT = domains.assets.table('bySession');
  const deletedT = domains.assets.table('deleted');
  const modelsT = domains.models.table('refs');
  const servicesT = domains.services.table('services');
  const egressT = domains.services.table('egress_log');
  const quotaT = domains.quota.table('sessions');
  const statAppender = makeAppender(domains.stats, 'events', { clock });

  const jobOutput = new Map(); // jobId → {bytes, readAtCalls, fullReadCalls}
  const counters = { approval: 0, fullRead: 0, workspaceWrites: 0, persistWrites: 0 };

  // ── 小工具 ─────────────────────────────────────────────────────────────
  const has = (obj, p) => Object.prototype.hasOwnProperty.call(obj ?? {}, p);
  const get = (obj, p) => p.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
  const setDeep = (obj, p, v) => {
    const ks = p.split('.');
    let cur = obj;
    for (const k of ks.slice(0, -1)) cur = cur[k] ??= {};
    cur[ks.at(-1)] = v;
  };
  const err = (code, detail, extra = {}) => {
    const e = new Error(`${code}: ${detail}`);
    e.code = code; Object.assign(e, extra);
    log('error', `${code} ${detail}`);
    return e;
  };
  const bytesOf = (o) => Buffer.byteLength(JSON.stringify(o), 'utf8');

  // ── 两本账 ─────────────────────────────────────────────────────────────
  async function appendStat(body) {
    if (body?.kind === undefined) throw err('BAD_SPEC', 'StatEvent 缺 kind');
    const rec = await statAppender.append(body);
    if (persistSkipStep !== 'stat') counters.persistWrites++;
    return rec;
  }

  async function putRun(rec) {
    const now = clock();
    const run = { restartCount: 0, ...rec, updatedAt: now, createdAt: rec.createdAt ?? now };
    if (!run.owner) throw err('BAD_SPEC', 'RunRecord.owner 必须显式赋值（省略＝unowned，跨会话越权）');
    if (!run.endpoint) throw err('BAD_SPEC', 'RunRecord.endpoint 必填：重启后要能找回那台机器那端口');
    if (!run.idemKey) throw err('BAD_SPEC', 'RunRecord.idemKey 必填（幂等键）');
    await runsT.put(run.runId, run);
    return run;
  }
  const getRun = (runId) => runsT.get(runId);

  /** boot reconcile：未知态 → orphan_suspect，且**保留** externalId / endpoint / refPaths。 */
  async function reconcileRuns({ probe } = {}) {
    const out = { reconciled: 0, orphan_suspect: [], recovered: [], lostFields: [] };
    for (const [runId, run] of await runsT.entries()) {
      if (['succeeded', 'failed', 'cancelled'].includes(run.state)) continue;
      out.reconciled++;
      let verdict = { reachable: false, externalKnown: false };
      try { verdict = probe ? await probe(run) : { reachable: false, externalKnown: false }; } catch { verdict = { reachable: false }; }
      if (verdict.externalKnown && verdict.state) {
        await runsT.update(runId, { state: verdict.state, recovery: { ...run.recovery, restartCount: (run.recovery?.restartCount || 0) + 1 } });
        out.recovered.push(runId);
      } else {
        await runsT.update(runId, {
          state: 'orphan_suspect',
          recovery: { ...run.recovery, restartCount: (run.recovery?.restartCount || 0) + 1 },
        });
        out.orphan_suspect.push(runId);
        await appendStat({ kind: 'egress', runId, outcome: 'orphan_suspect', rule: 'boot_reconcile', actor: 'core' });
      }
      for (const f of ['externalId', 'endpoint', 'refPaths']) {
        const fresh = await runsT.get(runId);
        if (!has(fresh, f)) out.lostFields.push(`${runId}.${f}`);
      }
    }
    const g = await domains.runs.global.get();
    await domains.runs.global.set({ ...g, lastReconcileAt: clock() });
    return out;
  }

  // ── 落库闸门（§2.7 生产者矩阵 → 机器校验）─────────────────────────────
  function validateManifest(m) {
    const reasons = [];
    for (const f of REQUIRED.top) if (!has(m, f)) reasons.push(`missing:${f}`);
    for (const { block, fields } of REQUIRED.nested) {
      const o = get(m, block);
      if (o === undefined) continue; // 整块缺失已在 top 里报（consent 单独走 CONSENT_MISSING）
      if (o === null) continue;      // 允许显式 null 的块（evidence 为桩产物时）
      for (const f of fields) if (!has(o, f)) reasons.push(`missing:${block}.${f}`);
    }
    if (m?.usage?.source) for (const f of REQUIRED.usageSource) if (!has(m.usage.source, f)) reasons.push(`missing:usage.source.${f}`);

    // 占位值扫描：禁 ''，usage/delivery/evidence 内禁 0（未观测必须显式 null）
    const scanPlaceholders = (o, p) => {
      if (typeof o === 'string' && o === '') reasons.push(`PLACEHOLDER_EMPTY:${p}`);
      if (typeof o === 'number' && o === 0 && /^(usage|delivery|evidence)\./.test(p)) reasons.push(`PLACEHOLDER_ZERO:${p}`);
      if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) scanPlaceholders(v, `${p}.${k}`);
    };
    for (const k of ['usage', 'delivery', 'evidence', 'lineage', 'truth', 'compliance']) scanPlaceholders(m?.[k], k);

    // 实测块：探针不可用允许 null，但必须留 notes 说明（不给假数）
    if (['image', 'video', 'music'].includes(m?.kind) && !m?.truth?.stub) {
      if ((m?.width == null || m?.height == null) && !(m?.truth?.notes || []).length) {
        reasons.push('measured_null_without_notes');
      }
    }
    // 桩产物纪律
    if (m?.truth?.stub) {
      if (!String(m.kind || '').endsWith('-stub')) reasons.push('STUB_KIND_NOT_MARKED');
      if (m.evidence != null) reasons.push('STUB_WITH_EVIDENCE'); // 桩带 evidence ＝ 造假
    }
    // 许可枚举必须含 missing，且不得混用 degradation/mismatch/notes
    if (m?.compliance && !LICENSE_ENUM.includes(m.compliance.licenseUsage) && !['unknown'].includes(m.compliance.licenseUsage)) {
      reasons.push(`bad_enum:licenseUsage=${m.compliance.licenseUsage}`);
    }
    for (const [a, b] of [['degradation', 'mismatch'], ['mismatch', 'notes']]) {
      const A = m?.truth?.[a], B = m?.truth?.[b];
      if (Array.isArray(A) && A.length && Array.isArray(B) && B.length && String(A[0]) === String(B[0])) {
        reasons.push(`truth_${a}_${b}_mixed`); // 三者不得混用
      }
    }
    return reasons;
  }

  async function persistArtifact({ bytes, manifest, models: modelTable } = {}) {
    if (!Buffer.isBuffer(bytes)) throw err('BAD_SPEC', 'persistArtifact 需要产物字节（core 实测，不信 provider 自报）');
    const m = structuredClone(manifest);
    const computedId = 'sha256:' + crypto.createHash('sha256').update(bytes).digest('hex');
    if (m.id && m.id !== 'sha256:RECOMPUTED' && m.id !== computedId) {
      throw err('BAD_SPEC', `manifest.id 与实测 sha256 不符（${m.id} ≠ ${computedId}）→ 丢弃`);
    }
    m.id = computedId;
    m.bytes = bytes.length;

    const reasons = validateManifest(m);
    // consent：缺字段＝未授权（fail-closed）
    if (!m.compliance || !m.compliance.consent) reasons.push('CONSENT_MISSING:compliance.consent');
    else if (m.compliance.consent.granted !== true) reasons.push('CONSENT_MISSING:compliance.consent.granted');
    if (reasons.length) {
      const code = reasons.some((r) => r.startsWith('CONSENT_MISSING')) ? 'CONSENT_MISSING' : 'BAD_SPEC';
      throw err(code, `拒绝落库：${reasons.join(', ')}`, { reasons });
    }

    // 与 media_models 对账
    const table = modelTable || (await modelsT.entries()).map(([, v]) => v);
    if (!table.some((x) => x.sha256 === m.lineage.modelSha || x.modelSha === m.lineage.modelSha)) {
      throw err('MODEL_MISSING', `lineage.modelSha=${m.lineage.modelSha} 不在 media_models → 拒落（禁拿缓存冒充）`);
    }
    // 幽灵资产：命中墓碑即判红
    if (await deletedT.get(m.id)) throw err('GHOST_ASSET', `幂等缓存命中墓碑 ${m.id}：已回收 assetId 不得命中`);
    for (const p of m.lineage.parentAssets || []) {
      if (await deletedT.get(p)) throw err('GHOST_ASSET', `parentAssets 引用已回收 assetId ${p}`);
    }

    // 自报 vs 实测：以 core 为准，差异写 truth.mismatch[]（publish 随后 fail-closed）
    m.truth.mismatch = [];
    const rep = m.reported || {};
    if (rep.bytes != null && rep.bytes !== bytes.length) m.truth.mismatch.push(`reported.bytes=${rep.bytes}!=measured=${bytes.length}`);
    if (rep.dims?.w != null && m.width != null && rep.dims.w !== m.width) m.truth.mismatch.push(`reported.dims.w=${rep.dims.w}!=measured=${m.width}`);
    if (rep.duration != null && m.durationMs != null && rep.duration !== m.durationMs) m.truth.mismatch.push(`reported.duration=${rep.duration}!=measured=${m.durationMs}`);

    // 幂等：同内容已入库 → 直接返回既有（不重复写）
    const existing = await manifestsT.get(m.id);
    if (existing) return { assetId: m.id, manifest: existing, deduped: true };

    const objDir = path.join(home.objects, m.id.slice(7, 9));
    fs.mkdirSync(objDir, { recursive: true });
    fs.writeFileSync(path.join(objDir, m.id), bytes);
    await manifestsT.put(m.id, m);
    const idx = (await bySessionT.get(m.lineage.sessionId)) || { assetIds: [] };
    if (!idx.assetIds.includes(m.id)) idx.assetIds.push(m.id);
    await bySessionT.put(m.lineage.sessionId, idx);
    counters.persistWrites++;
    return { assetId: m.id, manifest: m, deduped: false, mismatch: m.truth.mismatch };
  }

  // ── publish fail-closed（Q11）───────────────────────────────────────────
  async function publish({ assetId, actor = 'tool', naming = 'renders' } = {}) {
    const m = await manifestsT.get(assetId);
    if (!m) throw err('BAD_SPEC', `publish：资产 ${assetId} 不存在`);
    const blocked = [];
    if (m.truth?.stub) blocked.push('truth.stub');
    if ((m.truth?.mismatch || []).length) blocked.push('truth.mismatch');
    if (m.compliance?.aiLabel !== true) blocked.push('compliance.aiLabel');
    if (!LICENSE_ENUM.includes(m.compliance?.licenseUsage) || ['missing', 'unknown'].includes(m.compliance?.licenseUsage)) blocked.push('compliance.licenseUsage');
    if (!m.compliance?.consent || m.compliance.consent.granted !== true) blocked.push('compliance.consent');
    if (m.compliance?.consent?.revokedAt != null) blocked.push('compliance.consent.revokedAt');
    if (!m.compliance?.visibility) blocked.push('compliance.visibility');
    if (blocked.length) {
      // **零文件**：一条字节都不往工作区写，也不盖章
      throw err('PUBLISH_BLOCKED', `拒绝发布 ${assetId}：${blocked.join(', ')}`, { blocked, actor });
    }
    const src = path.join(home.objects, assetId.slice(7, 9), assetId);
    if (!fs.existsSync(src)) throw err('DEPENDENCY_MISSING', `实体字节缺失：${src}`);
    const outDir = path.join(home.workspace, naming);
    fs.mkdirSync(outDir, { recursive: true });
    const out = path.join(outDir, `${assetId.slice(7, 23)}.${(m.mime || 'application/octet-stream').split('/')[1]}`);
    fs.copyFileSync(src, out);
    counters.workspaceWrites++;
    const delivery = { ...m.delivery, publishedTo: out, publishedAt: clock(), aiLabeled: true, licenseCleared: true };
    await manifestsT.update(assetId, { ...m, delivery, updatedAt: clock() });
    await appendStat({ kind: 'publish', runId: m.runId, provider: m.lineage.provider, service: m.lineage.service, recipe: m.lineage.recipe, sessionId: m.lineage.sessionId, outcome: 'published', actor });
    return { assetId, delivery, workspaceFile: out, actor };
  }

  // ── 资产 GC（M0-18）─────────────────────────────────────────────────────
  async function usedBy(assetId) {
    const referrers = [];
    for (const [id, m] of await manifestsT.entries()) {
      if ((m.lineage?.parentAssets || []).includes(assetId)) referrers.push(id);
    }
    return { count: referrers.length, referrers };
  }

  async function gc({ assetIds, approve = false, purge = false, force = false, actor = 'tool' } = {}) {
    const results = [];
    for (const assetId of assetIds) {
      const m = await manifestsT.get(assetId);
      if (!m) { results.push({ assetId, skipped: 'NOT_FOUND' }); continue; }
      if (await deletedT.get(assetId)) { results.push({ assetId, skipped: 'ALREADY_TOMBSTONED' }); continue; }
      if (!approve) {
        results.push({ assetId, denied: 'APPROVAL_REQUIRED', note: '无审批不动字节（delete 调用数必须为 0）' });
        continue;
      }
      const ub = await usedBy(assetId);
      if (ub.count > 0 && !force) {
        results.push({ assetId, denied: 'IN_USE', usedBy: ub.count, referrers: ub.referrers, note: '引用计数取自血缘，拒删并列出引用方' });
        continue;
      }
      const steps = [
        { name: 'index', fn: async () => { await manifestsT.delete(assetId); await removeFromSession(m.lineage.sessionId, assetId); } },
        { name: 'bytes', fn: async () => { fs.rmSync(path.join(home.objects, assetId.slice(7, 9), assetId), { force: true }); } },
        { name: 'derivatives', fn: async () => { for (const p of derivPaths(m)) fs.rmSync(p, { force: true }); } },
        { name: 'purge_event', fn: async () => { await appendStat({ kind: 'purge', rule: purge ? 'manual' : 'revoked', runId: m.runId, sessionId: m.lineage.sessionId, actor }); } },
      ];
      const done = [];
      for (const s of steps) {
        if (gcSkipStep === s.name) { done.push({ step: s.name, done: false, note: 'fault injection: 跳过' }); continue; }
        await s.fn();
        done.push({ step: s.name, done: true });
      }
      const realPerson = !!m.compliance?.consent; // 真人素材 / revokedAt 跳过 7 天回收站
      const immediate = realPerson || m.compliance?.consent?.revokedAt != null || purge;
      await deletedT.put(assetId, {
        assetId, at: clock(), actor, immediate,
        purgeAfter: immediate ? null : clock() + 7 * 24 * 3600 * 1000,
        reason: m.compliance?.consent?.revokedAt != null ? 'revoked' : purge ? 'manual' : 'trash_7d',
      });
      // 断链标记：下游 parentAssets 保留原值，另记断链清单（不许静默抹掉血缘）
      for (const [id, dm] of await manifestsT.entries()) {
        if ((dm.lineage?.parentAssets || []).includes(assetId)) {
          const broken = new Set(dm.lineage?.parentBrokenAssets || []);
          broken.add(assetId);
          await manifestsT.update(id, { ...dm, lineage: { ...dm.lineage, parentBrokenAssets: [...broken] }, updatedAt: clock() });
        }
      }
      results.push({ assetId, deleted: true, steps: done, immediate, complete: done.every((s) => s.done) });
    }
    return { results, approvalRequests: counters.approval };
  }
  async function removeFromSession(sessionId, assetId) {
    const idx = await bySessionT.get(sessionId);
    if (idx) { idx.assetIds = idx.assetIds.filter((a) => a !== assetId); await bySessionT.put(sessionId, idx); }
  }
  function derivPaths(m) {
    const dir = path.join(home.objects, m.id.slice(7, 9));
    const out = [];
    for (const t of m.preview?.thumbs || []) out.push(path.join(dir, `${m.id}.${t}`));
    if (m.preview?.poster) out.push(path.join(dir, `${m.id}.poster`));
    if (m.preview?.waveform) out.push(path.join(dir, `${m.id}.waveform`));
    return out;
  }
  async function seedDerivatives(assetId, { thumbs = ['t1'], poster = true, waveform = false } = {}) {
    const m = await manifestsT.get(assetId);
    if (!m) throw err('BAD_SPEC', 'seedDerivatives：资产不存在');
    const dir = path.join(home.objects, assetId.slice(7, 9));
    fs.mkdirSync(dir, { recursive: true });
    if (poster) fs.writeFileSync(path.join(dir, `${assetId}.poster`), 'poster');
    for (const t of thumbs) fs.writeFileSync(path.join(dir, `${assetId}.${t}`), 'thumb');
    for (const [id, mm] of await manifestsT.entries()) if (id === assetId) await manifestsT.update(id, { ...mm, preview: { poster: poster ? `${assetId}.poster` : null, thumbs, waveform: waveform ? `${assetId}.waveform` : null } });
  }

  // ── 显存准入与归因（§2.9 / plan §6）────────────────────────────────────
  /**
   * 把 nvidia-smi / /system_stats 观测结果归因成 holders[]。
   * 纪律：拿不到逐进程数就 miB:null + attribution:'unknown'，**绝不按进程数均分**；
   * 观测源不可信（假服务 usableForAdmission:false）或全不可用 ⇒ admission:'unobserved'。
   */
  async function classifyAttribution({ nvidia, systemStats, ownedPids = [], usableForAdmission = true } = {}) {
    const noObs = !nvidia || nvidia.nvml_ok === false || usableForAdmission === false;
    if (noObs) {
      return {
        devices: [{
          device: 'cuda:0', vramTotalMiB: null, vramFreeMiB: null,
          mode: 'shared', admission: 'unobserved', holders: [],
          note: '观测四级降级到底：只按互斥组 + maxConcurrent=1 串行，绝不猜数',
        }],
      };
    }
    const apps = nvidia.compute_apps || [];
    const perProcessAvailable = apps.length > 0 && apps.every((a) => a.used_memory_MiB != null);
    const holders = apps.map((a) => {
      const mine = ownedPids.includes(a.pid);
      return {
        service: mine ? `own:${a.pid}` : 'foreign',
        pid: a.pid,
        kind: mine ? 'managed' : 'external',
        since: nvidia.observedAt ?? clock(),
        miB: a.used_memory_MiB ?? null,                       // Windows [N/A] → null，不折算
        attribution: a.used_memory_MiB == null ? 'unknown' : (mine ? 'mine' : 'foreign'),
      };
    });
    const attributed = holders.reduce((s, h) => s + (h.miB || 0), 0);
    const unattributed = perProcessAvailable ? Math.max(0, (nvidia.memory_used_MiB || 0) - attributed) : (nvidia.memory_used_MiB || 0);
    if (!perProcessAvailable && apps.length) {
      holders.push({
        service: 'unattributed', pid: undefined, kind: 'unknown', since: nvidia.observedAt ?? clock(),
        miB: null, attribution: 'unknown', note: `Windows used_memory=[N/A]：${unattributed} MiB 未归因，**不折算成我方**`,
      });
    }
    const foreign = holders.filter((h) => h.service === 'foreign').reduce((s, h) => s + (h.miB || 0), 0);
    const mine = holders.filter((h) => h.attribution === 'mine').reduce((s, h) => s + (h.miB || 0), 0);
    return {
      devices: [{
        device: 'cuda:0',
        vramTotalMiB: nvidia.memory_total_MiB ?? null,
        vramFreeMiB: nvidia.memory_free_MiB ?? null,
        vramUsedMiB: nvidia.memory_used_MiB ?? null,
        mode: holders.some((h) => h.service === 'foreign') ? 'shared' : 'exclusive',
        admission: perProcessAvailable ? 'observed' : 'unobserved',
        holders,
        // 判定用不变式：我方已归因量 ≤ 观测已用 − 已知外来
        invariants: { attributedMine: mine, attributedForeign: foreign, unattributedMiB: unattributed, perProcessAvailable },
      }],
    };
  }

  const grants = new Map();
  const snapshots = { current: null };
  const compute = {
    setSnapshot(s) { snapshots.current = s; },
    snapshot() {
      return snapshots.current || [{
        device: 'cuda:0', vramTotalMiB: null, vramFreeMiB: null,
        mode: 'shared', admission: 'unobserved', holders: [],
      }];
    },
    reserve(intent = {}) {
      const [dev] = compute.snapshot();
      // 观测不可用 → 不做悲观预留（无从算水位），退化为互斥组 + maxConcurrent=1 串行。
      // plan §6 末行：**喂假服务的显存数也不得产出 reserved grant**。
      if (dev.admission !== 'observed') {
        const busy = [...grants.values()].some((g) => g.device === dev.device && g.state !== 'released');
        if (busy) {
          throw err('VRAM_DENIED', 'unobserved 串行模式下已有在途作业：等它跑完，或改走 comfy-remote', { nextAction: '等当前作业完成／换另一台机' });
        }
        const g = { id: 'gr-' + crypto.randomBytes(3).toString('hex'), device: dev.device, state: 'serialized', intent, ttlMs: 60_000, grantedAt: clock() };
        grants.set(g.id, g);
        return g;
      }
      const safetyFactor = 1.15;
      const held = [...grants.values()].filter((g) => g.device === dev.device && g.state !== 'released')
        .reduce((s, g) => s + g.intent.peakMiB * safetyFactor, 0);
      const need = Math.ceil((intent.peakMiB || 0) * safetyFactor);
      const free = (dev.vramFreeMiB ?? 0) - (dev.unattributedReserveMiB ?? 0) - held;
      if (need > free) {
        throw err('VRAM_DENIED', `共享机悲观预留不足：需 ${need} MiB（含 ×${safetyFactor}），可用 ${Math.max(0, Math.round(free))} MiB`,
          { nextAction: '降到能装下的档／改用另一台独占机／等外来进程释放' });
      }
      const g = { id: 'gr-' + crypto.randomBytes(3).toString('hex'), device: dev.device, state: 'reserved', intent, ttlMs: 300_000, grantedAt: clock() };
      grants.set(g.id, g); // 同步扣水位：reserve→submit 竞态锁
      return g;
    },
    release(grant) {
      if (!grant) return;
      const g = grants.get(grant.id);
      if (g) g.state = 'released';
    },
    mark(grant, state) {
      const g = grants.get(grant.id);
      if (g) g.state = state;
      return g;
    },
    list() { return [...grants.values()]; },
  };

  // ── 四工具 + 与 Client 共用的同一批 Host 方法（M0-14）─────────────────
  const HOST = {
    async generate(args = {}) {
      const spec = args.spec || {};
      const declared = new Set(['quality', 'steps', 'seed', 'variants', 'upscale', 'format', 'style']);
      const undeclared = Object.keys(spec.providerParams || {}).filter((k) => !declared.has(k));
      if (undeclared.length) {
        throw err('BAD_SPEC', `providerParams 含 provider 未声明的键：${undeclared.join(', ')}（报错而非静默丢弃）`, { undeclared });
      }
      const spend = spec.kind !== 'voice';
      await requestApproval(spend ? ['出网', '第三方费用'] : ['出网'], { tool: 'media_generate', spec });
      const provider = providers[spec.provider || Object.keys(providers)[0]];
      if (!provider) throw err('BAD_SPEC', '无可用 provider');
      const ctx = args.__ctx;
      const task = provider.compile(spec, ctx);
      const submit = await provider.submit(task, ctx);
      const artifacts = await provider.artifacts({ runId: ctx.runId, externalId: submit.externalId, inline: submit.handle?.inline }, ctx);
      const assetIds = [];
      for (const a of artifacts) {
        const manifest = assembleManifest({ spec, bits: a, run: { runId: ctx.runId, sessionId: ctx.sessionId, jobId: ctx.runId, toolCallId: ctx.runId } });
        const r = await persistArtifact({ bytes: a.bytes, manifest, models: args.__models });
        assetIds.push(r.assetId);
      }
      // 有界返回：摘要 ≤ 2 KB + id，绝不把字节/长文本塞进工具返回
      const summary = { kind: spec.kind, prompt: String(spec.prompt || '').slice(0, 200), assetIds, dispatch: submit.dispatch };
      const payload = { tool: 'media_generate', summary, assetIds, bytesBudget: 2048 };
      if (bytesOf(payload) > 2048) throw err('BAD_SPEC', `工具返回超 2 KB：${bytesOf(payload)}`);
      return payload;
    },
    async job(args = {}) {
      const action = args.action;
      if (action === 'read') {
        if (!Number.isInteger(args.from)) {
          throw err('BAD_SPEC', 'media_job{read} 只能 readAt 续读：必须带 from 游标，禁整读');
        }
        counters.fullRead = 0;
        const rec = jobOutput.get(args.jobId) || { bytes: Buffer.alloc(0), readAt: 0, full: 0 };
        rec.readAt++;
        jobOutput.set(args.jobId, rec);
        const slice = rec.bytes.subarray(Math.max(0, args.from), Math.max(0, args.from) + (args.limit || 512));
        return { tool: 'media_job', action, cursor: args.from + slice.length, text: slice.toString('utf8'), mode: 'readAt' };
      }
      if (action === 'list') {
        const ids = (await runsT.keys()).slice(0, 50);
        return { tool: 'media_job', action, jobs: ids };
      }
      if (action === 'reconcile') return { tool: 'media_job', action, ...(await reconcileRuns(args)) };
      if (action === 'kill') {
        const r = await runsT.get(args.runId);
        if (!r) throw err('BAD_SPEC', `job ${args.runId} 不存在`);
        await runsT.update(args.runId, { state: 'cancelling', cancelMode: args.mode || 'hard', cancelledBy: args.cancelledBy || 'user' });
        return { tool: 'media_job', action, runId: args.runId, state: 'cancelling' };
      }
      throw err('BAD_SPEC', `media_job 未知 action：${action}`);
    },
    async asset(args = {}) {
      if (args.action === 'get') {
        const m = await manifestsT.get(args.assetId);
        if (!m) throw err('BAD_SPEC', `资产 ${args.assetId} 不存在`);
        return { tool: 'media_asset', action: 'get', assetId: args.assetId, summary: { mime: m.mime, bytes: m.bytes, width: m.width, height: m.height, sha256: m.id.slice(7) } };
      }
      if (args.action === 'publish') return publish({ ...args, actor: args.actor || 'tool' });
      if (args.action === 'delete') {
        if (args.purge === true || args.approve === true) await requestApproval(['删模型'], { tool: 'media_asset', action: args.action });
        return gc(args);
      }
      if (args.action === 'list') return { tool: 'media_asset', action, assetIds: (await manifestsT.keys()).slice(0, 50) };
      throw err('BAD_SPEC', `media_asset 未知 action：${args.action}`);
    },
    async service(args = {}) {
      if (args.action === 'start') await requestApproval(['起服务'], { tool: 'media_service', action: 'start' });
      if (args.action === 'remove_model') await requestApproval(['删模型'], { tool: 'media_service', action: 'remove_model' });
      const rows = await servicesT.entries();
      return { tool: 'media_service', action: args.action || 'list', services: rows.map(([, s]) => ({ id: s.id, endpoint: s.endpoint, observationOnly: !!s.observationOnly, enabled: s.enabled !== false })) };
    },
  };
  function manifestsRunLite() { return {}; } // (保留位：真实现里 list 需要 RunRecord 摘要投影)


  async function requestApproval(actions, meta) {
    if (!actions.length) return { approved: true, skipped: true };
    counters.approval++;
    const ticket = { actions, meta, at: clock() };
    approval.requests.push(ticket);
    const ok = await approval.decide(ticket);
    if (!ok) throw err('EGRESS_DENIED', `审批未通过：${actions.join('/')}`, { ticket });
    return { approved: true, actions };
  }

  const TOOLS = [
    {
      name: 'media_generate', hostMethod: 'generate', isConcurrencySafe: false,
      approvalActions: ['出网', '第三方费用'],
      description: `【出网｜可能产生第三方费用】生成媒体产物（image/music/video/voice/train）：先出确认票（预计 gpuMs + queueWaitMs，可取消），再提交。不静默降级、不静默换后端、不静默丢参数。`,
    },
    {
      name: 'media_job', hostMethod: 'job', isConcurrencySafe: true, approvalActions: [],
      description: '作业面：list/read(kill/reconcile)。read 只能 readAt 游标续读，禁整读；kill 走 provider cancel(hard)。',
    },
    {
      name: 'media_asset', hostMethod: 'asset', isConcurrencySafe: true, approvalActions: ['删模型'],
      description: '资产面：get/list/publish/delete。publish 走 fail-closed 闸门；【删模型】类动作前置审批，删除必须四步全中。',
    },
    {
      name: 'media_service', hostMethod: 'service', isConcurrencySafe: false, approvalActions: ['起服务', '删模型'],
      description: '服务面：list/probe/logs；【起服务】【删模型】前置审批；logs 只能 readAt 续读。observationOnly 上一切破坏性调用一律 EGRESS_DENIED。',
    },
  ];

  const hostMethods = () => HOST;
  async function callHost(name, args = {}, caller = 'tool') {
    if (typeof HOST[name] !== 'function') throw err('BAD_SPEC', `无此 Host 方法：${name}`);
    return HOST[name]({ ...args, actor: caller, __caller: caller });
  }

  // ── 指标与导出面（M0-12 / M0-13）───────────────────────────────────────
  async function exportEvents() {
    const rows = [];
    for (const [, ev] of await eventsT.entries()) rows.push(ev);
    rows.sort((a, b) => a.seq - b.seq);
    const { missing } = await statAppender.gaps();
    return { columns: PHYSICAL_COLUMNS, rows, gaps: missing, telemetryDefault: 'off' };
  }

  function pct(sorted, p) {
    if (!sorted.length) return null;
    const i = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
    return sorted[Math.max(0, i)];
  }
  async function metrics() {
    const events = (await eventsT.entries()).map(([, e]) => e).sort((a, b) => a.seq - b.seq);
    const submits = events.filter((e) => e.kind === 'submit');
    const preReject = submits.filter((e) => e.outcome === 'rejected' && PRE_SUBMIT_REJECT_CODES.includes(e.taxonomy));
    const generative = submits.filter((e) => !NON_GENERATIVE_KINDS.includes(e.kind) && !(e.taxonomy && NON_GENERATIVE_KINDS.includes(e.taxonomy)));
    const denom = generative.filter((e) => !(e.outcome === 'rejected' && PRE_SUBMIT_REJECT_CODES.includes(e.taxonomy)));
    const firstPass = denom.filter((e) => e.outcome === 'succeeded' && !e.rerun);
    const firstByte = denom.filter((e) => e.outcome === 'succeeded' && e.rerun).length;

    const shown = new Map();
    for (const e of events) if (e.kind === 'card_shown' && !shown.has(e.runId)) shown.set(e.runId, e.ts);
    const durations = [];
    let unexposed = 0;
    for (const e of events.filter((x) => x.kind === 'card_act')) {
      const start = shown.get(e.runId);
      if (start == null) { unexposed++; continue; }  // 缺 card_shown → 计"未曝光"，不记 0
      durations.push(e.ts - start);
    }
    durations.sort((a, b) => a - b);
    const cancelled = events.filter((e) => e.kind === 'cancel');
    const userCancels = cancelled.filter((e) => e.cancelledBy === 'user').length;
    const coreCancels = cancelled.filter((e) => e.cancelledBy === 'core').length;
    const n = denom.length;
    return {
      sampleSize: n,
      judged: n >= 50,                       // 样本 < 50 只报数不判达标
      note: n >= 50 ? '' : '样本 < 50：只报数，不判达标（§17.2）',
      fpyr: n ? +(firstPass.length / n).toFixed(4) : null,
      excluded: { preSubmitRejects: preReject.length, nonGenerative: submits.length - generative.length },
      reviewLatencyMs: { p50: pct(durations, 50), p95: pct(durations, 95), samples: durations.length, unexposed },
      cancelRate: { numeratorUser: userCancels, denominator: n, coreSide: coreCancels, rate: n ? +(userCancels / n).toFixed(4) : null },
      reruns: firstByte,
    };
  }

  /** `agg` 派生聚合（可覆写、derived:true、可从 events 全量重算）。CSV 社区导出延后，
   *  但**重算函数留在 seam**（plan §6.1：延后≠删除），`--case stats` 仍断言 Σevents==agg。 */
  async function recomputeAgg() {
    const rows = (await eventsT.entries()).map(([, e]) => e);
    const agg = {};
    for (const e of rows) {
      const key = `a:${e.provider || '-'}/${e.recipe || '-'}/${e.scene || '-'}`;
      const a = agg[key] || { key, provider: e.provider || null, recipe: e.recipe || null, scene: e.scene || null, count: 0, gpuMs: 0, vramMs: 0, vramPeakMiB: 0, queueWaitMs: 0, reruns: 0, failures: {}, derived: true };
      a.count++;
      for (const f of ['gpuMs', 'vramMs', 'vramPeakMiB', 'queueWaitMs']) if (e.usage?.[f] != null) a[f] += e.usage[f];
      if (e.rerun) a.reruns++;
      if (e.outcome === 'failed') a.failures[e.taxonomy || 'unknown'] = (a.failures[e.taxonomy || 'unknown'] || 0) + 1;
      agg[key] = a;
    }
    for (const [k] of await aggT.entries()) if (!(k in agg)) await aggT.delete(k);
    for (const [k, v] of Object.entries(agg)) await aggT.put(k, v);
    return {
      keys: Object.keys(agg).length,
      totals: Object.values(agg).reduce((s, a) => ({ gpuMs: s.gpuMs + a.gpuMs, vramMs: s.vramMs + a.vramMs, vramPeakMiB: Math.max(s.vramPeakMiB, a.vramPeakMiB), count: s.count + a.count }), { gpuMs: 0, vramMs: 0, vramPeakMiB: 0, count: 0 }),
    };
  }

  // ── 配额 / 幂等提交 / worker 看门狗（§2.10、§2.4 判据所需的最小面）────
  const quotaT2 = domains.quota.table('sessions');
  async function chargeQuota({ sessionId = 'ses', idemKey, amount = 0 } = {}) {
    if (!idemKey) throw err('BAD_SPEC', '配额扣减必须带 idemKey（续传/重放不得重复扣）');
    const rec = (await quotaT2.get(sessionId)) || { sessionId, charged: {}, total: 0 };
    if (rec.charged[idemKey] != null) return { charged: false, deduped: true, amount: rec.charged[idemKey] };
    rec.charged[idemKey] = amount;
    rec.total += amount;
    await quotaT2.put(sessionId, rec);
    await appendStat({ kind: 'quota', rule: 'charge', sessionId, actor: 'core', usage: { gpuMs: amount } });
    return { charged: true, amount };
  }
  async function quotaOf(sessionId = 'ses') { return (await quotaT2.get(sessionId)) || { charged: {}, total: 0 }; }

  /** 幂等提交：已有 submitted/succeeded 记录就直接复用，绝不二次提交（夜间档与重放同理）。 */
  async function submitIdempotent({ run, doSubmit } = {}) {
    const existing = run?.runId ? await runsT.get(run.runId) : null;
    // 只要已经拿到 externalId 且不是明确终态，重放一律复用（worker_lost / orphan_suspect 也算：
    // 远端那个作业还在跑，二次提交＝多占一次 GPU）
    if (existing && existing.externalId && !['failed', 'cancelled'].includes(existing.state)) {
      return { deduped: true, run: existing, note: `idemKey=${existing.idemKey} 已提交，复用 ${existing.externalId}` };
    }
    const r = await doSubmit();
    await putRun({ ...(existing || {}), ...run, state: 'submitted', externalId: r.externalId ?? null, dispatch: r.dispatch });
    return { deduped: false, run: await runsT.get(run.runId) };
  }

  /** worker 看门狗：连续 2 个心跳周期没心跳 → WORKER_LOST（§3.2 判据 5）。 */
  async function watchWorker({ hbFile, periodMs = 100, periods = 2, timeoutMs = 4000, runId = 'mr-worker', processExit = null } = {}) {
    const started = Date.now(); // 看门狗量的是**真实时间**，不跟被测 clock 走
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      let hb = null;
      try { hb = JSON.parse(fs.readFileSync(hbFile, 'utf8')); } catch {}
      const now = Date.now();
      // staleForMs = 心跳停了多久**才被判定**；这才是"两个心跳周期内"的判据量。
      // detectedInMs 只是防挂死的粗上限观测值（含调度抖动），不用它判达标。
      const staleForMs = !hb ? null : (hb.lastTickAt != null ? now - hb.lastTickAt : null);
      const stale = !hb || (staleForMs != null && staleForMs > periodMs * periods);
      if (stale) {
        const detectedInMs = now - started;
        // 判死口径两套不许混算：调用方（用例）告知进程已退出 ⇒ process_exit；只看到心跳停 ⇒ heartbeat_stall。
        // code 走唯一词表之家（没登记就 VOCAB_UNKNOWN，判据自己红），替身也不许造词。
        const VCause = { cause: processExit ? vocabMod.V.workerLostCause('process_exit') : vocabMod.V.workerLostCause('heartbeat_stale'), code: vocabMod.V.failureCode('WORKER_LOST') };
        // 掉线不占 §17.2 分母：走 queue_wait{rule:'WORKER_LOST'}（与基底 queue.mjs 同口径）
        await appendStat({ kind: 'queue_wait', rule: 'WORKER_LOST', outcome: 'stalled', actor: 'core', runId });
        // 2026-12-04 lead 裁决：worker 掉线是**观测/失败事实**，不是生命周期状态 ——
        // §2.6 的 RUN_STATES 里没有 worker_lost，替身也不许发明它。事实记进 failure + 事件。
        if (await runsT.get(runId)) {
          await runsT.update(runId, {
            state: 'orphan_suspect',
            // §2.6 的 19 项 FailureCode 里没有 WORKER_LOST → 掉线事实记最贴近的 NODE_MISSING + 原文
            failure: { code: VCause.code, stage: 'stream', message: `WORKER_LOST：worker ${VCause.cause === vocabMod.V.workerLostCause('process_exit') ? '进程已退出' : '心跳停滞'}（staleForMs=${staleForMs}）`, retryable: true, nextAction: 'same_idemKey_resubmit' },
            recovery: { workerLost: true, workerLostCause: VCause.cause, detectedInMs, staleForMs },
          });
        }
        return { lost: true, detectedInMs, staleForMs, periodMs, periods, lastHeartbeat: hb?.lastTickAt ?? null };
      }
      await new Promise((r) => setTimeout(r, Math.max(10, periodMs / 4)));
    }
    return { lost: false };
  }

  /** 超时兜底：provider 没有 cancel 时也必须收口（Q8），并写 TIMEOUT 事件。 */
  async function withTimeout({ provider, runId = 'mr-timeout', externalId = null, providerCtx, ms = 300, work } = {}) {
    let timer;
    const guard = new Promise((_, rej) => {
      timer = setTimeout(() => {
        const e = new Error(`TIMEOUT: ${ms} ms 内未收口（provider ${provider?.name || '?'} ${provider?.cancel ? '有' : '无'} cancel）`);
        e.code = 'TIMEOUT';
        rej(e);
      }, ms);
    });
    try {
      return await Promise.race([work(), guard]);
    } catch (e) {
      await appendStat({ kind: 'submit', runId, provider: provider?.name, outcome: 'rejected', taxonomy: 'TIMEOUT', actor: 'core' });
      if (e.code === 'TIMEOUT' && provider?.cancel) {
        const r = await provider.cancel(externalId, 'hard', providerCtx || { runId, tempDir: home.temp, http: null }).catch((e) => ({ applied: false, note: String(e && e.message || e) }));
        e.cancelAttempted = true;
        e.cancelApplied = r.applied;
      }
      throw e;
    } finally { clearTimeout(timer); }
  }

  async function seedModels(list) {
    for (const m of list) await modelsT.put(m.sha256, m);
    return list.length;
  }
  async function seedServices(list) {
    for (const s of list) await servicesT.put(s.id, s);
    return list.length;
  }
  function jobSeed(jobId, text) { jobOutput.set(jobId, { bytes: Buffer.from(text), readAt: 0, full: 0 }); }
  function counters_() { return { ...counters }; }

  /** 判据辅助：把 provider 注册进替身的注册表（真实现里是 core 的注册表 + 能力协商）。 */
  function registerProvider(name, provider) { providers[name] = provider; return name; }

  return {
    // contract 必需
    tools: () => TOOLS, hostMethods, callHost, persistArtifact, publish, gc, compute,
    appendStat, reconcileRuns, metrics, exportEvents, classifyAttribution, recomputeAgg,
    // 判据辅助（契约不要求存在，多余成员允许）
    putRun, getRun, runsTable: runsT, eventsTable: eventsT, aggTable: aggT,
    manifestsTable: manifestsT, deletedTable: deletedT, bySessionTable: bySessionT,
    usedBy, seedModels, seedServices, seedDerivatives, jobSeed, jobOutputStats: () => jobOutput,
    chargeQuota, quotaOf, submitIdempotent, watchWorker, withTimeout, registerProvider,
    counters: counters_, approvalRequests: () => approval.requests,
    statAppender, egressLog,
  };
}

export const TEST_ONLY = { SETTLEMENT_WORDS, PHYSICAL_COLUMNS, LICENSE_ENUM, PRE_SUBMIT_REJECT_CODES, NON_GENERATIVE_KINDS, APPROVAL_WORDS, REQUIRED };
