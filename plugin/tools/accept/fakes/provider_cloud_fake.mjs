// 注入式替身：`dsh-media-provider-cloud`（§2.2 + Q8 直取型 + fal Queue 形态）
// ────────────────────────────────────────────────────────────────────────────
// 只写 `compile/submit/artifacts/cancel`，**零 fetch、零 node:http、零 fs 写**：
// 出网一律走 core 注入的 `ctx.http`（WorkerHttpClient）。判据脚本会 grep 本文件断言
// 这一点（§1.2 单向依赖）。对端是 test-fixtures/fake-cloud 的本地假云，无公网无 key。
//
// 两个后端形态：
//   · mode:'direct'  —— OpenAI images 形状：dispatch:'inline'、无 externalId、**不实现 cancel**
//                        （于是 core 的超时兜底必须顶上并写 TIMEOUT）
//   · mode:'queue'   —— fal Queue 形状：dispatch:'queued' + request_id、SSE watch 支持
//                        lastEventId 续传、实现 cancel(soft|hard)
'use strict';

import { V } from '../lib/vocab.mjs';   // 只取词，不取运行时依赖（零 fetch/零 node:http/零 fs 写的纪律不变）

const CAPS = {
  direct: {
    kind: 'image', model: 'fixture-image-1', modes: ['t2i'], maxRefs: 0, maxVariants: 4,
    needs: [], vramProfile: null, watch: 'none', cancelModes: [], directOnly: true,
    declaredParams: ['quality', 'size', 'style'],
  },
  queue: {
    kind: 'image', model: 'fixture-queue-1', modes: ['t2i', 'img2img'], maxRefs: 1, maxVariants: 2,
    needs: [], vramProfile: { peakMiB: 6144, warmMs: 1500, wallMs: 30000 }, watch: 'sse',
    cancelModes: ['soft', 'hard'], directOnly: false,
    declaredParams: ['quality', 'size', 'steps', 'seed'],
  },
};

