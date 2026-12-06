# GeekPro 资产清点 — 「模型在 geekpro 都有现成」核实

- **observedAt**: 2026-12-04T08:46:11+08:00（Asia/Shanghai）
- **对象**: Liang-GeekPro / `100.100.140.75`（Tailscale SSH 以 `jianz`），Windows 11 家庭中文版 10.0.26100.9818
- **机器可读证据**: [assets-geekpro-2026-12-04.json](./assets-geekpro-2026-12-04.json)
- **纪律**: 全程只读。未下载、未安装、未改配置、未删文件、未发任何生成/写请求。三个进程（ComfyUI PID 36848、ACE-Step PID 11848、unsloth-studio PID 18912）未动。唯一写操作 = 本目录这两个文件。
- **凭证**: 任何 key/token 值都没落盘。`ref_key.txt`(48 B)、`srv.b64`(22410 B)、`E:\Unsloth\api-key.json` 只记"存在"，没打开；pull 脚本输出经正则脱敏后才写入。

## 结论一句话

**用户这句话整体成立：5/5 都是 `present`，没有一个是 `absent`。** 而且 MiniMax **本地权重就能跑，不必走云 API** —— 这是本次最重要的架构结论。

## 四个（实为五个）目标三态结论

| 目标 | 三态 | 关键证据 | source |
|---|---|---|---|
| 视频主 **minimax h3** | **present** | FL2VA int8-convrot 20,970,379,616 B + NVFP4 11,663,443,448 B + video VAE 5,207,808,496 B + audio VAE 605,254,808 B + 4-step turbo@768p LoRA 1,956,192,992 B + TE qwen3vl_32b 15,687,142,551 B。**并且有 6 个 `musicbox_h3_fl2va_*.mp4` 成片（2026-11-24→11-29）** | measured |
| 视频辅 **ltx2.5** | **present** | `ltx-2.5-22b-distilled-UD-Q4_K_XL.gguf` 14,000,234,880 B + gemma4-12b TE 15,372,969,374 B + video VAE / audio VAE / latent-upscaler 全在。**`E:\tmp_ltxprobe` 留有 t2v+i2v `status:"success"`（720x1280/121帧/24fps）** | measured |
| 图像主 **minimax** | **present** | `minimax_h3_image_pruned_int8_convrot.safetensors` 20,979,314,802 B + image VAE fp16 1,168,505,312 B。**73 个 `musicbox_h3_image_*.png` 成片（2026-11-24→11-29）** | measured |
| 图像辅 **qwenimage** | **present**（含命名坑） | 三个 attest 文件都在，字节数与 attest 吻合（TE 8917 MiB / VAE 644 MiB）。**但 attest 记的 unet 名不在 ComfyUI 目录里** | measured |
| 音乐 **acestep** | **present** | 权重 4 件套共 10,025,364,936 B (9.34 GiB) + 服务活着（PID 11848 / `:8190/health` 200，`gen_count=22`，`handler_ready/lm_ready` 均 true，uptime 258719 s）+ 有历史 wav 产出 | measured |

体积合计：minimax 视频+图像 **72.86 GiB**、LTX-2.5 **29.99 GiB**、qwen-image **29.82 GiB**（含 Unsloth 侧副本）、acestep **9.34 GiB**。

## ⚠️ qwen-image 的命名坑（生成线会踩）

attest 里记的 `qwen-image-2.1-turbo-Q5_K_M.gguf` **不在** `E:\ComfyUI\models` 下，它只在 `E:\Unsloth\models`。
ComfyUI 侧真正存在的文件是 **`diffusion_models\qwen-image-2.1-Q5_K_M.gguf`**（字节数完全相同 5,390,223,168，只是少了 `-turbo` 段）。

> 直接用 attest 里的 `unet_name` 会加载失败。用 ComfyUI 侧的名字。
> 另外 `E:\Unsloth\models\qwen_image_2.1_vae_bf16.safetensors` 是 diffusers 4 通道版，ComfyUI `VAELoader` **加载不了**（12-03 attest failures[0] 已记），要用 `qwen_image_2.1_vae_bf16_comfyorg.safetensors`。

