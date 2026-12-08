# HANDOFF · 会话内轻量版：偏好回写＋合并提问纪律（2026-12-08）

> 范围：降低 agent 路径多模态生成的轮次损耗。**不动**确认票/准入闸/落库闸的任何判定逻辑。
> 红线遵守：未做任何 git commit/stash/checkout/reset；并行会话文件最小改动＋本文披露。

## 1. 改了什么（4 个文件，全部追加式）

| 文件 | 改动 | 性质 |
|---|---|---|
| `src/core/prefs.mjs` | **新文件**：`createPrefsStore({table, clock, log})`——生成偏好库。真值源＝`media_config` 域 entries 表（`kind:'gen-prefs'` 行，`configApi.list` 天然忽略非 provider/model 行，**不动 DOMAIN_SPECS**）。键 `prefs:ses:<sid>:<kind>` / `prefs:global:<kind>`，会话级优先、全局兜底。合并语义：新显式覆盖、null 块不覆盖。块体 4KB/整行 16KB 上限，超限拒写＋warn。**一切异常吞掉＋warn，偏好永不拦生成** | 新模块，无冲突面 |
| `src/core/kernel.mjs` | +12 行：import prefs、`createPrefsStore` 装配（`domains.config?.table?.('entries')`，缺席⇒table=null）、kernel 对象挂 `prefs`、deps 注入 `prefs`（**可选件**，与 admissionGate 的 requireDep 不同） | 并行会话文件，最小改动，披露于此处 |
| `src/tools/index.mjs` | generate 三处追加：① provider 补位（仅显式输入缺 provider 且偏好 provider 在注册表时；未注册照旧拒，不偷换后端）② 参数块补齐（**仅当选中 provider 与偏好 provider 一致**——不一致时旧参数键必吃新白名单 BAD_SPEC，静默丢又违反"不静默丢参数"；只补缺不覆盖）③ 成功后回写＋summary 明说 `defaultsApplied`/`prefsSaved` | 并行会话文件关联区（Lane 交付物），追加式 |
| `src/tools/definitions.mjs` | `media_generate` description 追加协作纪律：**待决点合并成一次提问，禁止多轮逐条追问**；偏好已回显的字段不再问。只追加，不动既有【动作】标记（判据逐条 grep 它们） | 常驻提示词面 |

## 2. 验证结果（如实）

- `node --check` 四个改动文件全过。
- **prefs 单元语义测试**（临时脚本，未落盘）：空库 resolve=null / 会话级 remember 回读 / 会话优先于全局 / 无会话落全局 / 合并保留 / 表缺席明说跳过不抛——全过。
- `src/client/selfcheck.mjs`：**pass=106 fail=0**。
- `tools/accept/run_all.mjs`：M1 线 **pass=95 fail=0**；M0 线 pass=37 expected-red=6 fail=0；词表/落盘/夹具/文档/闸门注册各 gate 全 PASS。
- **两个既有失败（均非本次改动引起，哈希/提交史归因见下）**：
  1. `m0_promptcaps --case all` config-error（BAD_SPEC_ASSEMBLY）：
     - provenance SOURCE_DRIFT 登记的基线哈希**与 HEAD 也不符**（kernel：登记 8d7ce2… vs HEAD fcd53b…；comfyui：登记 c61fb3… vs HEAD 04828f…），且工作区 comfyui/provider.mjs == HEAD ⇒ 基线在 4f81dd6（能力矩阵补足）提交时就没更新，**先于本次改动存在**；
     - maxRefs 对账（登记 0 vs 实况 1）、变异目标 `"maxRefs: 0,"` 零命中、`/docs/attest/m4-ltx-i2v-graph.json` ENOENT 同为基线陈旧。
     - **未动判据/基线文件**——重生成基线属于该判据 owner lane 的活（夹具纪律闸门禁止我这边放水）。
  2. `src/tools/selfcheck.mjs` 0/52 条：夹具零注入 `admissionGate`，而 requireDep 是 2026-12-07 P2 已提交代码 ⇒ 夹具落后于已提交源码，先于本次改动存在。
- run_all 运行会再生 `tools/accept/out/**` 下的生成物（attest fixture 等），属运行副产物。

## 3. 行为契约（新增字段的口径）

