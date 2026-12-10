'use strict';
// theater.test.mjs · w17-theater 施工用例（2026-12-09，Q7 用户拍板信号 ⇒ theater P2 占位推翻为 live）
// ────────────────────────────────────────────────────────────────────────────
// 产品形态（lead 任务书拍板）：剧场＝多集短剧链，五步——
//   ① 分集大纲（gate user：data.episodes=[{no, logline}]，拍板后入下步）
//   ② 分集分镜（逐集 board，集为外层迭代器）
//   ③ 单集循环（逐集 shoot，shotLabel 按集分组 E{no}-镜{k}）
//   ④ 分集评审（逐集 review＋L2 保脸评分链注记；锚点跨集继承：第 N 集 adopted 锚点
//      可被第 N+1 集引用＝保脸跨集核心）
//   ⑤ 集链收片（gate user：各集 film 聚合＋集链总览上屏）
// 建模（不新造引擎原语，lead 硬约束）：集迭代＝客户端外层迭代器＋数据建模
//   （data.episodes 顶层键 setData 一层合并＋episodeBoards 按集键 rows＋shotLabel 按集分组）；
//   锚点继承＝role=anchor 挂账记录（shotLabel=E{no} 属集标记）。引擎状态机保持扁平五步。
//
// 覆盖（≥8 case 清单对位）：五步推进（T2 引擎/T8 客户端）· gate 拒（T3）· 集迭代
//   （T4 数据/T9 客户端）· 锚点跨集继承（T5 引擎/T11 客户端）· 收片聚合（T6 引擎/T12 客户端）·
//   steps 非空卡 live（T1 注册表/T7 客户端）。
// 数据缝 mock 用**真宿主模块**（scene-engine.mjs＋scene-surface.mjs＋fake 表）——与
// scene-ui.test.mjs 同范式（不抄第二份状态机语义，Host 改了这里跟着红）。
// 跑法：node dsh-media-core/test/theater.test.mjs（零依赖，纯 Node）。
//
// G3 纪律：每条 case 附注入法（怎么让它红）——无注入法的 case 不验收。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSceneEngine, sceneRegistry } from '../src/core/scene-engine.mjs';
import { createSceneSurface } from '../src/tools/scene-surface.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLIENT_JS = path.join(HERE, '..', 'client.js');
const SRC = fs.readFileSync(CLIENT_JS, 'utf8');

let pass = 0;
let fail = 0;
const ok = (cond, name, detail) => {
  if (cond) { pass++; console.log(`ok   ${name}`); } else { fail++; console.log(`FAIL ${name}${detail ? ` — ${detail}` : ''}`); } };

// ── DICT.zh 提取（与 scene-ui.test.mjs 同一"读盘现算"范式；正则漂＝判据红）──
const mZh = SRC.match(/zh: (\{[\s\S]*?\n      \}),\n    \};/);
if (!mZh) { console.error('FATAL DICT.zh 提取失败（正则漂）'); process.exit(1); }
const DICT_ZH = new Function(`return (${mZh[1]})`)();
const t = (k) => (k in DICT_ZH ? DICT_ZH[k] : k);

// ═══════════════════════════════════════════════════════════════════════════
// 引擎段（真 scene-engine＋fake 表）
// ═══════════════════════════════════════════════════════════════════════════
const fakeTable = () => { const m = new Map(); return { m, get: (k) => Promise.resolve(m.get(k) || null), put: (k, v) => { m.set(k, v); return Promise.resolve(); }, keys: () => Promise.resolve([...m.keys()]) }; };
const mkEngine = () => { const tab = fakeTable(); return { engine: createSceneEngine({ scenesTable: tab }), table: tab }; };

// ── T1 注册表基线：theater steps 非空（五步）＋live；其余三类 steps 逐字漂移锁 ──
// 注入法：sceneRegistry() 里把 theater steps 改回空数组/planned、或改任一步 gate.kind
// ⇒ 本条红；改 video-free/mv/music 的 steps ⇒ 漂移锁红。
{
  const reg = sceneRegistry();
  const th = reg.find((r) => r.type === 'theater');
  ok(!!th && th.status === 'live', 'T1 theater status=live（Q7 拍板 ⇒ P2 占位推翻）');
  ok(!!th && Array.isArray(th.steps) && th.steps.length === 5, `T1 theater steps 非空＝5 步（实得 ${th && th.steps && th.steps.length}）`);
  ok(!!th && th.steps.map((s) => s.id).join(',') === 'outline,board,shoot,review,film',
    'T1 五步 id 序＝outline,board,shoot,review,film（分集大纲→分集分镜→单集循环→分集评审→集链收片）');
  ok(!!th && th.steps.map((s) => s.gate && s.gate.kind).join(',') === 'user,user,shot,user,user',
    'T1 gate 口径＝user,user,shot,user,user（outline/board/review/film 拍板权在人；shoot 逐镜门禁）');
  // 漂移锁：其余三类注册逐字不动（theater 改造不外溢）。
  const ids = (ty) => { const r = reg.find((x) => x.type === ty); return r && r.steps.map((s) => s.id).join(','); };
  ok(ids('video-free') === 'board,shoot,review', 'T1 漂移锁：video-free steps 逐字不动');
  ok(ids('mv') === 'song,cast,portrait,script,board,shoot,film', 'T1 漂移锁：mv steps 逐字不动');
  ok(ids('music') === 'intent,style,lyrics,generate,verify,master', 'T1 漂移锁：music steps 逐字不动');
  ok(reg.length === 4, 'T1 注册表仍四场景（不增类型）');
}

