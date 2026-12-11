// core ↔ worker 通道（§2.4 · M0-08 骨架 + M0-15 闭环）
// ────────────────────────────────────────────────────────────────────────────
// 这是**真**通道：`createWorkerChannel()` 会拉起 `media-worker.mjs` 子进程，走 stdio
// NDJSON 帧（Lane A 的替身把这段退化成了同进程函数调用，这里把它换回进程边界）。
//
// 出网唯一出口原则：core / provider 一侧**没有任何 `fetch`/`http` 直连路径**，所有字节
// 都从这里的 `http` / `download` / `multipart` / `sseOpen` 进 worker。规则表在**发帧之前**
// 判（`egress.mjs`），命中即 `EGRESS_DENIED` 且对端零命中。
//
// 凭据纪律：调用方只给 `authRef`（一次性 ticket）。ticket 的**验真在 core 侧**（本文件）：
// `req.id → authRef` 反查 + `(id, ticket)` 首见登记/再见即拒 + 未决 req 之外一律拒；
// 取值后写 tempDir 内 `wx`+`0600` 的一次性文件，`auth_grant` 只回 `fileRef`，worker 读完
// 即 `unlink`。明文回包（`headerValue`）只存在于 `authGrantMode:'ipc'` 调试档 —— 它是
// canary 正例对照用的，进产品路径一律 review 打回。
//
// 两条独立的判死口径（Lane C 实测，不许混算）：
//   ① 进程退出 → 走 exit 事件**即时** `WORKER_LOST` + 重放（不等心跳），随后按需重新拉起；
//   ② 心跳停滞 → `silence > hbMissLimit × hbIntervalMs` 才判（SIGSTOP 冻结的那一档）。
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawnManaged, ENV_WHITELIST } from './spawn.mjs';
import { CAPS, PROTOCOL_VERSION, REQUIRED_CAPS, createNdjsonParser, encodeFrame, frameSize, transportStageOf } from './protocol.mjs';
import { EgressGate, assertAllowedUrl } from './egress.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_WORKER = path.join(HERE, 'media-worker.mjs');

let seqCounter = 0;
const nextId = (prefix) => `${prefix}-${process.pid}-${++seqCounter}-${crypto.randomBytes(3).toString('hex')}`;

/**
 * 把 worker 帧里的错误**原样**包成 Error：IPC 码不翻译、相位不映射。
 *
 * 为什么不再产 `e.failure`：run 级 `failure.code/stage` 的唯一权威在
 * `../core/ipc_failure_map.mjs`（2026-12-04 lead 裁：撞表事件，worker 不许另立一张表，
 * 也不许 `?? 'BAD_SPEC'` 那种 fallthrough）。worker 只保证两件事 ——
 * **IPC 码原样带出**（`err.code` = `err.ipcCode` = 帧里的 `ERR_CODES` 词）与
 * **自己的传输相位另起字段**（`err.transportStage`，取值见 `protocol.mjs:TRANSPORT_STAGES`）；
 * 入账与 run 级词由 core 的 `core/ipc_ingest.mjs` 做，它读的就是 `err.code`。
 */
function codedError(frame, fallbackCode = 'BAD_RESPONSE') {
  const ipc = frame?.code || fallbackCode;
  const e = new Error(`${ipc}: ${frame?.detailRedacted || frame?.reason || 'worker 回错'}`);
  e.code = ipc; // IPC 相位词（core 入账口读它去查唯一权威表），不是 run 级 FailureCode
  e.ipcCode = ipc;
  e.transportStage = transportStageOf(frame?.stage);
  e.reqId = frame?.id;
  if (frame?.retryAfterMs != null) e.retryAfterMs = frame.retryAfterMs;
  return e;
}

/**
 * @param {object} opts
 * @param {{temp:string,logs?:string}} [opts.home]      至少给 temp（worker 唯一可写目录）
 * @param {string} [opts.tempDir]
 * @param {{consume?:(ticket:string)=>{headerName:string,headerValue:string,scheme?:string,placement?:string}, issue?:(ref:string,value:string)=>string}} [opts.secrets]
 * @param {boolean} [opts.noNet]                        断网守卫（非回环/非私网 → EGRESS_DENIED）
 * @param {{write:(level:string,text:string)=>void,file?:string}} [opts.logSink]
 * @param {boolean} [opts.redact]                       false = 负控：绕过脱敏串表直写
 * @param {boolean} [opts.leakCanaryIntoLog]            负控开关：把 __canary 原样落日志，证明 grep 不是空跑
 * @param {EgressGate} [opts.egress]
 * @param {number} [opts.hbIntervalMs]                  worker 心跳周期（判死口径 ② 的基数）
 * @param {number} [opts.hbMissLimit]                   连丢几拍判 WORKER_LOST
 * @param {number} [opts.cancelTimeoutMs]               cancel 的硬超时（到点本地强制结算）
 * @param {'fileRef'|'ipc'} [opts.authGrantMode]        ipc 是调试档（明文回包）
 * @param {boolean} [opts.ipcTap]                       线速取证（raw 帧，含 req 帧）——默认关
 * @param {boolean} [opts.ipcJournal]                   脱敏诊断面 ——默认关
 * @param {(info:object)=>void} [opts.onWorkerLost]
 * @param {()=>string} [opts.newId]                     帧 id 生成（provider 侧要稳定 id 时注入）
 */

