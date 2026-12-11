// 组合根（composition root）：把 core 的各块装配成契约里那个 `MediaCore`。
// ────────────────────────────────────────────────────────────────────────────
// 依赖注入点（三条线并行开发就靠这几个签名对上）：
//   · `opts.ledgers`   —— 两本账的实现（`src/ledgers/**` 那条线的产出）。省略即用 core 自带的 `createStore`。
//                         必须提供：runsTable/archiveTable/runsGlobal、eventsTable/aggTable/statsGlobal、
//                         manifestsTable/bySessionTable/deletedTable、modelsTable、servicesTable/egressLogTable、
//                         quotaSessions/quotaGlobal、appendStat(body)、heal()、gaps()、statAppender。
//   · `opts.providers` —— provider 数组（§2.2 那七个函数）。**由 core 主动加载**（§1.5 退路 ①：白名单 import()），
//                         注册表为空 ⇒ `media_generate` 直接 BAD_SPEC 报"无可用 provider"，绝不换个后端顶上。
//   · `opts.egress`    —— 出网唯一出口（M0-07 的 `lib/egress.js`）。缺席 ⇒ 任何 http 调用 EGRESS_DENIED（不 fallback 裸 fetch）。
//   · `opts.fleet`     —— fleet 起停/健康（M1 线）。缺席 ⇒ media_service 的写操作明说"未注入"，不假装已实现。
//   · `opts.complianceResolver` —— 授权/许可的来源（确认票＋凭据，agent 无法自签）。缺席 ⇒ 生成物落库时 CONSENT_MISSING。
//   · `opts.probeMedia` —— core 实测探针（ffprobe 或自研）。缺席 ⇒ 实测块 null + notes，不给假数。
'use strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { EXTERNAL_ID_KINDS } from './state.mjs';
// 机判：词表没落地就让模块起不来，而不是等某条 runtime 路径（attachExternalId 的兜底分支）
// 才炸出 `EXTERNAL_ID_KINDS is not defined`——这种"藏在分支里的漏 import"最难查（本模块真踩过）。
if (!Array.isArray(EXTERNAL_ID_KINDS) || !EXTERNAL_ID_KINDS.length) {
  throw new Error('kernel 自检失败：EXTERNAL_ID_KINDS 没从 state.mjs 引到（externalIdKind 枚举不可用）');
}

import { err } from './errors.mjs';
import { createStore, recomputeAgg } from './store.mjs';
import { createCompute, classifyAttribution } from './admission.mjs';
import { QuotaGuard } from './quota.mjs';
import { createQueue, createJobHost } from './queue.mjs';
import { createPersistGate, inheritConsentFrom } from './persist.mjs';
import { createPublishGate } from './publish.mjs';
import { createGcGate } from './gc.mjs';
// 2026-12-09 W1/W4：资产双索引＋场景状态机（core 侧；工具面在 tools/scene-surface.mjs，
// 装配在 index.mjs——kernel 不 import tools，单向依赖纪律不破）。
import { createAssetIndex, backfillStandardRole, ROLE_VALUES } from './asset-index.mjs';
import { createSceneEngine, DEFAULT_MAX_RESHOOTS } from './scene-engine.mjs';
import { createSceneSurface } from '../tools/scene-surface.mjs';
// refPaths TTL 清扫器（M2-02 / §2.6a）：只按 refPaths 删、白名单外拒、真删除四步。
import { createRefTtlSweeper, VOICEPRINT_REF_TTL_MS, PURGE_RULES } from './ref_ttl.mjs';
import { createMetrics } from './metrics.mjs';
// 工具面（四工具的声明 + schema + 确认票/编排/有界返回）住在**工具线** `src/tools/**`。
// §1 单向依赖：core 是**注册方与消费方**，不是工具定义的家 —— 这里只 import，不再自带第二份。
import * as TOOL_SURFACE from '../tools/index.mjs';
// IPC `err.code` → run `failure.code` 的映射与"null 不许是垃圾桶"的落账（映射表归 core，见该文件头）
import { recordIpcOccurrence, runFailureFor, assertObserved } from './ipc_failure_map.mjs';
import { wrapIpcChannel as WRAP, ingestWorkerError as INGEST, takeIpcIngestNotes as TAKE_NOTES } from './ipc_ingest.mjs';
import { normalizeGenerationSpec, M0_REGISTERED_KINDS } from './spec.mjs';
import { gateArtifactSurface } from './artifact.mjs';   // AssetRef 契约（§1.1/§2.2）的唯一实现位：接在 artifacts() 返回面（含信封形态）
import { assembleAssetManifest } from './manifest.mjs';
import { computeIdemKey, makeRedactor, randomId, stableStringify } from './util.mjs';
// P2（2026-12-07）：生成提交前的两道闸（配额准入 + 显存准入）接进工具线。
// 判定逻辑全在 quota.mjs / admission.mjs / accept-impl/admission.mjs，这里只装配。
import { createSubmissionGate } from './submission-gate.mjs';
// 2026-12-08 会话内轻量版：生成偏好库（显式选择回写＋下次自动补齐）。
// 真值源＝media_config 域 entries 表（kind='gen-prefs' 行，configApi.list 天然忽略）；
// 缺席 ⇒ 工具线明说跳过，偏好永远不拦生成。
import { createPrefsStore } from './prefs.mjs';
// 2026-12-09：提示词理解档案（首次提示词按目标模型的理解方式扩写的单一事实源）。
// 纯数据＋解析（prompt-guides.mjs）；扩写者＝会话 agent，本模块只供档案与 token。
import { guideFor, listGuides, promptStyleToken } from './prompt-guides.mjs';
// 2026-12-09 W6：W2 底座三模块的接线位（抽帧派生 / L2 身份校验 / 漂移告警）。
// 底座自身是纯函数＋注入缝（derive/identity-gate/thresholds 零依赖不回头指 kernel）；
// 接线缝清单见 w2-derive 完工报——本文件（组合根）是唯一接线位，kernel→core 单向依赖不破。
import { extractFrames, probeFfmpeg, DEFAULT_FPS, DEFAULT_MAX_FRAMES } from './derive.mjs';
import { buildIdentityEvalRequest, recordIdentityScore, gateVerdict, L2_REQUEST_VERSION } from './identity-gate.mjs';
import { driftAlertEvent } from './thresholds.mjs';
// 2026-12-09 W6 挂点④：L3 降级链（Q6 默认：补拍→B-roll＋字幕→swap；**默认关**，开关在 media_config）。
// 底座自身纯函数＋注入缝（l3-degradation 零依赖不回头指 kernel）；开关读取缝与挂点②阈值缝同手法。
import {
  createL3Degradation, planDegradation, buildDegradationEvent, swapManifestPatch,
  L3_CHAIN, L3_RULE, L3_SWAP_METHOD, L3_CONFIG_KEY, L3_OFF_NOTE,
} from './l3-degradation.mjs';

// 注入壳的成员检查在 `store.mjs:createStore()` 里做（那里同时补 core 自己的四张辅助域表）。

const DEFAULT_CONFIG = {
  quota: { pauseFactor: 1.2, maxConcurrentPerProvider: 1, chargeFailedRerun: true },
  compute: { safetyFactor: 1.15, grantTtlMs: 300_000, unobservedMaxConcurrent: 1 },
  jobs: { controllerName: 'media-core', outputLimitBytes: 2048 },
  queue: { cancelTimeoutMs: 3000, hbIntervalMs: 300, hbMissLimit: 3 },
  persist: { rejectCacheReplay: true, failClosedOnMismatch: true },
  telemetry: { enabled: false },
  generateTimeoutMs: 30_000,
};

