# 场景创作 UI 施工规格（W5/W6/W7/W8 客户端部分）

> 版本 v0.0（2026-12-09，lead 出规格，施工代理执行）。
> 上游文档：`docs/design-scene-creation.md`（方案）、`docs/plan-scene-construction.md`（计划）、
> `docs/prototype-scene-creation.html`（原型 v0.2，视觉与文案的唯一参照）、`docs/review-scene-pre-construction.md`（评审裁决）。
> 本文只写「客户端怎么接」，不重复方案论证。

## 0. 硬纪律（违反即红）

1. **唯一改动文件＝`dsh-media-core/client.js`**（浏览器产物，`window.__ModuleLoader__.load` 单工厂）。
   测试锚点改动另计：`test/` 下新增客户端用例文件可以，但**不许改现有 selfcheck 的既有判据**——
   只许**新增** case（`src/client/selfcheck.mjs` 加新 case 可以，改旧 case 的期望值＝红）。
2. **回归锚点不动**：`data-media-*` 属性、五页签（create/assets/queue/services/models）、
   `LIST_PAGE_SIZE=10`、`buildInstruction` 文本格式（`请调用 media_generate 工具，参数：…`）。
3. **诚实纪律**：数据缝缺席 ⇒ 空态明说「场景数据缝未接通」＋原因，**不许编数据、不许假装加载成功**。
   `status=done≠pass`、未知≠0。
4. 零依赖、ESM、中文注释、house style（`h()`、`PS.*` 样式表、`tk(t, key)` 取词、DICT en/zh 对称）。
5. 新文案进 DICT（en/zh 两语都要），不许硬编码中文绕过 i18n（批次 E 教训）。
6. **不许起服务器、不许重启 3080**；自测用 `node src/client/selfcheck.mjs`＋新增用例；
   真机 e2e 由 lead 在 3083 做。

## 1. 宿主侧已就绪的缝（你只管消费）

- `remote.media.scene(args)`（已加进 `REMOTE_METHODS` 与宿主 descriptor）：
  - `list` → `{scenes:[{sceneId,type,title,status,stepIndex,stepCount,budgetUsed,budgetCap,updatedAt}]}`
  - `get{sceneId}` → `{scene}` 全记录（含 `data`、`assets`、`gates`、`reshoots`）
  - `create{type,title}` → `{scene}`；type ∈ `video-free|mv|music|theater`
  - `advance{sceneId,decision,note}` → `{scene,nextStep}`；user gate 只认 `approved`，其余抛 `GATE_PENDING`
  - `charge{sceneId,costMs}`、`add-asset{sceneId,assetId,role,shotLabel,origin}`、
    `set-data{sceneId,data}`（一层合并写，分镜表/歌词持久化用）、`stall-check`、`registry`
  - `registry` → `{registry:[{type,title,steps:[{id,title,gate:{kind}},budgetCap]}]}`（**数组**，2026-12-09 w5-ui 实测口径修正：scene-engine.mjs registry() 返回数组，非 keyed object；客户端 normalizeSceneRegistry 两形都收）。theater 原 steps 空＝P2 占位；**2026-12-09T20:5x w17 推翻＝live 五步链**（分集大纲/分集分镜/单集循环/分集评审/集链收片；集迭代＝客户端集光标＋data.episodes 顶层键＋shotLabel E{no}-镜{k} 分组，零新引擎原语）。
  - **typert 包装注记（w5-ui 实测）**：浏览器通道经 typert 网关返回 `{ok:true,value}` 包装，fetchList 解包后才是上述形状；host 工具 payload 自带顶层 `ok:true`。不经网关的 mock 必须复刻 `{ok,value}` 包装，否则解包落空。
- 资产：`remote.media.asset({action:'list',kind,role?,scene?,limit})`（role/scene 过滤已声明；索引路径宿主侧在途，**缺席时回退全量＋客户端过滤 role**，别假设索引一定在）。
- 生成：场景面**不出网**。生成步骤＝构建 `media_generate` 指令文本经 `props.send(text)` 喂会话
  （与标准创作同一文本格式，回归锚点要求）。
- `props` 可用：`t,lang,send,loadCaps,loadRefs,ingestRef`；**你会拿到新增的 `loadRemote(method,args)`**
  （lead 在 inject 工厂 base 里加：`loadRemote: (m,a)=>fetchList(m,a)`——这一行也由你加，位置见 §3）。

## 2. 信息架构（Q3 默认 A：场景＝创作 TAB 内子页签）

创作页签顶部加分段控件：`[标准创作 | 场景创作]`。切到场景创作 ⇒ 渲染 `SceneStudio`，标准表单整块让位。
**不加第六页签**（五页签锚点不动）。

SceneStudio 三视图：`home`（四类型卡＋我的场景入口）/ `list`（场景列表）/ `wizard`（步骤向导）。

