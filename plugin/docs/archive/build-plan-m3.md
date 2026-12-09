# M3 视频 · 施工排期（规划稿 v0.2，2026-12-06）

> 📦 **已归档（2026-12-09 体检）**：M3 已完结（goal complete、strict pass=17），本文件只读存档。
> 进度真值见 `../build-tracking-2026-12-07.md`。

> 输入：`design-implementation.md` §3 任务表（M3-01…04、M2-05 的 storyboard 机制）、§5 阻塞项（B1/B4）、§6.1 裁剪、`dsh-multimodal-studio-plan.md` §11/§12.1/§12.3b/§18 M3 行、`docs/attest/gen-dgx-2026-12-05.json`、`docs/attest/ASSETS-NOTES-2026-12-04.md`、**2026-12-06 盘上实探**（见 §1）。
> 性质：**执行计划**，不改设计口径；与设计文档冲突处以设计文档为准，本文只排天、只写判据。
> 口径：只有**一个人**干活 ⇒ 每日最多两个任务，副任务一律是主任务的判据脚本或收尾件。凡未实测处标 **（未验证）**；预评估结论一律带 `source` 字段，**推断标 `inferred`、实测标 `measured`，两者不许混**（§6.1 纪律）。
> **内存/量化约束（用户 2026-12-06，约束全计划）**：vLLM 必用（不动它，共存裁决在案）；系统内存已占 ~70G ⇒ **多模态预算 ~50G**；量化档位 **NVFP4 > int8 > fp8**，fp16/bf16 仅小模型可考虑，否则权重压垮流程。配方选型、`presets` 与 M3-04 吸附表全部受此条约束。
> 环境实名：本机 `gx10-85f3`（DGX Spark，GB10/121G 统一内存，aarch64，Ubuntu）；ComfyUI `:8188`（v0.45.0，commit `1e719279f565`，**2026-12-06 02:09 实探：未起，端口拒连**）；ACE-Step `:8900`（在听）；系统 ffmpeg 6.1.1（`/usr/bin/ffmpeg`，存在性已核，**可用性门禁未跑**）。GeekPro ＝ 备用机，**动用须用户明确授权**，本计划全程不打它的主意。

## 修订记录（不静默改，被推翻的旧结论就地标注）

| 版本 | 变更 | 依据 |
|---|---|---|
| v0.1（2026-12-06 凌晨） | 初稿：按"LTX-2.5 为唯一本地视频引擎、minimax h3 维持延后"排期 | §6.1 2026-12-04 裁决"minimax 全家桶本轮不装载" |
| **v0.2（2026-12-06，本版）** | **引擎改判：视频主＝minimax h3 全家桶（盘上已有）、辅＝LTX-2.5（盘上已有）；"h3 维持延后"与"LTX 为唯一引擎"两条作废**；Day 0 预评估改为"h3 真跑 + 对照基线"；**零下载、零 GeekPro 动作** | 用户 2026-12-06 裁决："wan改已有的minimaxh3全家桶啊"、"ltx2.5也是已有的"。注：§6.1"h3 不装载"的原语境是 **GeekPro 下载/部署**（"可在 GeekPro 下载/部署、可占 E 盘"）；DGX 盘上权重与核心节点**早已在位**（2026-12-04 资产盘点 + 2026-12-06 复核），本裁决在 DGX 语境下自然取代旧裁决，但 §6.1 原文不动，留档备查 |
| **v0.3（2026-12-06）** | **Day 0 预评估完成：Q1–Q5 全 PASS**——h3 fl2va 真跑 167.4 s 出镜（带原生音轨）、LTX-2.5 nvfp4 真跑 136.2 s 出镜、ffmpeg 四动作全过；**用户内存/量化约束入口径**（vLLM 必用、多模态预算 ~50G、NVFP4 > int8 > fp8、fp16/bf16 仅小模型）；实测落盘 `docs/attest/m3-feasibility-2026-12-06.json`，图脚本存档 `docs/attest/m3-day0-graphs/` | 用户 2026-12-06 批准（"1，day0。2认可"）+ 量化纪律消息；§2 节末附执行结果 |

---

## 0. 排期结论

| 项 | 值 |
|---|---|
| 前置 | **M0 全绿 + M1 全绿**（当前正在调测，含 M1-08 准入——M3-04 的直接依赖）+ M2 判据桶已注册；DGX ComfyUI 重新拉起且 `m0_env_attest.mjs` 判 `ACCEPT_REAL_COMFYUI`。**前置不满足只挡活体线，不挡预评估与离线判据件** |
| 总长 | **14 个工作日**（Day 1–13 排任务，Day 14 缓冲与冻结回归），≈ 3 周；另加 **Day 0 半天可行性预评估**（可立即开工，不依赖 M0/M1） |
| 任务规模 | 预评估 S（半天）＋ M3-01 拆 a/b 两段（L）＋ compose 管线（M）＋ M3-02（M）＋ M3-03（S）＋ M3-04（M）＋ skill/UI 对账（S）＋ `m3_video.mjs` 骨架与 M3 桶注册（S）≈ **13 人日**，与 13 天排期对齐 |
| 门禁 | **10 道（G0–G9）**，每道都是可执行命令 + exit code；**没有对应脚本的任务不许标完成**（M3 判据脚本 `tools/accept/m3_video.mjs` 至今不落盘 ⇒ 全部 M3 任务不得标完成） |
| 过线定义 | `node tools/accept/run_all.mjs --milestone M3 --no-net` 全绿 **且** 活体线（attest 前置 + h3 真出镜 + 15s 三分镜 MV 端到端）全绿 **且** M0/M1 回归不受影响；任一不满足 → 不进 M4 |
| 最可能滑期 | **Day 5–6（M3-01b 分镜父子链，L）** 与 **Day 10（compose 管线）**——前者依赖 M2 队列语义在调测中定型，后者依赖 ffmpeg 门禁真过。~~Day 0 若 h3 真跑不过则 M3-01 整体降级，是本计划最大的单点风险~~ **Day 0 已完成（2026-12-06）：h3/LTX 双真跑 PASS、ffmpeg 四动作全过，该单点风险解除**；实测数字见 `docs/attest/m3-feasibility-2026-12-06.json` |

## 1. 现状对账（2026-12-06 盘上实探 + 历史 attest，规划依据）

**引擎与权重（全部在盘，零下载）**：

