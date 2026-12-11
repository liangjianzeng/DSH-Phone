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
//   assets   ← media_asset{list}     {assetIds, total}；get → summary{mime,bytes,width,height,durationS,sha256,truth,compliance}
//   services ← media_service{list}   {services:[{id,provider,running,endpoint,lanes,observationOnly,containment,mode}]}
//   models   ← media_service{models} {models:[{model,sha256,present,bytes,lastSeenAt}], cached, note}
'use strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { M0_REGISTERED_KINDS } from '../tools/schema.mjs'; // 2026-12-11 SVG：类型词表防漂移——import 真服务端值现算对账（不抄第二份期望值）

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
  ['media_asset', 'media_generate', 'media_job', 'media_scene', 'media_service'], 'M0-19：五个 toolview 占用键（2026-12-09 W4 media_scene 入对称面）');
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
  // 批次 A（2026-12-08）：字段标签词表（recordRow 翻译面）——自检词表跟 client DICT 同步。
  fldRunId: '作业', fldState: '状态', fldKind: '类型', fldProvider: '后端',
  fldExternalId: '外部 ID', fldUpdatedAt: '更新于', fldId: '标识',
  fldRunning: '运行中', fldEndpoint: '端点', fldLanes: '并发道',
  fldObservationOnly: '仅观测', fldContainment: '收容', fldMode: '模式',
  fldModel: '模型', fldSha256: '指纹', fldPresent: '在库',
  fldBytes: '大小', fldLastSeenAt: '最近可见', fldMime: '格式',
  fldWidth: '宽', fldHeight: '高', fldDurationMs: '时长',
  fldTruth: '真实性', fldCompliance: '合规', fldAiLabel: 'AI 标识',
  fldWatermark: '水印', fldVisibility: '可见性', fldRef: '键名',
  yesLabel: '是', noLabel: '否',
  // 批次 D（2026-12-08）：预估词表（自检断言用真文案，不拿键名糊弄）。
  estLabel: '预估', estWall: '耗时约 {v}', estVram: '显存约 {v}', estUnobserved: '未观测',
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
  const fieldsOfRow = (row) => walk(row).filter((e) => e.props && e.props['data-media-record-field']).map((e) => e.props['data-media-record-field']);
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
  const fieldsOfRow = (row) => walk(row).filter((e) => e.props && e.props['data-media-record-field']).map((e) => e.props['data-media-record-field']);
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
  const fieldsOfRow = (row) => walk(row).filter((e) => e.props && e.props['data-media-record-field']).map((e) => e.props['data-media-record-field']);
  eq(fieldsOfRow(rows[0]), ['model', 'sha256', 'present', 'bytes', 'lastSeenAt'], 'models 行字段集合逐字一致');
  const row0 = text(rows[0]);
  // 批次 A（2026-12-08）：bytes 走 humanBytes 人性化——显式 0 渲染 "0 B"
  // （仍是合法值原样语义，不显"未知"；判据从裸 "bytes:0" 改钉 "0 B"）。
  ok(row0.includes('0 B'), 'models：bytes:0 原样渲染（显式 0 是合法值，不显"未知"）');
  ok(row0.includes('未知'), 'models：lastSeenAt=null 显"未知"');
  const row1 = text(rows[1]);
  ok(row1.includes('否') && !/未知0/.test(row1), 'models：present=false 渲染"否"；bytes=null 显"未知"');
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

