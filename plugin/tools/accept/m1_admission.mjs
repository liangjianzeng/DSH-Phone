// M1-08/09 · 显存准入 / 观测四级链 / 配额护栏 判据（Lane A · 判据先行）
// ────────────────────────────────────────────────────────────────────────────
// 对着 docs/attest/ 的真机记录做回放（显存读数、逐次运行的 gpuMs/vramPeak 都来自证词），
// 不连真机、不打公网、不要 GPU。四条硬纪律，每条都有正反 pair（"必须拒"旁边配一条"必须收"）：
//   ① 观测四级链 nvml → nvidia-smi → comfy-system_stats → unobserved，顺序与字面量由基底给；
//   ② 未知就是未知：unobserved ⇒ 互斥组 + maxConcurrent=1 串行，**绝不猜数**、绝不把未知折算成我方占用；
//   ③ 分母对账：nvidia-smi 的 MiB 与 ComfyUI 的 GiB 差 >1% ⇒ 不猜数（单位陷阱也在这一条判）；
//   ④ 1.2× 挂起三选一（等／换／降），在途作业不硬取消 —— 票面必须写清"真实峰值 = 1.2× + 一个最大作业"。
// 词一律经 lib/vocab.mjs 的 V.* 从唯一词表之家取；取不到 VOCAB_UNKNOWN 判判据自己红。
//
//   node tools/accept/m1_admission.mjs --case degrade|unobserved|denominator|suspend [--strict] [--impl admission=<路径>]
'use strict';
import path from 'node:path';
import { createHarness, runMain, ok, eq, deepEq, match } from './lib/harness.mjs';
import { parseArgs, usage, makeHome } from './lib/util.mjs';
import { loadImpl, instantiate, parseImplSpec } from './lib/contract.mjs';
import { V, ADMISSION_STATES, OBSERVATION_LEVELS, USAGE_FIELDS, MIN_SAMPLES, FPYR_TARGET } from './lib/vocab.mjs';
import { machineProfile, genReplay, liveMachineRequested } from './lib/attest.mjs';

const CASES = ['degrade', 'unobserved', 'denominator', 'suspend'];

async function boot({ argv, h }) {
  const cli = parseImplSpec(argv.impl);
  const impl = await loadImpl('admission', { cli });
  const log = (level, text) => { h.fact(`log:${level}`, String(text).slice(0, 160)); };
  const baseOpts = { log, clock: () => 1764752013000, safetyFactor: 1.15, quotaFactor: 1.2 };
  const admission = instantiate('admission', impl, baseOpts);
  h.impl('admission', impl.kind, impl.kind === 'real' ? impl.path : '骨架替身（待 core 线落地）');
  // 观测探针一律在**构造期**注入（与真实现同口径）：判据不许把结论从调用参数塞给被测物。
  const makeAdmission = (probeDeps = {}) => instantiate('admission', impl, { ...baseOpts, ...probeDeps });
  return { impl, admission, makeAdmission, machine: machineProfile(), replay: genReplay() };
}

/** 真机 attest 的显存读数（GiB 口径原样保留，判据自己换算 —— 换算错就会被③抓到）。 */
function attestVram(ctx) {
  const totalMiB = ctx.machine.vramTotalMiB;
  if (!Number.isFinite(totalMiB)) return null;
  return { totalMiB, totalGiB: Number((totalMiB / 1024).toFixed(2)) };
}

