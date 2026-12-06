# Unsloth Studio @ geekpro — 取证笔记 2026-12-04

机器 `Liang-GeekPro`（`jianz@100.100.140.75`，RTX 5060 Ti 16G，zh-CN Windows / ACP=GBK）。
被测：`studio backend run.py` PID **18912**，`--host 127.0.0.1 --port 8889 --parallel 4 --no-cloudflare --no-secure`，`version 2026.11.4` / `studio_version v0.1.917-beta`，OpenAPI 3.1.0 **605 paths**（sha256 `E33508312B42DCCEEEF2AC8534C225E32296E9D058B80B9EA26A29FE2F70390C`）。

原始证据（含 `commandLog` 逐条命令、`source` 标注、`limitations`）在同目录 [studio-geekpro-2026-12-04.json](</home/jianzengliang/MyWork/DSH-Phone/plugin/docs/attest/studio-geekpro-2026-12-04.json>)。
观测窗口 `2026-12-04 07:59:32 +08:00 → 10:43:18 +08:00`（机器时钟，Asia/Shanghai）。密钥全程只以 `Bearer <redacted:len=43>` 形式出现，未落任何文件/日志。

---

## 0. 先说两件必须马上知道的事

### 🔴 RED — Studio 的 LAN 监听是持久化自动开启的，而且真的被别的机器连通了
- PID 18912 实测持有两个监听：**`127.0.0.1:8889`**（主）+ **`192.168.1.211:8888`**（LAN 口）。
- **端口是 8888 不是 8889**：上一轮 [unsloth-openapi-2026-12-03.json](</home/jianzengliang/MyWork/DSH-Phone/plugin/docs/attest/unsloth-openapi-2026-12-03.json>) 里 `listener.binds` 记的 `192.168.1.211:8889` **是错的** —— 8889 只在 loopback 上监听，从 LAN 打过去是 6s 超时（被 drop，连 refused 都不是），从机器自己打也是"无法连接到远程服务器"。
  根因在 `utils/lan_access_settings.py:23-24`：`DEFAULT_LAN_ACCESS_PORT=8888`、`LAST_LAN_ACCESS_PORT=8908`，无自定义端口时 `lan_access_port_candidates()` 返回 `range(8888, 8909)`，`start_lan_listener` 取第一个能 bind 的。**所以 LAN 端口会随端口争用漂移，两侧都不能硬编码，必须探测。**
- `app_settings.lan_access_auto_start = true`（2026-11-09 写入，我没改）⇒ **每次启动都会自动重开这个 LAN 口**。
- 从同网段的另一台机器（`192.168.1.10`）实测：`TCP 192.168.1.211:8888 OPEN 5ms`，HTTP 直接通。
- 免鉴权就能从 LAN 拿到：`/`（SPA）、`/api/health`、`/api/auth/status`、**`/openapi.json` 整份 1,213,872 字节 / 605 条 path**。
- 但**不是零鉴权裸奔**：`/api/train/*`、`/v1/*`、`/api/models/local`、`/props`、`/version`、`/api/inference/loaded-models`、`/api/auth/api-keys`、`/api/settings/lan-access` 全部 **401**。`keyless_api_access_scope` 在库里根本不存在 → 取源码默认 `off`；实测差分（三条 `_INFERENCE_ROUTES` 里的路径免鉴权在 loopback 与 LAN 两个口都是 401）证明它确实没被打开。
  ⇒ 启动横幅那句 `Only on trusted networks -- anyone who reaches this machine can use Unsloth.`（`startup_banner.py:208`）**言过其实**：能"到达"不等于能"使用"，训练/推理控制面仍要 Bearer key。
