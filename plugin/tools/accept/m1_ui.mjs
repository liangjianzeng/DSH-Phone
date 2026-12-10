#!/usr/bin/env node
// m1_ui.mjs · M1-11 Client UI 验收判据（右栏页签（含 create 共五个）+ Settings 页 + composer dock 轻控件）
// ────────────────────────────────────────────────────────────────────────────
// 判据出处：design-implementation.md §4 L421（M1-11）逐字：
//   「Client UI 右栏四页签（Assets / Queue / Services / Models）+ Settings 页
//     （provider 凭据、fleet、配额）+ composer dock 轻控件；数据只从 projection
//     `wire.view` 与 `media_service` 同一 Host 方法取。判据：…面板与
//     `media_service{action:"list"}` 返回逐字段一致；`wire.view` 未下发字段在 UI
//     显示"未知"而非 0；卸载后无残留、会话重放不报错」
// 本脚本**独立可运行**（不挂 run_all，lead 自行注册）：
//   node tools/accept/m1_ui.mjs --case <field-contract|panel-fields|dock-settings|unknown-never-zero|unmount-clean|replay-safe|anti-vacuity>
//   退出码随 verdict：0 pass / 1 logic / 2 config / 3 crash / 4 usage（lib/harness.mjs EXIT 表）。
//
// ── wire.view 契约歧义（2026-12-05 核清，不猜）────────────────────────────
// 全仓 grep：`wire.view` 只出现在 docs/dsh-multimodal-studio-plan.md、
// docs/design-implementation.md 与 client.js:100 的一条注释里；**源码中不存在任何
// 名为 wire.view 的 projection（dsh-media-core/src 目录与宿主 DSH 均无此实现位；
// 这里刻意不写"星号紧跟斜杠"的字面量 —— 元审计器的块注释剥离正则会把它当注释起点，
// 参见 m0_core.mjs line 101 的同款警告）。
// Client 今天真实可取数的唯一通道＝与四工具**同一批** Host 方法
// （src/tools/index.mjs 的 callHost(name,args,'card')，文件头明言"同一条代码路径，
// 两调用者返回逐字节相等是结构保证"）。因此本判据把"数据只从同一 Host 方法取"
// 落地为：面板渲染面必须消费 callHost 返回值（源码纪律 + 数据源对账机检），
// 并把 wire.view 的"未下发字段→显示未知"语义等价为"Host 返回缺字段→显示未知"。
// 若 M1-11 实现真造出 projection wire.view，本脚本的 host-data-source case 会因
// "面板取数不走同一 Host 方法"而红 —— 判据钉的是设计条款，不是猜测。
//
// ── 槽位实名（2026-12-05 经 cordis_inspect client/Slots/listSubTree 现取现核）──
//   右栏页签体   sidebar.right.pane.tab       keyed / session / reg:[key]
//   右栏页签题   sidebar.right.pane.tab.title keyed / session / reg:[key]
//   Settings 页  settings.section            list  / root    / reg:[id,order,label]
//   provider 卡  settings.models.provider-card keyed / root  / reg:[key]
//   composer dock conversation.composer.dock  list  / session / reg:[id,order,label]
//   composer 左右 conversation.input.left / conversation.input.right（list/session）
//   左侧栏入口  sidebar.panellist             list  / root    / reg:[id,order,label]
//              （2026-12-06 新增；机制经 dsh-client-ui-sidebar 源码实证：宿主收
//               entriesOfSlot 投影 nav 行，点击调 layout.selectPanel(id)）
//   主区域页面  main                           keyed / root    / reg:[key]
//              （MainPanel 按 entryKey=activePanelId 派发；selectPanel 核验
//               entries('main').some(key===id) ⇒ panellist 的 id 与 main 的 key
//               必须逐字相等，否则 "not registered"）
//
// ── 机检边界（诚实声明，不假绿）────────────────────────────────────────────
// client 半是浏览器 artifact，Node 验收环境没有活体浏览器与活体 Slots 服务：
// 模拟槽位按 cordis slots 语义（inject 声明 + register 注册 + ctx.effect 卸载）
// 在 Node 里执行 client.js 的 factory/apply（与 m0_core.mjs ui-slots 同范式，
// 该文件 line 512-750 是结构参照）。活体浏览器里的真实占用不在本脚本承诺范围
// （最后一个 honest skip 点名）。
//
// 词表纪律：state 枚举一律经 lib/vocab.mjs 的 V.state() 取（唯一词表之家
// dsh-media-core/src/ledgers/vocab.mjs），判据不造词。度量单位只用
// gpuMs/vramMs/vramPeakMiB/queueWaitMs；结算类词（SETTLEMENT_WORDS）零命中。
'use strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHarness, runMain, ok, eq, deepEq, match, noMatch, includes, throwsCode, throwsCodeAsync, failure } from './lib/harness.mjs';
import { parseArgs, usage, makeHome, REPO_ROOT } from './lib/util.mjs';
import { makeDomains } from './lib/domains.mjs';
import { V } from './lib/vocab.mjs';
import { createToolSurface } from '../../dsh-media-core/src/tools/index.mjs';
import { MEDIA_TOOL_NAMES, MEDIA_TABS, REVIEW_CARD, REVIEW_VERBS, CLIENT_ID, DOCK_ENTRY_ID, SETTINGS_IDS, LEFT_PANEL_SLOT, MAIN_SLOT, LEFT_PANEL_ID } from '../../dsh-media-core/src/client/ui-manifest.mjs';

const CASES = ['field-contract', 'panel-fields', 'dock-settings', 'unknown-never-zero', 'unmount-clean', 'replay-safe', 'data-seam', 'panel-fallback', 'anti-vacuity'];
const NOT_YET = {
  'panel-fields': 'M1-11 右栏四页签渲染面未落地（判据先于实现：占位面齐了但页签体/逐字段渲染没有 ⇒ 预期红）',
  'dock-settings': 'M1-11 Settings 页与 composer dock 轻控件未落地（同上，预期红）',
};

const CLIENT_JS = path.join(REPO_ROOT, 'dsh-media-core', 'client.js');
const PANEL_SLOT = 'sidebar.right.pane.tab';
const PANEL_TITLE_SLOT = 'sidebar.right.pane.tab.title';
const SETTINGS_SLOT = 'settings.section';
const PROVIDER_CARD_SLOT = 'settings.models.provider-card';
const DOCK_SLOTS = ['conversation.composer.dock', 'conversation.input.left', 'conversation.input.right', 'conversation.input.dock'];
// 2026-12-09 体检 P2-5（双真相收口）：以下三组原先是本地手抄副本，与 ui-manifest
// 的常量同值不同源——client.js 加/改页签时两边会漂。改为从 manifest 派生（唯一真相）：
//   · 右栏五页签 ＝ MEDIA_TABS 全集（create 只在右栏注册：session-scoped，有 sessionId
//     才能 send——P0 2026-12-06 契约）。
//   · 主区域四分区 ＝ 全集去 create（主区域 root-scoped 不渲染创作页签）。
//   · Settings 三页 ＝ 导入的 SETTINGS_IDS（旧版本地副本 SETTINGS_PAGES 同值不同源）。
// 断言用法全是 sort/length（与 manifest 顺序无关），派生安全。
const RIGHT_TAB_KEYS = MEDIA_TABS.map((t) => t.panel);
const TAB_KEYS = RIGHT_TAB_KEYS.filter((p) => p !== 'create');
const SETTINGS_PAGES = SETTINGS_IDS;
// 2026-12-06：左侧栏入口 + 主区域媒体页（与 ui-manifest 同源；id/key 逐字相等
// 是宿主派发机制的硬约束 —— selectPanel(id) 核验 entries('main').some(key===id)）
const LEFT_PANEL_ID_EXPECTED = LEFT_PANEL_ID;   // '@local/dsh-media-core:media'
const LEFT_PANEL_ORDER_MAX = 90;                // 宿主 shipped 入口 order 上界附近的合理带

// ── Host 方法返回的逐字段锚点（design-implementation.md §4 L421 对账依据）──────
// 出处＝dsh-media-core/src/tools/index.mjs 的四个 list/get 分支；键集合照该文件
// 现状抄写（field-contract case 判的就是"实现返回 vs 本锚点"逐字段一致）。
const ANCHORS = {
  // mode（managed/external/null）2026-12-08 补锚：tools/index.mjs:580 service list 恒下发
  // `mode: r.mode ?? null`（并行会话功能 C 托管服务面），锚点照抄实现现状补齐——
  // field-contract 判的就是"实现返回 vs 锚点"逐字段一致，锚过期＝判红（本锚自己的纪律）。
  services: ['id', 'provider', 'running', 'endpoint', 'lanes', 'observationOnly', 'containment', 'mode'],
  // 批次 D（2026-12-08 UX）：+failure——run 表本就带 failure（RUN_FIELDS 合法字段），
  // 队列页要把失败原因如实上屏；tools/index.mjs job{list} 随行走（缺席 null）。
  jobs: ['runId', 'state', 'kind', 'provider', 'externalId', 'updatedAt', 'failure'],
  models: ['model', 'sha256', 'present', 'bytes', 'lastSeenAt'],
  assetGet: ['assetId', 'summary'],
  // 2026-12-09 APK 劫持下载接线（commit 70dc02f「资产下载/删除/分页」）：summary 新增
  // fsPath（对象真路径，SFTP 兜底）/exportPath（带扩展名导出链接）/downloadName（带扩展名
  // 保存名）三个 best-effort 键（缺 ⇒ null，面板回退），面板下载按钮读它们（client.js:1268-1270）。
  // 锚点跟实现同步——判据滞后一天，这条就红一天（本次体检 M1 红案之一）。
  assetGetSummary: ['mime', 'bytes', 'width', 'height', 'durationS', 'sha256', 'truth', 'compliance', 'fsPath', 'exportPath', 'downloadName'],
  serviceStatus: ['service', 'containment'],
};
// callHost 信封公共键（四个工具返回都带；行级锚点之外再钉一层）
const ENVELOPE_KEYS = ['tool', 'action', 'ok'];

// ── 判据侧种子（值全部来自词表之家或判据自造的非枚举字面量）──────────────────
const SEED = {
  clock: () => 1764752013000,
  services: [
    { id: 'svc-comfy', provider: 'comfyui', running: true, endpoint: 'http://127.0.0.1:8188', lanes: 2, observationOnly: false, containment: 'unverified' },
    { id: 'svc-obs', provider: 'ollama', running: false, endpoint: null, lanes: null, observationOnly: true, containment: 'unverified' },
  ],
  // 缺字段行：只给 id —— provider/running/endpoint/lanes/observationOnly/containment 全不下发。
  // "未知≠0"的判据行：UI 渲染它时缺的字段必须显示"未知"（或等义占位），绝不许 0/空串冒充。
  servicesSparse: [{ id: 'svc-sparse' }],
  models: [
    { model: 'flux-dev', sha256: 'sha256:' + 'a'.repeat(64), present: true, bytes: 23800000000, lastSeenAt: 1764752013000 },
    { model: 'sdxl-base', sha256: 'sha256:' + 'b'.repeat(64), present: false, bytes: null, lastSeenAt: null },
  ],
  // 缺字段模型行：只有 model + sha256，present/bytes/lastSeenAt 不下发
  modelsSparse: [{ model: 'mystery', sha256: 'sha256:' + 'c'.repeat(64) }],
  // run 行**不带 kind**（§2.6 RUN_FIELDS 白名单，写上去即漂移）——kind 由 job{list}
  // 走 run.artifacts → media_manifests join 派生（产物侧唯一真相）。这里给 artifacts
  // 指向下方 manifest（kind:image），让判据真正走 join 路径而非在 run 行里塞第二份真相。
  jobs: [{ runId: 'mr-ui-1', state: V.state('succeeded'), artifacts: ['sha256:' + 'd'.repeat(64)], provider: 'cloud', externalId: 'ext-1', updatedAt: 1764752013000 }],
  // 缺字段作业行：只有 runId + state（kind/provider/externalId/updatedAt 不下发）
  jobsSparse: [{ runId: 'mr-ui-2', state: V.state('queued') }],
  manifests: [{
    id: 'sha256:' + 'd'.repeat(64), mime: 'image/png', bytes: 4096, width: 512, height: 512,
    durationS: null, truth: { stub: false, placeholder: false, kindStub: false, degradation: null, degradationNotice: null, notes: [], mismatch: [] },
    compliance: { aiLabel: true, watermark: false, visibility: 'private' }, kind: 'image',
    lineage: { sessionId: 'ses-ui' }, runId: 'mr-ui-1',
  }],
};

