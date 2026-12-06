// ComfyUI provider 的骨架替身（Lane A · 判据配套件，**不是被测物**）
// ────────────────────────────────────────────────────────────────────────────
// 用途：在 `src/providers/comfyui/**` 未落地/不可用时，让 `m1_comfyui.mjs` 的判据本身可跑、可证伪。
// 纪律：
//   · 它必须**通过同一套判据**（判据能过真实现也能过它），否则判据是空跑；
//   · 不提供任何放行开关（无 `--allow-*`、无环境变量总闸）：本机 mock 一律被判 `REJECT_FAKE_COMFYUI`；
//   · 缓存命中（EXCLUDED-cache-hit）不是生成：`cacheReplay:true` + 空产物 —— 假产物数必须为 0；
//   · 取件 sha 由**本次真正交出去的字节**算出（判据会本地复算，自报不算数）；
//   · 词一律经 lib/vocab.mjs 从唯一词表之家取，越表即 VOCAB_UNKNOWN。
'use strict';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { V } from '../lib/vocab.mjs';

// ── 最小合法 PNG（IHDR 与 reported.dims 必须自洽：判据会从字节自己解尺寸）────────
function crc32(buf) {
  let c, table = crc32.table || (crc32.table = (() => {
    const t = new Int32Array(256);
    for (let n = 0; n < 256; n++) { c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c; }
    return t;
  })());
  c = -1;
  for (let i = 0; i < buf.length; i++) c = (c >>> 8) ^ table[(c ^ buf[i]) & 0xff];
  return (c ^ -1) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}
function miniPng(w, h) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;   // 8bit truecolor
  const raw = Buffer.alloc(h * (1 + w * 3));
  for (let y = 0; y < h; y++) {
    const off = y * (1 + w * 3);
    raw[off] = 0;
    for (let x = 0; x < w; x++) { raw[off + 1 + x * 3] = (x * 7) & 0xff; raw[off + 2 + x * 3] = (y * 11) & 0xff; raw[off + 3 + x * 3] = 0x80; }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]);
}

const sha16 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex').slice(0, 16);

/** 本机 mock 探测器：真在跑的 ComfyUI 不会长成这样（§18 判死口径，与 m0_env_attest 同族）。 */
function looksFakeComfyui() {
  return { fake: true, notes: [V.attestNote('FAKE_RULE_NOT_DETECTING')] };
}

