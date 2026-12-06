// M2 · music provider（DGX ACE-Step 原生 API）判据（Lane A · 判据先行）
// ────────────────────────────────────────────────────────────────────────────
// lead 2026-12-05 裁决：音乐走 **DGX ACE-Step 原生 API**（release_task / query_result / v1/audio），
// 不走已离线且动用需授权的 GeekPro :8190 壳。本判据对着这份裁决验 provider：
//
//   · contract    —— provider 对原生 API 的契约：submit 只拿 task_id、poll 状态映射（STATUS_MAP）、
//                    artifacts 二段式取件、v1/audio 下载 URL **不双重编码**、deny 表兜底、audio_format 枚举。
//   · ref-consent  —— 声纹参考（reference_audio_path/src_audio_path）无 consent ⇒ CONSENT_MISSING 且**零次请求**。
//   · t2m          —— M2-01 主判据：真出音频时长 ±5%。离线回放 docs/attest 取证；:8900 在线时另跑真生成对账，
//                    不在线则诚实 skipped（判据不起服务）。
//   · eval-signal  —— M2-03 音频自评→reroll：provider 当前**没有**自评面 ⇒ 诚实 skipped（缺面不是判绿）。
//
// 纪律（与 m1 一致）：判据不塞假 http 进真 provider 的出网面——contract 用**本机假服务**（真 http，
// 形状取自 vendor/ACE-Step-1.5 源码实测），t2m 离线回放取证、在线才打真服务。词一律经 V.* 从 ledgers/vocab.mjs 取。
//
//   node tools/accept/m2_music.mjs --case contract|ref-consent|t2m|eval-signal [--strict] [--live]
'use strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { createHarness, runMain, ok, eq, noMatch, match, throwsCodeAsync } from './lib/harness.mjs';
import { parseArgs, usage, makeHome } from './lib/util.mjs';
import { V } from './lib/vocab.mjs';
import { ATTEST_DIR } from './lib/attest.mjs';
import { createMusicProvider, DENIED_ROUTES, NOT_ADVERTISED } from '../../dsh-media-core/src/providers/music/provider.mjs';
import { computeRange } from '../../dsh-media-core/src/web-range.mjs';

const CASES = ['contract', 'ref-consent', 't2m', 'eval-signal', 'audio-range'];
const BASE = 'http://127.0.0.1:8900';
const ATTEST_FILE = 'gen-dgx-acestep-2026-12-05.json';

/** 本机假 ACE-Step 服务：形状取自 vendor/ACE-Step-1.5 源码实测（release_task/query_result/v1/audio）。
 *  只应答判据要验的路由；记录每条请求供"零次请求/不双重编码"断言。 */
function startFakeAce() {
  const calls = [];
  const WAV = (() => {
    // 1 秒 44100Hz 16bit 立体声 PCM WAV（data 块 88200 字节 ⇒ byteRate 176400 ⇒ 时长 0.5s 便于测）
    const sr = 44100, ch = 2, bits = 16, secs = 1;
    const byteRate = sr * ch * (bits / 8);
    const dataLen = byteRate * secs;
    const h = Buffer.alloc(44);
    h.write('RIFF', 0); h.writeUInt32LE(36 + dataLen, 4); h.write('WAVE', 8);
    h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(ch, 22);
    h.writeUInt32LE(sr, 24); h.writeUInt32LE(byteRate, 28); h.writeUInt16LE(ch * (bits / 8), 32); h.writeUInt16LE(bits, 34);
    h.write('data', 36); h.writeUInt32LE(dataLen, 40);
    return Buffer.concat([h, Buffer.alloc(dataLen)]);
  })();
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const url = new URL(req.url, BASE);
      const route = `${req.method} ${url.pathname}`;
      calls.push({ route, url: req.url, body: body ? JSON.parse(body) : null });
      const send = (code, obj, headers = {}) => { res.writeHead(code, { 'Content-Type': 'application/json', ...headers }); res.end(JSON.stringify(obj)); };
      if (route === 'GET /health') return send(200, { status: 'ok', version: 'fake-ace', queueDepth: 0 });
      if (route === 'POST /release_task') return send(200, { data: { task_id: 'fake-task-001', status: 'queued', queue_position: 1 }, code: 0, error: null });
      if (route === 'POST /query_result') {
        const tid = body ? (JSON.parse(body).task_id_list || ['?'])[0] : '?';
        return send(200, { data: [{ task_id: tid, status: 1, progress_text: 'done', result: [{ file: '/v1/audio?path=%2Fsrv%2Face-out%2Ffake.wav', metas: { duration: 1, bpm: 80, genres: 'test' } }] }], code: 0, error: null });
      }
      if (url.pathname === '/v1/audio') return res.writeHead(200, { 'Content-Type': 'audio/wav' }).end(WAV);
      // 破坏性路由：假服务**真应答**，用来验 provider 的 deny 表确实拦在前面（一条都不该发到这儿）
      if (route === 'POST /unload' || route === 'POST /free' || route === 'POST /kill' || route === 'DELETE /models' || route === 'POST /v1/lora/unload') {
        return send(200, { data: { unloaded: true }, code: 0, error: null });
      }
      return send(404, { code: 404, error: `no route ${route}` });
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      resolve({ server, port, baseUrl: `http://127.0.0.1:${port}`, calls });
    });
  });
}

