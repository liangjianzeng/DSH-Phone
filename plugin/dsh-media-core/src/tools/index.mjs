// 四个 `media_*` 工具与 **同一批** Host 方法（§3 表 M0-14）
// ────────────────────────────────────────────────────────────────────────────
// `tools()` 给宿主注册表，`hostMethods()` 给 Client（右栏页签、卡片按钮），
// `callHost(name,args,caller)` 是两者共同的唯一入口 —— **同一条代码路径**，
// 所以"两调用者返回逐字节相等"不是巧合而是结构保证（判据 deepEq 复核）。
//
// 这里**只有编排与闸门**：落库/发布/回收/配额/两本账都在 core（`deps.*`）里，
// provider 只被 `compile/submit/artifacts/watch/cancel` 五面调用，字节一律走 `ctx.http`。
// 缺哪个 dep 就 `DEPENDENCY_MISSING` 明说，不许内置兜底实现（那是"静默降级"的另一种写法）。
'use strict';

import { toolDefinitions, assertBijection, assertSpecDeclSubset } from './definitions.mjs';
import { normalizeSpec, fail, idemKeyOf, M0_REGISTERED_KINDS } from './schema.mjs';
import { createTicketLedger, requestApproval, selectProvider, assertNoSubstitution, boundReturn, safeStringify, isLoopbackUrl, RETURN_LIMIT_BYTES } from './guard.mjs';
// 状态机终态表（唯一裁判）：generate 失败收尾时判"已落行的 run 是否停在非终态"，只读常量、无副作用。
import { TERMINAL_STATES } from '../ledgers/vocab.mjs';
import { resolveAspectDims } from '../providers/video-gen/provider.mjs'; // i2v 首帧原图比例派生（2026-12-08）
// 批次 G 修订（2026-12-08 用户追问"样本的时间没法显示么"）：asset{list} 对无 createdAt
// 的老资产兜底读对象文件 mtime（内容寻址 + wx 只写不改 ⇒ mtime＝首落盘时间，真观测）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const JOB_READ_MAX = 65_536;
const ASSET_ACTIONS = ['get', 'list', 'favorite', 'delete', 'publish', 'ingest'];
const JOB_ACTIONS = ['get', 'list', 'read', 'cancel'];
const SERVICE_ACTIONS = ['list', 'status', 'start', 'stop', 'models', 'probe', 'logs'];
// P1-4（2026-12-08）：job list 载荷随附的服务端轮询节奏（device-manager 同款：
// 前后端不许各写一份间隔，Host 下发、客户端 clampMs 夹到 MIN 下限）。
const JOB_POLL_PANEL_MS = 60_000;
const JOB_POLL_BADGE_MS = 30_000;

// ── 2026-12-09 用户要求：资产下载与 DSH-Phone APK 劫持下载接线 ──────────────
// APK 桥（lib/webview_bridges.dart artifactBridgeJs）认「带 data-file-path/title
// 完整路径的 chip」，且按**扩展名**判资源型（resourceRe：.png/.mp4/… 才走
// SFTP 下载分支；判不出后缀 ⇒ 当文本走 SSH 查看，8MB 上限且不是下载）。
// 对象库文件名是内容寻址 `sha256:<hex>`，**无扩展名** ⇒ 桥必然判成文本。
// 解法：objects 同级 media/exports/ 放**带扩展名的相对符号链接**——
// SFTP 沿链接读真字节（OpenSSH 默认跟随），DownloadManager 取 basename 当
// 保存文件名。惰性建链（list/get 时），best-effort：建链失败不挡列表，
// 面板回退 HTTP 下载（桌面浏览器 <a download> 原样可用）。
const MIME_EXT = {
  'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif',
  'image/svg+xml': '.svg', 'image/avif': '.avif', 'image/bmp': '.bmp', 'image/tiff': '.tiff',
  'video/mp4': '.mp4', 'video/quicktime': '.mov', 'video/webm': '.webm', 'video/x-matroska': '.mkv',
  'audio/mpeg': '.mp3', 'audio/wav': '.wav', 'audio/ogg': '.ogg', 'audio/flac': '.flac',
  'audio/mp4': '.m4a', 'audio/aac': '.aac',
};
function extForMime(mime) {
  const m = String(mime || '').toLowerCase();
  if (MIME_EXT[m]) return MIME_EXT[m];
  const sub = m.split('/')[1] || '';
  const base = sub.split(';')[0].split('+')[0].replace(/[^a-z0-9]/g, '');
  return base ? `.${base}` : '.bin';
}
function exportLinkName(id, mime) {
  return `${String(id).replace(/^sha256:/, 'sha256-')}${extForMime(mime)}`;
}
// 2026-12-09 修复：manifests 表键是 sanitizeKey 后的横杠形（sha256-<hex>），磁盘对象
// 文件名是冒号形（sha256:<hex>）。凡拿 id 拼磁盘路径处一律先归一冒号形，否则
// existsSync/stat 永远落空（exportPath:null、mtime 兜底静默死、fsPath 指错）。
function colonIdOf(id) {
  const s = String(id);
  return s.startsWith('sha256-') ? `sha256:${s.slice(7)}` : s;
}
function ensureExportLink(objectsDir, id, mime) {
  if (!objectsDir) return null;
  try {
    const cid = colonIdOf(id);
    const exportsDir = path.join(path.dirname(objectsDir), 'exports');
    fs.mkdirSync(exportsDir, { recursive: true });
    const target = path.join(objectsDir, cid.slice(7, 9), cid);
    if (!fs.existsSync(target)) return null; // 对象不在 ⇒ 不建悬空链
    const linkPath = path.join(exportsDir, exportLinkName(id, mime));
    if (!fs.existsSync(linkPath) && !fs.lstatSync(linkPath, { throwIfNoEntry: false })) {
      // 相对链：exports/../objects/<2>/<id> —— media 整目录搬迁不断链。
      fs.symlinkSync(path.join('..', 'objects', cid.slice(7, 9), cid), linkPath);
    }
    return fs.existsSync(linkPath) ? linkPath : null;
  } catch { return null; } // best-effort：失败 ⇒ 面板回退 HTTP 下载
}

/**
 * @param {object} deps core 注入面（缺项即 DEPENDENCY_MISSING，不静默兜底）
 * @param {Record<string,any>|Map} deps.providers         name → MediaProvider
 * @param {object} deps.approval                          {request|decide} —— 确认票的人工通道
 * @param {(o:object)=>Promise<any>} deps.persistArtifact 落库闸门（M0-16）
 * @param {(o:object)=>Promise<any>} deps.publish         发布闸门（M0-17）
 * @param {(o:object)=>Promise<any>} deps.gc              四步回收（M0-18）
 * @param {object} deps.tables                            {manifests,bySession,deleted,runs,services,models,events}
 * @param {(e:object)=>Promise<any>} deps.appendStat      media_stats 事件（只 put）
 * @param {(o:object)=>any} deps.assembleManifest         生产者矩阵（§2.7）
 * @param {(o:object)=>any} deps.makeProviderCtx          ProviderCtx 装配（§2.2）
 * @param {(o:object)=>Promise<any>} deps.cancelRun       取消编排（含超时兜底）
 * @param {()=>number} deps.clock
 * @param {(l:string,t:string)=>void} deps.log
 * @param {(ms:number)=>Promise<void>} [deps.sleep] 轮询间隔的等待（缺省 setTimeout；判据注入快表）
 * @param {number} [deps.pollIntervalMs] queued 型轮询间隔（缺省 5000）
 * @param {number} [deps.pollMaxMs] queued 型轮询上限（缺省 600000；超限 PEER_CONTRACT 不猜成功）
 */
