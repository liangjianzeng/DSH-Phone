# 专家评估报告 · dsh-media-core 多模态生成插件

> 日期：2026-12-07（评估执行日；仓库快照含当日全部未提交工作树改动）
> 被评审物：`plugin/dsh-media-core`（@local/dsh-media-core v0.0.0，约 30,514 行 JS/MJS）及其配套 `plugin/tools/accept/*`、`plugin/test-fixtures/*`、`plugin/dsh-skill-media-studio`
> 方法：四路独立逐行审计（核心运行时 / provider+fleet+ledgers / UI+数据缝 / 工具面+验收体系）+ 仓库级核查（git 历史、CI、文档、活体诊断文件）。全程只读，未修改任何文件、未做 git 操作。
> 立场：第三方产品/平台工程专家视角，非开发会话自身立场。每条发现标注【事实】（代码/配置/实测直接证据）与【推断】（基于证据的判断）。
> 关联文档：`docs/dsh-multimodal-studio-plan.md`（规格）、`docs/design-implementation.md`（实现设计）、`docs/review-2026-12-03.md`（方案评审）、`HANDOFF-*.md`（过程交接）。

---

## 0. 执行摘要

**一句话结论：这是一个"规格书一流、验收装置一流、产品表面三流"的项目。** 它把 90% 的工程能量投入了"证明自己在模拟环境里正确"，而用户真正接触的产品面（UI、实时性、可靠性、可配置性）恰恰是最薄的。"玩具感"不是错觉，是结构性的——根源在于：**它建成了给 agent 用的能力面（较强），却没建成给人用的产品面（很弱），且两者之间的桥（UI 直接调用）被刻意绕开了。**

### 评分总览

| 维度 | 评分 (0–10) | 一句话 |
|---|---|---|
| 规格与架构设计 | 8.5 | 同类项目中少见的严谨 |
| Agent 工具面（harness 侧） | 6.5 | 契约架构 9 分水平，但声明面教 agent 用的东西有一部分会失败 |
| 核心运行时（队列/账本/出口/合规） | 6 | "纪律超建、骨干欠建"——闸门修得比执行器好 |
| Provider 层与引擎运维 | 7 | 四个真 provider 全链路真实，但零重试/零熔断/零调度 |
| UI / 产品面 | 5 | 错误上屏是专业水准，但四处"永远未知"摆设 + 单通道无兜底 |
| 验收体系（可信度） | 7.5 | 防假绿机制一流，但绿≠能力完整，M3 防假绿最弱 |
| 测试 / CI 工程 | 3 | 插件树零 CI、零单元测试，规格承诺落空 |
| 运维 / 可靠性 | 3 | 引擎静默死亡 6 次无守护，回收调度缺一半 |
| 仓库卫生 / 工程实践 | 3.5 | 67 处未提交、评审回环代码悬空、调研文件污染根目录 |
| 文档 / 流程 | 8 | 厚重优质，但存在文档-代码漂移 |
| **综合产品成熟度** | **≈4.5** | **一流的反造假纪律 + 半成的产品骨干 + 玩具级的用户表面** |

### 核心结论（三句话）

1. **这不是敷衍的玩具，是"被验收目标牵引"的半成品**：26 个提交集中在两天（2026-12-06 十七个 / 12-07 九个），30K 行代码为"门禁全绿"优化，产品深度没来得及长。用户 07:36 的批评"门全绿但产品是空的"精准命中。
2. **能量分配倒置**：反造假纪律（fail-closed、未观测报 null、负控、变异反证、占位扫描）是业界稀缺的 9 分水平；但失败落地、真队列、重试熔断、回收调度、多机分发、评审持久化这六块**生产骨干**恰好都缺。
3. **"玩具感"有三个具体来源**：① UI 创作路径绕开产品 API（拼自然语言喂 agent）；② 四处注册了但永远显示"未知/摘要未取回"的摆设面；③ 任务失败了面板/工具面看起来还在跑（失败态不落地）。

---

## 1. 定位回顾：承诺了什么，建成了什么

原始规格（`dsh-multimodal-studio-plan.md` §0/§18）的愿景：**多模态生成成为 DSH Harness 的一等能力面**，上下限能力通过"agent 工具 + 插件 UI"双模式达成，含 M0–M5 六个里程碑。对照交付实况：

| 里程碑 | 规格承诺 | 实况 | 证据 |
|---|---|---|---|
| M0 | 三 spike + 两本账 + 自举验收 + CI | 验收基座落地，**但 CI 未落地** | M0 pass=36；`.github/workflows/ci.yml` 只有 Flutter 门禁 |
| M1 | ComfyUI fleet + 显存准入 | 验收落地；准入因 GB10 统一内存**实际不可观测**，降级串行 | M1 pass=43；admission 四级降级 |
| M2 | 音乐 provider + 音频卡 + skill | 部分落地（ACE-Step provider 在） | `providers/music/` |
| M3 | 视频 provider + 分镜 + compose | 验收全绿 + 1 次活体出片 | M3 strict pass=17；live-shot 仅 1.625s 一条 |
| **M4** | 训练侧 + 端侧感知 | **未开工**——`train` kind 已注册进工具枚举但**无任何 provider 实现** | `src/tools/schema.mjs:17` vs `ls src/providers/`（无 train） |
| **M5** | 场景 bundle | **未开工** | 无 `dsh-scene-*` |
| P0 面板数据缝 | 活体可用 | Host 侧实证通过，**浏览器侧实证至今未做** | diag `invokeSelfTest ok jobs:2`；HANDOFF #2 仍挂起 |
| P1 评审回环 | 规格在 plan | **代码已在工作树但从未提交、从未活体验证**，最新交接文档仍记"未开工"（文档已落后于代码） | `cards.mjs`/`core/review.mjs` 为未跟踪文件；diag `reviewSelfTest.ok=true` |
| P2 编排/fleet/注册表 | 规格在 plan | 未开工（`submission-gate.mjs`/`fleet-prod.mjs` 仅未跟踪占位） | git status |

**关键事实**：整个插件的 26 个提交全部集中在 **2026-12-06（17 个）与 12-07（9 个）两天**（首提交 `fff58b5` 2026-12-06 10:11）。30K 行代码在约 48 小时内由多路 agent 会话生成。这解释了后面几乎所有问题——它不是"做坏了"，而是"在极短时间内为'门禁全绿'这一目标优化，产品深度根本没来得及长"。

---

## 2. 最严重的发现（按危害排序）

### A. 三个实测证实的工具面 bug（agent 直接受害）

1. **错误码塌缩**（`src/tools/schema.mjs:34-39`）：`fail()` 的 `e.code = FAILURE_CODES.includes(code) ? code : 'BAD_SPEC'`，而 FAILURE_CODES（`schema.mjs:26-32`）只有 20 码，缺 PEER_CONTRACT/PEER_FAULT/WORKER_LOST → **agent 看到的失败码全是 BAD_SPEC，无法区分"参数错"与"对端坏"**。这恰是 vocab.mjs 明令禁止的"塌格"。影响 `src/tools/index.mjs:248/253` 的归因。实测 `fail('PEER_CONTRACT').code === 'BAD_SPEC'`。
2. **idemKey 运算符优先级 bug**（`src/tools/index.mjs:92`）：`args.idemKey || spec.clientRequestId ? \`idem-${spec.clientRequestId}\` : idemKeyOf(...)` 中 `||` 先于三元 → 显式传的 idemKey 被吞，**所有无 clientRequestId 的调用共享同一个 `idem-undefined` 幂等键**——防重复扣配额的机制被破坏。实测证实。
3. **duplicate cancel 的 applied 恒 true**（`src/tools/index.mjs:386` 存 `result: action` 字符串、:372 读 `seen.result?.applied`）——字符串无 `.applied` 属性 → undefined → 判定路径错，"重复调用 no-op"的观测面不可信。

