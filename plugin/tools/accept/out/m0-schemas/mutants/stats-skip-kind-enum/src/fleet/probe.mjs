// 服务探测：把"这台机器上跑着的东西"如实读出来，并给出 fleet 的准入判定
// ────────────────────────────────────────────────────────────────────────────
// 与 `attest.mjs` 的分工：这里只**取数**（GET 只读、不碰 live 实例的写面），判定交给
// `attest.mjs`（是不是真 ComfyUI）与 `manager.mjs:classifyAbsence`（四态）。
//
// 三件必须做对的事（都是真机踩出来的，不是假设）：
//  1. **可达态必须检测**：真机 ComfyUI 是 `--listen 0.0.0.0 --port 8188` 零鉴权
//     （docs/attest/manager-before.json 的 `port_8188[].LocalAddress=0.0.0.0`），Studio 还会自开
//     LAN 监听并有 Cloudflare 隧道路径 ⇒ 只要 bind 不是回环就出警示，**不许静默接受**。
//  2. **`customNodeVersions` 先判该目录有没有自己的 `.git`**：`git -C <node目录> rev-parse` 会
//     向上穿透到父仓库，`__pycache__` 那次就是把 ComfyUI 自己的 commit 记成了节点版本
//     （docs/attest/geekpro-2026-12-03.json 的 notes 与 manager-before.json 的 `__pycache__{git:false}`）。
//  3. **NVML 用能力探测、attempts 上限 1**：不可用就记观测态，不重试成风暴（判据同口径）。
'use strict';
import { judgeEnvironment } from './attest.mjs';
import { createManagerClient, classifyAbsence, isWritePath } from './manager.mjs';
import { classifyBind, endpointScope } from './uri.mjs';
import { fleetError } from './errors.mjs';

/** §12 的就绪探针默认值（`readyProbe` 没给时用它）。 */
export const READY_PROBE_DEFAULT = { path: '/system_stats', expect: 'json.comfyui_version', timeoutMs: 90_000 };

// **词表漂移即崩**（不是 warn）：本文件用字面量给 reachableFrom/type/mode/state 赋值（读起来比下标清楚），
// 一旦 vocab 里的枚举改名，这里会在加载时直接炸，而不是让错误值悄悄流进台账与面板。
import { SERVICE_TYPES, SERVICE_MODES, SERVICE_STATES, REACHABLE_FROM } from '../ledgers/vocab.mjs';
const VOCAB_USAGE = {
  REACHABLE_FROM: ['loopback', 'lan', 'tunnel', 'unknown'],
  SERVICE_TYPES: ['comfyui', 'unsloth-studio', 'ollama', 'custom'],
  SERVICE_MODES: ['managed', 'external'],
  SERVICE_STATES: ['ready', 'stopped', 'starting', 'unreachable', 'degraded', 'absent'],
};
for (const [group, used] of Object.entries(VOCAB_USAGE)) {
  const table = { REACHABLE_FROM, SERVICE_TYPES, SERVICE_MODES, SERVICE_STATES }[group];
  const bad = used.filter((v) => !table.includes(v));
  if (bad.length) throw new Error(`FLEET_VOCAB_DRIFT: ${group} 里没有 ${bad.join(', ')}（本文件按这些字面量赋值，改名要同步改这里）`);
}

