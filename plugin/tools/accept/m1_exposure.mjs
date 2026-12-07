#!/usr/bin/env node
// m1_exposure.mjs · M1-12 曝光口径实测（§2.10 ③ / design-implementation.md §4 L422）
// ────────────────────────────────────────────────────────────────────────────
// 判据（逐字）：构造预取 + 来回滚动 20 次，每卡 `card_shown` 恰好 1 条；
// 不成立则实现退回"进入可视区且停留 ≥300 ms"自埋口径并更新 §2.10 定义；
// 实测通过前面板与报告不得承诺评审耗时达标率，只报样本数与 P50/P95 原始值
// （禁令原文见 design-implementation.md §4 L422 / §2.10 ③，docs 不在本判据的域内）。
//
// 被测物：真 core（lib/contract.mjs CANDIDATES 自动发现 dsh-media-core/src/accept-impl/core.mjs，
// 或 --impl core=<路径>）＋ 真两本账（src/ledgers/**，bootCore 自动装配）。
// 断言口径：**账本（events 表）里该卡的 card_shown 事件数** —— M1-12 要的是"每卡恰好 1 条"，
// 数的是账本事件数，不是工具返回值自报（判据纪律：不信实现自报）。
//
// 变异反证（anti-vacuity；M3 只认 throws/throwsAsync/throwsCode/throwsCodeAsync 四种原语）：
//   ① 变异副本去掉写入侧去重 → 同一卡 20 次 get 后账本 >1 条，"恰好 1 条"断言必须转红；
//   ② 变异副本换错卡 key（assetId 冒充 runId）→ 同 id 不同 runId 的两张卡被误并，断言必须转红；
//   ③ 变异副本读取侧不去重（metrics 每次 set 覆盖）→ 重复 card_shown 污染评审耗时 P50，断言必须转红。
//
// 诚实 skip：`wire.view` 首次下发 == "真正首次可见渲染"（进入可视区且停留 ≥300 ms）是
// **浏览器侧**语义，Node 验收环境没有活体浏览器与活体 Slots ⇒ 本脚本只能验"写入侧每卡一次"，
// 验不了"可见性判定"。该条诚实 skip，留给活体浏览器（cordis_inspect client 侧）实测。
//
// 用法
//   node tools/accept/m1_exposure.mjs --case exposure [--impl core=<路径>]
'use strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHarness, runMain, ok, eq } from './lib/harness.mjs';
import { parseArgs, usage, makeHome } from './lib/util.mjs';
import { makeDomains } from './lib/domains.mjs';
import { bootCore, parseImplSpec } from './lib/contract.mjs';
import { uniqBytes, manifestFor, MODELS } from './lib/seed.mjs';

const CASES = ['exposure'];
const T0 = 1764752013000;
const SCROLLS = 20;          // M1-12 逐字：来回滚动 20 次
const HERE = path.dirname(fileURLToPath(import.meta.url));
const TOOLS_DIR = path.join(HERE, '..', '..', 'dsh-media-core', 'src', 'tools');
const LEDGERS_DIR = path.join(HERE, '..', '..', 'dsh-media-core', 'src', 'ledgers');

/**
 * 把 tools/index.mjs 的静态 import 闭包拷进 tmp（扁平布局）＋跨目录 import 改写为同目录。
 * 2026-12-08 修复：旧法 `cpSync(TOOLS_DIR)` 只拷 tools/ ⇒ 副本里 tools/index.mjs:16 与
 * schema.mjs:13 的 `from '../ledgers/vocab.mjs'`（P0-1/P1-7 接唯一词表之家）解析到
 * /tmp/ledgers/vocab.mjs（不存在）⇒ 变异副本加载即 ERR_MODULE_NOT_FOUND ⇒ 反证①②的
 * "前置"判红、而反证本体的 throwsAsync 吞掉加载错照样 pass（假绿形状）。
 * 闭包实测 6 文件（tools/ 5 件 + ledgers/vocab.mjs，vocab 零外部依赖）⇒ 拷齐 + 把
 * 两处 '../ledgers/vocab.mjs' 改写成 './vocab.mjs'（扁平进同目录）即自洽。
 * 闭包若将来长出第 7 件，这里会再炸 MODULE_NOT_FOUND——响亮失败好过静默假绿。
 */
