# 自研 DSH 插件维护说明

这个目录是**所有自研 DSH 插件的唯一源码存放处**。各主机（GeekPro、DGX、Windows 便携机）
`node_modules` 里那些只是部署副本——以前 `web-search-localxng` / `web-search-searxng`
就只存在于主机安装目录，仓库里一份都没有，主机重装即丢。现在起以本目录为准。

## 目录里有什么

| 插件 | 版本 | 作用 | 主机上的部署位置 | 启用方式 |
| --- | --- | --- | --- | --- |
| `dsh-media-core` | 0.3.1（private） | 多模态生成 Host 内核＋媒体面板：图/视频/音乐/配音的 GenerationSpec 校验、run 状态机、租约配额、显存准入、落库/发布闸门与两本账；video 双引擎（ComfyUI 本机 h3 / ltx-2.5）含 i2v／r2v（h3 主体参考 1..9 张）；面板资产库（分页/删除/放大/下载桥）；**新机器面板内 GUI 配置开箱可用**（服务/模型/凭据就地增删改，查询与设置同面，见「多机部署」） | `<DSH_HOME>/profiles/web/node_modules/@local/dsh-media-core`（本机为 pnpm link 直指本目录） | web profile 注册（plugin_manager / `cordis.patch.yml`） |
| `dsh-usage-stats` | 0.1.3 | 流量统计：聚合 `$DSH_HOME/sessions`（未设才退 `~/.dsh/sessions`）会话日志 token usage，日期范围查询＋年/月/日 × 模型 × 项目堆叠图＋汇总卡片＋会话排行，只读 | 同上（`@local/dsh-usage-stats`） | 同上 |
| `dsh-device-manager` | 0.1.6 | 安卓测试机（adb）发现 / 状态面板 / 调试消息注入；设备清单进系统提示词（模型自己知道有哪几台）；DSH Web 顶栏手机图标 + DSH-Phone 原生面板共用 | 同上（`@local/dsh-device-manager`） | `profiles/web/cordis.patch.yml` 追加 `install/device-manager.cordis-insert.yml` |
| `dsh-skill-media-studio` | 0.0.0（private） | 媒体 Studio 四份剧本 skill bundle（eval / music / style-packs / storyboard），剧本正文不进常驻提示词、按需加载 | 同上（`@local/dsh-skill-media-studio`） | web profile 注册 |
| `web-search-localxng` | 0.3.0 | 免 key 直连多引擎中文搜索（bing_cn / baidu / sogou / so360 / quark / chinaso），带熔断与窗口预算；**全量可配置**：引擎开关、单引擎限额（`budgets`，0=不限，未列出回退风险分级默认）、窗口长度、合并权重、超时；**GUI 配置面**（0.3.0：插件详情页「配置」区，`plugins.bundle.config`＋`plugins.row.config` 双插槽＋configForms 草稿式保存，见包内 README） | `<DSH_HOME>/profiles/node_modules/web-search-localxng`；`profiles/web/package.json` dependencies 有 `link:../node_modules/web-search-localxng`（无此 link 则「已安装插件」列表不显示） | GeekPro 用 `cordis.patch.yml` 的 insert 块；DGX 用 `profiles/web/package.json` 的 `dsh.profile.bundles` 列名 |
| `web-search-searxng` | 0.1.1 | 走自建 SearXNG 实例的搜索 provider（lib 默认**本机回环实例** `127.0.0.1:8080`；远程实例在本机 patch 配 `baseURL`） | `<DSH_HOME>/profiles/node_modules/web-search-searxng` | 同上（DGX 走 `bundles`；GeekPro 那台 searxng 行指向官方包 `@deepseek-ai/dsh-web-search-searxng`） |

两类插件的部署层不一样：`@local/*` 装在 **web profile** 里，`web-search-*` 装在
**profiles 共享层**。启用有两种等效机制——插件自带的 `cordis.patch.yml` 会在被
`bundles` 列到时把行插进服务树；profile 级 `cordis.patch.yml` 的 `- insert:` 块则可以在
插入的同时覆盖 config（预算、超时等）。

