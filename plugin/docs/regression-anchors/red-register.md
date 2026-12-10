# 红登记册（G2 · W0 交付物②）

> 纪律：**红项 48h 内点名或闭环**（`docs/plan-scene-construction.md` §0.6；`docs/failure-analysis-avoidance.md` §2——X-Theater V12 自 11-22 深审后一直红到冻结、无 CI 拦、红 10 天无人管 [FS:212-214] 的直接对策）。
> 机检：`node tools/scene_gate.mjs` 每次跑都查本册——**open 红项首红时间超 48h ⇒ 门红**；册子缺失/行不可解析 ⇒ fail-closed 计红。
> 状态语义：`open`＝红着没人管（超 48h 门红，直到被点名或闭环）；`named`＝已点名认领、处理中（不算超期红）；`closed`＝已修复且机检复绿。
> 格式契约（scene_gate 解析器只读「红项登记册」下的表格行；代码围栏内的示例不读）：

```
| id | 首红时间 | 责任人 | 期限 | 状态 | 备注 |
|----|----------|--------|------|------|------|
| R-20261209-01 | 2026-12-09T18:00:00+08:00 | 某人 | 2026-12-11T18:00:00+08:00 | open | 示例行——首红时间必须 ISO8601 带时区；期限=首红+48h |
```

## 红项登记册

| id | 首红时间 | 责任人 | 期限 | 状态 | 备注 |
|----|----------|--------|------|------|------|
| R-20261209-01 | 2026-12-09T18:24:00+08:00 | W4 施工方 | 2026-12-11T18:24:00+08:00 | closed | W4 扩面有意红：m0_core「四工具 expected 4 got 5」（+media_scene）。首红时刻为施工窗 18:24–18:26 约值（无逐条日志，见 W7 附记）。闭环＝判据有意更新（非回归）：tools/accept/m0_core.mjs:1418 计数 4→5、:1437 工具名称序列尾插 media_scene；原四工具逐条判据不变。W4 完工后 m0 复绿。 |
| R-20261209-02 | 2026-12-09T18:24:00+08:00 | W4 施工方 | 2026-12-11T18:24:00+08:00 | closed | W4 扩面有意红：m1_exposure「STAT_KINDS 15→16」（+scene 场景归因维度）。首红时刻为施工窗约值。闭环＝判据有意更新：tools/accept/m1_exposure.mjs:140 计数 15→16；与 src/ledgers/vocab.mjs 枚举同步扩。W4 完工后 m1 复绿。 |
| R-20261209-03 | 2026-12-09T18:26:00+08:00 | W4 施工方 | 2026-12-11T18:26:00+08:00 | closed | W4 扩面有意红：m1_ui data-seam「$mount 描述符四方法→五方法」（+scene）。首红时刻为施工窗约值。闭环＝判据有意更新：tools/accept/m1_ui.mjs:973 deepEq ['asset','config','job','service']→['asset','config','job','scene','service']。W4 完工后 m1 复绿。 |
| R-20261209-04 | 2026-12-09T18:28:00+08:00 | W4 施工方 | 2026-12-11T18:28:00+08:00 | closed | m0_promptcaps provenance 源哈希漂移（W4 改 src/index.mjs、kernel.mjs 等⇒基线哈希对不上）＋ m0_schemas 文档计数红（§2.6 枚举 15 vs 实现 16）。首红时刻为 18:28–18:31 窗约值。闭环＝①基线重生成：tools/accept/out/m0-promptcaps/prompt-freeze-baseline.json（--update-baseline，generatedAt 2026-12-09T10:31:08Z＝18:31+08:00，源哈希/字节数刷新）＋ capability_expected.json（--update-caps，generatedAt 18:31+08:00）；②文档同步扩：docs/design-implementation.md §2.6 StatEventBody kind 枚举 +`'scene'`（15→16）＋ M0-05 行口径同步。重生成后 m0 复绿。 |
| R-20261209-05 | 2026-12-09T18:33:00+08:00 | w5-ui | 2026-12-11T18:33:00+08:00 | closed | client.js 施工期 SyntaxError 瞬态：约 18:33 起 m1_ui 8 case harness_red＋client selfcheck 无 summary（并行施工瞬态——w5-ui 正在改 client.js，测试撞上中间态）。**闭环条件＝w5-ui 完工后 test_all 复绿**（本行改 closed＋写复绿证据）。W7 核验（18:38 全量 test_all 实跑）：client selfcheck pass=118 fail=0、`node --check client.js` 过、test_all 15/15 全绿——client.js 症状已消；但 w5-ui 仍在施工（见 R-20261209-06），完工未宣布，按纪律保持 open、不抢闭环。**闭环（2026-12-09T18:47+08:00，lead 核销）**：w5-ui 完工报＋`node tools/test_all.mjs` 16/16 PASS（client selfcheck 118/0＋scenetests 6/6）＋`node tools/scene_gate.mjs` 6/6 flake=0。 |
| R-20261209-06 | 2026-12-09T18:39:00+08:00 | w5-ui | 2026-12-11T18:39:00+08:00 | closed | scene-ui.test.mjs 施工期红：w5-ui 18:37 新建（scene_gate 发现面自动拾取；**不在** test_all SCENETESTS 表——任务清单只含 5 文件，收编与否待 w5-ui 完工后由 lead 定）。首红时刻为 W7 核验期首见约值（18:37 建文件、18:39 首见红；中间态错误形态在变：SyntaxError→「click 目标缺席：data-media-scene-create=mv」——UI 缝未落地/测试仍在写）。归因＝并行施工瞬态。**闭环条件＝w5-ui 完工后 `node tools/scene_gate.mjs` 复绿**（本行改 closed＋写复绿证据）。**lead 裁决（2026-12-09T18:41+08:00）**：收编进 test_all SCENETESTS 表（单门诚实红；scenetests stage 同步红至闭环）；R-05/R-06 待 w5-ui 完工后一并核销。**闭环（2026-12-09T18:47+08:00，lead 核销）**：scene-ui.test.mjs 45/0、scene_gate 6/6 flake=0、test_all 16/16 PASS。 |