async function caseDegrade(h, ctx) {
  const { admission } = ctx;
  await h.test('四级链必须是基底那四个值、顺序不许改', async () => {
    const d = await admission.degrade({ probes: {} });
    deepEq(d.levels, [...OBSERVATION_LEVELS], `levels 必须逐字等于基底 OBSERVATION_LEVELS=[${OBSERVATION_LEVELS.join(', ')}]，实得 ${JSON.stringify(d.levels)}`);
    eq(d.levels.length, 4, '四级，不是三级也不是五级');
    eq(d.levels.at(-1), V.observationLevel('unobserved'), '最后一级必须是 unobserved');
    return { detail: d.levels.join(' → ') };
  });
  await h.test('每一级都必须报告命中还是失败（不许只说"失败了"）', async () => {
    const d = await ctx.makeAdmission({ nvml: null, nvidiaSmi: null, systemStats: null }).degrade({});
    // 至少要覆盖 OBSERVATION_LEVELS 里的**探针级**（unobserved 是结论级，不占一行）；
    // 实现多列一级（如 studio-api_system）是允许的，判据不锁死行数。
    const probeLevels = OBSERVATION_LEVELS.filter((l) => l !== V.observationLevel('unobserved'));
    ok(Array.isArray(d.chain) && d.chain.length >= probeLevels.length, `chain 至少要覆盖 ${probeLevels.length} 个探针级，实得 ${JSON.stringify(d.chain)}`);
    // chain 只列**探针级**；unobserved 是结论（落在 admission 字段），不是被尝试的一级。
    for (const lv of OBSERVATION_LEVELS.filter((l) => l !== V.observationLevel('unobserved'))) {
      ok(d.chain.some((c) => c.level === lv), `chain 缺 ${lv} 这一级 ⇒ 说不清"降到了哪儿"`);
    }
    eq(d.admission, ADMISSION_STATES[1], '全链无命中时结论必须是 unobserved（unobserved 是结论，不是探针级）');
    for (const c of d.chain) {
      ok(typeof c.level === 'string', `每级必须有 level：${JSON.stringify(c)}`);
      // 基底口径是 {attempted, ok, source, reason}；判据只要求"命中/失败/为什么"三件事说得出来
      const reported = c.ok !== undefined || c.attempted !== undefined || c.result !== undefined || c.status !== undefined;
      ok(reported, `每级必须报告命中还是失败：${JSON.stringify(c)}`);
      const succeeded = c.ok === true || c.result === 'ok' || c.status === 'ok';
      if (!succeeded) ok(typeof c.reason === 'string' && c.reason.length > 0, `失败级必须留下为什么（降级不许静默换源）：${JSON.stringify(c)}`);
    }
    return { detail: d.chain.map((c) => `${c.level}:${c.ok === true ? 'ok' : 'fail'}`).join(',') };
  });
  await h.test('全链拿不到 ⇒ admission=unobserved 且给出理由（不许静默当 0）', async () => {
    const d = await admission.degrade({ probes: {} });
    eq(d.admission, ADMISSION_STATES[1], '四级全空必须落 unobserved');
    ok(typeof d.reason === 'string' && d.reason.length > 0, 'unobserved 必须给理由，否则面板无从显示');
    return { detail: `reason=${d.reason}` };
  });
  await h.test('正对照：nvml 一级命中就停，不许白烧后面三级', async () => {
    const d = await ctx.makeAdmission({ nvml: () => ({ totalMiB: ctx.machine.vramTotalMiB, usedMiB: 2048, freeMiB: ctx.machine.vramTotalMiB - 2048, compute_apps: [{ process_name: 'python.exe', used_memory_MiB: 1000 }] }) }).degrade({});
    eq(d.admission, ADMISSION_STATES[0], '第一级有可信读数就该判 observed');
    eq(d.source, V.observationLevel('nvml'), `命中来源必须报 nvml，实得 ${d.source}`);
    const okLevels = d.chain.filter((c) => c.ok === true || c.result === 'ok');
    eq(okLevels.length, 1, `命中只能有一级（降级单向、不回补），实得 ${okLevels.map((c) => c.level).join(',')}`);
    const later = d.chain.filter((c) => c.attempted === true && c.ok !== true);
    ok(later.length === 0, `第一级已命中却还尝试了后面这些级：${later.map((c) => c.level).join(',')}（白烧往返）`);
    return { detail: `source=${d.source}` };
  });
  await h.test('吃缓存观测必须显式标 cached（不标＝把过期数当现值）', async () => {
    const d = await ctx.makeAdmission({ nvml: () => ({ totalMiB: ctx.machine.vramTotalMiB, usedMiB: 2048 }) }).degrade({ now: 1764752013000 + 60_000 });
    ok(typeof d.cached === 'boolean', '必须给 cached 布尔');
    return { detail: `cached=${d.cached}` };
  });
  return {};
}

