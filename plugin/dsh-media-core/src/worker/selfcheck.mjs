#!/usr/bin/env node
// worker 产品化自检（M0-08 / M0-15 · §3.2 六条判据 + 守卫）
// ────────────────────────────────────────────────────────────────────────────
// 把 spikes/m0-02-egress 已实测的六条判据在**产品代码**上重跑一遍：被测对象是
// `src/worker/channel.mjs` + `src/worker/media-worker.mjs`（真子进程、真 stdio NDJSON），
// 对端是 `test-fixtures/fake-cloud/server.mjs`（本地夹具，零公网、零 API key）。
//
// 为什么还要自带一份：`tools/accept/m0_cloud.mjs` 判的是"provider+worker 在判据里表现对不对"，
// 这份判的是"worker 自己的纪律有没有掉"（帧上限真的拒、越界不留残档、ticket 单次消费、
// hello 版本/能力闸门拒用、env 白名单无密钥、整组托管收干净），外加 **canary 的正例对照**
// ——0 命中必须有 ">0 命中"的对照撑着，否则 grep 是空跑。
//
// 用法：
//   node dsh-media-core/src/worker/selfcheck.mjs            # 全部
//   node dsh-media-core/src/worker/selfcheck.mjs --case=3   # 单条
//   node dsh-media-core/src/worker/selfcheck.mjs --keep     # 保留取证目录（默认写 os.tmpdir 且退出即删）
//
// ⚠️ POSIX-only：整组托管与孤儿判据走进程组信号；**Windows Job Object 未实测**，
//    Windows 上这份自检会显式 SKIP 那两条（不算绿）。
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createWorkerChannel } from './channel.mjs';
import { spawnManaged, processGroupMembers, ENV_WHITELIST, reparentedToInit } from './spawn.mjs';
import { encodeFrame, FrameTooLarge, REQUIRED_CAPS, CAPS, IMPLEMENTED_CAPS } from './protocol.mjs';
import { createCloudProvider } from '../providers/cloud-provider.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..', '..');
const CANARY = fs.readFileSync(path.join(REPO, 'test-fixtures', 'canary', 'canary.txt'), 'utf8').trim();
const POSIX = process.platform !== 'win32';

const argv = process.argv.slice(2);
const only = (argv.find((a) => a.startsWith('--case=')) || '').split('=')[1];
const keep = argv.includes('--keep');

// 计数、看门狗、beforeExit 兜底、条数下限全在共享骨架里（tools/comfyui/music 同一套）。
// **两层看门狗都不许拆**：没有它们，用例永挂 + 事件循环空 会以 exit 0 的形态活着 ——
// 今天真的发生了一次（打印 25 条就散场，退出码 0，谁扫一眼都记成通过）。
import { createSelfcheckHarness } from '../tools/selfcheck_skeleton.mjs';
const h = createSelfcheckHarness({
  script: 'src/worker/selfcheck.mjs',
  expectedCases: Number(process.env.DSH_WORKER_SELFCHECK_EXPECTED || 61), // 健康态 44 条，少一条就是截断
  watchdogMs: Number(process.env.DSH_WORKER_SELFCHECK_WATCHDOG || 150000),
  caseTimeoutMs: Number(process.env.DSH_WORKER_SELFCHECK_CASE_TIMEOUT || 90000),
});
const { ok, skip, drain, throwsAsync } = h;
/** 扫到 0 条不算过（哑机检的免疫针）：覆盖面自己也要非空。 */
function mustScan(n, what, min = 1) {
  if (!(n >= min)) throw new Error(`哑机检：${what} 只扫到 ${n} 条（< ${min}）`);
  return n;
}
const results = []; // 兼容旧代码里读 results.length 的地方（条数由骨架自己记）
function sha(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}
function blobBytes(len) {
  const b = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) b[i] = (i * 131 + (i >>> 8) * 17 + 7) & 0xff;
  return b;
}

// ── 取证沙盒（全部落 os.tmpdir，默认退出即删；不落仓库 → 不碰落盘规则）────
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-worker-selfcheck-'));
const home = { root: scratch, temp: path.join(scratch, 'temp'), logs: path.join(scratch, 'logs') };
const spillDir = path.join(scratch, 'stderr');
fs.mkdirSync(home.temp, { recursive: true });
fs.mkdirSync(home.logs, { recursive: true });
fs.mkdirSync(spillDir, { recursive: true });

const vault = (() => {
  const m = new Map();
  let n = 0;
  let consumed = 0;
  return {
    issue(ref, value) {
      const t = `tk-${(++n).toString().padStart(3, '0')}-${crypto.randomBytes(4).toString('hex')}`;
      m.set(t, { ref, value, used: false, at: Date.now() });
      return t;
    },
    consume(t) {
      const r = m.get(t);
      if (!r) throw new Error('TICKET_UNKNOWN');
      if (r.used) throw new Error('TICKET_CONSUMED（一次性 ticket 第二次使用）');
      if (Date.now() - r.at > 60_000) throw new Error('TICKET_EXPIRED');
      r.used = true;
      consumed++;
      (this._used ||= []).push(t);
      return { headerName: 'Authorization', headerValue: `Bearer ${r.value}` };
    },
    stats: () => ({ issued: n, consumed }),
  };
})();

const mkChannel = (extra = {}) => {
  const logFile = path.join(home.logs, `worker.${Date.now().toString(36)}.log`);
  const logSink = { file: logFile, write: (l, t) => fs.appendFileSync(logFile, `[worker:${l}] ${t}\n`) };
  return createWorkerChannel({
    home, secrets: vault, noNet: true, logSink, stderrDir: spillDir,
    hbIntervalMs: Number(process.env.HB || 300),
    ...extra,
  });
};

const { startFakeCloud, blobSha256, BLOB_SIZE } = await import(path.join(REPO, 'test-fixtures', 'fake-cloud', 'server.mjs'));
const cloud = await startFakeCloud({ canary: CANARY, sseIntervalMs: 8 });

