// harness 冻结窗口的锁（Lane A · 验收基座）
// ────────────────────────────────────────────────────────────────────────────
// 为什么要有它：2026-12-04 连吃两次"同一分钟里 harness 和被测都在动"的亏 ——
// 同一条命令 23:45 exit=1、23:48 pass；01:04 那次 run_all fail=2，同时刻
// core/kernel.mjs、core/queue.mjs、ledgers/index.mjs 和我自己的 m0_cloud.mjs 都在被写。
// 那种窗口里取的 verdict **不能记账**。规矩：改 harness 之前 acquire，改完 run_all 全跑再 release。
'use strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// 落在 out/ 下：落盘规则只准 tools/accept/** 里的申报位置落文件，out/ 是验收基座的申报产物目录
export const LOCK_FILE = path.join(HERE, '..', 'out', 'harness-lock.json');

export function acquireLock({ owner, ttlMinutes = 45, note = '' } = {}) {
  if (!owner) throw new Error('acquireLock 需要 owner（谁的冻结窗口）');
  const rec = { owner, acquiredAt: new Date().toISOString(), expiresAt: new Date(Date.now() + ttlMinutes * 60_000).toISOString(), note };
  fs.mkdirSync(path.dirname(LOCK_FILE), { recursive: true });
  fs.writeFileSync(LOCK_FILE, JSON.stringify(rec, null, 2) + '\n');
  return rec;
}
export function releaseLock({ owner = null } = {}) {
  if (!fs.existsSync(LOCK_FILE)) return { released: false, reason: '无锁可解' };
  const cur = readLock();
  if (owner && cur.lock && cur.lock.owner !== owner) return { released: false, reason: `锁属于 ${cur.lock.owner}，${owner} 无权解` };
  fs.unlinkSync(LOCK_FILE);
  return { released: true };
}
/** @returns {{lock:?object, free:boolean, reason?:string, minutesLeft?:number}} */
export function readLock() {
  if (!fs.existsSync(LOCK_FILE)) return { lock: null, free: true };
  let rec;
  try {
    rec = JSON.parse(fs.readFileSync(LOCK_FILE, 'utf8'));
  } catch (e) {
    return { lock: null, free: true, reason: `锁文件损坏（${e.message}）——按无锁处理并去手工清理 ${path.basename(LOCK_FILE)}` };
  }
  const exp = Date.parse(rec.expiresAt || '');
  if (Number.isFinite(exp) && exp < Date.now()) {
    return { lock: rec, free: true, reason: `锁已过期（${rec.owner} 于 ${rec.acquiredAt}  acquire，${rec.expiresAt} 到期）——视为未冻结，但请提醒对方补 release` };
  }
  return { lock: rec, free: false, minutesLeft: Number.isFinite(exp) ? Math.max(0, Math.round((exp - Date.now()) / 60_000)) : null };
}
export function lockLine(st) {
  if (st.free) return `harness-lock: free${st.reason ? `（${st.reason}）` : ''} —— harness 未冻结，结果可归因`;
  return `harness-lock: HELD by ${st.lock.owner} 自 ${st.lock.acquiredAt}（剩 ${st.minutesLeft} 分钟）${st.lock.note ? `：${st.lock.note}` : ''} —— 此刻取的 verdict 不可归因，被测线请先别跑验收`;
}
