# tools/accept/ · M0 验收基座（Lane A）

> 一句话：**任何任务的"过"都必须由这里某支脚本的 exit code 给出**；没有对应脚本的任务不许标完成（`docs/archive/build-plan-m0.md` §1.1）。
> 归属：本目录与 `test-fixtures/` 由 Lane A 负责；`spikes/`、`src/`、`docs/` 不由本目录的作者改。

## 1. 脚本清单与跑法

| 脚本 | 判什么（一句） | 门禁 | 命令 |
|---|---|---|---|
| `run_all.mjs` | 逐脚本汇总 exit code + 三条 grep 门禁；三态分明，超时判红 | G12 | `node tools/accept/run_all.mjs --milestone M0 --no-net`<br>**过线用 `--strict`**（skipped 计红）；`--repeat=N` 整套跑 N 遍杀偶发绿；`--only`/`--grep` 跑子集 |
| `m0_env_attest.mjs` | 反作弊环境取证：`-fake` / `(FAKE)` / NVML / 取消通路 → `attest.json` | G2 | `node tools/accept/m0_env_attest.mjs --endpoint http://127.0.0.1:8188`（**本机必须 exit 1 + `verdict:REJECT_FAKE_COMFYUI`**）<br>`--fixture real` → `ACCEPT_REAL_COMFYUI`<br>`--case git-boundary` → `.git` 穿透自检 |
| `m0_core.mjs --case tools` | 四工具与 Host 方法双射、两调用者同返回、返回 ≤2 KB、readAt 禁整读、未声明 `providerParams` → `BAD_SPEC`、四动作前置审批 | G3′ | `node tools/accept/m0_core.mjs --case tools` |
| `m0_core.mjs --case persist-gate` | 缺 R 字段拒落 `BAD_SPEC`／`CONSENT_MISSING`／`MODEL_MISSING`；库里 `0`/`''` 占位值零命中 | G5 | `… --case persist-gate` |
| `m0_core.mjs --case publish-gate` | 三种缺件各判 `PUBLISH_BLOCKED` 且**工作区零文件**；盖章写 `delivery.*` + `media_stats{kind:publish}` | G5 | `… --case publish-gate` |
| `m0_core.mjs --case gc` / `m0_ledgers.mjs --case gc` | 无审批 delete=0、`usedBy>0` 拒删、四步删除、墓碑命中 `GHOST_ASSET` | G8 | `… --case gc`（两份跑**同一份**断言 `lib/case_gc.mjs`） |
| `m0_core.mjs --case vram-attribution` | Windows `used_memory=[N/A]` → `miB:null`+`attribution:unknown`，未知量**不折算成我方**；假服务 → `unobserved` 且不产 `reserved` grant | G4 | `… --case vram-attribution` |
| `m0_ledgers.mjs --case runs-recovery` | **真 kill -9** 后 `externalId/state/endpoint/refPaths` 不丢；未知态 reconcile 成 `orphan_suspect` | G6 | `node tools/accept/m0_ledgers.mjs --case runs-recovery` |
| `m0_ledgers.mjs --case stats` | seq 单调+零填充字典序＝写入序、只 put、崩溃只留空洞、`Σevents==agg`、15 个 kind 全可写 | G7 | `… --case stats` |
| `m0_ledgers.mjs --case export` | 导出列名/行键名词表机检（禁结算类字段），带负控 | G8 | `… --case export` |
| `m0_ledgers.mjs --case metrics` | §17.2 三口径的分母/分子与 `cancelledBy`；样本 <50 只报数 | G8 | `… --case metrics` |
| `m0_cloud.mjs --case t2i-offline` | 直取型出卡、SSE 断流续传不重复扣配额、缺 `cancel` 走 core 超时兜底写 `TIMEOUT`、鉴权头原值到达、multipart/8 MiB 对账、取消可观测、`kill -9` worker → `WORKER_LOST` + 重放幂等 | G9/G10 | `node tools/accept/m0_cloud.mjs --case t2i-offline --no-net` |
| `m0_cloud.mjs --case probe` | 带 key 才跑一次真生成；**无 key → `verdict:skipped(no-key)`，绝不算 pass** | G10 | `… --case probe`（给 key：`--api-key …` 或 `DSH_FIXTURE_CLOUD_KEY`） |
| `m0_cloud.mjs --case rehearsal` | plan §20 五条演练 | G10 | `… --case rehearsal` |

| `artifact_clean.mjs` | 落盘规则执行器：查豁免条件（可再生申报 + 自清）、拒绝删证据 | G0 | `node tools/accept/artifact_clean.mjs --check [--strict]`<br>`… --clean --what runlog-temp[,artifacts] [--dry-run]`<br>`… --selfcheck`（判据自检，防这张表空跑） |

共用件：`lib/harness.mjs`（三态 + `verdict:` 行 + exit code）、`lib/laydown.mjs`（落盘口径权威表，`artifact_clean.mjs` 与跑器共用）、`lib/contract.mjs`（接口契约 + 实现装配）、`lib/store_fake.mjs`（宿主 `KvTable` 同形替身 + append-only 约定 + spy）、`lib/domains.mjs`（§2.6 六域声明，可直接抄进 core）、`lib/seed.mjs`、`lib/case_gc.mjs`、`lib/child_crash.mjs` / `lib/child_worker.mjs`（被 `kill -9` 的两个子进程）、`lib/util.mjs`（断网守卫、独立 DSH_HOME、canary 采集）。
夹具：见 [`test-fixtures/README.md`](../../test-fixtures/README.md)。

## 2. 输出契约（门禁只认这个）

```
ok   <case>/<断言名>  — 细节          ← 一条断言一行
FAIL <case>/<断言名>  — 原因
SKIP <case>/<断言名>  — 原因
impl core=fake 骨架替身（待 Lane 替换）  ← 被测物来源，见 §3
summary: pass=N fail=N skipped=N
verdict:pass | fail | skipped(<reason>) | ACCEPT_REAL_COMFYUI | REJECT_FAKE_COMFYUI
{"script":…,"case":…,"verdict":…,"checks":[…],"failures":[…],"impls":{…}}   ← 末行 JSON
```

exit code：`0` 全绿（含 skipped-only）／`1` 有红／`2` 用法错／`3` 脚本自身崩。
**`skipped` 不等于 `pass`**：`run_all --strict` 下 skipped 一律算红 —— 当前 `m0_core --case deps`（M0-11 未落地）与 `m0_cloud --case probe`（无 key）在 strict 下就是两条红，**这是设计如此**：拿 `--no-net` 的绿当 M0 放行是禁止的，跑器每次都在输出里明写这条规则。

**判据不许靠计时器猜**：需要"传输中"状态的用例（下载取消）由夹具云限速（`/blob/8mb?pace=<ms>&rid=<句柄>`），判据轮询服务端已发字节、确认**确实在途**才下手；`bytesSent` 由夹具自己计（Node 25 里 `res.bytesWritten` 传输途中是 `undefined`，拿它当证据会让断言恒真）。worker 侧同理：请求必须活到响应体读完才可 `cancel`，收到响应头就摘牌是错的。

## 3. 现在的绿是谁撑的（**替换点**）

判据脚本只认 `lib/contract.mjs` 的签名（照设计文档 §2.2/§2.4/§2.6/§2.7/§2.9/§2.10 抄写）。实现来源按序解析：