/**
 * 给注册进册的 provider 的 artifacts() 返回面套 AssetRef 校验闸门（core/artifact.mjs 是
 * §1.1 seam 契约 AssetRef 的唯一实现位；§2.2 `artifacts(): Promise<AssetRef[]>`）。
 *
 * 只包**入册副本**的 artifacts：调用方原对象不被改（判据/自检直调原对象的路径行为不变），
 * 重注册也永远从原对象包起、不会双层套娃。闸门对返回面的三种合法形态（AssetRef[] 数组 /
 * AssetRef 描述符 / 内联 bits / 信封 {artifacts:[]}）怎么判，见
 * core/artifact.mjs:gateArtifactSurface 头注——描述符形态缺 kind / 既无 url 也无 path /
 * 类型错 ⇒ BAD_SPEC 真抛；不拿"函数存在"冒充"形状有 schema"。
 */
function withArtifactsGate(provider, key) {
  const gated = { ...provider };
  const original = provider.artifacts;
  gated.artifacts = async function gatedArtifacts(...args) {
    const out = await original.apply(provider, args);   // this 仍是原 provider（方法闭包按原样跑）
    return gateArtifactSurface(out, { where: `${key}.artifacts()` });
  };
  return gated;
}

/**
 * @param {object} opts 见文件头注入点说明
 * @returns {object} 契约要求的 `MediaCore`（外加判据辅助成员）
 */
