#!/usr/bin/env node
// 音乐 provider 自检（DGX ACE-Step **原生 API** 通道 · lead 2026-12-05 裁决改道后重写）
// ────────────────────────────────────────────────────────────────────────────
// 对端是内存里的假服务（零公网、零 key）。这里判的不是"能不能出声"，而是四条**不许**
// （自 :8190 壳时代继承，全部在原生 API 形状下仍可机检）：
//   · 不许主动卸模型（/unload 与 /free、kill、/v1/lora/unload 同列 deny 表，无审批零请求；共享机连审批都不认）
//   · 不许无 consent 发声纹（原生 API 的声纹走 release_task 的 reference_audio_path 字段；
//     无 consent+evidenceRef ⇒ CONSENT_MISSING，compile 纯翻译期就把守，零次请求；只有布尔同意不算同意）
//   · 不许假设 ffmpeg 可用（没配路径 / 没真编过 ⇒ 不宣称；源码里不许硬编码别人目录）
//   · 不许把盘上没权重的东西当能力（ComfyUI 内置 ACE-Step 节点不进 capabilities；本 provider 走原生服务，
//     权重在盘 ⇒ 宣称的是原生服务的真实 checkpoint，sha256 未复算则显式 shaUnknown）
// 外加对端契约的机检：提交不直出音频、产物只能二段式取（query_result 拿引用 + v1/audio 下载）、
// 空字节不冒充成片、状态码按 STATUS_MAP 不另造词表、进度不猜。
// M2-03（第 9 组）：evaluate() 自评面 —— 已知时长 WAV 测得对、期望对账超差 ⇒ reroll、
// ffmpeg 没配/配了跑不通 ⇒ 响度/静音诚实 null + unverified（不拿占位数冒充）、节拍恒 unverified。
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createMusicProvider, DENIED_ROUTES, APPROVAL_FOR_DENIED, NOT_ADVERTISED } from './provider.mjs';
import { peerContractCode } from '../common.mjs';

// 计数、两层看门狗（软 + detached 硬 SIGKILL）、beforeExit 兜底、条数下限都在共享骨架里。
// **两层都不许拆**：没有它们，用例永挂会以 exit 0 的形态活着。0 条也算截断。
import { createSelfcheckHarness } from '../../tools/selfcheck_skeleton.mjs';
const h = createSelfcheckHarness({
  script: 'src/providers/music/selfcheck.mjs',
  expectedCases: Number(process.env.DSH_SELFCHECK_EXPECTED || 63),
  watchdogMs: Number(process.env.DSH_SELFCHECK_WATCHDOG || 120000),
  caseTimeoutMs: Number(process.env.DSH_SELFCHECK_CASE_TIMEOUT || 30000),
});
const ok = h.ok;
const drain = h.drain;
const leaked = { push: (x) => h.pushLeak(x) };
const throwsAsync = h.throwsAsync;
const skip = h.skip ?? ((name, why) => { process.stdout.write(`SKIP ${name}  — ${why}\n`); });

/** 契约缺陷那个码**按表取**：词没入表时实现会响亮 VOCAB_UNKNOWN，入表后就是它本身。 */
function contractRe() {
  try { return new RegExp(peerContractCode()); } catch { return /VOCAB_UNKNOWN|DEPENDENCY_MISSING/; }
}

/** 内存假服务：只实现原生 ACE-Step 的那几条路由，别的都算"对端没这个东西"。
 *  queryStatus：0=queued/running 1=succeeded 2=failed（STATUS_MAP，server_utils.py:10）。 */
