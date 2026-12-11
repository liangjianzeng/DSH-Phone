// AssetManifest 的生产者矩阵 → 机器校验（§2.7）。落库闸门的"字段表"，**唯一事实源**。
// ────────────────────────────────────────────────────────────────────────────
// 三条纪律（判据直接吃它们）：
//   · `R`＝必填、`O`＝可空但字段必须存在、缺必填 → core 在落库出口**拒绝落库**并归 `BAD_SPEC`，不写占位值。
//   · 未观测的量一律显式 `null`，**禁 `0` / `''` 占位**（`usage/delivery/evidence` 内出现 0 即判红）。
//   · `truth.degradation[]`（我们主动降档）／`mismatch[]`（provider 骗我们）／`notes[]`（探针或依赖不可用）
//     三者**不得混用**；`stub:true` 必须 `kind` 以 `-stub` 结尾且 **不得带 evidence**（带＝造假）。
'use strict';
import { err } from './errors.mjs';
import { hasOwn, getPath, assetIdOf } from './util.mjs';

import { LICENSE_USAGE as LEDGER_LICENSE_USAGE, VISIBILITIES as LEDGER_VISIBILITIES, PHYSICAL_COLUMNS as LEDGER_PHYSICAL_COLUMNS, CACHE_REPLAY_RULE } from '../ledgers/vocab.mjs';

export const LICENSE_ENUM = LEDGER_LICENSE_USAGE;
export { CACHE_REPLAY_RULE };
export const LICENSE_USAGE_UNKNOWN = 'unknown';
export const VISIBILITIES = LEDGER_VISIBILITIES;
export const MIME_BY_KIND = Object.freeze({
  image: 'image/png', music: 'audio/mpeg', video: 'video/mp4', voice: 'audio/wav', train: 'application/octet-stream',
  svg: 'image/svg+xml',
});
const IMAGE_LIKE = ['image', 'video', 'music'];

/**
 * 落库字段表**不在这里**——唯一之家是 `src/ledgers/required.mjs`（§2.7 生产者矩阵）。
 * 本节只把它**派生**成闸门好用的分块视图：表改一行，闸门跟着变，不存在第二份事实。
 * 裁判仍然只有这一个（M0-16 落库闸门），账本侧的 `validateForProducer` 只是用同一份表
 * 卡"提交前的申报面"（producer 轴不同、行集相同）。
 */
import { REQUIRED_MATRIX as LEDGER_REQUIRED_MATRIX, MEASURED_KINDS as LEDGER_MEASURED_KINDS, EVIDENCE_KINDS as LEDGER_EVIDENCE_KINDS } from '../ledgers/required.mjs';
import { REQUIRED_MATRIX as REQUIRED_MATRIX_VIA_INDEX } from '../ledgers/index.mjs';   // 经账本对外面再取一次，用于下面的同一性守卫
import './vocabcheck.mjs';   // 加载期词表体检（缺词即起不来，见该文件注释）
export { LEDGER_REQUIRED_MATRIX as REQUIRED_MATRIX, LEDGER_MEASURED_KINDS as MEASURED_KINDS, LEDGER_EVIDENCE_KINDS as EVIDENCE_KINDS };

/** 行是否适用于该 kind（`kinds` 缺省＝全 kind 适用）。 */
function rowApplies(row, kind) {
  return !row.kinds || (kind != null && row.kinds.includes(kind));
}

/** 派生：分块视图（`top` 不含点号路径；`nested` 按父路径聚叶子；`usageSource` 是其中的特例）。 */
function deriveRequired(matrix = LEDGER_REQUIRED_MATRIX) {
  const top = Object.freeze([...new Set(matrix.filter((r) => !r.path.includes('.')).map((r) => r.path))]);
  const parents = [...new Set(matrix.filter((r) => r.path.includes('.')).map((r) => r.path.slice(0, r.path.lastIndexOf('.'))))];
  const leafOf = (r, block) => { const leaf = r.path.slice(block.length + 1); return leaf.includes('.') ? null : leaf; };
  const nested = Object.freeze(parents.map((block) => Object.freeze({
    block,
    fields: Object.freeze([...new Set(matrix.map((r) => leafOf(r, block)).filter((f) => f !== null))]),   // **只取直接子字段**（孙字段由自己的块判）
  })));
  const usageSource = Object.freeze((nested.find((n) => n.block === 'usage.source') || { fields: [] }).fields);
  return Object.freeze({ top, nested, usageSource });
}
export const REQUIRED = deriveRequired();