// ── T2 五步推进（引擎）：outline/board/review/film=user gate 拍板、shoot=shot 直推 ⇒ completed ──
// 注入法：advance 不递增 stepIndex、或步走完不设 completed、或 shot gate 也拒无 decision
// ⇒ 本条红。
{
  const { engine } = mkEngine();
  const rec = await engine.create({ type: 'theater', title: '短剧链' });
  ok(rec.steps.length === 5 && rec.stepIndex === 0 && rec.status === 'active', 'T2 create：五步链落表、步 0 active');
  await engine.advance(rec.sceneId, { decision: 'approved' });                 // outline user
  ok((await engine.get(rec.sceneId)).stepIndex === 1, 'T2 outline 拍板 ⇒ 步 1（分集分镜）');
  await engine.advance(rec.sceneId, { decision: 'approved' });                 // board user
  ok((await engine.get(rec.sceneId)).stepIndex === 2, 'T2 board 拍板 ⇒ 步 2（单集循环）');
  await engine.advance(rec.sceneId, {});                                        // shoot shot gate（无 decision ⇒ auto 痕迹）
  const afterShoot = await engine.get(rec.sceneId);
  ok(afterShoot.stepIndex === 3 && afterShoot.gates.at(-1).decision === 'auto', 'T2 shoot（shot gate）直推 ⇒ 步 3＋auto 拍板痕迹');
  await engine.advance(rec.sceneId, { decision: 'approved' });                 // review user
  await engine.advance(rec.sceneId, { decision: 'approved' });                 // film user
  const done = await engine.get(rec.sceneId);
  ok(done.status === 'completed' && done.stepIndex === 5 && done.gates.length === 5,
    'T2 五步走完 ⇒ completed（stepIndex=5、拍板痕迹 5 条）', JSON.stringify({ s: done.status, i: done.stepIndex, g: done.gates.length }));
}

// ── T3 gate 拒（引擎）：user gate 非 approved 直推被拒；拒后不推进 ──
// 注入法：advance 里删掉 user gate 的 decision 校验（或 GATE_PENDING 改放行）⇒ 本条红。
{
  const { engine } = mkEngine();
  const rec = await engine.create({ type: 'theater', title: 'gate 拒' });
  const e1 = await engine.advance(rec.sceneId, { decision: 'suggested' }).catch((e) => e.code);
  ok(e1 === 'GATE_PENDING', `T3 outline user gate 代推被拒 GATE_PENDING（got=${e1}）`);
  const e2 = await engine.advance(rec.sceneId, {}).catch((e) => e.code);
  ok(e2 === 'GATE_PENDING', `T3 outline user gate 无 decision 直推被拒（got=${e2}）`);
  ok((await engine.get(rec.sceneId)).stepIndex === 0, 'T3 拒后不推进（stepIndex 仍 0——拍板权在人的硬边界）');
  // 推到 film（步 4）再验收片 gate：outline/board 拍板、shoot 直推、review 拍板。
  await engine.advance(rec.sceneId, { decision: 'approved' });
  await engine.advance(rec.sceneId, { decision: 'approved' });
  await engine.advance(rec.sceneId, {});
  await engine.advance(rec.sceneId, { decision: 'approved' });
  const e3 = await engine.advance(rec.sceneId, { decision: 'suggested' }).catch((e) => e.code);
  ok(e3 === 'GATE_PENDING', `T3 film（集链收片）user gate 代推被拒（got=${e3}）`);
  const e4 = await engine.advance(rec.sceneId, { note: '只留话不拍板' }).catch((e) => e.code);
  ok(e4 === 'GATE_PENDING', `T3 film gate 只 note 不拍板仍拒（got=${e4}）`);
}