| 件 | 位置 / 体量 | 状态 |
|---|---|---|
| **minimax h3 视频主**（`fl2va` int8-convrot） | `~/ComfyUI/models/diffusion_models/minimax_h3_fl2va_pruned_int8_convrot.safetensors` 20,970,379,616 B | 在盘；`models/unet/` 有同源 symlink；**vram_peak 无任何历史数据**（ASSETS-NOTES 2026-12-04 明记）→ Day 0 必须真跑升 `measured` |
| minimax h3 `ref2va`（参考生视频） | 同上目录 20,970,379,616 B | 在盘；分镜"主体一致性锚"的候选路径（ref2v + 首镜锚帧），Day 2 构图时定 |
| minimax h3 图像主（`image`） | 同上目录 20,979,314,802 B | 在盘；M3 不用它（图像线已用 qwen-image GGUF 实测），只在能力矩阵里如实登记 |
| minimax h3 TE | `text_encoders/qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors` 15,687,142,551 B | 在盘 |
| minimax h3 VAE | `vae/minimax_h3_video_vae_fp16`（5,207,808,496 B）+ `minimax_h3_audio_vae_fp32`（605,254,808 B） | 在盘；**audio VAE 在 ⇒ fl2va 原生带音轨**，compose 的 BGM 面因此有"原生音轨"与"ACE-Step 混音"两条路，Day 0 真跑时一并验证 |
| h3 turbo LoRA ×3 | `loras/`：fl2v turbo 8step / 4step@768p / ref2v turbo 4step（各 ~1.96 GB） | 在盘；进配方 `presets`（提速档），**不是默认档**（默认档保真优先，降档只降技术档位） |
| h3 latent upscaler | `latent_upscale_models/minimax_h3_latent_upscaler_3d_conv_v1_bf16` 690,592,992 B | 在盘；超分进 `presets`，不进默认链 |
| **核心节点在位** | `comfy_extras/nodes_minimax_h3.py`（40,817 B）+ `comfy/ldm/minimax/`（model/audio_vae/controlnet/latent_upscaler/sampling） | 已核（2026-12-06）；custom_nodes 只有 GGUF + LTXVideo ⇒ **minimax 路径 100% 来自 ComfyUI 核心，零第三方节点**（与 ASSETS-NOTES 判据五同结论）。节点集：`MiniMaxH3ImageToVideo / EmptyMiniMaxH3LatentAV / MiniMaxH3AddGuide / MiniMaxH3ContextWindows / MiniMaxH3LatentUpscaleWithModel / MiniMaxH3SigmaShift / MiniMaxH3FunControlNetApply / MiniMaxH3ImageConditioning / MiniMaxH3ReferenceToVideo / ModelMergeMiniMaxH3` |
| 历史成片证据 | `~/ComfyUI/output/musicbox_h3_fl2va_*.mp4`（MusicBox 时代，2026-11-24→29）+ 73 张 h3 图像 png | 在盘；**只能当"曾经跑过"的旁证，不当本次实测**（§3.10：旧 evidence 不迁移） |
| **LTX-2.5 辅** | `diffusion_models/ltx-2.5-22b-distilled-transformer-comfy-int8-convrot`（symlink → /mnt/models-ssd）+ `-nvfp4`（18,721,548,408 B）；`custom_nodes/ComfyUI-LTXVideo`（STG fix `ced6bad` 已装） | 在盘；2026-12-05 已实测：STGGuiderAdvanced 路径真出 17 帧 512×512 ~90 s（`gen-dgx-2026-12-05.json`） |
| 对照基线（§6.1 纪律要求） | qwen-image GGUF 路径 2026-12-05 DGX 实测：512² ~45 s（`gen-dgx-2026-12-05.json` 的 `qwen_image_default_graph`） | **h3 的数字必须与它同机对照**——"没有对照的数字对机器选型没用"（§6.1 原文）；GeekPro 侧 512² wallMs 59451 基线只作跨机参照，不进本计划判据 |

**已在盘上（M3 不用重做）**：

| 件 | 位置 | 状态 |
|---|---|---|
| `composition` 键（`durationMs/fps/shots/captions/aspect/…`） | `dsh-media-core/src/core/spec.mjs:16,105-110` | 已存在且有正反校验；§6.1"字段现在不扩"指 minimax 专有字段，**不是删这些键** |
| `RunRecord.parentRunId / chainRoot` | `dsh-media-core/src/ledgers/runs_ledger.mjs:40` | 字段已定义，**无编排消费者**——M3-01b 就是给它接上 |
| video 的 wallMs 默认（120 s） | `dsh-media-core/src/tools/index.mjs:514` | 已存在；租约档位（`long`）据此可领 |
| Range/206 纯函数 `computeRange` | `dsh-media-core/src/web-range.mjs`（M2-04 已注册判据） | 已落地；M3 只验**大视频文件**切片这一新形态，不重写 |
| storyboard 剧本 | `dsh-skill-media-studio/assets/storyboard/SKILL.md` | 已挂名；M2 桶里 `m0_core.mjs --case skill` 已注册"storyboard 缺位判红（M3-01 机制）" |
| 系统 ffmpeg | `/usr/bin/ffmpeg` 6.1.1-3ubuntu5+esm15 | 存在性已核；**"真编一段 wav→mp3 才算在"（B4 纪律）未跑**，属 G5 门禁内容 |
| ACE-Step :8900 | 在听（2026-12-06 实探） | compose 的 BGM 面可复用 M2 产物，不新起引擎 |

**缺口（M3 要补的）**：

1. `tools/accept/m3_video.mjs`（shots/frames/no-ffmpeg/pixel-cap-snap 四 case）——未落盘；
2. `run_all.mjs` 的 `SUITES.M3` 桶——未定义（当前只有 M0/M1/M2，传 M3 会 exit 2）；
3. 视频 provider 的 `compile`（**h3 主路径**：MiniMaxH3 节点集 API-format 图 + 三重锁；LTX 辅路径复用 M1 已验的 STG 构图）与 `artifacts`（帧序列/带音轨产物 → 可播 mp4 的收口）；
4. 分镜父子链编排（`chainRoot/parentRunId` 的消费者 + 单镜 reroll 不重跑全片）；
5. compose 管线（拼接 + BGM 混音/原生音轨取舍 + srt 字幕；缺 ffmpeg → `COMPOSE_NO_FFMPEG` 且产物数 0）；
6. 抽帧自评回环（ffmpeg 抽帧 → `saveImages` 成 image block 回灌——`ImageMediaType` 只认 png/jpeg/webp/gif，这是视频进评审回环的唯一通道，主方案 §3.6）；
7. **可播最小 mp4 fixture**——build-plan-m0 已记账"全目录 grep 无 `ftyp`/mp4 魔数"，M3 的离线判据件需要它（Day 1 用 ffmpeg 生成一枚最小合法 mp4 补进 `test-fixtures/`，同时闭合 M0-09 的欠账）。注意：`output/` 里的 `musicbox_h3_fl2va_*.mp4` 是**真实成片不是最小 fixture**，别拿它充数。

## 2. Day 0 · 可行性预评估（半天；§6.1 纪律，开工前置）

§6.1 纪律原文保留："预评估结论一律标 `source:'inferred'`，不许混进实测"。v0.2 的落点变化：**h3 权重已在 DGX 盘上，预评估从"能不能装下/下得起"变成"真跑一次升 measured"**。

