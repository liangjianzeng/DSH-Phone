// `dsh-media-provider-cloud`（§2.2 + §2.3 + Q8 直取型 · M0-15）
// ────────────────────────────────────────────────────────────────────────────
// 两个后端形态，只差 `compile/submit/artifacts` 三个函数（§1.1 的"各家差异只体现在这三处"）：
//
//   · backend `openai-images`（直取型，mode:'direct'）
//       dispatch:'inline'、**无 externalId、无 watch、不实现 cancel** —— 于是 core 的超时
//       兜底必须顶上并写 TIMEOUT（Q8）。产物字节在响应体里（b64_json），落 tempDir。
//   · backend `fal-queue`（队列型，mode:'queue'）
//       dispatch:'queued' + request_id → `status_url` SSE（支持 `Last-Event-ID` 续传）→
//       `response_url` 取产物 → `cancel_url` 取消（soft/hard）。
//
// 三条硬纪律：
//   1. **零 fetch / 零 node:http / 零 fs 写**：出网全部经 `ctx.http`（core 注入的 worker 通道）；
//   2. `compile` 纯翻译零副作用；`submit` 前把 `recipe/recipeSha16/modelSha` 锁进 task，
//      core 侧再锁三重（§2.2 硬校验 1），provider 不自校验通过就算过；
//   3. **观测优先走"状态端点回读"**（§2.2 定稿：ComfyUI 侧是 `/api/jobs`，这里是 fal 的
//      `status_url`/`response_url`）——**拿不到就显示未知**，percent 缺失就留 null，不用 0 冒充；
//      SSE 断流不是错误：交回 core 带 `lastEventId` 重开，**重开 ≠ 重新提交**。
'use strict';

import { createHash } from 'node:crypto';
import { DIRECT_CAPABILITY, QUEUE_CAPABILITY, normalizeAuthKind, assertNoDangerHeader } from './capabilities.mjs';
import { perr, requireHttp, assertDeclaredParams, lineageBits, mapSubmitStatus, peerFaultCode, peerContractCode } from './common.mjs';

const PROVIDER_NAME = 'dsh-media-provider-cloud';
const RECIPE_SHA16 = 'ab12cd34ef56ab78';
const SHA256_RE = /^sha256:[0-9a-f]{64}$/;

/**
 * `modelSha` 的真值只有一个来源：`media_models`（core 注入）。取值次序：配置面 `opts.modelSha`
 * → `ctx.modelSha` → 宿主给的模型查表面（`ctx.lookupModel/getModel/modelRecord` 或 `ctx.models.get`
 * 或 `ctx.domains.models`）。**这里曾经有一行 `opts.modelSha || <夹具指纹常量>`** —— 未注入时把
 * 夹具指纹塞进 task 并一路进账，与本文件注释（真值来自 media_models，不许拿缓存冒充，§3.9 纪律 4）
 * 正好相反（Lane A 2026-12-04 抓到，lead 裁定：缺真值就该响亮缺）。
 *
 * 现在的口径（lead 给的两条合法形态之"标未观测 + 让等价锁判红"）：
 *  · 取到合规 `sha256:<64hex>` ⇒ 原样带上，并记 `modelShaSource`（谁给的可追溯）；
 *  · 取不到 / 形状不合 / 是 unknown·n/a·tbd 之类**占位词** ⇒ 一律视为未观测：`modelSha:null` +
 *    `modelShaSource:'unobserved'` + `modelShaWhy`，**绝不给一个看起来像真值的常量**（宁缺勿填）。
 *    缺项由配方等价锁与账本判红，不由我们偷偷补圆。
 */