/** 按 kind 取"必须存在"的顶层字段（`kinds` 门控：train 不该被要求填 width）。 */
export function requiredTopFor(kind, matrix = LEDGER_REQUIRED_MATRIX) {
  return matrix.filter((r) => !r.path.includes('.') && rowApplies(r, kind)).map((r) => r.path);
}
/** 按 kind 取某块的必填叶子。 */
export function requiredFieldsOf(block, kind, matrix = LEDGER_REQUIRED_MATRIX) {
  const prefix = `${block}.`;
  return [...new Set(matrix.filter((r) => r.path.startsWith(prefix) && rowApplies(r, kind))
    .map((r) => r.path.slice(prefix.length))
    .filter((leaf) => !leaf.includes('.')))];                   // 只取直接子字段，孙字段归各自的块
}

/**
 * **单一事实源守卫**（常驻，import 期即判）：账本侧若又长出第二份字面量字段表，
 * `validate.mjs` 再导出的 `REQUIRED_MATRIX` 就与 `required.mjs` 不是同一个对象 → 立刻抛。
 * 这是"搬表"这件事唯一会被悄悄回滚的地方，所以机判而不靠人眼。
 */
/** 同步版（import 期即判，覆盖每一条跑判据/每次起宿主的加载路径）。 */
export function assertSingleSourceFieldTableSync() {
  if (REQUIRED_MATRIX_VIA_INDEX && REQUIRED_MATRIX_VIA_INDEX !== LEDGER_REQUIRED_MATRIX) {
    throw err('DEPENDENCY_MISSING', '字段表出现第二份（`ledgers/validate.mjs` 又长出自己的字面量表）——唯一之家是 src/ledgers/required.mjs', {
      reasons: ['duplicate_required_matrix'], nextAction: '删掉 validate.mjs 里的字面量表，改为 import ./required.mjs',
    });
  }
  if (!LEDGER_REQUIRED_MATRIX?.length) throw err('DEPENDENCY_MISSING', 'required.mjs 没导出 REQUIRED_MATRIX（落库闸门没有字段表可判）', { reasons: ['missing:REQUIRED_MATRIX'] });
  return true;
}
assertSingleSourceFieldTableSync();

export async function assertSingleSourceFieldTable() {
  const home = await import('../ledgers/required.mjs');
  let exported = null;
  try { exported = (await import('../ledgers/validate.mjs')).REQUIRED_MATRIX ?? null; } catch { /* 账本侧改名/搬走：不算错 */ }
  if (exported && exported !== home.REQUIRED_MATRIX) {
    throw err('DEPENDENCY_MISSING', '字段表出现第二份（ledgers/validate.mjs 自带一份字面量表）——唯一之家是 src/ledgers/required.mjs', {
      reasons: ['duplicate_required_matrix'], nextAction: '删掉 validate.mjs 里的字面量表，改为 import ./required.mjs',
    });
  }
  if (!home.REQUIRED_MATRIX?.length) throw err('DEPENDENCY_MISSING', 'required.mjs 没导出 REQUIRED_MATRIX（落库闸门没有字段表可判）', { reasons: ['missing:REQUIRED_MATRIX'] });
  return true;
}


/** 导出/展示允许的列名（全部物理量）：取自账本线词表，结算类词出现即判红（M0-12）。 */
export const PHYSICAL_COLUMNS = LEDGER_PHYSICAL_COLUMNS;

/**
 * 纯校验：返回 reasons[]（空数组＝合法）。抛不抛由调用方决定（persist 统一抛 BAD_SPEC/CONSENT_MISSING）。
 * @param {object} m
 * @returns {string[]}
 */
