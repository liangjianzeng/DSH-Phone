// selfcheck 公共骨架（lead 2026-12-04 裁：四份自检统一"截断必红 + 条数下限"）
// ────────────────────────────────────────────────────────────────────────────
// **为什么必须有这个文件**：`src/worker/selfcheck.mjs` 今天出过一次最坏形态的失败 ——
// 用例跑到第 25 条后事件循环空了，summary 没打印，**exit 还是 0**。
// 分数从 44 掉到 25、退出码却是 0，任何人扫一眼都会记成"通过"：这不是红，这是**假绿**。
// 根因是通道里 `waitForHello`/请求截止的定时器都 `unref()` 了 —— 挂着的 await 不算"活"，
// 于是进程体面地散了。当天没被发现，24 分钟后才被我自己逼出来。
//
// 所以骨架做四层，**都不许拆**：
//   ① 软看门狗（ref'd setTimeout）：到点没打到 summary ⇒ 打 `FAIL … truncated` 并 exit 1。
//   ② 硬看门狗（detached 子进程到点 SIGKILL）：主循环被**同步**卡住时①根本没机会跑，
//      今天就是这个形态（挂到 60 s 被硬看门狗打成 exit=137）。宁可死成非零，不可静默成零。
//   ③ `beforeExit` 兜底：事件循环空了但 summary 没打印 ⇒ 判截断 exit 1。
//   ④ **条数下限**：`expectedCases` 是这份自检的用例数，实跑少于它 ⇒ 截断；**扫到 0 条也算截断**
//      （夹具改名、路径写错、`only` 过滤把全部用例筛掉，都会静默变成"0 条通过"）。
//
// 用例侧另有一条：`withCase(name, fn, {timeoutMs, dispose})` —— 用例超时/抛异常都必须走
// `finally` 里的 `dispose()`。"没 dispose 就退出"是缺陷本身，不是某条用例的偶发。
'use strict';

import { spawn as spawnHard } from 'node:child_process';

/**
 * @param {object} cfg
 * @param {string} cfg.script                这份自检的标识（打进 summary 的 JSON 里）
 * @param {number} cfg.expectedCases         用例条数下限（少一个就算截断）
 * @param {number} [cfg.watchdogMs]           软看门狗
 * @param {number} [cfg.hardKillGraceMs]      硬看门狗在软看门狗之后多久下杀手
 * @param {number} [cfg.caseTimeoutMs]        单用例默认时限
 */