## 3. 改动点清单（client.js）

1. inject 工厂 base props（≈行 3307）：`base` 对象加 `loadRemote: (m, a) => fetchList(m, a)`。
2. `CreatePanel`（≈行 1640）：顶部加分段控件（useState `mode`）；`mode==='scene'` ⇒
   `return h(SceneStudio, { ...props, back: () => setMode('std') })`。分段控件锚点：
   `data-media-create-mode="std|scene"`。
3. 新函数 `SceneStudio(props)`（放在 CreatePanel 之前）：
   - state：`view, registry, scenes, current, images, busy, error, rows(分镜表本地编辑态)`。
   - mount effect：并发取 `registry`＋`list`＋`loadRefs()`（图像）；任一失败 ⇒ `error` 明说，不白屏。
   - home：四类型卡（registry 的 title＋步数＋状态徽章；**theater 卡显示「P2 规划中」徽章，
     create 按钮禁用＋note 明说**——诚实，不假实现）；「我的场景（n）」按钮进 list。
   - list：行＝type 徽章＋title＋status 徽章＋`stepIndex/stepCount`＋预算条＋**续做**按钮；
     `stalled` 徽章红色明说（G1 停摆上屏）。
   - wizard：步骤条（registry steps，当前高亮、已过打勾）＋按 `(type, stepId)` 渲染步骤体＋
     底部按钮区（推进/拍板/挂账）。
4. 步骤体渲染器（按类型最小可用，文案对齐原型屏②③④）：
   - `video-free`（3 步，registry 实测口径：board→shoot→review）：
     - board（分镜，user gate）：分镜表行编辑器（每行：镜内容 input＋时长 input＋锚点图 select（images）＋派生模式徽章
       `t2v/i2v/r2v` 按锚点数自动标）；`保存分镜`＝`set-data{rows}`；`提交分镜`＝gate user ⇒
       拍板按钮（approved）后 `advance`。
     - shoot（单镜循环）：每行 [生成指令]（构建 media_generate 文本经 send）＋[挂账 take]（`add-asset` role=take
       shotLabel=镜号）＋[评审通过]（gate 拍板）。
     - review（收片，user gate）：take 清单展示＋拍板（approved）后 advance 至 completed。
   - `mv`（7 步）：song（曲库 select：`loadRemote('asset',{kind:'audio'})`，缺席 ⇒ 诚实空态）／
     cast（图像 select＋consent 勾选 note）／portrait（i2v 指令＋首帧 grid：role=frame 资产四列格
     （手机两列）＋选定 `add-asset` role=anchor＋gate 拍板 fix-anchor）／script（textarea＋set-data）／
     board（同 video-free）／shoot（同）／film（criteria 清单展示＋gate 拍板）。
   - `music`（6 步）：lyrics/style/brief 表单＋set-data；生成步＝send 指令；take 评审同 shoot。
   - `theater`：live 五步链＋集光标迭代器（data-media-theater-* 锚点族；空大纲拍板禁用＝诚实；跨集锚点 viewRefs 基线）。原「steps 空⇒P2 note」口径被 w17 推翻。
5. **W8 双形态**：容器宽＜720px 或 `matchMedia('(pointer:coarse)')` ⇒ 手机规则：
   分镜格 4 列→2 列、步骤条横排→纵排、主按钮全宽、触控目标≥34px。锚点 `data-media-form-factor="pc|phone"`。
6. DICT 新词（en/zh）：场景创作/标准创作/我的场景/续做/停摆/拍板通过/P2 规划中/数据缝未接通 等。

## 4. 验收（施工代理自测）

- `node src/client/selfcheck.mjs` 全绿（既有 106＋新增）。
- 新增客户端用例（`test/scene-ui.test.mjs` 或 selfcheck 新 case）至少覆盖：
  ① 分段控件切换不破坏标准创作表单（锚点仍在）；② seam 缺席 ⇒ 空态文案出现（不白屏不编数）；
  ③ registry 渲染四卡＋theater P2 徽章；④ 手机形态格数切换；⑤ 分镜表 set-data 往返（mock remote）。
- `node tools/test_all.mjs` 在你收尾时由 lead 跑（你只跑客户端侧）。
- 完成后报：改动行摘要＋新增 case 清单＋截图不可得时以锚点 DOM 断言代替。

## 5. 不许做

- 不许改宿主侧文件（src/**、index.mjs）——缝已就绪；发现缝缺 ⇒ 报 lead，不自己补。
- 不许重启 3080/3083；不许起新服务器。
- 不许把 theater 做成假可用（P2 徽章＋禁用按钮＝正确实现）——**2026-12-09T20:5x 用户拍板推翻 P2：w17 做成 live 五步链，假可用纪律转义为「空大纲不冒充拍板过」**。
- 不许为过测改旧判据。