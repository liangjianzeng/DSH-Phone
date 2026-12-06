// 注入式替身：受管 worker 通道（§2.4）—— 真发 HTTP，只打 127.0.0.1 的 fixture 云
// ────────────────────────────────────────────────────────────────────────────
// 替身范围：core↔worker 的 stdio NDJSON 协议在判据里退化成了**同进程函数调用**，
// 但下面这些行为是**真的**：真发请求、真落盘、真按 AbortController 取消、真带
// Last-Event-ID 续传、真走一次性 ticket 反查鉴权头、超限帧真 spill。
// Lane C 的产品 worker 落地后，`contract.mjs` 的候选路径命中即换人，判据不动。
//
// 纪律落点：
//   · 鉴权头只在"worker 内"拼装：调用方只给 `authRef`（ticket），值靠 consume 反查，
//     单次消费 + TTL 60 s；日志里只出现 ref/ticket，**永不出现明文**。
//   · 帧 ≤ 64 KB，超限走 fileRef（spill 到 tempDir）——canary grep 覆盖 spill。
'use strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { assertAllowedUrl } from '../lib/util.mjs';
import { V } from '../lib/vocab.mjs';   // 取词：对端故障用 PEER_FAULT（BAD_RESPONSE 属 IPC 命名空间）

const MAX_FRAME = 64 * 1024;

export function createTicketVault({ ttlMs = 60_000, clock = () => Date.now() } = {}) {
  const vault = new Map();
  let n = 0;
  return {
    issue(ref, value) {
      const ticket = `tk-${(++n).toString().padStart(3, '0')}-${crypto.randomBytes(4).toString('hex')}`;
      vault.set(ticket, { ref, value, used: false, at: clock() });
      return ticket;
    },
    consume(ticket) {
      const rec = vault.get(ticket);
      if (!rec) { const e = new Error('TICKET_UNKNOWN'); e.code = 'AUTH'; throw e; }
      if (rec.used) { const e = new Error('TICKET_CONSUMED（一次性 ticket 第二次使用）'); e.code = 'AUTH'; throw e; }
      if (clock() - rec.at > ttlMs) { const e = new Error('TICKET_EXPIRED（TTL 60 s）'); e.code = 'AUTH'; throw e; }
      rec.used = true;
      return { headerName: 'Authorization', headerValue: `Bearer ${rec.value}` };
    },
    stats: () => ({ issued: n, consumed: [...vault.values()].filter((v) => v.used).length }),
  };
}

