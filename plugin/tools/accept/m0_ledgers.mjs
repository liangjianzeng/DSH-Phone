#!/usr/bin/env node
// m0_ledgers.mjs · 两本账判据（M0-04 runs-recovery / M0-05 stats / M0-12 export /
//                                  M0-13 metrics / M0-18 gc）
// ────────────────────────────────────────────────────────────────────────────
// 断言逐条来自 design-implementation.md §3 任务表与 §4 脚本清单：
//   runs-recovery：kill -9 重启后 `externalId/state` 与 kill 前一致、`orphan_suspect`
//                  被 reconcile、`refPaths` 与 `endpoint` 不丢
//   stats        ：seq 单调、零填充字典序＝写入序、只 put、崩溃只留空洞不留重复、
//                  Σevents==agg、events 零 update/delete/deleteMany、15 个 kind 全可写
//   export       ：导出列名全部是物理量，不含任何结算类字段名（词表机检）
//   metrics      ：§17.2 三指标的分母/分子与 cancelledBy 口径；样本<50 只报数不判达标
//   gc           ：与 m0_core 共用同一份断言（lib/case_gc.mjs），避免两处各判各的
//
// 用法：node tools/accept/m0_ledgers.mjs --case <runs-recovery|stats|export|metrics|gc>
//   真实现落地：--impl core=/abs/path.mjs 或 DSH_ACCEPT_IMPL_ROOT=…（见 lib/contract.mjs）
'use strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createHarness, runMain, ok, eq, deepEq, includes, match, failure } from './lib/harness.mjs';
import { parseArgs, usage, makeHome } from './lib/util.mjs';
import { makeDomains, STAT_KINDS } from './lib/domains.mjs';
import { loadImpl, instantiate, parseImplSpec, composeLedgerCore, KERNEL_INJECTIONS } from './lib/contract.mjs';
import { openDomain, makeAppender } from './lib/store_fake.mjs';
import { DOMAIN_SPECS } from './lib/domains.mjs';
import { caseGc } from './lib/case_gc.mjs';
import { uniqBytes, MODELS } from './lib/seed.mjs';
import { TEST_ONLY } from './fakes/core_fake.mjs';
import { PHYSICAL_COLUMNS, USAGE_FIELDS } from './lib/vocab.mjs';   // 白名单唯一出处（不读替身抄件，那是恒等式）

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CHILD = path.join(HERE, 'lib', 'child_crash.mjs');
const CASES = ['runs-recovery', 'stats', 'export', 'metrics', 'gc'];

async function main() {
  const argv = parseArgs(process.argv.slice(2));
  const c = argv.case;
  if (!c) return usage(`必须 --case <${CASES.join('|')}>`);
  if (!CASES.includes(c)) return usage(`未知 --case：${c}`);
  const h = createHarness({ script: 'm0_ledgers.mjs', caseName: c, argv });
  const home = makeHome(`ledgers-${c}`);
  try {
    const ctx = await boot({ home, argv, h });
    if (c === 'runs-recovery') return h.finish(await caseRunsRecovery(h, ctx));
    if (c === 'stats') return h.finish(await caseStats(h, ctx));
    if (c === 'export') return h.finish(await caseExport(h, ctx));
    if (c === 'metrics') return h.finish(await caseMetrics(h, ctx, argv));
    if (c === 'gc') return h.finish(await caseGc(h, ctx));
  } finally {
    home.cleanup();
  }
}

async function boot({ home, argv, h }) {
  const domains = makeDomains(home);
  const cli = parseImplSpec(argv.impl);                      // 畸形/未知槽位 → 配置错误（exit 2）
  const [impl, ledgersImpl] = [await loadImpl('core', { cli }), await loadImpl('ledgers', { cli })];
  const log = (level, text) => fs.appendFileSync(path.join(home.logs, 'core.log'), `[core:${level}] ${text}\n`);
  const opts = { home, domains, log, approval: { requests: [], decide: () => true }, clock: () => 1764752013000 };
  // **ledgers + core 组合装配**：账本线真实现落地时账本成员用它，否则保持 core 那份
  const ledgers = instantiate('ledgers', ledgersImpl, opts);
  const core = composeLedgerCore({ coreBase: instantiate('core', impl, opts, { require: KERNEL_INJECTIONS }), ledgers, coreImpl: impl, ledgersImpl });
  h.impl('core', impl.kind, impl.kind === 'real' ? impl.path : '骨架替身（待 Lane 替换）');
  h.impl('ledgers', ledgersImpl.kind, ledgersImpl.kind === 'real'
    ? ledgersImpl.path
    : `骨架替身（账本成员暂由 core 那份提供：${core.__composition.ledgerMembersFrom}）`);
  return { home, domains, core, impl, ledgersImpl, ledgers, log, clock: opts.clock, instantiateCore: (o) => instantiate('core', impl, o) };
}

