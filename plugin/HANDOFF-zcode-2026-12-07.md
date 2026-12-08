# HANDOFF（全量）：未完成工作清单 —— 交 zcode 执行

日期：2026-12-07 10:40（lead 会话收尾）
前置：`HANDOFF-media-panel-2026-12-07.md`（P0 细节，本文 §1 引用它）
master plan：`docs/dsh-multimodal-studio-plan.md`（1239 行，P1/P2 的规格出处）

## 0. 状态总览

| # | 工作项 | 状态 | 谁做 |
|---|---|---|---|
| 1 | P0 面板数据缝 Host 侧 | ✅ **活体验证通过**（10:31 invokeSelfTest ok, jobs:2） | — |
| 2 | P0 面板浏览器侧实证 | ⏳ 未做 | **用户**（zcode 引导） |
| 3 | P0 诊断代码清理 | ⏳ 等 #2 结论 | zcode（需用户/并行会话拍板去留） |
| 4 | M3-ltx modelSha 注入 | ⏳ 挂起（设计决策） | zcode 调研 + 用户拍板 |
| 5 | M3-ComfyUI 静默死亡（6 次） | ⏳ 未根治，**现在是停的** | zcode 调研；起停时机=用户 |
| 6 | P1 review loop | 未开工（规格在 plan） | zcode（实现+活体验证） |
| 7 | P2 编排三路 + fleet/显存准入 | 未开工（规格在 plan） | zcode（实现+活体验证） |
| 8 | 验收门回归 | 每次改源码后必跑 | zcode |

**M3 本体已完结**：goal `goal-fb3d48e5…` complete；h3/ltx 双 provider、live-shot
`h3_t2v_min_00008_.mp4`（1.625s, h264 1312×768@24fps+aac, gpuMs=159081 实测,
cacheReplay=false）、recipe lock `91035c2869a71896` 与 attest 一致、
M3 strict pass=17 / M1 pass=43 / M0 pass=36（expected-red=6, fail=0）。
下表遗留项是 M3 收尾的尾巴，不是 M3 未完成。

## 1. P0 media 面板（剩 #2、#3）

### 已验证的事实（别重复做）

- 10:31:31 有一次重启（journal 铁证），加载了含 invokeSelfTest 的代码。
- `/tmp/media-core-diag.json`（ts 10:31:34）：
  - `timeline[t1s..t10s]`：`getDefined=true`、`getNamespace="media"`、
    `gatewayClaims=["media/job","media/asset","media/service"]`
  - `invokeSelfTest = {ok:true, resultOk:true, jobs:2, resultKeys:[tool,action,ok,jobs,truncated]}`
    —— **真实 dispatch 端到端通过**（claimsEndpoint→resolveSrcDescriptor→
    validateArguments→Reflect.apply→kernel.callHost→2 条 job）。
  - `selfTest = {ok:true, jobs:2}`。
- 结论：Host 侧注册、发现、dispatch、kernel 数据通道**全通**。
  旧 HANDOFF 的"代码没加载"hypothesis 已推翻；真因是 cordis provide() 的
  fiber.effect 延迟提交 + 旧扫描太早的假阴性（详见前置文档 §1）。

### #2 浏览器侧实证（需要用户，zcode 代不了）

1. 用户开 `http://127.0.0.1:3080`（或 trusted-host `http://100.81.83.59:3080`）。
2. 右栏打开 media 面板，逐一点 assets / queue / services / models 四页签。
3. 期望：queue 页签出 ≥2 条 job（gateway 已证 kernel 有 2 条）；其余页签
   出真实数据或明确的空态文案。
4. 浏览器 console 期望日志（client.js :798/:802）：
   `[media-panel] remote[media] 挂载完成`、`remote.media 命名空间已注入`。
