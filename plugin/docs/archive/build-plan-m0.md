# M0 施工排期 · 按天推进 + 每道门禁可判定

> 📦 **已归档（2026-12-09 体检）**：M0 已完结（run_all fail=0），本文件只读存档。
> 代码注释里的「判据出处：build-plan-m0.md」均指本文件（git 历史可溯）。进度真值见 `../build-tracking-2026-12-07.md`。

> 输入：`design-implementation.md`（§1 模块边界 / §2 接口签名 / §3 任务表与 §3.1-3.3 spike 判据 / §4 验收脚本清单 / §5 阻塞项 / §6+§6.1 裁剪）、`dsh-multimodal-studio-plan.md` §23（已拍板决议与开源定位）、`docs/attest/` 实测证据。
> 性质：**执行计划**，不改设计口径；与设计文档冲突处以设计文档 §23.1-§23.3 为准，本文只排天、只写判据。
> 口径：只有**一个人**干活，故每日最多两个任务，且**副任务一律是主任务的判据脚本或收尾件**，不排两条独立新功能线。凡未实测处标 **（未验证）**。
> 环境实名：本机 `gx10-85f3`（Linux，`:8188` 为 `0.46.0-fake` 假服务，`nvidia-smi` NVML 掉线）；真机 `Liang-GeekPro`（Windows，Tailscale `100.100.140.75:8188` 真 ComfyUI）。M0 全程只对本机开发，对 GeekPro **只做只读探测**，不在它上面跑生成（见 §6）。

## 0. 排期结论

| 项 | 值 |
|---|---|
| 总长 | **27 个工作日**（Day 1–26 排任务，Day 27 只作缓冲与冻结回归，不排新任务）≈ 5.5 周 |
| 任务规模核对 | S×3 ≈ 1.5 人日（M0-10/11/12）+ M×13 ≈ 19 人日 + L×3 ≈ 9 人日（M0-02/08/15）≈ **29.5 人日**，已把"写验收脚本"计入；超出 26 天的部分由 Day 27 缓冲吸收，仍溢出的按 §4 门禁处置排队，不靠加班判绿 |
| 门禁 | **13 道（G0–G12）**，每道都是可执行命令 + exit code，没有"看一眼觉得差不多"的门禁 |
| 判据脚本 | ~~**7 支，全部从零写**（当前 `tools/accept/` 目录不存在，见 §1.1）~~ → **2026-12-03 对账：`tools/accept/` 已存在**，`run_all.mjs` + `m0_env_attest.mjs` + `m0_core.mjs` + `m0_ledgers.mjs` + `m0_cloud.mjs`（5 支入口）+ `lib/` 9 支 + `fakes/` 4 支 + `fixtures/http_fixture_server.mjs`（12 行薄壳 → `test-fixtures/fake-cloud/server.mjs`）＋ `out/` 两份 attest。**仍不存在的两支**＝`m0_spike_jobs.mjs`、`m0_spike_worker.mjs`：Spike A/B 的判据实体已落在 `spikes/m0-01-jobs/`（`npm run verify`，52 断言）与 `spikes/m0-02-egress/selfcheck.mjs`（`verdict: PASS`），本文所有引用已改为实名，见 §1.1/§1.2/§4 |
| 双车道决断点 | **Day 2 24:00**（Spike A 车道决断，见 §3） |
| 最可能滑期 | **Day 16–18（M0-15 云端 provider，L）** 与 **Day 25（M0-19 Client UI 槽位）**，理由见 §4 表末两行 |
| M0 过线定义 | `node tools/accept/run_all.mjs --milestone M0 --no-net` 全绿 **且** 三个 spike 全绿 **且** `m0_env_attest.mjs` 对本机判 `REJECT_FAKE_COMFYUI`、对 GeekPro 判 `ACCEPT_REAL_COMFYUI`；任一不满足 → **不进 M1**（§23.3）。**2026-12-03 实测四条件现状**：spike A `npm run verify` **exit 0**、spike B `node spikes/m0-02-egress/selfcheck.mjs` **exit 0（`verdict: PASS`）**；attest 本机 **exit 1 + `REJECT_FAKE_COMFYUI`**（正例）、GeekPro 的 `tools/accept/out/attest.http_100_100_140_75_8188.json` 已是 **`ACCEPT_REAL_COMFYUI`**；**唯一没满足的是 `run_all` 全绿——实跑 exit 1**（`m0_cloud --case t2i-offline` 与 `--case rehearsal` 各 1 条红：取消后 3 s 内未观测到 `aborted`；另 `m0_core --case deps`、`m0_cloud --case probe` 是显式 `skipped`，`--strict` 下也算红） |

## 1. Gate 0 · 开工前门禁：验收脚本一个都不存在（**本节三条核实已全部过期，2026-12-03 文档↔磁盘对账后按下表改判**）

### 1.1 实时核实（原＝本文撰写时；下表已按 2026-12-03 复核实测改写，原文划除留档）

| 检查 | 命令 | 撰写时的结果 | **2026-12-03 复核（以此为准）** |
|---|---|---|---|
| 验收脚本是否存在 | `find plugin -name "*.mjs" -path "*accept*"` | ~~**零命中**~~ | **21 个命中**：入口 5 支（`run_all`、`m0_env_attest`、`m0_core`、`m0_ledgers`、`m0_cloud`）＋ `lib/` 9 支（`harness/contract/domains/store_fake/seed/case_gc/child_crash/child_worker/util`）＋ `fakes/` 4 支（`core_fake`、`worker_fake`、`provider_cloud_fake`、`manifest_builder`）＋ `fixtures/http_fixture_server.mjs` |
| `tools/accept/` 目录 | `ls plugin/tools/` | ~~**不存在**（只有 `check-phone-html.mjs / md2phone.mjs / pack.mjs / pm-deck-9p.mjs`）~~ | **存在**，与那四支并存；`tools/accept/` 下另有 `out/`（两份 attest 产物）与 `README.md` |
| `docs/attest/` 证据 | `ls docs/attest/` | ~~两份：`geekpro-2026-12-03.json`、`unsloth-geekpro-2026-12-03.json`；`manager-geekpro-*` 与 `unsloth-openapi-*` **尚未落盘**（见 §5.2）~~ | **六份**：`geekpro-2026-12-03.json`、`unsloth-geekpro-2026-12-03.json`、`manager-before.json`、`manager-geekpro-2026-12-03.json`、`unsloth-openapi-2026-12-03.json`、`gen-geekpro-2026-12-03.json`（首张真图取证）。原先"待落盘"的两份**均已落盘**，§5.2 的挂起判定同步改判 |
| 新增：spike 判据件 | `ls spikes/*/` | — | `spikes/m0-01-jobs/`（`package.json` 的 `verify` = link→tsc→tsc-negative→`src/spike.ts`；`evidence/` 五份）与 `spikes/m0-02-egress/`（`selfcheck.mjs` + `lib/` 6 支 + `worker/media-worker.js` + `fixture/` 3 支 + `runlog/` 12 个用例目录）——**两支都实测 exit 0** |

**结论（改写）：判据脚本已经不是"从 0 立"了，Gate 0 的重心从"把跑器立起来"移到"把 `run_all` 的两条红修绿 + 把替身换成真实现"。** 纪律不变：任何任务的"过"都必须由下表某支脚本的 exit code 给出；**没有对应脚本的任务不许标完成**（M1–M5 那五支 `m1_comfyui/m2_music/m3_video/m4_train_device/m5_scenes` 至今未落盘 ⇒ 对应任务一律不得标完成）。

### 1.2 脚本清单（每支都是显式任务）

