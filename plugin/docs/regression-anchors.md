# 回归锚点清单（W0 交付物①）

> 2026-12-09 立（W0 施工子智能体 w0-gate）。上游：`docs/plan-scene-construction.md` §0.4（回归锚点六族）＋§0.6（回归闸＋红登记册 G2）；`docs/failure-analysis-avoidance.md` §2（L2 主死因／G2）。
> **快照声明**：本清单生成于 2026-12-09 18:23+08:00，对象 `dsh-media-core/client.js`（mtime 17:47:55，git 基线 0285c18＋并行施工未提交改动）。client.js 正被并行工作包改动，**行号随施工漂移——机检一律以 grep 命令为准，行号只是快照参考**。重新生成方法见 §9。
> 配套：基线截图脚本 `tools/regression-baseline.mjs`（§7）；红登记册 `docs/regression-anchors/red-register.md`＋场景功能门 `tools/scene_gate.mjs`（§8）。

## 0. 机检纪律（三级＋红处置）

锚点＝client.js 的 DOM 属性契约。纪律：**只增不改**（client.js 列表工具注释原话「全部控件带 data-media-list-* 锚点（只增不改）」）；删改既有锚点＝破锚＝红。

- **A 级·源码 grep（逐条）**：§1 表每行自带机检命令（`grep -n "'<锚点>'" dsh-media-core/client.js`，预期 ≥1 命中；0 命中＝锚点破⇒红）。
- **B 级·全族扫描（一条命令）**：本文档表格＝期望在册集合，与 client.js 现值 diff——新增＝additive（合规，同步更新本文档），消失＝破锚（红）。命令见 §1.10。
- **C 级·运行时无头 CDP**：活体实例上 `document.querySelectorAll('[<锚点>]')` 计数＋`[data-media-panel="<页签>"]` 出形；由 `tools/regression-baseline.mjs` 承载（§7），判据含 DESIGN.md §8.2 的 `[data-media-page]`/`[data-media-create-kind]` 出现＋innerText 无「Remote marker has no prototype method」。
- **红处置**：任何一级破 ⇒ 登 `docs/regression-anchors/red-register.md`（id/首红时间/责任人/期限/状态），**48h 内点名(named)或闭环(closed)**；`tools/scene_gate.mjs` 每次机检本登记册，open 超期 ⇒ 门红（G2，X-Theater V12 红 10 天无人管的直接对策）。

## 1. 锚点总表（client.js `data-media-*` 全量，121 条，按族）

### 1.1 shell——页面骨架／宿主判据／全局控件

页面级宿主：`data-media-page`（主区域媒体页，值 `studio`）、`data-media-nav-icon`（左栏入口图标，值＝LEFT_PANEL_ID）、`data-media-dock`（composer dock 轻控件）、`data-media-back`/`data-media-section-head`/`data-media-section-caret`（返回与分区折叠）、`data-media-tab-title`（页签标题）、`data-media-loading`/`data-media-error`/`data-media-refresh`（加载/错误/刷新态）、`data-media-panel`（五面板根，值＝页签 id，§2）、`data-media-label-miss`（词表 miss 漂移可见锚，W10 族）。

| 锚点 | 代码行号（快照） | 机检命令 |
|---|---|---|
| `data-media-back` | 3069 | `grep -n "'data-media-back'" dsh-media-core/client.js` |
| `data-media-dock` | 2990 | `grep -n "'data-media-dock'" dsh-media-core/client.js` |
| `data-media-error` | 2524 | `grep -n "'data-media-error'" dsh-media-core/client.js` |
| `data-media-label-miss` | 148 | `grep -n "'data-media-label-miss'" dsh-media-core/client.js` |
| `data-media-loading` | 2533 | `grep -n "'data-media-loading'" dsh-media-core/client.js` |
| `data-media-nav-icon` | 3031 | `grep -n "'data-media-nav-icon'" dsh-media-core/client.js` |
| `data-media-page` | 3062 | `grep -n "'data-media-page'" dsh-media-core/client.js` |
| `data-media-panel` | 1091, 1222, 1401, 1472, 2122 | `grep -n "'data-media-panel'" dsh-media-core/client.js` |
| `data-media-refresh` | 1034 | `grep -n "'data-media-refresh'" dsh-media-core/client.js` |
| `data-media-section-caret` | 3080 | `grep -n "'data-media-section-caret'" dsh-media-core/client.js` |
| `data-media-section-head` | 3078 | `grep -n "'data-media-section-head'" dsh-media-core/client.js` |
| `data-media-tab-title` | 2558 | `grep -n "'data-media-tab-title'" dsh-media-core/client.js` |

### 1.2 create——标准创作表单元件（回归锚点核心族）

标准创作面全控件：类型 `data-media-create-kind`、供应商/模型 `-provider`/`-model`、提示词 `-prompt`（＋`-prompt-count`）、负面 `-negative`、模式段 `-mode-seg`/`-mode`（用户自选 selMode 保留——场景派生只作用分镜行，plan W5②）、配方段 `-recipe-seg`/`-recipe`、参考图族 `-ref*`（grid/none/tile/upload/camera/armed/ok/error/reset/refresh）、分辨率族 `-resolution`/`-res-*`（preset/width/height/quality/chip/derived/auto-hint/unsupported）、能力探测态 `-caps-*`（error/empty/offline）、时长/帧率/帧数 `-duration`/`-dur-chip`/`-fps-chip`/`-frames`、人声 `-vocal-chip`、变体/seed `-variants`/`-seed`/`-seed-random`、提交 `-submit`＋预算 `-estimate`、动态 provider 参数 `-pparam`/`-pparam-more`。
死控件禁回潮（src/client/selfcheck.mjs 断言缺席）：`data-media-create-quality`/`-aspect`/`-shots` 不得出现。