| # | 问题 | 做法 | 产出 |
|---|---|---|---|
| Q1 | **h3 fl2va 真跑**：最小 API-format 图（`MiniMaxH3ImageToVideo`/`EmptyMiniMaxH3LatentAV` 路径，构图细节 Day 0 现场定）在 DGX 上的 `wallMs` / 显存峰值 / 产物 sha256 | 拉起 ComfyUI（**干净重启纪律：杀前 `ss -tlnp` 认准真实监听者，起后验端口**；vLLM 共存已有用户裁决）→ 先最小档（短时长/低分辨率）真跑一次，采观测（`/system_stats` + torch 侧口径，按 M1-08 四级降级，**测不到就标 `unobserved`，不猜数**）；跑不动则报 `infeasible`/`absent` + 首个真实报错原文，**严禁拿替身、低配降级或 `CACHE_REPLAY` 冒充通过**（§6.1 纪律原文适用于 DGX） | `docs/attest/m3-feasibility-<date>.json`，逐条 `source` |
| Q2 | **对照基线**：h3 数字 vs 同机 qwen-image（512² ~45 s，2026-12-05 实测）——"没有对照的数字对机器选型没用" | 同 attest 文件加 `comparison` 节 | 同上 |
| Q3 | **LTX-2.5 辅路径补测**：镜级（带时长 latent，非 17 帧 PNG 序列）各档 wallMs | 复用 2026-12-05 已验构图，补 1–2 档 | 同上 |
| Q4 | **ffmpeg 四动作**：wav→mp3（B4 门禁）/ concat / srt mux / 抽帧 | 现场跑四条命令（临时目录，跑完删） | 同上 `ffmpeg` 节 |
| Q5 | **fl2va 原生音轨验证**：audio VAE 在盘 ⇒ 产物是否自带可用音轨（决定 compose 的 BGM 路线取舍） | Q1 真跑的产物直接 ffprobe 验音轨 | 同上 |

**Q1 不过的退路**：M3-01 降级为"接口 + 离线回放判据"，活体断言保持红（与 M1 的 B1 退路同构）；**辅路径 LTX 顶上出镜**（它已实测出图），但**换主模型＝换交付风格，只能在确认票里供用户选，不许静默换**（§11 铁律）——本文默认"h3 主/LTX 辅"，主路塌了先报 `infeasible` 再谈改道。

### 2.1 Day 0 执行结果（2026-12-06 完成，Q1–Q5 全 PASS）

> 实测落盘：`docs/attest/m3-feasibility-2026-12-06.json`（逐条 `source:measured`）；构图脚本存档 `docs/attest/m3-day0-graphs/`；环境门禁 `tools/accept/out/attest.m3-day0.http_127_0_0_1_8188.json`（ACCEPT_REAL_COMFYUI，pass=9）。

| 问 | 结果 | 关键数字（全部 measured） |
|---|---|---|
| Q1 h3 真跑 | **PASS** | fl2va int8 + TE NVFP4 + turbo 8step LoRA，832×480×39 帧@24fps，4 步：**167.4 s**（官方日志计时）；Staged 权重合计 35.5G（TE 14956 + UNet 19995 + videoVAE 4965 + audioVAE 576 MB），async offload 流式装载；池峰值 114.7/121.6 GiB（含 vLLM 常驻）；产物 `h3_t2v_min_00001_.mp4`（sha256 `86a9179d…`，ftyp 合法）；0 warn/error |
| Q2 对照基线 | **已给** | 同机 qwen-image 512² 单图 ~45 s（2026-12-05 实测锚）；今日 h3 167.4 s / LTX 136.2 s——任务型不同，只作能力锚，不下速度结论 |
| Q3 LTX 镜级 | **PASS** | **nvfp4 UNet**（按量化纪律从模板默认 int8 切换）512×512×49 帧@24fps，9-sigma 单阶段：**136.2 s**；Staged 32.4G；池峰值 116.1 GiB；产物 `ltx25_t2v_nvfp4_min_00001_.mp4`（sha256 `8902584c…`）；仅 RandomNoise 命中确定性缓存，采样全真跑 |
| Q4 ffmpeg | **PASS** | 6.1.1 四动作全过：wav→mp3 / concat（4.02s）/ srt mux（mov_text）/ 抽帧（4 帧 == ceil 公式）；产物 sha256 留档；**B4 门禁成立** |
| Q5 原生音轨 | **PASS** | h3：aac 32kHz stereo 音画等长 ✓；LTX：aac 48kHz 1.93s（视频 2.04s，音轨略短 ~0.11s 如实记录）→ **compose 的 BGM 路线首选"逐镜原生 + 跨镜对齐"，ACE-Step 混音为备选** |

**量化纪律审计**（用户 2026-12-06 口径：NVFP4 > int8 > fp8，fp16/bf16 仅小模型）：h3 UNet=int8（盘上无 NVFP4 变体，已是最高档）✓、TE=NVFP4 ✓、audio VAE=fp32 0.6G 小模型 ✓、**video VAE=fp16 5.2G ✗ 偏差项**（模板原配 int8 版盘上缺失；实测在 50G 预算内成立，是否补下 int8 版省 ~2.6G 留用户裁决，非阻塞）；LTX UNet=NVFP4 ✓、TE=int8（盘上最高档）✓、VAE bf16 1.4G/0.35G 小模型 ✓。

**对后续排期的直接影响**：① Day 4 活体对账的 h3 构图以 Day 0 存档脚本为基线（`m3-day0-graphs/h3_graph.py`）；② M3-04 吸附表的 h3 档位依据有了第一组实测 wallMs（167.4 s @0.4MP/39 帧/4 步），但**激活峰值仍 unobserved**（NVML 掉线，单模型增量不可剥离）——准入按 M1-08 四级降级走 unobserved 口径；③ h3 训练范围 ~124–362 帧（节点文档，inferred），镜级默认时长定档（Day 2 构图）前补一次 124 帧跑验证范围内表现（已列 attest openQuestions）。

## 3. 任务分解与每日排期

依赖链（固定）：`Day 0` → `D1`（判据骨架）→ `D2-4`（M3-01a provider）→ `D5-6`（M3-01b 分镜链）→ `D7-8`（M3-02 抽帧自评）→ `D9`（M3-03 无 ffmpeg）→ `D10`（compose 管线）→ `D11`（M3-04 像素吸附）→ `D12`（skill/UI 对账）→ `D13`（冻结回归）→ `D14`（缓冲）。

**并行说明**：M0/M1 调测期间，**Day 0 与 D1 可立即开工**（预评估是本机探针，判据骨架不依赖 M0/M1 代码路径）；D2 起活体线必须等 M0/M1 门禁绿 + ComfyUI 重拉。

