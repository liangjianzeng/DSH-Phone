// RunRecord 状态机（§2.6）+ Studio `pending` 握手的建模（§2.2 第 1 条）
// ────────────────────────────────────────────────────────────────────────────
// 两条硬纪律（都是实测结论，不是风格偏好）：
//   ① **非法转移即 BAD_SPEC**：状态机是唯一写入口，`update` 前必过 `assertTransition`。
//      `media_runs` 按 runId 覆写会吞中间态，所以"随便写一个 state"直接毁掉 boot reconcile 的依据。
//   ② **`pending` 握手态归 provider 内部消化，不外泄成第 4 种 Progress 状态**：Studio 的
//      `POST /api/train/start` 产出 `start_request_id`，`pending` 期间 run 必须仍报 `queued`
//      （否则 §17.2 取消率的分母被虚增）；超时**先发 `.../cancel` 撤回握手**再落 TIMEOUT，
//      不许留一个"可能随后被 accept"的孤儿。
'use strict';
import { err, fromProviderErrorCode } from './errors.mjs';

import { RUN_STATES as LEDGER_RUN_STATES, TERMINAL_STATES as LEDGER_TERMINAL_STATES, STATE_TRANSITIONS as LEDGER_TRANSITIONS, CANCEL_MODES as LEDGER_CANCEL_MODES, CANCELLED_BY as LEDGER_CANCELLED_BY, EXTERNAL_ID_KINDS as LEDGER_EXTERNAL_ID_KINDS } from '../ledgers/vocab.mjs';
import './vocabcheck.mjs';   // 加载期词表体检（缺词即起不来，见该文件注释）

/** 状态集合与基底转移表 ＝ 账本线 `vocab.mjs`（单一事实源，两本账靠它互相对账）。 */
export const RUN_STATES = LEDGER_RUN_STATES;
export const TERMINAL_STATES = LEDGER_TERMINAL_STATES;
export const CANCELLABLE_STATES = Object.freeze(['queued', 'submitted', 'running']);
/** Progress 词表（§2.2）：provider 只能回这五种，**没有 pending**。 */
export const PROGRESS_STATES = Object.freeze(['queued', 'running', 'succeeded', 'failed', 'cancelled']);

/**
 * 合法转移表 ＝ **账本线 `vocab.mjs:STATE_TRANSITIONS`，原样使用，core 不打补丁**
 * （2026-12-03 lead 裁决：状态机归账本，词表只有一个家。设计要求的那三条增量
 * `failed→queued` / `submitted→submitted` / `cancelling→succeeded` 已带 `source` 注释收进基底）。
 *
 * 下面那组**常驻不变式**是同一裁决的另一半：基底表如果被谁"顺手全放开"，本模块在
 * **import 期**就抛 `DEPENDENCY_MISSING`，而不是等判据跑红（判据跑红时已经写脏了库）。
 */
export const TRANSITIONS = LEDGER_TRANSITIONS;

/** 设计要求必须放行的三条（表里缺一条＝装配错，见 vocab.mjs 的 source 注释）。 */
export const REQUIRED_TRANSITIONS = Object.freeze([
  ['failed', 'queued'],           // §2.10「失败回队重跑会再消耗一次配额」
  ['submitted', 'submitted'],     // §3.2-5 幂等重放：idemKey 命中，后端提交次数不增加
  ['cancelling', 'succeeded'],    // §2.2 soft cancel 保留已完成部分（等 save 跑完才算取消完成）
]);
/**
 * 终态里唯一可被"重跑"重开的状态（§2.10 失败回队重跑），且**只准**回 `queued`：
 * `succeeded` / `cancelled` 是死端，任何改写都判错；`failed` 只允许重跑链这一条出路。
 */
export const REOPENABLE_TERMINAL = Object.freeze({ failed: ['queued'] });
/** 永久必须被拒的非法迁移（"收三条"不等于"放开终态"；前两条是 lead 点名的机判红线）。 */
export const FORBIDDEN_TRANSITIONS = Object.freeze([
  ['succeeded', 'queued'], ['succeeded', 'running'], ['succeeded', 'failed'], ['succeeded', 'cancelling'],
  ['cancelled', 'running'], ['cancelled', 'submitted'], ['cancelled', 'failed'], ['cancelled', 'queued'],
  ['failed', 'succeeded'], ['failed', 'running'], ['failed', 'cancelled'],
  ['queued', 'succeeded'],                      // 跳步 succeeded（本表存在的理由）
  ['running', 'submitted'], ['running', 'queued'],
]);

/**
 * 表自检：基底表被篡改（漏收设计要求的那三条、或终态被放开）时立刻抛。
 * @param {Record<string, string[]>} [table]
 * @throws {MediaError<DEPENDENCY_MISSING>}
 */