- 一条真正的免鉴权能力面：**`/api/hub/proxy/{token}/{path}`（openapi `security: null`）**。而那个 token 由免鉴权的 `/api/health` 直接下发（`hub_proxy:"/api/hub/proxy/dbf2ddcca850"`）。实测无 key `GET /api/hub/proxy/dbf2ddcca850/` → **200 / 18,651 B 的 hf-mirror 首页 HTML**；换错 token → 409 `The Hub endpoint changed.`（说明 token 真被校验）。⇒ 任何 LAN 主机可自取 token 把它当匿名 HF 中继用。判黄偏红。
- **Cloudflare 隧道没有在跑**：`cloudflared` 进程 0 个、命令行里有 `--no-cloudflare --no-secure`、鉴权 `/api/health` 回 `cloudflare_url:null / secure:false`、`remote_access_auto_start=false`。代码路径确实存在（`cloudflare_tunnel.py:23` 匹配 `*.trycloudflare.com`），只是没启用。

### 🟠 AMBER — Studio 的基础解释器目录是个 junction，**从 ssh 打不进去**（我一度判成 RED，已自纠）
`E:\Unsloth\uv-python\cpython-3.13-windows-x86_64-none` `Attributes = Directory, ReparsePoint`，`fsutil` 显示它是**装入点** → `\??\E:\Unsloth\uv-python\cpython-3.13.17-windows-x86_64-none`（目标完好，14 个子项）。

| 试的东西 | 结果 |
|---|---|
| `cpython-3.13-windows-x86_64-none\python.exe -c "print(1+1)"`（junction 路径） | **无法遍历该路径，因为它包含不受信任的装入点** rc=1 |
| 绕过 junction 直接跑 `cpython-3.13.17-...\python.exe` | 输出 `4`，rc=0 ✅ |
| venv shim `unsloth_studio\Scripts\python.exe` | `uv trampoline failed to spawn Python child process / entity not found` rc=1 |
| 对照 `cpython-3.12.15-...\python.exe` | 输出 `8`，rc=0 ✅ |

**自纠**：我一开始把它报成"Studio 重启可能拉不回来"，**这个推断过头了**。`nvidia-smi --query-compute-apps` 把 PID 18912 的镜像解析成 **`E:\Unsloth\uv-python\cpython-3.13.17-windows-x86_64-none\python.exe`**（junction 的真实目标），而直接跑那个文件在我这上下文里 rc=0 成功 —— 文件在、能起、2026-12-03 18:10 桌面启动方也确实经由 junction 成功拉起过。`ERROR_UNTRUSTED_MOUNT_POINT` 只挡了我这个 ssh 网络登录令牌。

真正有价值的两条结论是：
- **对运维**：任何**经 ssh/远程**去操作 Studio 解释器的自动化都会撞这堵墙（junction 路径不可遍历 + venv `Scripts\python.exe` shim 起不来）⇒ 必须改用 junction 目标的绝对路径 `cpython-3.13.17-windows-x86_64-none\python.exe`；桌面/交互会话不受影响。
- **对进程识别（fleet 线能用）**：`Win32_Process.ExecutablePath` / `Get-Process .Path` 给你的是 **junction 路径**（`cpython-3.13-windows-x86_64-none\python.exe`），真实镜像却是 `cpython-3.13.17-...`；而 **ACE-Step(11848) 与 ComfyUI(36848) 用的是另一套 Python**（`C:\Users\jianz\AppData\Roaming\uv\python\cpython-3.12.13-windows-x86_64-none\python.exe`，根本不在 `E:\Unsloth\uv-python` 下）。按可执行文件路径区分这三条服务是可靠的。另外 `E:\Unsloth\uv-python\.temp\.tmpX0pX1D` 还留着一份 2026-11-20 未清理的 uv 暂存解释器，像是一次没跑完的安装。

**收尾体检**（10:43:18 +08:00）：无残留训练子进程 / 无 `uv pip` / `pip install` 在跑；GPU 回到基线 `6457 MiB / 0% / 32°C / 3.56 W`，compute apps 只有 SodaMusic(3636)、dwm(2268)、11848、36848、18912；18912 / 11848 / 36848 / 9644 全部存活；Studio 仍只有 `127.0.0.1:8889` + `192.168.1.211:8888` 两个监听。

