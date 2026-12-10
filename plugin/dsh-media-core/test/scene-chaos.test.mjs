// scene-chaos.test.mjs · W4 混沌演练 4 case＋停摆加验（计划 §2 W4 验收「混沌演练 4 case（G3）」／
// 失败分析 §2 G3：验收可证伪——每条 case 附注入法「怎么让它红」，写在 case 上方注释）。
// 独立可跑：node dsh-media-core/test/scene-chaos.test.mjs（或 cd dsh-media-core && node test/scene-chaos.test.mjs）
// ────────────────────────────────────────────────────────────────────────────
// 零外部依赖：只用 node: 内建＋仓内 core 小件。fake 形状照抄既有测试（不发明第二套语义）：
//   · scenes 假表/假时钟：test/scene-engine.test.mjs（本文件加 per-record 序列化语义，理由见 case 1 注释）；
//   · store/manifest/gc/publish 假法：test/asset-index.test.mjs（w1 ORPHANED 链 case 的手法，走本文件自己的 fake）；
//   · derive 假写手/假抽帧/假探测注入：test/derive.test.mjs；
//   · identity-gate 假 store/假 appendStat：test/identity-gate.test.mjs。
// 对应关系（plan W4 验收行 → 本文件 case 组）：
//   [1] 杀 3083 于 job 中途 ⇒ 续做（boot 对账范式照搬 media_runs：状态全在表里，重启即续）
//   [2] 源资产 tombstone ⇒ ORPHANED（sweepOrphans/reuseProblem/publish fail-closed 全链）
//   [3] 缺 ffmpeg ⇒ 产物 0（COMPOSE_NO_FFMPEG；X-Theater 占位冒充成片的回归锁）
//   [4] VLM 方差超阈 ⇒ 降级（gateVerdict 真相：passed:false 或 passed:null 降级；不假装有分）
//   [5] 加验（G1）：停摆上屏（stallCheck 超阈 ⇒ stalled＋事件＋list 可见；停摆不静默）
'use strict';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = new URL('../', import.meta.url).pathname;   // dsh-media-core/
const REPO = path.resolve(ROOT, '..');                    // plugin 工作区根

const { createSceneEngine } = await import(ROOT + 'src/core/scene-engine.mjs');
const { extractFrames } = await import(ROOT + 'src/core/derive.mjs');
const { gateVerdict } = await import(ROOT + 'src/core/identity-gate.mjs');
const { createGcGate } = await import(ROOT + 'src/core/gc.mjs');
const { createPersistGate } = await import(ROOT + 'src/core/persist.mjs');
const AI = await import(ROOT + 'src/core/asset-index.mjs');
const { createToolSurface } = await import(ROOT + 'src/tools/index.mjs');

let pass = 0, fail = 0;
const t = async (name, fn) => {
  try { await fn(); pass += 1; console.log('  ok  ', name); }
  catch (e) { fail += 1; console.error('  FAIL', name, '\n       ', String(e && e.message).split('\n')[0]); }
};
const sha64 = (c) => 'sha256:' + c.repeat(64);
const tmpDirs = [];   // 收尾统一清（清理失败不判红——字节不是判据）

