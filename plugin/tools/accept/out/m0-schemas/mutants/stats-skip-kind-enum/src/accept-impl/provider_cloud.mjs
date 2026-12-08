// 验收装配点：`provider-cloud` 槽位（M0-15）
// ────────────────────────────────────────────────────────────────────────────
// 判据吃的是**真 provider**：`compile/submit/artifacts/watch/poll/cancel` 全部只经
// `ctx.http`（core 注入的 worker 通道），**零 fetch / 零 node:http / 零 fs 写**，
// 对端是 `test-fixtures/fake-cloud/server.mjs`（本地夹具云，零公网、零 API key）。
//
// 直取型（Q8）分支刻意**不实现 cancel** —— 于是 core 的超时兜底必须顶上并写 TIMEOUT；
// 队列型走 `status_url` SSE（Last-Event-ID 续传）→ `response_url` 取产物 → `cancel_url`。
'use strict';

export { createCloudProvider, PROVIDER_NAME } from '../providers/cloud-provider.mjs'; // 不再导出夹具指纹：未注入 modelSha 必须响亮缺（Lane A 2026-12-04 ①）
export { DIRECT_CAPABILITY, QUEUE_CAPABILITY, normalizeAuthKind, assertNoDangerHeader } from '../providers/capabilities.mjs';
export { observeJobs, observeCloudJob } from '../providers/observation.mjs';

export const ACCEPT_IMPL_PROVENANCE = Object.freeze({
  entry: 'dsh-media-core/src/accept-impl/provider_cloud.mjs',
  provider: 'real (src/providers/cloud-provider.mjs)',
  backends: ['openai-images(direct)', 'fal-queue(queued)'],
  egress: 'ctx.http only（provider 内零 fetch/零 fs 写）',
});
