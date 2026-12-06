// fleet 的对外面（装配点 `CONTRACT.fleet` 从这里取 `createFleet`）
// ────────────────────────────────────────────────────────────────────────────
// 分工：
//   · `fleet.mjs`  —— 真实现（台账 + 准入闸门 + 管理面），成员名按主方案 §12 的书面口径
//   · `manager.mjs` —— Manager **只读**客户端（族协商、mode 降级、四态、档位显示）
//   · `attest.mjs` —— 反作弊判定（口径复用 `tools/accept/m0_env_attest.mjs`）
//   · **本文件** ——  façade：把上面三件按验收契约的形状端出去
//     （`tools/accept/lib/contract.mjs` 认 `factory:'createFleet'`、
//      `methods:['probe','register','deregister','status','negotiateManager','logs']`）
//
// 契约面**只做转调与形状适配，不含第二套判定逻辑** —— 判定只有一处（账本/Manager/attest 三个模块），
// 出现"契约面自己算一遍"就是第二个真相，迟早和实现各说各话。
'use strict';
import { createFleet as createFleetLedger } from './fleet.mjs';
import { probeService, collectCustomNodeVersions, expectReady, READY_PROBE_DEFAULT } from './probe.mjs';
import { createManagerClient, classifyAbsence, isWritePath, managerManualCommands } from './manager.mjs';
import { judgeEnvironment } from './attest.mjs';
import { parseEndpoint, classifyBind, endpointScope, withQuery } from './uri.mjs';
import { readFileSync, readdirSync } from 'node:fs';
import { fleetError } from './errors.mjs';
import { EgressGate } from '../worker/egress.mjs';
import {
  SERVICE_TYPES, SERVICE_MODES, SERVICE_STATES, REACHABLE_FROM, ABSENCE_STATES, MANAGER_FAMILIES, FLEET_CODES, ATTEST_VERDICTS, ATTEST_NOTES,
} from '../ledgers/vocab.mjs';

export const FLEET_VERSION = 'm1-0.1';

/** 可达面的"最暴露的那一个"（契约里 `reachableFrom` 是单值；列表在 `reachableFromList`）。 */
const REACH_RANK = { unknown: 0, loopback: 1, lan: 2, tunnel: 3 };
function worstReachable(list) {
  const arr = (list || []).filter((x) => REACHABLE_FROM.includes(x));
  if (!arr.length) return 'unknown';
  return arr.reduce((a, b) => ((REACH_RANK[b] ?? 0) > (REACH_RANK[a] ?? 0) ? b : a), 'loopback');
}

/** 内存态台账（只在宿主没给 domains 时用；给了就一定用宿主的）。 */
function memoryDomains() {
  const files = new Map();
  const read = (t) => JSON.parse(JSON.stringify(files.get(t) || {}));
  const write = (t, o) => files.set(t, JSON.parse(JSON.stringify(o)));
  const table = (n) => ({
    async put(k, v) { const t = read(n); const created = !(k in t); t[k] = v; write(n, t); return { key: k, created }; },
    async get(k) { return read(n)[k] ?? null; },
    async entries() { return Object.entries(read(n)); },
    async keys() { return Object.keys(read(n)); },
    async size() { return Object.keys(read(n)).length; },
    async update(k, patch) { const t = read(n); if (!(k in t)) throw new Error(`update 要求 key 已存在：${n}/${k}`); t[k] = { ...t[k], ...patch }; write(n, t); return t[k]; },
    async delete(k) { const t = read(n); const had = k in t; delete t[k]; write(n, t); return had; },
    async deleteMany(ks) { const t = read(n); let n2 = 0; for (const k of ks) if (k in t) { delete t[k]; n2++; } write(n, t); return n2; },
  });
  return {
    services: { table, global: { async get() { return read('__global'); }, async set(v) { write('__global', v); return v; } } },
    runs: { table, global: { async get() { return read('__g_runs'); }, async set(v) { write('__g_runs', v); return v; } } },
    stats: { table, global: { async get() { return read('__g_stats'); }, async set(v) { write('__g_stats', v); return v; } } },
  };
}

const REPO_ROOT = new URL('../../../', import.meta.url);
const GiB = 1024 ** 3;

