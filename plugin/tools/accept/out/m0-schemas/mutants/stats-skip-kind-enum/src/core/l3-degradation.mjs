// L3 降级链（保脸三层防线的修复层 · 方案 §5.3 / 计划 W6⑧ / 决策记录 Q6）
// ────────────────────────────────────────────────────────────────────────────
// 形态（Q6 默认，2026-12-09 落地）：L2 保脸评分（identity-gate）失败/超阈时的三级降级链——
//   ① reshoot 补拍：同锚点重生成（系统补拍 free，计费诚信——补拍恒 0 配额成本标注，设计 §5.3 L3 纪律）；
//   ② broll   B-roll＋字幕：无脸画面兜底（取非主体镜头帧或纯 B-roll 段＋字幕说明，成片仍存在＋note）；
//   ③ swap    换脸兜底：inswapper 语义换脸，**显式 `method='swap'` 标注**进 manifest 血缘与 stats——
//            「换脸」不许冒充「保脸」（设计 §5.3 L3 纪律原文）。
// **默认关**：开关在 media_config 域（行键 `l3-degradation:enabled`，字段 `enabled`，缺省 false）；
//   开 ⇒ 链生效；关 ⇒ 降级止于「无评分评审卡」降级（现行为，不回归）——读取缝在 kernel 挂点④，
//   本模块零依赖不碰 domains（与 identity-gate 同款纪律：阈值/开关由调用方注入）。
//
// 事件纪律（与 l2_eval/scene_drift 同手法）：kind 用 STAT_KINDS 在册闭集词（'settle'），
//   新区分进 **rule** 不造新词（rule='l3_degradation'）；要 dedicated kind 属词表变更，走 lead 批准，
//   本模块不自造。落库两处：① stats 事件（appendStat 缝）；② scene 记录 **data.degradation** 顶层键
//   （additive history 追加，同 identityScores 纪律——审计要看降级史，不覆盖）。
//   data.degradation 是**建模选择**（披露）：不新增引擎原语、不动 scene-engine 判据（stalled/reshoots
//   归 scene-engine），场景状态字段走 setData 同形的 data 顶层键合并语义。
// 失败纪律：场景缺席 ⇒ GHOST_SCENE 响亮拒（先读后写，零副作用在前）；level 词表外/method 缺标注
//   ⇒ BAD_SPEC；未知≠0、不伪造（链耗尽 ⇒ next=null 如实说，不造第四级）。
'use strict';
import { err } from './errors.mjs';

/** 降级链三级（顺序即链序；词表外 level ⇒ BAD_SPEC）。 */
export const L3_CHAIN = Object.freeze(['reshoot', 'broll', 'swap']);

/** stats 事件的 rule 值（kind 走 'settle' 在册词——不造新 kind，与 l2_eval/scene_drift 同手法）。 */
export const L3_RULE = 'l3_degradation';

/** swap 级的显式方法标注（manifest 血缘 method 位＋truth.degradation 条目共用；「换脸」不许冒充「保脸」）。 */
export const L3_SWAP_METHOD = 'swap';

/** media_config 开关行键（`${kind}:${name}` 约定，与 'identity-gate:threshold' 同形）。 */
export const L3_CONFIG_KEY = 'l3-degradation:enabled';

/** 默认关时的人话（关⇒降级止于「无评分评审卡」降级＝现行为，不回归）。 */
export const L3_OFF_NOTE = 'L3 降级链默认关（Q6：入册但默认关）⇒ 降级止于「无评分评审卡」降级（现行为，不回归）；开关＝media_config 行 l3-degradation:enabled';

/** 逐级人话（措辞即纪律：补拍免费是计费诚信；B-roll 成片仍存在；swap 是换脸不是保脸）。 */
const LEVEL_NOTES = Object.freeze({
  reshoot: '补拍（同锚点重生成，保真重跑）：系统补拍 free——恒 0 配额成本标注（计费诚信，MusicBox M3 同构）',
  broll: 'B-roll＋字幕兜底（无脸画面：取非主体镜头帧或纯 B-roll 段＋字幕说明；成片仍存在＋note，不冒充保脸镜头）',
  swap: 'inswapper 换脸兜底：显式 method=\'swap\' 标注进 manifest 血缘与 stats——「换脸」不许冒充「保脸」（Q6 默认在册）',
});

/** swap 血缘补丁的人话（truth.degradationNotice；publish 闸门要求 degradation 非空必须带 notice）。 */
export const L3_SWAP_NOTICE = 'L3 降级链第③级兜底：inswapper 换脸（method=\'swap\'）——身份经换脸而非保脸达成，显式标注不许冒充「保脸」（设计 §5.3 / 决策 Q6）';