/** provider 出网面：把假服务包成 kernel.makeProviderCtx 同款形状（可调用 http + 挂 .download）。 */
function makeCtx(baseUrl, opts = {}) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'm2-music-'));
  const httpFn = async ({ url, method = 'GET', bodyJson, timeoutMs = 10000 }) => {
    const res = await fetch(url, { method, headers: bodyJson ? { 'Content-Type': 'application/json' } : {}, body: bodyJson ? JSON.stringify(bodyJson) : undefined });
    let json = null; try { json = await res.json(); } catch { /* 非 JSON 体 */ }
    return { status: res.status, json, headers: Object.fromEntries(res.headers.entries()) };
  };
  httpFn.download = async ({ url, maxBytes = 64 << 20 }) => {
    const res = await fetch(url);
    if (!res.ok) return { error: `http_${res.status}`, status: res.status };
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > maxBytes) return { error: 'too_large' };
    const p = path.join(tempDir, `dl-${Date.now()}.bin`);
    fs.writeFileSync(p, buf);
    return { path: p, bytes: buf.length, sha256: `sha256:${createHash('sha256').update(buf).digest('hex')}`, contentType: res.headers.get('content-type') || 'application/octet-stream' };
  };
  return { runId: 'm2-music-criteria', log: () => {}, http: httpFn, readTemp: (p) => fs.readFileSync(p), tempDir, ...opts };
}

function specOf(over = {}) {
  return { kind: 'music', prompt: 'a calm jazz piano trio, slow tempo', providerParams: { duration_s: 30, bpm: 80, thinking: false, inference_steps: 8, audio_format: 'wav', ...over } };
}

