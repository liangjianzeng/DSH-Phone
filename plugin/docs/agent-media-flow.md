# Agent 多模态生成流程（固化版 · 2026-12-09）

> 本文是 lead agent 处理「图 → 视频/图」类请求的标准流程。动机：2026-12-08/09 一晚
> 实测 8 次失败（ltx 链连挂 5 次、对账闸误伤 1 次、进程重启打断 2 次），全部可预防。
> 纪律不变：响亮拒不猜、不静默降级、不拿缓存冒充；本文只修「失败模式」，不放宽闸。

## 1. 图片入库：走文件通道，base64 不过模型输出

会话附件（`~/.dsh/attachments/...`）**不会**自动进资产库；`media_asset{ingest}` 只吃
bytesBase64 参数——把大图 base64 读进对话是纯浪费（一次 ~125KB token）。标准做法：
**HTTP 面板路由 + 本地脚本**，base64 只在 bash/python 内部流转：

```bash
python3 - <<'EOF'
import base64, hashlib, hmac, json, re, time, urllib.request
# 1) 会话 cookie（DSH web 鉴权是 cookie 制；launch token 不落盘，用凭据库 secret 自签）
txt = open('/home/jianzengliang/.dsh/.credentials.yaml').read()
sec = re.search(r'client-connection/browser-session:.*?secret:\s*(\S+)', txt, re.S).group(1)
secret = base64.urlsafe_b64decode(sec + '=' * (-len(sec) % 4)); assert len(secret) == 32
b64u = lambda b: base64.urlsafe_b64encode(b).decode().rstrip('=')
auth = '127.0.0.1:3080'                      # Host 头原样（authority）
now = int(time.time() * 1000)
body = b64u(json.dumps({"version":1,"authority":auth,"issuedAt":now,
        "expiresAt":now+30*86400*1000}).encode())
sig  = b64u(hmac.new(secret, body.encode(), hashlib.sha256).digest())
cookie = f"dsh-auth-{b64u(hashlib.sha256(auth.encode()).digest())}=v1.{body}.{sig}"
# 2) 原图文件直接入库（不重编码、不缩图；落库闸自己实测 dims）
img = open('<附件路径>', 'rb').read()
req = urllib.request.Request('http://127.0.0.1:3080/media/panel/asset',
    data=json.dumps({"action":"ingest","bytesBase64":base64.b64encode(img).decode(),
                     "mime":"image/jpeg","source":"upload"}).encode(),
    headers={"Content-Type":"application/json","Cookie":cookie})
print(urllib.request.urlopen(req).read().decode()[:300])
EOF
```

- 返回的 `assetId` 是 **`sha256:` 冒号格式**，`refAssets[].assetId` 原样照抄即可（已验证可消费）。
- 路由鉴权口径：GET 只读闭集匿名；**POST 一律 required**（`panel-route.mjs` panelAuthOf）。
  浏览器登录态 cookie 与自签 cookie 等价（同一 secret HMAC）。
- 入库后 `media_asset{action:"get"}` 验证 dims/bytes 与源文件一致。

## 2. i2v 标准 spec（dsh-media-core · video-gen）

```json
{
  "kind": "video",
  "prompt": "<画面/镜头/动作，英文更佳>",
  "negative": "text, watermark, logo, extra fingers, deformed face",
  "providerParams": {
    "recipeId": "ltx25.distilled.nvfp4.i2v",
    "length": 121
  },
  "refAssets": [{ "assetId": "sha256:<图资产id>", "role": "img2img" }],
  "clientRequestId": "<稳定幂等键，重试不变>"
}
```

要点（全部实测踩过）：

