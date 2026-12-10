'use strict';
// kernel-derive-wire.test.mjs · W6 接线机检（G3：每条 case 附注入法——怎么让它红）
// ────────────────────────────────────────────────────────────────────────────
// 跑法：node dsh-media-core/test/kernel-derive-wire.test.mjs（独立可跑，零外部依赖——
// 只用 node: 内建；fake domains 是 KvTable 内存形状，update 要求 key 已存在＝宿主同规则）。
// 覆盖（W6 三挂点，缝清单见 w2-derive 完工报）：
//   挂点① 抽帧派生：video persist 成功 ⇒ extractFrames（触发秒位/帧落库/幂等重跑/失败可见不挡主流程/非视频不触发）
//   挂点② L2 保脸校验：buildRequest 载荷 / recordScore 收分 additive / verdict 阈值注册缝（缺席⇒null 不冒充判过）
//   挂点③ 漂移上屏：连降告警落账（settle/scene_drift+warn）/ 不漂移不伪造 / 不碰 scene-engine 判据 / 事件纪律闭集
// 底座纪律：真 createStore＋真 ledgers（appendStat 词表机检生效——kind 越界当场红）；
// 派生执行器/探针经 opts.derive 注入替身（不起真 ffmpeg；真 ffmpeg 路径归 derive.test.mjs）。
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = new URL('../', import.meta.url).pathname;          // dsh-media-core/
const { createMediaKernel } = await import(ROOT + 'src/core/kernel.mjs');
const { STAT_KINDS } = await import(ROOT + 'src/ledgers/vocab.mjs');
const { assembleAssetManifest } = await import(ROOT + 'src/core/manifest.mjs');

let pass = 0, fail = 0;
const t = async (name, fn) => {
  try { await fn(); pass++; console.log(`ok   ${name}`); }
  catch (e) { fail++; console.log(`FAIL ${name} — ${e?.message || e}`); }
};

const sha64 = (s) => 'sha256:' + crypto.createHash('sha256').update(String(s)).digest('hex');
const MODEL_SHA = sha64('w6-model');

// ── fake domains（KvTable 内存形状；global get/set 供 ledgers 的 seq 计数器）──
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

// ── home/clock/log（每 case 独立 mkKernel；home 目录共享但资产内容寻址不撞）──
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'w6-wire-'));
const home = {
  objects: path.join(tmpRoot, 'objects'),
  workspace: path.join(tmpRoot, 'workspace'),
  temp: path.join(tmpRoot, 'temp'),
};
fs.mkdirSync(home.objects, { recursive: true });
fs.mkdirSync(home.workspace, { recursive: true });
fs.mkdirSync(home.temp, { recursive: true });
let nowMs = 1_700_000_000_000;
const clock = () => nowMs;
let logs = [];
const log = (level, text) => logs.push({ level, text: String(text ?? '') });

function mkKernel(deriveInj = {}) {
  logs = [];
  const domains = mkDomains();
  const k = createMediaKernel({
    home, domains, clock, log,
    providers: [], faults: {}, config: {},
    ...(Object.keys(deriveInj).length ? { derive: deriveInj } : {}),
  });
  return { k, domains };
}
async function seedModels(k) {
  await k.store.modelsTable().put(MODEL_SHA, { model: 'minimax-h3-fl2va-int8', sha256: MODEL_SHA });
}

