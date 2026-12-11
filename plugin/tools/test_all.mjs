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
//   node tools/test_all.mjs                     # 四段全跑（selfchecks + scenetests + M0 + M1）
//   node tools/test_all.mjs --only selfchecks   # 只跑快面（CI 硬门禁用这段）
//   node tools/test_all.mjs --only m0,m1        # 只跑验收门
//   node tools/test_all.mjs --strict            # --strict 透传 run_all（skipped 计红）
//
// 四段：
//   selfchecks —— dsh-media-core/src 下 8 个自检（core/worker/client/tools/
//                 admission/fleet/music/comfyui）。纯读盘 + git 已提交的回放
//                 夹具（tools/accept/out/**、docs/attest/** 全部在册），离线、
//                 CI 干净 checkout 可复现——所以能进硬门禁而不怕环境缺件。
//   scenetests —— dsh-media-core/test/ 下 12 个场景测试（W7 收编 5＋W5/W9/W6/W8/W15 追加
//                 ＋w17-theater/w19-l3，2026-12-09）：asset-index(w1,30)/derive(w2,22)/identity-gate(w2,22)/
//                 scene-engine(lead,18)/regression-20261209(w0,32)/
//                 scene-ui(w5,45)/scene-chaos(w9,13)/kernel-derive-wire(w6,11)/
//                 scene-ui2(w8,53)/recipe-drift(w15,7)/theater(w17,73)/l3-degradation(w19,9)。判定纪律与
//                 tools/scene_gate.mjs 同构（summary 双格式＋exit 码即契约），
//                 与 selfchecks 的"解析不出 summary=红"从严不同——场景测试文件
//                 无 summary 契约（asset-index 以退出码为契约），不冒充契约但
//                 也不沉默（no-summary 标注）。两门互补：scene_gate 另管
//                 --repeat flake 量化＋红登记册检查。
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
  'dsh-media-core/src/providers/svg-gen/selfcheck.mjs',
];

/**
 * 7 个场景测试＝W7 收编 5＋W5/W9 追加（2026-12-09）。发现面与 tools/scene_gate.mjs 的
 * glob（*.test.mjs＋regression-*.mjs）同集合，但这里用**显式表**而非运行时
 * glob——与 SELFCHECKS 同款结构，新增文件时同步这张表（scene_gate 会自动
 * 发现，两门集合不一致时以本表为准补一行即可）。case 数：w1 asset-index 30、
 * w2 derive 22、w2 identity-gate 22、lead scene-engine 18、w0 regression 32。
 */
const SCENETESTS = [
  'dsh-media-core/test/asset-index.test.mjs',
  'dsh-media-core/test/derive.test.mjs',
  'dsh-media-core/test/identity-gate.test.mjs',
  'dsh-media-core/test/scene-engine.test.mjs',
  'dsh-media-core/test/regression-20261209.mjs',
  // 2026-12-09 W5：w5-ui 施工中的场景 UI 测试；收编进统一闸（单门诚实红），
  // 红至 R-20261209-06 闭环（w5-ui 完工＋scene_gate 复绿）。与 scene_gate glob 同集合。
  'dsh-media-core/test/scene-ui.test.mjs',
  // 2026-12-09 W9：w9-chaos 混沌演练（W4 G3 四 case＋G1 停摆加验），完工 13/0 在册
  // （2026-12-09 19:00 实测 summary: pass=13 fail=0，exit=0）；w10-docs 加性收编。
  // 与 scene_gate glob（*.test.mjs）同集合——scene_gate 自动发现面本就含它，此处补显式表行。
  'dsh-media-core/test/scene-chaos.test.mjs',
  // 2026-12-09 收编对齐 scene_gate 发现面（10 文件）：w6 kernel-derive-wire（11/0 在册）、
  // w8 scene-ui2（53/0 在册）、w15 recipe-drift（7/0 修后在册；先红 pass=2 fail=5 证据在案）。
  'dsh-media-core/test/kernel-derive-wire.test.mjs',
  'dsh-media-core/test/scene-ui2.test.mjs',
  'dsh-media-core/test/recipe-drift.test.mjs',
  // 2026-12-09 w17-theater：剧场 · 短剧多集链施工用例（Q7 拍板 P2 占位推翻 ⇒ live 五步链：
  // 五步推进/gate 拒/集迭代/锚点跨集继承/收片聚合/steps 非空卡 live；12 case G3 注入法在册，
  // 完工实测 summary: pass=73 fail=0）。与 scene_gate glob（*.test.mjs）同集合——
  // scene_gate 自动发现面本就含它，此处补显式表行（本表注释纪律：新增文件同步这张表）。
  'dsh-media-core/test/theater.test.mjs',
  // 2026-12-09 w19-l3：L3 降级链机检（Q6 默认：补拍→B-roll＋字幕→swap；默认关不回归＋
  // swap 标注在册＋事件纪律闭集＋挂点④接线；9 case G3 注入法在册）。与 scene_gate glob
  // （*.test.mjs）同集合——scene_gate 自动发现面本就含它，此处补显式表行（本表注释纪律：新增文件同步这张表）。
  'dsh-media-core/test/l3-degradation.test.mjs',
];

