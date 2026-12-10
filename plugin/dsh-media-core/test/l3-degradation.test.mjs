'use strict';
// l3-degradation.test.mjs · W6 L3 降级链机检（Q6 默认；G3：每条 case 附注入法——怎么让它红）
// ────────────────────────────────────────────────────────────────────────────
// 跑法：node dsh-media-core/test/l3-degradation.test.mjs（独立可跑，零外部依赖——只用 node: 内建；
// kernel 级 case 用 fake domains（KvTable 内存形状，同 kernel-derive-wire.test 手法）。
// 覆盖：链三级各一（①reshoot ②broll ③swap）＋默认关不生效（现行为不回归）＋swap 标注在册
//       ＋事件纪律闭集＋场景缺席零副作用＋kernel 挂点④接线（开关缝/落账/data.degradation）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = new URL('../', import.meta.url).pathname;          // dsh-media-core/
const {
  createL3Degradation, planDegradation, buildDegradationEvent, swapManifestPatch,
  L3_CHAIN, L3_RULE, L3_SWAP_METHOD, L3_CONFIG_KEY, L3_OFF_NOTE,
} = await import(ROOT + 'src/core/l3-degradation.mjs');
const { STAT_KINDS } = await import(ROOT + 'src/ledgers/vocab.mjs');
const { publishBlockers } = await import(ROOT + 'src/core/manifest.mjs');
const { createMediaKernel } = await import(ROOT + 'src/core/kernel.mjs');

let pass = 0, fail = 0;
const t = async (name, fn) => {
  try { await fn(); pass++; console.log(`ok   ${name}`); }
  catch (e) { fail++; console.log(`FAIL ${name} — ${e?.message || e}`); }
};

// ── 模块级夹具（fake 账本/场景缝；零依赖底座的可测面）──
function mkL3Fixture({ sceneId = 'scene.l3', rec = null } = {}) {
  const events = [];
  const scenes = new Map();
  if (rec) scenes.set(sceneId, structuredClone(rec));
  let now = 1_700_000_000_000;
  const logs = [];
  const l3 = createL3Degradation({
    clock: () => now,
    log: (level, text) => logs.push({ level, text: String(text ?? '') }),
    appendStat: async (body) => { events.push(body); },
    readScene: async (id) => scenes.get(id) || null,
    writeScene: async (id, r) => { scenes.set(id, r); },
    maxReshoots: 3,
  });
  return { l3, events, scenes, logs, bump: (ms) => { now += ms; } };
}

// ── 链第①级：reshoot 补拍 ──────────────────────────────────────────────────
// G3 注入法：① buildDegradationEvent 的 rule 造新词（如 'degrade'）⇒ L3-1/L3-5 红（事件纪律断言）；
// ② LEVEL_NOTES.reshoot 删掉"free/0 配额成本"字样 ⇒ L3-1 红（计费诚信断言）；
// ③ planDegradation 的补拍用尽判据改成 reshootCount > maxReshoots ⇒ L3-2 红（边界断言）。
console.log('[L3-1] 链第①级 reshoot：L2 失败/超阈 ⇒ 补拍（同锚点重生成，free 计费诚信）');
await t('L3-1 reshoot 降级落账＋data.degradation 在册＋补拍免费注记＋warn 上屏', async () => {
  const f = mkL3Fixture({ sceneId: 'scene.l3-1', rec: { sceneId: 'scene.l3-1', status: 'active', data: {} } });
  const p = f.l3.plan({ level: 'reshoot', reshootCount: 0 });
  assert.equal(p.next, null, '补拍未用尽 ⇒ 仍在第①级（不跳级）');
  const r = await f.l3.degrade({ sceneId: 'scene.l3-1', assetId: 'sha256:abc', level: 'reshoot', shotLabel: '镜1', sessionId: 'ses_l3' });
  assert.equal(r.level, 'reshoot');
  assert.equal(r.method, null, 'reshoot 不是换脸 ⇒ method 不伪造');
  assert.equal(r.event.kind, 'settle');
  assert.equal(r.event.rule, L3_RULE, 'rule=l3_degradation（kind 用在册闭集词，不造新词）');
  assert.equal(r.event.scene, 'scene.l3-1');
  assert.ok(r.event.note.includes('free') && r.event.note.includes('0 配额成本'), '补拍恒 0 配额成本标注（计费诚信）');
  assert.equal(f.events.length, 1);
  const rec = f.scenes.get('scene.l3-1');
  assert.equal(rec.data.degradation.level, 'reshoot');
  assert.deepEqual(rec.data.degradation.chain, [...L3_CHAIN]);
  assert.equal(rec.data.degradation.history.length, 1, 'additive history（审计要看降级史）');
  assert.equal(rec.data.degradation.history[0].shotLabel, '镜1');
  assert.ok(f.logs.some((l) => l.level === 'warn' && l.text.includes('[l3]')), '降级必须 warn 上屏（G1 同构：不许静默）');
});