| 脚本 | 断言什么（一句话） | 被哪些任务当判据 | 落盘日 |
|---|---|---|---|
| `tools/accept/run_all.mjs` | 逐脚本汇总 exit code；`--milestone M0 --no-net` 可断网全跑；**关键前置超时一律判红，不许降级判绿**（§17.1-4） | 全部（M0 总门禁 G12） | **已落盘**（Day 1 判据达成）。实测 `--milestone M0 --no-net` → **exit 1**（`pass=16 expected-red=1 fail=2 skipped=2 total=21`）。**脚本没有 `--endpoint` 选项**：本机 mock 走环境变量 `DSH_ACCEPT_FAKE_ENDPOINT`（默认 `http://127.0.0.1:8188`）；`--milestone` 只认 `M0`（M1–M5 未定义 → exit 2）；另有 `--strict` 把 `skipped` 算红 |
| `tools/accept/fixtures/http_fixture_server.mjs` | 共用 fixture：可注入延迟/断流/401/429+`Retry-After`/multipart 收流 sha256/8 MB 二进制/canary 头 | M0-02、M0-08、M0-15 | **已落盘但是个薄壳**：`tools/accept/fixtures/http_fixture_server.mjs` 只有 12 行，`export * from '../../../test-fixtures/fake-cloud/server.mjs'`，实现本体在 **`test-fixtures/fake-cloud/server.mjs`**（393 行，导出 `startFakeCloud`/`blobBytes`/`blobSha256`/`DEFAULT_CANARY`，8 MiB 二进制 ＝ §3.2 判据 3）。**另有一份不同实现**：`spikes/m0-02-egress/fixture/http_fixture_server.mjs`（259 行，Spike B 自用，观测值写 `runlog/fixture-observations.json`）——两份并存、代码不同，引用时一律写全路径 |
| **`spikes/m0-01-jobs/`**（`npm run verify`；原写 `tools/accept/m0_spike_jobs.mjs` —— **该文件不存在**，`ls tools/accept/` 无 `m0_spike_*`） | §3.1 五判据（attach 前 `start` 被拒 / attach 后放行 / 未知 kind `'media'` 被接受 / `kill` 与 teardown 两条终态 / unowned 可见性留档），逐条打印断言名 | M0-01，间接 M0-04/14/19 | **已落盘并全绿**：`verify` ＝ `scripts/link-dsh.mjs` → `scripts/tsc.mjs` → `scripts/tsc-negative.mjs` → `node src/spike.ts`，实测 **exit 0**，P1 5/5·P2 11/11·P3 14/14·P4 10/10·P5 12/12 ＝ 52 断言，产物 `evidence/{spike.json,spike-run.txt,typecheck.txt,typecheck-negative.txt,verify-full-run.txt}` |
| `tools/accept/m0_env_attest.mjs` | 反作弊门禁：版本不以 `-fake` 结尾、设备名不含 `FAKE`、`nvidia-smi` 结论、`/api/jobs` 或 `/queue`+`/interrupt` 支持位、Manager 分支（`/v2/manager/version` vs `/manager/version`）、`getlist` 可达性、`comfy_commit` + 自定义节点版本集合 → 产出 `attest.json`；**本机 `:8188` 必须 exit≠0 且 `verdict:REJECT_FAKE_COMFYUI`，脚本不提供 `--allow-fake`**（§18、§23.6-四） | M0-03；M1 全部脚本启动前强制先跑它 | **已落盘**：四种实跑形态实测——`--endpoint http://127.0.0.1:8188` → **exit 1 + `verdict:REJECT_FAKE_COMFYUI`**（本机 mock 判拒＝正例）；`--fixture fake --expect reject-fake` → exit 0；`--fixture real` → exit 0 + `ACCEPT_REAL_COMFYUI`；`--case git-boundary` → exit 0（`.git` 穿透自检）。`grep -n -- "--allow-fake"` 实测 **0 命中** ✓。**产物落盘实名不是裸 `attest.json`**：`tools/accept/out/attest.<endpoint 转义>.json`（现存 `attest.http_127_0_0_1_8188.json` 与 `attest.http_100_100_140_75_8188.json`，后者 `verdict:ACCEPT_REAL_COMFYUI`），改名用 `--out` |
| **`spikes/m0-02-egress/selfcheck.mjs`**（原写 `tools/accept/m0_spike_worker.mjs` —— **该文件不存在**） | §3.2 五判据（multipart 对账 / `Authorization`+`X-Trace` 原值到达而日志与 stderr 含 spill **canary 命中 0 次** / 8 MB 下载三项对账 / 取消 3 s 内 aborted / `kill -9` 后 `WORKER_LOST` + 重放 `idemKey` 命中且提交次数不增加）。自检实际有 **case 1–9 + 6 条守卫**（case 6 idle disposer、7 provider 生命周期、8 cancel 硬超时幂等、9 `outputLimitBytes` 自截是 Lane B 补的） | M0-02、M0-08 | **已落盘并全绿**：`node spikes/m0-02-egress/selfcheck.mjs` 实测 **exit 0 + `verdict: PASS`**；`--case=N` 跑单条（**没有 `--case canary` 这种取值**，canary 是末尾的 `canary grep` 段：诊断面 0 命中 + `req` 帧 0 命中 + `runlog/00_control` 正例 hits=2）；`--keep` 保留 `runlog/` |
| `tools/accept/m0_ledgers.mjs` | 五个 case：`runs-recovery`（kill -9 重启后 `externalId/state` 一致、`orphan_suspect` 被 reconcile、`refPaths`+`endpoint` 不丢）／`stats`（seq 单调、字典序＝写入序、只 put、崩溃只留空洞、`Σevents==agg`、events 零 `update/delete/deleteMany`、**15 个 kind 全可写**）／`export`（导出列名词表机检无结算类字段）／`metrics`（§17.2 三口径分母分子与 `cancelledBy`）／`gc`（无审批零 delete、`usedBy>0` 拒删、墓碑命中判 `GHOST_ASSET`、删除四步缺一判红） | M0-04、M0-05、M0-12、M0-13、M0-18 | **已落盘，五个 case 全绿**（`run_all` 实测：runs-recovery 6 / stats 6 / export 6 / metrics 6＋1 skipped / gc 7；`--case gc` 与 `m0_core --case gc` 跑同一份 `lib/case_gc.mjs` 断言） |
| `tools/accept/m0_core.mjs` | 多 case：`schemas`（每 schema 正反用例 + `FailureCode` 19 项齐）／`egress`（`/free`·`/queue{delete}`·`/manager/reboot` 一律 `EGRESS_DENIED` 且写审计，含被拒的）／`prompt-freeze`（连续 10 轮零变化）／`caps`（required/absent/optional 与注册表源码一致）／`deps`（无 `dependencies` 字段、无 `@deepseek-ai/*` import、`files` 白名单）／`tools`（四工具与 Host 方法同构、同方法两调用者逐字段相等、≤2 KB 有界、`read` 只能 `readAt`、未声明 `providerParams` 键 → `BAD_SPEC`、`isConcurrencySafe` 四项显式、四个动作前置审批）／`persist-gate`（缺 R 字段拒落、`0`/`''` 扫描零命中、`modelSha` 不在表 → `MODEL_MISSING`、桩产物带 `evidence` 判红）／`publish-gate`（三缺件各判 `PUBLISH_BLOCKED` 且**工作区零文件**）／`ui-slots`（槽位占用与 Client 半四项零引用）／`skill`／**`vram-attribution`（本文新增，见 §6）** | M0-06、M0-07、M0-10、M0-11、M0-14、M0-16、M0-17、M0-19 | **已落盘**，脚本内 `CASES` ＝ 12 条：已落地并全绿＝`tools`(10) / `persist-gate`(30) / `publish-gate`(8) / `gc`(7) / `vram-attribution`(5)；被测物未落地 → 显式 `skipped(原因)` 而非 pass＝`schemas` / `egress` / `prompt-freeze` / `caps` / `deps` / `ui-slots` / `skill`（＝ M0-06/07/10/11/19 的真实现仍未做）；未知 case → exit 2。**今天的绿由 `tools/accept/fakes/{core,worker,provider_cloud}_fake.mjs` 撑**（宿主 `KvTable` 替身是 `lib/store_fake.mjs`，六域声明在 `lib/domains.mjs`）——**替身撑的绿不算过线**，Lane 落真实现的接管开关是 `--impl core=/abs/path.mjs`（逗号可多个）→ 环境变量 `DSH_ACCEPT_IMPL_CORE`/`DSH_ACCEPT_IMPL_WORKER`/`DSH_ACCEPT_IMPL_PROVIDER_CLOUD` → `DSH_ACCEPT_IMPL_ROOT=<目录>` → 仓库候选 `src/accept/impl/{core,worker,provider-cloud}.mjs`（解析顺序见 `lib/contract.mjs`，输出里的 `impl …=fake/real` 就是判定依据）。**2026-12-03 实测两条坑**：① `--impl` 的值按 **cwd 相对路径**解析，必须给**绝对路径**才认（`--impl core=$PWD/tools/accept/fakes/core_fake.mjs` → `impl core=real <path>`）；② **路径解析不到时脚本静默退回替身、照样 `verdict:pass` + exit 0**（实测 `--impl core=/nope/x.mjs` 仍打 `impl core=fake`）⇒ **拼错路径等于悄悄用替身判绿**，判绿前必须逐行看 `impl …=real <绝对路径>`；建议 Lane A 把它改成"显式指定的路径不存在 → exit 2" |
| `tools/accept/m0_cloud.mjs` | `t2i-offline`（对 fixture 云：直取型无 `externalId` 也能落库出卡／SSE 断流按 `lastEventId` 续传且**不重复扣配额**／缺 `cancel` 者由 core 超时兜底并写 `TIMEOUT`）／`probe`（有 key 才跑，key 开关见本行末）／`rehearsal`（plan §20 L957 的 M1 预演五条逐条断言） | M0-15 | **已落盘但两条红**（2026-12-03 实跑）：`--case t2i-offline` 10 绿 1 红、`--case rehearsal` 5 绿 1 红，红的都是同一条"传输中 cancel → 3 s 内服务端观测到 `aborted`"（worker 没 abort 掉在途下载）；`--case probe` 无 key → **`verdict:skipped(no-key)`、exit 0**。**"有 key 才跑"的开关是 key 本身**：`--api-key …` 或环境变量 `DSH_FIXTURE_CLOUD_KEY` / `OPENAI_API_KEY`；本文别处写的 `--online` **不是该脚本的选项**（实测带 `--online` 照样 `skipped(no-key)`） |
| （随附）fake provider + 最小可播 `mp4/png` fixture | 不依赖任何真引擎与公网，能出一张合法图与一段合法音频 | M0-09，间接所有 case | **半成品**：夹具已在 `test-fixtures/`（`fake-cloud/server.mjs`、`fake-comfyui/` 6 份 real/fake 响应、`comfy-root-sink/` 含 `expectation.json`、`manifests/{base.valid,defects}.json`、`vram/compute_apps.{linux,windows}.json`、`canary/canary.txt`、`README.md`）；fake provider ＝ `tools/accept/fakes/provider_cloud_fake.mjs`；最小图字节 ＝ `lib/seed.mjs` 的 `PNG_B64`（**1×1 PNG**，只有 `uniqBytes` 加尾标）。**"可播最小 `mp4`"至今没有任何生成器**（全目录 grep 无 `ftyp`/mp4 魔数；`fakes/manifest_builder.mjs` 只贴 `mime` 标签、不产字节）⇒ M0-09 不许标完成，先补合法 mp4 |