## 多机部署（可移植性纪律，2026-12-10）

插件包必须能直接部署到任何一台 DSH 机器，不靠到手改主机配置。三条纪律：

1. **包内 `cordis.patch.yml` 是主机中立基线**：不写后端地址、权重 sha、media 根目录这类
   主机事实。`dsh-media-core` 基线 `providers: []`／`models: []` ＝ 只挂工具面、不接后端
   （`media_generate` 明确报「无可用 provider」，绝不静默换后端）；护栏／免票／webServer
   等中立策略留在基线。
2. **主机特定配置放该机 `profiles/web/cordis.patch.yml` 的 id 定向覆盖段**。⚠ loader 方言：
   覆盖段的 `config` **整段替换、不深合并** ⇒ 必须重述该行需要的全部字段。DGX 实例：
   `install/media-core.dgx.cordis-override.yml`（仓库为准，已追加进本机 profile；新机器
   **不要照抄**——按该机真实后端/权重事实另写）。
3. **路径一律跟 `DSH_HOME` 走**：media 根由 resolveHome 按 `$DSH_HOME` → `ctx.storage.rootDir`
   → `~/.dsh/media` 解析（显式 `mediaRoot` 配置仍最优先）；usage-stats 会话目录
   ＝ `$DSH_HOME/sessions`（未设才退 `~/.dsh/sessions`）。`DSH_HOME` 由启动脚本声明
   （DGX systemd 环境、Windows `启动DSH.cmd`/`start-dsh-hidden.cmd` 都设了）。**禁止**在
   包内钉 `~/.dsh/...`——Windows 上 `~`＝`C:\Users\*`，会把数据写进 C 盘。

4. **recipe 内嵌的主机事实是 attest 证据，不是连接配置**：`providers/*/recipe.mjs` 里的
   host/base_url/权重路径是 Day-0 真机验证的历史记录（图 sha16 复现依赖原值，别"顺手清理"）；
   运行时连接一律走 provider `opts.baseUrl`（部署配置），与证据无关。

**新机器上手（0.3.1 起的主路径）：面板内 GUI 配置，不必手改 YAML**。包内基线 `providers: []`
是「开箱态」而不是「死路」——配置全部在**媒体面板内**完成（左侧栏「媒体」入口）：
**服务页签**管服务登记（就地添加/编辑/删除＋凭据 subsection），**模型页签**管模型登记
（就地添加/删除）——查询列表与设置同一面，不跳 DSH 全局设置：

- **添加服务**（服务页签「+ 添加服务」）：类型下拉来自内置目录（`src/provider-catalog.mjs`
  ——ComfyUI 图像／视频生成／ACE-Step 音乐／Kokoro 语音），选类型自动填模块路径与默认
  端口，用户不再手抄内部 spec；**baseUrl 填本机或远程已有服务都行**（如经 Tailscale 指到
  DGX 的 ComfyUI :8188 / ACE-Step :8900）。保存即登记＋即时注册（**免重启**），baseUrl 的
  origin 自动进 egress allowlist。「自定义（高级）」仍是手填 spec 的口子。列表行就地编辑/
  删除；已登记但未入注册表的行如实标「未注册」。凭据 subsection 同页（密钥只进凭据库，
  域里只存键名）。
- **登记模型**（模型页签「+ 登记模型」）：已知权重目录——acestep-v15-turbo /
  minimax-h3-fl2va-int8 / ltx-2.5-22b-distilled-nvfp4——sha256/bytes/许可是 2026-12-06
  实测/核定的**文件身份事实**（与 DGX 覆盖段同源，跟权重在哪台机器无关），一键填入；
  provider 表单里模型命中目录时保存会**自动登记**（返回值 `modelAutoRegistered`＋界面
  提示），免手抄 64hex。目录没有的权重（如 kokoro-82m）**不进目录、不编数**——手填或
  留空（unobserved）。模型页签双账同页：上＝服务侧观测（在库/最近可见），下＝部署侧
  登记（persist 闸门对账真值）——两源各表各的，不互相冒充。
