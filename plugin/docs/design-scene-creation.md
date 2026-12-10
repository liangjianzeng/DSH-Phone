# 场景创作方案 v0.1（媒体面板 · 场景化创作 TAB）

> 对象：在保留现有「标准接口生成」创作页签的前提下，新增**场景创作**——按具体业务流
> （音乐场景 / MV 场景 / 剧场场景 / 视频自由创作）组织的多步创作向导。
> 状态：**第一版方案，未动源码**。本文 = 现状盘点 + 行业调研 + 四路评估 + 方案设计 + 分期。
> 配套可点原型：`docs/prototype-scene-creation.html`（六屏线框＋PC/手机双形态切换，供理解对齐核对；
> 屏⑥为四路对位核对表；手机形态规则见本文 §5.9）。
> 关联：`docs/dsh-multimodal-studio-plan.md`（主规格，§3.7/§14 场景＝剧本 bundle）、
> `.research/fact-sheet-legacy-repos.md`（三仓事实清单）、
> `~/MusicBox/docs/musicbox-mv-face-preservation-plan.md` + `spikes/SP6_mv_face_preservation.md`（保脸实证）、
> `~/MusicBox/docs/musicbox-phase2-mv-plan.md`（MV 六步）、`~/MusicBox/docs/musicbox-mv-finish-line.md`（成片判据）、
> `docs/agent-media-flow.md`（i2v/r2v 实跑记录）、`docs/attest/m6-h3-i2v-2026-12-08.json`、`m7-h3-r2v-2026-12-09.json`。
> 证据等级沿用本仓惯例：**[S]**=读过源码/实跑记录 · **[D]**=文档或网页原文 · **[M]**=推断。

---

## 0. 一句话结论

> **四路成立，但不应做成四个平行入口。** 正确组织是两层：
> **生成面**（T2V/I2V/R2V 三模式，配方注册表已就位，不动）× **流程面**（场景＝向导状态机，
> 新增）。用户提出的第四条路「多场景化抽帧」不是第四种生成模式，而是**把三条生成模式串成
> 多镜头流程的展开链**——它是本方案的核心增量，也是 MusicBox/X-Theater 用真金白银的 GPU
> 时长验证过的那条链。保脸不靠单点银弹，靠三层：**生成层锚定（首帧条件化/主体参考）→
> 校验层逐镜评分（抽帧+身份分）→ 修复层降级链（补拍/B-roll/换脸兜底）**；行业头部产品
> （商汤 Seko、字节 Seedance/即梦、生数 Vidu、快手可灵）全部是这个叠层结构，没有例外。

---

## 1. 背景与目标

### 1.1 现状（标准接口生成）

媒体面板创作页签（`client.js` 创作 TAB，2026-12-06 P0 起）是**标准接口生成**形态：

```
类型(kind) → Provider → 模型 → 模式与配方(融合两级控件) → 参考图宫格 → 参数(分辨率/时长/参数网格) → 提示词 → [预估] → 生成
```

- 提交路径：表单 → `buildInstruction()` 拼 `请调用 media_generate 工具，参数：{…}` → 喂当前会话
  agent → agent 调 `media_generate` → 确认票（本地后端 `exemptLocal` 免票）→ 队列 → 资产落库。[S]
  （`client.js:2077-2103`；「一操作两调用者」的 Host 方法 `kernel.callHost('generate')` 已在位。）
- 配方注册表（`src/providers/video-gen/recipe.mjs`）：h3 t2v/i2v/r2v + ltx t2v/i2v，全部带
  `defaultResolution/defaultLength/maxRefs` 与三重锁。[S]
- **r2v 已落地并取证**（attest m7，2026-12-09）：`minimax.h3.fl2va.r2v` 主体参考 1..9 张、
  prompt 用 `<Picture i>` 按序指名、`refImageSize=match|max`。[S]
- **i2v 已闭环**（attest m6 + `agent-media-flow.md` §8）：h3 首帧条件化实跑 5.167s 成片，
  首帧=参考图、主体跨帧一致。[S]
- 资产库：8 张存储域（assets/models/services/quota/runs/stats/config/review），内容寻址、
  血缘 `parentAssets`、consent/TTL、publish 闸门、评审卡（accept/reroll/variation/publish/retry-with-model）。[S]
- 技能剧本：`dsh-skill-media-studio` 四份（storyboard/music/eval/style-packs）——**剧本层已有，
  但没有人驱动它走多步流程**。[S]

### 1.2 目标（本次任务）

1. 标准 TAB **原样保留**（含用户点名的待改项：Provider 标签目前显示英文，后续批次本地化）。
2. 新增**场景创作**：按业务流组织，参考 MusicBox 场景化创作（音乐）、X-Theater 剧场场景创作、
   MusicBox MV 场景创作。
3. 视频场景必须覆盖：**T2V 自由创作**（提示词实现角色与场景剧情）、**I2V**（已有图作首帧定角
   定场景剧情）、**R2V 保脸链**（I2V 图首帧生视频保脸 → 该视频样本多场景化抽帧），
   即用户提出的**初步四路**。
4. 回答「行业是怎么做的」，并对四路做评估，产出可拍板的方案。

### 1.3 与主规格的关系

主规格 §3.7/§14 已裁决：**场景＝剧本 bundle**（preset 声明 + skill 剧本 + prompt/风格包 +
卡片模板参数 + 流程定义；**禁止**生成调用代码/UI 组件复制），M5 里程碑 `dsh-scene-musicbox` /
`dsh-scene-xtheater`。本方案是那条裁决在「面板场景创作 TAB」上的**具体化设计**，不另起炉灶：
场景 TAB 是剧本 bundle 的 GUI 驱动面，生成仍全部走 `media_generate` 单一事实源。

---

## 2. 现状盘点：已有什么、缺什么