export function createToolSurface(deps = {}) {
  const definitions = toolDefinitions();
  assertBijection(definitions);
  // P1-7：声明面⊆校验面启动自证——声明了校验面不认的键＝schema 撒谎，启动即炸（不等到 agent 传参才吃 BAD_SPEC）。
  assertSpecDeclSubset(definitions);
  const clock = deps.clock || (() => Date.now());
  const log = deps.log || (() => {});
  const tickets = deps.tickets || createTicketLedger({ clock, log });
  const tables = deps.tables || {};
  // `fullRead` 恒 0 = "整读被放行的次数"（判据直接断言它为 0）；被拒的整读记 fullReadBlocked。
  const counters = { approval: 0, approvalDenied: 0, fullRead: 0, fullReadBlocked: 0, readAtCalls: 0, generate: 0, submits: 0, cancels: 0, duplicateCancels: 0, cardShown: 0, cardShownRepeat: 0, ticketIssued: 0, ticketConsumed: 0, runsRecorded: 0, runsSettled: 0, transitions: 0, admissionGates: 0 };
  const jobOutput = new Map(); // jobId → {bytes:Buffer, readAtCalls:number}
  const cancelSeen = new Map(); // runId → {at, mode, result}（取消幂等的唯一判据面）
  // card_shown 写入侧去重（M1-12 曝光口径，§2.10 ③）：键 → 首次曝光的 {ts, runId}。
  // 与 cancelSeen/jobOutput 同生命周期（闭包级、会话级）：只随"曝光过的卡数"增长，
  // 不随 get 调用次数增长；超限按写入序淘汰最旧（防长会话无限增长，见 CARD_SHOWN_SEEN_MAX）。
  const cardShownSeen = new Map();
  const CARD_SHOWN_SEEN_MAX = 10_000;

  const requireDep = (fn, what) => {
    if (typeof fn !== 'function') throw fail('DEPENDENCY_MISSING', `${what} 未由 core 提供（工具层不内置兜底实现，静默兜底＝假绿）`);
    return fn;
  };
  const emit = async (event) => {
    if (typeof deps.appendStat !== 'function') return null;
    try {
      return await deps.appendStat(event);
    } catch (e) {
      log('warn', `media_stats 事件写入失败（不改变业务结论）：${e?.message || e}`);
      return null;
    }
  };

  // 对端端点解析（本地免票判定用，2026-12-09）：先按 providerName 直查受管服务表；
  // 不中再经注册表活视图找登记键（面板登记名与 provider 自报名可能不同：video-gen vs video）。
  // 解析不到 ⇒ null ⇒ 不豁免（fail-closed，不拿"猜的本地"免票）。
  async function targetEndpointOf(providerName) {
    if (!tables?.services || typeof providerName !== 'string' || !providerName) return null;
    try {
      const direct = await tables.services.get(providerName);
      if (direct) return direct.endpoint ?? null;
      const entries = deps.providers?.entries ? [...deps.providers.entries()] : [];
      for (const [k, p] of entries) {
        const nm = p?.provider?.name ?? p?.name;
        if (k === providerName || nm === providerName) {
          const row = await tables.services.get(k);
          if (row) return row.endpoint ?? null;
        }
      }
    } catch { /* 查不到 ⇒ 不豁免 */ }
    return null;
  }

  // ── media_generate ────────────────────────────────────────────────────
  async function generate(args = {}, meta = {}) {
    counters.generate++;
    const raw = args.spec || args;
    if (!raw || typeof raw !== 'object') throw fail('BAD_SPEC', 'media_generate 需要 spec 对象');
    // 第一段：与 provider 无关的基础校验（kind/prompt/结构）
    let spec = normalizeSpec(raw, { registeredKinds: deps.registeredKinds || M0_REGISTERED_KINDS });
    // 2026-12-08 会话内轻量版：偏好补齐（决定一次、记住一次、不再问）。
    // 纪律：只补**显式输入缺的**、绝不覆盖显式值；provider 补位仍走 selectProvider 的
    // 无后端偷换校验（补的 provider 未注册 ⇒ 照旧拒，不偷换）；prefs 缺席 ⇒ 明说跳过
    // （store 内部 warn 一次），任何 prefs 异常都不拦生成。sessionId 只为此提前解析一份
    // （下方正式 sessionId 声明不动，避免改动既有作用域）。
    const prefSessionId = args.sessionId || meta.sessionId || args?.__ctx?.sessionId || deps.sessionId || null;
    let prefHit = null;
    if (typeof deps.prefs?.resolve === 'function') {
      try { prefHit = await deps.prefs.resolve({ sessionId: prefSessionId, kind: spec.kind }); } catch { prefHit = null; }
    }
    const explicitProvider = raw.provider || args.provider || null;
    let prefProviderUsable = false;
    let prefProviderCanonical = null;
    if (!explicitProvider && prefHit?.provider) {
      // 2026-12-09：prefs 回写的是调用方原话（可能是内部名 video），注册表键是 video-gen——
      // has() 单键匹配会把可用偏好判死（实测 prefs 行 provider:"video" 补位静默失效）。
      // 两种写法都认；命中后归一成注册表键，下游 selectProvider/blocks 对账全用归一名。
      try {
        for (const [k, p] of deps.providers?.entries?.() ?? []) {
          if (k === prefHit.provider || p?.provider?.name === prefHit.provider || p?.name === prefHit.provider) {
            prefProviderUsable = true; prefProviderCanonical = k; break;
          }
        }
      } catch { prefProviderUsable = false; }
      if (!prefProviderUsable) log('warn', `偏好里的 provider「${prefHit.provider}」不在注册表 ⇒ 不补位（selectProvider 照旧判，不偷换后端）：kind=${spec.kind}`);
    }
    // 第二段：provider 选取 —— **无后端偷换**（未注册/多候选/能力不覆盖一律拒）
    const { provider, providerName, capability } = selectProvider({ ...deps, providers: deps.providers }, { ...spec, provider: explicitProvider || prefProviderCanonical });
    // 第三段：`providerParams` 只在 provider 显式声明的键内接受（未声明 → BAD_SPEC，不静默丢）
    spec = normalizeSpec(raw, {
      registeredKinds: deps.registeredKinds || M0_REGISTERED_KINDS,
      declaredParams: typeof provider.declaredParams === 'function' ? provider.declaredParams() : capability.declaredParams,
    });
    // 2026-12-08 会话内轻量版：参数块补齐——**仅当选中 provider 与偏好 provider 一致**
    // （不一致时旧参数键必吃新 provider 白名单 BAD_SPEC，静默丢弃又违反"不静默丢参数"）；
    // 只补缺、返回里明说 defaultsApplied，不做无声明的自动套用。
    const defaultsApplied = [];
    if (prefProviderUsable) defaultsApplied.push('provider');
    if (prefHit && prefProviderCanonical && prefProviderCanonical === providerName) {
      for (const block of ['providerParams', 'render', 'delivery']) {
        if (!spec[block] && prefHit[block] && typeof prefHit[block] === 'object') {
          spec[block] = prefHit[block];
          defaultsApplied.push(block);
        }
      }
      // 2026-12-09：prefs 记的 model 曾是死字段（存了没人消费）。未显式给 model 时注入
      // providerParams.model——工具线的登记对账/能力自动补位接管（模型默认优先）。
      // 与配方引擎不一致时由 compile 响亮拒（别引擎权重身份不进血缘），不静默混用。
      if (prefHit.model && !spec.providerParams?.model) {
        spec.providerParams = { ...(spec.providerParams || {}), model: prefHit.model };
        defaultsApplied.push('providerParams.model(prefs)');
      }
    }

    const runId = args.runId || deps.newRunId?.() || `mr-${Math.random().toString(36).slice(2, 8)}`;
    const jobId = args.jobId || runId;
    // 会话来源要有三条：args / 调用上下文 / 判据与宿主常只把它挂在 `__ctx` 上。
    // 少读一条就会把 run 行写成 `sessionId:null` —— 真账本 `validateRun` 直接 `missing:sessionId`，
    // 而 core 的兜底（'ses_unowned'）只会把配额/指标分桶搞脏，不是正解。
    const sessionId = args.sessionId || meta.sessionId || args?.__ctx?.sessionId || deps.sessionId || null;
    const estimate = estimateOf(spec, capability);
    // P0-2（2026-12-07）：加括号收口运算符优先级——`||` 先于 `?:` 会让显式 idemKey 被吞、
    // 且无 clientRequestId 时塌成 `idem-undefined`。语义：显式 idemKey ＞ clientRequestId 派生 ＞ 内容哈希。
    const idemKey = args.idemKey || (spec.clientRequestId ? `idem-${spec.clientRequestId}` : idemKeyOf(spec, { sessionId }));
    // create 时的 dispatch 只是**能力矩阵的预告**（真 dispatch 由 submit 回，随后 transition 校正）
    const submit_hint = capability.watch === 'none' || capability.directOnly ? 'inline' : 'queued';

    // ── **确认票先行**：先出票（预计 gpuMs / queueWaitMs + 对端），再动任何字节。
    //    2026-12-09 用户裁决「本地全部免票」：config.exemptLocal=true 且对端是 loopback 端点
    //    ⇒ 跳过人工审批（票照出照消费、decisionBy='local-exempt' 明说、日志留痕）；
    //    端点解析不到 ⇒ fail-closed 不豁免，照走人工审批。
    const actions = spec.kind === 'voice' ? ['出网'] : ['出网', '第三方费用'];
    const ticket = tickets.issue({ sessionId, spec, provider: providerName, estimate, actions, reason: `media_generate ${spec.kind}` });
    counters.ticketIssued++;
    const targetEndpoint = await targetEndpointOf(providerName);
    const localExempt = deps.exemptLocal === true && isLoopbackUrl(targetEndpoint);
    const approved = localExempt
      ? { approved: true, actions, decisionBy: 'local-exempt' }
      : await requestApproval(deps, actions, {
          tool: 'media_generate', spec, ticketId: ticket.id, estimate, provider: providerName, idemKey,
          reason: ticket.reason, agent: meta.agent ?? null, callId: meta.callId ?? null, signal: meta.signal ?? null,
        });
    if (localExempt) log('info', `media_generate 票豁免（本地端点 ${targetEndpoint}，用户裁决 2026-12-09「本地全部免票」）：provider=${providerName}`);
    counters.approval++;
    tickets.consume(ticket.id, { sessionId, spec, provider: providerName });
    counters.ticketConsumed++;

    // ── P2（2026-12-07）：提交闸（配额准入 §11 + 显存准入 §12.4）——票批了才进闸；
    //    拒了**账本不落行**（pre-submit 拒绝不进分母，m0_ledgers 同口径）。
    //    grant 的 release 在下方 finally（提交失败/异常/取消都走到；TTL 只兜崩溃）。
    // 2026-12-09 P1-1 修复（commit 2ee778a 的漏 await）：admissionGate 是**异步**函数，
    // 原写法 `const gateOut = requireDep(...)(...)` 拿到的是 Promise —— 闸的拒绝（QUOTA/
    // VRAM_DENIED）成 unhandled rejection 传不到调用方，`gateOut?.grant` 恒 undefined，
    // generateBody 照跑 ⇒ 闸名存实亡。补 await：拒了原码上抛、账本不落行（上方注释的口径
    // 这才成立）。拒了但 markActive 可能已做（配额闸在显存闸之前）⇒ 就地销账，不等别人。
    let gateOut = null;
    try {
      gateOut = await requireDep(deps.admissionGate, '提交闸（admissionGate：配额+显存准入，kernel.submissionGate 注入）')({
        sessionId, spec, estimate, provider: providerName, runId, idemKey, ticketId: ticket.id,
        // 去重（2026-12-08 用户裁决）：把主票动作传给闸——主票已含'第三方费用'时闸不再重复弹。
        mainActions: actions,
        // ask:true（1×~1.2×/并发满）且主票未覆盖 ⇒ 第二道确认票（'第三方费用'）；通道缺席时闸内 fail-closed 拒。
        // 本地免票（2026-12-09）：localExempt 在场 ⇒ 第二道票同样免（明说 local-exempt，不静默）。
        requestApproval: localExempt
          ? async () => ({ approved: true, actions: ['第三方费用'], decisionBy: 'local-exempt' })
          : (detail) => requestApproval(deps, ['第三方费用'], { ...detail, agent: meta.agent ?? null, callId: meta.callId ?? null, signal: meta.signal ?? null }),
      });
    } catch (e) {
      if (typeof deps.markQuotaIdle === 'function') {
        try { await deps.markQuotaIdle({ sessionId, runId }); } catch { /* 销账失败不推翻原拒绝 */ }
      }
      throw e;
    }
    counters.admissionGates++;

    // P2：账本落行 + 提交 + 收尾整体包进 try/finally —— finally 里 grant release +
    // 配额在途销账（成功/失败/取消都走到；release/markIdle 幂等，TTL 只兜崩溃）。
    // 结构是纯包裹：内部语句逐字不动，出错原样上抛（错误码/票面/账本行为不变）。
    try {
    return await generateBody({ args, meta, spec, provider, providerName, capability, runId, jobId, sessionId, estimate, idemKey, submit_hint, ticket, approved, gateOut, defaultsApplied });

    } catch (e) {
      // P0-4（2026-12-07）：失败落 failed 态。generateBody 已落 `queued` 行后任何一步抛错，
      // run 会停在非终态直到下次 boot 才被 orphan 扫描捞起（生命周期最大漏洞）。这里把
      // **已落行且非终态**的 run 补标 failed 再原样上抛——错误码/票面/账本行为不变，只补终态。
      // 判据：getRun 回行 + 非 TERMINAL_STATES + markRun 可用；补标自身再包一层 try（失败不推翻原错误）。
      try {
        const cur = typeof deps.getRun === 'function' ? await deps.getRun(runId) : null;
        if (cur && !TERMINAL_STATES.includes(cur.state) && typeof deps.markRun === 'function') {
          await deps.markRun(runId, 'failed', { error: String(e?.message || e) });
        }
      } catch { /* 补标失败不推翻原错误；原错误照常上抛 */ }
      throw e;
    } finally {
      if (typeof deps.releaseGrant === 'function') deps.releaseGrant(gateOut?.grant ?? null);
      if (typeof deps.markQuotaIdle === 'function') await deps.markQuotaIdle({ sessionId, runId });
    }
  }

  // generate 的主体（票批之后 → 返回 payload）。抽成内部函数只为让上面的 finally 罩住整段；
  // 参数全部显式传入，不闭包捕获可变状态（与 generate 同一作用域链，行为不变）。
  async function generateBody(a) {
    // 2026-12-09 修：defaultsApplied 在 266 行显式传入却漏了解构 ⇒ 自动补位分支（319 行
    // push + 320 行 log）撞 ReferenceError 被裸 catch 静默吞——补位本体（318 行）成功、
    // 明说（defaultsApplied/日志）静默丢失，正犯本仓防的"静默"病。补进解构即修。
    const { args, meta, spec, provider, providerName, capability, runId, jobId, sessionId, estimate, idemKey, submit_hint, ticket, approved, gateOut, defaultsApplied } = a;
    const ctx = args.__ctx || requireDep(deps.makeProviderCtx, 'ProviderCtx 装配（makeProviderCtx）')({ runId, jobId, sessionId, spec, signal: args.signal });
    // ── 模型下拉对账（2026-12-07）：providerParams.model ⇒ 工具线解析选定模型的
    // media_models 登记（sha256）注入 ctx.modelSelection，provider 的 compile/artifacts
    // 经 pickModel 消费（同一个 ctx）。未登记/无合法 sha ⇒ fail-loud（persist 闸门④
    // 同款对账前移——不给未登记模型出任务，也不拿登记模型的旧 sha 冒充）。
    const requestedModel = typeof spec.providerParams?.model === 'string' ? spec.providerParams.model.trim() : '';
    if (requestedModel) {
      const modelTable = args.__models || deps.models || deps.tables?.models;
      if (!modelTable || typeof modelTable.entries !== 'function') throw fail('DEPENDENCY_MISSING', `providerParams.model=${requestedModel} 覆写需要 media_models 表（deps.models 缺席）⇒ 拒`);
      const rows = (await modelTable.entries()).map(([, v]) => v);
      const row = rows.find((x) => x && (x.model === requestedModel || x.name === requestedModel));
      if (!row) throw fail('MODEL_MISSING', `选定模型 ${requestedModel} 不在 media_models 登记 ⇒ 不提交（先登记该权重的 sha256 再选）`, { candidates: rows.map((x) => x?.model).filter(Boolean) });
      const sha = typeof row.sha256 === 'string' && /^sha256:[0-9a-f]{64}$/.test(row.sha256.trim()) ? row.sha256.trim() : null;
      if (!sha) throw fail('MODEL_MISSING', `media_models 里 ${requestedModel} 没有合法 sha256 ⇒ 对不了账，不提交`, { model: requestedModel });
      ctx.modelSelection = { model: requestedModel, modelSha: sha };
    } else if (capability?.model && typeof capability.model === 'string' && capability.model.trim()) {
      // 2026-12-09：未显式给 model 时回落**能力矩阵自报的权重标签**（确定性身份，不是猜）：
      // media_models 恰有一条该标签登记且 sha 合法 ⇒ 注入 modelSelection（defaultsApplied
      // 只补缺纪律，返回里明说）。零条/多条 ⇒ 不补，留给 compile 响亮拒，不替用户挑。
      // 动机：video-gen 登记名是 h3 标签，ltx 配方不显式给 model 时血缘必落 null ⇒
      // 引擎白跑一趟再被落库闸拒（2026-12-08/09 实测连挂 5 次）。
      try {
        const modelTable = args.__models || deps.models || deps.tables?.models;
        if (modelTable && typeof modelTable.entries === 'function') {
          const want = capability.model.trim();
          const rows = (await modelTable.entries()).map(([, v]) => v).filter((x) => x && x.model === want);
          const sha = rows.length === 1 && typeof rows[0].sha256 === 'string' && /^sha256:[0-9a-f]{64}$/.test(rows[0].sha256.trim()) ? rows[0].sha256.trim() : null;
          if (sha) {
            ctx.modelSelection = { model: want, modelSha: sha };
            defaultsApplied.push('providerParams.model(auto)');
            log('info', `model 未显式给 ⇒ 按能力声明权重自动补位 ${want}（media_models 唯一登记 sha256=${sha.slice(7, 19)}…）`);
          }
        }
      } catch { /* 表缺席不补位——留给 compile 响亮拒 */ }
    }
    await emit({ kind: 'submit', ts: clock(), runId, provider: providerName, service: capability.service || providerName, sessionId, actor: meta.caller || 'tool' });

    // ── 参考图原图比例派生（2026-12-08 用户裁决；同日矩阵补足泛化到 image kind）：
    //    width/height 未给且有 ref ⇒ 按参考图 manifest 实测 dims 保比例派生（i2v/i2i 同纪律）；
    //    ref 缺实测 ⇒ 响亮拒不编数。显式给过 width/height ⇒ 尊重用户不派生。
    //    派生来源写日志（票面/manifest 对账可查）。
    if ((capability?.kind === 'video' || capability?.kind === 'image') && Array.isArray(spec.refAssets) && spec.refAssets.length) {
      const aspect = await resolveAspectDims(spec, async (id) => (tables.manifests ? await tables.manifests.get(id) : null));
      if (aspect?.derived) {
        spec.providerParams = aspect.spec.providerParams;
        // image kind（i2i）：qwen 节点按参考图比例×resolutionHint 预算反算 W×H ⇒
        // 派生尺寸折成预算（max 边）同时下发；width/height 保留给认它的引擎。
        if (capability.kind === 'image' && aspect.derived.width && aspect.derived.height) {
          spec.providerParams.resolutionHint = Math.max(aspect.derived.width, aspect.derived.height);
          log('info', `ref 原图比例派生 ${aspect.derived.srcW}×${aspect.derived.srcH} ⇒ ${aspect.derived.width}×${aspect.derived.height}（resolutionHint=${spec.providerParams.resolutionHint}）`);
        } else {
          log('info', `ref 原图比例派生 ${aspect.derived.srcW}×${aspect.derived.srcH} ⇒ ${aspect.derived.width}×${aspect.derived.height}`);
        }
      }
    }

    const task = provider.compile(spec, ctx);
    // 2026-12-09：注册表键（video-gen）≠ provider 内部名（video，PROVIDER_NAME）——对账闸
    // 原先只认注册表键，按能力矩阵票面传 video-gen 必被判"后端偷换"（实测 BAD_SPEC）。
    // 两种写法是同一身份，一并放行。
    assertNoSubstitution({ spec, task, capability, providerName, providerInternalName: provider?.name, expectedRecipe: task.recipe?.sha16 });

    // ── 账本先行（§2.5：`ctx.jobs` 只是索引，`media_runs`/`media_stats` 才是事实）─────
    // 提交**之前**先落一条 `queued`：掉电/崩溃后 boot 才找得到这条在途 run（§3.2-5 的重放判据
    // 就吃它）。宿主没接账就 DEPENDENCY_MISSING —— 不落账的"成功"等于没发生，不许静默放过。
    const ledger = {
      put: deps.recordRun || deps.putRun,
      mark: deps.markRun,
      attach: deps.attachExternalId,
      usage: deps.recordUsage,
      refs: deps.registerRefPaths,
    };
    requireDep(ledger.put, 'media_runs 写入（recordRun/putRun）—— 不落账的生成不算成功（§2.5）');

    // ── P0-5（2026-12-07）：幂等提交——同 idemKey 已产出/在途 ⇒ 复用，**不再烧一次 GPU** ──
    // §3.2-5 重放判定：调用方带稳定 clientRequestId（idemKey=idem-<clientRequestId>）重放时，
    // 若账本里已有同 idemKey 的 run 且【已 succeeded 带产物】或【在途非终态有 externalId】，
    // 直接复用它的产物/runId，不再 submit。生产 runId 随机 ⇒ 不能按 runId 查
    // （queue.submitIdempotent 那条路命不中），故按 idemKey 遍历 runs 表（表有界：终态 30 天
    // 归档 archiveOldRuns，遍历成本可控）。**判据不能要求 externalId 非空**：直取型（inline）
    // 契约规定无 externalId，若拿它当门槛 inline 重放就永远命不中、照样烧 GPU（夹具实测抓到）。
    // failed/cancelled 一律往下走新提交（失败可重试是本分）。
    if (typeof tables.runs === 'object' && tables.runs && typeof tables.runs.entries === 'function') {
      for (const [, prior] of await tables.runs.entries()) {
        if (!prior || prior.idemKey !== idemKey) continue;
        const done = prior.state === 'succeeded' && Array.isArray(prior.artifacts) && prior.artifacts.length > 0;
        const inFlight = !TERMINAL_STATES.includes(prior.state) && !!prior.externalId;
        if (!done && !inFlight) continue;
        await emit({ kind: 'submit', ts: clock(), runId: prior.runId, provider: providerName, service: capability.service || providerName, sessionId, actor: meta.caller || 'tool', outcome: 'deduped', rule: `idemKey=${idemKey}` });
        const priorSummary = {
          kind: spec.kind, prompt: String(spec.prompt || '').slice(0, 200), provider: providerName,
          model: capability.model, dispatch: prior.dispatch ?? 'queued', externalId: prior.externalId ?? null,
          ticketId: ticket.id, estimate, approvedBy: approved.decisionBy || null, idemKey,
        };
        const dedupPayload = { tool: 'media_generate', ok: true, summary: priorSummary, assetIds: prior.artifacts ?? [], runId: prior.runId, jobId: prior.jobId ?? prior.runId, bytesBudget: RETURN_LIMIT_BYTES, deduped: true, note: `idemKey=${idemKey} 已${done ? '产出' : '在途'}，复用 run=${prior.runId}（未再烧 GPU）` };
        return boundReturn(dedupPayload, { limit: RETURN_LIMIT_BYTES, tempDir: deps.tempDir, crypto: deps.crypto, log }).value;
      }
    }

    const runRow = {
      runId, jobId, sessionId,
      owner: args.owner || deps.owner || sessionId || 'dsh-local',
      turn: Number.isInteger(args.turn) ? args.turn : (meta.turn ?? 1),
      toolCallId: meta.toolCallId || runId,
      provider: providerName,
      service: capability.service || providerName,
      endpoint: task.endpoint ?? null,
      scene: args.scene ?? deps.scene ?? null,
      // §2.6 的 recipe 块。**不许**在 run 行上再写 kind/model/modelSha/recipeSha16：
      // 那是 manifest 血缘 + `media_models.refs` 的地盘，两处各写一份＝两个真相（review 必打回）。
      recipe: {
        id: task.recipe?.id ?? task.recipe?.sha16 ?? capability.recipe ?? 'n/a',
        sha16: task.recipe?.sha16 ?? null,
        comfyCommit: task.recipe?.comfyCommit ?? null,
        customNodeVersions: task.recipe?.customNodeVersions ?? null,
      },
      idemKey,
      attempt: Number.isInteger(args.attempt) ? args.attempt : 1,
      dispatch: submit_hint ?? 'queued',
      state: 'queued',
    };
    await ledger.put(runRow);
    counters.runsRecorded++;
    // M2-02 接线①（§2.6a）：provider.compile 过 consent 门后挂出的声纹参考（task.voiceprintRefs），
    // 这里回填 refPaths 并打 72h TTL（VOICEPRINT_REF_TTL_MS，经 deps.voiceprintRefTtlMs 注入——
    // tools 不 import core，避免 kernel→tools 的单向依赖倒灌）。engine 由 compile 给（＝service 词），
    // expiresAt 由账本按 ttlMs 算（core 不许自填）。**登记在提交之前**：掉电后 boot 对账仍看得到
    // 这条在途 run 的参考音频追踪；submit 失败也不丢追踪（下轮 sweep 照扫）。
    if (Array.isArray(task.voiceprintRefs) && task.voiceprintRefs.length && typeof ledger.refs === 'function') {
      const vpTtl = Number.isFinite(deps.voiceprintRefTtlMs) && deps.voiceprintRefTtlMs > 0 ? deps.voiceprintRefTtlMs : 72 * 3600_000;
      await ledger.refs(runId, task.voiceprintRefs, { ttlMs: vpTtl });
    }
    // 状态机由账本裁决（`ledgers/vocab.mjs:STATE_TRANSITIONS` 是唯一裁判表）：这里只按
    // queued → submitted → running → succeeded 的顺序推，跳步会让账本直接 BAD_SPEC。
    const mark = async (state, patch = {}) => {
      if (typeof deps.markRun !== 'function') return null; // 装配点没给状态机时由 putRun 自己收口
      counters.transitions++;
      return deps.markRun(runId, state, patch);
    };

    const submitFn = requireDep(provider.submit?.bind(provider), 'provider.submit');
    const runSubmit = async () => submitFn(task, ctx);
    // `ms` 必须是有限数：NaN 传进 setTimeout 等于**没有超时**（要么立刻炸要么永远挂着），
    // 表现是"提交卡死也不判 TIMEOUT"。来源不可信就在此收口，不指望调用方替我们判 NaN。
    const submitMs = Number.isFinite(estimate.wallMs) ? estimate.wallMs + 2000 : 30_000;
    const submit = deps.withTimeout
      ? await deps.withTimeout({ provider, runId, providerCtx: ctx, ms: submitMs, work: runSubmit })
      : await runSubmit();
    counters.submits++;
    if (submit?.dispatch === 'queued' && !submit.externalId) {
      throw fail('BAD_SPEC', `${providerName} 声明 dispatch:queued 却没回 externalId → 无法记账，掉电后会变孤儿，拒`);
    }
    if (submit?.dispatch === 'inline' && submit.externalId) {
      throw fail('BAD_SPEC', `${providerName} 直取型却回了 externalId → 契约不符（直取型无 externalId、无 watch）`);
    }

    const dispatch = submit?.dispatch ?? 'queued';
    // `externalId` 与 `externalIdKind` **必须成对**（账本机判：有 id 没 kind → missing；
    // kind≠none 却没 id → inconsistent）。直取型没有 id，也要显式写 `none`，
    // 因为"确认没有"和"没观测"是两件事，掉电后 boot 对账就靠这一格分辨。
    if (typeof ledger.attach === 'function') {
      const kind = submit?.externalId ? (capability.externalIdKind || 'request_id') : 'none';
      await ledger.attach(runId, submit?.externalId ?? null, kind);
    }
    await mark('submitted', { dispatch });

    // handle 除 id 外还带 submit 交回的身份位（mode/refAssets/model/modelSha/seed/recipeId）：
    // artifacts() 的血缘（lineageBits）从这里取权重身份——只递 externalId 会让 modelSha 落 null，
    // persist 闸门④ 拒落（2026-12-08 活体实证）。
    const handle = {
      runId, jobId, externalId: submit?.externalId, inline: submit?.handle?.inline,
      mode: submit?.mode ?? null, refAssets: submit?.refAssets ?? [],
      model: submit?.model ?? null, modelSha: submit?.modelSha ?? null,
      seed: submit?.seed ?? null, recipeId: submit?.recipeId ?? null,
    };
    await mark('running');
    // queued 型（dispatch:'queued' 且 provider 有 poll 面）⇒ 先轮询到终态再取件：
    // submit 只拿到 task_id，音频/图像不在应答里；直接 artifacts 会在任务还在跑时
    // 撞 PEER_CONTRACT（query_result 没有音频引用）。2026-12-06 活体探针实证。
    // inline/直取型与无 poll 面的 provider 行为不变（照旧直接 artifacts）。
    if (dispatch === 'queued' && typeof provider.poll === 'function' && submit?.externalId) {
      const pollMs = Number.isFinite(deps.pollIntervalMs) && deps.pollIntervalMs > 0 ? deps.pollIntervalMs : 5000;
      const pollMaxMs = Number.isFinite(deps.pollMaxMs) && deps.pollMaxMs > 0 ? deps.pollMaxMs : 600_000;
      const sleep = typeof deps.sleep === 'function' ? deps.sleep : (ms) => new Promise((r) => setTimeout(r, ms));
      const t0 = clock();
      let last = null;
      for (;;) {
        last = await provider.poll(submit.externalId, ctx);
        if (last?.state === 'succeeded' || last?.state === 'failed') break;
        if (clock() - t0 > pollMaxMs) throw fail('PEER_CONTRACT', `${providerName} 轮询超 ${pollMaxMs}ms 仍无终态（末次 state=${last?.state ?? '未知'}）⇒ 不猜成功、不出卡`, { retryable: true });
        await sleep(pollMs);
      }
      await emit({ kind: 'poll', ts: clock(), runId, provider: providerName, sessionId, state: last.state, percent: last.percent ?? null, actor: meta.caller || 'tool' });
      if (last.state === 'failed') {
        throw fail('PEER_CONTRACT', `${providerName} 任务终态 failed：${last.note || last.snapshot?.error || '对端未给原因'}（run=${runId}）`, { peer: true });
      }
    }
    const rawArts = await requireDep(provider.artifacts?.bind(provider), 'provider.artifacts')(handle, ctx);
    // 信封形态（{artifacts:[…], cacheReplay, …}：comfyui/video-gen provider 的现实出货面，
    // §2.2 闸门已严校验内层数组）⇒ 取内层数组走后续流程；信封元数据由下面的缓存回放分支按需消费。
    const envelope = rawArts && !Array.isArray(rawArts) && Array.isArray(rawArts.artifacts) ? rawArts : null;
    const artifacts = envelope ? envelope.artifacts : rawArts;
    if (!Array.isArray(artifacts)) throw fail('BAD_SPEC', `${providerName}.artifacts 返回面既不是数组也不是信封（{artifacts:[]}）→ 不产占位、不"记成成功"`);
    if (!artifacts.length) {
      // 缓存回放（全节点 execution_cached 命中）＝不算一次生成：先落 settle{rule:'CACHE_REPLAY'}
      // 归因（指标分母据此剔除），再按"没交回产物"照旧拒——state 不进 succeeded、不落资产，
      // 失败码不新增（与 ledgers/runs_ledger.mjs:commitGeneration 同口径）。
      if (envelope?.cacheReplay === true) {
        await emit({ kind: 'settle', ts: clock(), runId, provider: providerName, sessionId, rule: 'CACHE_REPLAY', outcome: 'cache_replay', actor: meta.caller || 'tool' });
      }
      throw fail('BAD_SPEC', `${providerName}.artifacts 没交回产物${envelope?.cacheReplay === true ? '（全节点缓存回放：不计一次生成，见账本 settle CACHE_REPLAY）' : ''} → 不产占位、不"记成成功"`);
    }

    const assemble = requireDep(deps.assembleManifest, 'AssetManifest 生产者矩阵（assembleManifest）');
    const persist = requireDep(deps.persistArtifact, '落库闸门（persistArtifact）');
    const assetIds = [];
    for (const bits of artifacts) {
      const manifest = assemble({ spec, bits, run: { runId, jobId, sessionId, toolCallId: meta.toolCallId || runId, ticketId: ticket.id }, usage: submit?.usage });
      const r = await persist({ bytes: bits.bytes, bytesPath: bits.bytesPath, manifest, models: args.__models || deps.models, runId });
      if (!r?.assetId) throw fail('BAD_SPEC', 'persistArtifact 没回 assetId → 记账断链，拒');
      assetIds.push(r.assetId);
    }

    // 取产物前 → running；usage 按 §2.6 的 per-field source 形状交（**0 只在 source==='measured'
    // 时合法**，provider 报 0 又不声明 measured 就让它响 PLACEHOLDER_ZERO，不在工具层抹平）。
    const { usage, source } = usagePair(submit);
    if (typeof ledger.usage === 'function') await ledger.usage(runId, usage, source);
    else if (usage.gpuMs != null || usage.queueWaitMs != null) {
      throw fail('DEPENDENCY_MISSING', '有 usage 却没注入 recordUsage → 两本账会缺观测，拒（不许只写 run 不写 usage）');
    }
    await mark('succeeded', { artifacts: assetIds });
    counters.runsSettled++;
    // P2（2026-12-07）：成功扣费（配额账）。失败路径不扣——消耗没发生；
    // chargeFailedRerun 的"失败回队重跑也计"语义归 reroll 线（cards.mjs chargeReroll）。
    // idemKey 去重在 QuotaGuard 内；扣费失败不推翻生成结论，但响亮落日志（两本账缺一本＝坏账）。
    if (typeof deps.chargeQuota === 'function') {
      await deps.chargeQuota({ sessionId, idemKey, usage: { gpuMs: submit?.usage?.gpuMs ?? null, vramPeakMiB: usage.vramPeakMiB ?? null }, runId, provider: providerName, rerun: false });
    }
    if (typeof ledger.refs === 'function') {
      // refPaths 项必须是 `{path, engine}`，`expiresAt` **由账本按 ttlMs 算**（core 不许自填：
      // tempRef 的过期时刻是账本的事实，不是 provider 自报的）。provider 只报 path。
      const entries = artifacts
        .map((a) => ({ path: a.path ?? a.bytesPath, engine: a.engine ?? capability.service ?? providerName }))
        .filter((e) => typeof e.path === 'string' && e.path.length && typeof e.engine === 'string' && e.engine.length);
      if (entries.length) await ledger.refs(runId, entries, { ttlMs: deps.tempRefTtlMs ?? 15 * 60_000 });
    }
    await emit({ kind: 'settle', ts: clock(), runId, provider: providerName, sessionId, outcome: 'success', actor: meta.caller || 'tool', gpuMs: submit?.usage?.gpuMs ?? null });
    if (spec.delivery?.publish) {
      // 发布是另一道闸门（M0-17）：三件套不齐 → PUBLISH_BLOCKED，工作区不留文件
      await requireDep(deps.publish, '发布闸门（publish）')({ assetId: assetIds[0], workspace: args.workspace || deps.workspace, actor: meta.caller || 'tool', naming: spec.delivery.naming, dir: spec.delivery.dir });
    }

    const summary = {
      kind: spec.kind,
      prompt: String(spec.prompt || '').slice(0, 200), // 摘要只带前 200 字节，绝不把长文本塞进工具返回
      provider: providerName,
      model: capability.model,
      dispatch: submit?.dispatch ?? 'queued',
      externalId: submit?.externalId ?? null,
      ticketId: ticket.id,
      estimate,
      approvedBy: approved.decisionBy || null,
      idemKey,
    };
    // 2026-12-08 会话内轻量版：偏好补齐/回写都**明说**（不做静默套用）。
    // defaultsApplied：本次哪些字段来自偏好而非显式输入；prefsSaved：回写是否落盘。
    if (Array.isArray(a.defaultsApplied) && a.defaultsApplied.length) summary.defaultsApplied = a.defaultsApplied;
    if (typeof deps.prefs?.remember === 'function') {
      try {
        // 2026-12-09：回写归一成注册表键（调用方可能传内部名 video；不归一 ⇒ 下次 resolve
        // 的 entries 对不上，存了也白存——2026-12-09 实测 prefs 行 provider:"video"）。
        let canonicalProvider = providerName;
        try {
          for (const [k, p] of deps.providers?.entries?.() ?? []) {
            if (k === providerName || p?.provider?.name === providerName || p?.name === providerName) { canonicalProvider = k; break; }
          }
        } catch { /* 注册表缺席 ⇒ 原样回写 */ }
        const saved = await deps.prefs.remember({
          sessionId, kind: spec.kind, provider: canonicalProvider, model: capability.model ?? null,
          providerParams: spec.providerParams ?? null, render: spec.render ?? null, delivery: spec.delivery ?? null,
        });
        if (saved) summary.prefsSaved = true;
      } catch (e) { log('warn', `prefs 回写失败（不改变生成结论）：${e?.message || e}`); }
    }
    const payload = { tool: 'media_generate', ok: true, summary, assetIds, runId, jobId, bytesBudget: RETURN_LIMIT_BYTES };
    return boundReturn(payload, { limit: RETURN_LIMIT_BYTES, tempDir: deps.tempDir, crypto: deps.crypto, log }).value;
  }

  // ── media_job ─────────────────────────────────────────────────────────
  async function job(args = {}, meta = {}) {
    const action = args.action;
    if (!JOB_ACTIONS.includes(action)) throw fail('BAD_SPEC', `media_job 未知 action：${action}（只认 ${JOB_ACTIONS.join('|')}）`);
    const runs = tables.runs;
    if (action === 'read') {
      const offset = args.offset ?? args.from;
      if (!Number.isInteger(offset) || offset < 0) {
        // **禁整读**：不带游标就是 BAD_SPEC —— 不"只回尾窗"糊过去（静默降级的一种），
        // 也不许让宿主靠"没报错"判绿。被拒的次数字面记在 fullReadBlocked，放行数 fullRead 恒 0。
        counters.fullReadBlocked++;
        throw fail('BAD_SPEC', `media_job{read} 只能 readAt 续读：必须带整数 offset 游标（禁整读；收到 ${JSON.stringify(args.offset ?? args.from)}）`, { jobId: args.jobId ?? null });
      }
      const limit = args.limit ?? 4096;
      if (!Number.isInteger(limit) || limit < 1 || limit > JOB_READ_MAX) {
        throw fail('BAD_SPEC', `media_job{read} 的 limit 必须是 1..${JOB_READ_MAX} 的整数（收到 ${JSON.stringify(args.limit)}）`);
      }
      counters.readAtCalls++;
      const rec = jobOutput.get(args.jobId) || { bytes: Buffer.alloc(0), readAtCalls: 0 };
      rec.readAtCalls++;
      jobOutput.set(args.jobId, rec);
      const slice = rec.bytes.subarray(offset, offset + limit);
      return { tool: 'media_job', action, ok: true, mode: 'readAt', offset, limit, cursor: offset + slice.length, text: slice.toString('utf8'), eof: offset + slice.length >= rec.bytes.length };
    }
    if (action === 'list') {
      if (!runs) throw fail('DEPENDENCY_MISSING', 'media_runs 表未注入（runs 表由 core 的 M0-04 提供）');
      const ids = await runs.keys();
      const out = [];
      for (const id of ids.slice(0, 200)) {
        const r = await runs.get(id);
        if (!r) continue;
        if (args.sessionId && r.sessionId !== args.sessionId) continue;
        if (args.state && r.state !== args.state) continue;
        // kind 走 manifest 血缘 join（§2.6 run 表**不许**有 kind 字段——RUN_FIELDS 白名单，
        // 写上去即漂移、putRun 打 warn）。run.artifacts 是产物 assetId 列表（合法字段），
        // 每个 assetId 去 media_manifests 取 kind（manifest 是产物侧唯一真相）。
        // 在途 run（无 artifacts / 表未注入）→ null，面板诚实显"未知"，不编。
        let kind = null;
        if (Array.isArray(r.artifacts) && r.artifacts.length && tables.manifests) {
          for (const aid of r.artifacts) {
            const m = await tables.manifests.get(aid);
            if (m && m.kind) { kind = m.kind; break; }
          }
        }
        // 批次 D（2026-12-08 UX）：failure 随行走——run 表本就带 failure（RUN_FIELDS
        // 合法字段，core 在 IPC 失败/超时路径落 {code,stage,message}），队列页要
        // 把失败原因如实上屏就得下发它；缺席 ⇒ null（面板不渲染失败行，不造词）。
        out.push({ runId: r.runId ?? id, state: r.state, kind, provider: r.provider ?? null, externalId: r.externalId ?? null, updatedAt: r.updatedAt ?? null, failure: r.failure ?? null });
      }
      // P1-4（2026-12-08）：近实时更新的服务端下发节奏（device-manager 同款——
      // Host 统一下发，客户端只夹取不各写一份）。panelMs＝页签静默轮询间隔，
      // badgeMs＝dock 计数刷新间隔。行字段锚点（ANCHORS.jobs）不动，只加信封键。
      return { tool: 'media_job', action, ok: true, jobs: out.slice(0, args.limit ?? 50), truncated: out.length > (args.limit ?? 50), poll: { panelMs: JOB_POLL_PANEL_MS, badgeMs: JOB_POLL_BADGE_MS } };
    }
    if (action === 'get') {
      const id = args.runId || args.jobId;
      if (!id) throw fail('BAD_SPEC', 'media_job{get} 需要 runId 或 jobId');
      const run = runs ? await runs.get(id) : null;
      if (!run) throw fail('BAD_SPEC', `作业 ${id} 不存在（不猜状态、不编进度）`);
      const rec = jobOutput.get(id);
      return boundReturn(
        { tool: 'media_job', action, ok: true, run, outputBytes: rec ? rec.bytes.length : 0, readAtCalls: rec?.readAtCalls ?? 0 },
        { limit: RETURN_LIMIT_BYTES, tempDir: deps.tempDir, crypto: deps.crypto, log },
      ).value;
    }
    // cancel：**幂等**。真取消动作在 provider / core 兜底这边，**记账在账本那边**：
    // `ledgers.cancelRun()` 自己写 `media_stats{kind:'cancel'}` 并对终态 run 返回 `applied:false`
    // 且不写事件 —— 所以这里**不再补写 cancel 事件**（写两次＝取消率翻倍，§17.2 直接失真）。
    const id = args.runId || args.jobId;
    if (!id) throw fail('BAD_SPEC', 'media_job{cancel} 需要 runId 或 jobId');
    const mode = args.mode === 'soft' ? 'soft' : 'hard';
    if (!['soft', 'hard'].includes(args.mode ?? 'hard')) throw fail('BAD_SPEC', `cancel mode 只认 soft|hard（收到 ${args.mode}）`);
    const seen = cancelSeen.get(id);
    if (seen) {
      counters.duplicateCancels++;
      return { tool: 'media_job', action, ok: true, runId: id, mode, applied: seen.result?.applied ?? true, duplicate: true, note: '重复 cancel：no-op（幂等，不追加第二条事件）', firstAt: seen.at };
    }
    counters.cancels++;
    const run = typeof deps.getRun === 'function' ? await deps.getRun(id) : (runs ? await runs.get(id) : null);
    // 真取消：provider 有 cancel 就走它；直取型/没 cancel 的一律走 core 硬超时兜底（写 TIMEOUT 口径）
    let cancelAction = { applied: false, note: 'no controller', timeoutFallback: false };
    if (run?.externalId && deps.providers) {
      const provider = deps.providers instanceof Map ? deps.providers.get(run.provider) : deps.providers?.[run.provider];
      if (provider?.cancel) {
        cancelAction = await provider.cancel(run.externalId, mode, args.__ctx || {});
      } else if (typeof deps.withTimeout === 'function') {
        cancelAction = await deps.withTimeout({ provider, runId: id, externalId: run.externalId, ms: 300, work: async () => ({ applied: true, note: '超时兜底（直取型无 cancel，走 core 硬超时）', timeoutFallback: true }) });
      }
    }
    // P0-3（2026-12-07）：存**真结果对象** cancelAction（原存字符串 action='cancel'，
    // 令重复 cancel 分支 `seen.result?.applied` 恒 undefined、`?? true` 兜成永远 applied:true）。
    cancelSeen.set(id, { at: clock(), mode, result: cancelAction });
    // `cancelledBy` 只认 `user|core`（provider 不许认领取消）；兜底发起的一律归 core，
    // 否则 §17.2 的取消率会把 core 的兜底算到用户头上。
    const fromCore = args.source === 'core_timeout' || cancelAction?.timeoutFallback === true;
    let recorded = null;
    if (typeof deps.cancelRun === 'function') {
      recorded = await deps.cancelRun({
        runId: id, run, mode, applied: !!cancelAction?.applied,
        cancelledBy: fromCore ? 'core' : 'user',
        reason: args.reason || (fromCore ? 'core_timeout_fallback' : 'user_cancel'),
        timeoutFallback: !!cancelAction?.timeoutFallback, caller: meta.caller,
      });
    } else {
      // 没接账本才由我们补事件（接了就是账本写，两边都写＝双记账）
      await emit({ kind: 'cancel', ts: clock(), runId: id, cancelledBy: fromCore ? 'core' : 'user', provider: run?.provider ?? null, mode, outcome: 'cancelled' });
    }
    const applied = recorded && 'applied' in recorded ? !!recorded.applied : !!cancelAction?.applied;
    const duplicate = recorded?.statEvent == null && (recorded?.note ? /终态|不重复计/.test(String(recorded.note)) : false);
    return { tool: 'media_job', action, ok: true, runId: id, mode, applied, duplicate, note: recorded?.note ?? cancelAction?.note ?? null, timeoutFallback: !!cancelAction?.timeoutFallback, cancelledBy: fromCore ? 'core' : 'user' };
  }

  // ── media_asset ───────────────────────────────────────────────────────
  async function asset(args = {}, meta = {}) {
    const action = args.action;
    if (!ASSET_ACTIONS.includes(action)) throw fail('BAD_SPEC', `media_asset 未知 action：${action}（只认 ${ASSET_ACTIONS.join('|')}）`);
    if (action === 'ingest') {
      // 上传/拍照入库（2026-12-08 用户要求）：面板字节流 → 资产库（i2v/i2i 参考图来源之一）。
      // 落库闸复用 persistArtifact：id/sha/bytes 按字节流实测；生产 kernel 的 probeMedia
      // 量 width/height/durationS（②b 核心实测义务）；测不出报 null，不编数。
      // 2026-12-11 用户裁决：多模参考图字节是苦力活，不让推理上下文搬——三源选一：
      //   bytesBase64＝面板字节流（GUI→宿主 HTTP 直送，本就不经过推理）；
      //   path＝宿主磁盘绝对路径（宿主侧直读）；attachmentId＝宿主附件对象（宿主侧直读）。
      // 推理侧永远只传引用（id/路径），字节不过模型上下文；压缩裁剪是 provider 固有逻辑。
      const mimeArg = typeof args.mime === 'string' ? args.mime.trim() : '';
      const b64 = typeof args.bytesBase64 === 'string' ? args.bytesBase64.trim() : '';
      const pathArg = typeof args.path === 'string' ? args.path.trim() : '';
      const attArg = typeof args.attachmentId === 'string' ? args.attachmentId.trim() : '';
      const srcCount = [b64, pathArg, attArg].filter(Boolean).length;
      if (srcCount !== 1) throw fail('BAD_SPEC', `media_asset{ingest} 入库源三选一：bytesBase64／path／attachmentId（实得 ${srcCount} 个）`);
      const INGEST_MAX_BYTES = 32 * 1024 * 1024;
      let bytes, sourceTag, evidenceTag, providerTag;
      if (b64) {
        bytes = Buffer.from(b64, 'base64');
        if (!bytes.length) throw fail('BAD_SPEC', 'bytesBase64 解码为空壳——拒入库');
        sourceTag = args.source === 'camera' ? 'panel-camera' : 'panel-upload';
        evidenceTag = `panel:${args.source === 'camera' ? 'camera' : 'upload'}`;
        providerTag = 'host-upload';
      } else if (pathArg) {
        if (!path.isAbsolute(pathArg)) throw fail('BAD_SPEC', `ingest path 须宿主绝对路径（实得：${pathArg}）`);
        let st = null;
        try { st = fs.statSync(pathArg); } catch { /* 往下响亮拒 */ }
        if (!st || !st.isFile()) throw fail('BAD_SPEC', `ingest path 不存在或不是文件：${pathArg}`);
        if (st.size > INGEST_MAX_BYTES) throw fail('BAD_SPEC', `ingest path 超 32MB 上限（${st.size}B）`);
        bytes = fs.readFileSync(pathArg);
        sourceTag = 'host-file'; evidenceTag = `host-file:${pathArg}`; providerTag = 'host-file';
      } else {
        const hex = attArg.replace(/^sha256[-:]/, '');
        if (!/^[0-9a-f]{64}$/.test(hex)) throw fail('BAD_SPEC', `attachmentId 形状不合（sha256-<64hex> 或裸 64hex；实得：${attArg.slice(0, 40)}）`);
        const f = path.join(os.homedir(), '.dsh', 'attachments', 'v1', 'objects', hex.slice(0, 2), hex);
        if (!fs.existsSync(f)) throw fail('BAD_SPEC', `宿主附件对象不在册：${f}`);
        bytes = fs.readFileSync(f);
        if (bytes.length > INGEST_MAX_BYTES) throw fail('BAD_SPEC', `ingest attachment 超 32MB 上限（${bytes.length}B）`);
        sourceTag = 'host-attachment'; evidenceTag = `host-attachment:${hex.slice(0, 12)}`; providerTag = 'host-attachment';
      }
      const mime = mimeArg || sniffImageMime(bytes);
      if (!/^image\//.test(mime)) throw fail('BAD_SPEC', `media_asset{ingest} 需要 mime image/* 或可嗅探图像字节（实得：${mime || '空'}）`);
      const persist = requireDep(deps.persistArtifact, '落库闸门（persistArtifact）');
      const runId = `ing${Date.now().toString(36)}`;
      const now = Date.now();
      const sessionId = args.sessionId || meta.sessionId || null;
      const manifest = {
        id: 'sha256:RECOMPUTED',
        kind: 'image',
        mime,
        bytes: bytes.length,
        width: null, height: null, durationS: null, fps: null,
        reported: { bytes: bytes.length, dims: null, duration: null },
        preview: { poster: null, thumbs: null, waveform: null },
        lineage: {
          jobId: runId, sessionId, turn: meta.turn ?? 1, toolCallId: meta.toolCallId || runId,
          provider: providerTag, service: null, recipe: null, recipeSha16: null, comfyCommit: null,
          customNodeVersions: null, graphHash: null, promptHash: null, model: null, modelSha: null,
          seed: null, params: { source: sourceTag }, parentAssets: null,
        },
        truth: { stub: false, placeholder: false, kindStub: false, degradation: false, degradationNotice: null, notes: [], mismatch: [] },
        compliance: {
          aiLabel: true, watermark: false, licenseModel: 'unknown', licenseUsage: 'unknown', music: null,
          consent: { granted: true, scope: ['store', 'render'], evidenceRef: `${evidenceTag}:${now}`, grantedAt: now, revokedAt: null },
          visibility: 'private', ttlMs: null, purgedAt: null,
        },
        evidence: { host: 'dsh-media-core', externalId: runId, wallMs: null, warmMs: null, out: null, attestRef: null },
        usage: { gpuMs: null, vramPeakMiB: null, vramMs: null, queueWaitMs: null, source: { gpuMs: null, vramPeakMiB: null, vramMs: null, queueWaitMs: null } },
        delivery: { publishedTo: null, publishedAt: null, aiLabeled: true, licenseCleared: false },
      };
      const r = await persist({ bytes, manifest, models: deps.models, runId });
      if (!r?.assetId) throw fail('BAD_SPEC', 'persistArtifact 没回 assetId → 记账断链，拒');
      await emit({ kind: 'ingest', ts: clock(), actor: meta.caller || 'panel', sessionId, runId, assetId: r.assetId });
      log('info', `ingest 入库 ${r.assetId}（${mime}，${bytes.length}B，${sourceTag}）`);
      return boundReturn({ tool: 'media_asset', action, ok: true, assetId: r.assetId, deduped: !!r.deduped, cacheReplay: !!r.cacheReplay, mismatch: r.mismatch || [] }, { limit: RETURN_LIMIT_BYTES, tempDir: deps.tempDir, crypto: deps.crypto, log }).value;
    }
    if (action === 'get') {
      const id = args.assetId;
      if (!id) throw fail('BAD_SPEC', 'media_asset{get} 需要 assetId');
      if (tables.deleted) {
        const tomb = await tables.deleted.get(id);
        if (tomb) throw fail('GHOST_ASSET', `资产 ${id} 已在 ${tomb.deletedAt} 被回收（墓碑在，文件已物理删）→ 不是"删除成功"，也不返回半截元数据`);
      }
      const m = tables.manifests ? await tables.manifests.get(id) : null;
      if (!m) throw fail('BAD_SPEC', `资产 ${id} 不存在（不猜内容）`);
      // ── card_shown 写入侧去重（M1-12 / §2.10 ③：每卡恰好 1 条）────────────────
      // 键选择：优先 runId（读取侧 metrics.mjs:72-73 就按 runId 对账，写读同一把键），
      // 无 runId 的资产退回 assetId。预取/来回滚动再 get 同一张卡 → 只认第一条：
      //   · 账本（events 表）里该卡 card_shown 恰好 1 条（M1-12 判据数的是账本事件数）；
      //   · counters.cardShown 与账本同口径（＝曝光过的卡数）——它叫 cardShown 不叫
      //     getCalls，跟着每次 get 涨就是"调用计数冒充曝光计数"，两本账对不上。
      // 注意：这是写入侧的**每卡一次**保证，不是"真正首次可见渲染"的证明 ——
      // 可见性判定（进入可视区且停留 ≥300 ms）在浏览器侧，Node 验收环境测不了（诚实 skip）。
      const shownKey = m.runId != null ? `run:${m.runId}` : `asset:${id}`;
      if (cardShownSeen.has(shownKey)) {
        // 重复取用：不再 emit、不再 ++（账本与计数都保持"每卡 1 条"），但留痕可审计。
        const first = cardShownSeen.get(shownKey);
        counters.cardShownRepeat++;
        log('stat', `card_shown 去重：${shownKey} 已曝光于 ${first.ts}，本次 get 不重复计数`);
      } else {
        if (cardShownSeen.size >= CARD_SHOWN_SEEN_MAX) {
          // 有界保护：按写入序淘汰最旧一键（Map 迭代序＝插入序）。淘汰只影响"该卡若再
          // 被 get 会不会补发第二条"——正常会话到不了这个量级；真到了，宁可漏一条旧卡的
          // 补发，也不让闭包无限增长（与 jobOutput 的 1 MiB 环同一思路：有界优先）。
          const oldest = cardShownSeen.keys().next().value;
          cardShownSeen.delete(oldest);
        }
        const ts = clock();
        cardShownSeen.set(shownKey, { ts, runId: m.runId ?? null });
        counters.cardShown++;
        await emit({ kind: 'card_shown', ts, actor: meta.caller || 'tool', sessionId: m.lineage?.sessionId ?? null, runId: m.runId ?? null });
      }
      return boundReturn(
        { tool: 'media_asset', action, ok: true, assetId: id, summary: { mime: m.mime, bytes: m.bytes, width: m.width, height: m.height, durationS: m.durationS ?? null, sha256: String(m.id).replace(/^sha256:/, ''), truth: m.truth, compliance: m.compliance ? { aiLabel: m.compliance.aiLabel, watermark: m.compliance.watermark, visibility: m.compliance.visibility } : null,
          // 2026-12-09 APK 劫持下载接线：与 list items 同三字段（get 单件同权）。
          fsPath: deps.objectsDir ? path.join(deps.objectsDir, colonIdOf(id).slice(7, 9), colonIdOf(id)) : null,
          exportPath: ensureExportLink(deps.objectsDir, id, m.mime),
          downloadName: exportLinkName(id, m.mime) } },
        { limit: RETURN_LIMIT_BYTES, tempDir: deps.tempDir, crypto: deps.crypto, log },
      ).value;
    }
    if (action === 'list') {
      if (!tables.manifests) throw fail('DEPENDENCY_MISSING', 'media_assets 表未注入（由 core 的 M0-04 提供）');
      // W1⑤（2026-12-09，场景创作 §5.10）：role/scene 过滤参数——**走索引**（kernel 线注入
      // tables.byRole/byScene 时），全扫过滤降级为兜底路径（Host 侧查询，不下沉客户端）。
      // 词表校验：deps.assetRoleValues 注入才校（工具线不 import core——单向依赖纪律）；
      // 落库闸已把词表外 role 拦在写路径（persist.mjs ③b BAD_SPEC），读路径缺词表面不假装校。
      const roleFilter = args.role ?? null;
      const sceneFilter = args.scene ?? null;
      if (roleFilter != null) {
        if (typeof roleFilter !== 'string' || !roleFilter.length) throw fail('BAD_SPEC', `asset{list} role 过滤须为非空字符串（实得 ${JSON.stringify(roleFilter)}）`);
        if (Array.isArray(deps.assetRoleValues) && !deps.assetRoleValues.includes(roleFilter)) {
          throw fail('BAD_SPEC', `asset{list} role 过滤 ${roleFilter} 不在词表（${deps.assetRoleValues.join('|')}）`, { reasons: [`bad_enum:role=${roleFilter}`] });
        }
      }
      if (sceneFilter != null && (typeof sceneFilter !== 'string' || !sceneFilter.length)) {
        throw fail('BAD_SPEC', `asset{list} scene 过滤须为非空字符串 sceneId（实得 ${JSON.stringify(sceneFilter)}）`);
      }
      // 候选集：索引表在场且给了过滤 ⇒ 索引收窄；否则全扫（兜底，老路径逐字保留）。
      // 索引行缺席（没接表）⇒ candidateIds 留 null ⇒ 走全扫，不拿空集冒充"没有"。
      let candidateIds = null;
      let servedBy = 'scan';
      if ((roleFilter != null || sceneFilter != null) && (tables.byRole || tables.byScene)) {
        const readIds = async (t, key) => {
          if (!t || typeof t.get !== 'function') return null;
          const row = await t.get(key);
          return row && Array.isArray(row.assetIds) ? row.assetIds : [];
        };
        const roleIds = roleFilter != null ? await readIds(tables.byRole, roleFilter) : null;
        const sceneIds = sceneFilter != null ? await readIds(tables.byScene, sceneFilter) : null;
        if (roleIds != null || sceneIds != null) {
          candidateIds = roleIds != null && sceneIds != null ? roleIds.filter((x) => sceneIds.includes(x))
            : roleIds != null ? roleIds : sceneIds;
          servedBy = 'index';
        }
      }
      const ids = candidateIds ?? (await tables.manifests.keys());
      const out = [];
      const items = [];
      for (const id of ids.slice(0, 1000)) {
        const m = await tables.manifests.get(id);
        if (!m) continue;
        if (args.sessionId && m.lineage?.sessionId !== args.sessionId) continue;
        if (args.kind && m.kind !== args.kind) continue;
        // W1⑤ 复核（索引失步的双保险）：manifests 是真相——索引收窄来的候选也必须匹配
        // role/scene 才入集（索引 stale 的多余项在这里被滤掉；漏项靠 verifyIndexes 点名重建）。
        if (roleFilter != null && (m.role ?? null) !== roleFilter) continue;
        if (sceneFilter != null && (m.scene?.sceneId ?? null) !== sceneFilter) continue;
        out.push(id);
        // 功能 A（2026-12-07）：list 附带渲染所需的 mime/kind/尺寸 + 内容寻址 objectUrl，
        // 面板据此选 <img>/<audio>/<video> 与下载链接，无需对每个资产再 get 一次（免 N+1）。
        // assetIds/total 保持原契约不变（m1_ui field-contract 钉死），items 是增量字段。
        // 批次 G 修订：老资产无 createdAt ⇒ 兜底对象文件 mtime（首落盘时间，真观测不编）；
        // 文件已不在 ⇒ null ⇒ 面板显"无时间记录"（诚实）。deps.objectsDir 缺 ⇒ 跳过兜底。
        let createdAtMs = Number.isFinite(m.createdAt) ? m.createdAt : null;
        if (createdAtMs == null && deps.objectsDir) {
          try {
            const cid = colonIdOf(id);
            const st = fs.statSync(path.join(deps.objectsDir, cid.slice(7, 9), cid));
            if (Number.isFinite(st.mtimeMs)) createdAtMs = Math.round(st.mtimeMs);
          } catch { /* 文件缺/不可读 ⇒ 留 null，不猜 */ }
        }
        items.push({
          assetId: id,
          mime: m.mime || null,
          kind: m.kind || null,
          bytes: Number.isFinite(m.bytes) ? m.bytes : null,
          width: Number.isFinite(m.width) ? m.width : null,
          height: Number.isFinite(m.height) ? m.height : null,
          durationS: Number.isFinite(m.durationS) ? m.durationS : null,
          // 批次 G2（2026-12-08，并行会话文件最小改动+披露）：时间戳上线——面板据此
          // 显"产出先后"；老资产无 createdAt ⇒ 上面 mtime 兜底 ⇒ 都没有才 null。
          createdAt: createdAtMs,
          updatedAt: Number.isFinite(m.updatedAt) ? m.updatedAt : null,
          objectUrl: `/media/objects/${encodeURIComponent(id)}`,
          // 2026-12-09 APK 劫持下载接线：fsPath＝对象真路径（SFTP 兜底）；
          // exportPath＝带扩展名导出链接（APK 桥按扩展名判资源型 ⇒ 走下载分支）；
          // downloadName＝带扩展名保存名。三者皆 best-effort（缺 ⇒ null，面板回退）。
          fsPath: deps.objectsDir ? path.join(deps.objectsDir, colonIdOf(id).slice(7, 9), colonIdOf(id)) : null,
          exportPath: ensureExportLink(deps.objectsDir, id, m.mime),
          downloadName: exportLinkName(id, m.mime),
          // W1⑤（2026-12-09）：双索引字段随 items 下发（additive——assetIds/total 旧契约逐字不动，
          // m1_ui field-contract 锚点）。未观测/未回填 ⇒ null（面板诚实显"未知"，不编词）。
          // scene＝{sceneId, stepId?}|null；status＝take 池状态（draft|adopted|retired）|null；
          // origin＝user_reshoot|system|null。
          role: m.role ?? null,
          scene: m.scene ?? null,
          origin: m.origin ?? null,
          status: m.status ?? null,
        });
      }
      // 2026-12-09 用户要求：按时间倒序（最新在前；无时间的排最后，不编数）＋ offset 分页。
      // assetIds 与 items 同序切页（两数组按位置配对的原契约不变）；offset/limit/hasMore
      // 是增量字段（m1_ui field-contract 钉死的 assetIds/total 语义不动）。
      const timeOf = (it) => (Number.isFinite(it.createdAt) ? it.createdAt : (Number.isFinite(it.updatedAt) ? it.updatedAt : -1));
      const order = items.map((it, i) => i).sort((a, b) => timeOf(items[b]) - timeOf(items[a]));
      const sortedItems = order.map((i) => items[i]);
      const sortedIds = order.map((i) => out[i]);
      const limit = Number.isInteger(args.limit) && args.limit > 0 ? args.limit : 100;
      const offset = Number.isInteger(args.offset) && args.offset > 0 ? args.offset : 0;
      const page = sortedIds.slice(offset, offset + limit);
      const itemPage = sortedItems.slice(offset, offset + limit);
      // W1⑤：过滤在场时随包下发 servedBy（index＝索引收窄、scan＝全扫兜底）——索引/兜底
      // 漂移可见，不静默。无过滤时响应键与旧契约逐字一致（一个键都不多）。
      const filterInfo = roleFilter != null || sceneFilter != null
        ? { filter: { role: roleFilter, scene: sceneFilter, servedBy } } : {};
      return { tool: 'media_asset', action, ok: true, assetIds: page, total: sortedIds.length, items: itemPage, offset, limit, hasMore: offset + limit < sortedIds.length, ...filterInfo };
    }
    if (action === 'favorite') {
      const id = args.assetId;
      if (!id) throw fail('BAD_SPEC', 'media_asset{favorite} 需要 assetId');
      const m = tables.manifests ? await tables.manifests.get(id) : null;
      if (!m) throw fail('BAD_SPEC', `资产 ${id} 不存在`);
      if (tables.deleted && await tables.deleted.get(id)) throw fail('GHOST_ASSET', `资产 ${id} 已回收，收藏不起`);
      // 收藏只写 `favoriteAt` 水印，**不复制第二份文件**（去重按 sha256 + 血缘）
      const next = { ...m, favoriteAt: m.favoriteAt ?? clock() };
      await tables.manifests.put(id, next);
      return { tool: 'media_asset', action, ok: true, assetId: id, favoriteAt: next.favoriteAt, dedup: 'sha256+lineage' };
    }
    if (action === 'publish') {
      // id 格式桥（2026-12-08 活体实证）：list/面板递横杠形（sha256-<hex>），
      // publish 闸只认冒号形（sha256:<hex>）——工具线归一，两侧契约都不动。
      const aid = typeof args.assetId === 'string' && args.assetId.startsWith('sha256-')
        ? `sha256:${args.assetId.slice(7)}` : args.assetId;
      // W1⑥（2026-12-09，设计 §5.10 传播规则 1）：ORPHANED fail-closed——派生物的血缘源已删
      // （sweepOrphans 标记）⇒ 不许发布。工具面是 publish 的单一入口（卡片按钮与 agent 同路），
      // 在这里判＝两调用者同权。publish.mjs/manifest.mjs 的 publishBlockers 纵深判据记后续批次
      // （lead 裁决 2026-12-09）；core 侧判据函数在 gc.mjs:reuseProblem。
      if (tables.manifests && typeof args.assetId === 'string') {
        const dashForm = aid.startsWith('sha256:') ? `sha256-${aid.slice(7)}` : aid;
        const m = (await tables.manifests.get(aid)) ?? (await tables.manifests.get(dashForm));
        if (m?.orphaned === true) {
          throw fail('PUBLISH_BLOCKED', `拒绝发布 ${aid}：血缘源已删（orphaned，源 ${(m.orphanedBy || []).join(',') || '未点名'}）⇒ reuse/publish fail-closed（GHOST_ASSET 族；先补源或重派生）`, { blocked: ['orphaned'], assetId: aid });
        }
      }
      return requireDep(deps.publish, '发布闸门（publish）')({ ...args, assetId: aid, actor: meta.caller || args.actor || 'tool' });
    }
    // delete：四步 + 审批 + `usedBy>0` 拒删，全在 core 的 gc 里（M0-18），这里只把门。
    // 契约桥接（2026-12-06 修）：注册 schema 声明 assetId(string)+approved(boolean)，
    // gc 契约是 assetIds[]+approve —— 在此归一后透传（gc 原生形态也照收），两侧契约都不动。
    // 桥接前 delete 经声明 schema 必炸 BAD_SPEC（gc 读不到 assetIds）＝删除通路死锁。
    if (action === 'delete') {
      const assetIds = Array.isArray(args.assetIds) ? args.assetIds
        : typeof args.assetId === 'string' && args.assetId ? [args.assetId] : [];
      if (assetIds.length === 0) throw fail('BAD_SPEC', 'delete 需要 assetIds[] 或 assetId(string)');
      return requireDep(deps.gc, '四步回收（gc）')({ ...args, assetIds, approve: args.approve ?? args.approved ?? false, actor: meta.caller || args.actor || 'tool' });
    }
    return requireDep(deps.gc, '四步回收（gc）')({ ...args, actor: meta.caller || args.actor || 'tool' });
  }

  // ── media_service ─────────────────────────────────────────────────────
  async function service(args = {}, meta = {}) {
    const action = args.action;
    if (!SERVICE_ACTIONS.includes(action)) throw fail('BAD_SPEC', `media_service 未知 action：${action}（只认 ${SERVICE_ACTIONS.join('|')}）`);
    if (action === 'start' || action === 'stop') {
      // 起停会拉起常驻进程 / 占显存 → 确认票先行；observationOnly 的破坏性调用一律拒
      if (deps.isObservationOnly?.(args.service || args.provider)) {
        throw fail('EGRESS_DENIED', `服务 ${args.service || args.provider} 是 observationOnly → 破坏性调用（${action}）一律拒`);
      }
      // 本地免票（2026-12-09 用户裁决「本地全部免票」）：loopback 端点或 managed 拉起（本地进程）
      // ⇒ 跳过人工审批（票照出照消费、日志留痕）；服务行解析不到 ⇒ fail-closed 照走人工审批。
      const svcTarget = args.service || args.provider;
      const svcRow = tables.services && svcTarget ? await tables.services.get(svcTarget) : null;
      const svcLocal = deps.exemptLocal === true && svcRow && (isLoopbackUrl(svcRow.endpoint) || svcRow.mode === 'managed');
      const ticket = tickets.issue({ sessionId: meta.sessionId ?? null, spec: { action, service: args.service ?? null }, provider: svcTarget, estimate: { wallMs: 30_000 }, actions: ['起服务'], reason: `media_service ${action}` });
      counters.ticketIssued++;
      if (svcLocal) {
        log('info', `media_service ${action} 票豁免（本地服务 ${svcTarget}，用户裁决 2026-12-09「本地全部免票」）`);
      } else {
        await requestApproval(deps, ['起服务'], { tool: 'media_service', action, service: args.service ?? null, ticketId: ticket.id, reason: ticket.reason, agent: meta.agent ?? null, callId: meta.callId ?? null, signal: meta.signal ?? null });
      }
      counters.approval++;
      tickets.consume(ticket.id, { sessionId: meta.sessionId ?? null, spec: { action, service: args.service ?? null }, provider: args.service || args.provider });
      counters.ticketConsumed++;
      return requireDep(deps.controlService, '服务起停（controlService，含 POSIX 整组托管；Windows Job 未实测）')({ action, service: args.service || args.provider, reason: args.reason || null, caller: meta.caller });
    }
    if (action === 'list') {
      if (!tables.services) throw fail('DEPENDENCY_MISSING', 'media_services 表未注入（由 core 的 M0-04 提供）');
      // entries() 返回 [K,V] 对（同 kernel.mjs:351 / core_fake 口径）：先取值再 map，
      // 直接 rows.map((r)=>…) 会把 [K,V] 对当值、r.id/r.provider 全读 undefined 丢键。
      const rows = (await tables.services.entries()).map(([, v]) => v);
      return {
        tool: 'media_service', action, ok: true,
        // running 三值（功能 C，2026-12-07）：显式 true/false 原样；null/缺失＝未探测 ⇒ null
      //（面板渲染"未知"——`!!r.running` 会把"没探测"压成"没在跑"，是编数）。
      services: rows.map((r) => ({ id: r.id ?? r.service, provider: r.provider ?? null, running: r.running == null ? null : !!r.running, endpoint: r.endpoint ?? null, lanes: r.lanes ?? null, observationOnly: !!r.observationOnly, containment: r.containment ?? 'unverified', mode: r.mode ?? null })),
      };
    }
    if (action === 'status') {
      if (!tables.services) throw fail('DEPENDENCY_MISSING', 'media_services 表未注入');
      const row = args.service ? await tables.services.get(args.service) : null;
      if (!row) throw fail('BAD_SPEC', `服务 ${args.service} 未登记（不猜端口、不起进程）`);
      // P2（2026-12-07）：fleet 在册 ⇒ 附一次**只读**就绪探测（live state 回写 fleet 台账；
      // 探测失败如实带 error，不谎报 ready）。fleet 缺席 ⇒ 只回登记表行（现状不变）。
      let live = null;
      if (deps.controlServiceLive && args.service) {
        try { live = await deps.controlServiceLive({ action: 'status', service: args.service }); }
        catch (e) { live = { name: args.service, state: 'unreachable', error: String(e?.message || e) }; }
      }
      return { tool: 'media_service', action, ok: true, service: row, containment: row.containment ?? 'unverified', live };
    }
    // P2（2026-12-07）：probe/logs —— plan §12 管理面补齐（fleet 真实现转调；缺席明说跳过）。
    if (action === 'probe') {
      // probe 是"试一个候选配置但不碰 live 实例"：需要 fleet 的候选校验+探测面。
      if (typeof deps.fleetProbe !== 'function') {
        return { tool: 'media_service', action, ok: false, controlled: false,
          deferred: 'fleet 未注入 ⇒ probe 无法执行（不假装探过；media_service list/status 的登记表面不受影响）',
          service: args.service ?? null };
      }
      // 候选记录：调用方给全字段（name/type/mode/endpoint[/launch/auth/modelRoots]），
      // 或只给 service 名 ⇒ 从登记表取行当候选（endpoint 必有；mode 缺省 external——不猜 managed）。
      let candidate = args.candidate && typeof args.candidate === 'object' ? { ...args.candidate } : null;
      if (!candidate) {
        if (!args.service) throw fail('BAD_SPEC', 'media_service{probe} 需要 candidate 对象或 service 名（不猜候选配置）');
        if (!tables.services) throw fail('DEPENDENCY_MISSING', 'media_services 表未注入');
        const row = await tables.services.get(args.service);
        if (!row) throw fail('BAD_SPEC', `服务 ${args.service} 未登记（probe 不猜端口、不编候选）`);
        candidate = { name: row.id ?? args.service, type: row.type ?? 'custom', mode: row.mode ?? 'external', endpoint: row.endpoint ?? null };
      }
      if (!candidate.endpoint) throw fail('BAD_SPEC', `probe 候选缺 endpoint（不猜端口）：${JSON.stringify(candidate)}`);
      return await deps.fleetProbe(candidate);
    }
    if (action === 'logs') {
      // logs 只许 readAt 续读（禁整读，§12）；数据源＝fleet 的 supervisor.readAt 输出环。
      // 生产装配**不注入 supervisor**（Lane C 整组托管未落地）⇒ fleet.logs 会诚实回
      // "读不到 ≠ 没有日志"（bytes:null + DEPENDENCY_MISSING），不返回空串冒充"没有新日志"。
      const name = args.service;
      if (!name) throw fail('BAD_SPEC', 'media_service{logs} 需要 service 名');
      const fromOffset = args.from ?? args.offset ?? args.cursor;
      if (!Number.isInteger(fromOffset) || fromOffset < 0) {
        throw fail('BAD_SPEC', `media_service{logs} 只能 readAt 续读：必须带整数 from 游标（禁整读；收到 ${JSON.stringify(fromOffset ?? null)}）`, { service: name });
      }
      if (typeof deps.fleetLogs !== 'function') {
        return { tool: 'media_service', action, ok: false, controlled: false, service: name, fromOffset,
          deferred: 'fleet 未注入 ⇒ logs 无数据源（Lane C supervisor.readAt 未落地；不猜内容、不返回空串冒充）' };
      }
      return await deps.fleetLogs(name, { fromOffset, maxBytes: args.maxBytes });
    }
    // models：只回登记表里**实测到**的项，禁拿上次探测缓存冒充成片可用
    if (!tables.models) throw fail('DEPENDENCY_MISSING', 'media_models 表未注入（由 core 的 M0-04 提供）');
    // entries() 返回 [K,V] 对（同 kernel.mjs:351 / core_fake 口径）：先取值再 filter/map，
    // 否则 r.model/r.sha256 全读 undefined、过滤与返回双双丢键。
    const rows = (await tables.models.entries()).map(([, v]) => v);
    const list = rows.filter((r) => !args.model || r.model === args.model || r.sha256 === args.model)
      .map((r) => ({ model: r.model, sha256: r.sha256, present: r.present !== false, bytes: r.bytes ?? null, lastSeenAt: r.lastSeenAt ?? null }));
    return { tool: 'media_service', action, ok: true, models: list, cached: false, note: list.length ? null : '登记表为空：未探测就是未探测，不填占位' };
  }

  const hostMethods = () => Object.freeze({ generate, job, asset, service });

  function callHost(name, args = {}, caller = 'tool', exec = null) {
    if (!['tool', 'card', 'command'].includes(caller)) throw fail('BAD_SPEC', `未知调用方 ${caller}（只认 tool|card|command —— 同一批 Host 方法，不许有分叉实现；command＝GUI /media 看板，只读 list 面）`);
    const fn = hostMethods()[name];
    if (!fn) throw fail('BAD_SPEC', `未知 Host 方法 ${name}（只认 generate|job|asset|service，与四工具双射）`);
    // exec＝宿主工具执行上下文（cordis tool.execute 第二参）：带 agent/callId/signal。
    // 确认票适配器要用 agent 走宿主 approval（req.agent.session 缺了直接 TypeError），
    // callId/signal 进票面审计。卡片按钮等非工具调用没有 exec ⇒ 三字段为 null，适配器 fail-closed。
    return fn(args, {
      caller, sessionId: args?.sessionId ?? null, toolCallId: args?.toolCallId ?? null,
      agent: exec?.agent ?? null, callId: exec?.callId ?? null, signal: exec?.signal ?? null,
    });
  }

  return {
    /** 四工具声明（顺序固定）。 */
    tools: () => definitions.map((d) => ({ ...d, approvalActions: [...d.approvalActions] })),
    hostMethods,
    callHost,
    /** 确认票账本（判据/卡片渲染都从这里读票面）。 */
    tickets,
    counters: () => ({ ...counters }),
    /** 作业输出环（`readAt` 的唯一数据面）。测试种子用，产品路径由 worker stderr 流灌入。 */
    jobSeed(jobId, text) {
      jobOutput.set(String(jobId), { bytes: Buffer.from(String(text ?? ''), 'utf8'), readAtCalls: 0 });
      return jobId;
    },
    jobOutputStats: () => new Map([...jobOutput].map(([k, v]) => [k, { bytes: v.bytes.length, readAtCalls: v.readAtCalls }])),
    /** worker stderr 灌入（Spike A：jobs.attach 不可用，输出由 worker 帧回流，我们自维 ring）。 */
    jobAppend(jobId, chunk) {
      const key = String(jobId);
      const prev = jobOutput.get(key) || { bytes: Buffer.alloc(0), readAtCalls: 0 };
      const next = Buffer.concat([prev.bytes, Buffer.from(String(chunk ?? ''), 'utf8')]);
      // ring 上限 1 MiB：`(1 << 20)` 必须带括号 —— `next.length - 1 << 20` 会被解析成
      // `(next.length - 1) << 20`，subarray 直接越界成空环（写了个永远空的日志环，最难查的那种）。
      const RING_MAX = 1 << 20;
      const kept = next.length > RING_MAX ? next.subarray(next.length - RING_MAX) : next;
      jobOutput.set(key, { bytes: kept, readAtCalls: prev.readAtCalls });
      return kept.length;
    },
    RETURN_LIMIT_BYTES,
  };
}

/**
 * §2.6 的 usage 形状：**per-field 的 source 映射**（`{gpuMs,vramMs,vramPeakMiB,queueWaitMs}`，
 * 取值 `measured|reported|null`）。规则不在我们这儿放宽：provider 报 `0` 却没声明 `measured`
 * 就让账本的 `PLACEHOLDER_ZERO:usage.*` 响，工具层不替它抹平（抹平＝替假数据背书）。
 */
function usagePair(submit) {
  const u = submit?.usage || {};
  const fields = ['gpuMs', 'vramMs', 'vramPeakMiB', 'queueWaitMs'];
  const usage = {};
  const source = {};
  for (const f of fields) {
    const v = u[f] ?? null;
    usage[f] = typeof v === 'number' ? v : null;
    const declared = typeof u.source === 'string' ? u.source : (u.source?.[f] ?? null);
    source[f] = v == null ? null : (declared === 'measured' ? 'measured' : 'reported');
  }
  return { usage, source };
}

function estimateOf(spec, capability) {
  const DEFAULT_WALL_MS = 15_000;
  // svg（矢量重绘）是长活：复杂图 1w–3w token、~45 tok/s ⇒ 单图 3–11 分钟，给 15 分钟档（与 train 同级偏上）。
  const kindDefault = spec.kind === 'music' ? 60_000 : spec.kind === 'video' ? 120_000 : spec.kind === 'train' ? 600_000 : spec.kind === 'svg' ? 900_000 : DEFAULT_WALL_MS;
  // **所有数字都过 Number.isFinite**：直取型 provider 常常没有 `vramProfile`（fixture-cloud-direct 就是），
  // 或给了 `wallMs:null` / `variants:'abc'` 这类脏值 → 一路乘成 NaN → 上游 `withTimeout({ms:NaN})`
  // 就把"提交超时"静默关掉了。宁可落回字面预算，也不交 NaN 出去。
  const num = (v, fb) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : fb);
  const wall = num(capability?.vramProfile?.wallMs, kindDefault);
  const variants = Math.max(1, Math.floor(num(spec.render?.variants, 1)));
  return {
    gpuMs: wall * variants,
    queueWaitMs: capability?.watch === 'none' ? 0 : 1_500 * variants,
    warmMs: num(capability?.vramProfile?.warmMs, null),
    peakMiB: num(capability?.vramProfile?.peakMiB, null),
    variants,
    wallMs: num(wall * variants, DEFAULT_WALL_MS), // ← 票面/超时都读它，恒为有限数
  };
}

export { toolDefinitions, assertBijection } from './definitions.mjs';
export { normalizeSpec, fail, idemKeyOf, M0_REGISTERED_KINDS, MEDIA_KINDS, FAILURE_CODES } from './schema.mjs';
export { createTicketLedger, requestApproval, selectProvider, assertNoSubstitution, boundReturn, safeStringify, isLoopbackUrl, RETURN_LIMIT_BYTES } from './guard.mjs';
export { APPROVAL_ACTIONS } from './codes.mjs';

/** 图像字节魔术嗅探（mime 缺省时兜底；嗅不出返回空串让上游响亮拒）。 */
function sniffImageMime(b) {
  if (b.length >= 8 && b[0] === 0x89 && b.slice(1, 4).toString() === 'PNG') return 'image/png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 12 && b.slice(0, 4).toString() === 'RIFF' && b.slice(8, 12).toString() === 'WEBP') return 'image/webp';
  if (b.length >= 6 && b.slice(0, 4).toString() === 'GIF8') return 'image/gif';
  return '';
}
