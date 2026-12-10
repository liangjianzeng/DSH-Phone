# 实现级设计与任务拆分 · `@local/dsh-media-*` bundle family

> 输入：`docs/dsh-multimodal-studio-plan.md`（以 **§23 已拍板决议** 为规范源）、`docs/review-2026-12-03.md`、`.research/fact-sheet-*.md`；DSH 平台事实取自本机 `dsh 0.2.3-alpha.2` 实时 inspect（`jobs / subprocess / storageDomain / webServer`）。
> 性质：**设计与计划文档**。本文只给接口签名、数据结构、伪代码与验收命令，**不含插件实现代码**。
> 资源口径：本项目开源、自托管、**无结算主体**。全篇只使用 `gpuMs / vramPeakMiB / vramMs / wallMs / queueWaitMs` 等物理量；不引入结算、扣费、回退、账单、预算语义（**配额归还** 除外，它是自家记录回退）。
> 凡本文未取证之处一律标 **（未验证）**，且不得作为 M0 依赖。

> **⚠ 机器拓扑变更（2026-12-04，用户拍板）——读下文任何"真机／验收机／GeekPro"之前先看这条**
>
> - **GeekPro（`Liang-GeekPro`，RTX 5060 Ti 16G，Tailscale `100.100.140.75`）→ 降为备用机**：只承担工作流与模型加载调试，**每次运行都须先获用户明确授权**。不得再当默认真机调测／验收目标。名下历史取证（`geekpro-2026-12-03`、`gen-geekpro-2026-12-03`、`perf-geekpro-2026-12-04`、`manager-geekpro-*` 等）**仍是那些时刻的真实记录，降级≠作废**：保留作历史口径，禁改写、禁追改数字。
> - **主调测机＝DGX Spark（本机 `gx10-85f3`，NVIDIA GB10 Grace-Blackwell，统一内存 121G）**：ComfyUI 工作流走本机调测。用户告知已释放约 50G；2026-12-04 本机 `free` 实测 available 43G＋可回收 cache 54G。
> - **纪律**：① 在 DGX 上把 ComfyUI（带 `/api/jobs` 的版本＋`--enable-manager`＋至少一个能出图的权重）起好、并跑 `m0_env_attest.mjs` 出 `ACCEPT_REAL_COMFYUI` 之前，**不得声称 M1 真机验收已切到 DGX**；② GB10 是统一内存，`nvidia-smi` 显存字段报 `N/A`，**显存准入口径须按统一内存重新取证，严禁沿用 5060 Ti 的 16G 分母**；③ 要回退用 GeekPro 调测，先获用户明确授权。
> - **访问与验证纪律（2026-12-07 用户强调，完整条款见仓库根 `MEMORY.md`「dsh-web 与插件访问规则」）**：用户经 **SSH 隧道**访问（Windows `localhost:3090` → DGX `127.0.0.1:3080`，dsh-web 带 `--trusted-host 100.81.83.59:3080`）；**token 每次重启都变、用户隧道脚本自动抓最新，绝非 bug**。我**绝不写死 token、绝不把 token 过期当 bug、绝不让用户手动贴 token**。**3080=任务实例（用户用，不随便重启）；3083=我的自测实例（tmux 起、token 动态抓、无头 Chrome+CDP 端到端验证）**。Host 侧 `src/*.mjs` 无热重载，**改完先在 3083 重启验证通过，再请用户重启 3080**。
> - **当前缺口（2026-12-05 三次更新：Manager 已装 + M0-19 已落地）**：DGX 本机 `:8188` 已起**真 ComfyUI**（现 PID 2090667，master `1e719279f`，v0.45.0，`~/ComfyUI/venv`，日志 `~/ComfyUI/comfyui-8188.log`），`m0_env_attest.mjs --endpoint http://127.0.0.1:8188 --comfy-root ~/ComfyUI` 实测 `verdict:ACCEPT_REAL_COMFYUI`、`comfy_commit=1e719279f56558b2c6d5d2f2aa590b197559f1f6`、自定义节点 `ComfyUI-LTXVideo@ced6bad`（v1.1.1，含 STG attention fix）+ `ComfyUI-GGUF`（UnetLoaderGGUF，需 pip `gguf>=0.13.0`）、`vram_total=130593890304` B（≈121.6G 统一内存，GB10 口径，`nvidia-smi` 显存字段仍 `N/A`）。§0 表里"本机 `:8188` 为假 ComfyUI、NVML 失败"两格就此过时。**真机出图已双路径实测通过（2026-12-05，用户裁决 vLLM 共存不冲突、一起跑）**：① LTX-2.5 T2V 走 STGGuiderAdvanced（上游 ced6bad fix 后）出 17 张 512×512 PNG；② Qwen-Image 图像模型（provider 默认图 `graphOf` 路径，GGUF+TE+VAE 三件套已下载）出 512×512 PNG（穿黄雨衣小狐狸）。~~真实出图被 vLLM 占卡阻塞~~ **已证伪**：vLLM（qwen4-35b-nvfp4，:8090）与 ComfyUI 共存无冲突，二者同跑出图正常。**ComfyUI-Manager 已安装（2026-12-05，用户裁决"装"）**：pip 包 `comfyui_manager==4.2.2`，`/v2/manager/version` 实测返回 `V4.2.2`；**V4 只注册 `/v2/*` 路由**（`getlist`/`boot`/`notice`/`policy`/`settings` 等裸路径与 `/v2` 前缀均 404），与 V3 git-clone 装法的裸路径全通形状分叉——provider 现按裸路径探测、在 V4 上如实回报 unverified（不冒充，attest 已录三个修复选项）。**M0-19 Client 半已落地**：`dsh-media-core/client.js`（浏览器 artifact，零宿主包 require／零 iframe／零 storageDomain／全 `--dsw-alias-*` token）+ `--case ui-slots` 判据注册（pass=15，含 anti-vacuity 三变异反证；活体浏览器 `Slots.listSubTree` 复核诚实 skip）。证据 `docs/attest/gen-dgx-2026-12-05.json`。

## 0. 取证边界（先看这张表）

| 断言 | 状态 | 取证方式 |
|---|---|---|
| `attachController` 在非 scoped context 注册后可服务全部 owner | 契约文本如此，运行时 **未验证** | Spike A（§3.1，含未知 kind 与 unowned 可见性一并实测） |
| `owner` 省略＝unowned，任何 caller 可见可控 | 契约文本明示 | `JobSpec.owner?` + `list/get/read/kill` 的 caller 语义 |
| provider 出网走自带受控 worker（`ctx.subprocess.spawn` + stdio NDJSON）；插件自定义 Service（`media`）能否被别的 bundle `inject` | 前者设计决定、能力已核；后者 **未验证** | `subprocess` inspect（`SubprocessSpawnSpec.stdio` 支持 `pipe`）；Spike A 附带核 Service 注入（退路见 §1.5） |
| `storageDomain` 无 append 原语、`update` 要求 key 已存在 | 已核 | `KvTable` 签名（`put/get/entries/keys/size/delete/deleteMany/update` + `DomainGlobal`） |
| `webServer` 的 Range/206 | **可实现**（`resource` 返 Fetch `Response`，宿主 `writeHead` 原样透传）；仅 `WebRoute.handler` 裸 `ServerResponse` 形态 **未验证** | 主方案 §10.1/§23.6-3 已核；本轮 inspect 把 `handler` 的第二参渲染成 `{type:'server-response', rpcId, result}` → 该条 M1 前置实测，不过则退化为整取（§2.8） |
| ComfyUI-Manager `Security-Level` 头服务端语义；Unsloth `/api/train/start` 请求体与导出 REST | ~~均 **未验证**~~ → **均已由 2026-12-03 真机 + 源码取证判定**：该头**服务端不读**（差分实验状态码一致、源码 0 命中）；Studio 实况 **605 paths / OpenAPI 3.1.0**，`start` 82 字段、`stop{expected_job_id, save=true}`、导出 REST 齐备 | **B2 / B3 已解除**（原＝Spike U），证据 `docs/attest/manager-geekpro-2026-12-03.json`、`docs/attest/manager-before.json`、`docs/attest/unsloth-openapi-2026-12-03.json`；结论全文见主方案 §23.9，本文 §8 |
| Manager 路由族怎么探（`/v2/*` vs 裸路径）、`getlist` 能否裸调 | **已实测判定**（custom_nodes 装法＝裸路径 V3.44 全通、`/v2/*` 恒 404；`getlist`/`getmappings` 不带 `mode` **500**） | 同上（`routes` 与 `verdict.must_fix` 两段）；落点 §3.3、M1-06/07。**（2026-12-05 已验：DGX pip 装 V4.2.2 后只注册 `/v2/*` 路由——`/v2/manager/version`、`/v2/customnode/installed`、`/v2/manager/db_mode`、`/v2/snapshot/get_current`、`/models` 返回 200；`getlist`/`boot`/`notice`/`policy`/`settings` 两种前缀均 404。与 V3 裸路径形状分叉，provider 在 V4 上如实报 unverified，修复选项录于 attest `provider_adaptation_gap`）** |
| Studio **运行时行为**：`start` 响应体里 `start_request_id/job_id` 从哪读、`stop{save:true}` 是否真落 `checkpoint-*`、`/api/train/stream` 是否存在 | **未验证**（本轮只读 `/openapi.json`，未发起任何训练/导出） | M4-00 由"抓包"缩为"**真机跑通一次小训练**"（§5-B3、§8-四） |
| 本机 `:8188` 为假 ComfyUI（`0.46.0-fake` / `RTX 5060 Ti (FAKE)` / Manager 路由 404）、`nvidia-smi` NVML 失败；附件只认 `png/jpeg/webp/gif`（视频须抽帧成图才进模型上下文） | 已核实 / 已核 | 实时探测；`ImageMediaType` 声明 |

---

## 1. 模块与包边界

### 1.1 bundle 划分

| bundle | 层 | 职责（单一） | 宿主能力（inject） | 零依赖怎么守 |
|---|---|---|---|---|
| `dsh-media` | seam（纯库，无 `apply`） | 全部 zod schema 与 TS 类型的**唯一事实源**：`GenerationSpec / MediaProvider 契约 / Progress / AssetRef / RunRecord / StatEvent / AssetManifest / AuthDescriptor / FailureCode`；不注册 Service、不碰 `ctx` | 无 | 只 import Node 内置 + 相对路径；`dependencies` 字段**不得存在** |
| `dsh-media-core` | Host | provider 注册表与能力协商、队列（幂等键/租约三档/心跳/配额归还/父子链/夜间档）、资产库与内容寻址、`media_runs` + `media_stats` 两本账、`refPaths` TTL 清扫器、egress 唯一出口、显存准入（§2.9）、四个工具、actionCard、投影、`webServer` 媒体路由、系统提示词慢变段、skill 注册、fleet（含 `observationOnly` 判定） | `tools, sessions, storage, storageDomain, sessionProjections, credentials, approval, userQuestions, webServer, attachments, jobs, skills, systemPrompt, commands, authorization, fs, sandboxPolicy, subprocess`（末项系 core 代 provider 起停 worker/fleet，故比主方案 §4 的 core 行多列） | 同上；ffmpeg/adb/nvidia-smi 一律**能力探测**（真编一段 wav→mp3 才算在），禁路径判断 |
| `dsh-media-provider-cloud` | provider | 提交→轮询→取产物 型云端图像/音乐/视频适配器（OpenAI images、fal Queue、Replicate）；**不含 HTTP 客户端**，只调 core 注入的 worker 通道 | `media`（见 §1.5）, `credentials`, `subprocess`（worker 由 core 起停代持，provider 不直接 spawn，§1.3） | 同上；各家差异只体现在 `compile/submit/artifacts` 三个函数里 |
| `dsh-media-provider-comfyui` | provider + fleet | API-format 图编译与 `argBindings`、`sha16`/`comfyCommit`/自定义节点版本三重锁、`/ws` 进度（含二进制帧分流）、`/history`+`/view` 取产物、`NODE_MISSING` 诊断、Manager **只读**清单与节点/模型缺失建议 | `media, subprocess, jobs, credentials` | 同上；不 import 任何 ComfyUI 前端产物 |
| `dsh-media-provider-local` | provider + fleet | 本机常驻引擎（diffusers / ACE-Step :8190 / LTX / GGUF）：进程生命周期、`idleTimeoutMs` 释放**自有**进程、lanes＝实例数＝并行度、`/ref` 两段式声纹登记 | `media, subprocess, jobs, storageDomain` | 同上；引擎依赖装在插件自有 venv/目录，模型与权重**不进包** |
| `dsh-media-provider-unsloth` | provider + fleet | Studio 训练生命周期（REST 主干 + 文件监听产物登记 + 子进程 `cli.py` 兜底）、checkpoint/GGUF 资产化 | `media, subprocess, terminals, jobs, storageDomain` | 同上 |
| `dsh-media-provider-device` | provider | 端侧执行器：ASR / TTS 试听 / VLM 抽帧初筛（`kind: asr\|voice\|vision-eval`，M4 才引入）；经 DSH-Phone peer | `media, connection, remoteAccess, attachments` | 同上 |
| `dsh-client-ui-media` | Client | 工具行内联渲染、右栏四页签（Assets/Queue/Services/Models）、Settings、composer dock 轻控件、评审卡渲染 | client 侧模块表（`client-locale / client-ui-* / client-resources`） | Client 半只允许浏览器内置模块 + 相对路径；禁 `require('@deepseek-ai/*')`、禁 iframe、禁 `document.body` 追加 |
| `dsh-skill-media-studio` | skill | `storyboard / music / style-packs / eval` 四份剧本 + checklist | `skills` | 只含 Markdown/JSON |
| `dsh-scene-musicbox` / `dsh-scene-xtheater` | 场景 | 仅 preset 声明 + skill + prompt/风格包 + 卡片 `details` 字段与 `verbs` 参数（Q4） | `agent-preset, media-core` | **机检**：包内出现 `fetch`/`spawn`/`webServer.register`/`tools.register` 任一 → CI 红 |

### 1.2 依赖方向（单向，违者 review 打回）

单向：`scene-* → core → (seam 类型) ← provider-*`；`client-ui → core` 暴露的同一批 Host 方法。provider **不得** import core 内部模块（只能用注入的 `ProviderCtx`，§2.2），**不得**自持 fetch / 自持 subprocess 直连后端 / 写任意路径。

### 1.3 egress 唯一出口（Q3 的落地形态）

core 内 `lib/egress.js` 是**全插件唯一的出网点**，HTTP 与 subprocess 两处都收：

- 规则表（先匹配先决）：`allowlist`（service.endpoint 必须逐条登记且 `enabled`）、`deny`（**永久拒绝** `POST /free`、`POST /queue` 的 `delete` 变体、`/manager/reboot`、任何 `kill` 语义信号）、`observationOnly` 服务上的全部破坏性调用 → `EGRESS_DENIED`；
- 与 §12.1"空闲 `/free`"的冲突裁决：`idleTimeoutMs` 只允许**释放 provider 自己起的常驻进程**，不对 ComfyUI/Studio 发卸载或 kill 指令；抢占显存＝走 `ctx.approval` 的人工审批，不静默抢。每次出口调用（**含被拒的**）写一条 `media_stats` 事件（带 `rule` 命中项），构成审计闭环；

### 1.4 会话侧状态边界

- 会话内"本次生成了什么"走 `sessionProjections` 的 `mediaJobs`（从 `tool/result` 折叠，`apply` 纯同步、不关心的事件返回同一引用、schema 变即 `stateVersion++`）；全局事实走 `storageDomain` 域（§2.6）。**`ctx.jobs` 不当账本**（进程内，重启即丢 `externalId` → 远端任务变孤儿继续白占 GPU）。

### 1.5 跨 bundle 注册的未验证点与退路

首选：core 声明 Cordis Service `media`（含 `registerProvider(p)` / `listProviders()` / `egress` / `worker`），provider bundle `inject: ['media']`。**插件自定义 Service 能否被别的 bundle 注入（未验证）** → Spike A 附带实测。
退路（按序）：① provider bundle 的 `apply` 通过 core 在 `cordis.patch.yml` 里声明的 `config.providers: []` 白名单被 core 主动 `import()` 并注册（core 持有加载权，provider 只提供导出对象）；② 进程内符号表兜底（明确标为兜底，不进首选实现）。

---

## 2. 接口签名

### 2.1 `GenerationSpec`（模型可见面，归一化）

```ts
type MediaKind = 'image'|'music'|'video'|'voice'|'train'|'asr'|'vision-eval'|'dataset'
// 后三类（端侧感知/数据集）M4 才实现；M0 只注册前五种，注册表按 provider 声明协商
interface GenerationSpec {
  kind: MediaKind; prompt: string; negative?: string;
  styleRefs?: string[];                                  // 风格包 id（场景包/prompt 包提供）
  refAssets?: Array<{ attachmentId?: string; assetId?: string; role?: 'img2img'|'inpaint'|'voiceClone'|'control' }>;
  composition?: { aspect?, durationMs?, fps?, shots?, camera?, bpm?, key?, lyrics?, voiceId?, captions? };
  render?: { quality?, steps?, seed?, variants?, upscale?, format? };   // 一旦用户选定即锁，重试保真
  quota?: { maxGpuMs?, maxVramPeakMiB?, concurrency?, dailyReruns? };  // 会话级配额，落 `media_quota` 域（§11"每会话"语义），不放插件级 Config
  providerParams?: Record<string, unknown>;               // 逃生舱：只在 provider 显式声明的键内接受，未声明键 → 报错而非静默丢弃
  delivery?: { publish?: boolean, naming?, dir? };
}
```

### 2.2 Provider 契约（含 Q8 直取型支路）

```ts
interface MediaProvider {
  name: string; label: string; version: string;                 // name 唯一，进能力矩阵
  capabilities(): ProviderCapability[];                          // 见 §2.3，进系统提示词慢变段
  probe(ctx: ProviderCtx): Promise<{ ok: boolean; version?: string; reason?: string;
                                     queueDepth?: number; vram?: {totalMiB:number, freeMiB:number} }>;
  compile(spec: GenerationSpec, ctx: ProviderCtx): BackendTask;  // 纯翻译，零副作用；内部校验 recipe sha16 / requires
  submit(task: BackendTask, ctx: ProviderCtx): Promise<SubmitResult>;
  watch?(externalId: string, ctx: ProviderCtx): AsyncIterable<Progress>;  // 必须能退化为 poll
  poll?(externalId: string, ctx: ProviderCtx): Promise<ProgressSnapshot>;
  artifacts(handle: ArtifactHandle, ctx: ProviderCtx): Promise<AssetRef[]>;
  cancel?(externalId: string, mode: 'soft'|'hard', ctx: ProviderCtx): Promise<{ applied: boolean; note?: string }>;
  models?: { list(ctx): Promise<ModelRef[]>; install?(ref, ctx): Promise<TaskRef>; remove?(id, ctx): Promise<void> };
  train?:  { start(ds: DatasetRef, opts: TrainOpts, ctx): Promise<TrainHandle>;   // 仅 unsloth，M4。2026-12-03 真机已解除 B3：字段名取自 openapi（主方案 §12.2）
             logs?(id, ctx): AsyncIterable<string>; checkpoints?(id, ctx): Promise<CheckpointRef[]>;
             export?(id, kind:'lora'|'merged'|'gguf'|'diffusion-lora', opts, ctx): Promise<ExportHandle> };  // REST 齐备（/api/export/export/*）；cli.py 降为兜底
}
// Studio 的 pending 握手态（provider 内部必须建模，不外泄成第 4 种 Progress 状态）
type TrainSubmitHandshake =
  | { kind:'handshake'; startRequestId: string;                 // POST /api/train/start 拿到（响应体是空 schema ⇒ 取值路径未验证，M4-00 闭合）
      poll(): Promise<{ state:'pending'|'accepted'|'rejected'; jobId?: string; error?: string; errorCode?: string }>;
                                          // GET /api/train/start-requests/{id} → TrainingStartRequestStatus
      acknowledge(): Promise<void>;      // POST .../acknowledge
      cancel(): Promise<void> }          // POST .../cancel   ← 未 accepted 前的撤回，不是"取消训练"
  | { kind:'running'; externalId: string }
// Q8：同步型后端（OpenAI images / A1111 / TGI）走直取型
type SubmitResult =
  | { dispatch:'queued'; externalId: string; estimate?: { gpuMs?: number; queueWaitMs?: number } }
  | { dispatch:'inline'; handle: ArtifactHandle; estimate?: { gpuMs?: number } }   // 无 externalId、无 watch
type ArtifactHandle = { runId: string; externalId?: string; inline?: { tempPaths: string[] } }
type Progress = { state:'queued'|'running'|'succeeded'|'failed'|'cancelled';
                  percent?: number; node?: string; etaMs?: number; channel?: 'stdout'|'stderr'|'log'; text?: string }
interface ProviderCtx {                       // core 注入的受控面，provider 拿不到裸 fetch/fs
  readonly runId: string; readonly sessionId: string; readonly signal: AbortSignal;
  readonly tempDir: string;                   // 唯一可写目录，由 core 建与回收
  readonly log: (level:'info'|'warn'|'error', text:string) => void;   // 出口已过脱敏
  readonly http: WorkerHttpClient;            // §2.4，全部请求经 core 的 egress 规则表
  readonly secrets: { resolve(ref: string): Promise<string> };        // 只给 worker 用，provider JS 不参与拼头
  readonly clock: () => number;
}
```

