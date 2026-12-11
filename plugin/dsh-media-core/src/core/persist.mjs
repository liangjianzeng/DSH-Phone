// 落库闸门（M0-16 · §2.7 / §2.6a）：缺 `R` 字段拒落、与 media_models 对账、墓碑命中判红、
// 自报与实测不符写 truth.mismatch[] 并让 publish fail-closed、**CACHE_REPLAY 不计一次生成**。
// ────────────────────────────────────────────────────────────────────────────
// 为什么 CACHE_REPLAY 必须在落库这一层拦（而不是在指标层）：同 seed 重提时"假产物数 == 0"会被静默击穿。
// 真生成 vs 缓存回放的唯一信号是 `/history` 的 `execution_cached`；命中全节点缓存的一次提交：
//   `media_runs.state` **不进 succeeded**、**不落 media_assets**、**不进 usage 与配额计量**、不出资产卡，
//   只写一条 `media_stats{kind:'settle'}` 并在 `rule` 标 `CACHE_REPLAY`（**不新增 failure code**）。
'use strict';
import fs from 'node:fs';
import path from 'node:path';
import { err } from './errors.mjs';
import { assetIdOf } from './util.mjs';
import { validateManifest, consentProblem } from './manifest.mjs';
// W1（2026-12-09）：场景创作双索引的词表机检（role/origin/status/scene）。单一事实在
// asset-index.mjs；persist 只消费 reasons[]（词表外 ⇒ BAD_SPEC，设计 §5.10 验收锚点）。
import { manifestVocabReasons } from './asset-index.mjs';

/**
 * @param {object} deps
 * @param {ReturnType<import('./store.mjs').createStore>} deps.store
 * @param {{objects:string, temp:string}} deps.home
 * @param {() => number} deps.clock
 * @param {(level:string, text:string)=>void} deps.log
 * @param {(body:any)=>Promise<any>} deps.appendStat
 * @param {(bytes:Buffer, hint?:object)=>Promise<{width?:number|null,height?:number|null,durationS?:number|null,fps?:number|null,notes?:string[]}>} [deps.probeMedia]
 *        core 自己的探针（node:crypto + 自研/ffprobe）。拿不到就回 null + notes，**不给假数**。
 * @param {{persistSkipStep?:string|null}} [deps.faults] 判据用故障注入（negative control）
 * @param {{indexPut?:Function}} [deps.assetIndex] W1 缝：createAssetIndex 产物（kernel 线注入）。
 *        给了 ⇒ 落库后维护 by_role/by_scene 索引（失败不推翻落库——manifests 是真相，索引可
 *        verify+repair 重建，但响亮 warn）；没给 ⇒ 明说跳过一次（不静默、不假装索引在维护）。
 */