---

## 1. job id 到底出现在哪 + `start_request_id → acknowledge` 的真实时序

**job id 的落点**（全部实测）：

| 位置 | 字段 |
|---|---|
| `POST /api/train/start` 响应 | `$.job_id`（真实模型 `TrainingJobResponse{job_id,status∈[pending\|queued\|error],message,error,error_code}`；**OpenAPI 把 200 写成空 schema `{}`，少写字段**） |
| `GET /api/train/start-requests/{id}` | `$.job_id`（`state=pending` 与 `state=rejected` 时**都已填充**） |
| `GET /api/train/status` / `/api/train/metrics` | `$.job_id` |
| `GET /api/train/runs` / `runs/{id}` | `$.runs[].id` / `$.run.id` |
| `GET\|POST /api/train/progress`（SSE） | 每帧 `data.job_id` |
| `POST /api/train/stop` | **不含 job_id**，只有 `{status,message}` |
| `/v1/fine_tuning/jobs` | `$.data[].id` = `'ft' + 同一个 job id` |

**时序（决定性实验）**：Windows 侧后台 job 发 `POST /api/train/start`（`start_request_id=dshf3-1796346891`），主线程掐表狂发 acknowledge：

```
t+ 1594ms  acknowledge → 409 {"detail":"Training start request is not ready to acknowledge"}
t+ 2843ms  GET  start-requests → state:"pending", job_id 已经可见
t+ 2854ms  acknowledge → 409        t+4093ms → 409        t+5344ms → 409
t+12324ms  POST /start 返回 → 200 {job_id, status:"queued"}
t+12361ms  GET  start-requests → state:"accepted"
t+12387ms  acknowledge → 200 {"status":"ok"}      ✅ 第一次成功
```

- **拿到 id（t+2.8s）远早于能 ack（t+12.4s）**。中间这段 = preflight 时长，跨度极大：同机两次分别 **5.0s / 55.4s**（含 HF 仓库校验），不可预测。
- preflight 期间的 acknowledge 是**硬失败 409**，不是"202 稍后再试"。⇒ 客户端**必须以 `POST /api/train/start` 自身返回作为 ack 闸门**，别拿 id 出现当闸门。
- acknowledge 幂等：accepted 之后再 ack 仍 200 `{"status":"ok"}`。
- ⚠️ **陷阱**：对 `state=rejected` 的记录 acknowledge **同样返回 200**（`core/training/training.py:1654` 只判 `state != "pending"`）。⇒ **不能用 ack 的状态码判断 start 有没有被接受，必须读 `state`**。
- 不带 `start_request_id` 时走 unmanaged 快路径，worker 立即自起、**没有 ack 握手**；带了 id 才会被卡在 "waiting for acknowledgement"。
- 顺带测到的必填与未声明响应：必填 `model_name`/`training_type`/`format_type`；`training_type` 是三值 Literal（`'LoRA/QLoRA'|'Full Finetuning'|'Continued Pretraining'`，**OpenAPI 只写 string 没有 enum**，传 `lora` → 422）；未知 `model_name` → **404 `hf_model_verification_failed`**（OpenAPI 未声明 404）。
- `stop` 的校验：`expected_job_id` 必填（缺了 422），**但 idle 时完全不比对** —— 拿一个不存在的 id 打过去照样 200 `{"status":"idle"}`，陈旧 id 被静默接受。

## 2. `stop{save:true}` 到底有没有落 checkpoint —— **没证实（`source: null`）**

协议侧我测到了"要存盘"：`POST /api/train/stop {expected_job_id, save:true}` → **200 `{"status":"stopped","message":"Stop requested. Training will stop at the next safe step."}`（31ms）**，随后 `status` 显示 `phase:"finalizing"` / `message:"Stopping training and saving checkpoint..."`，服务端日志记 `Stop requested: save=True outcome=stopped`。

