# dsh-media-core · UI 直连生成实施方案

> 目标：把创作面板从「拼自然语言喂 agent 的提示词模板」升级为「用户通过 UI 选择/配置直接生成多模态产物」的真产品面。
> 状态：**设计方案**——以下为 2026-12-08 时点快照，保留作审计链，不再更新。
> ⚠ **体检标注（2026-12-09）**：方案已**部分落地、部分冻结**——§3.2 本地支已由 `exemptLocal`
> 免票直提实现（commit `ba7f62b`）；「通道2 无 agent 直连 generate」经宿主源码实证**判死**
> （approval 三重设计性 fail-closed，见 `build-tracking-2026-12-07.md` P1-1 行）；通道1（面板
> 一键提交→agent 回合内执行）已交付；云 API 分支维持冻结（下述裁决④）。
> 已拍板口径（2026-12-08 用户裁决）：
> ① 确认面 = **A 面板原生确认**（插件自有票账本 + 面板向 owner 展示票面 + owner 实证 + 全程留痕，认可为合规确认面）；
> ② 本地（loopback）后端生成 **免确认票，但面板展示预估**；
> ③ 本次先交付本实施方案文档，审完再动代码。
> ④ **范围裁决（2026-12-08 追加）：本轮只做本地生成**（ComfyUI/ACE-Step/vLLM 等本地后端，免票直提）；
>    **云 API 生成冻结**——D1 面板原生两步确认、P1 期一并冻结，云 API 后续单独再规划。
>    故本轮交付 = §3.1 的 `generate`/`estimate` remote 面 + 本地一步直提（§3.2 本地支）+ §3.4 表单扩展；
>    §3.2 云端两步协议、§3.3 的云端 actions 分支、confirm 端点均**不在本轮**。
> 关联：`design-media-config/DESIGN.md`（图形化配置+一键创作；其 §5 P0「表单→agent」路径被本方案直连路取代）、
> `docs/dsh-multimodal-studio-plan.md` §10/§11（主规格）、`docs/review-2026-12-07-expert-assessment.md`（demo 感根因）、
> 宿主参考 `dsh-agent-preset/skills/dsh-doc/references/user-actions.md`（「一操作两调用者」范式出处）。

---

## 0. 一句话结论

**UI 生成弱的根因不是表单字段不够，而是执行路径绕开了产品 API**——创作表单拼一句
`请调用 media_generate 工具，参数：{…}` 喂给会话 agent，由 agent 转译调工具。这违背宿主自己的
「一操作两调用者」范式，是专家评估点名的 demo 感三来源之首。要做好的核心：**让 UI 直接调 Host 方法
（`kernel.callHost('generate', …)`），确认环节走面板原生确认**；本地后端免票直连、云端后端两步确认。
骨架早已建好（`generate` 本就是 Host 方法、`callHost` 是两调用者共同唯一入口），本方案是**接通 + 给 GUI
一条合规确认路**，不是推倒重来。

---

## 1. 现状与根因（哪些真、哪些缺）

### 1.1 已经合格、不用动的

| 能力 | 现状 | 证据 |
|---|---|---|
| 配置层（功能 B） | `media_config` 域 + provider/模型/凭据 GUI CRUD，免重启即时生效，域优先/文件兜底 | `index.mjs:261-421, 935-976` |
| 创作表单去写死 | kind/provider 下拉由注册表能力实况驱动；providerParams 按 declaredParams 动态渲染 | `kernel.mjs:374 providerCapabilities`、`client.js:700-973` |
| 生成是 Host 方法 | `hostMethods() = {generate, job, asset, service}`；`callHost` 是两调用者**同一条代码路径** | `tools/index.mjs:661-665`（注释：「两调用者返回逐字节相等是结构保证」） |
| 资产预览/队列/评审 | 预览下载播放、队列轮询+取消、评审回环持久化（第 8 域） | 功能 A/C、P1-3/4、P1-5 已交付 |

### 1.2 真正的缺口（按危害排序）

