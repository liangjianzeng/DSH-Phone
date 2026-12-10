# 施工前评审报告 v1.0（2026-12-09）

> 评审对象：`design-scene-creation.md`（方案 v0.1）＋ `prototype-scene-creation.html`（原型 v0.2）
> ＋ `plan-scene-construction.md`（施工计划 v1.0）。
> 方法：① 承重声明对源代码**逐条验真**（两批 grep/读源，14 条）；② 三份交付物**一致性对读**；
> ③ 验收判据**同义反复扫描**。主会话顺序执行，未派子智能体（沿用用户指令）。

## 1. 验真表（声明 → 证据 → 判定）

| # | 声明 | 证据 | 判定 |
|---|---|---|---|
| V1 | usedBy 引用计数取自血缘，IN_USE 拒删并列引用方 | `gc.mjs:35-41,66-69`（扫 manifests 的 `lineage.parentAssets`） | ✅ 成立 |
| V2 | GHOST_ASSET 族：墓碑命中＋parentAssets 引用已回收资产被拒 | `persist.mjs:105-107` | ✅ 成立（且比设计假设更强：写路径已有闸） |
| V3 | actionCard 动词族 accept/reroll/variation/publish/retry-with-model | `client.js:12-16` | ✅ 成立（场景闸门需扩 verb，见 F8） |
| V4 | 资产平铺 10 条/页＝回归锚点 | `client.js:860` `LIST_PAGE_SIZE=10` | ✅ 成立 |
| V5 | exemptLocal 本地免票（loopback） | `kernel.mjs:558`、`tools/index.mjs:235,901` | ✅ 成立 |
| V6 | recipeModes 与配方注册表同源（客户端下拉读它） | `provider.mjs:263`、`selfcheck.mjs:800-803` | ✅ 成立 |
| V7 | 8 域在册（含 media_config 可放功能旗、media_review 评审记录、media_stats events/agg） | `domains.mjs:15-28` | ✅ 成立 |
| V8 | assets 域表结构 manifests/bySession/deleted | `domains.mjs:17` | ✅ 成立（bySession 引出的 scoping 问题见 F3） |
| V9 | ffmpeg 在主机（6.1.1） | `ffmpeg -version` | ✅ 成立（能力探测仍须写，可移植性） |
| V10 | 标准 TAB 模式为用户自选 selMode（i2v/i2i 单选、r2v 多选） | `client.js:1642-1645,1864` | ✅ 成立（引出的口径问题见 F6） |
| V11 | asset{list} 过滤维度＝lineage.sessionId＋kind；全扫 1000 上限 | `tools/index.mjs:799-810` | ✅ 成立（引出 F3） |
| V12 | manifest 字段白名单存在 | grep `persist.mjs` 零命中 FIELDS/whitelist | ❌ **不成立**（自由形式，引出 F1） |
| V13 | COMPOSE_NO_FFMPEG 代码在册 | grep 源码零命中；仅 docs/原型命中 | ❌ **不成立**（文档纪律非代码，引出 F2） |
| V14 | 场景注册表可数据驱动换流程（声明式） | 设计 §5.1 schema＋`recipeModes` 同源先例 V6 | ✅ 设计层成立（W4 验收含"改数据不改代码"case） |

## 2. 发现与处置

| # | 级别 | 发现 | 处置 |
|---|---|---|---|
| F1 | major | manifest 无字段白名单（V12），W1① "加白名单"声明失实 | **已修**：设计/计划改为"W1 同步立 RUN_FIELDS 同构白名单纪律＋putManifest warn" |
| F2 | major | COMPOSE_NO_FFMPEG 仅文档在册、代码零命中（V13），方案 §7-4"已在册"误导施工者 | **已修**：设计 §7-4 改"在册于文档、代码未实现"；W2 增⑥能力探测＋失败码落地＋缺 ffmpeg 验收 case |
| F3 | major | 资产 list＝全扫 1000 上限＋仅 sessionId/kind 过滤（V11）：抽帧派生体量撞顶；跨会话续做场景资产列不出；visibility"默认 session"与跨会话语义冲突 | **已修**：设计 §5.10 增索引表条（byScene/byRole，additive）＋visibility 跟随场景；W1②③ 改走索引、全扫降兜底 |
| F4 | minor | L2 自评 VLM 调用耗会话配额，成本未入账（"免费"口径易被误读为全免费） | **已修**：设计 §5.10 增成本账条；W2⑧＋验收 case（免费的只有系统补拍生成） |
| F5 | minor | 抽帧派生无幂等键，重跑会重复派生 | **已修**：W2⑦ 幂等键＝videoId＋秒位＋零重复验收 case |
| F6 | minor | "模式自动派生"与标准 TAB 用户自选 selMode 的边界未钉死，施工者可能误改标准面 | **已修**：设计 §5.5 钉死"派生只作用分镜行"；W5② 同注；原型屏② 增注 |
| F7 | minor | W0"截图比对"无基线图＝同义反复 | **已修**：W0① 增基线 PNG 入库＋比对脚本 |
| F8 | minor | 场景闸门所需 actionCard verb（confirm-cast/fix-anchor/confirm-film）未列清单 | **已修**：W4③ 增 verb 扩展清单（既有族保留） |
| F9 | minor | m8 spike 的 GPU 排期与用户任务冲突未处理（exemptLocal 免票不免用户的卡） | **已修**：W3 增排期注（探登记表→空档→占 3080 逐次 consent） |
| F10 | minor | W8 依赖表写"W4–W7 面"但形态判定实际可在 W4 后落既有面 | **已修**：W8 依赖列改"形态判定 W4 后可落；完整验收待 W6/W7 面" |
| F11 | open | Q2（场景域新起 vs 复用）是切换成本最贵门，评审维持"建议早拍"默认（新域） | **不修**：用户门；B2 开工前拍板 |
| F12 | open | m8 归属（r2v 进默认分支/仅显式/否）须实证后拍板 | **不修**：W3 出口件；设计 §4.3 留修订位 |

## 3. 一致性对读结果

- 方案 §5.9/§5.10 ↔ 计划 W1/W2/W8 ↔ 原型屏①双形态卡/屏⑦：批次、判据、规则逐条对齐，无矛盾。
- 原型七屏 ↔ 方案流程定义：四路对位（屏⑥）、定妆链（屏③）、展开链（屏④）、资产双模式（屏⑦）与方案 §4.2/§5.5/§5.6/§5.10 一致。
- 计划关键路径与批次出口同方案 §6 分期兼容（P0＝W0–W3＋W10；P1＝W4–W8；P2＝W9）。

## 4. 结论：**有条件 GO**

条件（全部处置或挂门后放行 B1）：
1. F1–F10 修订**已在本评审内落盘**（设计/计划/原型三处同步，见各条"已修"）；
2. **F11（Q2）在 B2 开工前拍板**（默认＝新域 media_scenes；切换成本已标于计划 §5）；
3. **F12（m8 归属）以 W3 实证出口件为准**，W6 定妆链开工前不得预设；
4. **W0 基线图先入库**，否则任何 UI 工作包的"截图回归"验收不计通过（F7）。

评审不新增设计决策；新发现决策点回写方案 §7（Q8+ 位预留于计划 §7 纪律条）。