export function createPersistGate({ store, home, clock, log, appendStat, probeMedia = null, faults = {}, assetIndex = null }) {
  const manifestsT = store.manifestsTable();
  const bySessionT = store.bySessionTable();
  const deletedT = store.deletedTable();
  const modelsT = store.modelsTable();
  const counters = { persistWrites: 0, placeholderHits: 0, indexErrors: 0 };
  if (!assetIndex || typeof assetIndex.indexPut !== 'function') {
    // 可选件缺席＝明说跳过（与 prefs 同纪律）：索引维护停摆必须可见，不许静默。
    log('warn', 'persist：assetIndex 未注入 ⇒ by_role/by_scene 索引维护跳过（kernel 线接 createAssetIndex 后生效）');
  }

  /**
   * 落库。**任何**一步不过就抛，且抛之前不落任何字节（"拒落不得留下任何记录"）。
   * @param {object} p
   * @param {Buffer} p.bytes            产物字节（core 实测的唯一依据，不信 provider 自报）
   * @param {object} p.manifest         待落 manifest
   * @param {Array<{sha256?:string,modelSha?:string}>} [p.models] media_models 快照；省略即读域里的表
   * @param {object} [p.measured]       core 实测覆盖（探针结果）
   * @param {object} [p.cache]          `{executionCached, cachedNodes, historyCachedNodes, totalNodes, seed}`
   * @param {string} [p.runId]
   * @returns {Promise<{assetId:string|null, manifest?:object, deduped:boolean, cacheReplay?:boolean, mismatch:string[]}>}
   */
  async function persistArtifact(p = {}) {
    const { bytes, manifest, models, measured, cache, runId } = p;
    if (!Buffer.isBuffer(bytes)) throw err('BAD_SPEC', 'persistArtifact 需要产物字节（core 实测，不信 provider 自报）', { reasons: ['bad_type:bytes'] });

    const m = structuredClone(manifest);
    if (!m || typeof m !== 'object') throw err('BAD_SPEC', 'persistArtifact 需要 manifest', { reasons: ['missing:manifest'] });

    // ①a 字段白名单纪律（W1② · 评审 F1，RUN_FIELDS 同构）：未知字段打 warn——**不拒、不丢**
    //     （additive：宁可 warn 出来对账，也不丢字段制造第二份真相）。白名单汇总见 MANIFEST_FIELDS。
    const unknownFields = checkManifestFields(m);
    if (unknownFields.length) {
      log('warn', `persistArtifact：manifest 含白名单外字段 ${unknownFields.join(',')}（MANIFEST_FIELDS 未在册）——未拒未丢；请对账：该字段该进白名单，还是写点漂移`);
    }

    // ① 身份：id 由 core 用 node:crypto 复算，与申报不符即丢（provider 骗不了闸门）
    const computedId = assetIdOf(bytes);
    if (m.id && m.id !== 'sha256:RECOMPUTED' && m.id !== computedId) {
      throw err('BAD_SPEC', `manifest.id 与实测 sha256 不符（${m.id} ≠ ${computedId}）→ 丢弃`, { reasons: ['id_mismatch'] });
    }
    m.id = computedId;
    m.bytes = bytes.length;

    // ② 实测块：只有调用方/探针明确给出实测值才覆盖；探针不可用 ⇒ 保留 null + notes
    if (measured) {
      for (const f of ['width', 'height', 'durationS', 'fps']) if (measured[f] !== undefined) m[f] = measured[f];
      if (Array.isArray(measured.notes) && measured.notes.length) {
        m.truth = { ...(m.truth || {}), notes: [...new Set([...(m.truth?.notes || []), ...measured.notes])] };
      }
    }

    // ②b 实测是 **core 的义务**（§2.7 生产者矩阵里 width/height/durationS/fps 的 producer=core）：
    //     调用方（工具线、卡片按钮）没有探针、也不该有。没给实测就现场测一次，探针不可用时
    //     显式写 `notes:['NO_PROBE']` —— 闸门据此放行"null + 说明"，但绝不放行"null + 沉默"。
    if (!measured) {
      const self = await measure(bytes, { kind: m.kind, mime: m.mime });
      for (const f of ['width', 'height', 'durationS', 'fps']) if (m[f] == null && self[f] != null) m[f] = self[f];
      if (self.notes.length) m.truth = { ...(m.truth || {}), notes: [...new Set([...(m.truth?.notes || []), ...self.notes])] };
    }

    // ③ 字段矩阵 + consent（缺字段＝未授权，fail-closed）
    const reasons = validateManifest(m);
    const consent = consentProblem(m);
    if (consent) reasons.push(consent);
    // ③b W1 词表机检（设计 §5.10 验收锚点：枚举外角色→BAD_SPEC）：role/origin/status 词表外、
    //     scene 形态不合 ⇒ 拒落（additive 字段缺席合法；给了就必须在册）。
    reasons.push(...manifestVocabReasons(m));
    if (reasons.length) {
      const code = reasons.some((r) => r.startsWith('CONSENT_MISSING')) ? 'CONSENT_MISSING' : 'BAD_SPEC';
      throw err(code, `拒绝落库：${reasons.join(', ')}`, { reasons, assetId: m.id });
    }

    // ④ 与 media_models 对账（对不上＝禁拿缓存冒充）。
    // 豁免（2026-12-08）：lineage.provider=host-upload（面板上传/拍照入库）无权重
    // 身份 ⇒ modelSha null 合法；生成资产的对账纪律一点不松。
    // 2026-12-11 扩：host-file／host-attachment（宿主磁盘/附件直读入库，用户裁决
    // 「字节不过推理上下文」）同为无模型来源，同豁免；对账纪律不变。
    const noModelProvenance = ['host-upload', 'host-file', 'host-attachment'].includes(m.lineage?.provider);
    const table = models || (await modelsT.entries()).map(([, v]) => v);
    // 2026-12-09：`(table || [])` 只挡空值——models 传成 Map/普通对象（truthy 非数组）时
    // `.some` 当场炸 "(table || []).some is not a function"（2026-12-08 16:44 实测 mr-8c24l8）。
    // 四种形态统一归一成行数组；认不出来的形态如实空数组（对不上账=拒落，方向不变）。
    const rows = Array.isArray(table) ? table
      : table && typeof table.values === 'function' ? [...table.values()]
      : table && typeof table === 'object' ? Object.values(table)
      : [];
    const known = rows.some((x) => x?.sha256 === m.lineage.modelSha || x?.modelSha === m.lineage.modelSha);
    if (!known && !noModelProvenance) {
      throw err('MODEL_MISSING', `lineage.modelSha=${m.lineage.modelSha} 不在 media_models → 拒落（禁拿缓存冒充）`, {
        reasons: [`modelSha=${m.lineage.modelSha}`], nextAction: '先把该权重登记进 media_models（含 sha256 与来源），再重跑',
      });
    }

    // ⑤ 幽灵资产：命中墓碑即判红（幂等缓存不得命中已回收 assetId）
    if (await deletedT.get(m.id)) throw err('GHOST_ASSET', `幂等缓存命中墓碑 ${m.id}：已回收 assetId 不得命中`, { reasons: ['ghost:self'] });
    for (const parent of m.lineage.parentAssets || []) {
      if (await deletedT.get(parent)) throw err('GHOST_ASSET', `parentAssets 引用已回收 assetId ${parent}`, { reasons: [`ghost:parentAssets=${parent}`] });
    }

    // ⑥ CACHE_REPLAY：全节点 execution_cached 命中 ⇒ 这不是"生成"，一条资产都不落、一次配额都不计
    const replay = detectCacheReplay({ cache, manifest: m });
    if (replay.mismatch.length) {
      m.truth = { ...(m.truth || {}), mismatch: [...new Set([...(m.truth?.mismatch || []), ...replay.mismatch])] };
    }
    if (replay.replay) {
      // 只写一条 settle 事件，rule 标 CACHE_REPLAY；不新增 failure code
      await appendStat({
        kind: 'settle', rule: 'CACHE_REPLAY', runId: runId ?? m.runId ?? null, provider: m.lineage?.provider ?? null,
        service: m.lineage?.service ?? null, recipe: m.lineage?.recipe ?? null, sessionId: m.lineage?.sessionId ?? null,
        outcome: 'cache_replay', actor: 'core',
      });
      log('warn', `CACHE_REPLAY：全节点缓存命中（${replay.reasons.join('; ')}）→ 不计一次生成`);
      return { assetId: null, cacheReplay: true, deduped: false, mismatch: m.truth?.mismatch || [], reasons: replay.reasons };
    }

    // ⑦ 自报 vs 实测：以 core 为准，差异写 truth.mismatch[]（publish 随后 fail-closed）
    //     缓存诊断的自报漂移（⑥ 里已并进 m.truth.mismatch）必须保留 —— 那是"provider 骗我们"的证据
    const mismatch = [...new Set([...(m.truth?.mismatch || []), ...computeMismatch(m, bytes)])];
    m.truth = { ...(m.truth || {}), mismatch };

    // ⑧ 幂等：同内容已入库 → 直接返回既有（不重复写、不重复计量）
    const existing = await manifestsT.get(m.id);
    if (existing) return { assetId: m.id, manifest: existing, deduped: true, mismatch: existing.truth?.mismatch || [] };

    // ⑨ 落盘：实体字节 + 索引 + 会话反查（内容寻址，$DSH_HOME/media/objects/<2hex>/<assetId>）
    const objDir = path.join(home.objects, m.id.slice(7, 9));
    fs.mkdirSync(objDir, { recursive: true });
    const objPath = path.join(objDir, m.id);
    try { fs.writeFileSync(objPath, bytes, { mode: 0o600, flag: 'wx' }); }
    catch (e) { if (e?.code !== 'EEXIST') throw err('DEPENDENCY_MISSING', `实体字节落盘失败：${objPath}（${e?.code || e?.message}）`, { reasons: ['write_failed'] }); }
    if (faults.persistSkipStep === 'bytes') {
      log('warn', `fault injection：跳过落盘计数（persistSkipStep=bytes）`);
    }
    // 批次 G2（2026-12-08 用户需求"看出样本产出先后"）：首落盘打 createdAt 时间戳；
    // 若同 id 已在册（EEXIST 重落盘等路径）保留旧 createdAt——创建时间不得被重写漂移。
    // 老资产（本改动前落盘）无 createdAt ⇒ 下游 null ⇒ 面板显"时间未观测"，不编。
    const prevM = await manifestsT.get(m.id).catch(() => null);
    await manifestsT.put(m.id, { ...m, createdAt: prevM && Number.isFinite(prevM.createdAt) ? prevM.createdAt : clock(), updatedAt: clock() });
    const sessionId = m.lineage?.sessionId;
    if (sessionId) {
      const idx = (await bySessionT.get(sessionId)) || { assetIds: [] };
      if (!idx.assetIds.includes(m.id)) { idx.assetIds = [...idx.assetIds, m.id]; await bySessionT.put(sessionId, idx); }
    }
    // ⑨b W1 缝：by_role/by_scene 索引维护（assetIndex 由 kernel 线注入才生效）。
    //     索引失败**不推翻落库**（manifests＋字节已落是事实；索引漂移 verify+repair 可重建），
    //     但响亮 warn＋计数（不静默——停摆不许无声）。
    if (assetIndex && typeof assetIndex.indexPut === 'function') {
      try { await assetIndex.indexPut(m); }
      catch (e) { counters.indexErrors++; log('warn', `persist：索引维护失败（落库结论不变）：${e?.code || ''} ${e?.message || e}`); }
    }
    counters.persistWrites++;
    return { assetId: m.id, manifest: m, deduped: false, mismatch, objectPath: objPath };
  }

  /** 探针（可选注入）：给 core 实测块用；不可用必须回 notes，**不给假数**。 */
  async function measure(bytes, hint = {}) {
    if (!probeMedia) return { width: null, height: null, durationS: null, fps: null, notes: ['NO_PROBE'] };
    try {
      const r = await probeMedia(bytes, hint);
      const notes = Array.isArray(r?.notes) ? r.notes : [];
      const out = { width: r?.width ?? null, height: r?.height ?? null, durationS: r?.durationS ?? null, fps: r?.fps ?? null, notes };
      if ((out.width == null || out.height == null) && !out.notes.length) out.notes.push('PROBE_UNAVAILABLE');
      return out;
    } catch (e) {
      return { width: null, height: null, durationS: null, fps: null, notes: [`PROBE_FAILED:${e?.code || e?.name || 'ERR'}`] };
    }
  }

  // 2026-12-09：objectPath 归一冒号形——manifests 表键是 sanitizeKey 后的横杠形
  // （sha256-<hex>），而磁盘对象文件名是冒号形（sha256:<hex>，assetIdOf 原样）。
  // 旧版拿横杠形 id 直拼路径 ⇒ gc 的 bytes 步 rmSync(force) 空转"成功"、对象字节
  // 泄漏成孤儿；route 侧靠调用方先转冒号才没炸。单点归一，两种形态都收。
  return { persistArtifact, measure, counters, objectPath: (assetId) => { const cid = String(assetId).startsWith('sha256-') ? `sha256:${String(assetId).slice(7)}` : String(assetId); return path.join(home.objects, cid.slice(7, 9), cid); } };
}

