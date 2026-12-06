// 验收脚本统一骨架（Lane A · 验收基座）
// ────────────────────────────────────────────────────────────────────────────
// 为什么自己写而不引 node:test：判据要输出**门禁能吃的东西**（`verdict:` 行 + 一行
// JSON），并且必须区分 pass / fail / skipped(reason) 三态 —— 把 skipped 写成 pass
// 是本项目明令禁止的（plan §7：后门式放行、把 skipped 写成 pass 一律算造假）。
//
// 约定
//   · 一条断言 = 一行 `ok|FAIL|SKIP  case/label  — detail`
//   · 结尾固定三行：`summary: pass=… fail=… skipped=…`、`verdict:<TOKEN>`、`{json}`
//   · exit code：0 全绿（含 skipped-only）／1 有红／2 用法错／3 脚本自身崩
//   · 断言红 ≠ 脚本崩：崩了必须 exit 3，绝不许"抛异常→悄悄算过"
'use strict';
import { floorFor, ranCount } from './case_floor.mjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 退出码分级表（**加新码之前先查这张表**，表在 README §4c-4）：
//   0 pass 判定通过 · 1 fail 被测逻辑红 · 2 config-error 装配/依赖未落地（缺注入件、词表缺码、槽位没登记）
//   3 crash 脚本崩（未捕获异常）· 4 usage-error 用法错（漏参数/未知 case）—— lead 裁定 2026-12-04 分出，
//     理由：少敲一个参数与"某条线的装配没落地"在汇总里长得一模一样，就没人看得出后者需要人去查。
export const EXIT = { PASS: 0, FAIL: 1, USAGE: 2, CRASH: 3, USAGE_ERROR: 4 };

// ── harness 指纹（可归因性）────────────────────────────────────────────────
// 2026-12-03 实锤过一次：同一条命令、同一份被测实现，三次跑出 exit=1 / 9 条 pass / 5 条 pass，
// 唯一变量是当时正在改 `m0_core.mjs`。**没有版本号的绿等于没有绿**：判不了是谁判的、也复现不出来。
// 所以每个脚本的 stdout 与 JSON 都带 `harnessFingerprint`（sha256 短 12 + mtime）。
// 都在本目录下（HERE = tools/accept/lib），存裸文件名即可，别写成 lib/xxx 拼出 lib/lib/xxx
export const HARNESS_LIBS = Object.freeze(['contract.mjs', 'harness.mjs', 'laydown.mjs', 'util.mjs']);
const HERE = path.dirname(fileURLToPath(import.meta.url));

/** 读文件算指纹；读不到必须显式标 unreadable，不许静默省略（省略＝漏检）。 */
export function fingerprintOf(files) {
  const out = [];
  const seen = new Set();
  for (const abs of [...new Set(files)]) {
    if (seen.has(path.basename(abs))) continue;                       // 同名的只留第一份，指纹行别重复
    seen.add(path.basename(abs));
    const entry = { file: path.basename(abs), rel: path.relative(path.resolve(HERE, '..', '..'), abs) || path.basename(abs) };
    try {
      const buf = fs.readFileSync(abs);
      entry.sha256 = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 12);
      entry.bytes = buf.length;
      entry.mtime = fs.statSync(abs).mtime.toISOString();
    } catch (e) {
      entry.sha256 = 'unreadable';
      entry.bytes = 0;
      entry.mtime = null;
      entry.error = String(e.message || e);
    }
    out.push(entry);
  }
  return { algo: 'sha256/12', node: process.version, computedAt: new Date().toISOString(), files: out };
}
/** 本次运行实际执行的 harness 版本：三个 lib + 被调用的脚本自身。 */
export function harnessFingerprint(scriptPath) {
  const libs = HARNESS_LIBS.map((r) => path.join(HERE, r));
  const me = scriptPath || (process.argv[1] && path.resolve(process.argv[1]));
  return fingerprintOf([...new Set([...libs, ...(me ? [me] : [])])]);
}
/**
 * 错误分级（lead 裁决 2026-12-04）：配置/依赖类失败**不许**和被测逻辑失败混在 exit 1/3 里。
 *   config  → exit 2 / verdict:config-error（判据或装配没弄好：槽位、注入件、词表、依赖未落地）
 *   logic   → exit 1 / verdict:fail（被测实现的逻辑没达标，这才是判据要抓的东西）
 *   crash   → exit 3 / verdict:crash（没归好类的异常，宁可吵闹）
 * 每条 FAIL 行都会打 `分级：<cls>（<code>）→ exit N —— <依据>`，让记账的人一眼看清是谁的锅。
 */
