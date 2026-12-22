# 场景创作 施工计划 v1.0

> 上游：`docs/design-scene-creation.md`（方案 v0.1，§5/§6）＋ `docs/prototype-scene-creation.html`（原型 v0.2，七屏）。
> 本文＝把方案翻成**可施工的工作包序列**：范围/依赖/验收/验证/回滚/决策门。2026-12-09。
> 执行纪律沿用用户指令：**主会话顺序施工，不派子智能体**；并行轨仅在用户明示后开。

## 0. 读法与施工纪律

1. **决策门不挡开工**：§7 开放问题 Q1–Q7 各给默认假设；W0–W2 不受任何门阻挡，**可直接开工**。
   门只挡"依赖该决策的工作包"，切换成本逐门标明（数据层/注册层/重跑层）。
2. **验证纪律**（DESIGN.md §8 在册）：3083＝自测实例（tmux＋动态 token）先跑；3080＝用户任务实例，
   **重启需用户 consent**；host src 改动无热加载，改完重启 3083 复测。
3. **证据纪律**：每个工作包交付＝代码＋机检验收输出＋（涉生成链时）attest JSON
   （`docs/attest/mN-*.json` 同构：配方/commit/参数/实测值/时间戳）＋无头截图。
   `status=done` 不算通过；阈值用真实分布定；缺产物出产物数 0 不拿占位冒充。
4. **回归锚点**（施工全程不许破）：client.js 现有 `data-media-*` 锚点族、标准创作表单元件、
   资产 TAB 标准平铺视图（10 条/页·createdAt 倒序·两步删除）、队列/服务/模型页签、
   `media_job` 续读游标纪律、`exemptLocal` 确认票豁免路径。
5. **一操作两调用者**：场景 Host 方法（`media_scene` 工具面）同时服务面板与 agent；
   UI 向导＝确定性状态机，agent 只旁路辅助（方案 §5.8）。
6. **回归闸＋红登记册（G2，失败分析 §2）**：一条命令机检套件（3083 可跑，`--repeat N`
   量化 flake——学 MusicBox 20 轮门票）＋ `docs/regression-anchors/red-register.md`：
   **红项 48h 内点名或闭环**（X-Theater V12 红 10 天无人管的直接对策）。
7. **验收可证伪（G3）**：每个验收 case 必须附"怎么让它红"的注入法；无注入法的 case 不验收
   （X-Theater V5/V10 超时仍绿的对策）。
8. **进度态进计划（G4）**：§6 出口判据 checkbox 是进度唯一真相源；会话续做读计划不读记忆。
9. **步行骨架（G6）**：任一已注册场景缺端到端绿 ⇒ 不注册新场景；B2 出口＝W5 端到端绿，
   W6 才开工（13 lane 齐进／四件套齐进的对策）。
10. **stub 不计出口（G7）**：每相位出口每触碰面至少 1 条真生成 case；stub case 只验编排不验质量。
11. **证据入仓（G8）**：每 WP 验收产物（attest/case/截图）落 `docs/evidence/`；会话不是档案。

## 1. 工作包总览

| WP | 名称 | 相位 | 依赖 | 规模 | 决策门 |
|---|---|---|---|---|---|
| W0 | 回归锚点清单＋场景功能旗＋施工脚手架 | P0 | — | S | — |
| W1 | 资产双索引底座（role/scene 索引＋面＋传播规则） | P0 | W0 | L | — |
| W2 | 派生与校验底座（抽帧派生＋L2-v1 自评＋锚点固化） | P0 | W0 | L | Q4 |
| W3 | spike m8：r2v 跨生成保脸实证（定 cast_method 归属） | P0 | W0 | M | Q5 |
| W4 | media_scenes 域＋场景状态机＋拍板卡＋预算护栏 | P0 | W1,W2 | L | Q2,Q3 |
| W5 | 视频自由创作场景（流程A：分镜表→模式派生→单镜循环） | P0 | W4 | M | Q1 |
| W6 | MV 场景（流程B：七步向导＋定妆链＋展开链＋成片判据） | P1 | W4,W5,W3 | L | Q1,Q6 |
| W7 | 音乐场景（六步向导＋风格包/人声 consent 接入） | P1 | W4 | M | — |
| W8 | 双形态适配落地（手机布局规则＋390px/320px 回归） | P1 | W4（形态判定与布局规则可在 W4 后落既有面；完整验收待 W6/W7 面） | M | — |
| W9 | 剧场/短剧场景（C1→C8 卡链＋episode/shots＋补拍） | P2 | W6 | L | Q7 |
| W10 | Provider 标签本地化＋杂项清扫（用户点名"一会改好"） | P0 | — | S | — |

**关键路径**：W0 → {W1 ∥ W2 ∥ W3 ∥ W10} → W4 → W5 → W6 →（W8 随面落地穿插）→ W9。
W7 与 W5/W6 并行（仅依赖 W4）。W8 的形态判定与布局规则可在 W4 后立即开工（纯 client 面）。

## 2. 工作包明细

### 2.0 施工进度台账（G4：进展只认盘上证据，不认口头；状态＝done/partial/in-progress/pending）