export function createWorkerChannel({ home, logSink, secrets = {}, noNet = false, clock = () => Date.now(), leakCanaryIntoLog = false, redact = true } = {}) {
  const inflight = new Map(); // id → AbortController
  const cancelled = new Set(); // 被 cancel() 主动取消过的 id
  let seq = 0;
  const log = (level, text) => {
    if (!logSink) return;
    if (redact) { logSink.write(level, text); return; }
    // negative control 用：绕过脱敏串表直接写盘，用来证明 canary grep 真的能抓到东西
    fs.appendFileSync(logSink.file, `[worker:${level}] ${text}\n`);
  };
  const spillIfNeeded = (obj) => {
    const s = JSON.stringify(obj);
    if (Buffer.byteLength(s) <= MAX_FRAME) return { json: obj };
    const p = path.join(home.temp, `frame-${++seq}.json`);
    fs.writeFileSync(p, s);
    return { fileRef: p, size: Buffer.byteLength(s) };
  };

  function headersFor(opts = {}) {
    const h = { ...(opts.headers || {}) };
    if (opts.authRef) {
      // 鉴权头唯一注入点在 worker 内：拿 ticket 反查，就地拼头，明文不进日志
      const { headerName, headerValue } = secrets.consume(opts.authRef);
      h[headerName] = headerValue;
      log('info', `auth_acquire ref=${opts.authRef} → ${headerName}: ***（值不进日志）`);
    }
    return h;
  }

  async function request(op, url, opts = {}) {
    assertAllowedUrl(url, { noNet });
    const id = opts.id || `${op}-${++seq}`;
    const ac = new AbortController();
    inflight.set(id, ac);
    const started = clock();
    try {
      const init = { method: opts.method || (op === 'http' ? 'GET' : 'GET'), headers: headersFor(opts), signal: ac.signal };
      if (opts.bodyJson !== undefined) {
        init.body = typeof opts.bodyJson === 'string' ? opts.bodyJson : JSON.stringify(opts.bodyJson);
        init.headers['content-type'] = init.headers['content-type'] || 'application/json';
      }
      if (leakCanaryIntoLog && Object.prototype.hasOwnProperty.call(opts, '__canary')) {
        // 只在 negative control 下发生：把密钥串写进 stderr，用来证明 grep 断言不是空跑
        log('warn', `leaking canary for negative control: ${opts.__canary}`);
      }
      const res = await fetch(url, init);
      const timing = { ttfbMs: clock() - started, wallMs: clock() - started };
      // **收到响应头不等于请求结束**：inflight 必须活到响应体读完，否则 8 MiB 下载到一半
      // cancel() 会报 "no inflight"（§2.4 要求 cancel 覆盖 http/download/sse_open 全程）。
      return { id, res, timing, settle: () => { inflight.delete(id); } };
    } catch (e) {
      inflight.delete(id);
      const aborted = cancelled.has(id) || e.name === 'AbortError' || e?.cause?.name === 'AbortError' || /abort/i.test(String(e?.message || ''));
      if (aborted) { const err = new Error(`ABORTED(${e.name})`); err.code = 'ABORTED'; err.reqId = id; throw err; }
      const err = new Error(String(e && e.message || e));
      err.code = /ECONNREFUSED|ENOTFOUND|ETIMEDOUT/.test(String(e)) ? 'CONNECT_TIMEOUT' : V.failureCode('PEER_FAULT');
      err.reqId = id;
      throw err;
    }
  }

  return {
    /** req{op:'http'} —— 单跳请求。返回 {status, headers, json, bytes, timing}。 */
    async http(opts = {}) {
      const { id, res, timing, settle } = await request('http', opts.url, opts);
      let buf;
      try { buf = Buffer.from(await res.arrayBuffer()); }
      catch (e) { const err = new Error(`ABORTED(${e.name})`); err.code = 'ABORTED'; err.reqId = id; throw err; }
      finally { settle(); }
      const frame = spillIfNeeded({ status: res.status, headers: Object.fromEntries(res.headers.entries()), body: buf.toString('base64') });
      let json = null;
      try { json = JSON.parse(buf.toString('utf8')); } catch {}
      return { id: opts.id ?? id, ok: true, status: res.status, headers: Object.fromEntries(res.headers.entries()), json, bytes: buf.length, timing, frame };
    },

    /** req{op:'download'} —— 二进制流式落盘 + 三项对账（bytes/sha256/content-type）。 */
    async download(opts = {}) {
      const { id, res, settle } = await request('download', opts.url, opts);
      let buf;
      try {
        if (!res.ok) { const e = new Error(`download ${res.status}`); e.code = V.failureCode('PEER_FAULT'); e.reqId = id; throw e; }
        buf = Buffer.from(await res.arrayBuffer());
      } catch (e) {
        const aborted = cancelled.has(id) || e.name === 'AbortError' || e?.cause?.name === 'AbortError';
        if (aborted || String(e.code || '').includes('ABORT')) { const err = new Error(`ABORTED(${e.name || e.code})`); err.code = 'ABORTED'; err.reqId = id; throw err; }
        throw e;
      } finally { settle(); }
      if (opts.maxBytes != null && buf.length > opts.maxBytes) { const e = new Error(`超 maxBytes ${opts.maxBytes}`); e.code = V.failureCode('PEER_FAULT'); throw e; }
      const dest = path.join(home.temp, `dl-${crypto.randomBytes(4).toString('hex')}`);
      fs.writeFileSync(dest, buf);
      return { path: dest, bytes: buf.length, sha256: crypto.createHash('sha256').update(buf).digest('hex'), contentType: res.headers.get('content-type') };
    },

    /** req{op:'multipart'} —— multipart 上传（服务端回 sha256 供对账）。 */
    async multipart(opts = {}) {
      assertAllowedUrl(opts.url, { noNet });
      const id = `multipart-${++seq}`;
      const ac = new AbortController();
      inflight.set(id, ac);
      try {
        const fd = new FormData();
        for (const [k, v] of Object.entries(opts.fields || {})) fd.append(k, String(v));
        const file = opts.file;
        fd.append(file.field || 'file', new Blob([file.bytes], { type: file.contentType || 'application/octet-stream' }), file.filename || 'blob.bin');
        const res = await fetch(opts.url, { method: 'POST', body: fd, headers: sanitize(headersFor(opts)) });
        const json = await res.json().catch(() => null);
        return { id, status: res.status, json };
      } finally { inflight.delete(id); }
    },

    /** req{op:'sse_open'} —— 长连接；断线由调用方带 cursor/lastEventId 重开（worker 只负责透传游标）。 */
    async * sseOpen(opts = {}) {
      const { res, settle } = await request('sse', opts.url, { method: 'GET', headers: { ...(opts.headers || {}), accept: 'text/event-stream', ...(opts.lastEventId ? { 'last-event-id': String(opts.lastEventId) } : {}) }, authRef: opts.authRef });
      const reader = res.body.getReader();
      // 流期间也必须可 cancel：settle 放到整段读取结束（含调用方 break/return）
      try {
      const dec = new TextDecoder();
      let bufText = '';
      let evId = opts.lastEventId ?? 0;
      let n = 0;
      while (true) {
        let chunk;
        try { chunk = await reader.read(); } catch (e) { const err = new Error('ABORTED'); err.code = 'ABORTED'; throw err; }
        if (chunk.done) break;
        bufText += dec.decode(chunk.value, { stream: true });
        let idx;
        while ((idx = bufText.indexOf('\n\n')) >= 0) {
          const raw = bufText.slice(0, idx);
          bufText = bufText.slice(idx + 2);
          const fields = {};
          for (const line of raw.split('\n')) {
            const c = line.indexOf(':');
            if (c > 0) fields[line.slice(0, c).trim()] = line.slice(c + 1).trim();
          }
          if (fields.id) evId = Number(fields.id);
          n++;
          yield { id: `ev-${n}`, seq: n, kind: fields.event === 'done' ? 'done' : 'sse', cursor: evId, data: fields.data ? safeJson(fields.data) : null };
        }
      }
      } finally { settle(); }
    },

    /** cancel —— 单请求取消（worker 侧 abort socket，回 err{code:'ABORTED'}）。 */
    async cancel(id, reason = 'cancel') {
      const ac = inflight.get(id);
      if (!ac) return { applied: false, note: `no inflight ${id}` };
      cancelled.add(id);
      ac.abort(reason);
      inflight.delete(id);
      return { applied: true, id, reason };
    },
    cancelAll(reason = 'shutdown') {
      const ids = [...inflight.keys()];
      for (const id of ids) { cancelled.add(id); inflight.get(id).abort(reason); }
      inflight.clear();
      return { applied: true, count: ids.length };
    },
    /** auth_acquire 的 worker 侧：只吃 ticket，返回拼好的头（值只在函数内存在）。 */
    authAcquire(ticket) { return secrets.consume(ticket); },
    inflightCount: () => inflight.size,
    hb: () => ({ pid: process.pid, rss: process.memoryUsage().rss, activeRequests: inflight.size, lastTickAt: clock(), queueDepth: inflight.size }),
  };
}

function sanitize(h = {}) {
  const out = {};
  for (const [k, v] of Object.entries(h)) if (k.toLowerCase() !== 'content-type' && k.toLowerCase() !== 'content-length') out[k] = v;
  return out;
}
function safeJson(s) { try { return JSON.parse(s); } catch { return s; } }