## MiniMax：本地还是云？→ **本地可跑**（判据齐全）

**判据一 · 有本地权重**：上表 8 个文件共 78,238,042,025 B（72.86 GiB）在 `E:\ComfyUI\models\`。

**判据二 · 实现是 ComfyUI 自带的，不是第三方节点**
- `E:\ComfyUI\comfy\ldm\minimax\`：`model.py` 47057、`vae.py` 50506、`audio_vae.py` 16393、`latent_upscaler.py` 8226、`controlnet.py` 5061、`sampling.py` 1327
- `E:\ComfyUI\comfy\ldm\minimax_music\`：`ar.py` / `dav.py` / `dit.py` / `prompt.py`
- `E:\ComfyUI\comfy_extras\nodes_minimax_h3.py` 42987 B：`import comfy.ldm.minimax.model` + `comfy.model_prefetch`，**该文件内 `api_key` 出现次数 = 0**

**判据三 · 节点确实注册了**（`/object_info` 实测，非猜）
`MiniMaxH3ImageToVideo`(required=clip,vae,prompt,width,height,length)、`EmptyMiniMaxH3LatentAV`、`MiniMaxH3AddGuide`、`MiniMaxH3ContextWindows`、`MiniMaxH3LatentUpscaleWithModel`、`MiniMaxH3SigmaShift`、`MiniMaxH3FunControlNetApply`、`MiniMaxH3ImageConditioning`、`MiniMaxH3ReferenceToVideo`、`ModelMergeMiniMaxH3`、`MiniMaxMusic3TextEncode`

**判据四 · 真跑过**：6 个 mp4 + 73 个 png 成片。不是"应该能跑"，是"跑过"。

**判据五 · 没有 minimax 第三方节点**：`custom_nodes\` 只有 GGUF + Manager → 本地能力 100% 来自 ComfyUI 核心。

### 但要注意：云 API 节点是**并存**的，别混
`object_info` 里同时出现两套，很容易误判成"minimax 只能走云"：

| 本地路径 | 云路径（独立、非必需） |
|---|---|
| `comfy_extras/nodes_minimax_h3.py` 的 `MiniMaxH3*` | `comfy_api_nodes/nodes_comfy_cloud.py:631` 的 `ComfyCloudMiniMaxH3TextToVideoNode` 等 |
| `comfy/ldm/minimax/` | `comfy_api_nodes/nodes_minimax.py:654` 的 `MinimaxHailuo03*`、`:2654` 的 `MinimaxH3ImageNode`、`apis/minimax.py` 10904 B |

- `MINIMAX_API_KEY` / `LTX_API_KEY` / `COMFY_API_KEY` 字面量在 `comfy` + `comfy_extras` + `comfy_api_nodes` 全 **621 个 .py 中出现 0 次**。（`api_key` 作为通用字段名 335 次 / 52 文件，是 API 节点样板码，不代表需要填 key。）
- `ComfyUI-Manager\config.ini` 在预期路径 **MISSING**；扫过 `custom_nodes` + `user` 目录，没有 minimax 凭证字段。
- 那批 `MinimaxHailuo03*` 是官方内置 API 节点，走 Comfy 云端账号，**跟本地权重互不依赖**。

**架构结论：MiniMax 走本地。云 API 是可选旁路，不是前提。**

## 自定义节点清单（含 .git 归属判定）

| 目录 | 自己的 `.git` | 短 commit | cnr_id | enabled |
|---|---|---|---|---|
| `ComfyUI-GGUF` | 有 | `9ecc3c4` (9ecc3c48e7ec…) | `ComfyUI-GGUF.git` | True |
| `ComfyUI-Manager` | 有 | `967de883` (967de883db87…) | `comfyui-manager` / aux `ltdrdata/ComfyUI-Manager` | True |
| `__pycache__` | 无 | — | 非节点目录，不计入 | — |
| `example_node.py.example` (5281 B) / `websocket_image_save.py` (1348 B) | — | 文件非目录 | — | — |

**踩过的坑这次避开了**：每个子目录先 `Test-Path .git` 才 `rev-parse`，没有让父仓库 commit 穿透（12-03 那次 `__pycache__` 曾误报成 ComfyUI 自身的 `a20552b5`）。

### 两路对照（空清单 ≠ 没装）
- `GET /customnode/installed` → **2 条**，与目录实扫完全一致（GGUF + Manager，均 enabled）→ 互相印证，无假阴性。
- `GET /customnode/getlist?mode=cache` → **200**，body 5,655,831 B，含 `node_packs`/`channel` 键；原始文本命中 minimax=1013、qwen=1192、ltx=399、gguf=245、acestep=24、hailuo=8、lightricks=5、`_h3`=27、`comfyui-*` 去重 token 3062 → **缓存非空可用**。
- `GET /customnode/getlist`（不带 mode）→ **500**，复现已知坑。
- `GET /manager/version` → **200 正文 `V3.44`**；`/v2/manager/version` 与 `/version` → 404 → 裸路径 V3.44 成立。
- `comfyui_manager` 在 `E:\ComfyUI\venv\Lib\site-packages` **ABSENT** → Manager 是 git clone 进 `custom_nodes` 的裸路径。

> **工具坑（会误判成"没装"）**：PS 5.1 的 `ConvertFrom-Json` 解析这份 5.6 MB 缓存返回 **0 个 pack**（`$g.store` 为 null → `@($null).Count`=1，以及 2 MB/深度上限）。计数必须退回原始文本正则。**别把 PS 给出的 0 读成"没装"。**

> **旧 attest 有过期结论**：`geekpro-2026-12-03.json` 记「Manager 未安装 / Manager 路由全 404」。**本次已装（V3.44, `967de883`）且 cmdline 已带 `--enable-manager`** → 引用旧文件时要修正。

## 视频可行性预评估 — ⚠️ 整节 `source:'inferred'`

**本节是推断，不是实测。** 本次审计没跑任何生成。依据只有：权重体积 + 量化格式 + 显存 16311 MiB + 已存在的 offload/tiled 节点 + **历史** evidence 文件（历史数字是别人测的，不是本会话测的）。

GPU 实测快照（这个是 measured）：RTX 5060 Ti，total 16311 MiB，观测时 used 6258 / free 9793，driver 610.60。

**LTX-2.5 → 能跑（高置信）**
- 权重是 GGUF Q4_K_XL 量化（14,000,234,880 B ≈ 13.04 GiB），比 bf16 22B 小一个量级
- `E:\tmp_ltxprobe\t2v_evidence.json` / `i2v_evidence.json`：720x1280/121帧/24fps 已 `success`，`vram_peak_mib` **15785 / 15755**，wall 190.7 s / 220.9 s
- 15785/16311 = **96.8%**（12-03 那个 99.2% 是拿 GiB 15.93 当分母，口径不同别混）
- 配套齐：`LTXVLatentUpsampler` + `ltx-2.5-latent-spatial-upscaler-x2`、`VAEDecodeTiled`、`LTXVAudioVAELoader`
- **风险**：峰值已占 96.8%，任何额外占用都可能 OOM（12-03 观测到 dwm/SodaMusic 抢卡）。准入前必须现取 used/free。

**MiniMax H3 → 大概率能跑，但余量比 LTX 紧，且缺关键证据（中等置信）**
- 主权重 int8 convrot pruned 各 ≈19.5 GiB（已量化）；**NVFP4 版 FL2VA ≈10.86 GiB 是最有希望的入口**
- offload/tiled 节点齐备（实测 required 输入）：`SelectVAEDevice(vae,device)`、`VAEDecodeTiled(samples,vae,tile_size,overlap,temporal_size,temporal_overlap)`、`MiniMaxH3LatentUpscaleWithModel(model,samples,width,height)`、`UnetLoaderGGUFAdvanced(unet_name,dequant_dtype,patch_dtype,patch_on_device)`；本地节点还 `import comfy.model_prefetch`
- 4-step @768p turbo LoRA 明显为低步数/低分辨率设计，利于 16 GB
- 出过片 → 不是纸上可行
- **风险**：int8 convrot 单文件 19.5 GiB **已超 16 GB 显存**，必须靠 offload/分块，失败风险集中在加载与 VAE 解码；video VAE fp16 5.2 GB + audio VAE fp32 605 MB 同时驻留再吃一块
- **缺口**：盘上**完全没有 minimax H3 的 vram_peak 记录**（LTX 有）→ 真实峰值未知。**要升成 measured 必须真跑一次并采 nvidia-smi 曲线**，那是另一条线的活。

未测：生成质量、真实耗时、两个视频模型的画质取舍。

## 音频链路

**acestep 接口形状**（`W-M ACE-Step 1.5 music service 1.0.0`，PID 11848，绑 `100.100.140.75:8190`）

| 方法 | 路径 | 说明 | server.py 行 |
|---|---|---|---|
| GET | `/health` | Health（已 GET） | 352 |
| **POST** | **`/music`** | **生成入口（有，未调用）** | 234 |
| GET | `/music/{gen_id}/file` | 二段式取 wav | 336 |
| POST | `/ref` | 参考音频入库 | 212 |
| POST | `/unload` | 卸权重 | 346 |

`GET /health` 返回（200）：`handler_ready=true`、`lm_ready=true`、`init_error=null`、`gen_count=22`、`uptime_seconds=258719.1`、`vram_peak_mb=4440.6`、`vram_total_mb=16310.6`、`models_dir=E:\Work\X-Theater\runtime\acestep\models`。
权重源仓库：`E:\Work\X-Theater\runtime\acestep\acestep-repo` @ `7202bc3`（2026-08-28），origin `https://gitcode.com/gh_mirrors/ac/ACE-Step-1.5.git`。

