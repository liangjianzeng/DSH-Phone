#!/usr/bin/env node
// scene_gate.mjs — 场景功能门（W0④，G2 回归闸；2026-12-09 立）。一条命令机检：
//
//   ① 场景测试集：dsh-media-core/test/ 下自动发现（*.test.mjs＝w1/w2 约定；
//      regression-*.mjs＝本仓回归命名，当前在册 regression-20261209.mjs——验收②点名要跑它）。
//   ② --repeat N：N 轮连跑量化 flake（学 MusicBox 20 轮门票，[RS]§2.4：连跑 3 轮失败集合
//      每轮不同、其一直接在治理/票据路径——失败集合不一致 ⇒ 计红并列出每轮差异）。
//   ③ 红登记册检查：docs/regression-anchors/red-register.md 的 open 红项首红时间超 48h
//      ⇒ 门红（红项 48h 内点名或闭环——X-Theater V12 红 10 天无人管的直接对策，[FS:212-214]）。
//
// 判定纪律（学 tools/test_all.mjs，不伪造）：
//   · 崩溃/超时/非零退出 ⇒ 红；绝不拿"没跑成"冒充"跑过且绿"。
//   · summary 行双格式解析（summary: pass=N fail=N[ skipped=N] ／ N passed, M failed）交叉核对：
//     exit 0 但 summary fail>0 ⇒ 红（退出码与输出矛盾——同义反复绿的对策）。
//   · exit 0 且无 summary 行 ⇒ 绿但打 no-summary 标注（node 测试文件的退出码即契约；
//     test_all 对 selfcheck 的"解析不出=红"从严，是因为 selfcheck 有登记在册的 summary 契约——
//     场景测试文件无此契约时不冒充契约，但也不沉默：标注可见）。
//   · 登记册缺失/不可解析/open 超期 ⇒ 红（fail-closed，不静默）。
//   · skip 如实：测试文件自身声明 skip（如依赖外部进程）⇒ 按其输出计，本门不冒充 pass；
//     发现面为空（0 个测试文件）⇒ 红（空转不是绿）。
//
// 用法：
//   node tools/scene_gate.mjs                     # 发现集全跑 1 轮＋登记册检查
//   node tools/scene_gate.mjs --repeat 20         # MusicBox 门票：20 轮，flake 量化
//   node tools/scene_gate.mjs --only regression  # 名字子串过滤（可逗号多个）
//   node tools/scene_gate.mjs --register <path>  # 登记册路径（默认 docs/regression-anchors/red-register.md；测试/演练用）
//   node tools/scene_gate.mjs --timeout <ms>     # 单文件超时（默认 300000，与 test_all SELFCHECK_MS 同档）
//
// 退出码：0=绿；1=红。输出：逐轮明细＋总览＋summary 行＋JSON（test_all 同构，供 CI/上层消费）。
import { spawn } from 'node:child_process';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const TEST_DIR = path.join(REPO, 'dsh-media-core', 'test');
const DEFAULT_REGISTER = path.join(REPO, 'docs', 'regression-anchors', 'red-register.md');
const DEFAULT_TIMEOUT_MS = 300_000;
const REGISTER_AGE_LIMIT_H = 48;

