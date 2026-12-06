// 本地 fixture 云（Lane A · 验收基座）
// ────────────────────────────────────────────────────────────────────────────
// 目的：让 m0_cloud / m0_spike_worker 一类判据脚本在**零公网、零 API key** 的前
// 提下跑通「multipart 上传 / 鉴权头回显 / 8 MB 二进制下载 / SSE 可断流续传 / 取
// 消可观测」五条链路（design-implementation.md §3.2、§4；build-plan-m0.md §1.2）。
//
// 纪律：
//   · 只用 node 内置模块（node:http / node:crypto），禁止任何运行时依赖与公网出站。
//   · 只监听 127.0.0.1；给 key 也不出网——`Authorization` 收到的值只回显不转发。
//   · 观测面（/​__obs）是判据的唯一事实源：脚本不许靠"没报错"判绿。
//
// 用法（判据脚本里）：
//   const cloud = await startFakeCloud({ canary });
//   … cloud.baseUrl + '/v1/images/generations' …
//   const obs = await cloud.obs();
//   await cloud.close();
//
// 替换点：无。这是**被测夹具**，不是被测物；真实现（Lane 的 worker）替换的是调用方。
'use strict';

import http from 'node:http';
import crypto from 'node:crypto';

export const DEFAULT_CANARY = 'CANARY-SECRET-8f2c1d47b6a3';
export const BLOB_SIZE = 8 * 1024 * 1024; // 8 MiB，§3.2 判据 3

/** 确定性 8 MiB 负载：调用方可独立算出期望 sha256，不依赖服务端自报。 */
export function blobBytes(len = BLOB_SIZE) {
  const b = Buffer.allocUnsafe(len);
  // 非线性但确定，避免全零被"压缩/去重"类实现蒙过
  for (let i = 0; i < len; i++) b[i] = (i * 131 + (i >>> 8) * 17 + 7) & 0xff;
  return b;
}
export function blobSha256(len = BLOB_SIZE) {
  return crypto.createHash('sha256').update(blobBytes(len)).digest('hex');
}

/** 极简单 part 解析（够 multipart 判据用；不做流式，夹具尺寸可控）。 */
function parseMultipart(buf, boundary) {
  const delim = Buffer.from('--' + boundary);
  const parts = [];
  let pos = buf.indexOf(delim);
  while (pos >= 0) {
    const start = pos + delim.length;
    const next = buf.indexOf(delim, start);
    if (next < 0) break;
    let chunk = buf.subarray(start, next);
    if (chunk.subarray(0, 2).toString() === '\r\n') chunk = chunk.subarray(2);
    if (chunk.subarray(chunk.length - 2).toString() === '\r\n') chunk = chunk.subarray(0, chunk.length - 2);
    const sep = chunk.indexOf('\r\n\r\n');
    if (sep > 0) {
      const rawHeaders = chunk.subarray(0, sep).toString('utf8');
      const body = chunk.subarray(sep + 4);
      const headers = {};
      for (const line of rawHeaders.split('\r\n')) {
        const i = line.indexOf(':');
        if (i > 0) headers[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
      }
      const cd = headers['content-disposition'] || '';
      const name = (/name="([^"]*)"/.exec(cd) || [])[1];
      const filename = (/filename="([^"]*)"/.exec(cd) || [])[1];
      parts.push({ name, filename, contentType: headers['content-type'], body });
    }
    pos = next;
  }
  return parts;
}

const OBS_HEADERS = ['authorization', 'x-trace', 'x-canary', 'x-api-key', 'last-event-id', 'content-type', 'content-length', 'accept'];

