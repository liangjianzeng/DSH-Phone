// AssetRef 校验与归一化 —— §1.1 seam 契约清单里 AssetRef 的**唯一实现位**
// （design-implementation.md §2.2 `artifacts(handle, ctx): Promise<AssetRef[]>`；
//   主方案 §12.2「统一 artifacts() 返回 `AssetRef{kind,url|path,hash?}`，由 core 取回落库并实测对账」）。
// ────────────────────────────────────────────────────────────────────────────
// 纪律（与 core/spec.mjs、core/state.mjs:assertRunRecord 同源）：
//   · 任何不合法一律抛 BAD_SPEC，reasons 全量指到字段——不静默降级、不猜、不拿占位冒充
//     （§2.10 与主方案 §11；反例必须真抛，正例必须真过，闸门不是一律拒也不是一律放）。
//   · AssetRef 必须有 kind（∈ §2.1 MEDIA_KINDS 全集），url|path 至少一个（二选一或都有），
//     hash 可选；空字符串＝占位＝拒（与账本线 PLACEHOLDER_* 同口径）。
//   · artifacts() 的返回面在本仓有两种合法形态（见 assertArtifactRefs 头注）：
//     ① AssetRef 描述符（带 kind/url/path/hash 任一键）——逐字段严校验；
//     ② 内联 bits（带 bytes/bytesPath 的取回位，Q8 直取型/服务端文件取回支路的现实形态，
//        由 manifest 装配与 persist 闸门消费）——原样放行（Buffer 身份不复制），不越权代判。
//     两形态都不属＝既不是描述符也不是 bits ⇒ BAD_SPEC（不静默收编）。
'use strict';
import { err } from './errors.mjs';
import { MEDIA_KINDS } from './spec.mjs';
import { isPlainObject } from './util.mjs';

/** §2.2 AssetRef{kind, url|path, hash?} 的字段白名单（未声明键不静默接受，§2.1 口径同此）。 */
export const ASSET_REF_KEYS = Object.freeze(['kind', 'url', 'path', 'hash']);

/**
 * 校验单个 AssetRef（§2.2）。**任何**不合法都抛 BAD_SPEC，reasons 指到字段。
 *
 * @param {unknown} ref 待校验的 AssetRef
 * @param {object} [opts]
 * @param {string} [opts.where] 报错定位前缀（如 `p-x.artifacts()[0]`），缺省 `AssetRef`
 * @returns {{kind:string, url?:string, path?:string, hash?:string}} 归一化后的新对象（不改入参）
 */
export function assertAssetRef(ref, opts = {}) {
  const where = opts.where || 'AssetRef';
  const reasons = [];
  if (!isPlainObject(ref)) throw err('BAD_SPEC', `${where} 必须是对象（AssetRef{kind,url|path,hash?}）`, { reasons: [`bad_type:${where}`] });

  const out = {};

  // ── kind：必填，且 ∈ §2.1 MediaKind 全集（越枚举＝bad_enum，与 Progress/STAT_KINDS 同口径）──
  if (ref.kind === undefined || ref.kind === null || ref.kind === '') reasons.push(`missing:${where}.kind`);
  else if (typeof ref.kind !== 'string') reasons.push(`bad_type:${where}.kind`);
  else if (!MEDIA_KINDS.includes(ref.kind)) reasons.push(`bad_enum:${where}.kind=${ref.kind}（§2.1 全集＝${MEDIA_KINDS.join('/')}）`);
  else out.kind = ref.kind;

  // ── url | path：至少一个（二选一或都有）；有就必须是非空字符串 ─────────────────────
  const hasUrl = ref.url !== undefined && ref.url !== null;
  const hasPath = ref.path !== undefined && ref.path !== null;
  if (hasUrl) {
    if (typeof ref.url !== 'string' || !ref.url.length) reasons.push(`bad_type:${where}.url（必须是非空字符串；空串＝占位＝拒）`);
    else out.url = ref.url;
  }
  if (hasPath) {
    if (typeof ref.path !== 'string' || !ref.path.length) reasons.push(`bad_type:${where}.path（必须是非空字符串；空串＝占位＝拒）`);
    else out.path = ref.path;
  }
  if (!hasUrl && !hasPath) reasons.push(`missing:${where}.url|path（url 或 path 至少一个；"取不回"与"没取到"是两件事，不拿空串冒充）`);

  // ── hash：可选；有就必须是非空字符串（格式不在此猜：core 落库时实测 sha256 对账）──
  if (ref.hash !== undefined && ref.hash !== null) {
    if (typeof ref.hash !== 'string' || !ref.hash.length) reasons.push(`bad_type:${where}.hash（必须是非空字符串；未知就省略，别填占位）`);
    else out.hash = ref.hash;
  }

  // ── 白名单：未声明键 → 报错而非静默丢弃（§2.1 providerParams 那条同样适用于此处）──
  const unknown = Object.keys(ref).filter((k) => !ASSET_REF_KEYS.includes(k));
  if (unknown.length) reasons.push(`undeclared_keys:${where}.${unknown.join(',')}（白名单＝${ASSET_REF_KEYS.join('/')}，不静默丢弃）`);

  if (reasons.length) throw err('BAD_SPEC', `AssetRef 校验失败：${reasons.join(', ')}`, { reasons });
  return out;
}