// ── T4 集迭代数据（引擎）：data.episodes 顶层键＋episodeBoards 一层合并不互踩 ──
// 注入法：setData 改整体替换（一层合并变赋值）⇒ episodes/episodeBoards 互踩红；
// setData 拒顶层数组键 ⇒ 红。
{
  const { engine } = mkEngine();
  const rec = await engine.create({ type: 'theater', title: '集迭代' });
  await engine.setData(rec.sceneId, { episodes: [{ no: 1, logline: '女主进城' }, { no: 2, logline: '女主破局' }] });
  let d = (await engine.get(rec.sceneId)).data;
  ok(JSON.stringify(d.episodes) === JSON.stringify([{ no: 1, logline: '女主进城' }, { no: 2, logline: '女主破局' }]),
    'T4 data.episodes 顶层键逐字往返（[{no, logline}]）');
  await engine.setData(rec.sceneId, { episodeBoards: { '1': [{ content: 'E1镜A', durationS: '3', anchors: [] }], '2': [] } });
  d = (await engine.get(rec.sceneId)).data;
  ok(Array.isArray(d.episodes) && d.episodes.length === 2 && d.episodeBoards['1'].length === 1 && Array.isArray(d.episodeBoards['2']) && d.episodeBoards['2'].length === 0,
    'T4 episodeBoards 按集键写 ⇒ episodes 不被踩（一层合并）');
  await engine.setData(rec.sceneId, { episodes: [{ no: 1, logline: '女主进城 v2' }, { no: 2, logline: '女主破局' }] });
  d = (await engine.get(rec.sceneId)).data;
  ok(d.episodes[0].logline === '女主进城 v2' && d.episodeBoards['1'].length === 1,
    'T4 反向：改 episodes ⇒ episodeBoards 不被踩（双向一层合并）');
}

// ── T5 锚点跨集继承（引擎）：take 按集分组计数＋anchor 属集标记＋E2 引用 E1 锚点 ──
// 注入法：addAsset 丢 shotLabel、或 reshoots 不按 shotLabel 键控（集分组失效）⇒ 本条红。
{
  const { engine } = mkEngine();
  const rec = await engine.create({ type: 'theater', title: '锚点继承' });
  await engine.setData(rec.sceneId, { episodes: [{ no: 1, logline: 'a' }, { no: 2, logline: 'b' }] });
  // E1 开机：同镜两次 take 挂账 ⇒ reshoots 按 E1-镜1 键分组计数（system 补拍计）。
  await engine.addAsset(rec.sceneId, 'vid-1', { role: 'take', shotLabel: 'E1-镜1' });
  await engine.addAsset(rec.sceneId, 'vid-1', { role: 'take', shotLabel: 'E1-镜1', origin: 'system' });
  let r2 = await engine.get(rec.sceneId);
  ok(r2.reshoots['E1-镜1'] === 2, `T5 take shotLabel 按集分组计数 reshoots['E1-镜1']=2（got=${r2.reshoots['E1-镜1']}）`);
  // E1 评审：固化锚点（role=anchor＋shotLabel=E{no} 属集标记）——跨集继承载体。
  await engine.addAsset(rec.sceneId, 'img-1', { role: 'anchor', shotLabel: 'E1' });
  r2 = await engine.get(rec.sceneId);
  const anchorRec = r2.assets.find((a) => a.role === 'anchor');
  ok(!!anchorRec && anchorRec.shotLabel === 'E1' && anchorRec.assetId === 'img-1',
    'T5 E1 adopted 锚点落账（role=anchor＋shotLabel=E1 属集标记）');
  // E2 分镜引用 E1 锚点（viewRefs 继承在数据层合法：一层合并写集分镜，锚点照引）。
  await engine.setData(rec.sceneId, { episodeBoards: { '2': [{ content: 'E2镜A', durationS: '', anchors: ['img-1'] }] } });
  r2 = await engine.get(rec.sceneId);
  ok(r2.data.episodeBoards['2'][0].anchors[0] === 'img-1' && r2.data.episodes.length === 2,
    'T5 E2 分镜引用 E1 锚点 assetId（保脸跨集：数据层引用成立）');
  // 停摆误判锁：reshoots=2 ≤ maxReshoots(3) ⇒ 仍 active（集分组计数不混判停摆）。
  await engine.stallCheck();
  ok((await engine.get(rec.sceneId)).status === 'active', 'T5 停摆锁：reshoots 2≤3 ⇒ 不误判 stalled');
}

