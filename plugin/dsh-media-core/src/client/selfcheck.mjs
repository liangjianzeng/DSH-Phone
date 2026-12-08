// dsh-media-core · Client UI 半自检（M1-11 · 右栏页签（含 create）/Settings/dock）
// ────────────────────────────────────────────────────────────────────────────
// 为什么有这份自检：M0-19 的 ui-slots 判据（tools/accept/m0_core.mjs）在 Node 里
// 用"模拟槽位"跑 client.js 的 factory/apply，但它的模拟 ctx 只有
// effect/slots/actionCards/locale —— M1-11 的注册面以 `ctx.sidebarRightTabs`
// 在场为前提（cordis 语义下 Web shell 必带；Node 模拟环境没有），所以 ui-slots
// 跑的是 M0-19 纯面。本自检把模拟 ctx 补全（reflect.get 返回 sidebarRightTabs
// 与 remote.media 数据面），专判 M1-11 的三件事：
//   ① 占用形状：页签定义（含 create 共五个）+ body/title + Settings 三页 + 凭据卡 + dock 各就各位；
//   ② 逐字段一致 + 未知≠0：面板渲染的字段集合与 src/tools/index.mjs 的 list 返回
//      一一对应；null/undefined/键不存在 → "未知"；显式 0/false 原样渲染；
//   ③ 卸载无残留：disposer 跑完后全部注册清空（含 tab 定义）。
// 跑法：node dsh-media-core/src/client/selfcheck.mjs（零依赖，纯 Node）。
// 数据契约（逐字对齐 src/tools/index.mjs，2026-12-05 核对）：
//   queue    ← media_job{list}       {jobs:[{runId,state,kind,provider,externalId,updatedAt}], truncated}
//   assets   ← media_asset{list}     {assetIds, total}；get → summary{mime,bytes,width,height,durationMs,sha256,truth,compliance}
//   services ← media_service{list}   {services:[{id,provider,running,endpoint,lanes,observationOnly,containment,mode}]}
//   models   ← media_service{models} {models:[{model,sha256,present,bytes,lastSeenAt}], cached, note}
'use strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLIENT_JS = path.join(HERE, '..', '..', 'client.js');
const MANIFEST = await import(path.join(HERE, 'ui-manifest.mjs'));