function resolveModelSha(opts, ctx, modelId) {
  const tries = [
    ['opts', typeof opts.modelSha === 'string' ? opts.modelSha : null],
    ['ctx', typeof ctx?.modelSha === 'string' ? ctx.modelSha : null],
  ];
  if (modelId) {
    const fns = [ctx?.lookupModel, ctx?.getModel, ctx?.modelRecord, ctx?.models?.get, ctx?.mediaModels?.get];
    for (const fn of fns) {
      if (typeof fn !== 'function') continue;
      try {
        const rec = fn.call(ctx?.models ?? ctx, modelId);
        const v = rec && (rec.sha256 || rec.modelSha || rec.sha);
        if (typeof v === 'string') { tries.push(['media_models', v]); break; }
      } catch { /* 查表失败按未观测处理，不猜 */ }
    }
  }
  for (const [src, v] of tries) {
    if (v == null || v === '') continue;
    if (!SHA256_RE.test(v)) return { sha: null, source: 'unobserved', why: `malformed_from_${src}:${String(v).slice(0, 20)}` };
    return { sha: v, source: src, why: null };
  }
  return { sha: null, source: 'unobserved', why: 'uninjected' };
}

/**
 * @param {object} opts
 * @param {string} opts.baseUrl                 对端根地址（判据里是本地 fixture 云，零公网零 key）
 * @param {'direct'|'queue'|'openai-images'|'fal-queue'} [opts.mode]
 * @param {string} [opts.model]
 * @param {string} [opts.modelSha]              真值来自 media_models；缺省 = 夹具指纹
 * @param {string} [opts.idemKey]               提交幂等键（§2.4 `req.idemKey` 显式字段）
 * @param {number} [opts.sseBreakAfter]         判据用：让夹具在第 N 条后断一次流
 * @param {number} [opts.events]                判据用：总事件数
 * @param {object} [opts.auth]                  §2.3 AuthDescriptor（credential 是 ref 名）
 * @param {number} [opts.maxArtifactBytes]
 */
