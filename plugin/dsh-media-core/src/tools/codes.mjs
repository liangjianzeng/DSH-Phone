// 错误码与确认动作的单一来源（对齐 §2.6 FailureCode / §2.5 四动作）
// ────────────────────────────────────────────────────────────────────────────
// 判据里的 taxonomy（`tools/accept/lib/domains.mjs` 的 19 个 FailureCode）与本文件**同一批词**；
// 新增码必须同时改 seam（M0-06）与判据表，两边不许各写一份。
'use strict';

export { FAILURE_CODES, fail } from './schema.mjs';

/** 需要确认票先行的四类动作（与 `TEST_ONLY.APPROVAL_WORDS` 同词）。 */
export const APPROVAL_ACTIONS = Object.freeze(['出网', '第三方费用', '删模型', '起服务']);
export const APPROVAL_ACTIONS_EXPORT = APPROVAL_ACTIONS;