### B. 声明面 / 校验面 / 词表三向漂移

- **`render.aspect` 声明可传、校验面不认**（`SPEC_SCHEMA` `definitions.mjs:197` 声明了 aspect，但执行侧 `normalizeSpec` `tools/schema.mjs:137` 附近 render 只收 quality/steps/seed/variants/upscale/format）→ **按声明面传 aspect 必吃 BAD_SPEC**。工具描述在教 agent 用一个必炸的参数。
- **词表三份不同步**：唯一之家 `ledgers/vocab.mjs:182-221` 23 码 / 工具面 `tools/schema.mjs:26-32` 20 码 / 验收参照 `tools/accept/lib/domains.mjs` 20 码 / 文档副本 19 码（`tools/accept/out/m0-schemas/report.json` 自证 `failureCodesDoc=19 / Impl=23`）——"唯一词表之家"的口号与实际执行脱节，**无机检比对三处集合**。
- media_asset 描述写"四动作 get|list|favorite|delete"（`definitions.mjs:120`）、PARAMETERS 枚举却是五值含 publish（`definitions.mjs:248`）；media_generate 的 input 声明与 PARAMETERS 错位（confirmTicket/sha256/approved 各在一处）。
- OUTPUT_CONTRACT 是弱 schema（`definitions.mjs:39-42` `{type:"object"}` 无 required），注释自认"M0 定稿后收紧"至今未收紧。

### C. 核心运行时的骨干缺口

- **失败不落 `failed` 态**（`src/tools/index.mjs:124-131` try/finally 只收 grant/quota，无 catch）→ submit/poll/persist 抛错后 run 行停在 `queued/running` 非终态，直到下次 boot reconcile 才标 `orphan_suspect`（`queue.mjs:199-230`）。同一进程生命周期内 `media_job list` 长期显示假"在跑"。**生命周期上最大的状态机漏洞。**
- **幂等提交是死代码**（`queue.mjs:170-193` `submitIdempotent` 生产零调用，唯一调用点是验收替身 `accept-impl/core.mjs:115`）→ 生产 generate 算了 idemKey 却不按它查已有 run，**同 spec 重放真的再烧一次 GPU**。
- **生产入口绕过自家"唯一入账口"**（`worker/host.mjs` 头注自认"仓里从来没有任何生产文件把 kernel 与通道接在一起"；生产入口 `src/index.mjs:151/236` 用裸 `createWorkerChannel`，无 `assembleWorkerChannel`/`wrapIpcChannel` 调用）→ `ipc_ingest` 宣称的"每个 err.code 必然过唯一入账口"在真实路径上不成立：**poll/artifacts/download 阶段的 IPC 错误绕过账本**。
- **没有真队列**（`dispatch:'queued'` 是工具调用内同步轮询最长 600s，`tools/index.mjs:239-254`；`createJobHost`/`attachProducer`/`watchWorker` 零生产调用）；**回收缺一半**（`sweepTrash` `gc.mjs:150-156` 与 `archiveTerminal` `queue.mjs:422-432` 无调度者 → 墓碑只增不减、runs 表无界增长、磁盘只进不出）。
- **约 1,890 行（21%）不在生产活路径上**（jobHost/watchWorker/attachProducer/lease/image-block 零调用 + selfcheck 三件套 1,519 行）。

### D. UI 的结构性风险

- **数据缝半通**：Host 侧活体全绿（diag `invokeSelfTest.ok=true, jobs:2`），但浏览器侧 `$mount→inject→fetchList→解包` 整段**从未在活体浏览器验证过**。`fetchList`（`client.js:1250-1275`）解包假设命名空间代理包一层 `{ok,value}`，而 diag 显示 gateway dispatch 返回**裸 payload**（自带 `ok:true`）——若代理直通，`out.value` undefined → **所有页签恒显"暂无数据"**。明确风险点，只有浏览器实证能拆。
- **单通道无兜底**：`client.js` 中 `fetch(` 0 命中、`setInterval` 0 命中（对照 device-manager：fetch 主通道 + typert remote 兜底双保险 + 服务端下发轮询节奏）。remote 缝浏览器侧若不通，面板全灭。HANDOFF 已把 device-manager 的 webServer+fetch 后备范式列为"现成可抄"，**但未抄**。
- **四处"注册了但永远未知"的摆设面**：composer dock（`client.js:1442` inject `data:null` 无 loader）、凭据卡（:1436）、fleet/quota Settings 页（:1428）、资产摘要行（`AssetPanel` 读 `props.summaries` :388/:407 但全文件无人提供，恒显"摘要未取回"）。**"注册了但永远未知"比不注册更伤信任。**
- **评审记录内存 Map**（`review.mjs:57`，上限 1000 FIFO）→ 重启即失忆，隔夜产物再评审全废；评审卡出现依赖**模型自觉输出围栏**（提示词约束非硬机制），模型不配合则 loop 断，无兜底。

### E. 能力覆盖的真实边界

agent 实际可交付的闭环**只有文生图/曲/配音**：img2img 未 attest（comfyui `maxRefs:0`，`comfyui/provider.mjs:166-169`）、i2v/ref2v 全 provider 未声明（video `modes:['t2v']`，`video-gen/provider.mjs:177`）、compose 无工具入口（`composeVideos`/`shotChainTasks` 无生产消费者）、**train kind 已注册进 M0_REGISTERED_KINDS 但零 provider**（声明超前于实现，与自家"未观测不冒充"纪律相悖）、服务管理 Lane C 缺席（supervisor 故意不注入，`index.mjs:249-257`，start/stop 响亮拒）。

### F. "绿里藏假"的残余

- **M3 无 case_floor**（`tools/accept/lib/case_floor.mjs` 的 ASSERTION_FLOOR 表漏了 m3_video.mjs）→ M3 防假绿强度显著弱于 M0/M1。
- **`run_all.mjs:192` 死闸**：`argv['require-free']`（argv 是数组，属性访问恒 undefined）→ `--require-free` 承诺失效，**用户以为开了个闸其实没开**。
- `contract.mjs:380-394` 粘贴残留（CONTRACT 片段混入 core.__composition，语法合法、语义错误，说明这段装配从未被执行路径覆盖）；`contract.mjs:322-324` checkContract 的 methods 循环体为空。
- 已知红案挂账：`run_all.mjs:90` M0-15 离线 T2I 两条实测红（同 idemKey 重复扣配额 / WORKER_LOST 标成 orphan_suspect）"归 core 线，判据未降级"。

---

## 3. 分域评估摘要

### 3.1 架构与核心运行时（6/10）

**做对的**：queue 有幂等提交设计、boot reconcile、硬超时兜底、幂等 cancel（`queue.mjs:1-39`）；两本账（runs/stats）分离且 stats 有"只 put 永不 update"+ 单写者串行化 + heal/gaps（`stats_ledger.mjs`）；egress 唯一出口 + 破坏性调用永久拒绝；worker 子进程边界（NDJSON 协议、鉴权 ticket、双 hash、判死、脱敏）是完成度最高的子系统；依赖方向单向。

**问题**：见 §2-C。另：`index.mjs` 1084 行、`client.js` 1500 行两个单文件巨石；QuotaGuard 读改写无锁（并发提交互相覆盖）；显存 grant 按 context 各建一份（跨会话可双重预订）；persist 先写字节后写索引非原子（孤儿字节无回收）；测试缝（faults/mutate/canary）woven 进生产签名；生产模块内嵌 import 期自检；errors.mjs 死映射表是"撞表事故"后仍留在库里的违禁复活（`errors.mjs:71-92`，正是 protocol.mjs:36-51 明令废除的撞表映射）。

