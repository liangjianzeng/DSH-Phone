// 视频生成 provider（M3 · 本机 ComfyUI 的 h3 / LTX-2.5 两条链 · §2.2 契约 / §3.9 配方层 / §3.10 诚实产物）
// ────────────────────────────────────────────────────────────────────────────
// 与 `providers/comfyui/provider.mjs`（图像线）同引擎、同出网纪律，但**不是**它的子类：
// 视频侧有自己的配方注册表（video-gen/recipe.mjs）、自己的网格/像素预算（video-gen/grid.mjs）、
// 自己的分镜编排面（compileShots/shotChainFields）与 ffmpeg 门（composeProbe）。复用 comfyui 的
// json-canonical / egress-policy / observation / recipe-lock 是因为它们描述的是 **ComfyUI 引擎**
// 的事实（同一个 :8188），不是图像配方的事实 —— 判据（m3_video contract 案）也这么复用。
//
// 五条不可让步的形状（继承图像线 + 视频侧新增）：
//  ① **零 fetch / 零 node:http / 零自管 socket**：一切出网走注入的 `ctx.http`（worker 通道），
//     并在它前面过 `egress-policy`（唯一出网口 = 唯一策略点）。拿不到 `ctx.http` 就是 EGRESS_DENIED。
//  ② **origin 锁**：本 provider 只对着 `baseUrl`（默认回环 :8188）说话。**绝不**把请求发往别的
//     origin —— vLLM(:8090)/ACE-Step(:8900) 是**红线**，guard() 里硬拒非 baseUrl 的绝对 URL。
//  ③ **三重锁在发出 POST 之前跑完**：recipeSha16 + comfyCommit + customNodeVersions 任一不符 ⇒
//     `RECIPE_DRIFT`，`__trace.submits` 保持 0。绝不"降个档先跑一条看看"。
//  ④ **诚实产物 / 诚实观测**：`execution_cached` 全覆盖 ⇒ 上报 cacheReplay，落库闸门在 core；
//     单模型显存增量**不可观测**（GB10 NVML 掉线）⇒ vramProfile 的 peakMiB/warmMs 恒 null，
//     wallMs 是 ComfyUI 官方日志计时 ⇒ measured，可进 estimate。未观测的量报 null，不报 0。
//  ⑤ **缺 ffmpeg 不冒充成片**：composeProbe 真编一段才算"在"；没配路径/编不出来 ⇒ COMPOSE_NO_FFMPEG
//     且产物数 0，绝不拿占位 mp4 冒充（Day 9-10 门禁）。
//
// Windows 托管**未实测**：本 provider 不拉起 ComfyUI（fleet 的活），不涉及 Job Object。
'use strict';

import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { perr, requireHttp, assertDeclaredParams, peerFaultCode, peerContractCode, pickModel, lineageBits } from '../common.mjs';
import {
  videoRecipeFor, videoRecipeBits, listVideoRecipes,
  H3_ARG_BINDINGS, LTX_ARG_BINDINGS, H3_FLOAT_BINDINGS, LTX_FLOAT_BINDINGS,
  H3_FLOAT_LITERALS, LTX_FLOAT_LITERALS, DEFAULT_RESOLUTION, H3_R2V_MAX_REFS,
} from './recipe.mjs';
import { recipeSha16, structureSha16Of, pyfloat, pyJsonStringify, isPyfloat } from '../comfyui/json-canonical.mjs';
import { assertRecipeLock, graphOf } from '../comfyui/recipe.mjs';
import { parseHistory, classifyFailure, normalizeJob, deriveTiming, outputOnlyNodeIds, errorText } from '../comfyui/observation.mjs';
import { assertEgressAllowed } from '../comfyui/egress-policy.mjs';
import { snapResolution, h3FramesDown, ltxLengthDown, framesForDuration, deriveAspectDims } from './grid.mjs';

/**
 * i2v 首帧原图比例派生（2026-12-08 用户裁决）：width/height 未给且有 ref ⇒ 按参考图
 * manifest 实测 dims 保比例派生（deriveAspectDims）。
 * @param {object} spec                      含 refAssets/providerParams 的 spec（不原地改，返回新对象）
 * @param {(assetId:string)=>Promise<object|null>} readManifest  资产库 manifest 读取器
 * @returns {Promise<{spec:object, derived?:{width:number,height:number,srcW:number,srcH:number}}|null>}
 *          null ⇒ 无需派生（width/height 已显式给）；ref 不在库/实测 dims 缺 ⇒ 响亮拒（不编数）
 */
export async function resolveAspectDims(spec, readManifest) {
  const pp = spec?.providerParams;
  const refs = Array.isArray(spec?.refAssets) ? spec.refAssets : [];
  if (!pp || !refs.length) return null;
  if (pp.width != null || pp.height != null) return null; // 显式给过 ⇒ 尊重用户，不派生
  const refId = refs[0]?.assetId;
  if (typeof readManifest !== 'function') throw perrVideo('DEPENDENCY_MISSING', 'resolveAspectDims 需要 readManifest（资产库 manifest 读取器）⇒ 拒派生');
  const m = await readManifest(refId);
  const rec = m?.record ?? m;
  if (!rec || !Number.isFinite(rec.width) || !Number.isFinite(rec.height) || rec.width <= 0 || rec.height <= 0) {
    throw perrVideo('BAD_SPEC', `i2v 参考图 ${refId || '(空)'} 不在资产库或无实测 dims ⇒ 显式给 providerParams.width/height，或先回填参考图实测；不编数`);
  }
  const d = deriveAspectDims(rec.width, rec.height);
  if (!d) throw perrVideo('BAD_SPEC', `参考图 dims ${rec.width}×${rec.height} 派生失败 ⇒ 不编数`);
  return { spec: { ...spec, providerParams: { ...pp, width: d.width, height: d.height } }, derived: { width: d.width, height: d.height, srcW: rec.width, srcH: rec.height } };
}

export const PROVIDER_NAME = 'video';
/** 两条链的模型标识（能力矩阵里分开列；配方选型见 video-gen/recipe.mjs）。 */
export const MODEL_LABEL_H3 = 'minimax-h3-fl2va-int8';
export const MODEL_LABEL_LTX = 'ltx-2.5-22b-distilled-nvfp4';
/** 门面别名（index.mjs:8 / accept-impl/video.mjs:13 取的是 MODEL_LABEL 单数）：h3 是主路径 ⇒ 默认 h3 标签。
 *  lane-b 重写 provider 时只留了 MODEL_LABEL_H3/_LTX 两个分链标签，漏了单数别名 ⇒ 门面/验收装配链断。 */
export const MODEL_LABEL = MODEL_LABEL_H3;
const DEFAULT_POLL_MS = 3000;
const DEFAULT_BUDGET_CEILING_MS = 12 * 60_000; // 视频比图像长（attest 167s/136s），预算上限放宽
const MAX_SHOTS = 16; // 分镜链上限（防一手滑提 64 镜把队列压死）；与 schema 的 shots≤64 不冲突，这里是编排自保

/** 上传文件名消毒：只留 [A-Za-z0-9_-]、截 48 字。确定性：同 ctx ⇒ 同名（compile 纯性不破）。 */
function segSeg(s) { return String(s).replace(/[^A-Za-z0-9_-]+/g, '_').slice(0, 48); }

/** 一切"数"的收口：非有限数一律落回给定值，**NaN 不许静默往下传**。 */
function finite(v, fb) {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) && n >= 0 ? n : fb;
}

const perrVideo = (code, msg, extra = {}) => Object.assign(new Error(`${code}: ${msg}`), { code, stage: 'dispatch', ...extra });

/** 配方 id → 引擎（compile 用它选 argBindings/floatBindings/网格）。 */
const ENGINE_OF = Object.freeze({ 'minimax.h3.fl2va.t2v': 'h3', 'ltx25.distilled.nvfp4.t2v': 'ltx' });

/**
 * @typedef {Object} VideoProviderOpts
 * @property {string} [baseUrl] 引擎地址（默认回环 :8188；fleet 不给就拒外网）
 * @property {string} [service] 服务名（进 media_runs.service）
 * @property {string} [engine]  默认引擎 'h3'|'ltx'（compile 时 spec.providerParams.engine / recipeId 优先）
 * @property {string} [recipeId] 锁定配方 id（不给则按 engine 匹配）
 * @property {string} [clientId] `/prompt` 的 client_id
 * @property {boolean} [observationOnly] 共宿主只读档 —— **在出网口强制**，不是注释
 * @property {number} [pollMs] 轮询间隔
 * @property {number} [budgetMs] 单次提交/等待预算上限
 * @property {number} [maxArtifactBytes] 产物下载上限
 * @property {{path?:string, observed?:boolean}} [ffmpeg] composeProbe 的 ffmpeg 路径（**只从配置取，不硬编码/不假设 PATH**）
 * @property {() => number} [now]
 * @property {(level:string, text:string)=>void} [log]
 * @property {{approve?:Function, approval?:{request?:Function,decide?:Function}, approvals?:string[]}} [gate] 审批通道
 * @property {()=>{customNodeVersions?:Object|null, comfyCommit?:string|null, objectInfoClasses?:string[]}} [observed] fleet 实测回写的三重锁观测值
 */

/**
 * 造视频 provider。**只经 `ctx`（ProviderCtx）拿外部世界**：`ctx.http` / `ctx.writeTemp` /
 * `ctx.readTemp` / `ctx.tempDir` / `ctx.signal` / `ctx.log`。
 * @param {VideoProviderOpts} [opts]
 */