- **空态引导**：服务/模型清单空时直接给页内按钮的指引文案；注册表为空时系统提示词与
  `media_generate` 的 BAD_SPEC nextAction 也指向同一条路（agent 能照着引导用户配置）。

DSH 全局设置「Provider 凭据」页保留为第二入口（与面板共用同一批表单组件与 configApi）；
yml 覆盖段（第 2 条）仍是「机级事实/批量部署」的正解，但不再是新机器唯一配置入口。

实例：Windows 便携机（`DSH_HOME=D:\DSH\data`）裸部署新 tarball ⇒ 媒体字节落
`D:\DSH\data\media`、会话统计读 `D:\DSH\data\sessions`，不接任何后端；要接后端走上面
GUI 配置（该机若有 ComfyUI／ACE-Step，或填远程已有服务地址），机级事实/批量部署再按
第 2 条写覆盖段。searxng 基线默认本机回环实例
`http://127.0.0.1:8080`；远程实例（如 GeekPro → DGX `100.81.83.59:8080`）在本机 patch 配
`baseURL`（见 `install/search-providers.cordis-insert.yml`）。

## 近期优化摘要（2026-12-08/09，commit `70dc02f` 等）

### dsh-media-core（多模态生成）

- **h3 i2v 闭环**：带 `refAssets` 未显式给 `recipeId` 时 `resolveRecipe` 按引擎确定选 i2v
  配方（h3=`minimax.h3.fl2va.i2v` 首帧条件化 / ltx=`ltx25.distilled.nvfp4.i2v`）；旧路径
  `found[0]`=t2v 截胡＋旧提示误导已修。活体判据与抽帧记录见 `docs/agent-media-flow.md` §8
  （run `mr-lvet3b`，5.167s，血缘带权重 sha 与参考图 parentAsset）。
- **h3 r2v 主体参考（2026-12-09，attest m7）**：`minimax.h3.fl2va.r2v`——参考图 1..9 张
  （节点 autogrow max=9；compile 按实际 refs 数裁剪模板预接的 9 张）、**必须显式 recipeId**
  （带 ref 的自动选只覆盖 i2v，首帧 vs 主体参考语义不同不替用户挑）；prompt 用 `<Picture i>`
  按序指名每张图片（1-based，节点 description 约定）；`refImageSize=match|max`（默认 match
  模板锁）。能力声明 modes/maxRefsByMode/needs/declaredParams 全派生自注册表；UI 创作面
  r2v 多选上限读能力组。取证跑（真 compile 链＋comfyCommit 活体对账）见
  `docs/attest/m7-h3-r2v-2026-12-09.json`。
- **本地全部免票**（用户裁决 2026-12-09）：`config.exemptLocal=true` 且对端是 loopback
  ⇒ 确认票自批 `decisionBy='local-exempt'`（票照出照消费、日志留痕）；端点解析不到
  fail-closed 照走人工审批。
- **默认优先（prefs）**：会话级优先、全局兜底；读写两侧归一注册表键；model 从死字段变
  可用（未显式给时注入 `providerParams.model`）；主动入口 `config{prefsGet|prefsSet}`
  （prefsGet 只读闭集可匿名，prefsSet 照旧要 cookie）。
- **模型自动补位**：未显式给 model ⇒ 按能力矩阵自报权重标签对 `media_models` 唯一登记注入；
  0 条/多条不补，留给 compile 响亮拒。`defaultsApplied` 明说补位来源（含修掉的
  generateBody 漏解构静默吞明说问题）。
- **提示词扩写审计**：`src/core/prompt-guides.mjs` 模型定制档案（h3=prose/en、ltx=prose
  i2v 只写运动、qwen-image=tags…）＋ `config{promptGuides}` 只读查询 ＋ 能力行挂
  promptStyle token ＋ `spec.composition.promptExpansion={original,guide,style}` 审计位。
