// 两本账的词表与枚举（M0-04 / M0-05 · 单一事实源）
// ────────────────────────────────────────────────────────────────────────────
// 为什么单开一个文件：这些字面量同时被**落库校验**、**导出面**与**指标口径**吃，
// 抄两份就会漂移（§2.6/§2.7/§17.2 的口径必须逐字一致）。验收基座 `tools/accept/lib/
// domains.mjs` 里有同名清单，那份是判据侧的对照物；本文件是产品侧的唯一事实源，
// 两边靠 `selftest.mjs` 的对账断言锁住，不靠人眼。
//
// 纪律（开源定位，§6 明确不做的范围）：
//   · 用量只有物理量：`gpuMs / vramMs / vramPeakMiB / queueWaitMs`（单位 ms / MiB）。
//   · **不得出现计费类字段**：结算词表是机检依据，导出面命中即判红。
//   · 未知一律显式 `null`，禁 `0` / `''` 占位。
'use strict';

/** StatEvent.kind 全枚举（§2.6，15 项；后 6 项是 §17.2 评审耗时的唯一数据源）。 */
export const STAT_KINDS = Object.freeze([
  'submit', 'start', 'firstbyte', 'settle', 'cancel', 'queue_wait', 'vram_grant', 'quota',
  'egress', 'card_shown', 'card_act', 'acl_denied', 'consent', 'publish', 'purge',
  // 2026-12-09 W4：场景归因维度（方案 §5.8 预留的 stats scene 维度）——事件 rule 承载
  // scene_create/scene_advance/scene_charge/scene_stalled；字段带 sceneId。
  'scene',
]);

/**
 * 用量物理量字段（单位全部是 ms / MiB；未知一律 `null`，禁 `0`/`''` 占位）。
 *
 * **口径不是我们定的，是真机取证定下来的** —— 证据 `docs/attest/perf-geekpro-2026-12-04.json`
 * （逐条带 `source:'measured'` 与 `derivation` 串，别把 measured 写成推断）：
 *   · `execSpanMs`  **服务端执行墙钟跨度** = `GET /api/jobs/{id}` 的 `execution_end_time − execution_start_time`。
 *       真机把三条历史值重算了一遍：59126 / 36799 / 48183 与之**逐位相等** ⇒ 历史那个 `gpuMs` 一直是它。
 *   · `gpuBusyMs`   **真实 GPU busy 时间：该机器未观测 ⇒ 合法取值就是 `null`**。
 *       观测通道都试过了：`\GPU Engine(pid_*)\Utilization Percentage` 经 PerformanceCounter.NextValue
 *       给出 9.2e14 这种不可用值；`nvidia-smi utilization.gpu` 只有 1 Hz 且是设备级不是进程级。
 *       **墙钟跨度不是 GPU 占用**：同一条 512² 里 CPU 上的 text-encoder 节点就占了 ~74.5% 的跨度。
 *   · `queueWaitMs` 队列等待 = `execution_start_time − create_time`（同一台机器同一时钟，不跨钟）。
 *       实测空队等待是 **1–2 ms，不是 0** —— 拿 0 当"队列空"的判据会把 1 ms 的调度开销抹掉。
 *       连投实测（单 worker FIFO，等待随位次线性、斜率≈service）：512² n=8 → P50 30435.5 / P95 57791.8 /
 *       max 60757 ms（service P50 8613.5）；1024² n=6 → P50 75841.5 / P95 119400.2 / max 124209 ms
 *       （service P50 19152.5）。**这组数决定准入并发上限，不是报表装饰。**
 *   · `vramPeakMiB` 显存峰值，**两种口径不许混**：
 *       进程独占 = WDDM `\GPU Process Memory(pid_*)\Dedicated Usage`（本机 ComfyUI pid 实测
 *       空闲常驻 5990.0 MiB，峰值 7534.0(512²) / 7622.0(1024²) ⇒ 边际 1544 / 1632 MiB）；
 *       共享 `memory.used` 峰值（7807 / 7893）是**另一口径**，只能标"口径受限"使用。
 *       同机邻居（ACE-Step 恒 235.4 MiB 等，共 5 个 compute 进程）**必须单列**，不许并进我们的峰值里。
 */
