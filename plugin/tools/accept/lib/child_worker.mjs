// 长活 worker 子进程（Lane A · 验收基座）· 被 kill -9 的第二位
// ────────────────────────────────────────────────────────────────────────────
// 用来演 §3.2 判据 5：`kill -9` worker 后 core 必须在**两个心跳周期内**标
// WORKER_LOST；重启后重放同一 `idemKey` 不得新增提交次数。
// 模式：--mode heartbeat --hb <心跳文件> --cloud <baseUrl> --idem <idemKey> [--model m]
'use strict';
import fs from 'node:fs';

const args = {};
for (let i = 0; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (!a.startsWith('--')) continue;
  const next = process.argv[i + 1];
  args[a.slice(2)] = next && !next.startsWith('--') ? (i++, next) : '1';
}
const period = Number(args.period || 100);
const hbFile = args.hb;
const tick = () => fs.writeFileSync(hbFile, JSON.stringify({ pid: process.pid, lastTickAt: Date.now(), rss: process.memoryUsage().rss }));

if (args.mode !== 'heartbeat') {
  process.stdout.write(JSON.stringify({ ok: false, error: `未知 --mode ${args.mode}` }) + '\n');
  process.exit(2);
}
tick();
const timer = setInterval(tick, period);

if (args.idem) {
  const res = await fetch(`${args.cloud}/queue/fal/${args.model || 'fixture-queue-1'}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(args.auth ? { authorization: `Bearer ${args.auth}` } : {}) },
    body: JSON.stringify({ model: args.model || 'fixture-queue-1', prompt: 'cat', __idemKey: args.idem, __events: 4 }),
  });
  const json = await res.json().catch(() => null);
  process.stdout.write(JSON.stringify({ ok: true, event: 'submitted', idemKey: args.idem, status: res.status, request_id: json?.request_id }) + '\n');
}
// 挂住等 SIGKILL（父进程负责 kill -9 并观察心跳变陈旧）
setInterval(() => {}, 1000);
void timer;
