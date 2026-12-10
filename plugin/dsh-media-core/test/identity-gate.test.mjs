// W2 身份校验底座判据（identity-gate.mjs ＋ thresholds.mjs）——独立可跑：
//   node dsh-media-core/test/identity-gate.test.mjs
// ────────────────────────────────────────────────────────────────────────────
// 纪律（计划 §0 / 失败分析 §2 G3）：**每个 case 附注入法**（"怎么让它红"写在 case 上方注释）。
// 全程 fake（假 store 表/假 appendStat）——不触真账本、不出网、不调 VLM（L2-v1 的请求载荷是
// 纯函数产物，回灌通道由 lead 接；本文件只验载荷形状、判读纪律与账目字段）。
// pattern 判读一律用 **SP6 真分数序列**（~/MusicBox/spikes/SP6_mv_face_preservation.md）——
// 不抄阈值抄分布：阈值注册表面（media_config 缝）留给 lead，本文件只验数据与判读函数。
import assert from 'node:assert/strict';

const ROOT = new URL('../', import.meta.url).pathname;
const { buildIdentityEvalRequest, recordIdentityScore, gateVerdict, L2_REQUEST_VERSION, L2_COST_NOTE } = await import(ROOT + 'src/core/identity-gate.mjs');
const { SP6_BASELINE, PATTERN_RULES, meanScore, patternVerdict, baselineCompare, driftDetect, driftAlertEvent } = await import(ROOT + 'src/core/thresholds.mjs');
const { STAT_KINDS } = await import(ROOT + 'src/ledgers/vocab.mjs');

let pass = 0, fail = 0;
const t = async (name, fn) => {
  try { await fn(); pass += 1; console.log('  ok  ', name); }
  catch (e) { fail += 1; console.error('  FAIL', name, '\n       ', String(e.message).split('\n')[0]); }
};
const sha64 = (c) => 'sha256:' + c.repeat(64);
const CLOCK = 1_700_000_000_000;
const VIDEO_ID = sha64('a');
const FRAME_ID = sha64('d');

// ── 夹具：假 manifest 表（语义对齐 store_fake：get 缺 ⇒ null；update 要求 key 已存在） ──
function fakeStore(initial = {}) {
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
}
function fakeStats() {
  const events = [];
  return { events, fn: async (body) => { events.push(body); return body; } };
}
const frameRow = (scores = [], meta = null) => ({
  id: FRAME_ID, kind: 'image', mime: 'image/png', role: 'frame',
  lineage: { sessionId: 'ses_test', parentAssets: [VIDEO_ID], frameTsSec: 0 },
  compliance: { consent: null, ttlMs: null },
  identityScores: scores.map((s, i) => ({ score: s, yaw: null, at: CLOCK + i, meta })),
});
const sp6 = (id) => SP6_BASELINE.scenes.find((s) => s.id === id).scores.slice();

// 事件体纪律复核（与 stats_ledger 的 append 机检同口径）：kind ∈ 15 项闭集；'' 占位一律拒。
function assertEventSound(e, rule) {
  assert.ok(STAT_KINDS.includes(e.kind), `kind 越出 STAT_KINDS 闭集：${e.kind}（不造词）`);
  assert.equal(e.rule, rule);
  const walk = (o, p) => {
    if (typeof o === 'string') assert.notEqual(o, '', `事件体 ${p} 是 '' 占位（未知请用 null）`);
    if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) walk(v, `${p}.${k}`);
  };
  walk(e, 'event');
}