export const USAGE_FIELDS = Object.freeze(['execSpanMs', 'gpuBusyMs', 'gpuMs', 'vramMs', 'vramPeakMiB', 'queueWaitMs']);

/**
 * 弃用别名（读得到、不许新写）。`gpuMs` 历史上装的是**墙钟跨度**，与 `execSpanMs` 同一个数；
 * 继续叫 gpuMs 会让人拿它当 GPU 占用做准入与计费推断，所以：新写走 `execSpanMs`，
 * 只填 `gpuMs` 的写入会被归一过去并留 `legacyWritten` 痕（可审计，不靠人自觉）。
 * 两个字段同时写且值不一致 ⇒ 落库直接拒（口径打架必须有人裁定）。
 */
export const USAGE_ALIAS = Object.freeze({ gpuMs: 'execSpanMs' });
export const DEPRECATED_USAGE_FIELDS = Object.freeze(Object.keys(USAGE_ALIAS));

/** 用量来源标签：逐字段标，未观测用 `null`（不许拿 'reported' 冒充 measured）。 */
export const USAGE_SOURCES = Object.freeze(['measured', 'reported']);

/**
 * 导出面的**物理量列名白名单**（M0-12）。顺序即导出列序。
 * 任何列名越出这张表 → 判红；这张表里也永远不许长出结算类列名。
 */
// **列名与列序都是判据侧的断言面**：`ledgers/selftest.mjs` 用整份数组 deepEqual 钉死，改名/换序都判红。
// 加列要走 lead 批准；本次两列由 lead 2026-12-04 批准、Lane A（判据侧）2026-12-04 对齐插位：
// 紧跟 `gpuMs` 放，物理量分组不散。`gpuMs` 是**弃用别名**，不删不换名（历史导出文件的列名不能断）。
// 这里是导出列名的**唯一出处**：export 实现、替身、断言侧都从这里取，谁另抄一份就把白名单判据变成恒等式。
export const PHYSICAL_COLUMNS = Object.freeze([
  'seq', 'ts', 'kind', 'runId', 'provider', 'service', 'recipe', 'scene', 'sessionId',
  'outcome', 'taxonomy', 'gpuMs', 'execSpanMs', 'gpuBusyMs', 'vramMs', 'vramPeakMiB', 'queueWaitMs', 'rule', 'actor', 'cancelledBy',
]);

/**
 * 结算类词表（机检用，§2.7 用量行 / M0-12）。命中即拒绝对外承诺"这是用量"。
 * 只做**子串**匹配、大小写不敏感 —— 宁可误伤也不漏。
 */
export const SETTLEMENT_WORDS = Object.freeze([
  'cost', 'spend', 'usd', 'cent', 'price', 'bill', 'invoice', 'charge', 'payment', 'refund', 'budget',
  '金额', '账单', '扣费', '退款', '报价',
]);

/** RunRecord.state（§2.6）。 */
export const RUN_STATES = Object.freeze([
  'queued', 'submitted', 'running', 'cancelling', 'cancelled', 'succeeded', 'failed', 'orphan_suspect',
]);
/** 终态：不进 boot reconcile，30 天后才搬 `archive`。 */
export const TERMINAL_STATES = Object.freeze(['succeeded', 'failed', 'cancelled']);
/**
 * 合法状态迁移（只准走这张表；表外迁移 → BAD_SPEC，防"跳步 succeeded"）。
 * **状态机的唯一裁判表在这里**（core 的 `src/core/state.mjs` 只 import 使用，不得再打补丁）。
 * 三条 `source` 标注的迁移是设计要求的增量（2026-12-03 lead 裁决收进基底，不是"放宽"）：
 *   · `failed → queued`：失败回队重跑 —— §2.10 第 318 行「**失败回队重跑会再消耗一次配额**
 *     （设计意图，防"永远失败也永远免费"）」+ §2.6 重跑链 `attempt++` / `parentRunId` 指回原 run。
 *   · `submitted → submitted`：幂等重放原地补写、不改语义 —— §3.2-5 第 369 行「在途 run 由
 *     `media_runs` 重放且 `idemKey` 命中（**后端提交次数不增加**，实测 `count=1 duplicateHits=1`、
 *     `externalId` 同一个）」。重放命中只把 `externalId/recovery` 补齐，`state` 原地不动。
 *   · `cancelling → succeeded`：soft cancel 保留已完成部分 —— §2.2 第 133/179 行「`soft` →
 *     `save:true` ＝ **保留已完成部分**并落 checkpoint，且必须等 save 跑完才算取消完成」：等到落盘
 *     完成时产物已经成功产出，此时判 `cancelled` 会白扔一份可用产物，也会让 §17.2 的 FPYR 少算一次成功。
 * 注：`submitted → queued`（提交失败回队列）**没有设计出处**，按 lead 裁决不开这条双路 ——
 * 重提交走 `submitted → submitted`；真要放弃就走 `submitted → failed`，再由重跑链走 `failed → queued`。
 */
