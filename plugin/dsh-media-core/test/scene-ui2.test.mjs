'use strict';
// scene-ui2.test.mjs · W4③＋W1⑦ 客户端施工用例（lead 任务书 2026-12-09 第二块）
// ────────────────────────────────────────────────────────────────────────────
// 为什么另起 scene-ui2 而不是塞进 scene-ui.test.mjs（披露：新文件，lead 任务书允许）：
// scene-ui.test.mjs 管场景向导（SceneStudio）交互；本文件管资产 TAB 面（AssetPanel）
// 交互＋拍板卡形态。渲染器沿用 scene-ui.test.mjs 的 mini harness 范式（带工作
// hooks 的 fakeReact＋整树重渲染）——hooks 缺席就验不了"点芯片换视图/发请求"。
// 数据缝 mock 自持（不借真状态机：AssetPanel 只消费 list 载荷形状，Host 形状见
// src/tools/index.mjs asset{list}——items 带 role/scene 字段，W1⑤ 口径）。
// 跑法：node dsh-media-core/test/scene-ui2.test.mjs（零依赖，纯 Node）。
//
// 覆盖（任务书"新 case 覆盖"清单的交互层）：
//   ① 资产面 standard 平铺回归锚点不变（交互层：芯片在场、默认 standard、
//      平铺行/工具条/分页条锚点逐字在；LIST_PAGE_SIZE=10 节奏不变）；
//   ② scene 分组渲染（组头＝sceneId＋类型徽章；未挂场景组；手机单列/PC 两列）；
//   ③ role 过滤请求发出（点 'take' ⇒ loadRemote('asset',{action:'list',role:'take'})，
//      视图只剩 take；点"全部"⇒ 回全量，不再寄请求）；
//   ④ 缝缺席空态（loadRemote 缺席 ⇒ 客户端 role 过滤兜底；场景缝缺席 ⇒ 类型
//      徽章明说不可用；ids-only ⇒ role 过滤明说不可用——都不编数据）；
//   ⑤ W4③ 拍板卡 verb 三键在场（交互层补验：三卡体渲染＋data-media-verb 锚点）。
// 注入法（每条怎么让它红）：改对应锚点常量/词表/形态列数/请求参数即红。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLIENT_JS = path.join(HERE, '..', 'client.js');
const SRC = fs.readFileSync(CLIENT_JS, 'utf8');

let pass = 0;
let fail = 0;
const ok = (cond, name, detail) => {
  if (cond) { pass++; console.log(`ok   ${name}`); } else { fail++; console.log(`FAIL ${name}${detail ? ` — ${detail}` : ''}`); }
};

// ── DICT.zh 提取（与 scene-ui.test.mjs 同一"读盘现算"范式；正则漂＝判据红）──
const mZh = SRC.match(/zh: (\{[\s\S]*?\n      \}),\n    \};/);
if (!mZh) { console.error('FATAL DICT.zh 提取失败（正则漂）'); process.exit(1); }
const DICT_ZH = new Function(`return (${mZh[1]})`)();
const t = (k) => (k in DICT_ZH ? DICT_ZH[k] : k);