export function validateManifest(m) {
  const reasons = [];
  const kind = m?.kind;
  for (const f of requiredTopFor(kind)) if (!hasOwn(m, f)) reasons.push(`missing:${f}`);
  for (const { block, fields } of REQUIRED.nested) {
    const o = getPath(m, block);
    if (o === undefined) continue;                 // 整块缺失已在 top 报（consent 另走 CONSENT_MISSING）
    if (o === null) continue;                      // 允许显式 null 的块（桩产物的 evidence）
    for (const f of requiredFieldsOf(block, kind)) if (!hasOwn(o, f)) reasons.push(`missing:${block}.${f}`);
  }
  if (m?.usage?.source) for (const f of requiredFieldsOf('usage.source', kind)) if (!hasOwn(m.usage.source, f)) reasons.push(`missing:usage.source.${f}`);

  // 占位值扫描：全局禁 ''；usage/delivery/evidence 内禁 0（未观测必须显式 null）
  const scan = (o, p) => {
    if (typeof o === 'string' && o === '') reasons.push(`PLACEHOLDER_EMPTY:${p}`);
    if (typeof o === 'number' && o === 0 && /^(usage|delivery|evidence)\./.test(p)) reasons.push(`PLACEHOLDER_ZERO:${p}`);
    if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) scan(v, `${p}.${k}`);
  };
  for (const k of ['usage', 'delivery', 'evidence', 'lineage', 'truth', 'compliance']) scan(m?.[k], k);

  // 实测块：探针不可用允许 null，但必须留 notes 说明（不给假数）
  if (IMAGE_LIKE.includes(m?.kind) && !m?.truth?.stub) {
    if ((m?.width == null || m?.height == null) && !(m?.truth?.notes || []).length) reasons.push('measured_null_without_notes');
  }
  // 桩产物纪律
  if (m?.truth?.stub) {
    if (!String(m.kind || '').endsWith('-stub')) reasons.push('STUB_KIND_NOT_MARKED');
    if (m.evidence != null) reasons.push('STUB_WITH_EVIDENCE');
  }
  // 许可枚举（必须含 missing；unknown 允许落库但 publish 一律拒）
  if (m?.compliance && !LICENSE_ENUM.includes(m.compliance.licenseUsage) && m.compliance.licenseUsage !== LICENSE_USAGE_UNKNOWN) {
    reasons.push(`bad_enum:licenseUsage=${m.compliance.licenseUsage}`);
  }
  if (m?.compliance?.visibility && !VISIBILITIES.includes(m.compliance.visibility)) reasons.push(`bad_enum:visibility=${m.compliance.visibility}`);
  // degradation / mismatch / notes 三者不得混用（同一条话术出现在两处＝把"我们降档"洗成"探针不可用"）
  for (const [a, b] of [['degradation', 'mismatch'], ['mismatch', 'notes'], ['degradation', 'notes']]) {
    const A = m?.truth?.[a], B = m?.truth?.[b];
    if (Array.isArray(A) && A.length && Array.isArray(B) && B.length && String(A[0]) === String(B[0])) reasons.push(`truth_${a}_${b}_mixed`);
  }
  // 血缘必须齐（断链＝不可追溯）：consent 单独走 CONSENT_MISSING，这里不重复报
  return reasons;
}

/** consent 判定（fail-closed）：缺字段＝未授权。 */
export function consentProblem(m) {
  if (!m?.compliance || !m.compliance.consent) return 'CONSENT_MISSING:compliance.consent';
  const c = m.compliance.consent;
  if (c.granted !== true) return 'CONSENT_MISSING:compliance.consent.granted';
  if (!Array.isArray(c.scope) || !c.scope.length) return 'CONSENT_MISSING:compliance.consent.scope';
  if (!c.evidenceRef) return 'CONSENT_MISSING:compliance.consent.evidenceRef';
  return null;
}

/** publish 闸门（Q11）：返回被挡的原因列表，空数组＝可发布。 */
export function publishBlockers(m) {
  const blocked = [];
  if (m?.truth?.stub) blocked.push('truth.stub');
  if ((m?.truth?.mismatch || []).length) blocked.push('truth.mismatch');
  if ((m?.truth?.degradation || []).length && !m?.truth?.degradationNotice) blocked.push('truth.degradationNotice');
  if (m?.compliance?.aiLabel !== true) blocked.push('compliance.aiLabel');
  if (!LICENSE_ENUM.includes(m?.compliance?.licenseUsage) || [LICENSE_USAGE_UNKNOWN, 'missing'].includes(m?.compliance?.licenseUsage)) blocked.push('compliance.licenseUsage');
  if (!m?.compliance?.consent || m.compliance.consent.granted !== true) blocked.push('compliance.consent');
  if (m?.compliance?.consent?.revokedAt != null) blocked.push('compliance.consent.revokedAt');
  if (!m?.compliance?.visibility) blocked.push('compliance.visibility');
  return blocked;
}