/**
 * W1②（评审 F1）：manifest 字段白名单——RUN_FIELDS 同构纪律（ledgers/vocab.mjs 的 run 侧
 * 白名单管"漂移字段打 warn"，这里管 manifest 侧）。
 * ── 汇总口径：grep 全部现有写点所得，不是拍脑袋列的——
 *   · assembleAssetManifest（§2.7 生产者矩阵）：id/kind/mime/bytes/width/height/durationS/fps/
 *     reported/preview/lineage/truth/compliance/evidence/usage/delivery/runId/createdAt/updatedAt；
 *   · favorite（tools/index.mjs）：favoriteAt；gc 断链/publish 盖章/writeDerivatives：只动已在册字段；
 *   · 验收替身 accept-impl/tools.mjs 与 tools/selfcheck.mjs 的种子写点：objectPath；
 *   · W1 新增（additive，场景创作双索引）：role/scene/origin/status ＋ ORPHANED 标记三件套
 *     orphaned/orphanedAt/orphanedBy（gc.mjs sweepOrphans 写）。
 *   注：任务示例里的 consent/ttlMs 在 compliance 块内（非顶层）；previewPath 不是 manifest 字段；
 *   exportLinkName 是 tools/index.mjs 的函数名——写点 grep 是依据，不以示例清单为准。
 * put 路径对未知字段**只 warn 不拒不丢**（additive 纪律）：漏字段会在 warn 里暴露，对账后补表。
 */
