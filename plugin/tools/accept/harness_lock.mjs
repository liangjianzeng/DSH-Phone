// 冻结窗口锁的命令行（Lane A · 验收基座）
//
//   node tools/accept/harness_lock.mjs --acquire --owner lane-accept --ttl 45 --note "加词表门禁"
//   node tools/accept/harness_lock.mjs --status              # 被测线跑验收前先读它
//   node tools/accept/harness_lock.mjs --release --owner lane-accept
//
// 规矩（README 协作小节）：改 tools/accept/** 之前 acquire；改完把 run_all 两个模式各跑一遍再 release。
// 被测线（core/账本/工具/cloud）看到 HELD 就不要跑验收 —— 同一分钟两边都在改文件时，
// 绿和红都不能记账（2026-12-04 已实测踩坑两次）。
'use strict';
import { parseArgs, usage } from './lib/util.mjs';
import { acquireLock, releaseLock, readLock, lockLine, LOCK_FILE } from './lib/harness_lock.mjs';

// 本地补一份"这些选项带值"，不依赖 util 的 VALUE_KEYS（否则 `--owner lane-accept` 会被当布尔开关）
const VALUE_KEYS = new Set(['owner', 'ttl', 'note']);
const raw = process.argv.slice(2);
const norm = [];
for (let i = 0; i < raw.length; i++) {
  const a = raw[i];
  const key = a.startsWith('--') ? a.slice(2) : a;
  if (a.startsWith('--') && !key.includes('=') && VALUE_KEYS.has(key) && i + 1 < raw.length && !raw[i + 1].startsWith('--')) {
    norm.push(`${a}=${raw[++i]}`);
  } else norm.push(a);
}
const argv = parseArgs(norm);
const actions = ['acquire', 'release', 'status'].filter((a) => argv[a]);
if (actions.length !== 1) {
  usage('必须给一个动作：--acquire / --release / --status');
}
const act = actions[0];
try {
  if (act === 'acquire') {
    const rec = acquireLock({ owner: argv.owner, ttlMinutes: Number(argv.ttl || 45), note: argv.note || '' });
    process.stdout.write(`harness-lock: ACQUIRED by ${rec.owner} 至 ${rec.expiresAt}\n`);
    process.stdout.write(JSON.stringify({ action: 'acquire', lock: rec, file: LOCK_FILE }) + '\n');
    process.exit(0);
  }
  if (act === 'release') {
    const r = releaseLock({ owner: argv.owner || null });
    process.stdout.write(`harness-lock: ${r.released ? 'RELEASED' : 'NOT-RELEASED'}${r.reason ? `（${r.reason}）` : ''}\n`);
    process.stdout.write(JSON.stringify({ action: 'release', ...r }) + '\n');
    process.exit(r.released || r.reason === '无锁可解' ? 0 : 2);
  }
  const st = readLock();
  process.stdout.write(lockLine(st) + '\n');
  process.stdout.write(JSON.stringify({ action: 'status', ...st }) + '\n');
  process.exit(0);
} catch (e) {
  process.stdout.write(`FAIL harness_lock — ${String(e && e.message || e)}\n`);
  process.stdout.write(JSON.stringify({ action: act, verdict: 'config-error', error: String(e && e.message || e) }) + '\n');
  process.exit(2);
}