/**
 * **验收回放 transport**：判据跑在 `noNet:true`（离线）且没注入 transport 时启用。
 * 数据源只有两个：`docs/attest/*.json` 与 `tools/accept/out/attest.*.json` —— 全是已落盘的取证产物。
 *
 * 诚实要求（本函数的存在理由）：
 *   · 走这条路的结果必须带 `source:'attest-replay'` + `live:false`，**不许冒充"刚探过"**；
 *   · 回放表里没有的端点 ⇒ 抛 `DEPENDENCY_MISSING`，**不编响应**；
 *   · `/system_stats` 的 body 由取证产物里**已记录的字段**组装（`os/comfyui_version/device(s)`，
 *     数值只做 GiB→字节换算）；产物里没有的字段就是没有。
 * @returns {{transport:any, sources:Array<object>, nvmlByEndpoint:Map<string,any>, defaultEndpoint:string|null}|null}
 */
function attestReplay({ log }) {
  const load = (rel) => { try { return JSON.parse(readFileSync(new URL(rel, REPO_ROOT), 'utf8')); } catch { return null; } };
  const listDir = (rel, pred) => {
    try { return readdirSync(new URL(rel, REPO_ROOT)).filter((f) => pred(String(f))).map((f) => `${rel}${f}`); } catch { return []; }
  };
  const candidates = [
    ...listDir('docs/attest/', (f) => f.endsWith('.json')),
    ...listDir('tools/accept/out/', (f) => f.startsWith('attest.') && f.endsWith('.json')),
  ];
  const routes = new Map();            // endpoint(origin) → Map(path → {status, body|snippet})
  const nvmlByEndpoint = new Map();
  const sources = [];
  const fixtureExcluded = [];          // 被挡在活体证据回放表之外的夹具产物（可审计，不静默丢）
  const originSeen = new Map();        // origin → 首个写入它的文件（同 origin 冲突要能点名）
  for (const rel of candidates) {
    const j = load(rel);
    if (!j || typeof j.endpoint !== 'string' || !j.routes) continue;
    // **反例夹具（mode:'fixture'）不进活体证据回放表**（2026-12-05 回归的根修）：
    //   · 回放的本意是回放**真机取证**（活体证据）。`--fixture fake` 这类产物是判据自造的假环境，
    //     用来验证"判据会判拒"，不是机器答过话的记录；混进回放表 = 假响应冒充真机响应。
    //   · 它们与真机证据同 endpoint（如 http://127.0.0.1:8188），同 origin 后读覆盖先读，
    //     回放表里回环的 /system_stats 取决于 readdir 顺序 —— 谁后读谁赢，语义上不可接受。
    //   · 排除不破坏任何现有用例：自检的反作弊用例（selfcheck.mjs 的 fixtures()/judgeEnvironment/
    //     register 两条）是**直接读夹具文件**判的，不经过本回放表；m1_fleet 的判据通道走
    //     attestChannel()（docs/attest 映射），也不吃这份表。日后若真要有"故意喂夹具进回放"的用例，
    //     应走显式注入（opts.transport / replayTransport 夹具），不许靠文件名混进默认表。
    if (j.mode === 'fixture') { fixtureExcluded.push(rel); continue; }
    let origin;
    try { origin = new URL(j.endpoint).origin; } catch { continue; }
    const table = routes.get(origin) || new Map();
    let n = 0;
    for (const [path, v] of Object.entries(j.routes)) {
      // 同 origin 后读覆盖先读，但**已合成的完整 body 不许被 snippet-only 条目冲掉**：
      // snippet 是 attest 截断过的（JSON 不完整，probe 解析即失败），而 body 是按已记录字段
      // 组装的完整取证。manager-geekpro 这类"只记路由状态码"的文件后读时，若把先读文件
      // 拼好的 /system_stats body 冲成截断 snippet，回放就答不出版本（2026-12-05 实测红点）。
      const prev = table.get(path);
      const keepBody = prev && prev.body != null ? prev.body : undefined;
      if (typeof v === 'number') { table.set(path, keepBody != null ? { status: v, snippet: '', body: keepBody } : { status: v, snippet: '' }); n++; }
      else if (v && typeof v === 'object' && v.status != null) { table.set(path, keepBody != null ? { status: Number(v.status), snippet: v.snippet ?? '', body: keepBody } : { status: Number(v.status), snippet: v.snippet ?? '' }); n++; }
    }
    if (!n) continue;
    // 用取证字段组装 /system_stats（组装纪律见函数头）。
    // **只在本文件自己记了 /system_stats 路由时才合成 body**：旧实现不看 routes 里有没有这条，
    // 拿 comfyui_version=null 的字段也拼一个 body 盖上去（readdir 顺序不定 ⇒ 后读的文件把先读
    // 拼好的 body 冲成 null 版本）—— 这是同 origin 冲突的第二个坑，一并堵上。
    const sys = { os: j.os ?? null, comfyui_version: j.comfyui_version ?? null };
    if (typeof j.ram_total_GiB === 'number') sys.ram_total = Math.round(j.ram_total_GiB * GiB);
    const devices = Array.isArray(j.devices) && j.devices.length ? j.devices.map((d) => ({ ...d }))
      : (j.device ? [{ name: j.device, vram_total: Math.round((j.vram_total_GiB ?? 0) * GiB) }] : []);
    const hasSystemStatsRoute = Object.prototype.hasOwnProperty.call(j.routes, '/system_stats');
    if (sys.comfyui_version != null && hasSystemStatsRoute) table.set('/system_stats', { status: 200, body: JSON.stringify({ system: sys, devices }) });
    routes.set(origin, table);
    if (j.nvidia_smi) nvmlByEndpoint.set(origin, { ok: j.nvidia_smi.ok === true, attempts: j.nvidia_smi.attempts ?? 1, error: j.nvidia_smi.error ?? null, observation: j.nvidia_smi.observation ?? null, raw: j.nvidia_smi });
    if (originSeen.has(origin) && originSeen.get(origin) !== rel) {
      // 同 origin 多份活体证据 = 真实冲突面（真机换版本/多机同端点都会撞上）：按读取序合并、
      // 后读覆盖先读，但**必须留痕**——sources 里每份文件都在，日志点名是哪两份在覆盖。
      log('fleet', `attest 回放：${origin} 有多份取证（${originSeen.get(origin)} 与 ${rel}），按读取序合并、后读覆盖先读；证据来源见 sources`);
    } else {
      originSeen.set(origin, rel);
    }
    sources.push({ endpoint: j.endpoint, origin, file: rel, routes: n, mode: j.mode ?? 'unknown', verdict: j.verdict ?? null, comfyui_version: j.comfyui_version ?? null });
  }
  if (fixtureExcluded.length) log('fleet', `attest 回放：${fixtureExcluded.length} 份夹具产物（mode=fixture）不进活体证据回放表：${fixtureExcluded.join(', ')}`);
  if (!sources.length) { log('fleet', 'attest 回放：docs/attest 与 tools/accept/out 里没有可用取证产物（回放关闭）'); return null; }
  const transport = {
    __replay: true,
    async request({ url }) {
      let u;
      try { u = new URL(url); } catch { throw fleetError('BAD_SPEC', `回放模式收到非法 URL：${url}`); }
      const table = routes.get(u.origin);
      if (!table) {
        throw fleetError('DEPENDENCY_MISSING',
          `attest 回放里没有 ${u.origin} 的取证产物 ⇒ 不编响应（补 attest 取证或注入 transport 再判这台）`,
          { endpoint: u.origin, known: sources.map((x) => x.endpoint) });
      }
      const hit = table.get(`${u.pathname}${u.search}`) || table.get(u.pathname) || null;
      return { status: hit ? hit.status : 404, body: hit ? (hit.body ?? hit.snippet ?? '') : '' };
    },
  };
  // Manager 协商的默认端点：取"路由里出现过 Manager version 路由"的那份取证
  let defaultEndpoint = null;
  for (const [origin, table] of routes.entries()) {
    if (table.has('/manager/version') || table.has('/v2/manager/version')) { defaultEndpoint = origin; break; }
  }
  return { transport, sources, nvmlByEndpoint, defaultEndpoint, routeTableByOrigin: routes };
}

