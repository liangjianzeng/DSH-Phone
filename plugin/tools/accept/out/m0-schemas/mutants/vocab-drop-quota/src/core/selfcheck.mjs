#!/usr/bin/env node
// core 侧自检（M2-02 · refPaths TTL 清扫器 + 真删除四步）
// ────────────────────────────────────────────────────────────────────────────
// 钉死 design-implementation.md §2.6a / M2-02 行的判据（TTL 清扫器落地后补断言那三条）：
//   ① TTL 到期 ⇒ 文件在"引擎目录"里**真消失**（deleteFile 收到调用＝真删除出口被走）且写 purge 事件；
//   ② 越白名单路径 ⇒ EGRESS_DENIED 且**未发出**（deleteFile 零次调用）；
//   ③ consent.revokedAt 非空 ⇒ 跳过等待**立即** purge（rule:'revoked'，无视 expiresAt 未到）；
//   另加：expiresAt:null 永不被 TTL 扫到；四步缺一不算删除（故障注入反证）；
//         删除出口未注入 ⇒ 整轮拒（DEPENDENCY_MISSING，不 fallback 裸 fs）。
// 取证只写 os.tmpdir（不落仓库），默认退出即删。
//
// 用法：node dsh-media-core/src/core/selfcheck.mjs [--keep]
'use strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import { createSelfcheckHarness } from '../tools/selfcheck_skeleton.mjs';
import { createLedgers } from '../ledgers/index.mjs';
import { createRefTtlSweeper, withinEngineRoots, PURGE_RULES, VOICEPRINT_REF_TTL_MS, REF_TTL_STEPS } from './ref_ttl.mjs';
import { createRefDeleteChannel } from './ref_delete.mjs';

const h = createSelfcheckHarness({ script: 'src/core/selfcheck.mjs', expectedCases: 49 });
const ok = h.ok;

const HERE = path.dirname(fileURLToPath(import.meta.url));
const keep = process.argv.includes('--keep');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-core-selfcheck-'));
const cleanup = () => { if (!keep) fs.rmSync(scratch, { recursive: true, force: true }); };
process.on('exit', cleanup);

// ── 宿主同签名的 KvTable 替身（与 ledgers/selftest.mjs 同款：无 append 原语、update 要求 key 存在）──
function makeDomainStore() {
  const files = new Map();
  const read = (t) => JSON.parse(JSON.stringify(files.get(t) || {}));
  const write = (t, o) => files.set(t, JSON.parse(JSON.stringify(o)));
  return {
    openDomain({ tables }) {
      const table = (name) => ({
        async put(k, v) { const t = read(name); t[k] = v; write(name, t); return { key: k }; },
        async get(k) { return read(name)[k] ?? null; },
        async keys() { return Object.keys(read(name)); },
        async entries() { return Object.entries(read(name)); },
        async size() { return Object.keys(read(name)).length; },
        async update(k, p) { const t = read(name); if (!(k in t)) throw new Error(`update 要求 key 已存在：${name}/${k}`); t[k] = typeof p === 'function' ? p(t[k]) : { ...t[k], ...p }; write(name, t); return t[k]; },
        async delete(k) { const t = read(name); const had = k in t; delete t[k]; write(name, t); return had; },
      });
      return { table, global: { async get() { return read('__global'); }, async set(v) { write('__global', v); return v; } } };
    },
  };
}

// 六张域里本自检只用 runs/stats/services/assets 四张（media_models/quota 用不到）
const NOW0 = 1764752013000;
let clockNow = NOW0;
const clock = () => clockNow;

// 每个用例独立 boot（域/账本/store 全部重来）：用例间不共享事实，
// 否则前一个用例造的 run（比如 72h 后到期的登记项）会污染后一个用例的 due/denied 计数。
let ds, domains, LEDGERS, store;
function boot() {
  ds = makeDomainStore();
  domains = {
    runs: ds.openDomain({ tables: ['runs', 'archive'] }),
    stats: ds.openDomain({ tables: ['events', 'agg'] }),
    assets: ds.openDomain({ tables: ['manifests', 'bySession', 'deleted'] }),
    services: ds.openDomain({ tables: ['services', 'egress_log'] }),
  };
  LEDGERS = createLedgers({ domains, clock });           // ← clock 必须注入：expiresAt 由账本按它算
  store = {
    ...LEDGERS.asCoreStore(),
    manifestsTable: () => domains.assets.table('manifests'),
    bySessionTable: () => domains.assets.table('bySession'),
    deletedTable: () => domains.assets.table('deleted'),
    servicesTable: () => domains.services.table('services'),
    egressLogTable: () => domains.services.table('egress_log'),
    ledgers: LEDGERS,
  };
  clockNow = NOW0;
}
boot();