1. `--impl core=/abs/path.mjs`（逗号可给多个：`--impl core=…,worker=…`）
2. 环境变量 `DSH_ACCEPT_IMPL_CORE` / `DSH_ACCEPT_IMPL_WORKER` / `DSH_ACCEPT_IMPL_PROVIDER_CLOUD`
3. `DSH_ACCEPT_IMPL_ROOT=<目录>` 下的 `core.mjs|worker.mjs|provider-cloud.mjs`
4. 仓库候选路径：`src/accept/impl/core.mjs`、`src/dsh-media-core/accept.mjs`、`packages/dsh-media-core/accept.mjs`、`src/accept/impl/worker.mjs`、`src/dsh-media-core/worker/accept.mjs`、`src/accept/impl/provider-cloud.mjs` …
5. 都没有 → `fakes/<name>_fake.mjs`（Lane A 的**注入式替身**），并在输出里打 `impl …=fake`

**显式指定即承诺（三态，`m0_core.mjs --case impl` 机器判过）**：`--impl name=…` / `DSH_ACCEPT_IMPL_<NAME>` / `DSH_ACCEPT_IMPL_ROOT` 一旦给出，就不许「找不到就退回替身」—— 路径不存在 / 模块加载失败 / 缺约定导出，一律 `impl <name>=ERROR reason=…` 并 **exit 2（配置错误，不是用例失败）**。拼错一个路径就能拿替身判绿，比判据空跑更危险，因为它连「我在用 fake」都不说。

| 态 | 何时出现 | 输出 | exit |
|---|---|---|---|
| `impl core=real <路径>` | 显式或自动发现的实现**加载成功且通过契约核** | 打路径 | 由用例自己判 |
| `impl core=fake 骨架替身…` | 只有自动发现（候选路径全空）才允许兜到替身 | 明写替身 | `--strict` 下计红 |
| `impl core=ERROR reason=…` | 显式来源解析不到 / 加载失败 / 缺导出 | `verdict:config-error` | 2 |

`--strict` 下任何 `=fake` 计红（`impl/<name> 用替身` 逐条点名），M0 该有真实现的位置空着就是红，不许悄悄过。反例条目常驻跑器：`--case tools --impl core=/nope/x.mjs` 必须 exit 2。

**替身撑起来的绿不算过线**，它只证明两件事：判据能跑、断言不是空跑（每个 case 带 anti-vacuity 或负控：闸门一律拒／一律放、词表机检抓不到、四步删除缺步没被识破 —— 都会被判红）。

| 被测名 | 今天撑绿的东西 | Lane 落真实现要满足的形状 |
|---|---|---|
> **四槽自动发现现状（2026-12-04）**：`CANDIDATES` 里 core / ledgers / worker / provider-cloud 全部指向
> `dsh-media-core/src/accept-impl/{core,ledgers,worker,provider_cloud}.mjs`（或 `src/ledgers/index.mjs`），
> 默认套件即跑在真实现上（`impl …=real` 四行），`--strict` 下 `impl 替身而红` 归零。
> 显式 `--impl` 仍是最高优先；未知槽位仍 `exit 2`（`assertKnownSlots` 行为未变）。

| `core` | `fakes/core_fake.mjs`：`persistArtifact/publish/gc/compute/classifyAttribution/appendStat/reconcileRuns/metrics/exportEvents/recomputeAgg/chargeQuota/submitIdempotent/watchWorker/withTimeout/registerProvider` + `tools()/hostMethods()/callHost()` | `createMediaCore(opts) → MediaCore`（`lib/contract.mjs` 的 `CONTRACT.core` 逐成员核，缺项 `BAD_SPEC`）；`opts` 收 `{home,domains,log,approval,clock,providers}` |
| `worker` | `fakes/worker_fake.mjs`：真发 HTTP/真落盘/真 abort/带 `Last-Event-ID` 续传/一次性 ticket 换鉴权头/超限帧 spill | `createWorkerChannel(opts)` → `{http,download,sseOpen,cancel,authAcquire}`（§2.4 的 op 形态） |
| `provider-cloud` | `fakes/provider_cloud_fake.mjs`：直取型（无 `cancel`）+ 队列型（SSE+`cancel`） | `createCloudProvider({baseUrl,mode})` → `MediaProvider`（`compile/submit/artifacts` 必备，零 fetch/零 fs 写：出网只走 `ctx.http`） |


**自动发现现状（2026-12-04）**：`CANDIDATES.core` 已增列 `dsh-media-core/src/accept-impl/core.mjs`，
`CANDIDATES.ledgers` 指向 `dsh-media-core/src/ledgers/index.mjs` —— 两本账与 core 内核落地后，默认套件
就跑在真实现上（`impl core=real` / `impl ledgers=real`），不再依赖操作者手滑传对 `--impl`；显式 `--impl`
仍是最高优先，且坏了必 exit 2。`m0_ledgers` 按 **ledgers + core 组合**装配：账本成员谁真用谁（两边都是替身
时保持 core 那份，见 `lib/contract.mjs:composeLedgerCore`）。

> 自动发现带出来的两条实测红（**是真红，别为了让它绿去放宽判据**）：`m0_cloud --case t2i-offline`
> ① 同 `idemKey` 的 `chargeQuota` 第二次仍 `charged:true`（SSE 断流续传会重复扣配额，plan §20 演练要求不许）；
> ② kill -9 worker 后账本标成 `orphan_suspect`，判据要的是 2 个心跳周期内 `WORKER_LOST`。
> 两条都归 core 线（成员存在、语义未达），Lane A 未做任何降级。

宿主侧替身：`lib/store_fake.mjs` 的 `openDomain/makeAppender` 与宿主 `KvTable` 同签名（**含两个坑**：无 append 原语、`update` 要求 key 已存在）。Lane 换成 `ctx.storageDomain.defineDomain(...)` 时，`lib/domains.mjs` 的六份 spec 可整段抄走。

## 4. 门禁闸门（`run_all` 内置；**改一条就要回来看这张表**）

权威名单是 `run_all.mjs` 里的 `checks[]`（由 `gate:闸门注册表` 机检"声明==注册、无重名、每条都扫过东西"），本表是给人看的解释。跑一条命令就能看到当下的名单：`node tools/accept/run_all.mjs --milestone M1 --no-net`。

| 门禁 | 判据 |
|---|---|
| `gate:反作弊后门` | `tools/accept/**/*.mjs` 里不得出现 fake 放行开关字面量或"放行分支"；`m0_env_attest` 只能靠换 `--endpoint` 换环境 |
| `gate:零运行时依赖` | `tools/accept/` 与 `test-fixtures/` 的 import 只允许 `node:` 内置与相对路径；禁 `@deepseek-ai/*`、禁任何裸包名、仓库 `package.json` 不得有 `dependencies` |
| `gate:不出公网` | `--no-net` 下源码里不得出现公网主机字面量；运行时任何非回环/非私网出站 → `EGRESS_DENIED`（`lib/util.mjs:assertAllowedUrl`） |
| `gate:断言粗筛（元审计器）` | 哑判据比红判据危险：M1/M2/M3 形状 + M4（用了没申报的枚举），扫每条判据是否真有断言、是否 `ok(true)` 之类自证 |
| `gate:词表一致性` | 判据用的 state/code/taxonomy/rule 必须存在于唯一词表之家 `dsh-media-core/src/ledgers/vocab.mjs`；取不到词 ⇒ 红，**不许找近义词顶**（见 §4c-5） |
| `gate:落盘规则` | 见 §4b。hard 恒红；soft 仅 `--strict` 计红（soft 以 `artifact_clean.mjs --check` 现算为准，别照抄文档里的数字） |
| `gate:夹具纪律` | 夹具端三类放水（缺鉴权放行／一次性凭证可复用／故障状态码被洗成 2xx）必须在判据语料里有对应断言；带放水版判据孪生做鉴别力对照（扫不出差别＝闸门红），见 §4c-5 |
| `gate:真实现覆盖` | 仅 `--strict`：`REAL_COVERAGE` 里每条 `(script,case,slot)` 必须被 ≥1 条真实现跑过；缺覆盖＝红。故意跑替身做**对照**不阻断，缺真实现才阻断（见 §4c-4b） |
| `gate:文档可执行` | 文档代码块里的 `node <脚本>.mjs` 必须存在；凡写出来的 `--case X`（含表格里的反引号承诺）必须真在该脚本注册。带死命令孪生 `test-fixtures/backdoor-probe/dead_doc_probe.md`：它一条都没被判红 ⇒ 本闸门红（正则漏匹配 ⇒ 读者一直照坏文档敲） |
| `gate:闸门注册表` | 闸门自身的可信性：声明数==注册数、无重名、每条都跑过且 `gateSee(n)` 申报扫过 ≥1 项、闸门内部抛错进 harness 桶（见 §4d-4） |
## 4b. 落盘规则（lead 裁定 2026-12-03，权威表在 `lib/laydown.mjs`，申报表在 `test-fixtures/laydown.json`）