**ffmpeg：PATH 上没有** —— `Get-Command ffmpeg` / `ffprobe` 都 **NOT-FOUND**。唯一找到的在 `E:\Work\X-Theater\runtime\bin\ffmpeg.exe`（81,114,624 B）。ComfyUI venv 里也**没有** `torchaudio` / `imageio_ffmpeg` / `librosa` / `soundfile`，但**有 `av` 19.0.2**（`torch` 2.11.0+cu128、`gguf` 0.19.0、`huggingface_hub` 2.4.0、`comfyui_frontend_package` 1.59.10）。
> 要转码/混流：要么写死 X-Theater 那个绝对路径，要么用 `av`。**别假设 `ffmpeg` 命令可用。**
> 我第一版探测误报"av 不存在"，那是 venv 路径猜错（`.venv` 不存在，真实是 `E:\ComfyUI\venv`）造成的假阴性，已纠正 —— 这条别引用错的那版。

**音频输出目录**：`E:\Work\X-Theater\runtime\acestep\out`（多个 wav，11,520,088 / 17,280,088 B，最新 2026-12-01T18:44:54）；ComfyUI 侧 `E:\ComfyUI\output`。

**顺带发现**：ComfyUI 0.46.0 **也内置了 ACE-Step 1.5 节点**（`comfy/ldm/ace/` 全套 + `comfy_extras/nodes_ace.py` 7323 B；`TextEncodeAceStepAudio1.5`、`EmptyAceStep1.5LatentAudio(seconds,batch_size)`）。**但 `E:\ComfyUI\models` 下匹配 acestep/ace_step/5Hz 的文件数 = 0** → 想在 ComfyUI 里跑 ACE-Step 得先拷权重。**现成能用的只有 `:8190` 那个服务。**