| 能力 | 现状 | 证据 | 场景层缺口 |
|---|---|---|---|
| 单产物生成（图/乐/视频/配音） | ✅ 真跑，配方注册表驱动 | attest m3–m7、`agent-media-flow.md` | 无（生成面不动） |
| T2V/I2V/R2V 三模式 | ✅ h3+ltx 五配方；模式由 ref 派生 | `recipe.mjs`、`capabilities` 面 | 无 |
| 资产库/血缘/consent | ✅ 8 域、内容寻址、publish 闸门 | 主规格 §6、`persist.mjs` | **缺「身份锚点固化」语义**（viewRefs/adopted 帧） |
| 抽帧派生物 | ⚠️ 视频有首帧海报（`preview.poster`），**无按时间轴抽 N 帧的派生通道** | manifest `preview` 块 | **缺**：ffmpeg 抽帧 worker + 派生资产血缘 |
| 身份校验（保脸评分） | ❌ 无（facegate/ArcFace 在旧仓，未下沉） | MusicBox `:8395`、X-Theater `runtime/facegate` | **缺**：v1 用 VLM 抽帧自评替代，facegate 列演进 |
| 多步流程状态机 | ❌ 无（评审卡是单产物粒度） | — | **缺**：scene 状态机（draft→步骤→拍板→完成） |
| 角色卡/场景卡（素材资产化） | ❌ 无（X-Theater 五域资产库未下沉） | fact-sheet §3.6 | **缺**：characters/scenes 语义 + 候选池状态机 |
| 多镜头合成（拼接/铺曲/字幕） | ❌ `compileShots` 存在但从未被调用（批次 C 已如实摘除死控件） | `client.js:1487-1491` 注释 | **缺**：compose 链（ffmpeg 能力探测纪律） |
| 技能剧本 | ✅ 四份在册 | `dsh-skill-media-studio` | 剧本在、**向导驱动不在**；需补场景化步骤映射 |
| 口型/对齐 worker | ❌ EchoMimic/SenseVoice 未下沉 | MusicBox `:8390/:8391` | P3（MV 演唱形态前置） |

**结论**：生成面（模式/配方/资产/评审/合规）已齐；场景层缺的是**流程编排、身份锚点、抽帧派生、
逐镜校验、多镜合成**五件事——全部是「把已有原子能力按业务流串起来」的活，不需要新引擎。

---

## 3. 行业调研：行业是怎么做的

### 3.1 场景化创作产品矩阵

| 产品 | 场景化形态 | 一致性/保脸手段 | 证据 |
|---|---|---|---|
| **Seko（商汤）** | **创编一体 Agent**：自然语言 → 剧本 → 分镜 → 成片一站式；多剧集生成（2025-07 上线）；「AI 剧组」 | **SekoIDX 人脸约束**——「让 AI 视频角色在 100 集中脸不变」；《婉心计》登抖音 AI 短剧榜第一 | [D] seko.sensetime.com、百度百科、今日头条 |
| **Seedance 2.0 / 即梦（字节）** | 导演级操控：音/视/图**全模态参考输入**；「动作模仿」＝1 张人物图 + 1 条参考视频 → 动态视频；数字人入口 | 多模态内容参考与编辑能力（官方称「业界最全面」）；统一多模态音视频联合生成架构 | [D] seed.bytedance.com/zh/seedance2_0、即梦百科 |
| **Vidu（生数科技）** | **参考生视频**（自称全球首个）；主体一致性为核心卖点；长视频生成与跨场景衔接（2025-03）；广告一键成片 Agent API | 参考图主体锁定（1..N 张）；Q3/Q4 模型 | [D] vidu.cn、vidu.com、platform.vidu.cn |
| **可灵（快手）** | 多图参考/主体参考、首尾帧、人脸库 | 多图参考 + 首尾帧条件化 | [D] kling.ai；[M] 细节未逐条核 |
| **Runway Gen-4** | 多主体参考（2025 底主打「可控性和一致性」）；References/Act-Two 线 | 多主体参考 | [D] cloud.tencent.com/developer/article/2513839 |
| **海螺/MiniMax H3** | 原生声画直出 + **h3-ref2va 主体参考保脸**（X-Theater 已用）；Agent 工作流 | 主体参考（ref2va）——**与本仓 h3 r2v 配方同族** | [S] fact-sheet §3.3；attest m7 |
| **Wan2.2（开源）** | 全球首个开源 MoE 视频模型、「完整电影控制」；ComfyUI 教程含**文生/图生/首尾帧**视频工作流；TI2V-5B 本地版 | 首尾帧条件化（开源栈的事实标准连镜头手法） | [D] docs.comfy.org/zh/tutorials/video/wan/wan2_2、wan22.io、github.com/Wan-Video/Wan2.2 |
| **Suno V6（音乐参照）** | 自定义模型（人声克隆/persona）、**续写 Extend、Cover、局部编辑（section editing）**、最长 8 分钟 | 自定义模型＝声音身份锚；段落编辑＝结构控制 | [D] suno.ing、platform.suno.com |
| **MusicBox（自有，已验证）** | MV 六步向导：选角→定妆→剧本→分镜→开机→成片；歌唱曲/纯音乐双形态 | **I2V 首帧一条生成内锁脸**（SP6 实证）+ facegate 逐帧评分 + inswapper 兜底 | [S] 本仓外 `~/MusicBox` 文档与代码 |
| **X-Theater（自有，已验证）** | 剧场八阶段卡链 C1→C8（立项→剧本→选角定妆→美术→分镜→关键帧→拍摄→合成）；13 lane；预算护栏；自动补拍≤2 | h3-ref2va 主体参考保脸 + facegate + 五域资产库（characters/scenes/canon） | [S] fact-sheet §3 |

**行业共识（三条）**：

1. **场景化是头部产品的共同形态**，且都在从「参数面板」走向「业务流向导/Agent」：Seko 的
   「剧本→分镜→成片」、即梦的「动作模仿/数字人」、Vidu 的「参考生视频」、Suno 的「段落编辑」
   都不是「类型→Provider→模型→配方」形态。**标准接口面不会消失，但不再是主入口。**
2. **一致性手段是叠层，不是单点**：主体参考生成（Vidu/可灵/h3-ref2va/Runway References）
   ＋ 首尾帧/首帧条件化（Wan2.2/可灵/海螺/即梦）＋ 身份校验门禁（SekoIDX 类）＋ 可选后期换脸。
   没有一家宣称单一技术解决保脸。
3. **多镜头连续性靠「锚点资产化 + 逐镜校验 + 人工拍板」**：CSDN 的 AI 短剧工业化综述
   （从「抽卡」到可控）点名三件事——**分镜表驱动、素材资产化、LoRA+参考图组合约束**
   （[D] blog.csdn.net/weixin_29046035/article/details/167355587，正文被安全验证墙拦截，
   仅摘要可用）；自有两仓的实证链（§3.2）与之一致。

### 3.2 保脸/一致性的技术路线（六条 + 自有实证）