/**
 * 链推进判读（纯函数；**不判过线**，只判"下一级是什么"）。
 * 口径：reshoot 级看补拍计数——reshootCount ≥ maxReshoots ⇒ 补拍用尽，降 broll；
 *       broll 级看兜底素材——brollAvailable=false（无非主体镜头帧/纯 B-roll 段）⇒ 降 swap；
 *       swap 是链尾 ⇒ next=null（耗尽如实说，不造第四级）。
 * @param {{level:string, reshootCount?:number, maxReshoots?:number, brollAvailable?:boolean}} p
 * @returns {{level:string, next:string|null, exhausted:boolean, note:string}}
 */
export function planDegradation({ level, reshootCount = 0, maxReshoots = 3, brollAvailable = true } = {}) {
  if (!L3_CHAIN.includes(level)) {
    throw err('BAD_SPEC', `planDegradation 的 level ${JSON.stringify(level)} 不在降级链词表（${L3_CHAIN.join('|')}）`, { reasons: ['bad_level'] });
  }
  if (!Number.isInteger(reshootCount) || reshootCount < 0) throw err('BAD_SPEC', `reshootCount 需为非负整数（收到 ${JSON.stringify(reshootCount)}）`, { reasons: ['bad_reshoot_count'] });
  if (!Number.isInteger(maxReshoots) || maxReshoots < 0) throw err('BAD_SPEC', `maxReshoots 需为非负整数（收到 ${JSON.stringify(maxReshoots)}）`, { reasons: ['bad_max_reshoots'] });
  if (level === 'reshoot') {
    if (reshootCount >= maxReshoots) {
      return { level, next: 'broll', exhausted: false, note: `补拍已用 ${reshootCount}/${maxReshoots} 次（≥ 上限）⇒ 降第②级 B-roll＋字幕` };
    }
    return { level, next: null, exhausted: false, note: `补拍计数 ${reshootCount}/${maxReshoots} 未用尽 ⇒ 仍在第①级补拍（同锚点重生成）` };
  }
  if (level === 'broll') {
    if (!brollAvailable) {
      return { level, next: 'swap', exhausted: false, note: '无可用 B-roll 素材（无非主体镜头帧/纯 B-roll 段）⇒ 降第③级 swap（inswapper 换脸兜底，显式 method=\'swap\' 标注）' };
    }
    return { level, next: null, exhausted: false, note: 'B-roll 素材可用 ⇒ 第②级兜底成立（取非主体镜头帧或纯 B-roll 段＋字幕）' };
  }
  return { level, next: null, exhausted: true, note: 'swap 是链尾（第③级）⇒ 降级耗尽；再不过走停摆监视（G1，归 scene-engine）与人审，不造第四级' };
}

/**
 * 降级事件载荷（纯函数；落账由调用方 appendStat 缝管——本模块不自己碰账本）。
 * 校验纪律：level 词表内；swap 级必须显式 method='swap'（缺标注＝换脸冒充保脸，响亮拒）；
 * 非 swap 级 method 必须 null（reshoot/broll 不是换脸，不伪造 method）。
 * @param {{sceneId:string, assetId?:string|null, level:string, method?:string|null,
 *   shotLabel?:string|null, sessionId?:string|null, actor?:string, meta?:object|null}} p
 * @returns {object} stats 事件体（kind='settle', rule='l3_degradation'；未落账）
 */
export function buildDegradationEvent({ sceneId, assetId = null, level, method = null, shotLabel = null, sessionId = null, actor = 'core', meta = null } = {}) {
  if (typeof sceneId !== 'string' || !sceneId.trim()) {
    throw err('BAD_SPEC', 'buildDegradationEvent 需要 sceneId（降级要能归因到场景；没有归因的降级上了屏没人认领）', { reasons: ['missing:sceneId'] });
  }
  if (!L3_CHAIN.includes(level)) {
    throw err('BAD_SPEC', `降级级别 ${JSON.stringify(level)} 不在链词表（${L3_CHAIN.join('|')}）`, { reasons: ['bad_level'] });
  }
  if (level === 'swap') {
    if (method !== L3_SWAP_METHOD) {
      throw err('BAD_SPEC', `swap 级必须显式 method='swap'（收到 ${JSON.stringify(method)}）：「换脸」不许冒充「保脸」——缺标注的换脸产物就是诚实契约的窟窿（设计 §5.3 / Q6）`, { reasons: ['swap_method_missing'] });
    }
  } else if (method != null) {
    throw err('BAD_SPEC', `${level} 级不是换脸，method 必须为 null（收到 ${JSON.stringify(method)}）：不伪造方法标注`, { reasons: ['method_not_swap'] });
  }
  if (assetId != null && (typeof assetId !== 'string' || !assetId.trim())) throw err('BAD_SPEC', `assetId 只收非空字符串或 null（收到 ${JSON.stringify(assetId)}）`, { reasons: ['bad_asset_id'] });
  return {
    kind: 'settle', rule: L3_RULE, scene: sceneId.trim(),
    sessionId: sessionId ?? null,
    assetId: assetId ? assetId.trim() : null,
    shotLabel: shotLabel ?? null,
    outcome: 'degraded', level, method: level === 'swap' ? L3_SWAP_METHOD : null,
    actor, meta: meta ?? null,
    note: LEVEL_NOTES[level],
  };
}