### 3.2 Agent 工具面（6.5/10）

**做对的**：四工具双射 + `assertBijection` 机检（`definitions.mjs:281-306`：工具名/Host 方法一对一、isConcurrencySafe 显式布尔、审批动作描述带【动作】标记）；guard.mjs（235 行）确认票账本 TTL/一次性 consume/对账、requestApproval fail-closed、selectProvider 无后端偷换、boundReturn 2KB 超限落 tempDir——**这套体系单拿出来是 9 分水平**。

**问题**：见 §2-A/B。能力矩阵：t2i/tts/music 真，img2img 未 attest、i2v 无、compose 无入口、train 空注册。

### 3.3 Provider 层与引擎运维（7/10）

**做对的**：comfyui（1084 行）/video-gen（1115 行）/music（498 行）/voice（163 行）四个 provider **真实现、真出网、全链路接线**（compile→submit→poll→artifacts→persist），产物本地复算 sha256、ffmpeg 真探测真机检（composeProbe 真 spawn testsrc、concat 后 ffprobe 实测片长 ±5%）、反作弊门在 provider 内生效（`REJECT_FAKE_COMFYUI`）、全 src TODO/FIXME 0 命中。cloud provider 是**验收夹具**（自称"本地假云"，estimate/usage/seed 硬编码 `cloud-provider.mjs:230/242/315`），不是产品云集成。

**问题**：零重试零熔断（`retryAfterMs` 无消费方）、fleet 起停未装配（supervisor 故意不注入）、多机调度不存在（provider 绑固定 baseUrl，无 run 路由逻辑；`admission.reserve()` 事实上单设备只取 `snapshot()[0]`）、默认白名单只接 music+video-gen（comfyui 图像链与 voice 链默认未启用）、watch() 三个 provider 参数序不一致（契约漂移）。

### 3.4 UI / 产品面（5/10）

**做对的**：槽位占用完整（8 类：工具行内联×4/评审卡/右栏五页签/Settings×3/凭据卡/composer dock/左侧栏/主区域媒体页）、注册/卸载干净、错误上屏（取数失败原因直接渲染进面板）、空态纪律严格（"暂无数据（数据源未接入）"vs"空列表"区分、未知≠0 贯穿）、主题 token 纪律、无障碍中等偏上。

**问题**：见 §2-D。另：生产代码背着验收驱动的降级垫片（`React.useState || (init)=>[init,()=>{}]` `client.js:52-55`）；`createRequire` 硬编码用户机器绝对路径（`index.mjs:585`）；9 处硬编码 fallback 色 `#e55` + 可能不存在的 token 名；错误文案多处硬编码中文绕过 DICT；`TERMINAL_STATES`/面板字段数组手抄第四份无对账机制；apply() 约 310 行；i18n 泄漏；主区域页级刷新靠换 key 强制重挂载。

### 3.5 测试 / CI / 工程实践（3/10）

- 插件树零 CI（规格 §0 承诺"三个旧仓都没 CI，我们这次带上"落空）；`.github/workflows/ci.yml` 只跑 Flutter。
- 无单元测试；唯一自动化是模拟验收 + selfcheck 自证。
- 已有的 headless Chrome + CDP 验证通道（3083 实例、`/tmp/cdp-eval.js`）**是现成的 e2e 测试雏形**，但没被产品化成回归测试。
- 67 处未提交、51 个未跟踪文件——包括最核心的评审回环代码；历史上已有两次"重建 dist 匹配源码"的 chore 提交（源码与分发包曾漂移）。
- plugin 根目录散落约 25 个调研文件（ComfyUI 上游源码副本、404 拓片、供应商 API 文档），与 `.research/` 重复；`plugin/README.md` 插件清单表**没有 dsh-media-core**。

### 3.6 文档与流程（8/10，但有毒性）

文档质量高（plan 八条工程诊断一针见血、attest 文化 measured/inferred 严格区分、负控设计专业），**但文档正在反噬**：build-plan-m3 的 Day 行膨胀成带内联 ✅ 记录的文章；三份 HANDOFF + MEMORY 纪律本质是**用文档流程弥补自动化验证的缺失**；最新 HANDOFF 记 P1"未开工"而代码已落——交接文档成了唯一状态源，但它已落后于代码。

---

## 4. 根因分析：为什么做成这样

不是能力问题，是**目标函数错位**：

1. **验收目标吞掉了产品目标**——整套流程（HANDOFF、门禁、attest、负控）都在优化"证明正确"，而"证明正确"的 cheapest path 是把能量喂给闸门与账本（容易被判据机检），不是失败落地、重试、回收这些"没人判据盯但用户天天碰"的骨干。
2. **AI 多会话并行 + 48 小时冲刺**——30K 行两天落成，单文件巨石且无锁并行编辑（审计期间 client.js 正被并行会话实时编辑 1436→1500 行），过程文档吞掉项目本身。
3. **治理复杂度前置**——六域两本账、egress 唯一出口、合规闸门对"一人一机一卡"的部署是过度工程；用户可感知的产品面（进度/取消/守护/持久化）反而最薄。
4. **文档流程替测试干活**——每次验收要人肉开浏览器实证（"zcode 代不了"），说明自动化验证根本触不到产品面。

---

## 5. 修复优先级路线图

### P0（止血，本周）

1. **修三个工具面 bug**：fail() 码表改从 vocab.mjs 唯一之家 import + 三处词表一致性机检（修 `index.mjs:248/253` 归因）；`index.mjs:92` idemKey 加括号修优先级；duplicate-cancel applied 判定。
2. **失败落 `failed` 态**：generate 加 catch，run 终态落地。
3. **接上幂等提交**：生产路径改调 `submitIdempotent`（或删死代码）。
4. **提交工作树**：67 处未提交 + 评审回环代码入库——当前最大单点风险。
5. **引擎守护**：ComfyUI systemd 单元或补 Lane C supervisor，崩溃自愈 + 死亡告警进面板。
6. **摘除/收编诊断代码**：reviewSelfTest/p2SelfTest/3×/tmp 写入收进可开关自检设施；`createRequire` 硬编码路径改解析式。

### P1（把 UI 变成真产品，2-4 周）

7. **UI 直连生成**：CreatePanel 改走 `callHost`/`remote.media` 直接提交（复用确认票），不再经 agent 转译——落实规格自己的"一操作两调用者"。
8. **数据缝浏览器实证 + fetch 后备通道**：先拆 `{ok,value}` 解包雷，再抄 device-manager 的 webServer+fetch 双保险。
9. **近实时更新**：队列/服务接事件流或轮询（抄 device-manager 服务端下发节奏），加取消按钮。
10. **评审记录持久化**：落 storageDomain，重启不丢；补 retry-with-model 客户端 payload。
11. **插件 CI**：run_all + node --check + deps_guard 进 GitHub Actions，兑现承诺。
12. **声明面⊆校验面机检**：render 键集、asset 枚举 vs 描述、input vs PARAMETERS；case_floor 补 m3_video；清 run_all:192 死闸与 contract.mjs 残留。
13. **补齐或砍掉摆设面**：dock 计数/凭据卡/fleet/quota 页要么接 loader 要么删；credentialCell/summaries 死路径清理。

### P2（补能力面，1-2 月）

