// W1 资产双索引底座 · 机检（场景创作方案 §5.10 / 施工计划 W1 验收判据的逐条机检）
// ────────────────────────────────────────────────────────────────────────────
// 跑法：node dsh-media-core/test/asset-index.test.mjs（独立可跑，零外部依赖——只用 node: 内建
// 与仓内 test-fixtures/manifests/base.valid.json；fake store 仿 domains 表结构＝store_fake 的
// KvTable async 形状：get 缺省 null、entries 回 [k,v][]、update 要求 key 已存在）。
// 覆盖（对应施工范围 ①-⑦ 每条机检）：
//   [1] ① domains 索引表声明＋role 词表机检（词表外 ⇒ BAD_SPEC）＋additive 字段不重写字节
//   [2] ② MANIFEST_FIELDS 白名单：未知字段 warn 不拒不丢（漏字段在 warn 里暴露）
//   [3] ③ backfillStandardRole 幂等计数＝存量无 role 资产数；只改 manifest 不碰对象字节
//   [4] ④ byRole/byScene 索引增删一致＋listByRole/listByScene＋verifyIndexes 漂移点名/repair
//   [5] ⑤ IN_USE 拒删：referrers 裸 id 锚点不动＋referrerRefs 点名 {assetId, sceneId?, shotLabel?}
//   [6] ⑥ inheritConsentFrom 原样继承＋ORPHANED 链（源删⇒标记⇒事件⇒reuse/publish fail-closed）
//   [7] ⑦ take 池状态机：合法迁移过、非法迁移 BAD_SPEC 族、origin 词表校验
//   [8] ⑤ 工具面 asset{list}：role/scene 过滤走索引、全扫兜底、items 增字段、旧契约逐字不动
// 不伪造：跑不出绿就红（退出码 1），绝不拿"没跑成"冒充"跑过且绿"。
'use strict';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = new URL('../', import.meta.url).pathname;          // dsh-media-core/
const REPO = path.resolve(ROOT, '..');                           // plugin 工作区根

const { DOMAIN_SPECS } = await import(ROOT + 'src/core/domains.mjs');
const persistMod = await import(ROOT + 'src/core/persist.mjs');
const { createPersistGate, MANIFEST_FIELDS, checkManifestFields, inheritConsentFrom } = persistMod;
const { createGcGate } = await import(ROOT + 'src/core/gc.mjs');
const AI = await import(ROOT + 'src/core/asset-index.mjs');
const { createToolSurface } = await import(ROOT + 'src/tools/index.mjs');

// ── fake store（仿 domains 表结构；KvTable async 形状同 tools/accept/lib/store_fake.mjs）──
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
function mkStore({ withIndex = true } = {}) {
  const t = {
    manifests: mkTable('manifests'), bySession: mkTable('bySession'), deleted: mkTable('deleted'),
    models: mkTable('refs'),
    by_role: mkTable('by_role'), by_scene: mkTable('by_scene'),
  };
  const store = {
    _t: t,
    manifestsTable: () => t.manifests,
    bySessionTable: () => t.bySession,
    deletedTable: () => t.deleted,
    modelsTable: () => t.models,
  };
  if (withIndex) { store.byRoleTable = () => t.by_role; store.bySceneTable = () => t.by_scene; }
  return store;
}

// ── manifest 夹具（仓内 base.valid.json＝字段形状唯一事实源；__note 是夹具说明键、非字段）──
const BASE = (() => { const m = JSON.parse(fs.readFileSync(path.join(REPO, 'test-fixtures/manifests/base.valid.json'), 'utf8')); delete m.__note; return m; })();
const MODEL_SHA = 'sha256:1111111111111111111111111111111111111111111111111111111111111111';
let bytesSeq = 0;
function uniqBytes(tag = 'w1') { bytesSeq++; return Buffer.from(`w1-asset-${tag}-${bytesSeq}-${Math.random()}`); }
function mkManifest(o = {}) {
  const m = structuredClone(BASE);
  m.id = 'sha256:RECOMPUTED';
  m.lineage.modelSha = o.modelSha ?? MODEL_SHA;
  if (o.sessionId !== undefined) m.lineage.sessionId = o.sessionId;
  if (o.parentAssets !== undefined) m.lineage.parentAssets = o.parentAssets;
  if (o.role !== undefined) m.role = o.role;
  if (o.scene !== undefined) m.scene = o.scene;
  if (o.origin !== undefined) m.origin = o.origin;
  if (o.status !== undefined) m.status = o.status;
  if (o.extra !== undefined) m[o.extraName || 'bogusField'] = o.extra;
  return m;
}

