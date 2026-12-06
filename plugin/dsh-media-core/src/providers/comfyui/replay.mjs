// ComfyUI 离线回放通道（M1 验收用 · Lane：impl-tools）
// ────────────────────────────────────────────────────────────────────────────
// **它是什么**：一个与 worker 通道同形状（`http` / `download`）的**回放传输层**，
// 响应全部从 `docs/attest/` 两份真机取证文件里**映射**出来。判据（Lane A 的 `m1_comfyui.mjs`）
// 从槽位把它当 `ctx.http` 注入，provider 本体一行都不用改、也不知道自己在回放。
//
// **它不是什么**：
//  · 不是"开关"：provider 里没有任何 `replay` / `skipChecks` / `allowFake` 布尔 —— 切换只发生在
//    装配点（`loadImpl` 的槽位），被测物里搜不到这类词（`m1_*.mjs` 的 `gate:反作弊后门` 也这么要求）。
//  · 不是"假 ctx.http 塞进实现"：实现里不 import 本文件，只有判据/自检显式构造后注入。
//  · 不是真机替身去"补绿"：它报的状态、时间戳、cachedNodes、异常文本全部来自 attest；
//    attest 没记的东西（权重内容 sha、真 PNG 字节）它**如实缺**，并在 `provenance` 里写明。
//
// 出网纪律不受影响：provider 仍然每次都过 `assertEgressAllowed`（`/free`、Manager 写面、
// observationOnly 的写请求在到达本文件之前就被拦下，`calls` 里根本不会出现）。
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..', '..', '..');
const GEN_PATH = path.join(REPO, 'docs/attest/gen-geekpro-2026-12-03.json');
const HOST_PATH = path.join(REPO, 'docs/attest/geekpro-2026-12-03.json');

/** 读两份 attest；缺任何一份直接 DEPENDENCY_MISSING（**不许静默返回空面当"没数据可测"**）。 */
function readAttest() {
  const need = [['gen-geekpro-2026-12-03.json', GEN_PATH], ['geekpro-2026-12-03.json', HOST_PATH]];
  const out = {};
  for (const [name, p] of need) {
    if (!fs.existsSync(p)) {
      const e = new Error(`DEPENDENCY_MISSING: 回放通道缺取证文件 docs/attest/${name}（回放的可信度全在这两份上，缺了就等于没有回放）`);
      e.code = 'DEPENDENCY_MISSING';
      throw e;
    }
    out[name.startsWith('gen') ? 'gen' : 'host'] = JSON.parse(fs.readFileSync(p, 'utf8'));
  }
  return out;
}