export const STATE_TRANSITIONS = Object.freeze({
  queued: ['submitted', 'running', 'cancelling', 'cancelled', 'failed', 'orphan_suspect'],
  submitted: ['running', 'submitted', 'cancelling', 'cancelled', 'failed', 'orphan_suspect'],
  running: ['cancelling', 'cancelled', 'succeeded', 'failed', 'orphan_suspect'],
  cancelling: ['cancelled', 'succeeded', 'failed', 'orphan_suspect', 'running'],
  orphan_suspect: ['running', 'cancelling', 'cancelled', 'succeeded', 'failed'],
  cancelled: [],
  succeeded: [],
  failed: ['queued'],
});

/**
 * 外部 id 的 kind。`task_id` 由 DGX ACE-Step 原生 API 引入（lead 2026-12-05 裁决音乐改道原生 API）：
 * `POST /release_task` 回 `data.task_id`（UUID 形），是音乐通道唯一的轮询/取件句柄 ⇒ 与 ComfyUI 的
 * `prompt_id`、云通道的 `request_id` 同列，不是 `uuid` 的别名（语义不同：那是"对端任务句柄"）。
 */
export const EXTERNAL_ID_KINDS = Object.freeze(['prompt_id', 'request_id', 'uuid', 'task_id', 'none']);
export const DISPATCHES = Object.freeze(['queued', 'inline']);
export const LEASE_TIERS = Object.freeze(['short', 'long', 'train']);
/** 租约默认 TTL（§11 按时长档；v1 只做 short/long，见 §6 裁剪）。 */
export const LEASE_TTL_MS = Object.freeze({ short: 10 * 60_000, long: 30 * 60_000, train: 60 * 60_000 });
export const CANCEL_MODES = Object.freeze(['soft', 'hard']);
export const CANCELLED_BY = Object.freeze(['user', 'core']);

/**
 * 队列自撤（`media_stats{rule:'queue_delete_self'}` 的 `outcome`）的有名值。
 * 出处：lead 裁决 2026-12-04 —— **实现驳回裁判**，第四条值 `applied_by_self_proof` 被撤回。
 * 三条通路本来就可区分，"免审批通路被走了多少次"用 `rule==='queue_delete_self'` +
 * `outcome==='applied'` 就数得出来；再造一个词只会多一个可被冒充的枚举（原话）。
 *   · `applied` —— **免审批自撤**：provider 自己提交的那条、台账双查（run 与 externalId 都对得上）通过；
 *   · `applied_by_approval` —— **人批了才撤**：走了审批流，责任在人那边；
 *   · `denied` —— 闸门拒绝（附 `why`）。
 * 这条家之所以要建：这三个值原先是**裸字符串**（我的大写常量扫描看不见它们 = 扫描域漏了一格），
 * 落账时按本组校验 ⇒ 写成 `'ok'` / `'applied_by_self'` 这种别名当场 `BAD_SPEC`。
 * ⚠ 不许再加 `applied_by_self_proof`：见 `ledgers/selftest.mjs` 里那条反向机判（合并两条通路 = 治理失效）。
 */
export const QUEUE_DELETE_OUTCOMES = Object.freeze([
  'applied', 'applied_by_approval', 'denied',
]);