- **媒体面板**：资产 10 条/页倒序分页、两步确认删除、图片点击放大；参考图可选源＝
  上传/拍照/系统选图桥；APK 下载劫持接线（带扩展名导出链接＋`fsPath`/`downloadName`，
  对象 id 冒号/横杠形归一）；`media_root` 钉死 `~/.dsh/media`（对象字节不再劈两处；
  2026-12-10 起改为 `$DSH_HOME` 派生，见上文「多机部署」）。
- **账本与闸门**：`media_runs`/`media_assets` 两本账；persist 四形态归一、publish 可见性
  门、gc 四步回收（软删→引用计数→TTL→物理删）。

### dsh-usage-stats（流量统计）

只读聚合 `$DSH_HOME/sessions`（默认 `~/.dsh/sessions`）的 token usage：日期范围查询（`?from=&to=`，
上海时区含两端）、年/月/日 × 模型 × 项目堆叠图、汇总卡片（请求数/输入/输出/缓存读/命中率）、
会话排行 Top30、下钻；单文件 mtime+size 增量缓存、聚合缓存按区间键控；
`GET /usage-stats/report`（匿名只读，`?force=1` 重扫）。口径细节见其 README。

### dsh-device-manager（设备管理，0.1.6）

设备清单（序列号/adb 目标/通道/可用性）进系统提示词段＋`adb_devices` 工具九动作
（list/scan/status/inspect/compose/inject/name/prompt/doctor/history），模型不再凭记忆猜
设备；0.1.5 修 Web 面板实底与 POST 收口（`handler:` 注册）。

### DSH-Phone（APK 侧配套优化，仓库上级目录 `lib/`）

- **系统选图桥**：页面 `callHandler('onMediaPickRequest')` ⇒ App 开系统拍照/相册 ⇒
  选完 base64 经 `window.__dshMediaPick.deliver(requestId,…)` 回写页面入资产库（图不过模型输出）。
- **下载劫持**：artifact 桥认带 `data-file-path`/`title` 的完整路径 chip，按扩展名判资源型
  ⇒ SFTP/DownloadManager 真下载（对象库文件名无扩展名，靠导出链接补后缀）。
- 近期发版 v0.2.8/0.2.9：冷启动 401 鉴权自愈（cookie 名反查＋认正文）、顶栏资源监控仪表盘。

## 其它相关文件

- `install/device-manager.cordis-insert.yml` —— 设备管理插件的完整注册块（含全部 config）。改配置改这份并同步到主机，别只改主机那份。
- `install/search-providers.cordis-insert.yml` —— 搜索 provider 的注册块与默认引擎选择。
- `install/media-core.dgx.cordis-override.yml` —— media-core 的 **DGX 机级覆盖段**（后端/模型登记/护栏全量）。只是 DGX 实例模板，新机器别照抄。
- `tools/pack.mjs` —— 打安装包。
- `dist/` —— 打出来的 `<name>-<version>.tar.gz` + `SHA256SUMS.txt`，跟 `apk/` 一样入库保存。
- `../docs/dsh-device-manager-plugin-plan.md`、`dsh-device-manager-selftest-report.md` —— 设备管理插件的设计与自测记录。

## 文档地图（2026-12-09 体检后）

**现行文档**（活着、要维护、改了要同步）：

