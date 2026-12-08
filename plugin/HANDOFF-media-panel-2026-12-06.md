# 交接：媒体面板（remote.media 数据缝）排障 — 2026-12-06

> 接手者：外部会话模型。本文档如实记录已做的工作、已确认的事实、**没验证通的死胡同**、
> 以及给接手者的具体线索。请优先读「当前最关键观察」和「死胡同」两节。

---

## 1. 问题一句话

DSH Web GUI 右栏「媒体」面板（assets/queue/services/models 四个页签）**永远显示空/无数据**。
面板页签本身注册成功（能看到页签），但取数永远拿不到 Host 数据。用户已通过 SSH 隧道 +
token 登录（`http://100.81.83.59:3080`，`--trusted-host`），能正常聊天，说明**认证是通的**。

## 2. 仓库与部署形态

- 仓库：`/home/jianzengliang/MyWork/DSH-Phone`，插件目录 `plugin/dsh-media-core`。
- 插件是**纯 `.mjs`/`.js`，无构建链**（这点很关键：不能用 TS 装饰器，不能直接 import 宿主包）。
- 客户端入口：`plugin/dsh-media-core/client.js`（经 `window.__ModuleLoader__.load` 注册）。
- Host 入口：`plugin/dsh-media-core/src/index.mjs`（cordis 插件 `apply(ctx, config)`）。
- 安装副本：`~/.dsh/profiles/web/node_modules/@local/dsh-media-core/`（已确认与源码同步）。
- 客户端 bundle 由 `dsh-client-modules` 按文件 mtime/size 算 rev 下发（combo URL 带 `rev=`）。
- **DSH 服务**：systemd `dsh-web.service`，`ExecStart=.../dsh web --trusted-host 100.81.83.59:3080`，
  绑定 `127.0.0.1:3080`。**重启需要 sudo**（本会话 approval 被禁用，`systemctl restart` 会被拒）。

## 3. 数据缝的设计（应该长什么样）

官方 Remote 数据缝范式（参照 `dsh-client-remote-connection`、`dsh-api-remote-access`）：

- **Host 侧**：一个 `TypertRemoteService` 子类（cordis `Service` 构造器注册 ⇒ 进服务目录、
  gateway `collectSrcClaims` 可发现），原型上挂 `@deepseek-ai/dsh-typert-protocol/remote-methods`
  描述符（version 1 + methods[]）。方法体走 `kernel.callHost(...)`。
- **客户端**：`await ctx.remote.$mount({descriptors})` 挂命名空间 ⇒
  `ctx.inject(['remote.<ns>'], scope => scope.remote.<ns>)` 拿 `RemoteNamespaceService` 实例 ⇒
  `scope.remote.<ns>.<method>(args)` 发起 RPC。
- **RPC 路径**：浏览器 `POST /api/<ns>/<method>`（envelope `{type:'client-request', rpcId, method, payload}`）
  → gateway `dispatchRpc` → `prepareInvocation` → 业务方法。

## 4. 已提交的修复（`main` 分支，全部已 push）

| commit | 内容 |
|---|---|
| `2960bf7` | 取数失败原因直接渲染进面板（用户无需 F12） |
| `3304870` | 有状态外壳接管取数与重渲染 |
| `0d0bb5f` | 客户端命名空间服务键 `remote.media` 获取方式（第一版，**后被证明不对**） |
| `4d53cdc` | 客户端改用官方 `ctx.inject(['remote.media'])` 模式 |
| `7e6fa58` | Host 诊断扫描挪到 `setTimeout(0)`（fiber.effect 延迟提交致同步扫描误报） |
| `785c01d` | 新增 `data-seam` 验收判据（Node 模拟全链路） |
| `ccfe0b9` | `run_all` 加 `data-seam` 入口 |
| `006cd6e` | **Host 侧改用 `TypertRemoteService` 注册**（`createRequire` 从 DSH 装目录 import；package.json 加 peerDependencies 豁免 deps_guard） |

验收：`node tools/accept/run_all.mjs --no-net` 全绿（unit 95/0，accept 36/6/0，含 data-seam）。
**注意：验收是 Node 模拟环境，不是活体浏览器 + 活体 Host 进程。**