// ── 链第②级：B-roll＋字幕 ──────────────────────────────────────────────────
// G3 注入法：① 链序改成 broll→reshoot ⇒ L3-2 红；② brollAvailable 缺省改成 false ⇒ L3-2 红（素材在场不降 swap）。
console.log('[L3-2] 链第②级 broll：补拍用尽（reshootCount ≥ maxReshoots）⇒ B-roll＋字幕（成片仍存在）');
await t('L3-2 补拍用尽 ⇒ next=broll；broll 降级落账＋字幕兜底注记', async () => {
  const f = mkL3Fixture({ sceneId: 'scene.l3-2', rec: { sceneId: 'scene.l3-2', status: 'active', data: {} } });
  const exhausted = f.l3.plan({ level: 'reshoot', reshootCount: 3 });
  assert.equal(exhausted.next, 'broll', 'reshootCount=3 ≥ maxReshoots=3 ⇒ 补拍用尽降第②级');
  const stillOk = f.l3.plan({ level: 'reshoot', reshootCount: 2 });
  assert.equal(stillOk.next, null, 'reshootCount=2 < 3 ⇒ 不跳级（边界：≥ 才用尽）');
  const r = await f.l3.degrade({ sceneId: 'scene.l3-2', level: 'broll', shotLabel: '镜2' });
  assert.equal(r.level, 'broll');
  assert.ok(r.event.note.includes('字幕') && r.event.note.includes('成片仍存在'), 'B-roll＋字幕兜底注记（无脸画面，成片仍存在＋note）');
  assert.equal(f.scenes.get('scene.l3-2').data.degradation.history.at(-1).level, 'broll');
});

// ── 链第③级：swap（inswapper 换脸兜底）────────────────────────────────────
// G3 注入法：① swap 级 method 校验删掉 ⇒ L3-3 红（缺标注的换脸＝冒充保脸）；
// ② 链尾 next 造个第四级 ⇒ L3-3 红（耗尽如实说，不造第四级）。
console.log('[L3-3] 链第③级 swap：B-roll 素材不可用 ⇒ inswapper 换脸兜底（显式 method=\'swap\'）');
await t('L3-3 broll 不可用 ⇒ next=swap；swap 降级必须带 method=\'swap\'，缺标注响亮拒', async () => {
  const f = mkL3Fixture({ sceneId: 'scene.l3-3', rec: { sceneId: 'scene.l3-3', status: 'active', data: {} } });
  const p = f.l3.plan({ level: 'broll', brollAvailable: false });
  assert.equal(p.next, 'swap', '无非主体镜头帧/纯 B-roll 段 ⇒ 降第③级');
  const ok = f.l3.plan({ level: 'broll', brollAvailable: true });
  assert.equal(ok.next, null, 'B-roll 素材可用 ⇒ 第②级成立（不白降 swap）');
  const bad = await f.l3.degrade({ sceneId: 'scene.l3-3', level: 'swap' }).catch((e) => e.code);
  assert.equal(bad, 'BAD_SPEC', 'swap 缺 method 标注 ⇒ 响亮拒（换脸不许冒充保脸）');
  const r = await f.l3.degrade({ sceneId: 'scene.l3-3', level: 'swap', method: L3_SWAP_METHOD });
  assert.equal(r.method, 'swap');
  assert.ok(r.event.note.includes('换脸') && r.event.note.includes("method='swap'"), 'swap 注记：显式标注语义');
  const rec = f.scenes.get('scene.l3-3');
  assert.equal(rec.data.degradation.method, 'swap');
  assert.equal(rec.data.degradation.history.at(-1).method, 'swap');
  const tail = f.l3.plan({ level: 'swap' });
  assert.equal(tail.next, null); assert.equal(tail.exhausted, true, 'swap 是链尾 ⇒ 耗尽如实说');
});