export async function startFakeCloud(opts = {}) {
  const canary = opts.canary || DEFAULT_CANARY;
  const state = {
    requests: [], // {method,path,headers,idemKey}
    aborted: [], // {path,at,bytesSent,reason} ← 取消/断流的可观测证据
    submitCounts: {}, // idemKey → POST /queue/fal/… 次数（判"不重复扣配额/不重复提交"）
    jobs: {}, // request_id → {idemKey,cancelled,eventsSent,responseServed}
    shaSeen: {}, // path → sha256（multipart 收流对账）
    downloads: 0,
    inflight: {}, // rid → {rid,bytesWritten,startedAt,pace} ← "传输中"的可观测证据（取消必须在真在途时发起）
    knobs: { sseBreakAfter: null, latencyMs: 0, failNext: null }, // 判据脚本注入故障
    tickets: {}, // ticket → {ref,value,used,issuedAt}（鉴权头唯一注入点在"worker"侧）
  };

  const record = (req, extra = {}) => {
    const headers = {};
    for (const h of OBS_HEADERS) if (req.headers[h] !== undefined) headers[h] = String(req.headers[h]);
    const rec = { method: req.method, path: req.url, headers, at: Date.now(), ...extra };
    state.requests.push(rec);
    if (state.requests.length > 500) state.requests.shift();
    return rec;
  };

  const json = (res, code, obj, extraHeaders = {}) => {
    const body = Buffer.from(JSON.stringify(obj));
    res.writeHead(code, { 'content-type': 'application/json', 'content-length': body.length, ...extraHeaders });
    res.end(body);
  };

  const readBody = (req) =>
    new Promise((resolve, reject) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => resolve(Buffer.concat(chunks)));
      req.on('error', reject);
    });

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const path = url.pathname;
    const abortWatch = (label, getBytes) => {
      req.on('close', () => {
        if (!res.writableEnded) {
          state.aborted.push({ path: label, at: Date.now(), bytesSent: getBytes(), reason: 'client_aborted' });
        }
      });
    };
    // Node 25：res.bytesWritten 在**传输途中**是 undefined（只有 socket.bytesWritten 在走）。
    // 判据要的"已发出多少字节"必须由夹具自己计，否则恒为 0 → 断言变空跑。
    const byteCounter = () => {
      let n = 0;
      const w = (chunk) => { n += Buffer.byteLength(chunk); return res.write(chunk); };
      return { w, get bytes() { return n; }, socketBytes: () => res.socket?.bytesWritten ?? null };
    };

    try {
      // ── 管理面 ──────────────────────────────────────────────────────────
      if (path === '/__health') return json(res, 200, { ok: true, canary_len: canary.length });
      if (path === '/__reset') {
        state.requests = []; state.aborted = []; state.submitCounts = {}; state.jobs = {};
        state.shaSeen = {}; state.downloads = 0; state.tickets = {}; state.inflight = {};
        state.knobs = { sseBreakAfter: opts.sseBreakAfter ?? null, latencyMs: 0, failNext: null };
        return json(res, 200, { ok: true });
      }
      if (path === '/__obs') return json(res, 200, state);
      if (path === '/__admin' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
        Object.assign(state.knobs, body);
        return json(res, 200, { ok: true, knobs: state.knobs });
      }
      if (path === '/__ticket' && req.method === 'POST') {
        // 一次性 ticket：判据脚本（扮演 core）在此登记密钥，worker 只能凭 ticket 反查一次
        const { ref, value } = JSON.parse((await readBody(req)).toString('utf8') || '{}');
        const ticket = 'tk-' + crypto.randomBytes(6).toString('hex');
        state.tickets[ticket] = { ref, value, used: false, issuedAt: Date.now() };
        return json(res, 200, { ticket, ref, ttlMs: 60_000 });
      }
      if (path === '/__ticket/consume' && req.method === 'POST') {
        const { ticket } = JSON.parse((await readBody(req)).toString('utf8') || '{}');
        const t = state.tickets[ticket];
        if (!t) return json(res, 404, { error: 'TICKET_UNKNOWN' });
        if (t.used) return json(res, 401, { error: 'TICKET_CONSUMED' });
        if (Date.now() - t.issuedAt > 60_000) return json(res, 401, { error: 'TICKET_EXPIRED' });
        t.used = true;
        return json(res, 200, { headerName: 'Authorization', headerValue: 'Bearer ' + t.value });
      }

      // 故障注入：判据脚本要求"下一次返回 401/429"时用
      if (state.knobs.failNext) {
        const f = state.knobs.failNext;
        // 注入故障的那几次请求**也要留档**：否则"限流后不许打爆"这类判据看不到我方发了几次，
        // 只能看到一个 requests=[] 的现场 —— 判据会退化成空跑（2026-12-04 被自己的空跑防线抓到）。
        record(req, { injected: f.status || 429 });
        // times>1 时连续注入 N 次（判"限流后不许打爆"要的是"上游连拒三次"这种真实形状，
        // 一次一注会让判据只能测单次翻译，测不到退避节奏）。
        state.knobs.failNext = Number(f.times) > 1 ? { ...f, times: Number(f.times) - 1 } : null;
        const hdr = {};
        if (f.retryAfterMs) hdr['retry-after'] = String(Math.ceil(f.retryAfterMs / 1000));
        return json(res, f.status || 429, { error: f.error || 'injected', retryAfterMs: f.retryAfterMs || null }, hdr);
      }
      if (state.knobs.latencyMs) await new Promise((r) => setTimeout(r, state.knobs.latencyMs));

      // 对端**不回包**注入（给"我方必须限时失败"类判据与 worker 自检用）：`?never=1` ⇒ 挂着不应答。
      // 30 s 自动放行，免得谁忘了关把 CI 钉死；留痕进 state.hangs（/__obs 里看得见），客户端 abort 也记。
      if (url.searchParams.get('never')) {
        record(req, { never: true });   // 请求必须照样留痕：否则"确实在打"这类前置永远不成立（判据会误判成空跑）
        state.hangs = state.hangs || [];
        const recH = { path, at: Date.now(), releasedAt: null, reason: null };
        state.hangs.push(recH);
        const closed = new Promise((r) => req.once('aborted', () => { recH.reason = 'client_aborted'; r(); }));
        await Promise.race([closed, new Promise((r) => setTimeout(r, 30000).unref())]);
        recH.releasedAt = Date.now();
        if (!recH.reason) recH.reason = 'fixture_timeout_release';
        try { json(res, 504, { error: 'fixture_never_release', reason: recH.reason, waitedMs: recH.releasedAt - recH.at }); } catch { /* 客户端已走 */ }
        return;
      }

      // 契约缺陷注入：200 但应答体缺我方依赖的字段（缺 request_id / 缺 url…）。
      // 这档与 5xx **必须能分开构造**：上游 500 是等上游，200 少字段要查我方解析与协议版本。
      const stripFrom = (obj) => {
        const sn = state.knobs.stripNext;
        if (!sn || !Array.isArray(sn.fields) || !obj || typeof obj !== 'object') return obj;
        if (Array.isArray(sn.pathIncludes) && !sn.pathIncludes.some((x) => String(req.url || '').includes(x))) return obj;
        for (const f of sn.fields) delete obj[f];
        state.knobs.stripNext = Number(sn.times) > 1 ? { ...sn, times: Number(sn.times) - 1 } : null;
        state.contractStrips = (state.contractStrips || 0) + 1;
        return obj;
      };
      state.contractStrips = state.contractStrips || 0;

      // ── 直取型（OpenAI images 形态）───────────────────────────────────
      if (path === '/v1/images/generations' && req.method === 'POST') {
        const bodyBuf = await readBody(req);
        const body = JSON.parse(bodyBuf.toString('utf8') || '{}');
        record(req, { bodyKeys: Object.keys(body), bytes: bodyBuf.length, echoTrace: String(req.headers['x-trace'] ?? '') || null });
        const auth = req.headers['authorization'];
        if (!auth) return json(res, 401, { error: 'missing_authorization' });
        const png = pngBytes();
        res.writeHead(200, {
          'content-type': 'application/json',
          'x-echo-trace': String(req.headers['x-trace'] ?? ''),
          'x-echo-canary': String(req.headers['x-canary'] ?? ''),
        });
        res.end(Buffer.from(JSON.stringify({
          created: Math.floor(Date.now() / 1000),
          data: [{ b64_json: png.toString('base64'), revised_prompt: body.prompt ?? null }],
          usage_echo: { size: body.size ?? null, quality: body.quality ?? null, n: body.n ?? 1 },
        })));
        return;
      }

      // ── multipart 上传（§3.2 判据 1：服务端收到字节流 sha256 与本地一致）──
      if (path === '/multipart/echo' && req.method === 'POST') {
        const ct = String(req.headers['content-type'] || '');
        const m = /boundary=(.+)$/.exec(ct);
        if (!m) return json(res, 400, { error: 'not_multipart' });
        const buf = await readBody(req);
        const parts = parseMultipart(buf, m[1].replace(/^"|"$/g, ''));
        const file = parts.find((p) => p.filename) || parts[0];
        const sha = file ? crypto.createHash('sha256').update(file.body).digest('hex') : null;
        const fields = {};
        for (const p of parts) if (!p.filename && p.name) fields[p.name] = p.body.toString('utf8');
        record(req, { multipart: true, parts: parts.length, bytes: buf.length, fields });
        if (file) state.shaSeen['/multipart/echo'] = sha;
        return json(res, 200, {
          sha256: sha,
          bytes: file ? file.body.length : 0,
          filename: file ? file.filename : null,
          contentType: file ? file.contentType : null,
          fields,
          echoTrace: req.headers['x-trace'] ?? null,
        });
      }

      // ── 8 MiB 二进制下载（§3.2 判据 3：bytes/sha256/content-type 三项对账）──
      if (path === '/blob/8mb' && req.method === 'GET') {
        record(req, {});
        state.downloads++;
        const data = blobBytes();
        // ?pace=<ms>：每块之间限速。判据脚本用它把"传输中"变成**确定态**（不靠猜毫秒）。
        // ?rid=<id>：给这次传输一个可观测句柄，判据脚本"看到已发字节 > 0"才下手取消。
        const pace = Math.max(0, Number(url.searchParams.get('pace') || 0));
        const rid = url.searchParams.get('rid') || `${path}#${state.downloads}`;
        const cnt = byteCounter();
        const inflight = { rid, bytesWritten: 0, startedAt: Date.now(), pace, total: data.length };
        state.inflight[rid] = inflight;
        const closed = new Promise((r) => res.once('close', r));
        abortWatch(path, () => cnt.bytes);
        res.writeHead(200, {
          'content-type': 'application/octet-stream',
          'content-length': data.length,
          etag: '"sha256:' + blobSha256().slice(0, 16) + '"',
        });
        // 分块写，让"传输中取消"真能观察到（一次性 end 会让 close 无从判定）
        const CH = 64 * 1024;
        try {
          for (let i = 0; i < data.length && !res.destroyed; i += CH) {
            if (!cnt.w(data.subarray(i, i + CH))) {
              // drain 与 close 竞速：客户端取消后 drain 可能永不到来，挂在那里就是隐形卡死
              await Promise.race([new Promise((r) => res.once('drain', r)), closed]);
            }
            inflight.bytesWritten = cnt.bytes;
            if (res.destroyed || res.writableEnded) break;
            if (pace) await Promise.race([new Promise((r) => setTimeout(r, pace)), closed]);
          }
          if (!res.destroyed && !res.writableEnded) res.end();
        } finally {
          inflight.finishedAt = Date.now();
          delete state.inflight[rid];
        }
        return;
      }

      // ── fal Queue 形态：queue.fal.run → status_url(SSE) → cancel_url ──
      const qm = /^\/queue\/fal\/([^/]+)$/.exec(path);
      if (qm && req.method === 'POST') {
        const bodyBuf = await readBody(req);
        const body = JSON.parse(bodyBuf.toString('utf8') || '{}');
        const idemKey = body.__idemKey || body.prompt || 'no-idem';
        record(req, { idemKey, bytes: bodyBuf.length, authed: Boolean(req.headers['authorization']) });
        if (!req.headers['authorization']) return json(res, 401, { error: 'missing_authorization' });   // 与直取型同一条对端纪律
        state.submitCounts[idemKey] = (state.submitCounts[idemKey] || 0) + 1;
        const request_id = 'req-' + crypto.randomBytes(6).toString('hex');
        state.jobs[request_id] = {
          idemKey, cancelled: false, eventsSent: 0, responseServed: false,
          totalEvents: Number(body.__events ?? 6), breakAfter: body.__breakAfter ?? state.knobs.sseBreakAfter ?? null,
        };
        const base = `http://127.0.0.1:${server.address().port}`;
        return json(res, 202, stripFrom({
          request_id,
          status_url: `${base}/queue/fal/status/${request_id}`,
          response_url: `${base}/queue/fal/response/${request_id}`,
          cancel_url: `${base}/queue/fal/cancel/${request_id}`,
        }));
      }

      let sm = /^\/queue\/fal\/status\/([^/]+)$/.exec(path);
      if (sm && req.method === 'GET') {
        const job = state.jobs[sm[1]];
        if (!job) return json(res, 404, { error: 'unknown_request_id' });
        const lastEventId = Number(req.headers['last-event-id'] ?? url.searchParams.get('lastEventId') ?? 0);
        record(req, { request_id: sm[1], lastEventId: Number.isFinite(lastEventId) ? lastEventId : 0 });
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
        const cntSse = byteCounter();
        abortWatch(path, () => cntSse.bytes);
        let i = Number.isFinite(lastEventId) ? lastEventId : 0;
        const stopAt = job.breakAfter != null ? Math.min(job.totalEvents, job.breakAfter) : job.totalEvents;
        for (; i < stopAt && !res.destroyed; i++) {
          const ev = { status: i === job.totalEvents - 1 ? 'COMPLETED' : 'IN_PROGRESS', queuePosition: job.totalEvents - i, seq: i + 1 };
          cntSse.w(`id: ${i + 1}\nevent: message\ndata: ${JSON.stringify(ev)}\n\n`);
          job.eventsSent = i + 1;
          await new Promise((r) => setTimeout(r, opts.sseIntervalMs ?? 5));
        }
        if (res.destroyed) return;
        if (job.breakAfter != null && !job.broke && i >= stopAt && i < job.totalEvents) {
          // 模拟"服务端断流"：**只断一次**（每次都断就成了永久故障，测不出续传能力）
          job.broke = true;
          res.destroy();
          state.aborted.push({ path, at: Date.now(), bytesSent: cntSse.bytes, reason: 'server_break' });
          return;
        }
        cntSse.w(`event: done\ndata: {"status":"COMPLETED"}\n\n`);
        res.end();
        return;
      }

      sm = /^\/queue\/fal\/cancel\/([^/]+)$/.exec(path);
      if (sm && req.method === 'POST') {
        const job = state.jobs[sm[1]];
        record(req, { request_id: sm[1] });
        if (!job) return json(res, 404, { error: 'unknown_request_id' });
        job.cancelled = true;
        return json(res, 200, { status: 'cancelled', request_id: sm[1] });
      }

      sm = /^\/queue\/fal\/response\/([^/]+)$/.exec(path);
      if (sm && req.method === 'GET') {
        const job = state.jobs[sm[1]];
        record(req, { request_id: sm[1] });
        if (!job) return json(res, 404, { error: 'unknown_request_id' });
        job.responseServed = true;
        return json(res, 200, {
          images: [{ url: `http://127.0.0.1:${server.address().port}/blob/8mb`, width: 1024, height: 576, content_type: 'image/png' }],
          payload: { reported: { bytes: BLOB_SIZE, dims: { w: 1024, h: 576 }, duration: null } },
        });
      }

      // ── 通用可断流 SSE（给 spike 复用；支持 ?breakAfter=N&total=M）──────
      if (path === '/sse/stream' && req.method === 'GET') {
        const total = Number(url.searchParams.get('total') ?? 6);
        const brk = url.searchParams.get('breakAfter');
        const stopAt = brk == null ? total : Math.min(total, Number(brk));
        const from = Number(req.headers['last-event-id'] ?? url.searchParams.get('lastEventId') ?? 0);
        record(req, { sse: true, lastEventId: from });
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        const cntSse2 = byteCounter();
        abortWatch(path, () => cntSse2.bytes);
        let i = Number.isFinite(from) ? from : 0;
        for (; i < stopAt && !res.destroyed; i++) {
          cntSse2.w(`id: ${i + 1}\ndata: {"seq":${i + 1},"state":"running","percent":${Math.round(((i + 1) / total) * 100)}}\n\n`);
          await new Promise((r) => setTimeout(r, opts.sseIntervalMs ?? 5));
        }
        if (res.destroyed) return;
        if (brk != null && i < total) { res.destroy(); state.aborted.push({ path, at: Date.now(), bytesSent: cntSse2.bytes, reason: 'server_break' }); return; }
        cntSse2.w(`event: done\ndata: {"state":"succeeded"}\n\n`);
        res.end();
        return;
      }

      return json(res, 404, { error: 'no_such_route', path });
    } catch (err) {
      return json(res, 500, { error: 'fixture_cloud_internal', detail: String(err && err.message || err) });
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(Number(opts.port ?? 0), '127.0.0.1', resolve);
  });
  const port = server.address().port;

  return {
    port,
    baseUrl: `http://127.0.0.1:${port}`,
    canary,
    state,
    async obs() {
      const r = await fetch(`${this.baseUrl}/__obs`);
      return await r.json();
    },
    async admin(patch) {
      const r = await fetch(`${this.baseUrl}/__admin`, { method: 'POST', body: JSON.stringify(patch) });
      return await r.json();
    },
    async reset() { await fetch(`${this.baseUrl}/__reset`, { method: 'POST' }); },
    async close() {
      server.closeAllConnections?.();
      await new Promise((r) => server.close(r));
    },
  };
}

// 一张最小合法 PNG（1×1，红）——供直取型出卡用；不是占位文件，是可解码图。
function pngBytes() {
  return Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  );
}

// 直接 `node server.mjs` 起一个常驻实例，方便手工 curl 核对
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) {
  const port = Number(process.env.FAKE_CLOUD_PORT ?? 0);
  startFakeCloud({ port }).then((c) => {
    process.stdout.write(`fake-cloud listening ${c.baseUrl}\n`);
  });
}