const tmpDirs = [];
function mkHome() {
  const objects = fs.mkdtempSync(path.join(os.tmpdir(), 'w1-obj-'));
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'w1-tmp-'));
  tmpDirs.push(objects, temp);
  return { objects, temp, workspace: temp };
}
function mkGate(store, { logs = null, assetIndex = null, home = null } = {}) {
  const lg = logs || [];
  const events = [];
  const gate = createPersistGate({
    store, home: home || mkHome(), clock: () => Date.now(),
    log: (level, text) => lg.push({ level, text }),
    appendStat: async (b) => { events.push(b); return b; },
    faults: {},
    ...(assetIndex ? { assetIndex } : {}),
  });
  return { gate, logs: lg, events };
}
async function persistOne(store, o = {}, gateOpts = {}) {
  const { gate } = mkGate(store, gateOpts);
  const bytes = o.bytes || uniqBytes(o.tag);
  const r = await gate.persistArtifact({ bytes, manifest: mkManifest(o), models: [{ sha256: MODEL_SHA }] });
  return { ...r, bytes };
}
async function throwsCode(promise, code, msg) {
  let caught = null;
  try { await promise; } catch (e) { caught = e; }
  assert.ok(caught, `${msg}：必须抛错，结果没抛`);
  assert.equal(caught.code, code, `${msg}：错误码应为 ${code}，实得 ${caught.code}（${caught.message}）`);
  return caught;
}

let pass = 0, fail = 0;
const t = async (name, fn) => {
  try { await fn(); pass++; console.log('  ok  ', name); }
  catch (e) { fail++; console.error('  FAIL', name, '\n       ', String(e.message).split('\n')[0]); }
};

// ════════════════════════════════════════════════════════════════════════════
console.log('[1] ① domains 索引表声明＋role 词表机检＋additive 字段');
await t('assets 域 tables 含 by_scene/by_role（物理名，per-record 同构）', () => {
  const assets = DOMAIN_SPECS.assets;
  assert.ok(assets.tables.includes('by_scene') && assets.tables.includes('by_role'), `tables=${JSON.stringify(assets.tables)}`);
  assert.equal(assets.layout, 'per-record');
  // 真宿主 UNIT_NAME_RE `^[a-z][a-z0-9_]*$`：W1 新增表名必须小写合规（bySession 是存量映射表，
  // 经 storage-adapter PHYSICAL_TABLE 映射为 by_session，不在本断言范围）
  for (const tbl of ['by_scene', 'by_role']) assert.match(tbl, /^[a-z][a-z0-9_]*$/, `表名 ${tbl} 不合真宿主 UNIT_NAME_RE`);
});
await t('role 词表＝source|anchor|keyframe|take|film|standard|frame（7 值）', () => {
  assert.deepEqual([...AI.ROLE_VALUES], ['source', 'anchor', 'keyframe', 'take', 'film', 'standard', 'frame']);
  assert.deepEqual([...AI.ORIGIN_VALUES], ['user_reshoot', 'system']);
  assert.deepEqual([...AI.TAKE_STATUSES], ['draft', 'adopted', 'retired']);
});
await t('manifestVocabReasons：词表外 role/origin/status ⇒ bad_enum；scene 形态 ⇒ bad_shape', () => {
  assert.deepEqual(AI.manifestVocabReasons({ role: 'standard' }), []);
  assert.deepEqual(AI.manifestVocabReasons({ role: 'bogus' }), ['bad_enum:role="bogus"']);
  assert.deepEqual(AI.manifestVocabReasons({ origin: 'gifted' }), ['bad_enum:origin="gifted"']);
  assert.deepEqual(AI.manifestVocabReasons({ status: 'approved' }), ['bad_enum:status="approved"']);   // approved 不在 W1 词表（draft/adopted/retired）
  assert.ok(AI.manifestVocabReasons({ scene: { sceneId: 123 } }).some((r) => r.startsWith('bad_shape:scene')));
  assert.ok(AI.manifestVocabReasons({ scene: { sceneId: 'mv-1', stepId: 7 } }).some((r) => r.startsWith('bad_shape:scene.stepId')));
  assert.deepEqual(AI.manifestVocabReasons({ scene: null }), []);                                          // 标准模式资产 scene=null 合法
  assert.deepEqual(AI.manifestVocabReasons({ scene: { sceneId: 'mv-1', stepId: 'shot-3' } }), []);
});
await t('落库闸：role 词表外 ⇒ BAD_SPEC（设计 §5.10 验收锚点）', async () => {
  const store = mkStore();
  const { gate } = mkGate(store);
  await throwsCode(
    gate.persistArtifact({ bytes: uniqBytes(), manifest: mkManifest({ role: 'hero' }), models: [{ sha256: MODEL_SHA }] }),
    'BAD_SPEC', 'role 词表外落库');
  // 词表内 ⇒ 落库成功且字段在场（additive：不重写字节，字段原样落）
  const r = await gate.persistArtifact({ bytes: uniqBytes(), manifest: mkManifest({ role: 'anchor', scene: { sceneId: 'mv-1', stepId: 'shot-1' } }), models: [{ sha256: MODEL_SHA }] });
  const m = await store.manifestsTable().get(r.assetId);
  assert.equal(m.role, 'anchor');
  assert.deepEqual(m.scene, { sceneId: 'mv-1', stepId: 'shot-1' });
});
await t('同字节重放 ⇒ 同 id 去重（内容寻址不重写）', async () => {
  const store = mkStore();
  const bytes = uniqBytes('dedup');
  const { gate } = mkGate(store);
  const r1 = await gate.persistArtifact({ bytes, manifest: mkManifest(), models: [{ sha256: MODEL_SHA }] });
  const r2 = await gate.persistArtifact({ bytes, manifest: mkManifest(), models: [{ sha256: MODEL_SHA }] });
  assert.equal(r1.assetId, r2.assetId);
  assert.equal(r2.deduped, true);
});