// ── swap 标注在册：manifest 血缘补丁与 publish 闸门一致 ─────────────────────
// G3 注入法：① swapManifestPatch 删 degradationNotice ⇒ L3-4 红（publish 闸门 blocked 断言）；
// ② lineage.method 写成 'swap_face' 别名 ⇒ L3-4 红（标注词表断言）。
console.log("[L3-4] swap 标注在册：lineage.method='swap'＋truth.degradation 条目＋degradationNotice（publish 闸门不被挡）");
await t('L3-4 血缘补丁形状＋publishBlockers 不挡（对照：缺 notice 被挡）', async () => {
  const patch = swapManifestPatch({});
  assert.equal(patch.lineage.method, 'swap', 'manifest 血缘 method 位显式 swap');
  assert.deepEqual(patch.truth.degradation, [{ field: 'identity', method: 'swap' }], '设计 §5.3 原话形状');
  assert.ok(patch.truth.degradationNotice && patch.truth.degradationNotice.length, 'notice 非空（publish 闸门要求）');
  const withNotice = publishBlockers({ truth: patch.truth, compliance: {} });
  assert.ok(!withNotice.includes('truth.degradationNotice'), '带 notice ⇒ 不因降级被挡');
  const noNotice = publishBlockers({ truth: { degradation: patch.truth.degradation, degradationNotice: null }, compliance: {} });
  assert.ok(noNotice.includes('truth.degradationNotice'), '对照：缺 notice ⇒ 被挡（闸门在场）');
});

// ── 事件纪律：闭集词表＋级别词表＋场景缺席零副作用 ──────────────────────────
// G3 注入法：① 事件 kind 改成自造词 ⇒ L3-5 红（STAT_KINDS 闭集断言）；
// ② degrade 把 appendStat 挪到 readScene 之前 ⇒ L3-6 红（零副作用断言）。
console.log('[L3-5/6] 事件纪律＋失败纪律');
await t('L3-5 事件纪律：kind ∈ STAT_KINDS 闭集、rule 承载区分；level 词表外响亮拒', async () => {
  assert.ok(STAT_KINDS.includes('settle'), 'kind=settle 在册（不造新 kind——与 l2_eval/scene_drift 同手法）');
  const ev = buildDegradationEvent({ sceneId: 'scene.l3-5', level: 'reshoot' });
  assert.ok(STAT_KINDS.includes(ev.kind), `kind ${JSON.stringify(ev.kind)} 越出闭集`);
  assert.equal(ev.rule, 'l3_degradation', 'rule 承载区分，不造词');
  const bad = (() => { try { buildDegradationEvent({ sceneId: 's', level: 'nope' }); return null; } catch (e) { return e.code; } })();
  assert.equal(bad, 'BAD_SPEC', 'level 词表外 ⇒ BAD_SPEC');
  const noScene = (() => { try { buildDegradationEvent({ level: 'reshoot' }); return null; } catch (e) { return e.code; } })();
  assert.equal(noScene, 'BAD_SPEC', '缺 sceneId ⇒ BAD_SPEC（降级要能归因）');
});
await t('L3-6 场景缺席 ⇒ GHOST_SCENE 响亮拒且零副作用（账本/场景记录零改动）', async () => {
  const f = mkL3Fixture({ sceneId: 'scene.missing' });   // scenes 表里没有这条
  const code = await f.l3.degrade({ sceneId: 'scene.missing', level: 'reshoot' }).then(() => null, (e) => e.code);
  assert.equal(code, 'GHOST_SCENE');
  assert.equal(f.events.length, 0, '先读后写：场景缺席时账本零改动（降级记了、账本干净＝反面同款）');
});

// ── kernel 挂点④接线（默认关不回归＋开⇒链生效）─────────────────────────────
// G3 注入法：① readL3Enabled 缺省改成 true ⇒ L3-7 红（默认关断言）；
// ② 开关行字段读成 rec.enabled ?? true ⇒ L3-8 的"显式 false 仍关"红。
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'l3-deg-'));
const home = { objects: path.join(tmpRoot, 'objects'), workspace: path.join(tmpRoot, 'workspace'), temp: path.join(tmpRoot, 'temp') };
for (const d of Object.values(home)) fs.mkdirSync(d, { recursive: true });
let nowMs = 1_700_000_000_000;
const clock = () => nowMs;
let logs = [];
const log = (level, text) => logs.push({ level, text: String(text ?? '') });