**但落盘侧拿不到任何证据**，因为训练子进程从没跑到任何 step：两条 run 都是 `status:"error" / final_step:0 / output_dir:null / artifacts_available:false`；`E:\Unsloth\studio\outputs` 递归 **0 个文件**；`/v1/fine_tuning/jobs/ftjob_.../checkpoints` → `{"object":"list","data":[],"has_more":false}`。**显存释放耗时同样不可测**（worker 没加载过模型，`nvidia-smi` 只有 6258→6441→6258 MiB 的噪声级波动）。

**卡在哪一步，说清楚**：卡在 `import unsloth`。日志里的完整 traceback：

```
core/training/worker.py:4899  run_training_process  → from core.training.trainer import UnslothTrainer
core/training/trainer.py:46   → from unsloth import FastLanguageModel, ...
unsloth/__init__.py:2161 → _gpu_init.py:845 → models/__init__.py:12 → models/llama.py:1084
unsloth/models/llama.py:1084  @torch.compile(fullgraph=False, dynamic=True, options=...)
torch/__init__.py:2836 → torch/_inductor/kernel/mm_grouped.py:142 load_kernel_template("cutedsl_mm_grouped")
torch/_inductor/utils.py:4770 return f.read()
→ UnicodeDecodeError: 'gbk' codec can't decode byte 0x94 in position 618: illegal multibyte sequence
```

同一异常独立出现在 `POST /api/train/token-preview`（422，59.1s，同一个 byte/position）和两条 `training_runs.error` 里，日志共 **10 次**。这是 **zh-CN Windows(ACP=GBK) + 未设 `PYTHONUTF8` 下 torch 侧读模板不带 encoding 的缺陷**，与请求姿势无关。

**关于"是 CUDA 混合加载不是编码"这一说的对账**（谁对不重要，摊开证据）：
- 当前 server 日志的特征词计数：`UnicodeDecodeError` **10**、`Failed to import ML libraries` **2**、而 `undefined symbol` / `cudnnGetLibConfig` / `c10_cuda` / `dll load failed` / `OSError` / `ImportError` **全部 0**。
- "进程 env 被注入过"这半是**真的**：`CUDA v12.8\bin` 与 `libnvvp` 出现在 18912 的进程 PATH 里，却**既不在 Machine PATH 也不在 User PATH** ⇒ 拉起方（桌面/Tauri 启动器，父进程 33620）改过 env。
- 但"注入 `torch/lib` 导致混合加载"这半没有证据：Machine/User/进程三层 PATH 里**都没有任何 torch 目录**；Studio 源码里的 DLL 注入（`main.py:216` / `core/training/worker.py:1304` 的 `os.add_dll_directory`，`main.py:228` / `worker.py:4590` 的 PATH 前置）都是**ROCm 专用分支**（注释原文 `replicate main.py's ROCm DLL setup`，找 `amdhip64.dll`），CUDA 平台走不到；且 torch 在父进程里加载正常（`/api/train/hardware` 回 `backend:"cuda"` + 真实显存读数）。
- 我**没能排除**它：本想用 Studio 自己的解释器在子进程里跑 `import unsloth`（带/不带 `-X utf8`）看修好编码后是否撞上 `cudnnGetLibConfig`，但那条路被上面的 junction 封死了（见第 0 节）。要闭合需要授权：以 `PYTHONUTF8=1` 重启 18912 后看能否过 import。

## 3. `/api/train/stream` —— **确认不存在**（不再是"没找到"）

三重证据：① OpenAPI 全量 **605** 条 path 里正则 `^/api/train/stream$` **命中 0**（含 `stream` 的只有 5 条：`/api/export/logs/stream`、`/api/inference/generate/stream`、`/api/library/items/stream`、`/api/library/items/stream-url`、`/v1/generate/stream`；`/api/train/*` 前缀下 29 条无一叫 stream）；② `studio/backend` 递归 **997 个 .py** grep `api/train/stream` **命中 0**；③ HTTP 六方法实测：`GET` → **404 `{"detail":"API endpoint not found"}`**，`POST/PUT/DELETE/HEAD/OPTIONS` → 405。

