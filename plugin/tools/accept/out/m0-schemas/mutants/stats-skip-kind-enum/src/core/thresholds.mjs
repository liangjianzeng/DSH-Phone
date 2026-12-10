// 身份分校验底座：SP6 基线**数据**＋分布判读函数（计划 W2③⑤⑥ · 设计 §5.3 阈值纪律 / §7 风险1）。
// ────────────────────────────────────────────────────────────────────────────
// 为什么这个文件里是"分布"而不是"阈值"（MusicBox M3-③ 教训，直接继承）：
//   · 「首帧 0.9972 锁脸成立」是同义反复——首帧就是输入原图本身，任何实现都恒真，不作判据；
//   · 阈值必须用**真实分布**定：SP6 三场景实测均值 0.29–0.38、最低 −0.06（侧脸/背对帧），
//     pattern 规则「0.4–0.64 起伏＝同一人；稳定≈0＝换脸」（SP6 教训3）；
//   · 所以本模块导出的是**基线数据＋判读函数**，不硬编码"过线"——过线阈值由调用方/注册表注入
//     （identity-gate.gateVerdict 的 thresholdOverride 参数；media_config 注册表那条缝留给 lead 接）。
// 证据出处：~/MusicBox/spikes/SP6_mv_face_preservation.md（2026-11-26，DGX Spark，
//   h3-fl2va I2V 首帧保脸，facegate/ArcFace vs 女主原图，三场景全实证）。
// 纪律：零依赖（无 import 也算零依赖——本文件只用 node: 内置都不需要）、ESM、中文注释、
//   未知≠0（空集/无有效分 ⇒ null，不冒充有均值）、不伪造（drift 不成立 ⇒ 告警载荷 null，不造警报）。
'use strict';
import { err } from './errors.mjs';

/**
 * SP6 基线（数据，不是判据线）。序列为 facegate 逐帧分（t0–t9，每秒 1 帧）。
 * 注意两处如实记录（不替文档圆谎、不静默改数）：
 *   · night_neon_street 的序列最高分是 0.62，而 SP6 表格「最高」列写 0.63——
 *     本模块以**序列**为准（序列是证据本体，表格列是转述），差异在此留痕；
 *   · night_bridge 是方法A（同场景转头 10s）的证据，不属于"三场景换景"表——
 *     三场景＝beach_sunset / night_neon_street / day_forest_garden（均值 0.38/0.29/0.36）。
 */
export const SP6_BASELINE = Object.freeze({
  source: '~/MusicBox/spikes/SP6_mv_face_preservation.md（2026-11-26 · h3-fl2va I2V 首帧 · facegate vs 女主原图 ul_324521c1）',
  method: 'I2V 首帧条件化 + 转头/prompt 换景 + 每秒 1 帧抽帧 + facegate 逐帧评分',
  // 三场景换景（SP6 §4 表）＋方法A 同场景转头（SP6 §3 表），共四段真实序列
  scenes: Object.freeze([
    Object.freeze({ id: 'night_bridge', label: '夜间天桥（方法A：转头 10s，同场景）', scores: Object.freeze([0.64, 0.56, 0.43, 0.36, 0.23, 0.14, 0.09, 0.31, 0.44, 0.54]) }),
    Object.freeze({ id: 'beach_sunset', label: '海滩日落（换景）', scores: Object.freeze([0.63, 0.43, 0.42, 0.4, 0.15, 0.18, 0.34, 0.38, 0.44, 0.46]) }),
    Object.freeze({ id: 'night_neon_street', label: '夜间霓虹街道（换景；表格"最高"列 0.63 与序列最高 0.62 有出入，以序列为准）', scores: Object.freeze([0.62, 0.46, 0.41, 0.26, 0.3, -0.06, 0.0, -0.04, 0.52, 0.46]) }),
    Object.freeze({ id: 'day_forest_garden', label: '白天森林花园（换景）', scores: Object.freeze([0.33, 0.41, 0.4, 0.39, 0.23, 0.28, 0.36, 0.45, 0.4, 0.37]) }),
  ]),
  // 三场景（换景）均值区间＝0.29–0.38（SP6 文档原话；由序列复算 0.293/0.362/0.383 一致）
  meanRange: Object.freeze([0.29, 0.38]),
  minObserved: -0.06,          // night_neon_street t5（侧脸/背对帧可为负）
  maxObservedSamePerson: 0.64, // night_bridge t0（首帧侧）；三场景换景最高 0.63
  crossGenerationNote: 'SP6 §2 证伪记录：h3-image-cast 跨生成 4 变体 vs 女主打分全部 ≈0（生成的是另一个女人）——"稳定≈0"即换脸信号的出处',
});