export const ERROR_CLASS = Object.freeze({
  IMPL_UNRESOLVED: 'config', IMPL_FAKE_NOT_ALLOWED: 'config', HARNESS_INJECTION_MISSING: 'config',
  VOCAB_UNKNOWN: 'config', DEPENDENCY_MISSING: 'config', BAD_SPEC_ASSEMBLY: 'config',
  EGRESS_DENIED: 'logic', TIMEOUT: 'logic', BAD_SPEC: 'logic', QUOTA: 'logic', VRAM_DENIED: 'logic',
  CONSENT_MISSING: 'logic', PUBLISH_BLOCKED: 'logic', GHOST_ASSET: 'logic', NODE_MISSING: 'logic',
});
/**
 * 栈顶落在哪棵树下，决定这错算谁的：**只看栈顶**（第一帧非 node 内部的），
 * 否则被测实现自己抛的 ReferenceError 会被算成我的（2026-12-04 实锤：core 的 kernel.mjs 用了
 * 未 import 的 EXTERNAL_ID_KINDS，一度被我这条判成 harness 红）。
 * @returns {'harness'|'target'|'unknown'}
 */
export function faultOwner(e) {
  const st = String((e && e.stack) || '');
  const frame = st.split('\n').find((l) => /\(?file:\/\/|[\\/][\w.-]+\.mjs[:\d)]/.test(l) && !/node:internal/.test(l)) || '';
  if (/[\\/]tools[\\/]accept[\\/]/.test(frame)) return 'harness';
  if (/[\\/](dsh-media-core|src|packages|test-fixtures)[\\/]/.test(frame)) return 'target';
  return 'unknown';
}
export function classifyError(e) {
  const code = (e && e.code) || (typeof e === 'string' && /^[A-Z][A-Z0-9_]{2,}$/.test(e) ? e : null)
    || (typeof (e && e.message) === 'string' && /^([A-Z][A-Z0-9_]{2,}):/.exec(String(e.message)) ? /^([A-Z][A-Z0-9_]{2,}):/.exec(String(e.message))[1] : null);
  const name = (e && e.name) || '';
  const msg = String((e && e.message) || '');
  // harness 自己的脚本坏了（重命名漏改 / 成员拼错 / 引用未定义）：必须点名判 harness 红，
  // 绝不能以"被测配置错误"或"被测逻辑失败"的面目出现 —— 否则所有人去查自己的注入（2026-12-04 实锤：
  // bootCore 返工后 m0_cloud 仍引用旧名 coreImpl，四条 cloud 用例全被记成 config-error）。
  const owner = faultOwner(e);
  const refLike = name === 'ReferenceError' || /\bis not defined\b/.test(msg) || /\bis not a function\b/.test(msg) || name === 'SyntaxError';
  const typeish = name === 'TypeError';
  if (owner === 'harness' && (refLike || typeish)) {
    return { code: code || name || 'HARNESS_SCRIPT_ERROR', cls: 'harness', exit: 2,
      why: '栈顶在 tools/accept/** —— 判据脚本自身的引用/类型错误（重命名漏改、成员拼错、未定义引用）⇒ 判 harness 红并点名脚本，与被测实现无关' };
  }
  if (owner === 'target' && (refLike || typeish)) {
    return { code: code || name || 'TARGET_SCRIPT_ERROR', cls: 'logic', exit: 1,
      why: '栈顶在被测实现树下 —— 被测代码自己抛的引用/类型错误（例如用了未 import 的符号），属被测缺陷，不记在判据头上' };
  }
  const cls = (code && ERROR_CLASS[code]) || 'crash';
  const exit = cls === 'config' ? 2 : cls === 'logic' ? 1 : 3;
  const why = cls === 'config'
    ? '属装配/依赖类：槽位未登记、注入件缺失、判据用了不存在的词，或依赖的 lane 能力未落地 ⇒ 不是被测逻辑失败'
    : cls === 'logic' ? '属被测逻辑类：判据要求的语义未达标 ⇒ 该记在被测实现头上'
      : '未归类的异常：宁可吵闹也不静默放过 ⇒ 归 harness 或被测都要查';
  return { code, cls, exit, why };
}