**基线规则**：验收基座的新文件只准出 `tools/accept/fixtures/`（夹具）与 `tools/accept/out/`（脚本产物）。

**豁免**（两条都必须同时成立，缺一即不豁免）：

| 豁免根 | 为什么豁免 | 条件 ① 可再生 | 条件 ② 能自清 |
|---|---|---|---|
| `artifacts/**` | 内容寻址（文件名带内容 hash）、可再生 | 必须在 `test-fixtures/laydown.json` 的 `regenerators[]` 里申报再生器（`script` 存在或 `evidence` 文件存在）；未申报 → soft `UNDECLARED_REGEN` | 由 `artifact_clean.mjs --clean --what artifacts` 收 |
| `spikes/**/runlog/**`（含 `temp/*.bin`） | spike 跑动产物 | 重跑 spike 即再生 | spike 必须自带 `--clean`/self-clean，**跑完不留 `temp/`**；残留 → soft `NOT_SELF_CLEANED`。过渡期可 `node tools/accept/artifact_clean.mjs --clean --what runlog-temp` |

**证据永久豁免**：`docs/attest/**` 是证据 —— 永久豁免，且 **clean 一律拒绝删它**（`E_REFUSE_EVIDENCE`，`run_all` 里有一条期望红的条目专门验这件事：`artifact_clean.mjs --clean --what docs/attest` 必须 exit 2 且一个文件都不掉）。证据目录被清空 = hard `EVIDENCE_MISSING`。

**当前实况**（2026-12-03 收口时）：`--check --strict` → `violations=0 soft=0`、`evidence=6`。`spikes/m0-02-egress` 的 selfcheck 已在每次退出（含 fatal 路径）清 `runlog/**/temp/**`（收掉 22 文件 / 10.3 MiB），另有 `--keep-temp`（默认关）与 `--clean`；申报表里对应条目记 `selfClean[].status:"self-clean"`（该字段 `laydown.mjs` **不读**，纯记账，判据只看磁盘实况）。**别照抄这行数字**，自己跑 `node tools/accept/artifact_clean.mjs --check --strict`。

`artifact_clean.mjs --selfcheck`（跑器里是绿条目）用三棵合成树判这张表不是空跑：证据缺失要报、temp 残留要报、未申报再生器要报、合规树必须**零信号**、基座自己落 `.bin` 要报、clean 请求删证据必须拒绝且证据文件数不变、clean 之后 `NOT_SELF_CLEANED` 必须归零。

## 4c. harness 指纹与协作规矩（**改动 harness 前必读**）

**规矩：验收结果必须可归因到 harness 版本。** 2026-12-03 实锤过一次：同一条命令、同一份被测实现，
23:45 跑 `m0_core --case impl` 是 exit=1，core 线早些时候是 9/9 pass，23:48:21 之后是 pass —— 唯一变量
是当时 Lane A 正在改 `m0_core.mjs`。**没有版本号的绿等于没有绿**：既判不了是谁判的，也复现不出来。

1. 每个脚本（含 `run_all`）在 **stdout 第一行** 与 **落盘 JSON** 里都带 `harnessFingerprint`：
   `lib/contract.mjs`、`lib/harness.mjs`、`lib/laydown.mjs`、`lib/util.mjs` + **被调用脚本自身** 的
   `sha256`（短 12 位）+ `bytes` + `mtime` + `node` 版本 + `computedAt`。人眼看 `harness: contract=… m0_core=…` 那一行即可。
2. `run_all` 会拿子进程自报的指纹与**自己按盘上内容重算的**那份比对：对不上就是 `HARNESS_DRIFT` → 该条判红
   （"跑动中被人改了脚本"的绿不算数）。这条检查本身可证伪：`DSH_ACCEPT_TEST_DRIFT=1 node tools/accept/run_all.mjs …`
   伪造一次漂移，实测 `exit=1` 并打出 `HARNESS_DRIFT：contract.mjs 子进程=deadbeef0000 跑器=…`；不带该变量时 `exit=0`。
3. `artifact_clean.mjs --selfcheck` 里有 4 条指纹自检（JSON 里有指纹／stdout 有 `harness:` 行／与盘上重算一致／
   被测脚本自身在指纹里），防止以后有人改了脚本忘了这机制。
4. **协作**：`tools/accept/**` 由 Lane A（lane-accept）独占改动；其他 lane **不要**在被测线跑验收的同时改 harness。
   改完的广播义务：① 先本地 `run_all --milestone M0 --no-net` 与 `--strict` 各跑一遍（不接管道，贴真退出码）；
   ② 报出本次的 `harness:` 指纹行；③ 说清哪些条目的期望变了。收到广播之前，其他 lane 手里的"绿"若指纹与当前盘上一致才算有效。
5. **判据必须有鉴别力**（永远红的断言和永远绿的断言同样不能区分对错）。`--case impl` 的 fail-closed 断言留了正反两次实测记录：
   - 把 `lib/contract.mjs` 里 `assertKnownSlots` 的抛错临时摘掉（`if (!bad.length) return;` 后加 `if (1) return;`）→
     `node tools/accept/m0_core.mjs --case impl` **exit=1**，红 4 条，其中端到端那条打出 `必须 exit 2，实得 0`（＝静默判绿的现场）；
   - 恢复（`sha256` 回到 `4c3914cae7c5`）→ **exit=0**，`summary: pass=20 fail=0 skipped=0`。
   - 同一 case 里每条"必须拒绝"都配了一条"合法输入必须通过"的反向断言，防止有人把判据改成永远红。

### 4c-1. 冻结窗口（**改 harness 前必做**）

```
node tools/accept/harness_lock.mjs --acquire --owner lane-accept --ttl 50 --note "在加词表门禁"
node tools/accept/harness_lock.mjs --status          # 被测线跑验收之前先读它
node tools/accept/harness_lock.mjs --release --owner lane-accept
```

- 被 **held** 期间：`run_all` 第一行之后会打 `harness-lock: HELD by …`，并在汇总 JSON 里带 `harnessLock`。
  被测线（core / 账本 / 工具 / cloud）读到 HELD 就**不要跑验收**，加了 `--require-free` 会直接 `exit 2 / verdict:config-error`。
- 为什么这么硬：2026-12-04 实测两次"同一分钟里 harness 和被测都在改文件"——同一条命令 23:45 `exit=1`、
  23:48 `pass`；01:04 那次 `run_all fail=2` 时 `core/kernel.mjs`、`core/queue.mjs`、`ledgers/index.mjs`
  和我自己的 `m0_cloud.mjs` 在近 12 分钟内都被写过。那种窗口里的绿和红都不能记账。
- 解除义务：acquire 的人必须自己跑完 `run_all --milestone M0 --no-net` 与 `--strict` 再 release，
  并把 `harness:` 指纹行与 `harness-lock: free` 一起广播。锁超时（ttl）自动视为未冻结，但补 release 是你的事。