| 文档 | 职责 |
| --- | --- |
| `README.md`（本文件） | 插件清单 / 部署流程 / 主机清单 / 已知的坑 |
| `docs/agent-media-flow.md` | 多模态生成标准流程、失败分类学、prefs 契约红线、重启韧性 SOP |
| `docs/build-tracking-2026-12-07.md` | 进度台账（**单一事实源**，P0/P1/P2 状态看它） |
| `docs/design-implementation.md` | 实现级设计与任务拆分。⚠ `tools/accept/m0_schemas.mjs` **运行时读取**它（M0-06 判据行），删了验收门直接红 |
| `docs/dsh-multimodal-studio-plan.md` | master plan（P2/M4 未开工项的规格源；§22 引 `.research/` 取证件） |
| `docs/design-scene-creation.md` | 场景创作方案 v0.1（场景创作 TAB：行业调研＋四路评估＋音乐/MV/剧场/视频自由场景设计＋§5.9 双形态适配＋§5.10 资产双模式语义；**待拍板**，开放问题在其 §7）；配套原型 `docs/prototype-scene-creation.html`（PC/手机双形态可点线框） |
| `docs/plan-scene-construction.md` | 场景创作施工计划 v1.0（W0–W10 工作包＋B1–B4 批次＋关键路径＋决策门 Q1–Q7 默认值与切换成本＋验证/回滚矩阵；主会话顺序施工纪律） |
| `docs/review-scene-pre-construction.md` | 施工前评审报告 v1.0（14 条承重声明验真表＋F1–F12 发现与处置＋**有条件 GO**：条件＝F11/F12 挂门、W0 基线先入库） |
| `docs/failure-analysis-avoidance.md` | 失败归因与规避 v1.0（MusicBox/X-Theater 中道难继四层归因；**L2「失去可验证性」为主死因**；覆盖映射＋G1–G8 补丁已落盘计划/方案） |
| `docs/spec-scene-ui.md` | 场景创作 UI 施工规格 v0.0（W5–W8 客户端部分：宿主缝消费清单＋改动点＋验收；施工代理接手用） |
| `docs/decisions-scene.md` | 场景创作项目决策记录（Q1–Q7 拍板状态分册：已决/待定/默认生效不装已决＋m8 spike 留空位＋G1–G8/红登记册口径＋机检终态证据链） |
| `design-media-config/DESIGN.md`（+ `prototype.html` 评审件） | 图形化配置 + 一键创作设计记录 |
| 各插件 README | 口径细节（主 README 只管部署与横切面） |

**历史存档**（只读、不再更新）：

- `docs/review-2026-12-03.md`、`docs/review-2026-12-07-expert-assessment.md` —— 两轮评审记录（审计链）。
- `docs/assessment-ui-direct-p0-2026-12-08.md` —— UI 直连 P0 时点评估（部分被 P1-1 裁决取代）。
- `docs/design-ui-direct-generation.md` —— 设计方案快照（文首有落地/冻结标注）。
- `docs/archive/build-plan-m0.md`、`build-plan-m3.md` —— 已完结里程碑的施工计划（代码注释里的判据出处）。
- `docs/attest/` —— 真机证据 JSON + 人读 NOTES（证据存档，不随文档清理删）。
- `docs/phone/` —— `tools/md2phone.mjs` 生成的手机版 HTML；改了 md 后重跑一次即可。
- `usage-report.md` / `usage-report.csv` —— `tools/usage-report.py` 的生成快照（12-05 数据；已改为不入库，活体报表见 dsh-usage-stats 插件）。

**已清理**（2026-12-09 体检）：2026-12-06/07/08 的 5 份 HANDOFF 交接文档已删——有效结论分别沉淀进
build-tracking §4、`agent-media-flow.md` §7 与本 README（出处存 git 历史）；根目录 20 份调研副本已清
（15 份与 `.research/` 逐字节相同、5 份 404 残片；4 份孤本移入 `.research/`）。

> **不要把主机上整份 `cordis.patch.yml` 拷进仓库**：里面 `- id: web-search-deepseek`
> 那行是明文 DeepSeek apiKey。要保存配置只摘需要的块，密钥走 DSH 凭证库
> （`refs.DEEPSEEK_API_KEY`）。

## 主机清单