/**
 * swap 血缘补丁（manifest 落库用）：lineage.method='swap' ＋ truth.degradation 条目 ＋
 * degradationNotice（publish 闸门：degradation 非空而 notice 缺失 ⇒ 被挡，见 manifest.mjs publishBlockers）。
 * 纯函数——补丁怎么合并进真 manifest 由调用方（persist/血缘装配缝）定，本模块不猜。
 * @param {{assetId?:string|null}} [_p]
 * @returns {{lineage:{method:string}, truth:{degradation:Array, degradationNotice:string}}}
 */
export function swapManifestPatch(_p = {}) {
  return {
    lineage: { method: L3_SWAP_METHOD },
    truth: {
      degradation: [{ field: 'identity', method: L3_SWAP_METHOD }],
      degradationNotice: L3_SWAP_NOTICE,
    },
  };
}

/**
 * 降级链实例（依赖注入缝；测试用 fake 表/账本可跑，零依赖不回头指 kernel）。
 * @param {{clock?:function, log?:function, appendStat?:function|null,
 *   readScene?:function|null, writeScene?:function|null, maxReshoots?:number}} deps
 *   appendStat＝stats 落账口；readScene/writeScene＝scene 记录读写缝（data.degradation 顶层键）；
 *   maxReshoots＝补拍上限（与 scene-engine 的 DEFAULT_MAX_RESHOOTS 同源，kernel 注入）。
 */
export function createL3Degradation(deps = {}) {
  const clock = deps.clock || (() => Date.now());
  const log = deps.log || (() => {});
  const appendStat = typeof deps.appendStat === 'function' ? deps.appendStat : null;
  const readScene = typeof deps.readScene === 'function' ? deps.readScene : null;
  const writeScene = typeof deps.writeScene === 'function' ? deps.writeScene : null;
  const maxReshoots = Number.isInteger(deps.maxReshoots) && deps.maxReshoots >= 0 ? deps.maxReshoots : 3;

  /**
   * 记一次降级（链生效时调用；开关判定在 kernel 挂点④，本模块不管开关）。
   * 顺序纪律：**先读场景（零副作用）→ 落 stats → 写场景 data.degradation**——场景缺席时
   * 响亮拒且账本/场景记录零改动（"降级记了、账本干净"正是我们最恨的那种绿，反面同款）。
   * @param {{sceneId:string, assetId?:string|null, level:string, method?:string|null,
   *   shotLabel?:string|null, sessionId?:string|null, meta?:object|null}} p
   * @returns {Promise<{level:string, method:string|null, event:object, sceneUpdated:boolean}>}
   */
  async function degrade({ sceneId, assetId = null, level, method = null, shotLabel = null, sessionId = null, meta = null } = {}) {
    const event = buildDegradationEvent({ sceneId, assetId, level, method, shotLabel, sessionId, meta });
    let rec = null;
    if (readScene) {
      rec = await readScene(event.scene);
      if (!rec) {
        throw Object.assign(new Error(`GHOST_SCENE: 场景 ${event.scene} 不存在——降级归因没有载体（先建场景再降级；账本零改动）`), { code: 'GHOST_SCENE' });
      }
    }
    if (!appendStat) {
      throw err('DEPENDENCY_MISSING', 'createL3Degradation 缺 appendStat（stats 落账口；降级事实必须有去处，null 不是垃圾桶）', { reasons: ['missing:appendStat'] });
    }
    await appendStat(event);
    let sceneUpdated = false;
    if (rec && writeScene) {
      const prev = rec.data?.degradation || null;
      const history = Array.isArray(prev?.history) ? prev.history : [];
      rec.data = {
        ...(rec.data || {}),
        degradation: {
          chain: [...L3_CHAIN],
          level,
          method: level === 'swap' ? L3_SWAP_METHOD : null,
          maxReshoots,
          history: [...history, { level, method: event.method, shotLabel: shotLabel ?? null, assetId: event.assetId, at: clock() }],
          updatedAt: clock(),
        },
      };
      await writeScene(event.scene, rec);
      sceneUpdated = true;
    }
    // G1 同构：降级必须上屏，不许静默（MusicBox 清扫 catch(e){} 停摆无从发现同种病）。
    log('warn', `[l3] 场景 ${event.scene} 降级第${L3_CHAIN.indexOf(level) + 1}级 ${level}${level === 'swap' ? "（method='swap'）" : ''}：${event.note}`);
    return { level, method: event.method, event, sceneUpdated };
  }

  /** 链推进判读转发（纯函数 planDegradation 的实例便捷面，带注入的 maxReshoots 缺省）。 */
  function plan({ level, reshootCount = 0, brollAvailable = true } = {}) {
    return planDegradation({ level, reshootCount, maxReshoots, brollAvailable });
  }

  return { degrade, plan, chain: L3_CHAIN, maxReshoots };
}