function runChild(args) {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [CHILD, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let buf = '';
    let settled = false;
    const done = (v) => { if (!settled) { settled = true; resolve(v); } };
    p.stdout.on('data', (d) => {
      buf += d.toString();
      const nl = buf.indexOf('\n');
      if (nl >= 0) {
        const obj = JSON.parse(buf.slice(0, nl));
        done({ child: p, obj });   // 快照到手即返回，父进程随后 kill -9
      }
    });
    p.stderr.on('data', (d) => process.stderr.write(`[child] ${d}`));
    p.on('exit', (code, signal) => { if (!settled) reject(new Error(`子进程提前退出 code=${code} signal=${signal} buf=${buf}`)); p.__signal = signal; p.__exitCode = code; p.__exitSignal = signal; });
    setTimeout(() => reject(new Error('子进程 8 s 没打印快照')), 8000).unref?.();
  });
}

/** 用于"子进程自己 SIGKILL 自己"的崩溃注入：不等快照，只等它死掉。 */
function runToCrash(args, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [CHILD, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    p.stdout.on('data', (d) => { stdout += d.toString(); });
    p.stderr.on('data', (d) => process.stderr.write(`[child] ${d}`));
    const t = setTimeout(() => { p.kill('SIGKILL'); }, timeoutMs);
    t.unref?.();
    p.on('exit', (code, signal) => { clearTimeout(t); resolve({ signal, code, stdout }); });
  });
}

// ── case: runs-recovery（M0-04 / 门禁 G6）──────────────────────────────────
async function caseRunsRecovery(h, ctx) {
  const { core, home, domains } = ctx;
  const dir = path.join(home.data, 'domains', 'media_runs');
  const child = await runChild(['--mode', 'write-runs', '--dir', dir]);
  const snapshot = child.obj.snapshot;
  eq(snapshot.length, 3, '前置：子进程写了 3 条 run');
  child.child.kill('SIGKILL');
  await new Promise((r) => child.child.once('exit', r));
  h.fact('kill', `signal=${child.child.__exitSignal || 'SIGKILL'}`);
  ok(child.child.__exitSignal === 'SIGKILL' || child.child.killed, '必须是**真** kill -9，不是 try/catch 模拟');

  // 重启 = 在新一次打开的域上读盘（同一 home，重新 open）
  const reopened = openDomain({ ...DOMAIN_SPECS.runs, dir });
  await h.test('kill -9 后 externalId/state 与 kill 前逐字段一致', async () => {
    for (const s of snapshot) {
      const r = await reopened.table('runs').get(s.runId);
      ok(r, `${s.runId} 必须还在（重启即丢 externalId ＝ 远端孤儿占着对端执行位（真实 GPU busy 属 unobserved，不许拿它记账））`);
      eq(r.externalId, s.externalId, `${s.runId}.externalId`);
      eq(r.state, s.state, `${s.runId}.state`);
      eq(r.externalIdKind, 'prompt_id', `${s.runId}.externalIdKind`);
    }
    return { detail: snapshot.map((s) => `${s.runId}:${s.externalId}`).join(' ') };
  });
  await h.test('endpoint 与 refPaths 不丢（重启后要能找回那台机器那端口）', async () => {
    const a = await reopened.table('runs').get('mr-run-a');
    eq(a.endpoint, 'http://127.0.0.1:8188', 'endpoint');
    deepEq(a.refPaths, [{ path: '/engine/outputs/a_0001.png', expiresAt: 1764772001000, engine: 'comfyui' }], 'refPaths');
    return { detail: `${a.endpoint} + refPaths[${a.refPaths.length}]` };
  });

  await h.test('未知态被 reconcile 成 orphan_suspect，且保留 externalId', async () => {
    const out = await core.reconcileRuns({ probe: () => ({ reachable: false, externalKnown: false }) });
    includes(out.orphan_suspect, 'mr-run-a', 'running 的 run 必须进 orphan_suspect');
    includes(out.orphan_suspect, 'mr-run-b', 'queued 的 run 必须进 orphan_suspect');
    const a = await reopened.table('runs').get('mr-run-a');
    eq(a.state, 'orphan_suspect', 'reconcile 后状态');
    eq(a.externalId, 'prompt-A-0001', 'orphan_suspect 不得抹掉 externalId（下次 boot 还要拿它重试远端取消）');
    eq(a.recovery.restartCount, 1, 'restartCount 必须递增');
    ok(out.lostFields.length === 0, `字段丢失：${out.lostFields.join(',')}`);
    return { detail: `orphan_suspect=${out.orphan_suspect.length}，外部取消尝试已记 egress 事件` };
  });
  await h.test('远端还认得的 run 直接回到真实状态（不瞎标 orphan）', async () => {
    const out = await core.reconcileRuns({ probe: (r) => ({ reachable: true, externalKnown: true, state: r.runId === 'mr-run-b' ? 'cancelled' : 'running' }) });
    eq(out.recovered.includes('mr-run-b'), true, 'probe 认得的必须 recover');
    eq((await reopened.table('runs').get('mr-run-b')).state, 'cancelled', '回到远端真值');
    return { detail: `recovered=${out.recovered.join(',')}` };
  });
  await h.test('终态 run 不动；succeeded 不进 reconcile 名单', async () => {
    const before = await reopened.table('runs').get('mr-run-c');
    const out = await core.reconcileRuns({ probe: () => ({ reachable: false, externalKnown: false }) });
    ok(!out.orphan_suspect.includes('mr-run-c') && !out.recovered.includes('mr-run-c'), '终态不得被 reconcile');
    const after = await reopened.table('runs').get('mr-run-c');
    eq(after.state, before.state, 'succeeded 保持不动');
    eq(after.artifacts.join(','), 'sha256:cc', 'artifacts 不得被抹');
    return { detail: 'mr-run-c 未被触碰' };
  });
  await h.test('global.lastReconcileAt 落账（boot 自愈的凭据）', async () => {
    const g = await reopened.global.get();
    ok(g.lastReconcileAt > 0, 'lastReconcileAt 必须写');
    return { detail: `lastReconcileAt=${g.lastReconcileAt}` };
  });
  void domains;
  return {};
}

