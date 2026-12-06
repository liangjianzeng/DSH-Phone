# M3 视频 · 施工排期（规划稿 v0.2，2026-12-06）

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
| 1 | `m3_video.mjs` 骨架＋`SUITES.M3` 注册（主）＋最小合法 mp4 fixture（副） | 四 case 骨架（未实现部分诚实 `skipped(reason)`，**不许钉死 pass**）；`test-fixtures/` 新增 `ftyp` 魔数校验过的最小 mp4；`run_all.mjs --milestone M3` 可识别（不再 exit 2） | `node tools/accept/run_all.mjs --milestone M3 --no-net` | 跑器认出 M3 桶；骨架全 skipped 且 `--strict` 下计红是设计；mp4 fixture 过 `ftyp` 魔数与可解码校验 | 骨架里出现任何 pass → 判红（空跑冒充）；拿 musicbox 成片当 fixture → 判红 |
| 2–3 | M3-01a 视频 provider `compile`（主）＋ `--case contract`（副） | **h3 主路径**：MiniMaxH3 节点集镜级 API-format 图（fl2va 为默认构图；ref2va/upscale/turbo 进 `presets` 不进默认链）＋三重锁（`recipeSha16`+`comfyCommit`+`customNodeVersions`；**h3 全核心节点 ⇒ 自定义节点版本集合为空也如实记空，不记 null 冒充**；DGX 侧 V4 Manager 无 getlist 族 ⇒ comfyCommit 实测回写、customNodeVersions 按 M1-04 纪律）；`requires.nodes` 区分核心/自定义；LTX 辅路径复用 M1 已验构图 | `node tools/accept/m3_video.mjs --case contract` | compile 纯翻译零出网；`/object_info` 校验过；未声明键 `BAD_SPEC`；三重锁任一不符 `RECIPE_DRIFT` 且 `nextAction` 区分图漂移/节点版本漂移 | 任一红 → 不进下一天，停等修 |
| 4 | M3-01a 活体对账（主）＋ attest 回填（副） | 真机出一镜（h3 主路径单镜短视频）：`/api/jobs` 观测面、产物取回、`execution_cached` 判据（同 seed 重提重存**不得计为生成**，§3.10 纪律在视频侧同样生效） | `--case contract --live`（仅 ComfyUI 可达时；不可达诚实 skipped） | 镜级产物字节可解码、`lineage` 完整、`usage` 逐字段带 `source`、数字与 Day 0 attest 对得上 | 用回放冒充活体 → 判红（lead 2026-12-04 裁决同构） |
| 5–6 | M3-01b 分镜父子链（主）＋ `--case shots`（副） | 三分镜挂一个父作业（`chainRoot`/`parentRunId` 落 `media_runs`）；失败单镜 reroll 不重跑全片；**全程零 `ctx.workflowEngine` 调用**（路 B 已出 v1 但分镜走工具循环，§6.1）；跨镜一致性锚走 storyboard 剧本的"主体一致性锚"列（ref2va 或首镜锚帧条件化，Day 5 按 Day 0 实测定）；单镜 >8 s 拆镜由 skill 侧约束，编排侧只校验分镜表时长和 ±5% | `node tools/accept/m3_video.mjs --case shots` | 父作业状态由子镜折叠；单镜重试只产生该镜的新 run；grep 编排代码零 `workflowEngine` | 重试重跑全片 / 出现 workflowEngine 调用 → 判红 |
| 7–8 | M3-02 抽帧自评回环（主）＋ `--case frames`（副） | ffmpeg 抽帧（`interval` 可配）→ 帧存为 png → `saveImages` 成 image block 回灌；抽帧数 == `ceil(durationMs/interval)` 机检；无 ffmpeg ⇒ 帧面诚实 `unverified`（与 M2-03 同纪律） | `node tools/accept/m3_video.mjs --case frames` | 帧数等式成立；帧经 image 通道可回灌（`ImageMediaType` 限制绕行验证）；评审卡拿到视频帧 | 拿占位图冒充抽帧 → 判红（§3.10） |
| 9 | M3-03 缺 ffmpeg 闸门（主）＋ `--case no-ffmpeg`（副） | compose/抽帧入口的能力探测：缺 ffmpeg → 503 `COMPOSE_NO_FFMPEG`、**产物数 0**、绝不出占位成片（X-Theater"28 字节占位冒充成片"事故的回归锁） | `node tools/accept/m3_video.mjs --case no-ffmpeg` | 产物数 == 0 且错误码正确；探测失败信息是"下一步能照做的中文" | 出任何字节 → 判红 |
| 10 | compose 管线（主）＋ 15s 三分镜 MV 端到端（副；§18 M3 行验收） | 拼接（同编码参数 concat）+ 音轨（**按 Day 0 Q5 取舍**：fl2va 原生音轨可用则逐镜原生 + 跨镜对齐抽查；否则 BGM 走 M2 ACE-Step 产物混音）+ srt 字幕（时间轴来自实测）；成片过合规闸门才进 `renders/` | `node tools/accept/m3_video.mjs --case compose`（新增 case，进 M3 桶） | 片长 = 分镜表总和 ±5%（ffprobe 实测）；音轨/字幕对齐抽查 ≥3 处；lineage 完整（分镜表行号 → run → 产物 id）；缺件时 `PUBLISH_BLOCKED` 且工作区零文件 | 时长超差 / 占位成片 / 静默降档 → 判红 |
| 11 | M3-04 像素上限向下吸附（主）＋ `--case pixel-cap-snap`（副） | 超预算 → 吸附到最近可行档 + 解释原因（**依据必须是 Day 0 attest 的实测 `wallMs`，`inferred` 数字不得进吸附表**；h3 峰值若 Day 0 测不到 ⇒ 该档准入按 `unobserved` 降级串行，**不拿 37 G 注释值当真**——主方案 §12.4 纪律）；降档只降技术档位，用户选定维度（时长/候选数）不变（保真重跑铁律）；依赖 M1-08 准入（调测中，若滑期本任务顺延，**不插队**） | `node tools/accept/m3_video.mjs --case pixel-cap-snap` | 吸附表数字全部可溯源到 attest；重试保真；拒绝文案带"哪台机、哪一档、为什么" | 吸附依据是推断值 / 降了用户选定维度 → 判红 |
| 12 | storyboard 启用对账（主）＋ UI 视频面抽查（副） | `m0_core.mjs --case skill` 的 storyboard 三态对账翻绿；视频首帧/进度渲染（M0-19 已留位）用真视频产物抽查；大文件 Range/206 切片实测（`computeRange` 已落地，只验形态）；**实测不过就退化为"整取 + UI 预加载"并在面板说明，不许假装支持拖动**（主方案 §10.1 纪律） | `node tools/accept/m0_core.mjs --case skill` + `--case frames` 复跑 | skill 可主动加载且不计常驻提示词；Range 切片字节精确；不满足项诚实标注 | 假装支持 206 / skill 缺位仍判绿 → 判红 |
| 13 | 冻结回归（主） | `run_all.mjs --milestone M3` 全绿 + `--milestone M0/M1` 回归不受影响；attest 与文档回写（被推翻的旧结论就地标注，不静默改；**§6.1"h3 不装载"行由回填员就地标注"DGX 语境已被 2026-12-06 裁决取代"，原文保留**） | `node tools/accept/run_all.mjs --milestone M3 --no-net --strict` | 全绿（skipped 仅限诚实项且逐条有 reason） | 为凑绿改 note/钉 pass → 判红 |
| 14 | 缓冲（不排新任务） | 溢出任务在此吸收；仍溢出 → 按门禁排队，**不靠加班判绿** | — | — | — |

## 4. 门禁清单（每道 = 命令 + exit code）

| 门禁 | 命令 | 过线 |
|---|---|---|
| G0 预评估落盘 | `ls docs/attest/m3-feasibility-*.json` + 逐条 `source` 机检 | 文件存在且 `inferred/measured` 无混标；h3 有同机对照 |
| G1 判据骨架 | `node tools/accept/run_all.mjs --milestone M3 --no-net` | 跑器认出 M3 桶且全条 honest-skip（exit 非 0 是设计） |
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