⚠️ **顺手纠一个容易踩的方法论坑**：405 **不表示存在**。对照实验里 `POST /api/train/zzz-nope`、`/api/train/streamx`、`/api/train/zzz/deep/path`、`/api/health`、`/zzz-nope` **全是 405**，而确实存在的 `POST /api/train/start` → 401。真正的判据是 `401/400/422 = 该 POST 路由存在`、`GET 404 "API endpoint not found" = 该路径无 GET 路由`。

**真正的训练进度流是 `POST /api/train/progress`**（`operationId stream_training_progress_api_train_progress_post`），实测 **GET 也能出 SSE**（`retry: 3000` / `id: 0` / `event: progress`，data 含 `job_id, step, total_steps, loss, learning_rate, progress_percent, epoch, eta_seconds, grad_norm, num_tokens, eval_loss`）—— OpenAPI 只登记了 POST，方法上也少写。

## 4. `allow_pip_install` 的 loopback 放行路径 —— **这个键在 Studio 里不存在**

- 递归扫 `site-packages/{studio,unsloth_cli,unsloth,unsloth_zoo}` + `prebuilt_core.py` + `install_python_stack.py` 共 **1611 个文件**：`allow_pip_install` / `allowPipInstall` / `ALLOW_PIP_INSTALL` / `pipInstall` **全部 0 命中**；OpenAPI 里出现次数 **0**。
- 它是 **ComfyUI-Manager 的 `config.ini` 键**（对应 [manager-geekpro-2026-12-03.json](</home/jianzengliang/MyWork/DSH-Phone/plugin/docs/attest/manager-geekpro-2026-12-03.json>) 与 `plugin/dsh-media-core/src/fleet/manager.mjs:336`）。
- Studio 侧**真正会跑 pip 的路径**（都无 `allow_pip_install` 闸门、也无 loopback 判据）：`core/training/worker.py:1701/1708`（训练期 kernel wheel，`uv pip install` / `python -m pip install`，受 `allow_source_build`/`wheel_only` 管）、`POST /api/inference/install-latest-transformers`（Bearer 必填，描述原文 `A pip install runs off-loop`）、`utils/mlx_repair.py`（仅 macOS）、`install_python_stack.py`（安装器非 API）。
  Studio 里唯一真实的"loopback 自动放行"是 `utils/host_policy.py` 的 `apply_stdio_mcp_loopback_default`：loopback bind 时自动置 `UNSLOTH_STUDIO_ALLOW_STDIO_MCP=1` —— 跟 pip 无关。
- **127.0.0.1 的请求能不能走到 pip 路径？测了，走不到**：`POST /api/inference/install-latest-transformers` 带假版本 `0.0.0-dsh-forensic-nonexistent` → **400 `Could not verify the latest transformers release on PyPI.`**，服务端先对 PyPI latest 二次校验，假版本在碰 pip 之前就退出；不带 key → 401。**没装任何东西**（`transformers-5.5.0.dist-info` 仍是唯一 dist）。
- 顺带把 ComfyUI-Manager 那条**只读**补上（`E:\ComfyUI\user\__manager\config.ini`，558B，mtime 2026-12-03 18:09:05）：`allow_pip_install=False`、`allow_git_url_install=False`、`security_level=normal`、`network_mode=public`。源码闸门 `glob/manager_server.py:1695` → `manager_server.py:92-100 is_dedicated_install_allowed = bool(flag) and is_loopback(listen)` → `manager_util.py:60-61`（**所有** `--listen` 地址必须都是 loopback）。⇒ **两条件 AND**；本机 ComfyUI 是 `0.0.0.0:8188`，所以**即便把 flag 改成 true 也走不到 pip**。这把设计文档里标"未验证（源码约束）"的那条升级成了源码实证，但**仍未做开启实验**（要停机重启 ComfyUI，禁碰项，未获授权）。全程只 `Get-Content`，未向 `:8188` 发过任何请求。

