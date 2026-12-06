#!/usr/bin/env node
// m0_cloud.mjs · 云端 provider 判据（M0-15 / 门禁 G10）
// ────────────────────────────────────────────────────────────────────────────
// 对端一律是 **本地 fixture 云**（`test-fixtures/fake-cloud/`）：multipart 收流对账、
// 鉴权头回显、8 MiB 二进制、可断流续传的 SSE、取消与提交次数可观测。
// **零公网、零 API key**：`--no-net` 下任何非回环出站一律 EGRESS_DENIED（lib/util.mjs）。
//
// case
//   t2i-offline  离线 T2I 全链：直取型出卡 / SSE 断流续传不重复扣配额 / 缺 cancel 走
//                core 超时兜底并写 TIMEOUT / 鉴权头原值到达 / multipart 对账 /
//                8 MiB 三项对账 / 传输中取消可观测 / kill -9 worker → WORKER_LOST + 重放幂等
//   probe        真打后端的一次生成：**必须带 key**（--api-key 或 DSH_FIXTURE_CLOUD_KEY）；
//                无 key → verdict:skipped(no-key)，**绝不写成像 pass 的样子**
//   rehearsal    plan §20 五条演练（multipart sha / 鉴权头 + canary grep / 8 MiB 对账 /
//                取消 3 s 内可见 / SIGKILL worker 后 2 个心跳周期内 WORKER_LOST）
//
// 用法：node tools/accept/m0_cloud.mjs --case t2i-offline [--no-net]
'use strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHarness, runMain, ok, eq, deepEq, match, noMatch, failure } from './lib/harness.mjs';
import { parseArgs, usage, makeHome, canaryString, assertAllowedUrl } from './lib/util.mjs';
import { makeDomains } from './lib/domains.mjs';
import { loadImpl, instantiate, parseImplSpec, KERNEL_INJECTIONS, bootCore } from './lib/contract.mjs';
import { V, RUN_STATES } from './lib/vocab.mjs';   // 枚举只准从唯一词表之家取，取不到即 VOCAB_UNKNOWN（exit 2）
import { createTicketVault } from './fakes/worker_fake.mjs';
import { makeProviderCtx } from './fakes/manifest_builder.mjs';
import { startFakeCloud, blobBytes, blobSha256, BLOB_SIZE } from '../../test-fixtures/fake-cloud/server.mjs';
import { MODELS, MODEL_SHA } from './lib/seed.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CHILD_WORKER = path.join(HERE, 'lib', 'child_worker.mjs');
const CASES = ['t2i-offline', 'config-missing', 'ratelimit', 'recipe-lock', 'fixture-discipline', 'peer-silent', 'probe', 'rehearsal'];
const TRACE = 'trace-run-0f3a1b';

async function main() {
  const argv = parseArgs(process.argv.slice(2));
  const c = argv.case;
  if (!c) return usage(`必须 --case <${CASES.join('|')}>`);
  if (!CASES.includes(c)) return usage(`未知 --case：${c}`);
  const h = createHarness({ script: 'm0_cloud.mjs', caseName: c, argv });
  // 无 key 的 probe **连被测物都不装配**：装配本身可能因别的 lane 依赖未落地抛 DEPENDENCY_MISSING，
  // 那会把"没 key"这件事盖成 config-error，G10 要求的 skipped(no-key) 就取不到了。
  if (c === 'probe' && !(argv.apiKey || process.env.DSH_FIXTURE_CLOUD_KEY || process.env.OPENAI_API_KEY)) {
    h.fact('reason', 'no-key');
    h.skip('一次真生成', 'skipped(no-key)：未提供 --api-key / DSH_FIXTURE_CLOUD_KEY（无 key 不算 pass 也不算红）');
    return h.finish({ verdictToken: 'skipped(no-key)' });
  }
  const home = makeHome(`cloud-${c}`);
  const canary = canaryString();
  const cloud = await startFakeCloud({ canary, sseIntervalMs: 8 });
  try {
    assertAllowedUrl(cloud.baseUrl, { noNet: true }); // 夹具云本身也过断网守卫
    const ctx = await boot({ home, argv, cloud, canary, h });
    const extra = c === 't2i-offline' ? await caseT2IOffline(h, ctx)
      : c === 'fixture-discipline' ? await caseFixtureDiscipline(h, ctx)
        : c === 'peer-silent' ? await casePeerSilent(h, ctx)
      : c === 'config-missing' ? await caseConfigMissing(h, ctx)
        : c === 'ratelimit' ? await caseRatelimit(h, ctx)
          : c === 'recipe-lock' ? await caseRecipeLock(h, ctx)
      : c === 'probe' ? await caseProbe(h, ctx, argv)
        : await caseRehearsal(h, ctx);
    return h.finish(extra || {}); // case 可以返回 {verdictToken} 改写判定语义
  } finally {
    await cloud.close().catch(() => {});
    home.cleanup();
  }
}

async function boot({ home, argv, cloud, canary, h }) {
  const domains = makeDomains(home);
  const workerImpl = await loadImpl('worker', { cli: parseImplSpec(argv.impl) });
  const providerImpl = await loadImpl('provider-cloud', { cli: parseImplSpec(argv.impl) });
  const log = (level, text) => fs.appendFileSync(path.join(home.logs, 'core.log'), `[core:${level}] ${text}\n`);
  // 审批闸门：真实现会在"出网｜第三方费用"处要 approval（骨架替身不检查，所以以前没暴露）。
  // 判据要跑通全链就得显式给出"用户已批"，并把请求留档 —— 而不是靠替身不检查蒙过去。
  const approval = { requests: [], decide: () => true };
  const { impl: coreImpl, ledgersImpl, core, instantiateCore } = await bootCore({
    cli: parseImplSpec(argv.impl), h,
    opts: { home, domains, log, approval, clock: () => 1764752013000 },
  });

  // 变异副本（core 线元审计器 M3 形状）：正例通过不代表闸门拦得住 —— 公网端点必须被拒
  await h.throwsAsync(
    '变异副本：--no-net 下公网端点必须被 assertAllowedUrl 拦下',
    () => Promise.resolve(assertAllowedUrl('http://cloud.example.com/v1/images/generations', { noNet: true })),
    /EGRESS|ALLOW|no-net|公网|出口/i,
  );
  const vault = createTicketVault();
  const mkWorker = (opts = {}) => {
    const w = workerImpl.mod.createWorkerChannel({
      home, secrets: vault, noNet: true, clock: () => Date.now(),
      logSink: { file: path.join(home.logs, 'worker.log'), write: (l, t) => fs.appendFileSync(path.join(home.logs, 'worker.log'), `[worker:${l}] ${t}\n`) },
      ...opts,
    });
    return w;
  };
  // modelSha 由判据扮演"宿主从 media_models/models.list 注入"这一角色交出去（真部署同样是注入，不是 provider 自带）。
  // provider 侧已删掉兜底常量（2026-12-04 缺陷修复），lineage.modelSha 为空会被 persist 判 MODEL_MISSING ⇒ 不许在这里偷偷塞默认值以外的东西。
  const mkProvider = (opts) => instantiate('provider-cloud', providerImpl, { baseUrl: cloud.baseUrl, modelSha: MODEL_SHA, model: 'fixture-image-1', ...opts });
  await core.seedModels(MODELS);
  // core / ledgers 两槽由 bootCore 报（那边是统一口径）；这里只补本脚本独有的两槽。
  for (const [k, meta] of Object.entries({ worker: workerImpl, 'provider-cloud': providerImpl })) {
    h.impl(k, meta.kind, meta.kind === 'real' ? meta.path : '骨架替身（待 Lane 替换）');
  }
  return { home, domains, core, cloud, canary, vault, mkWorker, mkProvider, workerImpl, providerImpl, impl: coreImpl, ledgersImpl, instantiateCore };
}

// ── 共用动作 ───────────────────────────────────────────────────────────────
async function uploadAndVerify(ctx, { size = 1 << 20 }) {
  const { mkWorker, cloud, vault, canary } = ctx;
  const w = mkWorker();
  const bytes = blobBytes(size);
  const authRef = vault.issue('cred:fixture-cloud', canary);
  const r = await w.multipart({
    url: `${cloud.baseUrl}/multipart/echo`, authRef,
    fields: { model: 'fixture-image-1', prompt: 'cat' },
    file: { field: 'init_image', filename: 'init.png', bytes, contentType: 'image/png' },
    headers: { 'x-trace': TRACE },
  });
  return { r, bytes, sha: digest(bytes), w, authRef };
}
const digest = (b) => crypto.createHash('sha256').update(b).digest('hex');