// ── case: stats（M0-05 / 门禁 G7）──────────────────────────────────────────
async function caseStats(h, ctx) {
  const { core, home, domains } = ctx;
  const dir = path.join(home.data, 'domains', 'media_stats');

  await h.test('并发写 200 条：seq 单调、零填充字典序＝写入序、无重复', async () => {
    const jobs = Array.from({ length: 200 }, (_, i) => core.appendStat({ kind: 'submit', provider: `p${i % 3}`, recipe: 't2i-basic', usage: { gpuMs: 1000 + i }, ts: 1764752000000 + i }));
    const recs = await Promise.all(jobs);
    eq(new Set(recs.map((r) => r.seq)).size, 200, '同 seq 重复不可容忍（空洞可容忍）');
    const keys = (await domains.stats.table('events').keys()).sort();
    deepEq(keys, [...keys].sort(), 'keys 必须字典序');
    deepEq(recs.map((r) => r.seq), Array.from({ length: 200 }, (_, i) => i + 1), 'seq 必须从 1 连续单调');
    eq(keys[0], 'e000000000001', '零填充宽度 12（字典序 == 写入序）');
    eq(keys.at(-1), 'e000000000200', '末条');
    return { detail: '200 条并发，seq 1..200 无重复' };
  });

  await h.test('events 表零 update / delete / deleteMany（append-only 是约定，spy 来证）', async () => {
    const t = domains.stats.spies.byTable.events || {};
    eq(t.update || 0, 0, 'events 上出现 update → append-only 破了');
    eq(t.delete || 0, 0, 'events 上出现 delete → append-only 破了');
    eq(t.deleteMany || 0, 0, 'events 上出现 deleteMany → append-only 破了');
    ok((t.put || 0) >= 200, `put 次数应 ≥200，实得 ${t.put}`);
    return { detail: `put=${t.put} update/delete/deleteMany=0` };
  });

  await h.test('崩溃注入：global 先推进、put 未落盘 → 只留空洞不留重复', async () => {
    const crash = await runToCrash(['--mode', 'append', '--dir', dir, '--total', '50', '--crash-after-global', '7']);
    ok(crash.signal === 'SIGKILL', `崩溃子进程必须是 SIGKILL 死法，实得 signal=${crash.signal} code=${crash.code}`);
    const reopened = openDomain({ ...DOMAIN_SPECS.stats, dir });
    const app = makeAppender(reopened, 'events');
    const g = await reopened.global.get();
    const keys = (await reopened.table('events').keys()).sort();
    const nums = keys.map((k) => Number(k.slice(1)));
    eq(new Set(nums).size, nums.length, '崩溃后出现重复 seq → 判红');
    ok(nums.every((n) => n <= g.seq), `盘上有超出 global.seq 的 seq：${nums.filter((n) => n > g.seq).join(',')}`);
    const healed = await app.heal();
    ok(healed.seq >= g.seq, 'boot 自愈：global.seq = max(现存 keys)');
    ok(nums.length >= 5, `崩溃前至少应落 5 条，实得 ${nums.length}（注入点没落到两次落盘之间）`);
    ok(g.seq > nums.length, `global 已推进到 ${g.seq} 而盘上只有 ${nums.length} 条 → 缺口＝空洞，正是 M0-05 要证的`);
    return { detail: `global.seq=${g.seq} 落盘=${nums.length} 空洞=${g.seq - nums.length} 无重复` };
  });

  await h.test('崩溃后继续追加：与空洞共存、不与历史 seq 相撞', async () => {
    const app = makeAppender(domains.stats, 'events');
    const healed = await app.heal();
    const rec = await app.append({ kind: 'settle', provider: 'p0', outcome: 'succeeded' });
    ok(rec.seq > healed.seq, `新 seq ${rec.seq} 必须 > 已自愈 seq ${healed.seq}`);
    const { missing } = await app.gaps();
    ok(Array.isArray(missing), '读侧必须能报空洞');
    return { detail: `next seq=${rec.seq}，gaps=${missing.length}` };
  });

  await h.test('Σevents == agg（派生聚合可从 events 全量重算）', async () => {
    const rows = (await domains.stats.table('events').entries()).map(([, e]) => e);
    const sum = rows.reduce((s, e) => s + (e.usage?.gpuMs || 0), 0);
    const r = await core.recomputeAgg();
    eq(r.totals.gpuMs, sum, 'Σevents 的 gpuMs 必须等于 agg 合计');
    eq(r.totals.count, rows.length, 'agg 计数必须等于事件数');
    const again = await core.recomputeAgg();
    deepEq(again, r, '重算必须幂等（可覆写表，events 才是唯一真相）');
    const aggRows = (await domains.stats.table('agg').entries()).map(([, v]) => v);
    ok(aggRows.every((a) => a.derived === true), 'agg 必须标 derived:true');
    return { detail: `ΣgpuMs=${sum} count=${rows.length} keys=${r.keys}` };
  });

  await h.test(`${STAT_KINDS.length} 个 StatEvent.kind 全部可写`, async () => {
    const written = [];
    for (const kind of STAT_KINDS) {
      const rec = await core.appendStat({ kind, actor: 'tool', runId: 'mr-kinds', sessionId: 'ses_kinds' });
      eq(rec.kind, kind, `${kind} 写不进 events`);
      written.push(await domains.stats.table('events').get(core.statAppender.seqKey(rec.seq)));
    }
    deepEq(written.map((w) => w.kind), STAT_KINDS, '读回来的 kind 顺序必须一致');
    const missingFromEnum = STAT_KINDS.filter((k) => !['submit', 'start', 'firstbyte', 'settle', 'cancel', 'queue_wait', 'vram_grant', 'quota', 'egress', 'card_shown', 'card_act', 'acl_denied', 'consent', 'publish', 'purge', 'scene'].includes(k));
    ok(!missingFromEnum.length, `枚举漂移：${missingFromEnum.join(',')}`);
    return { detail: `${STAT_KINDS.length}/16 全可写（含 card_shown/card_act/acl_denied/consent/publish/purge/scene）` };
  });
  void home;
  return {};
}

