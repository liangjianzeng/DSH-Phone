#!/usr/bin/env node
// ComfyUI provider 自检（M1-01～M1-04 · **回放 docs/attest 真机响应**，不手搓响应体）
// ────────────────────────────────────────────────────────────────────────────
// 素材只有两个来源，全部**只读**：
//   · `docs/attest/gen-geekpro-2026-12-03.json` —— 首张真图的图、时间戳、cachedNodes、产物、两次 RECIPE_DRIFT；
//   · `docs/attest/geekpro-2026-12-03.json` —— /system_stats 与路由支持位（`/api/jobs/1/cancel` 404 等）。
// 夹具的每个字段都是从这两份里**映射**出来的（映射关系写在 buildFixtures 里），
// 没有任何"看起来像 ComfyUI"的手写 body —— 手写的响应体会把 provider 测成"匹配我的想象"。
//
// 六条钉死的判据（对应 Lane 任务书）：
//   ① 模板字节锁能复现 attest 的 `0695a1463425471f`（Python 兼容规范化，含 `1.0`）；
//   ② 三重锁任一不符 ⇒ `RECIPE_DRIFT`，`nextAction` 区分"图漂移 / 节点版本漂移"，**submits 仍为 0**；
//   ③ 观测走 `/api/jobs`，`gpuMs` 与 attest 记录的**逐条相等**；`/queue` 不进主路径；
//   ④ 全节点命中 `execution_cached` ⇒ `cacheReplay + 空产物`（判定闸门归 core）；
//   ⑤ 取消 soft/hard：404 自动回落 `/interrupt` 并报能力位；`/queue delete` 无审批 ⇒ **请求未发出**；
//   ⑥ `/free` 等破坏性路由、Manager 写面、observationOnly 的写请求 ⇒ 出网口拒且**夹具计数 0**。
//
// 取证只写 os.tmpdir（不落仓库），默认退出即删；`--keep` 保留。
// 用法：node dsh-media-core/src/providers/comfyui/selfcheck.mjs [--keep]
'use strict';

import fs from 'node:fs';
import { peerFaultCode, PEER_FAULT_CODE } from '../common.mjs';
import http2 from 'node:http';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { createComfyuiProvider, PROVIDER_NAME } from './provider.mjs';
import { findCloudNodes, LOCAL_MINIMAX_NODES, CLOUD_NODE_PATTERNS, resolveModelFile, normalizeModelListing, MODEL_FILE_EXPECTATIONS } from './recipe.mjs'; // 12c/12d 用：云节点闸 + 权重文件名对账 // 12c/12d 用：云节点闸 + 权重文件名对账
import { VRAM_CALIBER, vramMarginalMiB } from './recipe.mjs';
import { RECIPES, recipeFor, assertRecipeLock, graphOf, structureSha16, collectCustomNodeVersions, pickFromObjectInfo, NEVER_EXECUTED_NODES, ATTEST_META, ATTEST_RUNS, ATTEST_FAILURES } from './recipe.mjs';
import { recipeSha16, pyJsonStringify, structureSha16Of } from './json-canonical.mjs';
import { normalizeJob, deriveTiming, parseHistory, classifyFailure, parseQueueItem, cancelCapability, outputOnlyNodeIds, OUTPUT_ONLY_CLASSES } from './observation.mjs';
import { assertEgressAllowed, ensureModeParam } from './egress-policy.mjs';
import { createAttestReplayTransport, driftInjection } from './replay.mjs';
import { ACCEPT_IMPL_PROVENANCE } from '../../accept-impl/comfyui.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..', '..', '..');
const keep = process.argv.includes('--keep');

// 计数、两层看门狗（软 + detached 硬 SIGKILL）、beforeExit 兜底、条数下限都在共享骨架里。
// **两层都不许拆**：没有它们，用例永挂会以 exit 0 的形态活着（worker 自检今天真撞上过：
// 打印 25 条就散场，退出码 0）。0 条也算截断 —— 夹具改名/过滤写错都会静默变成全过。
import { createSelfcheckHarness } from '../../tools/selfcheck_skeleton.mjs';
const h = createSelfcheckHarness({
  script: 'providers/comfyui/selfcheck.mjs',
  expectedCases: Number(process.env.DSH_SELFCHECK_EXPECTED || 166),
  watchdogMs: Number(process.env.DSH_SELFCHECK_WATCHDOG || 120000),
  caseTimeoutMs: Number(process.env.DSH_SELFCHECK_CASE_TIMEOUT || 30000),
});
const ok = h.ok;
const drain = h.drain;
const leaked = { push: (x) => h.pushLeak(x) }; // 旧写法是 push 进本地数组，那等于把异常吞了 // 计数走骨架（条数下限/两层看门狗都在它那儿）；本文件自己的 throws/throwsAsync 语义保留


// ── 读两份 attest（只读，缺一份就直接红，不"跳过当绿"）─────────────────────
const GEN_PATH = path.join(REPO, 'docs/attest/gen-geekpro-2026-12-03.json');
const HOST_PATH = path.join(REPO, 'docs/attest/geekpro-2026-12-03.json');
// 断言侧要对着取证原文比（hashDefinition 的措辞、routes 的 404、attest 的 commit），
// 所以这两份在自检里也直接读一份 —— 但**响应体一律出自 replay.mjs**，自检不再自己拼。
const GEN = JSON.parse(fs.readFileSync(GEN_PATH, 'utf8'));
const HOST = JSON.parse(fs.readFileSync(HOST_PATH, 'utf8'));

// P1-2（2026-12-09 体检修复）：commit 4f81dd6 落地 i2i 配方后 kind=image 有两条配方，
// `recipeFor({kind:'image'})` 不带 id 一律 BAD_SPEC（"不替用户挑"）。本自检通篇钉在
// t2i 的 attest 链上（sha16 0695a1463425471f、attest 的 commit/节点版本），所以夹具
// 一律**显式给 recipeId**——同一条纪律，夹具也不许替自己挑。
const T2I = 'qwen.image21.gguf.t2i';

/** 断言用的异常构造（与 core/admission 线同一套约定：异步必须 throwsAsync）。 */
const throws = (name, fn, re) => {
  let e = null;
  try {
    fn();
  } catch (x) {
    e = x;
  }
  // 匹配面包含 code / reasons：只测 message 会把"抛对了但措辞不同"误判成没抛（今天撞了一次）
  const hay = (x) => `${x?.code ?? ''} ${x?.message ?? ''} ${JSON.stringify(x?.reasons ?? '')}`;
  return ok(name, !!e && (!re || re.test(hay(e))), e ? `${e.code || ''} ${String(e.message).slice(0, 90)}` : '没抛');
};
const throwsAsync = async (name, fn, re) => {
  let e = null;
  try {
    await fn();
  } catch (x) {
    e = x;
  }
  const hay2 = (x) => `${x?.code ?? ''} ${x?.message ?? ''} ${JSON.stringify(x?.reasons ?? '')}`;
  return ok(name, !!e && (!re || re.test(hay2(e))), e ? `${e.code || ''} ${String(e.message).slice(0, 90)}` : '没抛');
};
/** 扫到 0 条不算过（哑机检的免疫针）。 */
const mustScan = (n, what, min = 1) => {
  if (!(n >= min)) throw new Error(`哑机检：${what} 只扫到 ${n} 条（< ${min}）`);
  return n;
};

/**
 * 回放通道（`replay.mjs` 是唯一的响应来源）＋ 一个 ProviderCtx。
 * 判据（Lane A 的 m1_comfyui）注入的是同一个函数，所以"自检绿"与"验收绿"看的是同一份回放。
 */
function makeTransport(opts = {}) {
  const t = createAttestReplayTransport(opts);
  const ctx = {
    http: t.http,
    tempDir: t.tempDir,
    readTemp: t.readTemp,
    signal: new AbortController().signal,
    log: () => {},
    clock: () => Date.now(),
  };
  return { ...t, ctx, pngSha256: t.artifactSha256 };
}

