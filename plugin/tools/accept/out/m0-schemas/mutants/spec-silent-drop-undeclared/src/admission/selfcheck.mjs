#!/usr/bin/env node
/**
 * M1-08 显存准入 + 配额护栏的**自校验回放**（core 线自测，不是判据脚本；`tools/accept/**` 归 Lane A）。
 *
 * 数据来源：`docs/attest/geekpro-2026-12-03.json`、`docs/attest/gen-geekpro-2026-12-03.json`
 * —— 全部**读真机 attest**，不编响应。只有"反例"（守卫必须抛的场合）用构造值，且每条都标了 `构造`。
 *
 * 跑法：`node dsh-media-core/src/admission/selfcheck.mjs`  → 末行 `verdict:pass` 且 exit 0。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { collectObservation, reconcileDenominator, assertNoGuesswork, normalizeComputeApp, OBSERVATION_LEVELS, finiteNumber } from './observe.mjs';
import { finiteOrNull, requireFinite, usageRecord, vramProfileFromAttest, assertProfileHonest, evaluateQuotaGuardrail, assertChargeAccounting, threeOptions } from './estimate.mjs';
import { assertCovers, runFailureFor, IPC_CODES_MAPPED, assertTableSound, assertObserved, recordIpcOccurrence } from '../core/ipc_failure_map.mjs';
import { createMediaCore } from '../accept-impl/core.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// 往上找到真正含 `docs/attest` 的那一层（本文件在 plugin/dsh-media-core/src/admission/，
// attest 在 plugin/docs/attest/）—— 靠标记找，不数 `..` 的层数，挪目录也不会读错证据。
const ROOT = (() => {
  let d = HERE;
  for (let i = 0; i < 8; i++) {
    if (fs.existsSync(path.join(d, 'docs', 'attest'))) return d;
    const up = path.dirname(d);
    if (up === d) break;
    d = up;
  }
  throw new Error('找不到 docs/attest —— 回放只准用真机证据，找不到就响亮失败，不许改用编造的响应');
})();
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const attestHost = readJson(path.join(ROOT, 'docs/attest/geekpro-2026-12-03.json'));
const attestGen = readJson(path.join(ROOT, 'docs/attest/gen-geekpro-2026-12-03.json'));

/* ══ M. 自检的自检（lead 2026-12-04 定的统一约定，先在本文件顶部跑） ══
 * 我连着三次踩同一类坑：harness 的 truthy 哨兵、账本扫到 0 个键的哑机检、我用同步 `throws()` 验
 * async 函数。三条都属同一件事——**断言永远不可能失败，就等价于没有断言**。所以立三条粗筛：
 *   M1 异步一律 `throwsAsync`：同步 `throws()` 里出现 `async`/`await` ⇒ 判红（那个坑的直接免疫）
 *   M2 禁永真断言：`ok('…', true` / `!!` 包字面量 ⇒ 判红（truthy 哨兵的同类）
 *   M3 凡被调用的 `assert*` 机判，必须有一条"变异副本"断言证明它真会抛（只测正例＝哑机检）
 * 粗筛即可，目的是让人**无法无意写错**，不是替代评审。
 */
const SELF_SRC = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8');
// 构造样本：验审计器本身（审计器若是个哑机检，整套约定就是纸的）。正例样本保证它不误伤。
const SAMPLE_BAD_M1 = `throws('bad', async () => { await Promise.resolve(); }, /x/);`;
const SAMPLE_BAD_M2 = `ok('dumb', true, '永真');`;
const SAMPLE_BAD_M3 = `const r = assertSomethingReal({}); ok('x', r.ok === true);`;
const SAMPLE_GOOD = `throws('sync guard', () => assertSomethingReal({}), /拦/);\nawait throwsAsync('async guard', () => assertSomethingRealAsync({}), /拦/);\nok('real predicate', 1 + 1 === 2);`;

/** 扫出 `name(...)` 的**整个调用文本**（跳过字符串字面量，括号配平）。粗筛要准，先别误伤。 */
export function topLevelCalls(src, name) {
  const out = [];
  const re = new RegExp(`\\b${name}\\s*\\(`, 'g');
  let m;
  while ((m = re.exec(src))) {
    let i = m.index + m[0].length - 1, depth = 0, q = null, esc = false;
    for (; i < src.length; i++) {
      const c = src[i];
      if (q) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === q) q = null; continue; }
      if (c === "'" || c === '"' || c === '`') { q = c; continue; }
      if (c === '(') depth++;
      else if (c === ')') { depth--; if (depth === 0) { out.push(src.slice(m.index, i + 1)); break; } }
    }
  }
  return out;
}
/** 取调用里第一个顶层逗号之后的部分（= 回调/参数体），用于判"回调是不是异步"。 */
export function callbackArg(callText) {
  let depth = 0, q = null, esc = false, seenOpen = false;
  for (let i = 0; i < callText.length; i++) {
    const c = callText[i];
    if (q) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === q) q = null; continue; }
    if (c === "'" || c === '"' || c === '`') { q = c; continue; }
    if (c === '(') { depth++; seenOpen = true; continue; }
    if (c === ')') { depth--; continue; }
    if (seenOpen && c === ',' && depth === 1) return callText.slice(i + 1);
  }
  return '';
}