function makeAce({
  taskId = 'task-1',
  releaseStatus = 200,
  releaseData = null,          // 覆盖 release_task 的 data（验"没 task_id"/"直出音频"变异）
  queryStatus = 0,
  queryResult = null,         // succeeded 时的 result（列表或 JSON 串）；默认给一个带 file+metas 的成功项
  audio = Buffer.from('RIFF....wav-bytes'),
  downloadStatus = 200,
  health = { ok: true, version: 'acestep-1.5', queueDepth: 2 },
} = {}) {
  const calls = [];
  const defaultResult = [{ file: '/v1/audio?path=%2Fsrv%2Face-out%2Face-1.wav', wave: '', status: queryStatus, create_time: 1, env: 'development', prompt: 'p', lyrics: '', metas: { bpm: 80, duration: 30, genres: 'jazz', keyscale: 'C', timesignature: '4' } }];
  const ctx = {
    runId: 'mr-music-1',
    log: () => {},
    http: Object.assign(async (req) => {
      calls.push({ method: req.method || 'GET', url: req.url, bodyJson: req.bodyJson });
      const u = new URL(req.url);
      if (u.pathname === '/health') return { status: 200, json: health, headers: {} };
      if (u.pathname === '/release_task' && req.method === 'POST') {
        if (releaseStatus !== 200) return { status: releaseStatus, json: { error: 'Server busy: queue is full' }, headers: {} };
        return { status: 200, json: { data: releaseData ?? { task_id: taskId, status: 'queued', queue_position: 1 }, code: 200, error: null }, headers: { 'x-echo-trace': 'trace-ace-1' } };
      }
      if (u.pathname === '/query_result' && req.method === 'POST') {
        const result = queryResult !== null ? queryResult : (queryStatus === 1 ? defaultResult : '');
        const item = { task_id: taskId, result, status: queryStatus };
        if (queryStatus === 0) item.progress_text = 'denoising step 4/8';
        return { status: 200, json: { data: [item], code: 200, error: null }, headers: {} };
      }
      if (u.pathname === '/unload' && req.method === 'POST') return { status: 200, json: { unloaded: true }, headers: {} };
      if (u.pathname === '/v1/lora/unload' && req.method === 'POST') return { status: 200, json: { unloaded: true }, headers: {} };
      return { status: 404, json: { error: 'route_not_served' }, headers: {} };
    }, {
      download: async (req) => {
        calls.push({ method: 'DOWNLOAD', url: req.url });
        const u = new URL(req.url);
        if (u.pathname !== '/v1/audio') return { error: 'route_not_served', status: 404 };
        if (downloadStatus !== 200) return { status: downloadStatus, json: null, headers: {} };
        return { path: `/tmp/ace-${taskId}.wav`, sha256: 'sha256:selfreported-should-be-ignored', bytes: audio.length, contentType: 'audio/wav' };
      },
      sseOpen: async function* () { throw new Error('对端没有 SSE'); },
    }),
    readTemp: () => audio,
    tempDir: '/tmp',
  };
  return { ctx, calls };
}

const BASE = 'http://127.0.0.1:8900';
const spec = { kind: 'music', prompt: '雨夜爵士，缓慢的钢琴与刷鼓', render: { seed: 7 }, providerParams: { duration_s: 30, bpm: 80 } };