export function createVideoProvider(opts = {}) {
  const baseUrl = String(opts.baseUrl || 'http://127.0.0.1:8188').replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(baseUrl)) throw perr('BAD_SPEC', `baseUrl 形状不合（${baseUrl}）：要带 scheme`);
  const baseUrlOrigin = (() => { try { return new URL(baseUrl).origin; } catch { return null; } })();
  const service = opts.service || PROVIDER_NAME;
  const clientId = typeof opts.clientId === 'string' && opts.clientId ? opts.clientId : 'dsh-media';
  const pollMs = finite(opts.pollMs, DEFAULT_POLL_MS);
  const maxArtifactBytes = finite(opts.maxArtifactBytes, 256 * 1024 * 1024); // 视频比图像大
  const now = typeof opts.now === 'function' ? opts.now : () => Date.now();
  const log = typeof opts.log === 'function' ? opts.log : () => {};
  const serviceObservationOnly = opts.observationOnly === true;
  // 模型权重 sha256（loader 按 opts.model 从 config.models 白名单注入；persist 闸门④靠 lineage.modelSha
  // 对账 media_models，禁拿缓存冒充）。未注入/形状不合 ⇒ null（honest unobserved，不拿占位冒充；同 music
  // provider 纪律）。registeredModel＝loader 据以对上的登记名，capabilityFor 只把 sha 落到**登记的那个引擎**
  // 的 capability 上——避免拿 h3 的 sha 冒充 ltx（persist④只查 sha 在不在表里，不查与 model 是否匹配，
  // 故必须在 provider 侧引擎感知，否则 ltx 产物会挂 h3 的权重身份）。
  const modelShaRaw = typeof opts.modelSha === 'string' ? opts.modelSha.trim() : '';
  const modelSha = /^sha256:[0-9a-f]{64}$/.test(modelShaRaw) ? modelShaRaw : null;
  const registeredModel = typeof opts.model === 'string' ? opts.model.trim() : null;

  const trace = {
    submits: 0, polls: 0, artifactFetches: 0, cancels: 0, probes: 0, shotsCompiled: 0,
    denied: 0, deniedRoutes: [], drifts: 0, unverified: [], requests: [], cacheReplays: 0,
  };
  /** 幂等：同 idemKey 不重发 /prompt（同 seed 重提也不该烧第二次 GPU）。 */
  const submitted = new Map();
  /** 取消台账（prompt_id → {mode, at}）：取消过就不许再端出"新"产物。 */
  const cancelled = new Map();
  let lastProbe = null;

  const urlOf = (p) => `${baseUrl}${String(p).startsWith('/') ? p : `/${p}`}`;

  /**
   * **唯一出网口**：策略闸门 + origin 锁 + 记账 + 交给 worker 通道。
   * 任何绕过它的写法（自己 fetch / 自己起 socket）都算 bug。
   * 视频侧在 comfyui 的 egress-policy 之上**加一道 origin 锁**：本 provider 只对着 baseUrl 说话，
   * vLLM(:8090)/ACE-Step(:8900) 是红线 —— 任何解析后不等于 baseUrlOrigin 的绝对 URL 一律 EGRESS_DENIED。
   */
  async function guard(ctx, req, how = {}) {
    const kind = how.kind === 'download' ? 'download' : (how.kind === 'multipart' ? 'multipart' : 'http');
    const observationOnly = serviceObservationOnly || ctx?.service?.observationOnly === true;
    // ① origin 锁（视频侧新增，先于 egress-policy）：绝对 URL 必须落在 baseUrl 的 origin 上。
    const abs = String(req.url || '');
    if (/^https?:\/\//i.test(abs)) {
      let o = null;
      try { o = new URL(abs).origin; } catch { o = null; }
      if (baseUrlOrigin && o !== baseUrlOrigin) {
        trace.denied++; trace.deniedRoutes.push(`origin:${o}`);
        throw perrVideo('EGRESS_DENIED', `出网口拒了非 baseUrl 的绝对 URL（${abs}）：本 provider 只对着 ${baseUrlOrigin} 说话，vLLM(:8090)/ACE-Step(:8900) 是红线 ⇒ 请求未发出`, { origin: o, nextAction: '视频生成只走 ComfyUI :8188；别的 origin 不归本 provider 管' });
      }
    }
    const verdict = await assertEgressAllowed(
      { method: req.method || (kind === 'download' ? 'GET' : 'GET'), url: req.url, broadcast: req.broadcast, externalId: req.externalId, ownQueuedItem: req.ownQueuedItem === true, bodyJson: req.bodyJson },
      { ...(opts.gate || {}), approval: opts.gate?.approval ?? ctx?.approval, observationOnly },
    );
    const absolutize = (u) => (/^https?:\/\//i.test(String(u)) ? String(u) : urlOf(String(u)));
    verdict.url = absolutize(verdict.url);
    const http = requireHttp(ctx, `video ${verdict.method} ${verdict.url}`);
    if (kind === 'multipart' && typeof http.multipart !== 'function') {
      throw perrVideo('DEPENDENCY_MISSING', 'ctx.http.multipart 未注入 ⇒ 上传口没有（出网唯一出口不接裸 fetch）⇒ 拒');
    }
    const started = now();
    trace.requests.push({ method: verdict.method, url: verdict.url, kind, at: started });
    const args = { ...req, url: verdict.url };
    const r = kind === 'download' ? await http.download(args) : (kind === 'multipart' ? await http.multipart(args) : await http(args));
    trace.lastRttMs = now() - started;
    return { ...(r || {}), egressNote: verdict.note, egressApproval: verdict.approval, patched: verdict.patched };
  }
  // :846-847 注释承诺的"由 provider 注入"：guardExternal（findJob/cancelCapabilityProbe 等模块级函数走）
  // 靠这个模块级引用拿到出网口 + origin 锁。漏注入 ⇒ poll/cancel 一调 guardExternal 就 DEPENDENCY_MISSING
  //（Day 4 活体对账 2026-12-06 抓出：离线案从没走过 poll，此 bug 潜到真机才炸）。
  _guardRef = guard;

  // ── 能力矩阵 ───────────────────────────────────────────────────────────────
  /** 两条链各一条能力。**vramProfile 的 peakMiB/warmMs 恒 null**（GB10 NVML 掉线，单模型增量不可剥离）；
   *  wallMs 是 ComfyUI 官方日志计时 ⇒ measured，进 estimate 让票面预算贴近真实。 */
  /** 配方同源的有效默认值（创作页留空呈现用）：sampling 字面量 + defaultResolution/defaultLength；
   *  seed 从模板图绑定节点读（与 resolveSeed 的 templateSeed 同源）；未观测位报 null。 */
  function defaultsForRecipe(recipe) {
    const b = { ...(recipe.engine === 'h3' ? H3_ARG_BINDINGS : LTX_ARG_BINDINGS), ...(recipe.argBindings || {}) };
    let graph = null;
    try { graph = graphOf(recipe); } catch { graph = null; } // graphOf 回解析后对象（recipe.mjs:241）
    const s = recipe.sampling || {};
    return Object.freeze({
      width: recipe.defaultResolution?.width ?? null,
      height: recipe.defaultResolution?.height ?? null,
      length: recipe.defaultLength ?? s.length ?? null,
      steps: s.steps ?? null,
      sampler: s.sampler ?? null,
      scheduler: s.scheduler ?? null,
      denoise: s.denoise ?? null,
      fps: s.fps ?? null,
      sigmas: s.sigmas ?? null,
      videoCfg: s.videoCfg ?? null,
      audioCfg: s.audioCfg ?? null,
      seed: graph ? (readBinding(graph, b, 'seed') ?? null) : null,
    });
  }

  /** 两引擎 argBindings 的并集＋r2v 档位键（工具层 declaredParams 闸用：任一引擎认的键都放行到
   *  compile，compile 再按选中引擎二次校验，未声明键照样 BAD_SPEC）。
   *  **定义在 capabilityFor 之前**：能力声明的 declaredParams 要按它过滤配方自有键（TDZ 纪律——
   *  h3Cap/ltxCap 在本函数首次调用时求值，引用晚于定义处的 const 会炸）。
   *  refImageSize（2026-12-09 r2v）：pp 可设键（match|max），非 r2v 配方给了它 ⇒ compile 响亮拒不静默丢。 */
  const ALL_DECLARED = Object.freeze([...new Set([
    ...Object.keys(H3_ARG_BINDINGS), ...Object.keys(LTX_ARG_BINDINGS),
    'engine', 'recipeId', 'preset', 'model', 'refImageSize',
  ])]);

  function capabilityFor(engine) {
    const recipe = videoRecipeFor({ engine });
    const isH3 = engine === 'h3';
    const bindings = isH3 ? H3_ARG_BINDINGS : LTX_ARG_BINDINGS;
    // 本引擎配方全集（单一真相源＝注册表）：modes/maxRefsByMode/needs/declaredParams 全部由它派生
    // ——2026-12-09 r2v 落地后 h3 能力声明自动跟涨（t2v/i2v/r2v），不手写镜像。
    const engineRecipes = listVideoRecipes()
      .map((rid) => { try { return videoRecipeFor({ id: rid }); } catch { return null; } })
      .filter((r) => r && r.engine === engine);
    // 显存：wallMs 有实测锚（attest），VRAM 峰值未观测 ⇒ peakMiB/warmMs 报 null（不报 0）。
    const wallMs = recipe.wallMs && Number.isFinite(recipe.wallMs.value) ? recipe.wallMs.value : null;
    const modelLabel = isH3 ? MODEL_LABEL_H3 : MODEL_LABEL_LTX;
    // 引擎感知 modelSha：仅当 loader 注入的登记名（opts.model）恰为本引擎的 model 标签时才把 sha 落到
    // 本 capability——否则（登记的是另一引擎/未登记）落 null，防拿 h3 权重身份冒充 ltx 产物。
    const capModelSha = registeredModel && registeredModel === modelLabel ? modelSha : null;
    return {
      kind: 'video',
      model: modelLabel,
      modelSha: capModelSha,
      engine,
      recipeId: recipe.id,
      service,
      // 模式声明同源注册表（2026-12-09 r2v 落地）：h3＝t2v/i2v/r2v（r2v attest m7），
      // ltx＝t2v/i2v（节点无一等 r2v，guide 机制替代路未落地）。m0_core 能力×配方双射判据钉死。
      modes: [...new Set(engineRecipes.map((r) => r.mode).filter(Boolean))],
      maxRefs: 1, // i2v/i2i 单图口径基线（2026-12-08 矩阵补足）；r2v 多图上限见 maxRefsByMode
      // 按模式的参考图上限（同源 recipe.maxRefs，2026-12-09 r2v）：h3={i2v:1, r2v:9}、
      // ltx={i2v:1}。t2v 不声明（无参考图消费）。节点 autogrow max=9 双证（object_info＋节点源码）。
      maxRefsByMode: Object.freeze(Object.fromEntries(
        engineRecipes
          .filter((r) => r.mode && typeof r.maxRefs === 'number')
          .map((r) => [r.mode, r.maxRefs]),
      )),
      // 本能力覆盖的配方 id 清单：工具线 selectProvider 在**同 kind 多能力**（h3/ltx 双链）时
      // 按 spec.providerParams.recipeId/engine 显式选能力，不默认抓第一个（2026-12-08 活体实证：
      // i2v 跑成 h3 票面）。
      recipes: engineRecipes.map((r) => r.id),
      // 配方→模式映射（同源 recipe.mode）：客户端配方下拉的 [mode] 标签与参考图
      // 配方自动切换都读它，不手写镜像（2026-12-08 矩阵补足）。
      recipeModes: Object.freeze(Object.fromEntries(engineRecipes.map((r) => [r.id, r.mode ?? null]))),
      // 有效默认值直出（配方同源）：创作页"留空呈现默认"用（2026-12-08 用户要求：不要留空，
      // 默认是多少就呈现多少）。seed 从模板图绑定节点读（与 resolveSeed 的 templateSeed 同源）；
      // 客户端**不再手搓镜像**，旧服务端无此字段时客户端才回落镜像。
      defaults: defaultsForRecipe(recipe),
      recipeDefaults: Object.freeze(Object.fromEntries(
        listVideoRecipes()
          .filter((rid) => { try { return videoRecipeFor({ id: rid }).engine === engine; } catch { return false; } })
          .map((rid) => [rid, defaultsForRecipe(videoRecipeFor({ id: rid }))]),
      )),
      maxVariants: 1, // 一条配方一次出一条；variants>1 由 core 拆多 run，provider 不悄悄减
      // 引擎节点清单＝配方 core 并集（2026-12-09 r2v 落地）：旧形状只列 found[0]（t2v）的 core，
      // i2v 的 LoadImage 自 m6 落地起就漏报。并集口径下 r2v 的 ReferenceToVideo/LoadImage 自动随涨。
      needs: [...new Set(engineRecipes.flatMap((r) => r.requires.nodes.core || []))],
      // vramProfile：wallMs measured；peakMiB/warmMs **unobserved ⇒ null**（纪律④，不许拿池峰值冒充单模型峰值）。
      vramProfile: {
        wallMs, peakMiB: null, warmMs: null,
        source: wallMs != null ? 'measured' : null,
        note: 'wallMs 来自 ComfyUI 官方日志（measured）；显存增量在 GB10 上不可观测（NVML 掉线）⇒ peakMiB/warmMs 恒 null，不许拿池峰值冒充',
      },
      wallMs,
      watch: 'poll', // 走 /api/jobs + /history ⇒ 可宣称 poll；无 /ws 实时进度 ⇒ 不宣称 ws
      cancelModes: ['soft', 'hard'], // soft=/api/jobs cancel；hard=队列删自己那条（审批例外分支）
      // 声明参数＝引擎基表 ⊕ 配方自有 pp 键（按 ALL_DECLARED 过滤——refImage* 图绑定是 compile
      // 生成键、不走 pp，不在其列）⊕ 固定键。r2v 档位键 refImageSize 经 ALL_DECLARED 入列（2026-12-09）。
      declaredParams: [...new Set([
        ...Object.keys(bindings),
        ...engineRecipes.flatMap((r) => Object.keys(r.argBindings || {})).filter((k) => ALL_DECLARED.includes(k)),
        'engine', 'recipeId', 'preset', 'model',
      ])],
    };
  }

  const h3Cap = capabilityFor('h3');
  const ltxCap = capabilityFor('ltx');

  // ── compile 的纯翻译件 ─────────────────────────────────────────────────────
  /** 解析选中引擎与配方（spec.providerParams.engine / spec.providerParams.recipeId 优先，否则 opts.engine，默认 h3）。
   *  **带 refAssets 且未显式给 recipeId 时模式由参考图定（i2v）**：2026-12-09 修——旧路径
   *  videoRecipeFor({engine}) 取 found[0]=t2v，i2v 检查再拿旧提示（只指 ltx i2v）拒掉 h3 ref，
   *  h3 i2v 配方（attest m6）在位却永远解析不到。这里按引擎确定选 i2v 配方（每引擎恰一条 i2v）；
   *  引擎无 i2v 配方⇒BAD_SPEC 列候选，不替用户挑。显式 recipeId/engine 优先级不变。 */
  function resolveRecipe(spec) {
    const pp = spec?.providerParams || {};
    if (pp.recipeId) return videoRecipeFor({ id: pp.recipeId });
    const engine = pp.engine || opts.engine || 'h3';
    if (engine !== 'h3' && engine !== 'ltx') throw perrVideo('BAD_SPEC', `未知 engine=${engine}（只有 h3 / ltx）→ 不借别的图`);
    const refs = Array.isArray(spec?.refAssets) ? spec.refAssets : [];
    if (refs.length) {
      // 自动选只覆盖 i2v（首帧语义＝"参考图→视频"的默认解读，2026-12-09 修复口径不变）。
      // r2v（主体参考）**不自动选**——i2v/r2v 语义不同（首帧 vs 主体参考＋<Picture i> 标签），
      // 有 ref 就想跑 r2v 必须显式 recipeId（不替用户挑）。
      const i2v = listVideoRecipes()
        .map((rid) => { try { return videoRecipeFor({ id: rid }); } catch { return null; } })
        .filter((r) => r && r.engine === engine && r.mode === 'i2v');
      if (i2v.length === 1) return i2v[0];
      const r2vCands = listVideoRecipes()
        .map((rid) => { try { return videoRecipeFor({ id: rid }); } catch { return null; } })
        .filter((r) => r && r.engine === engine && r.mode === 'r2v')
        .map((r) => r.id);
      if (!i2v.length) throw perrVideo('BAD_SPEC', `engine=${engine} 没有 i2v 配方（现有视频配方：${listVideoRecipes().join(', ')}）→ 不借别的图${r2vCands.length ? `；主体参考要显式 recipeId=${r2vCands.join(' 或 ')}` : ''}`);
      throw perrVideo('BAD_SPEC', `engine=${engine} 有多条 i2v 配方（${i2v.map((r) => r.id).join(', ')}）→ 必须显式给 recipeId，不替用户挑`);
    }
    return videoRecipeFor({ engine });
  }

  /** 浮点位覆写：调用方给了数值 → pyfloat(字面量) 保 Python 形态；没给 → 用模板字面量（pyfloat 原样写回）。 */
  function floatBindingValue(key, given, literals) {
    if (given !== undefined && given !== null) {
      const n = Number(given);
      if (!Number.isFinite(n)) throw perrVideo('BAD_SPEC', `浮点参数 ${key} 不是有限数（${JSON.stringify(given)}）`);
      // 覆写值数值上等于 attest 模板字面量（如 fps:24 == '24.0'、denoise:1 == '1.0'）⇒ 写回模板原文保 .0 形态。
      // 否则 pyfloat(String(24))='24' 会把 attest 的 24.0 压成 24，提交字节就不再是配方锁住的那份（BUG④ 根因在
      // compile 而非 submit：JSON.parse(graphText) 解析时就杀 24.0→24，pyfloat(String(24)) 补不回 .0）。
      const lit = literals?.[key];
      if (lit != null && Number(lit) === n) return pyfloat(lit); // 数值相等 ⇒ 模板字面量原文（保 24.0/1.0）
      return pyfloat(String(n)); // 数值不等（用户真改了档位）⇒ 按给定值字面量走
    }
    const lit = literals?.[key];
    return lit != null ? pyfloat(lit) : undefined; // undefined ⇒ 不动这个键（保持模板里的字面量）
  }

  /**
   * compile：spec → BackendTask（**纯翻译**：不发请求、不落盘、不读时钟之外的外部状态）。
   * ① providerParams 白名单（assertDeclaredParams，与 core 侧各判一次）；
   * ② 选配方；③ 分辨率/帧数向引擎网格**向下**吸附（M3-04，只降不升 + 解释原因）；
   * ④ 浮点位用 pyfloat 保形态；⑤ 结构锁指纹（graphStructureSha16）供 submit 验"派生自模板"。
   */
  function compile(spec, ctx) {
    if (!spec || spec.kind !== 'video') throw perrVideo('BAD_SPEC', `compile 需要 kind=video 的 spec（收到 ${spec?.kind}）`);
    const pp = spec.providerParams || {};
    assertDeclaredParams(spec, ALL_DECLARED, PROVIDER_NAME);
    // variants>1：一条配方出一条，多要变体必须 core 拆多 run，provider 不悄悄减（§11 保真）。
    const variants = spec.render?.variants ?? 1;
    if (Number(variants) > 1) throw perrVideo('BAD_SPEC', `视频配方一次出一条，variants=${variants} 要由 core 拆成 ${variants} 个 run；provider 不悄悄减变体`);

    const recipe = resolveRecipe(spec);
    const engine = recipe.engine || ENGINE_OF[recipe.id] || 'h3';
    // 绑定表 = 引擎基表 ⊕ 配方自有绑定（i2v 的 refImage→IMG.image 只在自己配方里有，不污染 t2v）
    const bindings = Object.freeze({ ...(engine === 'h3' ? H3_ARG_BINDINGS : LTX_ARG_BINDINGS), ...(recipe.argBindings || {}) });
    const floatBindings = engine === 'h3' ? H3_FLOAT_BINDINGS : LTX_FLOAT_BINDINGS;
    const floatLiterals = engine === 'h3' ? H3_FLOAT_LITERALS : LTX_FLOAT_LITERALS;
    const graph = structuredClone(graphOf(recipe));

    // ① prompt / negative：prompt 必填；negative 只有图里有对应键才写（h3 无 negative 键 ⇒ 不硬塞）。
    const prompt = String(spec.prompt || '');
    if (!prompt.trim()) throw perrVideo('BAD_SPEC', 'spec.prompt 不能为空');
    // prompt/negative 的写入目标**优先走 ARG_BINDINGS**（bindingTarget 已能解析 'nodeId.inputKey'）：
    // h3 prompt 落节点 6 的 'prompt' 键（H3_ARG_BINDINGS.prompt='6.prompt'）；ltx prompt 落节点 5 的 'text' 键
    // （LTX_ARG_BINDINGS.prompt='5.text'，CLIPTextEncode.text——**键名不叫 prompt**）。
    // 旧写法只 findInputNode(graph,'prompt')：h3 凑巧有 'prompt' 键能过，ltx 键是 'text' 找不到 ⇒ BAD_SPEC 误杀。
    // bindingTarget 解析失败时回退 findInputNode（兼容 bindings 缺该项的配方），仍找不到才 BAD_SPEC（不猜节点）。
    function writeTextual(key, value) {
      const t = bindingTarget(bindings, key);
      if (t && graph[t.nodeId]) { graph[t.nodeId].inputs[t.inputKey] = value; return true; }
      const nid = findInputNode(graph, key); // 兜底：按输入键名找（h3 'prompt' / ltx 'negative' 都命中）
      if (nid) { graph[nid].inputs[key] = value; return true; }
      return false;
    }
    if (!writeTextual('prompt', prompt)) throw perrVideo('BAD_SPEC', `配方 ${recipe.id} 的图里找不到收 prompt 的输入键 → 不猜节点`);
    if (spec.negative) writeTextual('negative', String(spec.negative)); // 有绑定/键才写，没有就跳过（h3 无 negative）

    // ①b 参考图（i2v 2026-12-08 attest m4 / r2v 2026-12-09）：ref↔配方两头显式判，
    //    不静默换图、不拿占位 ref 冒充。i2v＝单图首帧（maxRefs 1）；r2v＝主体参考 1..9 张
    //    （节点 autogrow max=9），模板 9 张预接按实际数裁剪（留 IMG0..N-1、删其余节点与 dict 尾项）。
    const refs = Array.isArray(spec.refAssets) ? spec.refAssets : [];
    const isI2vRecipe = recipe.mode === 'i2v' || recipe.id.endsWith('.i2v');
    const isR2vRecipe = recipe.mode === 'r2v';
    // 2026-12-09 修：候选配方从注册表动态枚举（旧文案写死 ltx，h3 i2v 在位时提示误导；r2v 落地后一并列）。
    if (refs.length && !isI2vRecipe && !isR2vRecipe) {
      const refCandidates = listVideoRecipes().filter((rid) => { try { const m = videoRecipeFor({ id: rid }).mode; return m === 'i2v' || m === 'r2v'; } catch { return false; } });
      throw perrVideo('BAD_SPEC', `带 refAssets 但配方 ${recipe.id} 是 t2v（图里没有参考图节点）⇒ 拒提交、不静默换图；参考模式要显式给 providerParams.recipeId=${refCandidates.join(' 或 ')}（或省略 recipeId 让工具线按参考图自动选同引擎 i2v 配方；r2v 主体参考必须显式 recipeId——i2v/r2v 语义不同，不替用户挑）`);
    }
    if (isI2vRecipe && !refs.length) throw perrVideo('BAD_SPEC', `配方 ${recipe.id} 是 i2v 但 refAssets 为空 ⇒ 拒（不静默降档成 t2v，也不编字节冒充 ref）`);
    if (isR2vRecipe && !refs.length) throw perrVideo('BAD_SPEC', `配方 ${recipe.id} 是 r2v 但 refAssets 为空 ⇒ 拒（不静默降档成 t2v/i2v，也不编字节冒充 ref）`);
    const maxRefs = isR2vRecipe ? (recipe.maxRefs ?? 9) : (recipe.maxRefs ?? 1);
    if (refs.length > maxRefs) throw perrVideo('BAD_SPEC', `${isR2vRecipe ? 'r2v' : 'i2v'} 最多接 ${maxRefs} 张参考图（收到 ${refs.length}）⇒ 拒不替用户挑`);
    let refImageName = null;
    const refImageNames = [];
    const refAssets = [];
    if (isR2vRecipe) {
      // r2v：逐图显式判（role/assetId），逐图上传名（dsh_r2v_<session>_<run>_<k>.png，m6 已证
      // jpg 字节以 .png 名上传可被 LoadImage 正确解码——内容嗅探，名只是键）。
      for (let i = 0; i < refs.length; i++) {
        const role = refs[i].role;
        if (role !== undefined && role !== null && !['img2img', 'control'].includes(role)) throw perrVideo('BAD_SPEC', `refAssets[${i}].role=${role} 不在 r2v 接受角色内（img2img|control）⇒ 拒`);
        const assetId = refs[i].assetId ?? null;
        if (!assetId) throw perrVideo('BAD_SPEC', `r2v 参考图[${i}] 必须给 assetId（资产库内容寻址）；video r2v 不接 attachmentId`);
        const name = `dsh_r2v_${segSeg(ctx?.sessionId || 'session')}_${segSeg(ctx?.runId || 'run')}_${i}.png`;
        refImageNames.push(name);
        applyBinding(graph, bindings, i === 0 ? 'refImage' : `refImage${i}`, name);
        refAssets.push({ assetId, role: role ?? 'img2img' });
      }
      refImageName = refImageNames[0] ?? null; // 血缘兼容字段＝首图（与 i2v 同形；完整清单在 refImageNames）
      // 模板 9 张预接裁到实际数：dict 留前 N 项、删 IMG{N..8} 节点（未引用节点不进执行图）。
      const refImages = graph['6'] && graph['6'].inputs ? graph['6'].inputs.ref_images : null;
      if (!refImages || typeof refImages !== 'object') throw perrVideo('BAD_SPEC', `配方 ${recipe.id} 的图缺 ref_images dict ⇒ 拒（模板派生失败不静默）`);
      for (let k = refs.length; k < H3_R2V_MAX_REFS; k++) {
        delete refImages[`ref_image_${k}`];
        delete graph[`IMG${k}`];
      }
    } else if (refs.length) {
      const role = refs[0].role;
      if (role !== undefined && role !== null && !['img2img', 'control'].includes(role)) throw perrVideo('BAD_SPEC', `refAssets[0].role=${role} 不在 i2v 接受角色内（img2img|control）⇒ 拒`);
      const assetId = refs[0].assetId ?? null;
      if (!assetId) throw perrVideo('BAD_SPEC', 'i2v 参考图必须给 assetId（资产库内容寻址）；video i2v 不接 attachmentId');
      refImageName = `dsh_i2v_${segSeg(ctx?.sessionId || 'session')}_${segSeg(ctx?.runId || 'run')}.png`;
      applyBinding(graph, bindings, 'refImage', refImageName);
      refAssets.push({ assetId, role: role ?? 'img2img' });
    }
    // r2v 档位：refImageSize（match|max，节点 COMBO）。模板锁 'match'（字节锁）；pp 给了才校验写入。
    // 非 r2v 配方给了该键 ⇒ 响亮拒（图里没这个键，不静默丢——2026-12-09 r2v）。
    if (pp.refImageSize !== undefined && pp.refImageSize !== null) {
      if (!isR2vRecipe) throw perrVideo('BAD_SPEC', `providerParams.refImageSize 给了但配方 ${recipe.id} 非 r2v（图里无此键）⇒ 拒，不静默丢`);
      const rs = String(pp.refImageSize);
      if (rs !== 'match' && rs !== 'max') throw perrVideo('BAD_SPEC', `refImageSize 要 match|max（收到 ${JSON.stringify(pp.refImageSize)}）⇒ 拒不猜`);
      applyBinding(graph, bindings, 'refImageSize', rs);
    }
    // 权重身份：工具线选定（providerParams.model ⇒ ctx.modelSelection）优先；缺席回落登记名，
    // 但**只有登记名恰为本引擎标签时才落它的 sha**（防拿 h3 权重身份冒充 ltx 产物，同 capabilityFor 口径）。
    // 选定值跨引擎 ⇒ 拒（别引擎的身份不进本配方的血缘）。
    const modelLabel = engine === 'h3' ? MODEL_LABEL_H3 : MODEL_LABEL_LTX;
    const selRaw = pickModel(ctx, registeredModel, modelSha);
    let sel;
    if (ctx?.modelSelection && ctx.modelSelection.model === selRaw.model) {
      if (selRaw.model !== modelLabel) throw perrVideo('BAD_SPEC', `ctx.modelSelection.model=${selRaw.model} 不是本引擎标签（${modelLabel}）⇒ 拒（别引擎的权重身份不进本配方的血缘）`);
      sel = selRaw;
    } else if (registeredModel === modelLabel) {
      sel = selRaw;
    } else {
      // 2026-12-09：静默 null 是白烧 GPU——落库闸无条件拒 lineage.modelSha=null，等于任务
      // 提交进引擎、跑完（分钟级）产物才被拒落（2026-12-08/09 实测 ltx 链连挂 5 次，
      // 视频文件躺在 ComfyUI output 里没人收）。宁可在提交前响亮拒、给出可执行修复。
      throw perrVideo('BAD_SPEC', `权重身份未定：配方引擎=${engine} 要求 model=${modelLabel}，但登记名是 ${registeredModel || '(无)'} 且未显式给 providerParams.model ⇒ 拒提交（lineage.modelSha=null 只会在落库闸被拒、白烧引擎算力）。请显式给 providerParams.model=${modelLabel}（须已登记 media_models）`);
    }

    // ② 分辨率：pp.width/height > spec.composition.aspect 映射 > 配方 defaultResolution；再向网格向下吸附。
    const dflt = recipe.defaultResolution || DEFAULT_RESOLUTION[engine] || { width: 832, height: 480 };
    let width = intParam(pp.width, dflt.width, 'width');
    let height = intParam(pp.height, dflt.height, 'height');
    const resSnap = snapResolution(engine, width, height, { adaptCanvas: engine === 'h3' });
    if (resSnap) {
      width = resSnap.snapped.width; height = resSnap.snapped.height;
    }
    applyBinding(graph, bindings, 'width', width);
    applyBinding(graph, bindings, 'height', height);

    // ③ 帧数/时长：留空 ⇒ 回落配方 defaultLength（attest 档，2026-12-08 用户裁决修订决策②）；
    //    配方连 attest 档都没有 ⇒ 响亮拒（不编帧数）。
    let lengthGiven = pp.length;
    const durationS = spec.composition?.durationS ?? null;
    if (lengthGiven == null && durationS != null) {
      const fps = numParam(pp.fps, 24, 'fps');
      const fr = framesForDuration(engine, durationS * 1000, fps); // grid 内部预算位保持 ms，边界换算
      if (fr) { lengthGiven = fr.snapped; var snapNote = fr; }
    }
    let lengthDefaulted = false;
    if (lengthGiven == null) {
      const dflt = recipe.defaultLength ?? recipe.sampling?.length ?? null;
      if (dflt == null) {
        throw perrVideo('BAD_SPEC', `配方 ${recipe.id} 没有时长档（defaultLength 与 sampling.length 都缺）⇒ 必须显式给 providerParams.length（帧数）或 composition.durationS（秒）`);
      }
      lengthGiven = dflt;
      lengthDefaulted = true;
    }
    const lengthSnap = engine === 'h3' ? h3FramesDown(lengthGiven) : ltxLengthDown(lengthGiven);
    if (lengthSnap) applyBinding(graph, bindings, engine === 'h3' ? 'length' : 'length', lengthSnap.snapped);

    // ④ fps（浮点档）：h3 节点 6 的 fps / LTX 节点 13 的 frame_rate + 节点 9 的 frame_rate。
    const fpsVal = floatBindingValue('fps', pp.fps, floatLiterals);
    if (fpsVal !== undefined) applyFloatBinding(graph, bindings, floatBindings, 'fps', fpsVal);

    // ⑤ 其余整型/字符串绑定：steps / sampler / seed / scheduler / sigmas / denoise(浮点) / 各 cfg。
    for (const key of Object.keys(bindings)) {
      if (['width', 'height', 'length', 'fps', 'prompt', 'negative'].includes(key)) continue;
      if (floatBindings.includes(key)) continue; // 浮点位下面单独走
      if (pp[key] !== undefined && pp[key] !== null) applyBinding(graph, bindings, key, pp[key]);
    }
    // 浮点位里除 fps 外的（denoise / videoCfg / audioCfg / loraStrength / frameRate / audioFrameRate）：
    // 调用方给了就覆写（pyfloat 形态），没给就用模板字面量原样写回（保 1.0/24.0/25.0 形态）。
    for (const key of floatBindings) {
      if (key === 'fps') continue; // fps 上面已处理
      const given = pp[key];
      const lit = floatLiterals[key];
      if (given !== undefined && given !== null) {
        applyFloatBinding(graph, bindings, floatBindings, key, floatBindingValue(key, given, floatLiterals));
      } else if (lit != null && bindings[key]) {
        // 模板字面量回填：模板里这键本来就是那个字面量，写回 pyfloat 形态只为哈希一致（结构锁认 pyfloat= num）。
        applyFloatBinding(graph, bindings, floatBindings, key, pyfloat(lit));
      }
    }

    // ⑥ seed：pp.seed > spec.render.seed > 模板 seed（42）。
    const seed = resolveSeed({ pp, spec, templateSeed: readBinding(graph, bindings, 'seed') });
    if (seed != null) applyBinding(graph, bindings, 'seed', seed);

    // ⑦ preset：只在配方的 presets 里挑（未 attest 的档不冒充）。
    if (pp.preset) {
      const preset = (recipe.presets || []).find((p) => p.id === pp.preset);
      if (!preset) throw perrVideo('BAD_SPEC', `未知 preset=${pp.preset}（配方 ${recipe.id} 只有 ${(recipe.presets || []).map((p) => p.id).join(', ') || '无'}）`);
      if ((recipe.unattestedPresets || []).includes(pp.preset)) throw perrVideo('BAD_SPEC', `preset=${pp.preset} 未 attest ⇒ 不冒充可用档`);
      for (const [k, v] of Object.entries(preset.params || {})) if (bindings[k]) applyBinding(graph, bindings, k, v);
    }

    // ⑧ 结构锁指纹 + 模板字节锁值。
    const structure = structureSha16Of(graph);
    const bits = videoRecipeBits(recipe);
    const body = { prompt: graph, extra_data: {} }; // ComfyUI /prompt 的最小体：图 + 空 extra
    const task = {
      kind: 'video',
      provider: PROVIDER_NAME,
      service,
      endpoint: baseUrl,
      engine,
      recipeId: recipe.id,
      recipe: bits,
      seed,
      body,
      bodyText: pyJsonStringify(body),
      graphStructureSha16: structure,
      submittedSha16: recipeSha16(recipe.graphText).sha16,
      grid: {
        resolution: resSnap ? { requested: resSnap.requested, snapped: resSnap.snapped, direction: resSnap.direction, reason: resSnap.reason } : null,
        length: lengthSnap ? { requested: lengthSnap.requested, snapped: lengthSnap.snapped, direction: lengthSnap.direction, reason: lengthSnap.reason } : null,
        durationSnap: (typeof snapNote !== 'undefined' && snapNote) ? { requested: snapNote.requested, snapped: snapNote.snapped, reason: snapNote.reason } : null,
        lengthDefaulted: lengthDefaulted ? { source: 'recipe attest tier', frames: lengthGiven } : null,
      },
      unverified: [],
      idemKey: ctx?.idemKey ?? null,
      traceId: ctx?.traceId ?? null,
      mode: isR2vRecipe ? 'r2v' : isI2vRecipe ? 'i2v' : 't2v',
      refAssets,
      refImageName,
      refImageNames, // r2v 全量上传名（i2v/t2v 为 []；血缘/handle 透传）
      model: sel.model,
      modelSha: sel.modelSha,
    };
    return task;
  }

  // ── probe / submit / poll / cancel / artifacts / models ────────────────────
  const provider = {
    name: PROVIDER_NAME,
    label: '本机 ComfyUI 视频链（MiniMax-H3 / LTX-2.5）',
    version: '0.1.0-m3',
    providerPackage: PROVIDER_NAME,
    __trace: trace,

    capabilities: () => [{ ...h3Cap }, { ...ltxCap }],
    declaredParams: () => [...ALL_DECLARED],

    /** 只读探测：/system_stats + /object_info + /queue。拿 triple-lock 观测值；不起服务。 */
    async probe(ctx) {
      httpOrThrow(ctx);
      trace.probes++;
      const out = { at: now(), service, baseUrl, unverified: [] };
      try {
        const sys = await guard(ctx, { url: '/system_stats', method: 'GET', timeoutMs: finite(opts.pollTimeoutMs, 8000) });
        out.system = sys.status === 200 ? (sys.json || null) : { status: sys.status };
      } catch (e) { out.system = { error: String(e?.message || e) }; out.unverified.push('system_stats'); }
      try {
        const obj = await guard(ctx, { url: '/object_info', method: 'GET', timeoutMs: finite(opts.pollTimeoutMs, 15000) });
        const info = obj.status === 200 && obj.json ? obj.json : null;
        out.objectInfoClasses = info ? Object.keys(info) : null;
        if (!info) out.unverified.push('object_info');
      } catch (e) { out.objectInfoClasses = null; out.unverified.push('object_info'); }
      try {
        const q = await guard(ctx, { url: '/queue', method: 'GET', timeoutMs: finite(opts.pollTimeoutMs, 8000) });
        out.queue = q.status === 200 ? { running: Array.isArray(q.json?.queue_running) ? q.json.queue_running.length : null, pending: Array.isArray(q.json?.queue_pending) ? q.json.queue_pending.length : null } : { status: q.status };
      } catch (e) { out.queue = { error: String(e?.message || e) }; out.unverified.push('queue'); }
      // 三重锁观测值：fleet 回写优先，其次本次探测。
      const observedCb = typeof opts.observed === 'function' ? (opts.observed() || {}) : (opts.observed || {});
      out.comfyCommit = observedCb.comfyCommit ?? out.system?.comfyui_commit ?? null;
      out.customNodeVersions = observedCb.customNodeVersions ?? {};
      out.objectInfoClasses = out.objectInfoClasses ?? observedCb.objectInfoClasses ?? null;
      lastProbe = out;
      return out;
    },

    compile,

    /** 提交：三重锁在发出 POST 之前跑完；同 idemKey 复用不重烧 GPU。 */
    async submit(task, ctx) {
      if (!task?.body?.prompt) throw perrVideo('BAD_SPEC', 'submit 需要 compile() 出来的 task（不接手搓图，永不提交外部提交的 workflow）');
      httpOrThrow(ctx);
      const recipe = videoRecipeFor({ id: task.recipeId });
      const observed = lastProbe && (now() - lastProbe.at) <= finite(opts.probeStaleMs, 10 * 60_000) ? lastProbe : (await provider.probe(ctx));
      const lock = assertRecipeLock(recipe, {
        graphStructureSha16: task.graphStructureSha16 ?? structureSha16Of(task.body.prompt),
        recipeSha16: task.submittedSha16 ?? null,
        // w15 修复（2026-12-09 · r2v RECIPE_DRIFT）：r2v 模板预接 9 个占位槽，compile 按实际
        // 参考图数裁槽（provider 裁槽段）——结构锁的 wantStruct 必须按**同规则**裁后计算，
        // 否则参考图 < 9 张时编译图签名 ≠ 全模板签名，生产提交必误判漂移（w6-wire m8 坐实）。
        // refCount 缺席时锁侧不裁（trimUnusedRefSlots 对非整数原样返回），无槽配方行为不变。
        refCount: Array.isArray(task.refAssets) ? task.refAssets.length : 0,
        comfyCommit: observed?.comfyCommit ?? null,
        customNodeVersions: observed?.customNodeVersions ?? null,
        objectInfoClasses: observed?.objectInfoClasses ?? null,
      });
      if (lock.missing) throw perrVideo(lock.missing.code, `提交前节点核对失败：${lock.nextAction}`, { detail: lock.detail });
      if (lock.drift) { trace.drifts++; throw perrVideo('RECIPE_DRIFT', `提交前漂移（${lock.lock}）→ 未发出任何请求`, { nextAction: lock.nextAction, detail: lock.detail }); }
      if (lock.unverified?.length) trace.unverified = Array.from(new Set([...trace.unverified, ...lock.unverified]));

      const key = task.idemKey ? `${recipe.sha16}|${task.idemKey}` : null;
      if (key && submitted.has(key)) { const prev = submitted.get(key); trace.deduped = (trace.deduped || 0) + 1; return { ...prev, deduped: true }; }

      // i2v/r2v：ref 字节先同名上传进引擎，再提交图。库里没有就响亮拒——不拿占位字节提交。
      // r2v（2026-12-09）：逐图上传，idemKey 加序号后缀——同 key 重发幂等会把第 2..N 张
      // 当成第 1 张的重复而跳过（guard 按 key 去重），图里引用了却没上传＝加载失败。
      if (task.mode === 'i2v' || task.mode === 'r2v') {
        if (typeof ctx.readAsset !== 'function') throw perrVideo('DEPENDENCY_MISSING', 'ctx.readAsset 未注入 ⇒ 取不到参考图字节，拒提交');
        const upNames = task.mode === 'r2v' ? (task.refImageNames || []) : (task.refImageName ? [task.refImageName] : []);
        for (let i = 0; i < upNames.length; i++) {
          const refId = task.refAssets?.[i]?.assetId;
          const refBytes = ctx.readAsset(refId);
          if (!refBytes || !refBytes.length) throw perrVideo('MODEL_MISSING', `参考图 ${refId} 不在资产库 ⇒ 拒提交（不拿占位 ref 编字节）`);
          const up = await guard(ctx, {
            url: '/upload/image', method: 'POST',
            file: { bytes: refBytes, field: 'image', filename: upNames[i], contentType: 'image/png' },
            fields: { overwrite: 'true', type: 'input' },
            idemKey: task.mode === 'r2v' ? `${task.idemKey ?? 'r2v'}:${i}` : (task.idemKey ?? undefined),
            timeoutMs: finite(opts.pollTimeoutMs, 30000),
          }, { kind: 'multipart' });
          if (up.status !== 200) throw perrVideo(peerFaultCode(), `/upload/image status ${up.status} ⇒ 拒提交（ref 没进引擎，提交图只会换回一句看不懂的加载失败）`);
        }
      }

      const r = await guard(ctx, {
        url: '/prompt', method: 'POST',
        headers: { 'content-type': 'application/json' },
        bodyJson: task.bodyText ?? pyJsonStringify(task.body),
        idemKey: task.idemKey ?? undefined,
        timeoutMs: budgetMs(opts, recipe, 'submit'),
      });
      trace.submits++;
      const body = r.json || {};
      const promptId = typeof body.prompt_id === 'string' ? body.prompt_id : null;
      if (r.status === 400 && body.node_errors && Object.keys(body.node_errors).length) {
        const first = Object.entries(body.node_errors)[0];
        const cls = classifyFailure({ executionError: { exception_type: 'invalid node type', exception_message: JSON.stringify(first[1]).slice(0, 400) }, historyError: null });
        throw perrVideo('NODE_MISSING', `提交被引擎挡下：节点 ${first[0]}（class ${body.node_errors[first[0]]?.[0]?.class_type ?? '?'}）报 ${cls.code}。${cls.nextAction}`, { nodeErrors: body.node_errors, detail: cls });
      }
      if (!promptId) throw perrVideo(peerFaultCode(), `POST /prompt 没回 prompt_id（status ${r.status}）→ 不猜 id、不重投；查引擎控制台与 /history 后再判`);
      const est = estimateOfRecipe(recipe);
      const out = {
        dispatch: 'queued', externalId: promptId, externalIdKind: 'prompt_id',
        estimate: est, queueNumber: Number.isInteger(body.number) ? body.number : null,
        submittedAt: now(), unverified: lock.unverified || [],
        mode: task.mode ?? 't2v', refAssets: task.refAssets ?? [], refImageName: task.refImageName ?? null,
        refImageNames: Array.isArray(task.refImageNames) ? task.refImageNames : [],
        model: task.model ?? null, modelSha: task.modelSha ?? null, seed: task.seed ?? null,
        recipeId: task.recipeId ?? null,
      };
      if (key) submitted.set(key, out);
      return out;
    },

    /** 轮询一个 prompt_id：/api/jobs 主观测 + /history 兜底。**缺戳报 null，不写 0**。 */
    async poll(externalId, ctx, state = {}) {
      if (!externalId) throw perrVideo('BAD_SPEC', 'poll 需要 externalId');
      httpOrThrow(ctx);
      trace.polls++;
      const job = await findJob(externalId, ctx);
      if (!job.found) return { state: state?.state || 'queued', externalId, usage: null, note: '/api/jobs 与 /history 都还没这条（可能仍在排队）' };
      const n = job.job;
      const timing = deriveTiming(n);
      if (n.status === 'completed' || (n.status === null && job.via === '/history')) {
        return {
          state: 'succeeded', externalId,
          usage: { gpuMs: timing.gpuMs, vramPeakMiB: null, vramMs: null, queueWaitMs: timing.queueWaitMs, source: { gpuMs: timing.gpuMs != null ? 'measured' : null, vramPeakMiB: null, queueWaitMs: timing.queueWaitMs != null ? 'measured' : null } },
          externalIdKind: 'prompt_id', via: job.via,
        };
      }
      if (n.status === 'failed') {
        const cls = classifyFailure({ executionError: n.executionError, historyError: null });
        return { state: 'failed', externalId, failure: { code: cls.code, stage: 'dispatch', detailRedacted: String(n.errorText || cls.nextAction || '').slice(0, 400), retryable: cls.retryable ?? false, nextAction: cls.nextAction }, usage: null, via: job.via };
      }
      return { state: 'running', externalId, usage: { gpuMs: timing.gpuMs, queueWaitMs: timing.queueWaitMs, source: {} }, via: job.via };
    },

    /** watch = poll 的别名（无 /ws 实时进度 ⇒ 不宣称 ws）。 */
    async watch(externalId, ctx, state = {}) { return provider.poll(externalId, ctx, state); },

    /**
     * 取消。soft=对运行项 /api/jobs/{id}/cancel；hard=删自己那条排队项（审批例外分支）。
     * ** /interrupt 是引擎级 preempt，无归属字段 ⇒ 必过 interrupt-engine 审批**（出网口已硬卡，这里不代做）。
     */
    async cancel(externalId, mode = 'soft', ctx) {
      if (!externalId) throw perrVideo('BAD_SPEC', 'cancel 需要 externalId');
      httpOrThrow(ctx);
      trace.cancels++;
      const caps = await cancelCapabilityProbe(ctx);
      if (mode === 'hard') {
        // 删自己排队项：走 /queue delete 的 own-queued-item 窄例外（externalId + 单条 + ownQueuedItem）。
        const found = await findJob(externalId, ctx);
        if (!found.found) return { applied: false, confirmed: false, mode, why: 'not_found', note: '/api/jobs 与 /history 都查无此 id ⇒ 不报"取消成功"' };
        const qn = found.job.queueNumber;
        if (qn == null) return { applied: false, confirmed: false, mode, why: 'queue_number_unknown', note: '查不到队列号 ⇒ 删排队项需要队列号，走审批分支' };
        const r = await guard(ctx, { url: '/queue', method: 'POST', bodyJson: { delete: [qn] }, externalId, ownQueuedItem: true, timeoutMs: finite(opts.pollTimeoutMs, 8000) });
        const okc = r.status === 200;
        if (okc) cancelled.set(externalId, { mode: 'hard', at: now() });
        return { applied: okc, confirmed: okc, mode, note: okc ? '已撤自己那条排队项（own-queued-item 窄例外）' : `POST /queue → ${r.status}` };
      }
      // soft：优先 /api/jobs/{id}/cancel（该版本可能 404 ⇒ 如实降级上报，不硬来）。
      if (caps.degraded) {
        return { applied: false, confirmed: false, mode, degraded: true, degradedReason: 'no_api_jobs_cancel', note: '该 ComfyUI 版本无 /api/jobs/{id}/cancel ⇒ 运行项取消需 /interrupt（引擎级 preempt，必过审批），provider 不代做' };
      }
      const r = await guard(ctx, { url: `/api/jobs/${encodeURIComponent(externalId)}/cancel`, method: 'POST', timeoutMs: finite(opts.pollTimeoutMs, 8000) });
      const okc = r.status === 200 || r.status === 204;
      if (okc) cancelled.set(externalId, { mode: 'soft', at: now() });
      return { applied: okc, confirmed: okc, mode, degraded: false, note: okc ? '中途停下的部分不会再被当成成片端出来' : `POST /api/jobs/cancel → ${r.status}` };
    },

    /** 取产物：/history 拿 outputs → /view 下载视频字节 → 复算 sha256。**execution_cached 全覆盖 ⇒ 上报 cacheReplay**。 */
    async artifacts(handleOrId, ctx) {
      const externalId = typeof handleOrId === 'string' ? handleOrId : handleOrId?.externalId;
      if (!externalId) throw perrVideo('BAD_SPEC', 'artifacts 需要 externalId');
      httpOrThrow(ctx);
      trace.artifactFetches++;
      const h = await guard(ctx, { url: `/history/${encodeURIComponent(externalId)}`, method: 'GET', timeoutMs: finite(opts.pollTimeoutMs, 10000) });
      if (h.status !== 200 || !h.json?.[externalId]) throw perrVideo(peerContractCode(), `/history/${externalId} 没有这条（status ${h.status}）→ 不出卡，不拿"看起来像"的文件冒充产物`);
      const hist = h.json[externalId];
      const parsed = parseHistory(hist, { graphNodeIds: handleOrId?.graphNodeIds });
      const files = collectVideoFiles(hist);
      if (!files.length) return { externalId, artifacts: [], cacheReplay: parsed.cacheReplay === true, note: 'history 里没有视频产物（可能仍在跑或被挡）' };
      const out = [];
      for (const f of files) {
        const viewUrl = `/view?filename=${encodeURIComponent(f.filename)}&subfolder=${encodeURIComponent(f.subfolder || '')}&type=${encodeURIComponent(f.type || 'output')}`;
        const dl = await guard(ctx, { url: viewUrl, method: 'GET', kind: 'download' }, { kind: 'download' });
        const bytes = await readBytes(ctx, dl);
        if (!bytes) throw perrVideo(peerContractCode(), '/view 下载没落到 tempDir ⇒ 不出卡');
        // bits 形态（§2.2 闸门）：bytes 是**真 Buffer**、bytesPath 是 tempDir 取回位。
        // 两个坑：① 不能带 `path` 键——hasOwnProperty('path') 会被判成 AssetRef 描述符
        // （缺 kind + 未声明键 ⇒ BAD_SPEC）；② 旧写法 `bytes: bytes.length` 把 Buffer 丢了，
        // persist 的对账与 tools 的落库只能靠 bytesPath 读回字节。
        out.push({
          externalId, nodeId: f.nodeId ?? null, filename: f.filename, subfolder: f.subfolder || '', type: f.type || 'output',
          mediaType: 'video/mp4', bytes, sha256: sha256Of(bytes),
          bytesPath: dl?.path ?? null, cacheReplay: parsed.cacheReplay === true,
          // manifest 装配读 **lineage** 键；缺它 ⇒ modelSha 落 null ⇒ persist 闸门④拒落。
          lineage: lineageBits({
            provider: PROVIDER_NAME, service,
            model: handleOrId?.model ?? null, modelSha: handleOrId?.modelSha ?? null,
            recipe: handleOrId?.recipeId ?? null, recipeSha16: null,
            seed: handleOrId?.seed ?? null, params: {},
            extra: { mode: handleOrId?.mode ?? null, refAssetIds: (handleOrId?.refAssets || []).map((r) => r.assetId) },
          }),
        });
      }
      if (parsed.cacheReplay === true) trace.cacheReplays++;
      return { externalId, artifacts: out, cacheReplay: parsed.cacheReplay === true, cachedNodes: parsed.cachedNodes };
    },

    /** 只读模型/节点清单：/object_info + /models。customNodeVersions 如实记 {}（全核心节点，不记 null 冒充）。 */
    async models(ctx) {
      httpOrThrow(ctx);
      const out = { models: [], nodes: [], customNodeVersions: {}, unverified: [] };
      const obj = await guard(ctx, { url: '/object_info', method: 'GET', timeoutMs: finite(opts.pollTimeoutMs, 15000) });
      if (obj.status === 200 && obj.json) out.nodes = Object.keys(obj.json);
      else out.unverified.push('object_info');
      const models = await guard(ctx, { url: '/models', method: 'GET', timeoutMs: finite(opts.pollTimeoutMs, 8000) });
      if (models.status === 200) {
        const m = models.json || {};
        for (const [folder, files] of Object.entries(m)) for (const f of Array.isArray(files) ? files : []) out.models.push({ id: `${folder}/${f}`, folder, file: f, source: 'models', loaded: null });
      } else out.unverified.push('models');
      // h3/LTX 全核心节点 ⇒ 自定义节点版本集合如实记空对象（不记 null 冒充；lead 任务书 2026-12-06）。
      out.customNodeVersions = {};
      out.note = 'h3/LTX 两条链的全部节点都在 ComfyUI 核心（comfy_extras/），无自定义节点 ⇒ customNodeVersions 如实记 {}';
      return out;
    },

    // ── 分镜编排面（M3-01b 的消费面；Day 5-6 由 core 接线落账）────────────────
    /**
     * 三分镜 → N 个 task 序列（每个 task 是 compile 的产物），并给出**链字段**供 core 落 media_runs。
     * provider 只产"该有哪些链字段"的事实；**落账（parentRunId/chainRoot 写进 run 行）在 core**
     * ——runId 由 core 的 nextRunId() 发，provider 手里没有，故这里给的是 runId 槽位 + 链关系。
     * @returns {{shots:number, tasks:object[], chain:object[]}}
     */
    compileShots(spec, ctx) {
      const shots = Number(spec?.composition?.shots ?? 0);
      if (!Number.isInteger(shots) || shots < 1 || shots > MAX_SHOTS) {
        throw perrVideo('BAD_SPEC', `composition.shots 必须是 1..${MAX_SHOTS} 的整数（收到 ${spec?.composition?.shots}）→ 不替用户挑分镜数`);
      }
      const tasks = [];
      const chain = [];
      for (let i = 0; i < shots; i++) {
        // 每镜一个 task：prompt 带分镜序号后缀，便于事后对账"第几镜"；其余参数同 spec。
        const shotSpec = { ...spec, prompt: `${spec.prompt} [shot ${i + 1}/${shots}]` };
        tasks.push(compile(shotSpec, ctx));
        chain.push({
          index: i,
          role: i === 0 ? 'root' : 'continuation',
          // runId 由 core 发：这里给占位槽（core 落账时替换成真实 runId），链关系是确定的。
          runIdSlot: `shot-${i}`,
          parentSlot: i === 0 ? null : `shot-${i - 1}`,
          isRoot: i === 0,
        });
      }
      trace.shotsCompiled++;
      return { shots, tasks, chain };
    },

    /**
     * 把 core 发好的 runId 序列映射成 **media_runs 的链字段**（§2.6 的 chainRoot/parentRunId）。
     * 根镜：chainRoot=自身 runId，parentRunId=null；后续镜：parentRunId=上一镜 runId，chainRoot=根镜 runId。
     *
     * 【拓扑分歧标注 · lead 2026-12-06】本函数是**线性链**（shot i 的父=上一镜 i-1）。但 Day 5–6 的
     * canonical 拓扑是**星形**——runs_ledger 的 shotChainTasks/shotReroll（shot i>0 的 parentRunId=chainRoot=
     * 首镜），与 build-plan-m3.md line 37"分镜主体一致性锚走 ref2v+首镜锚帧"一致（锚定首镜 ⇒ 星形）。
     * ⇒ 落账（parentRunId/chainRoot 写进 run 行）以 **runs_ledger.shotChainTasks 为权威**；本函数仅供
     * provider 侧 compileShots 的 chain 槽位预览（runIdSlot/parentSlot 占位关系），**不是落账拓扑的权威**。
     * 两者拓扑不同是有意的：Day 5 拓扑按 Day 0 实测定，星形（首镜锚）胜出；线性版保留作参考，勿当落账面用。
     * @param {string[]} runIds 按分镜顺序的 runId
     */
    shotChainFields(runIds) {
      if (!Array.isArray(runIds) || !runIds.length) throw perrVideo('BAD_SPEC', 'shotChainFields 需要非空 runId 数组');
      for (const r of runIds) if (typeof r !== 'string' || !r) throw perrVideo('BAD_SPEC', `runId 必须是非空字符串（收到 ${JSON.stringify(r)}）`);
      const root = runIds[0];
      return runIds.map((runId, i) => ({
        runId,
        chainRoot: root,
        parentRunId: i === 0 ? null : runIds[i - 1],
        index: i,
      }));
    },

    // ── compose 门（M3-03 / Day 9-10）────────────────────────────────────────
    /**
     * ffmpeg 可用性门：**真编一段才算"在"**（B4 纪律）。ffmpeg 路径**只从配置取**（opts.ffmpeg.path），
     * 不硬编码 /usr/bin/ffmpeg、不假设在 PATH。没配路径 / 编不出来 ⇒ COMPOSE_NO_FFMPEG 且产物数 0，
     * **绝不拿占位 mp4 冒充成片**。这里编的是一段 testsrc 到 null muxer（验编码器管线，不落盘）。
     * @returns {Promise<{ok:boolean, code?:string, ffmpegPath?:string, note:string, artifacts:number}>}
     */
    async composeProbe(ctx) {
      const path = typeof opts.ffmpeg?.path === 'string' && opts.ffmpeg.path.trim() ? opts.ffmpeg.path.trim() : null;
      if (!path) {
        return { ok: false, code: 'COMPOSE_NO_FFMPEG', ffmpegPath: null, artifacts: 0, note: '没配 ffmpeg 路径（opts.ffmpeg.path）⇒ 不宣称 compose 能力；本机 ffmpeg 可用性是环境属性，不假设在 PATH' };
      }
      // 真编一段：testsrc → libx264 → null muxer（跑编码器管线但不写文件，守住"provider 零 fs 写"）。
      const r = await runProbeEncode(path, finite(opts.composeProbeTimeoutMs, 20000));
      if (!r.ok) {
        return { ok: false, code: 'COMPOSE_NO_FFMPEG', ffmpegPath: path, artifacts: 0, note: `ffmpeg 在 ${path} 但编不出一段 testsrc（${r.error || `exit ${r.code}`}）⇒ compose 不可用，不出占位成片`, detail: r.stderr?.slice(0, 300) };
      }
      return { ok: true, code: null, ffmpegPath: path, artifacts: 0, note: 'ffmpeg 真编出一段 testsrc（编码器管线可用）；这是门径探测，不是成片' };
    },

    /**
     * M3-02 抽帧（Day 7–8）：对一段本地视频真抽帧 → png 落 outDir → 帧数等式机检。
     * 时长用 **ffprobe 实测**（不拿公式自算自冒充），等式 `ceil(durationMs/intervalMs)` 对着真抽帧输出数。
     * ffmpeg/ffprobe 路径**只从配置取**（opts.ffmpeg.path，同 composeProbe 纪律，不假设 PATH）；
     * 没配 ⇒ 帧面诚实 unverified（与 M2-03 同纪律），**绝不拿占位帧冒充抽帧**。
     * 抽出的帧由调用方（core/skill）经 saveImages 成 image block 回灌评审卡——provider 只产帧文件与等式事实。
     * @param {{videoPath:string, intervalMs?:number, outDir?:string, maxFrames?:number}} spec
     * @returns {Promise<{ok:boolean, code?:string, verifyState?:string, frames?:string[], count?:number,
     *   equation?:{want:number,got:number,ok:boolean}, durationMs?:number, ffmpegPath?:string|null, note:string}>}
     */
    async extractFrames(spec, ctx) {
      const videoPath = typeof spec?.videoPath === 'string' && spec.videoPath.trim() ? spec.videoPath.trim() : null;
      if (!videoPath) throw perrVideo('BAD_SPEC', 'extractFrames 需要 spec.videoPath（要抽帧的本地视频路径）');
      if (!fs.existsSync(videoPath)) throw perrVideo('BAD_SPEC', `videoPath 不存在：${videoPath}（抽帧对象是已落盘的产物，不是凭空造帧）`);
      const intervalMs = finite(spec?.intervalMs, 250);
      if (!(intervalMs > 0)) throw perrVideo('BAD_SPEC', `intervalMs 必须是正数（收到 ${spec?.intervalMs}）`);
      const maxFrames = finite(spec?.maxFrames, 512); // 防御：超量帧不无限抽（调用方可调）
      const outDir = typeof spec?.outDir === 'string' && spec.outDir.trim() ? spec.outDir.trim() : null;
      if (!outDir) throw perrVideo('BAD_SPEC', 'extractFrames 需要 spec.outDir（帧落盘目录；provider 不私自决定产物去处）');
      // ffmpeg/ffprobe 路径只从配置取（opts.ffmpeg.path，同 composeProbe）；没配 ⇒ 诚实 unverified。
      const ffPath = typeof opts.ffmpeg?.path === 'string' && opts.ffmpeg.path.trim() ? opts.ffmpeg.path.trim() : null;
      if (!ffPath) {
        return { ok: false, code: null, verifyState: 'unverified', frames: [], count: 0, ffmpegPath: null,
          note: '没配 ffmpeg 路径（opts.ffmpeg.path）⇒ 抽帧面诚实 unverified（与 M2-03 同纪律，不拿占位帧冒充）' };
      }
      // ① ffprobe 实测时长（ffprobe 与 ffmpeg 同包 ⇒ 同目录可执行；取 opts.ffmpeg.path 的目录，非视频目录——
      // 视频可能是相对路径，dirname 会得 '.'，那找不到 ffprobe）。
      const ffprobePath = path.join(path.dirname(ffPath), 'ffprobe');
      const durR = await runProbeFfprobeDur(ffprobePath, videoPath, finite(opts.composeProbeTimeoutMs, 20000));
      if (!durR.ok || !Number.isFinite(durR.durationMs) || durR.durationMs <= 0) {
        return { ok: false, code: null, verifyState: 'unverified', frames: [], count: 0, ffmpegPath: ffPath,
          note: `ffprobe 测不出时长（${durR.error || `exit ${durR.code}`}）⇒ 抽帧面诚实 unverified（等式无从机检，不拿公式自算自）` };
      }
      const durationMs = durR.durationMs;
      // ② 真抽帧：fps=1000/intervalMs → png 落 outDir。outDir 必须存在（调用方建好；provider 不 mkdir 猜路径）。
      if (!fs.existsSync(outDir) || !fs.statSync(outDir).isDirectory()) {
        throw perrVideo('BAD_SPEC', `outDir 不是已存在的目录：${outDir}（调用方先建好；provider 不 mkdir 猜路径）`);
      }
      // 在 outDir 下建唯一子目录抽帧（避免同名覆盖 + outDir 残留干扰计数；不猜路径——是在调用方指定目录内隔离）。
      const shotDir = fs.mkdtempSync(path.join(outDir, 'frames-'));
      const pattern = path.join(shotDir, 'frame-%04d.png');
      const extR = await runFrameExtract(ffPath, videoPath, intervalMs, pattern, maxFrames, finite(opts.composeProbeTimeoutMs, 60000));
      if (!extR.ok) {
        return { ok: false, code: null, verifyState: 'unverified', frames: [], count: 0, durationMs, ffmpegPath: ffPath,
          note: `ffmpeg 抽帧失败（${extR.error || `exit ${extR.code}`}）⇒ 帧面诚实 unverified，不出占位帧`, detail: extR.stderr?.slice(0, 300) };
      }
      const frames = extR.files.map((f) => path.join(shotDir, f)).sort();
      // ③ 帧数等式机检：want = ceil(durationMs/intervalMs)（对着真抽帧输出数 got，不拿公式自算自冒充）。
      const want = Math.ceil(durationMs / intervalMs);
      const got = frames.length;
      const eqOk = got === want;
      if (!eqOk) {
        return { ok: false, code: null, verifyState: 'unverified', frames, count: got, durationMs, ffmpegPath: ffPath,
          equation: { want, got, ok: false },
          note: `帧数等式不成立（want=ceil(${durationMs}ms/${intervalMs}ms)=${want}，实抽 ${got}）⇒ 不判绿，差值留痕供查` };
      }
      return { ok: true, code: null, verifyState: 'verified', frames, count: got, durationMs, ffmpegPath: ffPath,
        equation: { want, got, ok: true },
        note: `真抽 ${got} 帧 == ceil(${durationMs}ms/${intervalMs}ms)=${want}（ffprobe 实测时长 + 真抽帧输出数机检）` };
    },

    /**
     * M3 Day 10 compose 核心：多镜视频拼接（concat demuxer，同编码参数）→ 成片落 outPath →
     * **ffprobe 实测片长**对账分镜表时长总和 ±5%（不拿公式自算自冒充）。
     * ffmpeg 路径只从配置取（opts.ffmpeg.path，同 composeProbe/extractFrames 纪律）；没配 ⇒ COMPOSE_NO_FFMPEG。
     * 任一分镜缺件 ⇒ 诚实失败（不出占位成片，§3.10）；片长超差 ±5% ⇒ 不判绿（差值留痕）。
     * 音轨/字幕对齐与 PUBLISH_BLOCKED 合规闸门在 core/skill 侧（Day 10 余下 + Day 12），provider 只产拼接 + 片长事实。
     * @param {{videoPaths:string[], expectedDurationMs?:number, outPath?:string, tolerance?:number}} spec
     * @returns {Promise<{ok:boolean, code?:string, outPath?:string|null, durationMs?:number,
     *   expectedDurationMs?:number, tolerance?:number, withinTolerance?:boolean, segments?:number,
     *   ffmpegPath?:string|null, note:string}>}
     */
    async composeVideos(spec, ctx) {
      const videoPaths = Array.isArray(spec?.videoPaths) ? spec.videoPaths.filter((p) => typeof p === 'string' && p.trim()) : [];
      if (videoPaths.length < 1) throw perrVideo('BAD_SPEC', 'composeVideos 需要 spec.videoPaths（非空字符串数组；至少一段）');
      const ffPath = typeof opts.ffmpeg?.path === 'string' && opts.ffmpeg.path.trim() ? opts.ffmpeg.path.trim() : null;
      if (!ffPath) {
        return { ok: false, code: 'COMPOSE_NO_FFMPEG', outPath: null, segments: videoPaths.length, ffmpegPath: null,
          note: '没配 ffmpeg 路径（opts.ffmpeg.path）⇒ compose 不可用，绝不出占位成片（§3.10）' };
      }
      // ① 分镜缺件检查：任一段不存在 ⇒ 诚实失败（不造占位段冒充）。
      const missing = videoPaths.filter((p) => !fs.existsSync(p));
      if (missing.length) {
        return { ok: false, code: null, outPath: null, segments: videoPaths.length, ffmpegPath: ffPath,
          note: `分镜缺件（${missing.length}/${videoPaths.length} 段不存在：${missing.map((m) => path.basename(m)).join(', ')}）⇒ 诚实失败，不出占位成片` };
      }
      // ② 分镜表时长总和（expectedDurationMs 给了就对账；没给则只拼不验片长——不替用户挑期望值）。
      const expectedDurationMs = Number.isFinite(spec?.expectedDurationMs) && spec.expectedDurationMs > 0 ? spec.expectedDurationMs : null;
      const tolerance = Number.isFinite(spec?.tolerance) && spec.tolerance > 0 && spec.tolerance < 1 ? spec.tolerance : 0.05;
      const outPath = typeof spec?.outPath === 'string' && spec.outPath.trim() ? spec.outPath.trim() : null;
      if (!outPath) throw perrVideo('BAD_SPEC', 'composeVideos 需要 spec.outPath（成片落盘路径；provider 不私自决定产物去处）');
      const outDir = path.dirname(outPath);
      if (!fs.existsSync(outDir) || !fs.statSync(outDir).isDirectory()) {
        throw perrVideo('BAD_SPEC', `outPath 的目录不是已存在的目录：${outDir}（调用方先建好；provider 不 mkdir 猜路径）`);
      }
      // ③ concat demuxer 拼接（同编码参数；-c copy 不重编码，快且保字节）。写 concat 清单到 outDir（调用方目录内）。
      const listPath = path.join(outDir, `.concat-${Date.now()}.txt`);
      const listBody = videoPaths.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join('\n') + '\n';
      fs.writeFileSync(listPath, listBody, 'utf8');
      try {
        const concatR = await runConcat(ffPath, listPath, outPath, finite(opts.composeProbeTimeoutMs, 120000));
        if (!concatR.ok) {
          return { ok: false, code: 'COMPOSE_NO_FFMPEG', outPath: null, segments: videoPaths.length, ffmpegPath: ffPath,
            note: `concat 拼接失败（${concatR.error || `exit ${concatR.code}`}）⇒ 不出占位成片`, detail: concatR.stderr?.slice(0, 300) };
        }
        // ④ ffprobe 实测成片时长，对账分镜表总和 ±tolerance（不拿公式自算自冒充）。
        const ffprobePath = path.join(path.dirname(ffPath), 'ffprobe');
        const durR = await runProbeFfprobeDur(ffprobePath, outPath, finite(opts.composeProbeTimeoutMs, 20000));
        if (!durR.ok || !Number.isFinite(durR.durationMs) || durR.durationMs <= 0) {
          return { ok: false, code: null, outPath, segments: videoPaths.length, ffmpegPath: ffPath,
            note: `ffprobe 测不出成片时长（${durR.error || `exit ${durR.code}`}）⇒ 片长无从机检，不判绿`, detail: durR.stderr?.slice(0, 200) };
        }
        const durationMs = durR.durationMs;
        if (expectedDurationMs == null) {
          // 没给期望时长 ⇒ 只报实测片长，不判 ±5%（不替用户挑期望值）。
          return { ok: true, code: null, outPath, durationMs, segments: videoPaths.length, ffmpegPath: ffPath,
            note: `拼接 ${videoPaths.length} 段成功，ffprobe 实测片长 ${Math.round(durationMs)}ms（未给期望时长，不判 ±5%）` };
        }
        const ratio = Math.abs(durationMs - expectedDurationMs) / expectedDurationMs;
        const withinTolerance = ratio <= tolerance;
        if (!withinTolerance) {
          return { ok: false, code: null, outPath, durationMs, expectedDurationMs, tolerance, withinTolerance: false,
            segments: videoPaths.length, ffmpegPath: ffPath,
            note: `片长超差 ±${Math.round(tolerance * 100)}%（期望 ${Math.round(expectedDurationMs)}ms，实测 ${Math.round(durationMs)}ms，偏差 ${(ratio * 100).toFixed(1)}%）⇒ 不判绿，差值留痕` };
        }
        return { ok: true, code: null, outPath, durationMs, expectedDurationMs, tolerance, withinTolerance: true,
          segments: videoPaths.length, ffmpegPath: ffPath,
          note: `拼接 ${videoPaths.length} 段 + 片长 ±${Math.round(tolerance * 100)}% 内（期望 ${Math.round(expectedDurationMs)}ms，实测 ${Math.round(durationMs)}ms，偏差 ${(ratio * 100).toFixed(1)}%）` };
      } finally {
        try { fs.unlinkSync(listPath); } catch { /* 清单是临时件，删不掉不掩盖成片结果 */ }
      }
    },

    /**
     * M3 Day 10 srt 字幕 mux：把 srt 字幕挂进成片（mov_text 字幕流，Day 0 Q4 srt_mux 已实测三流成立）。
     * 纪律同 composeVideos：ffmpeg/ffprobe 路径**只从配置取**（opts.ffmpeg.path，不假设 PATH）；没配 ⇒ COMPOSE_NO_FFMPEG；
     * srt 缺件 ⇒ 诚实失败（不造空字幕冒充）；mux 后 ffprobe 实测 mov_text 字幕流存在才算成（不拿 exit 0 冒充）。
     * 时间轴由调用方 srt 给（Day 10"时间轴来自实测"）；provider 只产 mux + 字幕流事实。
     * @param {{videoPath:string, srtPath:string, outPath?:string}} spec
     * @returns {Promise<{ok:boolean, code?:string, outPath?:string|null, subtitleCodec?:string|null, ffmpegPath?:string|null, note:string}>}
     */
    async muxSubtitle(spec, ctx) {
      const videoPath = typeof spec?.videoPath === 'string' && spec.videoPath.trim() ? spec.videoPath.trim() : null;
      const srtPath = typeof spec?.srtPath === 'string' && spec.srtPath.trim() ? spec.srtPath.trim() : null;
      if (!videoPath) throw perrVideo('BAD_SPEC', 'muxSubtitle 需要 spec.videoPath（成片路径）');
      if (!srtPath) throw perrVideo('BAD_SPEC', 'muxSubtitle 需要 spec.srtPath（字幕文件路径）');
      const ffPath = typeof opts.ffmpeg?.path === 'string' && opts.ffmpeg.path.trim() ? opts.ffmpeg.path.trim() : null;
      if (!ffPath) {
        return { ok: false, code: 'COMPOSE_NO_FFMPEG', outPath: null, subtitleCodec: null, ffmpegPath: null,
          note: '没配 ffmpeg 路径（opts.ffmpeg.path）⇒ srt mux 不可用，绝不出无字幕成片冒充（§3.10）' };
      }
      // 缺件检查：成片或 srt 不存在 ⇒ 诚实失败（不造空字幕/占位成片）。
      const missing = [videoPath, srtPath].filter((p) => !fs.existsSync(p));
      if (missing.length) {
        return { ok: false, code: null, outPath: null, subtitleCodec: null, ffmpegPath: ffPath,
          note: `mux 缺件（${missing.length}/2 不存在：${missing.map((m) => path.basename(m)).join(', ')}）⇒ 诚实失败，不造空字幕冒充` };
      }
      const outPath = typeof spec?.outPath === 'string' && spec.outPath.trim() ? spec.outPath.trim() : null;
      if (!outPath) throw perrVideo('BAD_SPEC', 'muxSubtitle 需要 spec.outPath（成片落盘路径；provider 不私自决定产物去处）');
      const outDir = path.dirname(outPath);
      if (!fs.existsSync(outDir) || !fs.statSync(outDir).isDirectory()) {
        throw perrVideo('BAD_SPEC', `outPath 的目录不是已存在的目录：${outDir}（调用方先建好；provider 不 mkdir 猜路径）`);
      }
      // srt → mov_text 字幕流挂 mp4（-c copy 视频/音频流不重编码；Day 0 Q4 srt_mux 同形态）。
      const muxR = await runSubtitleMux(ffPath, videoPath, srtPath, outPath, finite(opts.composeProbeTimeoutMs, 120000));
      if (!muxR.ok) {
        return { ok: false, code: muxR.code || 'COMPOSE_NO_FFMPEG', outPath: null, subtitleCodec: null, ffmpegPath: ffPath,
          note: `srt mux 失败（${muxR.error || `exit ${muxR.code}`}）⇒ 不出无字幕成片冒充`, detail: muxR.stderr?.slice(0, 300) };
      }
      // ffprobe 实测字幕流存在（mov_text）才算成——不拿 ffmpeg exit 0 冒充。
      const ffprobePath = path.join(path.dirname(ffPath), 'ffprobe');
      const subR = await runProbeSubtitleCodec(ffprobePath, outPath, finite(opts.composeProbeTimeoutMs, 20000));
      if (!subR.ok || !subR.codec) {
        return { ok: false, code: null, outPath, subtitleCodec: null, ffmpegPath: ffPath,
          note: `mux 后 ffprobe 测不出字幕流（${subR.error || 'no subtitle stream'}）⇒ 不判绿`, detail: subR.stderr?.slice(0, 200) };
      }
      return { ok: true, code: null, outPath, subtitleCodec: subR.codec, ffmpegPath: ffPath,
        note: `srt mux 成功：成片挂上 ${subR.codec} 字幕流（ffprobe 实测，Day 0 Q4 srt_mux 同形态）` };
    },
  };
  return provider;
}