export function createMediaKernel(opts = {}) {
  const {
    home, domains, clock = () => Date.now(), log = () => {},
    ledgers = null, providers = [], egress = null, fleet = null,
    complianceResolver = null, probeMedia = null,
    // M2-02 / §2.6a：refPaths TTL 清扫器的**删除唯一出口**（egress HTTP 删除 / subprocess）。
    // 缺席 ⇒ sweep 整轮拒（DEPENDENCY_MISSING），绝不 fallback 到 fs.rmSync —— 删除必须走唯一出口。
    refDelete = null,
    registeredKinds = M0_REGISTERED_KINDS, approval = null, faults = {}, config = {},
    // P2（2026-12-07）：显存准入实例（createAdmission 产物）可显式注入；生产装配在 index.mjs
    // kernel 创建**之后**经 kernel.setAdmission() 晚注入（构造期 opts 里没有它）。
    admission = null,
  } = opts;
  if (!home?.objects || !home?.workspace || !home?.temp) throw new Error('createMediaKernel 需要 home.{objects,workspace,temp}');
  const cfg = mergeDefaults(DEFAULT_CONFIG, config);

  const redactor = makeRedactor();
  const logLine = (level, text) => log(level, redactor.redact(text ?? ''));

  // ── 两本账 + 四张辅助域：账的 append 语义只有一份实现（账本线），core 只吃注入壳 ──
  if (!domains) throw err('DEPENDENCY_MISSING', 'createMediaKernel 需要 domains（§2.6 的六张域）', { reasons: ['missing:domains'] });
  const alreadyCoreStore = ledgers && typeof ledgers.manifestsTable === 'function' && typeof ledgers.quotaSessions === 'function';
  const store = alreadyCoreStore ? ledgers : createStore({ domains, clock, log: logLine, ledgers });
  const appendStat = (body) => store.appendStat(body);

  // ── 内核各块 ───────────────────────────────────────────────────────────
  const compute = createCompute({ clock, appendStat, config: cfg.compute, log: logLine });
  const quota = new QuotaGuard({
    store: { quotaSessions: () => store.quotaSessions(), quotaGlobal: () => store.quotaGlobal() },
    clock, appendStat, config: cfg.quota, log: logLine,
  });
  const queue = createQueue({ store, clock, log: logLine, appendStat, compute, quotaGuard: quota, config: cfg.queue });
  // ── 2026-12-09 W1：资产双索引＋存量回填（幂等；索引表缺席也能跑，回计数入 evidence）──
  const assetIndex = createAssetIndex({ store, clock, log: logLine });
  const persist = createPersistGate({ store, home, clock, log: logLine, appendStat, probeMedia, faults, assetIndex });
  const publishGate = createPublishGate({ store, home, clock, log: logLine, appendStat });
  const gcGate = createGcGate({ store, home, clock, log: logLine, appendStat, approval, faults, assetIndex });
  backfillStandardRole(store, { log: logLine })
    .then((r) => logLine('info', `asset backfill: scanned=${r.scanned} backfilled=${r.backfilled} indexUpdated=${r.indexUpdated} indexSkipped=${r.indexSkipped}`))
    .catch((e) => logLine('warn', `asset backfill 失败（不挡 boot，红登记册记）：${e?.message || e}`));
  // ── 2026-12-09 W6 挂点①：抽帧派生（derive.mjs 接线；缝清单见 w2-derive 完工报，逐条对缝）──
  // 触发点：视频资产 persist 成功（assetId 非空且非缓存重放）⇒ extractFrames 每秒 1 帧派生资产。
  // 挂点在 kernel 的 persistArtifact 两个暴露面（公共面＋toolSurface deps）：persist.mjs 是 W1 领地
  // （本任务不动它），kernel 在自己的消费面套一层包装——generate 工具线的落库路径与判据直调路径同享。
  // deps 接线（与 w2-derive 完工报的缝一一对应）：
  //   writer        = putAsset 风格写手 → persist.persistArtifact（落库＋w1 by_scene/by_role 索引维护全在 persist，不重复做）；
  //   objectsDir    = home.objects；tmpDir = home.temp；
  //   hasDerivative = (videoId, sec)=>boolean 幂等读面——幂等键＝videoId＋秒位：
  //                  by_role='frame' 索引缩候选＋manifests lineage 复核（parentAssets ∋ videoId ∧ frameTsSec===sec）；
  //   probe         = probeFfmpeg 缺省（判据经 opts.derive.probe 注入替身，不起真 ffmpeg）；
  //   inheritConsent= persist.inheritConsentFrom 缺省（consent/TTL 原样继承源，不许独立续命）；
  //   opts          = {fps: DEFAULT_FPS(1), maxFrames: DEFAULT_MAX_FRAMES(512)}（与 derive 常量同源，不手抄数）。
  // 失败纪律：不挡 persist 主流程，但必须看得见——log warn＋内核红登记册 deriveFailures[]；
  //   不许静默 catch(e){}（MusicBox 病）。durationS 未实测 ⇒ extractFrames 自己响亮拒（DEPENDENCY_MISSING），
  //   kernel 不拿公式兜底猜帧数（未知≠0）。
  const deriveInj = opts.derive || {};   // 判据/测试注入缝（fake probe/extract/writer/inheritConsent）；产品路径全缺省
  const deriveCounters = { triggered: 0, ok: 0, failed: 0 };
  const deriveFailures = [];             // 内核红登记册（可见面；文件册 docs/regression-anchors/** 归 w7-suite，不跨界写）

  /** assetId 归一：manifests 表键有横杠形（sanitizeKey）、磁盘对象文件名是冒号形（与 derive.mjs 同式）。 */
  const normAssetId = (x) => { const s = String(x ?? ''); return s.startsWith('sha256-') ? `sha256:${s.slice(7)}` : s; };

  /** 幂等读面：某视频已派生过哪些秒位（Set<sec>）。by_role='frame' 索引缩候选；
   *  索引表缺席 ⇒ 全量 manifests 扫描兜底（诚实兜底，不假装索引存在）。 */
  async function derivedFrameSeconds(videoId) {
    const secs = new Set();
    const manifestsT = store.manifestsTable();
    let candidates = [];
    const byRoleT = typeof store.byRoleTable === 'function' ? store.byRoleTable() : null;
    if (byRoleT && typeof byRoleT.get === 'function') {
      const row = await byRoleT.get('frame');
      if (row && Array.isArray(row.assetIds)) candidates = row.assetIds.map(normAssetId);
    }
    if (!candidates.length) {
      for (const [, m] of await manifestsT.entries()) if (m && m.role === 'frame') candidates.push(normAssetId(m.id));
    }
    for (const id of candidates) {
      const m = await manifestsT.get(id);
      if (!m) continue;
      const pa = m.lineage?.parentAssets;
      if (Array.isArray(pa) && pa.map(normAssetId).includes(videoId) && Number.isFinite(m.lineage?.frameTsSec)) secs.add(m.lineage.frameTsSec);
    }
    return secs;
  }

  /** 挂点①本体：persist 成功后 kind='video' ⇒ extractFrames。失败不挡主流程但必须可见（warn＋红登记册）。 */
  async function maybeDeriveVideoFrames(result) {
    if (!result || !result.assetId || result.cacheReplay) return null;   // 无产物/缓存重放 ⇒ 没有可派生的东西
    const m = result.manifest;
    if (!m || m.kind !== 'video') return null;                            // 挂点纪律：只 kind='video' 触发
    const videoId = normAssetId(m.id ?? result.assetId);
    deriveCounters.triggered += 1;
    try {
      const secs = await derivedFrameSeconds(videoId);
      const deps = {
        writer: typeof deriveInj.writer === 'function' ? deriveInj.writer : async ({ bytes, manifest }) => {
          const wr = await persist.persistArtifact({ bytes, manifest });
          return { assetId: wr.assetId, deduped: wr.deduped };
        },
        objectsDir: home.objects,
        tmpDir: home.temp,
        hasDerivative: (vid, sec) => normAssetId(vid) === videoId && secs.has(sec),
        inheritConsent: typeof deriveInj.inheritConsent === 'function' ? deriveInj.inheritConsent : inheritConsentFrom,
        probe: typeof deriveInj.probe === 'function' ? deriveInj.probe : probeFfmpeg,
        clock,
      };
      if (typeof deriveInj.extract === 'function') deps.extract = deriveInj.extract;
      if (typeof deriveInj.ffmpegBin === 'string') deps.ffmpegBin = deriveInj.ffmpegBin;
      const out = await extractFrames(deps, m, {
        fps: Number.isFinite(deriveInj.fps) ? deriveInj.fps : DEFAULT_FPS,
        maxFrames: Number.isInteger(deriveInj.maxFrames) && deriveInj.maxFrames > 0 ? deriveInj.maxFrames : DEFAULT_MAX_FRAMES,
        log: logLine,
      });
      deriveCounters.ok += 1;
      logLine('info', `[derive] 挂点① ${videoId}：${out.note}`);
      return out;
    } catch (e) {
      // 失败不挡 persist 主流程，但必须看得见：warn＋内核红登记册（不许静默 catch(e){}——MusicBox 病）。
      deriveCounters.failed += 1;
      const note = { at: clock(), videoAssetId: videoId, code: e?.code ?? null, message: String(e?.message ?? e), reasons: e?.reasons ?? null };
      deriveFailures.push(note);
      logLine('warn', `[derive] 挂点① 抽帧派生失败（不挡 persist 主流程，内核红登记册已记）：${videoId} ${note.code ?? ''} ${note.message}`);
      return null;
    }
  }

  // 两个 persistArtifact 暴露面共用同一包装——generate 工具线的落库路径也要触发抽帧，不是只有判据直调路径。
  const persistWithVideoDerive = async (p) => {
    const r = await persist.persistArtifact(p);
    await maybeDeriveVideoFrames(r);
    return r;
  };
  // ── 2026-12-09 W6 挂点②：L2 保脸校验（identity-gate.mjs 接线）──
  // 唯一通道纪律（§3.6）：core 只产载荷＋收分，**不自己调 VLM**——buildIdentityEvalRequest 的载荷
  // 由面板/agent 自行经图像 attachment 回灌 VLM（VLM 调用消耗会话配额，costNote 随载荷走）；
  // recordIdentityScore 收分（additive：同资产可多次评，方差靠追加序列算）；gateVerdict 门禁判读。
  // 阈值注册缝：gateVerdict 不读 config（零依赖），本 kernel 加 config 读取缝——media_config 域在册
  // 读 'identity-gate:threshold' 行；缺席 ⇒ null（不拿没阈值的判过冒充判过）。
  const identityGateDeps = { store, appendStat, clock, log: logLine };

  /** media_config 注册缝：读 'identity-gate:threshold' 行（key 约定＝`${kind}:${name}`，与 gen-prefs 行同形）。
   *  域/表/行缺席或 threshold 非有限数 ⇒ null——gateVerdict 如实报"阈值未注入"，passed:null。 */
  async function readIdentityThreshold() {
    try {
      const t = domains?.config?.table?.('entries');
      if (!t || typeof t.get !== 'function') return null;
      const rec = await t.get('identity-gate:threshold');
      const v = rec?.threshold;
      return Number.isFinite(v) ? v : null;
    } catch (e) {
      logLine('warn', `identity 阈值注册读取失败（按缺席处理 ⇒ 不冒充判过）：${e?.message || e}`);
      return null;
    }
  }
  // ── 2026-12-09 W6 挂点③：漂移上屏（thresholds.mjs driftAlertEvent 接线）──
  // driftAlertEvent 只产载荷（kind='settle'、rule='scene_drift'、载荷带 sceneId）；本缝负责落它：
  //   ① appendStat 落账（事件纪律：kind ∈ STAT_KINDS 16 项闭集、rule 承载区分 l2_eval/scene_drift、不造词）；
  //   ② log warn 上屏。场景状态机响应：**不碰 scene-engine 的 stalled→active 恢复判据**——
  //   只发事件＋log warn（G1：停摆要上屏，不许无声）。不漂移 ⇒ driftAlertEvent 回 null——如实"无告警"，不伪造。
  async function reportSceneDrift({ sceneId, rounds, sessionId = null, meta = null } = {}) {
    const payload = driftAlertEvent({ sceneId, rounds, sessionId, actor: 'core', meta });
    if (!payload) return { drifted: false, event: null, note: '无漂移或数据不足（driftAlertEvent 回 null：不伪造告警）' };
    await appendStat(payload);
    logLine('warn', `[drift] scene ${sceneId} 身份漂移告警上屏：${payload.note}`);
    return { drifted: true, event: payload };
  }
  // ── 2026-12-09 W4：场景状态机（scenes 域缺席 ⇒ null，场景面整块不注册——不假装）──
  const scenesTable = domains?.scenes?.table ? domains.scenes.table('scenes') : null;
  const sceneEngine = scenesTable
    ? createSceneEngine({ scenesTable, clock, emit: (rule, p) => appendStat({ kind: 'scene', rule, ...p }) })
    : null;
  const sceneSurface = sceneEngine ? createSceneSurface({ engine: sceneEngine }) : null;
  if (!sceneEngine) logLine('warn', 'scenes 域缺席 ⇒ media_scene 工具面不注册（不假注册）');
  // ── 2026-12-09 W6 挂点④：L3 降级链（l3-degradation.mjs 接线；Q6 默认，**默认关**）──
  // 开关读取缝（与挂点②阈值缝同手法）：media_config 域行键 `l3-degradation:enabled`、字段 `enabled`；
  // 缺席/非 true ⇒ false（默认关——开⇒链生效；关⇒降级止于「无评分评审卡」降级＝现行为，不回归）。
  // data.degradation 落点（建模选择，披露）：scene 记录 data 顶层键（additive history），不新增引擎
  // 原语、不碰 scene-engine 判据（stalled/reshoots 归 scene-engine）；读写缝直连 scenesTable。
  async function readL3Enabled() {
    try {
      const t = domains?.config?.table?.('entries');
      if (!t || typeof t.get !== 'function') return false;
      const rec = await t.get(L3_CONFIG_KEY);
      return rec?.enabled === true;   // 只有显式 true 才开；缺席/非布尔 ⇒ false（默认关，不猜）
    } catch (e) {
      logLine('warn', `L3 开关读取失败（按默认关处理 ⇒ 不冒充链生效）：${e?.message || e}`);
      return false;
    }
  }
  const l3 = createL3Degradation({
    clock, log: logLine, appendStat,
    readScene: scenesTable ? (id) => scenesTable.get(id) : null,
    writeScene: scenesTable ? (id, rec) => scenesTable.put(id, rec) : null,
    maxReshoots: DEFAULT_MAX_RESHOOTS,   // 与 scene-engine 补拍上限同源（单一事实源，不手抄数）
  });
  // M2-02 / §2.6a：refPaths TTL 清扫器（只按 refPaths 删、白名单外 EGRESS_DENIED、真删除四步）
  const refTtlSweeper = createRefTtlSweeper({ store, clock, log: logLine, appendStat, deleteFile: refDelete, faults });
  const metricsApi = createMetrics({ store, config: cfg.telemetry });
  const jobs = createJobHost(cfg.jobs);
  // P2（2026-12-07）：提交闸（配额+显存）的装配。admission 实例**晚到**（index.mjs 在 kernel
  // 创建后才装 fleet/admission）⇒ 用读取器现取，不在构造期固化。opts.admission 显式注入
  // （判据/自检用）优先；缺席时 getAdmission() 回 null ⇒ 工具线明说跳过显存闸，不假装已准入。
  let admissionRef = admission ?? null;
  const submissionGate = createSubmissionGate({
    kernel: { quota, clock, log: logLine },
    getAdmission: () => admissionRef,
    log: logLine,
  });
  // 2026-12-08 会话内轻量版：偏好库装配（media_config 域缺席/判据替身 ⇒ table=null，
  // store 内部一切操作明说跳过，不拦生成——偏好是加速件不是闸门）。
  const prefs = createPrefsStore({ table: domains.config?.table?.('entries') ?? null, clock, log: logLine });

  /** @type {Map<string,{provider:any, capabilities:any[]}>} */
  const registry = new Map();
  const jobOutput = new Map();          // jobId → {bytes:Buffer}（呈现层按 outputLimitBytes 截断）
  const serviceLogs = new Map();
  const counters = { readAt: 0, fullRead: 0, approval: 0, egressDenied: 0 };
  const approvalRequests = [];

  const kernel = {
    config: cfg, home, clock, domains, store, log: logLine, redactor,
    compute, quota, queue, persist, publishGate, gcGate, metricsApi, jobHost: jobs,
    refTtl: refTtlSweeper,
    providers: registry, jobOutput, serviceLogs, counters, fleet, egress,
    registeredKinds,
    // P2（2026-12-07）：提交闸（配额+显存准入）——工具线经 deps 消费；
    // setAdmission 供 index.mjs 在 kernel 创建后晚注入 fleet/admission（构造期没有它）。
    submissionGate,
    // 2026-12-08 会话内轻量版：偏好库（工具线经 deps 消费；缺席明说跳过）。
    prefs,
    // 2026-12-09：提示词理解档案面（config action 'promptGuides' 与系统提示词段共用；
    // 纯函数转发，不复制档案——单一事实源在 src/core/prompt-guides.mjs）。
    promptGuides: { guideFor, listGuides },
    setAdmission(a) { admissionRef = a ?? null; },
    newRunId: () => randomId('mr'),
    idemKeyFor: ({ spec, providerName, capability }) => computeIdemKey({
      spec, provider: providerName, recipeSha16: capability?.recipeSha16 ?? null,
      model: capability?.model ?? null, modelSha: capability?.modelSha ?? null, seed: spec?.render?.seed ?? null,
    }),
    normalizeSpec: (spec, ctx) => normalizeGenerationSpec(spec, { registeredKinds, ...ctx }),

    /** 点名缺席就拒 —— **不做后端偷换**（§2.10 无静默降级）。 */
    pickProvider({ spec, provider } = {}) {
      const cands = [...registry.entries()];
      if (!cands.length) {
        throw err('BAD_SPEC', '无可用 provider：注册表为空（未配置或加载失败）⇒ 不做后端偷换', {
          reasons: ['no_provider'], nextAction: '让用户打开媒体面板（左侧栏「媒体」入口）→ 服务页签 →「+ 添加服务」（面板内登记即时生效、免重启；内置类型目录选类型填地址即可，已知权重 sha256/许可可一键填入）；或改 cordis.patch.yml config.providers 白名单后重启 dsh-web',
        });
      }
      const want = provider ?? spec?.provider ?? null;
      if (want) {
        const hit = registry.get(want);
        if (!hit) {
          throw err('BAD_SPEC', `点名的 provider「${want}」未注册（已注册：${cands.map(([n]) => n).join(', ')}）⇒ 不偷换后端`, {
            reasons: [`provider_unregistered:${want}`],
          });
        }
        return { provider: hit.provider, providerName: want, capability: pickCapability(hit, spec) };
      }
      const scored = cands
        .map(([name, h]) => ({ name, provider: h.provider, capability: pickCapability(h, spec) }))
        .filter((x) => x.capability && (!spec?.kind || x.capability.kind === spec.kind));
      if (!scored.length) {
        throw err('BAD_SPEC', `没有 provider 声明 kind=${spec?.kind} 的能力 ⇒ 不降档、不偷换后端`, {
          reasons: [`capability_missing:kind=${spec?.kind}`], nextAction: '换已声明该 kind 的 provider',
        });
      }
      return { ...scored[0], providerName: scored[0].name };
    },

    registerProvider(provider, { name } = {}) {
      if (!provider || typeof provider.compile !== 'function' || typeof provider.submit !== 'function' || typeof provider.artifacts !== 'function') {
        throw err('BAD_SPEC', 'provider 必须实现 compile/submit/artifacts（§2.2；纯翻译，不出网、不碰 fs）', { reasons: ['provider_shape'] });
      }
      const key = name || provider.name;
      if (!key) throw err('BAD_SPEC', 'provider 必须有 name', { reasons: ['missing:provider.name'] });
      // artifacts() 返回面过 AssetRef 校验（§2.2；实现位 core/artifact.mjs）——只包入册副本，原对象不动。
      registry.set(key, { provider: withArtifactsGate(provider, key), capabilities: safeCaps(provider) });
      logLine('info', `provider registered：${key}`);
      return key;
    },

    /**
     * 功能 B（2026-12-07）：运行时摘除 provider（GUI「停用/删除」用）。
     * registry 是 registerProvider 的同一张表 ⇒ 摘除即时生效，不需要重启。
     * 不存在的 key 幂等返回 false（GUI 重复点删除不炸）。
     */
    unregisterProvider(name) {
      const had = registry.delete(String(name ?? ''));
      if (had) logLine('info', `provider unregistered：${name}`);
      return had;
    },

    /**
     * 功能 B：运行时删除模型登记（GUI「删除」用；persist④ 的对账表同步减员）。
     * 按语义键（sha256 或 modelSha）删；不存在幂等返回 false。
     */
    async removeModel(key) {
      const k = String(key ?? '');
      const t = store.modelsTable();
      const had = await t.delete(k);
      if (had) logLine('info', `model unregistered：${k}`);
      return !!had;
    },

    /** ProviderCtx（§2.2）：provider 拿不到裸 fetch/fs，只能经这里给的受控面。 */
    makeProviderCtx({ runId, sessionId, authRef = null, signal } = {}) {
      if (!kernel.egress?.http) {
        counters.egressDenied++;
        throw err('EGRESS_DENIED', '出网唯一出口（lib/egress.js，M0-07）未注入 ⇒ 拒绝任何网络访问（不 fallback 到裸 fetch）', {
          reasons: ['egress_not_injected'],
        });
      }
      const http = (req) => kernel.egress.http({ ...req, runId, traceId: runId });
      http.download = (req) => kernel.egress.download({ ...req, runId, traceId: runId });
      http.sseOpen = (req) => kernel.egress.sseOpen({ ...req, runId, traceId: runId });
      http.cancel = (id, reason) => kernel.egress.cancel(id, reason);
      // multipart（worker 通道 M0-15 既有能力）：/upload/image 这类上传口走这里——出网唯一
      // 出口、同一条 allowlist/审计口径；不接 ⇒ provider 要上传就只好裸 fetch（纪律不允许）。
      if (typeof kernel.egress.multipart === 'function') {
        http.multipart = (req) => kernel.egress.multipart({ ...req, runId, traceId: runId });
      }
      // refAssets 字节取回：资产库是唯一来源（内容寻址对象），provider 不自己读任意路径。
      // 缺席/形状不合/库没有 ⇒ null（调用方响亮拒，不拿占位字节冒充 ref）。
      function readAsset(id) {
        // 2026-12-11 修复（用户 svg 提交被 MODEL_MISSING 拒）：UI/资产库给的 id 是横杠形
        // sha256-<hex>（media_asset list 的 assetId 即此形），磁盘对象文件名是冒号形 ⇒
        // 先归一再拼路径（与 tools/index.mjs colonIdOf 同口径），两形都认。
        const sid = typeof id === 'string' && id.startsWith('sha256-') ? `sha256:${id.slice(7)}` : id;
        if (typeof sid !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(sid)) return null;
        const p = path.join(home.objects, sid.slice(7, 9), sid);
        if (!fs.existsSync(p)) return null;
        return fs.readFileSync(p);
      }
      return {
        runId: runId || kernel.newRunId(), sessionId: sessionId || 'ses',
        signal: signal || new AbortController().signal,
        tempDir: home.temp,
        readAsset,
        // readTemp：产物只在 tempDir 里流动（provider 不自己 fs.readFile 任意路径）。
        // 语义与验收替身（accept-impl/tools.mjs:236）一致：tempDir 之外禁读（BAD_SPEC）、
        // 不存在回 null、在域内回 Buffer。worker 通道的 download 落盘在 tempDir，
        // provider 经这里取字节交 persist（core 实测的唯一依据）。2026-12-06 活体探针实证缺口。
        readTemp(p) {
          if (!p || !fs.existsSync(p)) return null;
          const rel = path.relative(home.temp, p);
          if (rel.startsWith('..')) throw err('BAD_SPEC', `tempDir 之外禁读：${p}`, { reasons: ['read_temp_outside'] });
          return fs.readFileSync(p);
        },
        log: (level, text) => logLine(level, `[provider] ${text}`),
        http, authRef, clock,
        secrets: { async resolve(ref) { return kernel.egress.authAcquire ? (await kernel.egress.authAcquire(ref)).headerValue : null; } },
      };
    },

    /** 花钱/出网/删模型/起服务的确认票。**没得问就一律拒**（fail-closed，不静默放行）。 */
    async requestApproval(actions, meta = {}) {
      if (!approval || typeof approval.decide !== 'function') {
        throw err('EGRESS_DENIED', `需要确认票（${actions.join('｜')}）但未注入 ctx.approval ⇒ 一律拒绝`, { reasons: ['approval_not_injected'] });
      }
      const ticket = { actions, meta, at: clock(), requestedAt: clock() };
      approvalRequests.push(ticket);
      counters.approval++;
      const ok = await approval.decide(ticket);
      if (!ok) throw err('EGRESS_DENIED', `审批未通过（${actions.join('｜')}）⇒ 未发出任何请求、provider 未被调用`, { reasons: ['approval_denied'], actions });
      return true;
    },

    /** core 自算块装配（provider 只交 reported + lineageBits + evidenceBits）。 */
    assembleManifest({ spec, bits, run, measured, providerName, capability, usage } = {}) {
      // 实测块是 core 的义务，但**测量是异步的**（探针 = 起子进程），而调用方（工具线/卡片按钮）
      // 是同步拿 manifest 的 ⇒ 这里只透传调用方给的实测值，真正的现场测量落在 `persistArtifact`
      // 的 ②b 步（那里是 async，且是落库前最后一道，谁都绕不过）。
      const measuredResolved = measured || {};
      const providerNameResolved = providerName ?? run?.provider ?? bits?.provider ?? null;
      const compliance = complianceResolver
        ? complianceResolver({ spec, run, providerName: providerNameResolved, capability, bits }) || {}
        : { consent: null };
      return assembleAssetManifest({
        spec, bits, run, measured: measuredResolved || {}, notes: measuredResolved?.notes || [],
        usage: {
          gpuMs: usage?.gpuMs ?? run?.estimate?.gpuMs ?? null,
          queueWaitMs: usage?.queueWaitMs ?? run?.estimate?.queueWaitMs ?? null,
          vramMs: usage?.vramMs ?? run?.estimate?.vramMs ?? null,
          vramPeakMiB: usage?.vramPeakMiB ?? run?.estimate?.peakMiB ?? run?.estimate?.vramPeakMiB ?? null,
        },
        compliance,
        cache: bits?.cache ?? null,
      });
    },
    cacheEvidenceFor: ({ a } = {}) => a?.cache ?? null,

    persistArtifact: (p) => persistWithVideoDerive(p),   // M0-16 落库闸门＋W6 挂点①（video persist 成功 ⇒ 抽帧派生，见上方接线块）
    publish: (p) => publishGate.publish(p),
    gc: (p) => gcGate.gc(p),
    usedBy: (id) => gcGate.usedBy(id),
    writeDerivatives: (id, p) => gcGate.writeDerivatives(id, p),
    appendStat: (body) => appendStat(body),
    reconcileRuns: (p) => queue.reconcileRuns(p),
    metrics: () => metricsApi.metrics(),
    exportEvents: (p) => metricsApi.exportEvents(p),
    recomputeAgg: () => recomputeAgg(store),
    classifyAttribution: (p) => classifyAttribution(p),
    reportCard: (p) => metricsApi.reportCard(p),

    // ── 判据/自检辅助 ────────────────────────────────────────────────────
    // key 的 path-safe 归一收口在 storage-adapter.mjs 的 wrapTable（真宿主路径），这里保持语义键原样。
    seedModels(list = []) { return seedAll(() => store.modelsTable(), list, (x) => x.sha256 || x.modelSha); },
    seedServices(list = []) { return seedAll(() => store.servicesTable(), list, (x) => x.id); },
    jobSeed(jobId, text) { jobOutput.set(jobId, { bytes: Buffer.from(String(text), 'utf8') }); return jobId; },
    serviceLogAppend(serviceId, text) {
      const cur = serviceLogs.get(serviceId)?.bytes ?? Buffer.alloc(0);
      serviceLogs.set(serviceId, { bytes: Buffer.concat([cur, Buffer.from(String(text), 'utf8')]) });
    },
    counters: () => ({ ...counters }),
    approvalRequests: () => approvalRequests,
    /** 系统提示词慢变段：provider 能力协商结果（注册表空就明说空，不渲染成"没有可用节点"）。 */
    /**
     * worker 帧里的 `err.code` 进 run 的唯一入口（IPC 映射归 core：只有写 failure 的人决定词怎么选）。
     * 映成 `null` 的码（DNS/BAD_RESPONSE/MAX_BYTES_EXCEEDED/HASH_MISMATCH/ABORTED）也**必须有去处**：
     * 分别落 egress 事件 / truth.mismatch / cancel 事件，落不下就抛 —— 见 ipc_failure_map.mjs 的机判。
     */
    recordIpcError(p = {}) {
      const acked = [];                                   // 交给账本且 appendStat 已 resolve 的条（批量表的可见性兜底）
      return recordIpcOccurrence({
        ...p,
        acked,
        appendStat: async (body) => { await appendStat(body); acked.push(body); },
        updateRun: (runId, patch) => queue.updateRun(runId, patch),
        stampTruth: async (runId, note) => {
          const cur = await queue.getRun(runId);
          if (!cur) throw err('BAD_SPEC', `run ${runId} 不存在，IPC 事实无处可落`, { reasons: ['run_missing'] });
          const truth = { ...(cur.truth || {}), mismatch: [...new Set([...(cur.truth?.mismatch || []), note])] };
          return queue.updateRun(runId, { truth });
        },
        markAttempt: async (runId, ipcCode) => {
          const cur = await queue.getRun(runId);
          // run 还没落账（如提交前就炸的 IPC 错）⇒ 只跳过 attempts 这一处，**egress 事件照落**，
          // 可观测性靠 stats 保住；这里抛错会让整次入账失败，那才是真的"worker 报过错、账本很干净"。
          if (!cur) return null;
          const attempts = [...((cur?.attempts) || [])];
          attempts.push({ at: clock(), lastError: `IPC ${ipcCode}`, stage: runFailureFor(ipcCode).stage });
          return queue.updateRun(runId, { attempts });
        },
        runSnapshot: () => queue.getRun(p.runId),
        // 复核"写了 ≠ 落进了账本"：把真事件表交给机判（appendStat 被吞/表没接上时这里就红）
        eventsSnapshot: () => {
          // 复核"写了 ≠ 落进了账本"：把**真事件表**交给机判（appendStat 被吞、表没接上时这里就红）
          try { const t = store.eventsTable(); return typeof t?.entries === 'function' ? t.entries() : undefined; } catch { return undefined; }
        },
      });
    },
    assertIpcObserved: (ipcCode, ledger) => assertObserved(ipcCode, ledger),
    /** 入账失败的降级记录（"有一条 IPC 账没记上"必须看得见，不许静悄悄）。 */
    ipcIngestNotes: () => TAKE_NOTES(kernel),
    /** 编排方拿 worker 通道时套这层：每个出口的 IPC 错先过唯一入账口再原样抛（见 ipc_ingest.mjs）。 */
    wrapWorkerChannel(channel, o = {}) { return WRAP(kernel, channel, o); },
    ingestWorkerError: (err, ctx, o = {}) => INGEST(err, ctx, o),
    capabilitiesPrompt() {
      if (!registry.size) return '媒体能力：当前没有已启用的 provider（注册表为空）。`media_generate` 会直接返回 BAD_SPEC，不会改用其它后端。配置（二选一）：① GUI 免重启——左侧栏「媒体」→ 服务页签「+ 添加服务」（模型在「模型」页签「+ 登记模型」）：内置类型目录（ComfyUI 图像/视频生成/ACE-Step 音乐/Kokoro 语音），填服务地址即连本机或远程已有服务，已知权重的 sha256/许可可从目录一键填入；② cordis.patch.yml config.providers 白名单（改后需重启 dsh-web）。配置好后本节能力矩阵自动填充。';
      const lines = [];
      for (const [name, h] of registry) {
        for (const c of safeCaps(h.provider)) {
          // 2026-12-09：能力行尾挂提示词风格 token（首次提示词扩写按此分流；
          // 完整 guidance 走 config{action:'promptGuides'}，token 纪律：全文不进常驻提示词）。
          // 2026-12-09 r2v：按模式参考图上限随行如实带（h3 i2v:1,r2v:9）——标量 maxRefs
          // 是单图基线口径，agent 不该拿它猜 r2v 上限；与客户端多选上限同源。
          const mrm = c.maxRefsByMode && typeof c.maxRefsByMode === 'object'
            ? Object.entries(c.maxRefsByMode).map(([m, n]) => `${m}:${n}`).join(',') : '';
          lines.push(`- ${name} · ${c.kind}/${c.model}：modes=${(c.modes || []).join('|') || 'n/a'}，maxRefs=${c.maxRefs ?? 0}${mrm ? `，maxRefsByMode=${mrm}` : ''}，maxVariants=${c.maxVariants ?? 1}，watch=${c.watch || 'none'}，cancel=${(c.cancelModes || []).join('|') || 'hard(默认)'}，vram=${c.vramProfile ? `${c.vramProfile.peakMiB}MiB/${c.vramProfile.wallMs ?? '?'}ms` : '未观测'}，${promptStyleToken({ provider: name, model: c.model ?? null, kind: c.kind ?? null })}`);
        }
      }
      const [dev] = compute.snapshot();
      lines.push(`- 显存准入：${dev.admission}${dev.admission === 'observed' ? `（${dev.mode}，free=${dev.vramFreeMiB}MiB）` : '（退化串行，不猜数）'}`);
      return lines.join('\n');
    },
    /**
     * 结构化能力清单（功能 B+，2026-12-07）：注册表是能力真值源——GUI 创作页
     * 的 kind/provider 下拉从这里派生，不再在客户端写死类型清单。GUI 保存
     * provider 后当场重注册 ⇒ 这里立即反映，免重启。
     */
    providerCapabilities() {
      const out = [];
      for (const [name, h] of registry) {
        for (const c of safeCaps(h.provider)) {
          // declaredParams 随能力下发（2026-12-07）：创作面板的模型下拉只在
          // provider 声明了 'model' 键时才出现（providerParams.model 逃生舱的
          // 声明闸在工具线，未声明的键会被 BAD_SPEC 拒——面板不替它蒙混）。
          out.push({
            provider: name, kind: c.kind ?? null, model: c.model ?? null,
            modes: Array.isArray(c.modes) ? c.modes : [],
            declaredParams: Array.isArray(c.declaredParams) ? [...c.declaredParams] : [],
            // 2026-12-08 矩阵补足：配方清单/参考图上限/配方→模式映射随能力下发——
            // 创作面板的配方下拉与参考图配方自动切换读同源数据，不再空转。
            recipes: Array.isArray(c.recipes) ? [...c.recipes] : [],
            maxRefs: c.maxRefs ?? 0,
            // 2026-12-09 r2v 教训：按模式参考图上限必须随能力下发——客户端读
            // curCap.maxRefsByMode.r2v 当 r2v 多选上限，投影漏发 ⇒ 客户端兜底 1 ⇒
            // 九张多选退化成单选（provider 声明了、客户端读不到＝另一种静默丢）。
            maxRefsByMode: c.maxRefsByMode && typeof c.maxRefsByMode === 'object' ? { ...c.maxRefsByMode } : {},
            recipeModes: c.recipeModes && typeof c.recipeModes === 'object' ? { ...c.recipeModes } : {},
            // 批次 D（2026-12-08 UX）：显存档案随能力下发——创作页的提交前预估
            // （耗时/显存峰值）读它；provider 没报 ⇒ null（面板显"未观测"，不猜数）。
            vramProfile: c.vramProfile && typeof c.vramProfile === 'object' ? { ...c.vramProfile } : null,
          });
        }
      }
      return out;
    },
    // **同一个函数引用**（不是复制品）：判据/宿主读到的四工具声明就是工具线那份；
    // 谁再抄一份定义，下面的同一性守卫会在 import 期判红 `duplicate_tools_definition`。
    tools: TOOL_SURFACE.toolDefinitions,
  };

  // 工具与 Host 方法（同一个实现体，两个调用者）
  // ── 工具面装配：core 只当 DI 供体，编排/闸门/schema 全在工具线（缺项它们自己 DEPENDENCY_MISSING，
  //    不许 core 这边兜底 —— 静默兜底就是"另一种静默降级"）────────────────
  // ── 账本先行的 DI 供体（§2.5：`media_runs`/`media_stats` 才是事实，`ctx.jobs` 只是索引）──
  // 工具线要求 core 交出这些写入口（它不内置兜底实现）：提交**之前**必须有一条 queued run 落账，
  // 否则掉电/崩溃后 boot 找不到在途 run。状态推进仍由账本的状态机裁决，这里只是转调。
  const definedOnly = (o = {}) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null));
  // 账本单写者（lead 裁）：core 只补自己那部分上下文，落库一律交给账本；账本没接上时由 queue 响亮退回自家路径。
  const L = store?.ledgers && typeof store.ledgers.putRun === 'function' ? store.ledgers : null;
  const recordRun = (row = {}) => queue.recordRun(row);
  const markRun = (runId, state, patch = {}) =>
    L && typeof L.transition === 'function' ? L.transition(runId, state, definedOnly(patch)) : queue.updateRun(runId, { ...definedOnly(patch), state });
  const attachExternalId = (runId, externalId, kind = 'request_id') =>
    L && typeof L.attachExternalId === 'function'
      ? L.attachExternalId(runId, externalId, EXTERNAL_ID_KINDS.includes(kind) ? kind : 'request_id')
      : queue.updateRun(runId, { externalId, externalIdKind: EXTERNAL_ID_KINDS.includes(kind) ? kind : 'request_id' });
  // `usage` 的 per-field 来源是账本契约（`runs_ledger.mjs:122` 会判 `missing:usage.source.<f>` /
  // `bad_enum` / `inconsistent:usage.<f> 有值但 source=null`）⇒ 第三个参数必须透传。
  // 调用方没声明来源时按 **`reported`** 记账：这些数字来自 provider 的 submit 应答，是"它自报"，
  // core 自己实测出来的量才配 `measured`（探针在 persist/admission 那条路上），不许顺手冒充实测。
  const recordUsage = (runId, usage = {}, usageSource = null) => {
    const u = definedOnly(usage);
    const src = { ...definedOnly(usageSource || {}) };
    for (const f of Object.keys(u)) if (u[f] != null && src[f] == null) src[f] = 'reported';
    const merged = { ...u, source: src };
    return L && typeof L.recordUsage === 'function'
      ? L.recordUsage(runId, u, src)
      : queue.updateRun(runId, { usage: merged });
  };
  // refPaths 登记（§2.6a）：第三个参数必须透传给账本 —— `expiresAt` 由账本按 `ttlMs` 算
  // （真人 uploads 72 h 走 `VOICEPRINT_REF_TTL_MS`；工具线的 temp 产物 ref 自带 15 min）。
  // 吞掉这个参数＝所有登记都是 expiresAt:null（无期限），TTL 清扫器就永远扫不到 —— 曾真发生过。
  const registerRefPaths = (runId, paths = [], o = {}) =>
    L && typeof L.registerRefPaths === 'function'
      ? L.registerRefPaths(runId, Array.isArray(paths) ? paths : [], o)
      : queue.updateRun(runId, { refPaths: Array.isArray(paths) ? paths : [] });

  /**
   * 服务起停：core 只做**派发与记账**，真正的进程托管在 fleet/providers 线。
   * 没注入 fleet ⇒ 明确拒（`controlled:false` + 日志 error），**不假装已起停**；
   * Windows Job Object 的整组包含至今未实测（工具线也标 `containment:'unverified'`），
   * POSIX 整组托管要等 fleet 落地才能说"已实现"。
   */
  const controlService = async ({ action, service, reason = null, caller = 'tool' } = {}) => {
    const svcT = store.servicesTable();
    const rows = (await svcT.entries()).map(([, x]) => x);
    const target = rows.find((x) => x.id === service || x.service === service || x.provider === service) || null;
    if (!['start', 'stop', 'restart'].includes(action)) {
      throw err('BAD_SPEC', `media_service 未知起停动作 ${JSON.stringify(action)}（只认 start/stop/restart）`, { reasons: ['bad_enum:action'] });
    }
    if (!kernel.fleet || typeof kernel.fleet[action] !== 'function') {
      logLine('error', `media_service ${action}：fleet 未注入 ⇒ 拒绝执行（不假装已起停；service=${service ?? 'null'}）`);
      return {
        tool: 'media_service', action, ok: false, controlled: false,
        service: target?.id ?? service ?? null, running: !!target?.running,
        deferred: 'fleet/providers 线未注入：POSIX 整组托管未接线、Windows Job Object 未实测 ⇒ 显式拒，不返回假成功',
        reason, caller,
      };
    }
    const r = await kernel.fleet[action]({ service, target, reason, caller });
    if (target) await svcT.put(target.id, { ...target, running: action === 'stop' ? false : true, updatedAt: clock() });
    return { tool: 'media_service', action, ok: true, service: target?.id ?? service ?? null, ...r };
  };

  // **活视图**：判据/宿主常在 kernel 构造之后才 `registerProvider`，快照 Map 会永远空 ⇒
  // "没有注册任何 provider" 的假 DEPENDENCY_MISSING。这里给一个 `instanceof Map` 的读视图，
  // 每次 entries/get/has 都现取 registry（工具线的 selectProvider 只吃这三个面）。
  const entryList = () => [...registry].map(([k, v]) => [k, v.provider]);
  const providerMap = Object.assign(new Map(), {
    entries: () => entryList(),
    keys: () => [...registry].map(([k]) => k),
    values: () => [...registry].map(([, v]) => v.provider),
    get: (name) => registry.get(name)?.provider ?? [...registry].find(([, v]) => v.provider?.name === name)?.[1]?.provider,
    has: (name) => registry.has(name) || [...registry].some(([, v]) => v.provider?.name === name),
    // `size` 是 Map 的只读 getter，不能覆盖；工具线只吃 entries/get/has（已核）。
  });
  const toolSurface = TOOL_SURFACE.createToolSurface({
    providers: providerMap,
    approval,                                                  // {request|decide}：确认票的人工通道（真宿主＝ctx.approval）
    persistArtifact: (o) => persistWithVideoDerive(o),   // M0-16 落库闸门＋W6 挂点①（generate 工具线的视频落库同享抽帧派生包装）
    publish: (o) => publishGate.publish(o),                    // M0-17 发布闸门
    gc: (o) => gcGate.gc(o),                                   // M0-18 四步回收
    // 批次 G 修订（2026-12-08，并行会话文件最小改动+披露）：objectsDir 注入——
    // asset{list} 对无 createdAt 的老资产兜底读对象文件 mtime（真观测不编）。
    objectsDir: home.objects,
    tables: {
      manifests: store.manifestsTable(), bySession: store.bySessionTable(), deleted: store.deletedTable(),
      runs: store.runsTable(), services: store.servicesTable(), models: store.modelsTable(), events: store.eventsTable(),
      // 2026-12-09 W1：双索引表＋role 词表（asset{list} 索引路径；缺席⇒工具层不校验词表，manifests 真相兜底）。
      byRole: store.byRoleTable(), byScene: store.bySceneTable(), assetRoleValues: ROLE_VALUES,
    },
    appendStat,
    assembleManifest: (o) => kernel.assembleManifest(o),
    makeProviderCtx: (o) => kernel.makeProviderCtx(o),
    cancelRun: (o) => queue.cancelRun(o),
    withTimeout: (o) => queue.withTimeout(o),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),   // queued 型轮询间隔（tools 侧缺省 setTimeout，判据可注入快表）
    // 账本先行（§2.5）与 service 起停：工具线要求 core 提供写入口，缺一项它自己 DEPENDENCY_MISSING
    recordRun, putRun: recordRun, markRun, attachExternalId, recordUsage, registerRefPaths,
    getRun: (id) => queue.getRun(id), controlService,
    // P2（2026-12-07）：提交闸（配额+显存准入）经 deps 注入工具线（generate 在账本落行前调一次）。
    // 判据/替身装配（accept-impl/tools.mjs）不给 ⇒ 工具线 requireDep 明说缺件，不静默跳过。
    admissionGate: submissionGate.admissionGate,
    chargeQuota: submissionGate.chargeSuccess,
    markQuotaIdle: submissionGate.markIdle,
    releaseGrant: submissionGate.releaseGrant,
    // 2026-12-08 会话内轻量版：偏好库经 deps 注入工具线（generate 补齐/回写各一次）。
    // **可选件**：工具线不用 requireDep（与 admissionGate 不同）——缺席明说跳过，不拦生成。
    prefs,
    // P2（2026-12-07）：media_service 的 fleet 只读面（probe/logs/status-live）。
    // **调用时现取 kernel.fleet**（index.mjs 在 kernel 创建后才注入 ⇒ 构造期固化会永远 null）。
    // fleet 缺席 ⇒ 三个函数都不存在 ⇒ 工具线明说 deferred/跳过（不假装探过、不返回空串冒充）。
    get fleetProbe() { return kernel.fleet?.probe ? (candidate) => kernel.fleet.probe(candidate) : undefined; },
    get fleetLogs() { return kernel.fleet?.logs ? (name, q) => kernel.fleet.logs(name, q) : undefined; },
    get controlServiceLive() { return kernel.fleet?.status ? (o) => kernel.fleet.status(o.service, { live: true }) : undefined; },
    owner: config?.owner ?? 'dsh-local', scene: config?.scene ?? null, workspace: home?.workspace ?? null,
    // 2026-12-09 用户裁决「本地全部免票」：loopback 端点免人工确认票（缺省 false＝维持原行为）。
    exemptLocal: config?.exemptLocal === true,
    tickets: kernel.tickets ?? undefined,
    clock, log: logLine, tempDir: home?.temp ?? null, crypto,
    // M2-02 接线①：声纹参考 refPaths 的 TTL（真人 uploads 72h）。经 deps 注入而非 tools import core，
    // 保住 kernel→tools 的单向依赖；缺省时工具线自兜 72h（见 tools/index.mjs 登记点）。
    voiceprintRefTtlMs: VOICEPRINT_REF_TTL_MS,
  });
  kernel.toolSurface = toolSurface;
  kernel.sceneEngine = sceneEngine;   // 装配层（index.mjs）据此挂 remote.scene 缝
  kernel.sceneSurface = sceneSurface;
  kernel.assetIndex = assetIndex;
  // ── 2026-12-09 W6：三挂点的消费/可见面（实现都在上方接线块；这里只暴露）──
  // 挂点①可见面：计数＋内核红登记册（判据/自检/面板读取面；文件册归 w7-suite 不跨界写）。
  kernel.videoDerive = {
    counters: () => ({ ...deriveCounters }),
    failures: () => deriveFailures.map((f) => ({ ...f })),
  };
  // 挂点②消费面（锚点固化/评审卡后由面板/agent 取用）：buildRequest 产载荷（经图像 attachment
  // 自行回灌 VLM，§3.6 唯一通道——core 不出网）；recordScore 收分；verdict 门禁判读
  // （显式 thresholdOverride 优先，未给读 media_config 注册缝，都缺席 ⇒ null 不冒充判过）。
  kernel.identityEval = {
    v: L2_REQUEST_VERSION,
    buildRequest: (p) => buildIdentityEvalRequest(p),
    recordScore: (assetId, p) => recordIdentityScore(identityGateDeps, assetId, p),
    readThreshold: readIdentityThreshold,
    verdict: async (assetId, thresholdOverride) => {
      const override = thresholdOverride !== undefined ? thresholdOverride : await readIdentityThreshold();
      return gateVerdict({ store, clock }, assetId, override ?? null);
    },
  };
  // 挂点③消费面：漂移上报缝（产载荷由 thresholds 管，落账＋上屏由本缝管；不碰 scene-engine 判据）。
  kernel.reportSceneDrift = reportSceneDrift;
  // 挂点④消费面：L3 降级链（Q6 默认，默认关）。enabled＝开关读取缝；plan＝链推进纯判读；
  // swapAnnotation＝swap 血缘补丁（lineage.method='swap'＋truth.degradation＋notice）；
  // degrade＝记一次降级（关⇒enabled:false 人话回执、零副作用——现行为不回归；开⇒落 stats＋data.degradation）。
  kernel.l3Degradation = {
    v: 'l3-v1',
    chain: L3_CHAIN, rule: L3_RULE, swapMethod: L3_SWAP_METHOD, configKey: L3_CONFIG_KEY,
    enabled: readL3Enabled,
    plan: (p) => planDegradation(p),
    swapAnnotation: (p) => swapManifestPatch(p),
    degrade: async (p) => {
      if (!(await readL3Enabled())) {
        logLine('info', `[l3] ${p?.sceneId ?? '(无 sceneId)'} 降级请求被开关拦下：${L3_OFF_NOTE}`);
        return { enabled: false, degraded: false, action: 'none', note: L3_OFF_NOTE };
      }
      const r = await l3.degrade(p);
      return { enabled: true, degraded: true, ...r };
    },
  };
  // 登记口对外露一份（宿主/自检要用；与工具线吃的是**同一个函数引用**）
  kernel.registerRefPaths = registerRefPaths;
  kernel.HOST = toolSurface.hostMethods();
  kernel.hostMethods = toolSurface.hostMethods;
  // 2026-12-09 W4：media_scene 的 Host 方法并入同一暴露面（双射纪律：工具定义
  // hostMethod 集 == Host 方法集，含 scene）。sceneSurface 由 kernel 创建
  // （kernel→tools 单向依赖不破；tools 线不 import kernel）。scenes 域缺席 ⇒ 不并（不假注册）。
  if (sceneSurface) {
    kernel.HOST = Object.freeze({ ...toolSurface.hostMethods(), scene: sceneSurface.scene });
    kernel.hostMethods = () => kernel.HOST;
  }
  kernel.callHost = (name, args, caller, exec) => (name === 'scene' && sceneSurface
    ? sceneSurface.scene(args ?? {})
    : toolSurface.callHost(name, args, caller, exec));
  kernel.tickets = toolSurface.tickets;
  kernel.jobSeed = (id, text) => toolSurface.jobSeed(id, text);
  kernel.jobOutputStats = () => toolSurface.jobOutputStats();
  kernel.counters = () => ({ ...counters, ...toolSurface.counters() });
  /** 同一性守卫：工具定义只能有一份，家在 `src/tools/index.mjs`（与字段表/词表同一手法）。 */
  if (kernel.tools !== TOOL_SURFACE.toolDefinitions) {
    throw err('DEPENDENCY_MISSING', '工具面出现第二份定义（core 侧不许自带 TOOL_DEFS）——唯一之家是 src/tools/index.mjs', {
      reasons: ['duplicate_tools_definition'], nextAction: '删掉 core 里的工具定义，改 import ../tools/index.mjs',
    });
  }

  // ── provider 注入（数组 / `{name: provider}` 映射 / Map 三种形态都吃；判据传的是映射）──
  for (const [name, p] of normalizeProviderInput(providers)) {
    try { kernel.registerProvider(p, { name }); } catch (e) { logLine('warn', `provider 加载失败：${e?.message || e}`); }
  }
  return kernel;
}