async function caseContract(h, ctx) {
  const fake = await startFakeAce();
  const provider = createMusicProvider({ baseUrl: fake.baseUrl });
  const pctx = makeCtx(fake.baseUrl);
  try {
    // ① compile 纯翻译：body 形状 + audio_format 透传 + 不发出请求
    await h.test('compile 是纯翻译：body 带 audio_duration/bpm/audio_format，且零次出网', () => {
      const task = provider.compile(specOf(), pctx);
      eq(task.body.audio_duration, 30, 'duration_s 应译成 audio_duration');
      eq(task.body.bpm, 80, 'bpm 透传');
      eq(task.body.audio_format, 'wav', 'audio_format 在枚举内应透传');
      eq(task.body.model, 'acestep-v15-turbo', 'model 默认 acestep-v15-turbo');
      eq(fake.calls.length, 0, 'compile 不许发任何请求');
      return { detail: `body keys=${Object.keys(task.body).length}` };
    });
    // ② submit 只拿 task_id（音频不在提交响应里）
    await h.test('submit 只回 task_id：dispatch=queued、externalIdKind=task_id、无音频字段', async () => {
      const task = provider.compile(specOf(), pctx);
      const sub = await provider.submit(task, pctx);
      eq(sub.dispatch, V.dispatch('queued'), `dispatch 必须是 ${V.dispatch('queued')}`);
      eq(sub.externalId, 'fake-task-001', 'externalId 取 data.task_id');
      eq(sub.externalIdKind, V.externalIdKind('task_id'), `externalIdKind 必须是 ${V.externalIdKind('task_id')}`);
      ok(sub.usage === null, 'submit 不许自带 usage（音频不在这步）');
      const rel = fake.calls.find((c) => c.route === 'POST /release_task');
      ok(rel && rel.body && rel.body.audio_duration === 30, 'release_task 请求体应带 audio_duration');
      return { detail: `externalId=${sub.externalId}` };
    });
    // ③ poll 状态映射（STATUS_MAP：1=succeeded）+ 音频引用提取
    await h.test('poll 按 STATUS_MAP 映射：status=1 ⇒ succeeded，提取 audioRef 与自报时长', async () => {
      const p = await provider.poll('fake-task-001', pctx);
      eq(p.state, 'succeeded', 'status=1 应映射成 succeeded');
      eq(p.percent, 100, 'succeeded 时 percent=100');
      ok(p.snapshot.audioRef, 'succeeded 应提取到音频引用');
      eq(p.snapshot.audioRef.kind, 'url', '真机 file 已是 /v1/audio?path= 下载 URL ⇒ kind=url');
      eq(p.snapshot.durationSelfReported, 1, 'metas.duration 自报值应被读出');
      return { detail: `audioRef=${JSON.stringify(p.snapshot.audioRef)}` };
    });
    // ④ artifacts 二段式取件 + v1/audio 下载 URL 不双重编码
    await h.test('artifacts 二段式取件：下载 URL 不双重编码（path 只编码一次）', async () => {
      const [asset] = await provider.artifacts({ externalId: 'fake-task-001' }, pctx);
      ok(asset.bytesPath && fs.existsSync(asset.bytesPath), '产物应落到 tempDir');
      const dl = fake.calls.filter((c) => c.url.startsWith('/v1/audio'));
      ok(dl.length >= 1, 'artifacts 应打 /v1/audio 下载');
      const dlUrl = dl[dl.length - 1].url;
      noMatch(dlUrl, /%252F/, `下载 URL 不许双重编码（path 里出现 %252F）：${dlUrl}`);
      match(dlUrl, /path=%2F/, `下载 URL 应有一次编码的 path=%2F：${dlUrl}`);
      ok(asset.sha256 && /^sha256:[0-9a-f]{64}$/.test(asset.sha256), 'sha256 应本地复算');
      eq(asset.reported.duration, 1, 'reported.duration 透传对端自报值');
      return { detail: `dlUrl=${dlUrl}` };
    });
    // ⑤ deny 表兜底：破坏性路由未拿审批 ⇒ EGRESS_DENIED 且零次出网
    await h.test('deny 表兜底：unload 未拿审批 ⇒ EGRESS_DENIED 且一条都不发到对端', async () => {
      const before = fake.calls.length;
      let threw = null;
      try { await provider.unload(pctx); } catch (e) { threw = e; }
      ok(threw && threw.code === 'EGRESS_DENIED', `unload 未批应 EGRESS_DENIED，实得 ${threw ? threw.code : '没抛'}`);
      eq(fake.calls.length, before, 'deny 路由不该真发到对端（零次出网）');
      return { detail: 'deny 表拦下 unload' };
    });
    // ⑥ audio_format 枚举外 ⇒ BAD_SPEC（不静默丢）
    await h.test('audio_format 枚举外 ⇒ BAD_SPEC（不静默丢）', () => {
      let threw = null;
      try { provider.compile(specOf({ audio_format: 'ogg' }), pctx); } catch (e) { threw = e; }
      ok(threw && threw.code === 'BAD_SPEC', `audio_format=ogg 不在枚举应 BAD_SPEC，实得 ${threw ? threw.code : '没抛'}`);
      return { detail: '枚举外 audio_format 被拒' };
    });
    // ⑦ 能力位：不宣称 ACE-Step 家族（盘上无 ComfyUI 权重）+ watch=poll
    await h.test('能力位：notAdvertised 含 ACE-Step 家族、watch=poll、cancelModes 空', () => {
      const [cap] = provider.capabilities();
      eq(cap.kind, 'music', 'kind=music');
      eq(cap.watch, 'poll', '原生有 query_result ⇒ watch=poll');
      ok(Array.isArray(cap.cancelModes) && cap.cancelModes.length === 0, '原生无取消路由 ⇒ cancelModes 空');
      ok(NOT_ADVERTISED.every((w) => cap.notAdvertised.includes(w)), 'notAdvertised 应含 ACE-Step 家族');
      ok(!cap.notAdvertised.includes('music'), 'notAdvertised 不该误伤 music 自身');
      return { detail: `notAdvertised=${cap.notAdvertised.join(',')}` };
    });
  } finally {
    fake.server.close();
  }
}