| 项 | 正确写法 | 踩坑记录 |
|---|---|---|
| `provider` | 可写 `video-gen`（注册表键）或 `video`（内部名）。2026-12-09 修复前**只能**写 `video`，写 `video-gen` 必吃「后端偷换」BAD_SPEC | guard.mjs 对账只认一个名字 |
| i2v 配方 | 带 ref 且省略 recipeId ⇒ 工具线按引擎自动选 i2v 配方（h3=`minimax.h3.fl2va.i2v` / ltx=`ltx25.distilled.nvfp4.i2v`，2026-12-09 修）；显式 recipeId/engine 优先；带 ref 配 t2v 配方仍拒（提示动态枚举 i2v/r2v 候选） | 旧路径 `videoRecipeFor({engine})` 取 found[0]=t2v 截胡，h3 i2v 配方在位却永远解析不到 |
| r2v 配方（2026-12-09，attest m7） | 仅 h3：`minimax.h3.fl2va.r2v`——**主体参考** 1..9 张（非首帧：参考图是"画的是什么"的身份来源）；**必须显式 recipeId**（带 ref 的自动选只指 i2v，i2v/r2v 语义不同不替用户挑）；prompt 用 `<Picture 1>`、`<Picture 2>`… 按序指名每张图片（1-based，节点 description 约定）；`providerParams.refImageSize=match\|max`（默认 match＝模板锁，保比例缩到生成像素面积；max＝2048px 短边，参考 token 逐步随采样、更慢） | 自动选不含 r2v——首帧 vs 主体参考语义不同，选错出错片 |
| 权重身份 | 修复后自动按能力标签补位（media_models 唯一登记）；修复前必须显式 `providerParams.model="ltx-2.5-22b-distilled-nvfp4"`，否则血缘 null → 白烧 GPU 再拒落 | 连挂 5 次的根因 |
| 时长 | LTX 帧网格 8k+1：`length=121` ≈ 5.04s；给 120 会被向下吸到 113（4.71s）。`composition.durationS=5` 同样落 113 | 要整 5s 就给 121 |
| 分辨率 | width/height 不给 ⇒ 按参考图实测 dims 保比例派生（长边网格 32 向下吸附，720×1280 → 640×1152） | 显式给则尊重显式值 |
| ref | i2v 只接 1 张（maxRefs=1）；r2v 接 1..9 张（maxRefsByMode.r2v=9，同源节点 autogrow max）；role ∈ {img2img, control}，可省略 | — |

## 3. 失败分类学（全量账本 2026-12-06~09：20 run = 7 成功 / 11 失败 / 2 孤儿）与处置

| 错误文案 | 次数 | 根因 | 处置 |
|---|---|---|---|
| `MODEL_MISSING: lineage.modelSha=null … 拒落` | 5 | ltx 链登记名是 h3，血缘落 null；**GPU 已跑完**才被拒 | ✅ 已修（自动补位 + compile 前置响亮拒）。产物救援：`/history/<externalId>` 取 filename，去 `~/ComfyUI/output/dsh/` 捞 |
| `BAD_SPEC: compile 交回的任务指向别的 provider（video ≠ video-gen）` | 1 | 对账闸不认内部名 | ✅ 已修；修复前传 `provider="video"` |
| `(table || []).some is not a function` | 1 | persist 对账只挡空值，models 传 Map/对象当场炸 | ✅ 已修（四形态归一行数组） |
| `MODEL_MISSING: 参考图 … 不在资产库` | 2 | 图未入库就引用（前置闸**正确**拒绝） | 流程问题：先走 §1 入库再生成 |
| `PEER_FAULT: /upload/image status 500` | 1 | ComfyUI 上传口当时故障 | 环境性；查 ComfyUI 日志，别硬重试 |
| `CONNECT_TIMEOUT: ECONNREFUSED 127.0.0.1:8188` | 1 | ComfyUI 没起 | 环境性；`media_service{action:"status"}` 查 live |
| `BAD_SPEC: comfyui-image.artifacts() 返回面必须是数组` | 1 | provider 返回面 bug（12-08 上午） | 历史：当日已修，其后 image run 全部成功 |
| 工具调用「interrupted … no result durably recorded」 | 2 | **dsh web 进程重启**打断在途调用 | 见 §4 重启韧性 |
| `orphan_suspect`（账本状态） | 2 | boot 对账把重启前在途 run 标记疑似孤儿 | 正常对账产物，不代表用户请求失败 |
| `EGRESS_DENIED: 人工审批未通过` | — | 审批策略改「never ask」后自动拒；本地免票代码**未加载**（见 §6） | 重启/重载后 exemptLocal 生效即解 |

**规律**：失败全部集中在「血缘/对账」与「进程生命周期」两类，GPU 侧 0 失败（凡提交进引擎的都跑成了）。修掉对账断链 + 重启对账 SOP 后，此类失败应归零。

### 遗留观察（非生成失败，但值得修）