// ── T6 收片聚合（引擎）：film 按集 shotLabel 聚合；E{n}- 前缀与 E{n} 精确键不互染 ──
// 注入法：add-asset 丢 shotLabel、或聚合键把 'E1-镜1' 误并进 'E1' ⇒ 本条红。
{
  const { engine } = mkEngine();
  const rec = await engine.create({ type: 'theater', title: '收片聚合' });
  await engine.addAsset(rec.sceneId, 'vid-1', { role: 'take', shotLabel: 'E1-镜1' });
  await engine.addAsset(rec.sceneId, 'vid-2', { role: 'film', shotLabel: 'E1' });
  await engine.addAsset(rec.sceneId, 'vid-3', { role: 'film', shotLabel: 'E2' });
  const r2 = await engine.get(rec.sceneId);
  const filmsOf = (ep) => r2.assets.filter((a) => a.role === 'film' && a.shotLabel === `E${ep}`).length;
  ok(filmsOf(1) === 1 && filmsOf(2) === 1, 'T6 film 按集聚合：E1=1、E2=1（shotLabel=E{n} 精确键）');
  ok(r2.assets.filter((a) => a.role === 'take' && String(a.shotLabel || '').startsWith('E1-')).length === 1,
    'T6 take E1- 前缀分组不混入 film 精确键（E{n}-镜{k} 与 E{n} 不互染）');
}

// ═══════════════════════════════════════════════════════════════════════════
// 客户端段（真状态机 mock＋工作 hooks mini 渲染器——scene-ui.test.mjs 同范式）
// ═══════════════════════════════════════════════════════════════════════════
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
    useCallback(fn) { return fn; },
  };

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

// ── mock 资产库（真形状：items 带 mime/kind/role/objectUrl；与 scene-ui.test.mjs 同源）──
const MOCK_IMAGES = [
  { assetId: 'img-1', mime: 'image/png', kind: 'image', role: null, scene: null, objectUrl: '/media/objects/img-1' },
  { assetId: 'img-2', mime: 'image/jpeg', kind: 'image', role: null, scene: null, objectUrl: '/media/objects/img-2' },
];
const MOCK_VIDEO = { assetId: 'vid-1', mime: 'video/mp4', kind: 'video', role: null, scene: null, objectUrl: null };
const MOCK_ITEMS = [...MOCK_IMAGES, MOCK_VIDEO];

const settle = async (rounds = 12) => {
  for (let i = 0; i < rounds; i++) await new Promise((r) => setTimeout(r, 0));
};

/** 起一个完整实例：client.js factory＋工作 hooks React＋模拟 ctx＋真状态机 mock（typert 包装保真）。 */
async function boot() {
  const harness = makeHarness();
  const fakeWindow = { __ModuleLoader__: { load(desc) { fakeWindow.__desc = desc; } } };
  new Function('window', SRC)(fakeWindow);
  const mod = fakeWindow.__desc.factory((id) => {
    if (id === 'react') return harness.React;
    throw new Error(`factory require 了浏览器模块表之外的包：${id}`);
  });

  const m = new Map();
  const table = {
    get: (k) => Promise.resolve(m.get(k) || null),
    put: (k, v) => { m.set(k, v); return Promise.resolve(); },
    keys: () => Promise.resolve([...m.keys()]),
  };
  const engine = createSceneEngine({ scenesTable: table });
  const surface = createSceneSurface({ engine });
  const calls = { setData: [], addAsset: [], send: [] };
  // 通道保真：浏览器 remote.media 是 typert 命名空间服务，方法返回 {ok:true, value} 包装。
  const wrap = (v) => ({ ok: true, value: v });
  const remoteMedia = {
    async scene(args) {
      const out = await surface.scene(args);
      if (args.action === 'set-data') calls.setData.push({ sceneId: args.sceneId, data: JSON.parse(JSON.stringify(args.data)) });
      if (args.action === 'add-asset') calls.addAsset.push({ sceneId: args.sceneId, assetId: args.assetId, role: args.role, shotLabel: args.shotLabel });
      return wrap(out);
    },
    async asset(args) {
      if (args.action === 'list') {
        let items = MOCK_ITEMS;
        if (args.kind) items = MOCK_ITEMS.filter((it) => it.kind === args.kind);
        return wrap({ tool: 'media_asset', action: 'list', ok: true, assetIds: items.map((i) => i.assetId), total: items.length, items });
      }
      return wrap(null);
    },
    async config() { return wrap({ kinds: ['image', 'video'], capabilities: [], models: [] }); },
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
    inject(deps, cb) { cb({ remote }); },
  };
  mod.apply(ctx);
  await settle();
  const createEntry = reg.toolviews.find((r) => r.name === 'sidebar.right.pane.tab' && r.key === 'create');
  if (!createEntry) throw new Error('create 页签 body 未注册');
  return { harness, reg, engine, calls, createEntry, table: m };
}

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

