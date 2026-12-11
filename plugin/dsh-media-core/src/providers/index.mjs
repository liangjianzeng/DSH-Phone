// Provider 侧的唯一对外出口（§1.2 单向依赖：scene-* → core → seam types ← provider-*）
// ────────────────────────────────────────────────────────────────────────────
// core 只从这里拿东西，不许 `import` 具体 provider 文件；provider 只吃注入的 `ProviderCtx`。
'use strict';

export { createCloudProvider, PROVIDER_NAME } from './cloud-provider.mjs'; // 夹具指纹常量已删（cloud-provider 未导出 RECIPE_SHA16）：modelSha 只能由 media_models 注入
export { DIRECT_CAPABILITY, QUEUE_CAPABILITY, normalizeAuthKind, assertNoDangerHeader } from './capabilities.mjs';
export { observeJobs, observeCloudJob } from './observation.mjs';
export { perr, requireHttp, assertDeclaredParams, lineageBits, mapSubmitStatus, pickModel } from './common.mjs';

// 音乐通道（DGX ACE-Step 原生 API：release_task/query_result/v1/audio；lead 2026-12-05 裁决改道，
// 不再走已离线的 GeekPro :8190 壳；破坏性路由在 deny 表、声纹走 release_task 字段需 consent）
export { createMusicProvider, DENIED_ROUTES as MUSIC_DENIED_ROUTES, APPROVAL_FOR_DENIED as MUSIC_UNLOAD_APPROVAL, NOT_ADVERTISED as MUSIC_NOT_ADVERTISED } from './music/provider.mjs';

// 语音通道（llama.cpp llama-server OpenAI 兼容 TTS：/v1/audio/speech 同步直取，
// 2026-12-07 DGX Kokoro-82M 实证；中文等非英文需上游音素化 + providerParams.rawPrompt=true）
export { createVoiceProvider, VOICE_PROVIDER_NAME, VOICE_SERVICE } from './voice/provider.mjs';

// SVG 通道（llama.cpp llama-server OpenAI 兼容多模态：/v1/chat/completions 图片+文本 ⇒ <svg> 文本，
// 同步直取；Unlimited-SVG 图片重绘成可编辑矢量。与 ComfyUI-UnlimitedSVG 节点同一后端约定，
// 但本 provider 直连推理端点 :8092，不经 ComfyUI——那条路径是 svg-comfyui）。
export { createSvgProvider, SVG_PROVIDER_NAME, SVG_SERVICE } from './svg-gen/provider.mjs';