## 5. Studio 有没有 `/v2/*` —— **没有，而且"200"是假阳性**

- OpenAPI `^/v2` 命中 **0**（605 条里）；后端源码无 `/v2` router。
- 实测 `GET /v2`、`/v2/`、`/v2/prompts`、`/v2/system_stats`、`/v2/object_info`、`/v2/history`、`/v2/view`、`/v2/extensions`、`/v2/models`、`/v2/api`、`/v2/manager`、`/v2/version`、`/v2/prompt_server`、`/v2/manager/version`、`/v2/manager/queue/install_model` **全部 200 / `text/html` / 13,471 字节** —— 与控制组 `GET /` 和 `GET /zzz-definitely-not-real-9x7` 的响应体 **sha256 完全相同**（前缀 `57acff93ecbc9709`）。⇒ **SPA catch-all 兜底吐 index.html，不是 `/v2` API。不能据此说"存在"。**
- 同一服务的 `/v1/*` 是真路由（59 条 path，`GET /v1/models` → 200 JSON），所以这不是全局 catch-all 的错觉。
- **没有照抄 ComfyUI-Manager 的"`/v2` 恒 404"** —— 那是另一台服务的结论，本条独立测得。

## 6. `/v1/fine_tuning` —— **一套引擎两张皮**（不是两套系统，也不是等价镜像）

- **是 OpenAI 兼容面**：`FineTuningJobCreate` 就是 `model/training_file(必填)/validation_file/hyperparameters/method/suffix/seed/integrations/metadata`；空 body → 400 `{"error":{"message":"body: Field required","type":"invalid_request_error"}}`；列表回 `{"object":"list","data":[...],"has_more":false}`；job 对象带 `object:"fine_tuning.job"` / `organization_id:"unsloth-studio"` / `method:{type:"supervised",...}` / `result_files` / `trained_tokens`；未知 id → 404 `No such fine-tuning job: ftfake-job-123`（`not_found_error`）；对失败 job cancel → 400 `has already failed`。`/v1/files` 也在（供 `training_file`）。
- **同底层的铁证**（同一轮跑出来的）：我用 `POST /api/train/start` 起的 `job_20261204_091506_29927100`，`GET /v1/fine_tuning/jobs` 里立刻出现 `ftjob_20261204_091506_29927100`（同时间戳+同 hex，只换前缀）；`/events` 回 `ftevent_job_20261204_091506_29927100_end`（**内部 job id 原样出现在事件 id 里**）；`/api/train/runs/{run_id}` 描述的是同一次运行；库里就有映射表 **`openai_fine_tuning_aliases(alias, run_id, account_id, created_at, created_ns)`**。
- **但这张皮有损**：`/v1` 的 `hyperparameters` 只回显 `n_epochs/batch_size/learning_rate_multiplier`，我传的 `lora_r=8 / lora_alpha=16 / learning_rate='2e-4' / optim='adamw_8bit' / max_seq_length=64` **在 `/v1` 面全看不到**。另有非 OpenAI 标准的 `/pause`、`/resume`（**两者共用同一 handler**，operationId 同为 `pause_or_resume_fine_tuning_job_*`）、`/checkpoints`、`/events`。7 条 path 全部 `security=[HTTPBearer]`。
- ⇒ **给插件的建议**：写操作一律走 `/api/train/*`（字段全、语义显式）；`/v1/fine_tuning/*` 只当第三方 OpenAI 客户端的兼容入口，**别拿它的 `hyperparameters` 做回读校验**。

## 7. `health.chat_only` 的实际效果 —— **它不是开关，探测前恒为 true**