`core` 侧对 provider 的三条硬校验（不合规即 `RECIPE_DRIFT` / `BAD_SPEC` 拒跑，不许出货）：`submit` 前锁三重（`recipeSha16` + `comfyCommit` + 自定义节点版本集合）；`artifacts` 落库时 core 用 `node:crypto` 与自研/ffprobe 探针**实测** `sha256/bytes/dims/durationMs`，与 provider 自报值对账，不一致 → `truth.mismatch` 且 `publish` fail-closed（Q11）；缺依赖 → 503 语义如实拦截，绝不用占位文件冒充成片。

**ComfyUI provider 的 poll 面定稿（2026-12-03 首张真图实测，`docs/attest/gen-geekpro-2026-12-03.json` 的 `apiContract`；主方案 §7.1-1 是同一条的设计依据）**：`poll()` 的**主观测端点是 `GET /api/jobs?offset=&limit=`** —— 一列贯穿 排队／运行／历史，`status ∈ in_progress|completed|failed`、**ms 级 `execution_start_time/execution_end_time`**、产物指针 `preview_output{filename,subfolder,type,metadata{kind,width,height},nodeId,mediaType}`、机器可读 `execution_error{node_id,node_type,exception_type,exception_message,traceback}`、`pagination{offset,limit,total,has_more}`；`GET /history/<prompt_id>` 退居两个专职（逐节点产物 + `execution_cached` 缓存诊断，后者是 §2.7 那条硬判据的唯一数据源）；`GET /queue` 只作 **debug 对照**——它的 5 元位置组没有 status 字符串、没有任何执行时间戳、没有产物指针、没有分页与历史，还会逐项回显 ≈1.4 KB 全量 workflow。三条实现结论：① **`watch({channel:'poll'})` 单条通道就能算出 `gpuMs` ⇒ websocket 不是计量的前置条件**（`/ws` 只服务实时进度与预览帧）；② 失败分类直接吃 `execution_error` 的 `node_id/node_type/exception_type/exception_message`，**不再从 HTTP 状态码猜**（提交期校验错才回 400 + `node_errors`，本次两次运行期失败都是这样归到 `RECIPE_DRIFT`，见 §8 第 14 行）；③ `limit/offset` 无 status 过滤、无逐节点进度 ⇒ 面板的"运行中"计数由 provider 侧从 `in_progress` 过滤，逐节点进度仍只能来自 `/ws`，**拿不到就显示未知，不许用 0 冒充**。老版本无 `/api/jobs` 的回落不变（`/queue` + `/interrupt`，主方案 §19-6），但那一档的 `gpuMs` 只能 worker 自测并在 `usage.source` 标 `reported`，**回落不等于等价**。

**训练侧两条建模要求（2026-12-03 真机取证后写死，主方案 §12.2 / §23.9-二）**：

1. **`pending` 握手态归 provider 内部消化**：Studio 的 `POST /api/train/start` **不是"提交即开跑"**——它产出 `start_request_id`，配 `GET /api/train/start-requests/{id}`（`state ∈ pending|accepted|rejected`，带 `job_id/error/error_code`）、`POST .../acknowledge`、`POST .../cancel` 三条端点。provider 必须：`submit()` 内部把握手跑完再回 `{dispatch:'queued', externalId:job_id}`；**`pending` 期间不得把 run 报成 `running`**（否则 §17.2 取消率的分母被虚增）；`rejected` 落 `failure` 并带 `errorCode`；握手超时用 `ctx.signal` + `deadline` 收口，超时**先发 `.../cancel` 撤回握手**再落 `TIMEOUT`，不能留一个可能随后被 accept 的孤儿。`externalId` 在 `pending` 期用 `start_request_id` 占位（`media_runs.recovery` 里两个 id 都存，重启后能续握手）。**（未验证）**：`start` 的 200 响应体在 openapi 里是空 schema `{}`，`start_request_id`/`job_id` 的确切取值路径待 M4-00 实测闭合——**在此之前该字段路径写成可替换映射层，不进契约测试**。
2. **`cancel(mode)` 与 `stop.save` 的映射必须显式**：`POST /api/train/stop` 的 body 是 `{expected_job_id: 必填, save: bool 默认 true}` ⇒ **服务端默认行为是"先落盘再停"**。词表照 §23.2 仍统一 `soft|hard`（`capabilities.cancelModes` 声明支持哪档，§2.3），映射固定为：**`soft` → `{save:true}`＝保留已完成部分并落 checkpoint，且必须等 save 跑完才算取消完成、才归还显存与配额**（这是"慢取消"，UI 要显示"保存中"，`gpuMs/vramMs` 继续累计，租约不得提前归还）；**`hard` → `{save:false}`＝丢弃、不留 adapter**。两条纪律：① **`expected_job_id` 必填**，core 从 `media_runs.externalId` 带上，缺失不许发（乐观并发校验，防停错 job）；② **不许依赖服务端默认值**——provider 永远显式写 `save` 字段，因为"忘传＝自动落盘"会让 `hard` 语义悄悄变成 `soft`。**（未验证）**：`save:true` 真写出 `checkpoint-*`、以及"save 完成前显存不释放"两条只到 schema 层，M4-00 实测后才能进验收断言。diffusion 侧同构（`POST /api/train/diffusion/stop` body 可省、只有 `save` 默认 `true`）。

### 2.3 能力矩阵与鉴权 descriptor（可组合，不做枚举）

```ts
interface ProviderCapability {
  kind: MediaKind; model: string; modes: string[];
  maxRefs: number; maxVariants: number; styles?: string[];
  needs?: string[];                                   // 'ffmpeg' | 'nvidia-smi' | …（能力探测结论，非路径）
  vramProfile?: { peakMiB: number; warmMs?: number; wallMs?: number };  // 单位统一 ms / MiB（§23.2）；主方案 §3.9 示例仍写 warmS/wallS，见 §7-6
  watch?: 'ws'|'sse'|'poll'|'none';                   // 编排层据此选路，差异不外泄
  cancelModes?: Array<'soft'|'hard'>;                 // 不声明＝core 只按 hard 处理并在 UI 说明
  directOnly?: boolean;                                // 直取型（无 externalId）
}
type AuthDescriptor =
  | { type:'none' }
  | { type:'basic'|'bearer'; credential: string }                       // credential 是 ref 名，不是明文
  | { type:'header'; name: string; scheme?: string; credential: string }
  | { type:'query'; name: string; credential: string }                  // （未验证：少数后端用 query token）
  | { type:'oauth'; flow: string }                                      // 复用 core inject 的 `authorization.registerFlow`（与主方案 §4/§7.1 对齐补齐；flow API 形态 **未验证**）
```

**两条与真机实测相关的约束（2026-12-03，主方案 §23.9）**：

- **没有、也不许加 `{type:'header', name:'Security-Level'}` 这一档**：ComfyUI-Manager 服务端**不读**该头（源码 0 命中 + 差分实验状态码一致，主方案 §13-3），危险度只由服务端 `config.ini` 的 `security_level` / `allow_git_url_install` / `allow_pip_install` 决定，**改它要停机改文件再重启**（后两个还额外要求 loopback `--listen`，**未验证**）。⇒ descriptor 里出现"用请求头控制危险度"的任何写法一律 review 打回；fleet 的 `probe()` 只**读取并如实显示**档位（连同 `network_mode` / `db_mode`），并在 UI 上把"要改档 = 停机重启"写清楚。白名单与格式校验仍在插件侧本地做（M1-07 判据不变）。
- **Studio 用 `{type:'bearer', credential}`，但 `credential` 应当是**长期 API key**（`POST /api/auth/api-keys {name, expires_in_days?}` 的 `key`，**只回显一次** ⇒ 拿到就立刻进 `ctx.credentials`，不进配置明文、不进日志、不进 git），不是 session token**：session token 会过期且要 `refresh`，把它当凭据会让 fleet 持有刷新逻辑（多一处失败态）。train/export 全 `HTTPBearer`，无 token → `401 {"detail":"Not authenticated"}`；免鉴权只有 `/api/health` 与 `/openapi.json`。吊销走 `DELETE /api/auth/api-keys/{key_id}`。

### 2.4 core ↔ worker IPC（受管子进程，Q7 落地）

进程形态：`ctx.subprocess.spawn({ argv:[node, '<pkgDir>/worker/media-worker.js'], cwd:'<pkgDir>', stdio:{stdin:'pipe',stdout:'pipe',stderr:{maxBytes:1<<20,spill:{maxBytes:1<<24}}}, graceMs:3000, env: 白名单 })`；一条 stdio 上一套 **NDJSON 帧**（`\n` 结尾，单帧 ≤ 64 KB，超限走 `fileRef`）。worker 不监听端口、不读 env 里的密钥、不写 `tempDir` 之外路径（env 白名单实测 `[HOME,LANG,PATH]`）。

**spawn 段的两条托管纪律（Lane C 实测回填，`spikes/m0-02-egress/`）**：① **整组托管是 spawn 契约的一部分**——Linux 进程组 / cgroup scope（`linux-scope`），Windows 走 **Job Object**（`dsh-subprocess-local` 的 `launchWindowsJob`/`probeWindowsJob`，由 runner 独占 Job handle，**先探能力再用**），**不许自己拼 `Start-Process`**（真机实测 `Start-Process` 起的子进程会被 sshd 连带杀死，主方案 §23.9-三②；`wmic` 本机已移除）；`terminate()` 必须**整组** SIGTERM→`graceMs`→SIGKILL，并配 `waitForExit()` 断言托管范围为空。② **worker 自己 spawn 的子进程必须有 stdin-EOF 看门狗**——`stdin` 的 `end`/`close` 一到就 abort 在途并 `exit(0)`，否则 kill -9 父进程后会留下 `ppid=1` 且日志继续涨的孤儿（Lane C 对照组实测，详见本节末"实现约束"）。

| 帧 | 方向 | 关键字段 | 语义 |
|---|---|---|---|
| `hello` | w→c | `protocolVersion, pid, caps:['http','download','sse','ws','multipart']` | core 校验版本与能力，缺能力 → 该后端降级或拒用。**实现范围（Lane C 实测）**：本 spike 只实现 `http`/`download`/`multipart`，`sse`/`ws` 属"**已声明未实现**"——`sse_open`/`ws_open` 一律回 `err{code:'BAD_RESPONSE', stage:'dispatch', detailRedacted:'unknown op …'}`，SSE/WS 的帧闭环排到 **M0-15**。core 的 caps 门禁用 `REQUIRED_CAPS=['http','download','multipart']` 实测过（伪造 `protocolVersion=99` 的 hello → 拒 + `terminate()` + 重新拉起）；caps 声明与实现范围不符时按"声明了就必须能应答或明确回 `BAD_RESPONSE`"处理，不许静默挂住 |
| `req{op:'http'}` | c→w | `id, method, url, headers, authRef?, authKind?, idemKey?, bodyJson? \| bodyFile?, multipart?, timeoutMs, deadline, traceId` | 单跳请求；**core 先过 §1.3 规则表**，拒绝则根本不发。`idemKey` 是**帧上的显式字段**（＝`RunRecord.idemKey`，供后端幂等与 §3.2-5 的重放判定）——Lane C 实测原表没给它位置，只能借 `x-idem-key` 头传，各家头名会漂。`authKind` 由 core 从 §2.3 `AuthDescriptor` 归一化下发（`type:'header'\|'query'` + `scheme?` + `name?`），worker 只照它拼头，**不许从 `authRef` 的名字猜**（实测把这两项落在了 `auth_grant` 的 `scheme` + `placement:'header'\|'query'` 上，二者择一即可，但必须显式） |
| `req{op:'download'}` | c→w | `id, url, headers, authRef?, authKind?, idemKey?, expectedSha256?, maxBytes, timeoutMs?, deadline?, dest:'temp'` | 二进制流式落盘（tempDir 内 `wx`+`0600`），完成回 `resp{fileRef, bytes, sha256, contentType}`；`maxBytes` 越界 → `err{MAX_BYTES_EXCEEDED}`、`expectedSha256` 对不上或落盘 hash ≠ 线流 hash → `err{HASH_MISMATCH}`，两者都**先删残档再回错**（实测不留半档）。`timeoutMs`/`deadline` 与 `http` 同义——Lane C 实测原表只给 `http` 配了超时，下载可以永久挂住；worker 取 `timeoutMs`、`deadline-now`、自身默认三者最小 |
| `req{op:'sse_open'\|'ws_open'}` | c→w | `id, url, headers, authRef?, authKind?, cursor?, lastEventId?` | 长连接；服务端断开由 worker 指数退避重连并带上 `cursor`。**M0-02 spike 未实现**（caps 里声明了也照样回 `err{BAD_RESPONSE, stage:'dispatch'}`），帧形状与重连语义随 **M0-15** 定稿 |
| `ev` | w→c | `id, seq, kind:'sse'\|'ws'\|'progress'\|'binary-frame', data? \| fileRef?, size?` | `seq` 单调，core 记录进 `media_runs.recovery.wsCursor` 以便重连补发（同 **M0-15** 未实现） |
| `resp` | w→c | `id, ok:true, status, headers, json? \| fileRef?, sha256?, timing:{ttfbMs, wallMs}, bytes` | **落盘字段全篇统一为 `fileRef`（相对 tempDir，由 core 拼 tempDir 解析）**；绝对 `path` **不是契约字段**（Lane C 实测 worker 为取证同时回了 `path`，读侧不得依赖，`download` 的完成语义也按 `fileRef` 写）。`json` 只在整帧 ≤ 64 KB 时内联，否则一律 `fileRef` + `sha256`（实测 2 MB multipart 的 `bodyFile`/`fileRef` 两条路都通、64 KB 帧上限真会拒）。计量字段（`wallMs/ttfbMs`）由 worker 观测、core 采信为 `usage.source:'reported'` |
| `err` | w→c | `id, ok:false, code, stage, retryAfterMs?, reason?, detailRedacted` | `code ∈ DNS/TLS/PROXY_TLS/CONNECT_TIMEOUT/READ_TIMEOUT/ABORTED/BAD_RESPONSE/WHITELIST_DENIED/RATE_LIMIT` **+ Lane C 补的 `MAX_BYTES_EXCEEDED`/`HASH_MISMATCH`/`AUTH_DENIED`/`AUTH_TIMEOUT`**。`stage` **必填**：实测词表 `http\|download\|dispatch`，core 归一到 §2.6 `failure.stage` 时 `http\|download → fetch`、`dispatch → compile`——原表要求"末段 `TIMEOUT` 带 `stage`"却没给 `err` 这个字段。`MAX_BYTES_EXCEEDED`/`HASH_MISMATCH` 是补 `download` 自带 `maxBytes`/`expectedSha256` 却无码可用的洞；鉴权类失败一律 `AUTH_DENIED`（ref 解析失败/ticket 已用/未知 req）或 `AUTH_TIMEOUT`（grant 没在预算内回来，实测 worker 侧 10 s 超时），Lane C 当年因无码只能借 `BAD_RESPONSE` + `reason{unknown-request\|ref-mismatch\|ticket-consumed\|ref-unknown}` 回，`reason` 作为诊断字段保留 |
| `hb` | w→c | `pid, rss, activeRequests, lastTickAt, queueDepth` | 每 2 s 一拍。**判死是两套独立口径，不许混算（Lane C 实测）**：① **进程退出即时判定**——exit/`done` 事件一到就 `WORKER_LOST` + `terminate()` + 重启 + 从 `media_runs` 重放未终态 run（`idemKey` 命中即不重复提交），实测 kill -9 后 **~45–46 ms** 拉起新 worker（预算 600 ms ＝ 2×300 ms 心跳）；② **心跳停滞判定**——`silence > hbMissLimit(3)×hbIntervalMs` 才判 `WORKER_LOST`，实测 `SIGSTOP` 冻结在 **3.3 拍**（1005 ms > 900 ms）被抓到。"2 个心跳周期内拉起"只约束 ①；把它读成"②也得在 6 s 内判完"就是原表自相矛盾之处（`每 2 s` × `连丢 3 拍` 本身已是 6 s），见 §3.2-5 拆开的两条 |
| `cancel` / `cancel_all` | c→w | `id?, reason` | 单请求取消（worker 侧 abort socket，回 `err{code:'ABORTED'}`；实测 ~5–7 ms 回帧、服务端在 cancel 后 ~3 ms 观测到 abort，预算 3 s）/ worker 回收与插件卸载前清空在途。**`cancel_all` 必须有 ack**：worker 回一帧 `resp{ok:true, drained}`（`drained` ＝收到帧时的在途数），**disposer 拿到它才继续收进程**，据此确认在途已排空；重复 `cancel` 是记录在案的 no-op，core 侧另有 `cancelTimeoutMs` 硬超时兜底（见本节末"实现约束"） |
| `auth_acquire` / `auth_grant` | w→c / c→w | 请求 `{frame:'auth_acquire', id, authRef, ticket}` → 回包 **`auth_grant{id, ok:true, headerName, scheme?, placement:'header'\|'query', fileRef}`**，拒绝 `auth_grant{id, ok:false, code:'AUTH_DENIED', reason}` | **鉴权头唯一注入点在 worker 内**：core 只传 `authRef`，worker 带**关联 `id`**（对不上未决 `req` 的 acquire 一律拒）+ 一次性 `ticket` 反查取值、就地拼头。**ticket 由 core 签发、core 验真**——worker 自生成则 core 无从验真；Lane C 的实测实现是次优等效形态：ticket 由 worker 生成，core 用 `req.id → authRef` 反查 + `(id, ticket)` **首见登记、再见即拒（单次消费）** + 未决 `req` 之外一律拒 闭环，验真强度弱一档（**列入真宿主复验项**）。失败形态必须可辨并各回一条 `reason`：TTL/作用域到期（req 已终态或未决表里没有该 id）、ticket 已消费、`authRef` 与 req 记录不符、ref 解析不出凭据。**凭据值经 `fileRef`/fd 传，不回明文**：core 在 tempDir 内 `wx`+`0600` 写一次性文件（`auth-<id>-<rand>.token`），grant 只带相对名，worker 读完立刻 `unlink`（实测 `fs.rmSync(force)`）；明文回包（`headerValue`）只作为 `authGrantMode:'ipc'` 调试档存在，**进产品路径一律 review 打回**——它会让 grant 帧本身成为泄漏面（Lane C 实测 ipc-mode 每个鉴权请求稳定 2 命中，改 fileRef 后**所有帧 0 命中**、服务端仍验到原值）。明文不落 worker 内存之外、不进 stderr（注册脱敏串表 + 单测 grep） |

取消与保真：`cancel(mode:'soft')`＝保留已完成部分产物（provider 声明支持才有；Studio 上＝`POST /api/train/stop {expected_job_id, save:true}`，**要等落盘完成才算取消完成**，§2.2 第 2 条）；`hard`＝丢弃（Studio 上＝**显式** `save:false`，服务端默认是 `true`，不可依赖）。core 超时兜底覆盖 `directOnly` 与不实现 `cancel` 的后端。

**worker `err.code` → `FailureCode` 唯一映射点（core 侧，未映射一律 `BAD_SPEC`）**：`WHITELIST_DENIED → EGRESS_DENIED`（§1.3 规则表命中）、`TLS|PROXY_TLS → PROXY_TLS`、`DNS|CONNECT_TIMEOUT|READ_TIMEOUT → TIMEOUT`（**必须带 `stage`**，词表见上表 `err` 行）、`RATE_LIMIT → RATE_LIMIT`（带 `retryAfterMs`）、`ABORTED →` 不写 `failure`（落 `cancelled`，`cancelledBy` 按发起方）、`BAD_RESPONSE → BAD_SPEC`（4xx 由 provider 细分）、**`MAX_BYTES_EXCEEDED → BAD_SPEC`（我们的 `maxBytes` 收口越界，属规格问题而非对端故障）、`HASH_MISMATCH → BAD_SPEC` + 残档必删、`AUTH_DENIED|AUTH_TIMEOUT → AUTH`**（M0-06 taxonomy §3 已含 `AUTH`，Lane C 之前无码可用）。