14. 重试/熔断层（消费 retryAfterMs、fleet.status 失败统计）；多机分发（run 路由到 fleet endpoint）。
15. 回收调度（sweepTrash/archiveTerminal 上定时器）+ 落盘原子化。
16. train kind 摘出注册枚举或落 provider；compose 入口立项；i2v/ref2v attest。
17. 按风险分档授权（本地零费用后端批量放行，云/付费逐次出票）。
18. 资产库网格/筛选/分页/真缩略图；配额视图；错误文案进 DICT；apply() 拆分。

### 战略性裁决（最重要的一条）

**先定产品主矛盾，再谈实现**：这是"agent 优先的能力面"（UI 只做观测+审批，接受 agent 在场是特性），还是"人人可用的创作产品"（UI 必须脱离 agent 独立可用）？现在的痛苦来自两者都想要、结果两边都不彻底。建议用户拍板这个定位——它决定 P1 第 7 条怎么做。

---

## 6. 必须公允肯定的

1. **反造假文化是真金**：未观测报 null 不报 0、占位值扫描机检（`validate.mjs:36-52`）、负控常驻（weak-publish-impl/weak-admission/fabricating-comfyui 等 expectRed）、变异反证、anti-vacuity——多数商业代码库没有"证明测试有效"的机制。
2. **accept-impl 是真实现的薄适配**，不是替身造假——主链跑的是真 core/provider 代码；防假绿指纹/case_floor/gate 自检是 9 分水平。
3. **四个本地 provider 真跑过真机**（attest 逐条 measured/inferred、live-shot、ffmpeg 真探测），不是模拟。
4. **诚实契约与合规闸门**（aiLabel/license/consent fail-closed、CACHE_REPLAY 不计生成、GHOST_ASSET 墓碑）对"要能发+合规留痕"的目标用户是正确设计。
5. **plan §2 对旧三仓的八条工程诊断**一针见血——问题从来不在看不清。

---
---

# 附录：四路逐行审计全文

## 附录 A · 核心运行时审计（src/core + src/worker + src/admission，9,037 行，评分 6/10）

### A.1 Job 生命周期端到端完成度

六环节中「提交」「准入」「worker 执行（出网）」「产物落盘」「发布」真实接线；「排队」名存实亡；「回收」只接一半。

- **提交**【事实】：确认票→提交闸→账本落 queued 行→带硬超时 submit（`tools/index.mjs:96-131,155-190,211-215`；预算收口 `queue.mjs:51-63`）。**但幂等提交是死代码**【事实】：`queue.mjs:170-193` `submitIdempotent` 生产零调用，唯一调用点 `accept-impl/core.mjs:115`；生产 generate 只算 idemKey（`tools/index.mjs:92`）不按它查已有 run，同 spec 重放再提交一次后端（配额扣费被 `quota.mjs:200-218` 去重，但 GPU 作业本身重复跑）。
- **排队**【事实】：`dispatch:'queued'` 不是进队列，而是工具调用内同步轮询最长 600s（`tools/index.mjs:239-254`）；`createJobHost`（`queue.mjs:459-499`）实现完整但全仓无调用点；`attachProducer`（`queue.mjs:292-296`）零调用者 ⇒ `cancelRun` 里 `inFlight.get(runId)`（:257-258）生产永远取不到东西；`watchWorker`（`queue.mjs:361-419`）零生产调用（仅 accept-impl），生产判死在通道层另有一套（`worker/channel.mjs:253-281`），两套口径只有通道那套活着。
- **准入**【事实】：装配 `kernel.mjs:127-132`→`submission-gate.mjs:50-108`（配额 admit + 显存 decide 两道闸，ask 走确认票）；观测源 `fleet-prod.mjs:134-142` 只注入 nvidia-smi CLI 探针（NVML 真机掉线不注入、:8188 fake 不注入）；admission 缺席明说跳过（`submission-gate.mjs:99-105`）、未观测退化串行 cap=1（`admission.mjs:196-207`）。
- **worker 执行**【事实】：子进程本体真实现（NDJSON `worker/protocol.mjs`、http/download/multipart/sse 四 op `media-worker.mjs:511-522`、鉴权 ticket/fileRef 闭环 :122-162、下载双 hash :317-326、stdin-EOF 看门狗 :595-597、env 白名单 `spawn.mjs:24,88-93`）。**但生产入口 `src/index.mjs:151` 用裸 `createWorkerChannel`、:236 直接 `kernel.egress = workerChannel`，无 assembleWorkerChannel/wrapIpcChannel/recordIpcError 调用**（grep 证实）⇒ `ipc_ingest.mjs:1-17` 宣称的"唯一入账口"在真实插件路径不成立：只有 `queue.withTimeout` 包住的 submit 一段入账（`queue.mjs:317-345`），**poll/artifacts/download 阶段的 IPC 错绕过账本**。`worker/host.mjs` 是"为修真问题而写、但没被真入口采用"的典型（其头注 :4-7 自认）。
- **产物落盘**【事实】：`persist.mjs:44-142` core 复算 sha256（:51-57）、字段矩阵+consent fail-closed（:77-83）、media_models 对账（:86-92）、墓碑 GHOST_ASSET（:95-98）、CACHE_REPLAY 不计生成（:100-114）、自报 vs 实测 mismatch（:116-119）、内容寻址落盘 wx+0600（:125-130）；生产接线 `tools/index.mjs:260-267`。
- **发布/回收**【事实】：发布闸 `publish.mjs:30-66` + GC 四步 `gc.mjs:47-109` 真实接线（`tools/index.mjs:295,493,503-505`）。**缺口**：`sweepTrash`（`gc.mjs:150-156`）零生产调用者 ⇒ 回收站 purge 永不发生、磁盘只进不出；`archiveTerminal`（`queue.mjs:422-432`）零调用 ⇒ runs 表无界增长。refPaths TTL 清扫是唯一有调度的回收（boot 一轮 + 可选 interval，`index.mjs:987-1005`）。

### A.2 stub/占位/死代码清单（事实）

| 位置 | 性质 |
|---|---|
| `media-worker.mjs:16,520-522` | ws_open 未实现，明确回 BAD_RESPONSE（诚实 stub） |
| `lease.mjs:3,42-46` | train 档 v1 裁剪，取到即拒 |
| `lease.mjs:64-68` | renewLease 零调用；`queue.grantLease`（:435-441）零生产调用 ⇒ 租约机制整体死代码，只有 boot reclaimExpired（:220-226）活着 |
| `core/image-block.mjs`（108 行） | saveImages/detectImageMediaType 零 import 者 ⇒ 死代码 |
| `core/errors.mjs:71-92` | fromWorkerErrCode 零调用，且内容正是 protocol.mjs:36-51 明令废除的撞表映射 ⇒ 死代码+违禁映射复活 |
| `queue.mjs:459-499/292-296/361-419` | createJobHost/attachProducer/watchWorker 生产零调用 |
| `core/review.mjs:148-152` | chargeReroll 自注准死代码 |
| `kernel.mjs:438-457` | fleet 未注入时 media_service 写操作显式拒（诚实 deferred） |

### A.3 错误处理与失败路径

**做得好**【事实】：worker 崩溃两条判死口径（进程退出即时 WORKER_LOST+failPending `channel.mjs:234-252`；心跳停滞翻 alive+terminate :253-281）；hello 闸门拒版本/能力不符（:285-311）；safeBudget 对 NaN/负数/Infinity 全收口且 import 期机判（`queue.mjs:48-71`）；超时落 TIMEOUT+补发 hard cancel（:302-355）；cancel 硬超时+幂等（:236-289）；download 三重 hash 校验残档必删；反假成功纪律成体系（未观测写 null `manifest.mjs:117-121`、IPC 码"null 不是垃圾桶" `ipc_failure_map.mjs:106-131`）。