| # | 路线 | 机理 | 行业对应 | 自有实证 |
|---|---|---|---|---|
| 1 | **首帧条件化（I2V）** | 把角色原图当首帧，**一条生成内**自洽，脸不漂 | Wan2.2/可灵/海螺/即梦的首帧·首尾帧 | **SP6 定档**：h3-fl2va I2V 首帧，抽帧 facegate 分 0.14–0.64，「打分起伏＝角度，不是换脸」；首帧 0.9972；三场景（海滩/霓虹街/森林）换景全部成立 [S] |
| 2 | **首尾帧链接** | 上一镜尾帧＝下一镜首帧，镜头间连续性 | Wan2.2 首尾帧工作流、可灵首尾帧 | 未在本栈实跑（ltx/h3 配方无尾帧语义）；[M] 列为候选增强 |
| 3 | **主体参考（R2V 族）** | 参考图＝「画的是什么」的身份来源，跨生成锁身份 | Vidu 参考生视频、可灵多图参考、h3-ref2va、Runway References | **h3 r2v 已落地（attest m7：1..9 张、`<Picture i>`、compile 全链真跑）**；**但跨生成保脸有效性未验证**——SP6 证伪的是 h3-image-cast 跨生成（4 变体全≈0），r2v 是不同机制（ReferenceToVideo 节点），不能外推 [S]+[M] |
| 4 | **LoRA 角色训练** | 多图训练出角色权重，生成时加载 | 即梦/可灵角色库；Suno 自定义模型（声音侧） | MusicBox 登记为未来分支 `likeness_lora`（需多角度图；SP6 产出的多角度帧恰是训练集）[S] |
| 5 | **后期换脸** | 生成后把脸换回锚点（inswapper/ReActor/facefusion/PuLID） | PuLID（字节，对比对齐，优于 InstantID；谱系 roop→ReActor→PhotoMaker→InstantID）[D] | MusicBox 低分兜底 `inswapper /swap ×2`（「剧场门」）；**语义是「换脸」不是「保脸」**，只能当最后兜底 [S] |
| 6 | **身份门禁校验** | 不生成、只验证：逐帧 ArcFace 余弦分 vs 锚点 | SekoIDX 类人脸约束的校验侧 | **facegate（ArcFace/buffalo_l，CPU :8395）在 MusicBox/X-Theater 各写一份**；SP6 给出判读纪律：看 pattern 不看单点、0.4–0.64 即同一人、稳定≈0 才是换脸 [S] |

**SP6 的三条铁律（直接继承进方案）** [S]：

1. **不要在跨生成之间保脸；在单条生成内部保脸。**（h3-image-cast 跨生成 4 变体全≈0 的代价）
2. **首帧锁脸 + prompt 换景 + 转头指令可同时成立**，三者解耦（三场景实证）。
3. **打分判读看 pattern**：侧脸/背对天然低分；t0 首帧残留属正常。

**MusicBox 成片线的两条教训（直接继承）** [S]（`musicbox-mv-finish-line.md` M0/M3）：

- **「首帧 0.9972 锁脸成立」是同义反复**——首帧就是输入原图本身，任何实现都恒真。
  阈值必须用**真实分布**定（三场景实测均值 0.29–0.38、最低 −0.06），废除拍脑袋阈值。
- **`status=done` 一律不算通过**：保脸＝每镜抽 3 帧过门禁均值≥阈值；音画同源＝音轨 SHA256
  对账；片长＝Σ 镜头时长 ±0.5s；系统补拍恒 0 分（计费诚信）。

### 3.3 多镜头/多场景工作流（行业形态归纳）

| 形态 | 做法 | 代表 | 对本方案的含义 |
|---|---|---|---|
| **分镜表驱动** | 先表后跑，表是契约；「主体一致性锚」列是跨镜唯一真相源 | AI 短剧工业化综述；本仓 storyboard 技能已有此表 | 场景创作的第一步产物＝分镜表（结构化行），不是提示词 |
| **素材资产化** | 角色卡/场景卡/canon 入库，候选池 draft→adopt→approved，绑定 `used_by` 反向索引 | X-Theater 五域资产库 | 身份锚点必须是**内容寻址资产**，可被后续镜头引用、可删（引用计数） |
| **抽帧续镜/展开** | 保脸视频 → 每秒抽帧 → 多角度保脸帧 → 按分镜挑选 → 逐镜再生成 | SP6 推荐 MV 工作流（原文图样） | **四路中的第四路**：展开链的工程形态 |
| **MV 音乐驱动** | 先曲后视；成片铺唯一 master 音轨；口型 post-hoc（表演镜头剥音轨→按镜头时间窗切音频段→EchoMimic 驱动→SyncNet 自检） | MusicBox 二期 | MV 场景的成片纪律：铺曲唯一音轨 + 口型可延后 |
| **剧场卡链** | 八阶段拍板卡状态机；逐镜 moderate；自动补拍≤2（free）；预算×1.2 自动 paused | X-Theater C1→C8 | 剧场场景的状态机蓝本；拍板权在人、助手只引路 |

---

## 4. 四路评估

> **口径说明**：用户原话「我提出的只是初步四路」未逐字枚举。按上下文，本文按
> **视频维度四路**评估：① T2V 自由创作 ② I2V 首帧定角 ③ R2V 保脸（I2V 首帧生视频）
> ④ 多场景化抽帧展开。若指的是**场景维度四路**（音乐/MV/剧场/视频自由创作），§5.4–5.7
> 已逐一覆盖，两个维度在本方案里是正交的（模式＝生成面，场景＝流程面）。

### 4.1 逐路评估

| 路 | 用户设想 | 现状 | 评估 | 结论 |
|---|---|---|---|---|
| **① T2V 自由创作** | 提示词实现角色和场景剧情，自由开始 | ✅ 已就位（h3/ltx t2v 配方＋标准 TAB） | 场景层增量＝**分镜表契约注入**（storyboard 技能的锚点列进提示词模板）＋风格包，而非新通道。风险最低 | **保留**，作为场景内「自由单镜」快速通道 |
| **② I2V 首帧定角** | 已有图作首帧，定角和场景剧情 | ✅ 已闭环（attest m6；h3 i2v 自动解析已修，5.167s 实跑） | 这是**保脸主脊**（SP6 定档）。场景层增量＝定妆链向导：首帧→保脸视频→抽帧→选角度→viewRefs 固化。MusicBox 已把这条链跑成默认（`cast_method='i2v_first_frame'`） | **保留**，且升格为场景创作的缺省身份路线 |
| **③ R2V 保脸** | 通过 I2V 图首帧生视频（保脸），再以视频样本做多场景化抽帧 | ⚠️ h3 r2v 配方已落地（attest m7）但**跨生成保脸未验证**；用户描述的「I2V 首帧生视频」实际是②的机制，r2v（主体参考）是另一条机制 | **关键不确定点**：SP6 证伪的是 h3-image-cast 跨生成（≈0），r2v 的 ReferenceToVideo 机制**可能**改变结论（行业同类：Vidu 参考生视频/可灵多图参考/h3-ref2va 都把它当跨生成一致性主路）。必须 spike 实证，不能外推 | **立 spike m8**：同一锚点图，r2v 跨生成 ×3 场景 vs I2V 首帧链，facegate/VLM 双评分出分布，定「跨生成身份主路」归属 |
| **④ 多场景化抽帧** | 保脸视频样本 → 多场景化抽帧 → 多场景创作 | ❌ 无（抽帧派生通道、身份锚点库、逐镜校验、合成链全缺） | **本方案核心增量**，也是行业（Seko/短剧工业化）与自有两仓的共同形态。工程要点：ffmpeg 能力探测（缺→`COMPOSE_NO_FFMPEG` 不出货纪律）、派生资产血缘、锚点内容寻址固化、逐镜校验门禁。**风险＝漂移累积**：抽帧→再生成→再抽帧，每轮身份分可能衰减——SP6 的跨生成教训说明锚点必须固化且逐轮校验 | **做**，前置条件＝锚点固化＋逐镜校验门禁（§5.3），否则就是重演「抽卡」 |

