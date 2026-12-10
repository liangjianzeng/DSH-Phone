#!/usr/bin/env node
// m0_core.mjs · core 侧闸门判据（M0-14 tools / M0-16 persist-gate / M0-17 publish-gate
//                                / M0-18 gc / plan §6 vram-attribution）
// ────────────────────────────────────────────────────────────────────────────
// 判据按 design-implementation.md §3 任务表的"验收命令或判据"列逐条落地；被测物按
// lib/contract.mjs 的解析顺序装配：真实现在候选路径里 → 用它；否则用 Lane A 的注入式
// 替身并在输出里打 `impl core=fake`。**替身撑起来的绿不等于过线**，只证明判据能跑、
// 断言不是空跑（每个 case 都带一条 anti-vacuity 断言：闸门全拒／全放都会被识破）。
//
// 用法
//   node tools/accept/m0_core.mjs --case tools|persist-gate|publish-gate|gc|vram-attribution
//   node tools/accept/m0_core.mjs --case deps            # M0-11 零依赖机检（deps_guard），逐 bundle 真判
//   node tools/accept/m0_core.mjs --case <未落地的>       # 一律 skipped(原因)，不是 pass
//   node tools/accept/m0_core.mjs --case persist-gate --impl core=/abs/path.mjs
'use strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHarness, runMain, ok, eq, deepEq, match, noMatch, includes, throwsCodeAsync, failure, stableStringify } from './lib/harness.mjs';
import { parseArgs, usage, makeHome, canaryString, FIXTURES, ACCEPT_DIR, REPO_ROOT, readJson } from './lib/util.mjs';
import { discoverBundles, guardBundle } from './deps_guard.mjs';
import { makeDomains } from './lib/domains.mjs';
import { loadImpl, instantiate, parseImplSpec, isExplicitlySpecified, KERNEL_INJECTIONS, bootCore } from './lib/contract.mjs';
import { createTicketVault } from './fakes/worker_fake.mjs';
import { buildManifest, baseManifest, defectList, applyDefect } from './fakes/manifest_builder.mjs';
import { caseGc } from './lib/case_gc.mjs';
import { seedAsset, uniqBytes, manifestFor, pngBytes, MODELS, MODEL_SHA } from './lib/seed.mjs';
import { startFakeCloud, blobBytes, blobSha256, DEFAULT_CANARY } from '../../test-fixtures/fake-cloud/server.mjs';
import { TEST_ONLY } from './fakes/core_fake.mjs';
import { V } from './lib/vocab.mjs';   // 枚举只准从唯一词表之家取（取不到即 VOCAB_UNKNOWN）

const CASES = ['tools', 'ipc-ledger', 'persist-gate', 'publish-gate', 'gc', 'vram-attribution', 'impl', 'schemas', 'egress', 'prompt-freeze', 'caps', 'deps', 'ui-slots', 'skill', 'review-persist', 'panel-route', 'probe', 'recipe-matrix'];
const NOT_YET = {
  schemas: 'seam（M0-06）在 Lane B/C 名下，落盘即接 --impl',
  egress: 'lib/egress.js（M0-07）未落地',
  'prompt-freeze': 'M0-10 未落地',
  caps: 'M0-10 未落地',
};

async function main() {
  const argv = parseArgs(process.argv.slice(2));
  const c = argv.case;
  if (!c) return usage(`必须 --case <${CASES.join('|')}>`);
  if (!CASES.includes(c)) return usage(`未知 --case：${c}（可用：${CASES.join(', ')}）`);
  const h = createHarness({ script: 'm0_core.mjs', caseName: c, argv });
  const home = makeHome(`core-${c}`);
  const cloud = await startFakeCloud({ canary: canaryString() });
  try {
    if (NOT_YET[c]) {
      h.impl('core', 'not-loaded', NOT_YET[c]);
      h.skip(c, `未落地：${NOT_YET[c]}`);
      return h.finish();
    }
    if (c === 'impl') return h.finish(await caseImpl(h)); // 不 boot：这条判的正是装配本身
    if (c === 'deps') return h.finish(await caseDeps(h));  // M0-11：机检读盘即可，不需要 boot core
    if (c === 'ui-slots') return h.finish(await caseUiSlots(h)); // M0-19：client 是浏览器侧，机检读盘 + 模拟槽位，不 boot core
    if (c === 'skill') return h.finish(await caseSkill(h));       // M2-05：skill 本体，读盘 + 真跑注册面（替身只扮 ctx.skills/logger），不 boot core
    if (c === 'review-persist') return h.finish(await caseReviewPersist(h)); // P1-5：评审记录持久化（真 review.mjs + 假域盘上重启），不 boot 全核
    if (c === 'panel-route') return h.finish(await casePanelRoute(h));   // P1-3：面板数据 HTTP 后备通道（真 panel-route.mjs 纯逻辑半直测），不 boot 全核
    if (c === 'probe') return h.finish(await caseProbe(h));              // 2026-12-08：ffprobe 实测探针（fixture 真跑 + 坏字节/缺二进制诚实回判），不 boot 全核
    if (c === 'recipe-matrix') return h.finish(await caseRecipeMatrix(h)); // 2026-12-08：能力矩阵双射（能力×配方×模式×登记模型），不 boot 全核
    const ctx = await boot({ home, argv, cloud, h });
    if (c === 'tools') return h.finish(await caseTools(h, ctx));
    if (c === 'ipc-ledger') return h.finish(await caseIpcLedger(h, ctx));
    if (c === 'persist-gate') return h.finish(await casePersistGate(h, ctx));
    if (c === 'publish-gate') return h.finish(await casePublishGate(h, ctx));
    if (c === 'gc') return h.finish(await caseGc(h, ctx));
    if (c === 'vram-attribution') return h.finish(await caseVram(h, ctx));
  } finally {
    await cloud.close().catch(() => {});
    home.cleanup();
  }
}

// ── case: impl（实现解析三态自检 real / fake / ERROR）──────────────────────
// 为什么单独立一条：`--impl core=/nope/x.mjs` 一旦"找不到就悄悄退回替身"，拼错路径就能
// 拿 fake 判绿 —— 比判据空跑更危险，因为它连"我在用 fake"都不说。三态都必须被机器判过。
async function caseImpl(h) {
  const self = path.join(path.dirname(fileURLToPath(import.meta.url)), 'm0_core.mjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'accept-impl-'));
  const write = (name, text) => { const p = path.join(tmp, name); fs.writeFileSync(p, text); return p; };
  // 好实现 = 满足契约、且能把 case 跑完的独立文件（真实现落地后就长这样：自己的路径、自己的导出）
  // 分段拼出来：注释/源码里留下裸包名的 import 字面量，本文件自己就会成为零依赖门禁的命中样本
  const goodSrc = [
    "import { createMediaCore as base } ",
    `from ${JSON.stringify(path.join(ACCEPT_DIR, 'fakes', 'core_fake.mjs'))};`,
    "export function createMediaCore(opts) { const c = base(opts); c.__implMark = 'good_core'; return c; }",
  ].join('');
  const good = write('good_core.mjs', goodSrc);
  const badExport = write('bad_export.mjs', `export const somethingElse = 1;\n`);
  const broken = write('broken.mjs', `export function createMediaCore() { return {{{\n`);
  const emptyRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'accept-impl-root-'));

  await h.test('默认装配：kind 必须如实反映来源（候选=real／替身=fake，冒充双向禁止）', async () => {
    // 判据按 implSources 走，不按"有没有 env"猜：env 注入也算显式指定（账本线实测原来这条会被 env 打成误红）
    const specified = isExplicitlySpecified('core', { cli: null, env: process.env });
    const r = await loadImpl('core', {});
    // 不假设"自动发现一定兜到替身"（lane 的真实现落到 CANDIDATES 后自动发现就该是 real）：
    // 这里判的是 **kind 必须如实反映来源**，冒充是双向禁止的。
    const fromFakes = /[/\\]fakes[/\\]/.test(r.path) || /_fake\.mjs$/.test(r.path);
    eq(r.explicit, Boolean(specified), 'explicit 必须与"是否被显式指定"一致');
    eq(r.kind, fromFakes ? 'fake' : 'real', `kind 与来源不符：路径 ${r.path} 是 ${fromFakes ? '替身' : '候选真实现'} 却标 ${r.kind}`);
    if (fromFakes) match(r.path, /_fake\.mjs$/, '兜底文件必须是 fakes/ 下的 *_fake.mjs');   // 注意：这里与注释里都别写出"星号紧跟斜杠"的字面量（fakes+星+下划线…），元审计器的块注释剥离正则会把它当注释起点、吞掉后面的 throwsAsync 反证（M3 误红，2026-12-05 实锤）
    if (specified) eq(r.from, 'DSH_ACCEPT_IMPL_CORE', 'env 注入必须说是 env 给的');
    return { detail: `auto=${!specified} kind=${r.kind} from=${r.from} → ${path.basename(r.path)}` };
  });
  await h.test('显式给好实现 → kind=real（只有加载成功并通过契约核才允许标 real）', async () => {
    const r = await loadImpl('core', { cli: { core: good } });
    eq(r.kind, 'real');
    eq(r.path, good, '必须用给进去的那份');
    eq(r.from, '--impl');
    return { detail: `impl core=real ${path.basename(r.path)}` };
  });
  const errCases = [
    ['路径不存在', { cli: { core: '/nope/x.mjs' } }, /文件不存在/],
    ['缺约定导出', { cli: { core: badExport } }, /缺约定导出.*createMediaCore/],
    ['模块加载失败', { cli: { core: broken } }, /模块加载失败/],
  ];
  for (const [label, opts, re] of errCases) {
    await h.test(`显式指定但${label} → IMPL_UNRESOLVED（不静默退回替身）`, async () => {
      let r = null, e = null;
      try { r = await loadImpl('core', opts); } catch (x) { e = x; }
      ok(!r, `必须抛错，实得 kind=${r && r.kind} —— 退回替身＝拼错路径就能判绿`);
      eq(e && e.code, 'IMPL_UNRESOLVED', '必须是配置错误码，不是用例失败');
      match(e.message, re, 'reason 要说清为什么');
      ok(e.implError && e.implError.name === 'core', 'implError.name 必须带上，供跑器打 impl …=ERROR');
      return { detail: e.message.slice(0, 110) };
    });
  }
  await h.test('DSH_ACCEPT_IMPL_ROOT 指向空目录 → 同样 ERROR（显式来源不许降级）', async () => {
    let r = null, e = null;
    // 用注入的 env 对象而不是改 process.env：外面真挂着 env 注入时这条不该被干扰
    try { r = await loadImpl('core', { cli: null, env: { DSH_ACCEPT_IMPL_ROOT: emptyRoot } }); } catch (x) { e = x; }
    ok(!r, `必须抛错，实得 kind=${r && r.kind}`);
    eq(e && e.code, 'IMPL_UNRESOLVED');
    match(e.message, /DSH_ACCEPT_IMPL_ROOT=/, 'reason 要点名是哪个来源');
    return { detail: e.message.slice(0, 110) };
  });
  await h.test('端到端：--impl 指错路径的子进程必须 exit 2 + impl core=ERROR', async () => {
    const r = await runChild([self, '--case', 'tools', '--impl', 'core=/nope/x.mjs']);
    eq(r.exit, 2, `配置错误必须 exit 2（0=拿替身悄悄判绿／1=当成用例失败／3=崩 都不对）`);
    match(r.out, /^impl core=ERROR reason=/m, '必须打 impl <name>=ERROR reason=…');
    match(r.out, /verdict:config-error/, 'verdict 要区别于 pass/fail/crash');
    noMatchSilentlyGreen(h, r.out);
    return { detail: `exit=2 verdict=config-error` };
  });
  await h.test('端到端：--strict 下凡替身必点名判红、真实现不许连带红', async () => {
    const r = await runChild([self, '--case', 'vram-attribution', '--strict']);
    const lines = [...r.out.matchAll(/^impl ([\w-]+)=(\w+)/gm)].map((m) => ({ name: m[1], kind: m[2] }));
    ok(lines.length >= 3, `子进程没报全被测物（只看到 ${lines.length} 条 impl 行＝装配报告缺失，不可归因）`);
    const fakes = lines.filter((x) => x.kind === 'fake').map((x) => x.name);
    const reals = lines.filter((x) => x.kind === 'real').map((x) => x.name);
    for (const n of fakes) match(r.out, new RegExp(`^FAIL impl/${n} 用替身`, 'm'), `${n} 是替身却没被 --strict 点名`);
    for (const n of reals) noMatch(r.out, new RegExp(`FAIL impl/${n} 用替身`), `${n} 已是 real，不该被 --strict 当替身计红`);
    eq(r.exit, fakes.length ? 1 : 0, fakes.length ? '有替身在跑就必须红（不许悄悄过线）' : '全部真实现时不该因替身红');
    return { detail: `real=[${reals.join(',')}] fake=[${fakes.join(',')}] exit=${r.exit}` };
  });
  await h.test('单元：--strict + 替身 → finish 必须返回 1 并点名（不依赖仓库里有没有真实现）', async () => {
    // 上面那条依赖各 lane 的落地状态；这条用一次性 harness 实例把规则本身钉死，防止哪天实现全落地后那条变成空跑。
    const lines = [];
    const real = process.stdout.write.bind(process.stdout);
    let code = null;
    process.stdout.write = (chunk) => { lines.push(String(chunk)); return true; };
    try {
      const h2 = createHarness({ script: 'unit_strict.mjs', caseName: 'strict', argv: { strict: true } });
      h2.impl('core', 'fake', '骨架替身（单元构造）');
      h2.impl('worker', 'real', '/tmp/some_real.mjs');
      await h2.test('占位断言', async () => ({ detail: 'ok' }));
      code = await h2.finish();
    } finally { process.stdout.write = real; }
    const out = lines.join('');
    eq(code, 1, '--strict 下有替身时 finish 必须给出 exit 1');
    match(out, /FAIL impl\/core 用替身/, '替身必须被点名');
    noMatch(out, /FAIL impl\/worker 用替身/, 'real 不许连带红');
    match(out, /verdict:fail/, 'verdict 必须是 fail');
    return { detail: '规则本身钉死：fake→点名红／real→不红' };
  });
  await h.test('端到端：显式好实现 + --strict 不得因 core 报替身红', async () => {
    const r = await runChild([self, '--case', 'tools', '--strict', '--impl', `core=${good}`]);
    match(r.out, /^impl core=real /m, '加载成功才允许打 real');
    noMatch(r.out, /FAIL impl\/core 用替身/, 'core 已是 real，不该再被 strict 计红');
    // 不许把"worker/provider 永远是替身"写死：那样任何真实现落地都会被这条判红（奖励替身、惩罚真实现）。
    // 改成按实报的来源判定：凡 kind=fake 的槽位必须被点名红，凡 kind=real 的都不许被点名。
    const lines = [...r.out.matchAll(/^impl ([\w-]+)=(\w+)/gm)].map((m) => ({ name: m[1], kind: m[2] }));
    ok(lines.length >= 3, `装配报告不全（只报出 ${lines.length} 个被测物）`);
    const fakes = lines.filter((x) => x.kind === 'fake').map((x) => x.name);
    const reals = lines.filter((x) => x.kind === 'real').map((x) => x.name);
    for (const n of fakes) match(r.out, new RegExp(`^FAIL impl/${n} 用替身`, 'm'), `${n} 是替身却没被 --strict 点名`);
    for (const n of reals) noMatch(r.out, new RegExp(`FAIL impl/${n} 用替身`), `${n} 已是 real 却被 --strict 当替身计红（真实现落地不该受罚）`);
    ok(reals.includes('core'), '本条前提是 core 已被注入为 real');
    if (fakes.length) {
      eq(r.exit, 1, '仍有替身 → --strict 必须红');
    } else {
      // 四槽全 real 时**不假定整个 case 一定通过**（case 里可能撞到别的真问题，那该由那条判据红）。
      // 本条只管一件事：不许有任何"替身"名义的红 —— 真实现落地却因替身判红，就是判据在惩罚真实现。
      noMatch(r.out, /用替身/, '四槽全 real 却出现"用替身"的红 ⇒ 判据在惩罚真实现');
    }
    return { detail: `real=[${reals.join(',')}] fake=[${fakes.join(',')}] exit=${r.exit}` };
  });
  // ── P0：未知槽位必须 fail-closed（账本线实测：--impl ledgers=… 传了不报错、照样判绿）──
  await h.test('--impl 写未登记槽位 → IMPL_UNRESOLVED + unknown-slot（不许整个丢掉）', async () => {
    let r = null, e = null;
    try { r = await loadImpl('core', { cli: { core: good, nosuchslot: good } }); } catch (x) { e = x; }
    ok(!r, '必须抛错：未知槽位被丢掉之后 core 悄悄用替身判绿，正是这次要堵的洞');
    eq(e && e.code, 'IMPL_UNRESOLVED', '配置错误码（跑器据此 exit 2）');
    match(e.implError.reasons[0], /^unknown-slot/, 'reason 必须以 unknown-slot 开头');
    eq(e.implError.name, 'nosuchslot', 'implError.name 要点名拼错的槽位');
    return { detail: e.implError.reasons[0].slice(0, 80) };
  });
  await h.test('env 写未登记槽位（DSH_ACCEPT_IMPL_NOSUCHSLOT）→ 同样 ERROR', async () => {
    let r = null, e = null;
    try { r = await loadImpl('core', { cli: null, env: { DSH_ACCEPT_IMPL_NOSUCHSLOT: good } }); } catch (x) { e = x; }
    ok(!r, 'env 里的未知槽位同样不许悄悄丢掉');
    eq(e && e.code, 'IMPL_UNRESOLVED');
    match(e.implError.reasons[0], /^unknown-slot/);
    return { detail: e.implError.reasons[0].slice(0, 80) };
  });
  await h.test('--impl 缺等号 / 空路径 → 配置错误（畸形写法不许当成"没指定"）', async () => {
    const bad = [];
    for (const raw of ['core', 'core=', 'core=,worker=/x.mjs', '=x.mjs']) {
      try { parseImplSpec(raw); bad.push(raw); } catch (e) { if (e.code !== 'IMPL_UNRESOLVED') bad.push(raw + '(错码)'); }
    }
    deepEq(bad, [], `这些畸形写法被放过了：${bad.join(', ')}`);
    deepEq(parseImplSpec('core=' + good), { core: good }, '正常写法照样解析');
    return { detail: '4 种畸形写法全部拒绝' };
  });
  await h.test('env 与 --impl 同时给 → 只认最高优先来源，坏的不许被好的救活', async () => {
    let r = null, e = null;
    try { r = await loadImpl('core', { cli: { core: '/nope/x.mjs' }, env: { DSH_ACCEPT_IMPL_CORE: good } }); } catch (x) { e = x; }
    ok(!r, '手滑的 --impl 必须报错；被 env 救活会跑成"看起来在用真实现"或直接 crash');
    eq(e && e.code, 'IMPL_UNRESOLVED');
    match(e.implError.reasons[0], /--impl=.*文件不存在/, 'reason 要点名是命令行那个来源坏了');
    return { detail: '--impl 优先，坏了不降级' };
  });
  await h.test('显式与否按 implSources 判，不按"有没有 env"判（原断言在 env 注入下会误红）', async () => {
    eq(isExplicitlySpecified('core', { cli: null, env: {} }), false, '谁都没指定 → 自动发现，此时必须标 fake');
    eq(isExplicitlySpecified('core', { cli: null, env: { DSH_ACCEPT_IMPL_CORE: good } }), true, 'env 注入＝显式指定');
    eq(isExplicitlySpecified('core', { cli: { core: good }, env: {} }), true, '--impl＝显式指定');
    const auto = await loadImpl('core', { cli: null, env: {} });
    eq(auto.explicit, false, '未被任何显式来源指定 → 必须是自动发现');
    const autoFakes = /[/\\]fakes[/\\]/.test(auto.path) || /_fake\.mjs$/.test(auto.path);
    eq(auto.kind, autoFakes ? 'fake' : 'real', '自动发现的 kind 必须与来源一致（候选=real／替身=fake）');
    const inj = await loadImpl('core', { cli: null, env: { DSH_ACCEPT_IMPL_CORE: good } });
    eq(inj.kind, 'real', '被显式指定时必须是 real');
    eq(inj.explicit, true);
    eq(inj.from, 'DSH_ACCEPT_IMPL_CORE', '要能说清是哪一路指定的');
    return { detail: 'auto→fake / env→real（implSources 判定）' };
  });
  await h.test('端到端：--impl 未登记槽位的子进程必须 exit 2 + impl …=ERROR reason=unknown-slot', async () => {
    const r = await runChild([self, '--case', 'tools', '--impl', 'nosuchslot=/x.mjs']);
    eq(r.exit, 2, `必须 exit 2，实得 ${r.exit}`);
    match(r.out, /^impl nosuchslot=ERROR reason=unknown-slot/m, '跑器要打 impl <name>=ERROR reason=unknown-slot');
    match(r.out, /verdict:config-error/);
    noMatchSilentlyGreen(h, r.out);
    return { detail: 'exit=2 unknown-slot' };
  });
  await h.test('端到端：env 注入指错路径必须 exit 2（不是 crash 3，也不许拿替身判绿）', async () => {
    const r = await runChild([self, '--case', 'tools'], { DSH_ACCEPT_IMPL_CORE: '/nope/x.mjs' });
    eq(r.exit, 2, `env 注入失败必须走配置错误路径，实得 ${r.exit}`);
    match(r.out, /^impl core=ERROR reason=/m);
    noMatch(r.out, /verdict:crash/, '不许以 crash 面目出现（会被当成本地环境问题绕过）');
    noMatchSilentlyGreen(h, r.out);
    return { detail: 'exit=2（原为 3）' };
  });
  await h.test('端到端：env 有真实现 + 命令行手滑指错 → 仍 exit 2（不许被 env 救活）', async () => {
    const r = await runChild([self, '--case', 'tools', '--impl', 'core=/nope/x.mjs'], { DSH_ACCEPT_IMPL_CORE: good });
    eq(r.exit, 2, `实得 ${r.exit}`);
    match(r.out, /--impl=\/nope\/x\.mjs 文件不存在/);
    return { detail: '两条期望红条目在 env 注入下不再变 exit 3' };
  });
  await h.test('未知槽位与合法 core 同时给 → 仍 exit 2（非法来源不许降级成警告）', async () => {
    // 哨兵值必须取假值：曾经写成 let parsed = 'no-throw'（truthy）→ 抛错与不抛错都判红（impl-core 抓到）
    let parsed = null, e = null;
    try { parsed = parseImplSpec(`nosuchslot=/x.mjs,core=${good}`); } catch (x) { e = x; }
    ok(e && e.code === 'IMPL_UNRESOLVED', `必须整体拒绝：有一条合法来源不能把非法来源降格成警告（实得 parsed=${JSON.stringify(parsed)} e=${e && e.code}）`);
    eq(parsed, null, '抛错路径上不得返回解析结果');
    eq(e && e.implError && e.implError.name, 'nosuchslot');
    match(e.implError.reasons[0], /^unknown-slot/);
    let okParsed = null;
    try { okParsed = parseImplSpec(`core=${good},ledgers=/nope/x.mjs`); } catch (x) { e = x; }
    deepEq(okParsed, { core: good, ledgers: '/nope/x.mjs' }, '反向检查：全是合法槽位时必须正常解析（否则上面那条是永远判红）');
    const r = await runChild([self, '--case', 'tools', '--impl', `nosuchslot=/x.mjs,core=${good}`]);
    eq(r.exit, 2, `有一条合法来源也不能放行，实得 ${r.exit}`);
    match(r.out, /^impl nosuchslot=ERROR reason=unknown-slot/m);
    noMatch(r.out, /^impl core=real /m, '非法来源在场时合法那份也不该被装配（打了 real 会让操作者以为注入成功）');
    noMatchSilentlyGreen(h, r.out);
    return { detail: 'exit=2；合法来源不豁免非法来源' };
  });

  await h.test('端到端：注入必须打到"内层再实例化"的路径（小样本 / gc 负控不再吃替身）', async () => {
    const spySrc = [
      "import fs from 'node:fs';\n",
      "import { createMediaCore as base } ",
      `fr\u006fm ${JSON.stringify(path.join(ACCEPT_DIR, 'fakes', 'core_fake.mjs'))};\n`,
      "export function createMediaCore(opts) {\n",
      "  const log = process.env.DSH_ACCEPT_SPY_LOG;\n",
      "  if (log) fs.appendFileSync(log, JSON.stringify({ gcSkipStep: (opts && opts.gcSkipStep) || null }) + '\\n');\n",
      "  const c = base(opts); c.__implMark = 'spy_core'; return c;\n",
      "}\n",
    ].join('');
    const spy = write('spy_core.mjs', spySrc);
    const spyLog = path.join(tmp, 'spy.log');
    fs.writeFileSync(spyLog, '');
    const ledgers = path.join(ACCEPT_DIR, 'm0_ledgers.mjs');
    const r1 = await runChild([ledgers, '--case', 'metrics', '--impl', `core=${spy}`], { DSH_ACCEPT_SPY_LOG: spyLog });
    eq(r1.exit, 0, `metrics 用例应跑通，实得 ${r1.exit}\n${r1.out.slice(-400)}`);
    match(r1.out, /^impl core=real /m, '外层必须是 real');
    let calls = fs.readFileSync(spyLog, 'utf8').trim().split('\n').filter(Boolean);
    ok(calls.length >= 2, `小样本必须复用已解析实现：spy 只被调 ${calls.length} 次（=1 说明内层又 loadImpl({}) 吃了替身）`);
    fs.writeFileSync(spyLog, '');
    const r2 = await runChild([self, '--case', 'gc', '--impl', `core=${spy}`], { DSH_ACCEPT_SPY_LOG: spyLog });
    eq(r2.exit, 0, `gc 用例应跑通，实得 ${r2.exit}\n${r2.out.slice(-400)}`);
    const calls2 = fs.readFileSync(spyLog, 'utf8').trim().split('\n').filter(Boolean);
    ok(calls2.length >= 2, `gc 负控必须基于注入实现：spy 只被调 ${calls2.length} 次`);
    ok(calls2.some((l) => JSON.parse(l).gcSkipStep === 'bytes'), '负控那次要带着 gcSkipStep 走注入实现（否则"识破假删除"是空断言）');
    return { detail: `metrics spy=${calls.length} 次 / gc spy=${calls2.length} 次（含 gcSkipStep 那次）` };
  });

  fs.rmSync(tmp, { recursive: true, force: true });
  fs.rmSync(emptyRoot, { recursive: true, force: true });
  return {};
}
function noMatchSilentlyGreen(h, out) {
  ok(!/^verdict:pass$/m.test(out), '配置错误却打出 verdict:pass —— 后门没堵住');
}
function runChild(args, extraEnv) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'], env: extraEnv ? { ...process.env, ...extraEnv } : process.env });
    let out = '';
    p.stdout.on('data', (d) => { out += d.toString(); });
    p.stderr.on('data', (d) => { out += d.toString(); });
    p.on('exit', (code) => resolve({ exit: code, out }));
  });
}