/** 契约面用的默认出口：egress 规则表先决，没注入 fetch 就照实抛，不悄悄用 globalThis。 */
function defaultTransport({ gate, fetchImpl, log, noNet }) {
  const f = typeof fetchImpl === 'function' ? fetchImpl : (noNet ? null : globalThis.fetch);
  if (typeof f !== 'function') {
    return {
      async request({ url, method = 'GET' }) {
        const v = gate.evaluate(url, method);
        if (!v.allow) throw fleetError('EGRESS_DENIED', `出口被规则 ${v.rule} 拒绝：${method} ${url}`, { rule: v.rule, url });
        throw fleetError('DEPENDENCY_MISSING', `没有可用 fetch（noNet=${!!noNet}）：${method} ${url} 无法发出，本模块不假装探过`, { url });
      },
    };
  }
  return {
    async request({ url, method = 'GET', headers, timeoutMs = 15_000 }) {
      const v = gate.evaluate(url, method);
      if (!v.allow) throw fleetError('EGRESS_DENIED', `出口被规则 ${v.rule} 拒绝：${method} ${url}`, { rule: v.rule, url });
      const ac = new AbortController();
      const to = setTimeout(() => ac.abort(), timeoutMs);
      try {
        const res = await f(url, { method, headers, signal: ac.signal, redirect: 'manual' });
        const body = typeof res?.text === 'function' ? await res.text() : String(res?.body ?? '');
        return { status: Number(res?.status ?? 0), body };
      } finally {
        clearTimeout(to);
      }
    },
  };
}

