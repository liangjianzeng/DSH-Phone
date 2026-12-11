'use strict';
// scene-ui.test.mjs · W5-W8 客户端施工用例（spec-scene-ui.md §4 ①–⑤）
// ────────────────────────────────────────────────────────────────────────────
// 为什么另起一份而不是塞进 src/client/selfcheck.mjs：selfcheck 的 fakeReact
// **无 hooks**（useState 降级常量、useEffect 不跑）——只能验静态渲染分支；
// 本文件补一个**带工作 hooks 的 mini 渲染器**（useState/useEffect/useRef/
// useCallback＋状态变更整树重渲染），让按钮点击/输入 onChange 真的驱动组件，
// 才能验「切换/拍板/保存/续做」这些交互路径。
// 数据缝 mock 用**真宿主模块**（src/core/scene-engine.mjs ＋ src/tools/
// scene-surface.mjs＋fake 表）——不抄第二份状态机语义，Host 改了这里跟着红。
// 跑法：node dsh-media-core/test/scene-ui.test.mjs（零依赖，纯 Node）。
//
// 覆盖（spec §4）：
//   ① 分段控件切换不破坏标准创作表单（锚点仍在，往返可切）；
//   ② 缝缺席 ⇒ 空态文案出现（不白屏不编数；prop 缺席与 Host 拒绝两路都验）；
//   ③ registry 渲染四卡＋theater live 五步链（w17-theater 同步 2026-12-09：Q7 拍板
//      P2 占位推翻——旧 P2 徽章断言漂移，见 ③ 块内披露）；
//   ④ 手机形态格数切换（形态锚点＋宫格 4 列→2 列＋卡片网格单列）；
//   ⑤ 分镜表 set-data 往返（mock remote＝真状态机；保存→续做→值回来）；
//   ⑥ （加验）生成指令文本格式＝回归锚点（请调用 media_generate 工具，参数：…）。
// 注入法（每条怎么让它红）：改对应锚点常量/文案/形态阈值/指令格式即红。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSceneEngine } from '../src/core/scene-engine.mjs';
import { createSceneSurface } from '../src/tools/scene-surface.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLIENT_JS = path.join(HERE, '..', 'client.js');
const SRC = fs.readFileSync(CLIENT_JS, 'utf8');

let pass = 0;
let fail = 0;
const ok = (cond, name, detail) => {
  if (cond) { pass++; console.log(`ok   ${name}`); } else { fail++; console.log(`FAIL ${name}${detail ? ` — ${detail}` : ''}`); }
};

// ── DICT.zh 提取（与 selfcheck 批次 F 同一"读盘现算"范式；正则漂＝判据红）──
const mZh = SRC.match(/zh: (\{[\s\S]*?\n      \}),\n    \};/);
if (!mZh) { console.error('FATAL DICT.zh 提取失败（正则漂）'); process.exit(1); }
const DICT_ZH = new Function(`return (${mZh[1]})`)();
const t = (k) => (k in DICT_ZH ? DICT_ZH[k] : k);

