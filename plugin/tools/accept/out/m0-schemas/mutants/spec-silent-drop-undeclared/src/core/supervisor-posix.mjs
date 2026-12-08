// POSIX supervisor（Lane C 整组托管的 Linux 侧落地，2026-12-07）。
// ────────────────────────────────────────────────────────────────────────────
// fleet.mjs lifecycle 的 supervisor 契约：`{start, stop, restart, readAt, status?}`。
// 本文件实现 POSIX 侧：
//
//   · start：spawn 子进程（detached ⇒ 独立进程组，kill 整组不误伤 dsh 本体），
//     stdout/stderr 落 logDir 文件；轮询 readyProbe（HTTP GET，expect 按
//     `json.<字段路径>` 取值判定，与 fleet status 同一口径）到 ready 或超时。
//   · stop：kill 整组（SIGTERM ⇒ 宽限 ⇒ SIGKILL），进程组级终止——不是单 PID，
//     是 spawn 时的整个组（detached 后 pgid=child.pid）。
//   · restart：stop ⇒ start。
//   · readAt：从日志文件 offset 续读（禁整读——fleet logs 的纪律，本实现同款）。
//   · status：进程活着 ⇒ 'running'（带 pid），不在 ⇒ 'stopped'。
//
// 纪律：
//   · 不起 shell（command 是数组/字符串，args 单独传——不拼串，注入面为零）。
//   · 日志文件在 logDir（home/logs/），不污染工作目录。
//   · readyProbe 的 HTTP 探测走 kernel.egress（出网唯一出口），不裸 fetch。
//   · 已跑着的进程不重复 start（幂等：探一下 readyProbe，ready 就直接回）。
'use strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_READY_PROBE = { path: '/', expect: 'json.status', timeoutMs: 10_000 };
const KILL_GRACE_MS = 5_000;
const START_POLL_MS = 500;

/** `json.<a>.<b>` 路径取 JSON 值（与 fleet.mjs expectReady 同口径）。 */
function pickPath(obj, expr) {
  const parts = String(expr).replace(/^json\./, '').split('.').filter(Boolean);
  let cur = obj;
  for (const p of parts) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = cur[p];
  }
  return cur;
}

/** 就绪判定：status 200 且 expect 路径有值 ⇒ ready（与 fleet status 的 degraded 分开）。 */
function isReady(probe, statusNo, json) {
  if (statusNo !== 200) return false;
  const v = pickPath(json, probe.expect || DEFAULT_READY_PROBE.expect);
  return v !== undefined && v !== null;
}

