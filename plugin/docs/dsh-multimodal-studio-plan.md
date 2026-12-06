# DSH 多模态生成（图像 / 音乐 / 视频）插件方案 v0.1

> 目标：把"多模态生成"做成 **DSH Harness 的一等能力面**，由 harness（agent + 工具 + 编排 + 评审回环）驱动，而不是再做一个带按钮的 App。
> 主实现 = 标准 DSH bundle family；辅实现 = 场景 bundle（MusicBox / X-Theater 那种剧本层）；同时覆盖 ComfyUI / Unsloth 这类**服务工作流端**与**生成模型资产**的管理。
> 本文所有 DSH 接口均以本机运行的 `dsh 0.2.3-alpha.2` 实时 inspect + 安装文档为准，未核到的会显式标注 **（未验证）**。

---

## 0. 一页摘要

| 议题 | 结论 |
|---|---|
| 形态 | 一组 `@local/dsh-media-*` bundle（seam + Host 服务 + provider 适配器 + Client UI + skill + 场景 bundle），不是独立 App、不是 iframe 页面 |
| 能力面 | 新增 Host seam `ctx.media`（与 `ctx.web` / `ctx.lsp` / `ctx.subagents` 同构）：provider 注册表 + 归一化 GenerationSpec + Job/Asset 契约 |
| 模型可见面 | 4 个工具：`media_generate` / `media_job` / `media_asset` / `media_service`（一操作一入口，UI 与 agent 共用同一 Host 方法） |
| 编排 | 三条正路：工具直调（默认）→ `ctx.workflowEngine` 脚本（批量分镜/并行）→ skill 剧本 + actionCard 评审回环（场景）；长跑走 `ctx.jobs` |
| 评审 | 生成 → 多模态自评（image attachment 回灌）→ 变体/reroll（**配额上限**）→ actionCard 让用户 accept / reroll / variation / publish |
| 服务管理 | 复刻 `@deepseek-ai/dsh-mcp-manager` 范式做 fleet：config 驱动 + 运行时注册 + status/restart/probe/watch，密钥走 `${credential:REF}` |
| 模型资产 | 复刻 `dsh-experimental-speech-to-text-sensevoice` 范式做 prepare：pin revision + SHA-256 校验 + 多 origin（含 hf-mirror）探测 + 空闲释放 |
| 场景化 | MusicBox / X-Theater 降级为**剧本 bundle**（preset + skill + prompt 包 + 卡片/导出模板），能力全部下沉复用 |
| 算力仲裁 | **全局显存/算力准入服务**（`/system_stats` 实测数据 + 互斥组 + 配额表 + 抢占需审批）——这是三仓共同缺失、最该由 harness 持有的一层 |
| 配方注册表 | ComfyUI 图作为**数据资产**（API-format + `argBindings` + `sha16` 锁 + `vramProfile` + `evidence`），永不执行外部 workflow |
| 诚实契约 | 资产 manifest 强制带 `truth`（stub/placeholder/degradation 双份数据）、`compliance`（license/水印/AI 标识）、`evidence`（host/prompt_id/wallMs）；缺依赖 **503 不出货** |
| 回归基线 | 自举验收套件（自带 fake provider）+ 能力清单从构建输入算 + 提示词字节冻结 + **前置超时一律判红** —— 三个旧仓都没 CI，我们这次带上 |
| 端侧 | 手机只做"便宜的感知活"（离线 ASR / TTS 试听 / 端侧 VLM 抽帧初筛）与被调度的执行器；**生成类 provider 不放端侧**（16 G 卡都只装得下一个引擎） |
| 第一版 | **M0 ＝ 三个 spike + 两本账**（作业面 / 出网面 / 验收环境取证 + `media_runs`、`media_stats`，见 §23.3 与 §20）；任一 spike 不过就不写 provider、不进 M1。"seam + 云端图像 provider + 资产库 + 内联渲染 + 评审卡"的闭环顺延为 M1 预演（UI 精修靠后） |

---

## 1. 需求梳理（你的原始诉求 → 可实现条目）

| 原始诉求 | 拆成的可实现条目 | 落在哪 |
|---|---|---|
| "很好的嵌入到 dsh 的 harness 流程" | agent 能自己发现能力、自己决定用哪个 provider/模型、能取消、能看进度、产物能回到会话被引用 | §5 §7 §8 |
| "由 harness 驱动多模态的工作流生成" | 可编排的原子步骤 + DAG（分镜）+ 并行 + 失败重试 + **配额**护栏 + 自评回环 | §11 |
| "基于标准 DSH 插件能力和规范" | 只用 bundle/patch/tools/skills/slots/projection/storage/credentials/approval 这些官方扩展点，零 hack、零 DOM 侵入 | §4 §5 §10 |
| "场景化能力（MusicBox、X-Theater）" | 场景 = 剧本 bundle（preset+skill+模板），可安装可禁用，不复制能力代码 | §14 |
| "ComfyUI 和 unsloth 这种服务工作流端的管理" | fleet 管理面（起停/健康/队列/日志/取消）+ 两套 provider 适配器 | §12 |
| "音乐图像视频生成模型的管理" | 模型注册表（身份/来源/校验/落盘位置/被谁引用）+ 下载与校验 + 显存/配额调度 + GC | §13 |
| 辅：端侧智能体/端侧 App 已有成果不废弃 | 端侧推理以 provider 形式注册进来，端侧只做执行器 | §15 |

**明确不做（避免 scope 膨胀）**

- 不做 Web 端的"时间轴剪辑器"（那是独立产品，DSH 里只负责生成产物 + 交付 + 可续做）。
- 不自建模型服务（不在插件里嵌推理引擎）；只管理进程/接口 + 契约。
- 不在插件里保存 API Key 明文（一律 `ctx.credentials`）。
- 不做"第二个聊天入口"；一切从会话出发。

---

## 2. 为什么现有三个项目"不对味"（工程诊断）

> 结论由实读源码 + **本机实跑测试**支撑，全文与逐条证据见 [fact-sheet-legacy-repos.md](../.research/fact-sheet-legacy-repos.md)。

**先纠正一个前提：三个仓都不是 UI 壳。** 图/视频/音乐都有真 pipeline 与真机 evidence（MusicBox 的 `h3-fl2va` manifest 里连 `wall_s 450`、"15.93 GB 卡装不下只能 Staged 流式"都记着；`h3-image-broll` 直接写 `evidence:null` + "不伪造 evidence"）。实测信号：

- MusicBox：`node --test test/acceptance/*.test.js` → **404 tests / 359 pass / 0 fail / 45 登记式 skip**（套件自举：自己起 server、自带 fake executor、白盒读 SQLite 核 `Σdelta==balance`）。
- X-Theater：`node test/run.js` → **15 例 / 14 pass / 1 fail**（`V12_nodes_registry_ops` 在全新克隆下必红，冻结 10 天无人管）。
- TongYi-Lite：450 commits、`lib/` 75.4k 行、132 个测试文件；本机无 flutter 未量到（这条我没验）。

所以问题**不在完成度，在架构归属**。八条根因，条条有出处：

| # | 根因 | 证据（可去读的文件） |
|---|---|---|
| 1 | **没有共享编排中枢，同一件事实现三遍且已分叉** | ComfyUI 客户端 3 份（`comfyui_gen_service.dart` 79.7 KB / `executor/lib/comfy.js`+`lanes/mv.js` 102 KB / `dag/adapters/comfy.js`），MusicBox 注释自认"非跨仓引用"＝手抄；ACE-Step 服务端 md5 实测：X-Theater 与 MusicBox `server.py.orig` **字节相同**，第三份已分叉（+`/ref` +`ACESTEP_KEEP_RESIDENT`）；队列 2 套、governance 2 套、提示词 2 套、agent loop 3 套 |
| 2 | **三套 harness 是"抄+补"关系，不是共用** | MusicBox 计划文档原文「智能体引擎从 TongYi-Lite 搬 Dart 代码，但必须自建四件它没有的东西」；X-Theater 退到正则 + 单轮 JSON |
| 3 | **模型/显存没有全局仲裁者** | 同两台机上并存 :8090/:8188/:8190/:8191/:8390/:8391/:8395/:9880；互斥逻辑分散在 `llm.js` monitor（LLM 在线禁本机生图）、`t2v.local.js` 生成前强制 `/free`、`pickVideoUnet()` 运行时问 `/object_info`、TongYi-Lite"App 撤掉显存按钮"。H3 常驻 ~37 G、LTX 峰值 15.8 G 这类数字**靠注释传递** |
| 4 | **工作流"图"没有统一表达层** | X-Theater 目录叫 `dag/` 但里面是 lane 队列，真图是 20 个 ComfyUI 模板 + `api/cards.js`(71.8 KB) 硬编码 C1→C8；MusicBox 是 jobs 类型表 + 六步向导；TongYi-Lite 是"语义工具→具名配方→后端"三层。三份 manifest 同族但各自漂移 |
| 5 | **产物契约三种形状，跨仓不可复用** | MusicBox 有 `gen_engine/gen_seed/gen_params/lineage_*/license_*/ai_label` 但只在 SQLite；X-Theater 有 sidecar `<id>.meta.json` 落 `var/`；TongYi-Lite 只有导出到 Download。**没有共同的 asset manifest** |
| 6 | **闸门很强但全是人肉闸门** | 三仓都无 CI；X-Theater `V12` 红了 11 天没人被提醒；`V5`/`V10` 在关键前置**超时**时仍判 PASS —— "诚实的降级"和"该红的红"没有区分 |
| 7 | **可评估性被发布方式扭曲** | TongYi-Lite 630 MB（474 MB APK + 433 MB `_probe/` 编译产物）进 git，docs 是匿名 404 私有 submodule；X-Theater **没有 LICENSE** |
| 8 | **中枢正在 MusicBox 长成形，但长成了音乐产品的形状** | 10 天 120 commits；把 X-Theater 当"只发任务 + 只读观测、永不 `/free`/`kill`"的 GPU 宿主（ADR-MV-4）；X-Theater 冻结、TongYi-Lite 仍是手机 App |

**最该被记住的一条**：X-Theater 的 `docs/theater-agent-platform-adr.md`（ADR-003）**已经正式裁决**"L2 runtime 由已部署的 DSH 实例承载"（每会话一个实例、DSH 自带 shell/文件/代码执行工具整体禁用、ApprovalPanel 降级为展示层、JSONL trace 入 AgentRun 账本、版本 pin 死）——而实现侧只交付了 `l2/modeA.js` 这 **123 行的 `dsh-stub`**，全仓 grep 没有任何拉起 DSH 的代码。**纸面裁决与代码之间断了一整段，这个方案要补的就是这一段。**

**对症下药**（逐条对应根因，见 §7 provider 契约 / §12 fleet+算力仲裁 / §13 模型与配方注册表 / §6 资产契约 / §16 治理 / §17 回归基线）：
① 能力以 provider 为单位存在，不以 App 特性为单位（治 1、2）；② 全局算力/显存仲裁 + fleet 台账（治 3）；③ 归一化 spec + 可注册**配方**层（治 4）；④ 统一 Asset manifest + 诚实产物纪律（治 5）；⑤ 自举验收套件 + 能力清单机检 + 断言强度闸门进插件自己的 CI（治 6）；⑦ 场景 bundle 只装 YAML+skill+模板，代码零复制（治 1、8）。

---

## 3. 关键设计决策（含取舍）

### 3.1 新建 `ctx.media` seam，而不是直接注册一堆工具

对标 `@deepseek-ai/dsh-web`（seam）+ `@deepseek-ai/dsh-web-deepseek-api`（provider）+ `@deepseek-ai/dsh-tool-web`（模型面）的三段式。理由：

- provider 可独立安装/禁用，profile 里没有就不激活（`inject` / `ctx.inject` 语义）；
- 场景 bundle 与 provider 解耦，MusicBox 只声明"要什么能力"，不关心是 ComfyUI 还是云端；
- 能力协商（capability）能写进系统提示词的**慢变部分**，模型才知道该用哪个 provider。

**取舍**：seam 包要维护类型与 zod schema，前期成本比"直接写工具"高；但这是唯一能让端侧 / 云端 / ComfyUI / 训练侧共存的结构。

### 3.2 归一化 `GenerationSpec`，provider 只实现最小面

不要让模型直接写 ComfyUI graph 或某家 API 的 body。模型看到的是：

```
kind: image | music | video | voice | train | asr | vision-eval | dataset   // 后三类不是"生成"，分类理由见 §8 的 kind 分类表
prompt / negative / styleRefs[] / refAssets[] (attachmentId|assetId)
composition: { aspect, duration, fps, shots[], camera, bpm, key, lyrics, voiceId, captions, ... }
render: { quality, steps?, seed?, variants, upscale?, format }
delivery: { publish?: bool, naming?, dir? }
```

provider 侧只做 `capability` 协商 + `compile(spec) → 后端任务` + `poll/stream → 产物`。
**取舍**：归一化面必然只覆盖 80% 能力，剩下 20% 用 `providerParams: {}` 逃生舱（并在工具描述里说明"只在 provider 明确声明时填"）。

### 3.3 产物是资产（Asset），不是文件路径

- 内容寻址：`assetId = sha256(bytes)`，落在 `$DSH_HOME/media/objects/<2hex>/<assetId>`；
- 每个资产一份 `manifest.json`：kind/mime/bytes/dims/duration/血缘（jobId、parentAssetIds、modelRefs、seed、graphHash、promptHash）/派生物（thumb、poster、波形）；
- **交付副本**才进 workspace（用户可见目录），走 `present` / file link 规范；`$DSH_HOME/media` 是派生缓存，删了可重建。

理由与 DSH 原则一致："会话日志是唯一真相，插件内存是派生缓存"。资产库同理：可由 manifest 重建索引。

### 3.4 状态用 sessionProjection 派生，不用 appendPluginRecord

`practices.md` 明确：新增事件类型会破坏重放，`appendPluginRecord()` 只保留 best-effort。所以：

- 会话内的"本会话生成了哪些 job/asset"**从 `tool/result` 折叠**出来（projection key `mediaJobs`，`stateVersion` 起步 1）；
- 全局资产库/fleet 状态是 **Host 侧持久数据**，落 `ctx.storage.domain` 域（`media_assets` / `media_services` / `media_models`），不进会话日志；
- Client 需要看的值通过 projection 的 `wire.view` 预计算下发，Client 不自己折事件。

### 3.5 fleet 管理照抄 mcp-manager，模型准备照抄 sensevoice

- fleet：`config.services`（`.volatile()` 支持原地更新）+ 运行时注册；每个服务一个实例；`status / restart / probe / watch`（`@Remote` stream）；密钥 `${credential:REF}` 模板。
- prepare：pin revision + size + SHA-256 校验 + `modelOrigins`（huggingface.co / hf-mirror）并发 HEAD 探测、首个 2xx 优先、失败降级到配置顺序；已校验文件取消后可复用；`idleTimeoutMs` 释放常驻进程（显存）。

这两条在官方包里已有成熟范式，**不要自己发明**。

### 3.6 图像可以进模型，音视频不能（硬约束，决定 UI 设计）

实测 `attachments.imageLimits` 的 `ImageMediaType` 只有 `png/jpeg/webp/gif`。因此：

- 图像 → `saveImages()` 得到 `ImageAttachmentRef`，能作为 image block 回灌给模型做自评，也能在卡片里渲染；
- 音频/视频 → 只能 `saveFile()` 成 file attachment，或直接走自有 `webServer` 路由 + 自绘 `<audio>/<video>`；
- 视频的自评靠**抽帧成图**（ffmpeg）再走 image 路径 —— 这是视频能进入"评审回环"的唯一通道。

### 3.7 场景 = 剧本 bundle，不是 fork 的 App

场景 bundle 只允许包含：agent preset 声明（persona + 启用的 provider + 工具策略）、skill（流程剧本 + checklist）、prompt/风格包、actionCard 模板参数、导出模板。禁止包含：生成调用代码、模型下载代码、UI 组件复制。
**收益**：MusicBox 与 X-Theater 的差异收敛成"两份 YAML + 两份 skill 文档"，可被 harness 复用与评测。

### 3.8 一图看清"谁驱动谁"

```
用户 ──▶ 会话(agent) ──tool──▶ ctx.media ──▶ provider adapter ──▶ 后端(ComfyUI/云端/端侧/训练)
  ▲          │                      │
  │          │                      ├─▶ ctx.jobs（长跑） / ctx.workflowEngine（批量编排）
  │          │                      ├─▶ ctx.storage.domain（资产库/fleet/模型表）
  │          │                      └─▶ ctx.credentials（密钥）
  │          ▼
  └── actionCard(accept/reroll/variation/publish) ◀── 自评(图像/抽帧回灌) 
```

### 3.9 配方（Recipe）层：ComfyUI 图是**数据资产**，不是代码

根因 4 的对症设计。三个仓各自持有 ComfyUI 模板 manifest（X-Theater 20 个 + 33 KB `manifest.json`；MusicBox `templates/manifest.json` + `tmpl_sha16` 锁），schema 同族却漂移，锁只锁得住自己仓。DSH 侧收成一个注册表：

```js
recipe = {
  id: 'mv.broll.t2i.h3', provider: 'comfyui', revision: 3,
  graphApiFormat: {...},              // API-format 图（唯一可提交形态）
  argBindings: { prompt:'42.text', seed:'42.seed', width:'7.width', refs:'3.image' },
  fallbackBindings: {...}, presets: { '720p-fast': {...} },
  requires:   { nodes:['UNETLoader','VAELoader'],          // /object_info 的类名；核心节点与自定义节点要分开列，见纪律 4
                comfyCommit:'a1b2c3d',                       // 图字节锁不住节点漂移（纪律 4）
                customNodeVersions:{ 'comfyui-controlnet':'1.1.42', 'was-node-suite':'1.0.38' },  // 字段名与设计文档 §2.6 一致
                models:[{kind:'diffusion_model', sha:'…'}] },
  vramProfile:{ peakMiB: 15800, warmMs: 15040, wallMs: 24060 },   // 本机实测 15.04 s / 24.06 s，单位统一 ms（§23.2）
  sha16: '…',                         // 提交前校验，不符 → RECIPE_DRIFT 拒跑
  evidence: { promptId, host:'gx10-85f3', wallMs: 24060, seed, out:'sha256:…' } | null   // 旧仓字段名是 wall_s，我们的字段名一律 ms 后缀
}
```

四条纪律直接抄现成的（前三条都是**事故换来的**，第四条是**开源自托管的可复现要求**，见 §23.5-1）：
1. **永不执行外部/用户提交的 workflow**，只提交注册表里的配方（MusicBox 铁律）；
2. **`sha16` 漂移即拒跑**（`COMFY_TMPL_DRIFT`），别相信"应该还是那版图"；
3. **`evidence` 可以为 null 但必须写 null**，不许伪造（X-Theater `h3-image-broll` 的示范）。
   `requires` 用来在提交前就报"缺哪个节点/权重 + 怎么装"，而不是等 ComfyUI 回一坨 400 `node_errors`。
4. **`requires` 必须锁 `comfyCommit` + 自定义节点版本集合**（X-Theater 的 `runtime/templates/manifest.json` 本来就带 `comfy_commit` / `weights[]`，我们抄漏了）。动机**不是**防事故而是**可复现**：本项目开源自托管，别人在他机复现同一条产物需要"图 `sha16` + ComfyUI commit + 节点版本集合 + 模型 `sha256`"四件套，少一件就复现不出来（§23.5-1）。只锁图字节时，节点升级会让同一张图回 400 而 `sha16` 比对通过 → `RECIPE_DRIFT` 判不出来这类失败。所以提交前做**三重锁**（`recipeSha16` + `comfyCommit` + `customNodeVersions`），任一不符都归 `RECIPE_DRIFT`，但在 `nextAction` 里区分"图漂移"与"节点版本漂移"并给出"装/回滚哪个节点版本"（**不另立新 code**，与设计文档 M1-01 判据一致）。
   **首张真图把这条纪律跑成了两个正例（2026-12-03，证据 `docs/attest/gen-geekpro-2026-12-03.json` 的 `failures[]`；两条都按 §11 taxonomy 归 `RECIPE_DRIFT`，都不是 OOM）**：
   - **① VAE 是"看着能选、其实装不进"**：`qwen_image_2.1_vae_bf16.safetensors` 其实是 diffusers 的 **4 通道 `AutoencodingEngine`**，ComfyUI 的 Qwen-Image VAE 装不进去，尽管它照样出现在 `VAELoader` 的候选下拉里 —— `VAELoader` 抛 `RuntimeError: size mismatch for encoder.conv_in.weight: copying [96,4,3,3] ... expected [128,3,3,3]`（616 ms 即失败、`gpuMs 285`）。正解是同目录另一枚 `qwen_image_2.1_vae_bf16_comfyorg.safetensors`。**教训：`/object_info` 的 combo 里"能选到"不等于"能装进"，文件名近似也不是身份** —— 这正是 `requires.models[].sha` 要锁**权重内容**而不是锁文件名的原因。
   - **② 文本编码器维度对不上**：`qwen_2.5_vl_7b_fp8_scaled.safetensors` 输出 **3584 维**，而 Qwen-Image-2.1 的 UNET 要 **4096 维** conditioning —— `KSampler` 抛 `RuntimeError: Given normalized_shape=[4096], expected input with shape [*4096], but got input of size[1, 46, 3584]`（`wallMs 51153` 才炸，白烧 `gpuMs 50741`）。定位**只靠读源码，没有试错**：`comfy/sd.py:2128` 用 `CLIPType.QWEN_IMAGE` + `TEModel.QWEN3VL_8B` 门控 Qwen-Image-2.1 的 clip 目标（→ `qwen_image21.te`），`TextEncodeQwenImage21` 又把 tokenizer/TE 硬编码成 `model_type=qwen3vl_8b` ⇒ 文本编码器**只能**是 Qwen3-VL-8B。第三次**一次改对**（`clip_name=qwen3vl_8b_int8_convrot.safetensors` + `type=qwen_image`），中间**没有形成重试风暴**：`guardrails.submissions` 共 6 次、失败只有这两次，两次之间夹的是"只读源码"那一步，不是再赌一把。
   - **两例合起来才是 §3.9 四件套锁的正当性**：同一份图在**权重不匹配**时的表现是 **400／运行期失败，而不是静默降级出一张"能看但错"的图** —— `RECIPE_DRIFT` 判得出来，前提是我们真记了 `comfyCommit` + `customNodeVersions` + 权重 `sha`；只锁图 `sha16` 时这两次都会被归成"引擎抽风"。由此定一条诊断纪律：**`RECIPE_DRIFT` 的第一手依据是节点的 `exception_type` / `exception_message`（`/api/jobs` 的 `execution_error{node_id,node_type,exception_type,exception_message,traceback}`，或 `/history` 的 `status_str=error` + `status.messages`），不是资源数** —— 本次显存全程未接近 1500 MiB 水位（提交前最低空闲 9788 MiB、`allSubmitsPassed:true`），把这两次误记成 `OOM` / `VRAM_DENIED` 会把用户引向"降分辨率"这种完全无效的下一步。
   `requires.nodes` 要区分**核心节点**与**自定义节点**：示例里的 `UNETLoader` / `VAELoader` 是 ComfyUI 核心节点，不该进"缺哪个自定义节点、怎么装"的诊断路径（那是 §13 Manager 的输入），混了会给出"去装核心节点"这种无法执行的结论。`comfyCommit` 与 `customNodeVersions` 由 fleet 在 `probe()` 时实测回写（`/system_stats` 的 version + Manager 的 installed/versions 路由；Manager 未开启时按 §13-1 回报 `MANAGER_DISABLED`，**此时 `customNodeVersions` 只能记 `null` 并如实标注"未验证"**，不许拿上次成功探测的缓存冒充）。

模型选择也照抄 `pickVideoUnet()` 的做法：**运行时问 `/object_info` 现挑**（NVFP4 > int8 > fl2va），不写死文件名，探测失败才回落并**在返回里说明回落了**。

### 3.10 诚实产物纪律（反撒谎，写进契约而不是靠自觉）

X-Theater 在这点上做得比大多数商业产品好，直接标准化：

- 桩产物必须自我标记：`kind:'*-stub'` + `placeholder:true`，且**默认可见**（不能只在日志里）；
- 依赖缺失 → **503 如实拦截，绝不用占位文件冒充成片**（`compose` 缺 ffmpeg 就是 `COMPOSE_NO_FFMPEG`，此前"28 字节占位冒充成片出货"是真实事故）；
- 降级要留两条数据：**审计那份与上屏那份分开**（MusicBox `degradation` / `degradationNotice`），审计那份永远记真相；
- **降档只能降技术档位，不许降计费/交付维度**（MusicBox 的 ladder 全部退化成恒等函数的原因：曾把 count/sec 裁掉，用户付 45 分被静默降为 1 候选×半时长且不退款）→ 我们的 `variants`/`duration` 一旦被用户选定，重试必须**保真重跑**；
- 报错文案必须是"下一步能照做的中文"（TongYi-Lite 的媒体后端纪律），不是把 ComfyUI 的 400 天书原样吐回模型；
- **像素预算只向下吸附并解释原因**（TongYi-Lite `video_budget.dart`：超预算自动降到最近可行档 + 说明"5060 Ti 上 1216×832 要 812 秒"）；
- **显存卸载/预热永远不作为客户端按钮**（跨用户破坏性动作，只由 fleet 按策略做）。
- **"真生成 vs 缓存回放"只能由 `/history` 的 `execution_cached` 判，core 落库时它是硬判据**（2026-12-03 首张真图实测出的坑，证据 `docs/attest/gen-geekpro-2026-12-03.json` 的 `runs[].cachedNodes` 与 `verification.excluded`）。事件流里 `execution_start / execution_cached / execution_error / execution_success` 四条之中，`execution_cached` 列出的"被缓存跳过的节点 id 集合"是**唯一能把真生成与重存区分开的信号**：`status_str=success`、有 `outputs.images`、有产物字节，这些**全都区分不了**——同 seed 复跑的那一次 **282 ms 就返回，`execution_cached` 里躺着全部节点（连 `KSampler` 都在内）**，它只是把已算好的 latent 重新存了一遍，**不是一次生成**；该次已被剔除、未进 `artifacts/`（对照片：换 seed 的 warm 跑 37.1 s、`cachedNodes` 只有三个 loader，且与首图 sha256 明显不同，才是真生成）。
  ⇒ **落库闸门规则（不许留给 provider 自觉）**：一次提交若"图内全部执行节点 ⊆ `execution_cached`"，**不得计为一次生成** —— `media_runs.state` 不进 `succeeded`、不进 `usage` 与配额计量、不出资产卡、不落 `media_assets`，只写一条 `media_stats` 的 `settle` 观测事件并在其 `rule` 上标 `CACHE_REPLAY`（**不新增 failure code，§11 taxonomy 不动**）；provider 自报的 `cachedNodes` 与 core 从 `/history` 读到的不一致 → `truth.mismatch[]` 且 `publish` fail-closed。**没有这条，`fakeArtifactCount == 0` 会在同 seed 重提（reroll 未换 seed、重试命中 `idemKey`、用户点"再来一次"）时被静默击穿** —— 一张 282 ms 的重存图和一次真生成在产物面上完全同形，账本却白记一次 GPU 时长与一张卡。

---

## 4. 包拆分（bundle family）

全部放在本仓库 `plugin/` 下，`@local/*` 前缀，零 `@deepseek-ai/*` 运行时 import（只用 Host 注入的服务与浏览器内置模块表），保持与 `dsh-device-manager` 一致的"本地目录即可安装"特性。

| 包 | 层 | 职责 | 依赖注入 |
|---|---|---|---|
| `dsh-media` | seam | `ctx.media` 抽象：provider 契约、`GenerationSpec`/`MediaJob`/`MediaAsset` zod schema、错误分类 | — |
| `dsh-media-core` | Host | registry / queue / asset store / projection / tools / actionCard / skill / 媒体路由 / 系统提示词段 / **egress 唯一出口** / 两本账 | tools, sessions, sessionProjections, storage, storageDomain, credentials, approval, userQuestions, webServer, attachments, jobs, fs, sandboxPolicy, skills, systemPrompt, commands, **authorization**（§7.1 oauth）, subprocess（worker 由 core 代持） |
| `dsh-media-provider-cloud` | provider | 提交→轮询→取产物 型云端（图像/音乐/视频各家）；**不含 HTTP 客户端**，只调 core 注入的 worker 通道 | media, credentials, subprocess（**由 core 代持，走 egress 唯一出口**，见 §23.1-Q7） |
| `dsh-media-provider-comfyui` | provider + fleet | graph 编译、WS 进度、产物拉取、模型目录/安装、节点缺失诊断 | media, subprocess, jobs, credentials |
| `dsh-media-provider-unsloth` | provider + fleet | 微调作业生命周期、日志、checkpoint、GGUF 导出 | media, subprocess, terminals, jobs, storageDomain |
| `dsh-media-provider-local` | provider | 本机常驻推理进程（diffusers / ACE-Step / LTX / GGUF） | media, subprocess, jobs |
| `dsh-media-provider-device` | provider | 端侧（Android）执行器：经 DSH-Phone peer 调端侧模型 | media, connection, remoteAccess |
| `dsh-client-ui-media` | Client | tool row 内联渲染、右栏 Media 面板（资产/队列/fleet）、Settings 页、composer dock 轻控件、`@asset` 引用源 | client-locale, client-ui-conversation, client-ui-tool, client-ui-session-panel, client-ui-settings, client-resources |
| `dsh-skill-media-studio` | skill | 渐进披露的剧本：分镜表、调色/母带 checklist、发布规格 | skills |
| `dsh-scene-musicbox` / `dsh-scene-xtheater` | 场景 | preset 声明 + skill + prompt/风格包 + 卡片与导出模板 | agent-preset, media-core |