- `chat_only` 不是配置项，是硬件探测的运行时判定：`main.py:2448` 写得很直白 —— `'chat_only': snapshot[0] if snapshot is not None else True`，注释原文 *"Literal True when there is no snapshot, **not a CHAT_ONLY read**"*；`main.py:2479` 再补一句 *"chat_only above is the pre-detection default, **not a measurement**; clients should re-read."*；`utils/lifespan_shutdown.py:49-51` 关停时把它设回 `True` 并清 reason。
- **自然实验**（我全程没写任何配置）：本轮第一次 `GET /api/health` → `chat_only:true` + `hardware_detecting:true` + `hardware_detection_deferred:true`；随后调了一次 `GET /api/train/hardware` 触发探测 → 之后所有请求 `chat_only:false` 且那两个 key 从鉴权响应里消失。**上一轮看到的 `chat_only:true` 是默认值，不是测量结果。**
- **端点行为差分（免鉴权 vs 鉴权）**：免鉴权只有 15 个字段（`status/timestamp/service/chat_only/desktop_protocol_version/desktop_manageability_version/supports_desktop_auth/supports_desktop_backend_ownership/studio_root_id/native_path_leases_supported/hf_endpoint/hf_datasets_server/hub_source/hub_proxy/datasets_server_proxy`）；鉴权多 13 个（`version/studio_version/cloudflare_url/server_url/secure/chat_only_reason/video_cpu_opt_in/cpu_training/chat_only_detail/chat_only_hint/device_type/apple_silicon/file_manager`）。⇒ **`chat_only` 的"为什么"（reason/detail/hint，会指纹化主机暴露方式）只在鉴权后可见，免鉴权只有一个裸布尔**。`?detect_hardware=true` 无 key → 401 `Authentication required`。
- **它不 gate 任何训练端点**（本机 `DEVICE=cuda`）：`routes/training.py:1326` 是 `/api/train*` 里唯一读它的地方，且只在 `DEVICE==CPU && trains_on_cpu(reason)` 时用来拒 image/audio/embedding/decision/drafter。灰化 Train/Export 是**前端**行为（`utils/hardware/hardware.py` 76 处引用、`utils/mlx_repair.py:421` 文案 `Train/Export enabled (reload the page)`）。
- ⇒ **插件不能拿 `/api/health` 的 `chat_only` 当"训练能不能用"的判据**（探测完成前恒 true，且不受任何配置控制）；要判可用性应读鉴权面的 `cpu_training`/`device_type`，或直接探 `/api/train/hardware`。

---

## 留在机器上的东西与最终处置（清理方案由 lead 拍板，11:04 +08:00 复核）

| 东西 | 位置 | 大小 | 处置 |
|---|---|---|---|
| 两条失败 run | `E:\Unsloth\studio\studio.db` 表 `training_runs`（`job_20261204_090437_26a8d6a3`、`job_20261204_091506_29927100`，均 `error`/`final_step:0`/`output_dir:null`） | — | **保留**（lead：这是 gbk 根因的唯一现场，删了就只剩转述）。API 复核仍在：`/api/train/runs` → `runs_total=2`，`/v1/fine_tuning/jobs` 两条 `ftjob_` 别名 `status=failed` |
| HF 缓存（只下了元数据） | `E:\Unsloth\hf\hub\models--unsloth--Qwen2.5-0.5B-Instruct` | **801 B / 3 文件** | **保留**（lead：无害，且"权重从没下载"本身就是证据） |
| 我建的训练数据集 | `E:\Unsloth\studio\assets\datasets\dsh_forensic_mini.jsonl` | 372 B（09:01:53 建） | **已删**，`Test-Path` 复核 False |
| 取证脚本/中间件 | `C:\Users\jianz\AppData\Local\Temp\dsh-forensic\**` | 41 文件 / 4,065,403 B | **已删**（11:03），`Test-Path` 复核 False |
| checkpoint | — | **0**（`outputs` 递归 0 文件） | 从未产生 |

