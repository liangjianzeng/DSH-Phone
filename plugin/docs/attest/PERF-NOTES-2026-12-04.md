# GeekPro 真机性能取证 — 2026-12-04

机器可读证据：[`perf-geekpro-2026-12-04.json`](</home/jianzengliang/MyWork/DSH-Phone/plugin/docs/attest/perf-geekpro-2026-12-04.json>)（`endpoint` / `observedAt`(+08:00) / `commandLog` / 每条指标 `source: measured|reported|null` / `limitations[]` / 每个派生值的 `derivation` 都在里面）
取证线：`geekpro-perf`（lead 之下），观测时刻 2026-12-04 07:47–10:40 +08:00
观测对象：`http://100.100.140.75:8188`（ComfyUI 0.46.0，`comfy_commit a20552b5…`，pid 36848，**共享常驻服务、全程未重启、未动配置**）

> 本文只写**这次真跑出来的东西**。测不到的写 `null` 并说明为什么，没有一条是估出来的。
> JSON 字段名用反引号给出，便于逐条回查。

---

## 0. 口径（先说清楚，后面所有数字都按这个读）

| 用途 | 用什么 | 为什么 |
|---|---|---|
| 状态 / 时间戳 / 产物指针（主观测面） | `GET /api/jobs`、`GET /api/jobs/{prompt_id}` | 唯一同时给 `status`、`create_time`、`execution_start_time`、`execution_end_time`、`preview_output`、`execution_error` 的接口 |
| 逐节点耗时 | WS `/ws?clientId=` 的 `executing` 事件差分 | **`/api/jobs` 与 `/history` 里没有任何逐节点时间戳**（每 job 只有 `execution_start` / `execution_cached{nodes}` / `execution_success` 三个带戳事件，实测）。这是 lead 要的"拿不到就明确写只能给整体"那一条 |
| 显存 | WDDM 性能计数器 `\GPU Process Memory(pid_*)\Dedicated Usage` + `\GPU Adapter Memory(*)\Dedicated Usage`，**5.00 Hz 实测** | `nvidia-smi --query-compute-apps=pid,used_memory` 在这台 WDDM 驱动上每个 pid 都是 `[N/A]`；`-lms` 被这个 build 拒绝。详见 `limitations[]` |
| debug 旁证 | `GET /queue`（位置五元组、无状态无时间戳）、`/history`、`/view` | 只用来交叉验证队列深度与产物字节 |

**`gpuMs` 的口径（本条为规则，见 §7）**：账本里的 `gpuMs` 三条历史值 `59126 / 36799 / 48183` 与 `execution_end_time − execution_start_time` **逐位相等**（`measurements.gpuMsCaliber.historicalArithmetic`，source: measured）。
⇒ **`gpuMs` 实为 execSpanMs（服务端墙钟跨度）；真实 GPU busy 时间未观测**（`measurements.gpuMsCaliber.gpuBusyTimeMs = null`）。字段名不在此处改，`RUN_FIELDS` 归账本线。

---

## 1. 首次加载代价分解 —— 结论：**那 ~22 s 不是加载，大头是文本编码器前向**

逐节点（WS `executing` 差分，同一客户端时钟，差分不受时钟偏移影响；本机测得 GeekPro 时钟比本机快 423 ms，HTTP RTT 16–30 ms）：

| 段 | 节点 | 实测跨度 | `source` |
|---|---|---|---|
| 文本编码（Qwen3-VL 8B int8，`CLIPLoader device=cpu`） | `TextEncodeQwenImage21` (4) | **25655–26525 ms**（4 次，均值 26088.8）；权重首触那次 29626 ms | measured |
| 采样 8 步 euler/simple | `KSampler` (6) | **8229–8775 ms**；steps=1 → 2233 ms；steps=4 → 5185 ms | measured |
| VAE 解码 | `VAEDecode` (7) | **194–213 ms**（权重冷加载那轮 510 ms） | measured |
| 存图 | `SaveImage` (8) | **27–35 ms**（一个 279 ms 离群值＝新建输出子目录首写） | measured |
| 三个 loader（命中缓存时） | (1)(2)(3) | **0 ms**（节点出现在 `execution_cached`，`executing` 流从不经过它们） | measured |

