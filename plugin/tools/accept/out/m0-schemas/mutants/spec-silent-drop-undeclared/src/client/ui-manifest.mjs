// dsh-media-core 的 **Client UI 半声明面**（M0-19 · design-implementation.md §3.4）
// ────────────────────────────────────────────────────────────────────────────
// 为什么是 .mjs 而不是只在 client.js 里写死：判据（tools/accept/m0_core.mjs --case
// ui-slots）与浏览器 artifact 必须判**同一份**声明，两边各抄一份＝两个真相。
// 本文件零 import（纯常量），因此同时被 Node 判据与 window.__ModuleLoader__ 的
// factory 消费；client.js 里再按同一组值手写注册（模块表只供 react，浏览器 artifact
// 不做模块解析，所以"同源"靠判据把两边的字面量对起来，见 ui-slots case）。
//
// 槽位实名（2026-12-05 经 cordis_inspect client/Slots/listSubTree 现取现核，
// docs/archive/build-plan-m0.md Day 25 要求；不符即停等，不照抄文档）：
//   · `tool.call.toolview`   keyed by wire name，scope session —— 工具行内联渲染
//   · `conversation.chat.turnTail` list，scope session —— actionCards 共享卡片框架
//     就注册在这（@deepseek-ai/dsh-client-ui-action-cards/src/client/mount.ts 实证），
//     评审卡 body 经 `ctx.actionCards.register({ action: 'media.review', … })` 挂进它。

/** 四个 media_* 工具的 wire name（与 src/tools/definitions.mjs 的 name 一一对应）。 */
export const MEDIA_TOOL_NAMES = Object.freeze(['media_generate', 'media_job', 'media_asset', 'media_service', 'media_scene']);

/** `tool.call.toolview` 的注册键 = 工具 wire name（keyed slot，key 必填）。 */
export const TOOLVIEW_SLOT = 'tool.call.toolview';

/**
 * `media.review` 评审卡。
 * 注意：评审卡不是直接注册槽位 —— actionCards 框架在 `conversation.chat.turnTail`
 * 注册了卡片框架，kind 包（本插件）经 `ctx.actionCards.register({ action, locale, Body })`
 * 把自己的 Body 挂进该框架；所以本插件在 turnTail 上的占用形态是 actionCards 注册。
 */
export const REVIEW_CARD = Object.freeze({
  action: 'media.review',
  frameSlot: 'conversation.chat.turnTail',   // 框架所在槽位（action-cards mount.ts 实证）
  locale: 'mediaReview',                     // Client locale 命名空间（本插件自持）
});

/** 评审卡 verbs（§3.4 M0-19：accept/reroll/variation/publish/retry-with-model）。 */
export const REVIEW_VERBS = Object.freeze(['accept', 'reroll', 'variation', 'publish', 'retry-with-model']);

/**
 * 注册 id 前缀（浏览器 factory 与判据共用；卸载＝ctx.effect 撤掉全部注册）。
 * **必须是裸包名**：client-modules 的引导图行 id 就是裸包名（`arrive()` 按
 * `factories.has(row.id)` 核验，`register()` 按 registration.id 原样作键、不做
 * 后缀归一），带 `/client` 后缀会报 "loaded without registering"。device-manager
 * 先例与官方 decoration 模板均为裸名。注册 id 的命名空间靠 `${CLIENT_ID}:…` 后缀。
 */
export const CLIENT_ID = '@local/dsh-media-core';

// ────────────────────────────────────────────────────────────────────────────
// M1-11（design-implementation.md §3.4 L421）：右栏页签（P0 起含 create 共五个）+ Settings 页 +
// composer dock 轻控件。槽位实名 2026-12-05 经 cordis_inspect client/Slots/
// listSubTree 现取（活体 GUI），登记如下；与实时不符即停等，不照抄文档。
//   · `rightbar.session` → `sidebar.right.pane.tab`（keyed，scope session）：
//     页签 body，key＝tab type 定义 id（docs/subsystems/sidebar-right.md
//     "Tab-type registration"：定义走 ctx.sidebarRightTabs.register，body/title
//     走本槽位，两者共享定义 id）。
//   · `sidebar.right.pane.tab.title`（keyed，scope session）：页签 chip 标题。
//   · `settings.section`（list，scope root，经 settings.section.view factory
//     渲染）：Settings 页一条 nav 行 + 一个页面 body。
//   · `conversation.composer.dock`（list，scope session）：composer 卡片下方的
//     环境条目（轻控件）。
// ────────────────────────────────────────────────────────────────────────────

/**
 * 右栏页签的 tab type 定义（id＝kind＝注册键，逐字进判据对账）。
 * **注册进槽位的 key 必须是裸页签名**（lead 契约裁决 2026-12-05）；P0（2026-12-06）
 * 增 create 创作页签（判据 tools/accept/m1_ui.mjs 的钉死集合同步扩为五个）。
 * tab type 定义（ctx.sidebarRightTabs.register）的 id 可加插件前缀做命名空间，
 * 但 kind 与槽位 key 都用裸名。
 */
