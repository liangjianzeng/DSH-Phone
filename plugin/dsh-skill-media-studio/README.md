# dsh-skill-media-studio（M2-05）

媒体 Studio 的四份剧本 skill bundle。剧本正文**不进常驻提示词**：`list()` 只把
name/description 摘要放进技能目录，agent 经 skill 工具主动加载时才 `get()` 读全文
（"persona 每轮都在，skill 用时才付 token"——docs/dsh-multimodal-studio-plan.md §9）。

| 剧本 | 启用窗口 | 内容 |
|---|---|---|
| `eval` | M0 起用 | 自评量表（构图/主体一致性/口型/节拍对齐）+ 可复现 reroll 参数 |
| `music` | M2 | 歌词→结构→风格/BPM→生成→响度/时长核对→母带 checklist |
| `style-packs` | M2 | 风格包（prompt 片段 + LoRA 引用 + 反例词），资源基址用包内文件 |
| `storyboard` | M3 | 分镜表→逐镜生成→拼接→字幕/BGM/调色 checklist；M3 前缺位由 M3-01 判红 |

注册姿势对标 `@deepseek-ai/dsh-skill-office`（`ctx.skills.registerProvider`，
API 契约实读自 `@deepseek-ai/dsh-skill@0.2.3-alpha.2` 类型定义）。零运行时依赖。

验收：`node tools/accept/m0_core.mjs --case skill`（四份剧本可加载且不计入常驻提示词 /
skill 名进 capability_expected.json 三态对账 / storyboard 缺位可判红）。