// ── 夹具（与 derive.test 同式：假字节即可——存在性检查才是挂点①的纪律）──
const fakeProbe = async () => ({ ok: true, note: 'fake probe: ffmpeg present' });
function fakeExtractor() {
  const calls = [];
  const fn = async (ctx) => {
    calls.push(ctx.seconds.slice());
    const files = [];
    for (const sec of ctx.seconds) {
      const p = path.join(ctx.outDir, `frame-${String(sec).replace('.', '_')}.png`);
      fs.writeFileSync(p, Buffer.from(`fake-png-frame-sec-${sec}`));
      files.push({ sec, path: p });
    }
    return { files, errors: [] };
  };
  return { fn, calls };
}
function mkVideoManifest(bytes, { durationS = 3 } = {}) {
  return assembleAssetManifest({
    kind: 'video',
    bits: {
      bytes, contentType: 'video/mp4',
      lineage: {
        provider: 'video-gen', service: null, recipe: 'minimax.h3.fl2va.i2v', recipeSha16: 'abc12345',
        model: 'minimax-h3-fl2va-int8', modelSha: MODEL_SHA, seed: 42, params: {}, parentAssets: [],
      },
    },
    run: { jobId: 'mr_w6', sessionId: 'ses_w6', turn: null, toolCallId: null },
    measured: durationS == null ? {} : { width: 64, height: 64, durationS, fps: 30 },
    compliance: {
      aiLabel: false, watermark: false, licenseModel: 'unknown', licenseUsage: 'unknown', music: [],
      consent: { granted: true, scope: ['scene_derivation'], evidenceRef: 'test-consent-ref', grantedAt: 1000, revokedAt: null },
      visibility: 'private', ttlMs: 259_200_000, purgedAt: null,
    },
  });
}
const MEASURED_3S = { width: 64, height: 64, durationS: 3, fps: 30 };
async function seedAnchor(k, id) {
  await k.store.manifestsTable().put(id, {
    id, kind: 'image', mime: 'image/png', bytes: 10, width: 8, height: 8,
    lineage: { sessionId: 'ses_w6', provider: 'host-upload', parentAssets: [] },
    compliance: { consent: { granted: true, scope: ['store'], evidenceRef: 'r' }, visibility: 'private' },
    identityScores: [],
  });
}