/** 内联 bits 形态的标记键：Q8 直取型（bytes）/服务端文件取回（bytesPath）的取回位。 */
const INLINE_BITS_KEYS = Object.freeze(['bytes', 'bytesPath']);

/**
 * artifacts() 返回面闸门（§2.2 `Promise<AssetRef[]>`）。kernel.registerProvider 把它接在
 * 注册对象的 artifacts() 返回面上（见 core/kernel.mjs:withArtifactsGate）。
 *
 * 合法形态两种（现查仓内 providers/** 的真实返回面后定的口径，不凭空立法）：
 *   ① **AssetRef 描述符**：带 kind/url/path/hash 任一键 ⇒ 逐字段严校验（assertAssetRef）。
 *      缺 kind / 既无 url 也无 path / 类型错 / 越枚举 ⇒ BAD_SPEC 真抛。
 *   ② **内联 bits**：带 bytes/bytesPath ⇒ 本仓 provider 的现实出货形态（manifest 装配的输入），
 *      其消费契约在 tools/index.mjs（数组＋非空，"没交回产物→不产占位"）与 persist 闸门，
 *      这里只确认是对象且带取回位，**原样返回**（Buffer 身份不复制、字段不裁剪）。
 * 非数组返回、既非描述符也非 bits 的对象 ⇒ BAD_SPEC。空数组在形状上合法——
 * "没交回产物"是另一回事，由消费方（tools/index.mjs）判，不在形状闸门里越权。
 *
 * @param {unknown} list artifacts() 的返回值
 * @param {object} [opts]
 * @param {string} [opts.where] 报错定位前缀（如 `p-x.artifacts()`），缺省 `artifacts()`
 * @returns {any[]} 归一化后的数组（描述符形态是新对象；bits 形态原样）
 */
export function assertArtifactRefs(list, opts = {}) {
  const where = opts.where || 'artifacts()';
  if (!Array.isArray(list)) throw err('BAD_SPEC', `${where} 返回面必须是数组（AssetRef[]，§2.2）`, { reasons: [`bad_type:${where}`] });
  return list.map((item, i) => {
    const w = `${where}[${i}]`;
    if (!isPlainObject(item)) throw err('BAD_SPEC', `${w} 必须是对象`, { reasons: [`bad_type:${w}`] });
    const isDescriptor = ASSET_REF_KEYS.some((k) => Object.prototype.hasOwnProperty.call(item, k));
    if (isDescriptor) return assertAssetRef(item, { where: w });
    const isInlineBits = INLINE_BITS_KEYS.some((k) => Object.prototype.hasOwnProperty.call(item, k));
    if (isInlineBits) return item;
    throw err('BAD_SPEC', `${w} 既不是 AssetRef 描述符（kind/url/path/hash 任一带）也不是内联 bits（bytes/bytesPath）——两形态都不属＝静默垃圾，拒`, {
      reasons: [`missing:${w}.kind|url|path|bytes|bytesPath`],
    });
  });
}

/**
 * artifacts() 返回面闸门（含**信封形态**）—— kernel.registerProvider 把它接在注册对象的
 * artifacts() 返回面上（见 core/kernel.mjs:withArtifactsGate）。
 *
 * 合法形态三种：
 *   ① **AssetRef[] 数组**：逐 item 走 assertArtifactRefs（描述符/bits 两口径），归一化后返回。
 *   ② **信封**：普通对象且带 `artifacts` 数组 —— comfyui / video-gen provider 的现实出货面
 *      `{artifacts:[…], cacheReplay, cachedNodes, note, …}`（accept-impl/video.mjs 把信封记进契约）。
 *      内层数组逐 item 严校验（同①），信封其余键**原样带回**——消费方（tools 线）自己决定
 *      cacheReplay/cachedNodes 怎么用，闸门不越权裁剪、不改写、不静默丢。
 *   ③ 其余一律 BAD_SPEC（非数组、无 artifacts 键的对象、类型错……），不静默收编。
 *
 * @param {unknown} out artifacts() 的返回值
 * @param {object} [opts]
 * @param {string} [opts.where] 报错定位前缀（如 `p-x.artifacts()`），缺省 `artifacts()`
 * @returns {any[]} 形态①返回归一化数组；形态②返回带已校验内层数组的信封对象
 */
export function gateArtifactSurface(out, opts = {}) {
  const where = opts.where || 'artifacts()';
  if (isPlainObject(out) && Array.isArray(out.artifacts)) {
    return { ...out, artifacts: assertArtifactRefs(out.artifacts, { where: `${where}.artifacts` }) };
  }
  return assertArtifactRefs(out, { where });
}