### 1.3 Gate 0 通过判据（Day 1 收工前）

| 判据 | 命令 | 过 | 不过 |
|---|---|---|---|
| 跑器与 fixture 立起来 | `node tools/accept/run_all.mjs --milestone M0 --no-net` | **2026-12-03 实测：跑器与 fixture 已立起来**（exit 1 来自脚本自身、21 条用例真跑），Spike A 也已**真执行到 `attachController` 并全绿**（`cd spikes/m0-01-jobs && npm run verify` → exit 0，原写 `m0_spike_jobs.mjs` 者按此实名）——所以本判据**已过**，Gate 0 剩下的红是 `m0_cloud` 那两条，不是跑器 | **停等**：Day 2 先补跑器，不启动 Spike A 之外的任何任务（当前不需要） |
| 反作弊门禁不可绕 | `grep -n -- "--allow-fake" tools/accept/m0_env_attest.mjs` | 命中 0 次（**不提供该开关**）——**2026-12-03 实测 0 命中 ✓** | 命中即判 G2 红，脚本重写 |
| 断网可跑 | 同上 `--no-net`（拔网/禁出站） | 全绿——**2026-12-03 实测：`gate:不出公网`、`gate:反作弊后门`、`gate:零运行时依赖` 三条 grep 门禁 PASS**，整体 exit 1 只因为 `m0_cloud` 两条功能断言红 | 有出站依赖 → 该用例改走 fixture，不留"联网才绿"的门禁 |

## 2. 执行顺序与每日交付

依赖链（固定，不得自行调整）：`M0-01` →（并行 `M0-02`、`M0-03`）→ `M0-04/05` → `M0-06` → `M0-14` → `M0-16` → `M0-15` → `M0-17` → `M0-18` → `M0-07..13` → `M0-19`。

**与本文排期的一处显式偏离（先说明再执行）**：`M0-02` 依赖 `M0-08`（worker 骨架），而 `M0-08` 依赖 `M0-06`（seam）。处理：Day 4–5 做的是 **Spike 版 worker**（帧定义内联在 spike 脚本里，只为证伪 §3.2 五判据）；Day 6–7 落 seam 之后，把同一套 worker **固化**为产品件 `M0-08` 并复用 Day 5 的判据脚本复跑。这样既守住"Day 1-2 只赌 Spike A"，又不让 M0-02 空等 seam。

### 段一 · 三个 spike（Day 1–5）

| Day | 任务 | 交付物 | 跑哪条命令 | 什么算过 | 什么算不过 |
|---|---|---|---|---|---|
| 1 | M0-01（主）+ G0-1（副：`run_all.mjs` + `fixtures/http_fixture_server.mjs` 最小版 + 每用例独立 `DSH_HOME`） | 三支脚本落盘；`attachController('media')` 在非 scoped 插件级 context 注册；`start({kind:'media',owner:<显式 sessionId>})` 起一条 ≥5 min fake 长跑 | `cd spikes/m0-01-jobs && npm run verify`（原写 `node tools/accept/m0_spike_jobs.mjs` —— **该文件不存在**；只跑运行时断言用 `npm run spike`） | 断言 1/2 绿（id 形如 `media-<short-uuid>`；`list(owner)` 只见本 owner；不 attach 时 `start` 被拒并打出拒绝形态） | 断言 3（未知 kind）红 → 进 §3.2 改道判定，**不在 Day 1 追加尝试** |
| 2 | M0-01 收尾（主）+ `owner===undefined` 抛错断言与单测（副） | 五判据逐条打印；`NO_CONTROLLER` 归类；unowned 可见性实测结论写进单测常量 | 同上 | **五条全绿** | 任一红 → **Day 2 24:00 触发改道**（§3.2），Day 3 起按车道 2 干 |
| 3 | M0-01 车道留档 + 结论回写（主）+ M0-03 起草（副：只读探测本机与 GeekPro） | 车道结论一节（含 `settled.cause` 实测取值）；`m0_env_attest.mjs` 探测面成型 | `node tools/accept/m0_env_attest.mjs --endpoint http://127.0.0.1:8188` | exit≠0 且 `verdict:REJECT_FAKE_COMFYUI` | exit==0（判假服务为绿）→ **脚本失败**，重写断言，M0-03 不完成 |
| 4 | M0-08 spike 版（主：stdio NDJSON、2 s 心跳、单请求取消、`auth_acquire` 一次性 ticket TTL 60 s、stderr 脱敏串表）+ **`spikes/m0-02-egress/selfcheck.mjs`**（副；原写 `m0_spike_worker.mjs`）+ fixture server 扩全 | 可被 `kill -9` 的 worker + 判据脚本 | `node spikes/m0-02-egress/selfcheck.mjs --case=2`（**脚本没有 `--case canary` 这种取值**，canary 是自检末尾的 `canary grep` 段，随任一 case 一起打） | canary 在 core 日志 + worker stderr + spill 文件 grep **命中 0**（实测：诊断面 5 面全 0、`req` 帧 0、`runlog/00_control` 正例 hits=2） | 命中 ≥1 → G3 红，先修脱敏再谈其它四判据 |
| 5 | M0-02 Spike B 五判据（主）+ `idemKey` 重放对账（副） | 五判据绿；退路决策留档（是否需要"worker 自绑随机端口"） | `node spikes/m0-02-egress/selfcheck.mjs`（原写 `tools/accept/m0_spike_worker.mjs`，该文件不存在） | 五条全绿（含 `kill -9` 后 2 个心跳周期内 `WORKER_LOST` + 提交次数不增加。实测 case 5：SIGKILL → `WORKER_LOST` + **69 ms** 拉起，重放 `count=1 duplicateHits=1` 同 `externalId`；`SIGSTOP` 停滞 3.3 拍） | multipart 或 stdio 背压不过 → 走 §3.2 退路（随机端口 + 一次性 token，并新增"端口被抢/泄漏"检查项）；仍不过 → 云端 provider 延后，M0 只交 fake（Q7） |

