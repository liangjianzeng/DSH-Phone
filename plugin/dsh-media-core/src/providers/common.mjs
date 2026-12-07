// provider 共用小件（§2.2 · M0-15）
// ────────────────────────────────────────────────────────────────────────────
// 三条 provider 纪律在这里兜：
//   · **零 fetch / 零 node:http / 零 fs 写**：出网一律走 core 注入的 `ctx.http`（§1.2 单向依赖）；
//     拿不到 `ctx.http` 就是装配错误 → `EGRESS_DENIED`，绝不"自己 fetch 一下"。
//   · `compile` 是**纯翻译**：不发请求、不落盘、不读时钟之外的外部状态。
//   · 未声明的 `providerParams` 键 → `BAD_SPEC`，不静默丢（provider 侧与 core 侧各判一次，
//     谁先判到都算拒，两侧不许互相指望）。
import { FAILURE_CODES } from '../ledgers/vocab.mjs';
'use strict';

/** 与 §2.6 FailureCode 对齐的带码错误。 */
export function perr(code, detail, extra = {}) {
  const e = new Error(`${code}: ${detail}`);
  e.code = code;
  Object.assign(e, extra);
  return e;
}

/** 只有 worker 通道能给字节；缺它就是装配错误，不许自行出网。 */
export function requireHttp(ctx, what) {
  if (!ctx || typeof ctx.http !== 'function') {
    throw perr('EGRESS_DENIED', `ProviderCtx.http 缺失：${what} 不得自持 fetch/http 出网（§1.2）`);
  }
  return ctx.http;
}

/** `providerParams` 白名单校验（§2.1 逃生舱）。 */
export function assertDeclaredParams(spec, declaredParams, providerName) {
  const given = Object.keys(spec?.providerParams || {});
  const allowed = new Set(declaredParams || []);
  const undeclared = given.filter((k) => !allowed.has(k));
  if (undeclared.length) {
    throw perr('BAD_SPEC', `${providerName}：providerParams 含未声明的键 ${undeclared.join(', ')}（白名单 ${[...allowed].join(', ') || '∅'}）→ 报错而非静默丢弃`, { undeclared });
  }
  return given;
}

/**
 * 选定模型消费（2026-12-07，voice/music 共用）：创作面板的模型下拉经
 * `providerParams.model` 进来；**sha 对账在工具线**——generate 在 compile 前把选定
 * 模型的 media_models 登记解析好，注入 `ctx.modelSelection = {model, modelSha}`
 * （provider 拿不到表，不许自己猜 sha；compile 与 artifacts 吃的是同一个 ctx）。
 * 在场且与登记模型不同 ⇒ 用选定的（body.model 与 lineage.modelSha 同进同出，
 * 绝不拿登记模型的旧 sha 冒充新模型）；缺席 ⇒ 沿用登记值。
 */
export function pickModel(ctx, registeredModel, registeredSha) {
  const sel = ctx?.modelSelection;
  if (sel && typeof sel.model === 'string' && sel.model.trim() && sel.model !== registeredModel) {
    if (typeof sel.modelSha !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(sel.modelSha)) {
      throw perr('PEER_CONTRACT', `ctx.modelSelection 缺合法 modelSha（${JSON.stringify(sel)}）⇒ 对不了账，拒`);
    }
    return { model: sel.model.trim(), modelSha: sel.modelSha, modelShaSource: 'media_models' };
  }
  return { model: registeredModel, modelSha: registeredSha, modelShaSource: registeredSha ? 'opts' : 'unobserved' };
}

/**
 * provider 自报的血缘位。**只交出自报值**，实测（sha256/bytes/dims/duration）由 core
 * 用 node:crypto + 探针复算并对账（§2.2 硬校验 2）——这里填的数不参与判定，只用来发现漂移。
 * `modelSha` 缺省值指向 `media_models` 里那条夹具指纹：真部署由 `models.list()` /
 * 注册表注入，**不许拿缓存冒充**（§3.9 纪律 4）。
 */