- `summary.defaultsApplied: string[]`——本次哪些字段来自偏好（`provider`/`providerParams`/`render`/`delivery`），空则不出现该键。**没有它＝没有静默套用**。
- `summary.prefsSaved: true`——本次显式选择/使用事实已回写。
- prefs 缺席（判据替身/域未注入）⇒ 一切跳过＋一次 warn，返回面与改动前逐字一致（run_all 的 generate 相关 case 全绿佐证）。

## 4. 遗留（下一轮可做，本轮故意不做）

1. **判据 case**：prefs 回环（remember→resolve→补齐→echo）目前没有活体判据，只有单元语义测试；应按夹具纪律补进 `tools/accept/*`（owner lane 协调）。
2. **GUI 可见性**：偏好行在 media_config 域里但 `configApi.list` 忽略它们——面板看不到/改不了偏好。要加 `config{action:'prefs'}` 读出面（只读起步）。
3. **O2 口径**（P0 评估文档里）：provider 是否"本地"的判定还没落地，本次 prefs 与它无耦合。
4. 偏好目前是**事实快照**不是"用户授权"：补位只影响缺省字段，确认票/配额闸照旧全量走——这是刻意的，偏好不豁免任何纪律。

关联评估：`docs/assessment-ui-direct-p0-2026-12-08.md`（UI 直连 P0 改动清单与估工）。

---

## 5. 追加（2026-12-09）：会话行内联"音频产物误标＋空图标"修复

**用户实证**：对话里 media_* 工具行总提示"音频产物"，但产物实际不是音频；且图标是空灰盒。

**根因**（client.js，M0-19 占位口径未升级）：
1. `mediaKindOf(name)` 按**工具名**猜形态：`media_asset` 一律 ⇒ 音频条。图像资产经
   media_asset 列出/发布/收藏时满屏"音频产物"；`media_generate` 一律 ⇒ 图像（音乐/配音也标图像）。
2. 图标是 16px 空灰盒占位（注释明写"真缩略图由 attachment 呈现层经 tool.call.images 填"，
   但该 toolview 从未声明 children 缝 ⇒ 永远填不上）。
3. 只有形态没有状态：running/ok/error 在行内联上不可见。

**修复**（client.js ＋ tools/accept/m0_core.mjs，Host 侧零改动）：
- 新增 `mediaInlineModel(name, props)`：形态由**真实数据**定形——
  `result.summary.kind ＞ args.spec.kind/args.kind ＞ 工具兜底`；兜底不猜内容
  （generate/service 无 args ⇒ pending；asset ⇒ 通用"媒体产物"；job ⇒ "作业"）。
- 状态取自 block（`data-media-state`：running/ok/error/stopped；error 红、stopped 黄，
  宿主主题 token）。
- 图标改真实 SVG 形（image/audio/video/job/asset/pending 六形，零依赖纯元素）。
- 图像产物带 assetId 时经 `/media/objects/<assetId>` 取**真缩略**覆在图标上
  （与 Host asset list 的 objectUrl 同口径；onError 露出底形，不拿裂图冒充产物）。
- 判据 `m0_core.mjs --case ui-slots` 行内联断言升级为 M1 口径（兜底不猜/args 定形/
  result 定形＋状态＋缩略/错误态/SVG 图标，7 组断言＋anti-vacuity 沿用）。

**验证**：`node --check` 过；ui-slots case **16/0**（1 条活体浏览器 skip 为既有）；
client selfcheck **106/0**；run_all 与改动前基线逐项一致（M1 线 95/0；M0 线 37/6 预期红/0 失败；
各 gate 全 PASS；唯一 config-error 仍是既有的 m0_promptcaps 基线陈旧，归因见 §2）。

**生效方式**：纯 client 改动 ⇒ **刷新浏览器页面即生效**（无需重启 Host；3080 进程不动）。
旧会话的工具行会在刷新后按新逻辑重渲染。

**活体待验证**（刷新后）：
1. 图像生成/列出资产的工具行不再标"音频产物"；图像产物行出现真缩略图；
2. 失败的工具行红色"失败"态可见；
3. 缩略图 URL 鉴权：/media/objects 路由 WebAuthPolicy=required（token/cookie）——
   浏览器 <img> 同源请求若不带凭据会 401 ⇒ onError 露出底形（不裂图）。若活体见裂图，
   下一步给缩略 URL 补 token query（需先实证宿主 cookie 机制是否覆盖子资源请求）。