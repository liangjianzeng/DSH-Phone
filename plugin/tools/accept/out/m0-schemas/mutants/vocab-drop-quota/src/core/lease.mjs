// 租约（§11 / §2.6 lease 行）：按时长档授予，**跨窗口领单不得沿用 10 min 租约跑长活**。
// 三档：short（预计 ≤10 min → 10 min）/ long（≤2 h → 30 min）/ train（不限 → 60 min）。
// v1 只做 short/long（§6 裁剪），train 的形状与判据留着，取到 train 时如实上报未实现档位。
'use strict';
import { err } from './errors.mjs';

import { LEASE_TIERS as LEDGER_LEASE_TIERS, LEASE_TTL_MS as LEDGER_LEASE_TTL } from '../ledgers/vocab.mjs';
import './vocabcheck.mjs';   // 加载期词表体检（缺词即起不来，见该文件注释）

export const LEASE_TIERS = LEDGER_LEASE_TIERS;
export const DEFAULT_TTL_MS = LEDGER_LEASE_TTL;

/**
 * 档位取自 `recipe.vramProfile.wallMs` 与 `spec.composition.durationMs`（§2.6 注）。
 * @param {{wallMs?:number, durationMs?:number, kind?:string, tiers?:Record<string,number>}} p
 * @returns {'short'|'long'|'train'}
 */
export function chooseLeaseTier({ wallMs, durationMs, kind, shortWallMsMax = 10 * 60_000, longWallMsMax = 2 * 3600_000 } = {}) {
  if (kind === 'train') return 'train';
  const est = estimatedWorkMs({ wallMs, durationMs });
  if (est == null) return 'long';                       // 没实测过 wallMs ⇒ 按保守档给，不给短租约跑长活
  if (est <= shortWallMsMax) return 'short';
  if (est <= longWallMsMax) return 'long';
  return 'train';
}

/** 预计工作量：wallMs 优先（实测口径），视频/音乐按 durationMs 的 60× 放大，两者都没有 ⇒ null。 */
export function estimatedWorkMs({ wallMs, durationMs } = {}) {
  if (typeof wallMs === 'number' && Number.isFinite(wallMs) && wallMs > 0) return wallMs;
  if (typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > 0) return durationMs * 60;
  return null;
}

/**
 * 领取租约。`ttlMs` 必须罩得住预计工作量，否则 BAD_SPEC —— 这条就是"10 min 租约跑长活"的机检。
 * @param {{tier:string, holder:string, now:number, ttlMs?:number, runId?:string, estWorkMs?:number, allowedTiers?:string[]}} p
 * @returns {{tier:string,holder:string,acquiredAt:number,ttlMs:number,renewAt:number}}
 */
export function acquireLease(p = {}) {
  const { tier, holder, now, runId, estWorkMs, allowedTiers = ['short', 'long'], ttlMs } = p;
  if (!LEASE_TIERS.includes(tier)) throw err('BAD_SPEC', `未知租约档：${tier}`, { reasons: [`bad_enum:lease.tier=${tier}`] });
  if (!allowedTiers.includes(tier)) {
    throw err('BAD_SPEC', `档位 ${tier} 在本版本未启用（v1 只做 short/long，train 见 §6 裁剪）`, {
      reasons: [`tier_disabled:${tier}`], nextAction: '把长活拆成多段，或等 train 档落地（train 不限时长→60 min 租约）',
    });
  }
  if (!holder || typeof holder !== 'string') throw err('BAD_SPEC', '租约必须记 holder（无主租约无法回收，会锁死卡）', { reasons: ['missing:lease.holder'] });
  const ttl = ttlMs ?? DEFAULT_TTL_MS[tier];
  if (!Number.isFinite(ttl) || ttl <= 0) throw err('BAD_SPEC', `租约 TTL 非法：${ttl}`, { reasons: ['bad_number:lease.ttlMs'] });
  if (typeof estWorkMs === 'number' && estWorkMs > ttl) {
    throw err('BAD_SPEC', `租约档 ${tier}（${ttl} ms）罩不住预计工作量 ${estWorkMs} ms —— 跨窗口领单不得沿用短租约跑长活`, {
      reasons: [`lease_too_short:${tier}<${estWorkMs}`], nextAction: `改用 ${chooseLeaseTier({ wallMs: estWorkMs })} 档`,
    });
  }
  return { tier, holder, acquiredAt: now, ttlMs: ttl, renewAt: now, runId: runId ?? null };
}

export function isLeaseExpired(lease, now) {
  if (!lease) return false;
  return now - (lease.renewAt ?? lease.acquiredAt ?? now) > lease.ttlMs;
}

/** 心跳续租；过期租约不得续（那是另一条 run 的作业，必须重新领单）。 */
export function renewLease(lease, now) {
  if (!lease) return null;
  if (isLeaseExpired(lease, now)) throw err('BAD_SPEC', `租约已过期（holder=${lease.holder}），不得原地续租`, { reasons: ['lease_expired'] });
  return { ...lease, renewAt: now };
}

/**
 * 租约回收：返回需要"由 core 侧收口"的 run。
 * `cancelledBy` 一律 core —— 它**不进取消率分子**（§17.2，取消率只数 user）。
 */
export function reclaimExpired(runs = [], now) {
  const out = [];
  for (const run of runs) {
    if (!run?.lease) continue;
    if (isLeaseExpired(run.lease, now)) out.push({ runId: run.runId, lease: run.lease, expiredForMs: now - (run.lease.renewAt ?? run.lease.acquiredAt) });
  }
  return out;
}