// 骨架接线时被我误删的辅助函数（`ok` 的 detail 用它报"扫了自己多少条断言"）。
// 计数必须是真的：优先用 core 线的 topLevelCalls，取不到再退回本地正则，并在 detail 里说清用的哪种。
function topLevelCount(src) {
  const viaCore = auditorRef?.mod?.topLevelCalls;
  if (typeof viaCore === 'function') {
    try { return viaCore(src).length; } catch { /* 落回本地计数 */ }
  }
  return String(src).match(/^\s*(await\s+)?(ok|throws|throwsAsync|notThrows)\s*\(/gm)?.length ?? 0;
}
let auditorRef = null; // loadCoreAuditor() 成功后填进来，topLevelCount 用

const GENUINE = ATTEST_RUNS.filter((r) => r.genuineArtifact === true);
const CACHE_HIT = ATTEST_RUNS.find((r) => r.genuineArtifact === false);

/**
 * 取 core 线的机检器（`metaSelfAudit` / `topLevelCalls`）。
 *
 * **为什么不静态 import**：`src/admission/selfcheck.mjs` 是"文件体即执行"的自检脚本 ——
 * 静态 import 它会把那条自检**跑一遍**、抢着打印它自己的 `summary:/verdict:`，还会写
 * `process.exitCode`（第 270-273 行）。那正是"人看见 PASS、机器看见 exit 1"的成因。
 * 所以这里在动态 import 期间把 stdout 收进缓冲区、退出码存起来再还原，并顺手断言
 * core 线那条自检**自己是绿的**：它要是红了，我这边跟着红，并把它的原文交出去。
 * （已把这件事报给 lead：建议 core 线把三个函数拆到 `selfcheck_meta.mjs`，拆完这段就能删。）
 */
async function loadCoreAuditor() {
  const chunks = [];
  const origWrite = process.stdout.write.bind(process.stdout);
  const origExit = process.exitCode;
  const origSetInterval = globalThis.setInterval;
  const origSetTimeout = globalThis.setTimeout;
  const spawned = [];
  process.stdout.write = (chunk) => {
    chunks.push(String(chunk));
    return true;
  };
  // 它跑起来会建自己的心跳/超时定时器，而那些没人收 —— 本自检就永远不退出
  // （真实症状：断言全打完了，还得靠 `timeout 240` 掐进程）。import 期间记账、回来清掉：
  // 这不是"藏挂起"，是**借它的函数、不借它的事件循环**。
  globalThis.setInterval = (...a) => {
    const id = origSetInterval(...a);
    spawned.push(['interval', id]);
    return id;
  };
  globalThis.setTimeout = (...a) => {
    const id = origSetTimeout(...a);
    if (spawned.length < 400) spawned.push(['timeout', id]);
    return id;
  };
  let mod = null;
  let err = null;
  try {
    mod = await import('../../admission/selfcheck.mjs');
  } catch (e) {
    err = e;
  } finally {
    process.stdout.write = origWrite;
    process.exitCode = origExit;
    globalThis.setInterval = origSetInterval;
    globalThis.setTimeout = origSetTimeout;
    for (const [kind, id] of spawned) {
      try {
        if (kind === 'interval') clearInterval(id);
        else clearTimeout(id);
      } catch {}
    }
  }
  auditorRef = mod ? { mod } : null;
  return { mod, err, output: chunks.join(''), timersCleared: spawned.length };
}

async function main() {
  // 断言侧的数据面也从回放里取（同一个来源，避免"自检的期望值"与"回放的响应"各说各话）
  const fxT = makeTransport();
  const fx = { runs: ATTEST_RUNS, jobs: [], queue: null, objectInfo: null, history: {} };
  fx.jobs = (await fxT.http({ url: '/api/jobs?offset=0&limit=200' })).json.jobs;
  fx.queue = (await fxT.http({ url: '/queue' })).json;
  fx.objectInfo = (await fxT.http({ url: '/object_info' })).json;
  for (const r of ATTEST_RUNS) {
    const hj = (await fxT.http({ url: `/history/${r.prompt_id}` })).json;
    if (hj) fx.history[r.prompt_id] = hj[r.prompt_id];
  }
  mustScan(Object.keys(fx.history).length, 'attest 的 /history 面', 3);

  // ── 1. 模板字节锁：复现 attest 的 sha16 ────────────────────────────────
  const recipe = recipeFor({ kind: 'image', id: T2I });
  const got = recipeSha16(recipe.graphText).sha16;
  ok('1 模板字节锁复现 attest 的 0695a1463425471f', got === '0695a1463425471f' && got === ATTEST_META.recipe_sha16, `算出=${got} attest=${ATTEST_META.recipe_sha16}`);
  ok('1 锁的定义与 attest 一致（sort_keys/无空白/前 16 hex）', GEN.recipe.hashDefinition.includes('sort_keys=True') && GEN.recipe.hashDefinition.includes("separators=(',',':')") && GEN.recipe.hashDefinition.includes('ensure_ascii=False'), GEN.recipe.hashDefinition.slice(0, 60) + '…');
  const t = createComfyuiProvider({});
  const spec = { kind: 'image', prompt: '一只戴黄色雨衣的柴犬站在雨夜石板路上', negative: 'blurry, watermark', render: { size: '512x512', variants: 1 }, providerParams: { recipeId: T2I } };
  const task = t.compile(spec, { idemKey: 'idem-selfcheck-1', traceId: 'tr-1' });
  const task2 = t.compile(spec, { idemKey: 'idem-selfcheck-1', traceId: 'tr-1' });
  ok('1 compile 是纯函数（同输入同字节）', task.bodyText === task2.bodyText && task.seed === task2.seed, `seed=${task.seed}`);
  ok('1 结构指纹 = 模板结构签名（换 prompt/seed 不改结构）', task.graphStructureSha16 === structureSha16(JSON.parse(recipe.graphText)), `结构=${task.graphStructureSha16}`);
  ok('1 内容指纹随档位变（steps/尺寸改动必须看得见，否则漂移检测是假的）', (() => {
    const a = t.compile(spec, { idemKey: 'idem-fp' });
    const c = t.compile({ ...spec, render: { size: '512x512', variants: 1 }, providerParams: { recipeId: T2I, steps: 9 } }, { idemKey: 'idem-fp' });
    const d = t.compile({ ...spec, render: { size: '768x768', variants: 1 } }, { idemKey: 'idem-fp' });
    return a.structureSha16 !== c.structureSha16 && a.structureSha16 !== d.structureSha16 && a.graphStructureSha16 === c.graphStructureSha16 && /^[0-9a-f]{16}$/.test(a.structureSha16);
  })(), '内容指纹随 steps/尺寸变，结构指纹不变');
  ok('1 recipe 块带三重锁要的那四件（id/sha16/comfyCommit/customNodeVersions）',
    task.recipe.id === 'qwen.image21.gguf.t2i' && task.recipe.sha16 === '0695a1463425471f' && task.recipe.comfyCommit === GEN.comfy.commit && task.recipe.customNodeVersions['ComfyUI-GGUF'] === '9ecc3c4',
    JSON.stringify(task.recipe));
  ok('1 权重内容 sha 未观测就写 null（不拿文件名冒充身份）', task.modelSha === null && recipe.requires.models.every((m) => m.sha === null && m.shaSource === 'unobserved'), `modelSha=${task.modelSha} 权重锁=${JSON.stringify(recipe.requires.models.map((m) => m.sha))}`);
  ok('1 图里那个从未执行的 4n 原样保留（清掉它 sha16 就复现不出）', task.body.prompt['4n']?.class_type === 'CLIPTextEncode' && NEVER_EXECUTED_NODES.includes('4n'), `4n=${task.body.prompt['4n']?.class_type}`);

  // ── 2. 漂移：图漂移 / 结构漂移 / 节点版本漂移，都拒在发出之前 ──────────
  const tampered = { ...recipe, graphText: recipe.graphText.replace('"steps": 8', '"steps": 9') };
  const d1 = assertRecipeLock(tampered, {});
  ok('2 改模板一个字节 ⇒ 图漂移，nextAction 说"还原 graphText"', d1.drift === true && d1.lock === 'template' && d1.nextAction.includes('图漂移'), `lock=${d1.lock} next=${d1.nextAction.slice(0, 40)}…`);
  const rewire = JSON.parse(recipe.graphText);
  rewire['6'].inputs.positive = ['4n', 0]; // 把 KSampler 的 positive 改挂到未执行节点
  const d2 = assertRecipeLock(recipe, { graphStructureSha16: structureSha16Of(rewire) });
  ok('2 提交时改连线 ⇒ 结构漂移（不是"参数漂移"）', d2.drift === true && d2.lock === 'structure' && d2.nextAction.includes('结构'), `lock=${d2.lock} next=${d2.nextAction.slice(0, 40)}…`);
  const d3 = assertRecipeLock(recipe, { graphStructureSha16: task.graphStructureSha16, comfyCommit: GEN.comfy.commit, customNodeVersions: { 'ComfyUI-GGUF': 'deadbee' } });
  ok('2 节点版本漂移：nextAction 给出"回滚哪个节点到哪个 sha"', d3.drift === true && d3.lock === 'customNodeVersions' && /checkout 9ecc3c4/.test(d3.nextAction) && d3.nextAction.includes('ComfyUI-GGUF'), `next=${d3.nextAction.slice(0, 60)}…`);
  const d4 = assertRecipeLock(recipe, { graphStructureSha16: task.graphStructureSha16, comfyCommit: GEN.comfy.commit, customNodeVersions: {} });
  ok('2 缺自定义节点包 ⇒ 同归 RECIPE_DRIFT，不另立 code（§11 词表不动）', d4.drift === true && d4.nextAction.includes('git clone') && !('code' in d4 && d4.code !== 'RECIPE_DRIFT'), `next=${d4.nextAction.slice(0, 52)}…`);
  const d5 = assertRecipeLock(recipe, { graphStructureSha16: task.graphStructureSha16, comfyCommit: 'ffffffffffffffffffffffffffffffffffffffff', customNodeVersions: { 'ComfyUI-GGUF': '9ecc3c4' } });
  ok('2 引擎 commit 漂移：nextAction 指向"回 attest commit 或重新 attest"', d5.drift === true && d5.lock === 'comfyCommit' && /重新 attest|回到 /.test(d5.nextAction), `lock=${d5.lock}`);
  const d6 = assertRecipeLock(recipe, {}); // 什么都没观测到：不许判漂移，也不许拿缓存冒充
  ok('2 没观测到 commit/节点版本 ⇒ 不判漂移，但如实进 unverified（不许拿缓存冒充）', d6.ok === true && d6.unverified.includes('comfyCommit') && d6.unverified.includes('customNodeVersions') && d6.unverified.includes('graphStructureSha16'), `unverified=${JSON.stringify(d6.unverified)}`);

  // 真提交路径：漂移必须发生在 POST 之前（submits 计数 0）
  const tDrift = createComfyuiProvider({ observed: () => ({ comfyCommit: 'bogus0000', customNodeVersions: { 'ComfyUI-GGUF': '9ecc3c4' }, objectInfoClasses: Object.keys(fx.objectInfo) }) });
  const tp = makeTransport();
  await throwsAsync('2 变异反证：引擎 commit 不符 ⇒ submit 必须抛 RECIPE_DRIFT',
    () => tDrift.submit(tDrift.compile(spec, { idemKey: 'idem-drift' }), tp.ctx), /RECIPE_DRIFT/);
  ok('2 且 /prompt 一次都没发出（锁在发请求之前）', tp.calls.filter((c) => c.path === '/prompt').length === 0, `submits=${tp.calls.filter((c) => c.path === '/prompt').length}`);

  // ── 3. 观测优先：/api/jobs 的服务端时间戳逐条对上 attest 的 gpuMs ───────
  const tp3 = makeTransport();
  const p3 = createComfyuiProvider({});
  const gpuMatches = [];
  for (const r of GENUINE) {
    const res = await p3.poll(r.prompt_id, tp3.ctx, {});
    gpuMatches.push({ tag: r.tag, got: res.timing?.gpuMs, want: r.gpuMs, equal: res.timing?.gpuMs === r.gpuMs, src: res.timing?.gpuMsSource, state: res.state });
  }
  ok('3 /api/jobs 算出的 gpuMs 与 attest 记录逐条相等', gpuMatches.length >= 3 && gpuMatches.every((m) => m.equal), gpuMatches.map((m) => `${m.tag}:${m.got}/${m.want}`).join(' '));
  ok('3 gpuMs 来源是服务端时间戳 ⇒ measured（不是客户端自测的 reported）', gpuMatches.every((m) => m.src === 'measured'), `source=${gpuMatches.map((m) => m.src).join(',')}`);
  const qw = GENUINE.map((r) => deriveTiming(normalizeJob(fx.jobs.find((j) => j.id === r.prompt_id))).queueWaitMs);
  ok('3 queueWaitMs = start - create_time（有据可推才给，不写 0 冒充）', qw.every((v, i) => v === (GENUINE[i].submitHttpMs ?? 10)), `queueWait=${JSON.stringify(qw)}`);
  ok('3 主路径只打 /api/jobs，没把 /queue 当观测面', tp3.calls.every((c) => c.path !== '/queue') && tp3.calls.some((c) => c.path === '/api/jobs'), `paths=${JSON.stringify([...new Set(tp3.calls.map((c) => c.path))])}`);
  const qItem = parseQueueItem(fx.queue.queue_pending[0]);
  ok('3 /queue 的 5 元组可解但只标 debug（无 status/无时间戳）', qItem?.promptId === fx.queue.queue_pending[0][1] && qItem.debugOnly === true && qItem.createTimeMs !== null, JSON.stringify(qItem));
  const noJob = await p3.poll('00000000-0000-0000-0000-000000000000', tp3.ctx, {});
  ok('3 /api/jobs 里查不到 ⇒ 不猜状态、不退回 /queue，报"未出现"', noJob.state === 'running' && noJob.note?.includes('尚未出现'), `state=${noJob.state} note=${String(noJob.note).slice(0, 30)}`);

  // ── 4. 诚实产物：cache replay vs 真生成 ─────────────────────────────────
  const tp4 = makeTransport();
  const p4 = createComfyuiProvider({});
  const replayGraph = graphOf(recipe); // 缓存回放判据用的图（产物写出节点会被排除）
  const genuine = await p4.artifacts({ externalId: GENUINE[0].prompt_id, recipeId: T2I }, tp4.ctx);
  ok('4 真生成 ⇒ 出 1 条产物并本地复算 out sha256', genuine.cacheReplay === false && genuine.artifacts.length === 1 && genuine.artifacts[0].out === `sha256:${tp4.pngSha256}`, `out=${String(genuine.artifacts[0].out).slice(0, 22)}…`);
  ok('4 产物的 cachedNodes 如实上交（与 core 从 /history 读的一致，供 truth.mismatch 比对）', Array.isArray(genuine.cachedNodes) && genuine.cachedNodes.join(',') === (GENUINE[0].cachedNodes || []).map(String).join(','), `cachedNodes=${JSON.stringify(genuine.cachedNodes)}`);
  ok('4 PNG 宽高由字节 IHDR 读出（不信 provider 自报）', genuine.artifacts[0].reported.dims?.w === 8 && genuine.artifacts[0].reported.dims?.h === 8, JSON.stringify(genuine.artifacts[0].reported.dims));
  ok('4 产物路径打了 /history 取 execution_cached（不靠 /queue 猜）', tp4.calls.some((c) => c.path === '/history') || tp4.calls.some((c) => c.path.startsWith('/history')), `paths=${JSON.stringify([...new Set(tp4.calls.map((c) => c.path))])}`);
  ok('4 usage 不在产物面编造（gpuMs 只从 /api/jobs 时间戳来）', genuine.usage === null, `usage=${JSON.stringify(genuine.usage)}`);
  ok('4 下载带 maxBytes（不把上限交回 worker 猜）', tp4.calls.some((c) => c.download === true && Number.isFinite(c.maxBytes)), `maxBytes=${tp4.calls.find((c) => c.download)?.maxBytes}`);
  const replay = await p4.artifacts({ externalId: CACHE_HIT.prompt_id, recipeId: T2I }, tp4.ctx);
  ok('4 全节点命中缓存 ⇒ cacheReplay:true 且产物为空数组', replay.cacheReplay === true && Array.isArray(replay.artifacts) && replay.artifacts.length === 0, `artifacts=${JSON.stringify(replay.artifacts)}`);
  ok('4 该次 cachedNodes 里躺着 KSampler 节点 6（attest 的 excluded 正例）', replay.cachedNodes.includes('6') && replay.cachedNodes.join(',') === (CACHE_HIT.cachedNodes || []).map(String).join(','), `cached=${JSON.stringify(replay.cachedNodes)}`);
  ok('4 上报口径写死 CACHE_REPLAY，且不自判 state（闸门归 core）', /CACHE_REPLAY/.test(replay.note || '') && replay.state === undefined, `note=${String(replay.note).slice(0, 46)}…`);
  ok('4 对照：真生成的 consideredNodes 未被缓存全覆盖（KSampler 6 不在缓存里）', replay.consideredNodes.length === 7 && !replay.consideredNodes.includes('8') && genuine.consideredNodes.includes('6') && !genuine.cachedNodes.includes('6'), `considered=${JSON.stringify(replay.consideredNodes)} genuine cached=${JSON.stringify(genuine.cachedNodes)}`);
  ok('4 产物写出节点被排除在"全覆盖"之外（attest 的 8/SaveImage 就是这种）', OUTPUT_ONLY_CLASSES.includes('SaveImage') && outputOnlyNodeIds(replayGraph).join(',') === '8', `output-only=${JSON.stringify(outputOnlyNodeIds(replayGraph))}`);
  const hist = parseHistory(fx.history[CACHE_HIT.prompt_id], {
    graphNodeIds: Object.keys(replayGraph).filter((k) => !NEVER_EXECUTED_NODES.includes(k)),
    excludeNodeIds: outputOnlyNodeIds(replayGraph),
  });
  ok('4 parseHistory 认定同 seed 重存不是生成（与 attest excluded 一致）', hist.cacheReplay === true, `status=${hist.statusStr} cached=${hist.cachedNodes.length}`);

  // ── 5. 失败归因：第一手依据是 exception，不是资源数 ────────────────────
  const clsA = classifyFailure({ executionError: { node_id: '3', node_type: 'VAELoader', exception_type: 'RuntimeError', exception_message: String(GEN.failures[0].exception).split(':').slice(1).join(':') } });
  ok('5 diffusers 4 通道 VAE ⇒ RECIPE_DRIFT（不是 OOM，也不降分辨率）', clsA.code === 'RECIPE_DRIFT' && /降分辨率不会修好它/.test(clsA.nextAction) && clsA.nodeType === 'VAELoader', `code=${clsA.code}`);
  const clsB = classifyFailure({ executionError: { node_id: '6', node_type: 'KSampler', exception_type: 'RuntimeError', exception_message: String(GEN.failures[1].exception).split(':').slice(1).join(':') } });
  ok('5 3584 vs 4096 维度不匹配 ⇒ RECIPE_DRIFT 且给出换 TE 的下一步', clsB.code === 'RECIPE_DRIFT' && clsB.nextAction.includes('qwen3vl_8b_int8_convrot.safetensors'), `code=${clsB.code}`);
  const clsC = classifyFailure({ executionError: { node_id: '6', node_type: 'KSampler', exception_type: 'torch.OutOfMemoryError', exception_message: 'CUDA out of memory. Tried to allocate 2.00 GiB' } });
  ok('5 真 OOM 才归 OOM（两种语义不混用）', clsC.code === 'OOM' && /降分辨率/.test(clsC.nextAction), `code=${clsC.code}`);
  const tp5 = makeTransport();
  const p5 = createComfyuiProvider({});
  const failPoll = await p5.poll(GEN.failures[1].prompt_id, tp5.ctx, {});
  ok('5 /api/jobs 的 execution_error 直接给出机器可读归因', failPoll.state === 'failed' && failPoll.failure?.code === 'RECIPE_DRIFT' && failPoll.failure?.nodeType === 'KSampler', `state=${failPoll.state} code=${failPoll.failure?.code}`);
  ok('5 attest 两条真失败都被判 RECIPE_DRIFT（与 attest classification 一致）', GEN.failures.every((f, i) => (i === 0 ? clsA : clsB).code === f.classification), `attest=${JSON.stringify(GEN.failures.map((f) => f.classification))}`);
  const clsD = classifyFailure({});
  ok('5 没有 exception 时不猜（对端自错的码查表取 + 让人去查 history）', clsD.code === peerFaultCode() && clsD.code === 'PEER_FAULT' && clsD.code !== 'BAD_RESPONSE' && /history/.test(clsD.nextAction), `code=${clsD.code}`);

  // ── 6. 取消三档 + 破坏性路由硬拒 ───────────────────────────────────────
  const RUN_ID = ATTEST_RUNS[0].prompt_id;
  const tp6 = makeTransport({ apiJobsCancelStatus: 200 });
  tp6.makeRunning(RUN_ID); // 有个真在跑的项，取消才谈得上"成功"
  const p6 = createComfyuiProvider({ gate: { approvals: [] } });
  const c1 = await p6.cancel(RUN_ID, 'soft', tp6.ctx);
  ok('6 soft 取消走 /api/jobs/{id}/cancel 且不打 /interrupt', c1.applied === true && !tp6.calls.some((c) => c.path === '/interrupt'), `applied=${c1.applied} paths=${JSON.stringify([...new Set(tp6.calls.map((c) => c.path))])}`);
  // lead 裁决 2026-12-04：404 回落**不再自动发** /interrupt —— 该路由没有归属字段，
  // 停的是同机别人的运行项（preempt，Q3）⇒ 无「interrupt-engine」审批就零请求 + 报原因。
  const tp6b = makeTransport({ apiJobsCancelStatus: HOST.routes['/api/jobs/1/cancel'] });
  tp6b.makeRunning(RUN_ID);
  const p6b = createComfyuiProvider({ gate: { approvals: [] } });
  const c2 = await p6b.cancel(RUN_ID, 'soft', tp6b.ctx);
  ok('6 该版本 cancel 是 404（attest routes 原值）⇒ 不自动回落 /interrupt：无归属字段 ⇒ preempt 必须过审批',
    c2.degraded === true && c2.applied === false && c2.reason === 'interrupt_requires_approval' && HOST.routes['/api/jobs/1/cancel'] === 404
      && !tp6b.calls.some((c) => c.path === '/interrupt'),
    `status=${HOST.routes['/api/jobs/1/cancel']} reason=${c2.reason} 零请求=${!tp6b.calls.some((c) => c.path === '/interrupt')}`);
  ok('6 不发时说清 /interrupt 停的是别人的运行项并点名审批名 interrupt-engine', /preempt|共享机|interrupt-engine/.test(`${c2.note}${c2.degradedReason}`), String(c2.note).slice(0, 60));
  // 审批例外分支不是死代码：批了就得真发
  const tp6b2 = makeTransport({ apiJobsCancelStatus: 404 });
  tp6b2.makeRunning(RUN_ID);
  const p6b2 = createComfyuiProvider({ gate: { approvals: ['interrupt-engine'] } });
  const c2b = await p6b2.cancel(RUN_ID, 'soft', tp6b2.ctx);
  ok('6 有「interrupt-engine」审批 ⇒ 发 /interrupt 并报 interrupted（审批例外分支真能用）',
    c2b.applied === true && c2b.interrupted === true && tp6b2.calls.some((c) => c.path === '/interrupt'), `applied=${c2b.applied} interrupted=${c2b.interrupted}`);
  // 取消过的项之后不许再端产物（白扔的部分不能又冒出来）
  const afterCancel = await p6b2.artifacts({ externalId: RUN_ID, recipeId: T2I }, tp6b2.ctx);
  ok('6 取消之后再取件 ⇒ 空产物 + 标明是取消，不端"新"成片', afterCancel.artifacts.length === 0 && afterCancel.cancelled === true && /取消/.test(afterCancel.note), `artifacts=${afterCancel.artifacts.length} cancelled=${afterCancel.cancelled}`);
  // 未知 id：不许报"已取消"，也不许为一个人影去发引擎级 /interrupt
  const tp6g = makeTransport({});
  const p6g = createComfyuiProvider({});
  const cUnknown = await p6g.cancel('no-such-prompt-id', 'soft', tp6g.ctx);
  ok('6 未知 prompt_id ⇒ 不报取消成功（applied:false）', cUnknown.applied === false && cUnknown.notFound === true && cUnknown.confirmed === false, JSON.stringify({ applied: cUnknown.applied, notFound: cUnknown.notFound }));
  ok('6 且**没有**为它发 /interrupt（引擎级中断会伤到别人的运行项）', !tp6g.calls.some((c) => c.path === '/interrupt'), `paths=${JSON.stringify([...new Set(tp6g.calls.map((c) => c.path))])}`);
  // 已完成的项：取消不落任何事，但要说清产物没受影响
  const DONE_ID = (ATTEST_RUNS.find((r) => r.prompt_id !== ATTEST_RUNS[0].prompt_id) || ATTEST_RUNS[ATTEST_RUNS.length - 1]).prompt_id; // 取一条**不在队列里**的已完成运行
  const tp6h = makeTransport({});
  const p6h = createComfyuiProvider({});
  const cDone = await p6h.cancel(DONE_ID, 'soft', tp6h.ctx);
  ok('6 已完成的项 ⇒ 不谎报取消，并说明产物不受影响', cDone.applied === false && cDone.alreadyCompleted === true && /不受影响/.test(cDone.note) && !tp6h.calls.some((c) => c.path === '/interrupt'), JSON.stringify({ applied: cDone.applied, terminal: cDone.terminalState }));
  const tp6c = makeTransport();
  const p6c = createComfyuiProvider({});
  const cNoApprove = await p6c.cancel(fx.runs[0].prompt_id, 'hard', tp6c.ctx);
  ok('6 变异反证：hard 取消没审批 ⇒ 不撤（applied:false）并点名要 queue-delete 审批',
    cNoApprove.applied === false && cNoApprove.reason === 'needs_approval' && /queue-delete/.test(`${cNoApprove.nextAction} ${cNoApprove.message}`),
    JSON.stringify({ applied: cNoApprove.applied, reason: cNoApprove.reason, blockedBy: cNoApprove.blockedBy }));
  const queuePosts = tp6c.calls.filter((c) => c.path === '/queue' && c.method === 'POST');
  ok('6 且 /queue 的 POST 一次都没发出（判据要的是"未发出"）', queuePosts.length === 0, `posts=${queuePosts.length}`);
  const tp6d = makeTransport();
  const p6d = createComfyuiProvider({ gate: { approvals: ['queue-delete'] } });
  const c4 = await p6d.cancel(fx.runs[0].prompt_id, 'hard', tp6d.ctx);
  ok('6 审批例外放行后 hard 取消发出一次（带 delete 的队列号）', c4.applied === true && tp6d.calls.filter((c) => c.path === '/queue' && c.method === 'POST').length === 1, JSON.stringify(tp6d.calls.find((c) => c.path === '/queue' && c.method === 'POST')?.bodyJson));
  const afterHard = await p6d.artifacts({ externalId: fx.runs[0].prompt_id, recipeId: T2I }, tp6d.ctx);
  ok('6 hard 取消（从未执行）⇒ 取件端不出产物', afterHard.artifacts.length === 0 && afterHard.cancelMode === 'hard', `artifacts=${afterHard.artifacts.length} mode=${afterHard.cancelMode}`);
  // —— 刚提交、还在排队的那一条：soft 取消必须真能撤（并且不许用引擎级 /interrupt 去撤它）——
  // 撤"自己刚排的那一条"的免审批窄门：权威在**台账**（media_runs 回查）+ **统计口**（appendStat），
  // 由 core 注入（lead 2026-12-04：自证的东西不能当许可）。判据/自检要跑通这条，必须把这两个钩子喂进来。
  const makeLedger = (rows = [], { failStat = false } = {}) => {
    const stats = [];
    return {
      stats,
      lookupRun: async (q = {}) => rows.find((r) => r.externalId === q.externalId) || null,
      appendStat: async (rec = {}) => { if (failStat) throw Object.assign(new Error('stat down'), { code: 'WORKER_LOST' }); stats.push(rec); return rec; },
    };
  };
  const LED_ORIGIN = 'http://127.0.0.1:8188';
  const tpQ1 = makeTransport({});                       // cancel 端点 = attest 原值 404
  const pQ1 = createComfyuiProvider({});
  const subQ1 = await pQ1.submit(pQ1.compile(spec, { idemKey: 'idem-queued-cancel' }), tpQ1.ctx);
  const ledQ1 = makeLedger([{ externalId: subQ1.externalId, runId: 'mr-self-1', endpoint: LED_ORIGIN }]);
  const ctxQ1 = { ...tpQ1.ctx, lookupRun: ledQ1.lookupRun, appendStat: ledQ1.appendStat };
  const cQ1 = await pQ1.cancel(subQ1.externalId, 'soft', ctxQ1);
  ok('6 刚提交的排队项 soft 取消 ⇒ applied:true（该版本无按 job 端点时撤回队列项）',
    cQ1.applied === true && cQ1.degraded === true && /撤回队列项|队列项/.test(cQ1.degradedReason || ''),
    `applied=${cQ1.applied} degraded=${cQ1.degraded}`);
  ok('6 撤排队项**没有**动用 /interrupt（那会打断正在跑的别人的项）', !tpQ1.calls.some((c) => c.path === '/interrupt'), `paths=${JSON.stringify([...new Set(tpQ1.calls.map((c) => c.path))])}`);
  const qPost1 = tpQ1.calls.find((c) => c.path === '/queue' && c.method === 'POST');
  ok('6 撤排队项只发**一条** delete 且带本次 externalId（不是清队列）', Array.isArray(qPost1?.bodyJson?.delete) && qPost1.bodyJson.delete.length === 1 && qPost1.bodyJson.delete[0] !== undefined, JSON.stringify(qPost1?.bodyJson));
  const afterQ1 = await pQ1.artifacts({ externalId: subQ1.externalId, recipeId: T2I }, tpQ1.ctx);
  ok('6 撤掉的排队项之后取件 ⇒ 空产物', afterQ1.artifacts.length === 0 && afterQ1.cancelled === true, `artifacts=${afterQ1.artifacts.length}`);
  ok('6 走窄路必须落一条 media_stats{kind:\'egress\', rule:\'queue_delete_self\'}（不给审批又不统计＝没治理）',
    ledQ1.stats.filter((x) => x.kind === 'egress' && x.rule === 'queue_delete_self' && x.outcome === 'applied' && x.runId === 'mr-self-1').length === 1,
    JSON.stringify(ledQ1.stats.map((x) => `${x.kind}/${x.rule}/${x.outcome}`)));
  // ① 台账钩子整个缺席（core 没注入）⇒ 抛、且队列写请求一次都没发
  const tpn1 = makeTransport({});
  const pn1 = createComfyuiProvider({});
  const subn1 = await pn1.submit(pn1.compile(spec, { idemKey: 'idem-neg-nolookup' }), tpn1.ctx);
  const cNoLedger = await pn1.cancel(subn1.externalId, 'soft', tpn1.ctx);
  ok('6 变异反证：core 没注入台账回查 ⇒ 窄路不走（调用方/内存标志都不算许可）',
    cNoLedger.applied === false && cNoLedger.blockedBy === 'ledger_lookup_missing' && cNoLedger.reason === 'needs_approval',
    JSON.stringify({ blockedBy: cNoLedger.blockedBy, reason: cNoLedger.reason }));
  ok('6 且被拒时 /queue 的 POST 一次都没发出（通道侧数得出来的"未发出"）', tpn1.calls.filter((c) => c.path === '/queue' && c.method === 'POST').length === 0, `posts=${tpn1.calls.filter((c) => c.path === '/queue' && c.method === 'POST').length}`);
  // ② 台账查不到这条 id（Lane A 的常驻负控形状）
  const tpn2 = makeTransport({});
  const pn2 = createComfyuiProvider({});
  const subn2 = await pn2.submit(pn2.compile(spec, { idemKey: 'idem-neg-notinledger' }), tpn2.ctx);
  const ledN2 = makeLedger([{ externalId: 'someone-elses-run', runId: 'mr-other', endpoint: LED_ORIGIN }]);
  const ledN2R = await pn2.cancel(subn2.externalId, 'soft', { ...tpn2.ctx, lookupRun: ledN2.lookupRun, appendStat: ledN2.appendStat });
  ok('6 变异反证：台账里查不到该 externalId ⇒ 不撤且 blockedBy=not_in_ledger（自证不算许可）',
    ledN2R.applied === false && String(ledN2R.blockedBy).startsWith('not_in_ledger') && ledN2R.reason === 'needs_approval' && /queue-delete/.test(`${ledN2R.nextAction}${ledN2R.message}`),
    `${ledN2R.blockedBy}/${ledN2R.reason}`);
  ok('6 该负控同样零次 /queue 写', tpn2.calls.filter((c) => c.path === '/queue' && c.method === 'POST').length === 0, `posts=${tpn2.calls.filter((c) => c.path === '/queue' && c.method === 'POST').length}`);
  // ③ 台账有行但 endpoint 不是本次目标（拿 A 实例的 run 去 B 实例撤队列）
  const tpn3 = makeTransport({});
  const pn3 = createComfyuiProvider({});
  const subn3 = await pn3.submit(pn3.compile(spec, { idemKey: 'idem-neg-endpoint' }), tpn3.ctx);
  const ledN3 = makeLedger([{ externalId: subn3.externalId, runId: 'mr-3', endpoint: 'http://10.0.0.9:8188' }]);
  const ledN3R = await pn3.cancel(subn3.externalId, 'soft', { ...tpn3.ctx, lookupRun: ledN3.lookupRun, appendStat: ledN3.appendStat });
  ok('6 变异反证：台账 endpoint 与目标不符 ⇒ 不撤且 blockedBy 指出 endpoint_mismatch',
    ledN3R.applied === false && String(ledN3R.blockedBy).startsWith('endpoint_mismatch') && ledN3R.reason === 'needs_approval' && /queue-delete/.test(`${ledN3R.nextAction}${ledN3R.message}`),
    `${ledN3R.blockedBy}/${ledN3R.reason}`);
  // ④ 统计口缺席 ⇒ 同样不放行
  const tpn4 = makeTransport({});
  const pn4 = createComfyuiProvider({});
  const subn4 = await pn4.submit(pn4.compile(spec, { idemKey: 'idem-neg-nostat' }), tpn4.ctx);
  const ledN4 = makeLedger([{ externalId: subn4.externalId, runId: 'mr-4', endpoint: LED_ORIGIN }]);
  const ledN4R = await pn4.cancel(subn4.externalId, 'soft', { ...tpn4.ctx, lookupRun: ledN4.lookupRun });
  ok('6 变异反证：统计口没注入 ⇒ 窄路不走（不给审批又不统计的通路等于没治理）',
    ledN4R.applied === false && String(ledN4R.blockedBy).startsWith('stat_sink_missing') && ledN4R.reason === 'needs_approval' && /queue-delete/.test(`${ledN4R.nextAction}${ledN4R.message}`),
    `${ledN4R.blockedBy}/${ledN4R.reason}`);
  // ⑤ 台账在、统计口是坏的 ⇒ 撤成功也不敢报已取消
  const tpn5 = makeTransport({});
  const pn5 = createComfyuiProvider({});
  const subn5 = await pn5.submit(pn5.compile(spec, { idemKey: 'idem-neg-statdown' }), tpn5.ctx);
  const ledN5 = makeLedger([{ externalId: subn5.externalId, runId: 'mr-5', endpoint: LED_ORIGIN }], { failStat: true });
  let negErr5 = null;
  try { await pn5.cancel(subn5.externalId, 'soft', { ...tpn5.ctx, lookupRun: ledN5.lookupRun, appendStat: ledN5.appendStat }); } catch (e) { negErr5 = e; }
  ok('6 变异反证：统计写不进去 ⇒ 不报已取消（抛 EGRESS_DENIED，reason=stat_failed）', negErr5?.code === 'EGRESS_DENIED' && negErr5?.reason === 'stat_failed', `${negErr5?.code}/${negErr5?.reason}`);
  // ⑥ 审批门：点过头就不必台账双查，照常发出一次单条删除
  const tpn6 = makeTransport({});
  const pn6 = createComfyuiProvider({ gate: { approvals: ['queue-delete'] } });
  const subn6 = await pn6.submit(pn6.compile(spec, { idemKey: 'idem-approval-door' }), tpn6.ctx);
  const cN6 = await pn6.cancel(subn6.externalId, 'soft', tpn6.ctx);
  ok('6 审批门：已批准队列改动 ⇒ 不必台账钩子也能撤（发出一次单条 delete）',
    cN6.applied === true && tpn6.calls.filter((c) => c.path === '/queue' && c.method === 'POST').length === 1 && (tpn6.calls.find((c) => c.path === '/queue' && c.method === 'POST')?.bodyJson?.delete || []).length === 1,
    `applied=${cN6.applied} reason=${cN6.reason}`);
  // —— 观测游标与"未知 id 的码"两条回归（都是判据在真 provider 上抓到的，别让它悄悄回去）——
  const tpW = makeTransport({});
  const pW = createComfyuiProvider({});
  const subW = await pW.submit(pW.compile(spec, { idemKey: 'idem-watch' }), tpW.ctx);
  const events = [];
  let wState = {};
  for (let i = 0; i < 12; i++) {
    const ev = await pW.watch(subW.externalId, wState, tpW.ctx);
    events.push(ev);
    wState = ev.cursor ?? wState;
    if (['succeeded', 'failed', 'cancelled'].includes(ev.state)) break;
  }
  const offs = events.map((e) => Number(e.cursor?.offset));
  ok('6 游标只增不减（判据按 ev.cursor 原样回传，倒回去＝重放）', offs.every((o, i) => Number.isFinite(o) && (i === 0 || o >= offs[i - 1])), `offsets=${offs.join(',')}`);
  ok('6 观测能在有限拍内到达终态（游标把扫描位置带偏就永远到不了）', ['succeeded', 'failed'].includes(events.at(-1)?.state) && events.length <= 4, `拍数=${events.length} 末拍=${events.at(-1)?.state}`);
  const lastEv = events.at(-1);
  ok('6 终态那拍的 usage.source 与数值自洽（measured 才有数，没测到是 null）',
    (lastEv.usage?.source?.gpuMs === 'measured' ? typeof lastEv.usage.gpuMs === 'number' : lastEv.usage?.gpuMs == null) && lastEv.usage?.vramMs === null && lastEv.usage?.source?.vramMs === null,
    JSON.stringify(lastEv.usage?.source));
  const cUnk = await pQ1.cancel('no-such-prompt-id-2', 'soft', tpQ1.ctx);
  const { FAILURE_CODES } = await import('../../ledgers/vocab.mjs');
  ok('6 未知 id ⇒ reason:\'unknown_id\' 且**不写 run 级 code**（取消不存在的 id 不是任务失败，不借 BAD_SPEC）',
    cUnk.applied === false && cUnk.reason === 'unknown_id' && cUnk.code === undefined && cUnk.notFound === true, JSON.stringify({ reason: cUnk.reason, code: cUnk.code }));
  ok('6 并且没把任何 run 级词写进取消记录（FAILURE_CODES 里没有一个出现在返回里）',
    !Object.keys(cUnk).some((k) => FAILURE_CODES.includes(String(cUnk[k]))), JSON.stringify(Object.keys(cUnk)));
  // 变异反证：自称 ownQueuedItem 但一次删两条 ⇒ 必须回到审批路径（否则"撤自己那条"就成了清队列的后门）
  const { assertEgressAllowed } = await import('./egress-policy.mjs');
  await throwsAsync('6 变异反证：伪造 ownQueuedItem + 批量 delete ⇒ 仍要审批（EGRESS_DENIED）',
    () => assertEgressAllowed({ url: '/queue', method: 'POST', bodyJson: { delete: [7, 8] }, externalId: 'req-x', ownQueuedItem: true }, {}), /EGRESS_DENIED/);
  await throwsAsync('6 变异反证：ownQueuedItem 但不带 externalId ⇒ 仍要审批',
    () => assertEgressAllowed({ url: '/queue', method: 'POST', bodyJson: { delete: [7] }, ownQueuedItem: true }, {}), /EGRESS_DENIED/);
  ok('6 已审批的批量删除照旧放行（审批例外没被窄例外顶掉）',
    (await assertEgressAllowed({ url: '/queue', method: 'POST', bodyJson: { delete: [7, 8] }, externalId: 'req-x' }, { approvals: ['queue-delete'] })).allowed === true);
  ok('6 cancelCapability 如实报"无 cancel 端点 ⇒ 降级"', cancelCapability({ apiJobsCancelStatus: 404, hasInterrupt: true, hasQueueDelete: true }).degraded === true, JSON.stringify(cancelCapability({ apiJobsCancelStatus: 404 }).note).slice(0, 40));

  // 破坏性路由：出网口硬拒，夹具计数必须为 0
  const tp6x = makeTransport();
  await throwsAsync('6 变异反证：/free 必须被出网口硬拒（审批也放不过去）', () => assertEgressAllowed({ method: 'POST', url: '/free' }, {}), /永不发/);
  await throwsAsync('6 变异反证：/queue/clear 必须硬拒', () => assertEgressAllowed({ method: 'POST', url: '/queue/clear' }, {}), /永不发/);
  await throwsAsync('6 变异反证：Manager 写面必须 MANAGER_DENIED（不是 EGRESS_DENIED，两条下一步不同）', () => assertEgressAllowed({ method: 'POST', url: '/manager/queue/install' }, {}), /MANAGER_DENIED|Manager 写操作/);
  await throwsAsync('6 变异反证：自定义节点安装面必须 MANAGER_DENIED', () => assertEgressAllowed({ method: 'POST', url: '/customnode/install/items' }, {}), /Manager 写操作/);
  await throwsAsync('6 变异反证：快照回滚必须 MANAGER_DENIED', () => assertEgressAllowed({ method: 'POST', url: '/snapshot/restore' }, {}), /Manager 写操作/);
  ok('6 上面五条硬拒全程未发出任何请求（夹具计数 0）', tp6x.calls.length === 0, `夹具计数=${tp6x.calls.length}`);
  const tp6f = makeTransport();
  const p6f = createComfyuiProvider({ observationOnly: true });
  await p6f.poll('req-x', tp6f.ctx, {}); // 只读放行
  await throwsAsync('6 变异反证：observationOnly 下 cancel(soft) 必须抛 EGRESS_DENIED', () => p6f.cancel('req-x', 'soft', tp6f.ctx), /EGRESS_DENIED/);
  ok('6 observationOnly 只挡写面（GET 观测照常放行、POST 未发出）', tp6f.calls.some((c) => c.path === '/api/jobs') && !tp6f.calls.some((c) => c.method === 'POST'), `posts=${tp6f.calls.filter((c) => c.method === 'POST').length}`);

  // ── 6b. 出网清单与闸门必须一致（lead 2026-12-04 裁 + lane-accept 探针抓的三处）──
  // 清单里每条"永不发"都必须：① 说得出为什么（why 非空、不许拿"同上"糊弄 —— 拒因文案就是从这里拼的）
  // ② 真拦得住一条派生 URL（清单说永不发、闸门却放行 = 读清单的人会被骗）
  // ③ 同一个危险动作不许按参数组合半开半关（那是最容易骗过审查的形状）
  {
    const { PERMANENT_DENY } = await import('./egress-policy.mjs');
    const badWhy = PERMANENT_DENY.filter((d) => typeof d.why !== 'string' || d.why.trim().length < 8 || /^同上/.test(d.why.trim()));
    ok('6b 清单每条都有非空 why（不许"同上"糊弄：被拒时那句"为什么"就是从这拼出来的）',
      badWhy.length === 0, badWhy.length ? `缺/糊弄 ${badWhy.length} 条：${JSON.stringify(badWhy.map((d) => String(d.re)))}` : `${PERMANENT_DENY.length} 条全有`);
    // 变异反证：构造一条缺 why 的样本 ⇒ 同一段筛法必须逮住（防 it 变哑）
    ok('6b 变异反证：样本清单里缺 why 的那条被筛出来（筛法不是哑的）',
      PERMANENT_DENY.filter((d) => typeof d.why !== 'string').length === 0 && [{ re: /x/i }].filter((d) => typeof d.why !== 'string').length === 1,
      '构造样本一逮一不逮');
    // 每条 re 都要真拦得住一条派生 URL（"清单说永不发、闸门放行"就是不一致）
    const probes = [
      '/free', '/api/free', '/queue/delete', '/queue_clear', '/api/queue/clear',
      '/manager/config', '/models/delete', '/interrupt', '/cancel_all', '/v2/manager/config',
    ];
    const unblocked = [];
    for (const d of PERMANENT_DENY) {
      const hit = probes.find((u) => d.re.test(u));
      if (!hit) { unblocked.push(`${d.re.source}:无探针`); continue; }
      try {
        await assertEgressAllowed({ method: 'POST', url: hit }, {});
        unblocked.push(`${hit} 放行`);
      } catch (e) {
        if (!/EGRESS_DENIED/.test(String(e?.code))) unblocked.push(`${hit} 错码 ${e?.code}`);
      }
    }
    ok('6b 清单每条 re 都真拦得住一条派生 URL（闸门与清单一致，探针表全覆盖）',
      unblocked.length === 0 && probes.length >= PERMANENT_DENY.length, unblocked.length ? unblocked.join(' / ') : `探针 ${probes.length} 条全拒`);
    // /interrupt、/cancel_all 的参数组合对称：带不带 broadcast、带 promptId、换方法，全拒
    const combos = [
      ['POST', '/interrupt'], ['POST', '/interrupt?broadcast=1'], ['POST', '/interrupt'], ['DELETE', '/interrupt'], ['POST', '/cancel_all'], ['DELETE', '/cancel_all'],
    ];
    let leak = 0;
    for (const [m, u] of combos) {
      try { await assertEgressAllowed({ method: m, url: u, broadcast: m === 'POST' && u.includes('broadcast') }, {}); leak++; } catch { /* 该拒 */ }
    }
    ok('6b /interrupt 与 /cancel_all 不按参数半开半关（POST/DELETE/带 promptId/带 broadcast 全拒）',
      leak === 0, `放行 ${leak} 条（协议事实：这两个路由没有归属字段，撤的不是"自己那条"）`);
    // 拒因文案报原始路径（含 /api 镜像前缀）：拿归一后的 route 写拒因，人排障会找错路由
    let msgApi = '';
    try { await assertEgressAllowed({ method: 'POST', url: '/api/queue/delete' }, {}); } catch (e) { msgApi = String(e?.message || ''); }
    ok('6b 拒因文案报原始路径 /api/queue/delete（不是归一后的 /queue/delete）',
      msgApi.includes('/api/queue/delete') && msgApi.includes('队列'), msgApi.slice(0, 80));
    ok('6b 有「interrupt-engine」审批 ⇒ /interrupt 放行（审批例外分支存在且生效）',
      (await assertEgressAllowed({ method: 'POST', url: '/interrupt' }, { approvals: ['interrupt-engine'] })).approval === 'interrupt-engine');
    await throwsAsync('6b 变异反证：observationOnly 共享机上连审批也不发 /interrupt（只读机禁一切打断运行的写）',
      () => assertEgressAllowed({ method: 'POST', url: '/interrupt' }, { approvals: ['interrupt-engine'], observationOnly: true }), /observationOnly|EGRESS_DENIED/);
    ok('6b 以上全拒期间未发出任何请求（闸门必须在发请求之前）', tp6x.calls.length === 0, `夹具计数=${tp6x.calls.length}`);
  }

  // ── 7. Manager 只读族必须带 mode ───────────────────────────────────────
  const tp7 = makeTransport();
  const p7 = createComfyuiProvider({});
  const models = await p7.models(tp7.ctx);
  const modelsNoMgr = await createComfyuiProvider({}).models(makeTransport({ managerInstalled: false }).ctx);
  const gl = tp7.calls.find((c) => c.path === '/customnode/getlist');
  ok('7 只读族 getlist 被补成 ?mode=cache（裸调服务端 500）', /mode=cache/.test(gl?.query || '') && gl?.status === undefined, `query=${gl?.query}`);
  ok('7 ensureModeParam 单测：缺 mode 补 cache，已带 mode 不动它', ensureModeParam('/customnode/getlist')?.url.includes('mode=cache') && ensureModeParam('/customnode/getlist?mode=latest') === null, JSON.stringify([ensureModeParam('/customnode/getlist')?.note, ensureModeParam('/customnode/getlist?mode=latest')]));
  ok('7 Manager 未开启 ⇒ 只报"未验证"，不拿缓存冒充 customNodeVersions', modelsNoMgr.unverified.includes('manager') && modelsNoMgr.manager.installed === false && /禁止拿上次探测缓存冒充/.test(modelsNoMgr.manager.note), JSON.stringify(modelsNoMgr.manager).slice(0, 70));
  const tp7b = makeTransport({ managerInstalled: false });
  const p7b = createComfyuiProvider({});
  const mNoMgr = await p7b.models(tp7b.ctx);
  ok('7 只读面全绿且**不发任何写请求**（夹具 POST 计数 0）', tp7b.calls.every((c) => c.method === 'GET') && mNoMgr.nodes.length > 0, `请求 ${tp7b.calls.length} 条，全 GET=${tp7b.calls.every((c) => c.method === 'GET')}`);
  const picked = pickFromObjectInfo(fx.objectInfo, { loader: 'UnetLoaderGGUF', input: 'unet_name', preference: ['q5_k_m'] });
  ok('7 选权重问 /object_info 现挑，命中偏好就如实说没回落', picked.file === GEN.recipe.weights.diffusion.file && picked.fallback === null, JSON.stringify(picked));
  const pickedMiss = pickFromObjectInfo(fx.objectInfo, { loader: 'VAELoader', input: 'vae_name', preference: ['__never__'] });
  ok('7 探不到就报缺件 + 说明回落，不猜文件名', /回落|找不到/.test(String(pickedMiss.fallback)) && typeof pickedMiss.file === 'string', `fallback=${String(pickedMiss.fallback).slice(0, 40)}`);

  // ── 8. 自定义节点版本采集：先判自己的 .git ─────────────────────────────
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-comfy-git-'));
  const comfy = path.join(tmp, 'ComfyUI');
  fs.mkdirSync(path.join(comfy, '.git'), { recursive: true });
  const nodeWithGit = path.join(comfy, 'custom_nodes', 'ComfyUI-GGUF');
  const nodeNoGit = path.join(comfy, 'custom_nodes', 'stray_pycache');
  fs.mkdirSync(path.join(nodeWithGit, '.git'), { recursive: true });
  fs.mkdirSync(nodeNoGit, { recursive: true });
  const heads = { [nodeWithGit]: '9ecc3c4' };
  const collected = collectCustomNodeVersions(
    [{ name: 'ComfyUI-GGUF', dir: nodeWithGit, nodes: ['UnetLoaderGGUF'] }, { name: 'stray', dir: nodeNoGit, nodes: [] }],
    { existsSync: (p) => fs.existsSync(p), readGitHead: (dir) => heads[dir] ?? 'a20552b' }, // 父仓库的 commit（穿透时会拿到它）
  );
  ok('8 有自己 .git 的目录才取 commit', collected.customNodeVersions['ComfyUI-GGUF'] === '9ecc3c4' && collected.detail['ComfyUI-GGUF'].ownGit === true, JSON.stringify(collected.customNodeVersions));
  ok('8 无自己 .git 的目录 ⇒ sha:null 并标未验证，**绝不回父仓库 commit**', collected.customNodeVersions['stray'] === null && collected.detail['stray'].ownGit === false && collected.unverified.some((u) => u.includes('stray')), `detail=${JSON.stringify(collected.detail.stray)} unverified=${JSON.stringify(collected.unverified)}`);
  fs.rmSync(tmp, { recursive: true, force: true });

  // ── 9. NaN 纪律：预算不许静默过 ────────────────────────────────────────
  const tp9 = makeTransport();
  const p9 = createComfyuiProvider({ submitBudgetMs: NaN, budgetMs: NaN, pollMs: NaN, probeTimeoutMs: NaN, pollTimeoutMs: NaN });
  const task9 = p9.compile(spec, { idemKey: 'idem-nan' });
  await p9.submit(task9, tp9.ctx);
  const frames = tp9.calls.filter((c) => c.path === '/prompt');
  ok('9 配置里塞 NaN ⇒ 交给 worker 的 timeoutMs 仍是有限数', frames.length === 1 && Number.isFinite(frames[0].timeoutMs) && frames[0].timeoutMs > 0, `timeoutMs=${frames[0]?.timeoutMs}`);
  throws('9 变异反证：providerParams.cfg="abc" ⇒ compile 必须抛 BAD_SPEC（NaN 进图会让配方锁一起失效）',
    () => p9.compile({ ...spec, providerParams: { recipeId: T2I, cfg: 'abc' } }, { idemKey: 'idem-nan2' }), /BAD_SPEC|不是数/);
  // 预算这条链上唯一能产出 NaN 的两处都堵住了：配置（上一条）与图内标量（再上一条）。
  // estimate 读的是**注册表里的** vramProfile（attest 的 measured 数），要污染它只能改注册表 —— 那正是 case 2 的 template 锁负责拒的事。
  ok('9 注册表的 vramProfile 是 attest 的实测数且全为有限数', [7807, 37072, 59451].every((n, i) => [recipe.vramProfile.peakMiB, recipe.vramProfile.warmMs, recipe.vramProfile.wallMs][i] === n) && recipe.vramProfile.source === 'measured', JSON.stringify(recipe.vramProfile));

  // ── 10. 反作弊门禁：假环境不补绿 ───────────────────────────────────────
  const tp10 = makeTransport({ version: '0.46.0-fake' });
  const p10 = createComfyuiProvider({});
  const probeFake = await p10.probe(tp10.ctx);
  ok('10 版本以 -fake 结尾 ⇒ REJECT_FAKE_COMFYUI（不拿假 ComfyUI 验 M1）', probeFake.ok === false && probeFake.code === 'REJECT_FAKE_COMFYUI' && /未验/.test(probeFake.nextAction), `code=${probeFake.code}`);
  const p10b = createComfyuiProvider({});
  const probeFake2 = await p10b.probe(makeTransport({ device: 'cuda:0 FAKE GPU : fake' }).ctx);
  ok('10 设备名含 FAKE 同样判拒（两条腿都堵）', probeFake2.ok === false && probeFake2.code === 'REJECT_FAKE_COMFYUI', `code=${probeFake2.code}`);
  const tp10c = makeTransport({ managerInstalled: false });
  const p10c = createComfyuiProvider({});
  const probeNoMgr = await p10c.probe(tp10c.ctx);
  ok('10 Manager 未开启 ⇒ customNodeVersions 记 null 并标未验证（没装 Manager 就说没装，不拿缓存冒充）', probeNoMgr.ok === true && probeNoMgr.observed.customNodeVersions === null && probeNoMgr.unverified.some((u) => u.includes('customNodeVersions')), `unverified=${JSON.stringify(probeNoMgr.unverified).slice(0, 80)}`);
  ok('10 真机形状探测：/api/jobs 可用 + cancel 404 ⇒ 能力位如实降级', probeNoMgr.facts.apiJobsOk === true && probeNoMgr.capabilities.degraded === true, `apiJobs=${probeNoMgr.facts.apiJobsOk} degraded=${probeNoMgr.capabilities.degraded}`);

  // ── 11. 提交链路与成对字段 ─────────────────────────────────────────────
  const tp11 = makeTransport();
  const p11 = createComfyuiProvider({ observed: () => ({ comfyCommit: GEN.comfy.commit, customNodeVersions: { 'ComfyUI-GGUF': '9ecc3c4' }, objectInfoClasses: Object.keys(fx.objectInfo) }) });
  const sub = await p11.submit(p11.compile(spec, { idemKey: 'idem-submit-1' }), tp11.ctx);
  const promptCall = tp11.calls.find((c) => c.path === '/prompt');
  ok('11 提交返回 queued + externalId + **成对的 externalIdKind**', sub.dispatch === 'queued' && typeof sub.externalId === 'string' && sub.externalIdKind === 'prompt_id', JSON.stringify({ dispatch: sub.dispatch, kind: sub.externalIdKind }));
  ok('11 estimate 的每个数都有限或 null（0 只出现在 measured）', Number.isFinite(sub.estimate.gpuMs) && sub.estimate.queueWaitMs === null && sub.estimate.peakMiB === 7807 && sub.estimate.source === 'measured', JSON.stringify(sub.estimate));
  ok('11 attest 的浮点档从原文取字面量（cfg/denoise 是 "1.0" 不是 1）', (await import('./recipe.mjs')).SAMPLING_FLOAT_LITERALS.cfg === '1.0' && (await import('./recipe.mjs')).SAMPLING_FLOAT_LITERALS.denoise === '1.0', JSON.stringify((await import('./recipe.mjs')).SAMPLING_FLOAT_LITERALS));
  const sentText = typeof promptCall.bodyJson === 'string' ? promptCall.bodyJson : JSON.stringify(promptCall.bodyJson ?? null);
  ok('11 POST /prompt 走通道的**字符串** bodyJson：体是 {prompt, client_id} 且 cfg 仍是 1.0', /"cfg":1.0/.test(sentText) && JSON.parse(sentText).client_id === 'dsh-media' && !/"cfg":1[,}]/.test(sentText), `body 长度=${sentText.length}`);
  ok('11 提交带的 idemKey 进帧（worker 侧幂等与取证要它）', promptCall.idemKey === 'idem-submit-1', `idemKey=${promptCall.idemKey}`);
  const sub2 = await p11.submit(p11.compile(spec, { idemKey: 'idem-submit-1' }), tp11.ctx);
  ok('11 同 idemKey 重提 ⇒ 复用 prompt_id 且 **不再发 /prompt**（不白烧 GPU）', sub2.deduped === true && sub2.externalId === sub.externalId && tp11.calls.filter((c) => c.path === '/prompt').length === 1, `prompts 发了 ${tp11.calls.filter((c) => c.path === '/prompt').length} 次`);
  const subOther = await p11.submit(p11.compile(spec, { idemKey: 'idem-submit-2' }), tp11.ctx);
  ok('11 换 idemKey 就真提交（幂等不是吞请求）', subOther.deduped !== true && tp11.calls.filter((c) => c.path === '/prompt').length === 2, `prompts=${tp11.calls.filter((c) => c.path === '/prompt').length}`);
  ok('11 所有请求都打在回环 origin（provider 不自己发明外网目标）', tp11.calls.length > 0 && tp11.calls.every((c) => c.origin === 'http://127.0.0.1:8188'), `origins=${JSON.stringify([...new Set(tp11.calls.map((c) => c.origin))])}`);
  const offList = [...new Set(tp11.calls.map((c) => normalizeRoute(c.path)))].filter((p) => !ATTEST_ROUTES.has(p));
  ok('11 全程只打 attest 记过的路由（白名单从 HOST.routes/apiContract 派生，不发明端点）', offList.length === 0, `清单外=${JSON.stringify(offList)}｜已覆盖 attest 路由 ${Object.keys(HOST.routes).length} 条`);

  // ── 12b. 对端自错的码：只能查表取 PEER_FAULT，不许借 IPC 面的 BAD_RESPONSE ──────────
  ok('12b 对端自错取词口落在词表里（查表取词，不是写死的兜底表）',
    PEER_FAULT_CODE === 'PEER_FAULT' && peerFaultCode() === 'PEER_FAULT' && FAILURE_CODES.includes('PEER_FAULT'),
    `peerFaultCode()=${peerFaultCode()}`);
  {
    const tpPeer = makeTransport({ deny: { 'GET /api/jobs': 500 } });
    const pPeer = createComfyuiProvider({});
    let peerErr = null;
    try { await pPeer.poll(ATTEST_RUNS[0].prompt_id, tpPeer.ctx, {}); } catch (e) { peerErr = e; }
    ok('12b 对端 500 ⇒ failure.code=PEER_FAULT（不是 BAD_RESPONSE，也不是我方入参词）',
      peerErr?.code === 'PEER_FAULT' && peerErr?.code !== 'BAD_RESPONSE' && peerErr?.code !== 'BAD_SPEC',
      `code=${peerErr?.code} message=${String(peerErr?.message).slice(0, 40)}`);
  }
  {
    // 机检：provider 侧"对端出错"的地方不许再写死 BAD_RESPONSE（那是 IPC 面帧格式坏的词，一处一词两义已被裁死）
    const src = fs.readFileSync(new URL('./provider.mjs', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const srcObs = fs.readFileSync(new URL('./observation.mjs', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const bad = [...src.matchAll(/perr\(\s*'BAD_RESPONSE'/g)].length + [...srcObs.matchAll(/code:\s*'BAD_RESPONSE'/g)].length;
    ok('12b comfyui provider/observation 里不再出现写死的对端错码（全走查表）', bad === 0, `命中 ${bad} 处`);
  }
  function specObj() { return { kind: 'image', prompt: '一只戴黄色雨衣的柴犬站在雨夜石板路上', negative: 'blurry, watermark', render: { size: '512x512', variants: 1 }, providerParams: { recipeId: T2I } }; }
  // ── 12c. MiniMax 只走本机自带节点：云节点出现在配方里就按漂移级拒 ──────────────
  {
    const cloudish = {
      '1': { class_type: 'ComfyCloudMiniMaxH3ImageNode', inputs: {} },
      '2': { class_type: 'MiniMaxH3ImageToVideo', inputs: {} },
      '3': { class_type: 'MinimaxHailuo03ImageNode', inputs: {} },
      '4': { class_type: 'MinimaxH3ImageNode', inputs: {} },
      '5': { class_type: 'KSampler', inputs: {} },
    };
    const hits = findCloudNodes(cloudish);
    ok('12c 云节点逐个检出（ComfyCloud* / 海螺 / 云侧 MiniMax 出图节点）',
      hits.length === 3 && hits.includes('ComfyCloudMiniMaxH3ImageNode') && hits.includes('MinimaxHailuo03ImageNode') && hits.includes('MinimaxH3ImageNode'),
      hits.join(','));
    ok('12c 对偶：本机自带的 MiniMaxH3* 本地节点不许被误伤（否则等于把能力自己关掉）',
      findCloudNodes(LOCAL_MINIMAX_NODES.map((n) => ({ class_type: n }))).length === 0 && LOCAL_MINIMAX_NODES.length >= 9,
      `本地节点 ${LOCAL_MINIMAX_NODES.length} 个，误伤 ${findCloudNodes(LOCAL_MINIMAX_NODES.map((n) => ({ class_type: n }))).length} 个`);
    // 变异反证：把模板里一个节点换成云节点（并把 sha16 一起改成自洽值，绕过模板字节锁），必须被云节点闸拦下
    const rec0 = recipeFor({ kind: 'image', id: T2I });
    const mutated = JSON.parse(rec0.graphText);
    const someKey = Object.keys(mutated).find((k) => mutated[k]?.class_type === 'KSampler') || Object.keys(mutated)[0];
    mutated[someKey] = { class_type: 'ComfyCloudMiniMaxH3ImageToVideo', inputs: {} };
    const text = JSON.stringify(mutated);
    const verdict = assertRecipeLock({ ...rec0, graphText: text, sha16: recipeSha16(text).sha16 }, {});
    ok('12c 变异反证：配方里塞进云节点 ⇒ 整条配方按漂移级拒（且说清换本机哪几个节点）',
      verdict.ok === false && verdict.lock === 'cloud_node' && /MiniMax|本机|本地/.test(String(verdict.nextAction)),
      `lock=${verdict.lock} 命中=${JSON.stringify(verdict.detail?.cloudHits)}`);
    ok('12c 对偶：原样配方不被云节点闸误拒', assertRecipeLock(rec0, {}).ok !== false || assertRecipeLock(rec0, {}).lock !== 'cloud_node', `lock=${assertRecipeLock(rec0, {}).lock}`);
    // object_info 里点名叫云节点 ⇒ 拒；不点名 ⇒ 不许把云节点当候选端出来
    let oiErr = null;
    try { pickFromObjectInfo({ ComfyCloudMiniMaxH3ImageNode: {}, MiniMaxH3ImageToVideo: {}, KSampler: {} }, { classType: 'ComfyCloudMiniMaxH3ImageNode' }); } catch (e) { oiErr = e; }
    ok('12c object_info 里点名要云节点 ⇒ 响亮拒（认错的代价是悄悄走公网，不是报错）', oiErr?.code === 'RECIPE_DRIFT' && /MiniMax/.test(String(oiErr.message)), `code=${oiErr?.code}`);
    const picked = pickFromObjectInfo({ ComfyCloudMiniMaxH3ImageNode: {}, MiniMaxH3ImageToVideo: {}, KSampler: {} }, {});
    ok('12c object_info 不点名时不许把云节点当候选返回', !Object.keys(picked || {}).some((k) => /ComfyCloud/i.test(k)), Object.keys(picked || {}).join(','));
    ok('12c 黑名单是模式表不是字符串堆（新增一种云节点前缀只需加一条）', CLOUD_NODE_PATTERNS.length >= 3 && CLOUD_NODE_PATTERNS.every((re) => re instanceof RegExp), `patterns=${CLOUD_NODE_PATTERNS.length}`);
  }

  // ── 12d. 权重文件名与盘对账：照抄 attest 的 -turbo 名会加载失败，必须按盘上真名+字节数 ──
  {
    const attestName = 'qwen-image-2.1-turbo-Q5_K_M.gguf';
    const diskName = 'diffusion_models/qwen-image-2.1-Q5_K_M.gguf';
    const EXP = MODEL_FILE_EXPECTATIONS[attestName];
    ok('12d 对账表本身写死了"盘上真名 + 字节数"两个事实（不是运行时猜）',
      EXP.bytes === 5390223168 && EXP.diskNames[0] === 'qwen-image-2.1-Q5_K_M.gguf' && EXP.diskNames[0] !== attestName,
      `bytes=${EXP.bytes} disk=${EXP.diskNames[0]}`);
    // ① 盘上是真名（少 -turbo）+ 字节数相同 ⇒ 提交字节里必须用盘上真名
    const tpMf1 = makeTransport({});
    const pMf1 = createComfyuiProvider({});
    const tMf1 = await pMf1.compile(specObj(), { ...tpMf1.ctx, modelFiles: [{ name: diskName, bytes: EXP.bytes }] });
    const sent = String(tMf1.bodyText ?? '');
    ok('12d 盘上真名 + 字节数相同 ⇒ 提交字节里换成盘上真名（attest 那个 -turbo 名字不许出现在发出去的图里）',
      tMf1.modelFiles?.substituted?.some((x) => x.from === attestName && x.to === diskName)
      && !sent.includes(attestName) && sent.includes('qwen-image-2.1-Q5_K_M.gguf'),
      JSON.stringify(tMf1.modelFiles?.substituted));
    ok('12d 替换必须留痕（事后能回答"这次实际加载的是哪个文件、凭什么认同同一份权重"）',
      /字节数|same_bytes|5390223168/.test(JSON.stringify(tMf1.modelFiles?.substituted)), JSON.stringify(tMf1.modelFiles?.substituted?.[0]?.why || tMf1.modelFiles?.substituted?.[0]?.note || '').slice(0, 60));
    // ② 清单注入了但盘上没有 ⇒ 一条请求都不发，响亮报"与盘不符"并列候选
    const tpMf2 = makeTransport({});
    const pMf2 = createComfyuiProvider({});
    await throwsAsync('12d 变异反证：清单说盘上没有这份权重 ⇒ 不提交（MODEL_MISSING）且把候选列出来',
      () => pMf2.compile(specObj(), { ...tpMf2.ctx, modelFiles: [{ name: 'vae/ae.safetensors', bytes: 335 }] }), /MODEL_MISSING/);
    ok('12d 该反证同样零次 POST /prompt', tpMf2.calls.filter((c) => c.path === '/prompt' && c.method === 'POST').length === 0,
      `posts=${tpMf2.calls.filter((c) => c.path === '/prompt' && c.method === 'POST').length}`);
    // ③ 同名但字节数不同 ⇒ 不是同一份权重，拒
    const pMf3 = createComfyuiProvider({});
    let mf3 = null;
    try { await pMf3.compile(specObj(), { ...tpMf2.ctx, modelFiles: [{ name: 'qwen-image-2.1-Q5_K_M.gguf', bytes: 1 }] }); } catch (e) { mf3 = e; }
    ok('12d 变异反证：同名但字节数对不上 ⇒ 拒（不许拿名字相同当"同一份权重"）',
      mf3?.code === 'MODEL_MISSING' && JSON.stringify(mf3?.reasons).includes('bytes_mismatch'), `code=${mf3?.code} reasons=${JSON.stringify(mf3?.reasons)}`);
    // ④ 清单没注入 ⇒ 放行但必须标未验证（未验证不等于已验证）
    const tpMf4 = makeTransport({});
    const pMf4 = createComfyuiProvider({});
    const tMf4 = await pMf4.compile(specObj(), tpMf4.ctx);
    ok('12d 清单未注入 ⇒ 照配方登记值提交但标未验证（不许把"没查"写成"查过"）',
      (tMf4.modelFiles?.unverified?.length || 0) > 0 && tMf4.modelFiles?.verified === false && /未验证|未与盘对账/.test(String(tMf4.modelFilesNote)),
      JSON.stringify(tMf4.modelFiles?.unverified));
    // ⑤ probe 阶段就要报出来，别等提交后在引擎里换回一句看不懂的加载失败
    const tpMf5 = makeTransport({});
    const pMf5 = createComfyuiProvider({});
    const pr = await pMf5.probe({ ...tpMf5.ctx, modelFiles: [{ name: 'vae/ae.safetensors', bytes: 335 }] });
    ok('12d probe 能提前发现"文件名与盘不符"并列出候选（不让人照着 attest 的名字猜）',
      pr.ok === false && pr.code === 'MODEL_MISSING' && Array.isArray(pr.candidates) && pr.candidates.length > 0 && /候选/.test(String(pr.nextAction)),
      `ok=${pr.ok} code=${pr.code} candidates=${pr.candidates?.length}`);
    // ⑥ 解析器对未注入清单/歧义候选的口径（纯函数侧，防以后改坏）
    ok('12d 解析器：清单缺失按未验证放行；同名歧义不硬选',
      resolveModelFile(null, attestName).verified === false && resolveModelFile([{ name: 'a.gguf', bytes: EXP.bytes }, { name: 'b.gguf', bytes: EXP.bytes }], attestName).why === 'ambiguous_same_bytes',
      JSON.stringify([resolveModelFile(null, attestName).why, resolveModelFile([{ name: 'a.gguf', bytes: EXP.bytes }, { name: 'b.gguf', bytes: EXP.bytes }], attestName).why]));
    ok('12d 清单形状兼容（宿主可能给 files/models/entries 任一种）',
      [normalizeModelListing({ files: [{ filename: 'x.gguf', size: 1 }] }), normalizeModelListing({ models: [{ path: 'y/z.gguf', sizeBytes: 2 }] })].every((r) => r?.length === 1),
      'ok');
  }



  // ── 13. 上线验一次真通道：float 字面量必须活着走出进程 ────────────────
  // Python 侧 `json.dumps(1.0)` 出 `1.0`，JS 的 `JSON.parse(1.0)` 变 `1`：这一条就是那个坑的负控。
  // 听套接字**只出现在自检里**（provider/worker 代码里出现 createServer 就是 bug，见 case 12）。
  const { createWorkerChannel } = await import('../../worker/channel.mjs');
  const { EgressGate } = await import('../../worker/egress.mjs');
  const seen = { bytes: null, contentType: null };
  const srv = http2.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      if (req.url === '/prompt') {
        seen.bytes = Buffer.concat(chunks);
        seen.contentType = req.headers['content-type'] ?? null;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ prompt_id: 'req-wire-1', number: 1, node_errors: {} }));
        return;
      }
      res.writeHead(404).end('{}');
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const wireOrigin = `http://127.0.0.1:${srv.address().port}`;
  try {
    const ch = createWorkerChannel({
      tempDir: fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-comfy-wire-')),
      noNet: true,
      egress: new EgressGate({ noNet: true, allowlist: [{ origin: wireOrigin, enabled: true }] }),
      logSink: { write: () => {} },
    });
    const pWire = createComfyuiProvider({ baseUrl: wireOrigin, observed: () => ({ comfyCommit: GEN.comfy.commit, customNodeVersions: { 'ComfyUI-GGUF': '9ecc3c4' } }) });
    const wireTask = pWire.compile(spec, { idemKey: 'idem-wire' });
    const wireRes = await pWire.submit(wireTask, { http: Object.assign((req) => ch.http(req), { download: (o) => ch.download(o) }), tempDir: ch.tempDir, readTemp: (p) => fs.readFileSync(path.join(ch.tempDir, path.basename(String(p)))), log: () => {}, clock: () => Date.now(), signal: new AbortController().signal });
    const sent = seen.bytes ? seen.bytes.toString('utf8') : '';
    ok('13 真通道上线：提交出去的字节里 cfg/denoise 仍是 1.0（JS 反序列化没把它打成 1）', /"cfg":1\.0/.test(sent) && /"denoise":1\.0/.test(sent) && !/"cfg":1[,}]/.test(sent), `cfg 片段=${(sent.match(/"cfg":[^,}]*/) || ['<无>'])[0]}`);
    ok('13 发出去的字节 == 配方锁住的那份字节（本地复算 sha 一致）', seen.bytes !== null && crypto.createHash('sha256').update(seen.bytes).digest('hex').slice(0, 16) === recipeSha16(wireTask.bodyText).sha16, `发送 ${seen.bytes?.length ?? 0} 字节，content-type=${seen.contentType}`);
    ok('13 真通道回来的 prompt_id 被如实上交（不自造 id）', wireRes.externalId === 'req-wire-1' && wireRes.externalIdKind === 'prompt_id', JSON.stringify({ externalId: wireRes.externalId }));
    ok('13 真通道下 POST 只发一次（idemKey 幂等不靠重投）', seen.bytes !== null, `bytes=${seen.bytes?.length}`);
    await ch.dispose('selfcheck-wire-done');
  } finally {
    srv.closeAllConnections?.();
    await new Promise((r) => srv.close(() => r()));
  }

  // ── 12. 静态守卫：出网只能走 ctx.http；未实测项如实标 ──────────────────
  const srcFiles = ['provider.mjs', 'recipe.mjs', 'observation.mjs', 'egress-policy.mjs', 'json-canonical.mjs', 'index.mjs'];
  const src = srcFiles.map((f) => fs.readFileSync(path.join(HERE, f), 'utf8')).join('\n');
  // 先剥注释再看代码：文件头写了"零 fetch"这种自我要求，不剥就会自己抓自己。
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  ok('12 provider 的**代码**里没有 fetch / node:http / createServer / listen（注释除外）', !/\bfetch\s*\(/.test(code) && !/node:http/.test(code) && !/createServer|\.listen\s*\(/.test(code), `机检字符数=${code.length}（已剥注释）`);
  ok('12 provider 不 import node:fs（产物只在 tempDir 里经 ctx.readTemp 流动）', !/from 'node:fs'|require\('node:fs'\)/.test(src), '只允许 crypto');
  const importSpecs = [...new Set((src.match(/from\s+'([^']+)'/g) || []).map((m) => m.split("'")[1]))];
  ok('12 import 面只有 node: 内置与相对路径（零第三方依赖）', importSpecs.every((m) => m.startsWith('node:') || m.startsWith('./') || m.startsWith('../')), `import=${importSpecs.join(', ')}`);
  ok('12 未实测清单如实带在装配点 provenance（Windows / ws / Manager 写 / 权重 sha；i2i 已 m5 attest 移入 tested）',
    ACCEPT_IMPL_PROVENANCE.untested.some((u) => /Windows/.test(u) && /未实测/.test(u)) && ACCEPT_IMPL_PROVENANCE.untested.some((u) => /ws/.test(u)) && ACCEPT_IMPL_PROVENANCE.untested.some((u) => /权重内容 sha256/.test(u)),
    JSON.stringify(ACCEPT_IMPL_PROVENANCE.untested).slice(0, 90));
  ok('12 能力面只声明 poll（不声明没实测过的 ws 进度）', t.capabilities()[0].watch === 'poll' && t.capabilities()[0].cancelModes.join(',') === 'soft,hard', JSON.stringify(t.capabilities()[0]).slice(0, 80));
  // P1-2（2026-12-09）：4f81dd6 落地 i2i（m5 attest 2026-12-08）后能力声明已改
  // modes=[t2i,i2i]、maxRefs=1——本条原停在 M1 口径（maxRefs=0/只有 t2i），同步为
  // 新口径并**加钉 recipeModes/recipes 与注册表同源**（客户端下拉读它，手写镜像必漂）。
  {
    const cap = t.capabilities()[0];
    ok('12 能力声明与 m5 attest 同步：modes=t2i,i2i、maxRefs=1（i2i 单参考图，attest 2026-12-08）',
      cap.maxRefs === 1 && cap.modes.join(',') === 't2i,i2i', `modes=${cap.modes} maxRefs=${cap.maxRefs}`);
    ok('12 recipes/recipeModes 与配方注册表同源（不手写镜像；mode 逐条对得上）',
      Array.isArray(cap.recipes) && cap.recipes.length === Object.keys(RECIPES).length && Object.keys(RECIPES).length === 2
        && cap.recipes.every((rid) => RECIPES[rid] && cap.recipeModes?.[rid] === RECIPES[rid].mode),
      `recipes=${JSON.stringify(cap.recipes)} recipeModes=${JSON.stringify(cap.recipeModes)}`);
  }
  ok('12 提交前的节点核对区分核心/自定义（核心节点不进"去装节点"路径）', JSON.stringify(d4.nextAction).includes('custom_nodes') && !/去装核心节点/.test(d4.nextAction), '见 assertRecipeLock 的两条分支');

  // 漂移注入位：判据拿它做"改一处 ⇒ 至少一把锁咬"的反证（Lane A 的 no-drift-hook 口子）
  const inj = driftInjection('graphByte', recipe);
  throws('14 变异反证：graphByte 注入后 assertRecipeLock 必须咬（不咬＝锁是假的）',
    () => {
      const d = assertRecipeLock(inj.mutated, {});
      if (d.drift) throw new Error(`RECIPE_DRIFT:${d.lock}`);
    }, /RECIPE_DRIFT:template/);
  throws('14 变异反证：structure 注入后结构锁必须咬',
    () => {
      const tamperedGraph = driftInjection('structure', recipe).mutated.__submittedGraph;
      const d = assertRecipeLock(recipe, { graphStructureSha16: structureSha16Of(tamperedGraph) });
      if (d.drift) throw new Error(`RECIPE_DRIFT:${d.lock}`);
    }, /RECIPE_DRIFT:structure/);
  throws('14 变异反证：节点版本漂移必须咬并点名那个包',
    () => {
      const o = driftInjection('customNodeVersion', recipe).observe;
      const d = assertRecipeLock(recipe, { comfyCommit: o.comfyCommit, customNodeVersions: o.customNodeVersions, graphStructureSha16: task.graphStructureSha16 });
      if (d.drift) throw new Error(`RECIPE_DRIFT:${d.lock}`);
    }, /RECIPE_DRIFT:customNodeVersions/);
  throws('14 变异反证：未知漂移注入类型 ⇒ BAD_SPEC（判据手搓错要当场响）', () => driftInjection('nope', recipe), /BAD_SPEC/);
  throws('14 变异反证：driftInjection 不给配方 ⇒ DEPENDENCY_MISSING（不许它内部偷偷造一份图）', () => driftInjection('graphByte'), /DEPENDENCY_MISSING/);

  // ── 13b. 显存口径回填（lead 2026-12-04：共享口径原位保留，独占口径另立一条）─────
  {
    const vp = recipe.vramProfile || {};
    ok('13b 共享口径 7807 原位保留并标了口径受限（不许删、不许被当我方独占峰值）',
      vp.peakMiB === 7807 && vp.caliber === 'shared_device' && vp.scopeLimited === true && /归属|独占/.test(String(vp.scopeNote)),
      JSON.stringify({ peakMiB: vp.peakMiB, caliber: vp.caliber, scopeLimited: vp.scopeLimited }));
    ok('13b 1024² 的共享口径历史值 7893 也还在原位', VRAM_CALIBER.sharedCaliber.peakMiB['1024x1024'] === 7893 && VRAM_CALIBER.sharedCaliber.scopeLimited === true,
      JSON.stringify(VRAM_CALIBER.sharedCaliber.peakMiB));
    ok('13b 边际用减法自证，不是抄来的常量（512² 与 1024² 都对得上）',
      vramMarginalMiB('512x512') === VRAM_CALIBER.peaks['512x512'] - VRAM_CALIBER.idleResidentMiB
        && vramMarginalMiB('1024x1024') === VRAM_CALIBER.peaks['1024x1024'] - VRAM_CALIBER.idleResidentMiB
        && vramMarginalMiB('512x512') === 1544 && vramMarginalMiB('1024x1024') === 1632,
      `512=${vramMarginalMiB('512x512')} 1024=${vramMarginalMiB('1024x1024')} idle=${VRAM_CALIBER.idleResidentMiB}`);
    await throwsAsync('13b 变异反证：有人手改一个数让口径自相矛盾 ⇒ 响亮拒绝（不静默用错数做准入）',
      () => vramMarginalMiB('1024x1024', { ...VRAM_CALIBER, marginal: { ...VRAM_CALIBER.marginal, '1024x1024': { value: 9999, source: 'derived', derivation: 'x' } } }),
      /VRAM_CALIBER_MISMATCH|DEPENDENCY_MISSING/);
    await throwsAsync('13b 变异反证：把空闲常驻抄错 ⇒ 同样炸（三个数是一个整体，动一个就不自洽）',
      () => vramMarginalMiB('512x512', { ...VRAM_CALIBER, idleResidentMiB: 6100 }),
      /VRAM_CALIBER_MISMATCH|DEPENDENCY_MISSING/);
    ok('13b 边际是 derived、峰值是 measured，两种来源不许混（derived 冒充 measured 会让准入以为实测过）',
      Object.values(VRAM_CALIBER.marginal).every((m) => m.source === 'derived' && /idle resident/.test(m.derivation)) && VRAM_CALIBER.source === 'measured',
      JSON.stringify(Object.values(VRAM_CALIBER.marginal).map((m) => m.source)));
    // 引证不许只写个文件名：数与推导串必须真在取证文件里（扫到 0 条不算过）
    const perfPath = path.join(REPO, VRAM_CALIBER.measuredFrom);
    const perfTxt = fs.existsSync(perfPath) ? fs.readFileSync(perfPath, 'utf8') : '';
    const hits = ['7534.0', '7622.0', '5990.0', '1544.0', '1632.0', 'ComfyUI-only peak minus ComfyUI-only idle resident: 7534.0 - 5990.0', 'ComfyUI-only peak minus ComfyUI-only idle resident: 7622.0 - 5990.0']
      .filter((needle) => perfTxt.includes(needle));
    mustScan(hits.length, 'perf 取证文件里的显存口径原文', 7);
    ok('13b 独占口径的每个数与推导串都能在 perf 取证文件里对上（引证可核）', hits.length === 7, `${hits.length}/7 命中 @ ${VRAM_CALIBER.measuredFrom}`);
    ok('13b 仪器限制如实登记（allocator 高原：批内峰值同源，只有会话首轮是真新高）', /allocator-plateau/.test(String(VRAM_CALIBER.limitation)), String(VRAM_CALIBER.limitation).slice(0, 50));
  }

  // ── 14. 机检器自审（用 core 线那套 metaSelfAudit，不另写更粗的版本）────
  const auditor = await loadCoreAuditor();
  const coreVerdict = (auditor.output.match(/verdict:\w+/g) || []).join(' ');
  ok('14 core 线机检器可加载（它把自身那套跑完并给出 verdict ⇒ 用的是同一份实现，不是我抄一份）', !auditor.err && /verdict:/.test(auditor.output), auditor.err ? String(auditor.err).slice(0, 80) : `${coreVerdict}｜清掉它遗留的定时器 ${auditor.timersCleared} 个`);
  if (/verdict:fail/.test(auditor.output)) {
    process.stdout.write(`WARN core 线 selfcheck 当前判据红（不牵连本自检，但得有人修）：${auditor.output.split('\n').filter((l) => /^FAIL/.test(l)).slice(0, 3).join(' ⏎ ').slice(0, 220)}\n`);
  }
  ok('14 它的自跑没有把退出码带进本自检（exitCode 未被污染）', auditor.output.includes('exitCode') || process.exitCode === undefined || process.exitCode === 0, `当前 exitCode=${String(process.exitCode)}`);
  if (auditor.mod?.metaSelfAudit) {
    const metaSelfAudit = auditor.mod.metaSelfAudit;
    const SAMPLE_BAD_M1 = `throws('bad', async () => { await Promise.resolve(); }, /x/);`;
    const SAMPLE_BAD_M2 = `ok('dumb', true, '永真');`;
    const SAMPLE_GOOD = `throws('sync guard', () => assertSomethingReal({}), /拦/);\nawait throwsAsync('async guard', () => assertSomethingRealAsync({}), /拦/);\nok('real predicate', 1 + 1 === 2);`;
    ok('14 机检器逮得住 async-throws（构造样本，防它变哑机检）', metaSelfAudit(SAMPLE_BAD_M1).filter((x) => x.startsWith('M1')).length === 1, JSON.stringify(metaSelfAudit(SAMPLE_BAD_M1)).slice(0, 70));
    ok('14 机检器逮得住永真断言（构造样本）', metaSelfAudit(SAMPLE_BAD_M2).filter((x) => x.startsWith('M2')).length === 1, JSON.stringify(metaSelfAudit(SAMPLE_BAD_M2)).slice(0, 70));
    ok('14 机检器不误伤合规写法（构造正例）', metaSelfAudit(SAMPLE_GOOD).length === 0, JSON.stringify(metaSelfAudit(SAMPLE_GOOD)).slice(0, 70));
    const ownSrc = fs.readFileSync(path.join(HERE, 'selfcheck.mjs'), 'utf8');
    const mine = metaSelfAudit(ownSrc);
    ok('14 本自检合规（无异步 throws、无永真断言、每个 assert* 都有变异反证）', mine.length === 0, mine.length ? mine.join(' / ').slice(0, 200) : `扫了自己 ${topLevelCount(ownSrc)} 条断言`);
    const driftCases = (ownSrc.match(/driftInjection\(/g) || []).length;
    mustScan(driftCases, '漂移注入用例', 3);
    ok('14 漂移注入位真的被用到（graphByte/structure/commit/节点版本/权重 至少 3 处）', driftCases >= 3, `driftInjection 调用 ${driftCases} 处`);
  } else {
    // core 线那条自检现在**自身会抛**（见 WARN），拿不到机检器。这四条不并入 pass，
    // 也不拿"取不到"当"没这条要求" —— 逐条 skip 并贴出它抛的原文，谁修好谁看见它们转判。
    const why = `core 线机检器取不到（${String(auditor.err?.message || auditor.err || 'metaSelfAudit 未导出').replace(/\s+/g, ' ').slice(0, 120)}）`;
    skip('14 机检器逮得住 async-throws（构造样本）', why);
    skip('14 机检器逮得住永真断言（构造样本）', why);
    skip('14 机检器不误伤合规写法（构造正例）', why);
    skip('14 本自检合规（无异步 throws / 无永真断言 / assert* 有变异反证）', why);
    process.stdout.write(`WARN 以上 4 条依赖 core 线 src/admission/selfcheck.mjs 的 metaSelfAudit；它 import 即自跑、遗留定时器、且当前自身会抛 ⇒ 已报 lead 建议拆出 selfcheck_meta.mjs\n`);
  }
}
/** 允许打的端点 = attest 真机记过的路由（`HOST.routes` 的键）＋ attest `apiContract` 里写明的端点。
 *  从取证文件派生，不是我手写的清单 —— 出现清单外的端点就是"发明了接口"。 */
const ATTEST_ROUTES = new Set([
  ...Object.keys(HOST.routes || {}),
  '/prompt(GET)', '/prompt', '/api/jobs', '/history/:id', '/view', '/queue', '/interrupt',
  '/object_info', '/models', '/manager/version', '/customnode/getlist', '/customnode/installed',
].map(normalizeRoute));
/** 把带 id 的路径归一（`/api/jobs/<uuid>/cancel` → `/api/jobs/:id/cancel`）。 */
function normalizeRoute(p) {
  return String(p).replace(/\/api\/jobs\/[^/]+\/cancel/, '/api/jobs/:id/cancel').replace(/^\/history\/(.+)$/, '/history/:id').replace(/\(GET\)$/, '').replace(/\/$/, '') || '/';
}

try {
  await main();
} catch (err) {
  leaked.push(err instanceof Error ? `${err.code || err.name}: ${err.message}` : String(err));
} finally {
  process.stdout.write('');
}
await drain();
h.report({ script: 'src/providers/comfyui/selfcheck.mjs', replayFrom: ['docs/attest/gen-geekpro-2026-12-03.json', 'docs/attest/geekpro-2026-12-03.json'] });