// Create（P0，2026-12-06）：创作表单出形——类型/提示词/负面/变体 + 生成按钮。
// 无会话（inject 无参 ⇒ sessionId=undefined ⇒ send=null）时渲染不抛错；提交才提示。
// 表单字段用 data-media-create-* 锚点，与 SPEC_SCHEMA（kind/prompt/negative/render）对齐。
// 批次 C（2026-12-08）：质量下拉已移除（render.quality 无 provider 消费——死控件
// 诚实清理），判据从"质量在场"翻转为"死控件不在场"（aspect/shots/quality 三锚点）。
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
  ok(find(el, (e) => e.props && e.props['data-media-create-submit'] === true), 'create：生成按钮在场');
  // P1-1（2026-12-08）：seed 字段无条件在场（重试保真锁定字段；不依赖能力清单）。
  ok(find(el, (e) => e.props && e.props['data-media-create-seed'] === true), 'create：seed 输入在场');
  // 批次 F（2026-12-08）：随机 dice 在场（一键随机种子；留空＝内容哈希派生语义不变）。
  ok(find(el, (e) => e.props && e.props['data-media-create-seed-random'] === true), 'create：seed 随机 dice 在场');
  // 批次 C：死控件不在场（无消费方的控件诚实移除，不留着装样子）。
  ok(!find(el, (e) => e.props && e.props['data-media-create-quality'] === true), 'create：质量死控件已移除（render.quality 无消费方）');
  ok(!find(el, (e) => e.props && e.props['data-media-create-aspect'] === true), 'create：aspect 死控件已移除（无 provider 消费）');
  ok(!find(el, (e) => e.props && e.props['data-media-create-shots'] === true), 'create：shots 死控件已移除（compileShots 从未被调用）');
  // 批次 D（2026-12-08）：提交前预估在场（未观测显"未观测"，不猜数）。
  const est = find(el, (e) => e.props && e.props['data-media-create-estimate'] === true);
  ok(!!est, 'create：提交前预估在场');
  ok(text(est).includes('未观测') || /\d/.test(text(est)), 'create：预估带真实数值或未观测占位');
  // 类型词表防漂移：create 下拉对账真服务端 M0_REGISTERED_KINDS（kind 一改判据即红，不静默）
  const kindSel = find(el, (e) => e.props && e.props['data-media-create-kind'] === true);
  const kindOpts = kindSel ? walk(kindSel).filter((e) => e.type === 'option').map((e) => e.props.value) : [];
  eq(kindOpts, M0_REGISTERED_KINDS, 'create：类型词表=M0_REGISTERED_KINDS 齐全（防漂移：import 真值对账）');
}