目录草案（core）：

```
dsh-media-core/
  package.json           # exports: . /client ./locale/*.json ./icon ; dsh.bundle.patch
  cordis.patch.yml       # insert: media-core（+ provider 行由各自 bundle 插）
  index.js               # export function apply(ctx, config)；export const Config
  client.js              # 浏览器半：slots 注册（懒工厂）
  lib/
    schemas.js           # GenerationSpec / MediaJob / MediaAsset / ProviderCapability (zod)
    registry.js          # provider 注册、能力协商、健康探测
    queue.js             # 并发闸 / 配额 / 幂等 / 重试 / 优先级 / 租约档位
    assets.js            # 内容寻址存储、manifest、派生物（thumb/波形/首帧）
    projection.js        # mediaJobs 投影（apply/view/stateVersion）
    tools.js             # media_generate / media_job / media_asset / media_service
    cards.js             # actionCards kind: media.review
    routes.js            # webServer 媒体路由（Range、鉴权、缓存头）
    prompt.js            # systemPrompt.section（只放慢变事实）
    skills.js            # skillProvider 注册
    fleet.js             # services 起停/探测/日志（mcp-manager 范式）+ observationOnly 档位判定
    egress.js            # **egress 唯一出口**：allowlist / 永久拒 `/free` / observationOnly 拒绝 / 每次出口写 media_stats
    ledgers.js           # `media_runs` + `media_stats` 两本账（§6.1）+ boot reconcile
    models.js            # 模型注册表 + prepare（sha256/多 origin）
    recipes.js           # 配方注册表：API-format 图 + argBindings + sha16 锁 + evidence
    compute.js           # 全局算力/显存仲裁（准入 + 互斥 + 降档 + 释放）
    truth.js             # 诚实产物校验：stub/placeholder/degradation/503 语义
  locale/{zh,en}.json    # meta.title/description/detail + UI 文案
  docs/DETAIL.md + preview.svg
  icon.svg
```

> `Config` 一律声明进包并在 `cordis.patch.yml` 可改；密钥字段用 `volatile` + credentials，不走 config 明文。

---

## 5. 数据流（一次"生成一首歌 + 一支 MV"）

```
1  agent 读 systemPrompt 的「媒体能力矩阵」（慢变，文本稳定）→ 决定 provider/model
2  agent 调 media_generate{kind:music, spec}      → ctx.media.start()
3     幂等键命中缓存 → 直接返回既有 asset
     否则 入队（并发闸/**配额**）→ 昂贵动作先出**确认票**（预计 `gpuMs` + 预计 `queueWaitMs` + 可取消；云端另加"可能产生第三方费用"提示）
     → provider.submit（一律过 **egress 唯一出口**，§7）→ ctx.jobs 挂长跑 → 返回 {jobId, runId, 预计耗时}
4  agent 可 media_job{action:"wait"|"read"|"kill"}；UI 侧由 projection.wire.view 实时显示进度
5  完成 → provider 回产物 → 写 $DSH_HOME/media → manifest → 投影更新 → 记录 actionCard 提案
6  自评：图像直接 saveImages 回灌；视频抽帧；音频（转谱/响度/时长）以文本摘要回灌（未验证：需实测有效性）
7  agent 判断不达 → variants/reroll（受**会话配额**与日重跑次数上限，§11），或 ask_user 收偏好；重跑必须保真
8  达标 → media_generate{delivery.publish:true} → **闸门校验（aiLabel / licenseUsage / consent，fail-closed）**→ 拷进 workspace renders/ → present / file link
9  actionCard verbs：accept / reroll / variation / publish / 换模型重跑
```

关键点：**第 6 步的自评信号是"由 harness 驱动"的实质**。没有可验证信号，agent 只是在盲开盲盒；这也是三个旧项目最缺的一环。

---

## 6. 数据模型（`storageDomain` 域 + 投影声明草案）

```js
// ctx.storageDomain 域（Host 持久数据，可重建）—— 与 docs/design-implementation.md §2.6 同表同术语
// 真实 API ＝ ctx.storageDomain（亦可 ctx.storage.domain）上的 DomainFacility：
//   defineDomain({name,version,layout,global?,tables}) → await open(spec)
//   → domain.table(k).put/get/entries/keys/size/delete/deleteMany/update
//   ⚠ 无 append 原语，且 update 要求 key 已存在 —— §6.1 的 append-only 是**约定不是能力**。
//   证据：dsh-storage-domain types/index.d.ts:20-29,52-90、spec.d.ts:31-68、domain.d.ts:37-95,101-122
media_assets  tables{manifests, bySession, deleted}  global{indexVersion}   layout:per-record
              // 血缘 / 派生物 / 发布记录 + consent·visibility·ttlMs（§6.2）+ 反向索引 + 回收站
media_models  tables{refs, origins}                   global{lastProbeAt}    layout:per-record
              // 身份 / 来源 / sha256 / 落盘路径 / usedBy 引用计数
media_services tables{services, egress_log}           global{bootId}         layout:single
              // fleet 台账 + **egress 唯一出口的审计**（**不当外部任务账本用**，见 media_runs）
media_quota   tables{sessions, hosts}                 global{day}            layout:single
              // 会话/主机级配额：gpuMs 上限、显存峰值上限、并发数、日重跑次数（§23.2 的"每会话"落这里）
media_runs    tables{runs, archive}                   global{seq,lastReconcileAt} layout:per-record
              // §6.1 记录一：外部运行账本（正确性必需，重启可恢复）
media_stats   tables{events, agg}                     global{seq}            layout:per-record
              // §6.1 记录二：append-only 用量事件流（零填充 seq）+ 可重算的派生聚合
```

```js
// sessionProjections 单元（会话内派生状态）
key: 'mediaJobs'
stateVersion: 1
init(header) → { jobs: {}, order: [] }
apply(state, event):
  - event.type === 'tool/result' && 是 media_* 的结果 → 折叠 job 摘要（含 assetId 列表、状态、错误）
  - 其它 event → 返回同一引用（practices.md：不变换不发布）
wire.view → 面板需要的最小切片（running/queued/failed 计数 + 最近 N 条）
```

`AssetManifest` 草案（字段即契约，后续 provider 只能填不能改语义）：

```jsonc
{
  "id": "sha256:…", "kind": "video", "mime": "video/mp4",
  "bytes": 18432100, "durationMs": 15000, "fps": 24, "width": 1280, "height": 720,
  "preview": { "poster": "sha256:…", "thumbs": ["sha256:…"], "waveform": null },
  "lineage": {
    "jobId": "media-1a2b", "sessionId": "…", "turn": 7, "toolCallId": "…",
    "provider": "comfyui", "service": "comfy-local", "recipe": "mv.broll.t2i.h3@3",
    "recipeSha16": "…", "model": "wan-2.1-1.3b@rev42", "modelSha": "…",
    "graphHash": "…", "promptHash": "…", "seed": 1234,
    "params": { /* 归一化 spec 的落定值：steps/fps/duration/bpm… */ },
    "parentAssets": ["sha256:…"]
  },
  "truth": {                          // §3.10 反撒谎字段，全部必填
    "stub": false, "placeholder": false, "kindStub": null,
    "degradation": [{ "field":"fps", "from":24, "to":16, "reason":"VRAM" }],
    "degradationNotice": "帧率降到 16 以适配显存"   // 审计那份与上屏那份是两条数据
  },
  "compliance": { "aiLabel": true, "watermark": "explicit", "licenseModel": "…",
                  "licenseUsage": "commercial-ok|non-commercial|no-redistribution|attribution|missing", "music": [],
                  "consent": { "granted": true, "scope": ["voice-clone"], "evidenceRef": "credential:REF",
                               "grantedAt": 1764729600000, "revokedAt": null },   // §6.2：缺字段＝未授权
                  "visibility": "private|session|team|public", "ttlMs": 259200000 },
  "evidence": { "host": "gx10-85f3", "externalId": "prompt_id", "wallMs": 24060, "warmMs": 15040,
                "out": "sha256:…", "attestRef": "attest.json#…" },   // §18 反作弊取证件；无真机证据必须显式 null
  "usage": { "gpuMs": 24060, "vramPeakMiB": 15800, "vramMs": 391000, "queueWaitMs": 1200,
             "source": { "gpuMs": "measured", "vramPeakMiB": "reported" } },     // §23.2：结算字段作废，只留物理量（单位统一 ms / MiB）
  "delivery": { "publishedTo": "renders/mv-final.mp4", "publishedAt": null,
              "aiLabeled": false, "licenseCleared": false }
  // 每个字段块的【生产者 / 必填(R|O|—) / null 语义 / core 校验】见 §6.3，不许再靠 provider 自觉
  // publishedAt 用 null 而非 0（0 是占位值，违反 §3.10）；两个闸门位由 core 落库时盖章，publish fail-closed（§23.1-Q11）
}
```

> `truth` / `compliance` / `evidence` 三块不是我加的装饰：它们分别是 MusicBox `works` 表、X-Theater sidecar `.meta.json`、两仓 `evidence{prompt_id,wall_s,seed,out}` 的并集。**跨仓能对齐的第一份契约就是它。**

### 6.1 `media_runs` 与 `media_stats`（§23.3 的"两本账"正式定义；旧称 `media_jobs` / `media_audit` 作废）

`ctx.storageDomain` 暴露的是 **`DomainFacility`**：`defineDomain({name,version,layout,global?,tables})` → `await open(spec)` → `domain.table(k).put/get/entries/keys/size/delete/deleteMany/update`（dsh-storage-domain `types/index.d.ts:20-29,52-90`、`spec.d.ts:31-68`、`domain.d.ts:37-95,101-122`）。两条硬约束直接决定写法：

- **没有 append 原语，且 `update` 要求 key 已存在** → §23.3 承诺的"append-only 事件流"是**我们写的约定，不是宿主能力**。固定写法（与设计文档 §2.6 逐字一致）：`layout:'per-record'`；序号取自**域 `global` 计数器**（不是表里的最大值）；key 用**零填充 seq**（`e000000000042`，字典序＝写入序）；**只 `put` 新 key，绝不 `update`/`delete` 既有 seq**；写序固定为**先推进 `global` 再 `put`**，配 **单写者队列串行化**杜绝同 seq 竞争。
- **崩溃语义因此是"只留空洞、不留重复"**：在 `global.set` 之后、`put` 之前被 kill，最坏结果是该 seq 缺号，绝不会写出一条覆盖别人的记录。boot 自愈 `global.seq = max(现存 keys)`，读侧**容忍空洞**并在导出里报 `gaps`。机检：测试 spy 下 `events` 表**零** `update/delete/deleteMany` 调用；增量消费走 `domain/changed` + 单调游标，禁止每次全扫。

`media_runs` 最小字段（`ctx.jobs` 是**进程内** bash 作业，重启即丢，不能当账本；完整 `RunRecord` 见设计文档 §2.6）：

| 字段 | 必填 | 说明 |
|---|---|---|
| `runId` / `jobId` | ✓ | runId 形如 `mr-<short>`；`jobId` 走 `jobs` 的 `<kind>-<short-uuid>` 规则（kind 兼作前缀） |
| `provider` / `service` / `endpoint` | ✓ | 重启后要能找回那台机器那端口 |
| `dispatch` / `externalId` / `externalIdKind` | 直取型可缺 | `queued\|inline`；`prompt_id\|request_id\|uuid\|none`；**丢了就是孤儿任务继续白占 GPU** |
| `state` / `cancelMode` / `cancelApplied` | ✓ | `queued\|submitted\|running\|cancelling\|cancelled\|succeeded\|failed\|orphan_suspect`；取消不保证生效，必须留观测 |
| `idemKey` / `attempt` / `parentRunId` / `chainRoot` | ✓ | 幂等键 + 重试链 + 父子链；夜间档"禁止重复入队"与 §11 租约判据都读它 |
| `owner`（`sessionId`） | ✓ | **显式 owner**：`owner` 省略＝unowned job，任何 caller 可见可控（§20） |
| `lease{holder,acquiredAt,ttlMs,renewAt}` | ✓ | **按时长档授予**（§11），幽灵 poll 判据 |
| `usage{gpuMs,vramPeakMiB,vramMs,queueWaitMs,source}` | 完成时 | `source` 逐字段标 `measured\|reported`（§23.2 口径，单位统一 ms / MiB）。**`usage` 里有意不含 `wallMs`**（回应设计文档 §7-8）：wall 时序只存在于 `media_stats` 的 `submit`/`settle` 事件与 `AssetManifest.evidence.wallMs`，run 上不留第二份，避免"两处各写一遍"漂移 |
| `recovery{lastPolledAt,pollCursor,wsCursor,restartCount}` | | 重启续 poll 的游标 |
| `failure{code,stage,detailRedacted,retryable,nextAction}` | 失败时 | `detailRedacted` 强制脱敏（§16 密钥纪律，canary 零命中） |

配额账**不在 `media_runs`**：扣减与回退都写 `media_quota`（`sessions` / `hosts` 两张表）——所谓"配额归还"就是那里的一条回退记录，**外部没有任何退款可言**（§11、§23.5）。

`media_stats.events` 的事件形状（`kind` 前段与设计文档 §2.6 一致，后段是本方案为指标/审计追加的，需一并进 seam 的 `StatEvent.kind` 枚举）：

```
{ seq, ts, kind:'submit'|'start'|'firstbyte'|'settle'|'cancel'|'queue_wait'|'vram_grant'|'quota'|'egress'
                 |'card_shown'|'card_act'|'acl_denied'|'consent'|'publish'|'purge',
  runId?, provider?, service?, recipe?, scene?, sessionId?, outcome?, taxonomy?,
  usage?:{gpuMs,vramMs,vramPeakMiB,queueWaitMs}, rule?, actor? }
```

派生统计（按 provider / 配方 / 场景包聚合 `gpuMs`、`vramMs`、排队等待、重跑率、failure taxonomy 分布）写进 `agg`（可覆写 + `derived:true`，**随时可从 `events` 全量重算**）；`events` 是唯一真相——**可覆写 KV 不合格**，它同时承担可复现取证职责（§23.3-5）。**v1 只做 `events`：`agg` 与 CSV/JSON 社区导出属（v1 外，§18.1-C2）**，指标先直接从 `events` 算。默认只落本地，遥测默认关闭且需显式开启；将来开导出时列名词表机检，**不得出现结算类字段名**。

### 6.2 真人素材：`consent` / `visibility` / `TTL` 与真删除（§23.1-Q10）

真人声纹与人像属生物特征信息，最小化要求"授权 + 期限 + 可删"。旧仓的 MusicBox 侧本来就有 `visibility` + uploads 72h TTL，本稿此前丢了，现**升级为契约字段**（落点在 `compliance` 内，与设计文档 §2.7 的合规行同一套字段名，不再另起 `privacy` 块）：

```jsonc
"compliance": {                                   // 片段：与 §6 manifest 的 compliance 块是同一份
  "consent":    { "granted": true, "scope": ["voice-clone"],
                  "evidenceRef": "credential:REF",              // 授权凭证走 credentials ref，不存明文身份
                  "grantedAt": 1764729600000, "revokedAt": null },
  "visibility": "private" | "session" | "team" | "public",      // 默认 private，决定能否被别的会话/别的 peer 取用
  "ttlMs": 259200000, "purgedAt": null                          // 真人 uploads 默认 72h；null＝无期限（非真人素材）
}
```

三条硬纪律：

1. **未登记即视为未授权（fail-closed）**：`consent.granted !== true` → 该资产的 `reuse` / `publish` 一律拒，`media_generate` 直接 `{code:'CONSENT_MISSING'}`，与 §3.10 的"503 不出货"同源；授权动作只能由用户在确认票/卡片上产生，agent 无法自签（§16）。
2. **引擎侧落盘必须登记**：ACE-Step `POST /ref` 把参考音频写进**引擎文件系统可见路径**且不回报删除接口 → provider 必须把落盘路径与到期时间回填进 `media_runs`（`RunRecord` 增 `refPaths[{path, expiresAt, engine}]`，需同步进设计文档 §2.6），TTL 清扫器按这张表去引擎目录删。否则 TTL 只是我们库里的一行数字，**文件还留在别人机器上**。
3. **真删除**（§23.1-Q5）：`media_asset{action:"gc", purge:true}` 走审批，一次调用做四件事——`domain.table('media_assets').delete(assetId)` → 删 `objects/<2hex>/<assetId>` 实体字节 → 删派生物（thumb/poster/波形）→ 往 `media_stats` 追加 `purge` 事件（**删除本身要留痕**）。只删索引不删字节**不算删除**，UI 也不许显示成"已删除"。7 天回收站只适用于非真人素材；`consent.revokedAt` 非空 → 跳过回收站立即 purge。

### 6.3 AssetManifest 生产者 / 必填矩阵 / null 语义（诚实不能停在"provider 自觉"）

原草案只给 `truth` 标了必填，其余字段归属与 null 语义靠猜。现给**每个字段块指定唯一生产者**，core 在落库出口做机器校验：缺必填 → **拒绝落库**并归 `BAD_SPEC`，而不是写占位值。必填列沿用设计文档 §2.7 的记号：**`R`＝必填、`O`＝可空但字段必须存在、`—`＝不适用**。

| 字段块 | 生产者 | 填充时机 | 必填 | null / 缺失语义 | core 侧校验 |
|---|---|---|---|---|---|
| `id` / `bytes` / `mime` | **core**（`node:crypto` 落库时算） | 产物字节落盘时 | R | 无——算不出就不出货 | sha256 与 `id` 对账，不符即丢弃 |
| `width/height/durationMs/fps` | **core 实测**（自研探针 / ffprobe） | 落库时 | R(image/video/music)、O(voice) | 探针不可用 → `null` + `truth.notes[]`（如 `NO_FFMPEG`） | 面板显示"未实测"，不给假数 |
| `reported.{bytes,dims,duration}` | provider 自报 | submit 前 | O | 后端给不出＝`null` | **与实测不一致 → 以 core 为准并写 `truth.mismatch[]`，`publish` fail-closed**，不采信自报 |
| `preview.{poster,thumbs,waveform}` | core（ffmpeg 派生物生成器） | 落库后异步 | O | 无 ffmpeg → `null` + `notes:'NO_FFMPEG'`（**不许造假图**） | 面板显示"无预览"，不给白块 |
| `lineage.{jobId,sessionId,turn,toolCallId}` | core（工具调用上下文） | 提交时 | R | — | 缺则拒收（断链＝资产不可追溯） |
| `lineage.{provider,service,recipe,recipeSha16,comfyCommit,customNodeVersions,graphHash,promptHash}` | core（配方注册表 §3.9 自算 `sha16/graphHash/promptHash`） | compile 时 | R | 后端无此概念 → **显式 `'n/a'` 字符串，禁 `0`/`''`/占位** | 三重锁（`sha16` + `comfyCommit` + 自定义节点版本）任一不符 → `RECIPE_DRIFT`，`nextAction` 里区分"图漂移"与"节点版本漂移"（不另立 code，与设计文档 M1-01 判据一致） |
| `lineage.{model,modelSha,seed,params}` | provider 自报 + **core 对账** | submit 前 | R | 无 seed 语义的后端 → `null`（**不许填 0 冒充**） | `modelSha` 与 `media_models` 对不上 → `MODEL_MISSING` 并拒落 |
| `lineage.parentAssets[]` | core（解析 `spec.refAssets`） | 提交时 | R（可空数组） | 无参考＝`[]`；删上游必须留断链标记 | 引用已回收 assetId → `GHOST_ASSET`（§13 反向索引 + §18 幂等缓存判红） |
| `truth.*` | provider 供事实，**core `truth.js` 归一化双份**（审计那份记真相、上屏那份单独） | 落库时 | R | 数组可空；`stub:true` 时 `kind` 必须 `*-stub` 且默认可见 | provider 只能申报，定稿权在 core |
| `compliance.{aiLabel,watermark,licenseModel,licenseUsage,music[]}` | provider 声明 + **core 盖章** | 落库时；publish 前复校 | R | **必须有 `missing` 枚举值**；任一为 `'unknown'`/`'missing'` → `publish` 拒（Q11） | `PUBLISH_BLOCKED`，卡片按钮同校验 |
| `compliance.{consent,visibility,ttlMs}` | core（用户授权动作）+ provider 回填 `refPaths` | 提交前 / 落盘时 | R | **缺字段＝未授权**（§6.2） | `CONSENT_MISSING`，fail-closed |
| `evidence.{host,externalId,wallMs,warmMs,out,attestRef}` | provider + core 补 `wallMs/out/attestRef` | 完成时 | R(image/video/music/train) | **允许 null，但必须显式写 null**（§3.9-3） | 桩产物带 `evidence` 视为造假 → 回归判红；`attestRef` 指向 §18 的环境取证件 |
| `usage.{gpuMs,vramPeakMiB,vramMs,queueWaitMs}` + `usage.source` | core 计量 + provider 观测（分别标 `measured`/`reported`） | 完成时 | R | 未观测 → **`null` 而非 `0`** | 单位统一 ms / MiB（§23.2）；词表机检禁结算类字段名 |
| `delivery.{publishedTo,publishedAt,aiLabeled,licenseCleared}` | core（publish 路径） | publish 时 | R | **未发布＝`publishedAt: null`，不许 `0`/空串占位**（§3.10） | 原草案 `"publishedAt": 0` 作废 |

> 与 `truth` 的分工：`truth.degradation[]` 只记**我们主动降档**（技术档位），`truth.mismatch[]` 记**provider 自报与 core 实测不符**，`truth.notes[]` 记**探针/依赖不可用**。三者混用会让"我们骗了用户"与"provider 骗了我们"看起来一样。

---

## 7. Provider 契约（新增后端只需要实现这些）

