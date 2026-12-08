# HANDOFF：media 面板数据缝（P0）——交接给 zcode 执行验证

日期：2026-12-07 10:30（lead 会话）
上一份：`HANDOFF-media-panel-2026-12-06.md`（已被本文部分推翻，见"根因"）

## 0. 一句话现状

**Host 侧注册链路已在活体进程里实证打通**（服务注册 ✓、gateway 可发现 ✓、
kernel 自测 ✓），**只差两件事**：① 跑一次重启加载最新诊断代码，看
`invokeSelfTest`（真实 dispatch 端到端）；② 用户在浏览器里打开 media 面板
做最终实证。代码已就绪、语法已检查，**zcode 不需要写新代码，只需执行验证**。

## 1. 根因（今天确立，推翻"代码没加载" hypothesis）

旧 HANDOFF 与我自己都以为"面板空 = 修复代码没被加载"。**错。** 事实链：

1. 07:39 并行会话的修复（mixin 把 job/asset/service 拷到 `MediaRemoteHost.prototype`
   + 手写 `@deepseek-ai/dsh-typert-protocol/remote-methods` 描述符）**写法正确**，
   与 gateway `collectSrcClaims`→`remoteMethods`→`readRemoteMethodDescriptor`
   （只读直接原型、不爬链）完全兼容；离线复现（`/tmp/media-seam-repro.mjs`、
   `/tmp/probe-seam.mjs`，用真 cordis + 真 typert-protocol）全链路通过。
2. 真正的坑：**cordis `provide()` 包在 `fiber.effect` 里延迟提交**
   （`@deepseek-ai/cordis/lib/index.js:1182`）。插件 apply 同步段里
   `ctx.get('mediaRemoteHost')` 必然 undefined；fiber 提交后（实测 ≤1s）才可达。
3. 旧 diag 的扫描在 `setTimeout(0)`——太早——于是每轮都报
   `provided:false` + `discovered:0` 的**假阴性**，连续误导排查方向。
4. 活体铁证（10:21 重启，`/tmp/dsh-restart-gwclaim.log`）：
   - t0：`getDefined=false`（effect 未提交，符合预期）
   - t1s/t3s/t10s：`getDefined=true`、`getNamespace="media"`
   - `gatewayClaims`（用真 `symbols.original` + 真 `remoteMethods` 忠实复刻
     gateway 算法）= `["media/job","media/asset","media/service"]` ✓
   - `selfTest`（直接调 kernel.callHost job list）= `{ok:true, jobs:2}` ✓

## 2. 当前代码状态（未提交，zcode 不要动业务逻辑）

`dsh-media-core/src/index.mjs`（669→~740 行）今天由 lead 加了三段**纯诊断**代码
（都在 ③c 段内，`node --check` 通过）：

- **round4 timeline**：`scanAt(0/1s/3s/10s)` 多时间点扫描，字段
  `propType/getDefined/getReturnsSelf/getNamespace/storeHasImpl/fiberState`。
- **gateway 复刻**：`tpRemoteMethods` + `cordisSymbols.original` →
  `entry.gatewayClaims`（见上，已出正结果）。
- **round5 invokeSelfTest**（:473 起，**尚未在活体跑过**）：t12s 直接调
  `ctx.get('typertGateway').invoke({namespace:'media', method:'job',
  args:{args:{action:'list'}}, peer:{principal:{kind:'owner'}, signal:...}})`，
  走真实 dispatch（claimsEndpoint→resolveSrcDescriptor→validateArguments→
  Reflect.apply），结果写 `diag.invokeSelfTest`。owner principal 直通
  remoteAccess（`prepareInvocation` :781），无需浏览器凭据。

客户端 `client.js`（:770-845 数据缝）**已核对、无需改**：`$mount` 描述符
（`service:'mediaRemoteHost'`, `namespace:'media'`, 单参数 `args` JSON,
`invocation:{kind:'direct'}`）与 gateway src-mode 从 Host `job(args)` 形参名
推出的 wire 字段一致；取数走 `ctx.inject(['remote.media'])` → `mediaRemote.job(args)`。

诊断输出统一写 `/tmp/media-core-diag.json`。

## 3. zcode 执行步骤（按序）

### 步骤 1：重启加载（只需一次）

```bash
sudo -n systemctl restart dsh-web.service
```

- KillMode=process drop-in 已在位（`/etc/systemd/system/dsh-web.service.d/`），
  ComfyUI/adb 不会被连带杀。
- **ComfyUI :8188 目前是停的——不要顺手启动**（GPU 被 vLLM/musicgen 占着，
  起停时机是用户的决定）。
- 重启会断当前会话回合（lead 就是这么被断的），zcode 若也在会话里跑，
  把验证脚本写成脱管（setsid nohup + 唯一日志路径），别让重启打断取证。

### 步骤 2：等 ~20s，读 diag

```bash
sleep 20 && python3 -m json.tool /tmp/media-core-diag.json
```

判读：