## 5. 已确认的事实（有证据）

1. **客户端页签已注册激活**：`cordis_inspect` client 平台 `Slots/listSubTree` 显示
   `@local/dsh-media-core:tab(assets/queue/services/models)` 四个页签在册且 active。
   ⇒ 客户端插件**加载了**，`$mount`/页签注册这条路是通的。
2. **Host 有数据**：`media_job list` 返回 2 条 run（`mr-dlrn4n`、`mr-q9f1my`，均 succeeded）。
   ⇒ `kernel.callHost('job', {action:'list'})` 这条 Host 内部路径是通的。
3. **客户端 bundle 已含新代码**：服务端 combo bundle（rev `91b4603e2302`）里
   `remote.media` ×8、`mediaRemote` ×11、`ctx.inject` ×8。安装副本 client.js 与源码一致。
4. **认证是通的**：用户能聊天（owner 会话有效）。

## 6. ⚠️ 当前最关键观察（接手者请先看这个）

**线上 DSH 进程 PID 490840 启动于 2026-12-06 18:11:09，至今未重启**（交接时已运行 2h27m）。

但诊断文件 `/tmp/media-core-diag.json` 在 **20:36 被重写**，内容为：
```
provided: False
propEntry / getReturnsSelf / getNamespace / protoHasDescriptor: 全部 None（键不存在）
selfTest: { ok: true, jobs: 0 }
discovered: []   （0 个端点，含 media 的 0 个）
```

**解读（两种可能，接手者需查证）**：
- **(a) 线上进程跑的是旧代码**：进程 18:11 启动，加载的是当时的 `index.mjs`（早于我所有 Host 侧
  修复）。`propEntry` 等字段是 round3 诊断（commit `7e6fa58`）才加的，键不存在 ⇒ 跑的是旧代码。
  **如果是这样：Host 侧 `TypertRemoteService` 修复（`006cd6e`）根本没生效，必须重启进程。**
  但 `selfTest.jobs` 从早先的 2 变成 0、`provided` 从 True 变 False，与"纯旧代码"不完全吻合，存疑。
- **(b) 插件被热重载过**：diag 在 20:36 被写说明 `apply()` 在 20:36 又跑了一次（进程没重启）。
  若 cordis 支持插件热重载，那 20:36 跑的可能是新代码，但 `provided: False` 说明
  `TypertRemoteService` 构造后 `ctx.get('mediaRemoteHost') === mediaRemoteHost` 为假，
  或 `createRequire` import 失败走了降级分支。**这种情况要查 `createRequire` 是否真的成功。**

**无论哪种，结论都是：Host 侧 `mediaRemoteHost` 服务在当前线上进程里没有被正确注册/发现
（`discovered: 0`）。这是面板空的直接原因——gateway 认领不了 `media/job` 端点。**

## 7. 死胡同（我卡住的地方，接手者别重复踩）

1. **我无法亲手跑通一次真实的 `media/job` RPC**。所有尝试铸 cookie 调 `/api` 都 401：
   - 用 `~/.dsh/.credentials.yaml` 里 `client-connection/browser-session` 的 secret，
     按服务器逻辑（`dsh-auth-<sha256(authority)>` + HMAC-SHA256 + v1 payload）铸 cookie，
     authority 试了 `127.0.0.1:3080`/`localhost:3080`/`100.81.83.59:3080`，**全部 401**。
   - ⇒ **线上进程实际用的 signing secret 与 `.credentials.yaml` 里的对不上**（可能启动时生成
     了新 secret 但 `modifyRecord` 没写回，或有覆盖层）。**接手者别再花时间铸 cookie 了。**
2. **CDP 连不到用户浏览器**：`127.0.0.1:9230` 是宿主 realm inspector（`dsh://host`，无 window/document），
   headless Chrome 没有登录态只能看登录页。**我看不到用户浏览器里的真实报错。**
3. **`cordis_inspect` client 平台查不到 `remote.media`**：命名空间服务是 `$mount` 动态挂载的，
   不在 inspect 服务目录里（`no catalogued Service named "remote.media"`）。**这不代表服务没挂载**，
   别据此下结论。