### 4.2 四路的重组织（评估结论）

**四路不是四个平行入口，而是「三模式 × 两流程」的矩阵**：

```
生成面（已就位，不动）          流程面（本方案新增）
┌─────────────────┐      ┌──────────────────────────────┐
│ T2V  自由单镜   │      │ 流程A 快速通道：单镜引导      │ ←①②③ 任一模式
│ I2V  首帧条件化 │  ×   │   （分镜表契约+逐镜校验）     │
│ R2V  主体参考   │      │ 流程B 展开链：定妆→锚点库→   │ ←④（串②/③）
└─────────────────┘      │   抽帧→多场景逐镜→合成       │
                         └──────────────────────────────┘
```

- ④ 依赖 ②/③ 的产物做身份锚点，**不是并列的第四种生成**；把它做成平行入口会让用户面对
  「四个按钮」重演标准 TAB 的旧问题（选择困难在流程层复发）。
- ③ 的归属（跨生成主路 vs ② 的补充）**悬于 spike m8**——方案里两条路都留好接线位
  （MusicBox 的 `cast_method` 分支点设计就是为这个准备的：默认不动、新方案只追加）。[S]

---

## 5. 方案设计

### 5.1 信息架构

```
媒体面板
├─ 创作（标准 TAB，原样保留；Provider 标签本地化列 P0 杂项）
│   └─ [新增] 场景创作入口（形态待拍板：创作 TAB 内子页签 vs 独立第六页签，见 §7-Q3）
│       ├─ 场景注册表页：在册场景卡片（音乐 / MV / 剧场·短剧 / 视频自由创作）
│       ├─ 场景向导：步骤条 + 每步生成点 + 拍板卡（拍板权在人）
│       └─ 我的场景：scene 列表（draft/进行中/完成），中断续做
├─ 资产 / 队列 / 服务 / 模型（不动；场景产物照旧进资产库与队列）
```

**场景注册表（数据即配置）**——沿用主规格 §3.7「场景＝剧本 bundle」，场景定义是声明式数据：

```js
scene = {
  id: 'scene.mv', name: 'MV 创作', kind: 'mv',
  steps: [
    { id:'cast',    title:'选角',   gate:'user',   produces:['character'] },
    { id:'look',    title:'定妆',   gate:'user',   produces:['lookVideo','identityAnchors'],
      modes:['i2v','r2v'], recipeCandidates:['minimax.h3.fl2va.i2v','minimax.h3.fl2va.r2v'] },
    { id:'script',  title:'剧本',   gate:'user',   produces:['script'], skill:'music' },
    { id:'board',   title:'分镜',   gate:'user',   produces:['storyboard'], skill:'storyboard' },
    { id:'shoot',   title:'开机',   gate:'perShot', produces:['shot:<n>'], modes:['t2v','i2v','r2v'] },
    { id:'compose', title:'成片',   gate:'user',   produces:['film'], needs:['ffmpeg'] },
  ],
  criteria: { durationToleranceS:0.5, facegatePerShotFrames:3, audioMasterSha:true },
  bundle: { preset:'scene-musicbox', skillRefs:['music','storyboard','eval'], promptPacks:[...] },
}
```

- 场景 bundle 只装：preset 声明、skill 引用、prompt/风格包、卡片模板参数、**流程定义**。
  零生成代码（M5 review 门槛照旧：机检 `fetch/spawn/webServer.register` 行数＝0）。
- 每个 `gate:'user'` 步骤的推进＝拍板卡（actionCard verb），agent 可代填不可代拍
  （MusicBox 治理层结论：「辅助好不好用，关键不在模型，在治理层」——拍板权在人、助手只引路）。[S]

### 5.2 数据模型

| 新增 | 内容 | 落点 |
|---|---|---|
| **scene 状态机** | `media_scenes` 域：scene_runs（sceneId/status/currentStep/steps[]/budget/owner），步骤产物 assetId 列表、拍板记录（verb/at/paramsHash）、中断续做游标 | 新存储域（第 9 张，同 `openDomains` 机制）；**或**复用 `media_runs`+新表（§7-Q2 待拍板） |
| **身份锚点（角色卡）** | 定妆产物帧经用户勾选 → `adopted` 态资产：`lineage.parentAssets=[定妆视频]`、`derivedBy='scene.look'`、viewRefs 固化。候选池状态机抄 X-Theater：`draft→adopt→approved`，绑定 `used_by` 反向索引（删上游先查断链） | 资产库（`media_assets`）扩展语义字段，不另起库 |
| **抽帧派生物** | 按时间轴抽 N 帧（默认每秒 1 帧，SP6 口径）→ 每帧一个派生资产（内容寻址、带帧时间戳）；**能力探测**：编一段 wav→mp3 才算 ffmpeg 在，缺→`COMPOSE_NO_FFMPEG`、产物数 0（不出货纪律） | core 派生物生成器（manifest `preview` 块的扩展） |
| **场景级预算护栏** | scene 累计 gpuMs > 预算×1.2 → 自动 paused + 新提交 `{code:'QUOTA'}`（X-Theater episode 语义）；in-flight 跑完当前再停（不做 hard cancel，主规格 §11 既有裁决） | `media_quota` 扩展 |
| **场景产物血缘** | 成片 manifest：`lineage.scene={sceneId, steps[]}`、每镜 `parentAssets=[锚点, 分镜行]`、音轨 sha256（音画同源对账） | AssetManifest 既有块填充，无新契约 |

### 5.3 保脸校验门禁（三层防线，场景创作的质量承重墙）