| 锚点 | 代码行号（快照） | 机检命令 |
|---|---|---|
| `data-media-create-caps-empty` | 2278 | `grep -n "'data-media-create-caps-empty'" dsh-media-core/client.js` |
| `data-media-create-caps-error` | 2276 | `grep -n "'data-media-create-caps-error'" dsh-media-core/client.js` |
| `data-media-create-caps-offline` | 2280 | `grep -n "'data-media-create-caps-offline'" dsh-media-core/client.js` |
| `data-media-create-dur-chip` | 2392, 2429 | `grep -n "'data-media-create-dur-chip'" dsh-media-core/client.js` |
| `data-media-create-duration` | 2385 | `grep -n "'data-media-create-duration'" dsh-media-core/client.js` |
| `data-media-create-estimate` | 2466 | `grep -n "'data-media-create-estimate'" dsh-media-core/client.js` |
| `data-media-create-fps-chip` | 2403 | `grep -n "'data-media-create-fps-chip'" dsh-media-core/client.js` |
| `data-media-create-frames` | 2409 | `grep -n "'data-media-create-frames'" dsh-media-core/client.js` |
| `data-media-create-kind` | 2129 | `grep -n "'data-media-create-kind'" dsh-media-core/client.js` |
| `data-media-create-mode` | 2295, 2299 | `grep -n "'data-media-create-mode'" dsh-media-core/client.js` |
| `data-media-create-mode-seg` | 2298 | `grep -n "'data-media-create-mode-seg'" dsh-media-core/client.js` |
| `data-media-create-model` | 2149 | `grep -n "'data-media-create-model'" dsh-media-core/client.js` |
| `data-media-create-negative` | 2290 | `grep -n "'data-media-create-negative'" dsh-media-core/client.js` |
| `data-media-create-pparam` | 1985, 1999 | `grep -n "'data-media-create-pparam'" dsh-media-core/client.js` |
| `data-media-create-pparam-more` | 2167 | `grep -n "'data-media-create-pparam-more'" dsh-media-core/client.js` |
| `data-media-create-prompt` | 2285 | `grep -n "'data-media-create-prompt'" dsh-media-core/client.js` |
| `data-media-create-prompt-count` | 2286 | `grep -n "'data-media-create-prompt-count'" dsh-media-core/client.js` |
| `data-media-create-provider` | 2139 | `grep -n "'data-media-create-provider'" dsh-media-core/client.js` |
| `data-media-create-recipe` | 2302 | `grep -n "'data-media-create-recipe'" dsh-media-core/client.js` |
| `data-media-create-recipe-seg` | 2301 | `grep -n "'data-media-create-recipe-seg'" dsh-media-core/client.js` |
| `data-media-create-ref` | 2306 | `grep -n "'data-media-create-ref'" dsh-media-core/client.js` |
| `data-media-create-ref-armed` | 2344 | `grep -n "'data-media-create-ref-armed'" dsh-media-core/client.js` |
| `data-media-create-ref-armed-cancel` | 2346 | `grep -n "'data-media-create-ref-armed-cancel'" dsh-media-core/client.js` |
| `data-media-create-ref-camera` | 2343 | `grep -n "'data-media-create-ref-camera'" dsh-media-core/client.js` |
| `data-media-create-ref-error` | 2352 | `grep -n "'data-media-create-ref-error'" dsh-media-core/client.js` |
| `data-media-create-ref-grid` | 2313 | `grep -n "'data-media-create-ref-grid'" dsh-media-core/client.js` |
| `data-media-create-ref-none` | 2314 | `grep -n "'data-media-create-ref-none'" dsh-media-core/client.js` |
| `data-media-create-ref-ok` | 2365 | `grep -n "'data-media-create-ref-ok'" dsh-media-core/client.js` |
| `data-media-create-ref-refresh` | 2348 | `grep -n "'data-media-create-ref-refresh'" dsh-media-core/client.js` |
| `data-media-create-ref-reset` | 2347 | `grep -n "'data-media-create-ref-reset'" dsh-media-core/client.js` |
| `data-media-create-ref-tile` | 2316 | `grep -n "'data-media-create-ref-tile'" dsh-media-core/client.js` |
| `data-media-create-ref-upload` | 2333 | `grep -n "'data-media-create-ref-upload'" dsh-media-core/client.js` |
| `data-media-create-res-auto-hint` | 2258 | `grep -n "'data-media-create-res-auto-hint'" dsh-media-core/client.js` |
| `data-media-create-res-chip` | 2250, 2269 | `grep -n "'data-media-create-res-chip'" dsh-media-core/client.js` |
| `data-media-create-res-derived` | 2187 | `grep -n "'data-media-create-res-derived'" dsh-media-core/client.js` |
| `data-media-create-res-height` | 2229 | `grep -n "'data-media-create-res-height'" dsh-media-core/client.js` |
| `data-media-create-res-preset` | 2202 | `grep -n "'data-media-create-res-preset'" dsh-media-core/client.js` |
| `data-media-create-res-quality` | 2237, 2238 | `grep -n "'data-media-create-res-quality'" dsh-media-core/client.js` |
| `data-media-create-res-unsupported` | 2272 | `grep -n "'data-media-create-res-unsupported'" dsh-media-core/client.js` |
| `data-media-create-res-width` | 2218 | `grep -n "'data-media-create-res-width'" dsh-media-core/client.js` |
| `data-media-create-resolution` | 2178 | `grep -n "'data-media-create-resolution'" dsh-media-core/client.js` |
| `data-media-create-seed` | 2453 | `grep -n "'data-media-create-seed'" dsh-media-core/client.js` |
| `data-media-create-seed-random` | 2455 | `grep -n "'data-media-create-seed-random'" dsh-media-core/client.js` |
| `data-media-create-submit` | 2464 | `grep -n "'data-media-create-submit'" dsh-media-core/client.js` |
| `data-media-create-variants` | 2446 | `grep -n "'data-media-create-variants'" dsh-media-core/client.js` |
| `data-media-create-vocal-chip` | 2438 | `grep -n "'data-media-create-vocal-chip'" dsh-media-core/client.js` |

### 1.3 review——评审卡＋重试选择器

评审卡根 `data-media-review`（值 `media.review`）；重试选择器族 `data-media-retry-picker`/`-provider`/`-model`/`-confirm`/`-cancel`。评审卡 verbs 见 §4。

| 锚点 | 代码行号（快照） | 机检命令 |
|---|---|---|
| `data-media-retry-cancel` | 663 | `grep -n "'data-media-retry-cancel'" dsh-media-core/client.js` |
| `data-media-retry-confirm` | 662 | `grep -n "'data-media-retry-confirm'" dsh-media-core/client.js` |
| `data-media-retry-model` | 657, 660 | `grep -n "'data-media-retry-model'" dsh-media-core/client.js` |
| `data-media-retry-picker` | 647 | `grep -n "'data-media-retry-picker'" dsh-media-core/client.js` |
| `data-media-retry-provider` | 652, 655 | `grep -n "'data-media-retry-provider'" dsh-media-core/client.js` |
| `data-media-review` | 664 | `grep -n "'data-media-review'" dsh-media-core/client.js` |

### 1.4 assets——资产平铺视图＋两步删除＋灯箱

资产行 `data-media-asset`（值＝assetId）/`-title`/`-time`（createdAt 优先/updatedAt 兜底/都无显「时间未观测」）/`-copy`/`-download`；预览 `data-media-asset-preview`（image/audio/video 三值）；**两步删除**：`-asset-del`（容器）→`-del-btn`（第一步「删除」）→`-del-q`（确认问句）→`-del-confirm`（第二步确认）/`-del-cancel`（取消）/`-del-force`（强制）/`-del-note`（结果注记）；灯箱 `-lightbox`/`-lightbox-img`。