// ── theater 链驱动助手（客户端段共用）：home→create→outline→board→shoot→review ──
async function driveOutline(drv) {
  await drv.click(attr('data-media-scene-create', 'theater'));
  await drv.click(attr('data-media-theater-outline-add', true));
  await drv.click(attr('data-media-theater-outline-add', true));
  await drv.input(attr('data-media-theater-outline-logline', 0), { value: '女主进城' });
  await drv.input(attr('data-media-theater-outline-logline', 1), { value: '女主破局' });
  await drv.click(attr('data-media-theater-outline-save', true));
  await drv.click(attr('data-media-theater-outline-approve', true));
}
async function driveBoard(drv) {
  // E1 一行＋E2 一行（各自保存：saveAll 整 map 上 Host）⇒ 回 E1 收束光标 ⇒ 提交集链分镜。
  await drv.click(attr('data-media-theater-board-add', true));
  await drv.input(attr('data-media-theater-board-content', 0), { value: 'E1镜A' });
  await drv.click(attr('data-media-theater-board-save', true));
  await drv.click(attr('data-media-theater-episode-chip', 1));
  await drv.click(attr('data-media-theater-board-add', true));
  await drv.input(attr('data-media-theater-board-content', 0), { value: 'E2镜A' });
  await drv.click(attr('data-media-theater-board-save', true));
  await drv.click(attr('data-media-theater-episode-chip', 0));   // 回 E1 收束（submit 后 shoot 从 E1 起）
  await drv.click(attr('data-media-theater-board-submit', true));
}
async function driveShoot(drv) {
  // E1/E2 各挂账一条 take（shotLabel 按集分组；光标 E1 起——driveBoard 收束）⇒ 回 E1 ⇒ 底部推进（gate shot）。
  await drv.input(attr('data-media-theater-shot-take', 0), { value: 'vid-1' });
  await drv.click(attr('data-media-theater-episode-chip', 1));
  await drv.input(attr('data-media-theater-shot-take', 0), { value: 'vid-1' });
  await drv.click(attr('data-media-theater-episode-chip', 0));   // 回 E1 收束（review 从 E1 起）
  await drv.click(attr('data-media-scene-advance', true));
}
async function theaterSceneId(inst) {
  const recs = await inst.engine.list();
  return recs.length === 1 ? recs[0].sceneId : null;
}

// ── T7 steps 非空 ⇒ 卡 live（客户端 home）：无 P2 徽章＋create 可用＋五步计数＋链描述 ──
// 注入法：registry theater 改回 planned/steps 空（client planned 分支命中）⇒ P2 徽章回归
// ⇒ 本条红；改卡描述 DICT ⇒ 描述断言红。
{
  const inst = await boot();
  const drv = makeDriver(inst, { t, ...inst.createEntry.inject(), modeOverride: 'scene' });
  await drv.mount();
  await drv.pump();
  const card = drv.q(attr('data-media-scene-card', 'theater'));
  ok(!!card, 'T7 theater 类型卡在场');
  ok(!drv.q(attr('data-media-scene-p2', 'theater')), 'T7 theater 无 P2 徽章（steps 非空 ⇒ planned 分支不命中）');
  const statusBadge = card ? walk(card).find((e) => e.props && e.props['data-media-scene-card-status'] === 'live') : null;
  ok(!!statusBadge, 'T7 theater 卡状态徽章＝live（枚举原值呈现）');
  const btn = drv.q(attr('data-media-scene-create', 'theater'));
  ok(!!btn && btn.props.disabled !== true, 'T7 theater create 按钮可用（live）');
  ok(textOf(card).includes('5 步'), 'T7 theater 卡步数＝5（registry steps 非空 ⇒ 计数真值）');
  ok(drv.text().includes('多集短剧链'), 'T7 卡描述＝五步链口径（DICT sceneCardDescTheater）');
  for (const d of inst.reg.disposers) d();
}