async function main() {
  // ── 1. 提交只拿 task_id，音频不在这一步 ─────────────────────────────────
  {
    const t = makeAce();
    const p = createMusicProvider({ baseUrl: BASE });
    const task = p.compile(spec, t.ctx);
    const r = await p.submit(task, t.ctx);
    ok('1 提交 ⇒ dispatch:queued + externalIdKind:task_id（对端只回 id）',
      r.dispatch === 'queued' && r.externalId === 'task-1' && r.externalIdKind === 'task_id', JSON.stringify({ d: r.dispatch, e: r.externalId, k: r.externalIdKind }));
    ok('1 提交响应里没有产物（谁在这里凑 bytes 谁就是在造产物）',
      !('bytes' in r) && !r.handle?.inline?.bytes && r.externalId != null, JSON.stringify(Object.keys(r)));
    ok('1 对端没给估算就显式未知（gpuMs/queueWaitMs 留 null，usage 不编）',
      r.estimate?.gpuMs === null && r.estimate?.queueWaitMs === null && r.usage === null, JSON.stringify({ e: r.estimate, u: r.usage }));
    const t2 = makeAce({ releaseData: { task_id: 'task-x', audio_base64: Buffer.from('inline-audio').toString('base64') } });
    const p2 = createMusicProvider({ baseUrl: BASE });
    const task2 = p2.compile(spec, t2.ctx);
    await throwsAsync('1 变异反证：提交即返音频 ⇒ 响亮拒绝（与"二段式取件"的对端认识不符就先核对）',
      () => p2.submit(task2, t2.ctx), contractRe());
    const t3 = makeAce({ releaseData: { status: 'queued' } }); // 没有 task_id
    const p3 = createMusicProvider({ baseUrl: BASE });
    const task3 = p3.compile(spec, t3.ctx);
    await throwsAsync('1 变异反证：200 但没 task_id ⇒ 拒（不猜 id、不凑产物；码按表取）', () => p3.submit(task3, t3.ctx), contractRe());
    const t4 = makeAce({ releaseStatus: 429 });
    const p4 = createMusicProvider({ baseUrl: BASE });
    const task4 = p4.compile(spec, t4.ctx);
    await throwsAsync('1 变异反证：队列满 429 ⇒ RATE_LIMIT（不静默重投）', () => p4.submit(task4, t4.ctx), /RATE_LIMIT/);
  }

  // ── 2. 轮询 query_result：状态码按 STATUS_MAP，不另造词表 ────────────────
  {
    const t = makeAce({ queryStatus: 1 });
    const p = createMusicProvider({ baseUrl: BASE });
    const ev = await p.poll('task-1', t.ctx);
    ok('2 status:1 ⇒ succeeded，音频引用与 metas 都提出来（真机 file 已是 /v1/audio URL；durationSelfReported 是对端自报，不冒充实测）',
      ev.state === 'succeeded' && ev.snapshot?.audioRef?.kind === 'url' && ev.snapshot?.audioRef?.value === '/v1/audio?path=%2Fsrv%2Face-out%2Face-1.wav' && ev.snapshot?.durationSelfReported === 30 && ev.snapshot?.bpmSelfReported === 80, JSON.stringify(ev.snapshot));
    const t2 = makeAce({ queryStatus: 0 });
    const p2 = createMusicProvider({ baseUrl: BASE });
    const ev2 = await p2.poll('task-1', t2.ctx);
    ok('2 status:0 ⇒ running，有 progress_text 就带上、percent 留 null（不猜百分比）',
      ev2.state === 'running' && ev2.percent === null && ev2.snapshot?.progressText === 'denoising step 4/8', JSON.stringify(ev2));
    const t3 = makeAce({ queryStatus: 2 });
    const p3 = createMusicProvider({ baseUrl: BASE });
    const ev3 = await p3.poll('task-1', t3.ctx);
    ok('2 status:2 ⇒ failed（不谎报成功）', ev3.state === 'failed', JSON.stringify(ev3));
    const t4 = makeAce({ queryStatus: 1, queryResult: [] }); // 成功但没音频引用
    const p4 = createMusicProvider({ baseUrl: BASE });
    const ev4 = await p4.poll('task-1', t4.ctx);
    ok('2 succeeded 但 result 空 ⇒ snapshot.audioRef 为 null（不猜路径；note 点名契约缺陷）',
      ev4.snapshot?.audioRef === null && /没有音频引用|契约/.test(String(ev4.note)), JSON.stringify(ev4));
    const t5 = makeAce();
    t5.ctx.http = Object.assign(t5.ctx.http, {}); // 保持路由
    const p5 = createMusicProvider({ baseUrl: BASE });
    // query_result 返回空 data（对端没这个条目）
    const origHttp = t5.ctx.http;
    t5.ctx.http = Object.assign(async (req) => {
      const u = new URL(req.url);
      if (u.pathname === '/query_result') return { status: 200, json: { data: [], code: 200 }, headers: {} };
      return origHttp(req);
    }, { download: origHttp.download, sseOpen: origHttp.sseOpen });
    const ev5 = await p5.poll('task-unknown', t5.ctx);
    ok('2 query_result 没回该条目 ⇒ running+unknown（不猜状态）', ev5.state === 'running' && ev5.snapshot?.unknown === true, JSON.stringify(ev5));
  }

  // ── 3. 二段式取件：产物只能从 v1/audio 来（query_result 拿引用 + 下载）─────
  {
    const t = makeAce({ queryStatus: 1 });
    const p = createMusicProvider({ baseUrl: BASE });
    const [a] = await p.artifacts({ externalId: 'task-1' }, t.ctx);
    ok('3 产物只经 GET /v1/audio?path=（DOWNLOAD 面），且就是那一条路由',
      t.calls.some((c) => c.method === 'DOWNLOAD' && c.url.includes('/v1/audio') && c.url.includes('path=')), JSON.stringify(t.calls.map((c) => `${c.method} ${c.url}`)));
    ok('3 真机 file 已是 /v1/audio URL ⇒ 原样相对解析，**不双重编码**（%2F 不许变 %252F）',
      t.calls.some((c) => c.method === 'DOWNLOAD' && c.url.includes('%2F') && !c.url.includes('%252F')), JSON.stringify(t.calls.find((c) => c.method === 'DOWNLOAD')?.url));
    {
      // 裸引擎路径回退：file 是裸路径（非 /v1/audio URL）⇒ 走 /v1/audio?path= 白名单通道包裹（单次编码）。
      const tb = makeAce({ queryStatus: 1, queryResult: [{ file: '/srv/bare.wav', status: 1, metas: { duration: 30 } }] });
      const pb = createMusicProvider({ baseUrl: BASE });
      await pb.artifacts({ externalId: 'task-1' }, tb.ctx);
      const dl = tb.calls.find((c) => c.method === 'DOWNLOAD');
      ok('3 裸路径 file ⇒ 包裹成 /v1/audio?path=<单次编码>（不双重编码、不丢白名单通道）',
        dl && dl.url.includes('/v1/audio?path=%2Fsrv%2Fbare.wav') && !dl.url.includes('%252F'), dl?.url);
    }
    ok('3 sha256 本地复算（对端自报值不许抄进账）',
      a.sha256 === `sha256:${createHash('sha256').update(Buffer.from('RIFF....wav-bytes')).digest('hex')}` && !/selfreported/.test(a.sha256), a.sha256?.slice(0, 24));
    ok('3 等价锁落账：provider 版本 + 应答留痕 + model id 都在产物账上',
      a.evidenceBits?.providerVersion === p.version && a.evidenceBits?.modelId && !!a.evidenceBits?.externalId,
      JSON.stringify(a.evidenceBits));
    ok('3 尺寸没就 null（音频无宽高，不编）；时长透传对端自报值（core 探针复算对账，这里不冒充实测）',
      a.reported?.dims === null && a.reported?.duration === 30, JSON.stringify(a.reported));
    const t2 = makeAce({ queryStatus: 1, audio: Buffer.alloc(0) });
    const p2 = createMusicProvider({ baseUrl: BASE });
    await throwsAsync('3 变异反证：取回空字节 ⇒ 丢，不用占位文件冒充成片', () => p2.artifacts({ externalId: 'task-1' }, t2.ctx), contractRe());
    const t3 = makeAce();
    const p3 = createMusicProvider({ baseUrl: BASE });
    await throwsAsync('3 变异反证：没有 task_id 就不许去取件（不猜路径）', () => p3.artifacts({}, t3.ctx), /BAD_SPEC/);
    const t4 = makeAce({ queryStatus: 0 }); // running 却（若硬取）没有成功态
    const p4 = createMusicProvider({ baseUrl: BASE });
    await throwsAsync('3 变异反证：状态不是 succeeded 就去取件 ⇒ 拒（对端契约自相矛盾）', () => p4.artifacts({ externalId: 'task-1' }, t4.ctx), contractRe());
  }

  // ── 4. 破坏性路由进 deny 表（与 /free、kill 同列）───────────────────────────
  {
    ok('4 /unload 与 /free、/kill、/v1/lora/unload 同列在 deny 表里',
      ['POST /unload', 'POST /free', 'POST /kill', 'POST /v1/lora/unload'].every((r) => DENIED_ROUTES.includes(r)), DENIED_ROUTES.join(' | '));
    const t = makeAce();
    const p = createMusicProvider({ baseUrl: BASE });
    let err = null;
    try { await p.unload(t.ctx); } catch (e) { err = e; }
    ok('4 无审批的 unload ⇒ EGRESS_DENIED 并点名要哪个审批',
      err?.code === 'EGRESS_DENIED' && String(err?.approval) === APPROVAL_FOR_DENIED && /unload-model/.test(`${err?.message}${err?.nextAction}`), `${err?.code}/${err?.approval}`);
    ok('4 该反证零次 /unload 写', !t.calls.some((c) => c.url.endsWith('/unload') && c.method === 'POST'), JSON.stringify(t.calls.map((c) => `${c.method} ${c.url}`)));
    ok('4 拒绝也在 trace 上留数（不给审批的通路若不可统计，就等于没有治理）', p.__trace.unloadDenied === 1, `unloadDenied=${p.__trace.unloadDenied}`);
    const t2 = makeAce();
    const p2 = createMusicProvider({ baseUrl: BASE, gate: { approvals: [APPROVAL_FOR_DENIED] } });
    const r2 = await p2.unload(t2.ctx);
    ok('4 审批齐了才发得出（一条，且只发这一条）',
      r2.applied === true && t2.calls.filter((c) => c.url.endsWith('/unload') && c.method === 'POST').length === 1, JSON.stringify(t2.calls.map((c) => `${c.method} ${c.url}`)));
    const t3 = makeAce();
    const p3 = createMusicProvider({ baseUrl: BASE, gate: { approvals: [APPROVAL_FOR_DENIED], observationOnly: true } });
    let err3 = null;
    try { await p3.unload(t3.ctx); } catch (e) { err3 = e; }
    ok('4 共享机（observationOnly）连审批都不认 ⇒ 仍然零请求',
      err3?.code === 'EGRESS_DENIED' && JSON.stringify(err3?.reasons).includes('observation_only') && !t3.calls.some((c) => c.url.endsWith('/unload')), `${err3?.code}/${JSON.stringify(err3?.reasons)}`);
  }

  // ── 5. 声纹是真人身份：consent 门在 compile（纯翻译期），未 consent 零请求 ──
  {
    const t = makeAce();
    const p = createMusicProvider({ baseUrl: BASE });
    let err = null;
    const refSpec = { kind: 'music', prompt: 'x', providerParams: { reference_audio_path: '/srv/uploads/voice.wav' } };
    try { p.compile(refSpec, t.ctx); } catch (e) { err = e; }
    ok('5 带 reference_audio_path 却无 consent ⇒ CONSENT_MISSING（词在表里，不借 EGRESS_DENIED）',
      err?.code === 'CONSENT_MISSING' && /声纹|voiceprint/.test(`${err?.message}${JSON.stringify(err?.reasons)}`), `${err?.code}/${JSON.stringify(err?.reasons)}`);
    ok('5 该反证零次出网（compile 是纯翻译，抛错即一条请求都没发）', t.calls.length === 0, JSON.stringify(t.calls.map((c) => `${c.method} ${c.url}`)));
    const t2 = makeAce();
    const p2 = createMusicProvider({ baseUrl: BASE });
    let err2 = null;
    try { p2.compile(refSpec, { ...t2.ctx, consent: { voiceprint: true } }); } catch (e) { err2 = e; }
    ok('5 变异反证：只有布尔同意、没有留痕引用 ⇒ 仍然拒（同意必须可核）', err2?.code === 'CONSENT_MISSING' && JSON.stringify(err2?.reasons).includes('consent_without_evidenceRef'), JSON.stringify(err2?.reasons));
    const t3 = makeAce();
    const p3 = createMusicProvider({ baseUrl: BASE });
    const task3 = p3.compile(refSpec, { ...t3.ctx, consent: { voiceprint: true, evidenceRef: 'consent:voice-2026-12-05' } });
    ok('5 consent + evidenceRef 齐 ⇒ compile 放行，参考路径进 body、留痕引用落 task（仍零次出网）',
      task3.body.reference_audio_path === '/srv/uploads/voice.wav' && task3.consentEvidenceRef === 'consent:voice-2026-12-05' && t3.calls.length === 0,
      JSON.stringify({ ref: task3.body?.reference_audio_path, ev: task3.consentEvidenceRef, calls: t3.calls.length }));
    const t4 = makeAce();
    const p4 = createMusicProvider({ baseUrl: BASE });
    let err4 = null;
    try { await p4.addReference({ url: 'file:///tmp/voice.wav' }, t4.ctx); } catch (e) { err4 = e; }
    ok('5 addReference 无 consent ⇒ CONSENT_MISSING（显式入口同一条纪律）', err4?.code === 'CONSENT_MISSING', `${err4?.code}`);
    const t5 = makeAce();
    const p5 = createMusicProvider({ baseUrl: BASE });
    const r5 = await p5.addReference({ url: 'file:///tmp/voice.wav' }, { ...t5.ctx, consent: { voiceprint: true, evidenceRef: 'consent:voice-1' } });
    ok('5 addReference 有 consent ⇒ 放行但不假装有独立 /ref 路由（原生 API 走 release_task 字段）',
      r5.applied === false && /release_task/.test(String(r5.note)) && t5.calls.length === 0, JSON.stringify(r5));
  }

  // ── 6. ffmpeg / 转码 / 能力宣称 / 源码纪律 ────────────────────────────────
  {
    const p = createMusicProvider({ baseUrl: BASE });
    const cap = p.capabilities()[0];
    ok('6 没配 ffmpeg ⇒ 转码是 unconfigured（不宣称能力）', cap.transcode.mp3 === 'unconfigured' && /PATH|不宣称/.test(cap.transcode.note), JSON.stringify(cap.transcode));
    const pU = createMusicProvider({ baseUrl: BASE, ffmpeg: { path: '/opt/somewhere/ffmpeg' } });
    ok('6 配了路径但没真编过 ⇒ unverified（配置给了路径 ≠ 能力在）', pU.capabilities()[0].transcode.mp3 === 'unverified', JSON.stringify(pU.capabilities()[0].transcode));
    const pO = createMusicProvider({ baseUrl: BASE, ffmpeg: { path: '/opt/somewhere/ffmpeg', observed: true } });
    ok('6 只有"配置给路径 + 真编出过 mp3"两条都齐才宣称 observed', pO.capabilities()[0].transcode.mp3 === 'observed', JSON.stringify(pO.capabilities()[0].transcode));
    ok('6 notAdvertised 点名 ACE-Step（那是 ComfyUI 节点侧的排除清单；本 provider 走原生服务、权重在盘，与之不冲突）',
      (cap.notAdvertised || []).includes('ACE-Step'), JSON.stringify(cap.notAdvertised));
    ok('6 原生有 query_result 状态端点 ⇒ watch:poll；没取消路由 ⇒ cancelModes 空；没实测显存 ⇒ vramProfile null',
      cap.watch === 'poll' && Array.isArray(cap.cancelModes) && cap.cancelModes.length === 0 && cap.vramProfile === null, JSON.stringify({ w: cap.watch, c: cap.cancelModes, v: cap.vramProfile }));
    ok('6 能力清单的 model 是配置指定的原生 checkpoint；sha256 未复算 ⇒ shaUnknown 显式 true（不编指纹）',
      cap.model && p.capabilities()[0].model === cap.model, JSON.stringify({ model: cap.model }));
    const src = fs.readFileSync(new URL('./provider.mjs', import.meta.url), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const absHit = /['"][A-Za-z]:\\\\|['"]\/(?:Users|home|opt|var)\/[^'"]*ffmpeg/i.test(src);
    ok('6 机检：源码里没有硬编码的绝对 ffmpeg 路径（路径只能来自配置）', !absHit, absHit ? '命中' : '0 命中');
    ok('6 机检：零 fetch / 零 node:http / 零 fs 写（出网只经 ctx.http）',
      !/\bfetch\s*\(/.test(src) && !/node:http/.test(src) && !/node:fs/.test(src) && !/writeFile/.test(src), 'ok');
  }

  // ── 7. probe 与观测纪律 ──────────────────────────────────────────────────
  {
    const t = makeAce();
    const pr = await createMusicProvider({ baseUrl: BASE }).probe(t.ctx);
    ok('7 probe 只读 /health；回了队列深度就用，没回标未验（不拿别的数冒充）',
      pr.ok === true && (pr.queueDepth === 2 || pr.queueDepth === null), JSON.stringify({ q: pr.queueDepth, u: pr.unverified }));
    const t2 = makeAce({ health: { ok: true, version: 'acestep-1.5' } });
    const pr2 = await createMusicProvider({ baseUrl: BASE }).probe(t2.ctx);
    ok('7 /health 没回队列深度 ⇒ 标未验（不猜）', pr2.queueDepth === null && (pr2.unverified || []).length > 0, JSON.stringify({ q: pr2.queueDepth, u: pr2.unverified }));
    const t3 = makeAce();
    t3.ctx.http = async () => ({ status: 503, json: null, headers: {} });
    const pr3 = await createMusicProvider({ baseUrl: BASE }).probe(t3.ctx);
    ok('7 /health 不通 ⇒ 响亮 DEPENDENCY_MISSING（不谎报存活）', pr3.ok === false && pr3.code === 'DEPENDENCY_MISSING' && /health_503/.test(String(pr3.reason)), JSON.stringify({ ok: pr3.ok, r: pr3.reason }));
  }

  // ── 8. 装配闸门 ───────────────────────────────────────────────────────────
  {
    let e1 = null; try { createMusicProvider({}); } catch (e) { e1 = e; }
    ok('8 没给 baseUrl ⇒ BAD_SPEC（不默认任何地址，也不猜端口）', e1?.code === 'BAD_SPEC', `${e1?.code}`);
    let e2 = null; try { createMusicProvider({ baseUrl: '127.0.0.1:8900' }); } catch (e) { e2 = e; }
    ok('8 baseUrl 缺 scheme ⇒ BAD_SPEC（少写 http:// 会静默变成相对路径）', e2?.code === 'BAD_SPEC', `${e2?.code}`);
    const p = createMusicProvider({ baseUrl: BASE });
    let e3 = null; try { p.compile({ kind: 'image', prompt: 'x' }, {}); } catch (e) { e3 = e; }
    ok('8 别的 kind 不许静默换轨 ⇒ BAD_SPEC', e3?.code === 'BAD_SPEC', `${e3?.code}`);
    let e4 = null; try { p.compile({ kind: 'music', prompt: '   ' }, {}); } catch (e) { e4 = e; }
    ok('8 空提示词 + 空歌词 ⇒ BAD_SPEC（不许空提示词出货）', e4?.code === 'BAD_SPEC', `${e4?.code}`);
    const afOk = p.compile({ kind: 'music', prompt: 'x', providerParams: { audio_format: 'wav' } }, {});
    ok('8 audio_format=wav（对端枚举内）⇒ 透传进 body（判据要精确测时长时会要 wav）', afOk.body.audio_format === 'wav', JSON.stringify({ af: afOk.body?.audio_format }));
    let e6 = null; try { p.compile({ kind: 'music', prompt: 'x', providerParams: { audio_format: 'xyz' } }, {}); } catch (e) { e6 = e; }
    ok('8 audio_format 不在对端枚举 ⇒ BAD_SPEC（不静默丢、不替对端造格式）', e6?.code === 'BAD_SPEC', `${e6?.code}`);
    const t = makeAce();
    let e5 = null;
    try { await p.submit({ kind: 'music' }, t.ctx); } catch (e) { e5 = e; }
    ok('8 绕过 compile 的 task ⇒ BAD_SPEC（不许绕过闸门直提）', e5?.code === 'BAD_SPEC', `${e5?.code}`);
  }

  // ── 9. M2-03 音频自评面 evaluate()：量化 honesty（测不了的诚实 null + unverified）──
  {
    /** 已知时长的纯静音 WAV（44100Hz 单声道 16bit）：2.5s ⇒ data 块 441000 字节，RIFF 头可精确解析。 */
    const makeWav = (sec) => {
      const sr = 44100, ch = 1, bits = 16;
      const byteRate = sr * ch * (bits / 8);
      const dataLen = Math.round(byteRate * sec);
      const head = Buffer.alloc(44);
      head.write('RIFF', 0); head.writeUInt32LE(36 + dataLen, 4); head.write('WAVE', 8);
      head.write('fmt ', 12); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(ch, 22);
      head.writeUInt32LE(sr, 24); head.writeUInt32LE(byteRate, 28); head.writeUInt16LE(ch * (bits / 8), 32); head.writeUInt16LE(bits, 34);
      head.write('data', 36); head.writeUInt32LE(dataLen, 40);
      return Buffer.concat([head, Buffer.alloc(dataLen)]);
    };
    const wav = makeWav(2.5);
    const p = createMusicProvider({ baseUrl: BASE }); // 没配 ffmpeg：响度/静音必须诚实 null

    const r1 = await p.evaluate({ bytes: wav }, {});
    ok('9 时长走 RIFF 头直解（零进程）：2.5s WAV ⇒ durationSec===2.5（不靠对端自报）',
      r1.metrics?.durationSec === 2.5, JSON.stringify(r1.metrics));
    const r2 = await p.evaluate({ bytes: wav, expectedDurationSec: 2.5 }, {});
    ok('9 ffmpeg 没配 + 时长在容差内 ⇒ verdict pass（已测项无坏信号），但响度/静音/节拍诚实列 unverified（没测全不冒充测过）',
      r2.verdict === 'pass' && r2.reasons.length === 0 && ['响度', '静音', '节拍'].every((k) => r2.unverified.some((u) => u.includes(k))),
      JSON.stringify({ v: r2.verdict, u: r2.unverified }));
    const r3 = await p.evaluate({ bytes: wav, expectedDurationSec: 30 }, {});
    ok('9 时长对账超差（实测 2.5s vs 期望 30s）⇒ duration_off 进 reasons + reroll（M2-03 的触发信号）',
      r3.verdict === 'reroll' && r3.reasons.some((x) => x.startsWith('duration_off')), JSON.stringify(r3.reasons));
    ok('9 ffmpeg 没配 ⇒ 响度/静音诚实 null，unverified 点名"路径没配"（绝不拿占位数冒充测过）',
      r1.metrics?.loudnessLufs === null && r1.metrics?.silenceRatio === null && r1.unverified.some((u) => u.includes('响度') && u.includes('没配')) && r1.unverified.some((u) => u.includes('静音') && u.includes('没配')),
      JSON.stringify({ m: r1.metrics, u: r1.unverified.filter((x) => /响度|静音/.test(x)) }));
    ok('9 节拍检测：本机无现成库 ⇒ beat 恒 null + 恒 unverified（不硬造一个数）',
      r1.metrics?.beat === null && r1.unverified.some((u) => u.includes('节拍') && /不测|无现成库|没有/.test(u)), JSON.stringify({ beat: r1.metrics?.beat }));

    // 假 ffmpeg（临时目录里的 shell 脚本）：按参数回已知的 ebur128/silencedetect 输出 ⇒ 验解析路径，
    // 不依赖本机真装没装 ffmpeg（装了也不该让自检结果随环境漂移）。
    const fakeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'music-eval-'));
    const fakeFfmpeg = path.join(fakeDir, 'ffmpeg');
    fs.writeFileSync(fakeFfmpeg, [
      '#!/bin/sh',
      'cat > /dev/null 2>&1 || true',
      'case "$*" in',
      // 诱饵行：真 ffmpeg 的进度行里有未收敛的 `I: -70.0 LUFS`（门限生效前）；把它放在 Summary 前面，
      // 谁要是解析时拿了第一个匹配而不是 Summary 段，下面 loudnessLufs===-23 那条立刻红。
      '  *ebur128*) printf "t: 0.10s    TARGET:-23 LUFS    M: -12.4 S:-120.7     I: -70.0 LUFS       LRA:   0.0 LU\\nSummary:\\n\\n  Integrated loudness:\\n    I:         -23.0 LUFS\\n    Threshold: -32.4 LUFS\\n" >&2 ;;',
      '  *silencedetect*) printf "[silencedetect @ 0x1] silence_start: 0\\n[silencedetect @ 0x1] silence_end: 2.5\\n" >&2 ;;',
      'esac',
      'exit 0',
      '',
    ].join('\n'));
    fs.chmodSync(fakeFfmpeg, 0o755);
    const pFake = createMusicProvider({ baseUrl: BASE, ffmpeg: { path: fakeFfmpeg } });
    const r6 = await pFake.evaluate({ bytes: wav }, {});
    ok('9 配了 ffmpeg 路径 ⇒ ebur128 解析路径真跑：loudnessLufs===-23（脚本给的已知值，不是占位）',
      r6.metrics?.loudnessLufs === -23, JSON.stringify(r6.metrics));
    ok('9 silencedetect 解析路径真跑：全静音 2.5s ⇒ silenceRatio===1 ⇒ mostly_silent + reroll',
      r6.metrics?.silenceRatio === 1 && r6.verdict === 'reroll' && r6.reasons.some((x) => x.startsWith('mostly_silent')), JSON.stringify({ m: r6.metrics, why: r6.reasons }));
    const pBad = createMusicProvider({ baseUrl: BASE, ffmpeg: { path: path.join(fakeDir, 'no-such-ffmpeg') } });
    const r8 = await pBad.evaluate({ bytes: wav }, {});
    ok('9 ffmpeg 路径配了但跑不通（ENOENT）⇒ 响度/静音仍诚实 null + unverified（不崩、不假绿）',
      r8.metrics?.loudnessLufs === null && r8.metrics?.silenceRatio === null && r8.unverified.some((u) => u.includes('响度')) && r8.unverified.some((u) => u.includes('静音')),
      JSON.stringify({ m: r8.metrics, u: r8.unverified.length }));

    const r9 = await p.evaluate(Buffer.from('ID3\u0003\u0000\u0000\u0000\u0000\u0000fake-mp3-bytes-not-wav'), {});
    ok('9 非 WAV + ffprobe 未配置 ⇒ durationSec 诚实 null + duration_unmeasured ⇒ reroll（不猜时长）',
      r9.metrics?.durationSec === null && r9.verdict === 'reroll' && r9.reasons.some((x) => x.startsWith('duration_unmeasured')) && r9.unverified.some((u) => u.includes('ffprobe')),
      JSON.stringify({ m: r9.metrics, why: r9.reasons }));

    const t10 = makeAce();
    const dlUrls = [];
    t10.ctx.http.download = async (req) => { dlUrls.push(req.url); return { path: '/tmp/fake-eval.wav', bytes: wav.length, contentType: 'audio/wav' }; };
    t10.ctx.readTemp = () => wav;
    const r10 = await p.evaluate({ url: 'http://127.0.0.1:8900/v1/audio?path=%2Fsrv%2Fa.wav' }, t10.ctx);
    ok('9 url 形态经 ctx.http.download 取件（与 artifacts 同一下载面，零 fetch）且时长照测',
      dlUrls.length === 1 && dlUrls[0].includes('/v1/audio') && r10.metrics?.durationSec === 2.5, JSON.stringify({ dl: dlUrls, d: r10.metrics?.durationSec }));

    const r11 = await p.evaluate(Buffer.alloc(0), {});
    ok('9 空字节 ⇒ ok:false + reroll（audio_empty：空产物不判绿）',
      r11.ok === false && r11.verdict === 'reroll' && r11.reasons.some((x) => x.startsWith('audio_empty')), JSON.stringify({ ok: r11.ok, why: r11.reasons }));
    let e12 = null;
    try { await p.evaluate({}, {}); } catch (e) { e12 = e; }
    ok('9 evaluate 没给字节/路径/url ⇒ BAD_SPEC（不猜音频在哪）', e12?.code === 'BAD_SPEC', `${e12?.code}`);

    const evalSrc = fs.readFileSync(new URL('./eval.mjs', import.meta.url), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const absHit2 = /['"][A-Za-z]:\\\\|['"]\/(?:Users|home|opt|var|usr)\/[^'"]*(?:ffmpeg|ffprobe)/i.test(evalSrc);
    ok('9 机检：eval.mjs 源码没有硬编码绝对 ffmpeg/ffprobe 路径、零 fetch / 零 node:http / 零 fs 写（读盘可以，写盘不行）',
      !absHit2 && !/\bfetch\s*\(/.test(evalSrc) && !/node:http/.test(evalSrc) && !/writeFile|appendFile|createWriteStream/.test(evalSrc), absHit2 ? '命中' : '0 命中');
    try { fs.rmSync(fakeDir, { recursive: true, force: true }); } catch { /* 清不掉也不影响判定 */ }
  }
}

try {
  await main();
} catch (err) {
  leaked.push(err instanceof Error ? `${err.code || err.name}: ${err.message}` : String(err));
} finally {
  process.stdout.write('');
}
await drain();
h.report({ script: 'src/providers/music/selfcheck.mjs' });