| 锚点 | 代码行号（快照） | 机检命令 |
|---|---|---|
| `data-media-asset` | 1280 | `grep -n "'data-media-asset'" dsh-media-core/client.js` |
| `data-media-asset-copy` | 1280 | `grep -n "'data-media-asset-copy'" dsh-media-core/client.js` |
| `data-media-asset-del` | 1302 | `grep -n "'data-media-asset-del'" dsh-media-core/client.js` |
| `data-media-asset-del-btn` | 1306 | `grep -n "'data-media-asset-del-btn'" dsh-media-core/client.js` |
| `data-media-asset-del-cancel` | 1308 | `grep -n "'data-media-asset-del-cancel'" dsh-media-core/client.js` |
| `data-media-asset-del-confirm` | 1305 | `grep -n "'data-media-asset-del-confirm'" dsh-media-core/client.js` |
| `data-media-asset-del-force` | 1313 | `grep -n "'data-media-asset-del-force'" dsh-media-core/client.js` |
| `data-media-asset-del-note` | 1315 | `grep -n "'data-media-asset-del-note'" dsh-media-core/client.js` |
| `data-media-asset-del-q` | 1303 | `grep -n "'data-media-asset-del-q'" dsh-media-core/client.js` |
| `data-media-asset-download` | 1298 | `grep -n "'data-media-asset-download'" dsh-media-core/client.js` |
| `data-media-asset-preview` | 1148, 1151, 1158 | `grep -n "'data-media-asset-preview'" dsh-media-core/client.js` |
| `data-media-asset-time` | 1284 | `grep -n "'data-media-asset-time'" dsh-media-core/client.js` |
| `data-media-asset-title` | 1277 | `grep -n "'data-media-asset-title'" dsh-media-core/client.js` |
| `data-media-lightbox` | 1230 | `grep -n "'data-media-lightbox'" dsh-media-core/client.js` |
| `data-media-lightbox-img` | 1231 | `grep -n "'data-media-lightbox-img'" dsh-media-core/client.js` |

### 1.5 list——四面板共用列表工具（queue/assets/services/models）

搜索 `-list-search`、排序 `-list-sort`、过滤 `-list-filter`、工具条 `-list-toolbar`、分页器 `-list-pager`＋`-list-prev`/`-list-next`、空态 `-list-empty`。**10 条/页**（client.js `LIST_PAGE_SIZE=10`，快照行 877）；排序 `timeDesc`＝`rowTime` 倒序（createdAt 优先，快照行 770/891）——「10 条/页·createdAt 倒序」是资产 TAB 标准平铺视图锚点（plan §0.4）。

| 锚点 | 代码行号（快照） | 机检命令 |
|---|---|---|
| `data-media-list-empty` | 1106, 1257, 1416, 1483 | `grep -n "'data-media-list-empty'" dsh-media-core/client.js` |
| `data-media-list-filter` | 956 | `grep -n "'data-media-list-filter'" dsh-media-core/client.js` |
| `data-media-list-next` | 983 | `grep -n "'data-media-list-next'" dsh-media-core/client.js` |
| `data-media-list-pager` | 978 | `grep -n "'data-media-list-pager'" dsh-media-core/client.js` |
| `data-media-list-prev` | 979 | `grep -n "'data-media-list-prev'" dsh-media-core/client.js` |
| `data-media-list-search` | 940 | `grep -n "'data-media-list-search'" dsh-media-core/client.js` |
| `data-media-list-sort` | 946 | `grep -n "'data-media-list-sort'" dsh-media-core/client.js` |
| `data-media-list-toolbar` | 962 | `grep -n "'data-media-list-toolbar'" dsh-media-core/client.js` |

### 1.6 queue——队列面板＋job 状态

队列根 `data-media-panel="queue"`；job 状态 `-job-state`、失败 `-job-failure`（带 runId）、取消 `-cancel`（值＝runId）；内联缩略族 `-inline`/`-thumb`/`-state`（模型卡内联形态，状态口径 error＞stopped＞ok＞running＞unknown）。

| 锚点 | 代码行号（快照） | 机检命令 |
|---|---|---|
| `data-media-cancel` | 1125 | `grep -n "'data-media-cancel'" dsh-media-core/client.js` |
| `data-media-inline` | 589 | `grep -n "'data-media-inline'" dsh-media-core/client.js` |
| `data-media-job-failure` | 1119 | `grep -n "'data-media-job-failure'" dsh-media-core/client.js` |
| `data-media-job-state` | 1115 | `grep -n "'data-media-job-state'" dsh-media-core/client.js` |
| `data-media-state` | 590 | `grep -n "'data-media-state'" dsh-media-core/client.js` |
| `data-media-thumb` | 574 | `grep -n "'data-media-thumb'" dsh-media-core/client.js` |

### 1.7 services——服务页签

探测 `-svc-probe`＋结果 `-svc-probe-result`；生命周期 `-svc-start`/`-svc-stop`＋结果 `-svc-lifecycle-result`。

| 锚点 | 代码行号（快照） | 机检命令 |
|---|---|---|
| `data-media-svc-lifecycle-result` | 1453 | `grep -n "'data-media-svc-lifecycle-result'" dsh-media-core/client.js` |
| `data-media-svc-probe` | 1433 | `grep -n "'data-media-svc-probe'" dsh-media-core/client.js` |
| `data-media-svc-probe-result` | 1450 | `grep -n "'data-media-svc-probe-result'" dsh-media-core/client.js` |
| `data-media-svc-start` | 1439 | `grep -n "'data-media-svc-start'" dsh-media-core/client.js` |
| `data-media-svc-stop` | 1446 | `grep -n "'data-media-svc-stop'" dsh-media-core/client.js` |

### 1.8 config——settings 三页＋provider 配置 CRUD＋凭据卡

settings 三页 `data-media-settings`（provider/fleet/quota，SETTINGS_IDS 快照行 78）；provider 表单 `-cfg-provider-form`/`-cfg-name`/`-cfg-spec`/`-cfg-baseurl`/`-cfg-model`/`-cfg-launch-cmd`/`-cfg-probe-path`/`-cfg-probe-expect`；模型表单 `-cfg-model-form`/`-cfg-model-name`/`-cfg-sha`/`-cfg-license`；凭据 `-cfg-credential`/`-cfg-secret`/`-cfg-credential-error`/`-cfg-credential-form`/`-cfg-cred-ref`/`-cfg-cred-value`；动作 `-cfg-action`；凭据卡 `data-media-credential-card`（CREDENTIAL_CARD_KEY='media'，快照行 81）。