**每步代价（派生，`measurements.loadCostDecomposition.stepCostModel`）**：934.6 ms/步，固定开销 1298.4 ms。
推导：两点拟合过 steps=1 与 steps=8 的 node6 跨度 `slope=(8775−2233)/(8−1)`，`intercept=2233−slope`；steps=4 作免费校验点（预测 5037 / 实测 5185，差 2.9%）。

### 冷加载到底多少钱（`coldWeightLoadMs`）

办法：ComfyUI 的节点缓存与模型池都按 `folder+filename` 作键，所以**把权重复制成字节完全相同、换个文件名的副本**就必然是池未命中。三对副本的 sha256 与原件逐一比过，全部相等（`8BFD0F6E…452E8F` / `37C51FF4…457F5F` / `BB21F747…76B7C9`），实验后已删除（`cleanup`）。

| 冷加载对象 | loader 节点自身跨度（冷） | 同一文件热跑 |
|---|---|---|
| 8918 MiB 文本编码器 | **945 ms** | 0 ms（池命中） |
| 5141 MiB GGUF unet | **177 ms** | 0 ms |
| 644 MiB VAE | **291 ms** | 0 ms |

磁盘侧独立标定（`disk`）：**冷顺序读 1542.3 MiB/s**（14960 MiB 未打开过的文件 9700 ms；另一个未触碰文件 4967 MiB / 3212 ms = 1546.2 MiB/s 佐证），已缓存重读 5016.9 MiB/s。
⇒ **整个 8918 MiB 编码器文件的磁盘下限是 8918 / 1542.3 = 5.78 s**（`disk.coldDiskFloorForTextEncoderS`，source: derived）。
⇒ loader 节点跨度低于这个下限，与 safetensors 走 mmap 一致：loader 调用不读完所有字节，页在**第一次前向**时才缺页（node 4 由 25.7–26.5 s 升到 29.6 s，多出 +3.1 s 是 first-touch）。

> **被 2026-12-04 实测推翻（旧口径受限，不是抄错）**
> 旧文（`docs/dsh-multimodal-studio-plan.md:721`，写于 2026-12-03）逐字：
> 「**已定位、未验证的优化点**：8.7 GB int8 Qwen3-VL-8B 文本编码器的**冷加载**约占首图 59.5 s 中的 **22 s**，是首图最大单项；`QwenImage21Cache` 一类缓存节点理论上能压掉 warm 段的文本编码，**未验证**，不许先进验收或面板文案。」
> 现在：加载本身 **945 ms**；磁盘即便完全冷读也只能解释 **5.78 s**；剩下 22327−5780=16547 ms 归不到加载上，最合理是**一次性的进程/CUDA/建模初始化**，而这在没有重启权限（禁止）的前提下无法再次触发 ⇒ 该残差**记 `null`**（`measurements.loadCostDecomposition.leadEstimate22s.verdict`，含推导串）。
> **归因**：当时只有两个整体跨度（59126 与 36799）可减，没有逐节点、没有磁盘基线、也没有办法只让权重失配；在那套仪器下把残差算给"唯一不同的那个节点"是当时能做的正确推断，只是被这次新增的三件仪器（WS 逐节点、改名副本造成池未命中、磁盘吞吐）证伪。旧句里"缓存节点未验证"那一半不是被推翻，是被**填上**（见 §4）。
> **不动的**：`59126 / 36799 / 48183` 三个跨度本身与 59.5 s 首图 `wallMs` 都没被质疑，被改的只是它们内部的拆分。

**测不出来的（`measurements.loadCostDecomposition.unmeasurable`）**：REST 面给不出逐节点时间戳（实测确认），所以逐节点一律来自 WS 流；**真·冷启动不存在**——ComfyUI 是不可重启的共享服务，`/free`、`/interrupt`、清队列、kill 全部禁止，所以本文件**没有任何一条写成 cold start**（`limitations[no-cold-start]`）。

---

## 2. `queueWaitMs` —— 这次最有价值的一条，已实测（`measurements.queueWaitMs`）