async function copyToolClosure(tmp) {
  const files = ['index.mjs', 'definitions.mjs', 'schema.mjs', 'guard.mjs', 'codes.mjs'];
  for (const f of files) fs.copyFileSync(path.join(TOOLS_DIR, f), path.join(tmp, f));
  fs.copyFileSync(path.join(LEDGERS_DIR, 'vocab.mjs'), path.join(tmp, 'vocab.mjs'));
  for (const f of files) {
    const p = path.join(tmp, f);
    const src = fs.readFileSync(p, 'utf8');
    const out = src.split("'../ledgers/vocab.mjs'").join("'./vocab.mjs'");
    if (out !== src) fs.writeFileSync(p, out);
  }
}

async function boot({ home, argv, h }) {
  const domains = makeDomains(home);
  const cli = parseImplSpec(argv.impl);
  const log = () => {};
  const opts = { home, domains, log, clock: () => T0, approval: { requests: [], decide: () => true } };
  const { impl, ledgersImpl, core } = await bootCore({ cli, opts, h });
  return { home, domains, core, impl, ledgersImpl };
}

/** 账本事件读取：以 events 表为唯一真相（判据纪律：不信实现自报）。 */
async function statRows(core) {
  const pairs = await core.eventsTable.entries();
  return pairs.map(([, e]) => e).filter(Boolean);
}

/** 造一张已入库的卡（runId 显式给定；内容寻址 ⇒ 每次喂唯一字节）。 */
async function seedCard(ctx, tag, runId) {
  const bytes = uniqBytes(tag);
  const cm = manifestFor(bytes, (m) => { m.runId = runId; m.lineage.sessionId = 'ses_expose'; });
  const r = await ctx.core.persistArtifact({ bytes, manifest: cm, models: MODELS });
  ok(r && r.assetId, `前置：资产 ${tag} 必须入库成功`);
  return r;
}