export const MEDIA_TABS = Object.freeze([
  // P0（2026-12-06）：创作页签——只在右栏（session-scoped）注册；主区域不渲染。
  Object.freeze({ id: 'create', kind: 'create', panel: 'create' }),
  Object.freeze({ id: 'assets', kind: 'assets', panel: 'assets' }),
  Object.freeze({ id: 'queue', kind: 'queue', panel: 'queue' }),
  Object.freeze({ id: 'services', kind: 'services', panel: 'services' }),
  Object.freeze({ id: 'models', kind: 'models', panel: 'models' }),
]);

/**
 * Settings 三页的 section id（判据钉死的裸名：provider / fleet / quota，
 * `settings.section` list 槽位逐个 includes 对账，lead 契约裁决 2026-12-05）。
 */
export const SETTINGS_IDS = Object.freeze(['provider', 'fleet', 'quota']);

/** composer dock 轻控件的注册 id。 */
export const DOCK_ENTRY_ID = 'media-queue';

// ────────────────────────────────────────────────────────────────────────────
// 左侧栏入口 + 主区域媒体页（2026-12-06 用户需求"加左侧栏插件入口"）。
// 槽位实名与机制经 dsh-client-ui-sidebar / dsh-client-ui-layout 源码实证：
//   · `sidebar.panellist`（list，scope root）：全局面板图标行。宿主 SidebarRoot
//     按 entriesOfSlot 收 {id, order, label} 排序投影，按钮归宿主所有，点击调
//     layout.selectPanel(id)；注册组件收到 ownerProps {size, active}（图标面）。
//   · `main`（keyed，scope root）：MainPanel 按 entryKey=activePanelId 派发；
//     layout.selectPanel 会核验 `entries('main').some(key===id)`，**panellist 的
//     id 必须与 main 的 key 逐字相等**，否则点了抛 "main panel not registered"。
//   · 返回会话：layout.selectPanel(null)（panelInfo.activePanelId=null ⇒
//     entryKey 回落 'conversation'），页面头部的返回按钮走这条。
// id 用带插件前缀的裸串（不占宿主裸名豁免：m1_ui 判据"其余 list 槽 id 必须
// 点名本插件"自然满足；pin 态/遥测按 id 寻址，前缀防串台）。
// ────────────────────────────────────────────────────────────────────────────

/** 左侧栏入口槽位（list，scope root；宿主拥有按钮与标签投影）。 */
export const LEFT_PANEL_SLOT = 'sidebar.panellist';

/** 主区域 keyed 槽位（全局面板页面；entryKey=activePanelId 派发）。 */
export const MAIN_SLOT = 'main';

/**
 * 左栏入口与主面板的**共享 id**（panellist 的 id = main 的 key，逐字相等是
 * 宿主派发机制的硬约束）。带插件前缀防串台；判据对账见 m1_ui dock-settings。
 */
export const LEFT_PANEL_ID = '@local/dsh-media-core:media';

/**
 * 每页签渲染的字段集合（**逐字对齐 src/tools/index.mjs 的 list 返回**，判据
 * "逐字段一致"的对账物；client.js 的渲染面与这份清单同源，不许两边各抄）。
 * 注意：这些是**记录字段**；list 返回里的 `truncated`/`cached`/`note` 是
 * 消息位，只在有值时呈现，不进记录行。
 */
export const PANEL_FIELDS = Object.freeze({
  // media_job{action:"list"} → jobs[] 单项（:252-263）
  queue: Object.freeze(['runId', 'state', 'kind', 'provider', 'externalId', 'updatedAt']),
  // media_asset{action:"get"} → summary（:325-339）；list 只回 assetIds+total
  assetSummary: Object.freeze(['mime', 'bytes', 'width', 'height', 'durationS', 'sha256', 'truth', 'compliance']),
  // media_service{action:"list"} → services[] 单项（:389-395）
  services: Object.freeze(['id', 'provider', 'running', 'endpoint', 'lanes', 'observationOnly', 'containment']),
  // media_service{action:"models"} → models[] 单项（:404-408）
  models: Object.freeze(['model', 'sha256', 'present', 'bytes', 'lastSeenAt']),
});

/**
 * 数据面（Client → Host）的约定缝：Host 侧经 remote 命名空间 `media` 暴露与
 * `kernel.callHost` 同名的方法（job/asset/service）＋功能 B 的配置面 config
 * （kernel.configApi，非四工具——agent 不自己配自己，只给 GUI 人类面），
 * 本插件只经这一条路取数（不自己折会话事件、不碰 storageDomain）。Host 侧
 * 未落地/未注入时，面板把缺失字段渲染成"未知"而非 0（M1-11 判据），不假装拿到数据。
 */
export const DATA_FACE = Object.freeze({
  remoteNamespace: 'media',
  methods: Object.freeze(['job', 'asset', 'service', 'config']),
});