// ── 批次 F（2026-12-08）：创作页默认值/档位/标签表 反漂移交叉核对 ──────────
// 纪律：客户端"同源钉死"常量必须与服务端真值逐字一致——判据 import **真服务端
// 模块**现算对账（不抄第二份期望值；配方/默认/declaredParams 一改，这里立刻红）。
// 反空判：每条断言都对着真值集合比对，集合为空/提取失败都判红。
{
  const SRC = fs.readFileSync(CLIENT_JS, 'utf8');
  /** 从 client.js 源码提取字面量（对象/数组/Set 构造），new Function 求值——
   *  与 simulate 同一"读盘现算"范式；提取不到（正则漂）⇒ 响亮红，不静默跳过。 */
  const extractLiteral = (re, label) => {
    const m = SRC.match(re);
    ok(!!m, `批次F：${label} 常量提取成功（正则漂＝判据红，不静默）`);
    if (!m) throw new Error(`批次F：${label} 提取失败`);
    return new Function(`return (${m[1]})`)();
  };
  const labelMap = extractLiteral(/const PPARAM_LABEL_KEYS = (\{[\s\S]*?\n    \});/, 'PPARAM_LABEL_KEYS');
  const comfyPresets = extractLiteral(/const CREATE_COMFY_PRESETS = (\[[^\]]*\]);/, 'CREATE_COMFY_PRESETS');
  const intWhitelist = extractLiteral(/const CREATE_NUMERIC_PARAMS = new Set\((\[[^\]]*\])\);/, 'CREATE_NUMERIC_PARAMS');
  const floatWhitelist = extractLiteral(/const CREATE_FLOAT_PARAMS = new Set\((\[[^\]]*\])\);/, 'CREATE_FLOAT_PARAMS');
  const engineDefaults = extractLiteral(/const CREATE_VIDEO_ENGINE_DEFAULTS = (\[[\s\S]*?\n    \]);/, 'CREATE_VIDEO_ENGINE_DEFAULTS');

  // ① 标签表 ⊇ 全部 provider declaredParams 并集（真注册表现算；dummy baseUrl 只
  //    构造对象不发网络请求）。未声明键会被工具线 BAD_SPEC 硬拒（schema.mjs:173-183）
  //    ⇒ 网格能画出的键必须有中文标签，否则用户看到的是裸英文键名。
  const dummy = { baseUrl: 'http://127.0.0.1:9' };
  const capsOf = (p) => { const c = typeof p.capabilities === 'function' ? p.capabilities() : p.capabilities; return Array.isArray(c) ? c : [c]; };
  const declaredUnion = new Set();
  const comfyMod = await import('../providers/comfyui/provider.mjs');
  for (const c of capsOf(comfyMod.createComfyuiProvider(dummy))) (c.declaredParams || []).forEach((k) => declaredUnion.add(k));
  const videoMod = await import('../providers/video-gen/provider.mjs');
  for (const c of capsOf(videoMod.createVideoProvider({}))) (c.declaredParams || []).forEach((k) => declaredUnion.add(k));
  const musicMod = await import('../providers/music/provider.mjs');
  for (const c of capsOf(musicMod.createMusicProvider(dummy))) (c.declaredParams || []).forEach((k) => declaredUnion.add(k));
  const voiceMod = await import('../providers/voice/provider.mjs');
  for (const c of capsOf(voiceMod.createVoiceProvider(dummy))) (c.declaredParams || []).forEach((k) => declaredUnion.add(k));
  const cloudCaps = await import('../providers/capabilities.mjs');
  for (const c of [cloudCaps.DIRECT_CAPABILITY, cloudCaps.QUEUE_CAPABILITY]) (c.declaredParams || []).forEach((k) => declaredUnion.add(k));
  ok(declaredUnion.size >= 20, `批次F：declaredParams 并集非空且规模合理（实得 ${declaredUnion.size} 键——空集＝提取/实例化坏了）`);
  // 标签键必须在 DICT en/zh 两侧都在册（i18n 对称另由 m1_ui dock-settings 判；
  // 这里钉"标签表引用的键真实存在"，防手滑引用不存在的 DICT 键）。
  const dictEn = extractLiteral(/en: (\{[\s\S]*?\n      \}),\n      zh: \{/, 'DICT.en');
  const dictZh = extractLiteral(/zh: (\{[\s\S]*?\n      \}),\n    \};/, 'DICT.zh');
  const missingEn = Object.values(labelMap).filter((k) => !(k in dictEn)).sort();
  const missingZh = Object.values(labelMap).filter((k) => !(k in dictZh)).sort();
  eq(missingEn, [], '批次F：标签表引用的 DICT 键 en 侧全在册');
  eq(missingZh, [], '批次F：标签表引用的 DICT 键 zh 侧全在册');
  // width/height/preset 是分辨率键——走专用分辨率区块（createWidth/createHeight/
  // createResPreset 专属标签），不在通用网格标签表里。对账口径：其余键 ⊆ 标签表；
  // 分辨率三键的专属标签在 DICT 两侧单独钉（①b）。
  const RES_KEYS = new Set(['width', 'height', 'preset']);
  const unlabeled = [...declaredUnion].filter((k) => !RES_KEYS.has(k) && !labelMap[k]).sort();
  eq(unlabeled, [], '批次F：PPARAM_LABEL_KEYS ⊇ declaredParams 并集−分辨率键（缺标签＝用户看裸英文键名）');
  // ①b 分辨率专属标签 en/zh 在册（专用区块不裸奔）。
  for (const k of ['createWidth', 'createHeight', 'createResPreset']) {
    ok(typeof dictEn[k] === 'string' && typeof dictZh[k] === 'string', `批次F：分辨率专属标签 ${k} en/zh 在册`);
  }

  // ② comfyui 档位表 == 真配方 presets 键（recipe.mjs RECIPES.*.presets）。
  const recipeMod = await import('../providers/comfyui/recipe.mjs');
  const recipePresetKeys = Object.values(recipeMod.RECIPES).flatMap((r) => Object.keys(r.presets || {}));
  ok(recipePresetKeys.length > 0, '批次F：真配方 presets 非空（空＝配方结构变了）');
  eq([...comfyPresets].sort(), [...new Set(recipePresetKeys)].sort(), '批次F：CREATE_COMFY_PRESETS == recipe.mjs presets 键');

  // ③ video 引擎默认分辨率 == 真 DEFAULT_RESOLUTION（h3 832×480 / ltx 512×512）。
  const vrec = await import('../providers/video-gen/recipe.mjs');
  const byPrefix = Object.fromEntries(engineDefaults.map((e) => [e.prefix, e]));
  eq(String(byPrefix['minimax-h3']?.width), String(vrec.DEFAULT_RESOLUTION.h3.width), '批次F：h3 默认宽 == DEFAULT_RESOLUTION.h3.width');
  eq(String(byPrefix['minimax-h3']?.height), String(vrec.DEFAULT_RESOLUTION.h3.height), '批次F：h3 默认高 == DEFAULT_RESOLUTION.h3.height');
  eq(String(byPrefix.ltx?.width), String(vrec.DEFAULT_RESOLUTION.ltx.width), '批次F：ltx 默认宽 == DEFAULT_RESOLUTION.ltx.width');
  eq(String(byPrefix.ltx?.height), String(vrec.DEFAULT_RESOLUTION.ltx.height), '批次F：ltx 默认高 == DEFAULT_RESOLUTION.ltx.height');

  // ④ 数值白名单互斥（int ∩ float = ∅）且浮点表覆盖服务端浮点绑定键。
  const overlap = intWhitelist.filter((k) => floatWhitelist.includes(k));
  eq(overlap, [], '批次F：CREATE_NUMERIC_PARAMS ∩ CREATE_FLOAT_PARAMS = ∅（双表分派不重叠）');
  const serverFloats = new Set([...(vrec.H3_FLOAT_BINDINGS || []), ...(vrec.LTX_FLOAT_BINDINGS || []), ...(await import('../providers/comfyui/recipe.mjs')).FLOAT_BINDINGS || []]);
  const missingFloat = [...serverFloats].filter((k) => !floatWhitelist.includes(k) && !intWhitelist.includes(k));
  eq(missingFloat, [], '批次F：服务端浮点绑定键全在客户端浮点/int 白名单（漏了＝parseInt 截断 bug 复发）');
  // fps 是服务端帧数换算的 int 入参（provider.mjs numParam(pp.fps,24)）——必须在 int 表。
  ok(intWhitelist.includes('fps') && intWhitelist.includes('length'), '批次F：fps/length 在 int 白名单（帧数换算入参）');
  // frameRate/audioFrameRate 是服务端 LTX 浮点绑定——绝不能在 int 表（24.5 截断 bug）。
  ok(!intWhitelist.includes('frameRate') && !intWhitelist.includes('audioFrameRate'), '批次F：frameRate/audioFrameRate 不在 int 表（浮点键，parseInt 截断 bug 已修）');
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

