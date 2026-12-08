// endpoint / 监听面的分类（fleet 的安全判定与 Manager 族协商都从这里出发）
// ────────────────────────────────────────────────────────────────────────────
// 为什么要单独一个文件：同一件事（"这个端点暴露到哪"）在 fleet 拒绝条件、可达态警示、
// egress allowlist 三处都要判，散着写迟早三份口径不一致。真机证据：GeekPro 的 ComfyUI 是
// `--listen 0.0.0.0 --port 8188` 且零鉴权（docs/attest/manager-before.json 的 port_8188
// LocalAddress=0.0.0.0、manager-geekpro 的 launch_cmd），从 Tailscale 网内别的机器直接可达
// ⇒ §12.1 的 fleet 拒绝条件，判定必须唯一。
'use strict';

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const RFC1918 = /^(10\.|192\.168\.|100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.)/;
const CGNAT = /^100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\./;   // Tailscale 走这段

/** @typedef {{url:string, origin:string, hostname:string, port:number|string, scheme:string}} Endpoint */

/**
 * 解析 endpoint，**不做任何"顺手补默认值"**：解析不出来就是 BAD_SPEC，让调用方明说。
 * @param {string} raw
 * @returns {Endpoint}
 */
export function parseEndpoint(raw) {
  if (typeof raw !== 'string' || !raw.length) throw fleetBad('endpoint 必须是字符串');
  let u;
  try {
    u = new URL(raw);
  } catch {
    throw fleetBad(`endpoint 不是合法 URL：${JSON.stringify(raw)}`);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw fleetBad(`endpoint 只准 http/https：${u.protocol}`);
  return {
    url: raw,
    origin: u.origin,
    hostname: u.hostname,
    port: u.port || (u.protocol === 'https:' ? '443' : '80'),
    scheme: u.protocol.replace(':', ''),
  };
}

/**
 * 端点落在哪个网络面（`REACHABLE_FROM` 的判定输入之一）。
 * · `loopback` 只有本机能打；· `tailscale` CGNAT 段（跨机可达，但不在公网）；
 * · `lan` RFC1918；· `public` 其余（含公网 IP / 域名）。
 * @param {string} raw
 * @returns {'loopback'|'tailscale'|'lan'|'public'|'unknown'}
 */
export function endpointScope(raw) {
  let host;
  try {
    host = parseEndpoint(raw).hostname;
  } catch {
    return 'unknown';
  }
  const h = host.replace(/^\[|\]$/g, '');
  if (LOOPBACK.has(host) || h === '::1') return 'loopback';
  if (CGNAT.test(h)) return 'tailscale';
  if (RFC1918.test(h)) return 'lan';
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h)) return 'public';
  return h === 'localhost' ? 'loopback' : 'public';
}

/**
 * **监听面**（比 endpoint 更要紧的那一半）：服务实际绑在哪个地址上。
 * 真机就是栽在这里 —— 从本机看 endpoint 是 `127.0.0.1` 也无济于事，进程绑的是 `0.0.0.0`，
 * 别的机器照样能 `POST /prompt`（ComfyUI 默认零鉴权）。
 * @param {string|null|undefined} bindAddress 来自 `netstat/Get-NetTCPConnection` 的 LocalAddress 或启动参数 `--listen`
 * @returns {{bind:string, exposed:'loopback-only'|'lan'|'wan'|'unknown', unsafeWithoutAuth:boolean}}
 */
export function classifyBind(bindAddress) {
  const b = String(bindAddress ?? '').trim();
  if (!b || b === '*') return { bind: b || 'unknown', exposed: 'unknown', unsafeWithoutAuth: false };
  if (b === '127.0.0.1' || b === 'localhost' || b === '::1') return { bind: b, exposed: 'loopback-only', unsafeWithoutAuth: false };
  if (b === '0.0.0.0' || b === '::') return { bind: b, exposed: 'wan', unsafeWithoutAuth: true };
  if (CGNAT.test(b)) return { bind: b, exposed: 'lan', unsafeWithoutAuth: true };   // Tailscale 网内＝跨机可达
  if (RFC1918.test(b)) return { bind: b, exposed: 'lan', unsafeWithoutAuth: true };
  return { bind: b, exposed: 'wan', unsafeWithoutAuth: true };
}

/**
 * 拼查询串，**键序固定**（字典序）。理由不是好看：判据与自检要能按 URL 原样比对
 * "getlist 到底带没带 `mode`"，键序飘了就比不了，也就机检不出"漏带参数"这类真 bug。
 * @param {string} base 以 `/` 开头的路径
 * @param {Record<string, string|number|boolean|null|undefined>} [params] `null/undefined` 一律不写（区分"没带"与"带空值"）
 */
export function withQuery(base, params = {}) {
  const keys = Object.keys(params).filter((k) => params[k] !== undefined && params[k] !== null).sort();
  if (!keys.length) return base;
  const qs = keys.map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(String(params[k]))}`).join('&');
  return `${base}${base.includes('?') ? '&' : '?'}${qs}`;
}

/** 同一个服务实例的判定（origin + 端口）；族前缀不同不影响。 */
export function sameOrigin(a, b) {
  try {
    return parseEndpoint(a).origin === parseEndpoint(b).origin;
  } catch {
    return false;
  }
}

function fleetBad(detail) {
  const e = new Error(`BAD_SPEC: ${detail}`);
  e.code = 'BAD_SPEC';
  return e;
}
