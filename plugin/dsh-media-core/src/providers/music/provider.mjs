// `dsh-media-provider-music`（DGX ACE-Step **原生 API** · §2.2 契约 · lead 2026-12-05 裁决：
// 不走 GeekPro :8190 壳（已离线且动用需授权），走 DGX 本机 ACE-Step 原生服务）
// ────────────────────────────────────────────────────────────────────────────
// 路由面（取自 vendor/ACE-Step-1.5 源码实测：api_server.py 头注释 + release_task_route.py
// + query_result_service.py + audio_route.py + server_utils.py:10 STATUS_MAP；
// h3-eval 2026-11 已按同一形状跑通 :8900）：
//
//   GET  /health            存活（响应字段以真机为准，缺的不猜）
//   POST /release_task      提交生成 ⇒ {data:{task_id, status:'queued', queue_position}}；队列满 429
//   POST /query_result       轮询 ⇒ {data:[{task_id, result, status, progress_text?}]}
//                            status：0=queued/running 1=succeeded 2=failed（STATUS_MAP）
//                            succeeded 时 result 为列表（JSON 串或数组都收），项内 file+metas.{duration,bpm,...}
//   GET  /v1/audio?path=     二段式取音频（对端做 allowed-dir 校验：越界 403 / 不存在 404）
//
// 声纹**不再是独立 /ref 路由**（那是 :8190 壳的形状）：原生 API 用 release_task 的请求字段
// `reference_audio_path` / `src_audio_path` 承载。consent 门随之移入 compile：spec 带参考音频
// 而无 consent+evidenceRef ⇒ CONSENT_MISSING 且**零次请求**（compile 是纯翻译，抛错即没发出）。
//
// 四条纪律（自 :8190 时代继承，全部仍可机检）：
//   1. **破坏性路由进 deny 表**（/unload /free /kill DELETE /models）：未拿审批一条都不发；
//      共享机（observationOnly）连审批都不认。原生服务没有这些路由，deny 表是**兜底**
//      （防将来对端加了危险路由而被误发），不是路由清单。
//   2. **声纹参考涉真人身份**：无 consent（含留痕 evidenceRef）⇒ CONSENT_MISSING，零次请求。
//      只有布尔值的同意不算同意。
//   3. **不许假设 ffmpeg 可用**：本机 ffmpeg 不在 PATH（只在配置项里给路径）。`transcode`
//      能力只在"配置给了路径 **且** 真编出过一段"时宣称，否则一律 unconfigured/unverified。
//      路径来自配置，**不硬编码别人的目录**（源码里出现绝对路径即自检判红）。
//   4. **ComfyUI 内置的 ACE-Step 节点盘上无权重** ⇒ 不写进 capabilities（有节点 ≠ 有该能力）。
//      本 provider 走原生服务（权重在盘、服务在跑），与那条纪律不冲突：那是 ComfyUI 侧的事。
//
// M2-03 音频自评面：evaluate() 对产物做量化自评（时长：WAV 走 RIFF 头/其余走 ffprobe；响度：ebur128；
// 静音段：silencedetect；节拍：本机无库 ⇒ 恒 null + 恒 unverified，不硬造数）。量化逻辑在 eval.mjs；
// ffmpeg/ffprobe 路径**只从配置取**（纪律 3 的落地），没配 ⇒ 对应指标诚实 null + unverified。
//
// 与其余 provider 同规：零 fetch / 零 node:http / 零 fs 写，出网一律经 `ctx.http`（§1.2）。
'use strict';

import { createHash } from 'node:crypto';
import { perr, requireHttp, peerFaultCode, peerContractCode, pickModel } from '../common.mjs';
import { evaluateAudio, DEFAULT_EVAL_THRESHOLDS } from './eval.mjs';

const PROVIDER_NAME = 'dsh-media-provider-music';
const SERVICE = 'svc-music-local';

/** 永不主动发的破坏性路由（与 ComfyUI 侧 `/free`/kill 同一条纪律，lead 裁定同列）。
 *  原生 ACE-Step 服务没有这些路由 ⇒ 这是兜底 deny 表，不是对端路由清单。 */
export const DENIED_ROUTES = Object.freeze([
  'POST /unload', // 卸载模型：会打断同一台机器上别人的作业
  'POST /free', // 清显存：同上
  'POST /kill',
  'DELETE /models',
  'POST /v1/lora/unload', // 原生服务真实存在的 LoRA 卸载路由：同列兜底
]);
export const APPROVAL_FOR_DENIED = 'unload-model';
/** 盘上无权重的"看起来像能力"的东西：节点在 `/object_info` 里，但没有权重就不能宣称。 */
export const NOT_ADVERTISED = Object.freeze(['ACE-Step', 'ace_step', 'ComfyUI-ACE-Step']);

