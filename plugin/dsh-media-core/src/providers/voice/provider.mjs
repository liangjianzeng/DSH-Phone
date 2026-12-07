// `dsh-media-provider-voice`（llama.cpp llama-server **OpenAI 兼容 TTS** · §2.2 契约 · 2026-12-07）
// ────────────────────────────────────────────────────────────────────────────
// 路由面（llama-server /v1/audio/speech，OpenAI 兼容；本机实证 2026-12-07，Kokoro-82M）：
//
//   GET  /health            存活（llama-server 恒 {"status":"ok"}）
//   POST /v1/audio/speech    {model, input, voice?, speed?, response_format:'wav', raw_prompt?}
//                            ⇒ 200 + WAV 字节（**同步直取**：没有队列、没有 task_id）
//                            400 unknown voice（"see voices in GET /props"）/ 500 TTS prompt 失败
//
// **同步直取型**（dispatch:'inline'）：与 music（queued 轮询）不同，音频就在应答体里——
// worker 通道对非 JSON 应答落 tempDir 回 fileRef，submit 只透传取回位，artifacts 读字节。
//
// 语言边界（如实宣称，不装全会说）：
//   · 英文：模型自带 tts 模板做 text→phoneme，input 直接给文本即可。
//   · 中文等非英文：模型只认**它词表里的音素**。provider 不起子进程、不装音素化库
//     （provider 纪律：纯翻译＋ctx.http，零 fs/child_process）——音素化在上游做
//     （本机实证路径：misaki[zh] ZHG2P 出音素串），然后 providerParams.rawPrompt=true
//     原样透传（llama-server 的 raw_prompt 通道）。没音素化就直塞中文 ⇒ 对端
//     "the prompt has no phoneme the model knows"（500），如实上报不重试不降档。
//
// 与其余 provider 同规：零 fetch / 零 node:http / 零 fs 写，出网一律经 `ctx.http`（§1.2）。
'use strict';

import { createHash } from 'node:crypto';
import { perr, requireHttp, assertDeclaredParams, lineageBits, mapSubmitStatus, pickModel } from '../common.mjs';

const PROVIDER_NAME = 'dsh-media-provider-voice';
const SERVICE = 'svc-voice-local';
const DECLARED_PARAMS = Object.freeze(['voice', 'speed', 'rawPrompt', 'model']);