// 引擎目录（白名单根）：scratch/engine/{uploads,output}；白名单外：scratch/outside
const ENGINE_ROOT = path.join(scratch, 'engine');
const OUTSIDE = path.join(scratch, 'outside');
fs.mkdirSync(path.join(ENGINE_ROOT, 'uploads'), { recursive: true });
fs.mkdirSync(OUTSIDE, { recursive: true });
const engineFile = (name) => path.join(ENGINE_ROOT, 'uploads', name);
const writeEngineFile = (name, content = 'voiceprint-bytes') => { const p = engineFile(name); fs.writeFileSync(p, content); return p; };

// 删除唯一出口的替身：**只删白名单内的文件并记调用**（真实现是 egress HTTP/subprocess，由 lead 接）
function makeDeleteSpy() {
  const calls = [];
  const fn = async ({ path: p }) => {
    calls.push(p);
    if (!withinEngineRoots(p, [ENGINE_ROOT])) throw new Error(`spy deleteFile 收到白名单外路径：${p}`);
    fs.rmSync(p, { force: true });
    return { deleted: true };
  };
  return { fn, calls };
}

async function purgeEvents() {
  const rows = [];
  for (const [, e] of await store.eventsTable().entries()) if (e.kind === 'purge') rows.push(e);
  return rows;
}

async function seedRun(runId, { service = 'geekpro-comfy', engine = 'comfyui', refs = [], artifacts = [], state = 'succeeded' } = {}) {
  await LEDGERS.putRun({
    runId, owner: 'ses-self', sessionId: 'ses-self', turn: 1, provider: 'music', service, endpoint: 'http://100.75.247.55:8188',
    idemKey: `idem-${runId}`, state, dispatch: 'queued', attempt: 1, artifacts,
    recovery: { restartCount: 0 }, refPaths: [],
  });
  if (refs.length) await LEDGERS.registerRefPaths(runId, refs, { ttlMs: VOICEPRINT_REF_TTL_MS });
}

async function seedService(name, modelRoots) {
  await store.servicesTable().put(name, { name, type: 'comfyui', mode: 'external', endpoint: 'http://x:8188', modelRoots });
}

async function seedManifest(assetId, { revokedAt = null } = {}) {
  await store.manifestsTable().put(assetId, {
    id: assetId, kind: 'audio', compliance: { consent: { granted: true, scope: ['voiceprint'], evidenceRef: 'cred:consent/x', grantedAt: NOW0, revokedAt }, visibility: 'private', ttlMs: VOICEPRINT_REF_TTL_MS, purgedAt: null },
  });
}

function mkSweep(overrides = {}) {
  const spy = makeDeleteSpy();
  const sweeper = createRefTtlSweeper({ store, clock, log: () => {}, appendStat: (b) => LEDGERS.appendStat(b), deleteFile: spy.fn, ...overrides });
  return { sweeper, spy };
}

/** 每个用例开头：独立 boot + 登记白名单 service（用例间零共享）。 */
const fresh = async () => { boot(); await seedService('geekpro-comfy', [ENGINE_ROOT]); };