// ════════════════════════════════════════════════════════════════════════════
// [1] 混沌：杀实例于 job 中途 ⇒ 续做（boot 对账范式照搬 media_runs）
// ────────────────────────────────────────────────────────────────────────────
// G3 注入法（怎么让它红）：
//   ① 把本文件的假表改成共享引用（get/put 不 structuredClone）⇒「put 前抛错 ⇒ 表里保持旧步」红——
//      advance 的内存就地变更会漏写进表行，case 验的就是假表的共享别名而不是引擎的半写纪律；
//   ② 让 create/advance/setData 不落表（只改内存 rec）⇒ 第二实例 get/list 恢复红（stepIndex/gates/data 全丢）；
//   ③ 把 advance 改成「先 put 后改内存」或 put 分两步写 ⇒ 崩溃注入后表里出现半写（gates 加了、stepIndex 没加）⇒ 红。
// 为什么假表要 per-record 序列化（put/get 双 clone）：真宿主 media_scenes 域是 per-record 持久化，
// 内存中途对象与表行**不是别名**——只有这种假表才能诚实模拟「崩溃在 put 前 ⇒ 表里还是旧步」。
// （scene-engine.test.mjs 的假表是共享引用形，那个形状验不了半写语义；此处是刻意偏差，注释在册。）
console.log('[1] 混沌·杀于 job 中途 ⇒ 续做（第二实例对账＋崩溃注入不半写＋新实例续做成功）');
{
  const fakeTable = () => {
    const m = new Map();
    const fault = { throwNextPut: false };
    return {
      m, fault,
      async get(k) { const v = m.get(String(k)); return v === undefined ? null : structuredClone(v); },
      async put(k, v) {
        if (fault.throwNextPut) { fault.throwNextPut = false; throw new Error('injected: crash before put（模拟 3083 杀于 job 中途）'); }
        m.set(String(k), structuredClone(v));
      },
      async keys() { return [...m.keys()]; },
    };
  };
  const fakeClock = (start = 1_000_000) => { let tt = start; return { now: () => tt, advance: (ms) => { tt += ms; } }; };
  const tbl = fakeTable(); const clk = fakeClock(); const events = [];
  const mkEngine = () => createSceneEngine({ scenesTable: tbl, emit: (rule, p) => events.push({ rule, ...p }), clock: clk.now });

  await t('推进两步＋写流程数据 ⇒ 第二实例（同表）get/list 完整恢复（状态全在表里，重启即续）', async () => {
    const engineA = mkEngine();
    const sc = await engineA.create({ type: 'mv', title: '混沌·续做' });
    await engineA.advance(sc.sceneId, { decision: 'approved' });   // 步1 song（user gate）
    await engineA.advance(sc.sceneId, { decision: 'approved' });   // 步2 cast（user gate）
    await engineA.setData(sc.sceneId, { board: ['镜1·天台', '镜2·街景'], style: 'neon' });
    tbl.__sceneId = sc.sceneId;   // 给同组后续 sub-case 用（同 case 组内共享夹具）
    // ── 模拟重启：第二个 engine 实例挂同一张表（boot 对账范式照搬 media_runs）──
    const engineB = mkEngine();
    const restored = await engineB.get(sc.sceneId);
    assert.equal(restored.stepIndex, 2, 'stepIndex 必须从表里恢复');
    assert.equal(restored.gates.length, 2, 'gates 拍板痕迹必须从表里恢复');
    assert.deepEqual(restored.gates.map((g) => g.decision), ['approved', 'approved']);
    assert.deepEqual(restored.data, { board: ['镜1·天台', '镜2·街景'], style: 'neon' }, '流程数据（分镜表/风格）必须从表里恢复');
    assert.equal(restored.status, 'active');
    const listed = await engineB.list();
    assert.ok(listed.some((r) => r.sceneId === sc.sceneId), 'list 必须看得到恢复的场景');
    assert.ok(events.some((e) => e.rule === 'scene_create') && events.filter((e) => e.rule === 'scene_advance').length === 2);
  });
  await t('崩溃注入（put 前抛错）⇒ 表里保持旧步（不半写：gates/stepIndex 都不许多走一步）', async () => {
    const engineB = mkEngine();
    const sceneId = tbl.__sceneId;
    const before = await tbl.get(sceneId);
    tbl.fault.throwNextPut = true;
    await assert.rejects(() => engineB.advance(sceneId, { decision: 'approved' }), (e) => /crash before put/.test(e.message));
    const after = await tbl.get(sceneId);   // 直接读表（不经引擎）——表里是什么就是什么
    assert.equal(after.stepIndex, before.stepIndex, '崩溃后表里 stepIndex 必须停在旧步');
    assert.equal(after.gates.length, before.gates.length, '崩溃后表里 gates 不得半写');
    assert.equal(after.stepIndex, 2);
  });
  await t('第三个实例续做成功（从旧步接着走，不重不漏）', async () => {
    const engineC = mkEngine();
    const sceneId = tbl.__sceneId;
    const done = await engineC.advance(sceneId, { decision: 'approved' });   // 步3 portrait（shot gate）
    assert.equal(done.stepIndex, 3, '续做必须从表里的旧步（2）接着走到 3');
    assert.equal(done.gates.length, 3);
    const row = await tbl.get(sceneId);
    assert.equal(row.stepIndex, 3, '续做结果必须落表');
  });
}

