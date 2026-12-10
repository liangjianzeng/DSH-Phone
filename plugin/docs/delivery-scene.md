# 场景创作 项目交付总结

> 零依赖中文文档。2026-12-09T19:3x+08:00 立（w14-delivery）。
> 上游：`docs/plan-scene-construction.md`（施工计划 v1.0，§2.0 台账＝进度唯一真相源）、`docs/decisions-scene.md`（决策记录，§4 G1–G8 口径、§5 证据链）、`docs/regression-anchors.md`（回归锚点清单，§10.8 verb 族已核实在册）、`README.md`（插件清单与部署）。
> **计数纪律**：本文全部机检计数以 2026-12-09T19:34+08:00 复跑 `node tools/test_all.mjs` 与 `node tools/scene_gate.mjs` 的**真实输出**为准，不抄旧数（一次一真值源，decisions §4）。活体证据与 flake 压测结论引台账在册行，出处随行点名。

## 1. 交付面清单

> 口径（decisions §1）：视频维度四路＝**T2V 自由创作 / I2V 首帧锁 / R2V 保脸 / 多场景抽帧扩展**；场景维度四路＝视频自由/MV/音乐/剧场，两维度正交。核心要素＝**保脸**（三层链，不靠单点银弹）；**双形态**＝PC＋DSH-Phone 手机；**资产双模**＝标准平铺（回归锚点不动）＋场景语义。

### 1.1 视频维度四路

| 路 | 落地位置（文件） | 机检（测试） | 活体证据 |
|---|---|---|---|
| T2V 自由创作 | `dsh-media-core/client.js` 行 1990–1991：分镜行派生模式**无锚⇒t2v**（与既有 recipeModes 同口径，不让用户手选错）；提交链行 2239 | `test/scene-ui.test.mjs` 45/0、`test/scene-ui2.test.mjs` 53/0（模式徽章/派生断言） | 3083 e2e：video-free 场景创建→分镜表向导（台账 §2.0「活体 e2e」行，2026-12-09T19:00+08:00） |
| I2V 首帧锁 | 同上派生规则 **1 锚⇒i2v（首帧条件化）**；锚点固化面＝分镜帧选帧（`data-media-scene-frame-sel`）＋角色卡锚点（`data-media-scene-portrait-anchor`，regression-anchors §10.6）；h3 i2v 配方闭环（README「近期优化摘要」：带 refAssets 未显式给 recipeId 时按引擎确定选 i2v 配方，旧路径 `found[0]`=t2v 截胡已修） | `test/derive.test.mjs` 22/0（抽帧/血缘/幂等）；client selfcheck 159/0 | h3 i2v 活体 run `mr-lvet3b`（5.167s，血缘带权重 sha 与参考图 parentAsset）见 `docs/agent-media-flow.md` §8；SP6 首帧链基线 0.14–0.64（方案在册） |
| R2V 保脸 | 派生规则 **≥2 锚⇒r2v（主体参考，`<Picture i>` 1-based 约定）**；引擎面＝`minimax.h3.fl2va.r2v`（参考图 1..9 张、必须显式 recipeId、refImageSize=match\|max，README h3 r2v 节） | client selfcheck 159/0（能力声明 modes/maxRefsByMode 全派生自注册表） | 取证跑（真 compile 链＋comfyCommit 活体对账）＝`docs/attest/m7-h3-r2v-2026-12-09.json`（attest m7） |
| 多场景抽帧扩展 | `dsh-media-core/src/core/derive.mjs`：视频产物⇒每秒 1 帧派生资产（血缘 parentAssets＋帧时间戳；幂等键＝videoId＋秒位，重跑零重复；缺 ffmpeg⇒`COMPOSE_NO_FFMPEG` 产物数 0 不拿占位冒充）＋能力探测落地 | `test/derive.test.mjs` 22/0 | W2 完工报：真实路径 ffmpeg 6.1.1 抽帧 3 帧实证＋probe 缓存命中（台账 §2.0「W2 底座」行） |

### 1.2 保脸要素（三层链）

