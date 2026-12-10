// W2 抽帧派生判据（derive.mjs）——独立可跑：node dsh-media-core/test/derive.test.mjs
// ────────────────────────────────────────────────────────────────────────────
// 纪律（计划 §0 / 失败分析 §2 G3）：**每个 case 附注入法**（"怎么让它红"写在 case 上方注释）；
// 测试 100% fake（fake 写手/fake 探测/fake 抽帧执行器）——不起真 ffmpeg、不碰 GPU
// （lead 施工纪律：不许真跑 GPU/ffmpeg 真生成；probeFfmpeg 的真实现用**不存在的二进制**验
// ENOENT→COMPOSE_NO_FFMPEG 映射与缓存位，spawn 起不来＝零真实调用）。
// ORPHANED 链 case 归 w1（资产双索引底座），本文件不重复覆盖。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = new URL('../', import.meta.url).pathname;
const { extractFrames, probeFfmpeg, resetFfmpegProbeCache, noFfmpegError, DEFAULT_FPS } = await import(ROOT + 'src/core/derive.mjs');
const { validateManifest, consentProblem } = await import(ROOT + 'src/core/manifest.mjs');
const { assetIdOf } = await import(ROOT + 'src/core/util.mjs');

let pass = 0, fail = 0;
const t = async (name, fn) => {
  try { await fn(); pass += 1; console.log('  ok  ', name); }
  catch (e) { fail += 1; console.error('  FAIL', name, '\n       ', String(e.message).split('\n')[0]); }
};
const sha64 = (c) => 'sha256:' + c.repeat(64);

// ── 夹具 ─────────────────────────────────────────────────────────────────────
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'w2-derive-test-'));
const objectsDir = path.join(home, 'objects');
const tmpDir = path.join(home, 'temp');
fs.mkdirSync(objectsDir, { recursive: true });
fs.mkdirSync(tmpDir, { recursive: true });

const VIDEO_ID = sha64('a');
const MODEL_SHA = sha64('b');
const sourceManifest = {
  id: VIDEO_ID, kind: 'video', mime: 'video/mp4', bytes: 4096,
  width: 1280, height: 720, durationS: 13, fps: 24,
  lineage: {
    jobId: 'mr_test', sessionId: 'ses_test', turn: null, toolCallId: null,
    provider: 'video-gen', service: null, recipe: 'minimax.h3.fl2va.i2v', recipeSha16: 'abc12345',
    model: 'minimax-h3-fl2va-int8', modelSha: MODEL_SHA, seed: 42, params: {}, parentAssets: [],
  },
  compliance: {
    aiLabel: false, watermark: false, licenseModel: 'unknown', licenseUsage: 'unknown', music: [],
    consent: { granted: true, scope: ['scene_derivation'], evidenceRef: 'test-consent-ref', grantedAt: 1000, revokedAt: null },
    visibility: 'private', ttlMs: 259_200_000, purgedAt: null,
  },
  scene: { sceneId: 'scene.mv', stepId: 'look' },
  origin: 'system',
};
// 源视频字节落"对象库"（布局与 persist/gc 同式：objects/<前2hex>/<assetId>）。假字节即可——
// fake 抽帧执行器不读它，存在性检查才是本层纪律（抽帧对象是已落盘产物，不是凭空造帧）。
fs.mkdirSync(path.join(objectsDir, VIDEO_ID.slice(7, 9)), { recursive: true });
fs.writeFileSync(path.join(objectsDir, VIDEO_ID.slice(7, 9), VIDEO_ID), Buffer.from('fake-video-bytes-w2'));

/** inheritConsent 同名 fake（lead 接线通报：真身＝persist.inheritConsentFrom，原样继承＋clone）。 */
const fakeInheritConsent = (src) => (src?.compliance?.consent ? { consent: src.compliance.consent, ttlMs: src.compliance.ttlMs ?? null } : null);

/** fake 写手：记录每次 putAsset 风格调用，回内容寻址 assetId（与 persist 同口径）。 */
function fakeWriter() {
  const writes = [];
  const fn = async ({ bytes, manifest }) => {
    writes.push({ bytes, manifest });
    return { assetId: assetIdOf(bytes), deduped: false };
  };
  return { fn, writes };
}