export function assertTransitionTableInvariants(table = TRANSITIONS) {
  const bad = [];
  for (const [from, to] of REQUIRED_TRANSITIONS) {
    if (!(table?.[from] || []).includes(to)) bad.push(`缺设计要求迁移 ${from}→${to}`);
  }
  for (const [from, to] of FORBIDDEN_TRANSITIONS) {
    if ((table?.[from] || []).includes(to)) bad.push(`放开了非法迁移 ${from}→${to}`);
  }
  for (const s of TERMINAL_STATES) {
    const allow = REOPENABLE_TERMINAL[s] || [];
    const extra = (table?.[s] || []).filter((t) => !allow.includes(t));
    if (extra.length) bad.push(`终态 ${s} 被放开 → ${extra.join('/')}`);
  }
  for (const [from, targets] of Object.entries(table || {})) {
    if (!RUN_STATES.includes(from)) bad.push(`未知状态作为起点：${from}`);
    for (const t of targets || []) if (!RUN_STATES.includes(t)) bad.push(`未知状态作为目标：${from}→${t}`);
  }
  if (bad.length) {
    throw err('DEPENDENCY_MISSING', `STATE_TRANSITIONS 不变式被破坏（词表唯一事实源在 src/ledgers/vocab.mjs）：${bad.join('；')}`, {
      reasons: bad.map((b) => `transition_invariant:${b}`), nextAction: '改 vocab.mjs 的基底表，别在 core 侧并表',
    });
  }
  return true;
}
assertTransitionTableInvariants();

export function isTerminal(state) {
  return TERMINAL_STATES.includes(state);
}
export function canTransition(from, to) {
  if (from === to) return true;
  const allowed = TRANSITIONS[from];
  if (!allowed) return false;
  return allowed.includes(to);
}
/** @throws {MediaError<BAD_SPEC>} 非法转移 */
export function assertTransition(from, to, ctx = {}) {
  if (!RUN_STATES.includes(to)) throw err('BAD_SPEC', `未知 run state：${to}`, { reasons: [`bad_enum:state=${to}`] });
  if (from && !RUN_STATES.includes(from)) throw err('BAD_SPEC', `未知 run state（当前）：${from}`, { reasons: [`bad_enum:state=${from}`] });
  if (from === to || !from) return;
  if (!canTransition(from, to)) {
    throw err('BAD_SPEC', `非法状态转移 ${from} → ${to}（run=${ctx.runId || '?'}；允许：${(TRANSITIONS[from] || []).join('/') || '终态不可改写'}）`, {
      reasons: [`illegal_transition:${from}->${to}`], nextAction: '先看 media_runs.recovery 与最近一条 media_stats.settle，再决定是重放还是新起 run',
    });
  }
}

/** `externalIdKind` 词表（§2.6），握手期用 request_id 占位。 */
export const EXTERNAL_ID_KINDS = LEDGER_EXTERNAL_ID_KINDS;

/**
 * 开始一次握手（Studio `POST /api/train/start` 已拿到 start_request_id）。
 * 返回可直接并进 RunRecord 的补丁：`externalId` 用 `start_request_id` 占位，两个 id 都存进
 * `recovery.handshake`，重启后能续握手。
 * @param {{startRequestId:string, deadlineMs?:number, now:number}} p
 */
export function beginHandshake({ startRequestId, deadlineMs = 60_000, now }) {
  if (typeof startRequestId !== 'string' || !startRequestId) {
    throw err('BAD_SPEC', '握手缺 start_request_id（取值路径未验证 ⇒ 映射层给出，不进契约测试）', { reasons: ['missing:start_request_id'] });
  }
  return {
    state: 'queued',                 // 明令：pending 期不得报 running
    externalId: startRequestId,
    externalIdKind: 'request_id',
    recovery: { handshake: { state: 'pending', startRequestId, startedAt: now, deadlineMs }, restartCount: 0 },
  };
}

/**
 * 消化一次握手观测（`GET /api/train/start-requests/{id}` 的 `state ∈ pending|accepted|rejected`）。
 *
 * @param {object} run 当前 RunRecord
 * @param {{state:'pending'|'accepted'|'rejected', jobId?:string, error?:string, errorCode?:string}} status
 * @param {{now:number, externalIdKind?:string}} p
 * @returns {{patch:object, withdraw:boolean, terminal:boolean}} `withdraw:true` ⇒ 调用方**必须**先发
 *          `POST .../cancel` 撤回握手（不是"取消训练"），再落 TIMEOUT。
 */