**实现约束（Lane C 实测，`spikes/m0-02-egress/` verdict PASS；这些不许只留在 spike README 里）**：

- **`owner` 必填**：`ctx.jobs.start()` 省略 `owner` ＝ unowned job，任何 caller 可见可控（跨会话越权）。core 侧断言 `owner !== undefined` 否则抛（§2.5 同条）；Lane C 在托管路径上复核——worker/provider 的每次 spawn 都归属到发起它的 run/owner，没有一条匿名拉起。
- **`cancel` 自带硬超时且幂等**：Lane C 实测 3 次 `cancel` 只产生 **1 个** `err{ABORTED}`（~6 ms）、后两次是记录在案的 no-op（`duplicate:true`）、run 上只有 **1 条** `cancelled` 事件；worker 被 `SIGSTOP` 卡死时 core 在 `cancelTimeoutMs` 到点（实测 400 ms 预算 → 401 ms 落地）**本地强制结算**（`forced:true`、run 仍落 `cancelled`、`failure:null`），**owner Agent 的 teardown 永不等待卡死的 worker**。因此 `cancel()` 返回 `{applied, settledWith, tookMs, duplicate, forced}`，不是 `void`。
- **provider 绑 worker 生命周期**：worker 自己 spawn 的任何东西（本地 helper、引擎 CLI）必须有 **stdin-EOF 看门狗**——`stdin` 的 `end`/`close` 一到就 abort 在途并 `exit(0)`。Lane C 对照组（无看门狗）复现了 bug：kill -9 wrapper 后 provider 存活、**ppid=1**、日志继续涨到 343 B；实验组 **~21 ms** 自杀、日志冻结。托管路径的 `terminate()` 则把 worker 名下那 1 个子孙清零（`rangeEmpty:true`）。
- **registry 不执行 `outputLimitBytes`**：`ctx.jobs` 声明 200 B 实测返 300 B（Spike A 结论，Lane C 复核成立）⇒ **截断必须在我们自己的呈现/回包层做**，不能指望宿主：超限 payload 落 tempDir 文件，帧内只回摘要 + `preview` + id + `truncatedBy:'core.outputLimitBytes'`（实测 8 KiB inline JSON → 落 `out-*.json`，回包 **653 B ≤ 2048 B**，全量仍可从 `fileRef` 取；≤limit 的载荷不误伤）。M0-14 的"≤2 KB 工具返回"契约靠这一条成立。
- **整组托管与孤儿证据的口径（如实保留）**：`terminate()` 必须整组信号 + `waitForExit()` 断言托管范围为空（本 spike 以 `detached:true` + 进程组信号做 `ctx.subprocess.spawn` 的等价替身）。**GPU 侧证据未取到**：本机 `nvidia-smi --query-compute-apps` 与 `--query-gpu` 都返回 `Failed to initialize NVML: Unknown Error`（与 §0 本机 NVML 失败一致）⇒ **显存回落 / compute-apps 前后差值 ＝ 未取到**。Lane C 只给了进程级证据：被 kill 的 worker pid 从 `/proc` 消失（非 `Z`）、`processGroupMembers(pid)` kill 前后恒为 0、无子孙被 re-parent 到 pid 1、`waitForExit()` 托管范围为空。**进程级证据不得写成显存归因证据**；真宿主（NVML 可用）复验时要把 `gpuComputeApps()` 的前后差值升为断言，才谈得上 §2.9 显存准入的闭环。

### 2.5 作业面（`ctx.jobs` 的合法用法）

- **不自建 `JobRegistry`**：它是 abstract Service 且**一个 context 仅一个实现、不可替换**，重复加载会抛。我们只做三件事：`attachController('media')`（必须在**非 scoped** 的插件级 context 注册，否则跨会话 owner 无法 collect）、`start(spec)`、`kill/wait/read/remove`。`spec` 形状：`{ kind:'media', label:'<provider>:<recipe>@<rev> <kind>', owner: sessionId, toolCall?, outputLimitBytes?, run(job)→{cancel, done} }`；
- **`owner` 一律显式赋值**：省略＝unowned job，任何 caller 可见可控（跨会话越权风险）。实现里加断言：`start` 的 spy 观察到 `owner === undefined` → 直接抛，单测覆盖；
- `start` 在无 attached controller 覆盖该 owner 时会被**拒绝** → 注册表必须在 `apply` 早期 attach，且 `start` 的拒绝要归类成可执行错误（`NO_CONTROLLER`，提示"core 未加载或被禁用"）；
- owner 的 live Agent 析构 → cancel 并 await job（`settled.cause:'teardown'`）。**我们不接受"会话一关就把远端 ComfyUI 任务丢成孤儿"**：`run()` 的 `cancel` 里必须先调 provider `cancel(hard)` 并把 `media_runs` 落成 `cancelled`，远端取消失败则标 `orphan_suspect` 并在下次 boot 的 reconcile 里重试；
- 输出环复用：`read(id)` 让模型游标与 UI 观察者读同一段字节；日志禁整读，一律 `readAt(from)` 续读。

### 2.6 `storageDomain` 域清单与两本账 schema

| 域 | tables | global | layout | 说明 |
|---|---|---|---|---|
| `media_runs` | `runs`, `archive` | `{ seq:number, lastReconcileAt:number }` | `per-record` | 外部运行记录（正确性必需） |
| `media_stats` | `events`, `agg` | `{ seq:number }` | `per-record` | append-only 用量事件流 + 派生聚合 |
| `media_assets` | `manifests`, `bySession`, `deleted` | `{ indexVersion:number }` | `per-record` | 资产 manifest + 反向索引 + 回收站 |
| `media_models` | `refs`, `origins` | `{ lastProbeAt:number }` | `per-record` | 模型身份/来源/sha256/`usedBy` |
| `media_services` | `services`, `egress_log` | `{ bootId:string }` | `single` | fleet 台账（**不当外部任务账本用**）+ 出口审计 |
| `media_quota` | `sessions`, `hosts` | `{ day:string }` | `single` | 会话/主机级配额：`gpuMs` 上限、显存峰值上限、并发数、日重跑次数（§11 的"每会话"落这里，**不放插件级 Config**）；扣减与"配额归还"都只动这两张表 |

`RunRecord`（`media_runs.runs`，key = `mr-<short>`；终态 30 天后搬 `archive`）：

```ts
interface RunRecord {
  runId: string; jobId?: JobId; owner: string;   // owner＝sessionId，显式（§2.5）；sessionId/turn/toolCallId 供血缘与投影
  sessionId: string; turn: number; toolCallId?: string;
  provider: string; service: string; endpoint: string;   // endpoint 必填：重启后要能找回那台机器那端口
  scene?: string;
  recipe?: { id:string; sha16:string; comfyCommit?:string; customNodeVersions?: Record<string,string>|null };  // Manager 未开启 → null +（未验证），禁拿缓存冒充（§3.9 纪律 4）
  idemKey: string;                       // spec+seed+recipe+model 归一化哈希
  attempt: number; parentRunId?: string; chainRoot?: string;   // 父子链（一支 MV 的 N 镜头）；夜间档禁重复入队读它
  dispatch: 'queued'|'inline'; externalId?: string; externalIdKind?: 'prompt_id'|'request_id'|'uuid'|'none';
  state: 'queued'|'submitted'|'running'|'cancelling'|'cancelled'|'succeeded'|'failed'|'orphan_suspect';
  cancelMode?: 'soft'|'hard'; cancelApplied?: boolean;
  cancelledBy?: 'user'|'core';           // §17.2 取消率分母只数 user；配额挂起/租约回收/owner 析构/超时兜底＝core
  lease?: { tier:'short'|'long'|'train'; holder:string; acquiredAt:number; ttlMs:number; renewAt:number };
  // 租约按时长档授予（§11）：short 预计≤10 min→10 min；long ≤2 h→30 min；train 不限→60 min（v1 只做 short/long，见 §6 裁剪）。档位取自 recipe.vramProfile.wallMs 与 spec.composition.durationMs；跨窗口领单不得沿用 10 min 租约跑长活。
  refPaths: Array<{ path:string; expiresAt:number|null; engine:string }>;   // 见 §2.6a：引擎侧落盘登记，TTL 清扫器的唯一依据
  usage: { gpuMs?:number; vramPeakMiB?:number; vramMs?:number; queueWaitMs?:number;
           source: Record<string,'measured'|'reported'> };   // 单位 ms / MiB；wall 时序不进 run（只在 stats 事件与 evidence.wallMs）
  failure?: { code: FailureCode; stage:'compile'|'submit'|'watch'|'fetch'|'persist'; detailRedacted:string;
              retryable:boolean; nextAction:string };
  artifacts: string[];                   // assetId 列表
  recovery: { lastPolledAt?:number; pollCursor?:string; wsCursor?:number; restartCount:number };
  createdAt: number; updatedAt: number;
}
```

> `media_runs` 按 `runId` 覆写，会吞掉中间态 → **只答"现在在跑什么、重启后接着跑什么"，不用于历史聚合**；一切指标的唯一数据源是 `media_stats`（§2.6、§17.2）。

### 2.6a `refPaths[]`：引擎侧落盘与真删除的闭环（主方案 §6.2 纪律 2/3）

| 项 | 规定 |
|---|---|
| 类型 | `Array<{ path:string; expiresAt:number\|null; engine:string }>`，随 `RunRecord` 存 `media_runs.runs`（**不是** manifest，因为一个 run 可能在引擎侧留下多份中间件） |
| 生产者 / 时机 | **provider 回填、core 落库**：`POST /ref` 之类的两段式接口成功返回后、`submit` 主体之前，同一条 run 写入里落表（先落表再提交，防"提交了但没登记"）；provider 只能申报 `path`，`expiresAt` 由 core 按 `consent.ttlMs`（真人 uploads 默认 72 h）算 |
| 与 GC 的关系 | TTL 清扫器**只按这张表**去引擎目录删；删除动作必须走 egress 唯一出口（HTTP 删除接口或 `subprocess`），且 `path` 必须落在该 service 登记的 `modelRoots` / 引擎目录白名单内 → 不在白名单一律 `EGRESS_DENIED`（防把别人机器上的目录删了）。删成功与失败都追加 `media_stats{kind:'purge'}`，失败另记 `failure{code:'DEPENDENCY_MISSING'...}`，**不许静默** |
| 与 `media_stats` / 幽灵资产 | 授权动作写 `{kind:'consent', actor, runId?, sessionId}`，清扫写 `{kind:'purge', rule:ttl\|revoked\|manual}`；资产删除四步（删索引 → 删实体字节 → 删派生物 → 写 `purge` 事件）缺任一步不算删除，UI 也不许显示"已删除"；`media_assets.deleted` 墓碑反向索引记已回收 assetId，幂等缓存命中 → `GHOST_ASSET` 判红（M1-09）；`consent.revokedAt` 非空 → 跳过 7 天回收站立即 purge（回收站只适用于非真人素材） |

`StatEvent`（`media_stats.events`，**append-only**）。因为 `KvTable` 无 append 原语、`update` 要求 key 已存在，追加靠三条约定：

```ts
// 1) 序号来自 global 计数器（不是表）；DomainGlobal.get() 同步、set() 异步
// 2) 零填充 seq key → 字典序 == 写入序
const seqKey = (n:number) => 'e' + String(n).padStart(12,'0');
// 3) 只 put 新 key，永不 update/delete 既有 seq；**写序固定为先推进 global 再 put**
async function appendStat(ev: StatEventBody) {            // 单写者队列串行化，杜绝同 seq 竞争
  const n = (await statsDomain.global.get()).seq + 1;
  await statsDomain.global.set({ seq: n });                 // ← 崩溃点在此：只留空洞，不留重复
  await statsDomain.table('events').put(seqKey(n), { ...ev, seq:n, ts:clock() });
}
// boot 自愈：global.seq = max(现存 keys) ；读侧容忍空洞并在导出里报 gaps
```

`StatEventBody = { seq, ts, kind:'submit'|'start'|'firstbyte'|'settle'|'cancel'|'queue_wait'|'vram_grant'|'quota'|'egress'|'card_shown'|'card_act'|'acl_denied'|'consent'|'publish'|'purge'|'scene', runId?, provider?, service?, recipe?, scene?, sessionId?, outcome?, taxonomy?, usage:{gpuMs?,vramMs?,vramPeakMiB?,queueWaitMs?}, rule?, actor?, cancelledBy? }`。后六个 kind 与主方案 §6.1/§17.2 同源，**必须一并进 seam 的 `StatEvent.kind` 枚举**（否则 §17.2 的评审耗时无数据源）。`scene`（2026-12-09 W4 扩）＝场景归因维度：rule 承载 scene_create/scene_advance/scene_charge/scene_stalled/scene_set_data/scene_add_asset/scene_drift/l2_eval，载荷带 sceneId；与既有 `scene?` 字段同义。**`card_shown` 的写入者是 core**：Client 半不持 `storageDomain`，只能经 core 暴露的 Host 方法回报"首次取用"（§7-7）。
派生聚合写 `agg`（可覆写，`derived:true`，可从 `events` 全量重算，按 provider/recipe/scene 聚合 `gpuMs`、`vramMs`、`vramPeakMiB`、`queueWaitMs`、重跑率、失败 taxonomy 分布）；`events` 是唯一真相 —— 这是 §23.3"可覆写 KV 不合格"的落地。机检：`media_stats` 的 `events` 表在测试 spy 下**零** `update/delete/deleteMany` 调用；增量消费走 `domain/changed` + 单调游标，禁止每次全扫。

### 2.7 `AssetManifest` 字段与生产者矩阵

`assetId = 'sha256:'+hex`（内容寻址，落 `$DSH_HOME/media/objects/<2hex>/<assetId>`；workspace 只放交付副本）。**必填列**：`R`＝必填、`O`＝可空但字段必须存在、`—`＝不适用。行序与字段分组与主方案 §6.3 **逐行一致**；缺必填 → core 在落库出口**拒绝落库**并归 `BAD_SPEC`，不写占位值。

| 字段块 | 字段 | 生产者 | 填充时机 | 必填 | null / 缺失语义 + core 侧校验 |
|---|---|---|---|---|---|
| 身份 | `id mime bytes` | **core**（`node:crypto`） | 产物字节落盘时 | R | 无（算不出就不出货）；sha256 与 `id` 对账不符即丢弃 |
| 实测 | `width height durationMs fps` | core（自研探针 / ffprobe） | 落库时 | R(image/video/music)；O(voice) | 探针不可用 → `null` + `truth.notes[]`（如 `NO_FFMPEG`）；面板显示"未实测"，不给假数 |
| 自报 | `reported.{bytes,dims,duration}` | provider | submit 前 | O | 给不出＝`null`；与实测不一致**以 core 为准**并写 `truth.mismatch[]`，`publish` fail-closed |
| 派生 | `preview.{poster,thumbs[],waveform}` | core（ffmpeg 派生物） | 落库后异步 | O | 无 ffmpeg → `null` + `notes:'NO_FFMPEG'`，不许造假图；面板显示"无预览"不给白块 |
| 血缘 | `lineage.{jobId,sessionId,turn,toolCallId}` | core（工具调用上下文） | 提交时 | R | 缺则拒收（断链＝不可追溯） |
| 血缘 | `lineage.{provider,service,recipe,recipeSha16,comfyCommit,customNodeVersions,graphHash,promptHash}` | **core**（配方注册表 §3.9 自算 `sha16/graphHash/promptHash`） | compile 时 | R | 后端无此概念 → 显式 `'n/a'` 字符串，禁 `0`/`''`/占位；三重锁任一不符 → `RECIPE_DRIFT`，`nextAction` 区分"图漂移"与"节点版本漂移"（不另立 code） |
| 血缘 | `lineage.{model,modelSha,seed,params}` | provider 自报 + **core 对账** | submit 前 | R | 无 seed 语义 → `null`（不许填 0 冒充）；`modelSha` 与 `media_models` 对不上 → `MODEL_MISSING` 并拒落 |
| 血缘 | `lineage.parentAssets[]` | core（解析 `spec.refAssets`） | 提交时 | R（可空数组） | 无参考＝`[]`；删上游必须留断链标记；引用已回收 assetId → `GHOST_ASSET`（§2.6a 反向索引，M1-09 判红） |
| 诚实 | `truth.{stub,placeholder,kindStub,degradation[],degradationNotice,notes[],mismatch[]}` | provider 申报，**core `truth.js` 归一化双份并定稿**（审计那份记真相、上屏那份单独） | 落库时 | R | 数组可空；`stub:true` 时 `kind` 必须 `*-stub` 且默认可见；`degradation[]`（我们主动降档）/`mismatch[]`（provider 骗我们）/`notes[]`（探针或依赖不可用）三者**不得混用**；**"全节点缓存命中"的提交不得作为资产落库**（真生成 vs 缓存回放的唯一信号是 `/history` 的 `execution_cached`，判据见主方案 §3.10 与本文 §8 第 13 行；provider 自报 `cachedNodes` 与 core 从 `/history` 读到的不一致 → `truth.mismatch[]` + `publish` fail-closed） |
| 合规 | `compliance.{aiLabel,watermark,licenseModel,licenseUsage,music[]}` | provider 声明 + **core 盖章** | 落库时；publish 前复校 | R | `licenseUsage` **必须有 `missing` 枚举值**（`commercial-ok\|non-commercial\|no-redistribution\|attribution\|missing`）；任一为 `'unknown'`/`'missing'` → `PUBLISH_BLOCKED`，卡片发布按钮同校验（Q11） |
| 合规 | `compliance.{consent{granted,scope[],evidenceRef,grantedAt,revokedAt},visibility,ttlMs,purgedAt}` | core（用户授权动作，走确认票/卡片，agent 无法自签）+ provider 回填 `refPaths`（§2.6a） | 提交前 / 落盘时 | R | **缺字段＝未授权** → `CONSENT_MISSING`，`reuse`/`publish`/`media_generate` 一律拒（fail-closed）；`visibility` 默认 `private`；`ttlMs:null`＝无期限（非真人素材）；授权凭证走 `credentials` ref 不存明文身份（Q10） |
| 取证 | `evidence.{host,externalId,wallMs,warmMs,out,attestRef}` | provider + core 补 `wallMs/out/attestRef` | 完成时 | R(image/video/music/train) | **允许 null 但必须显式写 null**；桩产物带 `evidence` 视为造假 → 回归判红；`attestRef` 指向 §4 的环境取证件 |
| 用量 | `usage.{gpuMs,vramPeakMiB,vramMs,queueWaitMs}` + `usage.source` | core 计量 + provider 观测（逐字段标 `measured`/`reported`） | 完成时 | R | 未观测 → **`null` 而非 `0`**；单位统一 ms / MiB；导出词表机检禁结算类字段名 |
| 交付 | `delivery.{publishedTo,publishedAt,aiLabeled,licenseCleared}` | core（publish 路径） | publish 时 | R | 未发布 → `publishedAt: null`（**不用 `0`**，0 是占位值） |

### 2.8 `webServer` 媒体路由（与主方案 §10.1 对齐）

`register({kind:'prefix', path:'/media/objects/', resource})`：`resource` 自己算 `Content-Type/Content-Length/ETag/Cache-Control`；ETag 用 `assetId`，`Cache-Control` 按内容寻址给长命中。

- **Range/206 非内建但可实现**：`WebResourceRoute.resource` 返回 Fetch `Response`，宿主 `writeHead(status, headers)` 原样透传 → 可自返 `206` + `Content-Range`。必须自己处理 `If-Range`/`If-None-Match`、`416`、以及 `Content-Length` 与实际读到的字节数不符。**`WebRoute.handler` 拿裸 `ServerResponse` 的形态本轮 inspect 渲染为 `{type:'server-response', rpcId, result}` → 该条（未验证）**，M1 前置实测；实测不过就退化为"只支持整取 + UI 侧预加载"并在面板说明不能拖动，**不许假装支持 206**。
- **鉴权档位不止一档**（更正本文旧版"PrincipalMap 只有 `owner` 一档"）：`WebAuthPolicy = 'anonymous'|'required'|'deny'`，可按请求 selector 决定，另有 `webserver/authorize` bail 钩子，身份是 **PeerScope**（deny 返 401/403/503）。媒体路由用 `required` + selector。
- **档位齐 ≠ 免校验**：`visibility:'session'` 以下只允许 owner 会话取用，这条**必须在 handler/resource 内自校验**（拿 PeerScope 身份比对资产 `compliance.visibility` 与 `media_runs.owner`），失败回 403 并写一条 `media_stats{kind:'acl_denied'}`（越权探测要留痕）。

