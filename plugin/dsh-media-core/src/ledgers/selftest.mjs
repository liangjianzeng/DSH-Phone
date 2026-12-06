#!/usr/bin/env node
// 两本账自检（不进 CI 门禁，但是**真实现的自证**）
// ────────────────────────────────────────────────────────────────────────────
// 为什么自带一份而不是只跑 `tools/accept/m0_ledgers.mjs`：
//   1. 被测物反过来 import 判据脚本 ＝ 循环依赖（宿主里没有 tools/accept）；本文件只装
import { readFileSync, readdirSync } from 'node:fs';
import { FAILURE_CODES, ATTEST_VERDICTS, ATTEST_NOTES, FLEET_CODES } from './vocab.mjs';
const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o ?? {}, k);
//      一份**宿主同签名的 KvTable 替身**，证明账本对宿主签名成立、与验收基座解耦。
//   2. 有几条判据 harness 只在 m0_core（M0-16）名下判：缓存回放不算生成、producer 轴
//      必填集、占位值零命中、15 个 kind 之外的 usage 占位 —— 我负责的实现要能自证。
//
// 用法：node dsh-media-core/src/ledgers/selftest.mjs      # 全绿 exit 0，任一条红 exit 1
//       node dsh-media-core/src/ledgers/selftest.mjs --grep append
'use strict';
import assert from 'node:assert/strict';

const CLOCK = () => 1764752013000;

// ── 宿主同签名的 KvTable 替身（含两个坑：无 append 原语、update 要求 key 已存在）──
function makeStore() {
  const files = new Map();
  const spies = { byTable: {} };
  const touch = (t, op) => {
    spies.byTable[t] = spies.byTable[t] || { put: 0, update: 0, delete: 0, deleteMany: 0 };
    spies.byTable[t][op] = (spies.byTable[t][op] || 0) + 1;
  };
  const read = (t) => JSON.parse(JSON.stringify(files.get(t) || {}));
  let crashAfter = null;   // 崩溃注入：第 n 次写盘后"掉电"（抛特殊错误，模拟半路被 SIGKILL）
  let writes = 0;
  const write = (t, obj) => {
    files.set(t, JSON.parse(JSON.stringify(obj)));
    writes++;
    if (crashAfter && writes >= crashAfter) {
      const e = new Error('POWER_LOST');
      e.code = 'POWER_LOST';
      throw e;
    }
  };
  return {
    spies,
    openDomain({ tables = [] } = {}) {
      const table = (name) => {
        if (name === '__global') throw new Error('global 请用 domain.global');
        if (!tables.includes(name)) throw new Error(`未知表 ${name}`);
        return {
          name,
          async put(key, value) {
            if (typeof key !== 'string' || !key) throw new Error('key 必须是非空字符串');
            if (value === null || value === undefined) throw new Error('value 不能是 null/undefined');
            const t = read(name); const created = !(key in t); t[key] = value; write(name, t); touch(name, 'put');
            return { key, created };
          },
          async get(key) { return read(name)[key] ?? null; },
          async keys() { return Object.keys(read(name)); },
          async entries() { return Object.entries(read(name)); },
          async size() { return Object.keys(read(name)).length; },
          async update(key, patch) {
            const t = read(name);
            if (!(key in t)) throw new Error(`update 要求 key 已存在（宿主同规则）：${name}/${key}`);
            t[key] = typeof patch === 'function' ? patch(t[key]) : { ...t[key], ...patch };
            write(name, t); touch(name, 'update');
            return t[key];
          },
          async delete(key) { const t = read(name); const had = key in t; delete t[key]; write(name, t); touch(name, 'delete'); return had; },
          async deleteMany(keys) { const t = read(name); let n = 0; for (const k of keys) if (k in t) { delete t[k]; n++; } write(name, t); touch(name, 'deleteMany'); return n; },
        };
      };
      return {
        table,
        global: {
          async get() { return read('__global'); },
          async set(v) { write('__global', v); return v; },
        },
        layout: 'per-record',
      };
    },
    /** 崩溃注入：从现在起第 n 次写盘后掉电。 */
    armCrash(n) { writes = 0; crashAfter = n; },
    disarmCrash() { crashAfter = null; },
  };
}

const results = [];
async function test(name, fn) {
  const filter = (process.argv.find((a) => a.startsWith('--grep=')) || '').split('=')[1];
  if (filter && !name.includes(filter)) return;
  try {
    const detail = await fn();
    results.push({ name, ok: true, detail: detail && detail.detail });
    process.stdout.write(`ok   ${name}${detail && detail.detail ? '  — ' + detail.detail : ''}\n`);
  } catch (e) {
    results.push({ name, ok: false, detail: String(e && e.message || e) });
    process.stdout.write(`FAIL ${name}  — ${String(e && e.message || e)}\n`);
  }
}
async function throwsCode(fn, code) {
  let e = null;
  try { await fn(); } catch (x) { e = x; }
  assert.ok(e, `期望抛 code=${code}，实际没抛`);
  assert.equal(e.code, code, `期望 code=${code}，实得 ${e.code}（${e.message}）`);
  return e;
}

function boot() {
  const store = makeStore();
  const domains = {
    runs: store.openDomain({ tables: ['runs', 'archive'] }),
    stats: store.openDomain({ tables: ['events', 'agg'] }),
  };
  return { store, domains };
}

// 跨侧一致性扫描域的文件数下限（tools/accept 下的 mjs 实测 30+，留一半余量；下限本身可被反证）。
const MIN_DOMAIN_FILES = 20;

/**
 * 找出"挂了豁免但扫描域里已经不存在"的哑豁免（**纯函数 ⇒ 可被反证夹具喂样本**）。
 * 域为空时一律抛 ⇒ 上层按红处理：域空 ⇒ 每个豁免都"看似在用"，静默通过等于把闸门拆了。
 * @param {Record<string,string>} ns 豁免清单（符号 → 一句话理由）
 * @param {Map<string,Set<string>>} seen 扫描域内实际出现的 code/verdict 字面量
 * @returns {string[]} 需要删掉的条目（含没写理由的）
 */
function staleExemptions(ns, seen) {
  if (!seen || seen.size === 0) throw new Error('扫描域为空：无法判定豁免是否过期（判红，不静默通过）');
  return Object.entries(ns)
    .filter(([sym, why]) => !seen.has(sym) || !why || String(why).trim().length < 8)
    .map(([sym]) => sym);
}

/**
 * 撤单 outcome 的静态体检（**纯函数**：喂 [{f,src}] 就出结论，反证可以喂合成样本，
 * 不必为了证明检查会响而去改别人名下的文件）。
 * @param {Array<{f:string,src:string}>} sources 提供方（providers）源码
 * @param {{minFiles?:number}} [opts] 扫描域下限（域被掏空 ⇒ 必须响，不能"没扫到就算过"）
 * @returns {{problems:string[], scanned:number}}
 */
function auditQueueDeleteOutcomes(sources, { minFiles = 2 } = {}) {
  const problems = [];
  const files = Array.isArray(sources) ? sources : [];
  if (files.length < minFiles) {
    problems.push(`扫描域只有 ${files.length} 个 provider 文件（下限 ${minFiles}）⇒ 本条机检已哑，outcome 有没有被真写无人能证`);
    return { problems, scanned: files.length };
  }
  const flat = files.map((x) => x.src).join('\n').replace(/\s+/g, ' ');
  for (const val of ['applied', 'applied_by_approval', 'denied']) {
    if (!flat.includes(`outcome: '${val}'`)) problems.push(`outcome '${val}' 没有任何写入处 = 表里的死词（用起来，或从组里撤掉）`);
  }
  if (!/rule: 'queue_delete_self'/.test(flat)) problems.push("统计口径 rule:'queue_delete_self' 不见了 ⇒ 免审批通路不可统计 = 没治理");
  // 两条通路必须同时存在：少一个就是"合并成一坨"（lead 2026-12-04：合并后治理数不出来）
  const hasSelf = flat.includes(`outcome: 'applied'`);
  const hasApproval = flat.includes(`outcome: 'applied_by_approval'`);
  if (hasSelf !== hasApproval) problems.push('免审批自撤与审批放行两条通路只剩一条 ⇒ 疑似被合并（数不出免审批通路被走几次）');
  for (const x of files) {
    const hit = x.src.split('\n').find((l) => /applied_by_self_proof/.test(l) && !/撤回|反向机判|不许|裁决/.test(l));
    if (hit) problems.push(`${x.f}: 出现已撤回的词 applied_by_self_proof（${hit.trim().slice(0, 60)}）`);
  }
  return { problems, scanned: files.length };
}

/** 读盘读 JSON（夹具一律现场读，读不到就抛 ⇒ 绝不允许"夹具不见了就算过"）。 */
function readJson(rel) {
  return JSON.parse(readFileSync(new URL(rel, import.meta.url), 'utf8'));
}

function null_undefined_sentinel() { return null; }