export const MANIFEST_FIELDS = Object.freeze([
  // 身份/实测/自报/块（assembleAssetManifest §2.7）
  'id', 'kind', 'mime', 'bytes', 'width', 'height', 'durationS', 'fps',
  'reported', 'preview', 'lineage', 'truth', 'compliance', 'evidence', 'usage', 'delivery',
  // 时间/水印/路径（persist/gc/publish/favorite/验收种子写点）
  'runId', 'createdAt', 'updatedAt', 'favoriteAt', 'objectPath',
  // W1 新增（additive）＋ ORPHANED 标记
  'role', 'scene', 'origin', 'status', 'orphaned', 'orphanedAt', 'orphanedBy',
]);

/**
 * manifest 顶层未知字段检查（白名单外 ⇒ 返回字段名数组；空数组＝在册）。
 * 只查顶层键；块内字段的必填/枚举归 validateManifest（manifest.mjs）管，不重复判。
 * @param {object} m
 * @returns {string[]}
 */
export function checkManifestFields(m) {
  if (!m || typeof m !== 'object') return [];
  return Object.keys(m).filter((k) => !MANIFEST_FIELDS.includes(k));
}

/**
 * W1⑥ TTL/consent 传播（设计 §5.10 传播规则 1）：派生物（anchor/keyframe/take/frame）派生时
 * **原样继承**源资产的 {consent, ttlMs}——真人源 72h 到期，锚点随之到期，不许独立续命。
 * 供 derive.mjs 调用（B 线）：返回 clone（防别名写穿——派生物改 consent 不许改到源记录）。
 * 源无 consent/ttlMs ⇒ {consent:null, ttlMs:null}（如实回空，不编；落库闸 consentProblem 随后 fail-closed）。
 * @param {object} sourceManifest 源资产 manifest
 * @returns {{consent:object|null, ttlMs:number|null}}
 */