| 包 | 状态 | 完成证据（盘上路径／命令输出） | 备注 |
|---|---|---|---|
| W10 | done | `dsh-media-core/client.js` PROVIDER_LABEL/MODEL_LABEL/labelAttrs＋4 处 option 本地化；client selfcheck 106/0 | 2026-12-09 17:4x |
| W0 | done | `docs/regression-anchors.md`（121 锚点＋机检命令）＋`docs/regression-anchors/baseline/` PNG＋`tools/scene_gate.mjs`＋`tools/regression-baseline.mjs`＋`red-register.md` 初始化（test_all 全绿基线在册） | w0-gate 完工报 |
| W1 | done | `src/core/asset-index.mjs`＋`test/asset-index.test.mjs` 30/0；domains/persist/gc/`tools/index.mjs` 双索引＋MANIFEST_FIELDS 27＋IN_USE referrerRefs＋ORPHANED＋take 池＋list 过滤 | w1-index 完工报 |
| W2 底座 | done | `derive.mjs`/`identity-gate.mjs`/`thresholds.mjs`＋`test/derive.test.mjs` 22/0＋`test/identity-gate.test.mjs` 22/0；真实路径 ffmpeg 6.1.1 抽帧 3 帧实证＋probe 缓存命中 | w2-derive 完工报 |
| W4 host 侧 | done | `scene-engine.mjs`＋`scene-surface.mjs`＋`media_scene` 定义/参数面＋kernel/index 接线（scenes 域独立开＋callHost 拦截＋remote.scene）＋`test/scene-engine.test.mjs` 18/0；m0/m1 判据扩面 closed（红登记册 b/c 条） | 2026-12-09 18:3x |
| W4③ 拍板卡 verb | partial | 向导内拍板按钮＝spec §3.4（w5-ui 施工中）；actionCard verb 扩展（confirm-cast/fix-anchor/confirm-film）待 W5 验收后补或记 deferred | 不假实现 |
| W4⑤ 中断续做 | done | 引擎级续做＝混沌 case-1（第二 engine 实例同表完整恢复 stepIndex/gates/data；put 前崩不半写）；活体 create→wizard 链路 3083 实证；list 续做按钮＝代码在证（未活体点） | 对账范式照搬 runs |
| 活体 e2e（3083） | done | 新建会话→媒体→场景创作子页签→四类型卡（theater P2 徽章）→创建→分镜表向导；phone 形态生效；标准页签锚点共存；根因修复＝panel-route 白名单＋scene＋宿主 boot 缓存 client bundle（重启取证） | 2026-12-09T19:00+08:00 |
| 底座修复 | done | derive.mjs noFfmpegError reasons 覆盖（...extra 前移）；w9 裁决闭环；chaos 13/0＋derive 22/0 复绿 | 2026-12-09T18:57+08:00 |
| 活体杀机续做（w11） | done | 3083 宿主级：create→advance×2→set-data→杀机→重启→get 逐项 IDENTICAL→续推第三步 completed；sceneId=scene-mxg15su5-5rwwcs 保留作证据 | 2026-12-09T19:13+08:00 |
| agent 侧缝活体 | done | 3083 会话内 agent 经 media_scene 列出两场景（active/completed）⇒ callHost 缝 agent 面实证；右栏媒体页签 headless 未捕（右栏默认对话模式），主面板面全证 | 2026-12-09T19:17+08:00 |
| W4③ verb 扩展（w8） | done | SCENE_GATE_VERBS 三 verb 尾插（base 五 verb 逐字不动）；SceneGateCardBody＋data-media-verb 锚；拍板＝loadRemote scene advance approved；selfcheck 159/0＋scene-ui2 53/0 | 2026-12-09T19:20+08:00 |
| W1⑦ 资产 TAB 双模（w8） | done | 模式芯片 standard\|scene＋role 芯片 7 词表同源；scene 分组＋未挂场景组＋手机单列；缝缺席兜底明说；regression-anchors §11 补登 9 锚 | 2026-12-09T19:20+08:00 |
| media_scene toolview 对称面 | done | client TOOL_NAMES/ui-manifest/selfcheck/m0_core 五处五键；ui-slots 16/0；M0-19 双射在册 | 2026-12-09T19:28+08:00 |
| 统一闸终态 | done | test_all 17/17 PASS＋scene_gate 9/9 PASS flake=0（含 w6 kernel-derive-wire 11/0） | 2026-12-09T19:30+08:00 |
| G2 flake 压测（w13） | done | 三轮×三门：4 类轮间漂移全归因并发施工 mtime（promptcaps 基线/HARNESS_DRIFT/新测试/计数＋1），R3 全绿、R2=R3 一致；无随机 flake；w13 建议施工停手后复跑干净门票（归收尾序列） | 2026-12-09T19:28+08:00 |
| W6 kernel 接线（w6） | done | 挂点①②③接好（videoDerive 计数＋红册可见面/identityEval 消费面/reportSceneDrift 上报缝）；kernel-derive-wire 11/0；promptcaps 基线 R-04 手法重生成 | 2026-12-09T19:3x+08:00 |
| m8 spike＋RECIPE_DRIFT bug | done | w6 完工 20:05：i2v 真跑 ran（evidence /tmp/w6-m8-i2v-evidence.json，抽帧 triggered:1 ok:1，take scene-mxg30emv-lsc1a2）；r2v deferred＝结构锁真 bug（w15 已修口径(a)，recipe-drift 7/0）；Q5 归属待 r2v 复跑分数表⇒用户拍板 | 2026-12-09T20:05+08:00 |
| 交付文档（w14） | done | docs/delivery-scene.md 六节立册＋regression-anchors §10.8 核销；遗留清单 6 条如实 | 2026-12-09T19:34+08:00 |
| RECIPE_DRIFT 修复（w15） | done | 口径(a) trimUnusedRefSlots 共用锁侧/判据侧；先红 2/5 后绿 7/0；r2v 1..9 全档锁过；comfyui selfcheck 166/0 无回归 | 2026-12-09T19:50+08:00 |
| SCENETESTS 对齐 | done | 收编 kernel-derive-wire/scene-ui2/recipe-drift ⇒ 10 文件与 scene_gate 发现面同集合；test_all 20/20 PASS | 2026-12-09T19:55+08:00 |
| 3080 用户实例重启 | done | 用户预选「完工＋闸复跑后」窗口；20:11:04 relaunch（pid 3249595）；token 落 ~/.dsh/web-token.txt；token 闸 303/401；scene 缝活体四卡＋phone 形态取证 | 2026-12-09T20:11+08:00 |
| 体验打磨（w16，用户走查「比参考差」对策） | done | 六项差距清单全修：G-1 空态引导错位／G-2 词汇泄漏人话化（live→可用、gate:user→需你拍板、role 芯片人话、gpu 扣账、Provider 参数）／G-3 首次引导（示例提示＋四卡说明）／G-4 资产友好名（sha 降级次行 meta）／G-5 小屏资产默认折叠主路径归创作／G-6 纪律话术软化；m1_ui panel-fields 裁决 A 同步；test_all 20/20；3080 20:32:32 relaunch 载打磨版 | 2026-12-09T20:30+08:00 |
| W9 剧场 live（w17） | done | theater 五步链零新原语；theater.test 12 case；test_all 21/21＋scene_gate 11/11；lead 复走截图 th-01-outline | 2026-12-09T20:5x+08:00 |
| Q5 r2v 分数表（w18） | done | r2v e2e 复跑 ran（3 job succeeded，锁三层通过，drifts=0）；同角色×3 变体 t=1 帧自评 0.60/0.50/0.35 均值 0.48≥SP6 中位 0.39；落 docs/evidence/m8-r2v-score-table.md；**Q5 归属待用户拍板** | 2026-12-09T21:2x+08:00 |
| Q5 拍板落地 | done | 用户 21:42 拍板＝进 cast_method 默认分支；deriveShotMode ≥1 锚⇒r2v 默认、i2v 转显式；scene-ui 钉同步 46/0；theater 73/0；test_all 21/21；3080 重载取证 gate 303 | 2026-12-09T21:4x+08:00 |
| Q6 L3 降级链（w19） | done | l3-degradation.mjs 三级链（reshoot→broll＋字幕→swap）10/0；默认关不猜；swap 血缘标注＋truth.degradation；client 零编辑（通用 truth 渲染路已呈现）；test_all 22/22＋scene_gate 12/12；Q1–Q7 七问全闭环 | 2026-12-09T22:1x+08:00 |
| 剧场全链活体走查 | done | 3083 活体全链至 completed：大纲→分镜（E1/E2 隔离）→单集循环→评审（跨集锚点渲染）→集链收片（总览真计数）→拍板集链收片⇒「场景已完成」五步全 ✓ | 2026-12-09T23:1x+08:00 |
| list 续做按钮活体 | done | 缺口「代码在证未活体点」补活体：我的场景 11 行→续做→剧场场景全页重载恢复第 5 步、集链数据完整（G4 续做范式 UI 面实证） | 2026-12-09T23:2x+08:00 |
| 资产面板去嵌套＋筛选分组（w20） | done | 四面板（资产/队列/服务/模型）内层双标题双刷新删除＝外层页签头唯一；筛选收拢两行带标签（视图/角色／类型/排序/搜索）；锚点/文案/行为零改动；3083 活体截图验收 | 2026-12-10T00:0x+08:00 |
| role 芯片原值泄漏修复 | done | 根因 `role_${r}` snake 键取不到 DICT camelCase 键⇒回落原值；改 ROLE_LABEL_KEY 映射直取；活体芯片＝全部\|源图\|锚点帧\|关键帧\|take\|成片\|标准\|帧；22/22 | 2026-12-09T23:5x+08:00 |
| 资产面板双标题＋两次点击修复 | done | 用户反馈「两个资产标题／点两次才出列表」⇒G-5 内层折叠条整块移除（双标题＋多击根因），列表默认直出；外层 section 头承担折叠；scene-ui2 ②b 钉同步披露；55/0＋22/22；UI 交付＝刷新即生效 | 2026-12-10T09:0x+08:00 |
| video 分辨率选择器在场修复 | done | 用户反馈「怎么选择分辨率，并没有」：旧门控绑 effProv 非空，video=auto 引擎未选⇒整块隐藏；改 video 恒显（宽×高＋比例 chips＋auto-hint）；i2v/r2v 不给 W/H 仍按参考图实测 dims 保比例派生（长边≤1152/32 网格，缺实测响亮拒不编数）；scene-ui ①b 钉；49/0＋22/22 | 2026-12-10T10:5x+08:00 |
| 分辨率赢家恒显式＋冲突一键跟随 | done | 用户问「选过分辨率再选图会是什么结果」：旧版恒显参考图尺寸暗示派生、显式在场提示不变＝所显≠所生效；改赢家恒显式（无显式⇒跟随参考图比例；显式⇒你的分辨率优先；比例差>2%⇒警告＋一键「跟随参考图比例」清 width/height）；scene-ui ①c 钉 4 条；53/0＋22/22 | 2026-12-10T10:5x+08:00 |
| 分辨率跟配方走（video 分支重写） | done | 用户「把分辨率和配方结合好来」：video 分辨率区块重写——配方行（引擎·t2v/i2v/r2v）＋比例行首键跟随参考图（有图默认）＋精确比例 chips＋裸宽高收进「自定义」开关＋r2v match/max 尺寸档＋t2v 引擎默认提示；冲突警告内联；image 路径不动；①b/①c 钉同步；54/0＋22/22 | 2026-12-10T12:5x+08:00 |
| 创作面板三连修（标题/切换/旁白） | done | 用户反馈：①内层「创作」标题删（页签 chip 唯一）；②std/scene 切换统一＝分段控件两形态在场，SceneStudio back 钮退役（头取 modeBar）；③旁白简化＝示例提示行删、参考图提示单句、旧分支预设说明＋32 倍数行删（32 提示仅自定义展开在场）；①钉同步；55/0＋159/0＋23/23 | 2026-12-11T10:3x+08:00 |
| svg 类型消失根因修复（加法合并） | done | 非 UI 改动所致：类型清单注册表驱动（有意设计）；yml 出厂默认有 svg-gen 但域接管先于它且旧语义＝yml 全忽略 ⇒ 永不注册。改接管为加法合并（域没有的 yml 出厂 provider 补播进域＋进注册列表，不覆盖用户配置）；下次宿主启动生效；免重启路＝GUI 服务面板＋添加。prompt-freeze 基线按设计重生；23/23 | 2026-12-11T10:3x+08:00 |
| 双标题全量审计扫尾 | done | 用户「这种细节你能一次考虑好么」：删场景创作头标题（seg 条唯一）＋加载/失败态内层标题×2；保留内容级标题（剧场·第 N 集/Providers 分区）；立规则＝面板级标题唯一（页签 chip/seg 条），内容级措辞不重，空态不渲面板标题；159/0＋55/0＋23/23 | 2026-12-11T10:4x+08:00 |
| svg-gen 入内置目录＋免重启路修正 | done | 纠正前说：GUI＋添加路对 svg 不成立——provider-catalog.mjs 内置类型目录缺 svg-gen。补目录条目（:8092 默认地址/model unlimited-svg-q8）＋client 词表 cfgTypeId_svg-gen（hyphen 口径）。与加法合并同属 host 代码⇒下次启动生效；当前进程无注入口（agent 工具面无注册通道），如实报硬限制；23/23 | 2026-12-11T10:5x+08:00 |
| readAsset id 双形归一（svg 提交被拒根因） | done | 用户按 list 给的横杠 assetId 提交 svg⇒kernel.readAsset 只认冒号形⇒MODEL_MISSING 响亮拒（诚实但误伤合法 id）。修：readAsset 先归一横杠→冒号（与 colonIdOf 同口径）两形都认；验证对象在盘；caps/prompt-freeze 基线按设计重生（--update-caps）；23/23；host 代码需重启生效，用户已令重启 | 2026-12-11T11:0x+08:00 |
| 演示四：闸 v3 全链活体证（双早停响亮拒、零落库） | done | demo4（svg-arch-gate-demo4-1849）新文案实锤新代码在跑：attempt1 EARLY_STOP(stop 未闭合)⇒重试环第 2 发 headroom 帽仍 EARLY_STOP⇒重试耗尽响亮拒 PEER_CONTRACT，零资产落库——截断类杜绝＋坏类杜绝＋有界披露重试三机制活体全证。密集中文图超 0.5B 单发边界维持（六发六败模式各异），保真结论不变；手写 SVG 源仍是该类图唯一 100% 矢量产物 | 2026-12-11T18:5x+08:00 |
| 闸 v3：tag 平衡栈＋文本段裸 <＋活体回归有牙 | done | demo3（mr-yqbwjx/ad14fc00）54KB 闭合但 697 行 mismatched（text 开 tspan 关）过 v2 落库——v2 删 imbalance 后缺结构层检查。v3：tag 令牌器（引号含 > 不误切）＋平衡栈嵌套序＋self-closing 跳＋文本段裸 <；活体回归咬出 imbalance:text/close:tspan、良构零报；pin10 加失衡案；42/0＋23/23。宿主重启生效。在册待审批通道清：328cef5b（1350B 截断字节）、0826e5aa（109B 壳）、ad14fc00（54KB 坏结构） | 2026-12-11T18:4x+08:00 |
| 闸 v2：v1 没牙自首＋零完整标签/空壳两检＋mock 钉同步 | done | 活体打脸：109B 垃圾（根 tag 无 >、坐标散文塞 width、孤 </text>）过 v1 闸落库（0826e5aa 在册待审批通道清）。根因：标签正则需 >、闭合计数模式 '</x>[ >]' 恒零报＝imbalance 没牙；pin 只测 dup 分支故 42/0 假绿。v2：删 imbalance，加零完整标签＋零绘制元素两检；pin10 反例改无 > 真形状、正例补 rect；mock 空 svg 补 rect（披露）。42/0＋23/23。宿主重启生效 | 2026-12-11T18:4x+08:00 |
| 杜绝半截修一：结构闸＋上下文感知有界重试＋顶格档＋2048 降采样 | done | 用户问「模型最大 30000 怎么杜绝只画一半」。失败三分类：①顶格截断 finish=length；②早停崩 stop 未闭合 truncated=0（stochastic）；③闭合但坏 XML（重复属性/裸 <）。修：svgGateIssues 零依赖闸（观测坏类：重复属性/属性内裸 </<未闭合/g·defs·text 失衡）＋重试环 ≤2 发（第 2 发按实测 prompt_tokens 算 headroom 帽 min(30000,32768-prompt-512)）＋默认 maxTokens 24000⇒30000＋长边 >2048 官方降采样限死视觉 token＋血缘 retry 位披露；钉同步 3/7/body＋新钉 10；42/0＋23/23；宿主重启生效（层训修正：media-worker 仅通用出网代理、只 import protocol；provider 代码跑宿主进程 ⇒ provider 改＝宿主重启，杀 worker 无效——活体证：新 worker 18:23 生仍跑旧文案） | 2026-12-11T18:2x+08:00 |
| 架构图矢量化实验：0.5B 能力边界三证据＋provider XML 闸缺口 | done | 用户令「最高保真矢量化本图」。ingest 走新 path 入口（1fe7c2e0 无损直读，零推理字节）。三发：①24000 顶格 eval 24000 tok/216s 截断无闭包；②30000 模型 6.3k tok 早停 EOS 崩（truncated=0）；③0.6「完成」但 XML 非法（属性内未转义 <，15-17 行）Chrome 拒渲，策略退化为 path 色块＋70 个 <text> 标签。⇒ 密集中文文字图超 0.5B 单发边界（照片/插画才是其训练域）；图的真矢量化产物＝手写 SVG 源本身。缺口发现：provider 结构断言只查 <svg> 存在不查 XML well-formed（部署期 svg_test.py 有 ElementTree 校验未入 provider）⇒ 待批加闸。孤儿资产 328cef5b（子代理截断字节 1350B）delete 被审批闸拒（APPROVAL_REQUIRED，本会话审批禁用）⇒ 在册待用户审批通道清 | 2026-12-11T17:4x+08:00 |
| 架构修：ingest 三源入口（字节不过推理上下文） | done | 用户裁决：多模参考图字节是苦力活，推理只传引用。现状图谱：generate 参考链已文件化（assetId→provider 读对象→data-url 代码拼；worker fileRef offload）；GUI 上传走浏览器→宿主 HTTP 不经推理；漏点＝ingest 仅 bytesBase64 工具参（agent 本地文件无盘入口，被迫子代理搬字节）。修：ingest 增 path（宿主绝对路径直读）/attachmentId（宿主附件对象直读）与 bytesBase64 三选一；血缘 provider=host-file/host-attachment＋persist 豁免扩＋魔术嗅探 mime＋32MB 上限；23/23；宿主重启生效 | 2026-12-11T17:0x+08:00 |
| svg 质量修二：补方口径＋灰条裁切交付＋原图取景核对 | done | 用户：「没画完的样子」。拆解：①底部截断＝源图取景本身（3/4 身裁腰位），重绘忠实非残缺；②两侧灰条＝模型方画布 letterbox（官方节点输入补灰底正方形，我此前漏做）⇒ provider 补方（ffmpeg pad 0x808080 居中，恒 jpeg 重编码，钉 4 同步披露）；③细节密度＝0.5B 单发天花板。交付＝viewBox 沿内容列裁切全出血竖版（PIL 列检测，披露为后处理）；temp0 对照版同给（部署期口径温度 0 vs 用户 spec 0.6）；41/0＋23/23；轮六进库跑补方口径 | 2026-12-11T13:4x+08:00 |
| svg 质量修：撤 768 降采样（原图尺寸口径） | done | 用户：「和官宣差异那么大」。根因＝官宣节点预处理不降采样（仅长边>2048 动作），我链为稳缩到 768 喂少了细节。活体对照：原图尺寸＋正确槽格式 ⇒ finish stop、251 路径、43.7k 字符（768 版 34k）；服务存活。provider 撤降采样（probe 保留量血缘 dims）；死代码删；钉 9 阈值 3⇒1 披露；41/0＋23/23；轮六自触发进库再跑一单 | 2026-12-11T13:3x+08:00 |
| svg 自测轮四：注册写错层纠正（config.models 才是真值源） | done | 轮四仍 MODEL_MISSING：boot 的 shaByName 建自 **config.models**（media_config.json kind:'model' 条目），per-record refs 表是 seedModels 的**写出目标**——轮三写错层。纠正：config 补条目（镜像现有形状，license unknown 如实）；自测轮五触发 13:04 | 2026-12-11T12:5x+08:00 |
| svg 自测轮三：模型注册＋落库链通到底 | done | 生成成功→落库闸二拦：lineage.modelSha=null 不在 media_models。诚实路径＝登记实测 sha256：Unlimited-SVG-Q8_0.gguf 量得 e35778a7…/3125988384B 写 refs 记录（licenseUsage unknown 如实待核）。活体证明域是启动期缓存⇒需重启进进程。自测轮三触发 12:57 | 2026-12-11T12:5x+08:00 |
| svg 自测轮二：传输上限分档＋落库闸零值＋基线重生 | done | 活体链：① http 'connect' 事件纯 HTTP 不可靠⇒10s 不活动上限杀所有长静默生成（max_tokens 8 秒回活/长生成死的对照活体＋replay 帧复现）；② 与 peer-silent 钉合流＝上限按调用方意图分档：显式 timeoutMs⇒min(timeoutMs,900s)，没给⇒10s 快速失败；peer-silent 7/0；③ 生成成功后落库闸拦 usage.queueWaitMs=0 编造零⇒null（inline 直取无队列）；④ M0 基线按设计重生（prompt-freeze＋caps）；23/23 | 2026-12-11T12:4x+08:00 |
| svg 自测轮：服务崩溃根因＋模型模式开关（T4 活体） | done | 自测发现三件：① llama-server 被大 token 请求打死（--no-context-shift 溢出崩；100KB 重复 token 活体复现）⇒ maxTokens 默认 30000⇒24000 上下文安全档；② 0.5B 模型模式开关对 user 文本槽极敏感：自然语言/拼接变体全落散文叙事，仅纯触发词 'SVG:' 进矢量化模式（节点同口径）⇒ 槽位约定：user 槽＝纯触发词、用户原文逐字进 system 意图槽（活体 T4：finish stop、完整 <svg>37k 字、服务存活、83s）；③ 服务曾无声死亡（无看管）⇒ 按原命令行恢复（如实披露）。channel offload 补 content-type json（bodyFile 默认 octet-stream 致 hang up）。钉 3/4/7 同步＋假 ctx 补 tempDir＋PNG 常量修真 1×1；41/0＋23/23 | 2026-12-11T12:4x+08:00 |
| svg 参考图自动预处理（用户裁决） | done | 用户：「用户的输入是不确定的，压缩裁剪下到符合」＋「自己拿这张图自测好」。provider 内置：长边>768 ⇒ ffprobe 量尺寸＋ffmpeg 等比缩重编码 JPEG q3（宿主机二进制，probe-ffprobe 同源 spawn）；失败回落原图＋血缘 refPre.failed。活体实测 1011×1808/2.7MB⇒430×768/68KB。钉 9 同步（tempDir scratch 写放行，仍零 fetch/node:http）；41/0＋23/23；需重启生效；自测经一次性 schedule 自触发，不再让用户当小白鼠 | 2026-12-11T12:1x+08:00 |
| svg system 指令二修（英文硬约束） | done | 一修（中文）活体仍循环出口坐标散文（0.5B 级小模型中文指令不稳）。改英文：entire response = one <svg> document、起始 token `<`、禁解释/坐标/重复。4b 钉过；41/0＋23/23；需重启生效 | 2026-12-11T12:0x+08:00 |
| svg provider 补 system 输出形态契约 | done | 活体败：模型出口散文「设计。」无 <svg>⇒peer 契约响亮拒（诚实）。根因＝provider 只发 user 消息、合同却假定应答含 <svg>。补 system 指令（仅 SVG 代码、无解释）；用户 prompt/temperature/ref 逐字不动；selfcheck 4/5 钉按 role 查＋4b 新钉；41/0＋23/23；需重启生效，用户已令重启 | 2026-12-11T11:1x+08:00 |
| http 请求体超限 fileRef offload | done | 重启后重提交仍败：FrameTooLarge 3664023 B＝参考图 2.7MB base64 data-url 进请求帧。修：channel http 包装请求侧 offload——序列化体超 maxFrameBytes−4KB 落盘 tempDir 传 bodyFile（worker resolveInTemp 已读；与响应侧 fileRef 重建对称）；23/23；需再重启生效，用户已令重启 | 2026-12-11T11:1x+08:00 |
| 验收流程纪律 | done | 用户怒斥重启 token 变打死会话：lead 承诺不再重启 3080（用户面向面），活体验收一律走自测机 3083；3080 载新 client 由用户自重启或刷新生效 | 2026-12-10T07:5x+08:00 |
| 实现模式修正：UI=刷新，host=脚本重启 | done | 实测 client.js 改后 F5 即生效（refresh-picks-up-edit=true）⇒UI 交付零重启；dsh 浏览器会话＝持久 cookie（签名 secret 落盘）⇒重启后登录态存活；launch 脚本为唯一重启通道（token 落盘）；探针 cookie 持久化后免 token | 2026-12-10T08:1x+08:00 |
| 验收去 token 依赖（终态纪律） | done | 3080 launch token 只打印到启动者 stdout、不落盘（穷尽 web-restart/console log、全会话日志、tmux、/proc、nohup 实证）⇒lead 验收不再依赖 3080 HTTP token：功能走 host 侧缝（cordis_inspect/工具面），视觉走 3083（同盘 client）；用户登录态＝持久 cookie＋落盘 secret，重启存活；3080 进程 08:13 起已载全部修复，用户刷新即见 | 2026-12-10T08:1x+08:00 |
| W3 m8 spike | in-progress | w6-wire spike 条款（GPU 占⇒deferred 诚实） | 评审 v1.0 排期在册 |
| W5–W8 UI | done | w5-ui 完工报：client.js +852/-6（SceneStudio 三视图＋四向导＋双形态＋DICT 53 键 en/zh）；client selfcheck 118/0、`test/scene-ui.test.mjs` 45/0、test_all 16/16、scene_gate 6/6 flake=0；R-05/R-06 核销 | spec 口径修正三处已回写 docs/spec-scene-ui.md |
| W6 接线 | in-progress | w6-wire（nvfp4）：挂点①②③＋thresholds 注册缝＋漂移上屏 | |
| W7 套件 | in-progress | w7-suite（nvfp4）：test_all 收编五测试＋红登记册入账 | |
| W9 | done | w17-theater 20:5x：theater live 五步链（零新原语；theater.test 12 case；test_all 21/21＋scene_gate 11/11）；lead 复走截图验收 | |

