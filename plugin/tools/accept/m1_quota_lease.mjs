// m1_quota_lease.mjs · M1-09 幂等缓存/幽灵资产防护 + M1-10 配额护栏/队列语义/租约两档 判据
// ────────────────────────────────────────────────────────────────────────────
// 为什么不在 m1_comfyui.mjs：任务表写"落进 m1_comfyui 的 CASES"，但 M1-09/M1-10 的依赖是
// M0-04 账本（幂等键/配额计数都在 core 的账上），与 comfyui provider 无关。provider 面的
// "同 idemKey 不二次对端执行"已由 m1_comfyui --case submit（通道实测 POST 数）与
// m0_cloud（submitIdempotent 重放）判过；本脚本只补 **core 账本面** 尚未被任何判据覆盖的行为：
//   idem-ghost：并发同 idemKey 扣费去重（数账本事件，不信自报）＋ parentAssets/revoked 命中已回收资产
//   quota     ：≤1× 放行 / 1×~1.2× 确认票 / >1.2× 拒新提交(QUOTA)＋挂起且**在途不硬取消** /
//               归还只动 media_quota（烧掉的不回来、失败重跑再扣一次）/ 真实峰值口径 1.2×
//   lease     ：short/long 两档（train 枚举保留**不实现**）/ 长活领 long 不领 10min 租约 /
//               过期不得原地续租 / 到期回收
// 被测物＝真 core（lib/contract.mjs CANDIDATES 自动发现 dsh-media-core/src/accept-impl/core.mjs，
// 或 --impl core=<路径>）；租约纯函数直取 dsh-media-core/src/core/lease.mjs（真模块，非替身）。
// 用法：node tools/accept/m1_quota_lease.mjs --case <idem-ghost|quota|lease> [--impl core=<路径>]
'use strict';
import { createHarness, runMain, ok, eq, deepEq, match, throwsCode, throwsCodeAsync } from './lib/harness.mjs';
import { parseArgs, usage, makeHome } from './lib/util.mjs';
import { makeDomains } from './lib/domains.mjs';
import { bootCore, parseImplSpec } from './lib/contract.mjs';
import { seedAsset, uniqBytes, manifestFor, MODELS } from './lib/seed.mjs';
import {
  LEASE_TIERS, DEFAULT_TTL_MS, chooseLeaseTier, estimatedWorkMs,
  acquireLease, isLeaseExpired, renewLease, reclaimExpired,
} from '../../dsh-media-core/src/core/lease.mjs';
import { QUOTA_RULES, DEFAULT_SESSION_LIMITS } from '../../dsh-media-core/src/core/quota.mjs';

const CASES = ['idem-ghost', 'quota', 'lease'];
const T0 = 1764752013000;

async function boot({ home, argv, h }) {
  const domains = makeDomains(home);
  const cli = parseImplSpec(argv.impl);
  const log = () => {};
  const opts = { home, domains, log, clock: () => T0, approval: { requests: [], decide: () => true } };
  const { impl, ledgersImpl, core } = await bootCore({ cli, opts, h });
  return { home, domains, core, impl, ledgersImpl, q: core.kernel.quota, queue: core.kernel.queue };
}

/** 账本事件计数：以 eventsTable 为唯一真相（判据纪律 4：不信实现自报）。 */
function statCounter(core) {
  return async (pred) => {
    const rows = (await core.eventsTable.entries()).map(([, e]) => e).filter(Boolean);
    return rows.filter(pred).length;
  };
}