| 锚点 | 代码行号（快照） | 机检命令 |
|---|---|---|
| `data-media-cfg-action` | 2578 | `grep -n "'data-media-cfg-action'" dsh-media-core/client.js` |
| `data-media-cfg-baseurl` | 2618 | `grep -n "'data-media-cfg-baseurl'" dsh-media-core/client.js` |
| `data-media-cfg-cred-ref` | 2717 | `grep -n "'data-media-cfg-cred-ref'" dsh-media-core/client.js` |
| `data-media-cfg-cred-value` | 2719 | `grep -n "'data-media-cfg-cred-value'" dsh-media-core/client.js` |
| `data-media-cfg-credential` | 2690 | `grep -n "'data-media-cfg-credential'" dsh-media-core/client.js` |
| `data-media-cfg-credential-error` | 2698 | `grep -n "'data-media-cfg-credential-error'" dsh-media-core/client.js` |
| `data-media-cfg-credential-form` | 2714 | `grep -n "'data-media-cfg-credential-form'" dsh-media-core/client.js` |
| `data-media-cfg-launch-cmd` | 2623 | `grep -n "'data-media-cfg-launch-cmd'" dsh-media-core/client.js` |
| `data-media-cfg-license` | 2661 | `grep -n "'data-media-cfg-license'" dsh-media-core/client.js` |
| `data-media-cfg-model` | 2620 | `grep -n "'data-media-cfg-model'" dsh-media-core/client.js` |
| `data-media-cfg-model-form` | 2651 | `grep -n "'data-media-cfg-model-form'" dsh-media-core/client.js` |
| `data-media-cfg-model-name` | 2654 | `grep -n "'data-media-cfg-model-name'" dsh-media-core/client.js` |
| `data-media-cfg-name` | 2613 | `grep -n "'data-media-cfg-name'" dsh-media-core/client.js` |
| `data-media-cfg-probe-expect` | 2629 | `grep -n "'data-media-cfg-probe-expect'" dsh-media-core/client.js` |
| `data-media-cfg-probe-path` | 2627 | `grep -n "'data-media-cfg-probe-path'" dsh-media-core/client.js` |
| `data-media-cfg-provider-form` | 2611 | `grep -n "'data-media-cfg-provider-form'" dsh-media-core/client.js` |
| `data-media-cfg-secret` | 2695 | `grep -n "'data-media-cfg-secret'" dsh-media-core/client.js` |
| `data-media-cfg-sha` | 2656 | `grep -n "'data-media-cfg-sha'" dsh-media-core/client.js` |
| `data-media-cfg-spec` | 2615 | `grep -n "'data-media-cfg-spec'" dsh-media-core/client.js` |
| `data-media-credential-card` | 2941 | `grep -n "'data-media-credential-card'" dsh-media-core/client.js` |
| `data-media-settings` | 2762, 2849, 2895 | `grep -n "'data-media-settings'" dsh-media-core/client.js` |

### 1.9 record——记录行/字段格（判据属性锚点）

记录行 `data-media-record`；字段格 `data-media-record-field=<原字段名>`（替代旧位置锚——字段名即契约，queue/assets/services/config 各处复用）。

| 锚点 | 代码行号（快照） | 机检命令 |
|---|---|---|
| `data-media-record` | 860 | `grep -n "'data-media-record'" dsh-media-core/client.js` |
| `data-media-record-field` | 861, 1336, 1337, 1338, 1339, 1346, 1347, 1348, 2691, 2692 | `grep -n "'data-media-record-field'" dsh-media-core/client.js` |

### 1.10 B 级全族扫描（一条命令，文档表＝期望集合）

```bash
cd /home/jianzengliang/MyWork/DSH-Phone/plugin && \
for a in $(sed -n 's/^| `\(data-media-[a-z0-9-]*\)`.*/\1/p' docs/regression-anchors.md | sort -u); do \
  grep -q "'$a'" dsh-media-core/client.js || echo "BROKEN(锚点消失): $a"; \
done; echo "scan done"
```

输出只有 `scan done` ⇒ 在册锚点无一消失（绿）。新增锚点不在本文档表内 ⇒ 不出现在扫描中（additive 合规）——**同提交把新锚点补进 §1 表**（§9 维护规则）。反向核对（client.js 有而文档无＝漏登）：

```bash
cd /home/jianzengliang/MyWork/DSH-Phone/plugin && \
comm -13 <(sed -n 's/^| `\(data-media-[a-z0-9-]*\)`.*/\1/p' docs/regression-anchors.md | sort -u) \
         <(grep -o "'data-media-[a-z0-9-]*[a-z0-9]'" dsh-media-core/client.js | tr -d "'" | sort -u)
```

输出非空 ⇒ 有锚点未登记（红：先查是否并行施工新增——是则补文档，否则登红登记册）。

## 2. 五个页签 id（TAB_DEFS）

client.js 快照行 64-76：`TAB_CREATE='create'`（69）、`TAB_ASSETS='assets'`（64）、`TAB_QUEUE='queue'`（65）、`TAB_SERVICES='services'`（66）、`TAB_MODELS='models'`（67）；`TAB_DEFS`（70）五元素 `{id, kind, title}`，title＝Create/Assets/Queue/Services/Models（字面量，不随 locale）。注册路径（快照行 ~3421 起）：`ctx.sidebarRightTabs.register({ id: '@local/dsh-media-core:<id>', kind: <id> })`＋body/title 槽位 key＝`<id>`（session-scoped）。

| 页签 | 机检（源码） | 机检（运行时无头 CDP） |
|---|---|---|
| create | `grep -n "TAB_CREATE = 'create'" dsh-media-core/client.js` | `document.querySelector('[data-media-panel="create"]')` 非空（点 create 页签后） |
| assets | `grep -n "TAB_ASSETS = 'assets'" dsh-media-core/client.js` | 同上，`assets` |
| queue | `grep -n "TAB_QUEUE = 'queue'" dsh-media-core/client.js` | 同上，`queue` |
| services | `grep -n "TAB_SERVICES = 'services'" dsh-media-core/client.js` | 同上，`services` |
| models | `grep -n "TAB_MODELS = 'models'" dsh-media-core/client.js` | 同上，`models` |

面板根锚点行号（快照）：queue 1091／assets 1222／services 1401／models 1472／create 2122。

## 3. dock（composer 轻控件）

`DOCK_ID='media-queue'`（快照行 83）；渲染锚点 `data-media-dock="queue"`（快照行 2990）。机检：`grep -n "DOCK_ID = 'media-queue'" dsh-media-core/client.js`＋运行时 `document.querySelectorAll('[data-media-dock]').length ≥ 1`。

## 4. 评审卡 verbs

`REVIEW_VERBS = ['accept', 'reroll', 'variation', 'publish', 'retry-with-model']`（快照行 61）——评审 v1.0 钉死的既有族；W4 扩展清单 `confirm-cast`/`fix-anchor`/`confirm-film` 为 **additive**，既有五 verb 保留（plan W4③）。机检：`grep -n "REVIEW_VERBS" dsh-media-core/client.js`（预期命中定义＋消费点 ≥2）；评审卡根 `data-media-review`（§1.3）。

## 5. `[data-media-page]` 宿主判据

主区域媒体页根：`'data-media-page': 'studio'`（快照行 3062）；左栏入口 `data-media-nav-icon`＝LEFT_PANEL_ID `'@local/dsh-media-core:media'`（快照行 3031/89；LEFT_PANEL_ID 必须与 main 面板 key 逐字相等——宿主按 id 调 layout.selectPanel，不等即 "not registered"）。
**DESIGN.md §8.2 判据**（无头 CDP）：导航带 token → 点「媒体」→ 查 `[data-media-page]`/`[data-media-create-kind]` 出现、`innerText` 无「Remote marker has no prototype method」。`tools/regression-baseline.mjs` 的 `anchorProbe` 字段已内建此判据（mediaPage/mediaCreateKind/remoteMarkerErr）。

## 6. plan §0.4 六大锚点族机检总表