### 段二 · 两本账 + seam（Day 6–11）

| Day | 任务 | 交付物 | 跑哪条命令 | 什么算过 | 什么算不过 |
|---|---|---|---|---|---|
| 6 | M0-06（主）+ `m0_core.mjs --case schemas`（副） | `GenerationSpec`/`ProviderCapability`/`SubmitResult`（含 `dispatch:'inline'` 直取型）/`Progress`/`StatEvent.kind` 15 项/`FailureCode` 19 项 | `node tools/accept/m0_core.mjs --case schemas` | 每 schema 有正反用例；19 个 code 齐（`NVML_UNAVAILABLE` 只作观测态，不入 taxonomy） | 缺 code 或缺 kind → 判红；**不许"以后补"** |
| 7 | M0-06 收尾（主：`RunRecord` 全字段含 `refPaths/lease/recovery`、`AssetManifest` 全字段含 `compliance.consent/visibility/ttlMs/purgedAt`）+ M0-11 `deps_guard`（副，S） | seam 单一事实源 + 每 bundle 零依赖机检 | `node tools/accept/m0_core.mjs --case deps` | 无 `dependencies` 字段、零 `@deepseek-ai/*` import、`files` 白名单不含模型/媒体 | 任一命中 → 判红；`publishedAt:0` 一类占位值出现即判红（§3.10） |
| 8 | M0-04（主）+ `m0_ledgers.mjs --case runs-recovery` 起草（副） | `media_runs` 域（`runs`/`archive` + global `{seq,lastReconcileAt}`，`per-record`）+ boot reconcile | `node tools/accept/m0_ledgers.mjs --case runs-recovery` | `kill -9` 重启后 `externalId/state` 与 kill 前一致；`endpoint`、`refPaths` 不丢 | 丢 `externalId` → **不进 M1**（远端孤儿白占 GPU），停等修 |
| 9 | M0-04 收尾（主：未知态→`orphan_suspect` 并在下次 boot 重试远端取消）+ fake provider + 可播 `mp4/png` fixture（副，M0-09 之半） | reconcile 单测 + fake provider | `--case runs-recovery` 复跑 + `run_all.mjs --no-net` | `orphan_suspect` 被 reconcile；取消失败不静默；fake 出的 png/mp4 是**最小合法文件**（无占位） | 桩产物带 `evidence` → 判红（§2.7 取证行） |
| 10 | M0-05（主）+ `--case stats`（副） | `media_stats` append-only：global 计数器**先推进再 put** + 零填充 `e<12>` seq + 只 put 新 key + 单写者队列 | `node tools/accept/m0_ledgers.mjs --case stats` | 并发写 200 条无覆盖；**崩溃注入只留空洞、不留重复** | 出现同 seq 重复 → 判红（空洞可容忍，重复不可） |
| 11 | M0-05 收尾（主）+ M0-12 导出面（副，S） | spy 断言 events 零 `update/delete/deleteMany`；`Σevents==agg`；**15 个 kind 全可写**（含 `card_shown/card_act/acl_denied/consent/publish/purge`）；`--case export` 词表机检 | `--case stats` + `--case export` | 全绿；导出列名全为物理量，**不含任何结算类字段名**；`agg` 重算函数仍被断言（延后≠删除） | 词表命中结算类词 → 判红；缺 kind 不可写 → 判红 |

### 段三 · 工具面与三道闸门（Day 12–20）

| Day | 任务 | 交付物 | 跑哪条命令 | 什么算过 | 什么算不过 |
|---|---|---|---|---|---|
| 12 | M0-14（主）+ `m0_core.mjs --case tools`（副） | `media_generate / media_job / media_asset / media_service` 四工具 + 与 Client 共用的同一批 Host 方法（`user-actions` 范式） | `node tools/accept/m0_core.mjs --case tools` | 四工具与 Host 方法一一对应；**同方法两调用者返回逐字段相等** | 两侧返回有差异 → 判红（面板与工具各说各话是旧仓病根） |
| 13 | M0-14 收尾（主） | 单次返回 ≤2 KB 摘要 + id；`media_job{read}` 只能 `readAt` 续读；未声明 `providerParams` 键 → `BAD_SPEC`；`isConcurrencySafe` 四项显式；花钱/出网/删模型/起服务前置且走 `ctx.approval` | 同上 | 全部断言绿（超限即判红，不"警告后放行"） | 返回超 2 KB 或静默丢弃参数 → 判红 |
| 14 | M0-16（主）+ `--case persist-gate`（副） | core 落库校验闸门：`node:crypto` + 自研/ffprobe 探针**实测** `sha256/bytes/dims/durationMs`，与 provider 自报对账 | `node tools/accept/m0_core.mjs --case persist-gate` | 缺任一 `R` 字段 → **拒绝落库** + `BAD_SPEC`；探针不可用 → `null` + `truth.notes:'NO_FFMPEG'`（不给假数） | 库里出现 `0`/`''` 占位 → 判红；`reported` 与实测不符却不写 `truth.mismatch[]` → 判红 |
| 15 | M0-16 收尾（主） | `modelSha` 与 `media_models` 对账 → `MODEL_MISSING`；`RECIPE_DRIFT` 用 `nextAction` 区分"图漂移/节点版本漂移"（不另立 code） | 同上 | 三条拒落路径各有用例且真拒 | 用占位文件或缓存冒充 → 判红 |
| 16 | M0-15 A（主：OpenAI images 直取型 `compile/submit/artifacts`）+ `m0_cloud.mjs` 落盘（副） | 直取型链路（`dispatch:'inline'`、无 `externalId`、无 `watch`） | `node tools/accept/m0_cloud.mjs --case t2i-offline` | 无 `externalId` 也能落库出卡；出网**只走 core worker**（provider 内零 `fetch`） | provider 里出现 `fetch`/`require('node:http')` → 判红（§1.2 单向依赖） |
| 17 | M0-15 B（主：fal Queue `queue.fal.run` → `status_url` SSE → `cancel_url`） | `watch()` SSE + poll 退化 + `lastEventId` 续传 | 同上 | SSE 断流后按 `lastEventId` 续传且**不重复扣配额**；缺 `cancel` 的后端由 core 超时兜底并写 `TIMEOUT` | 续传导致配额二次扣减 → 判红（§11 夜间档/重跑同源纪律） |
| 18 | M0-15 收尾（主）+ `--case probe`（副，**有 key 才跑**：`--api-key …` 或 `DSH_FIXTURE_CLOUD_KEY`/`OPENAI_API_KEY`；原写 `--online` 不是该脚本的选项）+ `--case rehearsal` | 能力矩阵与实返一致；M1 预演五条断言 | `node tools/accept/m0_cloud.mjs --case probe`（带 key）；`--case rehearsal` | probe 通且能力矩阵与实返一致；预演五条（缩略图+进度→资产卡 sha256/尺寸/provider/model→自评 reroll 一次→"采用"落 `renders/`→关掉 provider 行后能力从提示词与工具面消失且重放不报错）全绿 | 无 key → 该 case 显式 `skipped(no-key)`（**不是 pass**），其余判据不因此降级 |
| 19 | M0-17（主）+ `--case publish-gate`（副） | `publish` fail-closed：`compliance` 任一 `unknown`/`missing` → `PUBLISH_BLOCKED`；`aiLabeled/licenseCleared` 由 core 落库时盖章；卡片发布按钮同校验 | `node tools/accept/m0_core.mjs --case publish-gate` | 三种缺件（无标识/无许可/无 consent）各判 `PUBLISH_BLOCKED` 且**工作区零文件**；agent 侧与卡片按钮同方法同返回；盖章写 `delivery.*` 并追加 `media_stats{kind:'publish'}` | 工作区出现任何文件（哪怕随后报错）→ 判红 |
| 20 | M0-18（主）+ `m0_ledgers.mjs --case gc`（副） | `usedBy` 引用计数（取自血缘）+ 墓碑表 `media_assets.deleted` + 审批 + 7 天回收站（真人素材/`revokedAt` 跳过）+ 删除四步 | `node tools/accept/m0_ledgers.mjs --case gc` | 无审批时 `delete` 调用数 **0**；`usedBy>0` 拒删并列出引用方；删上游后下游 `parentAssets` 留断链标记；幂等缓存命中墓碑 → `GHOST_ASSET` 判红；`purge:true` 四步全中（索引/字节/派生物/`purge` 事件） | 少任一步判红；UI 在四步未完时说"已删除" → 判红（Q5 真删除） |