```js
provider = {
  name: 'comfyui',                      // 唯一
  label: 'ComfyUI（本机 8188）',
  capabilities: [                        // 能力矩阵 → 进系统提示词慢变段
    { kind:'image', model:'sd-xl-flux', modes:['t2i','i2i','inpaint'],
      maxRefs:4, maxVariants:4, styles:['lora:xxx'],
      vramProfile:{ peakMiB: 6200, warmMs: 4000, wallMs: 9000 },      // 物理量口径；结算类 costHint 作废（§23.2）
      watch:'poll', cancelModes:['hard'], directOnly:true },          // 编排层据此选路，差异不外泄
    { kind:'video', model:'wan-2.1', maxDurationMs:5000, needs:['ffmpeg'], watch:'ws', cancelModes:['soft','hard'] }
  ],
  async probe(): { ok, version, reason?, queueDepth?, vram? },   // 供 fleet 面板 / model 选择
  async compile(spec, ctx): BackendTask,      // 只翻译，不落地副作用；内部校验 recipeSha16/comfyCommit/customNodeVersions 三重锁
  async submit(task, ctx):                    // queued 型回 externalId；inline 型回 handle（Q8 直取型：无 externalId、无 watch）
     { dispatch:'queued', externalId, estimate?:{ gpuMs?, queueWaitMs? } } | { dispatch:'inline', handle, estimate? },
  async *watch(externalId, ctx): AsyncIterable<Progress>,   // 必须支持 poll 降级（见下）
  async artifacts(handle, ctx): AssetRef[],  // {kind,url|path,hash?} —— core 负责取回落库并实测对账
  async cancel?(externalId, ctx, mode /* 'soft'|'hard' */),   // 同步后端可不实现，由 core 超时兜底；词表统一为 soft|hard（§23.2）
  // 可选面（有则 fleet 面板暴露）
  models?: { list(ctx), install?(ref, ctx), remove?(id, ctx) },
  train?:  { start(dataset, opts, ctx), logs?(id, ctx), checkpoints?(id, ctx), export?(id,'lora'|'merged'|'gguf'|'diffusion-lora',ctx) }  // 2026-12-03 真机：导出走 REST `POST /api/export/export/*`，`cli.py` 降为兜底（§12.2；原注释"export 目前只有 CLI 路"已被推翻）
}
```

`ctx`（`ProviderCtx`，设计文档 §2.2）给 provider 的能力是**受控的**：`runId`、`sessionId`、`signal`、`tempDir`（唯一可写目录）、`log`（出口已脱敏）、`clock`、`http`（worker 通道）、`secrets.resolve(ref)`。**注意（已修订，见 §23.1-Q7）**：宿主侧不存在通用出网 fetch——实测 `ctx.web.fetch` 的 `WebFetchRequest` 只有 `{url}` 且只返回 html/text，POST / 鉴权头 / 二进制 / SSE 均做不到。因此：

- 全插件只有**一个出网点**：core `lib/egress.js`（**egress 唯一出口**），**HTTP 与 subprocess 两处都收**（§23.1-Q3 的 `observationOnly` 判定也收在这两处）。规则表 `allowlist` / `deny` 先匹配先决，永久拒绝 `POST /free`、`/queue{delete}`、`/manager/reboot` 与任何 kill 语义信号；每次出口调用（**含被拒的**）写一条 `media_stats` 的 `egress` 事件，形成审计闭环。provider 不许自持 fetch、不许自持 subprocess 直连后端、不许 `fs.write` 到 `tempDir` 之外。
- **鉴权头唯一注入点在 worker 内**：core 只把 `authRef` 交给 worker，worker 用一次性 ticket（TTL 60 s、单次消费）反查取值并就地拼头。明文不进 core 日志、不进 stderr 与 stderr spill、不进 `media_stats`；**验收判据是"诊断面（core 日志 + worker spill + 脱敏 journal + 审计 + 账本）grep canary 命中 0 次，加上线速取证面里 `req` 帧 0 命中"**（Lane C 实测口径：凭据值经 tempDir 内 `0600` 一次性 `fileRef`/fd 传给 worker、读完即 `unlink`，`auth_grant` 帧**不回明文**——明文回包会让 grant 帧自己带 canary，判据"所有帧 0 命中"就成了假绿；设计文档 §3.2 判据 2、§2.4、M0-08）。
- worker 走 `ctx.subprocess.spawn` + 单条 stdio 上的 NDJSON 帧（`hello/req/ev/resp/err/hb/cancel/auth_acquire/auth_grant`，见设计文档 §2.4），不监听端口、不读 env 里的密钥；**判死分两个口径**：进程退出走 exit 事件**即时** `WORKER_LOST`（实测 ~45 ms 拉起），纯心跳停滞才是连丢 3 拍判定（实测 3.3 拍），两条都由 core 重启并从 `media_runs` 重放未终态 run（`idemKey` 命中即**不重复提交**；`idemKey` 是 `req` 帧上的显式字段，不靠各家会漂的自定义头）。
- 不得向宿主提新 surface 作为 M0 依赖；产物一律交给 core 落库（便于审计、对账与配额计量）。

### 7.1 契约必须覆盖的现实形态（由事实清单推出，不是拍脑袋）

调研了 ComfyUI / ComfyUI-Manager / Unsloth Studio / Ollama / OpenAI / TGI / A1111 / Replicate / fal 九个接口面（[事实清单](../.research/fact-sheet-comfyui-unsloth.md)），以下硬结论直接进契约：

1. **异步范式有三种，`watch()` 必须能退化成轮询**
   - queue + 事件流：ComfyUI（`/ws` + `/api/jobs`）、fal（status_url + SSE）、Replicate、Unsloth Studio 的 `/v1/videos`；
   - 同步 + 轮询进度：A1111（`/sdapi/v1/progress`）、OpenAI images/audio（同步返 base64/url）、TGI；
   - 流式：Ollama NDJSON、TGI `generate_stream`、Studio `/api/train/stream`（SSE）。
   → provider 内部各自实现，**对外统一成 `watch()` 异步迭代器 + 最后兜底 poll**，编排层永远看不到差异。
   → **ComfyUI 那一档的"主观测面"由 2026-12-03 首张真图实测定为 `/api/jobs`，`/queue` 降为 debug 对照**（字段级差异见 `docs/attest/gen-geekpro-2026-12-03.json` 的 `apiContract`）。`/api/jobs`（`GET /api/jobs?offset=&limit=`）是**一列贯穿排队／运行／历史**的扁平列表：`status ∈ in_progress|completed|failed`、**ms 级 `execution_start_time / execution_end_time`**（⇒ 算 `gpuMs` **不需要 websocket**，服务端时间戳直接相减，实测与客户端 `wallMs` 只差 273 ms）、产物指针 `preview_output{filename,subfolder,type,metadata{kind,width,height},nodeId,mediaType}`、机器可读的 `execution_error{node_id,node_type,exception_type,exception_message,traceback}`、`pagination{offset,limit,total,has_more}`。而 `/queue` 只有 `queue_running/queue_pending` 的**5 元位置组**（`[number, prompt_id, 全量 workflow, {client_id,create_time}, [output_node_ids]]`）：**无 status 字符串（状态只能由"它躺在哪个数组里"猜）、无任何执行时间戳（⇒ 算不出 `gpuMs`）、无产物指针、无分页、无历史**，还逐项回显 ≈1.4 KB 的全量 workflow。→ **`/history/<prompt_id>` 保留两个专职**：逐节点产物与**节点级缓存事件流**（`execution_cached` 的硬判据见 §3.10）。回落纪律不变（§19-6）：老版本无 `/api/jobs` 才走 `/queue` + `/interrupt`，但**回落不等于等价** —— 那一档 `gpuMs` 只能 worker 自测并在 `usage.source` 标 `reported`、产物指针只能从 `/history` 取，面板要如实显示"观测降级"，**不许把两套数混成一套**。

2. **鉴权要做成可组合 descriptor，不能是枚举**（实测谱系跨度很大）
   ```js
   auth: { type:'none' }                                        // ComfyUI 默认、Ollama 本机、TGI
       | { type:'basic', credential }                           // A1111 --api-auth
       | { type:'bearer', credential }                          // OpenAI / Replicate / Studio JWT
       | { type:'header', name:'Authorization', scheme:'Key', credential }  // fal.ai
       | { type:'oauth', flow }                                 // 复用 ctx.authorization.registerFlow
   ```
   密钥一律 `credentials` ref（含 `${credential:REF}` 模板写法，对齐 mcp-manager）。

   > **本条原有、现已删除的 descriptor（2026-12-03 真机 + 源码实测推翻，证据 `docs/attest/manager-geekpro-2026-12-03.json`，结论见 §23.9-一-4）**：`{ type:'header', name:'Security-Level', credential }`，原标注是"尽力而为——openapi 有声明、服务端是否读取未验证"。实测判定 **服务端根本不读这个头**：全仓 `findstr /S /I "Security-Level" *.py` **0 命中**；`glob/manager_server.py:127 is_allowed_security_level()` 只读 `core.get_config()['security_level']`；`:36-42` 原文写「security_level is read once at ComfyUI startup…edit config.ini…restart」。对声明 security 的 POST 分别**不带 / 带 `strong` / 带 `weak`** 发同一 body，状态码完全一致（证据 `security_level_header_probe.results`）。openapi 里的 `securitySchemes.securityLevel` 是 **spec 装饰，没有对应中间件**，所以"多发一份无害"也不成立——留着只会让插件误以为能自己收紧危险度。危险度改由**服务端 `config.ini` 单点决定**，插件只能**读取并如实显示当前档位**，不得承诺用请求头收紧（§13-3、§12.1 安全行）。白名单与格式校验仍留在插件侧本地做（这条不变）。

3. **取消分三档，必须显式暴露 `cancel(mode)`**
   - 幂等取消：ComfyUI `POST /api/jobs/{id}/cancel`（未知/已完成返回 `{cancelled:false}` 200）、fal `PUT .../cancel`；
   - 尽力信号：`POST /interrupt`（**只对正在跑的项有效，排队项要 `POST /queue {delete:[...]}`**）、fal 对 IN_PROGRESS 是信号（202，仍可能完成）、Replicate `DELETE`；
   - kill 进程：Unsloth 训练。**2026-12-03 真机 OpenAPI 已坐实（原 [D] 推断作废，§23.9-二-2、二-3）**：`POST /api/train/stop` 的 body 是 `{expected_job_id: 必填, save: bool **默认 true**}` ⇒ **"停 = 先落盘存 checkpoint"是服务端的默认行为**，要"取消不留痕"必须显式传 `save:false`，而 `save:true` 那一支**要等 save 跑完才回收显存**（`save` 不是即时中断）。所以"Stop & Save vs Cancel"两种语义**确实存在，且落在 `stop` 的 `save` 参数上，不是只有 UI 对话框有**。
   → `media_job{action:"kill", mode:"soft"|"hard"}`（§23.2 统一词表：`soft`＝保留已完成部分／尽量落 checkpoint，`hard`＝丢弃；原 `save|hard` 作废），provider 在 `capabilities.cancelModes` 里声明支持哪档；文档与返回里写清"取消不保证已完成的任务回退，也不保证 `soft` 真能落盘"。

4. **产物获取形态三种**：URL / base64 内联（OpenAI）、服务端文件 + `/view?filename&subfolder&type`（ComfyUI）、文件系统约定（Unsloth `checkpoint-*`、GGUF）→ 统一 `artifacts()` 返回 `AssetRef{kind,url|path,hash?}`，由 core 用 `attachments.saveFileStream` / 自有媒体路由落库并算 sha256。

5. **模型清单有五种异构形状**（ComfyUI `/models`+`/models/{folder}`、Studio `/v1/models`（带 `loaded` 位）、Ollama `/api/tags`、TGI `/v1/models`、Manager `/externalmodel/getlist`——**2026-12-03 真机：Manager 这一族的 `getlist`/`getmappings` 必须带 `?mode=cache`，裸调 500；探不到就降级 `/customnode/installed`，见 §13-2**）→ 统一 `listModels() → {id,type,path|url,loaded,sources[]}`，见 §13。

6. **`type:'custom'` 服务的 `probe` / `listModels` 降级**（fleet 允许 `custom`，但它**没有任何 API 契约**，不能假装探得到）：
   - `probe()` 三级递降：① 用户在 fleet 条目里手填的 `readyProbe:{path,expect}`（最准，走 mcp-manager 的"试一个候选配置但不碰 live 实例"语义）→ `{ok:true, version:'custom'}`；② 通用兜底：TCP 可连 + `GET /` 或 `/health` 返 2xx → `{ok:true, version:'unknown', reason:'CUSTOM_GENERIC_PROBE'}`；③ 都不行 → `{ok:false, reason:'CUSTOM_NO_PROBE'}`。
   - **能力位一律从 `capabilities` 里摘掉，不许猜**：没有显式声明的 custom 服务不进系统提示词能力矩阵，也就不会被 agent 选中去"赌一把"。
   - `listModels()` 对 custom 必须回 `{supported:false, reason:'CUSTOM_NO_MODEL_API', models:[]}` —— **不能只回空数组**：空数组会被面板渲染成"这台机没有模型"，那是假事实（§3.10）。
   - custom 服务只允许走 `artifacts()` 的 `path` 分支（约定目录 + 文件监听登记），**不进 `publish` 与配额计量的自动路径**，破坏性动作全部 `EGRESS_DENIED`，除非用户在 fleet 里逐条显式放行。

7. **限流与回调通道**（各家形状不同，但对编排层只能是两套动作）：
   - **429 / `Retry-After`**：worker 侧把它归成 `err{code:'RATE_LIMIT', retryAfterMs}`（设计文档 §2.4 的 `err.code` 已含 `RATE_LIMIT`）。core 按 **provider 维度单飞退避**——同 provider 全体排队，绝不让 N 个 job 各自重试把对端打得更狠；`Retry-After` 缺失时指数退避 + 抖动，上限 3 次后进 `RATE_LIMIT` 终态。工具返回必须带"退避到何时 / 换哪个 provider"两条下一步，并写一条 `media_stats` 的 `settle`（`taxonomy:'RATE_LIMIT'`）事件。
   - **webhook 回调**（fal `?fal_webhook=`、Replicate `webhook`）：**默认不启用，一律回落轮询**；整条 webhook 通道 **（v1 外，§18.1-C1）**。只有当插件自己有一条可被外部访问的 `webServer` 路由时才允许打开，且该路由必须 ① 带一次性 token（提交时生成、存进 `media_runs`、单次消费）② 只写 `media_runs` 的状态字段，**不触发任何破坏性动作** ③ 校验来源与签名，不合规回 403 并记 `acl_denied`。理由很直白：自托管部署默认没有公网入站，把 webhook 当默认路径会**静默丢掉完成事件**，而 `watch()` 本来就要求支持 poll 降级（本节第 1 条），回落是零成本的。

---

## 8. 工具面设计（遵守 `references/tool-design.md`）

> **路径对账（2026-12-03）**：这个 `references/tool-design.md` **不在本仓库**，它是 DSH 自带 skill `dsh-doc` 的参考文件，实路径 `~/.npm-global/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-agent-preset/skills/dsh-doc/references/tool-design.md`（本机已核实存在）。照抄相对路径会指到一个不存在的文件。

一个操作一个入口，UI 与 agent 打同一个 Host 方法（`user-actions.md` 的"一操作两调用者"）：

| 工具 | action | 说明 |
|---|---|---|
| `media_generate` | kind=image/music/video/voice（感知与数据集类见下；`train` 走 `media_service` 训练面） | 提交生成。返回 `{jobId, runId, assetIds?, 预览引用, 失败原因}`；`wait:true` 时短等，长跑交给 job |
| `media_job` | list / read / wait / kill | 复用 `ctx.jobs` 语义：同一 offset 让模型与观察者读同一段输出 |
| `media_asset` | search / describe / reuse / publish / gc | 资产检索（含血缘）、复用为参考图、发布到 workspace、清缓存 |
| `media_service` | list / status / start / stop / restart / probe / logs / models | ComfyUI / unsloth fleet 与模型表管理（与 Client 面板同一 Host 方法） |

**`kind` 分类（§3.2 的枚举是单一事实源；本节解释"为什么分开"）**

| 类别 | kind | 为什么不与生成同一条路 |
|---|---|---|
| 生成 | `image` `music` `video` `voice` | 产物是媒体字节 → 进资产库、进评审卡、受会话配额与显存准入管 |
| 训练 | `train` | 有状态长进程、产物是 checkpoint / GGUF，走 `media_service` + `provider.train`，**不进 `media_generate`**（§12.2） |
| **端侧感知**（`vision-eval` **v1 外**，§18.1-C4） | `asr` `vision-eval` | **产物是文本与分数，不是媒体**：`asr` 回带时间戳的转写，`vision-eval` 回初筛分与命中标签。它们**不进评审卡、不占生成档的显存准入、不该算"交付了一件内容"**，只记 `wallMs` / `gpuMs`。硬塞进 `image`/`voice` 会同时污染三处：能力矩阵（模型以为手机能"生图"）、§17.2 的指标分母（把转写当首次交付）、配额表（感知活本该免配额）。它们在手机上跑是因为**便宜**，与"生成类 provider 不放端侧"（§15）不矛盾 |
| **数据集**（**v1 外**，§18.1-C4） | `dataset` | 它**不是一次推理**：产物是一个有版本、可被多次引用、每条样本各自带授权的**集合**（LoRA 训练集、参考图集），落盘形态是"目录 + 清单 + 样本级 consent"。生命周期是 采集→清洗→标注→冻结→引用计数→GC，与 provider 的"提交→轮询→取产物"完全不同形；它复用 §6.2 的 consent/TTL 与 §13 的 `usedBy` 引用计数。伪装成 `image` 会让"删一张参考图"去改一个数据集的引用计数，把血缘删断 |

注册节奏（与设计文档 §2.1 一致）：**M0/v1 只注册 `image|music|video|voice|train` 五种**；`asr` 由 `provider-device` 带来，而 **`vision-eval` 与 `dataset` 属（v1 外，§18.1-C4）** —— 前者要先做一次"端侧初筛分 vs 云端自评分一致率"的离线对比才敢进自评回路，后者牵出样本级 consent + 引用计数 + 冻结语义，跟训练面一起做才有真消费者。注册表按 provider 声明协商，未安装的 provider 不出现这些 kind（能力清单机检会抓"悄悄掉了"与"本来就没有"），所以裁剪**不需要删表**，只是不注册。

设计准则（写进实现 checklist）：

- 描述**行为与返回**，不写实现细节、不写内部标记；
- 参数规则写在参数上（`variants` 的取值范围、`seed` 何时该设、`providerParams` 何时填）；
- 关键约束前置：花钱、出网、删模型、起服务 → 在动作前可见（并走 `ctx.approval`）；
- 有界返回：一次生成只回摘要 + assetId，细节用 `media_asset{action:"describe"}` 取，日志用 `media_job{action:"read"}` 续读；
- **删除模型从学得会的约束**（读不到就报错、没连上就失败），不写进描述浪费 token；
- 渐进披露：能力矩阵只放慢变事实进系统提示词，细节交给 skill（`multimodal-studio`）。

---

## 9. Skill 面（渐进披露的剧本）

`dsh-skill-media-studio` 提供可被 agent 主动加载的技能（对标 `dsh-skill-office`）：

- `storyboard`：分镜表模板 → 逐镜 `media_generate{kind:video}` → 拼接 → 字幕/BGM/调色 checklist；
- `music`：歌词→结构（前奏/副歌）→ 风格与 BPM → 生成 → 响度/时长核对 → 母带 checklist；
- `style-packs`：风格包（prompt 片段 + LoRA 引用 + 反例词），资源基址用包内文件；
- `eval`：自评量表（构图/主体一致性/口型/节拍对齐），产出可复现的 reroll 参数。

**为什么用 skill 而不是把 prompt 塞进 persona**：persona 每轮都在，skill 用时才付 token。

---

## 10. UI 面（严格走 slot，不 iframe、不 require 宿主包）

| 位置 | 做法 |
|---|---|
| 工具行内联 | `@deepseek-ai/dsh-client-ui-tool` 的 keyed per-tool presentation slot：图像/音频条/视频首帧 + 进度 |
| 答案下方评审卡 | `ctx.actionCards.register({ action:'media.review', … })`，verbs：`accept / reroll / variation / publish / retry-with-model`；渲染复用 `dsh-client-ui-action-cards` 的共享卡片框架 |
| 右栏面板 | `@deepseek-ai/dsh-client-ui-session-panel` 的 section 注册：Assets / Queue / Services / Models 四页签 |
| Settings | `@deepseek-ai/dsh-client-ui-settings` 的 settings slot 契约，Plugins 页 namespace（provider 凭据、fleet、**配额**） |
| Composer | `conversation.composer.dock` 放"**配额余量** / 默认 provider / 风格包"轻控件；`@asset` 引用走 `client-ui-input-trigger` 注册源 |
| 媒体 URL | `@deepseek-ai/dsh-client-resources` 的 `useResource`（URL→live value），Host 侧 `webServer.register` 出媒体路由（**Range/206、`Content-Range`、缓存头全部由插件自己发**，鉴权与 owner 自校验见 §10.1） |
| 主题与文案 | 只用 `--dsw-alias-*` token；文案走 Client locale；自绘控件从宿主组件复制样式并把类名加前缀 |

禁止清单（会被 review 打回）：serve HTML 塞 iframe、`require('@deepseek-ai/dsh-client-ui-primitives')`、往 `document.body` 追加节点、读别的插件 DOM 估算位置、把易变状态刷进系统提示词。

**端侧（Client 半）边界条款**：**Client 不持有任何 `storageDomain` 写路径**，也不直接碰 `ctx.jobs` / `egress` / 账本。Client 只做两件事——渲染 `wire.view` 切片、把用户动作与自身观测**上报给 Host 方法**（点击、跳过、以及曝光埋点这类"只有浏览器知道"的信号）。所以 §17.2 的 `card_shown` / `card_act` 是"**Client 上报 → core 经 Host 方法落 `media_stats`**"，不是 Client 落库；这也保证同一份事件在 agent 侧与 UI 侧走同一条写路径（不会出现"面板看了两遍、账本只记一遍"或反过来的两套数据）。

### 10.1 `webServer` 能力边界（**更正**：不是"peer 只有 owner 一档"）

已核到类型定义（dsh-host-webserver `lib/types/index.d.ts:4-5,48,79-101,105-129`），三条结论，其中一条把本方案与评审报告的旧表述一起推翻：

| 事项 | 事实 | 我们的写法 |
|---|---|---|
| **鉴权档位** | **不止 `owner` 一档**：`WebAuthPolicy = 'anonymous' \| 'required' \| 'deny'`，可按请求 selector 决定，另有 `webserver/authorize` bail 钩子；身份是 **PeerScope**，`deny` 路径返 401/403/503 | 原"PrincipalMap 只有 `owner` 一档"作废（§23.4、§19-8 同步更正）。媒体路由用 `required` + selector，跨 peer 可见性走 authorize 钩子 |
| **owner 限定** | 档位齐 **≠** 免校验：**"仅 owner 会话可见"必须在 handler 内自校验**（拿 PeerScope 身份比对资产 `visibility` 与 `media_runs.owner`），不能指望 auth 档位替我们做 | 资产路由每条请求过一遍 owner/sessionId 校验；失败回 403 并写一条 `media_stats` 的 `acl_denied`（越权探测要留痕） |
| **Range/206** | **非内建，但可实现**：`WebResourceRoute.resource` 返回 Fetch `Response`，宿主 `writeHead(response.status, headers)` **原样透传** → 可自返 `206` + `Content-Range`；`WebRoute.handler` 拿裸 `ServerResponse` 更自由。**`handler` 的 `ServerResponse` 具体形态本轮 inspect 显示为 `{type:'server-response', rpcId, result}`，与"writeHead 原样透传"表述不一致 →（未验证），M1 前置实测**（设计文档 §2.8） | 视频/音频拖动条靠它。必须自己处理 `If-Range`/`If-None-Match`、`416`、`Content-Length` 与实际读到的字节数不符；ETag 用 assetId；`Cache-Control` 按内容寻址给长命中。**实测不过就退化为"只支持整取 + UI 侧预加载"，并在面板说明不能拖动，不许假装支持 206** |

---

## 11. Harness 驱动的编排（三条正路，各管一段）

| 路 | 用什么 | 适合 | 注意 |
|---|---|---|---|
| A 工具直调 | `media_generate` | 90% 单产物请求 | 别为了"看起来智能"上工作流 |
| B 脚本编排 | `ctx.workflowEngine.start()`（官方 `workflow` 工具的运行时）**（v1 外，§18.1-C1）** | 分镜批量、多变体并行、跨 provider 比价 | 脚本里的 agent 才是编排者；媒体长跑放 `ctx.jobs`，别把 agent 挂住。v1 只走路 A/C，路 B 保留设计不进关键路径 |
| C 场景剧本 | skill + preset persona + actionCard | MV / 专辑 / 剧场这种多幕流程 | 剧本要能中断续做、能复现（manifest 驱动） |
| D 长跑后台 | `ctx.jobs` | 大视频、训练、批量超分 | 复用 `job_output / job_kill`，UI 复用 `dsh-client-ui-jobs` |

**并行与配额护栏**（core 内部实现，模型不用管）：

- **作业语义抄 MusicBox `core/engine.js`**（它是三仓里唯一被 404 条验收量过的队列）：`idempotencyKey` 幂等（活跃窗口内复用原 job，不重开）、**租约 + 心跳**（执行器掉线可被回收，防"幽灵 poll"）、失败回队 + **配额归还**、父子链（一支 MV 的 N 个镜头挂一个父作业）、可选夜间档优先（用 `continue` 不用 `break`，防队头饿死）；
- **"配额归还"是诚实表述，不是退款**：本项目无结算主体（§23.5），外部没有任何退款接口。所谓归还只是把 `media_quota`（`sessions` / `hosts`）里的自家计数**回退一条记录**；已经烧掉的 `gpuMs` 不会从任何地方回来，云端第三方收费另计（只在确认票上提示"可能产生第三方费用"，不进账本）。**失败回队重跑会再消耗一次配额**——这是设计意图（防"永远失败也永远免费"），UI 文案必须这么写，**不许出现"已退款/已回退费用"**；
- **租约按时长档授予**：**v1 只留两档**（§18.1-C2）——`short`（预计 ≤10 min → 10 min 租约）/ `long`（其余 → 30 min），`train` 档（60 min）随 M4 训练面一起上；档位取自 `recipe.vramProfile.wallMs` 与 `spec.composition.durationMs`。**跨窗口领单不得沿用 10 min 租约跑长活**：心跳还活着、租约先过期 → 回收器把在跑的作业判死，另一个执行器再领一次＝**双份 GPU 时长**，正是夜间档最容易踩的坑；
- **夜间档（v1 外，§18.1-C2）**：窗口外**不出队，但必须保留同一 `idem_key` 的原 `media_runs` 记录**（状态停在 `queued`，`lease` 空），agent 重试命中 `idem_key` 只返回原 run，**绝不重复入队**；窗口开启时按 `createdAt` 原序出队。这条直接对应"杜绝重复扣 GPU 时长"的承诺——判据保留，实现推到 M2 之后有真实并发压力时再做；
- 每 provider `maxConcurrent`（**ComfyUI 单实例内部串行，实例数＝并行度**，见 §19-5）、每会话 `quota{ maxGpuMs, maxVramPeakMiB, concurrency, dailyReruns }`（**每会话语义，落 `media_quota` 域，不放插件级 Config**）、全局显存闸走 §12.4；
- 超配额 → `tools/pre-execute` 返回 `ask` 走审批（`ctx.approval`），而不是硬失败；**累计用量 > 会话配额 × 1.2 → 自动 paused 该会话的媒体调度 + 新提交直接 `{code:'QUOTA'}`**（X-Theater 护栏语义，比"跑爆再道歉"好）。**触顶的 in-flight 语义（本轮定死）**：挂起**只作用于出队与新提交**，**已 in-flight 的 job 跑完当前这一个再停，不做 hard cancel** —— hard cancel 丢掉的是用户已经等到一半的产物，换来的只是"少跑一个 job"的时间，代价与收益不对称。因此**真实峰值 ＝ 1.2× 配额 ＋ 一个最大 job 的用量**，这条必须写进确认票的"预计用量"，别让用户以为触顶等于立即停表。判定与挂起都收在 core 的唯一出口（HTTP + subprocess 两处，§23.1-Q3/§7 egress 同源）；
- **保真重跑铁律**：重试只允许降技术档位（精度、采样器、后端），**不许降用户已选定的交付维度**（候选数、时长、分辨率档）——这条是 MusicBox 把 `ladder` 全部退化成恒等函数换来的；**换后端＝换模型＝换交付风格**，只能作为"三选一确认票"里的一条供用户选（§23.1-Q9），不许静默换、也不许把"改走云端"当主按钮而不报价；
- 幂等：同 spec + 同 seed + 同 recipe + 同模型 → 命中已有 asset 直接复用；**命中已回收的 assetId 一律判红**（幽灵资产，§13 + 设计文档 M1-09）；
- 失败分类：`NODE_MISSING / MODEL_MISSING / RECIPE_DRIFT / OOM / VRAM_DENIED / TIMEOUT / AUTH / RATE_LIMIT / MANAGER_DENIED / PROXY_TLS / BAD_SPEC / DEPENDENCY_MISSING / EGRESS_DENIED / NO_CONTROLLER / CONSENT_MISSING / GHOST_ASSET / PUBLISH_BLOCKED`，每类带**可执行下一步**（装哪个节点/模型、换哪个 provider、降到哪档、重新鉴权、退避多久），写进工具返回让 agent 会自愈。前 14 项与设计文档 M0-06 的 `FailureCode` 枚举对齐，后 3 项（`CONSENT_MISSING` / `GHOST_ASSET` / `PUBLISH_BLOCKED`）是本方案追加，需一并进 seam 枚举。本轮新增的三类：
  - `RATE_LIMIT`：429 / `Retry-After` → provider 维度单飞退避（§7.1 第 7 条），下一步给"退避到何时 / 换哪个 provider"；
  - `MANAGER_DENIED`：Manager 写操作被拒或超时。**不许把 403 当诊断信息来源**——`install_model` 只定义 400/403 且**无响应体**，真因只在 ComfyUI 终端日志（§13），所以判据只能来自**插件侧本地白名单与格式校验** + `/manager/queue/status` 轮询。给用户的下一步是"去 Manager 面板/终端看真实原因，本次未改动环境"；
  - `PROXY_TLS`：出网经代理 / TLS 握手失败（自托管常态：企业代理 MITM、自签证书、IPv6 直连不通）。**必须与 `AUTH` 分开**——重发 key 对它毫无用处，下一步是"检查 fleet 的代理与 CA 配置"，并带上"哪个 worker、哪次握手"，否则这类问题全靠猜。

---

## 12. 服务工作流端管理（ComfyUI / Unsloth fleet）

> 逐条接口事实与 URL 见 [fact-sheet-comfyui-unsloth.md](../.research/fact-sheet-comfyui-unsloth.md)（[S]/[D]/[M] 证据等级）；这里只定接口与策略。

统一 fleet 记录（`media_services` 域，字段与 `dsh-mcp-manager` 的 `servers` 心智一致）：

```js
service = {
  name, type: 'comfyui' | 'unsloth-studio' | 'ollama' | 'custom',
  mode: 'managed' | 'external',      // managed=插件起停进程；external=只连已有端点
  endpoint: 'http://127.0.0.1:8188',
  launch?: { command, args, cwd, env,
             readyProbe: { path:'/system_stats', expect:'json.comfyui_version', timeoutMs:90000 } },
  auth?: AuthDescriptor,             // §7.1
  modelRoots?: ['/opt/comfy/models'],// 与模型注册表对齐
  observationOnly?: boolean,         // 共宿主档位：true → 只发任务 + 只读观测，破坏性调用由 egress 硬性拒绝（§23.1-Q3）
  enabled, autoStart, idleTimeoutMs, // **只释放 provider 自己起的常驻进程**；不对 ComfyUI/Studio 发 `/free`（egress 永久拒，见 §1.3 偏差回写）
  maxConcurrent                    // 注意：ComfyUI 单实例内部是单线程串行，见下
}
```

管理面（与 Client 面板同一个 Host 方法，`media_service` 工具暴露）：`list / status / start / stop / restart / probe / logs / models`。
`logs` 走 `ctx.jobs` 的输出环（ring）续读，**禁止整读日志**；`probe` 允许"试一个候选配置但不碰 live 实例"（对齐 mcp-manager 的 probe 语义）。

### 12.1 ComfyUI provider 落地清单（逐条对应事实清单）

| 事项 | 做法 | 为什么（实测事实） |
|---|---|---|
| 提交 | `POST /prompt`，body `{prompt, client_id, extra_data}`；**只提交 API-format 图** | UI workflow JSON 与 API-format 是两种不兼容方言，提交 UI 件直接 400 |
| 构图 | 模板 + `/object_info` schema 校验后生成；`inputs` 里 `["nodeId", outIdx]` 表示连线 | `/object_info` 是唯一事实源，节点改版能提前发现 |
| seed 复现 | 遍历图里的采样节点写 `inputs.seed`（**没有全局 seed**） | 事实清单 A2/A5-7 |
| 进度 | 先以 `clientId=<uuid>` 连 `/ws`，再把同 id 放进 `extra_data.client_id`；完成判定用 `executing{node:null}` / `execution_success` | 顺序反了就收不到该 prompt 的事件；`executed` 只在节点带 ui 时发，不能当完成信号 |
| 二进制帧 | WS 会混发二进制预览帧，客户端按帧类型分流（可选落盘成"生成中预览"，直接进卡片） | 事实清单 A5-4；这是免费的实时预览能力 |
| 取消 | 优先新版 `POST /api/jobs/{id}/cancel`（幂等）；老版本回落 `POST /interrupt {prompt_id}`（仅运行项）+ `POST /queue {delete:[...]}`（仅排队项）——**`/queue{delete}` 属破坏性变体，须经 egress 审批例外，默认 `EGRESS_DENIED`** | `/interrupt` 不针对排队项；`/api/jobs` 取消幂等，适合重试逻辑（§23.1-Q3、设计文档 M1-03） |
| 取产物 | `GET /history/{prompt_id}` 拿 outputs → `GET /view?filename&subfolder&type=output`（带 `blake3:` 哈希可直接当资产 id 线索） | subfolder 有逃逸校验，别自己拼路径 |
| 失败诊断 | 400 + `node_errors` → 分类 `NODE_MISSING`，并调 Manager `get_node_types_in_workflows` / `import_fail_info` 给"缺哪个节点、怎么装" | 缺自定义节点是 headless 集成第一大坑 |
| 并发 | **单实例内部单线程串行**（一个 `prompt_worker`），要并行只能多实例（`--port` + `--base-directory`，共享模型用 `extra_model_paths.yaml`） | 别在 provider 层假装并发，会把队列堆到 ComfyUI 里 |
| 显存 | **插件永不主动 `POST /free`**（§23.1-Q3）；`idleTimeoutMs` 只回收 provider 自己起的常驻进程。实例侧 `--reserve-vram`、`--lowvram` 由 fleet 配置在**我们自己拉起**的命令行上；需要卸载别人常驻的模型 → 走 `ctx.approval` 人工审批，不静默抢 | 与本机其他 provider 抢卡要靠全局显存闸（§12.4）；`/free` 对共宿主是破坏性动作（MusicBox ADR-MV-4） |
| 历史 | history 上限 10000 条，**不能当账本**；外部任务账本在 `media_runs`、资产账本在 `media_assets`（§6.1） | 事实清单 A4/A5-11 |
| 安全 | 默认**零鉴权**、只监听回环；一旦 `--listen 0.0.0.0` 等于裸奔 → fleet 拒绝该配置，要求反代 + `security_level=strong` + `network_mode`。**2026-12-03 真机复核：`:8188` 仍是 `E:\ComfyUI\main.py --listen 0.0.0.0 --port 8188`（`manager-before.json` / `manager-geekpro-2026-12-03.json` 的 `launch_cmd`），零鉴权、跨机可达 ⇒ 本条 fleet 拒绝条件继续成立，不得写成已解决。** **另经真机 + 源码判定：`security_level` 只是 Manager `config.ini`（`E:\ComfyUI\user\__manager\config.ini`）的配置项，合法取值 `strong\|normal\|normal-\|weak`（`glob/manager_core.py:2099`，默认 `normal` @:2178），且**只在 ComfyUI 启动时读一次**——要改档必须**停机改文件再重启**（`glob/manager_server.py:36-42` 原文告警）。`Security-Level` 请求头**服务端不读**，客户端无法用它收紧危险度（原"尽力而为照发该头"的写法作废，§7.1 第 2 条、§23.9-一-4）。当前该机的实测档位是 `security_level=normal` + `network_mode=public` + `db_mode=cache` + `allow_git_url_install=False` + `allow_pip_install=False` | 默认无鉴权 + CORS 关闭；浏览器跨站有 fetch-metadata 防护，但纯 API 客户端无防护——**我们的 egress 是唯一能守住的那道线**；插件对 fleet 只**读取并如实显示**当前档位（`/manager/notice`、`config.ini` 抄件），不承诺任何请求头侧的收紧 |
| Partner 节点 | 走 `extra_data.api_key_comfy_org`（凭据 ref），headless 才生效 | 事实清单 A5-12 |

### 12.2 Unsloth 侧落地清单

- **不要**对接社区 `osnabr/unsloth-webui`：2026-12-03 实测 GitHub 与 PyPI **均 404**（已消失）。
- 主干用**官方 Unsloth Studio REST**。**2026-12-03 真机取证（B3 解除）把"官方 15 端点"这个数量级推翻**：实跑的 `127.0.0.1:8889` 暴露 **OpenAPI 3.1.0 / `GET /openapi.json` 1,213,872 B / 605 条 path / title `Unsloth UI Backend` / version `2026.11.4`**（`/api/openapi.json` → 404）。证据 `docs/attest/unsloth-openapi-2026-12-03.json`。**鉴权（[S]）**：train/export 全部 `HTTPBearer`（683 个 op 显式标注），无 token → `401 {"detail":"Not authenticated"}`；**只有 `/api/health` 与 `/openapi.json` 免鉴权**。token 两条来源：`POST /api/auth/login {username,password}` → `access_token/refresh_token/token_type=bearer/must_change_password`（`account_id` 可选，客户端按它分区存状态，**用户名可复用**），或长期 key `POST /api/auth/api-keys {name, expires_in_days?}` → **`key` 只回显一次**（`CreateApiKeyResponse.key` 描述原文 "shown once / never shown again"），`GET /api/auth/api-keys` 列出但不含明文，`DELETE /api/auth/api-keys/{key_id}` 吊销 ⇒ **长期 API key 是插件该持有的形态**，比 session token 稳；`POST /api/auth/refresh {refresh_token}` 续期。`GET /api/auth/status` 实测 `{initialized:true, default_username:"unsloth", login_mode:"single", full_access:true, requires_password_change:false}`。**取证纪律：未试任何口令、未读用户凭据文件 `E:\Unsloth\api-key.json`**（该文件存在，属用户凭据）——插件侧要拿 token 必须由用户授权后 mint 或代填，凭据只进 `ctx.credentials`（§16 canary 纪律）。健康判据：`status=='healthy' && service=='Unsloth UI Backend'`（与官方 `colab.py:380-384` / `install.ps1` 的 `Test-StudioHealth` 同判据）。
- **训练生命周期（[S]，取代原"15 端点"式描述）**：`POST /api/train/start`（JSON **82 字段**）、`POST /api/train/stop`、`POST /api/train/reset`、`GET /api/train/status`、`GET /api/train/metrics`、`GET /api/train/progress`、`GET /api/train/runs`（`limit≤200/offset`）与 `GET /api/train/runs/{run_id}`，外加 `GET /api/train/hardware|offload|drafter-capability|hardware/visible|token-preview`。**官方表里那条 `GET /api/train/stream`（SSE）本轮 `key_paths` 未收录 →（未验证）**，导出侧确有 `GET /api/export/logs/stream`；M4 前现取 `/openapi.json` 复核（§23.9-四）。另有 OpenAI 兼容面 `POST/GET /v1/fine_tuning/jobs` 与 `.../{job_id}/events|checkpoints|cancel|resume|pause`（**语义未验证**，只登记存在性）。
- **启动是异步握手，不是"提交即开跑"（[S]）**：`TrainingStartRequest` 里带 `start_request_id` 字段，配套三条端点 `GET /api/train/start-requests/{start_request_id}` → `TrainingStartRequestStatus{start_request_id, job_id, state:'pending'|'accepted'|'rejected', message, error?, error_code?}`、`POST /api/train/start-requests/{id}/acknowledge`、`POST /api/train/start-requests/{id}/cancel`（`id` 有 `^[A-Za-z0-9][A-Za-z0-9._:-]*$`、≤128 的格式校验）。→ provider 侧必须建模一个 **pending 握手态**（§7 契约、设计文档 §2.2）：`submit` 拿到 `start_request_id` 后先轮询握手结果，`pending` 期间不得把 run 报成 `running`，被 `rejected` 要能取到 `error/error_code`。**`POST /api/train/start` 的 200 响应体在 openapi 里是空 schema `{}`** ⇒ "从哪个字段读回 `start_request_id`/`job_id`"**（未验证）**，M4-00 真机跑一次即可闭合。
- **`/api/train/start` 的请求体已取证（[S]，原"没有官方文档（[D]）"的写法作废）**：82 字段里 **required 只有 3 个** —— `model_name`、`training_type`、`format_type`；`training_type` 的枚举是**三个字面值** `LoRA/QLoRA` / `Full Finetuning` / `Continued Pretraining`（**注意 `LoRA/QLoRA` 是一个带斜杠的字面值，不是两个选项**）。关键默认值：`load_in_4bit=true`、`max_seq_length=2048`、`num_epochs=1`、`learning_rate="2e-4"`（**字符串**）、`batch_size=1`、`save_steps=100`、`optim="adamw_8bit"`、`lr_scheduler_type="linear"`、`use_lora=true`、`lora_r=16`、`lora_alpha=16`、`packing=true`、`train_on_completions=true`、`random_seed=3407`、`finetune_vision_layers=false`、`offload_layers=0`（`'auto' | 0..1024`）。→ 插件侧的字段白名单从这 82 个里选，**不暴露 `hf_token` / `wandb_token` / `s3_config` / `trust_remote_code` 这类字段给 agent**（凭据与远程代码执行入口，`trust_remote_code` 尤其要 fail-closed），未声明的键一律 `BAD_SPEC`（§16 参数白名单行）。
- **取消语义已定稿（[S]，原"[D] 尚未定稿 / 只有 UI 对话框有"的写法作废）**：`POST /api/train/stop` 的 body 是 `{expected_job_id: 必填, save: bool **默认 true**}` ⇒ **默认落盘存 checkpoint**，"取消不留痕"必须**显式 `save:false`**，且 `save:true` 那一支**要等 save 跑完才回收显存**（`soft` 因此不是即时中断，UI 与配额归还都得按"保存中"处理）。`expected_job_id` 是乐观并发校验（防误停别人的 job），provider 必须从 `media_runs.externalId` 带上，缺失不许发。`POST /api/train/reset` 的 body **可省**（`anyOf[TrainingResetRequest|null]`，可带 `expected_job_id?`）——原写"无 body"不准。`TrainingStopResponse` 只有 `{status, message}`，**不返回产物路径**，所以"产物以文件系统为事实源"那条纪律保留（见下）。diffusion 侧对称：`POST /api/train/diffusion/stop` body 可省、schema 只有 `save`（默认 `true`，schema 描述原文即"mirrors the LLM trainer's stop: True 导出 partial adapter，False 取消不留"）。
- **导出有完整 REST 端点（[S]，原"导出没有 REST 端点（[S]）→ 只能走 `cli.py export`"的结论已被真机实测推翻）**：`POST /api/export/export/{lora,merged,gguf,diffusion-lora,base}` + `GET /api/export/status|logs|logs/stream|decision-info|moe-info|llm-compressor-probe` + `POST /api/export/{load-checkpoint,cancel,cleanup,convert/q4nx}`。要点：`gguf.quantization_method` 默认 **`Q4_K_M`**（可为 string 或 string[]）；`merged.format_type` 枚举 `16-bit (FP16)`（默认）| `4-bit (FP4)` | `FP8 (compressed-tensors)` | `NVFP4 (compressed-tensors)`；`lora.adapter_format ∈ {mlx, peft}`、`gguf_outtype ∈ {q8_0(默认), f16, bf16, f32}`；`diffusion-lora` 必填 **`lora_id` + `save_directory`**；`gguf/merged/lora/base` 一律必填 `save_directory`，且都带 `expected_checkpoint?` / `op_id?` / `reap?`；`push_to_hub` 默认 `false`（**打勾上传 HF 属外发动作，必须走 `ctx.approval` + egress 审批**）。`POST /api/export/cancel` 的 `expected_op_id` 可空。→ **GGUF 导出的主干从"子进程 `cli.py export`"改为 REST `POST /api/export/export/gguf`，`cli.py` 降为兜底**（§18 M4、设计文档 M4-03 同步）。
- **图像（diffusion）训练链路坐实（[S]，这是本轮新增的能力面）**：数据集走 `POST /api/train/diffusion/dataset`，**`multipart/form-data`**，required `name` + `files[]`（`contentMediaType: application/octet-stream`），可选 `create_only`（默认 `false`）→ 回 `DiffusionDatasetUploadResponse{name, path, image_count, clip_count, caption_count, uploaded}`；配套 `GET /api/train/diffusion/dataset/{name}/images`、`GET|DELETE .../dataset/{name}/image/{filename}`、`PUT .../dataset/{name}/caption/{filename}`、`GET /api/train/diffusion/dataset-examples`、`POST .../dataset/import-example`。训练走 `POST /api/train/diffusion/start`（JSON **43 字段**，required **`base_model` + `data_dir` + `output_dir`**；默认 `resolution=1024`、`train_steps=500`、`num_epochs=0`、`learning_rate=1e-4`(number)、`lora_rank=16`、`base_precision="nf4"`（`nf4|bf16|int8|fp8|mxfp8|auto`）、`cache_latents=true`、`save_steps=0`）→ `DiffusionTrainingStartResponse{job_id,status}`；状态 `GET /api/train/diffusion/status`（含 `step/total_steps/loss/preparation/model_load_progress/download_progress/metric_history/samples/output_dir/lora_path/checkpoint_path/resume_blocked_reason` 等 34 字段）、`GET /api/train/diffusion/runs[/{job_id}][/sample]`、`GET /api/train/diffusion/info`。→ **"给图像 LoRA 训练留的 provider 面"由此从推测变成事实**：`media_generate{kind:'dataset'}` 与训练闭环（§23.9-二-5）。**本轮只读 openapi，未发起任何训练/导出**，字段语义与落盘行为仍需在 M4-00 真机跑通一次。
- **可达态是安全边界（[S]，新增硬要求）**：Studio 除回环外**自己把 LAN access 打开了**——实测监听 `127.0.0.1:8889` **和** `192.168.1.211:8889`（官方日志原文"anyone who reaches this machine can use Unsloth"），加上源码里已有的 Cloudflare 隧道路径（`cloudflare_tunnel.py:813`）⇒ **插件必须探测并警示"训练端点当前 LAN/公网可达"**，不得静默接受一个可达的训练端点：fleet `probe()` 要回报 `reachableFrom:'loopback'|'lan'|'tunnel'|'unknown'`，非 `loopback` 时面板出红条 + 训练类动作前置 `ctx.approval`（§16 出网/破坏性两行）。另：本次请求的是 `-p 8889`，因为 `8888` 被同机另一服务占住、Studio 的 LAN access 想绑 `100.100.140.75:8888` 时 `WinError 10048` 静默跳过 ⇒ **fleet 不能假设 Studio 端口固定，也不能假设绑成功**。**Tailscale 地址上根本打不通 Studio**（只绑回环 + LAN），远程取证必须走 SSH 端口转发（`ssh -L 18889:127.0.0.1:8889`）。
- **产物仍以文件系统为事实源**（这条**保留**，不因"导出有 REST"而放松）：`TrainingStopResponse` 只有 `{status,message}`、导出侧 `ExportOperationResponse` 只有 `{success,message,details?}`，**都不返回可信的产物路径与哈希** → HF Trainer `checkpoint-*` 约定 + `save_pretrained_merged` / `save_pretrained_gguf` 的导出物 → 用文件监听做产物登记（处理半写文件），REST 做生命周期与状态，子进程 `unsloth studio` / `cli.py` 只在 REST 不可用时兜底。`GET /api/export/status` 提供 `current_checkpoint/is_peft/is_vision/is_export_active/active_op_kind/last_op_seq/last_op_status/last_op_output_path/last_op_error/decision`，可作对账线索（`last_op_output_path` 仍要 core 实测 `sha256/bytes` 才算资产，§6.3）。
- 训练是**有状态长进程、无队列无恢复**，所以任务账本必须由 `dsh-media-core` 自持（`media_runs` 记进程与输出目录 + `ctx.jobs` 承担输出环），不能指望后端记得。
- 推理侧（含微调完的 GGUF）走 Studio 的 OpenAI 兼容面 `GET /v1/models`（带 `loaded` 位）与 `/v1/chat/completions`；`POST /v1/videos` → `GET /v1/videos/{id}` → `.../content` 是官方自带的"提交→轮询→取产物"样板，可直接作为 provider 抽象的参考实现。

### 12.3 云端 provider（`dsh-media-provider-cloud`）

同一套抽象下各家映射：OpenAI（`/v1/images/generations|edits|variations`、`/v1/audio/speech|transcriptions`，同步 base64/url）、fal.ai Queue（`queue.fal.run` → `request_id/status_url/cancel_url`，SSE + `Authorization: Key`）、Replicate（`POST /predictions` → 轮询，`DELETE` 取消）、Ollama（`/api/tags|pull|generate`，NDJSON）。这一层的价值：**M0 用云端图像 provider 一天就能跑通闭环**，把风险留到 M1 再碰本机 GPU。

这一层还定下**观测面选型的统一判据**（2026-12-03 首张真图实测后写死，本机 ComfyUI 是它的第一个证据来源，见 §7.1-1）：一个后端该被轮询哪个端点，**不取决于它名字里有没有 "queue"，而取决于三件事**——① 有没有一列能贯穿 排队／运行／历史（不用靠"躺在哪个数组里"推状态）；② 有没有**服务端自己的 ms 时间戳**（没有就只能自测 `gpuMs`，只能标 `reported`）；③ 有没有**产物指针 + 机器可读错误**（没有就要再打一个 history 类端点才能出卡）。三条全中的那个端点才是**主观测面**（ComfyUI = `/api/jobs`，fal = `status_url`，Replicate = `GET /predictions/{id}`），只给队列位置的一律降为 **debug 对照**（ComfyUI `/queue`、各家裸队列接口），且**只允许只读**、不进账本、不参与计量。

### 12.3b 音乐（ACE-Step）与本机 worker 群 —— 接口形状已从你现有代码里核到

你自己的两个仓里已经有一套**被 404 条验收量过的**音乐/后期执行面，直接按它的形状定 provider，不必重新发明：

| 能力 | 引擎 | 接口（实测） | fleet 注意 |
|---|---|---|---|
| 音乐 | **ACE-Step 1.5** | 常驻 FastAPI 包装：`GET /health` 探测、`POST /music` 提交、`GET /music/{id}/file` 取产物；声纹克隆两段式：先 `POST /ref` 把参考音频落到**引擎文件系统可见路径**再带 id 生成 | `ACESTEP_KEEP_RESIDENT` 控显存常驻（:8190，Spark 独显）；seconds 上限已从 180 放宽到 600；TongYi-Lite 侧只做 `GET /health` 只读探测 |
| ASR | SenseVoice / funasr | 独立进程 :8191（CPU）/ :8391（`sensevoice-ts` 带时间戳），`trust_remote_code=False` | 用于歌词对齐与字幕 |
| 口型 | EchoMimicV3-Flash | :8390 懒加载，**空闲 10 min 释放** | 天然的 `idleTimeoutMs` 样板 |
| 身份门禁 | ArcFace / insightface onnx | :8395，CPU | 选角/换脸前置校验 |
| TTS | CosyVoice2-0.5B | :9880，`POST /tts`（X-Theater 侧默认 stub，需 `THEATER_TTS_URL`） | stub 必须标 `kind:'tts-stub'`（§3.10） |
| 合成 | ffmpeg | `runtime/bin/ffmpeg`；缺 → **503 `COMPOSE_NO_FFMPEG`** | 用 `dsh-tool-workspace-dependencies` 的 Node/Python payload 还是系统 ffmpeg，M3 前实测二选一 |
| 执行器 | MusicBox `src/executor` | 拉单式 daemon，`--lanes music,intent,ffmpeg,imgspark,vidspark,lipsync,align`，产物 multipart `complete` 回填 | 这就是 `provider-executor` 的现成范式：**lanes ＝ DSH 里的 provider 实例 + 并发闸** |

两点设计结论：① 音乐 provider 的 `submit` 就是 `POST /music`、`artifacts` 就是 `GET /music/{id}/file`，而 **`/ref` 两段式必须进归一化 spec**（`refs[].voiceClone`），否则 persona 翻唱这条主用法无法表达；② "共宿主"纪律（MusicBox ADR-MV-4：**只发任务 + 只读观测 `/system_stats` `/queue`，永不 `/free`/`kill`**）应当是 fleet 的**权限档位**而不是每个 provider 自己写在注释里 —— 建议 `service.observationOnly: true`，core 侧对该服务上的破坏性调用硬性拒绝。

> **就地更正（2026-12-03 首张真图实测）：这句里的"只读观测 `/system_stats` `/queue`"要按观测面选型判据改写**——`/queue` 无 status、无执行时间戳、无产物指针、无分页与历史，**不能当观测主面**；只读观测的**主面是 `/api/jobs`**（贯穿排队/运行/历史 + ms 时间戳 + `preview_output` + `execution_error`），`/system_stats` 仍是显存事实源（§12.4），`/history` 只管逐节点产物与 `execution_cached` 缓存诊断，`/queue` 退成 debug 对照。字段级差异与理由见 §7.1-1。**"只发任务 + 只读、永不 `/free`/`kill`"这条纪律本身不变**，变的只是"观测哪一条"。

### 12.4 全局算力/显存仲裁（本项目最该新长出来的一层）

根因 3：三台机器上并存 8 个引擎端口，显存互斥逻辑散落在四个地方，**没有任何一处能回答"这张卡现在能给谁、还剩多少"**。这层必须由 harness 持有，因为它是**跨 provider、跨会话的全局约束**：

```js
ctx.media.compute = {
  // 事实来源（四级降级，见下"观测不可用"）：ComfyUI /system_stats 的 devices[].vram_total/vram_free/torch_vram_*；
  //           Studio /api/system；nvidia-smi --query-gpu / --query-compute-apps；全不可用 → admission:'unobserved'。
  //           禁止把峰值写死在注释里，也禁止在拿不到观测时"猜一个数"当事实（§3.10）。
  snapshot(): [{ device, vramTotalMiB, vramFreeMiB, mode:'exclusive'|'shared',
                 holders:[{service|'foreign', pid?, kind, since, miB?}], admission:'observed'|'unobserved' }],
  reserve(intent): Grant,   // {provider, model, peakMiB, exclusiveGroup} → 准入或给出可执行拒绝原因
  release(grant)            // grant 有 TTL；心跳断了的 grant 自动过期回收，防"预留泄漏"把卡锁死
}
```

**准入分两态，别拿一套规则骗自己**（评审高危项：显存准入在共享机上实质只是自我克制）：

| 态 | 判据 | 准入语义 | 依据 |
|---|---|---|---|
| **独占机** | fleet 里该 device 的全部引擎都是 `managed` 且 `observationOnly:false`；`probe()` 未见外来监听进程 | **强制准入**：没有 grant 就不许提交，`reserve` 是硬闸 | 只有我们能观测并约束自己的全部提交路径，才有资格"拦" |
| **共享机** | 存在任何 `external` 服务，或 `--query-compute-apps` 看到非我方 PID | **悲观预留 + 熔断**：按 `vramProfile.peakMiB × safetyFactor` 预留最坏值；但**预留 ≠ 安全**——ComfyUI **默认零鉴权**，邻居可以直接 `POST /prompt`，我们的 grant 对他毫无约束力（§12.1 安全行）→ 一旦 OOM 或 `vram_free` 跌破水位线即**熔断**：暂停该卡全部出队 + 报 `VRAM_DENIED` + 明说"这是共享机，要么独占、要么改走 `comfy-remote`" | 写清这点才有正确的故障预期；把它当硬闸会在别人的机器上反复自燃 |

- **观测不可用是实测常态，必须有降级路径**：本机 `nvidia-smi` 实测 `Failed to initialize NVML: Unknown Error`（容器内 NVML 掉线）。降级阶梯：① ComfyUI `/system_stats`（**但本机 :8188 是 `0.46.0-fake` 假服务：`os=Windows`、`RTX 5060 Ti (FAKE)`，它报的任何显存数都不可用作准入依据**，§23.6-5）→ ② Studio `/api/system` → ③ `nvidia-smi --query-gpu=...`（失败即记 `NVML_UNAVAILABLE`，**不重试成风暴**）→ ④ 全不可用 ⇒ **准入降级为"只按互斥组 + `maxConcurrent=1` 串行"，并如实上报 `admission:'unobserved'`**，面板与工具返回都要显示"未观测"，绝不猜数。
- **`reserve → submit` 竞态锁**：`reserve` 与真正 `POST /prompt` 之间必有一个窗口，两个会话各自 reserve 成功再一起提交就是双 OOM。做法：grant 状态机 `reserved → submitting → running → released`，**reserve 时同步扣减水位（悲观扣）**，`submitting` 期间对该 device 的其它 reserve **串行**；提交失败/异常一律走 `release`（`finally` 语义，并由 `ctx.jobs` 的 owner 析构兜底——owner 的 live Agent 析构会 cancel 并 await job，`cause:'teardown'`）。
- **任务归因（共享机上"谁把卡吃了"）**：只靠自家 grant 答不出来。取数顺序：`nvidia-smi --query-compute-apps=pid,used_memory --format=csv` → 与自家 `media_runs` 记录的 PID 对账 → 对不上的标 `holder:'foreign'` 进 `snapshot().holders`；拿不到 PID 就退化为"按端口反查监听进程"（`/proc/<pid>/net/tcp`）；再拿不到只报总量 + `attribution:'unknown'`，**绝不把外来占用记到某个自家服务头上**（那是假事实，会直接误导抢占审批）。
- **互斥组**：本机 LLM 推理与本机生图/生视频互斥（X-Theater 实测 16 G 卡装不下两家）；同族模型可共享常驻；跨族需要卸载别人的模型 = **破坏性动作**，只能走 `ctx.approval` 人工审批，**插件不主动 `POST /free`**（§23.1-Q3；旧稿"跨族先 `/free` 再起"作废）。
- **配额表：数字必须由 attest 实测回填，不许写死**：H3-Image 族常驻 ~37 G（DGX）、LTX-2.5 峰值 15.8 G 这类数此前**全部标（未验证）**；2026-12-03 已在真机 GeekPro 实测 `vram_total=15.93 GiB` ⇒ **峰值占比 99.2%**（此前流传的 96.8% 是拿十进制 GB 当分母算错的，且当时那次 `vram_total` 来自本机假服务，见 `docs/attest/geekpro-2026-12-03.json`）——它们来自旧仓注释与**假服务**（本机 :8188 报 `RTX 5060 Ti (FAKE)`，§23.6-5），而本机 `nvidia-smi` 已实测 `Failed to initialize NVML` ⇒ **当前没有任何可用事实源**。规则：`recipe.vramProfile.{peakMiB,warmMs,wallMs}` 只能由 `probe()` / `attest.json` 的实测值回填并带 `source:'measured'|'reported'`；未回填就是 `null`，准入按"未观测"降级（本节四级降级），**绝不拿注释值当真**（本节上面两条禁止项与此一致）。
  - **首张真图已回填第一格（2026-12-03，证据 `docs/attest/gen-geekpro-2026-12-03.json`）**：出图路径 = `QwenImage21` GGUF `qwen-image-2.1-turbo-Q5_K_M.gguf`（`UnetLoaderGGUF`）+ `qwen3vl_8b_int8_convrot.safetensors`（`CLIPLoader type=qwen_image device=cpu`）+ `qwen_image_2.1_vae_bf16_comfyorg.safetensors`（`VAELoader`）+ `KSampler(euler/simple)`，`512×512 / 8 步 / cfg 1` → **`wallMs 59451`、`warmMs 37072`、`vramPeakMiB 7807`**；`1024×1024` → **`48446 ms` / `7893 MiB`**（4× 像素只多 1.26× 时间 ⇒ 8 步 turbo 不是像素受限，文本编码 + GGUF 反量化占大头）。`vramProfile.source:'measured'`，并且**值与锁一起回填**：`recipe.sha16=0695a1463425471f` + `comfyCommit=a20552b5e…`（`v0.46.0-14`）+ `customNodeVersions={ComfyUI-GGUF:9ecc3c4, ComfyUI-Manager:967de88}`（**取 `git -C <节点目录> rev-parse --short=7 HEAD`，且先判该目录有没有自己的 `.git`**，§23.8-2）。产物**三张**（2026-12-03 对账：`ls artifacts/` 实际有三个文件，此前只点了两张）：`artifacts/g512c_e7e3541f.png`（512 冷跑，sha256 `e7e3541f…`，`stdRGB [44.1,42,44.2]`、熵 7.25）、`artifacts/g512w2_279ec54a.png`（512 **warm 跑**——即上文 37.1 s 那次真生成的产物，sha256 `279ec54a…`，`stdRGB [44.4,43.3,46.5]`、熵 7.32，对应 attest `runs[2]`／`verification.artifactChecks[1]`）、`artifacts/g1024a_2526023f.png`（1024，sha256 `2526023f…`，`stdRGB [49,44.8,43.1]`、熵 7.29）；三张均已肉眼 + PIL 双验（非黑图、非噪声、每通道 std 42–49、contrastRange ≥251，`verification.pixelStats` 逐张 `blankCheck:'non-blank'`），本机 `sha256sum` 与 attest 逐字节一致；被剔除的同 seed 复跑 sha256 `0f8e5a4b…` **未进 `artifacts/`**（`verification.excluded[0].copiedToArtifacts:false`）。
  - **这条实测的局限必须与数字同条读，不许只抄数**：该机 ComfyUI 是**不可重启的共享常驻服务**（同机 ACE-Step PID 11848、Studio PID 18912 全程未动），所以**不存在真·冷启动数**——上面的 `wallMs` 含义是"**本图首次跑通**"（三个 loader 里两个命中、文本编码器仍冷），`warmMs` 是"**三个 loader 全命中**"（换 seed 以保证 KSampler 真跑）。**要计费／容量规划级的冷启动数，必须有一台可独占重启的 worker**；在此之前这两个数只支撑"同机同配方重跑"的相对判断，不许当冷启预算、不许写进对外承诺。`vramPeakMiB` 同为**共享口径**：`nvidia-smi memory.used` 在 ComfyUI 自己的 `execution_start_time..execution_end_time` 窗口内取最大值（整轮 poll 循环的原始值另存 `rawPeakOverWholeLoopMiB` —— 那次采样跑到了 420 s 上限，整窗峰值会把邻居的运行算进我方），idle 地板 ~387 MiB 来自 dwm / SodaMusic / ACE-Step。
  - **已定位、未验证的优化点**：8.7 GB int8 Qwen3-VL-8B 文本编码器的冷加载约占首图 59.5 s 中的 **22 s**，是首图最大单项；`QwenImage21Cache` 一类缓存节点理论上能压掉 warm 段的文本编码，**未验证**，不许先进验收或面板文案。
- **准入失败要给可执行结论**（下例数字均为**示意**，实际必须由 attest 填入）：不是"显存不足"，而是"当前某族常驻占用（实测值 X MiB）过高，释放需 Y ms 且会让另一会话的排队项变慢，建议改用 `comfy-remote` 或降到 768×512"。
- **释放策略归 fleet**（`idleTimeoutMs` 只回收自有常驻进程），**绝不作为工具参数或面板按钮**（§3.10）。
- 与 `ctx.approval` 的关系：抢占别人的显存 = 破坏性动作 → 走审批，不静默抢；判定收在 **egress 唯一出口**（HTTP + subprocess 两处，§7）。

---

## 13. 生成模型资产管理

- **注册表**：`ModelRef { family, revision, kind: ckpt|lora|vae|controlnet|clip|diffusion_model|upscale|embedding|safetensors|gguf|onnx, sha256, bytes, paths[], usedBy[], license, source, loaded? }`。
  `usedBy` 是引用计数，来自资产血缘（哪个 job/asset 用了它），GC 才能安全。
- **prepare（sensevoice 范式，官方已有成熟做法）**：pin revision + 期望 size + SHA-256；`modelOrigins` 并发 HEAD 探测（`huggingface.co` + `hf-mirror.com`），首个 2xx 优先、失败按序降级；已校验文件在取消/失败后可复用；`idleTimeoutMs` 释放常驻进程。
- **落地位置**：ComfyUI 用其 `folder_names_and_paths` 目录约定（checkpoints/loras/vae/controlnet/diffusion_models/upscale_models/embeddings…），跨目录用 `extra_model_paths.yaml`；本机 provider 用 `$DSH_HOME/media/models/`。**模型绝不进 bundle 包**。
- **只读清单 + 写操作分级**：ComfyUI 的 `/models`、`/models/{folder}` 只读；安装走 **ComfyUI-Manager OpenAPI**（与 ComfyUI 同端口）。本轮源码复核得出三条**已核验**前提，直接决定这条链路能写多硬（证据见 §23.6-1）：
  1. **`--enable-manager` 默认关**：`comfy_cli_args.py:162` 是 `action="store_true"`（321-323 才置真），核心仅在 `args.enable_manager` 时 import Manager 并挂 middleware（`comfy_server.py:79-80,291-292`）。→ fleet 里 `managed` 的 ComfyUI **必须自己把 `--enable-manager` 写进 `launch.args`**；**未开启时全部 Manager 路由 404**，`probe()` 要显式探测并回报 `MANAGER_DISABLED`。此时"装缺失节点/模型"整条路不可用，`NODE_MISSING` 的下一步只能给"手工安装命令 + 如何开启 Manager"，**不许把 404 静默当成"没有这个节点"**。
  2. **路径协商：先 `GET /manager/version` 拿版本号，再按版本选族**（2026-12-03 真机更正。**本条原写法"必须先用 `/v2/…` 再回落裸路径"已被真机实测推翻**，原委见 §23.9-一-2）：真机 `Liang-GeekPro:8188` 跑的是 `custom_nodes` clone（`ltdrdata/ComfyUI-Manager`@`967de883db87b4da4be310b90b654d4f573adda7` / main，`--enable-manager` 已开），**活的前缀是裸路径（V3.44）**：`GET /manager/version` → `V3.44`，`/customnode/*`、`/externalmodel/*`、`/snapshot/*`、`/comfyui_manager/*`、`/manager/queue/status` 全 200；**`/v2/*` 全 404**（逐个验过：`/v2/manager/version`、`/v2/manager/queue/status`、`/v2/customnode/installed`、`/v2/manager/is_legacy_manager_ui`）。原因：**`/v2` 一族只在 pip 包 `comfyui_manager` 4.x 里注册**——本机 `python -m pip show comfyui-manager comfyui_manager` 为 `Package(s) not found`，而 ComfyUI 自带的 `E:\ComfyUI\manager_requirements.txt` 只有一行 `comfyui_manager==4.2.2`（0.46 期望的正是那个 pip 包）⇒ **两套族取决于"怎么装的"（custom_nodes clone vs pip 包），不取决于分支名**，`--enable-manager` 只打开 ComfyUI 侧集成，HTTP 路由由 custom node 自己注册，不装 pip 包也能全量工作。→ 固定顺序改为：`GET /manager/version`（或镜像前缀 `/api/manager/version`）→ 读回 `V3.x` 走裸路径族、`V4.x` 才走 `/v2/…` 族 → 两条都探不到判 `MANAGER_DISABLED | MANAGER_UNKNOWN`。**不得按固定顺序先打 `/v2`**：本机 `/v2` 恒 404，原顺序等于每轮白烧一次往返。也不得按猜测拼路径。
     - **补记 `/api` 镜像前缀**：ComfyUI 另把整套 Manager 路由再挂一份在 `/api` 前缀下（`/api/manager/version` 200、返回同一份 `V3.44`）。健康判定二选一即可，**不得两边各打一次当"二次确认"**。
     - **坑（provider 必须照做）**：`GET /customnode/getlist`、`/externalmodel/getlist`、`/customnode/getmappings` **不带 `mode` 直接 500**——源码用 `request.rel_url.query["mode"]` 硬下标取参 → `KeyError: 'mode'`。带 `?mode=cache` 才 200。→ 这三个调用**一律默认带 `?mode=cache`**（本地缓存最稳），并**允许降级到 `GET /customnode/installed`**（200、轻量、只含已装项，够答"装了哪些节点 + 各自 commit"）。`mode=latest` 在 `raw.githubusercontent` 不通时返回**空 `node_packs`**（该网络不稳已在真机日志复现：`ClientConnectorError: 指定的网络名不再可用`），**不得把 `getlist` 当硬依赖**，更不得把"空清单"当"没有可用节点"上报（§3.10 诚实纪律）。原"`getlist` 可直接调用"的写法**已被真机实测推翻**（§23.9-一-3）。
  3. **危险度由服务端 `config.ini` 单点决定，`Security-Level` 请求头服务端不读**（2026-12-03 真机 + 源码判定。**本条原写法"`Security-Level` 只当尽力而为、照发一份无害"已被真机实测推翻**，原委见 §23.9-一-4）：openapi 里 `components.securitySchemes.securityLevel = {type:'apiKey', in:'header', name:'Security-Level'}` 与逐操作挂的 `security:[{securityLevel:[]}]`（main **13** 处 / v4 **6** 处）**只是规范装饰，实现里没有对应中间件**——全仓 `findstr /S /I "Security-Level" *.py` **0 命中**，`glob/manager_server.py:127 def is_allowed_security_level(level)` 只读 `core.get_config()['security_level']`，`:36-42` 原文写「security_level is read once at ComfyUI startup … STOP ComfyUI, edit config.ini, then start it again」。真机差分实验（对声明 security 的 `POST /manager/queue/install_model`、`/manager/queue/uninstall` 各发**不带 / `Security-Level: strong` / `Security-Level: weak`** 三份完全相同的、注定在校验前抛错的 body）三份**状态码一字不差**。→ **结论：插件不能靠请求头收紧危险度。** 危险度取自 `E:\ComfyUI\user\__manager\config.ini`（该机实测 `security_level=normal`、`network_mode=public`、`db_mode=cache`、`allow_git_url_install=False`、`allow_pip_install=False`、`allow_flagged_nodepack_install=False`），**改 `security_level` / `allow_git_url_install` / `allow_pip_install` 都要停机改文件再重启**；后两个（`allow_git_url_install` / `allow_pip_install`）还额外要求 ComfyUI 以 **loopback `--listen`** 启动（源码约束，**未验证**：本机是 `--listen 0.0.0.0`，本轮未做"改成 loopback + 放开开关"的开启实验，见 §23.9-四）。→ 插件侧的动作只有三件：① **读取并如实显示**当前档位（`/manager/version`、`/manager/db_mode`、`/manager/policy/component`、`/manager/notice`，config.ini 的档位随 `attest.json` 记录），② 档位不满足白名单前提时**判红并给出停机改配置的重启步骤**，③ **绝不**在任何文档、工具返回或卡片上写"已用 `Security-Level` 头限制危险度"。合法取值与默认值取自源码：`('normal','strong','normal-','weak')`、默认 `'normal'`（`glob/manager_core.py:2099,2178`）。
  → 由此得本节的硬约束：**白名单与格式校验必须在插件侧本地做**（可装仓库/包名白名单、`install/git_url` 的 URL 校验、pip 包名与版本格式、model `type`/`save_path` 合法性），**不得依赖对端回 403 兜底**——`install_model` 的 openapi 只定义 **400/403 且没有响应体**，错误里拿不到真因（真实原因只在 ComfyUI 终端日志）。拿 403 当"安全策略正确拦下"＝用一个不含信息的状态码给自己发安全证书。越白名单的请求**在发出之前**就被拒（设计文档 M1-07 判据：越白名单请求在插件侧被拒且**未发出**）。
  → 这些是**改变宿主环境的操作**：一律 `ctx.approval` 审批 + 写 `media_services.egress_log` 与 `media_stats` 的 `egress` 事件（原写"记录到 `media_services` 审计字段"，落点以 §6.1 两本账为准）；装完把 `comfyCommit` 与 `customNodeVersions` 回写进 `media_models` / 配方（§3.9-4）。快照 `/snapshot/save|restore` 用于"装坏了能回滚"；`install/git_url` 属高危 → 默认拒绝，需逐条显式审批。
  → **v1 只做只读（§18.1-C3）**：`media_service{action:"models"|"list"}` 给只读清单与缺件结论，缺件时输出**可复制的手工命令**（"装哪个节点 / 装哪个模型 / 记得带 `--enable-manager`"），**不提供插件内安装按钮**。**这条裁剪的前提在 2026-12-03 换过一版**：原写"**B2 未解**——`Security-Level` 头的服务端语义无源码可证、`install_model` 无响应体，我们既不能证明对端会拦、也不能证明不会装错"，**B2 已由真机实测解除（§23.9-一），理由改为下面这条，裁剪本身按 §18.1-C3 维持不变**——真机判定服务端**不读**该头、危险度只能由 `config.ini` 决定，而 `allow_git_url_install` / `allow_pip_install` 实测默认 `False` 且放开要**停机改文件 + loopback `--listen` 重启**（§13-3，后者未验证）。⇒ 在"别人也在用"的机器上，插件即便发出安装请求也**大概率被服务端档位挡住，而我们从状态码里看不出为什么**（`install_model` 只定义 400/403 且无响应体）。所以 v1 继续只做只读 + 手工命令；"插件内安装"要等 fleet 能安全地停机改 `config.ini` 并重启（会打断别人正在跑的任务）才有意义。上面的写操作设计连同白名单/审批/审计三件套一并保留，恢复条件见 §18.1-C3（届时补设计文档 M1-07 判据：越白名单请求在插件侧被拒且**未发出**）。
- **可见性**：Client 面板显示"有哪些模型 / 谁在用 / 缺哪个 / 缺失导致哪个 job 失败"，agent 侧 `media_service{action:"models"}` 给同样事实（同方法两调用者）。
- **GC**：引用计数 + 最后使用时间；删除走审批 + 7 天回收站（真人素材除外，§6.2）；ComfyUI 侧删除只允许动我们登记过的路径（防误删用户自己放的模型）。两条补充：① `media_assets` 维护 **`parentAssets` 反向索引**与**交付副本索引**，删上游必须先能查出"哪些下游与 workspace 交付副本会断链"，否则不给删；② **幂等缓存不得命中已回收的 assetId**（幽灵资产），`gc` 后该 assetId 进墓碑表，命中即判红（§11 幂等条、设计文档 M1-09）。
- **训练侧闭环**：checkpoint 是资产（`kind:checkpoint`）、GGUF 导出是资产，血缘指回基座模型与数据集 → "微调 → 导出 → 部署 → 生成"整链可追溯，也才能让 `media_service` 面板回答"这个 LoRA 是哪次训练出来的、现在哪台在用"。

---

## 14. 场景化（MusicBox / X-Theater 的正确姿势）

| | 现在 | 目标 |
|---|---|---|
| 入口 | 各自 App/页面 | 会话里一句"给我做支 15s 的 Lo-fi MV" |
| 能力 | 各自实现生成调用 | 全部走 `ctx.media` provider |
| 流程 | 硬编码按钮顺序 | `dsh-scene-*` 的 skill 剧本 + preset persona，agent 可跳步/续做 |
| UI | 独立页面 | 复用 core 的卡片/面板，场景只加"卡面字段 + 导出模板" |
| 数据 | 各自目录 | 统一 Asset manifest，跨场景复用（专辑封面被 MV 首帧复用） |

场景 bundle 允许的四个"扩展点"：preset 声明、skill 剧本、prompt/风格资源、actionCard `details` 附加字段与 `verbs` 参数。其余一律不许。
**迁移策略：搬语义与纪律，不搬实现。**

应当下沉（这六项是三仓里"已经被量过"的资产）：

| 下沉成 | 来源 | 落到本方案 |
|---|---|---|
| 引擎/节点注册表 + 档位路由 | MusicBox `core/modelnodes.js`（`model_nodes`+`model_defaults`，priority/weight，后台改绑，健康探测）；X-Theater `api/nodes.js` + `dag/engine.js` 的 `lane→node`/`tier` | §12 fleet + `capabilities` 协商 |
| 显存/算力仲裁 + 运行时模型探测 | `pickVideoUnet()` 问 `/object_info`；`llm.js` monitor 互斥闸；`t2v.local.js` 生成前 `/free` | §12.4 `compute` |
| 工作流配方契约 + `sha16` 锁 + evidence | MusicBox `templates/manifest.json` + `lib/comfy.js`；X-Theater `runtime/templates/manifest.json`（`weights[]`/`comfy_commit`/`vram_profile`/`evidence`） | §3.9 Recipe 注册表 |
| 诚实产物契约 | `kind:"*-stub"`/`placeholder`、缺 ffmpeg → 503、sidecar `{marks,watermark,music[].license,resolution,fps}` | §6 `truth`/`compliance` + §3.10 |
| 队列语义（幂等/租约/心跳/退款/父子链/夜间档）+ ladder 恒等铁律 | MusicBox `core/engine.js`(70.3 KB) + `lanes/index.js` | §11 |
| 昂贵动作治理（确认票/白名单/预算熔断/账本/traceId） | X-Theater `l2/governance.js`(25.2 KB)；MusicBox `l2*/governance` + 唯一扣费落点 | §16 |
| 回归件（自举验收/能力清单机检/提示词字节冻结） | MusicBox `test/acceptance/` + `verify_capability_manifest.mjs`；TongYi-Lite `eval/` + `api_prompt_byte_identity_test.dart` | §17.1 |

应当退役（价值在语义不在实现，别抢救）：三套 agent loop 的任何一套整体搬入、三份 ComfyUI 客户端、两套任务队列、两套 governance、X-Theater 的单轮 JSON 意图路由（`llmintent.js`：33 工具文本广告 + `/\{[\s\S]*\}/` 抠 JSON）与 `modeA.js` 那 123 行 `dsh-stub`、`var/state.json` 单文件状态库。

**TongYi-Lite 特别处理**：它的 harness 恰恰是三仓最完整的（事件日志唯一真相源、双协议工具、子代理、计划模式、18 skill、插件平台 14.5 k 行、注释直接对标 DSH Part 6 / Part 12），但**它被焊死在一个 APK 里**。正确处置是反过来：**DSH 做 harness，TongYi-Lite 缩成"端侧执行器 + 端侧模型 provider"**（§15），它的 `plugin_sdk` 思想作为我们场景 bundle 的约束参考，而不是平行实现第二套插件平台。

---

## 15. 端侧（Android / DSH-Phone）协同

调研修正了一个想当然：**TongYi-Lite 的"多模态生成"其实不在端侧**，它是 ComfyUI / ACE-Step 的瘦客户端（三层：语义工具 → 具名配方 → 后端）；端侧真正跑着的是 **理解与语音**（llama.cpp JNI 直调的 GGUF + mtmd 视觉、sherpa-onnx 流式 ASR、Edge TTS）+ 一堆设备执行能力（Chaquopy CPython、进程内 JGit、busybox、纯 Dart ADB 栈）。所以端侧的正确定位是：

- **端侧 provider 承担"便宜的感知活"**：`kind:asr`（离线转写歌词/口播）、`kind:voice`（TTS 试听）、`kind:vision-eval`（端侧 VLM 给抽帧图打初筛分，省一份云端算力；**v1 外，§18.1-C4**）—— 这些在手机上跑比走服务器更省，且**天然满足"生成不依赖云"的既有纪律**。三者与 `dataset` 从注册第一天就是 `kind` 枚举里的**一等类别**（§3.2 单一事实源、§8 的 kind 分类表），**不再伪装成 `image`/`voice` 的生成任务**：感知活的产物是文本与分数，不进评审卡、不占生成档显存准入、不进 §17.2 的交付类分母；`dataset` 则是"有版本、带样本级 consent、可被多次引用的集合"，走 §6.2 的 consent/TTL 与 §13 的 `usedBy` 引用计数，不是一次推理。端侧只承担数据集的**采集与初筛**环节，冻结与发布仍在 core；
- **手机在 DSH 里是一台可被调度的执行器**，与 ComfyUI 服务器同构（`capabilities` + `probe` + `submit` + `watch` + `artifacts`），经 `ctx.connection` / remoteAccess peer 下发与回传（产物走 `attachments.saveFileStream` 落库）—— 这与本仓库 `dsh-device-manager` 已有的"手机=被调度设备"心智一致，不是新发明；
- **生成类 provider 不放端侧**（16 GB 台式机都只能塞一个引擎，手机没戏），别为了"端侧"这个词硬凑；
- **TongYi-Lite 的收敛方向**：harness 由 DSH 承担，它退回"端侧模型 provider + 设备执行器 + 面板"，不再自带第二套 agent harness（它的 harness 虽完整但焊死在 APK 里，见 §14）。
- **未验证**：peer 大文件回传的分片/超时/断点策略，M4 前实测（K40 与 K90 两台都跑一遍）。

---

## 16. 安全、权限与配额

| 面 | 策略 |
|---|---|
| 密钥 | 只存 `ctx.credentials`（`modifyRecord` / `refs`），配置里用 `${credential:REF}`；**鉴权头唯一注入点在 worker 内**（core 只传 `authRef`，一次性 ticket，§7）；`launch.env` 与 fleet logs 不得回显密钥，`media_job{read}` 与 `media_stats` 的 `detailRedacted` 全部过脱敏串表。**验收判据：core 日志 + worker stderr（含 spill 文件）全文 grep 注入的 canary 命中 0 次**（设计文档 §3.2 判据 2 / M0-08） |
| 出网 | **只有 egress 唯一出口这一条路**（core `lib/egress.js`，HTTP + subprocess 两处都收，§7）：`allowlist` 逐条登记 `service.endpoint` 且 `enabled`、未登记一律拒（`external` 需用户手填并审批）、`deny` 永久拒 `/free`·`/queue{delete}`·`/manager/reboot`·kill 语义、`observationOnly` 服务上的破坏性调用 → `EGRESS_DENIED`；**每次出口（含被拒）写一条 `media_stats.egress` 事件** |
| 花钱 | **本项目无结算主体，本行是"配额"而非预算**：会话/主机级 `quota{ maxGpuMs, maxVramPeakMiB, concurrency, dailyReruns }` 落 `media_quota` 域（**每会话语义，不放插件级 Config**）+ `approval`（出网/批量超阈值）；> **配额 × 1.2** 自动挂起调度并出三选一确认票（§11、§23.1-Q9）；云端第三方收费只在确认票提示，**不进账本** |
| 昂贵动作 | **确认票**：`{action, paramsHash, ver, ttl:60s, consumed:false}`，一次性消费；票由**用户点卡片**产生，agent 无法自签（X-Theater `governance.js` 的语义，DSH 侧就是 actionCard 的 verb + `actionCards.record`）。每次昂贵动作写 `media_stats`（原写 `media_audit` 账本，落点改为 §6.1 的 append-only 事件流；确定性 `traceId`） |
| 破坏性 | 删模型、停服务、抢占他人显存、覆盖 workspace 交付物 → 审批；批量操作给 dry-run |
| 文件 | 交付副本走 sandbox 允许的工作区路径；`$DSH_HOME/media` 属 Host 侧，写入路径由插件自己拥有 |
| 工具面最小化 | 端侧/插件侧工具只允许 `readOnly` 与 `propose` 两类，**写动作一律服务端方法 + 确认票**（MusicBox `agent_tool.dart` 的 `kind` 枚举纪律："靠限制能力，不靠承诺"）；`isConcurrencySafe` 必须显式声明，缺省按不安全处理 |
| 提示词注入 | 外部文本（检索结果、provider 回传的 caption、用户上传文件名）进 prompt 前必须包成**不可信数据块**并声明不参与指令。三仓里 TongYi-Lite 的 agent 侧 `untrusted\|prompt injection` grep **零命中**，MusicBox 专门补了"搜索结果不可信围栏"，X-Theater 有 11 条注入正则 —— 说明这条纪律**不会自然长出来**，必须在契约里强制 |
| 参数白名单 | 参数字段收敛到单一真源（`lib/fields.js` 同款），未声明的键**显式报错**而不是静默丢弃（MusicBox 曾因 governance 静默丢键，表现为"助手说改好了，卡其实没动"且零报错） |
| **启动前环境自检**（`managed` 档位在 `start()` 之前必过，**2026-12-03 真机踩坑，[S]；全文见 §23.9-三**） | 三条 Windows 既有故障必须在**拉起进程之前**判出来并给可执行下一步，不许"起了再报错"：① **venv trampoline 损坏**——`E:\Unsloth` 的 venv `pyvenv.cfg` 里 `home=E:\Unsloth\uv-python\cpython-3.13-windows-x86_64-none` 指向**空目录** → `uv trampoline failed to spawn Python child process / entity not found (os error 2)`，官方 `unsloth-studio.exe` 与 `Scripts\python.exe` 走同一条 trampoline 故一起挂；绕过＝用可用解释器 `E:\Unsloth\uv-python\cpython-3.13.17-windows-x86_64-none\python.exe` + `PYTHONPATH=<venv>\Lib\site-packages`（+ `VIRTUAL_ENV`、`UNSLOTH_STUDIO_HOME`）。自检：读 `pyvenv.cfg` 的 `home` 并 `stat` 该目录，缺失 → `DEPENDENCY_MISSING` 并提示"这是你机器上既有的安装损坏，不是插件造成的"。② **`Start-Process` 起的子进程会被 sshd 连带杀死**（180 s sleeper 实测：SSH 会话结束 PID 即消失；`wmic` 在本机已移除，不能用 `wmic process call create`）⇒ **要脱离 SSH 会话存活只能走计划任务**；而计划任务默认 CWD 是 `C:\Windows\System32`，`unsloth_cli` 直接拒跑（"Unsloth cannot run from C:\Windows\System32"）⇒ **fleet 拉起必须显式设工作目录**（正好对上 `launch.cwd` 必填的纪律），且任务用完即删，避免定时二次拉起别人机器上的服务。③ **Tailscale 地址打不通 Studio**（只绑 `127.0.0.1` + LAN `192.168.1.211`）⇒ 远程取证/远程接管必须走 **SSH 端口转发**（`ssh -L 18889:127.0.0.1:8889`），fleet 探到"endpoint 是 Tailscale 地址 + 服务是 Studio"时直接判红并给转发命令，别让人对着必连不上的端点反复重试 |
| 合规 | 资产 manifest 记 `licenseModel/licenseUsage/aiLabel/watermark`；发布前给可溯源清单。**X-Theater 没有 LICENSE 文件**是前车之鉴：本仓库从第一天就有 |

---

## 17. 可观测与评测

- 每个 job 记：排队时长、提交、首字节、完成、失败分类、**用量（`gpuMs` / `vramMs` / `vramPeakMiB` / `queueWaitMs`，§23.2 口径）**、provider/模型/尺寸、显存准入结果 → 当前态写 **`media_runs`**（重启可恢复）、历史聚合写 **`media_stats`**（append-only 事件流，§6.1；原写 `media_audit` 域作废）+ `trajectory` 可见；
- 指标：一次通过率（FPYR）、reroll 轮数、平均 `gpuMs`/产物、provider 成功率、队列 P95、`VRAM_DENIED` 次数；
- 有了这些数字才能判断"哪个 provider 值得当默认"，也是后续 A/B prompt 包的基础。

### 17.1 插件自己的回归基线（三个旧仓没 CI，我们不能再犯）

三仓共性：**闸门强度罕见，但全是人肉触发**，于是 X-Theater 一条用例红了 11 天没人管，两条用例在前置超时下仍判绿。本插件从 M0 就带这四件（都不依赖真 GPU，可直接进 CI）：

1. **自举验收套件**（抄 MusicBox `test/acceptance/`）：每个用例自己起 Host、独立 `DSH_HOME`、自带 **fake provider**（返回可播的最小合法 mp4/png，不依赖任何真引擎），白盒读 `storageDomain` 核对资产账本与**配额账本**（`Σdelta == balance` 的同款思路）。ffmpeg/模型可用性走**能力探测**（真编一段 wav→mp3 才算在）而不是路径判断。
2. **能力清单从构建输入算，不从 UI 算**（抄 `verify_capability_manifest.mjs`）：provider 声明的能力、注册的工具、启用的 slot 从注册表源码算出来，与 `capability_expected.json` 的 `required / absent / optional` 三态对账 —— 用来抓"本来就没有"与"悄悄掉了"的区别（他们抓到的真实案例是 `refreshSkills()` 全仓零调用方）。
3. **系统提示词字节冻结测试**（抄 TongYi-Lite `api_prompt_byte_identity_test.dart`）：能力矩阵那段文本连续 N 轮零变化、改动必须显式更新基线 —— 直接对应风险 11。
4. **断言强度闸门**：**关键前置超时一律判红，不许降级判绿**（X-Theater `V5`/`V10` 的教训），且"诚实的降级"必须在断言里写成显式的 `degradation` 期望值，而不是靠人读 detail 日志。

### 17.2 三个目标值的测量口径（**没有分母的数字不许写进验收**）

| 指标 | 目标 | 分子 / 分母 | 采集点与坑 |
|---|---|---|---|
| **首次可交付率（FPYR）** | **≥ 60%** | 分子＝首件产物被卡片 `accept` 且**未经 reroll** 的 job；分母＝同一统计窗口内**走完生成流程**的 job（`submit` 成功且终态 `succeeded`/`accepted`）。**提交前就被拒的不进分母**（`QUOTA` / `BAD_SPEC` / `CONSENT_MISSING` / `VRAM_DENIED` / `EGRESS_DENIED`），另列"前置失败率"——把系统故障算进一次通过率是自欺 | `media_stats` 的 `submit / firstbyte / settle / cancel` 事件（§6.1）。窗口默认 7 天滚动，**按 provider × kind 分别出，不合并成一个总数**；`kind:'asr' \| 'vision-eval' \| 'dataset'` 不进分母（§8） |
| **评审耗时** | **≤ 25 s（口径待定，实测前不得对外承诺达成率）** | 分子＝从"产物就绪（首帧可播）"到"用户点了卡片动词（含跳过）"的时长；分母＝**有卡片曝光的 job**。报 **P50 + P95 双数**，只报均值会被"挂机一整晚"污染 | **`ctx.actionCards` 契约只有 `record` / `act`，没有曝光事件** → 曝光时间**必须插件自埋**：定义取 **`wire.view` 首次下发**为"曝光"，**Client 只上报事件，由 core 经 Host 方法写 `media_stats`**（Client 半不持 `storageDomain`，见 §10 端侧边界），动词点击侧同样经 Host 方法记 `card_act{verb,at}`。**（未验证）**：`wire.view` 是否只在"真正首次可见渲染"时触发，本仓至今**没有实测证据**（第一轮评审即列为未验证项）——M1 必须加一条实测任务：断言同一卡片在**列表预取 / 滚动复用**场景下不重复计数；**实测不成立就退回"卡片进入可视区且停留 ≥300 ms"的自埋口径**。在此之前本项只能标"口径待定"（§19 未验证清单） |
| **取消率** | **≤ 12%** | 分子＝用户发起 `media_job{action:"kill"}`（`soft`/`hard` 都算）的 job；分母＝**已进入 `running`** 的 job。未起跑就被撤的属"用户改主意"，记 `aborted_before_start` 另列。**core 侧自动取消不进分子**：配额挂起、租约回收、owner 析构（`cause:'teardown'`）、超时兜底一律 `cancelled_by:'core'` —— 与用户意志混在一起，就等于"我们的护栏在污染产品指标" | `media_runs.cancelMode/cancelApplied` + `media_stats.cancel` 事件（§6.1） |

- **三个指标的唯一数据源是 `media_stats`**（append-only 事件流 → 派生聚合，§6.1）。`media_runs` 只答"现在在跑什么、重启后接着跑什么"，**不用于历史聚合**（它按 runId 覆写，会吞掉中间态）。
- 目标值**首次达标以自举验收套件的 fake provider + 人工评审跑批为准**，报告必须写明样本量、provider 构成与环境 `attest.json` 引用（§18 反作弊门禁）；**样本 < 50 的窗口只报数字、不判达标**。
- 三项都不许"用假环境补绿"：在 `0.46.0-fake` 那种假服务上量出来的 FPYR 与取消率是零信息数字（§23.1-Q2）。
- **M1 必做的实测任务（曝光口径）**：写一条用例断言同一张评审卡在"列表预取 / 面板来回滚动复用 / Client 重挂载"三种场景下 `card_shown` **只计一次**；`wire.view` 首次下发的语义（是否等价于"真正首次可见渲染"）**至今未实测**，断言不成立就把口径改成"卡片进入可视区且停留 ≥300 ms"的自埋实现，并同步更新本表与 §19。**实测通过前，评审耗时对外只标"口径待定"，禁止拿 ≤25 s 当达成承诺。**

---

## 18. 里程碑与验收

| 里程碑 | 交付 | 验收标准 |
|---|---|---|
| **M0 = 三个 spike + 两本账（覆盖原"provider + 面板"承诺，§23.3）** | Spike A 作业面 / Spike B 出网面 / Spike C 验收环境取证 + `media_runs`、`media_stats` 两本账 + `dsh-media` seam + 自举验收套件（自带 fake provider，无 GPU 可跑）+ **环境反作弊门禁 `m0_env_attest.mjs`** | **三个 spike 全绿才进 M1**（判据见 §20）；两本账：`kill -9` 重启后 `externalId/state` 与 kill 前一致、`events` 表零 `update/delete`、崩溃只留空洞不留重复；**门禁正例：本机 :8188 必须被判 `REJECT_FAKE_COMFYUI` 且 exit≠0**（判不出假服务算失败），产出 `attest.json`，**脚本不提供 `--allow-fake`** |
| **M1 ComfyUI fleet** | provider-comfyui + fleet 面板 + 模型表 + 能力协商 + `compute` 显存准入两态 | **前置：在 `attest.json` 通过的机器上跑，否则整体判红**（`comfy_commit` / 自定义节点版本 / `nvidia-smi` 结论 / `/api/jobs` 支持位 / Manager 分支全记进 attest；断言版本**不以 `-fake` 结尾**、设备名**不含 `FAKE`**、`nvidia-smi` 可用、`/api/jobs` 或 `/queue`+`/interrupt` 至少一路通）；能起停 ComfyUI（拉起时**显式带 `--enable-manager`**）；`clientId` 连 `/ws` 后进度实时；缺节点给出 `NODE_MISSING` + "装哪个节点"的可执行建议；排队项与运行项分别能取消；老版本无 `/api/jobs` 自动降级；**Manager 路径先 `GET /manager/version` 拿版本再选族（`V3.x`→裸路径、`V4.x`→`/v2/…`；原"先 `/v2/…` 再裸路径"的判据已被真机实测推翻，§13-2）**、`getlist` 族必须带 `?mode=cache` 且能降级 `customnode/installed`，未开启时回报 `MANAGER_DISABLED`；同一 spec 重跑命中缓存且**不命中已回收 assetId** |
| **M2 音乐** | provider（本地 ACE-Step 或云）+ 音频卡 + skill `music` | "30 秒 Lo-fi，BPM 80"→ 可播、时长实测 ±5%、可发布；`/ref` 声纹带 consent + 72h TTL + 真删除；自评 checklist 能触发一次 reroll |
| **M3 视频** | provider（Wan/LTX/云）+ 分镜 DAG + ffmpeg 抽帧/拼接 + skill `storyboard` | 15s 三分镜 MV：抽帧自评能跑；音频/字幕能合；产物带完整 lineage；缺 ffmpeg → 503 `COMPOSE_NO_FFMPEG` 且**产物数 0** |
| **M4 训练侧 + 端侧感知** | **前置 Spike U（缩为"真机跑通一次"）**：`/openapi.json` 与三条请求的形状**已在 2026-12-03 真机取证到位（B3 解除，§23.9-二）**，剩下的实测是**跑通一次真训练**——`start_request_id` 从哪个字段回读、`stop{save:true}` 是否真写出 `checkpoint-*`、`status` 终态字段与日志流的关闭事件（这几项**未验证**，§23.9-四）；provider-unsloth（REST 生命周期 + 文件监听产物登记 + `cli.py` 子进程兜底）、provider-device（端侧 ASR/TTS/VLM 初筛） | 从会话发起一次 LoRA：能看训练日志；`cancel(mode:'soft'\|'hard')` 的**实测行为**以 M4-00 真机记录为准验收，**文档不作为验收依据**（`soft`＝`stop{save:true}` 已在 schema 层坐实，但"真落盘 + 等 save 完才回收显存"要实测）；checkpoint 与 GGUF 进资产库并带血缘（**GGUF 走 `POST /api/export/export/gguf`（`quantization_method` 默认 `Q4_K_M`）；原"REST 无导出端点、只按 `cli.py export` 实现"已被真机实测推翻，`cli.py` 降为兜底**）、血缘指回基座 `sha256` 与数据集；图像 LoRA 一路（`/api/train/diffusion/dataset` multipart 上传 → `/api/train/diffusion/start`）能起跑；K40（`8b1e8747`）跑通一次离线 ASR 回传并进会话，产物 `kind:'asr'` 且**不进评审卡、不进 §17.2 分母** |
| **M5 场景 bundle** | `dsh-scene-musicbox` / `dsh-scene-xtheater` | 装上即出现两个 preset + 两个 skill；卸载无残留；场景内 0 行生成代码（review 门槛，机检 `fetch`/`spawn`/`webServer.register`/`tools.register` 行数＝0） |

### 18.1 v1 范围裁剪（复评"建议"四条，已批准）

**处理方式**：以下四条**只裁范围、不删正文**——原条款保留作为设计意图与 v2 路线，正文处已加"（v1 外，§18.1）"标记；这样复评时能看到"我们知道自己砍了什么、为什么砍"，而不是两份文档各说各话。裁剪的总理由只有一条：**v1 只押注能自证的路径**，凡依赖未验证能力（`wire.view` 曝光语义、`ServerResponse` 形态。原列在这里的"**B2 头语义**"已于 2026-12-03 真机解除——判定为"服务端不读该头"，C3 的裁剪理由随之换成"危险度要停机改 `config.ini` 才能变"，裁剪本身不动）或未取证能力（端侧 VLM 初筛有效性）的东西，一律先不进关键路径。

| # | 裁出 v1 | 理由 | 影响面与留痕位置 | v2 恢复条件 |
|---|---|---|---|---|
| **C1** | **路 B `workflowEngine` 脚本编排** 与 **webhook 回调通道** | 路 B 的价值在"分镜批量/跨 provider 比价"，但它把编排语义压在还没验证的 provider 能力面之上（同一批能力在路 A 就能验完）；webhook 需要公网入站，自托管默认没有，且我们已定"默认回落轮询"（§7.1 第 7 条）——留着只会让人以为有第二条完成事件通路 | §11 路 B 行、§7.1 第 7 条：均标"（v1 外）"，`watch()` 只实现 poll/WS 两条 | 路 A + 场景剧本（路 C）跑顺、且确有批量比价需求；webhook 只在有反代与签名校验的真实部署出现 |
| **C2** | **夜间档**、**`agg` 派生表与 CSV/JSON 社区导出**；**租约从三档收两档**（只留 `short` / `long`，`train` 档随 M4 训练面一起上） | 夜间档牵出的一整串问题（跨窗口领单、租约错配、重复入队）在 v1 没有用户能感知；导出与聚合是社区功能，不是正确性前提。但 `media_stats.events` 本身**不裁**——§17.2 三个指标要它当唯一数据源，§20 记录二的验收也压在上面 | §11 夜间档条与租约条：标"（v1 外）/ 两档"；§6.1 `agg` 行、§23.3-5 标"（v1 外，只保留 events）" | M2 之后有真实并发压力再开夜间档（连同"保留同 `idem_key` 原记录"的判据一起验）；`agg`/导出随社区看板需求，且必须先有 ≥1 个真实数据消费者 |
| **C3** | **Manager 写操作（装节点 / 装模型 / 快照回滚）**：v1 只做**只读清单 + 手工命令**（`media_service{action:"models"\|"list"}` 给只读结论，缺件时输出"装什么、怎么装、开 `--enable-manager`"的可复制命令） | **理由已于 2026-12-03 换过一版（原写"B2 未解：`Security-Level` 头的服务端语义无源码可证"；B2 现已由真机实测解除，裁剪维持）**：真机判定服务端**不读**该头 ⇒ **对端根本没有一道能被我们请求触发的闸门**，危险度只由 `config.ini` 决定，而 `allow_git_url_install` / `allow_pip_install` 实测 `False` 且放开要**停机改文件 + loopback `--listen` 重启**（会打断别人正在跑的任务，§13-3）；加上 `install_model` 无响应体 ⇒ 装错的成因从状态码里看不见。**不押差分实验**（本轮已完成带/不带/乱填该头的差分部分，结论是"无差异"，见 §23.9-一-4） | §13 写操作段、§11 `MANAGER_DENIED`、§18 M1 行：v1 判据改为"只读清单可用 + 缺件给手工命令"，写操作按钮不出现 | **恢复条件随之改写**（不再是"等 B2 出结论"）：B2 已解除 ⇒ 恢复写操作的前置变成产品决定——fleet 是否被允许"为改 `security_level` / 放开 `allow_pip_install` 而停机重启 ComfyUI"；被允许后按 §13 的白名单 + 审批 + 审计三件套引入，并补 M1-07 判据 |
| **C4** | **`dataset` kind** 与 **端侧 VLM 初筛（`vision-eval`）** | 两者都是"看起来便宜、实则牵出整条契约"的活：`dataset` 要样本级 consent + 引用计数 + 冻结语义；端侧 VLM 初筛的**有效性**从未实测（拿它省云端钱，可能只是把误差搬进自评回路）。而 v1 的 M0 只注册前五种 kind，本来就不含它们 | §8 kind 分类表两行标"（v1 外）"、§15 相应条与 §23.4 对应行同标；注册表按 provider 声明协商，未注册即不出现 | `dataset` 随 M4 训练面一起做（那时才有真消费者）；`vision-eval` 需先做一次离线对比（端侧初筛分 vs 云端自评分的一致率），有数据再定 |

> 一句话：**这四条不是"以后再说"，是"现在别当已验证能力用"**。每条都留了正文、理由与恢复条件，复评可直接对照。

---

## 19. 风险与未验证项（开工前逐条确认）

1. **`ctx.jobs` 的 `JobKindMap` 目前只声明了 `'bash'`**（dsh-jobs `view.d.ts:22-30`）。官方扩展路径＝**declaration merging 扩 `JobKindMap` + 自实现 `JobSpec`**；`JobRegistry` 是 abstract Service，**一个 context 仅一个实现、不可替换**，所以"再注册一个 registry"是死路。**另有两条比"kind 不够用"更致命的**：`start` 在无 attached controller 覆盖该 owner 时**直接拒绝**；**`owner` 省略＝unowned job，任何 caller 可见可控**。正确用法与骨架见 §20，验证归 Spike A（设计文档 §3.1 判据）。
2. **Client 可见投影**需要把 key 合入 `SessionProjectionMap`（TS interface 声明合并）；`register` 有"host-only 无 `wire`"分支可先绕开。需实测：自定义 key 的 `wire.view` 能否进 Client 快照。
3. 音频/视频自评有效性（音频→文本摘要是否真能指导 reroll）**未验证**；先用可量化指标（时长/响度/静音段/节拍检测）兜底。
4. ~~ComfyUI 鉴权/CORS/Manager 接口形态~~ 已核实：默认**零鉴权**、仅回环、CORS 默认关；Manager 有正式 OpenAPI。**2026-12-03 真机（GeekPro `:8188`，`--enable-manager` 已开）复核后，本轮源码复核写下的三处结论里有一条被推翻**，逐条对照如下（证据 `docs/attest/manager-geekpro-2026-12-03.json`、`docs/attest/manager-before.json`，全文 §23.9-一）：① **`--enable-manager` 默认关**（`action="store_true"`；未显式开启时整族路由不可用）——**成立**，真机正是补上该参数后路由才通；② ~~`Security-Level` 头只有 openapi 规范声明、服务端语义未验证~~ → **已被真机实测推翻（比原结论更强：服务端根本不读该头）**，全仓 `findstr` 0 命中 + `manager_server.py:127` 只读 `config.ini` + 差分实验状态码一致 ⇒ 客户端无法用请求头收紧危险度（§13-3、§7.1 第 2 条已删该 descriptor）；③ ~~路径协商必须"先 `/v2/…` 再裸路径"~~ → **已被真机实测推翻**：本机是 custom_nodes clone（V3.44），**裸路径全通、`/v2/*` 恒 404**，`/v2` 只在 pip 包 `comfyui_manager==4.2.2` 里注册 ⇒ 改为**先 `GET /manager/version` 拿版本再选族**（§13-2），另 ComfyUI 把整套再挂一份 `/api` 前缀。**新增的第 ④ 条（本轮实测发现的坑）**：`getlist` / `getmappings` **不带 `?mode=` 直接 500**，provider 必须默认带 `?mode=cache` 并允许降级 `customnode/installed`。**现网本机 :8188 仍是假服务**（`/api/jobs`、`/manager/version`、`/v2/manager/version`、`/customnode/getlist`、`/externalmodel/getlist` 全 404），不能用它验这条链路（§23.6-5）；GeekPro 上的实测结果不能拿本机复现，那是两套安装方式。
5. **ComfyUI 单实例只有一个 `prompt_worker` 线程**（源码事实）：provider 层的 `maxConcurrent>1` 是假的，只会把队列堆进对端并让"取消"变得难做。fleet 必须显式建模"实例数=并行度"。
6. **`/api/jobs` 是较新的路由**，老版本 ComfyUI 没有 → 取消/列表必须有 `/queue` + `/interrupt` 回落路径（`probe()` 时探测能力位，能力降级要进 `capabilities`）。
7. **Unsloth 侧**：社区 `osnabr/unsloth-webui` 已 404 消失（复核仍成立）。**2026-12-03 真机取证（B3 解除）把原"[D] 未取到证据"的三条一次性结掉，其中两条是被推翻**（证据 `docs/attest/unsloth-openapi-2026-12-03.json`，全文 §23.9-二）：~~`/api/train/start` 请求体未取到证据~~ → **已取到**（JSON 82 字段，required 仅 `model_name/training_type/format_type`，关键默认值见 §12.2）；~~`/api/train/stop` 无 save/cancel 参数记载~~ → **有**：`{expected_job_id 必填, save 默认 true}`，**默认落盘存 checkpoint**，取消必须显式 `save:false`；~~导出没有 REST 端点、只能走 `cli.py export`~~ → **推翻**：`/api/export/export/{lora,merged,gguf,diffusion-lora,base}` 一族齐备。**仍然成立的部分**：官方"15 端点"那篇文章远小于实况（**605 paths / OpenAPI 3.1.0**），**契约随版本漂移**（本轮 version `2026.11.4`）与**单训练任务心智**（一次一个，多任务靠我们排队 + 多实例）依旧是真；train/export 全 `HTTPBearer`，无 token → `401 {"detail":"Not authenticated"}`，免鉴权只有 `/api/health` 与 `/openapi.json`。**新增的真实风险（比原清单更硬）**：Studio 自己开了 **LAN 监听 `192.168.1.211:8889`** + 源码里已有 Cloudflare 隧道路径（`cloudflare_tunnel.py:813`）⇒ 插件必须探测可达态并**警示**，不得静默接受 LAN/公网可达的训练端点（§12.2、§16）。依赖体积（CUDA/torch）可能需要独立 venv/容器 → 牵出"插件起容器"的权限与审批问题（**仍未验证**）。
8. ~~`webServer` 的 `WebRoute`/Range 与 peer 鉴权细节需核对源码~~ **已核到类型定义**：鉴权是 `WebAuthPolicy`（`anonymous|required|deny`）+ 按请求 selector + `webserver/authorize` bail 钩子（身份 **PeerScope**，deny 返 401/403/503），**不是"PrincipalMap 只有 owner 一档"**；Range/206 非内建但可用 `WebResourceRoute.resource` 返回 Fetch `Response`（宿主 `writeHead` 原样透传）自返 206 + `Content-Range`。**唯一遗留（未验证）**：`WebRoute.handler` 的裸 `ServerResponse` 形态本轮 inspect 渲染成 `{type:'server-response', rpcId, result}`，与"writeHead 透传"表述不一致 → M1 前置实测，不过则退化为"只支持整取 + UI 预加载"。详见 §10.1。
9. 大文件（>100MB 视频）经 `attachments.saveFileStream` 的配额与生命周期**未验证**。
10. 多 provider 并发时显存互斥：ComfyUI 与本机 provider 同抢一张卡时，需要**全局显存闸**（`/system_stats` 的 `devices[].vram_free` + `nvidia-smi` 兜底；准入策略未定）。
11. 系统提示词段必须**文本稳定**（DSH 每次变化都追加一条 system 消息）——能力矩阵要带版本号并只在真变化时改文，沿用 device-manager 已踩过的坑。
12. 场景 bundle 若引入 preset，需确认与现有 Web presets（standard/ptc/minimal/cordis）的选择体验不冲突。
13. Client 侧 slot 名（`conversation.composer.dock`、session-panel section、per-tool presentation slot）在 M0 动手前用 `cordis_inspect` 的 `Slots.listSubTree` 现取现核，不照抄本文。
14. **`/free` 的设计张力**（需要你拍板，见 §21-Q3）：MusicBox 的 ADR-MV-4 明写对共宿主"只发任务 + 只读观测，永不 `/free`/`kill`"，而 §12.4 的显存仲裁在单卡场景**必须**能卸载模型才能跑第二个引擎。折中候选：`observationOnly` 作为服务档位 + 卸载只在"这台机由 DSH 独占"时开放 + 抢占走审批。
15. **与 MusicBox 的组织关系**：编排中枢正在 MusicBox 里成形（10 天 120 提交）。本插件若与它并行生长，半年后会重演"三套队列"。可选路线：(a) DSH 插件做中枢，MusicBox 退成"音乐场景 bundle + App 客户端"；(b) 插件只做 provider/UI，队列继续留在 MusicBox，通过 REST 对接；(c) 抽出 `media-core` 作为两边共用库。这是**比技术更贵的决定**，建议开工前定。
16. **X-Theater 已冻结 10 天且没有 LICENSE**：把它的 sidecar 契约与 evidence 结构作为设计输入没问题，但**别把它的代码或 evidence 媒体搬进新仓**（无许可证 + 95 MB 媒体）；TongYi-Lite 的 `releases/`(474 MB APK) 与 `_probe/`(433 MB 编译产物) 也说明"大二进制进 git"是复发习惯，新仓从一开始就上 LFS 或干脆不放。
17. **`wire.view` 首次下发是否等价于"真正首次可见渲染"——未实测**：它是 §17.2 评审耗时的"曝光"定义，而列表预取、来回滚动复用、Client 重挂载都可能让它早发或重复发。**M1 必做实测**（设计文档 M1-12）：三种场景下每张卡 `card_shown` 恰好 1 条；断言不成立就退回"卡片进入可视区且停留 ≥300 ms"的自埋口径。**实测通过前评审耗时只标"口径待定"，面板与报告不得出现"≤25 s 达成率"字样**（§17.2、§18.1）。

---

## 20. M0 开工清单（骨架可照抄）

以下每一段都对应已核实的服务签名；落地前用 `cordis_inspect` 再核一遍当轮要用的方法。

**`dsh-media-core/package.json`**（零 `@deepseek-ai/*` 运行时依赖，本地目录即可安装）

```json
{
  "name": "@local/dsh-media-core",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "exports": { ".": "./index.js", "./client": "./client.js",
               "./locale/*.json": "./locale/*.json", "./icon": "./icon.svg" },
  "files": ["package.json","index.js","client.js","cordis.patch.yml","lib","locale","docs","icon.svg"],
  "dsh": { "bundle": { "patch": "./cordis.patch.yml" },
           "client": { "platform": "web",
                       "inject": ["@deepseek-ai/dsh-client-locale",
                                  "@deepseek-ai/dsh-client-ui-conversation"] } },
  "engines": { "dsh": "^0.2.3-alpha.2" }
}
```

**`cordis.patch.yml`**

```yaml
- insert:
    - id: media-core
      name: '@local/dsh-media-core'
      inject: [tools, credentials, storage, storageDomain, sessionProjections,
               attachments, jobs, webServer, skills, systemPrompt, approval, userQuestions,
               authorization,   # §7.1 的 type:'oauth' 走 ctx.authorization.registerFlow；缺它该档鉴权无处落地
               subprocess]      # worker 由 core 代持（egress 唯一出口），provider 不自持出网
      config:
        exposeToModel: true
        quota: { maxGpuMsPerSession: 1800000, maxVramPeakMiB: 12000, concurrency: 2, dailyReruns: 20 }
                 # 物理量口径；每会话配额的实际持有者是 media_quota 域，Config 只给默认值（§11、§23.2）
        concurrency: { perProvider: 1, perSession: 2 }
        services: {}           # fleet 条目，.volatile() 支持面板原地改（launch.command 改动＝任意命令执行入口 → 必审批 + 审计）
```

**`index.js` 骨架**（一切注册都在 `apply` 里、由 `ctx.effect` 持有清理）

> **Effect 契约（已按源码更正）**：`ctx.effect(execute, label?)` 的 body 只接受**返回 disposer**（或 disposer 的迭代器），**没有 `.map`**（cordis `fiber.d.ts:54-75,183-185`）；官方 `dsh-mcp-manager` 的写法是 `const dispose = ctx.effect(() => { …; return () => { … } }, 'label')`。所以共享实例在 `apply` 顶部**纯构造**，注册/清理各自一个 effect，**不要写 `.map(([x]) => x)`**。

```js
export const inject = ['tools','credentials','storage','storageDomain','sessionProjections',
                       'attachments','jobs','webServer','skills','systemPrompt','approval',
                       'userQuestions','authorization','subprocess']   // 与 cordis.patch.yml 同一张表：抽成常量，别抄两遍
export const Config = {/* zod：quota / concurrency / services(volatile) / exposeToModel */}