/** §17.2：提交前被拒的五类 code 不进 FPYR 分母。 */
export const PRE_SUBMIT_REJECT_CODES = Object.freeze(['QUOTA', 'BAD_SPEC', 'CONSENT_MISSING', 'VRAM_DENIED', 'EGRESS_DENIED']);
/** 端侧感知 / 数据集类不是"一次生成"，整条不进分母。 */
export const NON_GENERATIVE_TAXA = Object.freeze(['asr', 'vision-eval', 'dataset']);
/** 一次生成最少样本数：低于此值只报数不判达标（§17.2）。 */
export const MIN_SAMPLES = 50;
/** FPYR 达标线（**样本不足或未实测时不得对外承诺**，见 §2.10 末段）。 */
export const FPYR_TARGET = 0.9;

/** §2.7 合规许可枚举：`missing` 必须是合法枚举值（Q11 的 fail-closed 前提）。 */
export const LICENSE_USAGE = Object.freeze(['commercial-ok', 'non-commercial', 'no-redistribution', 'attribution', 'missing']);
export const LICENSE_MODEL = LICENSE_USAGE;
export const VISIBILITIES = Object.freeze(['private', 'session', 'team', 'public']);

/**
 * 诚实产物的唯一信号：全节点缓存命中 ＝ **不算一次生成**。
 * 只写一条 `settle` 事件并在 `rule` 标这个值（§2.7 诚实行 / M0-16，不新增 failure code）。
 */
export const CACHE_REPLAY_RULE = 'CACHE_REPLAY';

/** 终态 run 搬 archive 的保留期（§2.6：终态 30 天后搬 `archive`）。 */
export const ARCHIVE_AFTER_MS = 30 * 24 * 3600 * 1000;

/** seq 键的零填充宽度：字典序 == 写入序（§2.6 append-only 三条约定之二）。 */
export const SEQ_PREFIX = 'e';
export const SEQ_WIDTH = 12;

/**
 * FailureCode（20 项，与主方案 §11 taxonomy 一一对应；`NVML_UNAVAILABLE` 是观测态不入列）。
 *
 * `WORKER_LOST` 系 **lead 裁定 2026-12-04** 入表（判死两口径见本文 §3.2 与 `core/queue.mjs`
 * 的 watchWorker：进程退出＝`process.kill(pid,0)` 抛 ESRCH 即时判；心跳停滞＝连续 N 拍无 tick）。
 * 三条边界（都写在这里，防止后来人"顺手放宽"）：
 *   1. **state 枚举不许动** —— `worker_lost` **不是** `RunRecord.state`（§2.6 八态里没有它，
 *      `RUN_STATES`/`STATE_TRANSITIONS` 会照旧 BAD_SPEC 拒收）。它只是失败原因码。
 *   2. 死法记在 `recovery.workerLostCause`（见 `WORKER_LOST_CAUSES`）+ `workerLostAt` +
 *      `staleForMs`，`state` 仍是 `orphan_suspect`，`media_stats{kind:'queue_wait',rule:'WORKER_LOST'}` 保持。
 *   3. **不许有没人用的码**：`selftest.mjs` 有机判扫实现（表内每一项必须在 `src/**` 里被用到，
 *      且新增码要有出处注释）—— 与"没人扫的机检是哑的"是同一类问题。
 * 为什么不给 `NODE_MISSING`/`DEPENDENCY_MISSING`/`TIMEOUT` 借用：前者的意思是"ComfyUI 图里缺
 * 自定义节点"（借它会害排障的人去翻自定义节点目录），后两者说的是**我们自己的接线没接上**；
 * worker 正常跑着然后被杀是**运行时事实**，借来的码迟早变成账本里对不上的那一行。
 */
