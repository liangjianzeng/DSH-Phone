// 身份校验门禁 L2-v1（计划 W2④⑧ · 设计 §5.3 三层防线的校验层 / §5.10 成本账）。
// ────────────────────────────────────────────────────────────────────────────
// L2-v1 不依赖新 worker：抽帧图走既有图像 attachment 回灌通道（主规格 §3.6：视频进评审回环的
// 唯一通道就是抽帧成图），VLM 按量表打分（主体一致性/构图/伪影，eval 技能已有雏形）。
// 演进位：facegate（ArcFace/buffalo_l）下沉为 worker 后，VLM 分只做初筛、facegate 分做门禁
// （双轨并行一段再收编，设计 §5.3）——本模块的分数记录（identityScores[] additive）对两者通用。
//
// 三条纪律：
//   · **阈值不硬编码"过线"**（MusicBox M3-③ 教训）：gateVerdict 默认只给 pattern 判读＋SP6
//     分布对照（thresholds.mjs 的数据）；过线阈值由调用方/注册表注入（thresholdOverride 参数；
//     media_config 注册表那条缝留给 lead 接——本模块零依赖不碰 domains，不自己读配置）。
//   · **成本账**（设计 §5.10 / 计划 W2⑧）：L2 自评是 VLM 调用，**消耗会话配额、不免费**；
//     免费的只有系统补拍的生成（MusicBox 计费诚信同构）。每次 recordIdentityScore 都落
//     stats 事件（rule='l2_eval'）带成本注记，scene 维度归因（meta.sceneId）。
//   · **未知≠0、不伪造**：无分数 ⇒ verdict 不判过（passed:null，"阈值未注入/无分可判"说人话）；
//     判读用 SP6 真分布（看 pattern 不看单点、侧脸低分正常、稳定≈0＝换脸、首帧高分是同义反复）。
//
// stats 事件口径：kind='settle'（StatEvent.kind 是 15 项硬枚举，stats_ledger 机检，没有"评估"kind；
// 与 CACHE_REPLAY 同手法——新区分进 rule 不造新词，rule='l2_eval'）。要 dedicated kind 属词表变更，
// 走 lead 批准，本模块不自造。失败码无新增：资产不存在 ⇒ BAD_SPEC；依赖缺件 ⇒ DEPENDENCY_MISSING
// （均为既有词表词）。
'use strict';
import { err } from './errors.mjs';
import { meanScore, patternVerdict, baselineCompare, PATTERN_RULES } from './thresholds.mjs';

/** L2-v1 请求载荷版本（回灌通道/评审卡对版本敏感时用）。 */
export const L2_REQUEST_VERSION = 'l2-v1';

/** 成本注记（每次 l2_eval 事件都带；措辞即纪律，别改成"免费评估"之类骗人的话）。 */
export const L2_COST_NOTE = 'L2 自评是 VLM 调用：消耗会话配额、不免费；免费的只有系统补拍的生成（计费诚信，MusicBox M3 同构）';

/** VLM 判读纪律（结构化一份进载荷、人话一份进 prompt——两处同源，不各写各的）。 */
const DISCIPLINE = Object.freeze([
  '看 pattern 不看单点：侧脸/背对帧天然低分（脸被遮挡），这是角度问题不是换脸',
  '打分起伏（0.4–0.64 区间有升有降）＝同一人在转头，不是换脸（SP6 三场景实证）',
  '只有"全帧稳定 ≈0"才是换脸信号（跨生成身份丢失，SP6 §2 实证：4 变体全 ≈0）',
  '首帧高分（≈1）是同义反复——首帧就是输入原图本身，任何实现都恒真，不作判据',
  '不用单帧低分下"换脸"结论，也不用单帧高分下"保脸"结论；每镜 ≥3 帧取均值再读',
]);

/** 量表维度（eval 技能雏形：主体一致性/构图/伪影）。 */
const DIMENSIONS = Object.freeze(['subject_consistency', 'composition', 'artifacts']);

/**
 * 构造可回灌 VLM 的评估请求载荷（纯函数；发不发、怎么发由调用方定——本模块不出网）。
 * frames＝抽帧图像 assetId 列表（经 saveImages image attachment 回灌，主规格 §3.6 唯一通道）；
 * anchorAssetId＝身份锚点（定妆固化帧/角色卡首帧原图）——比较基准；shotLabel＝镜头标签（可空）。
 * @param {{frames:string[], anchorAssetId:string, shotLabel?:string|null}} p
 * @returns {{v:string, task:string, frames:string[], anchorAssetId:string, shotLabel:string|null,
 *   dimensions:string[], discipline:string[], prompt:string, outputSchema:object, costNote:string}}
 */