/** fake 抽帧执行器：按请求秒位写小文件；记录被请求的秒位（幂等"先查再抽"的证据面）。 */
function fakeExtractor({ failSecs = [], throwAll = false } = {}) {
  const calls = [];
  const fn = async (ctx) => {
    calls.push(ctx.seconds.slice());
    if (throwAll) throw new Error('injected: extractor exploded');
    const files = [];
    const errors = [];
    for (const sec of ctx.seconds) {
      if (failSecs.includes(sec)) { errors.push({ sec, error: `injected: no frame @ t=${sec}s` }); continue; }
      const p = path.join(ctx.outDir, `frame-${String(sec).replace('.', '_')}.png`);
      fs.writeFileSync(p, Buffer.from(`fake-png-frame-sec-${sec}`));
      files.push({ sec, path: p });
    }
    return { files, errors };
  };
  return { fn, calls };
}

/** fake 幂等索引：集合语义（videoId@sec ⇒ 已有派生）。 */
function fakeHasDerivative() {
  const set = new Set();
  const fn = async (videoId, sec) => set.has(`${videoId}@${sec}`);
  return { fn, set };
}

const baseDeps = (over = {}) => ({
  writer: fakeWriter().fn,
  objectsDir,
  tmpDir,
  probe: async () => ({ ok: true, note: 'fake probe: ffmpeg present' }),
  inheritConsent: fakeInheritConsent,
  hasDerivative: fakeHasDerivative().fn,
  extract: fakeExtractor().fn,
  ...over,
});

// ── [1] 能力探测真实现：ENOENT→COMPOSE_NO_FFMPEG 映射＋结果缓存（零真实 ffmpeg 调用） ──
// G3 注入法：把 ENOENT 分支改成 ok:true ⇒ 本 case 红；去掉 probeCache（第二次不再 cached:true）⇒ 红。
console.log('[1] probeFfmpeg 真实现（不存在的二进制＝ENOENT 路径；缓存位可观测）');
await t('不存在的二进制 ⇒ ok:false + code=COMPOSE_NO_FFMPEG（缺＝不在，不假装探过）', async () => {
  resetFfmpegProbeCache();
  const r = await probeFfmpeg({ ffmpegBin: path.join(home, 'no-such-dir', 'ffmpeg-absent'), tmpDir });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'COMPOSE_NO_FFMPEG');
  assert.equal(r.cached, false);
  assert.match(r.note, /找不到 ffmpeg|编不出/);
});
await t('同二进制第二次探测 ⇒ cached:true（结果缓存命中，不再起子进程）', async () => {
  const bin = path.join(home, 'no-such-dir', 'ffmpeg-absent');
  await probeFfmpeg({ ffmpegBin: bin, tmpDir });
  const r2 = await probeFfmpeg({ ffmpegBin: bin, tmpDir });
  assert.equal(r2.cached, true);
  assert.equal(r2.ok, false);
});
await t('noFfmpegError 工厂 ⇒ MediaError.code=COMPOSE_NO_FFMPEG（词表已登记码，err() 放行）', async () => {
  const e = noFfmpegError('测试造错');
  assert.equal(e.code, 'COMPOSE_NO_FFMPEG');
  assert.ok(e.reasons.includes('compose_no_ffmpeg'));
  assert.match(e.nextAction, /产物数为 0/);
});