export const FAILURE_CODES = Object.freeze([
  'NODE_MISSING', 'MODEL_MISSING', 'RECIPE_DRIFT', 'OOM', 'VRAM_DENIED', 'TIMEOUT', 'AUTH', 'RATE_LIMIT',
  'MANAGER_DENIED', 'MANAGER_DISABLED', 'PROXY_TLS', 'BAD_SPEC', 'DEPENDENCY_MISSING', 'EGRESS_DENIED',
  'NO_CONTROLLER', 'CONSENT_MISSING', 'GHOST_ASSET', 'PUBLISH_BLOCKED', 'QUOTA',
  /**
   * 上游 **200 但应答不合契约**：状态码说成功， body 却缺必需字段 / 缺产物指针 / 缺 id。
   * 出处：lead 批准 2026-12-04（Lane A 有一条判据红着等这个词）。三方区别必须守住：
   *   · `PEER_FAULT` = 对端 **5xx**（对方自己出错，请求没做成）；
   *   · `PEER_CONTRACT` = 对端 **200**（请求做成了，应答不合格）⇒ 既不是对方挂了，也不是我方入参错；
   *   · IPC 命名空间的 `BAD_RESPONSE` = **帧格式坏**（`core/ipc_failure_map.mjs` 里 → null，不进 run），
   *     与这两者都不是一回事，三词**不得互相冒充**（机判见 `selftest.mjs`）。
   * 与 `BAD_SPEC` 也要分开：`BAD_SPEC` 是**我方**入参不合规；这里我方请求合法、是对方交付不合格。
   * 分开还有一条实际用处：5xx 该重试、200-不合契约**不该盲目重试**（同一份坏应答会再来一次）。
   */
  'PEER_CONTRACT',
  /**
   * 对端自身故障：请求合法、我方没做错，是**对端 5xx / 服务自己出错**。
   * 出处：主方案 §11 的错误码面 + lead 裁定 2026-12-04（Lane A 申请；impl-tools 复算指出对端 5xx
   * 被记成 `BAD_SPEC`＝"我方入参不合规"是塌格）。三条边界：
   *   · **与 IPC 命名空间里的 `BAD_RESPONSE` 不是一回事**：那个词表示"帧格式坏"，core 的映射表里
   *     `BAD_RESPONSE → null`（不进 run）。同一个词再表示"对端 5xx"就是跨命名空间同词不同义，
   *     日后排障没人知道该信谁 ⇒ 刻意另起一词，**不复用**（lead 明令）。
   *   · 不是 `RATE_LIMIT`（429 是对方按规矩限流）、不是 `TIMEOUT`（对方根本没答）、
   *     不是 `PROXY_TLS`（链路/证书问题，对方可能压根没收到）、不是 `MANAGER_DENIED`（那是**我们自己的
   *     白名单**拒发，责任在我方）。
   *   · 使用处：`fleet/manager.mjs` 的只读面 5xx（Lane A 的 m1_comfyui/m1_fleet 也消费它）。
   */
  'PEER_FAULT',
  'WORKER_LOST',
  /**
   * **compose / 抽帧路径缺 ffmpeg**（M3-03）。出处：design-implementation.md §3 任务表 M3-03
   * （"缺 ffmpeg → 503 `COMPOSE_NO_FFMPEG`，绝不出占位成片"）+ 主方案 §16 compose 行；lead 批准 2026-12-06。
   * 为什么不复用 `DEPENDENCY_MISSING`：那个词说的是**我们自己的接线没接上**（模型/节点没装），
   * 而这里是**成片管线的系统依赖缺件**——X-Theater"28 字节占位冒充成片"事故的回归锁：
   * 缺 ffmpeg 时产物数必须为 0，错误码必须可机检（`m3_video.mjs --case no-ffmpeg`）。
   * 使用处：`providers/video-gen/`（compose 能力探测 + 抽帧入口，Lane B 2026-12-06 落地；
 *  目录原命名 `providers/video/`，因 M0 deps 检查③的媒体目录启发式误报源码目录，同日改名——判据不动，改名避启发式）。
   */
  'COMPOSE_NO_FFMPEG',
]);

/**
 * worker 掉线的**死法**（记在 `recovery.workerLostCause`，不是 state）。
 * 两套判死口径必须分开记（§3.2）：即时判 ≠ 等心跳判。
 * 注意：worker 侧 `channel.stats().lastLoss.reason` 用的是 `'exit' | 'heartbeat_stall'`，
 * 与本表是**两个字段两套词**，映射：`exit→process_exit`、`heartbeat_stall→heartbeat_stale`。
 * （lead 裁定 2026-12-04 定的本表字面值；混用会让"7 ms 即时判"与"3 拍停滞"在账本里塌成一格。）
 */
export const WORKER_LOST_CAUSES = Object.freeze(['process_exit', 'heartbeat_stale']);