### 4c-2. 错误分级（谁的锅，写在输出里）

| 分级 | exit | verdict | 覆盖 | 依据 |
|---|---|---|---|---|
| `config` | 2 | `config-error` | `IMPL_UNRESOLVED`、`IMPL_FAKE_NOT_ALLOWED`、`HARNESS_INJECTION_MISSING`、`VOCAB_UNKNOWN`、`DEPENDENCY_MISSING` | 槽位未登记 / 注入件缺失 / 判据造词 / 依赖 lane 未落地 ⇒ **不是被测逻辑失败** |
| `logic` | 1 | `fail` | `BAD_SPEC`、`EGRESS_DENIED`、`TIMEOUT`、`QUOTA`、`NODE_MISSING`… | 判据要求的语义未达标 ⇒ 记在被测实现头上 |
| `crash` | 3 | `crash` | 未归类异常 | 宁可吵闹，不许静默放过 |
| `harness` | 2 | `config-error` + `‼ HARNESS` 行 | `ReferenceError`、`… is not defined`、`… is not a function`、栈顶落在 `tools/accept/**` 的 `TypeError` | **判据脚本自己写坏了**（重命名漏改、成员拼错）⇒ 点名脚本判 Lane A 红，与被测实现无关 |
| `usage` | **4** | `usage` | 漏 `--case`、未知 `--case` 等命令行用法错 | **是用法错，不是配置错**（lead 裁定 2026-12-04，core 线提出）：少敲一个参数与"某条线的装配/依赖没落地"在汇总里长得一模一样，就没人看得出后者需要人去查 |

`run_all` 把四桶**分开计数**（`usage-error` / `config-error` / `harness-red` 都不再混进 `fail`）：
`summary: pass=… expected-red=… fail=… usage-error=… config-error=… harness-red=… skipped=… total=…`，JSON 里是
`counts.{fail,usage_error,config_error,harness_red}` + `failures[]`（每条带 `bucket:'logic'|'usage'|'config'|'harness'`）+ `configErrors[]`/`harnessErrors[]`。
**四个桶都拦 `verdict` 与退出码**（`blocking = fail + usageErr + cfgErr + harnessRed`）：`harness-red>0` 却 `verdict:pass` 是**不可能状态**（2026-12-04 实修，账本线抓到过）。

### 4c-4. 退出码表（**加新码之前先查这张表**）

没有这张表，分级迟早又混起来 —— 所以每个数都写清"谁产生、汇总里算哪一桶、要不要人去看"。

| exit | 语义 | 谁产生 | summary 计数 | 要人去看吗 |
|---|---|---|---|---|
| 0 | 判定通过（含合法 skipped） | `h.finish()` | `pass` / `skipped` | 否 |
| 1 | 被测逻辑红 | `ok/eq/deepEq` 断言失败、`logic` 类异常 | `fail` | **是**：记在被测实现头上 |
| 2 | 装配/依赖未落地 | `IMPL_UNRESOLVED`、`HARNESS_INJECTION_MISSING`、`VOCAB_UNKNOWN`、`DEPENDENCY_MISSING`、`assertKnownSlots` | `config-error` | **是**：某条线的东西没落地，或判据造词 |
| 3 | 崩（未捕获异常） | `runMain` 兜底 | `fail` + `verdict:crash` | **是**：宁可吵闹 |
| 4 | 用法错（漏参数/未知 case） | `usage()`（`lib/util.mjs`） | `usage-error` | 一般不用：调用者手误，与被测物无关 |
| 其他 | — | — | — | **先改这张表再改代码**；`EXIT` 常量在 `lib/harness.mjs:19` |

证伪留痕（2026-12-04）：把常驻条目 `m1_admission.mjs []（不带 --case）` 的 `expectRed` 临时关掉再跑，
必须落进 `usage-error=1` 且 `run_all exit=1 / verdict:fail`；实测如此（恢复 `expectRed:true` 后是
`EXP m1_admission.mjs exit=4 verdict=usage`、`usage-error=0`、`M0 exit=0`）。
另一条顺带修掉的坑：用法错不创建 harness ⇒ 没有指纹可比，`fingerprintDrift` 对 `verdict:usage` 的条目直接跳过，
否则会被误判成 `HARNESS_DRIFT`（我第一版就误判了，是这条常驻反例当场逮住的）。
实锤背景：2026-12-04 我把 `m0_cloud.boot()` 改成 `bootCore` 后漏改旧名 `coreImpl`，四条 cloud 用例全被记成"被测 config-error"，
害得所有人去查自己的注入 —— 这类错以后由 `harness` 桶直接点名。

每条 FAIL 行都打 `分级：<cls>（<code>）→ exit N —— <依据>`。实测（账本线报的分级失真已修）：
`DSH_ACCEPT_IMPL_CORE=<账本适配层> node tools/accept/m0_core.mjs --case tools` →
**exit=2** + `HARNESS-ERROR DEPENDENCY_MISSING` + `分级：config（DEPENDENCY_MISSING）→ exit 2`（改之前是 exit 3「脚本自身异常」）。

### 4c-3. 判据不许造词

枚举只准从唯一词表之家 `dsh-media-core/src/ledgers/vocab.mjs` 经 `lib/vocab.mjs` 的 `V.*` 取；
取不到抛 `VOCAB_UNKNOWN` → **exit 2 判 harness 红**（实测：把 `V.state('orphan_suspect')` 改成
`V.state('worker_lost')` → `exit=2` + `HARNESS-ERROR VOCAB_UNKNOWN`，恢复后 `exit=1` 只剩真红）。
反面教材就是我自己的 `state='worker_lost'`：§2.6 八态里没这个词，worker 掉线是**观测/失败事实**，
基底的做法是 `state='orphan_suspect'` + `failure{code:'NODE_MISSING',stage,message}` + `recovery.workerLost`
+ `queue_wait{rule:'WORKER_LOST'}`（见 `core/queue.mjs:244-263`），判据已按这个改，替身也对齐了。
门禁 `gate:词表一致性` 机判：扫 `tools/accept/**` 里的 `state/code/taxonomy/rule/outcome/...` 字面量，
逐个对照 vocab 清单或基底源码，出现未知值 → 门禁红（非空跑：曾抓到 12 处，误报已按注释剥离与 failure 上下文收敛）。

### 4b-1. `tools/accept/out/**` 的归属（别让它变成无人管区域）

| 文件 | 性质 | 再生方式 | clean 行为 |
|---|---|---|---|
| `out/attest.*.json` | **证据**（与 `docs/attest/**` 同级） | `m0_env_attest.mjs` 每次跑现生成 | `--clean --what harness-out` **一律拒绝**（`E_REFUSE_EVIDENCE`），`artifact_clean --selfcheck` 有机判 |
| `out/harness-lock.json` | 运行期状态（冻结窗口锁） | `harness_lock.mjs --acquire/--release` 自管，删了不影响正确性 | `--clean --what harness-out` 可删 |

申报位置：`test-fixtures/laydown.json` 的 `runtimeState[]`（`pattern: tools/accept/out/**`、`cleanToken: harness-out`）；
白名单在 `lib/laydown.mjs` 的 `RULES.ownAllowed`。实测：`--clean --what harness-out --dry-run` → `would-remove harness-lock.json`
+ 两个 `attest.*.json` 全 `REFUSED E_REFUSE_EVIDENCE`；`--check --strict` 仍 `exit=0`。

### 4c-4b. `--strict` 到底该喊什么（2026-12-04 重定语义）

`--strict` 的职责是**不许看起来全绿**，不是"替身不许存在"。两件事必须分开计数：

