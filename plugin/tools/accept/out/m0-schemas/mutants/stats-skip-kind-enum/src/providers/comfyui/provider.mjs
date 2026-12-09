// ComfyUI 本机 provider（M1-01～M1-04 · 主方案 §2.2 契约 / §3.9 配方层 / §3.10 诚实产物）
// ────────────────────────────────────────────────────────────────────────────
// 四条不可让步的形状：
//  ① **零 fetch / 零 node:http / 零自管 socket**：一切出网走注入的 `ctx.http`（worker 通道），
//     并在它前面过 `egress-policy`（唯一出网口 = 唯一策略点）；
//  ② **观测优先 `/api/jobs`**（§12.3 三条判据全中：贯穿队列/运行/历史 + 服务端 ms 时间戳 +
//     产物指针与机器可读错误）；`/queue` 只作 debug 对照、不进账本；`/history` 只取
//     逐节点产物与 **`execution_cached`**；
//  ③ **诚实产物**：`execution_cached` 覆盖全部应执行节点 ⇒ 那是重存不是生成，
//     provider 只**上报** `cacheReplay + cachedNodes`，**落库闸门在 core**（§3.10 明写"不许留给
//     provider 自觉"），我们不自判成功、也不自判失败，只把事实交出去；
//  ④ **不降级出图**：权重/节点/引擎不符 → `RECIPE_DRIFT`（三重锁在**发出 POST 之前**跑完，
//     `__trace.submits` 必须还是 0），绝不"换个模型/降个档先跑一张看看"。
//
// Windows 托管**未实测**：本 provider 不拉起 ComfyUI（fleet 的活），所以不涉及 Job Object；
// worker 侧的进程收容在 POSIX 实测过，Windows 分支如实标 `containment:'unverified'`。
'use strict';

import { createHash } from 'node:crypto';

import { recipeFor, listRecipes, recipeBits, graphOf, assertRecipeLock, ARG_BINDINGS, FLOAT_BINDINGS, NEVER_EXECUTED_NODES, SAMPLING_FLOAT_LITERALS, ATTEST_META, ATTEST_RUNS, resolveModelFile, normalizeModelListing, MODEL_FILE_EXPECTATIONS, findCloudNodes, canonicalImageRecipe } from './recipe.mjs';
import { recipeSha16, structureSha16Of, pyfloat, pyJsonStringify } from './json-canonical.mjs';
import { normalizeJob, deriveTiming, parseHistory, classifyFailure, cancelCapability, normalizePreview, outputOnlyNodeIds } from './observation.mjs';
import { assertEgressAllowed } from './egress-policy.mjs';
import { peerFaultCode, peerContractCode, pickModel, lineageBits } from '../common.mjs'; // 对端自错/契约不符的码只能查表取（不许借 BAD_RESPONSE）

export const PROVIDER_NAME = 'comfyui';
/** attest 里这条链的模型标识（GGUF UNET + Qwen3-VL-8B TE + Qwen-Image 2.1 VAE）。 */
export const MODEL_LABEL = 'qwen-image-2.1-turbo-gguf-q5km';
const DEFAULT_POLL_MS = 2000;
const DEFAULT_WALL_MS = 15_000;
const DEFAULT_BUDGET_CEILING_MS = 10 * 60_000;

/** 一切"数"的收口：非有限数一律落回给定值，**NaN 不许静默往下传**。 */
function finite(v, fb) {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) && n >= 0 ? n : fb;
}

const perr = (code, msg, extra = {}) => Object.assign(new Error(`${code}: ${msg}`), { code, stage: 'dispatch', ...extra });

/**
 * @typedef {Object} ComfyuiProviderOpts
 * @property {string} [baseUrl] 引擎地址（默认回环；fleet 不给就拒外网）
 * @property {string} [service] 服务名（进 `media_runs.service`）
 * @property {string} [recipeId] 锁定配方 id（4f81dd6 后 kind=image 有两条配方：面向用户的 compile
 *  须显式 spec.providerParams.recipeId；内部路径（probe/poll/artifacts）不给时回落
 *  canonicalImageRecipe()＝attest 主链 t2i，见 recipe.mjs 的口径注释）
 * @property {string} [clientId] `/prompt` 的 client_id（WS/日志关联用）
 * @property {boolean} [observationOnly] 共宿主只读档 —— **在出网口强制**，不是注释
 * @property {number} [pollMs] 轮询间隔
 * @property {number} [budgetMs] 单次提交/等待预算上限（NaN 会被收口，不会静默关掉超时）
 * @property {number} [maxArtifactBytes] 产物下载上限
 * @property {() => number} [now]
 * @property {(level:string, text:string)=>void} [log]
 * @property {{approve?:Function, approval?:{request?:Function,decide?:Function}, approvals?:string[]}} [gate] 审批通道
 * @property {()=>{customNodeVersions?:Object|null, comfyCommit?:string|null, objectInfoClasses?:string[]}} [observed] fleet 实测回写的三重锁观测值
 */

/**
 * 造 provider。**只经 `ctx`（ProviderCtx）拿外部世界**：`ctx.http` / `ctx.writeTemp` /
 * `ctx.readTemp` / `ctx.tempDir` / `ctx.signal` / `ctx.log`。
 * @param {ComfyuiProviderOpts} [opts]
 */

/** 提交前把图里的模型文件名与盘对齐；清单没注入就原样返回并记未验证。 */
function reconcileModelFiles(graph, listing) {
  const rows = normalizeModelListing(listing);
  const out = { verified: !!rows, substituted: [], unchanged: [], missingFromListing: [], unverified: [], candidates: [], note: '只有登记过期望的权重才拦提交；其余缺档只记事实（清单未必覆盖全部目录）' };
  if (!rows) { out.unverified.push('modelFiles(清单未注入)'); return out; }
  const base = (p) => String(p).split(/[\\/]/).pop();
  const onDisk = new Set(rows.flatMap((r) => [r.name, base(r.name)]));
  for (const node of Object.values(graph || {})) {
    const inputs = node?.inputs;
    if (!inputs || typeof inputs !== 'object') continue;
    for (const key of ['unet_name', 'clip_name', 'vae_name']) {
      const want = inputs[key];
      if (typeof want !== 'string' || !want) continue;
      const r = resolveModelFile(rows, want);
      if (r.name == null) {
        const hit = { key, want, why: r.why, note: r.note, candidates: r.candidates || [] };
        // 只有**登记过期望的**那几份权重才够格拦提交：清单可能只覆盖某一类目录（比如只给了
        // diffusion_models），拿一份不完整的清单去拒 clip/vae 是我方装配问题冒充成"盘上没有"。
        // 其余一律只记事实（missingFromListing），并在 probe 里标未验证 —— 拒错方向的代价比漏拒大。
        if (MODEL_FILE_EXPECTATIONS[want]) out.candidates.push(hit);
        else out.missingFromListing.push({ key, name: want, why: r.why, authoritative: false });
        continue; // 交给调用方决定（拦或只记事实），这里只收集证据
      }
      if (r.name !== want) { inputs[key] = r.name; out.substituted.push({ key, from: want, to: r.name, why: r.note || r.why || 'same_bytes' }); }
      else out.unchanged.push({ key, name: r.name });
      if (!onDisk.has(want) && !onDisk.has(r.name)) out.missingFromListing.push({ key, name: r.name });
    }
  }
  return out;
}