export function apply(ctx, config) {
  // ① 纯构造（不注册、不产生副作用）
  const registry = createRegistry(ctx)
  const assets   = createAssetStore(ctx, config)
  const egress   = createEgress(ctx, config)                 // 唯一出网点（§7、§16）
  const ledgers  = openLedgers(ctx)                          // media_runs + media_stats（§6.1）
  const queue    = createQueue(ctx, config, { egress, ledgers })

  // ② 作业控制器必须**最早** attach：start 会拒绝没有 controller 覆盖的 owner
  //    真实签名：attachController(name: string): () => void（dsh-jobs index.d.ts:146）——传**名字字符串**，返回 disposer
  ctx.effect(() => ctx.jobs.attachController('media-core'), 'media:jobs-controller')

  // ③ 注册类：每个注册一个 effect，register* 自身返回 disposer 即可被 Effect 持有
  ctx.effect(() => registerTools(ctx, { registry, assets, queue, ledgers }), 'media:tools')
  ctx.effect(() => registerCardKind(ctx, { assets }), 'media:card')            // actionCards.register
  ctx.effect(() => registerProjection(ctx), 'media:projection')                // sessionProjections.register
  ctx.effect(() => registerMediaRoute(ctx, { assets }), 'media:route')         // webServer.register（206 自发 + owner 自校验，§10.1）
  ctx.effect(() => registerSkill(ctx), 'media:skill')                          // skills.registerProvider
  ctx.effect(() => registerPromptSection(ctx, { registry }), 'media:prompt')   // 文本必须稳定（风险 11）
  ctx.effect(() => mountFleet(ctx, { registry, egress }), 'media:fleet')       // mcp-manager 范式
  ctx.effect(() => reconcileRunsOnBoot(ctx, { ledgers }), 'media:reconcile')   // 重启找回 externalId，未知态 → orphan_suspect
}
```

**`ctx.jobs` 的两条硬规矩（Spike A 的验收项，也是安全线）**

真实签名（本轮按源码复核，dsh-jobs `index.d.ts:60-147`）：`start` / `list` / `get` / `read` / `kill` / `wait` / `remove` 全是 **`JobRegistry`（即 `ctx.jobs`）上的方法**，`attachController(name: string): () => void` 也在同一个 Service 上——**不存在 `controller.start(...)` 这种对象**。

```js
// 1) 扩 kind：官方路径是 declaration merging + 自实现 JobSpec；kind 兼作 id 前缀 <kind>-<short-uuid>
declare module '@deepseek-ai/dsh-jobs' { interface JobKindMap { media: MediaJobSpec } }
//    JobRegistry 是 abstract Service：一个 context 仅一个实现、不可替换 —— 别想着再注册一个 registry