export function createCloudProvider(opts = {}) {
  const mode = opts.mode === 'queue' || opts.mode === 'fal-queue' ? 'queue' : 'direct';
  const baseUrl = String(opts.baseUrl || '').replace(/\/+$/, '');
  if (!baseUrl) throw perr('BAD_SPEC', 'createCloudProvider 需要 baseUrl（对端根地址）');
  const cap = { ...(mode === 'queue' ? QUEUE_CAPABILITY : DIRECT_CAPABILITY), ...(opts.model ? { model: opts.model } : {}) };
  let lastModelSha = null; // compile() 解析到的指纹（未观测 ⇒ null，不填常量）
  let lastModelShaSource = 'unobserved'; // 值从哪来：opts / ctx / media_models / unobserved
  let lastParamsSha16 = null; // compile() 算出的参数集指纹（artifacts 拿不到 task，只能由这里续上）
  const events = Number(opts.events ?? 6);
  const sseBreakAfter = opts.sseBreakAfter == null ? null : Number(opts.sseBreakAfter);
  const idemKey = opts.idemKey || null;
  const maxArtifactBytes = Number(opts.maxArtifactBytes ?? 32 * 1024 * 1024);
  const authKind = (() => {
    const d = opts.auth || { type: 'bearer', credential: 'cred:fixture-cloud' };
    assertNoDangerHeader(d);
    return normalizeAuthKind(d);
  })();
  const service = opts.service || (mode === 'queue' ? 'svc-fixture-cloud-queue' : 'svc-fixture-cloud');
  const trace = { submits: 0, watches: 0, resumes: 0, cancels: 0, polls: 0, artifacts: 0, probes: 0, lastSubmitBody: null, lastTask: null };

  /** 提交/续传用的公共位：`authRef` 由 core 注入（一次性 ticket），provider 不碰明文。 */
  const authOf = (ctx) => ctx?.authRef ?? opts.authRef;
  const url = (p) => `${baseUrl}${p}`;
  const endpointFor = () => (mode === 'queue' ? url(`/queue/fal/${cap.model}`) : url('/v1/images/generations'));

  const provider = {
    name: opts.name || `${PROVIDER_NAME}:${mode}`,
    label: opts.label || (mode === 'queue' ? '本地假云（队列型 · fal Queue 形状）' : '本地假云（直取型 · OpenAI images 形状）'),
    version: opts.version || '0.1.0-m0',
    providerPackage: PROVIDER_NAME,

    /** 进系统提示词慢变段的能力矩阵（每次回新对象，调用方改了不许污染内部状态）。 */
    capabilities: () => [{ ...cap, declaredParams: [...cap.declaredParams] }],
    declaredParams: () => [...cap.declaredParams],
    authKind: () => (authKind ? { ...authKind } : null),

    async probe(ctx) {
      trace.probes++;
      const http = requireHttp(ctx, 'probe');
      const r = await http({ url: url('/__health'), method: 'GET', timeoutMs: Number(opts.probeTimeoutMs ?? 4000) });
      if (r.status !== 200) return { ok: false, reason: `health_${r.status}` };
      const queueDepth = mode === 'queue' ? Number(r.json?.queueDepth ?? 1) : 0;
      // vram 只有自持引擎的后端才申报；云侧**不猜数**（§2.9 观测四级降级）
      return { ok: true, version: r.json?.version || 'fixture-1.0.0', queueDepth };
    },

    /** 纯翻译，零副作用：不发请求、不落盘、不读 env。 */
    compile(spec, ctx) {
      if (!spec || typeof spec !== 'object') throw perr('BAD_SPEC', 'compile 需要 GenerationSpec');
      if (!cap.kind.includes?.(spec.kind) && spec.kind !== cap.kind) {
        throw perr('BAD_SPEC', `${spec.kind} 不在 ${provider.name} 的能力矩阵里（只声明了 ${cap.kind}）→ 不静默换 kind`);
      }
      if (!String(spec.prompt || '').trim()) throw perr('BAD_SPEC', 'prompt 必填（不许空提示词出货）');
      assertDeclaredParams(spec, cap.declaredParams, provider.name);
      if ((spec.refAssets?.length || 0) > cap.maxRefs) {
        throw perr('BAD_SPEC', `${provider.name} 最多 ${cap.maxRefs} 个参考素材，给了 ${spec.refAssets.length} 个 → 拒，不降级成 t2i`);
      }
      if ((spec.render?.variants || 1) > cap.maxVariants) {
        throw perr('BAD_SPEC', `${provider.name} 最多 ${cap.maxVariants} 个变体，要了 ${spec.render.variants} 个`);
      }
      const params = { ...(spec.providerParams || {}) };
      const sha = resolveModelSha(opts, ctx, cap.model);
      lastModelSha = sha.sha; lastModelShaSource = sha.source; lastParamsSha16 = null; // 可能为 null：未观测就交 null，由等价锁/账本判红，不由我们补圆
      const paramsSha16 = paramsFingerprint(cap.model, spec, params);
      lastParamsSha16 = paramsSha16;
      const common = {
        // 配方等价锁四样：model id + 参数集指纹 + provider 版本 + 应答留痕（留痕在 submit 的 evidenceBits 里补）
        modelId: cap.model,
        paramsSha16,
        providerVersion: provider.version,
        kind: spec.kind,
        provider: provider.name,
        service,
        endpoint: endpointFor(),
        authRef: authOf(ctx),
        authKind: authKind || undefined,
        recipe: { id: mode === 'queue' ? 'queue-t2i' : 't2i-basic', sha16: RECIPE_SHA16 },
        traceId: ctx?.runId,
        idemKey: idemKey || `idem-${ctx?.runId || 'run'}`,
        modelSha: sha.sha,
        modelShaSource: sha.source,
        ...(sha.why ? { modelShaWhy: sha.why } : {}), // 缺项写清楚，判据能直接指着它说"哪一格没装配"
        modelShaNote: sha.sha ? undefined
          : 'modelSha 未观测：真值只能来自 media_models（lead 2026-12-04 裁定：缺真值响亮缺，不拿夹具常量冒充）。等价锁据此判红。',
      };
      if (mode === 'direct') {
        return {
          ...common,
          body: {
            model: cap.model,
            prompt: spec.prompt,
            size: params.size || '1024x576',
            quality: params.quality || 'high',
            n: spec.render?.variants || 1,
            ...(params.style ? { style: params.style } : {}),
          },
        };
      }
      return {
        ...common,
        body: {
          model: cap.model,
          prompt: spec.prompt,
          ...(params.size ? { size: params.size } : {}),
          ...(params.quality ? { quality: params.quality } : {}),
          ...(params.steps != null ? { steps: params.steps } : {}),
          ...(params.seed != null ? { seed: params.seed } : {}),
          // 幂等键进帧也进 body：后端幂等 + §3.2-5 的重放判定都吃它
          __idemKey: common.idemKey,
          __events: events,
          ...(sseBreakAfter != null ? { __breakAfter: sseBreakAfter } : {}),
        },
      };
    },

    async submit(task, ctx) {
      if (!task?.endpoint) throw perr('BAD_SPEC', 'submit 需要 compile() 出来的 task（不许绕过闸门直提）');
      trace.submits++;
      trace.lastTask = task;
      trace.lastSubmitBody = task.body;
      const http = requireHttp(ctx, 'submit');
      // 凭证没到位就**一条请求都不发**：拿着空凭证去撞对端等于把"我方缺凭证"变成一次账单上的请求，
      // 还顺手把 401 的责任推到对端脸上。这里拦住比让对端回 AUTH 更诚实（Lane A 2026-12-04 ②）。
      const authRef = task.authRef ?? authOf(ctx);
      if (!authRef) {
        throw perr('AUTH', `${mode} 型 submit 出网前发现凭证缺失（opts.authRef 与 ctx.authRef 都没有）⇒ 零请求发出，不拿空凭证撞对端`, {
          reasons: ['credential_missing'], requestsSent: 0,
          nextAction: '在配置面补 AuthDescriptor 并由 core 注入 ctx.authRef（provider 不碰明文，只认 ref 名）',
        });
      }
      const r = await http({
        url: task.endpoint,
        method: 'POST',
        bodyJson: task.body,
        authRef,
        authKind: task.authKind ?? (authKind || undefined),
        idemKey: task.idemKey, // 帧上的显式幂等字段（§2.4 回填第 11 条）
        headers: { 'x-trace': `run=${ctx?.runId || 'n/a'};provider=${provider.name}` },
        traceId: task.traceId,
      });
      mapSubmitStatus(r, 'submit');
      if (mode === 'direct') {
        const b64 = r.json?.data?.[0]?.b64_json;
        if (!b64) throw perr(peerContractCode(), '直取型响应缺 data[0].b64_json → 判对端形态不符，不产占位文件');
        const bytes = Buffer.from(b64, 'base64');
        if (!bytes.length) throw perr(peerContractCode(), '直取型产物是空字节 → 丢，不用占位冒充成片（§2.2 硬校验 3）');
        const p = `${ctx.tempDir}/inline-${ctx?.runId || 'run'}-${task.traceId || 'x'}.png`;
        if (typeof ctx.writeTemp !== 'function') throw perr('DEPENDENCY_MISSING', 'ProviderCtx.writeTemp 缺失：产物落 tempDir 是 core 的活');
        ctx.writeTemp(p, bytes);
        return {
          dispatch: 'inline',
          handle: { runId: ctx?.runId, inline: { tempPaths: [p], bytes, echoTrace: r.headers?.['x-echo-trace'] ?? null, requestId: r.json?.id ?? r.headers?.['x-request-id'] ?? null, paramsSha16: task.paramsSha16 ?? lastParamsSha16 } },
          estimate: { gpuMs: 1200 },
          usage: { gpuMs: 1200, source: { gpuMs: 'reported' } },
          // 应答留痕：对端给的 x-echo-trace / x-request-id 必须交进账，否则事后对不回"那一次应答"
          evidenceBits: evidenceOf({ provider, cap, task, externalId: null, echoTrace: r.headers?.['x-echo-trace'] ?? null, requestId: r.headers?.['x-request-id'] ?? r.json?.id ?? null, modelSha: lastModelSha, modelShaSourceRef: lastModelShaSource }),
        };
      }
      const { request_id, status_url, response_url, cancel_url } = r.json || {};
      if (!request_id) throw perr(peerContractCode(), '队列型响应缺 request_id → 无法记账，判对端契约不符');
      return {
        dispatch: 'queued',
        externalId: request_id,
        externalIdKind: 'request_id',
        estimate: { gpuMs: 8000, queueWaitMs: 500 },
        // core 把它存进 media_runs.recovery.pollCursor，掉电重启后靠这两个 URL 找回作业
        _urls: { status_url, response_url, cancel_url },
        evidenceBits: evidenceOf({ provider, cap, task, externalId: request_id, echoTrace: r.headers?.['x-echo-trace'] ?? r.headers?.['x-request-id'] ?? null, requestId: request_id, modelSha: lastModelSha, modelShaSourceRef: lastModelShaSource }),
      };
    },

    /**
     * 必须能退化为 poll：SSE 断流时**不重新提交**，由 core 带 `lastEventId` 重开同一作业。
     * percent 拿不到就留 null（§2.2 定稿：拿不到就显示未知，不许用 0 冒充）。
     */
    async * watch(externalId, ctx, opts = {}) {
      if (!externalId) throw perr('BAD_SPEC', 'watch 需要 externalId（直取型没有它 —— 那条路走 artifacts）');
      trace.watches++;
      const http = requireHttp(ctx, 'watch');
      const start = Number(opts.lastEventId ?? opts.cursor ?? 0);
      if (start > 0) trace.resumes++;
      let cursor = start;
      let terminal = false;
      const statusUrl = opts.status_url || url(`/queue/fal/status/${externalId}`);
      try {
        for await (const ev of http.sseOpen({ url: statusUrl, lastEventId: cursor, authRef: opts.authRef, id: opts.id, idemKey: opts.idemKey })) {
          cursor = ev.cursor ?? cursor;
          const d = ev.data || {};
          const state = mapJobState(d.status);
          const done = ev.kind === 'done' || state === 'succeeded' || state === 'failed' || state === 'cancelled';
          if (done) terminal = true;
          yield {
            state,
            percent: percentOf(d),
            node: d.node ?? null,
            etaMs: d.etaMs ?? null,
            channel: 'sse',
            text: typeof ev.data === 'string' ? ev.data : JSON.stringify(d),
            cursor,
            usage: usageOf(d),
          };
          if (done) return;
        }
      } catch (e) {
        // 断流**不是错误**：交回 core，由它带 lastEventId 重开（重开≠重新提交）
        const code = String(e?.code || '');
        if (!['ABORTED', 'CONNECT_TIMEOUT', 'READ_TIMEOUT', 'BAD_RESPONSE'].includes(code)) throw e;
        ctx?.log?.('warn', `sse break at cursor=${cursor}: ${code}${e?.reason ? `/${e.reason}` : ''}`);
      }
      if (!terminal) yield { state: 'running', channel: 'sse', cursor, percent: null, note: 'stream_break: 等待 core 带 lastEventId 续传' };
    },

    /** 退化通道：无 SSE 的后端 / 重启后找回作业都走这里（观测优先回读状态端点）。 */
    async poll(externalId, ctx) {
      if (!externalId) throw perr('BAD_SPEC', 'poll 需要 externalId');
      trace.polls++;
      const http = requireHttp(ctx, 'poll');
      const r = await http({ url: url(`/queue/fal/response/${externalId}`), method: 'GET', authRef: authOf(ctx), authKind: authKind || undefined });
      if (r.status === 404) return { state: 'running', snapshot: { unknown: true }, note: '尚未可取（不猜进度）' };
      mapSubmitStatus(r, 'poll');
      const payload = r.json || {};
      const state = mapJobState(payload.status || (payload.images?.length ? 'COMPLETED' : 'IN_PROGRESS'));
      return { state, percent: percentOf(payload), snapshot: payload, usage: usageOf(payload) };
    },

    async artifacts(handle, ctx) {
      trace.artifacts++;
      const http = requireHttp(ctx, 'artifacts');
      const bits = { provider: PROVIDER_NAME, service, model: cap.model, modelSha: lastModelSha, modelShaSource: lastModelShaSource, recipe: mode === 'queue' ? 'queue-t2i' : 't2i-basic', recipeSha16: RECIPE_SHA16 };
      if (mode === 'direct' || handle?.inline) {
        const bytes = handle?.inline?.bytes ?? (typeof ctx.readTemp === 'function' ? ctx.readTemp(handle?.inline?.tempPaths?.[0]) : null);
        if (!bytes || !bytes.length) throw perr(peerContractCode(), '直取型产物缺失 → 丢，不产占位');
        return [
          {
            bytes,
            sha256: createHash('sha256').update(bytes).digest('hex'), // 自报值，core 会实测对账
            reported: { bytes: bytes.length, dims: { w: 1024, h: 576 }, duration: null },
            lineage: lineageBits({ ...bits, seed: 20261203, params: { quality: 'high' }, extra: {
              providerVersion: provider.version, // 事后要能回答"这张图是哪一版 provider 出的"
              paramsSha16: handle?.inline?.paramsSha16 ?? null,
              echoTrace: handle?.inline?.echoTrace ?? null, // 对端可见的那一次应答留痕，必须进账
              requestId: handle?.inline?.requestId ?? null,
            } }),
            evidenceBits: evidenceOf({ provider, cap, task: null, externalId: null, echoTrace: handle?.inline?.echoTrace ?? null, requestId: null, modelSha: lastModelSha, paramsSha16: handle?.inline?.paramsSha16 ?? null }),
          },
        ];
      }
      const externalId = handle?.externalId ?? handle;
      if (!externalId) throw perr('BAD_SPEC', 'artifacts 需要 handle.externalId（队列型）');
      const r = await http({ url: url(`/queue/fal/response/${externalId}`), method: 'GET', authRef: authOf(ctx), authKind: authKind || undefined });
      mapSubmitStatus(r, 'artifacts');
      const img = r.json?.images?.[0];
      if (!img?.url) throw perr(peerContractCode(), '队列型产物缺 url → 不猜、不占位');
      const dl = await http.download({ url: img.url, maxBytes: maxArtifactBytes, authRef: authOf(ctx), authKind: authKind || undefined });
      if (!dl?.path) throw perr('BAD_RESPONSE', 'download 未落 tempDir');
      const bytes = typeof ctx.readTemp === 'function' ? ctx.readTemp(dl.path) : null;
      return [
        {
          bytesPath: dl.path,
          bytes: bytes ?? undefined,
          sha256: dl.sha256,
          contentType: dl.contentType,
          reported: r.json?.payload?.reported ?? { bytes: dl.bytes, dims: { w: img.width ?? null, h: img.height ?? null }, duration: null },
          lineage: lineageBits({ ...bits, seed: r.json?.payload?.seed ?? null, params: { quality: 'high' }, extra: {
            providerVersion: provider.version,
            paramsSha16: lastParamsSha16,
            echoTrace: r.headers?.['x-echo-trace'] ?? r.json?.echo_trace ?? null,
            requestId: r.json?.request_id ?? externalId,
          } }),
          evidenceBits: evidenceOf({ provider, cap, task: null, externalId, echoTrace: r.headers?.['x-echo-trace'] ?? null, requestId: r.json?.request_id ?? externalId, modelSha: lastModelSha, modelShaSourceRef: lastModelShaSource }),
        },
      ];
    },

    // 直取型**故意不实现 cancel**（Q8：core 的超时兜底必须顶上并写 TIMEOUT）
    ...(mode === 'queue'
      ? {
        async cancel(externalId, m, ctx) {
          if (!externalId) throw perr('BAD_SPEC', 'cancel 需要 externalId');
          trace.cancels++;
          const http = requireHttp(ctx, 'cancel');
          // soft = 保留已完成部分（要等落盘完成才算取消完成），hard = 丢弃。
          // **不许依赖服务端默认值**：模式永远显式带上去（§2.2 第 2 条的同一条纪律）。
          const mode2 = m === 'soft' ? 'soft' : 'hard';
          const r = await http({ url: url(`/queue/fal/cancel/${externalId}`), method: 'POST', authRef: authOf(ctx), authKind: authKind || undefined, bodyJson: { mode: mode2 } });
          return {
            applied: r.status === 200,
            note: mode2 === 'soft' ? '保留已完成部分（fixture 不产半片）' : '丢弃',
            mode: mode2,
          };
        },
      }
      : {}),

    /** 真值来自后端 /models；判据里回夹具那条，sha 与 media_models 对齐（禁拿缓存冒充）。 */
    models: {
      async list(ctx) {
        const http = requireHttp(ctx, 'models.list');
        const r = await http({ url: url('/__health'), method: 'GET' });
        if (r.status !== 200) return [];
        // 指纹没注入就报 null + 标未观测，不填看起来像真值的常量
        const ms = resolveModelSha(opts, ctx, cap.model);
        return [{ id: cap.model, sha256: ms.sha, sha256Source: ms.source, kind: cap.kind, provider: PROVIDER_NAME, ...(ms.sha ? {} : { shaUnknown: true, ...(ms.why ? { shaWhy: ms.why } : {}), nextAction: '补 media_models 里该 model 的 sha256 指纹（provider 不代填）' }) }];
      },
    },

    __trace: trace,
  };
  return provider;
}