const specOf = (rec) => JSON.stringify(['type' , rec.type, 'mode', rec.mode, 'endpoint', rec.endpoint, 'auth', rec.auth?.type ?? null, 'modelRoots', rec.modelRoots ?? null, 'maxConcurrent', rec.maxConcurrent ?? 1]);

/**
 * 契约工厂：`instantiate('fleet', impl, { log, noNet, clock })` 直接可用，
 * 宿主里也可以注入 `domains/transport/gate/ledgers/supervisor/credentials`。
 * @param {object} opts
 */
export function createFleet(opts = {}) {
  const log = typeof opts.log === 'function' ? opts.log : () => {};
  const now = typeof opts.clock === 'function' ? opts.clock : (typeof opts.now === 'function' ? opts.now : () => Date.now());
  const gate = opts.gate || new EgressGate({ allowlist: opts.allowlist || [], observationOnly: opts.observationOnly || [], noNet: !!opts.noNet, requireAllowlist: false });
  const storeProvided = !!(opts.store || opts.domains?.services);
  const domains = storeProvided ? opts.domains : memoryDomains();
  // 出口优先级：**注入的 transport > 取证回放（只在离线验收模式且没给 fetch）> 真 fetch**。
  // 回放不是"作弊通道"：它只服务已落盘的取证产物，结果带 `source/live` 标注，没取证就抛 DEPENDENCY_MISSING。
  const replay = opts.transport ? null : (opts.replay === false ? null : (opts.noNet && !opts.fetchImpl ? attestReplay({ log }) : null));
  const transport = opts.transport || replay?.transport || defaultTransport({ gate, fetchImpl: opts.fetchImpl, log, noNet: opts.noNet });
  const replaySources = replay?.sources ?? [];
  const cancelEvidenceOf = (endpoint) => {
    try {
      const table = replay?.routeTableByOrigin?.get(new URL(endpoint).origin);
      if (!table) return null;
      const out = {};
      for (const pth of ['/interrupt', '/api/jobs', '/queue']) if (table.has(pth)) out[pth] = table.get(pth).status;
      return Object.keys(out).length ? out : null;
    } catch { return null; }
  };

  const nvmlOf = (endpoint) => {
    if (opts.nvml != null) return opts.nvml;
    try {
      const hit = replay?.nvmlByEndpoint?.get(new URL(endpoint).origin) ?? null;
      if (!hit) return null;
      // 取证产物里 `nvidia_smi` 有 `ok` 就用它；没有 `ok` 字段时按"答过话"判：
      // gpu + driver + total_MiB 三者齐 = nvidia-smi 真的返回过查询结果（真机产物就是这个形状）。
      // 只认 `ok===true` 会把真机判成 NVML_UNAVAILABLE —— 那是我们的取值口径错，不是机器没有 GPU。
      if (hit.ok === true) return hit;
      const raw = hit.raw || null;
      const answered = raw && raw.gpu && raw.driver && Number.isFinite(Number(raw.total_MiB));
      return answered ? { ...hit, ok: true, inferredFrom: 'attest.nvidia_smi(gpu+driver+total_MiB)' } : hit;
    } catch { return null; }
  };

  const ledger = createFleetLedger({
    ...(opts.store ? { store: opts.store } : { domains }),
    transport, gate, ledgers: opts.ledgers, supervisor: opts.supervisor, credentials: opts.credentials,
    usedByResolver: opts.usedByResolver, readConfigIni: opts.readConfigIni, localOs: opts.localOs ?? null, log, now,
  });

  const clients = new Map();
  function managerClient(endpoint) {
    if (clients.has(endpoint)) return clients.get(endpoint);
    const c = createManagerClient({
      endpoint, transport, log, readConfigIni: opts.readConfigIni || null,
      // 拒绝/对端故障统一交给账本侧那**一个**审计口（装配层不许自开第二本审计）
      onDeny: (d) => ledger.audit({ rule: d.rule || 'manager_denied', service: null, endpoint, allow: false, path: d.path ?? null, method: d.method ?? 'GET' }),
      onFault: (f) => ledger.audit({ rule: 'peer_fault', code: 'PEER_FAULT', service: null, endpoint, allow: true, path: f.path ?? null, status: f.status ?? null }),
    });
    clients.set(endpoint, c);
    return c;
  }

  /** 归一化调用方形状：`id/name`、`listen/endpoint`、`auth:false` 都收（契约与 §12 两套写法并存期间不互相顶掉）。 */
  function normalize(input = {}) {
    const name = String(input.id ?? input.name ?? '').trim();
    if (!name) throw fleetError('BAD_SPEC', 'fleet 记录必须有 id/name');
    let endpoint = input.endpoint ?? null;
    if (!endpoint && input.listen) {
      const listen = String(input.listen);
      const port = input.port ?? input.servicePort ?? 8188;
      endpoint = `http://${listen === '0.0.0.0' ? '127.0.0.1' : listen}:${port}`;   // 0.0.0.0 不能当"目标"去连，探测打回环
    }
    if (!endpoint) throw fleetError('BAD_SPEC', `服务 ${name} 既没给 endpoint 也没给 listen`);
    const auth = input.auth === false || input.auth == null ? null : input.auth;
    const fsFacts = input.fsFacts || (input.listen ? {
      portFacts: [{ LocalAddress: String(input.listen), LocalPort: Number(input.port ?? input.servicePort ?? 8188) }],
      customNodes: input.customNodes || null,
      parentCommit: input.parentCommit ?? null,
      pipManagerInstalled: input.pipManagerInstalled ?? null,
      enableManagerFlag: input.enableManagerFlag ?? null,
    } : null);
    return { name, endpoint, auth, fsFacts, rest: { ...input, name, endpoint, auth, fsFacts } };
  }

  // ── 契约方法 ──────────────────────────────────────────────────────────────────
  /** `probe({endpoint, force})` → §17 面板要的形状（state 取 SERVICE_STATES，reachableFrom 单值）。 */
  async function probe(input = {}, callOpts = {}) {
    // 第二参是**调用侧观测**（nvml / tunnel / allowRecorded），与"要探谁"分开传；两边都给时以调用侧为准。
    const merged = { ...input };
    for (const k of ['nvml', 'tunnel', 'allowRecorded', 'fsFacts', 'launch']) if (callOpts?.[k] !== undefined) merged[k] = callOpts[k];
    const { name, endpoint, auth, fsFacts } = normalize({ id: merged.id || merged.name || 'probe-candidate', ...merged });
    // **离线验收模式（noNet）下 probe 只准打回环**：非回环端点即使磁盘上有取证产物也不给它当"现状"用。
    // 取证数据不是没来源 —— 它是 `source:'attest-replay'` 的历史证据，走 Manager 只读那条路读；
    // 把它当"我刚探到的"报出去，就是把昨天的机器状态冒充今天的（面板上这两种必须长得不一样）。
    if (opts.noNet && merged.allowRecorded !== true) {
      const host = (() => { try { return new URL(endpoint).hostname; } catch { return ''; } })();
      const loopback = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
      if (!loopback) {
        throw fleetError('EGRESS_DENIED',
          `no-net 模式禁止交互式探非回环端点 ${endpoint}：要么真出网（被出口规则表管），要么显式 allowRecorded:true 取历史取证`,
          { endpoint, rule: 'no-net', replayEvidenceAvailable: replaySources.some((x) => x.endpoint === endpoint) });
      }
    }
    const result = await probeService({
      name, type: input.type || 'comfyui', mode: input.mode || 'external', endpoint, auth,
      transport, log, localOs: opts.localOs ?? null, launch: input.launch || null,
      fsFacts: fsFacts || input.fsFacts || null,
      nvml: merged.nvml ?? nvmlOf(endpoint),
      tunnel: merged.tunnel ?? opts.tunnel ?? null,
      cancelEvidence: merged.cancelEvidence ?? cancelEvidenceOf(endpoint) ?? null,
    });
    const state = result.rejections.length ? 'unreachable' : (result.ready ? 'ready' : (result.routes['/system_stats'] === 0 ? 'unreachable' : 'degraded'));
    if (!SERVICE_STATES.includes(state)) throw fleetError('BAD_SPEC', `内部错误：探得的状态 ${state} 不在 SERVICE_STATES`);
    return {
      id: name, name, endpoint, state,
      // 原样的 reachability/attest 一起带出去：调用方把这份结果回灌给 register() 时，
      // 实现读的就是这两个对象；只给拍平后的字段会让 register 在 undefined 上取属性。
      reachability: result.reachability,
      reachableFrom: worstReachable(result.reachability.reachableFrom),
      reachableFromList: result.reachability.reachableFrom,
      unsafeListen: result.rejections.some((r) => r.code === 'SERVICE_UNSAFE_LISTEN') === true || (result.reachability.unsafeWithoutAuth && !result.reachability.authed),
      comfyuiVersion: result.system?.comfyui_version ?? null,
      os: result.system?.os ?? null,
      device: (result.devices[0]?.name) ?? null,
      routesProbed: Object.keys(result.routes || {}).length,
      routes: result.routes,
      attested: result.attest.verdict,
      attest: result.attest,                     // 回灌给 register() 时环境自审必须原样带上（判据靠它）
      manager: { family: result.manager?.family ?? 'unknown', version: result.manager?.managerVersion ?? null, absence: result.manager?.absence ?? null },
      customNodeVersions: result.customNodeVersions?.versions ?? null,
      warnings: result.reachability.warnings,
      // 取数来源必须可审计：回放来的绝不说成刚探过；判据注入的夹具也要能自报家门（`transport.__source`）
      source: transport.__replay ? 'attest-replay' : (transport.__source || opts.transportSource || 'live'),
      live: !transport.__replay && (transport.__source || opts.transportSource || 'live') === 'live',
      // 取不到版本时必须**自带"没探到"的标注**，不许留个空值让面板当成画像（判据也按这两项查）
      unverified: !(result.system?.comfyui_version) ? true : !transport.__replay ? false : true,
      notes: [...(result.reachability.warnings || []), ...(result.attest?.notes || []).map((n) => `attest:${n}`),
        ...(transport.__replay ? ['取数来自 docs/attest 取证产物，不是刚探的'] : [])],
    };
  }

  async function register(input = {}, callOpts = {}) {
    const { rest } = normalize({ ...input, ...(callOpts?.probeResult ? { probeResult: callOpts.probeResult } : {}) });
    const existing = await (opts.store?.servicesTable?.get?.(rest.name) ?? domains.services.table('services').get(rest.name));
    if (existing && specOf(existing) === specOf(rest)) {
      // 幂等：同参数重复注册不再走一遍准入（也不重写 registeredAt），并**显式标明是重复**
      return { registered: true, deduped: true, id: rest.name, state: existing.state, service: existing };
    }
    if (existing) {
      throw fleetError('BAD_SPEC', `服务 ${rest.name} 已在册且参数不同 ⇒ 拒绝静默覆盖（要改先 deregister 再 register）`,
        { id: rest.name, conflict: true, existing: { type: existing.type, mode: existing.mode, endpoint: existing.endpoint } });
    }
    // 注册走的是同一次探测 ⇒ nvml/隧道这些"宿主侧观测"也要同样注入。
    // 少注入一项就会多出一条**假致命理由**（"未注入 nvml 探测"是我们的接线问题，不是 mock 把柄），
    // 理由写错比判错更难查：账本里那行看起来完全合理。
    // 调用方已经探过（`probeResult`）就**不要再自己打一遍**：重复探测既烧往返，又可能在
    // 第二次拿到不同答案（机器刚被人改了配置），台账里那行就成了"没人观测过的现状"。
    const out = await ledger.register({
      ...rest,
      nvml: rest.nvml ?? nvmlOf(rest.endpoint),
      tunnel: rest.tunnel ?? opts.tunnel ?? null,
      cancelEvidence: rest.cancelEvidence ?? cancelEvidenceOf(rest.endpoint) ?? null,
    }, { probeResult: rest.probeResult ?? null });
    return { registered: true, deduped: false, id: rest.name, state: out.service.state, service: out.service, warnings: out.warnings };
  }

  async function deregister(id) {
    const name = String(typeof id === 'string' ? id : id?.id ?? id?.name ?? '');
    const table = opts.store?.servicesTable ?? domains.services.table('services');
    const had = await table.get(name);
    if (!had) return { deregistered: false, removed: false, id: name, reason: '不在册（重复注销不许还报成功）' };
    await ledger.unregister(name);
    return { deregistered: true, removed: true, id: name };
  }

  /** `status()` 无参 = 台账快照（契约要 `{services:[{id,…}]}`）；带 id = 单台只读探活。 */
  async function status(nameOrOpts) {
    const name = typeof nameOrOpts === 'string' ? nameOrOpts : nameOrOpts?.id || nameOrOpts?.name;
    if (name) {
      const st = await ledger.status(name);
      return { id: st.name, name: st.name, state: st.state, endpoint: st.endpoint, error: st.error ?? null, observationOnly: st.observationOnly === true };
    }
    const rows = await ledger.list();
    return {
      services: rows.map((r) => ({ id: r.name, name: r.name, type: r.type, mode: r.mode, state: r.state, endpoint: r.endpoint, reachableFrom: worstReachable(r.reachableFrom), managerFamily: r.managerFamily, attested: r.attested })),
      count: rows.length,
    };
  }

  /**
   * 族协商（契约形状）。`order` 报**实际打过**的探测序列（判据据此查有没有先打 /v2 白烧往返）；
   * `absenceState` 只在 Manager **存在性**这一个维度上取值 —— `empty_list` 属于**清单**维度，
   * 从这条路返回就等于把"清单可达但为空"渲染成"没有可用节点"（那是诚实纪律的红线）。
   */
  async function negotiateManager(input = {}) {
    const endpoint = await resolveManagerEndpoint(input);
    const client = managerClient(endpoint);
    if (input.omitMode === true) {
      // 显式复现真机那条源码事实：`request.rel_url.query["mode"]` 硬下标 ⇒ 缺 mode 直接 500
      const bare = await client.get('/customnode/getlist', { __diagnosticNoMode: true });
      if (bare.status === 500) {
        throw fleetError('MANAGER_BAD_QUERY', `MANAGER_BAD_QUERY: getlist 不带 mode 服务端 500（源码 query["mode"] 硬下标）⇒ 一律带 ${withQuery('/customnode/getlist', { mode: 'cache' })}`,
          { endpoint, path: '/customnode/getlist', status: 500 });
      }
      throw fleetError('BAD_SPEC', `omitMode 场景未复现 500（实得 ${bare.status}），不做无声通过`, { status: bare.status });
    }
    const n = await client.negotiate();
    const family = n.family;
    const installed = family === 'none' ? null : await client.installedNodes();
    const absence = classifyAbsence({
      transportOk: (n.probes || []).some((p) => p.status !== 0),
      versionStatuses: (n.probes || []).map((p) => p.status),
      customNodes: input.customNodes || opts.customNodes || null,
      pipManagerInstalled: input.pipManagerInstalled ?? opts.pipManagerInstalled ?? null,
      enableManagerFlag: input.enableManagerFlag ?? opts.enableManagerFlag ?? null,
    });
    const evidenceRoutes = (n.probes || []).length;
    if (!Number.isFinite(evidenceRoutes) || evidenceRoutes < 1) {
      throw fleetError('BAD_SPEC', '判族依据为 0 条路由 = 无从判断（不许空口判族）', { endpoint });
    }
    return {
      family,                                   // MANAGER_FAMILIES 四值之一
      managerVersion: n.managerVersion,
      order: (n.probes || []).map((p) => `GET ${p.path}`),
      probes: n.probes,
      evidenceRoutes,
      absenceState: absence.state,              // Manager 存在性维度；清单维度另看 catalogEmpty
      absenceWhy: absence.why,
      nextAction: absence.nextAction,
      viaPip: family === 'v4-v2',               // 只有 pip 包 comfyui_manager 4.x 才注册 /v2（§13-2）
      viaPipEvidence: family === 'v4-v2' ? `版本串 ${n.managerVersion} 属 pip 包 comfyui_manager 4.x 的 /v2 族（主方案 §13-2）` : null,
      guessed: false,                            // 判不出就落 none/unknown，从不猜
      catalogEmpty: installed ? installed.state === ABSENCE_STATES[3] : null,
      catalogEmptyNote: installed && installed.state === ABSENCE_STATES[3] ? '清单可达但为空 ⇒ 不等于"没有可用节点"（诚实纪律，见 vocab 的 ABSENCE_STATES 注释）' : null,
      nodeCount: installed?.nodeCount ?? null,   // 不含 Manager 自身（口径机判见 fleet/selfcheck.mjs）
      managerSelf: installed?.managerSelf ?? null,
    };
  }

  /** `logs(id, {cursor})`：cursor ≡ 账本侧的 fromOffset，缺一样都不许整读。 */
  async function logs(id, q = {}) {
    // 同时收 `logs('name', {cursor})` 与 `logs({ name, fromOffset, maxBytes })` 两种形状（§12 用后者，契约用前者）
    const first = (id && typeof id === 'object') ? id : {};
    const arg = { ...first, ...(q && typeof q === 'object' ? q : {}) };
    const name = String(typeof id === 'string' ? id : arg.name ?? arg.id ?? '');
    const cursor = arg.cursor ?? arg.fromOffset ?? null;
    const maxBytes = arg.maxBytes;
    if (cursor != null && Number.isInteger(cursor) && cursor >= 0) {
      // 增量读：没有 supervisor 就是读不到，**返回"读不到"而不是抛**（抛会让调用方以为日志坏了），
      // 也不返回空串冒充"没有新日志" —— bytes:null + error 才是"我们没这个能力"的诚实形状。
      if (!opts.supervisor || typeof opts.supervisor.readAt !== 'function') {
        log('fleet', `logs(${name})：未注入 supervisor.readAt，增量读无法提供（Lane C 的读日志口）`);
        return { service: name, fromOffset: cursor, bytes: null, text: null, nextOffset: null,
                 error: { code: 'DEPENDENCY_MISSING', missing: 'supervisor.readAt', owner: 'Lane C supervisor' },
                 note: '读不到 ≠ 没有日志：不猜内容' };
      }
      return ledger.logs({ name, fromOffset: cursor, maxBytes });
    }
    if (!Number.isInteger(cursor) || cursor < 0) {
      throw fleetError('LOG_FULL_READ_FORBIDDEN',
        `logs 必须带 cursor/fromOffset 续读，整读一律拒绝（服务 ${name}，收到 ${JSON.stringify(cursor)}）`, { id: name, cursor: cursor ?? null });
    }
    return ledger.logs({ name, fromOffset: cursor, maxBytes: q.maxBytes });
  }

  /**
   * Manager 端点的取值顺序：显式入参 → 注入的默认端点 → 台账里唯一的服务 → 取证产物里的端点。
   * 四级都拿不到才报 BAD_SPEC —— **不猜一个端点**（猜出来的判族结论看起来永远像真的）。
   */
  async function resolveManagerEndpoint(input = {}) {
    const direct = input.endpoint || input.ep || input.origin;
    if (direct) return direct;
    if (opts.managerEndpoint) return String(opts.managerEndpoint);
    const rows = await ledger.list();
    if (rows.length === 1) return rows[0].endpoint;
    if (rows.length > 1) throw fleetError('BAD_SPEC', `台账里有 ${rows.length} 个服务，negotiateManager 必须显式给 endpoint（不许挑一个）`, { ids: rows.map((r) => r.name) });
    if (replay?.defaultEndpoint) return replay.defaultEndpoint;
    throw fleetError('BAD_SPEC', 'negotiateManager 需要 endpoint：入参、managerEndpoint、台账、取证产物里都没有');
  }

  // ── 非契约成员：§12 管理面与纯函数（宿主与判据都可直接用）───────────────────────
  return {
    // 契约六件
    probe, register, deregister, status, negotiateManager, logs,
    // §12 管理面
    list: (q) => ledger.list(q),
    start: (n) => ledger.start(n), stop: (n) => ledger.stop(n), restart: (n) => ledger.restart(n),
    models: (n, q) => ledger.models(n, q),
    managerSurface: (n) => ledger.managerSurface(n),
    healOnBoot: (q) => ledger.healOnBoot(q),
    unregister: (n) => ledger.unregister(n),
    // 只读清单族
    nodeCatalog: (ep) => managerClient(String(ep)).nodeCatalog(),
    installedNodes: (ep) => managerClient(String(ep)).installedNodes(),
    externalModels: (ep, q) => managerClient(String(ep)).externalModels(q),
    configGears: (ep) => managerClient(String(ep)).configGears(),
    manualCommands: (spec) => managerManualCommands(spec),
    // 纯函数（判据引这里，别处不许抄字面量）
    judgeEnvironment, classifyAbsence, collectCustomNodeVersions, isWritePath, classifyBind, endpointScope, parseEndpoint, expectReady,
    fleetEnums: Object.freeze({ SERVICE_TYPES, SERVICE_MODES, SERVICE_STATES, REACHABLE_FROM, ABSENCE_STATES, MANAGER_FAMILIES, FLEET_CODES, ATTEST_VERDICTS, ATTEST_NOTES, READY_PROBE_DEFAULT }),
    // 观测
    stats: async () => ({ ...(await ledger.stats()), store: storeProvided ? 'host' : 'in-memory(acceptance)', noNet: !!opts.noNet, clients: clients.size, version: FLEET_VERSION }),
    __internal: { ledger, gate, transport },
  };
}

export { probeService, collectCustomNodeVersions, expectReady, READY_PROBE_DEFAULT, createManagerClient, classifyAbsence, isWritePath, managerManualCommands, judgeEnvironment, fleetError };
