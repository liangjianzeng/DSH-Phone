// 观测口径：状态端点回读优先（§2.2 定稿 · M0-15）
// ────────────────────────────────────────────────────────────────────────────
// 「观测优先 `/api/jobs` 口径」是 §2.2 对 ComfyUI 侧那条**定稿**：轮询面走 `/api/jobs`
// （job_id == prompt_id、含 `cancelled` 终态），而不是旧的 `/queue` + `/history` 两跳；
// `/ws` 断线降级才用 `poll({channel:'poll'})`，**单通道由我们自己算 `gpuMs`**。
//
// 这里是可复用的**纯函数**（不碰 net、不碰 fs）：给一份 `/api/jobs` 载荷 + externalId，
// 归一出 `Progress` + usage；ComfyUI provider（Lane B/C）直接复用，避免两边各写一份口径。
// 形态真值来自 `test-fixtures/fake-comfyui/real.api_jobs.json`（GeekPro 实测），两种时间戳
// 口径（`execution_start_time`/`execution_end_time` 毫秒 与 `created`/`completed` 秒）都吃。
//
// ⚠️ 边界如实写：本函数只做过**夹具对账**，没有在真 ComfyUI 上跑过（B1 未解除）；
//    分页 `has_more` 的续页由调用方驱动，这里不猜。
'use strict';

const TERMINAL_OK = ['success', 'completed', 'complete', 'succeeded'];
const TERMINAL_FAIL = ['failed', 'error'];
const TERMINAL_CANCEL = ['cancelled', 'canceled'];
const QUEUED = ['pending', 'queued', 'in_queue', 'waiting'];

function ms(v, { seconds = false } = {}) {
  if (!Number.isFinite(v)) return null;
  return seconds ? Math.round(v * 1000) : Math.round(v);
}

/**
 * 从 `/api/jobs` 载荷里读一个作业的可观测面。
 * @param {any} payload `/api/jobs` 的响应体（`{jobs:[...], offset, limit, total, has_more}`）
 * @param {{externalId?:string, now?:number}} [opts]
 * @returns {{found:boolean, state:string|null, percent:number|null, node:string|null,
 *            gpuMs:number|null, queueWaitMs:number|null, outputs:any[]|null, error:object|null,
 *            pagination:object|null, source:Record<string,'measured'|'reported'>, raw:any}}
 */
export function observeJobs(payload, opts = {}) {
  const jobs = Array.isArray(payload?.jobs) ? payload.jobs : Array.isArray(payload) ? payload : [];
  const externalId = opts.externalId != null ? String(opts.externalId) : null;
  const job = externalId == null
    ? jobs[0]
    : jobs.find((j) => [j?.job_id, j?.prompt_id, j?.id, j?.request_id].filter(Boolean).map(String).includes(externalId)) || null;
  const pagination = payload && !Array.isArray(payload) && (payload.total != null || payload.has_more != null)
    ? { offset: payload.offset ?? 0, limit: payload.limit ?? jobs.length, total: payload.total ?? jobs.length, hasMore: !!payload.has_more }
    : null;
  if (!job) {
    // 查不到就是查不到：**不猜进度**、不落终态，交回调用方决定要不要按"未知态"reconcile
    return { found: false, state: null, percent: null, node: null, gpuMs: null, queueWaitMs: null, outputs: null, error: null, pagination, source: {}, raw: null };
  }
  const status = String(job.status || job.state || job.phase || '').toLowerCase() || null;
  let state = null;
  if (TERMINAL_OK.includes(status)) state = 'succeeded';
  else if (TERMINAL_FAIL.includes(status)) state = 'failed';
  else if (TERMINAL_CANCEL.includes(status)) state = 'cancelled';
  else if (QUEUED.includes(status)) state = 'queued';
  else if (status) state = 'running';

  // gpuMs：优先 execution_*_time（毫秒），退到 created/completed（秒）。两端都有才算实测。
  const startMs = ms(job.execution_start_time) ?? ms(job.created, { seconds: true });
  const endMs = ms(job.execution_end_time) ?? ms(job.completed, { seconds: true });
  let gpuMs = null;
  if (startMs != null && endMs != null && endMs >= startMs) gpuMs = endMs - startMs;
  let queueWaitMs = null;
  if (startMs != null && ms(job.created, { seconds: true }) != null && state === 'queued') {
    const now = Number(opts.now ?? Date.now());
    queueWaitMs = Math.max(0, now - ms(job.created, { seconds: true }));
  }
  const outputs = Array.isArray(job.outputs)
    ? job.outputs.map((o) => o?.preview_output ?? o).filter(Boolean)
    : job.preview_output
      ? [job.preview_output]
      : null;
  const err = job.execution_error
    ? {
      node: job.execution_error.node_id ?? job.execution_error.node ?? null,
      nodeType: job.execution_error.node_type ?? null,
      exceptionType: job.execution_error.exception_type ?? null,
      message: redact(String(job.execution_error.exception_message ?? '')),
    }
    : null;
  return {
    found: true,
    state,
    // percent：`/api/jobs` 里没有百分比这一说 —— 明确 null，**不许用 0 冒充"没进度"**
    percent: Number.isFinite(job.percent) ? Math.round(job.percent) : Number.isFinite(job.progress) ? Math.round(job.progress <= 1 ? job.progress * 100 : job.progress) : null,
    node: job.node ?? job.execution_error?.node_id ?? null,
    gpuMs,
    queueWaitMs,
    outputs,
    error: err,
    pagination,
    source: {
      gpuMs: gpuMs != null ? 'measured' : null,
      queueWaitMs: queueWaitMs != null ? 'measured' : null,
    },
    raw: job,
  };
}

/** 观测面的兜底脱敏：路径与 token 形态的字样不进日志。 */
function redact(text) {
  return String(text || '')
    .replace(/(token|key|secret|authorization)\s*[=:]\s*\S+/gi, '$1=***')
    .replace(/\/(?:home|Users|root)\/[^\s'"]+/g, '<path>')
    .slice(0, 400);
}

/** 云侧的同一口径（§2.2 fal/Replicate 形态）：状态词表归一 + 终态判定。 */
export function observeCloudJob(job) {
  const status = String(job?.status || '').toLowerCase() || null;
  const state = TERMINAL_OK.includes(status) ? 'succeeded'
    : TERMINAL_FAIL.includes(status) ? 'failed'
      : TERMINAL_CANCEL.includes(status) ? 'cancelled'
        : QUEUED.includes(status) ? 'queued'
          : status ? 'running' : null;
  return { state, percent: Number.isFinite(job?.percent) ? Math.round(job.percent) : null, raw: job ?? null };
}