定义：`queueWaitMs = execution_start_time − create_time`，两个戳都来自 `GET /api/jobs/{id}`（GeekPro 本机时钟，不涉跨机偏移）。做法：同一 prompt 连投 N 个 job 不等结果，seed 各不相同以保证每个都是真生成。

**512×512，N=8（`q512`）**

| 队列位次 | 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 |
|---|---|---|---|---|---|---|---|---|
| queueWaitMs | 1 | 9029 | 17596 | 26047 | 34824 | 43632 | 52285 | 60757 |
| serviceMs | 8710 | 8571 | 8206 | 8779 | 8563 | 8656 | 8237 | 8838 |

**P50 = 30435.5 / P95 = 57791.8 / max = 60757 ms**；service P50 = 8613.5 ms；全部 `completed`；`/queue` 观测到的峰值深度 8；提交 RTT 最大 28 ms。

**1024×1024，N=6（`q1024`）**

| 位次 | 0 | 1 | 2 | 3 | 4 | 5 |
|---|---|---|---|---|---|---|
| queueWaitMs | 2 | 46797 | 66233 | 85450 | 104974 | 124209 |
| serviceMs | 46467 | 19200 | 19003 | 19275 | 19005 | 19105 |

**P50 = 75841.5 / P95 = 119400.2 / max = 124209 ms**；稳态 service 19.0–19.3 s（第 0 个 46467 ms，因为它把文本编码前向也算进去了——与旧 attest 1024² 的 48183 ms 对得上）。

顺带钉死三件事实：
1. **队列是单 worker FIFO**：`priority` 是单调递增的提交计数器（32→39、40→45），等待随位次线性增长，斜率＝service 时间（`waitPerPosition`，source: derived，含比值推导）。
2. `status` 词表实测为 **`pending` / `in_progress` / `completed`**（provider 侧写状态机就按这三个）。
3. **队列为空时等待是 1–2 ms，不是 0**（本次每一次单发提交，以及三条历史 job，全都是 1–2 ms）。旧文「不许填 0」得到实测支持。

> **被 2026-12-04 实测填上（不是纠错）**
> 旧文（`docs/design-implementation.md:312`，2026-12-03）逐字：「**仍为 `null` 的两格**：真·冷启动 `wallMs` …、以及 `queueWaitMs`（本次无排队，`create_time → execution_start_time` 未观测到显著等待，不许填 0）。」
> ⇒ `queueWaitMs` 那一格从 `null` 变 `measured`；**真·冷启动 `wallMs` 仍是 `null`**（服务仍不可独占重启）。旧文没有任何一条被写错。

旁证：`queueWaitMs_pollObserved` 是我自己 250 ms 轮询看到的滞留，末位 job 会被轮询粒度和收尾拉高（69825 / 143554 ms），所以只当交叉验证，权威值取服务端戳。

**没能测出的**：多 worker / 并发 worker 下的等待（这台只有一个 worker，无法在不改配置、不重启的前提下改变）；`priority` 能否被提交方指定（未测，只观测到服务端自赋的计数器）。

---

## 3. 独占 `vramPeakMiB` —— 账本里空着的"独占显存"栏第一次是实测

**先说没做到的**：lead 要的"跑前 `--query-compute-apps` 只剩 ComfyUI 一个计算进程"这道闸门 **无法达成**，记 `null`（`measurements.vramExclusive.exclusivityGate`）。这台机上常驻 5 个计算进程：ComfyUI 36848、ACE-Step 11848、unsloth-studio 运行时 18912、dwm 2268、SodaMusic 3636；ACE-Step 与 unsloth 明令不许动，ComfyUI 不许重启。**替代做法**：不做闸门，直接**按进程归属**取数——WDDM 的 `\GPU Process Memory(pid_36848_*)\Dedicated Usage` 由驱动自己归属，不依赖别人不在场。

