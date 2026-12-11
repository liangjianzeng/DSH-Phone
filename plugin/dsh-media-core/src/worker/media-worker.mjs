#!/usr/bin/env node
// media-worker.mjs — 受管出网 worker 子进程（§2.4 · M0-08 骨架 + M0-15 帧闭环）
// ────────────────────────────────────────────────────────────────────────────
// 三条硬纪律（判据会 grep 它，spikes/m0-02-egress 已实测同形行为）：
//   1. **不监听端口**、不读 env 里的密钥（env 只有白名单 [HOME,LANG,PATH]）；
//   2. **只写 tempDir**，落盘一律 `wx` + `0600`，越界路径直接 `WHITELIST_DENIED`；
//   3. **鉴权头只在本进程内拼装**：core 只给 `authRef`，worker 带关联 `id` + 一次性
//      `ticket` 发 `auth_acquire`，`auth_grant` 只回 `fileRef`（tempDir 内 0600 一次性
//      文件），读完立刻 `unlink` —— 明文不进 IPC 帧、不进 stderr（注册脱敏串表）。
//      明文回包（`headerValue`）只存在于 `authGrantMode:'ipc'` 调试档，进产品路径一律 review 打回。
//
// `stdin` 的 `end`/`close` 一到就 abort 在途并 `exit(0)`（**stdin-EOF 看门狗**）：
// 没有它，父进程被 kill -9 后会留下 `ppid=1` 且日志继续涨的孤儿（Lane C 对照组实测）。
//
// 实现范围如实声明：`http` / `download` / `multipart` / `sse_open` 已实现；
// `ws_open` **未实现** —— 照样回 `err{code:'BAD_RESPONSE', stage:'dispatch'}`，不静默挂住。
'use strict';

import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { Buffer } from 'node:buffer';
import { CAPS, PROTOCOL_VERSION, MAX_FRAME_BYTES, ERR_CODES, createNdjsonParser, encodeFrame, frameSize } from './protocol.mjs';

/** 极简脱敏器：注册过的串在**任何**诊断输出里都变成 «redacted»。 */
function makeRedactor() {
  const secrets = new Set();
  return {
    register: (s) => {
      if (typeof s === 'string' && s.length >= 6) secrets.add(s);
    },
    apply(text) {
      let out = String(text ?? '');
      for (const s of secrets) if (out.includes(s)) out = out.split(s).join('«redacted»');
      return out;
    },
    size: () => secrets.size,
  };
}

function openOrReplace(p) {
  try {
    return fs.openSync(p, 'wx', 0o600);
  } catch (e) {
    if (e?.code !== 'EEXIST') throw e;
    return fs.openSync(p, 'w', 0o600); // 复用的取证路径归我们覆盖（取证面不是账本）
  }
}