| # | 缺口 | 证据 | 影响 |
|---|---|---|---|
| 1 | **执行路径绕开 Host 方法**：表单拼自然语言喂 agent | `client.js:844-849 buildInstruction` | UI 只是提示词模板，不是执行者；依赖 agent 解析/在场；demo 感根因 |
| 2 | **`generate` 未暴露给 UI**：remote.media 只有 `job/asset/service/config` | `ui-manifest.mjs:137-140 DATA_FACE.methods` | UI 没有 Client-callable 生成入口，只能绕 agent |
| 3 | **GUI 直连撞审批墙**：`agent=null ⇒ EGRESS_DENIED` | `index.mjs:211 !ticket.agent⇒return false`；2026-12-08 通道 2 判死 | 直连生成被误判为不可达，回落通道 1 |
| 4 | **表单缺关键 spec 字段**：`styleRefs`/`refAssets`（img2img/inpaint/voiceClone/control）、`delivery`、`quota` 未暴露 | `schema.mjs:53 SPEC_KEYS` 有，`client.js buildSpec:813-832` 没传 | 无法图生图/参考生成/交付配置，「灵活生成」名不副实 |
| 5 | **无费用/耗时预估前置**：`estimateOf` 在工具线但没上表单 | `tools/index.mjs:99,725` | 用户点之前心里没数 |
| 6 | **无配方/预设层**：UI 只给 raw providerParams 键 | plan §3.9 配方注册表未接 UI | 普通用户面对裸参数键，门槛高 |

### 1.3 根因深挖：通道 2「判死」判错了结论

2026-12-08 P1-1 重开调研判「无 agent 直连不可达」，**对了一半，结论下错**：

- **判死对的部分**：`ctx.approval.request` 三重设计性 fail-closed——缺 agent 即 TypeError、不在打开回合内即
  throw、按 agent scope 路由（`dsh-user-approval/src/index.ts:244/245/309`）。面板 remote 调用 `exec=null⇒agent=null`，
  **宿主审批卡**确实弹不出。
- **判错的部分**（漏了三件事）：
  1. **宿主文档明确支持 UI 直调，且确认动作本就归用户专属**。`user-actions.md` 原文：UI action 经
     「Client-callable Host entry point」调 Host 方法；「An action that grants or confirms authority, such as
     **approving a tool call** … **stays user-only**」。即宿主范式就是 UI 直调 Host 方法（不是喂 agent），
     而审批/确认这类授权动作**本就归用户、UI 是它的正主**。面板原生确认不是旁路，是宿主文档设想的那个 user-only 面。
  2. **确认票是插件自己的账本，不是宿主的**。`kernel.tickets`（`guard.mjs createTicketLedger`）+
     `complianceResolver.decide`（`index.mjs:206`）都插件自有。它 fail 只因 decide 里 `if (!ticket.agent) return false`
     把宿主审批卡当唯一通道。插件完全可以给 GUI 来源的票加一条原生确认路：出票 → 面板把票面展示给 owner →
     owner 点确认 → 消费票。这是**真人确认 + 票账本/media_runs 全程留痕**，跟被否掉的「`tickets.confirm` 旁路」
     （没人点确认就伪造确认）是两码事。
  3. **本地后端生成根本不沾「出网/第三方费用」**。当前 `tools/index.mjs:107` 无条件
     `actions = ['出网','第三方费用']`。但 ComfyUI/ACE-Step/vLLM 全 loopback，不出网、无第三方计费
     （plan §11 自认「本项目无结算主体」）。**按 provider 实际性质算 actions，本地生成可免票**（面板仍展示预估），
     GUI 直连本地后端就完全不需要任何审批机制改动。

---

## 2. 已拍板的架构决策

### 决策 D1：确认面 = 面板原生确认（口径 A）

插件自有票账本 + 面板向 owner 展示票面（预估/对端/动作/理由）+ owner 实证 + 全程留痕。
**认可它为合规确认面**，全 provider（本地+云端）都能 GUI 直连。依据：宿主 `user-actions.md`
「确认动作 stays user-only」+ 票账本/decide 本就插件自有。

> 合规边界（必须守住，否则会退化成被否掉的旁路）：
> - 确认是**独立、显式、owner 实证**的动作（面板「确认」按钮 → owner 认证调用），**不是**重新提交时附带一个标志位；
> - 确认端点**只有认证 owner 可达**（remote owner principal / webServer required 档），agent 结构上够不着；
> - 票账本 `confirmedAt/consumedAt/specDigest` 全留痕，`media_runs` 落行带 `approvedBy`，**可追溯**；
> - **绝不**出现「无人点确认就 `tickets.confirm`」的路径。

### 决策 D2：本地（loopback）生成免票，但面板展示预估（口径 B）