### 段四 · 护栏、审计与 Client（Day 21–26）

| Day | 任务 | 交付物 | 跑哪条命令 | 什么算过 | 什么算不过 |
|---|---|---|---|---|---|
| 21 | M0-07（主）+ `--case egress`（副） | `lib/egress.js` 唯一出口（HTTP + subprocess 两处都收）+ 规则表：allowlist（`service.endpoint` 逐条登记且 `enabled`）／永久拒（`POST /free`、`/queue{delete}`、`/manager/reboot`、任何 kill 语义信号）／`observationOnly` 上一切破坏性调用 → `EGRESS_DENIED` | `node tools/accept/m0_core.mjs --case egress` | 三类永久拒全拒；**每次出口调用含被拒的都写 `media_stats` 事件（带命中 `rule`）**；未登记 endpoint 拒 | 被拒调用不写审计 → 判红（审计闭环是 Q3 的唯一凭据） |
| 22 | M0-07 收尾（主）：把 Day 4–5 worker 与 Day 16–17 provider 的出网点全部改走 egress（**改代码，不只是加断言**）+ `M0-08` 产品化复跑（副） | 全插件唯一出网点复评；worker 帧表对齐 §2.4（含 `hb`/`cancel_all`/`auth_acquire`） | `run_all.mjs --milestone M0 --no-net` | grep 全仓：provider/client 侧 `fetch`、`node:http`、直连后端 `spawn` 命中 0 | 仍有旁路出口 → 判红并回滚该次改动 |
| 23 | M0-13（主）+ `--case metrics`（副） | `card_shown`/`card_act` 自埋（**Client 只上报，core 经 Host 方法落库**）+ §17.2 三口径 | `node tools/accept/m0_ledgers.mjs --case metrics` | FPYR 分母**排除**提交前被拒的 `QUOTA/BAD_SPEC/CONSENT_MISSING/VRAM_DENIED/EGRESS_DENIED`；`kind:asr\|vision-eval\|dataset` 不进分母；评审耗时 ＝ `card_act.at - card_shown.at`，缺 `card_shown` 计"未曝光"**不记 0**，报 P50+P95；取消率分子只数 `cancelledBy:'user'`，core 侧（配额挂起/租约回收/owner 析构/超时兜底）另列；**样本 < 50 只报数不判达标** | Client 半出现 `storageDomain` 写路径 → 判红；把 core 取消混进分子 → 判红 |
| 24 | M0-10（主，S+S：提示词字节冻结 + 能力清单三态对账）+ M0-09 收尾（副） | `capability_expected.json`（required/absent/optional）+ 提示词连续 10 轮基线 | `node tools/accept/m0_core.mjs --case prompt-freeze`；`--case caps`；`run_all.mjs --milestone M0 --no-net` | 10 轮文本零变化；三态与注册表源码一致；断网全绿 | 文本变化却未更新基线 → 判红（等于每轮灌 system 消息，风险 11）；"本来就没有"与"悄悄掉了"混为一谈 → 判红 |
| 25 | M0-19（主）+ `--case ui-slots`（副） | 工具行内联（图像缩略/音频条/视频首帧 + 进度）与 `media.review` 评审卡渲染（verbs `accept/reroll/variation/publish/retry-with-model`）；只用 `--dsw-alias-*` token | `node tools/accept/m0_core.mjs --case ui-slots` | 占用者出现在 `Slots.listSubTree` 的 `tool.call.toolview` 与评审卡槽位；Client 半 grep **零 `storageDomain`、零 `require('@deepseek-ai/*')`、零 iframe、零 `document.body` 追加**；卸载后槽位无占用 | 槽位实名与当日 `cordis_inspect` 不符 → **停等**（§19-13 要求现取现核，不照抄文档） |
| 26 | 冻结（主）+ 三个 spike 复跑（副） | M0 冻结候选；`attest.json` 双端点产物；本文各表复跑记录 | `run_all.mjs --milestone M0 --no-net`；`m0_env_attest.mjs` 双端点；`grep -R "CANARY-SECRET-" 日志产物` | 全绿 + 双端点判据正确 + canary 零命中 | 任一红 → Day 27 吸收，**不许带红进 M1** |
| 27 | 缓冲（不排新任务） | 滑期吸收；红项归因；给 M1 的"未验清单" | 同上 | — | 缓冲仍不够 → 按 §4 处置顺序裁范围，**不裁判据** |

## 3. Spike A 双车道与改道时刻

### 3.1 车道定义

| 车道 | 做法 | 押注的能力 | 状态 |
|---|---|---|---|
| **车道 1（默认）** | declaration merging 扩 `JobKindMap { media: MediaJobSpec }` + `attachController('media-core')`（插件级**非 scoped** context）+ `ctx.jobs.start({kind:'media', owner:显式 sessionId})` | 宿主接受未知 kind 字面量；`attachController(name:string)` 返回的 disposer 能覆盖全部 owner；`start` 只在无 controller 覆盖 owner 时拒 | **Day 1–2 只赌这条** |
| **车道 2（退路）** | `kind:'bash'` + `label:'media:<provider>:<recipe>@<rev> <kind>'` 命名空间，放弃按 kind 过滤，UI 侧自己筛 | 只押 `bash` 这条已存在的路 | 改道后启用 |

Day 1–2 期间**不做**车道 2 的任何代码，也不许"两条都试试看哪个方便"——那是把 2 天变 4 天的标准姿势。

### 3.2 改道时刻：**Day 2 24:00**

| 条件 | 处置 |
|---|---|
| §3.1 五判据 Day 2 收工时全绿 | 锁车道 1，Day 3 只做留档与回写，**不再动 `ctx.jobs` 用法** |
| 断言 3（未知 kind 被宿主白名单拒）红 | **Day 3 起切车道 2**，Day 2 已写的 attach/start/owner/teardown 断言全部复用（只改 kind 与 label） |
| 断言 1（scope 语义导致跨会话无法 collect）红 | 不是换 kind 能解的：走 §3.4 的 controller 退路 |
| Day 3 之后仍在车道 1 上"再试一次" | **禁止**。改道时刻是硬闸，防沉没成本把 2 天拖成 1 周 |

### 3.3 改道要回改的任务（车道 2 启用时的清单）