```
L1 生成层锚定          L2 校验层评分              L3 修复层降级
┌──────────────┐    ┌──────────────────┐    ┌──────────────────────┐
│ I2V 首帧（实证）│    │ 抽帧（每秒1帧）    │    │ 补拍×1（保真重跑，    │
│ R2V 主体参考   │ →  │ 身份评分：        │ →  │   同 seed 纪律）      │
│ （m8 定归属）  │    │  v1=VLM 抽帧自评 │    │ 再不过→B-roll+字幕   │
│ 锚点=viewRefs │    │  演进=facegate   │    │ （成片仍存在+note）   │
│ 固化帧        │    │  （ArcFace worker）│   │ 终兜底=inswapper换脸 │
└──────────────┘    └──────────────────┘    │ （语义标注「换脸」）  │
                                             └──────────────────────┘
```

- **L2-v1 判据**（不依赖新 worker，用既有图像回灌通道）：抽帧图走 `saveImages` image attachment
  回灌，VLM 按量表打分（主规格 §3.6：视频进评审回环的唯一通道就是抽帧成图）。量表维度＝
  主体一致性/构图/伪影（eval 技能已有雏形）。**模型选型待拍板**（§7-Q4）：本地 qwen3vl 族
  （免配额）vs 现有 comfyui-image 链。
- **阈值纪律**（MusicBox M3-③ 教训）：阈值用真实分布定，**废除同义反复断言**；每镜抽 ≥3 帧
  取均值；`status=done` 不算通过。
- **L2 演进**：facegate（ArcFace/buffalo_l，CPU）下沉为 worker——两仓各写一份的现成经验，
  权重 601M 在册；下沉后 v1 的 VLM 分只做初筛，facegate 分做门禁（双轨并行一段再收编）。
- **L3 纪律**：补拍恒 0 配额成本标注（系统补拍 free，计费诚信）；降级两条数据
  （审计那份记真相、上屏那份单独，主规格 §3.10 既有契约）；换脸兜底必须显式标注
  `truth.degradation=[{field:'identity',method:'swap'}]`——「换脸」不许冒充「保脸」。

### 5.4 场景一：音乐场景创作（参考 MusicBox）

| 步 | 内容 | 生成点 | 判据/治理 |
|---|---|---|---|
| 1 意图 | 访谈开场（主题/情绪/用途/时长） | —（LLM 辅助） | 内置技能 `interview-opening` 语义下沉 |
| 2 风格与声音 | 风格包（style-packs 在册才可用）；人声克隆＝persona `/ref` 两段式 | `media_generate{kind:voice}` 试听 | 克隆 consent + 72h TTL（`refPaths` 回填引擎侧落盘，TTL 清扫） |
| 3 歌词与结构 | `[intro][verse][chorus][bridge][outro]` 切段，每段标小节数 | —（LLM 辅助） | music 技能既有纪律：风格不在册先补包 |
| 4 生成 | `media_generate{kind:music}` | ACE-Step | 提交后 `media_job` 续读；幂等键 |
| 5 核对 | 时长=标称±5%（实测秒数）/响度 LUFS±1/结构段真出现/无爆音 | — | eval 技能量表；**实测，不许猜** |
| 6 母带与发布 | eval 过量表→`media_asset{publish}` 合规闸门（AI 标识/许可/consent） | — | publish fail-closed 既有 |

与现状的差量：步骤向导 UI + 判据落 `media_scenes` + 拍板卡。生成面零新增。

### 5.5 场景二：视频自由创作（T2V/I2V/R2V 单镜引导）

- 本质是**标准 TAB 的场景化引导版**，服务「不想走多步流程、但要分镜表纪律」的用户：
  1. 先填分镜表行（景别/内容/时长/主体一致性锚/转场——storyboard 技能既有模板）；
  2. 模式由锚点派生（无 ref→T2V；1 张锚点图→I2V；多张→R2V，与既有 `recipeModes` 派生一致）；
     **派生只作用于分镜行**——标准 TAB 的模式仍是用户自选（`selMode`：i2v/i2i 单选、r2v 多选），
     回归锚点不动（评审 v1.0 钉死）；
  3. 生成 → 抽帧 → VLM 自评 → 评审卡（accept/reroll，保真重跑）；
  4. 多行分镜 = 多次单镜循环（不做自动批量——批量是 P2 workflowEngine 的事，主规格路 B v1 外）。

### 5.6 场景三：MV 场景创作（参考 MusicBox 六步）

| 步 | 内容 | 形态（照搬已验证设计） |
|---|---|---|
| 1 选曲 | 曲库选已完成作品（或先走音乐场景产曲） | 入口＝资产库 music 产物；纯音乐/歌唱曲双形态（歌唱曲口型是 P3 前置） |
| 2 选角 | **双通道硬要求**（MusicBox D6）：(a) 真人上传＋consent 弹窗「仅用于本次角色生成，不用于训练」＋72h TTL；(b) AI 生成脸（t2i 原创脸，降 PIPL 面）；(c) 复用已有角色卡 | `media_scenes` 角色卡；真人脸成片强制授权勾选 |
| 3 定妆 | `cast_method` 分支点：**默认 I2V 首帧**（SP6 定档）→ 保脸视频（prompt=转头/多角度）→ 抽帧 ~13 帧＋逐帧身份评分 → 用户勾选满意角度 → viewRefs 固化。遗留分支（h3-image-cast）与未来分支（r2va/likeness_lora）只追加不改默认 | L1/L2/L3 门禁全走；**拍板权在人** |
| 4 剧本 | LLM 辅助编剧；整卡重生成/单镜改文字/删镜/调序/换景别 chips | 治理层照搬：昂贵动作确认票、助手话术「确认卡已发出」而非「已完成」 |
| 5 分镜 | 分镜表＝契约；关键帧：剧情/空镜＝t2i；**角色镜＝身份锚点 edit**（「人物完全不变…只替换背景与环境」，从 viewRefs 选姿态帧）——身份保真主路；低分兜底 | 关键帧也过 L2 门禁 |
| 6 开机 | 逐镜生成：角色镜→R2V（m8 定归属）或 I2V 首帧；剧情镜→T2V；每镜评审卡＋重拍 chips→诊断卡；自动补拍≤2（free） | 逐镜 moderate；预算护栏 |
| 7 成片 | best-take 归一→转场→**全片铺唯一 master 音轨**→字幕时间轴（实测非估算）→片名卡＋AI 角标→`COMPOSE_NO_FFMPEG` 纪律 | 判据表＝MusicBox M0：片长±0.5s/音轨 sha256 同源/每镜保脸≥3 帧均值/合规/账本 Σdelta==balance |
| （P3） | 口型 post-hoc：表演镜头剥音轨→按镜头时间窗切 master 音频段（0.2s 余量、接缝淡入淡出）→EchoMimicV3-Flash 驱动→SyncNet 自检（阈值门＋自动免费补样×1）；对齐＝SenseVoice 时间戳 | worker 未下沉，P3 |