async function caseRefConsent(h, ctx) {
  const fake = await startFakeAce();
  const provider = createMusicProvider({ baseUrl: fake.baseUrl });
  const pctx = makeCtx(fake.baseUrl);
  try {
    // ① 无声纹字段 ⇒ 不需要 consent（compile 正常）
    await h.test('无声纹字段 ⇒ compile 正常（consent 门只把守参考音频）', () => {
      const task = provider.compile(specOf(), pctx);
      ok(task.body, '无参考音频时 compile 应成功');
      ok(task.body.reference_audio_path === undefined, '无参考音频时 body 不该带 reference_audio_path');
      return { detail: '无参考音频放行' };
    });
    // ② 带 reference_audio_path 无 consent ⇒ CONSENT_MISSING 且零次出网
    await h.test('带声纹参考无 consent ⇒ CONSENT_MISSING 且零次请求', () => {
      const before = fake.calls.length;
      let threw = null;
      try { provider.compile(specOf({ reference_audio_path: '/srv/voice/my-voice.wav' }), pctx); } catch (e) { threw = e; }
      ok(threw && threw.code === 'CONSENT_MISSING', `无声纹 consent 应 CONSENT_MISSING，实得 ${threw ? threw.code : '没抛'}`);
      eq(fake.calls.length, before, 'compile 抛错即零次请求');
      eq(threw.requestsSent, 0, 'CONSENT_MISSING 应带 requestsSent=0');
      return { detail: '声纹门拦下无 consent' };
    });
    // ③ 只有布尔值的同意不算同意（有 voiceprint:true 但无 evidenceRef ⇒ 仍拒）
    await h.test('只有布尔同意、无留痕 evidenceRef ⇒ 仍 CONSENT_MISSING', () => {
      const c = makeCtx(fake.baseUrl, { consent: { voiceprint: true } });
      let threw = null;
      try { provider.compile(specOf({ reference_audio_path: '/srv/voice/my-voice.wav' }), c); } catch (e) { threw = e; }
      ok(threw && threw.code === 'CONSENT_MISSING', `无 evidenceRef 应 CONSENT_MISSING，实得 ${threw ? threw.code : '没抛'}`);
      return { detail: '布尔同意不算同意' };
    });
    // ④ consent + evidenceRef 齐 ⇒ 放行且参考音频进 body
    await h.test('consent + evidenceRef 齐 ⇒ 放行且参考音频随 body 下发', () => {
      const c = makeCtx(fake.baseUrl, { consent: { voiceprint: true, evidenceRef: 'attest:voice-consent-2026-12-05' } });
      const task = provider.compile(specOf({ reference_audio_path: '/srv/voice/my-voice.wav' }), c);
      eq(task.body.reference_audio_path, '/srv/voice/my-voice.wav', '参考音频路径应进 body');
      eq(task.consentEvidenceRef, 'attest:voice-consent-2026-12-05', 'consent 留痕引用应挂到 task');
      return { detail: '声纹授权齐放行' };
    });
    // ⑤ addReference 显式入口：未 consent ⇒ CONSENT_MISSING 零次请求
    await h.test('addReference 显式入口：未 consent ⇒ CONSENT_MISSING 零次请求', async () => {
      const before = fake.calls.length;
      let threw = null;
      try { await provider.addReference({ ref: '/srv/voice/my-voice.wav' }, pctx); } catch (e) { threw = e; }
      ok(threw && threw.code === 'CONSENT_MISSING', `addReference 未 consent 应 CONSENT_MISSING，实得 ${threw ? threw.code : '没抛'}`);
      eq(fake.calls.length, before, 'addReference 未 consent 零次请求');
      return { detail: 'addReference 声纹门同纪律' };
    });
  } finally {
    fake.server.close();
  }
}

