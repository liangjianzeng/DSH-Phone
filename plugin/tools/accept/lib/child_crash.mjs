// 崩溃注入子进程（Lane A · 验收基座）· 被 kill -9 的那一位
// ────────────────────────────────────────────────────────────────────────────
// M0-04/M0-05 的判据都要求"真掉电语义"：不能靠 try/catch 假装崩溃。父进程起这个子
// 进程写账本，读到它打印的快照后 **SIGKILL** 它，再从盘上重开同一个域做对账。
//
// 模式
//   --mode write-runs  写 3 条 RunRecord（1 条 running+externalId、1 条 queued、1 条
//                      succeeded），打印快照后挂住等父进程 kill -9
//   --mode append      连续 append StatEvent；--crash-after-global N 让它在"global 已
//                      推进、put 尚未落盘"那一瞬自己 SIGKILL 自己（§23.3-5 的崩溃点）
'use strict';
import { openDomain } from './store_fake.mjs';
import { makeAppender } from './store_fake.mjs';
import { DOMAIN_SPECS } from './domains.mjs';

const args = {};
for (let i = 0; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (!a.startsWith('--')) continue;
  const key = a.slice(2);
  const next = process.argv[i + 1];
  args[key] = next && !next.startsWith('--') ? (i++, next) : '1';
}

const specKey = args.mode === 'append' ? 'stats' : 'runs';
const domain = openDomain({ ...DOMAIN_SPECS[specKey], dir: args.dir });

if (args.mode === 'write-runs') {
  const runs = [
    { runId: 'mr-run-a', owner: 'ses_crash', sessionId: 'ses_crash', turn: 1, provider: 'fake', service: 'svc', endpoint: 'http://127.0.0.1:8188', idemKey: 'idem-a', attempt: 1, dispatch: 'queued', externalId: 'prompt-A-0001', externalIdKind: 'prompt_id', state: 'running', refPaths: [{ path: '/engine/outputs/a_0001.png', expiresAt: 1764772001000, engine: 'comfyui' }], usage: { gpuMs: null, source: {} }, artifacts: [], recovery: { restartCount: 0 }, createdAt: 1764752001000, updatedAt: 1764752002000 },
    { runId: 'mr-run-b', owner: 'ses_crash', sessionId: 'ses_crash', turn: 2, provider: 'fake', service: 'svc', endpoint: 'http://127.0.0.1:8188', idemKey: 'idem-b', attempt: 1, dispatch: 'queued', externalId: 'prompt-B-0002', externalIdKind: 'prompt_id', state: 'queued', refPaths: [], artifacts: [], recovery: { restartCount: 0 }, createdAt: 1764752001500, updatedAt: 1764752001500 },
    { runId: 'mr-run-c', owner: 'ses_other', sessionId: 'ses_other', turn: 1, provider: 'fake', service: 'svc', endpoint: 'http://100.100.140.75:8188', idemKey: 'idem-c', attempt: 1, dispatch: 'queued', externalId: 'prompt-C-0003', externalIdKind: 'prompt_id', state: 'succeeded', refPaths: [], artifacts: ['sha256:cc'], recovery: { restartCount: 0 }, createdAt: 1764752000000, updatedAt: 1764752009000 },
  ];
  for (const r of runs) await domain.table('runs').put(r.runId, r);
  process.stdout.write(JSON.stringify({ ok: true, mode: 'write-runs', snapshot: runs.map((r) => ({ runId: r.runId, externalId: r.externalId, state: r.state, endpoint: r.endpoint, refPaths: r.refPaths })) }) + '\n');
  // 挂住：父进程看到快照后 kill -9，我们不会有机会写任何东西
  setInterval(() => {}, 1000);
} else if (args.mode === 'append') {
  const total = Number(args.total || 50);
  const crashAt = args['crash-after-global'] ? Number(args['crash-after-global']) : null;
  const appender = makeAppender(domain, 'events', {
    onAfterGlobal: crashAt ? (n) => { if (n >= crashAt) process.kill(process.pid, 'SIGKILL'); } : null,
  });
  const done = [];
  for (let i = 0; i < total; i++) {
    const rec = await appender.append({ kind: 'submit', provider: 'fixture-cloud', recipe: 't2i-basic', scene: 'cat', outcome: 'succeeded', usage: { gpuMs: 1000 + i } });
    done.push(rec.seq);
  }
  process.stdout.write(JSON.stringify({ ok: true, mode: 'append', appended: done.length, lastSeq: done.at(-1) }) + '\n');
  if (args.hang) setInterval(() => {}, 1000);
} else {
  process.stdout.write(JSON.stringify({ ok: false, error: `未知 --mode ${args.mode}` }) + '\n');
  process.exit(2);
}