| 层 | 落地位置 | 机检 | 状态与诚实标注 |
|---|---|---|---|
| 生成层锚定 | i2v 首帧条件化／r2v 主体参考（上表两行；引擎注册表派生，README h3 r2v 节） | attest m7 JSON＋client selfcheck 159/0 | 已交付 |
| 抽帧校验 | `src/core/identity-gate.mjs`（L2-v1 VLM 自评：抽帧图经既有图像 attachment 回灌通道评分，主体一致性/构图/伪影量表）＋`src/core/thresholds.mjs`（阈值注册表——**不抄阈值抄分布**，MusicBox SP6 三场景 0.29–0.38 均值基线入 evidence） | `test/identity-gate.test.mjs` 22/0 | 已交付（Q4 默认生效：会话模型自评，切换成本＝provider 参数一处） |
| 兜底链 | W6 L3 降级链（补拍→B-roll＋字幕→swap，`truth.degradation` 落库）＋成片判据表 | —— | **已落地**（w19-l3 2026-12-09T22:1x）：l3-degradation.mjs 三级链全验（10/0）；开关默认关；swap 标注在册；test_all 22/22 |

> m8 r2v 跨生成保脸 spike：SP6 已证伪 h3-image-cast 跨生成（4 变体全≈0），但 r2v 是 ReferenceToVideo 不同机制、不能外推（方案 §3.2）。w6 spike 完工（2026-12-09T20:05+08:00）：i2v 真跑拿到真证据；r2v 端到端 deferred＝RECIPE_DRIFT 结构锁真 bug（w15 已修，recipe-drift 7/0），待 r2v e2e 复跑分数分布表⇒用户拍板，见 §3.1。

### 1.3 双形态（PC＋手机）

- 落地：`dsh-media-core/client.js` 根锚点 `data-media-form-factor="pc|phone"`（regression-anchors §10.7）；形态判定**单点**＝容器宽＜720px 或 `matchMedia('(pointer:coarse)')`（PC 路径零改动，additive 分支——风险矩阵 §4「手机形态破 PC 回归」行的缓解兑现）。
- 手机规则：分镜格 4 列→2 列、步骤条横排→纵排、主按钮全宽、触控目标≥34px（spec §3.5）。
- 机检：`test/scene-ui2.test.mjs` 手机单列断言 ×2（53/0 内）；回归锚点 `data-media-form-factor` 机检命令在册。
- 活体：3083 e2e「phone 形态生效」（台账 §2.0「活体 e2e」行）。

### 1.4 资产双模（标准平铺＋场景语义）

- 落地：`dsh-media-core/src/core/asset-index.mjs`——manifest 增 `role`/`scene`/`origin` 三字段（**additive 不重写字节**；MANIFEST_FIELDS 27 白名单，未知字段打 warn 防漂移）；assets 域增 `byScene`/`byRole` 二级索引（list 过滤走索引表，全扫过滤降级兜底）；take 池状态机 `draft→adopt→retired`；IN_USE 拒删点名 sceneId/镜号；TTL/consent 派生继承＋源物理删⇒派生物 `ORPHANED`（GHOST_ASSET 族，reuse/publish fail-closed）。
- UI 面：资产 TAB 模式芯片 `standard|scene`（standard＝今日平铺逐字不动）＋role 芯片 7 词表（与 `src/core/asset-index.mjs` ROLE_VALUES 同源）＋scene 分组/未挂场景组/手机单列/缝缺席兜底明说——regression-anchors §11（lead 补登 9 锚）。
- 机检：`test/asset-index.test.mjs` 30/0（退出码即契约，no-summary 标注）；`test/scene-ui2.test.mjs` 53/0（standard 平铺回归 ×8＋scene 分组 ×9＋手机单列 ×2＋role 请求 ×5＋缝缺席兜底 ×5＋三卡拍板往返 ×13）。
- 活体：台账 §2.0「W1⑦ 资产 TAB 双模（w8）」行（2026-12-09T19:20+08:00）。

### 1.5 场景维度四类型与向导（配套面）

- 类型词表：`src/core/scene-engine.mjs` 行 20 `SCENE_TYPES=['video-free','mv','music','theater']`（词表外 type⇒BAD_SPEC）；注册表四类型**全 live**（theater 原 P2 占位，2026-12-09T20:5x w17 推翻＝live 五步链：分集大纲→分集分镜→单集循环→分集评审/锚点跨集→集链收片；Q7 由用户拍板信号推翻）。
- 状态机：`src/core/scene-engine.mjs`＋`scene-surface.mjs`＋kernel 接线（scenes 域独立开＋callHost 拦截＋remote.scene）；user gate 只认 `decision=approved`（agent 直推被拒 GATE_PENDING——拍板权在人）。
- 拍板卡 verb 族：`SCENE_GATE_VERBS=['confirm-cast','fix-anchor','confirm-film']` 尾插（既有五 verb 逐字不动）＋`SceneGateCardBody`＋`data-media-verb`/`data-media-scene-gate-*` 10 锚——**regression-anchors §10.8 已核实在册**（2026-12-09T19:33+08:00 实测）。
- 一操作两调用者：`media_scene` 工具面（toolview 对称面五处五键，ui-slots 16/0，M0-19 双射在册）同时服务面板与 agent；UI 向导＝确定性状态机，agent 只旁路辅助（plan §0.5）。
- 机检：`test/scene-engine.test.mjs` 18/0；`test/scene-chaos.test.mjs` 13/0（含杀机续做 case-1）。

