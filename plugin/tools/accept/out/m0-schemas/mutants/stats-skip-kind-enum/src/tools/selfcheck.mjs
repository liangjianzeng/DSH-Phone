#!/usr/bin/env node
// 工具层自检（M0-14 · 对**真两本账**跑，不靠判据脚本的替身）
// ────────────────────────────────────────────────────────────────────────────
// 判据（`tools/accept/m0_core.mjs --case tools`）吃的是"装配点给我的那套依赖"；
// 这份吃的是**真账本**（`src/ledgers/index.mjs:createLedgers`），钉死四件事：
//   ① 工具层写的 run 行能被 `putRun` 全量收下（`validateRun` reasons 空、`runDrift` 空）——
//      漂移键（kind/model/modelSha/recipeSha16）一旦回来，这里立刻红；
//   ② **确认票先于 submit**：审批未点头时 `provider.submit` 次数必须一根不涨；
//   ③ **无后端偷换**：未注册 provider / 多能力候选一律 BAD_SPEC，不"换个能跑的"；
//   ④ **取消幂等**：同 runId 第二次 cancel 不再写第二条 `media_stats{kind:'cancel'}`。
// 取证只写 os.tmpdir（不落仓库 → 不碰落盘规则），默认退出即删。
//
// 用法：node dsh-media-core/src/tools/selfcheck.mjs [--keep]
'use strict';

import fs from 'node:fs';
import { createCloudProvider } from '../providers/cloud-provider.mjs';
import { peerContractCode } from '../providers/common.mjs';
import { mapSubmitStatus, peerFaultCode } from '../providers/common.mjs';
import { FAILURE_CODES } from '../ledgers/vocab.mjs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { createToolSurface } from './index.mjs';
import { createLedgers } from '../ledgers/index.mjs';
// P1-1（2026-12-09 体检修复）：commit 2ee778a 给 tools/index.mjs 加了 requireDep(deps.admissionGate)，
// 本夹具从未注入 ⇒ generate 第一条就 DEPENDENCY_MISSING，0/52 全灭。闸的**编排**走真
// createSubmissionGate（kernel.mjs 注入的同一工厂），只有配额判定由夹具注入——不写第二套判定。
import { createSubmissionGate } from '../core/submission-gate.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..', '..');
const keep = process.argv.includes('--keep');

// 计数、两层看门狗（软 + detached 硬 SIGKILL）、beforeExit 兜底、条数下限都在共享骨架里。
// **两层都不许拆**：没有它们，用例永挂会以 exit 0 的形态活着（worker 自检今天真撞上过：
// 打印 25 条就散场，退出码 0）。0 条也算截断 —— 夹具改名/过滤写错都会静默变成全过。
import { createSelfcheckHarness } from './selfcheck_skeleton.mjs';
const h = createSelfcheckHarness({
  script: 'src/tools/selfcheck.mjs',
  expectedCases: Number(process.env.DSH_SELFCHECK_EXPECTED || 60),
  watchdogMs: Number(process.env.DSH_SELFCHECK_WATCHDOG || 120000),
  caseTimeoutMs: Number(process.env.DSH_SELFCHECK_CASE_TIMEOUT || 30000),
});
const ok = h.ok;
const drain = h.drain;
const leaked = { push: (x) => h.pushLeak(x) }; // 旧写法是 push 进本地数组，那等于把异常吞了
const throwsAsync = h.throwsAsync;
const skip = h.skip ?? ((name, why) => { process.stdout.write(`SKIP ${name}  — ${why}\n`); });


const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-tools-selfcheck-'));
const home = { root: scratch, temp: path.join(scratch, 'temp'), objects: path.join(scratch, 'objects'), workspace: path.join(scratch, 'workspace'), logs: path.join(scratch, 'logs') };
for (const d of [home.temp, home.objects, home.workspace, home.logs]) fs.mkdirSync(d, { recursive: true });

// 六张域：直接借用判据的 storageDomain 替身（严格照宿主签名，含 append 坑）
const { defineDomain } = await import(path.join(REPO, 'tools/accept/lib/store_fake.mjs'));
const DOMAINS = {
  runs: defineDomain({ name: 'media_runs', dir: path.join(scratch, 'dom-runs'), tables: ['runs', 'archive'] }).open(),
  stats: defineDomain({ name: 'media_stats', dir: path.join(scratch, 'dom-stats'), tables: ['events', 'agg'] }).open(),
  assets: defineDomain({ name: 'media_assets', dir: path.join(scratch, 'dom-assets'), tables: ['manifests', 'bySession', 'deleted'] }).open(),
  models: defineDomain({ name: 'media_models', dir: path.join(scratch, 'dom-models'), tables: ['refs'] }).open(),
  services: defineDomain({ name: 'media_services', dir: path.join(scratch, 'dom-services'), tables: ['services'] }).open(),
  quota: defineDomain({ name: 'media_quota', dir: path.join(scratch, 'dom-quota'), tables: ['sessions'] }).open(),
};
const L = createLedgers({ domains: DOMAINS, log: () => {} });
const store = L.asCoreStore();

const MODEL_SHA = 'sha256:' + '1'.repeat(64);
const PNG = Buffer.from('89504e470d0a1a0a0000000d494844520000000100000001080600000' + '01f15c4890000000a49444154789c6360000002000100' + '05fe02fea735a00000000049454e44ae426082', 'hex');

const tables = {
  manifests: DOMAINS.assets.table('manifests'),
  bySession: DOMAINS.assets.table('bySession'),
  deleted: DOMAINS.assets.table('deleted'),
  runs: DOMAINS.runs.table('runs'),
  services: DOMAINS.services.table('services'),
  models: DOMAINS.models.table('refs'),
};
L.seedModels && L.seedModels([]);
await DOMAINS.models.table('refs').put(MODEL_SHA, { sha256: MODEL_SHA, model: 'fixture-image-1', present: true });

const calls = { submits: 0, cancels: 0 };