// ── compile 的纯函数小件（模块级，无副作用）──────────────────────────────────

/** 在图里找收某个输入键（如 prompt/negative）的节点 id；找不到回 null。 */
function findInputNode(graph, key) {
  for (const [id, node] of Object.entries(graph || {})) {
    if (node?.inputs && Object.prototype.hasOwnProperty.call(node.inputs, key)) return id;
  }
  return null;
}

/** 按 bindings 把值写进图的对应节点。bindings = {键名: [nodeId, inputKey]} 或 {键名: nodeId}。 */
function bindingTarget(bindings, key) {
  const b = bindings?.[key];
  if (!b) return null;
  if (Array.isArray(b)) return { nodeId: b[0], inputKey: b[1] };
  // 绑定字符串是 "nodeId.inputKey" 形（H3/LTX_ARG_BINDINGS：'6.prompt'/'14.fps'/'9.sampler_name'）。
  // 旧写法把整串当 nodeId（graph['14.fps'] 不存在）⇒ applyBinding/applyFloatBinding 全静默写不到，
  // width/fps/length 等全用模板默认值蒙混，且结构锁不见标量、字节锁查模板非编译图——锁抓不到，会静默出错片。
  // split 首个 '.'：nodeId='14'、inputKey='fps'（inputKey 可异于绑定键，如 sampler→sampler_name）。
  if (typeof b === 'string') {
    const dot = b.indexOf('.');
    if (dot > 0) return { nodeId: b.slice(0, dot), inputKey: b.slice(dot + 1) };
    return { nodeId: b, inputKey: key }; // 无 '.' 的裸 nodeId（防御：inputKey 回退用绑定键）
  }
  if (typeof b === 'object' && b.node) return { nodeId: b.node, inputKey: b.input ?? key };
  return null;
}
function applyBinding(graph, bindings, key, value) {
  const t = bindingTarget(bindings, key);
  if (!t || !graph[t.nodeId]) return false;
  graph[t.nodeId].inputs[t.inputKey] = value;
  return true;
}
function applyFloatBinding(graph, bindings, floatBindings, key, pyv) {
  const t = bindingTarget(bindings, key);
  if (!t || !graph[t.nodeId]) return false;
  graph[t.nodeId].inputs[t.inputKey] = pyv;
  return true;
}
function readBinding(graph, bindings, key) {
  const t = bindingTarget(bindings, key);
  if (!t || !graph[t.nodeId]) return null;
  const v = graph[t.nodeId].inputs[t.inputKey];
  return isPyfloat(v) ? Number(v.pyfloat ?? v[Object.getOwnPropertySymbols(v)[0]]) : (typeof v === 'number' ? v : null);
}