// ════════════════════════════════════════════════════════════════════════════
// [2] 混沌：源资产 tombstone ⇒ ORPHANED 链（标记⇒事件⇒reuse 拒⇒publish 拒）
// ────────────────────────────────────────────────────────────────────────────
// G3 注入法（怎么让它红）：
//   ① sweepOrphans 去掉墓碑/物理缺检查（或标记不写 manifests）⇒ marked=1/orphaned:true 红；
//   ② 删掉 orphaned stats 事件（appendStat 不调）⇒ rule:'orphaned_source' 事件红；
//   ③ reuseProblem 不看 orphaned 标记 ⇒ fail-closed 拒红；
//   ④ 工具面 publish 路径删掉 orphaned 判定 ⇒ PUBLISH_BLOCKED 红（发布 spy 被叫＝fail-open）；
//   ⑤ 幂等跳过（orphaned===true ⇒ skipped）删掉 ⇒ 重扫重复发事件红。
// 手法照 w1（asset-index.test.mjs [6] ORPHANED 链 case），但 store/home/gc/publish 全走本文件的 fake。
console.log('[2] 混沌·源 tombstone ⇒ ORPHANED 链（force 删⇒sweep 标记⇒reuse/publish fail-closed）');
{
  // fake store（仿 domains 表结构；KvTable async 形状照 asset-index.test.mjs：get 缺省 null、
  // entries 回 [k,v][]、update 要求 key 已存在、put/get 双 structuredClone——序列化语义同 [1]）。
  const mkTable = (name) => {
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
  };
  const mkStore = () => {
    const tb = {
      manifests: mkTable('manifests'), bySession: mkTable('bySession'), deleted: mkTable('deleted'),
      models: mkTable('refs'), by_role: mkTable('by_role'), by_scene: mkTable('by_scene'),
    };
    return {
      _t: tb,
      manifestsTable: () => tb.manifests,
      bySessionTable: () => tb.bySession,
      deletedTable: () => tb.deleted,
      modelsTable: () => tb.models,
      byRoleTable: () => tb.by_role,
      bySceneTable: () => tb.by_scene,
    };
  };
  // manifest 夹具（仓内 base.valid.json＝字段形状唯一事实源；__note 是夹具说明键、非字段）——照 w1。
  const BASE = (() => { const m = JSON.parse(fs.readFileSync(path.join(REPO, 'test-fixtures/manifests/base.valid.json'), 'utf8')); delete m.__note; return m; })();
  const MODEL_SHA = sha64('1');
  let bytesSeq = 0;
  const uniqBytes = (tag = 'chaos') => { bytesSeq += 1; return Buffer.from(`chaos-asset-${tag}-${bytesSeq}-${Math.random()}`); };
  const mkManifest = (o = {}) => {
    const m = structuredClone(BASE);
    m.id = 'sha256:RECOMPUTED';
    m.lineage.modelSha = o.modelSha ?? MODEL_SHA;
    if (o.parentAssets !== undefined) m.lineage.parentAssets = o.parentAssets;
    if (o.role !== undefined) m.role = o.role;
    return m;
  };
  const mkHome = () => {
    const objects = fs.mkdtempSync(path.join(os.tmpdir(), 'chaos-obj-'));
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'chaos-tmp-'));
    tmpDirs.push(objects, temp);
    return { objects, temp, workspace: temp };
  };
  const store = mkStore(); const home = mkHome();
  const events = [];
  const pGate = createPersistGate({ store, home, clock: () => Date.now(), log: () => {}, appendStat: async (b) => { events.push(b); return b; }, faults: {} });
  const gcGate = createGcGate({ store, home, clock: () => Date.now(), log: () => {}, appendStat: async (b) => { events.push(b); return b; } });

  const parent = await pGate.persistArtifact({ bytes: uniqBytes('parent'), manifest: mkManifest({ role: 'source' }), models: [{ sha256: MODEL_SHA }] });
  const child = await pGate.persistArtifact({ bytes: uniqBytes('child'), manifest: mkManifest({ role: 'keyframe', parentAssets: [parent.assetId] }), models: [{ sha256: MODEL_SHA }] });

  await t('源被引用时拒删（IN_USE）⇒ force 通道删除落墓碑（ORPHANED 链的前半段）', async () => {
    const del0 = await gcGate.gc({ assetIds: [parent.assetId], approve: true });
    assert.equal(del0.results[0].denied, 'IN_USE', '前置：被引用时拒删（正确行为）');
    const del = await gcGate.gc({ assetIds: [parent.assetId], approve: true, purge: true, force: true });
    assert.equal(del.results[0].deleted, true);
    assert.ok(await store.deletedTable().get(parent.assetId), '墓碑必须落 deleted 表');
    // 下游断链标记在册（parentBrokenAssets 保留血缘，不许静默抹）
    const childRow = await store.manifestsTable().get(child.assetId);
    assert.ok((childRow.lineage?.parentBrokenAssets || []).includes(parent.assetId), 'force 删除后下游断链标记在册');
  });
  await t('sweepOrphans ⇒ marked=1＋orphaned:true＋orphanedBy 点名源＋stats 事件（kind:purge rule:orphaned_source）', async () => {
    const sweep = await gcGate.sweepOrphans();
    assert.equal(sweep.marked, 1, `sweep 必须标记断链派生物：${JSON.stringify(sweep)}`);
    assert.equal(sweep.assetIds[0], child.assetId);
    const cm = await store.manifestsTable().get(child.assetId);
    assert.equal(cm.orphaned, true);
    assert.ok((cm.orphanedBy || []).includes(parent.assetId), 'orphanedBy 点名源');
    const ev = events.find((e) => e.rule === 'orphaned_source');
    assert.ok(ev, `必须有 orphaned stats 事件：${JSON.stringify(events.map((e) => e.rule))}`);
    assert.equal(ev.kind, 'purge', 'STAT_KINDS 闭集不新增 kind（lead 裁决：rule 做区分）');
    assert.equal(ev.outcome, 'marked_orphaned');
    assert.equal(ev.missingParents[0].why, 'tombstoned');
    // 幂等：重复扫不重复标记/发事件（停摆/事件都不许多多刷屏，也不许多漏）
    const evCount = events.length;
    const sweep2 = await gcGate.sweepOrphans();
    assert.equal(sweep2.marked, 0);
    assert.equal(sweep2.skipped, 1);
    assert.equal(events.length, evCount, '幂等：不得重复发事件');
  });
  await t('reuseProblem ⇒ fail-closed（orphaned:true＋reasons 点名）；正常资产 ⇒ reasons 空', async () => {
    const rp = await gcGate.reuseProblem(child.assetId);
    assert.equal(rp.orphaned, true);
    assert.ok(rp.reasons.length, 'reuseProblem 必须给 reasons（fail-closed 判据）');
    assert.ok(rp.reasons[0].startsWith('orphaned:'), `reasons 形状：${JSON.stringify(rp.reasons)}`);
    const rpOk = await gcGate.reuseProblem(parent.assetId);
    assert.equal(rpOk.orphaned, false, '已删资产不在 manifests（asset_missing 分支），不得冒充 orphaned');
  });
  await t('工具面 publish：orphaned ⇒ PUBLISH_BLOCKED（发布闸 0 次）；正常资产 ⇒ 放行', async () => {
    const published = [];
    const surface = createToolSurface({
      clock: () => Date.now(), log: () => {},
      tables: { manifests: store.manifestsTable(), deleted: store.deletedTable(), byRole: store.byRoleTable(), byScene: store.bySceneTable() },
      assetRoleValues: AI.ROLE_VALUES,
      publish: async (p) => { published.push(p); return { assetId: p.assetId, ok: true }; },
    });
    // 正常对照资产（裸行即可——publish 路径只判 orphaned 后透传给发布 spy，闸门自身判据归 publish.mjs）
    await store.manifestsTable().put('sha256:chaosok', { id: 'sha256:chaosok', kind: 'image' });
    let blocked = null;
    try { await surface.callHost('asset', { action: 'publish', assetId: child.assetId }, 'tool'); } catch (e) { blocked = e; }
    assert.ok(blocked, 'orphaned 发布必须被挡');
    assert.equal(blocked.code, 'PUBLISH_BLOCKED');
    assert.equal(published.length, 0, 'fail-closed：被挡时不得碰发布闸');
    const r = await surface.callHost('asset', { action: 'publish', assetId: 'sha256:chaosok' }, 'tool');
    assert.equal(r.ok, true, '非 orphaned ⇒ 放行到发布闸');
    assert.equal(published.length, 1);
  });
}

