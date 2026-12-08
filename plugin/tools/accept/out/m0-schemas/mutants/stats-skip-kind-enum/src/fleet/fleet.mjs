// fleet 台账：服务注册 / 状态 / 只读管理面（M1-05，主方案 §12）
// ────────────────────────────────────────────────────────────────────────────
// 这个文件只做三件事：**校验形状 → 过准入闸门 → 落 `media_services`**。
// 三条不可让的纪律：
//  1. **反作弊在入库之前**：`REJECT_FAKE_COMFYUI` 与"不进 `media_services`"是同一条路
//     （注册前先跑 `probe.mjs`/`attest.mjs`，命中就只写审计、一条 services 记录都不 put）。
//     没有放行开关 —— 有开关的闸门等于没有闸门。
//  2. **出网只有一个口子**：本文件不出现 `fetch`；所有 HTTP 走注入的 `transport`，
//     破坏性调用（含被 egress 拒掉的）都要在 `media_stats` 里留下带 `rule` 的一条（§1.3）。
//  3. **进程起停不在这儿**：`start/stop/restart` 只转交注入的 `supervisor`（Lane C 的整组托管，
//     Windows 侧走 Job Object）；没注入就 `DEPENDENCY_MISSING`。我不拼 `Start-Process`、不另造托管。
'use strict';
import {
  SERVICE_TYPES, SERVICE_MODES, SERVICE_STATES, REACHABLE_FROM, ABSENCE_STATES, MANAGER_FAMILIES,
} from '../ledgers/vocab.mjs';
import { normalizeAuthKind, assertNoDangerHeader } from '../providers/capabilities.mjs';
import { parseEndpoint, classifyBind } from './uri.mjs';
import { probeService, expectReady, assessReachability } from './probe.mjs';
import { createManagerClient } from './manager.mjs';
import { fleetError } from './errors.mjs';
import { READY_PROBE_DEFAULT } from './probe.mjs';

const CRED_REF = /^\$\{credential:([A-Za-z0-9_.:-]+)\}$/;
const REQUIRED_FIELDS = ['name', 'type', 'mode', 'endpoint'];

/**
 * @param {{
 *   domains?:{services:any}, store?:{servicesTable:any,egressLogTable:any,servicesGlobal:any},
 *   transport:{request:(o:any)=>Promise<any>}, gate?:{evaluate:(u:string,m:string)=>{allow:boolean,rule:string},assert?:(u:string,m:string)=>any},
 *   ledgers?:{appendStat:(e:any)=>Promise<any>},
 *   supervisor?:{start:Function,stop:Function,restart:Function,readAt:Function,status?:Function},
 *   credentials?:{get:(ref:string)=>Promise<string|null>|string|null},
 *   usedByResolver?:(modelId:string)=>Promise<Array<{runId:string}>>|Array<{runId:string>},
 *   localOs?:string|null, log?:(l:string,m:string)=>void, now?:()=>number,
 * }} opts
 */