// ── [1] buildIdentityEvalRequest：可回灌 VLM 的载荷＋判读纪律进 prompt ──
// G3 注入法：prompt 里删掉"看 pattern/换脸/同义反复"任一条纪律 ⇒ 红；frames 空列表放行 ⇒ 红。
console.log('[1] buildIdentityEvalRequest：载荷形状＋量表＋中文判读纪律');
await t('合法入参 ⇒ v/task/frames/anchor/dimensions/prompt/outputSchema/costNote 齐', async () => {
  const p = buildIdentityEvalRequest({ frames: [FRAME_ID, sha64('e')], anchorAssetId: VIDEO_ID, shotLabel: 'MV·定妆·镜3' });
  assert.equal(p.v, L2_REQUEST_VERSION);
  assert.equal(p.task, 'identity_eval');
  assert.deepEqual(p.frames, [FRAME_ID, sha64('e')]);
  assert.equal(p.anchorAssetId, VIDEO_ID);
  assert.equal(p.shotLabel, 'MV·定妆·镜3');
  assert.deepEqual(p.dimensions, ['subject_consistency', 'composition', 'artifacts']);   // 量表三维（eval 技能雏形）
  for (const kw of ['主体一致性', '构图', '伪影']) assert.ok(p.prompt.includes(kw), `prompt 缺量表维度：${kw}`);
  for (const kw of ['看 pattern 不看单点', '换脸', '同义反复', '侧脸']) assert.ok(p.prompt.includes(kw), `prompt 缺判读纪律：${kw}`);
  assert.equal(p.discipline.length, 5);
  assert.ok(p.costNote.includes('不免费'), 'costNote 必须说清 VLM 调用不免费');
  assert.ok(p.outputSchema.frames && p.outputSchema.overall);
});
await t('shotLabel 缺省 ⇒ null（不造空串）；frames 空 / anchor 缺 ⇒ BAD_SPEC', async () => {
  const p = buildIdentityEvalRequest({ frames: [FRAME_ID], anchorAssetId: VIDEO_ID });
  assert.equal(p.shotLabel, null);
  // 同步抛错的纯函数要包 async 箭头：assert.rejects 对同步 throw 是原样传播，不转 rejection
  await assert.rejects(async () => buildIdentityEvalRequest({ frames: [], anchorAssetId: VIDEO_ID }), (e) => e.code === 'BAD_SPEC');
  await assert.rejects(async () => buildIdentityEvalRequest({ frames: [FRAME_ID] }), (e) => e.code === 'BAD_SPEC');
  await assert.rejects(async () => buildIdentityEvalRequest({ frames: [''], anchorAssetId: VIDEO_ID }), (e) => e.code === 'BAD_SPEC');
});

// ── [2] recordIdentityScore：additive 累计＋stats 事件（成本注记/scene 归因） ──
// G3 注入法：identityScores 改成覆盖（=[entry]）⇒ 第二次记录后长度 1 ≠ 2 ⇒ 红；
// 事件不带成本注记/scene ⇒ 红；appendStat 未注入时静默跳过 ⇒ 红（必须 DEPENDENCY_MISSING）。
console.log('[2] recordIdentityScore：分数累计（additive）＋ l2_eval 事件＋成本注记');
await t('两次记录 ⇒ identityScores 长度 2（同图重评方差可算），首条不被覆盖', async () => {
  const { store, rows } = fakeStore({ [FRAME_ID]: frameRow([]) });
  const stats = fakeStats();
  const deps = { store, appendStat: stats.fn, clock: () => CLOCK };
  const r1 = await recordIdentityScore(deps, FRAME_ID, { score: 0.5, yaw: 0.3, meta: { sceneId: 'scene.mv', shotLabel: '镜3' } });
  const r2 = await recordIdentityScore(deps, FRAME_ID, { score: 0.42, meta: { sceneId: 'scene.mv' } });
  assert.equal(r1.identityScores, 1);
  assert.equal(r2.identityScores, 2);                                          // additive：只追加
  const m = rows.get(FRAME_ID);
  assert.equal(m.identityScores.length, 2);
  assert.deepEqual(m.identityScores[0], { score: 0.5, yaw: 0.3, at: CLOCK, meta: { sceneId: 'scene.mv', shotLabel: '镜3' } });
  assert.equal(m.identityScores[1].score, 0.42);
  assert.equal(m.identityScores[1].yaw, null);                                 // 未给 yaw ⇒ null，不拿 0 冒充
});
await t('l2_eval 事件：kind ∈ STAT_KINDS 闭集＋rule＋scene 归因＋成本注记＋sessionId', async () => {
  const { store } = fakeStore({ [FRAME_ID]: frameRow([]) });
  const stats = fakeStats();
  await recordIdentityScore({ store, appendStat: stats.fn, clock: () => CLOCK }, FRAME_ID, { score: 0.5, meta: { sceneId: 'scene.mv' } });
  const e = stats.events[0];
  assertEventSound(e, 'l2_eval');
  assert.equal(e.assetId, FRAME_ID);
  assert.equal(e.scene, 'scene.mv');                                            // scene 维度归因（主规格 §6.1 scene? 位）
  assert.equal(e.sessionId, 'ses_test');
  assert.equal(e.score, 0.5);
  assert.equal(e.outcome, 'scored');
  assert.equal(e.actor, 'core');
  assert.ok(e.note.includes('不免费') && e.note.includes('配额'), '成本注记必须在事件里（VLM 耗会话配额）');
  assert.equal(e.note, L2_COST_NOTE);
});
await t('入参纪律：score NaN/非数 ⇒ BAD_SPEC（未知≠0）；资产不存在 ⇒ BAD_SPEC', async () => {
  const { store } = fakeStore({ [FRAME_ID]: frameRow([]) });
  const deps = { store, appendStat: fakeStats().fn, clock: () => CLOCK };
  await assert.rejects(() => recordIdentityScore(deps, FRAME_ID, { score: NaN }), (e) => e.code === 'BAD_SPEC');
  await assert.rejects(() => recordIdentityScore(deps, FRAME_ID, { score: '0.5' }), (e) => e.code === 'BAD_SPEC');
  await assert.rejects(() => recordIdentityScore(deps, sha64('f'), { score: 0.5 }), (e) => { assert.equal(e.code, 'BAD_SPEC'); assert.ok(e.reasons.includes('asset_missing')); return true; });
});
await t('缺件响亮拒：appendStat / store 未注入 ⇒ DEPENDENCY_MISSING（账没接上不许静默记分）', async () => {
  const { store } = fakeStore({ [FRAME_ID]: frameRow([]) });
  await assert.rejects(() => recordIdentityScore({ store, clock: () => CLOCK }, FRAME_ID, { score: 0.5 }), (e) => e.code === 'DEPENDENCY_MISSING');
  await assert.rejects(() => recordIdentityScore({ appendStat: fakeStats().fn }, FRAME_ID, { score: 0.5 }), (e) => e.code === 'DEPENDENCY_MISSING');
});