// ════════════════════════════════════════════════════════════════════════════
// [3] 混沌：缺 ffmpeg ⇒ 产物 0（COMPOSE_NO_FFMPEG；不静默、不拿占位冒充）
// ────────────────────────────────────────────────────────────────────────────
// G3 注入法（怎么让它红）：
//   ① 删掉 extractFrames 第⑥段「probe 抛错 ⇒ noFfmpegError」的 catch（或改成静默继续抽帧）⇒
//      写手/抽帧被叫 ⇒ 红；② 探测失败改成「拿占位帧冒充」⇒ 红（产物数必须 0）；
//   ③ 把 noFfmpegError 的码改成别的词 ⇒ 红（COMPOSE_NO_FFMPEG 是词表在册码，M3-03）。
// fake 形状照 derive.test.mjs（假写手/假抽帧执行器/假幂等索引/假探测）——probe 注入「抛 ENOENT」
// （本 case 的注入点：探测段抛错＝按「未证明在」处理，不假装探过）。
console.log('[3] 混沌·缺 ffmpeg ⇒ COMPOSE_NO_FFMPEG 且产物 0（probe 抛 ENOENT 注入）');
{
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'chaos-ffmpeg-'));
  tmpDirs.push(home);
  const objectsDir = path.join(home, 'objects');
  const tmpDir = path.join(home, 'temp');
  fs.mkdirSync(objectsDir, { recursive: true });
  fs.mkdirSync(tmpDir, { recursive: true });
  const VIDEO_ID = sha64('a');
  // 源视频 manifest（形状照 derive.test.mjs：13s 实测＋consent 在册——consent 段在探测段之前，必须过）
  const sourceManifest = {
    id: VIDEO_ID, kind: 'video', mime: 'video/mp4', bytes: 4096,
    width: 1280, height: 720, durationS: 13, fps: 24,
    lineage: { jobId: 'mr_chaos', sessionId: 'ses_chaos', turn: null, toolCallId: null, provider: 'video-gen', service: null, recipe: 'minimax.h3.fl2va.i2v', recipeSha16: 'abc12345', model: 'minimax-h3-fl2va-int8', modelSha: sha64('b'), seed: 42, params: {}, parentAssets: [] },
    compliance: {
      aiLabel: false, watermark: false, licenseModel: 'unknown', licenseUsage: 'unknown', music: [],
      consent: { granted: true, scope: ['scene_derivation'], evidenceRef: 'test-consent-ref', grantedAt: 1000, revokedAt: null },
      visibility: 'private', ttlMs: 259_200_000, purgedAt: null,
    },
    scene: { sceneId: 'scene.mv', stepId: 'look' },
    origin: 'system',
  };
  fs.mkdirSync(path.join(objectsDir, VIDEO_ID.slice(7, 9)), { recursive: true });
  fs.writeFileSync(path.join(objectsDir, VIDEO_ID.slice(7, 9), VIDEO_ID), Buffer.from('fake-video-bytes-chaos'));
  // 假写手/假抽帧/假幂等索引/假 inheritConsent（照 derive.test.mjs 形状）
  const writes = [];
  const writerFn = async ({ bytes }) => { writes.push(bytes); return { assetId: sha64('w'), deduped: false }; };
  const extractCalls = [];
  const extractFn = async (ctx) => { extractCalls.push(ctx.seconds.slice()); return { files: [], errors: [] }; };
  const hasDerivativeFn = async () => false;
  const inheritConsentFn = (src) => (src?.compliance?.consent ? { consent: src.compliance.consent, ttlMs: src.compliance.ttlMs ?? null } : null);
  const deps = { writer: writerFn, objectsDir, tmpDir, probe: null, inheritConsent: inheritConsentFn, hasDerivative: hasDerivativeFn, extract: extractFn };

  await t('probe 抛 ENOENT ⇒ COMPOSE_NO_FFMPEG；写手 0 次、抽帧 0 次、无产物清单（不静默）', async () => {
    const enoentProbe = async () => { const e = new Error('spawn /usr/bin/ffmpeg ENOENT'); e.code = 'ENOENT'; throw e; };
    let result = null; let caught = null;
    try { result = await extractFrames({ ...deps, probe: enoentProbe }, sourceManifest); } catch (e) { caught = e; }
    assert.ok(caught, '缺 ffmpeg 必须响亮抛错（静默回空＝另一种造假）');
    assert.equal(result, null, '抛错路径不得返回带产物清单的结果对象');
    assert.equal(caught.code, 'COMPOSE_NO_FFMPEG', '词表在册码（M3-03），不造新词');
    assert.ok(caught.reasons.includes('probe_threw'), '探测抛错按「未证明在」处理（不假装探过）');
    // 底座已知偏差（2026-12-09 混沌演练发现，已 send_message 报 lead）：noFfmpegError 的
    // `...extra` 展开在 extra.reasons 在场时**覆盖**基础 reasons（derive.mjs:51-55）——
    // 意图是 ['compose_no_ffmpeg', ...extra.reasons]，实得只有 extra.reasons。
    // **lead 裁决修复（2026-12-09T18:57+08:00）**：...extra 前移、显式 reasons 赢。
    // 本断言为修复后真相（基础标记在册＋extra 标记在册）。
    assert.deepEqual(caught.reasons, ['compose_no_ffmpeg', 'probe_threw'], '修复后形状：基础标记＋extra 标记并存');
    assert.match(caught.nextAction, /产物数为 0|占位/, 'nextAction 说人话：产物 0，绝不拿占位帧冒充');
    assert.equal(writes.length, 0, '写手 0 次（产物 0 的物理面）');
    assert.equal(extractCalls.length, 0, '抽帧执行器 0 次（探测段就拦住了）');
    // tmp 无半成品目录（探测段在写路径之前拦下，不留残留）
    assert.deepEqual(fs.readdirSync(tmpDir).filter((d) => d.startsWith('derive-frames-')), []);
  });
  await t('对照：同一注入下 probe 回 ok:false（不抛）同样 COMPOSE_NO_FFMPEG、产物 0', async () => {
    const writes2 = [];
    let caught = null;
    try {
      await extractFrames({ ...deps, writer: async ({ bytes }) => { writes2.push(bytes); return { assetId: sha64('w') }; }, probe: async () => ({ ok: false, code: 'COMPOSE_NO_FFMPEG', note: 'injected: no ffmpeg' }) }, sourceManifest);
    } catch (e) { caught = e; }
    assert.ok(caught);
    assert.equal(caught.code, 'COMPOSE_NO_FFMPEG');
    assert.ok(caught.reasons.includes('probe_not_ok'));
    assert.equal(writes2.length, 0);
  });
}