// fake domains（KvTable 内存形状；同 kernel-derive-wire.test.mjs 手法）
function mkTable(name) {
  const data = new Map();
  return {
    name,
    async put(key, value) { data.set(String(key), structuredClone(value)); return { key: String(key), created: true }; },
    async get(key) { const k = String(key); return data.has(k) ? data.get(k) : null; },
    async entries() { return [...data.entries()].map(([k, v]) => [k, structuredClone(v)]); },
    async keys() { return [...data.keys()]; },
    async size() { return data.size; },
    async delete(key) { return data.delete(String(key)); },
    async deleteMany(keys) { let n = 0; for (const k of keys) if (data.delete(String(k))) n++; return n; },
    async update(key, patch) {
      const k = String(key);
      if (!data.has(k)) throw new Error(`update 要求 key 已存在（宿主同规则）：${name}/${k}`);
      const cur = data.get(k);
      const next = typeof patch === 'function' ? patch(structuredClone(cur)) : { ...cur, ...patch };
      data.set(k, next);
      return next;
    },
  };
}
const DOMAIN_TABLES = {
  runs: ['runs', 'archive'], stats: ['events', 'agg'],
  assets: ['manifests', 'bySession', 'deleted', 'by_scene', 'by_role'],
  models: ['refs', 'origins'], services: ['services', 'egress_log'],
  quota: ['sessions', 'hosts'], config: ['entries'], scenes: ['scenes'],
};
function mkDomains() {
  const out = {};
  for (const [name, tables] of Object.entries(DOMAIN_TABLES)) {
    const tmap = new Map();
    const gdata = {};
    out[name] = {
      table: (tn) => { if (!tables.includes(tn)) throw new Error(`未知表 ${tn}（domain=${name}）`); if (!tmap.has(tn)) tmap.set(tn, mkTable(tn)); return tmap.get(tn); },
      global: { async get() { return { ...gdata }; }, async set(v) { Object.assign(gdata, structuredClone(v)); } },
    };
  }
  return out;
}
function mkKernel() {
  logs = [];
  const domains = mkDomains();
  const k = createMediaKernel({ home, domains, clock, log, providers: [], faults: {}, config: {} });
  return { k, domains };
}

console.log('[L3-7] 默认关不生效：开关缺席 ⇒ 降级止于「无评分评审卡」（现行为，不回归）');
await t('L3-7 开关缺席 ⇒ enabled=false；degrade 零副作用（零事件/场景记录逐字不动）', async () => {
  const { k } = mkKernel();
  assert.equal(await k.l3Degradation.enabled(), false, 'media_config 无行 ⇒ 默认关（不猜）');
  const sc = await k.sceneEngine.create({ type: 'mv', title: 'L3 默认关机检' });
  await new Promise((r) => setImmediate(r));   // scene_create 的 stats 事件经 emit 异步落账——先冲水再取基线（否则竞态假红）
  const beforeRec = structuredClone(await k.sceneEngine.get(sc.sceneId));
  const beforeEvents = (await k.store.eventsTable().entries()).length;
  const r = await k.l3Degradation.degrade({ sceneId: sc.sceneId, level: 'reshoot' });
  assert.equal(r.enabled, false);
  assert.equal(r.degraded, false);
  assert.equal(r.action, 'none');
  assert.ok(r.note.includes('默认关') && r.note.includes('不回归'), '人话回执：关⇒现行为不回归');
  assert.equal((await k.store.eventsTable().entries()).length, beforeEvents, '零新增 stats 事件');
  assert.deepEqual(await k.sceneEngine.get(sc.sceneId), beforeRec, '场景记录逐字不动（data.degradation 不写）');
  assert.ok(r.note === L3_OFF_NOTE);
});
await t('L3-7b 开关行在但 enabled 非 true ⇒ 仍关（显式 false/缺席字段都不开）', async () => {
  const { k, domains } = mkKernel();
  await domains.config.table('entries').put(L3_CONFIG_KEY, { kind: 'l3-degradation', name: 'enabled', enabled: false });
  assert.equal(await k.l3Degradation.enabled(), false);
  await domains.config.table('entries').put(L3_CONFIG_KEY, { kind: 'l3-degradation', name: 'enabled' });
  assert.equal(await k.l3Degradation.enabled(), false, '字段缺席 ⇒ 默认关（不拿 undefined 冒充 true）');
});