// ── fleet / Manager（M1-05/06/07；lead 批准 2026-12-04，九组一次性入表，此处是唯一之家）──

/** service 类型（主方案 §12 fleet 记录的 `type`）。 */
export const SERVICE_TYPES = Object.freeze(['comfyui', 'unsloth-studio', 'ollama', 'custom']);
/** 托管模式（同上 `mode`）：managed＝插件起停进程；external＝只连已有端点。 */
export const SERVICE_MODES = Object.freeze(['managed', 'external']);
/**
 * fleet `list/status` 的返回态。
 * **出处：lead 裁定 2026-12-04**（fleet list/status 返回态，无文档逐字来源）—— 没有出处这件事
 * 本身就是可审计的信息，别硬凑一个假出处。
 */
export const SERVICE_STATES = Object.freeze(['absent', 'stopped', 'starting', 'ready', 'degraded', 'unreachable']);
/**
 * 训练/工作流端点的**可达面**（主方案 §12.2 可达态行原文）。非 `loopback` 一律是安全边界：
 * 面板出红条 + 训练类动作前置 `ctx.approval`，**不许静默接受一个可达的训练端点**。
 */
export const REACHABLE_FROM = Object.freeze(['loopback', 'lan', 'tunnel', 'unknown']);
/**
 * Manager 路由族（主方案 §13-2 / `docs/attest/manager-geekpro-2026-12-03.json`）：
 * 真机 custom_nodes 装法是**裸路径 V3.44 全通、`/v2/*` 恒 404**；`/v2` 只在 pip 包
 * `comfyui_manager` 4.x 里注册 ⇒ 族取决于**怎么装的**，不取决于分支名。
 * 协商顺序固定：先 `GET /manager/version` 判族，**不得先打 `/v2`**（白烧一次往返）。
 */
export const MANAGER_FAMILIES = Object.freeze(['v3-raw', 'v4-v2', 'none', 'unknown']);
/**
 * "探不到东西"的**四态**，必须分开 —— 混成一个"没有"就是假产物。
 * · `unreachable`   连不上／服务没起（传输层失败、连接被拒、超时）
 * · `not_installed` 服务在跑，但 Manager 根本没装（custom_nodes 无该目录、pip 也无包）
 * · `flag_off`      装了但没开：`--enable-manager` 是 `store_true` 默认关（§13-1）⇒ 全部 Manager 路由 404
 * · `empty_list`    **清单接口可达且返回空数组**（例：`mode=latest` 在 raw.githubusercontent 不通时
 *                   返回空 `node_packs`）—— 这**不是**"没有可用节点"，渲染成"没有"即违反 §3.10 诚实纪律
 */
export const ABSENCE_STATES = Object.freeze(['unreachable', 'not_installed', 'flag_off', 'empty_list']);
/**
 * 环境自审判定（**字面量抄自 `tools/accept/m0_env_attest.mjs`，此处为唯一之家**：
 * harness 侧必须从本表取，取不到就 `VOCAB_UNKNOWN` 判判据自己红 —— 见 `selftest.mjs` 的跨侧一致性机判）。
 */
export const ATTEST_VERDICTS = Object.freeze(['ACCEPT_REAL_COMFYUI', 'REJECT_FAKE_COMFYUI']);
/** 环境自检的观测注记（同样抄自判据原文；观测态**不是** FailureCode，别混进 `FAILURE_CODES`）。 */
export const ATTEST_NOTES = Object.freeze(['NVML_UNAVAILABLE', 'LOOPBACK_OS_MISMATCH', 'FAKE_RULE_NOT_DETECTING']);
/**
 * fleet / Manager 专用码（lead 批准 2026-12-04）：
 * · `MANAGER_BAD_QUERY`      `getlist`/`getmappings`/`externalmodel/getlist` 缺 `mode` → 服务端 500
 *                            （源码 `query["mode"]` 硬下标）⇒ 一律默认带 `?mode=cache`，并允许降级 `customnode/installed`
 * · `MANAGER_UNREACHABLE`    Manager 面整体不可达（与 `MANAGER_DISABLED`＝装了没开 flag 区分开）
 * · `SERVICE_UNSAFE_LISTEN`  fleet 拒绝该配置：零鉴权 + `--listen 0.0.0.0`／LAN 可达（§12.1 安全行，真机复核仍成立）
 * · `LOG_FULL_READ_FORBIDDEN` `logs` 必须 `readAt` 续读，整读日志一律拒（主方案 §12"logs 禁止整读"）
 */
