// ComfyUI 观测面解析（M1 · §12.3「观测面选型判据」）
// ────────────────────────────────────────────────────────────────────────────
// **主观测面是 `/api/jobs`**，理由不是名字里有 queue，而是它同时满足三条（真机取证
// `docs/attest/gen-geekpro-2026-12-03.json` 的 `apiContract.jobs`）：
//   ① 一列贯穿 排队／运行／历史（不靠"躺在哪个数组里"推状态）；
//   ② 有**服务端自己的 ms 时间戳**（`create_time` / `execution_start_time` / `execution_end_time`）
//      ⇒ `gpuMs` 是**实测**（`measured`），不是客户端自测的 `reported`；
//   ③ 有产物指针（`preview_output`）+ 机器可读错误（`execution_error`）。
//
// ⇒ `/queue` 只作 **debug 对照**（无 status、无时间戳、无产物指针、无分页，还把整张图回显一遍），
//   **不进账本、不参与计量**；`/history` 只用来取逐节点产物与 **`execution_cached`**
//   （真生成 vs 缓存回放的唯一区分信号，§3.10）。
//
// 形状兼容说明（**不是**发明第三种形状）：本模块同时吃
//   · 真机形状：`{jobs:[{id,prompt_id,status,priority,create_time,execution_start_time,execution_end_time,
//                    outputs_count,previewable_outputs_count,preview_output,execution_error}],pagination}`
//     —— 字段表来自 attest `apiContract.jobs.fields`，status 词表 `in_progress|completed|failed`；
//   · 仓库夹具形状：`test-fixtures/fake-comfyui/real.api_jobs.json` 的
//     `{jobs:[{job_id,prompt_id,status:'success',created,completed}]}`（简化版，无 preview/error）。
// 两形的差异在本文件里显式列出来，判据与 provider 都只调这里的函数。
'use strict';

/** attest `apiContract.jobs.statusVocabulary` —— 真机词表，别处不许再各写一份。 */
import { peerFaultCode } from '../common.mjs'; // 对端自错 / 引擎报了个我们认不出的失败 ⇒ 查表取词

export const JOB_STATUS_VOCAB = Object.freeze(['in_progress', 'completed', 'failed']);
/** 夹具形状里出现过的额外值（`success` 等），单独列出以便机判"我们没在猜"。 */
export const JOB_STATUS_ALIASES = Object.freeze({ success: 'completed', error: 'failed', cancelled: 'failed', pending: 'in_progress', running: 'in_progress' });

/**
 * **产物写出节点**：这些节点在缓存回放时**照样执行**（它就是把已算好的 latent 重新存一遍），
 * 所以"全部应执行节点 ⊆ execution_cached"的判据必须把它们排除掉 ——
 * 否则 attest 里那次同 seed 重存（`cachedNodes = 1..7`，KSampler 全中，唯独 `8/SaveImage` 不在）
 * 会被判成"真生成"，正是 §3.10 要堵的那个洞。
 */
export const OUTPUT_ONLY_CLASSES = Object.freeze([
  'SaveImage', 'PreviewImage', 'SaveAnimatedWEBP', 'SaveAnimatedPNG', 'SaveVideo', 'VHS_VideoCombine', 'SaveAudio',
]);

/** 从图里挑出"只是把结果写出去"的节点 id（判缓存回放时排除）。 */
export function outputOnlyNodeIds(graph) {
  const out = [];
  for (const [id, node] of Object.entries(graph || {})) {
    if (OUTPUT_ONLY_CLASSES.includes(node?.class_type)) out.push(String(id));
  }
  return out;
}