// ── 用例 ─────────────────────────────────────────────────────────────────────
const main = async () => {
  // 1. 白名单纯函数：根边界落在分隔符上（/root 不罩 /rootkit）；.. 消解后越界也拒
  await h.withCase('1 withinEngineRoots：根边界/越界/相对路径', async () => {
    fresh();
    ok('1a 根内路径放行', withinEngineRoots('/engine/uploads/a.wav', ['/engine']) === true);
    ok('1b 根边界不罩同名前缀目录', withinEngineRoots('/enginekit/x.wav', ['/engine']) === false);
    ok('1c 根自身放行', withinEngineRoots('/engine', ['/engine']) === true);
    ok('1d .. 消解后越界拒', withinEngineRoots('/engine/uploads/../../etc/passwd', ['/engine']) === false);
    ok('1e 非字符串/空拒', withinEngineRoots('', ['/engine']) === false && withinEngineRoots(null, ['/engine']) === false);
    ok('1f 空 roots 一律拒', withinEngineRoots('/engine/a', []) === false);
  });

  // 2. 登记：provider 只报 path，expiresAt 由账本按 ttlMs 算（72h），重复登记幂等
  await h.withCase('2 registerRefPaths：expiresAt 由 core 按 ttlMs 算 + 幂等', async () => {
    fresh();
    clockNow = NOW0;
    await seedRun('mr-reg1', { refs: [{ path: engineFile('reg.wav'), engine: 'comfyui' }] });
    const r = await store.runsTable().get('mr-reg1');
    ok('2a expiresAt = now + 72h', r.refPaths.length === 1 && r.refPaths[0].expiresAt === NOW0 + VOICEPRINT_REF_TTL_MS, `expiresAt=${r.refPaths[0]?.expiresAt}`);
    ok('2b VOICEPRINT_REF_TTL_MS = 72h', VOICEPRINT_REF_TTL_MS === 72 * 3600 * 1000);
    await LEDGERS.registerRefPaths('mr-reg1', [{ path: engineFile('reg.wav'), engine: 'comfyui' }], { ttlMs: VOICEPRINT_REF_TTL_MS });
    const r2 = await store.runsTable().get('mr-reg1');
    ok('2c 重复登记幂等', r2.refPaths.length === 1);
  });

  // 3. TTL 到期：真删除（deleteFile 被走、文件消失）+ purge 事件 rule:'ttl' + 登记项摘除
  await h.withCase('3 TTL 到期 ⇒ 真消失 + purge{rule:ttl} + index 摘除', async () => {
    fresh();
    clockNow = NOW0;
    const p = writeEngineFile('ttl-due.wav');
    await seedRun('mr-ttl1', { refs: [{ path: p, engine: 'comfyui' }] });
    clockNow = NOW0 + VOICEPRINT_REF_TTL_MS + 1;                 // 到期
    const { sweeper, spy } = mkSweep();
    const out = await sweeper.sweep({ now: clockNow });
    ok('3a due=1 purged=1', out.due === 1 && out.purged === 1, JSON.stringify({ due: out.due, purged: out.purged }));
    ok('3b 文件真消失（不是占位/不是假删除）', !fs.existsSync(p));
    ok('3c deleteFile 恰好一次', spy.calls.length === 1 && spy.calls[0] === p, JSON.stringify(spy.calls));
    const evs = await purgeEvents();
    const last = evs.at(-1);
    ok('3d purge 事件 rule=ttl outcome=success', last?.kind === 'purge' && last.rule === 'ttl' && last.outcome === 'success' && last.runId === 'mr-ttl1', JSON.stringify(last ?? null));
    const r = await store.runsTable().get('mr-ttl1');
    ok('3e refPaths 登记项已摘（index 步）', r.refPaths.length === 0);
  });

  // 4. 未到期：零动作（不删、不写 purge）
  await h.withCase('4 未到期 ⇒ 不动', async () => {
    fresh();
    clockNow = NOW0;
    const p = writeEngineFile('ttl-future.wav');
    await seedRun('mr-ttl2', { refs: [{ path: p, engine: 'comfyui' }] });
    const { sweeper, spy } = mkSweep();
    const out = await sweeper.sweep({ now: NOW0 + 1000 });
    ok('4a due=0', out.due === 0);
    ok('4b 文件还在', fs.existsSync(p));
    ok('4c deleteFile 零次', spy.calls.length === 0);
  });

  // 5. expiresAt:null（无期限，非真人素材）⇒ TTL 永扫不到；manual 点名才删
  await h.withCase('5 expiresAt:null 永不被 TTL 扫到', async () => {
    fresh();
    clockNow = NOW0;
    const p = writeEngineFile('no-ttl.wav');
    await seedRun('mr-nottl', { refs: [{ path: p, engine: 'comfyui', expiresAt: null }] });
    const { sweeper, spy } = mkSweep();
    const out = await sweeper.sweep({ now: NOW0 + 400 * 24 * 3600 * 1000 });
    ok('5a due=0（无期限不进 TTL 候选）', out.due === 0 && spy.calls.length === 0);
    const out2 = await sweeper.sweep({ now: clockNow, runId: 'mr-nottl', rule: 'manual' });
    ok('5b manual 点名 ⇒ 真删 + rule:manual', out2.purged === 1 && !fs.existsSync(p), JSON.stringify(out2.results));
    const evs = (await purgeEvents()).filter((e) => e.runId === 'mr-nottl').at(-1);
    ok('5c purge rule=manual', evs?.rule === 'manual' && evs?.outcome === 'success');
  });

  // 6. 越白名单：EGRESS_DENIED 且 deleteFile 零次；登记项保留（不静默）
  await h.withCase('6 越白名单 ⇒ EGRESS_DENIED 且未发出', async () => {
    fresh();
    clockNow = NOW0;
    const bad = path.join(OUTSIDE, 'evil.wav');
    fs.writeFileSync(bad, 'x');
    await seedRun('mr-evil', { refs: [{ path: bad, engine: 'comfyui' }] });
    clockNow = NOW0 + VOICEPRINT_REF_TTL_MS + 1;
    const { sweeper, spy } = mkSweep();
    const out = await sweeper.sweep({ now: clockNow });
    ok('6a denied=1 purged=0', out.denied === 1 && out.purged === 0, JSON.stringify(out.results));
    ok('6b deleteFile 零次（未发出）', spy.calls.length === 0);
    ok('6c 白名单外文件原样还在', fs.existsSync(bad));
    const r = await store.runsTable().get('mr-evil');
    ok('6d 登记项保留（下轮还拒，不静默）', r.refPaths.length === 1);
    const evs = await purgeEvents();
    const last = evs.at(-1);
    ok('6e purge 事件 outcome=denied', last?.kind === 'purge' && last.outcome === 'denied' && last.runId === 'mr-evil');
  });

  // 7. service 未登记 / modelRoots 未登记 ⇒ 同样拒（没有白名单＝没有可删凭据）
  await h.withCase('7 service/modelRoots 未登记 ⇒ 拒', async () => {
    fresh();
    clockNow = NOW0;
    const p = writeEngineFile('norec.wav');
    await seedRun('mr-norec', { service: 'ghost-service', refs: [{ path: p, engine: 'comfyui' }] });
    clockNow = NOW0 + VOICEPRINT_REF_TTL_MS + 1;
    const { sweeper, spy } = mkSweep();
    const out = await sweeper.sweep({ now: clockNow });
    ok('7a denied=1', out.denied === 1 && out.purged === 0);
    ok('7b deleteFile 零次', spy.calls.length === 0);
    await seedService('noroots-svc', null);
    await seedRun('mr-noroots', { service: 'noroots-svc', refs: [{ path: p, engine: 'comfyui' }] });
    const out2 = await sweeper.sweep({ now: clockNow });
    ok('7c modelRoots=null ⇒ 也拒', out2.denied >= 1 && fs.existsSync(p));
  });

  // 8. revokedAt 非空 ⇒ 无视 expiresAt 未到，立即 purge（rule:'revoked'）
  await h.withCase('8 consent.revokedAt ⇒ 立即 purge（跳过等待）', async () => {
    fresh();
    clockNow = NOW0;
    const p = writeEngineFile('revoked.wav');
    await seedManifest('sha256:revoked1', { revokedAt: NOW0 });
    await seedRun('mr-revoked', { refs: [{ path: p, engine: 'comfyui' }], artifacts: ['sha256:revoked1'] });
    const { sweeper, spy } = mkSweep();
    const out = await sweeper.sweep({ now: NOW0 + 1000 });               // 远未到 72h
    ok('8a due=1 purged=1（未到期也删）', out.due === 1 && out.purged === 1, JSON.stringify(out.results));
    ok('8b 文件真消失', !fs.existsSync(p) && spy.calls.length === 1);
    const evs = await purgeEvents();
    const last = evs.at(-1);
    ok('8c purge rule=revoked', last?.rule === 'revoked' && last?.outcome === 'success');
  });

  // 9. 四步缺一不算删除（故障注入：跳过 bytes ⇒ 不得报 deleted，登记项放回）
  await h.withCase('9 四步反证：fault 跳过 bytes ⇒ 不算删除', async () => {
    fresh();
    clockNow = NOW0;
    const p = writeEngineFile('fault-bytes.wav');
    await seedRun('mr-fault1', { refs: [{ path: p, engine: 'comfyui' }] });
    clockNow = NOW0 + VOICEPRINT_REF_TTL_MS + 1;
    const { sweeper, spy } = mkSweep({ faults: { refTtlSkipStep: 'bytes' } });
    const out = await sweeper.sweep({ now: clockNow });
    const r0 = out.results[0];
    ok('9a deleted=false', r0.deleted === false, JSON.stringify(r0));
    ok('9b bytes 步标记未完成', r0.steps.find((s) => s.step === 'bytes')?.done === false);
    ok('9c 文件还在（没删成）', fs.existsSync(p));
    ok('9d 登记项放回（追踪不断）', (await store.runsTable().get('mr-fault1')).refPaths.length === 1);
    const evs = await purgeEvents();
    ok('9e 有 purge 事件且 outcome=failed（不许静默）', evs.some((e) => e.runId === 'mr-fault1' && e.outcome === 'failed'));
  });

  // 10. 四步全中才算删除（REF_TTL_STEPS 与 gc 同口径 + 每步 done）
  await h.withCase('10 四步口径：REF_TTL_STEPS 全 done 才 deleted', async () => {
    fresh();
    ok('10a 步骤名与 gc 同口径', JSON.stringify([...REF_TTL_STEPS]) === JSON.stringify(['index', 'bytes', 'derivatives', 'purge_event']));
    clockNow = NOW0;
    const p = writeEngineFile('four-steps.wav');
    await seedRun('mr-steps', { refs: [{ path: p, engine: 'comfyui' }] });
    clockNow = NOW0 + VOICEPRINT_REF_TTL_MS + 1;
    const { sweeper } = mkSweep();
    const out = await sweeper.sweep({ now: clockNow });
    const r0 = out.results[0];
    ok('10b 四步全 done ⇒ deleted', r0.deleted === true && r0.steps.every((s) => s.done), JSON.stringify(r0.steps));
  });

  // 11. 删除出口未注入 ⇒ 整轮拒（DEPENDENCY_MISSING），不 fallback 裸 fs
  await h.withCase('11 deleteFile 未注入 ⇒ 整轮拒', async () => {
    fresh();
    const sweeper = createRefTtlSweeper({ store, clock, log: () => {}, appendStat: (b) => LEDGERS.appendStat(b), deleteFile: null });
    let e = null;
    try { await sweeper.sweep({ now: NOW0 }); } catch (x) { e = x; }
    ok('11a 抛 DEPENDENCY_MISSING', e?.code === 'DEPENDENCY_MISSING', String(e?.code));
  });

  // 12. 非法 rule / manual 不点名 ⇒ BAD_SPEC
  await h.withCase('12 rule 枚举与 manual 点名约束', async () => {
    fresh();
    const { sweeper } = mkSweep();
    let e1 = null; try { await sweeper.sweep({ rule: 'whatever' }); } catch (x) { e1 = x; }
    ok('12a 未知 rule ⇒ BAD_SPEC', e1?.code === 'BAD_SPEC');
    let e2 = null; try { await sweeper.sweep({ rule: 'manual' }); } catch (x) { e2 = x; }
    ok('12b manual 不点名 runId ⇒ BAD_SPEC', e2?.code === 'BAD_SPEC');
    ok('12c PURGE_RULES = ttl|revoked|manual（§2.6a 原文）', JSON.stringify([...PURGE_RULES]) === JSON.stringify(['ttl', 'revoked', 'manual']));
  });

  // 13. archive 里的 run 也扫（终态 30 天搬走之后 refPaths 仍是清扫依据）
  await h.withCase('13 archive 表的 refPaths 同样被扫', async () => {
    fresh();
    clockNow = NOW0;
    const p = writeEngineFile('archived.wav');
    await seedRun('mr-arch', { refs: [{ path: p, engine: 'comfyui' }] });
    // 搬进 archive（照 archiveOldRuns 的形状：archive put + runs delete）
    const run = await store.runsTable().get('mr-arch');
    await store.archiveTable().put('mr-arch', { ...run, archivedAt: clockNow });
    await store.runsTable().delete('mr-arch');
    clockNow = NOW0 + VOICEPRINT_REF_TTL_MS + 1;
    const { sweeper, spy } = mkSweep();
    const out = await sweeper.sweep({ now: clockNow });
    ok('13a archive 里的到期 ref 被删', out.purged === 1 && !fs.existsSync(p) && spy.calls.length === 1);
  });

  // 14. 相对路径 ⇒ 拒（无法证明落在白名单内）
  await h.withCase('14 相对路径 ⇒ EGRESS_DENIED', async () => {
    fresh();
    clockNow = NOW0;
    await seedRun('mr-rel', { refs: [{ path: 'engine/uploads/rel.wav', engine: 'comfyui' }] });
    clockNow = NOW0 + VOICEPRINT_REF_TTL_MS + 1;
    const { sweeper, spy } = mkSweep();
    const out = await sweeper.sweep({ now: clockNow });
    ok('14a denied=1 且零次删除', out.denied === 1 && spy.calls.length === 0, JSON.stringify(out.results));
  });

  // ── 15–19：M2-02 接线② 删除唯一出口（src/core/ref_delete.mjs，本地 realpath 复核通道）──
  // 通道语义：只删登记那条路径本身（symlink 删 symlink，绝不 realpath 解析到目标再删）；
  // 白名单判定复用 ref_ttl 的 withinEngineRoots；ENOENT 幂等成功。sweeper 的 deleteFile 契约
  // （ref_ttl.mjs:64/157）：`(p:{path,engine,service,endpoint,runId}) => Promise<any>`。
  await h.withCase('15 删除通道：白名单内文件真删 + 返回 deleted', async () => {
    fresh();
    clockNow = NOW0;
    const ch = createRefDeleteChannel({ servicesTable: () => store.servicesTable().entries() });
    const p = writeEngineFile('chan-real.wav');
    const r = await ch.deleteRefFile({ path: p, engine: 'comfyui', service: 'geekpro-comfy', endpoint: 'http://x:8188', runId: 'mr-chan1' });
    ok('15a deleted=true', r?.deleted === true, JSON.stringify(r));
    ok('15b 文件真消失', !fs.existsSync(p));
  });

  await h.withCase('16 删除通道：symlink 只删链、不解析到目标', async () => {
    fresh();
    clockNow = NOW0;
    const ch = createRefDeleteChannel({ servicesTable: () => store.servicesTable().entries() });
    const target = path.join(OUTSIDE, 'outside-target.wav');   // 目标在白名单**外**
    fs.writeFileSync(target, 'do-not-touch');
    const link = path.join(ENGINE_ROOT, 'uploads', 'chan-link.wav');
    fs.symlinkSync(target, link);                              // 白名单内的 symlink 指向白名单外
    const r = await ch.deleteRefFile({ path: link, engine: 'comfyui', service: 'geekpro-comfy', endpoint: 'http://x:8188', runId: 'mr-chan2' });
    ok('16a deleted=true', r?.deleted === true, JSON.stringify(r));
    ok('16b symlink 本身没了', !fs.existsSync(link) && !fs.lstatSync(link, { throwIfNoEntry: false }));
    ok('16c 目标还在（没被解析去删）', fs.existsSync(target));
  });

  await h.withCase('17 删除通道：service 未登记 ⇒ EGRESS_DENIED 拒删', async () => {
    fresh();
    clockNow = NOW0;
    const ch = createRefDeleteChannel({ servicesTable: () => store.servicesTable().entries() });
    const p = writeEngineFile('chan-norec.wav');
    let e = null;
    try { await ch.deleteRefFile({ path: p, engine: 'ghost-engine', service: 'ghost-service', runId: 'mr-chan3' }); } catch (x) { e = x; }
    ok('17a 抛 EGRESS_DENIED', e?.code === 'EGRESS_DENIED', String(e?.code));
    ok('17b 文件没被删', fs.existsSync(p));
  });

  await h.withCase('18 删除通道：相对路径 ⇒ EGRESS_DENIED 拒删', async () => {
    fresh();
    clockNow = NOW0;
    const ch = createRefDeleteChannel({ servicesTable: () => store.servicesTable().entries() });
    let e = null;
    try { await ch.deleteRefFile({ path: 'engine/uploads/rel.wav', engine: 'comfyui', service: 'geekpro-comfy', runId: 'mr-chan4' }); } catch (x) { e = x; }
    ok('18a 抛 EGRESS_DENIED', e?.code === 'EGRESS_DENIED', String(e?.code));
  });

  await h.withCase('19 删除通道：ENOENT 幂等成功（文件已不在＝已删）', async () => {
    fresh();
    clockNow = NOW0;
    const ch = createRefDeleteChannel({ servicesTable: () => store.servicesTable().entries() });
    const p = path.join(ENGINE_ROOT, 'uploads', 'chan-gone.wav');   // 不创建，直接删
    const r = await ch.deleteRefFile({ path: p, engine: 'comfyui', service: 'geekpro-comfy', endpoint: 'http://x:8188', runId: 'mr-chan5' });
    ok('19a deleted=true + alreadyGone', r?.deleted === true && r?.alreadyGone === true, JSON.stringify(r));
  });

  h.report({ script: 'src/core/selfcheck.mjs' });
};

main().catch((e) => { cleanup(); process.stdout.write(`verdict:crash\n${e && e.stack || e}\n`); process.exit(3); });