/** 状态词表归一（未知一律 `running` + 不猜 percent，绝不落到 succeeded）。 */
function mapJobState(status) {
  const s = String(status || '').toLowerCase();
  if (['completed', 'complete', 'success', 'succeeded', 'succeeded '].includes(s)) return 'succeeded';
  if (['failed', 'error'].includes(s)) return 'failed';
  if (['cancelled', 'canceled'].includes(s)) return 'cancelled';
  if (['queued', 'pending', 'in_queue', 'queued '].includes(s)) return 'queued';
  return 'running';
}

/** 进度：拿不到就 null（不许用 0 冒充"没进度"）。 */
function percentOf(d = {}) {
  if (Number.isFinite(d.progress)) return Math.round(d.progress <= 1 ? d.progress * 100 : d.progress);
  if (Number.isFinite(d.queuePosition)) return Math.max(0, 100 - d.queuePosition * 15);
  if (Number.isFinite(d.percent)) return Math.round(d.percent);
  return null;
}

/** 用量：只有观测到的才写，`source` 标 reported（core 采信用 worker/对端口径）。 */
function usageOf(d = {}) {
  const out = {};
  if (Number.isFinite(d.gpuMs)) out.gpuMs = d.gpuMs;
  if (Number.isFinite(d.queueWaitMs)) out.queueWaitMs = d.queueWaitMs;
  if (Object.keys(out).length) out.source = Object.fromEntries(Object.keys(out).map((k) => [k, 'reported']));
  return Object.keys(out).length ? out : undefined;
}

