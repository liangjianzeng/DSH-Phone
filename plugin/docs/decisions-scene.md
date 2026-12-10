# 场景创作 项目决策记录

> 零依赖中文文档。2026-12-09 立册（w12-decisions）。
> 职责：把场景创作项目**已拍板的决策**与**未拍板的待定项**分册记录，诚实纪律——已拍板的写拍板，未拍板的写待定＋归属人，不装已决。
> 上游：`docs/design-scene-creation.md`（方案 v0.1）、`docs/plan-scene-construction.md`（施工计划 v1.0，§5 决策门 Q1–Q7）、
> `docs/spec-scene-ui.md`（UI 施工规格）、`docs/review-scene-pre-construction.md`（施工前评审 v1.0）、`docs/failure-analysis-avoidance.md`（失败归因与规避 v1.0）。

## 1. 项目定位（头部口径）

- **项目**＝场景创作。视频维度四路：**T2V 自由创作 / I2V 首帧锁 / R2V 保脸 / 多场景抽帧扩展**（方案 §7-Q1 口径；场景维度四路＝视频自由/MV/音乐/剧场，两维度正交）。
- **核心要素**＝**保脸**（跨生成身份一致性）。保脸不靠单点银弹，靠三层：生成层锚定（首帧条件化/主体参考）→ 抽帧校验 → 兜底链（方案 §2/§3.2）。
- **双形态**＝PC ＋ DSH-Phone 手机（形态判定只在 client 端：容器宽＜720px 或 `pointer:coarse`；锚点 `data-media-form-factor="pc|phone"`，W8）。
- **资产双模**＝标准平铺（回归锚点不动）＋场景语义（role/scene 二级索引、take 池、锚点固化，W1；方案 §5.10）。
- **施工脉络**：施工计划（plan-scene-construction v1.0）→ 施工前评审（review-scene-pre-construction v1.0，**有条件 GO**：F11/F12 挂门、W0 基线先入库）→ 失败分析（failure-analysis-avoidance v1.0：MusicBox/X-Theater **中道难继**四层归因，L2「失去可验证性」为主死因；**「不能再做第三个失败的项目」**）→ G1–G8 纪律补丁已落盘计划/方案（见 §4）。

## 2. 决策门 Q1–Q7 逐条决策记录

> 口径：`拍板状态` ∈ 已决 / 待定 / 默认生效（无独立拍板记录、按 G5 计时器与施工实证走默认）。
> 「默认生效」≠「已拍板」——它是计划 §5 给的开工默认假设，切换成本在册；不冒充用户拍板。

| 门 | 问题 | 默认值（计划 §5） | 拍板状态 | 依据 | 落地位置 |
|---|---|---|---|---|---|
| Q1 | 四路口径确认 | 三模式×两流程矩阵（原型屏⑥对位） | **默认生效**（无独立拍板记录；W5 已按默认落地，矩阵未受阻挡） | 计划 §5 默认＋施工实证（W5 模式派生＝无锚→t2v/1 锚→i2v/≥2 锚→r2v，与 recipeModes 同构） | `dsh-media-core/client.js` 分镜行派生模式徽章；`test/scene-ui.test.mjs`、`test/scene-ui2.test.mjs` |
| Q2 | 场景状态机落点 | 新域 `media_scenes`（方案 §7 建议 A；评审 F11 点名「建议早拍」） | **已决**（按默认 A 拍板并落地） | 用户指令默认＋评审 F11＋施工实证 | `dsh-media-core/src/index.mjs:96` `SCENES_SPEC`（`openDomains` 独立开 scenes 域，per-record 布局同 assets 纪律）＋`src/core/scene-engine.mjs`＋`test/scene-engine.test.mjs` 18/0 |
| Q3 | 场景入口形态 | 创作 TAB 内子页签（方案 §7 建议 A 起步，成熟后升独立页签） | **已决**（按默认 A 拍板并落地） | 用户指令默认＋施工实证（五页签回归锚点不动，不加第六页签） | `dsh-media-core/client.js` 分段控件锚点 `data-media-create-mode="std\|scene"`（≈行 3168）＋`SceneStudio` 三视图（home/list/wizard）；`docs/spec-scene-ui.md` §2 |
| Q4 | L2-v1 VLM 自评模型 | 会话模型自评（方案 §7 建议本地 qwen3vl 族，m8 时一并实测延迟） | **默认生效**（无独立拍板记录；W2 底座已按默认通道落地） | 计划 §5 默认＋施工实证（抽帧图经既有图像 attachment 回灌通道评分） | `dsh-media-core/src/core/identity-gate.mjs`＋`test/identity-gate.test.mjs` 22/0；切换成本＝provider 参数一处 |
| Q5 | spike m8 时点与 r2v 归属 | W6 定妆链开工前完成；归属只供拍板不替用户拍 | **已决＝进 cast_method 默认分支**——用户 2026-12-09T21:42 拍板；依据＝w18 分数表（0.60/0.50/0.35 均值 0.48≥SP6 中位 0.39，最高帧进同人带）；caveats 在册（n=3 薄/自评/服饰同构成/每镜烧 GPU） | 用户拍板＋docs/evidence/m8-r2v-score-table.md；落地＝client.js deriveShotMode ≥1 锚⇒r2v 默认、i2v 转显式（2026-12-09T21:4x）；scene-ui 钉同步 46/0；test_all 21/21 | 已闭环；r2v e2e 复跑 ran（w18 三 job succeeded 锁三层通过） |
| Q6 | 换脸兜底是否入册 | 含 inswapper 兜底＋显式 `method='swap'` 标注（方案 §7 建议：入册但默认关） | **默认生效⇒已落地**——w19-l3 2026-12-09T22:1x：L3 降级链三级（reshoot→broll＋字幕→swap）全验；开关默认关（缺席/非布尔⇒关不猜）；swap 标注＝lineage.method='swap'＋truth.degradation | 用户默认＋w19 完工报；落地位置＝src/core/l3-degradation.mjs＋kernel 挂点④＋test/l3-degradation.test.mjs 10/0；test_all 22/22 | 已闭环；工具面 degrade action 接线属后续任务（消费面＝kernel.l3Degradation） |
| Q7 | 剧场多集形态 | P2 单开（先保证单集质量链，Seko 式多集后议） | **推翻⇒已交付**——用户 2026-12-09T20:4x「P2 规划中？没做？」＝拍板信号；w17-theater 20:5x 完工 live 五步链；lead 复走截图验收在册 | 用户信号＋台账 W9/w17 行；切换成本＝registry steps 非空＋向导集迭代 | 已落地：test/theater.test.mjs 12 case；spec §1/§3 口径同步；th-01-outline 截图 |