function intParam(v, fb, name) {
  if (v === undefined || v === null) return fb;
  const n = Number(v);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n <= 0) throw perrVideo('BAD_SPEC', `参数 ${name} 要正整数（收到 ${JSON.stringify(v)}）`);
  return n;
}
function numParam(v, fb, name) {
  if (v === undefined || v === null) return fb;
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) throw perrVideo('BAD_SPEC', `参数 ${name} 要正数（收到 ${JSON.stringify(v)}）`);
  return n;
}
function resolveSeed({ pp, spec, templateSeed }) {
  const raw = pp.seed ?? spec.render?.seed ?? templateSeed;
  if (raw === undefined || raw === null) return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n)) throw perrVideo('BAD_SPEC', `seed 要非负整数（收到 ${JSON.stringify(raw)}）`);
  return n;
}

function estimateOfRecipe(recipe) {
  const wall = recipe.wallMs && Number.isFinite(recipe.wallMs.value) ? recipe.wallMs.value : 120_000;
  return { gpuMs: wall, queueWaitMs: 1500, warmMs: null, peakMiB: null, variants: 1, wallMs: wall };
}
function budgetMs(opts, recipe, kind) {
  const base = finite(opts.budgetMs, finite(recipe?.wallMs?.value, 0) * 2 + DEFAULT_BUDGET_CEILING_MS);
  return Math.min(base, DEFAULT_BUDGET_CEILING_MS * 4);
}