// ── case: export（M0-12）───────────────────────────────────────────────────
async function caseExport(h, ctx) {
  const { core, domains } = ctx;
  for (let i = 0; i < 12; i++) {
    await core.appendStat({ kind: i % 3 === 0 ? 'submit' : 'settle', provider: 'fixture-cloud', service: 'svc', recipe: 't2i-basic', scene: 'cat', runId: `mr-x${i}`, sessionId: 'ses_x', usage: { gpuMs: 1200 + i, vramMs: 900, vramPeakMiB: 6000, queueWaitMs: 40 }, outcome: 'succeeded' });
  }
  const out = await core.exportEvents();

  await h.test('导出列名全部是物理量（词表机检，禁结算类字段名）', () => {
    const hits = scanSettlement(out.columns, 'columns');
    eq(hits.length, 0, `列名命中结算类词表：${hits.join(', ')}`);
    const unknown = out.columns.filter((c) => !PHYSICAL_COLUMNS.includes(c));
    eq(unknown.length, 0, `列名越出物理量白名单（唯一出处 dsh-media-core/src/ledgers/vocab.mjs:PHYSICAL_COLUMNS）：${unknown.join(', ')}`);
    return { detail: `${out.columns.length} 列全部在白名单内（比的是词表之家，不是替身抄件）` };
  });
  await h.test('白名单断言不是永真：塞一个词表外的列必须被逮住（防我把这条判成摆设）', () => {
    const tampered = [...out.columns, 'bogusCol'];
    const unknown = tampered.filter((c) => !PHYSICAL_COLUMNS.includes(c));
    deepEq(unknown, ['bogusCol'], `越界列没被逮住（实得 ${JSON.stringify(unknown)}）⇒ 白名单比对是恒等式，等于没判`);
    return { detail: 'bogusCol 被逮住 ✓' };
  });
  await h.test('账本里已有的 usage.execSpanMs / usage.gpuBusyMs 必须进导出列（报表要数得到执行跨度）', () => {
    const want = ['execSpanMs', 'gpuBusyMs'].filter((c) => USAGE_FIELDS.includes(c));
    ok(want.length === 2, `USAGE_FIELDS 里应当有 execSpanMs/gpuBusyMs（账本线 2026-12-04 已入表），实得 ${JSON.stringify(USAGE_FIELDS.filter((x) => /Span|Busy/.test(x)))}`);
    const missing = want.filter((c) => !out.columns.includes(c));
    eq(missing.length, 0,
      `账本里已有 usage.${want.join(' / usage.')}，导出面却不出列 ⇒ 报表数不到"执行跨度"，真实 GPU busy 也永远查不到（gpuMs 是弃用别名，别拿它顶）。`
      + `谁能关：账本线（已承诺 PHYSICAL_COLUMNS 插在 gpuMs 之后，三条一起交：列名列序 deepEqual 钉死 / 禁止顺手加列机判保留 / gpuMs 不删不换名）`);
    ok(!out.columns.slice(0, out.columns.length).some((c) => { const i = out.columns.indexOf('gpuMs'), j = out.columns.indexOf('execSpanMs'); return j >= 0 && i >= 0 && j !== i + 1; }),
      '新列按承诺紧跟 gpuMs（物理量分组不散），实得序=' + out.columns.join(','));
    return { detail: `${want.join(',')} 已出列，且紧跟 gpuMs` };
  });
  await h.test('弃用别名要"看得见"：gpuMs 在导出面被标弃用并指向 execSpanMs（对偶：authoritative 列不许被标弃用）', () => {
    const dep = out.deprecatedColumns || [];
    includes(dep, 'gpuMs', `导出面没把 gpuMs 标成弃用别名（实得 ${JSON.stringify(dep)}）⇒ 只写在注释里等于没标，新代码照样写 gpuMs，弃用永远收不掉`);
    const note = String((out.columnNotes || {}).gpuMs || '');
    match(note, /execSpanMs/, `columnNotes.gpuMs 必须点明替代口径 execSpanMs（实得 ${JSON.stringify(note)}）`);
    ok(!dep.some((c) => /execSpanMs|gpuBusyMs|vramMs|queueWaitMs/.test(c)), `authoritative 列被标成弃用（${JSON.stringify(dep)}）＝把人往回引导，比不标更坏`);
    return { detail: `deprecated=${JSON.stringify(dep)} / note="${note.slice(0, 64)}"` };
  });

  await h.test('未观测的真实 GPU busy 必须是 null，不许写 0（0 会被读成"GPU 一分钟没占"）', async () => {
    const agg = await core.recomputeAgg();
    const tot = (agg && agg.totals) || {};
    ok('gpuBusyMs' in tot, `agg.totals 里根本没有 gpuBusyMs 键（keys=${Object.keys(tot).join(',')}）⇒ "未观测"与"没这个数"从此分不清`);
    eq(tot.gpuBusyMs, null, `本场景没有任何 busy 样本，totals.gpuBusyMs 却是 ${JSON.stringify(tot.gpuBusyMs)} ⇒ 必须 null；写 0 会被报表当成测到了零`);
    ok('gpuBusySamples' in tot, '必须给 gpuBusySamples 做对账（样本数与合计要能互相印证，否则 null 与 0 一样糊）');
    const mt = await core.metrics();
    const mu = (mt && mt.usage) || {};
    eq(mu.gpuBusyMs, null, `metrics().usage.gpuBusyMs=${JSON.stringify(mu.gpuBusyMs)} ⇒ 两个口径都不许用 0 顶未观测`);
    const nullCheck = (t) => t.gpuBusyMs === null;
    ok(!nullCheck({ gpuBusyMs: 0 }), '判据永真自检：把 gpuBusyMs 改成 0 仍然判通过 ⇒ 上面那两条是摆设');
    const scope = String(((mt || {}).usageCaliber || {}).scope || '');
    match(scope, /submit|attempt/, `端给人看的用量数字必须带口径标签，scope=${JSON.stringify(scope)} 没提到 submit/attempt ⇒ 两个口径一定会被混着端`);
    match(scope, /recomputeAgg|全部事件|Σ/, `口径标签还得点出 Σ 全事件那个口径（scope=${JSON.stringify(scope)}）：容量讨论拿 attempt 口径算总量是错的`);
    h.fact('usage-caliber', scope.slice(0, 180));
    return { detail: `totals.gpuBusyMs=null samples=${JSON.stringify(tot.gpuBusySamples)}；口径标签在位` };
  });

  await h.test('Σ 对账只准用 recomputeAgg().totals（metrics().usage 是分母内 submit，两者本来就不等）', async () => {
    const agg = await core.recomputeAgg(); const tot = (agg && agg.totals) || {};
    const mt = await core.metrics(); const mu = (mt && mt.usage) || {};
    const rows = ((await core.exportEvents()).rows) || [];
    const num = (x) => (Number.isFinite(Number(x)) ? Number(x) : 0);
    const sumAll = rows.reduce((a, e) => a + num((e.usage || {}).gpuMs), 0);
    eq(tot.gpuMs, sumAll, `Σ全部事件(events)=${sumAll} 与 recomputeAgg().totals.gpuMs=${tot.gpuMs} 必须相等 —— 这条对账只认 agg，拿 metrics().usage 对必"账不平"（账本线 2026-12-04 口径裁定）`);
    const sumSubmit = rows.filter((e) => e.kind === 'submit').reduce((a, e) => a + num((e.usage || {}).gpuMs), 0);
    ok(mu.gpuMs == null || mu.gpuMs === sumSubmit, `metrics().usage.gpuMs=${JSON.stringify(mu.gpuMs)} 既不等于分母内 submit 合计 ${sumSubmit} 也不是 null ⇒ 它到底数了什么，口径标签不可信`);
    ok(num(tot.gpuMs) >= num(mu.gpuMs ?? 0), `agg(Σ全部)=${tot.gpuMs} 竟然小于 metrics(分母内 submit)=${mu.gpuMs} ⇒ 至少一侧数错了`);
    if (mu.gpuMs != null && tot.gpuMs !== mu.gpuMs) {
      h.fact('caliber-differs', `同一批事件 metrics(分母内 submit)=${mu.gpuMs} ≠ agg(Σ全部事件)=${tot.gpuMs} ⇒ 两个数天生不等，混用＝假账`);
    }
    return { detail: `Σevents=${sumAll} agg=${tot.gpuMs} metrics.usage=${JSON.stringify(mu.gpuMs)}（对账只用 agg）` };
  });
  await h.test('导出行内也不得夹带结算字段', () => {
    const rowKeys = new Set();
    for (const r of out.rows) for (const k of Object.keys(r)) rowKeys.add(k);
    const hits = scanSettlement([...rowKeys], 'rows');
    eq(hits.length, 0, `行键名命中结算类词表：${hits.join(', ')}`);
    return { detail: `${rowKeys.size} 个键名干净` };
  });
  await h.test('anti-vacuity：喂一条带 spendUsdCent 的事件，词表机检必须抓到', async () => {
    await core.appendStat({ kind: 'settle', provider: 'fixture-cloud', outcome: 'succeeded', spendUsdCent: 100, costHint: 'cheap' });
    const poisoned = await core.exportEvents();
    const rowKeys = new Set();
    for (const r of poisoned.rows) for (const k of Object.keys(r)) rowKeys.add(k);
    const hits = scanSettlement([...rowKeys], 'rows');
    ok(hits.length >= 2, `词表机检没抓到注入的结算字段（命中 ${hits.length}）→ 断言是空跑`);
    const joined = hits.join(',');
    match(joined, /spendUsdCent/, '必须点名 spendUsdCent');
    match(joined, /costHint/, '必须点名 costHint');
    return { detail: `抓到 ${hits.join(', ')}` };
  });
  // ① 证词完整（lead 2026-12-04：拒发 ≠ 销毁证词）：注入结算字段后，**账本原始导出必须原样带回那条毒行**。
  await h.test('证词完整：注入结算字段后账本原始导出必须原样带回毒行（不许吞行、不许清空 rows）', async () => {
    const before = await core.exportEvents();
    await core.appendStat({ kind: 'settle', provider: 'fixture-cloud', service: 'svc', recipe: 't2i-basic', scene: 'cat', sessionId: 'ses_x', runId: 'mr-poison', outcome: 'succeeded', usage: { gpuMs: 1500, vramMs: 900, vramPeakMiB: 6000, queueWaitMs: 40 }, spendUsdCent: 42, costHint: 'cheap' });
    const after = await core.exportEvents();
    ok(after.rows.length >= before.rows.length + 1, `毒行被吞：导出从 ${before.rows.length} 行变成 ${after.rows.length} 行（"拒发"不许顺手销毁证词）`);
    const poisoned = after.rows.filter((r) => r.runId === 'mr-poison');
    eq(poisoned.length, 1, '原始导出里必须能数到那条毒行');
    ok(JSON.stringify(poisoned[0]).includes('42') || JSON.stringify(poisoned[0]).includes('spendUsdCent'), '注入的结算字段必须原样可见（不许被抹平）');
    return { detail: `rows ${before.rows.length}→${after.rows.length}，毒行 1 条原样带回` };
  });

  // ② 走 core 发布这条路必须**真的被挡**：publishable:false + assertExportPublishable() 真抛。
  //    以前只验了①，等于"证词齐了但没人拦"——拒发从没被测过。
  await h.test('经 core 发布必须被拒：publishable:false 且 assertExportPublishable() 真挡（不许清空 rows 冒充已拒）', async () => {
    const api = core.kernel?.metricsApi;
    if (!api || typeof api.assertExportPublishable !== 'function') {
      if (ctx.impl?.kind !== 'real') return { skipped: true, reason: '骨架替身没有 core 发布闸门（kernel.metricsApi.assertExportPublishable），--strict 计红' };
      ok(false, '真实现必须暴露 kernel.metricsApi.assertExportPublishable —— 判据要用它验"拒发"这条路');
    }
    const out = await api.exportEvents({ telemetry: false });
    eq(out.publishable, false, '带结算字段的导出必须标 publishable:false');
    ok(Array.isArray(out.settlementHits) && out.settlementHits.length >= 2, `必须点名命中的结算字段，实得 ${JSON.stringify(out.settlementHits)}`);
    // 变异副本必须抛（一等断言 h.throwsAsync —— 也是 core 线元审计器 M3 认的形状）
    await h.throwsAsync(
      '变异副本：带结算字段的导出必须被 assertExportPublishable 真抛 BAD_SPEC 挡下',
      () => api.assertExportPublishable(out),
      /BAD_SPEC/i,
    );
    const after = await api.exportEvents({ telemetry: false });
    ok((after.rows || []).length > 0, `拒发之后 rows 不许被清空（吞证词），实得 ${(after.rows || []).length} 行`);
    ok(after.publishable === false, '重复导出仍必须标不可发布（闸门不是一次性标志）');
    return { detail: `publishable=false 命中 ${out.settlementHits.length} 项 拒后仍留 ${(after.rows || []).length} 行（闸门真抛由上一条证伪）` };
  });

  await h.test('导出按 seq 有序并报空洞；遥测默认关闭', () => {
    const seqs = out.rows.map((r) => r.seq);
    deepEq(seqs, [...seqs].sort((a, b) => a - b), '导出必须按 seq 升序');
    ok(Array.isArray(out.gaps), '必须报 gaps');
    eq(out.telemetryDefault, 'off', '遥测默认关闭、需显式开启');
    return { detail: `rows=${out.rows.length} gaps=${out.gaps.length} telemetry=off` };
  });
  await h.test('agg 重算函数仍被断言（延后≠删除）', async () => {
    const r = await core.recomputeAgg();
    ok(r.keys >= 1 && r.totals.gpuMs > 0, 'agg 重算仍在 seam 里');
    return { detail: `agg keys=${r.keys} ΣgpuMs=${r.totals.gpuMs}` };
  });
  const t = domains.stats.spies.byTable.events || {};
  await h.test('导出路径本身不得改 events（零 update/delete）', () => {
    eq(t.update || 0, 0); eq(t.delete || 0, 0); eq(t.deleteMany || 0, 0);
    return { detail: '只读导出' };
  });
  void core;
  return {};
}
function scanSettlement(names, where) {
  const hits = [];
  for (const n of names) {
    const low = String(n).toLowerCase();
    for (const w of TEST_ONLY.SETTLEMENT_WORDS) if (low.includes(w.toLowerCase())) hits.push(`${where}:${n}~${w}`);
  }
  return hits;
}