（R-20261209-01～04 为 W4 扩面施工窗内的有意红/瞬态红，均已闭环、不占超期位；open 两条（05/06）均属 w5-ui 并行施工瞬态，已于 2026-12-09T18:47+08:00 由 lead 核销 closed（test_all 16/16＋scene_gate 6/6 复绿证据在册）。）

## 初始化记录

- **初始化时间**：2026-12-09T18:25:00+08:00（W0 施工子智能体 w0-gate）。
- **依据**：`node tools/test_all.mjs` 全量实跑（2026-12-09 16:24–16:25＋08:00，日志 /tmp/test_all_w0.log，易逝——判定 JSON 抄录如下持久化）：三段全绿＝selfchecks 8/8（core 53/0、worker 61/0、client 106/0、tools 60/0、admission 95/0、fleet 36/0、music 63/0、comfyui 166/0）＋M0 exit 0＋M1 exit 0（44 pass、expected_red=2、fail=0）。
  `{"script":"tools/test_all.mjs","verdict":"PASS","stages":["selfchecks","m0","m1"],"strict":false,"total":10,"pass":10,"fail":0,"ms":30556,"failures":[]}`，EXIT=0。
- **结论**：基线全绿 ⇒ **空册**（无 open/named/closed 在册项）。
- **同日附记（已闭环，不占册位）**：scene_gate 初始化实跑曾抓到一条**瞬态红**——`dsh-media-core/test/identity-gate.test.mjs`「driftAlertEvent 需要 sceneId」BAD_SPEC（首红 ~2026-12-09T17:55+08:00），W1/W2 施工方 18:08 修复，复跑 3 轮×5 文件全绿确认。登记于此作为「门能抓真红」的实证；因其已自闭环，按纪律不入 open 项。
- **分工备注**：test_all 覆盖工作区级机检面（8 selfchecks＋M0＋M1），**不跑** `dsh-media-core/test/*.test.mjs`（场景测试集归 `tools/scene_gate.mjs`：发现集＋`--repeat N` flake 量化＋本册检查）。两门互补，都绿才算绿。
- **登记操作**：发现红 ⇒ 在上表加一行（id 建议 `R-YYYYMMDD-NN`；首红时间＝发现时刻 ISO8601 带时区；责任人＝认领人；期限＝首红+48h；状态 open）⇒ 48h 内点名（状态改 named）或修复复绿（状态改 closed，备注写修复证据）。scene_gate 对 open 超期行逐条点名报红。

## W7 附记（2026-12-09 晚，w7-suite）

- **w1/w2 identity-gate 瞬态红（任务条目 a）核对结论**：已由本册「初始化记录」同日附记（2026-12-09T17:55+08:00 首红「driftAlertEvent 需要 sceneId」BAD_SPEC、18:08 自闭环）覆盖——格式核对无误（附记为散文行、不在表格围栏内，解析器不读，不占册位），**不重复入账**。
- **W4 施工窗红（条目 b/c）入账说明**：首红时间取任务通报的施工窗近似值（18:24–18:26／18:28–18:31）——/tmp 无该窗逐条日志（仅存 w1/w2 日志至 18:20），故按窗首时刻入册、备注注明约值。四条均 closed：b 三条＝判据有意更新（行号在册），c＝基线重生成＋§2.6 文档扩 scene（证据见各行备注）。
- **收编后 test_all 新基线计数（任务条目 4）**：`tools/test_all.mjs` 由 3 stage/10 项结果（selfchecks 8＋m0＋m1）扩为 **4 stage/15 项结果**——新增 `scenetests` stage 收编 5 个场景测试（asset-index 30 case／derive 22／identity-gate 22／scene-engine 18／regression-20261209 32）。原 3 stage 语义不变；CI 硬门禁仍用 `--only selfchecks`，不受影响。新基线全绿判定 JSON 以 W7 实跑为准（见下）。
- **W7 验证实跑**：① `node tools/scene_gate.mjs --repeat 2`（18:39 前）＝10 runs 全绿、2 轮失败集合一致（无 flake）、登记册解析通过。② `node tools/test_all.mjs` 全量（18:38 收工，日志 /tmp/test_all_w7.log，易逝——判定 JSON 抄录持久化）：4 stage/15 项全绿，`{"script":"tools/test_all.mjs","verdict":"PASS","stages":["selfchecks","scenetests","m0","m1"],"strict":false,"total":15,"pass":15,"fail":0,"ms":30287,"failures":[]}`，EXIT=0（client selfcheck pass=118——W4 扩面后基线由 106 涨，非红）。③ **新情况照实记**：核验期间 w5-ui 18:37 新建 `dsh-media-core/test/scene-ui.test.mjs`（施工中间态，红），scene_gate 发现面自动拾取 ⇒ 其后 scene_gate 单轮＝6 文件 1 红（scene-ui.test.mjs）——已入册 R-20261209-06（open，闭环条件＝w5-ui 完工后 scene_gate 复绿）。test_all 的 SCENETESTS 表**不含**该文件（任务收编清单只含 5 文件；是否收编待 w5-ui 完工后由 lead 定）。