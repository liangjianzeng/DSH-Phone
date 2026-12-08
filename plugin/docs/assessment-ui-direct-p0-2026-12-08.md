# UI 直连生成 · P0 实施评估（2026-12-08）

> 对象：`docs/design-ui-direct-generation.md` 的 P0 期（本轮只做本地：remote 暴露 `generate`/`estimate`
> ＋ 本地免票一步直提 ＋ 预估前置 ＋ 资产选择器 ＋ delivery）。**本文只评估，未动源码**（评估时点）。
> 核对方式：设计文档逐条对当前代码实读（行号为 2026-12-08 实读值，与文档内行号有漂移，语义一致）。

## 1. 文档声称 vs 代码实况（核对结果）

| 文档声称 | 代码实况 | 结论 |
|---|---|---|
| remote 面只有 job/asset/service/config | `src/index.mjs:701` `MediaRemoteMethods` 恰为这四个方法（mixin 拷到 `MediaRemoteHost.prototype`，:733-740） | ✅ 属实 |
| `DATA_FACE.methods = ['job','asset','service','config']` | `src/client/ui-manifest.mjs:137-140` 逐字一致 | ✅ 属实 |
| generate 无条件 `actions = ['出网','第三方费用']` | `src/tools/index.mjs:111` `spec.kind === 'voice' ? ['出网'] : ['出网','第三方费用']` —— 确实不看 provider | ✅ 属实（voice 有差异，文档 §3.3 已要求实施时对齐） |
| `requestApproval` agent=null 时 fail-closed | `src/tools/guard.mjs:87-118`：无审批通道 ⇒ `EGRESS_DENIED`；`approval.request` 存在才走宿主卡 | ✅ 属实 |
| `estimateOf` 在工具线但没上表单 | `estimate` 在 generate 内调用（`tools/index.mjs:104`），未单独暴露；client.js 表单只走 `buildInstruction`（:1676）拼提示词喂 agent | ✅ 属实 |
| `generate` 本就是 Host 方法 | `tools/index.mjs:772` `hostMethods() = {generate, job, asset, service}`；`callHost` 双射 | ✅ 属实 |
| client.js 提交走 buildInstruction | `client.js:1670-1690` `buildSpec`/`buildInstruction` 在场 | ✅ 属实 |

**结论：设计文档对现状的描述全部成立，P0 可以直接按文档 §3.1/§3.3/§3.4 的范围开工，无需先修文档。**

## 2. P0 改动清单与估工（本地直提口径；云端两步确认已冻结，不在本轮）

| # | 文件 | 改动 | 估工 | 风险 |
|---|---|---|---|---|
| 1 | `src/tools/index.mjs` | `actions` 改 provider 感知：新增单一来源函数 `computeApprovalActions(provider, spec)`（本地口径见 O2）；本地 ⇒ `[]` 走现有 no-approval-needed 路径（`guard.mjs:97` 已支持，**该路径零改动即通**） | 0.5d | 中——动确认票主路径；agent 路径（actions 非空）必须逐字不变 |
| 2 | `src/index.mjs` | `MediaRemoteMethods` 加 `generate(args)`/`estimate(args)` 两方法：`generate` 走 `kernel.callHost('generate', args, 'gui', null)`；`estimate` 复用 `estimateOf`（需 kernel 暴露句柄，只读不出票不出站） | 0.5d | 中——mixin/原型链/gateway claims 是已踩坑区（ed8ac0b 先例，O3） |
| 3 | `src/tools/index.mjs` | GUI 分支判据：`meta.caller === 'gui'` 时本地直提照旧；**云端分支本轮冻结** ⇒ 云端 GUI 调用如实拒（`EGRESS_DENIED`/明说冻结），不出票不阻塞 | 0.25d | 低 |
| 4 | `src/client/ui-manifest.mjs` | `DATA_FACE.methods` 扩 `['job','asset','service','config','generate','estimate']`；判据同源对账（`tools/accept/lib/*`）同步 | 0.25d | 低——但判据不同步会红 |
| 5 | `client.js` CreatePanel | ① 提交改走 `remote.media.generate`（废 `buildInstruction` 喂 agent）；② 预估前置（提交前调 `estimate` 展示 gpuMs/queueWaitMs/对端）；③ 资产选择器（refAssets/styleRefs，`media_asset{action:"list"}` + 会话 attachment）；④ delivery 表单（publish/naming/dir） | 2–3d | **高**——UI 主面大改，本轮工作量主体 |
| 6 | 判据 `tools/accept/*` | 新增 case：`gui-generate-local`（一步直提、零确认交互、runs 落行）、`gui-estimate-readonly`（不出票不出站）、`provider-aware-actions`（本地=[]/外部=全量、单一来源）、`one-op-two-callers`（UI/agent 返回 deepEq）；云端 case 冻结标注 | 1d | 中——防假绿 |
| 7 | 本地判定口径（O2） | loopback（127.0.0.1/localhost/::1）＋ RFC1918 ＋ Tailscale CGNAT（100.64/10）算本地；判定函数单一来源，工具线与面板共用 | （含在 #1） | 需用户拍板一次 |

**合计：约 5–6 人日**（不含 3083 活体自测与 GUI headless 实证，另加 0.5–1d）。

### 不在 P0（按文档裁决冻结/延后）
- 云端两步确认（原 P1）：`confirm` 端点、面板原生确认面、GUI 旁路 requestApproval、未确认拒/非owner拒/调包拒 case —— 全部冻结。
- P2：配方注册表接 UI、风格包/提示词预设、批量提交。

## 3. 实施顺序建议

1. #1（provider 感知 actions）＋ #7 口径拍板 → 先跑既有验收门确认 agent 路径逐字不变；
2. #2＋#4（remote 缝）→ 若 gateway claims 不顺（O3），按文档退 webServer prefix 路由 + fetch（`panel-route.mjs` 同款）；
3. #6 判据先行写（gui-generate-local 先红后绿）；
4. #5 CreatePanel 重做（最大块，最后动）；
5. 收尾：`node tools/accept/run_all.mjs` 全绿 ＋ `src/client/selfcheck.mjs`（pass=76 fail=0，锚点同步扩）→ 3083 活体实证 → 请用户动 3080。

## 4. 风险与开放问题（实施前必须钉死）

| # | 问题 | 状态 |
|---|---|---|
| O2 | 「本地」判定口径（私有网段/Tailscale 算不算） | **待用户拍板一次**（倾向：loopback＋RFC1918＋CGNAT 均算） |
| O3 | remote 缝对 generate 是否顺 | 先走 remote，不顺退 prefix 路由（有 device-manager 先例） |
| O4 | GUI 重提幂等/配额 | 复用 `clientRequestId`/`idemKeyOf`（`tools/index.mjs:106-107` 已三级收口）＋ submission-gate；判据复核同参重放不重复扣 |
| 纪律 | `src/index.mjs`/`src/core/kernel.mjs` 是并行会话文件 | 最小改动＋交接披露；永不 git commit/stash/checkout/reset |

## 5. 与"会话内轻量版"的关系

同日已另行实施会话内轻量版（偏好回写＋合并提问纪律），见
`docs/HANDOFF-prefs-consolidated-ask-2026-12-08.md`。两条线不冲突：
轻量版降低 agent 路径的轮次；P0 落地后 UI 路径 0 agent 回合，是终态主路。