/**
 * 只读探测一个候选服务。
 *
 * @param {{
 *   endpoint:string,
 *   transport:{request:(o:any)=>Promise<any>},
 *   localOs?:string|null,
 *   auth?:object|null,
 *   launch?:{command?:string,args?:string[],cwd?:string,env?:object,readyProbe?:object}|null,
 *   fsFacts?:{portFacts?:Array<{LocalAddress:string,LocalPort:number|number}>,customNodes?:Array<{name:string,git?:boolean,commit?:string|null}>,parentCommit?:string|null}|null,
 *   nvml?:{ok:boolean,attempts?:number,error?:string}|null,
 *   tunnel?:{detected:boolean,evidence?:string}|null,
 *   knownMock?:boolean,               // 调用方已确认这是 mock（触发门自校验）
 *   blockedPaths?:string[],             // 传数组进来就能收集被挡的写面/kill 面路径（自检与审计用）
 *   cancelEvidence?:Record<string,number>, // 已取证的取消通路状态（如 {'/interrupt':204}）；缺 ⇒ 该路记 null 未取证
 *   log?:(l:string,m:string)=>void,
 * }} opts
 * @returns {Promise<object>} 见函数体末尾的返回形状
 */
export async function probeService(opts) {
  const { endpoint, transport, localOs = null, auth = null, launch = null, fsFacts = null, nvml = null, tunnel = null, log = () => {} } = opts || {};
  if (!endpoint || !transport || typeof transport.request !== 'function') {
    throw fleetError('DEPENDENCY_MISSING', 'probeService 需要 endpoint + transport（出网唯一出口在 core 侧），本模块不自己发字节');
  }
  const probe = launch?.readyProbe || READY_PROBE_DEFAULT;
  const routes = {};
  const get = async (path) => {
    // **探针永不打写面/kill 面**：`/interrupt` 会停掉别人正在跑的那张图、`/prompt` 会提交作业。
    // 这类路径出现在探测清单里只可能是配置错 ⇒ 响亮拒绝，而不是静默跳过（静默会让人以为探过了）。
    // 取消别人家的作业要的是 `/api/jobs/{id}/cancel` 那条**带 id** 的通路，且由出口规则表按 `deny:kill` 管。
    if (isWritePath(path) || /^\/(interrupt|prompt|free|history|queue\/post)([\/?]|$)/i.test(path)) {
      if (Array.isArray(opts.blockedPaths)) opts.blockedPaths.push(path);
      throw fleetError('EGRESS_DENIED',
        `探测清单里出现写面/kill 面路径 ${path} ⇒ 拒发且**未发出任何请求**（取消作业请走带 id 的 cancel 通路）`,
        { path, rule: 'deny:kill', emitted: false });
    }
    try {
      const r = await transport.request({ url: `${String(endpoint).replace(/\/+$/, '')}${path}`, method: 'GET', headers: { accept: 'application/json' }, timeoutMs: 15_000 });
      const status = Number(r?.status ?? 0);
      routes[path] = status;
      let json = r?.json ?? null;
      if (json == null && typeof (r?.body ?? r?.text) === 'string') { try { json = JSON.parse(r.body ?? r.text); } catch { json = null; } }
      return { status, json, raw: r?.body ?? r?.text ?? null };
    } catch (e) {
      // **"没观测到"与"连不上"是两件事**：transport 说自己没法观测（没取证产物 / 出口被规则挡）
      // 一律照实抛，不许塌成 routes=0 —— 否则 DEPENDENCY_MISSING 会变成台账里一条"服务不可达"，
      // 而那条记录看起来完全合理，最难查。
      if (e?.code === 'DEPENDENCY_MISSING' || e?.code === 'EGRESS_DENIED') throw e;
      routes[path] = 0;                                     // 0＝连不上（与"404 未装"分开记）
      return { status: 0, json: null, raw: null, error: String(e?.message || e) };
    }
  };

  // 1) 就绪探针：默认 `/system_stats` 且要求 `json.comfyui_version` 有值（§12 launch.readyProbe）
  const statsRes = await get(probe.path);
  const system = asObject(statsRes.json?.system ?? statsRes.json);
  const devices = Array.isArray(statsRes.json?.devices) ? statsRes.json.devices : [];
  const ready = statsRes.status === 200 && expectHit(probe.expect, statsRes.json);

  // 2) 取消通路（判据的四条之一，全部只读探测）
  const apiJobs = await get('/api/jobs');
  const queue = await get('/queue');
  // **/interrupt 一律不主动打**：它是"停掉当前正在跑的那张图"的接口（我们的出口规则表里就叫
  // `deny:kill`）。拿它当存活探针 = 为了看一眼对方活着就打断别人的作业，事故半径比收益大得多。
  // 通路是否存在只从**已有取证**读（attest 产物 / 调用方给的 cancelEvidence），读不到就是 null＝未取证。
  const recorded = opts.cancelEvidence ?? {};
  const recordedInterrupt = Object.prototype.hasOwnProperty.call(recorded, '/interrupt')
    ? Number(recorded['/interrupt']) === 200
    : null;
  const cancelPaths = { apiJobs: apiJobs.status === 200, queue: queue.status === 200, interrupt: recordedInterrupt };

  // 3) 环境自审（反作弊，口径复用判据）
  const attest = judgeEnvironment({
    system, devices, nvidiaSmi: nvml || { ok: false, attempts: 0, error: '未注入 nvml 探测（宿主未给 nvidia-smi 能力）' },
    cancelPaths, endpoint, localOs, knownMock: opts.knownMock === true,
  });

  // 4) Manager：族协商 + 已装节点（Manager 自身单列）+ 四态分类
  const manager = createManagerClient({ endpoint, transport, log });
  let managerInfo = null;
  let installed = null;
  try {
    managerInfo = await manager.negotiate();
    installed = managerInfo.absence ? null : await manager.installedNodes();
  } catch (e) {
    managerInfo = { family: 'unknown', managerVersion: null, probes: manager.probes(), absence: null, error: String(e?.message || e) };
  }
  const absence = classifyAbsence({
    transportOk: statsRes.status !== 0,
    versionStatuses: (managerInfo?.probes || []).map((p) => p.status),
    customNodes: fsFacts?.customNodes || null,
    pipManagerInstalled: fsFacts?.pipManagerInstalled ?? null,
    enableManagerFlag: fsFacts?.enableManagerFlag ?? null,
  });

  // 5) 可达面：唯一实现在 `assessReachability`（下面导出）—— 注册前的安全闸门与探测后的判定
  // 必须是同一段代码，否则会出现"闸门没看见的形态，探测看见了 / 反之"这种两套口径的漂移。
  const reach = assessReachability({ fsFacts, launch, endpoint, auth, tunnel });
  const { bindInfo, scope, reachableFrom, authed, rejections, warnings } = reach;

  // 6) 节点版本：先判该目录有没有自己的 .git，绝不让 `git -C` 向上穿透父仓库
  const customNodeVersions = collectCustomNodeVersions({
    customNodes: fsFacts?.customNodes || [],
    parentCommit: fsFacts?.parentCommit ?? null,
  });

  const observationOnly = opts.observationOnly === true || (opts.mode === 'external' && !!bindInfo.unsafeWithoutAuth);
  const candidate = {
    name: opts.name || hostOf(endpoint),
    type: opts.type || 'comfyui',
    mode: opts.mode || 'external',
    endpoint,
    launch: { command: launch?.command ?? null, args: launch?.args ?? null, cwd: launch?.cwd ?? null, env: launch?.env ?? null, readyProbe: probe },
    auth: auth ?? null,
    modelRoots: opts.modelRoots ?? null,
    observationOnly,
    enabled: true,
    autoStart: opts.autoStart === true,
    idleTimeoutMs: opts.idleTimeoutMs ?? null,
    maxConcurrent: opts.maxConcurrent ?? 1,
  };

  return {
    endpoint, ready, routes, system, devices, cancelPaths, attest,
    manager: { ...managerInfo, absence: managerInfo?.absence || absence.state, absenceWhy: absence.why, nextAction: absence.nextAction, installed },
    reachability: reach.reachability,
    customNodeVersions,
    rejections,
    observationOnly,
    candidate,
    evidence: { routes, attest: attest.evidence, localOs, nvml },
  };
}

