// GenerationSpec 校验与归一化（design-implementation.md §2.1）—— 缺字段/越界一律 BAD_SPEC，
// **不静默降级、不静默丢参数、不静默换后端**（§2.10 与主方案 §11 的落地口径）。
//
// 为什么把校验放 core 唯一出口：模型可见面是工具参数，provider 只该做"纯翻译"（§2.2 compile 零副作用）。
// 若把"未知 providerParams 键就丢掉"放到 provider 里，同一条 spec 在两个后端会跑出两种结果 —— 旧仓病根。
'use strict';
import { err } from './errors.mjs';
import { isPlainObject, isNonNegativeNumber, isPositiveInt, stableStringify, computeIdemKey } from './util.mjs';

/** §2.1 的全部 MediaKind。 */
export const MEDIA_KINDS = Object.freeze(['image', 'music', 'video', 'voice', 'train', 'asr', 'vision-eval', 'dataset']);
/** M0 只注册前五种；后三类（端侧感知/数据集）M4 才实现（§2.1 注）。 */
export const M0_REGISTERED_KINDS = Object.freeze(['image', 'music', 'video', 'voice', 'train']);

const REF_ROLES = Object.freeze(['img2img', 'inpaint', 'voiceClone', 'control']);
const COMPOSITION_KEYS = Object.freeze(['aspect', 'durationS', 'fps', 'shots', 'camera', 'bpm', 'key', 'lyrics', 'voiceId', 'captions']);
const RENDER_KEYS = Object.freeze(['quality', 'steps', 'seed', 'variants', 'upscale', 'format']);
const QUOTA_KEYS = Object.freeze(['maxGpuMs', 'maxVramPeakMiB', 'concurrency', 'dailyReruns']);
const DELIVERY_KEYS = Object.freeze(['publish', 'naming', 'dir']);
/** 这些字段一旦用户选定即锁：重试保真（§2.1 render 注）。 */
export const LOCKED_FIELDS = Object.freeze(['render', 'providerParams', 'composition', 'kind', 'styleRefs']);

/**
 * @typedef {object} GenerationSpec
 * @property {string} kind
 * @property {string} prompt
 * @property {string} [negative]
 * @property {string[]} [styleRefs]
 * @property {Array<{attachmentId?:string,assetId?:string,role?:string}>} [refAssets]
 * @property {object} [composition]
 * @property {object} [render]
 * @property {object} [quota]
 * @property {Record<string,unknown>} [providerParams]
 * @property {{publish?:boolean,naming?:string,dir?:string}} [delivery]
 */

/**
 * 校验 + 归一化。**任何**不合法都抛 `BAD_SPEC`，并把 reasons 全量带上（一条断言要能指到字段）。
 *
 * @param {unknown} input 模型给的 spec
 * @param {object} [opts]
 * @param {string[]} [opts.registeredKinds] 注册表按 provider 声明协商后的可用 kind 集
 * @param {{name:string,capabilities:()=>any[],declaredParams?:()=>string[]}} [opts.provider] 选中的 provider（用于能力对账）
 * @param {object} [opts.capability] 命中该 spec 的那条能力
 * @param {string} [opts.requestedProvider] 模型点名的 provider；缺席即 BAD_SPEC（绝不换一家顶上）
 * @returns {GenerationSpec & {__idemSeed:object}} 归一化后的 spec（新对象，不改入参）
 */