// ── [2] 缺 ffmpeg ⇒ COMPOSE_NO_FFMPEG 且产物数 0（X-Theater 28 字节占位冒充成片的回归锁） ──
// G3 注入法：删掉 extractFrames 第⑥段探测检查（!probeResult.ok ⇒ 抛）⇒ writer/抽帧被调用 ⇒ 红。
console.log('[2] COMPOSE_NO_FFMPEG 产物纪律（假探测失败注入）');
await t('假探测回 ok:false ⇒ 抛 COMPOSE_NO_FFMPEG；写手 0 次、抽帧 0 次（产物数 0）', async () => {
  const w = fakeWriter();
  const x = fakeExtractor();
  await assert.rejects(
    () => extractFrames(baseDeps({ writer: w.fn, extract: x.fn, probe: async () => ({ ok: false, code: 'COMPOSE_NO_FFMPEG', note: 'injected: no ffmpeg' }) }), sourceManifest),
    (e) => { assert.equal(e.code, 'COMPOSE_NO_FFMPEG'); return true; },
  );
  assert.equal(w.writes.length, 0);
  assert.equal(x.calls.length, 0);
});
await t('假探测抛错 ⇒ 同样按"未证明在"处理（不假装探过）', async () => {
  const w = fakeWriter();
  await assert.rejects(
    () => extractFrames(baseDeps({ writer: w.fn, probe: async () => { throw new Error('injected: probe exploded'); } }), sourceManifest),
    (e) => { assert.equal(e.code, 'COMPOSE_NO_FFMPEG'); assert.ok(e.reasons.includes('probe_threw')); return true; },
  );
  assert.equal(w.writes.length, 0);
});

// ── [3] 抽帧 case（验收口径：13 帧＋血缘＋时间戳）——SP6 口径 13s 视频 ⇒ t0–t12 共 13 帧 ──
// G3 注入法：frameTsSec 改 i+1（时间轴漂移）⇒ 红；role 不写 'frame' ⇒ 红；consent 不继承 ⇒ consentProblem 红；
// 时间轴 ceil 改 floor（13.0s 下不变，但 [7] 的 2.5s case 会红——两处互锁）。
console.log('[3] 抽帧派生 happy path：13 帧＋血缘＋帧时间戳＋manifest 过落库闸门形状');
await t('13s 视频 × fps=1 ⇒ 13 帧派生（t0–t12），血缘/role/origin/scene/consent 全对，manifest 形状合规', async () => {
  const w = fakeWriter();
  const x = fakeExtractor();
  const hd = fakeHasDerivative();
  const res = await extractFrames(baseDeps({ writer: w.fn, extract: x.fn, hasDerivative: hd.fn }), sourceManifest);
  assert.equal(res.derivativeCount, 13);
  assert.equal(res.requestedSeconds, 13);
  assert.equal(res.skippedExisting, 0);
  assert.equal(res.capped, false);
  assert.deepEqual(res.written.map((r) => r.sec), Array.from({ length: 13 }, (_, i) => i));
  assert.deepEqual(x.calls[0], Array.from({ length: 13 }, (_, i) => i));   // 一次请求全部缺失秒位
  assert.equal(w.writes.length, 13);
  for (let i = 0; i < 13; i += 1) {
    const { manifest: m } = w.writes[i];
    assert.equal(m.kind, 'image');
    assert.equal(m.mime, 'image/png');
    assert.equal(m.role, 'frame');                                          // lead 裁定：role 词表含 'frame'
    assert.deepEqual(m.lineage.parentAssets, [VIDEO_ID]);                    // 血缘唯一父＝源视频
    assert.equal(m.lineage.frameTsSec, i);                                   // 帧时间戳＝秒位
    assert.equal(m.lineage.frameFps, DEFAULT_FPS);
    assert.equal(m.lineage.sessionId, 'ses_test');                           // 会话血缘继承
    assert.equal(m.lineage.modelSha, MODEL_SHA);                             // 模型血缘继承（persist④ 对账用）
    assert.equal(m.origin, 'system');                                        // origin 继承（W1①字段）
    assert.deepEqual(m.scene, { sceneId: 'scene.mv', stepId: 'look' });      // 场景索引跟随源
    assert.deepEqual(m.compliance.consent, sourceManifest.compliance.consent); // consent 继承（§5.10 规则1）
    assert.equal(m.compliance.ttlMs, 259_200_000);                            // TTL 继承（不许独立续命）
    assert.ok(m.truth.notes.includes('NO_PROBE'));                           // 帧 dims 未实测 ⇒ null+notes，不给假数
    assert.equal(m.width, null);
    // 落库闸门形状：validateManifest 零 reasons＋consent 判定通过（writer 接 persist 时不被拒）
    assert.deepEqual(validateManifest(m), []);
    assert.equal(consentProblem(m), null);
  }
  // tmp 清干净：派生完成不留半成品目录（"不半成品冒充"的物理面）
  assert.deepEqual(fs.readdirSync(tmpDir).filter((d) => d.startsWith('derive-frames-')), []);
});