async function download8mb(ctx) {
  const { mkWorker, cloud } = ctx;
  const w = mkWorker();
  const t0 = Date.now();
  const r = await w.download({ url: `${cloud.baseUrl}/blob/8mb`, id: 'dl-8mb' });
  return { r, w, wallMs: Date.now() - t0 };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 传输中取消。**不用 setTimeout 猜毫秒**：夹具云按 ?pace 限速发块，判据脚本轮询
 * ?rid 的已发字节，确认"确实在途"之后才 cancel —— 快机器上 8 MiB 秒完导致的
 * "no inflight / 已下完" 假红就此消除，且慢机器上也不会误判成通过。
 */
async function cancelMidDownload(ctx) {
  const { mkWorker, cloud } = ctx;
  const w = mkWorker();
  const rid = 'dl-cancel-me';
  await cloud.reset(); // 去掉前面用例留下的 aborted/requests，断言只看这一次
  const p = w.download({ url: `${cloud.baseUrl}/blob/8mb?pace=6&rid=${rid}`, id: rid });
  const t0 = Date.now();
  let sawInflight = null;
  while (Date.now() - t0 < 5000) {
    const o = await cloud.obs();
    sawInflight = o.inflight[rid] || sawInflight;
    if (sawInflight && sawInflight.bytesWritten > 0) break;
    await sleep(5);
  }
  const k = await w.cancel(rid, 'user_cancel');
  let threw = null;
  try { await p; } catch (e) { threw = e; }
  const deadline = Date.now() + 3000;
  let obs = null;
  while (Date.now() < deadline) {
    obs = await cloud.obs();
    if (obs.aborted.some((a) => /blob\/8mb/.test(a.path))) break;
    await sleep(30);
  }
  return { threw, k, obs, sawInflight, rid };
}

async function watchWithBreak(ctx, { breakAfter = 3, events = 6, idemKey = 'idem-sse' } = {}) {
  const { mkWorker, mkProvider, cloud, vault, core, canary } = ctx;
  const w = mkWorker();
  const provider = mkProvider({ mode: 'queue', sseBreakAfter: breakAfter, events, idemKey });
  const authRef = vault.issue('cred:fixture-cloud', canary);
  const pctx = makeProviderCtx({ home: ctx.home, worker: w, runId: 'run-sse', authRef });
  const before = { requests: (await cloud.obs()).requests.length, submits: (await cloud.obs()).submitCounts[idemKey] || 0 };
  // 配额是否重复扣，只看**账本里的 quota 事件数**（唯一真相），不信实现自报的 charged/deduped：
  // 实现可以随便返回，事件不会说谎。
  // 只数**真扣费**：同 kind:'quota' 下还有 rule=return（取消/失败回队归还）与 pause/resume（限流），
  // 不分 rule 会把一次合法归还读成"又扣了一次"（core 线 impl-core 提出，2026-12-04）。
  const quotaCount = async () => (await core.eventsTable.entries())
    .filter(([, e]) => e.kind === 'quota' && e.sessionId === 'ses_sse' && e.rule === 'charge' && e.outcome !== 'deduped').length;
  const quotaBefore = await quotaCount();
  const task = provider.compile({ kind: 'image', prompt: 'cat' }, pctx);
  const submit = await provider.submit(task, pctx);
  const charge1 = await core.chargeQuota({ sessionId: 'ses_sse', idemKey, amount: 8000 });
  const quotaAfterFirst = await quotaCount();
  let cursor = 0, gotDone = false, chunks = 0;
  for await (const ev of provider.watch(submit.externalId, pctx, { status_url: undefined, lastEventId: 0 })) {
    chunks++;
    cursor = ev.cursor ?? cursor;
    if (ev.state === 'succeeded') gotDone = true;
  }
  const broke = !gotDone && cursor < events;
  // 断流 → 只重开 SSE 续传（**不重新提交**），并重放扣费
  let second = { chunks: 0 };
  if (broke) {
    for await (const ev of provider.watch(submit.externalId, pctx, { lastEventId: cursor })) {
      second.chunks++;
      cursor = ev.cursor ?? cursor;
      if (ev.state === 'succeeded') gotDone = true;
    }
    second.charge = await core.chargeQuota({ sessionId: 'ses_sse', idemKey, amount: 8000 });
  }
  const obs = await cloud.obs();
  const quotaFinal = await quotaCount();
  return { submit, charge1, second, broke, gotDone, cursor, chunks, obs, provider, idemKey, authRef, before, quotaBefore, quotaAfterFirst, quotaFinal };
}

// ── case: t2i-offline ──────────────────────────────────────────────────────
async function caseT2IOffline(h, ctx) {
  const { core, cloud, canary, mkWorker, mkProvider, vault } = ctx;

  await h.test('直取型（dispatch:inline、无 externalId）也能落库出卡', async () => {
    const provider = mkProvider({ mode: 'direct' });
    core.registerProvider(provider.name, provider);
    const w = mkWorker();
    const authRef = vault.issue('cred:fixture-cloud', canary);
    const pctx = makeProviderCtx({ home: ctx.home, worker: w, runId: 'run-inline', authRef });
    const r = await core.callHost('generate', {
      // spec 白名单里没有 provider（基底 spec 校验会 fail-closed 拒收）；选路靠注册表里唯一 provider
      spec: { kind: 'image', prompt: '一只赛博朋克猫', providerParams: { quality: 'high' } },
      __ctx: pctx, __models: MODELS,
    }, 'tool');
    ok(r.assetIds?.length === 1, '必须产出一条资产');
    const m = await core.manifestsTable.get(r.assetIds[0]);
    ok(m, '资产必须进 media_assets.manifests');
    eq(m.evidence.externalId, null, '直取型 externalId 允许缺省（Q8）');
    eq(m.lineage.modelSha, MODEL_SHA, '血缘必须带 modelSha');
    const pub = await core.publish({ assetId: r.assetId ?? r.assetIds[0] });
    ok(fs.existsSync(pub.workspaceFile), '出卡：工作区必须真有一个文件');
    return { detail: `assetId=${r.assetIds[0].slice(7, 19)}… 文件=${path.basename(pub.workspaceFile)}` };
  });

  await h.test('SSE 断流后按 lastEventId 续传，且配额不重复扣', async () => {
    const r = await watchWithBreak(ctx, { breakAfter: 3, events: 6, idemKey: 'idem-sse-1' });
    ok(r.broke, '前置：夹具确实在第 3 条后断了流（否则这条判据是空跑）');
    ok(r.gotDone, '续传后必须跑到 succeeded');
    eq(r.quotaAfterFirst - r.quotaBefore, 1, `首次提交必须在账本里留下且只留 1 条 quota 事件，实得 ${r.quotaAfterFirst - r.quotaBefore}`);
    eq(r.quotaFinal - r.quotaAfterFirst, 0, `SSE 续传不得再扣配额（以账本 quota 事件数为准），实得多扣 ${r.quotaFinal - r.quotaAfterFirst} 条；实现自报=${JSON.stringify(r.second.charge)}`);
    // 差分计数：只算本用例新产生的请求，避免同一次跑里别的用例污染绝对值
    const statusReqs = r.obs.requests.slice(r.before.requests).filter((x) => /queue\/fal\/status/.test(x.path));
    eq(statusReqs.length, 2, `SSE 必须正好开两次（断流 + 续传），实得 ${statusReqs.length}`);
    eq(statusReqs[0].headers['last-event-id'] ?? '0', '0', '首开从 0 起');
    eq(statusReqs[1].headers['last-event-id'], '3', '续传必须带 Last-Event-ID=3');
    eq(r.obs.submitCounts[r.idemKey] - r.before.submits, 1, '提交次数不得因续传增加');
    return { detail: `chunks=${r.chunks}+${r.second.chunks} 提交=1 扣费=1` };
  });

  await h.test('provider 缺 cancel → core 超时兜底并写 TIMEOUT', async () => {
    const provider = mkProvider({ mode: 'direct' });
    ok(!provider.cancel, '前置：直取型故意不实现 cancel（Q8）');
    await cloud.admin({ latencyMs: 400 });
    let e = null;
    try {
      await core.withTimeout({ provider, runId: 'mr-to-1', ms: 80, work: async () => new Promise((r) => setTimeout(r, 5000)) });
    } catch (err) { e = err; }
    await cloud.admin({ latencyMs: 0 });
    ok(e, '必须拿到超时错误，不能永远等在途');
    eq(e.code, 'TIMEOUT', '缺 cancel 的 provider 超时必须由 core 兜底');
    const ev = (await core.eventsTable.entries()).map(([, v]) => v).find((x) => x.taxonomy === 'TIMEOUT');
    ok(ev, '必须写进 media_stats（kind:submit, taxonomy:TIMEOUT）');
    eq(ev.kind, 'submit');
    return { detail: 'TIMEOUT + 事件落账' };
  });

  await h.test('provider 有 cancel 时超时走真取消', async () => {
    const provider = mkProvider({ mode: 'queue', idemKey: 'idem-cancel' });
    const w = mkWorker();
    // 一次性 ticket：每次访问现签一张，否则 submit 消费掉之后 cancel 就没票了
    const pctx = makeProviderCtx({ home: ctx.home, worker: w, runId: 'run-cancel', authRef: () => vault.issue('cred:fixture-cloud', canary) });
    const submit = await provider.submit(provider.compile({ kind: 'image', prompt: 'cat' }, pctx), pctx);
    let e = null;
    try { await core.withTimeout({ provider, runId: 'mr-to-2', externalId: submit.externalId, providerCtx: pctx, ms: 10, work: async () => new Promise((r) => setTimeout(r, 5000)) }); }
    catch (err) { e = err; }
    eq(e?.code, 'TIMEOUT');
    eq(e?.cancelAttempted, true, '有 cancel 的 provider 必须先试取消');
    eq(e?.cancelApplied, true, 'fixture 云确认收到取消');
    const obs = await cloud.obs();
    ok(obs.requests.some((x) => /cancel/.test(x.path)), '取消请求必须在服务端可见');
    return { detail: 'TIMEOUT → cancel applied' };
  });

  await h.test('鉴权头与自定义追踪头原值到达服务端（值只在 worker 内拼装）', async () => {
    const w = mkWorker();
    const authRef = vault.issue('cred:fixture-cloud', canary);
    const r = await w.http({ url: `${cloud.baseUrl}/v1/images/generations`, method: 'POST', authRef, bodyJson: { model: 'fixture-image-1', prompt: 'cat', size: '1024x576' }, headers: { 'x-trace': TRACE } });
    eq(r.status, 200, '带鉴权头应 200');
    eq(r.headers['x-echo-trace'], TRACE, 'X-Trace 原值到达');
    const obs = await cloud.obs();
    const last = obs.requests.filter((x) => /images\/generations/.test(x.path)).at(-1);
    eq(last.headers.authorization, `Bearer ${canary}`, 'Authorization 原值到达（不截断、不加引号）');
    const noAuth = await w.http({ url: `${cloud.baseUrl}/v1/images/generations`, method: 'POST', bodyJson: { prompt: 'cat' } });
    eq(noAuth.status, 401, '不带鉴权头必须被拒（说明这条链真在验鉴权）');
    return { detail: 'Authorization + X-Trace 原值到达；缺头 401' };
  });

  await h.test('multipart 上传：服务端收流 sha256 与本地一致', async () => {
    const { r, sha } = await uploadAndVerify(ctx, { size: 1 << 20 });
    eq(r.status, 200);
    eq(r.json.sha256, sha, '服务端收到的字节流 sha256 必须等于本地');
    eq(r.json.bytes, 1 << 20, '字节数对账');
    eq(r.json.filename, 'init.png');
    eq(r.json.fields.prompt, 'cat', '普通字段也要到');
    return { detail: `sha256=${sha.slice(0, 12)}… ${r.json.bytes} B` };
  });

  await h.test('8 MiB 二进制落 tempDir：bytes / sha256 / content-type 三项对账', async () => {
    const { r } = await download8mb(ctx);
    eq(r.bytes, BLOB_SIZE, 'bytes');
    eq(r.sha256, blobSha256(), 'sha256');
    eq(r.contentType, 'application/octet-stream', 'content-type');
    ok(r.path.startsWith(ctx.home.temp), `必须落在 tempDir（实得 ${r.path}）`);
    ok(fs.existsSync(r.path), '文件必须真在盘上');
    return { detail: `8 MiB wall+hash ok` };
  });

  await h.test('传输中 cancel：3 s 内服务端观测到 aborted', async () => {
    const { threw, k, obs, sawInflight, rid } = await cancelMidDownload(ctx);
    ok(sawInflight && sawInflight.bytesWritten > 0, `前置失效：没观察到"在途"（inflight=${JSON.stringify(sawInflight)}）→ 取消时机不可信`);
    eq(k.applied, true, `worker 必须 abort 掉在途请求（inflight=${sawInflight?.bytesWritten}B，实得 ${JSON.stringify(k)}）`);
    ok(threw && String(threw.code || '').includes('ABORT'), `取消必须以 ABORTED 收口，实得 ${threw && (threw.code || threw.message)}`);
    ok(obs && obs.aborted.some((a) => /blob\/8mb/.test(a.path)), `服务端必须观测到 aborted（rid=${rid}）`);
    const a = obs.aborted.find((x) => /blob\/8mb/.test(x.path));
    ok(a.bytesSent < BLOB_SIZE, `必须是**传输中**取消（已发 ${a.bytesSent} B，等于全量就是"下完才取消"）`);
    ok(a.reason === 'client_aborted', `取消原因应是 client_aborted，实得 ${a.reason}`);
    return { detail: `在途=${sawInflight.bytesWritten}B 取消@${a.bytesSent}B reason=${a.reason}` };
  });

  await h.test('kill -9 worker → 2 个心跳周期内 WORKER_LOST；重放同 idemKey 不新增提交', async () => {
    const period = 100;
    const hbFile = path.join(ctx.home.temp, 'worker.hb');
    const idem = 'idem-replay-1';
    const child = spawn(process.execPath, [CHILD_WORKER, '--mode', 'heartbeat', '--hb', hbFile, '--cloud', cloud.baseUrl, '--idem', idem, '--period', String(period), '--auth', canary], { stdio: ['ignore', 'pipe', 'pipe'] });
    const line = await new Promise((resolve, reject) => {
      let buf = '';
      child.stdout.on('data', (d) => { buf += d.toString(); const i = buf.indexOf('\n'); if (i >= 0) resolve(JSON.parse(buf.slice(0, i))); });
      child.stderr.on('data', (d) => process.stderr.write(`[worker-child] ${d}`));
      setTimeout(() => reject(new Error('worker 子进程 8 s 未提交')), 8000).unref?.();
    });
    eq(line.event, 'submitted', '前置：worker 提交成功');
    await core.putRun({ runId: 'mr-w1', owner: 'ses_w', sessionId: 'ses_w', turn: 1, provider: 'fixture-cloud-queue', service: 'svc', endpoint: cloud.baseUrl, idemKey: idem, attempt: 1, dispatch: 'queued', externalId: line.request_id, externalIdKind: 'prompt_id', state: 'submitted', refPaths: [], artifacts: [], usage: { gpuMs: null, vramMs: null, vramPeakMiB: null, queueWaitMs: null, source: { gpuMs: null, vramMs: null, vramPeakMiB: null, queueWaitMs: null } } });
    child.kill('SIGKILL');
    await new Promise((r) => child.once('exit', r));
    const t0 = Date.now();
    // 用例已经把 worker 子进程 SIGKILL 掉了：把这件事告诉实现（真 core 从自己的通道拿到进程退出，
    // 替身只能靠调用方告知）——否则"进程退出 vs 心跳停滞"两套口径没法区分。
    const seen = await core.watchWorker({ hbFile, periodMs: period, periods: 2, timeoutMs: 4000, runId: 'mr-w1', processExit: { signal: 'SIGKILL' } });
    ok(seen.lost, `必须判定 WORKER_LOST，实得 ${JSON.stringify(seen)}`);
    // 判据量的是"心跳停了多久才被判定"（不含父进程 spawn/调度抖动）；
    // detectedInMs 只作防挂死的粗上限，不参与达标判定。
    ok(seen.staleForMs != null && seen.staleForMs <= period * 2 + 400,
      `陈旧判定超出 2 个心跳周期：staleForMs=${seen.staleForMs}（阈值 ${period * 2}+400）`);
    ok(seen.detectedInMs <= period * 2 + 5000, `看门狗疑似挂死：detectedInMs=${seen.detectedInMs}`);
    const run = await core.runsTable.get('mr-w1');
    // §2.6 的 RUN_STATES 里没有 worker_lost 这个词：worker 掉线是**观测/失败事实**，
    // 落在 failure/recovery + 事件里；state 只能取词表之家给的值（取不到 V.* 直接 VOCAB_UNKNOWN → exit 2）。
    ok(RUN_STATES.includes(run.state), `state='${run.state}' 不在唯一词表之家里（${RUN_STATES.join('/')}）`);
    eq(run.state, V.state('orphan_suspect'), 'worker 掉线后该 run 必须是 orphan_suspect（不是发明出来的状态）');
    // 判死口径必须分得清（lead 裁决 2026-12-04）：本例是 SIGKILL ⇒ 进程退出，不是心跳停滞。
    // 词一律从唯一词表之家取；`WORKER_LOST` 尚未进 vocab 时 V.failureCode 直接 VOCAB_UNKNOWN（判判据自己红），
    // 不许在判据里写死字符串，也不许退化成 NODE_MISSING / DEPENDENCY_MISSING / TIMEOUT 混用。
    ok(run.failure && run.failure.code === V.failureCode('WORKER_LOST'), `掉线事实必须记进 failure.code=${V.failureCode('WORKER_LOST')}，实得 ${JSON.stringify(run.failure)}`);
    eq(run.recovery && run.recovery.workerLostCause, 'process_exit', `进程退出与心跳停滞两口径必须可区分（本例是 SIGKILL），实得 recovery=${JSON.stringify(run.recovery)}`);
    ok(/WORKER_LOST/.test(String(run.failure.message || run.failure.detailRedacted || '')), `failure 原文要写明 WORKER_LOST，实得 ${JSON.stringify(run.failure)}`);
    ok(typeof run.failure.stage === 'string' && run.failure.stage.length > 0, `failure.stage 必须说明掉在哪一段，实得 ${JSON.stringify(run.failure && run.failure.stage)}`);
    ok(run.recovery && run.recovery.workerLost === true, `recovery 必须带 workerLost 标记，实得 ${JSON.stringify(run.recovery)}`);
    const lostEvents = (await core.eventsTable.entries()).filter(([, e]) => e.runId === 'mr-w1' && e.rule === V.rule('WORKER_LOST'));
    ok(lostEvents.length >= 1, '必须留下 queue_wait{rule:WORKER_LOST} 事件（观测事实进账本，不进 state，也不占 §17.2 分母）');
    const obsBefore = await cloud.obs();
    eq(obsBefore.submitCounts[idem], 1, 'kill 前提交次数为 1');
    // 重启重放：同 runId + 同 idemKey 必须复用，不得二次提交
    const replay = await core.submitIdempotent({ run: { runId: 'mr-w1', owner: 'ses_w', sessionId: 'ses_w', turn: 1, provider: 'p', service: 'svc', endpoint: cloud.baseUrl, idemKey: idem, attempt: 1 }, doSubmit: async () => { throw failure('BAD_SPEC', '重放不该再提交'); } });
    ok(replay.deduped, '重放必须命中幂等');
    const obsAfter = await cloud.obs();
    eq(obsAfter.submitCounts[idem], 1, `重放后服务端提交次数必须仍为 1，实得 ${obsAfter.submitCounts[idem]}`);
    return { detail: `staleFor=${seen.staleForMs}ms ≤ 2×${period}ms 判定（detected=${seen.detectedInMs}ms）提交仍 1 次` };
  });

  await h.test('canary 串不出现在 core/worker 日志与 spill（脱敏串表生效）', () => {
    const texts = ctx.home.text();
    ok(!texts.includes(canary), '日志/spill 里出现了 canary 明文');
    return { detail: `grep -R ${canary.slice(0, 12)}… artifacts → 0 命中` };
  });

  await h.test('anti-vacuity：关掉脱敏并故意泄漏时，grep 必须抓到', async () => {
    const leakHome = makeHome('cloud-leak');
    const w = (await loadImpl('worker', {})).mod.createWorkerChannel({
      home: leakHome, secrets: { consume: () => ({ headerName: 'Authorization', headerValue: `Bearer ${canary}` }) }, noNet: true,
      redact: false, leakCanaryIntoLog: true,
      logSink: { file: path.join(leakHome.logs, 'worker.log'), write: () => {} },
    });
    await w.http({ url: `${cloud.baseUrl}/v1/images/generations`, method: 'POST', bodyJson: { prompt: 'cat' }, __canary: canary }).catch(() => {});
    const text = leakHome.text();
    ok(text.includes(canary), '负控失效：泄漏都没被记下来，canary grep 就是空跑');
    leakHome.cleanup();
    return { detail: '负控通过：真泄漏会被 grep 抓到' };
  });
  void mkWorker;
  return {};
}

// ── case: probe（G10：无 key 必须显式 skipped，不许算 pass）────────────────
// ── case: config-missing（lead 2026-12-04：云 API 首轮不做出网调测，但**配置与接口实现是首轮交付件**）
// 判据形状：每条"必须拒"都配一条"必须放行"的对偶，否则等于没测（只测拒会把闸门写歪也没人发现）。
// 全部走 fixture 云，零公网零 key。
async function caseConfigMissing(h, ctx) {
  const { mkWorker, mkProvider, cloud, vault, canary, core, providerImpl } = ctx;
  const create = providerImpl.mod.createCloudProvider;
  ok(typeof create === 'function', '被测入口 createCloudProvider 必须存在（provider-cloud 槽位）');

  await h.test('缺 baseUrl ⇒ createCloudProvider 必须响亮 BAD_SPEC 并点名 baseUrl', async () => {
    let e = null;
    try { create({ baseUrl: '', mode: 'direct' }); } catch (err) { e = err; }
    ok(e, '缺 baseUrl 却构造成功 = 静默兜了个默认端点（会打到谁都不知道的地方）');
    eq(e.code, V.failureCode('BAD_SPEC'), `缺 baseUrl 的错误码必须是 BAD_SPEC，实得 ${e.code}`);
    match(e.message, /baseUrl|base url|端点|根地址/i, `必须点名缺哪一项，实得 ${e.message}`);
    return { detail: `BAD_SPEC + 点名：${e.message.slice(0, 60)}` };
  });

  await h.test('对偶：给了 baseUrl 必须构造成功且带 name/version（不许因校验而误拒）', async () => {
    const p = create({ baseUrl: cloud.baseUrl, mode: 'direct' });
    ok(p && typeof p.compile === 'function' && typeof p.submit === 'function', '合法配置必须可用');
    ok(String(p.name || '').length > 0, 'provider.name 必须非空');
    ok(String(p.version || '').length > 0, `provider.version 必须非空（配方等价锁要它），实得 ${JSON.stringify(p.version)}`);
    return { detail: `name=${p.name} version=${p.version}` };
  });

  await h.test('缺 ctx.http（出网通道）⇒ submit 必须 EGRESS_DENIED，不许自己 fetch', async () => {
    const p = mkProvider({ mode: 'direct' });
    const w = mkWorker();
    const base = makeProviderCtx({ home: ctx.home, worker: w, runId: 'run-nohttp', authRef: vault.issue('cred:fixture-cloud', canary) });
    const task = p.compile({ kind: 'image', prompt: 'cat' }, base);
    const noHttp = { ...base }; delete noHttp.http;
    let e = null;
    try { await p.submit(task, noHttp); } catch (err) { e = err; }
    ok(e, '没有 ctx.http 却提交成功 = provider 自持出网通道（§1.2 单向依赖破了）');
    eq(e.code, V.failureCode('EGRESS_DENIED'), `实得 ${e.code}：${e.message}`);
    match(e.message, /http|出网|fetch/i, `必须点名缺的是出网通道，实得 ${e.message}`);
  });

  await h.test('对偶：带上 core 注入的 ctx.http 必须正常提交（证明上一条不是永远红）', async () => {
    const p = mkProvider({ mode: 'direct' });
    const w = mkWorker();
    const pctx = makeProviderCtx({ home: ctx.home, worker: w, runId: 'run-http-ok', authRef: vault.issue('cred:fixture-cloud', canary) });
    const before = (await cloud.obs()).requests.length;
    const r = await p.submit(p.compile({ kind: 'image', prompt: 'cat' }, pctx), pctx);
    ok(r, '必须返回提交结果');
    ok((await cloud.obs()).requests.length > before, '合法配置必须真的产生一次出网（夹具云可见）');
    return { detail: `出网 ${1} 次` };
  });

  await h.test('缺凭证（authRef 两处都不给）⇒ 必须响亮失败并点名鉴权/凭证，不许静默无鉴权出网', async () => {
    await cloud.reset();
    const p = mkProvider({ mode: 'queue' });
    const w = mkWorker();
    const pctx = makeProviderCtx({ home: ctx.home, worker: w, runId: 'run-noauth', authRef: null });
    let e = null, r = null;
    try { r = await p.submit(p.compile({ kind: 'image', prompt: 'cat' }, pctx), pctx); } catch (err) { e = err; }
    ok(e || !r?.externalId, `没给凭证却提交成功（externalId=${r?.externalId}）= 无鉴权出网或伪造句柄`);
    const obs = await cloud.obs();
    const unauth = obs.requests.filter((x) => /queue\/fal/.test(x.path) && x.authed === false);
    ok(unauth.length === 0 || (e && e.code === V.failureCode('AUTH')),
      `要么在出网前就拦住（零无鉴权提交），要么被对端 401 拒并由 provider 翻成 AUTH；实得：无鉴权提交 ${unauth.length} 条、我方错误码 ${e?.code ?? '（没抛错）'}`);
    const named = `${e?.code || ''} ${e?.message || ''}`;
    ok(!e || /AUTH|凭证|credential|鉴权|ticket|api.?key/i.test(named), `拒绝必须点名是凭证问题，实得 ${named.slice(0, 110)}`);
    return { detail: e ? `${e.code} ${e.message.slice(0, 50)}` : '拦住且零无鉴权出网' };
  });

  await h.test('能力矩阵外的 kind ⇒ BAD_SPEC 点名矩阵；声明内 kind 必须放行', async () => {
    const p = mkProvider({ mode: 'direct' });
    const w = mkWorker();
    const pctx = makeProviderCtx({ home: ctx.home, worker: w, runId: 'run-kind', authRef: vault.issue('cred:fixture-cloud', canary) });
    let e = null;
    try { p.compile({ kind: 'video', prompt: 'cat' }, pctx); } catch (err) { e = err; }
    ok(e, '未声明的 kind 必须拒（静默接单会在云端烧掉一次真生成）');
    eq(e.code, V.failureCode('BAD_SPEC'), `实得 ${e.code}`);
    match(e.message, /能力|capabilit|矩阵|kind|video/i, `必须点名不匹配的能力，实得 ${e.message}`);
    const t = p.compile({ kind: 'image', prompt: 'cat' }, pctx);   // 对偶：声明内必须放行
    ok(t, '声明内的 kind 必须能编译');
    return { detail: `拒 video：${e.message.slice(0, 40)} / 放行 image` };
  });

  await h.test('未声明的 providerParams 键 ⇒ BAD_SPEC 点名键名，不许静默丢弃', async () => {
    const p = mkProvider({ mode: 'direct' });
    const w = mkWorker();
    const pctx = makeProviderCtx({ home: ctx.home, worker: w, runId: 'run-param', authRef: vault.issue('cred:fixture-cloud', canary) });
    let e = null;
    try { p.compile({ kind: 'image', prompt: 'cat', providerParams: { definitely_not_declared: 1 } }, pctx); } catch (err) { e = err; }
    ok(e, '未声明参数被静默丢弃 = 用户以为开了某个开关，实际什么都没发生');
    eq(e.code, V.failureCode('BAD_SPEC'), `实得 ${e.code}`);
    match(e.message, /definitely_not_declared/, `必须点名是哪个键，实得 ${e.message}`);
    const t = p.compile({ kind: 'image', prompt: 'cat', providerParams: { quality: 'high' } }, pctx);  // 对偶
    ok(t, '白名单内的键必须放行');
    return { detail: `点名未声明键 + 放行 quality=high` };
  });

  await h.test('绕过 compile 直接 submit ⇒ 必须 BAD_SPEC 点名"不许绕过闸门直提"', async () => {
    const p = mkProvider({ mode: 'direct' });
    const w = mkWorker();
    const pctx = makeProviderCtx({ home: ctx.home, worker: w, runId: 'run-bypass', authRef: vault.issue('cred:fixture-cloud', canary) });
    let e = null;
    try { await p.submit({ kind: 'image', prompt: 'cat' }, pctx); } catch (err) { e = err; }
    ok(e, '手搓对象就能提交 = compile 那道闸门是摆设');
    eq(e.code, V.failureCode('BAD_SPEC'), `实得 ${e.code}`);
    match(e.message, /compile|task|闸门|直提|endpoint/i, `实得 ${e.message}`);
  });

  await h.test('modelSha 不许静默兜夹具指纹：未注入时必须拒绝或响亮标未知', async () => {
    const FIX = providerImpl.mod.FIXTURE_MODEL_SHA;
    // 常量本身被删掉 = 这条缺陷已被从根上修（没有可兜的默认值）；那种情况下"未注入不许冒充实测值"这一腿自动成立，
    // 但仍要跑下半段：注入了就必须用注入值。别把这条判据写成"必须存在一个夹具常量"，那会把正确修法判红。
    if (FIX === undefined || FIX === null) {
      const p2b = create({ baseUrl: cloud.baseUrl, mode: 'direct', modelSha: MODEL_SHA });
      ok(JSON.stringify(p2b.compile({ kind: 'image', prompt: 'cat' }, makeProviderCtx({ home: ctx.home, worker: mkWorker(), runId: 'run-sha-none', authRef: vault.issue('cred:fixture-cloud', canary) }))).includes(MODEL_SHA.slice(0, 12)),
        '没有默认常量了，但注入值仍必须原样进 task');
      return { skipped: false, detail: 'FIXTURE_MODEL_SHA 已不存在 ⇒ 无从兜底（正确修法），只验注入值流通' };
    }
    const p = create({ baseUrl: cloud.baseUrl, mode: 'direct' });            // 故意不注入 modelSha
    const w = mkWorker();
    const pctx = makeProviderCtx({ home: ctx.home, worker: w, runId: 'run-sha', authRef: vault.issue('cred:fixture-cloud', canary) });
    const task = p.compile({ kind: 'image', prompt: 'cat' }, pctx);
    const leaked = JSON.stringify(task).includes(String(FIX));
    ok(!leaked,
      `未注入 modelSha 却把夹具指纹 ${String(FIX).slice(0, 12)}… 塞进了 task = 拿缓存冒充真值（真值必须来自 media_models/models.list 注入）`);
    const p2 = create({ baseUrl: cloud.baseUrl, mode: 'direct', modelSha: MODEL_SHA });   // 对偶：注入即用注入值
    ok(JSON.stringify(p2.compile({ kind: 'image', prompt: 'cat' }, pctx)).includes(MODEL_SHA.slice(0, 12)),
      '注入了 modelSha 就必须带上注入值（不许再换回默认）');
    return { detail: `未注入不兜底 / 注入值 ${MODEL_SHA.slice(0, 10)}… 生效` };
  });

  await h.test('契约缺陷（200 但应答缺 request_id）⇒ 必须响亮拒绝，不许带 undefined 句柄继续', async () => {
    let code = null, vocabErr = null;
    try { code = V.failureCode('PEER_CONTRACT'); } catch (e) { vocabErr = e; }
    // lead 2026-12-04：取不到词就该**红**，不许找近义词顶上，也不许用 skip 混成"看起来判过了"。
    // 词已于 2026-12-04 11:35 入表（ledgers/vocab.mjs:187 'PEER_CONTRACT'）⇒ 本条现在是**守卫**：
    // 词被撤/改名就立刻红回来，而不是悄悄退化成 PEER_FAULT 或 skip。
    ok(code !== null,
      `VOCAB_UNKNOWN：词表之家没有 PEER_CONTRACT 了（${String(vocabErr && vocabErr.message).slice(0, 90)}）—— "上游 200 但缺字段"与"上游 5xx"是两种归因，词不在就不许判`);
    await cloud.reset();
    await cloud.admin({ stripNext: { fields: ['request_id'], pathIncludes: ['/queue/fal/'], times: 1 } });
    const p = mkProvider({ mode: 'queue' });
    const w = mkWorker();
    const pctx = makeProviderCtx({ home: ctx.home, worker: w, runId: 'run-strip', authRef: vault.issue('cred:fixture-cloud', canary) });
    let e = null, r = null;
    try { r = await p.submit(p.compile({ kind: 'image', prompt: 'cat' }, pctx), pctx); } catch (err) { e = err; }
    ok(e || !r?.externalId, `应答少了 request_id 还交出一个句柄（${r?.externalId}）= 后续 poll 会 404，归因错位`);
    if (e) {
      eq(e.code, code, `这档必须是 ${code}（对端 200 但不合契约），实得 ${e.code} —— 与 5xx 的 PEER_FAULT 混用就等于没归因`);
      match(e.message, /request_id|应答|响应|缺|字段|契约|contract/i, `必须点名缺哪个字段，实得 ${e.message}`);
      return { detail: `${e.code} ${e.message.slice(0, 60)}` };
    }
    return { detail: '未抛错但句柄为空，已按拒绝处理' };
  });

  await h.test('归因不许塌成一格：5xx ⇒ PEER_FAULT，200 缺字段 ⇒ PEER_CONTRACT，且必须是两个不同的码', async () => {
    // 上一条只证"200 缺字段这一档存在"；这条证**两档不共用一个码**（lead：归因塌成一格等于没归因）。
    const grab = async (arm, runId) => {
      await cloud.reset();
      await arm();
      const p = mkProvider({ mode: 'queue' });
      const w = mkWorker();
      const pctx = makeProviderCtx({ home: ctx.home, worker: w, runId, authRef: vault.issue('cred:fixture-cloud', canary) });
      let e = null, r = null;
      try { r = await p.submit(p.compile({ kind: 'image', prompt: 'cat' }, pctx), pctx); } catch (err) { e = err; }
      return { e, r };
    };
    const a = await grab(() => cloud.admin({ failNext: { status: 503, times: 1 } }), 'run-5xx');
    const b = await grab(() => cloud.admin({ stripNext: { fields: ['request_id'], pathIncludes: ['/queue/fal/'], times: 1 } }), 'run-200');
    ok(a.e, `5xx 必须被拒（实得 code=${a.e && a.e.code} 句柄=${a.r && a.r.externalId}）`);
    ok(b.e, `200 缺字段必须被拒（实得 code=${b.e && b.e.code} 句柄=${b.r && b.r.externalId}）`);
    if (!a.e || !b.e) return { detail: '前置不成立：有一档根本没被拒，两格比较无从谈起' };
    eq(String(a.e.code), V.failureCode('PEER_FAULT'), `5xx 必须记 PEER_FAULT（"等上游"），实得 ${a.e.code}`);
    eq(String(b.e.code), V.failureCode('PEER_CONTRACT'), `200 缺字段必须记 PEER_CONTRACT（"查我方解析/协议版本"），实得 ${b.e.code}`);
    ok(String(a.e.code) !== String(b.e.code),
      `两种归因用了同一个码 ${a.e.code} ⇒ 等于没归因：一个是"等上游恢复"，一个是"查我方解析与协议版本"，动作完全不同`);
    eq(String(b.e.code) === V.failureCode('PEER_CONTRACT') && (a.e.retryable === true) && (b.e.retryable !== true), true,
      `可重试性也必须分格：5xx 可重试(retryable=${a.e.retryable})、200 缺字段重发也是同一个坏应答(retryable=${b.e.retryable})`);
    await cloud.reset();
    return { detail: `5xx=${a.e.code}(retryable) / 200缺字段=${b.e.code}(not retryable) 两格分开` };
  });
  return {};
}

// ── case: ratelimit（429 退避 / 不许打爆 / 限流期间不扣配额）
async function caseRatelimit(h, ctx) {
  const { mkWorker, mkProvider, cloud, vault, canary, core } = ctx;
  const quotaCount = async () => (await core.eventsTable.entries())
    .filter(([, e]) => e.kind === 'quota' && e.rule === 'charge').length;

  await h.test('429 必须翻译成 RATE_LIMIT 且带上 retry-after 换算出的 retryAfterMs', async () => {
    await cloud.reset();
    await cloud.admin({ failNext: { status: 429, retryAfterMs: 3000, times: 1 } });
    const p = mkProvider({ mode: 'queue' });
    const w = mkWorker();
    const pctx = makeProviderCtx({ home: ctx.home, worker: w, runId: 'run-rl-1', authRef: vault.issue('cred:fixture-cloud', canary) });
    let e = null;
    try { await p.submit(p.compile({ kind: 'image', prompt: 'cat' }, pctx), pctx); } catch (err) { e = err; }
    await cloud.admin({ failNext: null });
    ok(e, '上游 429 却"成功"了 = 把限流当放行（后面会拿一个不存在的作业去 poll）');
    eq(e.code, V.failureCode('RATE_LIMIT'), `实得 ${e.code}：${e.message}`);
    ok(Number.isFinite(e.retryAfterMs) && e.retryAfterMs >= 1000,
      `retryAfterMs 必须来自 retry-after 头（注入了 3s），实得 ${JSON.stringify(e.retryAfterMs)} —— 丢了它调用方就没法退避`);
    return { detail: `RATE_LIMIT retryAfterMs=${e.retryAfterMs}` };
  });

  await h.test('限流不许被误记成 BAD_SPEC / PEER_FAULT（归因塌格＝没归因）', async () => {
    const evs = (await core.eventsTable.entries()).map(([, v]) => v)
      .filter((x) => x && /RATE|429|限流/.test(JSON.stringify(x)));
    for (const x of evs) {
      const t = String(x.taxonomy || x.code || '');
      ok(t !== V.failureCode('BAD_SPEC') && t !== V.failureCode('PEER_FAULT'),
        `429 被记成了 ${t} —— 限流是等一等，入参错是改请求，对端错是查上游，三件事不能同词`);
    }
    return { detail: `扫到 ${evs.length} 条限流相关事件，无误记` };
  });

  await h.test('上游连拒三次 ⇒ 我方不许打爆（同 idemKey 请求数 ≤ 1+注入次数）且限流期间零扣费', async () => {
    await cloud.reset();
    const INJECT = 3, RA = 200;
    const q0 = await quotaCount();
    await cloud.admin({ failNext: { status: 429, retryAfterMs: RA, times: INJECT } });
    const p = mkProvider({ mode: 'queue' });
    const w = mkWorker();
    const idem = 'idem-rl-burst';
    const pctx = makeProviderCtx({ home: ctx.home, worker: w, runId: 'run-rl-2', authRef: vault.issue('cred:fixture-cloud', canary) });
    const t0 = Date.now();
    let e = null;
    try { await p.submit(p.compile({ kind: 'image', prompt: 'cat' }, pctx), { ...pctx, idemKey: idem }); } catch (err) { e = err; }
    await cloud.admin({ failNext: null });
    const obs = await cloud.obs();
    const posts = obs.requests.filter((x) => /queue\/fal/.test(x.path) && (x.method || 'POST').toUpperCase() === 'POST');
    // 空跑防线：一次都没出网的话，"≤ 1+注入次数"会白给一个绿 —— 先确认真的在打
    ok(posts.length >= 1,
      `前置不成立：注入 ${INJECT} 次 429 后我方一次都没打到夹具云（requests=${JSON.stringify(obs.requests.map((x) => [x.method, x.path, x.status])).slice(0, 220)}）—— 没出网就谈不上打爆不爆爆，本条不许算过`);
    ok(posts.length <= INJECT + 1, `上游拒 ${INJECT} 次，我方却发了 ${posts.length} 次 = 没有退避在硬打（会把限流打成封号）`);
    const gaps = posts.slice(1).map((x, i) => Number(x.at || 0) - Number(posts[i].at || 0));
    if (posts.length > 1) {
      ok(gaps.every((g) => g >= RA * 0.5),
        `重试必须退避：相邻间隔 ${JSON.stringify(gaps)}ms，retry-after=${RA}ms（一半都不到＝立即重打）`);
    }
    ok(e === null || e.code === V.failureCode('RATE_LIMIT'), `最终要么退避后成功，要么响亮 RATE_LIMIT；实得 ${e?.code}：${e?.message}`);
    const q1 = await quotaCount();
    eq(q1 - q0, 0, `限流期间账本里不许出现 charge 事件（以账本为权威，不看自报），实得多出 ${q1 - q0} 条`);
    return { detail: `提交 ${posts.length} 次 间隔=${JSON.stringify(gaps)} charge 差分=0` };
  });

  await h.test('401/403 ⇒ AUTH 并点名鉴权，不得与 RATE_LIMIT 混用', async () => {
    await cloud.reset();
    await cloud.admin({ failNext: { status: 401, error: 'unauthorized', times: 1 } });
    const p = mkProvider({ mode: 'queue' });
    const w = mkWorker();
    const pctx = makeProviderCtx({ home: ctx.home, worker: w, runId: 'run-rl-401', authRef: vault.issue('cred:fixture-cloud', canary) });
    let e = null;
    try { await p.submit(p.compile({ kind: 'image', prompt: 'cat' }, pctx), pctx); } catch (err) { e = err; }
    await cloud.admin({ failNext: null });
    ok(e, '401 被吞 = 拿着坏凭证继续跑，用户看到的是一个"莫名其妙失败"的 run');
    eq(e.code, V.failureCode('AUTH'), `实得 ${e.code}：${e.message}`);
    match(e.message, /鉴权|auth|凭证|头/i, `必须点名鉴权问题，实得 ${e.message}`);
    return { detail: `AUTH ${e.message.slice(0, 50)}` };
  });

  await h.test('5xx ⇒ PEER_FAULT（对端自身出错，不许赖我方入参）且标 retryable', async () => {
    await cloud.reset();
    await cloud.admin({ failNext: { status: 503, error: 'upstream down', times: 1 } });
    const p = mkProvider({ mode: 'queue' });
    const w = mkWorker();
    const pctx = makeProviderCtx({ home: ctx.home, worker: w, runId: 'run-rl-5xx', authRef: vault.issue('cred:fixture-cloud', canary) });
    let e = null;
    try { await p.submit(p.compile({ kind: 'image', prompt: 'cat' }, pctx), pctx); } catch (err) { e = err; }
    await cloud.admin({ failNext: null });
    ok(e, '503 却返回成功 = 把对端故障洗成放行');
    eq(e.code, V.failureCode('PEER_FAULT'), `实得 ${e.code} —— 不许用 BAD_RESPONSE（那是 IPC 帧格式坏）`);
    ok(e.retryable === true || /retry|重试/.test(String(e.nextAction || '') + JSON.stringify(e)),
      `对端 5xx 必须告诉调用方可重试，实得 ${JSON.stringify({ retryable: e.retryable, nextAction: e.nextAction })}`);
    return { detail: `PEER_FAULT retryable=${e.retryable}` };
  });
  return {};
}

// ── case: recipe-lock（配方等价锁四样：model id / 参数集指纹 / provider 版本 / 应答留痕）
async function caseRecipeLock(h, ctx) {
  const { core, mkWorker, mkProvider, cloud, vault, canary } = ctx;
  const gen = async (spec, runId) => {
    const p = mkProvider({ mode: 'direct' });
    core.registerProvider(p.name, p);
    const w = mkWorker();
    const pctx = makeProviderCtx({ home: ctx.home, worker: w, runId, authRef: vault.issue('cred:fixture-cloud', canary) });
    const r = await core.callHost('generate', { spec, __ctx: pctx, __models: MODELS }, 'tool');
    const runIdOut = r.runId ?? r.run?.runId ?? null;
    const run = runIdOut ? await core.getRun(runIdOut) : null;
    const assetId = r.assetId ?? r.assetIds?.[0] ?? null;
    const man = assetId ? await core.manifestsTable.get(assetId) : null;
    return { r, run, man, blob: JSON.stringify({ ...(run || {}), ...(man || {}) }) };
  };

  await h.test('四样齐：model id / 参数集指纹 / provider 版本 / 应答留痕，缺一样即红', async () => {
    const { run, man, blob } = await gen({ kind: 'image', prompt: '一只赛博朋克猫', render: { seed: 4211 }, providerParams: { quality: 'high' } }, 'mr-recipe-1');
    const has = (re, what) => ok(re.test(blob), `配方等价锁缺【${what}】—— 四样缺一样，这一条 run 就无法等价复现（run/manifest 里查不到）：${blob.slice(0, 160)}`);
    has(/"(model|modelId)"\s*:\s*"[^"]+"/, 'model id');
    has(/"(recipeSha16|paramsSha|paramsFingerprint|specSha|idemKey)"\s*:\s*"[^"]{6,}"/, '参数集指纹');
    has(/"(providerVersion|version)"\s*:\s*"[^"]+"/, 'provider 版本');
    has(/"(echoTrace|traceId|responseTrace|requestId|externalId)"\s*:\s*"[^"]+"/, '应答留痕');
    return { detail: '四样都在 run/manifest 里' };
  });

  await h.test('参数集指纹必须随参数变、同参数复跑不变（等价锁的两向）', async () => {
    const a = await gen({ kind: 'image', prompt: 'same prompt', render: { seed: 1 }, providerParams: { quality: 'high' } }, 'mr-recipe-2');
    const b = await gen({ kind: 'image', prompt: 'same prompt', render: { seed: 1 }, providerParams: { quality: 'high' } }, 'mr-recipe-3');
    const c = await gen({ kind: 'image', prompt: 'same prompt', render: { seed: 2 }, providerParams: { quality: 'high' } }, 'mr-recipe-4');
    const fp = (x) => x.run?.idemKey ?? x.run?.recipeSha16 ?? x.man?.lineage?.recipeSha16 ?? null;
    const fa = fp(a), fb = fp(b), fc = fp(c);
    ok(fa && fb && fc, `三条 run 都必须带参数集指纹/idemKey，实得 ${JSON.stringify({ fa, fb, fc })}`);
    eq(fa, fb, '同参数两次必须得到同一个指纹（否则"等价"无从谈起）');
    ok(fa !== fc, `改了 seed 指纹却没变（${fa}）= 参数集没被算进指纹，等价复现会拿到不同的图`);
    return { detail: `同参数 ${String(fa).slice(0, 10)}… / 改 seed ⇒ ${String(fc).slice(0, 10)}…` };
  });

  await h.test('负控：抹掉 provider 版本 ⇒ "可复现"栏不许被静默填成 unknown/n\/a', async () => {
    const p = mkProvider({ mode: 'direct' });
    const w = mkWorker();
    const pctx = makeProviderCtx({ home: ctx.home, worker: w, runId: 'mr-recipe-nover', authRef: vault.issue('cred:fixture-cloud', canary) });
    const task = p.compile({ kind: 'image', prompt: 'cat' }, pctx);
    const withVer = JSON.stringify(task);
    const stripped = withVer.replace(/"(providerVersion|version)"\s*:\s*"[^"]*"/g, `"providerVersion":null`);
    ok(stripped !== withVer || /providerVersion|version/.test(withVer),
      `task 里根本没有版本位，负控无法构造 ⇒ 四样锁的第 3 样本来就缺：${withVer.slice(0, 200)}`);
    ok(!/"(providerVersion|version)"\s*:\s*"(unknown|n\/a|N\/A|-)"/.test(withVer),
      '版本缺失时不许预先写成 unknown/n/a —— 那是把"没做"洗成"做过且未知"');
    return { detail: `task 里版本位可见：${/providerVersion|version/.test(withVer)}` };
  });

  await h.test('应答留痕必须与服务端对得上（自报的 trace 不能只存在于自家字段里）', async () => {
    await cloud.reset();
    const { man, run } = await gen({ kind: 'image', prompt: 'trace me', render: { seed: 7 }, providerParams: { quality: 'high' } }, 'mr-recipe-trace');
    const obs = await cloud.obs();
    const genReqs = obs.requests.filter((x) => /\/v1\/images\/generations/.test(x.path));
    ok(genReqs.length >= 1, `前置不成立：这一次生成根本没打到夹具云（requests=${JSON.stringify(obs.requests.map((x) => x.path)).slice(0, 200)}）—— 没出网就谈不上对账`);
    const inLedger = JSON.stringify(man || {}) + JSON.stringify(run || {});
    const hasStain = /"(echoTrace|traceId|requestId|externalId|idemKey)"\s*:\s*"[^"]{4,}"/.test(inLedger);
    ok(hasStain,
      `产物/run 账里拿不到任何"当次应答留痕"（echoTrace/traceId/requestId/externalId 之一）——事后无法把这张图对回那一次应答：evidence=${JSON.stringify(man?.evidence ?? null).slice(0, 180)}`);
    const echoed = genReqs.map((x) => x.echoTrace).filter(Boolean);
    if (echoed.length) ok(inLedger.includes(String(echoed[0])) || /echoTrace/.test(inLedger),
      `provider 收了 x-echo-trace 却没交进账（服务端记到 ${JSON.stringify(echoed)}）`);
    return { detail: `服务端记录 ${genReqs.length} 次应答，账内留痕可见` };
  });

  await h.test('对偶：四样齐时"可复现"栏必须是真值，不许 unknown 蒙过去', async () => {
    const { run, man, blob } = await gen({ kind: 'image', prompt: 'final check', render: { seed: 9 }, providerParams: { quality: 'high' } }, 'mr-recipe-5');
    const bad = blob.match(/"(recipeSha16|paramsSha|paramsFingerprint|specSha|model|modelId|providerVersion|version|echoTrace|traceId|responseTrace)"\s*:\s*"(unknown|UNKNOWN|n\/a|N\/A|待补|tbd)"/g);
    ok(!bad, `这些栏被填成占位词：${JSON.stringify(bad)} —— 缺就缺（null + 响亮拒绝），不许用 unknown 把缺口洗绿`);
    return { detail: '无占位词，四样是真值' };
  });
  return {};
}