export function lineageBits({ provider, service, model, modelSha, recipe, recipeSha16, seed, params, extra = {} }) {
  return {
    provider,
    service,
    recipe,
    recipeSha16,
    comfyCommit: 'n/a', // 云侧无 ComfyUI commit；不是"没查"，是"不适用"
    customNodeVersions: null,
    graphHash: 'n/a',
    promptHash: 'n/a',
    model,
    modelSha,
    seed: seed ?? null,
    params: { ...(params || {}) },
    ...extra,
  };
}

/**
 * "对端自身出错 / 对端不合契约"这个事实的 `failure.code` 只能从词表之家取（lead 2026-12-04 裁：
 * `PEER_FAULT` 已进 `ledgers/vocab.mjs:FAILURE_CODES`）。**不许借 `BAD_RESPONSE` 顶** —— 那个 token 归
 * IPC 面（worker 帧格式坏 / 响应不合帧形状），同一个词两处不同义已被裁死；取不到就响亮 VOCAB_UNKNOWN，
 * 让红因指向"词没发下来"而不是我们的逻辑。
 */
export const PEER_FAULT_CODE = 'PEER_FAULT';
/**
 * "对端回了 200，但应答里缺我们记账必需的字段"（缺 request_id / 缺 b64 / 缺产物指针…）与
 * "对端自己 5xx" 是**两件事**：前者是我们能证明的契约缺陷，后者是对端运行期故障 —— 混成一个词，
 * 事后就没法回答"这波失败是它对不上协议，还是它本来就崩了"（Lane A 2026-12-04 同口径）。
 * 词 `PEER_CONTRACT` 由账本线发（尚未入表）：**取不到就响亮 VOCAB_UNKNOWN**，
 * 既不写死字符串（词可能改名），也不退回 `BAD_RESPONSE`（那是 IPC 面帧格式坏的词）。
 */
export const PEER_CONTRACT_CODE = 'PEER_CONTRACT';
export function peerContractCode() {
  if (!Array.isArray(FAILURE_CODES) || !FAILURE_CODES.includes(PEER_CONTRACT_CODE)) {
    throw perr('DEPENDENCY_MISSING', `词表之家尚无 FailureCode '${PEER_CONTRACT_CODE}'：200 但应答缺字段是对端契约缺陷，不借 PEER_FAULT（那是运行期故障）也不借 BAD_RESPONSE（那是 IPC 帧形状）讲这个故事`, {
      reasons: [`VOCAB_UNKNOWN:${PEER_CONTRACT_CODE}`],
      nextAction: '等账本线在 ledgers/vocab.mjs:FAILURE_CODES 增补 PEER_CONTRACT；provider 侧不许自备兜底词、也不许退回相邻词',
    });
  }
  return PEER_CONTRACT_CODE;
}

export function peerFaultCode() {
  if (!Array.isArray(FAILURE_CODES) || !FAILURE_CODES.includes(PEER_FAULT_CODE)) {
    throw perr('DEPENDENCY_MISSING', `词表之家尚无 FailureCode '${PEER_FAULT_CODE}'：不借 BAD_RESPONSE 讲"对端自身出错"这个故事`, {
      reasons: [`VOCAB_UNKNOWN:${PEER_FAULT_CODE}`],
      nextAction: '等账本线在 ledgers/vocab.mjs:FAILURE_CODES 增补（lead 已批准），provider 侧不许写死兜底词表',
    });
  }
  return PEER_FAULT_CODE;
}

/** 4xx/429/401 的细分：provider 负责把 HTTP 状态翻译成 taxonomy（§2.4 映射表的约定）。 */
export function mapSubmitStatus(r, what = 'submit') {
  if (!r || typeof r.status !== 'number') throw perr('BAD_RESPONSE', `${what}：worker 没回状态码`);
  if (r.status === 401 || r.status === 403) throw perr('AUTH', `${what}：鉴权头未送达或被拒（${r.status}）`);
  if (r.status === 429) {
    const retryAfterMs = Number(r.headers?.['retry-after'] || 1) * 1000;
    throw perr('RATE_LIMIT', `${what}：429 限流`, { retryAfterMs });
  }
  if (r.status >= 500) throw perr(peerFaultCode(), `${what}：对端 ${r.status}（对端自身出错，不是我方入参问题）`, { retryable: true });
  if (r.status >= 400) throw perr('BAD_SPEC', `${what}：对端 ${r.status}（请求不被接受）`);
  return r;
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