// ── 挂点①：抽帧派生 ─────────────────────────────────────────────────────────
// G3 注入法（三条红路）：① 挂点①的 kind==='video' 判断删掉 ⇒ case 1-4 红（image 也触发）；
// ② derivedFrameSeconds 恒回空 Set（幂等读面断）⇒ case 1-2 红（重跑白抽帧）；
// ③ maybeDeriveVideoFrames 的 catch 改成空函数（静默吃错）⇒ case 1-3 红（warn/红登记册断言）。
console.log('[挂点①] video persist 成功 ⇒ extractFrames 接线');
await t('1-1 触发＋帧落库：秒位 t0–t2，帧 role=frame＋lineage 复核＋consent 继承＋by_role 索引', async () => {
  const x = fakeExtractor();
  const { k } = mkKernel({ probe: fakeProbe, extract: x.fn });
  await seedModels(k);
  const bytes = Buffer.from('fake-video-bytes-w6-1');
  const r = await k.persistArtifact({ bytes, manifest: mkVideoManifest(bytes), measured: MEASURED_3S });
  assert.ok(r.assetId, 'video 应落库');
  assert.deepEqual(x.calls, [[0, 1, 2]], '假抽帧执行器应收到秒位 t0–t2（durationS=3 ⇒ ceil=3 帧）');
  const entries = await k.store.manifestsTable().entries();
  const frames = entries.map(([, v]) => v).filter((v) => v.role === 'frame');
  assert.equal(frames.length, 3, '三帧应经 writer（＝persist）落库');
  assert.deepEqual(frames.map((f) => f.lineage.frameTsSec).sort((a, b) => a - b), [0, 1, 2]);
  for (const f of frames) {
    assert.deepEqual(f.lineage.parentAssets, [r.assetId], '帧的唯一父＝源视频');
    assert.equal(f.compliance.consent.granted, true, 'consent 原样继承源（不许独立续命）');
    assert.equal(f.compliance.ttlMs, 259_200_000, 'TTL 原样继承源');
  }
  const row = await k.store.byRoleTable().get('frame');
  assert.equal(row.assetIds.length, 3, 'writer 走 persist ⇒ w1 by_role 索引同步维护');
  assert.deepEqual(k.videoDerive.counters(), { triggered: 1, ok: 1, failed: 0 });
  assert.equal(logs.filter((l) => l.level === 'warn').length, 0, '正路不许有 warn');
});
await t('1-2 幂等重跑：同视频再 persist ⇒ 秒位全已派生，零新增、抽帧执行器不再起', async () => {
  const x = fakeExtractor();
  const { k } = mkKernel({ probe: fakeProbe, extract: x.fn });
  await seedModels(k);
  const bytes = Buffer.from('fake-video-bytes-w6-2');
  const r1 = await k.persistArtifact({ bytes, manifest: mkVideoManifest(bytes), measured: MEASURED_3S });
  assert.ok(r1.assetId);
  assert.equal(x.calls.length, 1);
  const r2 = await k.persistArtifact({ bytes, manifest: mkVideoManifest(bytes), measured: MEASURED_3S });
  assert.equal(r2.deduped, true, '同内容应命中幂等（deduped）');
  assert.equal(x.calls.length, 1, '重跑不许再起抽帧执行器（幂等过滤在 ffmpeg 之前）');
  const entries = await k.store.manifestsTable().entries();
  assert.equal(entries.filter(([, v]) => v.role === 'frame').length, 3, '帧数保持 3（不重复派生）');
  assert.deepEqual(k.videoDerive.counters(), { triggered: 2, ok: 2, failed: 0 });
});
await t('1-3 失败可见不挡主流程：durationS 未实测 ⇒ 响亮拒落红登记册＋warn，persist 结论不变', async () => {
  const { k } = mkKernel({ probe: fakeProbe });
  await seedModels(k);
  const bytes = Buffer.from('fake-video-bytes-w6-3');
  const r = await k.persistArtifact({ bytes, manifest: mkVideoManifest(bytes, { durationS: null }) });   // 无 measured、无 probeMedia
  assert.ok(r.assetId, 'persist 主流程结论不许被派生失败推翻');
  assert.equal(k.videoDerive.counters().failed, 1);
  const fails = k.videoDerive.failures();
  assert.equal(fails.length, 1);
  assert.equal(fails[0].code, 'DEPENDENCY_MISSING', '未实测时长 ⇒ 响亮拒（未知≠0，不猜帧数）');
  assert.ok(fails[0].videoAssetId.startsWith('sha256:'));
  assert.ok(logs.some((l) => l.level === 'warn' && l.text.includes('挂点①')), '失败必须 warn 上屏（不许静默 catch(e){}）');
});
await t('1-4 非视频不触发：image persist ⇒ 挂点①计数零变化（挂点纪律：只 kind=video）', async () => {
  const x = fakeExtractor();
  const { k } = mkKernel({ probe: fakeProbe, extract: x.fn });
  await seedModels(k);
  const bytes = Buffer.from('fake-image-bytes-w6-4');
  const m = assembleAssetManifest({
    kind: 'image',
    bits: { bytes, contentType: 'image/png', lineage: { provider: 'video-gen', service: null, recipe: 'r', recipeSha16: 'abc12345', model: 'minimax-h3-fl2va-int8', modelSha: MODEL_SHA, seed: null, params: {}, parentAssets: [] } },
    run: { jobId: 'mr_w6', sessionId: 'ses_w6', turn: null, toolCallId: null },
    measured: { width: 8, height: 8 },
    compliance: { aiLabel: false, watermark: false, licenseModel: 'unknown', licenseUsage: 'unknown', music: [], consent: { granted: true, scope: ['scene_derivation'], evidenceRef: 'test-consent-ref', grantedAt: 1000, revokedAt: null }, visibility: 'private', ttlMs: null, purgedAt: null },
  });
  const r = await k.persistArtifact({ bytes, manifest: m, measured: { width: 8, height: 8 } });
  assert.ok(r.assetId);
  assert.equal(x.calls.length, 0);
  assert.deepEqual(k.videoDerive.counters(), { triggered: 0, ok: 0, failed: 0 });
});