5. **若面板仍空**：外壳会渲染明确原因（fetchList 上抛"remote.media 命名空间
   缺席/方法缺席"，不编数）——把原因原文 + console 日志记下来交给下一轮。
   届时走后备范式：webServer prefix 路由 + 客户端 fetch（device-manager
   同款，注册代码 `~/.dsh/profiles/web/node_modules/@local/dsh-device-manager/index.js`
   :960-990；注意它的两条教训：waitForService 等 webServer 冷启动、POST 必须
   用 handler 不能用 resource 否则 405）。

### #3 诊断代码清理（等 #2 结论后）

`dsh-media-core/src/index.mjs` ③c 段内今天加的纯诊断代码（round4 timeline
scanAt、gateway 复刻、round5 invokeSelfTest）：
- 选项 A：全删（恢复最小面）。
- 选项 B：保留 invokeSelfTest 作永久启动自检（每轮 boot 自证面板缝通），
  删 timeline/scanAt/gateway 复刻。
- **去留由用户/并行会话拍板**；zcode 不要擅自删（index.mjs 是并行会话文件）。
- 删除后必须：`node --check src/index.mjs` + 重启 + 跑 §8 验收门。

## 2. M3 遗留（#4、#5）

### #4 ltx modelSha 注入（挂起，设计决策）

现状：`cordis.patch.yml` providers 白名单只接 h3 主路径（:28-31），
loader 单条目只注入一个 `opts.modelSha` ⇒ ltx 引擎的 `modelSha=null`
（provider.mjs :167-173 引擎感知：登记名≠本引擎标签就不落 sha，防伪身份）。
ltx 权重事实已登记（:69-74：sha256:4b94231e…、18721548408B、non-commercial、
许可原文已核）。
要做的事（二选一，先调研再动）：
- A：providers 白名单加第二条 video-gen 条目（`model: 'ltx-2.5-22b-distilled-nvfp4'`）
  —— 先确认 loader 对同 spec 两条目的行为（重复注册？后者覆盖？）。
- B：改 loader 支持单条目多 sha（动 DSH 加载器语义，影响面大，谨慎）。
persist 闸门④靠 lineage.modelSha 对 media_models 表——h3 主路径已闭环，
ltx 只影响 ltx 产物的 persist 身份链。**优先级低**（ltx 是副路径）。

### #5 ComfyUI 静默死亡（未根治；现在停着）

事实：已成功出片（159s 那条）之后又死过一次，累计 6 次；r6/r7 日志干净
（无 OOM/traceback）；:8188 现无监听、无进程（10:37 核实）。GPU 利用率 68%
（vLLM :8090 + musicgen 占着显存侧）。nvidia-smi 显存读数在本机报 N/A
（GB10 统一内存，别当故障）。
zcode 可做的调研（只读，不起服务）：
- `journalctl -k --since "…" | grep -iE "oom|killed"` 查内核 OOM killer。
- 查 ComfyUI 是否有 systemd 单元/由谁托管（手动 nohup 起的就没有守护，
  死了没人管——这与"静默"一致）。
- 查死前最后日志与 GPU 压力时间点的相关性。
**起停 ComfyUI 的时机是用户的决定**（GPU  contention）；zcode 不要起。
若查出根因（如需要 systemd 守护单元），提案给用户批。

## 3. P1 review loop（#6，未开工）

规格出处：plan 文档 review loop 节（generate→self-eval→actionCard
accept/reroll/variation/publish）。要做：
1. 生成产物（图/视频）作为 **image attachment 回贴会话**（走 ctx.attachments，
   服务契约见 cordis_inspect host Service "attachments"）。
2. **actionCard**（ctx.actionCards，kind registry + @Remote act）：
   accept / reroll / variation / publish 四动词。
3. **配额化 reroll**：reroll 走 quota lease（M1 已有 quota_lease 面），
   防无限重抽刷 GPU。
4. 活体验证纪律同 P0：模拟通过不算数，要浏览器/会话里真实可见。
注意：会动 index.mjs（tool 面注册）+ client.js（面板/会话渲染）——
与 #3 清理、并行会话协调时序，别三方同改一个文件的不同段。

