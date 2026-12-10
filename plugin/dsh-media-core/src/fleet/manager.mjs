// ComfyUI-Manager **只读**客户端（M1-06；写操作 v1 一律拒绝并给手工命令）
// ────────────────────────────────────────────────────────────────────────────
// 三条真机结论决定了这份代码的形状（证据：docs/attest/manager-geekpro-2026-12-03.json、
// docs/attest/geekpro-2026-12-03.json、主方案 §13-2/§13-3）：
//
//  1. **族协商**：真机 custom_nodes clone 装法跑的是裸路径 V3.44，`/v2/*` **至今仍然 404**
//     （12-03 与 12-04 两次取证都是 404，不是当时没装好的历史遗留，也不是旧档笔误）；
//     `/v2` 一族只在 pip 包 `comfyui_manager==4.2.2` 里注册 ⇒ 族取决于**怎么装的**，不取决于分支名。
//     ⇒ 固定顺序：先 `GET /manager/version` 判版本再选族，**不得先打 `/v2`**（每轮白烧一次往返）。
//     ComfyUI 另把整套路由镜像到 `/api` 前缀 ⇒ 二选一即可，**不得两边各打一次当"二次确认"**。
//  2. **`mode` 是硬要求**：`getlist` / `getmappings` / `externalmodel/getlist` 不带 `mode`
//     直接 500（源码 `request.rel_url.query["mode"]` 硬下标 → KeyError）。一律默认带 `?mode=cache`，
//     并允许降级到 `GET /customnode/installed`。`mode=latest` 在 raw.githubusercontent 不通时
//     返回**空清单** ⇒ "空清单 ≠ 没有节点"（四态里的 `empty_list`）。
//  3. **危险度不在客户端**：`Security-Level` 头**服务端不读**（全仓 0 命中 + 差分实验状态码一致），
//     档位由 `config.ini` 的 `security_level/network_mode/db_mode/allow_*` 决定且**只在启动时读一次**
//     ⇒ 本客户端**永不下发该头**、也不写"已用请求头收紧"的措辞；只**读取并如实显示**当前档位，
//     要改档一律给"停机改 config.ini 再重启"的手工步骤（已裁 v1 只读）。
//
// 出网仍然只有一个口子：所有请求都走注入的 `transport`（生产环境由 core 的 egress 唯一出口实现），
// 本文件不许出现 `fetch`／`http.request`。
'use strict';
import { ABSENCE_STATES, MANAGER_FAMILIES } from '../ledgers/vocab.mjs';
import { withQuery } from './uri.mjs';
import { fleetError } from './errors.mjs';
import { parseJsonPrefix, salvageContainer, extractVerEntries, readShape } from './jsonx.mjs';

/** 只读白名单：路径前缀 ⇒ 允许 GET。白名单之外一律 `MANAGER_DENIED`（**在发字节之前**）。 */
const READ_PREFIXES = [
  '/manager/version', '/v2/manager/version', '/api/manager/version',
  '/customnode/getlist', '/customnode/getmappings', '/customnode/installed', '/customnode/failed',
  '/externalmodel/getlist', '/externalmodel/getmappings',
  '/snapshot/current', '/manager/db_mode', '/manager/policy/component', '/manager/preview_method',
  '/manager/notice', '/manager/channel_url_list', '/models', '/system_stats', '/object_info',
  '/api/customnode/', '/api/externalmodel/', '/api/snapshot/current', '/api/manager/', '/api/models',
];

/**
 * 写面（v1 只读 ⇒ 一律拒）。**命中即抛，且 transport 一次都不该被调用** ——
 * "未发出"是判据要看的（§3.2-2 口径），所以自检查 `stats().emittedWrites === 0`。
 */
const WRITE_PATTERNS = [
  /\/customnode\/(install|update|restore|uninstall)(?:$|[\/?])/i,   // 边界不能少：`installed` 是只读清单，别让 `install` 前缀把它误判成写面
  /\/externalmodel\/(install|update|delete)/i,
  /\/manager\/queue(\/|$)/i,            // 装/卸都排队到这里，只读面不许碰
  /\/manager\/reboot/i,                 // egress 也永久拒（§1.3）
  /\/snapshot\/(save|restore)/i,
  /\/model-folder/i,
  /\/manager\/(set|switch|update-comfyui)/i,
];