### 2.9 显存/算力准入签名（对齐主方案 §12.4）

```ts
ctx.media.compute = {
  snapshot(): Array<{ device:string; vramTotalMiB:number; vramFreeMiB:number;
                      mode:'exclusive'|'shared'; admission:'observed'|'unobserved';
                      holders: Array<{ service:string|'foreign'; pid?:number; kind:string;
                                       since:number; miB?:number; attribution?:'unknown' }> }>;
  reserve(intent:{ provider:string; model:string; peakMiB:number; exclusiveGroup?:string }): Grant;   // 悲观扣水位
  release(grant: Grant): void;                     // grant 带 TTL；心跳断了的自动过期回收，防预留泄漏锁死卡
}
type GrantState = 'reserved' | 'submitting' | 'running' | 'released'   // reserve→submit 竞态锁
```

- **两态准入**：独占机（该 device 全部引擎 `managed` 且 `observationOnly:false`、`probe()` 未见外来监听）＝**强制准入**，无 grant 不许提交；共享机（存在 `external` 服务或 `--query-compute-apps` 见非我方 PID）＝**悲观预留 + 熔断**（`peakMiB × safetyFactor`；OOM 或 `vram_free` 跌破水位线即暂停该卡出队 + `VRAM_DENIED` + 明说"要么独占、要么改走 `comfy-remote`"）。**共享机上预留 ≠ 安全**：ComfyUI 默认零鉴权，邻居可直接 `POST /prompt`，我们的 grant 对他无约束力。**`submitting` 串行**：`reserve` 时同步扣减水位，`submitting` 期间对该 device 的其它 `reserve` 串行；提交失败/异常一律走 `release`（`finally` 语义，并由 `ctx.jobs` owner 析构兜底）。
- **观测四级降级与归因**：`/system_stats` → Studio `/api/system` → `nvidia-smi --query-gpu`（失败记 `NVML_UNAVAILABLE`，**不重试成风暴**）→ 全不可用 ⇒ `admission:'unobserved'`，准入退化为"只按互斥组 + `maxConcurrent=1` 串行"，面板与工具返回都显示"未观测"，**绝不猜数**；本机 `:8188` 是 `0.46.0-fake`，它报的任何显存数**不可用作准入依据**。归因取数：`--query-compute-apps` → 与 `media_runs` 的 PID 对账 → 对不上标 `holder:'foreign'` → 拿不到 PID 退化为按端口反查监听进程 → 再拿不到只报总量 + `attribution:'unknown'`，**绝不把外来占用记到自家服务头上**（会误导抢占审批）。
- **配额表第一格已有实测（2026-12-03 首张真图，`docs/attest/gen-geekpro-2026-12-03.json`；主方案 §12.4 同条）**：`512×512 / 8 步 / cfg 1` 的 QwenImage21-GGUF 出图路径 → `vramProfile = {peakMiB: 7807, warmMs: 37072, wallMs: 59451, source:'measured'}`，`1024×1024` → `48446 ms / 7893 MiB`。实现侧必须照抄的两个口径：**① 峰值窗口** —— `nvidia-smi` 采样**只取落在 ComfyUI 自己 `execution_start_time..execution_end_time` 内的样本**，整轮 poll 循环的原始值另存 `rawPeakOverWholeLoopMiB`（那次循环跑到 420 s 上限，整窗峰值会把邻居的运行算进我方 `vramPeakMiB`）；**② `gpuMs` 直接取服务端 `execution_end_time - execution_start_time`**（与客户端 `wallMs` 实测差 273 ms ＝ HTTP + 200 ms 轮询粒度），两者都要落、逐字段标 `measured`。**给 `reserve` 用的数**：两个 profile 各减去提交前 `memory.used` 基线（6263 / 6261 MiB）＝**边际 ≈1.5–1.6 GiB**，比绝对峰值贴近准入实际需要，但它是**共享口径下的派生值**（基线含 dwm/SodaMusic/ACE-Step 与 ComfyUI 已常驻权重），**不许当我方独占峰值写进 `vramProfile.peakMiB`**。**仍为 `null` 的两格**：真·冷启动 `wallMs`（该机 ComfyUI 是不可重启的共享常驻服务 ⇒ 没有独占重启 ⇒ 需要一台**可独占重启的 worker** 才能测准，见本文 §8 第 11 行）、以及 `queueWaitMs`（本次无排队，`create_time → execution_start_time` 未观测到显著等待，不许填 0）。⇒ **`wallMs`/`warmMs` 当前语义只是"本图首跑"与"三 loader 全命中"两个相对态**，`media_runs.usage.source` 与面板 tooltip 必须这么写，不许显示成"冷启动耗时"。

### 2.10 配额护栏（对齐主方案 §11，语义收在 core 唯一出口）

- 每 provider `maxConcurrent`（**ComfyUI 单实例内部串行，实例数＝并行度**）、每会话 `quota{maxGpuMs,maxVramPeakMiB,concurrency,dailyReruns}` 落 `media_quota`；超配额 → `tools/pre-execute` 返 `ask` 走 `ctx.approval`，不硬失败。
- **×1.2 只拦出队与新提交**：累计用量 > 会话配额 ×1.2 → `paused` 该会话媒体调度 + 新提交直接 `{code:'QUOTA'}`；**已 in-flight 的 job 跑完当前这一个再停，不做 hard cancel**（丢掉用户等到一半的产物换来的只是"少跑一个 job"，代价收益不对称）→ **真实峰值 ＝ 1.2× 配额 ＋ 一个最大 job 的用量**，这条必须写进确认票的"预计用量"。
- **配额归还是诚实表述**：只回退 `media_quota` 自家计数，已烧掉的 `gpuMs` 不从任何地方回来；**失败回队重跑会再消耗一次配额**（设计意图，防"永远失败也永远免费"），UI 文案照此写。
- 夜间档（**v1 延后**，见 §6 裁剪）：窗口外**不出队但保留同一 `idemKey` 的原 run**（`state` 停在 `queued`、`lease` 空），重试命中只返回原 run；窗口开启按 `createdAt` 原序出队（用 `continue` 不用 `break`）——这条纪律与字段先留着，调度器不实现窗口。
- **评审耗时的曝光定义（③）**：`card_shown` ＝ **`wire.view` 首次下发**，且事件一律由 **core 落库**（Client 半不持任何 `storageDomain` 写路径，只能经 core 的 Host 方法回报）。"首次下发 == 真正首次可见渲染"本仓**从未实测（未验证）** → 由 M1-12 实测；不成立则退回"进入可视区且停留 ≥300 ms"自埋口径。**实测通过前，面板与对外材料不得承诺 ≤25 s 达成率，只报样本数与 P50/P95 原始值。**
  **M1-12 落地注记（2026-12-05）**：写入侧"每卡一次"去重已落地（`tools/index.mjs` card_shown 发射区 + `metrics.mjs reportCard` shown 分支，key=runId 优先退回 assetId，有界 Map 防膨胀）——预取/来回滚动再 get 同一卡只认第一条，账本与 `counters.cardShown` 同口径。**但可见性等式（首次下发==真正首次可见渲染，含"进入可视区且停留 ≥300 ms"）属浏览器侧语义，Node 验收环境测不了（m1_exposure 诚实 skip 一条）**，留活体浏览器线验证；验证前不得写"≤25 s 达成率"。另：`wire.view` 源码无 projection 实现位，实际触发点是 `media_asset{get}`（客户端首次取用），"每卡首次取用即曝光"口径已落地。

---

## 3. 任务拆分

规模：S ≤ 0.5 人日、M ≤ 2 人日、L ≤ 5 人日。`阻塞标记` 指 §5 的 B1/B2/B3/B4；`—` ＝无阻塞。

### M0 · 三个 spike + 两本账（覆盖 §18 M0 交付行）

| ID | 里程碑 | 任务 | 依赖 | 验收命令或判据 | 规模 | 阻塞 |
|---|---|---|---|---|---|---|
| M0-01 | M0 | **Spike A 作业面**：`attachController` + `start(kind:'media')` 跑通 owner 长跑；核 unowned 可见性；核插件自定义 Service 跨 bundle 注入 | — | **实测入口（2026-12-03 对账）**：`cd spikes/m0-01-jobs && npm run verify`（＝ `scripts/link-dsh.mjs` → `scripts/tsc.mjs` → `scripts/tsc-negative.mjs` → `src/spike.ts` 的 52 条断言，P1–P5 逐条打印），实测 **exit 0**、产物 `spikes/m0-01-jobs/evidence/spike.json`；只跑运行时断言用 `npm run spike`。本文原写的 `node tools/accept/m0_spike_jobs.mjs` **从未落盘**（`ls tools/accept/` 无 `m0_spike_*`），已按磁盘现实改为 spike 实名；判据见 §3.1 | M | — |
| M0-02 | M0 | **Spike B 出网面**：worker 完成 multipart 上传 + 鉴权头 + 二进制下载 + 中途取消 + 掉线重放 | M0-08 | **实测入口（2026-12-03 对账）**：`node spikes/m0-02-egress/selfcheck.mjs`（对 `127.0.0.1` 随机端口的本地 fixture，无需公网；`--case=N` 跑单条、`--keep` 保留 `runlog/` 取证件），实测 **exit 0 且末行 `verdict: PASS`**（case 1–9 + 6 条守卫全绿）。本文原写的 `node tools/accept/m0_spike_worker.mjs` **从未落盘**（`ls tools/accept/` 无 `m0_spike_*`），已按磁盘现实改为 spike 实名；判据见 §3.2 | L | — |
| M0-03 | M0 | **Spike C 验收环境取证**：attest 生成 + **拒绝假 ComfyUI** 自检 | — | **判据更新（2026-12-05）**：`--endpoint http://127.0.0.1:8188` 的期望随机器现实走——DGX 本机现为**真 ComfyUI**，正确结果是 `verdict:ACCEPT_REAL_COMFYUI`（产物 `tools/accept/out/attest.http_127_0_0_1_8188.json`）；"拒绝假 ComfyUI"的反作弊覆盖由 `--fixture fake --expect reject-fake` 与 `--fixture real` 两条夹具条目承担（run_all M0 suite 仍在）。旧"本机 :8188 必须判拒"是假 ComfyUI 时代的假设，该 run_all 条目已退役（留痕见 SUITES.M0 注释）。 | M | B1 |
| M0-04 | M0 | `media_runs` 域 + boot reconcile（重启找回 `externalId`，未知态→`orphan_suspect`） | M0-01 | `node tools/accept/m0_ledgers.mjs --case runs-recovery`：kill -9 后重启，run 的 `externalId/state` 与 kill 前一致 | M | — |
| M0-05 | M0 | `media_stats` append-only（global 计数器 + 零填充 seq + 只 put）+ `agg` 派生 | M0-04 | `node tools/accept/m0_ledgers.mjs --case stats`：seq 单调、`Σevents==agg`、崩溃注入只留空洞不留重复、spy 断言 events 零 update/delete、**`StatEvent.kind` 枚举 16 项全部可写**（含 `card_shown/card_act/acl_denied/consent/publish/purge/scene`；scene 为 2026-12-09 W4 扩） | M | — |
| M0-06 | M0 | `dsh-media` seam：全部 zod schema 与契约（§2.1–§2.10）单一事实源 | — | `node tools/accept/m0_core.mjs --case schemas`：每个 schema 有正反用例；`FailureCode` 枚举含 `NODE_MISSING/MODEL_MISSING/RECIPE_DRIFT/OOM/VRAM_DENIED/TIMEOUT/AUTH/RATE_LIMIT/MANAGER_DENIED/MANAGER_DISABLED/PROXY_TLS/BAD_SPEC/DEPENDENCY_MISSING/EGRESS_DENIED/NO_CONTROLLER/CONSENT_MISSING/GHOST_ASSET/PUBLISH_BLOCKED/QUOTA`（与主方案 §11 的 taxonomy 一一对应；`NVML_UNAVAILABLE` 是**观测态**不入 taxonomy） | M | — |
| M0-07 | M0 | `lib/egress.js` 唯一出口 + 规则表（allowlist / 永久拒 `/free` / `observationOnly`） | M0-06 | **已落地（2026-12-06，lead 接线）**：规则表落地为 `src/worker/egress.mjs`（EgressGate）＋ `src/worker/channel.mjs`（worker 子进程通道，懒起）；`src/index.mjs` 注入 `kernel.egress = channel`，allowlist 从 `config.providers` 白名单的 `opts.baseUrl` 派生（requireAllowlist fail-closed，未登记 origin 一律 `EGRESS_DENIED`），审计落 `$DSH_HOME/media/temp/egress-audit.ndjson`。**节点级 e2e 实证（2026-12-06）**：真 `apply()` + music 白名单 → compile→submit→poll(4 轮)→artifacts 全链跑通 ACE-Step :8900，真出 82989 B mp3（duration=5s，sha256 本地复算），审计 7 条全 `allowlist:http://127.0.0.1:8900`。`m0_core --case egress` 仍 skipped（`lib/egress.js` 文件名占位，规则表判据在 `m0_egress.mjs` 已注册） | M | — |
| M0-08 | M0 | worker 骨架：stdio NDJSON、心跳、单请求取消、`auth_acquire` 一次性 ticket、stderr 脱敏 | M0-06 | 随 M0-02 判据；另 `grep -R` worker 产物与日志不含测试注入的 `CANARY-SECRET-*` | L | — |
| M0-09 | M0 | 自举验收基座：每用例独立 `DSH_HOME`、内置 fake provider（可播最小 mp4/png）、fixture HTTP server | M0-06 | `node tools/accept/run_all.mjs --milestone M0 --no-net` 全绿且断网可跑 | M | — |
| M0-10 | M0 | 提示词字节冻结 + 能力清单机检（`capability_expected.json` 三态对账） | M0-06 | `node tools/accept/m0_core.mjs --case prompt-freeze`：连续 10 轮文本零变化；`--case caps`：required/absent/optional 与注册表源码一致 | S | — |
| M0-11 | M0 | 零依赖机检 `deps_guard`（无 `dependencies` 字段、RUNTIME 源码无**未声明**的 `@deepseek-ai/*` import、`files` 白名单不含模型/媒体） | M0-06 | `node tools/accept/m0_core.mjs --case deps` 对每个 bundle 目录跑一遍。**裁决（2026-12-04）**：包名声明在该 bundle 自己 `peerDependencies` 里的 import 属"宿主供给"契约（DSH bundle 标准部署形态）而豁免，且豁免必须作为 peer-provided fact 带出（文件+包名+peerDep 已声明），未声明者照旧违规——这是有原则的收窄而非放宽，闸门目的不变（仍拦未声明宿主 import、dependencies 字段与模型/媒体随包） | S | — |
| M0-12 | M0 | 两本账的导出面：`media_job{action:"reconcile"}` + `events` 的 JSON 导出（遥测默认关闭、需显式开启）；**`agg` 派生与 CSV 社区导出延后**（§6 裁剪），schema 与重算函数保留 | M0-04,M0-05 | `node tools/accept/m0_ledgers.mjs --case export`：导出列名全部是物理量，**不含任何结算类字段名**（词表机检）；`--case stats` 里 `agg` 重算函数仍被断言（延后≠删除） | S | — |
| M0-13 | M0 | 指标事件自埋：`card_shown` / `card_act`（Client 经 core Host 方法回报，**Client 不直写 `storageDomain`**）+ §17.2 三指标口径实现 | M0-05 | `node tools/accept/m0_ledgers.mjs --case metrics`：FPYR 分母**排除**提交前被拒的 `QUOTA/BAD_SPEC/CONSENT_MISSING/VRAM_DENIED/EGRESS_DENIED`；`kind:asr\|vision-eval\|dataset` 不进分母；评审耗时 ＝ `card_act.at - card_shown.at`，缺 `card_shown` 的样本计"未曝光"不记 0，报 P50+P95；取消率分子只数 `cancelledBy:'user'`，`core` 侧（配额挂起/租约回收/owner 析构/超时）另列；样本 < 50 只报数不判达标 | M | — |
| M0-14 | M0 | **四个 `media_*` 工具注册**：`media_generate / media_job / media_asset / media_service`（一操作一入口，与 Client 共用同一批 Host 方法，`user-actions` 范式） | M0-06,M0-04 | `node tools/accept/m0_core.mjs --case tools`：四工具与 Host 方法一一对应，**同方法两调用者**返回逐字段相等；单次返回有界（≤2 KB 摘要 + id，超限判红）；`media_job{read}` 只能 `readAt` 续读不整读；未声明的 `providerParams` 键 → `BAD_SPEC` 而非静默丢弃；`isConcurrencySafe` 四项全部显式声明；花钱/出网/删模型/起服务四个动作在描述里前置且走 `ctx.approval` | M | — |
| M0-15 | M0 | **`dsh-media-provider-cloud`**（§23.1-Q2 拍板的首个 provider）：OpenAI images（直取型）+ fal Queue（`queue.fal.run` → `status_url` SSE → `cancel_url`）两个后端；只写 `compile/submit/artifacts/cancel`，出网全走 core worker | M0-02,M0-06,M0-14 | `node tools/accept/m0_cloud.mjs --case t2i-offline`（对 fixture 云）：直取型无 `externalId` 也能落库出卡；SSE 断流后按 `lastEventId` 续传且**不重复扣配额**；`cancel` 缺省者由 core 超时兜底并写 `TIMEOUT`；`--case probe`（真打后端**要有 key 才会跑**：`--api-key …` 或 `DSH_FIXTURE_CLOUD_KEY`/`OPENAI_API_KEY`，无 key 显式 `skipped(no-key)` 不算 pass；本文原写的 `--online` **不是该脚本的开关**，实测带它照样 `skipped(no-key)`）probe 通且能力矩阵与实返一致。**plan §20 L957 M1 预演**：新会话"画一张赛博朋克猫，16:9，两张变体"→ 工具行出缩略图与进度、资产卡带 sha256+尺寸+provider/model、agent 自评后自动 reroll 一次、点"采用"落到 `renders/`、关掉该 provider 行后能力从提示词与工具面消失且重放不报错 | L | — |
| M0-16 | M0 | **core 落库校验闸门**（把 §2.7 生产者矩阵变成机器校验，主方案 §6.3） | M0-06,M0-15 | `node tools/accept/m0_core.mjs --case persist-gate`：缺任一 `R` 字段 → **拒绝落库**并 `BAD_SPEC`（库里不出现占位值，`0`/`''` 扫描零命中）；`reported` 与实测不符 → `truth.mismatch[]` + `publish` 拒；`modelSha` 不在 `media_models` → `MODEL_MISSING` 拒落；桩产物带 `evidence` → 回归判红；**"全节点 `execution_cached` 命中"的一次提交（fixture 用同 seed 重放）不得计为一次生成** —— `media_runs.state` 不进 `succeeded`、不落 `media_assets`、不进 `usage` 与配额计量、不出资产卡，只写一条 `media_stats` 的 `settle` 事件并在 `rule` 标 `CACHE_REPLAY`（**不新增 failure code**）；provider 自报 `cachedNodes` 与 `/history` 读到的不一致 → `truth.mismatch[]`；**缺这条用例 M0-16 直接判红**（否则"假产物数 == 0"会在同 seed 重提时被静默击穿，主方案 §3.10、本文 §8 第 13 行） | M | — |
| M0-17 | M0 | **`publish` fail-closed 闸门**（Q11）：`compliance` 任一 `unknown`/`missing` → `PUBLISH_BLOCKED`；`aiLabeled/licenseCleared` 由 core 落库时盖章；卡片发布按钮同校验 | M0-16 | `node tools/accept/m0_core.mjs --case publish-gate`：三种缺件（无标识 / 无许可 / 无 consent）各判 `PUBLISH_BLOCKED` 且工作区**零文件**产生；agent 侧与卡片按钮同方法同返回；盖章写入 `delivery.*` 时追加 `media_stats{kind:'publish'}` | M | — |
| M0-18 | M0 | **资产 GC**：`usedBy` 引用计数（取自血缘）+ 墓碑表 `media_assets.deleted` + 审批 + 7 天回收站（真人素材 / `revokedAt` 跳过）+ 删除四步 | M0-16,M0-04 | `node tools/accept/m0_ledgers.mjs --case gc`：无审批时 `delete` 调用数为 0；`usedBy>0` 拒删并列出引用方；删上游后下游 `parentAssets` 留断链标记；幂等缓存命中墓碑 → `GHOST_ASSET` 判红；`gc{purge:true}` 四步全中（索引 / 字节 / 派生物 / `purge` 事件），少任一步判红 | M | — |

### 3.1 Spike A 通过判据与退路

