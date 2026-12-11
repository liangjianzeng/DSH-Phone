// `GenerationSpec` 与四个工具入参的 schema 校验（§2.1 · M0-14）
// ────────────────────────────────────────────────────────────────────────────
// 零依赖的手写校验器（不引 zod：`dsh-media-core` 是零依赖零构建的纯 ESM；seam 包里那份
// zod schema 是 M0-06 的单一事实源，本文件的**表**与它逐行对齐，字段名一个不改）。
//
// 两条不可让的规矩：
//   · 未知字段 / 未声明的 `providerParams` 键 → `BAD_SPEC`，**不静默丢**（丢了你查不到）；
//   · 校验只报错不改写语义：归一化只做类型收窄与默认值填充，**绝不**把 `asr` 悄悄改成
//     `image`、把 `img2img` 悄悄降级成 `t2i`（无静默降级）。
'use strict';

import { createHash } from 'node:crypto';
import { FAILURE_CODES as VOCAB_FAILURE_CODES } from '../ledgers/vocab.mjs';

/** §2.1 的 MediaKind 全集（后三类 M4 才实现）。svg＝矢量重绘产物（image→SVG，Unlimited-SVG）。 */
export const MEDIA_KINDS = ['image', 'music', 'video', 'voice', 'train', 'svg', 'asr', 'vision-eval', 'dataset'];
/** 已注册 kind（注册表按 provider 声明协商）。svg 由 svg-gen（直连 llama.cpp）/ svg-comfyui（ComfyUI 节点）两路声明。 */
export const M0_REGISTERED_KINDS = ['image', 'music', 'video', 'voice', 'train', 'svg'];
/** svg kind 的模型触发词（Unlimited-SVG 训练 trigger；prompt 缺省填它，与 ComfyUI 节点默认一致）。 */
export const SVG_DEFAULT_PROMPT = 'SVG:';
export const REF_ROLES = ['img2img', 'inpaint', 'voiceClone', 'control'];
export const QUALITIES = ['draft', 'standard', 'high'];
export const FORMATS = ['png', 'jpg', 'webp', 'mp4', 'mov', 'wav', 'mp3'];
export const ASPECTS = ['1:1', '4:3', '3:4', '16:9', '9:16', '3:2', '2:3', '21:9'];
export const NAMING_PATTERNS = ['{kind}-{id}', '{kind}-{date}-{id}', 'dsh-media-{kind}-{id}'];
export const PUBLISH_TARGETS = ['workspace', 'assets'];

/**
 * §2.6/§3 的 FailureCode（`NVML_UNAVAILABLE` 是观测态，不在其列）。
 *
 * **单一事实源**（2026-12-07 修复，专家评估 P0-1）：本文件原先自备一份 20 码抄本，
 * 与词表之家 `ledgers/vocab.mjs`（23 码）漂移——缺 `PEER_CONTRACT`/`PEER_FAULT`/`WORKER_LOST`，
 * 导致 `fail('PEER_CONTRACT', …)`（tools/index.mjs:248/253 轮询超时/终态 failed 两处真实在用）
 * 被 `fail()` 塌缩成 `BAD_SPEC`，agent 无法区分"我方入参错"与"对端契约缺陷/对端故障"。
 * 现改为直接引词表之家（与 `core/errors.mjs:15` 同一模式），不再自备抄本。
 * 验收门 m0_schemas 的"工具线副本 ⊆ 词表之家"子集检查仍成立（现在是相等，落后 0 码）。
 */
export const FAILURE_CODES = VOCAB_FAILURE_CODES;

export function fail(code, detail, extra = {}) {
  const e = new Error(`${code}: ${detail}`);
  e.code = FAILURE_CODES.includes(code) ? code : 'BAD_SPEC';
  Object.assign(e, extra);
  return e;
}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isInt = (v) => Number.isInteger(v);

/**
 * 校验面白名单（单一事实源，P1-7 机检用）。这些是 normalizeSpec 实际接受的键集，
 * 与 definitions.mjs 的声明面（SPEC_SCHEMA）做"声明面 ⊆ 校验面"机检的唯一对比基准。
 * 提为导出常量只为让机检能 import（语义零变化——normalizeSpec 内联数组改为引这里）。
 */