async function main() {
  const { createLedgers } = await import('./index.mjs');
  const { validateForProducer } = await import('./validate.mjs');
  const { PHYSICAL_COLUMNS, STAT_KINDS, USAGE_FIELDS, CACHE_REPLAY_RULE } = await import('./vocab.mjs');

  // ── A. media_stats：append-only 是真约定 ────────────────────────────────
  await test('append：并发 200 条 → seq 1..200 无重复、零填充字典序==写入序', async () => {
    const { domains } = boot();
    const L = createLedgers({ domains, clock: CLOCK });
    const recs = await Promise.all(Array.from({ length: 200 }, (_, i) => L.appendStat({ kind: 'submit', provider: `p${i % 3}`, usage: { gpuMs: 1000 + i }, ts: 1764752000000 + i })));
    assert.equal(new Set(recs.map((r) => r.seq)).size, 200);
    assert.deepEqual(recs.map((r) => r.seq), Array.from({ length: 200 }, (_, i) => i + 1));
    const keys = (await domains.stats.table('events').keys()).sort();
    assert.equal(keys[0], 'e000000000001');
    assert.equal(keys.at(-1), 'e000000000200');
    assert.deepEqual(keys, [...keys].sort());
    return { detail: 'seq 1..200' };
  });

  await test('append：events 表零 update / delete / deleteMany（spy）', async () => {
    const { domains, store } = boot();
    const L = createLedgers({ domains, clock: CLOCK });
    for (let i = 0; i < 5; i++) await L.appendStat({ kind: 'start', runId: 'mr-1' });
    const t = store.spies.byTable.events || {};
    assert.equal(t.update || 0, 0); assert.equal(t.delete || 0, 0); assert.equal(t.deleteMany || 0, 0);
    assert.ok((t.put || 0) >= 5, `put=${t.put}`);
    return { detail: `put=${t.put} update/delete/deleteMany=0` };
  });

  await test('崩溃注入：global 先推进、put 未落盘 → 只留空洞不留重复；heal 后继续追加', async () => {
    const { store, domains } = boot();
    const L = createLedgers({ domains, clock: CLOCK });
    for (let i = 0; i < 5; i++) await L.appendStat({ kind: 'submit', provider: 'p' });
    store.armCrash(1);                                    // 下一次写盘（= global.set）之后掉电
    let crashed = null;
    try { await L.appendStat({ kind: 'submit', provider: 'p' }); } catch (e) { crashed = e; }
    store.disarmCrash();
    assert.equal(crashed && crashed.code, 'POWER_LOST', '崩溃注入必须真打在两次落盘之间');
    const healed = await L.heal();
    const g = await domains.stats.global.get();
    const keys = (await domains.stats.table('events').keys()).sort();
    const nums = keys.map((k) => Number(k.slice(1)));
    assert.equal(new Set(nums).size, nums.length, '崩溃后不得出现重复 seq');
    assert.ok(nums.every((n) => n <= g.seq), '盘上不得有超出 global.seq 的 seq');
    assert.ok(g.seq > nums.length, `global.seq=${g.seq} > 落盘 ${nums.length} → 缺口＝空洞`);
    assert.ok(healed.seq >= g.seq, 'boot 自愈：global.seq = max(现存 keys)');
    const next = await L.appendStat({ kind: 'settle', provider: 'p' });
    assert.ok(next.seq > g.seq, `新 seq ${next.seq} 必须 > ${g.seq}（与空洞共存，不撞历史）`);
    const { missing } = await L.gaps();
    assert.ok(Array.isArray(missing) && missing.length >= 1, '读侧必须报空洞');
    return { detail: `global.seq=${g.seq} 落盘=${nums.length} 空洞=${g.seq - nums.length} 无重复` };
  });

  await test('append：kind 越出 15 项枚举 → BAD_SPEC；15 项全部可写', async () => {
    const { domains } = boot();
    const L = createLedgers({ domains, clock: CLOCK });
    await throwsCode(() => L.appendStat({ kind: 'nope' }), 'BAD_SPEC');
    await throwsCode(() => L.appendStat({}), 'BAD_SPEC');
    const written = [];
    for (const kind of STAT_KINDS) written.push(await L.appendStat({ kind, actor: 'core', runId: 'mr-k' }));
    assert.deepEqual(written.map((w) => w.kind), STAT_KINDS);
    return { detail: `${STAT_KINDS.length}/15 可写` };
  });

  await test('append：usage 里 0 占位（非 measured）→ BAD_SPEC；measured 的 0 是事实', async () => {
    const { domains } = boot();
    const L = createLedgers({ domains, clock: CLOCK });
    await throwsCode(() => L.appendStat({ kind: 'settle', usage: { gpuMs: 0 } }), 'BAD_SPEC');
    await throwsCode(() => L.appendStat({ kind: 'settle', usage: { gpuMs: '' } }), 'BAD_SPEC');
    const ok = await L.appendStat({ kind: 'settle', usage: { gpuMs: 0, source: { gpuMs: 'measured' } } });
    assert.equal(ok.usage.gpuMs, 0);
    const nul = await L.appendStat({ kind: 'settle', usage: { gpuMs: null, source: { gpuMs: null } } });
    assert.equal(nul.usage.gpuMs, null);
    return { detail: '未知=null 放行，0 冒充未知拒' };
  });

  await test('agg：Σevents == agg、重算幂等、derived:true', async () => {
    const { domains } = boot();
    const L = createLedgers({ domains, clock: CLOCK });
    for (let i = 0; i < 9; i++) await L.appendStat({ kind: i % 2 ? 'settle' : 'submit', provider: `p${i % 2}`, recipe: 't2i-basic', scene: 'cat', usage: { gpuMs: 100 + i, vramMs: 10, queueWaitMs: 1 }, rerun: i === 3, outcome: i === 8 ? 'failed' : 'succeeded', taxonomy: i === 8 ? 'TIMEOUT' : undefined });
    const rows = (await domains.stats.table('events').entries()).map(([, e]) => e);
    const sum = rows.reduce((s, e) => s + (e.usage?.gpuMs || 0), 0);
    const r = await L.recomputeAgg();
    assert.equal(r.totals.gpuMs, sum);
    assert.equal(r.totals.count, rows.length);
    const again = await L.recomputeAgg();
    assert.deepEqual(again, r, '重算必须幂等（events 才是唯一真相）');
    const aggRows = (await domains.stats.table('agg').entries()).map(([, v]) => v);
    assert.ok(aggRows.every((a) => a.derived === true), 'agg 必须标 derived:true');
    return { detail: `ΣgpuMs=${sum} count=${rows.length} keys=${r.keys}` };
  });

  await test('导出面：列名全在物理量白名单、遥测默认关闭、报空洞；结算字段能被词表机检抓到', async () => {
    const { domains } = boot();
    const L = createLedgers({ domains, clock: CLOCK });
    for (let i = 0; i < 6; i++) await L.appendStat({ kind: 'settle', provider: 'c', usage: { gpuMs: 10 }, outcome: 'succeeded' });
    const out = await L.exportEvents();
    assert.deepEqual(out.columns, [...PHYSICAL_COLUMNS]);
    assert.deepEqual(out.columns.filter((c) => !PHYSICAL_COLUMNS.includes(c)), []);
    assert.equal(out.telemetryDefault, 'off');
    assert.ok(Array.isArray(out.gaps));
    const seqs = out.rows.map((r) => r.seq);
    assert.deepEqual(seqs, [...seqs].sort((a, b) => a - b));
    await L.appendStat({ kind: 'settle', spendUsdCent: 100, costHint: 'cheap' });
    const poisoned = await L.exportEvents();
    const keys = new Set(); for (const r of poisoned.rows) for (const k of Object.keys(r)) keys.add(k);
    const hits = poisoned.settlementHits.map((h) => h);
    assert.ok(hits.length >= 2, `词表机检没抓到注入的结算字段（空跑）：${hits}`);
    assert.ok(hits.some((h) => h.includes('spendUsdCent')) && hits.some((h) => h.includes('costHint')));
    return { detail: `抓到 ${hits.join(', ')}` };
  });

  // ── B. media_runs ───────────────────────────────────────────────────────
  const baseRun = (over = {}) => ({
    runId: 'mr-a1', owner: 'ses_1', sessionId: 'ses_1', turn: 1, provider: 'fake', service: 'svc',
    endpoint: 'http://127.0.0.1:8188', idemKey: 'idem-a', attempt: 1, dispatch: 'queued',
    externalId: 'prompt-A-0001', externalIdKind: 'prompt_id', state: 'running',
    refPaths: [{ path: '/engine/outputs/a_0001.png', expiresAt: 1764772001000, engine: 'comfyui' }],
    artifacts: [], recovery: { restartCount: 0 }, createdAt: 1764752001000, updatedAt: 1764752002000, ...over,
  });

  await test("putRun：缺 owner/endpoint/idemKey → BAD_SPEC；空串占位 → 拒", async () => {
    const { domains } = boot();
    const L = createLedgers({ domains, clock: CLOCK });
    for (const f of ['owner', 'endpoint', 'idemKey']) {
      const r = baseRun(); delete r[f];
      const e = await throwsCode(() => L.putRun(r), 'BAD_SPEC');
      assert.ok(e.reasons.some((x) => x === `missing:${f}`), `理由要点名 ${f}：${e.reasons}`);
    }
    const e = await throwsCode(() => L.putRun(baseRun({ endpoint: '' })), 'BAD_SPEC');
    assert.ok(e.reasons.some((x) => x.startsWith('PLACEHOLDER_EMPTY')), e.reasons.join(','));
    await throwsCode(() => L.putRun(baseRun({ state: 'half_done' })), 'BAD_SPEC');
    await throwsCode(() => L.putRun(baseRun({ refPaths: [{ path: '/x' }] })), 'BAD_SPEC');
    return { detail: '必填 + 枚举 + 占位三关都判' };
  });

  await test('状态机：queued→succeeded 跳步拒；externalId 二次改值拒', async () => {
    const { domains } = boot();
    const L = createLedgers({ domains, clock: CLOCK });
    await L.putRun(baseRun({ state: 'queued', externalId: null, externalIdKind: 'none' }));
    await throwsCode(() => L.transition('mr-a1', 'succeeded'), 'BAD_SPEC');
    await L.transition('mr-a1', 'submitted');
    await L.transition('mr-a1', 'running');
    const r = await L.attachExternalId('mr-a1', 'prompt-A-0001', 'prompt_id');
    assert.equal(r.externalId, 'prompt-A-0001');
    await throwsCode(() => L.attachExternalId('mr-a1', 'prompt-B', 'prompt_id'), 'BAD_SPEC');
    return { detail: '跳步与换号都被拒' };
  });

  await test('refPaths：provider 只报 path，expiresAt 由 core 按 ttlMs 算（先落表再提交）', async () => {
    const { domains } = boot();
    const L = createLedgers({ domains, clock: CLOCK });
    await L.putRun(baseRun({ refPaths: [] }));
    const r = await L.registerRefPaths('mr-a1', [{ path: '/engine/uploads/me.png', engine: 'comfyui' }], { ttlMs: 72 * 3600 * 1000 });
    assert.equal(r.refPaths.length, 1);
    assert.equal(r.refPaths[0].expiresAt, CLOCK() + 72 * 3600 * 1000);
    const again = await L.registerRefPaths('mr-a1', [{ path: '/engine/uploads/me.png', engine: 'comfyui' }]);
    assert.equal(again.refPaths.length, 1, '重复登记必须幂等');
    return { detail: `expiresAt=${r.refPaths[0].expiresAt}` };
  });

  await test('reconcileRuns：未知态→orphan_suspect 且 externalId/endpoint/refPaths 不丢、restartCount 递增、写 egress 审计、lastReconcileAt 落账', async () => {
    const { domains } = boot();
    const L = createLedgers({ domains, clock: CLOCK });
    await L.putRun(baseRun({ runId: 'mr-run-a' }));
    await L.putRun(baseRun({ runId: 'mr-run-b', state: 'queued', externalId: 'prompt-B-0002' }));
    await L.putRun(baseRun({ runId: 'mr-run-c', state: 'succeeded', owner: 'ses_other', artifacts: ['sha256:cc'] }));
    const out = await L.reconcileRuns({ probe: () => ({ reachable: false, externalKnown: false }) });
    assert.ok(out.orphan_suspect.includes('mr-run-a') && out.orphan_suspect.includes('mr-run-b'));
    assert.ok(!out.orphan_suspect.includes('mr-run-c') && !out.recovered.includes('mr-run-c'), '终态不得被 reconcile');
    const a = await L.getRun('mr-run-a');
    assert.equal(a.state, 'orphan_suspect');
    assert.equal(a.externalId, 'prompt-A-0001', 'orphan_suspect 不得抹掉 externalId');
    assert.equal(a.endpoint, 'http://127.0.0.1:8188');
    assert.equal(a.refPaths.length, 1, 'refPaths 是 TTL 清扫器的唯一依据，不许丢');
    assert.equal(a.recovery.restartCount, 1);
    assert.deepEqual(out.lostFields, []);
    const g = await domains.runs.global.get();
    assert.ok(g.lastReconcileAt > 0);
    const events = (await domains.stats.table('events').entries()).map(([, e]) => e);
    assert.ok(events.some((e) => e.kind === 'egress' && e.runId === 'mr-run-a' && e.rule === 'boot_reconcile'), 'orphan 必须留审计，不许静默');
    const c = await L.getRun('mr-run-c');
    assert.deepEqual(c.artifacts, ['sha256:cc']);
    return { detail: `orphan=${out.orphan_suspect.length} 审计=${events.length}` };
  });

  await test('reconcileRuns：远端还认得的回到真值（不瞎标 orphan）', async () => {
    const { domains } = boot();
    const L = createLedgers({ domains, clock: CLOCK });
    await L.putRun(baseRun({ runId: 'mr-run-b', state: 'queued', externalId: 'prompt-B-0002' }));
    const out = await L.reconcileRuns({ probe: (r) => ({ reachable: true, externalKnown: true, state: r.runId === 'mr-run-b' ? 'cancelled' : 'running' }) });
    assert.ok(out.recovered.includes('mr-run-b'));
    assert.equal((await L.getRun('mr-run-b')).state, 'cancelled');
    return { detail: `recovered=${out.recovered}` };
  });

  // ── C. 诚实产物：全节点缓存命中不算一次生成 ─────────────────────────────
  const cacheCommit = (over = {}) => ({ nodeIds: ['1', '2', '3'], executionCached: ['1', '2', '3'], cachedNodes: ['1', '2', '3'], artifacts: ['sha256:aa'], usage: { gpuMs: 9000, vramMs: 9500, vramPeakMiB: 7807, queueWaitMs: 200 }, usageSource: { gpuMs: 'measured', vramMs: 'measured', vramPeakMiB: 'measured', queueWaitMs: 'reported' }, ...over });

  await test('缓存回放：counted:false / state 不进 succeeded / 不计 usage / 不落资产 / 只写 settle{CACHE_REPLAY}', async () => {
    const { domains } = boot();
    const L = createLedgers({ domains, clock: CLOCK });
    await L.putRun(baseRun({ state: 'running' }));
    await L.appendStat({ kind: 'submit', runId: 'mr-a1', provider: 'fake', outcome: 'succeeded', usage: { gpuMs: 9000 } });
    const r = await L.commitGeneration('mr-a1', cacheCommit());
    assert.equal(r.counted, false);
    assert.equal(r.rule, CACHE_REPLAY_RULE);
    assert.equal(r.assets, 'refused', '缓存回放不得落资产');
    const run = await L.getRun('mr-a1');
    assert.notEqual(run.state, 'succeeded', 'state 不进 succeeded');
    assert.ok(!run.usage || USAGE_FIELDS.every((f) => run.usage[f] == null), '不计 usage');
    const settles = (await domains.stats.table('events').entries()).map(([, e]) => e).filter((e) => e.kind === 'settle');
    assert.equal(settles.length, 1);
    assert.equal(settles[0].rule, CACHE_REPLAY_RULE);
    assert.ok(USAGE_FIELDS.every((f) => settles[0].usage[f] === null), '回放事件的用量必须全 null（不是 0）');
    await throwsCode(() => L.assertCountableForPersist('mr-a1'), 'BAD_SPEC');
    const m = await L.metrics();
    assert.equal(m.excluded.cacheReplay, 1, '缓存回放不占 FPYR 分母');
    assert.equal(m.sampleSize, 0);
    return { detail: '只写 settle{rule}，四不进全中' };
  });

  await test('真生成：部分节点命中照样算一次；自报与 /history 不符 → truth.mismatch', async () => {
    const { domains } = boot();
    const L = createLedgers({ domains, clock: CLOCK });
    await L.putRun(baseRun({ state: 'running' }));
    const partial = await L.commitGeneration('mr-a1', cacheCommit({ executionCached: ['1', '2'] }));
    assert.equal(partial.counted, true);
    assert.equal(partial.assets, 'written');
    assert.equal((await L.getRun('mr-a1')).state, 'succeeded');
    await L.putRun(baseRun({ runId: 'mr-a2', state: 'running' }));
    const lie = await L.commitGeneration('mr-a2', cacheCommit({ cachedNodes: [] }));
    assert.equal(lie.counted, false, 'core 从 /history 看到全命中 → 仍按回放处理');
    assert.ok(lie.truthMismatch.length >= 1, 'provider 自报与实测不符必须记 mismatch');
    return { detail: `mismatch=${lie.truthMismatch.length}` };
  });

  // ── D. producer + required 矩阵 ─────────────────────────────────────────
  const baseManifest = () => JSON.parse(JSON.stringify({
    id: 'sha256:RECOMPUTED', kind: 'image', mime: 'image/png', bytes: 70,
    width: 1024, height: 576, durationMs: null, fps: null,
    reported: { bytes: 70, dims: { w: 1024, h: 576 }, duration: null },
    preview: { poster: null, thumbs: [], waveform: null },
    lineage: {
      jobId: 'media-1', sessionId: 'ses_1', turn: 1, toolCallId: 'tc_1', provider: 'cloud', service: 'svc',
      recipe: 't2i-basic', recipeSha16: 'ab12cd34ef56ab78', comfyCommit: 'n/a', customNodeVersions: null,
      graphHash: 'n/a', promptHash: 'n/a', model: 'fixture-image-1',
      modelSha: 'sha256:1111111111111111111111111111111111111111111111111111111111111111',
      seed: 20261203, params: { quality: 'high' }, parentAssets: [],
    },
    truth: { stub: false, placeholder: false, kindStub: false, degradation: [], degradationNotice: null, notes: [], mismatch: [] },
    compliance: {
      aiLabel: true, watermark: false, licenseModel: 'commercial-ok', licenseUsage: 'commercial-ok', music: [],
      consent: { granted: true, scope: ['store', 'render'], evidenceRef: 'cred:consent/1', grantedAt: 1764752001000, revokedAt: null },
      visibility: 'private', ttlMs: null, purgedAt: null,
    },
    evidence: { host: 'gx10', externalId: 'req-1', wallMs: 12345, warmMs: null, out: 'n/a', attestRef: 'docs/attest/x.json' },
    usage: { gpuMs: 9000, vramPeakMiB: 12288, vramMs: 9500, queueWaitMs: 200, source: { gpuMs: 'measured', vramPeakMiB: 'reported', vramMs: 'reported', queueWaitMs: 'measured' } },
    delivery: { publishedTo: null, publishedAt: null, aiLabeled: false, licenseCleared: false },
  }));

  await test('矩阵：正例通过；缺 R 字段 → BAD_SPEC 且点名；缺 consent → CONSENT_MISSING', async () => {
    assert.equal(validateForProducer(baseManifest(), { producer: 'core' }).ok, true, '正例必须过');
    const del = (m, p) => { const ks = p.split('.'); let c = m; for (const k of ks.slice(0, -1)) c = c[k]; delete c[ks.at(-1)]; return m; };
    for (const p of ['mime', 'width', 'lineage.toolCallId', 'lineage.recipeSha16', 'lineage.parentAssets', 'truth', 'usage', 'evidence', 'delivery']) {
      const r = validateForProducer(del(baseManifest(), p), { producer: 'core' });
      assert.equal(r.ok, false, `缺 ${p} 必须拒`);
      assert.equal(r.code, 'BAD_SPEC', `${p} 应归 BAD_SPEC，实得 ${r.code}`);
      assert.ok(r.reasons.some((x) => x.includes(p)), `${p} 的理由要点名：${r.reasons}`);
    }
    for (const p of ['compliance', 'compliance.consent']) {
      const r = validateForProducer(del(baseManifest(), p), { producer: 'core' });
      assert.equal(r.code, 'CONSENT_MISSING', `${p} 必须 fail-closed 归 CONSENT_MISSING，实得 ${r.code}`);
    }
    const ng = baseManifest(); ng.compliance.consent.granted = false;
    assert.equal(validateForProducer(ng, { producer: 'core' }).code, 'CONSENT_MISSING');
    return { detail: '9 条缺件 + 3 条 consent 全判' };
  });

  await test('矩阵：不同 producer 的必填集不同（core 自算块在申报面可缺）', async () => {
    const del = (o, p) => { const ks = p.split('.'); let c = o; for (const k of ks.slice(0, -1)) c = c?.[k]; if (c) delete c[ks.at(-1)]; };
    const declared = baseManifest();
    for (const p of ['bytes', 'id', 'width', 'height', 'durationMs', 'fps', 'preview', 'preview.poster', 'delivery', 'delivery.publishedTo', 'evidence', 'evidence.host', 'lineage.jobId', 'lineage.sessionId', 'lineage.graphHash']) del(declared, p);
    const r = validateForProducer(declared, { producer: 'provider' });
    assert.equal(r.ok, true, `申报面不该卡 core 自算的行：${r.reasons.join(', ')}`);
    const coreFace = validateForProducer(declared, { producer: 'core' });
    assert.equal(coreFace.ok, false, '同一份在落库面必须全量卡');
    const providerDuty = baseManifest(); providerDuty.lineage.modelSha = undefined; delete providerDuty.lineage.modelSha;
    const r2 = validateForProducer(providerDuty, { producer: 'provider' });
    assert.equal(r2.ok, false, 'modelSha 是 provider 申报义务，申报面就该卡');
    assert.ok(r2.reasons.some((x) => x.includes('lineage.modelSha')));
    return { detail: `申报面放过 core 自算 ${15} 行，落库面卡 ${coreFace.reasons.length} 条` };
  });

  await test('矩阵：占位值 0 / "" 与桩产物纪律', async () => {
    const m = baseManifest(); m.usage.gpuMs = 0; m.usage.source.gpuMs = 'reported';
    let r = validateForProducer(m, { producer: 'core' });
    assert.ok(!r.ok && r.reasons.some((x) => x.startsWith('PLACEHOLDER_ZERO:usage.gpuMs')), `0 冒充未知必须拒：${r.reasons}`);
    const m2 = baseManifest(); m2.usage.gpuMs = 0; m2.usage.source.gpuMs = 'measured';
    assert.equal(validateForProducer(m2, { producer: 'core' }).ok, true, 'measured 的 0 是事实，不是占位');
    const m3 = baseManifest(); m3.lineage.model = '';
    r = validateForProducer(m3, { producer: 'core' });
    assert.ok(r.reasons.some((x) => x.startsWith('PLACEHOLDER_EMPTY:lineage.model')), r.reasons.join(','));
    const m4 = baseManifest(); m4.delivery.publishedAt = 0; m4.delivery.publishedTo = '';
    assert.ok(validateForProducer(m4, { producer: 'core' }).reasons.some((x) => x.startsWith('PLACEHOLDER_ZERO:delivery.publishedAt')));
    const m5 = baseManifest(); m5.truth.stub = true; m5.kind = 'image-stub';
    assert.ok(validateForProducer(m5, { producer: 'core' }).reasons.includes('STUB_WITH_EVIDENCE'), '桩带 evidence＝造假');
    m5.evidence = null;
    assert.equal(validateForProducer(m5, { producer: 'core' }).ok, true, '桩自证（*-stub + evidence null）必须放行');
    const m6 = baseManifest(); m6.truth.stub = true;
    assert.ok(validateForProducer(m6, { producer: 'core' }).reasons.includes('STUB_KIND_NOT_MARKED'));
    const m7 = baseManifest(); m7.width = null; m7.height = null;
    assert.ok(validateForProducer(m7, { producer: 'core' }).reasons.includes('measured_null_without_notes'), 'null 实测必须留 notes');
    m7.truth.notes = ['NO_FFMPEG'];
    assert.equal(validateForProducer(m7, { producer: 'core' }).ok, true, 'null + notes 是合法降级');
    const m8 = baseManifest(); m8.compliance.licenseUsage = 'unknown';
    assert.equal(validateForProducer(m8, { producer: 'core' }).ok, true, 'unknown 是落库期合法值（publish 才 fail-closed，归 M0-17）');
    const m9 = baseManifest(); m9.compliance.licenseUsage = '免费';
    assert.ok(validateForProducer(m9, { producer: 'core' }).reasons.some((x) => x.startsWith('bad_enum:compliance.licenseUsage')));
    return { detail: '占位/桩/降级/枚举四组都判' };
  });

  // ── E. §17.2 三指标 ─────────────────────────────────────────────────────
  await test('metrics：分母排除五类提交前拒绝 + 端侧感知类；取消率只数 user；P50/P95>0；<50 不判达标', async () => {
    const { domains } = boot();
    const L = createLedgers({ domains, clock: () => Date.now() });
    const t0 = 1764752000000;
    for (let i = 0; i < 60; i++) {
      const outcome = i < 48 ? 'succeeded' : 'failed';
      await L.appendStat({ kind: 'submit', provider: 'c', recipe: 't2i-basic', runId: `mr-m${i}`, sessionId: 'ses_m', outcome, rerun: i >= 40 && i < 48, taxonomy: outcome === 'failed' ? 'TIMEOUT' : undefined, usage: { gpuMs: 1000 + i }, ts: t0 + i * 100 });
    }
    const codes = ['QUOTA', 'BAD_SPEC', 'CONSENT_MISSING', 'VRAM_DENIED', 'EGRESS_DENIED'];
    for (let i = 0; i < 10; i++) await L.appendStat({ kind: 'submit', runId: `mr-rej${i}`, sessionId: 'ses_m', outcome: 'rejected', taxonomy: codes[i % 5], ts: t0 + 9000 + i });
    for (const [i, tax] of ['asr', 'vision-eval', 'dataset', 'asr', 'vision-eval'].entries()) await L.appendStat({ kind: 'submit', provider: 'device', runId: `mr-dv${i}`, sessionId: 'ses_m', outcome: 'succeeded', taxonomy: tax, ts: t0 + 9500 + i });
    for (let i = 0; i < 40; i++) await L.appendStat({ kind: 'card_shown', runId: `mr-m${i}`, sessionId: 'ses_m', actor: 'core', ts: t0 + 20000 + i * 10 });
    for (let i = 0; i < 45; i++) await L.appendStat({ kind: 'card_act', runId: `mr-m${i}`, sessionId: 'ses_m', actor: 'core', ts: t0 + 20000 + i * 10 + (300 + (i % 7) * 500) });
    for (let i = 0; i < 3; i++) await L.appendStat({ kind: 'cancel', runId: `mr-c${i}`, sessionId: 'ses_m', cancelledBy: 'user', ts: t0 + 30000 + i });
    for (let i = 0; i < 2; i++) await L.appendStat({ kind: 'cancel', runId: `mr-c${i + 3}`, sessionId: 'ses_m', cancelledBy: 'core', ts: t0 + 31000 + i });
    const m = await L.metrics();
    assert.equal(m.sampleSize, 60);
    assert.equal(m.excluded.preSubmitRejects, 10);
    assert.equal(m.excluded.nonGenerative, 5);
    assert.equal(m.fpyr, +(40 / 60).toFixed(4));
    assert.equal(m.reviewLatencyMs.samples, 40);
    assert.equal(m.reviewLatencyMs.unexposed, 5, '缺 card_shown 计未曝光，不许记 0');
    assert.ok(m.reviewLatencyMs.p50 > 0 && m.reviewLatencyMs.p95 >= m.reviewLatencyMs.p50);
    assert.equal(m.cancelRate.numeratorUser, 3);
    assert.equal(m.cancelRate.coreSide, 2);
    assert.deepEqual(m.cancelRate.rate, +(3 / 60).toFixed(4));
    assert.equal(m.judged, true);

    const small = createLedgers({ domains: { runs: makeStore().openDomain({ tables: ['runs', 'archive'] }), stats: makeStore().openDomain({ tables: ['events', 'agg'] }) }, clock: CLOCK });
    for (let i = 0; i < 10; i++) await small.appendStat({ kind: 'submit', provider: 'p', runId: `mr-s${i}`, sessionId: 'ses_s', outcome: i < 8 ? 'succeeded' : 'failed' });
    const m2 = await small.metrics();
    assert.equal(m2.judged, false);
    assert.ok(m2.note.includes('样本'), `必须带"只报数不判达标"说明：${m2.note}`);
    assert.ok(m2.sampleSize < 50);
    return { detail: `n=${m.sampleSize} FPYR=${m.fpyr} P50=${m.reviewLatencyMs.p50} P95=${m.reviewLatencyMs.p95} 未曝光=${m.reviewLatencyMs.unexposed}` };
  });

  // ── F. 与 core lane 装配点的形状对账（`src/core/kernel.mjs` 的 opts.ledgers 注入点）──
  await test('asCoreStore()：与 core 自带 store 同形（惰性表访问器 + appendStat/heal/gaps/statAppender）', async () => {
    const { domains } = boot();
    const L = createLedgers({ domains, clock: CLOCK });
    const shim = L.asCoreStore();
    for (const n of ['runsTable', 'archiveTable', 'eventsTable', 'aggTable', 'runsGlobal', 'statsGlobal']) {
      assert.equal(typeof shim[n], 'function', `${n} 必须是惰性访问器（core 的 createStore 就是这么吃的）`);
      assert.ok(shim[n](), `${n}() 必须给出东西`);
    }
    for (const n of ['appendStat', 'heal', 'gaps', 'recomputeAgg', 'reconcileRuns', 'putRun', 'getRun', 'commitGeneration', 'assertCountableForPersist']) {
      assert.equal(typeof shim[n], 'function', `${n} 缺失 → 注入后 core 会 TypeError`);
    }
    const rec = await shim.appendStat({ kind: 'submit', runId: 'mr-1' });
    assert.equal(rec.seq, 1);
    assert.equal(shim.statAppender.seqKey(7), 'e000000000007');
    assert.equal(shim.statAppender.seqKey(7, 'e', 12), 'e000000000007', 'core 那边是定位式 seqKey(n,prefix,width)，必须同样吃');
    assert.equal(typeof shim.seqKey, 'function', '壳上也给一份 seqKey（判据与 core 都按 seqKey(n) 用）');
    return { detail: '惰性访问器 + 两种 seqKey 调用形态都对得上' };
  });

  await test('onAfterGlobal 崩溃钩子与判据的 makeAppender 同形（可被逐字替换）', async () => {
    const store = makeStore();
    const domains = { runs: store.openDomain({ tables: ['runs', 'archive'] }), stats: store.openDomain({ tables: ['events', 'agg'] }) };
    const seen = [];
    const { createStatsLedger } = await import('./stats_ledger.mjs');
    const L = createStatsLedger({ domain: domains.stats, clock: CLOCK, onAfterGlobal: (n) => { seen.push(n); if (n === 3) { const e = new Error('POWER_LOST'); e.code = 'POWER_LOST'; throw e; } } });
    await L.append({ kind: 'submit' });
    await L.append({ kind: 'submit' });
    let crashed = null;
    try { await L.append({ kind: 'submit' }); } catch (e) { crashed = e; }
    assert.equal(crashed && crashed.code, 'POWER_LOST', '钩子必须落在 global 已推进、put 未落盘之间');
    const after = await L.append({ kind: 'settle' });
    assert.equal(after.seq, 4, '钩子抛错不得毒化队列，也不得回退撞号');
    const g = await domains.stats.global.get();
    const keys = (await domains.stats.table('events').keys()).sort();
    assert.equal(g.seq, 4);
    assert.equal(keys.length, 3, '第 3 条是空洞');
    assert.deepEqual(seen, [1, 2, 3, 4], '钩子在每次 global 推进后被调用（第 3 次抛错）');
    return { detail: `global.seq=${g.seq} 落盘=${keys.length} 空洞=1` };
  });

  // ── G. 状态迁移表（2026-12-03 lead 裁决 1：三条设计出处，其余一律关死）──────────
  await test('状态机：failed→queued 放行（§2.10 失败回队重跑再消耗一次配额）', async () => {
    const { domains } = boot();
    const L = createLedgers({ domains, clock: CLOCK });
    await L.putRun(baseRun({ state: 'running' }));
    await L.transition('mr-a1', 'failed');
    const r = await L.transition('mr-a1', 'queued', { attempt: 2, parentRunId: 'mr-a1' });
    assert.equal(r.state, 'queued');
    assert.equal(r.attempt, 2);
    return { detail: 'failed→queued 过（attempt++／parentRunId 挂链）' };
  });

  await test('状态机：终态关死 —— succeeded→queued／cancelled→running 一律 BAD_SPEC', async () => {
    const { domains } = boot();
    const L = createLedgers({ domains, clock: CLOCK });
    await L.putRun(baseRun({ state: 'running' }));
    await L.transition('mr-a1', 'succeeded');
    await throwsCode(() => L.transition('mr-a1', 'queued'), 'BAD_SPEC');
    await throwsCode(() => L.transition('mr-a1', 'running'), 'BAD_SPEC');
    await L.putRun(baseRun({ runId: 'mr-a2', state: 'running' }));
    await L.transition('mr-a2', 'cancelled');
    await throwsCode(() => L.transition('mr-a2', 'running'), 'BAD_SPEC');
    await L.putRun(baseRun({ runId: 'mr-a3', state: 'queued' }));
    await throwsCode(() => L.transition('mr-a3', 'succeeded'), 'BAD_SPEC', 'queued→succeeded 跳步必须关死');
    return { detail: '终态放开＝把失败说成成功，必须拦' };
  });

  await test('状态机：裁决给出的三条放行都在表里且有出处（submitted→submitted／cancelling→succeeded）', async () => {
    const { STATE_TRANSITIONS } = await import('./vocab.mjs');
    assert.ok(STATE_TRANSITIONS.failed.includes('queued'), 'failed→queued（§2.10 第 318 行 回队重跑）');
    assert.ok(STATE_TRANSITIONS.submitted.includes('submitted'), 'submitted→submitted（§3.2-5 第 369 行 幂等重放）');
    assert.ok(STATE_TRANSITIONS.cancelling.includes('succeeded'), 'cancelling→succeeded（§2.2 soft cancel 保留已完成部分）');
    assert.deepEqual(STATE_TRANSITIONS.succeeded, [], 'succeeded 是终态');
    assert.deepEqual(STATE_TRANSITIONS.cancelled, [], 'cancelled 是终态');
    assert.ok(!STATE_TRANSITIONS.submitted.includes('queued'), 'submitted→queued 无设计出处，不许开双路');
    assert.ok(!STATE_TRANSITIONS.queued.includes('succeeded'), 'queued→succeeded 跳步不合法');
    return { detail: '三条放行 + 三个关死，与裁决逐条对上' };
  });

  await test('asCoreStore() 自足：metrics/exportEvents 必须在壳上（core 的降级分支因此失效）', async () => {
    const { domains } = boot();
    const L = createLedgers({ domains, clock: CLOCK });
    const shell = L.asCoreStore();
    for (const m of ['appendStat', 'heal', 'gaps', 'statAppender', 'recomputeAgg', 'metrics', 'exportEvents']) {
      assert.ok(typeof shell[m] === 'function' || (shell[m] && typeof shell[m] === 'object'), `壳缺 ${m} → core 的 ledgersForCore 会降级吃本体`);
    }
    await shell.appendStat({ kind: 'submit', provider: 'c', runId: 'mr-x', outcome: 'succeeded', usage: { gpuMs: 10 } });
    const mm = await shell.metrics();
    assert.equal(mm.sampleSize, 1, '壳上的 metrics 必须真跑账本口径，不是空壳');
    const ex = await shell.exportEvents();
    assert.ok(Array.isArray(ex.rows) && ex.rows.length === 1 && ex.telemetryDefault === 'off');
    const { REQUIRED_MATRIX } = await import('./index.mjs');
    const { REQUIRED_MATRIX: DIRECT } = await import('./required.mjs');
    assert.equal(REQUIRED_MATRIX, DIRECT, '字段表只准有一份（对象同一性），改表只改 required.mjs');
    return { detail: `壳自足 + 矩阵同一性（${REQUIRED_MATRIX.length} 行）` };
  });

  // ── H. 取消登记（§17.2 取消率的唯一写入点）────────────────────────────────
  await test('cancelRun：user 取消计进取消率，core 侧兜底另记一档', async () => {
    const { domains } = boot();
    const L = createLedgers({ domains, clock: CLOCK });
    await L.putRun(baseRun({ state: 'running' }));
    const r = await L.cancelRun('mr-a1', { mode: 'soft', cancelledBy: 'user', applied: true, reason: '用户点取消' });
    assert.equal(r.applied, true);
    assert.equal(r.run.state, 'cancelling');
    assert.equal(r.run.cancelledBy, 'user');
    assert.equal(r.statEvent.kind, 'cancel');
    assert.equal(r.statEvent.rule, 'provider_applied');
    const done = await L.markCancelled('mr-a1');
    assert.equal(done.run.state, 'cancelled');
    const again = await L.markCancelled('mr-a1');
    assert.equal(again.already, true, '幂等：重复取消不得再写事件');
    const events = (await L.exportEvents()).rows.filter((e) => e.kind === 'cancel');
    assert.equal(events.length, 1, '取消事件只准一条（两条＝取消率虚高）');
    return { detail: 'user 1 条 cancel／幂等' };
  });

  await test('cancelRun：timeoutFallback 未显式给 cancelledBy 时自动归 core（不算用户头上）', async () => {
    const { domains } = boot();
    const L = createLedgers({ domains, clock: CLOCK });
    await L.putRun(baseRun({ runId: 'mr-a2', state: 'running' }));
    const r = await L.cancelRun('mr-a2', { timeoutFallback: true });
    assert.equal(r.run.cancelledBy, 'core', '超时兜底＝core，归错人 §17.2 取消率就假');
    assert.equal(r.statEvent.rule, 'timeout_fallback');
    assert.equal(r.timeoutFallback, true);
    const m = await L.metrics();
    assert.equal(m.cancelRate.numeratorUser, 0, 'core 侧兜底不得进用户分子');
    assert.equal(m.cancelRate.coreSide, 1);
    return { detail: '兜底归 core，用户分子仍 0' };
  });

  await test('cancelRun：终态 run 不重复计取消；非法 mode/by 一律 BAD_SPEC', async () => {
    const { domains } = boot();
    const L = createLedgers({ domains, clock: CLOCK });
    await L.putRun(baseRun({ runId: 'mr-a3', state: 'running' }));
    await L.transition('mr-a3', 'succeeded');
    const r = await L.cancelRun('mr-a3', { cancelledBy: 'user' });
    assert.equal(r.applied, false);
    assert.equal(r.statEvent, null, '已成功的 run 写取消＝造假');
    await throwsCode(() => L.cancelRun('mr-a3', { mode: 'force' }), 'BAD_SPEC');
    await throwsCode(() => L.cancelRun('mr-a3', { cancelledBy: 'provider' }), 'BAD_SPEC');
    await throwsCode(() => L.cancelRun('mr-nope', {}), 'BAD_SPEC');
    return { detail: '终态不重计 + 三个非法入参全拦' };
  });

  await test('runDrift：§2.6 之外的键算漂移（不致命、但必须可见）', async () => {
    const { domains } = boot();
    const L = createLedgers({ domains, clock: CLOCK });
    const drift = L.runDrift({ runId: 'mr-a4', kind: 'image', recipeSha16: 'ab', model: 'm', modelSha: 's', state: 'queued' });
    assert.deepEqual(drift.sort(), ['kind', 'model', 'modelSha', 'recipeSha16']);
    assert.deepEqual(L.runDrift(baseRun({})), [], '账本自己的形状零漂移');
    assert.ok(L.asCoreStore().appendStat && L.asCoreStore().ledgerCounters && L.asCoreStore().validateManifest, '装配点契约名必须在壳上');
    for (const m of ['statAppender', 'runsTable', 'eventsTable', 'aggTable', 'ledgerCounters', 'validateManifest']) {
      assert.notEqual(L[m], undefined, `装配点按 LEDGER_MEMBERS 取 ${m}，缺了就静默留 core 那份`);
    }
    return { detail: `漂移 4 键 + 契约名齐（${L.ledgerCounters().stats ? 'ok' : ''}）` };
  });

  // ── I. 源码级防呆：字面量对象里不许出现同名键（重复键＝两个真相，后一份静默覆盖）──
  // ── I. 源码级防呆：字面量对象里不许出现同名键（重复键＝两个真相，后一份静默覆盖）──
  await test('index.mjs 的 createLedgers/asCoreStore 字面量零重复键（防"看着两份、其实一份生效"）', async () => {
    const src = readFileSync(new URL('./index.mjs', import.meta.url), 'utf8');
    /**
     * 扫一个对象字面量块的**顶层键**。缩进从块内第一行键自动推出来，
     * 并且**规定最少必须扫到 minKeys 个键** —— 正则写错、缩进对不上时宁可红，
     * 不许"扫到 0 个键 ⇒ 零重复 ⇒ 绿"这种假绿（本条第一版就是这么哑掉的）。
     */
    function scanKeys(text, minKeys, label) {
      const first = text.match(/^ {2,}([A-Za-z_][A-Za-z0-9_]*):/m);
      assert.ok(first, `${label}：一个键都没扫到，断言会假绿`);
      const indent = first[0].length - first[1].length - 1;
      const re = new RegExp(`^ {${indent}}([A-Za-z_][A-Za-z0-9_]*):`);
      const seen = new Map();
      for (const line of text.split('\n')) {
        const m = line.match(re);
        if (m) seen.set(m[1], (seen.get(m[1]) || 0) + 1);
      }
      assert.ok(seen.size >= minKeys, `${label}：只扫到 ${seen.size} 个键（< ${minKeys}），缩进/正则有变，本条已失效`);
      return { seen, indent };
    }
    const shellStart = src.indexOf('asCoreStore: () => ({');
    assert.ok(shellStart > 0, 'asCoreStore 必须在');
    const shellBlock = src.slice(shellStart, src.indexOf('telemetryDefault', shellStart));
    const bodyBlock = src.slice(src.indexOf('  return {'), src.indexOf('asCoreStore:', src.indexOf('  return {')));
    const shell = scanKeys(shellBlock, 18, 'asCoreStore 壳');
    const body = scanKeys(bodyBlock, 25, 'createLedgers 返回体');
    const dup = [] ;
    for (const { seen, indent } of [shell, body]) {
      for (const [k, c] of seen) if (c > 1) dup.push(`${k}×${c}@缩进${indent}`);
    }
    assert.deepEqual(dup, [], `重复键＝后一份静默覆盖前一份（impl-tools 实测抓到 runsTable/archiveTable/eventsTable/aggTable 各写两遍）：${dup.join(', ')}`);
    const sh = createLedgers({ domains: boot().domains }).asCoreStore();
    for (const m of ['runsTable', 'archiveTable', 'eventsTable', 'aggTable', 'runsGlobal', 'statsGlobal']) {
      assert.equal(typeof sh[m], 'function', `${m} 必须还在（去重别删错份）`);
      assert.ok(sh[m](), `${m}() 要有东西`);
    }
    return { detail: `零重复（壳 ${shell.seen.size} 键@缩进${shell.indent}，本体 ${body.seen.size} 键@缩进${body.indent}）+ 六个访问器仍在` };
  });

  // ── J. 收紧后的两条契约（2026-12-04 与 impl-tools 契约机检同步）────────────
  await test('externalId ⇄ externalIdKind 互相咬合：只给一半一律拒', async () => {
    const L = createLedgers({ domains: boot().domains, clock: CLOCK });
    const row = (o) => {
      const r = { ...baseRun({}), ...o };
      if (!hasOwn(o, 'externalIdKind') && !hasOwn(o, 'externalId')) { /* 原样 */ }
      else if (!hasOwn(o, 'externalIdKind') && o.externalId != null) delete r.externalIdKind;   // 故意只给一半
      return L.runs.validateRun(r);
    };
    assert.ok(row({ externalId: 'task-9' }).includes('missing:externalIdKind'), '有 id 没说哪种 id ⇒ 重启后不知道去哪个后端查');
    assert.ok(row({ externalId: 'task-9', externalIdKind: 'none' }).some((r) => r.startsWith('inconsistent:externalIdKind')));
    assert.ok(row({ externalId: null, externalIdKind: 'job' }).some((r) => r.startsWith('inconsistent:externalIdKind')));
    assert.deepEqual(row({ externalId: 'task-9', externalIdKind: 'prompt_id' }).filter((r) => r.includes('externalId')), []);
    assert.deepEqual(row({ externalId: null, externalIdKind: 'none' }).filter((r) => r.includes('externalId')), [], '提交前没 id 是常态，不得卡');
    const half = baseRun({ runId: 'mr-e1', externalId: 'task-9' });
    delete half.externalIdKind;                       // 只给一半：putRun 落库闸门必须拦住
    await throwsCode(() => L.putRun(half), 'BAD_SPEC');
    return { detail: '只给一半的三种形态全拦，正常两态放行' };
  });

  await test('usage 出现过的量必须声明来源（measured|reported|null），没来源的数不许进账', async () => {
    const L = createLedgers({ domains: boot().domains, clock: CLOCK });
    const row = (o) => L.runs.validateRun({ ...baseRun({}), ...o });
    assert.ok(row({ usage: { gpuMs: 1200 } }).includes('missing:usage.source.gpuMs'), '有数没来源＝实测/自报无从对账');
    assert.ok(row({ usage: { gpuMs: 1200, source: { gpuMs: 'guessed' } } }).some((r) => r.startsWith('bad_enum:usage.source.gpuMs')));
    assert.deepEqual(row({ usage: { gpuMs: 1200, source: { gpuMs: 'measured' } } }).filter((r) => r.includes('usage')), []);
    assert.deepEqual(row({ usage: { gpuMs: null, source: { gpuMs: null } } }).filter((r) => r.includes('usage')), [], '未观测＝值 null + 来源 null，是合法显式未知');
    assert.ok(row({ usage: { gpuMs: 1200, source: { gpuMs: null } } }).some((r) => r.startsWith('inconsistent:usage.gpuMs')), '有数却说不出来源＝假账，必须拦');
    assert.ok(row({ usage: { gpuMs: 0, source: { gpuMs: 'reported' } } }).includes('PLACEHOLDER_ZERO:usage.gpuMs'), '后端报 0 不当实测');
    await throwsCode(() => L.putRun(baseRun({ runId: 'mr-e2', usage: { gpuMs: 3 } })), 'BAD_SPEC');
    const okRec = await L.putRun(baseRun({ runId: 'mr-e3', usage: { gpuMs: 3, source: { gpuMs: 'reported' } } }));
    assert.equal(okRec.usage.source.gpuMs, 'reported');
    return { detail: '缺来源/越枚举拦下，measured/reported/null 三态放行' };
  });

  // ── K. 词表纪律：不许有没人用的码、不许有第二个家、跨侧字面量必须对得上 ──────
  await test('词表纪律①：FAILURE_CODES 每一项都被实现用到（不许有没人用的码）', async () => {
    const root = new URL('../', import.meta.url);
    const files = [];
    (function walk(u, rel) {
      for (const e of readdirSync(u, { withFileTypes: true })) {
        if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
        if (e.isDirectory()) walk(new URL(`${e.name}/`, u), `${rel}${e.name}/`);
        else if (e.name.endsWith('.mjs')) files.push({ rel: `${rel}${e.name}`, src: readFileSync(new URL(e.name, u), 'utf8') });
      }
    })(root, '');
    // 下限断言：扫描本身失效（路径写错、正则空转）时宁可红，不许"扫到 0 个文件 ⇒ 全绿"
    assert.ok(files.length >= 30, `只扫到 ${files.length} 个 .mjs，本条机检已哑`);
    const others = files.filter((f) => f.rel !== 'ledgers/vocab.mjs');
    assert.ok(others.length >= 25, `排除 vocab 后只剩 ${others.length} 个文件，扫描面可疑`);
    // 覆盖范围 = FAILURE_CODES + FLEET_CODES：本轮新加的码同样受"不许有没人用的码"约束（lead 裁定 2026-12-04 边界 3）
    const trackedCodes = [...FAILURE_CODES, ...FLEET_CODES];
    const unused = trackedCodes.filter((c) => !others.some((f) => new RegExp(`\\b${c}\\b`).test(f.src)));
    assert.deepEqual(unused, [], `没人用的码＝taxonomy 里的死词，迟早与实现对不上：${unused.join(', ')}`);
    assert.ok(trackedCodes.length >= 24, `码表下限破了（只跟踪到 ${trackedCodes.length} 个码），本条机检已哑`);
    // 枚举组也要"有人引用"：整组没人 import 就是死词表，等同没人用的码
    const GROUPS = ['SERVICE_TYPES', 'SERVICE_MODES', 'SERVICE_STATES', 'REACHABLE_FROM', 'ABSENCE_STATES', 'MANAGER_FAMILIES', 'ATTEST_VERDICTS', 'ATTEST_NOTES', 'FLEET_CODES', 'WORKER_LOST_CAUSES', 'QUEUE_DELETE_OUTCOMES'];
    const deadGroups = GROUPS.filter((g) => !others.some((f) => new RegExp(`\\b${g}\\b`).test(f.src)));
    assert.deepEqual(deadGroups, [], `整组枚举没人引用（词表里的死词）：${deadGroups.join(', ')}`);
    assert.ok(others.some((f) => /code: *'WORKER_LOST'/.test(f.src)), 'WORKER_LOST 必须被某处当**失败码**用（只在注释里出现不算）');
    const vocabSrc = readFileSync(new URL('./vocab.mjs', import.meta.url), 'utf8');
    const block = vocabSrc.slice(vocabSrc.indexOf('WORKER_LOST'), vocabSrc.indexOf('export const WORKER_LOST_CAUSES'));
    assert.ok(/§3\.2|判死/.test(block), 'WORKER_LOST 的注释要引 §3.2 判死两口径，不能只挂个名字');
    assert.ok(/不是.*state|state 枚举不许动/.test(block), '注释里要写死"它不是 state"这条边界');
    const L = createLedgers({ domains: boot().domains, clock: CLOCK });
    assert.ok(L.runs.validateRun({ ...baseRun({}), state: 'worker_lost' }).some((r) => r === 'bad_enum:state=worker_lost'), 'worker_lost 当 state 仍必须被拒');
    const ok = L.runs.validateRun({
      ...baseRun({}), state: 'orphan_suspect',
      failure: { code: 'WORKER_LOST', stage: 'dispatch', detailRedacted: 'worker 掉线', retryable: true, nextAction: '重连' },
      recovery: { restartCount: 1, workerLost: true, workerLostCause: 'process_exit', workerLostAt: CLOCK(), staleForMs: null },
    });
    assert.deepEqual(ok, [], `WORKER_LOST 当失败码 + 死法记 recovery 必须是合法写法：${ok.join(', ')}`);
    assert.ok(L.runs.validateRun({ ...baseRun({}), recovery: { restartCount: 0, workerLost: true, workerLostCause: 'heartbeat_stall' } })
      .includes('bad_enum:recovery.workerLostCause=heartbeat_stall'), "worker 侧的 'heartbeat_stall' 与本表两套词，混写必须拦");
    assert.ok(L.runs.validateRun({ ...baseRun({}), recovery: { restartCount: 0, workerLost: true } })
      .includes('missing:recovery.workerLostCause'), '标了 workerLost 却不写死法＝两套判死口径塌成一格');
    return { detail: `${trackedCodes.length} 个码（含 FLEET_CODES）全有人用、${GROUPS.length} 组枚举全被引用（扫 ${others.length} 个文件）；WORKER_LOST 有使用+有出处+state 仍关死` };
  });

  await test('词表纪律②：九组新枚举在 src/** 里只定义一次（vocab 是唯一之家）', async () => {
    const root = new URL('../', import.meta.url);
    const files = [];
    (function walk(u, rel) {
      for (const e of readdirSync(u, { withFileTypes: true })) {
        if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
        if (e.isDirectory()) walk(new URL(`${e.name}/`, u), `${rel}${e.name}/`);
        else if (e.name.endsWith('.mjs')) files.push({ rel: `${rel}${e.name}`, src: readFileSync(new URL(e.name, u), 'utf8') });
      }
    })(root, '');
    const groups = ['SERVICE_TYPES', 'SERVICE_MODES', 'SERVICE_STATES', 'REACHABLE_FROM', 'MANAGER_FAMILIES', 'ABSENCE_STATES', 'ATTEST_VERDICTS', 'ATTEST_NOTES', 'FLEET_CODES'];
    const dup = groups.filter((g) => files.filter((f) => new RegExp(`export const ${g} *=`).test(f.src)).length !== 1);
    assert.deepEqual(dup, [], `同一组枚举被定义多次＝两个真相，迟早漂：${dup.join(', ')}`);
    const literals = ['empty_list', 'v3-raw', 'v4-v2', 'heartbeat_stale', 'unsloth-studio', 'SERVICE_UNSAFE_LISTEN', 'LOG_FULL_READ_FORBIDDEN'];
    const copycats = [];
    for (const f of files.filter((x) => x.rel !== 'ledgers/vocab.mjs')) {
      for (const lit of literals) {
        if (new RegExp(`Object\\.freeze\\(\\s*\\[[^\\]]*'${lit}'|const [A-Z_]+ = \\[[^\\]]*'${lit}'`, 's').test(f.src)) copycats.push(`${f.rel} 自带 '${lit}'`);
      }
    }
    assert.deepEqual(copycats, [], `别处又抄了一份字面量数组（vocab 之外只准 import）：${copycats.join(' | ')}`);
    const v = await import('./vocab.mjs');
    assert.equal(v.ABSENCE_STATES.join(','), 'unreachable,not_installed,flag_off,empty_list', 'empty 必须叫 empty_list（"空清单≠没有"是这条命名的全部理由）');
    assert.ok(v.FAILURE_CODES.length >= 21, `FAILURE_CODES 只剩 ${v.FAILURE_CODES.length} 个（下限 21，PEER_FAULT 入表后）⇒ 码表被裁，本条机检已哑`);
    return { detail: `${groups.length} 组各定义一次；${files.length} 个文件零字面量副本` };
  });

  // ── 判据侧字面量：豁免必须点名，不许靠"扫描范围圈定"来豁免（lead 裁定 2026-12-04）──
  const HARNESS_NS = Object.freeze({
    ABORTED: 'worker 通道在途请求被中断时 harness 内部用的码，描述的是判据自己的传输事件，不是被测物的失败原因',
    FAIL_GATE_NOT_DETECTING_FAKE: '判据的失败信号（"门没抓到 mock"），属判据命名空间；收进 vocab 就是把判据侧污染进被测物词表',
    HARNESS_FROZEN: 'harness-lock 冻结期间取的分数不可归因，是判据自身的状态标记',
    HARNESS_INJECTION_MISSING: '判据要求注入的件缺失（装配问题），不属被测物失败码',
    IMPL_FAKE_NOT_ALLOWED: '--strict 下被测物仍是替身 —— 判据对装配的判词，不是被测物 taxonomy',
    IMPL_UNRESOLVED: '--impl 指错/解析不到被测物，属装配层错误',
    SEQ_COLLISION: '判据对 append-only 的负控断言里用的内部标记（撞号检测），被测物侧由账本自己抛 BAD_SPEC',
    TOO_FEW_ASSERTIONS: 'case 声明的断言数下限未达 —— 判据对自身的防哑检闸门',
    VOCAB_UNKNOWN: '判据引用了词表里没有的符号时的判词本身，天然不能靠词表定义',
    ECONNREFUSED: 'Node 系统错误码（连接被拒），由 `err.code` 原样透传上来用于诊断，不属被测物 taxonomy 也不属判据自造词',
    ENOENT: 'Node 系统错误码（文件不存在），同上：syscall 层的码，不该被词表接管',
    USAGE_MISSING_ARG: '判据自己的命令行参数错误（parseArgs/usage 用的码），说的是"case 没给对"，与被测物 taxonomy 无关',
    GATE_INTERNAL_ERROR: 'Lane A 的 run_all.mjs 里"闸门自身崩了"的归类码（errorClass.cls=harness），说的是判据自己坏了，与被测物 taxonomy 无关',
    GATE_REGISTRY: 'Lane A 的 run_all.mjs 里"闸门注册表不合规"的归类码（同上 harness 自审），不是被测物状态',
    ACCEPT_DIR: '判据自己的路径常量（attest 产物目录），与判定值无关',
    // ── m0_promptcaps / m0_schemas 判据侧诊断码（lead 裁决 2026-12-05）：
    //    它们只出现在判据自己的对账/装配/映射测试里，不是被测物失败码，不进 FAILURE_CODES ──
    BAD_SPEC_ASSEMBLY: 'm0_promptcaps 变异装配时对"命中字节数不为 1/变异未改字节"抛的 failure() 码，属判据自身的装配诊断',
    PROMPT_NOT_STABLE: '连续多轮渲染 prompt 哈希不收敛时拒绝落基线的判据侧诊断码，说的是判据的前置条件没满足',
    SOURCE_DRIFT: '源树对账：记录 sha256 与现值不符时判据自报的漂移诊断码，属判据对账命名空间',
    SOURCE_MISSING: '源树对账：记录在案的源文件已不存在时判据自报的缺失诊断码，属判据对账命名空间',
    CAP_REQUIRED_MISSING: '能力对账：在册 required 能力在注册表里找不到（悄悄掉了）时判据自报的诊断码',
    CAP_ABSENT_PRESENTED: '能力对账：宣称"本来就没有"的能力却出现了时判据自报的诊断码',
    CAP_ABSENT_VIOLATED: '能力对账：absent 字段的值越过 equals/notEquals 边界时判据自报的诊断码',
    CAP_OPTIONAL_DRIFT: '能力对账：optional 能力现值与基线记录不符时判据自报的漂移诊断码',
    PROMPT_HASH_DRIFT: 'prompt 基线对账：现渲染哈希与基线不符时判据自报的诊断码（变异检测也复用它）',
    PROMPT_TEXT_DRIFT: 'prompt 基线对账：现渲染字符数与基线不符时判据自报的诊断码',
    PROMPT_BYTES_DRIFT: 'prompt 基线对账：现渲染字节数与基线不符时判据自报的诊断码',
    // ── m0_schemas 的 fromWorkerErrCode 映射测试输入样本：判据用来验证"worker 错误码→判词"映射，
    //    是判据侧构造的输入字面量，不是判据对外输出的判定值 ──
    WHITELIST_DENIED: 'm0_schemas 映射测试的输入样本：验证 WHITELIST_DENIED→EGRESS_DENIED 这条映射规则用的码',
    BAD_RESPONSE: 'm0_schemas 映射测试的输入样本：验证未入 run 级词表的 IPC 码映射到 BAD_SPEC 用的样本',
    MAX_BYTES_EXCEEDED: 'm0_schemas 映射测试的输入样本：验证 MAX_BYTES_EXCEEDED→BAD_SPEC 这条映射规则用的码',
    AUTH_DENIED: 'm0_schemas 映射测试的输入样本：验证 AUTH_DENIED→AUTH 这条映射规则用的码',
    SOME_UNSEEN_CODE: 'm0_schemas 映射测试的输入样本：故意取一个未映射码，验证"未映射一律 BAD_SPEC 不许 fallthrough"的负控',
  });

  await test('词表纪律③：判据侧用到的 code/verdict 字面量必须 ∈ vocab 或显式豁免清单', async () => {
    const acceptDir = new URL('../../../tools/accept/', import.meta.url);
    let files = [];
    let domainError = null;
    // out/ 是变异测试生成的产物树（src 树的逐字拷贝 + 定点变异），不是判据本身；
    // 扫它会把拷贝里的符号误当成判据用词（lead 裁决 2026-12-05），故从扫描域排除。
    // 下限语义不变：MIN_DOMAIN_FILES 防的是"域被改名/挪走/局部删除时机检变哑"，
    // 排除生成树后剩下的真判据脚本数量仍须达标，不为过线放宽任何下限。
    try { files = readdirSync(acceptDir, { recursive: true }).map(String)
      .filter((f) => f.endsWith('.mjs') && !/^out\//.test(f)); }
    catch (e) { domainError = `${String(e && e.code || e)}`; }
    // **域取不到 / 域内文件数低于下限 ⇒ 红，绝不 skip。**
    // 判据的成立不能取决于"目录在不在"：目录改名或被局部删除时 skip 会让这条机检静默过关，
    // 而"豁免只进不出"之所以会失效，正是扫描域与实际使用域对不上（lead 裁定 2026-12-04）。
    assert.ok(!domainError, `跨侧一致性没有扫描域可查 = 本条机检已哑：${domainError}（路径 ${acceptDir}）`);
    assert.ok(files.length >= MIN_DOMAIN_FILES,
      `扫描域只取到 ${files.length} 个 .mjs（下限 ${MIN_DOMAIN_FILES}）⇒ 目录被改名/挪走或被局部删除，本条机检已哑`);
    const srcs = files.map((f) => ({ f, src: readFileSync(new URL(f, acceptDir), 'utf8') }));
    // **宽扫 + 显式豁免**：扫这些语义位置上的大写常量字面量，范围不缩水；豁免只认下面那份点了名的清单。
    const PATTERNS = [
      /failure\(\s*'([A-Z][A-Z0-9_]{3,})'/g,
      /\bcode\s*[=:]{1,3}\s*'([A-Z][A-Z0-9_]{3,})'/g,
      /\bverdict(?:Token)?\s*[=:]\s*'([A-Z][A-Z0-9_]{3,})'/g,
      /\bobservation\s*[=:]\s*'([A-Z][A-Z0-9_]{3,})'/g,
      /\bconst (ACCEPT_[A-Z0-9_]+|REJECT_[A-Z0-9_]+)\s*=/g,
    ];
    const seen = new Map();
    for (const { f, src } of srcs) {
      for (const re of PATTERNS) {
        for (const m of src.matchAll(re)) {
          if (!seen.has(m[1])) seen.set(m[1], new Set());
          seen.get(m[1]).add(f);
        }
      }
    }
    assert.ok(seen.size >= 15, `只扫到 ${seen.size} 个 code/verdict 字面量，本条机检已哑（下限 15）`);
    const known = new Set([...FAILURE_CODES, ...FLEET_CODES, ...ATTEST_VERDICTS, ...ATTEST_NOTES]);
    const unknown = [...seen.entries()].filter(([t]) => !known.has(t) && !Object.prototype.hasOwnProperty.call(HARNESS_NS, t))
      .map(([t, f]) => `${t}(${[...f][0]})`);
    assert.deepEqual(unknown, [], `VOCAB_UNKNOWN：判据用了词表与豁免清单都没有的字面量 —— 要么来申请入表，要么改判据自己的词：${unknown.join(', ')}`);
    const stale = staleExemptions(HARNESS_NS, seen);
    assert.deepEqual(stale, [], `豁免清单里有过期条目（该符号已不在判据中出现）= 哑豁免，删掉它：${stale.join(', ')}`);
    for (const [t, why] of Object.entries(HARNESS_NS)) assert.ok(why && why.length >= 8, `豁免 ${t} 必须各带一句理由（不许空着蒙混）`);
    // ── 反证（永久放在自检里，不靠"某次真的过期"才见效）────────────────────────
    //  哑豁免的后果是"以后真出现那个码就静默过关"，所以这条检查自己必须被证明会响。
    const PROVED = [
      { why: '挂了豁免但扫描域里没有 ⇒ 必须判红', list: { EGO_NOT_USED_ANYWHERE: '合成条目：符号根本不存在，专门用来证明过期机检会响' }, seen, want: ['EGO_NOT_USED_ANYWHERE'] },
      { why: '挂了豁免且确实在用 ⇒ 不许误报（否则逼人干脆不写豁免）', list: { EGRESS_DENIED: '在用符号，不该被当过期' }, seen, want: [] },
      { why: '豁免没写理由 ⇒ 判红（空理由 = 永久通行证）', list: { EGO_NOT_USED_ANYWHERE: '' }, seen, want: ['EGO_NOT_USED_ANYWHERE'] },
      { why: '扫描域为空 ⇒ 每个豁免都"看似在用"，必须整条判红而不是静默通过', list: { EGO_NOT_USED_ANYWHERE: '有理由' }, seen: new Map(), want: ['__DOMAIN_EMPTY__'] },
    ];
    for (const [i, c] of PROVED.entries()) {
      let got;
      try { got = staleExemptions(c.list, c.seen); } catch { got = ['__DOMAIN_EMPTY__']; }
      for (const w of c.want) assert.ok(got.includes(w), `反证 #${i + 1}（${c.why}）不成立：该报「${w}」却没报（实得 ${JSON.stringify(got)}）`);
      if (!c.want.length) assert.deepEqual(got, [], `反证 #${i + 1} 误伤：在用符号被当成过期豁免（${JSON.stringify(got)}）`);
    }
    const libVocab = srcs.find((x) => x.f.endsWith('lib/vocab.mjs'));
    const note = !libVocab ? '⚠ tools/accept/lib/vocab.mjs 尚不存在（跨侧一致性只剩这一半）'
      : (/ledgers\/vocab\.mjs/.test(libVocab.src) ? 'lib/vocab.mjs 已从账本词表取数 ✔' : '⚠ lib/vocab.mjs 没引 ledgers/vocab.mjs');
    return { detail: `扫 ${srcs.length} 个判据脚本、${seen.size} 个 code/verdict 字面量：${seen.size - stale.length} 个全部有名（表内 ${[...seen.keys()].filter((t) => known.has(t)).length} + 点名豁免 ${Object.keys(HARNESS_NS).length}）；${note}` };
  });


  await test('NOT_FOUND 是 fleet 观测码：有真实使用处、有出处、不许进 run 级 failure（三边界各自可证）', async () => {
    const srcRoot = new URL('../', import.meta.url);
    const walk = (rel) => {
      const out = [];
      for (const e of readdirSync(new URL(rel, srcRoot), { withFileTypes: true })) {
        const p2 = `${rel}${e.name}`;
        if (e.isDirectory()) out.push(...walk(`${p2}/`));
        else if (e.name.endsWith('.mjs')) out.push({ f: p2, src: readFileSync(new URL(p2, srcRoot), 'utf8') });
      }
      return out;
    };
    const all = walk('');
    assert.ok(all.length >= 40, `只扫到 ${all.length} 个 src 文件 ⇒ 本条机检已哑`);
    const inFleet = all.filter((x) => x.f.startsWith('fleet/'));
    assert.ok(inFleet.length >= 8, `fleet 目录只扫到 ${inFleet.length} 个文件 ⇒ 本条机检已哑`);
    // ① 归属：FLEET_CODES 里、FAILURE_CODES 里**不许**有
    assert.ok(FLEET_CODES.includes('NOT_FOUND'), 'NOT_FOUND 必须在 FLEET_CODES（lead 裁定 2026-12-04）');
    assert.ok(!FAILURE_CODES.includes('NOT_FOUND'), 'NOT_FOUND 不许进 FAILURE_CODES —— 取消/起停一个不存在的 id 什么都没发生，不是"作业失败"');
    // ② 真实使用处（不许当预留词）
    const used = inFleet.filter((x) => /fleetError\(\s*'NOT_FOUND'|code:\s*'NOT_FOUND'/.test(x.src));
    assert.ok(used.length >= 1, `NOT_FOUND 没有任何使用处（扫 ${inFleet.length} 个 fleet 文件）= taxonomy 里的死词`);
    // ③ 边界形状：使用处必须带 applied:false + reason:'unknown_id'（不写 failure.code）
    const site = used[0].src;
    assert.match(site, /applied:\s*false/, '使用处要带 applied:false（什么都没发生 ≠ 操作失败）');
    assert.match(site, /reason:\s*'unknown_id'/, "使用处要带 reason:'unknown_id'");
    assert.ok(!/failure\.code\s*[:=]\s*'NOT_FOUND'/.test(site), "NOT_FOUND 不许写成 failure.code");
    // ④ 出处：vocab 里那条注释必须写清三条边界
    const vsrc = readFileSync(new URL('./vocab.mjs', import.meta.url), 'utf8');
    const blk = vsrc.slice(Math.max(0, vsrc.indexOf("'NOT_FOUND'") - 1400), vsrc.indexOf("'NOT_FOUND'"));
    assert.match(blk, /对端不存在|对端有这条记录/, '出处要写明它是"对端不存在"的观测事实');
    assert.match(blk, /不是 run 级失败|不是.*run/, '出处要写明它不是 run 级失败');
    assert.match(blk, /不是 .BAD_SPEC|BAD_SPEC/, '出处要写明它与 BAD_SPEC（入参不合规）的区别');
    assert.match(blk, /unknown_id/, '出处要写明代记字段口径');
    return { detail: `FLEET_CODES 内、FAILURE_CODES 外；${used.length} 处使用（${used[0].f}）带 applied:false+unknown_id；出处四条边界齐全` };
  });

  await test('PEER_FAULT 是 run 级"对端自身故障"：与 IPC 的 BAD_RESPONSE 不互相冒充（跨命名空间同词不同义）', async () => {
    assert.ok(FAILURE_CODES.includes('PEER_FAULT'), 'PEER_FAULT 必须在 FAILURE_CODES（lead 裁定 2026-12-04）');
    // ① 不许复用 BAD_RESPONSE：那个词在 **IPC 命名空间**表示"帧格式坏"
    assert.ok(!FAILURE_CODES.includes('BAD_RESPONSE'), 'BAD_RESPONSE 不许进 FAILURE_CODES（同一个词两义 = 今天砍了一天的跨命名空间混用）');
    const srcRoot = new URL('../', import.meta.url);
    const read = (rel) => { try { return readFileSync(new URL(rel, srcRoot), 'utf8'); } catch { return null; } };
    const ipcMap = read('core/ipc_failure_map.mjs');
    assert.ok(ipcMap, 'core/ipc_failure_map.mjs 不见了 ⇒ 无法核对 IPC 命名空间（本条要红给看，别当"没有就算过"）');
    assert.match(ipcMap, /BAD_RESPONSE:\s*\{\s*code:\s*null/, 'IPC 侧 BAD_RESPONSE 必须仍映射为 null（不进 run）；它变了说明有人在往 run 里塞帧格式错误');
    // ② 真实使用处
    const mgr = read('fleet/manager.mjs');
    assert.ok(mgr, 'fleet/manager.mjs 不见了');
    assert.match(mgr, /fleetError\(\s*'PEER_FAULT'/, 'PEER_FAULT 必须有真实使用处（Manager 只读面的对端 5xx）');
    assert.match(mgr, /status\s*>=\s*500[^\n]*needsMode/, '使用点必须与"缺 mode → KeyError"那条分格：mode 类 500 是我们的口径问题，不是对端故障');
    assert.match(mgr, /BAD_RESPONSE/, '使用处注释要写明它与 IPC 那个词不是一回事（否则下一个人又会去复用）');
    // ③ 出处注释齐全
    const vsrc = readFileSync(new URL('./vocab.mjs', import.meta.url), 'utf8');
    const i = vsrc.indexOf("'PEER_FAULT'");
    assert.ok(i > 0, 'vocab 里没有 PEER_FAULT');
    const blk = vsrc.slice(Math.max(0, i - 1800), i);
    assert.match(blk, /对端 5xx|对端自己出错|对端自身故障/, '出处要写明它表示对端 5xx / 服务自身出错');
    assert.match(blk, /帧格式坏|BAD_RESPONSE/, '出处要写明与 IPC BAD_RESPONSE（帧格式坏）的区别');
    assert.match(blk, /RATE_LIMIT/, '出处要与 RATE_LIMIT（429 按规矩限流）分开');
    assert.match(blk, /TIMEOUT/, '出处要与 TIMEOUT（对方根本没答）分开');
    assert.match(blk, /MANAGER_DENIED/, '出处要与 MANAGER_DENIED（我们自己的白名单拒发）分开');
    // ④ 判据侧真的会消费它（Lane A 说 m1_comfyui/m1_fleet 用它；不在清单里时它们只能兜 knownWord）
    const acceptDir = new URL('../../../tools/accept/', import.meta.url);
    let users = [];
    try {
      for (const f of readdirSync(acceptDir, { recursive: true }).map(String).filter((f) => f.endsWith('.mjs'))) {
        const src = readFileSync(new URL(f, acceptDir), 'utf8');
        if (/PEER_FAULT/.test(src)) users.push(f);
      }
    } catch { users = ['<扫描域取不到>']; }
    // 判据侧消费**不做硬门**：那是另一条线的进度，卡住我的自检只会逼人把检查改成 skip。
    // 硬门留在**我名下代码**（manager 必须真的抛这个码，见上面的 match）；这里只把情况**报出来**，
    // 判据侧一直没接就等于"入表只被我一个人用"，detail 里看得见，追问有依据。
    const peerNote = users.length ? `判据侧 ${users.length} 个文件消费` : '⚠ 判据侧尚无消费（Lane A 待从 knownWord(BAD_RESPONSE) 切过来）';
    return { detail: `run 级在用（manager 5xx 分格）；IPC 侧 BAD_RESPONSE→null 未被挪走；${peerNote}` };
  });

  await test('撤单 outcome 有家：三值各有真实使用处、两条通路不许合并、别名落账当场响（含反向机判）', async () => {
    const v = await import('./vocab.mjs');
    const OUT = v.QUEUE_DELETE_OUTCOMES;
    // ① 组本身：三个有名值，且**没有**第四条可冒充的值
    assert.deepEqual([...OUT].sort(), ['applied', 'applied_by_approval', 'denied'], `outcome 组被改动：${OUT.join(' / ')}`);
    assert.ok(!OUT.includes('applied_by_self_proof'), 'applied_by_self_proof 已按 lead 裁决 2026-12-04 撤回（实现驳回裁判：免审批通路用 rule+outcome===applied 已可统计），不许再进表');
    // ② 反向机判：那个词全仓不许出现。合并两条通路 = "不给审批的通路被走了多少次"数不出来 ⇒ 治理失效
    const srcRoot = new URL('../', import.meta.url);
    const files = [];
    const walk = (rel) => {
      for (const e of readdirSync(new URL(rel, srcRoot), { withFileTypes: true })) {
        const p2 = `${rel}${e.name}`;
        if (e.isDirectory()) walk(`${p2}/`);
        else if (e.name.endsWith('.mjs')) files.push({ f: p2, src: readFileSync(new URL(p2, srcRoot), 'utf8') });
      }
    };
    walk('');
    assert.ok(files.length >= 40, `只扫到 ${files.length} 个 src 文件 ⇒ 本条机检已哑`);
    const offenders = files.filter((x) => /applied_by_self_proof/.test(x.src) && !/撤回|反向机判|不许再进表|applied_by_self_proof`/.test(x.src.split('\n').find((l) => /applied_by_self_proof/.test(l)) || ''));
    assert.deepEqual(offenders.map((x) => x.f), [], `applied_by_self_proof 又出现了（把两条通路合并/另造词）：${offenders.map((x) => x.f).join(', ')} —— 依据 lead 裁决 2026-12-04`);
    // ③④ 真实扫描 + **合成反证**（同一套纯函数，两边都跑；反证不碰别人名下的文件）
    const prov = files.filter((x) => x.f.startsWith('providers/'));
    const real = auditQueueDeleteOutcomes(prov);
    assert.deepEqual(real.problems, [], `providers 侧 outcome 口径不合格（扫 ${real.scanned} 个文件）：\n  ${real.problems.join('\n  ')}`);
    const GOOD = "async function f(){ await stat({ kind:'egress', rule: 'queue_delete_self', outcome: 'applied' }); await stat({ rule: 'queue_delete_self', outcome: 'applied_by_approval' }); await stat({ rule: 'queue_delete_self', outcome: 'denied', why:'x' }); }";
    const FILL = { f: 'providers/x/other.mjs', src: 'export const z = 1;' };   // 凑够扫描域下限，免得反证被"域已哑"提前短路
    const PROVED = [
      { why: '两条通路被合并（只剩 applied）⇒ 必须红', srcs: [{ f: 'providers/x/p.mjs', src: GOOD.replace("outcome: 'applied_by_approval'", "outcome: 'applied'") }, FILL], want: ['只剩一条'] },
      { why: '写出已撤回的词 ⇒ 必须红', srcs: [{ f: 'providers/x/p.mjs', src: GOOD + " await stat({ rule: 'queue_delete_self', outcome: 'applied_by_self_proof' });" }, FILL], want: ['applied_by_self_proof'] },
      { why: '统计口径 rule 丢了 ⇒ 必须红（免审批通路不可统计）', srcs: [{ f: 'providers/x/p.mjs', src: GOOD.replace(/rule: 'queue_delete_self',?/g, '') }, FILL], want: ['不可统计'] },
      { why: '扫描域被掏空 ⇒ 必须红，不能"没扫到就算过"', srcs: [], want: ['已哑'] },
      { why: '三格齐全的正常实现 ⇒ 不许误伤', srcs: [{ f: 'providers/x/p.mjs', src: GOOD }, { f: 'providers/x/q.mjs', src: 'export const z=1;' }], want: [] },
    ];
    for (const [i, c] of PROVED.entries()) {
      const r = auditQueueDeleteOutcomes(c.srcs, { minFiles: 2 });
      for (const w of c.want) assert.ok(r.problems.some((p) => p.includes(w)), `反证 #${i + 1}（${c.why}）不成立：没报出「${w}」（实得 ${JSON.stringify(r.problems)}）`);
      if (!c.want.length) assert.deepEqual(r.problems, [], `反证 #${i + 1} 误伤正常实现：${JSON.stringify(r.problems)}`);
    }
    // ⑤ 落账校验正反双向（守卫必须真的会响，不是注释）
    const { createLedgers } = await import('./index.mjs');
    const { domains } = boot();
    const L = createLedgers({ domains, clock: CLOCK });
    for (const val of OUT) {
      await L.appendStat({ kind: 'egress', rule: 'queue_delete_self', provider: 'comfyui', outcome: val, ts: 1764752000000 });
    }
    for (const bad of ['ok', 'applied_by_self', 'APPLIED', '', null_undefined_sentinel()]) {
      let threw = null;
      try { await L.appendStat({ kind: 'egress', rule: 'queue_delete_self', provider: 'comfyui', outcome: bad, ts: 1764752000001 }); }
      catch (e) { threw = e; }
      if (bad === null) continue;                       // 缺省不校验（outcome 可选），只校验写了值的行
      assert.ok(threw && threw.code === 'BAD_SPEC', `outcome=${JSON.stringify(bad)} 竟然落账成功 ⇒ 落账校验已哑`);
      assert.match(threw.message, /queue_delete_self/, '报错要点名是哪条 rule 的口径');
    }
    const rows = (await domains.stats.table('events').keys()).length;
    assert.ok(rows >= 3, `合法三值应各落一条，实得 ${rows}`);
    return { detail: `组内三值全部有写入处；两条通路可区分；别名落账当场 BAD_SPEC（试过 4 种）；反向机判守住已撤回的词` };
  });

  await test('真机回填：显存与队列口径按 perf attest 落账（measured 与 derived 不许互相冒充）', async () => {
    const perf = readJson('../../../docs/attest/perf-geekpro-2026-12-04.json');
    const m = perf?.measurements;
    assert.ok(m?.vramExclusive && m?.queueWaitMs && m?.gpuMsCaliber, 'perf attest 缺 measurements ⇒ 回填无从核对（读不到就红，不当"没有就算过"）');
    // ① 独占显存：进程口径（WDDM Dedicated Usage），不是共享 memory.used
    const idle = m.vramExclusive.idleResidentMiB, peak = m.vramExclusive.peakMiB, mar = m.vramExclusive.marginalMiB;
    assert.equal(idle.comfyPid36848.value, 5990, 'ComfyUI 空闲常驻独占显存与实测不符');
    assert.equal(idle.comfyPid36848.source, 'measured', '空闲常驻是实测值，source 必须是 measured');
    assert.equal(idle.aceStepPid11848.value, 235.4, '邻居（ACE-Step）必须单列，不许并进我们的峰值');
    assert.equal(peak.run512.comfyPid, 7534); assert.equal(peak.run1024.comfyPid, 7622);
    assert.equal(peak.run512.source, 'measured'); assert.equal(peak.run1024.source, 'measured');
    // **derived 就写 derived**：把减法结果标成 measured 是把推断冒充观测（lead 明令的反面）
    assert.equal(mar.run512.value, 1544); assert.equal(mar.run1024.value, 1632);
    for (const k of ['run512', 'run1024']) {
      assert.equal(mar[k].source, 'derived', `边际显存是减法结果，必须标 derived（实得 ${mar[k].source}）`);
      assert.match(String(mar[k].derivation || ''), /7534|7622/, 'derived 必须带 derivation 串，说清是哪两个数相减');
    }
    // 共享口径的旧值不许被当成独占口径复用（原位保留、标"口径受限"是 lead 的要求）
    const sharedNote = JSON.stringify(m.vramExclusive);
    assert.match(sharedNote, /memory\.used|adapterWide|nvidiaSmi/, '共享口径（memory.used）的要留着，标清是另一口径');
    // ② 队列：从 null 变 measured，且**空队是 1–2 ms 不是 0**
    const q512 = m.queueWaitMs.q512, q1024 = m.queueWaitMs.q1024;
    assert.equal(q512.queueWaitMs.p50, 30435.5); assert.equal(q512.queueWaitMs.p95, 57791.8); assert.equal(q512.queueWaitMs.max, 60757);
    assert.equal(q512.queueWaitMs.source, 'measured');
    assert.equal(q1024.queueWaitMs.p50, 75841.5); assert.equal(q1024.queueWaitMs.p95, 119400.2); assert.equal(q1024.queueWaitMs.max, 124209);
    assert.equal(q512.fifoOrderPreserved.value, true, 'FIFO 顺序是真机事实，准入推算靠它');
    assert.equal(q512.waitPerPosition.source, 'derived from measured timestamps', '斜率是拟合结果，不许标成 measured');
    assert.deepEqual(q512.unqueuedQueueWaitMs.value, [1, 2], '空队等待实测 1–2 ms；拿 0 当"队列空"会把调度开销抹掉');
    assert.equal(q512.unqueuedQueueWaitMs.source, 'measured');
    // ③ gpuMs 的真面目：与执行墙钟跨度逐位相等，真实 busy 未观测
    const hist = m.gpuMsCaliber.historicalArithmetic;
    assert.deepEqual([hist.g512c_07339089.attest_gpuMs, hist.g512w2_22e75a13.attest_gpuMs, hist.g1024a_90366a57.attest_gpuMs], [59126, 36799, 48183]);
    for (const k of ['g512c_07339089', 'g512w2_22e75a13', 'g1024a_90366a57']) {
      assert.equal(hist[k].identical, true, `${k}：历史 gpuMs 与 execution_end−start 不逐位相等 ⇒ "墙钟跨度"这个结论不成立，别改口径`);
      assert.equal(hist[k].execution_end_minus_start, hist[k].attest_gpuMs);
    }
    assert.equal(m.gpuMsCaliber.gpuBusyTimeMs.value, null, '真实 GPU busy 未观测：合法值是 null，不是 0、也不是墙钟跨度');
    // ── 台账侧真拿这些数落账（口径写得对，数就进得来）────────────────────────
    const { createLedgers } = await import('./index.mjs');
    const { domains } = boot();
    const L = createLedgers({ domains, clock: CLOCK });
    await L.putRun(baseRun({ runId: 'mr-perf-1', state: 'running', provider: 'comfyui', artifacts: [] }));
    const rec = await L.recordUsage('mr-perf-1', { execSpanMs: 59126, gpuBusyMs: null, queueWaitMs: 1, vramPeakMiB: 7534, vramMs: 8710 }, {
      execSpanMs: 'measured', gpuBusyMs: null, queueWaitMs: 'measured', vramPeakMiB: 'measured', vramMs: 'measured',
    });
    assert.equal(rec.usage.execSpanMs, 59126, '权威字段要落得下');
    assert.equal(rec.usage.gpuBusyMs, null, '未观测显式 null（不许省、不许 0）');
    assert.equal(rec.usage.source.queueWaitMs, 'measured', '队列等待从今天起是 measured，不再是 null/reported');
    // ── 弃用别名与"墙钟≠占用"的机判（正反双向都要响）───────────────────────
    await L.putRun(baseRun({ runId: 'mr-alias-1', state: 'running', provider: 'comfyui', artifacts: [] }));
    const aliased = await L.recordUsage('mr-alias-1', { gpuMs: 36799 }, { gpuMs: 'measured' });
    assert.equal(aliased.usage.execSpanMs, 36799, '只写弃用 gpuMs 时必须归一到 execSpanMs（否则权威字段永远是洞）');
    assert.ok((aliased.usage.legacyWritten || []).includes('gpuMs'), '归一要留痕，"不得新写"才有可审计的执行');
    assert.equal(aliased.usage.gpuMs, 36799, '读路径仍要读得到旧字段（历史行不能被我方改名搞丢）');
    await L.putRun(baseRun({ runId: 'mr-clash-1', state: 'running', provider: 'comfyui', artifacts: [] }));
    const clash = await L.recordUsage('mr-clash-1', { gpuMs: 100, execSpanMs: 200 }, { gpuMs: 'measured', execSpanMs: 'measured' }).catch((e) => e);
    assert.equal(clash.code, 'BAD_SPEC', '同一物理量两份口径且值不一致 ⇒ 必须拒，不许账里悄悄存两份');
    const busyNoMethod = await L.recordUsage('mr-perf-1', { gpuBusyMs: 5000 }, { gpuBusyMs: 'measured' }).catch((e) => e);
    assert.equal(busyNoMethod.code, 'BAD_SPEC', 'gpuBusyMs 有值却缺方法名 ⇒ 无法复核，必须拒');
    const busyNoSrc = await L.recordUsage('mr-perf-1', { gpuBusyMs: 5000 }, {}).catch((e) => e);
    assert.equal(busyNoSrc.code, 'BAD_SPEC', 'gpuBusyMs 缺 measured 标签 ⇒ 拒（未观测就写 null）');
    // 拿墙钟跨度当 GPU 占用：validator 必须单独响（这是准入并发算歪的直接来源）
    const v = await import('./validate.mjs');
    // **合并**而不是整体替换 usage：REQUIRED_MATRIX 里 `usage.*` 是 R+nullable ⇒ 字段必须存在（值可为 null），
    // 替换会把 baseManifest 带的旧字段抹掉，测出来的就不是我要测的那一条。
    const bm = baseManifest();
    const mergeUsage = (u) => ({ ...(bm.usage || {}), ...u, source: { ...((bm.usage || {}).source || {}), ...(u.source || {}) } });
    const base = { ...bm, usage: {} };
    const bad = v.validateForProducer({ ...base, usage: mergeUsage({ gpuMs: null, execSpanMs: 59126, gpuBusyMs: 59126, gpuBusyMethod: 'gpu_engine_counter', source: { execSpanMs: 'measured', gpuBusyMs: 'measured' } }) });
    assert.ok(bad.reasons.some((r) => /WALL_CLOCK_AS_BUSY/.test(r)), `墙钟跨度抄进 gpuBusyMs 必须单独判红，实得 ${JSON.stringify(bad.reasons)}`);
    const okShape = v.validateForProducer({ ...base, usage: mergeUsage({ gpuMs: null, execSpanMs: 59126, gpuBusyMs: null, vramMs: 8710, vramPeakMiB: 7534, queueWaitMs: 1, source: { execSpanMs: 'measured', gpuBusyMs: null, vramMs: 'measured', vramPeakMiB: 'measured', queueWaitMs: 'measured' } }) });
    assert.ok(okShape.ok, `合法形状（busy 未观测=null）被拒：${JSON.stringify(okShape.reasons)}`);
    // ↑↓ 这三条必须**直接打在 validator 上**：`recordUsage` 的写侧守卫会先把同样的错拦掉，
    //   只测写侧的话 validator 里那两条规则变成"永远不会响的装饰"（变异实验抓出来的哑检）。
    const noMethod = v.validateForProducer({ ...base, usage: mergeUsage({ gpuMs: null, execSpanMs: 59126, gpuBusyMs: 5000, gpuBusyMethod: undefined, source: { execSpanMs: 'measured', gpuBusyMs: 'measured' } }) });
    assert.ok(noMethod.reasons.some((r) => /usage\.gpuBusyMethod/.test(r)), `validator 层缺方法名必须自己响，实得 ${JSON.stringify(noMethod.reasons)}`);
    const clashFace = v.validateForProducer({ ...base, usage: mergeUsage({ gpuMs: 100, execSpanMs: 200, gpuBusyMs: null, source: { gpuMs: 'measured', execSpanMs: 'measured', gpuBusyMs: null } }) });
    assert.ok(clashFace.reasons.some((r) => /CONFLICT:usage\.gpuMs/.test(r)), `validator 层两口径打架必须自己响，实得 ${JSON.stringify(clashFace.reasons)}`);
    const wallFace = v.validateForProducer({ ...base, usage: mergeUsage({ gpuMs: null, execSpanMs: 59126, gpuBusyMs: 59126, gpuBusyMethod: 'gpu_engine_perf_counter', source: { execSpanMs: 'measured', gpuBusyMs: 'measured' } }) });
    assert.ok(wallFace.reasons.some((r) => /WALL_CLOCK_AS_BUSY/.test(r)), 'validator 层墙钟抄进 busy 必须响');
    return { detail: `独占 5990/7534/7622（边际 1544/1632 标 derived）；队列 P50 30435.5·75841.5 measured、空队 1–2 ms；gpuMs=墙钟逐位相等、busy=null；别名归一+冲突拒+占用防伪共 5 条正反` };
  });

  await test('词表钉住：execSpanMs 权威 / gpuMs 弃用别名 / 字段表登记只进不出 / 导出面没被偷偷加列', async () => {
    const { USAGE_FIELDS, USAGE_ALIAS, DEPRECATED_USAGE_FIELDS, PHYSICAL_COLUMNS, PRE_SUBMIT_REJECT_CODES } = await import('./vocab.mjs');
    const { REQUIRED_MATRIX, PENDING_REQUIRED_USAGE_ROWS } = await import('./required.mjs');
    assert.ok(USAGE_FIELDS.includes('execSpanMs') && USAGE_FIELDS.includes('gpuBusyMs'), '新权威/未观测字段必须在用量表里');
    assert.deepEqual([...DEPRECATED_USAGE_FIELDS], ['gpuMs'], '弃用别名表里只该有 gpuMs（多一个就得有人裁定）');
    assert.equal(USAGE_ALIAS.gpuMs, 'execSpanMs', '别名必须指向权威字段');
    // 字段表覆盖：每个用量字段（含逐字段 source）要么进必填、要么在待铺登记里，两处都没有 = 无人负责
    const paths = new Set(REQUIRED_MATRIX.map((r) => r.path));
    const pending = new Map(PENDING_REQUIRED_USAGE_ROWS.map((r) => [r.path, r]));
    const missing = [], stalePending = [];
    for (const f of USAGE_FIELDS) {
      for (const p of [`usage.${f}`, `usage.source.${f}`]) {
        if (paths.has(p)) { if (pending.has(p)) stalePending.push(p); }
        else if (!pending.has(p)) missing.push(p);
      }
    }
    assert.deepEqual(missing, [], `这些用量字段既不在必填矩阵、也没登记待铺 = **新字段没有 owner 就是没人对它负责**（谁填、何时填、填不出来算谁的，三个问题都没人答；机制自己叫，不靠人记得）：${missing.join(', ')}`);
    assert.deepEqual(stalePending, [], `待铺登记里有过期条目（矩阵已经有行了还挂着）= 哑登记，删掉：${stalePending.join(', ')}`);
    for (const [p, r] of pending) assert.ok(typeof r.reason === 'string' && r.reason.length >= 12, `待铺 ${p} 缺一句像样的理由（空理由＝永久放行）`);
    // ── 导出面：列名与列序**整份钉死**（改名/换序/多加一列都判红）───────────────
    // lead 2026-12-04 批准加 execSpanMs/gpuBusyMs，Lane A 同日对齐插位（紧跟 gpuMs）。
    // 这里写死一份期望数组而不是"从词表之家现取"：现取的话，词表之家被改成什么样都永远通过。
    const EXPECTED_COLUMNS = [
      'seq', 'ts', 'kind', 'runId', 'provider', 'service', 'recipe', 'scene', 'sessionId',
      'outcome', 'taxonomy', 'gpuMs', 'execSpanMs', 'gpuBusyMs', 'vramMs', 'vramPeakMiB', 'queueWaitMs', 'rule', 'actor', 'cancelledBy',
    ];
    assert.deepEqual([...PHYSICAL_COLUMNS], EXPECTED_COLUMNS, '导出列名或列序与批准稿不一致（加列要 lead 点头，换序也要）');
    assert.ok(PHYSICAL_COLUMNS.includes('gpuMs'), '旧列必须留着：历史导出文件的列名不能断');
    // 禁止"顺手加列"的机判继续留着：白名单之外的任何新列名出现即红（判据侧靠它当白名单）
    const { createLedgers } = await import('./index.mjs');
    const { domains: dom2 } = boot();
    const L2 = createLedgers({ domains: dom2, clock: CLOCK });
    const face = await L2.exportEvents({});
    assert.deepEqual(face.columns, EXPECTED_COLUMNS, '导出实现自己拼了一份列，没走词表之家');
    assert.deepEqual(face.columns.filter((c) => !EXPECTED_COLUMNS.includes(c)), [], '导出面出现白名单外的列 = 顺手加列');
    // **唯一出处**：导出实现里不许另抄一份列名字面量（Lane A 查出他家替身抄了一份 ⇒ 白名单判据变恒等式）
    const statsSrc = readFileSync(new URL('./stats_ledger.mjs', import.meta.url), 'utf8').replace(/\s+/g, ' ');
    assert.match(statsSrc, /columns:\s*\[\s*\.\.\.PHYSICAL_COLUMNS\s*\]/, '导出列必须直接来自 PHYSICAL_COLUMNS，中间不许有第二份清单');
    assert.ok(!/'vramMs',\s*'vramPeakMiB',\s*'queueWaitMs'/.test(statsSrc), 'stats_ledger 里出现另抄的列名字面量清单 ⇒ 白名单判据会退化成恒等式');
    // ── 弃用别名要**在导出面与指标面上看得见**（只写在注释里，新写路径误用判不到）──
    assert.deepEqual(face.deprecatedColumns, ['gpuMs'], `导出面要标出弃用列，实得 ${JSON.stringify(face.deprecatedColumns)}`);
    assert.match(String(face.columnNotes?.gpuMs || ''), /deprecated_alias→execSpanMs/, `表头要带弃用别名说明，实得 ${JSON.stringify(face.columnNotes)}`);
    const mt = await L2.metrics();
    assert.deepEqual(mt.usageCaliber?.deprecated, ['gpuMs'], '指标面也要标弃用别名');
    assert.equal(mt.usageCaliber?.alias?.gpuMs, 'execSpanMs', '指标面要说清权威字段是谁');
    // ── **未观测 ≠ 0**（Lane A 的验收点）：没有 busy 样本时合计是 null，不是 0 ──
    assert.equal(mt.usage.gpuBusyMs, null, `无 busy 样本时 metrics 合计必须是 null，写 0 会被读成"测到了零占用"`);
    assert.equal(mt.usage.gpuBusySamples, 0);
    const ag = await L2.recomputeAgg();
    assert.equal(ag.totals.gpuBusyMs, null, 'agg totals 同理：未观测给 null，不许拿 0 冒充测到');
    for (const f of ['execSpanMs', 'gpuBusyMs', 'gpuMs', 'vramMs', 'queueWaitMs']) {
      assert.ok(!(typeof ag.totals[f] === 'number' && Number.isNaN(ag.totals[f])), `totals.${f} = NaN（初始化漏了字段，指标静默变垃圾）`);
    }
    // 有了 busy 样本就要如实合计（正控：防我把 null 口径写成"永远 null"糊过去）
    // 正控用 **submit** 事件（metrics 的用量只算分母内的 submit；agg 是 Σ 全部事件，两个口径本来就不同）
    await L2.appendStat({ kind: 'submit', provider: 'comfyui', recipe: 't2i-basic', scene: 'cat', runId: 'mr-busy-1', outcome: 'succeeded', usage: { execSpanMs: 59126, gpuBusyMs: 41000, gpuMs: 59126 } });
    const ag2 = await L2.recomputeAgg();
    assert.equal(ag2.totals.gpuBusyMs, 41000, '有样本时 busy 要如实合计');
    assert.equal(ag2.totals.gpuBusySamples, 1);
    assert.equal(ag2.totals.execSpanMs, 59126, 'ΣexecSpanMs 要进 totals（判据侧要拿它对账）');
    const mt2 = await L2.metrics();
    assert.equal(mt2.usage.gpuBusyMs, 41000, 'metrics 与 agg 的 busy 口径必须一致');
    assert.deepEqual(mt2.usageCaliber.unobserved, [], '有样本了还标未观测 = 口径写死');
    // 两个口径必须**各自钉住**（不钉住的话，下次有人拿 metrics.usage 去对 agg.totals 会误报"账不平"）
    await L2.appendStat({ kind: 'settle', provider: 'comfyui', recipe: 't2i-basic', scene: 'cat', runId: 'mr-busy-2', outcome: 'succeeded', usage: { execSpanMs: 75841, gpuBusyMs: 19000 } });
    const mt3 = await L2.metrics();
    const ag3 = await L2.recomputeAgg();
    assert.equal(mt3.usage.execSpanMs, 59126, 'metrics 只该算分母内 submit 的物理量（attempt 口径）');
    assert.equal(ag3.totals.execSpanMs, 59126 + 75841, 'agg 是 Σ 全部事件（含 settle），口径与 metrics 不同');
    assert.equal(ag3.totals.gpuBusyMs, 41000 + 19000, 'ΣgpuBusyMs 要进 agg totals 供判据侧对账');
    assert.match(String(mt3.usageCaliber?.scope || ''), /attempt|submit/, '两个口径的差别必须在指标面上写明，否则下游一定拿它们互相对账');
    return { detail: `USAGE_FIELDS=${USAGE_FIELDS.length} 项、别名 gpuMs→execSpanMs；字段表覆盖 ${USAGE_FIELDS.length * 2} 条（必填 ${[...paths].filter((p) => p.startsWith('usage.')).length} + 待铺 ${pending.size}）；导出面未加列` };
  });

  await test('PEER_CONTRACT 是"200 但不合契约"：与 PEER_FAULT、IPC BAD_RESPONSE 三方不得互相冒充', async () => {
    const { PRE_SUBMIT_REJECT_CODES } = await import('./vocab.mjs');
    assert.ok(FAILURE_CODES.includes('PEER_CONTRACT'), 'PEER_CONTRACT 必须在 FAILURE_CODES（lead 批准 2026-12-04）');
    assert.ok(FAILURE_CODES.includes('PEER_FAULT'), 'PEER_FAULT 同时在表（5xx 那一格）');
    assert.ok(!FAILURE_CODES.includes('BAD_RESPONSE'), 'IPC 的 BAD_RESPONSE 不许进 run 级表');
    assert.ok(!PRE_SUBMIT_REJECT_CODES.includes('PEER_CONTRACT'), '对端交付不合格是提交后的事，不许进提交前拒绝码表');
    // 真实使用处（不许当预留词）
    const srcRoot = new URL('../', import.meta.url);
    const files = [];
    const walk = (rel) => {
      for (const e of readdirSync(new URL(rel, srcRoot), { withFileTypes: true })) {
        const p2 = `${rel}${e.name}`;
        if (e.isDirectory()) walk(`${p2}/`);
        else if (e.name.endsWith('.mjs')) files.push({ f: p2, src: readFileSync(new URL(p2, srcRoot), 'utf8') });
      }
    };
    walk('');
    assert.ok(files.length >= 40, `只扫到 ${files.length} 个 src 文件 ⇒ 本条机检已哑`);
    const users = files.filter((x) => /fleetError\(\s*'PEER_CONTRACT'|code:\s*'PEER_CONTRACT'/.test(x.src));
    assert.ok(users.length >= 1, `PEER_CONTRACT 没有使用处 = taxonomy 里的死词（Lane A 那条判据正红着等它）`);
    const site = users[0].src;
    // 分格不许塌：5xx → PEER_FAULT，200 → PEER_CONTRACT，两者都写在同一个判定单元里
    assert.match(site, /status\s*>=\s*500/, '5xx 那一格必须仍在同处判定');
    assert.match(site, /status\s*===\s*200/, '200 那一格必须仍在同处判定');
    assert.match(site, /do_not_retry/, '200-不合契约要写明不该盲目重试（与 5xx 的可重试性不同）');
    // 出处注释写清三方区别
    const vsrc = readFileSync(new URL('./vocab.mjs', import.meta.url), 'utf8');
    const i = vsrc.indexOf("'PEER_CONTRACT'");
    assert.ok(i > 0, 'vocab 里没有 PEER_CONTRACT');
    const blk = vsrc.slice(Math.max(0, i - 1800), i);
    assert.match(blk, /200 但应答不合契约|200 但/, '出处要写明它是 200 不合契约');
    assert.match(blk, /PEER_FAULT/, '出处要与 PEER_FAULT（5xx）分开');
    assert.match(blk, /BAD_RESPONSE/, '出处要与 IPC 的 BAD_RESPONSE（帧格式坏）分开');
    assert.match(blk, /BAD_SPEC/, '出处要与 BAD_SPEC（我方入参不合规）分开');
    // 判据侧消费：只报不卡（那是另一条线的进度），但必须看得见
    const acceptDir = new URL('../../../tools/accept/', import.meta.url);
    let consumers = [];
    try {
      for (const f of readdirSync(acceptDir, { recursive: true }).map(String).filter((f) => f.endsWith('.mjs'))) {
        if (/PEER_CONTRACT/.test(readFileSync(new URL(f, acceptDir), 'utf8'))) consumers.push(f);
      }
    } catch { consumers = ['<扫描域取不到>']; }
    return { detail: `run 级在用（${users[0].f}：200/5xx 同处分格）；三词互不冒充；判据侧 ${consumers.length} 个文件引用` };
  });

  await test('两个用量口径端给人看必须带标签：扫「裸用 metrics().usage 不带 scope」（lead 2026-12-04 拍）', async () => {
    const { readFileSync: rd, readdirSync: ls } = await import('node:fs');
    /**
     * 消费单元 = **变量最近一次赋值来自 metrics()** 的那些 `.usage` 读法（单遍流敏感；
     * 多遍建表会让后面同名变量的赋值覆盖前面，把 `baseManifest()` 的 `m.usage` 也误判成裸用 —— 真踩过）。
     * 标签 = 读取点上方 4 行内出现 usageCaliber / scope / 口径。
     */
    const scan = (src, file) => {
      const lines = src.split('\n');
      const LABEL = /usageCaliber|\bscope\b|口径/;
      const kind = new Map();
      const off = [];
      let metricsVars = 0;
      lines.forEach((l, i) => {
        const isM = /=[^;\n]*\bmetrics\s*\(/.test(l);
        for (const m of l.matchAll(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)|(?:^|[;{}]\s*)([A-Za-z_$][\w$]*)\s*=(?!=|>)/g)) {
          const nm = m[1] || m[2];
          if (!nm || (nm === 'usage' && isM)) continue;
          const was = kind.get(nm) === 'metrics';
          kind.set(nm, isM ? 'metrics' : 'other');
          if (isM && !was) metricsVars++;
        }
        const d = l.match(/(?:const|let|var)\s*\{([^}]*)\}\s*=\s*[^;\n]*\bmetrics\s*\(/);
        if (d && !/\busageCaliber\b/.test(d[1])) {
          for (const raw of d[1].split(',')) if (raw.trim().split(':').pop().trim() === 'usage') off.push(`${file}:${i + 1} 解构把 usage 从 metrics() 拆出来却没带 usageCaliber`);
        }
        for (const m of l.matchAll(/([A-Za-z_$][\w$]*)\s*(?:\?\.)?\.\s*usage\b/g)) {
          if (kind.get(m[1]) !== 'metrics') continue;
          if (!LABEL.test(lines.slice(Math.max(0, i - 4), i + 2).join('\n'))) off.push(`${file}:${i + 1} 裸用 ${m[1]}.usage（上方 4 行内无口径标签）`);
        }
      });
      return { off, metricsVars };
    };
    const filesUnder = (relDir) => {
      const out = [];
      const walk = (d) => {
        for (const e of ls(new URL(d, new URL('../', import.meta.url)), { withFileTypes: true })) {
          const p = `${d}${e.name}`;
          if (e.isDirectory()) { if (e.name !== 'node_modules') walk(`${p}/`); }
          else if (e.name.endsWith('.mjs')) out.push(p);
        }
      };
      walk(relDir);
      return out;
    };
    // ① 硬闸只卡我名下（别人名下改了实现不该让我这条判据红 —— 只报不卡，见 peerNote 那条先例）
    const mine = ['ledgers/', 'fleet/'].flatMap((dir) => filesUnder(dir))
      .concat(['accept-impl/ledgers.mjs', 'accept-impl/fleet.mjs']);
    assert.ok(mine.length >= 20, `只扫到我名下 ${mine.length} 个文件 ⇒ 本条机检已哑（目录改名会让它悄悄变成空扫）`);
    const mineOff = [];
    let mineMetricsVars = 0;
    for (const f of mine) {
      const r = scan(rd(new URL(f, new URL('../', import.meta.url)), 'utf8'), f);
      mineOff.push(...r.off);
      mineMetricsVars += r.metricsVars;
    }
    assert.ok(mineMetricsVars >= 1, `我名下没有任何 metrics() 取值点（${mineMetricsVars}）⇒ 扫了个空域，本条机检已哑`);
    assert.deepEqual(mineOff, [], `裸用 metrics().usage 而不带口径标签：数字本身没错，**丢掉标签就是错**\n${mineOff.join('\n')}`);
    // ② 全域只报不卡（core / providers / 判据侧都在扫域里，他们的进度不该让我红）
    const peerFiles = filesUnder('core/').concat(filesUnder('providers/'), filesUnder('accept-impl/'));
    const peerOff = peerFiles.flatMap((f) => scan(rd(new URL(f, new URL('../', import.meta.url)), 'utf8'), f).off);
    // ③ **反证**：扫不到任何东西的扫描器比没有扫描器更糟（它给人"已经查过"的错觉）
    // 夹具放 **JSON** 而不是本文件：扫描域是 *.mjs，夹具写在这里会被自己的扫描抓到（真撞过），
    // 而给扫描器开"跳过这一段"的豁免口子 = 让扫描器自己失明。
    const FIX = readJson('./caliber-scan-fixtures.json');
    assert.ok(Array.isArray(FIX.cases) && FIX.cases.length >= 6, `反证夹具只剩 ${FIX?.cases?.length} 条 ⇒ 扫描器失去反证，本条机检已哑`);
    for (const c of FIX.cases) {
      const got = scan(c.src, 'proof.mjs').off.length > 0;
      assert.equal(got, !!c.want, `反证「${c.name}」不过：期望${c.want ? '报' : '不报'}，实得${got ? '报' : '不报'} ⇒ 扫描器已失效`);
    }
    assert.ok(FIX.cases.some((c) => c.want === true) && FIX.cases.some((c) => c.want === false), '反证必须正反都有（只有一种等于没反证）');
    // ④ 标签本身必须存在且说清两个口径（否则"带标签"是句空话）
    const { createLedgers } = await import('./index.mjs');
    const L = createLedgers({ domains: boot().domains, clock: CLOCK });
    const scope = String((await L.metrics()).usageCaliber?.scope || '');
    assert.ok(scope.length >= 8, `metrics().usageCaliber.scope 缺失或太短（${JSON.stringify(scope)}）⇒ 上面那条"带标签"没有可比对的标签`);
    assert.match(scope, /submit|attempt/, 'scope 要说清 metrics 的用量是分母内 submit');
    assert.match(scope, /recomputeAgg|全部事件|Σ/, 'scope 要指出"Σ 全部事件"是另一个口径、去哪儿取');
    return { detail: `我名下 ${mine.length} 个文件 / metrics 取值点 ${mineMetricsVars} 个 / 裸用 ${mineOff.length}；扫域外（core+providers+accept-impl ${peerFiles.length} 个文件）报 ${peerOff.length} 条不卡：${peerOff.slice(0, 2).join(' ; ') || '无'}；反证 6 条全对` };
  });

  const failed = results.filter((r) => !r.ok);
  process.stdout.write(`summary: pass=${results.filter((r) => r.ok).length} fail=${failed.length}\n`);
  process.stdout.write(`verdict:${failed.length ? 'fail' : 'pass'}\n`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => {
  process.stdout.write(`verdict:crash\n${e && e.stack || e}\n`);
  process.exit(3);
});