// ── [3] gateVerdict：默认不判过线（阈值未注入）；pattern＋分布对照说人话 ──
// G3 注入法：阈值未注入时硬编码 passed=true ⇒ 红；pattern 判读绕过 SP6 数据自己拍 ⇒ 红。
console.log('[3] gateVerdict：SP6 真序列判读＋阈值注入缝＋人话原因');
await t('SP6 beach 序列（无阈值）⇒ pattern=same_person、passed=null、分布对照 inside', async () => {
  const scores = sp6('beach_sunset');
  const { store } = fakeStore({ [FRAME_ID]: frameRow(scores) });
  const v = await gateVerdict({ store }, FRAME_ID);
  assert.equal(v.pattern.verdict, 'same_person');
  assert.ok(Math.abs(v.mean - 0.383) < 0.005, `beach 均值应≈0.38（SP6 文档口径），实得 ${v.mean}`);
  assert.equal(v.threshold, null);
  assert.equal(v.passed, null);                                                 // 阈值未注入 ⇒ 不判过/不过
  assert.equal(v.baseline.position, 'inside');                                  // 0.38 落在 0.29–0.38 基线区间
  assert.match(v.reason, /阈值未注入/);
  assert.match(v.reason, /同一人/);
});
await t('thresholdOverride 注入才给 passed：0.3 ⇒ 过；0.5 ⇒ 不过（原因带阈值与均值）', async () => {
  const { store } = fakeStore({ [FRAME_ID]: frameRow(sp6('beach_sunset')) });
  const vPass = await gateVerdict({ store }, FRAME_ID, 0.3);
  assert.equal(vPass.passed, true);
  assert.equal(vPass.threshold, 0.3);
  assert.match(vPass.reason, /过线/);
  const vFail = await gateVerdict({ store }, FRAME_ID, 0.5);
  assert.equal(vFail.passed, false);
  assert.match(vFail.reason, /未过线/);
});
await t('跨生成 ≈0 序列 ⇒ suspect_swap；即使阈值低到过线，原因仍点明换脸信号', async () => {
  const { store } = fakeStore({ [FRAME_ID]: frameRow([0.02, 0.01, -0.01, 0.0]) });
  const v = await gateVerdict({ store }, FRAME_ID, 0);
  assert.equal(v.pattern.verdict, 'suspect_swap');
  assert.equal(v.passed, true);                                                 // 均值 0.005 ≥ 0：阈值是阈值，信号是信号
  assert.match(v.reason, /换脸/);
  assert.match(v.reason, /身份丢失|换路线/);
});
await t('无分/分数不足 ⇒ 不判过（passed=null）＋人话原因（无分可判 / 不足 3 帧）', async () => {
  const { store } = fakeStore({ [FRAME_ID]: frameRow([]), [sha64('e')]: frameRow([0.5, 0.45]) });
  const v0 = await gateVerdict({ store }, FRAME_ID);
  assert.equal(v0.passed, null);
  assert.match(v0.reason, /无分可判|还没有任何身份分/);
  const v2 = await gateVerdict({ store }, sha64('e'));
  assert.equal(v2.pattern.verdict, 'insufficient');
  assert.equal(v2.passed, null);
  assert.match(v2.reason, /不足 3 帧|≥3/);
});
await t('review 档（既非≈0 也未达 0.4 带）⇒ 机器不判，人看帧', async () => {
  const { store } = fakeStore({ [FRAME_ID]: frameRow([0.2, 0.25, 0.3]) });
  const v = await gateVerdict({ store }, FRAME_ID);
  assert.equal(v.pattern.verdict, 'review');
  assert.match(v.reason, /机器不判|人工/);
});
await t('资产不存在 ⇒ BAD_SPEC；thresholdOverride=NaN ⇒ BAD_SPEC', async () => {
  const { store } = fakeStore({});
  await assert.rejects(() => gateVerdict({ store }, FRAME_ID), (e) => e.code === 'BAD_SPEC');
  await assert.rejects(() => gateVerdict({ store: fakeStore({ [FRAME_ID]: frameRow([0.5, 0.4, 0.6]) }).store }, FRAME_ID, NaN), (e) => e.code === 'BAD_SPEC');
});