// ── 带工作 hooks 的 fakeReact ＋ mini 渲染器 ────────────────────────────────
function makeHarness() {
  const stores = new Map();      // storeKey → {hooks, idx}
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
    useCallback(fn) { return fn; },
  };

  // 函数组件按「祖先链类型名＋同层出现序号」定位 hook 仓——整树重渲染时
  // 同路径组件拿回同一份 state（结构不变的组件跨渲染状态连续）。
  function evalEl(el, pathKey) {
    if (el == null || typeof el !== 'object') return el;
    if (Array.isArray(el)) return el.map((x) => evalEl(x, pathKey));
    const { type, props, children } = el;
    if (typeof type === 'function') {
      const name = type.name || 'anon';
      const key = `${pathKey}/${name}`;
      const occ = occCount.get(key) || 0;
      occCount.set(key, occ + 1);
      const storeKey = `${key}#${occ}`;
      if (!stores.has(storeKey)) stores.set(storeKey, { hooks: [], idx: 0 });
      const prevStore = curStore;
      curStore = stores.get(storeKey);
      curStore.idx = 0;
      let out;
      try { out = type(props || {}); } finally { curStore = prevStore; }
      return evalEl(out, key);
    }
    const evChildren = (children || []).map((c) => evalEl(c, pathKey));
    return { type, props: props || {}, children: evChildren };
  }

  function renderOnce(rootEl) {
    let guard = 0;
    while (guard++ < 80) {
      dirty = false;
      effectQueue = [];
      occCount = new Map();
      const out = evalEl(rootEl, 'root');
      for (const hk of effectQueue) {
        try { hk.fn(); } catch { /* effect 抛错走组件状态（error 上屏），不打断渲染 */ }
      }
      if (!dirty) return out;
    }
    throw new Error('harness: render loop exceeded 80');
  }

  return { React, renderOnce };
}

// ── 元素树工具（与 selfcheck 同语义）────────────────────────────────────────
function walk(el, out = []) {
  if (!el || typeof el !== 'object') return out;
  if (Array.isArray(el)) { for (const x of el) walk(x, out); return out; }
  out.push(el);
  for (const c of el.children || []) walk(c, out);
  return out;
}
const find = (el, pred) => walk(el).find(pred) || null;
function textOf(el) {
  if (el == null) return '';
  if (typeof el === 'string' || typeof el === 'number') return String(el);
  if (Array.isArray(el)) return el.map(textOf).join('');
  return textOf(el.children);
}

// ── mock 资产库（真形状：items 带 mime/kind/role/objectUrl，src/tools/index.mjs:860）──
const MOCK_IMAGES = [
  { assetId: 'img-1', mime: 'image/png', kind: 'image', role: null, scene: null, objectUrl: '/media/objects/img-1', width: 1024, height: 768 },
  { assetId: 'img-2', mime: 'image/jpeg', kind: 'image', role: null, scene: null, objectUrl: '/media/objects/img-2' },
];
const MOCK_FRAMES = [1, 2, 3, 4].map((n) => ({
  assetId: `frame-${n}`, mime: 'image/png', kind: 'image', role: 'frame',
  scene: null, objectUrl: n === 2 ? null : `/media/objects/frame-${n}`,
}));
const MOCK_VIDEO = { assetId: 'vid-1', mime: 'video/mp4', kind: 'video', role: null, scene: null, objectUrl: null };
const MOCK_AUDIO = { assetId: 'aud-1', mime: 'audio/mpeg', kind: 'music', role: null, scene: null, objectUrl: null };
const MOCK_ITEMS = [...MOCK_IMAGES, ...MOCK_FRAMES, MOCK_VIDEO, MOCK_AUDIO];

const settle = async (rounds = 12) => {
  for (let i = 0; i < rounds; i++) await new Promise((r) => setTimeout(r, 0));
};

/**
 * 起一个完整实例：client.js factory＋工作 hooks React＋模拟 ctx＋mock remote。
 * @param {object} opts.sceneImpl 可选：覆盖 scene 方法实现（② 的 Host 拒绝路）。
 */