| Day | 任务（主＋副） | 交付物 | 跑哪条命令 | 什么算过 | 什么算不过 |
|---|---|---|---|---|---|
| 0（半天） | M3-00 预评估（主）＋ Q1–Q5 attest 落盘（副） | `docs/attest/m3-feasibility-<date>.json` | 手工真跑 + 记录 | Q1–Q5 都有结论；`inferred/measured` 逐条标；h3 有对照 | Q1 跑不动 → 走 §2 退路，**本日如实记红不掩盖** |
| 1 | ✅ **完成（2026-12-06，lane-a）**：`m3_video.mjs` 骨架＋`SUITES.M3` 注册（主）＋最小合法 mp4 fixture（副） | 五 case 骨架（shots/frames/no-ffmpeg/pixel-cap-snap/compose；未实现部分诚实 `skipped(no-video-provider)`，**不钉假 pass**）；`test-fixtures/media-fixtures/minimal-1s-64x64.mp4`（5446 B，ftyp 魔数＋ffprobe 可解码＋sha256 留档于同目录 manifest.json，闭合 M0-09 欠账）；`run_all.mjs` M3 桶可识别 | `node tools/accept/run_all.mjs --milestone M3 --no-net` | ✅ 实测 exit 0（桶被认出，不再 exit 2）；五案单跑全 exit 0；fixture 过 `ftyp` 与可解码校验；M2 桶回归与基线逐字一致（pass=15 fail=0 verdict:pass） | **偏差就地记录（2026-12-06 lane-a）**：① 按 lead 委托消息，no-ffmpeg 门径用本机假 ctx 真判（503＋产物数 0＋放水门反证），词表机检（chainRoot/parentRunId ∈ RUN_FIELDS、COMPOSE_NO_FFMPEG ∈ FAILURE_CODES）、fixture 合法性、抽帧等式（本机 ffmpeg 6.1.1 真抽 4 帧 == ceil(1000/250)）、取证溯源（Q1/Q3 measured wallMs、unobserved 不写 0）均真判为 pass ⇒ 本行原"骨架全 skipped（exit 非 0 是设计）"与 G1 同文作废——骨架里有 pass，但每条 pass 都对着真门/真取证，非空跑冒充；provider 依赖面全部诚实 skipped。② `--strict` 实测亦 exit 0（run_all 层 skipped 不计红，与 M2 t2m 现状一致；G9 的 strict 全绿等 Lane B 落地后 skipped 自然消失）。③ Lane B 登记 `provider-video` 槽前，显式 `--impl`（即使路径正确）因 unknown-slot ⇒ exit 2 config-error（contract.mjs fail-closed 现状，实测 --impl provider-video=/nope/x.mjs → exit 2）；未显式且未落地 ⇒ impl=ERROR 注记＋降级不崩。④ x264 跨版本非逐字节确定 ⇒ fixture sha256 仅留档 manifest，消费方不钉常量。⑤ `test-fixtures/README.md` 的夹具表不在 lane-a 领地未动，media-fixtures/ 行的登记留给 lead。 |
| 2–3 | M3-01a 视频 provider `compile`（主）＋ `--case contract`（副） | **h3 主路径**：MiniMaxH3 节点集镜级 API-format 图（fl2va 为默认构图；ref2va/upscale/turbo 进 `presets` 不进默认链）＋三重锁（`recipeSha16`+`comfyCommit`+`customNodeVersions`；**h3 全核心节点 ⇒ 自定义节点版本集合为空也如实记空，不记 null 冒充**；DGX 侧 V4 Manager 无 getlist 族 ⇒ comfyCommit 实测回写、customNodeVersions 按 M1-04 纪律）；`requires.nodes` 区分核心/自定义；LTX 辅路径复用 M1 已验构图 | `node tools/accept/m3_video.mjs --case contract` | compile 纯翻译零出网；`/object_info` 校验过；未声明键 `BAD_SPEC`；三重锁任一不符 `RECIPE_DRIFT` 且 `nextAction` 区分图漂移/节点版本漂移 | 任一红 → 不进下一天，停等修 ｜ **✅ compile 面完成（2026-12-06，lead）**：`--case contract` pass=11 fail=0（仅 /object_info 因 :8188 down 诚实 skipped）。修了 lane-b  adopted 版的 4 个 bug——① `bindingTarget` string 分支不 split `'nodeId.inputKey'`（width/fps/length 等全静默写不到、锁抓不到的会出错片）；② `floatBindingValue` 覆写值==attest 字面量时未写回原文（fps:24 被压成 24，破坏配方锁字节一致）；③ prompt/negative 只 `findInputNode('prompt')` 找不到 LTX 的 `text` 键 ⇒ BAD_SPEC 误杀（改走 ARG_BINDINGS）；④ provider 漏 `MODEL_LABEL` 单数导出 ⇒ 门面/验收装配链断。compile 纯翻译零出网 + 浮点保真（1.0/24.0 原样）+ LTX prompt 落 text 键均已判据化（contract.mjs/run_all note 有注）。**Day 4 活体对账仍待**（:8188 down，用户管理）。 |
| 4 | M3-01a 活体对账（主）＋ attest 回填（副） | 真机出一镜（h3 主路径单镜短视频）：`/api/jobs` 观测面、产物取回、`execution_cached` 判据（同 seed 重提重存**不得计为生成**，§3.10 纪律在视频侧同样生效） | `--case contract --live`（仅 ComfyUI 可达时；不可达诚实 skipped） | 镜级产物字节可解码、`lineage` 完整、`usage` 逐字段带 `source`、数字与 Day 0 attest 对得上 | 用回放冒充活体 → 判红（lead 2026-12-04 裁决同构） ｜ **✅ Day 4 活体对账完成（2026-12-06，lead）**：`--case contract --live` pass=16 fail=0（12 离线 + 4 活体）。用户授权起 :8188（B1 纪律，comfyCommit=1e719279… 与配方锁逐字一致）；真机出一镜 h3（prompt bf4cafd8，fresh seed 真新生成）：poll succeeded、gpuMs=57636(measured)、VRAM null 诚实、产物 h3_t2v_min_00004_.mp4 ffprobe 1.625s 可解码、cacheReplay=false、时长与 Day 0 1.625s 硬对齐。**活体对账抓出并修 2 个真 bug**：① provider `_guardRef` 声明未注入（findJob/cancel 走 guardExternal 即 DEPENDENCY_MISSING，离线案从没走过 poll 故潜到真机才炸）；② artifacts 读 `parsed.allCached` 但 parseHistory 返回字段是 `cacheReplay` ⇒ §3.10 缓存回放检测从未生效（seed=42 重提全 15 节点 execution_cached 却判 false）。**冷/热跑口径**：Day 0 167s 是冷跑（首载模型），本次 57s 是热跑（模型已在 VRAM）——wallMs 断言改"产物属性硬对齐 + 热跑＜冷跑"诚实口径，不拿热跑硬等冷跑值。seed 用 Date.now() 派生保证每次 --live 真烧 GPU 非缓存回放。 |
| 5–6 | M3-01b 分镜父子链（主）＋ `--case shots`（副） | 三分镜挂一个父作业（`chainRoot`/`parentRunId` 落 `media_runs`）；失败单镜 reroll 不重跑全片；**全程零 `ctx.workflowEngine` 调用**（路 B 已出 v1 但分镜走工具循环，§6.1）；跨镜一致性锚走 storyboard 剧本的"主体一致性锚"列（ref2va 或首镜锚帧条件化，Day 5 按 Day 0 实测定）；单镜 >8 s 拆镜由 skill 侧约束，编排侧只校验分镜表时长和 ±5% | `node tools/accept/m3_video.mjs --case shots` | 父作业状态由子镜折叠；单镜重试只产生该镜的新 run；grep 编排代码零 `workflowEngine` | 重试重跑全片 / 出现 workflowEngine 调用 → 判红 ｜ **✅ 编排面完成（2026-12-06，lead）**：`--case shots` pass=7 fail=0 skipped=0。**拓扑定案＝星形**（shot i>0 的 `parentRunId`=`chainRoot`=首镜），依本行"主体一致性锚走 ref2v+首镜锚帧"（line 37 ref2va 在盘）——锚定首镜 ⇒ 星形；`runs_ledger.shotChainTasks/shotReroll` 为 canonical（已加命名导出供判据直接 import），provider 的 `shotChainFields`（线性链）降级为 compileShots 槽位预览、JSDoc 已标注分歧勿当落账面用。单镜 reroll＝attempt++/保星形位置/`rerollOf` 指回原 run（不重跑全片）；runs_ledger 实际代码零 `workflowEngine`（剥注释防假阳性）；compileShots 三分镜纯翻译零出网。`shotChainTasks` 加命名导出（纯函数，不触 ledger 状态）。 |
| 7–8 | M3-02 抽帧自评回环（主）＋ `--case frames`（副） | ffmpeg 抽帧（`interval` 可配）→ 帧存为 png → `saveImages` 成 image block 回灌；抽帧数 == `ceil(durationMs/interval)` 机检；无 ffmpeg ⇒ 帧面诚实 `unverified`（与 M2-03 同纪律） | `node tools/accept/m3_video.mjs --case frames` | 帧数等式成立；帧经 image 通道可回灌（`ImageMediaType` 限制绕行验证）；评审卡拿到视频帧 | 拿占位图冒充抽帧 → 判红（§3.10） ｜ **✅ 抽帧面完成（2026-12-06，lead）**：`--case frames` pass=4 fail=0 skipped=1。provider 新增 `extractFrames`（ffprobe **实测**时长 + `ceil(durationMs/intervalMs)` 等式对着真抽帧输出数机检 + 多 interval 验证 + 唯一子目录隔离防 outDir 残留 + 帧文件落盘存在校验）；没配 ffmpeg ⇒ `verifyState='unverified'`+0 帧（与 M2-03 同纪律，绝不拿占位帧冒充）。**字段名用 `verifyState` 非 `state`**——评估验证态不属 RUN_STATES 生命周期（词表一致性 gate 裁决："观测事实别塞进 state"）。**saveImages→image block 回灌评审卡留诚实 skipped**（需 core UI 基础设施，Day 12 面）。 |
| 9 | M3-03 缺 ffmpeg 闸门（主）＋ `--case no-ffmpeg`（副） | compose/抽帧入口的能力探测：缺 ffmpeg → 503 `COMPOSE_NO_FFMPEG`、**产物数 0**、绝不出占位成片（X-Theater"28 字节占位冒充成片"事故的回归锁） | `node tools/accept/m3_video.mjs --case no-ffmpeg` | 产物数 == 0 且错误码正确；探测失败信息是"下一步能照做的中文" | 出任何字节 → 判红 ｜ **✅ 完成（2026-12-06，lead）**：`--case no-ffmpeg` pass=3 fail=0 skipped=0。门径语义（假 ctx 503+零产物+放水门反证）+ provider 真入口 `composeProbe` 三态真断言（未配路径⇒COMPOSE_NO_FFMPEG+0 产物不假设 PATH / 配真路径⇒真编一段 testsrc 才算"在"B4 纪律 / 配假路径⇒spawn 失败归因）；门径探测 artifacts==0（testsrc→null muxer 不落盘）。注意 composeProbe 读**构造时 opts.ffmpeg.path**（非 ctx 参数），判据三态各用对应 opts 构造 provider。 |
| 10 | compose 管线（主）＋ 15s 三分镜 MV 端到端（副；§18 M3 行验收） | 拼接（同编码参数 concat）+ 音轨（**按 Day 0 Q5 取舍**：fl2va 原生音轨可用则逐镜原生 + 跨镜对齐抽查；否则 BGM 走 M2 ACE-Step 产物混音）+ srt 字幕（时间轴来自实测）；成片过合规闸门才进 `renders/` | `node tools/accept/m3_video.mjs --case compose`（新增 case，进 M3 桶） | 片长 = 分镜表总和 ±5%（ffprobe 实测）；音轨/字幕对齐抽查 ≥3 处；lineage 完整（分镜表行号 → run → 产物 id）；缺件时 `PUBLISH_BLOCKED` 且工作区零文件 | 时长超差 / 占位成片 / 静默降档 → 判红 ｜ **✅ 拼接核心完成（2026-12-06，lead）**：`--case compose` pass=5 fail=0 skipped=1。provider 新增 `composeVideos`（concat demuxer `-c copy` 同编码参数拼接 + ffprobe **实测**片长 ±5% 机检 + 缺件诚实失败零成片 + 没配 ffmpeg⇒COMPOSE_NO_FFMPEG）。3 段 fixture 真拼实测 3023ms vs 期望 3000ms 偏差 0.8% 在 ±5% 内、成片真实落盘。**音轨对齐/srt 字幕/PUBLISH_BLOCKED 合规闸门留诚实 skipped**（音轨对齐需逐镜原生+跨镜抽查、字幕时间轴来自实测、PUBLISH_BLOCKED 走 core publish gate——Day 10 余下 + Day 12 skill/UI 面）。 ｜ **✅ Day 10 余下·音轨保留离线真判（2026-12-06，lead）**：compose 案新增"音轨保留"测试 ⇒ pass=6 fail=0 skipped=1。fixture 带 1.0s aac 音轨（Day 0 Q5 h3 fl2va 原生音轨），concat `-c copy` 拼接 3 段后 ffprobe 实测成片仍带 aac 音轨且时长 ≈3s（±15% 容 concat 边界）——逐镜原生音轨流级保留已真判。**仍诚实 skipped**：跨镜音轨对齐抽查 ≥3 处（需带原生音轨的多镜真成片，活体 GPU）、srt 字幕（时间轴来自实测）、视频 PUBLISH_BLOCKED（通用闸门 M0 已测，视频侧随资产流复用，不另立）。 ｜ **✅ Day 10 余下·15s 三分镜 MV 活体端到端（2026-12-06，lead）**：新增 `--case mv --live` ⇒ pass=3 fail=0。真烧 GPU 生成 3 镜 h3（124 帧@24fps=5.17s/镜；124%17=5 ✓ h3 帧格；**in-training-range 124–362，M0/M1 门绿后解锁用户决策②**；prompt bc398070/abef3983/f25fd5f1，seed Date.now() 派生真新生成非缓存回放）：① 3 镜全 succeeded（gpuMs=263083/253331/409997ms，vLLM 96% 竞争下真跑）；② 每镜产物 ffprobe 5.17s 可解码 + **逐镜 aac 原生音轨（跨镜对齐抽查 3 处）**；③ concat 成片 **15533ms**（期望 15500ms=3×5166.7ms，±5% 内）+ aac 音轨 15.533s 对齐。**Day 10 余下三大块全落地**：跨镜音轨对齐抽查≥3 ✓ / 15s MV 端到端 ✓ / 音轨保留 ✓。srt 字幕（时间轴来自实测）与视频 PUBLISH_BLOCKED（M0 通用闸门复用）仍随资产流/skill 面。 ｜ **✅ Day 10·srt 字幕 mux 机制离线真判（2026-12-06，lead）**：provider 新增 `muxSubtitle`（srt→mov_text 字幕流挂 mp4，`-c copy` 视频/音频流不重编码，Day 0 Q4 srt_mux 同形态）+ helper `runSubtitleMux`/`runProbeSubtitleCodec`。compose 案新增 3 测试 ⇒ pass=9 fail=0 skipped=1：① 真挂 mov_text 字幕流（fixture 1s + 真 srt，ffprobe 实测流存在，不拿 exit 0 冒充）；② srt 缺件诚实失败零成片；③ 没配 ffmpeg⇒COMPOSE_NO_FFMPEG（门径单点同拼接/抽帧）。**纪律**：ffmpeg 路径只从配置取、缺件不造空字幕、mux 后 ffprobe 实测字幕流才算成。"时间轴来自实测"的逐镜对齐归 mv --live（活体多镜成片），机制已离线真判。 ｜ **✅ Day 10·srt 时间轴实测对齐离线补齐（2026-12-06，lead）**：compose 案新增"srt 时间轴"测试 ⇒ pass=10。srt cue 边界=**ffprobe 实测各段时长的累积**（不手写死数字）：fixture 3 段真测 1.00/1.00/1.00s → 构 3 cue → composeVideos 拼接 → muxSubtitle 真挂 mov_text → srt 总长 3.00s ≈ 成片实测 3.02s（时间轴与实际对齐，零 GPU）。**Day 10 srt"时间轴来自实测"离线达成**；真实镜头版时间轴同理（mv --live 的实测镜长累积），机制已离线真判。余 skip 仅"跨镜音轨对齐真镜头版（round 14 mv --live 已真判 3 处 aac）"。 ｜ **✅ Day 10·视频 PUBLISH_BLOCKED 离线真判（2026-12-06 晚，lead）**：新增 `--case video-publish-gate` ⇒ pass=3 fail=0。core 真 `assembleAssetManifest` 构**视频 kind** manifest 过通用 publish 闸门（`publishBlockers` kind 无关，M0-17 已测通用面）：① 合规视频 manifest **零 blocker**（mime video/mp4，非 fake）；② 三种缺件（aiLabel/license=missing/consent 缺）+ consent 撤回 ⇒ 对应 blocker（与 M0-17 同纪律，视频 kind 真判）；③ 缺件 ⇒ blocker 非空（零文件纪律）+ 许可枚举真含 missing/attribution。**不碰 core 全链**（persist/publish 需 core 实例，M0 已测）——只真判视频 manifest 闸门判定面。M3 桶注册新案 ⇒ --strict 冻结门 **pass=17 fail=0**。compose skip 收窄至仅"跨镜音轨对齐真镜头版"。 |
| 11 | M3-04 像素上限向下吸附（主）＋ `--case pixel-cap-snap`（副） | 超预算 → 吸附到最近可行档 + 解释原因（**依据必须是 Day 0 attest 的实测 `wallMs`，`inferred` 数字不得进吸附表**；h3 峰值若 Day 0 测不到 ⇒ 该档准入按 `unobserved` 降级串行，**不拿 37 G 注释值当真**——主方案 §12.4 纪律）；降档只降技术档位，用户选定维度（时长/候选数）不变（保真重跑铁律）；依赖 M1-08 准入（调测中，若滑期本任务顺延，**不插队**） | `node tools/accept/m3_video.mjs --case pixel-cap-snap` | 吸附表数字全部可溯源到 attest；重试保真；拒绝文案带"哪台机、哪一档、为什么" | 吸附依据是推断值 / 降了用户选定维度 → 判红 ｜ **✅ Day 11 落地（2026-12-06，lead）**：M1-08 准入已落地（`core/admission.mjs` GRANT_STATES/unobserved 四级降级，m1_admission degrade/unobserved/denominator/suspend 全 pass）⇒ 依赖满足、不插队原则解除。`grid.mjs`（provider compile 真实调用的向下吸附模块：`snapResolution`/`h3FramesDown`/`framesForDuration`，compile 结果带 `grid:{resolution,length}`）此前**零验收断言** ⇒ 翻真断言。`--case pixel-cap-snap` **pass=7 fail=0 skipped=0**（原 3 attest 机检 + 4 吸附表断言）：① 帧网格 17/5 向下吸附可解释（39 exact/40→39 down，溯源 Day 0 attest frames=39 measured）；② 宽高 adapt_canvas 768×1344/round-32（832×480→1312×768，/api/jobs 印证）+ **显存 unobserved 不产数**（h3 峰值 Day 0 不可剥离，不拿 37G/7807MiB 注释值当真，§12.4）；③ **保真重跑**：用户时长 5200ms 原样保留 + 帧数 124.8→124 down（只降技术档位）；④ compile 真集成（length 40→39 down + grid.resolution 落结果，非死模块）。全量回归 M0/M1/M3 绿 + M3 --strict 冻结门 pass=16 fail=0。 |
| 12 | storyboard 启用对账（主）＋ UI 视频面抽查（副） | `m0_core.mjs --case skill` 的 storyboard 三态对账翻绿；视频首帧/进度渲染（M0-19 已留位）用真视频产物抽查；大文件 Range/206 切片实测（`computeRange` 已落地，只验形态）；**实测不过就退化为"整取 + UI 预加载"并在面板说明，不许假装支持拖动**（主方案 §10.1 纪律） | `node tools/accept/m0_core.mjs --case skill` + `--case frames` 复跑 | skill 可主动加载且不计常驻提示词；Range 切片字节精确；不满足项诚实标注 | 假装支持 206 / skill 缺位仍判绿 → 判红 ｜ **🟡 Day 12 盘点（2026-12-06，lead）·主任务过、回灌基建待决策**：① storyboard 三态对账 ✅ `m0_core --case skill` pass=11（skip 仅活体 DSH 目录渲染·诚实）；② 视频首帧/进度渲染 ✅ `m0_core --case ui-slots` pass=15（image/video/audio/pending 四形态出形，M0-19 留位兑现）；③ Range/206 ✅ m2 已测 `computeRange`（web-range.mjs 纯函数，m2_music --case audio-range 7 断言）。**唯一缺口**＝saveImages/image-block 回灌（frames 案诚实 skip）：core 无 image-block 基建（plan:135/137、M3-02 要求 `saveImages()`→`ImageAttachmentRef`→image block 回灌模型自评；视频抽帧进评审回环唯一通道），**不在 forbidden 文件**（index/kernel grep=0）但需宿主 image-block API 设计 + 触 core 模块（用户并行会话在改 core，单方施工有冲突/集成风险）⇒ 待设计决策，不假装实现。 ｜ **✅ Day 12·saveImages/image-block 回灌落地（2026-12-06，lead·用户选 A 授权 core 基建）**：新建 `dsh-media-core/src/core/image-block.mjs`（**零 forbidden 触碰**，纯 core 新模块）——`IMAGE_MEDIA_TYPES`=png/jpeg/webp/gif + `detectImageMediaType`（**魔数判型，不拿扩展名当真**）+ `assertImageBlockRef`（assetId sha256/mediaType/path 校验，越枚举/空 path/非 sha256 抛 BAD_SPEC）+ `saveImages`（帧→ImageAttachmentRef[]，非图诚实进 rejected 不造假 ref）。`--case frames` **翻真断言 pass=7 fail=0 skipped=0**（原 4 + 新 3）：① saveImages 回灌——extractFrames 真帧→refs 校验（assetId sha256/mediaType png/path 落盘/role 评审帧）+ **变异副本 throws BAD_SPEC**（元审计器要求负例，只测正例＝哑机检）；② 非图诚实拒——视频文件 + 伪装 png（ftyp 魔数冒充 png 扩展名）全拒进 rejected、count=0；③ 枚举纪律——四类全中 + mp4/null 诚实 null。**主方案 §3.6"视频进评审回环唯一通道＝抽帧成 png 走 image 路径"core 侧基建达成**（宿主渲染 image block 回灌模型自评属 GUI 面，core 产已校验 ref）。全量回归 M0/M1/M3 绿 + M3 --strict 冻结门 pass=17 fail=0 + 元审计门转绿。 |
| 13 | 冻结回归（主） | `run_all.mjs --milestone M3` 全绿 + `--milestone M0/M1` 回归不受影响；attest 与文档回写（被推翻的旧结论就地标注，不静默改；**§6.1"h3 不装载"行由回填员就地标注"DGX 语境已被 2026-12-06 裁决取代"，原文保留**） | `node tools/accept/run_all.mjs --milestone M3 --no-net --strict` | 全绿（skipped 仅限诚实项且逐条有 reason） | 为凑绿改 note/钉 pass → 判红 ｜ **🟡 Day 13 冻结门已跑（2026-12-06，lead）·主任务过、副任务部分**：`run_all --milestone M3 --no-net --strict` **exit=0 verdict=pass pass=16 fail=0 skipped=0**（mv 是纯 --live 案不注册离线桶，冻结干净；strict 下 skip 算红故 mv 不入桶）。M0 --strict fail=1＝m0_cloud probe skipped(no-key) **设计项**（无云凭证"--strict 下计红是设计"，非回归）；M1 --strict pass=44 fail=0。§6.1"h3 不装载"行已就地标注"DGX 语境已被 2026-12-06 裁决取代"（design-implementation.md:489，原文保留）。**冻结未收口（2026-12-06 晚更新）**：~~Day 11 pixel-cap 依赖 M1-08 准入~~ **✅ 已落地**（M1-08 准入落地 ⇒ pixel-cap-snap pass=7，见 Day 11 行）；~~Day 10 srt 字幕~~ **✅ 已落地**（muxSubtitle + 时间轴实测对齐，compose pass=10，见 Day 10 行）。~~Day 10 视频 PUBLISH_BLOCKED~~ **✅ 已落地（2026-12-06 晚，lead）**：新增 `--case video-publish-gate` 离线真判 ⇒ pass=3（core 真 `assembleAssetManifest` 构视频 kind manifest 过通用 publish 闸门零 blocker + 三种缺件/撤回对应 blocker + 许可枚举真含 missing；M0-17 通用面 + 视频 kind 真判，非 fake，不碰 core 全链）。~~Day 12 saveImages/image-block 回灌~~ **✅ 已落地（2026-12-06，lead·用户选 A 授权）**：新建 `core/image-block.mjs`（零 forbidden 触碰）+ `--case frames` 翻真断言 pass=7（saveImages 回灌/非图诚实拒/枚举纪律 + 变异副本 throws）。**M3 离线判据面全部落地**：七案全绿（contract 12/shots 7/frames 7/no-ffmpeg 3/pixel-cap-snap 7/video-publish-gate 3/compose 10+1skip）+ M3 --strict 冻结门 pass=17 fail=0 skipped=0。~~剩余非判据面一项（部署接线）~~ **✅ 部署接线落地（2026-12-06 晚，lead·用户选"现在接线"）**：video provider 进 `cordis.patch.yml` `config.providers` 白名单（h3 主路径，baseUrl `http://127.0.0.1:8188`，model `minimax-h3-fl2va-int8`）+ `config.models` 登记 h3 UNet **实测** sha256 `e889202c…`/20970379616 B/`local-disk-sha256sum`（2026-12-06 sha256sum 本体，非 symlink）。provider `capabilityFor` 补**引擎感知** modelSha（loader 注入的登记名==本引擎标签才落 sha，防拿 h3 权重身份冒充 ltx；未登记/畸形⇒null honest，同 music 纪律）——直接路径模拟 loader 全过（工厂解析 createProvider + modelSha 注入 + h3Cap.modelSha==实测 sha + ltxCap null）。**许可已核官方原文并登记（2026-12-06 晚，用户拍板 H3=attribution/LTX=non-commercial）**：直读 HF 官方仓库 LICENSE（非二手转述）——**H3**＝MiniMax H3 Community License（2026-08-02）：地域排除 EU/UK/韩/美（本机在华，地域内可用）+ 商用 UI 须标 "MiniMax H3" + 年营收>$20M 须书面授权 ⇒ 登记 `attribution`；本地文件是官方 FL2VA 13 分片 bf16 的**第三方 int8_convrot 量化派生**（属 Model Derivative，许可覆盖，量化方授权不在登记范围）。**LTX**＝LTX-2.x Community License（2026-08-11/11-11 修订）：年营收≥$10M 商用实体须购付费 Commercial Use Agreement，个人/非商用/dev 放行（§2.2）⇒ 登记 `non-commercial`；本地 nvfp4 文件与 Lightricks 官方仓库**同名精确一致**（官方文件）。两值均 LICENSE_ENUM 合法，complianceResolver 按 modelSha 对表取值已验（h3→attribution / ltx→non-commercial）；publish 对这两值放行（≠无约束，caveat 全写入 licenseSource）。**ltx 引擎 modelSha 注入列后续**（loader 单条目只注入一个 opts.modelSha，现白名单接 h3 主路径；ltx 许可/sha 已登记备用）。全量回归 M0 pass=36/M1 pass=43/M3 pass=16/M3 --strict pass=17 全绿零破坏。**生效需重启 DSH**（bundle patch 启动时加载；运行实例正服务本会话，不擅自重启）。 |
| 14 | 缓冲（不排新任务） | 溢出任务在此吸收；仍溢出 → 按门禁排队，**不靠加班判绿** | — | — | — |