// ════════════════════════════════════════════════════════════════════════════
// [4] 混沌：VLM 方差超阈 ⇒ 降级（不假装有分；判据只验 gateVerdict 返回值形状）
// ────────────────────────────────────────────────────────────────────────────
// G3 注入法（怎么让它红）：
//   ① gateVerdict 在均值低于注入阈值时硬编码 passed:true ⇒ 红（阈值是阈值，不判过冒充判过）；
//   ② 阈值未注入时给 passed 布尔（而不是 null）⇒ 红（不拿没阈值的判过冒充判过）；
//   ③ 无分数时编一个 0 均值/pass 布尔 ⇒ 红（未知≠0；评审卡必须走无评分降级）。
// 口径（lead 任务书）：「方差超阈 ⇒ passed:false **或** 降级语义按 gateVerdict 真相」——
// 判据只验 gateVerdict 返回值形状；**卡面文案归 client**（评审卡无评分降级的呈现不在本判据）。
// fake store/frameRow 照 identity-gate.test.mjs。
console.log('[4] 混沌·VLM 方差超阈 ⇒ 降级（passed:false／passed:null 按 gateVerdict 真相）');
{
  // 假 manifest 表（语义对齐 store_fake：get 缺 ⇒ null；update 要求 key 已存在）——照 identity-gate.test.mjs
  const fakeStore = (initial = {}) => {
    const rows = new Map(Object.entries(initial));
    const table = {
      async get(k) { return rows.has(k) ? rows.get(k) : null; },
      async put(k, v) { rows.set(k, v); },
      async update(k, patch) {
        if (!rows.has(k)) throw new Error(`KEY_NOT_FOUND: update 要求 key 已存在（宿主同规则）：${k}`);
        rows.set(k, { ...rows.get(k), ...patch });
      },
      async entries() { return [...rows.entries()]; },
    };
    return { store: { manifestsTable: () => table }, rows };
  };
  const CLOCK = 1_700_000_000_000;
  const FRAME_ID = sha64('d');
  const frameRow = (scores = []) => ({
    id: FRAME_ID, kind: 'image', mime: 'image/png', role: 'frame',
    lineage: { sessionId: 'ses_test', parentAssets: [sha64('a')], frameTsSec: 0 },
    compliance: { consent: null, ttlMs: null },
    identityScores: scores.map((s, i) => ({ score: s, yaw: null, at: CLOCK + i, meta: null })),
  });

  await t('高方差低均序列＋注入过线阈值 ⇒ passed:false（不判过冒充判过；reason 说人话）', async () => {
    // 构造方差超阈序列：极差 0.64（0.64–0.0），均值 0.1775 低于注入阈值 0.3
    const scores = [0.64, 0.05, 0.02, 0.0];
    const { store } = fakeStore({ [FRAME_ID]: frameRow(scores) });
    const v = await gateVerdict({ store }, FRAME_ID, 0.3);
    // 返回值形状（判据只验形状；卡面文案归 client）
    assert.equal(typeof v.scoreCount, 'number');
    assert.equal(v.scoreCount, 4);
    assert.equal(typeof v.mean, 'number');
    assert.ok(v.pattern && typeof v.pattern.verdict === 'string');
    assert.equal(v.threshold, 0.3);
    assert.equal(v.passed, false, '均值 0.18 < 阈值 0.3 ⇒ 必须 passed:false');
    assert.equal(typeof v.baseline, 'object');
    assert.match(v.reason, /未过线/);
    assert.ok(Math.abs(v.mean - 0.1775) < 1e-9, `均值口径复核：实得 ${v.mean}`);
  });
  await t('同一序列·阈值未注入 ⇒ passed:null（降级语义：评审卡走无评分降级，不假装有分）', async () => {
    const { store } = fakeStore({ [FRAME_ID]: frameRow([0.64, 0.05, 0.02, 0.0]) });
    const v = await gateVerdict({ store }, FRAME_ID);
    assert.equal(v.passed, null, '阈值未注入 ⇒ 不判过/不过（passed:null 是唯一真相）');
    assert.equal(v.threshold, null);
    assert.match(v.reason, /阈值未注入/, 'note 说人话：阈值未注入（卡面降级文案归 client，此处只验形状）');
  });
  await t('无分数 ⇒ passed:null＋「无分可判」（不拿 0/空冒充有分）', async () => {
    const { store } = fakeStore({ [FRAME_ID]: frameRow([]) });
    const v = await gateVerdict({ store }, FRAME_ID, 0.3);
    assert.equal(v.passed, null, '无分可判 ⇒ 降级，不判过不过');
    assert.equal(v.scoreCount, 0);
    assert.equal(v.mean, null, '未知≠0：无分不给均值');
    assert.match(v.reason, /无分可判|还没有任何身份分/);
  });
}

