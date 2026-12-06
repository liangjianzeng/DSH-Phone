// fleet 侧的带码失败（code 必须来自词表，但不受 ledger 的 FAILURE_CODES 单一集合限制）
// ────────────────────────────────────────────────────────────────────────────
// 为什么不用 `ledgers/errors.mjs:mediaError`：那个函数只认 §11 的 FailureCode，表外 code
// 会退化成 BAD_SPEC —— 而 fleet 要抛的 `REJECT_FAKE_COMFYUI` / `SERVICE_UNSAFE_LISTEN` /
// `MANAGER_BAD_QUERY` 都在别的组里（都在 `ledgers/vocab.mjs`，只是不同枚举组）。
// 这里做的是**同样严格**的事：词表里没有的 code 一律拒绝，退化目标也是 BAD_SPEC，
// 只是"认哪些词"换成一组一组列出来 —— 绝不放开成"随便什么字符串都行"。
'use strict';
import { FAILURE_CODES, FLEET_CODES, ATTEST_VERDICTS, ATTEST_NOTES } from '../ledgers/vocab.mjs';

/** fleet 允许的 code 全集（四个枚举组的并集；词表之家仍然只有 `ledgers/vocab.mjs` 一个）。 */
export const FLEET_ALLOWED_CODES = Object.freeze([
  ...new Set([...FAILURE_CODES, ...FLEET_CODES, ...ATTEST_VERDICTS, ...ATTEST_NOTES]),
]);

/**
 * @param {string} code 必须 ∈ FLEET_ALLOWED_CODES
 * @param {string} detail
 * @param {{reasons?:string[], emitted?:boolean, nextAction?:string, [k:string]:any}} [extra]
 * @returns {Error & {code:string, reasons:string[], emitted?:boolean}}
 */
export function fleetError(code, detail, extra = {}) {
  const known = FLEET_ALLOWED_CODES.includes(code);
  const e = new Error(`${known ? code : 'BAD_SPEC'}: ${detail}`);
  e.code = known ? code : 'BAD_SPEC';
  if (!known) e.wantedCode = code;
  e.reasons = extra.reasons || [];
  Object.assign(e, extra);
  return e;
}

/** 从 reasons[] 里挑主导码（与账本同思路：更具体的先）。 */
export function pickFleetCode(reasons, fallback = 'BAD_SPEC') {
  const list = (reasons || []).map(String);
  if (list.some((r) => r.startsWith('FAKE') || r.includes('-fake') || r.includes('(FAKE)'))) return 'REJECT_FAKE_COMFYUI';
  if (list.some((r) => r.startsWith('UNSAFE_BIND') || r.startsWith('ZERO_AUTH'))) return 'SERVICE_UNSAFE_LISTEN';
  if (list.some((r) => r.startsWith('MANAGER_'))) return 'MANAGER_UNREACHABLE';
  return FLEET_ALLOWED_CODES.includes(fallback) ? fallback : 'BAD_SPEC';
}
