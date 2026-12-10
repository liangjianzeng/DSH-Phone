// 面板数据 HTTP 后备通道（P1-3，2026-12-08）· 纯 Fetch 级 ⇒ 判据可单测**真实现**。
// ────────────────────────────────────────────────────────────────────────────
// 为什么要有它：面板取数只有一条 remote.media 命名空间缝（client.js fetchList），
// 缝断（$mount 失败 / inject 未达 / 页面被端口转发代理只转 SPA）时整面板"暂无数据"。
// device-manager 范式（webServer+fetch 双保险，dsh-device-manager/index.js 实证）：
// Host 侧再开一条 HTTP 数据路由，客户端 remote 主、fetch 备。本文件是这条路由的
// **纯逻辑半**（解析/鉴权口径/CORS/分派），index.mjs 只做 node req/res ↔ Fetch
// 的适配壳——判据 import 本文件测的就是路由真正跑的代码（web-range.mjs 同款纪律）。
//
// 口径（与 device-manager 逐条对齐，含它踩过的坑）：
//   · GET 只读闭集（PANEL_READ_ONLY）允许匿名；其余（任何写动作、任何 POST）
//     一律 required——解析不出动作也 required（宁可多要凭据，不可放行写）。
//   · auth 与分派用**同一个**解析口径（resolvePanelCall），否则会出现
//     "auth 看 query 判匿名、分派按 body 执行写"的裂缝。
//   · CORS 只放行 loopback 源且带凭据；公网源一律不给 CORS 头（端口转发场景：
//     页面在 127.0.0.1:3083，数据在跑插件的实例 127.0.0.1:3080）。
//   · 业务错（BAD_SPEC/DEPENDENCY_MISSING/作业不存在…）回 200 + {ok:false,error,code}，
//     HTTP 状态码只表达传输/鉴权层事实——客户端 unwrap 口径与 remote 缝一致。
'use strict';

/** 命名空间五方法（与 client.js REMOTE_METHODS / Host mediaRemoteHost 原型链同集合；
 *  scene 为 2026-12-09 W4 场景数据缝——client 主面板上下文 remote 缺席时经此后备通道取数）。 */
export const PANEL_METHODS = Object.freeze(['job', 'asset', 'service', 'config', 'scene']);

/**
 * 只读闭集（GET 可匿名）：`method.action` 逐字对账。写动作（cancel、start、stop、
 * save/remove/set/unset 系、favorite、delete、publish、probe…）一律不在内。
 * probe 是出网探测、logs 可能拖大响应——都按写/重动作对待（POST）。
 */
export const PANEL_READ_ONLY = Object.freeze(new Set([
  'job.list',
  'asset.list',
  'service.list', 'service.models', 'service.status',
  'config.list', 'config.capabilities', 'config.fleet', 'config.quota',
  'config.prefsGet', // 2026-12-09：偏好读是只读闭集成员；prefsSet 是写，照旧 required
  // 2026-12-09 W4：场景读路径只读；advance/charge/add-asset/set-data 是写（stall-check
  // 会改 status ⇒ 归写档）。
  'scene.list', 'scene.get', 'scene.registry',
]));

/** 只读判定（auth 与分派共用的唯一口径之一）。 */
export function isReadOnlyCall(method, action) {
  return PANEL_READ_ONLY.has(`${method}.${action}`);
}

/** 解析不出动作/方法时的响亮拒（不猜、不兜默认）。 */
class PanelSpecError extends Error {
  constructor(message, code = 'BAD_SPEC') { super(message); this.code = code; }
}

/** 路由基座缺省（index.mjs 用 config.webServer.panelPath 覆盖；判据/默认同值）。 */
export const PANEL_BASE_DEFAULT = '/media/panel';

/**
 * 相对基座的路径尾段：/media/panel/job → 'job'；/media/panel → ''（基座本身不是
 * 尾段——否则 `?method=job` 不带 action 时尾段 'panel' 会被误当 action，
 * 把"缺 action"解析成"action=panel"放过去）。基座逐段前缀匹配（与宿主
 * prefix 匹配同口径）。
 */
function relativeTail(pathname, basePath) {
  const baseSegs = String(basePath || PANEL_BASE_DEFAULT).split('/').filter(Boolean);
  const segs = String(pathname || '').split('/').filter(Boolean);
  let i = 0;
  while (i < baseSegs.length && segs[i] === baseSegs[i]) i++;
  const rest = segs.slice(i);
  return rest.length ? rest[rest.length - 1] : '';
}