// ── 带工作 hooks 的 fakeReact ＋ mini 渲染器（scene-ui.test.mjs 同范式）────
function makeHarness() {
  const stores = new Map();
  let curStore = null;
  let dirty = false;
  let effectQueue = [];
  let occCount = new Map();

  const React = {
    createElement(type, props, ...rest) {
      return { type, props: props || {}, children: rest.flat(Infinity) };
    },
    useState(init) {
      const s = curStore;
      const i = s.idx++;
      if (i >= s.hooks.length) s.hooks.push({ kind: 'state', value: typeof init === 'function' ? init() : init });
      const hk = s.hooks[i];
      return [hk.value, (updater) => {
        const next = typeof updater === 'function' ? updater(hk.value) : updater;
        if (!Object.is(next, hk.value)) { hk.value = next; dirty = true; }
      }];
    },
    useEffect(fn, deps) {
      const s = curStore;
      const i = s.idx++;
      if (i >= s.hooks.length) {
        s.hooks.push({ kind: 'effect', deps: undefined, fn, first: true });
        effectQueue.push(s.hooks[i]);
        return;
      }
      const hk = s.hooks[i];
      const prev = hk.deps;
      const changed = hk.first || !Array.isArray(deps) || !Array.isArray(prev)
        || deps.length !== prev.length || deps.some((d, j) => !Object.is(d, prev[j]));
      if (changed) { hk.fn = fn; hk.deps = deps; hk.first = false; effectQueue.push(hk); }
    },
    useRef(init) {
      const s = curStore;
      const i = s.idx++;
      if (i >= s.hooks.length) s.hooks.push({ kind: 'ref', ref: { current: init } });
      return s.hooks[i].ref;
    },
    // useCallback 忠实语义：deps 不变 ⇒ 返回同一引用（旧版直返 fn ⇒ 每渲染新引用
    // ⇒ MediaTabBody 的 doLoad effect deps 每轮都变 ⇒ 每渲染重拉 list——判据假象）。
    useCallback(fn, deps) {
      const s = curStore;
      const i = s.idx++;
      if (i >= s.hooks.length) { s.hooks.push({ kind: 'callback', fn, deps }); return fn; }
      const hk = s.hooks[i];
      const prev = hk.deps;
      const changed = !Array.isArray(deps) || !Array.isArray(prev)
        || deps.length !== prev.length || deps.some((d, j) => !Object.is(d, prev[j]));
      if (changed) { hk.fn = fn; hk.deps = deps; }
      return hk.fn;
    },
  };

  function evalEl(el, pathKey) {
    if (el == null || typeof el !== 'object') return el;
    if (typeof el.type === 'function') {
      const fname = el.type.name || 'Anonymous';
      const occ = (occCount.get(pathKey) || 0);
      occCount.set(pathKey, occ + 1);
      const storeKey = `${pathKey}>${fname}@${occ}`;
      let store = stores.get(storeKey);
      if (!store) { store = { hooks: [], idx: 0 }; stores.set(storeKey, store); }
      curStore = store;
      store.idx = 0;
      const out = el.type(el.props);
      return evalEl(out, `${pathKey}>${fname}@${occ}`);
    }
    if (Array.isArray(el.children)) {
      const kids = el.children.map((c, i) => evalEl(c, `${pathKey}[${i}]`));
      return { ...el, children: kids };
    }
    return el;
  }

  function renderOnce(rootEl) {
    const storeKey = '__root__';
    let store = stores.get(storeKey);
    if (!store) { store = { hooks: [], idx: 0 }; stores.set(storeKey, store); }
    curStore = store;
    store.idx = 0;
    dirty = false;
    effectQueue = [];
    occCount = new Map();
    const evaluated = evalEl(rootEl, 'ROOT');
    for (const hk of effectQueue) {
      if (typeof hk.cleanup === 'function') { try { hk.cleanup(); } catch { /* cleanup 炸不挡渲染 */ } hk.cleanup = undefined; }
      try { const c = hk.fn(); if (typeof c === 'function') hk.cleanup = c; } catch { /* effect 炸不挡渲染 */ }
    }
    return { el: evaluated, dirty };
  }

  return {
    React,
    renderOnce,
    setRoot(fn) { /* 兼容位：root 由调用方持有 */ },
    isDirty() { return dirty; },
  };
}

const find = (el, pred) => {
  if (!el || typeof el !== 'object') return null;
  if (pred(el)) return el;
  for (const c of el.children || []) { const r = find(c, pred); if (r) return r; }
  return null;
};
const walk = (el, acc = []) => {
  if (!el || typeof el !== 'object') return acc;
  acc.push(el);
  for (const c of el.children || []) walk(c, acc);
  return acc;
};
const textOf = (el) => {
  if (el == null) return '';
  if (typeof el === 'string' || typeof el === 'number') return String(el);
  if (Array.isArray(el)) return el.map(textOf).join('');
  if (typeof el === 'object' && Array.isArray(el.children)) return el.children.map(textOf).join('');
  return '';
};
const attr = (el, name) => {
  const hit = find(el, (e) => e.props && (name in e.props));
  return hit ? hit.props[name] : undefined;
};