export function createPosixSupervisor({ kernel, log = () => {}, logDir = null } = {}) {
  if (!kernel) throw new Error('createPosixSupervisor 需要 kernel（egress/clock）');
  const egressHttp = kernel.egress?.http;
  if (!egressHttp) throw new Error('createPosixSupervisor 需要 kernel.egress.http（出网唯一出口）');
  const logs = logDir || path.join(kernel.home?.workspace || process.cwd(), 'logs');
  const procs = new Map(); // name → {pid, pgid, logFile, logOffset, startedAt}
  const logf = (l, m) => log(l, `supervisor: ${m}`);

  const logFileFor = (name) => path.join(logs, `${name.replace(/[^a-zA-Z0-9_-]/g, '_')}.log`);

  /** readyProbe HTTP 探测（走 egress，不裸 fetch）。 */
  async function probeReady(rec) {
    const probe = rec.launch?.readyProbe || DEFAULT_READY_PROBE;
    const url = `${String(rec.endpoint).replace(/\/+$/, '')}${probe.path || '/'}`;
    try {
      const r = await egressHttp({ url, method: 'GET', headers: { accept: 'application/json' }, timeoutMs: probe.timeoutMs || 10_000, traceId: `supervisor:${rec.name}` });
      const statusNo = Number(r?.status ?? 0);
      let json = r?.json ?? null;
      if (json == null && typeof r?.body === 'string') { try { json = JSON.parse(r.body); } catch { json = null; } }
      return { statusNo, json, ready: isReady(probe, statusNo, json) };
    } catch (e) {
      return { statusNo: 0, json: null, ready: false, error: String(e?.message || e) };
    }
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function start(rec) {
    const name = rec.name;
    const launch = rec.launch || {};
    const command = launch.command;
    if (!command || typeof command !== 'string') throw new Error(`supervisor.start(${name}): launch.command 缺席`);
    // 幂等：已经在跑且 ready ⇒ 直接回（不重复 spawn）。
    const existing = procs.get(name);
    if (existing) {
      const pr = await probeReady(rec);
      if (pr.ready) return { service: name, op: 'start', alreadyRunning: true, pid: existing.pid };
    }
    fs.mkdirSync(logs, { recursive: true });
    const logFile = logFileFor(name);
    const args = Array.isArray(launch.args) ? launch.args : [];
    const env = { ...process.env, ...(launch.env && typeof launch.env === 'object' ? launch.env : {}) };
    const child = spawn(command, args, {
      cwd: launch.cwd || undefined,
      env,
      detached: true, // 独立进程组 ⇒ kill(-pgid) 整组终止
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.unref();
    const logStream = fs.createWriteStream(logFile, { flags: 'a' });
    child.stdout.pipe(logStream);
    child.stderr.pipe(logStream);
    procs.set(name, { pid: child.pid, pgid: child.pid, logFile, logOffset: 0, startedAt: kernel.clock() });
    logf('info', `start(${name}): spawned pid=${child.pid} cmd=${command} ${args.join(' ')}`);
    // 轮询 readyProbe 到 ready 或超时。
    const probe = launch.readyProbe || DEFAULT_READY_PROBE;
    const deadline = kernel.clock() + (probe.timeoutMs || 60_000);
    let last = null;
    while (kernel.clock() < deadline) {
      await sleep(START_POLL_MS);
      if (child.exitCode != null) {
        procs.delete(name);
        throw new Error(`supervisor.start(${name}): 进程在就绪前退出（exitCode=${child.exitCode}），日志 ${logFile}`);
      }
      last = await probeReady(rec);
      if (last.ready) {
        logf('info', `start(${name}): ready（probe ${probe.path} ⇒ ${probe.expect}）`);
        return { service: name, op: 'start', pid: child.pid, ready: true };
      }
    }
    // 超时：进程留着（可能只是慢），如实报 timeout——不擅自杀（用户可能想等）。
    logf('warn', `start(${name}): readyProbe 超时 ${probe.timeoutMs}ms（进程 pid=${child.pid} 留着，不擅自杀）`);
    return { service: name, op: 'start', pid: child.pid, ready: false, timeout: true };
  }

  async function stop(rec) {
    const name = rec.name;
    const p = procs.get(name);
    if (!p) return { service: name, op: 'stop', alreadyStopped: true };
    try {
      process.kill(-p.pgid, 'SIGTERM'); // 整组终止（detached ⇒ pgid=pid）
    } catch (e) {
      if (e.code === 'ESRCH') { procs.delete(name); return { service: name, op: 'stop', alreadyStopped: true }; }
      throw e;
    }
    // 宽限后 SIGKILL。
    const deadline = kernel.clock() + KILL_GRACE_MS;
    while (kernel.clock() < deadline) {
      await sleep(200);
      try { process.kill(-p.pgid, 0); } catch { procs.delete(name); return { service: name, op: 'stop', pid: p.pid, killed: true }; }
    }
    try { process.kill(-p.pgid, 'SIGKILL'); } catch { /* 已死 */ }
    procs.delete(name);
    logf('info', `stop(${name}): 整组终止（pgid=${p.pgid}）`);
    return { service: name, op: 'stop', pid: p.pid, killed: true, forced: true };
  }

  async function restart(rec) {
    const name = rec.name;
    await stop(rec);
    return start(rec);
  }

  /** 日志续读（禁整读——fleet logs 同款纪律）：从 offset 读到 maxBytes。 */
  async function readAt(rec, fromOffset, maxBytes = 64 * 1024) {
    const name = rec.name;
    const logFile = logFileFor(name);
    if (!fs.existsSync(logFile)) return { text: '', nextOffset: Number(fromOffset) || 0, bytes: 0, truncated: false, note: '日志文件不存在（进程可能从未启动或日志被清）' };
    const offset = Number.isInteger(fromOffset) && fromOffset >= 0 ? fromOffset : 0;
    const stat = fs.statSync(logFile);
    if (offset >= stat.size) return { text: '', nextOffset: offset, bytes: 0, truncated: false };
    const buf = Buffer.alloc(Math.min(maxBytes, stat.size - offset));
    const fd = fs.openSync(logFile, 'r');
    try {
      const bytesRead = fs.readSync(fd, buf, 0, buf.length, offset);
      const text = buf.subarray(0, bytesRead).toString('utf8');
      const truncated = bytesRead >= maxBytes && offset + bytesRead < stat.size;
      return { text, nextOffset: offset + bytesRead, bytes: bytesRead, truncated };
    } finally {
      fs.closeSync(fd);
    }
  }

  /** 进程状态（不探 HTTP——纯进程面）：活着 ⇒ running（带 pid），不在 ⇒ stopped。 */
  function status(rec) {
    const p = procs.get(rec.name);
    if (!p) return { service: rec.name, state: 'stopped' };
    try { process.kill(p.pid, 0); return { service: rec.name, state: 'running', pid: p.pid }; }
    catch { procs.delete(rec.name); return { service: rec.name, state: 'stopped' }; }
  }

  return { start, stop, restart, readAt, status };
}