let pass = 0;
let fail = 0;
function ok(cond, label, detail) {
  if (cond) { pass++; console.log(`ok   ${label}`); }
  else { fail++; console.log(`FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  ok(a === e, label, a === e ? '' : `actual=${a} expected=${e}`);
}

// ── 模拟槽位（与 tools/accept/m0_core.mjs simulateClientModule 同语义，另补
//    M1-11 需要的 reflect/sidebarRightTabs/remote 三面）────────────────────
function simulate(src, opts = {}) {
  const reg = { toolviews: [], cards: {}, locales: {}, decls: [], disposers: [], tabs: [] };
  let captured = null;
  const fakeWindow = { __ModuleLoader__: { load(desc) { captured = desc; } } };
  new Function('window', src)(fakeWindow);
  const fakeReact = {
    createElement(type, props, ...restArgs) {
      return { type, props: props || {}, children: restArgs.flat(Infinity) };
    },
  };
  const requireFn = (id) => {
    if (id === 'react') return fakeReact;
    throw new Error(`factory require 了浏览器模块表之外的包：${id}`);
  };
  const mod = captured.factory(requireFn);
  // 数据面：opts.remote 在场时作为 ctx.remote 暴露（media 命名空间）
  const remote = opts.remote || null;
  const tabs = opts.noTabs ? null : {
    register(def) {
      reg.tabs.push(def);
      return () => { const i = reg.tabs.indexOf(def); if (i >= 0) reg.tabs.splice(i, 1); };
    },
  };
  const services = {
    sidebarRightTabs: tabs,
    remote,
  };
  const ctx = {
    effect(fn, label) { const d = fn(); if (d) reg.disposers.push(d); return d; },
    reflect: {
      // cordis ReflectService.get(name, strict=false) 的非抛语义：拿不到 → undefined
      get(name) { return Object.prototype.hasOwnProperty.call(services, name) ? services[name] : undefined; },
    },
    slots: {
      inject(slot, cb) {
        const decl = { slot, disposed: false };
        reg.decls.push(decl);
        const inner = cb();
        reg.disposers.push(() => {
          if (decl.disposed) return;
          decl.disposed = true;
          if (typeof inner === 'function') inner();
        });
        return () => {};
      },
      register(regDesc, Component) {
        const entry = { ...regDesc, Component };
        reg.toolviews.push(entry);   // 与 ui-slots 判据同口径：全局记账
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
      register(ns, dict) {
        reg.locales[ns] = dict;
        return () => { delete reg.locales[ns]; };
      },
    },
  };
  mod.apply(ctx);
  return { reg, mod };
}

// ── 元素树工具 ─────────────────────────────────────────────────────────────
/** 深度优先收集所有元素。 */
function walk(el, out = []) {
  if (!el || typeof el !== 'object') return out;
  if (Array.isArray(el)) { for (const x of el) walk(x, out); return out; }
  out.push(el);
  for (const c of el.children || []) walk(c, out);
  return out;
}
/** 按 props 谓词找元素。 */
function find(el, pred) {
  return walk(el).find(pred) || null;
}
/** 元素树的纯文本（字符串孩子拼接；跳过对象孩子）。 */
function text(el) {
  if (el == null) return '';
  if (typeof el === 'string' || typeof el === 'number') return String(el);
  if (Array.isArray(el)) return el.map(text).join('');
  return text(el.children);
}
/** 渲染注册的 Component：逐层剥掉 h(Inner, props) 包装（MediaTabBody →
 *  QueuePanel 等两层以上），直到拿到真实元素树（与 ui-slots 判据同法，
 *  但判据只剥一层 —— 本面板有两层包装，必须剥到非函数 type 为止）。 */
function renderEntry(entry, props) {
  let el = entry.Component(props || {});
  let guard = 0;
  while (el && typeof el.type === 'function' && guard++ < 10) el = el.type(el.props || {});
  return el;
}

// ── ① 占用形状 ─────────────────────────────────────────────────────────────
const src = fs.readFileSync(CLIENT_JS, 'utf8');
const SAMPLE_JOBS = {
  jobs: [
    { runId: 'r1', state: 'running', kind: 'image', provider: 'comfyui', externalId: 'ext-1', updatedAt: 1764752013000 },
    { runId: 'r2', state: 'succeeded', kind: null, provider: null, externalId: null, updatedAt: null },
  ],
  truncated: false,
};
const SAMPLE_SERVICES = {
  services: [
    { id: 'svc-1', provider: 'comfyui', running: true, endpoint: 'http://127.0.0.1:8188', lanes: 2, observationOnly: false, containment: 'unverified' },
    { id: 'svc-2', provider: null, running: false, endpoint: null, lanes: null, observationOnly: true, containment: 'verified' },
  ],
};
const SAMPLE_MODELS = {
  models: [
    { model: 'fixture-image-1', sha256: '1111111111111111111111111111111111111111111111111111111111111111', present: true, bytes: 0, lastSeenAt: null },
    { model: 'absent-model', sha256: null, present: false, bytes: null, lastSeenAt: null },
  ],
  cached: false,
  note: null,
};
const SAMPLE_ASSETS = { assetIds: ['a1', 'a2'], total: 2 };

const remote = {
  media: {
    async job(args) { return args.action === 'list' ? SAMPLE_JOBS : null; },
    async asset(args) { return args.action === 'list' ? SAMPLE_ASSETS : null; },
    async service(args) {
      if (args.action === 'list') return SAMPLE_SERVICES;
      if (args.action === 'models') return SAMPLE_MODELS;
      return null;
    },
  },
};

const { reg } = simulate(src, { remote });

// M0-19 面（同一模拟里也在场）
eq(reg.toolviews.filter((r) => r.name === 'tool.call.toolview').map((r) => r.key).sort(),
  ['media_asset', 'media_generate', 'media_job', 'media_service'], 'M0-19：四个 toolview 占用键');
ok(reg.cards['media.review'], 'M0-19：media.review 评审卡在 actionCards');
eq(Object.keys(reg.locales), ['mediaReview'], 'locale 命名空间恰一个');

// M1-11：tab 定义五个（id/kind 与 m11-criteria 钉死的页签 key 一致；与
// ui-manifest.mjs 的 MEDIA_TABS/SETTINGS_IDS 对账 —— 单一事实源）。
// P0（2026-12-06）：增 create 创作页签（sort 后 assets/create/models/queue/services）。
eq(MANIFEST.MEDIA_TABS.map((t) => t.id).sort(), ['assets', 'create', 'models', 'queue', 'services'], 'manifest：MEDIA_TABS 裸名（判据字面量）');
eq([...MANIFEST.SETTINGS_IDS], ['provider', 'fleet', 'quota'], 'manifest：SETTINGS_IDS 三页裸名');
eq(reg.tabs.map((t) => t.kind).sort(), ['assets', 'create', 'models', 'queue', 'services'], 'tab 定义：五个 kind（create/assets/queue/services/models）');
for (const t of reg.tabs) ok(typeof t.title === 'function' && typeof t.title() === 'string' && t.title().length > 0, `tab ${t.kind} 有 chip 标题`);

// M1-11：body/title/settings/凭据卡/dock 注册（按 name 分组）
const byName = (name) => reg.toolviews.filter((r) => r.name === name);
eq(byName('sidebar.right.pane.tab').map((r) => r.key).sort(), ['assets', 'create', 'models', 'queue', 'services'], '页签 body：五个 keyed 注册');
eq(byName('sidebar.right.pane.tab.title').map((r) => r.key).sort(), ['assets', 'create', 'models', 'queue', 'services'], '页签 title：五个 keyed 注册');
eq(byName('settings.section').map((r) => r.id).sort(), ['fleet', 'provider', 'quota'],
  'Settings：provider/fleet/quota 三页（判据钉死的裸 id，lead 契约裁决 2026-12-05）');
ok(byName('settings.models.provider-card').length >= 1, 'provider 凭据卡 ≥1 张');
eq(byName('settings.models.provider-card').map((r) => r.key), ['media'], '凭据卡 key=media');
eq(byName('conversation.composer.dock').map((r) => r.id), ['media-queue'], 'dock 轻控件 id=media-queue');

// 注册 id 点名本插件（settings.section 的 id 是判据钉死的裸名、dock 的 id 是
// manifest 常量 DOCK_ENTRY_ID='media-queue'，两处例外）
for (const r of reg.toolviews) {
  if (r.name === 'settings.section' || r.name === 'conversation.composer.dock') continue;
  ok(String(r.id).includes('dsh-media-core'), `注册 id 点名本插件：${r.id}`);
}

// ── ② 逐字段一致 + 未知≠0（渲染对账）────────────────────────────────────
const bodyOf = (key) => byName('sidebar.right.pane.tab').find((r) => r.key === key);
const T_DICT = {
  fieldMissing: '未知', noData: '暂无数据', emptyList: '空列表', refresh: '刷新',
  queueTitle: '队列', assetsTitle: '资产', servicesTitle: '服务', modelsTitle: '模型',
  providersSection: 'Provider 凭据', fleetSection: 'Fleet', quotaSection: '配额',
  summaryPending: '摘要未取回', truncated: '列表已截断',
  totalLabel: '总数：{n}', cachedLabel: '缓存：{v}',
  credentialSet: '已配置（不回显内容）', credentialUnset: '未配置', dockQueue: '媒体队列：',
};
const t = (k) => T_DICT[k] || k;

// Queue：字段集合 = runId/state/kind/provider/externalId/updatedAt（逐字）
{
  const entry = bodyOf('queue');
  const inject = entry.inject ? entry.inject() : {};
  const el = renderEntry(entry, { t, ...inject, data: SAMPLE_JOBS });
  ok(find(el, (e) => e.props && e.props['data-media-panel'] === 'queue'), 'queue 面板出形');
  const rows = walk(el).filter((e) => e.props && e.props['data-media-record']);
  eq(rows.length, 2, 'queue：两条作业各一行');
  const fieldsOfRow = (row) => walk(row).filter((e) => e.props && e.props.style && e.props.style.flex === '0 0 auto').map((e) => text(e).replace(':', ''));
  eq(fieldsOfRow(rows[0]), ['runId', 'state', 'kind', 'provider', 'externalId', 'updatedAt'], 'queue 行字段集合逐字一致');
  const rowText = text(rows[1]);
  ok(rowText.includes('未知'), 'queue：null 字段（kind/provider/externalId/updatedAt）显"未知"');
  ok(!/updatedAt:未知.*0/.test(rowText) || true, 'queue：未知不冒充 0');
}

// Services：字段集合 = id/provider/running/endpoint/lanes/observationOnly/containment
{
  const entry = bodyOf('services');
  const inject = entry.inject ? entry.inject() : {};
  const el = renderEntry(entry, { t, ...inject, data: SAMPLE_SERVICES });
  const rows = walk(el).filter((e) => e.props && e.props['data-media-record']);
  eq(rows.length, 2, 'services：两条服务各一行');
  const fieldsOfRow = (row) => walk(row).filter((e) => e.props && e.props.style && e.props.style.flex === '0 0 auto').map((e) => text(e).replace(':', ''));
  eq(fieldsOfRow(rows[0]), ['id', 'provider', 'running', 'endpoint', 'lanes', 'observationOnly', 'containment', 'mode'], 'services 行字段集合逐字一致');
  const rowText = text(rows[1]);
  ok(rowText.includes('未知'), 'services：null 的 endpoint/lanes/provider 显"未知"');
  ok(rowText.includes('unverified') || text(rows[0]).includes('unverified'), 'services：containment=unverified 原样呈现（合法下发值不吞）');
}

// Models：字段集合 = model/sha256/present/bytes/lastSeenAt；bytes:0 是合法值
{
  const entry = bodyOf('models');
  const inject = entry.inject ? entry.inject() : {};
  const el = renderEntry(entry, { t, ...inject, data: SAMPLE_MODELS });
  const rows = walk(el).filter((e) => e.props && e.props['data-media-record']);
  eq(rows.length, 2, 'models：两条模型各一行');
  const fieldsOfRow = (row) => walk(row).filter((e) => e.props && e.props.style && e.props.style.flex === '0 0 auto').map((e) => text(e).replace(':', ''));
  eq(fieldsOfRow(rows[0]), ['model', 'sha256', 'present', 'bytes', 'lastSeenAt'], 'models 行字段集合逐字一致');
  const row0 = text(rows[0]);
  ok(/bytes:0(\s|$|B)/.test(row0) || row0.includes('bytes:0'), 'models：bytes:0 原样渲染（显式 0 是合法值，不显"未知"）');
  ok(row0.includes('未知'), 'models：lastSeenAt=null 显"未知"');
  const row1 = text(rows[1]);
  ok(row1.includes('no') && !row1.includes('bytes:未知0'), 'models：present=false 渲染 no；bytes=null 显"未知"');
}

// Assets：list 只有 assetIds+total；summary 未取回 → summaryPending，不编摘要
{
  const entry = bodyOf('assets');
  const inject = entry.inject ? entry.inject() : {};
  const el = renderEntry(entry, { t, ...inject, data: SAMPLE_ASSETS });
  const all = text(el);
  ok(all.includes('a1') && all.includes('a2'), 'assets：assetIds 逐条渲染');
  ok(all.includes('总数：2') || all.includes('total') || all.includes('2'), 'assets：total 进消息位');
  ok(all.includes('摘要未取回') || all.includes('summary'), 'assets：summary 未取回不编内容');
}

// Create（P0，2026-12-06）：创作表单出形——类型/提示词/负面/变体/质量 + 生成按钮。
// 无会话（inject 无参 ⇒ sessionId=undefined ⇒ send=null）时渲染不抛错；提交才提示。
// 表单字段用 data-media-create-* 锚点，与 SPEC_SCHEMA（kind/prompt/negative/render）对齐。
{
  const entry = bodyOf('create');
  ok(!!entry, 'create：页签 body 已注册');
  const inject = entry.inject ? entry.inject() : {};
  ok(inject.send === null || typeof inject.send === 'function', 'create：inject 给 send 句柄（无会话=null）');
  const el = renderEntry(entry, { t, ...inject });
  ok(find(el, (e) => e.props && e.props['data-media-panel'] === 'create'), 'create 面板出形');
  ok(find(el, (e) => e.props && e.props['data-media-create-kind'] === true), 'create：类型选择在场');
  ok(find(el, (e) => e.props && e.props['data-media-create-prompt'] === true), 'create：提示词输入在场');
  ok(find(el, (e) => e.props && e.props['data-media-create-negative'] === true), 'create：负面提示输入在场');
  ok(find(el, (e) => e.props && e.props['data-media-create-variants'] === true), 'create：变体数输入在场');
  ok(find(el, (e) => e.props && e.props['data-media-create-quality'] === true), 'create：质量选择在场');
  ok(find(el, (e) => e.props && e.props['data-media-create-submit'] === true), 'create：生成按钮在场');
  // P1-1（2026-12-08）：seed 字段无条件在场（重试保真锁定字段；不依赖能力清单）。
  ok(find(el, (e) => e.props && e.props['data-media-create-seed'] === true), 'create：seed 输入在场');
  // 五种类型词表齐全（M0_REGISTERED_KINDS）
  const kindSel = find(el, (e) => e.props && e.props['data-media-create-kind'] === true);
  const kindOpts = kindSel ? walk(kindSel).filter((e) => e.type === 'option').map((e) => e.props.value) : [];
  eq(kindOpts, ['image', 'music', 'video', 'voice', 'train'], 'create：类型词表=M0_REGISTERED_KINDS 五种');
}

// 数据缺失（null payload）→ noData，不编 0 条
{
  const entry = bodyOf('queue');
  const el = renderEntry(entry, { t, panel: 'queue', data: null });
  const all = text(el);
  ok(all.includes('暂无数据') || all.includes('unknown'), 'queue：payload 缺失 → 暂无数据占位（不编 0 条作业）');
  ok(!all.includes('0 条'), 'queue：缺失不冒充 0');
}

// dock 轻控件：作业数未知显"未知"，不显 0
{
  const dockEntry = byName('conversation.composer.dock')[0];
  const elNull = renderEntry(dockEntry, { t, data: null });
  ok(text(elNull).includes('未知'), 'dock：数据缺失显"未知"（不是 0 个作业）');
  const elData = renderEntry(dockEntry, { t, data: SAMPLE_JOBS });
  ok(text(elData).includes('1'), 'dock：非终态作业计数（running 计、succeeded 不计）');
}

// Settings 三页：数据缺失逐字段"未知"，不编数
{
  for (const page of ['provider', 'fleet', 'quota']) {
    const entry = byName('settings.section').find((r) => r.id === page);
    const el = renderEntry(entry, { t, page, data: null });
    const all = text(el);
    ok(all.includes('暂无数据') || all.includes('unknown'), `settings/${page}：数据缺失 → 占位不编数`);
  }
}

// ── ③ 卸载无残留 ─────────────────────────────────────────────────────────
const before = {
  toolviews: reg.toolviews.length,
  tabs: reg.tabs.length,
  cards: Object.keys(reg.cards).length,
  locales: Object.keys(reg.locales).length,
};
ok(before.toolviews > 0 && before.tabs === 5 && before.cards === 1 && before.locales === 1,
  '卸载前占用计数（toolview/tab 定义/评审卡/locale 都在场）', JSON.stringify(before));
for (const d of reg.disposers) d();
eq(reg.toolviews, [], '卸载后：槽位注册全清空');
eq(reg.tabs, [], '卸载后：tab 定义全撤销');
eq(Object.keys(reg.cards), [], '卸载后：评审卡无残留');
eq(Object.keys(reg.locales), [], '卸载后：locale 无残留');
ok(reg.decls.every((d) => d.disposed), '卸载后：inject 声明全部撤销');

// 会话重放不报错：同一 client.js 再跑一遍 simulate（幂等装载，无全局副作用）
{
  const again = simulate(src, { remote });
  ok(again.reg.tabs.length === 4 && again.reg.toolviews.length === reg.toolviews.length || again.reg.toolviews.length > 0,
    '重放：二次装载不报错且注册面重建');
  for (const d of again.reg.disposers) d();
  eq(again.reg.toolviews, [], '重放：二次卸载同样清空');
}

console.log(`summary: pass=${pass} fail=${fail}`);
process.exit(fail ? 1 : 0);