// ════════════════════════════════════════════════════════════════════════════
console.log('[2] ② MANIFEST_FIELDS 白名单：warn 不拒不丢');
await t('checkManifestFields：未知字段点名、在册字段闭嘴', () => {
  assert.deepEqual(checkManifestFields({ id: 'x', bogusField: 1, anotherOne: 2 }), ['bogusField', 'anotherOne']);
  const known = Object.fromEntries(MANIFEST_FIELDS.map((f) => [f, null]));
  assert.deepEqual(checkManifestFields(known), []);
  // 写点 grep 汇总的在册断言（漏字段会在 warn 里暴露——这里钉住汇总口径）
  for (const f of ['id', 'kind', 'mime', 'bytes', 'width', 'height', 'durationS', 'createdAt', 'lineage', 'truth', 'preview', 'favoriteAt', 'objectPath', 'role', 'scene', 'origin', 'status', 'orphaned']) {
    assert.ok(MANIFEST_FIELDS.includes(f), `MANIFEST_FIELDS 缺写点在册字段 ${f}`);
  }
});
await t('put 路径：未知字段 warn（不拒、不丢——additive 纪律）', async () => {
  const store = mkStore();
  const logs = [];
  const { gate } = mkGate(store, { logs });
  const r = await gate.persistArtifact({ bytes: uniqBytes(), manifest: mkManifest({ extra: '留痕值', extraName: 'w1ProbeField' }), models: [{ sha256: MODEL_SHA }] });
  assert.ok(r.assetId, '未知字段不得拒落（additive）');
  const m = await store.manifestsTable().get(r.assetId);
  assert.equal(m.w1ProbeField, '留痕值', '未知字段不得丢（warn 对账后补表，不许静默吞）');
  assert.ok(logs.some((l) => l.level === 'warn' && l.text.includes('w1ProbeField')), `warn 必须点名未知字段：${JSON.stringify(logs)}`);
});

// ════════════════════════════════════════════════════════════════════════════
console.log('[3] ③ backfillStandardRole：幂等计数＋只改 manifest 不碰对象字节');
await t('回填计数＝存量无 role 资产数；重复跑计数 0（幂等）', async () => {
  const store = mkStore();
  const tMan = store.manifestsTable();
  // 3 条存量：2 条无 role、1 条已有 role='anchor'（不得被重写）
  await tMan.put('sha256:aaaa', { id: 'sha256:aaaa', kind: 'image', role: undefined });
  await tMan.put('sha256:bbbb', { id: 'sha256:bbbb', kind: 'image' });
  await tMan.put('sha256:cccc', { id: 'sha256:cccc', kind: 'image', role: 'anchor' });
  const r1 = await AI.backfillStandardRole(store);
  assert.equal(r1.scanned, 3);
  assert.equal(r1.backfilled, 2, '回填计数必须＝存量无 role 数');
  assert.equal((await tMan.get('sha256:aaaa')).role, 'standard');
  assert.equal((await tMan.get('sha256:bbbb')).role, 'standard');
  assert.equal((await tMan.get('sha256:cccc')).role, 'anchor', '已有 role 不得被重写（幂等）');
  const r2 = await AI.backfillStandardRole(store);
  assert.equal(r2.backfilled, 0, '重复跑必须计数 0（幂等）');
  // 索引同步：by_role.standard 收到两条回填 id
  const idx = await store.byRoleTable().get('standard');
  assert.deepEqual((idx?.assetIds || []).sort(), ['sha256:aaaa', 'sha256:bbbb']);
});
await t('回填不碰对象字节（只改 manifest 记录）', async () => {
  const store = mkStore();
  const home = mkHome();
  const id = 'sha256:dddd';
  const objDir = path.join(home.objects, id.slice(7, 9));
  fs.mkdirSync(objDir, { recursive: true });
  fs.writeFileSync(path.join(objDir, id), Buffer.from('original-bytes-untouchable'));
  await store.manifestsTable().put(id, { id, kind: 'image' });
  const before = fs.readFileSync(path.join(objDir, id));
  await AI.backfillStandardRole(store);
  const after = fs.readFileSync(path.join(objDir, id));
  assert.equal(before.equals(after), true, '对象字节必须一字不动');
  assert.equal((await store.manifestsTable().get(id)).role, 'standard');
});
await t('索引表未接 ⇒ 如实报 indexSkipped（不拿空结果冒充索引已更新）', async () => {
  const store = mkStore({ withIndex: false });
  await store.manifestsTable().put('sha256:eeee', { id: 'sha256:eeee', kind: 'image' });
  const r = await AI.backfillStandardRole(store);
  assert.equal(r.backfilled, 1);
  assert.equal(r.indexSkipped, true);
  assert.equal(r.indexUpdated, false);
});