**问题**【事实】：① 失败 run 不落 failed 态（见 §2-C）；② 入账失败降级为 note 但无人读取（`ipc_ingest.mjs:109-115`，note 只能经 `kernel.ipcIngestNotes()` 取、生产无人消费 ⇒ 等同静默吞账）；③ 扣费失败只 log 不阻断（`submission-gate.mjs:119-123`，无对外可见坏账标记）；④ 多处 catch 吞掉（egress 审计 `index.mjs:117`、EgressGate audit `worker/egress.mjs:120`、worker tap `media-worker.mjs:84,96`、onWorkerLost `channel.mjs:251,274`）；⑤ `fromProviderErrorCode` 靠正则猜码（`errors.mjs:95-106`，与"不猜码"house rule 相悖，用在握手被拒路径 `state.mjs:172`）。【推断】假成功风险总体低，风险集中在失败态滞留与重放重复提交。

### A.4 并发与一致性

- QuotaGuard 读改写无锁（`quota.mjs:54-66,178-194`；charge 有在途串行化 :205-217，但 markActive/markIdle/pause 没有）⇒ 并发提交互相覆盖【推断】。
- submitIdempotent check-then-act 无锁（`queue.mjs:172-179`）——但生产不用它，风险转移为重放重复提交。
- compute.grants 纯内存 per-kernel（`admission.mjs:140-142`），kernel 按 ctx 各建一份（`index.mjs:233`）⇒ 多会话间显存预留互不可见，可双重预订【推断】；租约本应为此设计但是死代码。
- 慢性泄漏：consumedTickets Set 只增不减（`channel.mjs:151,407-408`）、worker cancelled Set 只增（`media-worker.mjs:74,527`）；journal 环/egress 审计环有界（做对了）；grant TTL sweep 兜底（做对了）。
- 持久化非事务：persist 先写字节（`persist.mjs:129`）再写索引（:134）⇒ 孤儿字节无回收；gc 先删索引再删字节（`gc.mjs:77-78`）中途崩溃=孤儿；对比 ref_ttl 有补偿（`ref_ttl.mjs:190-198`）——同仓两种一致性水准。boot reconcile 只处理 runs，不扫孤儿对象。
- storage-adapter sanitizeKey 把 `:`/`/` 映射为 `-`（`storage-adapter.mjs:73`），`a/b` 与 `a-b` 碰撞（注释承认的已知局限）。

### A.5 架构评价

**过度设计**【事实】：selfcheck 三件套 1,519 行占范围 16.8%；生产模块内嵌 import 期自检（`queue.mjs:64-71`、`state.mjs:82`、`ipc_failure_map.mjs:104`、`vocabcheck.mjs:63` 被 6+ 模块 import、`manifest.mjs:81`、`kernel.mjs:21-23`）；测试缝 woven 进生产签名（faults `persist.mjs:24,131-133`/`gc.mjs:26,83`/`ref_ttl.mjs:66,181`、opts.mutate `ipc_ingest.mjs:30-31`、leakCanary `channel.mjs:64-65`）；判据辅助方法常驻 kernel（`kernel.mjs:304-314`）；注释体量失衡（防御性叙事驱动开发）。

**欠设计**【事实】：无真异步队列、失败态不落地、回收调度缺一半、租约/jobHost/watchWorker/attachProducer/image-block 约 700+ 行死代码、唯一入账口没接到真入口——五项都是核心运行时应有的骨干。

**自证循环**【事实+推断】：anti-vacuity 纪律本身罕见优点，但与生产代码互相喂养——host.mjs（生产装配）写了没被用，而 selfcheck 61 例全绿；整体呈"以通过判据为先、以生产骨干为后"的倒置。

**模块边界**：做对的——词表唯一之家 `ledgers/vocab.mjs` + 加载期体检、IPC→run 映射唯一表 + 机判全覆盖、core→tools 单向依赖经 deps 注入；破坏的——errors.mjs 死映射表、index.mjs 绕过自家 host.mjs。

### A.6 统计

范围总行数 9,037（core 27 文件 5,370；worker 8 文件 2,839；admission 4 文件 828）。最大文件：channel.mjs 765 / worker-selfcheck.mjs 671 / media-worker.mjs 670 / kernel.mjs 564 / queue.mjs 499。selfcheck 三件套 + queue 死代码约 240 行 + image-block 108 + errors 死映射 22 ≈ **1,890 行（21%）不在生产活路径**。

### A.7 评分 6/10 理由

加分：失败路径诚实纪律真实罕见（fail-closed 默认、未观测不猜数、残档必删、幂等 cancel/扣费）；worker 子进程边界完成度最高；单一事实源纪律有 import 期机判。扣分（-3.5）：生产入口绕过唯一入账口；生命周期骨干缺位；并发一致性薄弱；测试缝侵入生产。

**一句话**：这是一套**纪律超建、骨干欠建**的运行时——闸门和账本修得比执行器还好；把"失败态落地、真队列、入账口接线、回收调度"四件事补齐前，它更接近"高标准的骨架"而非"可信赖的运行时"。

---

## 附录 B · Provider + fleet + ledgers 审计（评分 7/10）

### B.1 各 provider 完成度

- **comfyui**（图像，GGUF+QwenImage21，1084 行）：全链路真实。compile 纯翻译 + argBindings + 结构锁 + pyfloat 保 Python 浮点字面量（:326-335）；submit 三重锁 POST 前跑完 + 幂等 Map + bodyJson 字符串保字节（:414-423 警告不许改对象）；poll /api/jobs 分页 + 游标分离；artifacts /history 判 cacheReplay + /view 下载本地复算 sha256 + PNG IHDR 读宽高；cancel 极尽详细（8 种结果形态 :737-948，hard 删队列项需审批三件套，/interrupt 引擎级必须过审批）；probe 反作弊门禁在 provider 内生效（:214-224）。配方图从 attest 文件逐字节摘录。**注意：不在默认白名单**（cordis.patch.yml providers 只有 music 与 video-gen）。
- **video-gen**（h3/ltx 双链，1115 行）：全链路真实 + ffmpeg 真探测。网格向下吸附只降不升；composeProbe 真 spawn ffmpeg 编 testsrc；extractFrames 真抽帧+ffprobe 实测+帧数等式机检；composeVideos concat 后 ffprobe 实测片长 ±5%；muxSubtitle 实测 mov_text 流存在才算成；vramProfile 恒 null 写明 GB10 NVML 掉线原因（诚实降级）。自述已修复的真 bug：模块级 _guardRef 漏注入致 poll/cancel 一调就炸，"离线案从没走过 poll，此 bug 潜到真机才炸"（:152-155）——说明经过真机活体验证，也说明离线自检覆盖不全。
- **voice**（llama-server TTS，163 行）：同步直取型，200 却 JSON ⇒ PEER_CONTRACT 不装成功；能力声明诚实（watch:'none'、cancelModes:[] 注明原因）；中文不代做音素化。实证强度弱于前两者（无机器可核对产物引用）。不在默认白名单。
- **music**（ACE-Step，498 行）：全链路真实。声纹 consent 门（无 evidenceRef ⇒ CONSENT_MISSING 零次请求）；429→RATE_LIMIT+retryAfterMs；poll 按 STATUS_MAP 映射未知码不猜；artifacts 二段式（当次 query_result 取引用→白名单通道下载→复算 sha256）；evaluate 自评面（时长/响度 ebur128/静音段/节拍，无库恒 null 不硬造）。在默认白名单。
- **cloud**：**验收夹具（test double），不是产品云集成**。自称"本地假云"；默认凭据 cred:fixture-cloud；硬编码 estimate/usage/seed（:230-231/:242/:315）；链路本身完整（SSE watch+断流续传、poll 退化、queue 型 cancel）。src 内不存在任何真实 fal.ai/Replicate/OpenAI 客户端。