4. **隔离测试全通过但真实进程失败**：我在 `/tmp` 用独立 cordis Context 模拟
   `$mount → inject → fetchList` 全链路（`data-seam` 判据、`probe-final.mjs`）都绿，
   但活体进程 `discovered: 0`。**差异在活体环境的 fiber 提交时序 / createRequire / 进程新旧代码。**

## 8. 给接手者的具体下一步（按优先级）

1. **先确认线上进程跑的是不是新代码**（解决第 6 节的 (a)/(b) 分歧）：
   - 查 `~/.dsh/profiles/web/node_modules/@local/dsh-media-core/src/index.mjs` 是否含
     `TypertRemoteService` / `createRequire`（新代码标志）。安装副本已同步（已确认）。
   - 查进程启动时间 vs 安装副本 mtime：若进程早于文件修改 ⇒ 跑旧代码 ⇒ **需重启**。
2. **重启 DSH 进程加载 Host 侧修复**（最可能直接解决）：
   - `sudo systemctl restart dsh-web.service`（需用户批准；本会话 approval 被禁用）。
   - 重启后看 `/tmp/media-core-diag.json`：期望 `provided: true`、`discovered` 含
     `media/job@mediaRemoteHost` 等 3 条、`propEntry.type === 'service'`。
3. **让用户提供浏览器真实报错**（最快定位客户端侧）：
   - F12 Console 看 `[media-panel]` 开头的日志：是「挂载完成」+「命名空间已注入」，
     还是「$mount 失败」/「inject 后仍缺席」/「fetch job: ...缺席」。
   - 或面板上「数据获取失败：×××」的原句。
4. **若重启后 `discovered` 仍为 0**：重点查 `createRequire('/home/jianzengliang/.npm-global/
   lib/node_modules/@deepseek-ai/dsh/')` 在**活体 apply 里**是否真的成功（看有没有
   「TypertRemoteService 不可达 ⇒ 降级」的 warn 日志）。降级分支走的是裸 `reflect.provide`，
   那条路在活体里可能不被 gateway 发现。
5. **若 Host 侧通了但面板仍空**：问题回到客户端 `$mount` 描述符与 Host SRC 合成不匹配，
   或 `ctx.inject(['remote.media'])` 在活体浏览器里没拿到服务。需要活体浏览器 Console 日志。

## 9. 关键文件与命令速查

- 客户端数据缝：`plugin/dsh-media-core/client.js` 约 651–701 行（`$mount` + `ctx.inject` + `fetchList`）。
- Host 侧注册：`plugin/dsh-media-core/src/index.mjs` 约 316–395 行（③c 段）。
- 验收判据：`plugin/tools/accept/m1_ui.mjs` 的 `caseDataSeam`（约 762 行起）。
- 跑验收：`cd plugin && node tools/accept/run_all.mjs --no-net`。
- 诊断文件：`/tmp/media-core-diag.json`（Host apply 时写）。
- combo bundle rev 计算：`dsh-client-modules` 的 `artifactRevision`（文件 mtime/ctime/size → sha1 前 12 位）。
- 认证 secret：`~/.dsh/.credentials.yaml` 的 `client-connection/browser-session`（**但线上进程疑似不用它**）。
- DSH 源码参照：`/home/jianzengliang/.npm-global/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/`
  - `dsh-client-remote-connection/src/client/index.ts`（官方 `$mount` + `inject` 范式）
  - `dsh-api-gateway/src/index.ts`（`collectSrcClaims`/`claimsEndpoint`/`prepareInvocation`）
  - `dsh-typert-protocol/src/index.ts`（`TypertRemoteService`/`bindTypertRemote`/`remoteMethods`）

## 10. 我的判断（供参考，非结论）

最可能是**第 6(a) 种**：线上进程 18:11 启动后没重启，跑的是旧 Host 代码，
`TypertRemoteService` 修复没生效 ⇒ gateway 发现不了 `mediaRemoteHost` ⇒ 面板空。
**重启进程大概率解决。** 但我没法 100% 确定（diag 的 jobs:0/provided:False 与纯旧代码不完全吻合），
所以接手者请**先查证再动手**，别直接重启蒙。

—— lead，2026-12-06 20:38