// ════════════════════════════════════════════════════════════════════════════
console.log('[4] ④ byRole/byScene 索引增删一致＋verifyIndexes');
await t('indexPut 按 role/scene 写索引（幂等去重）；indexRemove 摘除', async () => {
  const store = mkStore();
  const tables = AI.resolveAssetTables(store);
  const m1 = { id: 'sha256:f1', role: 'anchor', scene: { sceneId: 'mv-1', stepId: 'shot-1' } };
  const m2 = { id: 'sha256:f2', role: 'anchor', scene: { sceneId: 'mv-2' } };
  await AI.indexPut(m1, tables);
  await AI.indexPut(m1, tables);   // 重放：不重复追加
  await AI.indexPut(m2, tables);
  const roleRow = await store.byRoleTable().get('anchor');
  assert.deepEqual(roleRow.assetIds, ['sha256:f1', 'sha256:f2']);
  assert.deepEqual((await store.bySceneTable().get('mv-1')).assetIds, ['sha256:f1']);
  await AI.indexRemove('sha256:f1', m1, tables);
  assert.deepEqual((await store.byRoleTable().get('anchor')).assetIds, ['sha256:f2'], '删除后索引摘除');
  assert.deepEqual((await store.bySceneTable().get('mv-1')).assetIds, [], '索引行保留空数组（bySession 同构）');
});
await t('listByRole/listByScene：索引路径查询＋词表外 BAD_SPEC', async () => {
  const store = mkStore();
  const tables = AI.resolveAssetTables(store);
  await AI.indexPut({ id: 'sha256:g1', role: 'keyframe', scene: { sceneId: 'mv-9' } }, tables);
  const byRole = await AI.listByRole(store, 'keyframe');
  assert.deepEqual(byRole.assetIds, ['sha256:g1']);
  assert.equal(byRole.count, 1);
  const byScene = await AI.listByScene(store, 'mv-9');
  assert.deepEqual(byScene.assetIds, ['sha256:g1']);
  await throwsCode(AI.listByRole(store, 'bogus'), 'BAD_SPEC', 'listByRole 词表外');
  await throwsCode(AI.listByScene(store, ''), 'BAD_SPEC', 'listByScene 空 sceneId');
  const empty = await AI.listByRole(store, 'film');
  assert.equal(empty.count, 0, '索引行缺席 ⇒ 空集如实回（键在表里查无＝没有，不是没查）');
});
await t('verifyIndexes：一致 ok；漂移双向点名；repair 重建；表未接 ⇒ ok:null', async () => {
  const store = mkStore();
  const tables = AI.resolveAssetTables(store);
  await store.manifestsTable().put('sha256:h1', { id: 'sha256:h1', role: 'film', scene: { sceneId: 'mv-film' } });
  await AI.indexPut({ id: 'sha256:h1', role: 'film', scene: { sceneId: 'mv-film' } }, tables);
  let v = await AI.verifyIndexes(store);
  assert.equal(v.ok, true, `一致时必须 ok：${JSON.stringify(v.drift)}`);
  // 漂移：索引多一个不存在的 id（extra）＋manifests 有一个索引漏的（missing）
  await store.manifestsTable().put('sha256:h2', { id: 'sha256:h2', role: 'film' });
  const row = await store.byRoleTable().get('film');
  await store.byRoleTable().put('film', { assetIds: [...row.assetIds, 'sha256:ghost'] });
  v = await AI.verifyIndexes(store);
  assert.equal(v.ok, false);
  assert.deepEqual(v.drift.role.extra.film, ['sha256:ghost'], 'extra 点名');
  assert.deepEqual(v.drift.role.missing.film, ['sha256:h2'], 'missing 点名');
  const repaired = await AI.verifyIndexes(store, { repair: true });
  assert.equal(repaired.repaired, true);
  v = await AI.verifyIndexes(store);
  assert.equal(v.ok, true, 'repair 后必须一致');
  // 表未接 ⇒ 未知不是 0
  const bare = mkStore({ withIndex: false });
  const v2 = await AI.verifyIndexes(bare);
  assert.equal(v2.ok, null);
  assert.equal(v2.indexPresent, false);
});
await t('resolveAssetTables 三形态（core store/直给表/域对象）＋坏形态响亮拒', () => {
  const store = mkStore();
  assert.ok(AI.resolveAssetTables(store).manifests, 'core store 形态');
  const direct = AI.resolveAssetTables({ manifests: store.manifestsTable(), byRole: store.byRoleTable(), byScene: store.bySceneTable() });
  assert.ok(direct.byRole, '直给表形态');
  const dom = AI.resolveAssetTables({ domains: { assets: { table: (n) => ({ name: n, async get() { return null; } }) } } });
  assert.ok(dom.byScene, '域对象形态（物理名 by_scene）');
  assert.throws(() => AI.resolveAssetTables({}), /DEPENDENCY_MISSING/);
});