## 4. 门禁清单（每道 = 命令 + exit code）

| 门禁 | 命令 | 过线 |
|---|---|---|
| G0 预评估落盘 | `ls docs/attest/m3-feasibility-*.json` + 逐条 `source` 机检 | 文件存在且 `inferred/measured` 无混标；h3 有同机对照 |
| G1 判据骨架 | `node tools/accept/run_all.mjs --milestone M3 --no-net` | 跑器认出 M3 桶且全条 honest-skip（exit 非 0 是设计）**【lead 裁决 2026-12-06，依 Day 1 偏差①调整】**：词表机检/门径语义/取证溯源/fixture 合法性条目为真判 pass（每条对着真门/真取证，空跑冒充仍判红），provider 依赖面诚实 skipped（no-video-provider）；"exit 非 0 是设计"不再是过线要求——G9 的 strict 全绿才是末门 |
| G2 契约 | `node tools/accept/m3_video.mjs --case contract` | exit 0 |
| G3 分镜链 | `… --case shots` | exit 0 |
| G4 抽帧 | `… --case frames` | exit 0 |
| G5 无 ffmpeg | `… --case no-ffmpeg` | exit 0 且产物数 0 |
| G6 成片 | `… --case compose` | exit 0 且片长 ±5% |
| G7 像素吸附 | `… --case pixel-cap-snap` | exit 0 且吸附表可溯源 |
| G8 skill/UI | `node tools/accept/m0_core.mjs --case skill` | exit 0 |
| G9 总门禁 | `node tools/accept/run_all.mjs --milestone M3 --no-net --strict` + M0/M1 桶回归 | 全绿 |