/**
 * 节点版本采集（**`.git` 穿透是这函数存在的唯一理由**）。
 * 规则：`git !== true`（该目录没有自己的 `.git`）⇒ 版本一律 `null` + 记原因；
 * 给了 commit 但等于父仓库 commit ⇒ 判为穿透（`PARENT_REPO_PENETRATION`），也置 `null`。
 * attest 实测：`__pycache__{git:false}` 不是节点、`ComfyUI-GGUF{git:true, commit 9ecc3c4…}` 才是。
 */
export function collectCustomNodeVersions({ customNodes = [], parentCommit = null, gitProbe = null } = {}) {
  const out = {};
  const notes = [];
  for (const node of customNodes) {
    const name = String(node?.name ?? '').trim();
    if (!name) continue;
    const isPycache = name === '__pycache__' || name.endsWith('.py.example') || name.endsWith('.example');
    let hasOwnGit = node?.git === true;
    let commit = node?.commit ?? null;
    if (gitProbe && typeof gitProbe === 'function') {
      const probed = gitProbe(node) || {};
      if (typeof probed.hasOwnGit === 'boolean') hasOwnGit = probed.hasOwnGit;
      if (probed.commit !== undefined) commit = probed.commit;
    }
    if (!hasOwnGit) {
      out[name] = { commit: null, reason: isPycache ? 'NOT_A_NODE' : 'NO_OWN_GIT' };
      if (!isPycache) notes.push(`${name}: 目录没有自己的 .git ⇒ 版本记 null（不许向上穿透父仓库取 commit）`);
      continue;
    }
    if (commit && parentCommit && normalizeSha(commit) === normalizeSha(parentCommit)) {
      out[name] = { commit: null, reason: 'PARENT_REPO_PENETRATION', raw: commit };
      notes.push(`${name}: rev-parse 拿到的就是 ComfyUI 父仓库的 commit ⇒ 判为穿透，不记为节点版本`);
      continue;
    }
    out[name] = { commit: commit ?? null, reason: commit ? null : 'NO_OWN_GIT' };
  }
  return { versions: out, notes, counted: Object.entries(out).filter(([, v]) => v.commit).length };
}