export function createVoiceProvider(opts = {}) {
  const baseUrl = String(opts.baseUrl || '').replace(/\/+$/, '');
  if (!baseUrl) throw perr('BAD_SPEC', 'createVoiceProvider 需要 baseUrl（llama-server TTS 服务，形如 http://127.0.0.1:8901）');
  if (!/^https?:\/\//.test(baseUrl)) throw perr('BAD_SPEC', `baseUrl 形状不合（${baseUrl}）：要带 scheme`);
  const model = opts.model || 'kokoro-82m';
  // 权重 sha256 只收部署侧注入的 `sha256:<64hex>`（media_models 对账口径，与 music 同源）。
  const modelShaRaw = typeof opts.modelSha === 'string' ? opts.modelSha.trim() : '';
  const modelSha = /^sha256:[0-9a-f]{64}$/.test(modelShaRaw) ? modelShaRaw : null;
  const modelShaSource = modelSha ? 'opts' : (modelShaRaw ? 'malformed' : 'unobserved');
  const maxAudioBytes = Number(opts.maxAudioBytes ?? 64 * 1024 * 1024);
  const trace = { submits: 0, artifacts: 0, probes: 0, lastBody: null };

  async function guard(ctx, req) {
    const http = requireHttp(ctx, `voice ${req.method} ${req.url}`);
    return http({ url: `${baseUrl}${req.url}`, method: req.method || 'GET', bodyJson: req.bodyJson, timeoutMs: req.timeoutMs, authRef: ctx?.authRef });
  }

  const provider = {
    name: opts.name || PROVIDER_NAME,
    label: opts.label || 'llama-server OpenAI 兼容 TTS（/v1/audio/speech 同步直取）',
    version: opts.version || '0.1.0',
    providerPackage: PROVIDER_NAME,

    /** 能力矩阵只写实证过的：同步直取（watch:'none'）、无取消路由、显存未实测 ⇒ null。 */
    capabilities: () => [{
      kind: 'voice',
      model,
      service: SERVICE,
      declaredParams: [...DECLARED_PARAMS],
      watch: 'none', // 应答体里就是音频 ⇒ inline 直取，不轮询
      cancelModes: [], // llama-server 没有单请求取消路由 ⇒ 空数组（不填好看值）
      vramProfile: null, // 没实测过显存 ⇒ null，不估数冒充
    }],
    declaredParams: () => [...DECLARED_PARAMS],

    async probe(ctx) {
      trace.probes++;
      const r = await guard(ctx, { url: '/health', method: 'GET', timeoutMs: Number(opts.probeTimeoutMs ?? 4000) });
      if (r.status !== 200) return { ok: false, code: 'DEPENDENCY_MISSING', reason: `health_${r.status}`, nextAction: '确认 llama-server TTS 服务在跑（voice 只走这一条通道，不回落云 API）' };
      return {
        ok: true,
        version: r.json?.version ?? null, // 对端没给就 null，不猜
        facts: { routes: ['GET /health', 'POST /v1/audio/speech'], asyncProtocol: false },
        unverified: [],
      };
    },

    /** 纯翻译：不发请求、不落盘、不读 env。非英文文本不代做音素化（那是上游的事）。 */
    compile(spec, ctx) {
      if (!spec || typeof spec !== 'object') throw perr('BAD_SPEC', 'compile 需要 GenerationSpec');
      if (spec.kind !== 'voice') throw perr('BAD_SPEC', `${spec.kind} 不在 voice provider 的能力矩阵里（只接 kind:'voice'）→ 不静默换 kind`);
      const params = { ...(spec.providerParams || {}) };
      assertDeclaredParams(spec, DECLARED_PARAMS, provider.name);
      const input = String(spec.prompt || '').trim();
      if (!input) throw perr('BAD_SPEC', 'prompt 不能为空（不许空文本出货）');
      const sel = pickModel(ctx, model, modelSha);
      const body = { model: sel.model, input, response_format: 'wav' };
      if (typeof params.voice === 'string' && params.voice.trim()) body.voice = params.voice.trim();
      if (Number.isFinite(Number(params.speed)) && Number(params.speed) > 0) body.speed = Number(params.speed);
      if (params.rawPrompt === true) body.raw_prompt = true; // input 已是模型词表音素（上游音素化）
      trace.lastBody = body;
      return {
        kind: 'voice',
        provider: provider.name,
        service: SERVICE,
        endpoint: `${baseUrl}/v1/audio/speech`,
        recipe: { id: 'voice-llama-server-oai', sha16: createHash('sha256').update(JSON.stringify(body)).digest('hex').slice(0, 16) },
        traceId: ctx?.runId ?? null,
        idemKey: opts.idemKey || `idem-${ctx?.runId || 'run'}`,
        modelId: sel.model,
        providerVersion: provider.version,
        body,
      };
    },

    /** 同步直取：POST 的应答体就是 WAV（worker 通道非 JSON 落 tempDir 回 fileRef）。
     *  dispatch:'inline' ⇒ 无 externalId、无轮询（tools/index.mjs 契约成对校验）。 */
    async submit(task, ctx) {
      if (!task?.endpoint) throw perr('BAD_SPEC', 'submit 需要 compile() 出来的 task');
      trace.submits++;
      const r = await guard(ctx, { url: '/v1/audio/speech', method: 'POST', bodyJson: task.body, timeoutMs: Number(opts.submitTimeoutMs ?? 120_000) });
      mapSubmitStatus(r, 'POST /v1/audio/speech');
      // 200 却是 JSON ⇒ 对端没按 OpenAI 兼容出货（错误对象冒充音频）⇒ 契约违例，不装成功。
      if (r.json !== undefined) {
        throw perr('PEER_CONTRACT', 'POST /v1/audio/speech 200 应答是 JSON 而非音频字节 ⇒ 对端契约违例（不拿错误对象冒充产物）', { peer: true });
      }
      if (!r.fileRef && !(r.bytes instanceof Uint8Array)) {
        throw perr('PEER_CONTRACT', '应答里既无 fileRef 也无字节 ⇒ 取不回音频，不出卡', { peer: true });
      }
      return {
        dispatch: 'inline', // 直取型：无 externalId（账本记 none）、无 watch
        handle: {
          inline: {
            fileRef: r.fileRef ?? null,
            sha256: r.sha256 ?? null, // worker 通道线流 hash；artifacts 会本地复算对账
            bytes: Number.isFinite(r.bytes) ? Number(r.bytes) : (r.bytes instanceof Uint8Array ? r.bytes.length : null),
            contentType: r.headers?.['content-type'] ?? 'audio/wav',
          },
        },
        usage: null, // 服务没报 token/耗时口径 ⇒ 不编数（usage 记账跳过）
      };
    },

    /** inline bits 形态出货（asset.mjs 形态②）：字节读回、sha256 本地复算（不抄自报值）。 */
    async artifacts(handle, ctx) {
      trace.artifacts++;
      const inline = handle?.inline;
      if (!inline) throw perr('BAD_SPEC', 'artifacts 需要 submit 交回的 inline 取回位');
      let bytes = null;
      if (inline.fileRef) {
        if (typeof ctx?.readTemp !== 'function') throw perr('DEPENDENCY_MISSING', '取产物需要 ctx.readTemp（provider 不自己 fs.readFile）');
        bytes = await ctx.readTemp(inline.fileRef);
      }
      if (!(bytes instanceof Uint8Array) || bytes.length === 0) throw perr('PEER_CONTRACT', '取回的音频是空字节 ⇒ 丢，不用占位文件冒充成片');
      const sha256 = `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
      // 血缘与 compile 同一口径吃选定模型（ctx 从 compile 到 artifacts 同一个对象）：
      // 换了模型就带新模型的登记 sha，persist 闸门④对得上；没换就沿用登记值。
      const sel = pickModel(ctx, model, modelSha);
      return [{
        bytesPath: inline.fileRef ?? undefined,
        bytes,
        sha256, // 本地复算，不抄自报值（与 music 同口径）
        contentType: inline.contentType || 'audio/wav',
        reported: { bytes: inline.bytes ?? bytes.length, dims: null, duration: null }, // 时长未实测 ⇒ null（不编）
        lineage: lineageBits({ provider: PROVIDER_NAME, service: SERVICE, recipe: 'voice-llama-server-oai', recipeSha16: null, model: sel.model, modelSha: sel.modelSha, seed: null, params: {} }),
        evidenceBits: { host: 'llama-server-oai-tts', modelId: sel.model, modelShaSource: sel.modelShaSource, providerVersion: provider.version },
      }];
    },
  };
  return provider;
}

export { createVoiceProvider as createProvider };
export { PROVIDER_NAME as VOICE_PROVIDER_NAME, SERVICE as VOICE_SERVICE };