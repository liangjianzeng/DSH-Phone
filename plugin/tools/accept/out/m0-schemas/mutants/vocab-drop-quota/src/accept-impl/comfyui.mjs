// 验收装配点：`comfyui` 槽（Lane A 的 `tools/accept/m1_comfyui.mjs` 用 --impl comfyui=<本文件> 指过来）
// ────────────────────────────────────────────────────────────────────────────
// 这里**只做再导出**，不含任何逻辑，也不含替身：判据要跑的就是 `src/providers/comfyui/**` 本体。
// 与 M0 的 `provider_cloud` 槽同一手法（`ACCEPT_IMPL_PROVENANCE` 说清真/假与未实测项）。
//
// 出网纪律：provider 不持 fetch/socket，一切请求走判据注入的 `ctx.http`（真实现＝worker 通道，
// 替身＝判据自己的 fake）。`observationOnly` / 硬拒清单在**出网口**强制，不靠判据配合。
'use strict';

export {
  createComfyuiProvider,
  PROVIDER_NAME,
  MODEL_LABEL,
  ATTEST_RUN_FOR_REPLAY,
  // 判据用的两个入口（**判据从这儿拿，不许自己手搓响应体**）：
  //   · createAttestReplayTransport() → 与 worker 通道同形状的 http/download，响应全部映射自 docs/attest
  //   · driftInjection(kind, recipe)  → 漂移注入位（graphByte/structure/comfyCommit/customNodeVersion/
  //                                     customNodeMissing/weights/textEncoder）
  createAttestReplayTransport,
  driftInjection,
} from '../providers/comfyui/index.mjs';

export {
  RECIPES,
  listRecipes,
  recipeFor,
  recipeBits,
  graphOf,
  assertRecipeLock,
  structureSha16,
  collectCustomNodeVersions,
  pickFromObjectInfo,
  ATTEST_META,
  ATTEST_RUNS,
  ATTEST_FAILURES,
  recipeSha16,
  pyJsonStringify,
  pyfloat,
  structureSha16Of,
  normalizeJob,
  deriveTiming,
  parseHistory,
  classifyFailure,
  cancelCapability,
  parseQueueItem,
  JOB_STATUS_VOCAB,
  assertEgressAllowed,
  ensureModeParam,
  PERMANENT_DENY,
  MANAGER_READ_FAMILY,
} from '../providers/comfyui/index.mjs';

export const ACCEPT_IMPL_PROVENANCE = {
  slot: 'comfyui',
  kind: 'real',
  file: 'dsh-media-core/src/accept-impl/comfyui.mjs',
  home: 'dsh-media-core/src/providers/comfyui/**',
  attestedAgainst: 'docs/attest/gen-geekpro-2026-12-03.json + docs/attest/geekpro-2026-12-03.json（真机 GeekPro，2026-12-03）',
  replayEntry: {
    transport: 'createAttestReplayTransport({ baseUrl, apiJobsCancelStatus, managerInstalled, queueMode, deny, onRequest, version, device })',
    returns: '{ http, download, calls, tempDir, readTemp, artifactSha256, attestRuns, attestFailures, installedClasses, injectFailure(i), setCancelStatus(s), setManager(b), close(), provenance }',
    driftHook: "driftInjection('graphByte'|'structure'|'comfyCommit'|'customNodeVersion'|'customNodeMissing'|'weights'|'textEncoder', recipeFor({kind:'image',id:'qwen.image21.gguf.t2i'}))（4f81dd6 后裸 kind 匹配一律 BAD_SPEC，判据须显式给 id）",
    wiring: '判据把 transport.http 作为 ctx.http 注入（与 worker 槽同形状），transport.readTemp 作为 ctx.readTemp；provider 本体不 import 本文件、也不知道自己在回放',
  },
  tested: [
    '配方字节锁复现 attest 的 0695a1463425471f（Python 兼容规范化，含 1.0 字面量）',
    '三重锁在发出 POST 之前跑完（submits 计数保持 0）',
    '/api/jobs 主观测 + 服务端时间戳算 gpuMs；/queue 只 debug；/history 只取 execution_cached',
    '全节点命中缓存 ⇒ 上报 cacheReplay + 空产物（判定闸门在 core）',
    '取消 soft/hard；/queue delete 需审批例外（默认拒、请求不发）；/free 等硬拒',
    'i2i 参考图输入（m5 attest 2026-12-08：docs/attest/m5-comfyui-i2i-2026-12-08.json，TextEncodeQwenImage21 点号扁平键 images.image_N 条件化；live 352×768 比例保真 42.0s ⇒ 能力声明 modes=t2i,i2i、maxRefs=1）',
  ],
  untested: [
    'Windows 托管（Job Object）—— 未实测，本 provider 不拉起引擎；worker 侧 POSIX-only，Windows 回 containment:unverified',
    '/ws 实时进度（M1-02，阻塞项 B1 未解）⇒ 只声明 watch:poll，不声明 ws',
    'Manager 写面（v1 不提供，出网口硬拒）',
    '权重内容 sha256（attest 未记 ⇒ requires.models[].sha = null，锁不住权重内容这件事如实承认）',
    'i2i 仅单次 live attest（m5 一跑 352×768）：多分辨率/多参考图的批量行为未实测',
  ],
};