// ── case: exposure（M1-12 · 曝光口径实测）──────────────────────────────────
async function caseExposure(h, ctx) {
  const { core } = ctx;

  // 前置：词表纪律 —— card_shown 必须在唯一词表之家的 STAT_KINDS 里（不造词）。
  await h.test('词表机检：card_shown 在 STAT_KINDS 15 项枚举里（src/ledgers/vocab.mjs 唯一之家）', async () => {
    const { STAT_KINDS } = await import('../../dsh-media-core/src/ledgers/vocab.mjs');
    ok(STAT_KINDS.includes('card_shown'), `card_shown 不在 STAT_KINDS：${JSON.stringify(STAT_KINDS)}`);
    eq(STAT_KINDS.length, 15, '§2.6 枚举必须 15 项');
    return { detail: '15/15，card_shown 在册' };
  });

  // ── 正例①：单卡 预取 + 来回滚动 20 次 ⇒ 账本恰好 1 条 ─────────────────────
  await h.test(`正例①：单卡 get ${SCROLLS} 次（预取+来回滚动）⇒ 账本 card_shown 恰好 1 条`, async () => {
    const a = await seedCard(ctx, 'exposure-single', 'mr-expose-single');
    const before = (await statRows(core)).filter((e) => e.kind === 'card_shown').length;
    for (let i = 0; i < SCROLLS; i++) {
      await core.callHost('asset', { action: 'get', assetId: a.assetId }, 'card');
    }
    const after = (await statRows(core)).filter((e) => e.kind === 'card_shown');
    const mine = after.filter((e) => e.runId === 'mr-expose-single');
    eq(mine.length, 1, `同卡 ${SCROLLS} 次 get 后账本落了 ${mine.length} 条 card_shown（M1-12：必须恰好 1 条）`);
    eq(after.length - before, 1, `本段 get 期间账本 card_shown 增量必须 =1（实得 ${after.length - before}）`);
    return { detail: `${SCROLLS} 次 get → 账本 1 条` };
  });

  // ── 正例②：多卡交错 get 多次 ⇒ 每卡恰好 1 条、总数 = 卡数 ─────────────────
  await h.test(`正例②：3 张卡交错各 get ${SCROLLS} 次 ⇒ 每卡恰好 1 条、总数 = 3`, async () => {
    const cards = [];
    for (let k = 0; k < 3; k++) cards.push(await seedCard(ctx, `exposure-multi-${k}`, `mr-expose-multi-${k}`));
    const before = (await statRows(core)).filter((e) => e.kind === 'card_shown').length;
    // 交错取用（模拟列表预取/来回滚动：不是按卡顺序 get 完再换下一张）
    for (let round = 0; round < SCROLLS; round++) {
      for (const a of cards) await core.callHost('asset', { action: 'get', assetId: a.assetId }, 'card');
    }
    const all = (await statRows(core)).filter((e) => e.kind === 'card_shown');
    const delta = all.length - before;
    eq(delta, 3, `3 张卡各 ${SCROLLS} 次交错 get 后 card_shown 增量=${delta}（必须 = 卡数 3）`);
    for (let k = 0; k < 3; k++) {
      const mine = all.filter((e) => e.runId === `mr-expose-multi-${k}`);
      eq(mine.length, 1, `卡 mr-expose-multi-${k} 的 card_shown 必须恰好 1 条，实得 ${mine.length}`);
    }
    return { detail: '3 卡 × 20 次交错 → 增量 3（每卡 1）' };
  });

  // ── 正例③：无 runId 的资产退回 assetId 键（get 两次只落 1 条）──────────────
  await h.test('正例③：无 runId 的资产按 assetId 去重（get 两次只落 1 条）', async () => {
    const bytes = uniqBytes('exposure-norun');
    const cm = manifestFor(bytes, (m) => { m.runId = null; });
    const a = await core.persistArtifact({ bytes, manifest: cm, models: MODELS });
    ok(a && a.assetId, '前置：无 runId 资产已入库');
    const before = (await statRows(core)).filter((e) => e.kind === 'card_shown' && e.runId == null).length;
    await core.callHost('asset', { action: 'get', assetId: a.assetId }, 'card');
    await core.callHost('asset', { action: 'get', assetId: a.assetId }, 'card');
    const after = (await statRows(core)).filter((e) => e.kind === 'card_shown' && e.runId == null).length;
    eq(after - before, 1, `无 runId 资产 get 两次，card_shown 增量必须 =1（实得 ${after - before}）`);
    return { detail: '无 runId → assetId 键去重生效' };
  });

  // ── 反证①：变异副本去掉写入侧去重 → 同卡 20 次落 20 条，断言必须转红 ───────
  await h.test('反证①前置：变异副本（摘掉写入侧去重分支）必须能加载（副本不绿则反证是空跑）', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'm12-mut1-'));
    try {
      await copyToolClosure(tmp);
      const src = fs.readFileSync(path.join(tmp, 'index.mjs'), 'utf8');
      // 变异点：只把去重守卫条件短路成 false（重复分支变死代码、首见分支永远走）
      // ＝ 回到"每次 get 都 emit"的修复前行为。注意不能整段替换 if/else 头，
      // 否则首见分支也会变死代码（0 条），那就不是"去重被摘"的形状了。
      const mutated = src.replace('cardShownSeen.has(shownKey)', 'false');
      ok(mutated !== src, '变异没生效（替换没命中）⇒ 反证是空跑，判红');
      fs.writeFileSync(path.join(tmp, 'index.mjs'), mutated);
      const mod = await import(path.join(tmp, 'index.mjs'));
      ok(typeof mod.createToolSurface === 'function', '变异副本必须导出 createToolSurface');
      tmpKeep.push(tmp);
      return { detail: '变异副本加载成功（去重守卫已短路）' };
    } catch (e) {
      fs.rmSync(tmp, { recursive: true, force: true });
      throw e;
    }
  });
  await h.throwsAsync('反证①：变异副本（无写入侧去重）同卡 20 次 get ⇒ "恰好 1 条"断言必须转红', async () => {
    const tmp = tmpKeep[0];
    ok(tmp && fs.existsSync(tmp), '变异副本不在 ⇒ 前置没跑成');
    const { createToolSurface } = await import(path.join(tmp, 'index.mjs'));
    const events = [];
    const tables = {
      manifests: { get: async (id) => ({ mime: 'image/png', bytes: 1, width: 1, height: 1, id, truth: {}, compliance: null, runId: 'mr-mut1', lineage: { sessionId: 'ses_mut1' } }) },
    };
    const surface = createToolSurface({ tables, appendStat: async (e) => { events.push(e); }, clock: () => T0 });
    for (let i = 0; i < SCROLLS; i++) await surface.callHost('asset', { action: 'get', assetId: 'sha256:mut1' }, 'card');
    // 去重被摘掉后 20 次 get ⇒ 20 条。用与正例①同一条断言（恰好 1 条）去判它 ⇒ 必须抛。
    eq(events.length, 1, `变异副本落了 ${events.length} 条（去重被摘）——正例断言"恰好 1 条"在变异副本上必须红`);
  });

  // ── 反证②：变异副本换错卡 key（assetId 冒充 runId）→ 误并两张卡，断言转红 ──
  await h.test('反证②前置：变异副本（key 永远 assetId）必须能加载', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'm12-mut2-'));
    try {
      await copyToolClosure(tmp);
      const src = fs.readFileSync(path.join(tmp, 'index.mjs'), 'utf8');
      // 变异点：键选择从"优先 runId"改成"永远 assetId"——同 assetId 不同 runId 的两张卡
      // 会被误并成一张（内容寻址下真库不会同 id 不同 run，替身表模拟这个形状）。
      const mutated = src.replace(
        'const shownKey = m.runId != null ? `run:${m.runId}` : `asset:${id}`;',
        'const shownKey = `asset:${id}`;',
      );
      ok(mutated !== src, '变异没生效（替换没命中）⇒ 反证是空跑，判红');
      fs.writeFileSync(path.join(tmp, 'index.mjs'), mutated);
      const mod = await import(path.join(tmp, 'index.mjs'));
      ok(typeof mod.createToolSurface === 'function', '变异副本必须导出 createToolSurface');
      tmpKeep.push(tmp);
      return { detail: '变异副本加载成功' };
    } catch (e) {
      fs.rmSync(tmp, { recursive: true, force: true });
      throw e;
    }
  });
  await h.throwsAsync('反证②：变异副本（assetId 冒充 runId 键）同 id 不同 runId 两次 get ⇒ 断言必须转红', async () => {
    const tmp = tmpKeep[1];
    ok(tmp && fs.existsSync(tmp), '变异副本不在 ⇒ 前置没跑成');
    const { createToolSurface } = await import(path.join(tmp, 'index.mjs'));
    const events = [];
    let call = 0;
    const tables = {
      manifests: { get: async () => ({ mime: 'image/png', bytes: 1, width: 1, height: 1, id: 'sha256:same', truth: {}, compliance: null, runId: `mr-mut2-${call++}`, lineage: { sessionId: 'ses_mut2' } }) },
    };
    const surface = createToolSurface({ tables, appendStat: async (e) => { events.push(e); }, clock: () => T0 });
    await surface.callHost('asset', { action: 'get', assetId: 'sha256:same' }, 'card');
    await surface.callHost('asset', { action: 'get', assetId: 'sha256:same' }, 'card');
    // 正确实现（runId 键）：runId 不同 ⇒ 2 条。变异成 assetId 键 ⇒ 1 条（误并）⇒ 断言"=2"必须红。
    eq(events.length, 2, `变异副本（assetId 键）落了 ${events.length} 条 —— 正确实现应 2 条（runId 键），误并成 1 条必须被识破`);
  });

  // ── 反证③：变异副本读取侧不去重 → 重复曝光污染 P50，断言转红 ───────────────
  await h.test('反证③前置：变异副本（metrics 读取侧去掉首条守卫）必须能加载', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'm12-mut3-'));
    try {
      // metrics.mjs 只 import ./vocab.mjs（纯常量，无依赖）⇒ 拷这两个文件就够。
      fs.copyFileSync(path.join(LEDGERS_DIR, 'metrics.mjs'), path.join(tmp, 'metrics.mjs'));
      fs.copyFileSync(path.join(LEDGERS_DIR, 'vocab.mjs'), path.join(tmp, 'vocab.mjs'));
      const src = fs.readFileSync(path.join(tmp, 'metrics.mjs'), 'utf8');
      // 变异点：去掉"每 runId 只取首条"的守卫 → shownAt 被后到的 card_shown 覆盖。
      const mutated = src.replace('&& e.runId && !shownAt.has(e.runId)', '&& e.runId');
      ok(mutated !== src, '变异没生效（替换没命中）⇒ 反证是空跑，判红');
      fs.writeFileSync(path.join(tmp, 'metrics.mjs'), mutated);
      const mod = await import(path.join(tmp, 'metrics.mjs'));
      ok(typeof mod.createMetrics === 'function', '变异副本必须导出 createMetrics');
      tmpKeep.push(tmp);
      return { detail: '变异副本加载成功' };
    } catch (e) {
      fs.rmSync(tmp, { recursive: true, force: true });
      throw e;
    }
  });
  await h.throwsAsync('反证③：变异副本（读取侧不去重）重复 card_shown ⇒ 评审耗时 P50 被污染，断言必须转红', async () => {
    const tmp = tmpKeep[2];
    ok(tmp && fs.existsSync(tmp), '变异副本不在 ⇒ 前置没跑成');
    const { createMetrics } = await import(path.join(tmp, 'metrics.mjs'));
    // 喂一条账本：同 runId 两条 card_shown（写入侧去重被摘时的真实形状）+ 一条 card_act。
    const events = [
      { seq: 1, ts: T0, kind: 'card_shown', runId: 'mr-mut3', sessionId: 'ses_mut3' },
      { seq: 2, ts: T0 + 10, kind: 'card_shown', runId: 'mr-mut3', sessionId: 'ses_mut3' },
      { seq: 3, ts: T0 + 5000, kind: 'card_act', runId: 'mr-mut3', sessionId: 'ses_mut3' },
    ];
    const { metrics } = createMetrics({ stats: { readAll: async () => events } });
    const m = await metrics();
    // 正确读取侧：每 runId 只认首条（ts=T0）⇒ P50 = 5000。
    // 变异（覆盖式 set）：首条被后到覆盖（ts=T0+10）⇒ P50 = 4990 ⇒ 断言必须红。
    eq(m.reviewLatencyMs.p50, 5000, `读取侧必须每 runId 只认首条 card_shown（P50=5000），实得 ${m.reviewLatencyMs.p50} —— 重复曝光污染了口径`);
    eq(m.reviewLatencyMs.samples, 1, '样本数必须 =1（一条 card_act 对一个首曝光时刻）');
  });

  // ── 诚实 skip：可见性判定（浏览器侧）Node 验收环境测不了 ──────────────────
  h.skip('wire.view 首次下发 == 真正首次可见渲染（进入可视区且停留 ≥300 ms）',
    '浏览器侧语义：Node 验收环境没有活体浏览器与活体 Slots，"首次可见渲染/停留 ≥300 ms"只能由活体浏览器（cordis_inspect client 侧）实测；本脚本只验写入侧每卡一次，不冒充可见性判定');

  h.fact('scrolls', SCROLLS);
  return {};
}

// 变异副本临时目录：前置 test 建好、反证 test 用掉，main 结束后统一清。
const tmpKeep = [];

async function main() {
  const argv = parseArgs(process.argv.slice(2));
  const c = argv.case;
  if (!c) return usage(`必须 --case <${CASES.join('|')}>`);
  if (!CASES.includes(c)) return usage(`未知 --case：${c}（可用：${CASES.join(', ')}）`);
  const h = createHarness({ script: 'm1_exposure.mjs', caseName: c, argv });
  const home = makeHome(`m1-exposure-${c}`);
  try {
    const ctx = await boot({ home, argv, h });
    return h.finish(await caseExposure(h, ctx));
  } finally {
    for (const t of tmpKeep) fs.rmSync(t, { recursive: true, force: true });
    home.cleanup();
  }
}

const code = await runMain('m1_exposure.mjs', process.argv.slice(2).find((a, i, arr) => arr[i - 1] === '--case'), main, { args: process.argv.slice(2) });
process.exit(code);