## 扫描覆盖（`absent` 是怎么得出的）

- `E:\ComfyUI\models\**` 全量递归（>1 KB 文件列全，共 32 个）
  - 有货：`diffusion_models` 6 文件 73,003,595,914 B / `text_encoders` 8 文件 49,795,634,333 B / `vae` 8 文件 9,494,170,068 B / `loras` 2 文件 1,956,192,992 B / `latent_upscale_models` 2 文件 995,778,752 B / `configs` 11 文件 24,103 B
  - **空占位（只有 `put_*_here`）**：audio_encoders、background_removal、checkpoints、clip、clip_vision、controlnet、detection、diffusers、embeddings、frame_interpolation、geometry_estimation、gligen、hypernetworks、model_patches、optical_flow、photomaker、style_models、unet、upscale_models、vae_approx
  - **任务里点名但实际不存在**：`video_models`、`LLM`、`LM`、`llm`（`Test-Path` 全 False）
- 其它 E 盘模型点：`E:\Unsloth\models`（4 个 qwen 文件）、`E:\Unsloth\hf`（只有 acestep `transformers_modules` 的 .py/.pyc + xet 日志，`hub` 下仅 CACHEDIR.TAG/.locks，**无大权重**）、`E:\Work\X-Theater\runtime\acestep\models`、`E:\MyLLM\models` 与 `E:\llm\upstream`（llama.cpp 系 LLM，与 5 目标无关，**未逐文件展开**）
- E 盘根目录 21 个子目录全部过了一遍名字：`.pnpm-store ComfyUI Cs deepseek-harness dev-tools DTXY llm MyLLM "Program Files" sdcard SteamLibrary temp tmp tmp_ltxprobe Unsloth WindowsApps Work WpSystem XboxGames _archive`
- ACE-Step 服务只 `GET /health` + `/openapi.json`；`POST /music`、`/ref`、`/unload` **均未调用**

