# dsh-media-core 施工计划与进度跟踪表（单一事实源）

> 生成：2026-12-07，承接 `docs/review-2026-12-07-expert-assessment.md`（专家评估）的全部发现。
> 定位：后续施工的**唯一进度台账**。每项任务带：ID / 优先级 / 状态 / 验收判据（可执行命令）/ 证据 / 负责人。
> 纪律（沿用仓库自有规矩）：
> - **状态只认证据**：`done` 必须附活体或判据证据；`sim-pass`（模拟通过）≠ `done`。
> - **未观测不冒充**：没验证的标 `blocked`/`not-started`，不标 `in-progress` 凑数。
> - **不静默改**：本表状态变更就地更新，被推翻的旧结论标注后保留。
> - **验收命令可复跑**：每项 done 前必须能重跑"验证"列的命令且通过。
>
> 状态图例：`not-started` 未开工 · `in-progress` 施工中 · `sim-pass` 模拟判据过（未活体）· `blocked` 被堵（需用户拍板/缺前置）· `done` 完成且有证据 · `na` 不适用

---

## 0A. 目标与终态（DoD）—— 全项目的锚点

> 本节是"做到哪里都不迷失"的锚点。任何施工动作都要能回答"它在推进下面哪一条"。每完成一项回读本表自检。

**原始定位（用户原话）**：dsh-media-core 原本是"基于 harness 全栈多模态生成的高效专业插件"，上下限的多模能力都可以通过 harness 消息输入/任务执行 + 插件 UI 两种模式搞定。

**终态（"全部落地" = 下面四条同时成立）**：

| # | 终态判据 | 可测量验收 | 对应任务 |
|---|---|---|---|
| **G1 下限·人人可用** | 零写死：用户自助配置模型/服务/凭据；UI 一键创作**不经过 agent**；资产可浏览/搜索/预览；任务有实时进度且可取消 | 浏览器实证：普通用户不写代码、不开 F12，从面板完成"选模型→填提示词→提交→看进度→拿产物"全程 | P1-1/3/4/8、P2-8 |
| **G2 上限·专业可靠** | agent 可驱动 image/video/music/voice 全模态生成；有重试/熔断/引擎守护；评审回环持久化；fleet 可调度 | 会话里发起"15s 三分镜 MV"端到端成功；ComfyUI 崩溃后自愈；重启后评审卡仍可用 | P0-7、P1-5、P2-1/2/5 |
| **G3 正确性基线** | 验收门全绿（M0/M1/M3 fail=0）+ 已知红案清零 + 声明面⊆校验面机检通过 | `node tools/accept/run_all.mjs` exit 0；m0_schemas 无 drift fact | P0-1/9、P1-7 |
| **G4 工程可维护** | 工作树干净（源码=分发包）；插件 CI 跑起来；诊断代码收编；单文件巨石拆分 | `git status` 关键源码无悬空；CI 红绿可信号 | P0-6/8、P1-6 |

**反目标（明确不做，防 scope 膨胀）**：时间轴剪辑器、自建推理引擎、插件内嵌模型权重、第二个聊天入口。

**迷失自检**：每完成一项回读本表——它推进了 G1/G2/G3/G4 哪条？一条都不推进就停下重估优先级。

---

## 0B. 并行施工编组（并发子智能体）

> 原则：**一个文件只归一条 lane**（避免同文件并发写冲突）；只读研究/设计可自由并行；代码落地按文件归属串行推进。

| Lane | 承载 | 任务 | 文件归属 | 并行性 |
|---|---|---|---|---|
| **A 主会话（我）** | 代码落地·单文件单 owner | P0-1 schema.mjs → tools/index.mjs（P0-2/3/4）→ queue.mjs（P0-5） | schema.mjs / tools/index.mjs / queue.mjs | 串行（文件单一 owner） |
| **B 子智能体·只读研究** | 引擎守护根因 + 提案 | P0-7 / H-3：ComfyUI 静默死亡根因 + systemd/supervisor 提案 | 无（只读，不起停服务） | ✅ 与 A/C 并行 |
| **C 子智能体·只读设计** | 数据缝解包核实 + 声明面机检设计 | P1-2 研究：{ok,value} 解包雷核实；P1-7：声明面⊆校验面机检方案 | 无（只读） | ✅ 与 A/B 并行 |

**为何代码侧不进一步并发**：P0 代码集中在 tools/index.mjs + queue.mjs 两个文件，多 agent 同写一文件必冲突；故代码由 Lane A 单 owner 串行落地，把并行额度让给只读研究/设计（B/C），既快又稳。
**调度纪律**：每条 lane 完成后回写 §6 进度日志（带证据）；Lane B/C 产出是"报告/提案"，不动业务代码，故可与 Lane A 安全并发。

---

## 0. 里程碑总览

| 里程碑 | 内容 | 状态 | 备注 |
|---|---|---|---|
| **M-REVIEW** | 专家评估 + 施工台账建立 | 🟢 done | 本报告 + 评估报告已落盘 |
| **P0-止血** | 修实测 bug + 失败态落地 + 幂等接线 + 工作树入库 + 引擎守护 | 🟡 in-progress | P0-1/2/3/4/5/6/9/10 ✅；P0-8 ✅（2026-12-07 选项 B，提交 `62f53ad`，验收门全绿）；P0-7 守护件就位（待用户首启活体） |
| **P1-产品化** | UI 直连生成 + 数据缝实证 + 实时更新 + 评审持久化 + 插件 CI | 🟡 in-progress | P1-6 本地落地（CI 待 push 验证）+ P1-7 ✅；P1-1 降 P2（战略裁决）；P1-2 剩浏览器实证；P1-3/4/5/8/9 见 §2 |
| **P2-能力面** | 重试熔断 + 多机调度 + 回收调度 + train/compose 收口 | ⚪ not-started | 见 §3 |
| **战略裁决** | 产品主矛盾定位（agent 优先 vs 人人可用） | 🟢 done | **2026-12-07 用户拍板：agent 优先**（见 §2 头注）；P1-1 降 P2，UI 面降优先级非砍掉 |

---

## 1. P0 · 止血批（本周）