// ── T8 五步推进（客户端）：create 落大纲步＋步骤条 5 chip＋空大纲拍板禁用＋
//    大纲保存 set-data 往返＋拍板 ⇒ board 步 ──
// 注入法：outline 步路由/gate 判据坏（拍板不推进）⇒ board 体缺席红；空大纲拍板不禁用
// ⇒ 禁用断言红；set-data 键名漂（episodes 改拼写）⇒ 往返断言红。
{
  const inst = await boot();
  const drv = makeDriver(inst, { t, ...inst.createEntry.inject(), modeOverride: 'scene' });
  await drv.mount();
  await drv.click(attr('data-media-scene-create', 'theater'));
  ok(!!drv.q(attr('data-media-theater-outline', true)), 'T8 create theater ⇒ 向导落分集大纲步');
  ok(drv.all(hasAttr('data-media-scene-step-chip')).length === 5, 'T8 步骤条＝5 chip（registry steps 渲染）');
  ok(!!drv.q(attr('data-media-theater-outline-empty', true)), 'T8 空大纲空态明说（不编数据）');
  const approveEmpty = drv.q(attr('data-media-theater-outline-approve', true));
  ok(!!approveEmpty && approveEmpty.props.disabled === true, 'T8 空大纲 ⇒ 拍板键禁用（不拿空链冒充拍板过）');
  await drv.click(attr('data-media-theater-outline-add', true));
  await drv.click(attr('data-media-theater-outline-add', true));
  await drv.input(attr('data-media-theater-outline-logline', 0), { value: '女主进城' });
  await drv.input(attr('data-media-theater-outline-logline', 1), { value: '女主破局' });
  const approveFull = drv.q(attr('data-media-theater-outline-approve', true));
  ok(!!approveFull && approveFull.props.disabled !== true, 'T8 有集 ⇒ 拍板键可用（拍板权在人）');
  await drv.click(attr('data-media-theater-outline-save', true));
  const sd = inst.calls.setData.at(-1);
  ok(!!sd && JSON.stringify(sd.data.episodes) === JSON.stringify([{ no: 1, logline: '女主进城' }, { no: 2, logline: '女主破局' }]),
    'T8 保存大纲 ⇒ set-data{episodes:[{no,logline}]}（no 位置定）');
  const sceneId = await theaterSceneId(inst);
  const rec = sceneId ? await inst.engine.get(sceneId) : null;
  ok(!!rec && rec.data.episodes.length === 2 && rec.data.episodes[0].logline === '女主进城', 'T8 Host 落表：data.episodes 往返一致');
  await drv.click(attr('data-media-theater-outline-approve', true));
  ok(!!drv.q(attr('data-media-theater-board', true)), 'T8 大纲拍板 ⇒ 分集分镜步（user gate 推进）');
  const rec2 = sceneId ? await inst.engine.get(sceneId) : null;
  ok(!!rec2 && rec2.stepIndex === 1 && rec2.gates[0].decision === 'approved', 'T8 引擎侧：stepIndex=1＋拍板痕迹 approved');
  for (const d of inst.reg.disposers) d();
}

// ── T9 集迭代（客户端 board）：集光标条 2 chip＋集间 rows 隔离＋按集保存往返＋切回恢复 ──
// 注入法：集光标不隔离 rows（各集共享一份）⇒ 隔离断言红；episodeBoards 键漂（数字键/
// 无键）⇒ 保存往返红；切集不重读 Host/本地态 ⇒ 恢复断言红。
{
  const inst = await boot();
  const drv = makeDriver(inst, { t, ...inst.createEntry.inject(), modeOverride: 'scene' });
  await drv.mount();
  await driveOutline(drv);
  ok(drv.all(hasAttr('data-media-theater-episode-chip')).length === 2, 'T9 集光标条＝2 chip（data.episodes 两集）');
  ok(!!drv.q(attr('data-media-theater-board-ep', 1)), 'T9 board 落 E1（集光标 0 ⇒ no=1）');
  // E1：两行分镜。
  await drv.click(attr('data-media-theater-board-add', true));
  await drv.click(attr('data-media-theater-board-add', true));
  await drv.input(attr('data-media-theater-board-content', 0), { value: 'E1镜0内容' });
  await drv.input(attr('data-media-theater-board-content', 1), { value: 'E1镜1内容' });
  // 切 E2：rows 隔离（空态，不带 E1 的行）。
  await drv.click(attr('data-media-theater-episode-chip', 1));
  ok(drv.all((e) => e.props && 'data-media-theater-board-row' in e.props).length === 0, 'T9 切 E2 ⇒ rows 隔离（E1 的行不带入）');
  ok(!!drv.q(attr('data-media-theater-board-ep', 2)), 'T9 board 落 E2（集光标 1 ⇒ no=2）');
  await drv.click(attr('data-media-theater-board-add', true));
  await drv.input(attr('data-media-theater-board-content', 0), { value: 'E2镜0内容' });
  await drv.click(attr('data-media-theater-board-save', true));
  const sd = inst.calls.setData.at(-1);
  ok(!!sd && sd.data.episodeBoards && sd.data.episodeBoards['1'].length === 2 && sd.data.episodeBoards['2'].length === 1,
    'T9 保存 ⇒ episodeBoards {"1":2行,"2":1行}（按集键整 map 一层合并）');
  const sceneId = await theaterSceneId(inst);
  const rec = sceneId ? await inst.engine.get(sceneId) : null;
  ok(!!rec && rec.data.episodeBoards['1'].length === 2 && rec.data.episodeBoards['2'][0].content === 'E2镜0内容'
    && rec.data.episodes.length === 2, 'T9 Host 落表：episodeBoards 按集往返＋episodes 不被踩');
  // 切回 E1：编辑态恢复。
  await drv.click(attr('data-media-theater-episode-chip', 0));
  const rows1 = drv.all((e) => e.props && 'data-media-theater-board-row' in e.props);
  ok(rows1.length === 2, 'T9 切回 E1 ⇒ 两行回归');
  const c0 = drv.q(attr('data-media-theater-board-content', 0));
  ok(!!c0 && c0.props.value === 'E1镜0内容', 'T9 切回 E1 ⇒ 行内容从编辑态/Host 恢复');
  for (const d of inst.reg.disposers) d();
}