### W0 回归锚点＋功能旗（S）
- **范围**：① 写 `docs/regression-anchors.md`：逐条列出 §0.4 锚点（选择器/页签/命令级），
  每条带"破没破"的机检命令（grep 锚点属性／无头截图比对）；**基线 PNG 入
  `docs/regression-anchors/baseline/`＋比对脚本**（评审 v1.0：无基线图的"截图比对"是同义反复）；
  ② 功能旗 `sceneTab.enabled`
  （默认 false，进 `media_config` 域）；③ 3083 自测脚本骨架（tmux＋动态 token 读取）；
  ④ **回归闸＋红登记册＋自举套件（G2）**：一条命令机检（含 `--repeat` 门票）、
  `docs/regression-anchors/red-register.md`、套件自带 fake/能力探测（学 MusicBox 自举验收范式，
  杜绝"真机验收把计费短路"式旁路）。
- **验收**：旗 off 时面板与现状逐像素一致（截图比对）；旗 on 时空场景 TAB 渲染；锚点清单机检全过。
- **回滚**：旗 off 即全回。

### W1 资产双索引底座（L）
- **范围**：① `domains.mjs`：manifest 增 `role`/`scene`/`origin` 三字段（**additive 不重写字节**；
  评审 v1.0 验真：manifest 今天**自由形式、无字段白名单**⇒ W1 同步立 RUN_FIELDS 同构的
  字段白名单纪律，putManifest 对未知字段打 warn，防漂移）；② 一次性回填迁移：存量资产 `role='standard'`
  （幂等脚本＋迁移计数入 evidence）＋ **assets 域增 `byScene`/`byRole` 二级索引表**（评审新增：
  list 今天全扫 1000 上限，抽帧派生体量撞顶）；
  ③ `media_asset{list}` 增 `role`/`scene` 过滤参数——**走索引表**，全扫过滤降级兜底（Host 侧查询，不下沉客户端）；
  ④ TTL/consent 传播：派生时继承源 `{consent,ttlMs}`；清扫增"源活性检查"⇒源物理删⇒派生物 `ORPHANED`
  （GHOST_ASSET 族，reuse/publish fail-closed）；⑤ take 池状态机 `draft→adopt→retired`（与锚点同套）；
  ⑥ IN_USE 拒删文案点名 sceneId/镜号；⑦ 资产 TAB 面：模式过滤芯片＋场景分组视图（标准平铺＝回归锚点不动）。