console.log('[L3-8] 开⇒链生效：开关行在册 ⇒ 三级链端到端（stats 落账＋data.degradation＋warn 上屏）');
await t('L3-8 enabled=true ⇒ 链生效：reshoot→broll→swap 逐级落账＋场景 data.degradation 在册', async () => {
  const { k, domains } = mkKernel();
  await domains.config.table('entries').put(L3_CONFIG_KEY, { kind: 'l3-degradation', name: 'enabled', enabled: true });
  assert.equal(await k.l3Degradation.enabled(), true, '显式 true ⇒ 开');
  const sc = await k.sceneEngine.create({ type: 'mv', title: 'L3 开链机检' });
  const r1 = await k.l3Degradation.degrade({ sceneId: sc.sceneId, assetId: 'sha256:a1', level: 'reshoot', shotLabel: '镜1', sessionId: 'ses_l3' });
  assert.equal(r1.enabled, true); assert.equal(r1.degraded, true);
  assert.equal(r1.level, 'reshoot');
  const r2 = await k.l3Degradation.degrade({ sceneId: sc.sceneId, level: 'broll', shotLabel: '镜1' });
  assert.equal(r2.level, 'broll');
  const r3 = await k.l3Degradation.degrade({ sceneId: sc.sceneId, level: 'swap', method: L3_SWAP_METHOD, shotLabel: '镜1' });
  assert.equal(r3.level, 'swap'); assert.equal(r3.method, 'swap');
  // stats 落账（真 appendStat 词表机检生效——kind 越界当场红）
  const evs = (await k.store.eventsTable().entries()).map(([, v]) => v).filter((e) => e.rule === L3_RULE);
  assert.equal(evs.length, 3, '三级各一条事件');
  for (const e of evs) {
    assert.ok(STAT_KINDS.includes(e.kind), `kind ${JSON.stringify(e.kind)} 越出 STAT_KINDS 闭集`);
    assert.equal(e.kind, 'settle');
    assert.equal(e.scene, sc.sceneId);
  }
  assert.deepEqual(evs.map((e) => e.level), ['reshoot', 'broll', 'swap'], '链序在册');
  assert.equal(evs[2].method, 'swap', 'swap 条带显式 method 标注');
  // 场景 data.degradation（additive history 三级）
  const rec = await k.sceneEngine.get(sc.sceneId);
  assert.equal(rec.data.degradation.level, 'swap');
  assert.deepEqual(rec.data.degradation.history.map((h) => h.level), ['reshoot', 'broll', 'swap']);
  assert.equal(rec.data.degradation.maxReshoots, 3, '补拍上限与 scene-engine DEFAULT_MAX_RESHOOTS 同源');
  // warn 上屏（G1 同构）
  assert.ok(logs.filter((l) => l.level === 'warn' && l.text.includes('[l3]')).length >= 3, '每次降级 warn 上屏');
  // swap 缺标注在 kernel 面同样响亮拒
  const bad = await k.l3Degradation.degrade({ sceneId: sc.sceneId, level: 'swap' }).then(() => null, (e) => e.code);
  assert.equal(bad, 'BAD_SPEC');
});
await t('L3-9 kernel plan 纯判读＋swapAnnotation 补丁面（挂点④消费面形状）', async () => {
  const { k } = mkKernel();
  assert.deepEqual([...k.l3Degradation.chain], ['reshoot', 'broll', 'swap']);
  assert.equal(k.l3Degradation.rule, L3_RULE);
  assert.equal(k.l3Degradation.configKey, L3_CONFIG_KEY);
  const p1 = k.l3Degradation.plan({ level: 'reshoot', reshootCount: 3, maxReshoots: 3 });
  assert.equal(p1.next, 'broll');
  const p2 = k.l3Degradation.plan({ level: 'broll', brollAvailable: false });
  assert.equal(p2.next, 'swap');
  const p3 = k.l3Degradation.plan({ level: 'swap' });
  assert.equal(p3.exhausted, true);
  const patch = k.l3Degradation.swapAnnotation({});
  assert.equal(patch.lineage.method, 'swap');
  assert.deepEqual(patch.truth.degradation, [{ field: 'identity', method: 'swap' }]);
});

// ── 收尾 ─────────────────────────────────────────────────────────────────────
fs.rmSync(tmpRoot, { recursive: true, force: true });
console.log(`summary: pass=${pass} fail=${fail}`);
process.exitCode = fail ? 1 : 0;