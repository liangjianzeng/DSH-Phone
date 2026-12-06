// 共用 fixture 服务器的**薄壳转发**（Lane A · 验收基座）
// ────────────────────────────────────────────────────────────────────────────
// 设计文档 §1.2 与 §3.2 用的路径是 `tools/accept/fixtures/http_fixture_server.mjs`，
// 实现本体放在 `test-fixtures/fake-cloud/server.mjs`（夹具归 test-fixtures/）。
// 这里只转发，保持两个名字指向**同一份实现**，避免 Spike B（出网 worker）与 m0_cloud
// 各养一个假服务、判据口径漂移。
//
// 提供：multipart 收流 sha256 对账 / 鉴权头回显 / 一次性 ticket / 8 MiB 二进制 /
//       可断流续传的 SSE / 取消与提交次数可观测 / 401·429+Retry-After·延迟注入。
'use strict';
export * from '../../../test-fixtures/fake-cloud/server.mjs';
export { startFakeCloud as startFixtureServer } from '../../../test-fixtures/fake-cloud/server.mjs';