export function metaSelfAudit(raw) {
  // 只扫代码，不扫散文：剥块注释、整行注释、模板字符串正文（否则本文件里那些"反例写法"的说明
  // 与下面的构造样本会被自己的粗筛逮住 —— 误伤的审计器没人敢信，所以先归一化再筛）。
  const src = raw
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/`[^\n`]*`/g, "''")
    .split('\n').filter((l) => !/^\s*(\/\/|\*)/.test(l)).join('\n');
  const bad = [];
  // M1：异步一律 throwsAsync。用**括号配平**取到 `throws(...)` 整个调用、再切出回调那一段来判，
  // 不用"后 200 字符"那种窗口（窗口会 bleed 到下一行的 await ⇒ 误伤合规写法，误伤的审计器没人敢信）。
  for (const call of topLevelCalls(src, 'throws')) {
    const cb = callbackArg(call);
    if (/\basync\b|\bawait\b/.test(cb)) bad.push(`M1 同步 throws() 验 async 函数（永远"没抛"，我自己踩过）：${call.slice(0, 70).replace(/\s+/g, ' ')}`);
  }
  // M2：禁永真断言（predicate 是字面量真值）——truthy 哨兵的同类。
  for (const m of src.matchAll(/\bok\(\s*('[^']*'|"[^"]*")\s*,\s*(true|false|!!\s*(?:true|[^\s)]))/g)) bad.push(`M2 永真断言（predicate 是字面量真值）：${m[0].slice(0, 70)}`);
  // M3：凡被调用的 assert* 机判，必须有一条"变异副本"throws 断言证明它真会抛。
  // throws 形态认四种：throws / throwsAsync / throwsCode / throwsCodeAsync。
  // 后两个是 tools/accept/lib/harness.mjs 的标准抛断言原语（同步 throwsCode、异步 throwsCodeAsync），
  // 语义与 throws/throwsAsync 完全一致（都是"必须抛，且核对 code/文案"）。漏认它们会让
  // 用 harness 原语写反证的判据（m0_egress 的 assertAllowedUrl/assertEgressAllowed）被误报
  // "只测了正例"——那是审计器口径盲区，不是判据缺反证（lead 裁决 2026-12-05）。
  const helpers = new Set([...src.matchAll(/\b(assert[A-Za-z0-9_]+)\s*\(/g)].map((m) => m[1]));
  for (const h of helpers) {
    if (!new RegExp(`\\bthrows(?:Code)?(?:Async)?\\([^;]*?\\b${h}\\b`, 's').test(src)) {
      bad.push(`M3 机判 ${h}() 只测了正例：缺一条"变异副本"throws 断言证明它拦得住（扫 0 条也算过的哑机检就是这么来的）`);
    }
  }
  return bad;
}

let pass = 0, fail = 0;
/** 扫到 0 条不算过：哑机检的免疫针（断言"账本里能查到"的场合一律走它）。 */
const mustScan = (n, what, min = 1) => { if (!(n >= min)) throw new Error(`哑机检：${what} 只扫到 ${n} 条（< ${min}）——扫不到东西就当通过，等于没有机判`); return n; };
const ok = (name, cond, detail = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${detail ? `  — ${detail}` : ''}`); };
const throws = (name, fn, re) => { let e = null; try { fn(); } catch (x) { e = x; } ok(name, !!e && (!re || re.test(String(e.message))), e ? String(e.message).slice(0, 90) : '没抛'); };
// 异步断言必须 await：拿同步 throws() 去验 async 函数会永远"没抛"（我自己刚踩，留个显式的）
const throwsAsync = async (name, fn, re) => { let e = null; try { await fn(); } catch (x) { e = x; } ok(name, !!e && (!re || re.test(String(e.message))), e ? String(e.message).slice(0, 90) : '没抛'); };

