# web-search-localxng（直连多引擎中文搜索）

免 key、免 SearXNG 实例的直连搜索 provider：bing_cn / baidu / sogou / so360 / quark /
chinaso 六引擎并行扇出，熔断 + 窗口预算（细水长流）+ 身份轮换 + 加权交织去重 +
时效查询百科降位 + 跳转链接解析。注册进 `ctx.web` 的 provider 注册表，
用 `searchProvider: localxng` 钉为生效 provider。

## 配置

**GUI（0.3.0 起）**：插件管理器 → web-search-localxng → 详情页（包详情或行详情都
渲染配置区；行卡片上还有「配置」入口）——引擎开关、单引擎限额、分级默认与窗口、
结果与请求全部可编辑；草稿式保存，落盘到本机 profile 的 `cordis.patch.yml`。
全部字段声明了 `.volatile()`：保存后**即时生效**（loader 发
`loader/volatile-update`，插件原位重同步聚合器，无需重启）。
（client.js 按 dsh-timeline / dsh-experimental-client-ui-forge 同款模式注册进
`plugins.bundle.config`（key=包名）与 `plugins.row.config`（key=`包名#行id`）两个
插槽，经 `configForms` 服务读写；这两个插槽此前没有住户，所以 0.2.x 只能改 YAML。
注意：插件要出现在「已安装插件」列表里，还需在 `profiles/web/package.json` 的
dependencies 里有 link 依赖（见根 README 部署表）——只列 bundles 不算 installed。）

**YAML**：cordis patch 行的 `config:`，改完重启 dsh-web。
插件声明了完整 Config schema（带中文 description，与 GUI 表单同源）。
⚠ loader 方言：id 定向段的 config **整段替换、不深合并**——写配置时重述全部字段。

| 字段 | 类型 / 范围 | 默认 | 说明 |
|---|---|---|---|
| `engines.<id>` | 6 个布尔（bing_cn / baidu / sogou / so360 / quark / chinaso） | 全开 | 引擎开关；false=停用；全部 false ⇒ provider 不可用 |
| `budgets.<id>` | 整数 0-30 字典 | 无（回退分级默认） | **单引擎限额**：每窗口真实请求数；0=不限；未列出的引擎回退风险分级默认 |
| `lowRiskPerWindow` | 整数 1-10 | 6 | 低风险引擎（bing_cn/so360/chinaso）每窗口请求数默认 |
| `highRiskPerWindow` | 整数 1-6 | 2 | 高风险引擎（sogou/baidu/quark，连发 4-9 次即可能出验证码）默认 |
| `budgetWindowMinutes` | 整数 ≥1 | 10 | 限额窗口长度（分钟）；窗口到期自动恢复，无需人工干预 |
| `weights.<id>` | ≥1 数字字典 | bing/baidu/sogou=2，其余=1 | 结果合并时各引擎占的份额 |
| `maxResults` | 整数 1-20 | 8 | 每次搜索返回条数上限 |
| `resolveLinks` | 布尔 | true | 把 baidu/sogou/so/chinaso 的 `/link` 跳转解析成真实 URL |
| `requestTimeoutMs` | 整数 ≥1000 | 12000 | 单引擎 HTTP 请求超时（毫秒） |

限额耗尽的表现：该引擎本轮跳过（`engineStatus` 记 `budget`），不算错误；
`blocked`（风控）指数冷却 2min×2^n 封顶 15min 并轮换 cookie/UA；`parse` 冷却 5min；
`network` 冷却 45s。全部引擎失败时 provider 抛 `WEB_PROVIDER_ERROR` 携带逐引擎
可行动诊断，模型可据此停手而不是编造"无结果"。

## 部署与启用

- 源码以本目录为准；部署副本在 `<DSH_HOME>/profiles/node_modules/web-search-localxng`
  （profiles 共享层，改完源码须同步过去）。
- 启用：profile 级 `cordis.patch.yml` 给 `- id: web-search-localxng` 写 `config:`
  （本机模板见 DSH-Phone 仓库 `~/.dsh/profiles/web/cordis.patch.yml` 的注释块），
  并用 `- id: web / config: searchProvider: localxng` 钉为生效 provider。
