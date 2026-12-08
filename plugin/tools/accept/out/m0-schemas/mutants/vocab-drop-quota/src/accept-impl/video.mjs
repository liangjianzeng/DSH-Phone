// 验收装配点：`provider-video` 槽（M3 的 `tools/accept/m3_video.mjs` 用 --impl provider-video=<本文件> 指过来）
// ────────────────────────────────────────────────────────────────────────────
// 这里**只做再导出**，不含任何逻辑，也不含替身：判据要跑的就是 `src/providers/video-gen/**` 本体。
// 与 M0 的 `provider_cloud` 槽、M1 的 `comfyui` 槽同一手法（`ACCEPT_IMPL_PROVENANCE` 说清真/假与未实测项）。
//
// 出网纪律：provider 不持 fetch/socket，一切请求走判据注入的 `ctx.http`（真实现＝worker 通道，
// 替身＝判据自己的 fake）。`observationOnly` / 硬拒清单在**出网口**（assertEgressAllowed）强制，不靠判据配合。
'use strict';

export {
  createVideoProvider,
  PROVIDER_NAME,
  MODEL_LABEL,
  createProvider, // loader 别名（src/index.mjs:316 认 createProvider ?? createCloudProvider ?? default）
} from '../providers/video-gen/index.mjs';

export {
  VIDEO_RECIPES,
  listVideoRecipes,
  videoRecipeFor,
  videoRecipeBits,
  H3_ARG_BINDINGS,
  LTX_ARG_BINDINGS,
  H3_FLOAT_BINDINGS,
  LTX_FLOAT_BINDINGS,
  DEFAULT_RESOLUTION,
  H3_FLOAT_LITERALS,
  LTX_FLOAT_LITERALS,
  H3_FRAME_GRID,
  LTX_LENGTH_GRID,
  DIM_GRID,
  H3_ADAPT_CANVAS,
  floorToGrid,
  h3FramesDown,
  ltxLengthDown,
  snapResolution,
  framesForDuration,
} from '../providers/video-gen/index.mjs';

// 判据对账要用的共享原语（与 comfyui 槽同源，从 comfyui 门面取——video-gen 不另造一份）：
export {
  assertEgressAllowed,
  ensureModeParam,
  PERMANENT_DENY,
  MANAGER_READ_FAMILY,
  recipeSha16,
  pyJsonStringify,
  pyfloat,
  structureSha16Of,
  normalizeJob,
  deriveTiming,
  parseHistory,
  classifyFailure,
  cancelCapability,
  JOB_STATUS_VOCAB,
} from '../providers/comfyui/index.mjs';

export const ACCEPT_IMPL_PROVENANCE = {
  slot: 'provider-video',
  kind: 'real',
  file: 'dsh-media-core/src/accept-impl/video.mjs',
  home: 'dsh-media-core/src/providers/video-gen/**',
  attestedAgainst: 'docs/attest/m3-feasibility-2026-12-06.json + docs/attest/m3-day0-graphs/**',
  replayEntry: {
    // video-gen 槽**不自带**回放传输器：M1 的 createAttestReplayTransport 属 comfyui 槽，不借。
    // 判据（m3_video.mjs）直接注入与 worker 通道同形状的 ctx.http/ctx.download/ctx.readTemp。
    transport: '判据注入 ctx.http({url,method,bodyJson,headers} → {id,ok,status,headers,json,bytes,timing,frame})；ctx.download 同形状落 tempDir；video-gen provider 本体不 import 任何回放模块',
    returns: 'compile→{body:{prompt,extra_data},structureSha16,recipeId,engine,snaps,shotIndex,shotCount,idemKey}；submit→{dispatch,externalId,externalIdKind,estimate,submittedAt,unverified}；poll→{state,cursor,externalId,rawStatus,percent,timing,usage,preview,failure,snapshot}；artifacts→{cacheReplay,externalId,artifacts[],cachedNodes,executedNodes,consideredNodes,usage}',
    driftHook: "漂移注入＝opts.observed(){comfyCommit,customNodeVersions,objectInfoClasses} 回错值，或篡改 recipe.graphText/结构 sha；provider 本体无注入开关（与 M1 同纪律：被测物里没有任何'回放开关'）",
    wiring: '判据把 fake/真 ctx 作为 submit/poll/artifacts/cancel 的参数注入；compile 是纯翻译、不接收 ctx、零出网（判据用 http 计数器断言）；三重锁在 POST /prompt 之前跑完，不符 ⇒ RECIPE_DRIFT/NODE_MISSING 且 trace.submits 保持 0',
  },
  tested: [
    'compile 纯翻译零出网：h3/LTX 两引擎节点集与连线、snap 数值（39 帧 ⇒ n%17==5 网格值；尺寸只降不升）',
    '三重锁（结构 sha + comfyCommit + customNodeVersions）在发出 POST 之前跑完（submits 计数保持 0）',
    '未声明 providerParams 键 ⇒ BAD_SPEC；篡改结构锁 ⇒ RECIPE_DRIFT（nextAction 含「图漂移」）',
    '提交体走 pyJsonStringify 字符串分支：attest 的 1.0/24.0 浮点字面量原样保住（不被 JSON.stringify 压成 1/24）',
    'ffmpeg 三态（observed/unverified/unconfigured）；缺 ffmpeg 时 compose 入口抛 COMPOSE_NO_FFMPEG，不出占位成片',
    '诚实产物：全节点 execution_cached ⇒ cacheReplay + 空产物；取消过 ⇒ 空产物；未观测量报 null 不报 0',
  ],
  untested: [
    '活体 /prompt 提交与 /api/jobs 轮询——Day 4 lead 活体对账（本机 :8188 编写时不可达）',
    '/history 产物形状的运行期确认——源码链（nodes_video.py:206 → _ui.py:426-431 → execution.py:836-838）+ replay fixture 已证 images 键，活体未证',
    'cancel 的实际效果——路由 server.py:1063 实证存在（按 id、幂等、与状态无关），但未在活体引擎上跑过',
    'GPU 耗时/显存画像——GB10 NVML 掉线 ⇒ vramProfile/vramPeakMiB 恒 null；wallMs 只从官方日志来',
    '/ws 实时进度（未 attest）⇒ 只声明 watch:poll，不声明 ws',
    '多镜头链式（shotIndex/shotCount 是占位，链的消费在 runs_ledger 侧，lead 的 Day 5-6）',
    '音频轨能力声明（LTX 绑定里有 audioCfg/audioFrameRate，但是否对用户暴露未 attest ⇒ 能力里不声明）',
  ],
};