export function buildIdentityEvalRequest({ frames, anchorAssetId, shotLabel = null } = {}) {
  if (!Array.isArray(frames) || !frames.length || frames.some((f) => typeof f !== 'string' || !f.trim())) {
    throw err('BAD_SPEC', 'buildIdentityEvalRequest 需要非空 frames[]（抽帧图像 assetId；空列表评什么？不造空评估）', { reasons: ['missing:frames'] });
  }
  if (typeof anchorAssetId !== 'string' || !anchorAssetId.trim()) {
    throw err('BAD_SPEC', 'buildIdentityEvalRequest 需要 anchorAssetId（身份锚点＝比较基准；没有锚点的"一致性"是无的放矢）', { reasons: ['missing:anchorAssetId'] });
  }
  if (shotLabel != null && typeof shotLabel !== 'string') {
    throw err('BAD_SPEC', `shotLabel 只收字符串或 null（收到 ${JSON.stringify(shotLabel)}）`, { reasons: ['bad_shot_label'] });
  }
  const label = shotLabel == null ? null : shotLabel.trim() || null;
  const prompt = [
    '你是镜头身份一致性评估员。下面若干张抽帧图来自同一条生成视频' + (label ? `（镜头：${label}）` : '') + '；锚点图是身份基准（角色卡/首帧原图）。',
    '请逐帧对照锚点图，按三个维度打分（0–1，越高越好）：',
    '1) 主体一致性：人物的五官、发型、服装、体型比例是否与锚点一致；',
    '2) 构图：主体是否完整清晰、机位与景别是否合理；',
    '3) 伪影：有无肢体扭曲、面部糊化、多余手指等生成瑕疵。',
    '判读纪律（必须遵守）：',
    ...DISCIPLINE.map((d, i) => `· ${d}（${i + 1}/${DISCIPLINE.length}）`),
    '输出 JSON（每帧一条＋总体一条）：',
    '{"frames":[{"sec":number|null,"score":number,"yaw":number|null,"notes":"人话一句"}],"overall":{"pattern":"same_person|suspect_swap|uncertain","reason":"人话"}}',
    'yaw：0=正对镜头，1=纯侧面，判不出给 null（不猜）。',
  ].join('\n');
  return {
    v: L2_REQUEST_VERSION,
    task: 'identity_eval',
    frames: frames.map((f) => f.trim()),
    anchorAssetId: anchorAssetId.trim(),
    shotLabel: label,
    dimensions: [...DIMENSIONS],
    discipline: [...DISCIPLINE],
    prompt,
    outputSchema: {
      frames: { sec: 'number|null', score: 'number(0–1)', yaw: 'number|null', notes: 'string' },
      overall: { pattern: 'same_person|suspect_swap|uncertain', reason: 'string' },
    },
    costNote: L2_COST_NOTE,
  };
}

/** deps 形状检查（缺件响亮拒——静默兜底就是"另一种静默降级"）。kind：'function' | 'store'。 */
function requireDeps(deps, need) {
  for (const [k, kind, desc] of need) {
    const v = deps ? deps[k] : undefined;
    const good = kind === 'function' ? typeof v === 'function'
      : kind === 'store' ? !!v && typeof v.manifestsTable === 'function'
      : false;
    if (!good) {
      throw err('DEPENDENCY_MISSING', `identity-gate 缺依赖 ${k}（${desc || '未注入'}）`, { reasons: [`missing:deps.${k}`], nextAction: '由 lead 在 kernel 接线处注入（W2 汇报的接线缝清单：store.manifestsTable / appendStat）' });
    }
  }
}

/**
 * 记一次身份分（additive：同一资产可多次评——同图重评的方差就是靠追加序列算的，计划 W2 验收）。
 * 两处落账：① manifest.identityScores[] 追加（不覆盖历史——审计要看失败史/方差，take 池同构纪律）；
 * ② stats 事件（kind='settle', rule='l2_eval'，带成本注记＋scene 归因）。
 * 账没接上 ⇒ 响亮拒（"分数记了、账本干净"正是我们最恨的那种绿）。
 * @param {{store:object, appendStat:function, clock?:function, log?:function}} deps
 * @param {string} assetId 被评资产（抽帧派生物）
 * @param {{score:number, yaw?:number|null, meta?:object|null}} p meta 可带 {sceneId, shotLabel, evalModel, round}
 * @returns {Promise<{assetId:string, score:number, identityScores:number, event:object}>}
 */