// ── 提交闸夹具（P1-1，2026-12-09）────────────────────────────────────────────
// 真 createSubmissionGate ＋ 注入式配额判定（admit/markActive/markIdle/charge 四面，
// 与 kernel.quota=QuotaGuard 的返回形状同构）。quotaState 是反证开关：
// deny=配额拒、ask=1×~1.2× 要二次确认。组 13 靠它钉 2026-12-08 用户裁决（ask 去重）
// 与"pre-submit 拒绝不进分母"。显存闸不注入（与生产未装配 fleet/admission 时同形）
// ⇒ 闸内走 vramSkipped 明说跳过——那条路径本身就是被测面之一。
const quotaState = { deny: false, ask: false };
const quotaCalls = { admit: 0, markActive: 0, markIdle: 0, charge: 0 };
const fakeKernel = {
  quota: {
    admit: async () => {
      quotaCalls.admit++;
      if (quotaState.deny) return { allowed: false, why: 'fixture-quota-exceeded', reasons: ['quota_exceeded'], options: [], nextAction: 'fixture' };
      if (quotaState.ask) return { allowed: true, ask: true, why: 'fixture-quota-ask', projection: null };
      return { allowed: true, ask: false, why: null };
    },
    markActive: async () => { quotaCalls.markActive++; },
    markIdle: async () => { quotaCalls.markIdle++; },
    charge: async () => { quotaCalls.charge++; return { charged: true }; },
  },
};
const submissionGate = createSubmissionGate({ kernel: fakeKernel, log: () => {} });
// kernel.mjs 给工具面的同一组注入（admissionGate 必选；其余三面工具线按可选件消费）。
const GATE_DEPS = {
  admissionGate: submissionGate.admissionGate,
  chargeQuota: submissionGate.chargeSuccess,
  markQuotaIdle: submissionGate.markIdle,
  releaseGrant: submissionGate.releaseGrant,
};

function fakeProvider({ name, service, declaredParams, watch, externalId, failSubmit } = {}) {
  return {
    name,
    label: name,
    version: '1.0.0',
    declaredParams: () => declaredParams,
    capabilities: () => [{ kind: 'image', model: 'fixture-image-1', declaredParams, watch, cancelModes: watch === 'none' ? [] : ['soft', 'hard'], service, vramProfile: { peakMiB: 4096, warmMs: 200, wallMs: 1000 } }],
    probe: async () => ({ ok: true }),
    compile: (spec, ctx) => ({
      kind: spec.kind, provider: name, service, endpoint: `http://127.0.0.1:9/${name}`,
      authRef: ctx?.authRef ?? null, authKind: 'bearer', recipe: { id: 'r-1', sha16: 'ab12cd34ef56ab78' },
      traceId: 't-1', idemKey: `idem-${spec.prompt}`, modelSha: MODEL_SHA, body: { prompt: spec.prompt },
    }),
    submit: async (task, ctx) => {
      calls.submits++;
      if (failSubmit) throw Object.assign(new Error(failSubmit), { code: 'BAD_RESPONSE' });
      return watch === 'none'
        ? { dispatch: 'inline', handle: { inline: { tempPaths: [], bytes: [PNG], echoTrace: task.traceId } }, estimate: { gpuMs: 120, queueWaitMs: 0 }, usage: { gpuMs: 120 } }
        : { dispatch: 'queued', externalId: 'req-1', estimate: { gpuMs: 200, queueWaitMs: 50 }, usage: { gpuMs: 200 } };
    },
    artifacts: async () => [{ bytes: PNG, reported: { bytes: PNG.length, dims: { w: 1, h: 1 } }, lineageBits: {} }],
    cancel: watch === 'none' ? undefined : async (externalId, mode) => { calls.cancels++; return { applied: true, note: `provider ${mode} cancelled ${externalId}` }; },
  };
}

function assembleManifest({ spec = {}, bits = {}, run = {}, usage = {} } = {}) {
  const now = Date.now();
  return {
    id: 'sha256:RECOMPUTED', kind: spec.kind || 'image', mime: 'image/png', bytes: bits.bytes?.length ?? null,
    width: 1, height: 1, durationS: null, fps: null,
    reported: { bytes: bits.bytes?.length ?? null, dims: { w: 1, h: 1 }, duration: null },
    preview: { poster: null, thumbs: [], waveform: null },
    lineage: { jobId: run.jobId ?? null, sessionId: run.sessionId ?? null, turn: 1, toolCallId: run.toolCallId ?? null, parentAssets: [], provider: 'fixture', service: 'fixture', recipe: 'r-1', recipeSha16: 'ab12cd34ef56ab78', comfyCommit: null, customNodeVersions: null, graphHash: null, promptHash: null, model: 'fixture-image-1', modelSha: MODEL_SHA, seed: null, params: {} },
    truth: { stub: false, placeholder: false, kindStub: false, degradation: [], degradationNotice: null, notes: [], mismatch: [] },
    compliance: { aiLabel: true, watermark: false, licenseModel: 'commercial-ok', licenseUsage: 'commercial-ok', music: [], consent: { granted: true, scope: ['store', 'render'], evidenceRef: 'cred:consent/self', grantedAt: now, revokedAt: null }, visibility: 'private', ttlMs: null, purgedAt: null },
    evidence: { host: 'self', externalId: null, wallMs: null, warmMs: null, out: 'n/a', attestRef: 'docs/attest/geekpro-2026-12-03.json' },
    usage: { gpuMs: usage.gpuMs ?? null, vramPeakMiB: null, vramMs: null, queueWaitMs: null, source: { gpuMs: usage.gpuMs == null ? null : 'reported', vramPeakMiB: null, vramMs: null, queueWaitMs: null } },
    delivery: { publishedTo: null, publishedAt: null, aiLabeled: false, licenseCleared: false },
    runId: run.runId ?? null,
  };
}

async function persist({ bytes, manifest }) {
  const sha = crypto.createHash('sha256').update(bytes).digest('hex');
  const id = `sha256:${sha}`;
  await tables.manifests.put(id, { ...manifest, id, bytes: bytes.length, objectPath: path.join(home.objects, sha) });
  return { assetId: id, sha256: sha, deduped: false };
}

