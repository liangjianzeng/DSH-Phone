// `ctx.subprocess.spawn` 的产品化替身（§2.4 进程形态 · M0-15）
// ────────────────────────────────────────────────────────────────────────────
// 与真宿主的 Subprocess 契约同形（argv / cwd / stdio{stdin,stdout,stderr} / graceMs / env
// 白名单 + handle.terminate() / waitForExit() / collected.stderr.readFrom()），这样真宿主
// 落地时是**换实现**而不是重写：`terminate()` 应当直接委托给宿主托管范围
// （Linux cgroup scope `linux-scope`；Windows Job Object `launchWindowsJob`/`probeWindowsJob`）。
//
// ⚠️ **平台边界（如实写，不许写成已完成）**：本文件只在 **POSIX** 上实测过 ——
// 「整组托管」= `detached:true` + 进程组信号（SIGTERM → graceMs → SIGKILL）。
// **Windows Job Object 一行都没跑过（未实测）**：Job handle 由 `dsh-subprocess-local` 的
// runner 独占，必须**先 `probeWindowsJob()` 探能力再用**；两个已知坑（lead 2026-12-03 记录）：
//   ① `Start-Process` 起的子进程会被 sshd 连带杀死 —— 要脱会话得走计划任务，禁止自拼；
//   ② 计划任务默认 CWD 是 `C:\Windows\System32` —— `cwd` 与相对路径必须显式给全。
// 因此这里 `processGroup` 只在 `process.platform !== 'win32'` 下宣称生效，Windows 分支
// 明确回 `containment:'unverified'`，不做"已整组托管"的断言。
'use strict';

import { spawn as nodeSpawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const SIGNAL_FLOOR_MS = 250;
/** §2.4 实测的 env 白名单（worker 不读 env 里的密钥；这里是唯一给出去的那几个）。 */
export const ENV_WHITELIST = ['HOME', 'LANG', 'PATH'];

function isPosix() {
  return process.platform !== 'win32';
}

/** `/proc` 读进程组成员（POSIX）；读不到就报空数组，**不猜**。 */
export function processGroupMembers(pid) {
  if (!isPosix()) return [];
  try {
    const dir = `/proc/${pid}/task`;
    const out = new Set();
    for (const tid of fs.readdirSync(dir)) {
      try {
        const stat = fs.readFileSync(`/proc/${pid}/task/${tid}/stat`, 'utf8');
        // state=P 且 ppid==pid 的才是本组领头；子进程靠 pgid 匹配
        const m = /\)\s+(\S)\s+(-?\d+)/.exec(stat);
        if (m && m[1] !== 'Z' && Number(m[2]) === pid) out.add(String(pid));
      } catch { /* 单线程读不到不影响整体 */ }
    }
    // 全量兜底：按 /proc/*/stat 找 pgid == pid 的进程（不依赖 task 目录）
    for (const entry of fs.readdirSync('/proc')) {
      if (!/^\d+$/.test(entry)) continue;
      try {
        const stat = fs.readFileSync(`/proc/${entry}/stat`, 'utf8');
        const m = /\)\s+\S\s+(-?\d+)\s+(-?\d+)/.exec(stat);
        if (m && Number(m[2]) === pid && Number(m[1]) === pid) out.add(entry);
      } catch { /* 进程可能已退出 */ }
    }
    return [...out];
  } catch {
    return [];
  }
}

/** 真子进程有没有被 re-parent 到 pid 1（孤儿证据，POSIX）。 */
export function reparentedToInit(pid) {
  if (!isPosix()) return null;
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    const m = /\)\s+\S\s+(-?\d+)/.exec(stat);
    return m ? Number(m[1]) === 1 : false; // 进程已消失 → false（不是孤儿，是没了）
  } catch {
    return false;
  }
}

/**
 * @param {object} spec
 * @param {string[]} spec.argv                argv[0] 是程序，绝不走 shell
 * @param {string} spec.cwd
 * @param {{stdin:'pipe'|'ignore',stdout:'pipe',stderr:{maxBytes:number,spill?:{maxBytes:number},path?:string}}} spec.stdio
 * @param {number} spec.graceMs               SIGTERM → graceMs → SIGKILL 的中间档
 * @param {Record<string,string>} [spec.env]  **白名单**：空基底上合并，密钥一律不带
 * @param {AbortSignal} [spec.signal]
 * @param {boolean} [spec.processGroup=true]
 */