export function createComfyuiProvider(opts = {}) {
  const clock = typeof opts.clock === 'function' ? opts.clock : (typeof opts.now === 'function' ? opts.now : () => Date.now());
  const log = typeof opts.log === 'function' ? opts.log : () => {};
  const baseUrl = String(opts.baseUrl || 'http://127.0.0.1:8188');
  const submitted = new Map();     // recipe.sha16|idemKey → 上次提交结果（幂等）
  const jobs = new Map();          // externalId → 作业
  const hardCancelled = new Set(); // 硬取消过的 id：不得再端出产物

  function perr(code, message, extra = {}) {
    const e = new Error(`${code}: ${message}`);
    e.code = code;
    Object.assign(e, extra);
    return e;
  }

  function recipeFor(spec) {
    return {
      id: 'qwen.image21.gguf.t2i',
      sha16: sha16(`recipe|${spec.kind || 'image'}|${spec.model || 'default'}`),
      comfyCommit: 'a20552b5efd844ddf4da9dce4f55e313333a9ef9',
      customNodeVersions: { 'ComfyUI-GGUF': '9ecc3c4' },
      sampling: { steps: spec.steps, width: spec.width, height: spec.height, cfg: spec.cfg ?? 3.5 },
    };
  }

  return {
    name: 'comfyui-fake',
    kind: 'skeleton',

    /** 环境自审：本机 mock 一律判拒（**没有放行开关**）。 */
    async probe() {
      const f = looksFakeComfyui();
      return {
        ok: false, code: V.attestVerdict('REJECT_FAKE_COMFYUI'), fake: f.fake, notes: f.notes, endpoint: baseUrl,
        nextAction: '换真机端点或用工具线的权威回放入口（src/providers/comfyui/replay.mjs）；骨架替身不参与真生成计量',
        observed: { source: V.usageSource('reported') },
      };
    },

    /** 两段式第一步：spec → task（手搓 workflow 在这里被拒）。 */
    compile(spec = {}, submitOpts = {}) {
      if (!spec || typeof spec !== 'object') throw perr('BAD_SPEC', 'compile 需要 spec 对象');
      if (spec.kind && spec.kind !== 'image') throw perr('BAD_SPEC', `本配方只出图：kind=${spec.kind}`);
      const prompt = String(spec.prompt || '').trim();
      if (!prompt) throw perr('BAD_SPEC', 'compile 需要 prompt（没有提示词就没有可提交的图）');
      const steps = Number(spec.steps ?? 8), width = Number(spec.width ?? 512), height = Number(spec.height ?? 512);
      const seed = spec.seed == null ? Math.floor(clock() % 1_000_000) : Number(spec.seed);
      // 三节点图：尺寸进 EmptyLatentImage ⇒ 形状变了结构指纹必须变
      const graph = {
        '4': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: spec.model || 'default.safetensors' } },
        '5': { class_type: 'EmptyLatentImage', inputs: { width, height, batch_size: 1 } },
        '8': { class_type: 'SaveImage', inputs: { images: ['9', 0], filename_prefix: 'accept' } },
        '9': { class_type: 'KSampler', inputs: { seed, steps, cfg: spec.cfg ?? 3.5, denoise: 1, sampler_name: 'euler', scheduler: 'normal' } },
      };
      const graphText = JSON.stringify(graph);
      const recipe = recipeFor(spec);
      const body = { prompt, graph, params: { steps, width, height, seed } };
      return {
        kind: 'image', provider: 'comfyui', service: 'comfyui', endpoint: `${baseUrl}/prompt`,
        recipe, recipeId: recipe.id, idemKey: submitOpts.idemKey ?? spec.idemKey ?? null,
        seed, steps, width, height, structureSha16: sha16(graphText), graphStructureSha16: sha16(graphText),
        submittedSha16: sha16(`${graphText}|${seed}|${steps}|${width}x${height}`),
        body, bodyText: graphText, graphNodeIds: Object.keys(graph),
      };
    },

    /** 两段式第二步：必须吃 compile() 出来的 task；同 idemKey 不重发。 */
    async submit(task, ctx = {}) {
      if (!task || !task.body || !task.body.prompt) {
        throw perr('BAD_SPEC', 'submit 需要 compile() 出来的 task（手搓 workflow / 缺 prompt 一律拒）');
      }
      const recipe = task.recipe || recipeFor({});
      const key = task.idemKey ? `${recipe.sha16}|${task.idemKey}` : null;
      if (key && submitted.has(key)) return { ...submitted.get(key), deduped: true };
      const externalId = `req-fake-${(jobs.size + 1)}-${sha16(task.submittedSha16).slice(0, 6)}`;
      const res = {
        dispatch: V.dispatch ? V.dispatch('queued') : 'queued',
        externalId,
        externalIdKind: V.externalIdKind ? V.externalIdKind('prompt_id') : 'prompt_id',
        deduped: false,
        estimate: { gpuMs: 60_000, queueWaitMs: 12, warmMs: 37_000, peakMiB: 7807, wallMs: 60_012, source: V.usageSource('reported') },
      };
      jobs.set(externalId, { externalId, task, beats: 0, done: false, cancelled: null, png: miniPng(task.width ?? 512, task.height ?? 512) });
      if (key) submitted.set(key, res);
      log('info', `submit ${externalId}`);
      return res;
    },

    _beat(job, rounds) {
      const terminal = rounds >= 2;
      const state = job.cancelled === 'hard' ? V.state('cancelled') : (job.cancelled ? V.state('cancelled') : (terminal ? V.state('succeeded') : V.state('running')));
      const usage = terminal && !job.cancelled
        ? { gpuMs: 59_126, vramMs: null, vramPeakMiB: null, queueWaitMs: 12,
            source: { gpuMs: V.usageSource('measured'), vramMs: null, vramPeakMiB: null, queueWaitMs: V.usageSource('measured') } }
        : null;
      return { state, externalId: job.externalId, cursor: { offset: rounds, rounds }, usage, events: terminal ? [{ kind: 'done' }] : [{ kind: 'progress' }] };
    },

    async poll(externalId, ctx = {}) {
      const job = jobs.get(String(externalId));
      if (!job) return { state: V.state('unknown'), externalId: String(externalId), cursor: { offset: 0, rounds: 0 }, usage: null };
      job.beats += 1;
      return this._beat(job, job.beats);
    },

    async watch(externalId, state = null, ctx = {}) {
      const job = jobs.get(String(externalId));
      if (!job) return { state: V.state('unknown'), externalId: String(externalId), cursor: { offset: 0, rounds: 0 }, usage: null };
      // 调用方可能把上一拍的 cursor 原样传回（`state = ev.cursor`），也可能传整拍对象：两种都认
      const from = Number((state && state.cursor && state.cursor.rounds) ?? (state && state.rounds) ?? 0) || 0;
      job.beats = Math.max(job.beats, from + 1);
      return this._beat(job, job.beats);
    },

    /** 取消：回显 mode、说清留了什么、限时确认；未知 id 不许报成功。 */
    async cancel(externalId, mode = V.cancelMode('soft'), ctx = {}) {
      const m = typeof mode === 'string' ? mode : (mode && mode.mode) || V.cancelMode('soft');
      V.cancelMode(m);   // 越表即 VOCAB_UNKNOWN
      const job = jobs.get(String(externalId));
      if (!job) {
        // 不用裸写的生造码：查不到 = 引用了不存在的作业 ⇒ 词表内的 BAD_SPEC + notFound 标志（账本线口径）
        // 对齐实现侧口径（impl-tools 2026-12-04）：未知 id 写 applied:false + reason:'unknown_id'，**不写 failure.code**
        // 但账必须留：被拒也要落 media_stats{rule:'queue_delete_self', outcome:'denied'}（拒了不留账＝窄门被试了几次数不出来）
        const st0 = ctx.appendStat ?? ((ctx.stats && ctx.stats.append) || null);
        if (typeof st0 === 'function') {
          await st0({
            kind: 'egress', rule: 'queue_delete_self', provider: 'comfyui', runId: ctx.runId ?? null,
            externalId: String(externalId), queueNumber: null, outcome: 'denied', why: 'not_in_ledger',
          });
        }
        return {
          applied: false, notFound: true, mode: m, degraded: false, externalId: String(externalId),
          reason: 'unknown_id', note: '没找到该作业：不许报"已取消"，也不为它发引擎级中断',
        };
      }
      // ── 队列改动的窄例外（照被测侧同一口径实现，判据才有牙齿）──
      // 免审批放行必须**回查台账**（ctx.lookupRun/getRun 由 core 注入）：externalId 查得到 + endpoint 对得上 +
      // 未被取消 ⇒ 放行且**必须**落 media_stats{kind:'egress', rule:'queue_delete_self'}；任一不满足 ⇒ 回落 'queue-delete' 审批。
      const lookup = ctx.lookupRun ?? ctx.getRun ?? null;
      const stat = ctx.appendStat ?? ((ctx.stats && ctx.stats.append) || null);
      const row = typeof lookup === 'function' ? await lookup(String(externalId)) : null;
      let why = row ? null : 'not_in_ledger';
      if (row) {
        const raw = row.service?.endpoint || row.endpoint || row.service?.baseUrl || row.baseUrl || null;
        let got = null, want = null;
        try { got = raw ? new URL(raw).origin : null; } catch { got = null; }
        try { want = new URL(baseUrl).origin; } catch { want = null; }
        if (!got) why = 'endpoint_mismatch';
        else if (want && got !== want) why = `endpoint_mismatch:${got}!=${want}`;
        const st = String(row.state || row.status || '').toLowerCase();
        if (!why && (row.cancelledBy != null || st === 'cancelled')) why = 'already_cancelled';
      }
      const granted = (Array.isArray(ctx.approvals) ? ctx.approvals : []).includes('queue-delete');
      if (m === V.cancelMode('soft') && !granted && (why || typeof stat !== 'function')) {
        const blockedBy = why || 'stat_sink_missing';
        if (ctx.approval && typeof ctx.approval.request === 'function') {
          try { await ctx.approval.request({ rule: 'queue-delete', externalId: String(externalId), blockedBy }); } catch { /* 判据不给批，正常 */ }
        }
        if (typeof stat === 'function') {
          await stat({
            kind: 'egress', rule: 'queue_delete_self', provider: 'comfyui', runId: (row && (row.runId ?? row.id)) ?? ctx.runId ?? null,
            externalId: String(externalId), queueNumber: job?.queueNumber ?? null, outcome: 'denied', why: blockedBy,
          });
        }
        return {
          applied: false, mode: m, degraded: true, reason: 'needs_approval', blockedBy, externalId: String(externalId),
          nextAction: '要撤这条排队项，请明确批准这一次队列改动（审批名 queue-delete）',
          note: '撤"自己刚排的那一条"要先在 media_runs 里查得到这条 externalId、endpoint 对得上、且统计口可用；自证不算许可',
        };
      }
      if (m === V.cancelMode('soft') && typeof stat === 'function') {
        await stat({
          kind: 'egress', rule: 'queue_delete_self', provider: 'comfyui', runId: (row && (row.runId ?? row.id)) ?? ctx.runId ?? null,
          externalId: String(externalId), queueNumber: job?.queueNumber ?? null,
          // outcome 三家（账本线 vocab.QUEUE_DELETE_OUTCOMES，落账时校验）：
          //   'applied' = 台账双查免审批放行（"不给审批的通路被走了多少次"就数这个）
          //   'applied_by_approval' = 人批了 queue-delete 才撤；'denied' = 被拒（带 why）
          // 三格不许合并（lead 裁决 2026-12-04：实现驳回裁判，不需要第四个词）。
          outcome: granted && why ? 'applied_by_approval' : 'applied',
        });
      }
      job.cancelled = m;
      if (m === V.cancelMode('hard')) hardCancelled.add(String(externalId));
      return {
        applied: true, mode: m, degraded: m === V.cancelMode('hard'), externalId: String(externalId),
        note: m === V.cancelMode('hard') ? '硬取消：丢弃已算部分，不留产物（当前跑完的这一张仍会落盘）' : '软取消：跑完当前这张，之后不再排队',
        reason: m === V.cancelMode('soft') ? 'queue_delete_self' : undefined,
        capabilities: { apiJobsCancel: false, interrupt: true, queueDelete: false },
      };
    },

    /** 取件：id 必填；缓存命中零产物；硬取消后不得再端出"新"产物；sha 由字节自己算。 */
    async artifacts(externalId, ctx = {}) {
      const id = String(externalId ?? '');
      if (!id) throw perr('BAD_SPEC', 'artifacts 需要 externalId（不许拿"最近一次"糊弄）');
      if (hardCancelled.has(id)) return { cacheReplay: false, externalId: id, artifacts: [], note: '硬取消过：白扔的部分不得又端出来' };
      // 缓存命中的 id 可能从没被提交过（取证里的历史 prompt_id）⇒ 必须在查作业之前判
      const declared = opts.cacheHitIds instanceof Set ? opts.cacheHitIds : new Set(opts.cacheHitIds || []);
      if (declared.has(id) || /cache/i.test(id)) return { cacheReplay: true, externalId: id, artifacts: [] };
      const job = jobs.get(id);
      if (!job) return { cacheReplay: false, externalId: id, artifacts: [], note: '没有该作业' };
      if (job.cancelled) return { cacheReplay: false, externalId: id, artifacts: [], note: '取消过的作业没有产物' };
      if (job.cacheHit === true) return { cacheReplay: true, externalId: id, artifacts: [] };   // 重放不是生成
      const bytes = job.png;
      const hex = crypto.createHash('sha256').update(bytes).digest('hex');
      const dims = { w: job.task.width ?? 512, h: job.task.height ?? 512 };
      return {
        cacheReplay: false, externalId: id,
        artifacts: [{
          bytes, fileRef: `accept_${id}.png`, sha256: hex, out: `sha256:${hex}`,
          reported: { bytes: bytes.length, dims, contentType: 'image/png' },
        }],
      };
    },

    async models() { return [{ label: 'default.safetensors', kind: 'checkpoint', source: V.usageSource('reported') }]; },

    /** 配方指纹（漂移检测用；判据另有工具线注入位）。 */
    async recipeFingerprint(over = {}) {
      const base = { steps: 8, width: 512, height: 512, ...over };
      return { sha16: sha16(`fp|${JSON.stringify(base)}`), ...base };
    },
  };
}