export async function recordIdentityScore(deps, assetId, { score, yaw = null, meta = null } = {}) {
  requireDeps(deps, [
    ['store', 'store', 'store（含 manifestsTable()：资产 manifest 读写面）'],
    ['appendStat', 'function', 'appendStat（stats 落账口；null 不是垃圾桶，分数事实必须有去处）'],
  ]);
  if (!Number.isFinite(score)) throw err('BAD_SPEC', `recordIdentityScore 需要有限数 score（收到 ${JSON.stringify(score)}）：未知≠0，不拿 0/NaN 冒充分数`, { reasons: ['bad_score'] });
  if (yaw != null && !Number.isFinite(yaw)) throw err('BAD_SPEC', `yaw 只收有限数或 null（收到 ${JSON.stringify(yaw)}）`, { reasons: ['bad_yaw'] });
  const id = typeof assetId === 'string' && assetId.trim() ? assetId.trim() : (() => { throw err('BAD_SPEC', 'recordIdentityScore 需要 assetId', { reasons: ['missing:assetId'] }); })();
  const clock = typeof deps.clock === 'function' ? deps.clock : () => Date.now();
  const manifestsT = deps.store.manifestsTable();
  const m = await manifestsT.get(id);
  if (!m) throw err('BAD_SPEC', `资产 ${id} 不在 manifest 表：分数没有可累计的载体（先落库再评）`, { reasons: ['asset_missing', `assetId=${id}`] });

  const entry = { score, yaw: yaw ?? null, at: clock(), meta: meta ?? null };
  const identityScores = [...(Array.isArray(m.identityScores) ? m.identityScores : []), entry];   // additive：只追加
  await manifestsT.update(id, { ...m, identityScores, updatedAt: clock() });

  const event = {
    kind: 'settle', rule: 'l2_eval', assetId: id,
    sessionId: m.lineage?.sessionId ?? null,
    scene: meta?.sceneId ?? null,                       // scene 维度归因（主规格 §6.1 事件形状预留的 scene? 字段位）
    score, yaw: yaw ?? null, outcome: 'scored', actor: 'core',
    note: L2_COST_NOTE,
    meta: meta ?? null,
  };
  await deps.appendStat(event);
  return { assetId: id, score, identityScores: identityScores.length, event };
}

/**
 * 门禁判读（过/不过＋原因，人话说）。**默认不判过线**：阈值未注入（thresholdOverride 缺省 null）
 * ⇒ passed:null，只给 pattern 判读＋SP6 分布对照＋人话原因——"不拿没阈值的判过冒充判过"。
 * 过线阈值由调用方/注册表注入（media_config 缝留给 lead）；给了 thresholdOverride 才给 passed 布尔。
 * @param {{store:object, clock?:function}} deps 同 recordIdentityScore（只读 manifest）
 * @param {string} assetId
 * @param {number|null} [thresholdOverride] 过线均值阈值（null/缺省＝不判过线）
 * @returns {{assetId:string, scoreCount:number, mean:number|null, pattern:object, threshold:number|null,
 *   passed:boolean|null, baseline:object, reason:string}}
 */
export async function gateVerdict(deps, assetId, thresholdOverride = null) {
  requireDeps(deps, [['store', 'store', 'store（含 manifestsTable()：读 identityScores）']]);
  const id = typeof assetId === 'string' && assetId.trim() ? assetId.trim() : (() => { throw err('BAD_SPEC', 'gateVerdict 需要 assetId', { reasons: ['missing:assetId'] }); })();
  if (thresholdOverride != null && !Number.isFinite(thresholdOverride)) {
    throw err('BAD_SPEC', `thresholdOverride 只收有限数或 null（收到 ${JSON.stringify(thresholdOverride)}）：不拿 NaN 当阈值`, { reasons: ['bad_threshold'] });
  }
  const manifestsT = deps.store.manifestsTable();
  const m = await manifestsT.get(id);
  if (!m) throw err('BAD_SPEC', `资产 ${id} 不在 manifest 表：没有可判读的分数`, { reasons: ['asset_missing', `assetId=${id}`] });

  const scores = (Array.isArray(m.identityScores) ? m.identityScores : []).map((x) => x?.score);
  const mean = meanScore(scores);
  const pattern = patternVerdict(scores);
  const baseline = baselineCompare(mean);
  const f = (x) => (typeof x === 'number' && Number.isFinite(x) ? x.toFixed(2) : '无');

  let passed = null;
  const reasonParts = [];
  if (!scores.length) {
    reasonParts.push(`该资产还没有任何身份分（identityScores 空）：无分可判——先 buildIdentityEvalRequest 回灌 VLM 评分再 recordIdentityScore，不拿"没评过"冒充"评过且过"`);
  } else {
    reasonParts.push(`pattern 判读：${pattern.verdict}（${pattern.note}）`);
    reasonParts.push(`分布对照：${baseline.note}`);
    if (thresholdOverride == null) {
      reasonParts.push(`过线阈值未注入 ⇒ 本判读**不判过/不过**（阈值由调用方/注册表注入，media_config 缝留给 lead；不拿没阈值的判过冒充判过）`);
    } else {
      passed = mean != null && mean >= thresholdOverride;
      reasonParts.push(`阈值 ${f(thresholdOverride)}：均值 ${f(mean)} ${passed ? '≥' : '<'} 阈值 ⇒ ${passed ? '过线' : '未过线'}${pattern.verdict === 'suspect_swap' ? '（且 pattern 判读为换脸信号——过线阈值也救不回身份丢失，建议换路线）' : ''}`);
    }
    if (pattern.verdict === 'insufficient') {
      reasonParts.push(`注意：有效分不足 ${PATTERN_RULES.minFrames} 帧，均值 ${f(mean)} 的判读力有限（每镜抽 ≥3 帧取均值的纪律）`);
    }
  }
  return {
    assetId: id,
    scoreCount: scores.filter((s) => typeof s === 'number' && Number.isFinite(s)).length,
    mean, pattern, threshold: thresholdOverride ?? null, passed, baseline,
    reason: reasonParts.join('；') + '。',
  };
}