// ── 启动（simulate 范式同 scene-ui.test.mjs；remote mock 自持）────────────
const ITEMS = [
  { assetId: 'img-1', mime: 'image/png', kind: 'image', role: 'anchor', scene: { sceneId: 'sc-mv-1', stepId: 'portrait' }, objectUrl: '/media/objects/img-1', createdAt: 300 },
  { assetId: 'img-2', mime: 'image/png', kind: 'image', role: 'standard', scene: null, objectUrl: '/media/objects/img-2', createdAt: 200 },
  { assetId: 'vid-1', mime: 'video/mp4', kind: 'video', role: 'take', scene: { sceneId: 'sc-vf-1', stepId: 'shoot' }, objectUrl: '/media/objects/vid-1', createdAt: 100 },
];
const SCENES = [
  { sceneId: 'sc-mv-1', type: 'mv', title: 'MV 一', status: 'active' },
  { sceneId: 'sc-vf-1', type: 'video-free', title: '自由一', status: 'active' },
];

async function bootAssets(opts = {}) {
  const reg = { toolviews: [], cards: {}, locales: {}, decls: [], disposers: [], tabs: [] };
  let captured = null;
  const fakeWindow = { __ModuleLoader__: { load(desc) { captured = desc; } } };
  new Function('window', SRC)(fakeWindow);
  const harness = makeHarness();
  const requireFn = (id) => { if (id === 'react') return harness.React; throw new Error(`bad require: ${id}`); };
  const mod = captured.factory(requireFn);
  const inst = { calls: [] };
  const remote = opts.remote === null ? null : (opts.remote || {
    // 官方 $mount 语义：挂载即就绪（scene-ui.test.mjs 同款——缺席 ⇒ client 的
    // mediaRemote 永不赋值 ⇒ fetchList 空等 2s 走 HTTP 兜底，判据环境装死）。
    async $mount() { /* 挂载即就绪 */ },
    media: {
      asset: async (args) => {
        inst.calls.push(['asset', args]);
        let items = ITEMS;
        if (args && typeof args.role === 'string' && args.role) items = ITEMS.filter((it) => (it.role ?? null) === args.role);
        return { ok: true, value: { tool: 'media_asset', action: 'list', ok: true, assetIds: items.map((i) => i.assetId), total: items.length, items } };
      },
      scene: async (args) => {
        inst.calls.push(['scene', args]);
        if (args && args.action === 'list') return { ok: true, value: { scenes: SCENES } };
        return { ok: true, value: { scene: null } };
      },
      config: async () => ({ ok: true, value: {} }),
    },
  });
  const tabs = {
    register(def) {
      reg.tabs.push(def);
      return () => { const i = reg.tabs.indexOf(def); if (i >= 0) reg.tabs.splice(i, 1); };
    },
  };
  const services = { sidebarRightTabs: tabs, remote };
  const ctx = {
    effect(fn) { const d = fn(); if (d) reg.disposers.push(d); return d; },
    reflect: { get(name) { return Object.prototype.hasOwnProperty.call(services, name) ? services[name] : undefined; } },
    slots: {
      inject(slot, cb) {
        const decl = { slot, disposed: false };
        reg.decls.push(decl);
        const inner = cb();
        reg.disposers.push(() => { if (decl.disposed) return; decl.disposed = true; if (typeof inner === 'function') inner(); });
        return () => { if (decl.disposed) return; decl.disposed = true; if (typeof inner === 'function') inner(); };
      },
      register(regDesc, Component) {
        const entry = { ...regDesc, Component };
        reg.toolviews.push(entry);
        return () => { const i = reg.toolviews.indexOf(entry); if (i >= 0) reg.toolviews.splice(i, 1); };
      },
    },
    actionCards: {
      register(desc) {
        reg.cards[desc.action] = desc;
        return () => { delete reg.cards[desc.action]; };
      },
    },
    locale: {
      register(ns, dict) { reg.locales[ns] = dict; return () => { delete reg.locales[ns]; }; },
    },
  };
  ctx.inject = (deps, cb) => {
    const scope = {};
    for (const d of deps) {
      if (d === 'remote.media') { scope.remote = { media: remote ? remote.media : null }; continue; }
      scope[d.split('.').slice(1).join('.')] = services[d] ?? null;
    }
    cb(scope);
    return () => {};
  };
  mod.apply(ctx);
  await new Promise((r) => setTimeout(r, 10));   // $mount 链＋inject callback 排干

  const assetsEntry = reg.toolviews.find((r) => r.name === 'sidebar.right.pane.tab' && r.key === 'assets');
  ok(!!assetsEntry, 'assets 页签 body 注册在场');
  const inject = assetsEntry.inject ? assetsEntry.inject() : {};
  const props = { t, ...inject };
  if (opts.formFactorOverride) props.formFactorOverride = opts.formFactorOverride;
  if (opts.data !== undefined) props.data = opts.data;
  if (opts.stripLoadRemote) props.loadRemote = undefined;   // 缝缺席模拟：显式覆盖为 undefined
  const ROOT = assetsEntry.Component(props);
  const drv = {
    root: null,
    calls: inst.calls,
    renderOnce() { const out = harness.renderOnce(ROOT); drv.root = out.el; return out.el; },
    async flush() {
      for (let i = 0; i < 4; i++) {
        await new Promise((r) => setTimeout(r, 5));
        drv.renderOnce();
      }
    },
  };
  drv.renderOnce();
  await drv.flush();
  return { inst, drv, reg };
}