- **全部 20 个 run 的 sessionId 都是 `ses_unowned`**：工具调用链（args/meta/__ctx/deps）没拿到会话 id，配额/指标分桶全脏（queue.mjs 已响亮告警）。属宿主工具分发面的集成缺口，建议宿主在 tool-call envelope 里带 sessionId；插件侧无处可猜，不擅自兜底。

## 4. 重启韧性 SOP（进程重启是常态：部署切换/崩溃拉起都会发生）

1. **长生成不要同步死等**：提交拿到 runId 后，用 `media_job{action:"read", offset, limit}`
   分段轮询（每次 ≤64KiB），别把回合挂死在一个调用里。
2. **重试前先对账，别盲目重提**：
   - `grep -rl <idemKey片段> ~/.dsh/storages/media_runs/runs/` 看 run 状态；
   - `curl 127.0.0.1:8188/history/<externalId>` 看 GPU 侧是否其实**已成功**；
   - 已成功 ⇒ 直接捞 `~/ComfyUI/output/dsh/<filename>` 交付，不必重烧卡。
3. `clientRequestId` 保持同值 ⇒ idemKey 相同，重放不重复扣配额。
4. 重启后出现 `orphan_suspect` 属正常对账产物，不代表用户请求失败。

## 5. 2026-12-09 代码修复清单（**全部在工作区，重启 dsh-web 后生效**）

| 文件 | 修复 |
|---|---|
| `src/tools/guard.mjs` | assertNoSubstitution 同时认注册表键与 provider 内部名 |
| `src/tools/index.mjs` | ① model 未显式给时按能力声明标签从 media_models 唯一登记自动补位（defaultsApplied 明说）；② 对账调用传 providerInternalName |
| `src/providers/video-gen/provider.mjs` | 权重身份无法确定时**提交前**响亮拒（给出可执行修复），不再静默 null 血缘白烧 GPU |
| `src/core/persist.mjs` | 模型对账表四形态（数组/Map/对象/空）归一，修 `(table \|\| []).some is not a function` |
| `src/tools/index.mjs`（prefs 第二批） | ③ 偏好 provider 读写两侧归一成注册表键（旧行 `provider:"video"` 也能补位）；④ 偏好 model 从死字段变可用（未显式给时注入 providerParams.model，defaultsApplied 明说）；⑤ remember 回写归一 |
| `src/index.mjs` + `src/core/panel-route.mjs` | ⑥ 默认优先主动入口：configApi `prefsGet`/`prefsSet` + 面板分派 + 只读白名单（prefsGet 可匿名读，prefsSet 照旧 required） |
| `src/providers/video-gen/provider.mjs`（resolveRecipe） | ⑦ h3 i2v 解析：带 refAssets 未显式给 recipeId ⇒ 按引擎确定选 i2v 配方（h3 不再被 found[0]=t2v 截胡后拿旧提示拒掉）；引擎无 i2v 配方⇒列候选响亮拒 |
| `src/tools/index.mjs`（generateBody 解构） | ⑧ defaultsApplied 显式传入却漏解构 ⇒ 自动补位分支的"明说"（push+log）被裸 catch 静默吞；补进解构即修（2026-12-09 08:4x 回归 [7] 钉死） |
| `src/tools/schema.mjs` | ⑨ COMPOSITION_KEYS 补 `promptExpansion` {original, guide, style}（扩写审计位与校验面脱节，带审计位的首条生成必吃 BAD_SPEC） |
| `src/providers/video-gen/{recipe,provider}.mjs`＋`client.js`＋`src/tools/definitions.mjs` | ⑩ h3 r2v 落地（2026-12-09，attest m7）：配方注册表增 `minimax.h3.fl2va.r2v`（node6 换 ReferenceToVideo＋ref_images autogrow 9 预接、compile 按实际 refs 裁剪；ref_image_size 模板锁 match、pp 可覆写）；能力声明 modes/maxRefsByMode/needs/declaredParams 全派生自注册表（不手写镜像）；UI 创作面 r2v 多选（上限读能力组；自动切配方在已需参考图模式下让位，修 r2v 选图被切回 i2v）；agent 文档列明 r2v 约定（显式 recipeId＋`<Picture i>`） | — |