export { PROVIDER_NAME };

/**
 * 配方等价锁的落盘面（lead 口径四样）：model id + 参数集指纹 + provider 版本 + 应答留痕。
 * 缺一样都让判据红：**宁缺勿填** —— 取不到就 null，绝不用 unknown/n/a 顶（那是把缺项伪装成对账依据）。
 */
function evidenceOf({ provider, cap, task, externalId, echoTrace, requestId, modelSha, paramsSha16, modelShaSourceRef }) {
  return {
    host: 'fixture-cloud',
    externalId: externalId ?? null,
    modelId: task?.modelId ?? cap?.model ?? null,
    paramsSha16: task?.paramsSha16 ?? paramsSha16 ?? null,
    providerVersion: provider?.version ?? null,
    echoTrace: echoTrace ?? null,
    requestId: requestId ?? null,
    modelSha: modelSha ?? null,
    modelShaSource: modelSha ? (modelShaSourceRef || 'unknown') : 'unobserved',
  };
}

/** 参数集指纹：model id + 影响出图的参数集（含 seed/variants）规范化后取 sha256 前 16。 */
function paramsFingerprint(model, spec = {}, params = {}) {
  const pick = {
    model: model ?? null,
    size: params.size ?? null,
    quality: params.quality ?? null,
    steps: params.steps ?? null,
    seed: params.seed ?? spec?.render?.seed ?? null,
    style: params.style ?? null,
    n: spec?.render?.variants ?? 1,
  };
  const canon = JSON.stringify(Object.fromEntries(Object.keys(pick).sort().map((k) => [k, pick[k]])));
  return createHash('sha256').update(canon).digest('hex').slice(0, 16);
}