// ── ① standard 平铺回归锚点（交互层）─────────────────────────────────────
{
  const { drv } = await bootAssets({});
  const root = drv.root;
  ok(!!find(root, (e) => e.props && e.props['data-media-panel'] === 'assets'), '① 面板根 data-media-panel="assets" 不动');
  // 芯片：模式两键＋role 全部＋7 词表值。
  const modeChips = walk(root).filter((e) => e.props && 'data-media-asset-mode' in e.props);
  ok(modeChips.length === 2, '① 模式芯片恰两枚（standard|scene）');
  ok(attr(root, 'data-media-asset-mode') !== undefined, '① 模式锚点 data-media-asset-mode 在场');
  const roleChips = walk(root).filter((e) => e.props && 'data-media-asset-role-filter' in e.props);
  ok(roleChips.length === 8, '① role 芯片＝全部＋7 词表值');
  // 默认 standard：平铺行锚点＋工具条＋分页条（LIST_PAGE_SIZE=10 节奏：total=3 ⇒ 单页）。
  ok(!!find(root, (e) => e.props && e.props['data-media-asset'] === 'img-1'), '① 平铺行 data-media-asset=img-1');
  ok(!!find(root, (e) => e.props && e.props['data-media-asset'] === 'vid-1'), '① 平铺行 data-media-asset=vid-1');
  ok(!!find(root, (e) => e.props && e.props['data-media-list-toolbar'] === true), '① 列表工具条锚点不动');
  ok(!!find(root, (e) => e.props && e.props['data-media-list-pager'] === true), '① 分页条在场（alwaysShow，total>0）');
  ok(!find(root, (e) => e.props && e.props['data-media-asset-groups'] === true), '① 默认不出分组视图');
}

// ── ② scene 分组渲染＋形态列数 ────────────────────────────────────────────
{
  const { drv } = await bootAssets({});
  const sceneChip = find(drv.root, (e) => e.props && e.props['data-media-asset-mode'] === 'scene');
  ok(!!sceneChip, '② scene 模式芯片在场');
  sceneChip.props.onClick();
  drv.renderOnce();
  await drv.flush();   // 场景列表缝（类型徽章源）排干
  const groups = walk(drv.root).filter((e) => e.props && e.props['data-media-asset-group'] !== undefined);
  ok(groups.length === 3, `② 分组数＝3（sc-mv-1/未挂/sc-vf-1），实得 ${groups.length}`);
  const g1 = find(drv.root, (e) => e.props && e.props['data-media-asset-group'] === 'sc-mv-1');
  ok(!!g1, '② 组 sc-mv-1 在场');
  ok(textOf(find(g1, (e) => e.props && e.props['data-media-asset-group-scene'] === 'sc-mv-1')) === 'sc-mv-1', '② 组头＝sceneId');
  ok(!!find(g1, (e) => e.props && e.props['data-media-asset-group-type'] === 'mv'), '② 组头类型徽章＝mv（场景缝实况）');
  const gUn = find(drv.root, (e) => e.props && e.props['data-media-asset-group'] === 'unbound');
  ok(!!gUn && textOf(find(gUn, (e) => e.props && e.props['data-media-asset-group-scene'] === 'unbound')) === t('assetSceneUnbound'), '② scene=null ⇒ 未挂场景组（不编 sceneId）');
  ok(!!find(drv.root, (e) => e.props && e.props['data-media-asset'] === 'img-1'), '② 组内行锚点沿用 data-media-asset');
  ok(attr(drv.root, 'data-media-asset-groups-cols') === 2, '② PC 形态分组两列');
  ok(attr(drv.root, 'data-media-form-factor') === 'pc', '② 形态锚点 pc（Node 无 DOM ⇒ 宽度判据兜底 pc）');
  // 切回 standard：平铺锚点回归（往返不破坏）。
  const stdChip = find(drv.root, (e) => e.props && e.props['data-media-asset-mode'] === 'standard');
  stdChip.props.onClick();
  drv.renderOnce();
  ok(!!find(drv.root, (e) => e.props && e.props['data-media-asset'] === 'img-1'), '② 切回 standard：平铺行锚点回归');
  ok(!find(drv.root, (e) => e.props && e.props['data-media-asset-groups'] === true), '② 切回 standard：分组视图撤掉');
}

