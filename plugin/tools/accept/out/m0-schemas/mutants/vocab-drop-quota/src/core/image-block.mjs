// image-block 回灌基建（主方案 §3.6 · M3 Day 12）。
// ────────────────────────────────────────────────────────────────────────────
// 视频/音频不能直接回灌评审回环——`ImageMediaType` 只认 png/jpeg/webp/gif。视频进
// "评审回环"的**唯一通道**＝ffmpeg 抽帧成 png → 走 image 路径回灌（§3.6 原文）。
// 本模块提供 core 侧基建：抽出的帧 → `ImageAttachmentRef[]`（宿主拿它渲染 image block
// 回灌模型自评）。core 只产**已校验的引用**；渲染/回灌是宿主 GUI 的事，不在 core。
//
// 三条纪律（判据直接吃它们）：
//   · **判型读魔数，不拿扩展名当真**（与 M0-17 fixture ftyp 魔数机检同纪律）——
//     `detectImageMediaType` 读文件头字节判 png/jpeg/webp/gif，非这四类一律 `null`。
//   · **非图诚实拒，不拿占位冒充**：帧不是合法 image（或文件不存在/读不出）⇒ 进
//     `rejected[]` 如实记原因，绝不造一个假 ref 顶数（§3.10 / M2-03 同纪律）。
//   · **未观测不写 0**：ref 里没有"猜的宽高/时长"——帧的宽高是宿主渲染时实测的事，
//     core 不预填（要填也等真探针，不拍脑袋）。
'use strict';
import fs from 'node:fs';
import { err } from './errors.mjs';
import { assetIdOf, randomId, isPlainObject } from './util.mjs';

/**
 * ImageMediaType 枚举（§3.6）：image block 只认这四类。视频/音频**不在内**——
 * 它们要进评审回环必须先抽帧/转谱成图，走 image 路径。
 */
export const IMAGE_MEDIA_TYPES = Object.freeze(['png', 'jpeg', 'webp', 'gif']);