async function boot(opts = {}) {
  const harness = makeHarness();
  const fakeWindow = { __ModuleLoader__: { load(desc) { fakeWindow.__desc = desc; } } };
  new Function('window', SRC)(fakeWindow);
  const mod = fakeWindow.__desc.factory((id) => {
    if (id === 'react') return harness.React;
    throw new Error(`factory require 了浏览器模块表之外的包：${id}`);
  });

  // 真状态机 mock（spec §1 的缝语义以 scene-engine/scene-surface 为准）。
  const m = new Map();
  const table = {
    get: (k) => Promise.resolve(m.get(k) || null),
    put: (k, v) => { m.set(k, v); return Promise.resolve(); },
    keys: () => Promise.resolve([...m.keys()]),
  };
  const engine = createSceneEngine({ scenesTable: table });
  const surface = createSceneSurface({ engine });
  const calls = { setData: [], addAsset: [], send: [] };
  // 通道保真（2026-12-06 面板无数据根因同款）：浏览器里 remote.media 是 typert
  // 命名空间服务，方法返回 {ok:true, value} 包装；client fetchList 解包取 value。
  // 裸 mock 不包装 ⇒ 解包找不到 .value ⇒ 全 null（selfcheck 的平面样例恰因无
  // ok 键才走"非包装原样返回"路——本文件的 mock 必须与真通道同形）。
  const wrap = (v) => ({ ok: true, value: v });
  const remoteMedia = {
    async scene(args) {
      if (opts.sceneImpl) return opts.sceneImpl(args, surface);
      const out = await surface.scene(args);
      if (args.action === 'set-data') calls.setData.push({ sceneId: args.sceneId, data: JSON.parse(JSON.stringify(args.data)) });
      if (args.action === 'add-asset') calls.addAsset.push({ sceneId: args.sceneId, assetId: args.assetId, role: args.role, shotLabel: args.shotLabel });
      return wrap(out);
    },
    async asset(args) {
      if (args.action === 'list') {
        let items = MOCK_ITEMS;
        if (args.kind === 'audio') items = MOCK_ITEMS.filter((it) => /^audio\//.test(String(it.mime || '')));
        else if (args.kind) items = MOCK_ITEMS.filter((it) => it.kind === args.kind);
        return wrap({ tool: 'media_asset', action: 'list', ok: true, assetIds: items.map((i) => i.assetId), total: items.length, items });
      }
      return wrap(null);
    },
    async config() { return wrap({ kinds: ['image', 'video', 'music'], capabilities: [], models: [] }); },
  };
  const remote = { media: remoteMedia, async $mount() { /* 官方 $mount 语义：挂载即就绪 */ } };

  const reg = { toolviews: [], tabs: [], disposers: [] };
  const services = {
    sidebarRightTabs: { register(def) { reg.tabs.push(def); return () => {}; } },
    remote,
  };
  const ctx = {
    effect(fn) { const d = fn(); if (d) reg.disposers.push(d); return d; },
    reflect: { get(name) { return Object.prototype.hasOwnProperty.call(services, name) ? services[name] : undefined; } },
    slots: {
      inject(slot, cb) { const inner = cb(); reg.disposers.push(() => { if (typeof inner === 'function') inner(); }); return () => {}; },
      register(desc, Component) { const entry = { ...desc, Component }; reg.toolviews.push(entry); return () => {}; },
    },
    actionCards: { register() { return () => {}; } },
    locale: { register() { return () => {}; } },
    inject(deps, cb) { cb({ remote }); },   // remote.media 注入（client.js:3170 同款）
  };
  mod.apply(ctx);
  await settle();   // $mount().then(inject) 落地
  const createEntry = reg.toolviews.find((r) => r.name === 'sidebar.right.pane.tab' && r.key === 'create');
  if (!createEntry) throw new Error('create 页签 body 未注册');
  return { harness, reg, engine, calls, createEntry, table: m };
}

// ── 交互驱动（mount/click/input 后整树重渲染，异步缝用 settle 排空）────────
function makeDriver(inst, props) {
  let ROOT = null;
  let TREE = null;
  const api = {
    async mount() {
      ROOT = inst.createEntry.Component(props);
      return api.pump();
    },
    async pump() {
      TREE = inst.harness.renderOnce(ROOT);
      await settle();
      TREE = inst.harness.renderOnce(ROOT);
      await settle();
      TREE = inst.harness.renderOnce(ROOT);
      return TREE;
    },
    q(pred) { return find(TREE, pred); },
    all(pred) { return walk(TREE).filter(pred); },
    text() { return textOf(TREE); },
    async click(pred) {
      const el = find(TREE, pred);
      if (!el || typeof el.props.onClick !== 'function') throw new Error(`click 目标缺席：${pred.label || 'pred'}`);
      await el.props.onClick();
      return api.pump();
    },
    async input(pred, target) {
      const el = find(TREE, pred);
      if (!el || typeof el.props.onChange !== 'function') throw new Error(`input 目标缺席：${pred.label || 'pred'}`);
      el.props.onChange({ target });
      return api.pump();
    },
  };
  return api;
}
const attr = (name, v) => Object.assign(((e) => e.props && e.props[name] === v), { label: `${name}=${v}` });
const hasAttr = (name) => Object.assign(((e) => e.props && name in e.props), { label: `has ${name}` });

// ═══════════════════════════════════════════════════════════════════════════
// ① 分段控件切换不破坏标准创作表单（锚点仍在，往返可切）
// ═══════════════════════════════════════════════════════════════════════════
{
  const inst = await boot();
  const sendLog = [];
  const drv = makeDriver(inst, {
    t, ...inst.createEntry.inject(),
    send: async (text) => { sendLog.push(text); return { sessionId: 's1', created: false }; },
  });
  await drv.mount();
  ok(!!drv.q(attr('data-media-create-mode', 'std')) && !!drv.q(attr('data-media-create-mode', 'scene')),
    '① 分段控件 std|scene 两键在场');
  ok(!!drv.q(attr('data-media-create-kind', true)) && !!drv.q(attr('data-media-create-prompt', true)) && !!drv.q(attr('data-media-create-submit', true)),
    '① 默认 std 形态：标准表单锚点（kind/prompt/submit）在场');
  // 切到场景创作 ⇒ SceneStudio 出形、标准表单整块让位
  await drv.click(attr('data-media-create-mode', 'scene'));
  ok(!!drv.q(attr('data-media-scene-studio', true)), '① 切 scene ⇒ SceneStudio 出形');
  ok(!drv.q(attr('data-media-create-kind', true)), '① scene 形态下标准表单让位（kind 锚点不在）');
  // 切回标准创作 ⇒ 锚点全部回来（切换不破坏表单）
  // 2026-12-11 钉同步（披露）：back 钮退役——切换统一为分段控件，scene 形态下点 std 键回。
  ok(!!drv.q(attr('data-media-create-mode', 'std')), '① scene 形态下分段控件在场（切换风格统一）');
  await drv.click(attr('data-media-create-mode', 'std'));
  ok(!!drv.q(attr('data-media-create-kind', true)) && !!drv.q(attr('data-media-create-prompt', true)) && !!drv.q(attr('data-media-create-submit', true)),
    '① 切回 std ⇒ 标准表单锚点完好（切换不破坏）');
  for (const d of inst.reg.disposers) d();
}

// ═══════════════════════════════════════════════════════════════════════════
// ①b 2026-12-10 用户反馈「怎么选择分辨率，并没有」钉：video（引擎未选＝provider=auto）
//    分辨率块恒显＋宽×高输入在场（旧门控 effProv 非空才显 ⇒ 用户找不到选择器）。
// ═══════════════════════════════════════════════════════════════════════════
{
  const inst = await boot();
  const drv = makeDriver(inst, { t, ...inst.createEntry.inject(), send: async () => ({ sessionId: 's1', created: false }) });
  await drv.mount();
  await drv.input(attr('data-media-create-kind', true), { value: 'video' });
  ok(!!drv.q(hasAttr('data-media-create-resolution')), '①b video 分辨率块恒显（provider=auto 引擎未选亦在场）');
  ok(!drv.q(attr('data-media-create-res-width', true)), '①b 自定义默认关（裸宽高框藏起，人性化）');
  await drv.click(Object.assign(((e) => e.props && 'data-media-create-res-custom' in e.props), { label: 'custom' }));
  ok(!!drv.q(attr('data-media-create-res-width', true)) && !!drv.q(attr('data-media-create-res-height', true)), '①b 点自定义 ⇒ 宽×高输入在场');
  ok(!!drv.q(hasAttr('data-media-create-res-recipe')), '①b 配方行在场（分辨率跟配方走）');
  for (const d of inst.reg.disposers) d();
}

// ═══════════════════════════════════════════════════════════════════════════
// ①c 2026-12-10 人性化钉（用户问「选过分辨率再选图会是什么结果」）：赢家恒显式——
//    无显式⇒跟随参考图比例；显式⇒你的分辨率优先；比例冲突⇒警告＋一键跟随。
// ═══════════════════════════════════════════════════════════════════════════
{
  const inst = await boot();
  const drv = makeDriver(inst, { t, ...inst.createEntry.inject(), send: async () => ({ sessionId: 's1', created: false }) });
  await drv.mount();
  await drv.input(attr('data-media-create-kind', true), { value: 'video' });
  const tile = Object.assign(((e) => e.props && e.props['data-media-create-ref-tile'] === 'img-1'), { label: 'ref-tile img-1' });
  await drv.click(tile);
  ok(!!drv.q(attr('data-media-create-res-derived', true)), '①c 参考图在场 ⇒ 跟随参考图提示在场（默认）');
  ok(!drv.q(attr('data-media-create-res-conflict', true)), '①c 无显式 ⇒ 无冲突警告');
  await drv.click(Object.assign(((e) => e.props && 'data-media-create-res-custom' in e.props), { label: 'custom' }));
  await drv.input(attr('data-media-create-res-width', true), { value: '512' });
  await drv.input(attr('data-media-create-res-height', true), { value: '512' });
  ok(!!drv.q(attr('data-media-create-res-conflict', true)), '①c 显式 512×512 vs 参考图 4:3 ⇒ 冲突警告在场');
  await drv.click(Object.assign(((e) => e.props && 'data-media-create-res-follow' in e.props), { label: 'follow' }));
  ok(!drv.q(attr('data-media-create-res-conflict', true)) && !!drv.q(attr('data-media-create-res-derived', true)), '①c 点跟随参考图 ⇒ 显式清除、回跟随比例');
  for (const d of inst.reg.disposers) d();
}

// ═══════════════════════════════════════════════════════════════════════════
// ② 缝缺席 ⇒ 空态文案出现（不白屏不编数）——两路：prop 缺席（同步分支，
//    selfcheck 已验）与 Host 拒绝（effect 路，这里验：registry+list 双败 ⇒
//    seamAbsent ⇒ "场景数据缝未接通"上屏＋原因，不编数据）。
// ═══════════════════════════════════════════════════════════════════════════
{
  const inst = await boot({
    sceneImpl: async () => { throw Object.assign(new Error('BAD_SPEC: media_scene 未知 action（host 缝缺席演示）'), { code: 'BAD_SPEC' }); },
  });
  const drv = makeDriver(inst, { t, ...inst.createEntry.inject(), modeOverride: 'scene' });
  await drv.mount();
  await drv.pump();   // 再排一轮异步拒绝
  const seam = drv.q(attr('data-media-scene-seam-absent', true));
  ok(!!seam, '② Host 缝缺席 ⇒ sceneSeamAbsent 空态在场（不白屏）');
  ok(drv.text().includes('场景数据缝未接通'), '② 空态明说「场景数据缝未接通」');
  ok(drv.text().includes('BAD_SPEC') || drv.text().includes('media_scene'), '② 空态带真实原因（不编数据）');
  ok(!drv.q(attr('data-media-scene-card', 'mv')), '② 缝缺席不编类型卡（registry 缺失不装）');
  for (const d of inst.reg.disposers) d();
}

// ═══════════════════════════════════════════════════════════════════════════
// ③ registry 渲染四卡＋theater live 五步链（w17-theater 同步，见块内披露）
// ═══════════════════════════════════════════════════════════════════════════
{
  const inst = await boot();
  const drv = makeDriver(inst, { t, ...inst.createEntry.inject(), modeOverride: 'scene' });
  await drv.mount();
  await drv.pump();
  const types = ['video-free', 'mv', 'music', 'theater'];
  const cards = types.map((ty) => drv.q(attr('data-media-scene-card', ty)));
  ok(cards.every(Boolean), `③ 四类型卡在场（${types.join('/')}）`);
  // w17-theater 断言同步（2026-12-09，披露）：Q7 用户拍板信号「P2 规划中？没做？」⇒ theater
  // P2 占位推翻为 live（registry steps 五步非空）。旧断言（P2 徽章/create 禁用/
  // 「多集形态后议」note）随产品形态漂移——同步为 live 口径：无 P2 徽章＋create 可用
  // ＋状态徽章 live＋五步链描述上屏。P2 分支判据本身未删（steps 空/planned 注册项仍走
  // P2 徽章路，future-proof）；其余三卡断言逐字不动。
  ok(!drv.q(attr('data-media-scene-p2', 'theater')), '③ theater 不再 P2 徽章（live，Q7 拍板）');
  ok(drv.text().includes('多集短剧链'), '③ theater 五步链描述上屏（live 口径）');
  ok(drv.text().includes('5 步'), '③ theater 卡步数＝5（registry steps 非空）');
  const theaterBtn = drv.q(attr('data-media-scene-create', 'theater'));
  ok(!!theaterBtn && theaterBtn.props.disabled !== true, '③ theater create 按钮可用（live）');
  ok(!!drv.q(attr('data-media-scene-card-status', 'live')), '③ live 类型卡状态徽章（枚举原值呈现）');
  for (const ty of types) {
    const b = drv.q(attr('data-media-scene-create', ty));
    ok(!!b && b.props.disabled !== true, `③ ${ty} create 按钮可用`);
  }
  // 我的场景入口（计数诚实：缝在场 ⇒ 真数 0，不装）
  const myBtn = drv.q(hasAttr('data-media-scene-my'));
  ok(!!myBtn && textOf(myBtn).includes('0'), '③ 我的场景（0）——计数取真值不编');
  for (const d of inst.reg.disposers) d();
}

// ═══════════════════════════════════════════════════════════════════════════
// ④ 手机形态格数切换（形态锚点＋卡片网格单列＋定妆宫格 4 列→2 列）
// ═══════════════════════════════════════════════════════════════════════════
async function wizardToPortrait(drv, type) {
  // home → create → wizard；user gate 步逐个拍板推进到 portrait（mv）。
  await drv.click(attr('data-media-scene-create', type));
  // song（user gate）⇒ 拍板
  await drv.click(attr('data-media-scene-approve', true));
  // cast（user gate）⇒ 拍板
  await drv.click(attr('data-media-scene-approve', true));
  // 现在应在 portrait（shot gate）
}
{
  // pc 形态：卡片网格两列；mv 走到定妆步 ⇒ 宫格 4 列。
  const inst = await boot();
  const drv = makeDriver(inst, { t, ...inst.createEntry.inject(), modeOverride: 'scene', formFactorOverride: 'pc' });
  await drv.mount();
  await drv.pump();
  ok(drv.q(attr('data-media-form-factor', 'pc')), '④ pc 形态锚点 data-media-form-factor="pc"');
  const cardsGrid = drv.q(hasAttr('data-media-scene-cards'));
  ok(!!cardsGrid && cardsGrid.props.style.gridTemplateColumns === 'repeat(2, minmax(0, 1fr))', '④ pc：类型卡网格两列');
  await wizardToPortrait(drv, 'mv');
  const grid = drv.q(attr('data-media-scene-framegrid', true));
  ok(!!grid && grid.props['data-media-scene-framegrid-cols'] === 4, '④ pc：定妆宫格 4 列');
  const cells = walk(grid).filter((e) => e.props && 'data-media-scene-frame' in e.props);
  ok(cells.length === 4, `④ pc：宫格 4 个 role=frame 单元（实得 ${cells.length}）`);
  for (const d of inst.reg.disposers) d();
}
{
  // phone 形态：卡片网格单列；同一条 mv 链走到定妆步 ⇒ 宫格 2 列。
  const inst = await boot();
  const drv = makeDriver(inst, { t, ...inst.createEntry.inject(), modeOverride: 'scene', formFactorOverride: 'phone' });
  await drv.mount();
  await drv.pump();
  ok(drv.q(attr('data-media-form-factor', 'phone')), '④ phone 形态锚点 data-media-form-factor="phone"');
  const cardsGrid = drv.q(hasAttr('data-media-scene-cards'));
  ok(!!cardsGrid && cardsGrid.props.style.gridTemplateColumns === '1fr', '④ phone：类型卡网格单列');
  await wizardToPortrait(drv, 'mv');
  const grid = drv.q(attr('data-media-scene-framegrid', true));
  ok(!!grid && grid.props['data-media-scene-framegrid-cols'] === 2, '④ phone：定妆宫格 4 列→2 列');
  // 步骤条纵排（W8：横排→纵排）
  const steps = drv.q(hasAttr('data-media-scene-steps'));
  ok(!!steps && steps.props.style.flexDirection === 'column', '④ phone：步骤条纵排');
  for (const d of inst.reg.disposers) d();
}

// ═══════════════════════════════════════════════════════════════════════════
// ⑤ 分镜表 set-data 往返（mock remote＝真状态机）＋ ⑥ 生成指令格式回归锚点
// ═══════════════════════════════════════════════════════════════════════════
{
  const inst = await boot();
  const sendLog = [];
  const drv = makeDriver(inst, {
    t, ...inst.createEntry.inject(),
    send: async (text) => { sendLog.push(text); return { sessionId: 's1', created: false }; },
  });
  await drv.mount();
  await drv.click(attr('data-media-create-mode', 'scene'));
  await drv.pump();
  // 创建 video-free 场景 ⇒ 向导落在 board（user gate）
  await drv.click(attr('data-media-scene-create', 'video-free'));
  ok(!!drv.q(attr('data-media-scene-step', 'board')), '⑤ 创建后向导落在分镜步');
  ok(!!drv.q(attr('data-media-scene-steps', true)), '⑤ 步骤条在场（registry steps 渲染）');
  // 加两行镜
  await drv.click(attr('data-media-scene-board-add', true));
  await drv.click(attr('data-media-scene-board-add', true));
  ok(drv.all((e) => e.props && 'data-media-scene-board-row' in e.props).length === 2,
    '⑤ 加镜两次 ⇒ 两行编辑器');
  // 行0：内容＋时长＋锚点图 ⇒ 派生模式 r2v（1 锚，Q5 默认分支）
  await drv.input(attr('data-media-scene-board-content', 0), { value: '女主缓缓转头，背景城市夜景霓虹' });
  await drv.input(attr('data-media-scene-board-duration', 0), { value: '3' });
  await drv.input(attr('data-media-scene-board-anchor', 0), { value: 'img-1' });
  // 行0：内容＋时长＋锚点图 ⇒ 派生模式 r2v（1 锚；Q5 拍板 2026-12-09T21:4x 默认分支＝r2v，
  // 旧钉「1 锚⇒i2v」被推翻；i2v 转显式选项。带日期披露。）
  ok(!!drv.q(attr('data-media-scene-board-mode', 'r2v')), '⑤ 1 锚 ⇒ 派生模式 r2v 徽章（Q5 默认分支，自动标不手选）');
  // 保存分镜 ⇒ set-data{rows}（一层合并写）
  await drv.click(attr('data-media-scene-board-save', true));
  ok(drv.text().includes('已保存'), '⑤ 保存成功上屏（真缝回执，不装）');
  const sd = inst.calls.setData.at(-1);
  ok(!!sd && Array.isArray(sd.data.rows) && sd.data.rows.length === 2, '⑤ set-data 收到 rows（2 行）');
  ok(sd && sd.data.rows[0].content === '女主缓缓转头，背景城市夜景霓虹' && sd.data.rows[0].durationS === '3'
    && JSON.stringify(sd.data.rows[0].anchors) === JSON.stringify(['img-1']),
    '⑤ set-data rows[0] 与编辑态逐字一致');
  // Host 侧真持久化（真状态机落表）
  const rec = await inst.engine.get(sd.sceneId);
  ok(rec.data.rows[0].content === '女主缓缓转头，背景城市夜景霓虹', '⑤ Host 落表：data.rows[0].content 往返一致');
  // 中断续做往返：回列表 ⇒ 续做 ⇒ 编辑态从 Host 记录恢复（G4：杀 App 反正面）
  await drv.click(attr('data-media-scene-back', true));
  ok(!!drv.q(attr('data-media-scene-list', true)), '⑤ 返回列表视图');
  await drv.click(attr('data-media-scene-continue', sd.sceneId));
  ok(!!drv.q(attr('data-media-scene-step', 'board')), '⑤ 续做回到分镜步');
  const contentInput = drv.q(attr('data-media-scene-board-content', 0));
  ok(!!contentInput && contentInput.props.value === '女主缓缓转头，背景城市夜景霓虹',
    '⑤ 续做恢复：分镜行内容从 Host 记录回来（set-data 往返闭环）');
  // ⑥ 提交分镜（user gate 拍板）⇒ shoot 步 ⇒ 生成指令＝回归锚点格式
  await drv.click(attr('data-media-scene-board-submit', true));
  ok(!!drv.q(attr('data-media-scene-step', 'shoot')), '⑥ 拍板提交 ⇒ 进入开机步');
  await drv.click(attr('data-media-scene-shot-generate', 0));
  ok(sendLog.length === 1, `⑥ 生成指令恰好发出一次（实得 ${sendLog.length}）`);
  const text = sendLog[0] || '';
  const PREFIX = '请调用 media_generate 工具，参数：';
  ok(text.startsWith(PREFIX), '⑥ 指令文本格式＝回归锚点（请调用 media_generate 工具，参数：…）');
  let payload = null;
  try { payload = JSON.parse(text.slice(PREFIX.length)); } catch { /* 下面断言红 */ }
  ok(!!payload && payload.spec && payload.spec.kind === 'video' && payload.spec.prompt === '女主缓缓转头，背景城市夜景霓虹',
    '⑥ payload：kind=video＋分镜行内容注入 prompt');
  ok(!!payload && payload.spec.refAssets && payload.spec.refAssets[0].assetId === 'img-1',
    '⑥ payload：锚点图进 refAssets（i2v 首帧）');
  ok(!!payload && payload.spec.composition && payload.spec.composition.durationS === 3,
    '⑥ payload：时长进 composition.durationS');
  // 挂账 take（add-asset role=take shotLabel=镜号）
  await drv.input(attr('data-media-scene-shot-take', 0), { value: 'vid-1' });
  const aa = inst.calls.addAsset.at(-1);
  ok(!!aa && aa.role === 'take' && aa.shotLabel === '镜1' && aa.assetId === 'vid-1',
    '⑤ 挂账 take：role=take＋shotLabel=镜号＋assetId（Host 记重拍计数）');
  for (const d of inst.reg.disposers) d();
}

console.log(`summary: pass=${pass} fail=${fail}`);
process.exit(fail ? 1 : 0);