**拍板状态分布**：已决 3（Q2、Q3、Q5——用户 2026-12-09T21:42 拍板 r2v 进 cast_method 默认分支）；默认生效已落地 4（Q1、Q4、Q6——w19 落地、Q7——w17 推翻交付）。**七问全闭环，无待定项。**
**G5 悬置计时器**：门开超 7 天默认生效 ⇒ 会话周审点名，不许无声悬置（计划 §5）。Q2 曾在评审期悬置（F11），现已拍板落地，解除。

## 3. 留空位（在途决策，结果未知不编）

| 空位 | 现状 | 归属 | 闭环条件 |
|---|---|---|---|
| **m8 r2v 跨生成保脸 spike 归因决策**（r2v 进 cast_method 默认分支 / 仅显式启用 / 否） | **待 w6-wire spike 结果**（W3 in-progress；台账 §2.0：GPU 占 ⇒ deferred 诚实条款在册；SP6 已证伪 h3-image-cast 跨生成、4 变体全≈0，但 r2v 是 ReferenceToVideo 不同机制，不能外推——方案 §3.2） | lead/用户（spike 只供拍板，不替用户拍） | attest JSON（m8）＋同一角色×3 变体抽帧评分分布表（与 I2V 首帧链 SP6 基线 0.14–0.64 同量表对比）＋决策记录入方案 §4.3 修订；Q5 随之闭环 |

## 4. 纪律段（G1–G8 ＋ 红登记册 ＋ 一操作一真值源）

**G1–G8 摘要**（全量出处：`docs/failure-analysis-avoidance.md` §覆盖映射＋`docs/plan-scene-construction.md` §0/§5）：

| 纪律 | 内容 | 落点 |
|---|---|---|
| G1 停摆监视器 | scene 同一步停留超 N 天或连续 K 轮重拍失败 ⇒ stats 事件＋面板「停摆」徽标＋新提交挂起——停摆必须上屏，不许静默（MusicBox 清扫 `catch(e){}` 同种病） | W4⑧；`scene-engine.mjs` stall-check；list 视图 stalled 红徽章 |
| G2 回归闸＋红登记册 | 一条命令机检套件（`--repeat N` 量化 flake）＋红登记册：**红项 48h 内点名或闭环**（X-Theater V12 红 10 天无人管的直接对策） | `tools/test_all.mjs`＋`tools/scene_gate.mjs`＋`docs/regression-anchors/red-register.md` |
| G3 验收可证伪 | 每个验收 case 必须附「怎么让它红」的注入法；无注入法的 case 不验收（X-Theater V5/V10 超时仍绿的对策）；`status=done` 不算通过 | 计划 §0.7；混沌演练 4 case（W4） |
| G4 进度态进计划 | §6 出口判据 checkbox 是进度唯一真相源；会话续做读计划不读记忆；进展只认盘上证据 | 计划 §2.0 施工进度台账 |
| G5 决策悬置计时器 | 门开超 7 天默认生效 ⇒ 会话周审点名，不许无声悬置 | 计划 §5；本册 §2 |
| G6 步行骨架 | 任一已注册场景缺端到端绿 ⇒ 不注册新场景（13 lane 齐进的对策） | 计划 §0.9；B2 出口＝W5 端到端绿 |
| G7 stub 不计出口 | 每相位出口每触碰面至少 1 条真生成 case；stub case 只验编排不验质量；验收旁路短路计费＝双本账 Σdelta 拦 | 计划 §0.10/§6 |
| G8 证据入仓 | 每 WP 验收产物（attest/case/截图）落 `docs/evidence/`；会话不是档案 | 计划 §0.11 |