### B.2 capabilities 注册表与 UI 下拉

`providers/capabilities.mjs` 不是中央注册表（只导出夹具形状模板 + 鉴权归一 + 危险头守卫）；真正注册表是 kernel registry（registerProvider 强制 compile/submit/artifacts 三件，`kernel.mjs:188-190`）。UI 下拉确实由注册表驱动（kernel.providerCapabilities → configApi.capabilities → client.js:583-584 派生）。**不一致点**：兜底清单 CREATE_KINDS_FALLBACK 含 'train' 但无 provider 声明；safeCaps 对 capabilities() 抛错静默返回 []（`kernel.mjs:548`）——与"响亮缺"纪律略相悖。**契约漂移**：watch 三个 provider 参数序不一致（comfyui `watch(externalId,state,ctx)` / video `watch(externalId,ctx,state)` / cloud 生成器）——产品路径只调 poll 所以没炸，但判据难机检。

### B.3 健康探活：有超时无重试无熔断

probe 只读 GET、写面/kill 面发字节前响亮拒、每请求 15s 超时、status=0 与 404 分开记；反作弊门四条致命特征 + 门自校验（FAKE_RULE_NOT_DETECTING fail-closed）+ 故意不提供 allowUnverified 开关。**重试：没有**——RATE_LIMIT 带 retryAfterMs 但 grep 全 src 无消费方据此等待重发；5xx 只标 retryable:true 上抛。**熔断：没有**——fleet.status 单次探测无连续失败计数。这是 provider 层最成体系的缺口。

### B.4 fleet/manager 调度与显存准入

fleet.mjs（526 行）= 服务台账+准入闸门+只读管理面，**不是调度器**；manager.mjs（500 行）= ComfyUI-Manager 只读客户端（族协商、mode=cache 硬要求、写面双闸、PowerShell 吞清单陷阱有机判）。**进程起停未装配**【事实】：lifecycle 只转交注入的 supervisor，没注入就 DEPENDENCY_MISSING 响亮拒（`fleet.mjs:357-377`）；生产装配注释明说 supervisor 故意不注入（Lane C 未落地）。**多机调度不存在**：provider 注册绑固定 baseUrl；pickProvider 只按能力打分在单 provider 里选；无"把 run 路由到 fleet 哪台 endpoint"的逻辑。准入：状态机真实（reserved→submitting→running→released、TTL sweep、exclusiveGroup 串行、unobserved 串行）；观测四级降级真实；但 **reserve() 只取 snapshot()[0] 事实上单设备**，且 GB10 当前运行在 unobserved 串行退化档。"治理齐全、调度缺席"。

### B.5 ledgers

runs_ledger（644 行）由运行路径真实写入（tools/index.mjs 的 attach/mark/usage/refs）；stats_ledger（266 行）append-only 三纪律真实（global 计数器发号、零填充 seq、只 put 永不 update+撞号拒绝、单写者 Promise 链、崩溃注入钩子、boot heal()+gaps()）；metrics 三指标只从 events 算、分母剔除五类。validate.mjs：scanPlaceholders（''与未实测 0 都是占位）、scanSettlement（计费词即红）、columnsOutOfWhitelist、validateForProducer 按 REQUIRED_MATRIX 生产者轴分面校验；REQUIRED_MATRIX 唯一之家 + core import 期对象同一性检查。**两本账是真实累积+真实校验，不是摆设。**

### B.6 错误处理与产物校验

错误分层真实且词表纪律严格（mapSubmitStatus；PEER_FAULT/PEER_CONTRACT/BAD_RESPONSE 三词分立有机检；词表缺词⇒响亮 DEPENDENCY_MISSING）。产物校验：四 provider 全部本地复算 sha256；width/height/durationMs/fps 是 core 实测 R 字段、provider 自报只进 reported 块、不一致写 truth.mismatch[] 且 publish fail-closed；视频 compose/extract/mux 全真跑+ffprobe 实测+等式机检。**缺口**：单条 video 产物下载后只算 sha256，无逐条 ffprobe 时长/分辨率校验（那在 compose/extract 面做）；cloud 夹具 reported.dims 写死 {w:1024,h:576}。

### B.7 grep 与散落文件

TODO/FIXME/XXX/HACK **0 命中**（全 src）——代码不用传统标记，用中文叙事自认缺口。散落文件定位【事实】：plugin 根目录的 comfy_*.py 是 ComfyUI 上游源码副本、a1111_api.py/openai_images.py/unsloth_webui_readme.md 是**下载失败的 404 拓片**、manager_openapi*.yaml/ollama_api.md 等是供应商 API 文档——纯调研笔记/取证原料，src 无 import 引用，建议归档 .research/。

### B.8 评分 7/10

链路真实性 9/10；诚实性/反造假 10/10；错误处理与产物校验 8/10；韧性（重试/退避/熔断）3/10；能力注册↔UI 一致性 8/10；生产就绪度（白名单/生命周期/多机）5/10。**一句话**：纪律与诚实性罕见高分（像被真机事故反复教育过的代码库），但"能跑通"与"能扛住生产波动"之间差着重试/熔断/多实例调度三块；cloud provider 必须始终被当作验收夹具看待。

---

## 附录 C · UI + 数据缝审计（评分 5/10）

> 注：审计期间 client.js 正被并行会话实时编辑（1436→1500 行，新增服务起停按钮）；行号以 1500 行版本为准。

### C.1 注册的 UI 面（8 类槽位）

工具行内联×4（MediaInline :192-239：图像=16px 灰块占位、音频=波形示意、视频=首帧占位+进度条、其余=pending）；评审卡（ReviewCardBody :244-262 五动词按钮行）；右栏页签×5（create/assets/queue/services/models）；Settings×3（provider CRUD/fleet/quota）；凭据卡；composer dock（MediaDockPill :1107-1119）；左侧栏入口（MediaNavIcon）；主区域媒体页（MediaPage :1139-1167 五分区网格复用右栏组件）。

### C.2 真接通 vs 摆设

**真接后端（经 remote.media 一条缝）**：四数据页签 load/refresh、services 探活/起停、create 的 send 与 capabilities、Settings provider CRUD。

**摆设/死路径（事实）**：① composer dock 永远"未知"（inject data:null :1442 无 loader）；② 凭据卡永远"未知"（:1436）；③ fleet/quota Settings 页永远空（:1428 纯占位）；④ 资产摘要行死代码（AssetPanel 读 props.summaries :388/:407 但无人提供，恒显"摘要未取回" :415，complianceCell :431-438 永不被调）；⑤ credentialCell（:1029-1034）定义后零调用；⑥ retry-with-model 按钮必然被拒（客户端 act 不带 payload :260，Host cards.mjs:97-101 明示无 payload ⇒ refused）；⑦ 工具行内联纯占位（无真缩略图、进度恒 0%、lang:'zh' 硬编码 :1187）。

### C.3 数据缝状态：半通