async function caseT2m(h, ctx, argv) {
  // ① 离线回放：docs/attest 取证（必跑，确定性）
  const attestPath = path.join(ATTEST_DIR, ATTEST_FILE);
  if (!fs.existsSync(attestPath)) return h.skip('t2m', `skipped(no-attest)：docs/attest/${ATTEST_FILE} 缺失 —— 没有真生成取证就不判`);
  const att = JSON.parse(fs.readFileSync(attestPath, 'utf8'));
  const t = att.t2m || {};
  const req = att.requested || t.requested || {};
  await h.test('t2m 取证存在且声明了真生成（requested + measured + pass）', () => {
    ok(t.externalId, 'attestation 应记 externalId(task_id)');
    ok(Number.isFinite(t.measuredDurationSec), 'attestation 应记实测时长');
    eq(t.pass, true, 'attestation 应判 pass');
    eq(att.service.model, 'acestep-v15-turbo', '模型应是 acestep-v15-turbo');
    return { detail: `externalId=${t.externalId}` };
  });
  await h.test('t2m 时长 ±5%：实测时长落在请求时长的 ±5% 内', () => {
    const target = Number(req.duration_s ?? t.requested?.duration_s ?? 30);
    const measured = Number(t.measuredDurationSec);
    ok(Number.isFinite(target) && target > 0, `请求时长应是正数，实得 ${target}`);
    const drift = Math.abs(measured - target) / target;
    ok(drift <= 0.05, `实测 ${measured}s 偏离请求 ${target}s 超 ±5%（drift=${(drift * 100).toFixed(2)}%）`);
    return { detail: `measured=${measured}s target=${target}s drift=${(drift * 100).toFixed(2)}%` };
  });
  await h.test('t2m 自报时长与实测一致（对端 metas.duration 不漂移）', () => {
    const self = Number(t.selfReportedDuration);
    const measured = Number(t.measuredDurationSec);
    if (Number.isFinite(self)) ok(Math.abs(self - measured) / Math.max(measured, 1) <= 0.05, `自报 ${self}s 与实测 ${measured}s 偏差超 5%`);
    else h.fact('selfReported', 'attestation 未记自报时长（跳过一致性断言）');
    return { detail: `self=${self} measured=${measured}` };
  });
  // ② 在线对账：--live 且 :8900 可达 ⇒ 真生成一次复算时长；不可达诚实 skip
  const live = argv.live === true || process.env.M2_MUSIC_LIVE === '1';
  if (!live) {
    await h.test('t2m 在线对账（未请求 --live）', () => ({ skipped: true, reason: 'skipped(needs-acestep-endpoint)：未请求 --live，仅离线回放取证' }));
    return;
  }
  let health = null;
  try { const r = await fetch(`${BASE}/health`, { signal: AbortSignal.timeout(3000) }); health = { ok: r.ok, status: r.status }; } catch (e) { health = { ok: false, code: e.code || 'ECONNREFUSED' }; }
  if (!health.ok) {
    await h.test('t2m 在线对账（:8900 不可达）', () => ({ skipped: true, reason: `skipped(needs-acestep-endpoint)：${health.code || health.status} —— 判据不起服务，等真机或离线回放入口` }));
    return;
  }
  await h.test('t2m 在线对账：真生成 30s/BPM80 WAV 并复算时长 ±5%', async () => {
    const provider = createMusicProvider({ baseUrl: BASE, model: 'acestep-v15-turbo' });
    const pctx = makeCtx(BASE);
    const task = provider.compile(specOf({ duration_s: 30, bpm: 80, audio_format: 'wav' }), pctx);
    const sub = await provider.submit(task, pctx);
    let snap = null;
    for (let i = 0; i < 240; i++) {
      const p = await provider.poll(sub.externalId, pctx);
      if (p.state === 'succeeded') { snap = p; break; }
      if (p.state === 'failed') throw new Error(`对端报 failed：${JSON.stringify(p.snapshot)}`);
      await new Promise((r) => setTimeout(r, 5000));
    }
    ok(snap, '轮询超时未见 succeeded');
    const [asset] = await provider.artifacts({ externalId: sub.externalId }, pctx);
    const bytes = fs.readFileSync(asset.bytesPath);
    const measured = wavDurationSec(bytes);
    ok(measured != null, 'WAV 时长解析失败');
    const drift = Math.abs(measured - 30) / 30;
    ok(drift <= 0.05, `在线实测 ${measured}s 偏离 30s 超 ±5%（drift=${(drift * 100).toFixed(2)}%）`);
    h.fact('liveT2m', `measured=${measured}s drift=${(drift * 100).toFixed(2)}% sha256=${(asset.sha256 || '').slice(0, 20)}`);
    return { detail: `在线实测 ${measured}s 在 ±5% 内` };
  });
}