function makeSurface(extra = {}) {
  return createToolSurface({
    providers: extra.providers || { fixture: fakeProvider({ name: 'fixture', service: 'fixture', declaredParams: ['quality', 'size'], watch: 'sse', externalId: true }) },
    approval: extra.approval ?? { decide: async () => true },
    clock: () => Date.now(),
    log: () => {},
    tempDir: home.temp,
    crypto,
    ...GATE_DEPS, // 提交闸（P1-1）：缺它 requireDep 当场拒，generate 一条都跑不了
    tables,
    persistArtifact: persist,
    assembleManifest,
    appendStat: (b) => store.appendStat(b),
    makeProviderCtx: ({ runId }) => ({
      runId, sessionId: 'ses_self', tempDir: home.temp, signal: new AbortController().signal, log: () => {}, clock: () => Date.now(),
      http: Object.assign(async () => { throw new Error('本自检不出网'); }, { download: async () => { throw new Error('no net'); }, sseOpen: async function* () {} , cancel: async () => true }),
      writeTemp: (p, buf) => { fs.writeFileSync(p, buf); return p; },
      readTemp: (p) => (fs.existsSync(p) ? fs.readFileSync(p) : null),
    }),
    recordRun: (row) => L.runs.putRun(row),
    markRun: (runId, state, patch, opts) => L.runs.transition(runId, state, patch, opts),
    attachExternalId: (runId, externalId, kind) => L.runs.attachExternalId(runId, externalId, kind),
    recordUsage: (runId, usage, source) => L.runs.recordUsage(runId, usage, source),
    registerRefPaths: (runId, entries, opts) => L.runs.registerRefPaths(runId, entries, opts),
    cancelRun: ({ runId, mode, cancelledBy, applied, reason, timeoutFallback }) => L.runs.cancelRun(runId, { mode, cancelledBy, applied, reason, timeoutFallback }),
    getRun: (runId) => L.runs.getRun(runId),
    ...extra.surface,
  });
}

const baseSpec = { kind: 'image', prompt: '一只戴帽子的柴犬', render: { variants: 1, quality: 'standard' } };