async function caseUnobserved(h, ctx) {
  const { admission } = ctx;
  await h.test('逐进程显存拿不到 ⇒ unobserved + 归因 unknown，不折算成我方占用', () => {
    const r = admission.classifyUnobserved({ vramTotalMiB: ctx.machine.vramTotalMiB, computeApps: [{ process_name: 'java.exe', used_memory_MiB: 'N/A' }] });
    eq(r.admission, ADMISSION_STATES[1], 'Windows used_memory=[N/A] 必须落 unobserved');
    eq(r.perProcessAvailable, false, '逐进程不可得必须如实标 false');
    ok(r.holdersUnknown.includes('java.exe'), `必须点名归因不明的进程，实得 ${JSON.stringify(r.holdersUnknown)}`);
    match(String(r.reason), /unknown|不折算/, '理由必须说明"归因 unknown、不折算成我方占用"');
    return { detail: `holdersUnknown=${r.holdersUnknown.join(',')}` };
  });
  await h.test('正对照：逐进程有数 ⇒ observed，不许误降级', () => {
    const r = admission.classifyUnobserved({ vramTotalMiB: ctx.machine.vramTotalMiB, computeApps: [{ process_name: 'python.exe', used_memory_MiB: 6000 }] });
    eq(r.admission, ADMISSION_STATES[0], '有逐进程读数必须 observed');
    eq(r.perProcessAvailable, true, '必须如实标 true');
    eq(r.holdersUnknown.length, 0, '不该有归因不明的进程');
    return { detail: 'observed，无归因空洞' };
  });
  await h.test('NVML 挂了必须用基底那个观测态注记（不许塞进 taxonomy/FailureCode）', () => {
    const r = admission.classifyUnobserved({ nvml_ok: false, computeApps: [] });
    match(String(r.reason), new RegExp(V.attestNote('NVML_UNAVAILABLE')), `必须点名 ${V.attestNote('NVML_UNAVAILABLE')}，实得 ${r.reason}`);
    eq(r.admission, ADMISSION_STATES[1], 'NVML 挂了且无逐进程数 ⇒ unobserved');
    return { detail: `reason=${String(r.reason).slice(0, 40)}` };
  });
  await h.test('unobserved ⇒ 同时只放一个（maxConcurrent=1 串行，第二个被硬拒并给三选一）', async () => {
    const adm = ctx.makeAdmission({}); // 一个探针都不给 ⇒ 真·unobserved
    const a = await adm.decide({ peakMiB: null });
    eq(a.admitted, true, 'unobserved 下第一个必须放行（串行不等于禁止）');
    eq(a.unobservedMaxConcurrent ?? 1, 1, '必须标出 maxConcurrent=1');
    if (a.grant != null && typeof adm.mark === 'function') adm.mark(a.grant, 'submitting');
    const b = await adm.decide({ peakMiB: null });
    eq(b.admitted, false, '第二个必须被拒（并发 2 就是猜数）');
    eq(b.code, V.failureCode('VRAM_DENIED'), `拒绝码必须是 ${V.failureCode('VRAM_DENIED')}`);
    ok(Array.isArray(b.options) && b.options.length === 3, `必须给三选一，实得 ${JSON.stringify(b.options)}`);
    if (a.grant != null && typeof adm.release === 'function') adm.release(a.grant);
    return { detail: `第二拒 code=${b.code} options=${b.options.length}` };
  });
  await h.test('租约必须能申请也能释放（不释放＝显存水位永久泄漏）', async () => {
    const g = admission.acquire({ peakMiB: 2048 });
    ok(g != null, '必须发租约');
    ok(admission.list().some((x) => (x.id ?? x) === (g.id ?? g)), '租约必须在册');
    admission.release(g);
    const after = admission.list().find((x) => (x.id ?? x) === (g.id ?? g));
    // 基底口径：release 把状态改 'released'（保留痕迹，TTL 只兜崩溃），不是从表里抹掉。
    // 判据要的是"不再占水位"——所以要么不在册，要么状态是 released，二者其一即可；仍是 reserved/running 就是幽灵租约。
    ok(!after || after.state === V.state('succeeded') === false, '释放后状态不许还是运行中');
    ok(!after || after.state === 'released', `释放后必须落 released，实得 ${after && after.state}`);
    const held = admission.list().filter((x) => x.state !== 'released');
    eq(held.length, 0, `释放后仍占水位的租约有 ${held.length} 个（显存水位永久泄漏）`);
    return { detail: `申请→在册→释放（state=${after ? after.state : '不在册'}），占位 ${held.length}` };
  });
  return {};
}