export const SPEC_KEYS = ['kind', 'prompt', 'negative', 'styleRefs', 'refAssets', 'composition', 'render', 'quota', 'providerParams', 'delivery', 'confirmTicket', 'clientRequestId'];
export const REF_ASSET_KEYS = ['attachmentId', 'assetId', 'role'];
export const COMPOSITION_KEYS = ['aspect', 'durationS', 'fps', 'shots', 'camera', 'bpm', 'key', 'lyrics', 'voiceId', 'captions', 'promptExpansion'];
// 2026-12-09：首次提示词扩写审计位（系统提示词纪律要求记 spec.composition.promptExpansion；
// 旧 COMPOSITION_KEYS 缺它 ⇒ 带审计位的首条生成必吃 BAD_SPEC，纪律与校验面脱节）。
export const PROMPT_EXPANSION_KEYS = ['original', 'guide', 'style'];
export const PROMPT_EXPANSION_STYLES = Object.freeze(['tags', 'prose', 'structured', 'prose-plain', 'none']);
export const RENDER_KEYS = ['quality', 'steps', 'seed', 'variants', 'upscale', 'format'];
export const QUOTA_KEYS = ['maxGpuMs', 'maxVramPeakMiB', 'concurrency', 'dailyReruns'];
export const DELIVERY_KEYS = ['publish', 'naming', 'dir', 'target'];

/** 未知键守卫：`allow` 之外的键一律 BAD_SPEC（列出键名，方便模型自己改）。 */
function unknownKeys(obj, allow, where) {
  const bad = Object.keys(obj || {}).filter((k) => !allow.includes(k));
  if (bad.length) throw fail('BAD_SPEC', `${where} 含未知字段 ${bad.join(', ')}（允许：${allow.join(', ')}）→ 不静默丢弃`, { fields: bad });
  return obj;
}

function str(v, where, { max = 32 * 1024, min = 0, optional = false, enum: allowed } = {}) {
  if (v === undefined || v === null) {
    if (optional) return undefined;
    throw fail('BAD_SPEC', `${where} 必填`);
  }
  if (typeof v !== 'string') throw fail('BAD_SPEC', `${where} 必须是字符串，收到 ${typeof v}`);
  if (v.length < min) throw fail('BAD_SPEC', `${where} 太短（< ${min}）`);
  if (v.length > max) throw fail('BAD_SPEC', `${where} 超过 ${max} 字节上限（收到 ${v.length}）`);
  if (allowed && !allowed.includes(v)) throw fail('BAD_SPEC', `${where}="${v}" 不在枚举 ${allowed.join('|')} 里`);
  return v;
}

function num(v, where, { min, max, optional = false, int = false } = {}) {
  if (v === undefined || v === null) {
    if (optional) return undefined;
    throw fail('BAD_SPEC', `${where} 必填`);
  }
  if (typeof v !== 'number' || !Number.isFinite(v)) throw fail('BAD_SPEC', `${where} 必须是有限数，收到 ${JSON.stringify(v)}`);
  if (int && !isInt(v)) throw fail('BAD_SPEC', `${where} 必须是整数`);
  if (min != null && v < min) throw fail('BAD_SPEC', `${where}=${v} 低于下限 ${min}`);
  if (max != null && v > max) throw fail('BAD_SPEC', `${where}=${v} 超过上限 ${max}`);
  return v;
}

function bool(v, where, { optional = false } = {}) {
  if (v === undefined || v === null) {
    if (optional) return undefined;
    throw fail('BAD_SPEC', `${where} 必填`);
  }
  if (typeof v !== 'boolean') throw fail('BAD_SPEC', `${where} 必须是布尔，收到 ${typeof v}`);
  return v;
}

/**
 * 归一化 + 校验 `GenerationSpec`（§2.1）。返回**新对象**，不改调用方的入参。
 * @param {any} raw
 * @param {{registeredKinds?:string[], declaredParams?:string[], kind?:string}} [opts]
 * @returns {import('./types.mjs').GenerationSpec}
 */