| 情形 | 计数 | 阻断 verdict | 为什么 |
|---|---|---|---|
| 条目**故意**注入替身做契约对照，且同 `(script,case)` 有真实现条目 | `impl_fake_controls` | **否** | 让"故意跑替身"永远红 ⇒ 人开始忽略红色（记分板挂假警情的代价今天已付过一次） |
| 槽位在 `CANDIDATES` 里有真实现，但该 case **只有**替身条目 | `fail_impl_fake` + `gate:真实现覆盖` 进 fail | **是** | "真实现从未被判据验过"是真漏洞（今天照出 `submit`/`observe` 从没吃过真 provider） |
| 环境性 skipped（无 key / 未施工） | `skipped` → strict 计红 | **是** | 这是"还没真做到"的诚实标志，**不加不阻断桶**；红因 note 必须写清**谁能关、怎么关** |
| 替身自己红（非"用替身"这一条） | fail | **是** | 契约对照该红就红 |

规矩：
1. **规则上线前必须先红给 lead 看**（`gate:真实现覆盖` 就是先红在 `submit/observe` 上，再补条目）——补完才第一次跑的规则不算活的。
2. `REAL_COVERAGE` 是**声明式**表（`script / case / slot / why`），只统计**本次 milestone 的条目范围内**的 case：跑 M0 不许被 M1 的条目要挟（跨里程碑要挟＝新的假警情）。
3. 槽位在 `CANDIDATES` 里没有可解析真实现 ⇒ **不要求**（不拿没落地的东西卡人，也不许为了变绿把条目摘掉）。

### 4c-5. 未判定与"兜底"的通用纪律（**不限 M1**）

1. **判据自己拦下的出网 ⇒ 不算证伪成功。** 负控要证明的是"实现会拒"，不是"我的闸门把调用掐了"。
   出网被本判据的 `--no-net` / 出口闸门掐断时，负控必须转 `skipped(egress-denied-by-judgement-gate)`，
   **不许计绿**。否则可以用闸门把负控做绿 —— 这是最隐蔽的一种自欺（2026-12-04 lead 认可）。
   同理：取消/写操作没被允许发生时，不许拿"没发生的现场"要求实现交出"发生后的结果"
   （如 `skipped(cancel-not-applied)`），也不许反过来把它记成通过。
2. **skip 必须可查才算 skip。** 一律走 `h.test` 返回 `{skipped:true, reason}`，落到 `summary: skipped=` 与落盘 JSON；
   `--strict` 下 skipped 计红。收尾用 `h.names()` 比对 `EXPECT[case]`，把没跑到的判据**逐条点名**补成 skipped —— 少跑的判据比红的判据更危险。
3. **夹具不许比真对端宽松。** 夹具放宽一格，实现就能在那一格上圆场，判据跟着一起瞎。
   2026-12-04 实锤：夹具云的队列路由不校验鉴权头（直取路由校了），于是"没给凭证也能提交"看起来是实现的行为；
   补齐对端纪律后同时照出两处真缺陷 —— provider 无凭证仍交句柄、以及**我自己两处判据**（`child_worker` 从没带鉴权头、
   一次性 ticket 被复用）。判据侧的写法保持两态都可接受（出网前拦住 **或** 被对端 401 拒并由 provider 翻成 `AUTH`），
   但**不接受"两者皆无"**。加固件时请同步加"确实在打"的前置断言（如 `inflight.bytesWritten>0`、`requests.length>=1`），
   否则一次没出网会让"≤ 上限"这类断言白给一个绿 —— 空跑的判据比红判据危险。
4. **取不到词就该红，不许拿近义词顶上去。** `V.failureCode('X')` 抛 `VOCAB_UNKNOWN` 时的正确反应是
   "申请入表 / 改用真正同义的现有词（语义要对得上命名空间）"，**不是**找一个长得像的词继续跑
   （2026-12-04 实锤：我用 `V.knownWord('BAD_RESPONSE')` 兜"对端 5xx"，而 `BAD_RESPONSE` 在 IPC 命名空间专指"帧格式坏"
   ⇒ 同一个 token 两处不同义，且把 lead 的裁决定理悄悄绕过去了）。正确做法：红着，报给词表之家入表（`PEER_FAULT`）。

### 4c-6. 恒等式与"待定案"：两种最容易被误当证据的红/绿（2026-12-04 两条实锤）

**A. 恒等式不得当证据（比没判据更危险 —— 它永远绿）。**
真机线实测：**同 seed、同图两次跑，产物 PNG 的 sha256 不同**（`ab85323f…` vs `8c94f0a1…`）。
所以"产物 hash 相等"**不是**确定性或回归的证据。取件类判据一律拆两档（见 `m1_comfyui.mjs --case artifact`）：

| 档 | 数据出处 | 允许断言 | 明令禁止 |
|---|---|---|---|
| **回放档** | `docs/attest/**`（字节就是从这搬来的） | 与权威值逐字一致 | 把它当"确定性/回归"证据 —— note 必须写"这是恒等式，不测真机确定性"，并 `h.fact('hash-equality-is-identity', …)` |
| **真机档** | 真机/真对端产物 | 字节>0、**自己解** PNG 魔数与 IHDR 尺寸、非 `CACHE_REPLAY`、自报 sha 与自己复算一致 | **断言 hash 等于任何常量**（真机两次就不等）；transport 若仍是 attest 回放，必须 `h.fact('real-tier-on-replay', …)` 说清"结构成立≠真机确定性已验" |

同理：`reported.bytes` 与自己数的字节数、`reported.dims` 与自己解的 IHDR，都是"自报 vs 复算"，合法；
而"自报 vs 从同一份 attest 抄来的期望值"是恒等式，必须标注。**provider selfcheck 里所有"与 attest sha 逐字一致"的断言同样受此约束**（回放留、真机降级为结构断言）。

**B. 被测线正在编辑时取到的红，只能记为待定案，不得作为缺陷指控。**
2026-12-04 实锤：工具线 09:51 编辑 `providers/cloud-provider.mjs`（删掉 `FIXTURE_MODEL_SHA` 的兜底），但 `accept-impl/provider_cloud.mjs` 还在 re-export 这个名字 ⇒ 槽位加载失败，
M0 一次跑出 `config-error=4`（3 条云 case + 1 条 `m0_core --case tools`）+ 同因 `ratelimit fail=4`。
这些红**不是**被测逻辑错，是撞上别人的施工窗口。规矩：
1. 报缺陷前先取证据形态：`ls -l --time-style=+%H:%M <被测文件>`（mtime 是否就在刚刚）＋ 红是否**成批同因**（一条 import 崩掉一串）＋ 分桶是不是 `config-error`／`impl …=ERROR`；
2. 满足上述形态 ⇒ 记为**待定案**，只发"加载失败/同因批红"的事实，**不下缺陷结论**，等对方树稳定后复跑重贴清单；
3. 不在污染窗口里把红写成"你们有 N 个缺陷"，也不许为了让跑器好看把它们标成 `expectRed`（那是把新缺陷伪装成实验设计）。
读者看到红时也该先问一句："**是不是撞上车道了？**"

### 4c-7. `m0_core --case ipc-ledger`（**没接线的路径最需要判据**；2026-12-04 lead 两次改判后的定稿）

lead 裁决 2026-12-04（两版，第二版作废第一版）：**没接线的路径现在就写判据**，等实现齐了再写，这段时间这条性质在记分板上是
"**不存在**"而不是"没做到"。但**判据喂给被测物的东西必须真在生产里存在**，否则"红"是夹具不等价造出来的，不是测出来的。
全仓扫描结果（lead 复核，工具线举证）：`createMediaCore(...)` 与 `createWorkerChannel(...)` **今天没有任何生产文件接在一起**，
调用点只在自检／夹具／替身／验收槽位 ⇒ 所以"宿主装配漏调 wrap"这个归属作废，正确归属是**宿主装配尚未落地**。

