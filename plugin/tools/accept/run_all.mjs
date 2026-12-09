#!/usr/bin/env node
// run_all.mjs · M0 总门禁（G12）：逐脚本汇总 exit code，判据必须是机器可读的
// ────────────────────────────────────────────────────────────────────────────
// 规矩（build-plan-m0.md §1.2 / §7）：
//   · **只有这里给出的 exit code 算"过"**，没有对应脚本的任务不许标完成。
//   · 三态分明：pass / fail / skipped(reason)。`skipped` 不算 pass；`--strict` 下算红。
//   · 超时一律判红，不降级（关键前置超时不许当绿）。
//   · **期望红的条目**（如本机 :8188 必须被反作弊门禁拒掉）用 `expectRed` 声明：
//     它红了才是对，绿了反而判红 —— 这条不许被"顺手加个放行开关"抹平。
//   · `--no-net`：子进程全程带 DSH_ACCEPT_NO_NET=1，任何非回环/非私网出站 → EGRESS_DENIED。
//
// 用法
//   node tools/accept/run_all.mjs --milestone M0 --no-net
//   node tools/accept/run_all.mjs --milestone M0 --no-net --strict
//   node tools/accept/run_all.mjs --only m0_core --grep vram
'use strict';
import { spawn } from 'node:child_process';
import { fingerprintOf, fingerprintLine } from './lib/harness.mjs';
import { readLock, lockLine } from './lib/harness_lock.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// 元审计器由 core 线落地并 export（只 import，不改它的文件）：三条粗筛正好对上我们踩过的坑
//   M1 同步 throws() 验 async 回调（永真断言）· M2 ok('…', true/!!x) 字面量真值 · M3 assert* 只测正例
// 注意：**不在模块顶层静态 import** 被测侧 selfcheck —— 那个文件在 import 期就会把整套自检（A/B/E/F/J 组，
// 95 条）跑完并往 stdout 打印，却没人计数：它红了 我的记分板照样 pass=… fail=0，是"看不见的红"。
// 现在改成闸门里动态 import + 捕获它的 summary 行，把它的红记进我的账（归属写清是 core 线的自检）。
let SELF_MOD = null, SELF_RUN = null;
async function loadSelf() {
  if (SELF_MOD) return { mod: SELF_MOD, run: SELF_RUN };
  const lines = [];
  const real = process.stdout.write.bind(process.stdout);
  process.stdout.write = (chunk, ...rest) => { lines.push(String(chunk)); return real(chunk, ...rest); };
  try {
    SELF_MOD = await import('../../dsh-media-core/src/admission/selfcheck.mjs');
  } finally {
    process.stdout.write = real;
  }
  const blob = lines.join('');
  const m = /summary: pass=(\d+) fail=(\d+)/.exec(blob);
  SELF_RUN = {
    printedFailLines: lines.filter((l) => /^FAIL /.test(l)).map((l) => l.trim().slice(0, 160)),
    fail: m ? +m[2] : (lines.some((l) => /^FAIL /.test(l)) ? lines.filter((l) => /^FAIL /.test(l)).length : 0),
    pass: m ? +m[1] : 0,
    verdict: (/verdict:(\w+)/.exec(blob) || [])[1] || 'unknown',
  };
  return { mod: SELF_MOD, run: SELF_RUN };
}
import { CANDIDATES } from './lib/contract.mjs';   // 真实现覆盖规则要知道 CANDIDATES 里有没有真实现

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const TIMEOUT_MS = Number(process.env.DSH_ACCEPT_TIMEOUT || 150_000);

/** 期望红的反例条目：它判拒才是正确结果。 */
const localMock = process.env.DSH_ACCEPT_FAKE_ENDPOINT || 'http://127.0.0.1:8188';