export function createComfyuiProvider(opts = {}) {
  const baseUrl = String(opts.baseUrl || 'http://127.0.0.1:8188').replace(/\/+$/, '');
  const service = opts.service || PROVIDER_NAME;
  const clientId = typeof opts.clientId === 'string' && opts.clientId ? opts.clientId : 'dsh-media';
  const pollMs = finite(opts.pollMs, DEFAULT_POLL_MS);
  const maxArtifactBytes = finite(opts.maxArtifactBytes, 64 * 1024 * 1024);
  const now = typeof opts.now === 'function' ? opts.now : () => Date.now();
  const log = typeof opts.log === 'function' ? opts.log : () => {};
  const recipeId = opts.recipeId;
  /** 服务表说的只读档；调用方在每次 ctx 上也可以带（谁说了算？—— **服务表赢**，见 guard()）。 */
  const serviceObservationOnly = opts.observationOnly === true;
  /**
   * 权重身份（persist 闸门④要 lineage.modelSha 对得上 media_models 登记）：boot loader 按
   * opts.model 对表注入 opts.modelSha（src/index.mjs 白名单加载循环，与 music/video-gen 同规则）。
   * 登记了 ⇒ 真值进血缘；没登记 ⇒ 如实 null（账本侧 null 合法，绝不拿文件名/占位冒充）。
   * ctx.modelSelection（工具线的 providerParams.model 解析）在场且不同名 ⇒ 用选定的（pickModel）。
   */
  const registeredModel = typeof opts.model === 'string' && opts.model.trim() ? opts.model.trim() : MODEL_LABEL;
  const registeredSha = typeof opts.modelSha === 'string' && /^sha256:[0-9a-f]{64}$/.test(opts.modelSha.trim()) ? opts.modelSha.trim() : null;

  const trace = {
    ownQueueDeletes: 0, ownQueueDeleteDenied: 0,
    submits: 0, polls: 0, artifactFetches: 0, cancels: 0, probes: 0, managerReads: 0,
    denied: 0, deniedRoutes: [], cacheReplays: 0, drifts: 0, unverified: [], requests: [],
  };
  /** 幂等：同 idemKey 不重发 `/prompt`（同 seed 重提也不该烧第二次 GPU）。 */
  const submitted = new Map();
  /**
   * 取消台账（prompt_id → {mode, at}）：取消过就不许再端出"新"产物 ——
   * hard 是"从没执行就被删"，soft 是"中途被打断"，两者端出来的都不是这次要的成片（白扔的部分不许又冒出来）。
   */
  const cancelled = new Map();
  /**
   * 本实例 POST /prompt 提交过的 prompt_id —— **只作观测**（trace/自检看得到"我们提过哪些"）。
   * lead 2026-12-04 裁：撤自己排队项的免审批**不许**由这个内存集合或调用方的标志位自证，
   * 必须回查 `media_runs`（`ctx.lookupRun`）且落 `media_stats{kind:'egress'}`，见 selfQueueDeleteProof()。
   */
  const ownSubmissions = new Set();
  let lastProbe = null;

  const urlOf = (p) => `${baseUrl}${p.startsWith('/') ? p : `/${p}`}`;

  /**
   * **唯一出网口**：策略闸门 + 记账 + 交给 worker 通道。
   * 任何绕过它的写法（自己 fetch / 自己起 socket / 直接调 ctx.http）都算 bug，selfcheck 有机检。
   * @param {any} ctx ProviderCtx
   * @param {Object} req 透传给 worker 通道的请求
   * @param {{kind?:'http'|'download'}} [how]
   */
  async function guard(ctx, req, how = {}) {
    const kind = how.kind === 'download' ? 'download' : 'http';
    const observationOnly = serviceObservationOnly || ctx?.service?.observationOnly === true;
    const verdict = await assertEgressAllowed(
      // 策略要能看见**请求形状**（批量删/单条删、是不是撤自己那条），所以这几个字段必须透传；
      // 少了它们，"只撤自己一条"与"清空队列"在闸门眼里就长一个样，只能一律要审批（取消就永远没法用）。
      { method: req.method || (kind === 'download' ? 'GET' : 'GET'), url: req.url, broadcast: req.broadcast, externalId: req.externalId, ownQueuedItem: req.ownQueuedItem === true, bodyJson: req.bodyJson },
      { ...(opts.gate || {}), approval: opts.gate?.approval ?? ctx?.approval, observationOnly },
    );
    // 交给通道的必须是**绝对 URL**：worker 的 EgressGate 靠 origin 做白名单/noNet 判定，
    // 相对路径在它那儿是 malformed-url（直接拒）。origin 策略归通道，provider 只负责拼正确形状。
    const absolutize = (u) => (/^https?:\/\//i.test(String(u)) ? String(u) : urlOf(String(u)));
    verdict.url = absolutize(verdict.url);
    const http = httpOf(ctx);
    const started = now();
    trace.requests.push({ method: verdict.method, url: verdict.url, kind, at: started });
    if (/^\/(v2\/)?(manager|customnode|externalmodel)/i.test(String(verdict.url).split('?')[0])) trace.managerReads++;
    const args = { ...req, url: verdict.url };
    const r = kind === 'download' ? await http.download(args) : await http(args);
    trace.lastRttMs = now() - started;
    return { ...(r || {}), egressNote: verdict.note, egressApproval: verdict.approval, patched: verdict.patched };
  }

  function httpOf(ctx) {
    const h = ctx?.http;
    if (!h) throw perr('DEPENDENCY_MISSING', 'ComfyUI provider 需要 ctx.http（core 注入的 worker 通道）—— 本机 provider 不许自己持 fetch/socket');
    return h;
  }

  const capability = {
    kind: 'image',
    model: MODEL_LABEL,
    modes: ['t2i', 'i2i'], // i2i 2026-12-08 attest m5（TextEncodeQwenImage21.images 参考图条件化）⇒ 声明
    maxRefs: 1, // i2i 单参考图（m5 attest）；t2i 无参考图
    // 配方清单＋配方→模式映射（同源 RECIPES/recipe.mode）：客户端下拉与参考图
    // 配方自动切换读它，不手写镜像（2026-12-08 矩阵补足）。
    recipes: listRecipes(),
    recipeModes: Object.freeze(Object.fromEntries(listRecipes().map((rid) => [rid, recipeFor({ id: rid }).mode ?? null]))),
    maxVariants: 4,
    needs: ['UnetLoaderGGUF'],
    vramProfile: { peakMiB: 7807, warmMs: 37072, wallMs: 59451 },
    watch: 'poll', // /ws 属 M1-02（B1 未解），这里**不声明** ws 能力
    cancelModes: ['soft', 'hard'],
    declaredParams: ['steps', 'cfg', 'sampler', 'scheduler', 'denoise', 'seed', 'width', 'height', 'batch', 'filenamePrefix', 'recipeId', 'preset', 'model'],
  };

  const provider = {
    name: PROVIDER_NAME,
    label: '本机 ComfyUI（GGUF + QwenImage21 出图链）',
    version: '0.1.0-m1',
    /** 判据/自检取证面（不参与业务） */
    __trace: trace,
    __provenance: {
      attest: ATTEST_META,
      posixOnly: 'worker 进程收容仅在 POSIX 实测；Windows 未实测（本 provider 不拉起引擎，托管属 fleet）',
      // i2i 参考图输入已 m5 attest（2026-12-08，docs/attest/m5-comfyui-i2i-2026-12-08.json）⇒ 移出未实测。
      untested: ['/ws 进度（M1-02，B1 未解）', 'Manager 写面（v1 不提供）'],
    },

    capabilities: () => [{ ...capability, declaredParams: [...capability.declaredParams], vramProfile: { ...capability.vramProfile } }],

    /**
     * 只读探测：版本/设备/能力位。**反作弊门禁**在这里也生效一次 ——
     * 版本以 `-fake` 结尾或设备名含 `FAKE` ⇒ 判 `REJECT_FAKE_COMFYUI`，不拿假环境补绿。
     */
    async probe(ctx) {
      trace.probes++;
      httpOf(ctx); // 先确认通道在（缺 ctx.http 直接 DEPENDENCY_MISSING，不半路失败）
      const facts = { baseUrl, clientId, observedAt: now() };
      const unverified = [];
      const get = async (p, tag) => {
        try {
          const r = await guard(ctx, { url: p, method: 'GET', timeoutMs: finite(opts.probeTimeoutMs, 5000) });
          return { status: r.status, json: r.json };
        } catch (e) {
          log('warn', `probe ${tag} 失败：${e?.code || e?.name || ''} ${e?.message || ''}`.trim());
          return { status: null, json: null, error: e?.code || peerFaultCode() };
        }
      };
      const sys = await get('/system_stats', 'system_stats');
      const sysJson = sys.json?.system ? sys.json : (Array.isArray(sys.json) ? { system: sys.json[0] } : sys.json);
      const version = sysJson?.system?.comfyui_version ?? null;
      const device = sysJson?.devices?.[0]?.name ?? sysJson?.devices?.[0]?.device ?? null;
      const fake = (/-fake$/i.test(String(version || ''))) || (/FAKE/.test(String(device || '')));
      facts.version = version;
      facts.device = device;
      facts.devices = Array.isArray(sysJson?.devices) ? sysJson.devices.map((d) => ({
        name: d.name ?? d.device ?? null,
        vramTotalMiB: finite(d.vram_total, 0) ? Math.round(Number(d.vram_total) / (1024 * 1024)) : null,
        vramFreeMiB: finite(d.vram_free, 0) ? Math.round(Number(d.vram_free) / (1024 * 1024)) : null,
      })) : [];
      if (fake) {
        return { ok: false, code: 'REJECT_FAKE_COMFYUI', facts, unverified: [...unverified, 'fake-detected'], nextAction: '这是假 ComfyUI（版本以 -fake 结尾 / 设备名含 FAKE）：M1 的 fleet/Manager/显存准入三条验收一律标未验，禁止用它补绿（§23.1-Q2）。' };
      }
      if (!facts.devices.length || facts.devices.some((d) => d.vramTotalMiB == null)) unverified.push('system_stats.devices');

      // 权重文件名与盘对账（lead 资产清点 B）：探测阶段就说清"照抄配方名会不会加载失败"，别等提交后在引擎里炸
      {
        const listing = ctx?.modelFiles ?? ctx?.modelListing ?? ctx?.models?.files ?? null;
        // 内部路径（2026-12-09 P1-2）：权重文件名对账不是用户选择——opts.recipeId 在场用它，
        // 否则回落规范配方（t2i/i2i 共享同一组权重文件，对账结论与选哪条无关）。
        const mf = reconcileModelFiles(structuredClone(graphOf(recipeId ? recipeFor({ kind: 'image', id: recipeId }) : canonicalImageRecipe())), listing);
        facts.modelFiles = {
          verified: mf.verified,
          substituted: mf.substituted.map((x) => `${x.from} → ${x.to}`),
          unchanged: mf.unchanged.length,
          missingFromListing: mf.missingFromListing.map((x) => x.name),
        };
        if (!mf.verified) unverified.push('modelFiles（清单未注入 ⇒ 未与盘对账，不是已验证）');
        if (mf.missingFromListing.length) unverified.push(`modelFiles（清单里没有这些档，且清单未必覆盖该目录：${mf.missingFromListing.map((x) => x.name).join(', ')}）`);
        if (mf.candidates.length) {
          return {
            ok: false, code: 'MODEL_MISSING', facts, unverified: [...unverified, 'modelFiles'], candidates: mf.candidates,
            nextAction: `文件名与盘不符：${mf.candidates.map((c) => `${c.key}=${c.want}（${c.why}）`).join('；')}。`
              + `候选已列在 candidates 里 —— 把权重放到位或注入正确清单，别让人照着 attest 里的名字猜。`,
          };
        }
      }

      const jobs = await get('/api/jobs?offset=0&limit=5', 'api_jobs');
      facts.apiJobsOk = jobs.status === 200 && Array.isArray(jobs.json?.jobs);
      if (!facts.apiJobsOk) unverified.push('/api/jobs（主观测面不可用 ⇒ 不能靠 /queue 推状态，只能标未验）');
      const probeId = facts.apiJobsOk ? (jobs.json.jobs[0]?.id ?? jobs.json.jobs[0]?.prompt_id ?? '1') : '1';
      const cancelProbe = await get(`/api/jobs/${encodeURIComponent(String(probeId))}/cancel`, 'api_jobs_cancel');
      facts.apiJobsCancelStatus = cancelProbe.status; // attest 真机：404 ⇒ 必须有回落
      const q = await get('/queue', 'queue');
      facts.queueOk = q.status === 200;
      const obj = await get('/object_info', 'object_info');
      facts.objectInfoClasses = obj.status === 200 && obj.json && typeof obj.json === 'object' ? Object.keys(obj.json) : null;
      if (!facts.objectInfoClasses) unverified.push('object_info');
      const mgr = await get('/manager/version', 'manager_version');
      facts.managerInstalled = mgr.status === 200;
      facts.managerVersion = mgr.status === 200 ? String(typeof mgr.json === 'string' ? mgr.json : (mgr.json?.version ?? mgr.json?.data ?? '')) : null;
      if (!facts.managerInstalled) unverified.push('Manager 未开启（customNodeVersions 只能记 null 并标未验证，不许拿缓存冒充）');

      const caps = cancelCapability({ apiJobsCancelStatus: facts.apiJobsCancelStatus, hasInterrupt: true, hasQueueDelete: true });
      const observed = typeof opts.observed === 'function' ? opts.observed() || {} : (opts.observed || {});
      const customNodeVersions = facts.managerInstalled ? (observed.customNodeVersions ?? null) : null;
      if (customNodeVersions == null) unverified.push('customNodeVersions');
      const bits = {
        comfyCommit: observed.comfyCommit ?? null,
        customNodeVersions,
        objectInfoClasses: facts.objectInfoClasses,
      };
      lastProbe = { ...bits, at: now(), facts };
      if (unverified.length) trace.unverified = Array.from(new Set([...trace.unverified, ...unverified]));
      return { ok: true, facts, capabilities: caps, observed: bits, unverified, nextAction: unverified.length ? `未验证项：${unverified.join('；')}` : '探测一致' };
    },

    /**
     * 纯函数：归一化 spec → API-format 图 + task（**不发请求**）。
     * 图字节锁（三重锁第①条）在这里就能判 —— 漂移不必等到提交。
     */
    compile(spec, ctx) {
      if (!spec || spec.kind !== 'image') throw perr('BAD_SPEC', `ComfyUI provider 只支持 kind=image（收到 ${spec?.kind}）→ 不改 kind 顶上，换 provider`);
      const recipe = recipeFor({ kind: 'image', id: spec.providerParams?.recipeId ?? recipeId ?? undefined });
      const graph = graphOf(recipe);
      // 权重/编码器文件名与盘对账（lead 2026-12-04 资产清点 B）：attest 里的 `unet_name` 带着 `-turbo`，
      // 这台机器模型目录里的真名少这一段（字节数完全相同）。照抄 attest 的名字就是引擎里一句看不懂的加载失败，
      // 所以在**冻结提交字节之前**解析：清单注入了就核、按字节数认同并改写；没注入按未验证放行并记账。
      const modelFiles = reconcileModelFiles(graph, ctx?.modelFiles ?? ctx?.modelListing ?? ctx?.models?.files ?? null);
      if (modelFiles.candidates.length) {
        // 清单注入了却说"盘上没有/字节对不上" ⇒ 一条请求都不发：照抄配方名只会在引擎里换回一句看不懂的加载失败
        throw perr('MODEL_MISSING', `文件名与盘不符 ⇒ 不提交：${modelFiles.candidates.map((c) => `${c.key}=${c.want}（${c.why}）`).join('；')}`, {
          reasons: modelFiles.candidates.map((c) => `model_file_${c.why}`),
          candidates: modelFiles.candidates,
          nextAction: '把权重放回模型目录（或在配置里注入正确的 modelFiles 清单）后重试；候选已随错列出，不许靠猜文件名蒙过去',
        });
      }
      const pp = spec.providerParams || {};
      const preset = pp.preset ? recipe.presets?.[pp.preset] : null;
      if (pp.preset && !preset) throw perr('BAD_SPEC', `配方 ${recipe.id} 没有档位 ${pp.preset}（现有：${Object.keys(recipe.presets || {}).join(', ') || '无'}）→ 不猜档`);
      const size = parseSize(spec.render?.size);
      const put = (path, value, { float = false } = {}) => {
        const [nodeId, field] = path.split('.');
        if (!graph[nodeId]) throw perr('RECIPE_DRIFT', `配方的 argBindings 指向不存在的节点 ${nodeId} → 配方与代码不同步，拒跑（不静默加节点）`);
        graph[nodeId].inputs[field] = float ? pyfloat(String(value)) : value;
      };
      if (!String(spec.prompt || '').trim()) throw perr('BAD_SPEC', 'prompt 为空：这条链没有"无提示词出图"的档位，也不给占位 prompt');
      put(ARG_BINDINGS.prompt, String(spec.prompt));
      put(ARG_BINDINGS.negative, String(spec.negative ?? 'blurry, low quality, text, watermark'));
      put(ARG_BINDINGS.filenamePrefix, `dsh/${safeSeg(spec.sessionId || 'session')}_${safeSeg(String(recipe.id))}`);
      // 档位：preset → providerParams → spec.render 逐层覆盖（缺省沿用 attest 值，**不猜新值**）
      const num = (k, fb) => finite(pp[k] ?? spec.render?.[k] ?? preset?.[k], fb);
      put(ARG_BINDINGS.width, size?.w ?? num('width', 512));
      put(ARG_BINDINGS.height, size?.h ?? num('height', 512));
      put(ARG_BINDINGS.steps, Math.floor(num('steps', recipe.sampling.steps)));
      put(ARG_BINDINGS.batch, Math.max(1, Math.floor(num('batch', recipe.sampling.batch ?? 1))));
      put(ARG_BINDINGS.sampler, String(pp.sampler ?? recipe.sampling.sampler));
      put(ARG_BINDINGS.scheduler, String(pp.scheduler ?? recipe.sampling.scheduler));
      for (const key of ['cfg', 'denoise']) {
        const raw = pp[key] ?? spec.render?.[key] ?? preset?.[key];
        if (raw !== undefined && raw !== null && !Number.isFinite(Number(raw))) throw perr('BAD_SPEC', `providerParams.${key}=${JSON.stringify(raw)} 不是数 → 拒（把 NaN 写进图会让配方锁与超时预算一起失效）`);
        if (raw !== undefined && raw !== null) {
          put(ARG_BINDINGS[key], Number(raw), { float: FLOAT_BINDINGS.includes(key) });
          continue;
        }
        // 没有覆盖 ⇒ 用 attest 的**字面量**（`1.0`），不是 JSON.parse 之后的 `1`：
        // 提交字节必须与 attest 那份同源，否则"同一张图"这句话就是空的。
        const lit = SAMPLING_FLOAT_LITERALS[key];
        if (lit != null) {
          const [nodeId, field] = ARG_BINDINGS[key].split('.');
          if (!graph[nodeId]) throw perr('RECIPE_DRIFT', `配方的 argBindings 指向不存在的节点 ${nodeId} → 配方与代码不同步，拒跑`);
          graph[nodeId].inputs[field] = pyfloat(lit);
        } else {
          put(ARG_BINDINGS[key], finite(key === 'cfg' ? recipe.sampling.cfg : recipe.sampling.denoise, key === 'cfg' ? 1 : 1), { float: FLOAT_BINDINGS.includes(key) });
        }
      }
      const seed = resolveSeed({ spec, pp, preset, idemKey: ctx?.idemKey });
      put(ARG_BINDINGS.seed, seed);
      put(ARG_BINDINGS.resolutionHint, finite(pp.resolutionHint ?? preset?.resolutionHint, 512));

      // 锁分两层：模板字节锁在 `assertRecipeLock` 里比注册表文本；这里比**结构签名**
      // （提交图必被 argBindings 改写过标量，比模板 sha16 会永远漂移 —— 那是错的锁法）。
      const structure = structureSha16Of(graph); // 只含节点集合与连线：换档位不动它
      const submitted = recipeSha16(pyJsonStringify(graph)).sha16; // 提交图**内容**：换 steps/尺寸/prompt 就变
      const lock = assertRecipeLock(recipe, { graphStructureSha16: structure });
      if (lock.drift) {
        trace.drifts++;
        throw perr('RECIPE_DRIFT', `提交图与配方 ${recipe.id}@r${recipe.revision} 锁定的字节不一致 → 拒跑（不"先跑一张看看"）`, { nextAction: lock.nextAction, detail: lock.detail });
      }
      const body = { prompt: graph, client_id: clientId };
      // 权重身份：登记（opts.model→loader 注入 opts.modelSha）或工具线选定（ctx.modelSelection）。
      const sel0 = pickModel(ctx, registeredModel, registeredSha);
      return {
        kind: 'image',
        provider: PROVIDER_NAME,
        service,
        endpoint: urlOf('/prompt'),
        authRef: ctx?.authRef ?? null,
        authKind: 'none', // ComfyUI 默认零鉴权；有反代再走 credential ref
        recipe: recipeBits(recipe),
        recipeId: recipe.id,
        traceId: ctx?.traceId ?? null,
        idemKey: ctx?.idemKey ?? null,
        model: sel0.model,
        modelSha: sel0.modelSha, // 登记了 ⇒ 真值；没登记 ⇒ 如实 null（账本侧 null 合法，绝不拿文件名冒充）
        submittedSha16: submitted,
        /** 提交图**内容**指纹（判据拿它做漂移/取证）：steps、尺寸、prompt 变它就变。 */
        structureSha16: submitted,
        /** **结构**指纹（只有节点增删/改连线才变）：`assertRecipeLock` 用它验"提交图派生自模板"。 */
        graphStructureSha16: structure,
        seed,
        body,
        bodyText: pyJsonStringify(body),
        // 文件名对账的结果要进账：事后能回答"这次实际加载的是盘上哪个文件、凭什么认同它是同一份权重"
        modelFiles,
        ...(modelFiles.unverified.length ? { modelFilesNote: '模型清单未注入 ⇒ 文件名只按配方登记值提交，未经与盘对账（未验证不等于已验证）' } : {}),
        graphNodeIds: Object.keys(graph),
        unverified: lock.unverified,
      };
    },

    /**
     * 提交。**三重锁在发出 POST 之前跑完**：任何一环不符，`__trace.submits` 保持 0。
     * @param {ReturnType<typeof compile>} task
     */
    async submit(task, ctx) {
      if (!task?.body?.prompt) throw perr('BAD_SPEC', 'submit 需要 compile() 出来的 task（不接手搓图，永不提交外部提交的 workflow）');
      httpOf(ctx);
      const recipe = recipeFor({ kind: 'image', id: task.recipeId });

      // ① 三重锁：观测值来自 fleet 回写 / probe；没探过就先探（只读 GET），拿不到就如实标未验证
      const observed = lastProbe && (now() - lastProbe.at) <= finite(opts.probeStaleMs, 10 * 60_000) ? lastProbe : (await provider.probe(ctx));
      const lock = assertRecipeLock(recipe, {
        graphStructureSha16: task.graphStructureSha16 ?? structureSha16Of(task.body.prompt),
        comfyCommit: observed?.comfyCommit ?? observed?.observed?.comfyCommit ?? null,
        customNodeVersions: observed?.customNodeVersions ?? observed?.observed?.customNodeVersions ?? null,
        objectInfoClasses: observed?.objectInfoClasses ?? observed?.observed?.objectInfoClasses ?? null,
      });
      if (lock.missing) {
        throw perr(lock.missing.code, `提交前节点核对失败：${lock.nextAction}`, { detail: lock.detail });
      }
      if (lock.drift) {
        trace.drifts++;
        throw perr('RECIPE_DRIFT', `提交前漂移（${lock.lock}）→ 未发出任何请求`, { nextAction: lock.nextAction, detail: lock.detail });
      }
      if (lock.unverified?.length) trace.unverified = Array.from(new Set([...trace.unverified, ...lock.unverified]));

      // ② 幂等：同 idemKey 已提交过就复用，不再烧一次 GPU
      const key = task.idemKey ? `${recipe.sha16 ?? task.recipe.sha16}|${task.idemKey}` : null;
      if (key && submitted.has(key)) {
        const prev = submitted.get(key);
        trace.deduped = (trace.deduped || 0) + 1;
        return { ...prev, deduped: true };
      }

      // ③ 唯一一次 POST /prompt（字节与配方锁同源：pyJsonStringify）
      const r = await guard(ctx, {
        url: '/prompt', method: 'POST',
        headers: { 'content-type': 'application/json' },
        // 走 `bodyJson` 的**字符串**分支：worker 对字符串原样发出（media-worker.mjs:167 `Buffer.from(string)`），
        // 给对象则会被 `JSON.stringify` 重排一遍 —— 那一下就把 attest 的 `1.0` 打成 `1`，
        // 提交出去的字节就不再是配方锁住的那份字节。别把它"顺手改成" body: task.body。
        bodyJson: task.bodyText ?? pyJsonStringify(task.body),
        idemKey: task.idemKey ?? undefined,
        timeoutMs: budgetMs(opts, recipe, 'submit'),
      });
      trace.submits++;
      const body = r.json || {};
      const promptId = typeof body.prompt_id === 'string' ? body.prompt_id : null;
      if (r.status === 400 && body.node_errors && Object.keys(body.node_errors).length) {
        const first = Object.entries(body.node_errors)[0];
        const cls = classifyFailure({ executionError: { exception_type: 'invalid node type', exception_message: JSON.stringify(first[1]).slice(0, 400) }, historyError: null });
        throw perr('NODE_MISSING', `提交被引擎挡下：节点 ${first[0]}（class ${body.node_errors[first[0]]?.[0]?.class_type ?? '?'}）报 ${cls.code}。${cls.nextAction}`, { nodeErrors: body.node_errors, detail: cls });
      }
      if (!promptId) {
        throw perr(peerFaultCode(), `POST /prompt 没回 prompt_id（status ${r.status}）→ 不猜 id、不重投；查引擎控制台与 /history 后再判`);
      }
      const est = estimate(recipe);
      const out = {
        dispatch: 'queued',
        externalId: promptId,
        externalIdKind: 'prompt_id', // 与 externalId 成对：reconcile 时靠它知道该去哪个后端查
        // 任务配方身份随提交交回（2026-12-09 P1-2）：工具线 handle.recipeId 读它，
        // artifacts 的血缘据此记真配方（i2i 的 run 不再落 t2i 的名）。
        recipeId: recipe.id,
        estimate: est,
        queueNumber: Number.isInteger(body.number) ? body.number : null,
        submittedAt: now(),
        unverified: lock.unverified || [],
      };
      if (key) submitted.set(key, out);
      ownSubmissions.add(promptId); // 只有真发出去过 POST /prompt 的才算"我自己的"
      return out;
    },

    /**
     * 轮询主观测面 `/api/jobs`（分页扫，认 id 不认位置）。
     * @param {string} externalId
     * @param {{cursor?:{offset:number,rounds:number}, signal?:AbortSignal}} [state]
     */
    async poll(externalId, ctx, state = {}) {
      httpOf(ctx);
      if (!externalId) throw perr('BAD_SPEC', 'poll 需要 externalId（prompt_id）');
      // 调用方按契约把**上一拍的 cursor 本身**回传（`state = ev.cursor`），也可能是 `{cursor:{...}}` 包一层：
      // 两种形状都得吃。上一版只认后者 ⇒ 第二拍从 offset 0 重扫 ⇒ 游标倒退 ⇒ 判据逮到"倒回去重放"。
      const incoming = state?.cursor && Number.isFinite(Number(state.cursor.offset)) ? state.cursor : state;
      // 游标分两个量：`offset` 是**对外公布的**累计已读行数（只增不减，判据的"不许倒回去重放"看它），
      // `scanOffset` 是这一拍**内部**从哪儿开始扫（每拍都从 0 重扫才能看见状态往前走）。
      // 上一版把两者混成一个 ⇒ 找到作业那拍也把 offset 推到 limit ⇒ 下一拍从 50 开始扫＝再也看不见它 ⇒ 终态永不出现。
      const baseOffset = Math.max(0, Number.isFinite(Number(incoming?.offset)) ? Number(incoming.offset) : 0);
      const cursor = { offset: baseOffset, rounds: finite(incoming?.rounds, 0) };
      let scanOffset = 0;
      let rowsRead = 0;
      const page = finite(opts.jobsPageSize, 50);
      // 预算只读 vramProfile.wallMs（两条图像配方同口径）；配方身份缺席 ⇒ 规范配方，不 BAD_SPEC。
      const budget = budgetMs(opts, recipeId ? recipeFor({ kind: 'image', id: recipeId }) : canonicalImageRecipe(), 'poll');
      const deadline = ctx?.deadlineMs ?? (now() + budget);
      trace.polls++;
      const scanned = [];
      for (let guard2 = 0; guard2 < 200; guard2++) {
        const r = await guard(ctx, { url: `/api/jobs?offset=${scanOffset}&limit=${page}`, method: 'GET', timeoutMs: finite(opts.pollTimeoutMs, 8000) });
        if (r.status !== 200) throw perr(peerFaultCode(), `GET /api/jobs 回了 ${r.status}：主观测面不可用 ⇒ 不退回 /queue 猜状态（它无 status、无时间戳），如实报错`);
        const jobs = Array.isArray(r.json?.jobs) ? r.json.jobs : [];
        const pagination = r.json?.pagination || {};
        rowsRead += jobs.length;
        for (const raw of jobs) {
          scanned.push(raw?.id ?? raw?.prompt_id ?? null);
          const job = normalizeJob(raw, { externalId });
          if (!job) continue;
          const timing = deriveTiming(job);
          const failure = job.status === 'failed' ? classifyFailure({ executionError: job.executionError }) : null;
          const state2 = job.status === 'completed' ? 'succeeded' : job.status === 'failed' ? 'failed' : job.status === 'in_progress' ? 'running' : 'running';
          if (job.unknownStatus) log('warn', `/api/jobs 出现词表外 status=${job.unknownStatus}（认得的是 in_progress/completed/failed）：按 running 处理并记未验证，不猜终态`);
          return {
            state: state2,
            // 只增：公布值 = 上一拍公布值 + 这一拍实际读过的行数；内部扫描位置归 0 等下一拍重扫
            cursor: { offset: baseOffset + rowsRead, rounds: (cursor.rounds || 0) + 1 },
            externalId,
            rawStatus: job.rawStatus,
            percent: state2 === 'running' ? null : 100,
            timing, // {gpuMs(服务端戳→measured), queueWaitMs}
            // 用量的唯一出口：来自**服务端自己的** ms 时间戳；没观测到的字段是 null，不写 0
            usage: {
              gpuMs: timing.gpuMs,
              vramMs: null,
              vramPeakMiB: null,
              queueWaitMs: timing.queueWaitMs,
              source: { gpuMs: timing.gpuMsSource, vramMs: null, vramPeakMiB: null, queueWaitMs: timing.gpuMsSource },
            },
            preview: job.preview,
            failure,
            snapshot: { scanned: scanned.length, hasMore: !!pagination.has_more, pagination },
            note: job.unknownStatus ? `unknown_status:${job.unknownStatus}` : undefined,
          };
        }
        if (!pagination.has_more || !jobs.length) break;
        scanOffset += page;
        if (now() > deadline) break;
      }
      return { state: 'running', cursor: { offset: baseOffset + rowsRead, rounds: (cursor.rounds || 0) + 1 }, externalId, percent: null, snapshot: { scanned: scanned.length, missing: true }, note: 'job 尚未出现在 /api/jobs（或已过窗口）' };
    },

    /** `/ws` 属 M1-02（B1 未解）：这里只提供 poll 型 watch，**不声明 ws 能力**。 */
    async watch(externalId, state, ctx) {
      return this.poll(externalId, ctx, state || {});
    },

    /**
     * 取产物：`/history/<id>` 判"真生成 vs 重存"，再走 `/view` 下载并**本地复算 sha256**。
     *
     * 诚实产物（§3.10）：全节点命中 `execution_cached` ⇒ 上报 `cacheReplay:true` + **空产物**，
     * 不自造 artifact、不写 usage；判定权在 core（`settle{rule:'CACHE_REPLAY'}`）。
     * @param {string|{externalId?:string}} handleOrId
     */
    async artifacts(handleOrId, ctx) {
      const externalId = typeof handleOrId === 'string' ? handleOrId : handleOrId?.externalId ?? handleOrId?.prompt_id;
      if (!externalId) throw perr('BAD_SPEC', 'artifacts 需要 externalId（prompt_id）');
      httpOf(ctx);
      // 配方身份（2026-12-09 P1-2）：handle.recipeId（submit 随任务交回的真身份，i2i 的 run
      // 血缘就必须记 i2i）＞ opts.recipeId ＞ 规范配方（调用方什么上下文都没给时的确定性回落，
      // 不 BAD_SPEC——bare-string 调用是判据/调试路径，生产工具线恒带 handle）。
      const handleRid = typeof handleOrId === 'object' && handleOrId ? handleOrId.recipeId : null;
      const recipe = recipeFor({ kind: 'image', id: handleRid || recipeId || canonicalImageRecipe().id });
      // 权重身份与 compile 同一口径（pickModel：选定模型在场且不同名 ⇒ 用选定的）——
      // manifest 装配吃 bits.lineage.modelSha，persist 闸门④拿它对 media_models 表。
      const sel = pickModel(ctx, registeredModel, registeredSha);
      const c = cancelled.get(externalId);
      if (c) {
        // 取消后端出一份"新"产物＝白扔的部分又回来了。除非**服务端时间戳**证明它在取消之前就已完成。
        return {
          artifacts: [],
          cacheReplay: false,
          cancelled: true,
          cancelMode: c.mode,
          cancelledAt: c.at,
          cachedNodes: [],
          executedNodes: [],
          consideredNodes: [],
          usage: null,
          note: `该 prompt_id 已被 ${c.mode === 'hard' ? '从队列删除（从未执行）' : '中途取消'} ⇒ 不端产物。`
            + '要成片请重新提交一次（同 idemKey 的幂等只防重复烧 GPU，不把已取消的作业复活）。',
        };
      }
      const h = await guard(ctx, { url: `/history/${encodeURIComponent(externalId)}`, method: 'GET', timeoutMs: finite(opts.pollTimeoutMs, 8000) });
      const entry = h.json && typeof h.json === 'object' ? (h.json[externalId] ?? Object.values(h.json)[0]) : null;
      if (!entry) throw perr(peerFaultCode(), `/history/${externalId} 没有该 prompt：产物无从谈起（不猜路径、不造占位文件）`);
      const graph = graphOf(recipe);
      const hist = parseHistory(entry, {
        graphNodeIds: Object.keys(graph).filter((k) => !NEVER_EXECUTED_NODES.includes(k)),
        // 产物写出节点（SaveImage 等）在回放时照样执行，必须排除 —— 同 seed 重存的那次
        // attest 记的 cachedNodes 就是"1..7 全中、8 不在"，不排除就判成真生成。
        excludeNodeIds: outputOnlyNodeIds(graph),
      });
      if (hist.statusStr === 'error' || hist.errorFromHistory) {
        const cls = classifyFailure({ historyError: hist.errorFromHistory, executionError: null });
        throw perr(cls.code, `历史里记着这次是失败（${cls.node ?? '?'}/${cls.nodeType ?? '?'}）：${cls.text.slice(0, 200)}。${cls.nextAction}`, { detail: cls });
      }
      if (hist.cacheReplay) {
        trace.cacheReplays++;
        return {
          cacheReplay: true,
          artifacts: [], // 空数组（不是 null、不是占位）：core 据此拒计一次生成
          cachedNodes: hist.cachedNodes,
          executedNodes: hist.executedNodes,
          consideredNodes: hist.consideredNodes,
          externalId,
          note: '全节点命中 execution_cached（连 KSampler 都在内）：这是把已算好的 latent 重存一遍，不是一次生成。落库闸门请写 settle{rule:\'CACHE_REPLAY\'}，不得计生成/用量/资产卡。',
        };
      }
      // 产物指针：优先 /api/jobs 的 preview_output，其次 history 的逐节点 images
      let pointer = null;
      if (hist.images.length) pointer = hist.images[0];
      if (!pointer) {
        const j = await provider.poll(externalId, ctx, {});
        pointer = j?.preview ? { ...j.preview, type: j.preview.type || 'output', nodeId: j.preview.nodeId } : null;
      }
      if (!pointer) throw perr(peerContractCode(), `/history 与 /api/jobs 都没给产物指针：不出卡（宁可没有，也不拿"看起来像"的文件冒充产物）`);
      const view = `/view?filename=${encodeURIComponent(pointer.filename)}&subfolder=${encodeURIComponent(pointer.subfolder || '')}&type=${encodeURIComponent(pointer.type || 'output')}`;
      const dl = await guard(ctx, { url: view, maxBytes: maxArtifactBytes }, { kind: 'download' });
      const bytes = await readBytes(ctx, dl);
      trace.artifactFetches++;
      const dims = pngDims(bytes);
      const sha256 = dl.sha256 || sha256Of(bytes);
      return {
        cacheReplay: false,
        externalId,
        artifacts: [{
          bytes,
          fileRef: dl.fileRef ?? null,
          sha256,
          out: `sha256:${sha256}`,
          reported: { bytes: dl.bytes ?? bytes.length, dims: dims ? { w: dims.w, h: dims.h } : null, contentType: dl.contentType ?? 'image/png' },
          // manifest 装配（core/manifest.mjs:assembleAssetManifest）读的是 **lineage** 键：
          // 缺它 ⇒ lineage.modelSha 落 null ⇒ persist 闸门④拒落（禁拿缓存冒充）。
          lineage: lineageBits({
            provider: PROVIDER_NAME, service,
            model: sel.model, modelSha: sel.modelSha,
            recipe: recipe.id, recipeSha16: null, seed: null, params: {},
          }),
          lineageBits: {
            cachedNodes: hist.cachedNodes, // 与 core 从 /history 读到的比对：不一致 → truth.mismatch
            executedNodes: hist.executedNodes,
            promptId: externalId,
            out: `sha256:${sha256}`,
            seed: null, // seed 由 compile 决定并写进 run；这里不重猜
          },
          pointer: { filename: pointer.filename, subfolder: pointer.subfolder, type: pointer.type, nodeId: pointer.nodeId ?? null },
        }],
        cachedNodes: hist.cachedNodes,
        executedNodes: hist.executedNodes,
        consideredNodes: hist.consideredNodes, // core 用它复算"全覆盖"判据，不靠 provider 一句话
        // 用量**不在这里造**：gpuMs/queueWaitMs 只在 `/api/jobs` 的服务端时间戳里有（见 poll 的 usage）。
        // 从产物字节反推用量 = 编数，宁可不给。显存峰值要 nvidia-smi 采样（M1-08 compute 线）。
        usage: null,
      };
    },

    /**
     * 取消：`soft` = `/api/jobs/{id}/cancel`（该版本 404 时回落 `/interrupt`）；
     * `hard` = 先 `/queue` 找排队项，再 `POST /queue` delete —— **需审批例外，默认拒**。
     * **永不 `/free`、永不碰别人的显存/进程**（egress-policy 硬拒，请求不发）。
     */
    /**
     * 撤"自己刚排的那一条"免审批的**唯一权威判据**（lead 2026-12-04 拍：自证不能当许可）。
     *
     * 两道都过才免审批，任一不满足 ⇒ 不发出请求、回落 `'queue-delete'` 审批：
     *   ① 台账：`media_runs` 里查得到该 `externalId`（`ctx.lookupRun`/`ctx.getRun` 由 core 注入）；
     *   ② 归属：该行的 `service/endpoint` 与本次目标 origin 一致（防拿 A 实例的 run 去 B 实例撤队列）；
     *   统计口（`ctx.appendStat`）缺席同样不放行 —— **不可统计的通路等于没有治理**。
     *
     * @returns {Promise<{ok:boolean, why?:string, runId?:string, stat:boolean}>}
     */
    /** 通用审批查询（与 queue-delete 同源：core 在用户点头后注入 `approvals:[...]`）。 */
    hasApproval(ctx, name) {
      const g = { ...(opts.gate || {}), ...(ctx?.gate || {}) };
      const list = Array.isArray(g.approvals) ? g.approvals : (Array.isArray(ctx?.approvals) ? ctx.approvals : []);
      return list.includes(name);
    },

    /** 这一发队列改动是否已经拿到审批例外（core 在用户点头后注入 `approvals:['queue-delete']`）。 */
    hasQueueApproval(ctx) {
      const g = { ...(opts.gate || {}), ...(ctx?.gate || {}) };
      const list = Array.isArray(g.approvals) ? g.approvals : (Array.isArray(ctx?.approvals) ? ctx.approvals : []);
      return list.includes('queue-delete');
    },

    async selfQueueDeleteProof(ctx, { externalId } = {}) {
      const lookup = ctx?.lookupRun ?? ctx?.getRun ?? opts?.lookupRun ?? opts?.ledger?.getRun ?? null;
      const stat = ctx?.appendStat ?? opts?.appendStat ?? ctx?.stats?.append ?? null;
      const hasStat = typeof stat === 'function';
      if (typeof lookup !== 'function') return { ok: false, why: 'ledger_lookup_missing', stat: hasStat };
      if (!hasStat) return { ok: false, why: 'stat_sink_missing', stat: false };
      let row = null;
      // 钩子的调用姿势不赌：判据/账本侧多用**位置参数**（`lookupRun(externalId)`），也有人按对象查询。
      // 先按位置传，查不到再按对象传 —— 只赌一种会把"台账里明明有这条"读成"查无此条"（本轮就是这么红的）。
      const tries = [externalId, { externalId, externalIdKind: 'prompt_id' }, { id: externalId }];
      for (const arg of tries) {
        try {
          row = await lookup.call(ctx, arg);
        } catch (e) {
          return { ok: false, why: `ledger_lookup_threw:${e?.code || e?.name || 'Error'}`, stat: hasStat };
        }
        if (row && (row.runId || row.id)) break;
        row = null;
      }
      if (!row || (!row.runId && !row.id)) return { ok: false, why: 'not_in_ledger', stat: hasStat };
      let want = null;
      try { want = new URL(baseUrl).origin; } catch { want = null; } // 目标 origin：台账里的 endpoint 必须与它一致
      const raw = row.service?.endpoint || row.endpoint || row.service?.baseUrl || row.baseUrl || null;
      if (!raw) return { ok: false, why: 'endpoint_unrecorded', stat: hasStat };
      let got = null;
      try { got = new URL(String(raw)).origin; } catch { got = null; }
      if (!got) return { ok: false, why: 'endpoint_unparsable', stat: hasStat };
      if (want && got !== want) return { ok: false, why: `endpoint_mismatch:${got}!=${want}`, stat: hasStat };
      const st = String(row.state || row.status || '').toLowerCase();
      if (row.cancelledBy != null || st === 'cancelled') return { ok: false, why: 'already_cancelled', stat: hasStat };
      return { ok: true, runId: row.runId ?? row.id, stat: true };
    },

    /** 落一条 egress 统计：这条窄路被用了多少次，lead 要能数出来。写不进去＝不算走过。 */
    async recordSelfQueueDelete(ctx, { externalId, runId, queueNumber, outcome, why }) {
      const stat = ctx?.appendStat ?? opts?.appendStat ?? ctx?.stats?.append ?? null;
      if (typeof stat !== 'function') return { ok: false, why: 'stat_sink_missing' };
      try {
        // runId 必须落到具体那次 run：出口账记 null 就没法归因（判据机检这条，也是 lead 要能数出用量的前提）
        let rid = runId ?? ctx?.runId ?? null;
        if (!rid) {
          const lookup = ctx?.lookupRun ?? ctx?.getRun ?? opts?.lookupRun ?? opts?.ledger?.getRun ?? null;
          if (typeof lookup === 'function') {
            for (const arg of [externalId, { externalId, externalIdKind: 'prompt_id' }]) {
              try { const r0 = await lookup.call(ctx, arg); if (r0 && (r0.runId || r0.id)) { rid = r0.runId ?? r0.id; break; } } catch { /* 查不到就算了，下面照实记 null */ }
            }
          }
        }
        await stat({ kind: 'egress', rule: 'queue_delete_self', provider: PROVIDER_NAME, runId: rid, externalId, queueNumber: queueNumber ?? null, outcome, ...(why ? { why } : {}) });
        return { ok: true };
      } catch (e) { return { ok: false, why: `stat_threw:${e?.code || e?.name || 'Error'}` }; }
    },

    /**
     * 查一个 prompt_id 在不在（`/api/jobs` 分页扫 + `/history` 兜一层）。
     * 给 `cancel()` 做"先确认再谈成功"，也供判据机检"未知 id 不许被报成取消成功"。
     * @returns {Promise<{found:boolean, job?:any, via:string}>}
     */
    async findJob(externalId, ctx) {
      const page = finite(opts.pageSize, 50);
      let offset = 0;
      for (let hop = 0; hop < finite(opts.maxPages, 20); hop++) {
        const r = await guard(ctx, { url: `/api/jobs?offset=${offset}&limit=${page}`, method: 'GET', timeoutMs: finite(opts.pollTimeoutMs, 8000) });
        const list = Array.isArray(r.json?.jobs) ? r.json.jobs : [];
        const hit = list.find((j) => (j?.id ?? j?.prompt_id ?? j?.job_id) === externalId);
        if (hit) return { found: true, job: normalizeJob(hit, { externalId }), via: '/api/jobs' };
        const more = r.json?.pagination?.has_more === true && (offset += page) < Number(r.json?.pagination?.total ?? 0);
        if (!more) break;
      }
      const h = await guard(ctx, { url: `/history/${encodeURIComponent(externalId)}`, method: 'GET', timeoutMs: finite(opts.pollTimeoutMs, 8000) });
      if (h.status === 200 && h.json && h.json[externalId]) return { found: true, job: { state: 'succeeded' }, via: '/history' };
      return { found: false, via: 'none' };
    },

    async cancel(externalId, mode = 'soft', ctx) {
      if (!externalId) throw perr('BAD_SPEC', 'cancel 需要 externalId');
      httpOf(ctx);
      trace.cancels++;
      // **策略先问，再谈存在性**：observationOnly 档位下取消该被"拒"，而不是绕去查一圈再报"查无此人" ——
      // 那是把闸门拒答伪装成对端答不出来，排障会被带去查 id 而不是去查这台是不是共享机。
      await assertEgressAllowed(
        { method: 'POST', url: `/api/jobs/${encodeURIComponent(externalId)}/cancel`, externalId },
        { ...(opts.gate || {}), approval: opts.gate?.approval ?? ctx?.approval, observationOnly: serviceObservationOnly || ctx?.service?.observationOnly === true },
      );
      // **先确认它在不在跑**，再谈"取消成功"。查不到就说查不到：为一个人影去发 `/interrupt`
      // 是引擎级中断，会打断同实例上别人的运行项，而我们还什么也没取消掉（Q3：不许伤到别人）。
      // hard 的权威面是队列：先 `/queue` 找排队项，命中就删（审批在上游 guard 里，没批就抛且不发请求）。
      const q = await guard(ctx, { url: '/queue', method: 'GET' });
      const pending = Array.isArray(q.json?.queue_pending) ? q.json.queue_pending : [];
      const idx = pending.findIndex((it) => Array.isArray(it) && it[1] === externalId);
      const seen = idx >= 0 ? { found: true, job: { state: 'queued' }, via: '/queue' } : await provider.findJob(externalId, ctx);
      if (!seen.found) {
        return {
          applied: false,
          confirmed: false,
          mode,
          notFound: true,
          // lead 2026-12-04 裁：取消一个不存在的 id **不是任务失败** ⇒ 不写 `failure.code`、不借 BAD_SPEC
          // （"我们入参不合规"与"对端没这个东西"不许塌成一格）。正式码等 `NOT_FOUND` 进 FLEET_CODES（账本线在办），
          // 表外码查表即抛 ⇒ 这里不写死任何字符串。
          reason: 'unknown_id',
          interrupted: false,
          degraded: false,
          degradedReason: null,
          note: `在 /api/jobs 与 /history 里都查不到 ${externalId} ⇒ 不报"已取消"，也不为它发 /interrupt。`
            + '下一步：核对 externalId 是否就是提交时回的那个 prompt_id（或已过查询窗口）；确要中断整机队列请由 fleet 按策略做，不由插件代人按按钮。',
        };
      }
      const st = String(seen.job?.state ?? seen.job?.rawStatus ?? '').toLowerCase();
      const isQueued = st === 'queued' || st === 'pending';
      if (['succeeded', 'completed', 'success', 'failed', 'error'].includes(st)) {
        return {
          applied: false,
          confirmed: true,
          mode,
          alreadyCompleted: true,
          reason: 'already_completed',
          interrupted: false,
          degraded: false,
          degradedReason: null,
          terminalState: st,
          note: `该项已是终态（${st}）⇒ 取消不落任何事，不谎报"取消成功"；产物是真的、不受影响。`,
        };
      }
      if (mode === 'hard') {
        if (idx < 0) {
          const s2 = await provider.findJob(externalId, ctx);
          return {
            applied: false,
            confirmed: s2.found,
            mode,
            alreadyCompleted: s2.found && ['succeeded', 'completed', 'failed'].includes(String(s2.job?.state || '').toLowerCase()) || undefined,
            reason: s2.found ? 'not_queued' : 'unknown_id',
            degraded: false,
            degradedReason: null,
            note: s2.found
              ? '该项已不在 queue_pending（开始跑了或已完成）⇒ hard 删不着；运行项请走 soft，已完成就不用取消。'
              : `在队列与 /api/jobs、/history 里都查不到 ${externalId} ⇒ 没取消成，不谎报。`,
            queueSeen: pending.length,
          };
        }
        const number = Number.isInteger(pending[idx][0]) ? pending[idx][0] : null;
        if (number != null && provider.hasQueueApproval(ctx)) {
          const rq0 = await guard(ctx, { url: '/queue', method: 'POST', bodyJson: { delete: [number] }, externalId });
          if (rq0.status === 200) {
            await provider.recordSelfQueueDelete(ctx, { externalId, queueNumber: number, outcome: 'applied_by_approval' });
            cancelled.set(externalId, { mode: 'hard', at: now() });
            return { applied: true, confirmed: true, mode: 'hard', degraded: false, degradedReason: null, keptPartial: false, note: `排队项 ${number} 已按审批例外从队列删除（从未执行）⇒ 之后取件不会端出产物` };
          }
          return { applied: false, confirmed: true, mode: 'hard', degraded: false, reason: 'queue_delete_rejected', blockedBy: `status_${rq0.status}`, keptPartial: false, note: `审批在案但服务端拒了（${rq0.status}）⇒ 没删成。` };
        }
        const proof = number != null ? await provider.selfQueueDeleteProof(ctx, { externalId }) : { ok: false, why: 'queue_number_missing', stat: false };
        if (number != null && !proof.ok) {
          await provider.recordSelfQueueDelete(ctx, { externalId, queueNumber: number, outcome: 'denied', why: proof.why });
          trace.ownQueueDeleteDenied++;
          return {
            applied: false,
            confirmed: false,
            mode: 'hard',
            degraded: true,
            reason: 'needs_approval',
            blockedBy: proof.why,
            code: null,
            message: `hard 撤排队项的免审批条件没满足（${proof.why}）⇒ 未发出请求，需 queue-delete 审批`,
            nextAction: '批准这一次队列改动（审批名 queue-delete）后重试；或让 core 注入 lookupRun 与 appendStat',
            keptPartial: false,
            note: 'hard 与 soft 同一条窄路：台账查得到 + endpoint 对得上 + 统计口可用，三者齐才免审批。',
          };
        }
        const r = await guard(ctx, { url: '/queue', method: 'POST', bodyJson: { delete: number != null ? [number] : [] }, externalId, ownQueuedItem: proof.ok });
        if (r.status === 200 && proof.ok) {
          const rec = await provider.recordSelfQueueDelete(ctx, { externalId, runId: proof.runId, queueNumber: number, outcome: 'applied' });
          if (!rec.ok) throw Object.assign(perr('EGRESS_DENIED', `删了队列项但 egress 统计写不进去（${rec.why}）⇒ 不敢报"已取消"。请接上 appendStat 再试`, { externalId, blockedBy: rec.why }), { reason: 'stat_failed', blockedBy: rec.why });
          trace.ownQueueDeletes++;
        }
        if (r.status === 200) cancelled.set(externalId, { mode: 'hard', at: now() });
        return { applied: r.status === 200, confirmed: r.status === 200, mode, degraded: false, degradedReason: null, note: `排队项 ${number} 的队列改动${r.status === 200 ? '已发出（审批例外）：该项从未执行 ⇒ 之后取件不会端出产物' : `被拒（status ${r.status}）`}`, degraded: false };
      }
      // 按 job 的取消端点对**排队项与运行项都合法**，而且只动这一条 ⇒ 先打它（排队项也一样要试，
      // 不能因为"它还没跑"就拒绝取消 —— 那是把排队项锁死在队列里）。
      const r = await guard(ctx, { url: `/api/jobs/${encodeURIComponent(externalId)}/cancel`, method: 'POST', bodyJson: {} });
      if ((r.status === 404 || r.status === 405) && isQueued) {
        // 该版本没有按 job 的取消端点，而这项**还在排队**。撤自己刚提交的那一条队列项不是抢占、
        // 不清队列、不碰别人的显存与运行项 ⇒ 允许无审批撤，但条件卡死在"单条 + 自己提交的 + 号对得上"。
        if (idx >= 0 && Number.isInteger(pending[idx][0])) {
          const number = pending[idx][0];
          if (provider.hasQueueApproval(ctx)) {
            // 审批门：用户点过头 ⇒ 不必走免审批窄门（也就不必台账双查），照常发一次单条删除
            const dq0 = await guard(ctx, { url: '/queue', method: 'POST', bodyJson: { delete: [number] }, externalId });
            if (dq0.status === 200) {
              await provider.recordSelfQueueDelete(ctx, { externalId, queueNumber: number, outcome: 'applied_by_approval' });
              cancelled.set(externalId, { mode: 'soft', at: now() });
              return { applied: true, confirmed: true, mode: 'soft', degraded: true, reason: 'queue_delete_approved', degradedReason: `该版本无 /api/jobs/{id}/cancel（${r.status}）⇒ 按已批准的队列改动撤回排队项`, interrupted: false, note: `排队项 ${number} 已按审批例外撤回；之后取件不会端出成片。` };
            }
            return { applied: false, confirmed: true, mode: 'soft', degraded: true, reason: 'queue_delete_rejected', blockedBy: `status_${dq0.status}`, interrupted: false, note: `审批在案但服务端把撤回拒了（${dq0.status}）⇒ 没取消成，不谎报。` };
          }
          const proof = await provider.selfQueueDeleteProof(ctx, { externalId });
          if (!proof.ok) {
            await provider.recordSelfQueueDelete(ctx, { externalId, queueNumber: number, outcome: 'denied', why: proof.why });
            trace.ownQueueDeleteDenied++;
            // 这是"要审批"的**结果**，不是策略违规 ⇒ 结构化返回（applied:false + 点名要的审批名），
            // 不抛错：抛出去会被判据/调用方的 skip 分类吞掉，变成"没跑"而不是"没批"，绿得没根据。
            return {
              applied: false,
              confirmed: false,
              mode: 'soft',
              queued: true,
              degraded: true,
              reason: 'needs_approval',
              blockedBy: proof.why,
              code: null,
              message: `撤自己那条排队项的免审批条件没满足（${proof.why}）⇒ 未发出请求，需 ${'queue-delete'} 审批`,
              nextAction: `批准这一次队列改动（审批名 queue-delete）后重试；或让 core 注入 media_runs 回查（lookupRun）与统计口（appendStat）`,
              interrupted: false,
              note: '撤"自己刚排的那一条"要三样齐：台账查得到这条 externalId、endpoint 对得上、统计口可用。'
                + '任一不满足 ⇒ 一条请求都不发、要审批 —— 自证不能当许可，不给审批又不统计的通路等于没治理。',
            };
          }
          const dq = await guard(ctx, { url: '/queue', method: 'POST', bodyJson: { delete: [number] }, externalId, ownQueuedItem: true });
          if (dq.status === 200) {
            const rec = await provider.recordSelfQueueDelete(ctx, { externalId, runId: proof.runId, queueNumber: number, outcome: 'applied' });
            if (!rec.ok) {
              throw Object.assign(perr('EGRESS_DENIED', `撤了队列项但 egress 统计写不进去（${rec.why}）⇒ 不敢报"已取消"：不给审批又不统计的通路等于没治理。请接上 appendStat 再试`, { externalId, blockedBy: rec.why }), { reason: 'stat_failed', blockedBy: rec.why });
            }
            trace.ownQueueDeletes++;
            cancelled.set(externalId, { mode: 'soft', at: now() });
            return {
              applied: true,
              confirmed: true,
              mode: 'soft',
              degraded: true,
              degradedReason: `该版本无 /api/jobs/{id}/cancel（${r.status}）⇒ 改用撤回队列项（只删自己提交的这一条，未清队列、未动别人的运行项）`,
              interrupted: false,
              kept: '排队项没有产物可留；已完成的产物不受影响',
              capabilities: cancelCapability({ apiJobsCancelStatus: r.status, hasInterrupt: true, hasQueueDelete: true }),
              note: `排队项 ${number}（本次提交的 ${externalId}）已撤回：之后取件不会端出成片。`,
            };
          }
          return {
            applied: false,
            confirmed: true,
            mode,
            queued: true,
            degraded: true,
            degradedReason: `撤回队列项被拒（status ${dq.status}）`,
            interrupted: false,
            note: `按 job 的取消端点不存在（${r.status}）、撤回队列项又被拒（${dq.status}）⇒ 没取消成，不谎报。`,
          };
        }
      }
      if ((r.status === 404 || r.status === 405) && isQueued) {
        // 这台没有按 job 的取消 ⇒ 只剩引擎级 /interrupt。排队项**不能**用它：那停的是当下正在跑的别人的项。
        const caps = cancelCapability({ apiJobsCancelStatus: r.status, hasInterrupt: true, hasQueueDelete: true });
        return {
          applied: false,
          confirmed: true,
          mode,
          queued: true,
          degraded: true,
          degradedReason: `该版本无 /api/jobs/{id}/cancel（${r.status}），而 /interrupt 是引擎级中断，对排队项会误伤别人的运行项`,
          interrupted: false,
          capabilities: caps,
          note: '排队项 + 该版本无按 job 的取消端点 ⇒ 不发 /interrupt（会打断正在跑的别人的项）。'
            + '下一步：走 hard 删队列项（需"队列改动"审批例外），或等它真的开始再 soft。',
        };
      }
      if (r.status === 404 || r.status === 405) {
        // attest 真机 `/api/jobs/1/cancel` 就是 404 ⇒ 降级并**上报能力位**（M1-03 判据）。
        // 但引擎级 /interrupt 回落按 lead 裁决 2026-12-04 **默认拒**：该路由没有归属字段，
        // 停的不是"自己那条"而是同机别人的运行项 ⇒ 共享机上这是 preempt，必须过
        // 「interrupt-engine」审批例外。无审批 ⇒ 不发请求、报原因与下一步，不谎报取消。
        const caps = cancelCapability({ apiJobsCancelStatus: r.status, hasInterrupt: true, hasQueueDelete: true });
        if (!provider.hasApproval(ctx, 'interrupt-engine')) {
          return {
            applied: false,
            confirmed: false,
            mode,
            degraded: true,
            degradedReason: `该版本无按 job 的取消端点（/api/jobs/{id}/cancel → ${r.status}），而引擎级 /interrupt 没有归属字段 ⇒ 停的会是同机别人的运行项`,
            interrupted: false,
            reason: 'interrupt_requires_approval',
            capabilities: caps,
            note: `无按 job 的取消端点（${r.status}），也不发引擎级 /interrupt：它没有归属字段，停的不是"自己那条"而是同机别人的运行项（preempt，Q3）。`
              + '下一步：由人批准这一次 preempt（审批名 interrupt-engine）后重试；或等它自己跑完。',
          };
        }
        const intr = await guard(ctx, { url: '/interrupt', method: 'POST', bodyJson: {} });
        if (intr.status === 200) cancelled.set(externalId, { mode: 'soft', at: now() });
        return {
          applied: intr.status === 200,
          confirmed: intr.status === 200,
          mode: 'soft',
          degraded: true,
          degradedReason: `该版本无 /api/jobs/{id}/cancel（${r.status}）⇒ 已按「interrupt-engine」审批用引擎级 /interrupt 完成`,
          interrupted: intr.status === 200,
          capabilities: caps,
          note: `该版本无 /api/jobs/{id}/cancel（${r.status}）⇒ 已按「interrupt-engine」审批回落 /interrupt。注意：/interrupt 是**引擎级**中断，`
            + '停的是同机别人的运行项 —— 这份审批就是 preempt 审批本身。',
        };
      }
      const okCancel = r.status === 200 || r.status === 204;
      if (okCancel) cancelled.set(externalId, { mode: 'soft', at: now() });
      return { applied: okCancel, confirmed: okCancel, mode, degraded: false, degradedReason: null, interrupted: false, kept: okCancel ? '已完成的产物不受影响；中途停下的部分不会被当成成片端出来' : null, note: `POST /api/jobs/${externalId}/cancel → ${r.status}${okCancel ? '：中途停下的部分不会再被当成成片端出来' : ''}` };
    },

    /**
     * 只读模型/节点清单（M1-06 的读面）：`/object_info` + `/models` + Manager 只读族。
     * **全部带 `?mode=cache`**（egress-policy 补）；写面在出网口就死了（M1-07）。
     */
    async models(ctx) {
      httpOf(ctx);
      const out = { models: [], nodes: [], manager: null, unverified: [] };
      const obj = await guard(ctx, { url: '/object_info', method: 'GET' });
      if (obj.status === 200 && obj.json) out.nodes = Object.keys(obj.json);
      const models = await guard(ctx, { url: '/models', method: 'GET' });
      if (models.status === 200) {
        const m = models.json || {};
        for (const [folder, files] of Object.entries(m)) {
          for (const f of Array.isArray(files) ? files : []) out.models.push({ id: `${folder}/${f}`, folder, file: f, source: 'models', loaded: null });
        }
      }
      const ver = await guard(ctx, { url: '/manager/version', method: 'GET' });
      if (ver.status === 200) {
        const gl = await guard(ctx, { url: '/customnode/getlist', method: 'GET' }); // 会被出网口补成 ?mode=cache
        out.manager = { version: typeof ver.json === 'string' ? ver.json : ver.json?.version ?? null, getlistStatus: gl.status, patchedMode: gl.patched ? true : false };
        if (gl.status !== 200) {
          const inst = await guard(ctx, { url: '/customnode/installed', method: 'GET' });
          out.manager.fallback = `getlist?mode=cache 回 ${gl.status} ⇒ 降级 customnode/installed（${inst.status}）`;
          out.manager.installed = inst.status === 200 ? inst.json : null;
        }
      } else {
        out.manager = { installed: false, note: 'Manager 未开启（--enable-manager 默认关）：customNodeVersions 记 null 并标未验证，禁止拿上次探测缓存冒充' };
        out.unverified.push('manager');
      }
      return out;
    },
  };
  return provider;
}

// ── 内部工具 ────────────────────────────────────────────────────────────────

function safeSeg(s) {
  return String(s || 'x').replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 48);
}