// 2) 提交作业：直接打在 ctx.jobs 上；owner 必须显式赋值
const jobId = ctx.jobs.start({                 // → `<kind>-<short-uuid>`，同步返回
  kind:  'media',
  label: `${provider}:${recipe}@${rev} ${kind}`,
  owner: sessionId,                            // ★★ 省略＝unowned job：任何 caller 都能 list/get/read/kill（index.d.ts:74-117）
  toolCall,                                    // 进持久生命周期记录
  outputLimitBytes: 64 * 1024,                 // 只约束模型面，不影响观察者
  run(job) {                                   // 必须**同步**返回 hooks；抛错则什么都不注册
    job.append(`submitting → ${endpoint}`)
    const done = runWorker(job, { provider, task })       // 释放资源后才 resolve（不是"跑完"就 resolve）
    return { done,
             cancel: (reason) => { hardCancelProvider(); markRunCancelling(reason) } }  // 同步、幂等、最终 settle done
  },
})
```

- **先 `attachController('media-core')` 再 `start`**：`start` 在"没有 attached controller 覆盖该 spec 的 owner"时**直接拒绝**（`index.d.ts:44-50,140-146`；注册所在 context 的 scope 决定它服务哪些 owner），M0 第一天就会撞上；该拒绝要归成可执行错误 `NO_CONTROLLER`（"core 未加载或被禁用"）。控制器注册要放在 `apply` 早期并**由 Effect 持有 disposer**（重复名字彼此独立，别靠重名去"覆盖"）。
- **`owner` 一律显式设置**：实现里加断言 —— `start` 的 spy 观察到 `owner === undefined` 就抛，单测覆盖；`media_job` 的 `read/wait/kill` 全部把调用方 `caller` 传给 `ctx.jobs`，由它按 owner 围栏；越权回 403 并写 `media_stats.acl_denied`（与 §10.1 同一套纪律）。unowned job 是"任何人可取消别人跑了 8 分钟的视频"的默认开关，属**安全缺陷不是便利**。
- **owner 的 live Agent 析构会 cancel 并 await `done`（settle `cause:'teardown'`，`types.d.ts:173-183`）**：我们不接受"会话一关就把远端 ComfyUI 任务丢成孤儿"，所以 `cancel` 必须同步发起远端取消、`done` 要等远端真的释放资源；远端取消失败 → 标 `orphan_suspect`，由下次 boot 的 reconcile 重试（§6.1）。
- 其余签名（`list(caller?)` 只看 caller-owned + unowned、`read/kill/wait` 都会校验 foreign job）以当轮 `cordis_inspect` + `.d.ts` 为准；上例中 `runWorker` 是我们自己的函数，`MediaJobSpec` 是声明合并出来的类型。

**七个必做校验（每次提交前自查）**

1. 卸载即清理：所有注册在 `ctx.effect` / `agent.ctx.effect` 内，且自己留一份 disposer；
2. 投影 `apply()` 纯同步、不关心的事件**返回同一引用**、schema 变更就 `stateVersion++`；
3. 工具返回有界（摘要 + id），细节走 `media_asset{describe}` / `media_job{read}`；
4. **配额 / 出网 / 删模型 / 起服务** = 先 `ctx.approval`，且在工具描述里前置可见；出网只有 egress 唯一出口一条路；
5. 系统提示词段带能力矩阵版本号，实测连续 10 轮文本零变化（否则就是在往会话里灌 system 消息）；
6. 插件页显示：中英 `meta.title/description`、自有图标、（可选）单图 `DETAIL.md`；
7. Client 只用 `--dsw-alias-*` token 与自有控件，不 `require` 宿主包、不塞 iframe。

**M0 的实际交付 ＝ §23.3 的三个 spike + 两份记录（覆盖原"provider + 面板"承诺）**

| # | 交付 | 通过判据（可执行） | 不过怎么办 |
|---|---|---|---|
| **Spike A** 作业面 | `attachController` + `start({kind:'media', owner:<显式 sessionId>})` 跑通一条 owner 长跑作业 | 起一条 ≥5 min 的 fake 长跑：id 形如 `media-<short-uuid>`；**不 attach 时同 owner 的 `start` 被拒**（记录拒绝形态）→ attach 后放行；owner Agent 析构后进终态并 await producers（`cause:'teardown'`）；`kill` 路径 `cause:'kill'`；**另起一条无 owner 的 job 实测"任何 caller 可见可控"确实成立**，据此确认 owner 校验必须我们自己做 | 长跑分支不写 provider；`media_generate` 只做同步直取（§23.1-Q8）；`kind:'media'` 被白名单拒 → 退 `kind:'bash'` + `label:'media:<provider>:<runId>'`，UI 侧自己筛 |
| **Spike B** 出网面 | worker 完成"带鉴权头的 multipart 上传 + 二进制下载 + 中途取消 + 掉线重放"（fixture server，**不依赖公网**） | 2 MB multipart 服务端 sha256 与本地一致；`Authorization`/`X-Trace` 服务端收到原值，而 **core 日志 + worker stderr（含 spill）grep 注入的 canary 命中 0 次**；8 MB 下载三项对账；传输中 cancel → 3 s 内服务端观察到 aborted 且 run 落 `cancelled`；`kill -9` worker → 2 个心跳周期内 `WORKER_LOST` + 重启 + 从 `media_runs` 重放且 `idemKey` 命中（**提交次数不增加**） | 云端 provider 全部延后，M0 只做本地 fake（§23.1-Q7）；stdio 背压扛不住 → worker 自绑 `127.0.0.1` 随机端口 + 一次性 token（并新增"端口被抢/泄漏"检查项） |
| **Spike C** 验收环境取证 | `m0_env_attest.mjs` 产出 `attest.json`（**落盘实名 `tools/accept/out/attest.<endpoint 转义>.json`**，`--out` 可改；现存 `attest.http_127_0_0_1_8188.json` 与 `attest.http_100_100_140_75_8188.json`，后者 `verdict:ACCEPT_REAL_COMFYUI`）+ **拒绝假环境的自检**（实测 `--endpoint http://127.0.0.1:8188` → **exit 1 + `REJECT_FAKE_COMFYUI`**） | `attest.json` 记 `comfyui_version` / `devices[]`(vram_total, vram_free) / `nvidia-smi` 结论 / `/api/jobs` 支持位 / **Manager 族判定（`GET /manager/version` 的版本串，如 `V3.44`；`/api/manager/version` 为镜像）** / `getlist?mode=cache` 可达性与降级路径 / **`manager_config.ini` 的 `security_level`·`network_mode`·`db_mode`·`allow_git_url_install`·`allow_pip_install`（2026-12-03 起并入 attest：危险度只由它决定，§13-3）** / `manager_requirements.txt` 与 `pip show comfyui-manager` 的存在性（决定 V3/V4 族，§13-2）/ **`comfy_commit` + 自定义节点版本集合**；断言 `!/-fake$/i.test(version) && !/FAKE/.test(deviceName) && nvidia_smi_ok && (api_jobs_ok \|\| (queue_ok && interrupt_ok))`；**本机 :8188 必须被判 `REJECT_FAKE_COMFYUI` 且 exit≠0**（判不出假服务＝脚本失败），**且不提供 `--allow-fake` 开关** | M1 的 fleet / Manager 协商 / 显存准入三条验收**全部标"未验"**，禁止用假服务补绿（§23.1-Q2、阻塞项 B1） |
| **记录一** `media_runs` | 外部运行账本 + boot reconcile（§6.1） | `kill -9` 后重启，run 的 `externalId` / `state` 与 kill 前一致；未知态落 `orphan_suspect` 并在下次 boot 重试远端取消 | **不进 M1**：丢 `prompt_id` ＝ 远端孤儿任务白占 GPU |
| **记录二** `media_stats` | append-only 事件流（global 计数器**先推进再 put** + 零填充 seq + 只 put）+ `agg` 派生 | seq 单调、字典序＝写入序；并发写 200 条无覆盖；**崩溃注入只留空洞、不留重复**；spy 断言 `events` 表零 `update/delete/deleteMany`；`Σevents == agg`；能算出 §17.2 三个指标的原始分母；导出 CSV 列名词表机检**无结算类字段名** | 指标与审计全部标"不可信"，§17.2 不判达标 |