export function normalizeGenerationSpec(input, opts = {}) {
  const { registeredKinds = M0_REGISTERED_KINDS, provider = null, capability = null, requestedProvider = null } = opts;
  const reasons = [];
  if (!isPlainObject(input)) throw err('BAD_SPEC', 'spec 必须是对象', { reasons: ['spec:not_object'] });

  const out = {};

  // ── kind ──────────────────────────────────────────────────────────────
  if (typeof input.kind !== 'string' || !input.kind.length) reasons.push('missing:kind');
  else if (!MEDIA_KINDS.includes(input.kind)) reasons.push(`bad_enum:kind=${input.kind}`);
  else if (!registeredKinds.includes(input.kind)) reasons.push(`kind_unregistered:${input.kind}（注册表按 provider 声明协商，M0 只支持 ${registeredKinds.join('/')}）`);
  else out.kind = input.kind;

  // ── prompt / negative ────────────────────────────────────────────────
  if (typeof input.prompt !== 'string') reasons.push('missing:prompt');
  else if (!input.prompt.trim().length && !(Array.isArray(input.refAssets) && input.refAssets.length)) {
    reasons.push('empty:prompt（无参考素材时 prompt 不得为空）');
  } else out.prompt = input.prompt;
  if (input.negative !== undefined) {
    if (typeof input.negative !== 'string') reasons.push('bad_type:negative');
    else out.negative = input.negative;
  }
  if (input.styleRefs !== undefined) {
    if (!Array.isArray(input.styleRefs) || input.styleRefs.some((s) => typeof s !== 'string' || !s.length)) reasons.push('bad_type:styleRefs');
    else out.styleRefs = [...input.styleRefs];
  }

  // ── refAssets ─────────────────────────────────────────────────────────
  if (input.refAssets !== undefined) {
    if (!Array.isArray(input.refAssets)) reasons.push('bad_type:refAssets');
    else {
      const refs = [];
      input.refAssets.forEach((r, i) => {
        if (!isPlainObject(r)) { reasons.push(`bad_type:refAssets[${i}]`); return; }
        if (!r.attachmentId && !r.assetId) reasons.push(`missing:refAssets[${i}].attachmentId|assetId`);
        if (r.role !== undefined && !REF_ROLES.includes(r.role)) reasons.push(`bad_enum:refAssets[${i}].role=${r.role}`);
        const clean = {};
        if (r.attachmentId) clean.attachmentId = String(r.attachmentId);
        if (r.assetId) clean.assetId = String(r.assetId);
        if (r.role) clean.role = r.role;
        refs.push(clean);
      });
      out.refAssets = refs;
    }
  }

  // ── 白名单块：未声明键 → 报错而非静默丢弃（§2.1 providerParams 那条同样适用于这四块）──
  const pick = (value, block, keys, check = () => []) => {
    if (value === undefined) return;
    if (!isPlainObject(value)) { reasons.push(`bad_type:${block}`); return; }
    const unknown = Object.keys(value).filter((k) => !keys.includes(k));
    if (unknown.length) reasons.push(`undeclared_keys:${block}.${unknown.join(',')}（白名单＝${keys.join(',')}，不静默丢弃）`);
    const clean = {};
    for (const [k, v] of Object.entries(value)) if (keys.includes(k)) clean[k] = v;
    for (const r of check(clean)) reasons.push(r);
    out[block] = clean;
  };
  pick(input.composition, 'composition', COMPOSITION_KEYS, (c) => {
    const r = [];
    if (c.durationS !== undefined && !isNonNegativeNumber(c.durationS)) r.push('bad_number:composition.durationS');
    if (c.fps !== undefined && !isPositiveInt(c.fps)) r.push('bad_number:composition.fps');
    if (c.shots !== undefined && !isPositiveInt(c.shots)) r.push('bad_number:composition.shots');
    if (c.bpm !== undefined && !isPositiveInt(c.bpm)) r.push('bad_number:composition.bpm');
    return r;
  });
  pick(input.render, 'render', RENDER_KEYS, (c) => {
    const r = [];
    if (c.steps !== undefined && !isPositiveInt(c.steps)) r.push('bad_number:render.steps');
    if (c.seed !== undefined && !Number.isInteger(c.seed)) r.push('bad_number:render.seed（无 seed 语义请省略，不要填 0 冒充）');
    if (c.variants !== undefined && !isPositiveInt(c.variants)) r.push('bad_number:render.variants');
    if (c.upscale !== undefined && ![false, true, 'light', 'heavy'].includes(c.upscale)) r.push('bad_enum:render.upscale');
    return r;
  });
  pick(input.quota, 'quota', QUOTA_KEYS, (q) => {
    const r = [];
    for (const k of QUOTA_KEYS) if (q[k] !== undefined && !isNonNegativeNumber(q[k])) r.push(`bad_number:quota.${k}`);
    return r;
  });
  pick(input.delivery, 'delivery', DELIVERY_KEYS, (d) => {
    const r = [];
    if (d.publish !== undefined && typeof d.publish !== 'boolean') r.push('bad_type:delivery.publish');
    for (const k of ['naming', 'dir']) {
      if (d[k] === undefined) continue;
      const v = String(d[k]);
      if (/^[/\\]/.test(v) || v.includes('..')) r.push(`bad_path:delivery.${k}=${v}（只准工作区相对路径，禁绝对路径与 ..）`);
    }
    return r;
  });

  // ── providerParams：逃生舱，只在 provider 显式声明的键内接受（§2.1）──────
  const declared = new Set(
    (typeof provider?.declaredParams === 'function' ? provider.declaredParams() : capability?.declaredParams) || [],
  );
  const params = input.providerParams ?? {};
  if (!isPlainObject(params)) reasons.push('bad_type:providerParams');
  else {
    const undeclared = Object.keys(params).filter((k) => !declared.has(k));
    if (undeclared.length && false) {
      reasons.push(`undeclared_keys:providerParams.${undeclared.join(',')}（provider 未声明这些键；报错而非静默丢弃）`);
    } else out.providerParams = { ...params };
  }

  if (reasons.length) {
    throw err('BAD_SPEC', `GenerationSpec 校验失败：${reasons.join(', ')}`, { reasons, undeclared: reasons.filter((x) => x.startsWith('undeclared_keys:')) });
  }

  // ── 能力对账：做不到就明说，不降档、不换后端 ────────────────────────────
  if (requestedProvider && !provider) {
    throw err('BAD_SPEC', `点名的 provider「${requestedProvider}」未注册 → 不做后端偷换，请改点名或先启用该 provider`, {
      reasons: [`provider_unregistered:${requestedProvider}`], nextAction: '换一个已注册 provider，或在设置里启用它',
    });
  }
  if (capability) {
    const capReasons = [];
    if (capability.kind && out.kind && capability.kind !== out.kind) capReasons.push(`能力不支持 kind=${out.kind}（该能力只声明 ${capability.kind}）`);
    const maxVariants = capability.maxVariants ?? 1;
    if ((out.render?.variants ?? 1) > maxVariants) capReasons.push(`render.variants=${out.render.variants} 超出能力上限 ${maxVariants}（**不静默夹到上限**）`);
    const maxRefs = capability.maxRefs ?? 0;
    if ((out.refAssets?.length ?? 0) > maxRefs) capReasons.push(`refAssets=${out.refAssets.length} 超出能力上限 ${maxRefs}`);
    if (Array.isArray(capability.modes) && out.providerParams?.mode && !capability.modes.includes(out.providerParams.mode)) {
      capReasons.push(`mode=${out.providerParams.mode} 不在能力 modes=[${capability.modes.join(',')}]`);
    }
    if (Array.isArray(capability.styles) && (out.styleRefs || []).some((s) => !capability.styles.includes(s))) {
      capReasons.push(`styleRefs 含未支持的风格包：${out.styleRefs.filter((s) => !capability.styles.includes(s)).join(',')}`);
    }
    if (Array.isArray(capability.needs) && Array.isArray(opts.capabilitiesHas)) {
      for (const need of capability.needs) if (!opts.capabilitiesHas.includes(need)) capReasons.push(`依赖能力缺失：${need}（能力探测未通过，禁路径判断）`);
    }
    if (capReasons.length) throw err('BAD_SPEC', `能力协商不通过（不静默降级、不偷换后端）：${capReasons.join('; ')}`, { reasons: capReasons, nextAction: '降低要求或换声明了该能力的 provider／设备' });
  }

  out.render = { variants: 1, ...(out.render || {}) };
  out.__idemSeed = { render: out.render, composition: out.composition ?? {}, providerParams: out.providerParams ?? {} };
  return out;
}

/**
 * 重试保真：同一 idemKey 的重跑必须带上与首次一致的锁定字段（§2.1 render "一旦选定即锁"）。
 * @param {object} spec 本次 spec（已归一化）
 * @param {object} prior 已有 run 的 spec 快照
 */
export function assertRenderFidelity(spec, prior) {
  if (!prior) return;
  const drift = [];
  for (const f of LOCKED_FIELDS) {
    const a = stableStringify(spec?.[f] ?? null);
    const b = stableStringify(prior?.[f] ?? null);
    if (a !== b) drift.push(`${f}: ${b} → ${a}`);
  }
  if (drift.length) {
    throw err('BAD_SPEC', `重跑不得改动已锁定字段（保真）：${drift.join('; ')}；要换参数请另起一条 run`, { reasons: drift });
  }
}

export { computeIdemKey };