/**
 * 请求 → {method, action, args}。口径：
 *   · method：query `?method=` 优先，其次相对尾段（/media/panel/job）；都无 ⇒ 拒。
 *   · action：POST body `action` 优先，其次 query，其次相对尾段（尾段是方法时才不看）；
 *     都无 ⇒ 拒（不默认 list——默认值会把写操作判成匿名读，正是 device-manager
 *     "auth 与 resource 必须同一口径"那条教训的反面）。
 *   · args：GET 取其余 query 参数；POST 取 body 展开（body.method/action 剔除）。
 *     query 与 body 同键时 body 赢（显式 POST 体更近意图）。
 */
export async function resolvePanelCall(request, basePath = PANEL_BASE_DEFAULT) {
  const method0 = String(request?.method ?? 'GET').toUpperCase();
  let url;
  try { url = new URL(String(request?.url ?? '/'), 'http://localhost'); } catch {
    throw new PanelSpecError('畸形 URL');
  }
  const tail = relativeTail(url.pathname, basePath);
  let body = null;
  if (method0 === 'POST') {
    try { body = JSON.parse((await (request?.text ? request.text() : Promise.resolve(''))) || '{}'); } catch { body = null; }
    if (body === null || typeof body !== 'object' || Array.isArray(body)) throw new PanelSpecError('POST 体必须是 JSON 对象');
  }
  const qp = (name) => { try { return url.searchParams.get(name); } catch { return null; } };
  const method = qp('method') || (PANEL_METHODS.includes(tail) ? tail : '') || (body && typeof body.method === 'string' ? body.method : '');
  if (!PANEL_METHODS.includes(method)) throw new PanelSpecError(`未知 method「${method || '(缺)'}」（只认 ${PANEL_METHODS.join('|')}）`);
  const tailIsMethod = PANEL_METHODS.includes(tail);
  const action = (body && typeof body.action === 'string' ? body.action : '') || qp('action') || (tailIsMethod ? '' : tail) || '';
  if (!action) throw new PanelSpecError(`media_${method} 缺 action（query/body/路径尾段都没有）`);
  const args = {};
  if (method0 === 'GET') {
    for (const [k, v] of url.searchParams) if (k !== 'method' && k !== 'action') args[k] = v;
  } else {
    for (const [k, v] of Object.entries(body)) if (k !== 'method' && k !== 'action') args[k] = v;
    for (const [k, v] of url.searchParams) if (k !== 'method' && k !== 'action' && !(k in args)) args[k] = v;
  }
  // action 必须回填进 args：host 方法体（kernel.callHost('job', args)）读的就是
  // args.action——解析期剥掉、分派前不放回＝host 永远收不到动作（实测撞过）。
  args.action = action;
  return { method, action, args };
}

/**
 * 鉴权档位（Host webServer 的 auth 回调口径）：'anonymous' | 'required'。
 * OPTIONS 预检不带凭据、不执行任何业务 ⇒ anonymous 放行（否则跨 loopback 源的
 * POST 全废——device-manager 2026-11-25 实测教训）。解析失败一律 required。
 * 与 resolvePanelCall **同一**尾段/ query 解析口径（不同口径＝auth 判匿名、
 * 分派执行写的裂缝，device-manager 实测教训）。
 */
export function panelAuthOf(request, basePath = PANEL_BASE_DEFAULT) {
  const method0 = String(request?.method ?? 'GET').toUpperCase();
  if (method0 === 'OPTIONS') return 'anonymous';
  // 同步预判不动 body：POST 一律 required（GET 才可能走 query 只读闭集）。
  if (method0 !== 'GET') return 'required';
  try {
    const url = new URL(String(request?.url ?? '/'), 'http://localhost');
    const tail = relativeTail(url.pathname, basePath);
    const qp = (name) => { try { return url.searchParams.get(name); } catch { return null; } };
    const method = qp('method') || (PANEL_METHODS.includes(tail) ? tail : '');
    const action = qp('action') || (PANEL_METHODS.includes(tail) ? '' : tail);
    if (!PANEL_METHODS.includes(method) || !action) return 'required';
    return isReadOnlyCall(method, action) ? 'anonymous' : 'required';
  } catch { return 'required'; }
}