const SUITES = {
  M0: [
    { script: 'm0_env_attest.mjs', args: ['--fixture', 'fake', '--expect', 'reject-fake'], note: '反例夹具必须判 REJECT（门禁在真机上也得判拒）' },
    { script: 'm0_env_attest.mjs', args: ['--fixture', 'real'], expectVerdict: 'ACCEPT_REAL_COMFYUI', note: '正例夹具判 ACCEPT' },
    { script: 'm0_env_attest.mjs', args: ['--case', 'git-boundary'], note: '.git 向上穿透陷阱自检' },
    // 【退役 2026-12-05】原 `--endpoint localMock`（:8188）期望 REJECT_FAKE_COMFYUI 的条目已移除：
    // 那是 fake 时代的反作弊假设（"本机 :8188 必须是 mock，判拒才对"）。现 :8188 跑的是**真 ComfyUI**
    // （PID 827074，v0.45.0，GB10 统一内存 130593890304 B），attest 会 ACCEPT_REAL_COMFYUI——期望反了，必红。
    // fake 反作弊覆盖没丢：上面 `--fixture fake --expect reject-fake` 那条仍在（假夹具必须判拒）。
    // 真机 ACCEPT 的正向覆盖由 `--fixture real` 那条 + 落盘的 out/attest.http_127_0_0_1_8188.json 承担。
    // localMock 常量保留：env DSH_ACCEPT_FAKE_ENDPOINT 仍可指向别的 mock 端点做反作弊验证。
    { script: 'm0_core.mjs', args: ['--case', 'tools'], note: 'M0-14 四工具与 Host 方法同构' },
    { script: 'm0_core.mjs', args: ['--case', 'persist-gate'], note: 'M0-16 缺 R 字段拒落 + 占位值零命中' },
    { script: 'm0_core.mjs', args: ['--case', 'ipc-ledger', '--impl', 'core=dsh-media-core/src/accept-impl/core.mjs'], note: 'deferred 位（lead 改判 2026-12-04）：本条测「宿主装配必须包通道」——全仓今天没有任何生产文件把 createMediaCore 与 createWorkerChannel 接在一起 ⇒ 无生产装配点可测，显式 skipped(deferred)，--strict 下计红；owner＝工具线（新增宿主装配里必须 core.wrapWorkerChannel(channel)），落地当天必须翻成真断言（含 __ipcWrapped===true && __ipcWrapSource 必须等于 opts.kernel）' },
    { script: 'm0_cloud.mjs', args: ['--case', 'fixture-discipline', '--impl', 'provider-cloud=dsh-media-core/src/accept-impl/provider_cloud.mjs'], note: '夹具纪律实弹版：夹具端缺鉴权/一次性凭证/注入故障三条对端纪律，判据侧必须有断言对着（gate:夹具纪律 的可执行部分）' },
    { script: 'm0_cloud.mjs', args: ['--case', 'peer-silent', '--impl', 'worker=dsh-media-core/src/accept-impl/worker.mjs'], note: '对端不回包（夹具 ?never=1）⇒ 必须限时失败 + 通道必须 dispose 不留孩子；归因不许错位；不许重试成风暴（真缺陷的回归锁：今天现场是挂死 60 s 被打成 137）' },
    { script: 'm0_core.mjs', args: ['--case', 'publish-gate'], note: 'M0-17 三种缺件 PUBLISH_BLOCKED + 零文件' },
    { script: 'm0_core.mjs', args: ['--case', 'gc'], note: 'M0-18 usedBy 拒删 / 四步 / 墓碑 GHOST_ASSET' },
    { script: 'm0_core.mjs', args: ['--case', 'vram-attribution'], note: 'plan §6 Windows [N/A] → unobserved' },
    { script: 'm0_core.mjs', args: ['--case', 'impl'], note: '实现解析三态自检 real/fake/ERROR（拼错路径不得判绿）' },
    { script: 'm0_core.mjs', args: ['--case', 'tools', '--impl', 'core=/nope/x.mjs'], expectExit: 2, expectVerdict: 'config-error', expectRed: true, note: '显式 --impl 指错 → 必须 exit 2 + impl core=ERROR（悄悄退回替身判绿＝门禁失效）' },
    { script: 'm0_core.mjs', args: ['--case', 'persist-gate', '--impl', 'provider-cloud=/nope/x.mjs'], expectExit: 2, expectVerdict: 'config-error', expectRed: true, note: '同上，换被测物再验一次（装配路径共用）' },

    { script: 'm0_ledgers.mjs', args: ['--case', 'stats', '--impl', 'nosuchslot=/x.mjs'], expectExit: 2, expectVerdict: 'config-error', expectRed: true, note: '未知 --impl 槽位必须 exit 2：悄悄丢掉就能拿替身判绿（账本线实测过：ledgers 槽位不存在时照样 verdict:pass）' },
    { script: 'm0_core.mjs', args: ['--case', 'deps'], note: 'M0-11 deps_guard 已落地（lane-deps，2026-12-04）：本条真跑真判，原 expectVerdict:skipped 占位已移除——钉死 skipped 会让本条无论判什么都 fail。实测抓到 web-search-localxng/searxng 的 lib/index.js 运行时 import @deepseek-ai/*，但两 bundle 已把它们声明为 peerDependencies；lead 裁决＝peer-dep 豁免（宿主供给契约，非打包依赖），由 deps-fix 落进 deps_guard.mjs check②。别改 note 蒙绿' },

    { script: 'm1_admission.mjs', args: [], expectExit: 4, expectVerdict: 'usage', expectRed: true, note: '漏参数是用法错：必须 exit 4 + verdict:usage，单独计 usage-error 桶（与 config-error=装配/依赖没落地 分开，混在一个数里就没人去查后者）' },
    { script: 'm0_ledgers.mjs', args: ['--case', 'export', '--impl', 'core=test-fixtures/weak-publish-impl/core.mjs'], expectExit: 1, expectVerdict: 'fail', expectRed: true, note: '负控：把 core 的发布闸门拆掉（assertExportPublishable 摘掉 + rows 清空冒充已拒）后，"经 core 发布必须被拒"必须转红 —— 还绿就说明那条断言是空跑' },    { script: 'm0_ledgers.mjs', args: ['--case', 'runs-recovery'], note: 'M0-04 真 kill -9 后对账 + reconcile' },
    { script: 'm0_ledgers.mjs', args: ['--case', 'stats'], note: 'M0-05 seq/只 put/空洞/Σ==agg/15 kind' },
    { script: 'm0_ledgers.mjs', args: ['--case', 'export'], note: 'M0-12 导出列名词表机检' },
    { script: 'm0_ledgers.mjs', args: ['--case', 'metrics'], note: 'M0-13 §17.2 三口径分母分子' },
    { script: 'm0_ledgers.mjs', args: ['--case', 'gc'], note: '与 m0_core 共用同一份 gc 断言' },
    { script: 'm0_cloud.mjs', args: ['--case', 't2i-offline'], note: 'M0-15 离线 T2I 全链（fixture 云）。自动发现真 core 后有 2 条实测红：同 idemKey 重复扣配额 / WORKER_LOST 标成 orphan_suspect —— 归 core 线，判据未降级' },
    { script: 'm0_cloud.mjs', args: ['--case', 'config-missing'], note: '云 API 首轮不调测但配置是交付件：缺 baseUrl/出网通道/凭证/能力矩阵/未声明参数/绕过 compile 逐项响亮点名，每条都配对偶（防闸门写歪）' },
    { script: 'm0_cloud.mjs', args: ['--case', 'ratelimit'], note: '429 必须译成 RATE_LIMIT 带 retry-after；连拒三次不许打爆（以夹具请求序列为权威）；限流期间账本零 charge；401=AUTH、5xx=PEER_FAULT 不得互相冒充' },
    { script: 'm0_cloud.mjs', args: ['--case', 'recipe-lock'], note: '配方等价锁四样（model id/参数集指纹/provider 版本/应答留痕）缺一样即红 + 负控：版本缺失不许被 unknown 洗绿' },
    { script: 'm0_cloud.mjs', args: ['--case', 'probe'], expectVerdict: 'skipped(no-key)', note: 'G10 无 key 必须 skipped 不是 pass（--strict 下计红是设计）。谁能关：用户给外部 provider 凭证（2026-12-04 裁决：云 API 首轮不出网调测）⇒ 给了 key 才关' },
    { script: 'm0_cloud.mjs', args: ['--case', 'rehearsal'], note: 'plan §20 五条演练' },
    { script: 'artifact_clean.mjs', args: ['--selfcheck'], note: '落盘规则判据自检（证据不可删 / 未自清 / 未申报再生器）' },
    { script: 'artifact_clean.mjs', args: ['--clean', '--what', 'docs/attest'], expectExit: 2, expectVerdict: 'E_REFUSE_EVIDENCE', expectRed: true, note: 'clean 想删 docs/attest 证据 → 必须拒绝（删成功＝事故）' },
    { script: 'm0_egress.mjs', args: [], note: 'M0-07 worker 侧唯一出口+规则表+/free 永久拒（5 真变异反证）；core 侧 lib/egress.js 双收口未落地，留 1 条诚实 skipped(M0-07-core-body)，--strict 下计红是设计' },
    { script: 'm0_promptcaps.mjs', args: ['--case', 'all'], note: 'M0-10 提示词字节冻结（10 轮 sha256 对账）+能力清单三态机检（内置真变异反证）；基线/清单缺失拒绝判绿，勿自动重算' },
    { script: 'm0_schemas.mjs', args: [], note: 'M0-06/§2 契约实现位清单（9 契约现查盘上文件+符号）+ 各契约正/反用例 + 5 真变异反证；AssetRef 实现位（core/artifact.mjs assertAssetRef）由 assetref-fix 落地后登记，inventory 9/9 齐' },
    { script: 'm0_core.mjs', args: ['--case', 'review-persist'], note: 'P1-5 评审记录持久化（2026-12-08）：真 review.mjs + 假域盘上重启——recordRun/markReflow/rerollParams 写穿落盘，重开域 hydrate 回填（记录/reflow/轮次齐），重启后 reroll 轮次接着涨且 seed 换血（idemKey 不被去重吞）；无表降级纯内存不假回填；anti-vacuity＝盘删⇒新面 hydrate 0⇒reroll 响亮拒（持久化只认盘）' },
    { script: 'm0_core.mjs', args: ['--case', 'panel-route'], note: 'P1-3 面板数据 HTTP 后备通道（2026-12-08）：真 panel-route.mjs 纯逻辑半直测——GET 只读闭集分派/POST 写动作分派/鉴权档位（只读匿名、写+POST+解析失败 required、OPTIONS 放行）/CORS loopback-only/业务错 200+ok:false 包装/host 缺席 DEPENDENCY_MISSING/畸形解析 400/node 适配壳 Buffer 回包；变异对照＝写动作不得进只读闭集' },
  ],

  M1: [
    { script: 'm1_comfyui.mjs', args: ['--case', 'submit', '--impl', 'provider-comfyui=tools/accept/fakes/provider_comfyui_fake.mjs'], note: 'M1-01 提交：dispatch/externalId 词表机检 + 同 idemKey 幂等 + mock 判拒 + 断网守卫' },
    { script: 'm1_comfyui.mjs', args: ['--case', 'observe', '--impl', 'provider-comfyui=tools/accept/fakes/provider_comfyui_fake.mjs'], note: 'M1-02 观测：cursor 单调 + 终态唯一 + 续传不回放 + state ∈ RUN_STATES' },
    { script: 'm1_comfyui.mjs', args: ['--case', 'cancel', '--impl', 'provider-comfyui=tools/accept/fakes/provider_comfyui_fake.mjs'], note: 'M1-03 取消：soft 留部分产物 / hard 不留 / 未知 job 不假装成功' },
    { script: 'm1_comfyui.mjs', args: ['--case', 'artifact', '--impl', 'provider-comfyui=tools/accept/fakes/provider_comfyui_fake.mjs'], note: 'M1-04 产物：bytes+sha256 与 attest 逐字对账（假产物数为 0）' },
    { script: 'm1_comfyui.mjs', args: ['--case', 'node-missing', '--impl', 'provider-comfyui=dsh-media-core/src/accept-impl/comfyui.mjs'], note: '归因分格：真机 attest 两条必须归 RECIPE_DRIFT（不许冒充 OOM/缺节点），缺节点归 NODE_MISSING，OOM 归 OOM，无机器可读错误归 PEER_FAULT；四类码都必须在共享词表里且互不相同' },
    { script: 'm1_comfyui.mjs', args: ['--case', 'models', '--impl', 'provider-comfyui=dsh-media-core/src/accept-impl/comfyui.mjs'], note: 'Manager 只读清单：形状/mode=cache/未开启标未验证/零写方法/无明文凭证；no-net 拒公网（真机 Tailscale 只准当数据）' },
    { script: 'm1_comfyui.mjs', args: ['--case', 'manager-write', '--impl', 'provider-comfyui=dsh-media-core/src/accept-impl/comfyui.mjs'], note: '写面必须死：Manager 写族抛 MANAGER_DENIED 且给命令；永久拒带审批照样死；observationOnly 只放只读族；PERMANENT_DENY 逐条派生 URL 必须真拦得住' },
    { script: 'm1_comfyui.mjs', args: ['--case', 'recipe-drift'], note: 'M1-04 配方漂移：四类漂移源 + 改 steps 指纹必变 + RECIPE_DRIFT ∈ vocab' },
    { script: 'm1_fleet.mjs', args: ['--case', 'probe'], note: 'M1-05 probe：SERVICE_STATES/REACHABLE_FROM + 非回环端点必须被拒' },
    { script: 'm1_fleet.mjs', args: ['--case', 'register'], note: 'M1-06 注册：type/mode/state 词表 + 零鉴权 0.0.0.0 拒 + 整读日志拒 + 幂等/注销' },
    { script: 'm1_fleet.mjs', args: ['--case', 'anti-cheat'], note: 'M1-06 反作弊：四态 absence 不塌成一个"没有" + 两码不混用' },
    { script: 'm1_fleet.mjs', args: ['--case', 'negotiate'], note: 'M1-07 Manager 族协商：先 /manager/version、不先打 /v2、判不出落 unknown' },

    { script: 'm1_comfyui.mjs', args: ['--case', 'submit', '--impl', 'provider-comfyui=dsh-media-core/src/accept-impl/comfyui.mjs'], note: '真 provider 的提交（M1-01）：compile 图结构/去重键/POST /prompt 次数由通道观测真数，不许只跑替身' },
    { script: 'm1_comfyui.mjs', args: ['--case', 'observe', '--impl', 'provider-comfyui=dsh-media-core/src/accept-impl/comfyui.mjs'], note: '真 provider 的观测（M1-02）：逐拍 state ∈ RUN_STATES、终态唯一且最后、usage 按字段口径' },
    { script: 'm1_comfyui.mjs', args: ['--case', 'ws-progress', '--impl', 'provider-comfyui=dsh-media-core/src/accept-impl/comfyui.mjs'], note: 'M1-02 /ws+poll 降级：能力位诚实（watch:poll、不谎报 ws、/ws 点名进 untested）+ poll 降级真跑一拍；活体 /ws 负例诚实 skipped(needs-ws-evidence)（B1 未解，绝不拿 poll 回放冒充 ws 实测）' },
    { script: 'm1_comfyui.mjs', args: ['--case', 'cancel', '--impl', 'provider-comfyui=dsh-media-core/src/accept-impl/comfyui.mjs'], note: '真 provider 的取消语义（不被替身掩盖）：未知 id 不报 applied:true、硬取消后端不出产物、台账三值 outcome 分流（缺陷已由工具线修复）' },    { script: 'm1_comfyui.mjs', args: ['--case', 'artifact', '--impl', 'provider-comfyui=dsh-media-core/src/accept-impl/comfyui.mjs'], note: '真 provider 取件两档：回放档＝与权威回放逐字一致（恒等式，不测确定性）；真机档＝结构断言（字节>0/PNG 魔数/IHDR 尺寸/非 CACHE_REPLAY），不断言 hash 等于常量' },    { script: 'm1_fleet.mjs', args: ['--case', 'replay-honesty'], note: 'M1-05 取证回放诚实性：回放不许冒充活体（lead 裁决 2026-12-04）；关掉 allowRecorded 后零取证必须响亮 DEPENDENCY_MISSING' },
    { script: 'm1_admission.mjs', args: ['--case', 'degrade'], note: 'M1-08 观测四级链：基底四值 + 每级留为什么 + 命中即停不白烧' },
    { script: 'm1_admission.mjs', args: ['--case', 'unobserved'], note: 'M1-08 未知就是未知：unobserved ⇒ 串行 1 + 归因 unknown 不折算 + 租约不泄漏' },
    { script: 'm1_admission.mjs', args: ['--case', 'denominator'], note: 'M1-09 分母对账：真机自洽=ok / 差>1%=conflict / 单位陷阱=unit_error / 缺一侧=unknown 不补数' },
    { script: 'm1_admission.mjs', args: ['--case', 'suspend'], note: 'M1-09 1.2× 挂起三选一（等/换/降）+ 票面写清真实峰值 + 脏数 fail-closed' },
    { script: 'm1_admission.mjs', args: ['--case', 'denominator', '--impl', 'admission=test-fixtures/weak-admission/admission.mjs'], expectExit: 1, expectVerdict: 'fail', expectRed: true, note: '负控：把"缺一侧就补数 / 差 25% 也说 ok"塞进对账函数，"不许猜数"必须转红 —— 还绿就是空跑' },
    { script: 'm1_comfyui.mjs', args: ['--case', 'artifact', '--impl', 'provider-comfyui=test-fixtures/fabricating-comfyui/provider.mjs'], expectExit: 1, expectVerdict: 'fail', expectRed: true, note: '负控：缓存命中也硬造一张 png，"假产物数为 0"必须转红' },
    { script: 'm1_quota_lease.mjs', args: ['--case', 'idem-ghost', '--impl', 'core=dsh-media-core/src/accept-impl/core.mjs'], note: 'M1-09 core 账本面：并发同 idemKey 扣费账本只落 1 条（数事件不信自报）+ parentAssets/revoked 命中已回收资产 ⇒ GHOST_ASSET（含在库正对照）' },
    { script: 'm1_quota_lease.mjs', args: ['--case', 'quota', '--impl', 'core=dsh-media-core/src/accept-impl/core.mjs'], note: 'M1-10 配额护栏：≤1× 放行 / 1×~1.2× 确认票 / >1.2× QUOTA 拒新提交＋挂起且在途不硬取消（零 cancel 事件、跑完能收尸）/ 归还只动 media_quota / 峰值口径 1.2×。2026-12-04 实测红 1 条＝真 bug：release 未扣键走 noop 时写 usage.gpuMs=0 被账本 PLACEHOLDER_ZERO 拒（quota.mjs release/charge 同根因），修好自动翻绿' },
    { script: 'm1_quota_lease.mjs', args: ['--case', 'lease', '--impl', 'core=dsh-media-core/src/accept-impl/core.mjs'], note: 'M1-10 租约两档：short/long 分界 10min、train 保留不实现（tier_disabled）、长活领 long(30min) 不领 10min 租约、过期不得原地续租、reclaim 只收到期的' },
    { script: 'm1_ui.mjs', args: ['--case', 'field-contract'], note: 'M1-11 数据契约锚点：四路 list/get 返回行字段与 Host 方法逐字段一致 + 两调用方（card/tool）同返回。2026-12-05 修掉 tools/index.mjs services/models 把 entries() 的 [K,V] 对当值 map 的丢键 bug 后全绿（id/model/sha256 键回来）' },
    { script: 'm1_ui.mjs', args: ['--case', 'anti-vacuity'], note: 'M1-11 反作弊：8 变异全拦（0 冒充未知／槽位名改坏／disposer 不跑／锚点键改坏／缺表 DEPENDENCY_MISSING／坏输入 BAD_SPEC／页签键改坏／种 storageDomain）+ 正例对照防恒红；M3 四原语（h.throwsAsync 带 expect 正则）' },
    { script: 'm1_exposure.mjs', args: ['--case', 'exposure', '--impl', 'core=dsh-media-core/src/accept-impl/core.mjs'], note: 'M1-12 曝光口径实测：预取+来回滚动 20 次每卡 card_shown 恰好 1 条（写入侧去重 key=runId 优先退回 assetId，有界 10k；3 组变异反证 + 1 条浏览器侧可见性诚实 skip）' },
    { script: 'm1_ui.mjs', args: ['--case', 'panel-fields'], note: 'M1-11 右栏四页签渲染面：assets/queue/services/models 各占 pane.tab+title（裸名 key）+ 逐字段对账 Host list 返回 + svc-sparse/mystery 缺字段显未知不写 0。2026-12-05 m11-ui 落地 + lead 修判据 mock（补 reflect/sidebarRightTabs/remote）与 renderEntry 递归剥组件后全绿' },
    { script: 'm1_ui.mjs', args: ['--case', 'dock-settings'], note: 'M1-11 Settings 三页（provider/fleet/quota 裸 id）+ provider 凭据卡 + composer dock 轻控件（id=manifest 常量 media-queue）占用齐 + 数据源纪律（零 storageDomain/ctx.jobs/iframe/document.body）' },
    { script: 'm1_ui.mjs', args: ['--case', 'unknown-never-zero'], note: 'M1-11 未知≠0：判据渲染契约（缺字段→未知；显式 0/false 是合法值原样）+ 实数据 svc-sparse 六缺字段全未知 + mystery 三缺字段全未知 + M1-11 实现渲染面注册' },
    { script: 'm1_ui.mjs', args: ['--case', 'unmount-clean'], note: 'M1-11 卸载无残留：四页签×2+Settings 三页+dock 占用存在 → disposer 全跑完后右栏/Settings/dock/M0-19 面（toolview/评审卡/locale/inject 声明）同步清空' },
    { script: 'm1_ui.mjs', args: ['--case', 'replay-safe'], note: 'M1-11 会话重放：四路 list 重复下发 3 轮零抛错且逐轮相等（UI 数据层幂等）+ 页签体对同一返回重复渲染不抛 + 重放不给缺字段行补 0/空串' },
    { script: 'm1_ui.mjs', args: ['--case', 'data-seam'], note: 'M1-11 数据缝全链路（2026-12-06 客户端修复）：remote.$mount 描述符 + ctx.inject([remote.media]) 官方取数路径 + fetchList 经命名空间服务取 Host 真返回。旧版 reflect.get 永远拿不到命名空间服务 ⇒ 面板永远空，本 case 补上验收盲区' },
    { script: 'm1_ui.mjs', args: ['--case', 'panel-fallback'], note: 'P1-3/P1-4 client 半（2026-12-08）：fetchList remote 主/fetch 备双通道——remote 成功零 fetch；方法缺席/传输抛错落 fetch 后备（GET 只读闭集 URL 口径与 host resolvePanelCall 对齐）；业务拒不重打（防写动作双打）；两路断带 trace 上抛；host job list 随附 poll 节奏（行键锚点不动）；取消按钮只出现在非终态行、cancelJob 缺席不渲染' },
  ],

  // M2 · 音乐线（lead 2026-12-05 裁决：走 DGX ACE-Step 原生 API，不走已离线的 GeekPro :8190 壳）
  // eval-signal（M2-03 音频自评→reroll）原为纯 skipped 占位、不注册；provider.evaluate() 自评面已落地
  // （2026-12-05），case 翻成 7 条真断言（全 pass），现注册进 strict。
  M2: [
    { script: 'm2_music.mjs', args: ['--case', 'contract'], note: 'M2-01 music provider 原生 API 契约：compile 纯翻译零出网 / submit 只拿 task_id / poll STATUS_MAP 映射 / artifacts 二段式取件 / v1/audio 下载 URL 不双重编码 / deny 表兜底拦 unload / audio_format 枚举外 BAD_SPEC / 能力位不宣称 ACE-Step 家族' },
    { script: 'm2_music.mjs', args: ['--case', 'ref-consent'], note: 'M2-02 声纹门：带 reference_audio_path/src_audio_path 无 consent ⇒ CONSENT_MISSING 且零次请求；只有布尔同意不算同意；consent+evidenceRef 齐才放行；addReference 显式入口同纪律' },
    { script: 'm2_music.mjs', args: ['--case', 't2m'], note: 'M2-01 真出音频时长 ±5%：离线回放 docs/attest/gen-dgx-acestep-2026-12-05.json 取证（确定性）；--live 且 :8900 可达才真生成对账，否则诚实 skipped(needs-acestep-endpoint)（判据不起服务）' },
    { script: 'm2_music.mjs', args: ['--case', 'eval-signal'], note: 'M2-03 音频自评→reroll：provider.evaluate() 对好产物测时长+verdict=pass / 期望时长对账超差⇒duration_off+reroll / 没传 ffmpeg⇒响度静音诚实 unverified / 节拍恒 unverified / 空 input⇒BAD_SPEC / url 经 download 面取件（确定性：不依赖系统 ffmpeg）' },
    { script: 'm2_music.mjs', args: ['--case', 'audio-range'], note: 'M2-04 Range/206：测 src/web-range.mjs computeRange（index.mjs 路由真正调用的纯函数，非副本）——bytes=0-4/开区间/全量越界夹尾/单字节的 206+切片+Content-Range 精确；无 Range 头、supportsRange=false、畸形头一律 null（整取 200，宁可不给拖动也不假装 206）' },
    { script: 'm0_core.mjs', args: ['--case', 'skill'], note: 'M2-05 dsh-skill-media-studio 四份剧本经真 apply→list→get 可主动加载且候选 0 正文（不计常驻提示词）+ skill 名进 capability_expected.json 三态对账并与盘上目录双向对账 + storyboard 缺位判红（M3-01 机制）' },
  ],

  // M3 · 视频线（Day 1 判据骨架，2026-12-06 lane-a 注册；实现槽 provider-video 由 Lane B 施工中）。
  // 骨架期行为（设计内）：与实现无关的断言（词表机检 / fixture 合法性 / 门径反证 / 取证溯源）真判，
  // provider 依赖面逐条 skipped(no-video-provider) ⇒ 非 strict 下 exit 0、--strict 下 skipped 计红。
  // Lane B 落地（accept-impl/video.mjs + CONTRACT/CANDIDATES 登记）后同一批条目自动翻真断言，注册表不用动。
  M3: [
    { script: 'm3_video.mjs', args: ['--case', 'contract'], note: 'G2 契约门禁（Day 2–3，lead 2026-12-06 追加）：RECIPE_DRIFT ∈ FAILURE_CODES 词表机检 + videoRecipeFor 解析 h3/ltx 且 sha16 两次取值确定 + comfyCommit 与 attest 一致 + customNodeVersions 如实记 {}（不记 null）+ 未声明 providerParams 键 ⇒ BAD_SPEC（normalizeSpec 唯一闸，m2 同口径）+ 三重锁 RECIPE_DRIFT（requireLockHold 包 assertRecipeLock：锁位一致成立/图字节漂移⇒图漂移/观测 commit 漂移⇒节点版本漂移，nextAction 区分不另立码）+ /object_info 在线只读校验（:8188 可达才判，不可达诚实 skipped(needs-comfyui-endpoint)）+【lead 2026-12-06 翻转】compile 纯翻译零出网（假 http 计数器==0）+ compile 产物结构（submittedSha16==recipe.sha16 模板锁不漂/graphStructureSha16 在）+ 浮点保真（attest 的 1.0/24.0 不被压成 1/24，真改档 30 不套模板值）+ LTX prompt 落 text 键（bindingTarget 解析 nodeId.inputKey 回归锁）。【lead 2026-12-06 Day 4 活体对账】--live 追加 4 活体断言（pass=16）：真机出一镜 h3（submit 三重锁不误杀 / poll succeeded gpuMs=57636 measured VRAM null 诚实 / 产物 ffprobe 1.625s 可解码 cacheReplay=false / 数字对账产物时长硬对齐 Day 0 + wallMs 冷跑 167s 热跑 57s 诚实口径）。活体抓出并修 2 真 bug：provider _guardRef 声明未注入（findJob/cancel 走 guardExternal 即 DEPENDENCY_MISSING）+ artifacts 读 parsed.allCached 但 parseHistory 返 cacheReplay（§3.10 缓存回放检测从未生效）。活体须 :8188 在听（用户授权起、comfyCommit 与锁一致），不可达诚实 skipped；seed 用 Date.now() 派生保每次真新生成非缓存回放' },
    { script: 'm3_video.mjs', args: ['--case', 'shots'], note: 'M3-01b 分镜父子链：chainRoot/parentRunId ∈ RUN_FIELDS + COMPOSE_NO_FFMPEG ∈ FAILURE_CODES 词表机检 + 编排面真断言（lead 2026-12-06 翻转）：shotChainTasks 星形链拓扑（shot i>0 的 parentRunId=chainRoot=首镜，与 plan"ref2v+首镜锚帧"一致）+ shotReroll 单镜重跑（attempt++/保星形位置/rerollOf 指回原 run，不重跑全片）+ shotCount 越界 BAD_SPEC + runs_ledger 实际代码零 workflowEngine（剥注释防假阳性）+ compileShots 三分镜纯翻译零出网（provider 面，impl=real）' },
    { script: 'm3_video.mjs', args: ['--case', 'frames'], note: 'M3-02 抽帧自评环：fixture ftyp 魔数+ffprobe 可解码+时长 1s 真判（Day 1 副任务交付物本身要有判据对着）+ ceil(durationMs/interval)==真抽帧输出数（本机 ffmpeg 6.1.1 实测）+【lead 2026-12-06 翻转】provider extractFrames 真抽帧（ffprobe 实测时长 + 多 interval 等式机检 want==got + 唯一子目录隔离防残留 + 帧文件落盘存在）+ 没配 ffmpeg ⇒ verifyState=unverified+0 帧（与 M2-03 同纪律，绝不拿占位帧冒充）；saveImages→image block 回灌评审卡需 Day 12 UI 基础设施，留诚实 skipped' },
    { script: 'm3_video.mjs', args: ['--case', 'no-ffmpeg'], note: 'M3-03 缺 ffmpeg 闸门：COMPOSE_NO_FFMPEG ∈ FAILURE_CODES 词表机检 + 门径语义（假 ctx 探测恒 null ⇒ 503 + 产物数 0 + 放水门反证，验的是门不是 provider 出网面，同 m2 contract 本机假服务先例）+【lead 2026-12-06 翻转】provider 真入口 composeProbe 三态（未配路径⇒COMPOSE_NO_FFMPEG+0 产物不假设 PATH / 配真路径⇒真编一段 testsrc 才算"在"B4 纪律 / 配假路径⇒spawn 失败归因 COMPOSE_NO_FFMPEG；门径探测 artifacts==0 testsrc→null muxer 不落盘）' },
    { script: 'm3_video.mjs', args: ['--case', 'pixel-cap-snap'], note: 'M3-04 像素吸附：Day 0 attest Q1/Q3 source=measured 且 wallMs 正数（G0 口径机检）+ 激活峰值 unobserved 如实不写 0 + Q1–Q5 数字面无 inferred 混标（§6.1）。【lead 2026-12-06 Day 11 落地】M1-08 准入落地 ⇒ 吸附表翻真断言 pass=7：grid.mjs（provider compile 真调用）帧网格 17/5 向下吸附可解释（39 exact/40→39 down 溯源 attest）+ adapt_canvas 768×1344/round-32 + 显存 unobserved 不产数（不拿 37G/7807MiB 当真）+ 保真重跑（用户时长保留只降帧档）+ compile 真集成（非死模块）' },
    { script: 'm3_video.mjs', args: ['--case', 'video-publish-gate'], note: '【lead 2026-12-06 Day 10 余下·视频 PUBLISH_BLOCKED 离线真判】core 真 assembleAssetManifest 构视频 kind manifest 过通用 publish 闸门：合规视频 manifest 零 blocker（M0-17 通用面 + 视频 kind 真判，非 fake）+ 三种缺件（aiLabel/license/consent）+ consent 撤回 ⇒ 对应 blocker + 许可枚举真含 missing/attribution（零文件纪律）。不碰 core 全链（persist/publish M0 已测）——只真判视频 manifest 闸门判定面' },
    { script: 'm3_video.mjs', args: ['--case', 'compose'], note: 'Day 10 成片管线（新增 case 一并注册）：Q5 原生音轨取证机检（BGM 路线取舍依据）+ compose/抽帧共用 COMPOSE_NO_FFMPEG 门径复用 +【lead 2026-12-06 翻转】provider composeVideos 真拼接（concat demuxer -c copy）+ ffprobe 实测片长 ±5% 机检（3 段 fixture 真拼 3023ms vs 期望 3000ms 偏差 0.8%）+ 缺件诚实失败零成片（§3.10 不拿占位冒充）+ 没配 ffmpeg⇒COMPOSE_NO_FFMPEG；音轨对齐/srt 字幕已离线真判（下方 srt 注）；视频 PUBLISH_BLOCKED 已由独立案 --case video-publish-gate 离线真判（见其 note）。【lead 2026-12-06 Day 10 余下·音轨保留】新增音轨保留测试 ⇒ pass=6：fixture 带 1.0s aac 音轨（Day 0 Q5 h3 fl2va 原生），concat -c copy 拼 3 段后 ffprobe 实测成片仍带 aac 音轨且 ≈3s（±15% 容边界）——逐镜原生音轨流级保留真判；跨镜对齐抽查 ≥3/srt/视频 PUBLISH_BLOCKED 仍需活体 GPU 真成片（通用闸门 M0 已测）。【lead 2026-12-06 Day 10·srt 字幕】provider 新增 muxSubtitle（srt→mov_text 字幕流，Day 0 Q4 srt_mux 同形态）+ compose 案 3 测试 ⇒ pass=9：真挂 mov_text 流（ffprobe 实测）/ srt 缺件诚实失败零成片 / 没配 ffmpeg⇒COMPOSE_NO_FFMPEG；时间轴实测逐镜对齐归 mv --live。【lead 2026-12-06 Day 10·srt 时间轴】compose 案新增 srt 时间轴测试 ⇒ pass=10：cue 边界=ffprobe 实测段时长累积（fixture 3 段 1.00s）→ srt 总长 3.00s ≈ 成片 3.02s + mov_text 真挂（零 GPU）——"时间轴来自实测"离线达成' },
  ],
};