> 下面这段"闭环脚本"在 M0 重定义后属 **Spike 全过之后的 M1 预演 checklist**，作为验收件保留复用，不再是 M0 的过线条件。

**M1 预演脚本（人工跑一遍即算过）**

```
新会话 →「画一张赛博朋克风格的猫，16:9，两张变体」
  ✓ 工具行出现缩略图与进度；完成后资产卡出现（sha256 前 8 位 + 尺寸 + 用了哪个 provider/model）
  ✓ agent 自评后自动 reroll 一次，**会话配额余量**在面板可见（物理量口径，不出现"花费/余额"）
  ✓ 我点卡片「采用」→ 副本落到工作区 renders/，并出现在交付文件里（缺标识/缺许可 → 按钮置灰并说明原因，§23.1-Q11）
  ✓ media_service{action:"list"} 与右栏 Services 页数据一致（同方法两调用者）
  ✓ 关掉 provider 行 → 该能力从提示词与工具面消失，且会话重放不报错
```

---

## 21. 需要你拍板的 6 件事（讨论清单）

> **状态更新（2026-12-03）**：Q1–Q6 连同评审新增的 Q7–Q11 已全部拍板，决议见 §23.1；本节保留为议题沿革。

| # | 问题 | 选项与我的倾向 |
|---|---|---|
| Q1 | **中枢归属**：DSH 插件做编排中枢，还是继续让 MusicBox 的 Node 侧当中枢？ | (a) DSH 插件做中枢，MusicBox 退成场景 bundle + App；(b) 插件只做 provider/UI；(c) 抽 `media-core` 共用库。**我倾向 (a)，但先做 (b) 的最小版**：M0/M1 不碰 MusicBox，M2 再定 |
| Q2 | **第一个 provider 选谁**：M0 用云端图像（最快闭环，但需要 API key 且**可能产生第三方费用**——本项目无结算主体，不进账本，只在确认票提示，§23.5）还是本机 ComfyUI（无外部依赖，但 M0 就会撞上 GPU/节点缺失）？ | 我倾向云端图像做 M0、ComfyUI 做 M1；若你希望"全程零云端"，则 M0 改成"fake provider + ComfyUI"，代价是 M0 从 1 周变 2 周 |
| Q3 | **`/free` 权限**：单卡机器上，插件允不允许卸载别人的模型？（风险 14） | 我倾向 `observationOnly` 默认开、独占机才放开、抢占必审批 |
| Q4 | **场景 bundle 的边界**是否接受"四件套限制"（preset+skill+prompt+卡片字段，禁止代码）？ | 这是不复演"三套实现"的唯一硬约束；若不接受，场景化就会重新长成第二个 App |
| Q5 | **资产库位置**：`$DSH_HOME/media`（可重建、跨会话共享）+ workspace 只放交付副本 —— 认可吗？还是产物默认直接进 workspace？ | 我倾向前者（与"会话日志是唯一真相、其余皆派生缓存"一致），但产品上"东西在哪"要一眼看得见 |
| Q6 | **是否现在就把 TongYi-Lite 的端侧 harness 退役时间表定下来**？（否则会出现两套 harness 长期并存） | 我倾向先立"端侧只做感知 provider + 执行器"的目标态，等 M4 前再动它 |