/** CORS：只放行 loopback http(s) 源（带凭据）；其余一律不给头。 */
export function corsHeadersFor(request) {
  const origin = typeof request?.headers?.get === 'function' ? request.headers.get('origin') : '';
  if (!origin) return {};
  let parsed;
  try { parsed = new URL(origin); } catch { return {}; }
  const host = parsed.hostname;
  const loopback = host === '127.0.0.1' || host === 'localhost' || host === '[::1]' || host === '::1';
  if (!loopback || !/^https?:$/.test(parsed.protocol)) return {};
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-credentials': 'true',
    'access-control-allow-headers': 'content-type',
    'access-control-allow-methods': 'GET,POST,OPTIONS',
    vary: 'Origin',
  };
}

/**
 * 分派：method → host[method](args)。host＝mediaRemoteHost 实例（mixin 方法体，
 * 与 remote 命名空间同一条 kernel.callHost('command') / configApi 通道）。
 * 缺席/未知方法一律响亮拒（DEPENDENCY_MISSING / BAD_SPEC），不静默兜底。
 */
export async function panelDispatch(host, method, args) {
  if (!PANEL_METHODS.includes(method)) throw new PanelSpecError(`未知 method「${method}」`, 'BAD_SPEC');
  const fn = host && host[method];
  if (typeof fn !== 'function') throw new PanelSpecError(`host.${method} 缺席（mediaRemoteHost 未就绪）`, 'DEPENDENCY_MISSING');
  return fn.call(host, args ?? {});
}

const jsonHeaders = (cors) => ({
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  ...cors,
});

/**
 * 路由处理本体（Fetch Request → Fetch Response）。index.mjs 的 node handler 适配壳
 * 把 req/res 翻成 Request 后调这里；判据直接构造 Request 调这里（不经 HTTP 就能
 * 自测解析/鉴权口径/分派——device-manager routeResource 同款"doctor 可直调"纪律）。
 * 业务错回 200+{ok:false}；传输层错（畸形 URL/体）回 400+{ok:false}。
 */
export function makePanelHandler({ host, basePath = PANEL_BASE_DEFAULT }) {
  return async function panelResource(request) {
    const cors = corsHeadersFor(request);
    const method0 = String(request?.method ?? 'GET').toUpperCase();
    if (method0 === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    let call = null;
    try {
      call = await resolvePanelCall(request, basePath);
    } catch (e) {
      return new Response(JSON.stringify({ ok: false, error: String(e?.message ?? e), code: e?.code ?? 'BAD_SPEC' }),
        { status: 400, headers: jsonHeaders(cors) });
    }
    try {
      const value = await panelDispatch(host, call.method, call.args);
      return new Response(JSON.stringify({ ok: true, value }), { status: 200, headers: jsonHeaders(cors) });
    } catch (e) {
      return new Response(JSON.stringify({ ok: false, error: String(e?.message ?? e), code: e?.code ?? null }),
        { status: 200, headers: jsonHeaders(cors) });
    }
  };
}

/**
 * node req/res 适配壳（webServer.register 的 handler 形态——resource 路由按设计
 * 只应答 GET/HEAD，收 POST 必须走 handler 自适配；device-manager 2026-11-25 实测
 * 405 教训）。纯逻辑仍在 makePanelHandler；这里只翻传输层。判据可用假 req/res
 * 直调（真 glue 可测，index.mjs 里不留不可测的闭包）。
 * 注意：arrayBuffer() 是 ArrayBuffer，node res.end 只吃 Buffer/Uint8Array——
 * 直接传会 ERR_INVALID_ARG_TYPE 打断连接（device-manager 实测）。
 */
export function makePanelNodeHandler({ host, basePath = PANEL_BASE_DEFAULT }) {
  const panelHandler = makePanelHandler({ host, basePath });
  return async function panelNodeHandler(req, res) {
    const method = String(req?.method ?? 'GET').toUpperCase();
    let body;
    if (method !== 'GET' && method !== 'HEAD') {
      const chunks = [];
      for await (const part of req) chunks.push(part);
      body = Buffer.concat(chunks);
    }
    const headers = new Headers();
    for (const [key, value] of Object.entries(req?.headers ?? {})) {
      if (value === undefined) continue;
      for (const one of Array.isArray(value) ? value : [value]) headers.append(key, one);
    }
    const request = new Request(new URL(String(req?.url ?? '/'), 'http://localhost'), { method, headers, body: body === undefined ? undefined : body });
    const response = await panelHandler(request);
    const payload = method === 'HEAD' ? null : Buffer.from(await response.arrayBuffer());
    const flat = {};
    response.headers.forEach((value, key) => { flat[key] = value; });
    res.writeHead(response.status, flat);
    res.end(payload);
  };
}