export function fingerprintLine(fp) {
  const at = (n) => { const f = (fp?.files || []).find((x) => x.file === n); return f ? `${f.file.replace(/\.mjs$/, '')}=${f.sha256}` : `${n.replace(/\.mjs$/, '')}=缺`; };
  return `harness: ${(fp?.files || []).map((f) => at(f.file)).join(' ')} node=${fp?.node} @${fp?.computedAt}`;
}
/**
 * 指纹自检（artifact_clean --selfcheck 调它）：跑一个最便宜的脚本，确认
 * ① 输出与 JSON 里都带指纹；② 里面的 sha256 与盘上实际内容一致（改了脚本忘了这机制 = 红）。
 */
export async function fingerprintSelfCheck({ spawn, execPath, script, expectScript }) {
  const cases = [];
  const r = await new Promise((resolve) => {
    const p = spawn(execPath, [script, '--fixture', 'real'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    p.stdout.on('data', (d) => { out += d.toString(); });
    p.on('exit', (code) => resolve({ code, out }));
  });
  const jsonLine = (r.out || '').split('\n').reverse().find((l) => l.startsWith('{') && l.endsWith('}'));
  let payload = null;
  try { payload = JSON.parse(jsonLine || 'null'); } catch { payload = null; }
  const fp = payload && payload.harnessFingerprint;
  cases.push({ name: 'harness 指纹出现在 JSON 里', pass: Boolean(fp && Array.isArray(fp.files) && fp.files.length >= 3), got: fp ? `${fp.files.length} 个文件` : '缺 harnessFingerprint' });
  cases.push({ name: 'stdout 有 harness: 行（人眼也能归因）', pass: /^harness: .*sha|.*=/m.test(r.out || '') && /\bharness: /.test(r.out || ''), got: /\bharness: /.test(r.out || '') ? '有' : '缺' });
  // 与盘上重算比对：不一致 = 有人改了脚本却没让指纹跟上来
  const libPaths = HARNESS_LIBS.map((x) => path.join(HERE, x));
  const recompute = fingerprintOf([...new Set([...libPaths, expectScript].filter(Boolean))]);
  const byName = new Map((fp?.files || []).map((f) => [f.file, f.sha256]));
  const drift = recompute.files.filter((f) => byName.has(f.file) && byName.get(f.file) !== f.sha256);
  cases.push({ name: '指纹与盘上实际内容一致（防改了脚本忘机制）', pass: Boolean(fp) && drift.length === 0, got: drift.length ? drift.map((d) => `${d.file}:${byName.get(d.file)}≠${d.sha256}`).join(', ') : (fp ? '一致' : '无指纹可比') });
  cases.push({ name: '被测脚本自身也在指纹里', pass: Boolean(fp?.files?.some((f) => f.file === path.basename(expectScript || ''))) && !fp.files.some((f) => f.sha256 === 'unreadable'), got: fp?.files?.map((f) => `${f.file}=${f.sha256}`).join(' ') });
  return cases.map((c) => ({ ...c, pass: Boolean(c.pass) }));
}

export class AssertionError extends Error {
  constructor(msg) { super(msg); this.name = 'AssertionError'; this.isAssertion = true; }
}

export function ok(cond, msg) { if (!cond) throw new AssertionError(msg || `expected truthy, got ${JSON.stringify(cond)}`); }
export function eq(actual, expected, msg) {
  if (actual !== expected) throw new AssertionError(`${msg || 'eq'}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}
export function deepEq(actual, expected, msg) {
  const a = stableStringify(actual), b = stableStringify(expected);
  if (a !== b) throw new AssertionError(`${msg || 'deepEq'} mismatch\n    actual  = ${trunc(a)}\n    expected= ${trunc(b)}`);
}
export function match(str, re, msg) {
  if (!re.test(String(str))) throw new AssertionError(`${msg || 'match'}: /${re.source}/ did not match ${trunc(String(str))}`);
}
export function noMatch(str, re, msg) {
  if (re.test(String(str))) throw new AssertionError(`${msg || 'noMatch'}: /${re.source}/ unexpectedly matched`);
}
export function includes(arr, v, msg) {
  const list = Array.isArray(arr) ? arr : Array.from(arr || []);
  if (!list.includes(v)) throw new AssertionError(`${msg || 'includes'}: ${JSON.stringify(v)} not in ${trunc(stableStringify(list))}`);
}
/** 断言 fn 抛出且 code 命中（闸门类断言的常用形状）。 */
export function throwsCode(fn, code, msg) {
  let threw = null;
  try { const r = fn(); if (r && typeof r.then === 'function') throw new AssertionError('throwsCode: 请改用 throwsCodeAsync'); }
  catch (e) { threw = e; }
  if (!threw) throw new AssertionError(`${msg || 'throwsCode'}: expected throw with code ${code}, got none`);
  if (code && threw.code !== code) throw new AssertionError(`${msg || 'throwsCode'}: expected code ${code}, got ${threw.code} (${threw.message})`);
  return threw;
}
export async function throwsCodeAsync(fn, code, msg) {
  let threw = null;
  try { await fn(); } catch (e) { threw = e; }
  if (!threw) throw new AssertionError(`${msg || 'throwsCodeAsync'}: expected throw with code ${code}, got none`);
  if (code && threw.code !== code) throw new AssertionError(`${msg || 'throwsCodeAsync'}: expected code ${code}, got ${threw.code} (${threw.message})`);
  return threw;
}
export function fail(msg) { throw new AssertionError(msg); }

export function stableStringify(v) {
  const seen = new WeakSet();
  const walk = (x) => {
    if (x === undefined) return '__undefined__';
    if (typeof x === 'function') return '__fn__';
    if (x === null || typeof x !== 'object') return x;
    if (seen.has(x)) return '__circular__';
    seen.add(x);
    if (Array.isArray(x)) return x.map(walk);
    const out = {};
    for (const k of Object.keys(x).sort()) if (!k.startsWith('__')) out[k] = walk(x[k]);
    return out;
  };
  return JSON.stringify(walk(v));
}
const trunc = (s, n = 300) => (s.length > n ? s.slice(0, n) + `…(+${s.length - n})` : s);

/** 造一个带 code 的失败（与被测实现的 FailureCode 对齐）。 */
export function failure(code, detail = '', extra = {}) {
  const e = new Error(`${code}: ${detail}`);
  e.code = code;
  Object.assign(e, extra);
  return e;
}

export function createHarness({ script, caseName, argv = {}, quiet = false, scriptPath } = {}) {
  const checks = [];
  const impls = {};
  const facts = {};
  let group = caseName || null;
  const say = (line) => { if (!quiet) process.stdout.write(line + '\n'); };
  // 开跑即取指纹：这份绿是哪个版本的 harness 判的，必须能归因、能复现
  const fingerprint = harnessFingerprint(scriptPath);
  say(fingerprintLine(fingerprint));

  const h = {
    script, caseName,
    /**
     * 声明被测实现来自哪里。三态，缺一不可对：
     *   real  = 显式/自动发现的**真实现，且已成功加载并通过契约核**
     *   fake  = Lane A 注入的骨架替身（--strict 下计红）
     *   error = 显式指定的实现解析不到 / 加载失败 / 缺约定导出（→ exit 2，配置错误）
     */
    impl(name, kind, where) {
      impls[name] = { kind, where };
      if (kind === 'error') say(`impl ${name}=ERROR reason=${where || 'unspecified'}`);
      else say(`impl ${name}=${kind}${where ? ' ' + where : ''}`);
      return h;
    },
    fact(k, v) { facts[k] = v; say(`fact ${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`); return v; },
    useGroup(g) { group = g; return h; },
    log(line) { say(`    ${line}`); return h; },

    /** 一条断言。fn 里用 assert 系列；返回 {skipped:true, reason} 记为 skipped。 */
    async test(label, fn) {
      const full = group ? `${group}/${label}` : label;
      try {
        const r = await fn();
        if (r && r.skipped) {
          checks.push({ name: full, status: 'skipped', reason: r.reason || 'unspecified' });
          say(`SKIP ${full}${r.reason ? '  — ' + r.reason : ''}`);
        } else {
          checks.push({ name: full, status: 'pass', detail: r && r.detail });
          say(`ok   ${full}${r && r.detail ? '  — ' + r.detail : ''}`);
        }
      } catch (e) {
        // 装配/依赖/词表类的错不许伪装成"用例红"：那会被当成被测实现的锅（账本线实测：
        // boot 期 DEPENDENCY_MISSING 被记成"脚本自身异常" exit 3，分级失真）。一律上抛给 runMain 分级。
        {
          const cls = classifyError(e).cls;
          // config（装配/依赖/造词）与 harness（我脚本自己引用错）都不许伪装成用例红
          if (cls === 'config' || cls === 'harness') throw e;
        }
        const isAssertion = e && (e.isAssertion || e.name === 'AssertionError');
        checks.push({ name: full, status: 'fail', detail: String(e && e.message || e), assertion: !!isAssertion, code: e && e.code });
        say(`FAIL ${full}  — ${String(e && e.message || e).split('\n').join('\n     ')}`);
        if (!isAssertion && !e?.code && e && e.stack) say(`     [非断言异常] ${e.stack.split('\n').slice(1, 3).join(' | ')}`);
      }
      return h;
    },
    /** 变异副本必须抛：机判只测正例＝哑机检（core 线元审计器 M3 认这个形状）。 */
    async throwsAsync(name, fn, expect = null) {
      return this.test(name, async () => {
        let threw = null;
        try { await fn(); } catch (e) { threw = e; }
        if (!threw) return { status: 'fail', detail: '变异副本没抛 ⇒ 这道机判是摆设（正例通过不代表它拦得住）' };
        const got = `${(threw && threw.code) || ''} ${(threw && threw.message) || ''}`;
        if (expect && !expect.test(got)) return { status: 'fail', detail: `抛了但不是预期的码/文案：${got.slice(0, 140)}` };
        return { detail: `变异副本被拦：${got.slice(0, 110)}` };
      });
    },
    /** 已判定过的断言名（判据脚本用来补"因环境缺失而没跑到的那几条"，别让它们静默消失）。 */
    names() { return checks.map((c) => c.name); },
    skip(label, reason) {
      const full = group ? `${group}/${label}` : label;
      checks.push({ name: full, status: 'skipped', reason: reason || 'unspecified' });
      say(`SKIP ${full}  — ${reason || 'unspecified'}`);
      return h;
    },
    /** 只读快照：脚本要按"哪条红了"改判定语义时用（如 attest 的 REJECT/ACCEPT 分叉）。 */
    checks() { return checks.map((c) => ({ ...c })); },

    /** 收尾：打 summary + verdict + JSON，返回 exit code。verdictToken/forceExit 供反例门禁改写。 */
    finish({ verdictToken, forceExit = null, extra = {} } = {}) {
      // --strict：拿替身判绿一律算红。真实现该落地的位置（见 lib/contract.mjs CANDIDATES）
      // 空着就是红，别让它悄悄过。
      if (argv && argv.strict) {
        for (const [name, meta] of Object.entries(impls)) {
          if (meta.kind === 'fake' && !checks.some((c) => c.name === `impl/${name} 用替身`)) {
            checks.push({ name: `impl/${name} 用替身`, status: 'fail', detail: `--strict：被测物 ${name} 仍是 Lane A 骨架替身（${meta.where || 'fake'}）→ 真实现未落地，不得判绿`, code: 'IMPL_FAKE_NOT_ALLOWED' });
            say(`FAIL impl/${name} 用替身  — --strict 下 fake 计红（真实现请落到 lib/contract.mjs CANDIDATES 或 --impl ${name}=<路径>）`);
          }
        }
      }
      const pass = checks.filter((c) => c.status === 'pass').length;
      const failed = checks.filter((c) => c.status === 'fail');
      const skipped = checks.filter((c) => c.status === 'skipped');
      // **最小断数闸门**（lead 裁决 2026-12-04）：低于下限＝判据自己哑了，按 harness 红处理，
      // 绝不允许 `pass=0 / verdict:pass` 这种不可能状态存在。下限表在 lib/case_floor.mjs。
      const floor = floorFor(script, caseName);
      const ran = ranCount({ pass, fail: failed.length, skipped: skipped.length });
      if (ran < floor) {
        checks.push({ name: 'assertions/最小断言数', status: 'fail', code: 'TOO_FEW_ASSERTIONS', detail: `实跑 ${ran} 条 < 下限 ${floor} 条（lib/case_floor.mjs）⇒ 判据哑了或被截断，判 harness 红` });
        say(`FAIL assertions/最小断言数  — 实跑 ${ran} 条 < 下限 ${floor} 条（判据脚本自己崩/被截断就是这种情况）`);
      }
      const pass2 = checks.filter((c) => c.status === 'pass').length;
      const failed2 = checks.filter((c) => c.status === 'fail');
      const skipped2 = checks.filter((c) => c.status === 'skipped');
      let verdict = 'pass';
      if (failed2.length) verdict = 'fail';
      else if (checks.length === 0) verdict = 'fail'; // 一条断言都没有 = 判据没落地，等同红
      else if (pass === 0 && skipped.length) verdict = 'skipped';
      if (verdictToken) verdict = verdictToken; // 由脚本给出语义 token（如 REJECT_FAKE_COMFYUI）
      say(`summary: pass=${pass2} fail=${failed2.length} skipped=${skipped2.length}`);
      say(`verdict:${verdict}`);
      const payload = {
        script, case: caseName, verdict, argv: redact(argv),
        harnessFingerprint: fingerprint,
        impls, checks: checks.map((c) => ({ name: c.name, status: c.status, reason: c.reason, code: c.code })),
        failures: failed2.map((c) => ({ name: c.name, detail: c.detail })),
        skipped: skipped2.map((c) => ({ name: c.name, reason: c.reason })),
        facts, ...extra,
      };
      say(JSON.stringify(payload));
      if (forceExit !== null) return forceExit;   // 反例门禁语义：如"被判拒即为正确结果"
      // 断言数不足下限＝判据哑了：按 harness 红（exit 2）而不是普通逻辑红（exit 1）——
      // "一条断言都没跑却判绿"必须是**不可能状态**（lead 裁决 2026-12-04）。
      if (checks.some((c) => c.code === 'TOO_FEW_ASSERTIONS')) return EXIT.USAGE;
      if (failed2.length) return EXIT.FAIL;
      if (!checks.length) return EXIT.FAIL;
      return EXIT.PASS;
    },
  };
  return h;
}

/** 崩溃兜底：脚本 main() 未捕获异常 → exit 3，并照样打 verdict 行供门禁识别。 */
export async function runMain(script, caseName, mainFn, argv) {
  try {
    return await mainFn();
  } catch (e) {
    // 显式指定的实现不可用 = **配置错误**，不是用例失败：exit 2 + impl …=ERROR。
    // 绝不能悄悄退回替身判绿（拼错路径就绿 = 门禁形同虚设）。
    const ec = classifyError(e);
    const info = (e && e.implError) || {};
    if (ec.cls === 'harness' || ec.cls === 'config') {
      if (info.name) process.stdout.write(`impl ${info.name}=ERROR reason=${(info.reasons || [String(e.message)]).join(' | ')}\n`);
      process.stdout.write(`HARNESS-ERROR ${ec.code || '未分类'}  — ${String(e && e.message || e)}\n`);
      process.stdout.write(`FAIL ${script}${caseName ? '/' + caseName : ''}  — 分级：${ec.cls}（${ec.code || '未分类'}）→ exit ${ec.exit} —— ${ec.why}\n`);
      process.stdout.write(`summary: pass=0 fail=1 skipped=0\n`);
      process.stdout.write(`verdict:config-error\n`);
      process.stdout.write(JSON.stringify({ script, case: caseName || null, verdict: 'config-error', errorClass: ec, error: String(e && e.message || e), impl: info, argv: redact(argv), harnessFingerprint: harnessFingerprint() }) + '\n');
      return EXIT.USAGE;
    }
    {
      const unused = {};
      process.stdout.write(`impl ${info.name || '?'}=ERROR reason=${(info.reasons || [String(e.message)]).join(' | ')}\n`);
      process.stdout.write(`HARNESS-ERROR ${e.code}  — ${String(e.message)}\n`);
      process.stdout.write(`FAIL ${script}${caseName ? '/' + caseName : ''}  — 配置错误：${String(e.message)}\n`);
      process.stdout.write(`summary: pass=0 fail=1 skipped=0\n`);
      process.stdout.write(`verdict:config-error\n`);
      process.stdout.write(JSON.stringify({ script, case: caseName, verdict: 'config-error', error: String(e.message), impl: info, argv: redact(argv), harnessFingerprint: harnessFingerprint() }) + '\n');
      return EXIT.USAGE;
    }
    const isAssertion = e && (e.isAssertion || e.name === 'AssertionError');
    process.stdout.write(`FAIL ${script}${caseName ? '/' + caseName : ''}  — 脚本自身异常：${String(e && e.stack || e)}\n`);
    process.stdout.write(`summary: pass=0 fail=1 skipped=0\n`);
    process.stdout.write(`verdict:crash\n`);
    process.stdout.write(JSON.stringify({ script, case: caseName, verdict: 'crash', error: String(e && e.message || e), argv: redact(argv), assertion: !!isAssertion, harnessFingerprint: harnessFingerprint() }) + '\n');
    return EXIT.CRASH;
  }
}

function redact(argv) {
  const out = {};
  for (const [k, v] of Object.entries(argv || {})) {
    if (/key|token|secret/i.test(k)) out[k] = v ? `<set:${String(v).length}>` : null;
    else out[k] = v;
  }
  return out;
}