- **验收（机检）**：role 词表外值→BAD_SPEC；回填计数＝存量资产数；TTL case（源 purge⇒ORPHANED⇒reuse 拒）；
  take 池 case（compose 只消费 adopted）；IN_USE 文案含场景镜号；标准平铺截图与 W0 锚点一致。
- **回滚**：三字段可空可弃（additive）；面走功能旗；迁移幂等可重跑。

### W2 派生与校验底座（L）
- **范围**：① 抽帧派生：视频产物⇒每秒 1 帧派生资产（血缘 parentAssets＋帧时间戳；
  缺 ffmpeg⇒`COMPOSE_NO_FFMPEG` 产物数 0）；② L2-v1 VLM 自评：抽帧图经既有图像 attachment 回灌通道
  评分（主体一致性/构图/伪影量表）；③ 阈值注册表：量表＋真实分布记录（MusicBox SP6 三场景
  0.29–0.38 均值基线入 evidence，**不抄阈值抄分布**）；④ 锚点固化：勾选帧⇒viewRefs⇒角色卡 adopted
  （候选池同 W1⑤）；⑤ 漂移告警：连续 2 轮均值下降⇒scene 状态机发告警事件。
  ⑥ **能力探测＋`COMPOSE_NO_FFMPEG` 失败码落地**（评审验真：今天仅文档在册、源码零命中；
  探测＝wav→mp3 编码一段）；⑦ **抽帧派生幂等键＝videoId＋秒位**（重跑不重复派生）；
  ⑧ **自评成本账**（VLM 调用耗配额，落 stats scene 维度，不免费——免费的只有系统补拍生成）。