/**
 * core 侧装配一条完整 manifest（§2.7 生产者矩阵：身份/实测/truth/evidence/usage/delivery 由 **core** 填，
 * provider 只交 `reported` + `lineageBits` + `evidenceBits`）。
 *
 * @param {object} p
 * @param {object} [p.spec]        归一化后的 GenerationSpec
 * @param {object} [p.bits]        provider.artifacts() 的一项
 * @param {object} [p.run]         RunRecord（供血缘）
 * @param {object} [p.measured]    core 实测覆盖 {width,height,durationS,fps}；拿不到就留 null
 * @param {string[]} [p.notes]     探针/依赖说明（如 NO_FFMPEG），未实测时必须给
 * @param {object} [p.usage]       用量（未观测必须显式 null）
 * @param {object} [p.compliance]  合规覆盖（core 盖章项在 publish 时补）
 * @param {object} [p.cache]       `/history` 缓存诊断（CACHE_REPLAY 判定的输入）
 */
export function assembleAssetManifest(p = {}) {
  const {
    spec = {}, bits = {}, run = {}, kind, measured = {}, notes = [], usage = {}, compliance = {}, evidence = {}, truth = {}, cache = null,
  } = p;
  const k = kind || spec.kind || bits.kind || 'image';
  const bytes = Buffer.isBuffer(bits.bytes) ? bits.bytes : null;
  // svg：尺寸由 provider 从 viewBox/width-height 确定性解析 ⇒ 实测缺席时取 reported.dims（非猜数）。
  const svgDims = k === 'svg' ? (bits.reported?.dims || null) : null;
  const m = {
    // 身份块：id 由 core 用 node:crypto 实测（这里先按 bits 算，persist 再复算对账）
    id: bits.id || (bytes ? assetIdOf(bytes) : 'sha256:RECOMPUTED'),
    kind: k,
    mime: bits.contentType || MIME_BY_KIND[k] || 'application/octet-stream',
    bytes: bytes ? bytes.length : (bits.bytes ?? null),
    // 实测块：探针不可用 ⇒ null + notes（面板显示"未实测"，不给假数）。
    // svg 例外：尺寸由 provider 从 viewBox/width-height **确定性解析**（文本解析非探针测量、更非猜数）
    // ⇒ 实测缺席时取 reported.dims（svg 不在 MEASURED_KINDS，ffprobe 本就不量它）。
    width: measured.width ?? (svgDims?.width ?? null),
    height: measured.height ?? (svgDims?.height ?? null),
    durationS: measured.durationS ?? null,
    fps: measured.fps ?? null,
    // 自报块：provider 给不出＝null，与实测不符 → core 为准 + truth.mismatch[]
    reported: {
      bytes: bits.reported?.bytes ?? null,
      dims: bits.reported?.dims ?? null,
      duration: bits.reported?.duration ?? null,
    },
    preview: { poster: null, thumbs: [], waveform: null },
    lineage: {
      jobId: run.jobId ?? null, sessionId: run.sessionId ?? null, turn: run.turn ?? null, toolCallId: run.toolCallId ?? null,
      provider: bits.lineage?.provider ?? run.provider ?? null,
      service: bits.lineage?.service ?? run.service ?? null,
      recipe: bits.lineage?.recipe ?? run.recipe?.id ?? null,
      recipeSha16: bits.lineage?.recipeSha16 ?? run.recipe?.sha16 ?? null,
      comfyCommit: bits.lineage?.comfyCommit ?? run.recipe?.comfyCommit ?? 'n/a',
      customNodeVersions: bits.lineage?.customNodeVersions ?? run.recipe?.customNodeVersions ?? null,
      graphHash: bits.lineage?.graphHash ?? 'n/a',
      promptHash: bits.lineage?.promptHash ?? 'n/a',
      model: bits.lineage?.model ?? null,
      modelSha: bits.lineage?.modelSha ?? null,
      providerVersion: bits.lineage?.providerVersion ?? null,      // 同上：出了"哪一版 provider 的图"要能答
      seed: bits.lineage?.seed ?? spec.render?.seed ?? null,       // 无 seed 语义 ⇒ null，不许填 0 冒充
      params: bits.lineage?.params ?? spec.providerParams ?? {},
      parentAssets: (spec.refAssets || []).map((r) => r.assetId).filter(Boolean),
    },
    truth: {
      stub: false, placeholder: false, kindStub: false,
      degradation: [], degradationNotice: null,
      notes: [...notes], mismatch: [],
      cacheDiag: cache ? { executionCached: cache.executionCached ?? null, cachedNodes: cache.cachedNodes ?? null, historyCachedNodes: cache.historyCachedNodes ?? null } : null,
      ...truth,
    },
    compliance: {
      aiLabel: false, watermark: false,
      licenseModel: LICENSE_USAGE_UNKNOWN, licenseUsage: LICENSE_USAGE_UNKNOWN, music: [],
      consent: null, visibility: 'private', ttlMs: null, purgedAt: null,
      ...compliance,
    },
    // 取证块：允许 null 但必须显式写 null（桩产物带 evidence 视为造假）
    evidence: {
      host: bits.evidenceBits?.host ?? run.endpoint ?? null,
      externalId: bits.evidenceBits?.externalId ?? run.externalId ?? null,
      wallMs: bits.evidenceBits?.wallMs ?? null, warmMs: bits.evidenceBits?.warmMs ?? null,
      out: 'n/a', attestRef: bits.evidenceBits?.attestRef ?? null,
      // 配方等价锁的四样 + 指纹出处（impl-tools 2026-12-04）：**逐字段白名单会把 provider 交来的键丢掉**，
      // 于是"收了 x-echo-trace 却没交进账"、"缺【provider 版本】"成了 core 侧的红。规矩：交了就带上、没交 null
      //（不许填 'unknown'/'n/a' —— Lane A 有专抓占位词的负控；null 是"确知没有"与"没观测"的唯一写法）。
      providerVersion: bits.evidenceBits?.providerVersion ?? null,
      echoTrace: bits.evidenceBits?.echoTrace ?? null,
      requestId: bits.evidenceBits?.requestId ?? null,
      paramsSha16: bits.evidenceBits?.paramsSha16 ?? null,
      modelShaSource: bits.evidenceBits?.modelShaSource ?? null,
      ...evidence,
    },
    // 用量块：未观测 ⇒ null 而非 0，逐字段标 measured/reported
    usage: {
      gpuMs: usage.gpuMs ?? null, vramPeakMiB: usage.vramPeakMiB ?? null,
      vramMs: usage.vramMs ?? null, queueWaitMs: usage.queueWaitMs ?? null,
      source: {
        gpuMs: sourceOf(usage.gpuMs, usage.source?.gpuMs),
        vramPeakMiB: sourceOf(usage.vramPeakMiB, usage.source?.vramPeakMiB),
        vramMs: sourceOf(usage.vramMs, usage.source?.vramMs),
        queueWaitMs: sourceOf(usage.queueWaitMs, usage.source?.queueWaitMs),
      },
    },
    delivery: { publishedTo: null, publishedAt: null, aiLabeled: false, licenseCleared: false },
    runId: run.runId ?? null,
    createdAt: run.createdAt ?? null,
    updatedAt: run.updatedAt ?? null,
  };
  return m;
}

const sourceOf = (value, explicit) => (value == null ? null : explicit || 'measured');

/** 装配 + 校验 + 缺件即抛（给 queue/工具路径用；落库闸门另加 consent/模型/墓碑三关）。 */
export function assertManifestLegal(m) {
  const reasons = validateManifest(m);
  if (reasons.length) throw err('BAD_SPEC', `AssetManifest 不合规：${reasons.join(', ')}`, { reasons, assetId: m?.id });
  return m;
}