**红登记册口径**（`docs/regression-anchors/red-register.md` 册首契约）：
- 字段：id（`R-YYYYMMDD-NN`）/ 首红时间（ISO8601 带时区）/ 责任人 / 期限（首红+48h）/ 状态 / 备注。
- 状态语义：`open`＝红着没人管（**首红超 48h ⇒ scene_gate 门红**）；`named`＝已点名认领、处理中（不算超期红）；`closed`＝已修复且机检复绿。
- 有意红/瞬态红也入册（判据有意更新须写行号证据）；册子缺失/行不可解析 ⇒ fail-closed 计红。
- 当前在册：rows=6，open=0，named=0，closed=6（2026-12-09 复跑实测，见 §5）。

**一次一真值源**：
- 工作区级机检＝`node tools/test_all.mjs`（selfchecks＋scenetests＋M0＋M1；**不跑** `dsh-media-core/test/*.test.mjs` 的发现集全量）。
- 场景测试集＝`node tools/scene_gate.mjs`（发现集自动拾取＋`--repeat N` flake 量化＋红登记册检查）。
- 两门互补，**都绿才算绿**；任何计数以当次复跑输出为准，不抄旧数。
- 场景 Host 方法（`media_scene` 工具面）一操作两调用者：同时服务面板与 agent；UI 向导＝确定性状态机，agent 只旁路辅助（计划 §0.5）。

## 5. 文末证据链（2026-12-09 复跑实测，非抄旧数）

1. **机检终态**（本册立册时复跑）：
   - `node tools/test_all.mjs` → **total=17 pass=17 fail=0**，verdict=PASS（selfchecks 8 项全绿〔core 53/0、worker 61/0、client 158/0、tools 60/0、admission 95/0、fleet 36/0、music 63/0、comfyui 166/0〕＋scenetests 7 文件〔asset-index exit=0、derive 22/0、identity-gate 22/0、scene-engine 18/0、regression-20261209 32/0、scene-ui 45/0、scene-chaos 13/0〕＋M0 exit 0＋M1 44 pass/expected_red=2/fail=0）。
   - `node tools/scene_gate.mjs` → **total=8 pass=8 fail=0 flake=0 register-red=0**，verdict=PASS（发现集 8 文件：上列 7 ＋ `scene-ui2.test.mjs` 53/0；红登记册 rows=6 open=0 named=0 closed=6 无超期）。
   - ⚠ 口径修正：任务书曾记「scene_gate 7 文件」，实测发现集已含 `scene-ui2.test.mjs` 共 **8 文件**——以本复跑输出为准。
2. **活体演练证据（3083 杀机续做一致）**：`sceneId=scene-mxg15su5-5rwwcs`（活体演练-杀机续做，video-free）。杀机前/后两次 `media_scene get` 快照（/tmp/prekill.json、/tmp/postkill.json）逐字段一致：`stepIndex=2`、gates 两条 approved（board/shoot）、`data.drillMark="killed-checkpoint"`、budgetUsed=0/budgetCap=800——put 前崩不半写、第二 engine 实例同表完整恢复（混沌 case-1 同构）。
3. **活体 e2e（3083，2026-12-09T19:00+08:00 台账 §2.0 在册）**：新建会话→媒体→场景创作子页签→四类型卡（theater P2 徽章）→创建→分镜表向导；phone 形态生效；标准页签锚点共存；根因修复＝panel-route 白名单＋scene＋宿主 boot 缓存 client bundle（重启取证）。

## 6. 维护约定

- 新拍板 ⇒ 改本册 §2 对应行的拍板状态＋依据＋落地位置，不私改方案/计划正文（设计决策仍在 design-scene-creation §7，施工新决策点回写方案增补 Q8+，计划 §7）。
- 新红 ⇒ 先入红登记册（48h 计时），再在本册 §4 口径内跟踪；本册不替代红登记册。
- spike/待定项闭环 ⇒ 从 §3 移入 §2 并写证据路径。