/** provider 注入面同时接受数组、`{name: provider}` 映射与 Map（判据传的是映射）。 */
function normalizeProviderInput(providers) {
  if (!providers) return [];
  if (Array.isArray(providers)) return providers.map((p) => [p?.name, p]);
  if (providers instanceof Map) return [...providers.entries()];
  if (typeof providers === 'object') return Object.entries(providers);
  return [];
}

function pickCapability(holder, spec) {
  const caps = safeCaps(holder.provider);
  if (!caps.length) return null;
  return caps.find((c) => !spec?.kind || c.kind === spec.kind) || caps[0];
}
function safeCaps(provider) {
  try { return Array.isArray(provider?.capabilities?.()) ? provider.capabilities() : []; } catch { return []; }
}
async function seedAll(table, list, keyOf) {
  const t = table();
  for (const x of list || []) await t.put(keyOf(x), x);
  return list.length;
}
function mergeDefaults(base, over) {
  const out = { ...base };
  for (const [k, v] of Object.entries(over || {})) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) ? { ...(base[k] || {}), ...v } : v;
  }
  return out;
}

export { createStore, recomputeAgg, M0_REGISTERED_KINDS, stableStringify, VOICEPRINT_REF_TTL_MS, PURGE_RULES };
export { TOOL_SURFACE };