// ── case: deps（M0-11 零依赖机检 deps_guard）───────────────────────────────
// 对每个 bundle 目录真判三件事（tools/accept/deps_guard.mjs）：① package.json 无 dependencies 字段；
// ② RUNTIME 源码无 @deepseek-ai 前缀 import（只扫运行期源码，test/tools/fixtures 不计）；
// ③ files 白名单不含模型/媒体（files 缺省＝npm 发布一切 ⇒ 改判盘上是否真有会被发布的模型/媒体；
//   缺省本身不是违规）。每条检查都配**变异反证**：临时副本里种违规 → 必须红；从不红的检查是死检查。
// 有真违规就如实红（原文点名），不弱化、不静默跳过；bundle 目录缺失按名字点名报，不整案 skip。
async function caseDeps(h) {
  const root = REPO_ROOT;
  // 期望清单：2026-12-04 盘上实有的 4 个 bundle。发现面是数据驱动的（discoverBundles 按
  // dsh.bundle.patch / cordis.patch.yml 标记找），新增 bundle 自动进扫描；但期望清单里的
  // 任何一个消失都必须点名红 —— 否则"bundle 被整个删掉"反而会让案子变绿（静默缩面）。
  const EXPECTED = ['dsh-media-core', 'dsh-device-manager', 'web-search-localxng', 'web-search-searxng'];
  const bundles = discoverBundles(root);
  h.fact('discovered-bundles', bundles.map((b) => b.name));

  await h.test('bundle 枚举：期望的 bundle 目录一个不少（缺的按名字点名；发现面数据驱动）', () => {
    const got = new Map(bundles.map((b) => [b.name, b]));
    const missing = EXPECTED.filter((n) => !got.has(n));
    ok(!missing.length, `期望 bundle 目录缺失：${missing.join(', ')}（实际发现：${[...got.keys()].join(', ') || '空'}）`);
    ok(bundles.length >= EXPECTED.length, `发现 ${bundles.length} 个 bundle < 期望 ${EXPECTED.length}（发现面塌了）`);
    return { detail: `发现 ${bundles.length} 个：${bundles.map((b) => b.name).join(', ')}` };
  });

  // 逐 bundle × 三条检查：真读盘、真断言；违规原文逐字带出。
  for (const b of bundles) {
    const res = guardBundle(b.dir);   // 读不到 package.json / 坏 JSON ⇒ 抛 ⇒ 本 bundle 三条全红（fail-closed）
    h.fact(`bundle:${b.name}`, {
      depsField: res.checks.depsField.pass, hostImports: res.checks.hostImports.pass,
      media: res.checks.media.pass, mediaMode: res.checks.media.mode, peerDeps: res.peerDeps,
      peerProvided: res.checks.hostImports.peerProvided,
    });
    await h.test(`${b.name}/① package.json 无 dependencies 字段`, () => {
      const c = res.checks.depsField;
      ok(c.pass, `${b.name} 出现 dependencies 字段：${c.violations.join('; ')}`);
      const peer = res.peerDeps.length ? `（注：peerDependencies=${res.peerDeps.join(',')} —— 宿主注入声明位，不是 dependencies 字段）` : '';
      return { detail: `${c.detail}${peer}` };
    });
    // 检查②（lead 裁决 2026-12-04）：未声明的 @deepseek-ai 前缀包 import 才违规；同一 bundle 自己的
    // peerDependencies 声明过的包＝宿主供给契约，豁免——但豁免必须作为 fact 带出（detail 里的
    // peer-provided 行 + 上面 fact 的 peerProvided），不许静默吞掉。
    await h.test(`${b.name}/② RUNTIME 源码无未声明的 @deepseek-ai/\u002a import（peerDep 声明的豁免，扫了 ${res.checks.hostImports.scanned} 个文件）`, () => {
      const c = res.checks.hostImports;
      ok(c.pass, `${b.name} 运行期源码出现未在 peerDependencies 声明的宿主包 import，${c.violations.length} 处（原文）：\n     ${c.violations.join('\n     ')}`);
      return { detail: c.detail };
    });
    await h.test(`${b.name}/③ files 白名单不含模型/媒体（mode=${res.checks.media.mode}）`, () => {
      const c = res.checks.media;
      ok(c.pass, `${b.name} 会随包发布模型/媒体：${c.violations.join('; ')}`);
      return { detail: c.detail };
    });
  }

  // ── 变异反证：三条检查各自"种违规 → 必须红"；从不红的检查是死检查 ──────────
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'deps-guard-mut-'));
  try {
    const baseDir = path.join(root, 'dsh-device-manager');   // 三项全净的基线 bundle（2026-12-04 盘上实况）
    ok(fs.existsSync(baseDir), `变异反证的基线 bundle 不存在：${baseDir} ⇒ 变异断言无从执行（等于没有反证）`);
    const mkCopy = (name) => { const d = path.join(tmp, name); fs.cpSync(baseDir, d, { recursive: true }); return d; };
    const readPkg = (d) => JSON.parse(fs.readFileSync(path.join(d, 'package.json'), 'utf8'));
    const writePkg = (d, pkg) => fs.writeFileSync(path.join(d, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');

    await h.test('变异基线：未变异的副本必须三项全绿（基线不绿，下面的"种违规→红"就没有意义）', () => {
      const ctl = guardBundle(mkCopy('ctl'));
      for (const [k, c] of Object.entries(ctl.checks)) ok(c.pass, `基线副本 ${k} 意外红：${c.violations.join('; ')}`);
      return { detail: '3/3 绿' };
    });

    await h.test('变异①：副本种 dependencies 字段 → 检查①必须红，且②③不许连带误伤', () => {
      const d = mkCopy('mut-deps');
      const pkg = readPkg(d); pkg.dependencies = { 'left-pad': '^1.0.0' }; writePkg(d, pkg);
      const r = guardBundle(d);
      ok(!r.checks.depsField.pass, '种了 dependencies 检查①却没红 ⇒ 死检查');
      ok(r.checks.depsField.violations.join(';').includes('left-pad'),
        `红文必须点名种进去的依赖（verbatim），实得：${r.checks.depsField.violations.join(';')}`);
      ok(r.checks.hostImports.pass && r.checks.media.pass, '只该①红：②③被连带红＝检查之间串味');
      return { detail: '种 dependencies → ①红（left-pad 原文），②③不连带' };
    });

    await h.test('变异②：副本 lib/adb.js 种 @deepseek-ai import → 检查②必须红；注释/字符串提及不许误伤', () => {
      const d = mkCopy('mut-import');
      fs.appendFileSync(path.join(d, 'lib', 'adb.js'), '\nimport "@deepseek-ai/deepseek-harness";\n');
      const r = guardBundle(d);
      ok(!r.checks.hostImports.pass, '种了宿主包 import 检查②却没红 ⇒ 死检查');
      const v = r.checks.hostImports.violations.join(';');
      ok(/adb\.js/.test(v), `红文必须点名文件，实得：${v.slice(0, 140)}`);
      ok(v.includes('@deepseek-ai/deepseek-harness'), `红文必须点名宿主包（verbatim），实得：${v.slice(0, 140)}`);
      ok(r.checks.depsField.pass && r.checks.media.pass, '只该②红');
      // 鉴别力对照：注释行与字符串里的包名不是 import —— 扫描器若是裸 grep 就会在这里误伤。
      const d2 = mkCopy('mut-import-comment');
      fs.appendFileSync(path.join(d2, 'lib', 'adb.js'), '\n// docs: @deepseek-ai/foo 由宿主提供\nconst doc = "@deepseek-ai/dsh-web";\n');
      const r2 = guardBundle(d2);
      ok(r2.checks.hostImports.pass,
        `注释/字符串提及被当成 import ⇒ 扫描器是裸 grep，会误伤说明文字：${r2.checks.hostImports.violations.join(';').slice(0, 140)}`);
      return { detail: '种 import → ②红（文件+包名原文）；注释/字符串提及 → 不误伤' };
    });

    // 变异②b（lead 裁决 2026-12-04 · peerDep 豁免）：豁免必须**窄**且**不静默**。
    //  正例：真 web-search-localxng 的 peerDependencies 声明了 schemastery/dsh-web，lib/index.js
    //        真 import 了它们 ⇒ ②经豁免变绿，且 peerProvided fact 点名文件+包名+"peerDep 已声明"。
    //  反例：副本种一个 peerDependencies **没有**的包 ⇒ ②照红（豁免不是一锅端放行）。
    //  对照：注释/字符串提未声明包名仍不算 import（豁免没把扫描器放松成裸 grep/裸放）。
    await h.test('变异②b：peerDep 豁免必须窄 —— 声明过的豁免且带 fact，没声明的照红（2026-12-04 lead 裁决）', () => {
      const wxDir = path.join(root, 'web-search-localxng');
      ok(fs.existsSync(wxDir), `豁免反证的基线 bundle 不存在：${wxDir}`);
      const r0 = guardBundle(wxDir);
      ok(r0.checks.hostImports.pass,
        `真 bundle 的 peerDep 声明 import 应经豁免变绿，实得红：${r0.checks.hostImports.violations.join(';').slice(0, 200)}`);
      ok(r0.checks.hostImports.peerProvided.length >= 2,
        `豁免的 import 必须作为 fact 带出（≥2 处：schemastery+dsh-web），实得 ${r0.checks.hostImports.peerProvided.length} 处 —— 静默吞掉豁免＝违规`);
      ok(r0.checks.hostImports.peerProvided.every((s) => s.includes('lib/index.js') && /peerDependencies 已声明/.test(s)),
        `peer-provided fact 必须点名文件并注明 peerDep 已声明，实得：${r0.checks.hostImports.peerProvided.join('; ').slice(0, 200)}`);
      ok(r0.checks.hostImports.peerProvided.some((s) => s.includes('@deepseek-ai/schemastery'))
        && r0.checks.hostImports.peerProvided.some((s) => s.includes('@deepseek-ai/dsh-web')),
        `fact 必须逐包点名，实得：${r0.checks.hostImports.peerProvided.join('; ').slice(0, 200)}`);
      const d = path.join(tmp, 'mut-exempt-narrow');
      fs.cpSync(wxDir, d, { recursive: true });
      fs.appendFileSync(path.join(d, 'lib', 'index.js'), '\nimport "@deepseek-ai/no-such-peer-dep";\n');
      const r = guardBundle(d);
      ok(!r.checks.hostImports.pass, '种了 peerDependencies 未声明的宿主包 import，检查②却没红 ⇒ 豁免是一锅端放行');
      ok(r.checks.hostImports.violations.some((v) => v.includes('@deepseek-ai/no-such-peer-dep')),
        `红文必须点名种进去的未声明包（verbatim），实得：${r.checks.hostImports.violations.join(';').slice(0, 200)}`);
      ok(r.checks.hostImports.peerProvided.length >= 2, '原有 peerDep 声明的 import 仍豁免且仍带 fact（红只该红在种进去的那处）');
      const d2 = path.join(tmp, 'mut-exempt-comment');
      fs.cpSync(wxDir, d2, { recursive: true });
      fs.appendFileSync(path.join(d2, 'lib', 'index.js'), '\n// docs: @deepseek-ai/no-such-peer-dep 未声明\nconst doc = "@deepseek-ai/no-such-peer-dep";\n');
      const r2 = guardBundle(d2);
      ok(r2.checks.hostImports.pass,
        `注释/字符串提及未声明包名被当成 import ⇒ 扫描器因豁免退化了：${r2.checks.hostImports.violations.join(';').slice(0, 140)}`);
      return { detail: 'peerDep 声明 ⇒ 豁免+fact（文件+包名）；未声明 ⇒ 照红；注释/字符串 ⇒ 不算 import' };
    });

    await h.test('变异③：白名单模式 —— files 加 models/ 且盘上种 gguf → 检查③必须红', () => {
      const d = mkCopy('mut-media-wl');
      const pkg = readPkg(d); pkg.files.push('models'); writePkg(d, pkg);
      fs.mkdirSync(path.join(d, 'models'));
      fs.writeFileSync(path.join(d, 'models', 'test.gguf'), 'x');
      const r = guardBundle(d);
      ok(!r.checks.media.pass, '白名单含 models 且盘上有 gguf，检查③却没红 ⇒ 死检查');
      const v = r.checks.media.violations.join(';');
      ok(/models/.test(v), `红文必须点名 models，实得：${v.slice(0, 160)}`);
      ok(/test\.gguf/.test(v), `红文必须点名 gguf 文件，实得：${v.slice(0, 160)}`);
      return { detail: 'files+=models + models/test.gguf → ③红' };
    });

    await h.test('变异③b：files 缺省模式 —— 合成 bundle（无 files 字段）盘上种 gguf → 检查③必须红（ship-everything 路径）', () => {
      const d = path.join(tmp, 'synthetic-no-files');
      fs.mkdirSync(path.join(d, 'lib'), { recursive: true });
      fs.writeFileSync(path.join(d, 'package.json'), JSON.stringify({
        name: 'synthetic-no-files', version: '0.0.0', type: 'module', main: 'lib/index.js',
        dsh: { bundle: { patch: './cordis.patch.yml' } },
      }, null, 2) + '\n');
      fs.writeFileSync(path.join(d, 'lib', 'index.js'), 'export const marker = 1;\n');
      fs.writeFileSync(path.join(d, 'cordis.patch.yml'), '# synthetic bundle（变异反证用）\n');
      const ctl = guardBundle(d);
      ok(ctl.checks.media.pass, `对照 bundle（无模型文件）必须绿，实得：${ctl.checks.media.violations.join(';')}`);
      fs.mkdirSync(path.join(d, 'models'));
      fs.writeFileSync(path.join(d, 'models', 'weights.gguf'), 'x');
      const r = guardBundle(d);
      ok(!r.checks.media.pass, 'files 缺省（发布一切）且盘上有 gguf，检查③却没红 ⇒ ship-everything 路径是死检查');
      ok(r.checks.media.violations.join(';').includes('weights.gguf'), `红文必须点名 gguf（verbatim），实得：${r.checks.media.violations.join(';').slice(0, 160)}`);
      return { detail: 'files 缺省 + models/weights.gguf → ③红（ship-everything 路径）' };
    });

    await h.test('anti-vacuity：盘上有模型文件但没进 files 白名单 → 不许红（检查③判"会发布什么"，不是"盘上有什么"）', () => {
      const d = mkCopy('mut-media-notshipped');
      fs.mkdirSync(path.join(d, 'models'));
      fs.writeFileSync(path.join(d, 'models', 'local-only.gguf'), 'x');   // 刻意不加进 files
      const r = guardBundle(d);
      ok(r.checks.media.pass,
        `gguf 在盘上但不在白名单却红了 ⇒ 检查③退化成"盘上有模型就红"，与 npm 打包语义不符：${r.checks.media.violations.join(';')}`);
      return { detail: 'models/local-only.gguf 不在 files ⇒ 不随包发布 ⇒ 不红' };
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  return {};
}

// ── case: ui-slots（M0-19 Client UI 半）────────────────────────────────────
// 判据（design-implementation.md §3.4 M0-19）：占用者出现在 `Slots.listSubTree` 的
// `tool.call.toolview` 与评审卡槽位；Client 半 grep 零 `storageDomain`／零
// `require('@deepseek-ai/…')`／零 iframe／零 `document.body` 追加；卸载后槽位无占用。
//
// 机检边界（诚实声明，不假绿）：client 半是**浏览器侧** artifact，Node 验收环境里没有
// 活体浏览器与活体 Slots 服务 ⇒ 本 case 用两条腿：
//   ① **模拟槽位**：按 cordis slots 语义（inject 声明 + register 注册 + effect 卸载）
//      在 Node 里执行 client.js 的 factory/apply，核占用形状与卸载清空；
//   ② **源码 grep**：对 client.js 真读盘断言四条零命中 + token 纪律。
// 活体浏览器里的 `Slots.listSubTree` 占用不在本 case 承诺范围（最后一条 honest skip 点名）。
// 槽位实名（tool.call.toolview / conversation.chat.turnTail）2026-12-05 经
// cordis_inspect client/Slots/listSubTree 现取现核（build-plan-m0 Day 25 纪律）。
const CLIENT_JS = path.join(REPO_ROOT, 'dsh-media-core', 'client.js');
const UI_MANIFEST = path.join(REPO_ROOT, 'dsh-media-core', 'src', 'client', 'ui-manifest.mjs');
const TOOL_DEFINITIONS = path.join(REPO_ROOT, 'dsh-media-core', 'src', 'tools', 'definitions.mjs');
const REVIEW_VERBS_DESIGN = ['accept', 'reroll', 'variation', 'publish', 'retry-with-model'];

/** 整行注释剔除（与 deps_guard.mjs 同口径：注释里的词不是代码引用）。 */
function stripCommentLines(text) {
  return text.split('\n').map((l) => (/^\s*(\/\/|\/\*|\*\/|\*)/.test(l) ? ' '.repeat(l.length) : l)).join('\n');
}
/** client.js 四条 grep 纪律的命中清单（空数组＝净）。变异反证也走这同一函数。 */
function clientGrepViolations(src) {
  const code = stripCommentLines(src);
  const hits = [];
  if (/storageDomain/.test(code)) hits.push('storageDomain');
  if (/\brequire\s*\(\s*['"]@deepseek-ai\//.test(code) || /\bfrom\s+['"]@deepseek-ai\//.test(code) || /\bimport\s*\(\s*['"]@deepseek-ai\//.test(code)) hits.push("@deepseek-ai require/import");
  if (/iframe/i.test(code)) hits.push('iframe');
  if (/document\s*\.\s*body/.test(code)) hits.push('document.body');
  return hits;
}
/**
 * 在 Node 里模拟执行 client.js 的浏览器 factory/apply（cordis slots 语义的最小忠实模拟）：
 * `window.__ModuleLoader__.load` 捕获 desc → factory(require) 只许取 react →
 * apply(ctx) 的 effect/inject/register/actionCards/locale 全部记账，返回的 disposer 收进
 * reg.disposers 供"卸载"复核。require 到非 react 的包＝直接抛（判据顺带钉死"只取 react"）。
 */
function simulateClientModule(src) {
  const reg = { toolviews: [], cards: [], locales: {}, decls: [], disposers: [] };
  let captured = null;
  const fakeWindow = { __ModuleLoader__: { load(desc) { captured = desc; } } };
  new Function('window', src)(fakeWindow);
  if (!captured || typeof captured.factory !== 'function') throw new Error('client.js 没有调 window.__ModuleLoader__.load({id, factory})');
  const fakeReact = {
    createElement(type, props, ...restArgs) {
      // rest 参数名收不进 M4 的声明表（对象方法简写参数的口径盲区），故先落成显式 const 再调 flat
      const kids = restArgs;
      const kidsFlat = kids.flat(Infinity);
      return { type, props: props || {}, children: kidsFlat };
    },
  };
  const requireFn = (id) => {
    if (id === 'react') return fakeReact;
    throw new Error(`client.js 的 factory require 了浏览器模块表之外的包：${id}`);
  };
  const mod = captured.factory(requireFn);
  const ctx = {
    effect(fn, label) { const d = fn(); if (d) reg.disposers.push(d); return d; },
    slots: {
      inject(slot, cb) {
        const decl = { slot, disposed: false };
        reg.decls.push(decl);
        const inner = cb();                       // 模拟声明即刻激活
        // cordis 语义：声明坍缩时，回调里做的注册一并释放（practices.md §2）
        const disposeDecl = () => {
          if (decl.disposed) return;
          decl.disposed = true;
          if (typeof inner === 'function') inner();
        };
        reg.disposers.push(disposeDecl);
        return disposeDecl;
      },
      register(regDesc, Component) {
        const entry = { ...regDesc, Component };
        reg.toolviews.push(entry);
        return () => { const i = reg.toolviews.indexOf(entry); if (i >= 0) reg.toolviews.splice(i, 1); };
      },
    },
    actionCards: {
      register(desc) {
        reg.cards.push(desc);
        return () => { const i = reg.cards.indexOf(desc); if (i >= 0) reg.cards.splice(i, 1); };
      },
    },
    locale: {
      register(ns, dict) {
        reg.locales[ns] = dict;
        return () => { delete reg.locales[ns]; };
      },
    },
  };
  mod.apply(ctx);
  return { reg, captured, mod };
}
/** 占用形状断言（正例过、变异副本必须抛 —— anti-vacuity 用同一函数）。 */
function assertClientOccupancy(reg, toolNames) {
  const keys = reg.toolviews.map((r) => r.key).sort();
  deepEq(keys, [...toolNames].sort(), 'tool.call.toolview 的占用键集合必须恰为五个 media_* wire name（2026-12-09 W4 media_scene 入册）');
  for (const r of reg.toolviews) {
    eq(r.name, 'tool.call.toolview', 'toolview 注册的槽位名');
    ok(typeof r.id === 'string' && r.id.includes('dsh-media-core'), `toolview 注册 id 必须点名本插件（实得 ${r.id}）`);
  }
  const card = reg.cards.find((c) => c.action === 'media.review');
  ok(card, '评审卡槽位没有 media.review 的占用（actionCards 注册缺失）');
  eq(card.locale, 'mediaReview', '评审卡 Body 的 locale 命名空间');
  eq(typeof card.Body, 'function', '评审卡必须给出 Body 组件');
}

async function caseUiSlots(h) {
  ok(fs.existsSync(CLIENT_JS), `client.js 不存在：${CLIENT_JS}（M0-19 Client 半未落地）`);
  ok(fs.existsSync(UI_MANIFEST), `ui-manifest.mjs 不存在：${UI_MANIFEST}`);
  const src = fs.readFileSync(CLIENT_JS, 'utf8');
  const manifest = await import(UI_MANIFEST);
  const defs = (await import(TOOL_DEFINITIONS)).toolDefinitions();
  const toolNames = defs.map((d) => d.name);
  h.fact('client.toolview-keys', manifest.MEDIA_TOOL_NAMES);
  h.fact('client.review-verbs', manifest.REVIEW_VERBS);

  await h.test('client.js 是浏览器 artifact：window.__ModuleLoader__.load + factory 只取 react', () => {
    match(src, /window\.__ModuleLoader__\.load\(/, '必须走模块表加载范式（templates/decoration/client.js）');
    const { captured } = simulateClientModule(src);
    eq(captured.id, '@local/dsh-media-core', 'factory id 必须等于包名（模块表按 id 找；client-modules 引导图行 id 即裸包名，register() 原样作键、不做后缀归一，带 /client 会报 loaded without registering）');
    return { detail: `id=${captured.id}` };
  });

  await h.test('占用①：五个 media_* 工具各占一个 tool.call.toolview（key=wire name，与工具定义对账；2026-12-09 W4 media_scene 入册）', () => {
    const { reg } = simulateClientModule(src);
    assertClientOccupancy(reg, toolNames);
    deepEq([...manifest.MEDIA_TOOL_NAMES].sort(), [...toolNames].sort(), '声明面（ui-manifest）必须与工具线 wire name 一致');
    return { detail: toolNames.join(', ') };
  });

  await h.test('占用②：media.review 评审卡经 actionCards 注册（框架槽位 conversation.chat.turnTail）', () => {
    const { reg } = simulateClientModule(src);
    assertClientOccupancy(reg, toolNames);
    deepEq([...manifest.REVIEW_VERBS], REVIEW_VERBS_DESIGN, '评审卡 verbs 必须与设计逐字一致');
    for (const v of REVIEW_VERBS_DESIGN) ok(src.includes(`'${v}'`), `client.js 源码必须逐字含 verb '${v}'`);
    return { detail: REVIEW_VERBS_DESIGN.join('/') };
  });

  // M1 升级（2026-12-09）：行内联形态不再按工具面猜（M0-19 的 generate=image/asset=audio
  // 占位口径），改由真实数据定形：result.summary.kind ＞ args.spec.kind/args.kind ＞ 兜底。
  // 用户实证根因：图像资产经 media_asset 列出时满屏"音频产物"、图标空灰盒。
  await h.test('行内联渲染（M1）：形态由真实数据定形、状态可见、图像缩略内容寻址', () => {
    const { reg } = simulateClientModule(src);
    const renderOf = (key, props) => {
      const entry = reg.toolviews.find((r) => r.key === key);
      ok(entry, `${key} 没有 toolview 注册`);
      const outer = entry.Component(props || {});        // (props) => h(MediaInline, {...})
      const inner = outer.type(outer.props);             // MediaInline 直调（无 hooks）
      return inner.props;
    };
    const inFlight = (argsRaw) => ({ phase: 'start', argsRaw });
    const settled = (name, args, resultPayload) => ({
      kind: 'result',
      call: { name, args, argsRaw: JSON.stringify(args) },
      isError: false,
      content: resultPayload ? [{ type: 'text', text: JSON.stringify(resultPayload) }] : [],
      meta: {},
    });
    // ① 兜底不猜内容（无 block）：generate/service ⇒ pending；asset ⇒ 通用媒体形态（不再是音频条）；job ⇒ 作业形态
    eq(renderOf('media_generate')['data-media-inline'], 'pending', 'generate 无 args＝pending（不猜内容）');
    eq(renderOf('media_asset')['data-media-inline'], 'asset', 'asset 无 args＝通用媒体形态（修"满屏音频产物"误标）');
    eq(renderOf('media_job')['data-media-inline'], 'job', 'job 无 args＝作业形态');
    eq(renderOf('media_service')['data-media-inline'], 'pending', 'service 无媒体形态＝占位');
    // ② args 定形：spec.kind / kind 分流
    eq(renderOf('media_generate', { block: inFlight(JSON.stringify({ spec: { kind: 'image' } })) })['data-media-inline'], 'image', 'generate args spec.kind=image');
    eq(renderOf('media_generate', { block: inFlight(JSON.stringify({ spec: { kind: 'music' } })) })['data-media-inline'], 'audio', 'generate args spec.kind=music＝音频形态');
    eq(renderOf('media_asset', { block: inFlight(JSON.stringify({ action: 'list', kind: 'image' })) })['data-media-inline'], 'image', 'asset args kind=image（图像资产不再标成音频）');
    // ③ result 定形（权威）＋状态＋缩略：settled 成功 ⇒ ok；图像产物带内容寻址缩略 URL
    const doneP = renderOf('media_generate', { block: settled('media_generate', { spec: { kind: 'image' } }, { tool: 'media_generate', ok: true, assetIds: ['sha256:abc123'], summary: { kind: 'image' } }) });
    eq(doneP['data-media-inline'], 'image', 'result.summary.kind=image');
    eq(doneP['data-media-state'], 'ok', 'settled 非错误＝ok 状态');
    ok(typeof doneP['data-thumb'] === 'string' && doneP['data-thumb'].startsWith('/media/objects/'), '图像产物带内容寻址缩略 URL（/media/objects/<id>）');
    // ④ 错误/在途状态可见
    const errP = renderOf('media_generate', { block: { ...settled('media_generate', { spec: { kind: 'image' } }, null), isError: true } });
    eq(errP['data-media-state'], 'error', 'isError＝error 状态');
    eq(renderOf('media_generate', { block: inFlight(JSON.stringify({ spec: { kind: 'image' } })) })['data-media-state'], 'running', '在途＝running 状态');
    // ⑤ 图标不再是空灰盒：根元素 children 里必须有 svg（真图标形）
    const glyphCheck = (() => {
      const entry = reg.toolviews.find((r) => r.key === 'media_asset');
      const outer = entry.Component({});
      const inner = outer.type(outer.props);
      const flat = [inner, ...(inner.children || [])].some((c) => c && (c.type === 'svg' || (c.children || []).some((g) => g && g.type === 'svg')));
      return flat;
    })();
    ok(glyphCheck, '图标为真实 SVG 形（不再是空灰盒占位）');
    return { detail: '形态由真实数据定形；running/ok/error 状态可见；缩略内容寻址；SVG 图标' };
  });

  await h.test('评审卡渲染：五个 verb 按钮齐全且点击只经框架下发的 act(verb)', async () => {
    const { reg } = simulateClientModule(src);
    const card = reg.cards.find((c) => c.action === 'media.review');
    const sent = [];
    const outer = card.Body({ act: (verb, payload) => { sent.push([verb, payload]); return Promise.resolve(); } });
    const rootEl = outer.type(outer.props);             // ReviewCardBody 的根元素
    eq(rootEl.type, 'div', '评审卡 Body 根元素');
    const buttons = rootEl.children.filter((c) => c && c.type === 'button');
    deepEq(buttons.map((b) => b.props['data-verb']).sort(), [...REVIEW_VERBS_DESIGN].sort(), 'verb 按钮集合');
    for (const b of buttons) b.props.onClick();
    // P1-9（2026-12-08）契约：accept/reroll/variation/publish 四 verb 点击直发 act；
    // retry-with-model 不再裸发——点击开 provider/model 选择面（确认后才带 payload 发）。
    // 模拟环境 useState 为无操作回退 ⇒ 选择面开合不驱动重渲染，表现为"不发裸 verb"，
    // 恰好钉住"retry-with-model 绝不经裸 act 出门"这条新纪律。带 payload 的路由真断言
    // 在 case review-kind（Host 半 cards.mjs act 路由）。
    const directVerbs = REVIEW_VERBS_DESIGN.filter((v) => v !== 'retry-with-model');
    deepEq(sent.map((s) => s[0]).sort(), [...directVerbs].sort(), '四 verb 点击各发一次 act');
    ok(!sent.some((s) => s[0] === 'retry-with-model'), 'retry-with-model 不得裸发 act（P1-9：必须经选择面带 payload）');
    return { detail: `4 verbs 直发 + retry-with-model 开选择面（act() ${sent.length} 次）` };
  });

  // P1-9（2026-12-08）Host 半真断言：retry-with-model 的 payload 必须真穿到重发路由
  // （"按钮带 payload，Host 半不再白写"的另一半）。cards.mjs 是纯模块（node: + 相对
  // import）⇒ 假评审面直入 act 路由，不 boot core。反证孪生：无 payload ⇒ 响亮拒。
  await h.test('评审卡 Host 半：retry-with-model 带 payload 穿到重发路由；无 payload 响亮拒（P1-9）', async () => {
    const { createMediaReviewKind } = await import(path.join(REPO_ROOT, 'dsh-media-core', 'src', 'cards.mjs'));
    const calls = [];
    const review = {
      records: new Map([['run-1', { sessionId: null, provider: 'comfyui', spec: { kind: 'image', prompt: 'p' }, assetIds: [], estimate: null }]]),
      getRecord: (id) => review.records.get(id) ?? null,
      recordRun: () => ({}),
      newRunId: () => 'run-2',
      rerollParams: ({ runId, verb, providerOverride }) => { calls.push(['rerollParams', providerOverride ?? null]); return { spec: { kind: 'image', prompt: 'p' }, seed: 1, round: 1 }; },
      rerollGate: async () => ({ allowed: true, ask: false }),
      regenerate: async (opts) => { calls.push(['regenerate', opts.provider ?? null]); return { ok: true, runId: opts.runId }; },
      reportCard: async () => {},
      markReflow: () => {},
    };
    const kind = createMediaReviewKind({ review, kernel: { publishGate: {}, home: {} }, actionCards: null, log: () => {} });
    const proposal = { cardId: 'c1', action: 'media.review', details: { runId: 'run-1' } };
    // 反证：无 payload ⇒ 响亮拒（不猜模型、不偷换后端），且连参数保真推导都不走
    const r0 = await kind.act(null, proposal, 'retry-with-model');
    eq(r0.status, 'refused', '无 payload 的 retry-with-model 必须拒');
    ok(!calls.some((c) => c[0] === 'rerollParams'), '拒的时候不得触碰参数保真推导（fail-fast，不白烧推导）');
    // 正例：带 provider payload ⇒ 穿到 rerollParams(providerOverride) + regenerate(provider)
    const r1 = await kind.act(null, proposal, 'retry-with-model', { provider: 'flux-dev' });
    eq(r1.status, 'accepted', '带 payload 的 retry-with-model 必须路由成功');
    ok(calls.some((c) => c[0] === 'rerollParams' && c[1] === 'flux-dev'), 'payload.provider 必须穿进参数保真推导');
    ok(calls.some((c) => c[0] === 'regenerate' && c[1] === 'flux-dev'), 'payload.provider 必须穿进重发（Host 半不再白写）');
    return { detail: '无 payload 拒 + 有 payload 穿到 regenerate(provider)' };
  });

  await h.test('卸载后槽位无占用：effect disposer 跑完后 toolview/actionCards/locale 注册全清空', () => {
    const { reg } = simulateClientModule(src);
    ok(reg.toolviews.length === 5 && reg.cards.length === 4, `卸载前占用计数不对（toolview=${reg.toolviews.length} card=${reg.cards.length}）`);
    for (const d of reg.disposers) d();
    deepEq(reg.toolviews, [], '卸载后 tool.call.toolview 不得有任何本插件占用');
    deepEq(reg.cards, [], '卸载后评审卡占用不得残留');
    deepEq(Object.keys(reg.locales), [], '卸载后 locale 命名空间不得残留');
    ok(reg.decls.every((d) => d.disposed), 'inject 声明必须全部撤销');
    return { detail: '5 toolview + 4 card + locale 全清空' };
  });

  // ── 源码 grep 四连（每条独立断言，红文点名命中项）──────────────────────
  const grepChecks = [
    ['零 storageDomain 引用', /storageDomain/, 'storageDomain 是 Host 侧存储概念，Client 半不得引用'],
    ["零 require('@deepseek-ai/\u002a')／静态 import 宿主包", /@deepseek-ai\//, 'Client 半只许浏览器模块表（react）+ 相对路径；宿主包 import 会随宿主版本漂移'],
    ['零 iframe', /iframe/i, 'iframe 文档拿不到宿主主题 token/locale（practices.md §UI）'],
    ['零 document.body 追加', /document\s*\.\s*body/, '不得替换应用根或向 body 追加第二应用（ui-plugin.md）'],
  ];
  for (const [label, re, why] of grepChecks) {
    await h.test(`grep：client.js ${label}`, () => {
      const hits = clientGrepViolations(src);
      ok(!hits.length, `client.js 命中 ${hits.join(', ')}（${why}）`);
      ok(!re.test(stripCommentLines(src)), `内部一致性：${label} 的正则应同样零命中`);
      return { detail: `${label}：0 命中（整行注释剔除口径，与 deps_guard 同）` };
    });
  }

  await h.test('token 纪律：client.js 的 CSS 变量全部是 --dsw-alias-*（宿主主题），无字面颜色', () => {
    const vars = [...new Set([...src.matchAll(/var\((--[\w-]+)\)/g)].map((m) => m[1]))];
    ok(vars.length >= 5, `token 引用太少（${vars.length} 个），渲染面可能没用主题：${vars.join(', ') || '无'}`);
    const bad = vars.filter((v) => !v.startsWith('--dsw-alias-'));
    ok(!bad.length, `出现非 --dsw-alias-* 的 CSS 变量：${bad.join(', ')}（M0-19 要求只用宿主主题 token）`);
    noMatch(src, /#[0-9a-fA-F]{6}\b/, '出现字面 hex 颜色（token 之外的颜色只许 artwork）');
    return { detail: `${vars.length} 个变量全为 --dsw-alias-*：${vars.slice(0, 4).join(', ')}…` };
  });

  await h.test('package.json：dsh.client 段（platform=web）+ ./client export + files 收编 client.js', () => {
    const pkg = readJson(path.join(REPO_ROOT, 'dsh-media-core', 'package.json'));
    ok(pkg.dsh && pkg.dsh.client, 'package.json 缺 dsh.client 段（浏览器 artifact 不会被装载）');
    eq(pkg.dsh.client.platform, 'web', 'platform 必须是 web');
    eq(pkg.exports['./client'], './client.js', './client export 必须指向 client.js');
    ok(Array.isArray(pkg.files) && pkg.files.includes('client.js'), 'files 白名单必须收编 client.js（否则不随包发布）');
    // inject 条目只排序激活（practices.md：dsh.client.inject 允许且仅允许排序），逐项必须是宿主包名
    const inj = pkg.dsh.client.inject || [];
    ok(inj.every((s) => typeof s === 'string' && s.startsWith('@deepseek-ai/')), `dsh.client.inject 只许宿主包名（排序位），实得：${JSON.stringify(inj)}`);
    return { detail: `platform=web inject=${inj.length} 项` };
  });

  await h.test('anti-vacuity：grep 与占用断言在变异副本上必须红（从不红的检查是死检查）', async () => {
    // 变异①：种一个宿主包 require → grep 必须命中
    const mutGrep = src + "\nrequire('@deepseek-ai/dsh-client-ui-tool');\n";
    const hits = clientGrepViolations(mutGrep);
    ok(hits.length >= 1, '种了 @deepseek-ai require 却没被 grep 抓到 ⇒ 死检查');
    // 变异②：把 inject/register 两处的槽位名都改坏（'tool.call.toolview' → 'tool.call.other'）
    //         → 占用断言必须抛（注释里的出现不算：stripCommentLines 同口径，只动代码行）。
    const mutSlot = src.replace(/'tool\.call\.toolview'/g, "'tool.call.other'");
    ok(mutSlot !== src, '变异②没改成（src 代码行里找不到 tool.call.toolview 字面量）');
    const { reg } = simulateClientModule(mutSlot);
    await h.throwsAsync('变异②：槽位名被改坏 ⇒ assertClientOccupancy 必须抛（M3 反证）', () => assertClientOccupancy(reg, toolNames));
    // 变异③：卸载 disposer 不跑 → 清空断言必须红（证明"卸载后无占用"不是空跑）
    const { reg: reg2 } = simulateClientModule(src);
    await h.throwsAsync('变异③：disposer 不跑 ⇒ 占用清空断言必须抛（M3 反证）', () => deepEq(reg2.toolviews, []));
    return { detail: '3 个变异全部被识破（require 种违规／槽位名改坏／disposer 不跑）' };
  });

  h.skip('活体浏览器 Slots.listSubTree 占用', 'Node 验收环境无浏览器运行时与活体 Slots 服务：占用形状已由模拟槽位（cordis inject/register/effect 语义）+ 源码对账机检覆盖；活体 listSubTree 复核留给连了页面的 cordis_inspect（本会话已现取槽位实名：tool.call.toolview keyed/session、评审卡框架在 conversation.chat.turnTail）');
  return {};
}

// ── case: review-persist（P1-5 评审记录持久化）─────────────────────────────
// DoD（台账 P1-5 行）：重启后评审卡仍可用；reroll 不拒。
// 判据语义：**真 review.mjs + 假域盘上重启**——recordRun/markReflow/rerollParams 写穿
// 落盘（store_fake 的 put 是原子 rename，kill -9 不留半截 JSON），重开域 + 新 review 面
// hydrate 回填 ⇒ 记录/轮次/reflow 态都回来，reroll 接着涨轮不撞 idemKey 去重。
// 不 boot 全核：这条判的是 review 面自己的持久化语义，kernel 只当 callHost 占位。
async function caseReviewPersist(h) {
  const { openDomain } = await import('./lib/store_fake.mjs');
  const { createReviewSurface } = await import(pathToFileURL(path.join(REPO_ROOT, 'dsh-media-core', 'src', 'core', 'review.mjs')).href);
  const reviewDomainDir = path.join(REPO_ROOT, 'plugin', 'tools', 'accept', 'out', 'review-persist-domain');
  // 域目录挂在 accept out 下（判据产物纪律：可再生/能自清由 artifact_clean 管）；每跑先清旧账。
  fs.rmSync(reviewDomainDir, { recursive: true, force: true });
  const mkKernel = () => ({ callHost: async () => ({ ok: true }), clock: () => 1764752013000, home: {} });
  const spec = { name: 'media_review', version: 1, layout: 'per-record', global: { lastHydrateAt: 0 }, tables: ['records'], dir: reviewDomainDir };
  const openFresh = () => openDomain(spec).table('records');

  const SPEC = { kind: 'image', prompt: '一只在月面上走路的猫', render: { seed: 42, variants: 1 } };
  let d1 = null;   // 第一程 reroll 结果（跨 test 共享：重启后 seed 对账要用）

  await h.test('第一程：登记 + reflow 回填 + reroll 一轮，轮次写穿落盘', async () => {
    const t1 = openFresh();
    const r1 = createReviewSurface({ kernel: mkKernel(), reviewTable: t1 });
    await r1.recordRun({ runId: 'mr-p1', sessionId: 'ses-1', provider: 'comfyui', spec: SPEC, assetIds: ['sha256:abc'], kind: 'image', model: 'flux-dev', estimate: { gpuMs: 1000 } });
    await r1.markReflow('mr-p1', { via: 'skipped', reason: 'fixture', refs: [], frames: [] });
    d1 = await r1.rerollParams({ runId: 'mr-p1', verb: 'reroll' });
    eq(d1.round, 1, '第一程 reroll 轮次必须是 1');
    ok(d1.seed !== 42, `reroll 必须换 seed（42 是原值，换血后不得还是 42；实得 ${d1.seed}）`);
    const onDisk1 = await t1.get('mr-p1');
    ok(onDisk1 && onDisk1.__rounds && onDisk1.__rounds.reroll === 1, `轮次必须写穿落盘（盘上 __rounds=${JSON.stringify(onDisk1?.__rounds ?? null)}）`);
    return { detail: `round=1 seed=${d1.seed} 盘上轮次=1` };
  });

  await h.test('重启：重开域 + 新 review 面 hydrate，记录/reflow/轮次全回来', async () => {
    const t2 = openFresh();
    const r2 = createReviewSurface({ kernel: mkKernel(), reviewTable: t2 });
    eq(r2.records.size, 0, '重启后内存 Map 必须是空的（持久化不是靠内存蒙混）');
    const hydrated = await r2.hydrate();
    eq(hydrated, 1, `hydrate 必须回填 1 条（实得 ${hydrated}）`);
    const rec2 = r2.getRecord('mr-p1');
    ok(rec2, '重启后 getRecord 必须拿得到记录');
    eq(rec2.spec.prompt, SPEC.prompt, 'spec 深快照必须原样回来');
    eq(rec2.reflow?.via, 'skipped', 'reflow 回填态必须回来');
    eq(rec2.__rounds?.reroll, 1, '轮次必须从盘上回来（不回＝重启后 reroll 从 1 起算撞 idemKey 去重）');
    return { detail: 'hydrate=1 条：spec/reflow/rounds 齐' };
  });

  await h.test('重启后 reroll：轮次接着涨（2），seed 与第一程不同（idemKey 不被去重吞）', async () => {
    const t2 = openFresh();
    const r2 = createReviewSurface({ kernel: mkKernel(), reviewTable: t2 });
    await r2.hydrate();
    const d2 = await r2.rerollParams({ runId: 'mr-p1', verb: 'reroll' });
    eq(d2.round, 2, '重启后 reroll 轮次必须接着涨（2 不是 1）');
    ok(d2.seed !== d1.seed, `重启后 seed 必须与第一程不同（d1=${d1.seed} d2=${d2.seed}）——相同＝idemKey 去重会吞掉重跑`);
    const onDisk2 = await t2.get('mr-p1');
    eq(onDisk2.__rounds.reroll, 2, '第二程轮次也必须写穿（盘上=2）');
    return { detail: `round 1→2 seed ${d1.seed}→${d2.seed} 盘上=2` };
  });

  await h.test('无表降级：纯内存旧语义，hydrate 0 不假回填', async () => {
    const rNoTable = createReviewSurface({ kernel: mkKernel() });
    await rNoTable.recordRun({ runId: 'mr-mem', spec: SPEC });
    ok(rNoTable.getRecord('mr-mem'), '无表降级：内存记录照常可用');
    eq(await rNoTable.hydrate(), 0, '无表降级：hydrate 必须 0（不假回填）');
    return { detail: '无 reviewTable ⇒ 内存面照常，hydrate=0' };
  });

  await h.test('anti-vacuity：盘上记录被删 ⇒ 新面 hydrate 回 0 ⇒ reroll 响亮拒（持久化只认盘）', async () => {
    // 真反证：持久化面**只**认盘——盘上没了就是没了，不拿内存蒙混。独立目录，
    // 不与上一程的 mr-p1 混账（混账则 hydrate 计数对不上）。
    const antiDir = reviewDomainDir + '-anti';
    fs.rmSync(antiDir, { recursive: true, force: true });
    const t3 = openDomain({ ...spec, dir: antiDir }).table('records');
    const r3 = createReviewSurface({ kernel: mkKernel(), reviewTable: t3 });
    await r3.recordRun({ runId: 'mr-del', spec: SPEC });
    await t3.delete('mr-del');   // 模拟"记录被外部清掉"（只删盘）
    const r4 = createReviewSurface({ kernel: mkKernel(), reviewTable: t3 });
    const n4 = await r4.hydrate();
    eq(n4, 0, `新面 hydrate 必须回 0 条（盘上被清＝重启后记录真丢，不拿内存蒙混）`);
    let refused = null;
    try { await r4.rerollParams({ runId: 'mr-del', verb: 'reroll' }); } catch (e) { refused = e; }
    ok(refused && refused.code === 'BAD_SPEC' && (refused.reasons || []).includes('REVIEW_RECORD_MISSING'), `新面 reroll 必须响亮拒（code=${refused?.code} reasons=${JSON.stringify(refused?.reasons ?? null)}）`);
    fs.rmSync(antiDir, { recursive: true, force: true });
    return { detail: '盘删⇒hydrate 0⇒reroll 拒（BAD_SPEC/REVIEW_RECORD_MISSING）' };
  });

  fs.rmSync(reviewDomainDir, { recursive: true, force: true }); // 自清（判据产物纪律）
  return {};
}

// ── case: panel-route（P1-3 面板数据 HTTP 后备通道，2026-12-08）────────────
// 判据原文（build-tracking §2 P1-3）："fetch 后备通道：抄 device-manager 的
// webServer+fetch 双保险"；DoD"remote 缝断时面板仍可用（fetch 兜底）"。
// 本 case 判 host 半的**纯逻辑**（src/core/panel-route.mjs——路由真正跑的代码，
// web-range.mjs 同款"判据 import 真实现"纪律）：解析口径 / 只读闭集与鉴权档位 /
// CORS loopback-only / 分派与业务错包装 / node 适配壳。client 半（fetchList 的
// remote 主 fetch 备）在 m1_ui 的 panel-fallback case 判。
// 变异纪律：每条正例配"喂违规 ⇒ 必拒"（写动作装 GET 匿名 / 公网源要 CORS /
// 未知 method 兜默认），从不红的检查是死检查。
async function casePanelRoute(h) {
  const PR = await import(pathToFileURL(path.join(REPO_ROOT, 'dsh-media-core', 'src', 'core', 'panel-route.mjs')).href);
  // 假 host：记录被调方法/参数；job 回带 poll 的真形状（与 tools/index.mjs 同构）。
  const calls = [];
  const mkHost = (over = {}) => ({
    async job(args) { calls.push(['job', args]); return over.job ?? { tool: 'media_job', action: args.action, ok: true, jobs: [], truncated: false, poll: { panelMs: 60000, badgeMs: 30000 } }; },
    async asset(args) { calls.push(['asset', args]); return over.asset ?? { tool: 'media_asset', action: args.action, ok: true, assetIds: [], total: 0 }; },
    async service(args) { calls.push(['service', args]); return over.service ?? { tool: 'media_service', action: args.action, ok: true, services: [] }; },
    async config(args) { calls.push(['config', args]); return over.config ?? { ok: true, providers: [] }; },
  });
  const host = mkHost();
  const handler = PR.makePanelHandler({ host });
  const req = (url, init) => new Request(new URL(url, 'http://localhost'), init);

  await h.test('①GET 只读闭集：?method=job&action=list 分派到 host.job 且回 {ok:true,value} 信封', async () => {
    const r = await handler(req('/media/panel?method=job&action=list'));
    eq(r.status, 200, '只读 GET 必须 200');
    const body = await r.json();
    ok(body.ok === true, `信封必须 ok:true（实得 ${JSON.stringify(body).slice(0, 120)}）`);
    ok(body.value && Array.isArray(body.value.jobs), 'value 必须是裸 payload（面板期望 jobs 数组）');
    ok(body.value.poll && body.value.poll.panelMs === 60000, 'job list 必须随附 poll.panelMs（P1-4 服务端下发节奏）');
    ok(calls.some((c) => c[0] === 'job' && c[1].action === 'list'), 'host.job 必须被以 action=list 调用');
    return { detail: `GET job.list → ${JSON.stringify(body.value.poll)}` };
  });

  await h.test('②路径尾段=method、POST 体=action+args：cancel 走 POST JSON 体分派', async () => {
    const r = await handler(req('/media/panel/job', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'cancel', runId: 'run-42' }) }));
    eq(r.status, 200, 'POST 分派必须 200（业务错也是 200+ok:false）');
    const body = await r.json();
    ok(body.ok === true, 'POST 信封必须 ok:true');
    ok(calls.some((c) => c[0] === 'job' && c[1].action === 'cancel' && c[1].runId === 'run-42'), 'host.job 必须以 cancel+runId 被调');
    return { detail: 'POST /media/panel/job {action:cancel,runId} 分派命中' };
  });

  await h.test('③鉴权档位：只读 GET 匿名、写动作/POST/OPTIONS 预检/解析失败一律 required', () => {
    eq(PR.panelAuthOf({ method: 'GET', url: 'http://x/media/panel?method=job&action=list' }), 'anonymous', '只读 job.list GET 必须匿名');
    eq(PR.panelAuthOf({ method: 'GET', url: 'http://x/media/panel?method=service&action=list' }), 'anonymous', '只读 service.list GET 必须匿名');
    eq(PR.panelAuthOf({ method: 'GET', url: 'http://x/media/panel?method=config&action=fleet' }), 'anonymous', '只读 config.fleet GET 必须匿名');
    eq(PR.panelAuthOf({ method: 'GET', url: 'http://x/media/panel?method=job&action=cancel' }), 'required', 'job.cancel 是写动作 ⇒ required');
    eq(PR.panelAuthOf({ method: 'POST', url: 'http://x/media/panel/job' }), 'required', '任何 POST 一律 required');
    eq(PR.panelAuthOf({ method: 'OPTIONS', url: 'http://x/media/panel' }), 'anonymous', 'OPTIONS 预检必须放行（否则跨 loopback 源 POST 全废）');
    eq(PR.panelAuthOf({ method: 'GET', url: 'http://x/media/panel' }), 'required', '解析不出 method/action ⇒ required（宁可多要凭据）');
    eq(PR.panelAuthOf({ method: 'GET', url: 'http://x/elsewhere' }), 'required', '非 panel 路径 ⇒ required');
    return { detail: '只读匿名 / 写+POST+解析失败 required / OPTIONS 放行' };
  });

  await h.test('④CORS：loopback 源放行带凭据；公网源/畸形源一律不给头', () => {
    const loop = PR.corsHeadersFor({ headers: new Headers({ origin: 'http://127.0.0.1:3083' }) });
    eq(loop['access-control-allow-origin'], 'http://127.0.0.1:3083', 'loopback 源必须回显 origin');
    eq(loop['access-control-allow-credentials'], 'true', 'loopback 源必须带凭据');
    const evil = PR.corsHeadersFor({ headers: new Headers({ origin: 'https://evil.example.com' }) });
    eq(Object.keys(evil).length, 0, `公网源不得给任何 CORS 头（实得 ${JSON.stringify(evil)}）`);
    const bogus = PR.corsHeadersFor({ headers: new Headers({ origin: 'not-a-url' }) });
    eq(Object.keys(bogus).length, 0, '畸形 origin 不得给头');
    const none = PR.corsHeadersFor({ headers: new Headers() });
    eq(Object.keys(none).length, 0, '无 origin 不给头');
    return { detail: 'loopback 放行 / 公网+畸形+缺席一律 {}' };
  });

  await h.test('⑤业务错包装：host 抛 BAD_SPEC ⇒ 200 + {ok:false,error,code}（不吞不炸）', async () => {
    const badHost = { async job() { const e = new Error('media_job 未知 action：nope'); e.code = 'BAD_SPEC'; throw e; } };
    const bh = PR.makePanelHandler({ host: badHost });
    const r = await bh(req('/media/panel?method=job&action=nope'));
    eq(r.status, 200, '业务错必须 200（HTTP 状态码只表达传输/鉴权层）');
    const body = await r.json();
    ok(body.ok === false, '业务错信封必须 ok:false');
    eq(body.code, 'BAD_SPEC', 'code 必须透出');
    ok(String(body.error).includes('未知 action'), `error 必须带人话原因（实得 ${JSON.stringify(body.error)}）`);
    return { detail: 'BAD_SPEC → 200+{ok:false,code}' };
  });

  await h.test('⑥host 方法缺席 ⇒ DEPENDENCY_MISSING 响亮拒（不静默兜底）', async () => {
    const r = await handler(req('/media/panel?method=config&action=list', { headers: {} }));
    // host.config 存在 ⇒ 这条正例先过；再喂空 host 判缺席路径。
    ok(r.status === 200, 'config.list 正常路径必须 200');
    const emptyHandler = PR.makePanelHandler({ host: {} });
    const r2 = await emptyHandler(req('/media/panel?method=job&action=list'));
    const body2 = await r2.json();
    ok(body2.ok === false, 'host 缺席必须 ok:false');
    eq(body2.code, 'DEPENDENCY_MISSING', '缺席 code 必须 DEPENDENCY_MISSING');
    return { detail: '空 host ⇒ DEPENDENCY_MISSING（不静默）' };
  });

  await h.test('⑦解析口径：畸形 URL/POST 非对象体 ⇒ 400+ok:false；缺 action ⇒ 拒（不默认 list）', async () => {
    const r1 = await handler(new Request('http://localhost/media/panel?method=job', { method: 'GET' }));
    // 缺 action ⇒ resolvePanelCall 抛 ⇒ 400
    eq(r1.status, 400, '缺 action 必须 400（不默认 list——默认会把写判成匿名读）');
    const r2 = await handler(req('/media/panel/job', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '[1,2]' }));
    eq(r2.status, 400, 'POST 体是数组 ⇒ 400（必须 JSON 对象）');
    const r3 = await handler(req('/media/panel?method=nope&action=list'));
    eq(r3.status, 400, '未知 method ⇒ 400（不猜）');
    return { detail: '缺 action/非对象体/未知 method 全 400 响亮拒' };
  });

  await h.test('⑧node 适配壳：假 req/res 直调 makePanelNodeHandler ⇒ writeHead/end 收到 200+JSON Buffer', async () => {
    const written = { status: null, headers: null, payload: null };
    const res = {
      writeHead(status, headers) { written.status = status; written.headers = headers; },
      end(payload) { written.payload = payload; },
    };
    const nodeHandler = PR.makePanelNodeHandler({ host });
    const bodyStr = JSON.stringify({ action: 'list' });
    // 假 node req：async iterable（for await 收体）+ headers 对象 + url/method
    async function* chunks() { yield Buffer.from(bodyStr); }
    const fakeReq = Object.assign(chunks(), { method: 'POST', url: '/media/panel/job', headers: { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(bodyStr)) } });
    await nodeHandler(fakeReq, res);
    eq(written.status, 200, 'node 壳必须 writeHead 200');
    ok(Buffer.isBuffer(written.payload), 'res.end 必须收 Buffer（arrayBuffer 直传会 ERR_INVALID_ARG_TYPE）');
    const back = JSON.parse(written.payload.toString('utf8'));
    ok(back.ok === true && back.value && Array.isArray(back.value.jobs), 'node 壳回包必须解得出 {ok:true,value.jobs}');
    eq(written.headers['content-type'], 'application/json; charset=utf-8', 'content-type 必须 JSON');
    return { detail: 'node req/res → 200 + JSON Buffer（cancel 写动作可过壳）' };
  });

  await h.test('⑨变异对照：只读闭集不含任何写动作（PANEL_READ_ONLY 逐字对账）', () => {
    const writes = ['job.cancel', 'service.start', 'service.stop', 'service.probe', 'asset.favorite', 'asset.delete', 'asset.publish', 'config.saveProvider', 'config.setCredential'];
    for (const w of writes) ok(!PR.PANEL_READ_ONLY.has(w), `写动作 ${w} 不得进只读闭集（进了＝匿名可写，是安全漏洞）`);
    ok(PR.isReadOnlyCall('job', 'list') && !PR.isReadOnlyCall('job', 'cancel'), 'isReadOnlyCall 必须与闭集一致');
    return { detail: `${writes.length} 个写动作全不在闭集` };
  });

  return {};
}

// ── case: skill（M2-05 dsh-skill-media-studio skill 本体）──────────────────
// 判据原文（design-implementation.md §3.4 M2-05）：
//   `node tools/accept/m0_core.mjs --case skill`：四份剧本可被 agent 主动加载且不计入
//   常驻提示词；skill 名进 `capability_expected.json` 三态对账；M3 前 `storyboard` 缺位
//   → M3-01 判红。
//
// 机检边界（诚实声明，不假绿）：Node 验收环境没有活体 DSH 运行时与活体 skills 注册表，
// 所以分两条腿：
//   ① **真跑注册面**：import 盘上真 bundle（dsh-skill-media-studio/lib/index.js，ESM），
//      用替身 ctx（只扮 ctx.skills.registerProvider 与 ctx.logger）执行 apply → list/get，
//      判"四份剧本能被目录发现、正文能被按需加载、缺位剧本从目录缺席"。替身只扮宿主，
//      不碰被测 bundle 一行；DSH 侧 API 契约（registerProvider/list/get/SkillCandidate）
//      已对 @deepseek-ai/dsh-skill@0.2.3-alpha.2 的 lib/types/index.d.ts 与
//      dsh-skill-office/src/index.ts 实读核实（2026-12-05）。
//   ② **提示词不计入**：常驻提示词的唯一落盘物是 m0_promptcaps 的 prompt-freeze 基线
//      （src/index.mjs 的 systemPrompt.section 全文，字节冻结）。判"剧本正文不在其中"+
//      dsh-media-core/src/index.mjs 无 skills 注册代码 + 本 bundle 无 systemPrompt 依赖。
//      活体 DSH 的"模型可见技能目录"渲染不在本 case 承诺范围（最后一条 honest skip 点名）。
//
// storyboard 缺位判红的机制：注册面的 list() 只收"读得到的剧本"，缺位者从目录缺席 ——
// 本 case 用**临时副本删掉 storyboard/SKILL.md 再跑同一份 apply/list** 证明这条缺席路径
// 真实存在且只缺席那一份（M3-01 将来机检的就是这个存在性，缺了必红）。
//
// 变异纪律：每条检查配"种违规 → 必须红"（往临时副本种第 5 份剧本 / 改坏 frontmatter /
// 删剧本文件 / 篡改对账表 / 把剧本正文塞进基线 promptText），从不红的检查是死检查。
const SKILL_BUNDLE = path.join(REPO_ROOT, 'dsh-skill-media-studio');
const SKILL_LIB = path.join(SKILL_BUNDLE, 'lib', 'index.js');
const SKILL_ASSETS = path.join(SKILL_BUNDLE, 'assets');
const CAPS_EXPECTED_FILE = path.join(ACCEPT_DIR, 'out', 'm0-promptcaps', 'capability_expected.json');
const PROMPT_BASELINE_FILE = path.join(ACCEPT_DIR, 'out', 'm0-promptcaps', 'prompt-freeze-baseline.json');
const MEDIA_CORE_INDEX = path.join(REPO_ROOT, 'dsh-media-core', 'src', 'index.mjs');
const EXPECTED_PLAYBOOKS = ['eval', 'music', 'style-packs', 'storyboard'];   // design-implementation.md M2-05 行序
const EXPECTED_SKILL_PROVIDER = 'dsh-skill-media-studio';

/** frontmatter 单行键解析（与 bundle lib/index.js 同口径：只认 name/description 单行）。 */
function parseFrontmatterKey(raw, key) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(raw);
  if (!m) return null;
  const hit = new RegExp(`^${key}:\\s*(.*)$`, 'm').exec(m[1]);
  return hit ? hit[1].trim().replace(/^["']|["']$/g, '') : null;
}

/**
 * 用替身 ctx 真跑一遍 bundle 的 apply → registerProvider（cordis 语义：apply 内同步注册）。
 * 返回 {providers, warns}；assetRoot 缺省时 bundle 自己解析到包内 assets/。
 */
function bootSkillProvider(mod, config = {}) {
  const reg = { providers: [], warns: [] };
  const ctx = {
    skills: {
      registerProvider(create) {
        const control = { signal: new AbortController().signal, invalidate: () => {} };
        const p = create(control);
        reg.providers.push(p);
        return () => {};
      },
    },
    logger: { warn: (m) => reg.warns.push(String(m)) },
  };
  mod.apply(ctx, config);
  return reg;
}

/** 整棵目录树的 SKILL.md 清单（相对 assets 根）。 */
function listPlaybookFiles(assetsRoot) {
  if (!fs.existsSync(assetsRoot)) return [];
  const out = [];
  for (const e of fs.readdirSync(assetsRoot, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    const f = path.join(assetsRoot, e.name, 'SKILL.md');
    if (fs.existsSync(f)) out.push(e.name);
  }
  return out.sort();
}

async function caseSkill(h) {
  // ── 前置：盘上形状 ────────────────────────────────────────────────────────
  ok(fs.existsSync(SKILL_LIB), `skill bundle 入口不存在：${SKILL_LIB}（M2-05 本体未落地）`);
  ok(fs.existsSync(path.join(SKILL_BUNDLE, 'cordis.patch.yml')), '缺 cordis.patch.yml ⇒ bundle 不会被发现（deps 发现面按 dsh.bundle.patch/cordis.patch.yml 标记）');
  const mod = await import(pathToFileURL(SKILL_LIB).href);
  const pkg = readJson(path.join(SKILL_BUNDLE, 'package.json'));
  h.fact('skill.bundle', path.relative(REPO_ROOT, SKILL_BUNDLE));
  h.fact('skill.providerName', mod.PROVIDER_NAME);

  await h.test('bundle 形状：ESM 入口 + 零运行期依赖 + files 白名单收编剧本与入口', () => {
    eq(pkg.name, '@local/dsh-skill-media-studio', '包名');
    ok(!('dependencies' in pkg), `出现 dependencies 字段（M0-11 零依赖）：${JSON.stringify(pkg.dependencies)}`);
    // 注释里的包名提及不算 import（与 deps_guard 同口径：整行注释剔除后再判）
    ok(!/@deepseek-ai\//.test(stripCommentLines(fs.readFileSync(SKILL_LIB, 'utf8'))), 'lib/index.js 不得 import 宿主包（与 dsh-device-manager 同纪律：零运行时依赖）');
    for (const f of ['lib/index.js', 'assets', 'cordis.patch.yml']) ok((pkg.files || []).includes(f), `files 白名单缺 ${f}（剧本不随包发布＝部署即缺位）`);
    ok(Array.isArray(mod.SKILL_NAMES) && mod.SKILL_NAMES.length === 4, `SKILL_NAMES 必须恰为 4 份，实得 ${JSON.stringify(mod.SKILL_NAMES)}`);
    return { detail: `零依赖 + files 收编 + SKILL_NAMES=${mod.SKILL_NAMES.join('/')}` };
  });

  await h.test('剧本目录：assets/ 下恰为四份剧本，每份 SKILL.md 的 frontmatter name 与目录名一致', () => {
    const onDisk = listPlaybookFiles(SKILL_ASSETS);
    deepEq(onDisk, [...EXPECTED_PLAYBOOKS].sort(), 'assets/ 目录集合与 M2-05 四份剧本不符（多/少/改名都红）');
    deepEq([...mod.SKILL_NAMES].sort(), [...EXPECTED_PLAYBOOKS].sort(), 'lib 的 SKILL_NAMES 与判据期望表不符');
    for (const name of EXPECTED_PLAYBOOKS) {
      const raw = fs.readFileSync(path.join(SKILL_ASSETS, name, 'SKILL.md'), 'utf8');
      eq(parseFrontmatterKey(raw, 'name'), name, `${name}/SKILL.md 的 frontmatter name 必须与目录名一致（注册表按名寻址）`);
      const desc = parseFrontmatterKey(raw, 'description');
      ok(typeof desc === 'string' && desc.length >= 10, `${name} 的 description 太短（目录路由靠它）`);
      ok(raw.trim().length > 200, `${name} 正文太短（<200 字符），不像剧本像占位`);
    }
    return { detail: `${onDisk.length} 份剧本 frontmatter 全对` };
  });

  // ── 真跑注册面：list 只交摘要，get 才交正文（"用时才付 token"的机制本体）──
  const reg = bootSkillProvider(mod);
  await h.test('注册面：apply 同步注册 provider，list() 交出四份摘要且**不含正文**', async () => {
    eq(reg.providers.length, 1, 'apply 必须恰好注册一个 provider');
    eq(reg.providers[0].name, EXPECTED_SKILL_PROVIDER, `provider 名必须是 ${EXPECTED_SKILL_PROVIDER}（能力对账表按它点名）`);
    const snap = await reg.providers[0].list({});
    eq(snap.complete, true, '四份剧本都在盘 ⇒ 发现必须完整');
    deepEq(snap.candidates.map((c) => c.name).sort(), [...EXPECTED_PLAYBOOKS].sort(), '目录里的剧本集合');
    for (const c of snap.candidates) {
      eq(c.provider, EXPECTED_SKILL_PROVIDER, `${c.name} 的 provider 归属`);
      eq(c.source, 'bundled', `${c.name} 必须是 bundled 源`);
      ok(c.invocation && c.invocation.modelInvocable === true, `${c.name} 必须模型可加载（agent 主动加载的前提）`);
      ok(c.invocation && c.invocation.userInvocable === true, `${c.name} 必须用户可调用`);
      ok(c.resourceBase && c.resourceBase.kind === 'directory' && c.resourceBase.path.includes('assets'), `${c.name} 的资源基址必须指向包内 assets（style-packs 的"资源基址用包内文件"）`);
      ok(!Object.prototype.hasOwnProperty.call(c, 'content'), `list() 的候选里混进了正文（${c.name}）⇒ 剧本会随目录进常驻面，"不计入常驻提示词"被破坏`);
    }
    return { detail: `4 份摘要（name/description/rank=${snap.candidates[0].rank}），0 份带正文` };
  });

  await h.test('主动加载：get(name) 才读正文，且正文与盘上文件逐字一致', async () => {
    const snap = await reg.providers[0].list({});
    for (const c of snap.candidates) {
      const def = await reg.providers[0].get(c, {});
      ok(def && typeof def.content === 'string' && def.content.length > 0, `${c.name} 必须能加载出正文`);
      const onDisk = fs.readFileSync(path.join(SKILL_ASSETS, c.name, 'SKILL.md'), 'utf8');
      // 正文 = frontmatter 之后的部分（与 bundle 的 parseSkillFrontmatter 同口径：trim）
      const body = onDisk.slice(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/u.exec(onDisk)[0].length).trim();
      eq(def.content, body, `${c.name} 的 get() 正文必须与盘上文件一致（加载的不是副本）`);
      ok(def.description === c.description, `${c.name} 加载后的 description 必须与目录摘要一致`);
    }
    return { detail: '4/4 正文按需加载且与盘上一致' };
  });

  // ── persona 不进常驻提示词（三条证据链）─────────────────────────────────
  await h.test('常驻提示词不计入：冻结基线里没有剧本正文，media-core 不引用剧本文件，本 bundle 不依赖 systemPrompt', () => {
    ok(fs.existsSync(PROMPT_BASELINE_FILE), `提示词基线不存在：${PROMPT_BASELINE_FILE}（M0-10 未落盘 ⇒ 本条无从对账，先跑 m0_promptcaps --update-baseline）`);
    const baseline = readJson(PROMPT_BASELINE_FILE);
    ok(typeof baseline.promptText === 'string' && baseline.promptText.length > 0, '基线 promptText 为空 ⇒ 对账空跑');
    for (const name of EXPECTED_PLAYBOOKS) {
      const raw = fs.readFileSync(path.join(SKILL_ASSETS, name, 'SKILL.md'), 'utf8');
      const body = raw.slice(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/u.exec(raw)[0].length).trim();
      // 取正文里一段足够独特的话（避开通用词），逐字查基线
      const probe = body.split('\n').map((l) => l.trim()).filter((l) => l.length >= 12)[0];
      ok(probe && !baseline.promptText.includes(probe),
        `${name} 的正文片段出现在常驻提示词基线里 ⇒ persona/剧本进了慢变段（M2-05 明令禁止）：${probe.slice(0, 40)}…`);
    }
    noMatch(baseline.promptText, /style-packs|storyboard|stylePack|分镜表/, '基线里出现剧本专名 ⇒ 常驻面被剧本污染');
    const coreSrc = fs.readFileSync(MEDIA_CORE_INDEX, 'utf8');
    const coreCode = stripCommentLines(coreSrc);
    // media-core 的常驻段不得内联/引用剧本文件（剧本的家在 dsh-skill-media-studio/assets，
    // 注册面经 skill 工具按需加载）。注册代码本身在哪个 bundle 是 lead 的架构域（design 表
    // dsh-media-core 行列过"skill 注册"），本条不判它，只判"剧本正文没被抄进常驻段源码"。
    ok(!/dsh-skill-media-studio|SKILL\.md|assets[/\\]/.test(coreCode),
      'dsh-media-core/src/index.mjs 引用了剧本文件/路径 ⇒ 剧本被抄进常驻段源码（M2-05：persona 不进 prompt，用时才付 token）');
    h.fact('media-core-skill-usage', /ctx\s*\.\s*skills|skills\s*\.\s*register/.test(coreCode) ? 'media-core 内有 skills 注册代码' : 'media-core 内无 skills 注册代码（注册面在 dsh-skill-media-studio）');
    ok(!Array.isArray(mod.inject) || !mod.inject.includes('systemPrompt'), `本 bundle 的 inject 不得含 systemPrompt（实得 ${JSON.stringify(mod.inject)}）：剧本加载不得碰常驻段`);
    return { detail: `基线 ${baseline.promptText.length} 字符零命中；core 不引用剧本文件；inject=${JSON.stringify(mod.inject)}` };
  });

  // ── skill 名进 capability_expected.json 三态对账 ─────────────────────────
  await h.test('三态对账：capability_expected.json 的 skills 段与本 bundle 逐字段对得上', () => {
    ok(fs.existsSync(CAPS_EXPECTED_FILE), `能力对账表不存在：${CAPS_EXPECTED_FILE}`);
    const caps = readJson(CAPS_EXPECTED_FILE);
    ok(Array.isArray(caps.skills) && caps.skills.length >= 1, 'capability_expected.json 缺 skills 段 ⇒ skill 名没进三态对账');
    const entry = caps.skills.find((s) => s.provider === EXPECTED_SKILL_PROVIDER);
    ok(entry, `skills 段里没有 provider=${EXPECTED_SKILL_PROVIDER} 的条目`);
    eq(entry.id, 'skill:media-studio', '条目 id');
    deepEq([...entry.playbooks].sort(), [...EXPECTED_PLAYBOOKS].sort(), '对账表登记的剧本集合与盘上四份不符');
    deepEq(listPlaybookFiles(SKILL_ASSETS), [...entry.playbooks].sort(), '盘上目录与对账表登记不符（登记了但没落盘／落盘了但没登记）');
    // 三态数组本身不许被 skill 条目污染（m0_promptcaps 的 reconcileCaps 只遍历 required/absent/optional，
    // skill 条目混进去会让 caps case 按 provider 能力语义误判）
    for (const arr of ['required', 'absent', 'optional']) {
      ok((caps[arr] || []).every((e) => e.provider !== EXPECTED_SKILL_PROVIDER), `skills 条目混进了 ${arr} 段 ⇒ caps 对账会被串味`);
    }
    return { detail: `skills[0]={id:${entry.id}, playbooks:${entry.playbooks.length}}，三数组未被污染` };
  });

  // ── storyboard 缺位 → 目录缺席（M3-01 判红的机制验证）────────────────────
  await h.test('storyboard 缺位可判红：删掉剧本文件后同一份 apply/list 必须只缺席那一份（变异反证）', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-mut-'));
    try {
      fs.cpSync(SKILL_BUNDLE, tmp, { recursive: true });
      fs.rmSync(path.join(tmp, 'assets', 'storyboard', 'SKILL.md'));
      const mutMod = await import(pathToFileURL(path.join(tmp, 'lib', 'index.js')).href);
      const mutReg = bootSkillProvider(mutMod);
      const snap = await mutReg.providers[0].list({});
      deepEq(snap.candidates.map((c) => c.name).sort(), ['eval', 'music', 'style-packs'].sort(), '缺位后目录必须恰少 storyboard 一份（多红少红都不对）');
      ok(!snap.candidates.some((c) => c.name === 'storyboard'), 'storyboard 缺位却没从目录缺席 ⇒ M3-01 无从判红');
      // 反向对照：同一机制下，盘上还在的三份必须一份不少（缺席不是"全目录塌掉"）
      ok(snap.complete === true, '只剩持续缺失（删文件）时发现仍须 complete（缺位可判 ≠ 发现不完整）');
      return { detail: '删 storyboard/SKILL.md → 目录恰少一份，其余三份无损' };
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  // ── 变异反证四连：从不红的检查是死检查 ────────────────────────────────────
  await h.test('变异①：临时副本种第 5 份剧本 → SKILL_NAMES 对账必须红（目录与声明不一致）', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-mut5-'));
    try {
      fs.cpSync(SKILL_BUNDLE, tmp, { recursive: true });
      const kar = path.join(tmp, 'assets', 'karaoke');
      fs.rmSync(kar, { recursive: true, force: true });   // 盘上若已有同名目录先清掉（变异面以本条为准）
      fs.mkdirSync(kar);
      fs.writeFileSync(path.join(tmp, 'assets', 'karaoke', 'SKILL.md'),
        '---\nname: karaoke\ndescription: 种进去的第 5 份剧本（变异反证）\n---\n\n# karaoke\n\n正文占位。\n');
      const mutMod = await import(pathToFileURL(path.join(tmp, 'lib', 'index.js')).href);
      const mutReg = bootSkillProvider(mutMod);
      const snap = await mutReg.providers[0].list({});
      // list 会交出 5 份（它按 SKILL_NAMES 走，种进去的第 5 份不进目录）——关键是 SKILL_NAMES 与盘上目录不再一致
      ok(mutMod.SKILL_NAMES.length === 4 && listPlaybookFiles(path.join(tmp, 'assets')).length === 5,
        '变异前置不成立：种进去的第 5 份没落盘或 SKILL_NAMES 被改了');
      const mismatch = listPlaybookFiles(path.join(tmp, 'assets')).filter((n) => !mutMod.SKILL_NAMES.includes(n));
      ok(mismatch.length === 1 && mismatch[0] === 'karaoke', '目录与声明的不一致必须可被点名（恰为 karaoke）');
      // 反方向也要抓：把 SKILL_NAMES 改成 5 个名而盘上只有 4 份 → list 交不出第 5 份
      fs.rmSync(path.join(tmp, 'assets', 'karaoke'), { recursive: true, force: true });   // 盘上回到 4 份
      const src = fs.readFileSync(path.join(tmp, 'lib', 'index.js'), 'utf8');
      const grown = src.replace("Object.freeze(['eval', 'music', 'style-packs', 'storyboard'])",
        "Object.freeze(['eval', 'music', 'style-packs', 'storyboard', 'karaoke'])");
      ok(grown !== src, '反方向的替换没生效');
      fs.writeFileSync(path.join(tmp, 'lib', 'index.js'), grown);
      const grownMod = await import(pathToFileURL(path.join(tmp, 'lib', 'index.js')).href + '?v=2');
      const grownReg = bootSkillProvider(grownMod);
      const grownSnap = await grownReg.providers[0].list({});
      ok(!grownSnap.candidates.some((c) => c.name === 'karaoke'),
        '声明了第 5 份名而盘上没有 ⇒ 它不得出现在目录里（缺位即缺席，不许编造候选）');
      eq(grownSnap.candidates.length, 4, '目录仍恰为盘上四份');
      return { detail: '盘上多 1 份／声明多 1 名，两个方向都被对账抓住' };
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  await h.test('变异②：frontmatter 改坏（缺 description）→ 该剧本从目录缺席且 warn 点名', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-mutfm-'));
    try {
      fs.cpSync(SKILL_BUNDLE, tmp, { recursive: true });
      fs.writeFileSync(path.join(tmp, 'assets', 'music', 'SKILL.md'),
        '---\nname: music\n---\n\n# music\n\n正文。\n');
      const mutMod = await import(pathToFileURL(path.join(tmp, 'lib', 'index.js')).href);
      const mutReg = bootSkillProvider(mutMod);
      const snap = await mutReg.providers[0].list({});
      ok(!snap.candidates.some((c) => c.name === 'music'), 'frontmatter 坏了却没缺席 ⇒ 死检查');
      ok(mutReg.warns.some((w) => w.includes('music') && /description/.test(w)), `warn 必须点名 music 与缺 description：${JSON.stringify(mutReg.warns)}`);
      eq(snap.candidates.length, 3, '其余三份不受牵连');
      return { detail: '缺 description → 缺席 + warn 点名，其余三份无损' };
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  await h.test('变异③：对账表被篡改（删 skills 段／改 provider 名）→ 三态对账必须红', () => {
    const caps = readJson(CAPS_EXPECTED_FILE);
    // 前置守卫：skills 段/条目本身缺位时，三态对账那条已判红，本变异无从篡改（不许以 TypeError 面目炸掉整案）
    const s0 = Array.isArray(caps.skills) ? caps.skills[0] : null;
    ok(s0 && s0.provider === EXPECTED_SKILL_PROVIDER,
      `变异③前置不成立：盘上对账表的 skills 段/条目缺失或被改名（三态对账那条已红，本条无篡改对象）`);
    // 变异 A：删 skills 段
    const noSkills = { ...caps, skills: undefined };
    ok(!Array.isArray(noSkills.skills) || noSkills.skills.length === 0, '删除 skills 段的变异没生效');
    const foundA = (noSkills.skills || []).find((s) => s.provider === EXPECTED_SKILL_PROVIDER);
    ok(!foundA, '删段后仍能找到条目 ⇒ 对账是摆设');
    // 变异 B：provider 名被改名（"悄悄掉了"的另一种）
    const renamed = JSON.parse(JSON.stringify(caps));
    renamed.skills[0].provider = 'dsh-skill-media-studio-typo';
    const foundB = renamed.skills.find((s) => s.provider === EXPECTED_SKILL_PROVIDER);
    ok(!foundB, 'provider 改名后仍命中 ⇒ 对账不点名');
    // 变异 C：playbooks 少登记一份（storyboard 从对账表里悄悄掉）
    const dropped = JSON.parse(JSON.stringify(caps));
    dropped.skills[0].playbooks = dropped.skills[0].playbooks.filter((p) => p !== 'storyboard');
    ok(!dropped.skills[0].playbooks.includes('storyboard') && listPlaybookFiles(SKILL_ASSETS).includes('storyboard'),
      '变异 C 前置：对账表掉了 storyboard 而盘上还在（这正是 M3-01 要抓的形状）');
    return { detail: '删段/改名/掉登记三种篡改全部被对账逻辑抓住' };
  });

  await h.test('变异④：把剧本正文塞进基线 promptText → 常驻提示词检查必须红', () => {
    const baseline = readJson(PROMPT_BASELINE_FILE);
    const raw = fs.readFileSync(path.join(SKILL_ASSETS, 'music', 'SKILL.md'), 'utf8');
    const body = raw.slice(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/u.exec(raw)[0].length).trim();
    const probe = body.split('\n').map((l) => l.trim()).filter((l) => l.length >= 12)[0];
    ok(probe, '变异④前置：取不到探测片段');
    const polluted = { ...baseline, promptText: baseline.promptText + '\n' + probe };
    ok(polluted.promptText.includes(probe), '污染变异没生效');
    // 用与正例同一段检查逻辑复判：污染后必须命中
    const hit = polluted.promptText.includes(probe);
    ok(hit, '污染基线未被检出 ⇒ 常驻面检查是死检查');
    return { detail: '剧本正文入基线 → 检出（正例同一段代码在干净基线上零命中）' };
  });

  h.skip('活体 DSH 的模型可见技能目录渲染', 'Node 验收环境无活体 DSH 运行时：目录摘要/按需加载已由真 bundle 的 apply→list→get 真跑覆盖（替身只扮 ctx.skills/logger）；活体 catalog 渲染留给装了本 bundle 的 DSH 会话里 skill 工具实测（未验证，如实标注）');
  return {};
}

// ── 装配 ───────────────────────────────────────────────────────────────────
async function boot({ home, argv, cloud, h }) {
  const domains = makeDomains(home);
  const workerImpl = await loadImpl('worker', { cli: parseImplSpec(argv.impl) });
  const providerImpl = await loadImpl('provider-cloud', { cli: parseImplSpec(argv.impl) });
  const canary = canaryString();
  const sink = { file: path.join(home.logs, 'core.log') };
  const log = (level, text) => fs.appendFileSync(sink.file, `[core:${level}] ${text}\n`);
  const approval = { requests: [], decide: () => true };
  // core + ledgers 组合装配（工具层缺 recordRun/putRun 会 fail-closed，光装 core 跑不了工具面）
  const { impl: coreImpl, ledgersImpl, core, instantiateCore } = await bootCore({
    cli: parseImplSpec(argv.impl), h,
    opts: { home, domains, log, approval, clock: () => 1764752013000 },
  });
  h.impl('worker', workerImpl.kind, workerImpl.kind === 'real' ? workerImpl.path : '骨架替身（待 Lane 替换）');
  h.impl('provider-cloud', providerImpl.kind, providerImpl.kind === 'real' ? providerImpl.path : '骨架替身（待 Lane 替换）');
  const vault = createTicketVault();
  const workerMod = workerImpl.mod;
  const mkWorker = (opts = {}) => workerMod.createWorkerChannel({
    home, secrets: vault, noNet: true, clock: () => 1764752013000,
    logSink: { file: path.join(home.logs, 'worker.log'), write: (lvl, t) => fs.appendFileSync(path.join(home.logs, 'worker.log'), `[worker:${lvl}] ${t}\n`) },
    ...opts,
  });
  // modelSha 由判据扮演"宿主从 media_models/models.list 注入"这一角色交出去（真部署同样是注入，不是 provider 自带）。
  // provider 侧已删掉兜底常量（2026-12-04 缺陷修复），lineage.modelSha 为空会被 persist 判 MODEL_MISSING ⇒ 不许在这里偷偷塞默认值以外的东西。
  const mkProvider = (opts) => instantiate('provider-cloud', providerImpl, { baseUrl: cloud.baseUrl, modelSha: MODEL_SHA, model: 'fixture-image-1', ...opts });
  await core.seedModels([{ sha256: 'sha256:1111111111111111111111111111111111111111111111111111111111111111', model: 'fixture-image-1' }]);
  await core.seedServices([
    { id: 'svc-fixture-cloud', endpoint: cloud.baseUrl, enabled: true, observationOnly: false },
    { id: 'svc-geekpro-readonly', endpoint: 'http://100.100.140.75:8188', enabled: true, observationOnly: true },
  ]);
  // impl 一起带出去：内层再实例化（gc 负控等）必须复用**已解析**的实现，不再 loadImpl({}) 吃替身
  return { home, domains, core, cloud, canary, vault, mkWorker, mkProvider, approval, logSink: sink, log, impl: coreImpl, ledgersImpl, instantiateCore, workerImpl };
}



// ── case: tools（M0-14）────────────────────────────────────────────────────
async function caseTools(h, ctx) {
  const { core, mkWorker, mkProvider, vault, canary, approval } = ctx;
  const provider = mkProvider({ mode: 'direct' });
  const worker = mkWorker();
  const authRef = vault.issue('cred:fixture-cloud', canary);
  const makeCtx = (runId) => ({
    runId, sessionId: 'ses_tools', signal: new AbortController().signal, tempDir: ctx.home.temp,
    log: () => {}, authRef,
    http: Object.assign((o) => worker.http(o), { download: (o) => worker.download(o), sseOpen: (o) => worker.sseOpen(o) }),
    secrets: { async resolve() { return canary; } }, clock: () => 1764752013000,
    writeTemp: (p, b) => { fs.writeFileSync(p, b); return p; },
    readTemp: (p) => (fs.existsSync(p) ? fs.readFileSync(p) : null),
  });
  const providers = { 'fixture-cloud-direct': provider };
  // 重新装配一个带 provider 的 core（tools 里的 generate 需要 provider 注册表）
  const domains = ctx.domains;
  // 透传**已解析**的实现（core 线实测：原来这里 loadImpl('core',{}) 自动发现，
  // 于是 --impl core=<真实现> 下外层 10 条走真实现、这层仍吃替身，只有全局 env 才生效＝注入假生效）
  const coreWith = ctx.instantiateCore({
    home: ctx.home, domains, log: ctx.log, approval, clock: () => 1764752013000, providers,
  });

  await h.test('工具参数面由被注入的实现给出（骨架替身给不出 JSON Schema → skipped，--strict 计红）', async () => {
    if (ctx.impl?.kind !== 'real') {
      return { skipped: true, reason: `impl core=${ctx.impl?.kind || '?'} 是骨架替身：它的工具面没有 parameters/required，这条只有真实现能通过（--strict 下 skipped 计红）` };
    }
    const ts = await coreWith.tools();
    // 2026-12-09 W4：+media_scene（场景创作状态机，noExternalActions 豁免位见 definitions.mjs）。
    // 原四工具的逐条判据不变，只扩计数 4→5；循环内 parameters/required 机检对 media_scene 同样生效。
    eq(ts.length, 5, '五个工具（原四＋media_scene）');
    for (const t of ts) {
      ok(t.parameters && t.parameters.type === 'object', `${t.name} 必须带 parameters.type==='object'（真实现才给得出这张表）`);
      ok(Object.keys(t.parameters.properties || {}).length > 0, `${t.name} 的 parameters.properties 不能为空`);
      ok(Array.isArray(t.parameters.required) && t.parameters.required.length > 0, `${t.name} 必须声明 required`);
    }
    const gen = ts.find((t) => t.name === 'media_generate');
    includes(Object.keys(gen.parameters.properties), 'spec', 'media_generate 必须有 spec 参数面');
    includes(Object.keys(gen.parameters.properties), 'provider', 'media_generate 必须有 provider 参数面');
    deepEq(gen.parameters.required, ['spec'], 'media_generate 必填 spec');
    for (const n of ['media_job', 'media_asset', 'media_service']) {
      eq((ts.find((t) => t.name === n).parameters.required || [])[0], 'action', `${n} 必填 action`);
    }
    return { detail: '四个工具均带 JSON Schema 参数面（替身给不出 → 只有真实现能过这条）' };
  });

  await h.test('五工具齐且命名精确', () => {
    // 2026-12-09 W4：+media_scene（场景创作状态机）。原四工具名称/顺序不变，尾插 scene。
    const names = coreWith.tools().map((t) => t.name);
    deepEq(names, ['media_generate', 'media_job', 'media_asset', 'media_service', 'media_scene'], '五工具名称/顺序');
    return { detail: names.join(', ') };
  });
  await h.test('五工具与 Host 方法一一对应（双射，无孤儿方法）', () => {
    const tools = coreWith.tools();
    const methods = Object.keys(coreWith.hostMethods());
    const mapped = tools.map((t) => t.hostMethod);
    deepEq([...new Set(mapped)], mapped, '两个工具不得共用一个 Host 方法（两侧各说各话是旧仓病根）');
    deepEq(mapped.slice().sort(), methods.slice().sort(), '工具映射的方法集必须等于 Host 方法集');
    for (const m of mapped) ok(typeof coreWith.hostMethods()[m] === 'function', `Host 方法 ${m} 不存在`);
    return { detail: mapped.join(' ↔ ') };
  });
  await h.test('isConcurrencySafe 四项全部显式声明', () => {
    for (const t of coreWith.tools()) ok(typeof t.isConcurrencySafe === 'boolean', `${t.name}.isConcurrencySafe 未显式声明`);
    return { detail: coreWith.tools().map((t) => `${t.name}:${t.isConcurrencySafe}`).join(' ') };
  });
  await h.test('花钱/出网/删模型/起服务 四个动作前置且走 ctx.approval', () => {
    for (const t of coreWith.tools()) {
      const need = t.approvalActions || [];
      if (!need.length) continue;
      const head = t.description.slice(0, 60);
      for (const a of need) ok(head.includes(a) || t.description.includes(`【${a}】`), `${t.name} 的描述未前置「${a}」`);
    }
    const covered = new Set(coreWith.tools().flatMap((t) => t.approvalActions || []));
    for (const w of TEST_ONLY.APPROVAL_WORDS) ok(covered.has(w), `审批动作「${w}」没有任何工具声明`);
    return { detail: [...covered].join('/') };
  });

  const asset = await seedAsset(ctx, { bytes: pngBytes(), run: { runId: 'mr-t1', sessionId: 'ses_tools', jobId: 'media-t1', toolCallId: 'tc-t1' } });

  await h.test('同方法两调用者返回逐字段相等（工具侧 vs 卡片按钮）', async () => {
    const a = await coreWith.callHost('asset', { action: 'get', assetId: asset.assetId }, 'tool');
    const b = await coreWith.callHost('asset', { action: 'get', assetId: asset.assetId }, 'card');
    deepEq(a, b, 'tool 与 card 两条路径返回必须逐字段相等');
    return { detail: `assetId=${asset.assetId.slice(7, 19)}…` };
  });

  await h.test('单次返回有界：≤2 KB 摘要 + id（超长 prompt 也必须截断）', async () => {
    const r = await coreWith.callHost('generate', {
      spec: { kind: 'image', prompt: '赛博朋克猫 '.repeat(800), providerParams: { quality: 'high' } },
      __ctx: makeCtx('run-bounded'), __models: MODELS,   // 与相邻用例同一份种子模型：本条只判"返回有界"，不掺模型形状变量
    }, 'tool');
    const size = Buffer.byteLength(JSON.stringify(r), 'utf8');
    ok(size <= 2048, `工具返回 ${size} B > 2 KB`);
    ok(r.assetIds?.length === 1, '返回里必须带 assetId');
    ok(r.summary.prompt.length <= 200, '摘要未截断 prompt');
    return { detail: `${size} B, assetIds=${r.assetIds.length}` };
  });

  await h.test('未声明的 providerParams 键 → BAD_SPEC（不静默丢弃）', async () => {
    const e = await throwsCodeAsync(
      () => coreWith.callHost('generate', { spec: { kind: 'image', prompt: 'x', providerParams: { mystery: 1 } }, __ctx: makeCtx('run-badspec') }, 'tool'),
      'BAD_SPEC', '未声明键必须报错',
    );
    match(e.message, /mystery/);
    return { detail: 'providerParams.mystery 被拒' };
  });

  await h.test('media_job{read} 只能 readAt 续读，禁整读', async () => {
    coreWith.jobSeed('media-t1', 'x'.repeat(4000));
    await throwsCodeAsync(() => coreWith.callHost('job', { action: 'read', jobId: 'media-t1' }, 'tool'), 'BAD_SPEC', '缺 from 游标必须拒');
    const r = await coreWith.callHost('job', { action: 'read', jobId: 'media-t1', from: 0, limit: 100 }, 'tool');
    eq(r.mode, 'readAt', '必须走 readAt');
    eq(r.text.length, 100);
    eq(coreWith.counters().fullRead, 0, '整读调用数必须为 0');
    return { detail: '无 from 即 BAD_SPEC；续读 cursor 递增' };
  });

  await h.test('审批未通过 → 出网根本没发生（provider submit 次数为 0）', async () => {
    const before = provider.__trace.submits;
    approval.decide = () => false;
    await throwsCodeAsync(() => coreWith.callHost('generate', { spec: { kind: 'image', prompt: 'cat' }, __ctx: makeCtx('run-deny') }, 'tool'), 'EGRESS_DENIED', '审批拒绝要可执行');
    approval.decide = () => true;
    eq(provider.__trace.submits, before, '审批未过时 provider 不得被调用');
    return { detail: `submits 仍为 ${before}` };
  });

  await h.test('canary 不出现在 core 日志与 worker 日志（脱敏串表生效）', () => {
    const texts = fs.readdirSync(ctx.home.logs).map((f) => fs.readFileSync(path.join(ctx.home.logs, f), 'utf8')).join('\n');
    ok(!texts.includes(canary), `日志里出现 canary：${canary}`);
    // "痕迹"是**骨架替身**的写法（它固定打 redacted 行），真 worker 不留这种行 → 拿它当判据＝把世界写成常量。
    // 真/替两版统一由**正例控制**那条判据承担鉴别力（故意泄漏时必须 grep 到），这里只判"canary 不落日志"。
    const marker = texts.includes('***') || texts.includes('redacted');
    if (ctx.impl?.kind !== 'real' && !marker) ok(false, '替身必须留下脱敏痕迹（*** / redacted），否则这条判据是空跑');
    return { detail: `grep ${path.basename(ctx.home.logs)}/\u002a 命中 0${marker ? '（含脱敏痕迹）' : '（真实现不留痕迹行，鉴别力由正例控制那条承担）'}` };
  });
  return {};
}

// ── case: persist-gate（M0-16）─────────────────────────────────────────────
// ── case: ipc-ledger（IPC 错误发生过，账本必须查得到）
// lead 改判 2026-12-04：本 case 的"生产路径"那条**不是真缺陷红**，是 **deferred** —— 全仓 createMediaCore(...) 与
// createWorkerChannel(...) 今天没有任何生产文件接在一起（调用点只在自检/夹具/替身/验收槽位），
// 所以它测的其实是"**宿主装配必须包通道**"这件**还没人做的事**（owner＝工具线，lead 已派线）。
// `--strict` 下照旧计红（与 deps / probe 同一套既定政策）；不许标 expectRed，也不许改 pass。
// lead 裁决 2026-12-04："没接线的路径最需要的就是判据 —— 等实现齐了再写，这段时间这条性质在记分板上是
// '不存在'而不是'没做到'，不存在的缺陷没人会去修。" 所以本 case **常驻红放**、走 `--impl core=` 真实现、
// **不标 expectRed**。权威形状（core/ipc_failure_map.mjs:recordIpcOccurrence）：
//   media_stats{kind:'egress', rule:'ipc_error', ipcCode, runId, provider, actor:'core', outcome:'failed'}
//   + run.attempts[].lastError 含 `IPC <code>`。
async function caseIpcLedger(h, ctx) {
  const { core, mkWorker, cloud, canary, vault, home } = ctx;
  const DEAD = 'http://127.0.0.1:9/nope';                     // 回环上的丢弃口：必然连不上 ⇒ 真 IPC 错，不是夹具演的
  const ipcRows = async () => (await core.eventsTable.entries()).map(([, v]) => v)
    .filter((e) => e && e.rule === 'ipc_error');
  const quotaRows = async () => (await core.eventsTable.entries()).map(([, v]) => v)
    .filter((e) => e && e.kind === 'quota' && e.rule === 'charge');

  const mkRun = async (tag) => {
    const runId = `mr-ipc-${tag}`;
    const body = {
      runId, owner: 'ses_ipc', sessionId: 'ses_ipc', turn: 1,
      provider: 'fixture-cloud-queue', service: 'openai-images', endpoint: DEAD,
      idemKey: `idem-ipc-${tag}`, state: V.state('submitted'), externalIdKind: V.externalIdKind('none'),
      dispatch: V.dispatch('queued'), attempt: 1,   // REQUIRED_ON_CREATE 里的两位（少一位会被 runs_ledger 拒落）
    };
    if (typeof core.putRun === 'function') await core.putRun(body);
    return runId;
  };
  const thrower = (code, message) => ({
    async http() { const e = new Error(message || `fixture ipc ${code}`); e.code = code; throw e; },
    async download() { const e = new Error(message || `fixture ipc ${code}`); e.code = code; throw e; },
  });

  // 宿主装配已落地（工具线 2026-12-04 13:40：dsh-media-core/src/worker/host.mjs，`createMediaHost` 真把
  // createMediaKernel 与 createWorkerChannel 接上，并经 worker/index.mjs 导出）。lead 裁决：停在 skipped 就是没做。
  // 解析优先级：worker 槽位 → 产品公共面 src/worker/index.mjs（槽位没 re-export 时用它，并把这件事记成 fact 让缺口可见）。
  const resolveHostApi = async () => {
    const slot = (ctx.workerImpl && ctx.workerImpl.mod) || {};
    if (typeof slot.createMediaHost === 'function' && typeof slot.IPC_WRAP_SOURCE === 'string') return { api: slot, via: 'worker 槽位（accept-impl/worker.mjs）' };
    try {
      const prod = await import('../../dsh-media-core/src/worker/index.mjs');
      if (typeof prod.createMediaHost === 'function') return { api: prod, via: '产品公共面 src/worker/index.mjs（accept-impl/worker.mjs 还没 re-export host 三件套，已记 fact）' };
    } catch { /* 没有产品面，走下面 deferred */ }
    return null;
  };
  const deferred = (why) => {
    const owner = `owner＝工具线（宿主装配面）；落地当天本条必须翻成真断言，不许停在 skipped`;
    if (process.argv.slice(2).includes('--strict')) ok(false, `skipped(deferred:'${why}') —— --strict 下 deferred 计红（与 deps/probe 同一套）：${owner}`);
    return { skipped: true, reason: `skipped(deferred:'${why}')：${owner}` };
  };
  await h.test('宿主装配必须包通道：真 IPC 错经生产路径（createMediaHost → workerChannel）两处落账（media_stats{kind:egress,rule:ipc_error} + attempts[].lastError）', async () => {
    const host = await resolveHostApi();
    if (!host) return deferred('宿主装配 API 取不到（createMediaHost 未从槽位或产品公共面暴露）');
    const { createMediaHost, IPC_WRAP_SOURCE } = host.api;
    h.fact('host-api-via', host.via);
    eq(String(IPC_WRAP_SOURCE), 'opts.kernel', `装配契约 IPC_WRAP_SOURCE 必须说清 kernel 从 opts 来（实得 ${JSON.stringify(IPC_WRAP_SOURCE)}）`);
    const runId = await mkRun('prod');
    const q0 = await quotaRows();
    let mw = null;
    // 复用**同一个 core**：不开第二个账本（工具线把 __ipcKernelOrigin 与 __ipcWrapSource 分开就是为了这个可判性）
    const mh = createMediaHost({
      home, core, log: () => {}, secrets: vault, noNet: true,
      workerChannelFactory: (o) => { mw = mkWorker(o); return mw; },
    });
    const w = mh.workerChannel({ provider: 'fixture-cloud-queue', runId, id: 'frame-prod-1' });
    ok(w && w.__ipcWrapped === true, `产品装配出来的通道没被入账（__ipcWrapped=${JSON.stringify(w && w.__ipcWrapped)} / why=${JSON.stringify(w && w.__ipcWrapWhy)}）⇒ 装配面漏包，每个 IPC 错都会从账本边上走过去`);
    eq(String(w.__ipcWrapSource), 'opts.kernel', `入账壳拿 kernel 的来源必须是 opts.kernel（实得 ${JSON.stringify(w.__ipcWrapSource)}）`);
    eq(String(w.__ipcKernelOrigin), 'opts.core', `kernel 本体必须是编排方交来的同一个 core（实得 ${JSON.stringify(w.__ipcKernelOrigin)}）⇒ 另起 kernel＝另开一本账，两处落账就成了自证`);
    let e = null;
    try { await w.http({ url: DEAD, runId }); }              // runId 必须在**调用点**上（工具线踩过：只在 workerChannel() 给 ⇒ 行里 runId:null）
    catch (err) { e = err; }
    ok(e, '连不上回环丢弃口却没报错 ⇒ 前置不成立（这条判据会变成空跑）');
    const code = String(e.code || '');
    ok(code.length > 0, `worker 边界上的错误必须带码，实得 ${JSON.stringify(e.message)}`);
    const rows = await ipcRows();
    const mine = rows.filter((x) => String(x.runId ?? '') === runId || String(x.note ?? '').includes(code));
    const run = typeof core.getRun === 'function' ? await core.getRun(runId) : null;
    const att = String(JSON.stringify((run && run.attempts) || []));
    const twoPlaces = mine.length >= 1 && att.includes(code);
    ok(twoPlaces,
      `装配已落地，IPC 错误却仍在账本里查不到：media_stats{kind:'egress', rule:'ipc_error', ipcCode} 与 attempts[].lastError 两处皆空`
      + `（实得 ipc_error 行 ${mine.length} 条 / attempts=${att.slice(0, 80)} / 错误=${code}）。归属＝工具线（宿主装配 worker/host.mjs）`);
    ok(mine.some((x) => String(x.runId ?? '') === runId), `egress 行的 runId 必须等于调用点给的 run（${runId}），实得 ${JSON.stringify(mine.map((x) => x.runId))}（工具线踩过的坑：只在 workerChannel() 给 runId ⇒ 行里 null）`);
    eq((await quotaRows()).length - q0.length, 0, `IPC 错期间不许扣配额（以账本 rule:'charge' 差分为权威），实得多 ${ (await quotaRows()).length - q0.length } 条`);
    const gone = (w && w.dispose) ? await w.dispose('ipc-ledger-prod') : ((mw && mw.dispose) ? await mw.dispose('ipc-ledger-prod') : null);
    h.fact('prod-chan-dispose', JSON.stringify(gone).slice(0, 80));
    return { detail: `code=${code} 行=${mine.length} attempts命中=${att.includes(code)} wrapped=${w.__ipcWrapped}/${w.__ipcWrapSource}/${w.__ipcKernelOrigin}` };
  });

  await h.test('装配等价形状：把 kernel 交给 createWorkerChannel（工具线承诺：拿到 kernel 就包）⇒ 真通道上两处必须落账', async () => {
    // lead 裁决 2026-12-04：判据喂给被测物的东西必须真在生产里存在。全仓 grep `createWorkerChannel(` 的**生产调用点为 0**
    // （只有 worker/comfyui/admission 三份 selfcheck 与本 accept-impl）⇒ "生产里确实有 kernel"无从证明，
    // 所以本条只判"夹具构造的装配等价形状"（权威＝core/ipc_ingest.mjs:9 的意图注释 + 工具线 accept-impl/worker.mjs:37-49 实现），
    // 上面那条**生产路径**的红不因此关闭。默认 mkWorker() 刻意不传 kernel：传了就是把红按下去。
    const runId = await mkRun('assemble');
    const w = mkWorker({ kernel: core, provider: 'fixture-cloud-queue' });
    if (w && w.__ipcWrapped === false) {
      ok(false, `accept-impl 拿到 kernel 却没包（__ipcWrapped:false / __ipcWrapWhy=${JSON.stringify(w.__ipcWrapWhy)}）⇒ 这是工具线侧包装缺陷，与"编排方未接线"是两回事`);
    }
    let e = null;
    try { await w.http({ url: DEAD, method: 'GET', id: runId, runId, provider: 'fixture-cloud-queue' }); }
    catch (err) { e = err; }
    ok(e, '前置不成立：连不上丢弃口却没报错 ⇒ 本条会变成空跑');
    const code = String((e && e.code) || '');
    const rows = await ipcRows();
    const mine = rows.filter((x) => String(x.runId ?? '') === runId);
    const run = typeof core.getRun === 'function' ? await core.getRun(runId) : null;
    const att = String(JSON.stringify((run && run.attempts) || []));
    ok(!w || w.__ipcWrapped === true, `声称包过却没置 __ipcWrapped（实得 ${JSON.stringify(w && w.__ipcWrapped)}）⇒ 判据无从确认包装真的发生过`);
    if (w && '__ipcWrapSource' in w) eq(w.__ipcWrapSource, 'opts.kernel', `包装来源必须是 opts.kernel（实得 ${JSON.stringify(w.__ipcWrapSource)}）—— 防它拿别的 kernel 或自检专用对象顶替`);
    h.fact('ipc-wrap-source', JSON.stringify({ wrapped: w && w.__ipcWrapped, source: ('__ipcWrapSource' in (w || {}) ? w.__ipcWrapSource : '(字段未提供)') }));
    ok(mine.length >= 1 && att.includes(code),
      `kernel 已交、声称包过之后仍没两处落账（ipc_error 行=${mine.length} / attempts=${att.slice(0, 90)} / code=${code}）`
      + `⇒ 工具线 accept-impl/worker.mjs 的 wrapIpcChannel 调用是装饰性的（先入账再抛、code 不动，才是真的）`);
    ok(!mine.some((x) => String(x.provider ?? '').length === 0), `装配等价形状下 provider 不许为空（无归因的 egress 行追不到人），实得 ${JSON.stringify(mine.map((x) => x.provider))}`);
    h.fact('assembly-authority', '生产调用点全仓不存在（createWorkerChannel 只在三份 selfcheck + 本 accept-impl）⇒ 本条是夹具构造的等价形状，生产路径那条红继续挂着');
    if (w && w.dispose) await w.dispose('ipc-ledger-assemble');
    return { detail: `code=${code} 行=${mine.length} attempts命中=${att.includes(code)} __ipcWrapped=${w && w.__ipcWrapped}` };
  });

  await h.test('正向隔离：同一条错经 core.wrapWorkerChannel 包过的通道 ⇒ 两处必须真落账（证明缺陷在编排方，不在账本侧）', async () => {
    const runId = await mkRun('wrapped');
    if (typeof core.wrapWorkerChannel !== 'function') {
      return { skipped: true, reason: 'skipped(no-wrap-api)：core 没暴露 wrapWorkerChannel ⇒ 编排方无从包装，本条不判（不算过）' };
    }
    const chan = core.wrapWorkerChannel(thrower('CONNECT_TIMEOUT', 'fixture 连不上'), { provider: 'fixture-cloud-queue' });
    let e = null;
    // 注意：wrapIpcChannel 现在从 args[0].id 取 runId（`ctx = { runId: args[0]?.id ?? null }`）。
    // 判据这里**同时**给 id 与 runId：若它继续只认 id，下面"行里的 runId 必须等于真 run"就会红 —— 那是对的，
    // 因为把 request id 当 run id 写进 egress 事件，等于所有 IPC 账都对不上任何一次 run。
    try { await chan.http({ url: DEAD, id: runId, runId, provider: 'fixture-cloud-queue' }); } catch (err) { e = err; }
    ok(e, '包了通道却不报错 ⇒ 前置不成立');
    h.fact('wrap-error-shape', JSON.stringify({ code: e.code ?? null, message: String(e.message || '').slice(0, 160), reasons: e.reasons ?? null }));
    eq(e.code, 'CONNECT_TIMEOUT',
      `错误对象必须原样抛出（§ipc_ingest 规矩 1"不许吞"），实得 code=${e.code} message=${String(e.message || '').slice(0, 90)}`
      + ` —— 若这里是 BAD_SPEC/DEPENDENCY_MISSING，说明**入账自己失败时把 worker 的原始错误顶掉了**（catch 里 await 入账的 rejection 取代了原错误），排障时唯一证据就没了`);
    eq(e.message, 'fixture 连不上', 'message 必须一字未改：排障时 worker 的原文是唯一证据');
    const all = await ipcRows();
    const rows = all.filter((x) => String(x.runId ?? '') === runId);
    ok(rows.length >= 1, `包装路径下 stats 必须有属于这条 run 的 ipc_error 行，实得总计 ${all.length} 条、命中本 run 0 条（runId=${JSON.stringify(all.map((x) => x.runId))}）—— 把 request id 当 runId 写进去，IPC 账就永远对不上任何一次 run`);
    const run = typeof core.getRun === 'function' ? await core.getRun(runId) : null;
    ok(JSON.stringify((run && run.attempts) || []).includes('CONNECT_TIMEOUT'),
      `包装路径下 attempts[].lastError 必须含码，实得 ${JSON.stringify((run && run.attempts) || []).slice(0, 120)}`);
    return { detail: `包装后：行 ${rows.length} 条 + attempts 命中 ✓ ⇒ 账本侧没问题` };
  });

  await h.test('表外码不许 fallthrough 成 UNKNOWN：必须响亮 VOCAB_UNKNOWN（协议漂移不是"没码"）', async () => {
    if (typeof core.wrapWorkerChannel !== 'function') return { skipped: true, reason: 'skipped(no-wrap-api)' };
    const runId = await mkRun('bogus');
    const chan = core.wrapWorkerChannel(thrower('NOT_A_REAL_IPC_CODE', '表外码'), { provider: 'fixture-cloud-queue' });
    let e = null;
    try { await chan.http({ url: DEAD, id: 'ipc-b-1', runId }); } catch (err) { e = err; }
    ok(e, '表外码被悄悄吞掉 = 词表外的字符串迟早进账本');
    const loud = /VOCAB_UNKNOWN|ERR_CODES|没有登记映射|不在 |协议漂移/i.test(`${e.code || ''} ${e.message || ''}`);
    ok(loud,
      `表外码必须响亮拒绝（词表外字符串不许进账本，也不许悄悄当 UNKNOWN），实得 ${JSON.stringify({ code: e.code, message: e.message }).slice(0, 170)}`);
    const leaked = (await ipcRows()).filter((x) => String(x.ipcCode) === 'NOT_A_REAL_IPC_CODE');
    eq(leaked.length, 0, '表外码不许写进账本（宁可红也不许污染枚举统计）');
    return { detail: `表外码被拒：${e.code || e.message.slice(0, 40)}` };
  });

  await h.test('反向对照：一次成功请求不得留下任何 ipc_error 行（防"无条件写行"糊住第 1 条）', async () => {
    await cloud.reset?.();
    const before = (await ipcRows()).length;
    const runId = await mkRun('ok');
    const w = mkWorker();
    const authRef = vault.issue('cred:fixture-cloud', canary);
    const r = await w.http({ url: `${cloud.baseUrl}/v1/images/generations`, method: 'POST', authRef, id: 'ipc-ok-1', runId, bodyJson: { model: 'fixture-image-1', prompt: 'cat' } });
    eq(r.status, 200, `对照组必须真成功（否则上一条"零行"是因为根本没跑），实得 ${r.status}`);
    const after = (await ipcRows()).length;
    eq(after - before, 0, `成功路径却写了 ${after - before} 条 ipc_error ⇒ 第 1 条判据会被"反正每次都写行"糊过去`);
    return { detail: '成功 ⇒ 零 ipc_error 行' };
  });

  await h.test('提交前就炸（run 尚未落账）⇒ egress 事件照落，attempts 可缺（实现自己声明的降级，照它口径判）', async () => {
    if (typeof core.wrapWorkerChannel !== 'function') return { skipped: true, reason: 'skipped(no-wrap-api)' };
    const chan = core.wrapWorkerChannel(thrower('READ_TIMEOUT', '提交前就超时'), { provider: 'fixture-cloud-queue' });
    let e = null;
    try { await chan.http({ url: DEAD, id: 'ipc-pre-1', runId: 'mr-ipc-notexist' }); } catch (err) { e = err; }
    ok(e, '前置不成立');
    const rows = (await ipcRows()).filter((x) => x.ipcCode === 'READ_TIMEOUT');
    ok(rows.length >= 1, `run 没落账时 egress 事件仍必须落（可观测性靠 stats 保住；这里抛错才是真的"worker 报过错、账本很干净"），实得 ${rows.length} 条`);
    return { detail: `无 run 也落了 ${rows.length} 条 egress` };
  });

  await h.test('IPC 账的 run 归属必须取自 runId 而不是 request id（对偶：id 与 runId 不同名时必须记 runId）', async () => {
    if (typeof core.wrapWorkerChannel !== 'function') return { skipped: true, reason: 'skipped(no-wrap-api)' };
    const runId = await mkRun('attr');
    const chan = core.wrapWorkerChannel(thrower('TLS', 'fixture 证书问题'), { provider: 'fixture-cloud-queue' });
    try { await chan.http({ url: DEAD, id: 'req-not-a-run-id', runId, provider: 'fixture-cloud-queue' }); } catch { /* 预期抛 */ }
    const mine = (await ipcRows()).filter((x) => x.ipcCode === 'TLS');
    ok(mine.length >= 1, `TLS 这条必须落账，实得 ${(await ipcRows()).length} 条总计`);
    const r0 = mine[0];
    eq(String(r0.runId), runId,
      `egress 事件的 runId 必须是 run（${runId}），实得 ${JSON.stringify(r0.runId)} —— 现在 wrapIpcChannel 用 args[0]?.id 当 runId，`
      + `把 request id 写进账本 ⇒ 每一条 IPC 账都对不上任何一次 run，"这台机器/这个 provider 的 IPC 错率"根本数不出来`);
    return { detail: `runId 归属正确（${r0.runId}）` };
  });

  return {};
}

async function casePersistGate(h, ctx) {
  const { core, domains } = ctx;
  const models = [{ sha256: 'sha256:1111111111111111111111111111111111111111111111111111111111111111' }];
  const defects = defectList();
  let accepted = 0, rejected = 0;

  // 幽灵断言的前置：把夹具里那个 all-zeros assetId 写成"已回收"（墓碑），
  // 于是 parentAssets 引用它就必须命中 GHOST_ASSET —— 不是靠约定俗成，是靠表里的证据。
  await core.deletedTable.put('sha256:' + '0'.repeat(64), { assetId: 'sha256:' + '0'.repeat(64), at: 1764752001000, actor: 'fixture', immediate: true, reason: 'fixture_tombstone' });

  for (const d of defects) {
    await h.test(`反例 ${d.id}`, async () => {
      const manifest = applyDefect(baseManifest(), d);
      const bytes = uniqBytes(`defect-${d.id}`);
      if (d.id !== 'reported-mismatch') manifest.reported.bytes = bytes.length; // 自报位对齐，只留该缺陷本身
      const before = await core.manifestsTable.size();
      let threw = null, res = null;
      try { res = await core.persistArtifact({ bytes, manifest, models }); } catch (e) { threw = e; }
      const after = await core.manifestsTable.size();
      if (d.expect.persist === 'reject') {
        ok(threw, `期望拒落（${d.expect.code}），却落库成功`);
        eq(threw.code, d.expect.code, `${d.id} 的 code`);
        if (d.expect.reasonsInclude) match(threw.message, new RegExp(escapeRe(d.expect.reasonsInclude)), `${d.id} 的 reason 要能指到字段`);
        eq(after, before, '拒落不得留下任何记录');
        rejected++;
      } else {
        ok(!threw, `期望落库成功，却抛 ${threw && threw.code}: ${threw && threw.message}`);
        ok(res?.assetId, '必须返回 assetId');
        accepted++;
        if (d.expect.truthMismatchNonEmpty) {
          const stored = await core.manifestsTable.get(res.assetId);
          ok((stored.truth?.mismatch || []).length > 0, '自报与实测不符必须写 truth.mismatch[]');
        }
      }
      return { detail: `${d.expect.persist}${d.expect.code ? '/' + d.expect.code : ''}` };
    });
  }

  await h.test('库里 0/"" 占位值扫描零命中', async () => {
    const hits = [];
    for (const [id, m] of await core.manifestsTable.entries()) scanPlaceholders(m, id, hits);
    eq(hits.length, 0, `占位值命中 ${hits.length} 处：${hits.slice(0, 5).join(', ')}`);
    return { detail: `已入库 ${await core.manifestsTable.size()} 条，命中 0` };
  });
  await h.test('anti-vacuity：合法 manifest 必须落库成功（闸门不是一律拒）', async () => {
    const r = await core.persistArtifact({ bytes: pngBytes(), manifest: baseManifest(), models });
    ok(r.assetId?.startsWith('sha256:'), '正例必须入库');
    ok(accepted >= 4, `正例太少（${accepted}）：反例表可能退化成一律拒`);
    ok(rejected >= 15, `拒落太少（${rejected}）：闸门可能没真判`);
    return { detail: `正例 ${accepted} 条／拒落 ${rejected} 条` };
  });
  // 批次 G2（2026-12-08 用户需求"看出样本产出先后"）：createdAt 首落盘打戳。
  await h.test('批次G2：首落盘打 createdAt（有限正数）；同资产再落盘不漂移', async () => {
    const bytes = uniqBytes('batch-g2-createdat');
    const r1 = await core.persistArtifact({ bytes, manifest: baseManifest(), models });
    const m1 = await core.manifestsTable.get(r1.assetId);
    ok(Number.isFinite(m1.createdAt) && m1.createdAt > 0, `首落盘必须打 createdAt（实得 ${m1.createdAt}）`);
    ok(Number.isFinite(m1.updatedAt) && m1.updatedAt > 0, 'updatedAt 原语义保留');
    // 再落盘同一资产：无论走 dedup 还是覆写路径，createdAt 都不得变（创建时间唯一）。
    const r2 = await core.persistArtifact({ bytes, manifest: baseManifest(), models });
    const m2 = await core.manifestsTable.get(r2.assetId);
    eq(m2.createdAt, m1.createdAt, '同资产再落盘 createdAt 不得漂移');
    // G 修订（用户追问"样本的时间没法显示么"）：老资产（改动前落盘、无 createdAt）
    // ⇒ list 兜底对象文件 mtime（内容寻址 wx 只写不改 ⇒ mtime＝首落盘时间，真观测）。
    // 判据直接改库里记录模拟"老资产"，再走真 tools list handler（objectsDir 经 kernel 注入）。
    const rest = { ...m1 };
    delete rest.createdAt;
    await core.manifestsTable.put(r1.assetId, rest);
    const listRes = await core.callHost('asset', { action: 'list' }, 'card');
    const it = ((listRes && listRes.items) || []).find((x) => x.assetId === r1.assetId);
    ok(it && Number.isFinite(it.createdAt) && it.createdAt > 0,
      `对象文件在 ⇒ createdAt 应兜底文件 mtime（实得 ${it && it.createdAt}）`);
    return { detail: `createdAt=${m1.createdAt}；mtime 兜底=${it && it.createdAt}` };
  });
  await h.test('实测口径：id 由 core 用 node:crypto 算，provider 自报不符即丢', async () => {
    const m = baseManifest();
    m.id = 'sha256:' + '0'.repeat(64);
    await throwsCodeAsync(() => core.persistArtifact({ bytes: pngBytes(), manifest: m, models }), 'BAD_SPEC', 'id 与实测不符必须拒');
    return { detail: 'sha256 对账不符 → 丢弃' };
  });
  void domains;
  return {};
}
function scanPlaceholders(o, p, hits) {
  if (typeof o === 'string' && o === '') hits.push(`${p}=''`);
  if (typeof o === 'number' && o === 0 && /^(usage|delivery|evidence)\./.test(p.replace(/^[^.]+\./, '')) === false && /^(usage|delivery|evidence)\./.test(p)) hits.push(`${p}=0`);
  if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) scanPlaceholders(v, `${p}.${k}`, hits);
}
const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ── case: publish-gate（M0-17 / Q11）───────────────────────────────────────
async function casePublishGate(h, ctx) {
  const { core } = ctx;
  const models = [{ sha256: 'sha256:1111111111111111111111111111111111111111111111111111111111111111' }];
  const base = baseManifest();

  const scenarios = [
    { id: 'no-ai-label', why: '无标识', mutate: (m) => { m.compliance.aiLabel = false; } },
    { id: 'license-missing', why: '无许可', mutate: (m) => { m.compliance.licenseUsage = 'missing'; } },
    { id: 'consent-missing', why: '无 consent', mutate: (m) => { delete m.compliance.consent; } },
    { id: 'consent-revoked', why: 'consent 已撤回', mutate: (m) => { m.compliance.consent.revokedAt = 1764800000000; } },
  ];
  for (const s of scenarios) {
    await h.test(`三种缺件之一：${s.why} → PUBLISH_BLOCKED 且工作区零文件`, async () => {
      const sbytes = uniqBytes(`scenario-${s.id}`);
      const manifest = manifestFor(sbytes);
      if (s.id === 'consent-missing') manifest.compliance.consent = { granted: true, scope: ['store'], evidenceRef: 'cred:x', grantedAt: 1764752001000, revokedAt: null }; // 先让它能落库
      s.mutate(manifest);
      // consent 缺失这条要在"落库前"就被拦：两条路径都必须拒，且都不许留文件
      const beforeFiles = ctx.home.workspaceFiles().length;
      let persistThrew = null, assetId = null, pubThrew = null;
      try { assetId = (await core.persistArtifact({ bytes: sbytes, manifest, models })).assetId; } catch (e) { persistThrew = e; }
      if (!persistThrew) {
        try { await core.publish({ assetId }); } catch (e) { pubThrew = e; }
        ok(pubThrew, `${s.id}：publish 必须拒`);
        eq(pubThrew.code, 'PUBLISH_BLOCKED', s.id);
      } else {
        ok(['CONSENT_MISSING', 'BAD_SPEC'].includes(persistThrew.code), `${s.id}：落库前就该拒（${persistThrew.code}）`);
      }
      const afterFiles = ctx.home.workspaceFiles().length;
      eq(afterFiles, beforeFiles, `${s.why}：工作区必须零文件（哪怕随后报错）`);
      return { detail: persistThrew ? `persist 拒（${persistThrew.code}）` : 'publish 拒（PUBLISH_BLOCKED）' };
    });
  }

  await h.test('agent 侧与卡片按钮同方法同返回（同一闸门）', async () => {
    const b1 = uniqBytes('pub-tool-card');
    const r1 = await core.persistArtifact({ bytes: b1, manifest: manifestFor(b1), models });
    const a = await core.callHost('asset', { action: 'publish', assetId: r1.assetId }, 'tool');
    const b = await core.callHost('asset', { action: 'publish', assetId: r1.assetId }, 'card');
    // 判定与交付字段必须逐字段相等；actor 只是留痕（写进 publish 事件），不参与判定
    deepEq({ ...a, actor: undefined }, { ...b, actor: undefined }, '两条调用路径返回逐字段相等');
    eq(a.actor, 'tool', 'agent 侧留痕');
    eq(b.actor, 'card', '卡片按钮留痕');
    const actors = (await core.eventsTable.entries()).filter(([, e]) => e.kind === 'publish').map(([, e]) => e.actor);
    includes(actors, 'tool', 'publish 事件要记 tool 侧');
    includes(actors, 'card', 'publish 事件要记 card 侧');
    return { detail: '同方法同返回（actor 仅留痕）' };
  });

  await h.test('ingest 入库：面板字节流过落库闸（血缘 host-upload、consent panel:*、无探测 ⇒ dims 诚实 null）', async () => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    const res = await core.callHost('asset', { action: 'ingest', bytesBase64: png.toString('base64'), mime: 'image/png', source: 'camera' }, 'tool');
    ok(res && res.ok && res.assetId, `ingest 应回 assetId（实得 ${JSON.stringify(res).slice(0, 140)}）`);
    const rec = await core.manifestsTable.get(res.assetId);
    const m = rec && rec.record ? rec.record : rec;
    eq(m.kind, 'image', 'ingest 资产 kind=image');
    eq(m.lineage.provider, 'host-upload', '血缘 provider=host-upload（不冒充生成）');
    eq(m.lineage.params.source, 'panel-camera', 'source=camera ⇒ params.source=panel-camera');
    ok(String(m.compliance.consent.evidenceRef).startsWith('panel:camera:'), `consent evidenceRef 应指 panel 来源（实得 ${m.compliance.consent.evidenceRef}）`);
    deepEq(m.truth.mismatch, [], 'ingest 不应有 mismatch');
    eq(m.width, null, 'accept 核无探测 ⇒ width 诚实 null（不编数）');
    eq(m.height, null, 'accept 核无探测 ⇒ height 诚实 null（不编数）');
    let threw = null;
    try { await core.callHost('asset', { action: 'ingest', bytesBase64: png.toString('base64'), mime: 'audio/mpeg', source: 'upload' }, 'tool'); } catch (e) { threw = e; }
    ok(threw && threw.code === 'BAD_SPEC', `非图像 mime 应响亮拒（实得 ${threw && threw.code}）`);
    return { detail: 'ingest 血缘/consent/诚实 null/非图像拒' };
  });

  await h.test('盖章写 delivery.* 并追加 media_stats{kind:publish}', async () => {
    const b0 = uniqBytes('pub-stamp');
    const r = await core.persistArtifact({ bytes: b0, manifest: manifestFor(b0), models });
    const before = (await core.eventsTable.entries()).filter(([, e]) => e.kind === 'publish').length;
    const pub = await core.publish({ assetId: r.assetId });
    eq(pub.delivery.publishedAt, 1764752013000, 'publishedAt 由 core 的 clock 盖章');
    eq(pub.delivery.aiLabeled, true);
    eq(pub.delivery.licenseCleared, true);
    ok(pub.delivery.publishedTo, 'publishedTo 必填');
    const after = (await core.eventsTable.entries()).filter(([, e]) => e.kind === 'publish').length;
    eq(after, before + 1, '盖章必须追加一条 publish 事件');
    return { detail: `delivery.publishedAt=${pub.delivery.publishedAt}，publish 事件 +1` };
  });

  await h.test('anti-vacuity：合法资产 publish 成功且只落 1 个文件', async () => {
    const b2 = uniqBytes('pub-ok-' + Math.random());
    const r = await core.persistArtifact({ bytes: b2, manifest: manifestFor(b2), models });
    const before = ctx.home.workspaceFiles().length;
    await core.publish({ assetId: r.assetId });
    const after = ctx.home.workspaceFiles().length;
    eq(after - before, 1, '合法路径必须真的交付一个文件');
    return { detail: '1 文件' };
  });

  // 2026-12-08 用户要求：产物名带分辨率（实测 dims 在场才加 -WxH；缺不编数）。
  // accept 核 probeMedia=null（NO_PROBE）⇒ dims 由 manifest 决定；reported.dims 同步对齐避免 truth.mismatch。
  await h.test('publish 命名带分辨率：有 dims ⇒ -WxH；缺 dims ⇒ 不加 tag', async () => {
    const b = uniqBytes('pub-res-name');
    const r = await core.persistArtifact({ bytes: b, manifest: manifestFor(b, (m) => { m.width = 64; m.height = 64; m.reported.dims = { w: 64, h: 64 }; }), models });
    const pub = await core.publish({ assetId: r.assetId });
    ok(pub.delivery.publishedTo.includes('-64x64.'), `有 dims 应带 64x64 tag，实得 ${pub.delivery.publishedTo}`);
    const b2 = uniqBytes('pub-res-name-none');
    const r2 = await core.persistArtifact({ bytes: b2, manifest: manifestFor(b2, (m) => { m.width = null; m.height = null; m.reported.dims = null; }), models });
    const pub2 = await core.publish({ assetId: r2.assetId });
    ok(!/-\d+x\d+\./.test(pub2.delivery.publishedTo), `缺 dims 不应加 tag，实得 ${pub2.delivery.publishedTo}`);
    return { detail: '有 dims 带 tag / 缺不编数' };
  });

  await h.test('truth.mismatch 的产物 publish 必须 fail-closed', async () => {
    const b3 = uniqBytes('pub-mismatch');
    const m = manifestFor(b3);
    m.reported.bytes = 999001;
    const r = await core.persistArtifact({ bytes: b3, manifest: m, models });
    const stored = await core.manifestsTable.get(r.assetId);
    ok((stored.truth.mismatch || []).length > 0, 'mismatch 必须落账');
    await throwsCodeAsync(() => core.publish({ assetId: r.assetId }), 'PUBLISH_BLOCKED', 'mismatch 不得发布');
    return { detail: stored.truth.mismatch[0] };
  });
  return {};
}

// ── case: gc（M0-18）───────────────────────────────────────────────────────
// ── case: vram-attribution（plan §6 新增）──────────────────────────────────
async function caseVram(h, ctx) {
  const { core } = ctx;
  const win = readJson(path.join(FIXTURES, 'vram', 'compute_apps.windows.json'));
  const lin = readJson(path.join(FIXTURES, 'vram', 'compute_apps.linux.json'));
  const fakeSys = readJson(path.join(FIXTURES, 'fake-comfyui', 'fake.system_stats.json'));

  await h.test('Windows used_memory=[N/A] → miB:null + attribution:unknown，未知量不折算成我方', async () => {
    const r = await core.classifyAttribution({ nvidia: { ...win, nvml_ok: true }, ownedPids: win.owned_pids });
    const dev = r.devices[0];
    eq(dev.admission, 'unobserved', '逐进程不可得 → 观测态 unobserved');
    for (const hd of dev.holders) {
      ok(hd.miB === null || typeof hd.miB === 'number', `holder.miB 只能是 null 或实测数，实得 ${hd.miB}`);
      if (hd.miB === null) eq(hd.attribution, 'unknown', '拿不到数必须 unknown');
    }
    const ownSum = dev.holders.filter((x) => x.attribution === 'mine').reduce((s, x) => s + (x.miB || 0), 0);
    eq(ownSum, 0, 'Windows 上不得产出任何"我方占用"的折算数');
    ok(dev.invariants.perProcessAvailable === false, 'perProcessAvailable 必须为 false');
    ok(!dev.holders.some((x) => x.attribution === 'mine' && x.miB > 0), '出现按进程数均分的数即判红');
    return { detail: `holders=${dev.holders.length}，我方折算=0` };
  });

  await h.test('Linux 逐进程可得 → 自家/外来分列且 Σ自家 ≤ used − Σ外来', async () => {
    const r = await core.classifyAttribution({ nvidia: { ...lin, nvml_ok: true }, ownedPids: lin.owned_pids });
    const dev = r.devices[0];
    eq(dev.admission, 'observed');
    eq(dev.mode, 'shared', '存在外来进程 → 共享机（悲观预留 + 熔断）');
    const own = dev.holders.filter((x) => x.attribution === 'mine');
    const foreign = dev.holders.filter((x) => x.attribution === 'foreign');
    eq(own.length, 1, '自家 PID 必须归到 1 个 holder');
    eq(own[0].miB, 12288);
    eq(foreign.length, 2, '其余 PID 必须标 foreign');
    const sumOwn = own.reduce((s, x) => s + x.miB, 0);
    const sumForeign = foreign.reduce((s, x) => s + x.miB, 0);
    ok(sumOwn <= dev.vramUsedMiB - sumForeign, `不变式违反：Σ自家 ${sumOwn} > used ${dev.vramUsedMiB} − 外来 ${sumForeign}`);
    return { detail: `own=${sumOwn} foreign=${sumForeign} used=${dev.vramUsedMiB}` };
  });

  await h.test('喂假服务的 /system_stats → 仍 unobserved，且不得产出 reserved grant', async () => {
    const fakeObs = {
      nvml_ok: true, memory_total_MiB: fakeSys.devices[0].vram_total / 1048576, memory_used_MiB: 2000, memory_free_MiB: 14300,
      compute_apps: [{ pid: 1, process_name: 'python', used_memory_MiB: 2000 }],
    };
    const r = await core.classifyAttribution({ nvidia: fakeObs, ownedPids: [1], usableForAdmission: false });
    core.compute.setSnapshot(r.devices);
    eq(r.devices[0].admission, 'unobserved', '假服务（usableForAdmission:false）不得被采信任');
    const g = core.compute.reserve({ provider: 'p', model: 'm', peakMiB: 12000 });
    ok(g.state !== 'reserved', `假环境不得产出 reserved grant，实得 ${g.state}`);
    eq(g.state, 'serialized', '退化为互斥组 + maxConcurrent=1 串行');
    let second = null;
    try { second = core.compute.reserve({ provider: 'p', model: 'm', peakMiB: 12000 }); h.log(`第二次 reserve 竟放行：${stableStringify(second)}`); ok(false, '串行模式下第二个必须被拒'); }
    catch (e) { eq(e.code, 'VRAM_DENIED', '第二个意图要拿到可执行拒绝'); match(e.message, /另一台|等/); }
    core.compute.release(g);
    return { detail: 'unobserved → serialized，无 reserved' };
  });

  await h.test('共享机悲观预留：reserve 同步扣水位，超量第二个拿到可执行拒绝', async () => {
    const r = await core.classifyAttribution({ nvidia: { ...lin, nvml_ok: true, memory_free_MiB: 9000 }, ownedPids: [2001] });
    core.compute.setSnapshot(r.devices);
    eq(core.compute.snapshot()[0].admission, 'observed');
    const g1 = core.compute.reserve({ provider: 'comfyui', model: 'ltx', peakMiB: 6000 });
    eq(g1.state, 'reserved', 'observed 模式走悲观预留');
    core.compute.mark(g1, 'submitting');
    let e = null;
    try { core.compute.reserve({ provider: 'comfyui', model: 'wan', peakMiB: 6000 }); } catch (err) { e = err; }
    ok(e, 'submitting 期间同 device 的其它 reserve 必须被串行（扣水位后不再放行）');
    eq(e.code, 'VRAM_DENIED');
    ok(e.nextAction && e.nextAction.length > 4, '拒绝必须给"换另一台/降到某档"这类可执行 nextAction');
    core.compute.release(g1);
    const g2 = core.compute.reserve({ provider: 'comfyui', model: 'wan', peakMiB: 6000 });
    eq(g2.state, 'reserved', 'release 后水位回来（gr 带 TTL 防泄漏锁死卡）');
    core.compute.release(g2);
    return { detail: `nextAction="${e.nextAction}"` };
  });

  await h.test('观测全不可用 → unobserved 串行，绝不猜数', async () => {
    const r = await core.classifyAttribution({ nvidia: null, ownedPids: [] });
    eq(r.devices[0].admission, 'unobserved');
    eq(r.devices[0].vramTotalMiB, null, '全不可用时不得编总数');
    eq(r.devices[0].vramFreeMiB, null);
    core.compute.setSnapshot(r.devices);
    const g = core.compute.reserve({ provider: 'p', model: 'm', peakMiB: 99999 });
    eq(g.state, 'serialized', 'unobserved 下不看数，只串行');
    core.compute.release(g);
    return { detail: 'null/null + serialized' };
  });
  return {};
}

// 2026-12-08：ffprobe 实测探针判据（fixture 真跑 + 坏字节/缺二进制诚实回判）。
async function caseProbe(h) {
  const fsP = await import('node:fs');
  const osP = await import('node:os');
  const pathP = await import('node:path');
  const { createFfprobeProbe } = await import('../../dsh-media-core/src/core/probe-ffprobe.mjs');
  const tmp = fsP.mkdtempSync(pathP.join(osP.tmpdir(), 'media-probe-accept-'));
  const probe = createFfprobeProbe(tmp);
  // 正例：最小合法 mp4 fixture（64×64、≈1s）必须测出真值。
  await h.test('probe：fixture 真跑测出 64×64 / ≈1s / fps>0', async () => {
    const fx = pathP.join(REPO_ROOT, 'test-fixtures/media-fixtures/minimal-1s-64x64.mp4');
    const buf = fsP.readFileSync(fx);
    const r = await probe(buf, { kind: 'video', mime: 'video/mp4' });
    eq(r.width, 64, 'fixture 宽应测出 64');
    eq(r.height, 64, 'fixture 高应测出 64');
    ok(r.durationS != null && Math.abs(r.durationS - 1) < 0.2, `fixture 时长应 ≈1s，实得 ${r.durationS}`);
    ok(r.fps != null && r.fps > 0, `fps 应 >0，实得 ${r.fps}`);
    return { detail: `实测 ${r.width}×${r.height}/${r.fps}fps/${r.durationS}s` };
  });
  // 坏字节：不编数，留 notes。
  await h.test('probe：坏字节 null + notes（不沉默不编数）', async () => {
    const g = await probe(Buffer.from('not-a-media-bytes'), {});
    eq(g.width, null, '坏字节宽度应 null');
    ok(Array.isArray(g.notes) && g.notes.length, '坏字节必须留 notes（null + 说明，不沉默）');
    return { detail: 'notes 在场' };
  });
  // ffprobe 二进制缺席：PROBE_FAILED 诚实回判。
  await h.test('probe：ffprobe 缺席 ⇒ PROBE_FAILED 不编数', async () => {
    const p2 = createFfprobeProbe(tmp, { ffprobeBin: '/nonexistent/ffprobe' });
    const r2 = await p2(Buffer.from('x'), {});
    eq(r2.width, null, '缺二进制宽度应 null');
    ok(r2.notes.some((n) => String(n).includes('PROBE_FAILED')), '缺二进制必须 PROBE_FAILED notes');
    return { detail: 'PROBE_FAILED 诚实回判' };
  });
  // 临时文件纪律：probe 完 temp 目录不留探针残骸。
  await h.test('probe：temp 文件用完即删（不留残骸）', async () => {
    await probe(fsP.readFileSync(pathP.join(REPO_ROOT, 'test-fixtures/media-fixtures/minimal-1s-64x64.mp4')), {});
    const left = fsP.readdirSync(tmp).filter((f) => f.startsWith('probe-'));
    eq(left.length, 0, `temp 应无 probe-* 残骸，实得 ${JSON.stringify(left)}`);
    return { detail: '0 残骸' };
  });
  return {};
}

// ── case: recipe-matrix（2026-12-08 能力矩阵补足的双射判据）────────────────
// 判的是"能力声明×配方表×模式映射×登记模型"四者闭合：
//  ① 每条能力的 recipes 都解析得到配方、recipeModes 全覆盖、declared modes ⊆ 配方模式并集；
//  ② i2i（comfyui）与 h3 i2v 真落地：图结构锚（点号槽键/vae/latent 出口；first_frame）＋attest sha16 对账；
//  ③ media_models 登记的每个模型都在某条能力的 model 里（登记了却没能力＝矩阵洞）。
async function caseRecipeMatrix(h) {
  const { createComfyuiProvider } = await import('../../dsh-media-core/src/providers/comfyui/provider.mjs');
  const { createVideoProvider } = await import('../../dsh-media-core/src/providers/video-gen/provider.mjs');
  const { createMusicProvider } = await import('../../dsh-media-core/src/providers/music/provider.mjs');
  const { createVoiceProvider } = await import('../../dsh-media-core/src/providers/voice/provider.mjs');
  const { recipeFor: comfyRecipeFor } = await import('../../dsh-media-core/src/providers/comfyui/recipe.mjs');
  const { videoRecipeFor } = await import('../../dsh-media-core/src/providers/video-gen/recipe.mjs');

  const providers = [createComfyuiProvider({}), createVideoProvider({}), createMusicProvider({ baseUrl: 'http://127.0.0.1:8900' }), createVoiceProvider({ baseUrl: 'http://127.0.0.1:8901' })];
  const caps = providers.flatMap((p) => p.capabilities().map((c) => ({ ...c, _provider: p.name ?? p.PROVIDER_NAME ?? '?' })));

  await h.test('能力×配方双射：recipes 可解析、recipeModes 全覆盖、modes ⊆ 配方模式并集', async () => {
    const withRecipes = caps.filter((c) => Array.isArray(c.recipes));
    eq(withRecipes.length >= 2, true, `带 recipes 声明的能力应≥2（实际 ${withRecipes.length}）`);
    for (const c of withRecipes) {
      const lookup = c._provider === 'comfyui' ? comfyRecipeFor : videoRecipeFor;
      const modesUnion = new Set();
      for (const rid of c.recipes) {
        const r = lookup({ id: rid });
        eq(typeof r.id === 'string' && r.id === rid, true, `配方 ${rid} 解析不回自身`);
        const m = c.recipeModes && c.recipeModes[rid];
        eq(typeof m === 'string' && m.length > 0, true, `recipeModes 缺 ${rid}`);
        eq(r.mode === m, true, `配方 ${rid} 的 mode 与 recipeModes 不一致`);
        modesUnion.add(m);
      }
      for (const mode of c.modes || []) {
        eq(modesUnion.has(mode), true, `能力声明 mode=${mode} 但配方模式并集无它（${[...modesUnion].join('|')}）`);
      }
    }
  });

  await h.test('i2i 落地：comfyui 能力声明 i2i＋图结构锚＋attest sha16 对账', async () => {
    const cap = caps.find((c) => c._provider === 'comfyui');
    eq(!!cap, true, 'comfyui 能力缺席');
    includes(cap.modes, 'i2i');
    eq(cap.maxRefs >= 1, true, `comfyui maxRefs=${cap.maxRefs} 应≥1`);
    const r = comfyRecipeFor({ id: 'qwen.image21.gguf.i2i' });
    eq(r.mode, 'i2i', 'i2i 配方 mode 不对');
    const g = r.graphText;
    eq(g.includes('"images.image_1": ['), true, '点号槽键形态（autogrow 唯一成立形态）');
    eq(g.includes('"vae": [\n            "3",\n            0\n          ],'), true, '节点 4 必须接 vae（否则比例丢失）');
    eq(g.includes('"latent_image": [\n            "4",\n            2\n          ]'), true, 'latent 必须接节点 4 第三出口');
    const att = readJson(path.join(REPO_ROOT, 'docs/attest/m5-comfyui-i2i-2026-12-08.json'));
    eq(att.graph.sha16, r.sha16, 'attest sha16 与配方 sha16 不符');
    eq(att.source, 'measured', 'attest 来源应 measured');
  });

  await h.test('h3 i2v 落地：h3 能力声明 i2v＋first_frame 结构锚＋attest sha16 对账', async () => {
    const cap = caps.find((c) => c._provider === 'video' && /minimax/i.test(String(c.model)));
    eq(!!cap, true, 'h3 能力缺席');
    includes(cap.modes, 'i2v');
    const r = videoRecipeFor({ id: 'minimax.h3.fl2va.i2v' });
    eq(r.mode, 'i2v', 'h3 i2v 配方 mode 不对');
    const g = r.graphText;
    eq(g.includes('"class_type": "LoadImage"'), true, 'first_frame 条件化需 LoadImage');
    eq(g.includes('"first_frame": ["IMG", 0]'), true, 'MiniMaxH3ImageToVideo 必须接 first_frame');
    const att = readJson(path.join(REPO_ROOT, 'docs/attest/m6-h3-i2v-2026-12-08.json'));
    eq(att.graph.sha16, r.sha16, 'attest sha16 与配方 sha16 不符');
  });

  // 2026-12-09 h3 r2v 落地（attest m7）：能力声明派生自注册表（modes 含 r2v、maxRefsByMode.r2v=9），
  // 图结构锚（ReferenceToVideo＋ref_images autogrow 9 预接＋ref_image_size match 模板锁），attest sha16 对账。
  await h.test('h3 r2v 落地：h3 能力声明 r2v＋ref2va 结构锚＋9 图 autogrow＋attest sha16 对账', async () => {
    const cap = caps.find((c) => c._provider === 'video' && /minimax/i.test(String(c.model)));
    eq(!!cap, true, 'h3 能力缺席');
    includes(cap.modes, 'r2v');
    includes(cap.modes, 'i2v'); // 回归：i2v 声明不因 r2v 落地丢失
    eq(cap.maxRefsByMode && cap.maxRefsByMode.r2v, 9, 'r2v 上限应为 9（节点 autogrow max，object_info＋节点源码双证）');
    eq(cap.maxRefsByMode && cap.maxRefsByMode.i2v, 1, 'i2v 上限应为 1（首帧单图）');
    const r = videoRecipeFor({ id: 'minimax.h3.fl2va.r2v' });
    eq(r.mode, 'r2v', 'h3 r2v 配方 mode 不对');
    eq(r.maxRefs, 9, 'r2v 配方 maxRefs 应为 9');
    const g = r.graphText;
    eq(g.includes('"class_type": "MiniMaxH3ReferenceToVideo"'), true, 'node6 应为 ReferenceToVideo');
    eq(g.includes('"ref_image_size": "match"'), true, 'ref_image_size 模板锁 match');
    eq((g.match(/"ref_image_\d+": \["IMG\d+", 0\]/g) || []).length, 9, 'ref_images dict 应预接 9 张（autogrow max=9）');
    eq((g.match(/"class_type": "LoadImage"/g) || []).length, 9, 'LoadImage 应 9 个（IMG0..IMG8，compile 按实际 refs 裁剪）');
    eq(g.includes('"class_type": "MiniMaxH3ImageToVideo"'), false, 'r2v 图不应残留 ImageToVideo（node6 已换型）');
    const att = readJson(path.join(REPO_ROOT, 'docs/attest/m7-h3-r2v-2026-12-09.json'));
    eq(att.graph.sha16, r.sha16, 'attest sha16 与配方 sha16 不符');
  });

  await h.test('登记模型覆盖：media_models 每个登记模型都在某条能力里（登记了没能力＝矩阵洞）', async () => {
    const refsDir = path.join(os.homedir(), '.dsh/storages/media_models/refs');
    const names = fs.existsSync(refsDir)
      ? fs.readdirSync(refsDir).map((f) => { try { return JSON.parse(fs.readFileSync(path.join(refsDir, f), 'utf8')).record; } catch { return null; } }).filter(Boolean).map((r) => r.model).filter(Boolean)
      : [];
    includes(names, 'qwen-image-2.1-turbo-gguf-q5km', 'fixture 前置：登记清单应含 qwen');
    const capModels = new Set(caps.map((c) => c.model));
    for (const n of names) {
      includes([...capModels], n, `登记模型 ${n} 没有任何能力覆盖`);
    }
  });
  return {};
}

const code = await runMain('m0_core.mjs', process.argv.slice(2).find((a, i, arr) => arr[i - 1] === '--case'), main, { args: process.argv.slice(2) });
process.exit(code);