判据（**全绿**才过，逐条打印断言名）：
1. `attachController('media')` 在插件级 context 注册后，`start({kind:'media', owner:<显式 SessionId>})` 返回 `<kind>-<short-uuid>`，且 `list(owner)` 只见本 owner 的 job；
2. 不 attach 时对同一 owner 的 `start` 被拒绝（记录拒绝的具体错误形态），attach 后放行；
3. 运行时**接受** `'media'` 这个未知 kind 字面量（若宿主按 `JobKindMap` 白名单校验则本条红）；
4. `kill(id, caller, reason)` 与 owner Agent 析构两条路径都进终态并 await producers（`settled.cause` 分别 `kill`/`teardown`）；
5. 附带：`owner` 省略时的可见性实测结论写进 §2.5 规则与单测。

不通过的退路：第 3 条红 → 用 `kind:'bash'` + `label:'media:<provider>:<runId>'` 命名空间（放弃按 kind 过滤，UI 侧自己筛）；第 1 条（scope 语义导致跨会话无法 collect）红 → 长跑作业改由 core 自持 `subprocess` + `media_runs` 状态机驱动，`ctx.jobs` 只承担输出环与 UI 复用，并把该偏离回写 §23.3；Service 跨 bundle 注入红 → 走 §1.5 退路 ①。

### 3.2 Spike B 通过判据与退路

判据（**不依赖公网**；被测 fixture 的磁盘现实，2026-12-03 对账）：本节判据由 Spike B 实跑，用的是 **`spikes/m0-02-egress/fixture/http_fixture_server.mjs`**（259 行独立实现，自绑 `127.0.0.1:0`，观测值写 `runlog/fixture-observations.json`）；本文原来只写 `tools/accept/fixtures/http_fixture_server.mjs` 会让人以为两侧同一份——它其实是个 **12 行薄壳**，`export * from '../../../test-fixtures/fake-cloud/server.mjs'`，实现本体在 **`test-fixtures/fake-cloud/server.mjs`**（393 行，导出 `startFakeCloud`/`blobBytes`/`blobSha256`/`BLOB_SIZE`＝8 MiB）。**全仓没有任何脚本 import 这个薄壳**（`grep -rn http_fixture_server tools/ spikes/ test-fixtures/` 实测：`m0_cloud.mjs:30` 直接 `import … from '../../test-fixtures/fake-cloud/server.mjs'`，Spike B `selfcheck.mjs:904` 另起自己那份 `fixture/http_fixture_server.mjs`）⇒ 它只是给本文这个路径名占位用。**两份 fixture 并存、代码不同**，跑出来的口径可以漂，凡引用一律写全路径：
1. multipart 上传 2 MB，服务端收到字节流的 `sha256` 与本地一致；
2. `Authorization` 与自定义头 `X-Trace` 服务端收到原值（fixture 侧只回 `sha256(头值)` 对账，明文不出 worker），而注入的 canary 在**诊断面**（core 日志、worker stderr 与 spill 文件、脱敏 `ipc-journal`、egress 审计、幂等账本）全文 grep **命中 0 次**，且在**线速取证面的 `req` 帧里 0 命中**。**判据不写成"所有 IPC 帧 0 命中"**：只要 grant 允许回明文，`auth_grant` 帧必然自带 canary（Lane C 实测 ipc-mode 每个鉴权请求稳定 **2 命中** ＝ 2 次鉴权请求），那条是必绿的假判据。产品路径的 grant 一律走 `fileRef`（tempDir 内 `0600` 一次性文件、worker 读完 `unlink`），改完后实测**所有帧 0 命中**——但验收只承诺"诊断面 + `req` 帧 0 命中"这条可持续口径；另加：canary 必须有**正例对照**（`runlog/00_control` 命中数 > 0），否则 0 命中不算绿；规则表命中（`POST /free`）要在**发帧前**落 `EGRESS_DENIED` 且服务端零命中；
3. 8 MB 二进制下载落 `tempDir`，`bytes/sha256/content-type` 三项对账（core 再独立读盘复算一次落盘 hash），`maxBytes` 越界报 `MAX_BYTES_EXCEEDED` 且不留残档；
4. 传输中 `cancel` → 服务端 3 s 内观察到 `aborted`，core 侧对应 run 落 `cancelled` 且**不写 `failure`**；重复 `cancel` 幂等（见 §2.4 实现约束）；
5. `kill -9` worker → core **即时**（走 exit 事件，不等心跳）报 `WORKER_LOST` 并重启，实测 **~45–46 ms**（预算 600 ms ＝ 2 个心跳周期 @300 ms）；在途 run 由 `media_runs` 重放且 `idemKey` 命中（后端提交次数不增加，实测 `count=1 duplicateHits=1`、`externalId` 同一个）。**心跳停滞另立一条口径**：`SIGSTOP` 冻结 worker（进程活着但不回拍）时，停滞判定须在连丢 `hbMissLimit=3` 拍内触发，实测 **3.3 拍**（1005 ms > 900 ms 预算）。两条分开断言——原稿用"2 个心跳周期内拉起"套住 `kill -9`，与"每 2 s × 连丢 3 拍 ＝ 6 s"自相矛盾（§2.4 `hb` 行）。

不通过的退路：stdio pipe 背压/大文件扛不住 → worker 自绑 `127.0.0.1` 随机端口 + 一次性 token（新增"端口被邻居抢用/泄漏"检查项）；multipart 无法实现 → 该后端按 Q8 精神划出 v1；`auth_acquire` 语义无法闭环 → （Lane C **已闭环**：grant 走 tempDir 内 `wx`+`0600` 一次性 `fileRef`、worker 读完即 `unlink`，实测诊断面与全部帧 canary 0 命中、服务端仍验到原值；**优先 fd 传递**，宿主只给 fileRef 时沿用 spike 口径）明文随 `req`/`auth_grant` 传只允许作为 `authGrantMode:'ipc'` 调试档，**进产品路径一律 review 打回**（记录为已知弱点 + 强制脱敏回归）。

### 3.3 Spike C 通过判据与退路

判据：`attest.json`（**落盘实名 `tools/accept/out/attest.<endpoint 转义>.json`**，见 §4 的 `m0_env_attest.mjs` 行）含 `comfyui_version / devices[]（vram_total,vram_free）/ nvidia-smi 结论 / /api/jobs 支持位 / Manager 族判定（**先 `GET /manager/version` 拿版本串**，如 `V3.44`；`V4.x` 才探 `/v2/…`，`/api/manager/version` 是镜像前缀二选一，**不得先打 `/v2`**）/ `getlist?mode=cache` 可达性与 `customnode/installed` 降级路径 / **`manager_config.ini` 的 `security_level`·`network_mode`·`db_mode`·`allow_git_url_install`·`allow_pip_install`（危险度只由它决定，§2.3、主方案 §13-3）** / `manager_requirements.txt` 与 `pip show comfyui-manager` 存在性（决定族）/ comfy_commit / 自定义节点版本集合`；断言 `!/-fake$/i.test(version) && !/FAKE/.test(deviceName) && nvidia_smi_ok && (api_jobs_ok || (queue_ok && interrupt_ok))`；**当前本机 :8188 是 DGX 真 ComfyUI（v0.45.0，GB10 统一内存），正确结果是 `ACCEPT_REAL_COMFYUI`**（"本机必须判拒"是旧假 ComfyUI 时代的假设，已随 DGX 起真 ComfyUI 作废；反作弊的"拒绝假环境"覆盖改由 `--fixture fake` 夹具条目承担，见 M0-03 行）；同环境跑通一张最小 API-format 图（`/prompt` → `/history` 出产物）。

不通过的退路：外部真机验收（B1 解除动作）；本机 `nvidia-smi` NVML 修不好 → 显存归因降级为 `/system_stats` 单源 + `（未验证）`标注；两台机都拿不到真 ComfyUI → M1 只交付"接口 + fake 仿真"，实机断言**保持红**（绝不在假环境判绿），并在 §18 里程碑表显式标注。

### M1–M5（M0 全绿后开工）

| ID | 里程碑 | 任务 | 依赖 | 验收命令或判据 | 规模 | 阻塞 |
|---|---|---|---|---|---|---|
| M1-01 | M1 | provider-comfyui：`compile` + `argBindings` + **三重锁**（`recipeSha16` + `comfyCommit` + `customNodeVersions`），`requires.nodes` **区分核心节点与自定义节点**（`UNETLoader` 这类核心节点不进"缺哪个自定义节点"的诊断路径） | M0-* | `node tools/accept/m1_comfyui.mjs --case recipe-drift`：改一个字节 → `RECIPE_DRIFT` 拒跑；节点版本变 → 同判且 `nextAction` 区分"图漂移"/"节点版本漂移"（不另立 code） | M | — |
| M1-02 | M1 | `/ws` 进度（`clientId` 先连后提交、二进制帧分流）+ poll 降级 | M1-01 | **判据已注册（2026-12-05）**：`node tools/accept/m1_comfyui.mjs --case ws-progress --impl provider-comfyui=dsh-media-core/src/accept-impl/comfyui.mjs`。离线机检三条能力位诚实（`watch:poll`、watch 字面量无 ws/websocket、`/ws` 点名进 `__provenance.untested`）+ poll 降级真跑一拍（watch 走 poll 通道出事件、state ∈ RUN_STATES、带游标）；活体 `/ws` 负例（先提交后连收不到事件 / clientId 先连后提交 / 二进制帧分流）诚实 `skipped(needs-ws-evidence)`——B1 未解且 docs/attest 无 WS 记录，**绝不拿 poll 回放冒充 ws 实测**（§18）。poll 模式的进度单调由 observe case「游标必须单调前进」逐拍机检承接。 | M | B1 |
| M1-03 | M1 | 取消三档映射：`/api/jobs/{id}/cancel` → 回落 `/interrupt` + `/queue{delete}`（**`/queue{delete}` 需过 egress 审批例外，默认拒**） | M1-01,M0-07 | `m1_comfyui.mjs --case cancel`：排队项与运行项分别取消；无 `/api/jobs` 的老版本自动降级并上报能力位 | M | B1 |
| M1-04 | M1 | `NODE_MISSING` 诊断（`node_errors` 分类 + Manager `get_node_types_in_workflows`/`import_fail_info` 只读）；`comfyCommit` 与 `customNodeVersions` 由 fleet 在 `probe()` 实测回写（`/system_stats` version + Manager installed/versions） | M1-01 | **判据已注册（2026-12-05）**：`node tools/accept/m1_comfyui.mjs --case node-missing --impl provider-comfyui=dsh-media-core/src/accept-impl/comfyui.mjs`（verdict:pass）。返回"缺哪个节点 + 怎么装"的可执行中文，不吐 400 天书；**Manager 未开启 → 回报 `MANAGER_DISABLED`，`customNodeVersions` 记 `null` 并标（未验证），禁止拿上次探测缓存冒充** | M | B1 |
| M1-05 | M1 | fleet（mcp-manager 范式）：`list/status/start/stop/restart/probe/logs` + `${credential:REF}` + `observationOnly` | M0-07 | **判据已注册（2026-12-05，lifecycle+list 面补机检）**：`node tools/accept/m1_fleet.mjs --case register`（verdict:pass，9 条）。`--listen 0.0.0.0` 配置被拒（`SERVICE_UNSAFE_LISTEN`）；`logs` 只能 `readAt` 续读（整读拒 `LOG_FULL_READ_FORBIDDEN`）；**`list` 台账全量列举**（只读不探测，与 status 的 live 探测区分：注册后查得到、按 name 排序、字段受词表约束；contract methods 已补 `list` 声明）；**`start/stop/restart` lifecycle 面**：managed 服务转交注入的 supervisor 且 state 按 op 更新（start→starting/stop→stopped/restart→starting），external 无启停权抛 `NO_CONTROLLER`，`observationOnly` 服务 lifecycle 一律拒（`EGRESS_DENIED`）；`NO_CONTROLLER`/`EGRESS_DENIED` 已补进 `FLEET_CODES` 词表（fleet.mjs:365/362 真实使用处，非造词）。面板与工具读同一 Host 方法返回一致＝UI 面（M1-11，依赖 M0-19） | L | B1 |
| M1-06 | M1 | Manager **只读**清单（`/models`、`/models/{folder}`、`getlist?mode=cache`、`customnode/installed`、`externalmodel/getlist?mode=cache`、`getmappings?mode=cache`、`snapshot/get_current`、`comfyui_manager/comfyui_versions`、`manager/{version,db_mode,notice,policy/component,preview_method,channel_url_list}`）+ 模型表 `usedBy` 引用计数。**2026-12-03 真机硬约束：三个 `getlist`/`getmappings` 不带 `mode` 直接 500（源码 `request.rel_url.query["mode"]` 硬下标），provider 一律默认带 `?mode=cache`；`mode=latest` 在 `raw.githubusercontent` 不通时返回空 `node_packs` ⇒ 不得把 `getlist` 当硬依赖，探不到就降级 `customnode/installed`（200、轻量），空清单不得渲染成"没有可用节点"** | M1-05 | **判据已注册（2026-12-05）**：`node tools/accept/m1_comfyui.mjs --case models --impl provider-comfyui=dsh-media-core/src/accept-impl/comfyui.mjs`（verdict:pass）。只读面全绿且**全部带 `?mode=cache`**（fixture 断言 query 参数缺失即判红）；写面一律 `MANAGER_DENIED` | M | — |
| M1-07 | M1 | ~~Manager 写操作（节点/模型安装）+ 审批~~ → **v1 收缩为只读清单 + 手工命令**：插件只列"缺哪个节点/模型 + 该跑哪条命令"，不代发安装请求（B2 无源码可证，不押差分实验）；`egress` 对全部 `/manager/queue/*`、`/customnode/install/*` 硬拒 | M1-06 | **判据已注册（2026-12-05）**：`node tools/accept/m1_comfyui.mjs --case manager-write --impl provider-comfyui=dsh-media-core/src/accept-impl/comfyui.mjs`（verdict:pass）。任何写请求在**插件侧**被拒且**未发出**（fixture 计数为 0），返回体含可复制的手工命令；只读 `getlist?mode=cache` / `customnode/installed` 正常（**裸调 `getlist` 会被服务端 500，fixture 要覆盖"缺 `mode` 参数"这条负例**，M1-06 同源） | S | — |
| M1-08 | M1 | `compute` 显存准入按 §2.9 落地：两态（独占＝强制准入 / 共享＝悲观预留 + 熔断）、grant 状态机 `reserved→submitting→running→released` + TTL、观测四级降级到 `admission:'unobserved'`、`compute-apps` 归因含 `holder:'foreign'` | M1-05 | `准入判据在 m1_admission.mjs（本行不承诺 m1_comfyui 的 case；M1-08 开工时补 UI 侧）`：并发两意图超量 → 第二个拿到可执行拒绝（含"改用另一台/降到某档"）；`submitting` 期间同 device 的其它 reserve 被串行；拔掉观测源 → 上报 `unobserved` 且退化为串行而**不猜数**；准入结论不写死注释 | L | B1 |
| M1-09 | M1 | 幂等缓存 + 幽灵资产防护（已回收 assetId 不得命中） | M0-04 | **判据已注册（2026-12-05）**：`node tools/accept/m1_quota_lease.mjs --case idem-ghost --impl core=dsh-media-core/src/accept-impl/core.mjs`（verdict:pass）。回收后再命中 → `GHOST_ASSET` 判红 | S | — |
| M1-10 | M1 | 配额护栏与队列语义（§2.10）：`media_quota` 扣减/归还、×1.2 只拦出队与新提交（in-flight 跑完不 hard cancel）、租约**收两档 `short/long`**（`train` 枚举保留不实现）；夜间档调度延后 | M0-04,M0-05 | **判据已注册（2026-12-05）**：`node tools/accept/m1_quota_lease.mjs --case quota --impl core=dsh-media-core/src/accept-impl/core.mjs` 与 `--case lease`（均 verdict:pass）。触顶后新提交返 `QUOTA` 且 in-flight 那个跑完；真实峰值 ＝ 1.2× ＋ 一个最大 job；长活任务（预计 >10 min）领到 `long` 而非 10 min 租约；归还只动 `media_quota` | M | — |
| M2-01 | M2 | provider-local：**DGX ACE-Step 原生 API**（`GET /health`、`POST /release_task`、`POST /query_result`、`GET /v1/audio?path=` 二段式取件）+ lanes 并发。**lead 2026-12-05 裁决改道**：不走已离线且动用需授权的 GeekPro :8190 壳，走 DGX 本机 ACE-Step 原生服务（vendor/ACE-Step-1.5，:8900，权重 28G 在盘）；声纹不再是独立 `/ref` 路由，改由 release_task 的 `reference_audio_path`/`src_audio_path` 字段承载 | M1-05 | **判据已注册（2026-12-05）**：`node tools/accept/m2_music.mjs --case t2m`（verdict:pass）。"30 s BPM80" 真出音频时长实测 ±5%（离线回放 `docs/attest/gen-dgx-acestep-2026-12-05.json` 取证 drift=0.00%；`--live` 且 :8900 可达才真生成对账）。配套 `--case contract` 验原生 API 契约（submit 只拿 task_id / poll STATUS_MAP / v1/audio 不双重编码 / deny 表 / audio_format 枚举） | M | B4 |
| M2-02 | M2 | **原生 API 声纹**（lead 2026-12-05 裁决：不再是独立 `/ref` 路由，改由 release_task 的 `reference_audio_path`/`src_audio_path` 字段承载）：consent 门移入 `compile`（纯翻译期把守，抛错＝零次请求）+ provider 回填 `RunRecord.refPaths[]`（§2.6a）+ `consent/visibility/ttlMs`（真人 uploads 72 h）+ **TTL 清扫器**（只按 `refPaths` 删、路径须在 service 登记的引擎目录白名单内）+ 真删除四步。**已落地**：consent 门（consent+evidenceRef 齐才放行，只有布尔值不算同意）；**TTL 清扫器 + 真删除四步 core 侧已落地**（`src/core/ref_ttl.mjs`：只按 refPaths 删、runs+archive 都扫、白名单外/相对路径一律 `EGRESS_DENIED` 且删除出口零次调用、真删除四步 index→bytes→derivatives→purge_event 缺一步不算删、bytes 失败登记项放回、`revokedAt` 非空立即 purge、`deleteFile` 未注入整轮 `DEPENDENCY_MISSING` 拒不假删；`src/core/selfcheck.mjs` 44/44 覆盖）。**未闭环（待 lead 接线，非实现缺口）**：① provider 在 release_task 带参考音频且 consent 齐时回填 `kernel.registerRefPaths(runId,…,{ttlMs:72h})` 的 hook。**② `refDelete` 删除通道——已落地（2026-12-06 核）**：`src/index.mjs` 注入 `createRefDeleteChannel(...).deleteRefFile`（本部署 ACE-Step 原生 API 无删声纹端点、参考音频/产物都是本机文件 ⇒ 走本地 realpath 复核通道：只删登记那条路径本身、symlink 删 symlink 绝不解析到目标、白名单判定复用 ref_ttl 的 withinEngineRoots、ENOENT 幂等成功；缺席时 sweep 整轮拒 DEPENDENCY_MISSING，绝不 fallback 到 fs.rmSync） | M2-01,M0-04 | **判据已注册（2026-12-05）**：`node tools/accept/m2_music.mjs --case ref-consent`（verdict:pass）。未 consent → `CONSENT_MISSING` 且**零次请求**；只有布尔同意不算同意；consent+evidenceRef 齐才放行且参考音频随 body 下发；`addReference` 显式入口同纪律。**TTL/purge 行为由 `src/core/selfcheck.mjs` 44 条断言覆盖**（TTL 到期文件在引擎目录真消失且写 purge 事件／越白名单 `EGRESS_DENIED` 且未发出／`revokedAt` 立即 purge／根边界·..消解·幂等·四步反证）；m2_music 侧 TTL/purge 判据待 ①② 接线后补 | M | — |
| M2-03 | M2 | 音频自评量化（时长/响度/静音段/节拍检测）→ 触发一次 reroll。**自评面已落地**（2026-12-05）：`provider.evaluate(input, ctx)`（`src/providers/music/eval.mjs`）——时长（WAV 走 RIFF 头零进程 / 非 WAV 走配置 ffprobe）、响度（ebur128 Summary I LUFS）、静音段（silencedetect 占比）可测；**节拍检测本机无库 ⇒ beat 恒 null 恒 unverified（不硬造）**；ffmpeg 路径只从配置取（`opts.ffmpeg.path/probePath`），没配 ⇒ 对应指标诚实 null + unverified（不拿占位数冒充）；期望时长对账超差 ⇒ `duration_off` + reroll。**未落地**：自评结论写进 `media_stats` 与据此自动触发 reroll 的接线（evaluate 只返回 verdict，落账/重roll 是 kernel 级后续） | M2-01 | **判据已注册（2026-12-05）**：`node tools/accept/m2_music.mjs --case eval-signal`（verdict:pass，7 条）。好产物⇒时长测得+verdict=pass／期望对账超差⇒duration_off+reroll／没传 ffmpeg⇒响度静音诚实 unverified／节拍恒 unverified／空 input⇒BAD_SPEC／url 经 download 面取件（确定性：不依赖系统 ffmpeg）。provider selfcheck 63/63 | M | — |
| M2-04 | M2 | 音频 UI：`<audio>` 走自有路由 + Range。**webServer 侧 Range/206 已落地**（`src/index.mjs` 的 `config.webServer.supportsRange && req.headers.range` → 206 + `Content-Range`，2026-12-05 核）；**判据已落地**（2026-12-05）：切片逻辑抽成纯函数 `src/web-range.mjs` 的 `computeRange`（`index.mjs` 路由真正调用的就是它，非副本），`m2_music.mjs --case audio-range` 7 条断言——bytes=0-4/开区间/全量越界夹尾/单字节的 206+切片+Content-Range 精确；无 Range 头、supportsRange=false、畸形头一律 null（整取 200，宁可不给拖动也不假装 206）。已注册进 run_all M2 桶 | M1-*,M2-01 | `node tools/accept/m2_music.mjs --case audio-range` | S | — |
| M3-01 | M3 | 视频 provider（Wan/LTX/云）+ 分镜父子链（**路 B `ctx.workflowEngine` 编排已出 v1**，先用 `media_generate` 工具循环串镜；`chainRoot/parentRunId` 字段保留） | M2-* | `node tools/accept/m3_video.mjs --case shots`：三分镜挂一个父作业，失败单镜重试不重跑全片；全程零 `workflowEngine` 调用 | L | B1/B4 |
| M3-02 | M3 | ffmpeg 抽帧成图 → 进 image 自评回环（`attachments.ImageMediaType` 限制） | M3-01 | `m3_video.mjs --case frames`：抽帧数 == `ceil(durationMs/interval)` 且帧可作为 image block 回灌 | M | — |
| M3-03 | M3 | 缺 ffmpeg → 503 `COMPOSE_NO_FFMPEG`，绝不出占位成片 | M3-02 | `m3_video.mjs --case no-ffmpeg`：产物数 == 0 且错误码正确 | S | — |
| M3-04 | M3 | 像素上限向下吸附 + 解释原因（附实测 `wallMs` 依据） | M3-01,M1-08 | `m3_video.mjs --case pixel-cap-snap`：降档只降技术档位，用户选定维度不变 | M | B1 |
| M4-00 | M4 | **Spike U｜Unsloth 真机跑通取证**（**2026-12-03 已改定义**：`/openapi.json` 与三条请求的形状**已到手**＝B3 契约层解除，本任务由"抓包"缩为"**真机跑通一次小训练**"）：跑一次 LoRA 小训练并记录 ① `POST /api/train/start` 的**真实响应体**（openapi 是空 schema `{}`）里 `start_request_id`/`job_id` 的取值路径 ② `GET /api/train/start-requests/{id}` 的 `pending→accepted` 实际时序与 `acknowledge` 是否必须由客户端调 ③ `stop{save:true}` 是否真写出 `checkpoint-*`、显存是否等 save 完才释放 ④ `stop{save:false}` 是否真的不留 adapter ⑤ 日志流（`GET /api/train/stream` 是否存在？**未验证**）的关闭事件 → 产出 `docs/notes/unsloth-train-body.md` | — | 该记录存在且被 M4-02 引用；**未按假设冻结契约**：拿不到记录则 M4-02 的**运行时断言**不写、M4 生命周期按"事实源＝文件系统 + CLI"回退（**导出例外：REST 端点已实测存在，不再回退 `cli.py export`**） | M | **B3（剩余项）** |
| M4-01 | M4 | provider-unsloth：文件监听产物登记（半写文件处理）+ `cli.py` 子进程兜底 | M3-* | `node tools/accept/m4_train_device.mjs --case checkpoint-watch`：半写文件不误登记 | M | — |
| M4-02 | M4 | Studio REST 训练生命周期 + 日志流 + `cancel(mode:'soft'\|'hard')`：`start`（82 字段白名单，required `model_name`/`training_type`/`format_type`；**`training_type` 的枚举是三个字面值，`LoRA/QLoRA` 是一个带斜杠的值**）→ **`pending` 握手（`start_request_id` → `GET /api/train/start-requests/{id}` → `acknowledge`/`cancel`，§2.2）** → `stop{expected_job_id, save}`；**`soft`→`save:true` 且等落盘完成、`hard`→ 显式 `save:false`**（服务端默认 `true`，**不许依赖默认值**）；`reset` 的 body 可省 | M4-00,M4-01 | 同脚本 `--case train`；**字段名断言可引用 openapi（已实测），行为断言只引用 M4-00 记录里出现过的字段**（"真落 checkpoint / save 完才回收显存"两条**未验证**，M4-00 之前不得写进断言）；断言 `pending` 期间 run 不得为 `running` | L | **B3（剩余项）** |
| M4-03 | M4 | checkpoint/GGUF 资产化并带血缘（`parentAssets` 指回基座与数据集）；**GGUF 走 REST `POST /api/export/export/gguf`（`save_directory` 必填、`quantization_method` 默认 `Q4_K_M`、`push_to_hub` 默认 `false` 且属外发需审批）——原"REST 无导出端点、只按 `cli.py export` 实现"已被 2026-12-03 真机 OpenAPI 推翻，`cli.py` 降为兜底**；同族还有 `export/{lora,merged,diffusion-lora,base}`（`merged.format_type` 枚举 `16-bit (FP16)`\|`4-bit (FP4)`\|`FP8 (compressed-tensors)`\|`NVFP4 (compressed-tensors)`；`diffusion-lora` 必填 `lora_id`+`save_directory`） | M4-01 | `--case lineage`：GGUF 血缘可追到基座 `sha256` 与数据集；导出状态以 `GET /api/export/status`（`is_export_active/last_op_status/last_op_output_path`）为线索，**但产物哈希由 core 实测**（`ExportOperationResponse` 只有 `{success,message,details}`，不足为凭）；`--case export-cancel` 断言 `POST /api/export/cancel{expected_op_id}` 与 `cleanup` 被调用过 | M | — |
| M4-04 | M4 | provider-device：端侧 ASR / TTS 试听（`kind:asr\|voice`）；K40（`8b1e8747`）实跑一次离线 ASR 回传。**端侧 VLM 抽帧初筛（`vision-eval`）与 `dataset` kind 延后**（§6 裁剪，枚举与理由保留） | M3-* | `--case device-asr`：产物经 `attachments.saveFileStream` 落库并进会话；大文件分片策略实测记录（**未验证**项闭合）；`--case device-vlm` 显式 `skipped(deferred)` 而非 pass | L | — |
| M5-01 | M5 | `dsh-scene-musicbox` / `dsh-scene-xtheater`：preset + skill + prompt 包 + 卡片/导出模板 | M2,M3 | `node tools/accept/m5_scenes.mjs`：装上即出现两 preset + 两 skill，卸载无残留 | M | — |
| M5-02 | M5 | 场景包代码纪律机检（Q4） | M5-01 | 同脚本：包内生成调用/路由/工具注册行数 == 0 | S | — |