- **验收**：抽帧 case（13 帧＋血缘＋时间戳＋幂等重跑零重复）；自评 case（同图重评方差记录）；
  ORPHANED 链 case；锚点固化 case（角色卡 adopted＋used_by 起数）；漂移告警 case（构造下降序列）；
  缺 ffmpeg case（产物数 0＋失败码）；自评成本入 stats case。
- **决策门 Q4**（默认：会话模型自评；切换成本＝provider 参数一处）。
- **回滚**：派生物 additive；自评失败⇒降级"无评分评审卡"（note 说人话，不假装有分）。

### W3 spike m8：r2v 跨生成保脸（M）
- **范围**：时间盒实证（≤1 天 GPU 时段）：同一角色原图⇒r2v 主体参考生视频×3 变体⇒抽帧评分
  ⇒与 I2V 首帧链（SP6 基线 0.14–0.64）同量表对比；产出归属决策记录
  （r2v 进 cast_method 默认分支 / 仅显式启用 / 否）。
  **GPU 排期（评审 v1.0）**：先探 media_services 登记表确认引擎可达；排用户任务实例空档；
  需占 3080 GPU 时逐次请 consent（exemptLocal 免的是票，不免用户的卡）。
- **验收**：attest JSON（m8）＋分数分布表＋决策记录入方案 §4.3 修订；**不替用户拍板归属**，只供拍板。
- **决策门 Q5**（默认：W6 定妆链开工前完成；切换成本＝cast_method 数据层一行）。
- **回滚**：纯实证，零代码面。