// ── poll / cancel / artifacts 的支撑件 ───────────────────────────────────────

function httpOrThrow(ctx) {
  if (!ctx || typeof ctx.http !== 'function') throw perr('DEPENDENCY_MISSING', 'video provider 需要 ctx.http（core 注入的 worker 通道）—— 本机 provider 不许自己持 fetch/socket');
  return ctx.http;
}

/** 查一个 prompt_id 在不在（/api/jobs 分页扫 + /history 兜底）。供 poll/cancel 用。 */
async function findJob(externalId, ctx) {
  const page = 50;
  let offset = 0;
  for (let hop = 0; hop < 20; hop++) {
    const r = await guardExternal(ctx, { url: `/api/jobs?offset=${offset}&limit=${page}`, method: 'GET', timeoutMs: 8000 });
    const list = Array.isArray(r.json?.jobs) ? r.json.jobs : [];
    const hit = list.find((j) => (j?.id ?? j?.prompt_id ?? j?.job_id) === externalId);
    if (hit) {
      const n = normalizeJob(hit, { externalId });
      // 队列号（cancel hard 要用）：/api/jobs 的 job 上不一定有，尽力取。
      if (n) n.queueNumber = Number.isInteger(hit?.queue_number ?? hit?.number) ? (hit.queue_number ?? hit.number) : null;
      return { found: true, job: n, via: '/api/jobs' };
    }
    const more = r.json?.pagination?.has_more === true && (offset += page) < Number(r.json?.pagination?.total ?? 0);
    if (!more) break;
  }
  const h = await guardExternal(ctx, { url: `/history/${encodeURIComponent(externalId)}`, method: 'GET', timeoutMs: 8000 });
  if (h.status === 200 && h.json && h.json[externalId]) return { found: true, job: { status: 'completed', externalId, queueNumber: null }, via: '/history' };
  return { found: false, via: 'none' };
}