### 5.7 场景四：剧场/短剧场景创作（参考 X-Theater）

- 八阶段卡链状态机（立项→剧本→选角定妆→美术→分镜→关键帧→拍摄→合成），episode→shots
  两级；逐镜 moderate；自动补拍≤2；预算×1.2 自动 paused；五域资产库（audio/images/characters/
  scenes/canon）＋候选池 TTL。
- **与 MV 场景的关系**：MV＝八阶段的「音乐裁剪版」（美术域并入分镜、无租户/剧集概念——
  MusicBox 二期计划原文 [S]）。场景注册表里两者共享 steps 原语，差异只在裁剪与判据。
- 排期 P2（重；依赖 P0/P1 的抽帧/门禁/合成链成熟）。

### 5.8 编排与执行（谁驱动谁）

```
用户 ──向导步骤──▶ 场景状态机（media_scenes，确定性流程，可中断续做）
                      │ 每步生成点
                      ▼
              media_generate（单一事实源，一操作两调用者）
                      │                      ▲
                      ▼                      │ agent 辅助层（场景 skill 剧本）
              队列→资产落库→评审卡 ────拍板（user gate）
                      │
                      ▼
              L2 校验（抽帧+评分）──不过──▶ L3 降级链
```

- **UI 向导＝确定性状态机**（步骤/闸门/判据都是场景注册表数据），不是自由对话——
  X-Theater 教训：固定卡链＋拍板卡状态机才是可验收的形态；对话自由留给辅助层。
- **状态真持久化**：MusicBox 的 App 端向导是本地草稿态（「杀 App 即清空，UI 不假装已保存」）；
  DSH 侧 scene 状态落 `media_scenes` 域，重启续做（`media_runs` 的 boot 对账范式照搬）。
- **agent 辅助层**：场景 skill 剧本（分镜表模板/量表/重拍参数）供 agent 加载；agent 可代填步骤、
  可建议重拍，**不可代拍板**（gate 全走 actionCard）。治理三件照搬主规格 §16：确认票、
  参数白名单（未声明键响亮拒）、注入围栏。
- **停摆监视器（失败分析 G1）**：scene 同一步停留超 N 天或连续 K 轮重拍失败 ⇒
  stats 事件＋面板「停摆」徽标＋新提交挂起——停摆必须上屏，不许静默
  （MusicBox 清扫 `catch(e){}` 停摆无从发现同种病；两仓难以为继的机制性对策）。
- **合规面零新增**：确认票/配额/两本账/consent/publish 闸门全部复用；场景层只加
  `media_stats` 的 `scene` 维度归因（事件流已有 `scene?` 字段位——主规格 §6.1 事件形状预留了）。

### 5.9 双形态适配（PC 浏览器 / DSH-Phone 手机）

> 本节回答「PC 与手机都访问，UI 和逻辑都适应了吗」。**逻辑层天然适应（场景状态机在 Host），
> 表现层现状是桌面优先、手机未显式适配——本节给出适配规则，原型 `prototype-scene-creation.html`
> 的「手机 390px」形态即其线框。**

**接入拓扑（三形态同达一个 Host）**：

| 形态 | 载体 | 宽度/输入 | 现状 |
|---|---|---|---|
| PC 浏览器 | dsh-web（SSH 隧道 `localhost:3090→3080`） | ≥1024px · 鼠标 | 主面/右栏两形态，堆叠列布局可用 |
| DSH 右栏窄列 | 同上的 sidebar.right.pane.tab | ~300–360px | 面板第二形态（`PS.root` column flex 堆叠，侥幸可用） |
| **DSH-Phone 手机** | `flutter_inappwebview` 载 DSH Web GUI | ~390–430 CSS px · 触摸 | **WebView 渲染同一 client.js**；原生桥在册：`onMediaPickRequest` 选图桥（拍照/相册→base64→ingest）、下载劫持（`data-file-path`+扩展名）、cookie 鉴权自愈 [S] `lib/webview_screen.dart:1532-1565`、`lib/webview_bridges.dart` |

**现状诚实账**：`client.js` 零响应式逻辑（无 `matchMedia`/`@media`/`innerWidth` 命中）；
资产行是固定双列网格（`PS.row` `repeat(2,minmax(0,1fr))`），手机宽度发挤；触摸目标无尺寸纪律
（按钮 `padding:2px 10px`）。场景创作若照桌面线框直投手机：8 列表格溢出、7 列抽帧宫格每格
~40px、七步文字步骤条折三行——**都不可用**。故表现层必须按下面规则适配。

**手机布局规则（场景创作专用，v0.2 起生效）**：

1. **向导＝一步一屏**：全屏 stepper＋当前步标题；禁止 grid2/grid3 并排（并排留给 ≥768px）。
2. **表格→卡片列表**：分镜行/判据表/锚点库/评审行一律卡片化，不做横向滚动表格。
3. **抽帧宫格 7 列→4 列**，分数常显（手机无 hover；tooltip 信息一律 tap 展开或常显）。
4. **步骤条→紧凑圆点＋当前步名**；七步文字条在 390px 不可读。
5. **主操作＝底部 sticky bar**，触摸目标 ≥44dp；次级操作折叠进「更多」。
6. 形态判定**只在 client 端**（容器宽度＋pointer:coarse）；Host 与场景状态机不分形态。

**桥复用（手机原生能力进场景流，不新造轮子）**：

- 选角**真人上传通道**＝选图桥（拍照/相册→ingest 入资产库）——MV 选角的 (a) 通道入口；
  consent 弹窗在页内走 user gate（拍板卡），不假装机原生授权。
- 成片/参考图**下载**＝下载劫持桥（对象库文件名无扩展名，靠导出链接补后缀——既有纪律）。
- **中断续做**：scene 状态在 Host（`media_scenes`），手机杀 App/切网不丢进度——三形态天然一致。

**逻辑层结论**：场景状态机/拍板闸/预算护栏/幂等全在 Host，手机是纯表现层——
「一操作两调用者」扩展为「**一操作三形态**」，Host 侧零新增手机分支。

**验证项（P0 判据）**：390×844 无头 Chrome＋CDP 跑通场景向导（选图桥 mock→拍板卡→点帧）；
右栏 320px 窄列形态回归；沿用 3083 自测纪律（先自测再请用户动 3080）。

---

### 5.10 资产管理：双模式语义（标准 / 场景创作）

> 问题：资产管理考虑好两种模式了吗。**库与删除/consent 语义是考虑过的（本节归拢）；
> 资产 TAB 面与四条传播规则在 v0.1 没闭合，此处补齐。** 原则：**一库双索引**——
> 同一 `media_assets` 域、同一内容寻址、同一 8 域纪律，场景资产**不新起第九张库**；
> 差异只在索引字段与资产 TAB 面。