// ════════════════════════════════════════════════════════════════════════════
console.log('[5] ⑤ IN_USE 拒删：裸 referrers 锚点不动＋referrerRefs 点名');
await t('IN_USE 文案数据源：referrerRefs 含 sceneId/shotLabel；referrers 裸 id 保留', async () => {
  const store = mkStore();
  const home = mkHome();
  const { gate: pGate } = mkGate(store, { home });
  const parent = await pGate.persistArtifact({ bytes: uniqBytes('parent'), manifest: mkManifest({ role: 'source' }), models: [{ sha256: MODEL_SHA }] });
  const child = await pGate.persistArtifact({
    bytes: uniqBytes('child'),
    manifest: mkManifest({ role: 'anchor', parentAssets: [parent.assetId], lineageScene: undefined }),
    models: [{ sha256: MODEL_SHA }],
  });
  // 给 child 补场景血缘（lineage.scene＝设计 §5.2 场景产物血缘位）
  const cm = await store.manifestsTable().get(child.assetId);
  cm.lineage.scene = { sceneId: 'mv-city', steps: [] };
  cm.scene = { sceneId: 'mv-city', stepId: 'shot-3' };
  await store.manifestsTable().put(child.assetId, cm);
  const { gate: gcGate } = (() => {
    const events = [];
    return { gate: createGcGate({ store, home, clock: () => Date.now(), log: () => {}, appendStat: async (b) => { events.push(b); return b; } }), events };
  })();
  const r = await gcGate.gc({ assetIds: [parent.assetId], approve: true });
  const res = r.results[0];
  assert.equal(res.denied, 'IN_USE');
  assert.equal(res.usedBy, 1);
  assert.ok(res.referrers.includes(child.assetId), 'referrers 裸 id 锚点（case_gc 判据）必须保留');
  assert.equal(res.referrerRefs.length, 1);
  const ref = res.referrerRefs[0];
  assert.equal(ref.assetId, child.assetId);
  assert.equal(ref.sceneId, 'mv-city', 'sceneId 点名（lineage.scene 优先）');
  assert.equal(ref.shotLabel, 'shot-3', 'shotLabel 取 scene.stepId（镜号最近可观测）');
});
await t('scene 缺席 ⇒ sceneId/shotLabel 为 null（不编）', async () => {
  const store = mkStore();
  const home = mkHome();
  const { gate: pGate } = mkGate(store, { home });
  const parent = await pGate.persistArtifact({ bytes: uniqBytes('p2'), manifest: mkManifest(), models: [{ sha256: MODEL_SHA }] });
  const child = await pGate.persistArtifact({ bytes: uniqBytes('c2'), manifest: mkManifest({ parentAssets: [parent.assetId] }), models: [{ sha256: MODEL_SHA }] });
  const gcGate = createGcGate({ store, home, clock: () => Date.now(), log: () => {}, appendStat: async () => null });
  const r = await gcGate.gc({ assetIds: [parent.assetId], approve: true });
  const ref = r.results[0].referrerRefs[0];
  assert.equal(ref.assetId, child.assetId);
  assert.equal(ref.sceneId, null);
  assert.equal(ref.shotLabel, null);
});