// ── 参数 ────────────────────────────────────────────────────────────────────
function usage(code = 2) {
  process.stderr.write('用法：node tools/scene_gate.mjs [--repeat N] [--only a,b] [--register PATH] [--timeout MS]\n');
  process.exit(code);
}
const argv = process.argv.slice(2);
let repeat = 1, only = null, registerPath = DEFAULT_REGISTER, timeoutMs = DEFAULT_TIMEOUT_MS;
for (let i = 0; i < argv.length; i += 1) {
  const a = argv[i];
  if (a === '--repeat' && argv[i + 1]) { repeat = Number(argv[++i]); continue; }
  if (a.startsWith('--repeat=')) { repeat = Number(a.slice(9)); continue; }
  if (a === '--only' && argv[i + 1]) { only = argv[++i].split(',').map((s) => s.trim()).filter(Boolean); continue; }
  if (a.startsWith('--only=')) { only = a.slice(7).split(',').map((s) => s.trim()).filter(Boolean); continue; }
  if (a === '--register' && argv[i + 1]) { registerPath = argv[++i]; continue; }
  if (a.startsWith('--register=')) { registerPath = a.slice(11); continue; }
  if (a === '--timeout' && argv[i + 1]) { timeoutMs = Number(argv[++i]); continue; }
  if (a.startsWith('--timeout=')) { timeoutMs = Number(a.slice(10)); continue; }
  if (a === '--help' || a === '-h') usage(0);
  usage(); // 未知参数＝用法错，不猜（test_all 同款）
}
if (!Number.isInteger(repeat) || repeat < 1 || repeat > 1000) { process.stderr.write(`--repeat 需为 1..1000 整数（收到 ${argv.find((x) => /repeat/.test(x))}）\n`); process.exit(2); }
if (!Number.isInteger(timeoutMs) || timeoutMs < 1000) { process.stderr.write('--timeout 需 ≥1000ms\n'); process.exit(2); }

// ── 发现 ────────────────────────────────────────────────────────────────────
// *.test.mjs（w1/w2 新测试约定）＋ regression-*.mjs（本仓回归命名；验收②：当前目录只有
// regression-20261209.mjs，glob 必须能跑它）。其余 .mjs（helper/夹具）不匹配两模式⇒不跑。
function discover() {
  if (!existsSync(TEST_DIR)) return { files: [], why: `测试目录不存在：${TEST_DIR}` };
  const all = readdirSync(TEST_DIR).filter((f) => f.endsWith('.mjs'));
  const files = all
    .filter((f) => /\.test\.mjs$/.test(f) || /^regression-.*\.mjs$/.test(f))
    .sort()
    .map((f) => path.join(TEST_DIR, f));
  return { files, why: null };
}
const disc = discover();
let tests = disc.files;
if (only) tests = tests.filter((f) => only.some((o) => path.basename(f).includes(o)));

// ── 跑一个测试文件 ──────────────────────────────────────────────────────────
function runFile(file) {
  const t0 = Date.now();
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [file], { cwd: path.dirname(TEST_DIR), stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '', timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeoutMs);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ exit: code, timedOut, stdout: out, stderr: err, ms: Date.now() - t0, file });
    });
    child.on('error', (e) => { clearTimeout(timer); resolve({ exit: -1, timedOut, stdout: out, stderr: String(e), ms: Date.now() - t0, file, spawnError: true }); });
  });
}
/** summary 双格式：test_all/selfcheck 骨架 ＋ regression-20261209 式 "N passed, M failed"。 */
function parseSummary(stdout) {
  const a = /summary:\s*pass=(\d+)\s+fail=(\d+)(?:\s+skipped=(\d+))?/.exec(stdout);
  if (a) return { pass: Number(a[1]), fail: Number(a[2]), skipped: a[3] === undefined ? null : Number(a[3]), fmt: 'summary' };
  const b = /(\d+)\s+passed,\s+(\d+)\s+failed/.exec(stdout);
  if (b) return { pass: Number(b[1]), fail: Number(b[2]), skipped: null, fmt: 'passed-failed' };
  return null;
}
/** 判定一个文件的红绿（纪律见文件头）。返回 { green, detail, red }。 */
function verdictOf(r) {
  const name = path.basename(r.file);
  if (r.spawnError) return { green: false, detail: `spawn 失败：${r.stderr.split('\n')[0]}`, red: true };
  if (r.timedOut) return { green: false, detail: `超时（>${timeoutMs}ms）——计红，不冒充`, red: true };
  const s = parseSummary(r.stdout);
  if (r.exit !== 0) {
    const tail = (r.stderr || r.stdout).trim().split('\n').filter(Boolean).slice(-2).join(' | ');
    return { green: false, detail: `exit=${r.exit}${s ? ` summary pass=${s.pass} fail=${s.fail}` : ''}${tail ? ` — ${tail.slice(0, 200)}` : ''}`, red: true };
  }
  if (s && s.fail > 0) return { green: false, detail: `exit=0 但 summary fail=${s.fail}——退出码与输出矛盾，计红（同义反复绿对策）`, red: true };
  if (s) return { green: true, detail: `${s.fmt}: pass=${s.pass} fail=${s.fail}${s.skipped === null ? '' : ` skipped=${s.skipped}`} (${r.ms}ms)`, red: false };
  return { green: true, detail: `exit=0 无 summary 行（no-summary 标注：退出码即契约）(${r.ms}ms)`, red: false };
}