export function spawnManaged(spec) {
  const { argv, cwd, stdio, graceMs, env = {}, signal, processGroup = true } = spec;
  if (!Array.isArray(argv) || argv.length === 0) throw new Error('spawnManaged: argv 必填');
  if (!Number.isFinite(graceMs) || graceMs <= 0) throw new Error('spawnManaged: graceMs 必须是正数');
  for (const key of ['stdin', 'stdout', 'stderr']) {
    if (stdio?.[key] === undefined) throw new Error(`spawnManaged: stdio.${key} 必须显式给（不留默认）`);
  }
  // 密钥不进 env：白名单在**这里**兜一道，调用方拼错了也带不出去
  const safeEnv = {};
  for (const [k, v] of Object.entries(env)) {
    if (!ENV_WHITELIST.includes(k)) continue;
    safeEnv[k] = String(v);
  }
  const containment = isPosix() && processGroup ? 'process-group' : 'unverified';

  const stderrSpec = stdio.stderr ?? {};
  const spillPath = stderrSpec.path
    ? path.resolve(stderrSpec.path)
    : path.join(cwd, `worker-stderr.${process.pid}.${Date.now()}.spill.log`);
  fs.mkdirSync(path.dirname(spillPath), { recursive: true });
  let spillFd;
  try {
    spillFd = fs.openSync(spillPath, 'wx', 0o600);
  } catch (e) {
    if (e?.code !== 'EEXIST') throw e;
    spillFd = fs.openSync(spillPath, 'w', 0o600); // 复用的 spill 路径归我们覆盖
  }
  const spillCap = stderrSpec.spill?.maxBytes ?? 1 << 24;
  const tailCap = stderrSpec.maxBytes ?? 1 << 20;

  const child = nodeSpawn(argv[0], argv.slice(1), {
    cwd,
    env: safeEnv,
    stdio: [stdio.stdin === 'pipe' ? 'pipe' : 'ignore', 'pipe', 'pipe'],
    shell: false,
    detached: containment === 'process-group',
  });
  const group = containment === 'process-group' ? -child.pid : child.pid;

  const tailChunks = [];
  let tailBytes = 0;
  let baseOffset = 0;
  let spillBytes = 0;
  let spillComplete = true;
  let stderrClosed = false;
  // 脱敏串表在**这里**兜第二道：worker 自己会脱一遍，父进程落盘前再脱一遍。
  const secrets = new Set();
  const redactAll = (text) => {
    let s = text;
    for (const sec of secrets) if (sec && s.includes(sec)) s = s.split(sec).join('«redacted»');
    return s;
  };

  child.stderr.on('data', (chunk) => {
    const bytes = Buffer.from(redactAll(chunk.toString('utf8')), 'utf8');
    if (spillComplete && spillBytes + bytes.length <= spillCap) {
      try {
        fs.writeSync(spillFd, bytes);
        spillBytes += bytes.length;
      } catch {
        spillComplete = false;
      }
    } else {
      spillComplete = false;
    }
    tailChunks.push(bytes);
    tailBytes += bytes.length;
    while (tailBytes > tailCap && tailChunks.length > 1) {
      const dropped = tailChunks.shift();
      tailBytes -= dropped.length;
      baseOffset += dropped.length;
    }
  });
  child.stderr.on('close', () => {
    stderrClosed = true;
    try {
      fs.closeSync(spillFd);
    } catch { /* 已关 */ }
  });

  let terminated = false;
  let killTimer = null;
  const signalGroup = (name) => {
    for (const target of containment === 'process-group' ? [group, child.pid] : [child.pid]) {
      try {
        process.kill(target, name);
      } catch { /* 已经没了 */ }
    }
  };
  const terminate = () => {
    if (terminated) return;
    terminated = true;
    signalGroup('SIGTERM');
    killTimer = setTimeout(() => signalGroup('SIGKILL'), Math.max(SIGNAL_FLOOR_MS, graceMs));
    killTimer.unref?.();
  };
  signal?.addEventListener('abort', terminate, { once: true });

  const settled = new Promise((resolve) => {
    child.once('exit', (code, signalName) => {
      if (killTimer) clearTimeout(killTimer);
      resolve({ exitCode: code, signal: signalName, terminated });
    });
  });

  const drain = async () => {
    const deadline = Date.now() + graceMs + 500;
    while (!stderrClosed && Date.now() < deadline) await new Promise((r) => setTimeout(r, 5));
  };

  const collected = {
    stdout: undefined,
    stderr: {
      /** 全流坐标读，对齐宿主 SubprocessOutputReader.readFrom。 */
      readFrom(fromByte) {
        const start = Math.max(0, Number(fromByte) - baseOffset);
        const text = Buffer.concat(tailChunks).subarray(start).toString('utf8');
        return { text, nextOffset: baseOffset + tailBytes, lossy: Number(fromByte) < baseOffset, spillPath: spillComplete ? spillPath : undefined };
      },
    },
  };

  return {
    pid: child.pid,
    stdin: child.stdin,
    stdout: child.stdout,
    stderr: undefined,
    collected,
    spillPath,
    containment,
    /** 由通道注册需要脱敏的串（凭据值等）；父进程侧落盘前兜底。 */
    registerSecret: (s) => {
      if (s && typeof s === 'string') secrets.add(s);
    },
    stderrSpillComplete: () => spillComplete,
    done: settled.then(async (o) => {
      await drain();
      return o;
    }),
    onExit: (fn) => child.once('exit', fn),
    terminate,
    /** 托管范围为空才算收干净（POSIX 实测口径；Windows 未实测 → 不承诺）。 */
    waitForExit: async (waitSignal) => {
      await settled;
      await drain();
      if (containment !== 'process-group') return true;
      const deadline = Date.now() + graceMs + 1000;
      while (processGroupMembers(child.pid).length > 0 && Date.now() < deadline) {
        signalGroup('SIGKILL');
        await new Promise((r) => setTimeout(r, 20));
      }
      return waitSignal?.aborted ? false : processGroupMembers(child.pid).length === 0;
    },
    groupMembers: () => processGroupMembers(child.pid),
    reparented: () => reparentedToInit(child.pid),
    child,
  };
}