const STAGES = ['selfchecks', 'scenetests', 'm0', 'm1'];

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
    const child = spawn(process.execPath, [file, ...args], { cwd: opts.cwd ?? REPO, stdio: ['ignore', 'pipe', 'pipe'] });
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

/**
 * scenetests 专用宽松解析（与 scene_gate.mjs parseSummary 同构）：除 selfcheck
 * 骨架外还认 regression-20261209 式 `N passed, M failed`；解析不出返回 null——
 * 此时**不**计红（场景测试文件无 summary 契约，退出码即契约，见 stageSceneTests）。
 */
function parseSummaryLoose(stdout) {
  const a = /summary:\s*pass=(\d+)\s+fail=(\d+)(?:\s+skipped=(\d+))?/.exec(stdout);
  if (a) return { pass: Number(a[1]), fail: Number(a[2]), skipped: a[3] === undefined ? null : Number(a[3]), fmt: 'summary' };
  const b = /(\d+)\s+passed,\s+(\d+)\s+failed/.exec(stdout);
  if (b) return { pass: Number(b[1]), fail: Number(b[2]), skipped: null, fmt: 'passed-failed' };
  return null;
}

// ── 四段实现 ────────────────────────────────────────────────────────────────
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

async function stageSceneTests() {
  // cwd 与 tools/scene_gate.mjs 同构（dsh-media-core/ 下跑，测试内相对路径解析一致）。
  const cwd = path.join(REPO, 'dsh-media-core');
  process.stdout.write(`\n━━━ scenetests（${SCENETESTS.length} 个场景测试，离线；判定与 scene_gate 同构） ━━━\n`);
  for (const rel of SCENETESTS) {
    const file = path.join(REPO, rel);
    const r = await runCapture(file, [], { timeout: SELFCHECK_MS, cwd });
    const s = parseSummaryLoose(r.stdout);
    // 判定（scene_gate 纪律）：超时/spawn 失败/非零退出/summary fail>0 ⇒ 红；
    // exit 0 且解析不出 summary ⇒ 绿但打 no-summary 标注（退出码即契约，不冒充契约也不沉默）。
    // 注意与 selfchecks 段的差别：那边"解析不出=红"（selfcheck 有在册 summary 契约）。
    let green, detail;
    if (r.timedOut) { green = false; detail = '超时——计红，不冒充'; }
    else if (r.exit !== 0) {
      green = false;
      const tail = (r.stderr || r.stdout).trim().split('\n').filter(Boolean).slice(-2).join(' | ');
      detail = `exit=${r.exit}${s ? ` summary pass=${s.pass} fail=${s.fail}` : ''}${tail ? ` — ${tail.slice(0, 200)}` : ''}`;
    } else if (s && s.fail > 0) { green = false; detail = `exit=0 但 summary fail=${s.fail}——退出码与输出矛盾，计红`; }
    else if (s) { green = true; detail = `${s.fmt}: pass=${s.pass} fail=${s.fail}${s.skipped === null ? '' : ` skipped=${s.skipped}`} (${r.ms}ms)`; }
    else { green = true; detail = `exit=0 无 summary 行（no-summary 标注：退出码即契约）(${r.ms}ms)`; }
    const tag = green ? 'PASS' : 'FAIL';
    process.stdout.write(`${tag} ${path.basename(rel)} — ${detail}\n`);
    if (!green && !s) {
      const tail = (r.stderr || r.stdout).trim().split('\n').slice(-6).join('\n');
      process.stdout.write(`      └─ 末尾输出：\n${tail.split('\n').map((l) => `      │ ${l}`).join('\n')}\n`);
    }
    results.push({ stage: 'scenetests', name: rel, green, detail });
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
  else if (st === 'scenetests') await stageSceneTests();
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