export function createCloudProvider({ mode = 'direct', baseUrl, model, idemKey = null, sseBreakAfter = null, events = 6 } = {}) {
  const cap = { ...CAPS[mode], ...(model ? { model } : {}) };
  const trace = { submits: 0, watches: 0, cancels: 0, resumes: 0, lastSubmitBody: null };
  let lastTask = null;

  const provider = {
    name: `fixture-cloud-${mode}`,
    label: mode === 'direct' ? '本地假云（直取型）' : '本地假云（队列型）',
    version: '0.0.0-fixture',

    capabilities: () => [{ ...cap }],
    declaredParams: () => [...cap.declaredParams],

    async probe(ctx) {
      const r = await ctx.http({ url: `${baseUrl}/__health`, method: 'GET' });
      if (r.status !== 200) return { ok: false, reason: `health_${r.status}` };
      return { ok: true, version: 'fixture-1.0.0', queueDepth: mode === 'queue' ? 1 : 0 };
    },

    /** 纯翻译，零副作用：不发请求、不落盘。 */
    compile(spec, ctx) {
      const undeclared = Object.keys(spec.providerParams || {}).filter((k) => !cap.declaredParams.includes(k));
      if (undeclared.length) {
        const e = new Error(`providerParams 未声明键：${undeclared.join(', ')}（provider 侧同样拒，不静默丢）`);
        e.code = 'BAD_SPEC';
        throw e;
      }
      if (!spec.prompt) { const e = new Error('prompt 必填'); e.code = 'BAD_SPEC'; throw e; }
      const recipeSha16 = 'c10d5f9a8b7e6d4a'.slice(0, 16);
      if (mode === 'direct') {
        return { kind: spec.kind, provider: provider.name, endpoint: `${baseUrl}/v1/images/generations`,
          body: { model: cap.model, prompt: spec.prompt, size: spec.providerParams?.size || '1024x576', quality: spec.providerParams?.quality || 'high', n: spec.render?.variants || 1 },
          authRef: ctx.authRef, recipe: { id: 't2i-basic', sha16: recipeSha16 }, traceId: ctx.runId };
      }
      return { kind: spec.kind, provider: provider.name, endpoint: `${baseUrl}/queue/fal/${cap.model}`,
        body: { model: cap.model, prompt: spec.prompt, __idemKey: idemKey || `idem-${ctx.runId}`, __events: events, ...(sseBreakAfter != null ? { __breakAfter: sseBreakAfter } : {}),
                ...(spec.providerParams?.seed != null ? { seed: spec.providerParams.seed } : {}) },
        authRef: ctx.authRef, recipe: { id: 'queue-t2i', sha16: recipeSha16 }, traceId: ctx.runId };
    },

    async submit(task, ctx) {
      trace.submits++;
      lastTask = task;
      trace.lastSubmitBody = task.body;
      const r = await ctx.http({ url: task.endpoint, method: 'POST', bodyJson: task.body, authRef: task.authRef, headers: { 'x-trace': `run=${ctx.runId}` } });
      if (r.status === 401) { const e = new Error('AUTH：鉴权头未送达或被拒'); e.code = 'AUTH'; throw e; }
      if (r.status === 429) { const e = new Error('RATE_LIMIT'); e.code = 'RATE_LIMIT'; e.retryAfterMs = Number(r.headers['retry-after'] || 1) * 1000; throw e; }
      // 对端 4xx/5xx 不许塌成一格（impl-tools 复算指出，与刚裁掉的 worker 泛称表同一类）：
      // 只有"我方入参不合规"才是 BAD_SPEC；404 是缺件；其余（含 5xx）是对端故障 PEER_FAULT。
      if (r.status === 404) { const e = new Error(`submit 404：端点或模型不在（${task.endpoint}）`); e.code = V.failureCode('DEPENDENCY_MISSING'); throw e; }
      if (r.status >= 400 && r.status < 500 && [400, 409, 413, 422].includes(r.status)) { const e = new Error(`submit ${r.status}：入参不合规`); e.code = V.failureCode('BAD_SPEC'); throw e; }
      // lead 裁决 2026-12-04：5xx 记 PEER_FAULT。BAD_RESPONSE 在 IPC 面专指"帧格式坏"，
      // 同一个 token 两处不同义是裁死的；取不到词就该红，不许拿近义词顶上去。
      if (r.status >= 400) { const e = new Error(`上游 ${r.status}：对端故障，不是我方入参问题`); e.code = V.failureCode('PEER_FAULT'); throw e; }
      if (mode === 'direct') {
        const b64 = r.json?.data?.[0]?.b64_json;
        // 200 但应答不合格 ⇒ PEER_CONTRACT（与 5xx 的 PEER_FAULT 分格，lead 裁决 2026-12-04；词 11:35 已入表）
        if (!b64) { const e = new Error('直取型响应缺 data[0].b64_json'); e.code = V.failureCode('PEER_CONTRACT'); throw e; }
        const bytes = Buffer.from(b64, 'base64');
        const p = `${ctx.tempDir}/inline-${ctx.runId}.png`;
        ctx.writeTemp(p, bytes);
        return { dispatch: 'inline', handle: { runId: ctx.runId, inline: { tempPaths: [p], bytes, echoTrace: r.headers['x-echo-trace'] } }, estimate: { gpuMs: 1200 } };
      }
      const { request_id, status_url, response_url, cancel_url } = r.json || {};
      if (!request_id) { const e = new Error('队列型响应缺 request_id'); e.code = V.failureCode('PEER_CONTRACT'); throw e; }
      return { dispatch: 'queued', externalId: request_id, estimate: { gpuMs: 8000, queueWaitMs: 500 }, _urls: { status_url, response_url, cancel_url } };
    },

    /** 必须能退化为 poll：这里 SSE 断开后由 core 用 lastEventId 重开（不重复提交）。 */
    async * watch(externalId, ctx, opts = {}) {
      trace.watches++;
      let cursor = opts.lastEventId ?? 0;
      if (cursor > 0) trace.resumes++;
      let terminal = false;
      try {
        for await (const ev of ctx.http.sseOpen({ url: opts.status_url || `${baseUrl}/queue/fal/status/${externalId}`, lastEventId: cursor })) {
          cursor = ev.cursor ?? cursor;
          const d = ev.data || {};
          const done = ev.kind === 'done' || d.status === 'COMPLETED';
          if (done) terminal = true;
          yield {
            state: done ? 'succeeded' : 'running',
            percent: d.queuePosition != null ? Math.max(0, 100 - d.queuePosition * 15) : undefined,
            channel: 'sse', text: JSON.stringify(d), cursor,
          };
          if (done) return;
        }
      } catch (e) {
        // 断流**不是错误**：交回 core，由它带 lastEventId 重开（重开≠重新提交）
        if (!['ABORTED', 'CONNECT_TIMEOUT', V.failureCode('PEER_FAULT'), V.failureCode('PEER_CONTRACT')].includes(e.code)) throw e;
        ctx.log?.('warn', `sse break at cursor=${cursor}: ${e.code}`);
      }
      if (!terminal) yield { state: 'running', channel: 'sse', cursor, note: 'stream_break: 等待 core 续传' };
    },
    watchCursor: () => trace,

    async poll(externalId, ctx) {
      const r = await ctx.http({ url: `${baseUrl}/queue/fal/response/${externalId}`, method: 'GET', authRef: ctx.authRef });
      return { state: r.status === 200 ? 'succeeded' : 'running', snapshot: r.json };
    },

    async artifacts(handle, ctx) {
      if (mode === 'direct') {
        const bytes = handle.inline?.bytes ?? ctx.readTemp(handle.inline?.tempPaths?.[0]);
        if (!bytes) { const e = new Error('直取型产物缺失'); e.code = V.failureCode('PEER_CONTRACT'); throw e; }
        return [{
          bytes,
          reported: { bytes: bytes.length, dims: { w: 1024, h: 576 }, duration: null },
          lineage: lineageBits(cap.model),
          evidenceBits: { host: 'fixture-cloud', externalId: null },
        }];
      }
      const r = await ctx.http({ url: `${baseUrl}/queue/fal/response/${handle.externalId}`, method: 'GET', authRef: ctx.authRef });
      const img = r.json?.images?.[0];
      if (!img?.url) { const e = new Error('队列型产物缺 url'); e.code = V.failureCode('PEER_CONTRACT'); throw e; }
      const dl = await ctx.http.download({ url: img.url, maxBytes: 32 * 1024 * 1024, authRef: ctx.authRef });
      return [{
        bytesPath: dl.path, bytes: ctx.readTemp(dl.path), sha256: dl.sha256, contentType: dl.contentType,
        reported: r.json.payload?.reported ?? { bytes: dl.bytes, dims: { w: img.width, h: img.height }, duration: null },
        lineage: lineageBits(cap.model),
        evidenceBits: { host: 'fixture-cloud', externalId: handle.externalId },
      }];
    },

    // 直取型**故意不实现 cancel**（Q8：core 超时兜底必须顶上）
    ...(mode === 'queue' ? {
      async cancel(externalId, m, ctx) {
        trace.cancels++;
        const r = await ctx.http({ url: `${baseUrl}/queue/fal/cancel/${externalId}`, method: 'POST', authRef: ctx.authRef });
        return { applied: r.status === 200, note: m === 'soft' ? '保留已完成部分（fixture 不产半片）' : '丢弃' };
      },
    } : {}),

    models: { async list(ctx) { const r = await ctx.http({ url: `${baseUrl}/__health` }); return r.status === 200 ? [{ id: cap.model, sha256: MODEL_SHA }] : []; } },
    __trace: trace,
  };
  return provider;
}

const MODEL_SHA = 'sha256:1111111111111111111111111111111111111111111111111111111111111111';
function lineageBits(model) {
  return {
    provider: 'dsh-media-provider-cloud', service: 'fixture-cloud', recipe: 't2i-basic', recipeSha16: 'c10d5f9a8b7e6d4a',
    comfyCommit: 'n/a', customNodeVersions: null, graphHash: 'n/a', promptHash: 'n/a',
    model, modelSha: MODEL_SHA, seed: 20261203, params: { quality: 'high' },
  };
}