### 3.4 横切 · Client UI 与 skill 本体（复评点名缺项，不得被 provider 任务挤掉）

| ID | 里程碑 | 任务 | 依赖 | 验收命令或判据 | 规模 | 阻塞 |
|---|---|---|---|---|---|---|
| M0-19 | M0 | Client UI 半：工具行内联（图像缩略 / 音频条 / 视频首帧 + 进度）与 `media.review` 评审卡渲染（verbs `accept/reroll/variation/publish/retry-with-model`）；只用 `--dsw-alias-*` token | M0-14 | **判据已注册（2026-12-05，verdict:pass，pass=15 skipped=1）**：`node tools/accept/m0_core.mjs --case ui-slots`。占用形状经 Node 侧模拟 cordis slots 语义（`__ModuleLoader__.load` 捕获 → factory(require) 只许 react → inject/register/effect/actionCards/locale 全记录含 disposer）对账：四个 `media_*` 工具各占一个 `tool.call.toolview`（key=wire name）、`media.review` 评审卡经 actionCards 注册、五 verb 齐全、卸载后槽位清空；grep 纪律零 `storageDomain`／零宿主包 require／零 iframe／零 `document.body` 追加；CSS 变量全 `--dsw-alias-*`；anti-vacuity 三变异反证（种 require／改坏槽位名／disposer 不跑均被识破）。活体浏览器 `Slots.listSubTree` 复核诚实 skip（Node 环境无浏览器运行时，留给连了页面的 cordis_inspect）。实现：`dsh-media-core/client.js` + `src/client/ui-manifest.mjs` + package.json `dsh.client` 段。**【2026-12-06 平台契约修复·client 注册 id 必须裸包名】** GUI 插件页曾报 `client-modules: could not load "@local/dsh-media-core": … loaded without registering "@local/dsh-media-core" via __ModuleLoader__.load`。根因：`client.js` 原以 `id:'@local/dsh-media-core/client'`（带 `/client` 后缀）注册，而 client-modules 引导图行 id 是**裸包名**——`arrive()` 按 `factories.has(row.id)` 核验、`register()` 按 `registration.id` 原样作键**不做后缀归一**（`stripClientSuffix` 只用于依赖归一，不用于 registration）。证据：实时报错原文、`dsh-client-modules/lib/index.js` 的 `arrive`/`register`/`artifactRevision`（rev 基于 mtime/ctime/size，`dsh-client-hmr` 500ms 轮询自动 `rebuilt` 重载）、已上线可用的 device-manager 先例与官方 decoration 模板均裸名。修复三处统一为裸名：`client.js` 的 load id 与 `PLUGIN_ID`、`src/client/ui-manifest.mjs` 的 `CLIENT_ID`、判据 `m0_core.mjs:634` 的期望值（该行原断言 `…/client` 与其自身提示语"factory id 必须等于包名"矛盾，属判据笔误，已正）。验证：m0_core `--case ui-slots` 15/15、m1_ui 全 7 case、M0 总回归全绿。**教训：client 注册 id 一律裸包名，命名空间靠 `${CLIENT_ID}:…` 后缀，勿加 `/client`。** | M | — |
| M1-11 | M1 | Client UI 右栏四页签（Assets / Queue / Services / Models）+ Settings 页（provider 凭据、fleet、配额）+ composer dock 轻控件；数据只从 projection `wire.view` 与 `media_service` 同一 Host 方法取 | M0-19,M1-05 | **判据已注册＋实现已落地（2026-12-05，`tools/accept/m1_ui.mjs` 独立脚本，不挂 m1_comfyui）**：7 case 全绿注册进 M1 桶——field-contract（pass=6）／anti-vacuity（pass=9，8 变异全拦）／panel-fields（pass=6）／dock-settings（pass=4）／unknown-never-zero（pass=4）／unmount-clean（pass=4）／replay-safe（pass=3）。**实现（m11-ui，2026-12-05）**：client.js 右栏四页签（裸名 key assets/queue/services/models）+ Settings 三页（裸 id provider/fleet/quota）+ provider 凭据卡 + composer dock（id=manifest 常量 media-queue）；每页签字段逐字对 `tools/index.mjs` list 返回；未知≠0（isMissing 只认 null/undefined/键缺失，显式 0/false 原样）；卸载 disposer 全清空；重放幂等。另有 `src/client/selfcheck.mjs` 61 断言（Node 零依赖自检）。**判据修正（lead，2026-12-05）**：判据 mock 原缺 `reflect/sidebarRightTabs/remote` 三件服务致 M1-11 注册面整块早退（client.js 守卫在 sidebarRightTabs 在场后）——补全三件服务（照 m11-ui selfcheck 的 simulate 语义）+ 渲染原语加 `renderEntry` 递归剥组件（fakeReact 不执行组件，须手动剥到非函数 type）+ props 信封对齐 `{panel,data}` + id 断言豁免两处判据钉死的裸名槽（settings.section 页 id、composer.dock id）。**数据契约修正**：`wire.view` 源码无 projection 实现位，等价落地为"面板取数走四工具同一批 Host 方法（callHost）、不直连 storageDomain／ctx.jobs"；修掉 `tools/index.mjs` service list／models 把 `entries()` 的 [K,V] 对当值 map 的丢键 bug（id/model/sha256 键回来）。**Host 数据面现状**：`src/index.mjs` 尚未暴露 `media` remote 命名空间 ⇒ 当前面板渲染"未知/暂无数据"不编数，取数封装已落 `ctx.remote.media.{job,asset,service}`，Host 线落地即通。**【2026-12-06 增补：左侧栏入口 + dock 紧凑化（用户裁决）】** ① 左栏入口：`sidebar.panellist`（list/root）注册 id=`@local/dsh-media-core:media`（带前缀，天然满足"list 槽 id 点名本插件"），组件收 ownerProps `{size,active}`（active 不消费——官方 PluginsPanelIcon 同范式，选中态由宿主行样式呈现）；`main`（keyed/root）注册同 id 为 key 的媒体页（四分区复用右栏页签同一批纯渲染组件 + 同一条 callHost 通道，头部"返回会话"走 `layout.selectPanel(null)`，layout 缺席降级不渲染不抛错）。**硬约束：panellist 的 id 与 main 的 key 必须逐字相等**——宿主 SidebarRoot 点击调 `selectPanel(id)`，LayoutController 核验 `entries('main').some(key===id)`，不等即 "not registered"（dsh-client-ui-sidebar/layout 源码实证）。② dock 紧凑化：手机端挤压 ⇒ 可见文案只剩内联 SVG 图标+计数，"媒体队列"降为 aria-label/title（无障碍语义不丢），未知≠0 纪律不变。判据：m1_ui 新增 dock 紧凑化/左栏渲染面/unmount 清空三条测试 + assertM1UiOccupancy 扩 id/key 逐字相等与 label thunk 断言；全量回归绿（selfcheck 95/95、run_all pass=36 fail=0） | M | — |
| M1-12 | M1 | **曝光口径实测**（§2.10 ③）：验证 `card_shown`（`wire.view` 首次下发）只在真正首次可见渲染触发，列表预取与来回滚动**不重复计数** | M0-13,M0-19 | **判据已注册＋写入侧去重已落地（2026-12-05，`tools/accept/m1_exposure.mjs` 独立脚本，pass=10 skipped=1）**：构造预取＋来回滚动 20 次，每卡 `card_shown` 恰好 1 条（正例①单卡／②多卡交错／③无 runId 退 assetId 三形状全绿；3 组变异反证 `h.throwsAsync` 包裹：摘去重→20 条被识破／换错 key→误并被识破／读取侧不去重→P50 污染被识破）。**实现**：`tools/index.mjs` card_shown 发射区写入侧去重（key=runId 优先退回 assetId，与读取侧 metrics.mjs:72-73 同键对账；闭包有界 Map 上限 10k，`counters.cardShown` 只首次 ++ 另设 `cardShownRepeat` 留痕）。**契约澄清**：`wire.view` 源码无 projection 实现位，实际触发点是 `media_asset{get}`（客户端首次取用）；"每卡首次取用即曝光"口径已落地，可见性等式（首次下发==真正首次可见渲染）属浏览器侧语义，Node 验收环境诚实 skip，留活体浏览器线。**双写隐患已裁（lead，2026-12-05）**：`core/metrics.mjs reportCard` 是第二写入路径——裁决给其 `card_shown` 分支加**同款写入侧去重**（key=runId，本函数强制 runId 必填；有界 Map 上限 10k，重复回报返回 null 不重复 appendStat），`card_act` 分支不去重（评审动作语义本就每动作一条，且 tools 层不产 card_act，reportCard 是其唯一写入口）；并修正失实注释（原自称"唯一写入口"，实际 card_shown 活写入口是 tools 层 emit）。两条路径各自每卡一次，合起来不超每卡一次。M0/M1 回归无影响（reportCard 全仓零真实调用方，休眠）。**通过前面板与报告不得出现"≤25 s 达成率"字样**（只报样本数与 P50/P95 原始值） | S | — |
| M2-05 | M2 | `dsh-skill-media-studio` skill 本体：`eval` checklist（M0 起用）→ `music` + `style-packs`（M2）→ `storyboard`（M3）；persona 不放 prompt，用时才付 token | M0-06 | `node tools/accept/m0_core.mjs --case skill`：四份剧本可被 agent 主动加载且不计入常驻提示词；skill 名进 `capability_expected.json` 三态对账；M3 前 `storyboard` 缺位 → M3-01 判红 | M | — |

---

## 4. 验收脚本清单

统一入口 `node tools/accept/run_all.mjs --milestone M0 [--no-net] [--strict]`，逐脚本 exit code 汇总；**关键前置超时一律判红**，不许降级判绿。**实测对账（2026-12-03）：`run_all.mjs` 没有 `--endpoint` 选项**——本机 mock 的 endpoint 由环境变量 `DSH_ACCEPT_FAKE_ENDPOINT` 决定（默认 `http://127.0.0.1:8188`），`--milestone` 目前**只有 `M0` 一个 suite**（传 M1–M5 直接 exit 2），另有 `--strict`（把 `skipped` 算红）。当日实跑 `node tools/accept/run_all.mjs --milestone M0 --no-net` → **exit 1**：`pass=16 expected-red=1 fail=2 skipped=2 total=21`，两条红都在 `m0_cloud.mjs`（`--case t2i-offline` 与 `--case rehearsal` 各一条"传输中 cancel：3 s 内服务端观测到 aborted"未过），两条 skipped 是 `m0_core --case deps`（M0-11 未落地）与 `m0_cloud --case probe`（`skipped(no-key)`）。被测 fixture 的真实实现是 **`test-fixtures/fake-cloud/server.mjs`**（393 行，可注入延迟/断流/401/429/`Retry-After`，`m0_cloud.mjs` 直接 import 它；`tools/accept/fixtures/http_fixture_server.mjs` 只是转发薄壳，无人 import，见 §3.2）；Spike B 另有自己那份 `spikes/m0-02-egress/fixture/http_fixture_server.mjs`。

**下表脚本的落盘现状（2026-12-03 `ls tools/accept/` 实测）**：已存在＝`run_all.mjs`、`m0_env_attest.mjs`、`m0_core.mjs`、`m0_ledgers.mjs`、`m0_cloud.mjs`、`fixtures/http_fixture_server.mjs`、`lib/`（9 支）、`fakes/`（4 支）、`out/`；**不存在**＝`m0_spike_jobs.mjs` 与 `m0_spike_worker.mjs`（判据实体在 `spikes/m0-01-jobs/`、`spikes/m0-02-egress/selfcheck.mjs`，已就地改名，见 §3 与下表前两行）、`m1_comfyui.mjs`、`m2_music.mjs`、`m3_video.mjs`、`m4_train_device.mjs`、`m5_scenes.mjs`（M1–M5 判据脚本，**尚未开写**，属"设计对、实现未落地"）。