| 口径 | 空闲常驻 | 512² 峰值 | 1024² 峰值 |
|---|---|---|---|
| **ComfyUI 独占**（pid 36848，5 Hz） | **5990.0 MiB** | **7534.0 MiB** | **7622.0 MiB** |
| adapter 全量（同一计数器族） | 6446.9 MiB | 7991.0 MiB | 8078.9 MiB |
| `nvidia-smi memory.used`（1 Hz 旁证） | 6441 MiB | 7985 MiB | 8073 MiB |
| ACE-Step（pid 11848） | 235.4 MiB | 235.4 MiB | 235.4 MiB |

**边际 = 峰值 − 本进程空闲常驻**：512² **1544 MiB**，1024² **1632 MiB**（`measurements.vramExclusive.marginalMiB`，source: derived，推导串写明是 `7534.0 − 5990.0` / `7622.0 − 5990.0`）。

邻居没参与我的峰值：ACE-Step 在 676 个采样组里 **min=median=max=235.4 MiB**（全程一条直线）；同一 512² 批次窗口内逐个归属为 ACE-Step 235.4 + dwm 21.7 + SodaMusic 24.0 + System 4.3 = **285.4 MiB**，而 adapter 减 ComfyUI 是 **457.0 MiB** ⇒ 余下 **171.6 MiB 是驱动/系统保留**，**如实单列，不并进我方**（`measurements.vramExclusive.otherTenantsAttribution`）。

跑后回落：批内最小值回到 5990.0 / 6441 MiB（`postRunRecovery`）。但记一条限制：**PyTorch 的 caching allocator 跑完不把 reserved 显存还给驱动**，所以第一次生成之后的"每轮峰值"其实是同一个高原（本次所有 512² 跑都恰好报 7534.0 MiB），只有会话首轮才是真正的新高水位（`limitations[allocator-plateau]`）。

采样率实测：**5.00 Hz**（28 个计数器，中位间隔 201 ms，最大 220 ms；`measurements.*.gpuRate`），满足 lead 的 ≥5 Hz。两条仪器限制按 lead 要求留在 `limitations[]` 别删：`nvidia-smi` per-pid `[N/A]`、`-lms` 不被支持 ⇒ **下一台机器可能就是另一套答案**。

> **口径升级，不是推翻**
> 旧文（`docs/design-implementation.md:312`）逐字：「**给 `reserve` 用的数**：两个 profile 各减去提交前 `memory.used` 基线（6263 / 6261 MiB）＝**边际 ≈1.5–1.6 GiB**…**它是共享口径下的派生值**…**不许当我方独占峰值写进 `vramProfile.peakMiB`**。」
> 该警告在它自己的仪器（设备级 `memory.used` 只能相减、不能归属）下是对的，**不撤回**：`peakMiB 7807 / 7893` 作为共享口径历史值留在原位，新的按进程读数用另一条计数器单独成条。量级上 1544/1632 MiB 与当时只能推断的 1.5–1.6 GiB 对上了。

---

## 4. `QwenImage21Cache` 到底有没有用 —— **在这个 t2i 配方上没有可测收益**

先纠一处归属：`measurements.qwenImage21Cache.isCustomNode = false`（measured）。`E:\ComfyUI\custom_nodes` 下只有 `ComfyUI-GGUF` 与 `ComfyUI-Manager` 两个目录；该节点在 **core**：`E:\ComfyUI\comfy_extras\nodes_qwen.py:185`，`execute()` 就是 `model.clone()` 后塞 `transformer_options["qwen_image21_cache"] = {device, dtype}`，节点自身跨度 **0–2 ms**（measured）。

> **归因**：此前把它叫"自定义节点"是**当时探测时刻的口径受限**（只看到节点名出现在 `/api/object_info`，未查 `custom_nodes` 目录），不是抄错。旧说法无需删除——它只是不完整。

A/B 设计（`measurements.qwenImage21Cache`，512²，每配置 2 次，含无节点对照）：接节点 9 会改变 KSampler 的 model 输入 ⇒ 14 次里 KSampler 每次都真跑，`nodeSpans["6"]` 是敏感指标，server span 是标头指标。