// ════════════════════════════════════════════════════════════════════════════
console.log('[6] ⑥ inheritConsentFrom＋ORPHANED 链（标记⇒事件⇒reuse/publish fail-closed）');
await t('inheritConsentFrom：原样继承 {consent,ttlMs}；clone 防别名写穿', () => {
  const src = { compliance: { consent: { granted: true, scope: ['store'], evidenceRef: 'cred:x', grantedAt: 1, revokedAt: null }, ttlMs: 72 * 3600 * 1000 } };
  const inh = inheritConsentFrom(src);
  assert.deepEqual(inh.consent, src.compliance.consent);
  assert.equal(inh.ttlMs, 72 * 3600 * 1000);
  inh.consent.granted = false;   // 派生物侧改 clone ⇒ 源记录不得被写穿
  assert.equal(src.compliance.consent.granted, true);
  const empty = inheritConsentFrom({});
  assert.deepEqual(empty, { consent: null, ttlMs: null }, '源无 consent ⇒ 如实回空（落库闸随后 fail-closed）');
  assert.equal(inheritConsentFrom({ compliance: { consent: null, ttlMs: '72h' } }).ttlMs, null, '非有限数 ⇒ null（未知不是 0）');
});
await t('ORPHANED 链：源删 ⇒ 派生物标记＋stats 事件＋幂等＋reuseProblem', async () => {
  const store = mkStore();
  const home = mkHome();
  const events = [];
  const { gate: pGate } = mkGate(store, { home });
  const parent = await pGate.persistArtifact({ bytes: uniqBytes('op'), manifest: mkManifest({ role: 'source' }), models: [{ sha256: MODEL_SHA }] });
  const child = await pGate.persistArtifact({ bytes: uniqBytes('oc'), manifest: mkManifest({ role: 'keyframe', parentAssets: [parent.assetId] }), models: [{ sha256: MODEL_SHA }] });
  const gcGate = createGcGate({ store, home, clock: () => Date.now(), log: () => {}, appendStat: async (b) => { events.push(b); return b; } });
  // 源走真删除（四步＋墓碑）。注意：派生物引用着源 ⇒ 直接删必吃 IN_USE（正确行为，[5] 已机检）；
  // 这里走 force 强制删除入口（面板 IN_USE 拒删后的强制通道，下游血缘断链标记）。
  const del0 = await gcGate.gc({ assetIds: [parent.assetId], approve: true });
  assert.equal(del0.results[0].denied, 'IN_USE', '前置：被引用时拒删（ORPHANED 链的前半段就是"引用中的源被强制删除"）');
  const del = await gcGate.gc({ assetIds: [parent.assetId], approve: true, purge: true, force: true });
  assert.equal(del.results[0].deleted, true);
  // 下游断链标记在册（parentBrokenAssets 保留血缘，不许静默抹）
  const childAfterDel = await store.manifestsTable().get(child.assetId);
  assert.ok((childAfterDel.lineage?.parentBrokenAssets || []).includes(parent.assetId), 'force 删除后下游断链标记在册');
  // 读路径清扫：派生物标 ORPHANED
  const sweep = await gcGate.sweepOrphans();
  assert.equal(sweep.marked, 1, `sweep 必须标记断链派生物：${JSON.stringify(sweep)}`);
  assert.equal(sweep.assetIds[0], child.assetId);
  const cm = await store.manifestsTable().get(child.assetId);
  assert.equal(cm.orphaned, true);
  assert.ok((cm.orphanedBy || []).includes(parent.assetId), 'orphanedBy 点名源');
  // stats 事件：kind:'purge'＋rule:'orphaned_source'（STAT_KINDS 闭集，不新增 kind——lead 裁决）
  const ev = events.find((e) => e.rule === 'orphaned_source');
  assert.ok(ev, `必须有 orphaned stats 事件：${JSON.stringify(events.map((e) => e.rule))}`);
  assert.equal(ev.kind, 'purge');
  assert.equal(ev.outcome, 'marked_orphaned');
  assert.equal(ev.missingParents[0].why, 'tombstoned');
  // 幂等：重复扫不重复标记/发事件
  const evCount = events.length;
  const sweep2 = await gcGate.sweepOrphans();
  assert.equal(sweep2.marked, 0);
  assert.equal(sweep2.skipped, 1);
  assert.equal(events.length, evCount, '幂等：不得重复发事件');
  // reuse 判据：fail-closed
  const rp = await gcGate.reuseProblem(child.assetId);
  assert.equal(rp.orphaned, true);
  assert.ok(rp.reasons.length, 'reuseProblem 必须给 reasons');
});
await t('源物理缺（无墓碑）⇒ 同样标 ORPHANED（why:object_missing）', async () => {
  const store = mkStore();
  const home = mkHome();
  const ghostParent = 'sha256:' + 'ab'.repeat(32);   // 从未落库的源（无 manifest、无墓碑、无字节）
  await store.manifestsTable().put('sha256:orph1', { id: 'sha256:orph1', role: 'frame', lineage: { parentAssets: [ghostParent] } });
  const gcGate = createGcGate({ store, home, clock: () => Date.now(), log: () => {}, appendStat: async () => null });
  const sweep = await gcGate.sweepOrphans();
  assert.equal(sweep.marked, 1);
  const m = await store.manifestsTable().get('sha256:orph1');
  assert.equal(m.orphaned, true);
});
await t('工具面 publish：orphaned ⇒ PUBLISH_BLOCKED fail-closed；正常资产 ⇒ 放行到发布闸', async () => {
  const store = mkStore();
  const published = [];
  const surface = createToolSurface({
    clock: () => Date.now(), log: () => {},
    tables: { manifests: store.manifestsTable(), deleted: store.deletedTable(), byRole: store.byRoleTable(), byScene: store.bySceneTable() },
    assetRoleValues: AI.ROLE_VALUES,
    publish: async (p) => { published.push(p); return { assetId: p.assetId, ok: true }; },
  });
  await store.manifestsTable().put('sha256:pub1', { id: 'sha256:pub1', kind: 'image', orphaned: true, orphanedBy: ['sha256:gone'] });
  await store.manifestsTable().put('sha256:pub2', { id: 'sha256:pub2', kind: 'image' });
  await throwsCode(surface.callHost('asset', { action: 'publish', assetId: 'sha256:pub1' }, 'tool'), 'PUBLISH_BLOCKED', 'orphaned 发布');
  assert.equal(published.length, 0, 'fail-closed：被挡时不得碰发布闸');
  const r = await surface.callHost('asset', { action: 'publish', assetId: 'sha256:pub2' }, 'tool');
  assert.equal(r.ok, true, '非 orphaned ⇒ 放行到发布闸（闸门自身的判据归 publish.mjs）');
  assert.equal(published.length, 1);
});