function bindFromPorts(portFacts, endpoint) {
  if (!Array.isArray(portFacts) || !portFacts.length) return null;
  let port = null;
  try { port = Number(new URL(endpoint).port) || 8188; } catch { port = 8188; }
  const hit = portFacts.find((p) => Number(p?.LocalPort) === port) || portFacts[0];
  return hit?.LocalAddress ? String(hit.LocalAddress) : null;
}

/**
 * 可达面与安全判定（**唯一实现**）。
 * 输入是"已记录的事实"（端口表 / 启动参数 / 鉴权 / 隧道探测），输出面板与安全闸门共用的那一套字段。
 * bind 以**端口表**为事实源，启动参数只是佐证；两者都没有就报 unknown —— 不猜。
 * @param {{fsFacts?:any, launch?:any, endpoint:string, auth?:any, tunnel?:{detected:boolean,evidence?:string}|null}} input
 */
export function assessReachability({ fsFacts, launch, endpoint, auth, tunnel } = {}) {
  const portBind = bindFromPorts(fsFacts?.portFacts, endpoint);
  const argBind = bindFromArgs(launch);
  const bind = portBind || argBind;
  const bindInfo = classifyBind(bind);
  const scope = endpointScope(endpoint);
  const reachableFrom = [];
  if (scope === 'loopback') reachableFrom.push('loopback');
  if (bindInfo.exposed === 'lan' || bindInfo.exposed === 'wan' || scope === 'lan' || scope === 'tailscale' || scope === 'public') {
    if (!reachableFrom.includes('lan')) reachableFrom.push('lan');
  }
  if (tunnel?.detected) reachableFrom.push('tunnel');
  if (!reachableFrom.length) reachableFrom.push('unknown');

  const authed = !!(auth && auth.type && auth.type !== 'none');
  const rejections = [];
  const warnings = [];
  if (bindInfo.unsafeWithoutAuth && !authed) {
    rejections.push({
      code: 'SERVICE_UNSAFE_LISTEN',
      reason: `零鉴权 + 监听 ${bindInfo.bind}（exposed=${bindInfo.exposed}）：邻居可以直接 POST /prompt，我们的 grant/配额都管不住它 ⇒ §12.1 fleet 拒绝该配置`,
      bind: bindInfo.bind, endpoint,
    });
    warnings.push('服务对外可达且无鉴权：请改为只绑 127.0.0.1 或加鉴权，否则不入库');
  }
  if (tunnel?.detected && !authed) {
    warnings.push(`检测到隧道（${tunnel.evidence || 'Cloudflare/trycloudflare 痕迹'}）：训练/推理端点经公网可达，面板必须出红条且训练类动作前置审批（§12.2）`);
  }
  return {
    bind: bind ?? null,
    bindSource: portBind ? 'portTable' : argBind ? 'launchArgs' : 'unknown',
    bindInfo, scope, reachableFrom, authed, rejections, warnings,
    unsafeWithoutAuth: bindInfo.unsafeWithoutAuth === true,
    reachability: {
      bind: bind ?? null,
      bindSource: portBind ? 'portTable' : argBind ? 'launchArgs' : 'unknown',
      ...bindInfo, scope, reachableFrom, authed, warnings,
    },
  };
}