**反作弊总纪律**（与 M0/M1 同源）：不提供任何 `--allow-fake` 类开关；替身撑的绿不算过线（`--impl` 指错路径必须 exit 2）；`CACHE_REPLAY` 不得计为生成；`evidence` 允许 null 但不许伪造；旧仓/旧机 evidence 不迁移；关键前置超时一律判红。

## 5. 风险与退路

| 风险 | 退路 |
|---|---|
| **h3 真跑不过（Day 0 Q1）**——h3 无任何 vram_peak 历史数据，ASSETS-NOTES 判"中等置信、余量比 LTX 紧"；MusicBox 旧 evidence 是"15.93 GB 卡装不下只能 Staged 流式"（那是 GeekPro 16G 语境，DGX 121G 统一内存理论余量大得多，但**理论不等于实测**） | 报 `infeasible`/`absent` + 首个真实报错原文进 attest；活体线降级为"接口 + 离线回放"，实机断言保持红；LTX 辅路径可顶上出镜，但**主辅互换属换交付风格，只能走确认票由用户选**，不许静默换 |
| h3 STG/attention 类上游 bug 复发（LTX 的 `ced6bad` 教训在案） | attest 记 `comfyCommit` + 节点版本；复发归 `RECIPE_DRIFT` 按 `exception_type/message` 定位，**不拿资源数误归因**（主方案 §3.9 诊断纪律） |
| ComfyUI 未起 / 被占 | 活体线诚实 `skipped(needs-comfyui)`；**绝不拿 poll 回放冒充活体**。vLLM 共存已有用户裁决；真 OOM → `VRAM_DENIED` 可执行拒绝，不猜数 |
| h3 显存峰值测不到（GB10 统一内存口径未验） | 准入按 `unobserved` 四级降级（M1-08 已落地）串行执行；**37 G 注释值不得进吸附表**（主方案 §12.4） |
| 云端视频（fal/Replicate 等） | **首轮不出网调测**（§6.1 用户裁决）：只实现配置面与接口（同 `cloud-provider.mjs` 纪律），`probe` 无 key ⇒ `skipped(no-key)` 保留；不拿替身冒充活体 |
| 大视频 Range/206 实测不过 | 退化"整取 + UI 预加载"并在面板说明不能拖动（主方案 §10.1 已定死这条退路） |
| M1-08 准入滑期 | M3-04 顺延，不插队、不绕开准入自己算显存 |
| M0/M1 调测结论推翻本文前置假设 | 以调测实测为准回写本文（就地标注旧结论，不静默改） |