export function createWorker(config = {}) {
  const cfg = {
    tempDir: process.cwd(),
    hbIntervalMs: 2000,
    maxFrameBytes: MAX_FRAME_BYTES,
    responseCapBytes: 32 * 1024 * 1024,
    requestTimeoutMs: 30_000,
    sseIdleTimeoutMs: 30_000,
    authAcquireTimeoutMs: 10_000,
    authGrantMode: 'fileRef', // 'fileRef'（产品路径） | 'ipc'（调试档，明文回包，会被 canary grep 抓到）
    ipcTap: null, // 取证：写一份**脱敏后**的帧捕获到给定路径
    ...config,
  };
  fs.mkdirSync(cfg.tempDir, { recursive: true });
  const redactor = makeRedactor();
  const tapPath = cfg.ipcTap ? path.resolve(cfg.tempDir, path.basename(String(cfg.ipcTap))) : null;
  if (tapPath && !inside(cfg.tempDir, tapPath)) throw new Error('ipcTap 必须落在 tempDir 内');
  const tapFd = tapPath ? openOrReplace(tapPath) : -1;

  const inflight = new Map(); // id → {abort, op, startedAt}
  const cancelled = new Set(); // 被 cancel 过的 id（区分 ABORTED 与真失败）
  const pendingAuth = new Map(); // id → {resolve, reject, timer}
  let lastTickAt = Date.now();
  let tapSeq = 0;

  const send = (frame) => {
    const line = encodeFrame(frame, cfg.maxFrameBytes).toString('utf8');
    if (tapFd >= 0) {
      try {
        fs.writeSync(tapFd, JSON.stringify({ dir: 'w->c', seq: ++tapSeq, raw: redactor.apply(line.trim()) }) + '\n');
      } catch { /* 取证面写失败不影响业务 */ }
    }
    process.stdout.write(line);
  };
  const diag = (level, text) => {
    // §2.4：任何字节都不许未经脱敏就到 stderr；脱敏串表在任何日志之前注册。
    process.stderr.write(`${new Date().toISOString()} ${level} worker[${process.pid}] ${redactor.apply(text)}\n`);
  };
  const tapIn = (raw) => {
    if (tapFd < 0) return;
    try {
      fs.writeSync(tapFd, JSON.stringify({ dir: 'c->w', seq: ++tapSeq, raw: String(raw).trimEnd() }) + '\n');
    } catch { /* 同上 */ }
  };

  function inside(root, abs) {
    const r = path.resolve(root);
    const a = path.resolve(abs);
    return a === r || a.startsWith(r + path.sep);
  }
  function resolveInTemp(p) {
    if (typeof p !== 'string' || !p.length) throw err('BAD_RESPONSE', 'fileRef 缺失');
    const abs = path.isAbsolute(p) ? p : path.resolve(cfg.tempDir, p);
    if (!inside(cfg.tempDir, abs)) throw err('WHITELIST_DENIED', `路径越界 tempDir：${path.basename(abs)}`);
    return abs;
  }
  function writeInTemp(name, buf) {
    const abs = resolveInTemp(name);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    const fd = fs.openSync(abs, 'wx', 0o600); // 独占 + 0600：不给别人读到的机会
    try {
      fs.writeSync(fd, buf);
    } finally {
      fs.closeSync(fd);
    }
    return abs;
  }

  /** 一次性 ticket 往返；明文只在这一句里存在于本进程内存。 */
  function acquire(id, authRef) {
    const ticket = randomBytes(16).toString('hex');
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingAuth.delete(id);
        reject(err('AUTH_TIMEOUT', `auth_acquire 在 ${cfg.authAcquireTimeoutMs} ms 内没有回包`));
      }, cfg.authAcquireTimeoutMs);
      timer.unref?.();
      pendingAuth.set(id, { resolve, reject, timer });
      diag('info', `auth_acquire id=${id} ref=${String(authRef).slice(0, 24)} ticket=${ticket.slice(0, 8)}…`);
      send({ frame: 'auth_acquire', id, authRef, ticket });
    });
  }

  /** §2.4：鉴权头的**唯一**拼装点。 */
  async function applyAuth(req, headers, url) {
    if (!req.authRef) return;
    const grant = await acquire(req.id, req.authRef);
    if (grant.ok === false) {
      throw err(grant.code && ERR_CODES.has(grant.code) ? grant.code : 'AUTH_DENIED', `auth_grant 被拒：${redactor.apply(grant.reason || 'denied')}`);
    }
    if (!grant.headerName) throw err('AUTH_DENIED', 'auth_grant 缺 headerName');
    // authKind 由 core 从 §2.3 AuthDescriptor 归一化下发；worker **不从 authRef 的名字猜**
    const scheme = req.authKind?.scheme ?? grant.scheme;
    const placement = req.authKind?.placement ?? grant.placement ?? 'header';
    const name = req.authKind?.name ?? grant.headerName;
    let value = grant.headerValue;
    if (value === undefined && grant.fileRef) {
      const secretPath = resolveInTemp(grant.fileRef);
      value = fs.readFileSync(secretPath, 'utf8');
      fs.rmSync(secretPath, { force: true }); // 一次性：读完立刻 unlink
    }
    if (typeof value !== 'string' || !value.length) throw err('AUTH_DENIED', 'auth_grant 没带值');
    redactor.register(value); // 纵深防御：之后任何一行日志都不许带出它
    if (placement === 'query') {
      url.searchParams.set(name, value);
      return;
    }
    headers[name] = scheme ? `${scheme} ${value}` : value;
  }

  function buildBody(req) {
    const headers = lowerKeys(req.headers);
    if (req.bodyJson !== undefined) {
      const payload = Buffer.from(typeof req.bodyJson === 'string' ? req.bodyJson : JSON.stringify(req.bodyJson), 'utf8');
      headers['content-type'] ??= 'application/json';
      return { headers, body: payload, length: payload.length };
    }
    if (req.bodyFile) {
      const payload = fs.readFileSync(resolveInTemp(req.bodyFile));
      headers['content-type'] ??= 'application/octet-stream';
      return { headers, body: payload, length: payload.length };
    }
    if (req.multipart) {
      const { fileField = 'file', filePath, filename, contentType, fields, boundary } = req.multipart;
      if (!boundary) throw err('BAD_RESPONSE', 'multipart.boundary 必填');
      if (!filePath) throw err('BAD_RESPONSE', 'multipart.filePath 必填（字节先进 tempDir）');
      const source = resolveInTemp(filePath);
      const size = fs.statSync(source).size;
      const dash = `--${boundary}\r\n`;
      const fieldPart = Object.entries(fields ?? {})
        .map(([k, v]) => `${dash}content-disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`)
        .join('');
      const fileHead =
        `${dash}content-disposition: form-data; name="${fileField}"; ` +
        `filename="${filename ?? path.basename(source)}"\r\n` +
        `content-type: ${contentType ?? 'application/octet-stream'}\r\n\r\n`;
      // 收尾定界符必须是一行 `--<boundary>--`：拆成 `--<boundary>` + 单独一行 `--` 会被
      // aiohttp 的 multipart parser 当 header 读 ⇒ InvalidHeader 500（2026-12-08 活体实证）。
      const tailBuf = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
      const headBuf = Buffer.from(fieldPart + fileHead, 'utf8');
      headers['content-type'] = `multipart/form-data; boundary=${boundary}`;
      const stream = Readable.from(
        (async function* () {
          yield headBuf;
          const fd = fs.openSync(source, 'r');
          try {
            const buf = Buffer.alloc(1 << 16);
            for (;;) {
              const read = fs.readSync(fd, buf, 0, buf.length, null);
              if (read <= 0) break;
              yield Buffer.from(buf.subarray(0, read));
            }
          } finally {
            fs.closeSync(fd);
          }
          yield tailBuf;
        })(),
        { objectMode: false },
      );
      return { headers, body: stream, length: headBuf.length + size + tailBuf.length };
    }
    return { headers, body: undefined, length: 0 };
  }

  /** 单次请求：http / download / multipart（multipart 只是带 body 的 POST）。 */
  function perform(req) {
    const startedAt = Date.now();
    const controller = new AbortController();
    inflight.set(req.id, { abort: controller, op: req.op, startedAt });
    let ttfbMs = null;
    let settled = false;
    const finish = (frame) => {
      if (settled) return;
      settled = true;
      inflight.delete(req.id);
      send(frame);
    };

    return (async () => {
      let dest = null;
      let destFd = -1;
      try {
        const url = new URL(req.url);
        if (url.protocol !== 'http:' && url.protocol !== 'https:') throw err('BAD_RESPONSE', `不支持的 scheme ${url.protocol}`);
        const { headers, body, length } = buildBody(req);
        await applyAuth(req, headers, url);
        if (length) headers['content-length'] = String(length);

        const budget = [];
        if (Number.isFinite(req.timeoutMs)) budget.push(req.timeoutMs);
        if (Number.isFinite(req.deadline)) budget.push(Math.max(1, req.deadline - Date.now()));
        const timeoutMs = budget.length ? Math.min(...budget) : cfg.requestTimeoutMs;

        const request = (url.protocol === 'https:' ? https : http).request(
          {
            protocol: url.protocol,
            hostname: url.hostname,
            port: url.port || (url.protocol === 'https:' ? 443 : 80),
            path: `${url.pathname}${url.search}`,
            method: (req.method ?? 'GET').toUpperCase(),
            headers,
            agent: false,
          },
          () => {
            ttfbMs = Date.now() - startedAt;
          },
        );
        const timeout = setTimeout(() => request.destroy(err('READ_TIMEOUT', '响应超时')), timeoutMs);
        timeout.unref?.();
        // 2026-12-11 修复：10s 不活动上限只该管**建连相位**（黑洞快速失败）。非流式 LLM POST
        // 到生成完才零字节（svg 实测 3–11 分钟），统一上限把它一律杀成 CONNECT_TIMEOUT
        // （活体证据：首字节从未到达；此前「成功」应答全是 10s 内跑完的短文本）。
        // 建连后不活动时钟交还总墙钟 timeout（上方 timeoutMs ⇒ READ_TIMEOUT）。
        // 2026-12-11 三修（活体+钉 peer-silent 合流）：不活动上限按**调用方意图**分档——
        //   · 调用方显式给 timeoutMs ⇒ 它接受长静默（svg 长生成 900s 活体：10s 上限必杀）⇒ 上限=min(timeoutMs, 900s)；
        //   · 没给 ⇒ 默认档 10s 快速失败（peer-silent 钉：静默对端必须 ≤12s 切，不许钉住父进程）。
        // 注：http.ClientRequest 的 'connect' 事件纯 HTTP 下不可靠，不做解挂，靠分档上限自洽。
        const explicitTimeout = Number.isFinite(req.timeoutMs);
        const inactivityCapMs = explicitTimeout ? Math.min(req.timeoutMs, 900_000) : 10_000;
        request.setTimeout(inactivityCapMs, () => request.destroy(err(explicitTimeout ? 'READ_TIMEOUT' : 'CONNECT_TIMEOUT', explicitTimeout ? '响应超时' : '连接超时')));
        controller.signal.addEventListener('abort', () => request.destroy(err('ABORTED', 'core 取消')), { once: true });

        const response = await new Promise((resolve, reject) => {
          request.once('response', resolve);
          request.once('error', reject);
          if (body !== undefined) {
            if (Buffer.isBuffer(body)) request.end(body);
            else {
              body.pipe(request);
              body.once('error', reject);
            }
          } else request.end();
        });
        clearTimeout(timeout);
        ttfbMs ??= Date.now() - startedAt;

        const status = response.statusCode ?? 0;
        const outHeaders = {};
        for (const [k, v] of Object.entries(response.headers)) outHeaders[k] = Array.isArray(v) ? v.join(', ') : v;
        const maxBytes = req.op === 'download' ? req.maxBytes : cfg.responseCapBytes;
        if (!Number.isFinite(maxBytes) || maxBytes <= 0) throw err('BAD_RESPONSE', 'download 必须带 maxBytes');

        const hash = createHash('sha256');
        const chunks = [];
        let bytes = 0;
        if (req.op === 'download') {
          if (status >= 400) throw err('BAD_RESPONSE', `bad status ${status}`);
          dest = resolveInTemp(`download-${req.id}-${randomBytes(4).toString('hex')}.bin`);
          destFd = fs.openSync(dest, 'wx', 0o600);
        }
        try {
          for await (const chunk of response) {
            bytes += chunk.length;
            hash.update(chunk);
            if (bytes > maxBytes) throw err('MAX_BYTES_EXCEEDED', `超 maxBytes ${maxBytes}`);
            if (destFd >= 0) fs.writeSync(destFd, chunk);
            else chunks.push(Buffer.from(chunk));
          }
        } finally {
          if (destFd >= 0) {
            fs.fsyncSync(destFd);
            fs.closeSync(destFd);
            destFd = -1;
          }
        }
        const wireHash = hash.digest('hex');
        const timing = { ttfbMs, wallMs: Date.now() - startedAt };

        if (status === 429) {
          const retryAfterMs = Number(response.headers['retry-after']) * 1000 || undefined;
          const e = err('RATE_LIMIT', 'rate limited');
          e.retryAfterMs = retryAfterMs;
          throw e;
        }

        if (req.op === 'download') {
          const diskHash = hashOf(dest);
          if (diskHash !== wireHash) {
            fs.rmSync(dest, { force: true }); // 残档必删（判据：不留半档）
            throw err('HASH_MISMATCH', '落盘 hash 与线流不符');
          }
          if (req.expectedSha256 && req.expectedSha256 !== diskHash) {
            fs.rmSync(dest, { force: true });
            throw err('HASH_MISMATCH', 'expectedSha256 不符');
          }
          finish({
            frame: 'resp', id: req.id, ok: true, status, headers: outHeaders,
            fileRef: path.relative(cfg.tempDir, dest), // §2.4 统一口径：契约字段是 fileRef
            path: dest, // 判据便利，读侧不得依赖
            bytes, sha256: diskHash, contentType: outHeaders['content-type'] ?? null, timing,
          });
          dest = null;
          return;
        }

        const payload = Buffer.concat(chunks);
        const frame = { frame: 'resp', id: req.id, ok: true, status, headers: outHeaders, timing, bytes };
        const parsed = /^application\/json/i.test(outHeaders['content-type'] ?? '') ? safeJson(payload) : undefined;
        if (parsed !== undefined && frameSize({ ...frame, json: parsed }) + 256 <= cfg.maxFrameBytes) {
          frame.json = parsed;
        } else {
          const fileDest = writeInTemp(`resp-${req.id}-${randomBytes(4).toString('hex')}.bin`, payload);
          frame.fileRef = path.relative(cfg.tempDir, fileDest);
          frame.sha256 = wireHash;
        }
        finish(frame);
      } catch (error) {
        const code = normalizeCode(error, cancelled.has(req.id));
        diag('warn', `req ${req.id} 失败 code=${code} ${error?.message ?? error}`);
        if (dest && destFd < 0) fs.rmSync(dest, { force: true }); // 失败不留残档
        finish({
          frame: 'err', id: req.id, ok: false, code,
          ...(error?.retryAfterMs ? { retryAfterMs: error.retryAfterMs } : {}),
          stage: req.op === 'download' ? 'download' : 'http', // §2.4 末段的 FailureCode 归一要吃它
          detailRedacted: redactor.apply(String(error?.message ?? error)).slice(0, 200),
        });
      } finally {
        inflight.delete(req.id);
        if (destFd >= 0) {
          try {
            fs.closeSync(destFd);
          } catch { /* 已关 */ }
        }
      }
    })();
  }

  /** SSE 长连接（M0-15 闭环）：逐事件回 `ev`，终态回 `resp`；服务端断流回 `err`。 */
  function performSse(req) {
    const startedAt = Date.now();
    const controller = new AbortController();
    inflight.set(req.id, { abort: controller, op: 'sse_open', startedAt });
    let settled = false;
    const finish = (frame) => {
      if (settled) return;
      settled = true;
      inflight.delete(req.id);
      send(frame);
    };
    return (async () => {
      try {
        const url = new URL(req.url);
        const headers = lowerKeys(req.headers);
        headers['accept'] ??= 'text/event-stream';
        const startCursor = Number.isFinite(req.lastEventId) ? Number(req.lastEventId) : Number.isFinite(req.cursor) ? Number(req.cursor) : 0;
        if (startCursor > 0) headers['last-event-id'] = String(startCursor);
        await applyAuth(req, headers, url);

        const request = (url.protocol === 'https:' ? https : http).request(
          {
            protocol: url.protocol,
            hostname: url.hostname,
            port: url.port || (url.protocol === 'https:' ? 443 : 80),
            path: `${url.pathname}${url.search}`,
            method: 'GET',
            headers,
            agent: false,
          },
          () => {},
        );
        const idleMs = Number.isFinite(req.timeoutMs) ? req.timeoutMs : cfg.sseIdleTimeoutMs;
        let idle = setTimeout(() => request.destroy(err('READ_TIMEOUT', 'SSE 空闲超时')), idleMs);
        idle.unref?.();
        const resetIdle = () => {
          clearTimeout(idle);
          idle = setTimeout(() => request.destroy(err('READ_TIMEOUT', 'SSE 空闲超时')), idleMs);
          idle.unref?.();
        };
        controller.signal.addEventListener('abort', () => request.destroy(err('ABORTED', 'core 取消')), { once: true });

        const response = await new Promise((resolve, reject) => {
          request.once('response', resolve);
          request.once('error', reject);
          request.end();
        });
        const status = response.statusCode ?? 0;
        const outHeaders = {};
        for (const [k, v] of Object.entries(response.headers)) outHeaders[k] = Array.isArray(v) ? v.join(', ') : v;
        if (status >= 400) throw err('BAD_RESPONSE', `sse ${status}`);

        let seq = 0;
        let cursor = startCursor;
        let sawDone = false;
        let bufText = '';
        try {
          for await (const chunk of response) {
            resetIdle();
            bufText += chunk.toString('utf8');
            let idx;
            while ((idx = bufText.indexOf('\n\n')) >= 0) {
              const raw = bufText.slice(0, idx);
              bufText = bufText.slice(idx + 2);
              const fields = {};
              for (const line of raw.split('\n')) {
                const c = line.indexOf(':');
                if (c > 0) fields[line.slice(0, c).trim()] = line.slice(c + 1).trim();
              }
              if (fields.id != null && Number.isFinite(Number(fields.id))) cursor = Number(fields.id);
              const kind = fields.event === 'done' ? 'done' : 'sse';
              if (kind === 'done') sawDone = true;
              seq++;
              const ev = { frame: 'ev', id: req.id, seq, kind, cursor, data: fields.data ? safeJson(fields.data) ?? fields.data : null };
              if (frameSize(ev) + 256 > cfg.maxFrameBytes) {
                const dest = writeInTemp(`ev-${req.id}-${seq}-${randomBytes(3).toString('hex')}.json`, Buffer.from(JSON.stringify(ev.data ?? null), 'utf8'));
                ev.fileRef = path.relative(cfg.tempDir, dest);
                ev.size = fs.statSync(dest).size;
                delete ev.data;
              }
              send(ev);
            }
          }
        } catch (e) {
          if (cancelled.has(req.id) || e?.code === 'ABORTED') throw err('ABORTED', 'SSE 被 core 取消');
          // 服务端断流（对端 destroy / 半截断）：按 §2.4 归 BAD_RESPONSE + reason=server_break。
          // **不许报 ABORTED** —— ABORTED 在映射表里落 `cancelled` 且不写 failure，
          // 把"对端把流掐了"记成"我方取消"会让 §17.2 的取消率分子凭空多一笔。
          const brk = err('BAD_RESPONSE', `SSE 断流：${e?.message ?? e}`);
          brk.reason = 'server_break';
          throw brk;
        } finally {
          clearTimeout(idle);
        }
        finish({
          frame: 'resp', id: req.id, ok: true, status, headers: outHeaders, sse: true,
          events: seq, cursor, done: sawDone, end: 'eof', timing: { ttfbMs: Date.now() - startedAt, wallMs: Date.now() - startedAt },
        });
      } catch (error) {
        const code = normalizeCode(error, cancelled.has(req.id));
        diag('warn', `sse ${req.id} 结束 code=${code} ${error?.message ?? error}`);
        finish({
          frame: 'err', id: req.id, ok: false, code, stage: 'http',
          ...(error?.reason ? { reason: error.reason } : {}),
          detailRedacted: redactor.apply(String(error?.message ?? error)).slice(0, 200),
        });
      } finally {
        inflight.delete(req.id);
      }
    })();
  }

  const parser = createNdjsonParser({
    maxBytes: cfg.maxFrameBytes,
    onFrame: (frame) => dispatch(frame),
    onMalformed: (error) => diag('error', `帧被拒：${error.message}`),
  });

  function dispatch(frame) {
    lastTickAt = Date.now();
    switch (frame?.frame) {
      case 'auth_grant': {
        const pending = pendingAuth.get(frame.id);
        if (!pending) return void diag('warn', `auth_grant 的 id 不在未决表里：${frame.id}`); // 未决 req 之外一律拒
        pendingAuth.delete(frame.id);
        clearTimeout(pending.timer);
        if (frame.ok === true && frame.fileRef) {
          try {
            resolveInTemp(frame.fileRef); // 越界的 grant 直接判拒，且**不去读**
          } catch (e) {
            pending.resolve({ ...frame, ok: false, code: 'AUTH_DENIED', reason: String(e?.message || e), fileRef: undefined });
            return;
          }
        }
        if (frame.ok === true && !frame.fileRef && !frame.headerValue) {
          pending.resolve({ ...frame, ok: false, code: 'AUTH_DENIED', reason: 'grant 既无 fileRef 也无值' });
          return;
        }
        pending.resolve(frame);
        return;
      }
      case 'req': {
        const op = frame.op;
        if (inflight.has(frame.id)) return void diag('warn', `重复 req id=${frame.id} 已忽略`);
        if (op === 'http' || op === 'download') return void perform(frame);
        if (op === 'multipart') {
          // multipart 就是一次带 multipart 组的 POST：归一到 http 语义，stage 仍报 http
          return void perform({ ...frame, op: 'http', method: frame.method || 'POST' });
        }
        if (op === 'sse_open') return void performSse(frame);
        // 声明了但没实现（ws_open）：明确回 BAD_RESPONSE，**不许静默挂住**
        send({ frame: 'err', id: frame.id, ok: false, code: 'BAD_RESPONSE', stage: 'dispatch', detailRedacted: `unknown op ${String(op)}` });
        return;
      }
      case 'cancel': {
        const entry = inflight.get(frame.id);
        if (!entry) return void diag('info', `cancel ${frame.id} 是 no-op（已收口）reason=${frame.reason ?? '-'}`); // 记录在案的幂等
        cancelled.add(frame.id);
        diag('info', `cancel ${frame.id} reason=${frame.reason ?? '-'} activeBefore=${inflight.size}`);
        entry.abort.abort(new Error(frame.reason ?? 'cancelled'));
        return;
      }
      case 'cancel_all': {
        const drained = inflight.size;
        diag('info', `cancel_all reason=${frame.reason ?? '-'} active=${drained}`);
        for (const [id, entry] of inflight) {
          cancelled.add(id);
          entry.abort.abort(new Error(frame.reason ?? 'cancel_all'));
        }
        inflight.clear();
        // disposer 要拿到这帧才继续收进程（§2.4 回填第 10 条）
        send({ frame: 'resp', id: frame.id ?? 'cancel_all', ok: true, status: 0, headers: {}, bytes: 0, drained, timing: { ttfbMs: 0, wallMs: 0 } });
        return;
      }
      default:
        diag('warn', `未知帧 ${String(frame?.frame)}`);
    }
  }

  const hbTimer = setInterval(() => {
    lastTickAt = Date.now();
    send({ frame: 'hb', pid: process.pid, rss: process.memoryUsage().rss, activeRequests: inflight.size, lastTickAt, queueDepth: inflight.size });
  }, cfg.hbIntervalMs);
  hbTimer.unref?.();

  let draining = false;
  const drainAndExit = (why) => {
    if (draining) return;
    draining = true;
    clearInterval(hbTimer);
    for (const [id, entry] of inflight) {
      cancelled.add(id);
      entry.abort.abort(new Error(why));
    }
    inflight.clear();
    for (const { reject } of pendingAuth.values()) {
      try {
        reject(err('ABORTED', why));
      } catch { /* 已收口 */ }
    }
    pendingAuth.clear();
    if (tapFd >= 0) {
      try {
        fs.closeSync(tapFd);
      } catch { /* 已关 */ }
    }
    const line = `${new Date().toISOString()} info worker[${process.pid}] ${redactor.apply(`${why}：排空在途后退出`)}\n`;
    try {
      process.stderr.write(line, () => process.exit(0));
    } catch {
      process.exit(0);
    }
    setTimeout(() => process.exit(0), 250).unref();
  };
  process.on('SIGTERM', () => drainAndExit('SIGTERM'));
  process.on('SIGINT', () => drainAndExit('SIGINT'));

  return {
    start() {
      send({ frame: 'hello', protocolVersion: PROTOCOL_VERSION, pid: process.pid, caps: CAPS, implemented: IMPLEMENTED_LIST });
      process.stdin.setEncoding('utf8');
      process.stdin.on('data', (chunk) => {
        tapIn(chunk);
        parser.feed(Buffer.from(chunk, 'utf8'));
      });
      // stdin-EOF 看门狗：父进程没了（含被 kill -9）→ 不自杀就是孤儿（Lane C 实测 ppid=1 且日志继续涨）
      process.stdin.on('end', () => drainAndExit('stdin-EOF 看门狗'));
      process.stdin.on('close', () => drainAndExit('stdin-EOF 看门狗'));
      diag('info', `hello tempDir=${cfg.tempDir} hb=${cfg.hbIntervalMs}ms caps=${CAPS.join(',')} implemented=${IMPLEMENTED_LIST.join(',')} grantMode=${cfg.authGrantMode} envKeys=${Object.keys(process.env).sort().join(',')}`);
    },
    send,
    inflight,
    redactor,
    diag,
    drainAndExit,
    config: cfg,
  };
}