## 2. 证据链汇总表

### 2.1 机检（本次复跑 2026-12-09T19:34+08:00，真实输出）

**`node tools/test_all.mjs` → total=17 pass=17 fail=0，verdict=PASS（31.1s，EXIT=0）**

| 段 | 项 | 计数 |
|---|---|---|
| selfchecks（8） | core / worker / client / tools / admission / fleet / music / comfyui | 53/0 · 61/0 · **159/0** · 60/0 · 95/0 · 36/0 · 63/0 · 166/0 |
| scenetests（7） | asset-index / derive / identity-gate / scene-engine / regression-20261209 / scene-ui / scene-chaos | exit=0（no-summary 契约）· 22/0 · 22/0 · 18/0 · 32/0 · 45/0 · 13/0 |
| M0（run_all --no-net） | 全量 | exit=0（pass=38，expected-red=6，skipped=1〔probe no-key，--strict 下计红是设计〕） |
| M1（run_all --no-net） | 全量 | exit=0（pass=44，expected-red=2，skipped=0） |

**`node tools/scene_gate.mjs` → total=9 pass=9 fail=0 flake=0 register-red=0，verdict=PASS（1.9s，EXIT=0）**

| 文件 | 计数 |
|---|---|
| asset-index.test.mjs | exit=0（no-summary 标注：退出码即契约） |
| derive.test.mjs | 22/0 |
| identity-gate.test.mjs | 22/0 |
| kernel-derive-wire.test.mjs | 11/0 |
| regression-20261209.mjs | 32/0（passed-failed 双格式） |
| scene-chaos.test.mjs | 13/0 |
| scene-engine.test.mjs | 18/0 |
| scene-ui.test.mjs | 45/0 |
| scene-ui2.test.mjs | 53/0 |

红登记册（`docs/regression-anchors/red-register.md`）：rows=6，open=0，named=0，closed=6——无超期 open 项、无不可解析行。

> **口径修正（以本复跑为准）**：decisions-scene §5 立册时记「client selfcheck 158/0、scene_gate 发现集 8 文件」——本次复跑实测 **client 159/0**（w8-verb 锚点 +1，与台账 §2.0「W4③ verb 扩展」行一致）与 **9 文件**（w6 `kernel-derive-wire.test.mjs` 入发现集，11/0）。两门互补、都绿才算绿；任何计数以当次复跑输出为准。

### 2.2 活体证据（3083 自测实例，台账 §2.0 在册行）

| 证据 | 内容 | 出处（台账行/时间） |
|---|---|---|
| e2e 四类型卡＋向导＋phone | 新建会话→媒体→场景创作子页签→四类型卡（theater P2 徽章）→创建→分镜表向导；phone 形态生效；标准页签锚点共存。根因修复＝panel-route 白名单＋scene＋宿主 boot 缓存 client bundle（重启取证） | 「活体 e2e（3083）」行，2026-12-09T19:00+08:00 |
| 杀机续做 IDENTICAL | `sceneId=scene-mxg15su5-5rwwcs`（活体演练-杀机续做，video-free）：create→advance×2→set-data→**杀机**→重启→`media_scene get` 逐项 IDENTICAL（stepIndex=2、gates 两条 approved〔board/shoot〕、data.drillMark="killed-checkpoint"、budgetUsed=0/budgetCap=800）→续推第三步 completed。快照 /tmp/prekill.json vs /tmp/postkill.json 逐字段一致；put 前崩不半写、第二 engine 实例同表完整恢复（混沌 case-1 同构）。sceneId 保留作证据 | 「活体杀机续做（w11）」行，2026-12-09T19:13+08:00；快照细节见 decisions §5.2 |
| agent 侧工具面实证 | 3083 会话内 agent 经 `media_scene` 列出两场景（active/completed）⇒ callHost 缝 agent 面实证（一操作两调用者兑现）。**右栏媒体页签 headless 未捕**（右栏默认对话模式），主面板面全证——如实记，见 §5 | 「agent 侧缝活体」行，2026-12-09T19:17+08:00 |

### 2.3 flake 压测结论（w13，G2 门票）