/** 构造一段非静音的正弦 WAV（16bit PCM），供 evaluate() 的"好产物⇒pass"断言用。
 *  幅度 0.5 满幅正弦 ⇒ ebur128 响度远高于 -45 LUFS 下限、silencedetect 无静音段 ⇒ 各坏信号都不触发。 */
function makeWav({ sr = 44100, secs = 2, amp = 0.5 } = {}) {
  const ch = 1, bits = 16;
  const frameCount = Math.floor(sr * secs);
  const dataLen = frameCount * ch * (bits / 8);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + dataLen, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(ch, 22);
  h.writeUInt32LE(sr, 24); h.writeUInt32LE(sr * ch * (bits / 8), 28); h.writeUInt16LE(ch * (bits / 8), 32); h.writeUInt16LE(bits, 34);
  h.write('data', 36); h.writeUInt32LE(dataLen, 40);
  const pcm = Buffer.alloc(dataLen);
  for (let i = 0; i < frameCount; i++) {
    const v = Math.round(amp * 32767 * Math.sin(2 * Math.PI * 440 * i / sr));
    pcm.writeInt16LE(v, i * 2);
  }
  return Buffer.concat([h, pcm]);
}

function wavDurationSec(buf) {
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return null;
  let off = 12;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const sz = buf.readUInt32LE(off + 4);
    if (id === 'fmt ') {
      const byteRate = buf.readUInt32LE(off + 16);
      let d = off + 8 + sz;
      while (d + 8 <= buf.length) {
        const did = buf.toString('ascii', d, d + 4);
        const dsz = buf.readUInt32LE(d + 4);
        if (did === 'data') return byteRate > 0 ? dsz / byteRate : null;
        d += 8 + dsz + (dsz % 2);
      }
      return null;
    }
    off += 8 + sz + (sz % 2);
  }
  return null;
}