// ── [4] thresholds：SP6 基线数据完整性＋meanScore/patternVerdict/baselineCompare ──
// G3 注入法：改 SP6 序列里任一数字（如 0.64→0.74）⇒ 数据完整性 case 红；
// meanScore 空集回 0（而不是 null）⇒ 红；swapCeiling 调到 0.5 ⇒ 三场景判读红。
console.log('[4] thresholds：SP6 数据＝证据本体；判读函数用真分布');
await t('SP6 四段真序列全部判 same_person（起伏＝角度，不是换脸）', async () => {
  for (const scene of SP6_BASELINE.scenes) {
    const v = patternVerdict(scene.scores);
    assert.equal(v.verdict, 'same_person', `${scene.id} 应判 same_person，实得 ${v.verdict}（${v.note}）`);
  }
});
await t('SP6 数据完整性：三场景均值≈文档口径 0.38/0.29/0.36；最低 −0.06；带顶 0.64', async () => {
  const meanOf = (id) => meanScore(sp6(id));
  assert.ok(Math.abs(meanOf('beach_sunset') - 0.38) < 0.005);
  assert.ok(Math.abs(meanOf('night_neon_street') - 0.29) < 0.005);
  assert.ok(Math.abs(meanOf('day_forest_garden') - 0.36) < 0.005);
  assert.equal(SP6_BASELINE.minObserved, Math.min(...sp6('night_neon_street')));   // −0.06
  assert.equal(SP6_BASELINE.minObserved, -0.06);
  assert.equal(SP6_BASELINE.maxObservedSamePerson, 0.64);
  assert.deepEqual([...SP6_BASELINE.meanRange], [0.29, 0.38]);
  assert.deepEqual([...PATTERN_RULES.samePersonBand], [0.4, 0.64]);
  assert.equal(PATTERN_RULES.minFrames, 3);
  assert.equal(PATTERN_RULES.swapCeiling, 0.15);
});
await t('跨生成 ≈0 ⇒ suspect_swap；[0.2,0.25,0.3] ⇒ review；2 帧 ⇒ insufficient', async () => {
  assert.equal(patternVerdict([0.02, 0.01, -0.01, 0.0]).verdict, 'suspect_swap');
  assert.equal(patternVerdict([0.2, 0.25, 0.3]).verdict, 'review');
  assert.equal(patternVerdict([0.5, 0.4]).verdict, 'insufficient');
  assert.equal(patternVerdict([]).verdict, 'insufficient');
});
await t('meanScore：空集/全非数 ⇒ null（未知≠0）；null 项过滤；[0] ⇒ 0（真零分是数据）', async () => {
  assert.equal(meanScore([]), null);
  assert.equal(meanScore(['a', null, undefined]), null);
  assert.equal(meanScore([0.5, null, 0.7]), 0.6);
  assert.equal(meanScore([0]), 0);
});
await t('baselineCompare：区间内/低于/高于/无均值 四态（高于时点明首帧同义反复）', async () => {
  assert.equal(baselineCompare(0.33).position, 'inside');
  assert.equal(baselineCompare(0.1).position, 'below');
  const above = baselineCompare(0.9);
  assert.equal(above.position, 'above');
  assert.match(above.note, /同义反复/);
  assert.equal(baselineCompare(null).position, 'unknown');
});