export function createSelfcheckHarness(cfg = {}) {
  const script = String(cfg.script || 'selfcheck');
  const expectedCases = Number(cfg.expectedCases ?? 0);
  const watchdogMs = Number(cfg.watchdogMs || Number(process.env.DSH_SELFCHECK_WATCHDOG || 120000));
  const hardKillGraceMs = Number(cfg.hardKillGraceMs || 15000);
  const caseTimeoutMs = Number(cfg.caseTimeoutMs || 30000);

  let pass = 0;
  let fail = 0;
  let skipped = 0;
  let settled = false;
  const results = [];
  const leaked = [];
  let pending = null; // 现在卡在哪儿（看门狗报现场用）

  process.on('unhandledRejection', (r) => leaked.push(r instanceof Error ? `${r.code || r.name}: ${r.message}` : String(r)));
  process.on('uncaughtException', (e) => leaked.push(`${e.code || e.name}: ${e.message}`));

  const out = (...lines) => lines.forEach((l) => process.stdout.write(l + '\n'));

  /** 截断路径也要把吞掉的异常打出来：看门狗只报"没跑完"，具体死因往往在 leaked 里。 */
  function printLeaks() {
    for (const l of leaked) out(`FAIL 未捕获异常  — ${String(l).slice(0, 200)}`);
  }

  // ── ① 软看门狗 ───────────────────────────────────────────────────────────
  const soft = setTimeout(() => {
    if (settled) return;
    out(`FAIL ${script} 看门狗 — ${watchdogMs}ms 内没打到 summary（已执行 ${results.length}/${expectedCases} 条，卡在 ${pending || '未知'}）：静默截断不许算过`);
    printLeaks();
    out(`summary: pass=${pass} fail=${fail + 1} skipped=${skipped}`);
    out('verdict:FAIL reason=truncated:watchdog');
    process.exitCode = 1;
    process.exit(1);
  }, watchdogMs);

  // ── ② 硬看门狗（detached：主循环同步卡死时①根本没机会跑）──────────────────
  let hard = null;
  try {
    hard = spawnHard(process.execPath, ['-e',
      `setTimeout(() => { try { process.kill(${process.pid}, 'SIGKILL'); } catch {} }, ${watchdogMs + hardKillGraceMs});`],
    { detached: true, stdio: 'ignore' });
    hard.unref();
  } catch { /* 起不来也别把自检带下去，①③④还在 */ }

  // ── ③ beforeExit：循环空了但没打 summary = 截断 ──────────────────────────
  process.on('beforeExit', () => {
    if (settled) return;
    out(`FAIL ${script} 未跑完 — 事件循环已空但 summary 未打印（已执行 ${results.length}/${expectedCases} 条，卡在 ${pending || '未知'}）`);
    printLeaks();
    out(`summary: pass=${pass} fail=${fail + 1} skipped=${skipped}`);
    out('verdict:FAIL reason=truncated:beforeExit');
    process.exitCode = 1;
  });

  function ok(name, cond, detail = '') {
    results.push(name);
    if (cond) pass++; else fail++;
    out(`${cond ? 'ok  ' : 'FAIL'} ${name}${detail ? `  — ${detail}` : ''}`);
    return !!cond;
  }
  function skip(name, why) {
    results.push(name);
    skipped++;
    out(`SKIP ${name}  — ${why}`);
  }
  async function throwsAsync(name, fn, re) {
    try {
      await fn();
      ok(name, false, '没抛');
    } catch (e) {
      const hay = `${e?.code} ${e?.message} ${JSON.stringify(e?.reasons || '')}`;
      ok(name, re.test(hay), `${e?.code}/${String(e?.message).slice(0, 60)}`);
    }
  }
  async function notThrows(name, fn) {
    try { await fn(); ok(name, true); } catch (e) { ok(name, false, `意外抛：${e?.code || ''} ${String(e?.message).slice(0, 60)}`); }
  }
  async function drain(rounds = 6) {
    for (let i = 0; i < rounds; i++) await new Promise((r) => setImmediate(r));
  }

  /** 单个 await 上时限（超时报错并说清卡在哪一句）。 */
  async function withDeadline(promise, ms, what) {
    const prev = pending;
    pending = what;
    let t = null;
    try {
      return await Promise.race([
        promise,
        new Promise((_, rej) => { t = setTimeout(() => rej(Object.assign(new Error(`${what} 超时 ${ms}ms（没回话）`), { code: 'READ_TIMEOUT', deadlineMs: ms })), ms); }),
      ]);
    } finally {
      if (t) clearTimeout(t);
      pending = prev;
    }
  }

  /**
   * 用例包装器：**异常路径与超时路径都必须走 finally 里的 dispose**。
   * 这是"没 dispose 就退出"这件事的正解 —— 不是把卡住的那条用例改好，而是让任何用例
   * 忘了/挂了都能把资源收回去（并留下一条 FAIL，别让它悄悄过去）。
   */
  async function withCase(name, fn, opts = {}) {
    const timeoutMs = Number(opts.timeoutMs || caseTimeoutMs);
    const disposers = [];
    let timedOut = false;
    let t = null;
    try {
      pending = name;
      const run = (async () => fn({ dispose: (f) => disposers.push(f) }))();
      const raced = await Promise.race([
        run,
        new Promise((_, rej) => { t = setTimeout(() => rej(Object.assign(new Error(`用例超时 ${timeoutMs}ms：${name}`), { code: 'READ_TIMEOUT', caseTimeoutMs: timeoutMs })), timeoutMs); }),
      ]);
      return raced;
    } catch (e) {
      timedOut = e?.code === 'READ_TIMEOUT';
      ok(`${name}（用例执行）`, false, `${e?.code || e?.name}: ${String(e?.message).slice(0, 90)}`);
      return null;
    } finally {
      if (t) clearTimeout(t);
      // dispose 也要限时：一个不肯退的孩子不能把收尾拖成第二个卡点
      for (const f of disposers.reverse()) {
        try {
          await withDeadline(Promise.resolve(f(timedOut ? 'case-timeout' : 'case-end')), Number(opts.disposeTimeoutMs || 5000), `${name}.dispose`);
        } catch (e) {
          ok(`${name}（用例资源回收）`, false, `dispose 没在时限内完成：${e?.code || ''} ${String(e?.message).slice(0, 60)}`);
        }
      }
      pending = null;
    }
  }

  /** 提前拆掉硬看门狗（收尾清点前调：它自己也是个孩子，别被残留清点算成僵尸）。 */
  function disarmHardKill() {
    try { hard?.kill(); } catch { /* 已经走了 */ }
    hard = null;
  }

  /** 让调用方把 catch 到的异常交回骨架计数（自己 push 一个数组 = 悄悄吞掉）。 */
  function pushLeak(x) {
    leaked.push(x instanceof Error ? `${x.code || x.name}: ${x.message}` : String(x));
  }

  function report(meta = {}) {
    settled = true;
    clearTimeout(soft);
    try { hard?.kill(); } catch { /* 已经走了 */ }
    for (const l of leaked) {
      fail++;
      out(`FAIL 未捕获异常（计入 fail）  — ${String(l).slice(0, 170)}`);
    }
    // ── ④ 条数下限：少于 expectedCases 就是截断，0 条更是（用例名改了/路径错了都会静默变 0）──
    if (expectedCases > 0 && results.length < expectedCases) {
      fail++;
      out(`FAIL ${script} 用例条数不足 — 实跑 ${results.length} 条 < 应有 ${expectedCases} 条（0 条也算截断：夹具改名/过滤条件写错都会静默"全过"）`);
    }
    out(`summary: pass=${pass} fail=${fail} skipped=${skipped}`);
    out(`verdict:${fail ? 'FAIL' : 'PASS'}${leaked.length ? ' reason=unhandled' : ''}`);
    out(JSON.stringify({ script, verdict: fail ? 'FAIL' : 'PASS', pass, fail, skipped, ran: results.length, expectedCases, unhandled: leaked, ...meta }));
    process.exitCode = fail ? 1 : 0;
  }

  return { ok, skip, throwsAsync, notThrows, drain, withDeadline, withCase, pushLeak, disarmHardKill, hardKillPid: () => hard?.pid ?? null, report, get counts() { return { pass, fail, skipped, ran: results.length }; } };
}