| 配置 | serverSpan 均值 | vs 对照 | vs off | KSampler 均值 | ComfyUI 显存峰值 |
|---|---|---|---|---|---|
| 对照（无该节点） | 8665.5 ms | — | +4.5% | 8697 | 7534 |
| `off`（明确排除缓存） | **8290 ms** | −4.3% | — | ~8060 | 7254 |
| `cpu` | 8738 ms | +0.8% | +5.4% | 8497 | 7502 |
| `gpu` | 8726.5 ms | +0.7% | +5.3% | ~8486 | 7534 |
| `auto` | 8983 ms | +3.7% | +8.4% | ~8750 | 7534 |
| `auto/int8` | 8936.5 ms | +3.1% | +7.8% | ~8697 | 7518 |
| `auto/int4` | 8877 ms | +2.4% | +7.1% | ~8632 | 7494 |

结论（`verdict`）：**七种配置都落在 run-to-run 噪声里，没有可测收益**；同配置内离散最大 511 ms，与配置间最大 8% 的差异同量级 ⇒ 在 n=2 下无法把任何配置与对照分开。
明确**不推测收益**，并写清未验证面（`notVerified`，source: null）：
- **edit 工作流未测**——节点自己的 tooltip 把收益限定在 edit（"Quantization potentially speeds up edit workflows when memory starved"、"off recomputes the prefix every step"），而本配方 `images=[]` 根本没有 reference 前缀可缓存。该节点被声称有用的场景这次**没跑**，所以既不报收益也不报损失。
- **int8/int4 的画质影响未测**——同 seed 产物字节都不稳定（见 §7），拿 hash 对比照不出画质变化，像素/感知指标超出本次范围。

---

## 5. `gpuMs` 口径复核 —— 与 attest 是**同一口径**

`measurements.gpuMsCaliber.historicalArithmetic`（measured）：重新读三条历史 job 并复算
`59126 = 1796299581203 − 1796299522077` / `36799 = 1796299804714 − 1796299767915` / `48183 = 1796299683021 − 1796299634838` —— **全部逐位相等**，且它们与各自 `wallMs` 只差 325 / 273 / 263 ms（HTTP + 轮询粒度）。
我这次每条 run 的 `serverSpanMs` 也是同一口径，可与 59126/36799/48183 直接并列。

真实 GPU busy：**`null`**（`gpuBusyTimeMs`）。原因实测过：`\GPU Engine(pid_36848_*)\Utilization Percentage` 经 `PerformanceCounter.NextValue` 读出的是荒谬值（峰值 9.2e14），拿不到可用 busy% 序列；`nvidia-smi utilization.gpu` 只到 1 Hz 且是设备级。**所以任何人把 `gpuMs` 当"GPU 占用"做容量判断都是错的**——这是本条存在的理由。
能给的只有派生量（`inferenceFromNodeSpans`，source: derived）：一个 ~35 s 的跨度里文本编码占 25.7–26.5 s（≈ 74%），采样只占 8.2–8.8 s ⇒ 约三分之二的时间不是 GPU 在采样。这句话的证据等级是"由实测节点跨度推断"，不是实测利用率。

---

## 6. 这次**没能**测出来的东西（集中列，JSON 里都有对应 `null`）

1. **真·冷启动**：不存在（共享服务不可重启，`/free` 等禁止）。所有"冷"字都限定为"权重不在本进程模型池"。
2. **逐节点 REST 时间戳**：`/api/jobs`、`/history` 都没有 ⇒ 逐节点只能用 WS。
3. **真实 GPU busy 时间**：见 §5，`null`。
4. **`QwenImage21Cache` 在 edit 工作流的作用、int8/int4 对画质的影响**：未跑，`null`。
5. **22 s 残差里剩下那 ~16.5 s 的归属**：一次性进程/CUDA/建模初始化，无法在不重启的前提下复现 ⇒ `null`。
6. **OS 文件缓存真正清空下的加载代价**：没有管理员权限清不了 standby cache；副本是刚写完就被读，所以 945 ms 是"ComfyUI 层冷、OS 层可能半热"的值 ⇒ 它是**下界**，上界用磁盘吞吐 5.78 s 卡。
7. **`priority` 是否可由提交方指定 / 多 worker 下的等待**：未测。
8. **CPU 侧邻居争用**：只盯了显存占用与 ACE-Step 的显存直线，没盯 CPU 争用（SodaMusic 若在我跑的时候播放，时间会被影响而我看不见）。
9. **额外负载**：有三批 harness 因返回结构 bug 崩溃后仍把 job 投了出去（bug 已修），共享服务因此多跑了 16 次真 512² 生成。只新增输出 PNG，未改任何配置/队列/模型状态。记在 `limitations[extra-submissions]`。
10. **`recipe.sha16=0695a1463425471f` 复现不出来**：用服务端自己存的 graph 重算，14 种编码（sort_keys × ensure_ascii × separators × indent × `{"prompt":…}` 包裹 × 去掉未执行的 4n × 整型键 × seed/prefix 归一）都不对；本文件用自定义务定义 `sha256(json.dumps(nodes, sort_keys=True, separators=(',',':'), ensure_ascii=False))[:16]` = `94a3600d1b178246`，并用 prompt_id 逐条定位。旧指纹的口径归指纹线自己定，我不动。