| # | 锚点族 | 锚点面 | 机检命令 | 判定 |
|---|---|---|---|---|
| 1 | `data-media-*` 锚点族 | §1 全表 121 条 | §1.10 B 级全族扫描（正向＋反向） | 消失/漏登⇒红 |
| 2 | 标准创作表单元件 | §1.2 create 族（kind/prompt/negative/variants/seed/submit/mode 等） | `node dsh-media-core/src/client/selfcheck.mjs`（含锚点在场断言＋死控件缺席断言）＋§1.2 逐条 grep | selfcheck 红或死控件回潮⇒红 |
| 3 | 资产 TAB 标准平铺视图 | 10 条/页（`LIST_PAGE_SIZE=10` 快照行 877）·createdAt 倒序（`rowTime` 快照行 891，createdAt 优先注释行 770）·两步删除（§1.4 `-del-btn`→`-del-confirm`） | `grep -n "LIST_PAGE_SIZE = 10" dsh-media-core/client.js`＋`grep -n "function rowTime" dsh-media-core/client.js`＋§1.4 逐条 grep；截图基线 §7 | 常量/锚点变化⇒红（截图比对告警交人判） |
| 4 | 队列/服务/模型页签 | §2 TAB_DEFS＋面板根（快照行 1091/1401/1472） | §2 表机检列 | 页签消失⇒红 |
| 5 | `media_job` 续读游标纪律 | Host 侧 `src/tools/index.mjs`：readAt 必带整数 offset 游标、禁整读（快照行 605；logs 同律行 1021） | `grep -n "readAt 续读" dsh-media-core/src/tools/index.mjs`（预期 ≥2 命中） | 消失⇒红 |
| 6 | `exemptLocal` 确认票豁免路径 | `src/core/kernel.mjs`/`src/tools/index.mjs`/`src/index.mjs` | `grep -rln "exemptLocal" dsh-media-core/src --include="*.mjs"`（预期 3 文件） | 文件数变化⇒人核（豁免路径改动须显式评审） |

## 7. 基线截图与比对（tools/regression-baseline.mjs）

无基线图的「截图比对」是同义反复（评审 v1.0 F7）——基线 PNG 入 `docs/regression-anchors/baseline/`＋本脚本。

```bash
node tools/regression-baseline.mjs                     # 默认 http://127.0.0.1:3083；token 自动抓＋验证
node tools/regression-baseline.mjs --url file:///…/docs/prototype-scene-creation.html   # 静态页机制自证
node tools/regression-baseline.mjs --compare           # 重拍对比 sha256；变化=告警 exit 2（非红）
```

- **产物**：`<tab>.png`（studio＋create/assets/queue/services/models 六张）＋`manifest.json`（sha256/时间/URL〔不含 token〕/found/clicked/verified/anchorProbe）。`--compare` 重拍落 `baseline/compare/`，不写基线。
- **token 抓取顺序**（http 模式，每个候选过 HTTP 验证闸：303/200＝收，401/403＝拒）：① `tmux capture-pane -t dsh<port> -p -J`（**必须 -J**：2026-12-09 实测 80 列窗格把 81 字符 token 行折行，不带 -J 丢末字符）→ ② `/tmp/dsh-<port>.log`（tee 惯例）→ ③ `~/.dsh/web-restart.log`（端口锚定行）→ ④ `journalctl -u dsh-web.service --since <监听进程启动时刻>`（窗口锚定防旧 token）→ ⑤ `~/.dsh/web-token.txt`（无端口元数据，验证闸裁决）。全失败⇒响亮报错不猜。
- **实测教训（2026-12-09）**：打印的 launch token 会在进程存活期间失效（3080：16:50 验证 303→200，17:05 同进程同 token 401，journal 无重打印；3083：tmux/tee 双源一致的 43 字符 token 被自身监听进程 401）——**验证闸是唯一纪律**；失效时人工重启实例（脚本绝不重启/杀 3080/3083/8188）。
- **退出码**：0=正常/无差异；1=脚本或环境错（含 token 失败）；2=--compare 差异（**告警非红**——动画/异步加载/时钟文本可致像素漂移，交人判断；确认属回归⇒登红登记册）。
- **基线目录现状（初始化实测）**：`prototype-scene-creation.png`（静态原型页机制自证，sha256 a350ceb97b9e…，2026-12-09 17:42＋08；`--compare` 复拍 CLEAN）。活体 3083/3080 页签基线待 token 可用后补拍（见上条实测教训）。

## 8. 红登记册与场景功能门