**本次没有任何一个目标判成 `absent` 或 `unclear`** —— 因为五个都找到了，且都认得出来。

## 限制（`limitations`，务必连同结论一起引用）

1. 未跑任何生成/写请求 → minimax H3 与 LTX-2.5 的"能不能跑"除历史 evidence 外**无本次实测**；`videoFeasibility16GB` **整节 `source=inferred`**，不得当实测引用。
2. minimax H3 **没有任何 vram_peak 历史数据**（LTX-2.5 有），其显存可行性纯靠体积+量化+节点推断。
3. `ComfyUI-Manager\config.ini` 在预期路径确实 **MISSING** —— 真实配置在 `E:\ComfyUI\user\__manager\config.ini`（558 B，mtime 2026-12-03T18:09:05+08:00）。本次已核其 **18 个字段名**：`preview_method / git_exe / use_uv / channel_url / share_option / bypass_ssl / file_logging / component_policy / update_policy / windows_selector_event_loop_policy / model_download_by_agent / downgrade_blacklist / security_level / always_lazy_install / network_mode / db_mode / allow_git_url_install / allow_pip_install / allow_flagged_nodepack_install` —— **零个凭证类字段名**（无 key/token/secret/password/auth/cookie/credential）。这条比初版收紧了：不只"没在 custom_nodes 里看到"，而是"实际配置文件里也没有"。仍未排除别处另有配置。
4. `E:\MyLLM\models`、`E:\llm\upstream` 未逐文件展开；`E:\Unsloth` 只列目录名与文件大小，未读任何 json 凭证内容。
5. ComfyUI git commit 未复测，沿用 12-03 的 `a20552b5`。
6. `ref_key.txt`(48 B) / `srv.b64`(22410 B) / `E:\Unsloth\api-key.json` **仅确认存在未读** → 不能排除其中含 cloud API key；只能说"未在已扫配置路径里以明文键名出现"。
7. PS 5.1 `ConvertFrom-Json` 解析 5.6 MB Manager 缓存返回 0 pack（工具上限），已改用原始文本正则规避；**结论未依赖那个 0 值**。
8. `E:\ComfyUI\comfy\ldm\*` 的文件名/字节数是 `Get-ChildItem` 实测，未逐行读源码 → "自带实现"判据基于目录+import+`api_key` 计数，未做全文件审计。