按 provider 实际性质算确认动作：loopback/私有 origin ⇒ `actions=[]`（免票，直接提交）；
外部 origin ⇒ `['出网','第三方费用']`（走 D1 两步确认）。**免票不等于免告知**：提交前面板仍展示
gpuMs/queueWaitMs 预估（诚实告知纪律不丢）。

> 「本地」判定口径（待实施时钉死，见 §7 开放问题 O2）：provider `opts.baseUrl` 的 origin 主机 ∈
> loopback（`127.0.0.1`/`localhost`/`::1`）或私有网段（RFC1918 + Tailscale `100.64/10`）⇒ 本地。
> 判定函数单一来源，工具线与面板共用，不许各判一份。

### 决策 D3：一操作两调用者，UI 与 agent 打同一 Host 方法

`generate` 经 remote 暴露为 Client-callable 入口（`remote.media.generate`），与 agent 的 `media_generate`
工具**同走 `kernel.callHost('generate', …)` 这一条代码路径**（结构保证返回一致）。唯一差异是**确认面**：

```
用户 ──▶ 创作面板 ──▶ remote.media.generate(args[, confirmTicket]) ──┐
            │                                    │                    ▼
            │                                    │              kernel.callHost('generate')  ← 同一条代码路径
            │                                    │                    │
            │   确认票（插件自有账本 kernel.tickets）                  ▼
            │     ├─ agent 路径：宿主审批卡（现状可用，agent≠null）   队列 ──▶ provider ──▶ 后端
            │     └─ GUI 路径：面板原生确认（owner 实证，D1）
            └─ 预估前置 / 队列跟踪 / 评审 verbs / 资产选择器
Agent ──▶ media_generate 工具 ───────────────────────────────────────┘
```

> 后备范式：若 remote 缝对 `generate` 不顺（gateway claims/描述符问题），退 **webServer prefix 路由 + 客户端
> fetch**（device-manager 同款，`panel-route.mjs` 已在用）。先走完 remote，再考虑换范式。

---

## 3. 详细设计

### 3.1 Remote 面：暴露 `generate` / `estimate` / `confirm`

沿用 `MediaRemoteMethods` mixin 模式（`index.mjs:697-732`，`Object.defineProperty` 拷到
`MediaRemoteHost.prototype`，gateway 沿原型链找方法）：

| 方法 | 语义 | 落点 | 出站? |
|---|---|---|---|
| `generate(args)` | 提交生成。`args = {spec, provider?, confirmTicket?, clientRequestId?}` | `kernel.callHost('generate', args, 'gui', null)` | 视确认态 |
| `estimate(args)` | **只读预估**：回 `{gpuMs, queueWaitMs, actions, provider, needsConfirm}`，**不出票、不出站** | 复用 `estimateOf(spec, capability)`（`tools/index.mjs:725`） | 否 |
| `confirm(args)` | owner 确认一张票：`{ticketId}` → 票账本记 `confirmedAt` | `kernel.tickets.confirm(ticketId)` + 留痕 | 否 |

- `DATA_FACE.methods` 扩为 `['job','asset','service','config','generate','estimate','confirm']`
  （`ui-manifest.mjs:137-140`，判据同源对账同步扩）。
- `caller` 传 `'gui'`（区别于工具线的 `'tool'`/`'command'`），`meta.agent = null`——这是 GUI 确认分支的判据。
- 返回有界纪律不变（≤2 KB 摘要 + id，`boundReturn`）。

### 3.2 GUI 确认两步协议（面板原生确认，D1 落地）

**云端 provider（actions 非空）走两步；本地（actions 空）一步直提。** 票账本 `specDigest` 已保证票面参数
被改就拒，两步天然防调包。

```
① 面板提交（无 confirmTicket）
   remote.media.generate({spec, provider, clientRequestId})
     → 工具线算 actions（D2）
     → actions 空（本地）：直接提交，回 {runId, state:'queued'}          …… 一步直提
     → actions 非空（云端）：出票（kernel.tickets.issue），**早退回**
        {needsConfirm:true, ticketId, estimate, actions, reason}          …… 不出站、不阻塞等审批卡
② 面板渲染确认面：票面（对端 provider / 预计 gpuMs·queueWaitMs / 动作「出网+第三方费用」/ 理由）
   owner 点「确认」→ remote.media.confirm({ticketId})   …… owner 实证，票账本记 confirmedAt
③ 面板带票重提
   remote.media.generate({spec, provider, confirmTicket: ticketId, clientRequestId})
     → 工具线校验票（confirmedAt≠null ∧ 未消费 ∧ specDigest 相符 ∧ provider 相符）→ consume → 提交
     → 回 {runId, state:'queued'}
```