**一库双索引**

- manifest 增 **role 索引**（机检词表，vocab 检查同 spec-decl 族）：
  `source|anchor|keyframe|take|film|standard`。`standard`＝标准创作产物（存量资产**回填**
  该角色，迁移不重写字节）；场景资产在生成/派生时落角色。
- manifest 增 **scene 索引** `{sceneId, stepId}`（场景步生成/派生时写；标准模式资产为 null）。
- **索引表（评审 v1.0 新增，v0.1 缺口）**：今天 `asset{list}` 是 **manifests 全扫＋1000 条上限**，
  只按 `lineage.sessionId` 与 kind 过滤（`tools/index.mjs:799-810`）——抽帧派生体量
  （每秒 1 帧 × N 镜 × M 场景）会撞上限；assets 域增 `byScene`/`byRole` 两张二级索引表（additive），
  list 走索引，全扫降级为兜底路径。
- 资产 TAB 面：模式过滤 `[全部|标准|场景]` ＋ 场景分组视图（场景卡→role 分组行）。
  **标准平铺分页是回归锚点不动**（10 条/页、createdAt 倒序、两步删除确认原样）；
  手机形态＝卡片列表（§5.9 规则 2），点开放大/下载桥复用。

**四条传播规则（v0.1 缺口，此处补）**

1. **TTL/consent 传播**：派生物（anchor/keyframe/take）派生时**继承**源资产的
   `{consent, ttlMs}`——真人源视频 72h 到期，锚点随之到期，不许独立续命。清扫查源活性：
   源被物理删 ⇒ 派生物标 `ORPHANED`（血缘断链标记，GHOST_ASSET 族），reuse/publish fail-closed。
   写路径已有闸：`persist.mjs` 对 parentAssets 命中墓碑直接拒（GHOST_ASSET 既有）；
   清扫补的是读路径（ORPHANED 标记⇒复用/发布 fail-closed）。（评审 v1.0 验真补注。）
2. **删除引用计数沿用但引用方要点名场景**：`usedBy` 取自血缘（`gc.mjs` 既有，`usedBy>0`
   拒删并列引用方）——场景步引用进 `lineage.parentAssets` 即自动计入，零新机制；
   IN_USE 拒删文案列引用方**带 sceneId/镜号**（「被 MV·城市夜行 镜3 引用」），不裸 assetId。
3. **take 池**：每镜多 take＝候选池状态机 `draft→adopt→retired`（与锚点同一套，X-Theater
   候选池同构）；compose 只消费 adopted；重拍**追加**新 take（`origin: user_reshoot|system`，
   系统补拍 free——MusicBox `shots.origin` 同构），不覆盖旧 take（审计要看失败史）。
4. **复用与可见性**：`refAssets` 可指任意资产（含场景锚点）——**跨模式复用允许**
   （标准 TAB 引用场景角色卡合法，血缘记 parentAssets）；角色卡跨场景复用走向导选角
   「复用已有角色」通道（§5.6 (c)）＋ used_by 选择器；场景资产 visibility **跟随场景而非创建者会话**
   （今天 list 只按 `lineage.sessionId` 过滤不够——跨会话续做走 scene 索引查询）；
   升 scene-scope/team **只经拍板卡**，不静默升。
- **成本账（评审 v1.0 补）**：L2 自评是 VLM 调用，**消耗会话配额**——落 `media_stats`
  scene 维度归因，不免费；免费的只有系统补拍的生成（MusicBox 计费诚信同构）。

**验收判据（P0）**：role 词表机检（枚举外角色→BAD_SPEC）；TTL 传播 case（源 purge⇒
锚点 ORPHANED⇒reuse 拒）；IN_USE 引用方含 sceneId/镜号 case；take 池 adopt/retired case
（compose 只消费 adopted）；资产 TAB 标准平铺回归锚点不变＋场景分组 case；手机卡片列表 case。

## 6. 分期与验收

| 期 | 内容 | 验收判据（沿用本仓判据文化：自举套件＋机检＋真机 evidence） |
|---|---|---|
| **P0 视频四路核心** | ① 抽帧派生通道（ffmpeg 能力探测＋派生资产血缘）② 身份锚点固化（viewRefs/adopted）③ 定妆链向导（I2V 首帧→抽帧→评分→选角度）④ **spike m8**：R2V 跨生成保脸实证（同锚点图，r2v×3 场景 vs I2V 首帧链，双评分出分布）⑤ L2-v1 VLM 抽帧自评门禁＋阈值用真实分布定 ⑥ 视频自由创作场景（分镜表引导单镜）⑦ Provider 标签本地化（用户点名） | m8 出 attest（判据：r2v 跨生成帧均值分布 vs SP6 的 0.29–0.38 基线，定归属）；抽帧缺 ffmpeg 判红产物数 0；锚点删上游断链判红；场景状态机重启续做用例绿；L2 阈值有分布文档（禁拍脑袋） |
| **P1 音乐场景＋MV（除口型）** | 音乐向导（§5.4）；MV 六步（§5.6，口型/对齐除外）；合成链（best-take/铺曲/字幕/AI 角标）；scene 预算护栏 | 一条 8 镜纯音乐 MV 真机跑通：判据表全项（片长±0.5s/音轨 sha256/每镜保脸/账本）；`status=done` 不算通过的断言进验收套件；consent 缺失 400 |
| **P2 剧场场景** | 八阶段卡链＋episode/shots 两级＋五域资产库语义＋自动补拍 | 卡链状态机用例（含预算×1.2 paused、补拍恒 0 分）；资产候选池 draft→adopt→approved 用例 |
| **P3 演唱形态与门禁升级** | lipsync（EchoMimicV3-Flash）/align（SenseVoice）worker 下沉；facegate ArcFace worker；inswapper 换脸兜底（显式标注）；likeness LoRA 分支 | SyncNet 自检阈值有真实分布；换脸产物 `truth.degradation.method='swap'` 机检；facegate 与 VLM 双轨一致率报告 |

---

## 7. 风险与开放问题（要拍板）