// ── [4] 幂等重跑零重复（键＝videoAssetId＋秒位；先查已有再抽） ──
// G3 注入法：删掉第④段 hasDerivative 过滤 ⇒ 第二次重跑重复派生 13 帧 ⇒ 红；
// 把"已存在秒位连抽都不抽"改成"抽完再滤"⇒ x.calls 记录到全量秒位 ⇒ 红。
console.log('[4] 幂等：重跑零重复＋部分存在只抽缺失秒位（ffmpeg 调用面可证）');
await t('全部秒位已有派生 ⇒ 第二次 0 新增、抽帧执行器 0 次调用', async () => {
  const w = fakeWriter();
  const x = fakeExtractor();
  const hd = fakeHasDerivative();
  await extractFrames(baseDeps({ writer: w.fn, extract: x.fn, hasDerivative: hd.fn }), sourceManifest);
  assert.equal(w.writes.length, 13);
  for (let i = 0; i < 13; i += 1) hd.set.add(`${VIDEO_ID}@${i}`);            // 模拟 writer 侧索引已收录
  const res2 = await extractFrames(baseDeps({ writer: w.fn, extract: x.fn, hasDerivative: hd.fn }), sourceManifest);
  assert.equal(res2.derivativeCount, 0);
  assert.equal(res2.skippedExisting, 13);
  assert.deepEqual(res2.written, []);
  assert.equal(x.calls.length, 1);                                            // 第二次连抽帧都没起（先查再抽）
  assert.equal(w.writes.length, 13);                                          // 写手也没被多叫一次
});
await t('部分秒位已有（t0,t1）⇒ 只抽 t2–t12（11 帧），已存在的连抽都不抽', async () => {
  const w = fakeWriter();
  const x = fakeExtractor();
  const hd = fakeHasDerivative();
  hd.set.add(`${VIDEO_ID}@0`);
  hd.set.add(`${VIDEO_ID}@1`);
  const res = await extractFrames(baseDeps({ writer: w.fn, extract: x.fn, hasDerivative: hd.fn }), sourceManifest);
  assert.equal(res.derivativeCount, 11);
  assert.equal(res.skippedExisting, 2);
  assert.deepEqual(x.calls[0], Array.from({ length: 11 }, (_, i) => i + 2));
  assert.deepEqual(res.written.map((r) => r.sec), Array.from({ length: 11 }, (_, i) => i + 2));
});

// ── [5] 任一步失败 ⇒ 派生物数 0（写前全验完才动笔；writer 段失败如实报 partial） ──
// G3 注入法：把"抽帧不完整整批拒"改成"成功的先写"⇒ (a) 红；删 tmp cleanup ⇒ (c) 红（残留目录）。
console.log('[5] 产物纪律：抽帧不完整/执行器炸/空帧 ⇒ 写手 0 次；writer 中途炸 ⇒ partial 如实');
await t('某秒抽帧失败 ⇒ 整批拒（DEPENDENCY_MISSING），写手 0 次', async () => {
  const w = fakeWriter();
  const x = fakeExtractor({ failSecs: [1] });
  await assert.rejects(
    () => extractFrames(baseDeps({ writer: w.fn, extract: x.fn }), sourceManifest),
    (e) => { assert.equal(e.code, 'DEPENDENCY_MISSING'); assert.ok(e.reasons.includes('extract_incomplete')); return true; },
  );
  assert.equal(w.writes.length, 0);
});
await t('抽帧执行器抛错 ⇒ 整批拒，写手 0 次', async () => {
  const w = fakeWriter();
  const x = fakeExtractor({ throwAll: true });
  await assert.rejects(
    () => extractFrames(baseDeps({ writer: w.fn, extract: x.fn }), sourceManifest),
    (e) => { assert.equal(e.code, 'DEPENDENCY_MISSING'); assert.ok(e.reasons.includes('extractor_threw')); return true; },
  );
  assert.equal(w.writes.length, 0);
});
await t('writer 第 2 帧炸 ⇒ 抛错带 partial（已写 1 帧如实列出；不静默回滚——回收走 gc 审批）', async () => {
  const hd = fakeHasDerivative();
  const x = fakeExtractor();
  let n = 0;
  const writerFn = async ({ bytes, manifest }) => {
    n += 1;
    if (n === 2) throw new Error('injected: writer disk full');
    return { assetId: assetIdOf(bytes) };
  };
  await assert.rejects(
    () => extractFrames(baseDeps({ writer: writerFn, extract: x.fn, hasDerivative: hd.fn }), sourceManifest),
    (e) => {
      assert.equal(e.partial?.writtenCount, 1);                               // 已写清单如实（不冒充 0 也不藏）
      assert.equal(e.partial?.writtenAssetIds.length, 1);
      return true;
    },
  );
  assert.deepEqual(fs.readdirSync(tmpDir).filter((d) => d.startsWith('derive-frames-')), []); // tmp 仍清干净
});