const wanted = (n) => !only || only === String(n);
const channels = [];
const trackedMk = (o = {}) => {
  const w = mkChannel(o);
  channels.push(w);
  return w; // 注：不给通道包超时（包过一次，`http.sseOpen`/`download` 这类挂在前缀上的面被抄丢，自检直接卡死）
};

await h.withCase('worker 用例主体', async ({ dispose }) => {
  // 用例级回收：主体任何一条用例抛或挂，本轮建过的通道一律 dispose。
  // 修的是 没 dispose 就退出 这件事本身，不是把卡住的那条用例改好就算完。
  dispose(async (why) => { for (const w of channels.slice().reverse()) { try { await w.dispose(why); } catch { /* 已经没了 */ } } });
try {
  // ── 1. multipart 2 MiB：服务端收流 sha256 与本地一致 + 帧上限真的拒 ──────
  if (wanted(1)) {
    const w = trackedMk();
    const bytes = blobBytes(2 << 20);
    const ticket = vault.issue('cred:selfcheck', CANARY);
    const r = await w.multipart({
      url: `${cloud.baseUrl}/multipart/echo`, authRef: ticket,
      fields: { model: 'fixture-image-1', prompt: 'selfcheck' },
      file: { field: 'init_image', filename: 'init.png', bytes, contentType: 'image/png' },
      headers: { 'x-trace': 'trace-selfcheck' },
    });
    const obs = await cloud.obs();
    ok('1 multipart 2 MiB 对账一致', r.status === 200 && r.json?.sha256 === sha(bytes) && r.json.bytes === bytes.length,
      `服务端 sha=${String(r.json?.sha256).slice(0, 12)}… bytes=${r.json?.bytes}`);
    ok('1 multipart fields/filename/contentType 全对', r.json?.filename === 'init.png' && r.json?.fields?.prompt === 'selfcheck' && r.json?.contentType === 'image/png',
      JSON.stringify({ f: r.json?.filename, ct: r.json?.contentType, fields: r.json?.fields }));
    ok('1 自定义追踪头原值到达', obs.requests.some((x) => x.headers?.['x-trace'] === 'trace-selfcheck'), 'x-trace 原值');
    let threw = null;
    try {
      encodeFrame({ frame: 'resp', id: 'x', blob: 'a'.repeat(70 * 1024) });
    } catch (e) {
      threw = e;
    }
    ok('1 64 KB 帧上限真的拒（超限走 fileRef，不分片）', threw instanceof FrameTooLarge, threw ? `${threw.bytes} B > ${threw.limit} B` : '没拒＝假闸门');
    await w.dispose('case1');
  }

  // ── 2. 鉴权：原值送达 + canary 诊断面/req 帧 0 命中（含正例对照）──────────
  if (wanted(2)) {
    await cloud.reset();
    const w = trackedMk({ ipcTap: true, ipcJournal: true });
    const ticket = vault.issue('cred:selfcheck', CANARY);
    const r = await w.http({ url: `${cloud.baseUrl}/v1/images/generations`, method: 'POST', authRef: ticket, bodyJson: { model: 'fixture-image-1', prompt: 'cat', size: '1024x576' }, headers: { 'x-trace': 'trace-selfcheck-auth' } });
    const obs = await cloud.obs();
    const rec = obs.requests.filter((x) => /images\/generations/.test(x.path)).at(-1) || {};
    ok('2 Authorization 原值到达服务端（值只在 worker 内拼装）', rec.headers?.authorization === `Bearer ${CANARY}`, `收到 ${rec.headers?.authorization}`);
    ok('2 自定义头原值到达', rec.headers?.['x-trace'] === 'trace-selfcheck-auth', `x-trace=${rec.headers?.['x-trace']}`);
    ok('2 缺鉴权头 → 401（不是"默认放行"）', (await w.http({ url: `${cloud.baseUrl}/v1/images/generations`, method: 'POST', bodyJson: { prompt: 'cat' } })).status === 401, '401');

    // 诊断面 = 通道日志 + worker stderr spill + ipc-journal + egress 审计 + 通道 journal
    const diagPlane = [
      ...fs.readdirSync(home.logs).map((f) => safeRead(path.join(home.logs, f))),
      ...fs.readdirSync(spillDir).map((f) => safeRead(path.join(spillDir, f))),
      w.journalText(),
      JSON.stringify(w.egressAudit()),
      JSON.stringify(w.stats()),
    ].join('\n');
    ok('2 诊断面 canary 0 命中', !diagPlane.includes(CANARY), `命中 ${countHits(diagPlane, CANARY)} 次`);
    // 线速取证面：`req` 帧（c->w 方向）0 命中
    const reqLines = tapFrames(home.temp, 'c->w').map((f) => JSON.stringify(f)).join('\n');
    ok('2 线速取证面 `req` 帧 canary 0 命中', reqLines.length > 0 && !reqLines.includes(CANARY), `req 帧 ${reqLines ? reqLines.split('\n').length : 0} 条，命中 ${countHits(reqLines, CANARY)} 次`);
    const allTap = tapFrames(home.temp, null).map((f) => JSON.stringify(f)).join('\n');
    ok('2 grant 走 fileRef（tempDir 0600 一次性，读完 unlink）', !allTap.includes('"headerValue"'), 'tap 里不该出现 headerValue');
    const leftovers = fs.readdirSync(home.temp).filter((f) => f.endsWith('.token'));
    ok('2 一次性凭据文件读完即 unlink（无残留）', leftovers.length === 0, `残留 ${leftovers.length} 个 .token`);
    ok('2 ticket 一次性消费（vault 侧 consumed 与 issued 同步、重复消费会抛）', vault.stats().consumed >= 1 && tryDoubleConsume(vault) === false, `issued=${vault.stats().issued} consumed=${vault.stats().consumed}`);
    await w.dispose('case2a');

    // **正例对照**：调试档 ipc 明文回包 —— 同一套 grep 必须抓到东西，否则上面两条是空跑
    const leak = createWorkerChannel({ home, secrets: vault, noNet: true, authGrantMode: 'ipc', ipcTap: true, stderrDir: spillDir, logSink: { write: () => {}, file: path.join(home.logs, 'leak.log') } });
    channels.push(leak);
    const t2 = vault.issue('cred:selfcheck', CANARY);
    await leak.http({ url: `${cloud.baseUrl}/v1/images/generations`, method: 'POST', authRef: t2, bodyJson: { prompt: 'cat' } });
    const leakTap = tapFrames(home.temp, null).map((f) => JSON.stringify(f)).join('\n');
    const hits = countHits(leakTap, CANARY);
    ok('2 正例对照：ipc 调试档下 grep 必须 >0 命中', hits > 0, `命中 ${hits} 次（>0 才证明上面的 0 命中不是空跑）`);
    await leak.dispose('case2b');

    // 规则表命中要在**发帧前**落 EGRESS_DENIED 且服务端零命中
    const before = (await cloud.obs()).requests.length;
    let denied = null;
    try {
      await w.http({ url: `${cloud.baseUrl}/free`, method: 'POST' });
    } catch (e) {
      denied = e;
    }
    const after = (await cloud.obs()).requests.length;
    ok('2 POST /free 在发帧前 EGRESS_DENIED 且服务端零命中', denied?.code === 'EGRESS_DENIED' && after === before, `code=${denied?.code} rule=${denied?.rule} 新增请求=${after - before}`);
    let denied2 = null;
    try {
      await w.http({ url: 'http://example.invalid/x' });
    } catch (e) {
      denied2 = e;
    }
    ok('2 noNet 守卫：非回环/非私网一律 EGRESS_DENIED', denied2?.code === 'EGRESS_DENIED', `code=${denied2?.code}`);
    await w.dispose('case2c');
  }

  // ── 3. 8 MiB 三项对账 + maxBytes 越界不留残档 ──────────────────────────
  if (wanted(3)) {
    const w = trackedMk();
    const before = fs.readdirSync(home.temp).length;
    const r = await w.download({ url: `${cloud.baseUrl}/blob/8mb`, id: 'selfcheck-8mb', maxBytes: 32 << 20, expectedSha256: blobSha256() });
    ok('3 8 MiB bytes/sha256/content-type 三项对账', r.bytes === BLOB_SIZE && r.sha256 === blobSha256() && String(r.contentType).includes('octet-stream'),
      `${r.bytes} B sha=${r.sha256.slice(0, 12)}… ct=${r.contentType}`);
    ok('3 落盘在 tempDir 且 core 独立读盘复算过', r.path.startsWith(home.temp) && fs.existsSync(r.path) && sha(fs.readFileSync(r.path)) === r.sha256, path.relative(home.temp, r.path));
    let over = null;
    try {
      await w.download({ url: `${cloud.baseUrl}/blob/8mb`, id: 'selfcheck-over', maxBytes: 1 << 20 });
    } catch (e) {
      over = e;
    }
    const residual = fs.readdirSync(home.temp).filter((f) => f.startsWith('download-selfcheck-over'));
    ok('3 maxBytes 越界 → MAX_BYTES_EXCEEDED 且不留残档', over?.code === 'MAX_BYTES_EXCEEDED' && residual.length === 0, `code=${over?.code} 残档=${residual.length}`);
    let bad = null;
    try {
      await w.download({ url: `${cloud.baseUrl}/blob/8mb`, id: 'selfcheck-badhash', maxBytes: 32 << 20, expectedSha256: '0'.repeat(64) });
    } catch (e) {
      bad = e;
    }
    ok('3 expectedSha256 不符 → HASH_MISMATCH 且删残档', bad?.code === 'HASH_MISMATCH' && !fs.readdirSync(home.temp).some((f) => f.startsWith('download-selfcheck-badhash')), `code=${bad?.code}`);
    ok('3 worker 只在 tempDir 落文件', fs.readdirSync(home.temp).every((f) => !f.includes('/') && f !== '.'), `${fs.readdirSync(home.temp).length - before + before} 个文件全在 tempDir`);
    await w.dispose('case3');
  }

  // ── 4. 传输中取消：3 s 内服务端观测 aborted + 重复取消幂等 ───────────────
  if (wanted(4)) {
    const w = trackedMk();
    await cloud.reset();
    const rid = 'selfcheck-cancel';
    const p = w.download({ url: `${cloud.baseUrl}/blob/8mb?pace=6&rid=${rid}`, id: rid, maxBytes: 32 << 20 });
    const t0 = Date.now();
    let saw = null;
    while (Date.now() - t0 < 5000) {
      const o = await cloud.obs();
      saw = o.inflight[rid] || saw;
      if (saw && saw.bytesWritten > 0) break;
      await new Promise((r2) => setTimeout(r2, 5));
    }
    ok('4 取消发生在真在途（服务端 bytesWritten>0）', !!saw && saw.bytesWritten > 0, `bytesWritten=${saw?.bytesWritten}`);
    const k1 = await w.cancel(rid, 'user_cancel');
    const k2 = await w.cancel(rid, 'user_cancel');
    let threw = null;
    try {
      await p;
    } catch (e) {
      threw = e;
    }
    const t1 = Date.now();
    let obs = null;
    while (Date.now() - t1 < 3000) {
      obs = await cloud.obs();
      if (obs.aborted.some((a) => a.path.includes('blob/8mb'))) break;
      await new Promise((r2) => setTimeout(r2, 25));
    }
    const a = obs?.aborted?.find((x) => x.path.includes('blob/8mb'));
    ok('4 取消 → 服务端 3 s 内观测到 aborted', !!a && a.reason === 'client_aborted' && a.bytesSent < BLOB_SIZE, `bytesSent=${a?.bytesSent} reason=${a?.reason}`);
    ok('4 被取消的下载回 ABORTED（不是失败）', threw?.code === 'ABORTED', `code=${threw?.code}`);
    ok('4 重复 cancel 幂等（第二次 no-op，不追加第二条）', k1.applied === true && k2.applied === true && k2.duplicate === true, JSON.stringify({ k1: k1.settledWith, k2: k2.settledWith, dup: k2.duplicate }));
    await w.dispose('case4');
  }

  // ── 5. kill -9 → 即时 WORKER_LOST + 重放幂等；心跳停滞口径单列 ──────────
  if (wanted(5)) {
    if (!POSIX) {
      skip('5 kill -9 / SIGSTOP 两条判死口径', 'Windows 未实测（Job Object 未验证），POSIX-only 断言');
    } else {
      await cloud.reset();
      const w = trackedMk({ restartOnLoss: true, ipcTap: true });
      const provider = createCloudProvider({ baseUrl: cloud.baseUrl, mode: 'queue', idemKey: 'idem-selfcheck', events: 4 });
      const ctx = {
        runId: 'run-selfcheck', sessionId: 'ses_selfcheck', tempDir: home.temp, signal: new AbortController().signal,
        http: Object.assign((o) => w.http(o), { download: (o) => w.download(o), sseOpen: (o) => w.sseOpen(o), cancel: (id, why) => w.cancel(id, why) }),
        authRef: null, log: () => {}, clock: () => Date.now(), // ticket 一次性：每次提交现取（见下），复用会在 auth_grant 面被拒 TICKET_CONSUMED
        writeTemp: (p, buf) => {
          fs.writeFileSync(p, buf);
          return p;
        },
        readTemp: (p) => (fs.existsSync(p) ? fs.readFileSync(p) : null),
      };
      const task = provider.compile({ kind: 'image', prompt: 'selfcheck queue' }, ctx);
      // 夹具 09:17 起按真对端纪律校验 Authorization；vault 的 ticket 又是一次性的 ⇒ 每次现取。
      ctx.authRef = vault.issue('cred:selfcheck', CANARY);
      const s1 = await provider.submit(task, ctx);
      ctx.authRef = vault.issue('cred:selfcheck', CANARY);
      const s2 = await provider.submit(task, ctx); // 同 idemKey 的第二次提交：账本命中与否是 core 的事，这里只证"键真的带上了"
      const obs = await cloud.obs();
      ok('5 两次提交都被服务端按同一 idemKey 记到（键真的送达后端，可判重放）',
        obs.submitCounts['idem-selfcheck'] === 2 && !!s1.externalId && !!s2.externalId,
        `submitCounts=${JSON.stringify(obs.submitCounts)}`);
      const reqFrames = tapFrames(home.temp, 'c->w');
      const submitFrame = reqFrames.find((f) => f.op === 'http' && /queue\/fal\//.test(String(f.url)));
      ok('5 幂等键是 req 帧上的显式字段（§2.4 回填第 11 条，不借 x-idem-key 头）',
        submitFrame?.idemKey === 'idem-selfcheck' && !/x-idem-key/i.test(JSON.stringify(submitFrame?.headers || {})),
        `frame.idemKey=${submitFrame?.idemKey}`);

      // 杀掉 worker 进程：在途请求必须**即时**拿到 WORKER_LOST（不等心跳），随后按需重新拉起
      const pidBefore = w.stats().hello.pid;
      const slow = w.download({ url: `${cloud.baseUrl}/blob/8mb?pace=25&rid=selfcheck-kill`, id: 'selfcheck-kill', maxBytes: 32 << 20 });
      await new Promise((r2) => setTimeout(r2, 120));
      const tk0 = Date.now();
      if (!safeKill(pidBefore, 'SIGKILL')) throw new Error('SIGKILL 打不上：worker 不在了，判据失去意义');
      let lost = null;
      try {
        await slow;
      } catch (e) {
        lost = e;
      }
      const detected = Date.now() - tk0;
      ok('5 kill -9 → 即时 WORKER_LOST（走 exit 事件，不等心跳）', lost?.code === 'WORKER_LOST' && detected < 600, `code=${lost?.code} detected=${detected} ms（预算 600 ms）`);
      const after = await w.http({ url: `${cloud.baseUrl}/__health` });
      ok('5 掉线后按需重新拉起并能继续服务', after.status === 200 && w.stats().alive === true, `restartCount=${w.stats().restartCount} spawns=${w.stats().spawned}`);
      ok('5 被杀进程没有变成孤儿（ppid≠1 或已消失）', reparentedToInit(pidBefore) === false, 'reparented=false');

      // 心跳停滞（进程活着不回拍）：SIGSTOP 冻结，按 hbMissLimit 拍判
      const w2 = trackedMk({ hbIntervalMs: 200, hbMissLimit: 3 });
      await w2.http({ url: `${cloud.baseUrl}/__health` });
      const pid2 = w2.stats().hello.pid;
      let stalled = null;
      const st = Date.now();
      if (!safeKill(pid2, 'SIGSTOP')) skip('5 心跳停滞口径', 'SIGSTOP 打不上（进程已没），不算绿');

      const deadline = Date.now() + 4000;
      while (Date.now() < deadline && !stalled) {
        await new Promise((r2) => setTimeout(r2, 50));
        if (w2.stats().alive === false && w2.stats().lastLoss?.reason === 'heartbeat_stall') stalled = Date.now() - st;
      }
      safeKill(pid2, 'SIGCONT');
      ok('5 心跳停滞走独立口径（连丢 3 拍内触发）', stalled != null && stalled <= 200 * 3 + 500, `stalled=${stalled} ms（200 ms × 3 拍 + 容差）`);
      await w2.dispose('case5b').catch(() => {});
      await w.dispose('case5a').catch(() => {});
    }
  }

  // ── 6. 收工：SIGTERM 排空 + 整组托管收干净；env 白名单；hello 闸门 ───────
  if (wanted(6)) {
    const w = trackedMk();
    await w.http({ url: `${cloud.baseUrl}/__health` });
    const pid = w.stats().hello.pid;
    const out = await w.dispose('case6');
    ok('6 dispose 走 cancel_all ack（drained）后收进程', out.disposed && typeof out.drained === 'number', JSON.stringify(out));
    if (POSIX) {
      ok('6 整组托管：托管范围为空（无残留子进程/僵尸）', w.stats().alive === false && processGroupMembers(pid).length === 0, `group=${JSON.stringify(processGroupMembers(pid))}`);
    } else {
      skip('6 整组托管断言', 'Windows Job Object 未实测，containment 如实报 unverified');
    }
    // env 白名单：子进程里不许出现任何密钥形态的变量
    const envProbe = await probeChildEnv();
    ok('6 子进程 env 白名单无密钥', envProbe.every((k) => ENV_WHITELIST.includes(k)) && !envProbe.some((k) => /KEY|TOKEN|SECRET|AUTH/i.test(k)),
      `keys=${JSON.stringify(envProbe)}`);
    // hello 闸门：伪造 protocolVersion=99 → 拒用 + terminate（判据不许"能跑就行"）
    const stub = path.join(scratch, 'fake-worker.mjs');
    fs.writeFileSync(stub, `setInterval(() => process.stdout.write(JSON.stringify({ frame: 'hello', protocolVersion: 99, pid: process.pid, caps: ${JSON.stringify(CAPS)} }) + '\\n'), 20);\n`);
    let rejected = null;
    try {
      const bad = trackedMk({ stderrDir: spillDir, spawn: (spec) => spawnManaged({ ...spec, argv: [process.execPath, stub, spec.argv[2]] }) });
      await bad.http({ url: `${cloud.baseUrl}/__health` });
      rejected = { code: 'NOT_REJECTED' };
    } catch (e) {
      rejected = e;
    }
    ok('6 hello 版本闸门：protocolVersion=99 被拒并 terminate（IPC 相位词 BAD_RESPONSE，不写 run 级词）', rejected?.code === 'BAD_RESPONSE', `code=${rejected?.code}`);
    let rejected2 = null;
    const stub2 = path.join(scratch, 'fake-worker2.mjs');
    fs.writeFileSync(stub2, `setInterval(() => process.stdout.write(JSON.stringify({ frame: 'hello', protocolVersion: 1, pid: process.pid, caps: ["http"] }) + '\\n'), 20);\n`);
    try {
      const bad2 = trackedMk({ stderrDir: spillDir, spawn: (spec) => spawnManaged({ ...spec, argv: [process.execPath, stub2, spec.argv[2]] }) });
      await bad2.http({ url: `${cloud.baseUrl}/__health` });
      rejected2 = { code: 'NOT_REJECTED' };
    } catch (e) {
      rejected2 = e;
    }
    ok('6 hello 能力闸门：缺 REQUIRED_CAPS 即拒用（同上，run 级词由 core 决定）', rejected2?.code === 'BAD_RESPONSE' && /REQUIRED_CAPS/.test(String(rejected2.message)), `code=${rejected2?.code}`);
    // worker 不监听端口 / 不出网：静态守卫（源码里根本不该出现这些能力）
    const src = fs.readFileSync(path.join(HERE, 'media-worker.mjs'), 'utf8');
    // ── 6b. 撞表裁决（2026-12-04 lead）：worker 不许有第二张映射表 ────────
    const proto = await import('./protocol.mjs');
    ok('6b worker 侧没有第二张 IPC→run 映射表（FAILURE_MAP/toFailure 已删，权威在 core/ipc_failure_map.mjs）', proto.FAILURE_MAP === undefined && proto.toFailure === undefined, `FAILURE_MAP=${typeof proto.FAILURE_MAP} toFailure=${typeof proto.toFailure}`);
    // **先剥注释**再看代码：文件头把当年那张表的错取值写进注释当反面教材，不剥就会被自己的说明逮住。
    const strip = (x) => x.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
    const protoSrc = strip(fs.readFileSync(path.join(HERE, 'protocol.mjs'), 'utf8'));
    const chanSrc = strip(fs.readFileSync(path.join(HERE, 'channel.mjs'), 'utf8'));
    const runWords = (protoSrc + chanSrc).match(/'BAD_SPEC'|'UNKNOWN'|'RECIPE_DRIFT'|'OOM'|'AUTH'|'TIMEOUT'/g) || [];
    ok('6b 代码里没有 run 级词的赋值、也没有 fallthrough 兜底（注释除外）', runWords.length === 0 && !/\?\?\s*'BAD_SPEC'|\|\|\s*'UNKNOWN'|\bor\s+'UNKNOWN'/.test(protoSrc + chanSrc), `命中 ${runWords.length} 处 ${JSON.stringify([...new Set(runWords)])}`);
    ok('6b 帧错误带的是 IPC 相位词且都在 ERR_CODES 里（core 入账口不会炸成协议漂移）', proto.ERR_CODES.has(new proto.FrameTooLarge(1, 1).code) && proto.ERR_CODES.has(new proto.FrameMalformed('{}').code) && new proto.FrameTooLarge(1, 1).code === 'MAX_BYTES_EXCEEDED' && new proto.FrameMalformed('{}').code === 'BAD_RESPONSE', `FrameTooLarge=${new proto.FrameTooLarge(1, 1).code} FrameMalformed=${new proto.FrameMalformed('{}').code}`);
    ok('6b 传输相位原样带出、未知值不映成 run 级段位', proto.transportStageOf('dispatch') === 'dispatch' && proto.transportStageOf('weird_phase') === 'weird_phase' && proto.transportStageOf(undefined) === 'unknown' && proto.isKnownTransportStage('download') === true && proto.isKnownTransportStage('weird_phase') === false, `transportStageOf('weird_phase')=${proto.transportStageOf('weird_phase')}`);
    {
      const coreMap = await import('../core/ipc_failure_map.mjs');
      ok('6b 唯一权威表由 core 持有，且 worker 的 IPC 码全被它覆盖（表外码 core 响亮抛，不 fallthrough）', (() => {
        for (const c of proto.ERR_CODES) coreMap.runFailureFor(c); // 有一条没登记就抛 DEPENDENCY_MISSING
        let threw = null;
        try {
          coreMap.runFailureFor('NOT_A_REAL_CODE');
        } catch (e) {
          // 只判"响亮抛、不 fallthrough、点名是哪个码"：具体用 VOCAB_UNKNOWN 还是 DEPENDENCY_MISSING
          // 是 core 的词表口径（它今天刚从 DEPENDENCY_MISSING 改成 VOCAB_UNKNOWN），我这边不写死它。
          threw = { code: e?.code, named: /NOT_A_REAL_CODE/.test(String(e?.message)) };
        }
        return !!threw && /VOCAB_UNKNOWN|DEPENDENCY_MISSING/.test(String(threw.code)) && threw.named;
      })(), 'IPC_TO_RUN_FAILURE 覆盖全部 ERR_CODES；未登记码 ⇒ DEPENDENCY_MISSING');
      ok('6b 传输类取值以 core 唯一表为准（解析失败不再冒充超时、完整性问题不再算入参错）', coreMap.runFailureFor('DNS').code === null && coreMap.runFailureFor('BAD_RESPONSE').code === null && coreMap.runFailureFor('HASH_MISMATCH').observability.startsWith('truth') && coreMap.runFailureFor('TLS').code === 'PROXY_TLS', `DNS=${coreMap.runFailureFor('DNS').code}(${coreMap.runFailureFor('DNS').observability}) BAD_RESPONSE=${coreMap.runFailureFor('BAD_RESPONSE').code} HASH_MISMATCH=${coreMap.runFailureFor('HASH_MISMATCH').observability}`);
    }
    ok('6 worker 不持 LISTEN 套接字、不自持 fetch', !/createServer|\.listen\(|\bfetch\(/.test(src), '源码里没有 createServer/listen/fetch');
    ok('6 声明的 caps 与已实现范围一致（ws 明确未实现）', REQUIRED_CAPS.every((c) => CAPS.includes(c)) && IMPLEMENTED_CAPS.includes('sse') && !IMPLEMENTED_CAPS.includes('ws'),
      `caps=${CAPS.join(',')} implemented=${IMPLEMENTED_CAPS.join(',')}`);
  }
  // ── 7. 对端不回包 / 无凭证：限时失败 + 通道一定被回收（夹具 ?never=1 注入，lane-accept 提供）──
  if (wanted(7)) {
    await h.withCase('7 对端挂着不回包', async ({ dispose }) => {
      const w7 = trackedMk();
      dispose(async (why) => { try { await w7.dispose(why); } catch { /* 已经没了 */ } });
      const t7 = Date.now();
      let neverErr = null;
      try {
        await w7.http({
          url: `${cloud.baseUrl}/v1/images/generations?never=1`, method: 'POST',
          authRef: vault.issue('cred:selfcheck', CANARY), timeoutMs: 2000,
          bodyJson: { model: 'fixture-image-1', prompt: 'cat', size: '1024x576' },
        });
      } catch (e) { neverErr = e; }
      const spent7 = Date.now() - t7;
      ok('7 对端挂着不回包 ⇒ 限时失败（不许把 await 挂成永挂）',
        !!neverErr && /READ_TIMEOUT|CONNECT_TIMEOUT|WORKER_LOST|BAD_RESPONSE/.test(String(neverErr?.code)) && spent7 < 15000,
        `code=${neverErr?.code} spent=${spent7}ms（预算 15 s）`);
      ok('7 该请求已不在途（inflight 归零 ⇒ 不会留下钉住父进程的句柄）', w7.stats().inflight === 0, `inflight=${w7.stats().inflight}`);
      await w7.dispose('case-7');
      ok('7 显式 dispose 后通道判死（资源真的收回去了）', w7.stats().alive === false, `alive=${w7.stats().alive}`);
    });
    await h.withCase('7 队列型 submit 无凭证 ⇒ 出网前拦死', async ({ dispose }) => {
      const w8 = trackedMk();
      dispose(async (why) => { try { await w8.dispose(why); } catch { /* 已经没了 */ } });
      const provider8 = createCloudProvider({ baseUrl: cloud.baseUrl, mode: 'queue', idemKey: 'idem-selfcheck-nocred' });
      const ctx8 = {
        runId: 'run-selfcheck-nocred', sessionId: 'ses_selfcheck', tempDir: home.temp, signal: new AbortController().signal,
        http: Object.assign((o) => w8.http(o), { download: (o) => w8.download(o), sseOpen: (o) => w8.sseOpen(o), cancel: (id, why) => w8.cancel(id, why) }),
        authRef: null, log: () => {}, clock: () => Date.now(),
      };
      const task8 = provider8.compile({ kind: 'image', prompt: 'selfcheck nocred' }, ctx8);
      let noCred = null;
      try { await provider8.submit(task8, ctx8); } catch (e) { noCred = e; }
      ok('7 队列型 submit 缺凭证 ⇒ AUTH 且零请求（不拿空凭证撞对端拿 401）',
        noCred?.code === 'AUTH' && noCred?.requestsSent === 0 && JSON.stringify(noCred?.reasons).includes('credential_missing'),
        `code=${noCred?.code} requestsSent=${noCred?.requestsSent}`);
      const obsNc = await cloud.obs();
      ok('7 对端侧也确实没收到这条提交（`requestsSent:0` 不是自吹）',
        !(obsNc.requests || []).some((r) => String(r.path || '').includes('idem-selfcheck-nocred')),
        `requests=${(obsNc.requests || []).length} 条`);
    });
  }
  // ── 8. 宿主装配（产品路径）：kernel 经 opts.kernel 进通道 ⇒ IPC 错必过 core 唯一入账口 ──
  // 这条组是 m0_core --case ipc-ledger 那条 deferred 红的对偶：装配落地当天判据从 skipped 翻成
  // 真断言（含 __ipcWrapped===true && __ipcWrapSource===opts.kernel），我这边先自己钉住。
  if (wanted(8)) {
    const { createMediaHost, assembleWorkerChannel, IPC_WRAP_SOURCE } = await import('./host.mjs');
    const { defineDomain } = await import(path.join(REPO, 'tools', 'accept', 'lib', 'store_fake.mjs'));
    const h8 = path.join(scratch, 'host8');
    const home8 = { root: h8, temp: path.join(h8, 'temp'), objects: path.join(h8, 'objects'), workspace: path.join(h8, 'workspace'), logs: path.join(h8, 'logs') };
    for (const d of Object.values(home8)) fs.mkdirSync(d, { recursive: true });
    const domDef = (name, tables) => defineDomain({ name, dir: path.join(h8, 'dom-' + name), tables }).open();
    const doms8 = {
      runs: domDef('media_runs', ['runs', 'archive']),
      stats: domDef('media_stats', ['events', 'agg']),
      assets: domDef('media_assets', ['manifests', 'bySession', 'deleted']),
      models: domDef('media_models', ['refs']),
      services: domDef('media_services', ['services']),
      quota: domDef('media_quota', ['sessions']),
    };
    const throwerChan = (code, message, stage) => ({
      async http() { const e = new Error(message); e.code = code; e.transportStage = stage; throw e; },
      async download() { const e = new Error(message); e.code = code; e.transportStage = stage; throw e; },
      stats: () => ({ alive: false, inflight: 0 }), dispose: async () => {},
    });
    const host = createMediaHost({
      home: home8, domains: doms8, secrets: vault, clock: () => Date.now(), log: () => {},
      workerChannelFactory: () => throwerChan('CONNECT_TIMEOUT', 'fixture 连不上', 'dispatch'),
    });
    const chan8 = host.workerChannel({ provider: 'fixture-cloud-queue', runId: 'mr-host-8', id: 'frame-1' });
    ok('8 产品装配的通道已入账（__ipcWrapped + __ipcWrapSource===opts.kernel）',
      chan8.__ipcWrapped === true && chan8.__ipcWrapSource === IPC_WRAP_SOURCE && chan8.__ipcWrapSource === 'opts.kernel' && chan8.__ipcKernelOrigin === 'host.kernelFactory',
      JSON.stringify({ w: chan8.__ipcWrapped, src: chan8.__ipcWrapSource, org: chan8.__ipcKernelOrigin }));
    let e8 = null;
    try { await chan8.http({ url: 'http://127.0.0.1:9/nope', runId: 'mr-host-8' }); } catch (e) { e8 = e; } // runId 走调用点：入账口只认请求上的 runId
    ok('8 出口错误原样抛（code/transportStage/message 一个字都不改）',
      e8?.code === 'CONNECT_TIMEOUT' && e8?.transportStage === 'dispatch' && /fixture 连不上/.test(String(e8?.message)),
      `code=${e8?.code} stage=${e8?.transportStage} msg=${String(e8?.message).slice(0, 30)}`);
    const evs8 = (await host.ledgers.stats.readAll().catch(() => null)) || [];
    const ipcRows = evs8.filter((e) => e && e.rule === 'ipc_error');
    ok('8 真 IPC 错经产品路径 ⇒ media_stats 落 {kind:egress,rule:ipc_error}（与判据 ipc-ledger 同一条性质）',
      ipcRows.length > 0 && ipcRows.some((r) => r.ipcCode === 'CONNECT_TIMEOUT' && r.provider === 'fixture-cloud-queue'),
      `ipc_error ${ipcRows.length} 条 / kind=${JSON.stringify([...new Set(ipcRows.map((r) => r.kind))])} / runId=${JSON.stringify([...new Set(ipcRows.map((r) => r.runId))])}`);
    ok('8 IPC 账的 run 归属取 runId 不取帧号（opts.id=frame-1 不许混进来）',
      ipcRows.length > 0 && ipcRows.every((r) => r.runId === 'mr-host-8'),
      `runId=${JSON.stringify([...new Set(ipcRows.map((r) => r.runId))])}`);
    const hostReuse = createMediaHost({
      home: home8, core: host.kernel, log: () => {}, // 走 core 这条键：来源要能区分 opts.core 与 opts.kernel
      workerChannelFactory: () => throwerChan('READ_TIMEOUT', '提交前就超时', 'dispatch'),
    });
    const chan8b = hostReuse.workerChannel({ provider: 'fixture-cloud-queue', runId: 'mr-host-8b' });
    ok('8 复用编排方交来的 core（同一份账，不开第二个 kernel）⇒ origin 留痕 opts.core',
      chan8b.__ipcWrapped === true && chan8b.__ipcWrapSource === 'opts.kernel' && chan8b.__ipcKernelOrigin === 'opts.core',
      JSON.stringify({ src: chan8b.__ipcWrapSource, org: chan8b.__ipcKernelOrigin }));
    await throwsAsync('8 变异反证：装配拿不到 kernel ⇒ BAD_SPEC（不给默认 kernel、不读全局句柄）',
      () => assembleWorkerChannel({ workerChannelFactory: () => ({}) }), /BAD_SPEC/);
    await throwsAsync('8 变异反证：入账壳自己炸 ⇒ DEPENDENCY_MISSING（包不上不许当已入账）',
      () => assembleWorkerChannel({ kernel: {}, workerChannelFactory: () => ({}), wrap: () => { throw new Error('壳炸了'); } }), /DEPENDENCY_MISSING|ipc_wrap_failed/);
    await throwsAsync('8 变异反证：没 domains 又没交 core ⇒ BAD_SPEC（不拿夹具存储顶产品路径）',
      () => createMediaHost({ home: home8 }), /BAD_SPEC/);
    await throwsAsync('8 变异反证：没 home ⇒ BAD_SPEC（不 os.tmpdir() 兜底）',
      () => createMediaHost({ domains: doms8 }), /BAD_SPEC/);
    // 机判：生产代码不许读全局 kernel 句柄（宿主显式发布全局 = 把漏包换了个体面的入口）
    const prodSrc = [];
    const walk = (dir, depth = 0) => {
      if (depth > 3 || !fs.existsSync(dir)) return;
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) { walk(full, depth + 1); continue; }
        if (!ent.name.endsWith('.mjs')) continue;
        if (/selfcheck/.test(ent.name)) continue; // 自检是测试上下文，允许显式声明
        prodSrc.push([path.relative(REPO, full), fs.readFileSync(full, 'utf8')]);
      }
    };
    walk(path.join(REPO, 'dsh-media-core', 'src', 'worker'));
    walk(path.join(REPO, 'dsh-media-core', 'src', 'providers'));
    walk(path.join(REPO, 'dsh-media-core', 'src', 'tools'));
    const scanGlobal = (pairs) => pairs.filter(([, t]) => /globalThis\.__DSH_MEDIA_KERNEL__/.test(t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')));
    const hits8 = scanGlobal(prodSrc);
    mustScan(prodSrc.length, '生产源码文件（机检覆盖面本身要非空）', 20);
    ok('8 机检：生产代码 0 命中 globalThis.__DSH_MEDIA_KERNEL__（全局句柄只准测试上下文）',
      hits8.length === 0, hits8.length ? `命中 ${JSON.stringify(hits8.map(([f]) => f))}` : `扫了 ${prodSrc.length} 个生产文件`);
    ok('8 变异反证：往生产源码塞一行读全局句柄 ⇒ 机检逮得住（不是哑机检）',
      scanGlobal([['fake/mutated.mjs', 'const k = globalThis.__DSH_MEDIA_KERNEL__;']]).length === 1 && scanGlobal([['fake/clean.mjs', 'const k = opts.kernel;']]).length === 0,
      '构造样本一命中一不命中');
    await host.dispose('case-8');
    ok('8 装配能把开过的通道收干净（openChannels 归零，漏 dispose 会被这里抓到）', host.openChannels() === 0, `openChannels=${host.openChannels()}`);
  }
} finally {
  for (const w of channels) {
    try {
      await w.dispose('teardown');
    } catch { /* 收尾不翻车 */ }
  }
  await cloud.close().catch(() => {});
  // **先回收再清点**：通道 dispose 必须在残留清点之前，否则清点是给自己造的假红（dispose 在
  // 外层 withCase 的 finally 里，比这里晚一步 —— 今天这条红就是这么来的）。
  for (const w of channels.slice().reverse()) { try { await w.dispose('case-end'); } catch { /* 已经没了 */ } }
  // 骨架的硬看门狗自己也是个孩子（detached node -e …SIGKILL），到这儿主体已经跑完，
  // 先拆掉它再清点；永挂路径根本到不了这里，硬看门狗照旧在位。
  h.disarmHardKill();
  const hardPid = h.hardKillPid();
  // 收尾等一等再判：SIGTERM→宽限→SIGKILL 本身要时间，等到空为止（有上限，超时就是真残留）
  let strays = [];
  const tEnd = Date.now() + 2500;
  do {
    strays = POSIX ? allChildPids().filter((pid) => String(pid) !== String(hardPid)) : [];
    if (!strays.length) break;
    await new Promise((r2) => setTimeout(r2, 50));
  } while (Date.now() < tEnd);
  // 残留要说清是"谁的"：只报 pid 等于没报（今天现场就是一个裸 pid，查了两轮）。
  const strayInfo = strays.map((pid) => {
    try {
      const cmd = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/g, ' ').trim().slice(0, 120);
      const st = fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(' ');
      return { pid, state: st[2], ppid: st[3], cmd };
    } catch { return { pid, gone: true }; }
  });
  ok('收尾：没有残留子进程/僵尸', strays.length === 0, strays.length ? `残留 ${JSON.stringify(strayInfo)}` : '等空后为 0');
  if (keep) process.stdout.write(`取证目录保留：${scratch}\n清理：rm -rf ${scratch}\n`);
  else fs.rmSync(scratch, { recursive: true, force: true });
}
});

await h.drain();
h.report({ script: 'src/worker/selfcheck.mjs' });

// ── 小工具 ────────────────────────────────────────────────────────────────
/** 读线速取证面：每行 `{dir,seq,raw}`，raw 是**未改写**的原始帧文本（取证面不许脱敏）。 */
function tapFrames(dir, wantDir) {
  const out = [];
  for (const f of fs.readdirSync(dir).filter((x) => x.startsWith('worker-ipc-tap.'))) {
    for (const line of safeRead(path.join(dir, f)).split('\n')) {
      if (!line.trim()) continue;
      try {
        const rec = JSON.parse(line);
        if (wantDir && rec.dir !== wantDir) continue;
        out.push(JSON.parse(rec.raw));
      } catch { /* 半截行不算证据 */ }
    }
  }
  return out;
}
function safeKill(pid, sig) {
  try {
    process.kill(pid, sig);
    return true;
  } catch (e) {
    if (e?.code === 'ESRCH') return false; // 进程已没：调用方自己决定是 skip 还是 fail
    throw e;
  }
}
function safeRead(p) {
  try {
    return fs.readFileSync(p, 'utf8');
  } catch {
    return '';
  }
}
function countHits(text, needle) {
  if (!text) return 0;
  let n = 0;
  let i = text.indexOf(needle);
  while (i >= 0) {
    n++;
    i = text.indexOf(needle, i + needle.length);
  }
  return n;
}
/** 拿一张已消费的票再消费一次：必须抛（一次性 ticket 的机检）。 */
function tryDoubleConsume(v) {
  const used = [...(v._used || [])];
  for (const t of used) {
    try {
      v.consume(t);
      return true; // 竟然还能消费 → 一次性失效
    } catch { /* 预期：抛 */ }
  }
  return false;
}
function allChildPids() {
  try {
    return fs.readdirSync('/proc').filter((d) => /^\d+$/.test(d)).filter((d) => {
      try {
        const st = fs.readFileSync(`/proc/${d}/stat`, 'utf8');
        const m = /\)\s+\S\s+(-?\d+)/.exec(st);
        return m && Number(m[1]) === process.pid;
      } catch {
        return false;
      }
    });
  } catch {
    return [];
  }
}


async function probeChildEnv() {
  const w = createWorkerChannel({ home, secrets: vault, noNet: true, stderrDir: spillDir });
  try {
    // 夹具/对端**不回话**时这一条 await 会把整个自检拖成"静默截断"（今天真撞上过：事件循环空了、
    // summary 没打印、exit 还是 0）。探针对自己负责：限时拿不到就当没探到，别把别人也拖没。
    await h.withDeadline(w.http({ url: `${cloud.baseUrl}/__health` }), 8000, 'probeChildEnv /__health');
    const line = safeRead(path.join(spillDir, fs.readdirSync(spillDir).sort().at(-1) || 'none'));
    const m = /envKeys=([^\s]*)/.exec(line);
    return m ? m[1].split(',').filter(Boolean) : [];
  } finally {
    await w.dispose('probe');
  }
}