// ── ②b 手机形态单列（W8 判据沿用 SceneStudio：formFactorOverride 测试缝）──
{
  const { drv } = await bootAssets({ formFactorOverride: 'phone' });
  // G-5 同步（2026-12-09 UX 打磨，披露）：phone 形态资产面板默认折叠——
  // 先验折叠条锚点与默认态，点击展开后再测分组视图（旧版直接点 scene 芯片
  // 在折叠态下找不到目标）。
  const bar = find(drv.root, (e) => e.props && 'data-media-asset-collapse' in e.props);
  ok(!!bar && bar.props['data-media-asset-collapse'] === 'collapsed', '②b phone 形态资产面板默认折叠（G-5 折叠条锚点）');
  bar.props.onClick();
  drv.renderOnce();
  await drv.flush();
  const bar2 = find(drv.root, (e) => e.props && 'data-media-asset-collapse' in e.props);
  ok(!!bar2 && bar2.props['data-media-asset-collapse'] === 'expanded', '②b 点折叠条 ⇒ 展开态');
  const sceneChip = find(drv.root, (e) => e.props && e.props['data-media-asset-mode'] === 'scene');
  sceneChip.props.onClick();
  drv.renderOnce();
  await drv.flush();
  ok(attr(drv.root, 'data-media-form-factor') === 'phone', '②b 手机形态锚点 phone（override 测试缝）');
  ok(attr(drv.root, 'data-media-asset-groups-cols') === 1, '②b 手机形态分组单列堆叠');
}

// ── ③ role 过滤请求发出＋视图收窄＋"全部"回全量 ──────────────────────────
{
  const { drv } = await bootAssets({});
  const takeChip = find(drv.root, (e) => e.props && e.props['data-media-asset-role-filter'] === 'take');
  ok(!!takeChip, '③ role 芯片 take 在场');
  const callsBefore = drv.calls.filter((c) => c[0] === 'asset').length;
  takeChip.props.onClick();
  drv.renderOnce();
  await drv.flush();
  const roleCalls = drv.calls.filter((c) => c[0] === 'asset' && c[1] && c[1].role === 'take');
  ok(roleCalls.length >= 1, '③ 点 take ⇒ loadRemote(asset,{action:list,role:take}) 请求发出');
  ok(!!find(drv.root, (e) => e.props && e.props['data-media-asset'] === 'vid-1'), '③ 过滤后视图只剩 take（vid-1）');
  ok(!find(drv.root, (e) => e.props && e.props['data-media-asset'] === 'img-1'), '③ 非 take 行不再在场');
  // "全部"芯片：回全量，且不再寄带 role 的请求。
  const allChip = find(drv.root, (e) => e.props && e.props['data-media-asset-role-filter'] === 'all');
  const callsMid = drv.calls.filter((c) => c[0] === 'asset').length;
  allChip.props.onClick();
  drv.renderOnce();
  await drv.flush();
  ok(!!find(drv.root, (e) => e.props && e.props['data-media-asset'] === 'img-1'), '③ 点全部 ⇒ 全量回归');
  ok(drv.calls.filter((c) => c[0] === 'asset').length === callsMid, '③ 点全部不寄新请求（roleFilter 清空走原数据路）', JSON.stringify(drv.calls.filter((c) => c[0] === 'asset').map((c) => c[1])) + ' mid=' + callsMid);
}