// guard 的薄封装：findJob/cancelCapabilityProbe 这些模块级函数也要过出网口 + origin 锁。
// provider 实例里的 guard 是闭包；这里重建一个等价的（读 opts 不行，模块级拿不到 ⇒ 由 provider 注入）。
let _guardRef = null;
function guardExternal(ctx, req) {
  if (!_guardRef) throw perr('DEPENDENCY_MISSING', 'provider 未初始化出网口');
  return _guardRef(ctx, req);
}

async function cancelCapabilityProbe(ctx) {
  // /api/jobs/{id}/cancel 是否存在：用一个不存在 id 探一下状态码（404/405 ⇒ 该版本没有）。
  const r = await guardExternal(ctx, { url: '/api/jobs/__dsh_probe__/cancel', method: 'POST', timeoutMs: 5000 });
  const degraded = r.status === 404 || r.status === 405;
  return { degraded, note: degraded ? '无 /api/jobs/{id}/cancel ⇒ 运行项取消需 /interrupt（审批）' : '/api/jobs/{id}/cancel 可用' };
}

/** 从 history 的 outputs 里挑视频文件（SaveVideo/VHS_VideoCombine 等写出节点）。 */
function collectVideoFiles(hist) {
  const outputs = hist?.outputs && typeof hist.outputs === 'object' ? hist.outputs : {};
  const out = [];
  for (const [nodeId, o] of Object.entries(outputs)) {
    for (const v of Array.isArray(o?.videos) ? o.videos : (Array.isArray(o?.gifs) ? o.gifs : [])) {
      if (typeof v?.filename === 'string' && v.filename) {
        out.push({ nodeId, filename: v.filename, subfolder: typeof v.subfolder === 'string' ? v.subfolder : '', type: typeof v.type === 'string' ? v.type : 'output' });
      }
    }
    // SaveVideo 有时把产物挂在 images/gifs 键下，兜一层：按扩展名认 mp4。
    for (const key of ['images', 'gifs']) {
      for (const v of Array.isArray(o?.[key]) ? o[key] : []) {
        if (typeof v?.filename === 'string' && /\.mp4$/i.test(v.filename) && !out.some((x) => x.filename === v.filename)) {
          out.push({ nodeId, filename: v.filename, subfolder: typeof v.subfolder === 'string' ? v.subfolder : '', type: typeof v.type === 'string' ? v.type : 'output' });
        }
      }
    }
  }
  return out;
}