| 脚本 | 里程碑 | 断言什么 |
|---|---|---|
| `spikes/m0-01-jobs/`（`npm run verify`；原写 `tools/accept/m0_spike_jobs.mjs`，该文件不存在） | M0 | §3.1 五判据（attach/start/未知 kind/kill/teardown + unowned 可见性留档）。实测 exit 0：P1 5/5、P2 11/11、P3 14/14、P4 10/10、P5 12/12 ＝ 52 条断言 |
| `spikes/m0-02-egress/selfcheck.mjs`（原写 `tools/accept/m0_spike_worker.mjs`，该文件不存在） | M0 | §3.2 五判据（multipart/鉴权头+脱敏 canary grep/下载对账/取消/掉线重放不重复提交）。实测 exit 0 + `verdict: PASS`；canary 诊断面与 `req` 帧 0 命中、`runlog/00_control` 正例对照 hits=2 |
| `tools/accept/m0_env_attest.mjs` | M0,M1 | **环境自检即门禁**：`comfyui_version` 不以 `-fake` 结尾、设备名不含 `FAKE`、`nvidia-smi` 可用、`/api/jobs` 或 `/queue`+`/interrupt` 至少一路可用、**Manager 族判定按"先 `GET /manager/version` 再选族"（`V3.x`→裸路径、`V4.x`→`/v2`；不得先打 `/v2`）且至少一条路径可达、三个 `getlist`/`getmappings` 必须带 `?mode=cache` 否则判 `MANAGER_BAD_QUERY`**、**`manager_config.ini` 五个档位字段与 `config.ini` 路径记进 attest** → 任一不满足 exit≠0 并打 `REJECT_FAKE_COMFYUI`；产出 `attest.json`（`comfy_commit` + 节点版本集合 + Manager 版本与档位）。**实测的四种可跑形态（2026-12-03 记录，2026-12-05 随 DGX 现实更新）**：`--endpoint http://127.0.0.1:8188` → DGX 本机现为**真 ComfyUI**，exit 0 + `verdict:ACCEPT_REAL_COMFYUI`（旧"本机 mock 在听、判拒＝正例"是假 ComfyUI 时代假设，已作废）；`--fixture fake --expect reject-fake` → exit 0 + `REJECT_FAKE_COMFYUI`；`--fixture real` → exit 0 + `ACCEPT_REAL_COMFYUI`；`--case git-boundary` → exit 0（`.git` 向上穿透自检）。**产物落盘实名不是裸 `attest.json`**：live（真机探测）默认写 `tools/accept/out/attest.<endpoint 转义>.json`；**fixture（反例/正例夹具）默认写 `attest.fixture-<which>.<endpoint 转义>.json`**（2026-12-05 起加前缀，防反例夹具覆盖同 endpoint 的真机证据），要别的名字用 `--out`。**不提供 `--allow-fake` 开关**（`grep -n -- "--allow-fake" tools/accept/m0_env_attest.mjs` 实测 0 命中），M1 全部脚本启动前强制先跑它 |
| `tools/accept/m0_ledgers.mjs` | M0 | `--case runs-recovery`（kill -9 重启后 `externalId/state` 一致、`orphan_suspect` 被 reconcile、`refPaths` 与 `endpoint` 不丢）；`--case stats`（seq 单调、零填充有序、只 put、崩溃只留空洞、`Σevents==agg`、events 零 update/delete、15 个 kind 全可写）；`--case export`（导出列名词表机检，无结算类字段名）；`--case metrics`（§17.2 三指标的分母/分子与 `cancelledBy` 口径）；`--case gc`（审批前零 delete、`usedBy>0` 拒删、墓碑命中判 `GHOST_ASSET`、删除四步缺一判红） |
| `tools/accept/m0_core.mjs` | M0 | **实测 case 表（脚本里的 `CASES` 共 12 条，本文原漏了 `vram-attribution`）**：已落地并全绿＝`tools`（10 断言）/`persist-gate`（30）/`publish-gate`（8）/`gc`（7）/`vram-attribution`（5，plan §6 Windows `[N/A]` → `unobserved`）；被测物未落地、脚本显式打 `skipped(原因)` 而非 pass＝`schemas`/`egress`/`prompt-freeze`/`caps`/`deps`/`ui-slots`/`skill`；未知 case → exit 2。断言内容：契约完备；`/free`·`/queue{delete}`·`/manager/*` 写一律拒；提示词连续 10 轮零变化；能力清单三态对账；零依赖；四工具与 Host 方法同构；落库闸门；publish fail-closed；GC 四步与墓碑；Client 半零 `storageDomain`；skill 可加载 |
| `tools/accept/m0_cloud.mjs` | M0 | `--case t2i-offline`（fixture 云：直取型落库出卡、SSE 续传不重复扣配额、无 `cancel` 者超时兜底）；`--case probe`（**"有 key 才跑"由 key 的存在性决定，不是靠开关**：`--api-key …` 或环境变量 `DSH_FIXTURE_CLOUD_KEY` / `OPENAI_API_KEY`；无 key → `verdict:skipped(no-key)`、exit 0。本文原写的 `--online` **不是该脚本的开关**——实测带 `--online` 仍走 `skipped(no-key)`，脚本只把它当未知 flag 收下）；`--case rehearsal`（plan §20 L957 的 M1 预演全流程，逐条断言）。**2026-12-03 实跑：`t2i-offline` 10 绿 1 红、`rehearsal` 5 绿 1 红**，红的都是同一条"传输中 cancel → 3 s 内服务端观测到 `aborted`"（worker 未 abort 掉在途下载） |
| `tools/accept/m1_comfyui.mjs` | M1 | `compile-drift / watch / cancel / node-missing / fleet / models / manager-write / compute`（这八条必须先过 attest，否则整体判红）+ `idempotency / quota-lease / panels / exposure`（走 fake provider 与 UI 探针，不需真机） |
| `tools/accept/m2_music.mjs` | M2 | `t2m`（时长实测 ±5%）、`ref-consent`（consent + 72 h TTL + 真删除）、`eval-signal`、`audio-range` |
| `tools/accept/m3_video.mjs` | M3 | `shots`（父子链、单镜重试）、`frames`（抽帧数、可回灌）、`no-ffmpeg`（0 产物 + 503 码）、`pixel-cap-snap`（保真重跑） |
| `tools/accept/m4_train_device.mjs` | M4 | `spike-u`（`docs/notes/unsloth-train-body.md` 存在，且含**真机跑通记录**：`start` 真实响应体与 `start_request_id`/`job_id` 取值路径、握手状态迁移、`stop{save:true/false}` 的落盘与显存行为、日志流关闭事件；缺任一条 → `train` 用例直接判红而非跳过）、`checkpoint-watch / train / lineage / export-cancel / device-asr` |
| `tools/accept/m5_scenes.mjs` | M5 | preset+skill 齐、卸载无残留、场景包内生成代码行数 == 0 |

---

## 5. 阻塞项与解除路径

| 阻塞 | 卡住的里程碑/任务 | 解除动作（可执行） | 需要用户准备 |
|---|---|---|---|
| **B1 M1 验收机（2026-12-05 三次更新：DGX 真 ComfyUI + Manager 已装 + 双路径出图实测通过）**：~~本机 `:8188` 是假 ComfyUI~~ DGX 本机 `:8188` 已是**真 ComfyUI**（PID 2090667，v0.45.0，GB10 统一内存 130593890304 B，`m0_env_attest.mjs --endpoint http://127.0.0.1:8188 --comfy-root ~/ComfyUI` 实测 `ACCEPT_REAL_COMFYUI`、`comfy_commit=1e719279f565`、自定义节点 `ComfyUI-LTXVideo@ced6bad`（含 STG fix）+ `ComfyUI-GGUF`、`usableForAdmission:true`）。~~剩余缺口~~ **已全部解除**：① ComfyUI-Manager 已装（pip `comfyui_manager==4.2.2`，`/v2/manager/version` 实测 `V4.2.2`；V4 只注册 `/v2/*` 路由，与 V3 裸路径形状分叉，provider 如实报 unverified 不冒充）；② ~~真实出图被 vLLM 占卡阻塞~~ **已证伪**（用户裁决共存不冲突，同跑出图正常）；③ LTX STG bug 上游 ced6bad 已修、Qwen-Image 三件套已下载、provider 默认图真出图通过（详见下行状态段） | M0-03 的正解判据、M1-02/03/04/05/08、M3-01/04 | ~~起真 ComfyUI…~~ 已完成；剩余动作：把 endpoint 写入 `media_services` 后重跑 M1 全套 | ~~一台可跑 GPU 的真机…~~ 已具备（DGX 本机） |
| **B2 Manager `Security-Level` 头语义未验证** —— **✅ 已解除（2026-12-03 真机 + 源码）**：判定为**该头服务端不读**（源码 `findstr` 0 命中、`manager_server.py:127` 只读 `config.ini['security_level']`、`:36-42` 注明"启动时读一次，改文件后重启"、差分实验不带/`strong`/`weak` 状态码一致）。原描述里的"v4 全 `/v2/…`、main 才有 `/manager/…`"**同时被推翻**：真机 custom_nodes 装法是**裸路径全通、`/v2/*` 恒 404**，族取决于**安装方式**（pip 包 `comfyui_manager==4.2.2` 才注册 `/v2`）；`--enable-manager` 默认关与 `install_model` 403 无响应体**两条复核为真** | ~~仍阻塞"靠服务端闸门做安装审批"这条加固路线~~ → **该路线被判定为不存在**：对端没有可被请求触发的闸门，安全边界**只能**是插件侧本地白名单 + 格式校验 + 未发出即拒（M1-07 判据不变，且现在有了实证依据）。v1 写操作仍裁出（主方案 §18.1-C3，理由已换成"改危险度要停机重启"） | ~~差分实验由必做降为可选~~ **已做完**（`docs/attest/manager-geekpro-2026-12-03.json` 的 `security_level_header_probe`；Manager clone@`967de883`）。**剩余（未验证）**：`allow_pip_install` / `allow_git_url_install` 在 loopback `--listen` 下的真实放开路径；pip 装 V4 后 `/v2` 的形状 | 若要继续验：一台可停机重启的 ComfyUI（会打断别人的任务，需用户点头）；`mitmproxy` 抓包 |
| **B3 Unsloth `/api/train/start` 请求体与导出 REST 未取到证据** —— **✅ 契约层已解除（2026-12-03 真机 `/openapi.json`，605 paths / OpenAPI 3.1.0 / v2026.11.4）**：`TrainingStartRequest` **82 字段**（required 仅 `model_name` / `training_type`(`LoRA/QLoRA`\|`Full Finetuning`\|`Continued Pretraining`) / `format_type`）＋ 关键默认值；`TrainingStopRequest{expected_job_id 必填, save 默认 true}`；`/api/train/start-requests/{id}[/acknowledge\|/cancel]` 握手三件套；导出 REST `POST /api/export/export/{lora,merged,gguf,diffusion-lora,base}` + `status/logs/logs/stream/load-checkpoint/cancel/cleanup/convert/q4nx/decision-info/moe-info/llm-compressor-probe` **齐备**；图像链路 `POST /api/train/diffusion/dataset`（multipart）+ `/api/train/diffusion/start`（43 字段）坐实 | **M4-02 由"不能写契约"改为"可按 openapi 写契约"**；**仍卡**的是运行时断言：M4-02 的 `--case train` 与 M4-03 的 `--case lineage` 只引用 M4-00 实测记录里出现过的字段。**M4-01 不受阻** | **Spike U（M4-00）由"抓包"缩为"真机跑通一次小训练"**：`start` 的 200 响应体是空 schema `{}` ⇒ `start_request_id`/`job_id` 的取值路径、`stop{save:true}` 是否真落 `checkpoint-*`、save 完才回收显存、日志流关闭事件、`GET /api/train/stream` 是否存在 —— 全部**（未验证）**，跑完产出 `docs/notes/unsloth-train-body.md` | 可跑 Studio 的机器（本轮 GeekPro `127.0.0.1:8889` 可用，**Tailscale 不可达 ⇒ 需 `ssh -L 18889:127.0.0.1:8889`**）；一次愿意跑完的小训练样本；**长期 API key 由用户授权后 mint**（本轮未试口令、未读 `E:\Unsloth\api-key.json`） |
| **B4 本地引擎可用性**（ACE-Step :8190 / LTX / ffmpeg 未在本机核到） | M2-01、M3-01 | 沿用能力探测：`GET /health` 探测 + 真编一段 wav→mp3 才算 ffmpeg 在；缺件时任务标 `DEPENDENCY_MISSING` 并保持红，不许用 fake 顶替 | ACE-Step 常驻实例与端口授权；ffmpeg 安装许可或 `dsh-tool-workspace-dependencies` payload 授权 |

**阻塞解除前不得开工**：M1-02/03/04/05/08（B1）、M4-02 的**运行时断言**（B3 剩余项，其验收只引用 M4-00 的实测记录，**文档不作为验收依据**；**契约层已解锁**，可按 openapi 的字段名写实现与 schema）。~~B2 已随 M1-07 收缩（§6）移出 v1 关键路径~~ → **B2 已于 2026-12-03 真机解除**（结论：头不被读取，§5 表内该行）。**B1 的现状**：`Liang-GeekPro:8188` 已是**真 ComfyUI 0.46.0 + 已带 `--enable-manager` 的 Manager V3.44 + `nvidia-smi` 可用**（主方案 §23.7/§23.8/§23.9-一），B1 的三个前置条件全满足，~~剩"跑通一张最小 API-format 图并产出 `attest.json`"这一步~~ **（2026-12-03 对账：这一步也已落盘，别再按"没出图"排工）**——真机 `POST /prompt` API-format 提交 6 次、4 条有效 run、三张图进 `artifacts/`，证据 `docs/attest/gen-geekpro-2026-12-03.json`（`apiContract.submission`、`profiles[]`、`verification.artifactChecks[]`）；`m0_env_attest.mjs` 打 GeekPro 的产物 `tools/accept/out/attest.http_100_100_140_75_8188.json` 已是 `verdict:ACCEPT_REAL_COMFYUI`＋`api_jobs_ok:true`＋Manager 族判定 `V3.44`。⇒ B1 的剩余项收敛为"endpoint 写进 `media_services` 后重跑 M1 全套"；**注意该机 `--listen 0.0.0.0` 零鉴权，fleet 拒绝条件仍在**（主方案 §12.1 安全行）。**（2026-12-05 更新：DGX 本机 `gx10-85f3` 已起真 ComfyUI——PID 827074、v0.45.0、GB10 统一内存 130593890304 B、`m0_env_attest.mjs` 判 `ACCEPT_REAL_COMFYUI` 且 `usableForAdmission:true`、装了 `ComfyUI-LTXVideo@15d09abb` 出图节点；产物 `tools/accept/out/attest.http_127_0_0_1_8188.json`。**同日活体调测（用户裁决 vLLM 共存不冲突、一起跑）**：构造 LTX-2.5 T2V 最小 API-format 图，`POST /prompt` 校验通过并入队（prompt_id `e2d2f269…`、node_errors 空）——图结构合法的第一次真机证据；但真跑约 60s 后 `SamplerCustomAdvanced` 报 `'AttentionTensorContainer' object has no attribute 'shape'`（stg.py:439 STG 扰动分支触发 LTX attention 期望普通 tensor），根因是 ComfyUI-LTXVideo@15d09ab 与当前 ComfyUI 主仓 attention 实现的兼容性 bug，**非图构造错误**，所有走 STGGuiderAdvanced 的 LTX sampler 路径都会撞。另：DGX 上无 Qwen-Image/Flux/SD 等纯图像模型（diffusion_models 只有 ltx-2.5 视频 + minimax 视频/音乐），GeekPro 2026-12-03 出图走的是 Qwen-Image 图像模型路径故未撞此 bug。证据 `docs/attest/gen-dgx-2026-12-05.json`。剩余缺口：① ~~LTX STG attention 兼容 bug 挡住 LTX 出图~~ **已解除（2026-12-05）**：上游 ComfyUI-LTXVideo 更新到 `ced6bad`（v1.1.1，含 `_unwrap_attention_tensor` fix，stg.py:112/155 把 STG skip 路径的 `return v` 改为解包 `AttentionTensorContainer`），另装 `colour-science 0.4.7`（更新后 hdr_color.py 需要 `colour.RGB_COLOURSPACES`）+ `gguf 0.19.0`（ComfyUI-GGUF 依赖）+ clone `ComfyUI-GGUF`（UnetLoaderGGUF 节点），干净重启后 STGGuiderAdvanced 路径真出图 17 张 512×512 PNG（prompt_id `00604fca…`，~90s）；② ~~DGX 无纯图像模型~~ **已解除（2026-12-05）**：下载 Qwen-Image 三件套到 DGX（`qwen-image-2.1-turbo-Q5_K_M.gguf` 5390223168 B / `qwen3vl_8b_int8_convrot.safetensors` 9350798360 B / `qwen_image_2.1_vae_bf16_comfyorg.safetensors` 675509688 B，源 hf-mirror；Comfy-Org 仓库 xet 分片重定向到 cas-bridge.xethub.hf.co 致 hf CLI 卡死，改 `curl -L` 签名 URL 直下），**provider 默认图（recipe.mjs `graphOf` 的 Qwen-Image GGUF 路径）真出图**（prompt_id `b55474da…`，~45s，产物 `output/attest/g512c_00001_.png` 512×512，穿黄雨衣小狐狸/湿石板路，与默认图 prompt 一致）；③ ~~ComfyUI-Manager 未装（`--enable-manager` no-op）仍存~~ **已解除（2026-12-05，用户裁决"装"）**：pip 装 `comfyui_manager==4.2.2`（`manager_requirements.txt`），干净重启（强杀全部 `main.py --port 8188` 旧进程后验端口空闲再 `setsid nohup` 起，PID 文件两次漂移的教训：杀之前先 `ss -tlnp` 认准真实监听者）后 `/v2/manager/version` 实测 `V4.2.2`。**V4 路由形状与 V3 分叉**：只注册 `/v2/*`（`/v2/manager/version`、`/v2/customnode/installed`、`/v2/manager/db_mode`、`/v2/snapshot/get_current`、`/models` 返 200；`getlist`/`boot`/`notice`/`policy`/`settings` 两种前缀均 404），provider 现按裸路径探测、在 V4 上如实回报 unverified（三个修复选项录于 attest `provider_adaptation_gap`，暂选"保持诚实"）。**另：M0-19 Client 半已落地**（`client.js` + `--case ui-slots` pass=15，详见 §4 M0-19 行）。⇒ M1 真机验收已可切到 DGX 真出图形态（LTX 视频 + Qwen-Image 图像双路径均实测通过），证据 `docs/attest/gen-dgx-2026-12-05.json`。未经用户明确授权仍不得动用 GeekPro。）**
**不受阻塞、可并行推进**：seam/两本账/egress/worker/自举套件/所有 fake 侧任务（M0 全部，除 M0-03 的"真机通过"判据——它的判据本身是"拒绝假环境"，本机现在就能验）。

---

## 6. 明确不做的范围（对齐已拍板决议与开源定位）

| 不做 | 依据 |
|---|---|
| 主动 `/free`、`/interrupt` 之外的 kill、`/manager/reboot` 等破坏性远端动作；抢占显存只能人工审批 | Q3；§1.3 egress 规则表 |
| 场景包内注册工具与路由、复制 UI 组件、写生成或下载代码 | Q4；M5-02 机检 |
| 资产库进 workspace（只放交付副本）、假删除（必须支持真删除）、无 consent / 无 visibility / 无 TTL 的真人素材入库或 `/ref` 不登记 | Q5、Q10；§2.6a、M2-02 |
| 静默降级、静默换后端、静默丢参数；配额触顶只出"继续等 / 降分辨率 / 换量化档"三选一确认票 | Q9；§2.2；§11 保真重跑铁律 |
| `publish` 放行缺标识、缺许可、未授权的产物（含卡片按钮同校验） | Q11；§2.7 `compliance` fail-closed |
| 任何结算语义字段：账单、扣费、回退、金额型预算入账本；云端外部条款自负，账本只有物理量 | §23.5、§0 |
| 自建推理服务、把引擎嵌进插件、模型进 bundle、向宿主索要新 HTTP surface、第二个聊天入口、时间轴剪辑器 | §1 明确不做、Q7 |
| 对接社区 `osnabr/unsloth-webui`（2026-12-03 实测 GitHub 与 PyPI 双 404）；把生成类 provider 放端侧 | 事实清单 B1；§15 |
| 搬 X-Theater 代码/evidence 媒体（无 LICENSE）、TongYi-Lite 大二进制进 git | 风险 16 |

### 6.1 v1 范围裁剪（已批准；**字段与理由保留，标注延后，不静默删**）