| 任务 | 回改内容 | 追加工作量 |
|---|---|---|
| M0-01 | 断言 3 改为"`kind:'bash'` + label 前缀被接受"；新增 label 格式断言 `^media:<provider>:<recipe>@<rev> <kind>$` | 0.2 人日 |
| M0-04 | `RunRecord.jobId` 前缀校验从 `media-` 放宽为 `bash-`；**`label` 成为唯一 kind 载体 → 进幂等/对账字段，格式禁改**（写进 schema 断言） | 0.2 人日 |
| M0-14 | `media_job{action:"list"}` 的过滤从 `kind` 改 label 前缀解析；owner 围栏与 caller 校验**不变**（仍显式传 caller，越权 403 + `acl_denied`） | 0.5 人日 |
| M0-13 | 取消率/teardown 采样从按 kind 过滤改为按 label 前缀过滤 | 0.1 人日 |
| M0-19 | Queue 页签按 label 前缀自筛（§3.1 原就写明"UI 侧自己筛"） | 0.1 人日 |
| M0-09 | fake 长跑作业的 kind/label 抽成**一条常量**（别散落各处），保证改道只动一处 | 0.1 人日 |
| 文档 | 把偏离回写 plan §23.3（设计 §3.1 要求） | 0.1 人日 |
| 合计 | — | **≈ 1.3 人日**，从 Day 27 缓冲扣，不后推 M0-15 |

### 3.4 另两条退路（同属 Spike A，判定时机相同）

| 红项 | 退路 | 回改 |
|---|---|---|
| `attachController` 在非 scoped context 仍不能服务全部 owner（**未验证**，契约文本如此说） | 长跑作业改由 core 自持 `ctx.subprocess` + `media_runs` 状态机驱动；`ctx.jobs` 只承担输出环与 UI 复用 | M0-04 升为状态机主循环；M0-14 的 `media_job{read/wait/kill}` 从"转发 `ctx.jobs`"改"读账本 + 控制自有 subprocess"；**偏离回写 §23.3** |
| 插件自定义 Service `media` 不能被别的 bundle `inject`（**未验证**） | §1.5 退路 ①：core 在 `cordis.patch.yml` 的 `config.providers: []` 白名单里主动 `import()` 并注册（core 持加载权） | M0-06 加 `providers` 白名单 schema；M0-15 的注册入口从"provider 自注册"改"core 装配"；新增一条 `--case caps` 断言"白名单外的 provider 不得出现在注册表" |

## 4. 门禁表

| Day | 门禁 | 判定命令 | 不通过时怎么办 |
|---|---|---|---|
| 1 | **G0 验收基座** | `node tools/accept/run_all.mjs --milestone M0 --no-net` | **停等**：Day 2 先补跑器；无脚本 = 任务不得标完成 |
| 2 | **G1 Spike A 车道决断** | `cd spikes/m0-01-jobs && npm run verify`（原写 `node tools/accept/m0_spike_jobs.mjs`，**该文件不存在**）→ 末行 `车道 1 … 成立` ＋ `evidence/spike.json` | **改道**（§3.2）：断言 3 红 → 车道 2；断言 1 红 → 退路（§3.4）。**2026-12-03 实测已决断＝车道 1**（P1–P5 52 断言全绿、exit 0；宿主不按 kind 白名单拦），§3.3 的 1.3 人日回改**不必发生** |
| 3 | **G2 反作弊门禁** | `node tools/accept/m0_env_attest.mjs --endpoint http://127.0.0.1:8188`（须 exit≠0 + `REJECT_FAKE_COMFYUI`） | **停等**：脚本判不出假服务 = 脚本失效；grep 到 `--allow-fake` 即重写。此门禁不绿，M1 全部脚本视为无效 |
| 4 | **G3 脱敏** | `node spikes/m0-02-egress/selfcheck.mjs --case=2` 后看自检末尾的 `canary grep` 段（原写 `m0_spike_worker.mjs --case canary` —— 脚本名与 `--case canary` 取值都不存在）；canary 命中必须 0 | **回滚 + 停等**：明文泄漏是安全缺陷，先修再推进；修完 5 判据全跑。**2026-12-03 实测：core.log / worker-spill / ipc-journal / egress-audit / ledger 全 0，`req` 帧 0，正例对照 hits=2 ✓** |
| 5 | **G4 Spike B（出网面）** | `node spikes/m0-02-egress/selfcheck.mjs` 五判据（原写 `tools/accept/m0_spike_worker.mjs`，该文件不存在；自检实为 case 1–9 ＋ 6 守卫） | **降级**：multipart 不行 → 该后端按 Q8 划出 v1；stdio 背压不行 → worker 自绑 `127.0.0.1` 随机端口 + 一次性 token（新增端口检查项）；仍不行 → **云端 provider 延后，M0 只交 fake**（Q7）。**2026-12-03 实测 exit 0 + `verdict: PASS`，未触发任何降级** |
| 6–7 | **G5 seam 完备 + 零依赖** | `m0_core.mjs --case schemas` / `--case deps` | **停等**：枚举缺项一律补齐，不许"以后补"；`dependencies` 出现即删依赖 |
| 9 | **G6 记录一（`media_runs`）** | `m0_ledgers.mjs --case runs-recovery` | **停等，不进 M1**：丢 `externalId` ＝ 远端孤儿任务白占 GPU，这是正确性前提不是特性 |
| 11 | **G7 记录二（`media_stats`）** | `m0_ledgers.mjs --case stats` + `--case export` | **停等**：出现同 seq 重复即判红（空洞可容忍）；词表命中结算类词 → 改名后复跑 |
| 13 | **G8 工具面同构** | `m0_core.mjs --case tools` | **回滚**到"单一 Host 方法源"的写法；两侧各说各话一律打回（§1.2 单向依赖） |
| 15 | **G9 落库闸门** | `m0_core.mjs --case persist-gate` | **停等**：出现占位值或桩产物带 `evidence` → 判红，诚实纪律（§3.10）不让步 |
| 18 | **G10 云端链路 + M1 预演** | `m0_cloud.mjs --case t2i-offline` / `--case rehearsal` | **降级**：无 key 的 probe 显式 `skipped(no-key)`（不算 pass 也不算红）；预演不过 → M0-15 不判完成，Day 27 吸收 |
| 19–20 | **G11 发布与删除闸门** | `m0_core.mjs --case publish-gate` + `m0_ledgers.mjs --case gc` | **停等**：`PUBLISH_BLOCKED` 时工作区必须零文件；删除四步缺一即红（Q5/Q10/Q11 三条 fail-closed 全在这一门禁上） |
| 22–25 | **G12′ 护栏与边界** | `--case egress` / `--case metrics` / `--case prompt-freeze` / `--case caps` / `--case ui-slots` | **降级 or 停等**：Client 半越界（写 `storageDomain`/iframe/require 宿主包）、槽位实名不符 → 停等；提示词每轮变化 → 停等；指标口径分母错 → 停等 |
| 26 | **G12 M0→M1 放行** | `node tools/accept/run_all.mjs --milestone M0 --no-net` + `m0_env_attest.mjs` 双端点 | **不进 M1**（§23.3：任一 spike 不过即不进 M1；带红进 M1 的后续判绿全部视为无效） |

**滑期预期（自报，写在开工前而不是事后解释）**

| 天 | 为什么最容易滑 | 预置动作 |
|---|---|---|
| **Day 16–18（M0-15）** | L 规模，且是**唯一依赖外部条件（云 API key 与真实返回形态）**的任务；SSE 续传 + 配额不重复扣的时序最容易在 fixture 与真实形态之间反复；`--online` 那条还可能因无 key 当场空转 | 先离线对 fixture 打满（Day 16–17 不联网），key 未到位就按 `skipped(no-key)` 记录、**不把 `--online` 当过线条件**；Day 18 预演失败只回滚 provider，不动 M0-14/16 |
| **Day 25（M0-19）** | 槽位实名是**当日现取**项（§19-13），文档里的 `tool.call.toolview` 与评审卡槽位若与实时 `Slots.listSubTree` 不符就要改挂载点；Client 半四项 grep + 卸载无残留是复合判据 | Day 24 收工前先跑一次 `Slots.listSubTree` 预探测并记录；实名不符立即**停等**回报（不猜槽位名），把这 0.5 天从 Day 27 缓冲扣 |