// ── [5] driftDetect：连续 2 轮均值下降 ⇒ true；告警载荷 rule='scene_drift' ──
// G3 注入法：严格 < 改 <=（平局也算降）⇒ [0.4,0.4,0.4] 红；best>=2 改 best>=1 ⇒ [0.5,0.4] 红。
console.log('[5] driftDetect/driftAlertEvent：构造下降序列＋不漂移不造警报');
await t('下降序列判漂移：[0.5,0.4,0.3] ⇒ drift；连降 3 轮 ⇒ declineRun=3', async () => {
  const d1 = driftDetect([0.5, 0.4, 0.3]);
  assert.equal(d1.drift, true);
  assert.equal(d1.declineRun, 2);
  const d2 = driftDetect([0.5, 0.45, 0.4, 0.35]);
  assert.equal(d2.drift, true);
  assert.equal(d2.declineRun, 3);
});
await t('不漂移的各态：2 点/单次下降/上升/平局 ⇒ drift=false（数据不够≠没有，也不猜）', async () => {
  assert.equal(driftDetect([0.5, 0.4]).drift, false);          // 只有 2 个点，凑不齐"连续 2 轮"
  assert.equal(driftDetect([0.5, 0.4, 0.45]).drift, false);   // 单次下降后回升
  assert.equal(driftDetect([0.3, 0.4, 0.5]).drift, false);    // 上升
  assert.equal(driftDetect([0.4, 0.4, 0.4]).drift, false);    // 平局不是下降（严格 <）
});
await t('rounds 形态归一：{scores:[…]} 现场算均值；解析不了 ⇒ 截断留痕（不跳过接着数）', async () => {
  // 用二进制精确的分数（1/8 的倍数）：0.4+0.2 这类十进制小数会带浮点尾差，deepEqual 会被噪声打红
  const d = driftDetect([{ scores: [0.75, 0.5] }, { scores: [0.5, 0.5] }, { scores: [0.375, 0.375] }]);
  assert.deepEqual(d.means, [0.625, 0.5, 0.375]);
  assert.equal(d.drift, true);
  const dTrunc = driftDetect([0.5, 'x', 0.3, 0.2]);
  assert.equal(dTrunc.truncated, true);
  assert.equal(dTrunc.drift, false);                           // 截断后只剩 1 个点，不判
});
await t('driftAlertEvent：漂移 ⇒ stats 载荷（rule=scene_drift＋scene 归因）；不漂移 ⇒ null', async () => {
  const p = driftAlertEvent({ sceneId: 'scene.mv', rounds: [0.5, 0.4, 0.3], sessionId: 'ses_test' });
  assertEventSound(p, 'scene_drift');
  assert.equal(p.scene, 'scene.mv');
  assert.equal(p.sessionId, 'ses_test');
  assert.equal(p.outcome, 'drift_detected');
  assert.deepEqual(p.means, [0.5, 0.4, 0.3]);
  assert.match(p.note, /换路线|LoRA|R2V/);
  assert.equal(driftAlertEvent({ sceneId: 'scene.mv', rounds: [0.3, 0.4, 0.5] }), null);   // 不漂移不造警报
  // driftAlertEvent 是同步函数：同步 throw 会被 assert.rejects 原样漏出，包 async 箭头转成 rejection
  await assert.rejects(async () => driftAlertEvent({ rounds: [0.5, 0.4, 0.3] }), (e) => e.code === 'BAD_SPEC');
});

// ── [6] 账目总纪律：本模块产出的所有事件 kind 都在 15 项闭集内、无 '' 占位 ──
// G3 注入法：任一事件改出自造 kind（如 'eval'）⇒ assertEventSound 红。
console.log('[6] stats 事件纪律复核（STAT_KINDS 闭集＋无空串占位）');
await t('l2_eval 与 scene_drift 两类载荷都过 stats_ledger 同口径机检', async () => {
  const { store } = fakeStore({ [FRAME_ID]: frameRow([]) });
  const stats = fakeStats();
  await recordIdentityScore({ store, appendStat: stats.fn, clock: () => CLOCK }, FRAME_ID, { score: 0.5, meta: { sceneId: 'scene.mv' } });
  for (const e of stats.events) assertEventSound(e, 'l2_eval');
  const driftPayload = driftAlertEvent({ sceneId: 'scene.mv', rounds: [0.5, 0.4, 0.3] });
  assertEventSound(driftPayload, 'scene_drift');
  assert.ok(STAT_KINDS.includes(driftPayload.kind));
});

console.log(`summary: pass=${pass} fail=${fail}`);
process.exitCode = fail ? 1 : 0;