async function caseEvalSignal(h, ctx) {
  // M2-03 音频自评→reroll：provider.evaluate() 已落地（m2-eval 2026-12-05）。对着真契约验：
  //   · 好产物（非静音 WAV）⇒ 时长测得 + verdict=pass；
  //   · 期望时长对账超差 ⇒ duration_off + reroll（自评→reroll 的信号面）；
  //   · 没传 ffmpeg ⇒ 响度/静音段/节拍诚实 unverified（不拿占位数冒充）；
  //   · 空 input ⇒ BAD_SPEC（不猜音频在哪）；url 形态走 ctx.http.download 面（不另开 fetch）。
  // 确定性：不传 ffmpeg ⇒ 响度/静音恒 null+unverified，不依赖系统是否装了 ffmpeg。
  const provider = createMusicProvider({ baseUrl: BASE });   // 不传 ffmpeg ⇒ 响度/静音诚实 unverified（确定性）
  const goodWav = makeWav({ secs: 2 });                       // 2s 非静音正弦
  await h.test('evaluate 自评面已落地（provider.evaluate 是函数）', () => {
    ok(typeof provider.evaluate === 'function', 'M2-03 自评面应已落地（provider.evaluate）');
    return { detail: 'evaluate() 在' };
  });
  await h.test('好产物（2s 非静音 WAV）⇒ 时长测得 + verdict=pass + 无坏信号', async () => {
    const r = await provider.evaluate({ bytes: goodWav }, {});
    ok(r.metrics.durationSec === 2, `时长应测得 2s，实得 ${r.metrics.durationSec}`);
    eq(r.verdict, 'pass', '非静音好产物应 pass');
    eq(r.reasons.length, 0, `好产物不该有坏信号 reasons，实得 ${JSON.stringify(r.reasons)}`);
    ok(r.ok === true, 'pass 时 ok 应 true');
    return { detail: `duration=${r.metrics.durationSec}s verdict=${r.verdict}` };
  });
  await h.test('期望时长对账超差 ⇒ duration_off + reroll（自评→reroll 信号）', async () => {
    const r = await provider.evaluate({ bytes: goodWav, expectedDurationSec: 30 }, {});
    eq(r.verdict, 'reroll', '实测 2s vs 期望 30s 超容差应 reroll');
    ok(r.reasons.some((x) => x.startsWith('duration_off')), `应有 duration_off 理由，实得 ${JSON.stringify(r.reasons)}`);
    ok(r.ok === false, 'reroll 时 ok 应 false');
    return { detail: 'duration_off 触发 reroll' };
  });
  await h.test('没传 ffmpeg ⇒ 响度/静音段诚实 unverified（不拿占位数冒充）', async () => {
    const r = await provider.evaluate({ bytes: goodWav }, {});
    ok(r.metrics.loudnessLufs === null, `ffmpeg 没配响度应 null，实得 ${r.metrics.loudnessLufs}`);
    ok(r.metrics.silenceRatio === null, `ffmpeg 没配静音占比应 null，实得 ${r.metrics.silenceRatio}`);
    ok(r.unverified.some((x) => x.includes('响度')), '响度应进 unverified');
    ok(r.unverified.some((x) => x.includes('静音')), '静音段应进 unverified');
    return { detail: '响度/静音诚实 unverified' };
  });
  await h.test('节拍检测本机无库 ⇒ beat 恒 null + 恒 unverified（不硬造）', async () => {
    const r = await provider.evaluate({ bytes: goodWav }, {});
    ok(r.metrics.beat === null, 'beat 应恒 null（本机无节拍库）');
    ok(r.unverified.some((x) => x.includes('节拍')), '节拍应进 unverified');
    return { detail: 'beat 恒 unverified' };
  });
  await h.test('空 input ⇒ BAD_SPEC（不猜音频在哪）', async () => {
    let threw = null;
    try { await provider.evaluate({}, {}); } catch (e) { threw = e; }
    ok(threw && threw.code === 'BAD_SPEC', `空 input 应 BAD_SPEC，实得 ${threw ? threw.code : '没抛'}`);
    return { detail: '空 input 被拒' };
  });
  await h.test('url 形态经 ctx.http.download 面取件（不另开 fetch）', async () => {
    // 复用 contract 的假 ACE-Step 的 /v1/audio 下载面：evaluate({url}) 应走同一 download 通道落 tempDir 再评。
    const fake = await startFakeAce();
    const pctx = makeCtx(fake.baseUrl);
    try {
      const r = await provider.evaluate({ url: `${fake.baseUrl}/v1/audio` }, pctx);
      ok(r.metrics.durationSec === 1, `假服务 WAV 应测得 1s，实得 ${r.metrics.durationSec}`);
      eq(r.verdict, 'pass', '假服务非静音 WAV 应 pass');
      return { detail: 'url 经 download 面取件自评' };
    } finally {
      fake.server.close();
    }
  });
}