/** `exception_type/message` 里指向「权重/维度不匹配」的签名 —— attest `failures[]` 两次真例。 */
const RECIPE_DRIFT_SIGNATURES = Object.freeze([
  /size mismatch for/i, // VAE：diffusers 4 通道 AutoencodingEngine 装不进 ComfyUI Qwen-Image VAE
  /normalized_shape=\[/i, // TE 维度：3584 vs 4096（KSampler 处炸，白烧 50.7 s GPU）
  /expected input with shape/i,
  /expected tensor of shape/i,
  /Error(s?) in loading state_dict/i,
  /not loadable as/i,
  /shape mismatch/i,
]);

/** 指向"节点/类不存在"的签名（`NODE_MISSING`，与 RECIPE_DRIFT 分开）。 */
const NODE_MISSING_SIGNATURES = Object.freeze([
  /prompt has no class_type/i,
  /invalid node type/i,
  /there is no class/i,
  /module .* has no object/i,
  /ImportError|ModuleNotFoundError/i,
]);

/** OOM 签名 —— 只用于"确实是资源问题"时，**不许**拿维度错当 OOM（attest 纪律）。 */
const OOM_SIGNATURES = Object.freeze([/out of memory/i, /CUDA out of memory/i, /DefaultCPUAllocator/i, /torch\.OutOfMemoryError/i]);

/** 取 `execution_error` 的可读文本（`exception_type` 优先，message 兜底）。 */
export function errorText(executionError) {
  if (!executionError) return '';
  const t = [executionError.exception_type, executionError.exception_message, executionError.message]
    .filter((x) => typeof x === 'string' && x.length).join(': ');
  return t || (typeof executionError === 'string' ? executionError : '');
}

/**
 * 把 `/api/jobs` 的一条 job 归一化。**不猜**：认不出的字段一律 `null`，
 * 时间戳非有限数也 `null`（下游 `NaN` 会让超时预算静默失效，见 provider 的 budget 收口）。
 * @param {Object} job
 * @param {{externalId?:string}} [want]
 */
export function normalizeJob(job, want = {}) {
  if (!job || typeof job !== 'object') return null;
  const id = job.id ?? job.prompt_id ?? job.job_id ?? null;
  if (want.externalId && id !== want.externalId) return null;
  const rawStatus = typeof job.status === 'string' ? job.status : null;
  const status = rawStatus && JOB_STATUS_VOCAB.includes(rawStatus)
    ? rawStatus
    : (JOB_STATUS_ALIASES[rawStatus ?? ''] ?? null);
  const created = numOr(job.create_time ?? job.created);
  const start = numOr(job.execution_start_time);
  const end = numOr(job.execution_end_time);
  const err = job.execution_error && (typeof job.execution_error === 'object' || typeof job.execution_error === 'string') ? job.execution_error : null;
  return {
    externalId: id,
    rawStatus,
    status,
    unknownStatus: rawStatus !== null && status === null ? rawStatus : null,
    priority: numOr(job.priority),
    createTimeMs: created,
    execStartMs: start,
    execEndMs: end,
    outputsCount: numOr(job.outputs_count),
    previewableCount: numOr(job.previewable_outputs_count),
    preview: normalizePreview(job.preview_output),
    executionError: err,
    errorText: errorText(err),
    raw: job,
  };
}

function numOr(v) {
  if (v === null || v === undefined) return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

/** `preview_output{filename,subfolder,type,metadata{kind,width,height},nodeId,mediaType}`。 */
export function normalizePreview(p) {
  if (!p || typeof p !== 'object') return null;
  if (typeof p.filename !== 'string' || !p.filename) return null;
  return {
    filename: p.filename,
    subfolder: typeof p.subfolder === 'string' ? p.subfolder : '',
    type: typeof p.type === 'string' ? p.type : 'output',
    kind: p.metadata?.kind ?? null,
    width: numOr(p.metadata?.width),
    height: numOr(p.metadata?.height),
    mediaType: p.mediaType ?? null,
    nodeId: p.nodeId ?? null,
  };
}

/**
 * 由**服务端自己的**时间戳算 GPU 时长与排队等待（§12.3 判据 ②）。
 * 缺任一戳 → `null`，**不写 0**（`0` 只有 `measured` 才合法，账本会 `PLACEHOLDER_ZERO` 拒）。
 * @param {ReturnType<typeof normalizeJob>} job
 */
export function deriveTiming(job) {
  if (!job) return { gpuMs: null, queueWaitMs: null, wallMs: null, gpuMsSource: null };
  const gpu = job.execStartMs != null && job.execEndMs != null ? job.execEndMs - job.execStartMs : null;
  const wait = job.createTimeMs != null && job.execStartMs != null ? job.execStartMs - job.createTimeMs : null;
  const good = (v) => (v != null && Number.isFinite(v) && v >= 0 ? v : null);
  const gpuMs = good(gpu);
  return {
    gpuMs,
    queueWaitMs: good(wait),
    wallMs: null, // 客户端墙钟由 provider 自己记，且不冒充 measured
    gpuMsSource: gpuMs != null ? 'measured' : null, // 来自服务端时间戳 ⇒ 实测
  };
}

/**
 * `/history/<prompt_id>` 里"真生成 vs 缓存回放"的判据素材（§3.10）。
 * `execution_cached` 列出被缓存跳过的节点 id —— **唯一**能区分二者的信号：
 * `status_str=success`、有 `outputs.images`、有产物字节，全都区分不了。
 * @param {Object} history 单个 prompt 的 history 值（`{outputs,status,meta}`）
 * @param {{graphNodeIds?:string[]}} [want] 本次提交图里**应执行**的节点集合
 */
export function parseHistory(history, want = {}) {
  const exclude = new Set((want.excludeNodeIds || []).map(String));
  const status = history?.status ?? null;
  const messages = Array.isArray(status?.messages) ? status.messages : [];
  const cached = new Set();
  const executed = new Set();
  for (const m of messages) {
    const name = Array.isArray(m) ? m[0] : (typeof m === 'string' ? m : null);
    const payload = Array.isArray(m) ? m[1] : null;
    if (name === 'execution_cached') {
      const nodes = Array.isArray(payload?.nodes) ? payload.nodes : (Array.isArray(payload) ? payload : []);
      for (const n of nodes) cached.add(String(n));
    } else if (name === 'execution_start' || name === 'executing' || name === 'execution_success' || name === 'execution_error') {
      // 这些事件带的是"正在执行/已结束"的节点，收集起来用于"全部命中缓存"的对照集
      const n = payload?.node ?? payload?.node_id;
      if (n != null && String(n) !== 'null' && String(n) !== '') executed.add(String(n));
    }
  }
  const nodeOutputs = history?.outputs && typeof history.outputs === 'object' ? history.outputs : {};
  const outputNodeIds = Object.keys(nodeOutputs);
  const images = [];
  for (const [nodeId, o] of Object.entries(nodeOutputs)) {
    for (const img of Array.isArray(o?.images) ? o.images : []) {
      if (typeof img?.filename === 'string') {
        images.push({
          nodeId,
          filename: img.filename,
          subfolder: typeof img.subfolder === 'string' ? img.subfolder : '',
          type: typeof img.type === 'string' ? img.type : 'output',
        });
      }
    }
  }
  const metaCached = metaCachedNodes(history?.meta);
  for (const n of metaCached) cached.add(n);
  const base = want.graphNodeIds && want.graphNodeIds.length ? want.graphNodeIds.map(String) : Array.from(new Set([...outputNodeIds, ...executed, ...cached]));
  // 排除产物写出节点（见 OUTPUT_ONLY_CLASSES 的注释）：它们必然执行，不该参与"全覆盖"判定
  const consider = base.filter((n) => !exclude.has(n));
  const allCached = consider.length > 0 && consider.every((n) => cached.has(n));
  return {
    statusStr: typeof status?.status_str === 'string' ? status.status_str : null,
    completed: status?.completed === true,
    cachedNodes: Array.from(cached).sort(),
    executedNodes: Array.from(executed).sort(),
    consideredNodes: consider.slice(),
    cacheReplay: allCached, // ← 全部应执行节点 ⊆ execution_cached ⇒ 重存，不是生成
    images,
    errorFromHistory: messagesToError(messages),
  };
}

function metaCachedNodes(meta) {
  const out = [];
  for (const [nodeId, m] of Object.entries(meta && typeof meta === 'object' ? meta : {})) {
    // 某些版本把逐节点信息放在 meta[nodeId].node_id / .cached 上；只在明确标记时收
    if (m && typeof m === 'object' && (m.cached === true || m.execution_cached === true)) out.push(String(nodeId));
  }
  return out;
}

function messagesToError(messages) {
  for (const m of messages) {
    const name = Array.isArray(m) ? m[0] : null;
    if (name !== 'execution_error') continue;
    const p = m[1] || {};
    return {
      nodeId: p.node_id ?? null,
      nodeType: p.node_type ?? null,
      exceptionType: p.exception_type ?? null,
      exceptionMessage: p.exception_message ?? p.exception_msg ?? null,
      traceback: Array.isArray(p.traceback) ? p.traceback : null,
    };
  }
  return null;
}

/**
 * 失败归因（**第一手依据是节点的 exception，不是资源数** —— §3.9 纪律 4 的诊断结论）。
 * 词表只用共享码（`RECIPE_DRIFT` / `NODE_MISSING` / `OOM` / `TIMEOUT` / `PEER_FAULT`——对端自错那个必须查表取，
 * 不自造新词。
 * @param {{executionError?:any, errorText?:string, historyError?:any}} src
 */
export function classifyFailure(src = {}) {
  const err = src.executionError || src.historyError || null;
  const text = [errorText(src.executionError), errorText(src.historyError), err?.exceptionType, err?.exceptionMessage]
    .filter((x) => typeof x === 'string' && x.length).join(' | ');
  const hit = (list) => list.some((re) => re.test(text));
  const node = err?.node_id ?? err?.nodeId ?? null;
  const nodeType = err?.node_type ?? err?.nodeType ?? null;
  if (!text) return { code: peerFaultCode(), text: '', node, nodeType, nextAction: '服务端没给机器可读错误：查 /history 的 status.messages 与 ComfyUI 控制台，别按资源问题猜下一步。' };
  if (hit(OOM_SIGNATURES)) {
    return { code: 'OOM', text, node, nodeType, nextAction: '显存不足：降分辨率/降 batch，或先看 media_service{action:"list"} 里空闲显存更高的机器。' };
  }
  if (hit(NODE_MISSING_SIGNATURES)) {
    return { code: 'NODE_MISSING', text, node, nodeType, nextAction: `缺节点${nodeType ? `（${nodeType}）` : ''}：按配方 requires.nodes.custom 装/回滚对应自定义节点包并重启 ComfyUI（插件只报不装）。` };
  }
  if (hit(RECIPE_DRIFT_SIGNATURES)) {
    return {
      code: 'RECIPE_DRIFT',
      text,
      node,
      nodeType,
      nextAction: `权重/配方与图不匹配（节点 ${node ?? '?'}/${nodeType ?? '?'}）：这是**配方漂移**，不是显存问题 —— 降分辨率不会修好它。`
        + '下一步：按 attest 的修法换成对应权重（VAE 用 qwen_image_2.1_vae_bf16_comfyorg.safetensors；'
        + '文本编码器用 qwen3vl_8b_int8_convrot.safetensors + type=qwen_image），或换回 attest 记录的 ComfyUI commit。'
        + '注意 /object_info 的 combo 里「能选到」不等于「能装进」。',
    };
  }
  return { code: peerFaultCode(), text, node, nodeType, nextAction: `运行期失败（${node ?? '?'}/${nodeType ?? '?'}）：把 exception 原文留下再判，别按资源问题给下一步。` };
}

/** 取消用的能力探测：`/api/jobs/{id}/cancel` 在 attest 真机上是 **404** ⇒ 必须有回落路径。 */
export function cancelCapability({ apiJobsCancelStatus, hasInterrupt, hasQueueDelete } = {}) {
  return {
    apiJobsCancel: apiJobsCancelStatus === 200,
    interrupt: !!hasInterrupt,
    queueDelete: !!hasQueueDelete,
    // attest 实测：`/api/jobs/1/cancel` 在该版本 404（`routes` 表）⇒ 老版本自动降级并上报能力位
    degraded: apiJobsCancelStatus !== 200,
    note: apiJobsCancelStatus === 200 ? '用 /api/jobs/{id}/cancel' : '无 /api/jobs cancel ⇒ 回落 /interrupt（运行项，无归属字段 ⇒ preempt，需 interrupt-engine 审批）+ /queue delete（排队项，需 queue-delete 审批）',
  };
}

/**
 * `/queue` 的**位置 5 元组**解包（仅 debug 对照用，**不进账本**）。
 * 形状：`[number, prompt_id, <full workflow dict>, {client_id, create_time}, [output_node_ids]]`
 */
export function parseQueueItem(item) {
  if (!Array.isArray(item)) return null;
  const [number, promptId, , extra, outputNodes] = item;
  return {
    number: Number.isInteger(number) ? number : null,
    promptId: typeof promptId === 'string' ? promptId : null,
    createTimeMs: numOr(extra?.create_time),
    clientId: typeof extra?.client_id === 'string' ? extra.client_id : null,
    outputNodes: Array.isArray(outputNodes) ? outputNodes.map(String) : [],
    debugOnly: true,
  };
}