| 主机 | 系统 | 地址 | 登录 | DSH 启动方式 | adb |
| --- | --- | --- | --- | --- | --- |
| Liang-GeekPro | Windows | Tailscale `100.100.140.75` | SSH 密码 | `dsh web --no-open`，`DSH_HOME=C:/Users/jianz/.dsh`，只监听 `127.0.0.1:3080` | `C:\Users\jianz\AppData\Local\Android\Sdk\platform-tools\adb.exe` |
| gx10-85f3 (DGX) | Linux aarch64 | Tailscale `100.81.83.59` | SSH key：`C:\Users\jianz\AppData\Local\NVIDIA Corporation\Sync\config\nvsync.key`，用户 `jianzengliang`（`~/.ssh/config` 里的 `sync-DgxSpark`） | `~/.npm-global/bin/dsh web --trusted-host 100.81.83.59:3080`，只监听 `127.0.0.1:3080` | `/usr/bin/adb`（1.0.41） |
| DESKTOP-6FUG6I7（Windows 便携机） | Windows | Tailscale `100.121.161.38` | SSH（`~/.ssh/config` 别名 `win`） | `D:\DSH` 便携安装：`启动DSH.cmd`／`start-dsh-hidden.cmd`（开机自启走后者），设 `DSH_HOME=D:\DSH\data`，只监听 `127.0.0.1:3080`；2026-12-10 已升级 `@deepseek-ai/dsh` 0.2.2-rc.5 → 0.2.3-alpha.4 | 未接（未验证） |

三台都只监听回环，DSH-Phone 通过自己的 SSH 隧道实例访问，所以插件装在哪台，
那台就是 adb 发现设备的主机。

> **GPU 调测机角色（2026-12-04 变更）**：GeekPro（RTX 5060 Ti 16G）降为**备用机**——只做工作流/模型加载调试，且须先获用户明确授权；主调测机改为 **DGX Spark（本机 `gx10-85f3`，GB10 统一内存）**，ComfyUI 工作流走本机。完整纪律、显存口径与当前缺口见 `docs/design-implementation.md` 顶部"机器拓扑变更"。

**GeekPro 的坑**：`C:\nvm4w\nodejs` 那个 junction 指向已删除的 `nvm\v25.2.0`，
记录的启动命令会秒退。手动起要用
`C:\Users\jianz\.workbuddy\binaries\node\versions\22.22.2-6\node.exe`
跑 `...\@deepseek-ai\dsh\lib\bin.js web --no-open`，并设 `DSH_HOME=C:/Users/jianz/.dsh`、
`NODE_OPTIONS=""`。另外在 SSH 会话里起的进程会随会话一起死，要用
`Invoke-CimMethod -ClassName Win32_Process -MethodName Create` 脱管启动。

## 日常维护流程

1. **改源码**：只改 `plugin/<name>/` 下的文件。
2. **bump 版本号**：改 `package.json` 的 `version`。不改版本号就无法判断主机上跑的到底是哪一份——这是之前排查 404 时最费时间的地方。
3. **机检**：统一入口在 `plugin/` 根——`npm test`（＝`node tools/test_all.mjs`）跑三段：
   8 个 selfcheck（dsh-media-core/src 下 core/worker/client/tools/admission/fleet/music/comfyui）
   ＋ run_all M0 ＋ run_all M1，全绿约 30 s。快面（只自检，离线、CI 硬门禁用的就是这段）：
   `node tools/test_all.mjs --only selfchecks`；单独验收门：
   `node tools/accept/run_all.mjs --milestone M0 --no-net`（M1 同理）。
   CI：硬门禁 `tool/ci_media_gate.sh`（仓库根；node --check＋deps_guard＋m0_schemas＋selfchecks，
   拦合并），预警 job `media-ci.yml` 跑 `node tools/test_all.mjs` 全量（不拦合并）。
   设备管理插件另有 `tools/selftest.mjs`。
4. **打包**：`node plugin/tools/pack.mjs`（可跟目录名只打一个），产物进 `plugin/dist/`。
5. **部署到主机**（见下面命令），然后**重启 DSH 或在插件管理里把该插件关掉再打开**——
   宿主在插件激活时才组装服务端并打包 `client.js`，不重启的话磁盘上的新文件不会生效。
   重启会打断正在跑的会话，动手前先看主机上有没有活跃 turn。
6. **验证**：Web 面板看顶栏入口和列表；设备管理还可以直接
   `GET /adb-devices/list?action=list` 数设备条数。

### 部署：GeekPro（Windows）