// ════════════════════════════════════════════════════════════════════════════
// [5] 加验（G1）：停摆上屏——stallCheck 注入 clock 超阈 ⇒ stalled＋事件＋list 可见
// ────────────────────────────────────────────────────────────────────────────
// G3 注入法（怎么让它红）：
//   ① stallCheck 吞掉 scene_stalled 事件（不 emit）⇒ 红（MusicBox 清扫 catch(e){} 停摆无从发现的同种病）；
//   ② 停留判定改「永不成立」（dwell > stallDaysMs 改成 dwell > Infinity 之类）⇒ 红；
//   ③ status 写回表漏掉（只改内存 rec）⇒ list 可见红；
//   ④ 已 stalled 场景不跳过（status!=='active' 检查删掉）⇒ 重扫重复发事件红。
// fake 表/假时钟照 scene-engine.test.mjs（本文件 [1] 的 per-record 形同理——status 必须真落表）。
console.log('[5] 加验·G1 停摆上屏（clock 注入超阈 ⇒ stalled＋事件＋list 可见；停摆不静默）');
{
  const fakeTable = () => {
    const m = new Map();
    return {
      m,
      async get(k) { const v = m.get(String(k)); return v === undefined ? null : structuredClone(v); },
      async put(k, v) { m.set(String(k), structuredClone(v)); },
      async keys() { return [...m.keys()]; },
    };
  };
  const fakeClock = (start = 1_000_000) => { let tt = start; return { now: () => tt, advance: (ms) => { tt += ms; } }; };
  const tbl = fakeTable(); const clk = fakeClock(); const events = [];
  const engine = createSceneEngine({ scenesTable: tbl, emit: (rule, p) => events.push({ rule, ...p }), clock: clk.now });

  await t('停留超阈（3 天）⇒ status=stalled 落表＋scene_stalled 事件＋list 可见；未超阈对照不混判', async () => {
    const s1 = await engine.create({ type: 'video-free', title: '停摆·上屏' });
    clk.advance(2 * 24 * 3600 * 1000);                 // s1 已停 2 天
    const s2 = await engine.create({ type: 'music', title: '对照·未超阈' });
    clk.advance(2 * 24 * 3600 * 1000);                 // 现在：s1 停 4 天（>3 天阈），s2 停 2 天
    const stalled = await engine.stallCheck();
    assert.ok(stalled.includes(s1.sceneId), '停留 4 天 ⇒ 必须进 stalled 名单');
    assert.equal(stalled.includes(s2.sceneId), false, '停留 2 天 ⇒ 不混判（对照）');
    const rec1 = await engine.get(s1.sceneId);
    assert.equal(rec1.status, 'stalled', 'stalled 必须写回（内存改了不落表＝停摆静默的同种病）');
    assert.equal((await engine.get(s2.sceneId)).status, 'active');
    // 事件上屏（G1 不许静默）：带 sceneId 归因＋dwellMs
    const ev = events.find((e) => e.rule === 'scene_stalled');
    assert.ok(ev, `必须有 scene_stalled 事件：${JSON.stringify(events.map((e) => e.rule))}`);
    assert.equal(ev.sceneId, s1.sceneId);
    assert.equal(ev.dwellMs, 4 * 24 * 3600 * 1000);
    // list 可见（面板/agent 从 list 就能看到停摆，不只在 stallCheck 返回值里）
    const listed = await engine.list();
    const row1 = listed.find((r) => r.sceneId === s1.sceneId);
    assert.ok(row1 && row1.status === 'stalled', 'list 必须可见停摆态');
    // 幂等：重扫不重复发事件（已 stalled 不再 active ⇒ 跳过；不刷屏）
    const evCount = events.length;
    const again = await engine.stallCheck();
    assert.deepEqual(again, []);
    assert.equal(events.length, evCount, '重扫不得重复发停摆事件');
  });
}

// ── 收尾 ─────────────────────────────────────────────────────────────────────
for (const d of tmpDirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* 清理失败不判红 */ } }
console.log(`\nsummary: pass=${pass} fail=${fail}`);
if (fail) { console.error('红：有 case 未过——如实报红，不拿「没跑成」冒充「跑过且绿」'); process.exit(1); }
console.log('绿：W4 混沌演练 4 case＋G1 停摆加验全过');
process.exit(0);