/**
 * 写面判定（**第二道闸**，与只读白名单互为兜底：白名单哪天被放宽，写面还得在这儿挡一次）。
 * 单独导出是为了能**单独机判** —— 挡在没人测的路径上的守卫等于没有守卫。
 * 边界 `(?:$|[\/?])` 是必须的：`installed` 是只读清单，别被 `install` 前缀误伤（真踩过）。
 */
export function isWritePath(path) {
  return WRITE_PATTERNS.some((re) => re.test(String(path || '')));
}

/** 必须带 `mode` 的三个端点（源码硬下标取参，缺了就 500）。 */
/**
 * 判「解析器把内容吞了」的原始 body 下限。
 * 真机那份 `db_mode=cache` 的 getlist 清单是 5.6 MB；真·空清单（`{"node_packs":{}}`）只有几十字节，
 * 所以按体量判不会误伤合法的空清单。
 */
const MIN_SUSPECT_EMPTY_BODY = 64 * 1024;

const MODE_REQUIRED = ['/customnode/getlist', '/customnode/getmappings', '/externalmodel/getlist'];
const MODES = ['cache', 'latest', 'local'];

/**
 * @param {{endpoint:string, transport:{request:(o:any)=>Promise<any>}, log?:(l:string,m:string)=>void,
 *          timeoutMs?:number, readConfigIni?:( )=>Promise<object|null>}} opts
 */