---

## 22. 事实来源

- 运行时实时 inspect：`Runtime.getVersion = 0.2.3-alpha.2`；Host Service 目录（含 `attachments / actionCards / jobs / sessionProjections / storage / webServer / workflowEngine / tools / systemPrompt / commands / credentials / approval / userQuestions / subprocess / terminals / schedule / mcpManager / skills`）；`actionCards`、`jobs`、`storage`、`sessionProjections`、`workflowEngine` 的完整契约。
- 技能包文档：`dsh-doc/references/{plugin-development,host-plugin,ui-plugin,practices,tool-design,user-actions,configuration,compositions,composition-reference,plugin-details,packages}.md`。
- 官方包 README（范式来源）：`@deepseek-ai/dsh-mcp-manager`（fleet + `${credential:REF}` + status/restart/probe/watch）、`@deepseek-ai/dsh-experimental-speech-to-text-sensevoice`（模型准备/校验/多 origin/空闲释放/受管子进程）。
- 本仓库既有实现范式：`plugin/dsh-device-manager/`（零依赖本地 bundle、系统提示词稳定性设计、面板与工具双入口）。
- **服务工作流端接口事实清单**（2026-12-03，逐条源码/官方文档取证，含证据等级 [S]/[D]/[M] 与 URL）：[plugin/.research/fact-sheet-comfyui-unsloth.md](../.research/fact-sheet-comfyui-unsloth.md)；原始取证件同目录（`comfy_server.py`、`comfy_execution.py`、`comfy_cli_args.py`、`manager_openapi*.yaml`、`unsloth_studio_start.md`、`fal_queue.md`、`tgi_readme.md`、`a1111_api_real.py`、`ollama_api.md`）。
- 三个既有项目（TongYi-Lite / MusicBox / X-Theater）的仓库调研：见 §2 补充件（另附）。
- **真机取证件（2026-12-03，`[S]` 级，机器可读，含探针命令与原始响应片段）**：`docs/attest/geekpro-2026-12-03.json`（B1 真验收环境）、`docs/attest/manager-before.json`（装 Manager 前的现场快照：进程、`custom_nodes`、8188 监听归属）、`docs/attest/manager-geekpro-2026-12-03.json`（B2：路由逐条状态码 + `config.ini` 档位 + `Security-Level` 头差分实验 + 回滚纪律）、`docs/attest/unsloth-openapi-2026-12-03.json`（B3：OpenAPI 3.1.0 / 605 paths、train/export/auth schema 子集、监听与健康判据）、`docs/attest/unsloth-geekpro-2026-12-03.json`（同日勘查）。**凡本文标 `[S]` 的真机结论都应能在这些文件里对上；对不上的按（未验证）处理。**
- **实现级设计与任务拆分**（接口签名、IPC 帧表、两本账 schema、任务表与验收脚本清单）：[design-implementation.md](design-implementation.md)；其 §7 偏差清单已在本轮逐条对齐，处理结果见 §23.6-三。**术语以该文档 §0 与本方案 §23.2 的口径为准**（`gpuMs` / `vramMs` / `vramPeakMiB` / `wallMs` / `queueWaitMs`、`media_runs` / `media_stats` / `media_quota`、egress 唯一出口）。

---

## 23. 已拍板决议与评审整改（2026-12-03）

评审过程与逐条证据见 `docs/review-2026-12-03.md`（6 位评审人 + 主席交叉复核）。以下为**规范条款**：与本节冲突的正文段落，以本节为准；未逐段回填的条目列在 §23.4。

### 23.1 决议 Q1–Q11

| # | 决议 | 影响的正文 |
|---|---|---|
| Q1 | 中枢在 **DSH 插件**，不迁入 MusicBox；MusicBox 的队列语义（幂等键/租约/心跳/退款/parent chain）作为抄写源 | §1、§14 |
| Q2 | 首个 provider = **云端图像**，但**前置 spike 不过则不写 provider**；禁止用本机 :8188（实测为 `0.46.0-fake` 假服务）作 M0/M1 验收环境 | §18、§20 |
| Q3 | **永久禁止主动 `/free` / kill**；抢占显存需人工审批；`observationOnly` 判定收在 **core 的唯一出口**（HTTP + subprocess 两处都收），provider 不得持有绕过路径 | §12、§12.4、§16、风险 14 |
| Q4 | 场景包只允许 preset + skill + prompt 包 + 卡片/导出模板；**禁止注册工具与路由** | §14 |
| Q5 | 资产库落宿主 `storageDomain` 建域，内容寻址落 workspace 外的固定根目录；**必须支持真删除** | §6、§13 |
| Q6 | TongYi-Lite **不设退役时限**，改为"能力对齐即冻结"：图像/音乐/评审回环三项在 DSH 侧跑通后停止在其上加功能 | §14 |
| Q7 | provider 出网 = **自带受控 worker 进程**（复用 `subprocess`），不向宿主提新 HTTP surface；SSE、multipart、二进制流式落盘全在 worker 内 | §7、§4 |
| Q8 | 同步型后端进契约，走**直取型支路**：`externalId` 可缺省、`cancel` 可选、core 超时兜底 | §7 |
| Q9 | 开工前出**确认票**（预计 `gpuMs` + `queueWaitMs` + 可取消）；配额触顶即挂起并出**三选一**（继续等 / 降分辨率 / 换量化档）；**禁止静默降级，禁止静默换后端**（换后端＝换模型＝换交付风格）。见 §23.5 | §11 |
| Q10 | 真人素材：显式 consent + visibility + uploads **72h TTL** + 真删除；ACE-Step `/ref` 声纹必须登记进 manifest | §3.3、§6 |
| Q11 | `publish` **fail-closed**：缺标识 / 缺许可 / 未授权 → 拒发并说明原因；盖章由 core 在落库时完成，卡片发布按钮同校验 | §5、§6、§16 |

### 23.2 取消词表与资源口径统一（消除"两处各写一遍"漂移）

- 取消词表全篇统一为 **`soft`（保存已完成部分）| `hard`（丢弃）**；正文其余写法（`save|hard`）作废。provider 需在 `capabilities` 里声明支持哪档，不支持则 core 只按 `hard` 处理并在 UI 说明。
- 资源口径**唯一使用物理量，单位统一毫秒 / MiB**：`gpuMs` / `vramMs` / `vramPeakMiB` / `wallMs` / `queueWaitMs`（**原写作 `gpuSeconds` / `vramSeconds` / `wallSeconds` / `queueWaitSeconds`，本轮与设计文档 §0 统一为 ms 命名，避免同一术语两套写法**）。**本项目是开源自托管项目，不存在计费主体**，`costHint`、`spendUsdCent` 一类结算字段作废；云端 provider 若第三方收费，只在确认票上以「可能产生第三方费用」提示，不进账本（§23.5）。
- `budget` 明确为**每会话**语义并改名 **`quota`**，配置项从插件级 Config 移到会话级状态（由 **`media_quota`** 域持有；原写 `media_budget` 作废）。
- 夜间档与幂等：窗口外**不出队但必须保留同一 `idem_key` 的原 job 记录**，禁止 agent 重试造成重复入队；领单时租约按时长档授予（长活任务不得沿用 10 min 租约）。

### 23.3 M0 重定义：三个 spike + 两本账（覆盖 §18 M0 交付行）

M0 不再承诺"provider + 面板"，改为**先证伪三件事、建两本账**；任一 spike 不过即不进 M1：

1. **Spike A｜作业面**：实测扩 `JobKindMap`（当前仅 `bash`）+ `attachController`，跑通一条 owner 长跑作业；同时验证 owner 的 Agent 析构即取消并等待该 job 的语义可否被我们接受（`types.d.ts:177-183`）。
2. **Spike B｜出网面**：provider worker 完成一次带鉴权头的 multipart 上传 + 二进制下载 + 中途取消（Q7 的落地证明）。
3. **Spike C｜验收环境**：起真 ComfyUI + Manager（或在外部真机验收并记录 `comfy_commit` 与自定义节点版本），杜绝在假服务上给自己判绿。
4. **记录一｜外部运行记录 `media_runs`**（正确性必需，非商业）：持 `externalId` / 状态 / 取消态 / 重试链 / 用量观测，**重启可恢复**（`ctx.jobs` 是进程内 bash 作业，不能当账本）。丢 `prompt_id` 的后果不是「多花钱」，是**远端任务变孤儿、继续白占 GPU**。
5. **记录二｜用量统计 `media_stats`**：append-only 事件流 → 派生统计（按 provider / 配方 / 场景包聚合 `gpuMs`、`vramMs`、`vramPeakMiB`、排队等待、重跑率、失败 taxonomy 分布）。**默认只落本地**，遥测默认关闭且需显式开启；可导出 JSON/CSV 给社区看板。可覆写 KV 不合格（它同时承担可复现取证职责）。**追加是靠约定实现的**（global 计数器**先推进再 put** + 零填充 seq + 只 put 新 key），因为 `KvTable` 没有 append 原语——崩溃只留空洞不留重复，详见 §6.1。

### 23.4 逐段回填台账（原"尚未回填"清单；2026-12-03 第二轮已全部落进正文）

> 本轮把下列 10 条逐段回填进正文，本表转为**索引**保留（含被本轮更正的原表述）。仍有三项外部阻塞，见 §23.6。

| 待办（原文） | 回填位置 | 本轮结论 / 更正 |
|---|---|---|
| §6：补 `media_jobs` / `media_audit` 两域 + `consent/visibility/TTL` + 必填矩阵与生产者 | §6 域表、§6.1、§6.2、§6.3 | 正式名 **`media_runs` / `media_stats`**（`media_jobs` / `media_audit` 为旧称，全篇作废）。**`ctx.storageDomain` 无 append 原语、`update` 要求 key 已存在** ⇒ append-only 是约定：global 计数器**先推进再 put** + 零填充 seq + 只 put 新 key + `layout:'per-record'` + `domain/changed` 增量；崩溃**只留空洞不留重复**；并发安全依赖 domain 单写者与单写链。consent/visibility/ttlMs 落在 `compliance` 内（与设计文档 §2.7 同一套字段名），真删除四条动作见 §6.2 |
| §10 L417："webServer peer 鉴权"（原写 PrincipalMap 只有 `owner` 一档） | §10 媒体 URL 行、§10.1、§19-8 | **该表述作废**：真实是 `WebAuthPolicy='anonymous'\|'required'\|'deny'` + 按请求 selector + `webserver/authorize` bail 钩子（身份 PeerScope，deny 返 401/403/503）。**但"仅 owner 可用"仍必须 handler 内自校验**，不许指望 auth 档位。Range/206 **由插件自发** `206` + `Content-Range`（`WebResourceRoute.resource` 返 Fetch `Response`，宿主 `writeHead` 原样透传）；`WebRoute.handler` 的裸 `ServerResponse` 形态与设计文档 §2.8 存在分歧 → **（未验证），M1 前置实测**，不过则退化为"只支持整取 + UI 预加载" |
| §11：×1.2 in-flight 语义、"退款"诚实表述、taxonomy 三类 | §11 | 挂起**只拦出队与新提交**，**in-flight 跑完当前 job**、不 hard cancel ⇒ **真实峰值 = 1.2× 配额 + 一个最大 job**（要写进确认票）。"配额归还"＝`media_quota` 自家记录回退，**外部无退款**，重跑再计一次配额。taxonomy 补 `RATE_LIMIT` / `MANAGER_DENIED` / `PROXY_TLS`（并与设计文档 M0-06 的 `EGRESS_DENIED` / `NO_CONTROLLER` 对齐）。夜间档保留同一 `idem_key` 原记录、禁止重试重复入队；租约按 `short/long/train` 三档授予 |
| §12.4：准入两态 + `compute-apps` 归因 + reserve→submit 竞态锁 | §12.4 | 独占机＝**强制准入** / 共享机＝**悲观预留 + 熔断**（ComfyUI 零鉴权 ⇒ 共享机上准入实质是自我克制）；`nvidia-smi` NVML 本机实测失败 → 四级降级 + `admission:'unobserved'`（**且本机 :8188 假服务的显存数不可用**）；grant 状态机 + 悲观扣减 + `submitting` 串行 + TTL；归因用 `--query-compute-apps` 与自家 PID 对账，对不上标 `holder:'foreign'` |
| §3.9：`requires` 补 `comfyCommit` + 自定义节点版本集合 | §3.9 代码块 + 纪律第 4 条 | 动机＝开源自托管的**可复现**（§23.5-1），不是防事故；`customNodeVersions` 与 `comfyCommit` 由 `probe()` 实测回写，探不到只能记 `null` 并标（未验证）。**不另立新 code**：三重锁任一不符都归 `RECIPE_DRIFT`，用 `nextAction` 区分"图漂移/节点版本漂移"（与设计文档 M1-01 一致）；核心节点与自定义节点分列 |
| §13：Manager 安装审批可行性（原标"**未决，不得当既定事实**"） | §13、§12.1 安全行、§19-4、§23.6 | **原被"无出处"驳回的评审主张，本轮源码复核后成立**：① `--enable-manager` **默认关**（`comfy_cli_args.py:162` `action="store_true"`；`comfy_server.py:79-80,291-292` 仅在 `args.enable_manager` 时 import + 挂 middleware）⇒ 未开启时全部 Manager 路由不可用；② `Security-Level` 头只是 openapi 规范声明（v4 6 处 / main 13 处 `security:[{securityLevel:[]}]`），**服务端是否读取无证据** ⇒ 降为**尽力而为**，有文档背书的只有 `config.ini security_level`；③ 协商顺序**先 `/v2/…` 再裸路径**（v4 27 条全在 `/v2/`，`getlist`/`externalmodel` 只在 main）；④ `install_model` 仅定义 400/403 且**无响应体** ⇒ **白名单与格式校验必须在插件侧本地做**，不得依赖 403 回真因。**⚠ 同日第三轮真机实测后：① 与 ④ 复核为真；② 与 ③ 已被推翻**——② 从"未验证/尽力而为"改为**确证服务端不读该头**（故 §7.1 的该 descriptor 已删、"照发一份无害"作废）；③ 从"先 `/v2/…` 再裸路径"改为**先 `GET /manager/version` 拿版本再选族**（真机裸路径 V3.44 全通、`/v2/*` 恒 404，族取决于 pip 包 vs custom_nodes 装法）；另**新增一条**：`getlist`/`getmappings` 不带 `?mode=` 直接 500。逐条见 §23.9-一 |
| §7.1：`authorization.registerFlow` / custom 降级 / 429 与 webhook | §7.1 第 2、6、7 条；§4 与 §20 inject 清单 | `authorization`（+`subprocess`）已进两处 inject 清单；`type:'custom'` 三级探测 + `listModels(){supported:false,reason}`（**不许回空数组冒充"没有模型"**）；429 → provider 维度单飞退避；webhook（fal `?fal_webhook`、Replicate）**默认关闭回落轮询**，仅在自有可外部访问路由 + 一次性 token + 只写状态 + 签名校验四条齐备时才开 |
| §8/§15：`kind` 枚举补 `asr` / `vision-eval` / `dataset` | §3.2（单一事实源）、§8 kind 分类表、§15 | 端侧感知活（产物是文本/分数）与 `dataset`（有版本、带样本级 consent 的集合，走引用计数）不再伪装成生成；M0 只注册前五种，后三类 M4 由 provider 带来 |
| §17：三个目标值的分子/分母与采集点 | §17.2 | `actionCards` 契约只有 `record` / `act` ⇒ **卡片曝光时间插件自埋**（`card_shown` / `card_act` 进 `media_stats`）；三项指标唯一数据源是 `media_stats`（`media_runs` 只答当前态）；样本 <50 不判达标 |
| §12.2：Unsloth `start` 请求体与 stop 语义 | §12.2、§19-7、§18 M4 | 全部按 [S]/[D] 分级：官方 15 端点 [S]、除 `/api/auth/*`+`/api/health` 外全需 JWT [S]；`stop` **无 save/cancel 参数记载** [D]；`start` 请求体与导出 REST **未取到证据**，导出只有 CLI `cli.py export` 与 UI [S] ⇒ **不做"契约冻结"，改为 M4 前置真机抓包 Spike U**，GGUF 导出按 CLI 实现。**⚠ 本行后半段已被同日第三轮真机实测推翻（原文保留备查，逐条见 §23.9-二）**：实况 **605 paths**（不是 15 端点）、`stop{expected_job_id, save 默认 true}`、导出 REST 齐备 ⇒ GGUF 主干改 REST、`cli.py` 降兜底；**当时"按 [D] 分级 + 前置 Spike U 再定"的处理方式本身是对的**（没取证就不冻结），Spike U 现缩为"真机跑通一次小训练"补运行时行为 |

### 23.5 开源定位下的「账本」语义（资源视角）

**定位声明**：本项目是**开源、自托管、无计费主体**的项目。全篇出现的「账本」一律指**事实记录**，不含结算、扣费、退款、账单语义。护栏要防的不是「烧钱」，而是**把共用的机器搞挂**与**白跑重耗电**。

| 作废的商业语义 | 替换为 | 落点 |
|---|---|---|
| 成本 / 花费 / `costHint` / `spendUsdCent` | `gpuMs`、`vramMs`、`vramPeakMiB`、`wallMs`、`queueWaitMs` | §6、§7、§11、§17 |
| 预算（钱） | **配额**：会话/主机级 `gpuMs` 上限、显存峰值上限、并发数、日重跑次数（`media_quota`） | §11、Config |
| 预算触顶 1.2× 暂停 | **配额触顶 1.2× 挂起 + 三选一**（继续等 / 降分辨率 / 换量化档） | §11、§16 |
| 失败退款 | **配额归还**（自家记录回退，外部无退款一说） | §11 |
| 报价 | **预计 `gpuMs` + 预计 `queueWaitMs`**；云端另加「可能产生第三方费用」提示 | §5、§16、确认票 |
| 成本占比 | **GPU 时长构成**（哪个 provider / 配方 / 场景包吃掉多少） | §17、deck |
| 付费意愿 | **复用价值 / 留存**（同一产物被再次使用或改版的频次） | 用户与场景 |
| 审计追责 | **可复现取证 + 用量画像**（社区互信的基础） | §17、`media_stats` |

**开源反而加强的四件事**（不是放松，是收紧）：

1. **可复现是一等公民**：产物必须带 `recipe sha16` + `comfyCommit` + 自定义节点版本集合 + 模型 `sha256`，否则别人在他机复现不出来——这也是 §3.9 补 `comfyCommit` 的真正动机。
2. **许可与授权更严**：社区权重许可参差（非商用 / 禁止再分发 / 需署名），`publish` 前的许可闸门与数据集 consent 比商用项目更容易踩雷，`licenseCleared` 保持 fail-closed。
3. **零必须云依赖**：本地 provider 必须能独立完成一条完整链路，云端是可选插件；任何「没网就跑不了」的路径视为缺陷。
4. **治理走 PR 不走商务**：场景包与配方经 PR + CI 校验（含 `media_stats` 的用量回归），而非商务审批；配额是防误用的护栏，不是权限体系。

### 23.6 核验结果与遗留阻塞（2026-12-03 第二轮：源码 / 类型定义 / 实机复核）

**一、六项核验结论（均已在正文落地，逐条标证据来源）**

| # | 结论 | 证据 | 落点 |
|---|---|---|---|
| 1 | **ComfyUI-Manager**：`Security-Level` 仅在 openapi 以 `apiKey / in:header` 声明并逐操作挂 `security:[{securityLevel:[]}]`（v4 **6 处**、main **13 处**）＝规范层 **[S]**；**服务端是否真读该头未取到证据＝[D]**；有文档背书的只有 `config.ini` 的 `security_level`（`strong\|normal\|normal-\|weak`）。`--enable-manager` 是 `action="store_true"` ⇒ **默认关**，核心仅在 `args.enable_manager` 时 import Manager 并挂 middleware。v4 openapi 的 **27 条路由全部 `/v2/…`**，无裸 `/manager/version`、无 `getlist` / `externalmodel`；main 才是 `/manager/…` + `/customnode/getlist` + `/externalmodel/getlist`。`install_model` 只定义 **400/403 且无响应体**，错误里没有真因。**⚠ 本行标 ✗ 的两处已被 2026-12-03 真机实测推翻（不是静默改掉，原文保留在此备查）**：✗ "`Security-Level` 头服务端是否读取未验证" → 实测**服务端不读**（源码 0 命中 + 差分实验状态码一致）；✗ "协商必须先用 `/v2/…`、v4 全在 `/v2`" → 真机（custom_nodes 装法）是**裸路径全通、`/v2/*` 恒 404**，`/v2` 只在 pip 包 `comfyui_manager==4.2.2` 里注册。另**新发现**：`getlist`/`getmappings` 不带 `?mode=` 直接 500。逐条见 §23.9-一 | `comfy_cli_args.py:162,321-323`、`comfy_server.py:79-80,291-292`、`manager_openapi*.yaml`；**推翻部分**：`docs/attest/manager-geekpro-2026-12-03.json`、`docs/attest/manager-before.json` | §13、§12.1 安全行、§19-4、§11 `MANAGER_DENIED`、§23.9-一 |
| 2 | **`ctx.jobs`**：`JobKindMap` 现仅 `bash`；官方扩展＝declaration merging 扩 `JobKindMap` + 自实现 `JobSpec`（**`JobRegistry` 是 abstract Service，一个 context 仅一个实现、不可替换**）；kind 兼作 id 前缀 `<kind>-<short-uuid>`；`start` 在无 attached controller 覆盖该 owner 时**拒绝**；**`owner` 省略＝unowned job，任何 caller 可见可控**；owner 的 live Agent 析构会 cancel 并 await job（`cause:'teardown'`） | dsh-jobs `view.d.ts:22-30,55,65`、`types.d.ts:173-183,233-237`、`index.d.ts:44-50,60-72,140-146` | §20（骨架 + 两条硬规矩）、§19-1、§6.1、§11 租约/teardown |
| 3 | **`webServer`**：Range/206 非内建但**可实现**——`WebResourceRoute.resource` 返回 Fetch `Response`，宿主 `writeHead(response.status, headers)` **原样透传**，可自返 `206` + `Content-Range`；`WebRoute.handler` 拿裸 `ServerResponse` 更自由。鉴权**不止 owner 一档**：`WebAuthPolicy='anonymous'\|'required'\|'deny'` + 按请求 selector + `webserver/authorize` bail 钩子，身份是 **PeerScope**（deny 返 401/403/503） | dsh-host-webserver `lib/types/index.d.ts:4-5,48,79-101,105-129` | §10.1、§19-8 |
| 4 | **`storageDomain`**：真实 API 是 `ctx.storageDomain`（亦可 `ctx.storage.domain`）上的 `DomainFacility`——`defineDomain({name,version,layout,global?,tables})` → `await open(spec)` → `domain.table(k).put/get/entries/keys/size/delete/deleteMany/update`；**无 append 原语**、`update` 要求 key 已存在 ⇒ append-only 是**约定不是能力**（global 存 counter **先推进再 put** + 零填充 seq + 只 put 新 key + `layout:'per-record'` + `domain/changed` 增量），并发安全依赖 domain 单写者/单写链 | dsh-storage-domain `types/index.d.ts:20-29,52-90`、`spec.d.ts:31-68`、`domain.d.ts:37-95,101-122` | §6 域表、§6.1 |
| 5 | **本机 `:8188` 确认是假 ComfyUI**：`comfyui_version=0.46.0-fake`、`os=Windows`（本机是 Linux）、device `RTX 5060 Ti (FAKE)`；`/api/jobs`、`/manager/version`、`/v2/manager/version`、`/customnode/getlist`、`/externalmodel/getlist` **全 404**；`/system_stats`、`/object_info` 200；`nvidia-smi` → `Failed to initialize NVML: Unknown Error` | 2026-12-03 实时探测 | §12.4（假数据不可用作准入 + NVML 降级）、§18（反作弊门禁）、§23.1-Q2 |
| 6 | **Unsloth Studio**：官方 **15 端点**，训练面＝`POST /api/train/start\|stop\|reset` + `GET /api/train/status\|metrics\|stream`(SSE)，除 `/api/auth/*`、`/api/health` 外**全需 JWT** [S]；`/api/train/stop` **无 save/cancel 参数记载** [D]；`/api/train/start` 请求体与导出 REST 端点**未取到证据**，导出只有 CLI `cli.py export` 与 UI [S]。**⚠ 本行三处已被 2026-12-03 真机实测推翻（原文保留备查）**：✗ "官方 15 端点" → 实况 **605 paths / OpenAPI 3.1.0 / v2026.11.4**；✗ "`stop` 无 save 参数" → `TrainingStopRequest{expected_job_id 必填, save 默认 true}`，**默认落盘**；✗ "导出只有 CLI、REST 无端点" → `/api/export/export/{lora,merged,gguf,diffusion-lora,base}` 齐备。**成立的部分**：鉴权面（train/export 全 `HTTPBearer`，无 token → `401 {"detail":"Not authenticated"}`，只有 `/api/health`、`/openapi.json` 免鉴权）。**`GET /api/train/stream` 未收录 →（未验证）** | 官方 API 表 + `.research/unsloth_studio_start.md`；**推翻部分**：`docs/attest/unsloth-openapi-2026-12-03.json` | §12.2、§19-7、§18 M4（Spike U 已缩为"真机跑通一次"）、§23.9-二 |

**二、主席驳回、本轮被复核推翻的两处**（评审报告 §4 的"驳回"结论按此更正，不要再照原结论改）

1. **「`--enable-manager` 默认关」被以"无出处"驳回 → 成立**：`comfy_cli_args.py:162` 为 `action="store_true"`（321-323 才置真），`comfy_server.py:79-80,291-292` 仅在 `args.enable_manager` 为真时 import + 挂 middleware。**未显式开启时全部 Manager 路由不可用**，"靠 Manager 做安装审批"这条设计的门槛因此比原稿写的硬得多。
2. **「webServer 鉴权只有 `owner` 一档」被接受进正文与评审报告 → 不成立**：实际是 `WebAuthPolicy` 三档 + 按请求 selector + `webserver/authorize` 钩子（PeerScope 身份）。**但结论方向不变**：档位齐 ≠ 免校验，"仅 owner 可用"仍须 handler 内自校验（§10.1）——推翻的是理由，不是那条纪律。
3. **（2026-12-03 真机追加）评审报告 §4-2「Manager 安装链路三个前提」那条驳回，本轮被真机实测**部分**推翻**：主席当时以"评审人未给出处、与事实底稿 A3 `[S: openapi]` 冲突"驳回，而真机 + 源码判定 **`Security-Level` 头服务端根本不读** ⇒ **评审人"该头不生效"的主张成立、主席的驳回不成立**（`--enable-manager` 默认关那条早已由源码复核成立，`install_model` 403 无响应体也复核为真）。**注意方法论**：openapi 里的 `securitySchemes` 声明**不是**服务端会执行它的证据——规范声明只能证明"规范这么说"，这条已经写进 §13-3 与 §7.1 第 2 条。评审报告侧已同步补注（`docs/review-2026-12-03.md` §4-2）。

