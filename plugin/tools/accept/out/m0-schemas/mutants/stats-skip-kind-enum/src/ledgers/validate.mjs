// 落库前校验：producer + required 矩阵（§2.7）＋ 诚实产物纪律
// ────────────────────────────────────────────────────────────────────────────
// 这块是"假产物数 == 0"的地基，M0-16 的落库闸门与两本账的写入路径共用它，所以
// 表**照 §2.7 逐行抄**（字段块 / 生产者 / 必填 / null 语义），改表必须同步设计文档。
//
// 三条硬规矩（判据逐条盯着）：
//   1. **不同 producer 的必填集不同**：provider 只准被它自报的那几行卡；core 自算的
//      行（身份/实测/派生/交付）在申报面缺失不算错 —— 落库终稿（producer:'core'）才全量卡。
//      例：删掉 `bytes` 在申报面与落库面都该放行（core 用 node:crypto 实测补齐）。
//   2. **缺 R 字段 → 拒绝落库并归 BAD_SPEC**（consent 类归 CONSENT_MISSING，fail-closed）。
//   3. **库里不得有 `0` / `''` 占位值**：未知一律显式 `null`。命中即 PLACEHOLDER_* 理由。
'use strict';
import {
  LICENSE_USAGE, VISIBILITIES, USAGE_FIELDS, USAGE_SOURCES, SETTLEMENT_WORDS, PHYSICAL_COLUMNS,
} from './vocab.mjs';
import { pickCode } from './errors.mjs';

/** 产物 kind（`-stub` 是桩产物的自证后缀，§2.7 诚实行）。 */
export const MANIFEST_KINDS = Object.freeze([
  'image', 'video', 'music', 'voice', 'train', 'asr', 'vision-eval', 'dataset',
]);
import { REQUIRED_MATRIX, MEASURED_KINDS, EVIDENCE_KINDS, PRODUCERS, PROVIDER_SIDE } from './required.mjs';
// 字段表住在 `./required.mjs`（唯一之家）。这里只做再导出，保持 `index.mjs` 的对外面不变。
export { REQUIRED_MATRIX, PRODUCERS };

/** 占位值扫描的豁免路径前缀：provider 原样参数里 `''` 是业务值，不是我们的占位。 */
const PLACEHOLDER_EXEMPT = ['lineage.params', 'providerParams', 'compliance.music', 'truth.degradation', 'truth.notes', 'truth.mismatch'];
/** 允许出现数值 0 的路径前缀（0 只在 usage/delivery/evidence 三块里算占位）。 */
const ZERO_SCOPES = ['usage', 'delivery', 'evidence'];

const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o ?? {}, k);
const getIn = (o, p) => p.split('.').reduce((cur, k) => (cur == null ? undefined : cur[k]), o);
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * 占位值扫描：`''` 与「usage/delivery/evidence 里的 0」都是占位（未观测必须写 null）。
 * @param {any} value 待扫对象（一般传整份 manifest）
 * @param {string} [rootPath]
 * @returns {string[]} 形如 `PLACEHOLDER_EMPTY:lineage.model` / `PLACEHOLDER_ZERO:usage.gpuMs`
 */
export function scanPlaceholders(value, rootPath = '') {
  const reasons = [];
  const walk = (v, p) => {
    if (typeof v === 'string' && v === '') reasons.push(`PLACEHOLDER_EMPTY:${p}`);
    if (typeof v === 'number' && v === 0 && ZERO_SCOPES.some((s) => p === s || p.startsWith(s + '.'))) {
      // `0` 只有在**逐字段标了 measured** 时才是事实，不是占位
      const measured = p.startsWith('usage.') && usageClaimedMeasured(value, p);
      if (!measured) reasons.push(`PLACEHOLDER_ZERO:${p}`);
    }
    if (isPlainObject(v)) for (const [k, sub] of Object.entries(v)) walk(sub, p ? `${p}.${k}` : k);
    else if (Array.isArray(v)) v.forEach((item, i) => walk(item, `${p}[${i}]`));
  };
  walk(value, rootPath);
  return reasons.filter((r) => !PLACEHOLDER_EXEMPT.some((ex) => r.slice(r.indexOf(':') + 1).startsWith(ex)));
}

/** `usage.gpuMs === 0` 只有当 `usage.source.gpuMs === 'measured'` 才算实测事实。 */
function usageClaimedMeasured(manifest, usagePath) {
  const field = usagePath.split('.').pop();
  const label = getIn(manifest, `usage.source.${field}`);
  return label === 'measured';
}