export function createManagerClient({ endpoint, transport, log = () => {}, timeoutMs = 15_000, readConfigIni = null, onDeny = null, onFault = null } = {}) {
  if (!transport || typeof transport.request !== 'function') {
    throw fleetError('DEPENDENCY_MISSING', 'Manager 客户端必须注入 transport（出网唯一出口），本模块不自己 fetch');
  }
  const base = String(endpoint || '').replace(/\/+$/, '');
  const stats = { calls: 0, denied: 0, emittedWrites: 0, peerFault: 0, byStatus: {} };
  /**
   * 拒绝的唯一出口：计数 + **把这条拒绝交给台账去统计**（`onDeny` 由装配层接到 `media_stats`）。
   * 只在内存里 `denied++` 是不够的 —— "我们拒了多少次写"必须数得出来，否则禁令的执行情况永远只能靠嘴说。
   */
  async function deny(rule, message, extra = {}) {
    stats.denied++;
    // **await 回调**：审计是异步落账，fire-and-forget 会让"抛错之后那条账到底有没有落"变成竞态
    // （真踩过：同一次调用里两个客户端各拒一次，第二个的账在抛错后丢掉 ⇒ 统计少数一条）。
    try { await Promise.resolve(onDeny && onDeny({ rule, ...extra })); } catch (e) { log('fleet', `onDeny 回调失败（不改变拒绝结论）：${e?.message || e}`); }
    throw fleetError('MANAGER_DENIED', message, { emitted: false, ...extra });
  }
  /** 协商结果缓存：族一旦定了就别每轮重探（判据盯着"白烧往返"）。 */
  let family = null;
  let negotiated = null;

  async function raw(pathWithQuery, { method = 'GET' } = {}) {
    const url = `${base}${pathWithQuery}`;
    const headers = { accept: 'application/json, text/plain;q=0.9' };
    // 兜底守卫：任何调用方想塞 Security-Level 头都在这里挡死（§13-3 服务端不读它）。
    for (const k of Object.keys(headers)) {
      if (/security[\s_-]?level/i.test(k)) throw fleetError('BAD_SPEC', 'Manager 请求里出现 Security-Level 头：服务端不读它，v1 一律不发');
    }
    stats.calls++;
    const res = await transport.request({ url, method, headers, timeoutMs });
    const status = Number(res?.status ?? 0);
    stats.byStatus[status] = (stats.byStatus[status] || 0) + 1;
    return { status, body: res?.body ?? res?.text ?? null, json: pickJson(res), url };
  }

  /**
   * 只读 GET，**发字节之前**先过白名单/写面判定。
   * @param {string} path 以 `/` 开头
   * @param {{query?:Record<string,any>, mode?:string, __diagnosticNoMode?:boolean}} [opts]
   *        `__diagnosticNoMode` 只给自检用（复现"不带 mode → 500"这条真机事实），生产路径不走它。
   */
  async function get(path, opts = {}) {
    if (typeof path !== 'string' || !path.startsWith('/')) throw fleetError('BAD_SPEC', `Manager path 必须以 / 开头：${path}`);
    // **显式拒非 GET**，而不是悄悄降级成 GET：把 POST 吞掉再发一个 GET，等于对调用方谎报"我发了什么"。
    const method = String(opts.method || 'GET').toUpperCase();
    if (method !== 'GET') {
      await deny('manager_method_forbidden',
        `Manager 只读面只准 GET，收到 ${method} ${path} ⇒ 已拒绝且**未发出任何请求**（写操作 v1 不提供，见 manualCommands()）`,
        { path, method, nextAction: 'manual' });
    }
    if (isWritePath(path)) {
      await deny('manager_write_forbidden',
        `Manager 写操作 v1 只读，已拒绝且**未发出任何请求**：${path}（改档/装卸请走手工命令，见 manualCommands()）`,
        { path, nextAction: 'manual' });
    }
    const allowed = READ_PREFIXES.some((p) => path === p || path.startsWith(p.endsWith('/') ? p : `${p}?`) || path.startsWith(`${p}/`) || path.startsWith(`${p}?`));
    if (!allowed) {
      await deny('manager_not_whitelisted', `Manager 只读白名单之外的路径一律拒绝：${path}`, { path });
    }
    const needsMode = MODE_REQUIRED.some((p) => path === p || path.startsWith(`${p}?`));
    let query = { ...(opts.query || {}) };
    if (needsMode && !opts.__diagnosticNoMode) {
      const mode = opts.mode ?? 'cache';
      if (!MODES.includes(mode)) throw fleetError('BAD_SPEC', `Manager mode 越出枚举：${mode}（只准 ${MODES.join('/')}）`);
      query.mode = mode;
    } else if (needsMode && opts.__diagnosticNoMode) {
      delete query.mode;      // 自检专用：故意不带，复现服务端 500
    }
    const r = await raw(withQuery(path.split('?')[0], { ...query, ...spreadExistingQuery(path) }));
    // 5xx 分两格，别塌成一格：
    //   · **mode 类端点**的 500 = 真机源码 `query["mode"]` 硬下标的 KeyError ⇒ 我们的口径问题，
    //     交给上层按 `MANAGER_BAD_QUERY` 降级（不谎报"没有节点"）；
    //   · **其余只读端点**的 5xx = 请求合法、我方没做错，是**对端自己出错** ⇒ `PEER_FAULT`。
    //     刻意不复用 IPC 那个表示"帧格式坏"的 `BAD_RESPONSE`（core 映射表里它 → null，不进 run），
    //     同词两义是排障灾难（lead 裁定 2026-12-04）。
    // 200 但**根本不是 JSON**（上游挂了个 HTML/纯文本错误页却回 200，代理背后常见）：
    // 这是"请求做成了、应答不合契约" ⇒ `PEER_CONTRACT`，与 5xx 的 `PEER_FAULT` 分开——
    // 5xx 值得重试，200-不合契约盲目重试只会把同一份坏应答再拿一次。
    // 截断的 JSON 不算（attest 的 snippet 就是截断的，里面有 `{`/`[`，交给 readShape 诚实处理）。
    // Manager 的 version 端点是**纯文本**（`4.2.2` / `V3.44...`），拿 JSON 契约卡它就是安错口径；
    // 三条族探测路由都是这个形状，按路径整条豁免（不是按调用方豁免，免得哪天换个入口又漏）。
    const TEXT_FACE = /^\/(?:v2\/|api\/)?manager\/version$/i;
    if (r.status === 200 && r.json == null && !TEXT_FACE.test(path.split('?')[0])) {
      const text = typeof r.body === 'string' ? r.body : '';
      if (text.trim().length > 0 && !/[{[]/.test(text)) {
        try { await Promise.resolve(onFault && onFault({ path, status: 200, url: r.url, code: 'PEER_CONTRACT' })); }
        catch (e) { log('fleet', `onFault 回调失败（不改变判定）：${e?.message || e}`); }
        throw fleetError('PEER_CONTRACT',
          `对端 200 但应答不合契约：${path} 返回的不是 JSON（前 60 字符：${JSON.stringify(text.slice(0, 60))}）⇒ 既不按"没有数据"渲染，也不当 5xx 重试`,
          { path, status: 200, emitted: true, nextAction: 'do_not_retry' });
      }
    }
    if (r.status >= 500 && !needsMode) {
      stats.peerFault++;
      log('fleet', `对端 5xx：${path} → ${r.status}（onFault=${typeof onFault}）`);
      try { await Promise.resolve(onFault && onFault({ path, status: r.status, url: r.url, code: 'PEER_FAULT' })); }
      catch (e) { log('fleet', `onFault 回调失败（不改变判定）：${e?.message || e}`); }
      throw fleetError('PEER_FAULT',
        `对端 5xx：${path} → ${r.status}（请求合法、我方没做错 ⇒ 记 PEER_FAULT；不是 BAD_SPEC 的入参不合规，也不是 IPC 里表示帧格式坏的那个词）`,
        { path, status: r.status, emitted: true, nextAction: 'retry_later' });
    }
    return { ...r, mode: query.mode ?? null, path };
  }

  /**
   * 族协商（**唯一入口**，其余方法都先经过它）。
   * 顺序：`/manager/version` →（404 才）`/v2/manager/version` →（仍 404 才）`/api/manager/version` 镜像。
   * @returns {Promise<{family:string, managerVersion:string|null, probes:Array<{path:string,status:number}>, absence:string|null, evidence:object}>}
   */
  async function negotiate() {
    if (negotiated) return negotiated;
    const probes = [];
    const bare = await getOr404('/manager/version');
    probes.push({ path: '/manager/version', status: bare.status });
    let status = bare.status;
    let body = bare.json ?? bare.body;
    let usedPath = '/manager/version';

    if (status === 404) {
      const v2 = await getOr404('/v2/manager/version');
      probes.push({ path: '/v2/manager/version', status: v2.status });
      if (v2.status === 200) { status = 200; body = v2.json ?? v2.body; usedPath = '/v2/manager/version'; }
    }
    if (status === 404) {
      // `/api` 是镜像前缀：二选一即可，**不是**"再确认一次"（前面已经拿到 404 才打它）
      const mirror = await getOr404('/api/manager/version');
      probes.push({ path: '/api/manager/version', status: mirror.status });
      if (mirror.status === 200) { status = 200; body = mirror.json ?? mirror.body; usedPath = '/api/manager/version'; }
    }

    const versionText = extractVersion(body);
    if (status !== 200 || !versionText) {
      family = MANAGER_FAMILIES[2];                     // none：三条都探不到
      negotiated = { family, managerVersion: null, probes, absence: null, evidence: { probes, reason: '三条 version 路由都拿不到' } };
      return negotiated;
    }
    family = /^v?\s*4\./i.test(versionText) ? MANAGER_FAMILIES[1] : MANAGER_FAMILIES[0];   // V4.x→/v2，其余（V3.x）→裸路径
    negotiated = {
      family, managerVersion: versionText, probes, absence: null,
      evidence: { probes, viaPath: usedPath, note: '族取决于装法（custom_nodes clone vs pip 包），不取决于分支名' },
    };
    log('fleet', `Manager 族协商：${versionText} → ${family}（via ${usedPath}）`);
    return negotiated;
  }

  /** `getlist` 家族：200 且非空才算"清单可用"；500 → 记 `MANAGER_BAD_QUERY` 并让调用方降级。 */
  async function nodeCatalog({ mode } = {}) {
    await negotiate();
    const r = await get('/customnode/getlist', { mode });
    if (r.status === 500) {
      const degraded = await installedNodes({ bypassCatalog: true });
      return {
        state: null, via: '/customnode/getlist', status: 500,
        code: 'MANAGER_BAD_QUERY',
        reason: '服务端源码用 query["mode"] 硬下标取参，缺 mode 直接 KeyError ⇒ 一律带 ?mode=cache',
        degraded: true, degradedTo: '/customnode/installed', installed: degraded,
      };
    }
    if (r.status === 404) return { state: ABSENCE_STATES[0], via: '/customnode/getlist', status: 404, nodes: {} };
    if (r.status !== 200) return { state: ABSENCE_STATES[0], via: '/customnode/getlist', status: r.status, nodes: {} };
    const shape = readShape(r.body ?? '', 'node_packs');
    const packs = (r.json && (r.json.node_packs || r.json.packages))
      ?? (shape.present && shape.complete ? shape.value : null);
    if (packs == null) {
      // 响应读不出来（fixture snippet 被 attest 截断、或服务端给了非预期体）⇒ **未知**，
      // 不许把"我读不出来"说成"它没有"—— 与"空清单≠没有"是同一条原则的两个方向。
      return {
        state: null, shapeUntrusted: true, via: '/customnode/getlist', status: 200, nodes: {}, count: null, mode: r.mode,
        mustNotRenderAs: '没有可用节点',
        hint: `清单响应 ${r.status} 但结构不完整/不可解析（node_packs ${shape.present ? '被截断' : '缺席'}），只能报未知`,
      };
    }
    const names = Object.keys(packs);
    // **解析器把内容吞了 ≠ 空清单**（真机陷阱 2026-12-04）：PowerShell 5.1 的 ConvertFrom-Json
    // 会把 5.6 MB 的 `/customnode/getlist?mode=cache`（config.ini 里 `db_mode=cache` 那份）解析成
    // **0 个 pack**（`$g.store` 为 null ⇒ 计数 0/1）。这时"0 条"是**解析器**的事实，不是服务端的事实，
    // 落成 empty_list / not_installed 就等于对面板宣布"这台机器一个节点都没装"。
    // 只按**原始 body 的体量**判：真·空清单的 body 只有几十字节，不会踩到这条线。
    const rawBody = String(r.body ?? '');
    if (!names.length && rawBody.length >= MIN_SUSPECT_EMPTY_BODY) {
      return {
        state: null, shapeUntrusted: true, via: '/customnode/getlist', status: 200, nodes: {}, count: null, mode: r.mode,
        mustNotRenderAs: '没有可用节点 / 未安装任何节点 / 空清单',
        hint: `解析后 0 条，但原始响应有 ${rawBody.length} 字节 ⇒ 是解析器吞了内容（PowerShell 5.1 ConvertFrom-Json 对 db_mode=cache 大清单的已知行为），按未知处理；要判"装了哪些"改走 /customnode/installed 交叉核对`,
        evidence: { bodyBytes: rawBody.length, parsedEntries: 0, suspectParser: 'powershell-5.1-ConvertFrom-Json' },
      };
    }
    if (!names.length) {

      // **空清单 ≠ 没有节点**：latest 走 raw.githubusercontent，网络不通时就是空 dict。
      return {
        state: ABSENCE_STATES[3], via: '/customnode/getlist', status: 200, nodes: {}, mode: r.mode,
        mustNotRenderAs: '没有可用节点 / 未安装任何节点',
        hint: r.mode === 'latest'
          ? 'mode=latest 时 channel（raw.githubusercontent）不可达就返回空清单；要判"装了哪些"改走 /customnode/installed'
          : `mode=${r.mode} 返回空清单，需与 /customnode/installed 交叉核对再下结论`,
      };
    }
    return { state: null, via: '/customnode/getlist', status: 200, nodes: packs, count: names.length, mode: r.mode };
  }

  /**
   * 已装节点清单（200、轻量、只含已装项）。
   * **Manager 自己也算一个节点**（attest 的 `/customnode/installed` 里 `ComfyUI-Manager` 带 `ver 967de883…`）
   * ⇒ 单列出来：`nodes` 里不含它、`nodeCount` 不含它，否则"节点数"永远比 attest 的
   * `custom_nodes{ComfyUI-GGUF:9ecc3c4}` 多一个，这类"永远差一个"的口径错误最擅长长期潜伏。
   */
  async function installedNodes({ bypassCatalog = false } = {}) {
    if (!bypassCatalog) await negotiate();
    const r = await get('/customnode/installed');
    if (r.status !== 200) {
      return { state: r.status === 404 ? ABSENCE_STATES[0] : ABSENCE_STATES[0], status: r.status, nodes: {}, managerSelf: null, nodeCount: 0 };
    }
    const parsed = parseJsonPrefix(r.body ?? '');
    const root = (r.json && typeof r.json === 'object') ? r.json : parsed.obj;
    // snippet 截断在值中间时，`"名称": {"ver": "…"}` 这种已写出的条目照样能原样读出来
    const loose = extractVerEntries(r.body ?? '');
    const merged = { ...(root && typeof root === 'object' ? root : {}), ...loose };
    const complete = parsed.complete && r.json != null;
    const rows = Array.isArray(r.json) ? r.json : Object.entries(merged).map(([k, v]) => ({ title: k, ...(typeof v === 'object' ? v : { ver: v }) }));
    const nodes = {};
    let managerSelf = null;
    for (const row of rows) {
      const name = String(row?.title ?? row?.name ?? '').trim();
      if (!name) continue;
      const ver = row?.ver ?? row?.version ?? null;
      if (/^comfyui[-_]manager$/i.test(name)) { managerSelf = { name, ver }; continue; }   // 单列，不进 nodes
      nodes[name] = { ver, author: row?.author ?? null, installed: row?.installed ?? true };
    }
    const n = Object.keys(nodes).length;
    return {
      state: n ? null : (complete ? ABSENCE_STATES[3] : null),
      shapeUntrusted: n ? false : !complete,                 // 一个都没读到又不确定是否完整 ⇒ 未知，不是"没装节点"
      status: 200, via: '/customnode/installed', nodes, managerSelf, nodeCount: n, complete,
    };
  }

  /** 外部模型清单（同样带 mode；空清单同样按 `empty_list` 处理，不许当"没有模型"）。 */
  async function externalModels({ mode } = {}) {
    await negotiate();
    const r = await get('/externalmodel/getlist', { mode });
    if (r.status === 500) return { state: null, status: 500, code: 'MANAGER_BAD_QUERY', models: [], degraded: true, reason: '缺 mode → 服务端 KeyError' };
    if (r.status !== 200) return { state: ABSENCE_STATES[0], status: r.status, models: [] };
    const shape = readShape(r.body ?? '', 'models');
    const models = (r.json && Array.isArray(r.json.models) ? r.json.models : null)
      ?? (shape.present && shape.complete && Array.isArray(shape.value) ? shape.value : null);
    if (models == null) {
      return {
        state: null, shapeUntrusted: true, status: 200, models: [], total: null, mode: r.mode,
        mustNotRenderAs: '没有可用模型',
        hint: `外部模型清单结构不完整/不可解析（models ${shape.present ? '被截断' : '缺席'}）⇒ 报未知，不报"没有"`,
      };
    }
    return {
      state: models.length ? null : ABSENCE_STATES[3], status: 200, models, total: models.length, mode: r.mode,
      mustNotRenderAs: models.length ? undefined : '没有可用模型',
      hint: models.length ? undefined : 'mode=latest 时 channel 不可达会返回空 models；先换 mode=cache 再下结论',
    };
  }

  /** ComfyUI 自家只读模型清单（`/models`、`/models/{folder}`）。 */
  async function models({ folder } = {}) {
    const path = folder ? `/models/${encodeURIComponent(String(folder))}` : '/models';
    const r = await get(path);
    if (r.status !== 200) return { state: ABSENCE_STATES[0], status: r.status, models: [], folder: folder ?? null };
    const body = r.json ?? null;
    if (body == null) {
      const key = String(folder || '').trim();
      const shape = key ? readShape(r.body ?? '', key) : (() => { const pp = parseJsonPrefix(r.body ?? ''); return { present: pp.obj != null, complete: pp.complete, value: pp.obj }; })();
      if (!shape.present || !shape.complete) {
        return { state: null, shapeUntrusted: true, status: 200, models: [], folder: folder ?? null, mustNotRenderAs: '没有可用模型', hint: '模型清单结构不完整/不可解析 ⇒ 报未知' };
      }
      const list = Array.isArray(shape.value) ? shape.value : Object.entries(shape.value).map(([name, v]) => ({ name, ...(typeof v === 'object' ? v : {}) }));
      return { state: list.length ? null : ABSENCE_STATES[3], status: 200, models: list, folder: folder ?? null, complete: true };
    }
    const list = Array.isArray(body) ? body : Object.entries(body).map(([name, v]) => ({ name, ...(typeof v === 'object' ? v : {}) }));
    return { state: list.length ? null : ABSENCE_STATES[3], status: 200, models: list, folder: folder ?? null, complete: true };
  }

  /**
   * **只读取并如实显示**危险度档位（§13-3 已裁：v1 不许用请求头收紧，也不许承诺能收紧）。
   * config.ini 不走 HTTP：由注入的 `readConfigIni()`（真宿主＝SSH/fs）给；取不到就如实标不可读。
   */
  async function configGears() {
    const out = {
      securityLevel: null, networkMode: null, dbMode: null,
      allowGitUrlInstall: null, allowPipInstall: null, allowFlaggedNodepackInstall: null,
      updatePolicy: null, componentPolicy: null, modelDownloadByAgent: null, channelUrl: null,
      via: [], configIni: 'unavailable', securityLevelHeaderSent: false,
      changeRequires: '停机改 <ComfyUI>/user/__manager/config.ini 再重启（服务端只在启动时读一次；<ComfyUI>＝该机安装目录）',
      warning: '`Security-Level` 请求头服务端不读（全仓 0 命中 + 差分实验状态码一致）⇒ 本客户端不下发，也不声称能收紧危险度',
    };
    if (typeof readConfigIni === 'function') {
      const ini = await readConfigIni().catch(() => null);
      if (ini && typeof ini === 'object') {
        out.configIni = 'read';
        out.securityLevel = ini.security_level ?? null;
        out.networkMode = ini.network_mode ?? null;
        out.dbMode = ini.db_mode ?? null;
        out.allowGitUrlInstall = boolish(ini.allow_git_url_install);
        out.allowPipInstall = boolish(ini.allow_pip_install);
        out.allowFlaggedNodepackInstall = boolish(ini.allow_flagged_nodepack_install);
        out.updatePolicy = ini.update_policy ?? null;
        out.componentPolicy = ini.component_policy ?? null;
        out.modelDownloadByAgent = boolish(ini.model_download_by_agent);
        out.channelUrl = ini.channel_url ?? null;
        out.via.push('config.ini');
      }
    }
    const db = await getOr404('/manager/db_mode');
    if (db.status === 200 && out.dbMode == null) { out.dbMode = String(db.json ?? db.body ?? '').trim() || null; out.via.push('GET /manager/db_mode'); }
    const comp = await getOr404('/manager/policy/component');
    if (comp.status === 200 && out.componentPolicy == null) { out.componentPolicy = String(comp.json ?? comp.body ?? '').trim() || null; out.via.push('GET /manager/policy/component'); }
    return out;
  }

  // 手工命令是纯函数（不碰网络）⇒ 提到模块级 `managerManualCommands`，判据/适配层不必为此造客户端
  const manualCommands = (spec) => managerManualCommands(spec);

  async function getOr404(path) {
    try {
      return await get(path);
    } catch (e) {
      if (e && e.code === 'MANAGER_DENIED') throw e;
      return { status: 0, body: null, json: null, url: `${base}${path}`, error: String(e && e.message || e) };
    }
  }

  return {
    endpoint: base,
    get, negotiate, nodeCatalog, installedNodes, externalModels, models, configGears, manualCommands,
    stats: () => ({ ...stats, family }),
    /** 供自检/egress 审计：把"族协商探了哪几条"如实吐出来，判据能据此查有没有白烧 /v2。 */
    probes: () => (negotiated ? negotiated.probes : []),
  };
}

/**
 * 给用户的**手工命令**（v1 只读的落地形态：告诉他怎么装、怎么开 Manager，而不是我们代做）。
 * 纯函数、不碰网络 ⇒ 单独导出：判据与适配层要这条文案时不必为此造一个客户端。
 */
export function managerManualCommands({ missingNodes = [], missingModels = [], managerMissing = false } = {}) {
  const steps = [];
  if (managerMissing) {
    steps.push('git clone https://github.com/ltdrdata/ComfyUI-Manager.git <ComfyUI>/custom_nodes/ComfyUI-Manager');
    steps.push('在启动参数里加 --enable-manager（`action="store_true"` ⇒ 默认关，不开时全部 Manager 路由 404）后重启 ComfyUI');
  }
  if (missingNodes.length) steps.push(`在 Manager 面板里安装缺失节点：${missingNodes.join(', ')}（插件 v1 只读，不代做安装）`);
  if (missingModels.length) steps.push(`把模型文件放进 modelRoots 对应目录（或让 Manager 下载）：${missingModels.join(', ')}`);
  steps.push('改危险度档位：停机编辑 <ComfyUI>/user/__manager/config.ini 的 security_level/network_mode 再重启（改文件 + 重启，请求头无效）');
  return steps;
}

/**
 * "探不到"的四态分类（§13-1 + lead 指令：不可达 / 未装 / 未开 flag / 真没有 必须分开）。
 * 证据从外面给（attest 或本机探测），本函数只做判定，**不猜**。
 *
 * @param {{transportOk:boolean, versionStatuses?:number[], customNodes?:Array<{name:string,git?:boolean}>,
 *          pipManagerInstalled?:boolean|null, enableManagerFlag?:boolean|null}} evidence
 * @returns {{state:string|null, why:string, nextAction:string}}
 */
export function classifyAbsence(evidence = {}) {
  if (evidence.transportOk === false) {
    return { state: ABSENCE_STATES[0], why: '传输层就失败了（连不上／连接被拒／超时）—— 什么都还没判', nextAction: '先确认服务在跑与端口对不对' };
  }
  const statuses = evidence.versionStatuses || [];
  const managerReachable = statuses.includes(200);
  if (managerReachable) return { state: null, why: 'Manager 可达', nextAction: '继续读清单' };

  const dirNames = (evidence.customNodes || []).map((d) => String(d?.name || '').toLowerCase());
  const hasManagerDir = dirNames.some((n) => /^comfyui[-_]manager$/.test(n));
  const pip = evidence.pipManagerInstalled;
  if (!hasManagerDir && pip === false) {
    return {
      state: ABSENCE_STATES[1],
      why: 'custom_nodes 里没有 ComfyUI-Manager 目录，pip 也没有 comfyui_manager ⇒ 是**没装**（不是没开）',
      nextAction: '需要节点/模型清单时给手工安装命令（git clone + --enable-manager 重启），不代做',
    };
  }
  if (hasManagerDir || pip === true) {
    return {
      state: ABSENCE_STATES[2],
      why: '装了 Manager 但路由全 404 ⇒ `--enable-manager` 没开（`action="store_true"`，默认关）',
      nextAction: '在启动参数里加 --enable-manager 并重启（这是服务持有者的动作，插件不代做）',
    };
  }
  return {
    state: ABSENCE_STATES[1],
    why: 'Manager 路由全 404，且没有装没装/开没开的证据 ⇒ 只能报"未确认未装"，不许说成"没有可用节点"',
    nextAction: '取 custom_nodes 目录清单与 pip 状态再判（attest 的 manager_installed / pip_comfyui_manager 两段）',
  };
}

function pickJson(res) {
  if (!res) return null;
  if (res.json !== undefined && res.json !== null) return res.json;
  const t = res.body ?? res.text;
  if (typeof t !== 'string') return null;
  try { return JSON.parse(t); } catch { return null; }      // 取不到就是取不到，不编
}

/** `/manager/version` 返回的是裸文本 `V3.44`（attest 实测），也兼容 JSON `{version}`。 */
function extractVersion(body) {
  if (body == null) return null;
  if (typeof body === 'string') {
    const m = body.match(/(v?\s*\d+\.\d+(?:\.\d+)?)/i);
    return m ? m[1].replace(/\s+/g, '') : null;
  }
  if (typeof body === 'object') {
    const v = body.version ?? body.Version ?? body.manager_version;
    return typeof v === 'string' ? v : null;
  }
  return null;
}

function spreadExistingQuery(path) {
  const i = path.indexOf('?');
  if (i < 0) return {};
  const out = {};
  for (const [k, v] of new URLSearchParams(path.slice(i + 1))) out[k] = v;
  return out;
}

const boolish = (v) => (v === true || v === 'true' || v === 1 || v === '1' ? true
  : v === false || v === 'false' || v === 0 || v === '0' ? false : (v == null ? null : Boolean(v)));
