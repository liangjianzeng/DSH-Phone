#!/usr/bin/env node
// test_all.mjs — plugin 工作区统一测试入口（2026-12-09 体检 P1-3 修复）。
//
// 为什么存在：此前仓库没有统一入口——package.json 零 scripts，CI 硬门禁
// （tool/ci_media_gate.sh）只跑 node --check + deps_guard + m0_schemas，8 个
// selfcheck 不在任何门禁里 ⇒ tools/selfcheck 与 comfyui/selfcheck 两条红
// （2ee778a 缺注入、4f81dd6 缺显式 recipeId）一红两天没人发现。本脚本把
// 全部可机检面收进一条命令，并接进 CI 硬门禁（见 tool/ci_media_gate.sh §4）。
//
// 用法：
//   node tools/test_all.mjs                     # 三段全跑（selfchecks + M0 + M1）
//   node tools/test_all.mjs --only selfchecks   # 只跑快面（CI 硬门禁用这段）
//   node tools/test_all.mjs --only m0,m1        # 只跑验收门
//   node tools/test_all.mjs --strict            # --strict 透传 run_all（skipped 计红）
//
// 三段：
//   selfchecks —— dsh-media-core/src 下 8 个自检（core/worker/client/tools/
//                 admission/fleet/music/comfyui）。纯读盘 + git 已提交的回放
//                 夹具（tools/accept/out/**、docs/attest/** 全部在册），离线、
//                 CI 干净 checkout 可复现——所以能进硬门禁而不怕环境缺件。
//   m0         —— tools/accept/run_all.mjs --milestone M0 --no-net
//   m1         —— tools/accept/run_all.mjs --milestone M1 --no-net
//
// 判定纪律：任一段红 ⇒ 退出 1。不静默降级：selfcheck 解析不出 summary 行、
// 超时、崩溃一律计红；run_all 的非零退出（含 exit 2 的 config-error/usage）
// 一律计红。绝不拿"没跑成"冒充"跑过且绿"。
'use strict';

import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');

const SELFCHECK_MS = 300_000;    // 单个自检上限（worker 带子进程，最慢的一个实测 ~40 s，留足余量）
const RUN_ALL_MS = 1_800_000;    // run_all 全量上限（M0 实测 ~3 分钟，M1 更久，留足余量）

/** 8 个自检＝体检报告点名的全部机检面。新增 provider/模块时**必须**同步这张表。 */
const SELFCHECKS = [
  'dsh-media-core/src/core/selfcheck.mjs',
  'dsh-media-core/src/worker/selfcheck.mjs',
  'dsh-media-core/src/client/selfcheck.mjs',
  'dsh-media-core/src/tools/selfcheck.mjs',
  'dsh-media-core/src/admission/selfcheck.mjs',
  'dsh-media-core/src/fleet/selfcheck.mjs',
  'dsh-media-core/src/providers/music/selfcheck.mjs',
  'dsh-media-core/src/providers/comfyui/selfcheck.mjs',
];

const STAGES = ['selfchecks', 'm0', 'm1'];

function usage(code = 2) {
  process.stderr.write(`用法：node tools/test_all.mjs [--only ${STAGES.join('|')}] [--strict]\n`);
  process.exit(code);
}

// ── 参数 ────────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
let only = null;
let strict = false;
for (let i = 0; i < argv.length; i += 1) {
  const a = argv[i];
  if (a === '--only' && argv[i + 1]) { only = argv[++i].split(',').map((s) => s.trim()).filter(Boolean); continue; }
  if (a.startsWith('--only=')) { only = a.slice(7).split(',').map((s) => s.trim()).filter(Boolean); continue; }
  if (a === '--strict') { strict = true; continue; }
  if (a === '--help' || a === '-h') usage(0);
  usage(); // 未知参数＝用法错，不猜
}
if (only) {
  const bad = only.filter((s) => !STAGES.includes(s));
  if (bad.length) { process.stderr.write(`未知 stage：${bad.join(', ')}（可用 ${STAGES.join(', ')}）\n`); process.exit(2); }
}
const runStages = only && only.length ? only : STAGES;

// ── 跑子进程 ────────────────────────────────────────────────────────────────
/** 捕获输出跑一个进程；返回 { exit, timedOut, stdout, ms }。 */
function runCapture(file, args, opts = {}) {
  const t0 = Date.now();
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [file, ...args], { cwd: REPO, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, opts.timeout ?? SELFCHECK_MS);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ exit: code, timedOut, stdout: out, stderr: err, ms: Date.now() - t0 });
    });
    child.on('error', () => { clearTimeout(timer); resolve({ exit: -1, timedOut, stdout: out, stderr: err, ms: Date.now() - t0 }); });
  });
}