---

## 被本次实测改写的旧结论（`supersedes[]`）

**纪律**：过期证据**不静默替换、不原地改写**。`docs/attest/` 里 12-03 的那几个文件是当时的现场证据，只能被引用、不能被改写 —— 本次审计**一个字节都没动过它们**（机器可读记录见 JSON 的 `supersedes[]` / `oldFilesNotModified` / `oldFilesUntouched`）。

| 旧文件 | 旧结论（逐字） | 本次实测值 | observedAt |
|---|---|---|---|
| `geekpro-2026-12-03.json` L36 + L49 | 「ComfyUI-Manager **未安装**（custom_nodes 仅 ComfyUI-GGUF@9ecc3c4，pip 无 comfyui-manager）→ Manager 路由 404 是『没装』而非『没开 flag』；B2 需 clone + --enable-manager 重启才能验，本次未做」；`"manager_installed": false` | Manager **已装**：`custom_nodes\ComfyUI-Manager` 有自己的 `.git`，短 commit **`967de883`**（完整 `967de883db87b4da4be310b90b654d4f573adda7`）；`GET /manager/version` → **200 正文 `V3.44`**；`comfyui_manager` 仍不在 site-packages（裸 git clone 非 pip） | 2026-12-04T09:11:47+08:00 |
| `geekpro-2026-12-03.json` L29 + L20/L22/L23 | 「**Manager 路由全 404** → 真机上也未加 `--enable-manager`（印证默认关闭），B2 仍未解除，v1 Manager 只读裁剪成立」；routes 里 `/manager/version:404`、`/customnode/getlist:404`、`/externalmodel/getlist:404` | `/manager/version` → **200 `V3.44`**；`/customnode/getlist` → **500**；`/externalmodel/getlist` → **500**；带 `?mode=cache` 两者 → 200（getlist body 5,655,831 B）。**但 `/v2/manager/version` 仍 404、`/version` 仍 404、`/v2/*` 整个不存在** | 2026-12-04T09:11:47+08:00 |
| `geekpro-2026-12-03.json` L44 | `"launch_args": "main.py --listen 0.0.0.0 --port 8188 --preview-method none"` | PID 36848 实际命令行末尾**多了 `--enable-manager`** | 2026-12-04T09:11:47+08:00 |
| `geekpro-2026-12-03.json` L46–L48 | `"custom_nodes": { "ComfyUI-GGUF": "9ecc3c4" }` | 子目录现为 `ComfyUI-GGUF, ComfyUI-Manager, __pycache__` → 真节点 **2 个**，与 `GET /customnode/installed` 的 2 条吻合 | 2026-12-04T09:11:47+08:00 |
| `unsloth-geekpro-2026-12-03.json` L5 + L49 | `"running": false`；`next_action`:「启动 `E:\Unsloth\app\unsloth-studio.exe`（当前未运行）后 GET /openapi.json —— 单个动作大概率直接关闭 B3…」 | unsloth-studio **正在跑**：PID 18912，`...\studio\backend\run.py --host 127.0.0.1 --port 8889 --parallel 4 --frontend ...\dist --no-cloudflare --no-secure`，`127.0.0.1:8889` 在 LISTEN | 2026-12-04T09:11:47+08:00 |
| `gen-geekpro-2026-12-03.json` L57 + L92 | `"file": "qwen-image-2.1-turbo-Q5_K_M.gguf"`；`"unet_name": "qwen-image-2.1-turbo-Q5_K_M.gguf"` | `E:\ComfyUI\models\diffusion_models` 下**没有**这个文件名；实际是 `qwen-image-2.1-Q5_K_M.gguf`（5,390,223,168 B，mtime 2026-11-21T03:04:50）。带 `-turbo` 的同字节文件（5,390,223,168 B）只在 `E:\Unsloth\models`（mtime 2026-11-09T17:45:13） | 2026-12-04T09:11:47+08:00 |