/** query_result 的 status 码（server_utils.py:10 STATUS_MAP = {queued:0, running:0, succeeded:1, failed:2}）。 */
const QS_QUEUED = 0;
const QS_SUCCEEDED = 1;
const QS_FAILED = 2;

/** 声纹授权形状：必须同时有"同意"与"留痕引用"，只有布尔值的同意不算同意。 */
function consentOk(ctx, opts) {
  const c = ctx?.consent ?? opts.consent ?? null;
  if (!c || typeof c !== 'object') return { ok: false, why: 'consent_absent' };
  if (c.voiceprint !== true && c.musicRef !== true) return { ok: false, why: 'consent_not_granted' };
  const ref = c.evidenceRef ?? c.ref ?? null;
  if (typeof ref !== 'string' || !ref.trim()) return { ok: false, why: 'consent_without_evidenceRef' };
  return { ok: true, evidenceRef: ref };
}

/**
 * 转码能力只按"配置 + 实测"宣称。
 * 本机事实（lead 资产清点）：ffmpeg **不在 PATH**，只存在于某个工作区 runtime 目录下，由配置项给路径；
 * venv 里有 `av` 也不等于我们可以假设它装着 —— 一律以"真编出过一段 mp3"为准。
 */
function transcodeState(opts) {
  const path = typeof opts.ffmpeg?.path === 'string' && opts.ffmpeg.path.trim() ? opts.ffmpeg.path.trim() : null;
  if (!path) return { mp3: 'unconfigured', note: '没配 ffmpeg 路径 ⇒ 不宣称转码能力（本机 ffmpeg 不在 PATH，命令可用性是环境属性不是事实）' };
  if (opts.ffmpeg?.observed !== true) return { mp3: 'unverified', path, note: '配了路径但没真编出过一段 wav→mp3 ⇒ 按未验证，不许当能力宣称' };
  return { mp3: 'observed', path, note: '配置给了路径且真编过一次（observed 由验证方置位）' };
}

/** query_result 的 result 字段容错解析：JSON 串（本地缓存路径）或数组（store 路径）都收。 */
function parseResultPayload(result) {
  if (result == null) return [];
  if (Array.isArray(result)) return result;
  if (typeof result === 'string') {
    try {
      const j = JSON.parse(result);
      if (Array.isArray(j)) return j;
      if (j && typeof j === 'object') return [j];
      return [];
    } catch { return []; }
  }
  if (typeof result === 'object') return [result];
  return [];
}

/** 音频引用分类：真机 `file` 已是 `/v1/audio?path=<encoded>` 下载 URL（2026-12-05 探针实测），
 *  **不能当裸路径再包一层**（那会双重编码成 path=%252F...）；只有"裸引擎路径"才需要走
 *  /v1/audio?path= 白名单通道包裹。绝对 URL 原样；已是下载 URL 原样相对解析。 */
function classifyAudioRef(value) {
  if (value.startsWith('http://') || value.startsWith('https://')) return { kind: 'url', value };
  if (/\/v1\/audio(\?|$)/.test(value)) return { kind: 'url', value };
  return { kind: 'path', value };
}

/** 从 succeeded 结果项里提取音频引用：file 优先；first/second_audio_path 兜底。
 *  取不到就返回 null —— 调用方按 PEER_CONTRACT 拒，不猜路径。 */
function extractAudioRef(item) {
  if (!item || typeof item !== 'object') return null;
  const file = typeof item.file === 'string' ? item.file.trim() : '';
  if (file) return classifyAudioRef(file);
  for (const k of ['first_audio_path', 'second_audio_path']) {
    const v = typeof item[k] === 'string' ? item[k].trim() : '';
    if (v) return classifyAudioRef(v);
  }
  return null;
}

/** 音频引用 → 下载 URL（相对 baseUrl）。path 形走对端的 /v1/audio?path= 白名单通道。 */
function audioDownloadUrl(baseUrl, ref) {
  if (ref.kind === 'url') {
    const v = ref.value;
    if (v.startsWith('http://') || v.startsWith('https://')) return v;
    return `${baseUrl}${v.startsWith('/') ? '' : '/'}${v}`;
  }
  return `${baseUrl}/v1/audio?path=${encodeURIComponent(ref.value)}`;
}