/**
 * pattern 判读规则（数据化，SP6 教训 1/3/6）：
 *   · minFrames＝3：每镜抽 ≥3 帧取均值才够读 pattern（MusicBox M3-③ 阈值纪律）；
 *   · samePersonBand＝[0.4, 0.64]：SP6 教训3 原话「0.4–0.64 即『同一人』」——
 *     下界 0.4 是"有一帧脸对上了锚点"的证据位；上界 0.64 是实测带顶，
 *     超过带顶不扣分但须警惕首帧同义反复污染（t0＝原图本身，恒真不作判据）；
 *   · swapCeiling＝0.15：全帧稳定 ≈0 的判定位。出处：跨生成 4 变体全 ≈0（≤0.02 量级），
 *     而同一人三场景最高帧均 ≥0.45——0.15 落在两个分布之间的空档，不误伤任何人。
 */
export const PATTERN_RULES = Object.freeze({
  minFrames: 3,
  samePersonBand: Object.freeze([0.4, 0.64]),
  swapCeiling: 0.15,
});

/** 有限数过滤器：null/NaN/Infinity/非数一律不进统计（未知≠0，不拿 0 冒充"低分"）。 */
function finiteScores(scores) {
  return (Array.isArray(scores) ? scores : []).filter((x) => typeof x === 'number' && Number.isFinite(x));
}

/**
 * 均值。空集/无有效分 ⇒ **null**（未知≠0：不给 0 冒充"均分为零"，那是换脸判定的原料）。
 * @param {Array<number|null>} scores
 * @returns {number|null}
 */
export function meanScore(scores = []) {
  const xs = finiteScores(scores);
  if (!xs.length) return null;
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}

/**
 * pattern 判读（看 pattern 不看单点——SP6 教训3）。
 * 判读位（PATTERN_RULES）：
 *   · 有效分 < 3 帧 ⇒ `insufficient`（不够读 pattern，补帧再评，不下结论）；
 *   · 全帧最高 ≤ 0.15 ⇒ `suspect_swap`（稳定≈0＝换脸信号：不是"侧脸低分"，是跨生成身份丢失）；
 *   · 任一帧 ≥ 0.4 ⇒ `same_person`（起伏＝角度：侧脸/背对天然低分，脸在的帧对上锚点即同一人）；
 *   · 其余（既非 ≈0 也未达 0.4 实测带）⇒ `review`（机器不判，人看帧）。
 * @param {Array<number|null>} scores 逐帧分（SP6 口径：t0–t9 每秒 1 帧）
 * @returns {{verdict:string, mean:number|null, min:number|null, max:number|null, spread:number|null,
 *            minAt:number|null, maxAt:number|null, count:number, note:string}}
 */
export function patternVerdict(scores = []) {
  const xs = finiteScores(scores);
  const shape = {
    mean: meanScore(xs),
    min: xs.length ? Math.min(...xs) : null,
    max: xs.length ? Math.max(...xs) : null,
    spread: xs.length ? Math.max(...xs) - Math.min(...xs) : null,
    minAt: xs.length ? xs.indexOf(Math.min(...xs)) : null,
    maxAt: xs.length ? xs.indexOf(Math.max(...xs)) : null,
    count: xs.length,
  };
  const withNote = (verdict, note) => ({ ...shape, verdict, note });
  if (xs.length < PATTERN_RULES.minFrames) {
    return withNote('insufficient', `有效分只有 ${xs.length} 帧（< ${PATTERN_RULES.minFrames}）：每镜抽 ≥3 帧取均值才够读 pattern ⇒ 补帧再评，不下结论（不拿 2 帧冒充判读）`);
  }
  if (shape.max <= PATTERN_RULES.swapCeiling) {
    return withNote('suspect_swap', `全帧分稳定 ≈0（最高 ${shape.max.toFixed(2)} ≤ ${PATTERN_RULES.swapCeiling}）：这不是"侧脸低分正常"，是**换脸信号**（跨生成身份丢失，SP6 §2 实证）。建议重新固化锚点或换路线（R2V/likeeness LoRA 待 m8 定归属），不许硬判过`);
  }
  if (shape.max >= PATTERN_RULES.samePersonBand[0]) {
    return withNote('same_person', `打分起伏达到 0.4–0.64 实测带（最高 ${shape.max.toFixed(2)}，最低 ${shape.min.toFixed(2)}，极差 ${shape.spread.toFixed(2)}）：起伏＝角度（侧脸/背对天然低分），有帧对上锚点 ⇒ 判读**同一人**。看 pattern 不看单点`);
  }
  return withNote('review', `分数区间 [${shape.min.toFixed(2)}, ${shape.max.toFixed(2)}]：既非稳定≈0（不是换脸），也未达 0.4 实测带 ⇒ 机器不判，请人工看帧（看 pattern 不看单点；侧脸低分正常）`);
}

/**
 * 与 SP6 基线分布对照（**对照不是过线**：只说"落在分布哪里"，不判过/不过）。
 * 端点容差 EPS＝0.005：SP6 文档把均值舍到 2 位小数（beach 文档口径 0.38，序列实算 0.383）——
 * 端点±半个舍入位内视为"在界上"（inside），不误报成越界。这是承认源数据精度，不是放宽判读。
 * @param {number|null} mean meanScore 的产物
 * @returns {{position:'inside'|'below'|'above'|'unknown', note:string}}
 */