- 三轮 × 三门：4 类轮间漂移**全归因并发施工 mtime**（promptcaps 基线 / HARNESS_DRIFT / 新测试文件 / 计数 +1），R3 全绿、R2=R3 一致 ⇒ **无随机 flake**。
- w13 建议：施工停手后复跑干净门票（归收尾序列）。
- 出处：台账 §2.0「G2 flake 压测（w13）」行，2026-12-09T19:28+08:00。

## 3. 留空位（在途，结果未知不编）

### 3.1 W3 m8 时点与 r2v 归属决策——w6 完工，归属待用户

- 现状：w6 spike 完工（2026-12-09T20:05+08:00）。i2v 真跑＝ran（/tmp/w6-m8-i2v-evidence.json：runId mr-1vkiy1，wallMs 25910，视频资产 sha256:cd717c…，挂点①抽帧 triggered:1 ok:1 帧 sha256:b1186aa6…/9d3d414c…，take 挂 scene-mxg30emv-lsc1a2 reshoots{mirror1:1}）。r2v 端到端＝deferred（RECIPE_DRIFT 结构锁真 bug：compile 裁 IMG1..IMG8 而锁拿全模板签名⇒refs<9 永不等；m7 手工绕过未暴露）；w15 已修口径(a) trimUnusedRefSlots（recipe-drift 7/0，先红 2/5 证据在案）。
- 归属三选项（r2v 进 cast_method 默认分支 / 仅显式启用 / 否）**不编**，归属人＝lead/用户；闭环条件＝r2v e2e 复跑（w15 修后）＋同一角色×3 变体抽帧评分分布表（与 SP6 基线 0.14–0.64 同量表）。
- 闭环条件：attest JSON（m8）＋同一角色×3 变体抽帧评分分布表（与 I2V 首帧链 SP6 基线 0.14–0.64 同量表对比）＋决策记录入方案 §4.3 修订；Q5 随之闭环。
- 出处：decisions-scene §2 Q5 行＋§3 留空位表。

### 3.2 3080 重启记录——**待用户窗口**（占位，窗口到了才填）

- 前提：3080＝用户任务实例，**重启需用户 consent**（plan §0.2；风险矩阵 §4「3080 重启窗口撞用户任务」行——缓解＝3083 先跑全量 case，3080 重启逐次请 consent）。
- 重启命令（占位）：`bash tools/dsh-web-launch.sh 3080`——唯一启动通道（单实例按端口判老；服务器日志必落 `~/.dsh/web-restart.log`；token 写 `~/.dsh/web-token.txt`，读 token 一律读文件不翻滚动屏）。
- 取证步骤（占位）：
  1. 重启前：确认 3080 无活跃 turn；取得用户 consent 记录；C 级基线取证（`tools/regression-baseline.mjs` 锚点计数）留档。
  2. 重启后：从 `~/.dsh/web-token.txt` 读 token；场景页签出形＋`data-media-scene-studio` 计数在册；`node tools/test_all.mjs`＋`node tools/scene_gate.mjs` 复跑全绿。
  3. 记录：重启时间戳、consent 出处、取证输出路径，回填本节。

## 4. 纪律回扣（G1–G8 对照表）

> G1–G8 全量出处：`docs/failure-analysis-avoidance.md`（失败归因与规避 v1.0，L2「失去可验证性」为主死因，「不能再做第三个失败的项目」）＋`docs/plan-scene-construction.md` §0；口径摘要见 decisions-scene §4。逐条对照本项目如何满足：