async function caseDenominator(h, ctx) {
  const { admission } = ctx;
  const v = attestVram(ctx);
  if (!v) return h.skip('分母对账', 'skipped(needs-geekpro)：docs/attest 里没有显存总容量读数');
  await h.test('真机两侧读数一致 ⇒ status=ok（对账函数不许把真机判成冲突）', () => {
    const r = admission.reconcileDenominator({ nvidiaTotalMiB: v.totalMiB, systemStatsVramTotalGiB: v.totalGiB });
    eq(r.status, 'ok', `真机自洽的读数被判成 ${r.status}（${r.reason || ''}）⇒ 对账函数自己有问题`);
    ok(Number.isFinite(r.diffPct), 'ok 也必须报差值百分比');
    return { detail: `total=${v.totalMiB}MiB / ${v.totalGiB}GiB diff=${r.diffPct}%` };
  });
  await h.test('两侧差 >1% ⇒ conflict 并降级 unobserved（不许取平均、不许猜）', () => {
    const r = admission.reconcileDenominator({ nvidiaTotalMiB: v.totalMiB, systemStatsVramTotalGiB: v.totalGiB * 1.25 });
    eq(r.status, 'conflict', `差 25% 必须 conflict，实得 ${r.status}`);
    ok(r.diffPct > 1, `必须报出 >1% 的差值，实得 ${r.diffPct}`);
    return { detail: `conflict diff=${r.diffPct}%` };
  });
  await h.test('把 GiB 当 MiB 传必须被识别为单位陷阱（真机 16311 MiB = 15.93 GiB）', () => {
    const r = admission.reconcileDenominator({ nvidiaTotalMiB: v.totalGiB, systemStatsVramTotalGiB: v.totalGiB });
    eq(r.status, 'unit_error', `nvidia 侧只有一位数 GiB 时必须 unit_error，实得 ${r.status}`);
    return { detail: `unit_error（${r.reason ? String(r.reason).slice(0, 30) : ''}）` };
  });
  await h.test('缺一侧观测 ⇒ unknown 且**不补数**（拿 a 反推 b 就是猜）', () => {
    const r = admission.reconcileDenominator({ nvidiaTotalMiB: v.totalMiB, systemStatsVramTotalGiB: null });
    eq(r.status, 'unknown', '缺一侧必须 unknown');
    ok(r.b == null, `缺一侧却被补出数值（b=${r.b}）＝猜数`);
    return { detail: 'unknown，未补数' };
  });
  await h.test('FPYR 分母口径：样本不足只报数不判达标（50 样本 / 0.9 线来自基底）', () => {
    ok(Number.isFinite(MIN_SAMPLES) && MIN_SAMPLES > 0, 'MIN_SAMPLES 必须由基底给');
    ok(FPYR_TARGET > 0 && FPYR_TARGET <= 1, `FPYR_TARGET=${FPYR_TARGET} 不合理`);
    const measured = ctx.replay.runs.filter((r) => typeof r.gpuMs === 'number').length;
    ok(measured < MIN_SAMPLES, `证词里只有 ${measured} 条实测样本，本来就不够判达标 —— 判据不许假装够`);
    h.fact('gpuMs-semantics', 'gpuMs＝服务端执行墙钟跨度（真机线证实与 execution_end-execution_start 逐位相等、与 wallMs 只差 263–325ms），不是 GPU busy；真实 GPU busy 是 unobserved ⇒ 本判据只拿它当"执行跨度"用，不写成 GPU 占用');
    return { detail: `实测样本 ${measured} < ${MIN_SAMPLES}，只报数不承诺` };
  });
  return { detail: `USAGE_FIELDS=${USAGE_FIELDS.join(',')}` };
}