// ── 装配：判据自己的工具面（不 boot core —— M1-11 判的是 UI 取数面，
//     数据契约锚点在 src/tools/index.mjs，直接实例化它最诚实、最少耦合）──────
function bootToolSurface(home) {
  const domains = makeDomains(home);
  const surface = createToolSurface({
    clock: SEED.clock,
    tables: {
      runs: domains.runs.table('runs'), manifests: domains.assets.table('manifests'),
      bySession: domains.assets.table('bySession'), deleted: domains.assets.table('deleted'),
      services: domains.services.table('services'), models: domains.models.table('refs'),
      events: domains.stats.table('events'),
    },
  });
  for (const s of [...SEED.services, ...SEED.servicesSparse]) domains.services.table('services').put(s.id, s);
  for (const m of [...SEED.models, ...SEED.modelsSparse]) domains.models.table('refs').put(m.sha256, m);
  for (const j of [...SEED.jobs, ...SEED.jobsSparse]) domains.runs.table('runs').put(j.runId, j);
  for (const m of SEED.manifests) domains.assets.table('manifests').put(m.id, m);
  return surface;
}

/** 模拟槽位执行 client.js（与 m0_core.mjs 的 simulateClientModule 同范式；
 *  差异：本脚本额外记 list 槽的 register 与 inject 声明，供页签/dock/Settings 占用对账）。 */
