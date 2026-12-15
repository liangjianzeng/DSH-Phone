# dsh-usage-stats（用量统计）

DSH 左侧栏全局图表页：把 `$DSH_HOME/sessions`（未设退 `~/.dsh/sessions`）下全部持久会话日志里的模型 token
usage 聚合成历史消耗统计，按 **年 / 月 / 日** 粒度、按 **模型** 或 **项目** 分组
堆叠展示。

## 功能

- **时间粒度**：年 / 月 / 日 三档切换，堆叠柱状图（默认三段：输入 / 输出 / 缓存读）。
- **日期范围查询**：工具栏起始 / 截止两个日期选择器（上海时区日期，含两端），
  过滤后所有图表、汇总卡片与会话排行精确重算；起始晚于截止自动对调；
  时间戳缺失的记录在日期过滤时排除。
- **分组维度**：不分组、按模型、按项目；Top 11 + (other) 分段，配 12 色板。
- **过滤**：模型、项目多选下拉（带搜索、全选/清空），过滤后所有图表与卡片精确重算
  （基于桶内 模型×项目 交叉单元，非比例折算）。
- **汇总卡片**：请求次数、输入 / 输出 / 缓存读 / 合计 token、缓存命中率、时间范围。
- **下钻**：点击柱子弹出该时段的模型 / 项目构成明细。
- **会话排行**：消耗最高的前 30 个会话（项目、起止日期、请求数、各类 token）。
- **刷新**：按钮触发全量重扫（约 10 秒）；平时走缓存（单文件按 mtime+size 增量）。

## 数据来源与口径

- 读取 `$DSH_HOME/sessions/<工作区>/<会话>/session.v4.jsonl.zstd`（默认 `~/.dsh/sessions`；
  无 v4 时退回旧版
  `session.jsonl.zstd`，二者不重复计入）。日志是"每批追加一个独立 zstd 帧"的容器，
  Host 侧按魔数结构扫描帧边界后逐帧解压（与 DSH 持久层同款做法）。
- 每条 `assistant/message` 事件计一次请求：`usage.inputTokens / outputTokens /
  cacheReadTokens`；模型路由取 `message.source.provider/model`；项目取会话头 `cwd`；
  日期按 Asia/Shanghai（固定 +8）归桶。
- 只读聚合，不写任何会话数据；日志只含 token 数，**不含金额**。

## 配置（cordis.patch.yml 行 config）

| 字段 | 默认 | 说明 |
|---|---|---|
| `sessionsDir` | `null`（= `$DSH_HOME/sessions`，未设退 `~/.dsh/sessions`） | 会话日志根目录 |
| `cacheTtlMs` | `60000` | 聚合结果缓存过期毫秒数 |
| `maxIncrementalBytes` | `67108864` | 超过该大小的日志文件不做增量缓存 |

## HTTP 路由

`GET /usage-stats/report`（只读、匿名）→ `{ ok, value: 聚合结果 }`。查询参数：

| 参数 | 说明 |
|---|---|
| `force=1` | 强制重扫（跳过聚合缓存） |
| `from` / `to` | `YYYY-MM-DD` 上海时区日期，含两端；单端可省（开/闭区间）；`from` 晚于 `to` 自动对调；非法日期回 400。聚合缓存按区间键控，单文件解析缓存跨区间共享 |