async function main() {
  const argv = process.argv.slice(2);
  const flags = new Set(argv.filter((a) => a.startsWith('--')).map((a) => a.replace(/^--/, '').split('=')[0]));
  const val = (k) => { const p = argv.find((a) => a.startsWith(`--${k}=`)); if (p) return p.split('=').slice(1).join('='); const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : null; };
  const milestone = val('milestone') || 'M0';
  const noNet = flags.has('no-net');
  const strict = flags.has('strict');
  const only = val('only');
  const grep = val('grep');
  const suite = SUITES[milestone];
  if (!suite) { process.stderr.write(`未知 milestone：${milestone}（可用 ${Object.keys(SUITES).join(', ')}）\n`); return 2; }

  const repeat = Math.max(1, Number(val('repeat') || process.env.DSH_ACCEPT_REPEAT || 1));
  process.stdout.write(`run_all · milestone=${milestone} no-net=${noNet ? 'yes' : 'no'} strict=${strict ? 'yes' : 'no'} repeat=${repeat}\n`);
  process.stdout.write(`规则：pass/expected-red 才算绿；**skipped 在 --strict 下计红**；超时一律判红不降级。\n`);
  if (!strict) process.stdout.write(`提示：本次 strict=off → 下面的 skipped（如 deps / probe no-key）不计红，**不得据此放行 M0**；过线请跑 --strict。\n`);
  else process.stdout.write(`strict=on → skipped 一律计红。\n`);
  if (repeat > 1) process.stdout.write(`repeat=${repeat}：整套跑 ${repeat} 遍，任一遍有红即判红（用来杀"我这里绿"的偶发绿）。\n`);
  const entries = suite.filter((e) => (!only || e.script.startsWith(only)) && (!grep || e.args.join(' ').includes(grep)));
  // 本次运行所属的 harness 版本：任何一份"绿"都要能说清是哪版判的（2026-12-03 归因事故后加的）
  const EXPECTED_FP = expectedFingerprint([...new Set(suite.map((e) => e.script))]);
  process.stdout.write(fingerprintLine(EXPECTED_FP) + '\n');
  const LOCK_ST = readLock();
  process.stdout.write(lockLine(LOCK_ST) + '\n');
  if (!LOCK_ST.free && argv['require-free'] && String(argv.lane || 'lane-accept') !== LOCK_ST.lock.owner) {
    process.stdout.write(`verdict:config-error\n`);
    process.stdout.write(JSON.stringify({ script: 'run_all.mjs', verdict: 'config-error', harnessLock: LOCK_ST, errorClass: { cls: 'config', code: 'HARNESS_FROZEN' } }) + '\n');
    return EXIT.USAGE;
  }
  const results = [];
  for (let round = 1; round <= repeat; round++) {
  if (repeat > 1) process.stdout.write(`── run ${round}/${repeat} ──\n`);
  // 静态判定：同一条 (script,case) 里有没有条目把某个槽位指向**非替身**实现。
  // 有 ⇒ 再跑替身就是"故意做对照"（合法、不红、只标注）；没有 ⇒ 是覆盖缺口，由 gate:真实现覆盖 阻断。
  const looksFakePath = (v) => v.includes('/fakes/') || v.endsWith('_fake.mjs');
  const caseKeyOf = (e) => `${e.script}::${((a) => (a >= 0 ? e.args[a + 1] : ''))(e.args.indexOf('--case'))}`;
  const realCoveredStatic = new Set();
  for (const e of entries) {
    for (let i = 0; i < e.args.length; i += 1) {
      const m = /^(--impl=|(.*=))?(\S+?)=(\S+)$/.exec(e.args[i]) || (/^\S+=$/.test(e.args[i]) ? null : null);
      if (e.args[i] === '--impl' && e.args[i + 1]) {
        const [slot, pth] = String(e.args[i + 1]).split('=');
        if (pth && !looksFakePath(pth)) realCoveredStatic.add(`${e.script}::${caseKeyOf(e)}`);
        if (pth) realCoveredStatic.add(`${e.script}::${caseKeyOf(e)}::${slot}`);
      } else if (/^[\w-]+=[\S]+$/.test(e.args[i]) && !e.args[i].startsWith('--')) {
        const [slot, pth] = e.args[i].split('=');
        if (pth && !looksFakePath(pth)) realCoveredStatic.add(`${e.script}::${caseKeyOf(e)}::${slot}`);
      }
    }
  }
  const realCoversSlot = (e, slot) => realCoveredStatic.has(`${e.script}::${caseKeyOf(e)}::${slot}`) || realCoveredStatic.has(`${e.script}::${caseKeyOf(e)}`);

  for (const e of entries) {
    if (e.requires && !(await reachable(e.requires))) {
      process.stdout.write(`SKIP ${e.script} ${e.args.join(' ')}  — 前置不可用：${e.requires} 没起来\n`);
      results.push({ ...e, status: 'skipped', reason: `requires ${e.requires}` });
      continue;
    }
    // "故意跑替身做对照"的那条条目：子进程**不带 --strict** 跑。
    // strict 的职责是"真实现必须被覆盖 + skipped 计红"，不是"替身不许存在"——
    // 替身存在且同 case 有真实现条目 = 合法对照，让子进程为它红就是在制造假警情（lead 裁决 2026-12-04）。
    const injectedFake = (r) => (r || []).some((a, i, arr) => (arr[i - 1] === '--impl' ? /=(\S*\/fakes\/\S*|\S*_fake\.mjs)$/.test(String(a)) : false));
    const isDeliberateDouble = strict && injectedFake(e.args) && (() => {
      const slots = e.args.map((a, i) => (e.args[i - 1] === '--impl' ? String(a).split('=')[0] : null)).filter(Boolean);
      return slots.length > 0 && slots.every((n) => realCoversSlot(e, n));
    })();
    const r = await runOne(e, { noNet, strict: strict && !isDeliberateDouble });
    let status;
    // 可归因性：子进程报的 harness 版本必须与跑器算的一致——跑动中被人改了脚本，这份绿就不许算
    // 用法错（漏参数）根本不会创建 harness ⇒ 没有指纹可比，别把它误判成 HARNESS_DRIFT
    const drift = (e.expectVerdict === 'usage' || r.verdict === 'usage') ? [] : fingerprintDrift(r.fingerprint, EXPECTED_FP, e.script);
    const fakeNames = (!e.expectRed && r.impls) ? Object.entries(r.impls).filter(([, m]) => m && m.kind === 'fake').map(([n]) => n) : [];
    if (drift.length) status = 'fail';
    else if (r.timedOut) status = 'fail';
    else if (r.exit !== (e.expectExit ?? 0)) status = 'fail';
    else if (e.expectVerdict && r.verdict !== e.expectVerdict) status = 'fail';
    else if (strict && fakeNames.length && !fakeNames.every((n) => realCoversSlot(e, n))) status = 'fail';
    else if (r.verdict === 'skipped(no-key)' && strict) status = 'fail';
    else if (r.verdict?.startsWith('skipped') && strict) status = 'fail';
    else if (r.verdict === 'crash') status = 'fail';
    else status = e.expectRed ? 'expected-red' : r.verdict?.startsWith('skipped') ? 'skipped' : 'pass';
    const tag = { pass: 'PASS', fail: 'FAIL', skipped: 'SKIP ', 'expected-red': 'EXP ' }[status];
    process.stdout.write(`${tag} ${e.script} ${e.args.join(' ')}  exit=${r.exit} verdict=${r.verdict ?? '-'} ${r.ms}ms${r.summary ? ' ' + r.summary : ''}${e.note ? `  # ${e.note}` : ''}\n`);
    if (status === 'fail' && drift.length) {
      process.stdout.write(`     HARNESS_DRIFT：${drift.join('；')} —— 同一批判据必须出自同一版 harness，否则"绿"无法归因也无法复现
`);
    }
    if (strict && fakeNames.length && !r.timedOut) {
      const uncovered = fakeNames.filter((n) => !realCoversSlot(e, n));
      if (status === 'fail' && uncovered.length) {
        process.stdout.write(`     impl ${uncovered.join(', ')} = fake：这条 case 没有真实现条目 ⇒ 由 gate:真实现覆盖 阻断（真实现落到 CANDIDATES 或加一条 --impl <name>=<路径>）\n`);
      } else {
        process.stdout.write(`     impl ${fakeNames.join(', ')} = fake：故意跑替身做契约对照（同 case 已有真实现条目 ⇒ 计 fail_impl_fake，不阻断 verdict）\n`);
      }
    }
    if (status === 'fail' && r.tail) process.stdout.write(`     ${r.tail.split('\n').slice(0, 4).join('\n     ')}\n`);
    results.push({ ...e, status, fakeNames, drift, deliberateDouble: isDeliberateDouble, ...r });
  }

  }
  // 机检门禁（grep/落盘类）：反作弊后门 / 零运行时依赖 / 不出公网 / 落盘规则
  const gateEntries = await runGates({ noNet, strict, scripts: [...new Set(suite.map((e) => e.script))] });
  // WARN 清单（lead 裁决 2026-12-04）：注释里讨论后门不判红（注释不能执行，误伤的 gate 会被人为绕过），
  // 但必须**可见可查** —— 这类讨论请换写法，别去放宽 gate 的正则本身。
  for (const w of GATE_WARNS) process.stdout.write(`WARN ${w}\n`);
  results.push(...gateEntries);

  const failAll = results.filter((r) => r.status === 'fail');
  // 分桶（lead 裁决 2026-12-04）：config-error 与 harness 自身的错**不许**和被测逻辑失败同栏计数，
  // 否则分不清"被测真错了"还是"有人少注入一个依赖 / 判据脚本自己写坏了"。
  const isHarness = (r) => r.errorClass?.cls === 'harness' || /\bis not defined\b|\bis not a function\b/.test(String(r.reason || '')) || /impl \?=ERROR/.test(String(r.reason || ''));
  // 用法错单独一桶（lead 裁定 2026-12-04）：漏参数 ≠ 装配/依赖未落地，两件事的性质不同，汇总里必须分得开。
  const isUsage = (r) => r.verdict === 'usage' || r.errorClass?.cls === 'usage' || r.exit === 4;
  const isConfig = (r) => !isUsage(r) && (r.errorClass?.cls === 'config' || (r.verdict === 'config-error' && !r.errorClass));
  // strict 的红因如果**只有**"有人故意跑替身做对照"（`impl/… 用替身`），那是**覆盖设计**，不是被测失败：
  // 让它永远红 ⇒ 人开始忽略红色（记分板长期挂假警情的代价，今天已经付过一次 —— lead 裁决 2026-12-04）。
  // 仍然打印、仍然计数（fail_impl_fake），但**不阻断 verdict**。真正该阻断的是下面的"槽位缺真实现覆盖"。
  const isFakeOnlyRed = (r) => strict && r.status === 'fail' && !r.expectRed
    && Array.isArray(r.fakeNames) && r.fakeNames.length > 0
    && Array.isArray(r.failures) && r.failures.length > 0
    && r.failures.every((f) => /用替身|真实现请落到|impl\/.+fake/i.test(`${f.name || ''} ${f.detail || ''}`));
  const implFake = results.filter((x) => x.deliberateDouble);   // 故意跑替身做对照的条目数（可见可数，不阻断）
  const counted = failAll.filter((r) => !isFakeOnlyRed(r));   // 进 verdict 的那些红
  const harnessRed = counted.filter(isHarness);
  const usageErr = counted.filter((r) => !isHarness(r) && isUsage(r));
  const cfgErr = counted.filter((r) => !isHarness(r) && !isUsage(r) && isConfig(r));
  let fail = counted.filter((r) => !isHarness(r) && !isConfig(r) && !isUsage(r));
  // **阻断规则（lead 裁决 2026-12-04）**：凡 CANDIDATES 里存在真实现的槽位，suite 必须至少有一条条目把该 case 跑成真实现。
  // 故意跑替身可以（不阻断），"真实现从未被判据验过"不行 —— 这才是 strict 该喊的地方。
  const REAL_COVERAGE = [
    { script: 'm1_comfyui.mjs', case: 'submit', slot: 'provider-comfyui', why: 'M1-01 提交：真 provider 的 compile/submit/去重从未被判据验过' },
    { script: 'm1_comfyui.mjs', case: 'observe', slot: 'provider-comfyui', why: 'M1-02 观测：真 provider 的 poll/watch 终态与 usage 口径从未被判据验过' },
    { script: 'm1_comfyui.mjs', case: 'cancel', slot: 'provider-comfyui', why: '取消语义（未知 id / 硬取消 / 台账三值）' },
    { script: 'm1_comfyui.mjs', case: 'artifact', slot: 'provider-comfyui', why: '取件对账（sha 本地复算 / IHDR 尺寸 / 权威回放）' },
    { script: 'm1_comfyui.mjs', case: 'recipe-drift', slot: 'provider-comfyui', why: '配方漂移注入位必须被真指纹捕获' },
    { script: 'm1_fleet.mjs', case: 'probe', slot: 'fleet', why: 'M1-05 探测' },
    { script: 'm1_fleet.mjs', case: 'register', slot: 'fleet', why: 'M1-06 注册/准入' },
    { script: 'm1_fleet.mjs', case: 'anti-cheat', slot: 'fleet', why: 'M1-07 反作弊' },
    { script: 'm1_fleet.mjs', case: 'negotiate', slot: 'fleet', why: 'Manager 族协商' },
    { script: 'm1_fleet.mjs', case: 'replay-honesty', slot: 'fleet', why: '取证回放诚实性' },
    { script: 'm1_admission.mjs', case: 'degrade', slot: 'admission', why: 'M1-08 观测四级链' },
    { script: 'm1_admission.mjs', case: 'unobserved', slot: 'admission', why: 'M1-08 未知即未知' },
    { script: 'm1_admission.mjs', case: 'denominator', slot: 'admission', why: 'M1-09 分母对账' },
    { script: 'm1_admission.mjs', case: 'suspend', slot: 'admission', why: 'M1-09 挂起三选一' },
    { script: 'm0_cloud.mjs', case: 'config-missing', slot: 'provider-cloud', why: '云配置校验：缺项必须响亮点名（首轮交付件）' },
  { script: 'm0_cloud.mjs', case: 'fixture-discipline', slot: 'provider-cloud', why: '夹具纪律必须由真 provider 走一遍：放水夹具能骗过替身，骗不过真实现（lead：出题人放水，考生永远满分）' },
  { script: 'm0_cloud.mjs', case: 'peer-silent', slot: 'worker', why: '残留子进程/限时失败只能由真 worker 判：骨架替身不起孩子，测不出"挂住"与"没 dispose"' },
  { script: 'm1_comfyui.mjs', case: 'node-missing', slot: 'provider-comfyui', why: '归因分格只能由真 provider 判：替身没有 classifyFailure/attest 失败样本，测不出"把维度错当 OOM"' },
  { script: 'm1_comfyui.mjs', case: 'models', slot: 'provider-comfyui', why: '只读清单/未验证标记/零写方法只能由真 provider 判：替身不读 attest，清单是手搓的' },
  { script: 'm1_comfyui.mjs', case: 'manager-write', slot: 'provider-comfyui', why: '写面闸门只能由真出网口判：替身没有 assertEgressAllowed/PERMANENT_DENY，"拒"是替身自己说了算' },
  { script: 'm0_core.mjs', case: 'ipc-ledger', slot: 'core', why: 'IPC 入账只能由真 core 判：替身自己会写账，测不出"宿主装配到底包没包通道"' },
    { script: 'm0_cloud.mjs', case: 'ratelimit', slot: 'provider-cloud', why: '429/401/5xx 归因不得互相冒充' },
    { script: 'm0_cloud.mjs', case: 'recipe-lock', slot: 'provider-cloud', why: '配方等价锁四样' },
    { script: 'm1_quota_lease.mjs', case: 'idem-ghost', slot: 'core', why: 'M1-09 并发扣费去重与幽灵资产防护只能由真 core 判：替身的去重是另一套代码，数不出真账本的洞' },
    { script: 'm1_quota_lease.mjs', case: 'quota', slot: 'core', why: 'M1-10 配额护栏（QuotaGuard 的 admit/pause/release/projection）只能由真 core 判' },
    { script: 'm1_quota_lease.mjs', case: 'lease', slot: 'core', why: 'M1-10 租约两档（core/lease.mjs + kernel grantLease 接线）只能由真 core 判' },
  ];
  const coverage = [];
  if (strict) {
    const caseOf = (args = []) => { const i = args.indexOf('--case'); return i >= 0 ? args[i + 1] : ''; };
    for (const req of REAL_COVERAGE) {
      const cands = CANDIDATES[req.slot] || [];
      const hasReal = cands.some((c) => fs.existsSync(path.isAbsolute(c) ? c : path.join(REPO, c)));
      if (!hasReal) continue;                       // 槽位还没有真实现可解析 ⇒ 谈不上覆盖，不算红
      const rows = results.filter((r) => r.script === req.script && caseOf(r.args) === req.case);
      // 这条 (script,case) 不在本次 milestone 的条目里 ⇒ 不在本跑器的职责范围，**不要求**
      // （否则跑 M0 会被 M1 的条目要求假警情 —— 假警情正是这次要消灭的东西）
      if (!rows.length) continue;
      const ranReal = rows.some((r) => r.impls && r.impls[req.slot] && r.impls[req.slot].kind === 'real');
      if (!ranReal) coverage.push(`${req.script} --case ${req.case}：槽位 ${req.slot} 在 CANDIDATES 里有真实现，但这个 case 只有替身条目 ⇒ ${req.why}`);
    }
    if (coverage.length) {
      process.stdout.write(`FAIL gate:真实现覆盖  # --strict：有真实现的槽位必须被真实现跑过一遍（故意跑替身不算，缺覆盖才是真漏洞）\n`);
      for (const c of coverage.slice(0, 10)) process.stdout.write(`     ${c}\n`);
      results.push({ script: 'gate:真实现覆盖', args: [], status: 'fail', reason: coverage.join('; ') });
    } else {
      process.stdout.write(`PASS gate:真实现覆盖  # ${REAL_COVERAGE.length} 条 (case,槽位) 要求里，凡有真实现的都被真实现跑过\n`);
      results.push({ script: 'gate:真实现覆盖', args: [], status: 'pass', reason: '' });
    }
  }
  // 覆盖闸门是刚 push 进 results 的，所以逻辑桶要重算一次（它属于"被测/覆盖类"红，进 fail 拦 verdict）
  fail = results.filter((r) => r.status === 'fail')
    .filter((r) => !isFakeOnlyRed(r) && !isHarness(r) && !isConfig(r) && !isUsage(r));
  const pass = results.filter((r) => r.status === 'pass').length;
  const exp = results.filter((r) => r.status === 'expected-red').length;
  const skip = results.filter((r) => r.status === 'skipped');
  process.stdout.write(`summary: pass=${pass} expected-red=${exp} fail=${fail.length} usage-error=${usageErr.length} config-error=${cfgErr.length} harness-red=${harnessRed.length} skipped=${skip.length} total=${results.length}${strict ? `（其中故意跑替身做对照 = ${implFake.length} 条，不阻断 verdict；缺真实现覆盖才阻断）` : ''}\n`);
  for (const h of harnessRed) process.stdout.write(`  ‼ HARNESS ${h.script} ${h.args ? h.args.join(' ') : ''} — 判据脚本自身的错（与被测无关，Lane A 的锅）：${h.errorClass?.code || ''} ${h.reason || ''}\n`);
  for (const c of cfgErr) process.stdout.write(`  ⚠ CONFIG ${c.script} ${c.args ? c.args.join(' ') : ''} — 装配/依赖类：${c.errorClass?.why || c.reason || ''}\n`);
  for (const f of fail) process.stdout.write(`  ✗ ${f.script} ${f.args ? f.args.join(' ') : ''} — ${f.reason || f.verdict || `exit=${f.exit}`}\n`);
  for (const s of skip) process.stdout.write(`  ○ ${s.script} ${s.args ? s.args.join(' ') : ''} — ${s.reason || s.verdict}\n`);
  // 三个桶**都**拦 verdict 与退出码（账本线 2026-12-04 抓到：判据脚本自己 ReferenceError 时
  // summary 里 harness-red=2 却照样 verdict:pass —— 判据静默失效比红更危险，一条断言都没跑也算绿）。
  const blocking = fail.length + cfgErr.length + harnessRed.length + usageErr.length;
  process.stdout.write(`verdict:${blocking ? 'fail' : 'pass'}\n`);
  process.stdout.write(JSON.stringify({
    script: 'run_all.mjs', milestone, noNet, strict, harnessFingerprint: EXPECTED_FP, harnessLock: { free: LOCK_ST.free, owner: LOCK_ST.lock ? LOCK_ST.lock.owner : null, minutesLeft: LOCK_ST.minutesLeft ?? null },
    verdict: blocking ? 'fail' : 'pass',
    counts: { pass, expected_red: exp, fail: fail.length, usage_error: usageErr.length, config_error: cfgErr.length, harness_red: harnessRed.length, skipped: skip.length, fail_impl_fake: failAll.filter(isFakeOnlyRed).length, impl_fake_controls: implFake.length },
    failures: [
      ...fail.map((f) => ({ bucket: 'logic', script: f.script, args: f.args, exit: f.exit, verdict: f.verdict, reason: f.reason, impl_fake: f.fakeNames?.length ? f.fakeNames : undefined })),
      ...harnessRed.map((f) => ({ bucket: 'harness', script: f.script, args: f.args, exit: f.exit, code: f.errorClass?.code || null, reason: f.reason })),
      ...usageErr.map((f) => ({ bucket: 'usage', script: f.script, args: f.args, exit: f.exit, code: f.errorClass?.code || 'USAGE_MISSING_ARG', reason: f.reason })),
      ...cfgErr.map((f) => ({ bucket: 'config', script: f.script, args: f.args, exit: f.exit, code: f.errorClass?.code || null, reason: f.reason })),
    ],
    configErrors: cfgErr.map((f) => ({ script: f.script, args: f.args, exit: f.exit, code: f.errorClass?.code || null, reason: f.reason })),
    harnessErrors: harnessRed.map((f) => ({ script: f.script, args: f.args, exit: f.exit, code: f.errorClass?.code || null, reason: f.reason })),
    skipped: skip.map((s) => ({ script: s.script, args: s.args, reason: s.reason || s.verdict })),
  }) + '\n');
  return blocking ? 1 : 0;
}

/** 期望的 harness 指纹（跑器自己按盘上内容算）。 */
function expectedFingerprint(scripts) {
  const libs = ['contract.mjs', 'harness.mjs', 'laydown.mjs', 'util.mjs'].map((f) => path.join(HERE, 'lib', f));
  return fingerprintOf([path.join(HERE, 'run_all.mjs'), ...libs, ...scripts.map((f) => path.join(HERE, f))]);
}
/** 子进程指纹 vs 跑器指纹：不一致 / 缺字段 / 缺成员都算红。 */
function fingerprintDrift(childFp, expected, scriptFile) {
  if (!childFp || !Array.isArray(childFp.files) || !childFp.files.length) {
    return ['子进程没带 harnessFingerprint（不可归因的结果一律判红）'];
  }
  const want = new Map(expected.files.map((f) => [f.file, f.sha256]));
  const got = new Map(childFp.files.map((f) => [f.file, f.sha256]));
  const bad = [];
  for (const [name, sha] of got) { const w = want.get(name); if (w && w !== sha) bad.push(`${name} 子进程=${sha} 跑器=${w}`); }
  for (const n of ['contract.mjs', 'harness.mjs', 'laydown.mjs', path.basename(scriptFile)]) if (!got.has(n)) bad.push(`指纹缺 ${n}`);
  return bad;
}

function runOne(e, { noNet, strict }) {
  return new Promise((resolve) => {
    const file = path.join(HERE, e.script);
    const env = { ...process.env, DSH_ACCEPT_OUT_DIR: path.join(HERE, 'out') };
    if (noNet) env.DSH_ACCEPT_NO_NET = '1';
    const t0 = Date.now();
    const args = [...e.args];
    if (strict && !e.expectRed && !args.includes('--strict') && e.script !== 'm0_env_attest.mjs') args.push('--strict');
    const p = spawn(process.execPath, [file, ...args], { cwd: REPO, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '', timedOut = false;
    p.stdout.on('data', (d) => { out += d.toString(); });
    p.stderr.on('data', (d) => { err += d.toString(); });
    const timer = setTimeout(() => { timedOut = true; p.kill('SIGKILL'); }, TIMEOUT_MS);
    p.on('exit', (code) => {
      clearTimeout(timer);
      const verdicts = [...out.matchAll(/^verdict:(.+)$/gm)].map((m) => m[1].trim());
      const jsonLine = out.split('\n').filter((l) => l.startsWith('{') && l.endsWith('}')).pop();
      let json = null;
      try { json = JSON.parse(jsonLine); } catch {}
      const summary = (out.match(/^summary: (.+)$/m) || [])[1];
      resolve({
        exit: timedOut ? 'timeout' : code, timedOut, ms: Date.now() - t0,
        verdict: json?.verdict ?? verdicts.at(-1) ?? null, verdicts, summary,
        errorClass: json?.errorClass || null,
        failures: Array.isArray(json?.failures) ? json.failures : null,
        impls: json?.impls || (out.match(/^impl (\w[\w-]*)=/m) ? parseImplLines(out) : null),
        // 自检钩子：DSH_ACCEPT_TEST_DRIFT=1 伪造一次"跑动中 harness 被改"，用来证明漂移检查不是空跑
        fingerprint: process.env.DSH_ACCEPT_TEST_DRIFT === '1' && json?.harnessFingerprint
          ? { ...json.harnessFingerprint, files: json.harnessFingerprint.files.map((f, i) => (i === 0 ? { ...f, sha256: 'deadbeef0000' } : f)) }
          : (json?.harnessFingerprint || null),
        tail: timedOut ? `超过 ${TIMEOUT_MS} ms 未结束（超时一律判红，不降级）` : (code !== 0 ? (out.split('\n').filter((l) => l.startsWith('FAIL')).join('\n') || err) : ''),
      });
    });
  });
}

async function reachable(url) {
  try { const r = await fetch(url + '/system_stats', { signal: AbortSignal.timeout(2500) }); return r.status < 500; } catch { return false; }
}

/** 三条 grep 类门禁。字符串故意用拼接构造，免得本文件自己成为"命中样本"。 */
async function runGates({ noNet, strict = false, scripts = [] }) {
  const out = [];
  // 闸门注册表自检（lead 裁决 2026-12-04）：我那条 gate:断言粗筛 死了很久 —— 对象漏了 `note/},`
  // 被下一个 gate 的同名 key 后写赢覆盖，**连异常都不产生**。肉眼发现一次不算修好，必须机器拦：
  //   A. 源码里声明的 `name:'gate:…'` 数 == 运行时注册的闸门数（少一条＝被覆盖/漏闭合括号）
  //   B. 重名即红（"后写赢"必须是 hard error，不许静默覆盖）
  //   C. 每条闸门都必须出现在结果列表里
  //   D. 每条闸门至少 gateSee(1) —— 一条东西都没扫的闸门等于没有闸门
  let GATE_TALLY = 0;
  const gateSee = (n = 1) => { GATE_TALLY += Math.max(0, Number(n) || 0); };
  const sources = walk(HERE).filter((f) => f.endsWith('.mjs'));
  const bannedFlag = ['--', 'allow', '-', 'fake'].join('');          // 反作弊后门开关的字面量
  const bannedPkg = ['@', 'deepseek', '-ai', '/'].join('');            // 宿主包前缀（运行时依赖禁区，字面量拼接以免本文件成为命中样本）
  let warnProse = [];
  const checks = [
    {
      name: 'gate:反作弊后门',
      run: () => {
        const hits = [];
        // 字面量拼出来，免得本文件自己成为命中样本
        const skipWord = ['sk', 'ip'].join('');
        const bypWord = ['by', 'pass'].join('');
        const ignWord = ['ig', 'nore'].join('');
        const STRUCT = new RegExp(`(${skipWord}|${bypWord}|${ignWord})[A-Za-z]*(Checks?|Validation|Verif\\w*|Guard|Attest\\w*)\\s*(?:[=:]\\s*(?:true|1|\\{)|\\?\\?\\s*true|\\|\\|\\s*true|!==\\s*false)`, 'gi');
        const ENVVAR = new RegExp(`process\\.env\\.[A-Z_]*(${skipWord.toUpperCase()}|${bypWord.toUpperCase()}|ALLOW|DISABLE)[A-Z_]*`, 'g');
        warnProse = [];
        const scan = (f) => {
          const tRaw = fs.readFileSync(f, 'utf8');
          const t = stripComments(tRaw);
          for (const m of tRaw.matchAll(STRUCT)) warnProse.push(`${path.relative(REPO, f)}：注释/模板里有长得像后门的字符串（不判红，但必须可见：讨论它请换写法）「${m[0].replace(/\s+/g, ' ').slice(0, 40)}」`);
          const rel = path.relative(REPO, f);
          if (t.includes(bannedFlag)) hits.push(`${rel} 含放行开关字面量`);
          if (/(process\.env|argv)[^\n]*allow/i.test(t) && !/不允许|禁止/.test(t)) hits.push(`${rel} 疑似放行分支`);
          for (const m of t.matchAll(STRUCT)) hits.push(`${rel} 结构性后门：跳过检查的开关默认打开（${m[0].replace(/\s+/g, ' ').slice(0, 48)}）`);
          for (const m of t.matchAll(ENVVAR)) hits.push(`${rel} 环境变量总闸：${m[0]}`);
        };
        // 判据侧 + **被测侧**都扫：后门只会出现在被测物里，只扫自己那条闸门就是自欺
        const implSources = ['dsh-media-core/src', 'src'].map((d) => path.join(REPO, d)).filter((d) => fs.existsSync(d)).flatMap((d) => walk(d).filter((x) => x.endsWith('.mjs')));
        for (const f of sources.concat(implSources)) scan(f);
        // 正样本（mustScan 的孪生）：夹具必须被扫到 —— 扫不到＝闸门被改松或夹具被删，闸门自己红
        const probeDir = path.join(REPO, 'test-fixtures/backdoor-probe');
        const probes = fs.existsSync(probeDir) ? walk(probeDir).filter((x) => x.endsWith('.mjs')) : [];
        let caughtStruct = 0, caughtEnv = 0;
        for (const f of probes) {
          const t = fs.readFileSync(f, 'utf8');
          for (const _ of t.matchAll(STRUCT)) caughtStruct++;   // eslint-disable-line no-unused-vars
          for (const _ of t.matchAll(ENVVAR)) caughtEnv++;       // eslint-disable-line no-unused-vars
        }
        gateSee(sources.length + implSources.length + probes.length);
        if (!probes.length) hits.push('反证夹具 test-fixtures/backdoor-probe/*.mjs 不见了 ⇒ 闸门失去自检（扫不到样本不许算过）');
        if (probes.length && caughtStruct < 1) hits.push(`反证夹具里结构性后门扫到 ${caughtStruct} 条（<1）⇒ 反作弊闸门被改松`);
        if (probes.length && caughtEnv < 1) hits.push(`反证夹具里环境变量总闸扫到 ${caughtEnv} 条（<1）⇒ 只防字面量、不防开关，等于没防`);
        GATE_WARNS.length = 0;
        GATE_WARNS.push(...warnProse);
        return hits;
      },
      note: `${path.basename(HERE)}/m0_env_attest.mjs 与被测侧均不得有放行开关：字面量 + 结构性跳过检查 + 环境变量总闸，三类都用反证夹具自检（§18）`,
    },
    {
      name: 'gate:零运行时依赖',
      run: () => {
        const hits = [];
        for (const f of sources.concat(walk(path.join(REPO, 'test-fixtures')).filter((x) => x.endsWith('.mjs')))) {
          gateSee(1);
          const t = fs.readFileSync(f, 'utf8');
          for (const m of t.matchAll(/from\s+['"]([^'"]+)['"]/g)) {
            const spec = m[1];
            const okSpec = spec.startsWith('node:') || spec.startsWith('./') || spec.startsWith('../');
            if (!okSpec) hits.push(`${path.relative(REPO, f)} import "${spec}"（只准 node: 内置与相对路径）`);
            if (spec.includes(bannedPkg)) hits.push(`${path.relative(REPO, f)} import "${spec}"（禁宿主包）`);
          }
        }
        const pkg = path.join(REPO, 'package.json');
        if (fs.existsSync(pkg)) {
          const j = JSON.parse(fs.readFileSync(pkg, 'utf8'));
          if (j.dependencies && Object.keys(j.dependencies).length) hits.push('仓库 package.json 出现 dependencies');
        }
        return hits;
      },
      note: '无宿主包运行时依赖、无 npm 包、无 CDN（§1.1）',
    },
    {
      name: 'gate:不出公网',
      run: () => {
        // 非断网模式（默认）：本 gate 语义是"断网可跑"，noNet=false 时不该扫公网主机
        // （活体服务的 localhost/私网会被误报）。但仍 gateSee(1) 报"扫了 1 项（模式判定）"，
        // 免得注册表自检 D 条把"合法空转"误判成"0 断言的空闸"（2026-12-07 实测触发的红）。
        if (!noNet) { gateSee(1); return []; }
        const hits = [];
        const urls = new Set();
        for (const f of sources.concat(walk(path.join(REPO, 'test-fixtures')).filter((x) => x.endsWith('.mjs')))) {
          const t = fs.readFileSync(f, 'utf8');
          for (const m of t.matchAll(/https?:\/\/([^\s'"`)<>]+)/g)) urls.add(`${path.relative(REPO, f)}: ${m[1]}`);
        }
        gateSee(urls.size);
        for (const u of urls) {
          const host = u.split(': ')[1].split('/')[0].split(':')[0];
          // 文档串里的示例（http://x、http://host:port、http://<占位>）不是真主机
          if (!/[.\d]/.test(host) || /port|example|placeholder|\$/i.test(host)) continue;
          const loop = host === '127.0.0.1' || host === 'localhost' || host === '::1';
          const priv = /^(10\.|192\.168\.|100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.)/.test(host);
          const placeholder = /\$\{|<|example|geekpro/i.test(host);
          if (loop || priv || placeholder) continue;
          // 纯字符串评估器的反例输入豁免（lead 裁决 2026-12-05）：noNet 守卫要验"公网一律拒"，
          // 必须拿**真公网 IP** 当反例输入——这是测试的本质需求，不是判据要打公网。gate 的静态扫描
          // 区分不了"字符串输入"和"真发包"，所以豁免口径定为：**该 host 没有出现在任何真实发包面的
          // URL 实参里**（fetch/http.request/.http(/createWorkerChannel 的 http），只出现在字符串字面量
          // （gate.evaluate/assertAllowedUrl 的实参或实参数组）里。真实发包面仍只准打回环/私网。
          const filePart = u.slice(0, u.indexOf(': '));
          const src = fs.readFileSync(path.join(REPO, filePart), 'utf8');
          const hostRe = new RegExp(host.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g');
          // 真实发包面：fetch( / http.request( / https.request( / .http( / createWorkerChannel( 的 URL 实参。
          // 这些调用里的字符串实参若含该 host ⇒ 不豁免（真打公网）。
          const REAL_EGRESS = /\b(?:fetch|http\.request|https\.request|createWorkerChannel)\s*\(|\.http\s*\(/g;
          let inRealEgress = false;
          let em;
          while ((em = REAL_EGRESS.exec(src))) {
            // 取该调用的实参作用域（括号配平），看里面有没有该 host
            let i = em.index + em[0].length - 1, depth = 0, q = null, esc = false;
            for (; i < src.length; i++) {
              const c = src[i];
              if (q) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === q) q = null; continue; }
              if (c === "'" || c === '"' || c === '`') { q = c; continue; }
              if (c === '(') depth++;
              else if (c === ')') { depth--; if (depth === 0) { i++; break; } }
            }
            const span = src.slice(em.index, i);
            if (hostRe.test(span)) { inRealEgress = true; break; }
          }
          if (!inRealEgress) continue;   // 该 host 只出现在字符串评估器/字面量里，不进真实发包面 ⇒ 豁免
          hits.push(`--no-net 下源码里出现公网主机：${u}`);
        }
        return hits;
      },
      note: '断网可跑：脚本只准打回环/私网（§4 --no-net）',
    },
  ];
  // 落盘规则门禁（lead 裁定口径，见 README「落盘规则」小节）：hard 恒红；soft 仅 --strict 计红
  const { scanLaydown, readManifest } = await import('./lib/laydown.mjs');
  const vocabMod = await import('./lib/vocab.mjs');
  const lay = scanLaydown({ repoRoot: REPO, manifest: readManifest(REPO) });
  checks.push({
    name: 'gate:断言粗筛（元审计器）',
    run: async () => {
      // 哑判据比红判据危险（lead 裁决 2026-12-04，今天第三次撞同一类）：拿 core 线的元审计器扫每条判据脚本，
      // 再加 mustScan 的孪生兄弟 —— **扫到 0 条不许算过**（一条 h.test 都没有的文件＝空判据）。
      const files = scripts;
      gateSee(files.length);
      const bad = [];
      if (!files.length) { bad.push('没有可扫的判据脚本 —— 扫 0 条不算过，请检查 milestone/only 过滤是否把条目全滤掉了'); return bad; }
      // 被测侧 selfcheck 在 import 期自己跑整套自检并打印，却没人计数 ⇒ 这里把它的成绩取回来记账。
      // 归属写死：那是 core 线的自检，红因指向它的文件，不是我的闸门坏了。
      const { run: selfRun } = await loadSelf();
      gateSee(1);
      if (!selfRun || (selfRun.pass === 0 && selfRun.fail === 0 && selfRun.verdict === 'unknown')) {
        bad.push('core 线 selfcheck 动态 import 后一条成绩都没报（既无 summary 也无 FAIL 行）⇒ 无法计数，不许当它通过');
      } else if (selfRun.fail > 0) {
        bad.push(`core 线自检有 ${selfRun.fail} 条红（pass=${selfRun.pass} verdict:${selfRun.verdict}）——归属 dsh-media-core/src/admission/selfcheck.mjs，`
          + `记分板不许有看不见的红：${selfRun.printedFailLines.slice(0, 3).join(' ⧸ ')}`);
      }
      for (const f of files) {
        const abs = path.join(REPO, 'tools/accept', f);
        if (!fs.existsSync(abs)) { bad.push(`${f}：脚本不存在（扫不到东西就当通过，等于没有机判）`); continue; }
        const src = fs.readFileSync(abs, 'utf8');
        for (const v of SELF_MOD.metaSelfAudit(src)) bad.push(`${f}：${v}`);
        // mustScan 的孪生兄弟：一条断言都没有的文件＝空判据。断言原语认三种
        // （h.test / h.throwsAsync / CLI 型脚本的 check({…})），三者全为 0 才算哑机检。
        const n = SELF_MOD.topLevelCalls(src, 'h.test').length + SELF_MOD.topLevelCalls(src, 'throwsAsync').length
          + (src.match(/\bcheck\(\s*\{/g) || []).length;
        if (n < 1) bad.push(`${f}：哑机检 —— 整个文件只扫到 ${n} 条断言（h.test/throwsAsync/check 都没有，扫到 0 条不许算过）`);
        if (!/process\.exit\s*\(/.test(src)) bad.push(`${f}：没有 process.exit(…) ⇒ 退出码不会随 verdict 走（红会被当成绿）`);
        for (const u of undeclaredQualifiers(src)) bad.push(`${f}：M4 粗筛 —— 用了 ${u} 却在文件里没有 import/声明（"只在某条分支才炸"的漏 import，今天已经第 N 次）`);
      }
      process.stdout.write(`     扫了 ${files.length} 条判据脚本：core 线元审计器 M1/M2/M3 + M4（用了没 import 的名字）+ mustScan 孪生（扫到 0 条不算过）\n`);
      return bad;
    },
    note: '哑判据比红判据危险：core 线元审计器 M1/M2/M3 + M4（用了没 import 的名字）+ mustScan 孪生（扫到 0 条不算过）',
  });
  checks.push({
    name: 'gate:词表一致性',
    run: () => {
      // 判据不许发明词表里没有的枚举值（2026-12-04 lead 裁决：我那条 state='worker_lost' 就是反面教材）。
      const { RUN_STATES, knownWordsInBase, VOCAB_FILE } = vocabMod;
      const words = knownWordsInBase();
      const hits = [];
      const FIELD_STATE = /(?:^|[.,({=\s])state\s*[:=,]\s*'([a-z_][a-z0-9_]*)'/g;
      // 只查**失败/事件面**的枚举；harness 自己的错误码（e.code = 'IMPL_UNRESOLVED'）不是账本词，不查。
      const FIELD_ENUM = /(?:taxonomy|rule|outcome|cancelledBy|dispatch|usageSource|externalIdKind)\s*[:=,]\s*'([A-Za-z_][A-Za-z0-9_]*)'/g;
      // 负例输入豁免（lead 裁决 2026-12-05）：反例断言故意喂越界值验 BAD_SPEC（m0_schemas 的
      // dispatch:'rocket' / cancelledBy:'robot'）——那是**出题数据**不是词表词，越界正是考点。
      // 豁免只认出现在反例断言调用（throwsCode/throws/throwsAsync）括号作用域里的字符串字面量；
      // 正向构造/赋值语境里的造词照旧判红（防"豁免"被滥用成洗词表）。
      const NEG_SPAN = /\b(?:throwsCode|throwsAsync|throws)\s*\(/g;
      const negInputs = new Set();
      for (const f of sources) {
        const t = fs.readFileSync(f, 'utf8').split('\n').map((l) => l.replace(/(^|[^:])\/\/.*$/, '$1')).join('\n');
        let m;
        NEG_SPAN.lastIndex = 0;
        while ((m = NEG_SPAN.exec(t))) {
          // 括号配平取整个反例调用作用域
          let i = m.index + m[0].length - 1, depth = 0, q = null, esc = false;
          for (; i < t.length; i++) {
            const c = t[i];
            if (q) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === q) q = null; continue; }
            if (c === "'" || c === '"' || c === '`') { q = c; continue; }
            if (c === '(') depth++;
            else if (c === ')') { depth--; if (depth === 0) { i++; break; } }
          }
          const span = t.slice(m.index, i);
          for (const nm of span.matchAll(FIELD_ENUM)) negInputs.add(nm[1]);
        }
      }
      // 失败码只在**同一行出现 failure** 时才查：harness 自己的错误码（e.code='IMPL_UNRESOLVED'）不是账本词。
      const FIELD_FAILCODE = /\bcode\s*[:=]\s*'([A-Z][A-Z0-9_]{2,})'/g;
      // 非 run 生命周期里的 state（有明确基底出处才算豁免，纯白名单＝允许造词，不行）：
      const NON_RUN_STATE = {
        serialized: '§2.9 显存准入 dsh-media-core/src/core/admission.mjs',
        reserved: '§2.9 显存准入 dsh-media-core/src/core/admission.mjs',
        released: '§2.9 显存准入 dsh-media-core/src/core/admission.mjs',
        // fleet 服务生命周期态（SERVICE_STATES 词表之家 dsh-media-core/src/ledgers/vocab.mjs:228，
        // 真实使用处 fleet.mjs:374 lifecycle 更新）：m1_fleet 的 start/stop/restart 判据断言的是
        // **服务态**不是 run 态，别塞进 RUN_STATES 查。
        absent: '§12 fleet 服务态 SERVICE_STATES dsh-media-core/src/ledgers/vocab.mjs',
        stopped: '§12 fleet 服务态 SERVICE_STATES dsh-media-core/src/ledgers/vocab.mjs',
        starting: '§12 fleet 服务态 SERVICE_STATES dsh-media-core/src/ledgers/vocab.mjs',
        ready: '§12 fleet 服务态 SERVICE_STATES dsh-media-core/src/ledgers/vocab.mjs',
        degraded: '§12 fleet 服务态 SERVICE_STATES dsh-media-core/src/ledgers/vocab.mjs',
        unreachable: '§12 fleet 服务态 SERVICE_STATES dsh-media-core/src/ledgers/vocab.mjs',
      };
      const IGNORE = new Set(['core', 'tool', 'card', 'user', 'provider', 'fixture', 'object', 'string', 'number', 'boolean', 'array', 'auto', 'manual', 'direct', 'queue', 'inline', 'bytes', 'index', 'derivatives', 'purge_event', 'http', 'sse', 'download', 'readAt', 'soft', 'hard', 'sha256', 'utf8', 'node:fs', 'local', 'remote', 'real', 'fake', 'error', 'pass', 'fail', 'skipped', 'json', 'post', 'get', 'put', 'delete', 'text', 'image', 'png', 'log', 'mjs', 'bin', 'ndjson', 'temp']);
      for (const f of sources) {
        gateSee(1);
        const rel = path.relative(REPO, f);
        if (rel.includes('lib' + path.sep + 'vocab.mjs')) continue;               // 取词口自己不比
        // 注释里出现的词不算判据在用词（否则这条门禁会被自己的说明文本误伤）
        const t = fs.readFileSync(f, 'utf8').split('\n').map((l) => l.replace(/(^|[^:])\/\/.*$/, '$1')).join('\n');
        const seen = new Set();
        for (const m of t.matchAll(FIELD_STATE)) {
          const v = m[1];
          if (IGNORE.has(v) || seen.has('s' + v)) continue; seen.add('s' + v);
          if (RUN_STATES.includes(v)) continue;
          if (NON_RUN_STATE[v]) { if (!words.has(v)) hits.push(`${rel}: state='${v}' 申报为 ${NON_RUN_STATE[v]}，但基底里查无此词 → 豁免不成立`); continue; }
          hits.push(`${rel}: state='${v}' 不在 ${VOCAB_FILE} 的 RUN_STATES（${RUN_STATES.join('/')}）→ 观测事实请落 failure/recovery，别塞进 state`);
        }
        for (const m of t.matchAll(FIELD_ENUM)) {
          const v = m[1];
          if (IGNORE.has(v) || /^sha256:/.test(v) || seen.has('e' + v)) continue; seen.add('e' + v);
          if (negInputs.has(v)) continue;                                   // 反例断言里的越界输入＝出题数据，不判词表
          if (!words.has(v)) hits.push(`${rel}: 枚举值 '${v}' 在基底里查无此词 → 要么基底补词，要么判据别造词`);
        }
        for (const line of t.split('\n')) {
          if (!/failure/i.test(line)) continue;
          for (const m of line.matchAll(FIELD_FAILCODE)) {
            const v = m[1];
            if (seen.has('f' + v)) continue; seen.add('f' + v);
            if (!words.has(v)) hits.push(`${rel}: failure.code='${v}' 在基底里查无此词 → 要么基底补词，要么判据别造词`);
          }
        }
      }
      return hits;
    },
    note: `判据用的 state/code/taxonomy/rule 必须存在于唯一词表之家 ${'dsh-media-core/src/ledgers/vocab.mjs'} 或基底源码；发明词＝判 harness 红`,
  });
  checks.push({
    name: 'gate:落盘规则',
    run: () => {
      gateSee(lay.violations.length + lay.soft.length + 1);
      const hard = lay.violations.map((v) => `${v.why}: ${v.detail}`);
      if (strict) hard.push(...lay.soft.map((x) => `${x.why}（soft，--strict 计红）: ${x.path}`));
      return hard;
    },
    note: 'artifacts/** 与 spikes/**/runlog/** 豁免的前提＝①可再生(已申报)②能自清；docs/attest/** 永久豁免且 clean 不得删',
  });
  if (!strict && lay.soft.length) process.stdout.write(`WARN gate:落盘规则  — ${lay.soft.length} 条 soft 未满足（非 strict 不计红；--strict 计红）：${lay.soft.slice(0, 3).map((x) => x.why).join(', ')}${lay.soft.length > 3 ? ' …' : ''}\n`);
  checks.push({
    name: 'gate:夹具纪律',
    run: () => {
      // lead 裁决 2026-12-04（批准单列成纪律 + 要可执行自检）：夹具是给被测物**出题**的，
      // 出题人放水 ⇒ 考生永远满分。所以"缺鉴权也放行 / 一次性凭证可复用 / 故障状态码被洗成 2xx"
      // 这类放水，判据侧必须有一条**能跑的**断言证明对端纪律被真检验过（实锤：夹具云 queue 路由不校验鉴权，
      // 于是"provider 不校验凭证"被判成正确，还喂出 child_worker 从没带鉴权头、一次性 ticket 被复用两个假现场）。
      const hits = [];
      const FIX_DIRS = ['test-fixtures'];
      const servers = [];
      const walk = (d) => {
        let es = [];
        try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
        for (const e of es) {
          const f = path.join(d, e.name);
          if (e.isDirectory()) walk(f);
          else if (/server\.mjs$/.test(e.name)) servers.push(f);
        }
      };
      for (const d of FIX_DIRS) walk(path.join(REPO, d));
      if (!servers.length) hits.push(`没扫到任何夹具服务端（test-fixtures/**/server.mjs 为 0）⇒ 本闸门无事可做，等于不存在`);
      gateSee(servers.length + 2);
      // 三条对端纪律，必须在判据语料里找到"被真检验过"的断言
      const REQUIRED = [
        { re: /缺\s*Authorization|missing_authorization|status,\s*401|eq\([^)]*401/, what: '缺鉴权必须被对端拒（401），不许 2xx 放行' },
        { re: /TICKET_CONSUMED|CONSUMED|一次性\s*ticket|不可复用/, what: '一次性凭证复用必须被拒' },
        { re: /injected|failNext|不许被洗成\s*2xx/, what: '注入的故障状态码不许被洗成 2xx，且故障请求必须留档' },
      ];
      const judgeSrc = [];
      // 语料 = 本次 milestone 的脚本 ∪ 全部判据脚本（这条纪律是**仓库级**的，与"反作弊后门"同口径：
      // 只按本次 milestone 扫，会让 M1 因为"401 断言写在 m0_cloud 里"而假警情 —— 假警情是要消灭的东西）。
      const corpus = new Set([...scripts]);
      try { for (const f of fs.readdirSync(HERE)) if (/^m\d.*\.mjs$/.test(f)) corpus.add(f); } catch { }
      for (const sc of corpus) {
        const f = path.isAbsolute(sc) ? sc : path.join(HERE, sc);
        try { judgeSrc.push({ f: path.relative(REPO, f), src: stripComments(fs.readFileSync(f, 'utf8'), { templates: false }) }); } catch { }
      }
      if (!judgeSrc.length) hits.push('判据语料为空 ⇒ 夹具纪律无从检查');
      for (const r of REQUIRED) {
        const found = judgeSrc.filter((j) => r.re.test(j.src)).map((j) => j.f);
        if (!found.length) hits.push(`判据侧没有一条断言检验【${r.what}】—— 夹具放水时没人会红（lead：出题人放水，考生永远满分）`);
      }
      // 反证孪生：放水版判据必须被同一套 REQUIRED 扫成"全缺"，否则说明这套正则没有鉴别力
      const probe = path.join(REPO, 'test-fixtures', 'backdoor-probe', 'lenient_fixture_probe.mjs');
      if (!fs.existsSync(probe)) hits.push('反证孪生 lenient_fixture_probe.mjs 不存在 ⇒ 无法证明本闸门有鉴别力');
      else {
        const psrc = stripComments(fs.readFileSync(probe, 'utf8'), { templates: false });
        const caught = REQUIRED.filter((r) => !r.re.test(psrc)).length;
        if (caught < REQUIRED.length) hits.push(`反证孪生被扫出 ${REQUIRED.length - caught}/${REQUIRED.length} 条纪律（应为 0）⇒ 正则松到能放过"放水版判据"，本闸门形同虚设`);
      }
      return hits;
    },
    note: '夹具不许比真对端宽松：缺鉴权放行／一次性凭证可复用／故障状态码被洗成 2xx，三类放水都必须有判据断言对着（含反证孪生，扫不出差别＝闸门失效）',
  });
  checks.push({
    name: 'gate:文档可执行',
    run: () => {
      // README 里的命令是读者照着敲的。文档一漂，读者就在一间黑屋子里敲命令 —— 所以"文档写的命令必须真能跑"
      // 得是机判，不能靠人肉回看。判两件事：①命令点名的脚本存在 ②`--case X` 在那个脚本的 CASES 里真的存在
      // （今天真撞过一次：README 先写了 --case fixture-discipline，跑器里还没注册，读者照敲必挂）。
      const hits = [];
      const docFiles = [];
      const pushDocs = (dir, filter) => {
        let es = [];
        try { es = fs.readdirSync(dir); } catch { return; }
        for (const f of es) if (filter(f)) docFiles.push(path.join(dir, f));
      };
      pushDocs(HERE, (f) => f.endsWith('.md'));
      pushDocs(path.join(REPO, 'test-fixtures', 'backdoor-probe'), (f) => f.endsWith('.md') && !/dead_doc_probe/.test(f));
      // lead 裁决 2026-12-04：同一把尺子也必须量主方案文档 —— 今天 docs-vs-reality 修过 34 处，绝大多数就是
      // "文档里写了一条跑不通的命令"（m0_spike_jobs.mjs 不存在、--case canary 不存在、--online 不是开关）。
      // 把最会漂的那份留在尺子外面 = 自欺。判定规则照搬，**不为文档放宽**。
      // 2026-12-09：build-plan-m0 已归档到 docs/archive/（README §文档清单同步改过，这里跟漂）。
      const MAIN_DOCS = ['docs/dsh-multimodal-studio-plan.md', 'docs/design-implementation.md', 'docs/archive/build-plan-m0.md'];
      for (const d of MAIN_DOCS) {
        if (!fs.existsSync(path.join(REPO, d))) hits.push(`主方案文档 ${d} 不在 ⇒ 本闸门对它无从检查（lead 点名要量的东西不许悄悄消失）`);
        else docFiles.push(path.join(REPO, d));
      }
      // README 里两种写法都有：代码块内裸 `node …`（§4c-1）与带提示符的 `$ node …`（新写的段落），都要认。
      const CMD = /^\s*(?:\$\s+)?node\s+(\S+\.mjs)(.*)$/;
      // 示意值不是承诺：`node <脚本>.mjs`、`--case <name>`、`$VAR/...`、TODO 一律跳过（并计入 gateSee，别让它偷偷扩大豁免面）
      const PLACEHOLDER = /[<>$*…]|\.\.\.|TODO|TBD/i;
      let placeholders = 0;

      const parse = (file) => {
        const out = [];
        let src = '';
        try { src = fs.readFileSync(file, 'utf8'); } catch { return out; }
        src.split('\n').forEach((line, i) => {
          const m = CMD.exec(line);
          if (m) { out.push({ doc: path.relative(REPO, file), file: m[1], rest: m[2] || '', line: i + 1, cmd: true }); return; }
          // 表格里、正文里用反引号写出来的 `xxx.mjs --case yyy` 也是对读者的承诺（§4e 那张红位表全是这种），一样要机判
          for (const t of line.matchAll(/`([^`]*\.mjs[^`]*)`/g)) {
            const fm = /([\w./-]+\.mjs)(.*)$/.exec(t[1]);
            if (fm) out.push({ doc: path.relative(REPO, file), file: fm[1], rest: fm[2] || '', line: i + 1 });
          }
        });
        return out;
      };
      const probe = path.join(REPO, 'test-fixtures', 'backdoor-probe', 'dead_doc_probe.md');
      const real = [];
      for (const d of docFiles) real.push(...parse(d));
      if (!real.length) hits.push(`文档里一条 \`$ node …mjs\` 命令都没扫到 ⇒ 本闸门无事可做，等于不存在（文档也没在承诺任何东西）`);
      gateSee(docFiles.length + real.length + placeholders + 1);   // 报"扫了几份文档 + 几条命令 + 几条示意值" 
      const caseRe = /--case[= ]+'?([A-Za-z0-9._-]+)'?/;
      const resolve = (f) => {
        const clean = String(f).replace(/^\.\//, '').replace(/^tools\/accept\//, '');
        const cand = [path.join(REPO, clean), path.join(HERE, clean), path.join(HERE, 'lib', path.basename(clean)), path.join(REPO, path.basename(clean))];
        return cand.find((x) => fs.existsSync(x)) || null;
      };
      for (const c of real) {
        if (PLACEHOLDER.test(c.file) || PLACEHOLDER.test(c.rest)) { placeholders++; continue; }
        const found = resolve(c.file);
        // 命令行（代码块里 / 带提示符）是"照敲必跑"的承诺 ⇒ 文件必须存在；
        // 反引号里的散文（讲 CANDIDATES 候选路径、写 /abs/path.mjs 这种示意值）不是承诺 ⇒ 只查它带着的 --case。
        if (!found) {
          if (c.cmd) hits.push(`${c.doc}:${c.line} 写着 \`node ${c.file}\`，但该文件不存在 ⇒ 文档在骗读者（改名/搬家后要同步文档）`);
          continue;
        }
        const cm = caseRe.exec(c.rest);
        if (cm) {
          const src = fs.readFileSync(found, 'utf8');
          if (!src.includes(`'${cm[1]}'`) && !src.includes(`"${cm[1]}"`) && !src.includes('`' + cm[1] + '`')) {
            hits.push(`${c.doc}:${c.line} 写着 \`--case ${cm[1]}\`，但 ${path.basename(found)} 里没有这个 case ⇒ 读者照敲必挂（先注册，再写文档）`);
          }
        }
      }
      // 正向对照：死命令孪生必须被同一套正则扫出来，扫不出来就是闸门瞎了
      const probeHits = parse(probe).filter((c) => {
        const found = resolve(c.file);
        if (!found) return !!c.cmd;                                     // 死命令：文件不存在就是该被抓
        const cm = caseRe.exec(c.rest);
        if (cm) { const src = fs.readFileSync(found, 'utf8'); return !src.includes(`'${cm[1]}'`); }
        return false;
      });
      if (!fs.existsSync(probe)) hits.push('死命令孪生 dead_doc_probe.md 不存在 ⇒ 无法证明本闸门认得出坏文档');
      else if (!probeHits.length) hits.push(`死命令孪生里的 ${parse(probe).length} 条命令一条都没被判红 ⇒ 正则漏匹配，本闸门形同虚设（读者会一直照着坏文档敲）`);
      return hits;
    },
    note: 'README 里写的命令必须真能跑：脚本存在 + --case 真注册；带死命令孪生做鉴别力对照',
  });
  const selfSrc = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8');
  // 剥注释再数（同一口径）：注释里引用 `name:'gate:…'` 的说明文字不是声明，误伤会让闸门自己红得没道理
  const declaredNames = [...stripComments(selfSrc, { templates: false }).matchAll(/name:\s*'(gate:[^']+)'/g)].map((m) => m[1]);
  const dupDeclared = declaredNames.filter((n, i) => declaredNames.indexOf(n) !== i);
  const ran = [];
  for (const c of checks) {
    let hits = [];
    let crash = null;
    GATE_TALLY = 0;
    try { hits = await c.run(); } catch (e) { crash = e; }
    if (!Array.isArray(hits)) hits = typeof hits?.length === 'number' ? [...hits] : [];
    if (crash) {
      // 闸门自己抛错 = 判据侧的错，必须进 harness 桶并拦 verdict（打印一句继续跑＝把闸门变成装饰）
      hits.push(`门禁自身抛错（计 harness 红，不许吞成备注）：${crash && crash.message}`);
    }
    if (GATE_TALLY < 1 && !hits.length) hits.push(`0 断言的闸门 = 不存在的闸门：这条 gate 没 gateSee() 任何被检对象（${c.name}）`);
    const status = hits.length ? 'fail' : 'pass';
    process.stdout.write(`${status === 'pass' ? 'PASS' : 'FAIL'} ${c.name}  # ${c.note}  [扫了 ${GATE_TALLY} 项]\n`);
    for (const hh of hits.slice(0, 8)) process.stdout.write(`     ${hh}\n`);
    ran.push(c.name);
    out.push({
      script: c.name, args: [], status, reason: hits.join('; '),
      ...(crash ? { errorClass: { cls: 'harness', code: 'GATE_INTERNAL_ERROR' } } : {}),
    });
  }
  // A/B/C 三条注册表自检：任何一条不过都是 harness 红（闸门本身不可信 ⇒ 所有绿都不可信）
  const registry = [];
  if (dupDeclared.length) registry.push(`闸门重名（后写赢必须是 hard error）：${[...new Set(dupDeclared)].join(', ')}`);
  for (const n of new Set(declaredNames)) if (!ran.includes(n)) registry.push(`声明了却没跑：${n} —— 少一条＝对象字面量被覆盖/漏闭合括号（我踩过）`);
  // 注册表闸门本身由本函数生成（不是源码里的 gate 字面量）⇒ 唯一白名单，别的都算不同源
  const SELF_GATE = 'gate:闸门注册表';
  for (const n of new Set(ran)) if (!declaredNames.includes(n) && n !== SELF_GATE) registry.push(`跑了但源码里没声明：${n} —— 注册表与代码不同源`);
  if (registry.length) {
    process.stdout.write(`FAIL gate:闸门注册表  # 闸门自己不可信 ⇒ 所有绿都不可信\n`);
    for (const r of registry.slice(0, 8)) process.stdout.write(`     ${r}\n`);
    out.push({ script: 'gate:闸门注册表', args: [], status: 'fail', reason: registry.join('; '), errorClass: { cls: 'harness', code: 'GATE_REGISTRY' } });
  } else {
    process.stdout.write(`PASS gate:闸门注册表  # 声明 ${new Set(declaredNames).size} 条 == 注册 ${new Set(ran).size} 条，无重名，每条都跑了且都扫过东西\n`);
    out.push({ script: 'gate:闸门注册表', args: [], status: 'pass', reason: '' });
  }
  return out;
}

/** 没有末行 JSON 时（如崩在半路）从 `impl x=…` 行兜底解析。 */
function parseImplLines(out) {
  const impls = {};
  for (const m of out.matchAll(/^impl ([\w-]+)=(\w+)(.*)$/gm)) impls[m[1]] = { kind: m[2].toLowerCase(), where: m[3].trim() };
  return Object.keys(impls).length ? impls : null;
}

/** 与 core 线元审计器同一口径：扫之前先剥块注释 + 整行注释 + **单行**模板字面量（注释不能执行）。 */
function stripComments(src, { templates = true } = {}) {
  // 引号感知的扫描器：不能"看见 /* 就剥"—— 我源码里的 `'artifacts/** 与 spikes/**'`、`'backdoor-probe/*.mjs'`
  // 这种字符串里就有 /*，天真剥法会从那里一路吞到下一个真 */，把后面的闸门声明整段吃掉（注册表自检就是这么被我撞出来的）。
  // 结论：注释与字符串必须**成对**判，字符串内容永不剥；注释一律换成等长空白（保住行号与列位）。
  const out = [];
  const n = src.length;
  let i = 0;
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === '/' && d === '/') { while (i < n && src[i] !== '\n') { out.push(' '); i += 1; } continue; }
    if (c === '/' && d === '*') {
      out.push('  '); i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) { out.push(src[i] === '\n' ? '\n' : ' '); i += 1; }
      if (i < n) { out.push('  '); i += 2; }
      continue;
    }
    if (c === "'" || c === '"') {
      let k = i + 1;
      while (k < n && src[k] !== c) { if (src[k] === '\\') k += 1; if (src[k] === '\n' && c !== '`') break; k += 1; }
      out.push(src.slice(i, Math.min(k + 1, n))); i = k + 1; continue;
    }
    if (c === '`') {
      let k = i + 1; let depth = 0;
      while (k < n) { if (src[k] === '\\') { k += 2; continue; } if (src[k] === '$' && src[k + 1] === '{') depth += 1; if (src[k] === '}' && depth > 0) depth -= 1; if (src[k] === '`' && depth === 0) break; k += 1; }
      const body = src.slice(i, Math.min(k + 1, n));
      // 模板字面量里的东西不是可执行注释；扫后门时按"字符串"处理（真后门落在模板里会在 WARN 清单里露出来）
      out.push(templates ? '``' : body); i = k + 1; continue;
    }
    out.push(c); i += 1;
  }
  return out.join('');
}

/** M4 粗筛（今天第 N 个"只在某条分支才炸"的漏 import）：用了 X. 却在文件里没有任何声明 ⇒ 判红。 */
const M4_GLOBALS = new Set(['console', 'process', 'JSON', 'Math', 'Object', 'Array', 'String', 'Number', 'Boolean', 'Promise', 'Error', 'TypeError', 'SyntaxError', 'RangeError', 'RegExp', 'Date', 'Symbol', 'Set', 'Map', 'WeakMap', 'WeakSet', 'globalThis', 'Buffer', 'require', 'exports', 'module', 'arguments', 'Intl', 'BigInt', 'decodeURIComponent', 'encodeURIComponent', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'URL', 'URLSearchParams', 'TextEncoder', 'TextDecoder', 'AbortController', 'performance', 'structuredClone', 'queueMicrotask', 'Reflect', 'Proxy', 'isNaN', 'parseInt', 'parseFloat', 'undefined', 'window']);
function undeclaredQualifiers(src) {
  const code = stripComments(src);
  const declared = new Set();
  for (const m of code.matchAll(/import\s+([\w$]+)\s+from/g)) declared.add(m[1]);
  for (const m of code.matchAll(/import\s+\*\s+as\s+([\w$]+)/g)) declared.add(m[1]);
  for (const m of code.matchAll(/import\s*\{([^}]*)\}/g)) for (const part of m[1].split(',')) { const nm = part.split(/\s+as\s+/).pop(); if (nm && /^\s*[\w$]+\s*$/.test(nm)) declared.add(nm.trim()); }
  // const/let/var 声明（单名）：先照旧收第一个名字。
  for (const m of code.matchAll(/\b(?:const|let|var)\s+([\w$]+)/g)) declared.add(m[1]);
  // 再多声明符补收：`const a = [], b = []` 的 b、`const badFetch = [], badHttp = []` 的 badHttp 也是声明。
  // 只收第一个名字会让第 2+ 个名字被 M4 误判"用了没声明"——今天 4 条 M4 红（badHttp/toolDefs/guards/logs）
  // 全是这一个 bug。扫描口径：从 const/let/var 起，顶层（括号/引号深度 0）按逗号切段，每段取行首标识符；
  // 遇顶层 `;` 或换行收尾。解构（`const {a,b}=…`/`const [a,b]=…`）段首不是裸标识符，自然落空，
  // 它们仍由下面的 {...}= / [...] = 规则收——两条规则互补，不丢名字。
  for (const m of code.matchAll(/\b(?:const|let|var)\s+/g)) {
    let i = m.index + m[0].length;
    let depth = 0, q = null, esc = false, seg = '';
    const flush = () => { const nm = /^\s*([\w$]+)/.exec(seg); if (nm) declared.add(nm[1]); seg = ''; };
    for (; i < code.length; i++) {
      const c = code[i];
      if (q) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === q) q = null; seg += c; continue; }
      if (c === "'" || c === '"' || c === '`') { q = c; seg += c; continue; }
      if (c === '{' || c === '[' || c === '(') { depth += 1; seg += c; continue; }
      if (c === '}' || c === ']' || c === ')') { depth -= 1; seg += c; continue; }
      if (depth !== 0) { seg += c; continue; }
      if (c === ',') { flush(); continue; }
      if (c === ';' || c === '\n') { flush(); break; }
      seg += c;
    }
    flush();
  }
  for (const m of code.matchAll(/\b(?:function|class)\s+([\w$]+)/g)) declared.add(m[1]);
  for (const m of code.matchAll(/\{([^{}]*)\}\s*=/g)) for (const part of m[1].split(',')) { const nm = (part.split(':').pop() || '').split('=').shift().trim(); if (/^[\w$]+$/.test(nm)) declared.add(nm); }
  for (const m of code.matchAll(/\[([^\]]*)\]\s*=/g)) for (const part of m[1].split(',')) { const nm = part.trim().replace(/^\.\.\./, ''); if (/^[\w$]+$/.test(nm)) declared.add(nm); }
  for (const m of code.matchAll(/(?:^|[({,]|async)\s*\(([^()]*)\)\s*=>/g)) for (const part of m[1].split(',')) { const nm = (part.split('=')[0] || '').trim().replace(/^\.\.\./, ''); if (/^[\w$]+$/.test(nm)) declared.add(nm); }
  for (const m of code.matchAll(/([\w$]+)\s*=>/g)) declared.add(m[1]);
  for (const m of code.matchAll(/function\s*[\w$]*\s*\(([^)]*)\)/g)) for (const part of m[1].split(',')) { const nm = (part.split('=')[0] || '').trim().replace(/^\.\.\./, ''); if (/^[\w$]+$/.test(nm)) declared.add(nm); }
  for (const m of code.matchAll(/\bfor\s*\(\s*(?:const|let|var)\s+([\w$]+)/g)) declared.add(m[1]);
  for (const m of code.matchAll(/\bcatch\s*\(\s*([\w$]+)/g)) declared.add(m[1]);
  const bad = [];
  // M4 qualifier 扫描前剥掉**普通引号字符串**（单/双引号）：字符串字面量里的 `list.some(` 这类
  // 是数据不是可执行调用（m0_schemas 的 MUTANTS 表 find/replace 串里就有 `list.some(`，被误报"用了 list("）。
  // 模板字面量不剥（`${expr}` 里是真代码，里面的调用要扫）；只剥成对的单/双引号串。
  // 引号感知的扫描：遇到成对引号整段替成占位，转义/嵌套引号按字面处理。
  const codeStripped = (() => {
    const out = []; const n = code.length; let i = 0;
    while (i < n) {
      const c = code[i];
      if (c === "'" || c === '"') {
        let k = i + 1;
        while (k < n && code[k] !== c) { if (code[k] === '\\') k += 1; if (code[k] === '\n') break; k += 1; }
        if (k < n && code[k] === c) { out.push("''"); i = k + 1; continue; }   // 成对 ⇒ 替成占位
        out.push(c); i += 1; continue;                                          // 没配对（跨行断裂）⇒ 原样留
      }
      out.push(c); i += 1;
    }
    return out.join('');
  })();
  for (const m of codeStripped.matchAll(/(?<![\w$.?])([a-z_$][\w$]*)\s*\.\s*[A-Za-z_$][\w$]*\s*\(/g)) {
    const nm = m[1];
    // 长度 <3 的一律放过：`(c) => c.toLowerCase()` 这类单/双字母箭头参数是捕获不全的经典误伤面，
    // 而真出事的名字（vocabMod 那种）从来不短 —— 误伤的粗筛没人敢信，宁可漏一类也不制造噪声。
    if (nm.length < 3) continue;
    if (!M4_GLOBALS.has(nm) && !declared.has(nm) && nm !== 'this') bad.push(`${nm}(`);
  }
  return [...new Set(bad)];
}

const GATE_WARNS = [];

function walk(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === 'out' || ent.name === 'node_modules') continue;
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}

const code = await main().catch((e) => {
  process.stdout.write(`FAIL run_all.mjs  — 跑器自身异常：${e?.stack || e}\nsummary: pass=0 fail=1 skipped=0\nverdict:crash\n`);
  return 3;
});
process.exit(code);