**工具线改造点**（`tools/index.mjs generate`，现 :99-132）：

- 现路径：出票 → `requestApproval`（阻塞等审批卡）→ consume → 提交。`requestApproval` 在 `agent=null` 时
  抛 `EGRESS_DENIED`（`guard.mjs:87-118`）。
- 新增 **GUI 分支**（判据 `detail.caller === 'gui'` 或 `meta.agent == null && meta.caller === 'gui'`）：
  - 无 `confirmTicket` 且 actions 非空 ⇒ **出票 + 早退** `{needsConfirm, ticketId, estimate}`（不调
    `requestApproval`、不提交、不抛错）；
  - 带 `confirmTicket` ⇒ 走票账本校验（复用 `tickets.consume` 的 specDigest/provider/一次性校验，
    **另加 `confirmedAt≠null` 前置**）→ consume → 提交；
  - actions 空（本地，D2）⇒ 现有「no-approval-needed」路径直接提交。
- `requestApproval`（`guard.mjs`）加 GUI 旁路：`caller==='gui'` 时**不**走 `ctx.approval.request`
  （那条 fail-closed），改由上面的两步协议处理。agent 路径（`agent≠null`）**逐字不动**（宿主审批卡照旧）。

**合规自检**（判据必须钉死，见 §6）：
- 未确认（`confirmedAt=null`）的票 ⇒ `generate` 带它重提 ⇒ **拒**（`CONSENT_MISSING`/`BAD_SPEC`），零出站；
- 确认端点非 owner 可达 ⇒ 拒；
- 票面参数被改（specDigest 不符）⇒ 拒，不按新参数放行（`tickets.consume` 已有此纪律，复用）。

### 3.3 Provider 感知的确认动作（本地免票，D2 落地）

- 现状：`tools/index.mjs:107` `const actions = spec.kind === 'voice' ? ['出网','第三方费用'] : ['出网','第三方费用']`
  ——无条件。
- 改为：`actions = computeApprovalActions(provider, spec)`，单一来源函数：
  - provider `opts.baseUrl` origin 主机 ∈ 本地口径（D2）⇒ `[]`（免票）；
  - 否则 ⇒ `['出网','第三方费用']`（voice 可维持 `['出网']` 差异，实施时对齐现有语义）。
- **出网闸门（egress allowlist）不受影响**：本地 provider 的 origin 仍在 allowlist（`index.mjs:104-115`），
  字节照走 `ctx.http` 唯一出口；免的只是**人工确认票**，不是出网管控。
- 预估展示（免票也展示）：面板提交前调 `estimate`，本地也显示 gpuMs/queueWaitMs（诚实告知）。

### 3.4 表单表达力扩展（与执行路径解耦，纯收益）

让「UI 选择/配置 → 灵活生成」名实相符，补 `SPEC_KEYS` 里已有但表单没暴露的字段：

1. **资产选择器（refAssets + styleRefs）**：从 `media_assets` 域 + 会话 attachment 选历史资产，按角色
   （`img2img`/`inpaint`/`voiceClone`/`control`，`schema.mjs REF_ROLES`）挂载；`styleRefs` 字符串数组（≤16）。
   这是「图生图/参考生成」的入口，当前完全缺。
2. **预估前置**：提交前调 `estimate` 展示 gpuMs/queueWaitMs/对端/是否需确认（`needsConfirm`），
   用户心里有数再点生成（DESIGN.md 功能②「预估费用」落地）。
3. **delivery 选项**：`publish`/`naming`/`dir`（`schema.mjs DELIVERY_KEYS`），控制产物落哪/是否发布。
4. **配额提示**：`quota` 字段 + 会话配额余量展示（接 M1 quota_lease 面）。
5. **配方/预设层（P2）**：接 plan §3.9 配方注册表（ComfyUI 图 = 数据资产 + `argBindings` + `sha16` 锁），
   UI 给「文生图(人像)」这类**命名配方**而非裸参数键；过渡期可先用 `media_config` 域存**风格包/提示词预设**。
6. **批量（P2）**：UI 级多变体/批量提交（复用 idem 语义，`clientRequestId`/`idemKeyOf`）。