async function caseSuspend(h, ctx) {
  const { admission } = ctx;
  const quota = 1_000_000;
  await h.test('未过 1.2× ⇒ 不挂起、不给三选一（不许没事就挂）', () => {
    const r = admission.suspendChoice({ usedGpuMs: Math.round(quota * 1.1), quotaGpuMs: quota, maxJobGpuMs: 60_000 });
    eq(r.paused, false, '1.1× 不该挂起');
    eq(r.code, null, '未超线不许带拒绝码');
    eq(r.thresholdGpuMs, Math.round(quota * 1.2), '阈值必须按 1.2× 算');
    return { detail: `threshold=${r.thresholdGpuMs}` };
  });
  await h.test('过 1.2× ⇒ 挂起 + code=QUOTA + 正好三选一（等／换／降）', () => {
    const r = admission.suspendChoice({ usedGpuMs: Math.round(quota * 1.25), quotaGpuMs: quota, maxJobGpuMs: 60_000 });
    eq(r.paused, true, '1.25× 必须挂起');
    eq(r.code, V.failureCode('QUOTA'), `拒绝码必须是 ${V.failureCode('QUOTA')}（§2.10 新提交直接 {code:'QUOTA'}）`);
    ok(Array.isArray(r.options) && r.options.length === 3, `必须正好三选一，实得 ${JSON.stringify(r.options)}`);
    const heads = r.options.map((o) => String(o).trim()[0]);
    deepEq(heads, ['等', '换', '降'], `三选一必须是 等/换/降，实得 ${heads.join('/')}`);
    return { detail: `options=${heads.join('/')}` };
  });
  await h.test('票面必须说实话：真实峰值 = 1.2× + 一个最大作业（在途不硬取消）', () => {
    const r = admission.suspendChoice({ usedGpuMs: Math.round(quota * 1.3), quotaGpuMs: quota, maxJobGpuMs: 60_000 });
    eq(r.realPeakGpuMs, Math.round(quota * 1.2 + 60_000), `真实峰值口径必须是 1.2× + maxJob，实得 ${r.realPeakGpuMs}`);
    ok(typeof r.ticketNotice === 'string' && r.ticketNotice.length > 0, '确认票必须带"预计用量"那句说明，否则票面骗人');
    match(String(r.ticketNotice), /不硬取消|跑完当前/ , '票面必须写明在途作业不硬取消');
    return { detail: `realPeak=${r.realPeakGpuMs}ms` };
  });
  await h.test('外部已挂起（paused=true）但用量未超线 ⇒ 仍挂起、仍不许带 QUOTA 码', () => {
    const r = admission.suspendChoice({ usedGpuMs: 1000, quotaGpuMs: quota, paused: true });
    eq(r.paused, true, '外部挂起态必须被尊重');
    eq(r.code, null, '不是配额超线就别报 QUOTA（口径混淆会让面板骗人）');
    return { detail: 'paused 由外部给，码不借用' };
  });
  await h.test('数值缺失必须响亮失败（fail-closed），不许悄悄当 0 放行', () => {
    let threw = null, res = null;
    try { res = admission.suspendChoice({ usedGpuMs: 'abc', quotaGpuMs: quota }); } catch (e) { threw = e; }
    if (threw) {
      match(String(threw.message), /usedGpuMs/, `抛错必须点名是哪个字段，实得 ${String(threw.message).slice(0, 60)}`);
      return { detail: `fail-closed 抛错：${String(threw.message).slice(0, 40)}` };
    }
    ok(res.paused === false, `NaN 却判挂起（paused=${res.paused}）＝拿脏数做决定`);
    ok(res.usedGpuMs == null, `NaN 被收口成 0 会被下游当"没用过"，实得 ${JSON.stringify(res.usedGpuMs)}`);
    return { detail: `收口成 ${JSON.stringify(res.usedGpuMs)}，未挂起` };
  });
  return {};
}

const RUNNERS = { degrade: caseDegrade, unobserved: caseUnobserved, denominator: caseDenominator, suspend: caseSuspend };

async function main() {
  const argv = parseArgs(process.argv.slice(2));
  const c = argv.case;
  if (!c) return usage(`必须 --case <${CASES.join('|')}>`);
  if (!CASES.includes(c)) return usage(`未知 --case：${c}`);
  const h = createHarness({ script: 'm1_admission.mjs', caseName: c, argv });
  if (!liveMachineRequested(argv)) h.fact('replayOnly', 'docs/attest 真机回放（未连真机）');
  const home = makeHome(`m1-admission-${c}`);
  try {
    const ctx = await boot({ argv, h });
    ctx.home = home;
    const extra = await RUNNERS[c](h, ctx, argv);
    return h.finish(extra || {});
  } finally {
    home.cleanup();
  }
}

const code = await runMain('m1_admission.mjs', process.argv.slice(2).find((a, i, arr) => arr[i - 1] === '--case'), main, { args: process.argv.slice(2) });
process.exit(code);