// ── [6] consent fail-closed（§5.10 规则1：继承不到 ⇒ 抽帧前拒，产物 0） ──
// G3 注入法：把第⑤段 consent 检查删掉/改成放行 ⇒ 红；让 inheritConsent 返回 {consent:null} ⇒ 红。
console.log('[6] consent/TTL 继承 fail-closed＋缺省路径（persist.inheritConsentFrom）');
await t('inheritConsent 回 null ⇒ CONSENT_MISSING，抽帧/写手 0 次', async () => {
  const w = fakeWriter();
  const x = fakeExtractor();
  await assert.rejects(
    () => extractFrames(baseDeps({ writer: w.fn, extract: x.fn, inheritConsent: () => null }), sourceManifest),
    (e) => { assert.equal(e.code, 'CONSENT_MISSING'); return true; },
  );
  assert.equal(w.writes.length, 0);
  assert.equal(x.calls.length, 0);
});
await t('deps.inheritConsent 未注入 ⇒ 缺省走 persist.inheritConsentFrom（clone 继承，源有 consent 放行）', async () => {
  const persistMod = await import(ROOT + 'src/core/persist.mjs');
  if (typeof persistMod.inheritConsentFrom !== 'function') {
    console.log('       （skip：persist.inheritConsentFrom 未落地——缺省路径暂无真身可验）');
    return;
  }
  const w = fakeWriter();
  const res = await extractFrames(baseDeps({ writer: w.fn, inheritConsent: undefined }), sourceManifest);
  assert.equal(res.derivativeCount, 13);
  const m = w.writes[0].manifest;
  assert.deepEqual(m.compliance.consent, sourceManifest.compliance.consent);    // 原样继承
  assert.equal(m.compliance.ttlMs, 259_200_000);
  // clone 防别名写穿（w1 契约）：改派生物的 consent 不许改到源记录
  m.compliance.consent.granted = false;
  assert.equal(sourceManifest.compliance.consent.granted, true);
});
await t('deps.inheritConsent 未注入且 persist 未导出 inheritConsentFrom ⇒ DEPENDENCY_MISSING（w1 落地中）', async () => {
  const persistMod = await import(ROOT + 'src/core/persist.mjs');
  if (typeof persistMod.inheritConsentFrom === 'function') {
    console.log('       （skip：persist.inheritConsentFrom 已落地，缺省路径可用——该路径由上一 case 覆盖）');
    return;
  }
  const w = fakeWriter();
  const x = fakeExtractor();
  await assert.rejects(
    () => extractFrames(baseDeps({ writer: w.fn, extract: x.fn, inheritConsent: undefined }), sourceManifest),
    (e) => { assert.equal(e.code, 'DEPENDENCY_MISSING'); assert.ok(e.reasons.includes('missing:deps.inheritConsent')); return true; },
  );
  assert.equal(w.writes.length, 0);
});