## 6. 明确不做（scope 护栏）

- 不做时间轴剪辑器（主方案 §1：只负责生成产物 + 交付 + 可续做；compose 只做拼接/混音/字幕三件事）；
- **不下载任何新模型**（h3/LTX/qwen-image/ACE-Step 权重全在 DGX 盘上，2026-12-06 实探）；不动 GeekPro（未授权）；云端视频不做活体调测；
- 生成类 provider 不放端侧；端侧 VLM 抽帧初筛（`vision-eval`）维持延后（§6.1-C4）；
- 不在插件里嵌推理引擎；视频产物一律走 core 落库（便于审计、对账与配额计量）；
- h3 图像主不进 M3 验收（图像线已用 qwen-image 实测），只在能力矩阵如实登记。

## 7. 需要用户拍板的事（不挡 Day 0/1 开工）

1. **ComfyUI 何时重新拉起**：Day 0 预评估与 Day 4 活体对账都需要 `:8188` 在听。当前未起。是否授权按 B1 的干净重启纪律拉起（杀前认监听者、起后验端口；vLLM 共存按既有裁决）？
2. **排期起点**：本计划假设 M0/M1 调测在 ~1 周内收口。若 M1 门禁继续滑，Day 2 起的活体线整体顺延，但 Day 0/1 与离线判据件先行——是否认可这个"离线先行、活体后置"的启动方式？