// ── case: idem-ghost（M1-09 · 依赖 M0-04 账本）──────────────────────────────
async function caseIdemGhost(h, ctx) {
  const { core, q } = ctx;
  const count = statCounter(core);
  const chargeRows = (idem) => count((e) => e.kind === 'quota' && e.rule === 'charge' && e.idemKey === idem);

  await h.test('并发同 idemKey 扣费 ⇒ 账本只落 1 条 charge、只扣 1 次（SSE 断流重开三条不偷扣）', async () => {
    const S = 'ses_idem_conc';
    const before = await chargeRows('k-conc');
    // 三个 charge 在同一 tick 并发发起：load→判 charged→save 之间有 await，
    // 没有"在途去重"的话三条都会穿过判重各扣一次。数账本，不看返回值自报。
    const rs = await Promise.all([
      q.charge({ sessionId: S, idemKey: 'k-conc', usage: { gpuMs: 500 } }),
      q.charge({ sessionId: S, idemKey: 'k-conc', usage: { gpuMs: 500 } }),
      q.charge({ sessionId: S, idemKey: 'k-conc', usage: { gpuMs: 500 } }),
    ]);
    const delta = (await chargeRows('k-conc')) - before;
    eq(delta, 1, `同 idemKey 并发 3 次，账本落 ${delta} 条 charge 事件（>1 ＝ 弱网重开被偷扣）`);
    eq(rs.filter((r) => r.charged === true).length, 1, '只能有一条真扣费');
    eq(rs.filter((r) => r.deduped === true).length, 2, '其余两条必须判 deduped');
    const snap = await q.snapshot(S);
    eq(snap.gpuMsUsed, 500, `gpuMsUsed 必须只加一次，实得 ${snap.gpuMsUsed}`);
    return { detail: `账本 ${delta} 条 / 扣 ${snap.gpuMsUsed}ms` };
  });

  await h.test('parentAssets 引用已回收 assetId ⇒ GHOST_ASSET（引用侧也得拦，不许留断链入库）', async () => {
    const parent = await seedAsset(ctx, { bytes: uniqBytes('ghost-parent') });
    await core.gc({ assetIds: [parent.assetId], approve: true, purge: true });
    ok(await core.deletedTable.get(parent.assetId), '前置：墓碑已写');
    const bytes = uniqBytes('ghost-child');
    const cm = manifestFor(bytes, (m) => { m.lineage.parentAssets = [parent.assetId]; });
    await throwsCodeAsync(() => core.persistArtifact({ bytes, manifest: cm, models: MODELS }), 'GHOST_ASSET',
      'child 引用已回收 parent 必须判红（M1-09：已回收 assetId 不得命中）');
    return { detail: 'parent 引用命中墓碑 → GHOST_ASSET' };
  });

  await h.test('正对照：引用**在库**的 parent 必须收（防止上一条其实是"见 child 就拒"）', async () => {
    const live = await seedAsset(ctx, { bytes: uniqBytes('ghost-live-parent') });
    const bytes = uniqBytes('ghost-live-child');
    const cm = manifestFor(bytes, (m) => { m.lineage.parentAssets = [live.assetId]; });
    const r = await core.persistArtifact({ bytes, manifest: cm, models: MODELS });
    ok(r && r.assetId, `在库 parent 的 child 必须落库，实得 ${JSON.stringify(r && r.assetId)}`);
    return { detail: '在库引用照常入库' };
  });

  await h.test('revoked（已撤销）assetId 被回收后重放同字节 ⇒ GHOST_ASSET（撤销路径同样不得命中）', async () => {
    const bytes = uniqBytes('ghost-revoked');
    const cm = manifestFor(bytes, (m) => { m.compliance.consent.revokedAt = 1764800000000; });
    const a = await core.persistArtifact({ bytes, manifest: cm, models: MODELS });
    await core.gc({ assetIds: [a.assetId], approve: true });
    const tomb = await core.deletedTable.get(a.assetId);
    ok(tomb, '前置：revoked 素材回收后墓碑已写');
    await throwsCodeAsync(() => core.persistArtifact({ bytes, manifest: cm, models: MODELS }), 'GHOST_ASSET',
      '已撤销 assetId 重放命中必须判红（M1-09：revoked 与回收同权）');
    return { detail: 'revoked 墓碑命中 → GHOST_ASSET' };
  });
  return {};
}

