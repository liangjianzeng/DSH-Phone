// worker 层导出面（M0-08 / M0-15）
// ────────────────────────────────────────────────────────────────────────────
// 产品路径只暴露两个东西：`createWorkerChannel`（core 侧通道）与 `createWorker`
// （子进程本体，测试/嵌入用）。协议与规则表随附导出，供 core 与判据复用同一份口径。
'use strict';

export { createWorkerChannel } from './channel.mjs';
export { createWorker } from './media-worker.mjs';
export { spawnManaged, processGroupMembers, reparentedToInit, ENV_WHITELIST } from './spawn.mjs';
export { EgressGate, assertAllowedUrl, defaultGate } from './egress.mjs';
export {
  PROTOCOL_VERSION, CAPS, REQUIRED_CAPS, IMPLEMENTED_CAPS, MAX_FRAME_BYTES, ERR_CODES,
  TRANSPORT_STAGES, transportStageOf, encodeFrame, frameSize, createNdjsonParser, FrameTooLarge, FrameMalformed,
} from './protocol.mjs';

// 宿主装配（产品路径的真入口）：kernel 从这里进 worker 通道，IPC 错因此必过 core 的唯一入账口。
// 没有它，`createWorkerChannel` 只是个能被裸用的原语 —— 那正是 ipc-ledger 常驻红的根因。
export { createMediaHost, assembleWorkerChannel, IPC_WRAP_SOURCE } from './host.mjs';