### 3.5 评审 verbs 与 UI 发起的 run 打通

评审卡 verbs（`accept/reroll/variation/publish/retry-with-model`，`ui-manifest.mjs:35`）当前服务于
agent 发起的 run。本方案落地后，**GUI 发起的 run 也要能评审**：
- `reroll`/`variation` ⇒ 面板带原 spec + 微调（换 seed/换 provider/换配方）走 §3.2 直连路重提；
- `publish` ⇒ 走 `media_asset{action:'publish'}`（已有）；
- 配额化 reroll 纪律不变（quota lease，防无限重抽刷 GPU）。

---

## 4. 改动面（落地时要碰的文件，供估工）

| 层 | 文件 | 改动 | 风险 |
|---|---|---|---|
| Host | `src/index.mjs` | `MediaRemoteMethods` mixin 加 `generate/estimate/confirm`（:697-732）；`DATA_FACE` 同源扩 | 中——mixin/原型链/gateway claims 是已踩坑区（ed8ac0b 先例） |
| Host | `src/tools/index.mjs` | generate 加 GUI 两步确认分支（:99-132）；`actions` 改 provider 感知（:107） | 中——动确认票主路径，agent 路径必须逐字不变 |
| Host | `src/tools/guard.mjs` | `requestApproval` 加 GUI 旁路（caller==='gui' 不走 ctx.approval）；票校验加 `confirmedAt` 前置 | 中——合规主闸门 |
| Host | `src/core/kernel.mjs` | 确认 `callHost('generate', …, 'gui', null)` 可dispatch（hostMethods 已含 generate，:661）；`estimate` 句柄暴露 | 低 |
| Client | `client.js` | CreatePanel 重做：资产选择器 + 预估前置 + 确认面 + delivery；提交改走 `remote.media.generate`（不再 `buildInstruction` 喂 agent） | 高——UI 主面，改动大 |
| Client | `src/client/ui-manifest.mjs` | `DATA_FACE.methods` 扩 generate/estimate/confirm（:137-140） | 低——判据同源 |
| 判据 | `tools/accept/*` | 新增 GUI 直连 case（本地直提/云端两步确认/未确认拒/非owner拒/票面调包拒）；m1_ui field-contract 同步 | 中——防假绿 |
| 配置 | `cordis.patch.yml` | 预计不动（providers 已配）；若加配方注册表则需种子 | 低 |

> **纪律**（沿用原交接红线；HANDOFF 文档已删、存 git 历史）：`src/index.mjs`/`src/core/kernel.mjs` 是并行会话文件 ⇒ 最小改动 + 交接披露；
> 仓库大量未提交改动 ⇒ 永不 git commit/stash/checkout/reset（除非用户单独授权）；
> 改完 `node --check` + selfcheck + 验收门全绿 → **3083 自测** → 再请用户动 3080。

---

## 5. 分期建议（按 2026-12-08 范围裁决：本轮只做本地）

| 期 | 内容 | 状态 | 合规风险 | 见效 |
|---|---|---|---|---|
| **P0（本轮）** | remote 暴露 `generate/estimate` + **本地免票一步直提**（D2）+ 预估前置 + 资产选择器（refAssets/styleRefs）+ delivery | **开工** | 低（本地不出网、无费用；只读预估不出站） | 用户立刻能在面板里**直连本地后端出片**，表单「懂我」了 |
| ~~P1 云端两步确认~~ | ~~D1 面板原生确认面 + GUI 确认分支 + 票校验 + confirm 端点~~ | **冻结**（云 API 后续再规划） | — | — |
| **P2** | 配方注册表接 UI + 风格包/提示词预设（media_config）+ 批量提交 | 待 P0 后 | 低 | 普通用户面对命名配方而非裸参数 |
| **依赖 agent 线**（不在这条线做，只标注） | 宿主若提供「无 agent 审批路径」，云端 GUI 确认可更干净；agent 侧 media 集成由另一条线推进 | — | — | — |

> 本轮只做本地直提：它**不需要任何确认面改动**（本地免票），就能交付「UI 直连出片」的核心手感，
> 见效最快、合规风险最低。云端两步确认（原 P1）随云 API 一起冻结、后续再规划。

---

## 6. 验收判据（防假绿，改源码后必跑）