// ════════════════════════════════════════════════════════════════════════════
console.log('[7] ⑦ take 池状态机：合法迁移过、非法迁移 BAD_SPEC 族');
await t('合法迁移：draft→adopted、adopted→retired、draft→retired', async () => {
  const store = mkStore();
  await store.manifestsTable().put('sha256:tk1', { id: 'sha256:tk1', role: 'take' });                       // 无 status ⇒ 出生态 draft
  await store.manifestsTable().put('sha256:tk2', { id: 'sha256:tk2', role: 'take', status: 'draft' });
  let r = await AI.setTakeStatus(store, 'sha256:tk1', 'draft', 'adopted');
  assert.equal(r.to, 'adopted');
  assert.equal((await store.manifestsTable().get('sha256:tk1')).status, 'adopted');
  r = await AI.setTakeStatus(store, 'sha256:tk1', 'adopted', 'retired');
  assert.equal(r.to, 'retired');
  r = await AI.setTakeStatus(store, 'sha256:tk2', 'draft', 'retired');
  assert.equal(r.to, 'retired');
});
await t('非法迁移/状态不符/词表外 ⇒ BAD_SPEC 族', async () => {
  const store = mkStore();
  await store.manifestsTable().put('sha256:tk3', { id: 'sha256:tk3', role: 'take', status: 'adopted' });
  await store.manifestsTable().put('sha256:tk4', { id: 'sha256:tk4', role: 'take', status: 'retired' });
  await throwsCode(AI.setTakeStatus(store, 'sha256:tk3', 'adopted', 'draft'), 'BAD_SPEC', 'adopted→draft 非法');
  await throwsCode(AI.setTakeStatus(store, 'sha256:tk4', 'retired', 'adopted'), 'BAD_SPEC', 'retired 终态不得复生');
  await throwsCode(AI.setTakeStatus(store, 'sha256:tk3', 'draft', 'retired'), 'BAD_SPEC', '现状与 from 不符 ⇒ status_mismatch');
  await throwsCode(AI.setTakeStatus(store, 'sha256:tk3', 'bogus', 'retired'), 'BAD_SPEC', 'from 词表外');
  await throwsCode(AI.setTakeStatus(store, 'sha256:tk3', 'adopted', 'bogus'), 'BAD_SPEC', 'to 词表外');
  await throwsCode(AI.setTakeStatus(store, 'sha256:none', 'draft', 'adopted'), 'BAD_SPEC', '资产不存在 ⇒ asset_missing');
  // 非法迁移后状态不得被写脏
  assert.equal((await store.manifestsTable().get('sha256:tk3')).status, 'adopted');
});
await t('origin 词表校验（user_reshoot|system；调用方写、这里只校）', async () => {
  const store = mkStore();
  await store.manifestsTable().put('sha256:tk5', { id: 'sha256:tk5', role: 'take' });
  const r = await AI.setTakeStatus(store, 'sha256:tk5', 'draft', 'adopted', { origin: 'user_reshoot' });
  assert.equal(r.origin, 'user_reshoot');
  assert.equal((await store.manifestsTable().get('sha256:tk5')).origin, 'user_reshoot');
  await throwsCode(AI.setTakeStatus(store, 'sha256:tk5', 'adopted', 'retired', { origin: 'gifted' }), 'BAD_SPEC', 'origin 词表外');
});
await t('persist 闸：status 词表外 ⇒ BAD_SPEC（落库即机检）', async () => {
  const store = mkStore();
  const { gate } = mkGate(store);
  await throwsCode(
    gate.persistArtifact({ bytes: uniqBytes(), manifest: mkManifest({ status: 'approved' }), models: [{ sha256: MODEL_SHA }] }),
    'BAD_SPEC', 'status 词表外落库');
});