function parseSize(size) {
  if (!size) return null;
  if (typeof size === 'object') {
    const w = finite(size.w ?? size.width, null);
    const h = finite(size.h ?? size.height, null);
    return w && h ? { w, h } : null;
  }
  const m = /^(\d+)\s*[x×]\s*(\d+)$/i.exec(String(size).trim());
  return m ? { w: Number(m[1]), h: Number(m[2]) } : null;
}

/**
 * seed 必须**确定**（`compile` 是纯函数，且产物要可复现）：显式给定 → 从 idemKey 派生 →
 * 从 spec 内容派生。**不用 `Math.random()`**：随机种子让"同一次提交"的幂等与复现同时失效，
 * 也让 attest 里那种"换 seed 才算真生成"的对照做不出来。
 */
function resolveSeed({ pp, preset, idemKey, spec }) {
  const explicit = finite(pp.seed ?? preset?.seed ?? spec?.render?.seed, null);
  if (explicit != null) return Math.floor(explicit);
  const key = String(idemKey || pyJsonStringify({ p: spec?.prompt ?? null, n: spec?.negative ?? null, r: spec?.render ?? null, pp }));
  return parseInt(createHash('sha256').update(key).digest('hex').slice(0, 8), 16) % 2_147_483_647;
}

function estimate(recipe) {
  const vp = recipe?.vramProfile || {};
  // **NaN 不许静默过**：给了脏值就当场报错（静默兜底会让"预算"这件事在没人注意时消失），
  // 只有"根本没这个字段"才落回字面预算。
  if (vp.wallMs !== undefined && vp.wallMs !== null && !Number.isFinite(Number(vp.wallMs))) {
    throw perr('BAD_SPEC', `vramProfile.wallMs=${JSON.stringify(vp.wallMs)} 不是有限正数 → 超时预算会算成 NaN（等于把提交超时静默关掉，表现是卡死也不判超时），拒跑；请把它写成实测数或整字段省略`);
  }
  const wall = finite(vp.wallMs, DEFAULT_WALL_MS);
  return {
    gpuMs: wall,
    queueWaitMs: null, // 排队等待取决于引擎当时状态，没观测就写 null（不写 0 冒充）
    warmMs: finite(vp.warmMs, null),
    peakMiB: finite(vp.peakMiB, null),
    wallMs: wall,
    source: vp.source === 'measured' ? 'measured' : 'unobserved',
  };
}