export const FLEET_CODES = Object.freeze([
  'MANAGER_BAD_QUERY', 'MANAGER_UNREACHABLE', 'SERVICE_UNSAFE_LISTEN', 'LOG_FULL_READ_FORBIDDEN',
  /**
   * 调用方给出的 id 在**对端不存在**（观测/装配面事实）。
   * 出处：lead 裁定 2026-12-04。三条边界：
   *   · **不是 run 级失败** ⇒ 不进 `FAILURE_CODES`，取消/起停一个不存在的 id 记
   *     `applied:false + reason:'unknown_id'`，**不写 `failure.code`**（写进去就等于承认"这次作业失败了"，
   *     而实际上什么都没发生）；
   *   · **不是 `BAD_SPEC`**：名字本身合法（是个非空字符串），缺的是"对端有这条记录"这个事实 ——
   *     把两者混成一个码，面板就分不出"你参数写错了"和"这台机器上没这个服务"；
   *   · 必须有真实使用处（`fleet.mjs` 的记录解析），不许当预留词。
   */
  'NOT_FOUND',
  /**
   * lifecycle 起停的拒绝码（fleet.mjs 真实使用处，2026-12-05 补进 FLEET_CODES）。
   *   · `NO_CONTROLLER`：`start/stop/restart` 只对 `mode=managed` 开放，external 服务没有启停权
   *     （fleet.mjs:365）；queue.mjs:474 的 unowned job 拒绝也用它——同一个语义"我们没有控制权"。
   *   · `EGRESS_DENIED`：`observationOnly` 服务只观测不接管，lifecycle 一律拒（fleet.mjs:362）；
   *     出口闸门拒绝也用它（fleet.mjs:73）——同一个语义"这条路不通"。
   * 两码都已在 `FAILURE_CODES`（:179-180），这里是给 fleet 面的 `fleetCode()` 取词口补登记，
   * 不是新造词；m1_fleet 的 lifecycle 判据用 `V.fleetCode()` 取它们。
   */
  'NO_CONTROLLER', 'EGRESS_DENIED',
]);

/** `seqKey(1)` → `'e000000000001'`。零填充宽度改了会破坏"字典序==写入序"，别动。 */
export function seqKey(n, { prefix = SEQ_PREFIX, width = SEQ_WIDTH } = {}) {
  if (!Number.isInteger(n) || n < 0) throw new TypeError(`seqKey：seq 必须是非负整数，收到 ${JSON.stringify(n)}`);
  return prefix + String(n).padStart(width, '0');
}
/** `seqOfKey('e000000000001')` → 1；不是 seq 键则返回 NaN（读侧自己过滤）。 */
export function seqOfKey(key, { prefix = SEQ_PREFIX } = {}) {
  return typeof key === 'string' && key.startsWith(prefix) ? Number(key.slice(prefix.length)) : NaN;
}

/**
 * §2.6 `RunRecord` 的合法字段集（**唯一的字段白名单**）。
 * 工具层/装配层写 run 时多出来的键一律算**漂移**：不致命（不丢数据），但必须打 warn，
 * 否则 `model/modelSha/recipeSha16` 这类本该在 manifest 血缘或 `media_models` 里的东西
 * 会在 run 表里长出第二份真相，两个地方各说各话。
 */
export const RUN_FIELDS = Object.freeze([
  'runId', 'jobId', 'owner', 'sessionId', 'turn', 'toolCallId',
  'provider', 'service', 'endpoint', 'scene', 'recipe',
  'idemKey', 'attempt', 'parentRunId', 'chainRoot',
  'dispatch', 'externalId', 'externalIdKind', 'state',
  'cancelMode', 'cancelApplied', 'cancelledBy', 'lease', 'refPaths', 'usage', 'failure',
  'artifacts', 'recovery', 'createdAt', 'updatedAt',
]);