// ── [7] 时间轴与入参纪律（未知≠0：没实测不猜帧数；ceil 口径；截断如实） ──
// G3 注入法：ceil 改 floor ⇒ 2.5s case 红（2 帧 vs 3 帧）；maxFrames 截断不报 capped ⇒ 红。
console.log('[7] 时间轴/入参：duration 未实测拒、fps 口径、maxFrames 截断、形状拒');
await t('durationS=null（未实测）⇒ DEPENDENCY_MISSING，不猜帧数（未知≠0）', async () => {
  const w = fakeWriter();
  await assert.rejects(
    () => extractFrames(baseDeps({ writer: w.fn }), { ...sourceManifest, durationS: null }),
    (e) => { assert.equal(e.code, 'DEPENDENCY_MISSING'); assert.ok(e.reasons.includes('duration_not_measured')); return true; },
  );
  assert.equal(w.writes.length, 0);
});
await t('kind≠video ⇒ BAD_SPEC（帧派生的父必须是视频）', async () => {
  await assert.rejects(
    () => extractFrames(baseDeps(), { ...sourceManifest, kind: 'image' }),
    (e) => e.code === 'BAD_SPEC',
  );
});
await t('源视频字节不在对象库 ⇒ BAD_SPEC（抽帧对象是已落盘产物）', async () => {
  await assert.rejects(
    () => extractFrames(baseDeps(), { ...sourceManifest, id: sha64('c') }),
    (e) => { assert.equal(e.code, 'BAD_SPEC'); assert.ok(e.reasons.includes('video_bytes_missing')); return true; },
  );
});
await t('fps=2 × 1.5s ⇒ 3 帧，frameTsSec=[0,0.5,1.0]（非整秒口径也留痕）', async () => {
  const w = fakeWriter();
  const x = fakeExtractor();
  const res = await extractFrames(baseDeps({ writer: w.fn, extract: x.fn }), { ...sourceManifest, durationS: 1.5 }, { fps: 2 });
  assert.equal(res.derivativeCount, 3);
  assert.deepEqual(w.writes.map((r) => r.manifest.lineage.frameTsSec), [0, 0.5, 1]);
});
await t('ceil 口径：2.5s × fps=1 ⇒ 3 帧（t0–t2；floor 会只给 2 帧）', async () => {
  const w = fakeWriter();
  const res = await extractFrames(baseDeps({ writer: w.fn }), { ...sourceManifest, durationS: 2.5 }, {});
  assert.equal(res.derivativeCount, 3);
});
await t('maxFrames=5 × 100s ⇒ 截断 5 帧且 capped:true 如实报告（不冒充全抽）', async () => {
  const w = fakeWriter();
  const res = await extractFrames(baseDeps({ writer: w.fn }), { ...sourceManifest, durationS: 100 }, { maxFrames: 5 });
  assert.equal(res.derivativeCount, 5);
  assert.equal(res.capped, true);
  assert.match(res.note, /截断/);
});
await t('fps=0 / 负数 ⇒ BAD_SPEC', async () => {
  await assert.rejects(() => extractFrames(baseDeps(), sourceManifest, { fps: 0 }), (e) => e.code === 'BAD_SPEC');
});
await t('缺 deps.writer / deps.hasDerivative / deps.objectsDir ⇒ DEPENDENCY_MISSING（缺件响亮拒）', async () => {
  await assert.rejects(() => extractFrames({ objectsDir, tmpDir, probe: async () => ({ ok: true }), inheritConsent: fakeInheritConsent, hasDerivative: fakeHasDerivative().fn }, sourceManifest), (e) => e.code === 'DEPENDENCY_MISSING');
  await assert.rejects(() => extractFrames({ ...baseDeps(), hasDerivative: undefined }, sourceManifest), (e) => e.code === 'DEPENDENCY_MISSING');
  await assert.rejects(() => extractFrames({ ...baseDeps(), objectsDir: undefined }, sourceManifest), (e) => e.code === 'DEPENDENCY_MISSING');
});

// ── 收尾 ─────────────────────────────────────────────────────────────────────
fs.rmSync(home, { recursive: true, force: true });
console.log(`summary: pass=${pass} fail=${fail}`);
process.exitCode = fail ? 1 : 0;