// ── case: quota（M1-10 · 配额护栏与队列语义 §2.10）──────────────────────────
async function caseQuota(h, ctx) {
  const { core, q } = ctx;
  const count = statCounter(core);

  await h.test('词表机检：QUOTA_RULES 六条一字不差 + 会话上限四件 + 三选一不许缺', async () => {
    deepEq([...QUOTA_RULES], ['charge', 'return', 'pause', 'resume', 'ask', 'deny'],
      `QUOTA_RULES 必须逐字等于基底六条，实得 ${JSON.stringify(QUOTA_RULES)}`);
    deepEq(Object.keys(DEFAULT_SESSION_LIMITS).sort(), ['concurrency', 'dailyReruns', 'maxGpuMs', 'maxVramPeakMiB'],
      `DEFAULT_SESSION_LIMITS 必须恰好四件，实得 ${JSON.stringify(Object.keys(DEFAULT_SESSION_LIMITS))}`);
    return { detail: `rules=${QUOTA_RULES.join(',')}` };
  });

  await h.test('≤1× 放行不问人；1×~1.2× 走确认票（ask）但不硬拒', async () => {
    const S = 'ses_q_admit';
    const spec = { quota: { maxGpuMs: 1000 } };
    const a0 = await q.admit({ sessionId: S, spec, estimate: { gpuMs: 100 } });
    eq(a0.allowed, true, '空账本必须放行');
    eq(a0.ask, false, '远未触顶不许问人');
    await core.chargeQuota({ sessionId: S, idemKey: 'k-a1', amount: 400 });
    const a1 = await q.admit({ sessionId: S, spec, estimate: { gpuMs: 100 } });
    eq(a1.ask, false, `已用 400/1000 必须不问（实得 ask=${a1.ask}）`);
    await core.chargeQuota({ sessionId: S, idemKey: 'k-a2', amount: 500 });
    const a2 = await q.admit({ sessionId: S, spec, estimate: { gpuMs: 200 } });
    eq(a2.allowed, true, '1×~1.2× 之间仍可提交（只是要问），硬拒＝把确认票做成死刑');
    eq(a2.ask, true, `预计 1100 > 配额 1000 必须问人，实得 ask=${a2.ask}`);
    ok(Array.isArray(a2.options) && a2.options.length === 3, `确认票必须带三选一，实得 ${JSON.stringify(a2.options)}`);
    return { detail: '400 放行 / 1100 问人' };
  });

  await h.test('>1.2× ⇒ 新提交 QUOTA 拒 + 会话挂起；在途作业不被硬取消（active 仍在、零 cancel 事件、跑完能收尸）', async () => {
    const S = 'ses_q_over';
    const spec = { quota: { maxGpuMs: 1000 } };
    await q.markActive({ sessionId: S, runId: 'run-inflight', provider: 'fixture-p' });
    await core.chargeQuota({ sessionId: S, idemKey: 'k-o1', amount: 1300 });
    const cancelBefore = await count((e) => e.kind === 'cancel');
    const e = await throwsCodeAsync(() => q.admit({ sessionId: S, spec, estimate: { gpuMs: 0 } }), 'QUOTA',
      '累计 1300 > 1.2×1000 ⇒ 新提交必须 {code:QUOTA}');
    ok(Array.isArray(e.options) && e.options.length === 3, `拒绝必须给三选一，实得 ${JSON.stringify(e.options)}`);
    deepEq(e.options.map((o) => String(o).trim()[0]), ['等', '换', '降'], '三选一必须是 等/换/降');
    eq(e.nextAction, e.options[0], 'nextAction 必须是三选一之一（可执行出路，不许空话）');
    const snap = await q.snapshot(S);
    eq(snap.paused, true, '超 1.2× 必须挂起该会话媒体调度');
    match(String(snap.pausedReason), /gpuMs/, `挂起原因必须点名 gpuMs，实得 ${snap.pausedReason}`);
    // 在途不硬取消的三个可观测证据：
    ok(Object.keys(snap.active || {}).includes('run-inflight'), '在途 run 必须仍登记在 active（挂起≠取消）');
    eq(await count((e2) => e2.kind === 'cancel') - cancelBefore, 0, '挂起路径不许写任何 cancel 事件（硬取消＝违约）');
    ok((await count((e2) => e2.kind === 'quota' && e2.rule === 'pause')) >= 1, '挂起必须落 pause 事件（可追溯）');
    // 在途那个跑完当前这一个：收尸通道必须还通
    await q.markIdle({ sessionId: S, runId: 'run-inflight' });
    const snap2 = await q.snapshot(S);
    ok(!Object.keys(snap2.active || {}).includes('run-inflight'), '跑完后 markIdle 必须能收（在途语义＝跑完再停）');
    // 挂起后的新提交仍拒（paused 分支）
    await throwsCodeAsync(() => q.admit({ sessionId: S, spec, estimate: { gpuMs: 0 } }), 'QUOTA', '挂起态新提交必须继续拒');
    return { detail: 'QUOTA 拒新提交；在途零取消' };
  });

  await h.test('归还只动 media_quota：计数回退 + return 事件；烧掉的不回来，失败重跑再扣一次', async () => {
    const S = 'ses_q_rel';
    await core.chargeQuota({ sessionId: S, idemKey: 'k-rel', amount: 300 });
    const purgeBefore = await count((e) => e.kind === 'purge');
    const rel = await q.release({ sessionId: S, idemKey: 'k-rel' });
    eq(rel.returnedGpuMs, 300, `必须报归还 300ms，实得 ${rel.returnedGpuMs}`);
    eq(rel.burnedGpuMsNotReturned, 300, `烧掉的 300ms 必须如实报"不回来"，实得 ${rel.burnedGpuMsNotReturned}`);
    match(String(rel.honesty), /不从任何地方回来/, '归还诚实表述必须写明烧掉的不回来');
    const snap = await q.snapshot(S);
    eq(snap.gpuMsUsed, 0, `归还后 media_quota 自家计数必须回退到 0，实得 ${snap.gpuMsUsed}`);
    eq(await count((e) => e.kind === 'quota' && e.rule === 'return' && e.usage && e.usage.gpuMs === 300), 1,
      '账本必须落且只落 1 条 rule=return/300ms 事件');
    eq(await count((e) => e.kind === 'purge') - purgeBefore, 0, '归还不得顺手 purge 别的东西（只动 media_quota）');
    // 失败回队重跑会再消耗一次配额（设计意图：防"永远失败也永远免费"）
    const re = await core.chargeQuota({ sessionId: S, idemKey: 'k-rel', amount: 300 });
    eq(re.charged, true, '归还后同键重扣必须真扣（不许"还过就免费"）');
    eq((await q.snapshot(S)).gpuMsUsed, 300, '重扣后计数必须回来');
    return { detail: 'return 只回退自家计数' };
  });

  await h.test('没扣过的键归还 ⇒ noop 留痕且**不许崩**（实现自报 outcome:noop 的路径必须真能走通）', async () => {
    const S = 'ses_q_noop';
    // 2026-12-04 实测红（真 bug，判据不修实现）：quota.mjs release() 的 noop 路径写
    // usage:{gpuMs:0}（无 source），被账本 PLACEHOLDER_ZERO 校验拒 ⇒ 整条 release 抛 BAD_SPEC。
    // 同根因还有 chargeQuota(amount:0)。这条判红就是给 core 线看的回归锁：修好当天自动翻绿。
    const no = await q.release({ sessionId: S, idemKey: 'k-never' });
    eq(no.returnedGpuMs, 0, '未扣过的键归还必须 0');
    eq(await count((e) => e.kind === 'quota' && e.rule === 'return' && e.outcome === 'noop'), 1, 'noop 归还必须留痕');
    return { detail: 'noop 留痕' };
  });

  await h.test('真实峰值口径：ceiling = 1.2×（实现自己的默认因子），票面写明"＋一个最大 job、不 hard cancel"', async () => {
    const S = 'ses_q_peak';
    // 注意：因子不从判据传入 —— 判的是实现自己的 config 默认（kernel DEFAULT_CONFIG.quota.pauseFactor）。
    const proj = await q.projection({ sessionId: S, spec: { quota: { maxGpuMs: 1000 } }, estimate: { gpuMs: 100 } });
    eq(proj.ceilingGpuMs, 1200, `上限必须按实现默认 1.2× 算出 1200，实得 ${proj.ceilingGpuMs}`);
    match(String(proj.peakHonesty), /1\.2×/, '票面必须写明 1.2×');
    match(String(proj.peakHonesty), /最大 job/, '票面必须写明"＋一个最大 job"（峰值不是只有 1.2×）');
    match(String(proj.peakHonesty), /hard cancel|跑完当前/, '票面必须写明在途不硬取消');
    await core.chargeQuota({ sessionId: S, idemKey: 'k-p1', amount: 400 });
    const proj2 = await q.projection({ sessionId: S, spec: { quota: { maxGpuMs: 1000 } }, estimate: { gpuMs: 100 } });
    eq(proj2.usedGpuMs, 400, 'projection 必须报已用');
    eq(proj2.projectedGpuMs, 500, 'projection 必须报预计总量');
    return { detail: `ceiling=${proj.ceilingGpuMs}ms` };
  });

  await h.test('配额闸 ask 去重（2026-12-08 用户裁决）：主票已含「第三方费用」⇒ 免第二道；未含 ⇒ 照弹', async () => {
    const gate = core.kernel.submissionGate.admissionGate;
    const mkSpec = { quota: { maxGpuMs: 1000 } };
    // 构造 1×~1.2× 越界（已用 900 + 预计 200 = 1100 > 1000，未超 1.2×=1200 ⇒ ask:true 非硬拒）。
    await core.chargeQuota({ sessionId: 'ses_q_dd1', idemKey: 'k-dd1', amount: 900 });
    await core.chargeQuota({ sessionId: 'ses_q_dd2', idemKey: 'k-dd2', amount: 900 });

    // ① 主票含「第三方费用」⇒ requestApproval 零调用 + 明标 covered（同一动作不问两遍）。
    let calls1 = 0;
    const o1 = await gate({ sessionId: 'ses_q_dd1', spec: mkSpec, estimate: { gpuMs: 200 }, provider: 'fixture-p', runId: 'run-dd1',
      mainActions: ['出网', '第三方费用'], requestApproval: async () => { calls1++; return true; } });
    eq(o1.quotaAsk, true, '前置：配额必须确实 ask（否则判据空转）');
    eq(calls1, 0, '主票已含「第三方费用」⇒ 配额闸不得再弹第二道（去重）');
    eq(o1.quotaAskCoveredByMain, true, '去重必须明标 quotaAskCoveredByMain=true');

    // ② 主票未含「第三方费用」（voice 只「出网」）⇒ 照弹第二道恰一次（不许静默放行）。
    let calls2 = 0;
    const o2 = await gate({ sessionId: 'ses_q_dd2', spec: mkSpec, estimate: { gpuMs: 200 }, provider: 'fixture-p', runId: 'run-dd2',
      mainActions: ['出网'], requestApproval: async () => { calls2++; return true; } });
    eq(o2.quotaAsk, true, '第二道仍须 ask');
    eq(calls2, 1, '主票未含「第三方费用」⇒ 必须弹第二道（恰一次）');
    ok(o2.quotaAskCoveredByMain === undefined, '未覆盖时不得误标 covered');
    return { detail: '主票覆盖免第二道 / voice 未含照弹' };
  });
  return {};
}