async function readBytes(ctx, dl) {
  if (!dl) return null;
  if (dl.bytes instanceof Uint8Array || Buffer.isBuffer(dl.bytes)) return dl.bytes;
  if (typeof ctx?.readTemp === 'function' && dl?.path) return ctx.readTemp(dl.path);
  return null;
}
function sha256Of(bytes) { return createHash('sha256').update(bytes).digest('hex'); }

/** 真编一段 testsrc 到 null muxer（验编码器管线，不落盘）。spawn 失败/超时/非零 ⇒ {ok:false}。 */
function runProbeEncode(ffmpegPath, timeoutMs) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(ffmpegPath, [
        '-hide_banner', '-v', 'error',
        '-f', 'lavfi', '-i', 'testsrc=size=64x64:rate=10:duration=0.2',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-f', 'null', '-',
      ], { stdio: ['ignore', 'pipe', 'pipe'], env: {} }); // 空 env：不继承、不假设
    } catch (e) { resolve({ ok: false, code: null, error: `spawn 失败：${e?.message || e}` }); return; }
    let stderr = '';
    let done = false;
    const finish = (r) => { if (!done) { done = true; resolve(r); } };
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* 已经走了 */ } finish({ ok: false, code: null, error: `超时 ${timeoutMs}ms ⇒ SIGKILL`, stderr }); }, timeoutMs);
    child.stderr.on('data', (c) => { if (stderr.length < 4000) stderr += c; });
    child.on('error', (e) => { clearTimeout(timer); finish({ ok: false, code: null, error: `进程起不来：${e?.message || e}` }); });
    child.on('close', (code) => { clearTimeout(timer); finish({ ok: code === 0, code, error: code === 0 ? null : `exit ${code}`, stderr }); });
  });
}