const IMPLEMENTED_LIST = ['http', 'download', 'multipart', 'sse'];

function lowerKeys(h = {}) {
  const out = {};
  for (const [k, v] of Object.entries(h || {})) {
    const lk = String(k).toLowerCase();
    if (lk === 'content-length' || lk === 'content-type' || lk === 'host') continue; // 由 worker 自己算
    out[lk] = Array.isArray(v) ? v.join(', ') : String(v);
  }
  return out;
}

function err(code, message) {
  return Object.assign(new Error(message), { code });
}

function normalizeCode(error, wasCancelled) {
  const code = error?.code ?? error?.__code;
  if (typeof code === 'string' && ERR_CODES.has(code)) return code;
  if (wasCancelled || /abort/i.test(String(error?.message ?? '')) || error?.name === 'AbortError') return 'ABORTED';
  const message = String(error?.message ?? error).toLowerCase();
  if (/eai_|enotfound|ename/.test(message)) return 'DNS';
  if (/certificate|\btls\b|ssl|self-signed/.test(message)) return 'TLS';
  if (/econnrefused|etimedout|enetworkunreach|econnreset/.test(message)) return 'CONNECT_TIMEOUT';
  if (/abort/.test(message)) return 'ABORTED';
  return 'BAD_RESPONSE';
}

function safeJson(payload) {
  try {
    return JSON.parse(payload.toString('utf8'));
  } catch {
    return undefined;
  }
}

function hashOf(file) {
  const hash = createHash('sha256');
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(1 << 16);
    for (;;) {
      const read = fs.readSync(fd, buf, 0, buf.length, null);
      if (read <= 0) break;
      hash.update(buf.subarray(0, read));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  let cfg = {};
  try {
    cfg = JSON.parse(process.argv[2] ?? '{}');
  } catch (e) {
    process.stderr.write(`worker: 配置解析失败 ${e.message}\n`);
    process.exit(2);
  }
  createWorker(cfg).start();
}