/** 结算类词表机检（M0-12 / §2.7 用量行）：命中即说明这条记录混进了计费口径。 */
export function scanSettlement(names, where = 'fields') {
  const hits = [];
  for (const n of names || []) {
    const low = String(n).toLowerCase();
    for (const w of SETTLEMENT_WORDS) if (low.includes(String(w).toLowerCase())) hits.push(`${where}:${n}~${w}`);
  }
  return hits;
}

/** 列名越出物理量白名单的项（导出面机检）。 */
export function columnsOutOfWhitelist(columns) {
  return (columns || []).filter((c) => !PHYSICAL_COLUMNS.includes(c));
}

/**
 * 按 producer + required 矩阵校验一份 AssetManifest。
 * @param {object} manifest
 * @param {{producer?:string, kind?:string}} [opts]
 *   `producer:'provider'` ＝ 申报面（只卡 provider 该交的行）；
 *   `producer:'core'`（默认）＝ 落库终稿面（全量 R）。
 * @returns {{ok:boolean, code:string, reasons:string[], checked:number}}
 */
export function validateForProducer(manifest, { producer = 'core', kind } = {}) {
  if (!isPlainObject(manifest)) return { ok: false, code: 'BAD_SPEC', reasons: ['BAD_SPEC:manifest 必须是对象'], checked: 0 };
  const providerSide = producer === 'provider';
  const k = kind || manifest.kind;
  const reasons = [];
  let checked = 0;

  for (const entry of REQUIRED_MATRIX) {
    // **不同 producer 的必填集不同**（§2.7 的"生产者 + 填充时机"两列一起看）：
    // 申报面只卡 provider 有义务、且在 submit 前就该交的行；core 自算／完成时才填的一律放过。
    if (providerSide && (!PROVIDER_SIDE.has(entry.producer) || entry.at === 'complete')) continue;
    const rKey = entry.required;
    const isR = rKey === 'R' && (!entry.kinds || entry.kinds.includes(k));
    // 字段必须存在（R 与 O 都一样 —— O ＝「可空但字段必须存在」）
    const parentPath = entry.path.includes('.') ? entry.path.slice(0, entry.path.lastIndexOf('.')) : '';
    const parent = parentPath ? getIn(manifest, parentPath) : manifest;
    const leaf = entry.path.includes('.') ? entry.path.slice(entry.path.lastIndexOf('.') + 1) : entry.path;
    if (parent === undefined) { reasons.push(`missing:${parentPath}`); continue; }
    if (parent === null) {
      // 整块显式 null：取证块在桩产物下允许（evidence:null），其余按缺失记
      if (isR && entry.block !== '取证') reasons.push(`missing:${entry.path}`);
      continue;
    }
    if (!hasOwn(parent, leaf)) { reasons.push(`missing:${entry.path}`); continue; }
    checked++;
    const v = parent[leaf];
    if (v === undefined) { reasons.push(`missing:${entry.path}`); continue; }
    if (v === null && isR && !entry.nullable) reasons.push(`NULL_FORBIDDEN:${entry.path}`);
    // R（可空数组）：数组可空，但不是数组就是 BAD_SPEC
    if (isR && entry.path === 'lineage.parentAssets' && !Array.isArray(v)) reasons.push(`not_array:${entry.path}`);
    if (isR && /(^|\.)music$/.test(entry.path) && !Array.isArray(v)) reasons.push(`not_array:${entry.path}`);
    for (const arrField of ['truth.degradation', 'truth.notes', 'truth.mismatch', 'truth.degradation']) {
      if (entry.path === arrField && v !== null && !Array.isArray(v)) reasons.push(`not_array:${entry.path}`);
    }
  }

  // —— 实测块：探针不可用可以 null，但必须留 notes 说明，不给假数 ——
  if (!providerSide && MEASURED_KINDS.includes(k) && !manifest?.truth?.stub) {
    if ((manifest?.width == null || manifest?.height == null) && !(manifest?.truth?.notes || []).length) {
      reasons.push('measured_null_without_notes');
    }
  }
  // —— 桩产物纪律：带 evidence 就是造假 ——
  if (manifest?.truth?.stub) {
    if (!String(manifest.kind || '').endsWith('-stub')) reasons.push('STUB_KIND_NOT_MARKED');
    if (!providerSide && manifest.evidence != null) reasons.push('STUB_WITH_EVIDENCE');
  }
  // —— 三块不得混用（degradation＝我们降档 / mismatch＝provider 骗我们 / notes＝依赖不可用）——
  for (const [a, b] of [['degradation', 'mismatch'], ['mismatch', 'notes'], ['degradation', 'notes']]) {
    const A = manifest?.truth?.[a], B = manifest?.truth?.[b];
    if (Array.isArray(A) && Array.isArray(B) && A.length && B.length && String(A[0]) === String(B[0])) {
      reasons.push(`truth_${a}_${b}_mixed`);
    }
  }
  // —— 枚举 ——
  const lu = manifest?.compliance?.licenseUsage;
  if (lu !== undefined && lu !== null && !LICENSE_USAGE.includes(lu) && lu !== 'unknown') {
    reasons.push(`bad_enum:compliance.licenseUsage=${lu}`);
  }
  const vis = manifest?.compliance?.visibility;
  if (vis !== undefined && vis !== null && !VISIBILITIES.includes(vis)) reasons.push(`bad_enum:compliance.visibility=${vis}`);
  const kMain = String(manifest?.kind || '').replace(/-stub$/, '');
  if (manifest?.kind != null && !MANIFEST_KINDS.includes(kMain)) reasons.push(`bad_enum:kind=${manifest.kind}`);
  // —— 用量逐字段来源标签：未观测 → null（不许拿 'reported' 冒充 measured，也不许缺标签）——
  const LEGACY_USAGE = ['gpuMs', 'vramMs', 'vramPeakMiB', 'queueWaitMs'];   // 历史上就有这四个，标签一直强制
  for (const f of USAGE_FIELDS) {
    const src = manifest?.usage?.source;
    const written = manifest?.usage != null && hasOwn(manifest.usage, f) && manifest.usage[f] != null;
    // 新字段（execSpanMs / gpuBusyMs）**没写就不逼标签**：未观测 ≠ 缺标签。
    // 老字段维持原口径，否则别人名下的夹具会被我这次的扩容误伤。
    if (!LEGACY_USAGE.includes(f) && !written) continue;
    if (src && !hasOwn(src, f)) reasons.push(`missing:usage.source.${f}`);
    else if (src && src[f] !== null && !USAGE_SOURCES.includes(src[f])) reasons.push(`bad_enum:usage.source.${f}=${src[f]}`);
    if (written && !Number.isFinite(manifest.usage[f])) reasons.push(`bad_type:usage.${f}=${JSON.stringify(manifest.usage[f])}`);
  }
  // ── 墙钟 ≠ GPU 占用（真机定案：历史 gpuMs 就是 execution_end − execution_start）────────────
  // `gpuBusyMs` 只有**真的按 busy 口径量出来**才许有值：measured 标签 + 一句方法名（用什么计数器量的）。
  // 没有这两样却填了数，几乎一定是把 execSpanMs 抄过来当占用记账 —— 那会直接把准入并发算歪。
  const busy = manifest?.usage?.gpuBusyMs;
  if (busy != null) {
    if (manifest?.usage?.source?.gpuBusyMs !== 'measured') reasons.push(`UNOBSERVED_AS_MEASURED:usage.source.gpuBusyMs=${JSON.stringify(manifest?.usage?.source?.gpuBusyMs)}`);
    if (typeof manifest?.usage?.gpuBusyMethod !== 'string' || manifest.usage.gpuBusyMethod.trim().length < 4) reasons.push('missing:usage.gpuBusyMethod');
    if (manifest?.usage?.execSpanMs != null && manifest.usage.execSpanMs === busy) reasons.push('WALL_CLOCK_AS_BUSY:usage.gpuBusyMs===execSpanMs');
  }
  // 别名与权威字段同时写、值还不一样 ⇒ 口径打架，必须有人裁定，不许账里同时存两份
  if (manifest?.usage?.gpuMs != null && manifest?.usage?.execSpanMs != null && manifest.usage.gpuMs !== manifest.usage.execSpanMs) {
    reasons.push(`CONFLICT:usage.gpuMs(${manifest.usage.gpuMs})!==usage.execSpanMs(${manifest.usage.execSpanMs})`);
  }
  // —— consent 缺字段＝未授权（fail-closed）——
  if (!manifest?.compliance || !manifest.compliance.consent) reasons.push('CONSENT_MISSING:compliance.consent');
  else if (manifest.compliance.consent.granted !== true) reasons.push('CONSENT_MISSING:compliance.consent.granted');

  // —— 占位值扫描 ——
  reasons.push(...scanPlaceholders(manifest));

  return { ok: reasons.length === 0, code: pickCode(reasons, 'BAD_SPEC'), reasons, checked };
}

/** 校验失败 → 抛带 code 的 error（落库闸门的调用形态）。 */
export function assertValidForProducer(manifest, opts) {
  const r = validateForProducer(manifest, opts);
  if (!r.ok) {
    const e = new Error(`${r.code}: 拒绝落库：${r.reasons.join(', ')}`);
    e.code = r.code;
    e.reasons = r.reasons;
    throw e;
  }
  return r;
}
