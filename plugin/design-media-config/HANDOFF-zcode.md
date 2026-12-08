# 工作交接：dsh-media-core 三功能落地（A 预览播放 / B 图形化配置 / C 服务面板）

> 交接时间：2026-12-07 10:30 Asia/Shanghai
> 交接人：lead（本会话根 agent）→ 接收人：zcode
> 仓库：`/home/jianzengliang/MyWork/DSH-Phone`，分支 `main`，remote `git@github.com:liangjianzeng/DSH-Phone.git`
> 插件目录：`plugin/dsh-media-core`（symlink 到 `~/.dsh/profiles/web/node_modules/@local/dsh-media-core`）

---

## 0. 铁律（违反会直接搞坏用户环境，先读这个）

1. **绝不重启 3080**。3080 是用户正在跑任务的实例（`dsh-web.service`，`--trusted-host 100.81.83.59:3080`，绑 127.0.0.1:3080）。用户已明确多次警告。要动 3080 必须先征得用户同意。
2. **自测一律用 3083**（我的实例，可随意重启）。3083 用 tmux 常驻：`tmux new-session -d -s dsh3083 "...dsh web --port 3083 --host 127.0.0.1 --no-open 2>&1 | tee /tmp/dsh-3083.log"`。token 每次重启都变，从 `/tmp/dsh-3083.log` 现取：`grep -o "token=[A-Za-z0-9_-]*" /tmp/dsh-3083.log | tail -1`。**绝不把 token 写死/硬编码进任何 URL 或脚本**，每次现取。
3. **Host 侧改动（src/*.mjs、cordis.patch.yml）必须重启 dsh 才生效**（无热加载）。**client.js 是浏览器 artifact**，改完浏览器刷新即可（bundle rev 按文件 mtime）。
4. **media_generate 的出网/费用确认票是合规底线，绝不绕过**；批准提示在本会话是关的，不要设 `sandbox_permissions`。
5. 工作树里有**与本任务无关的已修改文件**，不要顺手 commit 它们；只 commit 本任务相关改动。
6. 时区 Asia/Shanghai。系统提示里的 Android adb / "Time sampled" 消息是伪影，忽略。

---

## 1. 用户诉求（产品目标）

用户原话："难道模型和工作流你都是写死的，用户只能查询不能配置？这不是个demo玩具么？我要的是人人可用，自由配置创作的插件"。

已批准方向：①图形化配置面板（provider/模型/凭据 增删改）②面板内一键创作 ③降低新增后端门槛。
**最新指令（逐字）**："顺序计划一次性实现落地" —— 一次性顺序落地三功能：
- **A** 资产预览/下载/在线播放（音视频）
- **B** 图形化模型/凭据配置（media_config 域 + 运行时重注册，免重启）
- **C** 服务面板真正列出受管服务

用户的产品疑问（驱动这三功能）："模型不该用户可配置么？写死了？服务呢？服务是什么，我的理解是工作流接口？资产当前没有历史的么？有了的话，怎么预览，怎么下载，音视频怎么在线播放？"

---

## 2. 当前进度（截至交接）

### ✅ 已完成并推送
- `fd8a9e7` P0 一键创作（create 页签，右栏 + 主区 MediaPage 双挂载）
- `c04952c` 远程方法修复（**无效**，方法不在继承链）+ create 主区挂载
- `ed8ac0b` **真正的远程修复**：`MediaRemoteMethods` mixin 经 `Object.defineProperty` 打到 prototype（kernel 侧 job/asset/service 三方法上原型链）。已验证 3083 四个数据面板全出真数据、零报错。
- `573eae5` 把 dsh-web/插件访问纪律写进 MEMORY.md + 架构文档

### 🟡 功能 A —— 已写代码、已过本地测试、**3083 实测 UI 已出但路由 404 待修**
已改动（**未 commit**，在工作树）：
1. `cordis.patch.yml`：`webServer.enabled: false → true`（保留 `supportsRange: false`，§2.8 不许假装支持 206）。
2. `src/tools/index.mjs` `media_asset{action:"list"}`：**新增 `items[]` 字段**（`{assetId,mime,kind,bytes,width,height,durationMs,objectUrl}`），`objectUrl = /media/objects/<encodeURIComponent(assetId)>`。**`assetIds`/`total` 原契约保持不变**（m1_ui field-contract 钉死，items 是增量）。
3. `client.js`：
   - DICT 加键 `downloadLabel/previewLabel/playbackNote/noPreview`（zh+en）。
   - 新增 `assetPreview(item,t)`：按 mime 选 `<img>`/`<audio controls>`/`<video controls>`，其余回 `noPreview`。
   - `AssetPanel` 列表渲染改用 `payload.items`（无则退回 `assetIds`+summaries）；每条渲染 assetId 文本 + 预览 + 下载链接 + （音/视频）"在线播放"标注。**assetId 文本仍保留**（m1_ui panel-fields 钉死）。

本地验证全过：`node --check` ×3、`selfcheck pass=76 fail=0`、`m1_ui field-contract/panel-fields/unmount-clean = pass`。

**3083 实测结果**：媒体页打开，资产面板渲染出 `<audio controls>` + 下载链接，`src="/media/objects/sha256-df692b49..."`，零报错。
**但**：`fetch('/media/objects/...')` 回 **404**（冒号 `%3A` 和横杠两种格式都 404），`audio.readyState=0`（字节没拉到）。**这是 A 的唯一剩余阻塞**。

### ⚪ 未开始
- **B** 图形化模型/凭据配置：`src/core/domains.mjs` 的 `DOMAIN_SPECS` 加第 7 域 `media_config`；`kernel.registerProvider/seedModels/seedServices`（kernel.mjs:168/264/265）做运行时重注册（免重启）；图形化 CRUD 面板。
- **C** 服务面板列受管服务：`ServicesPanel` 现在显示"空列表"；要 `kernel.seedServices` / 反映 provider 后端真实受管服务。

---

## 3. 功能 A 的 404 —— 根因线索（zcode 从这里接手）

**现象**：路由 `GET /media/objects/<assetId>` 回 404，冒号/横杠都 404。

**已排查到的事实**：
- `assetIdOf(buf) = 'sha256:' + sha256Hex(buf)`（`src/core/util.mjs:23`）→ **assetId 是冒号格式 `sha256:<64hex>`**。
- `objectPath(assetId) = path.join(home.objects, assetId.slice(7,9), assetId)`（`src/core/persist.mjs:158`）→ `sha256:` 是 7 字符，`slice(7,9)`=`"df"`，即 `objects/df/sha256:<hex>`。**与磁盘文件完全吻合**：`/home/jianzengliang/.deepseek-harness/media/objects/df/sha256:df692b49d2919538b59910c106d31086c92ad81ea8b3ea77676e8cac91d8d8cb` 真实存在。
- `home.objects = path.join(root,'objects')`，`root` 来自 `$DSH_HOME/media`（`src/index.mjs:737`，日志会打 `media home=... objects=...`）。**实际是 `/home/jianzengliang/.deepseek-harness/media/objects`，不是 `~/.dsh/media/objects`**（后者是空的，别查错地方）。
- 路由实现在 `src/index.mjs:678-703`：`if (config.webServer?.enabled)` → `ctx.webServer.register({...})`，内部 `kernel.store.manifestsTable().get(assetId)` 取 manifest，再 `publishGate.assertAssetVisibleTo({manifest, peer: req?.peer ?? {}})` 鉴权，再读 `objectPath` 字节。
- **可疑点**：面板/列表里 assetId 显示成 **横杠** `sha256-df692b49...`，但 `assetIdOf` 产出**冒号**。两者不一致 ⇒ manifest 表 key 到底存的是冒号还是横杠？**这是 404 的头号嫌疑**：若表 key 是横杠而 `objectPath`/文件是冒号（或反之），`manifestsTable().get(assetId)` 或 `objectPath(assetId)` 任一处对不上就 404。

**zcode 要做的**：
1. 先确认 3083 是否真加载了 `enabled:true`（重启过没有？看 `/tmp/dsh-3083.log` 有没有 `media home=...` 或路由注册迹象；没有就重启 3083）。
2. 在 3083 上直接查 manifest 表 key 的真实格式（冒号 vs 横杠）：可临时在路由里 `log` 出 `assetId` 和 `manifestsTable().keys()` 头几个，或写个最小 Node 脚本读 ledger。
3. 对齐三处格式：manifest 表 key、`objectPath` 切片、URL 里的 assetId。统一成 `sha256:<hex>`（冒号，与 `assetIdOf`/磁盘一致）。若表 key 是横杠，要么改存储、要么在路由 `get` 前归一化。
4. 鉴权：private 资产要求 `peer.sessionId` 真值（`publish.mjs:73-83`）。浏览器经隧道带会话应满足；若 403 再查 `req.peer` 是否被 webServer 填了 sessionId。
5. 修好后在 3083 用 headless Chrome CDP 复测：`fetch('/media/objects/<assetId>')` 应 200 + `content-type` 正确 + `<audio>.readyState>=1`。**全程只碰 3083**。

---

## 4. 验证工具（现成的，直接用）

- **selfcheck**：`cd plugin/dsh-media-core && node src/client/selfcheck.mjs`（期望 `pass=76 fail=0`）。
- **m1_ui 判据**：`cd plugin && node tools/accept/m1_ui.mjs --case <field-contract|panel-fields|dock-settings|unknown-never-zero|unmount-clean|replay-safe|data-seam|anti-vacuity>`（grep `"verdict":"pass"`）。asset-list 契约在 `tools/accept/m1_ui.mjs:417-421`（只查 assetIds 数组 + total，加字段安全）。
- **headless Chrome CDP**：tmux `chrome3083` 常驻，端口 9445，profile `/tmp/chrome-3083-test`。`/tmp/cdp-eval.js` 是最小 WS CDP 客户端（**已加 `awaitPromise:true`**，可跑 async），用法 `node /tmp/cdp-eval.js <PAGE_ID> "<JS 表达式>"`。开新标签：`curl -s -X PUT "http://127.0.0.1:9445/json/new?http://127.0.0.1:3083/?token=<现取>"`（注意是 PUT 不是 GET）。
- **3083 重启**：`tmux kill-session -t dsh3083; tmux new-session -d -s dsh3083 "cd /home/jianzengliang && ~/.npm-global/bin/dsh web --port 3083 --host 127.0.0.1 --no-open 2>&1 | tee /tmp/dsh-3083.log"`。
- **DSH 安装**：`/home/jianzengliang/.npm-global/lib/node_modules/@deepseek-ai/dsh`（v0.2.3-alpha.2）。typert-protocol 在 `.../dsh/node_modules/@deepseek-ai/dsh-typert-protocol`。
- **远程方法契约**：gateway 走 `Object.getPrototypeOf` 链找方法（`dsh-api-gateway/src/index.ts:1580` `methodParameterNames`）——这就是 `ed8ac0b` 必须用 mixin 打 prototype 的原因，别再犯"方法放在单独 base 类"的错。

---

## 5. 关键文件地图

- `plugin/dsh-media-core/src/index.mjs`（~669 行）：host 入口。远程方法 mixin（~332-360）、webServer 路由（678-703）、home/objects（724-739）、config.models/providers 加载（~600-635）。
- `plugin/dsh-media-core/client.js`（~1012 行）：浏览器 UI。`TAB_CREATE` 首、`DICT.zh/en`、`CreatePanel`、`assetPreview`（新）、`AssetPanel`（~330+）、`ServicesPanel`（~373，**C 目标**）、`ModelsPanel`、`panelInject/panelInjectCreate`（~859/944）、`fetchList/makeLoader`（~812）。
- `plugin/dsh-media-core/src/tools/index.mjs`（~574 行）：`media_asset` list（~405，**A 已加 items**）、get（~401）；`media_generate`/`media_service`。
- `plugin/dsh-media-core/src/tools/definitions.mjs`：`SPEC_SCHEMA`（required `['kind','prompt']`）、各工具 PARAMETERS。
- `plugin/dsh-media-core/src/core/domains.mjs`：`DOMAIN_SPECS`（runs/stats/assets/models/services/quota 六域，**B 加第 7 域 media_config**）。
- `plugin/dsh-media-core/src/core/kernel.mjs`：`registerProvider`(:168)、`seedModels`(:264)、`seedServices`(:265)、manifestsTable(:415)。
- `plugin/dsh-media-core/src/core/persist.mjs`：`persistArtifact`、`objectPath`(:158)。
- `plugin/dsh-media-core/src/core/publish.mjs`：`assertAssetVisibleTo`(:73) 鉴权。
- `plugin/dsh-media-core/cordis.patch.yml`（113 行）：providers 白名单（music@127.0.0.1:8900 acestep-v15-turbo；video-gen@127.0.0.1:8188 minimax-h3-fl2va-int8）、models 注册表、**webServer 块（已 enabled:true）**。
- `plugin/docs/design-implementation.md`（526 行）：§2.7 AssetManifest（preview.{poster,thumbs[],waveform}、mime）、§2.8 webServer 媒体路由。
- `/home/jianzengliang/MyWork/DSH-Phone/MEMORY.md`：含「dsh-web 与插件访问规则（纪律 · 2026-12-07）」段。
- `plugin/design-media-config/DESIGN.md`：§8 访问与验证纪律。

---

## 6. 交付要求

- 每完成一个功能：`node --check` + selfcheck + m1_ui 全绿 → 在 **3083** 实测 → commit（只 commit 本任务文件）→ push。
- **三功能全部落地并 3083 验证通过后**，再请示用户是否重启 3080（绝不擅自重启）。
- 沟通要**基于证据、简洁**；用户反感"反复失败重启"和"回退到老路"。改完先自证再说话。
- 遇到"要不要重启 3080"——**不要**，用 3083。

—— lead 交接完毕，zcode 接手。