export function createFleet(opts = {}) {
  const { transport, gate, ledgers, supervisor, credentials, usedByResolver, localOs = null, log = () => {} } = opts;
  if (!transport || typeof transport.request !== 'function') {
    throw fleetError('DEPENDENCY_MISSING', 'createFleet 需要注入 transport（出网唯一出口在 core 侧 §1.3）');
  }
  const servicesT = opts.store?.servicesTable || opts.domains?.services?.table?.('services');
  const egressT = opts.store?.egressLogTable || opts.domains?.services?.table?.('egress_log');
  const global = opts.store?.servicesGlobal || opts.domains?.services?.global;
  if (!servicesT || !egressT || !global) {
    throw fleetError('DEPENDENCY_MISSING', 'createFleet 需要 media_services 域的 services/egress_log 表与 global（store 或 domains.services）');
  }
  const now = opts.now || (() => Date.now());

  // ── 审计：每次出口调用（含被拒的）都要留下一条带 rule 的 media_stats 事件 ──────────
  async function audit(entry) {
    const e = { kind: entry.allow === false ? 'acl_denied' : 'egress', at: now(), actor: 'fleet', ...entry };
    try {
      if (ledgers && typeof ledgers.appendStat === 'function') await ledgers.appendStat(e);
    } catch (err) {
      log('fleet', `审计写入失败（不改变放行结论，但必须听见）：${err?.message || err}`);
    }
    try {
      const key = `g${String(now()).padStart(14, '0')}${Math.floor(Math.random() * 1e6).toString(36)}`;
      await egressT.put(key, e);
    } catch (err) {
      log('fleet', `egress_log 落表失败：${err?.message || err}`);
    }
    return e;
  }

  /** 出口前置：egress 规则表先决（deny/observationOnly/allowlist），被拒也留痕。 */
  async function egressCheck(url, method = 'GET', extra = {}) {
    if (gate && typeof gate.evaluate === 'function') {
      const r = gate.evaluate(url, method);
      if (!r.allow) {
        await audit({ ...extra, url, method, allow: false, rule: r.rule });
        throw fleetError('EGRESS_DENIED', `出口被规则 ${r.rule} 拒绝：${method} ${url}`, { rule: r.rule, url, method });
      }
      await audit({ ...extra, url, method, allow: true, rule: r.rule });
      return r;
    }
    await audit({ ...extra, url, method, allow: true, rule: 'gate:absent' });   // 没装 gate 也要留痕，不许静默
    return { allow: true, rule: 'gate:absent' };
  }

  /** 生产 transport：egress 先决 + 只准 GET（fleet 面全只读）。 */
  const fleetTransport = {
    request: async ({ url, method = 'GET', headers, timeoutMs }) => {
      const m = String(method || 'GET').toUpperCase();
      if (m !== 'GET') throw fleetError('MANAGER_DENIED', `fleet 只读面不许发 ${m}：${url}`, { emitted: false });
      const service = currentService;
      await egressCheck(url, 'GET', { service: service?.name || null, endpoint: service?.endpoint || null, runId: null });
      const { headers: h2, url: u2 } = await applyAuth(service, headers || {}, url);
      return transport.request({ url: u2, method: 'GET', headers: h2, timeoutMs });
    },
  };
  let currentService = null;   // 给审计补 service 标签（单线程 promise 链里够用）

  /**
   * 出口前注入鉴权头。密钥只在这里进内存一次，**不进台账、不进日志**（`audit` 只记 URL/rule，
   * query 型凭据会把参数名标出来，方便审计侧脱敏）。
   */
  async function applyAuth(service, headers, url) {
    const auth = service?.auth;
    if (!auth || !auth.credentialRef) return { headers: headers || {}, url };
    if (!credentials || typeof credentials.get !== 'function') {
      throw fleetError('DEPENDENCY_MISSING', `服务 ${service.name} 的凭据 ${auth.credentialRef} 无处解引用（未注入 credentials）`);
    }
    const secret = await credentials.get(auth.credentialRef);
    if (secret == null || secret === '') throw fleetError('AUTH', `凭据 ${auth.credentialRef} 取不到或为空（服务 ${service.name}）`);
    if (auth.placement === 'query') {
      const key = auth.name || 'key';
      const u = new URL(url);
      u.searchParams.set(key, secret);
      return { headers: headers || {}, url: u.toString(), redactQuery: key };
    }
    const name = auth.name || 'Authorization';
    if (/security[\s_-]?level/i.test(name)) throw fleetError('BAD_SPEC', '凭据头名撞上 Security-Level：服务端不读它，v1 一律不下发');
    return { headers: { ...(headers || {}), [name]: auth.scheme ? `${auth.scheme} ${secret}` : secret }, url };
  }

  // ── 校验 ──────────────────────────────────────────────────────────────────────
  function validateRecord(input) {
    const reasons = [];
    for (const f of REQUIRED_FIELDS) if (input[f] == null || input[f] === '') reasons.push(`missing:${f}`);
    if (input.type != null && !SERVICE_TYPES.includes(input.type)) reasons.push(`bad_enum:type=${input.type}`);
    if (input.mode != null && !SERVICE_MODES.includes(input.mode)) reasons.push(`bad_enum:mode=${input.mode}`);
    let endpoint = null;
    try { endpoint = parseEndpoint(input.endpoint); } catch (e) { reasons.push(`bad_format:endpoint=${String(e.message).replace(/^BAD_SPEC: */, '')}`); }
    if (input.enabled != null && typeof input.enabled !== 'boolean') reasons.push('bad_type:enabled');
    if (input.autoStart != null && typeof input.autoStart !== 'boolean') reasons.push('bad_type:autoStart');
    if (input.observationOnly != null && typeof input.observationOnly !== 'boolean') reasons.push('bad_type:observationOnly');
    if (input.maxConcurrent != null && !(Number.isInteger(input.maxConcurrent) && input.maxConcurrent >= 1)) reasons.push('bad_range:maxConcurrent');
    if (input.autoStart === true && input.mode !== 'managed') reasons.push('inconsistent:autoStart=true 但 mode≠managed（external 我们没有启停权）');
    // managed 必须有可执行的 launch 与就绪探针（§12 launch 形状）
    if (input.mode === 'managed') {
      const l = input.launch || {};
      if (!l.command || typeof l.command !== 'string') reasons.push('missing:launch.command');
      if (l.args != null && !Array.isArray(l.args)) reasons.push('bad_type:launch.args');
      const rp = l.readyProbe;
      if (!rp || typeof rp.path !== 'string' || !rp.path.startsWith('/')) reasons.push('missing:launch.readyProbe.path');
      else if (typeof rp.expect !== 'string' || !rp.expect) reasons.push('missing:launch.readyProbe.expect');
      else if (!/^json\.[\w.]+$/.test(rp.expect)) reasons.push(`bad_format:launch.readyProbe.expect=${rp.expect}（要写成 json.<字段路径>，探的是"响应里有这个字段"而不是"200 就行"）`);
      if (rp && !(Number.isFinite(rp.timeoutMs) && rp.timeoutMs > 0)) reasons.push('missing:launch.readyProbe.timeoutMs');
      if (input.idleTimeoutMs != null && !(Number.isInteger(input.idleTimeoutMs) && input.idleTimeoutMs >= 0)) reasons.push('bad_range:idleTimeoutMs');
    } else if (input.idleTimeoutMs != null) {
      reasons.push('inconsistent:idleTimeoutMs 只能用于 mode=managed（该字段只回收自有常驻进程，external 的生命周期不归我们管）');
    }
    let authNorm = null;
    if (input.auth && input.auth.type !== 'none') {
      try {
        assertNoDangerHeader(input.auth);          // 复用 providers 的守卫：Security-Level 头 / 明文 credential 一律拒
        // `normalizeAuthKind` 只描述"放在哪、叫什么"，会把 credential 丢掉 ⇒ 这里显式把 **ref 名** 留下。
        // 台账里从头到尾只有 ref 名；密钥本身只在出口调用前解引用一次，不进表、不进日志。
        authNorm = {
          ...normalizeAuthKind(input.auth),
          credentialRef: CRED_REF.exec(String(input.auth.credential ?? ''))?.[1] ?? null,
        };
      } catch (e) { reasons.push(`bad_format:auth=${String(e.message).replace(/^[A-Z_]+: */, '')}`); }
    }
    return { reasons, endpoint, authNorm };
  }

  // ── 注册：准入闸门在 put 之前 ──────────────────────────────────────────────────
  /**
   * @param {object} input §12 的 fleet 记录
   * @param {{probeResult?:object, allowUnverified?:false}} [ctx] `allowUnverified` **故意不提供**：
   *        留一个"跳过反作弊"的口子等于没有反作弊。
   */
  async function register(input, { probeResult } = {}) {
    // **安全闸门排在形状校验之前**：`mode:'managed'` 少个 launch 是形状问题，"零鉴权 + 绑 0.0.0.0"是安全问题。
    // 让形状错误挡在前面，等于告诉调用方"把形状补齐就能裸奔"；放在最前面也才谈得上审计。
    {
      // 复用探测层的同一段可达面判定（`assessReachability` 是唯一实现）：
      // 闸门与面板各算一遍，迟早出现"闸门放行的形态面板报危险"这种两套口径。
      const reach = assessReachability({
        fsFacts: input?.fsFacts ?? null, launch: input?.launch ?? null,
        endpoint: input?.endpoint ?? '', auth: input?.auth ?? null, tunnel: input?.tunnel ?? null,
      });
      if (reach.rejections.some((r) => r.code === 'SERVICE_UNSAFE_LISTEN')) {
        const b = reach.rejections.find((r) => r.code === 'SERVICE_UNSAFE_LISTEN');
        await audit({
          rule: 'fleet_register_rejected', service: input?.name || null, endpoint: input?.endpoint || null,
          allow: false, blocked: ['SERVICE_UNSAFE_LISTEN'], bind: reach.reachability.bind, exposed: reach.reachability.exposed,
        });
        throw fleetError('SERVICE_UNSAFE_LISTEN',
          `服务 ${input?.name} 拒绝入库：${b.reason}（§12.1 安全行）`,
          {
            service: input?.name ?? null, putDone: false,
            reachability: reach.reachability,          // 拒绝也要带可核对的可达面证据（bind 从端口表还是启动参数取的）
            blocked: reach.rejections, warnings: reach.warnings,
          });
      }
    }
    const { reasons, authNorm } = validateRecord(input);
    if (reasons.length) {
      await audit({ rule: 'fleet_validate_reject', service: input?.name || null, endpoint: input?.endpoint || null, allow: false, reasons });
      throw fleetError('BAD_SPEC', `fleet 记录不合格：${reasons.join(' | ')}`, { reasons });
    }
    // 凭据：**台账里只存 ref**，密钥在每次出口调用前才解引用（明文进台账 = 一次泄露长期有效）。
    // 注册时就验一次"能不能解出来"，否则等到第一次出图才炸，用户看到的是莫名其妙的 401。
    if (input.auth && input.auth.type !== 'none' && input.auth.credential != null) {
      const ref = String(input.auth.credential);
      const m = CRED_REF.exec(ref);
      if (!m) throw fleetError('BAD_SPEC', `auth.credential 必须是 \${credential:REF} 形态的引用名，不是明文：${input.name}`);
      if (!credentials || typeof credentials.get !== 'function') {
        throw fleetError('DEPENDENCY_MISSING', `服务 ${input.name} 需要凭据 ${m[1]}，但未注入 credentials（只准经 ctx.credentials 取）`);
      }
      const probe = await credentials.get(m[1]);
      if (probe == null || probe === '') throw fleetError('AUTH', `凭据 ${m[1]} 取不到或为空（服务 ${input.name}）`);
    }
    const result = probeResult || await probeService({
      ...input, auth: authNorm, transport: wrapProbeTransport(input), localOs, log, knownMock: input.knownMock === true,
    });

    // 调用方递来的探测结果必须自带环境自审。缺了就是**没人判过**：既不许无声放行（反作弊被绕开），
    // 也不许拿 undefined.verdict 崩在判据里（那会让"缺件"看起来像实现故障）。
    if (!result.attest || typeof result.attest.verdict !== 'string') {
      await audit({ rule: 'fleet_register_rejected', service: input?.name || null, endpoint: result?.endpoint || input?.endpoint || null, allow: false, blocked: ['ATTEST_MISSING'] });
      throw fleetError('DEPENDENCY_MISSING',
        `服务 ${input?.name} 的探测结果里没有环境自审（attest）⇒ 无法判定真伪，拒绝入库。自己探一次（不传 probeResult）或补上 attest 再来。`,
        { service: input?.name ?? null, missing: 'probeResult.attest', putDone: false });
    }
    const blocked = [];
    if (result.attest?.rejectForRegistration) {
      const blind = result.attest?.gateFailed === true;
      blocked.push({
        code: 'REJECT_FAKE_COMFYUI',
        reason: blind
          ? `调用方已知这是 mock（knownMock）但环境自审没判出来（${(result.attest.notes || []).join('+')}）⇒ 判据瞎了，fail-closed 拒入库`
          : `环境自审未通过：${result.attest.fatal.join(' | ') || '(可疑信号成组)'}${result.attest.suspicion ? ` ｜ 可疑信号 ${result.attest.suspicion} 条` : ''}`,
        evidence: result.attest.evidence,
        gateFailed: blind,
      });
    }
    for (const r of result.rejections || []) blocked.push({ code: r.code, reason: r.reason });
    if (blocked.length) {
      // **只写审计，不 put**：假 ComfyUI 一旦进了 media_services，后面所有准入/配额都会被它带歪
      await audit({
        rule: 'fleet_register_rejected', service: input.name, endpoint: input.endpoint, allow: false,
        blocked: blocked.map((b) => b.code), reasons: blocked.map((b) => `${b.code}: ${b.reason}`),
        attested: result.attest?.verdict || null, reachableFrom: result.reachability?.reachableFrom || null,
      });
      const first = blocked[0];
      throw fleetError(first.code, `服务 ${input.name} 拒绝入库：${blocked.map((b) => `${b.code}(${b.reason})`).join(' | ')}`,
        { blocked, putDone: false, routes: result.routes, attest: result.attest, reachability: result.reachability });
    }

    // §12 的记录形状**永远齐全**（缺的子字段显式 null）：面板与管理面按固定形状渲染，
    // 少一个键和键为 null 是两件事——前者会让调用方分不清"没有"与"没写"。
    const rec = {
      ...input,
      launch: {
        command: input.launch?.command ?? null,
        args: Array.isArray(input.launch?.args) ? input.launch.args : null,
        cwd: input.launch?.cwd ?? null,
        env: input.launch?.env ?? null,
        readyProbe: input.launch?.readyProbe ?? READY_PROBE_DEFAULT,
      },
      modelRoots: Array.isArray(input.modelRoots) ? input.modelRoots : null,
      idleTimeoutMs: input.idleTimeoutMs ?? null,
      maxConcurrent: input.maxConcurrent ?? 1,
      auth: authNorm ?? null,
      observationOnly: result.observationOnly === true || input.observationOnly === true,
      state: result.ready ? 'ready' : 'stopped',
      registeredAt: now(),
      updatedAt: now(),
      attest: { verdict: result.attest.verdict, notes: result.attest.notes, evidence: result.attest.evidence },
      manager: { family: result.manager?.family ?? 'unknown', version: result.manager?.managerVersion ?? null, absence: result.manager?.absence ?? null },
      reachability: { bind: (result.reachability || {}).bind, exposed: (result.reachability || {}).exposed, reachableFrom: (result.reachability || {}).reachableFrom, authed: (result.reachability || {}).authed },
      customNodeVersions: result.customNodeVersions?.versions ?? null,
      bootId: (await global.get())?.bootId ?? null,
    };
    await servicesT.put(rec.name, rec);
    await audit({ rule: 'fleet_register', service: rec.name, endpoint: rec.endpoint, allow: true, state: rec.state, reachableFrom: rec.reachability.reachableFrom });
    log('fleet', `注册 ${rec.name}（${rec.type}/${rec.mode}）state=${rec.state} reachableFrom=${rec.reachability.reachableFrom.join('+')}`);
    return { registered: true, service: rec, warnings: (result.reachability || {}).warnings };
  }

  function wrapProbeTransport(input) {
    const svc = { name: input.name, endpoint: input.endpoint };
    return {
      request: async ({ url, method = 'GET', headers, timeoutMs }) => {
        currentService = svc;
        try { return await fleetTransport.request({ url, method, headers, timeoutMs }); }
        finally { currentService = null; }
      },
    };
  }

  // ── 管理面（§12：list/status/start/stop/restart/probe/logs/models）──────────────
  async function requireService(name) {
    const rec = await servicesT.get(String(name));
    // `NOT_FOUND` 而不是 `BAD_SPEC`：名字是个合法字符串，缺的是"对端有这条记录"这个**事实**。
    // 混成一个码，面板就分不出"你参数写错了"和"这台机器上没这个服务"（lead 裁定 2026-12-04）。
    // 也不写 `failure.code`：什么都没发生，不是"这次操作失败了"。
    if (!rec) {
      throw fleetError('NOT_FOUND', `media_services 里没有服务 ${JSON.stringify(name)}（id 合法但对端不存在 ⇒ 记 not_found，不是入参不合规）`,
        { name, applied: false, reason: 'unknown_id' });
    }
    return rec;
  }

  async function list({ includeDisabled = true } = {}) {
    const rows = [];
    for (const [, rec] of await servicesT.entries()) {
      if (!includeDisabled && rec.enabled === false) continue;
      rows.push({
        name: rec.name, type: rec.type, mode: rec.mode, endpoint: rec.endpoint, state: rec.state || 'absent',
        enabled: rec.enabled !== false, autoStart: rec.autoStart === true, observationOnly: rec.observationOnly === true,
        reachableFrom: rec.reachability?.reachableFrom || ['unknown'],
        managerFamily: rec.manager?.family || 'unknown', attested: rec.attest?.verdict || null,
      });
    }
    rows.sort((a, b) => String(a.name).localeCompare(String(b.name)));
    return rows;
  }

  /** 状态 = 一次只读就绪探测（**不碰 live 实例的写面**），并回写台账。 */
  async function status(name, { live = true } = {}) {
    const rec = await requireService(name);
    if (!live) return { name: rec.name, state: rec.state || 'absent', cached: true };
    const probe = rec.launch?.readyProbe || { path: '/system_stats', expect: 'json.comfyui_version', timeoutMs: 10_000 };
    const url = `${String(rec.endpoint).replace(/\/+$/, '')}${probe.path}`;
    let state = 'unreachable';
    let lastError = null;
    try {
      currentService = rec;
      await egressCheck(url, 'GET', { service: rec.name, endpoint: rec.endpoint });
      const r = await transport.request({ url, method: 'GET', headers: { accept: 'application/json' }, timeoutMs: probe.timeoutMs || 10_000 });
      const statusNo = Number(r?.status ?? 0);
      let json = r?.json ?? null;
      if (json == null && typeof (r?.body ?? r?.text) === 'string') { try { json = JSON.parse(r.body ?? r.text); } catch { json = null; } }
      // 就绪判定复用 probe 的**同一个** expectReady：注册时判 ready、探状态时判 degraded，
      // 两个答案都是"真"的就说明判定被写了两份（这一类漂移最难查，因为每次单看都像对的）。
      if (statusNo === 200 && expectReady(probe, json)) state = 'ready';
      else if (statusNo === 200) state = 'degraded';        // 通了但探针字段缺失：如实降级，不谎报 ready
      else if (statusNo === 0) state = 'unreachable';
      else state = 'degraded';
    } catch (e) {
      state = 'unreachable';
      lastError = String(e?.message || e);
    } finally {
      currentService = null;
    }
    if (!SERVICE_STATES.includes(state)) state = 'unreachable';
    const next = { ...rec, state, updatedAt: now(), lastProbeAt: now(), lastProbeError: lastError };
    await servicesT.put(rec.name, next);
    return { name: rec.name, state, endpoint: rec.endpoint, lastProbeAt: next.lastProbeAt, error: lastError, observationOnly: rec.observationOnly === true };
  }

  /** 探一个候选配置（**不落库**）：给面板"先看看这台行不行"用。 */
  async function probe(candidate, { fsFacts = null, nvml = null, tunnel = null } = {}) {
    const { reasons, authNorm } = validateRecord(candidate);
    if (reasons.length) throw fleetError('BAD_SPEC', `候选记录不合格：${reasons.join(' | ')}`, { reasons });
    const result = await probeService({ ...candidate, auth: authNorm, transport: wrapProbeTransport(candidate), localOs, fsFacts, nvml, tunnel, log });
    await audit({ rule: 'fleet_probe', service: candidate.name, endpoint: candidate.endpoint, allow: true, verdict: result.attest.verdict, dryRun: true });
    return result;
  }

  // 起停：只转交，不实现
  async function lifecycle(op, name) {
    const rec = await requireService(name);
    if (rec.observationOnly === true) {
      await audit({ rule: `fleet_${op}_observation_only`, service: rec.name, endpoint: rec.endpoint, allow: false });
      throw fleetError('EGRESS_DENIED', `服务 ${rec.name} 是 observationOnly（只观测不接管），拒绝 ${op}`, { service: rec.name });
    }
    if (rec.mode !== 'managed') {
      throw fleetError('NO_CONTROLLER', `${op} 只对 mode=managed 开放；${rec.name} 是 external（我们没有启停权，只连已有端点）`, { service: rec.name });
    }
    if (!supervisor || typeof supervisor[op] !== 'function') {
      throw fleetError('DEPENDENCY_MISSING',
        `${op}(${rec.name}) 需要注入 supervisor（Lane C 的整组托管契约：Windows 走 Job Object 整组终止、两 PID 一起停），fleet 不自己拼 Start-Process/taskkill`,
        { service: rec.name, missing: 'supervisor' });
    }
    await audit({ rule: `fleet_${op}`, service: rec.name, endpoint: rec.endpoint, allow: true });
    const out = await supervisor[op](rec);
    const next = { ...rec, state: op === 'start' ? 'starting' : op === 'stop' ? 'stopped' : 'starting', updatedAt: now(), lastLifecycleAt: now(), lastLifecycleOp: op };
    await servicesT.put(rec.name, next);
    return { service: rec.name, op, result: out ?? null, state: next.state };
  }

  /**
   * 日志：**只许 `readAt` 续读**（主方案 §12"logs 走 ctx.jobs 输出环禁止整读"）。
   * 整读一个大日志文件会把面板和通道一起拖死，而且没有增量语义根本没法轮询。
   */
  async function logs({ name, fromOffset, maxBytes = 64 * 1024 }) {
    const rec = await requireService(name);
    if (!Number.isInteger(fromOffset) || fromOffset < 0) {
      await audit({ rule: 'fleet_logs_full_read_denied', service: rec.name, endpoint: rec.endpoint, allow: false });
      throw fleetError('LOG_FULL_READ_FORBIDDEN',
        `logs 必须带 fromOffset（上次返回的 nextOffset）续读；整读一律拒绝：${rec.name}（收到 fromOffset=${JSON.stringify(fromOffset)}）`,
        { service: rec.name, fromOffset: fromOffset ?? null });
    }
    if (!supervisor || typeof supervisor.readAt !== 'function') {
      throw fleetError('DEPENDENCY_MISSING', `logs(${rec.name}) 需要注入 supervisor.readAt（输出环/ctx.jobs 的增量读接口）`, { service: rec.name, missing: 'supervisor.readAt' });
    }
    const out = await supervisor.readAt(rec, fromOffset, maxBytes) || {};
    // **字节上限由我们兜底，不信任 supervisor 自觉**：§12 禁整读的理由就是"一次读爆内存/上下文"，
    // 只要返回值能超过 maxBytes，那条禁令就等于没有 —— 所以这里截断 + 如实标 truncated。
    const cap = Number.isInteger(maxBytes) && maxBytes > 0 ? maxBytes : 64 * 1024;
    let text = typeof out.text === 'string' ? out.text : null;
    let truncated = false;
    if (text != null) {
      const size = Buffer.byteLength(text, 'utf8');
      if (size > cap) {
        // 按字节截断后可能切断多字节字符：切到 cap 再退回最后一个完整字符边界
        const buf = Buffer.from(text, 'utf8').subarray(0, cap);
        text = buf.toString('utf8').replace(/\uFFFD$/, '');
        truncated = true;
      }
    }
    const bytes = Number.isFinite(Number(out.bytes)) ? Math.min(Number(out.bytes), cap) : (text != null ? Buffer.byteLength(text, 'utf8') : null);
    if (Number.isFinite(Number(out.bytes)) && Number(out.bytes) > cap) truncated = true;
    return {
      service: rec.name, fromOffset, ...out, text, bytes, truncated,
      // 续读游标按**实际交出去的字节数**推进；让 supervisor 的 nextOffset 直接透传，
      // 截断过的话下一轮就会跳过一段日志（丢日志比慢一点难查得多）。
      maxBytes: cap,
      nextOffset: truncated || out.text != null ? fromOffset + (bytes ?? 0) : out.nextOffset,
    };
  }

  /**
   * 模型清单（Manager 只读 + `usedBy` 引用计数）。
   * `usedByResolver` 没注入时 `usedBy` 记 `null` + 说明 —— **不猜数**，猜出来的引用计数比没有更坏。
   */
  async function models(name, { folder = null, mode } = {}) {
    const rec = await requireService(name);
    currentService = rec;
    try {
      const client = createManagerClient({
        endpoint: rec.endpoint, transport: wrapProbeTransport(rec), log,
        // 拒绝与对端故障都要进 `media_stats`：禁令的执行情况必须数得出来，不能只写在注释里
        onDeny: (d) => audit({ rule: d.rule || 'manager_denied', service: rec.name, endpoint: rec.endpoint, allow: false, path: d.path ?? null, method: d.method ?? 'GET' }),
        onFault: (f) => audit({ rule: f.code === 'PEER_CONTRACT' ? 'peer_contract' : 'peer_fault', code: f.code || 'PEER_FAULT', service: rec.name, endpoint: rec.endpoint, allow: true, path: f.path ?? null, status: f.status ?? null }),
      });
      const local = await client.models({ folder });
      const ext = await client.externalModels({ mode });
      const withUsed = async (rows) => {
        const out = [];
        for (const m of rows || []) {
          let usedBy = null;
          let usedByNote = 'usedByResolver 未注入 ⇒ 引用计数未知（不猜）';
          if (usedByResolver) {
            try {
              const hits = await usedByResolver(m?.id || m?.name || (folder ? `${folder}/${m?.name}` : m?.name));
              usedBy = (hits || []).map((h) => h.runId).filter(Boolean);
              usedByNote = usedBy.length ? null : '无 run 引用（可回收候选）';
            } catch (e) { usedByNote = `usedBy 查询失败：${String(e?.message || e)}`; }
          }
          out.push({ ...m, usedBy, usedByNote });
        }
        return out;
      };
      return {
        service: rec.name, endpoint: rec.endpoint,
        models: await withUsed(local.models), modelsState: local.state, folder: local.folder,
        externalModels: ext.models, externalState: ext.state, externalHint: ext.hint ?? null,
        mustNotRenderAs: ext.mustNotRenderAs ?? (local.state === 'empty_list' ? '没有可用模型' : undefined),
      };
    } finally {
      currentService = null;
    }
  }

  /** 只读 Manager 面（族协商 + 清单 + 档位显示 + 手工命令），给面板与判据用。 */
  async function managerSurface(name) {
    const rec = await requireService(name);
    currentService = rec;
    const client = createManagerClient({
      endpoint: rec.endpoint, transport: wrapProbeTransport(rec), log, readConfigIni: opts.readConfigIni || null,
      onDeny: (d) => audit({ rule: d.rule || 'manager_denied', service: rec.name, endpoint: rec.endpoint, allow: false, path: d.path ?? null, method: d.method ?? 'GET' }),
      onFault: (f) => audit({ rule: f.code === 'PEER_CONTRACT' ? 'peer_contract' : 'peer_fault', code: f.code || 'PEER_FAULT', service: rec.name, endpoint: rec.endpoint, allow: true, path: f.path ?? null, status: f.status ?? null }),
    });
    return {
      service: rec.name,
      client,
      async readout() {
        const family = await client.negotiate();
        const catalog = await client.nodeCatalog();
        const installed = catalog.degraded ? catalog.installed : await client.installedNodes();
        const gears = await client.configGears();
        return {
          family: family.family, managerVersion: family.managerVersion, probes: family.probes,
          catalog, installed,
          nodeCount: installed?.nodeCount ?? 0,
          managerSelf: installed?.managerSelf ?? null,        // Manager 自己不算进 nodeCount（口径机判见 selfcheck）
          gears,
          absence: gears ? null : null,
        };
      },
      manualCommands: client.manualCommands,
      release: () => { currentService = null; },
    };
  }

  async function unregister(name) {
    const rec = await requireService(name);
    await servicesT.delete(rec.name);
    await audit({ rule: 'fleet_unregister', service: rec.name, endpoint: rec.endpoint, allow: true });
    return { unregistered: rec.name };
  }

  /** boot 时把上次留下的状态如实标 `absent/unreachable`，**不许**沿用上一世的 ready（那是假就绪）。 */
  async function healOnBoot({ bootId } = {}) {
    const g = (await global.get()) || {};
    await global.set({ ...g, bootId: bootId ?? g.bootId ?? `b${now()}`, lastHealAt: now() });
    const touched = [];
    for (const [key, rec] of await servicesT.entries()) {
      if (rec.state === 'ready' || rec.state === 'starting') {
        await servicesT.put(key, { ...rec, state: SERVICE_STATES[5], updatedAt: now(), healedAt: now() });   // unreachable
        touched.push(key);
      }
    }
    if (touched.length) log('fleet', `boot heal：${touched.length} 个服务从 ready/starting 打成 unreachable（新进程还没探过，不许沿用上一世状态）`);
    return { bootId: (await global.get())?.bootId ?? null, touched };
  }

  return {
    register, unregister, list, status, probe,
    start: (n) => lifecycle('start', n), stop: (n) => lifecycle('stop', n), restart: (n) => lifecycle('restart', n),
    logs, models, managerSurface, healOnBoot,
    // 词汇暴露给面板/判据（**不在别处复制字面量**）
    enums: { SERVICE_TYPES, SERVICE_MODES, SERVICE_STATES, REACHABLE_FROM, ABSENCE_STATES, MANAGER_FAMILIES },
    // 同一个审计口交给装配层复用：契约面自己创建的 Manager 客户端也要把拒绝记进同一本账
    audit,
    stats: async () => ({ services: (await list()).length, counter: (await global.get()) || null }),
  };
}