// 魔数 → mediaType（读文件头，不拿扩展名/后缀当真）。顺序无关，逐一匹配。
const MAGIC = Object.freeze([
  { type: 'png', test: (b) => b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a },
  { type: 'jpeg', test: (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { type: 'gif', test: (b) => b.length > 6 && (b.slice(0, 6).toString('ascii') === 'GIF89a' || b.slice(0, 6).toString('ascii') === 'GIF87a') },
  { type: 'webp', test: (b) => b.length >= 12 && b.slice(0, 4).toString('ascii') === 'RIFF' && b.slice(8, 12).toString('ascii') === 'WEBP' },
]);

/**
 * 读字节判 image 类型（魔数）。非 Buffer / 非四类 ⇒ `null`（不猜、不拿扩展名顶）。
 * @param {Buffer} buf
 * @returns {'png'|'jpeg'|'webp'|'gif'|null}
 */
export function detectImageMediaType(buf) {
  if (!Buffer.isBuffer(buf)) return null;
  for (const m of MAGIC) if (m.test(buf)) return m.type;
  return null;
}

/**
 * 校验一个 ImageAttachmentRef（saveImages 的产物形态）。任何不合法抛 BAD_SPEC，reasons 指到字段。
 * 形态：`{ attachmentId?, assetId, role, mediaType, path }`——`assetId`/`mediaType`/`path` 必填，
 * `mediaType` 必在 IMAGE_MEDIA_TYPES 内（非图 ref 不许存在）。
 * @param {unknown} ref
 * @param {object} [opts]
 * @returns {object} 归一化后的新对象（不改入参）
 */
export function assertImageBlockRef(ref, opts = {}) {
  const where = opts.where || 'ImageAttachmentRef';
  const reasons = [];
  if (!isPlainObject(ref)) { reasons.push(`${where}:not_object`); throw err('BAD_SPEC', `${where} 必须是对象`, { reasons }); }
  if (typeof ref.assetId !== 'string' || !ref.assetId.startsWith('sha256:')) reasons.push(`${where}.assetId 须为 sha256:<hex>`);
  if (!IMAGE_MEDIA_TYPES.includes(ref.mediaType)) reasons.push(`bad_enum:${where}.mediaType=${ref.mediaType}（只认 ${IMAGE_MEDIA_TYPES.join('/')}）`);
  if (typeof ref.path !== 'string' || !ref.path.trim().length) reasons.push(`${where}.path 须为非空字符串`);
  if (ref.role !== undefined && typeof ref.role !== 'string') reasons.push(`${where}.role 须为字符串`);
  if (ref.attachmentId !== undefined && typeof ref.attachmentId !== 'string') reasons.push(`${where}.attachmentId 须为字符串`);
  if (reasons.length) throw err('BAD_SPEC', `${where} 不合法`, { reasons });
  const out = { assetId: ref.assetId, mediaType: ref.mediaType, path: ref.path };
  if (ref.attachmentId !== undefined) out.attachmentId = ref.attachmentId;
  if (ref.role !== undefined) out.role = ref.role;
  return out;
}

/**
 * saveImages（§3.6）：把抽出的帧文件转成已校验的 `ImageAttachmentRef[]`，供宿主渲染
 * image block 回灌模型自评。**这是视频进评审回环的唯一通道**（视频本身不能直接回灌）。
 *
 * 行为：
 *   · 逐帧读文件 → 魔数判型（png/jpeg/webp/gif）→ 合法帧产 ref（assetId=内容 sha256）；
 *   · 非图 / 文件不存在 / 读不出 ⇒ 进 `rejected[]` 如实记原因，**绝不造假 ref 顶数**；
 *   · `role` 默认 `'review-frame'`（评审帧）；调用方可覆盖（如 `'keyframe'`）。
 *
 * @param {object} p
 * @param {string[]} p.frames        帧文件路径数组（extractFrames 的产物）
 * @param {string} [p.role='review-frame']  ref 的角色标记
 * @returns {{ ok:boolean, refs:object[], rejected:Array<{path:string,reason:string}>, count:number, mediaTypes:string[] }}
 *   `ok`＝无 rejected（全帧合法）；有 rejected 时 `ok=false` 但 refs 仍给出合法部分（不静默丢）。
 */
export function saveImages(p = {}) {
  const { frames, role = 'review-frame' } = p;
  if (!Array.isArray(frames)) throw err('BAD_SPEC', 'saveImages 需要 frames[]（extractFrames 的帧路径数组）', { reasons: ['missing:frames'] });
  const refs = [];
  const rejected = [];
  const mediaTypes = [];
  frames.forEach((fp, i) => {
    if (typeof fp !== 'string' || !fp.trim().length) { rejected.push({ path: String(fp), reason: 'frame path 非非空字符串' }); return; }
    let buf;
    try { buf = fs.readFileSync(fp); } catch (e) { rejected.push({ path: fp, reason: `读不出帧文件：${e && e.message ? e.message : e}` }); return; }
    const mediaType = detectImageMediaType(buf);
    if (!mediaType) { rejected.push({ path: fp, reason: `非 ImageMediaType（只认 ${IMAGE_MEDIA_TYPES.join('/')}，魔数判型；视频/音频须先抽帧/转谱成图，§3.6）` }); return; }
    const assetId = assetIdOf(buf); // 内容 sha256（同帧同 id，天然去重）
    const ref = { assetId, mediaType, path: fp, role };
    try { refs.push(assertImageBlockRef(ref, { where: `saveImages.frames[${i}]` })); } catch (e) { rejected.push({ path: fp, reason: e.message }); return; }
    mediaTypes.push(mediaType);
  });
  return { ok: rejected.length === 0, refs, rejected, count: refs.length, mediaTypes };
}

/** 供调用方给单帧补一个 attachmentId（宿主侧附件位）；core 不猜宿主附件 id，仅透传占位形态。 */
export function withAttachmentId(ref, attachmentId) {
  const out = assertImageBlockRef(ref);
  out.attachmentId = typeof attachmentId === 'string' && attachmentId.length ? attachmentId : randomId('att');
  return out;
}