// ── 红登记册检查 ────────────────────────────────────────────────────────────
// 格式契约（docs/regression-anchors/red-register.md 头有同款）：表格行
//   | id | 首红时间 | 责任人 | 期限 | 状态 | 备注 |
// 首红时间＝ISO8601 带时区；状态 ∈ open|closed|named；代码围栏（```）内的示例不读。
// fail-closed：缺文件/行不可解析/open 超 48h ⇒ 红。
function checkRegister(file, now = Date.now()) {
  const reds = [];
  const stats = { open: 0, named: 0, closed: 0, rows: 0 };
  if (!existsSync(file)) return { reds: [`登记册缺失：${path.relative(REPO, file)}——fail-closed 计红（登记册必须在册）`], stats };
  let txt;
  try { txt = readFileSync(file, 'utf8'); } catch (e) { return { reds: [`登记册读取失败：${e.message}`], stats }; }
  let inFence = false;
  let headerSeen = false;
  for (const raw of txt.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('```')) { inFence = !inFence; headerSeen = false; continue; }
    if (inFence) continue;
    if (!line.startsWith('|')) { if (line) headerSeen = false; continue; }
    const cells = line.split('|').slice(1, -1).map((c) => c.trim());
    if (cells.length < 5) continue;
    if (cells.every((c) => /^:?-{2,}:?$/.test(c))) continue; // 分隔行
    if (cells.some((c) => /首红时间/.test(c)) && cells.some((c) => /状态/.test(c))) { headerSeen = true; continue; }
    if (!headerSeen) continue; // 表头没认出来的表格不猜（防把别的表当登记册）
    stats.rows += 1;
    const [id, firstRed, owner, deadline, status] = cells;
    if (!/^(open|closed|named)$/i.test(status)) {
      reds.push(`登记册行不可解析：id=${id} 状态="${status}" ∉ {open,closed,named}——fail-closed 计红`);
      continue;
    }
    const st = status.toLowerCase();
    stats[st] += 1;
    if (st !== 'open') continue; // named=已有人认领处理中；closed=已闭环——都不算超期红
    const t = Date.parse(firstRed);
    if (Number.isNaN(t)) {
      reds.push(`登记册 open 项 id=${id} 首红时间不可解析："${firstRed}"（需 ISO8601 带时区）——fail-closed 计红`);
      continue;
    }
    const ageH = (now - t) / 3600_000;
    if (ageH > REGISTER_AGE_LIMIT_H) {
      reds.push(`open 红项超期：id=${id} 首红 ${firstRed}（已 ${ageH.toFixed(1)}h > ${REGISTER_AGE_LIMIT_H}h）责任人=${owner || '未指定'} 期限=${deadline || '未填'}——48h 内点名(named)或闭环(closed)，否则门红`);
    }
  }
  return { reds, stats };
}

// ── 主流程 ──────────────────────────────────────────────────────────────────
process.stdout.write(`scene_gate · repeat=${repeat} only=${only ? only.join(',') : '(全部)'} register=${path.relative(REPO, registerPath)}\n`);
if (disc.why) { process.stderr.write(`发现失败：${disc.why}\n`); process.exit(1); }
if (!tests.length) {
  process.stderr.write(`发现面为空：${path.relative(REPO, TEST_DIR)} 下无 *.test.mjs / regression-*.mjs${only ? `（--only ${only.join(',')} 过滤后）` : ''}——空转不是绿，计红\n`);
  process.exit(1);
}
process.stdout.write(`发现 ${tests.length} 个测试文件：\n`);
for (const f of tests) process.stdout.write(`  · ${path.relative(REPO, f)}\n`);