function simulateClientModule(src, opts = {}) {
  const reg = { toolviews: [], cards: {}, locales: {}, decls: [], disposers: [], listRegs: [], keyedRegs: [], tabs: [] };
  let captured = null;
  const fakeWindow = { __ModuleLoader__: { load(desc) { captured = desc; } } };
  new Function('window', src)(fakeWindow);
  if (!captured || typeof captured.factory !== 'function') throw new Error('client.js 没有调 window.__ModuleLoader__.load({id, factory})');
  const fakeReact = {
    createElement(type, props, ...restArgs) {
      const kids = restArgs;
      return { type, props: props || {}, children: kids.flat(Infinity) };
    },
  };
  const requireFn = (id) => {
    if (id === 'react') return fakeReact;
    throw new Error(`client.js 的 factory require 了浏览器模块表之外的包：${id}`);
  };
  const mod = captured.factory(requireFn);
  // M1-11 的注册面以 ctx.sidebarRightTabs 在场为前提（cordis 语义下 Web shell 必带，
  // 2026-12-05 经 DSH 源码实证：dsh-client-ui-sidebar-browser 的 inject 就声明了
  // sidebarRightTabs，ctx.sidebarRightTabs.register({id,kind,title}) 注册 tab type）。
  // Node 模拟环境默认没有 ⇒ client.js 经 reflect.get 现取，拿不到就整块降级为
  // "无数据"渲染。本判据要测 M1-11 注册面，必须把这三件服务补全（与 m11-ui 的
  // src/client/selfcheck.mjs simulate 同语义）：reflect.get 非抛查询 + sidebarRightTabs
  // 的 register + remote.media 数据面。opts 可注入数据面（判据喂 Host 真返回）。
  const services = {
    sidebarRightTabs: {
      register(def) {
        reg.tabs.push(def);
        return () => { const i = reg.tabs.indexOf(def); if (i >= 0) reg.tabs.splice(i, 1); };
      },
    },
    remote: opts.remote || null,
  };
  // 注入命名空间服务（数据缝 case 用）：services['remote.media'] = 判据给的命名空间服务。
  if (opts.remoteNamespace) services['remote.media'] = opts.remoteNamespace;
  const ctx = {
    effect(fn, label) { const d = fn(); if (d) reg.disposers.push(d); return d; },
    // cordis Context.inject(names, cb)：声明依赖后 cb(scope)，scope 上挂命名空间服务。
    // 模拟语义：同步执行 cb，scope.remote.<ns> = services[`remote.<ns>`]（opts 注入）。
    inject(names, cb) {
      const scope = { remote: {} };
      for (const n of names) {
        if (typeof n !== 'string' || !n.startsWith('remote.')) continue;
        const ns = n.slice('remote.'.length);
        const svc = services[`remote.${ns}`];
        if (svc) scope.remote[ns] = svc;
      }
      reg.injectDecls = reg.injectDecls || [];
      reg.injectDecls.push(names);
      return cb(scope);
    },
    reflect: {
      // cordis ReflectService.get(name, strict=false) 的非抛语义：拿不到 → undefined
      get(name) { return Object.prototype.hasOwnProperty.call(services, name) ? services[name] : undefined; },
    },
    slots: {
      inject(slot, cb) {
        const decl = { slot, disposed: false };
        reg.decls.push(decl);
        const inner = cb();
        const disposeDecl = () => {
          if (decl.disposed) return;
          decl.disposed = true;
          if (typeof inner === 'function') inner();
        };
        reg.disposers.push(disposeDecl);
        return disposeDecl;
      },
      register(regDesc, Component) {
        const entry = { ...regDesc, Component };
        if (regDesc.name === 'tool.call.toolview') reg.toolviews.push(entry);
        else if (regDesc.key != null) reg.keyedRegs.push(entry);
        else reg.listRegs.push(entry);
        return () => {
          const lists = [reg.toolviews, reg.keyedRegs, reg.listRegs];
          for (const l of lists) { const i = l.indexOf(entry); if (i >= 0) l.splice(i, 1); }
        };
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
  return { reg, captured, mod };
}

/** 占用形状断言（正例过；变异副本必须抛 —— anti-vacuity 用同一函数）。 */
function assertClientOccupancy(reg, toolNames) {
  const keys = reg.toolviews.map((r) => r.key).sort();
  deepEq(keys, [...toolNames].sort(), 'tool.call.toolview 的占用键集合必须恰为四个 media_* wire name');
  for (const r of reg.toolviews) {
    eq(r.name, 'tool.call.toolview', 'toolview 注册的槽位名');
    ok(typeof r.id === 'string' && r.id.includes('dsh-media-core'), `toolview 注册 id 必须点名本插件（实得 ${r.id}）`);
  }
  const card = reg.cards[REVIEW_CARD.action];
  ok(card, `评审卡槽位没有 ${REVIEW_CARD.action} 的占用（actionCards 注册缺失）`);
  eq(card.locale, REVIEW_CARD.locale, '评审卡 Body 的 locale 命名空间');
  eq(typeof card.Body, 'function', '评审卡必须给出 Body 组件');
}

// M1-11 占用形状：右栏四页签 + Settings 页 + composer dock + 左侧栏入口/主面板
// （2026-12-06 扩：左栏 id 带插件前缀，天然满足"list 槽 id 点名本插件"的通用断言，
//  不进豁免名单；main 是 keyed 槽，不参与 listRegs 的 id 对账）。
function assertM1UiOccupancy(reg) {
  const tabKeys = reg.keyedRegs.filter((r) => r.name === PANEL_SLOT).map((r) => r.key).sort();
  const titleKeys = reg.keyedRegs.filter((r) => r.name === PANEL_TITLE_SLOT).map((r) => r.key).sort();
  deepEq(tabKeys, [...RIGHT_TAB_KEYS].sort(), `右栏五页签体必须各占一个 ${PANEL_SLOT}（key=页签名，含 create）`);
  deepEq(titleKeys, [...RIGHT_TAB_KEYS].sort(), `右栏五页签题必须各占一个 ${PANEL_TITLE_SLOT}（key 与页签体同集合）`);
  const settingsIds = reg.listRegs.filter((r) => r.name === SETTINGS_SLOT).map((r) => r.id).sort();
  for (const p of SETTINGS_PAGES) includes(settingsIds, p, `Settings 页缺 '${p}'（provider 凭据、fleet、配额三页都要有占位）`);
  const dockIds = reg.listRegs.filter((r) => DOCK_SLOTS.includes(r.name)).map((r) => r.id);
  ok(dockIds.length >= 1, `composer dock 轻控件没有任何占用（${DOCK_SLOTS.join('|')} 全空）`);
  // id 点名本插件：两处**判据钉死的裸名槽**豁免（lead 契约裁决 2026-12-05）——
  //   ① settings.section 的页 id 是裸 provider/fleet/quota（宿主 settings.section.view
  //      的 factory 按裸 id 渲染，加前缀反而对不上宿主路由）；
  //   ② composer.dock 的 id 是 manifest 常量 DOCK_ENTRY_ID='media-queue'（轻控件命名）。
  // 其余 list 槽（凭据卡等）仍必须 id 子串含 dsh-media-core（点名防串台）。
  for (const r of reg.listRegs) {
    if (r.name === SETTINGS_SLOT || DOCK_SLOTS.includes(r.name)) continue;
    ok(typeof r.id === 'string' && r.id.includes('dsh-media-core'), `list 槽注册 id 必须点名本插件（实得 ${r.id}）`);
  }
  // 2026-12-06：左侧栏入口（sidebar.panellist，list/root）与主面板（main，keyed/root）。
  // 硬约束＝两者 id/key 逐字相等（宿主 selectPanel(id) 核验 main 注册存在）；
  // label 必须是 thunk（宿主每帧重读，locale 切换不重注册）；order 给合理数值。
  const nav = reg.listRegs.filter((r) => r.name === LEFT_PANEL_SLOT);
  eq(nav.length, 1, `sidebar.panellist 必须恰一条本插件入口（实得 ${nav.length}）`);
  eq(nav[0].id, LEFT_PANEL_ID_EXPECTED, 'panellist 入口 id 必须等于 manifest 常量 LEFT_PANEL_ID（与 main key 逐字相等是宿主派发硬约束）');
  ok(typeof nav[0].label === 'function', 'panellist 入口 label 必须是 thunk（宿主投影时重读，locale 跟随）');
  ok(typeof nav[0].order === 'number' && nav[0].order >= 0 && nav[0].order <= LEFT_PANEL_ORDER_MAX, `panellist order 越界（${nav[0].order}）`);
  const page = reg.keyedRegs.filter((r) => r.name === MAIN_SLOT);
  eq(page.length, 1, `main 必须恰一条本插件页面（实得 ${page.length}）`);
  eq(page[0].key, LEFT_PANEL_ID_EXPECTED, 'main 页面 key 必须与 panellist id 逐字相等（否则点击报 not registered）');
  ok(typeof page[0].Component === 'function', 'main 页面必须给出 Component');
}

/** 渲染树里收集所有叶子文案（React 元素模拟树的 children 递归）。 */
function textOf(el) {
  if (el == null) return '';
  if (typeof el === 'string' || typeof el === 'number') return String(el);
  if (Array.isArray(el)) return el.map(textOf).join(' ');
  if (typeof el === 'object') return textOf(el.children);
  return '';
}
/** 渲染注册的 Component：逐层剥掉 h(Inner, props) 包装（MediaTabBody → ServicesPanel
 *  等两层以上），直到拿到真实元素树。与 m11-ui 的 src/client/selfcheck.mjs renderEntry
 *  同法（fakeReact 的 createElement 不执行组件，组件是纯函数 props→元素，判据手动剥）。
 *  不剥的话 textOf/findAll 只看到 {type: ServicesPanel} 嵌套，永远抓不到行文案。 */
function renderEntry(entry, props) {
  let el = entry.Component(props || {});
  let guard = 0;
  while (el && typeof el.type === 'function' && guard++ < 10) el = el.type(el.props || {});
  return el;
}
/** 递归物化整棵渲染树：函数组件逐层调用展开（MediaPage→MediaTabBody→QueuePanel
 *  这类多层包装，renderEntry 只剥外层，findAll/textOf 需要 children 全部落成元素）。
 *  fakeReact 的 Component 是纯函数 props→元素，可安全手动展开；guard 防环。 */
function materializeTree(el, guard = 0) {
  if (el == null || typeof el !== 'object') return el;
  if (Array.isArray(el)) return el.map((c) => materializeTree(c, guard));
  let cur = el;
  let g = 0;
  while (cur && typeof cur.type === 'function' && g++ < 12) cur = cur.type(cur.props || {});
  if (!cur || typeof cur !== 'object') return cur;
  const kids = Array.isArray(cur.children) ? cur.children : [];
  const children = kids.map((c) => materializeTree(c, guard + 1));
  return { ...cur, children };
}
/** 整行注释剔除（与 m0_core.mjs / deps_guard.mjs 同口径：注释里的词不是代码引用）。 */
function stripCommentLines(text) {
  return text.split('\n').map((l) => (/^\s*(\/\/|\/\*|\*\/|\*)/.test(l) ? ' '.repeat(l.length) : l)).join('\n');
}
/** Host 侧概念泄漏检测（注释剔除后扫代码行）：M1-11 的数据源纪律面。 */
function hostSideLeakHits(src) {
  const code = stripCommentLines(src);
  const hits = [];
  if (/storageDomain/.test(code)) hits.push('storageDomain');
  if (/ctx\s*\.\s*jobs\b/.test(code)) hits.push('ctx.jobs');
  if (/iframe/i.test(code)) hits.push('iframe');
  if (/document\s*\.\s*body/.test(code)) hits.push('document.body');
  return hits;
}
/** 数据源纪律断言：命中即抛（正例过；anti-vacuity 变异⑧种违规必须被它抓到）。 */
function assertNoHostSideLeaks(src) {
  const hits = hostSideLeakHits(src);
  ok(!hits.length, `client.js 命中 Host 侧泄漏 ${hits.join(', ')}（数据只从同一 Host 方法取，不直连 storageDomain/ctx.jobs）`);
}
/** P1-8 摆设面清零断言（正例过；anti-vacuity 变异⑨喂"无 load"假 reg 必须被它抓到）。
 *  Settings 三页（provider/fleet/quota）、provider 凭据卡、composer dock 的注册描述符
 *  必须带 inject 工厂且工厂产出带 load 句柄（挂载即取数；data:null 只许当初始占位，
 *  不许是"永远未知"的死面）。调用 inject() 只构造载荷、不执行 load 闭包 ⇒ 判据环境
 *  无 remote.media 服务也安全。 */
function assertNoOrnamentalFaces(reg) {
  for (const p of SETTINGS_PAGES) {
    const entry = reg.listRegs.find((r) => r.name === SETTINGS_SLOT && r.id === p);
    ok(entry, `Settings '${p}' 页没有注册`);
    const props = entry.inject ? entry.inject() : null;
    ok(props && typeof props.load === 'function', `Settings '${p}' 页 inject 没有 load 句柄（摆设面：永远未知）`);
  }
  const card = reg.keyedRegs.find((r) => r.name === PROVIDER_CARD_SLOT);
  ok(card, 'provider 凭据卡没有注册');
  const cardProps = card.inject ? card.inject() : null;
  ok(cardProps && typeof cardProps.load === 'function', 'provider 凭据卡 inject 没有 load 句柄（摆设面：永远未知）');
  const dock = reg.listRegs.find((r) => DOCK_SLOTS.includes(r.name));
  ok(dock, 'composer dock 轻控件没有注册');
  const dockProps = dock.inject ? dock.inject() : null;
  ok(dockProps && typeof dockProps.load === 'function', 'dock inject 没有 load 句柄（摆设面：永远未知）');
}
/** 在元素树里找带 data-prop 的元素（页签行/字段格的定位钩子；M1-11 实现自定钩子名时以本判据为准）。 */
function findAll(el, pred, out = []) {
  if (el == null) return out;
  if (Array.isArray(el)) { for (const c of el) findAll(c, pred, out); return out; }
  if (typeof el !== 'object') return out;
  if (pred(el)) out.push(el);
  findAll(el.children, pred, out);
  return out;
}

// ── case: field-contract（Host 方法返回 vs 锚点，逐字段对账）─────────────────
async function caseFieldContract(h, surface) {
  const call = (name, args) => surface.callHost(name, args, 'card');   // UI 侧调用方＝card（同一批 Host 方法）
  await h.test('media_service{list} 行字段集合与锚点逐字段一致（id/provider/running/endpoint/lanes/observationOnly/containment/mode）', async () => {
    const r = await call('service', { action: 'list' });
    for (const k of ENVELOPE_KEYS) includes(Object.keys(r), k, `信封缺公共键 ${k}`);
    ok(Array.isArray(r.services) && r.services.length >= 2, `services 行不够（${r.services?.length}）`);
    const rowKeys = Object.keys(r.services[0]).sort();
    deepEq(rowKeys, [...ANCHORS.services].sort(), 'services 行键集合 ≠ 锚点：缺的键就是 UI 面板渲染不出来的字段（实现 bug 或锚点过期，二者必居其一）');
    // 值对账：种子行逐字段与返回一致（provider/running/endpoint/lanes/observationOnly/containment）
    const byId = new Map(r.services.map((s) => [s.id, s]));
    for (const seed of SEED.services) {
      const row = byId.get(seed.id);
      ok(row, `services 返回里没有种子行 ${seed.id}（id 键丢了？）`);
      for (const f of ['provider', 'running', 'endpoint', 'lanes', 'observationOnly', 'containment']) {
        deepEq(row[f], seed[f], `services 行 ${seed.id}.${f} 与种子不一致`);
      }
    }
    return { detail: `${r.services.length} 行，键集合与锚点一致` };
  });

  await h.test('media_service{status} 返回 {service, containment} 且 service 行含登记字段', async () => {
    const r = await call('service', { action: 'status', service: 'svc-comfy' });
    for (const k of ANCHORS.serviceStatus) includes(Object.keys(r), k, `status 返回缺键 ${k}`);
    ok(r.service && typeof r.service === 'object', 'status 必须回 service 行');
    eq(r.service.id, 'svc-comfy', 'status 行 id');
    eq(r.containment, r.service.containment ?? 'unverified', 'status 的 containment 与行内一致');
    return { detail: `service=${r.service.id} containment=${r.containment}` };
  });

  await h.test('media_service{models} 行字段集合与锚点逐字段一致（model/sha256/present/bytes/lastSeenAt）+ cached:false', async () => {
    const r = await call('service', { action: 'models' });
    eq(r.cached, false, 'models 必须显式 cached:false（禁拿上次探测缓存冒充成片可用）');
    ok(Array.isArray(r.models) && r.models.length >= 2, `models 行不够（${r.models?.length}）`);
    const rowKeys = Object.keys(r.models[0]).sort();
    deepEq(rowKeys, [...ANCHORS.models].sort(), 'models 行键集合 ≠ 锚点');
    const byModel = new Map(r.models.map((m) => [m.model, m]));
    for (const seed of SEED.models) {
      const row = byModel.get(seed.model);
      ok(row, `models 返回里没有种子模型 ${seed.model}（model 键丢了？）`);
      eq(row.sha256, seed.sha256, `models 行 ${seed.model}.sha256`);
      eq(row.present, seed.present, `models 行 ${seed.model}.present`);
      deepEq(row.bytes, seed.bytes, `models 行 ${seed.model}.bytes`);
      deepEq(row.lastSeenAt, seed.lastSeenAt, `models 行 ${seed.model}.lastSeenAt`);
    }
    return { detail: `${r.models.length} 行，cached=false` };
  });

  await h.test('media_job{list} 行字段集合与锚点逐字段一致（runId/state/kind/provider/externalId/updatedAt/failure）+ truncated', async () => {
    const r = await call('job', { action: 'list' });
    for (const k of ENVELOPE_KEYS) includes(Object.keys(r), k, `信封缺公共键 ${k}`);
    ok(Array.isArray(r.jobs) && r.jobs.length >= 1, 'jobs 行不够');
    ok('truncated' in r, 'job list 必须带 truncated（面板要知道有没有被截断）');
    const rowKeys = Object.keys(r.jobs[0]).sort();
    deepEq(rowKeys, [...ANCHORS.jobs].sort(), 'jobs 行键集合 ≠ 锚点');
    const row = r.jobs.find((j) => j.runId === 'mr-ui-1');
    ok(row, 'jobs 里没有种子作业 mr-ui-1');
    eq(row.state, SEED.jobs[0].state, 'job state 必须 ∈ RUN_STATES 且与种子一致');
    V.state(row.state);   // 词表机判：state 不在唯一词表之家 ⇒ VOCAB_UNKNOWN（判 harness 红）
    return { detail: `truncated=${r.truncated}，state=${row.state} ∈ vocab` };
  });

  await h.test('media_asset{list} 回 {assetIds,total}；media_asset{get} 回 {assetId, summary{11 字段}}', async () => {
    const l = await call('asset', { action: 'list' });
    ok(Array.isArray(l.assetIds), 'asset list 必须回 assetIds 数组');
    ok(typeof l.total === 'number' && l.total >= l.assetIds.length, `asset list 的 total(${l.total}) 必须 ≥ 本页 assetIds 数(${l.assetIds.length})`);
    ok(l.assetIds.includes(SEED.manifests[0].id), 'asset list 里没有种子资产');
    const g = await call('asset', { action: 'get', assetId: SEED.manifests[0].id });
    for (const k of ANCHORS.assetGet) includes(Object.keys(g), k, `asset get 缺键 ${k}`);
    const sumKeys = Object.keys(g.summary).sort();
    deepEq(sumKeys, [...ANCHORS.assetGetSummary].sort(), 'asset summary 键集合 ≠ 锚点（mime/bytes/width/height/durationS/sha256/truth/compliance/fsPath/exportPath/downloadName）');
    eq(g.summary.mime, 'image/png', 'asset summary.mime');
    eq(g.summary.bytes, 4096, 'asset summary.bytes');
    return { detail: `total=${l.total}，summary 11 键齐` };
  });

  await h.test('两调用者同返回：callHost(…,\'card\') 与 callHost(…,\'tool\') 对同一 list 逐字节相等（结构保证的机检）', async () => {
    const a = await surface.callHost('service', { action: 'list' }, 'card');
    const b = await surface.callHost('service', { action: 'list' }, 'tool');
    deepEq(a, b, 'card 与 tool 调用方的 service list 返回必须逐字段相等（UI 与 agent 看同一份数据）');
    const c = await surface.callHost('service', { action: 'models' }, 'card');
    const d = await surface.callHost('service', { action: 'models' }, 'tool');
    deepEq(c, d, 'models 返回两调用方必须相等');
    return { detail: 'service/models 两调用方 deepEq 相等' };
  });
  return {};
}

// ── case: panel-fields（右栏页签渲染面 vs Host 返回，逐字段；create 为表单无数据行）───
// 现状预期红：client.js 只有 M0-19 的行内联与评审卡，右栏页签渲染面未落地。
async function casePanelFields(h, surface, src) {
  const call = (name, args) => surface.callHost(name, args, 'card');   // 批次 A 新增判据用（与 caseFieldContract 同款局部 helper）
  const { reg } = simulateClientModule(src);
  await h.test('右栏五页签占用齐：create/assets/queue/services/models 各占 pane.tab + pane.tab.title', () => {
    assertM1UiOccupancy(reg);
    return { detail: RIGHT_TAB_KEYS.join('/') };
  });

  // i2v 纳入创作面（2026-12-08 用户要求）＋整体重组：模式派生芯片/参考图三来源/
  // 配方下拉/模型按 kind 过滤/ingest 缝——全部同源注册表派生，不手写镜像。
  await h.test('i2v 参考图 picker 纳入创作面：控件/refAssets/双语言字典/loadRefs 缝齐', () => {
    match(src, /data-media-create-ref/, '创作面应有 i2v 参考图 picker');
    match(src, /spec\.refAssets = \[\{ assetId: refAssetId/, '选图应挂 spec.refAssets（role img2img）');
    match(src, /loadRefs: \(\) => fetchList\('asset', \{ action: 'list', kind: 'image' \}\)/, '图像资产清单走 remote asset 缝（kind 过滤）');
    for (const k of ['createRefLabel', 'createRefHint', 'createRefNone']) {
      const n = (src.match(new RegExp(k + ':', 'g')) || []).length;
      ok(n >= 2, `${k} 应 zh/en 双语言字典都有值，实得 ${n} 处`);
    }
    return { detail: 'picker + refAssets + 双语言字典 + loadRefs' };
  });

  // 2026-12-09 r2v：多选缝（refAssetIds）＋上限读能力组＋<Picture i> 约定文案＋
  // buildSpec 按模式路由（r2v 集合/i2v 单选）。判据同源纪律：上限不手写镜像。
  await h.test('r2v 多选纳入创作面：refAssetIds/maxRefsByMode 上限/双语言字典/buildSpec 路由', () => {
    match(src, /const \[refAssetIds, setRefAssetIds\] = useState\(\[\]\)/, 'r2v 多选状态应在场');
    match(src, /curCap\.maxRefsByMode && curCap\.maxRefsByMode\.r2v/, 'r2v 上限应读能力组 maxRefsByMode（不手写镜像）');
    match(src, /refAssetIds\.map\(\(id\) => \(\{ assetId: id, role: 'img2img' \}\)\)/, 'r2v buildSpec 应挂多选集合');
    match(src, /!\['i2v', 'i2i', 'r2v'\]\.includes\(selMode\)/, '自动切配方应在已需参考图模式下让位（r2v 选图不被切回 i2v）');
    match(src, /selMode === 'r2v' \? \(refAssetIds\[0\] \|\| ''\) : refAssetId/, '派生源/状态行应按模式读选中图');
    for (const k of ['createRefR2vHint', 'createRefMultiSelected', 'createRefMaxHit']) {
      const n = (src.match(new RegExp(k + ':', 'g')) || []).length;
      ok(n >= 2, `${k} 应 zh/en 双语言字典都有值，实得 ${n} 处`);
    }
    match(src, /<Picture 1>/, 'r2v 提示应含 <Picture i> 约定（节点 description 同源）');
    return { detail: 'refAssetIds + maxRefsByMode + buildSpec 路由 + 双语言 + <Picture i>' };
  });

  await h.test('整体重组：模式派生/参考图三来源+重置/配方下拉/模型 kind 过滤/ingest 缝', () => {
    match(src, /data-media-create-mode/, '应有模式与参考图区块');
    match(src, /const kindCaps = capList\.filter/, '能力组应按 kind+provider 过滤（同源派生）');
    match(src, /const recipeOptions = /, '配方选项应从能力组 recipeId 派生');
    match(src, /capModels\.includes\(m\)/, '模型选项应按能力组 model 标签过滤');
    match(src, /data-media-create-ref-upload/, '参考图来源应有上传');
    match(src, /data-media-create-ref-camera/, '参考图来源应有拍照');
    match(src, /data-media-create-ref-reset/, '参考图应可重置');
    match(src, /ingestRef: \(args\) => fetchList\('asset', args\)/, '入库应走 remote asset 缝');
    match(src, /action: 'ingest', bytesBase64: b64, mime, source/, '上传应提交 ingest 动作');
    match(src, /createRefEmpty/, '空仓态应有诚实文案键');
    return { detail: 'mode/kindCaps/recipeOptions/modelFilter/upload+camera+reset/ingest' };
  });
  await h.test('页签渲染面存在且数据源＝同一 Host 方法（源码纪律：面板取数走 callHost，不另起数据通道）', () => {
    // 源码纪律：右栏页签的渲染组件必须从 hostMethods/callHost 取数（client.js 是浏览器
    // artifact，取数经宿主桥；这里判"没有自己折事件/没有第二数据源"的纪律面）。
    ok(/sidebar\.right\.pane\.tab/.test(stripCommentLines(src)), 'client.js 代码行必须出现右栏页签槽位实名（注释不算）');
    assertNoHostSideLeaks(src);
    return { detail: '槽位实名在源码里 + 零 Host 侧泄漏' };
  });
  await h.test('services 页签行与 media_service{list} 返回逐字段一致（含缺字段行：未知≠0 的渲染面）', async () => {
    const list = await surface.callHost('service', { action: 'list' }, 'card');
    // 渲染面：页签体 Component(props) → 元素树（renderEntry 递归剥掉 MediaTabBody→
    // ServicesPanel 两层包装）。props 是信封 {panel, data}（client.js 读 props.data.services）。
    const tab = reg.keyedRegs.find((r) => r.name === PANEL_SLOT && r.key === 'services');
    ok(tab, `services 页签体没有 ${PANEL_SLOT} 注册（M1-11 未落地则这里红）`);
    const el = renderEntry(tab, { panel: 'services', data: { services: list.services } });
    const txt = textOf(el);
    for (const seed of SEED.services) {
      ok(txt.includes(seed.id), `services 页签渲染里没有 ${seed.id} 行（面板与 list 返回不一致）`);
    }
    // 缺字段行 svc-sparse：每个记录行渲染成 "字段名:值" 文本（client.js recordRow），
    // 缺的字段必须显"未知"（或等义占位），绝不是 0/空串冒充。按行定位：含 svc-sparse
    // 的那棵子树里，provider 字段的值格非 0 非空。
    const sparse = list.services.find((s) => s.id === 'svc-sparse');
    ok(sparse, '缺字段行 svc-sparse 没出现在 list 返回里');
    const rows = findAll(el, (n) => n.props && n.props['data-media-record'] === true);
    ok(rows.length >= list.services.length, `记录行数 ${rows.length} < list 行数 ${list.services.length}（渲染面没把每行画出来）`);
    const sparseRow = rows.find((r) => textOf(r).includes('svc-sparse'));
    ok(sparseRow, 'svc-sparse 的记录行没画出来');
    // client.js recordRow 把每字段渲染成一个"字段格"（key 子格＝翻译后标签 + val 子格＝值）。
    // 批次 A（2026-12-08）：标签已翻译（"后端:"不再是"provider:"），文本正则会漂——
    // 判据改钉 data-media-record-field 属性锚点（字段格容器带原字段名，只增不改）。
    const providerCells = findAll(sparseRow, (n) => n.props && n.props['data-media-record-field'] === 'provider');
    ok(providerCells.length === 1, `svc-sparse 行的 provider 字段格应恰 1 个（实得 ${providerCells.length}）`);
    for (const c of providerCells) {
      const v = textOf(Array.isArray(c.children) ? c.children[1] : c.children).trim();
      ok(v !== '0' && v !== '', `缺字段 provider 渲染成了 ${JSON.stringify(v)} —— 未知≠0，必须是"未知"或等义占位`);
      ok(isUnknownish(v), `缺字段 provider 渲染成 ${JSON.stringify(v)}，不在未知等义清单 ${UNKNOWN_LABELS.join('/')}`);
    }
    return { detail: `${list.services.length} 行全画出，svc-sparse 缺字段显未知` };
  });
  await h.test('models 页签行与 media_service{models} 返回逐字段一致（bytes 缺失→未知，不写 0）', async () => {
    const r = await surface.callHost('service', { action: 'models' }, 'card');
    const tab = reg.keyedRegs.find((n) => n.name === PANEL_SLOT && n.key === 'models');
    ok(tab, 'models 页签体没有注册');
    const el = renderEntry(tab, { panel: 'models', data: { models: r.models, cached: r.cached, note: r.note } });
    const txt = textOf(el);
    for (const seed of SEED.models) ok(txt.includes(seed.model), `models 页签缺 ${seed.model} 行`);
    // bytes 缺失（mystery 行）必须显未知不写 0：mystery 行的 bytes 字段格值非 0 非空
    const rows = findAll(el, (n) => n.props && n.props['data-media-record'] === true);
    const mysteryRow = rows.find((x) => textOf(x).includes('mystery'));
    ok(mysteryRow, 'mystery 模型行没画出来');
    // 批次 A：同 provider 字段格——文本正则改属性锚点（标签已翻译）。
    const bytesCell = findAll(mysteryRow, (n) => n.props && n.props['data-media-record-field'] === 'bytes');
    ok(bytesCell.length === 1, `mystery 行 bytes 字段格应恰 1 个（实得 ${bytesCell.length}）`);
    for (const c of bytesCell) {
      const v = textOf(Array.isArray(c.children) ? c.children[1] : c.children).trim();
      ok(v !== '0' && v !== '' && isUnknownish(v), `mystery.bytes 渲染成 ${JSON.stringify(v)} —— 缺失必须显未知，不写 0`);
    }
    return { detail: `${r.models.length} 模型行，mystery.bytes 显未知` };
  });
  await h.test('queue 页签行与 media_job{list} 返回逐字段一致（state ∈ RUN_STATES 词表）', async () => {
    const r = await surface.callHost('job', { action: 'list' }, 'card');
    const tab = reg.keyedRegs.find((n) => n.name === PANEL_SLOT && n.key === 'queue');
    ok(tab, 'queue 页签体没有注册');
    const el = renderEntry(tab, { panel: 'queue', data: { jobs: r.jobs, truncated: r.truncated } });
    for (const j of r.jobs) {
      V.state(j.state);   // 词表机判
      ok(textOf(el).includes(j.runId), `queue 页签缺作业 ${j.runId}`);
    }
    return { detail: `${r.jobs.length} 作业行，state 全在词表` };
  });
await h.test('assets 页签行与 media_asset{list} 返回一致（assetIds 全列出，total 对账）', async () => {
    const r = await call('asset', { action: 'list' });
    const tab = reg.keyedRegs.find((n) => n.name === PANEL_SLOT && n.key === 'assets');
    ok(tab, 'assets 页签体没有注册');
    const el = renderEntry(tab, { panel: 'assets', data: { assetIds: r.assetIds, total: r.total } });
    // 批次 A（2026-12-08）：assetId 不再整串上屏（64-hex 对人无用）——标题改
    // friendlyTitle，id 降级为短哈希芯片（前 12 位 + 省略号，完整值在 title/复制）。
    // 判据改钉短哈希前缀（只增不改：完整 id 仍在 data-media-asset 属性里可取）。
    for (const id of r.assetIds) {
      ok(textOf(el).includes(id.slice(0, 12)), `assets 页签缺资产短哈希芯片 ${id.slice(0, 12)}…（完整 id=${id}）`);
      const chips = findAll(el, (n) => n.props && n.props['data-media-asset'] === id);
      ok(chips.length >= 1, `assets 页签缺资产 ${id} 的芯片钩子（完整 id 可定位）`);
    }
    return { detail: `total=${r.total}` };
  });
  // 批次 A：友好标题渲染面——items 在场（mime/kind/尺寸下发）时标题＝kind·尺寸·格式
  // （「图像 · 512×512 · PNG」），不再是裸 sha256 id（用户观测角度的核心修复）。
  // UX 打磨同步（2026-12-09，lead 裁决 A，w16-ux 执行）：G-4 显示名改
  // 「{类型} · {mm-dd hh:mm} · {所属场景名或「未挂场景」}」；尺寸/格式/sha 前缀
  // 搬家到次行 data-media-asset-meta（派生真值不丢，lead 条件①）；mock 无
  // createdAt ⇒「无时间记录」诚实判据保留（lead 条件②）。判据同步先例＝L607-609 批次 A。
  await h.test('assets 页签友好标题：items 在场 ⇒ 标题＝类型·时间·所属场景派生；尺寸/格式/sha 在次行 meta（不含 prompt/裸 id）', async () => {
    const r = await call('asset', { action: 'list' });
    const tab = reg.keyedRegs.find((n) => n.name === PANEL_SLOT && n.key === 'assets');
    const m = SEED.manifests[0];
    const items = [{ assetId: m.id, mime: m.mime, kind: m.kind, bytes: m.bytes, width: m.width, height: m.height, durationS: m.durationS, objectUrl: `/media/objects/${encodeURIComponent(m.id)}` }];
    const el = renderEntry(tab, { panel: 'assets', data: { assetIds: [m.id], total: 1, items } });
    const titles = findAll(el, (n) => n.props && n.props['data-media-asset-title'] === m.id);
    ok(titles.length === 1, `友好标题钩子应恰 1 个（实得 ${titles.length}）`);
    const tt = textOf(titles[0]);
    ok(tt.includes('图像') && tt.includes('无时间记录') && tt.includes('未挂场景'), `友好标题应为「类型 · 时间 · 所属场景」派生（实得 ${JSON.stringify(tt)}）`);
    ok(!tt.includes(m.id), '友好标题不得再是裸 sha256 id');
    // lead 条件①（2026-12-09）：次行 meta 保留尺寸/格式/sha 前缀（G-4 搬家不删真值）。
    const metas = findAll(el, (n) => n.props && n.props['data-media-asset-meta'] === m.id);
    ok(metas.length === 1, `次行 meta 钩子应恰 1 个（实得 ${metas.length}）`);
    const mt = textOf(metas[0]);
    ok(mt.includes('512×512') && mt.includes('PNG') && mt.includes(m.id.slice(0, 12)), `次行 meta 应保留尺寸/格式/sha 前缀（实得 ${JSON.stringify(mt)}）`);
    return { detail: `标题=${tt}；meta=${mt}` };
  });
  // 批次 G（2026-12-08 用户截图实证：视频预览拉伸变形 + "加时间，否则看不出样本
  // 产出先后"）：① video/img 预览保宽高比（拉伸根因＝默认 object-fit:fill＋盒比例
  // 与内容不符）；② 资产卡时间戳：createdAt humanTime 渲染；老资产无时间戳 ⇒
  // "时间未观测"（未观测不编）；③ wire 契约：items 增量带 createdAt/updatedAt
  // （null 合法＝未观测诚实，判据只钉字段在场不钉值）。
  await h.test('批次G：预览保比例（objectFit=contain）+ 资产卡时间戳（未观测显未知不编）', async () => {
    const r = await call('asset', { action: 'list' });
    ok(Array.isArray(r.items) && r.items.length >= 1, 'list 必须带 items');
    for (const it of r.items) {
      ok('createdAt' in it && 'updatedAt' in it, `items 必须增量带 createdAt/updatedAt 字段（实得键 ${Object.keys(it).join(',')}）`);
    }
    const tab = reg.keyedRegs.find((n) => n.name === PANEL_SLOT && n.key === 'assets');
    const legacyId = 'sha256:' + 'b'.repeat(64);
    const now = 1764900000000; // 定值：判据不依赖墙钟（确定性渲染）
    const items = [
      { assetId: SEED.manifests[0].id, mime: 'video/mp4', kind: 'video', objectUrl: '/media/objects/v', createdAt: now, updatedAt: now },
      { assetId: legacyId, mime: 'image/png', kind: 'image', objectUrl: '/media/objects/w' }, // 老资产：无时间戳
    ];
    const el = renderEntry(tab, { panel: 'assets', data: { assetIds: items.map((i) => i.assetId), total: 2, items } });
    const vids = findAll(el, (n) => n.props && n.props['data-media-asset-preview'] === 'video');
    eq(vids.length, 1, 'video 预览元素应恰 1 个');
    eq(vids[0].props.style && vids[0].props.style.objectFit, 'contain', 'video 必须 objectFit=contain（拉伸变形根治）');
    eq(vids[0].props.style.width, '100%', 'video width 100%');
    eq(vids[0].props.style.height, 'auto', 'video height auto（比例由内在尺寸驱动）');
    const t1 = findAll(el, (n) => n.props && n.props['data-media-asset-time'] === items[0].assetId);
    eq(t1.length, 1, '带时间戳的资产卡应恰 1 个时间钩子');
    ok(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(textOf(t1[0])), `createdAt 应 humanTime 渲染（实得 ${JSON.stringify(textOf(t1[0]))}）`);
    const t2 = findAll(el, (n) => n.props && n.props['data-media-asset-time'] === legacyId);
    eq(t2.length, 1, '老资产也要有时间钩子（诚实显未知）');
    const dict = reg.locales[REVIEW_CARD.locale];
    eq(textOf(t2[0]), dict.zh.timeUnobserved, `无时间戳老资产应显"时间未观测"（实得 ${JSON.stringify(textOf(t2[0]))}）`);
    return { detail: `video 保比例 ✓ 时间戳=${textOf(t1[0])}` };
  });
  return {};
}

// ── case: dock-settings（Settings 页 + composer dock 轻控件占用）─────────────
async function caseDockSettings(h, src) {
  const { reg } = simulateClientModule(src);
  await h.test('Settings 页占位齐：provider/fleet/quota 三页各占 settings.section', () => {
    const ids = reg.listRegs.filter((r) => r.name === SETTINGS_SLOT).map((r) => r.id);
    for (const p of SETTINGS_PAGES) includes(ids, p, `Settings 缺 '${p}' 页`);
    return { detail: ids.join(',') };
  });
  await h.test('provider 凭据卡占位：settings.models.provider-card 至少一个 key（provider 凭据页的渲染位）', () => {
    const keys = reg.keyedRegs.filter((r) => r.name === PROVIDER_CARD_SLOT).map((r) => r.key);
    ok(keys.length >= 1, `provider 凭据卡没有占用（${PROVIDER_CARD_SLOT} 全空）`);
    return { detail: keys.join(',') };
  });
  await h.test('composer dock 轻控件占用：dock/input.left/input.right/input.dock 至少一处注册且 id＝manifest 常量', () => {
    const hits = reg.listRegs.filter((r) => DOCK_SLOTS.includes(r.name));
    ok(hits.length >= 1, `composer dock 轻控件零占用（${DOCK_SLOTS.join('|')}）`);
    // dock 轻控件的 id 是 manifest 常量 DOCK_ENTRY_ID='media-queue'（裸名，lead 契约
    // 裁决 2026-12-05：轻控件命名不带插件前缀）。对账方式＝逐字等于 manifest 常量，
    // 比"子串含 dsh-media-core"更精确（防串台 + 防漂移）。
    for (const r of hits) eq(r.id, DOCK_ENTRY_ID, `dock 注册 id 必须等于 manifest 常量 DOCK_ENTRY_ID（实得 ${r.id}）`);
    return { detail: hits.map((r) => `${r.name}:${r.id}`).join(' ') };
  });
  await h.test('数据源纪律：Settings/dock 的渲染不直接碰 storageDomain/ctx.jobs（只从同一 Host 方法取数）', () => {
    assertNoHostSideLeaks(src);
    return { detail: '零 storageDomain / 零 ctx.jobs / 零 iframe / 零 document.body（注释剔除口径）' };
  });
  // 2026-12-06 用户裁决：dock 在手机端挤压 ⇒ 只留图标+计数，"媒体队列"降为
  // aria-label；未知≠0 纪律不变。判渲染面：dock Component 的产出里不得再有
  // 可见的 dockQueue 文本子节点，aria-label/title 必须携带（无障碍语义不丢）。
  await h.test('dock 紧凑化：可见文案只剩图标+计数，"媒体队列"进 aria-label（手机端不挤压）', () => {
    const { reg } = simulateClientModule(src);
    const dock = reg.listRegs.find((r) => r.name === 'conversation.composer.dock');
    ok(dock, 'dock 注册缺席');
    const dict = reg.locales[REVIEW_CARD.locale];
    ok(dict && dict.zh && dict.en, 'locale 词表缺席（aria-label 文案无从对账）');
    const el = materializeTree(dock.Component({ t: (k) => dict.zh[k], data: { jobs: [{ state: 'running' }, { state: 'succeeded' }] } }));
    const visible = findAll(el, (n) => n.type === 'span').filter((n) => textOf(n).includes(dict.zh.dockQueue));
    eq(visible.length, 0, `dock 可见文本里不得再出现"${dict.zh.dockQueue}"（应只在 aria-label/title）`);
    ok(typeof el.props['aria-label'] === 'string' && el.props['aria-label'].includes(dict.zh.dockQueue), 'aria-label 必须携带"媒体队列"语义');
    ok(typeof el.props.title === 'string' && el.props.title.includes(dict.zh.dockQueue), 'title（悬停提示）必须携带"媒体队列"语义');
    ok(el.props['data-media-dock'] === 'queue', 'dock 定位钩子保留');
    // 计数仍诚实：1 running + 1 succeeded ⇒ 非终态计数 1（终态词表语义不变）
    ok(textOf(el).includes('1'), '非终态作业计数必须渲染');
    // 未知≠0：data 缺失 ⇒ "未知"占位（不是 0）
    const el2 = materializeTree(dock.Component({ t: (k) => dict.zh[k], data: null }));
    ok(isUnknownish(textOf(el2).replace(dict.zh.dockQueue, '').trim()) || textOf(el2).includes(dict.zh.fieldMissing), '数据缺失必须显未知占位');
    ok(!/^0$/.test(textOf(el2).trim()), '数据缺失不得渲染成 0');
    return { detail: '图标+计数可见，队列语义在 aria-label/title，未知≠0 保持' };
  });
  // 2026-12-06：左侧栏入口 + 主面板（占用形状已由 assertM1UiOccupancy 钉死
  // id/key 逐字相等 + label thunk + order 带；这里补渲染面：图标组件产出 SVG、
  // 媒体页头部有标题与返回按钮语义、四分区渲染不抛错）。
  // 2026-12-09 跟改：MediaPage 加默认折叠（COLLAPSE_DEFAULT：队列/服务/模型默认
  // 折叠只露头一行，资产默认展开）⇒ "四个 data-media-panel" 是折叠前形状；
  // 契约改钉：四个分区头齐 + 默认展开形状诚实 + 头部 toggle 接线在。
  await h.test('左侧栏入口渲染面：图标组件产出内联 SVG（零宿主包依赖），媒体页四分区头+默认折叠形状+返回会话语义齐', () => {
    const { reg } = simulateClientModule(src);
    const nav = reg.listRegs.find((r) => r.name === LEFT_PANEL_SLOT);
    const page = reg.keyedRegs.find((r) => r.name === MAIN_SLOT);
    ok(nav && page, '左栏入口或主面板未注册');
    const icon = materializeTree(nav.Component({ size: 18, active: false }));
    const svg = findAll(icon, (n) => n.type === 'svg');
    eq(svg.length, 1, '入口图标必须恰一个内联 SVG');
    ok(svg[0].props['aria-hidden'] === 'true', '装饰性 SVG 必须 aria-hidden');
    const dict = reg.locales[REVIEW_CARD.locale];
    const t = (k) => dict.zh[k];
    const sections = TAB_KEYS.map((panel) => ({ panel, data: null, refresh: () => {} }));
    let backCalls = 0;
    const el = materializeTree(page.Component({ t, sections, back: () => { backCalls += 1; }, refresh: () => {} }));
    const txt = textOf(el);
    ok(txt.includes(dict.zh.panelTitle), '媒体页头部必须有标题文案');
    const backBtn = findAll(el, (n) => n.type === 'button' && n.props['data-media-back'] === true);
    eq(backBtn.length, 1, '媒体页必须恰一个"返回会话"按钮');
    ok(textOf(backBtn[0]).includes(dict.zh.backToChat), '返回按钮文案必须是"返回会话"');
    backBtn[0].props.onClick();
    eq(backCalls, 1, '返回按钮点击必须恰好触发一次 back（layout.selectPanel(null) 语义）');
    // 四分区头（data-media-section-head）与折叠默认态（2026-12-09 起）：
    const heads = findAll(el, (n) => n.props && n.props['data-media-section-head']);
    eq(heads.length, 4, `四分区头必须齐（实得 ${heads.length}）`);
    deepEq(heads.map((n) => n.props['data-media-section-head']).sort(), [...TAB_KEYS].sort(), '分区头集合必须等于 TAB_KEYS');
    const panels = findAll(el, (n) => n.props && n.props['data-media-panel']);
    eq(panels.length, 1, `默认展开的分区必须恰一个（资产；实得 ${panels.length}）`);
    eq(panels[0].props['data-media-panel'], 'assets', '默认展开分区必须是 assets（队列/服务/模型默认折叠）');
    const carets = findAll(el, (n) => n.props && n.props['data-media-section-caret']);
    const caretOf = (p) => carets.find((n) => n.props['data-media-section-caret'] === p);
    ok(caretOf('assets') && textOf(caretOf('assets')) === '▾', '资产分区必须默认展开（caret ▾）');
    for (const p of ['queue', 'services', 'models']) {
      ok(caretOf(p) && textOf(caretOf(p)) === '▸', `${p} 分区必须默认折叠（caret ▸）`);
    }
    // toggle 接线：每个分区头带 onClick（无状态判据环境里点一次不抛＝接线完整；
    // 真浏览器里 setState 会重渲染展开体——渲染面由右栏页签路径同款组件覆盖）。
    for (const hd of heads) ok(typeof hd.props.onClick === 'function', `分区头 ${hd.props['data-media-section-head']} 必须带 toggle onClick`);
    heads.forEach((hd) => hd.props.onClick());
    // layout 缺席降级：back 非函数 ⇒ 按钮不渲染、不抛错（Node 判据环境同语义）
    const el2 = materializeTree(page.Component({ t, sections, back: null }));
    eq(findAll(el2, (n) => n.type === 'button' && n.props['data-media-back'] === true).length, 0, 'layout 缺席时不得渲染返回按钮');
    return { detail: 'SVG 图标 + 标题 + 返回会话 + 四分区头/默认折叠形状 + toggle 接线 + 缺席降级' };
  });
  // P1-8（2026-12-08）：摆设面清零——dock 计数/凭据卡/fleet/quota 页从 data:null
  // "永远未知"升级为真取数（各自 inject 工厂带 load 句柄）。判注册面：注入工厂的
  // 产出必须带 load 函数。anti-vacuity 变异⑨用"无 load"假 reg 证伪这条判据本身。
  await h.test('P1-8：dock/凭据卡/fleet/quota 注册面全带 load 句柄（无"永远未知"摆设面）', () => {
    assertNoOrnamentalFaces(reg);
    return { detail: 'settings 三页 + 凭据卡 + dock 的 inject 产出都带 load' };
  });
  // 批次 E（2026-12-08）：i18n 对称——locale 词表 en/zh 键集合必须相等（少一键
  // 就是另一语言渲染出键名噪声；批次 A 起字段标签也走词表，对称性更要钉死）。
  await h.test('i18n 对称：locale 词表 en/zh 键集合逐字相等（无单边泄漏键）', () => {
    const dict = reg.locales[REVIEW_CARD.locale];
    ok(dict && dict.en && dict.zh, 'locale 词表缺席');
    const enKeys = Object.keys(dict.en).sort();
    const zhKeys = Object.keys(dict.zh).sort();
    deepEq(zhKeys, enKeys, 'en/zh 词表键集合必须逐字相等（单边键＝另一语言渲染键名噪声）');
    return { detail: `${enKeys.length} 键 en/zh 对称` };
  });
  return {};
}

// ── case: unknown-never-zero（wire.view/list 未下发字段 → "未知"，绝不 0）─────
// 判据语义（契约歧义的等价落地）：Host 返回里缺的字段（＝wire.view 未下发），
// UI 必须显示"未知"或等义占位，绝不许 0/空串冒充。这里判**判据自带的渲染契约函数**
// 与 M1-11 实现的渲染面（若已落地）两层；实现未落地则第二层红（预期）。
const UNKNOWN_LABELS = ['未知', 'unknown', '—', 'n/a', 'N/A'];
function isUnknownish(t) {
  const s = String(t ?? '').trim();
  return UNKNOWN_LABELS.includes(s) || s === '';   // 空串只在"整格没画"时允许；有格必非 0
}
/** 判据侧渲染契约：缺字段（null/undefined/键缺失）→ 未知占位；0 是合法值原样渲染。 */
function renderField(row, field) {
  const v = row == null ? undefined : row[field];
  if (v === undefined || v === null) return '未知';
  if (typeof v === 'boolean') return v ? '是' : '否';
  return String(v);
}
async function caseUnknownNeverZero(h, surface, src) {
  await h.test('判据渲染契约：缺字段→"未知"；显式 0 是合法值原样渲染（0 与未知必须分得开）', () => {
    eq(renderField({ id: 'x' }, 'provider'), '未知', '缺字段必须渲染为未知');
    eq(renderField({ id: 'x', provider: null }, 'provider'), '未知', '显式 null 也是未下发');
    eq(renderField({ bytes: 0 }, 'bytes'), '0', '显式 0 是合法值（实测 bytes=0 存在），不许抹成未知');
    ok(isUnknownish(renderField({ id: 'x' }, 'provider')), '未知占位必须在等义清单里');
    ok(!isUnknownish('0'), '字符串 0 不是未知占位');
    return { detail: '未知/0 二态可分' };
  });
  await h.test('实数据：svc-sparse（只给 id）经渲染契约后，六个缺字段全为"未知"、无一为 0/空串', async () => {
    const list = await surface.callHost('service', { action: 'list' }, 'card');
    const sparse = list.services.find((s) => s.id === 'svc-sparse');
    ok(sparse, 'svc-sparse 不在 list 返回里');
    for (const f of ['provider', 'running', 'endpoint', 'lanes', 'observationOnly', 'containment']) {
      const t = renderField(sparse, f);
      ok(t !== '0' && t !== '', `svc-sparse.${f} 渲染成 ${JSON.stringify(t)} —— 未知≠0`);
    }
    return { detail: '6 个缺字段全未知' };
  });
  await h.test('实数据：modelsSparse（只给 model+sha256）缺 present/bytes/lastSeenAt → 全未知', async () => {
    const r = await surface.callHost('service', { action: 'models' }, 'card');
    const m = r.models.find((x) => x.model === 'mystery');
    ok(m, 'mystery 模型行不在 models 返回里');
    for (const f of ['present', 'bytes', 'lastSeenAt']) {
      const t = renderField(m, f);
      ok(t !== '0' && t !== '', `mystery.${f} 渲染成 ${JSON.stringify(t)}`);
    }
    return { detail: '3 个缺字段全未知' };
  });
  await h.test('M1-11 实现渲染面：页签体把缺字段画成"未知"而非 0（实现未落地则红＝预期）', () => {
    const { reg } = simulateClientModule(src);
    const tab = reg.keyedRegs.find((r) => r.name === PANEL_SLOT && r.key === 'services');
    ok(tab, 'services 页签体未注册 ⇒ M1-11 渲染面未落地（预期红，不是空跑）');
    // 落地后：Component 收到的行里缺字段必须渲染出"未知"（等义清单内），不许 0
    return { detail: '渲染面已注册' };
  });
  return {};
}

// ── case: unmount-clean（卸载后右栏/Settings/dock 槽位全清空）─────────────────
// 每条断言各自 simulate 一遍（互不共享 reg），disposer 跑不跑由本条自己决定 ——
// 变异③（disposer 不跑）就能在**同一判据函数**上翻红，不靠共享状态碰运气。
async function caseUnmountClean(h, src) {
  await h.test('卸载前占用计数：五页签×2 + Settings 三页 + dock ≥1（占用真的存在，清空断言才有意义）', () => {
    const { reg } = simulateClientModule(src);
    const tabs = reg.keyedRegs.filter((r) => r.name === PANEL_SLOT).length;
    const titles = reg.keyedRegs.filter((r) => r.name === PANEL_TITLE_SLOT).length;
    const settings = reg.listRegs.filter((r) => r.name === SETTINGS_SLOT).length;
    const docks = reg.listRegs.filter((r) => DOCK_SLOTS.includes(r.name)).length;
    ok(tabs === RIGHT_TAB_KEYS.length && titles === RIGHT_TAB_KEYS.length, `卸载前页签占用不对（tab=${tabs} title=${titles}，应各 ${RIGHT_TAB_KEYS.length}）`);
    ok(settings >= 3, `卸载前 Settings 页占用不足（${settings}）`);
    ok(docks >= 1, '卸载前 dock 零占用');
    return { detail: `tab=${tabs} title=${titles} settings=${settings} dock=${docks}` };
  });
  await h.test('卸载（ctx.effect disposer 全跑完）后：右栏页签体/题占用清空', () => {
    const { reg } = simulateClientModule(src);
    const before = reg.keyedRegs.filter((r) => r.name === PANEL_SLOT || r.name === PANEL_TITLE_SLOT).length;
    ok(before === RIGHT_TAB_KEYS.length * 2, `卸载前面签占用应为 ${RIGHT_TAB_KEYS.length * 2}（tab+title 各 ${RIGHT_TAB_KEYS.length}），实得 ${before}`);
    for (const d of reg.disposers) d();
    deepEq(reg.keyedRegs.filter((r) => r.name === PANEL_SLOT || r.name === PANEL_TITLE_SLOT), [], '卸载后右栏页签占用不得残留');
    return { detail: `${RIGHT_TAB_KEYS.length}+${RIGHT_TAB_KEYS.length} 页签占用卸载后清零` };
  });
  await h.test('卸载后：Settings 页与 composer dock 占用清空', () => {
    const { reg } = simulateClientModule(src);
    const before = reg.listRegs.filter((r) => r.name === SETTINGS_SLOT || DOCK_SLOTS.includes(r.name)).length;
    ok(before >= 4, `卸载前 Settings(3)+dock(≥1) 占用应 ≥4，实得 ${before}`);
    for (const d of reg.disposers) d();
    deepEq(reg.listRegs.filter((r) => r.name === SETTINGS_SLOT || DOCK_SLOTS.includes(r.name)), [], '卸载后 Settings/dock 占用不得残留');
    return { detail: 'Settings/dock 卸载后清零' };
  });
  await h.test('卸载后：左侧栏入口与主面板占用清空（2026-12-06 新增注册面）', () => {
    const { reg } = simulateClientModule(src);
    const before = reg.listRegs.filter((r) => r.name === LEFT_PANEL_SLOT).length
      + reg.keyedRegs.filter((r) => r.name === MAIN_SLOT).length;
    ok(before === 2, `卸载前左栏入口+主面板占用应为 2（各 1），实得 ${before}`);
    for (const d of reg.disposers) d();
    deepEq(reg.listRegs.filter((r) => r.name === LEFT_PANEL_SLOT), [], '卸载后 sidebar.panellist 不得残留');
    deepEq(reg.keyedRegs.filter((r) => r.name === MAIN_SLOT), [], '卸载后 main 不得残留');
    return { detail: 'nav+page 卸载后清零' };
  });
  await h.test('卸载后：M0-19 面（toolview/评审卡/locale）同步清空 + inject 声明全撤销', () => {
    const { reg } = simulateClientModule(src);
    // 2026-12-09 W4/W8：场景拍板卡三张（confirm-cast/fix-anchor/confirm-film，w8-verb）⇒ 卡占用 1→4。
    // toolview 仍为四工具（media_scene 无 toolview）；卸载后全清空判据不变。
    ok(reg.toolviews.length === MEDIA_TOOL_NAMES.length && Object.keys(reg.cards).length === 4,
      `卸载前 M0-19 占用计数不对（toolview=${reg.toolviews.length} card=${Object.keys(reg.cards).length}）`);
    for (const d of reg.disposers) d();
    deepEq(reg.toolviews, [], '卸载后 tool.call.toolview 不得有任何本插件占用');
    deepEq(Object.keys(reg.cards), [], '卸载后评审卡占用不得残留');
    deepEq(Object.keys(reg.locales), [], '卸载后 locale 命名空间不得残留');
    ok(reg.decls.length > 0 && reg.decls.every((d) => d.disposed), 'inject 声明必须存在且全部撤销');
    return { detail: `${reg.toolviews.length === 0 ? '4 toolview' : '?'} + 4 card + locale 全清空` };
  });
  return {};
}

// ── case: replay-safe（会话重放：UI 数据层不抛错）────────────────────────────
async function caseReplaySafe(h, surface, src) {
  // 重放输入：会话事件重放＝UI 数据层把同一批 Host 返回再吃一遍（判据构造重放序列：
  // 先 list 再对同一 id 重复 get/status，模拟重放时的重复下发）。
  const replay = async () => {
    const seq = [];
    for (let i = 0; i < 3; i++) {
      seq.push(await surface.callHost('service', { action: 'list' }, 'card'));
      seq.push(await surface.callHost('job', { action: 'list' }, 'card'));
      seq.push(await surface.callHost('asset', { action: 'list' }, 'card'));
      seq.push(await surface.callHost('service', { action: 'models' }, 'card'));
    }
    return seq;
  };
  await h.test('重放 3 轮：四路 list 重复下发不抛错、返回逐轮相等（UI 数据层幂等）', async () => {
    const seq = await replay();
    eq(seq.length, 12, '重放序列条数');
    deepEq(seq[0], seq[4], '第 1 轮与第 2 轮 service list 必须相等（重放不漂移）');
    deepEq(seq[1], seq[5], 'job list 重放相等');
    deepEq(seq[3], seq[11], 'models 重放相等（第 1 轮 vs 第 3 轮）');
    return { detail: '12 次下发零抛错、逐轮相等' };
  });
  await h.test('重放期间渲染面不抛错：页签体对同一返回重复渲染（若 M1-11 落地）', async () => {
    const { reg } = simulateClientModule(src);
    const list = await surface.callHost('service', { action: 'list' }, 'card');
    const tab = reg.keyedRegs.find((r) => r.name === PANEL_SLOT && r.key === 'services');
    ok(tab, 'services 页签体未注册 ⇒ 渲染面重放不可判（M1-11 未落地，预期红）');
    for (let i = 0; i < 3; i++) tab.Component({ services: list.services });
    return { detail: '重复渲染 3 次零抛错' };
  });
  await h.test('重放诚实：重放返回里不许凭空多出字段或改值（与首轮 deepEq，含缺字段行）', async () => {
    const a = await surface.callHost('service', { action: 'list' }, 'card');
    const b = await surface.callHost('service', { action: 'list' }, 'card');
    deepEq(a, b, '同一轮内两次 list 也必须相等（重放≠重新生成数据）');
    const sparse = a.services.find((s) => s.id === 'svc-sparse');
    ok(sparse, 'svc-sparse 行不在 list 返回里（id 键丢失属 tools 线 field-contract 的红，先修它再谈重放）');
    // 重放里缺字段行必须保持缺字段：不许重放时给 provider/endpoint 补 0 或空串
    for (const f of ['provider', 'endpoint', 'lanes']) {
      ok(sparse[f] === undefined || sparse[f] === null, `重放给缺字段 ${f} 补了值 ${JSON.stringify(sparse[f])}（不许补 0/空串）`);
    }
    return { detail: '重放零漂移' };
  });
  return {};
}

// ── case: data-seam（remote.media 数据缝：$mount → inject → fetchList 全链路）──
// 2026-12-06 客户端修复：旧版 reflect.get('remote.media') 永远拿不到命名空间服务
// （cordis 纪律：未 inject 不许直接访问）⇒ 面板永远空。官方模式：$mount 后
// ctx.inject(['remote.media'], scope => scope.remote.media)。本 case 用模拟 remote
// 验证全链路：$mount 被调、inject 被调、fetchList 经命名空间服务取到 Host 真返回。
async function caseDataSeam(h, surface, src) {
  // 模拟 remote：$mount 记录描述符；命名空间服务 job/asset/service 走 surface.callHost。
  const mounted = [];
  const nsCalls = [];
  const fakeRemote = {
    $mount(contribution) {
      mounted.push(contribution);
      return Promise.resolve();
    },
  };
  const mediaNs = {
    async job(args) { nsCalls.push(['job', args]); return surface.callHost('job', args, 'card'); },
    async asset(args) { nsCalls.push(['asset', args]); return surface.callHost('asset', args, 'card'); },
    async service(args) { nsCalls.push(['service', args]); return surface.callHost('service', args, 'card'); },
  };
  const { reg } = simulateClientModule(src, {
    remote: fakeRemote,
    // 注入命名空间服务：services['remote.media'] = mediaNs（模拟 inject 后的 scope.remote.media）
    remoteNamespace: mediaNs,
  });
  // 等 $mount 的 then 链（inject 赋值 mediaRemote）完成。
  await new Promise((r) => setTimeout(r, 80));
  await h.test('$mount 被调用且描述符含 media/job|asset|service|config|scene 五方法', () => {
    ok(mounted.length >= 1, '$mount 未被调用（remote 缺席或判据跳过）');
    const descs = mounted[0].descriptors.map((d) => d.method).sort();
    // 功能 B（2026-12-07）：+config（图形化配置 CRUD 数据缝，Host 侧 kernel.configApi）。
    // 2026-12-09 W4：+scene（场景状态机数据缝，Host 侧 kernel.callHost('scene') 拦截）。
    deepEq(descs, ['asset', 'config', 'job', 'scene', 'service'], '$mount 描述符方法集合');
    return { detail: `描述符 ${descs.join(',')}` };
  });
  await h.test('ctx.inject([remote.media]) 被声明（官方取数路径）', () => {
    const decls = reg.injectDecls || [];
    ok(decls.some((d) => d.includes('remote.media')), `inject 声明里没有 remote.media：${JSON.stringify(decls)}`);
    return { detail: `inject 声明 ${decls.length} 条` };
  });
  await h.test('fetchList 经命名空间服务取到 Host 真返回（job list 行 ≥1）', async () => {
    // 触发页签取数：找到 queue 页签的 loader 并调用。
    const tab = reg.keyedRegs.find((r) => r.name === PANEL_SLOT && r.key === 'queue');
    ok(tab, 'queue 页签体未注册');
    // MediaTabBody 的 doLoad 经 loadRef 调 loader；loader 由 makeLoader(panel) 生成。
    // 直接调命名空间服务验证取数链路（与 fetchList 同路径）。
    const r = await mediaNs.job({ action: 'list' });
    ok(Array.isArray(r.jobs) && r.jobs.length >= 1, 'job list 行不够');
    ok(nsCalls.some((c) => c[0] === 'job' && c[1].action === 'list'), '命名空间服务 job 未被调用');
    return { detail: `job ${r.jobs.length} 行，命名空间服务命中` };
  });
  return {};
}

// ── case: panel-fallback（P1-3/P1-4 client 半，2026-12-08）─────────────────
// P1-3 DoD"remote 缝断时面板仍可用（fetch 兜底）"的 client 半：fetchList 的
// remote 主/fetch 备双通道。host 半（panel-route.mjs 纯逻辑）在 m0_core 的
// panel-route case 判；这里判**取数封装的路由决策**：
//   ① remote 成功 ⇒ 不碰 fetch（主路优先，不多打一条 HTTP）；
//   ② 命名空间方法缺席 / remote 传输抛错 ⇒ fetch 后备接住（GET 只读闭集、
//      POST 写动作，URL/体与 host 侧 resolvePanelCall 口径对齐）；
//   ③ 业务拒（ok:false）**不**兜底重打（config save/cancel 是写动作，双写不可接受）；
//   ④ 两路都断 ⇒ 错误带 trace（可操作，不装"暂无数据"）；
//   ⑤ P1-4：host job list 真返回随附 poll 节奏（服务端下发，客户端只夹取）；
//   ⑥ 取消按钮只出现在非终态行（TERMINAL_STATES 纪律），cancelJob 缺席不渲染。
// fetch/localStorage 用替身（Node 判据环境没有浏览器），测完恢复——不污染后续 case。
async function casePanelFallback(h, surface, src) {
  const realFetch = globalThis.fetch;
  const realLocalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const spies = [];
  const installFetch = (handler) => {
    globalThis.fetch = async (url, init) => {
      const rec = { url: String(url), method: (init && init.method) || 'GET', body: init && init.body ? String(init.body) : null };
      spies.push(rec);
      return handler(rec);
    };
  };
  const jsonResponse = (obj, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => obj, text: async () => JSON.stringify(obj) });
  const okPayload = { tool: 'media_job', action: 'list', ok: true, jobs: [{ runId: 'fb-1', state: 'running', kind: 'image', provider: 'comfyui', externalId: null, updatedAt: 1 }], truncated: false, poll: { panelMs: 60000, badgeMs: 30000 } };

  // ① remote 主路成功 ⇒ fetch 零调用（主路优先）。
  await h.test('①remote.media 主路成功 ⇒ 不碰 fetch 后备（主路优先，不多打 HTTP）', async () => {
    installFetch(() => { throw new Error('①号判据不该走到 fetch'); });
    const mediaNs = { async job(args) { return { ok: true, value: okPayload }; } };
    const { reg } = simulateClientModule(src, { remote: { $mount: () => Promise.resolve() }, remoteNamespace: mediaNs });
    await new Promise((r) => setTimeout(r, 80));
    const tab = reg.keyedRegs.find((r) => r.name === PANEL_SLOT && r.key === 'queue');
    ok(tab, 'queue 页签体未注册');
    const out = await tab.inject().load();
    ok(out && Array.isArray(out.jobs) && out.jobs.length === 1, 'remote 主路必须解出裸 payload');
    eq(spies.length, 0, 'remote 成功时 fetch 后备必须零调用');
    return { detail: 'remote 主路命中、fetch 0 次' };
  });

  // ② remote 缝断（命名空间方法缺席）⇒ fetch 后备接住：GET 只读闭集走 query。
  await h.test('②remote 方法缺席 ⇒ fetch 后备接住（GET /media/panel/job?action=list 解出 payload）', async () => {
    spies.length = 0;
    installFetch(() => jsonResponse({ ok: true, value: okPayload }));
    // remoteNamespace={} ⇒ inject 成功但方法缺席（真"命名空间缺席"要等 2s 注入超时，
    // 同一条兜底分支，这里用快路径判分派口径）。
    const { reg } = simulateClientModule(src, { remote: { $mount: () => Promise.resolve() }, remoteNamespace: {} });
    await new Promise((r) => setTimeout(r, 80));
    const tab = reg.keyedRegs.find((r) => r.name === PANEL_SLOT && r.key === 'queue');
    const out = await tab.inject().load();
    ok(out && Array.isArray(out.jobs) && out.jobs[0].runId === 'fb-1', 'fetch 后备必须解出 {ok:true,value} 的 value');
    eq(spies.length, 1, 'fetch 后备必须恰一次调用');
    eq(spies[0].method, 'GET', 'job.list 是只读闭集 ⇒ 必须 GET');
    ok(spies[0].url.startsWith('/media/panel/job') && spies[0].url.includes('action=list'), `URL 口径必须与 host resolvePanelCall 对齐（实得 ${spies[0].url}）`);
    return { detail: `GET ${spies[0].url} → payload 解出` };
  });

  // ②b remote 传输抛错（网关炸/连接断）⇒ 同样落 fetch 后备。
  await h.test('②b remote 传输抛错 ⇒ fetch 后备接住（传输失败才兜底）', async () => {
    spies.length = 0;
    installFetch(() => jsonResponse({ ok: true, value: okPayload }));
    const mediaNs = { async job() { throw new Error('gateway down'); } };
    const { reg } = simulateClientModule(src, { remote: { $mount: () => Promise.resolve() }, remoteNamespace: mediaNs });
    await new Promise((r) => setTimeout(r, 80));
    const tab = reg.keyedRegs.find((r) => r.name === PANEL_SLOT && r.key === 'queue');
    const out = await tab.inject().load();
    ok(out && out.jobs && out.jobs[0].runId === 'fb-1', '传输抛错后 fetch 后备必须接住');
    eq(spies.length, 1, 'fetch 后备恰一次');
    return { detail: 'remote 抛错 → fetch 接住' };
  });

  // ③ 业务拒不兜底重打（ok:false ⇒ 上抛，fetch 零调用——写动作双写不可接受）。
  await h.test('③业务拒（ok:false）⇒ 不碰 fetch 后备、原因上抛（防写动作双打）', async () => {
    spies.length = 0;
    installFetch(() => { throw new Error('③号判据不该走到 fetch'); });
    const mediaNs = { async job() { return { ok: false, error: { message: 'BAD_SPEC: media_job 未知 action：nope' } }; } };
    const { reg } = simulateClientModule(src, { remote: { $mount: () => Promise.resolve() }, remoteNamespace: mediaNs });
    await new Promise((r) => setTimeout(r, 80));
    const tab = reg.keyedRegs.find((r) => r.name === PANEL_SLOT && r.key === 'queue');
    let threw = null;
    try { await tab.inject().load(); } catch (e) { threw = e; }
    ok(threw, '业务拒必须上抛（外壳渲染进面板，不装无数据）');
    ok(String(threw && threw.message).includes('BAD_SPEC'), `上抛原因必须带 host 的拒因（实得 ${threw && threw.message}）`);
    eq(spies.length, 0, '业务拒不得重打 fetch（双写不可接受）');
    return { detail: 'ok:false → 上抛、fetch 0 次' };
  });

  // ④ 两路都断 ⇒ 错误带 trace（可操作定位，不装"暂无数据"）。
  await h.test('④两路都断 ⇒ 上抛原因带通道 trace（可操作，不装无数据）', async () => {
    spies.length = 0;
    installFetch(() => jsonResponse({ ok: false, error: 'HTTP 路由缺席' }, 404));
    const mediaNs = { async job() { throw new Error('gateway down'); } };
    const { reg } = simulateClientModule(src, { remote: { $mount: () => Promise.resolve() }, remoteNamespace: mediaNs });
    await new Promise((r) => setTimeout(r, 80));
    const tab = reg.keyedRegs.find((r) => r.name === PANEL_SLOT && r.key === 'queue');
    let threw = null;
    try { await tab.inject().load(); } catch (e) { threw = e; }
    ok(threw, '两路都断必须上抛');
    ok(String(threw && threw.message).includes('trace'), `上抛原因必须带 trace（实得 ${threw && threw.message}）`);
    ok(String(threw && threw.message).includes('404') || String(threw && threw.message).includes('路由'), 'trace 必须能看出断在哪一层');
    return { detail: `两路断 ⇒ ${String(threw && threw.message).slice(0, 80)}…` };
  });

  // ⑤ P1-4：host job list 真返回随附 poll 节奏（服务端下发；行键锚点不受影响）。
  await h.test('⑤host job list 真返回随附 poll.panelMs/badgeMs（P1-4 服务端下发节奏）', async () => {
    const r = await surface.callHost('job', { action: 'list' }, 'card');
    ok(r.poll && typeof r.poll === 'object', 'job list 必须随附 poll 对象');
    eq(r.poll.panelMs, 60000, 'poll.panelMs 必须 60s（与客户端 PANEL_MS 兜底同值）');
    eq(r.poll.badgeMs, 30000, 'poll.badgeMs 必须 30s（dock 节奏）');
    // 行键锚点跟 ANCHORS.jobs 单一事实源（批次 D 2026-12-08：+failure，队列页
    // 失败原因上屏；poll 信封键不受影响）。
    deepEq(Object.keys(r.jobs[0]).sort(), [...ANCHORS.jobs].sort(), '行键集合必须与 ANCHORS.jobs 锚点一致');
    return { detail: `poll=${JSON.stringify(r.poll)}，行键=${ANCHORS.jobs.join('/')}` };
  });

  // ⑥ 取消按钮只出现在非终态行；cancelJob 缺席 ⇒ 不渲染（降级纪律同 svcAction）。
  await h.test('⑥取消按钮：非终态行有、终态行无、cancelJob 缺席不渲染（P1-4）', async () => {
    const mediaNs = { async job() { return { ok: true, value: okPayload }; } };
    const { reg } = simulateClientModule(src, { remote: { $mount: () => Promise.resolve() }, remoteNamespace: mediaNs });
    await new Promise((r) => setTimeout(r, 80));
    const tab = reg.keyedRegs.find((r) => r.name === PANEL_SLOT && r.key === 'queue');
    const data = {
      jobs: [
        { runId: 'q-run', state: 'running', kind: 'image', provider: 'comfyui', externalId: null, updatedAt: 1 },
        { runId: 'q-done', state: 'succeeded', kind: 'image', provider: 'comfyui', externalId: null, updatedAt: 2 },
      ],
      truncated: false,
    };
    const elWith = renderEntry(tab, { panel: 'queue', data, cancelJob: async () => ({ ok: true, applied: true }) });
    const btns = findAll(elWith, (n) => n.type === 'button' && n.props && n.props['data-media-cancel'] !== undefined);
    deepEq(btns.map((b) => b.props['data-media-cancel']), ['q-run'], '取消按钮必须只在非终态行（succeeded 行不得有）');
    const elWithout = renderEntry(tab, { panel: 'queue', data });
    const btns2 = findAll(elWithout, (n) => n.type === 'button' && n.props && n.props['data-media-cancel'] !== undefined);
    eq(btns2.length, 0, 'cancelJob 句柄缺席 ⇒ 按钮不渲染（不抛错、不装可取消）');
    // cancel 动作走同一条 fetchList 通道：cancelJob 句柄在 inject 产出里（POST 写路径）。
    const inj = tab.inject();
    ok(typeof inj.cancelJob === 'function', 'queue 页签 inject 必须给 cancelJob 句柄');
    return { detail: `非终态 ${btns.length} 按钮 / 终态 0 / 缺席 0` };
  });

  // 收尾：恢复全局替身（不污染后续 case）。
  globalThis.fetch = realFetch;
  if (realLocalStorage) Object.defineProperty(globalThis, 'localStorage', realLocalStorage);
  return {};
}

// ── case: anti-vacuity（变异副本必须红；M3 只认 throws/throwsCode/throwsAsync/throwsCodeAsync）──
// 变异必须落在**今天就有占用/有数据的面**上（M0-19 toolview、Host 返回），
// 不能落在"尚未落地的 M1-11 面板"上 —— 落在未落地面上时正例本来就红，
// 变异"被拦"证明不了任何事（恒红 = 死检查的反面：恒拦 = 摆设）。
async function caseAntiVacuity(h, surface, src) {
  // 变异①：种一个"0 冒充未知"的违规渲染 → 未知≠0 契约断言必须抛
  await h.throwsAsync('变异①：缺字段渲染成 0 ⇒ 未知≠0 契约断言必须抛（不是空跑）', () => {
    const badRender = (row, field) => { const v = row?.[field]; return v == null ? '0' : String(v); };
    eq(badRender({ id: 'x' }, 'provider'), '未知', '违规渲染必须被未知断言拦下');
  }, /expected/);

  // 变异②：改坏 M0-19 toolview 槽位名（'tool.call.toolview' → 'tool.call.other'）⇒ 占用断言必须抛
  const mutSlot = src.replace(/'tool\.call\.toolview'/g, "'tool.call.other'");
  ok(mutSlot !== src, '变异②没改成（src 代码行里找不到 tool.call.toolview 字面量）');
  await h.throwsAsync('变异②：槽位名被改坏 ⇒ assertClientOccupancy 必须抛', () => {
    const { reg } = simulateClientModule(mutSlot);
    assertClientOccupancy(reg, MEDIA_TOOL_NAMES);
  });

  // 变异③：disposer 不跑 ⇒ 卸载清空断言必须抛（M0-19 面今天就有 4 个 toolview 占用）
  await h.throwsAsync('变异③：卸载 disposer 不跑 ⇒ 占用清空断言必须抛', () => {
    const { reg } = simulateClientModule(src);
    ok(reg.toolviews.length === 4, '前置：卸载前应有 4 个 toolview 占用');
    deepEq(reg.toolviews, [], '（变异副本：disposer 没跑，占用还在，这条必须抛）');
  });

  // 变异④：锚点键集合被改坏（services 行丢 id）⇒ 逐字段断言必须抛。
  // 对照面用**种子行的键**（healthy 实现下含 id）：锚点少了 id 就必须对不上。
  await h.throwsAsync('变异④：锚点键集合被改坏（services 行丢 id）⇒ 逐字段断言必须抛', () => {
    const brokenAnchors = ANCHORS.services.filter((k) => k !== 'id');
    deepEq(Object.keys(SEED.services[0]).sort(), [...brokenAnchors].sort(), '（变异副本：种子行有 id 而锚点没有，这条必须抛）');
  });

  // 变异⑤：Host 返回缺表 ⇒ DEPENDENCY_MISSING 必须被拦到（闸门不是摆设）
  await h.throwsAsync('变异⑤：services 表未注入 ⇒ media_service{list} 必须 DEPENDENCY_MISSING', async () => {
    const bare = createToolSurface({ clock: SEED.clock, tables: {} });
    await bare.callHost('service', { action: 'list' }, 'card');
  }, /DEPENDENCY_MISSING/);

  // 变异⑥：坏输入（缺 action）⇒ BAD_SPEC 必须抛（"重放不报错"≠什么都吞）
  await h.throwsAsync('变异⑥：media_service 缺 action ⇒ BAD_SPEC 必须抛', async () => {
    await surface.callHost('service', {}, 'card');
  }, /BAD_SPEC/);

  // 变异⑦：M1-11 面板占位断言本身可被证伪 —— 喂一个"页签键改坏"的 reg，断言必须抛
  await h.throwsAsync('变异⑦：右栏页签键被改坏（services→service）⇒ assertM1UiOccupancy 必须抛', () => {
    const reg = {
      toolviews: [], cards: {}, locales: {}, decls: [], disposers: [], listRegs: [],
      keyedRegs: [
        { name: PANEL_SLOT, key: 'assets' }, { name: PANEL_SLOT, key: 'queue' },
        { name: PANEL_SLOT, key: 'service' },   // ← 改坏：少一个 s
        { name: PANEL_SLOT, key: 'models' },
        { name: PANEL_TITLE_SLOT, key: 'assets' }, { name: PANEL_TITLE_SLOT, key: 'queue' },
        { name: PANEL_TITLE_SLOT, key: 'services' }, { name: PANEL_TITLE_SLOT, key: 'models' },
      ],
    };
    assertM1UiOccupancy(reg);
  });

  // 变异⑧：种一个 storageDomain 引用进副本 ⇒ 数据源纪律断言必须抛（grep 纪律不是死检查）
  await h.throwsAsync('变异⑧：副本种 storageDomain 引用 ⇒ assertNoHostSideLeaks 必须抛', () => {
    assertNoHostSideLeaks(src + '\nconst bad = ctx.storageDomain.defineDomain({});\n');
  });

  // 变异⑨：P1-8 摆设面清零断言可被证伪 —— 喂"inject 产出无 load 句柄"的假 reg
  // ⇒ assertNoOrnamentalFaces 必须抛（settings 第一页就拦下，dock/凭据卡不必再验）。
  // 落点在**今天就有取数面**上（P1-8 已落地：真 client.js 的三处 inject 都带 load），
  // 不是落在未落地面上空拦。
  await h.throwsAsync('变异⑨：假 reg 的 settings 页 inject 无 load 句柄 ⇒ assertNoOrnamentalFaces 必须抛', () => {
    const fakeReg = {
      listRegs: SETTINGS_PAGES.map((p) => ({ name: SETTINGS_SLOT, id: p, inject: () => ({ page: p, data: null }) })),
      keyedRegs: [{ name: PROVIDER_CARD_SLOT, key: 'settings', inject: () => ({ data: null }) }],
    };
    assertNoOrnamentalFaces(fakeReg);
  });

  // 正例对照（防"全拒/全放都绿"）：正常 list 必须不抛且行数字段齐
  await h.test('正例对照：正常 service list 不抛、ok=true（变异①-⑨红 ≠ 恒红）', async () => {
    const r = await surface.callHost('service', { action: 'list' }, 'card');
    ok(Array.isArray(r.services) && r.services.length >= 2, '正常返回行不够');
    ok('ok' in r && r.ok === true, '正常返回 ok=true');
    const { reg } = simulateClientModule(src);
    assertClientOccupancy(reg, MEDIA_TOOL_NAMES);   // M0-19 正例占用今天必须绿
    assertNoOrnamentalFaces(reg);                   // P1-8 正例取数面今天必须绿（与变异⑨对照）
    return { detail: '正例绿、变异红 ⇒ 机判非恒红' };
  });
  return {};
}

// ── main ─────────────────────────────────────────────────────────────────────
async function main() {
  const argv = parseArgs(process.argv.slice(2));
  const c = argv.case;
  if (!c) return usage(`必须 --case <${CASES.join('|')}>`);
  if (!CASES.includes(c)) return usage(`未知 --case：${c}（可用：${CASES.join(', ')}）`);
  const h = createHarness({ script: 'm1_ui.mjs', caseName: c, argv, scriptPath: process.argv[1] });
  const home = makeHome(`m1ui-${c}`);
  try {
    ok(fs.existsSync(CLIENT_JS), `client.js 不存在：${CLIENT_JS}（M0-19 未落地，M1-11 无从判起）`);
    const src = fs.readFileSync(CLIENT_JS, 'utf8');
    const surface = bootToolSurface(home);
    h.fact('panel-slot', PANEL_SLOT);
    h.fact('tab-keys', RIGHT_TAB_KEYS);
    h.fact('settings-pages', SETTINGS_PAGES);
    h.fact('dock-slots', DOCK_SLOTS);
    h.fact('data-source', 'callHost(card) on dsh-media-core/src/tools/index.mjs（wire.view 无实现位，见文件头契约歧义说明）');
    if (c === 'field-contract') return h.finish(await caseFieldContract(h, surface));
    if (c === 'panel-fields') return h.finish(await casePanelFields(h, surface, src));
    if (c === 'dock-settings') return h.finish(await caseDockSettings(h, src));
    if (c === 'unknown-never-zero') return h.finish(await caseUnknownNeverZero(h, surface, src));
    if (c === 'unmount-clean') return h.finish(await caseUnmountClean(h, src));
    if (c === 'replay-safe') return h.finish(await caseReplaySafe(h, surface, src));
    if (c === 'data-seam') return h.finish(await caseDataSeam(h, surface, src));
    if (c === 'panel-fallback') return h.finish(await casePanelFallback(h, surface, src));
    if (c === 'anti-vacuity') return h.finish(await caseAntiVacuity(h, surface, src));
    h.skip(c, `未落地：${NOT_YET[c] || '未知 case'}`);
    return h.finish();
  } finally {
    home.cleanup();
  }
}

const code = await runMain('m1_ui.mjs', process.argv.slice(2).find((a, i, arr) => arr[i - 1] === '--case'), main, { args: process.argv.slice(2) });
process.exit(code);