## 5. 外部依赖挂起区

### 5.1 已解除

| 项 | 状态 | 证据 |
|---|---|---|
| **B1（M1 验收机）** | **已解除**：`Liang-GeekPro` `:8188` 为真 ComfyUI（`comfyui_version 0.46.0`、`os win32`、设备 `NVIDIA GeForce RTX 5060 Ti : cudaMallocAsync`、`/api/jobs` 返回真实 job 列表且 `job_id==prompt_id`），且 `nvidia-smi` 可用（`total 16311 / used 13738 / free 2313 MiB`，驱动 610.60） | `docs/attest/geekpro-2026-12-03.json`（`verdict:ACCEPT_REAL_COMFYUI`，`comfy_commit a20552b5…`，`custom_nodes {ComfyUI-GGUF: 9ecc3c4}`，`manager_installed false`） |
| 由此带来的两处判据分工 | M0-03 的正确判据**分两头**：本机 `:8188` → `REJECT_FAKE_COMFYUI` + exit≠0；GeekPro → `ACCEPT_REAL_COMFYUI`。M1 验收目标改为 `http://100.100.140.75:8188` | 同上 + plan §23.7 |

### 5.2 ~~挂起中（另一路作业正在解除，落盘后回填本节）~~ **→ 已落盘：2026-12-03 对账，两项证据都已在 `docs/attest/`，B2/B3 已解除（判定全文见主方案 §23.9、设计文档 §0/§5/§8）**

| 项 | 现状 | 解除动作（已执行完） | 落盘位置（**已存在，含 sha256 前 8 位**） |
|---|---|---|---|
| **B2**（ComfyUI-Manager） | GeekPro `custom_nodes` 仅 `ComfyUI-GGUF@9ecc3c4`、`pip` 无 `comfyui-manager`、Manager 四条路由全 404 → **404 的真因是"没装"而非"没开 flag"**；`Security-Level` 头服务端语义仍无源码可证 | clone Manager → 带 `--enable-manager` 重启 → 验 `/v2/manager/version` 与 `Security-Level` 头实际语义（该动作会改动用户正在使用的机器并重启服务，需另排窗口） | **已落盘** `docs/attest/manager-geekpro-2026-12-03.json`（sha256 `979ea397…`）＋ 前置快照 `docs/attest/manager-before.json`（`08de6d08…`）：Manager 已 `git clone`@`967de883` 进 `custom_nodes` 并带 `--enable-manager` 重启，`GET /manager/version`→`V3.44`、`/v2/*` 恒 404、`getlist` 不带 `mode` **500**、`?mode=cache` 200，`manager_config.ini` 十档字段全抄进 attest。原计划的两个验法本身写错了（`/v2` 永远 404；`Security-Level` 头服务端不读）——结论见主方案 §23.9-一4。**M0-07 的 Manager 规则行已按此更新**（egress 仍硬拒全部 `/manager/queue/*`、`/customnode/install/*`） |
| **B3**（Studio `/api/train/start` 请求体与导出 REST） | `E:\Unsloth` 已就位但 Studio **当前未运行**；源码非明文（`app/` 只有打包 `unsloth-studio.exe`），`start` 请求体与 `stop` 的 save/cancel 参数仍未取得 | 启动 `E:\Unsloth\app\unsloth-studio.exe` 后 `GET /openapi.json`（单个动作大概率直接关闭 B3）；退路是定位含 `include_router(training_router)` 的 `main.py` 读其 Pydantic 模型 | **已落盘** `docs/attest/unsloth-openapi-2026-12-03.json`（sha256 `f1d1d5ba…`）：Studio 已在 GeekPro `127.0.0.1:8889` 起来并抓到 `GET /openapi.json`（1,213,872 B / OpenAPI 3.1.0 / **605 paths** / v2026.11.4），`TrainingStartRequest` 82 字段、`stop{expected_job_id, save=true}`、导出 REST 齐备；`key_paths`（66 条）里**确实没有 `/api/train/stream`**（只有 `/api/export/logs/stream`）⇒ 那条仍标（未验证）。原"退路是定位含 `include_router(training_router)` 的 `main.py`"已不需要。**B3 剩余项只剩 M4-00 的"真跑一次小训练"**，产出 `docs/notes/unsloth-train-body.md`（**该文件至今不存在**，属未来交付物） |

### 5.3 M0 与 B2/B3 的实际接触面（结论：**M0 不被它们卡住**；下表是逐条核对，不是口号）

| M0 任务 | 表面像依赖 | 实际是否卡 | 绕过方式（已写进判据） |
|---|---|---|---|
| M0-07 egress | 规则表要覆盖 `/manager/*` | **不卡**。规则只建立在**插件侧本地白名单 + 格式校验 + 未发出即拒**，不依赖服务端会不会拦 | fixture 计数断言"任何 `/manager/queue/*`、`/customnode/install/*` 请求**未发出**（计数 0）"；只读 `getlist`/`installed` 归 M1-06，M0 不测 |
| M0-03 attest | Manager 分支探测 | **不卡**。脚本只**记录**分支与可达性（`/v2/manager/version` vs `/manager/version` → 404 照实写），不断言 Manager 行为 | `manager_installed:false` + 404 记进 `attest.json`，**不进反作弊断言**（反作弊只断 `-fake`/`FAKE`/`nvidia_smi_ok`/取消通路） |
| M0-06 seam | 含 `train` kind、`lease.tier:'train'`、`FailureCode.MANAGER_DENIED/DISABLED` | **不卡**。枚举与字段按 §6.1 保留，不写任何 Studio REST 客户端 | 用 **fake provider 声明 `train`** 来验证枚举可写；`lease.tier` 只实现 `short/long`，`train` 保留不实现 |
| M0-14 四工具 | `media_service` 要能列模型 | **不卡**。M0 只注册工具面与 Host 方法，模型清单走 fake | 真 Manager/模型表属 M1-06，M0 判据里不出现 |
| M0-13 指标 | `train` 类样本 | **不卡**。`kind:'asr\|vision-eval\|dataset'` 不进分母（已写死），`train` 无样本 | 样本 < 50 只报数不判达标 |
| **另需人准备** | M0-15 的 `--online` 需要云 API key（OpenAI/fal） | **不卡 G10** | 缺 key → `skipped(no-key)`，禁止"因为没 key 就整个 case 标 pass" |
| **另需人准备** | GeekPro 上做 M1 前置探测的窗口 | **不卡 M0**（M0 只读探测，且 `used 13738/16311` 时不适合做任何生成基线） | M0 期间对 GeekPro **只读**；任何写/重启/装包动作一律等 §5.2 的另排窗口 |

## 6. 共享机现实约束 → 具体任务判据（不做成判据的等于没写）