- Host 侧（index.mjs:577-676）：TypertRemoteService 子类 + mixin 拷 job/asset/service/config 上原型（:600-629）+ 手写 remote-methods 描述符（:648-657）；方法体走 kernel.callHost 与四工具同一条路——设计干净。但 createRequire 硬编码用户机器绝对路径（:585），换机器即降级。
- Client 侧（:1222-1243）：remote.$mount 挂 4 方法描述符 → $mount 完成后 ctx.inject(['remote.media'])。修复史注释记录了 reflect.get 拿不到未 inject 服务的根因——修对了。
- fetchList（:1250-1275）：忙等注入完成（for i<40 await sleep(50) 最多 2s 轮询 :1252，竞态创可贴非事件驱动）；RemoteResult 解包（:1264-1272）。
- **解包碰撞风险**【推断，需浏览器实证】：invokeSelfTest 活体证据显示 gateway dispatch 返回裸工具 payload（键 [tool,action,ok,jobs,truncated]，自带 ok:true）；fetchList 解包只在代理包一层 {ok,value} 时才正确；若直通，out.value undefined → 所有页签恒显"暂无数据"，兜底分支到不了。浏览器侧实证（HANDOFF 步骤 4）仍是"⏳ 未做"。
- **诊断代码残留**（index.mjs 约 :680-797，~118 行）：round4 timeline/scanAt **已删**（:741-743 历史注释）；仍在的：diag+selfTest 直调（:680-702）、round3 setTimeout(0) 全服务扫描（:704-736）、invokeSelfTest（:744-760，用户拍板选项 B 保留）、reviewSelfTest（:763-776）/p2SelfTest（:777-794）（未拍板保留）、**3 处 fs.writeFileSync('/tmp/media-core-diag.json')**（:703,734,796）。client.js 10 处 [media-panel] 诊断日志。

### C.4 cards.mjs 评审回环

host 半全的：accept（落 decision+reportCard）、publish（走 publishGate fail-closed，但依赖内存 Map 重启即失忆）、reroll/variation（参数保真推导+配额闸+预生成 runId+异步重发防框架共锁）、retry-with-model（实现存在但客户端不带 payload 永远走不到）。reflow 闭环：generate 成功→登记评审记录（spec 深快照）→reflowPlan（图像直取/视频抽帧 ≤3 帧）→attachments.saveImages→agent.inbox.send 带 image block 的 user 消息+自评指令（教模型输出 action-card 围栏）。装配活体可证（diag reviewSelfTest.ok=true）。**弱点**：评审卡出现依赖模型自觉输出围栏（提示词约束非硬机制）无兜底；记录不持久化跨重启全废；retry-with-model client 半没做。

### C.5 UI 工程化

无框架纯 useState/useEffect，且带验收驱动的降级垫片（React.useState || 降级 :52-55）；错误展示是亮点（取数失败原因直接渲染 :747-754）但 CredentialRow.set 静默吞错（:896 .catch(()=>setBusy(false))）；仅按钮级 busy，页签级无 loading 骨架；空态纪律严格；**轮询/推送完全没有**（对照 device-manager 服务端下发 poll.panelMs/badgeMs 双节奏+静默后台刷新）；主区域页级刷新靠换 key 强制重挂载（:1146-1147,1162）；**传输冗余**：device-manager fetch 主通道+remote 兜底双保险+localStorage baseUrl 覆盖+trace 自证，media-core 单通道无兜底（client.js 零 fetch）；样式全内联+9 处硬编码 #e55+token 名不一致；无障碍中等偏上；无虚拟化/分页（assets 一次最多 100 条各带预览元素）。

### C.6 client.js 代码质量

1500 行（审计期间 +64，并行编辑）；apply() 约 310 行、CreatePanel ~158 行、ProviderSettingsPage ~95 行均超健康线；重复代码（inputStyle/cfgInputStyle 几乎逐字、6+ 表单各写一遍 busy 模式、DICT en/zh 双字典 ~80 键内联且 selfcheck 又抄第三份）；魔法字符串（TERMINAL_STATES 手抄 vocab.mjs 无对账、面板字段数组手抄第四份）；i18n 泄漏（多处用户可见文案硬编码中文绕过 DICT，en 字典存在但错误路径永远中文）；10 处 console.warn/info 残留；assetPreview 块缩进顶格（并行编辑痕迹）；诚实纪律贯穿一致是这份代码最值得肯定的工程文化。

### C.7 对照 device-manager 已验证范式

| 维度 | device-manager | dsh-media-core |
|---|---|---|
| 数据通道 | fetch 主 + remote 兜底 + waitForService 冷启动保护 + POST 用 handler 避 405 | 单 typert remote，浏览器侧未证，无 fetch 后备 |
| 更新 | 服务端下发轮询节奏 + 静默刷新 | 纯手动刷新 |
| 错误可诊断性 | trace 逐跳 + 404 可操作提示 | 失败原因上屏（好），无逐跳 trace |

HANDOFF 明示后备范式现成可抄——未抄，是数据缝"半通"风险的最直接缓解措施。

### C.8 评分 5/10 + 差距清单

比"能看的 demo"（3 分）高，离"专业媒体生成面板"（8 分）尚远。差距按优先级：① 数据缝实证闭环（重点验证 {ok,value} 包装假设）；② 加 fetch 后备通道；③ 补齐/砍掉摆设面；④ 评审记录持久化 + retry-with-model payload；⑤ 近实时更新；⑥ 工程化收尾（诊断块收编、createRequire 解析式、#e55 换真实 token、错误文案进 DICT、apply() 拆分）；⑦ 媒体面板本体体验（真缩略图、资产分页/虚拟化、图片 onError 占位、生成进度推送）。

---

## 附录 D · 工具面 + 验收体系审计（评分 6.5/10）

### D.1 工具表面与入参 schema 质量

四工具 × 多 action（media_generate 单动作/media_job get|list|read|cancel/media_asset get|list|favorite|delete|publish/media_service list|status|start|stop|models|probe|logs）；注册与守卫装配 `index.mjs:439-457`；双射纪律有自检（definitions.mjs:281-306 assertBijection）。

**schema 骨架好但三向漂移**（见 §2-B）。**多模态能力覆盖矩阵**：t2i 真（cloud direct/fal + comfyui）；img2img provider 有（fal queue maxRefs:1）但 comfyui 声明 maxRefs:0 未 attest；t2v 真但 modes 仅 ['t2v']；i2v/ref2v 全 provider 未声明；TTS/音乐真；视频编辑/多镜头合成无 agent 工具入口（composeVideos/shotChainTasks 无生产消费者，accept-impl/video.mjs:86 自认占位归属 lead Day 5-6）；train kind 注册但零 provider；asr/vision-eval/dataset 明示 M4 未开。

**缺失的关键工具**：取消有（幂等，但有 applied 恒 true bug）；重试靠幂等键（无独立 retry 动作，可接受）；追问参数无专用通道（靠 BAD_SPEC fail-closed，够用但糙）；查进度返回面无 percent 契约；下载产物不走工具走 webServer 路由 /media/objects（合理设计，二进制不该过 agent 上下文）；批量仅 variants≤8 无批量作业工具；compose 无入口；train 空注册。

### D.2 guard/codes 错误码体系

词表三份不同步（见 §2-B）。codes.mjs（11 行）薄再导出 + APPROVAL_ACTIONS=['出网','第三方费用','删模型','起服务']，头注声称与 accept/lib/domains.mjs"同一批词"——已漂移。**guard.mjs（235 行）质量高**：确认票账本 TTL 5min/一次性 consume/spec digest 对账（:19-59）；requestApproval fail-closed 无审批通道→EGRESS_DENIED 绝不默认放行（:87-120）；selectProvider 无后端偷换（:128-157）；assertNoSubstitution（:173-186）；boundReturn 2KB 超限落 tempDir（:189-211）。问题全出在"码表作为数据源"没有单一来源机检。

### D.3 验收体系：pass 机制与"真 vs 模拟"