// ── ④ 缝缺席空态（不编数据）──────────────────────────────────────────────
{
  // loadRemote 缺席（stripLoadRemote）＋role 过滤 ⇒ 客户端过滤兜底（spec §1）。
  const { drv } = await bootAssets({ stripLoadRemote: true });
  const takeChip = find(drv.root, (e) => e.props && e.props['data-media-asset-role-filter'] === 'take');
  takeChip.props.onClick();
  drv.renderOnce();
  await drv.flush();
  ok(!!find(drv.root, (e) => e.props && e.props['data-media-asset'] === 'vid-1'), '④ 缝缺席：客户端 role 过滤兜底仍收窄到 take');
  ok(!find(drv.root, (e) => e.props && e.props['data-media-asset-role-error'] === true), '④ 缝缺席不走错误态（兜底路不装失败）');
  // 场景缝缺席：scene 模式类型徽章明说不可用（不编类型）。
  const sceneChip = find(drv.root, (e) => e.props && e.props['data-media-asset-mode'] === 'scene');
  sceneChip.props.onClick();
  drv.renderOnce();
  await drv.flush();
  ok(!!find(drv.root, (e) => e.props && e.props['data-media-asset-group-type-missing'] === true), '④ 场景缝缺席 ⇒ 类型徽章明说不可用');
  ok(textOf(find(drv.root, (e) => e.props && e.props['data-media-asset-group-type-missing'] === true)) === t('assetSceneTypeMissing'), '④ 明说文案＝DICT 词（不编类型）');
}
{
  // ids-only（Host 旧契约无 items 字段）＋role 过滤 ⇒ 没有 role 字段可滤 ⇒
  // 明说"过滤不可用"（不拿空集冒充"该角色无资产"）。custom remote：list 恒回 ids-only。
  const { drv } = await bootAssets({
    remote: {
      async $mount() { /* 挂载即就绪 */ },
      media: {
        asset: async () => ({ ok: true, value: { tool: 'media_asset', action: 'list', ok: true, assetIds: ['a1'], total: 1 } }),
        scene: async () => ({ ok: true, value: { scenes: [] } }),
        config: async () => ({ ok: true, value: {} }),
      },
    },
  });
  const takeChip = find(drv.root, (e) => e.props && e.props['data-media-asset-role-filter'] === 'take');
  takeChip.props.onClick();
  drv.renderOnce();
  await drv.flush();
  ok(!!find(drv.root, (e) => e.props && e.props['data-media-asset-role-unsupported'] === true), '④ ids-only＋role 过滤 ⇒ 明说过滤不可用（不拿空集冒充）');
}

// ── ⑤ W4③ 拍板卡 verb 三键在场（交互层补验）──────────────────────────────
{
  const { reg } = await bootAssets({});
  for (const v of ['confirm-cast', 'fix-anchor', 'confirm-film']) {
    const card = reg.cards[`media.review.${v}`];
    ok(!!card, `⑤ ${v} 卡体已注册`);
    const calls = [];
    const outer = card.Body({ t, proposal: { details: { sceneId: 'sc-9', type: 'mv' } }, loadRemote: (m, a) => { calls.push([m, a]); return Promise.resolve(null); } });
    const rootEl = outer.type(outer.props);
    ok(rootEl.props['data-media-verb'] === v, `⑤ ${v} 卡体锚点 data-media-verb="${v}"`);
    const approve = find(rootEl, (e) => e.props && e.props['data-media-scene-gate-approve'] === true);
    ok(!!approve, `⑤ ${v} 拍板按钮在场`);
    approve.props.onClick();
    ok(calls.length === 1 && calls[0][0] === 'scene' && calls[0][1].action === 'advance' && calls[0][1].decision === 'approved',
      `⑤ ${v} 拍板＝scene/advance/approved`);
  }
  // 标准评审卡不混入场景 verb（既有族逐字保留）。
  const review = reg.cards['media.review'];
  const outer = review.Body({ act: () => {}, t });
  const rootEl = outer.type(outer.props);
  const verbs = (rootEl.children || []).filter((c) => c && c.type === 'button').map((b) => b.props['data-verb']);
  ok(verbs.length === 5 && !verbs.includes('confirm-cast'), '⑤ media.review 仍五 verb（场景 verb 不混入）');
}

console.log(`summary: pass=${pass} fail=${fail}`);
process.exit(fail ? 1 : 0);