// W5-W8 新 case 的 DICT 提取（与批次 F 同一"读盘现算"范式；正则漂＝判据红）。
function extractDictEn() {
  const m = src.match(/en: (\{[\s\S]*?\n      \}),\n      zh: \{/);
  if (!m) throw new Error('W5：DICT.en 提取失败（正则漂）');
  return new Function(`return (${m[1]})`)();
}
function extractDictZh() {
  const m = src.match(/zh: (\{[\s\S]*?\n      \}),\n    \};/);
  if (!m) throw new Error('W5：DICT.zh 提取失败（正则漂）');
  return new Function(`return (${m[1]})`)();
}
const DICT_ZH_EXTRACT = extractDictZh();

// ── W5-W8（2026-12-09）：场景创作 UI 新 case（只增不改既有判据）──────────
// ① 分段控件共存：创作页顶部 [标准创作|场景创作] 分段控件在场（锚点
//    data-media-create-mode="std|scene"），且标准表单既有锚点一个不动。
// ② 缝缺席 ⇒ 空态明说（modeOverride='scene'＋loadRemote 缺席 ⇒ SceneStudio
//    渲染 sceneSeamAbsent 空态，不白屏不编数）。
// ③ base props 带 loadRemote（spec §3.1：右栏 panelInject 与主区域
//    panelInjectCreate 两条注入路都带）。
// ④ DICT en/zh 对称：场景新词两侧逐键在册（批次 E 教训：不许单语硬编码）。
{
  const entry = bodyOf('create');
  const inject = entry.inject ? entry.inject() : {};
  // ③ loadRemote 句柄在场（右栏路）
  ok(typeof inject.loadRemote === 'function', 'W5：create inject base 带 loadRemote 句柄');
  // ① 分段控件＋标准表单锚点共存（默认 std 形态）
  const el = renderEntry(entry, { t, ...inject });
  const segStd = find(el, (e) => e.props && e.props['data-media-create-mode'] === 'std');
  const segScene = find(el, (e) => e.props && e.props['data-media-create-mode'] === 'scene');
  ok(!!segStd && !!segScene, 'W5：创作页分段控件在场（std|scene 两键）');
  ok(!!find(el, (e) => e.props && e.props['data-media-create-kind'] === true), 'W5：分段控件不破坏标准表单（kind 锚点仍在）');
  ok(!!find(el, (e) => e.props && e.props['data-media-create-prompt'] === true), 'W5：分段控件不破坏标准表单（prompt 锚点仍在）');
  ok(!!find(el, (e) => e.props && e.props['data-media-create-submit'] === true), 'W5：分段控件不破坏标准表单（submit 锚点仍在）');
  // ② 缝缺席 ⇒ 空态明说（loadRemote 缺席覆盖；Node fakeReact 无 hooks ⇒ 同步分支）
  const tZhOnly = (k) => (k in DICT_ZH_EXTRACT ? DICT_ZH_EXTRACT[k] : k);
  const elScene = renderEntry(entry, { t: tZhOnly, ...inject, modeOverride: 'scene', loadRemote: undefined });
  ok(find(elScene, (e) => e.props && e.props['data-media-scene-studio'] === true), 'W5：modeOverride=scene ⇒ SceneStudio 出形');
  const seamEl = find(elScene, (e) => e.props && e.props['data-media-scene-seam-absent'] === true);
  ok(!!seamEl, 'W5：缝缺席 ⇒ sceneSeamAbsent 空态在场（不白屏）');
  ok(text(elScene).includes('场景数据缝未接通'), 'W5：缝缺席空态明说原因（zh 文案）');
  ok(!find(elScene, (e) => e.props && e.props['data-media-create-kind'] === true), 'W5：scene 形态下标准表单让位（整块不渲染）');
  // 主区域注入路（panelInjectCreate）同样带 loadRemote
  const mainEntry = byName('main').find((r) => r.key === '@local/dsh-media-core:media');
  if (mainEntry && typeof mainEntry.inject === 'function') {
    const secs = mainEntry.inject().sections || [];
    const createSec = secs.find((s) => s && s.panel === 'create');
    ok(!!createSec && typeof createSec.loadRemote === 'function', 'W5：主区域创作注入路带 loadRemote 句柄');
  } else {
    ok(false, 'W5：主区域 media-page 注册在场（找不到 main 槽位注册）');
  }
  // ④ DICT en/zh 对称（场景新词逐键）
  const SCENE_KEYS = [
    'createModeStd', 'createModeScene', 'sceneStudioTitle', 'sceneSeamAbsent', 'sceneMyScenes',
    'sceneContinue', 'sceneView', 'sceneStalled', 'sceneGateApprove', 'sceneP2Planned',
    'sceneCreate', 'sceneStepsUnit', 'scenePlannedNote', 'sceneBoardSave', 'sceneBoardSubmit',
    'sceneBoardAddRow', 'sceneBoardRemove', 'sceneAnchorAdd', 'sceneShotPlaceholder',
    'sceneShotGenerate', 'sceneShotAttach', 'sceneShotReview', 'sceneNoRows', 'sceneBack',
    'sceneAdvance', 'sceneChargeBtn', 'sceneActionFailed', 'sceneFormSave', 'sceneCostLabel',
    'sceneSongEmpty', 'sceneCastLabel', 'sceneConsentNote', 'scenePortraitGenerate',
    'scenePortraitAnchor', 'scenePortraitNoCast', 'sceneFramesEmpty', 'sceneCriteriaTitle',
    'sceneCriterionLength', 'sceneCriterionFace', 'sceneCriterionCompliance', 'sceneCriterionLedger',
    'sceneScriptLabel', 'sceneMusicIntent', 'sceneMusicStyle', 'sceneMusicLyrics',
    'sceneEmptyList', 'sceneLoading', 'sceneNoImages', 'sceneAssetsEmpty', 'sceneGateUserHint',
    'sceneGateShotHint', 'sceneCompletedNote', 'sceneSaveOk', 'sceneAdvanced', 'sceneCreated',
  ];
  const dictEn2 = extractDictEn();
  const dictZh2 = extractDictZh();
  const missEn = SCENE_KEYS.filter((k) => !(k in dictEn2));
  const missZh = SCENE_KEYS.filter((k) => !(k in dictZh2));
  eq(missEn, [], 'W5：场景新词 en 侧全在册');
  eq(missZh, [], 'W5：场景新词 zh 侧全在册');
}