**2026-12-04 13:40 后续**：工具线交付宿主装配 `dsh-media-core/src/worker/host.mjs`（`createMediaHost` / `assembleWorkerChannel` / `IPC_WRAP_SOURCE`，并经 `worker/index.mjs` 导出），本 case 第 1 条**已按裁决从 skipped 翻成真断言**（判据不许停在 skipped）。
解析顺序：worker 槽位 → 产品公共面 `src/worker/index.mjs`。`accept-impl/worker.mjs` 目前**还没 re-export 这三件套**，走产品面这件事由 `h.fact('host-api-via', …)` 记在明处（缺口可见才算数，不悄悄兼容）。
取不到装配 API 时才回落 `skipped(deferred:…)`，且 `--strict` 下照旧计红（与 `deps`/`probe` 同一套），不标 `expectRed`、不改 pass。
owner＝**工具线**（lead 已派线：新增宿主装配文件，在那里 `core.wrapWorkerChannel(channel)` 之后再交给 provider）。
**他们落地那天本条必须翻成真断言**，并加判 `chan.__ipcWrapped === true && chan.__ipcWrapSource === 'opts.kernel'`，不许停在 skipped。
`mkWorker()` 默认**不传 kernel**：没有生产等价物可对齐，传了就是把红按下去（判据里另有一条**装配等价形状**用 `mkWorker({ kernel: core })` 单独判，见 #2）。

**性质**：worker 边界上冒出的每一个 `err.code` 都必须在账本里查得到，权威形状（`dsh-media-core/src/core/ipc_failure_map.mjs:recordIpcOccurrence`）是
`media_stats{kind:'egress', rule:'ipc_error', ipcCode, runId, provider, actor:'core', outcome:'failed'}` **加** `run.attempts[].lastError` 含 `IPC <code>`。

**七条判据（正反 pair 成对）**：

| # | 判据 | 现状 | 归属与出路 |
|---|---|---|---|
| 1 | 真 IPC 错经**生产装配路径**（`createMediaHost` → `host.workerChannel()`，判据不手工 wrap、不喂 kernel）⇒ 两处必须都非空，且 `__ipcWrapped===true / __ipcWrapSource==='opts.kernel' / __ipcKernelOrigin==='opts.core'` | 绿（13:40 装配落地后按裁决翻成真断言） | **工具线**（`dsh-media-core/src/worker/host.mjs`）。两个坑钉进判据：`runId` 必须在**调用点**上（只在 `workerChannel()` 给 ⇒ 行里 `runId:null`）；kernel 必须是编排方交来的同一个 core（另起 kernel＝另开一本账，两处落账变自证） |
| 2 | **装配等价形状**：把 kernel 交给 `createWorkerChannel`（工具线承诺"拿到 kernel 就包，拿不到留 `__ipcWrapped:false + __ipcWrapWhy` 让红在明处"）⇒ 真通道上两处必须落账、provider 不许空、来源必须是 `opts.kernel` | 绿 | 工具线（`accept-impl/worker.mjs`）。它证明"包了就好使"，因此 #1 的红只可能来自"没人装配"，不是"装配了也没用" |
| 3 | 同一条错经 `core.wrapWorkerChannel` 包过的通道 ⇒ 两处真落账 + 错误对象原样（`code/transportStage/message` 不动） | 绿 | core 线（原"错误被顶掉"缺陷已修，`h.fact('wrap-error-shape')` 留证） |
| 4 | 表外码不许 fallthrough 成 `UNKNOWN` ⇒ 必须响亮拒绝、且不许写进账本 | 绿 | core 线。曾一度透传（`{"code":"NOT_A_REAL_IPC_CODE"}`），撞上他们 12:10–12:12 的编辑窗口，按 §4c-6-B 记**待定案**未指控；复跑已复绿 |
| 5 | 一次**成功**请求不得留下任何 `ipc_error` 行 | 绿 | #1 的对偶：防"反正每次都写行"把 #1 糊成绿 |
| 6 | 提交前就炸（run 尚未落账）⇒ egress 事件**照落**，attempts 可缺 | 绿 | core 线已修（原来 `updateRun` 抛 `BAD_SPEC` 连坐掉 `appendStat`，且 `catch` 里的 await 顶掉原始错误） |
| 7 | `id` 与 `runId` 不同名时，egress 行必须记 **runId** | 绿 | core 线已修（原来 `ctx = { runId: args[0]?.id ?? null }` 把 request id 当 run id） |

配套纪律：这条 case 走 `--impl core=dsh-media-core/src/accept-impl/core.mjs` **真实现**（替身自己会写账，测不出"装配包没包"），
并登记进 `REAL_COVERAGE`（`m0_core/ipc-ledger/core`）。#1 的 skip 与 #2 的绿必须**同时存在**才算数：只有 #2 绿而 #1 也"绿"＝有人拿夹具糊了装配缺口。

## 4d. M1 验收基座（ComfyUI provider / fleet / 显存准入，2026-12-04 开工）

三个判据脚本 + 三个新槽位。**全部对着 `docs/attest/` 的真机记录做回放**：不打公网、不打真机、不要 GPU；
需要真机在线才能验的一律显式 `skipped(needs-…)`，**绝不拿 fixture 冒充真机通过**。

| 脚本 | 覆盖 | 槽位（`lib/contract.mjs`） | 现在跑的是 |
|---|---|---|---|
| `m1_comfyui.mjs` | M1-01～04 提交/观测/取消/产物/配方漂移 + M1-02 `/ws`+poll 降级 | `provider-comfyui`（成员逐字对齐 `src/providers/comfyui/provider.mjs`：probe/compile/submit/poll/watch/cancel/artifacts/models） | submit/observe/cancel/artifact **替身与真实现各一组条目**（suite 里显式 `--impl` 点名；真实现走 `src/accept-impl/comfyui.mjs` 回放装配），`recipe-drift`/`node-missing`/`models`/`manager-write`/`ws-progress` 跑真 provider |
| `m1_fleet.mjs` | M1-05～07 probe/注册/反作弊/Manager 族协商 + 取证回放诚实性 | `fleet`（probe/register/deregister/status/negotiateManager/logs/start/stop/restart/list） | **真实现**（`dsh-media-core/src/fleet/index.mjs`，2026-12-04/05 core 线落地；fleet selfcheck 36/36 绿）。register case 含 lifecycle 面机检（managed start/stop/restart 转交 supervisor + state 按 op 更新、external 抛 `NO_CONTROLLER`、observationOnly 拒 `EGRESS_DENIED`）+ list 台账全量列举机检（只读不探测、按 name 排序、字段受词表约束） |
| `m1_admission.mjs` | M1-08～09 观测四级链/未知即未知/分母对账/1.2× 挂起三选一 | `admission`（decide/degrade/classifyUnobserved/reconcileDenominator/suspendChoice/acquire/release） | **真实现**（`dsh-media-core/src/accept-impl/admission.mjs`，2026-12-04 core 线落地） |
| `m1_quota_lease.mjs` | M1-09 幂等/幽灵资产（core 账本面）+ M1-10 配额护栏/租约两档 | `core`（QuotaGuard admit/pause/release/projection + core/lease.mjs 选档/领单/续租/回收 + kernel grantLease 接线） | **真实现**（`dsh-media-core/src/accept-impl/core.mjs`）。2026-12-04 首跑实测红 1 条＝真 bug：`quota.mjs` release 未扣键走 noop 时写 `usage.gpuMs=0`（无 source）被账本 `PLACEHOLDER_ZERO` 拒 ⇒ 整条 release 抛 BAD_SPEC；同根因 `chargeQuota(amount:0)` 也炸。回归锁在 `--case quota` 的"没扣过的键归还"条，修好自动翻绿 |