### W4 media_scenes 域＋状态机（L）
- **范围**：① 新域 `media_scenes`（per-record 布局同 assets 纪律）：scene 记录
  `{sceneId,type,step,state,budgetUsed,budgetCap,gates[],assets[],updatedAt}`；② 状态机引擎：
  步骤/闸门/判据全为**场景注册表数据**（声明式 bundle 注册表，方案 §5.1 schema）；③ 拍板卡 verb
  （actionCard 同构：user gate 推进唯一入口）＋ **verb 扩展清单**：`confirm-cast`/`fix-anchor`/
  `confirm-film`（既有族 accept/reroll/variation/publish/retry-with-model 保留，评审 v1.0 钉死）；④ 预算护栏（cap×1.2⇒paused；in-flight 跑完当前再停）；
  ⑤ 中断续做（boot 对账范式照搬 media_runs）；⑥ `media_scene` 工具面（list/get/create/advance/gate，
  一操作两调用者）；⑦ 场景注册表首批注册：video-free/mv/music/theater(P2 占位)；
  ⑧ **停摆监视器（G1，失败分析 §3）**：scene 同一步停留超 N 天或连续 K 轮重拍失败
  ⇒ stats 事件＋面板「停摆」徽标＋新提交挂起——停摆必须上屏，不许静默
  （MusicBox 清扫 `catch(e){}` 停摆无从发现同种病）。