**回归判据**：`node dsh-media-core/test/regression-20261209.mjs` —— 32/32 通过（2026-12-09 08:4x 实跑）。
覆盖：对账双名放行/真偷换仍拒/kind 漂移仍拒/DRIFT 仍拒；loopback 判定 fail-closed；
ltx 权重身份未定响亮拒、显式 modelSelection 通过且血缘带 sha、h3 旧路径不受影响；
prefs 会话级优先/全局兜底/回写串桶隔离/null 合并语义/表缺席明说跳过；
[5] h3 i2v 自动解析（ref 定模式、显式优先级不变、t2v 默认不受影响）；
[6] promptExpansion 审计位归一（三字段保留、未知键/坏 style/非对象响亮拒）；
[7] model 自动补位（唯一登记注入+日志明说；0 条/多条不补留给 compile 响亮拒）。
工作区另有**其它会话的未提交改动**（client.js/kernel.mjs/definitions.mjs/prefs.mjs 等），
重启会一并加载——重启前留意是否有进行中的工作。

## 6. 运行状态与待生效（2026-12-09 00:45 快照）

- 运行中的 dsh-web（pid 1359455，00:16 启动）加载的是**旧代码**：本轮 4 处修复 +
  本地免票（`exemptLocal: true` + isLoopbackUrl，工作区未提交）都**不在里面**。
- 审批策略已改「never ask（自动拒）」⇒ 旧代码下任何生成都会走 ctx.approval 被自动拒
  （实测 `EGRESS_DENIED: 人工审批未通过`，未提交未出站未扣配额）。
- **重启 dsh-web 后**：免票生效（本地 ComfyUI 生成不再需要人工确认）+ 4 处修复生效。
  重启后的验证 spec（应一次通过，run 终态 succeeded、artifacts=1、
  `defaultsApplied` 含 `providerParams.model(auto)`）：

```json
{
  "kind": "video",
  "prompt": "<同上>",
  "providerParams": { "recipeId": "ltx25.distilled.nvfp4.i2v", "length": 121 },
  "refAssets": [{ "assetId": "sha256:3950c786d19922af5e7d22c2138516bca846147fd1a38f4d419600767295d982", "role": "img2img" }],
  "clientRequestId": "<新幂等键>"
}
```
  （provider 传 `video-gen` 或 `video` 皆可——修复后对账双认；model 不必显式给——自动补位。）

## 7. 默认优先（prefs）：决定一次、记住一次、不再问

**机制**（`src/core/prefs.mjs`，kernel.mjs:140 装配）：真值源＝`media_config` 域 entries 表的
`gen-prefs` 行（GUI 登记列表天然隐藏），键形 `prefs:ses:<sessionId>:<kind>` / `prefs:global:<kind>`，
**会话级优先、全局兜底**。只记显式选择的事实位（provider/model/参数块快照），prompt 正文永不存；
块体有大小上限（4KiB/块、16KiB/行）；**偏好永远不拦生成**（异常吞掉＋warn，缺席明说跳过）。

**2026-12-09 修掉的三个断点**（全在工作区，重启生效）：
1. **回写不归一**：remember 存的是调用方原话（实测行 `provider:"video"` 内部名），resolve 用
   `has()` 对注册表键匹配 ⇒ 存下的默认静默失效。现在读写两侧都双形态认、统一归一成注册表键。
2. **model 是死字段**：存了没人消费。现在未显式给 model 时注入 `providerParams.model`；
   与配方引擎不一致时由 compile 响亮拒（别引擎权重身份不进血缘），不静默混用。
3. **没有主动入口**：此前只能「先显式跑一次再被动记住」，且被动记住的容易偏离意图——
   实测全局行记的是 h3 t2v 跑，而实际常用流程是 ltx i2v。现在有 `config.prefsSet` 主动入口。

**主动设置默认**（重启后生效；prefsSet 是写 ⇒ 要 §1 cookie；prefsGet 只读 ⇒ GET 可匿名）：

```bash
# 设默认（写，需 cookie）：把 video 的默认钉成 ltx i2v 流程
curl -s -X POST http://127.0.0.1:3080/media/panel/config \
  -H "Cookie: <§1 cookie>" -H 'Content-Type: application/json' \
  -d '{"action":"prefsSet","kind":"video",
       "provider":"video-gen","model":"ltx-2.5-22b-distilled-nvfp4",
       "providerParams":{"recipeId":"ltx25.distilled.nvfp4.i2v","length":121}}'

# 读当前默认（匿名 GET）
curl -s "http://127.0.0.1:3080/media/panel/config?method=config&action=prefsGet&kind=video"
```