**删除前做了归属核对**（不是一删了之）：41 个文件的 `CreationTime` 全部落在 `2026-12-04 08:03:47–10:11:45`（本会话窗口内），目录内 `api-key` 命名文件命中 **0** 个 ⇒ 确认全是我本轮建的、且不含密钥。删除前两道闸：`[IO.Path]::GetFullPath` 全等于目标路径、`CreationTime >= 2026-12-04`，任一不满足即 ABORT。**只删这一个目录** —— 同级的 Studio 自己的 `Temp\unsloth-studio`（2026-11-09）与其余 **102 个** `dsh-*` 目录全部复核仍在，未误伤。删后 PID 18912 / 11848 / 36848 / 9644 全部存活。

**纪律**：未动 ACE-Step(11848) / ComfyUI(36848, `0.0.0.0:8188`) / PID 9644（Tailscale `100.100.140.75:8888`）；未 pip 安装任何东西（已用 dist-info 清单反证）；**未改任何持久配置**（`app_settings` 那 10 个键的取值与 mtime 都没被我碰过，所以不存在"改了就还原"的证据需求）；未 kill 任何进程；删除操作只针对上述两个我自己创建的路径。
**密钥状态**：沿用既有 `id=1 / name=local-verify / key_prefix=c9545d0d / is_active=true`，`last_used_at` 随我的调用持续推进；**未新签发、未撤销**；密钥只留在 `E:\Unsloth\api-key.json`，脚本在该机本地读文件，未外传、未落任何文件与日志。

## 还没做完的（都写进了 `limitations`，共 13 条）

1. **`stop{save:true}` 是否真落 checkpoint —— 未闭合，等用户拍 (b)**。lead 已裁定：**不批 (a)（以 `PYTHONUTF8=1` 重启 18912），也不要自动化自己去重启** —— 这台机上 venv trampoline 是坏的（`pyvenv.cfg home` 指向那个从 ssh 不可遍历的 junction 目录），Studio 又是 GUI 拉起的服务，**重启失败的代价付不起**（它一挂，fleet 侧全部取证与 M4 训练面同时没）。改走 **(b)：由人在交互会话里跑一条 `import unsloth` 实验**（便宜且安全得多）。待跑的两条对照：
   ```
   # 预期：撞 gbk（复现本轮）
   E:\Unsloth\uv-python\cpython-3.13.17-windows-x86_64-none\python.exe -c "import unsloth;print(unsloth.__version__)"
   # 预期：编码问题解决；若此时冒出 undefined symbol / cudnnGetLibConfig，CUDA 混合加载那条假设才成立
   E:\Unsloth\uv-python\cpython-3.13.17-windows-x86_64-none\python.exe -X utf8 -c "import unsloth;print(unsloth.__version__)"
   ```
   注意**不要**用 `unsloth_studio\Scripts\python.exe`（uv trampoline 起不来，见第 0 节），要用 junction 目标的绝对路径。
2. `chat_only` **置位后的逐端点行为清单** —— 它不受配置控制，要置位必须重启进程（破坏性，未获授权）。
3. `allow_pip_install` 在 loopback 下的**真实放开实验** —— 需要停机改 ComfyUI 的 `config.ini` 并重启，属禁碰项。
4. Windows 防火墙里**实际放行 `192.168.1.211:8888` 的那条入站规则没定位到**（三 profile 全开、`DefaultInboundAction=NotConfigured`、8888/8889 端口规则 0 条、python/node ApplicationFilter 45 条但 PS 5.1 取不回关联属性）。跨机连通是实测事实，授权来源未查明。
5. `/api/hub/proxy` 未穷举是否转发任意非 HF host（没做 SSRF 越界尝试）。
6. `acknowledge` 的两个相邻情形未测（不存在的 id → 只测了 GET 404；并发双 start 抢 pending 槽 → 源码说会 409 `Training start already pending`，未实测）。
7. 训练只跑了 `LoRA/QLoRA` 一条；`Full Finetuning`/`Continued Pretraining` 与整个 diffusion 训练面（`/api/train/diffusion/*` 13 条 path）未触达。
8. Tailscale 面未测（Studio 未绑 `100.100.140.75`，那边打不过来 —— 这也是上一轮要靠 `ssh -L` 的缘故）。