- 登记册：`docs/regression-anchors/red-register.md`——红项 id/首红时间/责任人/期限(首红+48h)/状态(open|closed|named)/**48h 内点名或闭环**。
- 门：`node tools/scene_gate.mjs`——一条命令＝场景测试集（`dsh-media-core/test/*.test.mjs`＋`regression-*.mjs` 自动发现）＋`--repeat N` flake 量化（失败集合跨轮不一致⇒计红，MusicBox 20 轮门票纪律）＋登记册检查（open 超 48h⇒门红）。判定纪律学 `tools/test_all.mjs`：崩溃/超时计红、不伪造、不拿「没跑成」冒充「跑过且绿」。
- 分工：`tools/test_all.mjs`＝工作区全量机检面（8 selfchecks＋M0＋M1）；`scene_gate`＝场景测试集＋flake＋登记册。两门互补，都绿才算绿。

## 9. 维护规则

1. **新增锚点**：additive（只增不改）；**同提交**把新锚点补进 §1 对应族表（行号＋机检命令），否则 B 级反向扫描报「漏登」。
2. **破锚**：任何机检红 ⇒ 登红登记册（状态 open，首红时间＝发现时刻）⇒ 48h 内点名(named)或修复闭环(closed)；scene_gate 每次跑都查。
3. **行号漂移**：client.js 并行施工期行号必漂——机检以 grep 为准；重生成 §1 表：
   `grep -n "data-media-" dsh-media-core/client.js`（逐条核对行号），或按 §1 表逐条跑机检命令复核。
4. **死控件禁回潮**：`data-media-create-quality`/`-aspect`/`-shots` 的缺席断言在 `src/client/selfcheck.mjs`——删断言＝破纪律。
5. 本文档只登记**现状契约**；设计决策在 `design-scene-creation.md`，排序在 `plan-scene-construction.md`（同 §7 关系）。

## 10. scene 族（w5-ui 落地＋w8-verb 完工 2026-12-09T19:20+08:00；2026-12-09 w10-docs 加性追加，lead 19:4x 核销陈旧引用）

> 上游：`docs/spec-scene-ui.md` §2（场景＝创作 TAB 内子页签，不加第六页签）＋§3（SceneStudio 三视图 home/list/wizard＋W8 双形态＋步骤体清单）。本节为**加性**登记：§1 既有 121 条**不动不重写**；§1.10 B 级全族扫描按 sed 提取全文表格行，本节表格行自动纳入扫描集合（正向＋反向同律）。
> **快照声明**：行号快照＝2026-12-09 19:01+08:00（client.js mtime 19:00:44）。client.js 处于并行施工活跃期（本节立稿期间 mtime 从 17:47:55 连续漂移至 19:00:44，scene 族行号已整体下移 ~125 行）——**机检一律以 grep 命令为准，行号只是快照参考**（同 §0 纪律）。
> **计数**：§1 既有 121 条＋本节新登记 84 条唯一锚点＝205 条在册（w5-ui SceneStudio 74＝`data-media-scene-*` 73＋`data-media-form-factor` 1；w8-verb 在册 11＝`data-media-verb` 1＋`data-media-scene-gate-*` 9，见 §10.8 已核实在册标注）＋`data-media-create-mode` 交叉引用行 1（非新登记，§1.2 已在册）。
> **范围外披露**：反向扫描（§1.10 第二条命令）在本节落笔时（19:01+08:00）另见 7 条未登记锚点——`data-media-create-submode`（快照行 3128，分段控件容器包裹锚）＋ `data-media-asset-mode`/`-mode-chips`/`-role-chips`/`-role-error`/`-role-filter`/`-role-loading`（assets 面板形态/角色过滤族，快照行 1468 起）——**均不在本节登记范围**（非 scene 族命名，属并行施工新增），归其属主工作包核销登记（谁新增谁同提交补 §1 表，§9 规则 1）；本节不抢闭环。client.js mtime 19:01:57 仍在漂移，本披露以落笔时刻为准。

### 10.1 分段控件（data-media-create-mode="std|scene"——交叉引用，§1.2 已在册，非重复登记）

spec §3.2：CreatePanel 顶部分段控件 `[标准创作 | 场景创作]`，锚点 `data-media-create-mode="std|scene"`（值＝模式 id；`mode==='scene'` ⇒ 渲染 SceneStudio，标准表单整块让位）。既有五 verb／既有 create 族锚点不动（additive）。

| 锚点 | 代码行号（快照） | 机检命令 |
|---|---|---|
| `data-media-create-mode`（值 std\|scene；§1.2 已在册，本行＝场景值契约交叉引用） | 3124, 3301, 3305（已漂移，§1.2 快照 2295/2299） | `grep -n "'data-media-create-mode'" dsh-media-core/client.js` |

### 10.2 scene home/list 视图（w5-ui SceneStudio）

home＝四类型卡＋我的场景入口；theater 卡显「P2 规划中」徽章＋create 禁用＋note 明说（诚实，不假实现——spec §3.3/§5）。list＝场景行（type/status 徽章＋进度＋预算条＋续做）；`stalled` 红色明说（G1 停摆上屏）。

| 锚点 | 代码行号（快照） | 机检命令 |
|---|---|---|
| `data-media-scene-card` | 2142 | `grep -n "'data-media-scene-card'" dsh-media-core/client.js` |
| `data-media-scene-card-status` | 2148 | `grep -n "'data-media-scene-card-status'" dsh-media-core/client.js` |
| `data-media-scene-cards` | 2137 | `grep -n "'data-media-scene-cards'" dsh-media-core/client.js` |
| `data-media-scene-continue` | 2189 | `grep -n "'data-media-scene-continue'" dsh-media-core/client.js` |
| `data-media-scene-create` | 2154 | `grep -n "'data-media-scene-create'" dsh-media-core/client.js` |
| `data-media-scene-home` | 2134 | `grep -n "'data-media-scene-home'" dsh-media-core/client.js` |
| `data-media-scene-list` | 2163 | `grep -n "'data-media-scene-list'" dsh-media-core/client.js` |
| `data-media-scene-list-empty` | 2169 | `grep -n "'data-media-scene-list-empty'" dsh-media-core/client.js` |
| `data-media-scene-my` | 2159 | `grep -n "'data-media-scene-my'" dsh-media-core/client.js` |
| `data-media-scene-p2` | 2147 | `grep -n "'data-media-scene-p2'" dsh-media-core/client.js` |
| `data-media-scene-p2-note` | 2149 | `grep -n "'data-media-scene-p2-note'" dsh-media-core/client.js` |
| `data-media-scene-row` | 2174 | `grep -n "'data-media-scene-row'" dsh-media-core/client.js` |
| `data-media-scene-row-budget` | 2185 | `grep -n "'data-media-scene-row-budget'" dsh-media-core/client.js` |
| `data-media-scene-row-progress` | 2181 | `grep -n "'data-media-scene-row-progress'" dsh-media-core/client.js` |
| `data-media-scene-row-status` | 2179 | `grep -n "'data-media-scene-row-status'" dsh-media-core/client.js` |
| `data-media-scene-row-type` | 2175 | `grep -n "'data-media-scene-row-type'" dsh-media-core/client.js` |
| `data-media-scene-to-home` | 2165 | `grep -n "'data-media-scene-to-home'" dsh-media-core/client.js` |

### 10.3 wizard 步骤条＋全局操作（w5-ui SceneStudio）

步骤条（registry steps，当前高亮、已过打勾）＋底部按钮区（推进/拍板/挂账）；seam 缺席 ⇒ 空态明说（不白屏不编数——spec §3.3/§4②）；studio 根双形态属性见 §10.7。

| 锚点 | 代码行号（快照） | 机检命令 |
|---|---|---|
| `data-media-scene-advance` | 2491 | `grep -n "'data-media-scene-advance'" dsh-media-core/client.js` |
| `data-media-scene-approve` | 2486 | `grep -n "'data-media-scene-approve'" dsh-media-core/client.js` |
| `data-media-scene-back` | 2477 | `grep -n "'data-media-scene-back'" dsh-media-core/client.js` |
| `data-media-scene-back-std` | 2538 | `grep -n "'data-media-scene-back-std'" dsh-media-core/client.js` |
| `data-media-scene-charge` | 2501 | `grep -n "'data-media-scene-charge'" dsh-media-core/client.js` |
| `data-media-scene-completed` | 2480 | `grep -n "'data-media-scene-completed'" dsh-media-core/client.js` |
| `data-media-scene-cost` | 2498 | `grep -n "'data-media-scene-cost'" dsh-media-core/client.js` |
| `data-media-scene-error` | 2556 | `grep -n "'data-media-scene-error'" dsh-media-core/client.js` |
| `data-media-scene-note` | 2531 | `grep -n "'data-media-scene-note'" dsh-media-core/client.js` |
| `data-media-scene-p2-wizard` | 2509 | `grep -n "'data-media-scene-p2-wizard'" dsh-media-core/client.js` |
| `data-media-scene-seam-absent` | 2545 | `grep -n "'data-media-scene-seam-absent'" dsh-media-core/client.js` |
| `data-media-scene-step` | 2200,2261,2290,2304,2317,2342,2394,2407,2418 | `grep -n "'data-media-scene-step'" dsh-media-core/client.js` |
| `data-media-scene-step-chip` | 2463 | `grep -n "'data-media-scene-step-chip'" dsh-media-core/client.js` |
| `data-media-scene-step-meta` | 2481 | `grep -n "'data-media-scene-step-meta'" dsh-media-core/client.js` |
| `data-media-scene-step-state` | 2464 | `grep -n "'data-media-scene-step-state'" dsh-media-core/client.js` |
| `data-media-scene-steps` | 2452 | `grep -n "'data-media-scene-steps'" dsh-media-core/client.js` |
| `data-media-scene-studio` | 2543,2553 | `grep -n "'data-media-scene-studio'" dsh-media-core/client.js` |
| `data-media-scene-wizard` | 2508,2524 | `grep -n "'data-media-scene-wizard'" dsh-media-core/client.js` |
| `data-media-scene-wizard-foot` | 2472 | `grep -n "'data-media-scene-wizard-foot'" dsh-media-core/client.js` |

### 10.4 分镜表 board（video-free/mv 共用步骤体，w5-ui）

每行：镜内容 input＋时长 input＋锚点图 select＋派生模式徽章（`t2v/i2v/r2v` 按锚点数自动标）；保存分镜＝`set-data{rows}`；提交分镜＝user gate 拍板（approved）后 advance（spec §3.4）。

| 锚点 | 代码行号（快照） | 机检命令 |
|---|---|---|
| `data-media-scene-board-add` | 2243 | `grep -n "'data-media-scene-board-add'" dsh-media-core/client.js` |
| `data-media-scene-board-anchor` | 2223 | `grep -n "'data-media-scene-board-anchor'" dsh-media-core/client.js` |
| `data-media-scene-board-anchor-remove` | 2231 | `grep -n "'data-media-scene-board-anchor-remove'" dsh-media-core/client.js` |
| `data-media-scene-board-content` | 2209 | `grep -n "'data-media-scene-board-content'" dsh-media-core/client.js` |
| `data-media-scene-board-duration` | 2213 | `grep -n "'data-media-scene-board-duration'" dsh-media-core/client.js` |
| `data-media-scene-board-mode` | 2227 | `grep -n "'data-media-scene-board-mode'" dsh-media-core/client.js` |
| `data-media-scene-board-remove` | 2236 | `grep -n "'data-media-scene-board-remove'" dsh-media-core/client.js` |
| `data-media-scene-board-row` | 2205 | `grep -n "'data-media-scene-board-row'" dsh-media-core/client.js` |
| `data-media-scene-board-save` | 2247 | `grep -n "'data-media-scene-board-save'" dsh-media-core/client.js` |
| `data-media-scene-board-submit` | 2253,2257 | `grep -n "'data-media-scene-board-submit'" dsh-media-core/client.js` |

### 10.5 shoot 单镜循环＋review 收片（w5-ui）

shoot＝每行 [生成指令]＋[挂账 take]（`add-asset` role=take shotLabel=镜号）＋[评审通过]（gate 拍板）；review＝take 清单展示＋拍板（approved）后 advance 至 completed（spec §3.4）。

| 锚点 | 代码行号（快照） | 机检命令 |
|---|---|---|
| `data-media-scene-review-pass` | 2299 | `grep -n "'data-media-scene-review-pass'" dsh-media-core/client.js` |
| `data-media-scene-shot-generate` | 2271 | `grep -n "'data-media-scene-shot-generate'" dsh-media-core/client.js` |
| `data-media-scene-shot-mode` | 2267 | `grep -n "'data-media-scene-shot-mode'" dsh-media-core/client.js` |
| `data-media-scene-shot-review` | 2284 | `grep -n "'data-media-scene-shot-review'" dsh-media-core/client.js` |
| `data-media-scene-shot-row` | 2264 | `grep -n "'data-media-scene-shot-row'" dsh-media-core/client.js` |
| `data-media-scene-shot-take` | 2277 | `grep -n "'data-media-scene-shot-take'" dsh-media-core/client.js` |
| `data-media-scene-take` | 2295 | `grep -n "'data-media-scene-take'" dsh-media-core/client.js` |
| `data-media-scene-takes-empty` | 2293 | `grep -n "'data-media-scene-takes-empty'" dsh-media-core/client.js` |

### 10.6 mv/music/文本步骤体（w5-ui）

song（曲库 select，缺席 ⇒ 诚实空态）／cast（图像 select＋consent 勾选）／portrait（i2v 指令＋首帧 grid：role=frame 四列格〔手机两列〕＋选定 `add-asset` role=anchor）／文本步（textarea＋set-data）／music 生成步／film（criteria 清单＋拍板）（spec §3.4）。

| 锚点 | 代码行号（快照） | 机检命令 |
|---|---|---|
| `data-media-scene-cast-consent` | 2333 | `grep -n "'data-media-scene-cast-consent'" dsh-media-core/client.js` |
| `data-media-scene-cast-empty` | 2322 | `grep -n "'data-media-scene-cast-empty'" dsh-media-core/client.js` |
| `data-media-scene-cast-select` | 2325 | `grep -n "'data-media-scene-cast-select'" dsh-media-core/client.js` |
| `data-media-scene-criterion` | 2421 | `grep -n "'data-media-scene-criterion'" dsh-media-core/client.js` |
| `data-media-scene-film-approve` | 2424 | `grep -n "'data-media-scene-film-approve'" dsh-media-core/client.js` |
| `data-media-scene-form` | 2398 | `grep -n "'data-media-scene-form'" dsh-media-core/client.js` |
| `data-media-scene-form-save` | 2403 | `grep -n "'data-media-scene-form-save'" dsh-media-core/client.js` |
| `data-media-scene-frame` | 2379 | `grep -n "'data-media-scene-frame'" dsh-media-core/client.js` |
| `data-media-scene-frame-sel` | 2380 | `grep -n "'data-media-scene-frame-sel'" dsh-media-core/client.js` |
| `data-media-scene-framegrid` | 2370 | `grep -n "'data-media-scene-framegrid'" dsh-media-core/client.js` |
| `data-media-scene-framegrid-cols` | 2370 | `grep -n "'data-media-scene-framegrid-cols'" dsh-media-core/client.js` |
| `data-media-scene-frames-empty` | 2367 | `grep -n "'data-media-scene-frames-empty'" dsh-media-core/client.js` |
| `data-media-scene-music-generate` | 2414 | `grep -n "'data-media-scene-music-generate'" dsh-media-core/client.js` |
| `data-media-scene-portrait-anchor` | 2388 | `grep -n "'data-media-scene-portrait-anchor'" dsh-media-core/client.js` |
| `data-media-scene-portrait-generate` | 2360 | `grep -n "'data-media-scene-portrait-generate'" dsh-media-core/client.js` |
| `data-media-scene-portrait-prompt` | 2346 | `grep -n "'data-media-scene-portrait-prompt'" dsh-media-core/client.js` |
| `data-media-scene-portrait-save` | 2364 | `grep -n "'data-media-scene-portrait-save'" dsh-media-core/client.js` |
| `data-media-scene-song-empty` | 2308 | `grep -n "'data-media-scene-song-empty'" dsh-media-core/client.js` |
| `data-media-scene-song-select` | 2311 | `grep -n "'data-media-scene-song-select'" dsh-media-core/client.js` |

### 10.7 双形态（W8：data-media-form-factor="pc|phone"，w5-ui）

spec §3.5：容器宽＜720px 或 `matchMedia('(pointer:coarse)')` ⇒ 手机规则（分镜格 4 列→2 列、步骤条横排→纵排、主按钮全宽、触控目标≥34px）。锚点值＝`pc|phone`，落在 SceneStudio 根（与 `data-media-scene-studio` 同行）。

| 锚点 | 代码行号（快照） | 机检命令 |
|---|---|---|
| `data-media-form-factor` | 2543,2553 | `grep -n "'data-media-form-factor'" dsh-media-core/client.js` |

### 10.8 verb 族（w8-verb 完工——**已核实在册，2026-12-09T19:33+08:00 实测**）

> **核实声明**（w14-delivery 核销；2026-12-09T19:33:54+08:00 实测 grep，对象 `dsh-media-core/client.js` 完工后终态）：w8-verb 完工于 2026-12-09T19:20+08:00（台账 `docs/plan-scene-construction.md` §2.0「W4③ verb 扩展（w8）」行）。实测计数：`SCENE_GATE_VERBS=['confirm-cast','fix-anchor','confirm-film']` 三值尾插在册（行 69）；既有五 verb `REVIEW_VERBS_BASE` 逐字不动（行 66）；`REVIEW_VERBS=REVIEW_VERBS_BASE.concat(SCENE_GATE_VERBS)`（行 71，词表单一真相源）；`data-media-verb` 根锚点带引号 grep **1 命中**（行 837，与 gate-card 同行；三值行共用此命中，值域由 `verb` 变量承载）；`data-media-scene-gate-*` **唯一锚点 9 个、各 1 命中**（行 837–854）；既有 `data-verb` 五按钮族不动（`REVIEW_VERBS_BASE.map`，行 779——m0_core 判据）。历史轨迹（存审计）：18:55 首 grep `data-media-verb` 0 命中 → 18:58 `SceneGateCardBody` 落位观测 → 19:20 w8-verb 完工报。**§11 交叉核对**（lead 补登 9 锚，资产面族）：与本节 verb 族零重叠，无重复登记，故不加交叉引用行。若后续重构/移除，§1.10 B 级扫描报 BROKEN ⇒ 按红处置登登记册。

| 锚点 | 代码行号（19:33 实测） | 机检命令 |
|---|---|---|
| `data-media-verb`（值 confirm-cast——已核实在册；值域＝`SCENE_GATE_VERBS[0]`，行 69） | 837（与 gate-card 同行；带引号 grep 1 命中） | `grep -n "'data-media-verb'" dsh-media-core/client.js` |
| `data-media-verb`（值 fix-anchor——已核实在册；值域＝`SCENE_GATE_VERBS[1]`，行 69） | 837（同上，共用命中） | `grep -n "'data-media-verb'" dsh-media-core/client.js` |
| `data-media-verb`（值 confirm-film——已核实在册；值域＝`SCENE_GATE_VERBS[2]`，行 69） | 837（同上，共用命中） | `grep -n "'data-media-verb'" dsh-media-core/client.js` |
| `data-media-scene-gate-card`（w8-verb 拍板卡根——已核实在册） | 837 | `grep -n "'data-media-scene-gate-card'" dsh-media-core/client.js` |
| `data-media-scene-gate-verb-label`（已核实在册） | 839 | `grep -n "'data-media-scene-gate-verb-label'" dsh-media-core/client.js` |
| `data-media-scene-gate-summary`（已核实在册） | 840 | `grep -n "'data-media-scene-gate-summary'" dsh-media-core/client.js` |
| `data-media-scene-gate-scene`（已核实在册） | 841 | `grep -n "'data-media-scene-gate-scene'" dsh-media-core/client.js` |
| `data-media-scene-gate-type`（已核实在册） | 842 | `grep -n "'data-media-scene-gate-type'" dsh-media-core/client.js` |
| `data-media-scene-gate-step`（已核实在册） | 843 | `grep -n "'data-media-scene-gate-step'" dsh-media-core/client.js` |
| `data-media-scene-gate-no-scene`（sceneId 缺席明说——已核实在册） | 845 | `grep -n "'data-media-scene-gate-no-scene'" dsh-media-core/client.js` |
| `data-media-scene-gate-approve`（user gate 拍板唯一入口——已核实在册） | 850 | `grep -n "'data-media-scene-gate-approve'" dsh-media-core/client.js` |
| `data-media-scene-gate-note`（拍板结果如实上屏 ok\|err——已核实在册） | 854 | `grep -n "'data-media-scene-gate-note'" dsh-media-core/client.js` |
## 11. §1 补登：资产面模式/role 芯片族＋分段控件容器（W8-verb 新增，lead 2026-12-09T19:3x+08:00 补登）

w10-docs 施工时披露的 7 条未登记锚点（非 scene 族命名，归 §1 工具线对称面）＋w8-verb 场景分组锚点，现补登。机检以 grep 为准（行号随施工漂移）。

| 锚点 | 含义 | 机检命令 |
|---|---|---|
| `data-media-create-submode` | 创作分段控件容器（std/scene 切换的父容器锚） | `grep -c 'data-media-create-submode' dsh-media-core/client.js`（≥1） |
| `data-media-asset-mode` | 资产 TAB 模式芯片（standard\|scene；standard＝今日平铺逐字不动） | `grep -c 'data-media-asset-mode' dsh-media-core/client.js`（≥2） |
| `data-media-asset-mode-chips` | 模式芯片行容器 | `grep -c 'data-media-asset-mode-chips' dsh-media-core/client.js`（≥1） |
| `data-media-asset-role-chips` | role 芯片行容器（all＋7 词表值，与 src/core/asset-index.mjs ROLE_VALUES 同源） | `grep -c 'data-media-asset-role-chips' dsh-media-core/client.js`（≥1） |
| `data-media-asset-role-filter` | role 过滤值锚（请求发 loadRemote asset list role；缝缺席⇒客户端过滤兜底） | `grep -c 'data-media-asset-role-filter' dsh-media-core/client.js`（≥2） |
| `data-media-asset-role-error` | role 过滤失败明说（不编数据） | `grep -c 'data-media-asset-role-error' dsh-media-core/client.js`（≥1） |
| `data-media-asset-role-loading` | role 过滤在途态 | `grep -c 'data-media-asset-role-loading' dsh-media-core/client.js`（≥1） |
| `data-media-asset-group-scene` | scene 模式分组组头（sceneId；null 入「未挂场景」组） | `grep -c 'data-media-asset-group-scene' dsh-media-core/client.js`（≥1） |
| `data-media-asset-group-type` | 组头类型徽章（场景缝缺席⇒明说不可用） | `grep -c 'data-media-asset-group-type' dsh-media-core/client.js`（≥1） |

快照声明：2026-12-09T19:30+08:00；w8-verb 完工后 client.js 终态。判据面：scene-ui2.test.mjs 53/0（standard 平铺回归×8＋scene 分组×9＋手机单列×2＋role 请求×5＋缝缺席兜底×5＋三卡拍板往返×13）。