/** 最小合法 PNG（**明确标注的合成字节**：真图 PNG 不在仓库里，attest 只记了 sha256/bytes/尺寸）。 */
function syntheticPng(w = 8, h = 8, salt = 'a') {
  let table = null;
  const crc32 = (buf) => {
    if (!table) {
      table = new Int32Array(256);
      for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        table[n] = c;
      }
    }
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = table[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const body = Buffer.alloc(w * h * 3);
  for (let i = 0; i < body.length; i++) body[i] = (i * 7 + salt.charCodeAt(0)) & 0xff;
  const ihdr = Buffer.alloc(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, w);
  dv.setUint32(4, h);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const stored = (buf) => {
    const out2 = Buffer.alloc(2 + buf.length + 9);
    out2[0] = 0x78;
    out2[1] = 0x01;
    buf.copy(out2, 2);
    const p = 2 + buf.length;
    out2[p] = 0x01;
    out2.writeUInt32LE(buf.length, p + 1);
    out2.writeUInt32LE(~buf.length >>> 0, p + 5);
    return out2;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const t = Buffer.from(type, 'ascii');
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc32(Buffer.concat([t, data])));
    return Buffer.concat([len, t, data, c]);
  };
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', stored(body)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * 构造回放通道。
 *
 * @param {Object} [opts]
 * @param {string} [opts.baseUrl]              假装的对端 origin（只用于记账与"打错地方"的机检，默认回环）
 * @param {number} [opts.apiJobsCancelStatus]  `/api/jobs/{id}/cancel` 的状态码（默认取 attest `routes` 原值 = 404）
 * @param {boolean} [opts.managerInstalled]    Manager 是否开着（默认 true；false ⇒ /manager/version 404）
 * @param {boolean} [opts.hasInterrupt]        是否支持 /interrupt（默认 true）
 * @param {'empty'|'pending'} [opts.queueMode] 队列面（默认 pending：给 hard 取消用）
 * @param {Record<string,number>} [opts.deny]  `{"POST /queue":500}` 这种按 `METHOD path` 强制状态码
 * @param {(frame:object)=>void} [opts.onRequest] 每帧回调（判据拿它记"未发出"）
 * @param {string} [opts.pngSalt]              合成 PNG 的盐（换它就换一批字节，用来验 sha 真在动）
 */
export function createAttestReplayTransport(opts = {}) {
  const { gen, host } = readAttest();
  const runs = gen.runs || [];
  // 队列面与 /api/jobs 必须**自洽**：队列里的项在 /api/jobs 里就得是 queued（否则 provider 会拿终态去判"它已完成"，
  // 回放就测不出真行为）。attest 的 `apiContract.queue.shape` 给了 5 元组形状，编号用 7。
  const queuePending = opts.queueMode === 'empty' ? [] : [[7, runs[0].prompt_id, {}, { client_id: 'dsh-media', create_time: runs[0].serverExecStartMs }, ['8']]];
  const pendingIds = new Map(queuePending.map((it) => [Number(it[0]), it[1]]));

  const failures = gen.failures || [];
  const startedAt = Date.now();

  const installedClasses = new Set([
    ...(gen.recipe.coreNodesUsed || []),
    ...(gen.recipe.providedNodesUsed || Object.values(gen.recipe.customNodeVersions || {}).flatMap((v) => v.providedNodesUsed || [])),
    // attest 那张图里出现过的 class_type，按定义就是那台机器装过的 —— 包括**从未执行**的
    // `4n / CLIPTextEncode`（真引擎照样认它，只是没被 KSampler 引用）。少这一条会把好图判成缺节点。
    ...Object.values(gen.recipe.workflow || {}).map((n) => n?.class_type).filter(Boolean),
  ]);
  const jobs = runs.map((r) => ({
    id: r.prompt_id,
    prompt_id: r.prompt_id,
    status: queuePending.some((it) => it[1] === r.prompt_id) ? 'queued' : (r.status === 'success' ? 'completed' : 'failed'),
    priority: 0,
    create_time: r.serverExecStartMs - (r.submitHttpMs ?? 10),
    execution_start_time: r.serverExecStartMs,
    execution_end_time: r.serverExecEndMs,
    outputs_count: r.artifact ? 1 : 0,
    previewable_outputs_count: r.artifact ? 1 : 0,
    preview_output: r.artifact ? {
      filename: r.artifact.remote,
      subfolder: '',
      type: 'output',
      metadata: { kind: 'image', width: r.artifact.width, height: r.artifact.height },
      nodeId: '8',
      mediaType: r.artifact.contentType,
    } : null,
    execution_error: null,
  }));
  // attest 里那两次真失败：也进 `/api/jobs`（provider 的归因用例要打它们），字段照 attest failures[] 原样拆
  for (const f of failures) {
    const fe = failHistoryOf(f).execution_error; // 注意：取**内层**，别把 {execution_error:{…}} 整包塞进字段
    jobs.push({
      id: f.prompt_id, prompt_id: f.prompt_id, status: 'failed', priority: 0,
      create_time: null, execution_start_time: null, execution_end_time: null,
      outputs_count: 0, previewable_outputs_count: 0, preview_output: null, execution_error: fe,
    });
  }
  /** 提交进来的作业（真机是引擎排的，回放里由 `POST /prompt` 现造，字段仍按 attest 的表） */
  const live = [];
  const history = {};
  for (const r of runs) {
    history[r.prompt_id] = {
      prompt: [0, r.prompt_id, {}, {}, []],
      outputs: r.artifact ? { 8: { images: [{ filename: r.artifact.remote, subfolder: '', type: 'output' }] } } : {},
      status: {
        status_str: r.status === 'success' ? 'success' : 'error',
        completed: r.status === 'success',
        messages: [
          ['execution_start', { prompt_id: r.prompt_id }],
          ['execution_cached', { nodes: (r.cachedNodes || []).map(String) }],
          [r.status === 'success' ? 'execution_success' : 'execution_error', { node: '6' }],
        ],
      },
    };
  }
  /** attest `failures[]` 的 `node`（"3/VAELoader"）+ `exception` 原文 ⇒ 机器可读的 execution_error */
  function failHistoryOf(f) {
    const [nodeId, nodeType] = String(f.node || '').split('/');
    const [exception_type, ...rest] = String(f.exception || '').split(':');
    return {
      execution_error: {
        node_id: nodeId || null,
        node_type: nodeType || null,
        exception_type: exception_type || null,
        exception_message: rest.join(':').trim() || String(f.exception || ''),
        traceback: null,
      },
    };
  }
  const failHistory = {};
  for (const f of failures) failHistory[f.prompt_id] = failHistoryOf(f);
  const png = syntheticPng(8, 8, opts.pngSalt || 'a');
  const pngSha = crypto.createHash('sha256').update(png).digest('hex');
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-comfy-replay-'));
  const served = new Map();
  const calls = [];
  const baseUrl = String(opts.baseUrl || 'http://127.0.0.1:8188').replace(/\/+$/, '');
  let seq = 0;
  /** 注入位：一条作业下一次该报什么（默认成功；`injectFailure()` 之后按 attest 的原样报失败） */
  let nextOutcome = { kind: 'success' };

  const parse = (raw) => {
    try {
      const u = new URL(String(raw), baseUrl);
      return { path: u.pathname, search: u.search, origin: u.origin };
    } catch {
      const [p, q = ''] = String(raw).split('?');
      return { path: p, search: q ? `?${q}` : '', origin: baseUrl };
    }
  };
  const timing = (from) => ({ dnsMs: 0, connectMs: 0, ttfbMs: 1, totalMs: Math.max(0, Date.now() - from), transport: 'replay' });

  /**
   * 与 worker 通道同形状的 `http`：返回 `{status, headers, json, bytes, timing, frame}`。
   * @param {Object} req
   */
  const http = async (req = {}) => {
    const method = String(req.method || 'GET').toUpperCase();
    const u = parse(req.url);
    const frame = {
      method, url: String(req.url), path: u.path, query: u.search.replace(/^\?/, ''), origin: u.origin,
      bodyJson: req.bodyJson, bodyFile: req.bodyFile, timeoutMs: req.timeoutMs, idemKey: req.idemKey, at: Date.now(),
    };
    calls.push(frame);
    if (opts.onRequest) opts.onRequest(frame);
    const done = (status, json, extra = {}) => ({ status, headers: { 'content-type': 'application/json' }, json, bytes: json === null ? 0 : Buffer.byteLength(JSON.stringify(json)), timing: timing(startedAt), frame, ...extra });
    const forced = opts.deny?.[`${method} ${u.path}`];
    if (forced) return done(forced, null);

    if (u.path === '/system_stats') {
      return done(200, {
        system: { os: host.os, comfyui_version: opts.version ?? host.comfyui_version, python_version: host.python },
        devices: [{ name: opts.device ?? host.device, vram_total: Math.round(host.vram_total_GiB * 1024 ** 3), vram_free: Math.round((opts.freeGiB ?? host.vram_free_GiB_observed) * 1024 ** 3) }],
      });
    }
    if (u.path === '/prompt' && method === 'POST') {
      // 真引擎会先解析图：我们照做 —— 图不合法就 400（并且**如实回传收到的字节**，
      // 判据据此验 `1.0` 有没有在半路被 JSON 往返打回 `1`）。
      let parsed = null;
      const rawText = typeof req.bodyJson === 'string' ? req.bodyJson : JSON.stringify(req.bodyJson ?? null);
      try {
        parsed = JSON.parse(rawText);
      } catch {
        parsed = null;
      }
      const graph = parsed?.prompt;
      if (!graph || typeof graph !== 'object' || Array.isArray(graph)) {
        return done(400, { error: 'prompt 必须是节点图对象', node_errors: {}, received: rawText.slice(0, 400) });
      }
      const nodeErrors = {};
      for (const [id, node] of Object.entries(graph)) {
        if (!installedClasses.has(node?.class_type)) nodeErrors[id] = [{ class_type: node?.class_type, errors: ['无效节点类型：本机未安装该自定义节点'] }];
      }
      if (Object.keys(nodeErrors).length) return done(400, { error: '节点校验失败', node_errors: nodeErrors });
      seq += 1;
      const promptId = `req-replay-${seq}-${pngSha.slice(0, 6)}`;
      const now = Date.now();
      const job = {
        id: promptId, prompt_id: promptId, status: 'queued', priority: 0,
        create_time: now, execution_start_time: null, execution_end_time: null,
        outputs_count: 0, previewable_outputs_count: 0, preview_output: null, execution_error: null,
      };
      if (nextOutcome.kind === 'success') {
        const r = runs.find((x) => x.genuineArtifact === true) || runs[0];
        // 跑完之后的字段**先存着**（值全来自 attest 的服务端时间戳，不编），等被读到第二次才落到作业上
        job._done = {
          status: 'completed',
          create_time: r.serverExecStartMs - (r.submitHttpMs ?? 10),
          execution_start_time: r.serverExecStartMs,
          execution_end_time: r.serverExecEndMs,
          outputs_count: 1, previewable_outputs_count: 1,
          preview_output: { filename: r.artifact.remote, subfolder: '', type: 'output', metadata: { kind: 'image', width: r.artifact.width, height: r.artifact.height }, nodeId: '8', mediaType: r.artifact.contentType },
        };
        history[promptId] = {
          prompt: [0, promptId, {}, {}, []],
          outputs: { 8: { images: [{ filename: r.artifact.remote, subfolder: '', type: 'output' }] } },
          status: { status_str: 'success', completed: true, messages: [['execution_start', {}], ['execution_cached', { nodes: (r.cachedNodes || []).map(String) }], ['execution_success', {}]] },
        };
      } else {
        const f = failures[nextOutcome.index | 0] || failures[0];
        job._fail = { status: 'failed', execution_start_time: now + 12, execution_end_time: now + 12 + (f?.burnedGpuMs ?? 616), execution_error: failHistory[f.prompt_id]?.execution_error ?? null };
        history[promptId] = {
          prompt: [0, promptId, {}, {}, []], outputs: {},
          status: { status_str: 'error', completed: false, messages: [['execution_start', {}], ['execution_cached', { nodes: [] }], ['execution_error', { node: f.node }]] },
        };
      }
      live.push(job);
      // 真机的 `POST /prompt` 只是**入队**：跑没跑完是后来被观测出来的。回放照这个次序来 ——
      // 作业先在 queue_pending 里（hard 取消有东西可删），/api/jobs 先报 queued，被读到第二次才算跑完。
      queuePending.push([seq, promptId, {}, { client_id: 'dsh-media', create_time: job.create_time }, ['8']]);
      pendingIds.set(seq, promptId); // 队列号与 POST /prompt 回的 number 用同一个（真机就是这么对上号的）
      return done(200, { prompt_id: promptId, number: seq, node_errors: {} }, { receivedBytes: Buffer.from(rawText, 'utf8'), receivedSha256: crypto.createHash('sha256').update(rawText).digest('hex') });
    }
    if (u.path === '/api/jobs') {
      // 观测推进：真机不会因为你看它就跑完，但回放没有真引擎，就用"读到第几次"代替墙上时间 ——
      // 第 1 次读到算"开始跑"，第 2 次算"跑完"。`/queue` 与 `/history` 的读取**不推进**（否则取消类判据
      // 会被自己的存在性检查把作业推到已完成，测不到"取消一个还在跑的项"）。
      for (const j of live) {
        if (j.status === 'queued') {
          j.status = 'in_progress';
          j.execution_start_time = (j._done || j._fail)?.execution_start_time ?? j.create_time + 12;
          for (let i = queuePending.length - 1; i >= 0; i--) if (queuePending[i][1] === j.id) queuePending.splice(i, 1);
        } else if (j.status === 'in_progress') {
          const staged = j._done || j._fail;
          if (staged) {
            Object.assign(j, staged);
            delete j._done; delete j._fail;
          }
        }
      }
      const all = [...live, ...jobs];
      const q = new URLSearchParams(u.search.replace(/^\?/, ''));
      const offset = Number(q.get('offset') || 0);
      const limit = Number(q.get('limit') || 50);
      const page = all.slice(offset, offset + limit);
      return done(200, { jobs: page, pagination: { offset, limit, total: all.length, has_more: offset + limit < all.length } });
    }
    if (/^\/api\/jobs\/[^/]+\/cancel$/.test(u.path)) {
      const status = opts.apiJobsCancelStatus ?? (host.routes?.['/api/jobs/1/cancel'] ?? 404);
      return done(status, status === 200 ? { cancelled: true } : null);
    }
    if (u.path === '/interrupt') {
      if (opts.hasInterrupt === false) return done(404, null);
      return done(200, {});
    }
    if (u.path === '/queue') {
      if (method === 'POST') {
        // 真删：删掉的队列号之后不能再被看见（否则 hard 取消是假的）
        const del = new Set((req.bodyJson?.delete ?? []).map(Number));
        for (let i = queuePending.length - 1; i >= 0; i--) if (del.has(Number(queuePending[i][0]))) queuePending.splice(i, 1); // const 数组用 splice，别重赋值
        for (const n of del) {
          const j = jobs.find((x) => x.id === pendingIds.get(n)) || live.find((x) => x.id === pendingIds.get(n));
          if (j) Object.assign(j, { status: 'cancelled', execution_end_time: Date.now(), outputs_count: 0, previewable_outputs_count: 0, preview_output: null });
        }
        return done(200, { deleted: [...del] });
      }
      return done(200, { queue_running: [], queue_pending: opts.queueMode === 'empty' ? [] : queuePending });
    }
    if (u.path.startsWith('/history/')) {
      const id = decodeURIComponent(u.path.split('/')[2]);
      const h = history[id];
      return h ? done(200, { [id]: h }) : done(404, null);
    }
    if (u.path === '/object_info') {
      const info = {};
      for (const c of installedClasses) info[c] = { input: { required: {} } };
      info.VAELoader = { input: { required: { vae_name: [[gen.recipe.weights.vae.file, 'qwen_image_2.1_vae_bf16.safetensors'], {}] } } };
      info.UnetLoaderGGUF = { input: { required: { unet_name: [[gen.recipe.weights.diffusion.file], {}] } } };
      return done(200, info);
    }
    if (u.path === '/models') {
      return done(200, { unet: [gen.recipe.weights.diffusion.file], vae: [gen.recipe.weights.vae.file], text_encoders: [gen.recipe.weights.textEncoder.file] });
    }
    if (u.path === '/manager/version') {
      return opts.managerInstalled === false ? done(404, null) : done(200, 'V3.44');
    }
    if (u.path === '/customnode/getlist') {
      const hasMode = /(^|&)mode=/.test(frame.query);
      // 真机实测：裸调（不带 mode）服务端 500 —— `request.rel_url.query["mode"]` 是硬索引
      return hasMode ? done(200, { node_packs: Object.entries(gen.recipe.customNodeVersions || {}).map(([name, v]) => ({ id: name, name, author: 'attest', installed: true, enabled: true })) }) : done(500, null);
    }
    if (u.path === '/customnode/installed') {
      return done(200, Object.fromEntries(Object.entries(gen.recipe.customNodeVersions || {}).map(([name, v]) => [name, { ver: typeof v === 'string' ? v : v.sha }])));
    }
    if (u.path === '/view') {
      const fileRef = `replay-${++seq}.png`;
      const abs = path.join(tempDir, fileRef);
      fs.writeFileSync(abs, png, { mode: 0o600 });
      served.set(fileRef, png);
      return done(200, null, { bytes: png.length, contentType: 'image/png' });
    }
    return done(404, null, { unknownRoute: true });
  };

  /** 与 worker 通道同形状的 `download`：落一次性文件并**独立复算** sha256。 */
  http.download = async (req = {}) => {
    const u = parse(req.url);
    const frame = { method: 'GET', url: String(req.url), path: u.path, query: u.search.replace(/^\?/, ''), origin: u.origin, maxBytes: req.maxBytes, download: true, at: Date.now() };
    calls.push(frame);
    if (opts.onRequest) opts.onRequest(frame);
    if (u.path !== '/view') return { error: 'route_not_served', status: 404 }; // 夹具自己的路由未实现标记，不是 failure code（run 级词不在夹具里冒充）
    const pngBytes = png;
    if (req.maxBytes && pngBytes.length > req.maxBytes) return { error: 'MAX_BYTES_EXCEEDED', status: 413 };
    const fileRef = `replay-${++seq}.png`;
    const abs = path.join(tempDir, fileRef);
    fs.writeFileSync(abs, pngBytes, { mode: 0o600 });
    served.set(fileRef, pngBytes);
    return {
      path: abs, fileRef, bytes: pngBytes.length,
      sha256: crypto.createHash('sha256').update(pngBytes).digest('hex'),
      contentType: 'image/png', timing: timing(startedAt),
      // 真图字节不在仓库里（attest 只记 sha/bytes/尺寸）⇒ 这批字节是合成的，**只验管路**
      synthetic: true, syntheticNote: '合成 PNG：真图未落仓库，只用于验"下载→复算 sha→读字节"的管路，不用于复现 attest 的产物 sha',
    };
  };

  return {
    http,
    calls,
    tempDir,
    /** 回放里读到的一次性文件（判据/自检把它接到 `ctx.readTemp`） */
    readTemp: (ref) => (served.has(ref) ? served.get(ref) : (fs.existsSync(path.join(tempDir, String(ref))) ? fs.readFileSync(path.join(tempDir, String(ref))) : null)),
    /** 合成产物字节的 sha（判据拿它比对 `out`，别拿 attest 的 sha 去比——那比不出任何东西） */
    artifactSha256: pngSha,
    /** attest 里那几张真图的记录（判据做时间戳/尺寸对照用） */
    attestRuns: runs,
    attestFailures: failures,
    installedClasses: [...installedClasses],
    /** 注入：下一次 `POST /prompt` 的作业按 attest `failures[index]` 的原样失败（两条真 RECIPE_DRIFT 都在这儿） */
    injectFailure(index = 0) {
      nextOutcome = { kind: 'failure', index };
      return { injected: failures[index]?.prompt_id ?? null, exception: failures[index]?.exception ?? null };
    },
    /** 注入：让 `/api/jobs/{id}/cancel` 返回指定码（attest 真机是 404 ⇒ provider 该回落 /interrupt） */
    setCancelStatus(status) {
      opts.apiJobsCancelStatus = status;
      return status;
    },
    /** 注入：Manager 没开（`/manager/version` 404 ⇒ customNodeVersions 只能标未验证） */
    setManager(installed) {
      opts.managerInstalled = installed;
      return !!installed;
    },
    /** 把某个作业摆成"正在跑"（取消类判据需要有个真在跑的对象，否则取消就该报没取消） */
    makeRunning(promptId) {
      const j = live.find((x) => x.id === promptId) || jobs.find((x) => x.id === promptId);
      if (!j) return { ok: false, reason: `${promptId} 不在回放面上（先 POST /prompt，或用 attest 的 prompt_id）` };
      Object.assign(j, { status: 'in_progress', execution_end_time: null, outputs_count: 0, previewable_outputs_count: 0, preview_output: null, execution_error: null });
      // 真机不会"既在排队又在跑"：摆成运行中就同时从队列里摘掉，回放面才自洽
      for (let i = queuePending.length - 1; i >= 0; i--) if (queuePending[i][1] === promptId) queuePending.splice(i, 1);
      delete history[promptId];
      return { ok: true, status: j.status };
    },
    /** 摆回"已完成"（用 attest 那条真记录的字段，不手搓） */
    makeCompleted(promptId) {
      const r = runs.find((x) => x.prompt_id === promptId);
      const j = live.find((x) => x.id === promptId) || jobs.find((x) => x.id === promptId);
      if (!r || !j) return { ok: false, reason: `${promptId} 不是 attest 里的运行记录` };
      Object.assign(j, { status: 'completed', create_time: r.serverExecStartMs - (r.submitHttpMs ?? 10), execution_start_time: r.serverExecStartMs, execution_end_time: r.serverExecEndMs, outputs_count: r.artifact ? 1 : 0, previewable_outputs_count: r.artifact ? 1 : 0, execution_error: null });
      return { ok: true, status: j.status };
    },
    /** 收尾：删一次性目录（判据可留着取证，`close()` 不删仓库里任何东西） */
    close() {
      fs.rmSync(tempDir, { recursive: true, force: true });
      return { closed: true };
    },
    provenance: {
      from: ['docs/attest/gen-geekpro-2026-12-03.json', 'docs/attest/geekpro-2026-12-03.json'],
      derived: {
        '/api/jobs': 'runs[] 的 prompt_id/status/serverExecStartMs/serverExecEndMs/artifact + apiContract.jobs.fields；create_time = start − submitHttpMs',
        '/history/<id>': 'runs[].cachedNodes ⇒ status.messages 的 execution_cached；outputs.images = runs[].artifact.remote',
        execution_error: 'failures[].node（"3/VAELoader"）与 failures[].exception 原文拆成 node_id/node_type/exception_type/exception_message',
        '/system_stats': 'host.comfyui_version / device / vram_total_GiB / vram_free_GiB_observed',
        '/queue': 'apiContract.queue.shape 的 5 元组 + runs[0].prompt_id',
        '/view': '合成 PNG（真图未落仓库）⇒ download 结果里带 synthetic:true',
      },
      notReplayed: ['真 PNG 字节', '权重内容 sha256（attest 未记）', '/ws 进度（M1-02 未解）', 'Windows 托管'],
    },
  };
}

/**
 * **漂移注入位**：产出一个"被改过的配方副本"，并说明该改哪一份锁。
 * 给判据的 `no-drift-hook` 用：真机那两次 RECIPE_DRIFT 是真例，但"改一个字节"这种
 * 变异必须由判据自己触发一次，才能证明锁真的会咬（只测正例＝哑机检）。
 *
 * @param {'graphByte'|'structure'|'comfyCommit'|'customNodeVersion'|'customNodeMissing'|'weights'|'textEncoder'} kind
 * @param {object} [base] 配方对象（默认取注册表里的那条）
 * @returns {{mutated:object, expectLock:string, expectText:RegExp|string, note:string}}
 */
export function driftInjection(kind, base) {
  const recipe = base || (base === null ? null : null);
  void recipe;
  const src = base;
  if (!src) {
    const e = new Error('DEPENDENCY_MISSING: driftInjection 需要配方对象（从 providers/comfyui/index.mjs 的 recipeFor() 取，判据不许手搓一份图）');
    e.code = 'DEPENDENCY_MISSING';
    throw e;
  }
  const clone = () => JSON.parse(JSON.stringify({ ...src, graphText: src.graphText }));
  switch (kind) {
    case 'graphByte': {
      const m = clone();
      m.graphText = m.graphText.replace('"steps": 8', '"steps": 9');
      return { mutated: m, expectLock: 'template', expectText: '图漂移', note: '注册表模板被改一个字节（steps 8→9）：模板字节锁该咬' };
    }
    case 'structure': {
      const m = clone();
      const g = JSON.parse(m.graphText);
      g['6'].inputs.positive = ['4n', 0]; // KSampler 的 positive 改挂到从未执行的节点
      return { mutated: { ...m, __submittedGraph: g }, expectLock: 'structure', expectText: '结构', note: '提交时改连线：结构锁该咬（档位参数不会动它）' };
    }
    case 'comfyCommit': {
      const m = clone();
      return { mutated: m, expectLock: 'comfyCommit', expectText: '引擎侧', observe: { comfyCommit: 'f'.repeat(40) }, note: '观测到的引擎 commit 与 attest 不符' };
    }
    case 'customNodeVersion': {
      const m = clone();
      const pkg = Object.keys(src.customNodeVersions || {})[0];
      return { mutated: m, expectLock: 'customNodeVersions', expectText: pkg, observe: { comfyCommit: src.comfyCommit, customNodeVersions: { [pkg]: 'deadbee' } }, note: `观测到 ${pkg} 的 commit 与 attest 不符` };
    }
    case 'customNodeMissing': {
      const m = clone();
      return { mutated: m, expectLock: 'customNodeVersions', expectText: 'git clone', observe: { comfyCommit: src.comfyCommit, customNodeVersions: {} }, note: '本机没装那个自定义节点包：仍归 RECIPE_DRIFT，不另立码' };
    }
    case 'weights':
    case 'textEncoder': {
      // 真机两条 RECIPE_DRIFT 的原样回放：走 transport 的 injectFailure，异常文本从 attest 抄来
      const idx = kind === 'weights' ? 0 : 1;
      return { mutated: clone(), expectLock: 'observation', expectText: 'RECIPE_DRIFT', inject: { transportFailure: idx }, note: kind === 'weights' ? 'diffusers 4 通道 VAE（装不进，不是 OOM）' : 'TE 维度 3584 对不上 4096' };
    }
    default: {
      const e = new Error(`BAD_SPEC: 未知漂移注入类型 ${kind}（可选 graphByte/structure/comfyCommit/customNodeVersion/customNodeMissing/weights/textEncoder）`);
      e.code = 'BAD_SPEC';
      throw e;
    }
  }
}
