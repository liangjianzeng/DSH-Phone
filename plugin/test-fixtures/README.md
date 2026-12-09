# test-fixtures/ · 验收夹具（Lane A 所有权）

本目录只放**夹具**（被验收脚本喂进去的样本与本地假服务），不放被测物、不放生成媒体、不放模型。
消费方：`tools/accept/*.mjs`。任何脚本判绿都必须能指到这里的某份证据。

| 目录 | 是什么 | 谁在用 |
|---|---|---|
| `fake-cloud/` | **本地 fixture 云**（node http 服务）：multipart 上传收流 sha256 对账、鉴权头回显、一次性 ticket 反查鉴权头、8 MiB 二进制下载、可断流续传的 SSE、取消可观测、提交次数可观测 | `m0_cloud.mjs`；共用同一实现的还有 `tools/accept/fixtures/http_fixture_server.mjs`（薄壳转发，供 Spike B/worker 侧复用） |
| `fake-comfyui/` | ComfyUI 响应样本：本机 mock 原文（`fake.*`，`0.46.0-fake` + `(FAKE)` 设备名）与 GeekPro 真机形状（`real.*`），含路由状态码表 | `m0_env_attest.mjs --fixture <dir>`（离线判据：正例 ACCEPT / 反例 REJECT 各跑一次） |
| `manifests/` | `AssetManifest` 正例 + **反例表** `defects.json`（缺字段 / 占位值 / 桩带 evidence / 幽灵引用 / 许可 unknown…，每条带期望行为） | `m0_core.mjs --case persist-gate` / `--case publish-gate` |
| `vram/` | `nvidia-smi --query-compute-apps` 形状：Windows（`used_memory` 全 `[N/A]`）与 Linux（逐进程可得）对照 | `m0_core.mjs --case vram-attribution` |
| `canary/` | 脱敏回归用的密钥串 `CANARY-SECRET-*` | 所有涉及日志/spill 的断言（grep 命中必须 0） |
| `comfy-root-sink/` | **git 穿透陷阱**：目录自身无 `.git`，但父目录在真仓库里 → `git -C` 会返回父仓库 commit | `m0_env_attest.mjs --case git-boundary` |
| `media-fixtures/` | **最小合法 mp4**（M3 视频侧离线判据件，2026-12-06 Day 1）：64×64×1s h264+aac，5446 B；ftyp 魔数（偏移 4）+ ffprobe 可解码 + 时长校验；x264 跨版本非逐字节确定 ⇒ sha256 仅留档不钉常量（再生命令与验证记录见同目录 `manifest.json`，laydown.json 已申报再生器） | `m3_video.mjs --case frames`（fixture 合法性 + 抽帧等式 `ceil(durationS/interval)`） |
| `laydown.json` | 二进制铺场申报（再生器命令与验证记录；「新增二进制只允许确定性生成」纪律的挂钩处） | `tools/accept/lib/laydown.mjs`（artifact-clean 判据） |
| `backdoor-probe/` | **闸门反证夹具**（非被测物）：死文档命令孪生 + 放水判据孪生；闸门扫不出/鉴别不出即判红 | `tools/accept/run_all.mjs`（backdoor probe 判据） |
| `fabricating-comfyui/` | 期望红负控：伪造的 ComfyUI 证据，闸门必须判红 | `tools/accept/run_all.mjs`（负控） |
| `weak-admission/` | 期望红负控：削弱的准入实现，闸门必须鉴别出来 | `tools/accept/run_all.mjs`（负控） |
| `weak-publish-impl/` | 期望红负控：削弱的 publish 实现，闸门必须鉴别出来 | `tools/accept/run_all.mjs`（负控） |

## 纪律

- 零运行时依赖：夹具只用 `node:` 内置模块；禁止 npm 包、禁止 CDN、禁止公网出站。
- `fake-cloud` 只监听 `127.0.0.1`；给真 key 也不会出网（收到什么头就回显什么，不转发）。
- 假服务的存在是为了让**反例**能被机器判红，不是为了把结果刷绿：`fake-comfyui/fake.*` 的唯一正确结局是被 `m0_env_attest` 判 `REJECT_FAKE_COMFYUI`。
- 新增二进制只允许**确定性生成**（如 `blobBytes()`），不落地大文件进 git。

- `fake-comfyui/real.routes.json` 的路由状态是真机 curl 实测（2026-12-03）：`/manager/version` 200（裸文本 `V3.44`）、`/v2/manager/version` 404、`getlist` 不带 `?mode=cache` 500 / 带了 200。**改这份文件请先 curl，别照抄旧笔记**。