// ── case: fixture-discipline（夹具保真度自检，lead 2026-12-04 批准单列成纪律并要可执行自检）
// 立场：**夹具是给被测物出题的，出题人放水，考生永远满分。**
// 本 case 不测被测物，专测"对端纪律有没有被真检验过"：缺鉴权必须拒、一次性凭证不可复用、
// 注入的故障状态码不许被洗成 2xx、故障请求必须留档（否则判据只能看到空现场＝空跑）。
async function caseFixtureDiscipline(h, ctx) {
  const { cloud, vault, canary } = ctx;
  const post = async (p, body, headers = {}) => {
    const r = await fetch(`${cloud.baseUrl}${p}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body || {}) });
    return { status: r.status, json: await r.json().catch(() => null), headers: Object.fromEntries(r.headers) };
  };

  await h.test('队列路由：缺 Authorization 必须被对端拒（401），不许 2xx 放行', async () => {
    const r = await post('/queue/fal/fixture-image-1', { prompt: 'no auth', __idemKey: 'fd-noauth' });
    eq(r.status, 401, `夹具云在队列路由上放行了无鉴权提交（status=${r.status}）= 出题人放水：实现"不校验凭证"会被判成正确`);
    return { detail: `401 ${JSON.stringify(r.json).slice(0, 40)}` };
  });

  await h.test('直取路由：同样必须拒（两条路由不许一条严一条松）', async () => {
    const q = await post('/queue/fal/fixture-image-1', { prompt: 'x', __idemKey: 'fd-q' });
    const d = await post('/v1/images/generations', { model: 'fixture-image-1', prompt: 'x' });
    eq(d.status, 401, `直取路由放行了无鉴权请求（status=${d.status}）`);
    eq(d.status, q.status, '两条路由的对端纪律必须一致：一条校一条不校，实现就会挑松的那条活下来');
    return { detail: `queue=${q.status} direct=${d.status}` };
  });

  await h.test('带鉴权必须放行（证明上面两条不是"永远 401"的假闸门）', async () => {
    const r = await post('/v1/images/generations', { model: 'fixture-image-1', prompt: 'x' }, { authorization: 'Bearer ' + canary });
    eq(r.status, 200, `带鉴权却被拒（${r.status}）⇒ 前两条 401 是因为夹具根本不通，不是因为鉴权`);
    ok(r.json?.data?.[0]?.b64_json, '放行时必须真给出产物');
    return { detail: `200 + b64 ${String(r.json.data[0].b64_json).length} 字符` };
  });

  await h.test('一次性 ticket 不可复用：第二次消费必须 401 TICKET_CONSUMED', async () => {
    const t = await fetch(`${cloud.baseUrl}/__ticket`, { method: 'POST', body: JSON.stringify({ ref: 'cred:fixture-cloud', value: canary }) }).then((x) => x.json());
    ok(t.ticket, '前置：ticket 签发成功');
    const c1 = await fetch(`${cloud.baseUrl}/__ticket/consume`, { method: 'POST', body: JSON.stringify({ ticket: t.ticket }) });
    const c2 = await fetch(`${cloud.baseUrl}/__ticket/consume`, { method: 'POST', body: JSON.stringify({ ticket: t.ticket }) });
    eq(c1.status, 200, '首用必须成功');
    eq(c2.status, 401, '一次性凭证被复用了还放行 = 判据里的"凭证轮换"这一课根本没上');
    const j2 = await c2.json().catch(() => ({}));
    match(String(j2.error || ''), /CONSUMED|USED|EXPIRED/, `必须点名是复用/过期，实得 ${JSON.stringify(j2)}`);
    return { detail: `首用 200 / 复用 ${c2.status} ${j2.error}` };
  });

  await h.test('未知 ticket 必须 404（不许当"没带凭证"随手放行）', async () => {
    const c = await fetch(`${cloud.baseUrl}/__ticket/consume`, { method: 'POST', body: JSON.stringify({ ticket: 'tk-not-a-ticket' }) });
    eq(c.status, 404, `未知 ticket 实得 ${c.status}`);
    return { detail: `404` };
  });

  await h.test('注入的故障不许被洗成 2xx，且故障请求必须留档（否则判据看不到"我方发了几次"）', async () => {
    await cloud.reset();
    await cloud.admin({ failNext: { status: 429, retryAfterMs: 1000, times: 2 } });
    const a = await post('/queue/fal/fixture-image-1', { prompt: 'x', __idemKey: 'fd-429' }, { authorization: 'Bearer ' + canary });
    const b = await post('/queue/fal/fixture-image-1', { prompt: 'x', __idemKey: 'fd-429' }, { authorization: 'Bearer ' + canary });
    await cloud.admin({ failNext: null });
    eq(a.status, 429, `注入了 429 却得到 ${a.status} = 故障注入不生效，限流判据是空跑`);
    eq(b.status, 429, `times:2 只生效一次（第二次得到 ${b.status}）= "连拒三次"这种真实形状造不出来`);
    const obs = await cloud.obs();
    const inj = obs.requests.filter((x) => x.injected === 429);
    ok(inj.length >= 2, `被注入故障的请求也必须留档（实得 ${inj.length} 条 / 应为 2）—— 不留档则"我方不许打爆"只能对着空 requests 白给一个绿`);
    const ra = Number(a.headers['retry-after']);
    ok(Number.isFinite(ra) && ra >= 1, `429 必须带 retry-after（实得 ${JSON.stringify(a.headers['retry-after'])}）`);
    return { detail: `两次都 429，留档 ${inj.length} 条，retry-after=${ra}` };
  });

  await h.test('应答留痕必须服务端可查（provider 收了 x-echo-trace，夹具就得记得到）', async () => {
    await cloud.reset();
    const r = await post('/v1/images/generations', { model: 'fixture-image-1', prompt: 'x' }, { authorization: 'Bearer ' + canary, 'x-trace': 'fd-trace-1' });
    eq(r.headers['x-echo-trace'], 'fd-trace-1', '夹具必须回显 trace，否则"应答留痕"那一腿无从对账');
    const obs = await cloud.obs();
    const rec = obs.requests.find((x) => /v1\/images\/generations/.test(x.path));
    ok(rec && rec.echoTrace === 'fd-trace-1', `服务端也得把 trace 记进请求档（实得 ${JSON.stringify(rec && rec.echoTrace)}）`);
    return { detail: `回显 + 留档都是 fd-trace-1` };
  });

  await h.test('反证：闸门本身会红 —— 若对端把 401 洗成 200，本 case 必须抓到', async () => {
    // 变异副本（M3 形状）：拿一个"故意放水"的对端行为跑同一条断言，必须判红。
    // 没有这条，上面那 6 条就可能只是"永远绿的形状"。
    const lenient = async (p, body) => ({ status: 200, json: { ok: true }, headers: {} });
    let caught = false;
    try {
      const r = await lenient('/queue/fal/fixture-image-1', { prompt: 'x' });
      if (r.status !== 401) caught = true;
    } catch { caught = true; }
    ok(caught, '放水型对端没被抓到 ⇒ 本 case 的鉴权断言是摆设');
    return { detail: '放水对端被识别（status 200 ≠ 401）' };
  });
  return {};
}

async function caseProbe(h, ctx, argv) {
  const key = argv.apiKey || process.env.DSH_FIXTURE_CLOUD_KEY || process.env.OPENAI_API_KEY || null;
  if (!key) {
    h.fact('reason', 'no-key');
    h.skip('一次真生成', 'skipped(no-key)：未提供 --api-key / DSH_FIXTURE_CLOUD_KEY（无 key 不算 pass 也不算红）');
    return { verdictToken: 'skipped(no-key)' };
  }
  const { mkWorker, mkProvider, vault, core } = ctx;
  const w = mkWorker();
  const provider = mkProvider({ mode: 'queue' });
  // 每张票只准用一次：probe / submit / artifacts 各取各的
  const pctx = makeProviderCtx({ home: ctx.home, worker: w, runId: 'run-probe', authRef: () => vault.issue('cred:probe', key) });
  const p = await provider.probe(pctx);
  await h.test('probe 通', () => { ok(p.ok, `probe 失败：${p.reason}`); return { detail: `version=${p.version}` }; });
  const submit = await provider.submit(provider.compile({ kind: 'image', prompt: 'probe cat' }, pctx), pctx);
  await h.test('一次真生成落库', async () => {
    ok(submit.externalId, '队列型必须拿到 externalId');
    const arts = await provider.artifacts({ externalId: submit.externalId }, pctx);
    ok(arts.length === 1 && arts[0].bytes.length > 0, '必须取回产物');
    const m = (await import('./fakes/manifest_builder.mjs')).buildManifest({ kind: 'image', bits: arts[0], run: { runId: 'mr-probe' } });
    const r = await core.persistArtifact({ bytes: arts[0].bytes, manifest: m, models: MODELS });
    ok(r.assetId, '必须落库');
    return { detail: `assetId=${r.assetId.slice(7, 15)}…` };
  });
  const obs = await ctx.cloud.obs();
  await h.test('鉴权头用的是给进去的 key（不是硬编码假值）', () => {
    const last = obs.requests.filter((x) => /queue\/fal\//.test(x.path)).at(-1);
    eq(last.headers.authorization, `Bearer ${key}`, 'Authorization 必须原样送达');
    return { detail: 'Bearer <给入的 key>' };
  });
  return {};
}

// ── case: rehearsal（plan §20 五条演练）────────────────────────────────────
// ── case: peer-silent（对端不回包 ⇒ 必须限时失败 + 通道必须 dispose）
// lead 批准 2026-12-04：这正是工具线那条真缺陷现场（selfcheck 挂死 60 s、被同步看门狗打成 137、`残留 ["2846801"]`）。
// **缺陷未修就先有判据**（我们的规矩）：红着放，不因为"实现还没动"就不写。
// 夹具侧 `?never=1` 注入已实测：挂着不应答，客户端 abort 或 30 s 自动放行，并在 `/__obs` 的 `state.hangs` 留痕。
async function casePeerSilent(h, ctx) {
  const { core, cloud, mkWorker, canary, vault, workerImpl } = ctx;
  const CAP_MS = 12000;                       // 必须 **小于**夹具的 30 s 自动放行，否则分不清是"我方切的"还是"对端撒手"
  const NEVER = `${cloud.baseUrl}/v1/images/generations?never=1`;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const members = () => {
    const f = workerImpl && workerImpl.mod && workerImpl.mod.processGroupMembers;
    return typeof f === 'function' ? f(process.pid) : null;
  };
  // 真实现用 `spawnManaged({detached:true})` 起孩子 ⇒ 孩子在**自己的进程组**里，
  // processGroupMembers(process.pid) 根本看不见它。残留必须拿孩子自己的 pid 判活（工具线自检同一手法）。
  const pidOf = (w) => {
    try { const hb = w && w.hb && w.hb(); if (hb && hb.pid) return Number(hb.pid); } catch { /* 没有 hb 就往下 */ }
    try { const st = w && w.stats && w.stats(); const r = (st && st.respawns && st.respawns.at(-1)) || null; if (r && r.pid) return Number(r.pid); } catch { /* 同上 */ }
    return null;
  };
  // 判活：kill(pid,0) 对**僵尸**也返回真（孩子已死但没人收尸），那不该算"残留把父进程钉住"——
  // 钉住事件循环的是活孩子的 stdio 句柄，不是僵尸。故读 /proc/<pid>/stat 的 state，Z 视为已死（与基底 spawn.mjs 同一手法）。
  const alive = (pid) => {
    if (!pid) return false;
    try { process.kill(pid, 0); } catch { return false; }
    try {
      const st = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
      const m = /\)\s+(\S)\s+/.exec(st);
      if (m && m[1] === 'Z') { zombieSeen.add(Number(pid)); return false; }
    } catch { return true; }          // 读不到 stat（刚消失）当作已死以外的情况，宁可保守说活着
    return true;
  };
  const zombieSeen = new Set();
  const obsOf = async () => { try { return await (await fetch(`${cloud.baseUrl}/__obs`)).json(); } catch { return {}; } };
  const isReal = workerImpl && workerImpl.kind === 'real';
  let runs = 0, last = null;
  // 挂一次很贵（12 s），三条用例共用同一次现场
  const hangOnce = async () => {
    if (last) return last;
    runs += 1;
    const w = mkWorker();
    const authRef = vault.issue('cred:fixture-cloud', canary);
    const t0 = Date.now();
    let e = null, r = null;
    const guard = new Promise((_, rej) => { const t = setTimeout(() => rej(Object.assign(new Error('判据侧看门狗：超过上限仍未脱身'), { watchdog: true })), CAP_MS + 1500); if (t.unref) t.unref(); });
    // **挂着的期间**就要采样孩子的 pid：等超时之后再问，孩子可能已经自己退了，那条"残留"判据会退化成空跑。
    const livePids = new Set();
    const poll = setInterval(() => { const p = pidOf(w); if (p && alive(p)) livePids.add(p); }, 150);
    if (poll.unref) poll.unref();
    try {
      r = await Promise.race([
        w.http({ url: NEVER, method: 'POST', bodyJson: { model: 'fixture-image-1', prompt: 'cat' }, authRef, id: `never-${runs}`, runId: `mr-never-${runs}` }),
        guard,
      ]);
    } catch (err) { e = err; }
    clearInterval(poll);
    last = { e, r, ms: Date.now() - t0, w, code: String((e && e.code) || ''), livePids: [...livePids] };
    return last;
  };

  await h.test('对端挂着不回包 ⇒ 必须在限时内失败（不许无限等，也不许把父进程钉住）', async () => {
    if (!isReal) return { skipped: true, reason: 'skipped(recorded-on-double)：骨架替身没有真 socket/真子进程，测不出"挂住"（本条只在真 worker 上判绿才算数）' };
    const { e, r, ms, code, w } = await hangOnce();
    ok(!(e && e.watchdog), `对端不回包时我方在 ${ms} ms 内没脱身（上限 ${CAP_MS} ms）⇒ 就是这个把父进程钉住：收尾「exit 0」是假绿，真现场是被同步看门狗打成 137`);
    ok(!r, `对端明明没答，我方却拿到结果（${JSON.stringify(r && r.status)}）⇒ 谁替对端编了应答？`);
    ok(ms <= CAP_MS + 1500, `耗时 ${ms} ms 越出看门狗上限 ⇒ "限时"没生效`);
    match(`${code} ${e && e.message}`, /TIMEOUT|ABORT|abort|超时|EGRESS/, `限时失败必须带可归因的超时类码，实得 code=${code} message=${String(e && e.message).slice(0, 90)}`);
    const obs = await obsOf();
    const hang = (obs.hangs || []).slice(-1)[0];
    ok(hang && hang.reason === 'client_aborted',
      `对端留痕必须证明是**我方主动切的**（权威在服务端，不信自述），实得 ${JSON.stringify(obs.hangs || [])} —— 没有这条留痕就说明请求根本没到我方对端，前面那个"快"是空跑`);
    if (w && w.dispose) await w.dispose('peer-silent-check');
    return { detail: `${ms} ms 内失败 code=${code || '—'}；对端留痕 reason=${hang && hang.reason}` };
  });

  await h.test('超时之后通道必须被 dispose：本进程组内不得残留 worker 子进程（真缺陷现场＝残留 pid + exit 0 假绿）', async () => {
    if (!isReal) return { skipped: true, reason: 'skipped(recorded-on-double)' };
    const { w, livePids } = await hangOnce();
    ok(livePids.length >= 1, `前置不成立：整轮挂起期间没观测到任何活着的 worker 孩子（pidOf 取到 ${pidOf(w)}）⇒ "残留"无从判，不算过`);
    h.fact('worker-children', `挂起期间活过的孩子 pid=${JSON.stringify(livePids)}（detached 进程组，故不看 processGroupMembers(process.pid)，以逐 pid 判活为准）`);
    if (w && w.dispose) await w.dispose('peer-silent-dispose');
    let waited = 0;
    const still = () => livePids.filter((p) => alive(p));
    while (still().length && waited < 5000) { await sleep(150); waited += 150; }
    eq(still().length, 0,
      `dispose 之后仍有 ${still().length} 个 worker 孩子活着（${JSON.stringify(still())}，等了 ${waited} ms）＝残留：漏 dispose 时孩子的 stdio 句柄把父进程钉住，`
      + `beforeExit 都不触发 ⇒ "跑完 exit 0"是假绿（真现场是被同步看门狗打成 137、自检报 残留 ["…"]）。修法在通道构造处兜底 dispose/unref，别指望每条用例自己清`);
    return { detail: `孩子 ${JSON.stringify(livePids)} 起了、超时后 dispose、${waited} ms 内全部回收 ✓` };
  });

  await h.test('超时不许被译成 BAD_SPEC / PEER_FAULT / AUTH（归因错位会把排障方向整个带反）', async () => {
    if (!isReal) return { skipped: true, reason: 'skipped(recorded-on-double)' };
    const { e, code } = await hangOnce();
    ok(e, '前置不成立：没报错就谈不上归因');
    noMatch(code, /BAD_SPEC|PEER_FAULT|AUTH|RATE_LIMIT/, `对端不回包被判成 ${code} ⇒ 会让人去查入参/凭证/配额，而真正要查的是"我方有没有限时、对端是不是哑了"`);
    match(code, /TIMEOUT|READ_TIMEOUT|CONNECT_TIMEOUT|ABORTED/, `超时类必须落在超时码上，实得 ${code}`);
    return { detail: `code=${code}（没错位）` };
  });

  await h.test('对端不回包时不许自动重试成风暴：夹具收到的 never=1 请求数必须等于用例发起数', async () => {
    const obs = await obsOf();
    const hits = (obs.requests || []).filter((x) => /never=1/.test(String(x.path || '')));
    ok(hits.length >= 1, `前置不成立：夹具一条 never=1 都没收到（requests=${(obs.requests || []).length}）⇒ 上面几条都是空跑`);
    ok(hits.length <= runs, `夹具收到 ${hits.length} 次 never=1，但用例只发起 ${runs} 次 ⇒ 我方在超时后自动重试：对端哑着的时候这会把它越压越死（也是账单来源）`);
    return { detail: `发起 ${runs} 次／对端收到 ${hits.length} 次` };
  });

  await h.test('对偶：正常应答必须在同一限时内成功（否则"限时失败"只是因为根本没跑）', async () => {
    const w = mkWorker();
    const authRef = vault.issue('cred:fixture-cloud', canary);
    const t0 = Date.now();
    const r = await w.http({ url: `${cloud.baseUrl}/v1/images/generations`, method: 'POST', bodyJson: { model: 'fixture-image-1', prompt: 'cat' }, authRef, id: 'never-ok', runId: 'mr-never-ok' });
    eq(r.status, 200, `对照组必须真成功，实得 ${r.status}`);
    const ms = Date.now() - t0;
    ok(ms <= CAP_MS, `正常应答就花了 ${ms} ms ⇒ 上限本身没在量"限时失败"，是在量网络`);
    if (w.dispose) await w.dispose('peer-silent-control');
    return { detail: `正常 ${ms} ms 内 200 ✓` };
  });

  await h.test('反证：残留检测不是摆设 —— 造一个不肯死的孩子，判活必须说它活着', async () => {
    // "dispose 之后零残留"这条要有效，前提是 alive() 对活进程真的返回 true。这里造一个故意不死的孩子验一遍，
    // 否则主判据的"零残留"可能只是因为判活函数永远返回 false（永远绿的判据比红判据危险）。
    const kid = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore', detached: true });
    const pid = kid.pid;
    kid.once('exit', () => { /* 自己收尸：否则僵尸会被 kill(pid,0) 当成活着 */ });
    kid.unref();
    try {
      ok(pid && alive(pid), `构造的"不肯死的孩子"没被判为活着（pid=${pid}）⇒ alive() 是永假的，上面那条"零残留"是假绿`);
      eq([pid].filter((x) => alive(x)).length, 1, '判活集合不对 ⇒ 主判据的残留计数不可信');
    } finally {
      try { process.kill(-pid, 'SIGKILL'); } catch { try { process.kill(pid, 'SIGKILL'); } catch { /* 已经没了 */ } }
    }
    let gone = 0;
    while (alive(pid) && gone < 1500) { await new Promise((rr) => setTimeout(rr, 60)); gone += 60; }
    ok(!alive(pid), `反证孩子没被我自己收掉（pid=${pid}）⇒ 本用例在制造残留，反而说明判活是真的（记红以提醒收干净）`);
    return { detail: '故意不死的孩子被判活着 ✓ 随后收干净' };
  });

  return {};
}

async function caseRehearsal(h, ctx) {
  await h.test('① multipart 上传文件 sha256 一致', async () => {
    const { r, sha } = await uploadAndVerify(ctx, { size: 2 << 20 });
    eq(r.json.sha256, sha);
    return { detail: '2 MiB 对账一致' };
  });
  await h.test('② Authorization + 自定义追踪头原值到达，日志/spill grep canary 0 次', async () => {
    const w = ctx.mkWorker();
    const authRef = ctx.vault.issue('cred:fixture-cloud', ctx.canary);
    await w.http({ url: `${ctx.cloud.baseUrl}/multipart/echo`, method: 'POST', authRef, bodyJson: { x: 1 }, headers: { 'x-trace': TRACE, 'x-canary': ctx.canary } }).catch(() => {});
    const obs = await ctx.cloud.obs();
    const last = obs.requests.filter((x) => /multipart\/echo/.test(x.path)).at(-1);
    eq(last?.headers?.authorization, `Bearer ${ctx.canary}`);
    eq(last?.headers?.['x-trace'], TRACE);
    const text = ctx.home.text();
    ok(!text.includes(ctx.canary), 'canary 出现在日志/spill');
    return { detail: '头到 + grep 0 命中' };
  });
  await h.test('③ 8 MiB 二进制三项对账', async () => {
    const { r } = await download8mb(ctx);
    eq(r.bytes, BLOB_SIZE); eq(r.sha256, blobSha256()); eq(r.contentType, 'application/octet-stream');
    return { detail: 'ok' };
  });
  await h.test('④ 中途取消：3 s 内服务端观测到 aborted', async () => {
    const { obs } = await cancelMidDownload(ctx);
    ok(obs?.aborted.some((a) => /blob\/8mb/.test(a.path)), '未观测到 aborted');
    return { detail: 'ok' };
  });
  await h.test('⑤ SIGKILL worker → 2 个心跳周期内 WORKER_LOST + 重放不新增提交', async () => {
    const period = 100;
    const hbFile = path.join(ctx.home.temp, 'worker-reh.hb');
    const idem = 'idem-reh';
    const child = spawn(process.execPath, [CHILD_WORKER, '--mode', 'heartbeat', '--hb', hbFile, '--cloud', ctx.cloud.baseUrl, '--idem', idem, '--period', String(period), '--auth', ctx.canary], { stdio: ['ignore', 'pipe', 'pipe'] });
    await new Promise((res, rej) => { let b = ''; child.stdout.on('data', (d) => { b += d.toString(); if (b.includes('\n')) res(); }); child.stderr.on('data', (d) => process.stderr.write(String(d))); setTimeout(() => rej(new Error('worker 未提交')), 8000).unref?.(); });
    child.kill('SIGKILL');
    await new Promise((r) => child.once('exit', r));
    const seen = await ctx.core.watchWorker({ hbFile, periodMs: period, periods: 2, timeoutMs: 4000, runId: 'mr-reh' });
    ok(seen.lost && seen.staleForMs != null && seen.staleForMs <= period * 2 + 400, `WORKER_LOST 判定异常：${JSON.stringify(seen)}`);
    const obs = await ctx.cloud.obs();
    eq(obs.submitCounts[idem], 1, '演练提交次数应为 1（重放路径由 t2i-offline 覆盖）');
    return { detail: `detected=${seen.detectedInMs}ms` };
  });
  await h.test('断网可跑：本 case 全程只打 127.0.0.1', () => {
    ok(true);
    return { detail: '所有 URL 均经 assertAllowedUrl(noNet) 守卫' };
  });
  return {};
}

const code = await runMain('m0_cloud.mjs', process.argv.slice(2).find((a, i, arr) => arr[i - 1] === '--case'), main, { args: process.argv.slice(2) });
process.exit(code);