export function applyHandshake(run, status, { now, externalIdKind = 'prompt_id' } = {}) {
  const hs = run?.recovery?.handshake || {};
  const state = status?.state;
  if (!['pending', 'accepted', 'rejected'].includes(state)) {
    throw err('BAD_SPEC', `未知握手态：${state}（只准 pending|accepted|rejected）`, { reasons: [`bad_enum:handshake=${state}`] });
  }
  const deadline = (hs.startedAt ?? now) + (hs.deadlineMs ?? 60_000);
  if (state === 'pending' && now > deadline) {
    // 超时收口：先撤回握手，再落 TIMEOUT（ctx.signal + deadline 由调用方兜底）
    return {
      withdraw: true,
      terminal: true,
      patch: {
        state: 'failed',
        failure: { code: 'TIMEOUT', stage: 'submit', detailRedacted: `握手超时（${now - (hs.startedAt ?? now)} ms 未 accepted），已发 .../cancel 撤回`, retryable: true, nextAction: '确认 Studio 侧 start-requests 是否积压；必要时重提' },
        recovery: { ...run?.recovery, handshake: { ...hs, state: 'withdrawn', withdrawnAt: now } },
      },
    };
  }
  if (state === 'pending') {
    return { withdraw: false, terminal: false, patch: { state: 'queued', recovery: { ...run?.recovery, handshake: { ...hs, state: 'pending', lastSeenAt: now } } } };
  }
  if (state === 'accepted') {
    if (!status.jobId) throw err('BAD_SPEC', '握手 accepted 但没回 job_id（无法续跟外部作业，拒绝把 run 记成已提交）', { reasons: ['missing:job_id'] });
    return {
      withdraw: false, terminal: false,
      patch: {
        state: 'submitted', externalId: status.jobId, externalIdKind,
        recovery: { ...run?.recovery, handshake: { ...hs, state: 'accepted', jobId: status.jobId, acceptedAt: now } },
      },
    };
  }
  return {
    withdraw: false, terminal: true,
    patch: {
      state: 'failed',
      failure: {
        code: fromProviderErrorCode(status.errorCode), stage: 'submit',
        detailRedacted: String(status.error || status.errorCode || '握手被拒').slice(0, 500),
        retryable: false, nextAction: '按 errorCode 修正数据集/参数后重提（被拒的握手不占 GPU，但仍计一次配额）',
      },
      recovery: { ...run?.recovery, handshake: { ...hs, state: 'rejected', rejectedAt: now, errorCode: status.errorCode ?? null } },
    },
  };
}

/** cancel(mode) 词表与"慢取消"纪律（§2.2 第 2 条：soft＝等落盘完成才归还显存与配额）。 */
export const CANCEL_MODES = LEDGER_CANCEL_MODES;
export const CANCELLED_BY = LEDGER_CANCELLED_BY;

/**
 * 取消计数口径（§17.2）：**只有 user 发起的取消进取消率分子**。
 * 配额挂起 / 租约回收 / owner 析构 / 超时兜底 ＝ core 侧，另列。
 */
export function cancelAttribution({ by, reason } = {}) {
  const who = by === 'user' ? 'user' : 'core';
  return { cancelledBy: who, countsTowardCancelRate: who === 'user', reason: reason || null };
}

/** RunRecord 的**必填**列（§2.6）：owner/endpoint/idemKey 缺一项即 BAD_SPEC。 */
export const REQUIRED_RUN_FIELDS = Object.freeze(['runId', 'owner', 'sessionId', 'provider', 'service', 'endpoint', 'idemKey', 'state', 'dispatch']);

export function assertRunRecord(run) {
  const reasons = [];
  for (const f of REQUIRED_RUN_FIELDS) if (run?.[f] === undefined || run?.[f] === null || run?.[f] === '') reasons.push(`missing:${f}`);
  // owner 必填（实测反面：省略＝unowned，任何 caller 可 get/kill —— 跨会话越权）
  if (run && run.owner === undefined) reasons.push('owner_unowned（省略＝任何 caller 可见可控）');
  if (run?.dispatch && !['queued', 'inline'].includes(run.dispatch)) reasons.push(`bad_enum:dispatch=${run.dispatch}`);
  if (run?.externalIdKind && !EXTERNAL_ID_KINDS.includes(run.externalIdKind)) reasons.push(`bad_enum:externalIdKind=${run.externalIdKind}`);
  if (run?.cancelMode && !CANCEL_MODES.includes(run.cancelMode)) reasons.push(`bad_enum:cancelMode=${run.cancelMode}`);
  if (run?.cancelledBy && !CANCELLED_BY.includes(run.cancelledBy)) reasons.push(`bad_enum:cancelledBy=${run.cancelledBy}`);
  if (reasons.length) throw err('BAD_SPEC', `RunRecord 不合规：${reasons.join(', ')}`, { reasons });
  return run;
}