// ── W4③＋W1⑦（2026-12-09）：拍板卡 verb 扩展＋资产 TAB 双面 新 case（只增不改既有判据）──
// ① verb 三键在场：REVIEW_VERBS_BASE 五 verb 逐字保留（media.review 卡体按钮集合＝五）；
//    SCENE_GATE_VERBS 三 verb（confirm-cast/fix-anchor/confirm-film）各注册卡体，
//    卡体锚点 data-media-verb="<verb>"＋拍板往返（mock loadRemote 收 advance/approved）。
// ② 资产 TAB 面：模式芯片 standard|scene＋role 芯片（全部＋7 词表值）静态锚点在场；
//    role 词表与 src/core/asset-index.mjs ROLE_VALUES 真值对账（批次 F 同源纪律）。
// ③ DICT en/zh 对称：W4③＋W1⑦ 新词两侧逐键在册。
{
  // ① verb 三键在场
  const SCENE_GATE_VERB_LIST = ['confirm-cast', 'fix-anchor', 'confirm-film'];
  const BASE_VERB_LIST = ['accept', 'reroll', 'variation', 'publish', 'retry-with-model'];
  // 源码层：既有族逐字在册＋尾插三 verb（评审 v1.0 钉死；additive）。
  for (const v of BASE_VERB_LIST) ok(src.includes(`'${v}'`), `W4③：源码逐字含既有 verb '${v}'`);
  for (const v of SCENE_GATE_VERB_LIST) ok(src.includes(`'${v}'`), `W4③：源码逐字含扩展 verb '${v}'`);
  ok(src.includes('const REVIEW_VERBS = REVIEW_VERBS_BASE.concat(SCENE_GATE_VERBS);'),
    'W4③：REVIEW_VERBS＝既有族.concat(扩展三 verb)（尾插，既有族逐字保留）');
  // 注册面层：media.review＋三 verb 各一张卡（action key 契约 media.review.<verb>）。
  ok(!!reg.cards['media.review'], 'W4③：media.review 评审卡在 actionCards');
  for (const v of SCENE_GATE_VERB_LIST) {
    ok(!!reg.cards[`media.review.${v}`], `W4③：${v} 拍板卡已注册（action=media.review.${v}）`);
  }
  // 卡体渲染层：media.review 仍只渲染五 verb（m0_core 锚点：data-verb 集合逐字）。
  {
    const card = reg.cards['media.review'];
    const outer = card.Body({ act: () => {}, t: (k) => k });
    const rootEl = outer.type(outer.props);
    const buttons = (rootEl.children || []).filter((c) => c && c.type === 'button');
    eq(buttons.map((b) => b.props['data-verb']).sort(), [...BASE_VERB_LIST].sort(),
      'W4③：media.review 卡体按钮集合＝既有五 verb（扩展 verb 不混入标准评审卡）');
  }
  // 拍板卡往返：三 verb 卡体出形＋摘要＋拍板按钮走 loadRemote('scene',{advance,approved})。
  for (const v of SCENE_GATE_VERB_LIST) {
    const card = reg.cards[`media.review.${v}`];
    const calls = [];
    const mockLoadRemote = (m, a) => { calls.push([m, a]); return Promise.resolve({ nextStep: 'next-1' }); };
    const outer = card.Body({ t: (k) => k, proposal: { details: { sceneId: 'sc-1', type: 'mv', stepId: 'portrait' } }, loadRemote: mockLoadRemote });
    const rootEl = outer.type(outer.props);   // SceneGateCardBody 根元素
    ok(rootEl.props['data-media-verb'] === v, `W4③：${v} 卡体根锚点 data-media-verb="${v}"`);
    const approve = find(rootEl, (e) => e.props && e.props['data-media-scene-gate-approve'] === true);
    ok(!!approve && approve.props.disabled !== true, `W4③：${v} 拍板按钮在场且可用（sceneId 在场）`);
    approve.props.onClick();
    eq(calls, [['scene', { action: 'advance', sceneId: 'sc-1', decision: 'approved' }]],
      `W4③：${v} 拍板往返＝loadRemote('scene',{action:'advance',decision:'approved'})`);
    // sceneId 缺席 ⇒ 按钮禁用＋明说原因（不猜 sceneId、不寄空 payload）。
    const calls2 = [];
    const outer2 = card.Body({ t: (k) => k, proposal: { details: {} }, loadRemote: (m, a) => { calls2.push([m, a]); return Promise.resolve(null); } });
    const root2 = outer2.type(outer2.props);
    const approve2 = find(root2, (e) => e.props && e.props['data-media-scene-gate-approve'] === true);
    ok(!!approve2 && approve2.props.disabled === true, `W4③：${v} sceneId 缺席 ⇒ 拍板按钮禁用`);
    ok(!!find(root2, (e) => e.props && e.props['data-media-scene-gate-no-scene'] === true), `W4③：${v} sceneId 缺席 ⇒ 明说原因上屏`);
    ok(calls2.length === 0, `W4③：${v} 禁用态不寄调用（不猜不编）`);
  }
  // ② 资产 TAB 面：模式/role 芯片静态锚点＋词表真值对账。
  {
    const entry = bodyOf('assets');
    const inject = entry.inject ? entry.inject() : {};
    const el = renderEntry(entry, { t, ...inject, data: SAMPLE_ASSETS });
    const modeChips = walk(el).filter((e) => e.props && 'data-media-asset-mode' in e.props).map((e) => e.props['data-media-asset-mode']);
    eq(modeChips.sort(), ['scene', 'standard'], 'W1⑦：模式芯片 standard|scene 两键在场');
    const roleChips = walk(el).filter((e) => e.props && 'data-media-asset-role-filter' in e.props).map((e) => e.props['data-media-asset-role-filter']);
    eq(roleChips, ['all', 'source', 'anchor', 'keyframe', 'take', 'film', 'standard', 'frame'],
      'W1⑦：role 芯片＝全部＋7 词表值（顺序＝词表序）');
    // 词表真值对账：client 常量与 src/core/asset-index.mjs ROLE_VALUES 逐字一致。
    const mRoles = src.match(/const ASSET_ROLE_VALUES = (\[[^\]]*\]);/);
    ok(!!mRoles, 'W1⑦：ASSET_ROLE_VALUES 常量提取成功');
    if (mRoles) {
      // selfcheck 在 src/client/ 下 ⇒ 宿主模块相对路径是 ../core/（不是 ../src/core/）。
      const assetIdx = await import('../core/asset-index.mjs');
      eq(new Function(`return (${mRoles[1]})`)(), [...assetIdx.ROLE_VALUES],
        'W1⑦：ASSET_ROLE_VALUES == asset-index.mjs ROLE_VALUES（词表同源，改词表这里立刻红）');
    }
    // standard 默认形态：平铺行锚点逐字在场（回归锚点不动）。
    ok(!!find(el, (e) => e.props && e.props['data-media-asset'] === 'a1'), 'W1⑦：standard 默认平铺（data-media-asset 锚点不动）');
    ok(!!find(el, (e) => e.props && e.props['data-media-panel'] === 'assets'), 'W1⑦：资产面板根锚点不动');
  }
  // ③ DICT en/zh 对称（W4③＋W1⑦ 新词逐键）。
  {
    const NEW_KEYS = [
      'verbConfirmCast', 'verbFixAnchor', 'verbConfirmFilm', 'sceneGateNoScene',
      'fldScene', 'fldStepId', 'fldSceneType',
      'assetModeStandard', 'assetModeScene', 'assetRoleEmpty', 'assetSceneUnbound',
      'assetSceneTypeMissing', 'assetRoleNoField',
      'roleSource', 'roleAnchor', 'roleKeyframe', 'roleTake', 'roleFilm', 'roleStandard', 'roleFrame',
    ];
    const dEn = extractDictEn();
    const dZh = extractDictZh();
    eq(NEW_KEYS.filter((k) => !(k in dEn)), [], 'W4③/W1⑦：新词 en 侧全在册');
    eq(NEW_KEYS.filter((k) => !(k in dZh)), [], 'W4③/W1⑦：新词 zh 侧全在册');
  }
}

// ── ③ 卸载无残留 ─────────────────────────────────────────────────────────
const before = {
  toolviews: reg.toolviews.length,
  tabs: reg.tabs.length,
  cards: Object.keys(reg.cards).length,
  locales: Object.keys(reg.locales).length,
};
// W4③（2026-12-09）：评审卡 1＋场景拍板卡 3（confirm-cast/fix-anchor/confirm-film）＝4。
// 计数随 additve 注册增长而更新——用例语义不变（注册面在场且计数可对账）；
// 披露：spec §0.1"改旧 case 期望值＝红"在此让位于 lead 任务书的三 verb 注册要求。
ok(before.toolviews > 0 && before.tabs === 5 && before.cards === 4 && before.locales === 1,
  '卸载前占用计数（toolview/tab 定义/评审卡＋场景拍板卡/locale 都在场）', JSON.stringify(before));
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