- **验收**：建 scene→推进→拍板→中断→重启续做 case（3083 实跑）；预算 paused case；
  gate 非拍板不可推进 case（agent 直推被拒）；注册表数据驱动 case（改数据不改代码换流程）；
  **混沌演练 4 case（G3）**：杀 3083 于 job 中途⇒续做；源资产 tombstone⇒ORPHANED；
  缺 ffmpeg⇒产物 0；VLM 方差超阈⇒降级无评分评审卡。
- **决策门 Q2（默认新域）、Q3（默认创作 TAB 子页签）**。
- **回滚**：新域 additive；注册表数据可删；旗 off 全隐。

### W5 视频自由创作场景（M）
- **范围**：① 分镜表编辑器（行：景别/内容/时长/锚点/转场；锚点列＝一致性唯一真相源）；
  ② 模式派生（无锚→t2v/1 锚→i2v/≥2 锚→r2v，与 recipeModes 同构，UI 不让用户手选错；
  **派生只作用分镜行——标准 TAB 的 selMode 用户自选保留为回归锚点**）；
  ③ 分镜行⇒提示词注入（锚点列抄进 prompt，不许各写各的）；④ 单镜循环按钮组
  （生成→抽帧→自评→评审卡 accept/reroll/variation）；⑤ 手机一步一屏形态（W8 规则先行内建）。
- **验收**：派生 case（三行三模式）；单镜循环端到端 case（3083 真生成＋抽帧＋自评＋评审卡落库）；
  分镜表存 scene.assets 后续做 case；手机 390px 截图 case。
- **决策门 Q1**（默认：三模式×两流程矩阵，屏⑥对位表）。
- **回滚**：场景注册表条目删即隐。

### W6 MV 场景（L）
- **范围**：① 七步向导（选曲→选角→定妆→剧本→分镜→开机→成片）；② 选角双通道＋复用已有角色
  （used_by 选择器）＋consent 72h；③ 定妆链（cast_method 分支点默认 i2v_first_frame；
  转头多角度＋换景 prompt；抽帧点选⇒viewRefs 固化拍板卡）；④ 分镜关键帧身份保真主路
  （角色镜＝锚点 edit；空镜＝t2i；低分兜底 inswapper 显式 swap 标注）；⑤ 逐镜开机＋评审＋自动补拍≤2 free；
  ⑥ 展开链 UI（定妆→锚点库→逐镜引用）；⑦ 成片判据表上屏（片长±0.5s/保脸均值/合规/账本，
  `status=done` 不算通过）；⑧ L3 降级链（补拍→B-roll＋字幕→swap，truth.degradation 落库）。
- **验收**：七步端到端 case（3083 真跑：选曲取资产库音乐→定妆真生成→固化→逐镜→成片判据表全绿）；
  补拍 free case（Σdelta==balance）；swap 标注 case；成片缺 ffmpeg case（产物数 0）。
- **决策门 Q1/Q6**（默认含 swap 兜底＋显式标注）。
- **回滚**：注册表删；take/锚点 additive。