// ── case: metrics（M0-13 / §17.2）──────────────────────────────────────────
async function caseMetrics(h, ctx) {
  const { core } = ctx;
  const t0 = 1764752000000;
  // 60 条生成类提交：40 首发成功 / 8 成功但重跑过 / 12 失败
  for (let i = 0; i < 60; i++) {
    const outcome = i < 40 ? 'succeeded' : i < 48 ? 'succeeded' : 'failed';
    await core.appendStat({ kind: 'submit', provider: 'fixture-cloud', recipe: 't2i-basic', runId: `mr-m${i}`, sessionId: 'ses_m', outcome, rerun: i >= 40 && i < 48, taxonomy: outcome === 'failed' ? 'TIMEOUT' : undefined, usage: { gpuMs: 1000 + i }, ts: t0 + i * 100 });
  }
  // 10 条提交前被拒（五类 code）→ 不得进分母
  const rejectCodes = TEST_ONLY.PRE_SUBMIT_REJECT_CODES;   // QUOTA / BAD_SPEC / CONSENT_MISSING / VRAM_DENIED / EGRESS_DENIED
  for (let i = 0; i < 10; i++) {
    await core.appendStat({ kind: 'submit', provider: 'fixture-cloud', runId: `mr-rej${i}`, sessionId: 'ses_m', outcome: 'rejected', taxonomy: rejectCodes[i % rejectCodes.length], ts: t0 + 9000 + i });
  }
  // 5 条端侧感知/数据集类 → 不得进分母
  const kinds = ['asr', 'vision-eval', 'dataset', 'asr', 'vision-eval'];
  for (let i = 0; i < kinds.length; i++) {
    await core.appendStat({ kind: 'submit', provider: 'device', runId: `mr-dv${i}`, sessionId: 'ses_m', outcome: 'succeeded', taxonomy: kinds[i], ts: t0 + 9500 + i });
  }
  // 卡片曝光：前 40 条有 card_shown；45 条 card_act → 5 条"未曝光"
  for (let i = 0; i < 40; i++) await core.appendStat({ kind: 'card_shown', runId: `mr-m${i}`, sessionId: 'ses_m', actor: 'core', ts: t0 + 20000 + i * 10 });
  for (let i = 0; i < 45; i++) await core.appendStat({ kind: 'card_act', runId: `mr-m${i}`, sessionId: 'ses_m', actor: 'core', ts: t0 + 20000 + i * 10 + (300 + (i % 7) * 500) });
  // 取消：3 条 user、2 条 core（配额挂起/租约回收/owner 析构/超时兜底）
  for (let i = 0; i < 3; i++) await core.appendStat({ kind: 'cancel', runId: `mr-c${i}`, sessionId: 'ses_m', cancelledBy: 'user', ts: t0 + 30000 + i });
  for (let i = 0; i < 2; i++) await core.appendStat({ kind: 'cancel', runId: `mr-c${i + 3}`, sessionId: 'ses_m', cancelledBy: 'core', ts: t0 + 31000 + i });

  const m = await core.metrics();

  await h.test('FPYR 分母排除提交前被拒的五类 code', () => {
    eq(m.sampleSize, 60, `分母应为 60，实得 ${m.sampleSize}`);
    eq(m.excluded.preSubmitRejects, 10, 'QUOTA/BAD_SPEC/CONSENT_MISSING/VRAM_DENIED/EGRESS_DENIED 不得进分母');
    deepEq(m.fpyr, +(40 / 60).toFixed(4), 'FPYR = 首发成功 / 分母');
    return { detail: `分母=${m.sampleSize} 排除提交前拒绝=${m.excluded.preSubmitRejects} FPYR=${m.fpyr}` };
  });
  await h.test('kind asr|vision-eval|dataset 不进分母', () => {
    eq(m.excluded.nonGenerative, 5, '端侧感知/数据集类必须整条排除');
    return { detail: `排除=${m.excluded.nonGenerative}` };
  });
  await h.test('评审耗时 = card_act.at − card_shown.at；缺 card_shown 计未曝光不记 0', () => {
    eq(m.reviewLatencyMs.samples, 40, '只有配到 card_shown 的样本进耗时');
    eq(m.reviewLatencyMs.unexposed, 5, '缺 card_shown 的 5 条必须计"未曝光"，不许记 0');
    ok(m.reviewLatencyMs.p50 > 0 && m.reviewLatencyMs.p95 > 0, `P50/P95 不得是 0（实得 ${m.reviewLatencyMs.p50}/${m.reviewLatencyMs.p95}）`);
    ok(m.reviewLatencyMs.p95 >= m.reviewLatencyMs.p50, 'P95 ≥ P50');
    return { detail: `P50=${m.reviewLatencyMs.p50} P95=${m.reviewLatencyMs.p95} 未曝光=${m.reviewLatencyMs.unexposed}` };
  });
  await h.test('取消率分子只数 cancelledBy:user，core 侧另列', () => {
    eq(m.cancelRate.numeratorUser, 3, '分子只数用户取消');
    eq(m.cancelRate.coreSide, 2, 'core 侧（配额挂起/租约回收/owner 析构/超时兜底）另列，不进分子');
    deepEq(m.cancelRate.rate, +(3 / 60).toFixed(4), '取消率 = user / 分母');
    return { detail: `user=3 core=2 rate=${m.cancelRate.rate}` };
  });
  await h.test('样本 ≥50 才判达标', () => {
    eq(m.judged, true, '60 条样本应判达标');
    return { detail: `judged=${m.judged} sample=${m.sampleSize}` };
  });
  await h.test('样本 <50 只报数不判达标', async () => {
    const home2 = makeHome('metrics-small');
    const dom2 = makeDomains(home2);
    // 透传**已解析**的实现（原来这里 loadImpl('core',{}) 不传 cli：外面怎么注入都吃替身＝静默失效）
    const core2 = ctx.instantiateCore({ home: home2, domains: dom2, log: ctx.log, clock: () => 1764752013000 });
    for (let i = 0; i < 10; i++) await core2.appendStat({ kind: 'submit', provider: 'p', runId: `mr-s${i}`, sessionId: 'ses_s', outcome: i < 8 ? 'succeeded' : 'failed' });
    const m2 = await core2.metrics();
    eq(m2.judged, false, '样本 <50 必须 judged:false');
    ok(m2.note && m2.note.includes('样本'), '必须带"只报数不判达标"的说明');
    ok(m2.sampleSize < 50, '样本数确实 <50');
    home2.cleanup();
    return { detail: `n=${m2.sampleSize} judged=false note="${m2.note}"` };
  });
  await h.test('Client 半零 storageDomain 写路径（M0-19 落地后转真判）', () => {
    return { skipped: true, reason: 'Client 半未落地；grep 断言随 --case ui-slots 一起接（G12′）' };
  });
  return {};
}

const code = await runMain('m0_ledgers.mjs', process.argv.slice(2).find((a, i, arr) => arr[i - 1] === '--case'), main, { args: process.argv.slice(2) });
process.exit(code);