// ════════════════════════════════════════════════════════════════════════════
console.log('[8] ⑤ 工具面 asset{list}：role/scene 过滤（索引＋兜底）＋旧契约');
async function mkListSurface(store, { withIndex = true } = {}) {
  const tables = { manifests: store.manifestsTable(), deleted: store.deletedTable() };
  if (withIndex) { tables.byRole = store.byRoleTable(); tables.byScene = store.bySceneTable(); }
  return createToolSurface({
    clock: () => Date.now(), log: () => {},
    tables, assetRoleValues: AI.ROLE_VALUES,
    publish: async () => ({ ok: true }),
  });
}
await t('seed 四资产（anchor/take/standard/keyframe × mv-1/mv-2）并建索引', async () => {
  const store = mkStore();
  const tables = AI.resolveAssetTables(store);
  const seeds = [
    { id: 'sha256:l1', role: 'anchor', scene: { sceneId: 'mv-1', stepId: 'shot-1' } },
    { id: 'sha256:l2', role: 'take', scene: { sceneId: 'mv-1' }, origin: 'user_reshoot', status: 'draft' },
    { id: 'sha256:l3', role: 'standard', scene: null },
    { id: 'sha256:l4', role: 'keyframe', scene: { sceneId: 'mv-2' } },
  ];
  for (const s of seeds) {
    await store.manifestsTable().put(s.id, { id: s.id, kind: 'image', mime: 'image/png', bytes: 10, role: s.role, scene: s.scene ?? null, origin: s.origin ?? null, status: s.status ?? null, createdAt: 1000 + seeds.indexOf(s) });
    await AI.indexPut(s, tables);
  }
  globalThis.__w1ListStore = store;
});
await t('无过滤 ⇒ 旧契约逐字（assetIds/total/items；无 filter 键）', async () => {
  const store = globalThis.__w1ListStore;
  const surface = await mkListSurface(store);
  const r = await surface.callHost('asset', { action: 'list' }, 'tool');
  assert.equal(r.total, 4);
  assert.equal(r.assetIds.length, 4);
  assert.ok(!('filter' in r), '无过滤时响应键与旧契约一致（一个键都不多）');
  const it = r.items.find((x) => x.assetId === 'sha256:l2');
  assert.equal(it.role, 'take');
  assert.deepEqual(it.scene, { sceneId: 'mv-1' });
  assert.equal(it.origin, 'user_reshoot');
  assert.equal(it.status, 'draft');
  const it3 = r.items.find((x) => x.assetId === 'sha256:l3');
  assert.equal(it3.role, 'standard');
  assert.equal(it3.scene, null, '标准模式资产 scene=null（诚实，不编）');
});
await t('role/scene 过滤走索引（servedBy:index）；交集正确', async () => {
  const store = globalThis.__w1ListStore;
  const surface = await mkListSurface(store);
  const r1 = await surface.callHost('asset', { action: 'list', role: 'anchor' }, 'tool');
  assert.deepEqual(r1.assetIds, ['sha256:l1']);
  assert.equal(r1.filter.servedBy, 'index');
  const r2 = await surface.callHost('asset', { action: 'list', scene: 'mv-1' }, 'tool');
  assert.deepEqual(r2.assetIds.sort(), ['sha256:l1', 'sha256:l2']);
  const r3 = await surface.callHost('asset', { action: 'list', role: 'take', scene: 'mv-1' }, 'tool');
  assert.deepEqual(r3.assetIds, ['sha256:l2'], 'role×scene 交集');
});
await t('索引表未注入 ⇒ 全扫兜底（servedBy:scan，结果一致）', async () => {
  const store = globalThis.__w1ListStore;
  const surface = await mkListSurface(store, { withIndex: false });
  const r = await surface.callHost('asset', { action: 'list', role: 'keyframe' }, 'tool');
  assert.deepEqual(r.assetIds, ['sha256:l4']);
  assert.equal(r.filter.servedBy, 'scan');
});
await t('索引 stale 的多余项被 manifests 复核滤掉（真相在 manifests）', async () => {
  const store = globalThis.__w1ListStore;
  const row = await store.byRoleTable().get('anchor');
  await store.byRoleTable().put('anchor', { assetIds: [...row.assetIds, 'sha256:stale-ghost'] });
  const surface = await mkListSurface(store);
  const r = await surface.callHost('asset', { action: 'list', role: 'anchor' }, 'tool');
  assert.deepEqual(r.assetIds, ['sha256:l1'], 'stale 多余 id 不得入集（复核滤掉）');
  const v = await AI.verifyIndexes(store);
  assert.equal(v.ok, false, '但漂移必须可见（verifyIndexes 点名）');
});
await t('role 过滤词表外 ⇒ BAD_SPEC（词表经 deps 注入）', async () => {
  const store = globalThis.__w1ListStore;
  const surface = await mkListSurface(store);
  await throwsCode(surface.callHost('asset', { action: 'list', role: 'hero' }, 'tool'), 'BAD_SPEC', 'list role 词表外');
  await throwsCode(surface.callHost('asset', { action: 'list', scene: 42 }, 'tool'), 'BAD_SPEC', 'list scene 非字符串');
});

// ── 收尾 ────────────────────────────────────────────────────────────────────
for (const d of tmpDirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* 清理失败不判红 */ } }
console.log(`\n[w1 asset-index] pass=${pass} fail=${fail}`);
if (fail) { console.error('红：有 case 未过——如实报红，不拿"没跑成"冒充"跑过且绿"'); process.exit(1); }
console.log('绿：W1 ①-⑦ 机检全过');
process.exit(0);