// ── 挂点②：L2 保脸校验 ──────────────────────────────────────────────────────
// G3 注入法：① buildRequest 去掉 costNote ⇒ 2-1 红（VLM 配额纪律断言）；
// ② recordScore 改成覆盖 identityScores ⇒ 2-2 红（additive 断言）；
// ③ verdict 在阈值缺席时硬编一个过线 ⇒ 2-3 红（passed:null 断言）。
console.log('[挂点②] L2 保脸校验面（core 只产载荷＋收分，不自己调 VLM——§3.6 唯一通道）');
await t('2-1 buildRequest 载荷：v=l2-v1、frames/anchor/shotLabel 透传、costNote 随载荷（VLM 配额纪律）', async () => {
  const { k } = mkKernel();
  const f0 = sha64('f0'), f1 = sha64('f1'), f2 = sha64('f2'), anchor = sha64('anchor-5');
  const req = k.identityEval.buildRequest({ frames: [f0, f1, f2], anchorAssetId: anchor, shotLabel: 'mirror1' });
  assert.equal(req.v, 'l2-v1');
  assert.equal(req.task, 'identity_eval');
  assert.deepEqual(req.frames, [f0, f1, f2]);
  assert.equal(req.anchorAssetId, anchor);
  assert.equal(req.shotLabel, 'mirror1');
  assert.ok(typeof req.costNote === 'string' && req.costNote.length, 'costNote 必须随载荷（VLM 调用消耗配额、不免费）');
});
await t('2-2 recordScore 收分：identityScores additive 追加＋stats 事件 kind=settle rule=l2_eval（带成本注记）', async () => {
  const { k } = mkKernel();
  const anchor = sha64('anchor-6');
  await seedAnchor(k, anchor);
  const r1 = await k.identityEval.recordScore(anchor, { score: 0.7, yaw: 0.1, meta: { sceneId: 'scene.mv', shotLabel: 'mirror1', round: 1 } });
  assert.equal(r1.identityScores, 1);
  const r2 = await k.identityEval.recordScore(anchor, { score: 0.55, yaw: 0.2, meta: { round: 2 } });
  assert.equal(r2.identityScores, 2, '同资产重评 additive（方差靠追加序列算，不覆盖历史）');
  const m = await k.store.manifestsTable().get(anchor);
  assert.equal(m.identityScores.length, 2);
  assert.equal(m.identityScores[0].score, 0.7, '失败史/首评分不被覆盖');
  const evs = (await k.store.eventsTable().entries()).map(([, v]) => v).filter((e) => e.rule === 'l2_eval');
  assert.equal(evs.length, 2, '两次收分两条事件（真 appendStat 词表机检生效）');
  assert.ok(STAT_KINDS.includes(evs[0].kind), 'kind 必须在 STAT_KINDS 闭集');
  assert.ok(evs[0].note && evs[0].note.includes('配额'), '成本注记随事件');
  assert.equal(evs[0].scene, 'scene.mv', 'scene 归因随 meta.sceneId');
});
await t('2-3 verdict 阈值注册缝：缺席⇒passed:null 不冒充判过；在册⇒按阈值判；显式参数优先于注册', async () => {
  const { k, domains } = mkKernel();
  const anchor = sha64('anchor-7');
  await seedAnchor(k, anchor);
  await k.identityEval.recordScore(anchor, { score: 0.7 });
  assert.equal(await k.identityEval.readThreshold(), null, 'media_config 未登记 ⇒ null');
  const v0 = await k.identityEval.verdict(anchor);
  assert.equal(v0.threshold, null);
  assert.equal(v0.passed, null, '阈值未注入 ⇒ 不拿没阈值的判过冒充判过');
  await domains.config.table('entries').put('identity-gate:threshold', { kind: 'identity-gate', name: 'threshold', threshold: 0.5 });
  assert.equal(await k.identityEval.readThreshold(), 0.5, '注册行在场 ⇒ 读到阈值');
  const v1 = await k.identityEval.verdict(anchor);
  assert.equal(v1.threshold, 0.5);
  assert.equal(v1.passed, true, '均值 0.7 ≥ 0.5 ⇒ 过线');
  const v2 = await k.identityEval.verdict(anchor, 0.9);
  assert.equal(v2.threshold, 0.9, '显式 thresholdOverride 优先于注册缝');
  assert.equal(v2.passed, false, '均值 0.7 < 0.9 ⇒ 未过线');
});