| 实测事实（`docs/attest/geekpro-2026-12-03.json`、plan §23.8） | 落到哪条任务的哪条断言 | 判定方式 |
|---|---|---|
| `nvidia-smi`：`used 13738 / total 16311 MiB`、`free 2313`，`vram_total=15.93 GiB` 才是分母 | M0-06 seam：`vramProfile.peakMiB` 单位 MiB 且与 `snapshot().vramTotalMiB` 同分母；M0-03 attest 必须写 `total/used/free` 三值，**禁止用十进制 GB 当分母** | `m0_env_attest.mjs` 断言 `abs(nvidia_smi.total_MiB*1048576 - system_stats.vram_total) < 1%`，不一致 → 记 `truth.notes[]` 并拒绝取任一为准（**不猜数**） |
| 卡上有外来图形进程 `SodaMusic.exe`、`dwm.exe`（另有 ComfyUI、ACE-Step 两个 python） | M0-06 seam 的 `holders[]` 类型 + 新增 `m0_core.mjs --case vram-attribution`：给固定 fixture 输入 → `holder:'foreign'`、`attribution:'unknown'` 正确落位 | 断言"未归因的显存量**不折算成我方占用**"，即 `Σ(自家 holder.miB) ≤ observed_used - 已知 foreign`；违反 → 判红 |
| Windows 上 `--query-compute-apps` 的 `used_memory` 返回 `[N/A]` | 同 `--case vram-attribution`：逐进程显存在 Windows **不可得**，归因只能 `PID → 进程名 + 总量差值`；未知部分必须记 `admission:'unobserved'` | 输入含 `[N/A]` 的 fixture → 断言输出 `miB:null` 且 `attribution:'unknown'`；出现任何"按均分/按进程数估算"的数 → 判红 |
| 本机 `gx10-85f3` NVML 掉线（`Failed to initialize NVML: Unknown Error`） | M0-03 attest 在本机必须 `nvidia_smi_ok:false` 并写观测态 `NVML_UNAVAILABLE`；**不重试成风暴**（重试上限 1 次，进断言计数） | `m0_env_attest.mjs --endpoint http://127.0.0.1:8188` 输出含 `NVML_UNAVAILABLE` 且 `nvmlAttempts<=1`；`NVML_UNAVAILABLE` 出现在 `FailureCode` 枚举 → schemas 判红（它是观测态，不入 taxonomy） |
| 本机 `:8188` 是 `0.46.0-fake`（还报 `os=Windows`、设备名 `(FAKE)`），它报的任何显存数不可信 | M0-03：假环境的 `vram_*` 一律标 `usableForAdmission:false`；M0-06 的准入纯函数在 `admission:'unobserved'` 下退化为"互斥组 + `maxConcurrent=1` 串行" | `--case vram-attribution` 断言：喂假服务的 `/system_stats` 数 → 准入结论仍为 `unobserved` 串行，**不得**产出 `reserved` grant |
| `git -C <节点目录> rev-parse` 会**向上穿透父仓库**（`custom_nodes\__pycache__` 曾返回 ComfyUI 自己的 commit） | M0-03 attest 的"自定义节点版本集合"取数：必须先判该目录自身是否存在 `.git`，否则 `customNodeVersions` 记 `null` + **（未验证）** | fixture 里放一个**无自身 `.git`** 的目录 → 断言返回 `null` 而**不是**父仓库 commit；返回了 `a20552b5…` → 判红。禁拿上次探测缓存冒充（§3.9 纪律 4） |
| 该实例零鉴权且 Tailscale 网内跨机可达（`--listen 0.0.0.0`） | M0-07 egress：`observationOnly` 服务上只允许 GET 白名单；M0 **不启动任何 fleet 动作**（起停属 M1-05） | attest 记录 `launch_args` 含 `--listen 0.0.0.0` 并标记"触发 §12.1 fleet 拒绝条件"；`--case egress` 断言对该 endpoint 的任何破坏性调用 `EGRESS_DENIED` 且写审计 |
| `8090/8191/8390/8391/8395/9880` 均未监听（"8 个引擎端口"是清单不是实况） | M0 不测 fleet；若 M0-09 的 fake provider 声明多端口，须容忍"配置存在但未监听" | 未监听端口不得把面板刷红；断言 `probe()` 对未监听端口返回 `{ok:false,reason:'not_listening'}` 而非抛错 |
| `:8190` 真 ACE-Step 绑 `--host 100.100.140.75`（比 ComfyUI 收敛） | M0 不碰音乐（M2）；仅在 `media_services` schema 里允许 `bind` 字段 | schema 断言 `bind` 必填且 `0.0.0.0` 时面板加醒目标注（M1-05 落地，M0 只留字段与（未验证）标注） |

## 7. 不做清单（M0 里不许偷偷复活；依据 plan §18.1 / 设计 §6 与 §6.1）

| M0 里不许出现的东西 | 依据 | 若有人（含 agent）提议顺手做 |
|---|---|---|
| 夜间档调度、`agg` 的 CSV/JSON 社区导出 | C2 延后 | `agg{derived:true}` 表与重算函数留在 seam，M0-12 只验 `events` 导出；**只留字段与纪律，不实现窗口调度** |
| 租约第三档 `train` | C2（收两档） | `lease.tier` 枚举保留 `train` 值不实现，训练在 M4 且受 B3 阻塞 |
| Manager 写操作（装节点/装模型/快照/reboot） | C3；B2 未解 | egress 对全部 `/manager/queue/*`、`/customnode/install/*` 硬拒，写路径不实现；"缺什么、该跑哪条命令"是 M1-07 的手工命令面 |
| `ctx.workflowEngine` 脚本编排、webhook 回调接入 | C1 | `chainRoot/parentRunId`、`recovery.pollCursor/wsCursor` 字段保留；`watch()` 只实现 poll/WS 两条 |
| `dataset` kind、端侧 `vision-eval` | C4 | `MediaKind` 枚举与注释保留；M0 只注册前五种；相关用例显式 `skipped(deferred)` 而非 pass |
| 主动 `POST /free`、`/interrupt` 之外的 kill、`/manager/reboot`；静默抢占显存 | Q3；§1.3 | `idleTimeoutMs` 只回收自有常驻进程；抢占显存走 `ctx.approval` |
| 任何结算语义字段（账单/扣费/回退/金额型预算/`costHint`/`spendUsdCent`） | §23.2、§23.5 | 账本只有 `gpuMs/vramMs/vramPeakMiB/wallMs/queueWaitMs`；`--case export` 词表机检 |
| 假删除、无 consent/visibility/TTL 的真人素材入库、`/ref` 不登记 | Q5、Q10；§2.6a | 删除四步缺一判红；缺字段＝未授权 → `CONSENT_MISSING`（`/ref` 声纹本体是 M2-02，但字段与 fail-closed 在 M0-16/17/18 就位） |
| 静默降级、静默换后端、静默丢参数 | Q9 | 未声明 `providerParams` 键 → `BAD_SPEC`；换后端＝换模型＝换交付风格，M0 不提供自动换后端 |
| 场景包内注册工具/路由/生成代码 | Q4 | 场景包属 M5，M0 不建 `dsh-scene-*` 目录 |
| 自建推理服务、把引擎嵌进插件、模型/媒体进 bundle、向宿主索要新 HTTP surface、第二个聊天入口、时间轴剪辑器 | §1、Q7 | `--case deps` 的 `files` 白名单机检 + worker 不监听端口（§2.4） |
| `--allow-fake` 式后门、拿假环境补绿、把 `skipped` 写成 `pass` | Q2；§18；§23.6-四 | grep 断言 + `run_all` 区分 `pass / fail / skipped(reason)` 三态 |
| 搬 X-Theater 代码或 evidence 媒体（无 LICENSE）、TongYi-Lite 大二进制进 git | 风险 16 | M0 不引入任何外部仓媒体；模型与权重不进包 |
| 端侧 adb / K40（`8b1e8747`）相关验证 | M4-04 | M0 全程不碰 adb，避免"顺手验手机"挤掉判据脚本 |

## 8. 每日例行（防"一条用例红了 11 天没人管"）

| 时间 | 动作 | 命令 / 产物 |
|---|---|---|
| 开工 | 跑当日主任务的判据脚本，记录 exit code 到当日表（红了就写在 Day 行，不写在脑子里） | `node tools/accept/run_all.mjs --milestone M0 --no-net`。**2026-12-03 基线：exit 1**（`m0_cloud --case t2i-offline` 与 `--case rehearsal` 各 1 条红：取消后 3 s 内未观测到 `aborted`；`m0_core --case deps` 与 `m0_cloud --case probe` 显式 skipped；三条 grep 门禁全 PASS） |
| 收工 | 当日门禁复跑 + 一句"明日首件事" | `attest.json` 仅在 M0-03 与 Day 26 重新生成，其余日不覆盖 |
| 任意时刻 | 想加"以后会用"的东西 → 先写进 §7，不写代码 | 每日新增文件不得出现在 `tools/accept/fixtures/` 之外（模型、媒体、二进制一律不进） |