| 字段 | 期望 | 不符时 |
|---|---|---|
| `timeline[t1s].getDefined` | `true` | false ⇒ fiber 没提交，查插件加载错误（journalctl -u dsh-web） |
| `timeline[t1s].gatewayClaims` | `["media/job","media/asset","media/service"]` | 缺 ⇒ 描述符/原型链问题，对照 §1.1 的机制查 |
| `invokeSelfTest.ok` | `true`，`resultOk:true`，`jobs:N`（N≥0） | 见步骤 3 |
| `selfTest`（旧字段） | `{ok:true, jobs:N}` | kernel 问题，与面板缝无关 |

### 步骤 3：invokeSelfTest 失败时的分支

- `error` 含 `peer-disposed`/`bad-request`：peer/args 形状问题。args 必须是
  `{args:{action:'list'}}`——wire 字段名 `args` 来自方法形参 `job(args)`，
  `assertExactArguments` 严格对账（多一个少一个都拒）。
- `error` 含 `signature-invalid`/`no visible typertRemote binding`：
  描述符或绑定问题——对照 `dsh-typert-protocol/lib/index.js` 的
  `mark()`（:451）与 gateway `srcDescriptor()`（dsh-api-gateway :896）。
- `typertGateway 服务或 invoke 方法缺席`：gateway 插件没起——查
  `ctx.get('typertGateway')`，正常情况下宿主必带。
- 任何失败都**如实记录 error+stack**，不要静默重试掩盖。

### 步骤 4：浏览器端最终实证（需要用户，zcode 代不了）

1. 用户打开 `http://127.0.0.1:3080`（或 `http://100.81.83.59:3080`）。
2. 右栏打开 media 面板（assets/queue/services/models 四页签）。
3. 期望：页签渲染出真实数据（queue 里至少有 2 条 job——selfTest 已证
   kernel 通道有 2 条）。若仍空：面板外壳会渲染**明确原因**
   （`fetchList` :812-826 上抛"remote.media 命名空间缺席/方法缺席"，不编数）——
   把原因原文记下来，那是客户端侧（$mount/inject）的下一轮线索。
4. 浏览器 console 里应有 `[media-panel] remote[media] 挂载完成` 和
   `remote.media 命名空间已注入`（client.js :798/:802 的 log）。

### 步骤 5：全通后的收尾（与并行会话协调）

- 诊断代码（timeline/scanAt/gateway 复刻/invokeSelfTest）是临时的：
  验证通过后可提议精简（保留 invokeSelfTest 或全删，**由用户/并行会话定**）。
- 若 typert remote 缝在浏览器侧仍不通：本部署已验证的后备范式是
  **webServer prefix 路由 + 客户端 fetch**（device-manager 同款，
  `/adb-devices/*` 此刻就在用；注册代码在 device-manager index.js :960-990，
  含 waitForService 等 webServer 的冷启动保护、POST 用 handler 不用 resource
  的 405 教训）。但**先走完步骤 3-4 再考虑换范式**。

## 4. 红线与纪律（zcode 必须遵守）

1. **仓库大量未提交改动：永远不要 git commit/stash/checkout/reset。**
2. `dsh-media-core/src/index.mjs`、`src/core/kernel.mjs` 是并行会话文件：
   只做最小改动并在交接里披露（lead 今天的改动全是诊断段，已列 §2）。
3. ComfyUI :8188 停着是现状，**不要擅自启动**；vLLM :8090、ACE-Step :8900
   是红线服务，碰都不要碰。
4. 验证纪律：**只认活体证据**（diag 文件、journalctl、cordis_inspect、
   浏览器实证）。验收模拟（tools/accept/*）的结果一律不得当作产品状态引用
   ——这正是用户 07:36 批评"粗糙到极致"的核心：门全绿但产品是空的。
5. 未观测的量报 null，不报 0；失败如实归因，不静默降级。

## 5. 背景一段（给没有上下文的 zcode）

M3（视频生成）已完结：h3/ltx 双 provider、live-shot
`h3_t2v_min_00008_.mp4`（1.625s, h264+aac, gpuMs=159081）、M3 strict pass=17、
M1 pass=43、M0 pass=36。goal `goal-fb3d48e5…` 已 complete。
用户 07:36 裁定转向产品深度：**P0 = media 面板在活体宿主里真正可用**
（用户已批"做"），P1 = review loop（产物回贴 image attachment +
actionCard accept/reroll/variation/publish），P2 = 编排三路 + fleet/模型
注册表/显存准入。P0 即本文。

## 6. 证据文件索引

- `/tmp/dsh-restart-gwclaim.log` —— 10:21 重启 + gatewayClaims 正结果（最关键）
- `/tmp/dsh-restart-timeline.log` —— 10:12 重启 + timeline 首证
- `/tmp/media-core-diag.json` —— 当前 diag（10:21 版，**还没有** invokeSelfTest 字段）
- `/tmp/media-seam-repro.mjs`、`/tmp/probe-seam.mjs` —— 离线复现（都通过）
- `/tmp/dsh-restart-panel-fix.sh` 等 —— 历次脱管重启脚本（可抄模式）
- 活体服务目录核对：cordis_inspect `{platform:"host",provider:"Service",method:"listService"}`
  （10:12 前查无 mediaRemoteHost 是**旧代码+扫描太早**所致，不代表注册失败）