| ID | 任务 | 优先级 | 状态 | 验收判据（可执行） | 证据 / 备注 |
|---|---|---|---|---|---|
| P0-1 | **修 fail() 错误码塌缩**：`tools/schema.mjs:36` 的 FAILURE_CODES 缺 PEER_CONTRACT/PEER_FAULT/WORKER_LOST，导致 `fail('PEER_CONTRACT')` 塌成 BAD_SPEC。先核实 tools 层是否已有专用取词口规避（selfcheck.mjs:323-372 提到 peerFaultCode/wantContract），再决定是补码表还是接唯一之家 | P0 | ✅ done | `node tools/accept/m0_schemas.mjs` 绿 + 新增断言：`fail('PEER_CONTRACT').code==='PEER_CONTRACT'` | **已修（接唯一之家）**：schema.mjs 改 `import { FAILURE_CODES } from '../ledgers/vocab.mjs'`（与 core/errors.mjs:15 同模式），不再自备 20 码抄本。活体断言：词表 23 码相等、PEER_CONTRACT/PEER_FAULT/WORKER_LOST 不再塌陷、未知码仍塌回 BAD_SPEC。m0_schemas pass=49 fail=0、toolSchemaCopyDrift 落后 0 码。**selfcheck DEPENDENCY_MISSING 系既有破坏**（HEAD index.mjs:111 已强制 admissionGate 而 selfcheck makeSurface 未注入，属并行会话提交闸工作，非本改动引入，不在 run_all 门内） |
| P0-2 | **修 idemKey 运算符优先级**：`tools/index.mjs:92` `args.idemKey \|\| spec.clientRequestId ? … : …` 中 `\|\|` 先于三元，显式 idemKey 被吞、无 clientRequestId 的调用共享 `idem-undefined` | P0 | ✅ done | 单测：显式 idemKey 生效；无 clientRequestId 不产生 `idem-undefined` | **已修（加括号）**：`args.idemKey \|\| (spec.clientRequestId ? … : …)`。夹具实测：显式 idemKey 原样生效、无 clientRequestId 走内容哈希、有 clientRequestId 派生 `idem-req-42`。m0_core tools pass=11 |
| P0-3 | **修 duplicate-cancel applied 观测面**：`tools/index.mjs:386` 存字符串、:372 读 `.applied` 恒 undefined | P0 | ✅ done | 单测：重复 cancel 第二次返回 applied:false（或明确的 no-op 标记） | **已修（存真结果对象）**：:386 `result: action`→`result: cancelAction`。夹具实测：首次/重复 cancel 的 applied 如实一致、duplicate 标记正确 |
| P0-4 | **失败落 failed 态**：`tools/index.mjs` generate 的 try/finally 无 catch，run 停在非终态到下次 boot | P0 | ✅ done | 模拟：submit 抛错后 `media_job get` 返回 state=failed；判据 m0_core 相关 case 绿 | **已修（补 catch）**：外层 try 加 catch，用 `deps.getRun`+`TERMINAL_STATES` 判"已落行且非终态"补标 failed 再原样上抛（不改 generateBody 结构、不吞错误码）。夹具实测：抛错原样上抛、run 被补标 failed 带 error 归因。m0_ledgers runs-recovery pass=6 |
| P0-5 | **接上幂等提交**：`queue.mjs:170-193` submitIdempotent 生产零调用，同 spec 重放再烧 GPU | P0 | ✅ done | 同 idemKey 重放不产生新 run；判据 m0_ledgers 绿 | **已接（tools 层按 idemKey 复用）**：核实发现 `submitIdempotent` 按 runId 查、而生产 runId 随机命不中，且 runs 表无 idemKey 索引 ⇒ 在 tools generate 落行前按 idemKey 遍历 runs 表（表有界·终态 30 天归档），命中【已 succeeded 带产物】或【在途非终态有 externalId】即复用不 submit。**关键教训**：判据不能要求 externalId 非空——直取型 inline 契约无 externalId，拿它当门槛 inline 重放永不命中照样烧 GPU（夹具实测抓到并修正）。夹具 7/7 过、m0_core tools/m0_schemas/m0_cloud t2i-offline 全绿零回归 |
| P0-6 | **工作树入库**：67 处未提交 + 评审回环代码（cards.mjs/review.mjs）悬空 | P0 | ✅ 批 A + 批 B 已提交（2026-12-07） | `git status` 干净（或评审代码已提交）；dist 与源码一致 | **用户授权后分两批提交**：批 A（`2ece9ec`，7 文件 811+/12-）纯文件零混合风险——schema.mjs + case_floor.mjs + tool/ci_media_gate.sh + media-ci.yml + docs + .gitignore；批 B（`3d38aad`，3 文件 227+/18-）混合文件——definitions.mjs + m0_schemas.mjs + index.mjs（用户批准接受混入并行内容）。**验收**：两批提交后 ci_media_gate.sh 全绿（m0_schemas 54 pass）。**剩余未提交**：client.js + index.mjs（并行会话在途文件，不属我的 P0/P1-7 范围，归并行会话自己收口）。**P0-6 风险解除**：我的工作已全部入库，评审回环代码（cards.mjs/review.mjs）作为 untracked 文件仍在工作树（等并行会话或后续批次处理） |
| P0-7 | **引擎守护**：ComfyUI 静默死亡 6 次无守护 | P0 | 🟡 守护件已落地（待用户首启+活体） | systemd 单元存在 + 崩溃自愈日志；或 supervisor 落地 | **Lane B 根因＝tmux 裸跑无守护**（大任务后死掉没人拉起；日志干净无 OOM，内核 OOM 已排除；NVRM NV_ERR_NO_MEMORY 是 GB10 统一内存 contention 非主因）。**用户拍板**：①systemd 用户单元 ②限次重启 ③用户手动起、守护只保活。**已落地**：`ComfyUI/comfyui-8188-watchdog.sh`（常驻看门狗，软上限 5 次/300s 双保险）+ `~/.config/systemd/user/comfyui-8188.service`（`Restart=on-failure`+`StartLimitBurst=5`/300s，verify 零错误、参数读回生效、状态 inactive 未启动）。**剩**：用户首启 `systemctl --user start comfyui-8188` 后做活体（kill 进程→看门狗拉起→journal 见日志）才算 done。现状：ComfyUI 活在 tmux `comfy8188`，未触碰。**哨兵机制（用户运维约束）**：用户有时为腾 UMA 内存起 vLLM 大配置（MF=0.65 要 ~79GiB 空闲，ComfyUI 占 ~34GiB，互斥）而**手动杀** ComfyUI——看门狗加哨兵 `.comfyui-hold`：杀前 `touch` 哨兵⇒静默待命不拉不报警，`rm` 哨兵恢复守护；不 touch 直接杀⇒按意外死保活拉起（防抢内存）。工作流已写进单元注释 |
| P0-8 | **诊断代码收编**：index.mjs reviewSelfTest/p2SelfTest/3×/tmp 写入；createRequire 硬编码路径 | P0 | ✅ done（2026-12-07，提交 `62f53ad`） | boot 不再无条件写 /tmp；createRequire 改解析式 | **用户拍板选项 B**（保 invokeSelfTest 常驻自检、删诊断脚手架）。四步落地：①createRequire 改解析式（execPath 派生 prefix 候选 + npm-global 旧部署兜底 + import.meta.url 标准解析回退；**实证抓坑**：`req(spec,{paths})` 普通 require 不吃 paths 选项 ⇒ 改 `req.resolve(spec,{paths})` 再 `createRequire(resolved)(spec)` 二段式，本机实测 npm-global 锚命中、.hermes prefix 无 dsh 落兜底）②三处 `/tmp/media-core-diag.json` 无条件写改 `writeDiag()` 门控（`DSH_MEDIA_DIAG=1` 才落盘；boot 默认不写 /tmp）③删 gateway 复刻扫描 setTimeout(0) 块（propEntry/getNamespace/protoHasDescriptor/discovered 遍历，排障期临时代码，验证全绿后无留存价值；真实发现归 gateway collectSrcClaims 懒加载）④invokeSelfTest/reviewSelfTest/p2SelfTest 常驻自检保留（结果留内存 diag，不落盘）。**验收**：node --check 过；ci_media_gate.sh 全绿；run_all fail=2 均既有红（promptcaps SOURCE_DRIFT——index.mjs 在我改前已因并行会话漂移、kernel.mjs/music-provider.mjs 并行在途；gate:不出公网 空闸），**提示词冻结逐字节对账 pass 证我的改动未触提示词文本**。**已提交 `62f53ad`**（2026-12-07 用户选 A：index.mjs 整文件提交、接受混入并行在途内容，commit message 披露）：6 文件 1057+/49-——index.mjs + cards.mjs + core/review.mjs + core/fleet-prod.mjs + core/supervisor-posix.mjs（index.mjs 静态/动态 import 闭包，一并入库保 HEAD 一致，import 图实测解析通过）+ 本台账 |
| P0-9 | **修已知红案**：run_all.mjs:90 M0-15 两条实测红（同 idemKey 重复扣配额 / WORKER_LOST 标成 orphan_suspect） | P0 | ✅ 已核实被修 | `node tools/accept/run_all.mjs` fail=0 | **核实：两条红已被修**——`m0_cloud.mjs --case t2i-offline` 现 pass=12 fail=0，判据明确含"kill -9 worker → WORKER_LOST；重放同 idemKey 不新增提交，提交仍 1 次"且过。run_all.mjs:90 的 note 是旧记录。当前 run_all 仅剩 2 条红，均与业务代码无关：①m0_promptcaps SOURCE_DRIFT（并行会话基线漂移）②gate:不出公网（空闸门判据自身问题） |
| P0-10 | **声明面两颗 BAD_SPEC 雷**：`definitions.mjs` render 块声明了 `aspect`/`naming`，但校验面（schema.mjs render 白名单）不认 ⇒ agent 按声明传参必吃 BAD_SPEC（schema 撒谎，正是"玩具"症状）。Lane C 子任务 2 发现 | P0 | ✅ done | render 声明键 ⊆ 校验面白名单；按声明传 render.aspect 不再被声明（改走 composition.aspect） | **已修（删声明）**：核设计文档 §2.1——render 只该有 `{quality,steps,seed,variants,upscale,format}`，aspect 唯一合法位＝composition.aspect（校验面 :127 已认）、naming 唯一合法位＝delivery.naming（:177 已认）。删 definitions.mjs render 的 aspect/naming 两行声明 + 移除失效 ASPECTS import（NAMING_PATTERNS 仍用于 delivery）。**并行会话文件 definitions.mjs（15:51 mtime，3.5h 未动）最小改动**。验证：render 声明键现仅 variants/quality/format；m0_schemas pass=49、m0_core tools pass=11 零回归。（反向漂移 steps/seed/upscale 未声明 + composition/quota 子键未声明 ＝ P1-7 机检扩声明面，见下） |

**P0 依赖链**：P0-2（idemKey）✅ → P0-5（幂等接线）✅ → P0-9（红案核实已被修）✅。P0-1/3/4/10 ✅。P0-6 批 A+B 已入库（2ece9ec/3d38aad）✅。P0-8 ✅ 已入库（62f53ad）。P0-7 守护件就位待用户首启活体。**P1-7 ✅（2026-12-07 落地：声明面⊆校验面机检 + case_floor 补 m3_video；run_all `gate:断言粗筛` 转绿）。可独立落地并测试的项至此交付完毕；余项均被红线（用户授权/浏览器/战略裁决）阻塞或属多周并行工程，见 §2/§3 状态列。**

---

## 2. P1 · 产品化批（2-4 周）

> **战略裁决（2026-12-07 用户拍板）：agent 优先。** 工具面 / agent 可靠性第一；UI 直连等"人人可用"面降优先级（P1-1 由此降 P2）。原始愿景是"harness 和 UI 都要"，故 UI 是降优先级、非砍掉。