| 项 | v1 处置 | 保留什么 / 为什么 |
|---|---|---|
| 路 B `ctx.workflowEngine` 脚本编排、webhook 回调接入 | **出 v1**（只留工具直调 + 场景剧本两条路） | `chainRoot/parentRunId` 与 `recovery.pollCursor/wsCursor` 字段保留；分镜先用 `media_generate` 工具循环串镜，回调只是省轮询，poll 降级已覆盖 |
| 夜间档优先、`agg` 派生聚合 + CSV 社区导出 | **延后** | 夜间档的"窗口外不出队但保留原 `idemKey` run"纪律与字段留（`state:queued, lease` 空）；`agg{derived:true}` 表与重算函数留在 seam，M0-12 只验 `events` 导出 |
| 租约三档 `short/long/train` | **收两档**（`short`/`long`） | `lease.tier` 枚举保留 `train` 值不实现；训练在 M4（**B3 契约层已于 2026-12-03 解除，运行时断言仍待 M4-00**），先不给第三档 |
| Manager 写操作（节点/模型安装、快照、reboot） | **v1 只做只读清单 + 手工命令**（M1-07 已收缩） | ~~B2 无源码可证，不押差分实验~~ → **B2 已解除**（真机判定服务端不读 `Security-Level` 头）；裁剪维持但理由换成"危险度只由 `config.ini` 决定、放开 `allow_pip_install`/`allow_git_url_install` 要停机改文件 + loopback `--listen` 重启"（主方案 §13-3、§18.1-C3）；`MANAGER_DENIED`、egress 白名单与"未发出即拒"保留，写路径不实现 |
| `dataset` kind、端侧 VLM 抽帧初筛（`vision-eval`） | **延后**（M4 之后） | `MediaKind` 枚举与 §2.1 注释保留；`asr`/`voice` 先做，`vision-eval` 不进 M4 验收（用例显式 `skipped(deferred)`） |
| **云端 API 的活体调测**（真发公网请求、真消耗外部配额） | **首轮出局**（用户 2026-12-04：首轮全部为本地工作流 + 本地运行模型；**但"配置与接口实现要做好，只是不调测"**） | `providers/cloud-provider.mjs`、`m0_cloud.mjs` 与它的 `skipped(no-key)` **全部保留、不许改 pass、也不许删**（诚实 skip 是证据；"有 key 才跑"由 key 的**存在性**决定，不是靠开关）。**进首轮**的云侧工作见下一行 |
| **云侧接口实现与配置面**（首轮交付，不做出网调测） | **进首轮** | ① 配置面：`ctx.credentials`/`authRef` 注入（**凭证只在 worker 内出现**，日志里那个 `Authorization: ***` 不许任何人手工模仿）、域名白名单（出网唯一出口仍是 worker）、代理/TLS、超时与重试、`RATE_LIMIT` 退避；② 两种取件形态都实现：**直取型**（b64_json/url）与 **SSE 流式**（续传不重复扣配额、无 `cancel` 者超时兜底、传输中 abort 真停）；③ **配方等价锁**：`model id + 参数集指纹 + provider 版本 + 应答原文留痕`——云侧没有节点版本与图，**不补这把锁，账本"可复现"一栏在云端就是空的**，这条不是欠账，是首轮必做；④ 验收只靠**离线夹具**（限速 fixture 云、真计数在服务端、inflight 存活到 body 读完），`probe` 无 key ⇒ `skipped(no-key)`，**永不拿替身冒充活体** |
| **minimax 量化全家桶**（图像主 + 视频主 `h3`） | **本轮不装载**（用户 2026-12-04："现在先不用做，后续测试时候再做"）；挂在**真机测试阶段**执行，装载 + 冒烟一次做完 | 届时授权已给（可在 GeekPro 下载/部署、可占 E 盘）；结论进 `docs/attest/`（`wallMs`/`vramPeakMiB`/产物 `sha256`/配方指纹，逐条 `source`），且**必须与同机 qwenimage 基线对照**（512² wallMs 59451 / warmMs 37072 / 峰值 7807 MiB；1024² 48446 ms / 7893 MiB），**没有对照的数字对机器选型没用**；跑不动就报 `infeasible`/`absent` + 首个真实报错原文，**严禁拿替身、低配降级或 `CACHE_REPLAY` 冒充通过**。在此之前：图像主缺席期间用已实测的 qwenimage，并在 `media_services` 与拒绝文案里如实标"主模型未装载" ｜ **⚑ 2026-12-06 回填（lead，Day 13）：DGX 语境已被当日裁决取代**——h3 全家桶盘上权重/核心节点早已在位（2026-12-04 资产盘点 + 2026-12-06 复核），用户 2026-12-06 裁决"wan改已有的minimaxh3全家桶""ltx2.5也是已有的"，"h3 维持延后/LTX 唯一引擎"两条作废；h3 真跑成立（Day 0 attest Q1 h3 fl2va PASS wallMs 167410 measured + Day 4 活体对账 pass=16 + 15s 三分镜 MV 端到端 pass=3）。本行原语境＝GeekPro 下载/部署，**原文保留备查不静默改**，详见 build-plan-m3.md v0.2 引擎改判 + Day 0/4 行注记。 |
| **视频生成**（minimax `h3` 主 / ltx2.5 辅） | **整轮推到下一轮**（用户 2026-12-04 选定） | `MediaKind` 的 `video` 值、时长/帧率/音轨/产物类型等字段**现在不扩**；理由记在这行而不是静默省略——首轮范围是**图像 + 音乐，全部本地**（用户裁决：首轮不做云 API）。下一轮开工前先做半天可行性预评估（16 GB 显存能不能真跑），**预评估结论一律标 `source:'inferred'`，不许混进实测** |

## 7. 需要回写上游文档的偏差（下一轮处理）

1–5. §12.1 空闲 `/free`、§10"peer 鉴权"表述、`budget/costHint/退款` 措辞、§12.2 Stop&Save 降级为（未验证）、`kind` 补 `asr|vision-eval|dataset` —— **已由回填员在主方案落地**（见 §23.6-三）。**其中第 4 条（Stop&Save 降级为（未验证））已被 2026-12-03 真机实测反转**：`POST /api/train/stop` 的 `save` 参数（默认 `true`）在 OpenAPI 里坐实，`soft`/`hard` 的映射见本文 §2.2 第 2 条与主方案 §12.2；当时"降级"是对的（那确实没取证），现在按实测上调为 schema 级事实、运行时行为仍（未验证）。
6. **§3.9 `vramProfile` 示例（`warmS/wallS`）**：原与 §11 `wallMs`、§23.2"单位统一 ms/MiB"矛盾 → 本文一律取 **ms**；主方案示例**已由回填员改为 ms，本条关闭**。
7. **`card_shown` 的落库者与曝光定义**：Client 半不持任何 `storageDomain` 写路径、事件由 core 经 Host 方法落库（主方案 §10 同步，**本条关闭**）；曝光改用 **`wire.view` 首次下发**，但它是否只在真正首次可见渲染触发**本仓从未实测（未验证）** → M1-12 实测，不成立则退回"进入可视区且停留 ≥300 ms"自埋；**实测前不得对外承诺 ≤25 s 达成率**。
8. **§6.1 `RunRecord.usage` 不含 `wallMs`**：本文据此把它从 `usage` 移出（wall 时序只存在于 `media_stats` 的 `submit/settle` 事件与 `AssetManifest.evidence.wallMs`），避免"两处各写一遍"漂移；请主方案确认这是有意省略而非漏写。
9. 已按主方案 §6.3 **逐行**重写本文 §2.7（生产者/填充时机/必填/null/校验五列、`licenseUsage` 含 `missing`、`consent/visibility/ttlMs/purgedAt` 落在 `compliance` 内不另起 `privacy` 块），主方案侧无需改动。
10. **真机解封（2026-12-03 第三轮）后的三处"上游曾写错、现两侧已统一"**（记录在此，防止下一轮有人按旧稿改回去）：① Manager 协商顺序**不是**"先 `/v2/…` 再裸路径"，而是**先 `GET /manager/version` 拿版本再选族**（`/v2` 只在 pip 包 `comfyui_manager==4.2.2` 里注册，真机恒 404；另有 `/api` 镜像前缀）；② `Security-Level` **请求头不是鉴权手段**，AuthDescriptor 里出现它一律打回，危险度只由服务端 `config.ini` 决定且改档要停机重启；③ `getlist` / `getmappings` **必须带 `?mode=cache`**（裸调 500），并把 `customnode/installed` 作为降级路径。对应主方案 §13-2/§13-3/§7.1/§19-4/§23.9 与本文 §0/§2.3/§3.3/§4/§5/§8。

## 8. 真机解封记录（2026-12-03 第三轮，对齐主方案 §23.9）

取证环境：`Liang-GeekPro`（Windows，Tailscale `100.100.140.75`），ComfyUI `0.46.0`/`a20552b5e…`/frontend 1.59.10，Studio `2026.11.4`。全程只读或零副作用：Manager 侧只发注定在校验前抛错的 body，**未装/未删任何节点与模型**；Studio 侧**未发起训练与导出、未试口令、未读 `E:\Unsloth\api-key.json`**；ACE-Step 未动。证据：`docs/attest/manager-geekpro-2026-12-03.json`、`docs/attest/manager-before.json`、`docs/attest/unsloth-openapi-2026-12-03.json`（另有 B1 的 `docs/attest/geekpro-2026-12-03.json`）。**B2、B3 由此解除**（§5 表内已标注），**B1 只剩"跑一张最小图 + 出 `attest.json`"**。

**本文受影响的落点（逐条，含被推翻的旧结论——不静默改掉，保留原文并就地标注）**：

| # | 真机结论 | 本文改在哪 | 被推翻的旧说法 |
|---|---|---|---|
| 1 | 活的路由族是**裸路径 V3.44**（`/manager/version`→`V3.44`；`/v2/*` 全 404；`/api` 是 ComfyUI 加的镜像前缀）；族取决于**安装方式**（custom_nodes clone vs pip 包 `comfyui_manager==4.2.2`） | §3.3 Spike C 判据、§4 `m0_env_attest.mjs` 行 | ~~"先 `/v2/…` 再裸路径"~~（主方案 §13-2、§19-4、§23.6-1 同步） |
| 2 | `getlist` / `externalmodel/getlist` / `getmappings` **不带 `mode` 直接 500**（源码硬下标 `query["mode"]` → `KeyError`）；`?mode=cache` 才 200；`latest` 在 raw GitHub 不通时返回空 `node_packs` | M1-06、M1-07 判据、§3.3、§4 attest 行（新增 `MANAGER_BAD_QUERY`） | ~~"`getlist` 可直接调用"~~ |
| 3 | **`Security-Level` 头服务端不读**（源码 0 命中 / `manager_server.py:127` 只读 `config.ini` / 差分实验三种发法状态码一致）；危险度＝`config.ini` 的 `security_level`（该机 `normal`）+ `allow_git_url_install=False` + `allow_pip_install=False`，改要**停机重启** | §0 取证表、§2.3（**删掉该 descriptor 并写明禁止再加**）、§5-B2、§6.1 裁剪行 | ~~"openapi 有声明 ⇒ 尽力而为照发该头，多发一份无害"~~（主方案 §7.1 第 2 条已删该 descriptor） |
| 4 | Studio 实况 **605 paths / OpenAPI 3.1.0 / v2026.11.4**；`start` 82 字段（required `model_name`/`training_type`/`format_type`）、**异步握手 `start_request_id` → `start-requests/{id}[/acknowledge\|/cancel]`（`pending\|accepted\|rejected`）** | §2.2（新增 `TrainSubmitHandshake` 建模 + 两条硬要求）、§5-B3、M4-02 | ~~"官方 15 端点"、"`/api/train/start` 请求体未取证（[D]）"~~ |
| 5 | **`stop{expected_job_id 必填, save 默认 true}`** ⇒ 默认落盘；取消要显式 `save:false`；`save:true` 要等落盘完才回收显存；`reset` body 可省；diffusion 侧 `stop` 同构 | §2.2 第 2 条、§2.4 取消段、M4-02、M0-14/M1-10 的配额归还语义（`soft` 期间不得提前归还） | ~~"`stop` 无 save/cancel 参数记载（[D]），Stop&Save 只有 UI 有"~~（本文 §7-4 就地标注反转） |
| 6 | **导出 REST 齐备**：`export/{lora,merged,gguf,diffusion-lora,base}` + `status/logs/logs/stream/load-checkpoint/cancel/cleanup/convert/q4nx/decision-info/moe-info/llm-compressor-probe`；`gguf.quantization_method` 默认 `Q4_K_M`；`merged.format_type` 四值枚举；`diffusion-lora` 必填 `lora_id`+`save_directory`；`push_to_hub` 默认 `false` | M4-03（**GGUF 主干改 REST、`cli.py` 降兜底**）、M4-00 的退路条款、§4 `m4_train_device.mjs` 行 | ~~"导出没有 REST 端点（[S]），GGUF 只能 `cli.py export`"~~ |
| 7 | 图像训练链路坐实：`POST /api/train/diffusion/dataset`（**multipart**，required `name`+`files[]`，可选 `create_only`）→ `POST /api/train/diffusion/start`（43 字段，required `base_model`/`data_dir`/`output_dir`） | M4-02（同族复用）、主方案 §12.2；`dataset` kind 的 v2 恢复条件（§6.1 该行）由此**有了真消费者** | — |
| 8 | 鉴权：train/export 全 `HTTPBearer`，无 token → `401 {"detail":"Not authenticated"}`，只有 `/api/health` 与 `/openapi.json` 免鉴权；长期 key `POST /api/auth/api-keys`（**只回显一次**）→ `DELETE /api/auth/api-keys/{key_id}` | §2.3（凭据形态约束）、§5-B3 的"需要用户准备"列 | ~~"首启 signup 用 setup token"式描述~~（实况是 `initialized:true` + `login_mode:'single'` + `default_username:'unsloth'`） |
| 9 | **风险**：Studio 自开 LAN 监听 `192.168.1.211:8889` + 源码里的 Cloudflare 隧道（`cloudflare_tunnel.py:813`）；Tailscale 不可达（只绑回环 + LAN），远程要 `ssh -L` | §5-B3（取证前置）、§2.3 警示；主方案 §12.2/§16 新增"可达态"与"启动前自检"要求 | — |
| 10 | Windows 既有故障三条（venv trampoline 损坏 / `Start-Process` 被 sshd 连带杀死 + 计划任务默认 CWD 让 `unsloth_cli` 拒跑 / Tailscale 打不通 Studio） | 主方案 §16 表末行 + §23.9-三；本文侧对应 **`launch.cwd` 必填**、`ctx.subprocess` 起不来时给"计划任务 + 显式 cwd"的下一步、能力探测判 `DEPENDENCY_MISSING` 而不是超时 | — |
| 11 | **首张真图跑通**（QwenImage21 GGUF 出图路径：`qwen-image-2.1-turbo-Q5_K_M.gguf`/`UnetLoaderGGUF` + `qwen3vl_8b_int8_convrot.safetensors`/`CLIPLoader type=qwen_image device=cpu` + `qwen_image_2.1_vae_bf16_comfyorg.safetensors`/`VAELoader` + `KSampler(euler/simple)`，8 步 cfg 1）⇒ `vramProfile` **第一格从 `null` 变 `source:'measured'`**：`512×512` ＝ `peakMiB 7807 / warmMs 37072 / wallMs 59451`、`1024×1024` ＝ `7893 MiB / 48446 ms`；值与锁一起回填（`sha16 0695a1463425471f` + `comfyCommit a20552b5e…`(v0.46.0-14) + `customNodeVersions{ComfyUI-GGUF:9ecc3c4, ComfyUI-Manager:967de88}`（`rev-parse --short=7`，先判目录自有 `.git`））；产物 `artifacts/g512c_e7e3541f.png` / `artifacts/g1024a_2526023f.png` 已肉眼 + PIL 双验，本机 `sha256sum` 与 attest 逐字节一致（**注意 PIL 读到的是 `RGBA`，attest 的 `pixelStats.mode` 记 `RGB` ⇒ core 落库时 `width/height/mime` 一律以自家探针实测为准，别抄 attest**） | 本文 **§2.9 新增实测条目**（峰值只取 `execution_start..execution_end` 窗口、`gpuMs` 取服务端时间戳、边际 ≈1.5 GiB 作 `reserve` 派生值）；主方案 §12.4 配额表 | ~~"配额表数字全部（未验证）、只能填 `null` 走四级降级"~~ —— **只解除第一格**：真·冷启动 `wallMs` 与 `queueWaitMs` **仍是 `null`**（ComfyUI 是不可重启的共享常驻服务 ⇒ 计费级冷启动需要一台**可独占重启的 worker**） |
| 12 | **观测主面是 `/api/jobs`，`/queue` 降为 debug 对照**：`/api/jobs` 单列贯穿 排队/运行/历史，带 `status ∈ in_progress\|completed\|failed`、**ms 级 `execution_start_time/execution_end_time`**（⇒ `gpuMs` 不需要 websocket）、`preview_output{filename,subfolder,type,metadata{kind,width,height},nodeId,mediaType}`、`execution_error{node_id,node_type,exception_type,exception_message,traceback}`、`pagination{offset,limit,total,has_more}`；`/queue` 只有 `queue_running/queue_pending` 的 **5 元位置组**，**无 status 字符串、无执行时间戳、无产物指针、无分页、无历史**，还逐项回显 ≈1.4 KB 全量 workflow | 本文 **§2.2 新增"poll 面定稿"三条**；主方案 §7.1-1、§12.3（观测面选型判据）、§12.3b② | ~~"共宿主纪律＝只发任务 + 只读观测 `/system_stats` `/queue`"~~（主方案 §12.3b② 已就地更正：只读主面改 `/api/jobs`，`/system_stats` 仍管显存，`/history` 管逐节点与缓存诊断，`/queue` 只作对照） |
| 13 | **`execution_cached` 是"真生成 vs 缓存回放"的唯一信号**：同 seed 复跑那次 **282 ms 返回、全部节点（含 `KSampler`）命中缓存** ⇒ 是重存不是生成，已剔除、**未进 `artifacts/`**；对照组 ＝ 换 seed 的 warm 跑（37.1 s、只三个 loader 命中、sha256 与首图明显不同）才是真生成 | 本文 **§2.7 `truth` 行 + M0-16 落库闸门新增用例**（全节点命中 → 不计为一次生成、不进 `usage`/配额/资产表、只记 `media_stats.settle{rule:'CACHE_REPLAY'}`，不新增 failure code）；主方案 **§3.10 新增该硬判据** | —（新发现；但它**补掉了反作弊门禁的一个洞**：产物字节 / 尺寸 / sha256 三项都区分不了一次重存，只有 `execution_cached` 能） |
| 14 | **两次失败如实是 `RECIPE_DRIFT`，不是 OOM**：① `qwen_image_2.1_vae_bf16.safetensors` 是 diffusers 的 **4 通道 `AutoencodingEngine`**，ComfyUI 的 VAE 装不进（`VAELoader` 抛 `size mismatch for encoder.conv_in.weight: copying [96,4,3,3] … expected [128,3,3,3]`）；② `qwen_2.5_vl_7b_fp8_scaled` 输出 **3584 维**而 UNET 要 **4096**（`KSampler` 抛 `Given normalized_shape=[4096] … got input of size[1, 46, 3584]`，白烧 50.7 s GPU）。定位方式是**只读源码**（`comfy/sd.py:2128` 以 `CLIPType.QWEN_IMAGE` + `TEModel.QWEN3VL_8B` 门控出 `qwen_image21.te`；`TextEncodeQwenImage21` 硬编码 `model_type=qwen3vl_8b`），**第三次一次改对、未成重试风暴**（6 次提交里只有这 2 次失败，显存全程未接近 1500 MiB 水位） | 主方案 **§3.9 纪律 4 下的两个正例**（同一份图在权重不匹配时是 400/失败而**不是降级出图** ⇒ `customNodeVersions` + 权重 `sha` 判得出来）；本文 §2.2 的"失败分类吃 `execution_error`，不从 HTTP 码猜"；**§4 `m1_comfyui.mjs --case recipe-drift` 的 fixture 应直接用这两条真实 exception 文本** | — |

**同日第四轮（首张真图）后的状态**：`docs/attest/gen-geekpro-2026-12-03.json`（24 766 B、**14 个顶层字段**：`schemaVersion/generatedAt/purpose/host/comfy/recipe/attested/profiles/runs/apiContract/guardrails/failures/verification/openQuestions`）把 §5 那句"B1 只剩'跑一张最小图 + 出 `attest.json`'"里的**跑图与 attest 两件事做完了**；但 **M0-03 的验收仍以 `m0_env_attest.mjs` 自己在本机与 GeekPro 各跑一次为准**（主方案 §23.9-四-8），**人工 attest 不补绿**（§18 反作弊门禁）。另记一条纪律：`recipe.sha16` 的定义是"对 API-format 图（`nodes` 字典、`sort_keys=True`、`separators=(',',':')`、`ensure_ascii=False`）取 sha256 前 16 位"，且**提交体里那个从未被执行的分叉节点（`4n/CLIPTextEncode`，negative 实际走 `TextEncodeQwenImage21` 输出 1）必须原样保留** —— `sha16` 锁的是"我们真正 POST 的那份 body"，清理死节点会让同一张图算出两个 `sha16`。

**仍需真机再验（本文侧的（未验证）清单，全部挂在 M4-00 / M1 前）**：`start` 响应体的 id 取值路径；握手 `pending→accepted` 时序与 `acknowledge` 是否客户端必须；`save:true` 真落盘与"save 完才回收显存"；`GET /api/train/stream` 是否存在；pip 装 V4 后的 `/v2` 形状；`allow_pip_install`/`allow_git_url_install` 在 loopback `--listen` 下的放开路径；`/v1/fine_tuning/jobs` 与 `/api/train/*` 的关系；`health.chat_only:true` 与训练可用性的关系；`m0_env_attest.mjs` 新断言在两台机上各跑一次。