{
  const violations = metaSelfAudit(SELF_SRC);
  const auditSelfTest = [
    ['M1a 审计器逮得住 async-throws（构造样本）', metaSelfAudit(SAMPLE_BAD_M1).filter((x) => x.startsWith('M1')).length === 1],
    ['M2a 审计器逮得住永真断言（构造样本）', metaSelfAudit(SAMPLE_BAD_M2).filter((x) => x.startsWith('M2')).length === 1],
    ['M3a 审计器逮得住只测正例的机判（构造样本）', metaSelfAudit(SAMPLE_BAD_M3).filter((x) => x.startsWith('M3')).length >= 1],
    ['M4a 审计器不误伤合规写法（正例样本必须零违规）', metaSelfAudit(SAMPLE_GOOD).length === 0],
  ];
  console.log(`${violations.length ? 'FAIL' : 'ok  '} M  自检的自检（M1 async-throws / M2 永真断言 / M3 变异副本齐备）${violations.length ? `\n     ${violations.join('\n     ')}` : `  — 机判 ${[...SELF_SRC.matchAll(/\bassert[A-Za-z0-9_]+\s*\(/g)].length ? new Set([...SELF_SRC.matchAll(/\b(assert[A-Za-z0-9_]+)\s*\(/g)].map((m) => m[1])).size : 0} 个都有反证`}`);
  for (const [n, c] of auditSelfTest) console.log(`${c ? 'ok  ' : 'FAIL'} ${n}${c ? '' : '  — 审计器是哑机检，整套约定作废'}`);
  fail += violations.length + auditSelfTest.filter(([, c]) => !c).length;
  if (violations.length) { console.log('\nsummary: pass=0 fail=' + violations.length + '\nverdict:fail'); process.exit(1); }   // 自检自己不合规 ⇒ 后面全都不必跑
}


/* ══ A. 四级降级 + 不重试成风暴 ══════════════════════════════════════ */
const attempts = new Map();
const bump = (k, n) => attempts.set(k, n);
const common = { now: Date.parse(`${attestHost.probedAt}Z`), bumpAttempt: bump, attempts: (k) => attempts.get(k) ?? 0, retryAfterMs: 60_000 };

const attemptState = { counts: {}, at: {} };
const obs1 = await collectObservation({
  ...common,
  attemptState,
  nvml: () => { throw new Error('NVML_UNAVAILABLE: Failed to initialize'); },        // attest notes 记的本机 gx10-85f3 实况
  nvidiaSmi: () => ({ ...attestHost.nvidia_smi, compute_apps: [] }),                   // 真机块：total 16311 / used 13738 / free 2313
});
ok('A1 降级链按 §2.9 顺序记录四级', ['nvml', 'nvidia-smi'].every((l) => obs1.chain.some((c) => c.level === l)) && obs1.chain.length >= 3, obs1.chain.map((c) => `${c.level}:${c.attempted ? (c.ok ? 'ok' : 'fail') : 'skip'}`).join(' '));
ok('A2 NVML 失败留下原因（不静默换源）', obs1.chain.find((c) => c.level === 'nvml')?.ok === false && /Failed to initialize/.test(obs1.chain.find((c) => c.level === 'nvml')?.reason || ''), obs1.chain.find((c) => c.level === 'nvml')?.reason);
ok('A3 CLI 级给出真机分母与余量', obs1.admission === 'observed' && obs1.vramTotalMiB === 16311 && obs1.vramFreeMiB === 2313 && obs1.sourceKind === 'measured', `total=${obs1.vramTotalMiB} free=${obs1.vramFreeMiB} source=${obs1.source}/${obs1.sourceKind}`);

const probesAgain = { nvml: () => { throw new Error('NVML_UNAVAILABLE: Failed to initialize'); }, nvidiaSmi: () => ({ ...attestHost.nvidia_smi, compute_apps: [] }) };
const cache = { lastGood: obs1 };
const obs2 = await collectObservation({ ...common, ...probesAgain, cache, attemptState });            // 同一批失败探针再调一次＝风暴现场
ok('A4 闸门未开时不重试成风暴（nvmlAttempts<=1）', (attemptState.counts.nvml ?? 0) === 1 && obs2.chain.some((c) => c.level === 'nvml' && /闸门未开/.test(c.reason || '')), `nvml 已试 ${attemptState.counts.nvml ?? 0} 次`);
ok('A4b 闸门窗口内交回上一次真实观测并明标 cached/stale（不谎称 unobserved，也不另猜数）', obs2.cached === true && obs2.stale === true && obs2.vramTotalMiB === 16311, `cached=${obs2.cached} total=${obs2.vramTotalMiB}`);

const obsNone = await collectObservation({ ...common, now: common.now + 10 * 60_000 });  // 一个探针都没注入
ok('A5 四级全不可用 ⇒ unobserved 且不编数', obsNone.admission === 'unobserved' && obsNone.vramTotalMiB === null && obsNone.vramFreeMiB === null && obsNone.perProcessAvailable === false, obsNone.note);
ok('A6 unobserved 时准入退化为串行（三选一给到）', threeOptions().length === 3, threeOptions()[1]);

/* ══ B. 未知就是未知 ════════════════════════════════════════════════ */
const apps = (attestHost.compute_apps || []).map((row) => normalizeComputeApp(typeof row === 'string' ? { process_name: row, used_memory: '[N/A]' } : row));  // attest: Windows used_memory 返回 [N/A]
ok('B1 used_memory=[N/A] ⇒ 逐进程显存为 null（不是 0）', apps.length > 0 && apps.every((a) => a.usedMiB === null && /不可得/.test(a.unavailableReason)), apps.map((a) => a.processName).join(','));
const obsForeign = { ...obs1, holders: apps.map((a) => ({ pid: a.pid, processName: a.processName, miB: a.usedMiB, attribution: a.usedMiB == null ? 'unknown' : null, holder: 'foreign', unavailableReason: a.unavailableReason })) };
ok('B2 邻居进程一律 foreign + attribution:unknown', obsForeign.holders.every((h) => h.holder === 'foreign' && h.attribution === 'unknown'), obsForeign.holders.map((h) => `${h.processName}:${h.miB}`).join(' '));
ok('B3 归因守卫放行真机形态', assertNoGuesswork(obsForeign) === true);
throws('B4 守卫拒绝"总量−我方"倒推（构造反例）', () => assertNoGuesswork({ ...obsForeign, attributionMode: 'total_minus_ours' }), /倒推/);
throws('B5 守卫拒绝把未知进程记成我方（构造反例）', () => assertNoGuesswork({ ...obsForeign, holders: [{ processName: 'ComfyUI', miB: null, attribution: 'ours' }] }), /我方占用/);

/* ══ C. 分母对账 ════════════════════════════════════════════════════ */
const rec = reconcileDenominator({ nvidiaTotalMiB: attestHost.nvidia_smi.total_MiB, systemStatsVramTotalGiB: attestHost.vram_total_GiB });
ok('C1 nvidia-smi 与 /system_stats 分母对账通过（≤1%）', rec.status === 'ok' && rec.b === 16312, `nvidia=${rec.a} MiB vs 15.93 GiB→${rec.b} MiB，差 ${rec.diffPct}%`);
ok('C2 单位陷阱被识别（GiB 当 MiB，构造）', reconcileDenominator({ nvidiaTotalMiB: 16.31, systemStatsVramTotalGiB: 15.93 }).status === 'unit_error');
const recBad = reconcileDenominator({ nvidiaTotalMiB: 16311, systemStatsVramTotalGiB: 15.0 });   // 构造：分母差 >1%
ok('C3 分母差 >1% ⇒ conflict（构造）', recBad.status === 'conflict' && recBad.diffPct > 1, `差 ${recBad.diffPct}%`);
throws('C4 分母冲突却报 observed ⇒ 守卫抛', () => assertNoGuesswork({ ...obs1, denominatorConflict: recBad, holders: [] }), /不猜数/);
ok('C5 非有限数一律不静默过', finiteNumber('abc') === null && finiteNumber(Infinity) === null && finiteNumber('2313') === 2313);

/* ══ D. queueWaitMs / usage.source / profile 口径 ══════════════════ */
const run0 = attestGen.runs[0];
const prof0 = attestGen.profiles[0];
const u = usageRecord({ gpuMs: run0.gpuMs, vramPeakMiB: run0.vramPeakMiB, source: { gpuMs: 'measured', vramPeakMiB: 'measured' } });
ok('D1 无排队 ⇒ queueWaitMs 写 null 不写 0（含 source 也为 null）', u.usage.queueWaitMs === null && u.source.queueWaitMs === null && u.usage.gpuMs === run0.gpuMs, `gpuMs=${u.usage.gpuMs}(${u.source.gpuMs}) queueWaitMs=${u.usage.queueWaitMs}`);
ok('D2 未声明来源默认 reported（core 不自称 measured）', usageRecord({ gpuMs: 100 }).source.gpuMs === 'reported');
throws('D3 越枚举的 usage.source ⇒ BAD_SPEC', () => usageRecord({ gpuMs: 1, source: { gpuMs: 'guessed' } }), /越出枚举/);
throws('D4 NaN 进不了预估', () => requireFinite(NaN, 'peakMiB'), /NaN|Infinity/);

const profile = vramProfileFromAttest(prof0, { baselineUsedMiB: run0.preSubmitUsedMiB });
ok('D5 实测 profile 照抄 attest（peakMiB 7807 / wallMs 59451 / warmMs 37072，source measured）', profile.peakMiB === 7807 && profile.wallMs === 59451 && profile.warmMs === 37072 && profile.source === 'measured', `peak=${profile.peakMiB} wall=${profile.wallMs} warm=${profile.warmMs}`);
ok('D6 边际值是派生列，没顶掉 peakMiB', profile.marginalMiB === 7807 - run0.preSubmitUsedMiB && profile.peakMiB !== profile.marginalMiB, `marginal=${profile.marginalMiB}（基线 ${run0.preSubmitUsedMiB}）≠ peak ${profile.peakMiB}`);
ok('D7 语义标注不许冒充冷启动', /不是"冷启动耗时"/.test(profile.semantics), profile.semantics.slice(0, 36));
ok('D8 profile 口径守卫放行真机值', assertProfileHonest(profile) === true);
throws('D9 守卫拒绝把边际值写进 peakMiB（构造反例）', () => assertProfileHonest({ peakMiB: 2230, marginalMiB: 2230, wallMs: 1 }), /边际/);
throws('D10 窗口峰值大于整轮峰值 ⇒ 抛（构造反例）', () => assertProfileHonest({ peakMiB: 9000, rawPeakOverWholeLoopMiB: 8000, wallMs: 1, source: 'measured' }), /口径反了/);

/* ══ E. 配额护栏：1.2× 挂起 + 三选一 + 以账本事件数为准 ═════════════ */
const g12 = evaluateQuotaGuardrail({ usedGpuMs: 130_000, quotaGpuMs: 100_000, maxJobGpuMs: run0.wallMs });
ok('E1 超 1.2× ⇒ paused + {code:QUOTA}', g12.paused === true && g12.code === 'QUOTA' && g12.thresholdGpuMs === 120_000, g12.reason);
ok('E2 不做 hard cancel（在途跑完当前这一个）', g12.inFlightPolicy === 'run_current_then_stop');
ok('E3 真实峰值 = 1.2× + 一个最大 job，且写进确认票', g12.realPeakGpuMs === Math.round(120_000 + run0.wallMs) && /不硬取消/.test(g12.ticketNotice), `realPeak=${g12.realPeakGpuMs}`);
ok('E4 三选一在挂起时给到', Array.isArray(g12.options) && g12.options.length === 3);
ok('E5 1.1× 不挂起（阈值不是 1.0）', evaluateQuotaGuardrail({ usedGpuMs: 110_000, quotaGpuMs: 100_000 }).paused === false);

// 用验收环境的 home/domains 夹具造一个真 core（只读用，不改它），E6/E7 才有"账本事件数"可数
const { makeHome, makeDomains } = await import(path.join(ROOT, 'tools/accept/lib/domains.mjs')).then(async (d) => ({ makeDomains: d.makeDomains, makeHome: (await import(path.join(ROOT, 'tools/accept/lib/util.mjs'))).makeHome }));
const home = makeHome('m1-admission');
const core = createMediaCore({ home, domains: makeDomains(home), clock: () => 1, log: () => {}, approval: { requests: [], decide: () => true } });
await Promise.all(Array.from({ length: 20 }, () => core.chargeQuota({ sessionId: 'ses_m1', idemKey: 'idem-m1', amount: 8000 })));
const acct = await assertChargeAccounting(() => core.eventsTable.entries(), { sessionId: 'ses_m1', idemKeys: ['idem-m1'], minRows: 1 });
mustScan(acct.rows, 'session=ses_m1 的 quota 事件');   // 扫 0 条不许算过（哑机检免疫）
ok('E6 20 并发同 idemKey 也只算一次扣费（以账本 charge 事件数为准）', acct.chargesBy['idem-m1'] === 1, JSON.stringify(acct.chargesBy));
const forged = [...(await core.eventsTable.entries()), [ 'k-fake', { kind: 'quota', rule: 'charge', outcome: 'charged', sessionId: 'ses_m1', idemKey: 'idem-m1' } ]];
await throwsAsync('E7 账本里同一幂等键出现两条 charge ⇒ 机判抛（自报没用）', () => assertChargeAccounting(forged, { sessionId: 'ses_m1' }), /重复记账/);

/* ══ F. IPC err.code → run failure.code 映射（归 core，全覆盖机判） ══ */
const { ERR_CODES } = await import('../worker/protocol.mjs');
ok('F1 IPC 码集合 ⊆ 映射表定义域（不 fallthrough）', assertCovers([...ERR_CODES]).covered === ERR_CODES.size, `覆盖 ${IPC_CODES_MAPPED.length}/${ERR_CODES.size}`);
throws('F2 未登记的 IPC 码 ⇒ 响亮抛（不 UNKNOWN、不透传）', () => runFailureFor('NO_SUCH_CODE'), /没有登记映射/);
throws('F2b assertCovers 的变异副本：集合里多一个码 ⇒ 必抛（证明覆盖性机判真在数）', () => assertCovers([...ERR_CODES, 'NOT_A_CODE']), /不全覆盖|多余|缺/);
throws('F2c assertCovers 的变异副本：少一个码（表里剩幽灵映射）⇒ 必抛，两个方向都数', () => assertCovers([...ERR_CODES].slice(1)), /不全覆盖|表外条目|幽灵/);
ok('F3 ABORTED 走取消口径，不进 run failure', runFailureFor('ABORTED').code === null && /cancelRun/.test(runFailureFor('ABORTED').because) && runFailureFor('ABORTED').observability === 'cancel');
ok('F4 lead 已裁的四条映 null（不给新码、不硬塞、不自造）', ['DNS', 'BAD_RESPONSE', 'MAX_BYTES_EXCEEDED', 'HASH_MISMATCH'].every((c) => runFailureFor(c).code === null), ['DNS', 'BAD_RESPONSE', 'MAX_BYTES_EXCEEDED', 'HASH_MISMATCH'].map((c) => `${c}→null`).join(' '));
ok('F6 表里不再留"待裁新词"的悬空申请', !JSON.stringify(IPC_CODES_MAPPED.map((c) => runFailureFor(c))).includes('PENDING_VOCAB'));
ok('F5 每条映射都有 stage（排障看得懂掉在哪一段）', IPC_CODES_MAPPED.every((c) => !!runFailureFor(c).stage));

/* ══ G. 契约槽位 admission（判据侧 contract.mjs 要求七个方法） ═══════ */
const { CONTRACT } = await import(path.join(ROOT, 'tools/accept/lib/contract.mjs'));
const { createAdmission, ADMISSION_METHODS } = await import('../accept-impl/admission.mjs');
const want = CONTRACT.admission.methods;
ok('G1 契约要求的 admission 方法齐（缺一个就判红，不放宽）', want.every((m) => ADMISSION_METHODS.includes(m)), `契约=${want.join(',')} 实现=${ADMISSION_METHODS.join(',')}`);
const probes = () => ({ nvml: () => { throw new Error('NVML_UNAVAILABLE: Failed to initialize'); }, nvidiaSmi: () => ({ ...attestHost.nvidia_smi, compute_apps: [] }) });
const ad = createAdmission({ ...probes(), clock: () => Date.parse(`${attestHost.probedAt}Z`), config: { safetyFactor: 1.15, grantTtlMs: 300_000 } });
const prof1024 = attestGen.profiles[1];                                  // 1024 档实测峰值 7893
const d1 = await ad.decide({ provider: 'comfyui-local', model: 'QwenImage21-GGUF', peakMiB: prof1024.peakMiB, runId: 'mr-m1-1' });
ok('G2 真机 free 2313 MiB 装不下 1024 档实测峰值 ⇒ 可执行拒绝（不猜数、不换后端）', d1.admitted === false && d1.code === 'VRAM_DENIED' && d1.options?.length === 3, `${d1.code}: ${String(d1.reason).slice(0, 88)}`);
ok('G3 拒绝文案给到"换一台/降到某档"', /换/.test(d1.options.join('')) && /降/.test(d1.options.join('')), d1.options[1]);
const d2 = await ad.decide({ provider: 'comfyui-local', model: 'QwenImage21-GGUF', peakMiB: 1500, runId: 'mr-m1-2' });
ok('G4 能装下的档 ⇒ reserved grant（悲观扣水位含 ×1.15）', d2.admitted === true && d2.grant?.state === 'reserved' && d2.observation.source === 'nvidia-smi', `grant=${d2.grant?.state} peak=1500 need=${Math.ceil(1500 * 1.15)} free=${d2.observation.vramFreeMiB}`);
const d3 = await ad.decide({ provider: 'comfyui-local', model: 'x', peakMiB: 1500, runId: 'mr-m1-3' });
ok('G5 已扣的水位不会被第二次白拿（并发两意图超量 ⇒ 第二个拒）', d3.admitted === false && /shortfall|不足/.test(String(d3.reason)), String(d3.reason).slice(0, 80));
ad.release(d2.grant);
const d4 = await ad.decide({ provider: 'comfyui-local', model: 'x', peakMiB: 1500, runId: 'mr-m1-4' });
ok('G6 release 后水位归还（无预留泄漏锁死卡）', d4.admitted === true, d4.grant?.state);
throws('G7 grant 状态机不许跳步（released → running）', () => ad.mark(d2.grant, 'running'), /非法 grant 转移/);
const adU = createAdmission({ clock: () => Date.parse(`${attestHost.probedAt}Z`) });        // 一个探针都不注入
const u1 = await adU.decide({ provider: 'comfyui-local', model: 'x', runId: 'mr-m1-u1' });
const u2 = await adU.decide({ provider: 'comfyui-local', model: 'x', runId: 'mr-m1-u2' });
ok('G8 拔掉观测源 ⇒ unobserved 且退化为 maxConcurrent=1 串行（第二个拒，不猜数）', u1.admitted === true && u2.admitted === false && u1.admission === 'unobserved' && String(u2.reasons).includes('unobserved_serialized'), `u1=${u1.grant?.state} u2=${u2.code}`);
const cls = ad.classifyUnobserved({ nvml_ok: false, computeApps: (attestHost.compute_apps || []).map((n) => ({ process_name: n, used_memory: '[N/A]' })) });
ok('G9 classifyUnobserved：Windows [N/A] ⇒ unobserved + 邻居记 unknown', cls.admission === 'unobserved' && cls.perProcessAvailable === false && cls.holdersUnknown.length === (attestHost.compute_apps || []).length, cls.reason);
ok('G10 suspendChoice 走 1.2× + 三选一（同一实现，不在验收面里另写一份）', ad.suspendChoice({ usedGpuMs: 130_000, quotaGpuMs: 100_000, maxJobGpuMs: 60_000 }).paused === true);

/* ══ H. null 不是垃圾桶（lead 裁的两条机判） ════════════════════════ */
ok('H1 每个 null 项都带 because + observability（正向）', IPC_CODES_MAPPED.filter((c) => runFailureFor(c).code === null).every((c) => { const h = runFailureFor(c); return !!h.because && !!h.observability; }), IPC_CODES_MAPPED.filter((c) => runFailureFor(c).code === null).join(','));
const { IPC_TO_RUN_FAILURE } = await import('../core/ipc_failure_map.mjs');
throws('H2 机判拒裸 null（剥掉 because 就抛）', () => assertTableSound({ ...IPC_TO_RUN_FAILURE, DNS: { ...IPC_TO_RUN_FAILURE.DNS, because: '' } }), /because/);
throws('H3 机判拒没有去处的 null（缺 observability 就抛）', () => assertTableSound({ ...IPC_TO_RUN_FAILURE, BAD_RESPONSE: { ...IPC_TO_RUN_FAILURE.BAD_RESPONSE, observability: undefined } }), /垃圾桶|observability/);

const evs = [];
const fakeAppend = async (e) => { evs.push(e); };
const r1 = await recordIpcOccurrence({ ipcCode: 'DNS', runId: 'mr-h', provider: 'comfyui-local', detail: 'getaddrinfo EAI_AGAIN', appendStat: fakeAppend });
ok('H4 只发生 DNS ⇒ 账本仍能查到这一次（egress 事件带 ipcCode）', r1.wrote.includes('stats') && assertObserved('DNS', { events: evs }).hits.includes('stats'), JSON.stringify(r1.wrote) + ' hits=' + assertObserved('DNS', { events: evs }).hits);
throws('H5 事件被抹掉 ⇒ 判"IPC 静默丢失"（worker 报过错、账本却干净＝假绿）', () => assertObserved('DNS', { events: [] }), /静默丢失/);
const stamped = { truth: { mismatch: [] } };
const r2 = await recordIpcOccurrence({ ipcCode: 'HASH_MISMATCH', runId: 'mr-h2', stampTruth: async (id, note) => { stamped.truth.mismatch.push(note); }, appendStat: fakeAppend });
ok('H6 HASH_MISMATCH ⇒ 落 truth.mismatch（persist 口径）而不是 run failure', r2.wrote.includes('truth') && stamped.truth.mismatch.some((n) => n.includes('HASH_MISMATCH')) && r2.target === 'truth|stats', stamped.truth.mismatch.join(','));
const r3 = await recordIpcOccurrence({ ipcCode: 'ABORTED', runId: 'mr-h3', appendStat: fakeAppend });
ok('H7 ABORTED ⇒ 落 cancel 事件（污染 §17.2 取消率的写法被挡住）', r3.wrote.includes('stats') && assertObserved('ABORTED', { events: evs }).hits.includes('stats') && evs.some((e) => e.kind === 'cancel' && e.ipcCode === 'ABORTED'), evs.filter((e) => e.kind === 'cancel').map((e) => e.ipcCode).join(','));
const patch = {};
const r4 = await recordIpcOccurrence({ ipcCode: 'TLS', runId: 'mr-h4', updateRun: async (id, p) => { Object.assign(patch, p); }, appendStat: fakeAppend });
ok('H8 映射类（TLS）⇒ 写 failure=PROXY_TLS 且 message 里留得住原文', r4.wrote.includes('failure') && patch.failure.code === 'PROXY_TLS' && /TLS/.test(patch.failure.message) && assertObserved('TLS', { run: patch, events: evs }).hits.sort().join(',') === 'failure,stats', `${patch.failure.code} hits=${assertObserved('TLS', { run: patch, events: evs }).hits}`);
await throwsAsync('H9 没注入任何写入面 ⇒ recordIpcOccurrence 自己抛（不静默成功）', () => recordIpcOccurrence({ ipcCode: 'DNS', runId: 'mr-h5' }), /静默丢失/);

/* ══ I. IPC 入账路径真有人走（lead 2026-12-04 裁 (a)，三条都要机判） ═══ */
{
  const { createWorkerChannel } = await import(path.join(ROOT, 'dsh-media-core/src/worker/channel.mjs'));
  const { ingestWorkerError } = await import('../core/ipc_ingest.mjs');
  const wHome = fs.mkdtempSync(path.join('/tmp', 'ipc-ingest-'));
  for (const d of ['logs', 'temp', 'objects', 'workspace', 'spill']) fs.mkdirSync(path.join(wHome, d), { recursive: true });
  const chans = [];                                    // 起过的一律登记并 dispose：漏收会让 selfcheck 挂住不退
  const mkChan = () => {
    const c = createWorkerChannel({
      home: wHome, noNet: false,
      logSink: { file: path.join(wHome, 'logs/w.log'), write: (l, t) => fs.appendFileSync(path.join(wHome, 'logs/w.log'), `[${l}] ${t}\n`) },
    });
    chans.push(c);
    return c;
  };
  const dnsUrl = 'http://dsh-no-such-host-dsh.invalid/x.bin';
  const dnsRows = async () => (await core.eventsTable.entries()).map((r) => (Array.isArray(r) ? r[1] : r)).filter((e) => e?.ipcCode === 'DNS');

  // I1 正向：让 **真 worker** 真抛一次 DNS（不注入假错误），经唯一入账口进账本
  const n0 = (await dnsRows()).length;
  const wrapped = core.wrapWorkerChannel(mkChan(), { provider: 'comfyui-local' });
  ok('I0 通道四个出口都真被包上了（没包=路径没人走）', wrapped.ipcIngestState().length === 4, wrapped.ipcIngestState().join(','));
  let dnsErr = null;
  try { await wrapped.download({ url: dnsUrl, id: 'mr-ipc-dns', maxBytes: 1 << 20 }); } catch (e) { dnsErr = e; }
  ok('I1 worker 真抛 DNS（真机 getaddrinfo，不是我造的假错误）', dnsErr?.code === 'DNS' && /getaddrinfo|ENOTFOUND|EAI_/.test(String(dnsErr.message)), `${dnsErr?.code}: ${String(dnsErr.message).slice(0, 60)}`);
  const rows = await dnsRows();
  ok('I2 账本查得到这一次，且命中处是 egress 事件', rows.length === n0 + 1 && rows.some((e) => e.kind === 'egress' && e.rule === 'ipc_error' && e.runId === 'mr-ipc-dns'), `新增 ${rows.length - n0} 条：${rows.map((e) => `${e.kind}/${e.rule}`).join(',')}`);
  ok('I3 唯一入账口复核（assertObserved 打命中处，不只判"非空"）', core.assertIpcObserved('DNS', { events: rows }).hits.includes('stats'), 'hits=' + core.assertIpcObserved('DNS', { events: rows }).hits.join(','));
  // I4「入账不是吞、也不是改」：2026-04 撞表裁决后 worker 交出的是 `ipcCode` + `transportStage`，
  // run 级 `failure/stage` 由 core 映射产出 ⇒ 断言对象上**不该出现** run 级字段（读已不存在的 `err.stage` 是判据过期）。
  ok('I4a 真 worker 交出的 ipcCode + transportStage 原样带出', dnsErr?.ipcCode === 'DNS' && dnsErr?.transportStage === 'download' && dnsErr?.code === 'DNS', `ipcCode=${dnsErr?.ipcCode} transportStage=${dnsErr?.transportStage} code=${dnsErr?.code}`);
  ok('I4b 套壳没往错误上写 run 级字段（stage/failure 归 core 映射产出）', dnsErr?.stage === undefined && dnsErr?.failure === undefined, `stage=${String(dnsErr?.stage)} failure=${JSON.stringify(dnsErr?.failure)}`);
  ok('I4c 去重标记不可枚举、不改原文', Object.keys(dnsErr ?? {}).every((k) => k !== String(Symbol.for('dsh.media.ipc.booked'))) && typeof dnsErr?.message === 'string' && /getaddrinfo/.test(dnsErr.message), `可枚举键=${Object.keys(dnsErr ?? {}).join(',')}`);

  // I4d/I4e「不改」这条要双向钉住：拿**冻结错误**当试纸——真壳不写字段所以过得去；
  // 任何改写 `ipcCode` 的壳（越界实现）在冻结件上必炸。运行时反证，不靠产品代码里留 mutation 钩子。
  const frozenErr = Object.freeze(Object.assign(new Error('DNS: getaddrinfo ENOTFOUND frozen.test'), { code: 'DNS', ipcCode: 'DNS', transportStage: 'dispatch' }));
  let frozeThrew = null;
  try { await ingestWorkerError(core, frozenErr, { runId: 'mr-frozen' }); } catch (e) { frozeThrew = e; }
  ok('I4d 唯一入账口对冻结错误也不改对象（连去重标记都不硬写）', frozeThrew === null && frozenErr.ipcCode === 'DNS' && frozenErr.transportStage === 'dispatch', frozeThrew ? String(frozeThrew.message).slice(0, 60) : `ipcCode=${frozenErr.ipcCode} transportStage=${frozenErr.transportStage}`);
  throws('I4e 反证：改写 ipcCode 的壳在冻结件上必炸（"不改"是硬性质，不是自觉）', () => { frozenErr.ipcCode = 'TLS'; }, /Cannot assign|read only|Cannot add property|frozen/i);

  // I5 反向（变异副本，常驻）：把 worker 侧那处调用"删掉" ⇒ 必须查不到 ⇒ 判红
  const n1 = (await dnsRows()).length;
  const bareChan = mkChan();                                           // 模拟：编排方没套 wrapIpcChannel（调用点被删）
  const bare = { download: bareChan.download.bind(bareChan) };
  let dnsErr2 = null;
  try { await bare.download({ url: dnsUrl, id: 'mr-ipc-mut', maxBytes: 1 << 20 }); } catch (e) { dnsErr2 = e; }
  const rows2 = await dnsRows();
  ok('I5 变异副本：删掉调用点后 worker 照样抛 DNS（错误本身不依赖入账）', dnsErr2?.code === 'DNS', `${dnsErr2?.code}`);
  ok('I5b 套壳与不套壳的错误**逐字段同值**（两边取值相同才是"没改"的真反证）', dnsErr?.ipcCode === dnsErr2?.ipcCode && dnsErr?.transportStage === dnsErr2?.transportStage && dnsErr?.message === dnsErr2?.message, `壳内=${dnsErr?.ipcCode}/${dnsErr?.transportStage} 壳外=${dnsErr2?.ipcCode}/${dnsErr2?.transportStage}`);
  ok('I6 变异副本：删掉调用点 ⇒ 账本里查不到这一次（正向证据确实来自那条调用）', rows2.length === n1, `新增 ${rows2.length - n1} 条（应为 0）`);
  throws('I7 变异副本：删掉调用点 ⇒ assertObserved 必须判红（不然是"接口在、路径没通"的假绿）', () => core.assertIpcObserved('DNS', { events: [] }), /静默丢失/);
  await throwsAsync('I8 表外码不许透传也不许当 UNKNOWN（协议漂移要响亮）', () => ingestWorkerError(core, Object.assign(new Error('漂移'), { code: 'NOT_A_CODE' }), { runId: 'mr-x' }), /ERR_CODES|VOCAB_UNKNOWN|没有登记映射/);

  // I9 不许绕过唯一入账口：worker/providers 侧直接写账 ⇒ 判红
  const scanDirs = ['worker', 'providers'].map((d) => path.join(ROOT, 'dsh-media-core/src', d));
  const offenders = [];
  const walk = (d) => { for (const f of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, f.name); if (f.isDirectory()) walk(p); else if (f.name.endsWith('.mjs')) { const txt = fs.readFileSync(p, 'utf8'); for (const m of txt.matchAll(/\b(appendStat|updateRun|putRun)\s*\(/g)) offenders.push(`${path.relative(ROOT, p)}:${m[1]}()`); } } };
  for (const d of scanDirs) if (fs.existsSync(d)) walk(d);
  ok('I9 worker/providers 无旁路写账（入账口只有 kernel 一个）', offenders.length === 0, offenders.length ? offenders.join(', ') : '零命中（回归护栏，谁加第二个就红）');

  // I10 映射表只许有一份：worker 侧若另立一张，逐码比对，取值不同就红（两边取值不同才是真反证）。
  // 【2026-12-04 撞表事件的裁决（lead）】worker 线删掉 `worker/protocol.mjs:FAILURE_MAP`/`toFailure()` 改 import
  // 本表，`stage` 归一制一并废（worker 只报 ipcCode + transportStage，run 级 stage 由 core 映射产出）。
  // 在它删完之前这条**保持红**——不许为了让 selfcheck 变绿去改他们的文件或放宽判据；
  // 它对齐之后，本条应自然转绿（`diffs` 空即过，不需要改判据）。若日后有人再开第二张表，本注释即依据。
  const proto = await import(path.join(ROOT, 'dsh-media-core/src/worker/protocol.mjs'));
  const theirs = proto.FAILURE_MAP;
  const diffs = [];
  if (theirs) {
    for (const c of IPC_CODES_MAPPED) {
      const mine = runFailureFor(c).code;
      const theirsC = Object.prototype.hasOwnProperty.call(theirs, c) ? theirs[c] : '(缺)';
      if (String(mine) !== String(theirsC)) diffs.push(`${c}: core=${mine} / worker=${theirsC}`);
    }
    const srcTxt = fs.readFileSync(path.join(ROOT, 'dsh-media-core/src/worker/protocol.mjs'), 'utf8');
    if (/\?\?\s*'BAD_SPEC'|\bor\s+'BAD_SPEC'|\|\|\s*'UNKNOWN'/.test(srcTxt)) diffs.push('worker 侧 toFailure 有 fallthrough 默认值（lead 明令：不许没查到就 fallthrough）');
  }
  ok('I10 IPC 映射表只有一份权威（第二张表与我的取值不一致就红）', diffs.length === 0, diffs.length ? diffs.join(' | ').slice(0, 220) : 'worker 未另立表');
  for (const c of chans) { try { await c.dispose?.('ipc-selfcheck'); } catch { /* 已经没了就算了 */ } }
  fs.rmSync(wHome, { recursive: true, force: true });
}

/* ══ J. Lane A `m0_core --case ipc-ledger` 抓出的三条（2026-12-04） ══
 * 三条都是**我名下**缺陷，判据替我挡了刀：A 入账失败顶掉原始错误；B run 未落账时 egress 一行不落；
 * C 把帧号当 runId ⇒ IPC 账对不上任何一次 run。每条都配反证，判据一个字不许动（留红位）。
 */
{
  const { createWorkerChannel } = await import(path.join(ROOT, 'dsh-media-core/src/worker/channel.mjs'));
  const { wrapIpcChannel, ingestWorkerError, takeIpcIngestNotes } = await import('../core/ipc_ingest.mjs');
  const { recordIpcOccurrence } = await import('../core/ipc_failure_map.mjs');
  const { safeBudget, LAST_RESORT_MS, MEASURED_P95_FULL_PATH_MS } = await import('../core/queue.mjs');
  const jHome = fs.mkdtempSync(path.join('/tmp', 'ipc-j-'));
  for (const d of ['logs', 'temp', 'objects', 'workspace', 'spill']) fs.mkdirSync(path.join(jHome, d), { recursive: true });
  const jChans = [];
  const mkChan = () => { const c = createWorkerChannel({ home: jHome, noNet: false, logSink: { file: path.join(jHome, 'logs/w.log'), write: (l, t) => fs.appendFileSync(path.join(jHome, 'logs/w.log'), `[${l}] ${t}\n`) } }); jChans.push(c); return c; };
  const jUrl = 'http://dsh-no-such-host-dsh.invalid/x.bin';

  // A｜记账炸了也不许换掉 worker 的原始错误
  const hostileKernel = { recordIpcError: async () => { throw Object.assign(new Error('BAD_SPEC: run mr-x 不存在，IPC 事实无处可落'), { code: 'BAD_SPEC' }); } };
  let aErr = null;
  try { await wrapIpcChannel(hostileKernel, mkChan(), { provider: 'comfyui-local' }).download({ url: jUrl, id: 'req-a', maxBytes: 1 << 20 }); } catch (e) { aErr = e; }
  ok('J1 入账失败只降级成 note，抛出的仍是 worker 原始错误', aErr?.ipcCode === 'DNS' && aErr?.transportStage === 'download' && !/BAD_SPEC/.test(String(aErr?.message)), `ipcCode=${aErr?.ipcCode} transportStage=${aErr?.transportStage} msg=${String(aErr?.message).slice(0, 44)}`);
  // note 挂在**被包装的那个 kernel** 上（谁被包就记在谁身上），所以查 hostileKernel 而不是 core。
  const notes = takeIpcIngestNotes(hostileKernel);
  ok('J1b 那条没记上的账看得见（有界环，不静悄悄）', notes.some((n) => n.ipcCode === 'DNS' && /BAD_SPEC/.test(String(n.reason)) && n.op === 'download' && n.runId === 'req-a'), notes.length ? `${notes[notes.length - 1].ipcCode}/${notes[notes.length - 1].op}: ${String(notes[notes.length - 1].reason).slice(0, 48)}` : '空');
  ok('J1d 真 core 也透出同一个 note 面（编排方排障只用一个入口）', Array.isArray(core.ipcIngestNotes()) , `core.ipcIngestNotes() → ${Array.isArray(core.ipcIngestNotes()) ? 'array' : typeof core.ipcIngestNotes()}`);
  // 反证：越界壳（catch 里裸奔）在同样条件下必须把原始错误顶掉 —— 证明 J1 真有牙
  const naiveWrap = (kernel, ch) => ({ download: async (...a) => { try { return await ch.download(...a); } catch (e) { await kernel.recordIpcError({ ipcCode: e.code, runId: a[0]?.runId ?? null }); throw e; } } });
  let naiveErr = null;
  try { await naiveWrap(hostileKernel, mkChan()).download({ url: jUrl, id: 'req-naive', maxBytes: 1 << 20 }); } catch (e) { naiveErr = e; }
  ok('J1c 反证：不 catch 入账的壳确实会顶掉原始错误（所以 J1 不是白写的）', naiveErr?.code === 'BAD_SPEC' && naiveErr?.ipcCode === undefined, `顶掉之后抛出的是 ${naiveErr?.code}（worker 原文丢了）`);

  // B｜run 还没落账（提交前就炸）也必须留下 egress 一行
  const bBefore = (await core.eventsTable.entries()).map((r) => (Array.isArray(r) ? r[1] : r)).filter((e) => e?.ipcCode === 'CONNECT_TIMEOUT').length;
  let bThrew = null, bRes = null;
  try { bRes = await core.recordIpcError({ ipcCode: 'CONNECT_TIMEOUT', runId: 'mr-not-exist', provider: 'comfyui-local', detail: 'submit 前就炸' }); } catch (e) { bThrew = e; }
  const bRows = (await core.eventsTable.entries()).map((r) => (Array.isArray(r) ? r[1] : r)).filter((e) => e?.ipcCode === 'CONNECT_TIMEOUT' && e?.runId === 'mr-not-exist');
  ok('J2 run 不存在 ⇒ 入账不抛，egress 事件照落（"提交前就炸"最需要这一行）', bThrew === null && bRows.length >= 1 && bRes?.wrote?.includes('stats'), `wrote=${bRes?.wrote} 新增 ${bRows.length - 0} 行`);
  ok('J2b run 级 failure 落不下要留 note（承诺"照落"就得能说清哪儿没落）', Array.isArray(bRes?.notes) && bRes.notes.some((n) => /failure 未落/.test(n)), (bRes?.notes || []).join(' / ').slice(0, 80));
  const bTotal = (await core.eventsTable.entries()).map((r) => (Array.isArray(r) ? r[1] : r)).filter((e) => e?.ipcCode === 'CONNECT_TIMEOUT').length;
  ok('J2c 真表可数（不靠返回值自报）', bTotal >= bBefore + 1, `CONNECT_TIMEOUT 事件 ${bBefore} → ${bTotal}`);
  await throwsAsync('J2d 反证：连 appendStat 都没有 ⇒ 必须响亮抛（一个家都没落成不许成功返回）', () => recordIpcOccurrence({ ipcCode: 'DNS', runId: 'mr-none', updateRun: async () => { throw new Error('BAD_SPEC: run 不存在'); } }), /静默丢失/);

  // C｜runId 不许被帧号顶掉
  const cWrapped = core.wrapWorkerChannel(mkChan(), { provider: 'comfyui-local' });
  try { await cWrapped.download({ url: jUrl, id: 'req-77', runId: 'mr-real-run', maxBytes: 1 << 20 }); } catch { /* 预期抛 */ }
  const cRow = (await core.eventsTable.entries()).map((r) => (Array.isArray(r) ? r[1] : r)).find((e) => e?.reqId === 'req-77');
  ok('J3 账能对上一次 run：runId 取调用方的 runId，帧号另存 reqId', cRow?.runId === 'mr-real-run' && cRow?.reqId === 'req-77', `runId=${cRow?.runId} reqId=${cRow?.reqId}`);
  try { await cWrapped.download({ url: jUrl, id: 'req-88', maxBytes: 1 << 20 }); } catch { /* 预期抛 */ }
  const cRow2 = (await core.eventsTable.entries()).map((r) => (Array.isArray(r) ? r[1] : r)).find((e) => e?.reqId === 'req-88');
  ok('J3b 只给帧号时 runId 退到帧号（lead 的一行修法），且 reqId 仍留帧号', cRow2?.runId === 'req-88' && cRow2?.reqId === 'req-88', `runId=${cRow2?.runId}`);
  try { await cWrapped.download({ url: jUrl, maxBytes: 1 << 20 }); } catch { /* 预期抛 */ }
  const cRows3 = (await core.eventsTable.entries()).map((r) => (Array.isArray(r) ? r[1] : r)).filter((e) => e?.kind === 'egress' && e?.ipcCode === 'DNS' && e?.runId === null);
  ok('J3c 两个 id 都没有 ⇒ runId 明确 null，不拿别的字段瞎凑', cRows3.length >= 1 && cRows3.every((e) => e.reqId == null), `runId:null 的行 ${cRows3.length} 条，reqId 全空=${cRows3.every((e) => e.reqId == null)}`);

  // 表外码经**包装壳**也必须响亮（Lane A ipc-ledger 判的是装配面），且原文不许丢、账本不许脏
  let bogus = null;
  try {
    await wrapIpcChannel(core, { http: async () => { const x = new Error('fixture ipc 表外码原文'); x.code = 'NOT_A_REAL_IPC_CODE'; throw x; } }, { provider: 'fixture' }).http({ id: 'req-bogus', runId: 'mr-bogus' });
  } catch (e) { bogus = e; }
  ok('J6 表外码过壳也响亮拒绝（VOCAB_UNKNOWN），不是悄悄透传', bogus?.code === 'VOCAB_UNKNOWN' && /NOT_A_REAL_IPC_CODE/.test(String(bogus.message)), `code=${bogus?.code} msg=${String(bogus?.message).slice(0, 52)}`);
  ok('J6b worker 原文一个字不丢（进 cause + 附在 message 尾部）', /表外码原文/.test(String(bogus?.cause?.message ?? '')) && /表外码原文/.test(String(bogus?.message ?? '')), `cause=${String(bogus?.cause?.message).slice(0, 26)}`);
  const leaked = (await core.eventsTable.entries()).map((r) => (Array.isArray(r) ? r[1] : r)).filter((e) => String(e?.ipcCode) === 'NOT_A_REAL_IPC_CODE');
  ok('J6c 表外码一行都不许进账本（宁可红也不污染枚举统计）', leaked.length === 0, `${leaked.length} 条`);
  let inTable = null;
  try {
    await wrapIpcChannel(core, { http: async () => { const x = new Error('CONNECT_TIMEOUT 原文'); x.code = 'CONNECT_TIMEOUT'; throw x; } }, { provider: 'fixture' }).http({ id: 'req-in', runId: 'mr-in-table' });
  } catch (e) { inTable = e; }
  ok('J6d 对照：表内码过壳仍**原样抛**（协议漂移的响亮不扩大到合法码）', inTable?.code === 'CONNECT_TIMEOUT' && inTable?.message === 'CONNECT_TIMEOUT 原文' && inTable?.cause === undefined, `code=${inTable?.code} msg=${String(inTable?.message).slice(0, 24)}`);

  // D｜超时与 TTL 按真机 P95 校准（lead 2026-12-04 给的 GeekPro 数）
  ok('J4 兜底预算覆盖真机 P95 全路径（P95 已两分钟，个位数秒的兜底都是错的）', LAST_RESORT_MS >= 1.2 * MEASURED_P95_FULL_PATH_MS && safeBudget(undefined, {}) === LAST_RESORT_MS, `兜底 ${LAST_RESORT_MS}ms vs 真机 P95 全路径 ${MEASURED_P95_FULL_PATH_MS}ms（119.4s 排队 + 19.3s service）`);
  const calibrates = (ms) => ms >= 1.2 * MEASURED_P95_FULL_PATH_MS;
  ok('J4b 反证：旧的 30 s 兜底喂进校准判据必须不过（证明 J4 有牙）', calibrates(30_000) === false && calibrates(LAST_RESORT_MS) === true, 'calibrates(30000)=false');
  const { createCompute } = await import('../core/admission.mjs');
  const jc = createCompute({ clock: () => 1_700_000_000_000, appendStat: async () => {}, config: {}, log: () => {} });
  jc.setSnapshot([{ device: 'cuda:0', mode: 'shared', admission: 'unobserved', holders: [] }]);
  const g = jc.reserve({ provider: 'comfyui-local', model: 'x' });
  const ttl = g.ttlMs ?? (g.expiresAt != null ? g.expiresAt - 1_700_000_000_000 : null);
  ok('J5 grant TTL 不设在真机全路径的 2× 以内（在跑的 grant 被 sweep 回收 = 水位少算，共享机更危险）', ttl != null && ttl >= 2 * MEASURED_P95_FULL_PATH_MS, `ttl=${ttl}ms vs 2×${MEASURED_P95_FULL_PATH_MS}ms`);

  for (const c of jChans) { try { await c.dispose?.('ipc-j'); } catch { /* 已没就算了 */ } }
  fs.rmSync(jHome, { recursive: true, force: true });
}

console.log(`\nsummary: pass=${pass} fail=${fail}`);
console.log(`verdict:${fail === 0 ? 'pass' : 'fail'}`);
home.cleanup?.();
process.exitCode = fail === 0 ? 0 : 1;