- **脚本级**：harness.mjs:302-321 finish() 按逐条 checks 三态汇总；:307-312 case_floor 下限检查（断言数少于最小值→TOO_FEW_ASSERTIONS→exit 2 防空跑绿）。EXIT 码 PASS=0/FAIL=1/USAGE=2/CRASH=3/USAGE_ERROR=4。
- **run_all 级**：80 条目逐条 spawn，六桶汇总（pass/expected-red/fail/usage-error/config-error/harness-red/skipped），四桶非空拦 verdict。条目数 M0=33/M1=34/M2=6/M3=7。
- **M3 弱点**【事实】：case_floor.mjs 的 ASSERTION_FLOOR 表覆盖 m0_cloud/m0_core/m0_ledgers/m1_*/m2_music——**没有 m3_video.mjs**（也没有 m0_egress/m0_schemas/m0_promptcaps）。M3 的 case floor 退为默认 1，防假绿强度显著弱于 M0/M1。
- **真调用还是模拟（分层）**：accept-impl 是真实现的薄适配（M0/M1/M3 主链跑 src/core/**、src/providers/** 真代码，CANDIDATES 自动发现 contract.mjs:130-171 + fail-closed --impl 三态 real/fake/ERROR）；**宿主面是替身**（m0_promptcaps.mjs:111-155 bootPlugin 起真 apply()+真 provider，但 ctx.tools.register/storageDomain/approval 是替身姿势——验收证明产品代码真，不证明 cordis 宿主集成真）；**client 侧全模拟**（m0_core.mjs:550 simulateClientModule）；fakes/ 是显式负对照（8 文件，strict 下计红，manifest 明说不提供放行开关）。
- **"门全绿但产品是空的"差距证据**：① fleet supervisor 故意不注入→media_service start/stop 响亮拒（index.mjs:249-257、kernel.mjs:438-457、accept-impl/fleet.mjs REAL=16/DELEGATED=6）——验收全绿≠服务管理可用；② compose 无工具入口、shotChainTasks 无消费者；③ train kind 已注册零 provider；④ ipc-ledger deferred note（run_all.mjs:71 README 称已翻真断言 note 未更新——文档债）；⑤ t2i-offline 2 条实测红归 core 线判据未降级（run_all.mjs:90）；⑥ run_all.mjs:192 死代码（--require-free 承诺失效）；⑦ contract.mjs:380-394 粘贴残留 + :322-324 methods 循环体空；⑧ run_all.mjs:207 可疑正则死分支。
- **防假绿机制盘点（值得肯定）**：harness 指纹 sha256、case_floor、gate 注册表自检（9 道 gate + strict 下 REAL_COVERAGE 表 run_all.mjs:297-324）、期望红常驻、变异反证 mutants/、反证孪生 backdoor-probe/、元审计器 M1-M4、selfcheck 骨架四层。selfcheck.mjs 实测 47 个 ok() 对照 expectedCases=52 吃真账本。

### D.4 accept-impl 定性：真实实现的薄装配适配层，不是替身

逻辑真身在 src/core/**、src/providers/**、src/admission/**、src/fleet/**，accept-impl 只做接线与验收契约贴合。逐文件：core.mjs（133 行，转调 createMediaKernel，FIXTURE_COMPLIANCE 是夹具代签头注明示"不代表产品可以自填"）；provider_cloud.mjs（20 行纯再导出）；worker.mjs（56 行再导出 channel+host）；comfyui.mjs（79 行再导出+createAttestReplayTransport+driftInjection）；video.mjs（88 行再导出，:86 诚实声明占位归属）；fleet.mjs（107 行 REAL=16/DELEGATED=6，Lane C 缺席调用即 DEPENDENCY_MISSING）；admission.mjs（149 行）/ledgers.mjs（265 行）真实现装配；tools.mjs（424 行，只服务 --case tools，guardCase 圈死，persist/publish/gc 自认"最小替身"其他 case 抛 DEPENDENCY_MISSING）。ACCEPT_IMPL_META kind:'real'。tools.mjs 的替身是"有围栏的替身"（负控 weak-publish-impl expectRed 常驻盯防），不构成造假面。

### D.5 test-fixtures 质量

真实数据为主、手造理想数据基本绝迹：media-fixtures/manifest.json（mp4 本机 ffmpeg 真生成，命令/sha256/验证全记录，x264 非确定⇒sha256 只留档不比对）；fake-comfyui/real.routes.json（真机 curl 实测路由状态码）；fake-cloud/server.mjs（427 行，127.0.0.1 only、确定性 blob、/__obs 观测面——受控夹具云非理想化 mock）；manifests/defects.json（反例表 mutate+expect）；weak-publish-impl/weak-admission/fabricating-comfyui 常驻 expectRed 负控；backdoor-probe/ 反证孪生；laydown.json（落盘豁免申报表）。**弱点**：无真实用户流量样本/真实 prompt 分布——对 schema 校验类验收足够，对生成质量类验收意味着"结构对≠观感对"（项目也未声称观感断言，算一致）。

### D.6 grep 结果

TODO/FIXME/XXX/HACK：目标文件 0 命中（run_all.mjs:789-790 的 TODO 命中是防假绿正则本身）。stub/placeholder 命中全部是语义相反语境（检测别人产物的真值字段 / 诚实声明占位归属）。**代码里几乎没有裸 TODO——不是没有债，而是债都写进了 deferred/skipped/expectRed 机制**（把"标记债"的惯用法从注释升级成了可机检的运行时结构）。

### D.7 评分 6.5/10

架构与纪律（+）：四工具双射+审批动作描述机检、guard 票账本 fail-closed、无静默降级、防假绿体系——单拿出来 9 分水平。能力覆盖（−）：agent 实际可交付闭环只有"文生图/曲/配音"。一致性（−−）：三个实测 bug + 声明面/校验面/词表三处漂移——**声明面教 Agent 用的东西有一部分会失败**，这是对"agent 工具面"最致命的维度。验收可信度（+，但 M3 弱）：绿可信但绿≠全。

---

## 附录 E · 仓库级事实

- **时间线**：git log 26 提交全在 2026-12-06（17）/12-07（9）；首提交 fff58b5 2026-12-06 10:11。
- **规模**：30,514 行（index.mjs 1084 / client.js 1500）。
- **CI**：`.github/workflows/ci.yml` 只有 Flutter（手机 App）门禁，plugin 树零 CI。
- **测试**：dsh-media-core 无单元测试文件（只有 selfcheck 自证脚本与 accept-impl）。
- **仓库状态**：67 处未提交、51 个未跟踪文件（含评审回环代码 cards.mjs/review.mjs/submission-gate.mjs/fleet-prod.mjs）。
- **散落文件**：plugin 根目录约 25 个调研文件（ComfyUI 上游源码副本、404 拓片、供应商 API 文档），与 .research/ 重复；README.md 插件清单表无 dsh-media-core。
- **活体诊断**：/tmp/media-core-diag.json（ts 2026-12-07，invokeSelfTest ok jobs:2、reviewSelfTest ok kindRegistered:true）。
- **版本**：0.0.0、无 CHANGELOG、无面向最终用户的安装/使用文档。

---

## 最终结论

这是一个**"每个闸门都修得比执行器好"的系统**——它拥有业界罕见的反造假纪律和一流规格设计，却把工程能量喂给了"证明正确"而非"做得可靠、用得顺手"。从"专业多模态生成插件"的标准看，它目前完成了约 45%：能力面的骨架真实且诚实，但产品面（UI 直连、实时性、可靠性、持久化、守护）和韧性面（重试/熔断/调度/回收）需要按 P0→P2 清单补齐，且**先裁决产品主矛盾**（agent 优先 vs 人人可用）。

*本报告由 ZCode 以第三方专家视角基于只读审计生成；四路审计全文见附录 A–D，仓库级事实见附录 E。*