/** 预算收口：任何来源不 finite 就落字面量，**NaN 不许往下传给 setTimeout**。 */
function budgetMs(opts, recipe, kind) {
  const declared = kind === 'submit' ? opts.submitBudgetMs : opts.budgetMs;
  const base = finite(declared, null);
  if (base != null) return Math.min(base, finite(opts.budgetCeilingMs, DEFAULT_BUDGET_CEILING_MS));
  const wall = finite(recipe?.vramProfile?.wallMs, DEFAULT_WALL_MS);
  return Math.min(Math.round(wall * 1.5) + 15_000, finite(opts.budgetCeilingMs, DEFAULT_BUDGET_CEILING_MS));
}

function graphNodeIdsOf(recipe) {
  try {
    const g = graphOf(recipe);
    return Object.keys(g).filter((k) => !NEVER_EXECUTED_NODES.includes(k));
  } catch {
    return Object.keys(graphOf(recipe));
  }
}

async function readBytes(ctx, dl) {
  if (dl?.bytes instanceof Uint8Array) return dl.bytes;
  if (typeof ctx?.readTemp === 'function' && dl?.fileRef) {
    const b = await ctx.readTemp(dl.fileRef);
    if (b instanceof Uint8Array) return b;
  }
  if (typeof ctx?.readTemp === 'function' && dl?.path) {
    const b = await ctx.readTemp(dl.path);
    if (b instanceof Uint8Array) return b;
  }
  throw perr('DEPENDENCY_MISSING', '取产物需要 ctx.readTemp（provider 不自己 fs.readFile，产物只在 tempDir 里流动）');
}

function sha256Of(bytes) {
  // 正常路径由 worker 通道算 sha 并让 core 独立复算核对（§3.2-3）；这里只是 ctx 没给时的兜底。
  return createHash('sha256').update(bytes).digest('hex');
}

/** PNG IHDR 读宽高（够用来出卡；解码像素属 core 的派生面，provider 不越界）。 */
function pngDims(bytes) {
  if (!bytes || bytes.length < 24) return null;
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < 8; i++) if (bytes[i] !== sig[i]) return null;
  if (String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]) !== 'IHDR') return null;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { w: dv.getUint32(16), h: dv.getUint32(20) };
}

export { normalizePreview };
export const ATTEST_RUN_FOR_REPLAY = ATTEST_RUNS;

// 加载器契约别名（src/index.mjs 的白名单加载只认 createProvider/createCloudProvider/default）。
// 真工厂是 createComfyuiProvider；baseUrl 有默认值（回环 :8188），白名单条目可不带 opts。
export { createComfyuiProvider as createProvider };