| 纪律 | 本项目如何满足 | 证据出处 |
|---|---|---|
| G1 停摆监视器（停摆必须上屏，不许静默） | `scene-engine.mjs` stall-check：同一步停留超 `stallDaysMs` 或连续重拍超 `maxReshoots` ⇒ `status='stalled'`＋事件；SCENE_STATUSES 词表含 stalled；list 视图 stalled 红徽章；`media_scene{action:"stall-check"}` 工具面在场 | decisions §4 G1 行；`src/core/scene-engine.mjs` 行 12–13/62/204 |
| G2 回归闸＋红登记册（红项 48h 内点名或闭环） | 一条命令机检：`tools/test_all.mjs`（工作区级）＋`tools/scene_gate.mjs`（发现集＋`--repeat N` flake 量化＋登记册检查）；本次复跑 17/17＋9/9 全绿、登记册 open=0；w13 压测无随机 flake | 本文 §2.1/§2.3；台账「统一闸终态」「G2 flake 压测」行 |
| G3 验收可证伪（无注入法的 case 不验收） | 混沌 13/0（杀机注入 case-1：第二 engine 实例同表恢复、put 前崩不半写）；负控在册（M0/M1 弱实现夹具必转红：weak-publish-impl/weak-admission/fabricating-comfyui 的 EXP 项）；「status=done 不算通过」 | 本文 §2.1；台账「底座修复」行；test_all 复跑输出 EXP 项 |
| G4 进度态进计划（进展只认盘上证据，不认口头） | 台账 §2.0 是进度唯一真相源（done/partial/in-progress/pending＋每行盘上证据路径）；本总结全部计数现场复跑、不抄旧数（§2.1 口径修正即实例） | plan §2.0 表头注；decisions §4「一次一真值源」 |
| G5 决策悬置计时器（门开超 7 天默认生效⇒周审点名，不许无声悬置） | 拍板状态如实分册：已决 2（Q2/Q3）、待定 1（Q5 待 w6）、默认生效 4（Q1/Q4/Q6/Q7，不冒充用户拍板）；Q2 评审期悬置（F11）已拍板落地解除 | decisions §2 表＋拍板状态分布行 |
| G6 步行骨架（任一已注册场景缺端到端绿⇒不注册新场景） | video-free 端到端先绿（3083 e2e＋杀机续做 IDENTICAL）后 W6 MV 才开工（in-progress）；theater 不渲染假步骤（registry steps 空＝P2 占位诚实） | 本文 §2.2；台账「活体 e2e」「W6 接线」行；decisions Q7 行 |
| G7 stub 不计出口（每相位出口至少 1 条真生成 case；stub 只验编排） | W4③ 拍板卡 verb「不假实现」（向导内拍板按钮＝spec §3.4，actionCard verb 扩展诚实记 partial→w8 完工补上）；M0-15 离线 T2I 全链真跑；夹具纪律机检（夹具不许比真对端宽松，PASS） | 台账「W4③」行；test_all 复跑 gate:夹具纪律 PASS |
| G8 证据入仓（会话不是档案） | `docs/attest/`（m7-h3-r2v-2026-12-09.json 等）、`docs/regression-anchors/baseline/` PNG、台账行＝盘上证据；杀机快照 /tmp 文件易逝，结论已抄录 decisions §5.2 与台账行持久化 | plan §0.11；decisions §5 |
| 附：一操作两调用者（非 G 编号，plan §0.5 纪律） | `media_scene` 工具面同时服务面板与 agent（3083 agent 侧实证：列出两场景 active/completed）；UI 向导＝确定性状态机，agent 只旁路辅助（GATE_PENDING 拒 agent 直推） | 本文 §1.5/§2.2；decisions §4 末行 |

## 5. 风险与遗留（如实记，不藏）

| 项 | 现状 | 出处/对策 |
|---|---|---|
| 右栏媒体页签 headless 未捕 | 右栏默认对话模式，headless 捕不到；**主面板面全证**（e2e＋杀机续做＋agent 侧三项活体） | 台账「agent 侧缝活体」行（19:17）；对策＝有窗口时补捕右栏取证 |
| theater 多集链 | live（w17 20:5x）：五步链＋集光标迭代＋跨集锚点继承；theater.test 12 case；lead 复走截图验收（th-01-outline 五步条＋空态引导） | decisions Q7 行；`src/core/scene-engine.mjs` 注册表；test/theater.test.mjs |
| m8 deferred 条款 | W3 in-progress；GPU 占⇒deferred 诚实（不编 spike 结果）；**待 w6**（w6-wire spike 结果） | 本文 §3.1；台账「W3 m8 spike」行 |
| 3080 重启待窗口 | 需用户 consent；重启命令与取证步骤已占位 | 本文 §3.2 |
| list 续做按钮 | **已活体**（2026-12-09T23:2x）：我的场景 11 行→续做→全页重载恢复第 5 步、集链数据完整；引擎级续做另由杀机演练 IDENTICAL 背书 | 台账「list 续做按钮活体」行 |
| W6 L3 兜底链 | **已落地**（w19-l3 22:1x）：reshoot→broll→swap 三级＋默认关＋swap 血缘标注；工具面 degrade action 接线属后续任务 | 本文 §1.2；test/l3-degradation.test.mjs 10/0 |

## 6. 维护约定

- 新拍板/新证据 ⇒ 先改 decisions-scene 对应分册，本文按「以当次复跑为准」纪律重跑后更新 §2，不直接改旧数。
- 留空位（§3）闭环 ⇒ 移入正文对应节并写证据路径（照 decisions §6 范式）。
- 本文不替代台账（进度真相源＝plan §2.0）与红登记册（红项跟踪＝red-register.md），只做交付面汇总与纪律对照。