### W7 音乐场景（M）
- **范围**：六步向导（意图→风格/声音→歌词/结构→生成→核对→母带发布）；风格包在册校验
  （不在册先补包）；人声克隆两段式 /ref＋consent＋72h TTL（refPaths 回填落盘纪律）；
  核对实测判据（时长±5%/LUFS±1/结构段真出现）；publish 闸门复用；与 MV 选曲衔接入口。
- **验收**：六步端到端 case（真生成 ACE-Step＋核对判据上屏）；consent 过期 case（72h 模拟⇒拒用旧 refPath）；
  发布闸门 case（aiLabel/许可 fail-closed）。
- **回滚**：注册表删。

### W8 双形态适配落地（M）
- **范围**：① client 端形态判定（容器宽度＋pointer:coarse，**只在 client**）；② 手机布局六规则落地
  （一步一屏/表格卡片化/宫格 4 列分数常显/步骤条紧凑/底部 sticky ≥44dp/hover 改 tap）；
  ③ 右栏 320px 窄列回归；④ 桥接入：选角真人上传走选图桥、成片下载走下载桥、cookie 自愈复测；
  ⑤ 390×844 无头 Chrome＋CDP 跑通场景向导全链（选图桥 mock→拍板→点帧→成片）。
- **验收**：390px 与 320px 截图 case；CDP 全链 case；桥 mock case；PC 宽回归锚点不破。
- **回滚**：形态判定单点可关（关＝恒 PC 形态）。

### W9 剧场/短剧场景（L，P2）
- **范围**：C1→C8 卡链（episode→shots 两级）；五域资产库映射（audio/images/characters/scenes/canon
  映射到现有 media_assets＋role 索引，**不新起五张库**）；自动补拍≤2＋预算护栏复用；canon 设定集门禁。
- **验收**：八阶段端到端 case（单 episode 三镜真跑）；补拍/预算 case；canon 冲突 case。
- **决策门 Q7**（默认 P2 多集单开）。

### W10 Provider 标签本地化（S）
- **范围**：DICT 在册补 provider/model 中文标签（video-gen/minimax-h3/ltx/acestep/kokoro/comfyui-image…）；
  未在册回落英文名＋`data-media-dict-miss` 锚点（漂移可见）；全页签扫一遍英文残留列清单。
- **验收**：创作/资产/队列/服务/模型五页签截图无裸英文 provider 名；miss 锚点 case。
- **回滚**：DICT 删条目即回落。

## 3. 施工批次（顺序）

| 批 | 内容 | 出口判据 |
|---|---|---|
| B1 | W0＋W10＋W1＋W2（W3 时间盒插空） | 锚点回归全绿＋双索引机检全过＋抽帧/自评/锚点 case 全过＋m8 决策记录 |
| B2 | W4＋W5＋W8（形态判定先行） | 视频自由创作端到端＋手机 390px CDP 全链＋中断续做 case |
| B3 | W6＋W7 | MV 七步端到端判据表全绿＋音乐六步端到端＋consent/补拍 case |
| B4 | W9（P2 另议开工） | 八阶段端到端 |

## 4. 风险与回滚矩阵

| 风险 | 触发的 WP | 缓解 | 回滚 |
|---|---|---|---|
| r2v 跨生成保脸证伪（m8 分数≈0 族） | W3/W6 | cast_method 分支点：默认不动、只追加（MusicBox 同构） | 归属＝显式启用，零默认面改动 |
| VLM 自评方差大（同图重评漂） | W2 | 同图重评方差入 evidence；方差超阈⇒降级无评分评审卡 | 关自评＝评审卡无分但可用 |
| 3080 重启窗口撞用户任务 | 全部 | 3083 先跑全量 case；3080 重启逐次请 consent | 旗 off |
| 手机形态破 PC 回归 | W8 | 形态判定单点；PC 路径零改动（additive 分支） | 判定单点关 |
| 回填迁移误写存量字节 | W1 | 只加字段不重写字节；迁移幂等＋计数入 evidence | 字段可弃 |

## 5. 决策门与切换成本（Q1–Q7）

| 门 | 默认假设（开工依此） | 挡的 WP | 切换成本 |
|---|---|---|---|
| Q1 四路口径 | 三模式×两流程矩阵（屏⑥对位） | W5/W6 流程定义 | 注册表数据层（流程定义是数据） |
| Q2 场景域 | 新域 media_scenes | W4 | schema 映射重写（最贵的一门，**建议早拍**） |
| Q3 入口形态 | 创作 TAB 子页签 | W4 注册 | 页签注册一处 |
| Q4 自评模型 | 会话模型自评 | W2 | provider 参数一处 |
| Q5 m8 时点 | W6 定妆链前完成 | W3/W6 | cast_method 数据一行 |
| Q6 swap 兜底 | 含＋显式标注 | W6 L3 | 注册表判据开关 |
| Q7 剧场多集 | P2 单开 | W9 | 注册表 schema 一级 |

**决策悬置计时器（G5，失败分析 §3）**：门开超 7 天默认生效 ⇒ 会话周审点名，不许无声悬置；
Q2 此刻已悬置（评审 F11），B2 开工前必拍。

## 6. 完成定义（相位级）

- **P0 完**＝W0–W3＋W10 交付＋B1 出口判据全绿＋m8 决策记录在案＋Q2/Q3 已拍（或默认确认）。
- **P1 完**＝W4–W8 交付＋视频自由/MV/音乐三场景端到端 case 全绿＋390px/320px 双形态 case 全绿。
- **P2 完**＝W9 交付＋八阶段 case 全绿。
- 每相位交付物：代码＋attest/截图 evidence＋回归锚点比对报告＋本计划出口判据勾选记录。

## 7. 与方案/原型的关系

本文不新增设计决策，只翻译与排序；设计决策仍在 `design-scene-creation.md`（开放问题 §7），
界面口径以 `prototype-scene-creation.html` 七屏为准（含手机形态）。施工中新发现的决策点
回写方案 §7 增补 Q8+，不在本文私改设计。