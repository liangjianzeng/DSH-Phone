// FailureCode taxonomy 与 worker err.code 的唯一映射点（design-implementation.md §2.4 末段、§2.6 RunRecord.failure）
// ────────────────────────────────────────────────────────────────────────────
// 纪律：
//   · taxonomy 只有这 19 个码（与 tools/accept/lib/domains.mjs 的 FAILURE_CODES 同集合）；
//     `NVML_UNAVAILABLE` 是**观测态**不入 taxonomy，`CACHE_REPLAY` 是 `rule` 标记也不新增 failure code。
//   · worker 回来的 err.code 一律过 `fromWorkerErrCode`，**未映射的一律 BAD_SPEC**（不许悄悄冒成 TIMEOUT）。
//   · `ABORTED` 不写 failure（落 cancelled，`cancelledBy` 按发起方）—— 这里显式返回 null 而不是给个码。
'use strict';

/** §2.6 / M0-06 的 19 个 FailureCode。 */
import { FAILURE_CODES as LEDGER_FAILURE_CODES, PRE_SUBMIT_REJECT_CODES as LEDGER_PRE_SUBMIT, NON_GENERATIVE_TAXA as LEDGER_NON_GENERATIVE, CACHE_REPLAY_RULE } from '../ledgers/vocab.mjs';
import './vocabcheck.mjs';   // 加载期词表体检（缺词即起不来，见该文件注释）

/** 词表来自账本线 `vocab.mjs`（单一事实源）；这里只加 core 侧的映射与构造。 */
export const FAILURE_CODES = LEDGER_FAILURE_CODES;
export { CACHE_REPLAY_RULE };

/** 观测态（不进 taxonomy，不进指标分母）。 */
export const OBSERVATION_STATES = Object.freeze(['NVML_UNAVAILABLE']);

/** 提交前被拒的码：FPYR 分母**排除**它们（M0-13 / §17.2）。 */
export const PRE_SUBMIT_REJECT_CODES = LEDGER_PRE_SUBMIT;

/** 非生成型 kind 不进 FPYR 分母（§17.2）。 */
export const NON_GENERATIVE_KINDS = LEDGER_NON_GENERATIVE;

/** failure.stage 词表（§2.6）。worker 的 `http|download → fetch`、`dispatch → compile`。 */
export const FAILURE_STAGES = Object.freeze(['compile', 'submit', 'watch', 'fetch', 'persist']);

/**
 * 带 code 的失败。判据脚本靠 `err.code` 断言闸门行为（tools/accept/lib/harness.mjs throwsCodeAsync），
 * 所以 code 必须是 taxonomy 里的字面量，`reasons/blocked/nextAction` 是给模型看的可执行信息。
 */
export class MediaError extends Error {
  /**
   * @param {string} code  FAILURE_CODES 之一
   * @param {string} detail 人/模型可读的一句话（不得含明文凭据）
   * @param {object} [extra] reasons[] / blocked[] / nextAction / undeclared / stage / retryable …
   */
  constructor(code, detail, extra = {}) {
    if (!FAILURE_CODES.includes(code)) throw new Error(`非 taxonomy 的 FailureCode：${code}`);
    super(`${code}: ${detail}`);
    this.name = 'MediaError';
    this.code = code;
    this.detail = detail;
    if (extra.stage && !FAILURE_STAGES.includes(extra.stage)) throw new Error(`非词表的 failure.stage：${extra.stage}`);
    Object.assign(this, extra);
  }
  /** 落成 RunRecord.failure（脱敏在调用方做过，这里只保证形状齐）。 */
  toFailure() {
    return {
      code: this.code,
      stage: this.stage || 'submit',
      detailRedacted: this.detailRedacted || this.detail || '',
      retryable: this.retryable === true,
      nextAction: this.nextAction || '按返回体的 nextAction 逐项排查后重试',
    };
  }
}

/** 造一个 MediaError（写作上比 `throw new MediaError(...)` 更适合 `throw err(...)` 风格）。 */
export function err(code, detail, extra = {}) {
  return new MediaError(code, detail, extra);
}

/**
 * worker `err.code → FailureCode` 的**唯一**映射点（§2.4）。未映射一律 BAD_SPEC。
 * @param {{code?:string, stage?:string, retryAfterMs?:number, reason?:string}} frame
 * @returns {{code:string|null, stage:string, retryAfterMs?:number, reason?:string}} `code:null` ＝ ABORTED，不写 failure
 */
export function fromWorkerErrCode(frame = {}) {
  const stage = frame.stage === 'dispatch' ? 'compile' : frame.stage === 'http' || frame.stage === 'download' ? 'fetch' : 'submit';
  const map = {
    WHITELIST_DENIED: 'EGRESS_DENIED',
    TLS: 'PROXY_TLS',
    PROXY_TLS: 'PROXY_TLS',
    DNS: 'TIMEOUT',
    CONNECT_TIMEOUT: 'TIMEOUT',
    READ_TIMEOUT: 'TIMEOUT',
    RATE_LIMIT: 'RATE_LIMIT',
    ABORTED: null,
    BAD_RESPONSE: 'BAD_SPEC',
    MAX_BYTES_EXCEEDED: 'BAD_SPEC',
    HASH_MISMATCH: 'BAD_SPEC',
    AUTH_DENIED: 'AUTH',
    AUTH_TIMEOUT: 'AUTH',
  };
  const key = String(frame.code || '');
  const code = Object.prototype.hasOwnProperty.call(map, key) ? map[key] : 'BAD_SPEC';
  if (code !== null && code !== 'TIMEOUT' && code !== 'RATE_LIMIT' && frame.retryAfterMs) delete frame.retryAfterMs;
  return { code, stage, retryAfterMs: frame.retryAfterMs, reason: frame.reason, detailRedacted: frame.detailRedacted };
}

/** provider 申报的 `state:'failed'` 里的 errorCode（Studio `TrainingStartRequestStatus.error_code`）→ taxonomy。 */
export function fromProviderErrorCode(code) {
  const upper = String(code || '').toUpperCase();
  if (FAILURE_CODES.includes(upper)) return upper;
  if (/OOM|VRAM/.test(upper)) return upper.includes('DENIED') ? 'VRAM_DENIED' : 'OOM';
  if (/TIMEOUT|DEADLINE/.test(upper)) return 'TIMEOUT';
  if (/AUTH|TOKEN|401|403/.test(upper)) return 'AUTH';
  if (/429|RATE/.test(upper)) return 'RATE_LIMIT';
  if (/MODEL/.test(upper)) return 'MODEL_MISSING';
  if (/NODE/.test(upper)) return 'NODE_MISSING';
  if (/RECIPE|DRIFT/.test(upper)) return 'RECIPE_DRIFT';
  return 'BAD_SPEC';
}