## 4. P2 编排 + fleet（#7，未开工）

规格出处：plan 文档编排三路（单发/批量/流水线）、fleet 管理、模型注册表、
全局显存准入节。M1 已落 fleet/admission 的部分面（m1_fleet.mjs、
m1_admission.mjs 验收在跑），P2 是把它们接进编排路径并闭环。
依赖：#4（ltx 身份链）做完再做模型注册表全量，避免半截身份。

## 5. 红线与纪律（zcode 逐条遵守）

1. **仓库大量未提交改动：永远不 git commit/stash/checkout/reset。**
2. `dsh-media-core/src/index.mjs`、`src/core/kernel.mjs` = 并行会话文件：
   最小改动 + 交接披露。
3. 红线服务：vLLM :8090、ACE-Step :8900 —— 不碰。ComfyUI :8188 起停
   时机 = 用户。DSH 重启会断会话回合：验证脚本写成脱管
   （setsid nohup + 唯一日志路径，抄 `/tmp/dsh-restart-gwclaim.sh`）。
4. **只认活体证据**（diag/journalctl/cordis_inspect/curl/浏览器实证）；
   tools/accept 模拟结果一律不得当产品状态引用——用户 07:36 批评的
   "门全绿但产品是空的"就是这条纪律的反面教材。
5. 未观测报 null 不报 0；失败如实归因；不静默降级/换后端/丢参数。
6. 出网/第三方费用/删模型/起服务四类动作走确认票（media 工具纪律）。

## 6. 验收门（#8，改源码后必跑）

```bash
cd /home/jianzengliang/MyWork/DSH-Phone/plugin
node tools/accept/run_all.mjs        # 全量；或单跑 m0_*/m1_*/m3_video.mjs
```

基线（2026-12-06/07 实测）：M3 strict pass=17；M1 pass=43；
M0 pass=36 / expected-red=6 / fail=0。
注意：`m0_promptcaps.mjs` 的 prompt-freeze 用 `--update-baseline` 重录是
**有先例的 sanctioned 操作**（源文件 hash 漂移但内容 hash 不变时），
其余基线漂移一律当回归处理，不许顺手重录。
另：跑 m0_promptcaps 会**覆写 `/tmp/media-core-diag.json`**（mock ctx）——
跑完要重读活体 diag 时，先确认真实 boot 的 diag 已另存。

## 7. 证据索引（活体）

- `/tmp/media-core-diag.json` —— 10:31 版，invokeSelfTest 通过（P0 铁证）
- `/tmp/dsh-restart-gwclaim.log` —— 10:21 重启 + gatewayClaims 正结果
- `/tmp/dsh-restart-timeline.log` —— 10:12 重启 + timeline 首证
- `/tmp/dsh-restart-panel-fix.sh` 等 —— 脱管重启脚本模板
- journal：10:31:31 Stopped/Starting（zcode 或并行会话执行了重启）
- live-shot：`/home/jianzengliang/ComfyUI/output/m3_day0/h3_t2v_min_00008_.mp4`
- cordis_inspect 核对：`{platform:"host",provider:"Service",method:"listService",input:{service:"mediaRemoteHost"}}`
  —— 注意：此目录查询历史上报过"no catalogued Service"，与 diag 的
  getDefined=true 曾矛盾；以 diag + invokeSelfTest 为准（目录查询的可见域
  与插件 fiber 不同，别再被它带偏）。

## 8. 给 zcode 的执行顺序建议

1. 把 #2 交给用户（浏览器面板实证）——这是唯一堵着的活体环节。
2. 等用户结论期间：做 #5 的只读调研（OOM/托管方式/时间相关性），出报告。
3. #2 通过后：与用户/并行会话拍板 #3 清理方案 → 执行 → 验收门。
4. #4 调研（loader 双条目行为）出方案，用户拍板后实施。
5. P1（#6）开工：先出实现设计（动哪些文件、attachment/actionCard 接缝），
   用户点头再写代码。
6. P2（#7）最后。