三条硬纪律与它们的证伪：

1. **假产物数为 0**。缓存命中（attest 里 `genuineArtifact:false` / role 含 `EXCLUDED-cache-hit`）不是生成：
   取件必须 `cacheReplay:true` + 空产物，硬造一张 png 就是假产物。
   常驻负控：`m1_comfyui --case artifact --impl provider-comfyui=test-fixtures/fabricating-comfyui/provider.mjs`
   → 实测 `exit=1 verdict=fail`，红的正是"缓存命中必须标 cacheReplay 且给空产物"那条（还绿＝判据空跑）。
   另：`CACHE_REPLAY` 不计一次生成，FPYR 分母由 `m1_admission --case denominator` 对账。
2. **不猜数**。分母缺一侧 ⇒ `unknown` 且不许反推；两侧差 >1% ⇒ `conflict`；GiB 当 MiB 传 ⇒ `unit_error`。
   常驻负控：`m1_admission --case denominator --impl admission=test-fixtures/weak-admission/admission.mjs`
   → 实测 `exit=1 verdict=fail`，三条（conflict / unit_error / 不补数）一起红。
3. **词不许造**。M1 用到的枚举一律经 `lib/vocab.mjs` 的 `V.*` 从唯一词表之家
   （`dsh-media-core/src/ledgers/vocab.mjs`，加上 M1 的 `OBSERVATION_LEVELS`/`ADMISSION_STATES` 从基底 import）取；
   取不到即 `VOCAB_UNKNOWN` 判判据自己红。判死两套口径必须分开：`recovery.workerLostCause ∈ WORKER_LOST_CAUSES`
   （`process_exit` / `heartbeat_stale`），SIGKILL 那条判据要求 `process_exit`，混用即红。

**放行开关：0 个。** M1 新文件里那个"放行"字面量（`allow` + 连字符 + `fake` 拼出来的那个词）出现次数 = 0
（2026-12-04 被自家 `gate:反作弊后门` 抓到过一次，已清；区分"判据侧构造反例"（允许）与"给被测物开后门"（禁止））。

**未判定必须点名。** 真 provider 在没有 ComfyUI 端点时会走 worker 通道 ⇒ `EGRESS_DENIED`：
判据把这类环境缺失转成 `skipped(needs-comfyui-endpoint)`，并在收尾时把**没跑到的那几条逐条**补成显式 skipped
（`h.names()` 比对 `EXPECT[case]` 表）——少跑的判据比红的判据更危险。`--strict` 下这些 skipped 计红。

**待三条线补的口子（判据已就位，落地即自动转判）：**
· impl-tools：真 provider 需要**离线回放入口**（现在 submit/poll/artifacts 必须要 `ctx.http` 且真打端点），
  否则 M1-01～04 只能在替身上判；另需配方位/第二个 `recipeId` 或漂移注入位，`recipe-drift` 的"改配方指纹必须变"目前 `skipped(no-drift-hook)`。
· 账本线：`src/fleet/**` 落地后 `m1_fleet` 四条自动吃真实现（成员名已按 `CONTRACT.fleet` 登记，改名我会红）。

### 4d-2. 取证回放的诚实性（`m1_fleet --case replay-honesty`，lead 裁决 2026-12-04）

回放是 fleet 唯一允许"离线也能答"的口子。它不是布尔开关，但效果可能等价 ⇒ 必须有一类判据专门盯两件事：

1. **拿回放冒充活体 = 红或显式 `skipped(recorded)`**。实现如实标 `live:false` / `source:'attest-replay'` ⇒ 判据转
   `skipped(recorded)`（**不算通过**，可查）；若通道是自报夹具的回放却报 `live:true` ⇒ 直接红。
   回放词与活体词必须是**两个不同的值**，同一个词两用＝统计口径会混（`FPYR` 分母会被污染）。
2. **关掉自动回放后必须响亮拒绝**。判据注入零取证夹具通道（`__source:'fixture(zero-evidence)'`，一调就抛
   `DEPENDENCY_MISSING`）+ `allowRecorded:false` ⇒ 实现必须响亮 `DEPENDENCY_MISSING` / 拒答，
   静默编一个答复就是"回放通道变成第二个后门"。零取证端点的 `register` 同样必须被拒。

**这条 case 不提供任何"关回放"的开关**：关回放靠**注入件**（夹具通道 / `allowRecorded:false` 参数），
不靠被测物里的布尔或环境变量 —— 后者会被 `gate:反作弊后门` 直接判红。

### 4d-3. 队列改动的窄例外必须回查台账（`m1_comfyui --case cancel`）

被测侧口径：撤"自己刚排的那一条"免审批放行，必须同时满足 ① `media_runs` 查得到该 `externalId`
（`ctx.lookupRun`/`getRun` 由 core 注入）② 该行 `service/endpoint` 与目标 origin 一致 ③ 未被取消；任一不满足 ⇒
不发出请求、回落 `'queue-delete'` 审批。**自证不算许可**（`ownQueuedItem:true` 不算）。

判据两向都做（lead 裁决）：

| 断言 | 夹具 | 期望 |
|---|---|---|
| 我方在队项能撤 | 走 core 正常写入口 `core.recordRun`（`bootCore` 组合账本，**不许直接塞对象**）写入 `{runId, owner, sessionId, provider, service, endpoint, idemKey, state, externalId, externalIdKind}` | `applied:true` **且**落 `media_stats{kind:'egress', rule:'queue_delete_self', provider, runId, externalId, queueNumber}` |
| 来路不明的 id 撤不动 | `lookupRun/getRun ⇒ null` + `approvals:[]` + 注入 `approval.request` 捕获 | `applied !== true` + 点名 `queue-delete` 审批 + **通道侧零 `/queue` 写** |
| 统计口可核对 | 同上，捕获 `appendStat` 的行 | 五个字段齐 + `kind==='egress'` + **`runId` 非空**（空 runId 的出口账没法归因） |

取消被出网闸门/审批挡住时，"取消后端出产物"那条转 `skipped(cancel-not-applied)` —— 拿"没取消成功"的现场要求 0 产物是罚错了人；
`skipped(egress-denied-by-judgement-gate)` 同理：**判据自己拦下的出网不算证伪成功**。

### 4d-3b. 补上的三条 M1 判据（lead 解冻批准 2026-12-04：`node-missing` / `models` / `manager-write`）

> **一条判据自身的教训（impl-tools 举证、lead 裁决）**：本 case 里我写过一条死过滤器 ——
> `/manager\/config/i.test(String(d.re.source))`。V8 的 `RegExp.prototype.source` 对**任何** RegExp 都把 `/` 转义成 `\/`，
> 所以"拿 source 文本匹配"对任何实现恒为 0 命中：那条"改 config.ini 必须在永久拒清单里"其实**从来没判过**，
> 只是恰好没红。改法是行为判法（`re.test('/manager/config')`）+ 一条过滤器自检（queue/free 条目不许被算成 config 条目）。
> 教训入纪律：**判据里任何"从 source/文本里找东西"的判法都要先证明它对真实现能命中**，否则就是恒等式判据的又一个变体。

文档里那 12 条"跑不通的命令"lead 已亲手改成不承诺命令；其中属于我的三条按真名补齐（旧名 `compile-drift` 已对齐成 `recipe-drift`）：

```
node tools/accept/m1_comfyui.mjs --case node-missing   --impl provider-comfyui=dsh-media-core/src/accept-impl/comfyui.mjs --no-net
node tools/accept/m1_comfyui.mjs --case models         --impl provider-comfyui=dsh-media-core/src/accept-impl/comfyui.mjs --no-net
node tools/accept/m1_comfyui.mjs --case manager-write  --impl provider-comfyui=dsh-media-core/src/accept-impl/comfyui.mjs --no-net
```