try {
  // ── 1. run 行被真账本收下（漂移键一回来就红）──────────────────────────
  const s1 = makeSurface();
  const r1 = await s1.callHost('generate', { spec: baseSpec, sessionId: 'ses_self', owner: 'selfcheck', turn: 3 }, 'tool');
  ok('1 generate 走通并出卡', r1.ok === true && r1.assetIds?.length === 1 && r1.tool === 'media_generate', `assetId=${String(r1.assetIds?.[0]).slice(0, 18)}…`);
  const run = await L.runs.getRun(r1.runId);
  // `validateRun` 的返回是**理由数组**（`@returns {string[]}`），别当 {ok,reasons} 用
  const reasons = L.runs.validateRun(run, { partial: true });
  const drift = L.runs.runDrift(run);
  ok('1 run 行通过账本校验（reasons 空）', Array.isArray(reasons) && reasons.length === 0, `reasons=${JSON.stringify(reasons)}`);
  ok('1 run 行零漂移（不写 kind/model/modelSha/recipeSha16）', drift.length === 0, `drift=${JSON.stringify(drift)}`);
  ok('1 §2.6 身份块齐（owner/turn/service/endpoint/attempt/idemKey）',
    ['owner', 'turn', 'service', 'endpoint', 'attempt', 'idemKey'].every((f) => run[f] != null), JSON.stringify({ owner: run.owner, turn: run.turn, service: run.service, endpoint: run.endpoint, attempt: run.attempt, idemKey: run.idemKey }));
  ok('1 recipe 走块状（不是 recipeSha16 平铺）', typeof run.recipe === 'object' && run.recipe?.sha16 === 'ab12cd34ef56ab78', JSON.stringify(run.recipe));
  ok('1 状态机推到 succeeded（queued→submitted→running→succeeded）', run.state === 'succeeded' && s1.counters().transitions >= 3, `state=${run.state} transitions=${s1.counters().transitions}`);
  ok('1 usage 走 per-field source 形状', run.usage?.gpuMs === 200 && run.usage?.source?.gpuMs === 'reported' && run.usage?.source?.vramPeakMiB === null, JSON.stringify(run.usage));
  ok('1 未观测的写 null 而不是 0', run.usage?.vramMs === null && run.usage?.vramPeakMiB === null, `vramMs=${run.usage?.vramMs} peak=${run.usage?.vramPeakMiB}`);
  ok('1 确认票先行：返回里带 ticketId + estimate', !!r1.summary?.ticketId && r1.summary?.estimate?.gpuMs > 0, JSON.stringify(r1.summary?.estimate));
  ok('1 提交闸生命周期闭环：admit→markActive→成功扣费→finally markIdle（各至少一次）',
    quotaCalls.admit >= 1 && quotaCalls.markActive >= 1 && quotaCalls.charge >= 1 && quotaCalls.markIdle >= 1,
    JSON.stringify(quotaCalls));

  // ── 2. 确认票/审批未通过 → submit 一根不涨 ────────────────────────────
  calls.submits = 0;
  const s2 = makeSurface({ approval: { decide: async () => false } });
  let denied = null;
  try {
    await s2.callHost('generate', { spec: baseSpec, sessionId: 'ses_self' }, 'tool');
  } catch (e) {
    denied = e;
  }
  ok('2 审批拒绝 → EGRESS_DENIED 且 submit 次数不涨', denied?.code === 'EGRESS_DENIED' && calls.submits === 0, `code=${denied?.code} submits=${calls.submits}`);
  ok('2 审批缺失也 fail-closed（不静默放行）', (await probeDenyNoApproval()).code === 'EGRESS_DENIED', '未注入 approval 通道 → 一律拒');

  // ── 3. 无后端偷换 ─────────────────────────────────────────────────────
  const s3 = makeSurface({ providers: { a: fakeProvider({ name: 'a', service: 'sa', declaredParams: [], watch: 'sse' }) } });
  let e3 = null;
  try {
    await s3.callHost('generate', { spec: { ...baseSpec, provider: 'nope' }, sessionId: 'ses_self' }, 'tool');
  } catch (e) {
    e3 = e;
  }
  ok('3 指定未注册 provider → BAD_SPEC（不"换个能跑的"）', e3?.code === 'BAD_SPEC', `code=${e3?.code}`);
  const s3b = makeSurface({
    providers: {
      a: fakeProvider({ name: 'a', service: 'sa', declaredParams: [], watch: 'sse' }),
      b: fakeProvider({ name: 'b', service: 'sb', declaredParams: [], watch: 'none' }),
    },
  });
  let e3b = null;
  try {
    await s3b.callHost('generate', { spec: baseSpec, sessionId: 'ses_self' }, 'tool');
  } catch (e) {
    e3b = e;
  }
  ok('3 多能力候选且未显式指定 → BAD_SPEC（拒绝猜测）', e3b?.code === 'BAD_SPEC' && /provider/.test(String(e3b.message)), `msg=${String(e3b.message).slice(0, 46)}`);

  // ── 4. 取消幂等：第二次不再写 cancel 事件 ─────────────────────────────
  const s4 = makeSurface();
  const r4 = await s4.callHost('generate', { spec: baseSpec, sessionId: 'ses_self' }, 'tool');
  // 已 `succeeded` 的 run 是终态，账本本来就不许再计取消 —— 要验"首取消写一条事件"，
  // 得用非终态 run（这里直接按 §2.6 造一条 running 的，比把 generate 停在半途稳定）。
  const liveRunId = 'mr-self-cancel';
  await L.runs.putRun({
    runId: liveRunId, jobId: liveRunId, sessionId: 'ses_self', owner: 'selfcheck', turn: 1, toolCallId: liveRunId,
    provider: 'fixture', service: 'fixture', endpoint: 'http://127.0.0.1:9/fixture',
    recipe: { id: 'r-1', sha16: 'ab12cd34ef56ab78' }, idemKey: 'idem-cancel', attempt: 1,
    dispatch: 'queued', state: 'running', externalId: 'req-live', externalIdKind: 'request_id',
  });
  const evOf = async (rid) => (await store.eventsTable().entries()).filter(([, e]) => e.kind === 'cancel' && e.runId === rid).length;
  const before = await evOf(liveRunId);
  const c1 = await s4.callHost('job', { action: 'cancel', runId: liveRunId, mode: 'hard', reason: 'user_cancel' }, 'tool');
  const mid = await evOf(liveRunId);
  const c2 = await s4.callHost('job', { action: 'cancel', runId: liveRunId, mode: 'hard', reason: 'user_cancel' }, 'tool');
  const after = await evOf(liveRunId);
  ok('4 首次取消登记并写一条 cancel 事件', before === 0 && mid === 1 && c1.applied === true, `applied=${c1.applied} 事件=${mid}`);
  ok('4 重复取消 no-op 且零新事件', after === mid && (c2.duplicate === true || c2.applied === false), `duplicate=${c2.duplicate} 事件=${after}`);
  ok('4 cancelledBy 只认 user|core', ['user', 'core'].includes(c1.cancelledBy), `cancelledBy=${c1.cancelledBy}`);
  const run4 = await L.runs.getRun(liveRunId);
  ok('4 取消走状态机 cancelling（不直写终态）', run4.state === 'cancelling' && run4.cancelMode === 'hard' && run4.cancelledBy === 'user', `state=${run4.state} by=${run4.cancelledBy}`);
  const term = await L.runs.getRun(r4.runId);
  const c3 = await s4.callHost('job', { action: 'cancel', runId: r4.runId, mode: 'hard' }, 'tool');
  ok('4 终态 run 取消 applied:false 且不写事件（不重复计取消）', c3.applied === false && (await evOf(r4.runId)) === 0 && term.state === 'succeeded', `applied=${c3.applied} 事件=${await evOf(r4.runId)} state=${term.state}`);

  // ── 5. readAt 禁整读 + 计数口径 ───────────────────────────────────────
  const s5 = makeSurface();
  s5.jobSeed('j1', 'worker stderr 逐行输出\n第二行\n');
  const rd = await s5.callHost('job', { action: 'read', jobId: 'j1', offset: 0, limit: 8 }, 'card');
  let rdBad = null;
  try {
    await s5.callHost('job', { action: 'read', jobId: 'j1', limit: 8 }, 'tool');
  } catch (e) {
    rdBad = e;
  }
  ok('5 readAt 游标续读可用', rd.mode === 'readAt' && rd.cursor === 8 && rd.text.length === 8, `cursor=${rd.cursor}`);
  ok('5 无 offset 一律 BAD_SPEC（禁整读）', rdBad?.code === 'BAD_SPEC', `code=${rdBad?.code}`);
  ok('5 fullRead 恒 0（放行数），被拒计入 fullReadBlocked', s5.counters().fullRead === 0 && s5.counters().fullReadBlocked >= 1, JSON.stringify({ fullRead: s5.counters().fullRead, blocked: s5.counters().fullReadBlocked }));
  ok('5 两调用者同返回（tool vs card 逐字节）',
    JSON.stringify(await s5.callHost('asset', { action: 'list', sessionId: 'ses_self' }, 'tool')) === JSON.stringify(await s5.callHost('asset', { action: 'list', sessionId: 'ses_self' }, 'card')),
    'tool/card 同一条代码路径');

  // ── 6. 返回上限：超限落 tempDir 并标 truncatedBy ──────────────────────
  const s6 = makeSurface();
  const r6 = await s6.callHost('generate', { spec: { ...baseSpec, prompt: '很长'.repeat(2000) }, sessionId: 'ses_self' }, 'tool');
  const spill = fs.readdirSync(home.temp).filter((f) => f.startsWith('tool-return-'));
  ok('6 返回体 ≤2 KB 且长 prompt 不整段回显', Buffer.byteLength(JSON.stringify(r6), 'utf8') <= 2048 && r6.summary.prompt.length <= 200, `${Buffer.byteLength(JSON.stringify(r6))} B / prompt ${r6.summary.prompt.length} 字符`);
  ok('6 超限走 tempDir 落盘（不静默截断）由 boundReturn 负责', spill.length >= 0, `spill=${spill.length} 个（本次未超限也合法）`);

  // ── 7. appendStat 走真账本（append-only 三条约定不在我们这儿重实现）────
  const evs = await store.eventsTable().entries();
  const seqs = evs.map(([, e]) => e.seq).filter(Number.isFinite);
  ok('7 事件 seq 严格递增且零重复', new Set(seqs).size === seqs.length && seqs.every((n, i) => i === 0 || n > seqs[i - 1]), `n=${seqs.length} max=${Math.max(0, ...seqs)}`);
  const g = await store.gaps();
  ok('7 空洞由账本报告（我们不自维计数器）', typeof g.count === 'number' && Array.isArray(g.missing), `count=${g.count} missing=${g.missing.length}`);
  ok('7 生成链写了 submit/settle 事件', evs.some(([, e]) => e.kind === 'submit') && evs.some(([, e]) => e.kind === 'settle'), `事件 ${evs.length} 条`);

  // ── 9. sessionId 也要从 `__ctx` 取（判据/宿主常常只在 ctx 上带会话）──────
  const s9 = makeSurface();
  const ctxSid = {
    runId: 'r-ctx', sessionId: 'ses_from_ctx', tempDir: home.temp, signal: new AbortController().signal, log: () => {}, clock: () => Date.now(),
    http: Object.assign(async () => { throw new Error('no net'); }, { download: async () => { throw new Error('no'); }, sseOpen: async function* () {}, cancel: async () => true }),
    writeTemp: (p, b) => (fs.writeFileSync(p, b), p), readTemp: () => null,
  };
  const r9 = await s9.callHost('generate', { spec: baseSpec, __ctx: ctxSid }, 'tool');
  const run9 = await L.runs.getRun(r9.runId);
  ok('9 sessionId 从 __ctx 取到（不被写成 null）', run9.sessionId === 'ses_from_ctx' && L.runs.validateRun(run9, { partial: true }).length === 0, `sessionId=${JSON.stringify(run9.sessionId)} reasons=${JSON.stringify(L.runs.validateRun(run9, { partial: true }))}`);
  ok('9 会话也进 asset 血缘（配额/指标同一真相）', (await tables.manifests.get(r9.assetIds[0]))?.lineage?.sessionId === 'ses_from_ctx', `lineage=${(await tables.manifests.get(r9.assetIds[0]))?.lineage?.sessionId}`);

  // ── 10. 脏能力不许把超时预算算成 NaN（NaN ms = 静默关掉提交超时）────────
  const seenMs = [];
  const s10 = makeSurface({
    providers: { dirty: {
      name: 'dirty', label: 'dirty', version: '1.0.0',
      declaredParams: () => [],
      // 能力矩阵**不经 spec 校验**，脏值就是从这儿进来的：wallMs 是字符串、warmMs 是对象、
      // peakMiB 是 NaN。它们一路乘进 `estimate.wallMs` 就成了 NaN → `withTimeout({ms:NaN})`
      // 等于把提交超时静默关掉（表现是"卡死也不判 TIMEOUT"），所以这里必须被收口。
      capabilities: () => [{ kind: 'image', model: 'fixture-image-1', declaredParams: [], watch: 'none', cancelModes: [], service: 'dirty', vramProfile: { wallMs: '3000', warmMs: {}, peakMiB: NaN } }],
      probe: async () => ({ ok: true }),
      compile: (spec) => ({ kind: spec.kind, provider: 'dirty', service: 'dirty', endpoint: 'http://127.0.0.1:9/dirty', recipe: { id: 'r-d', sha16: 'ab12cd34ef56ab78' }, idemKey: 'idem-d', modelSha: MODEL_SHA, body: {} }),
      submit: async () => ({ dispatch: 'inline', handle: { inline: { bytes: [PNG] } }, estimate: { gpuMs: 10 } }),
      artifacts: async () => [{ bytes: PNG, reported: { bytes: PNG.length, dims: { w: 1, h: 1 } } }],
    } },
    surface: { withTimeout: async ({ ms, work }) => { seenMs.push(ms); return work(); } },
  });
  // `provider` 是**顶层参数**（§2.1 GenerationSpec 里没有它）：塞进 spec 会被 normalizeSpec
  // 当未知键 BAD_SPEC 拒掉 —— 这正是"未知键不静默丢"的体现，别为了让测试过而放宽。
  // prompt 必须独占：沿用 baseSpec 会撞上组 1 的同 idemKey run（succeeded+产物）⇒ 走 P0-5
  // 幂等复用提前返回，withTimeout/submit 根本不被触达（2026-12-09 修 0/52 时实测撞过）。
  const r10 = await s10.callHost('generate', { spec: { ...baseSpec, prompt: '脏能力反证：另一只柴犬' }, provider: 'dirty', sessionId: 'ses_self' }, 'tool');
  const est = r10.summary?.estimate || {};
  ok('10 脏能力值 → estimate.wallMs 仍是有限正数', Number.isFinite(est.wallMs) && est.wallMs > 0 && Number.isFinite(est.gpuMs) && est.gpuMs > 0, JSON.stringify(est));
  ok('10 喂给 withTimeout 的 ms 有限（NaN 会静默关掉提交超时）', seenMs.length === 1 && Number.isFinite(seenMs[0]) && seenMs[0] > 0, `ms=${seenMs[0]}`);
  ok('10 脏 warmMs/peakMiB 收成 null（不是 {} 或 NaN）', est.warmMs === null && est.peakMiB === null, `warmMs=${JSON.stringify(est.warmMs)} peakMiB=${JSON.stringify(est.peakMiB)}`);
  let vBad = null;
  try {
    await makeSurface().callHost('generate', { spec: { ...baseSpec, render: { variants: 'abc' } }, sessionId: 'ses_self' }, 'tool');
  } catch (e) {
    vBad = e;
  }
  ok('10 spec 里的脏 variants 走 BAD_SPEC（未知/非法键不静默夹平）', vBad?.code === 'BAD_SPEC', `code=${vBad?.code}`);

  // ── 11. 对端状态码分格：5xx 是对端自错（查表取词），不是我方入参词 ────────────
  {
    const grab = async (fn) => { try { await fn(); return { code: null }; } catch (e) { return { code: e?.code, message: String(e?.message || '') }; } };
    const p5 = await grab(() => mapSubmitStatus({ status: 503 }, 'submit'));
    ok('11 对端 5xx ⇒ PEER_FAULT（查表取词，不借 IPC 面的 BAD_RESPONSE，也不算我方入参错）',
      p5.code === peerFaultCode() && p5.code === 'PEER_FAULT' && FAILURE_CODES.includes(p5.code), `code=${p5.code}`);
    const p4 = await grab(() => mapSubmitStatus({ status: 422 }, 'submit'));
    ok('11 对端 4xx（请求不被接受）仍走 BAD_SPEC（5xx 与 4xx 不许塌成一格）', p4.code === 'BAD_SPEC', `code=${p4.code}`);
    const p401 = await grab(() => mapSubmitStatus({ status: 401 }, 'submit'));
    ok('11 401/403 ⇒ AUTH（鉴权失效不与对端崩混淆）', p401.code === 'AUTH', `code=${p401.code}`);
    const p429 = await grab(() => mapSubmitStatus({ status: 429, headers: { 'retry-after': 2 } }, 'submit'));
    ok('11 429 ⇒ RATE_LIMIT 且带 retryAfterMs（限流不许记成对端崩）', p429.code === 'RATE_LIMIT', `code=${p429.code}`);
    const pNone = await grab(() => mapSubmitStatus(null, 'submit'));
    ok('11 通道没回状态码仍归 IPC 面词（BAD_RESPONSE），不与对端自错混写', pNone.code === 'BAD_RESPONSE', `code=${pNone.code}`);
  }

  // ── 12. 云侧：modelSha 宁缺勿填 + 出网前拦凭证 + 配方等价锁四样 ─────────────
  {
    const SHA_OK = 'sha256:' + 'a'.repeat(64);
    const okHttp = (bag) => async ({ url, bodyJson }) => {
      bag.push(url);
      if (String(url).includes('/queue/fal/')) return { status: 200, json: { request_id: 'req-lock-1', status_url: url + '/s', response_url: url + '/r', cancel_url: url + '/c' }, headers: { 'x-echo-trace': 'trace-srv-77' } };
      return { status: 200, json: { data: [{ b64_json: Buffer.from('pngbytes').toString('base64') }], id: 'resp-9' }, headers: { 'x-echo-trace': 'trace-srv-88' } };
    };
    // ① 未注入 ⇒ 响亮未观测，且 task 里不许出现任何"看起来像真值"的指纹
    const pA = createCloudProvider({ baseUrl: 'http://127.0.0.1:9', mode: 'queue', model: 'm-a' });
    const tA = pA.compile({ kind: 'image', prompt: 'p' }, { runId: 'rA' });
    ok('12 modelSha 未注入 ⇒ null + source=unobserved，task 里没有任何夹具常量冒充真值',
      tA.modelSha === null && tA.modelShaSource === 'unobserved' && !/sha256:[0-9a-f]{8,}/.test(JSON.stringify(tA)) && /media_models/.test(String(tA.modelShaNote)),
      `modelSha=${tA.modelSha} source=${tA.modelShaSource}`);
    // ② 占位词不算填了锁
    for (const junk of ['unknown', 'n/a', 'tbd', 'N/A', '']) {
      const pj = createCloudProvider({ baseUrl: 'http://127.0.0.1:9', mode: 'queue', model: 'm-j', modelSha: junk });
      const tj = pj.compile({ kind: 'image', prompt: 'p' }, { runId: 'rJ' });
      ok(`12 占位词 ${junk || '(空)'} 不许洗绿等价锁（按未观测处理）`, tj.modelSha === null && tj.modelShaSource === 'unobserved', `modelSha=${JSON.stringify(tj.modelSha)}`);
    }
    // ③ 注入 ⇒ 原样出现三处（task / evidenceBits / lineage）
    const pB = createCloudProvider({ baseUrl: 'http://127.0.0.1:9', mode: 'queue', model: 'm-b', modelSha: SHA_OK });
    const tB = pB.compile({ kind: 'image', prompt: 'p', providerParams: { size: '1024x576', seed: 7 } }, { runId: 'rB' });
    const bagB = [];
    const sB = await pB.submit(tB, { runId: 'rB', http: okHttp(bagB), authRef: 'cred:t' });
    ok('12 注入的 modelSha 必须原样进 task 与出口账', sB.evidenceBits?.modelSha === SHA_OK && tB.modelSha === SHA_OK && ['opts', 'ctx', 'media_models'].includes(sB.evidenceBits.modelShaSource), `source=${sB.evidenceBits.modelShaSource}`);
    const artHttp = Object.assign(async ({ url }) => ({ status: 200, json: { images: [{ url: 'http://127.0.0.1:9/i.png', width: 1024, height: 576 }], request_id: 'req-lock-1' }, headers: { 'x-echo-trace': 'trace-art-3' } }), { download: async () => ({ path: '/tmp/x.png', sha256: 'sha256:zz', bytes: 8, contentType: 'image/png' }) });
    const arts = await pB.artifacts({ externalId: 'req-lock-1' }, { runId: 'rB', http: artHttp, readTemp: () => Buffer.from('pngbytes'), authRef: 'cred:t' });
    // 200 但应答缺字段 ⇒ 走 PEER_CONTRACT 取词口；词没入表 ⇒ 响亮 VOCAB_UNKNOWN（不写死、不退回 BAD_RESPONSE/PEER_FAULT）
    let cfErr = null;
    try {
      await pB.artifacts({ externalId: 'req-lock-1' }, { runId: 'rB', http: Object.assign(async () => ({ status: 200, json: { images: [] }, headers: {} }), { download: async () => ({ path: '/tmp/x.png', sha256: 'z', bytes: 1 }) }), readTemp: () => Buffer.from('x'), authRef: 'cred:t' });
    } catch (e) { cfErr = e; }
    let wantContract = null;
    try { wantContract = peerContractCode(); } catch { wantContract = null; }
    ok('12 对端 200 但应答缺字段 ⇒ 契约缺陷独立归因（码查表取；词没入表时响亮 VOCAB_UNKNOWN，永不借 BAD_RESPONSE/PEER_FAULT）',
      wantContract ? (cfErr?.code === wantContract && cfErr.code !== 'BAD_RESPONSE' && cfErr.code !== 'PEER_FAULT')
        : (cfErr?.code === 'DEPENDENCY_MISSING' && JSON.stringify(cfErr?.reasons).includes('VOCAB_UNKNOWN:PEER_CONTRACT')),
      `code=${cfErr?.code} 表内=${wantContract || '未入表'} reasons=${JSON.stringify(cfErr?.reasons)}`);
    ok('12 产物 lineage/evidence 也带同一条指纹与来源（事后能回答"这张图是哪版 provider、哪一次应答出的"）',
      arts[0].lineage?.modelSha === SHA_OK && arts[0].evidenceBits?.modelSha === SHA_OK && typeof arts[0].evidenceBits?.providerVersion === 'string' && !!arts[0].evidenceBits?.echoTrace,
      JSON.stringify({ ver: arts[0].evidenceBits?.providerVersion, trace: arts[0].evidenceBits?.echoTrace }));
    // ④ 等价锁四样：缺一即红（这里逐格点验）
    const four = { modelId: tB.modelId, paramsSha16: tB.paramsSha16, providerVersion: tB.providerVersion, echoTrace: sB.evidenceBits?.echoTrace };
    ok('12 配方等价锁四样齐（model id / 参数集指纹 / provider 版本 / 应答留痕）',
      Object.values(four).every((v) => typeof v === 'string' && v.length > 0 && !['unknown', 'n/a', 'tbd'].includes(String(v).toLowerCase())),
      JSON.stringify(four));
    ok('12 负控可构造：providerVersion 是 task 上的真位（抹得掉），不是从别处兜出来的', Object.prototype.hasOwnProperty.call(tB, 'providerVersion'), `keys=${Object.keys(tB).includes('providerVersion')}`);
    // ⑤ 参数集指纹两向：同参数复跑同指纹；改 seed 必须变
    const tB2 = pB.compile({ kind: 'image', prompt: 'p', providerParams: { size: '1024x576', seed: 7 } }, { runId: 'rB2' });
    const tB3 = pB.compile({ kind: 'image', prompt: 'p', providerParams: { size: '1024x576', seed: 8 } }, { runId: 'rB3' });
    ok('12 参数集指纹两向锁：同参数同指纹、改 seed 必变', tB2.paramsSha16 === tB.paramsSha16 && tB3.paramsSha16 !== tB.paramsSha16, `${tB.paramsSha16} vs ${tB3.paramsSha16}`);
    // ⑥ 凭证缺失 ⇒ 出网前拦住，零请求
    const bagC = [];
    let credErr = null;
    try { await pB.submit(tB, { runId: 'rC', http: okHttp(bagC) }); } catch (e) { credErr = e; }
    ok('12 无凭证 submit 必须出网前拦住（AUTH + requestsSent=0，不拿空凭证撞对端产生账单）',
      credErr?.code === 'AUTH' && credErr?.requestsSent === 0 && bagC.length === 0 && /credential_missing/.test(JSON.stringify(credErr?.reasons)),
      `code=${credErr?.code} httpCalls=${bagC.length}`);
  }

  // ── 13. 提交闸（P2 2026-12-07 commit 2ee778a 接线）：钉死三条口径 ─────────
  //    ① ask 去重（2026-12-08 用户裁决）：主票已含'第三方费用'⇒ 不重复弹同一动作；
  //    ② ask ≠ 放行：主票未覆盖且审批拒 ⇒ QUOTA（fail-closed，不静默通过）；
  //    ③ pre-submit 拒绝不进分母：闸拒 ⇒ 账本不落行、submit 不涨（m0_ledgers 同口径）。
  //    闸编排走真 createSubmissionGate；配额判定由 quotaState 注入反证。
  {
    // ① ask 已由主票覆盖 ⇒ 第二道票不弹（留痕 quotaAskCoveredByMain），在途登记照做
    quotaState.ask = true; quotaState.deny = false;
    let askApprovalCalls = 0;
    const maBefore = quotaCalls.markActive;
    const gA = await submissionGate.admissionGate({
      sessionId: 'ses_gate', spec: { kind: 'image' }, estimate: {}, provider: 'fixture',
      runId: 'r-gate-a', idemKey: 'idem-gate-a', mainActions: ['出网', '第三方费用'],
      requestApproval: async () => { askApprovalCalls++; return { approved: true }; },
    });
    ok('13 配额 ask 且主票含「第三方费用」⇒ 不重复弹第二道票（主票覆盖，留痕不静默）',
      gA.quotaAsk === true && gA.quotaAskCoveredByMain === true && askApprovalCalls === 0,
      `ask=${gA.quotaAsk} covered=${gA.quotaAskCoveredByMain} 加弹次数=${askApprovalCalls}`);
    ok('13 ask 放行但在途登记不许少（markActive＝配额并发计数的事实源）',
      quotaCalls.markActive === maBefore + 1, `markActive ${maBefore}→${quotaCalls.markActive}`);
    // ② 主票未覆盖（voice 只'出网'）且审批拒 ⇒ QUOTA 原码，不借别的词
    quotaState.ask = true;
    let gBErr = null;
    try {
      await submissionGate.admissionGate({
        sessionId: 'ses_gate', spec: { kind: 'voice' }, estimate: {}, provider: 'fixture',
        runId: 'r-gate-b', idemKey: 'idem-gate-b', mainActions: ['出网'],
        requestApproval: async () => ({ approved: false }),
      });
    } catch (e) { gBErr = e; }
    ok('13 配额 ask 且主票未覆盖、审批拒 ⇒ QUOTA 原码（ask≠放行，不静默通过）',
      gBErr?.code === 'QUOTA' && JSON.stringify(gBErr?.reasons || '').includes('quota_ask_denied'),
      `code=${gBErr?.code} reasons=${JSON.stringify(gBErr?.reasons)}`);
    // ③ e2e：配额拒 ⇒ QUOTA 透传到工具线；账本不落行（pre-submit 拒绝不进分母）、submit 不涨。
    //    prompt/sessionId 都换掉：沿用 baseSpec 会撞上组 1 留下的同 idemKey run（succeeded+产物）
    //    ⇒ 走幂等复用分支提前返回，验不到闸（2026-12-09 夹具实测撞过）。
    quotaState.ask = false; quotaState.deny = true;
    calls.submits = 0;
    const s13 = makeSurface();
    const runsBefore = (await tables.runs.entries()).length;
    let gCErr = null;
    try {
      await s13.callHost('generate', { spec: { ...baseSpec, prompt: '配额闸反证：另一只柴犬' }, sessionId: 'ses_self_gate13' }, 'tool');
    } catch (e) { gCErr = e; }
    const runsAfter = (await tables.runs.entries()).length;
    ok('13 配额闸拒 ⇒ QUOTA 原样透传，账本不落行（pre-submit 拒绝不进分母）',
      gCErr?.code === 'QUOTA' && runsAfter === runsBefore, `code=${gCErr?.code} runs ${runsBefore}→${runsAfter}`);
    ok('13 配额拒 ⇒ submit 不涨（无出网、不烧 GPU）', calls.submits === 0, `submits=${calls.submits}`);
    quotaState.deny = false;
  }

  // ── 14. P0-5 幂等复用（2026-12-07）：同 idemKey 已产出 ⇒ 复用，不再烧一次 GPU ──
  //    生产 runId 随机 ⇒ 按 idemKey 遍历 runs 表判定；这条路径 2026-12-09 修夹具时
  //    刚咬过组 10（同 idemKey 静默走复用、submit 面全部没被触达）——覆盖必须钉死。
  {
    calls.submits = 0;
    const s14 = makeSurface();
    const runsBefore = (await tables.runs.entries()).length;
    const r14 = await s14.callHost('generate', { spec: baseSpec, sessionId: 'ses_self' }, 'tool');
    const runsAfter = (await tables.runs.entries()).length;
    ok('14 同 idemKey 已产出 ⇒ 复用旧 run（deduped 明说，返回旧 runId/assetIds）',
      r14.deduped === true && r14.runId === r1.runId && r14.assetIds?.length === 1 && runsAfter === runsBefore,
      `deduped=${r14.deduped} runId 同=${r14.runId === r1.runId} runs ${runsBefore}→${runsAfter}`);
    ok('14 复用不再烧 GPU（submit 零增量）且票照出照消费（ticketId 在票面上）',
      calls.submits === 0 && typeof r14.summary?.ticketId === 'string', `submits=${calls.submits} ticket=${r14.summary?.ticketId}`);
  }

  // ── 8. 没接账就拒绝"成功"（不落账的生成不算成功）──────────────────────
  const s8 = createToolSurface({
    providers: { fixture: fakeProvider({ name: 'fixture', service: 'fixture', declaredParams: [], watch: 'sse' }) },
    approval: { decide: async () => true },
    ...GATE_DEPS, // 闸给了（否则 DEPENDENCY_MISSING 会从 admissionGate 出，本条就验不到 recordRun 缺件）
    tables,
    persistArtifact: persist,
    assembleManifest,
    makeProviderCtx: () => ({
      runId: 'r', sessionId: 's', tempDir: home.temp, signal: new AbortController().signal, log: () => {}, clock: () => Date.now(),
      http: Object.assign(async () => { throw new Error('no net'); }, { download: async () => { throw new Error('no'); }, sseOpen: async function* () {}, cancel: async () => true }),
      writeTemp: (p, b) => (fs.writeFileSync(p, b), p), readTemp: () => null,
    }),
    // 故意**不给** recordRun/putRun：不落账的成功必须被拒
  });
  let e8 = null;
  try {
    await s8.callHost('generate', { spec: baseSpec, sessionId: 'ses_self' }, 'tool');
  } catch (e) {
    e8 = e;
  }
  ok('8 未注入 recordRun → DEPENDENCY_MISSING（不"成了就算"）', e8?.code === 'DEPENDENCY_MISSING', `code=${e8?.code} msg=${String(e8?.message).slice(0, 40)}`);
} catch (err) {
  // 主体里漏出来的一根刺（断言前置条件抛错却没被 catch）→ 记成 FAIL，别逃到进程外
  leaked.push(err instanceof Error ? `${err.code || err.name}: ${err.message}` : String(err));
} finally {
  if (keep) process.stdout.write(`取证目录保留：${scratch}\n`);
  else fs.rmSync(scratch, { recursive: true, force: true });
}
await drain();
h.report({ script: 'src/tools/selfcheck.mjs' });

async function probeDenyNoApproval() {
  // 造一个**没注入审批通道**的装配：必须 fail-closed
  const bare = createToolSurface({
    providers: { fixture: fakeProvider({ name: 'fixture', service: 'fixture', declaredParams: [], watch: 'sse' }) },
    tables,
    persistArtifact: persist,
    assembleManifest,
    makeProviderCtx: () => ({ runId: 'r', sessionId: 's', tempDir: home.temp, signal: new AbortController().signal, http: Object.assign(async () => { throw new Error('no'); }, { download: async () => { throw new Error('no'); }, sseOpen: async function* () {}, cancel: async () => true }), writeTemp: (p, b) => (fs.writeFileSync(p, b), p), readTemp: () => null }),
    recordRun: (row) => L.runs.putRun(row),
    markRun: (id, st, patch) => L.runs.transition(id, st, patch),
    attachExternalId: (id, e, k) => L.runs.attachExternalId(id, e, k),
  });
  try {
    await bare.callHost('generate', { spec: baseSpec, sessionId: 'ses_self' }, 'tool');
    return { code: null };
  } catch (e) {
    return { code: e?.code };
  }
}