async function caseAudioRange(h, ctx) {
  // M2-04 Range/206：测 src/web-range.mjs 的 computeRange —— index.mjs 路由真正调用的就是它（非副本）。
  // 纪律：supportsRange 未开或无 Range 头 ⇒ 必须返回 null（整取 200），宁可不给拖动也不假装 206。
  const buf = Buffer.from('0123456789');   // 10 字节，内容即下标，便于逐字节断言切片
  const total = buf.length;
  await h.test('bytes=0-4 ⇒ 206、切 5 字节、Content-Range 精确', () => {
    const r = computeRange(buf, 'bytes=0-4', true);
    ok(r, 'supportsRange 且带 Range 应走 206');
    eq(r.status, 206, 'status 应 206');
    eq(r.slice.toString(), '01234', '切片内容应是下标 0..4');
    eq(r.contentLength, 5, 'contentLength 应等于切片长度');
    eq(r.contentRange, `bytes 0-4/${total}`, 'Content-Range 应是 bytes 0-4/10');
    return { detail: 'bytes=0-4 切片正确' };
  });
  await h.test('bytes=5-（开区间到末尾）⇒ 206、切尾 5 字节、Content-Range 到 total', () => {
    const r = computeRange(buf, 'bytes=5-', true);
    ok(r, '开区间应走 206');
    eq(r.slice.toString(), '56789', '切片应是下标 5..9');
    eq(r.contentRange, `bytes 5-${total - 1}/${total}`, 'Content-Range 应是 bytes 5-9/10');
    return { detail: 'bytes=5- 开区间正确' };
  });
  await h.test('bytes=0-9（全量）⇒ 206 且整段；越界上界被夹到末尾不越读', () => {
    const full = computeRange(buf, 'bytes=0-99', true);
    ok(full, '越界 Range 仍应走 206（夹到末尾）');
    eq(full.slice.toString(), '0123456789', '上界越界应夹到 total-1，切片=全量');
    eq(full.contentRange, `bytes 0-${total - 1}/${total}`, 'Content-Range 上界应夹到 9');
    return { detail: '越界上界夹到末尾' };
  });
  await h.test('单字节 bytes=3-3 ⇒ 206、切 1 字节', () => {
    const r = computeRange(buf, 'bytes=3-3', true);
    ok(r, '单字节 Range 应走 206');
    eq(r.slice.toString(), '3', '切片应是单字节 3');
    eq(r.contentRange, `bytes 3-3/${total}`, 'Content-Range 应是 bytes 3-3/10');
    return { detail: '单字节切片正确' };
  });
  await h.test('无 Range 头 ⇒ null（整取 200，不假装 206）', () => {
    eq(computeRange(buf, undefined, true), null, '无 Range 头应返回 null ⇒ 整取 200');
    return { detail: '无头整取' };
  });
  await h.test('supportsRange=false + 带 Range ⇒ null（未实测过 206 绝不假装支持）', () => {
    eq(computeRange(buf, 'bytes=0-4', false), null, 'supportsRange=false 应返回 null ⇒ 整取 200');
    return { detail: 'supportsRange=false 不假装 206' };
  });
  await h.test('畸形 Range 头（无 bytes= 前缀）⇒ null（不崩、不假装 206）', () => {
    eq(computeRange(buf, 'items=0-4', true), null, '非 bytes= 的 Range 应返回 null');
    return { detail: '畸形头不崩' };
  });
}

const RUNNERS = { contract: caseContract, 'ref-consent': caseRefConsent, t2m: caseT2m, 'eval-signal': caseEvalSignal, 'audio-range': caseAudioRange };

async function main() {
  const argv = parseArgs(process.argv.slice(2));
  const c = argv.case;
  if (!c) return usage(`必须 --case <${CASES.join('|')}>`);
  if (!CASES.includes(c)) return usage(`未知 --case：${c}`);
  const h = createHarness({ script: 'm2_music.mjs', caseName: c, argv });
  h.impl('provider-music', 'real', 'dsh-media-core/src/providers/music/provider.mjs');
  h.fact('adjudication', 'lead 2026-12-05：音乐走 DGX ACE-Step 原生 API，不走 GeekPro :8190 壳');
  h.fact('providerName', 'dsh-media-provider-music');
  const home = makeHome(`m2-music-${c}`);
  try {
    const ctx = { home, argv };
    const extra = await RUNNERS[c](h, ctx, argv);
    return h.finish(extra || {});
  } finally {
    home.cleanup();
  }
}

const code = await runMain('m2_music.mjs', process.argv.slice(2).find((a, i, arr) => arr[i - 1] === '--case'), main, { args: process.argv.slice(2) });
process.exit(code);