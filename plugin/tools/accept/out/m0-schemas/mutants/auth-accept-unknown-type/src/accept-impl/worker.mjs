// 验收装配点：`worker` 槽位（M0-08 骨架 + M0-15 闭环）
// ────────────────────────────────────────────────────────────────────────────
// 交给判据的是**真通道**：拉起 `src/worker/media-worker.mjs` 子进程、stdio NDJSON 帧、
// 出网只在 worker 内、鉴权头经一次性 ticket + tempDir 0600 fileRef 交付、
// 心跳两条判死口径、`kill -9` 即时 WORKER_LOST + 重放、stdin-EOF 看门狗、cancel 硬超时 + 幂等。
//
// 判据脚本注入的替身把这段退化成了同进程函数调用；从这里换成人之后，
// `impl worker=real <本文件>` 才算 M0-15 的 worker 半边过线。
//
// 平台边界如实写：**POSIX-only 实测**（进程组整组托管）；Windows Job Object 未实测，
// 真宿主必须换成 `probeWindowsJob()` 探测后由 runner 独占 handle，别把这里当已实现。
'use strict';

import { createWorkerChannel as rawCreateWorkerChannel } from '../worker/channel.mjs';
import { assembleWorkerChannel, createMediaHost, IPC_WRAP_SOURCE } from '../worker/host.mjs';
// 装配面自述完整性：宿主装配的三个名字也从验收槽位出（lane-accept 的 host-api-via fact 等这行）
export { createMediaHost, assembleWorkerChannel, IPC_WRAP_SOURCE };

/**
 * 装配处就把通道包上 core 的 IPC 入账壳 —— 实现只有一份，在 `src/worker/host.mjs`
 * （`assembleWorkerChannel`），验收槽位与产品装配走同一个函数、同一套标记，判据只认那一份。
 *
 * 口径：先入账再**原样抛**（`code/transportStage/message` 一个字不动），`cancel/cancelAll/dispose`
 * 不包；`runId` 只认 `opts.runId`（`opts.id` 是帧号，会被存成 `reqId`）。
 *
 * kernel 的来源只有两种：
 *   · `opts.kernel` —— 生产与验收的唯一正道（`__ipcWrapSource==='opts.kernel'`）。
 *   · `globalThis.__DSH_MEDIA_KERNEL__` —— **只在显式测试上下文**（`opts.allowGlobalKernel===true`）
 *     才读，并且把来源标成 `test-only:…`：判据断言 `==='opts.kernel'` 时它天然不认。
 *     生产代码里出现读全局句柄 ⇒ selfcheck 组 8 直接判红（lead 裁：不给"体面的漏包入口"）。
 */
export function createWorkerChannel(opts = {}) {
  const fromOpts = opts.kernel ?? opts.core ?? null;
  if (fromOpts) return assembleWorkerChannel({ ...opts, kernel: fromOpts, workerChannelFactory: rawCreateWorkerChannel });
  const globalKernel = opts.allowGlobalKernel === true ? globalThis.__DSH_MEDIA_KERNEL__ : null;
  if (globalKernel) {
    const w = assembleWorkerChannel({ ...opts, kernel: globalKernel, workerChannelFactory: rawCreateWorkerChannel });
    Object.defineProperty(w, '__ipcWrapSource', { value: 'test-only:globalThis.__DSH_MEDIA_KERNEL__', enumerable: true, configurable: true });
    return w;
  }
  // 不给默认 kernel：装配漏包必须响亮失败，而不是悄悄退回裸通道。
  // 槽位面对的是判据夹具：没 kernel 时返回**留痕的**裸通道（红留在 ipc-ledger 判据里），
  // 而不是把整个夹具炸掉 —— 产品路径 createMediaHost.workerChannel 不走这条路，那里必须抛。
  return assembleWorkerChannel({ ...opts, kernel: null, workerChannelFactory: rawCreateWorkerChannel, allowUnwrapped: true });
}export { createWorker } from '../worker/media-worker.mjs';
export { spawnManaged, ENV_WHITELIST, processGroupMembers, reparentedToInit } from '../worker/spawn.mjs';
export { EgressGate, assertAllowedUrl, defaultGate } from '../worker/egress.mjs';
// 注意：**不再导出 toFailure/FAILURE_MAP**（2026-12-04 lead 裁：run 级词的唯一权威在 core/ipc_failure_map.mjs）
export { PROTOCOL_VERSION, CAPS, REQUIRED_CAPS, IMPLEMENTED_CAPS, MAX_FRAME_BYTES, ERR_CODES, TRANSPORT_STAGES, transportStageOf, encodeFrame, frameSize, createNdjsonParser } from '../worker/protocol.mjs';

export const ACCEPT_IMPL_PROVENANCE = Object.freeze({
  entry: 'dsh-media-core/src/accept-impl/worker.mjs',
  channel: 'real (src/worker/channel.mjs)',
  workerProcess: 'real (src/worker/media-worker.mjs)',
  containment: 'POSIX process-group 已实测；Windows Job Object 未实测',
});
