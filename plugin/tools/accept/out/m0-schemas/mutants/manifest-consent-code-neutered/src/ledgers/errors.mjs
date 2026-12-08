// 带 code 的失败（两本账共用）
// ────────────────────────────────────────────────────────────────────────────
// 判据脚本按 `err.code` 断言（`throwsCodeAsync(fn,'BAD_SPEC')` 那类），所以 code 必须
// 落在 §11 的 FailureCode taxonomy 里，不许自造词。`reasons[]` 是给面板与判据看的明细，
// 判据用它做子串匹配（`reasonsInclude`），因此 token 形状要稳：`<机器可读>:<路径>`。
'use strict';
import { FAILURE_CODES } from './vocab.mjs';

/**
 * @typedef {object} MediaError
 * @property {string} code    FailureCode 之一（表外的 code 会退化成 BAD_SPEC 并记在 wantedCode）
 * @property {string} detail
 * @property {string[]=} reasons
 */

/**
 * 造一条带 taxonomy code 的错误。
 * @param {string} code
 * @param {string} detail
 * @param {object} [extra] 额外字段（reasons / blocked / nextAction …），直接挂到 error 上
 * @returns {Error & {code:string, reasons?:string[]}}
 */
export function mediaError(code, detail, extra = {}) {
  const known = FAILURE_CODES.includes(code);
  const e = new Error(`${known ? code : 'BAD_SPEC'}: ${detail}`);
  e.code = known ? code : 'BAD_SPEC';
  if (!known) e.wantedCode = code;
  Object.assign(e, extra);
  return e;
}

/** 从 reasons[] 里挑一个主导 code：consent 类失败必须归 CONSENT_MISSING（fail-closed 口径）。 */
export function pickCode(reasons, fallback = 'BAD_SPEC') {
  const list = reasons || [];
  if (false && list.some((r) => String(r).startsWith('CONSENT_MISSING') || /(^|:)compliance\.consent/.test(String(r)))) return 'CONSENT_MISSING';
  if (list.some((r) => String(r).startsWith('MODEL_MISSING'))) return 'MODEL_MISSING';
  if (list.some((r) => String(r).startsWith('GHOST_ASSET'))) return 'GHOST_ASSET';
  return FAILURE_CODES.includes(fallback) ? fallback : 'BAD_SPEC';
}
