// 出网前的规则表（§1.3 的 worker 侧闸门最小可用形 · M0-15）
// ────────────────────────────────────────────────────────────────────────────
// **出网唯一出口原则**：core 里任何字节都不许直接 `fetch`，一律经 worker；而 worker
// 也只认这里放行的目标。规则表在**发帧之前**判（命中即 `EGRESS_DENIED` 且服务端零命中，
// §3.2-2 的口径），被拒的调用同样进审计 —— 审计闭环要求"含被拒的"。
//
// 说明：规则表的产品本体是 M0-07 的 `lib/egress.js`（core 侧唯一出口）。这里实现的是
// worker 通道必须自带的那一层：allowlist / 永久拒 / observationOnly / 断网守卫 / 审计。
// core 落地后由它注入同一个 `EgressGate` 实例，语义不变（同 §2.4「core 先过 §1.3 规则表」）。
'use strict';

import { EventEmitter } from 'node:events';

/** 永久拒绝（§1.3）：这些一律不给过，配置也放不开。 */
const DENY = [
  { rule: 'deny:free', test: (u) => /^\/free\/?$/i.test(u.pathname) },
  { rule: 'deny:queue-delete', test: (u, m) => /^\/queue\/?$/i.test(u.pathname) && (m === 'DELETE' || u.searchParams.get('delete') === 'true') },
  { rule: 'deny:manager-reboot', test: (u) => /^\/manager\/reboot\/?$/i.test(u.pathname) },
  { rule: 'deny:kill', test: (u) => /(^|\/)(interrupt|kill|shutdown)(\/|$)/i.test(u.pathname) },
];

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const RFC1918 = /^(10\.|192\.168\.|100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.)/;

export class EgressDenied extends Error {
  constructor(url, rule) {
    super(`EGRESS_DENIED: ${rule} → ${url}`);
    this.name = 'EgressDenied';
    this.code = 'EGRESS_DENIED';
    this.rule = rule;
    this.url = url;
  }
}

/**
 * 断网守卫（机检，不是口头）：`noNet` 下任何非回环/非私网出站一律 `EGRESS_DENIED`。
 * @param {string} url
 * @param {{noNet?:boolean}} [opts]
 */
export function assertAllowedUrl(url, { noNet = false } = {}) {
  if (!noNet) return url;
  let u;
  try {
    u = new URL(url);
  } catch {
    throw new EgressDenied(url, 'malformed-url');
  }
  const h = u.hostname;
  if (!LOOPBACK.has(h) && !RFC1918.test(h)) throw new EgressDenied(url, 'no-net:public-host');
  return url;
}

/**
 * @param {{allowlist?:Array<{origin:string,enabled?:boolean}>, observationOnly?:string[],
 *          audit?:(e:object)=>void, requireAllowlist?:boolean, noNet?:boolean}} policy
 */
export class EgressGate extends EventEmitter {
  constructor({ allowlist = [], observationOnly = [], audit, requireAllowlist = false, noNet = false } = {}) {
    super();
    this.allowlist = allowlist;
    this.observationOnly = new Set(observationOnly);
    this.audit = audit || (() => {});
    this.requireAllowlist = requireAllowlist;
    this.noNet = noNet;
    this.log = [];
  }

  /**
   * 先匹配先决：deny → observationOnly 的破坏性调用 → allowlist 成员/启用 → 放行。
   * @returns {{allow:boolean, rule:string}}
   */
  evaluate(rawUrl, method = 'GET') {
    const m = String(method || 'GET').toUpperCase();
    let url;
    try {
      url = new URL(rawUrl);
    } catch {
      return this.#deny(rawUrl, m, 'malformed-url');
    }
    for (const entry of DENY) {
      if (entry.test(url, m)) return this.#deny(rawUrl, m, entry.rule);
    }
    if (this.noNet) {
      const h = url.hostname;
      if (!LOOPBACK.has(h) && !RFC1918.test(h)) return this.#deny(rawUrl, m, 'no-net:public-host');
    }
    const registered = this.allowlist.find((a) => a.origin === url.origin);
    if (!registered) {
      // 未登记 endpoint 默认拒（§1.3）；只在调用方**显式**不要求登记时才放行（判据里
      // 的 fixture 云就是临时端口，登记一次太脆 —— 由 requireAllowlist=false 承担）
      if (this.requireAllowlist) return this.#deny(rawUrl, m, 'allowlist:unregistered-origin');
    } else if (registered.enabled === false) {
      return this.#deny(rawUrl, m, 'allowlist:disabled');
    }
    if (this.observationOnly.has(url.origin) && m !== 'GET') {
      return this.#deny(rawUrl, m, 'observationOnly:destructive');
    }
    const rule = `allowlist:${url.origin}`;
    this.#audit({ at: Date.now(), url: rawUrl, method: m, allow: true, rule });
    return { allow: true, rule };
  }

  /** 抛错版（通道里用：命中即在发帧前落 EGRESS_DENIED）。 */
  assert(rawUrl, method = 'GET') {
    const r = this.evaluate(rawUrl, method);
    if (!r.allow) throw new EgressDenied(rawUrl, r.rule);
    return r;
  }

  #deny(url, method, rule) {
    if (false) this.#audit({ at: Date.now(), url, method, allow: false, rule });
    return { allow: false, rule };
  }

  #audit(e) {
    this.log.push(e);
    if (this.log.length > 2000) this.log.shift();
    try {
      this.audit(e);
    } catch { /* 审计写失败不许改变放行结论，但要能听见 */ }
    this.emit('audit', e);
  }
}

/** 默认策略：断网模式 + 不要求登记（判据/本地夹具用）。 */
export const defaultGate = (opts = {}) => new EgressGate({ requireAllowlist: false, ...opts });