export function inheritConsentFrom(sourceManifest) {
  const c = sourceManifest?.compliance?.consent;
  const t = sourceManifest?.compliance?.ttlMs;
  return {
    consent: c && typeof c === 'object' ? structuredClone(c) : null,
    ttlMs: Number.isFinite(t) ? t : null,
  };
}

/** 自报 vs 实测：三条都对账（bytes / dims / duration），以 core 为准。 */
export function computeMismatch(m, bytes) {
  const out = [];
  const rep = m.reported || {};
  if (rep.bytes != null && rep.bytes !== bytes.length) out.push(`reported.bytes=${rep.bytes}!=measured=${bytes.length}`);
  if (rep.dims?.w != null && m.width != null && rep.dims.w !== m.width) out.push(`reported.dims.w=${rep.dims.w}!=measured=${m.width}`);
  if (rep.dims?.h != null && m.height != null && rep.dims.h !== m.height) out.push(`reported.dims.h=${rep.dims.h}!=measured=${m.height}`);
  if (rep.duration != null && m.durationS != null && rep.duration !== m.durationS) out.push(`reported.duration=${rep.duration}!=measured=${m.durationS}`);
  return out;
}

/**
 * CACHE_REPLAY 判定（§2.7 诚实块那条）。
 * @param {{cache?:{executionCached?:boolean,cachedNodes?:string[],totalNodes?:number,historyCachedNodes?:string[]|null}, manifest?:object}} p
 * @returns {{replay:boolean, reasons:string[], mismatch:string[]}}
 */
export function detectCacheReplay({ cache, manifest } = {}) {
  const reasons = [];
  const mismatch = [];
  if (!cache) return { replay: false, reasons, mismatch };
  const cached = Array.isArray(cache.cachedNodes) ? cache.cachedNodes : null;
  const total = Number.isFinite(cache.totalNodes) ? cache.totalNodes : (Array.isArray(cache.allNodes) ? cache.allNodes.length : null);
  if (cache.executionCached === true) reasons.push('history.execution_cached=true');
  if (cached && total && cached.length >= total) reasons.push(`cachedNodes=${cached.length}/${total} 全节点命中`);
  // provider 自报与 core 从 /history 读到的不一致 ⇒ 它在骗我们（不是探针不可用，也不是我们降档）
  const coreSeen = Array.isArray(cache.historyCachedNodes) ? new Set(cache.historyCachedNodes) : null;
  if (coreSeen && cached) {
    const drift = [...new Set([...cached.filter((x) => !coreSeen.has(x)), ...[...coreSeen].filter((x) => !cached.includes(x))])];
    if (drift.length) mismatch.push(`cachedNodes 自报与 /history 不符：${drift.slice(0, 6).join(', ')}`);
  }
  return { replay: reasons.length > 0, reasons, mismatch };
}