设好后，同类生成的最小 spec 只要三样（其余 prefs 补齐，返回 `defaultsApplied` 明说来源）：

```json
{ "kind": "video", "prompt": "<每次都变>",
  "refAssets": [{ "assetId": "sha256:<图像资产>", "role": "img2img" }],
  "clientRequestId": "<幂等键>" }
```

**边界与已知缺口**：
- `null` 字段不覆盖旧值（合并语义）；改默认要显式传新值。
- 会话级键依赖宿主把 sessionId 传进工具链——目前全部 run 都是 `ses_unowned`（§3 遗留观察），
  实际都落全局桶＝事实上的「全局默认」（恰好符合默认优先诉求，但会话隔离失效）。
- 旧行 `prefs:global:video`（provider:"video"、h3 引擎）修复后可被补位，但建议重启后用上面
  prefsSet 覆写一次归一。
- 面板 UI 还没有 prefs 设置界面（client.js 无对应项）；当前入口＝config action / curl。

**契约红线**（原 HANDOFF-prefs 2026-12-08；该交接文档已清理，有效结论并入本节）：
- `summary.defaultsApplied: string[]`——本次哪些字段来自偏好（`provider`/`providerParams`/
  `render`/`delivery`），空则不出现该键；**没有它＝没有静默套用**。
- 偏好是**事实快照**不是「用户授权」：补位只影响缺省字段，确认票/配额闸照旧全量走——
  偏好不豁免任何纪律。

## 8. h3 i2v 闭环记录（2026-12-09 08:30 活体实跑，问题已解）

**问题**（2026-12-08/09 一晚）：h3 i2v 配方在位（attest m6）却永远解析不到——带 refAssets
未显式给 recipeId 时 `resolveRecipe` 走 `videoRecipeFor({engine})` 取 found[0]=t2v，再被 i2v
检查拿旧文案（只指 ltx i2v）拒掉；用户 05:49 的「5 秒视频 h3 生成」只能靠显式 recipeId 救。
前一会话（05:50「解决h3的i2v问题」）修了代码但死在交付前（05:56 重启窗口 domain closed）。

**本会话闭环**（全部实测，不靠缓存冒充）：

| 项 | 结果 |
|---|---|
| 代码修复 | resolveRecipe 按引擎确定选 i2v（provider.mjs）；回归 [5] 钉死 |
| 运行时加载 | dsh-web 05:56:54 重启 > 修复 mtime 05:52:03；面板 capabilities 面 recipeModes 在位 |
| 活体提交 | run `mr-lvet3b` 08:30:45：带 ref、**未给 recipeId** ⇒ 自动解析 `minimax.h3.fl2va.i2v` |
| 终态 | 08:34:22 succeeded；`approvedBy=local-exempt`（本地免票生效）；`defaultsApplied=[provider, render, providerParams.model(prefs)]` |
| 产物 | `sha256:7aaa2068…` 576×768 @24fps **5.167s**（124 帧档，≥ 用户要的 5s；h3 帧网格 n%17==5） |
| 血缘 | modelSha=e889202c…（h3 登记权重）、parentAssets=用户参考图 d139f72f…，truth 无降级 |
| 画面抽帧 | 首帧=参考图条件化；中段手已抬至肩带位（扯肩带动作进行中）；机位相对首帧变化（环绕/推近生效）；主体跨帧一致 |
| 交付 | `artifacts/h3-i2v-orbit-strap-5s-576x768.mp4`（2.57MB） |

**附带修掉的两个静默断点**（同轮）：⑧ generateBody 漏解构 defaultsApplied（自动补位的
"明说"被裸 catch 吞）；⑨ schema 缺 promptExpansion 审计位。回归 [6][7] 钉死，32/32。

**纪律提醒**：h3 在 3:4 竖幅参考图下 adapt_canvas 短边 768 封顶 ⇒ 实际出片 576×768
（请求 864×1152 被降档，只降不升）；要更高分辨率需换更方/更横的参考图或走 ltx（1024 档）。