function mimeOf(fileName) {
  const ext = String(fileName || '').toLowerCase().split('?')[0].split('.').pop();
  if (ext === 'wav') return 'audio/wav';
  if (ext === 'mp3') return 'audio/mpeg';
  if (ext === 'flac') return 'audio/flac';
  if (ext === 'ogg') return 'audio/ogg';
  return 'application/octet-stream';
}

export function createMusicProvider(opts = {}) {
  const baseUrl = String(opts.baseUrl || '').replace(/\/+$/, '');
  if (!baseUrl) throw perr('BAD_SPEC', 'createMusicProvider 需要 baseUrl（DGX ACE-Step 原生服务，形如 http://127.0.0.1:8900）');
  if (!/^https?:\/\//.test(baseUrl)) throw perr('BAD_SPEC', `baseUrl 形状不合（${baseUrl}）：要带 scheme，别把 host:port 当 URL 交进来`);
  const model = opts.model || 'acestep-v15-turbo';
  // 权重内容 sha256 的真值只能部署侧注入（ACE-Step 服务不暴露权重 sha，/v1/models 只回名字）。
  // 形状校验 `sha256:<64hex>`：不合规则如实 null（宁缺勿填，cloud-provider 同口径），
  // 并在 evidenceBits.modelShaSource 记来源可追溯。persist 闸门④靠 media_models 表对账。
  const modelShaRaw = typeof opts.modelSha === 'string' ? opts.modelSha.trim() : '';
  const modelSha = /^sha256:[0-9a-f]{64}$/.test(modelShaRaw) ? modelShaRaw : null;
  const modelShaSource = modelSha ? 'opts' : (modelShaRaw ? 'malformed' : 'unobserved');
  const maxAudioBytes = Number(opts.maxAudioBytes ?? 64 * 1024 * 1024);
  const trace = { submits: 0, polls: 0, artifacts: 0, probes: 0, evals: 0, refDenied: 0, refAccepted: 0, unloadDenied: 0, unloadSent: 0, lastBody: null };
  const transcode = transcodeState(opts);
  const approvals = new Set([
    ...(Array.isArray(opts.gate?.approvals) ? opts.gate.approvals : []),
    ...(Array.isArray(opts.approvals) ? opts.approvals : []),
  ]);

  const observationOnly = () => opts.observationOnly === true || opts.gate?.observationOnly === true;

  /** 唯一出网点：deny 表 + consent 门都在这儿，别在调用点各写一份判断。 */
  async function guard(ctx, req) {
    const http = requireHttp(ctx, `music ${req.method} ${req.url}`);
    const route = `${req.method || 'GET'} ${req.url.split('?')[0]}`;
    const denied = DENIED_ROUTES.find((r) => r.toUpperCase() === route.toUpperCase());
    if (denied) {
      const granted = approvals.has(APPROVAL_FOR_DENIED) || ctx?.approvals?.includes?.(APPROVAL_FOR_DENIED) || ctx?.gate?.approvals?.includes?.(APPROVAL_FOR_DENIED);
      if (observationOnly()) {
        trace.unloadDenied++;
        throw perr('EGRESS_DENIED', `${denied} 是破坏性路由：这台机器是共享的（observationOnly）⇒ 连审批都不批，一条都不发`, {
          reasons: ['observation_only', 'destructive_route'], route: denied, requestsSent: 0,
          nextAction: '要卸模型请人来操作（或改由 Manager 侧治理）；provider 不发卸载请求',
        });
      }
      if (!granted) {
        trace.unloadDenied++;
        throw perr('EGRESS_DENIED', `${denied} 与 /free、kill 同列：未拿到「${APPROVAL_FOR_DENIED}」审批 ⇒ 一条请求都不发（卸载会影响同机其他人的作业）`, {
          reasons: ['needs_approval', 'destructive_route'], route: denied, requestsSent: 0,
          approval: APPROVAL_FOR_DENIED,
          nextAction: `要卸模型请人来批「${APPROVAL_FOR_DENIED}」；没批之前我们只读不写`,
        });
      }
      trace.unloadSent++;
    }
    return http({ url: `${baseUrl}${req.url}`, method: req.method || 'GET', bodyJson: req.bodyJson, timeoutMs: req.timeoutMs, authRef: ctx?.authRef });
  }

  /** 声纹门：release_task 带参考音频字段时必须过 consent（compile 纯翻译期把守，抛错＝零次请求）。 */
  function assertVoiceprintConsent(ctx, optsIn, params) {
    const hasRef = (typeof params.reference_audio_path === 'string' && params.reference_audio_path.trim())
      || (typeof params.src_audio_path === 'string' && params.src_audio_path.trim());
    if (!hasRef) return null;
    const consent = consentOk(ctx, optsIn);
    if (!consent.ok) {
      trace.refDenied++;
      throw perr('CONSENT_MISSING', `release_task 带声纹参考（reference_audio_path/src_audio_path）需要真人声纹授权（${consent.why}）⇒ 一条请求都不发`, {
        reasons: [`consent_${consent.why}`, 'voiceprint'], requestsSent: 0,
        nextAction: '取得声纹授权并把留痕引用放进 compliance.consent.evidenceRef（只有布尔值的同意不算同意），再重试',
      });
    }
    trace.refAccepted++;
    return consent;
  }

  const provider = {
    name: opts.name || PROVIDER_NAME,
    label: opts.label || 'DGX ACE-Step 原生服务（release_task/query_result/v1/audio）',
    version: opts.version || '0.2.0-m2',
    providerPackage: PROVIDER_NAME,

    /** 能力矩阵只写"盘上有、跑得动"的。原生服务的 checkpoints 在盘（28G，2026-12-05 实点）；
     *  sha256 未对权重文件复算 ⇒ shaUnknown 显式 true，不编指纹。 */
    capabilities: () => [{
      kind: 'music',
      model,
      service: SERVICE,
      declaredParams: ['model', 'prompt', 'lyrics', 'duration_s', 'bpm', 'seed', 'inference_steps', 'thinking', 'guidance_scale', 'key_scale', 'time_signature', 'vocal_language', 'batch_size', 'audio_format', 'reference_audio_path', 'src_audio_path'],
      watch: 'poll', // 原生有 query_result 状态端点 ⇒ 可宣称 poll（不再像 :8190 壳那样"unknown"）
      cancelModes: [], // 原生服务没给取消路由 ⇒ 空数组（不许填个 ['soft'] 好看）
      vramProfile: null, // 没实测过显存 ⇒ null，不许估个数冒充
      transcode: { ...transcode },
      notAdvertised: [...NOT_ADVERTISED],
    }],
    declaredParams: () => ['model', 'prompt', 'lyrics', 'duration_s', 'bpm', 'seed', 'inference_steps', 'thinking', 'guidance_scale', 'key_scale', 'time_signature', 'vocal_language', 'batch_size', 'audio_format', 'reference_audio_path', 'src_audio_path'],

    async probe(ctx) {
      trace.probes++;
      const r = await guard(ctx, { url: '/health', method: 'GET', timeoutMs: Number(opts.probeTimeoutMs ?? 4000) });
      if (r.status !== 200) return { ok: false, code: 'DEPENDENCY_MISSING', reason: `health_${r.status}`, nextAction: '确认 ACE-Step 原生服务在跑（音乐只走这一条通道，不回落云 API、不回落 GeekPro 壳）' };
      const j = r.json || {};
      return {
        ok: true,
        version: j.version ?? j.model ?? null, // 对端没给就 null，不猜
        queueDepth: Number.isFinite(j.queueDepth) ? j.queueDepth : null,
        facts: {
          routes: ['GET /health', 'POST /release_task', 'POST /query_result', 'GET /v1/audio', 'POST /v1/lora/unload(denied)'],
          asyncProtocol: true,
          transcode,
          notAdvertised: [...NOT_ADVERTISED],
        },
        unverified: Number.isFinite(j.queueDepth) ? [] : ['/health 没回队列深度（不猜）'],
      };
    },

    /** 纯翻译：不发请求、不落盘、不读 env。声纹门在这里把守（抛错＝零次请求）。 */
    compile(spec, ctx) {
      if (!spec || typeof spec !== 'object') throw perr('BAD_SPEC', 'compile 需要 GenerationSpec');
      if (spec.kind !== 'music') throw perr('BAD_SPEC', `${spec.kind} 不在音乐 provider 的能力矩阵里（只接 kind:'music'）→ 不静默换 kind`);
      const params = { ...(spec.providerParams || {}) };
      const consent = assertVoiceprintConsent(ctx, opts, params); // 无声纹字段 ⇒ null；有而没 consent ⇒ CONSENT_MISSING
      const sel = pickModel(ctx, model, modelSha); // 创作面板模型下拉 ⇒ ctx.modelSelection（sha 对账在工具线）
      const body = {
        prompt: String(spec.prompt || '').trim(),
        lyrics: typeof params.lyrics === 'string' ? params.lyrics : '',
        thinking: params.thinking === true,
        inference_steps: Number.isFinite(params.inference_steps) ? Number(params.inference_steps) : 8,
        guidance_scale: Number.isFinite(params.guidance_scale) ? Number(params.guidance_scale) : 7.0,
        audio_duration: Number.isFinite(params.duration_s) ? Number(params.duration_s) : null,
        bpm: Number.isFinite(params.bpm) ? Number(params.bpm) : null,
        key_scale: typeof params.key_scale === 'string' ? params.key_scale : '',
        time_signature: typeof params.time_signature === 'string' ? params.time_signature : '',
        vocal_language: typeof params.vocal_language === 'string' ? params.vocal_language : 'en',
        batch_size: Number.isFinite(params.batch_size) ? Number(params.batch_size) : 1,
        model: sel.model,
      };
      // audio_format：对端支持 flac/mp3/opus/aac/wav/wav32（release_task_models.py:115，默认 mp3）。
      // 只在调用方显式给了才透传；没给就让对端用默认（不替它做主）。判据要精确测时长时会要 wav。
      const AF = ['flac', 'mp3', 'opus', 'aac', 'wav', 'wav32'];
      if (typeof params.audio_format === 'string' && AF.includes(params.audio_format)) body.audio_format = params.audio_format;
      else if (params.audio_format != null) throw perr('BAD_SPEC', `audio_format 只准 ${AF.join('|')}（对端 release_task 的枚举），实得 ${JSON.stringify(params.audio_format)} → 不静默丢`);
      // seed：给了固定 seed 就关掉随机（use_random_seed=false），没给就沿用对端默认随机。
      const seed = params.seed ?? spec?.render?.seed ?? null;
      if (seed != null) { body.seed = seed; body.use_random_seed = false; } else { body.use_random_seed = true; }
      // 声纹参考：只在过门后才进 body（compile 纯翻译，这里写入不产生任何请求）。
      // M2-02 接线①：过门（consentOk 已在 assertVoiceprintConsent 把守）后，把参考音频路径
      // 同步挂到 `task.voiceprintRefs[]`（`engine`＝service 名，与 run.service 同词）——工具线
      // 据此回填 `refPaths` 并打 72h TTL（§2.6a）。engine 用 service 词是刻意的：sweeper 的
      // 白名单解析「run.service 优先、ref.engine 兜底」两头都指向同一条 service 登记。
      const voiceprintRefs = [];
      const pushRef = (p) => {
        const t = typeof p === 'string' ? p.trim() : '';
        if (!t) return;
        if (!voiceprintRefs.some((r) => r.path === t)) voiceprintRefs.push({ path: t, engine: SERVICE });
      };
      if (typeof params.reference_audio_path === 'string' && params.reference_audio_path.trim()) body.reference_audio_path = params.reference_audio_path.trim();
      if (typeof params.src_audio_path === 'string' && params.src_audio_path.trim()) body.src_audio_path = params.src_audio_path.trim();
      pushRef(params.reference_audio_path);
      pushRef(params.src_audio_path);
      if (!body.prompt && !body.lyrics) throw perr('BAD_SPEC', 'prompt 与 lyrics 至少给一个（不许空提示词出货）');
      return {
        kind: 'music',
        provider: provider.name,
        service: SERVICE,
        endpoint: `${baseUrl}/release_task`,
        recipe: { id: 'music-acestep-native', sha16: createHash('sha256').update(JSON.stringify(body)).digest('hex').slice(0, 16) },
        traceId: ctx?.runId ?? null,
        idemKey: opts.idemKey || `idem-${ctx?.runId || 'run'}`,
        modelId: sel.model,
        providerVersion: provider.version,
        body,
        voiceprintRefs,
        consentEvidenceRef: consent?.evidenceRef ?? null,
      };
    },

    /** 提交只拿 task_id —— 音频**不在这一步的返回体里**，谁在这里凑 bytes 谁就是在造产物。 */
    async submit(task, ctx) {
      if (!task?.endpoint) throw perr('BAD_SPEC', 'submit 需要 compile() 出来的 task');
      trace.submits++;
      trace.lastBody = task.body;
      const r = await guard(ctx, { url: '/release_task', method: 'POST', bodyJson: task.body });
      if (r.status >= 400) {
        if (r.status === 401 || r.status === 403) throw perr('AUTH', `POST /release_task 被拒（${r.status}）⇒ 鉴权/授权面没到位（服务配了 api_key 就得带 ai_token/Authorization）`);
        if (r.status === 429) throw perr('RATE_LIMIT', `POST /release_task 队列满（429：Server busy: queue is full）`, { retryAfterMs: Number(r.headers?.['retry-after'] || 5) * 1000 });
        if (r.status >= 500) throw perr(peerFaultCode(), `POST /release_task 对端 ${r.status}（对端自身出错，不是我方入参问题）`, { retryable: true });
        throw perr('BAD_SPEC', `POST /release_task 对端 ${r.status}（请求不被接受）`);
      }
      const data = r.json?.data ?? r.json ?? {};
      const taskId = data.task_id ?? data.taskId ?? null;
      if (!taskId) throw perr(peerContractCode(), 'POST /release_task 回了 200 但 data 里没有 task_id ⇒ 无法轮询取件，判对端契约不符（不猜 id、不凑产物）');
      if (r.json?.audio || Buffer.isBuffer(r.json?.audio_base64) || typeof data.audio_base64 === 'string' || data.wave) {
        // 真出现"提交即返音频"就当场炸：那说明我们对端的认识错了，静默收下会把二段式纪律糊掉
        throw perr(peerContractCode(), 'POST /release_task 竟然直出音频 ⇒ 与"二段式取件（query_result+v1/audio）"的对端契约不符，先核对路由再谈取件');
      }
      return {
        dispatch: 'queued',
        externalId: String(taskId),
        externalIdKind: 'task_id',
        estimate: { gpuMs: null, queueWaitMs: null }, // 对端没给 ⇒ 显示未知，不编数
        usage: null,
        evidenceBits: { host: 'acestep-native', externalId: String(taskId), providerVersion: provider.version, modelId: task.modelId ?? model, queuePosition: Number.isFinite(data.queue_position) ? data.queue_position : null, requestId: r.headers?.['x-request-id'] ?? String(taskId), echoTrace: r.headers?.['x-echo-trace'] ?? null },
      };
    },

    /**
     * 轮询 query_result：status 0=queued/running（有 progress_text 就带上，没有不猜百分比）、
     * 1=succeeded（解析 result 列表，提取音频引用与 metas）、2=failed。
     * 对端只回 status 码 ⇒ 状态映射按 server_utils.py:10 的 STATUS_MAP，不另造词表。
     */
    async poll(externalId, ctx) {
      if (!externalId) throw perr('BAD_SPEC', 'poll 需要 task_id');
      trace.polls++;
      const r = await guard(ctx, { url: '/query_result', method: 'POST', bodyJson: { task_id_list: [String(externalId)] } });
      if (r.status >= 400) {
        if (r.status >= 500) throw perr(peerFaultCode(), `POST /query_result 对端 ${r.status}`, { retryable: true });
        throw perr('BAD_SPEC', `POST /query_result 对端 ${r.status}`);
      }
      const list = Array.isArray(r.json?.data) ? r.json.data : [];
      const item = list.find((x) => String(x?.task_id) === String(externalId)) ?? list[0] ?? null;
      if (!item) return { state: 'running', percent: null, snapshot: { unknown: true }, note: `query_result 没回 ${externalId} 的条目 ⇒ 不猜状态（显示未知）` };
      const st = Number(item.status);
      if (st === QS_SUCCEEDED) {
        const items = parseResultPayload(item.result);
        const first = items[0] && typeof items[0] === 'object' ? items[0] : null;
        const ref = extractAudioRef(first);
        const metas = first?.metas && typeof first.metas === 'object' ? first.metas : {};
        return {
          state: 'succeeded',
          percent: 100,
          snapshot: {
            audioRef: ref, // {kind:'path'|'url', value} 或 null（null ⇒ artifacts 按 PEER_CONTRACT 拒）
            file: first?.file ?? null,
            durationSelfReported: Number.isFinite(Number(metas.duration)) ? Number(metas.duration) : null, // 对端自报，core 探针复算对账
            bpmSelfReported: Number.isFinite(Number(metas.bpm)) ? Number(metas.bpm) : null,
            genres: typeof metas.genres === 'string' ? metas.genres : null,
          },
          note: ref ? '任务成功；音频引用已提取（下载仍走 v1/audio 白名单通道）' : '任务成功但 result 里没有音频引用 ⇒ 按契约缺陷处理（不猜路径）',
        };
      }
      if (st === QS_FAILED) {
        return { state: 'failed', percent: null, snapshot: { failed: true }, note: typeof item.progress_text === 'string' ? item.progress_text : '对端报 failed（progress_text 没细因就不编）' };
      }
      // QS_QUEUED（0）或未知码：running，有 progress_text 就带上
      return {
        state: 'running',
        percent: null,
        snapshot: { unknown: st !== QS_QUEUED, rawStatus: item.status, progressText: typeof item.progress_text === 'string' ? item.progress_text : null },
        note: st === QS_QUEUED ? '排队/运行中（STATUS_MAP:0）' : `未知 status 码 ${item.status}（不猜，按 running+unknown 处理）`,
      };
    },

    /**
     * 二段式取件：产物只能从 `GET /v1/audio?path=` 拿（对端做 allowed-dir 白名单校验），
     * 字节由 worker 落 tempDir。file 路径以**当次 query_result** 为准（handle 里只存 externalId，
     * 不信任陈旧的快照）—— 对端是产物的唯一事实源。
     */
    async artifacts(handle, ctx) {
      const externalId = handle?.externalId ?? (typeof handle === 'string' ? handle : null);
      if (!externalId) throw perr('BAD_SPEC', 'artifacts 需要 externalId(task_id)：音频不在提交响应里');
      trace.artifacts++;
      // ① 当次轮询拿音频引用（不信任 handle 里的陈旧快照）
      const q = await guard(ctx, { url: '/query_result', method: 'POST', bodyJson: { task_id_list: [String(externalId)] } });
      if (q.status >= 400) throw perr(q.status >= 500 ? peerFaultCode() : 'BAD_SPEC', `artifacts 前 query_result 对端 ${q.status}`);
      const list = Array.isArray(q.json?.data) ? q.json.data : [];
      const item = list.find((x) => String(x?.task_id) === String(externalId)) ?? list[0] ?? null;
      const items = parseResultPayload(item?.result);
      const first = items[0] && typeof items[0] === 'object' ? items[0] : null;
      const ref = extractAudioRef(first);
      if (!ref) throw perr(peerContractCode(), `query_result 成功项里没有音频引用（file/first_audio_path 都缺）⇒ 不出卡（不猜路径、不拿"看起来像"的文件冒充产物）`);
      if (Number(item?.status) !== QS_SUCCEEDED) throw perr(peerContractCode(), `任务状态不是 succeeded（${item?.status}）却带了音频引用 ⇒ 对端契约自相矛盾，先核对再取件`);
      // ② 下载（对端白名单通道；越界 403 / 不存在 404 如实报）
      const http = requireHttp(ctx, 'music artifacts');
      const dlUrl = audioDownloadUrl(baseUrl, ref);
      const dl = await http.download({ url: dlUrl, maxBytes: maxAudioBytes, authRef: ctx?.authRef });
      if (!dl?.path) throw perr(peerContractCode(), 'GET /v1/audio 没落到 tempDir ⇒ 不出卡（宁可没有，也不拿"看起来像"的文件冒充产物）');
      const bytes = typeof ctx.readTemp === 'function' ? ctx.readTemp(dl.path) : null;
      if (bytes && bytes.length === 0) throw perr(peerContractCode(), '取回的音频是空字节 ⇒ 丢，不用占位文件冒充成片');
      const metas = first?.metas && typeof first.metas === 'object' ? first.metas : {};
      return [{
        bytesPath: dl.path,
        bytes: bytes ?? undefined,
        sha256: bytes ? `sha256:${createHash('sha256').update(bytes).digest('hex')}` : (dl.sha256 ?? null), // 本地复算，不抄自报值
        contentType: dl.contentType ?? mimeOf(ref.value),
        reported: {
          bytes: dl.bytes ?? (bytes ? bytes.length : null),
          dims: null, // 音频无宽高 ⇒ null（不编）
          duration: Number.isFinite(Number(metas.duration)) ? Number(metas.duration) : null, // 对端自报值；core 探针复算对账，这里只透传
        },
        lineage: (() => { const s = pickModel(ctx, model, modelSha); return { provider: PROVIDER_NAME, service: SERVICE, recipe: 'music-acestep-native', recipeSha16: null, model: s.model, modelSha: s.modelSha, seed: null, params: {}, providerVersion: provider.version }; })(),
        evidenceBits: (() => { const s = pickModel(ctx, model, modelSha); return { host: 'acestep-native', externalId: String(externalId), providerVersion: provider.version, modelId: s.model, modelShaSource: s.modelShaSource, requestId: String(externalId), echoTrace: handle?.evidenceBits?.echoTrace ?? null, audioPathSource: ref.kind }; })(),
      }];
    },

    /**
     * M2-03 音频自评面：对一段音频产物做量化自评（时长/响度/静音段/节拍）→ 触发一次 reroll 的信号。
     * 这是**本地计算**（不起服务、不出网）；ffmpeg/ffprobe 路径**只从配置取**（opts.ffmpeg.path /
     * opts.ffmpeg.probePath，与 transcodeState 同一取值口），没配 ⇒ 对应指标诚实 null + unverified（纪律 3）。
     * input：{bytes:Buffer} | {bytesPath} | {url}（经 ctx.http.download 落 tempDir，与 artifacts 同通道）| 裸 Buffer。
     * 可选 expectedDurationSec（对端 metas.duration 自报值）用于时长对账；超容差 ⇒ reroll 理由。
     * 返回 { ok, metrics:{durationSec,loudnessLufs,silenceRatio,beat}, verdict:'pass'|'reroll', reasons, unverified }。
     */
    async evaluate(input, ctx) {
      trace.evals++;
      let source = {};
      if (Buffer.isBuffer(input)) source = { bytes: input };
      else if (typeof input === 'string' && input.trim()) source = { bytesPath: input.trim() };
      else if (input && typeof input === 'object') {
        source = {
          bytes: Buffer.isBuffer(input.bytes) ? input.bytes : undefined,
          bytesPath: typeof input.bytesPath === 'string' && input.bytesPath.trim() ? input.bytesPath.trim() : undefined,
          url: typeof input.url === 'string' && input.url.trim() ? input.url.trim() : undefined,
        };
      }
      if (!source.bytes && !source.bytesPath && !source.url) {
        throw perr('BAD_SPEC', 'evaluate 需要 {bytes}/{bytesPath}/{url} 之一（或裸 Buffer/路径串）—— 不猜音频在哪');
      }
      // url 形态：走与 artifacts 同一个 ctx.http.download 面（白名单/落 tempDir 的纪律不另开一份）
      if (source.url && !source.bytes && !source.bytesPath) {
        const http = requireHttp(ctx, 'music evaluate');
        const dl = await http.download({ url: source.url, maxBytes: maxAudioBytes, authRef: ctx?.authRef });
        if (!dl?.path) throw perr(peerContractCode(), 'evaluate 的 url 下载没落到 tempDir ⇒ 没有产物可评（不拿"看起来像"的文件冒充）');
        source = { bytesPath: dl.path, bytes: typeof ctx.readTemp === 'function' ? ctx.readTemp(dl.path) : undefined };
      }
      const rawExpected = input && typeof input === 'object' ? (input.expectedDurationSec ?? input.expected_duration_sec) : null;
      const expectedDurationSec = Number.isFinite(Number(rawExpected)) && Number(rawExpected) > 0 ? Number(rawExpected) : null;
      const thresholds = { ...DEFAULT_EVAL_THRESHOLDS, ...(opts.eval?.thresholds && typeof opts.eval.thresholds === 'object' ? opts.eval.thresholds : {}) };
      return evaluateAudio(source, {
        ffmpegPath: opts.ffmpeg?.path ?? null,
        probePath: opts.ffmpeg?.probePath ?? null,
        expectedDurationSec,
        thresholds,
      });
    },

    /**
     * 声纹参考（原生 API 形状）：参考音频经 release_task 的 reference_audio_path/src_audio_path
     * 字段承载，consent 门在 compile（纯翻译期）把守。本方法保留为**显式入口**：调用方想单独
     * 校验授权时走这里；未 consent ⇒ CONSENT_MISSING 且零次请求（与旧 /ref 同一条纪律）。
     */
    async addReference(ref, ctx) {
      const params = { reference_audio_path: ref?.ref ?? ref?.url ?? ref?.assetId ?? null };
      if (!params.reference_audio_path) throw perr('BAD_SPEC', 'addReference 需要 ref/url/assetId 之一（不猜参考音频在哪）');
      const consent = assertVoiceprintConsent(ctx, opts, params); // 未 consent 在这里抛（零次请求）
      return { applied: false, consentEvidenceRef: consent.evidenceRef, note: '原生 API 的声纹参考经 release_task 字段承载（无独立 /ref 路由）；授权已核验，实际提交走 compile→submit，参考音频路径随任务下发' };
    },

    /** 卸载模型：走 deny 表。默认（无审批 / observationOnly）永不发出请求。 */
    async unload(ctx) {
      await guard(ctx, { url: '/unload', method: 'POST', bodyJson: {} }); // guard 里拒；能走到这里说明审批齐了
      return { applied: true, note: `已按「${APPROVAL_FOR_DENIED}」审批发出卸载请求` };
    },

    /** 能力清单：只报配置的那个 model；权重 sha256 未复算 ⇒ shaUnknown 显式 true，不编指纹。 */
    models: {
      async list() {
        return [{ id: model, kind: 'music', provider: PROVIDER_NAME, sha256: null, shaUnknown: true, transcode: transcode.mp3 }];
      },
    },

    __trace: trace,
  };
  return provider;
}

// 加载器契约别名（src/index.mjs 的白名单加载只认 createProvider/createCloudProvider/default）。
// 真工厂是 createMusicProvider；baseUrl 必须经白名单条目的 opts 传入（无默认值，缺了响亮拒）。
export { createMusicProvider as createProvider };