// ── case: lease（M1-10 · 租约收两档 short/long，train 保留不实现）───────────
async function caseLease(h, ctx) {
  const { core, queue } = ctx;
  const count = statCounter(core);

  await h.test('枚举机检：LEASE_TIERS 三档（train 保留在词表里）+ 默认 TTL 表', async () => {
    deepEq([...LEASE_TIERS], ['short', 'long', 'train'], `词表必须三档（train 保留），实得 ${JSON.stringify(LEASE_TIERS)}`);
    eq(DEFAULT_TTL_MS.short, 600_000, 'short 必须 10min');
    eq(DEFAULT_TTL_MS.long, 1_800_000, 'long 必须 30min');
    eq(DEFAULT_TTL_MS.train, 3_600_000, 'train 必须 60min（保留档）');
    return { detail: `TTL short=${DEFAULT_TTL_MS.short} long=${DEFAULT_TTL_MS.long}` };
  });

  await h.test('选档：≤10min→short；>10min→long（不许 10min 租约跑长活）；没实测→保守 long；>2h→train', async () => {
    eq(chooseLeaseTier({ wallMs: 5 * 60_000 }), 'short', '5min 必须是 short');
    eq(chooseLeaseTier({ wallMs: 11 * 60_000 }), 'long', '11min 必须是 long（长活不得领 10min 租约）');
    eq(chooseLeaseTier({ durationMs: 30_000 }), 'long', '30s 素材按 60× 放大＝30min ⇒ long');
    eq(chooseLeaseTier({}), 'long', '没有任何实测 ⇒ 保守档 long，不许给短租约碰运气');
    eq(chooseLeaseTier({ wallMs: 3 * 3600_000 }), 'train', '>2h 选 train（形状保留）');
    eq(estimatedWorkMs({ durationMs: 30 }), 1800, 'durationMs 必须按 60× 放大');
    eq(estimatedWorkMs({}), null, '什么都没有 ⇒ null（不许编 0）');
    return { detail: 'short/long/train 分界 10min/2h' };
  });

  await h.test('领单：long 罩得住 15min 长活（TTL=30min 而非 10min）；short 领 15min 长活必须 BAD_SPEC', async () => {
    const okLease = acquireLease({ tier: 'long', holder: 'w1', now: T0, estWorkMs: 15 * 60_000 });
    eq(okLease.ttlMs, DEFAULT_TTL_MS.long, `long 档 TTL 必须 30min，实得 ${okLease.ttlMs}`);
    ok(okLease.ttlMs !== DEFAULT_TTL_MS.short, '长活领到的不得是 10min 短租约');
    const e = throwsCode(() => acquireLease({ tier: 'short', holder: 'w1', now: T0, estWorkMs: 15 * 60_000 }), 'BAD_SPEC',
      '10min 租约罩不住 15min 工作量必须拒（跨窗口不得沿用短租约跑长活）');
    match(`${e.message} ${(e.reasons || []).join(',')}`, /lease_too_short|罩不住/, '拒绝理由必须点名租约罩不住工作量');
    return { detail: 'long=30min 罩 15min；short 被拒' };
  });

  await h.test('train 档保留但**不实现**：领单必须 BAD_SPEC（tier_disabled），不许悄悄发一张', async () => {
    const e = throwsCode(() => acquireLease({ tier: 'train', holder: 'w1', now: T0 }), 'BAD_SPEC',
      'train 未实现，领单必须拒');
    match(`${e.message} ${(e.reasons || []).join(',')}`, /tier_disabled|未启用/, '必须点名"该档未启用"');
    return { detail: 'train ⇒ tier_disabled' };
  });

  await h.test('kernel 接线 grantLease：15min 长活经 core 领到 long（30min）并落 lease:<tier> 事件', async () => {
    const runId = 'mr-lease-long';
    await core.putRun({
      runId, owner: 'ses_lease', sessionId: 'ses_lease', turn: 1, provider: 'fixture', service: 'svc',
      endpoint: 'http://127.0.0.1:8188', idemKey: `idem-${runId}`, attempt: 1, dispatch: 'queued',
      externalId: null, state: 'submitted', refPaths: [], artifacts: [],
      usage: { gpuMs: null, vramMs: null, vramPeakMiB: null, queueWaitMs: null, source: { gpuMs: null, vramMs: null, vramPeakMiB: null, queueWaitMs: null } },
      createdAt: T0, updatedAt: T0,
    });
    const lease = await queue.grantLease({ runId, holder: 'w1', wallMs: 15 * 60_000 });
    eq(lease.tier, 'long', '15min 长活经 kernel 必须领到 long');
    eq(lease.ttlMs, 1_800_000, 'kernel 发出的 long 租约必须 30min');
    const stored = await core.getRun(runId);
    eq(stored.lease && stored.lease.tier, 'long', '租约必须真写进 run 行（不落盘＝重启就丢）');
    eq(await count((e) => e.kind === 'vram_grant' && e.rule === 'lease:long'), 1, '必须落 1 条 lease:long 事件');
    return { detail: `grantLease → ${lease.tier}/${lease.ttlMs}ms` };
  });

  await h.test('过期边界与续租：恰好 TTL 不算过期；过期不得原地续租；reclaim 只收到期的', async () => {
    const lease = acquireLease({ tier: 'short', holder: 'w1', now: T0 });
    eq(isLeaseExpired(lease, T0 + 600_000), false, '恰好 TTL 不得判过期（边界是 >，不是 ≥）');
    eq(isLeaseExpired(lease, T0 + 600_001), true, '过 1ms 必须判过期');
    const renewed = renewLease(lease, T0 + 1000);
    eq(renewed.renewAt, T0 + 1000, '未过期续租必须刷新 renewAt');
    const dead = { ...lease, renewAt: T0 };
    throwsCode(() => renewLease(dead, T0 + 600_001), 'BAD_SPEC', '过期租约原地续租必须拒');
    // 回收：喂一老一新两条 run（扫的对象非空），只收到期的那条
    const fresh = acquireLease({ tier: 'short', holder: 'w2', now: T0 + 600_000 });
    const out = reclaimExpired([
      { runId: 'r-expired', lease: dead },
      { runId: 'r-fresh', lease: fresh },
    ], T0 + 600_001);
    eq(out.length, 1, `两条 run 只该收到 1 条到期的，实收 ${out.length}`);
    eq(out[0].runId, 'r-expired', '收到的必须是到期那条');
    return { detail: '边界/续租/回收各就各位' };
  });
  return {};
}

const RUNNERS = { 'idem-ghost': caseIdemGhost, quota: caseQuota, lease: caseLease };

async function main() {
  const argv = parseArgs(process.argv.slice(2));
  const c = argv.case;
  if (!c) return usage(`必须 --case <${CASES.join('|')}>`);
  if (!CASES.includes(c)) return usage(`未知 --case：${c}`);
  const h = createHarness({ script: 'm1_quota_lease.mjs', caseName: c, argv });
  const home = makeHome(`m1-quota-lease-${c}`);
  try {
    const ctx = await boot({ home, argv, h });
    return h.finish(await RUNNERS[c](h, ctx));
  } finally {
    home.cleanup();
  }
}

const code = await runMain('m1_quota_lease.mjs', process.argv.slice(2).find((a, i, arr) => arr[i - 1] === '--case'), main, { args: process.argv.slice(2) });
process.exit(code);