### 归因必须写清：这些不是"旧文件写错了"

前四条**不是矛盾，也不是我发现了旧 attest 的错误**。旧结论在它自己的 `probedAt`（12-03 15:40:01）是**正确的**。是**我们自己的 ops 线**在 12-03 18:17:12 按 B2 取证目标执行了 `git clone ComfyUI-Manager` + 停 PID 28688/4548 + 「原参数 + `--enable-manager` 重启」，把系统改了 —— 那次动作**当时就已经**记在 [`manager-geekpro-2026-12-03.json`](./manager-geekpro-2026-12-03.json)（`install/commit` = `967de883db87…`、`install/manager_reported_version` = `V3.44`、`install/launch_cmd` 已含 `--enable-manager`）。

> 所以正确的说法是：**`geekpro-2026-12-03.json` 的 Manager 结论是时间受限的（只对 12-03 15:40 之前成立），被同一天 18:17 自家安装动作超越；本次 12-04 只是复验它仍然成立。** 别说成「12-03 那份写错了」，也别说成「本次发现了不一致」——那是自家改动，不是第三方漂移。

第五条同理：那条 `next_action` 已被 **unsloth 线**做掉（同目录有 `unsloth-openapi-2026-12-03.json`，178,241 B，mtime 12-03 18:18:16）。本次**只从进程表复验**，未访问它的任何端点、未动那个进程。

### 最后一条是"存疑"，不是"改写"

`qwen-image-2.1-turbo-Q5_K_M.gguf` 这条 JSON 里标的是 `kind:"discrepancy-not-a-verdict"` —— **不判旧记录对错**。它记的是当时那次真跑所用的名字，完全可能在跑完之后被改名或另放（ComfyUI 侧那个 mtime 是 11-21，晚于 Unsloth 侧的 11-09）。标注它的唯一目的是**风险**：现在照抄这个 `unet_name` 进 ComfyUI 会加载失败。旧文件保持原样。

### 一条被本次实测**收紧**的自家限定（不是旧结论，是我自己初版偏松）

初版我写「`ComfyUI-Manager\config.ini` 在预期路径 MISSING，无法排除配置写在别处」。本次顺着 `manager-geekpro-2026-12-03.json` 里的 `manager_config_ini/path` 找到真实配置 **`E:\ComfyUI\user\__manager\config.ini`（558 B）**，核了全部 **18 个字段名，零个凭证类字段**（无 key/token/secret/password/auth/cookie/credential）。于是这条从"没在 custom_nodes 看到"升级为"**实际配置文件里也没有**"。同时它也解释了 `getlist` 为什么必须带 `?mode=cache`：配置里 `db_mode=cache`。

> 顺带纠正我自己的一处表述风险：**别说"Manager 路由都通了"**。真实形状是**裸路径 V3.44 可用、`/v2/*` 整个不存在**（V3.44 是裸路径版，不是 V2 API）。"路由全 404"当时只对了一半，现在别说反也一样错。

### 必须原样保留的诚实限定（不得在转述中被磨圆）

> **「本地不需要 API key」的准确说法是「未在已扫配置路径里以明文键名出现」。**
>
> `ref_key.txt`(48 B) / `srv.b64`(22410 B) / `E:\Unsloth\api-key.json` 这三个文件**我没有读**（`api-key.json` 由另一条线按用户授权处理，另两个仍然不要动）。因此**不能排除 key 藏在这些未读文件里**；只能说没在已扫路径里以明文键名出现。
>
> 转述时不得简化成「不需要 key」/「没有 key」/「本机无凭证」。机器可读副本见 JSON 字段 `localNoApiKeyClaim_verbatim`，与 limitations[5] 互为印证。