// ── T10 单集循环（客户端 shoot）：生成指令回归锚点格式＋take shotLabel 按集分组 ──
// 注入法：shotLabel 拼法漂（丢 E{no} 前缀或镜号）⇒ 分组断言红；生成文本格式漂
// ⇒ 回归锚点断言红（buildSceneInstruction 逐字）。
{
  const inst = await boot();
  const sendLog = [];
  const drv = makeDriver(inst, {
    t, ...inst.createEntry.inject(), modeOverride: 'scene',
    send: async (text) => { sendLog.push(text); return { sessionId: 's1', created: false }; },
  });
  await drv.mount();
  await driveOutline(drv);
  await driveBoard(drv);
  ok(!!drv.q(attr('data-media-theater-shoot', true)), 'T10 board 拍板 ⇒ 单集循环步');
  ok(!!drv.q(attr('data-media-theater-shot-row', 0)), 'T10 shoot 落 E1 rows（集光标 0）');
  // E1 镜1 生成指令。
  await drv.click(attr('data-media-theater-shot-generate', 0));
  ok(sendLog.length === 1, `T10 生成指令恰好发出一次（实得 ${sendLog.length}）`);
  const PREFIX = '请调用 media_generate 工具，参数：';
  const text = sendLog[0] || '';
  ok(text.startsWith(PREFIX), 'T10 指令文本格式＝回归锚点（请调用 media_generate 工具，参数：…）');
  let payload = null;
  try { payload = JSON.parse(text.slice(PREFIX.length)); } catch { /* 下面断言红 */ }
  ok(!!payload && payload.spec && payload.spec.kind === 'video' && payload.spec.prompt === 'E1镜A',
    'T10 payload：E1 分镜行内容注入 prompt');
  // E1 take 挂账 ⇒ shotLabel=E1-镜1。
  await drv.input(attr('data-media-theater-shot-take', 0), { value: 'vid-1' });
  let aa = inst.calls.addAsset.at(-1);
  ok(!!aa && aa.role === 'take' && aa.shotLabel === 'E1-镜1' && aa.assetId === 'vid-1',
    `T10 E1 take 挂账 shotLabel=E1-镜1（按集分组，got=${aa && aa.shotLabel}）`);
  // 切 E2：rows 隔离＋take shotLabel=E2-镜1。
  await drv.click(attr('data-media-theater-episode-chip', 1));
  await drv.input(attr('data-media-theater-shot-take', 0), { value: 'vid-1' });
  aa = inst.calls.addAsset.at(-1);
  ok(!!aa && aa.role === 'take' && aa.shotLabel === 'E2-镜1', `T10 E2 take 挂账 shotLabel=E2-镜1（got=${aa && aa.shotLabel}）`);
  // Host 侧 reshoots 按集分组计数。
  const sceneId = await theaterSceneId(inst);
  const rec = sceneId ? await inst.engine.get(sceneId) : null;
  ok(!!rec && rec.reshoots['E1-镜1'] === 1 && rec.reshoots['E2-镜1'] === 1,
    'T10 Host reshoots 按集分组：E1-镜1=1、E2-镜1=1（集分组计数成立）');
  for (const d of inst.reg.disposers) d();
}