export function baselineCompare(mean) {
  if (typeof mean !== 'number' || !Number.isFinite(mean)) {
    return { position: 'unknown', note: '无有效均值（未知≠0）：不与基线对照，也不冒充对照过' };
  }
  const EPS = 0.005;
  const [lo, hi] = SP6_BASELINE.meanRange;
  const f = (x) => Number(x).toFixed(2);
  if (mean < lo - EPS) return { position: 'below', note: `均值 ${f(mean)} 低于 SP6 三场景基线区间 ${f(lo)}–${f(hi)}：偏向身份丢失/换脸一侧，请结合 pattern 判读细看（不直接判死——单点不作判据）` };
  if (mean > hi + EPS) return { position: 'above', note: `均值 ${f(mean)} 高于 SP6 三场景基线区间 ${f(lo)}–${f(hi)}：高分本身不是错，但先查首帧同义反复污染（t0＝输入原图本身，任何实现恒真，不作判据）` };
  return { position: 'inside', note: `均值 ${f(mean)} 落在 SP6 三场景基线区间 ${f(lo)}–${f(hi)} 内（同一人实测分布；端点±半个舍入位视为在界上）` };
}

/**
 * 漂移判定（计划 W2⑤ · 设计 §7 风险1「衰减告警：连续 2 轮均值下降→提示换路线」）。
 * 口径：**连续 2 轮均值下降**＝存在相邻两个轮次均严格下降（r[k] < r[k−1] 且 r[k+1] < r[k]），
 * 即可构造出 3 个均值点；只有 1 次下降（2 个点）⇒ 不判漂移（数据不够，未知≠0，不猜）。
 * rounds 元素三种形态都收：数字（轮均值）/ {mean} / {scores:[…]}（现场算均值）。
 * 解析不了的项 ⇒ 扫描在此截断并留 note（不跳过接着数——跨空洞的"连续"不成立）。
 * @param {Array<number|{mean?:number, scores?:number[]}>} rounds 按轮序
 * @returns {{drift:boolean, means:number[], declineRun:number, truncated:boolean, note:string}}
 */
export function driftDetect(rounds = []) {
  const means = [];
  let truncated = false;
  for (const r of Array.isArray(rounds) ? rounds : []) {
    const m = typeof r === 'number' ? r
      : r && typeof r === 'object' && Number.isFinite(r.mean) ? r.mean
      : r && typeof r === 'object' ? meanScore(r.scores)
      : NaN;
    if (Number.isFinite(m)) means.push(m);
    else { truncated = true; break; }
  }
  let run = 0;
  let best = 0;
  for (let i = 1; i < means.length; i += 1) {
    if (means[i] < means[i - 1]) { run += 1; best = Math.max(best, run); } else { run = 0; }
  }
  const drift = best >= 2;
  const note = drift
    ? `连续 ${best} 轮均值下降 ⇒ 身份漂移告警（设计 §7 风险1：抽帧→再生成→再抽帧的衰减累积；建议换路线——I2V 链改 R2V 或上 likeness LoRA，归属待 m8）`
    : means.length < 3
      ? `只有 ${means.length} 个均值点：凑不齐"连续 2 轮下降"所需的 3 点 ⇒ 不判漂移（数据不够 ≠ 没有漂移，也不冒充判过）`
      : `无连续 2 轮均值下降（最长连降 ${best} 轮）`;
  return { drift, means, declineRun: best, truncated, note };
}

/**
 * 漂移告警事件载荷（计划 W2⑥）：driftDetect 为 true 时导出 stats 事件体，**上屏与场景状态机
 * 响应由 lead 接**（本模块只产载荷，不自己落账——落账口在调用方手里）。
 * kind 为什么是 'settle'：StatEvent.kind 是 15 项硬枚举（stats_ledger 机检），没有"告警"kind；
 * 与 CACHE_REPLAY 同手法——**新区分进 rule 不造新词**（rule='scene_drift'）。要 dedicated kind
 * 属词表变更，走 lead 批准，本模块不自造。
 * 不漂移 ⇒ 返回 **null**（不伪造警报；调用方拿到 null 就什么都不发）。
 * @param {{sceneId:string, rounds:Array, sessionId?:string|null, actor?:string, meta?:object|null}} p
 * @returns {object|null} stats 事件体（未落账）
 */
export function driftAlertEvent({ sceneId, rounds, sessionId = null, actor = 'core', meta = null } = {}) {
  if (typeof sceneId !== 'string' || !sceneId.trim()) {
    throw err('BAD_SPEC', 'driftAlertEvent 需要 sceneId（告警要能归因到场景；没有归因的告警上了屏没人认领）', { reasons: ['missing:sceneId'] });
  }
  const d = driftDetect(rounds);
  if (!d.drift) return null;
  return {
    kind: 'settle', rule: 'scene_drift', scene: sceneId.trim(), sessionId: sessionId ?? null,
    outcome: 'drift_detected', means: d.means, declineRun: d.declineRun,
    actor, meta,
    note: `连续 ${d.declineRun} 轮均值下降 ⇒ 身份漂移告警：建议换路线（I2V 链改 R2V 或 likeness LoRA）。上屏由 lead 接线（计划 W2⑤/⑥）`,
  };
}