/**
 * 漏 dispose 的兜底：把每个通道的"杀孩子"动作登记在这儿，进程退出前统一收一遍。
 * 判据 `收尾：没有残留子进程/僵尸` 抓的是结果，这里补的是原因 —— 用例在 await 中途抛/挂时
 * 没人调 dispose，孩子的 stdio 句柄就把父进程钉住（今天现场：收尾报残留 pid，父进程挂到硬看门狗 SIGKILL）。
 */
const LIVE_REAPERS = new Set();
let reaped = false;
function reapAll() {
  if (reaped) return;
  reaped = true;
  for (const f of LIVE_REAPERS) { try { f(); } catch { /* 已经没了 */ } }
}
process.once('exit', reapAll);
process.once('beforeExit', reapAll); // 循环都空了还想退出 ⇒ 再没有理由留着孩子
export function createWorkerChannel(opts = {}) {
  const home = opts.home || {};
  const tempDir = path.resolve(opts.tempDir || home.temp || os.tmpdir());
  fs.mkdirSync(tempDir, { recursive: true });
  const noNet = !!opts.noNet;
  const secrets = opts.secrets || {};
  const redactOn = opts.redact !== false;
  const authGrantMode = opts.authGrantMode === 'ipc' ? 'ipc' : 'fileRef';
  const hbIntervalMs = Number(opts.hbIntervalMs ?? 2000);
  const hbMissLimit = Number(opts.hbMissLimit ?? 3);
  const cancelTimeoutMs = Number(opts.cancelTimeoutMs ?? 400);
  const outputLimitBytes = Number(opts.outputLimitBytes ?? 2048);
  const workerEntry = opts.workerEntry || DEFAULT_WORKER;
  const pkgDir = opts.pkgDir || path.resolve(HERE, '..', '..');
  const gate = opts.egress || opts.gate || new EgressGate({ noNet, requireAllowlist: !!opts.requireAllowlist, audit: opts.audit });
  const maxFrameBytes = Number(opts.maxFrameBytes ?? 64 * 1024);

  // ── 诊断面（日志 / 帧捕获 / 审计）────────────────────────────────────
  const secretTable = new Set();
  const redact = (text) => {
    let s = String(text ?? '');
    for (const sec of secretTable) if (sec && s.includes(sec)) s = s.split(sec).join('«redacted»');
    return s;
  };
  const registerSecret = (s) => {
    if (typeof s === 'string' && s.length >= 6) {
      secretTable.add(s);
      handle?.registerSecret?.(s);
    }
  };
  const journal = []; // 内存环形（不落盘，除非 ipcJournal:true）
  const log = (level, text) => {
    const line = redactOn ? redact(text) : String(text ?? '');
    if (redactOn) {
      opts.logSink?.write?.(level, line);
    } else if (opts.logSink?.file) {
      // 负控专用：绕过脱敏串表，直接写文件 —— 用来证明 canary grep 真能抓到东西
      try {
        fs.appendFileSync(opts.logSink.file, `[worker:${level}] ${line}\n`);
      } catch { /* 落盘失败不许改变业务结论 */ }
    }
    journal.push({ at: Date.now(), level, text: line });
    if (journal.length > 5000) journal.shift();
    if (opts.verbose) process.stderr.write(`[channel:${level}] ${line}\n`);
  };

  // ── 子进程与帧路由 ───────────────────────────────────────────────────
  let handle = null;
  let hello = null;
  const reapMe = () => { try { handle?.kill?.('SIGKILL'); } catch { /* 没了就好 */ } };
  LIVE_REAPERS.add(reapMe);
  let dead = false;
  let disposing = false;
  let restartCount = 0;
  let pendingRestart = false; // 掉线后**按需**重拉也要计入 restartCount（只在 hello 成功后计，起不来的不算拉起过）
  let lastHbAt = 0;
  let lastHb = null;
  let hbTimer = null;
  const pending = new Map(); // id → {resolve, reject, op, authRef, startedAt, sse?}
  const cancelledIds = new Map(); // id → reason（重复 cancel 记为 no-op）
  const consumedTickets = new Set(); // (id,ticket) 首见登记、再见即拒
  const stats = { spawned: 0, requests: 0, authGrants: 0, authDenials: 0, workerLost: 0, denials: 0, spills: 0, respawns: [], lastLoss: null };

  function workerConfig() {
    const cfg = {
      tempDir,
      hbIntervalMs,
      maxFrameBytes,
      authGrantMode,
      responseCapBytes: opts.responseCapBytes ?? 32 * 1024 * 1024,
      requestTimeoutMs: opts.requestTimeoutMs ?? 30_000,
    };
    if (opts.ipcTap) cfg.ipcTap = `worker-ipc-tap.${process.pid}.${stats.spawned}.${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}.ndjson`;
    return cfg;
  }

  function onFrame(frame) {
    switch (frame?.frame) {
      case 'hello':
        hello = frame;
        return;
      case 'hb':
        lastHbAt = Date.now();
        lastHb = frame;
        return;
      case 'auth_acquire':
        return void answerAuth(frame);
      case 'ev': {
        const p = pending.get(frame.id);
        if (!p?.sse) return;
        if (frame.fileRef && frame.data === undefined) {
          try {
            frame.data = JSON.parse(fs.readFileSync(path.resolve(tempDir, frame.fileRef), 'utf8'));
          } catch { /* 读不到就留 null，由调用方判 */ }
        }
        p.sse.push(frame);
        return;
      }
      case 'resp': {
        const p = pending.get(frame.id);
        if (!p) return;
        pending.delete(frame.id);
        if (p.sse) p.sse.close();
        p.resolve(frame);
        return;
      }
      case 'err': {
        const p = pending.get(frame.id);
        if (!p) return;
        pending.delete(frame.id);
        const e = codedError(frame);
        if (p.sse) p.sse.fail(e);
        p.reject(e);
        return;
      }
      default:
        log('warn', `收到未知帧 ${String(frame?.frame)}`);
    }
  }

  function failPending(errObj) {
    for (const [id, p] of pending) {
      pending.delete(id);
      if (p.sse) p.sse.fail(errObj);
      p.reject(errObj);
    }
  }

  async function start(reason = 'first-use') {
    if (handle && !dead) return handle;
    hello = null;
    dead = false;
    let lostReported = false; // 两条判死口径只许记一次（停滞先判，随后真退出不再重复计）
    stats.spawned++;
    const stderrDir = path.resolve(opts.stderrDir || fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-media-worker-')));
    handle = (opts.spawn || spawnManaged)({
      argv: [process.execPath, workerEntry, JSON.stringify(workerConfig())],
      cwd: pkgDir,
      stdio: { stdin: 'pipe', stdout: 'pipe', stderr: { maxBytes: 1 << 20, spill: { maxBytes: 1 << 24 }, path: path.join(stderrDir, `worker-stderr.${stats.spawned}.spill.log`) } },
      graceMs: Number(opts.graceMs ?? 3000),
      // env 白名单：密钥一律不进子进程（实测 [HOME,LANG,PATH]）
      env: Object.fromEntries(ENV_WHITELIST.filter((k) => process.env[k] != null).map((k) => [k, process.env[k]])),
    });
    handle.onExit((code, signalName) => {
      const wasDisposing = disposing;
      dead = true;
      const lostAt = Date.now();
      if (hbTimer) clearInterval(hbTimer);
      hbTimer = null;
      if (wasDisposing || lostReported) return; // 正常收工 / 已由停滞口径判过：不再记第二次 WORKER_LOST
      stats.workerLost++;
      if (opts.restartOnLoss !== false) pendingRestart = true;
      const info = { pid: handle?.pid, code, signal: signalName, restartCount, detectedInMs: Date.now() - lostAt, reason: 'exit', restartable: !!opts.restartOnLoss !== false };
      stats.lastLoss = { at: Date.now(), ...info };
      stats.respawns.push({ at: Date.now(), pid: info.pid, restartCount });
      log('warn', `worker 退出 code=${code} signal=${signalName} → WORKER_LOST（即时判定，不等心跳）`);
      failPending(Object.assign(new Error(`WORKER_LOST: worker 进程已退出（code=${code} signal=${signalName}）`), { code: 'WORKER_LOST', stage: 'dispatch' }));
      handle = null;
      try {
        opts.onWorkerLost?.(info);
      } catch { /* 回调不许拖住收口 */ }
    });
    // 判死口径 ②：心跳停滞（进程活着但不回拍）
    if (hbIntervalMs > 0 && opts.hbMissLimit !== 0) {
      hbTimer = setInterval(() => {
        const staleForMs = Date.now() - lastHbAt;
        if (lastHbAt && staleForMs > hbIntervalMs * hbMissLimit) {
          // 判死口径 ②：进程还活着但不回拍。**当场对调用方可见** —— `alive` 立刻翻 false、
          // 在途请求立刻拿 WORKER_LOST(reason=heartbeat_stall)，不等 terminate 的 grace：
          // SIGSTOP 冻结的进程连 SIGTERM 都收不到，等它就变成 3 s 级的假滞后（实测 3.6 s）。
          clearInterval(hbTimer);
          hbTimer = null;
          lostReported = true;
          log('warn', `心跳停滞 ${staleForMs}ms > ${hbIntervalMs * hbMissLimit}ms（连丢 ${hbMissLimit} 拍）→ WORKER_LOST`);
          stats.workerLost++;
          stats.lastLoss = { at: Date.now(), reason: 'heartbeat_stall', staleForMs, pid: handle?.pid ?? null };
          if (opts.restartOnLoss !== false) pendingRestart = true;
          dead = true;
          const dying = handle;
          handle = null;
          failPending(Object.assign(new Error(`WORKER_LOST: 心跳停滞 ${staleForMs}ms（连丢 ${hbMissLimit} 拍）`), { code: 'WORKER_LOST', stage: 'dispatch', reason: 'heartbeat_stall' }));
          try {
            opts.onWorkerLost?.({ pid: dying?.pid ?? null, reason: 'heartbeat_stall', staleForMs, restartable: !!opts.restartOnLoss !== false });
          } catch { /* 同上 */ }
          try {
            dying?.terminate();
          } catch { /* 已收 */ }
        }
      }, Math.max(50, Math.floor(hbIntervalMs / 2)));
      hbTimer.unref?.();
    }
    handle.stdout.on('data', (chunk) => parser.feed(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    handle.stdin.on?.('error', () => {}); // 子进程先死时写 stdin 会 EPIPE，不该掀翻调用方

    // hello 闸门：版本 + 能力，缺能力即拒用（伪造 protocolVersion 也会走到这里被拒 + 重启）
    const got = await waitForHello(Number(opts.helloTimeoutMs ?? 5000));
    if (!got) {
      try {
        handle.terminate();
      } catch { /* 已收 */ }
      handle = null;
      dead = true;
      throw Object.assign(new Error('WORKER_LOST: worker 未按时回 hello'), { code: 'WORKER_LOST', stage: 'dispatch' });
    }
    if (got.protocolVersion !== PROTOCOL_VERSION) {
      try {
        handle.terminate();
      } catch { /* 已收 */ }
      handle = null;
      dead = true;
      throw Object.assign(new Error(`BAD_RESPONSE: worker protocolVersion=${got.protocolVersion} 与 ${PROTOCOL_VERSION} 不符`), { code: 'BAD_RESPONSE', ipcCode: 'BAD_RESPONSE', transportStage: 'dispatch' });
    }
    const missing = REQUIRED_CAPS.filter((c) => !(got.caps || []).includes(c));
    if (missing.length) {
      try {
        handle.terminate();
      } catch { /* 已收 */ }
      handle = null;
      dead = true;
      throw Object.assign(new Error(`BAD_RESPONSE: worker 缺能力 ${missing.join(',')}（REQUIRED_CAPS=${REQUIRED_CAPS.join(',')}）`), { code: 'BAD_RESPONSE', ipcCode: 'BAD_RESPONSE', transportStage: 'dispatch' });
    }
    lastHbAt = Date.now();
    if (pendingRestart) {
      pendingRestart = false;
      restartCount++;
      stats.respawns.push({ at: Date.now(), pid: got.pid, restartCount, reason });
    }
    log('info', `worker 就绪 pid=${got.pid} caps=${(got.caps || []).join(',')} implemented=${(got.implemented || []).join(',')} spawnReason=${reason} restart=${restartCount}`);
    return handle;
  }

  function waitForHello(timeoutMs) {
    return new Promise((resolve) => {
      const t0 = Date.now();
      const timer = setInterval(() => {
        if (hello) {
          clearInterval(timer);
          clearTimeout(deadline);
          return resolve(hello);
        }
        if (dead || Date.now() - t0 > timeoutMs) {
          clearInterval(timer);
          resolve(null);
        }
      }, 5);
      // ── 教训（lead 2026-12-04 转 core）：真在等的 await 不许 unref，后台心跳那种才该 unref ──
      // 这两支定时器原先都 .unref() 了。unref 过的定时器"不算活"，于是孩子不回 hello 时：
      // await 永远不结算（没人 resolve）+ 事件循环认为没活干 ⇒ 进程体面散场、**exit 0**。
      // 现场就是自检"打印 25 条就散场、退出码还是 0"，谁扫一眼都记成通过，潜伏了 24 分钟。
      // 规则：会决定某个 await 命运的定时器必须 ref'd（让它到点必须结算）；
      // 只有那种"没人等它、纯粹后台打点"的定时器（心跳 hbTimer、cancel 兜底）才 unref。
      const deadline = setTimeout(() => {
        clearInterval(timer);
        resolve(null);
      }, timeoutMs + 50);
    });
  }

  const parser = createNdjsonParser({
    maxBytes: maxFrameBytes,
    onFrame,
    onMalformed: (e) => log('error', `帧被拒：${e.message}`),
  });

  function sendFrame(frame) {
    if (!handle || dead) throw Object.assign(new Error('WORKER_LOST: worker 未运行'), { code: 'WORKER_LOST', stage: 'dispatch' });
    const buf = encodeFrame(frame, maxFrameBytes);
    handle.stdin.write(buf);
  }

  /** 发一条 req，返回等待 resp/err 的 promise（worker 侧的 id 由我们分配，取消才找得到）。 */
  async function request(op, reqFields, { authRef } = {}) {
    await start();
    const id = reqFields.id || nextId(op);
    const url = reqFields.url;
    if (url) {
      assertAllowedUrl(url, { noNet }); // 断网机检
      const verdict = gate.evaluate(url, reqFields.method || (op === 'download' ? 'GET' : 'GET'));
      if (!verdict.allow) {
        stats.denials++;
        log('warn', `发帧前被规则表拒：${verdict.rule} ${op} ${url}`);
        throw Object.assign(new Error(`EGRESS_DENIED: ${verdict.rule}`), { code: 'EGRESS_DENIED', rule: verdict.rule, stage: 'dispatch', reqId: id });
      }
    }
    const frame = { frame: 'req', id, op, ...stripUndefined(reqFields) };
    if (authRef) frame.authRef = authRef;
    if (reqFields.idemKey) frame.idemKey = reqFields.idemKey; // §2.4 回填第 11 条：显式字段，不借头传
    if (frame.traceId === undefined) frame.traceId = reqFields.traceId || opts.traceId;
    stats.requests++;
    return await new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject, op, authRef: authRef ?? null, startedAt: Date.now() });
      try {
        sendFrame(frame);
      } catch (e) {
        pending.delete(id);
        reject(e);
      }
    });
  }

  /** `auth_acquire` 的 core 侧应答：验真 → 取値 → fileRef 交付。 */
  function answerAuth(frame) {
    const deny = (reason) => {
      stats.authDenials++;
      log('warn', `auth_grant 拒：id=${frame.id} reason=${reason}`);
      try {
        sendFrame({ frame: 'auth_grant', id: frame.id, ok: false, code: 'AUTH_DENIED', reason });
      } catch { /* worker 可能已经没了 */ }
    };
    const p = pending.get(frame.id);
    if (!p) return deny('unknown-request'); // 未决 req 之外一律拒
    if (!p.authRef) return deny('ref-unknown'); // 这条 req 根本没要鉴权
    if (frame.authRef !== p.authRef) return deny('ref-mismatch');
    // 单次消费：worker 侧的 nonce 只用来防重放，**取值的键是 core 自己发的 authRef**
    // （Lane C 回填第 4 条的口径：ticket 由 worker 生成 → core 用 `req.id → authRef` 反查闭环）
    const key = `${frame.id}|${frame.ticket}`;
    if (consumedTickets.has(key)) return deny('ticket-consumed');
    consumedTickets.add(key);
    let grant;
    try {
      grant = secrets.consume?.(p.authRef) ?? (() => {
        throw new Error('secrets.consume 不可用');
      })();
    } catch (e) {
      return deny(`ref-unknown(${redact(e?.message || e)})`);
    }
    if (!grant?.headerName || typeof grant.headerValue !== 'string' || !grant.headerValue.length) return deny('ref-unknown');
    registerSecret(grant.headerValue);
    stats.authGrants++;
    if (authGrantMode === 'ipc') {
      // 调试档：明文回包 —— 它会让 grant 帧本身成为泄漏面，产品路径一律 review 打回
      log('debug', `auth_grant(ipc 调试档) id=${frame.id} → ${grant.headerName}: ***（明文只在本帧，判据正控用）`);
      try {
        sendFrame({ frame: 'auth_grant', id: frame.id, ok: true, headerName: grant.headerName, headerValue: grant.headerValue, scheme: grant.scheme, placement: grant.placement || 'header' });
      } catch { /* 已收 */ }
      return;
    }
    let fileRef;
    try {
      const abs = path.join(tempDir, `auth-${frame.id}-${crypto.randomBytes(4).toString('hex')}.token`);
      const fd = fs.openSync(abs, 'wx', 0o600); // 一次性：0600 + 独占创建
      try {
        fs.writeSync(fd, grant.headerValue);
      } finally {
        fs.closeSync(fd);
      }
      fileRef = path.relative(tempDir, abs);
    } catch (e) {
      return deny(`grant-file-${redact(e?.message || e)}`);
    }
    log('info', `auth_acquire ref=${frame.authRef} → ${grant.headerName}: ***（值走 fileRef，不进日志不进帧）`);
    try {
      sendFrame({ frame: 'auth_grant', id: frame.id, ok: true, headerName: grant.headerName, scheme: grant.scheme, placement: grant.placement || 'header', fileRef });
    } catch { /* 已收 */ }
  }

  const stripUndefined = (o) => Object.fromEntries(Object.entries(o || {}).filter(([, v]) => v !== undefined));

  // ── 四个 op ──────────────────────────────────────────────────────────
  async function http(opts2 = {}) {
    const id = opts2.id || nextId('http');
    // 2026-12-11 修复（svg 提交 FrameTooLarge 3664023 B）：请求体（参考图 base64 data-url 量级 MB）
    // 超 64KB 帧上限 ⇒ 按 §2.4 纪律走 fileRef：落盘 tempDir 传 bodyFile（worker 侧 resolveInTemp
    // 已读，与 auth fileRef 同口径；响应侧 fileRef 重建本就在，补请求侧对称）。
    let bodyJson = opts2.bodyJson;
    let bodyFile = opts2.bodyFile;
    if (bodyJson !== undefined) {
      const raw = typeof bodyJson === 'string' ? bodyJson : JSON.stringify(bodyJson);
      if (Buffer.byteLength(raw, 'utf8') > maxFrameBytes - 4096) {
        const abs = path.join(tempDir, `req-${id}-${crypto.randomBytes(4).toString('hex')}.body`);
        fs.writeFileSync(abs, raw, 'utf8');
        bodyFile = path.relative(tempDir, abs);
        bodyJson = undefined;
        // worker buildBody 对 bodyFile 默认 octet-stream ⇒ JSON 端点 hang up（活体：socket hang up）。
        // offload 时显式带上调用方形态的 content-type（bodyJson 序列化体 ⇒ application/json）。
        if (typeof bodyJson === 'undefined' && opts2.bodyJson !== undefined && typeof opts2.bodyJson !== 'string') {
          opts2.headers = { ...(opts2.headers || {}), 'content-type': 'application/json' };
        }
      }
    }
    const frame = await request('http', {
      id, method: opts2.method || (bodyJson !== undefined || bodyFile ? 'POST' : 'GET'),
      url: opts2.url, headers: opts2.headers, bodyJson, bodyFile,
      timeoutMs: opts2.timeoutMs, deadline: opts2.deadline, idemKey: opts2.idemKey, authKind: opts2.authKind, traceId: opts2.traceId,
    }, { authRef: opts2.authRef });
    // 负控专用：泄漏 canary 到日志，证明「grep 0 命中」不是空跑（判据的 anti-vacuity）
    if (opts2.leakCanaryIntoLog || (opts.leakCanaryIntoLog && Object.prototype.hasOwnProperty.call(opts2, '__canary'))) {
      log('warn', `leaking canary for negative control: ${opts2.__canary}`);
    }
    let json = frame.json;
    let payloadBytes = frame.bytes ?? 0;
    if (json === undefined && frame.fileRef) {
      const abs = path.resolve(tempDir, frame.fileRef);
      stats.spills++;
      try {
        const buf = fs.readFileSync(abs);
        payloadBytes = buf.length;
        const parsed = JSON.parse(buf.toString('utf8'));
        json = parsed;
      } catch {
        json = null;
      }
    }
    return {
      id: opts2.id ?? id, ok: true, status: frame.status, headers: frame.headers || {},
      json, bytes: payloadBytes, timing: frame.timing,
      frame: frame.json !== undefined ? { json: frame.json } : { fileRef: frame.fileRef, sha256: frame.sha256, size: payloadBytes },
    };
  }

  async function download(opts2 = {}) {
    // §2.4 要求 `req{op:'download'}` 自带 maxBytes；调用方漏给时**不留空**：按通道上限兜底
    // 并记一行 warn（越界照样 MAX_BYTES_EXCEEDED），既不静默放开上限，也不把判据卡在参数上。
    const maxBytes = Number.isFinite(opts2.maxBytes) && opts2.maxBytes > 0
      ? opts2.maxBytes
      : (opts2.maxBytesDefault ?? opts.responseCapBytes ?? 32 * 1024 * 1024);
    if (!Number.isFinite(opts2.maxBytes)) log('warn', `download ${opts2.id || opts2.url} 未声明 maxBytes → 按通道上限 ${maxBytes} B 兜底（不是放开上限）`);
    const frame = await request('download', {
      id: opts2.id, url: opts2.url, headers: opts2.headers, maxBytes,
      expectedSha256: opts2.expectedSha256, timeoutMs: opts2.timeoutMs, deadline: opts2.deadline,
      idemKey: opts2.idemKey, authKind: opts2.authKind, dest: 'temp', traceId: opts2.traceId,
    }, { authRef: opts2.authRef });
    const abs = path.resolve(tempDir, frame.fileRef);
    if (!fs.existsSync(abs)) throw Object.assign(new Error('HASH_MISMATCH: worker 回的文件不在盘上'), { code: 'HASH_MISMATCH' });
    // core 独立读盘复算一次落盘 hash（§3.2-3），不信 worker 自报
    const hash = crypto.createHash('sha256');
    const fd = fs.openSync(abs, 'r');
    let bytes = 0;
    try {
      const buf = Buffer.alloc(1 << 16);
      for (;;) {
        const n = fs.readSync(fd, buf, 0, buf.length, null);
        if (n <= 0) break;
        bytes += n;
        hash.update(buf.subarray(0, n));
      }
    } finally {
      fs.closeSync(fd);
    }
    const sha256 = hash.digest('hex');
    if (sha256 !== frame.sha256) {
      fs.rmSync(abs, { force: true });
      throw Object.assign(new Error('HASH_MISMATCH: 落盘复算与线流不符（残档已删）'), { code: 'HASH_MISMATCH' });
    }
    if (opts2.expectedSha256 && sha256 !== opts2.expectedSha256) {
      fs.rmSync(abs, { force: true });
      throw Object.assign(new Error('HASH_MISMATCH: expectedSha256 不符（残档已删）'), { code: 'HASH_MISMATCH' });
    }
    return {
      id: opts2.id ?? frame.id, path: abs, fileRef: frame.fileRef, bytes,
      sha256, contentType: frame.contentType ?? frame.headers?.['content-type'] ?? null, timing: frame.timing,
    };
  }

  async function multipart(opts2 = {}) {
    const id = opts2.id || nextId('multipart');
    let filePath = opts2.file?.path;
    if (!filePath && opts2.file?.bytes) {
      filePath = path.join(tempDir, `mp-${id}-${crypto.randomBytes(3).toString('hex')}.bin`);
      const fd = fs.openSync(filePath, 'wx', 0o600);
      try {
        fs.writeSync(fd, Buffer.isBuffer(opts2.file.bytes) ? opts2.file.bytes : Buffer.from(opts2.file.bytes));
      } finally {
        fs.closeSync(fd);
      }
    }
    // 调用方用法错（不是 IPC 事件）：**不带 code** —— core 的入账口明写"code==null ⇒ 不是 IPC 错，不归它记账"。
    // 给它安个 run 级词（以前是 BAD_SPEC）等于让 worker 替 core 决定 failure.code。
    if (!filePath) throw Object.assign(new Error('multipart 需要 file.bytes 或 file.path（用法错，不是传输事件）'), { name: 'ApiUsageError' });
    const boundary = opts2.boundary || `----dshmedia${crypto.randomBytes(8).toString('hex')}`;
    const frame = await request('multipart', {
      id, method: opts2.method || 'POST', url: opts2.url, headers: opts2.headers,
      multipart: {
        fileField: opts2.file?.field || 'file',
        filePath: path.relative(tempDir, filePath),
        filename: opts2.file?.filename || path.basename(filePath),
        contentType: opts2.file?.contentType || 'application/octet-stream',
        fields: opts2.fields || {},
        boundary,
      },
      timeoutMs: opts2.timeoutMs, deadline: opts2.deadline, idemKey: opts2.idemKey, authKind: opts2.authKind, traceId: opts2.traceId,
    }, { authRef: opts2.authRef });
    return { id: opts2.id ?? id, status: frame.status, headers: frame.headers || {}, json: frame.json ?? null, bytes: frame.bytes ?? 0, timing: frame.timing };
  }

  /** 长连接：逐事件产出 `{seq,kind,cursor,data}`；服务端断流抛错，由 provider/core 带 cursor 续传。 */
  async function* sseOpen(opts2 = {}) {
    const id = opts2.id || nextId('sse');
    await start();
    const url = opts2.url;
    assertAllowedUrl(url, { noNet });
    const verdict = gate.evaluate(url, 'GET');
    if (!verdict.allow) {
      stats.denials++;
      throw Object.assign(new Error(`EGRESS_DENIED: ${verdict.rule}`), { code: 'EGRESS_DENIED', rule: verdict.rule, stage: 'dispatch' });
    }
    const queue = [];
    let done = false;
    let failure = null;
    let notify = null;
    const sse = {
      push: (f) => {
        queue.push(f);
        notify?.();
      },
      close: () => {
        done = true;
        notify?.();
      },
      fail: (e) => {
        failure = e;
        done = true;
        notify?.();
      },
    };
    pending.set(id, {
      resolve: (f) => {
        sse.final = f;
        sse.close();
      },
      reject: (e) => sse.fail(e),
      op: 'sse_open',
      authRef: opts2.authRef ?? null,
      startedAt: Date.now(),
      sse,
    });
    const frame = {
      frame: 'req', id, op: 'sse_open', url,
      headers: { accept: 'text/event-stream', ...stripUndefined(opts2.headers || {}) },
      cursor: opts2.cursor, lastEventId: opts2.lastEventId, traceId: opts2.traceId ?? opts.traceId,
    };
    if (opts2.authRef) frame.authRef = opts2.authRef;
    if (opts2.idemKey) frame.idemKey = opts2.idemKey;
    stats.requests++;
    try {
      sendFrame(frame);
    } catch (e) {
      pending.delete(id);
      throw e;
    }
    try {
      for (;;) {
        while (queue.length) {
          const f = queue.shift();
          yield { id: `ev-${f.seq}`, seq: f.seq, kind: f.kind, cursor: f.cursor, data: f.data ?? null, fileRef: f.fileRef };
        }
        if (done) break;
        await new Promise((resolve) => {
          notify = resolve;
        });
        notify = null;
      }
      if (failure) throw failure;
    } finally {
      pending.delete(id);
    }
  }

  // ── 取消：硬超时 + 幂等（§2.4 实现约束）──────────────────────────────
  async function cancel(id, reason = 'cancel') {
    const t0 = Date.now();
    if (!handle || dead) return { applied: false, id, reason, note: 'worker 未运行', duplicate: false, forced: false, tookMs: 0 };
    if (cancelledIds.has(id)) return { applied: true, id, reason: cancelledIds.get(id), duplicate: true, settledWith: 'already_cancelled', forced: false, tookMs: 0 };
    const p = pending.get(id);
    if (!p) return { applied: false, id, reason, note: `no inflight ${id}`, duplicate: false, forced: false, tookMs: Date.now() - t0 };
    cancelledIds.set(id, reason);
    try {
      sendFrame({ frame: 'cancel', id, reason });
    } catch (e) {
      return { applied: false, id, reason, note: String(e?.message || e), duplicate: false, forced: false, tookMs: Date.now() - t0 };
    }
    // 硬超时兜底：worker 被 SIGSTOP 卡死时，owner 的 teardown 永不等待它
    const settled = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve('forced'), cancelTimeoutMs);
      timer.unref?.();
      const origResolve = p.resolve;
      const origReject = p.reject;
      p.resolve = (v) => {
        clearTimeout(timer);
        origResolve(v);
        resolve('settled');
      };
      p.reject = (e) => {
        clearTimeout(timer);
        origReject(e);
        resolve(e?.code === 'ABORTED' ? 'aborted' : 'settled');
      };
    });
    const out = {
      applied: true, id, reason,
      settledWith: settled === 'forced' ? 'forced_settlement' : settled,
      tookMs: Date.now() - t0, duplicate: false,
      forced: settled === 'forced',
    };
    if (out.forced) {
      log('warn', `cancel ${id} 在 ${cancelTimeoutMs} ms 内没等到 ABORTED → 本地强制结算（teardown 不被拖住）`);
      pending.delete(id);
    }
    return out;
  }

  async function cancelAll(reason = 'shutdown') {
    if (!handle || dead) return { applied: false, drained: 0, note: 'worker 未运行' };
    const id = nextId('cancel_all');
    const waiter = new Promise((resolve, reject) => pending.set(id, { resolve, reject, op: 'cancel_all', startedAt: Date.now() }));
    try {
      sendFrame({ frame: 'cancel_all', id, reason });
    } catch (e) {
      pending.delete(id);
      return { applied: false, drained: 0, note: String(e?.message || e) };
    }
    // disposer 拿到 drained 那帧才继续收进程
    const frame = await Promise.race([waiter, new Promise((resolve) => {
      const t = setTimeout(() => resolve({ drained: null, note: 'ack 超时（硬超时兜底）' }), cancelTimeoutMs * 2);
      t.unref?.();
    })]);
    return { applied: true, drained: frame?.drained ?? null, reason };
  }

  /** worker 侧 authAcquire 的等价面：只吃 ticket，返回拼好的头（值只在本函数内存在）。 */
  function authAcquire(ticket) {
    const g = secrets.consume?.(ticket);
    if (!g?.headerName || typeof g.headerValue !== 'string') {
      throw Object.assign(new Error('AUTH_DENIED: ticket 换不出鉴权头'), { code: 'AUTH_DENIED' });
    }
    registerSecret(g.headerValue);
    log('info', `auth_acquire ref=${String(ticket).slice(0, 8)}… → ${g.headerName}: ***（值不进日志）`);
    return { headerName: g.headerName, headerValue: g.headerValue, scheme: g.scheme, placement: g.placement || 'header' };
  }

  async function dispose(reason = 'dispose') {
    LIVE_REAPERS.delete(reapMe);
    if (!handle || dead) {
      disposing = false;
      return { disposed: true, drained: 0, note: '未运行' };
    }
    disposing = true;
    const ack = await cancelAll(reason);
    try {
      handle.stdin?.end?.(); // 触发 worker 的 stdin-EOF 看门狗
    } catch { /* 已断 */ }
    handle.terminate();
    const rangeEmpty = await handle.waitForExit().catch(() => false);
    const outcome = await handle.done.catch(() => ({ exitCode: null, signal: null }));
    handle = null;
    dead = true;
    if (hbTimer) clearInterval(hbTimer);
    hbTimer = null;
    log('info', `worker 收工 reason=${reason} drained=${ack.drained} exit=${outcome.exitCode}/${outcome.signal} 托管范围为空=${rangeEmpty}`);
    return { disposed: true, drained: ack.drained, exitCode: outcome.exitCode, signal: outcome.signal, rangeEmpty };
  }

  async function restart(reason = 'manual') {
    await dispose(`restart:${reason}`);
    restartCount++;
    dead = false;
    handle = null;
    lastHbAt = 0;
    cancelledIds.clear();
    return start(`restart:${reason}`);
  }

  return {
    http, download, multipart, sseOpen, cancel, cancelAll, authAcquire, dispose, restart,
    /** 最后一次心跳（判死口径 ② 的观测量）。 */
    hb: () => lastHb || { pid: handle?.pid ?? null, rss: null, activeRequests: pending.size, lastTickAt: lastHbAt || null, queueDepth: pending.size },
    inflightCount: () => pending.size,
    /** 宿主 registry 不执行 outputLimitBytes（Spike A 实测）→ 截断在我们自己这层做。 */
    boundedPayload(obj, limit = outputLimitBytes) {
      const json = JSON.stringify(obj);
      if (Buffer.byteLength(json, 'utf8') <= limit) return { value: obj, truncated: false, bytes: Buffer.byteLength(json, 'utf8') };
      const dest = path.join(tempDir, `out-${nextId('lim')}.json`);
      fs.writeFileSync(dest, json, { mode: 0o600 });
      const preview = json.slice(0, 256);
      return {
        summary: { bytes: Buffer.byteLength(json, 'utf8'), keys: Object.keys(obj || {}).slice(0, 20) },
        preview,
        fileRef: path.relative(tempDir, dest),
        truncated: true,
        truncatedBy: 'core.outputLimitBytes',
      };
    },
    stats: () => ({ ...stats, hello, inflight: pending.size, alive: !!handle && !dead, restartCount, authGrantMode, tempDir, gateLog: gate.log?.slice(-20) || [] }),
    /** 诊断面快照（canary grep 的采集口径之一）。 */
    journalText: () => journal.map((j) => `[${j.level}] ${j.text}`).join('\n'),
    egressAudit: () => (gate.log || []).slice(),
    registerSecret,
    get tempDir() {
      return tempDir;
    },
  };
}

export { EgressGate, assertAllowedUrl, CAPS, PROTOCOL_VERSION, REQUIRED_CAPS, frameSize };