// ── T11 分集评审（客户端 review）：take 清单＋L2 成本注记＋固化锚点（E1）＋
//     跨集继承展示（E2 viewRefs 基线列 E1 锚点）——保脸跨集核心。 ──
// 注入法：adopt 丢 shotLabel 属集标记 ⇒ 继承展示断言红；E2 评审体不列继承锚点 ⇒ 红；
// L2 注记文案丢 ⇒ 成本注记断言红（identity-gate 计费诚信同构）。
{
  const inst = await boot();
  const drv = makeDriver(inst, { t, ...inst.createEntry.inject(), modeOverride: 'scene' });
  await drv.mount();
  await driveOutline(drv);
  await driveBoard(drv);
  await driveShoot(drv);
  ok(!!drv.q(attr('data-media-theater-review', true)), 'T11 shoot 推进 ⇒ 分集评审步（gate shot 底部推进）');
  ok(drv.all(hasAttr('data-media-theater-review-take')).length === 1, 'T11 E1 评审：本集 take 清单在场（E1-镜1 恰一条）');
  ok(drv.text().includes('消耗会话配额'), 'T11 L2 保脸评分链成本注记上屏（不免费——计费诚信）');
  // E1 固化锚点（role=anchor＋shotLabel=E1）。
  await drv.click(attr('data-media-theater-review-adopt', 0));
  const aa = inst.calls.addAsset.at(-1);
  ok(!!aa && aa.role === 'anchor' && aa.shotLabel === 'E1' && aa.assetId === 'vid-1',
    `T11 E1 take 固化为锚点（role=anchor＋shotLabel=E1 属集标记，got=${aa && aa.role}/${aa && aa.shotLabel}）`);
  // 切 E2：继承展示列 E1 锚点（viewRefs 基线＝跨集保脸核心）；本集 take 清单独立。
  await drv.click(attr('data-media-theater-episode-chip', 1));
  const inh = drv.q(attr('data-media-theater-review-inherited', true));
  ok(!!inh && textOf(inh).includes('(E1)'), 'T11 E2 评审：跨集锚点（viewRefs 基线）列 E1 属集标记——锚点继承上屏');
  ok(drv.all(hasAttr('data-media-theater-review-take')).length === 1, 'T11 E2 评审：本集 take 清单独立（E2-镜1 恰一条）');
  for (const d of inst.reg.disposers) d();
}

// ── T12 集链收片（客户端 film）：总览上屏＋每集计数（Host 真相）＋film 挂账聚合＋
//     拍板 ⇒ completed。 ──
// 注入法：film 挂账丢 shotLabel=E{no} ⇒ 聚合断言红；总览计数拿本地态冒充 Host ⇒
// 计数断言红；收片 gate 不判 completed ⇒ 终态断言红。
{
  const inst = await boot();
  const drv = makeDriver(inst, { t, ...inst.createEntry.inject(), modeOverride: 'scene' });
  await drv.mount();
  await driveOutline(drv);
  await driveBoard(drv);
  await driveShoot(drv);
  // E1 固化锚点（供总览计数）→ 评审拍板 ⇒ 收片步。
  await drv.click(attr('data-media-theater-review-adopt', 0));
  await drv.click(attr('data-media-theater-review-pass', true));
  ok(!!drv.q(attr('data-media-theater-film', true)), 'T12 评审拍板 ⇒ 集链收片步');
  ok(!!drv.q(attr('data-media-theater-chain-overview', true)), 'T12 集链总览上屏');
  ok(drv.all(hasAttr('data-media-theater-film-episode')).length === 2, 'T12 总览＝2 集块（data.episodes 驱动）');
  const stats1 = drv.q(attr('data-media-theater-chain-stats', 1));
  ok(!!stats1 && textOf(stats1) === '分镜 1 行 · take 1 · 锚点 1 · 成片 0',
    `T12 E1 计数＝Host 真相（分镜1/take1/锚点1/成片0，got=${stats1 ? textOf(stats1) : '缺席'}）`);
  ok(!!drv.q(attr('data-media-theater-film-none', 1)), 'T12 E1 尚无成片 ⇒ 明说（不拿 take 冒充 film）');
  // E2 挂账 film ⇒ 聚合＋计数翻面。
  await drv.input(attr('data-media-theater-film-select', 2), { value: 'vid-1' });
  const aa = inst.calls.addAsset.at(-1);
  ok(!!aa && aa.role === 'film' && aa.shotLabel === 'E2' && aa.assetId === 'vid-1',
    `T12 E2 film 挂账（role=film＋shotLabel=E2，got=${aa && aa.role}/${aa && aa.shotLabel}）`);
  await drv.pump();
  const stats2 = drv.q(attr('data-media-theater-chain-stats', 2));
  ok(!!stats2 && textOf(stats2) === '分镜 1 行 · take 1 · 锚点 0 · 成片 1',
    `T12 E2 计数翻面（成片 0→1，got=${stats2 ? textOf(stats2) : '缺席'}）`);
  // 拍板收片 ⇒ completed（引擎终态＝真相）。
  await drv.click(attr('data-media-theater-film-approve', true));
  const sceneId = await theaterSceneId(inst);
  const rec = sceneId ? await inst.engine.get(sceneId) : null;
  ok(!!rec && rec.status === 'completed' && rec.stepIndex === 5, 'T12 收片拍板 ⇒ completed（stepIndex=5）');
  ok(drv.text().includes('场景已完成'), 'T12 完成态上屏（sceneCompletedNote）');
  for (const d of inst.reg.disposers) d();
}

console.log(`summary: pass=${pass} fail=${fail}`);
process.exit(fail ? 1 : 0);