/** 透传输出跑一个进程（run_all 的进度要给读者看见）。 */
function runInherit(file, args, opts = {}) {
  const t0 = Date.now();
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [file, ...args], { cwd: REPO, stdio: 'inherit' });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, opts.timeout ?? RUN_ALL_MS);
    child.on('close', (code) => { clearTimeout(timer); resolve({ exit: code, timedOut, ms: Date.now() - t0 }); });
    child.on('error', () => { clearTimeout(timer); resolve({ exit: -1, timedOut, ms: Date.now() - t0 }); });
  });
}

/**
 * 从自检输出里解析 summary 行。两种格式都要认（自检骨架不统一，这是盘上现状）：
 *   · `summary: pass=N fail=N skipped=N`（core/worker/tools/music/comfyui 用骨架）
 *   · `summary: pass=N fail=N`（client/admission/fleet 没有 skipped 字段）
 * 解析不出＝null＝计红（调用方不把"没看清"当绿）。
 */
function parseSummary(stdout) {
  const m = /summary:\s*pass=(\d+)\s+fail=(\d+)(?:\s+skipped=(\d+))?/.exec(stdout);
  return m ? { pass: Number(m[1]), fail: Number(m[2]), skipped: m[3] === undefined ? null : Number(m[3]) } : null;
}

// ── 三段实现 ────────────────────────────────────────────────────────────────
const results = [];

async function stageSelfchecks() {
  process.stdout.write(`\n━━━ selfchecks（${SELFCHECKS.length} 个，离线） ━━━\n`);
  for (const rel of SELFCHECKS) {
    const file = path.join(REPO, rel);
    const r = await runCapture(file, [], { timeout: SELFCHECK_MS });
    const s = parseSummary(r.stdout);
    // 判定：退出码 0 且 summary 解析得出且 fail=0 才算绿。解析不出＝红（不拿"没看清"冒充绿）。
    const green = !r.timedOut && r.exit === 0 && s && s.fail === 0;
    const detail = s
      ? `pass=${s.pass} fail=${s.fail}${s.skipped === null ? '' : ` skipped=${s.skipped}`}`
      : `（无 summary 行——崩溃/超时/输出面变了，计红）`;
    const tag = green ? 'PASS' : 'FAIL';
    const why = r.timedOut ? ' 超时' : r.exit !== 0 ? ` exit=${r.exit}` : '';
    process.stdout.write(`${tag} ${path.basename(path.dirname(rel))}/selfcheck.mjs — ${detail} (${r.ms}ms${why})\n`);
    if (!green && !s) {
      const tail = (r.stderr || r.stdout).trim().split('\n').slice(-6).join('\n');
      process.stdout.write(`      └─ 末尾输出：\n${tail.split('\n').map((l) => `      │ ${l}`).join('\n')}\n`);
    }
    results.push({ stage: 'selfchecks', name: rel, green, detail });
  }
}

async function stageRunAll(milestone) {
  process.stdout.write(`\n━━━ run_all ${milestone}（--no-net${strict ? ' --strict' : ''}） ━━━\n`);
  const args = ['tools/accept/run_all.mjs', '--milestone', milestone, '--no-net'];
  if (strict) args.push('--strict');
  const r = await runInherit(args[0], args.slice(1), { timeout: RUN_ALL_MS });
  const green = !r.timedOut && r.exit === 0;
  const tag = green ? 'PASS' : 'FAIL';
  const why = r.timedOut ? ' 超时' : ` exit=${r.exit}`;
  process.stdout.write(`${tag} run_all ${milestone} — ${r.ms}ms${why}\n`);
  results.push({ stage: milestone, name: `run_all --milestone ${milestone}`, green, detail: `exit=${r.exit}` });
}

// ── 主流程 ──────────────────────────────────────────────────────────────────
process.stdout.write(`test_all · stages=${runStages.join(',')} strict=${strict}\n`);
const t0 = Date.now();
for (const st of runStages) {
  if (st === 'selfchecks') await stageSelfchecks();
  else await stageRunAll(st.toUpperCase());
}

const red = results.filter((r) => !r.green);
const totalMs = Date.now() - t0;
process.stdout.write(`\n━━━ 总览 ━━━\n`);
for (const r of results) {
  process.stdout.write(`${r.green ? 'PASS' : 'FAIL'} [${r.stage}] ${r.name} — ${r.detail}\n`);
}
const verdict = red.length ? 'FAIL' : 'PASS';
process.stdout.write(`summary: total=${results.length} pass=${results.length - red.length} fail=${red.length} (${totalMs}ms)\n`);
process.stdout.write(`verdict:${verdict}\n`);
process.stdout.write(JSON.stringify({
  script: 'tools/test_all.mjs', verdict, stages: runStages, strict,
  total: results.length, pass: results.length - red.length, fail: red.length, ms: totalMs,
  failures: red.map((r) => ({ stage: r.stage, name: r.name, detail: r.detail })),
}) + '\n');
process.exitCode = red.length ? 1 : 0;