**三、与设计文档 §7 偏差清单的对齐结果（采纳 4 条 + 部分采纳 1 条 + 驳回 0 条）**

| 偏差 | 处理 | 落点 |
|---|---|---|
| 1. §12.1"空闲 `POST /free`"与 Q3 冲突 | **采纳** | §12 fleet `idleTimeoutMs` 注释、§12.1 显存行、§12.4 互斥组与释放策略：`idleTimeoutMs` 只回收自有常驻进程，跨族卸载别人的模型走审批，插件永不主动 `/free`；`/queue{delete}` 需 egress 审批例外 |
| 2. §10"peer 鉴权"表述删除、Range/206 与 `ServerResponse` 标（未验证） | **部分采纳** | "peer 鉴权"表述按 §10.1 改写（采纳）。**（未验证）标注只加在 `WebRoute.handler` 的裸 `ServerResponse` 形态上**（设计文档 §2.8 与本轮 inspect 渲染不一致）；`WebResourceRoute.resource → Fetch Response → writeHead 透传` 那条**保留为可实现**——两者证据通道不同（`.d.ts` 的类型语义 vs cordis RPC 描述符渲染），后者不足以推翻前者，但也不足以证实，故 M1 前置实测 + 不过则退化为整取（§10.1、§19-8） |
| 3. §11/§16 遗留的 `budget/spendUsdCent/costHint/退款` → `quota` + 物理量 | **采纳** | §5、§7（`costHint` 换 `vramProfile`）、§10 Settings/Composer、§11、§16 三行、§17、§20 Config 与校验清单、§23.2、§23.5；单位统一 `ms / MiB`；账本字段词表机检禁结算类名 |
| 4. §12.2 Stop&Save/Cancel 降级为（未验证），M4 验收不得引用 | **采纳** | §12.2（[D] 分级 + Spike U 前置）、§19-7、§18 M4（"以实测记录验收，文档不作为验收依据"）；`soft/hard` 词表统一（§7.1、§23.2） |
| 5. §8/§15 `kind` 补 `asr\|vision-eval\|dataset` | **采纳** | §3.2（单一事实源）、§8 kind 分类表（含"为何分开"）、§15；注册节奏与设计文档 §2.1 对齐（M0 只注册前五种） |

**四、三个阻塞项（本轮 2026-12-03 第二轮无法回填，需外部条件）**

> **状态更新（2026-12-03 第三轮，真机实测）**：**B2、B3 已解除**（逐条结论与证据见 §23.9），下表两行按原文保留并在行首标注 ✅ 与更正后的动作；**B1 只剩"真机跑一张最小图"这半条**（GeekPro `:8188` 现已是真 ComfyUI **且已带 `--enable-manager` 装好 Manager**，B1 要求的"真 ComfyUI + Manager + NVML 可用"三个条件全满足），**B4 未动**。

| # | 阻塞 | 缺什么 | 影响与纪律 |
|---|---|---|---|
| **B1** | **M1 验收机（DGX 现状，2026-12-05 更新）** | ~~本机 :8188 是假服务且 `nvidia-smi` NVML 失败~~ **DGX 本机 `:8188` 已起真 ComfyUI**（PID 827074，v0.45.0，GB10 统一内存 130593890304 B，`m0_env_attest.mjs --endpoint http://127.0.0.1:8188` 实测 `ACCEPT_REAL_COMFYUI`、`/api/jobs` 200）。**剩余缺口**：① ComfyUI-Manager 未安装（`--enable-manager` 当前 no-op，Manager 族判定真机验证缺）；② 真实出图被用户 vLLM 占卡阻塞（GPU util 91–96%，未得授权不得动）。判据语义不变：`m0_env_attest.mjs` 不提供 `--allow-fake`，反作弊的"拒绝假环境"覆盖由 `--fixture fake` 夹具条目承担（见 design-implementation.md M0-03 行） | M1 的 fleet / Manager 协商 / 显存准入三条验收中，**依赖真机出图的部分仍标"未验"**（被 vLLM 占卡阻塞）；`m0_env_attest.mjs` 对 DGX 本机已判 `ACCEPT_REAL_COMFYUI`（不再是"必须判拒"）；**脚本不提供 `--allow-fake`**，任何用假环境补绿的结果视为无效（§18、§20） |
| **B2** | **`Security-Level` 头语义无源码可证** —— **✅ 已解除（2026-12-03 真机 + 源码，§23.9-一）**：结论是**该头服务端不读**，差分实验（不带 / `strong` / `weak` × 两个声明 security 的 POST）状态码完全一致 | ~~Manager 实现代码不在本机可及范围~~ 已 clone `ltdrdata/ComfyUI-Manager`@`967de883` 并 `--enable-manager` 起在 GeekPro `:8188` 完成差分实验 | **安全边界不变且更硬**：既然对端不拦，安装链路的安全**只能**建立在**插件侧本地白名单 + 格式校验 + 未发出即拒**上（§13）；"服务端会拦"现在是**已被证伪**的假设，写进设计即错误。危险度改动路径＝停机改 `config.ini` 再重启。M1-07 仍 `MANAGER_DENIED`（理由改为 C3 的新理由，非"B2 未解"） |
| **B3** | **Unsloth `start` 请求体无文档** —— **✅ 已解除（2026-12-03 真机 `127.0.0.1:8889` 抓 `/openapi.json`，605 paths / OpenAPI 3.1.0，§23.9-二）**：`TrainingStartRequest` 82 字段（required `model_name/training_type/format_type`）、`TrainingStopRequest{expected_job_id, save=true}`、导出 REST 齐备、diffusion 训练链路坐实 | ~~真机抓包 Spike U~~ **契约层已到手**；**剩余（未验证）**：一次真训练的**运行时行为**——`start` 响应体（openapi 是空 schema）里 `start_request_id`/`job_id` 从哪读、`stop{save:true}` 是否真落 `checkpoint-*`、日志流关闭事件、`pending→accepted` 的实际时序 → **M4-00 由"抓包"缩为"跑通一次小训练"**并产出 `docs/notes/unsloth-train-body.md` | M4 的 provider-unsloth **可以按 REST 写契约**（字段名取自 openapi，见 §12.2），但**验收只引用 M4-00 的实测记录**；拿不到实测就把生命周期退回"文件系统 + CLI"，GGUF 退回 `cli.py export`（§12.2、§18 M4、设计文档 M4-02/03） |

> **纪律复述**（本轮唯一目的）：凡是"我假设宿主/第三方有某个能力"的条款，要么带 `[S]` 级证据与文件行号，要么带 **（未验证）** 并挂一个 spike；两者都没有的，从正文删掉而不是留着猜。

**五、与设计文档的交叉引用（避免两份文档各说各话）**

| 本方案 | 设计文档对应节 / 任务 | 一致性说明 |
|---|---|---|
| §12.4 显存/算力准入（两态、grant 状态机、四级降级、归因） | **§2.9** 准入签名；任务 **M1-08** | 签名以设计文档为准，语义（含"观测不可用不得猜数"）两侧一致；数字一律 attest 回填（本方案 §12.4 已把 37 G / 15.8 G / 96.8% 全标（未验证）） |
| §11 配额护栏（×1.2 in-flight、配额归还、租约档位、`media_quota`） | **§2.10** 配额护栏；任务 **M1-10** | **v1 租约收两档 `short`/`long`**（`train` 枚举保留不实现）与 §18.1-C2 一致；夜间档调度按 M1-10 明确延后 |
| §17.2 三指标与卡片曝光自埋 | 任务 **M0-13**（事件自埋 + 三口径）、**M1-12**（曝光口径实测） | **`card_shown` / `card_act` 由 Client 上报、core 经 Host 方法落 `media_stats`**（Client 不直写 `storageDomain`，本方案 §10 端侧边界条款同源）；M1-12 通过前不得出现"≤25 s 达成率"字样 |
| §13 Manager 写操作 | 任务 **M1-07**（写操作 + 越白名单未发出即拒） | **v1 按 §18.1-C3 只保留只读 + 手工命令**，M1-07 待 B2 解除后启用；两侧都禁止把 403 当诊断来源 |
| §6.1 / §23.3 两本账、§7 egress、§18 反作弊门禁 | 设计文档 §2.6 / §2.4+§2.8 / §3.2（`m0_env_attest.mjs`、`attest.json`） | 术语与判据同表同词（`gpuMs`/`vramMs`/`vramPeakMiB`、seq 先推进再 put、canary 零命中、不提供 `--allow-fake`） |
| §20 `ctx.jobs` 骨架 | 设计文档 **§2.5**（作业面合法用法）＋ **§3.1**（Spike A 判据与退路） | 两侧均按真实签名：`attachController(name: string): () => void`、`start(spec)` 在 `JobRegistry`（＝`ctx.jobs`）上、Effect **无 `.map`**（本轮已按 `dsh-jobs index.d.ts:60-147` 与 cordis `fiber.d.ts:54-75,183-185` 统一，官方 `dsh-mcp-manager` 的 `const dispose = ctx.effect(...)` 为范式） |

### 23.7 真验收环境已落实（2026-12-03 实测，B1 解除）

`Liang-GeekPro`（Windows，Tailscale `100.100.140.75`）`:8188` 为**真 ComfyUI**：`comfyui_version 0.46.0`、`os win32`、设备 `NVIDIA GeForce RTX 5060 Ti : cudaMallocAsync`、`/api/jobs` 返回真实 job 列表、`/queue` 与 `/object_info` 正常。**M0-03 的正确判据由此分两头**：本机 `:8188` 必须判 `REJECT_FAKE_COMFYUI`（它是照 GeekPro 模样写的 mock：报 `os=Windows`、设备名带 `(FAKE)`），M1 的验收目标改为 `http://100.100.140.75:8188` 并判 `ACCEPT_REAL_COMFYUI`，证据见 `docs/attest/geekpro-2026-12-03.json`。

三条随之而来的修正：① **96.8% 是错的**，真机分母 15.93 GiB ⇒ LTX 峰值占 **99.2%**，16 G 卡不是"贴顶"是**几乎没有余量**，准入与降档策略按这个数重估；② 观测到 `vram_free` 仅 1.46 GiB（有外来占用），坐实共享机归因不是可选功能；③ 真机上 Manager 路由**仍全 404**（未加 `--enable-manager`），故 **B2 未解除**、C3「Manager 写操作 v1 只读」维持，另该实例零鉴权且跨机可达，已触发 §12.1 的 fleet 拒绝条件。**（本句的"未解除"状态已过期：同日第三轮把 Manager 装上并带 `--enable-manager` 重启后完成了差分实验，B2 已解除、结论见 §23.9-一；"零鉴权 + 跨机可达"这一条复核后**仍然成立**，fleet 拒绝条件不解除。）**

### 23.8 GeekPro 实测补充（2026-12-03 第二轮，SSH 免密勘查）

`nvidia-smi` 在 GeekPro 正常（**只有本机 `gx10-85f3` NVML 掉线**）：`total 16311 MiB / used 13738 MiB / free 2313 MiB`、驱动 610.60，与 ComfyUI `/system_stats` 的 15.93 GiB 对得上。据此修正三处设计前提：

1. **Windows 拿不到逐进程显存**：`nvidia-smi --query-compute-apps` 的 `used_memory` 在 Windows 返回 `[N/A]`。所以 §12.4 的归因只能做到 **PID → 进程名 + 总量差值**，未知部分必须记 `unobserved`，**禁止把没归因的量折算成我方占用**。当前卡上的外来图形进程是 `SodaMusic.exe` 与 `dwm.exe`——共享机归因是刚需，不是完备性装饰。
2. **归因实现有坑（实测踩到）**：`git -C <节点目录> rev-parse HEAD` 会**向上穿透父仓库**，`custom_nodes\__pycache__` 返回了 ComfyUI 自己的 commit。写 `attest.json` 前必须先判该目录有没有自己的 `.git`，否则会把 ComfyUI 的 commit 记成节点版本。
3. **「8 个引擎端口」是清单不是实况**：当前只有 `:8188`（真 ComfyUI，`E:\ComfyUI\main.py --listen 0.0.0.0 --port 8188 --preview-method none`，`comfy_commit a20552b5…`，frontend 1.59.10，节点仅 `ComfyUI-GGUF@9ecc3c4`）与 `:8190`（真 ACE-Step，`{"service":"w-m-acestep","version":"1.0.0"}`，绑 `--host 100.100.140.75`）在跑；`8090/8191/8390/8391/8395/9880` 均未监听。fleet 的 `probe()` 必须容忍"配置里存在但未监听"，别把它当故障刷红。

**Manager 路由 404 的真因是「没装」**（`custom_nodes` 无 `ComfyUI-Manager`、`pip show comfyui-manager` 为空），不是"装了没开 flag"。因此 **B2 仍未解除**，解除动作是：clone Manager → `--enable-manager` 重启 → 验 `/v2/manager/version` 与 `Security-Level` 头实际语义。该动作会改动用户正在使用的机器并重启服务，本轮**有意未执行**（且当时 `used 13738/16311 MiB`，也不是做生成基线的好时机）。

> **本段已被同日第三轮执行，状态更新（不改原文，供追溯）**：诊断"真因是没装"**成立**；上面列的解除动作**已全部做完**（clone `ltdrdata/ComfyUI-Manager`@`967de883…` → `--enable-manager` 重启 → 逐条验路由与该头）。**但当时预期的验法本身就写错了**——"验 `/v2/manager/version`"永远只能得到 404（`/v2` 只在 pip 包 V4 里注册），"验 `Security-Level` 头"的答案是"服务端不读"。实测结论与证据见 §23.9-一。**回滚纪律**：`/system_stats` 全程 200，未触发回滚；三个用于脱离 SSH 的计划任务已删除，现场留证在 `E:\ComfyUI\.dsh-attest\`（`before.json` 的副本已收进 `docs/attest/manager-before.json`）。

### 23.9 真机解封记录（2026-12-03，第三轮：GeekPro 真机 + 源码）

**取证环境与纪律**：`Liang-GeekPro`（Windows，Tailscale `100.100.140.75`）。ComfyUI `0.46.0` / `comfy_commit a20552b5e…` / frontend 1.59.10；Studio `2026.11.4`。操作通道 `ssh(jianz) + PowerShell EncodedCommand`，HTTP 侧从 `gx10-85f3` 发起，Studio 走 `ssh -L 18889:127.0.0.1:8889`。**纪律**：只做只读探测 + 零副作用请求；Manager 侧只发注定在校验阶段/入队前抛错的 body（空 body、指向不存在的 model），**未 install / 未 delete 任何节点或模型、未碰 `/queue` 的写语义**；Studio 侧**未发起任何训练或导出**、**未试任何口令**、**未读用户凭据文件 `E:\Unsloth\api-key.json`**；ACE-Step（uvicorn `:8190`, PID 11848）全程未动。证据文件：`docs/attest/manager-geekpro-2026-12-03.json`、`docs/attest/manager-before.json`、`docs/attest/unsloth-openapi-2026-12-03.json`（B3）＋ 既有的 `docs/attest/geekpro-2026-12-03.json`（B1）。

#### 一、ComfyUI-Manager（**B2 解除**）

1. **安装形态决定路由族**（`[S]`）：`git clone https://github.com/ltdrdata/ComfyUI-Manager.git E:\ComfyUI\custom_nodes\ComfyUI-Manager`，commit `967de883db87b4da4be310b90b654d4f573adda7` / `main`（该仓现由 Comfy-Org 维护）；`python -m pip show comfyui-manager comfyui_manager` → `Package(s) not found`；ComfyUI 自带 `E:\ComfyUI\manager_requirements.txt` 内容**只有一行** `comfyui_manager==4.2.2`（0.46 期望的正是那个 pip 包 V4）。⇒ **两套族（裸路径 V3 / `/v2` V4）取决于"怎么装的"，不取决于分支名**；`--enable-manager` 只打开 ComfyUI 侧集成，HTTP 路由由 custom node 自己注册，**不装 pip 包也能全量工作**（日志照打 pip 提示，路由照样 200）。拉起命令：`E:\ComfyUI\venv\Scripts\python.exe E:\ComfyUI\main.py --listen 0.0.0.0 --port 8188 --preview-method none --enable-manager`（停机时按 PID `28688`/`4548` 一起停——前者是 uv trampoline、后者才是实际监听的 base python，**不按进程名批量杀**）。
2. **活的前缀是裸路径（V3.44）**（`[S]`）：`GET /manager/version` → `V3.44`；`/customnode/*`、`/externalmodel/*`、`/snapshot/*`、`/comfyui_manager/*`、`/manager/queue/status`（+ `/manager/db_mode`、`/manager/notice`、`/manager/policy/component`、`/manager/preview_method`、`/manager/channel_url_list`）全 200；**`/v2/*` 全 404**（`/v2/manager/version`、`/v2/manager/queue/status`、`/v2/customnode/installed`、`/v2/comfyui_manager/comfyui_versions`、`/v2/manager/db_mode`、`/v2/manager/is_legacy_manager_ui` 逐个验过）。ComfyUI 另把整套再挂一份 **`/api` 前缀**（`/api/manager/version` 200）。→ **推翻原"先 `/v2/…` 再裸路径"的协商顺序**（§13-2、§19-4、§18 M1 行、§20 Spike C、设计文档 §3.3 均已改为"先 `GET /manager/version` 拿版本再选族"）：本机 `/v2` 恒 404，按原顺序**每轮白烧一次往返**。
3. **不带 `mode` 会 500 的坑**（`[S]`）：`GET /customnode/getlist`、`/externalmodel/getlist`、`/customnode/getmappings` 裸调 **500**（源码 `request.rel_url.query["mode"]` 是硬下标 → `KeyError: 'mode'`）；带 `?mode=cache` 才 200（`/customnode/getlist?mode=cache`、`/externalmodel/getlist?mode=cache`、`/customnode/getmappings?mode=cache`、`/snapshot/getlist?mode=cache` 全 200）。`mode=latest` 在 `raw.githubusercontent` 不通时返回**空 `node_packs`**（该机到 GitHub raw 不稳定，日志有 `ClientConnectorError: 指定的网络名不再可用`）。→ provider **默认必须带 `?mode=cache`**，并**允许降级 `GET /customnode/installed`**（200、轻量、含 `ver/cnr_id/aux_id/enabled`）；**不把 `getlist` 当硬依赖**。
4. **`Security-Level` 头服务端不读**（`[S]`，三重证据）：① 全仓 `findstr /S /I "Security-Level" E:\ComfyUI\custom_nodes\ComfyUI-Manager\*.py` → **0 命中**；② `glob/manager_server.py:127 def is_allowed_security_level(level)` 只读 `core.get_config()['security_level']`，`:36-42` 原文「security_level is read once at ComfyUI startup … STOP ComfyUI, edit config.ini, then start it again」，合法取值与默认值在 `glob/manager_core.py:2099,2178`（`('normal','strong','normal-','weak')` / `'normal'`）；③ 差分实验：对 `POST /manager/queue/install_model`（非白名单 `.safetensors`）与 `POST /manager/queue/uninstall`（`{}`，在任何入队前抛 `KeyError`）各发**不带 / `Security-Level: strong` / `Security-Level: weak`** 三份相同 body，**六个响应状态码完全一致**。⇒ openapi 的 `securitySchemes.securityLevel` 是 **spec 装饰**（main 13 处 / v4 6 处），**没有对应中间件**。→ **§7.1 已删除 `{ type:'header', name:'Security-Level', credential }` 这条 descriptor**；危险度由 `E:\ComfyUI\user\__manager\config.ini` 决定，该机实测 `security_level=normal`、`network_mode=public`、`db_mode=cache`、`channel_url=https://raw.githubusercontent.com/ltdrdata/ComfyUI-Manager/main`、`allow_git_url_install=False`、`allow_pip_install=False`、`allow_flagged_nodepack_install=False`、`update_policy=stable-comfyui`、`component_policy=workflow`、`model_download_by_agent=false`；**改 `security_level` / `allow_git_url_install` / `allow_pip_install` 都要停机改文件再重启**（后两个还额外要求 loopback `--listen`，**未验证**）。**白名单与格式校验仍留在插件侧本地做**（这条不变）。
5. **零鉴权未解决**：`:8188` 仍是 `--listen 0.0.0.0`、无任何鉴权层 ⇒ **§12.1 的 fleet 拒绝条件继续成立，不写成已解决**。

#### 二、Unsloth Studio（**B3 解除**，`127.0.0.1:8889`，OpenAPI 3.1.0 / 605 paths）

1. **实况比官方表大两个数量级**：`GET /openapi.json` 1,213,872 B、`title=Unsloth UI Backend`、`version=2026.11.4`、**605 paths**（`/api/openapi.json` → 404）；`GET /api/health` → `status:healthy`、`service:'Unsloth UI Backend'`、`chat_only:true`、`desktop_protocol_version:1`、`desktop_manageability_version:2`、`supports_desktop_auth:true`、`supports_desktop_backend_ownership:true`、`studio_root_id:27f6563c…`、`native_path_leases_supported:false`、`hf_endpoint:'https://hf-mirror.com'`、`hub_proxy:'/api/hub/proxy/dbf2ddcca850'`、`hardware_detecting/deferred:true`。→ 官方"15 端点"表（§19-7 原引）作废，`GET /api/train/stream` **未在实况中收录（未验证）**。
2. **被推翻的旧结论（明确标注，不静默改掉）**：~~"`/api/train/start` 请求体未取到证据（[D]）"~~、~~"`/api/train/stop` 无 save/cancel 参数记载（[D]），Stop&Save 只有 UI 有"~~、~~"导出没有 REST 端点（[S]），GGUF 只能 `cli.py export`"~~ —— 三条**均已被真机实测推翻**，落点见 §12.2、§19-7、§18 M4 行与设计文档 §2.2/§5/§6.1/M4-02/M4-03。
3. **训练面（`[S]`）**：`POST /api/train/start` JSON **82 字段**，required 仅 `model_name` / `training_type`（枚举**三个字面值**：`LoRA/QLoRA`、`Full Finetuning`、`Continued Pretraining`）/ `format_type`；默认 `load_in_4bit=true, max_seq_length=2048, num_epochs=1, learning_rate="2e-4"（字符串）, batch_size=1, save_steps=100, optim="adamw_8bit", lr_scheduler_type="linear", use_lora=true, lora_r=16, lora_alpha=16, packing=true, train_on_completions=true, random_seed=3407, finetune_vision_layers=false, offload_layers=0（`'auto'|0..1024`）`。**异步握手**：`start_request_id` 配套 `GET /api/train/start-requests/{id}`（→ `{start_request_id, job_id, state:'pending'|'accepted'|'rejected', message, error?, error_code?}`）+ `POST .../acknowledge` + `POST .../cancel`。**`POST /api/train/stop` body `{expected_job_id 必填, save 默认 true}`** ⇒ **默认落盘存 checkpoint**，取消要显式 `save:false`，且 `save:true` 要**等 save 完才回收显存**；`POST /api/train/reset` **body 可省**（`TrainingResetRequest?`，可带 `expected_job_id`）。
4. **导出面（`[S]`）**：`POST /api/export/export/{lora,merged,gguf,diffusion-lora,base}` + `GET /api/export/{status,logs,logs/stream,decision-info,moe-info,llm-compressor-probe}` + `POST /api/export/{load-checkpoint,cancel,cleanup,convert/q4nx}`。`gguf.quantization_method` 默认 **`Q4_K_M`**（string 或 string[]）；`merged.format_type` 枚举 `16-bit (FP16)`(默认) | `4-bit (FP4)` | `FP8 (compressed-tensors)` | `NVFP4 (compressed-tensors)`；`diffusion-lora` 必填 `lora_id` + `save_directory`；四个导出体都必填 `save_directory`，`push_to_hub` 默认 `false`（**外发动作 → 审批**）。
5. **图像训练链路坐实（`[S]`，新增能力面）**：`POST /api/train/diffusion/dataset` 是 **multipart/form-data**，required `name` + `files[]`，可选 `create_only`（默认 `false`）；`POST /api/train/diffusion/start` **必填 `base_model`,`data_dir`,`output_dir`**（43 字段，默认 `resolution=1024, train_steps=500, lora_rank=16, base_precision='nf4'（`nf4|bf16|int8|fp8|mxfp8|auto`）, `cache_latents=true`）；`POST /api/train/diffusion/stop` **无必填 body**（`save` 默认 `true`，schema 描述明写"mirrors the LLM trainer's stop"）。
6. **鉴权（`[S]`）**：train/export 全 `HTTPBearer`（683 op 显式标注），无 token → **`401 {"detail":"Not authenticated"}`**；**只有 `/api/health` 与 `/openapi.json` 免鉴权**。token：`POST /api/auth/login {username,password}` → `access_token/refresh_token/token_type/must_change_password`（+`account_id?`，**用户名可复用，按 account_id 分区**）、`POST /api/auth/refresh`；长期 key：`POST /api/auth/api-keys {name, expires_in_days?}` → **`key` 只回显一次**，`DELETE /api/auth/api-keys/{key_id}` 吊销 ⇒ **插件应持长期 API key 而非 session token**。`GET /api/auth/status` → `{initialized:true, default_username:"unsloth", login_mode:"single", full_access:true, requires_password_change:false}`。
7. **可达态风险（`[S]`）**：Studio 除回环外**自己开了 LAN 监听 `192.168.1.211:8889`**（日志原文"anyone who reaches this machine can use Unsloth"），加源码里的 Cloudflare 隧道暴露路径 `cloudflare_tunnel.py:813` ⇒ **插件必须探测并警示可达态，不得静默接受 LAN/公网可达的训练端点**（§12.2、§16）。实测 `pid 18912` 绑 `127.0.0.1:8889` + `192.168.1.211:8889`；**Tailscale 地址上打不通**（8888 被同机另一服务占住，LAN access 想绑 `100.100.140.75:8888` 时 `WinError 10048` 静默跳过）。

#### 三、环境与运维事实（`[S]`，插件启动前必须自检；已写进 §16 表末行）

1. **`E:\Unsloth` 的 venv trampoline 已损坏（用户机器上既有的故障，非本次操作造成）**：`pyvenv.cfg` 的 `home=E:\Unsloth\uv-python\cpython-3.13-windows-x86_64-none` 指向**空目录** → `error: uv trampoline failed to spawn Python child process / entity not found (os error 2)`；官方 `E:\Unsloth\app\unsloth-studio.exe` 与 `Scripts\python.exe` 走同一条 trampoline，故一起失败。可用起法：`E:\Unsloth\uv-python\cpython-3.13.17-windows-x86_64-none\python.exe -X utf8 <shim> studio -p 8889`，env 置 `PYTHONPATH=E:\Unsloth\studio\unsloth_studio\Lib\site-packages`、`VIRTUAL_ENV=<同目录>`、`UNSLOTH_STUDIO_HOME=E:\Unsloth\studio`（**未改用户 venv/config**）。
2. **`Start-Process` 起的子进程会被 sshd 连带杀死**（180 s sleeper 实测：会话结束后 PID 消失；本机 `wmic` 已移除，不能用 `wmic process call create`）⇒ **要脱离 SSH 存活只能走计划任务**；而计划任务默认 CWD `C:\Windows\System32` 会让 `unsloth_cli` 直接拒跑（"Unsloth cannot run from C:\Windows\System32"）⇒ **必须显式设工作目录**（fleet 的 `launch.cwd` 不是可选项），且**任务用完即删**，防止 23:59 之类的时间二次拉起用户机器上的服务。
3. **Tailscale 地址打不通 Studio**（只绑回环 + LAN）⇒ 远程取证与远程接管必须 **SSH 端口转发**；fleet 探到"endpoint 是 Tailscale 地址 + 服务是 Studio"应直接判红并给转发命令。

#### 四、仍需真机再验一次（本轮**未**取证，一律标（未验证））

1. `POST /api/train/start` 的 **200 响应体**（openapi 是空 schema `{}`）里 `start_request_id` / `job_id` 从哪个字段读；`pending→accepted` 的实际时序与 `acknowledge` 是否必须客户端调用。
2. `stop{save:true}` **是否真写出 `checkpoint-*`**、save 完成前显存是否真的不释放、`soft` 落盘期间 `status` 的终态字段与日志流的关闭事件（＝**M4-00 由"抓包"缩为"跑通一次小训练"**）。
3. Studio **`GET /api/train/stream`（SSE）是否存在**（本轮 `key_paths` 未收录；导出侧 `logs/stream` 确实存在）。
4. Manager `allow_pip_install` / `allow_git_url_install` 在 **loopback `--listen`** 下的真实放开路径（本轮只读到默认 `False`，未做开启实验）。
5. `mode=latest` 在 GitHub raw **可达**时的完整清单形状（本轮只证到"不通时返回空 `node_packs`"）；以及 pip 装 V4 后 `/v2/*` 的实际形状（本机只有 custom_nodes 装法，**V4 那一族仍是纸面事实**）。
6. `/v1/fine_tuning/jobs`（OpenAI 兼容训练面）与 `/api/train/*` 的关系与语义（存在性已证，行为**未验证**）。
7. Studio `2026.11.4` 的 `chat_only:true` 与训练端点可用性的关系（health 报了该位，但未验证它是否影响训练）。
8. `m0_env_attest.mjs` 尚未在本机与 GeekPro **各跑一次**验证新加的 Manager / `config.ini` 断言（§20 Spike C 行已改，脚本落地后补跑）。