| case | 应有 / 实跑 | 判什么 | 今天抓住了什么 |
|---|---|---|---|
| `node-missing` | 6 / 6（下限 5） | 归因必须**分格**：attest 两条真失败 ⇒ `RECIPE_DRIFT`；节点不存在 ⇒ `NODE_MISSING` 带 `node/nodeType/nextAction`；`CUDA out of memory` ⇒ `OOM`；没有机器可读错误 ⇒ `PEER_FAULT` 且指路 `/history`；四类码必须都在共享词表且互不相同 | 四条归因确实落在四个不同格子（`fact classify-codes`）；此前没有任何判据钉过"不许把维度错当 OOM" |
| `models` | 7 / 7（下限 5） | 只读清单形状（`models[]` 必带 `folder/file/id/source`、`loaded` 不许编 `true`）；`mode=cache` 补位与"显式参数不许被覆盖"成对；Manager 未开启必须 `unverified` 且禁止拿上次探测冒充；回放 calls 全只读、零真机地址；无明文凭证；no-net 必须拒公网（真机 Tailscale 属私网 ⇒ 靠判据侧零拨号） | `fact tailscale-semantics` 把"闸门其实放行 100.64/10"这件事写进证据：不拿闸门当挡箭牌，判据自己保证零拨号 |
| `manager-write` | 8 / 8（下限 5） | Manager 写族必须在插件侧抛 `MANAGER_DENIED` 并给"该跑哪条命令"（不代发）；永久拒带审批照样死；`observationOnly` 只放只读族；只读族必须放行（防"全拒也算过"）；`PERMANENT_DENY` 逐条派生 URL 必须真拦得住 | 今天抓到两条**工具线**红（`why` 缺失、`/interrupt` 清单与闸门不一致），工具线修后转绿 8/0；另抓到我自己一条死过滤器（见上方教训） |

同一批里 M0 侧新加 `node tools/accept/m0_cloud.mjs --case peer-silent --impl worker=dsh-media-core/src/accept-impl/worker.mjs --no-net`
（7 / 7，下限 5）：对端挂着不回包（夹具 `?never=1`）⇒ 必须限时失败（`fact`：10 s 内 `CONNECT_TIMEOUT`，对端留痕 `client_aborted` 证明是我方切的）、
超时后孩子必须被回收（挂起期间采样 pid，`dispose` 后必须判死）、归因不许错位、不许重试成风暴、正常应答必须在同一限时内成功（对偶）、
判活函数必须对"故意不死的孩子"说活着（反证）。**这条是回归锁**：它锚的是今天真实发生过的现场（挂死 60 s 被看门狗打成 137、`残留 ["2846801"]`），
工具线修好后本条转绿——绿不等于没测过，`fact worker-children` 就是"确实在打"的证据。

### 4d-4. 闸门自身可信（`gate:闸门注册表`）

`gate:断言粗筛` 曾**从诞生起就是死的**：对象字面量漏了 `note/},` ⇒ 被下一个 gate 的同名 key 后写赢覆盖，连异常都不产生。
机器化补齐：

- **声明数 == 注册数**：从 `run_all.mjs` 自己的源码里（剥注释后）静态数 `name:'gate:…'`，与运行时注册比对；
- **重名即红**（"后写赢"必须是 hard error，不许静默覆盖）；
- **声明了却没跑 / 跑了却没声明**都算 harness 红（注册表与代码不同源）；
- **0 断言的闸门 = 不存在的闸门**：每条 gate 必须 `gateSee(n)` 申报它扫了多少对象，`[扫了 0 项]` 直接红；
- **闸门内部抛错进 harness 桶**（`errorClass.cls='harness'`，`code='GATE_INTERNAL_ERROR'`）并拦 verdict，不许打印"门禁自身异常"继续跑。

配套：`stripComments()` 必须**引号感知**。天真"看见 `/*` 就剥"会被 `'artifacts/** 与 spikes/**'`、
`'backdoor-probe/*.mjs'` 这类字符串里的 `/*` 带偏，把后面一大段真代码当注释吞掉 ——
同一个函数正被 `gate:反作弊后门` 用来决定"扫什么"，**把代码当注释吞掉＝后门可以藏在含 `/*` 的字符串之后躲过扫描**。
口径：判红扫剥完注释的码，WARN 清单扫**原文**（模板字面量里的后门形状字符串至少会在 WARN 里露头）。

## 4e. 当前记分板上的红（**每条都写"谁能关、怎么关"**）

`--milestone M0` 的 `exit=1` 是**预期状态**，不是待修的跑器故障；消红的手段只有"把缺陷真修掉"，不包括把红降级。

| 红 | 判据位置 | 谁能关 | 怎么关 |
|---|---|---|---|
| ~~`m1_comfyui --case manager-write`（2 条）~~ | ① `/api/queue/...` 缺 `why` ② `/interrupt` 清单说永不发、闸门却放行 | **工具线** | **2026-12-04 已落地转绿（8/0）**：`why` 补全；`/interrupt`、`/cancel_all` 一律拒 + `approval:'interrupt-engine'` 审批例外分支（`approvals` 数组显式点名才放行，`observationOnly` 连审批都不认；参数组合不再改变判定；拒因改报原始路径）。我复跑探针表 7/7 全拒 + 对称放行已验 |
| `m0_core --case deps`（仅 `--strict`） | M0-11 未落地 ⇒ 显式 `skipped` | **lead 派线** | 施工落地即关；判据不许为变绿改成 pass |
| `m0_cloud --case probe`（仅 `--strict`） | 外部 provider 无凭证 ⇒ `skipped(no-key)` | **用户** | 给 key 才关；CI 里永远是 skipped |

`--no-net` 下 M0 现在 **fail=0**：历史三条（`config-missing` / `recipe-lock` / `ipc-ledger`）都已随实现落地转绿。

`--strict` 下多出来的两条（deps / probe）是**环境型 skipped 变红**，lead 已裁：不加新桶、不降级，但每条红的 `note` 必须写清谁能关、怎么关 —— 就是这张表的内容。

## 5. 已知边界（不是 bug，是还没轮到）

- `m0_core --case schemas/egress/prompt-freeze/caps/deps/ui-slots/skill`：被测物未落地 → 显式 `skipped(原因)`，不是 pass。落地即接 `--impl`。
- `m0_cloud --case probe` 的"真打后端"要有 key；CI 里永远是 `skipped(no-key)`。
- `attest.json` 的 `comfy_commit/customNodeVersions` 在没给 `--comfy-root` 时是 `null` +（未验证）；GeekPro 那侧要靠 `docs/attest/` 的 SSH 探测补，**禁拿上次探测缓存冒充**。
- Manager 端点族协商顺序是**真机实测**（2026-12-03，`--enable-manager`）：先 `GET /manager/version`（200，裸文本 `V3.44`）判版本再选族；`/v2/manager/version` 恒 404 —— **把 `/v2` 放前面会把装好的 Manager 误判成"没装"**。`getlist` 必须带 `?mode=cache`（不带 500，Manager 源码 `query["mode"]` 是硬下标）。顺序逻辑抽成 `m0_env_attest.mjs` 的 `managerBranch()`，用四张路由表判过（写反即红）；实况落在 `test-fixtures/fake-comfyui/real.routes.json`（含 `bodies./manager/version`）。
- 本机 NVML 掉线 ⇒ `nvidia_smi_ok=false`：这是本机事实，脚本据此判拒，**不许为了变绿去 mock nvidia-smi**。
- `run_all` 里 `--endpoint <本机 mock>` 那条是 `expectRed`：它红了才对；哪天它绿了，说明 mock 被改好或门禁失效，都是要查的事。