**既有门**：`node tools/accept/run_all.mjs` 全绿（M0/M1/M3 基线：M3 strict=17、M1=95、M0=36/expected-red=6/fail=0）
+ `node src/client/selfcheck.mjs`（pass=76 fail=0，新增锚点同步扩）。

**新增 case**（GUI 直连，必须活体实证，不得拿模拟当产品状态）：

| case | 断言 |
|---|---|
| `gui-generate-local` | 本地 provider，面板提交 ⇒ **一步直提**回 `{runId, state:'queued'}`，零确认交互，`media_runs` 落行带 `approvedBy:'panel-confirm'` 或 no-approval-needed |
| `gui-generate-cloud-two-step` | 云端 provider ⇒ 第一步回 `{needsConfirm, ticketId, estimate}` **不出站**；`confirm` 后带票重提 ⇒ 提交 |
| `gui-generate-unconfirmed-reject` | 未 `confirm` 的票带它重提 ⇒ **拒**（CONSENT_MISSING/BAD_SPEC），`provider.__trace.submits` 零增长 |
| `gui-generate-nonowner-reject` | 非 owner 调用 `confirm` ⇒ 拒（403/EGRESS_DENIED），票不 confirmedAt |
| `gui-generate-spec-tamper-reject` | 票面 specDigest 不符（参数被改）⇒ 拒，不按新参数放行 |
| `gui-estimate-readonly` | `estimate` 调用 ⇒ 回预估，**不出票、不出站**（submits 零增长） |
| `provider-aware-actions` | 本地 origin ⇒ actions=[]；外部 origin ⇒ actions=['出网','第三方费用']；判定函数单一来源 |
| `one-op-two-callers` | 同方法 UI（remote）与 agent（工具）调用 ⇒ 返回逐字段相等（结构保证复核，deepEq） |

**活体验证纪律**（沿用 DESIGN.md §8）：3083 自测实例（tmux 常驻、token 现取不写死）→ headless Chrome CDP
实证 `[data-media-*]` 出现、无报错 → 再请用户重启 3080。**只认活体证据**，tools/accept 模拟结果不当产品状态引用。

---

## 7. 风险 / 开放问题（实施前钉死）

| # | 问题 | 现状/倾向 |
|---|---|---|
| O1 | **面板原生确认的安全边界**：确认端点必须 owner 实证、agent 结构上够不着、全程留痕 | D1 已列合规边界四条；判据 §6 钉死「未确认拒/非owner拒/调包拒」 |
| O2 | **「本地」判定口径**：loopback 明确；私有网段（RFC1918、Tailscale `100.64/10`）算不算本地？ | 倾向：loopback + RFC1918 + Tailscale CGNAT 均算本地（均不出公网、无第三方费用）；判定函数单一来源，实施前与用户确认一次 |
| O3 | **remote 缝对 generate 是否顺**：gateway claims/描述符/原型链是已踩坑区（ed8ac0b） | 先走 remote（user-actions.md 正主）；不顺退 webServer prefix 路由 + fetch（device-manager 同款，panel-route.mjs 已在用） |
| O4 | **GUI run 的幂等/配额**：GUI 直连重提会不会重复扣配额？ | 复用 `clientRequestId`/`idemKeyOf` 幂等键 + 提交闸（submission-gate）；判据复核同参重放不重复扣 |
| O5 | **票 TTL 与面板交互时差**：票 5 min TTL（guard.mjs），用户慢点确认会过期 | 过期⇒面板如实提示「票已过期，重新提交」，不静默续票（沿用「不认旧票」纪律） |
| O6 | **train kind**：已注册进枚举但零 provider | 注册表驱动下拉天然不显示 train（无 provider）；不误显 |
| O7 | **多用户配置隔离**：配置「每部署一份」，多人共用是否按用户隔离 | 沿用 DESIGN.md §6-3「单部署单管理员」设计；多人隔离是更大话题，本方案不扩 |

---

## 8. 下一步

1. 用户审本方案，钉死 §7 开放问题（尤其 O2 本地口径、O1 确认面合规边界的最终表述）。
2. 拍板 §5 分期（建议 P0 本地直提先行）。
3. 从 P0 开始动代码：每步 `node --check` + selfcheck + 验收门 → 3083 自测 → 给用户浏览器验证点。
4. P1 云端两步确认在 P0 跑通后再上；agent 线依赖只标注不在这条线做。

—— 方案完毕，待用户拍板后实施。