| # | 问题 | 选项与建议 |
|---|---|---|
| Q1 | **四路口径确认** | 本文按视频维度四路（T2V/I2V/R2V/抽帧展开）评估，场景维度四路（音乐/MV/剧场/视频自由）在 §5.4–5.7 覆盖。若你指的是别的枚举，请纠正——两维度正交，方案结构不受影响 |
| Q2 | **scene 状态机落点** | A：新存储域 `media_scenes`（第 9 张，隔离干净，推荐）；B：复用 `media_runs` 加场景字段（省一张域，但 run 表漂移教义要扩）。建议 A |
| Q3 | **场景入口形态** | A：创作 TAB 内子页签（标准/场景切换，改动小）；B：独立第六页签「场景」（信息架构更清晰，但页签注册面＋1）。建议 A 起步，场景成熟后升 B |
| Q4 | **L2-v1 VLM 自评模型** | A：本地 qwen3vl 族（免配额、慢）；B：现有 comfyui-image 链复用（快但占共享机显存）。建议 A，m8 时一并实测延迟 |
| Q5 | **spike m8 何时跑** | 需要 :8188 GPU 时长（h3 r2v 单条约 6–7 分钟 ×3 场景 + I2V 对照）。建议 P0 第一周跑，结果决定 R2V 归属 |
| Q6 | **换脸兜底是否入册** | inswapper/facefusion 语义是「换脸」非「保脸」。建议：入册但默认关，产物强制 `method='swap'` 标注；MusicBox「剧场门」经验是低分兜底有效 |
| Q7 | **Seko/短剧工业化的多集形态** | 剧场场景（P2）是否要做「多剧集」（SekoIDX 的 100 集脸不变形态）——建议 P2 再做，先保证单集质量链 |

**已识别风险**：

1. **漂移累积**（抽帧→再生成→再抽帧）：缓解＝锚点内容寻址固化＋逐轮 L2 评分＋衰减告警
   （连续 2 轮均值下降→提示换路线：I2V 链改 R2V 或上 likeness LoRA）。
2. **共享机显存**：场景创作是多步连跑（定妆→分镜→逐镜），比单产物更易撞显存准入；
   缓解＝场景级预算护栏＋既有 `compute` 准入（unobserved 降级串行照旧）。
3. **VLM 自评有效性未实测**：主规格 §19-3 已登记同类风险；缓解＝m8 时 VLM 分与
   facegate/肉眼三方对照一次，一致率不过线就降级为「只做初筛、门禁留给人工拍板」。
4. **ffmpeg 依赖**：抽帧/合成全压在它上；能力探测＋`COMPOSE_NO_FFMPEG` 纪律**在册于文档**
   （本节＋MusicBox finish-line），**代码未实现**——W2 补探测（wav→mp3 编码）与失败码；
   场景层不得绕过。（评审 v1.0 验真：grep 源码零命中。）

---

## 8. 证据清单

**自有仓（[S]，本仓与 ~/MusicBox 实读）**

- `~/MusicBox/spikes/SP6_mv_face_preservation.md`——保脸切场景预研：单条生成内保脸定档、
  跨生成证伪、三场景实证、六条教训。
- `~/MusicBox/docs/musicbox-mv-face-preservation-plan.md`——方案一落地设计：`cast_method`
  分支架构、定妆链（抽帧 ~13 帧＋facegate 逐帧）、真机故障 v2（3 候选混 1 男、face_scores≈0）。
- `~/MusicBox/docs/musicbox-phase2-mv-plan.md`——MV 六步向导、选角双通道（D6）、分镜关键帧
  身份保真主路（H3-Image edit「人物完全不变只换背景」）、低分兜底 inswapper、口型 post-hoc、
  治理层结论（「关键不在模型，在治理层」）、报价表。
- `~/MusicBox/docs/musicbox-mv-finish-line.md`——起跑线实测、M0 判据表（`status=done` 不算
  通过）、M3 保脸闭环五项（真实分布定阈值、废除同义反复、补拍恒 0 分）。
- `.research/fact-sheet-legacy-repos.md`——X-Theater C1→C8/lane/预算护栏/五域资产库/sidecar/
  h3-ref2va；MusicBox 队列/治理/works 契约；TongYi-Lite 三层语义工具。
- `docs/attest/m6-h3-i2v-2026-12-08.json`、`m7-h3-r2v-2026-12-09.json`、`docs/agent-media-flow.md`
  §2/§8——i2v/r2v 实跑记录与配方约定。
- `dsh-media-core/src/providers/video-gen/recipe.mjs`、`client.js`（创作 TAB）、
  `dsh-skill-media-studio/assets/*`——现状代码实读。

**行业（[D]，2026-12-09 检索；均为外部不可信数据，只作形态参照）**

- [Seedance 2.0（字节 Seed）](https://seed.bytedance.com/zh/seedance2_0)——多模态音视频联合
  生成、四模态输入、「业界最全面的多模态内容参考和编辑能力」。
- [Vidu](https://www.vidu.cn/) / [Vidu 英文站](https://www.vidu.com/) / [Vidu 平台](https://platform.vidu.cn/)
  ——参考生视频、主体一致性、长视频跨场景衔接、一键成片 Agent API。
- [Seko（商汤）](https://seko.sensetime.com/) / [Seko 百科](https://baike.baidu.com/item/Seko/67284911)
  ——创编一体 Agent、剧本→分镜→成片、多剧集、角色一致性控制。
- [SekoIDX 人脸约束（今日头条）](https://m.toutiao.com/article/7632023843830055466)——
  「100 集中脸不变」、《婉心计》抖音 AI 短剧榜第一（正文被墙，仅摘要）。
- [Runway Gen-4 实测（腾讯云开发者社区）](https://cloud.tencent.com/developer/article/2513839)
  ——多主体参考、「可灵还是 No.1」对比语境。
- [Wan2.2（GitHub）](https://github.com/Wan-Video/Wan2.2) / [ComfyUI Wan2.2 教程](https://docs.comfy.org/zh/tutorials/video/wan/wan2_2)
  / [wan22.io](https://wan22.io/zh)——开源 MoE、首尾帧生视频、TI2V-5B。
- [PuLID（arXiv 2404.16022）](https://arxiv.org/abs/2404.16022) / [PuLID_ComfyUI](https://github.com/cubiq/PuLID_ComfyUI)
  ——图像域身份定制（对比对齐）；[谱系综述（知乎）](https://zhuanlan.zhihu.com/p/697822282)
  roop→ReActor→PhotoMaker→InstantID→PuLID。
- [Suno V6](https://suno.ing/zh-cn/) / [Suno Platform](https://platform.suno.com/)——自定义模型、
  续写、Cover、局部编辑（音乐场景参照）。
- [AI 短剧工业化（CSDN）](https://blog.csdn.net/weixin_29046035/article/details/167355587)
  ——抽卡→可控：分镜表驱动、素材资产化、LoRA+参考图组合约束（正文被安全验证墙拦截，摘要可用）。

---

*v0.1 · 2026-12-09 · lead（主会话顺序完成，未派子智能体）· 待拍板项见 §7*