const t0 = Date.now();
const roundResults = []; // 每轮：[{file, green, detail, red}]
for (let round = 1; round <= repeat; round += 1) {
  process.stdout.write(`\n━━━ 第 ${round}/${repeat} 轮 ━━━\n`);
  const results = [];
  for (const f of tests) {
    const r = await runFile(f);
    const v = verdictOf(r);
    results.push({ file: f, ...v });
    process.stdout.write(`${v.green ? 'PASS' : 'FAIL'} ${path.basename(f)} — ${v.detail}\n`);
  }
  roundResults.push(results);
}

// flake 量化（--repeat N>1）：各轮失败集合（文件名集合）不一致 ⇒ 计红＋列每轮差异。
let flakeRed = null;
if (repeat > 1) {
  const failSets = roundResults.map((rs) => new Set(rs.filter((r) => r.red).map((r) => path.basename(r.file))));
  const ref = failSets[0];
  const inconsistent = failSets.some((s) => s.size !== ref.size || [...s].some((x) => !ref.has(x)));
  if (inconsistent) {
    const lines = [`失败集合跨轮不一致（flake）——计红（MusicBox 门票纪律：[RS]§2.4 连跑轮次失败集合每轮不同）：`];
    for (let i = 1; i < roundResults.length; i += 1) {
      const prev = failSets[i - 1], cur = failSets[i];
      const added = [...cur].filter((x) => !prev.has(x));
      const removed = [...prev].filter((x) => !cur.has(x));
      lines.push(`  轮${i + 1} vs 轮${i}：${added.length || removed.length ? `+新红[${added.join(',') || '-'}] -消红[${removed.join(',') || '-'}]` : '（无差异）'}`);
    }
    flakeRed = lines.join('\n');
    process.stdout.write(`\n${flakeRed}\n`);
  } else {
    const stable = [...ref];
    process.stdout.write(`\nflake 检查：${repeat} 轮失败集合一致${stable.length ? `（稳定红：${stable.join(',')}）` : '（全绿）'}\n`);
  }
}

const reg = checkRegister(registerPath);
process.stdout.write(`\n━━━ 红登记册 ━━━\n`);
process.stdout.write(`${path.relative(REPO, registerPath)}：rows=${reg.stats.rows} open=${reg.stats.open} named=${reg.stats.named} closed=${reg.stats.closed}\n`);
for (const r of reg.reds) process.stdout.write(`FAIL 登记册 — ${r}\n`);
if (!reg.reds.length) process.stdout.write('PASS 登记册 — 无超期 open 项、无不可解析行\n');

const allRoundsRed = roundResults.flat().filter((r) => r.red);
const totalRuns = roundResults.length * tests.length;
const redCount = allRoundsRed.length + reg.reds.length + (flakeRed ? 1 : 0);
const verdict = redCount ? 'FAIL' : 'PASS';
process.stdout.write(`\n━━━ 总览 ━━━\n`);
process.stdout.write(`runs=${totalRuns}（${repeat} 轮 × ${tests.length} 文件） 测试红=${allRoundsRed.length} flake红=${flakeRed ? 1 : 0} 登记册红=${reg.reds.length}\n`);
process.stdout.write(`summary: total=${totalRuns} pass=${totalRuns - allRoundsRed.length} fail=${allRoundsRed.length} flake=${flakeRed ? 1 : 0} register-red=${reg.reds.length} (${Date.now() - t0}ms)\n`);
process.stdout.write(`verdict:${verdict}\n`);
process.stdout.write(JSON.stringify({
  script: 'tools/scene_gate.mjs', verdict, repeat,
  tests: tests.map((f) => path.relative(REPO, f)),
  rounds: roundResults.map((rs) => rs.map((r) => ({ file: path.basename(r.file), green: r.green, detail: r.detail }))),
  flake: flakeRed, register: { path: path.relative(REPO, registerPath), stats: reg.stats, reds: reg.reds },
  ms: Date.now() - t0,
}) + '\n');
process.exitCode = redCount ? 1 : 0;