// ── 挂点③：漂移上屏 ─────────────────────────────────────────────────────────
// G3 注入法：① reportSceneDrift 把 null 载荷也 appendStat ⇒ 3-2 红（不伪造断言）；
// ② 落账后顺手改场景记录 ⇒ 3-3 红（scene-engine 判据不动断言）；
// ③ driftAlertEvent 的 rule 造新词 ⇒ 3-4 红（事件纪律闭集断言）。
console.log('[挂点③] 漂移上屏（driftAlertEvent 只产载荷；落账＋上屏由本缝管）');
await t('3-1 连降 ⇒ 告警落账：kind=settle rule=scene_drift 带 sceneId＋warn 上屏', async () => {
  const { k } = mkKernel();
  const before = (await k.store.eventsTable().entries()).length;
  const r = await k.reportSceneDrift({ sceneId: 'scene.w6', rounds: [0.8, 0.6, 0.4], sessionId: 'ses_w6' });
  assert.equal(r.drifted, true);
  assert.equal(r.event.kind, 'settle');
  assert.equal(r.event.rule, 'scene_drift', 'rule 承载区分，不造新 kind');
  assert.equal(r.event.scene, 'scene.w6');
  assert.equal(r.event.outcome, 'drift_detected');
  assert.equal(r.event.declineRun, 2);
  const evs = (await k.store.eventsTable().entries()).map(([, v]) => v);
  assert.equal(evs.length, before + 1, 'appendStat 落账恰一条');
  assert.equal(evs.at(-1).rule, 'scene_drift');
  assert.ok(logs.some((l) => l.level === 'warn' && l.text.includes('drift')), '告警必须 warn 上屏（G1：不许无声）');
});
await t('3-2 不漂移/数据不足 ⇒ 不伪造告警：drifted=false、零新增事件', async () => {
  const { k } = mkKernel();
  const before = (await k.store.eventsTable().entries()).length;
  const r1 = await k.reportSceneDrift({ sceneId: 'scene.w6b', rounds: [0.8, 0.7, 0.75] });   // 无连续下降
  assert.equal(r1.drifted, false);
  assert.equal(r1.event, null);
  const r2 = await k.reportSceneDrift({ sceneId: 'scene.w6c', rounds: [0.8, 0.6] });          // 只 2 点：凑不齐"连续 2 轮下降"
  assert.equal(r2.drifted, false);
  const after = (await k.store.eventsTable().entries()).length;
  assert.equal(after, before, '不漂移 ⇒ 零新增事件（不伪造警报）');
});
await t('3-3 不碰 scene-engine 判据：漂移上报后场景记录逐字不动（stalled→active 恢复判据归 scene-engine）', async () => {
  const { k } = mkKernel();
  const sc = await k.sceneEngine.create({ type: 'mv', title: 'w6 漂移机检' });
  const beforeRec = structuredClone(await k.sceneEngine.get(sc.sceneId));
  const r = await k.reportSceneDrift({ sceneId: sc.sceneId, rounds: [0.9, 0.5, 0.2] });
  assert.equal(r.drifted, true);
  const afterRec = await k.sceneEngine.get(sc.sceneId);
  assert.deepEqual(afterRec, beforeRec, 'reportSceneDrift 只落账＋上屏，不写场景记录');
  assert.equal(afterRec.status, 'active');
});
await t('3-4 事件纪律：本文件全部 stats 事件 kind ∈ STAT_KINDS 16 项闭集，rule 承载 l2_eval/scene_drift 区分', async () => {
  const { k } = mkKernel();
  const anchor = sha64('anchor-11');
  await seedAnchor(k, anchor);
  await k.identityEval.recordScore(anchor, { score: 0.6 });
  await k.reportSceneDrift({ sceneId: 'scene.w6d', rounds: [0.8, 0.6, 0.4] });
  const evs = (await k.store.eventsTable().entries()).map(([, v]) => v);
  assert.equal(evs.length, 2, '收分×1＋漂移×1 恰两条');
  for (const e of evs) assert.ok(STAT_KINDS.includes(e.kind), `kind ${JSON.stringify(e.kind)} 越出闭集（不造词）`);
  const rules = new Set(evs.map((e) => e.rule).filter(Boolean));
  assert.ok(rules.has('l2_eval') && rules.has('scene_drift'), '两类区分都在 rule 位上');
});

// ── 收尾 ─────────────────────────────────────────────────────────────────────
fs.rmSync(tmpRoot, { recursive: true, force: true });
console.log(`summary: pass=${pass} fail=${fail}`);
process.exitCode = fail ? 1 : 0;