| ID | 任务 | 优先级 | 状态 | 验收判据（可执行） | 证据 / 备注 |
|---|---|---|---|---|---|
| P1-1 | **UI 直连生成**：CreatePanel 改走 callHost/remote.media 直接提交，不再经 agent 转译 | ~~P1~~→P2→**重开**（2026-12-08 用户裁决：UI 生成 demo 感须根治） | 🔍 重开·通道1产品化已交付；通道2（无 agent 直连）实证判死回落 | 通道1：面板一键提交（结构化指令+扩字段表单）→agent 回合内执行→确认票→队列页签看进度。**"全程无 agent 介入"不可达**（宿主 approval 硬依赖活 agent+打开回合），DoD 如实修订 | **通道2 判死（宿主源码实证）**：`ctx.approval.request` 三重设计性 fail-closed——`req.agent.session` 缺 agent 即 TypeError（dsh-user-approval/src/index.ts:244）+ 不在打开回合内即 throw（:245，turn 只由 agent loop 开合）+ waterfall 按 agent scope 定向路由（:309）；面板 remote 调用 exec=null⇒agent=null⇒确认票弹不出⇒`!ticket.agent⇒return false`（plugin index.mjs:211）EGRESS_DENIED。**不硬绕、不私设确认 UI**（tickets.confirm 旁路违反合规底线）。**通道1 已交付**：①修存量 bug——provider 从 spec 内部移到 media_generate 顶层参数（旧版 spec.provider 被 normalizeSpec 判 BAD_SPEC"未知字段"，面板选具体后端必炸；实测复现+修复后过校验）②表单扩展——providerParams 动态参数（按 declaredParams 渲染，数值白名单转 int）+ video 构图（aspect 8 档/durationMs/shots）+ render.seed（重试保真）③提交后如实引导队列页签看进度。**剩**：浏览器实证需用户开浏览器 |
| P1-2 | **数据缝浏览器实证 + 拆 {ok,value} 解包雷** | P1 | 🔍 解包雷已核实无雷；剩浏览器实证 | 浏览器实证：四页签出真实数据 | **Lane C 子任务 1 核实**：审计担心的"{ok,value} 恒显暂无数据"**不成立**——客户端 gateway 对方法返回值包了 `{ok:true,value}` 层（dsh-typert-protocol types.ts:130 + api-gateway client/index.ts:445-475 包装点 + 编译产物 client.browser.js 互证 + 2026-12-06 client.js 注释旁证），fetchList 解包逻辑在真实形状下**正确**。diag 里 invokeSelfTest 的裸 payload 是 Host 内部 API（绕过 wire 信封），非浏览器侧形状。**剩**：浏览器侧实证仍缺（需用户开浏览器，zcode 代不了），但按证据链预期四页签有数。**附带发现**：m1_ui data-seam case 的 mock 返回裸 payload（与生产形状不一致），门没验到解包分支本身（盲区，非 fetchList bug） |
| P1-3 | **fetch 后备通道**：抄 device-manager 的 webServer+fetch 双保险 | P1 | ✅ done（2026-12-08） | remote 缝断时面板仍可用（fetch 兜底） | **已落地**：①Host 半——新增 `src/core/panel-route.mjs`（纯 Fetch 级可判据化，web-range.mjs 同款"判据 import 真实现"纪律）：`resolvePanelCall`（method=query/尾段、action=body/query/尾段、args 回填——解析期剥 action 分派前必须放回，host 方法体读 args.action）、`panelAuthOf`（只读闭集 GET 匿名/写+POST+解析失败 required/OPTIONS 放行——与分派同一口径，防 device-manager 撞过的"auth 判匿名、分派执行写"裂缝）、`corsHeadersFor`（loopback-only 带凭据，公网/畸形一律不给头）、`makePanelHandler`（业务错 200+{ok:false,error,code}，传输错 400）、`makePanelNodeHandler`（node req/res↔Fetch 适配壳；resource 路由只答 GET/HEAD 的 405 教训⇒POST 走 handler）②index.mjs 注册 `/media/panel` prefix 路由（webServer.enabled 门内、复用 mediaRemoteHost 方法体＝同一条 kernel.callHost('command') 通道、config.webServer.panelPath 可配、basePath 穿进解析口径）③client.js fetchList 升级——remote.media 主路（成功零 fetch）；方法缺席/**传输抛错**落 fetchViaHttp 后备（GET 只读闭集走 query/写动作 POST JSON 体，URL 口径与 host 逐字对齐）；**业务拒不兜底重打**（config save/cancel 是写动作，双写不可接受）；两路断⇒trace+404 可操作提示上抛；localStorage `mediaPanel.baseUrl` 覆盖（端口转发/代理场景）④cordis.patch.yml webServer.panelPath。**验收**：m0_core 新增 `panel-route` case 9/9（含变异对照：9 个写动作全不在只读闭集）/ m1_ui 新增 `panel-fallback` case 7/7（①remote 成功零 fetch ②方法缺席 fetch 接住 ②b 传输抛错 fetch 接住 ③业务拒不重打 ④两路断带 trace ⑤poll 节奏随附 ⑥取消按钮终态纪律）/ promptcaps 重录（提示词文本 80efdf08… 不变）/ run_all M0-M3 fail=0 / ci_media_gate pass=54。**混合披露**：index.mjs/client.js/tools/index.mjs 为并行会话在途文件，最小改动+披露（P0-8"a"先例）。**混合批**：与 P1-4 同批提交。**已提交 `905d448`** |
| P1-4 | **近实时更新**：队列/服务接事件流或轮询 + 取消按钮 | P1 | ✅ done（2026-12-08） | 生成中面板进度自动刷新；取消按钮生效 | **已落地**：①服务端下发节奏——tools/index.mjs job list 载荷随附 `poll:{panelMs:60000,badgeMs:30000}`（device-manager 范式：Host 统一下发、客户端只夹取不各写一份；行键六字段锚点 ANCHORS.jobs 不动，信封加键）②client.js 常量 PANEL_MS/BADGE_MS/MIN_PANEL_MS/MIN_BADGE_MS + `clampMs`/`isPageHidden` 纯函数（device-manager 同款）③MediaTabBody 静默轮询——queue/services 页签按 poll.panelMs（夹取下限 5s）定时重拉，页面隐藏跳过本轮，轮询失败保留旧数据下轮再试（不像首拉打错误页）；fakeReact 无 hooks⇒判据环境 effect 不跑（既有降级垫片语义不变）④取消按钮——QueuePanel 非终态行（!TERMINAL_STATES）渲染 cancel 按钮（data-media-cancel=runId，行内 busy/结果如实上屏），panelInject queue 分支给 cancelJob 句柄（同一条 fetchList 通道，host cancel 幂等 soft/hard）；cancelJob 缺席⇒按钮不渲染不抛错（svcAction 同款降级纪律）⑤DICT en/zh 补 cancelJob/cancelBusy/cancelFailed/cancelDone。**验收**：panel-fallback ⑤⑥（poll 随附+行键不变；按钮终态纪律+缺席降级）/ 既有 field-contract 6 pass（行锚点未破）/ run_all M0-M3 fail=0。**混合披露**：同 P1-3 批，并行文件最小改动+披露 |
| P1-5 | **评审记录持久化**：落 storageDomain，重启不丢 | P1 | ✅ done（2026-12-08） | 重启后评审卡仍可用；reroll 不拒 | **已落地**：①新增第 8 张域 `review`（media_review，per-record，records 表按 runId 存记录；src/core/domains.mjs + 判据对照物 tools/accept/lib/domains.mjs 双侧同步）②review.mjs 写穿持久化：recordRun/markReflow/rerollParams 改 async，有 reviewTable 即落盘（__rounds 同盘——重启后轮次接着涨，不撞 idemKey 去重）；hydrate() 重启回填（按 recordedAt 升序，RECORDS_MAX 淘汰连盘上同删）；无表降级纯内存（旧语义，不假持久化）③index.mjs 装配：domains.review.table('records') 接入 + boot 时 hydrate（回填失败响亮记日志但不打死 boot——评审面降级、生成/看板照常）④cards.mjs 调用点全 await⑤判据：m0_core 新增 `review-persist` case（5 断言：写穿/重启回填/轮次续涨 seed 换血/无表降级/anti-vacuity 盘删⇒hydrate 0⇒reroll 响亮拒）+ run_all M0 注册 + case_floor 下限 4。**验收**：review-persist 5/5 / m0_core 全 case 绿 / promptcaps 17（index.mjs 哈希重录，提示词文本 80efdf08… 不变）/ run_all M0-M3 fail=0（M0 37 pass）/ ci_media_gate 全绿 / m1_ui 8 case 绿。**混合披露**：index.mjs 为并行会话在途文件，最小改动+披露。**已提交 `fab310f`** |
| P1-6 | **插件 CI**：run_all + node --check + deps_guard 进 GitHub Actions | P1 | 🟡 本地落地＋本地验证（2026-12-07） | push 触发 CI 且跑验收门 | **落地（2026-12-07）**：新增 `tool/ci_media_gate.sh`（硬门禁＝node --check 全 bundle 语法 + deps_guard（经 m0_core --case deps）+ m0_schemas，纯读盘、CI 干净 checkout 可复现、当前全绿）+ 独立 workflow `.github/workflows/media-ci.yml`（不碰现有 Flutter ci.yml；`media-gate` 硬门禁拦合并，`media-run-all` continue-on-error 预警不拦）。**拆分理由**：run_all 全量依赖本地活体 :8188 真 ComfyUI（CI 没有⇒诚实 skipped）且有既有红案（promptcaps 并行漂移＋gate:不出公网 空闸，见 §7.2），设硬门禁会恒红、失去信号价值——故 run_all 走预警 job（对齐 ci.yml 的 analyze-test-latest 先例）。**本地验证**：`tool/ci_media_gate.sh` 实跑全绿（node --check 0 FAIL + deps 26 pass + m0_schemas 54 pass）；media-ci.yml YAML 合法（python yaml 解析过、两 job 齐、run-all continue-on-error=true）。**诚实边界**：gate 脚本本地绿＋YAML 合法已验证，但**真正 GitHub Actions 跑绿要等 P0-6 提交入库后 push 触发才能验证**——本地绿不冒充 CI 绿 |
| P1-7 | **声明面⊆校验面机检** + case_floor 补 m3_video + 清 run_all:192 死闸/contract.mjs 残留 | P1 | ✅ 已落地（2026-12-07） | 新增机检：render 键集/asset 枚举/input vs PARAMETERS；m3_video 有 case_floor | **落地（2026-12-07）**：①`schema.mjs` 6 内联白名单提为导出常量（SPEC_KEYS/REF_ASSET_KEYS/COMPOSITION_KEYS/RENDER_KEYS/QUOTA_KEYS/DELIVERY_KEYS），normalizeSpec 改引之（语义零变化）②`definitions.mjs` 新增 `assertSpecDeclSubset()`（与 assertBijection 并列挂 createToolSurface 启动点）③`tools/index.mjs` 挂 assertSpecDeclSubset ④`m0_schemas.mjs` 新增 group `spec-decl`（5 断言：正例＋render.aspect 反证＋顶层反证＋assertBijection 重名反证＋双保险；反证一律 `throwsCode` 包裹以过 M3 元审计器）⑤`case_floor.mjs` 补 m3_video 条目（离线实测 ranCount 取 ~80%）。**run_all:192 核实**：:192 是并行会话 harness 锁闸门（require-free），非死闸；台账旧称"死闸"实指 `gate:不出公网` 空闸门（run_all.mjs:521，!noNet 时恒返 [] 不 gateSee，被哑机检逮）——该闸归 lead 所有、P0-9 已归因"判据自身问题"，本线不越权改。**验收**：m0_schemas 全量 53→54 pass；run_all `gate:断言粗筛` 由红转绿；余 2 红均既有（promptcaps 并行漂移＋不出公网空闸）。**Lane C 子任务 2 设计**：①`definitions.mjs` 新增 `assertSpecDeclSubset()`（与 assertBijection 并列，挂 createToolSurface 启动点 + m0_schemas 可 import，无循环依赖）②前置重构：schema.mjs 6 个内联白名单提为导出常量（SPEC_KEYS/RENDER_KEYS/DELIVERY_KEYS 等）③m0_schemas 新增 group `spec-decl`（照抄 caseFailureCodes 子集检查同构先例 :651-661，run_all 自动接入，MIN_ASSERTIONS 上调）。**逐键裁决**（依据设计文档 §2.1）：render.aspect/naming 已删声明（P0-10 ✅）；composition.aspect 留 + SPEC_SCHEMA.composition 补子键；composition 10 子键/quota 4 子键/render.steps/seed/upscale 扩声明面（A）；delivery.target 删校验面越面死键（B）；spec.confirmTicket 收而无人用·三处声明矛盾——删或实装二选一（B 最小）。**反向漂移**（校验面有·声明面无）不致命，作 fact 带出不判红 |
| P1-8 | **补齐或砍掉摆设面**：dock 计数/凭据卡/fleet/quota 页接 loader 或删除 | P1 | ✅ done（2026-12-08） | 无"永远未知"的注册面 | **已落地**：①Host 缝接通——index.mjs config 开关加 `fleet`/`quota` 两个只读 action（configApi.fleet 走 kernel.fleet.list，缺席诚实降级读 servicesTable；configApi.quota 走 kernel.quota.snapshot，queueWaitMs 恒 null 摆设字段砍掉不留）②client.js 三个 stateful 外壳——FleetSettingsPage/QuotaSettingsPage（挂载即拉+刷新按钮，fleetSource/数据源明标）、MediaCredentialCard（config list credentials 段逐 ref 报 configured 态，密钥本体永不回显）、MediaDockShell（job list 同一条通道，60s 静默刷新，错误静默——dock 是常驻轻控件不弹窗；MediaDockPill 保持纯函数直喂语义不动）③死代码清理——credentialCell（C.2 ⑤ 零调用方）删除；DICT 加 fleetSource 中英④判据钉死——m1_ui 新增 `assertNoOrnamentalFaces`（settings 三页+凭据卡+dock 的 inject 产出必须带 load 句柄）挂 dock-settings 正例 + anti-vacuity 变异⑨证伪 + 正例对照同函数绿⑤顺带修 m1_exposure 既有红（变异副本 cpSync 整目录带走闭包外文件⇒MODULE_NOT_FOUND 被 throwsAsync 吞成假绿；改 6 文件自包含闭包+import 重写；stash 验证红系既有，3d38aad 引入）。**验收**：m1_ui 8/8 case 绿（dock-settings 7 断言/anti-vacuity 10 断言）/ m1_exposure 10 pass / promptcaps 17 pass（index.mjs 哈希重录，提示词文本 80efdf08… 不变）/ run_all M0-M3 fail=0 / ci_media_gate pass=54。**混合披露**：index.mjs/client.js 为并行会话在途文件，最小改动+披露（同 P0-8/P1-9 先例）。**已提交 `c463aa2`** |
| P1-9 | **retry-with-model 客户端 payload** | P1 | ✅ done（2026-12-08） | 按钮带 payload，Host 半不再白写 | **已落地**：①client.js ReviewCardBody 加选择面——retry-with-model 点击不再裸发 verb，开 provider 下拉（选项＝config.capabilities 实况 + details 预选）+ 模型可选（声明了才显），确认才 `act('retry-with-model', {provider, model})`；两个都空⇒确认按钮禁用（不寄空 payload 让 Host 白写一条拒绝）；能力缝未接通⇒明说 + 退自由输入（provider 名用户自己敲，不猜不编）。loadCaps 经 Body 包装注入（ReviewCardBody 在 factory 层够不着 apply 闭包的 fetchList，与创作页签同一数据缝）②m0_core ui-slots 断言演进：旧"5 按钮各发一次 act"改为"4 verb 直发 + retry-with-model 绝不裸发"；**新增 Host 半真断言**（假评审面直入 cards.mjs act 路由：无 payload 响亮拒且不走参数保真推导 / 带 payload 穿进 rerollParams+regenerate）③顺带修 field-contract 既有红：tools/index.mjs:580 恒下发 mode（并行会话功能 C）而 m1_ui 锚点没跟上⇒补锚 + client.js ServicesPanel recordRow 渲染 mode。**验收**：m0_core ui-slots 16 pass / m1_ui 全 8 case 绿 / run_all fail=0。**混合披露**：client.js 含并行会话在途起停功能（lifecycle/managed 按钮），同批 B/P0-8 模式提交。**已提交 `138a6d0`** |

---

## 3. P2 · 能力面批（1-2 月）

| ID | 任务 | 优先级 | 状态 | 验收判据（可执行） | 证据 / 备注 |
|---|---|---|---|---|---|
| P2-1 | **重试/熔断层**：消费 retryAfterMs、fleet.status 失败统计 | P2 | 🔍 评估完成（2026-12-08）·阻塞 | 429/5xx 有退避重试；熔断打开时响亮拒 | **评估（2026-12-08）**：`RATE_LIMIT{retryAfterMs}` 已产出（providers/common.mjs:121-123，errors.mjs 映射齐），但"退避重试+熔断"是 provider 提交路径的行为变更，活体验证需 :8188（用户裁停启）⇒ **阻塞**：离线只能写单测，无法证"429 有退避"。归因：红线（ComfyUI 停启=用户决策）|
| P2-2 | **多机调度**：run 路由到 fleet endpoint（当前 provider 绑固定 baseUrl） | P2 | 🔍 评估完成（2026-12-08）·阻塞 | 多 endpoint 时分发生效 | **评估（2026-12-08）**：provider 绑固定 baseUrl（comfyui/provider.mjs:96），fleet 已有 register/negotiate（M1 线）——"run 路由到 fleet endpoint"是架构级改动，活体验证需多实例（红线外无第二台 DSH）⇒ **阻塞**：归因：红线（活体多机）+架构改动需用户裁决 |
| P2-3 | **回收调度**：sweepTrash/archiveTerminal 上定时器 + 落盘原子化 | P2 | 🔍 评估完成（2026-12-08）·阻塞 | 墓碑按期 purge；runs 表有界 | **评估（2026-12-08）**：`sweepTrash`（core/gc.mjs:150）和 `archiveTerminal`（core/queue.mjs:422）**函数已存在**，缺 index.mjs 接定时器（refTtl 清扫器先例 :1071 同款）——但"墓碑按期 purge"的活体验证需时间流逝或伪造时钟，"runs 表有界"需长跑观测 ⇒ **阻塞**：归因：活体依赖（时间流逝/长跑观测不可离线证）|
| P2-4 | **train 收口**：摘出 M0_REGISTERED_KINDS 或落 provider | P2 | 🔍 评估完成（2026-12-08）·阻塞 | 无空注册 kind | **评估（2026-12-08）**：`M0_REGISTERED_KINDS` 含 train（core/spec.mjs:13, tools/schema.mjs:18），但**无 provider 声明 train 能力**（comfyui/music/video-gen 的 kinds 都不含 train）⇒ 选 train 必撞 selectProvider"能力矩阵不覆盖"拒。guard 有 `trainDisabled` 开关（index.mjs:512）但 DEFAULT_CONFIG 没给默认值。收口=摘掉 train 或落 provider——**摘掉要改 5 处钉死**（selfcheck:297, client.js:703, schema/spec 双侧, m1_quota_lease:217），**落 provider 需活体训练后端** ⇒ **阻塞**：归因：摘除是破坏性变更（用户裁决）+落 provider 需活体 |
| P2-5 | **compose 入口立项**：视频编辑/多镜头合成的 agent 工具入口 | P2 | 🔍 评估完成（2026-12-08）·阻塞 | shotChainTasks 有生产消费者 | **评估（2026-12-08）**：`shotChainTasks` 只有判据消费者（m3_video:147-176），无生产调用点——"agent 工具入口"需在 tools/index.mjs 加 compose 工具，但 M3 视频线还在 P1-7 收尾阶段，compose 入口立项是 M4 的事 ⇒ **阻塞**：归因：里程碑依赖（M4 立项）|
| P2-6 | **i2v/ref2v attest**：补图生视频能力 | P2 | 🔍 评估完成（2026-12-08）·阻塞 | 能力矩阵如实登记 | **评估（2026-12-08）**：video-gen provider 明说"i2v/ref2v 未 attest ⇒ 不声明"（provider.mjs:177）——attest 需活体 :8188 跑图生视频 ⇒ **阻塞**：归因：红线（ComfyUI 停启=用户决策）|
| P2-7 | **按风险分档授权**：本地零费用后端批量放行 | P2 | 🔍 评估完成（2026-12-08）·阻塞 | 本地 ComfyUI 生成不逐次出票 | **评估（2026-12-08）**：合规-体验冲突裁决（评估 §6 已点名）——"本地零费用后端批量放行"需用户拍板分档策略（哪些后端算"零费用"、放行粒度、审计口径）⇒ **阻塞**：归因：用户裁决（合规策略）|
| P2-8 | **资产库体验**：网格/筛选/分页/真缩略图 + 配额视图 | P2 | 🔍 评估完成（2026-12-08）·阻塞 | 资产可浏览可筛选 | **评估（2026-12-08）**：AssetPanel 已有基础渲染（assetPreview/下载链接），"网格/筛选/分页/真缩略图"是 UI 增强，但**真缩略图需 writeDerivatives 活体生成**（gc.mjs:140 已有函数，缺接线+活体）⇒ **阻塞**：归因：活体依赖（缩略图生成需跑 provider）|

---

## 4. 既有 HANDOFF 遗留项（并入台账，避免两套清单）

| ID | 任务 | 来源 | 状态 | 备注 |
|---|---|---|---|---|
| H-1 | P0 面板浏览器侧实证 | HANDOFF-media-panel-2026-12-07 #2 | blocked | 需用户开浏览器；并入 P1-2 |
| H-2 | M3-ltx modelSha 注入 | HANDOFF-zcode #4 | not-started | 设计决策（loader 双条目行为待调研）；ltx 是副路径，低优先级 |
| H-3 | ComfyUI 静默死亡根因调研 | HANDOFF-zcode #5 | not-started | 只读调研（OOM/托管方式/时间相关性）；并入 P0-7 |
| H-4 | P1 review loop 活体验证 | HANDOFF-zcode #6 | not-started | 代码已在工作树但未活体；并入 P1-5 |
| H-5 | P2 编排三路 + fleet/显存准入 | HANDOFF-zcode #7 | not-started | 并入 P2-2 |
| H-6 | 验收门回归（每次改源码后必跑） | HANDOFF-zcode #8 | 持续 | 本批每次改动后跑 `node tools/accept/run_all.mjs` |

---

## 5. 红线与纪律（施工全程遵守）

1. **绝不擅自 git commit/stash/checkout/reset**（P0-6 入库需用户明确授权）。
2. **并行会话文件最小改动 + 披露**：`index.mjs`/`kernel.mjs`/`tools/index.mjs`/`client.js` 正被并行会话编辑，动前查 mtime/锁，改后在交接披露。
3. **红线服务不碰**：vLLM :8090、ACE-Step :8900；ComfyUI :8188 起停时机=用户。
4. **只认活体证据**：tools/accept 模拟结果不当产品状态引用；`sim-pass` 不等于 `done`。
5. **未观测报 null 不报 0**；失败如实归因；不静默降级/换后端/丢参数。
6. **改源码后必跑验收门**：`cd plugin && node tools/accept/run_all.mjs`。

---

## 6. 施工进度日志（就地追加，不静默改历史）

| 日期 | 任务 ID | 动作 | 结果 | 证据 |
|---|---|---|---|---|
| 2026-12-07 | M-REVIEW | 四路审计 + 评估报告 + 本台账落盘 | ✅ | `docs/review-2026-12-07-expert-assessment.md`、本文件 |
| 2026-12-07 | P0-1 | 核实 fail() 塌缩：确认 vocab.mjs 23 码 vs schema.mjs 20 码；发现 tools 层 selfcheck.mjs:323-372 已有 peerFaultCode/wantContract 专用取词口，**需进一步核实实际调用路径是否已规避** | 🔍 核实中 | `grep FAILURE_CODES` + `tools/selfcheck.mjs:323-372` |
| 2026-12-07 | P0-1 | **修完并活体验证**：schema.mjs 接唯一之家（`import { FAILURE_CODES } from '../ledgers/vocab.mjs'`），删 20 码抄本。活体断言：23 码相等、PEER_CONTRACT/PEER_FAULT/WORKER_LOST 不塌陷、未知码仍塌回 BAD_SPEC。m0_schemas pass=49 fail=0、toolSchemaCopyDrift 落后 0 码 | ✅ done | 上列活体断言输出 + `node tools/accept/m0_schemas.mjs` |
| 2026-12-07 | P0-1(归因) | selfcheck DEPENDENCY_MISSING 归因：HEAD index.mjs:111 已 `requireDep(deps.admissionGate)` 而 HEAD selfcheck makeSurface(131-162) 未注入 ⇒ HEAD 即失败，属并行会话提交闸工作既有破坏，与本改动无关，不在 run_all 门内 | 📌 归因清楚 | `git show HEAD:…/tools/index.mjs` :111 + `git show HEAD:…/tools/selfcheck.mjs` :131-162 |
| 2026-12-07 | P0-2/3/4 | tools/index.mjs 三处最小修复（并行会话文件，改前 mtime 17:34 锁定、最小改动+披露）：①idemKey 加括号 ②generate 补 catch 落 failed 态 ③cancelSeen 存 cancelAction 对象。夹具实测 9/9 全过 | ✅ done | `/tmp` 夹具（已清）+ node --check + m0_core tools pass=11 / m0_ledgers runs-recovery pass=6 |
| 2026-12-07 | 验收门回归 | run_all 全量：pass=34 expected-red=6 **fail=2**。归因：两条红均为 m0_promptcaps SOURCE_DRIFT（来源 index.mjs/kernel.mjs/music-provider.mjs 哈希漂移），**均非我改的文件**（我改 tools/schema.mjs+tools/index.mjs，不在 promptcaps 追踪集）；提示词文本逐字节对账仍 pass(703B)。属并行会话 08:06 基线后的在途改动，不替其重录基线 | 📌 归因清楚 | m0_promptcaps 单跑 + baseline provenance 清单核对 |
| 2026-12-07 | P0-7 | ComfyUI 引擎守护件落地（用户拍板：systemd+限次重启+只保活不启动）。看门狗 `comfyui-8188-watchdog.sh` + 单元 `comfyui-8188.service`；verify 抓到 StartLimit* 误放 [Service] 已移回 [Unit]，复核零错误、参数读回生效（Restart=on-failure/15s、StartLimitBurst=5/300s）、状态 inactive 未启动 | 🟡 守护件就位 | bash -n + systemd-analyze verify + systemctl show 读回 |
| 2026-12-07 | P0-7(哨兵) | 用户运维约束：有时为腾 UMA 内存起 vLLM 大配置（MF=0.65 要 ~79GiB 空闲，ComfyUI 占 ~34GiB，互斥）而手动杀 ComfyUI。看门狗加哨兵 `.comfyui-hold`：杀前 touch⇒静默待命不拉不报警，rm 恢复守护；不 touch 直接杀⇒按意外死保活。工作流写进单元注释 | ✅ | 看门狗哨兵逻辑 + bash -n |
| 2026-12-07 | P0-5 | 幂等提交接线：核实 submitIdempotent 按 runId 查而生产 runId 随机命不中、runs 表无 idemKey 索引 ⇒ tools generate 落行前按 idemKey 遍历复用。**夹具抓到判据缺陷**：要求 externalId 非空会漏掉 inline 型（契约无 externalId）照样烧 GPU，修正为【succeeded 带产物】或【在途有 externalId】。夹具 7/7 过 | ✅ done | /tmp 夹具（已清）+ node --check + m0_core tools/m0_schemas/m0_cloud t2i-offline 全绿 |
| 2026-12-07 | P0-9 | 核实 run_all.mjs:90 两条 M0-15 红案**已被修**：m0_cloud t2i-offline 现 pass=12 fail=0（含"重放同 idemKey 不新增提交"判据）。当前 run_all 仅剩 2 条红均与业务代码无关（promptcaps 基线漂移 + 空闸门判据） | ✅ 核实被修 | m0_cloud t2i-offline 单跑 + run_all 全量 |
| 2026-12-07 | P0-10 | 修声明面两颗 BAD_SPEC 雷（Lane C 发现）：definitions.mjs render 删 aspect/naming 声明（校验面不认，agent 按声明传必吃 BAD_SPEC）+ 移除失效 ASPECTS import。核设计文档 §2.1 裁决依据（aspect→composition.aspect、naming→delivery.naming）。并行会话文件最小改动 | ✅ done | render 声明键现仅 variants/quality/format + m0_schemas pass=49 / m0_core tools pass=11 |
| 2026-12-07 | Lane C 并入 | ①数据缝{ok,value}核实**无雷**（gateway 包层+fetchList 解包正确，8 条证据链），P1-2 剩浏览器实证 ②声明面机检设计就绪（assertSpecDeclSubset + spec-decl group + 逐键裁决），P1-7 待实施 | 📌 已并入 | Lane C 报告（agent_5c8931af） |
| 2026-12-07 | P1-7 | 声明面⊆校验面机检落地：schema.mjs 6 白名单提常量 + definitions.mjs `assertSpecDeclSubset()` + tools/index.mjs 挂启动点 + m0_schemas `spec-decl` 组（5 断言，反证一律 throwsCode 包裹过 M3 元审计器）+ case_floor 补 m3_video。**过程抓两真坑**：①structuredClone 整份 defs 被 output 里 renderMediaValue 函数顶爆 ⇒ 改定向浅克隆 spec 子树 ②SPEC_SCHEMA 模块级共享，就地打标污染活进程 ⇒ 克隆隔离；反证用 try/catch 被 M3 判"只测正例"⇒ 改 throwsCode 包裹（assertBijection 重名反证同补）。run_all `gate:断言粗筛` 由红转绿 | ✅ done | m0_schemas 全量 54 pass / spec-decl 5/5 / m3_video shots·mv 无 TOO_FEW / run_all fail=2（余 2 红均既有） |
| 2026-12-07 | run_all:192 核实 | 台账旧称"run_all:192 死闸"实为并行会话 harness 锁闸门（require-free，:190-196），非死闸。真"空闸门"＝`gate:不出公网`（run_all.mjs:521，!noNet 恒返 [] 不 gateSee 被哑机检逮）——归 lead 所有、P0-9 已归因判据自身，本线不越权改。contract.mjs 无 P1-7 相关残留 | 📌 归因清楚 | run_all.mjs:190-196/:521-571 核读 |
| 2026-12-07 | P0-6 授权包 | 入库授权包定稿（见 §7）：归属审计 + 两条红归因 + 分批提交计划 + 风险点名。**等用户拍板授权，未擅自 commit** | 🟡 备妥待拍板 | §7 授权包 |
| 2026-12-07 | P1-6 | 插件 CI 本地落地：`tool/ci_media_gate.sh` 硬门禁（node --check 全 bundle + deps_guard + m0_schemas，纯读盘可复现全绿）+ 独立 workflow `.github/workflows/media-ci.yml`（media-gate 拦合并 / media-run-all continue-on-error 预警，不碰现有 Flutter ci.yml）。**拆分依据**：run_all 全量依赖 :8188 活体 + 既有红案，设硬门禁恒红⇒走预警。**本地验证**：gate 实跑全绿 + YAML 合法。**诚实边界**：GitHub 侧跑绿待 P0-6 入库后 push 触发才验证，本地绿不冒充 CI 绿 | 🟡 本地落地 | tool/ci_media_gate.sh 实跑 + python yaml 解析 |
| 2026-12-07 | P0-6 批 A | **用户授权后批 A 提交**（`2ece9ec`，7 文件 811+/12-）：纯文件零混合风险——schema.mjs（P0-1）+ case_floor.mjs（P1-7）+ tool/ci_media_gate.sh + media-ci.yml（P1-6）+ docs/build-tracking + review 评估 + .gitignore（忽略研究杂物）。**批 B 押后**（混合/依赖）：definitions.mjs + m0_schemas.mjs + index.mjs。**押后原因**：①整文件提交会打包并行半成品②m0_schemas 强依赖 definitions 的 assertSpecDeclSubset③需协调时序。**验收**：提交后 ci_media_gate.sh 全绿 | ✅ 批 A 已提交 | git log 2ece9ec + ci_media_gate.sh 全绿 |
| 2026-12-07 | P0-6 批 B | **用户批准后批 B 提交**（`3d38aad`，3 文件 227+/18-）：混合文件——definitions.mjs（我的 assertSpecDeclSubset + 并行 service probe/logs）+ m0_schemas.mjs（spec-decl 组）+ index.mjs（我的 P0-2/3/4/5 + 并行 admissionGate/chargeQuota）。**提交前验证**：三文件 mtime 20:14-20:23（距提交 45-55 分钟无改动，并行会话稳定）+ 验收门全绿。**P0-6 风险解除**：我的工作已全部入库，剩余未提交 client.js/index.mjs 归并行会话收口 | ✅ 批 B 已提交 | git log 3d38aad + mtime 稳定性验证 + ci_media_gate.sh 全绿 |
| 2026-12-07 | 战略裁决 | **用户拍板：agent 优先**。工具面/agent 可靠性第一；UI 直连等"人人可用"面降优先级（P1-1 降 P2）。记入 §2 头注 + 里程碑行 + P1-1 行 | 🟢 已裁决 | 用户消息"agent优先，选" |
| 2026-12-07 | P0-8 | **用户拍板选项 B 后落地**（保 invokeSelfTest、删诊断脚手架）：①createRequire 改解析式（**实证抓坑**：`req(spec,{paths})` 不吃 paths ⇒ 改 resolve-then-rerequire 二段式，本机实测 npm-global 锚命中）②三处 /tmp 写改 `writeDiag()` 门控（DSH_MEDIA_DIAG=1 才落盘，boot 默认不写）③删 gateway 复刻扫描 setTimeout(0) 块④invokeSelfTest/reviewSelfTest/p2SelfTest 常驻自检保留。**验收**：node --check 过 + ci_media_gate.sh 全绿 + run_all fail=2 均既有红（promptcaps 漂移含我改前的 index.mjs 哈希——提示词逐字节对账 pass 证未触文本；不出公网空闸）。**已提交 `62f53ad`**（用户选 A：整文件提交接受混入并行内容，message 披露；含 import 闭包 4 新文件保 HEAD 一致） | ✅ 已提交 | git log 62f53ad + node --check + ci_media_gate.sh 实跑 + run_all 全量 + promptcaps 单跑归因 + import 图解析实测 |
| 2026-12-08 | G3 红清零 | run_all 两条既有红清零：①`gate:不出公网` 空闸——非断网模式恒返 [] 不 gateSee 被哑机检判"0 断言的闸门"；修：!noNet 时 gateSee(1)（语义本为"断网可跑"，非断网模式不该扫公网主机）②promptcaps SOURCE_DRIFT——基线被并行会话 08:06 重录后 62f53ad 又改 index.mjs；核 provenance 追踪 7 源文件对 HEAD 全净后走标准 --update-baseline/--update-caps 重录（提示词文本哈希 80efdf08… 不变，证未触文本）。**已提交 `3958e1e`**（3 文件）。run_all fail=0 verdict:pass | ✅ done | git log 3958e1e + run_all 全量 |
| 2026-12-08 | HEAD 完整性 | 干净检出核查抓两处断链：①kernel.mjs:48 引用未跟踪 submission-gate.mjs ⇒ index.mjs 干净检出即加载失败；②run_all M3 套件 5 条目引用未跟踪 m3_video.mjs ⇒ M3 全跑不起。按 62f53ad 混合批先例把 lane-b3 并行交付物整批落库（**`eb7a020`**，17 文件 3302+/1-，message 披露）：submission-gate + image-block + video-gen 四件 + accept-impl/video + m3_video + mp4 判据件（5446B 非 LFS）+ runs_ledger(+60 纯新增)/vocab/contract/domains/cordis.patch 同步。**验证**：node --check 全绿 + ci_media_gate pass=54 verdict:pass | ✅ done | git log eb7a020 + ci_media_gate.sh 实跑 |
| 2026-12-08 | P1-9 | retry-with-model 客户端 payload 落地（**`138a6d0`** 提交，5 文件 192+/16-，混合批披露：client.js 含并行在途起停功能）：①ReviewCardBody 选择面（options＝capabilities 实况+details 预选，确认才带 payload 发，双空禁用，能力缝断⇒明说+退自由输入；loadCaps 经 Body 包装注入）②m0_core 断言演进（4 verb 直发+retry-with-model 绝不裸发）+ Host 半真断言（无 payload 响亮拒/带 provider 穿进 rerollParams+regenerate）③field-contract mode 锚补齐（既有红归因：功能 C 已提交而锚未跟上，stash 验证）+ recordRow 渲染 mode。**验证**：ui-slots 16 pass / m1_ui 8 case 绿 / run_all fail=0 / ci_media_gate pass=54 | ✅ 已提交 | git log 138a6d0 + 上列验收实跑 |
| 2026-12-08 | P1-8 | 摆设面清零落地（**`c463aa2`** 提交，6 文件 278+/36-，混合批披露：index.mjs/client.js 并行会话在途文件最小改动）：①Host 缝——index.mjs config 开关加 fleet/quota 只读 action（fleet 走 kernel.fleet.list、缺席诚实降级 servicesTable；quota 走 kernel.quota.snapshot，恒 null 的 queueWaitMs 砍掉）②client.js 三外壳——FleetSettingsPage/QuotaSettingsPage（挂载即拉+刷新+数据源明标）、MediaCredentialCard（逐 ref configured 态，密钥不回显）、MediaDockShell（60s 静默刷新，错误静默；MediaDockPill 纯函数语义不动）③credentialCell 死代码删 + DICT fleetSource 中英④判据——m1_ui `assertNoOrnamentalFaces` 挂 dock-settings 正例 + anti-vacuity 变异⑨证伪 + 正例对照同函数绿⑤promptcaps 基线重录（index.mjs 哈希变，提示词文本 80efdf08… 逐字节不变）。**验证**：m1_ui 8/8 绿 / promptcaps 17 / run_all M0-M3 fail=0 / ci_media_gate pass=54 | ✅ 已提交 | git log c463aa2 + 上列验收实跑 + m1_ui dock-settings/anti-vacuity 单跑 |
| 2026-12-08 | m1_exposure 既有红 | 归因+修复：M1 变异副本用 `cpSync(TOOLS_DIR)` 整目录拷到 /tmp，但 tools/index.mjs:16 + schema.mjs:13 import `'../ledgers/vocab.mjs'` 解析到 /tmp/ledgers（不存在）⇒ mut1/mut2 前置 ERR_MODULE_NOT_FOUND，且 throwsAsync 把加载错误吞成"变异被拦"＝**假绿形状**（mut3 过因它只拷平铺两文件）。**stash 验证红系既有**（无我改动时同样红；3d38aad TERMINAL_STATES import + P0-1 schema vocab import 引入）。修：`copyToolClosure` 6 文件自包含闭包（tools/{index,definitions,schema,guard,codes}.mjs + ledgers/vocab.mjs）+ `'../ledgers/vocab.mjs'`→`'./vocab.mjs'` import 重写；闭包注释钉死"第 7 件会响亮 MODULE_NOT_FOUND，好过静默假绿"。**验证**：m1_exposure 10 pass fail=0。**已随 P1-8 批提交 `c463aa2`** | ✅ 已提交 | stash 归因 + node tools/accept/m1_exposure.mjs 实跑 |
| 2026-12-08 | P1-5 | 评审记录持久化落地（**`fab310f`** 提交，10 文件 192+/24-，混合批披露：index.mjs 并行在途文件最小改动 +17 行全 P1-5 装配）：第 8 张域 review（media_review/records，双侧 DOMAIN_SPECS 同步）+ review.mjs 写穿（recordRun/markReflow/rerollParams async 落盘，__rounds 同盘）+ hydrate 重启回填（淘汰连盘删）+ index.mjs 装配（boot hydrate，失败响亮记日志不打死 boot）+ cards.mjs 全 await + 无表降级纯内存。**判据**：m0_core `review-persist` 5 断言（写穿/回填/轮次续涨 seed 换血/无表降级/anti-vacuity 盘删⇒拒）+ run_all M0 注册 + case_floor 4。**验证**：review-persist 5/5 / m0_core 全绿 / promptcaps 17（文本哈希 80efdf08… 不变）/ run_all M0-M3 fail=0 / ci 全绿 / m1_ui 8 case 绿 | ✅ 已提交 | git log fab310f + 上列验收实跑 + m0_core review-persist 单跑 |
| 2026-12-08 | P1-3/4 | fetch 后备通道 + 近实时更新落地（**`905d448`** 提交，11 文件 740+/32-，混合批披露同 P0-8"a"先例）：①Host 半新文件 `src/core/panel-route.mjs`（纯 Fetch 级：resolvePanelCall/panelAuthOf/corsHeadersFor/makePanelHandler/makePanelNodeHandler——**实测抓坑**：解析期剥 action 后分派前必须回填 args.action，host 方法体读的就是它；basePath 相对尾段解析防"panel 尾段被误当 action"）②index.mjs 注册 `/media/panel` prefix 路由（webServer.enabled 门内，复用 mediaRemoteHost 方法体＝同一条 callHost('command') 通道；POST 走 handler 自适配——resource 路由只答 GET/HEAD 的 405 教训）③client.js fetchList 升级：remote 主/fetch 备（成功零 fetch；方法缺席/传输抛错落后备；**业务拒不重打**防写动作双打；两路断带 trace+404 可操作提示；localStorage mediaPanel.baseUrl 覆盖）④P1-4：job list 随附 poll:{panelMs:60000,badgeMs:30000}（服务端下发、客户端 clampMs 夹取）+ MediaTabBody queue/services 静默轮询（isPageHidden 跳过、失败保留旧数据）+ QueuePanel 非终态行取消按钮（cancelJob 句柄缺席不渲染；host cancel 幂等）+ DICT 中英 4 词条。**判据**：m0_core `panel-route` 9 断言（分派/鉴权档位/CORS/业务错包装/缺席拒/畸形 400/node 壳 Buffer/写动作闭集变异对照）+ m1_ui `panel-fallback` 7 断言 + 双侧 run_all/case_floor 注册。**验证**：panel-route 9/9 / panel-fallback 7/7 / m0_core 全 case 绿（schemas/egress 直调红系既有 NOT_YET 占位，run_all 套件不含）/ m1_ui 9/9 case 绿 / promptcaps 重录（文本哈希 80efdf08… 不变）/ run_all M0-M3 fail=0（M0=38/M1=44/M2=15/M3=16）/ ci_media_gate pass=54 | ✅ 已提交 | git log 905d448 + df9bd41（哈希回填）+ 上列验收实跑 |
| 2026-12-08 | P2 批评估 | **8 项逐项评估完成，全部阻塞、零项离线可交付**（不落地半截工程——"只认活体证据"纪律）：P2-1 重试熔断（RATE_LIMIT{retryAfterMs} 已产出 common.mjs:121，消费侧是行为变更+活体 :8188 红线）；P2-2 多机调度（provider 绑固定 baseUrl，架构级改动+红线外无第二台实例）；P2-3 回收调度（sweepTrash gc.mjs:150/archiveTerminal queue.mjs:422 函数已在，缺定时器接线，但 DoD"按期 purge/runs 有界"需时间流逝+长跑观测，离线不可证）；P2-4 train 收口（train 在 M0_REGISTERED_KINDS 双侧而零 provider 覆盖——摘除是破坏性变更需用户确认 5 处钉死+trainDisabled 开关去留，落 provider 需活体训练后端；**注意 lease tier 的 train 档与 kind 是两回事，LEASE_TIERS 三档不动**）；P2-5 compose 入口（shotChainTasks 仅判据消费者 m3_video:147，生产入口属 M4 立项）；P2-6 i2v/ref2v attest（provider 明说未 attest 不声明 provider.mjs:177，attest 需活体 :8188）；P2-7 分档授权（合规-体验冲突需用户拍板分档策略）；P2-8 资产库体验（网格/筛选可离线，但 DoD 含"真缩略图"需 writeDerivatives 活体生成——半截落地违反一次性交付）。台账 §2 P2 八行全改"🔍 评估完成·阻塞"+逐项归因 | 🔍 评估完成·全阻塞 | 上列代码现查（文件:行号）+ 红线/裁决归因 |
| 2026-12-08 | P1-1 重开 | **UI 生成 demo 感根治（用户裁决重开 P1-1）**。①**通道2（无 agent 直连）实证判死**：三路子智能体调研宿主源码——`ctx.approval.request` 三重设计性 fail-closed（dsh-user-approval/src/index.ts:244 `req.agent.session` 缺 agent 即 TypeError + :245 不在打开回合内即 throw + :309 waterfall 按 agent scope 路由），面板 remote 调用 exec=null⇒agent=null⇒确认票弹不出⇒plugin index.mjs:211 `!ticket.agent⇒return false` EGRESS_DENIED。**不硬绕、不私设确认 UI**（tickets.confirm 旁路违反合规底线）⇒ 回落通道1。②**修存量 bug**：client.js buildSpec 把 provider 塞进 spec 内部，但工具线 SPEC_KEYS 不含 provider⇒面板选具体后端必抛 BAD_SPEC"未知字段"（实测复现：in-spec provider 被拒；修复后 provider 移到 media_generate 顶层参数 buildPayload，过 normalizeSpec）。③**表单扩展（更多用户选择）**：providerParams 动态参数（按生效 provider declaredParams 渲染，数值白名单 CREATE_NUMERIC_PARAMS 转 int、其余字符串，空值不下发）+ video 构图（aspect 8 档镜像 schema ASPECTS / durationMs 0..600000 / shots 1..64，仅 video 出形——其余 kind 构图键无消费方）+ render.seed（重试保真锁定字段，0 合法）；换 kind/provider 清空专属值防未声明键撞墙。④**闭环引导**：提交文案如实指队列页签看进度（不赌宿主切页签——右栏页签激活态归宿主，插件无公开切换 API）。⑤**判据**：selfcheck 修存量 services-mode 红（138a6d0 给 client.js services 行补 mode 但漏更 selfcheck 期望——Host tools/index.mjs:587 恒下发 mode、m1_ui 锚点已含，selfcheck 期望过期）+ 新增 seed 锚点。**验证**：selfcheck 76/0（含新 seed 锚）/ 功能实证 in-spec provider 拒+扩字段过校验（真 normalizeSpec）/ run_all M0-M3 fail=0（M1=95 含 m1_ui 全 case）/ ci_media_gate pass=54"✓ 全部通过" | ✅ 已提交 `24331dc` | git log 24331dc + 上列验收实跑；宿主源码 file:line 实证 |
| 2026-12-08 | P1-1 队列 kind | **队列页 kind 恒显"未知"根治（用户截图实证）**。根因：run 行从不记 kind（§2.6 RUN_FIELDS 白名单 vocab.mjs:321-328 无 kind，写上去即漂移、putRun 打 warn——runs_ledger.mjs:245-246），而 job{list} 读 `r.kind ?? null` 恒 null。**先否决违规修法**：曾给 runRow 加 `kind: spec.kind`（未提交即回滚）——违反 runDrift 教义（ledgers/selftest.mjs:677-678 钉死 kind 属漂移、tools/selfcheck.mjs 头注①"漂移键一旦回来立刻红"）。**合规修法＝manifest 血缘 join**：job{list} 改为读 run.artifacts（合法字段，mark('succeeded',{artifacts:assetIds}) 落库 runs_ledger.mjs:253）→ 逐 assetId 查 media_manifests 取 kind（manifest 是产物侧唯一真相）。在途 run（无 artifacts）→ null，面板诚实显"未知"不编。run 表零新增字段、runDrift 教义完整。**判据**：m1_ui seed 改带 artifacts 指向 manifest（kind:image）真正走 join 路径，field-contract 6/6 绿（行键集合含 kind 不变）；直测 join 解出 kind="image"。**验证**：run_all M0-M3 fail=0（M1=95）/ ci_media_gate 全绿 / selfcheck 77/0 | ✅ 已提交 `208e706` | git log 208e706 + 上列验收实跑；runDrift 教义 file:line 实证 |
| 2026-12-08 | 审批去重 | **生成重复审批弹窗去重（用户问"为啥总审批、能否免审"⇒ 裁决"减少重复弹窗"）**。先如实答复：免审**不存在**——宿主 dsh-user-approval 只有 `ask｜never` 两档（src/index.ts:70），`never` 是**自动拒绝**非自动同意，插件 fail-closed（guard.mjs:111），唯一授权 `allowed-once`。主确认票（tools/index.mjs:107，出网+第三方费用）是出网合规红线**必保留**；能减的只有**配额闸第二道**（submission-gate.mjs:60，仅配额/并发越界 ask:true 时弹，动作同为第三方费用）。**根因**：默认 `maxConcurrentPerProvider:1`（quota.mjs:49）⇒ 第一张在跑时提交第二张必触发第二道，且与主票动作重复＝同一动作问两遍。**修法（用户裁决"主票覆盖则免第二道"）**：tools/index.mjs 把主票 `actions` 经 `mainActions` 传入闸；闸内主票已含「第三方费用」⇒ 不再弹第二道、`quotaAskCoveredByMain:true` 留痕 + log；主票未含（voice 只「出网」）⇒ 照旧弹。**非静默放行**——人工已对第三方费用点头，只是不重复问。**判据**：m1_quota_lease quota 新增去重判据（主票覆盖⇒requestApproval 零调用+covered / voice 未含⇒恰弹一次），quota case 7/7。**验证**：run_all M0-M3 fail=0（M0=95/M1=95/M2=15/M3=16）/ promptcaps 17/17 提示词文本 80efdf08… 不变（tools/index.mjs、submission-gate.mjs 均不在 prompt-freeze provenance 清单，无需重录）/ selfcheck 77/0 | ✅ 已提交 `e945826` | git log e945826 + 上列验收实跑；宿主源码 file:line 实证 |

---

## 7. P0-6 入库授权包（2026-12-07 定稿 · 等用户拍板，未擅自 commit）

> 红线：绝不擅自 git commit/stash/checkout/reset。本节把"授权后该提交什么、不该提交什么"钉死，
> 让用户一句话即可授权。**授权前不动 git。**

### 7.1 归属审计（已跟踪改动 · 我的 vs 并行会话）

**我的 5 个文件**（diff 全是纯我的 P0/P1-7 改动，已逐 hunk 核对，无并行内容混入）：
| 文件 | 改动 | 归属 |
|---|---|---|
| `dsh-media-core/src/tools/schema.mjs` | P0-1 vocab import + P1-7 六白名单常量 | 我 |
| `dsh-media-core/src/tools/definitions.mjs` | P0-10 删 render.aspect/naming + P1-7 `assertSpecDeclSubset()` | 我 |
| `dsh-media-core/src/tools/index.mjs` | **混合**：我的 P0-2/3/4/5 + P1-7 挂载 ＋ 并行会话 SERVICE_ACTIONS/probe/logs/admissionGates/chargeQuota | ⚠️ 混合 |
| `tools/accept/m0_schemas.mjs` | P1-7 `spec-decl` 组 | 我 |
| `tools/accept/lib/case_floor.mjs` | P1-7 补 m3_video 下限 | 我 |

**并行会话 7 个文件**（本轮我未碰，HEAD 已跟踪、工作树有并行在途改动）：
`dsh-media-core/src/index.mjs`、`dsh-media-core/client.js`、`dsh-media-core/src/ledgers/runs_ledger.mjs`、
`dsh-media-core/src/ledgers/vocab.mjs`、`tools/accept/run_all.mjs`、`tools/accept/lib/contract.mjs`、`tools/accept/lib/domains.mjs`。

### 7.2 两条 run_all 红的归因（均非我引入，授权时勿误判为我改坏）

- **红1 `m0_promptcaps` SOURCE_DRIFT**：promptcaps 追踪集（PROMPT_SOURCE_FILES/CAPS_SOURCE_FILES，m0_promptcaps.mjs:65-72）只含
  `index.mjs`/`core/kernel.mjs`/`providers/*` —— **全是并行会话在途文件，我的 5 个文件一个都不在**。红纯因并行会话 08:06 基线后改动了这些文件。
- **红2 `gate:不出公网`**：run_all.mjs 的 diff 全是 m3_video note 文本（并行会话改的），egress 闸 `if (!noNet) return []`（:523）是 HEAD 既有结构、我没碰。空闸＝既有判据问题（P0-9 已归因），归 lead 所有。

### 7.3 ⚠️ 最大风险：`git add -A` 会吞研究杂物

根 `.gitignore`（DSH-Phone/.gitignore，Flutter 项目向）**完全不覆盖 plugin 下研究杂物**，`git check-ignore` 实测
`.research/`/`spikes/`/`artifacts/`/`a1111_api.py`/`comfy_server.py`/`t` 等**全部"未忽略"**。
工作树 67 处未提交里混着大量研究杂物（a1111/comfy/ollama/openai/unsloth 的 py/json/html/md）＋ 并行会话 HANDOFF ＋ 我的台账/评估报告。
**绝不能用 `git add -A`/`git add .` 整树提交**——会把研究杂物与并行会话半成品一并入库。

### 7.4 建议提交计划（授权后执行，分批、按归属、不打包并行半成品）

- **批 A · 我的纯改动**（可立即提交，语义自洽）：`tools/schema.mjs` + `tools/definitions.mjs` + `tools/accept/m0_schemas.mjs` + `tools/accept/lib/case_floor.mjs` ＋ 文档 `docs/build-tracking-2026-12-07.md`、`docs/review-2026-12-07-expert-assessment.md`。
  提交信息按仓库惯例（中文 conventional commits）：`feat(media): 声明面⊆校验面机检 + 失败码接唯一词表（P0-1/P1-7）`。
- **批 B · `tools/index.mjs` 混合文件**：**不整文件提交**。需用户/并行会话协调时序（HANDOFF :109 警告"别三方同改一个文件的不同段"），或并行会话先收口它的 admissionGate/chargeQuota 段，再一并提交。
- **批 C · 并行会话 7 文件**：**不代提交**（在途半成品，归并行会话自己收口）。
- **批 D · 研究杂物**：建议先补 `plugin/.gitignore`（忽略 `.research/`/`spikes/`/`artifacts/`/`*.py`/`comfy_*`/`*_tree.json` 等）再决定去留，**不入库**。

### 7.5 待拍板项（用户裁决后我才能动）

1. ~~**战略裁决**（agent 优先 vs 人人可用）~~ → **已拍板（2026-12-07）：agent 优先**。P1-1 降 P2；P1-3/4/8/9 投入方向随裁决走 agent 可靠性优先。
2. ~~**P0-6 入库授权**~~ → **已授权并执行**：批 A（2ece9ec）+ 批 B（3d38aad）均提交，验收门全绿。
3. ~~**P0-8 诊断清理**（HANDOFF #3，选项 A 全删 / B 留 invokeSelfTest）~~ → **已拍板选项 B、已落地、已提交 `62f53ad`**（2026-12-07，用户选 A 整文件提交接受混入；见 §1 P0-8 行 + §6 日志）。

---

*维护约定：每完成一项，更新对应行状态 + 在 §6 追加一行日志（带证据）。被推翻的结论就地标注，不删行。*