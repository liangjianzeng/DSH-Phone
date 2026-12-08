// 能力矩阵 + 鉴权 descriptor（§2.3 · M0-15）
// ────────────────────────────────────────────────────────────────────────────
// 能力**声明**决定编排层的选路（`watch` 用 sse/poll/none、`cancelModes` 支持哪档），
// 差异不外泄成第四种 Progress 状态。`declaredParams` 是 `providerParams` 逃生舱的
// 唯一白名单：**未声明的键一律 BAD_SPEC，不静默丢**（M0-14 判据）。
//
// 鉴权两条与真机实测相关的纪律（§2.3，2026-12-03 主方案 §23.9）：
//   · **没有、也不许加 `{type:'header', name:'Security-Level'}` 这一档** —— Manager 服务端
//     不读该头（源码 0 命中 + 差分实验状态码一致），危险度只由服务端 config.ini 决定；
//   · Studio/云侧用 `{type:'bearer', credential}`，`credential` 是 **ref 名**（长期 API key 的
//     存放引用），**不是明文**：明文不进配置、不进日志、不进 git，只经 worker 的
//     `auth_acquire` 一次性 ticket 换头。
'use strict';

/** @typedef {import('../tools/schema.mjs').MediaKind} MediaKind */

/**
 * @typedef {Object} ProviderCapability
 * @property {string} kind
 * @property {string} model
 * @property {string[]} modes
 * @property {number} maxRefs
 * @property {number} maxVariants
 * @property {string[]} [styles]
 * @property {string[]} [needs]
 * @property {{peakMiB:number,warmMs?:number,wallMs?:number}|null} [vramProfile]
 * @property {'ws'|'sse'|'poll'|'none'} [watch]
 * @property {Array<'soft'|'hard'>} [cancelModes]
 * @property {boolean} [directOnly]
 * @property {string[]} declaredParams
 */

/** 直取型（OpenAI images / A1111 / TGI 形状，§2.2 Q8）：无 externalId、无 watch、**不实现 cancel**。 */
export const DIRECT_CAPABILITY = {
  kind: 'image',
  model: 'fixture-image-1',
  modes: ['t2i'],
  maxRefs: 0,
  maxVariants: 4,
  needs: [],
  vramProfile: null, // 云侧不申报显存：不猜数
  watch: 'none',
  cancelModes: [], // 不声明 ⇒ core 只按 hard 处理并在 UI 说明（这里连 hard 都不支持 → 走超时兜底）
  directOnly: true,
  declaredParams: ['quality', 'size', 'style'],
};

/** 队列型（fal Queue 形状）：request_id + SSE 续传 + soft/hard 取消。 */
export const QUEUE_CAPABILITY = {
  kind: 'image',
  model: 'fixture-queue-1',
  modes: ['t2i', 'img2img'],
  maxRefs: 1,
  maxVariants: 2,
  needs: [],
  vramProfile: { peakMiB: 6144, warmMs: 1500, wallMs: 30000 },
  watch: 'sse',
  cancelModes: ['soft', 'hard'],
  directOnly: false,
  declaredParams: ['quality', 'size', 'steps', 'seed'],
};

/**
 * 归一化后的鉴权 descriptor（§2.3 的 `type:'header'|'query'` + `scheme?` + `name?`）。
 * core 侧下发 `authKind`，worker **只照它拼头，不许从 authRef 的名字猜**。
 * @param {{type?:string,name?:string,scheme?:string,credential?:string}} [descriptor]
 */
export function normalizeAuthKind(descriptor) {
  if (!descriptor || descriptor.type === 'none') return null;
  const type = descriptor.type || 'bearer';
  if (type === 'bearer') return { placement: 'header', name: 'Authorization', scheme: 'Bearer' };
  if (type === 'basic') return { placement: 'header', name: 'Authorization', scheme: 'Basic' };
  if (type === 'header') return { placement: 'header', name: descriptor.name || 'Authorization', scheme: descriptor.scheme };
  if (type === 'query') return { placement: 'query', name: descriptor.name || 'key', scheme: undefined };
  if (type === 'oauth') return { placement: 'header', name: 'Authorization', scheme: 'Bearer' }; // flow 由 core inject 承担
  throw Object.assign(new Error(`BAD_SPEC: 未知 AuthDescriptor.type=${type}`), { code: 'BAD_SPEC' });
}

/** 反例守卫：出现"用请求头控制危险度"的写法一律拒（§2.3 review 打回项）。 */
export function assertNoDangerHeader(descriptor) {
  const name = String(descriptor?.name || '');
  if (/security[\s_-]?level/i.test(name)) {
    throw Object.assign(new Error('BAD_SPEC: AuthDescriptor 里出现 Security-Level 头 —— 服务端不读它（§2.3），一律 review 打回'), { code: 'BAD_SPEC' });
  }
  if (typeof descriptor?.credential === 'string' && /^(sk-|key-|Bearer\s)/i.test(descriptor.credential)) {
    throw Object.assign(new Error('BAD_SPEC: credential 必须是 ref 名，不是明文（§2.3）'), { code: 'BAD_SPEC' });
  }
  return true;
}