```powershell
# 在 GeekPro 上执行（$DSH = 'C:\Users\jianz\.dsh'）
tar -xzf C:\Users\jianz\tmp\dsh-device-manager-0.1.6.tar.gz `
    -C $DSH\profiles\web\node_modules\@local
# 注册块：确认 profiles\web\cordis.patch.yml 里有 install\device-manager.cordis-insert.yml 那段
```

### 部署：DGX（Linux）

```bash
mkdir -p ~/.dsh/profiles/web/node_modules/@local
tar -xzf /tmp/dsh-device-manager-0.1.6.tar.gz -C ~/.dsh/profiles/web/node_modules/@local
grep -q dsh-device-manager ~/.dsh/profiles/web/cordis.patch.yml || {
  cp ~/.dsh/profiles/web/cordis.patch.yml ~/.dsh/profiles/web/cordis.patch.yml.bak-$(date +%Y%m%d-%H%M%S)-pre_dm
  printf '\n' >> ~/.dsh/profiles/web/cordis.patch.yml
  cat /tmp/device-manager.cordis-insert.yml >> ~/.dsh/profiles/web/cordis.patch.yml
}
node --check ~/.dsh/profiles/web/node_modules/@local/dsh-device-manager/index.js
```

搜索插件同理，只是目标目录换成 `~/.dsh/profiles/node_modules/<name>`，启用改在
`profiles/web/package.json` 的 `dsh.profile.bundles` 数组里加名字。

### 从主机抢救源码

主机上若出现过仓库没有的改动（直接在安装目录改过），拉回来覆盖 `plugin/<name>/`，
然后照常 bump 版本、打包：

```bash
ssh -i "<nvsync.key>" jianzengliang@100.81.83.59 \
  "tar czf - -C ~/.dsh/profiles/node_modules web-search-localxng" > web-search-localxng.tgz
```

## 已知的坑（都踩过，别再踩）

- **HTTP 404**：主机进程启动时间早于插件注册块，或路由压根没注册。注意 webServer 的
  鉴权门对**所有**未匹配路径都回 401，收到 401 不能证明路由存在。
- **POST 405**：`webServer.register` 用 `resource:` 注册的路由按设计只应答 GET/HEAD，
  其它方法在匹配之前就 405。要收 POST 必须注册 `handler:`。
- **响应发不出去**：`res.end()` 只吃 Buffer/Uint8Array，`await response.arrayBuffer()`
  拿到的是 ArrayBuffer，得 `Buffer.from(...)` 包一层。
- **面板恒显示 0 台设备**：`handle()` 返回的是 RPC 双层信封 `{ok, value:{ok, text, data}}`，
  HTTP 通道也带这层壳，客户端不剥就永远读不到数据。
- **设备重复显示**：某轮拿不到 `ro.serialno` 时会按 `tmp:<host:port>` 建身份，同一端点
  上一轮可能已挂在真实设备下——`lib/registry.js` 的 `ownerOfEndpoint()` 负责并回去。
- **改完不生效**：见上面第 5 步，插件激活时机问题，不是代码问题。媒体面板的 `client.js`
  是浏览器侧产物，服务端改动要插件重载/重启，客户端改动要刷新页面——两者缺一不可。
- **媒体面板 401**：`/media/panel/*` 的 GET 只读闭集（list/get/config.prefsGet 等）匿名；
  **POST 一律要会话 cookie**（自签 cookie 与浏览器登录态等价，同一 secret HMAC，见
  `docs/agent-media-flow.md` §1）。收 401 先怀疑没带 cookie，别急着怀疑路由。
- **h3 竖幅分辨率封顶**：3:4 竖幅参考图下 adapt_canvas 短边 768 封顶 ⇒ 出片 576×768
  （请求 864×1152 只降不升）；要更高分辨率换更方/更横的参考图或走 ltx 1024 档。
- **git 仓库根在工作区上一级**（`DSH-Phone/.git`）：agent 会话在 `plugin/` 工作区里
  `git commit/push` 会撞 `index.lock` 权限不够——要更宽沙箱权限或到仓库根执行。