/** ffprobe 实测视频时长（ms）。ffprobe 与 ffmpeg 同包（惯例同目录可执行）。spawn 失败/超时/测不出 ⇒ {ok:false}。 */
function runProbeFfprobeDur(ffprobePath, videoPath, timeoutMs) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(ffprobePath, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'json', videoPath],
        { stdio: ['ignore', 'pipe', 'pipe'], env: {} }); // 空 env：不继承、不假设
    } catch (e) { resolve({ ok: false, code: null, error: `spawn 失败：${e?.message || e}` }); return; }
    let stdout = '';
    let stderr = '';
    let done = false;
    const finish = (r) => { if (!done) { done = true; resolve(r); } };
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* 已经走了 */ } finish({ ok: false, code: null, error: `超时 ${timeoutMs}ms ⇒ SIGKILL`, stderr }); }, timeoutMs);
    child.stdout.on('data', (c) => { if (stdout.length < 4000) stdout += c; });
    child.stderr.on('data', (c) => { if (stderr.length < 4000) stderr += c; });
    child.on('error', (e) => { clearTimeout(timer); finish({ ok: false, code: null, error: `进程起不来：${e?.message || e}` }); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) { finish({ ok: false, code, error: `exit ${code}`, stderr }); return; }
      try {
        const dur = Number(JSON.parse(stdout)?.format?.duration);
        if (!Number.isFinite(dur) || dur <= 0) { finish({ ok: false, code, error: 'ffprobe 没给出有限正时长' }); return; }
        finish({ ok: true, code, durationMs: dur * 1000 });
      } catch (e) { finish({ ok: false, code, error: `ffprobe 输出解析失败：${e?.message || e}` }); }
    });
  });
}

/** srt → mov_text 字幕流挂 mp4（-c copy 视频/音频流不重编码；Day 0 Q4 srt_mux 同形态）。返回 {ok, code, error, stderr}。 */
function runSubtitleMux(ffmpegPath, videoPath, srtPath, outPath, timeoutMs) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(ffmpegPath, [
        '-hide_banner', '-v', 'error',
        '-i', videoPath, '-i', srtPath,
        '-map', '0', '-map', '1',
        '-c', 'copy', '-c:s', 'mov_text',
        outPath,
      ], { stdio: ['ignore', 'pipe', 'pipe'], env: {} }); // 空 env：不继承、不假设
    } catch (e) { resolve({ ok: false, code: null, error: `spawn 失败：${e?.message || e}` }); return; }
    let stderr = '';
    let done = false;
    const finish = (r) => { if (!done) { done = true; resolve(r); } };
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* 已经走了 */ } finish({ ok: false, code: null, error: `超时 ${timeoutMs}ms ⇒ SIGKILL`, stderr }); }, timeoutMs);
    child.stderr.on('data', (c) => { if (stderr.length < 4000) stderr += c; });
    child.on('error', (e) => { clearTimeout(timer); finish({ ok: false, code: null, error: `进程起不来：${e?.message || e}` }); });
    child.on('close', (code) => { clearTimeout(timer); finish({ ok: code === 0, code, error: code === 0 ? null : `exit ${code}`, stderr }); });
  });
}

/** ffprobe 实测字幕流 codec（应 mov_text）。返回 {ok, codec, error, stderr}。 */
function runProbeSubtitleCodec(ffprobePath, videoPath, timeoutMs) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(ffprobePath, ['-v', 'error', '-select_streams', 's', '-show_entries', 'stream=codec_name', '-of', 'json', videoPath],
        { stdio: ['ignore', 'pipe', 'pipe'], env: {} });
    } catch (e) { resolve({ ok: false, codec: null, error: `spawn 失败：${e?.message || e}` }); return; }
    let stdout = '';
    let stderr = '';
    let done = false;
    const finish = (r) => { if (!done) { done = true; resolve(r); } };
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* 已经走了 */ } finish({ ok: false, codec: null, error: `超时 ${timeoutMs}ms ⇒ SIGKILL`, stderr }); }, timeoutMs);
    child.stdout.on('data', (c) => { if (stdout.length < 4000) stdout += c; });
    child.stderr.on('data', (c) => { if (stderr.length < 4000) stderr += c; });
    child.on('error', (e) => { clearTimeout(timer); finish({ ok: false, codec: null, error: `进程起不来：${e?.message || e}` }); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) { finish({ ok: false, code, error: `exit ${code}`, stderr }); return; }
      try {
        const streams = JSON.parse(stdout)?.streams || [];
        const codec = streams[0]?.codec_name || null;
        if (!codec) { finish({ ok: false, code, error: 'ffprobe 没报字幕流（无 s 流）' }); return; }
        finish({ ok: true, code, codec });
      } catch (e) { finish({ ok: false, code, error: `ffprobe 输出解析失败：${e?.message || e}` }); }
    });
  });
}

/** 真抽帧：ffmpeg fps=1000/intervalMs → png 落 pattern（调用方建的 outDir）。返回 {ok, files[]}。
 *  只数**本次新增**的 png（抽帧前快照 outDir，抽帧后数新增）——outDir 复用时有残留也不数错。 */
function runFrameExtract(ffmpegPath, videoPath, intervalMs, pattern, maxFrames, timeoutMs) {
  return new Promise((resolve) => {
    // 抽帧前快照 outDir 现有 png（本次只数新增，不数残留）。
    const outDir0 = path.dirname(pattern);
    const baseName0 = path.basename(pattern);
    const base0 = baseName0.includes('%04d') ? baseName0.split('%04d')[0] : baseName0;
    const before = new Set();
    try { for (const f of fs.readdirSync(outDir0)) if (f.startsWith(base0) && f.endsWith('.png')) before.add(f); } catch { /* outDir 空或不可读 ⇒ 全算新增 */ }
    let child;
    try {
      child = spawn(ffmpegPath, [
        '-hide_banner', '-v', 'error', '-i', videoPath,
        '-vf', `fps=${1000 / intervalMs}`, '-frames:v', String(maxFrames), pattern,
      ], { stdio: ['ignore', 'pipe', 'pipe'], env: {} }); // 空 env：不继承、不假设
    } catch (e) { resolve({ ok: false, code: null, error: `spawn 失败：${e?.message || e}` }); return; }
    let stderr = '';
    let done = false;
    const finish = (r) => { if (!done) { done = true; resolve(r); } };
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* 已经走了 */ } finish({ ok: false, code: null, error: `超时 ${timeoutMs}ms ⇒ SIGKILL`, stderr }); }, timeoutMs);
    child.stderr.on('data', (c) => { if (stderr.length < 4000) stderr += c; });
    child.on('error', (e) => { clearTimeout(timer); finish({ ok: false, code: null, error: `进程起不来：${e?.message || e}` }); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) { finish({ ok: false, code, error: `exit ${code}`, stderr }); return; }
      // 数 outDir 里**本次新增**的 frame-*.png（对着真输出数，不拿公式自算自；排除抽帧前快照，残留不数）。
      // pattern 形如 <outDir>/frame-%04d.png：%04d 不在末尾（.png 在后），按 '%04d' 分割取前缀。
      const outDir = path.dirname(pattern);
      const baseName = path.basename(pattern);
      const base = baseName.includes('%04d') ? baseName.split('%04d')[0] : baseName;
      let files = [];
      try { files = fs.readdirSync(outDir).filter((f) => f.startsWith(base) && f.endsWith('.png') && !before.has(f)); } catch { files = []; }
      finish({ ok: true, code, files });
    });
  });
}

/** concat demuxer 拼接（同编码参数 -c copy 不重编码，快且保字节）。spawn 失败/超时/非零 ⇒ {ok:false}。 */
function runConcat(ffmpegPath, listPath, outPath, timeoutMs) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(ffmpegPath, [
        '-hide_banner', '-v', 'error',
        '-f', 'concat', '-safe', '0', '-i', listPath,
        '-c', 'copy', outPath,
      ], { stdio: ['ignore', 'pipe', 'pipe'], env: {} }); // 空 env：不继承、不假设
    } catch (e) { resolve({ ok: false, code: null, error: `spawn 失败：${e?.message || e}` }); return; }
    let stderr = '';
    let done = false;
    const finish = (r) => { if (!done) { done = true; resolve(r); } };
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* 已经走了 */ } finish({ ok: false, code: null, error: `超时 ${timeoutMs}ms ⇒ SIGKILL`, stderr }); }, timeoutMs);
    child.stderr.on('data', (c) => { if (stderr.length < 4000) stderr += c; });
    child.on('error', (e) => { clearTimeout(timer); finish({ ok: false, code: null, error: `进程起不来：${e?.message || e}` }); });
    child.on('close', (code) => { clearTimeout(timer); finish({ ok: code === 0, code, error: code === 0 ? null : `exit ${code}`, stderr }); });
  });
}

// 加载器契约别名（src/index.mjs 的白名单加载只认 createProvider/createCloudProvider/default）。
export { createVideoProvider as createProvider };