export function normalizeSpec(raw, opts = {}) {
  if (!isObj(raw)) throw fail('BAD_SPEC', `spec 必须是对象，收到 ${typeof raw}`);
  const registered = opts.registeredKinds || M0_REGISTERED_KINDS;
  unknownKeys(raw, SPEC_KEYS, 'spec');

  const kind = str(raw.kind, 'spec.kind', { enum: MEDIA_KINDS });
  if (!registered.includes(kind)) {
    throw fail('BAD_SPEC', `kind=${kind} 在 M0 未注册（已注册：${registered.join(', ')}）→ 拒绝执行，**不换个 kind 顶上**`);
  }
  const out = { kind };
  // svg（矢量重绘）：prompt 可选——模型触发词是 "SVG:"，缺省/空白填触发词（与 ComfyUI 节点默认一致）；
  // 给了就原样透传（promptStyle=none，不改写不扩写）。其余 kind 仍必填非空。
  if (kind === 'svg') {
    const p = raw.prompt === undefined || raw.prompt === null ? '' : str(raw.prompt, 'spec.prompt', { min: 0 });
    out.prompt = String(p).trim() ? p : SVG_DEFAULT_PROMPT;
  } else {
    out.prompt = str(raw.prompt, 'spec.prompt', { min: 1 });
  }
  if (raw.negative !== undefined && raw.negative !== null) out.negative = str(raw.negative, 'spec.negative', { max: 8 * 1024 });
  if (raw.styleRefs !== undefined) {
    if (!Array.isArray(raw.styleRefs) || raw.styleRefs.some((s) => typeof s !== 'string')) throw fail('BAD_SPEC', 'spec.styleRefs 必须是字符串数组');
    out.styleRefs = raw.styleRefs.slice(0, 16);
  }
  if (raw.refAssets !== undefined) {
    if (!Array.isArray(raw.refAssets)) throw fail('BAD_SPEC', 'spec.refAssets 必须是数组');
    if (raw.refAssets.length > 16) throw fail('BAD_SPEC', `spec.refAssets 最多 16 个（收到 ${raw.refAssets.length}）`);
    out.refAssets = raw.refAssets.map((r, i) => {
      if (!isObj(r)) throw fail('BAD_SPEC', `spec.refAssets[${i}] 必须是对象`);
      unknownKeys(r, REF_ASSET_KEYS, `spec.refAssets[${i}]`);
      if (!r.attachmentId && !r.assetId) throw fail('BAD_SPEC', `spec.refAssets[${i}] 需要 attachmentId 或 assetId`);
      const item = {};
      if (r.attachmentId !== undefined) item.attachmentId = str(r.attachmentId, `spec.refAssets[${i}].attachmentId`, { max: 256 });
      if (r.assetId !== undefined) item.assetId = str(r.assetId, `spec.refAssets[${i}].assetId`, { max: 256 });
      if (r.role !== undefined) item.role = str(r.role, `spec.refAssets[${i}].role`, { enum: REF_ROLES });
      return item;
    });
  }
  if (raw.composition !== undefined) {
    if (!isObj(raw.composition)) throw fail('BAD_SPEC', 'spec.composition 必须是对象');
    unknownKeys(raw.composition, COMPOSITION_KEYS, 'spec.composition');
    const c = {};
    if (raw.composition.aspect !== undefined) c.aspect = str(raw.composition.aspect, 'spec.composition.aspect', { enum: ASPECTS });
    if (raw.composition.durationS !== undefined) c.durationS = num(raw.composition.durationS, 'spec.composition.durationS', { min: 0, max: 600, int: false }); // 秒（可小数）
    if (raw.composition.fps !== undefined) c.fps = num(raw.composition.fps, 'spec.composition.fps', { min: 1, max: 60, int: true });
    if (raw.composition.shots !== undefined) c.shots = num(raw.composition.shots, 'spec.composition.shots', { min: 1, max: 64, int: true });
    if (raw.composition.camera !== undefined) c.camera = str(raw.composition.camera, 'spec.composition.camera', { max: 128 });
    if (raw.composition.bpm !== undefined) c.bpm = num(raw.composition.bpm, 'spec.composition.bpm', { min: 20, max: 300 });
    if (raw.composition.key !== undefined) c.key = str(raw.composition.key, 'spec.composition.key', { max: 16 });
    if (raw.composition.lyrics !== undefined) c.lyrics = str(raw.composition.lyrics, 'spec.composition.lyrics', { max: 32 * 1024 });
    if (raw.composition.voiceId !== undefined) c.voiceId = str(raw.composition.voiceId, 'spec.composition.voiceId', { max: 256 });
    if (raw.composition.captions !== undefined) c.captions = bool(raw.composition.captions, 'spec.composition.captions');
    // 2026-12-09：扩写审计位归一（只记事实：用户原文 / 所用档案 / 风格 token）。
    // 三字段全可选（档案缺席 ⇒ guide 可省，不编通用扩写冒充模型定制）；形状不合响亮拒。
    if (raw.composition.promptExpansion !== undefined) {
      const pe = raw.composition.promptExpansion;
      if (!isObj(pe)) throw fail('BAD_SPEC', 'spec.composition.promptExpansion 必须是对象 {original, guide, style}');
      unknownKeys(pe, PROMPT_EXPANSION_KEYS, 'spec.composition.promptExpansion');
      const p = {};
      if (pe.original !== undefined) p.original = str(pe.original, 'spec.composition.promptExpansion.original', { max: 8 * 1024 });
      if (pe.guide !== undefined) p.guide = str(pe.guide, 'spec.composition.promptExpansion.guide', { max: 4 * 1024 });
      if (pe.style !== undefined) p.style = str(pe.style, 'spec.composition.promptExpansion.style', { max: 32, enum: [...PROMPT_EXPANSION_STYLES] });
      c.promptExpansion = p;
    }
    out.composition = c;
  }
  if (raw.render !== undefined) {
    if (!isObj(raw.render)) throw fail('BAD_SPEC', 'spec.render 必须是对象');
    unknownKeys(raw.render, RENDER_KEYS, 'spec.render');
    const r = {};
    if (raw.render.quality !== undefined) r.quality = str(raw.render.quality, 'spec.render.quality', { enum: QUALITIES });
    if (raw.render.steps !== undefined) r.steps = num(raw.render.steps, 'spec.render.steps', { min: 1, max: 200, int: true });
    if (raw.render.seed !== undefined) r.seed = num(raw.render.seed, 'spec.render.seed', { min: 0, max: 2 ** 53 - 1, int: true });
    if (raw.render.variants !== undefined) r.variants = num(raw.render.variants, 'spec.render.variants', { min: 1, max: 8, int: true });
    if (raw.render.upscale !== undefined) r.upscale = bool(raw.render.upscale, 'spec.render.upscale');
    if (raw.render.format !== undefined) r.format = str(raw.render.format, 'spec.render.format', { enum: FORMATS });
    out.render = r; // 一旦选定即锁：重试保真靠它，不许在后续环节被改写
  }
  if (raw.quota !== undefined) {
    if (!isObj(raw.quota)) throw fail('BAD_SPEC', 'spec.quota 必须是对象');
    unknownKeys(raw.quota, QUOTA_KEYS, 'spec.quota');
    const q = {};
    if (raw.quota.maxGpuMs !== undefined) q.maxGpuMs = num(raw.quota.maxGpuMs, 'spec.quota.maxGpuMs', { min: 1, int: true });
    if (raw.quota.maxVramPeakMiB !== undefined) q.maxVramPeakMiB = num(raw.quota.maxVramPeakMiB, 'spec.quota.maxVramPeakMiB', { min: 1, int: true });
    if (raw.quota.concurrency !== undefined) q.concurrency = num(raw.quota.concurrency, 'spec.quota.concurrency', { min: 1, max: 8, int: true });
    if (raw.quota.dailyReruns !== undefined) q.dailyReruns = num(raw.quota.dailyReruns, 'spec.quota.dailyReruns', { min: 0, max: 1000, int: true });
    out.quota = q;
  }
  if (raw.providerParams !== undefined) {
    if (!isObj(raw.providerParams)) throw fail('BAD_SPEC', 'spec.providerParams 必须是对象');
    const declared = opts.declaredParams;
    if (Array.isArray(declared)) {
      const undeclared = Object.keys(raw.providerParams).filter((k) => !declared.includes(k));
      if (undeclared.length) {
        throw fail('BAD_SPEC', `providerParams 含 provider 未声明的键：${undeclared.join(', ')}（逃生舱只在显式声明的键内接受 → 报错而不是静默丢弃）`, { undeclared });
      }
    }
    out.providerParams = { ...raw.providerParams };
  }
  if (raw.delivery !== undefined) {
    if (!isObj(raw.delivery)) throw fail('BAD_SPEC', 'spec.delivery 必须是对象');
    unknownKeys(raw.delivery, DELIVERY_KEYS, 'spec.delivery');
    const d = {};
    if (raw.delivery.publish !== undefined) d.publish = bool(raw.delivery.publish, 'spec.delivery.publish');
    if (raw.delivery.naming !== undefined) d.naming = str(raw.delivery.naming, 'spec.delivery.naming', { enum: NAMING_PATTERNS });
    if (raw.delivery.dir !== undefined) {
      d.dir = str(raw.delivery.dir, 'spec.delivery.dir', { max: 256 });
      if (d.dir.startsWith('/') || d.dir.includes('..')) throw fail('BAD_SPEC', `spec.delivery.dir="${d.dir}" 必须是工作区内相对路径（禁绝对路径与 ..）`);
    }
    if (raw.delivery.target !== undefined) d.target = str(raw.delivery.target, 'spec.delivery.target', { enum: PUBLISH_TARGETS });
    out.delivery = d;
  }
  if (raw.confirmTicket !== undefined) out.confirmTicket = str(raw.confirmTicket, 'spec.confirmTicket', { max: 128 });
  if (raw.clientRequestId !== undefined) out.clientRequestId = str(raw.clientRequestId, 'spec.clientRequestId', { max: 128 });
  return out;
}

/** 幂等键：同一会话内同参重试不得再花一次配额（§2.5）。 */
export function idemKeyOf(spec, ctx = {}) {
  const basis = JSON.stringify({
    kind: spec.kind, prompt: spec.prompt, negative: spec.negative ?? null,
    refAssets: spec.refAssets ?? null, render: spec.render ?? null, composition: spec.composition ?? null,
    providerParams: spec.providerParams ?? null, variants: spec.render?.variants ?? 1,
    sessionId: ctx.sessionId ?? null, clientRequestId: spec.clientRequestId ?? null,
  });
  return `idem-${createHash('sha256').update(basis).digest('hex').slice(0, 24)}`;
}