function bindFromArgs(launch) {
  const args = launch?.args;
  if (Array.isArray(args)) {
    const i = args.findIndex((a) => /^--listen(=.*)?$/i.test(String(a)));
    if (i >= 0) {
      const a = String(args[i]);
      if (a.includes('=')) return a.split('=')[1];
      return args[i + 1] ? String(args[i + 1]) : '0.0.0.0';      // `--listen` 不带值时 ComfyUI 默认全绑
    }
    return null;
  }
  const m = /--listen(?:=|\s+)(\S+)/i.exec(String(launch?.command || ''));
  return m ? m[1] : null;
}

/** 就绪判定（§12 的 readyProbe 语义）。**唯一实现** —— fleet.status() 也用它，两处各写一份迟早漂。 */
export function expectReady(probe, json) {
  return expectHit(probe?.expect, json);
}

/**
 * `json.comfyui_version` 这种点路径 + 存在性判定（readyProbe.expect，§12 的字面写法）。
 * **为什么要多兜两层**：§12 把 expect 写成 `json.comfyui_version`，而 ComfyUI 的 `/system_stats`
 * 实际把它放在 `system.comfyui_version` 下（attest 的 snippet 就是 `{"system": {"comfyui_version": "0.46.0"}}`）。
 * 只按字面根路径取 ⇒ 真机永远判不成 ready，面板上一切显示"停止"——那是我们读法错，不是服务没起。
 * 所以按 `根 → system → devices[0]` 三个位置依次找，都找不到才算未命中（不猜、不臆造字段）。
 */
function expectHit(expect, json) {
  if (!expect) return json != null;
  const path = String(expect).replace(/^json\./, '');
  if (!path) return json != null;
  const walk = (root) => {
    let cur = root;
    for (const seg of path.split('.')) {
      if (cur == null || typeof cur !== 'object') return undefined;
      cur = cur[seg];
    }
    return cur;
  };
  const candidates = [json, json?.system, Array.isArray(json?.devices) ? json.devices[0] : undefined];
  return candidates.some((c) => { const v = walk(c); return v != null && v !== ''; });
}

const asObject = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const hostOf = (u) => { try { return new URL(u).hostname.replace(/[^\w.-]/g, '_'); } catch { return 'service'; } };
const normalizeSha = (s) => String(s).toLowerCase().replace(/[^0-9a-f]/g, '').slice(0, 40);