---

## 7. 规则（请当作验收/对账判据，不是说明文）

1. **产物 hash 相等不得作为确定性或回归判据。**
   实测：图逐字节相同、`seed` 同为 `20261204501` 的两次跑，产物 PNG 的 sha256 分别是 `ab85323f156e…` 与 `8c94f0a1da25…`（`rules[artifact-hash-not-determinism]`，含两个 prompt_id）。
   ⇒ 一切"取件对账"应比 `preview_output{filename,subfolder,nodeId}` 指针 + 尺寸/字节数区间 + 非空白探针，**不比内容 hash**；需要内容稳定性时必须固定后端与算子并另做像素级容差判据。
2. **`gpuMs` 实为 execSpanMs（服务端墙钟跨度）；真实 GPU busy 时间未观测。** 不得据其做 GPU 占用/容量判断（`rules[gpuMs-is-execSpan]`）。字段名留给账本线改。
3. **`execution_cached` 覆盖全部执行节点（含 KSampler）＝重存不是生成**：记 `settle{rule:'CACHE_REPLAY'}`，不计入任何时间统计。本条沿用 lead 的规则并在本次实际用到（`rules[cache-replay]`）。
4. **共享口径的峰值不得写成独占峰值**；独占值必须自带计数器出处（本次：`\GPU Process Memory(pid_36848_*)\Dedicated Usage` @5 Hz）。
5. **队列为空时 `queueWaitMs` 是 1–2 ms，不许填 0**（实测支持旧文）。

---

## 8. 我留在机器上的东西 / 复现要点

- 删除：三个 `*.perfcopy.*` 权重（8918 + 5141 + 644 MiB），实验结束即删，删后 `E:\ComfyUI\models`、`E:\Unsloth\models` 内无 `*perfcopy*`，原件三个文件仍在（`cleanup`，source: measured）。
- 保留：`E:\ComfyUI\output\{perfQ,perfD,perfTE,perfC,perfCold}\` 下的普通输出 PNG（真生成产物，非配置）。
- 未动：ComfyUI 进程与配置、`config.ini`、队列状态、`custom_nodes`、ACE-Step(11848)、unsloth-studio(18912)。全程无 `/free`、无 `/interrupt`、无 kill、无重启。
- 通道（复现必读）：`ssh jianz@100.100.140.75 powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand <base64 utf-16le>`，stdout 依次按 `utf-8 → gbk → cp936 → cp437` 试解；**取退出码不许接管道**（本次所有远端命令都用 `subprocess` 直接取 `returncode`，未用 `| tail`/`| head` 吃返回值）；**文件传输必须走 `scp`**——Windows `cmd /c` 命令行上限约 8191 字符，`-EncodedCommand` 载荷一大就报"命令行太长"。
- **分离出的子进程会被杀**：`Start-Process` 起的采样器在 ssh 会话结束时随 job object 一起没了（第一次尝试就是这个原因拿不到文件）⇒ 采样器必须跑在**当前还活着的 ssh 会话内**（`& powershell -File …` inline）。
- 脚本清单（含 sha256 与时间戳）见 JSON `scriptInventory`，与 `commandLog[]` 里的 PowerShell 原文一一对应。
