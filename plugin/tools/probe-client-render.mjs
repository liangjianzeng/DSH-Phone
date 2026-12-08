#!/usr/bin/env node
// 黑屏复现器（2026-12-08）：严格 React 垫片（hook 槽位制＋hook 数校验＋effect 真跑）
// 直跑 client.js 的全部注册组件（apply(ctx) 后捕获的 slots.register 组件），抓浏览器
// 黑屏的真崩溃。用法：node tools/probe-client-render.mjs
import { readFileSync } from 'node:fs';

// 盲点修补（2026-12-08 黑屏教训）：异步 load 回调里的 setState 重渲染崩溃会以
// unhandled rejection 溜走 ⇒ 显式捕获计入 verdict。
process.on('unhandledRejection', (err) => {
  crashes++;
  console.log(`UNHANDLED: ${err && err.message}`);
});
let crashes = 0;

const src = readFileSync(new URL('../dsh-media-core/client.js', import.meta.url), 'utf8');

// ── 严格 React 垫片 ────────────────────────────────────────────────────────
let renderCtx = null;
const React = {
  createElement(type, props, ...children) { return { type, props: props || {}, children }; },
  useState(init) {
    const c = renderCtx;
    const i = c.cursor++;
    if (c.hooks.length <= i) c.hooks[i] = { v: typeof init === 'function' ? init() : init };
    const h = c.hooks[i];
    const set = (nv) => {
      h.v = typeof nv === 'function' ? nv(h.v) : nv;
      if (c.rerender && c.rc < 3) { c.rc++; c.rerender(); }
    };
    return [h.v, set];
  },
  useEffect(fn) { const c = renderCtx; const i = c.cursor++; if (c.hooks.length <= i) { c.hooks[i] = {}; c.effects.push(fn); } },
  useRef(init) { const c = renderCtx; const i = c.cursor++; if (c.hooks.length <= i) c.hooks[i] = { current: init }; return c.hooks[i]; },
  useCallback(fn) { return fn; },
  useMemo(fn) { return fn(); },
  Fragment: 'Fragment',
};

// ── 模块加载 ───────────────────────────────────────────────────────────────
const win = { __ModuleLoader__: { load: (m) => { win.__factory = m.factory; } } };
new Function('window', 'require', src)(win, (id) => (id === 'react' ? React : {}));
const mod = win.__factory((id) => (id === 'react' ? React : {}));

const captured = []; // {slot, def, comp}
const SERVICE_SHIMS = {
  sidebarRightTabs: { register: (o) => captured.push({ slot: 'rightTab', def: o, comp: null }) },
  layout: { selectPanel() {} },
};
const ctxBase = {
  effect: (fn, label) => { try { fn(); } catch (err) { console.log(`EFFECT-THROW ${label || '?'}: ${err.message}`); } },
  slots: {
    inject: (slot, factoryFn) => { const r = factoryFn(); captured.push({ slot, handle: r }); return r; },
    register: (def, comp) => { captured.push({ slot: def.name || def.id || def.key, def, comp }); return { unregister() {} }; },
  },
  actionCards: { register: (o) => captured.push({ slot: 'actionCards', def: o, comp: o.Body }) },
  settings: { section: { register: (o) => captured.push({ slot: 'settings', def: o, comp: o.view || o.Body || null }) } },
  locale: { register: () => {} },
  reflect: { get: (name) => SERVICE_SHIMS[name] },
  remote: { media: async (ns, method, args) => ({ ok: true, value: { capabilities: [], kinds: [], items: [] } }) },
  logger: { info() {}, warn() {}, error() {} },
  jobs: {}, sessions: { list: async () => ({ items: [] }) },
};
// 未知服务名 ⇒ 空对象兜底（浏览器侧 cordis 全服务在场；探针只抓组件崩溃）
const ctx = new Proxy(ctxBase, { get: (t, k) => (k in t ? t[k] : {}) });
if (typeof mod.apply === 'function') mod.apply(ctx);
else if (typeof mod.register === 'function') mod.register(ctx);

const PANEL = 'http://127.0.0.1:3080/media/panel?method=';
const live = async (method, args = {}) => {
  const u = new URL(PANEL + method);
  for (const [k, v] of Object.entries(args)) u.searchParams.set(k, typeof v === 'string' ? v : JSON.stringify(v));
  const r = await fetch(u);
  return r.json();
};
const dataProps = {
  data: null, caps: null, locale: 'zh', t: (k) => k,
  load: async () => live('config', { action: 'capabilities' }),
  loadCaps: async () => live('config', { action: 'capabilities' }),
  loadRefs: async () => live('asset', { action: 'list', kind: 'image' }),
  loadModels: async () => live('config', { action: 'models' }),
  loadJobs: async () => live('job', { action: 'list' }),
  loadServices: async () => live('service', { action: 'list' }),
  ingestRef: async () => ({ assetId: 'x' }),
  callHost: async () => ({ ok: true, value: {} }),
  send: async () => {},
  open: null, back: null,
  sections: [],
  row: { id: 's1', title: 't' },
  ownerProps: { size: 16, active: true },
  props: {},
};

// 树遍历渲染：外壳返回的树里每个函数组件都真渲染（独立 hook 槽），抓内层崩溃。
function renderTree(node, depth, path) {
  if (!node || depth > 7) return;
  if (Array.isArray(node)) { for (const ch of node) renderTree(ch, depth, path); return; }
  if (typeof node !== 'object') return;
  const { type, props, children } = node;
  if (typeof type === 'function') {
    const store = [];
    const c = { hooks: store, cursor: 0, effects: [] };
    const prev = renderCtx;
    renderCtx = c; c.cursor = 0;
    let out;
    try {
      out = type(props || {});
    } catch (err) {
      crashes++;
      console.log(`CRASH ${path}: ${err.message}`);
      console.log(String(err.stack).split('\n').slice(1, 4).map((l) => l.trim()).join('\n'));
      renderCtx = prev;
      return;
    } finally { /* renderCtx restored below */ }
    renderCtx = prev;
    c.rerender = () => {
      const prev2 = renderCtx; renderCtx = c; c.cursor = 0;
      let out2;
      try { out2 = type(props || {}); } finally { renderCtx = prev2; }
      renderTree(out2, depth + 1, `${path}#rr`);
    };
    for (const e of c.effects) { try { e(); } catch (err) { console.log(`EFFECT-THROW ${path}: ${err.message}`); } }
    renderTree(out, depth + 1, `${path}>${type.name || 'anon'}`);
    return;
  }
  if (children && children.length) renderTree(children, depth + 1, path);
}

for (const rec of captured) {
  const comp = rec.comp;
  if (typeof comp !== 'function') continue;
  renderTree(comp(dataProps), 0, rec.slot);
  console.log(`ok   ${rec.slot}`);
}
await new Promise((r) => setTimeout(r, 800));
console.log(crashes ? `verdict:crash x${crashes}` : 'verdict:all-bodies-render');