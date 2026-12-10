// 落库用的表访问装配（core 侧）。**两本账的 append 语义不在这里** —— 那是账本线（`src/ledgers/**`）
// 的唯一实现，core 通过 `opts.ledgers` / 默认 `createLedgers(...).asCoreStore()` 吃注入壳。
// ────────────────────────────────────────────────────────────────────────────
// 分工（§2.6 六张域）：
//   · `media_runs` / `media_stats` → **账本线**（append-only 三条约定、seq/heal/gaps、Σevents==agg、
//     boot reconcile、CACHE_REPLAY 闸门都由它保证；core 不再自带一份 append）。
//   · `media_assets` / `media_models` / `media_services` / `media_quota` → **core**（落库闸门、模型对账、
//     墓碑/回收站、egress 审计、配额护栏都读这几张）。
// 词表（STAT_KINDS / PHYSICAL_COLUMNS / SETTLEMENT_WORDS / seqKey）也一律从账本线的 `vocab.mjs` 取，
// 抄两份迟早漂移 —— 两本账本来就是用来互相核对的。
'use strict';
import { createLedgers } from '../ledgers/index.mjs';
import { err } from './errors.mjs';
import { ASSET_INDEX_TABLES } from './asset-index.mjs';

export { STAT_KINDS, PHYSICAL_COLUMNS, SETTLEMENT_WORDS, seqKey, SEQ_PREFIX, SEQ_WIDTH, CACHE_REPLAY_RULE } from '../ledgers/vocab.mjs';
import './vocabcheck.mjs';   // 加载期词表体检（缺词即起不来，见该文件注释）

/** core 从注入壳里要求的成员（缺一个就说明壳的形状不对，早抛胜过晚炸）。 */
const SHELL_MEMBERS = ['runsTable', 'archiveTable', 'runsGlobal', 'eventsTable', 'aggTable', 'statsGlobal', 'appendStat', 'heal', 'gaps', 'statAppender'];

/**
 * 组装 core 用的 store：账本壳（注入或默认）＋ core 自己的四张辅助域表。
 * @param {object} p
 * @param {Record<string,any>} p.domains 六张已 open 的域（`{runs,stats,assets,models,services,quota}`）
 * @param {() => number} [p.clock]
 * @param {(level:string,text:string)=>void} [p.log]
 * @param {any} [p.ledgers] 账本线注入（`createLedgers(...)` 本体或其 `asCoreStore()` 壳）
 */
export function createStore({ domains, clock = () => Date.now(), log = () => {}, ledgers = null } = {}) {
  for (const d of ['runs', 'stats', 'assets', 'models', 'services', 'quota']) {
    if (!domains?.[d]?.table) throw err('DEPENDENCY_MISSING', `domains.${d} 缺失（照 §2.6 的域清单注入六张域）`, { reasons: [`domain_missing:${d}`] });
  }
  const L = ledgers ?? createLedgers({ domains, clock, log });
  const shell = typeof L?.asCoreStore === 'function' ? L.asCoreStore() : L;
  // `statAppender` 是对象（{seqKey,append,heal,gaps}），其余是惰性表访问器 ⇒ 两种形态都收
  const missing = SHELL_MEMBERS.filter((m) => typeof shell?.[m] !== 'function' && !(shell?.[m] && typeof shell[m] === 'object'));
  if (missing.length) throw err('DEPENDENCY_MISSING', `账本注入壳缺成员：${missing.join(', ')}（请用 src/ledgers/index.mjs 的 createLedgers().asCoreStore()）`, { reasons: missing.map((m) => `ledger_shell_missing:${m}`) });

  const T = (domain, table) => () => domains[domain].table(table);
  const G = (domain) => () => domains[domain].global;
  // 账本本体（metrics / reconcile / commitGeneration 走它）。三种接法都要能用：
  //   ① `ledgers: createLedgers({...})` 本体 ② `ledgers: ledgers.asCoreStore()` 壳
  //   ③ 已含 metrics/exportEvents 的完整壳
  const ledgerApi = shell?.ledgers
    ?? (typeof shell?.metrics === 'function' && typeof shell?.exportEvents === 'function' ? shell : null)
    ?? (typeof L?.metrics === 'function' && typeof L?.exportEvents === 'function' ? L : null);
  return {
    ...shell,                                             // runs/stats 两张表 + appendStat/heal/gaps/statAppender/recomputeAgg
    ledgers: ledgerApi,
    // —— core 自己的四张辅助域 ——
    manifestsTable: T('assets', 'manifests'),
    bySessionTable: T('assets', 'bySession'),
    deletedTable: T('assets', 'deleted'),
    // 2026-12-09 W1：资产双索引（物理名 snake_case，真宿主 UNIT_NAME_RE 在册；
    // 逻辑名 byScene/byRole 保留在 API 面——asset-index.mjs 的 ASSET_INDEX_TABLES 同源）。
    bySceneTable: T('assets', ASSET_INDEX_TABLES.byScene),
    byRoleTable: T('assets', ASSET_INDEX_TABLES.byRole),
    assetsGlobal: G('assets'),
    modelsTable: T('models', 'refs'),
    originsTable: T('models', 'origins'),
    modelsGlobal: G('models'),
    servicesTable: T('services', 'services'),
    egressLogTable: T('services', 'egress_log'),
    servicesGlobal: G('services'),
    quotaSessions: T('quota', 'sessions'),
    quotaHosts: T('quota', 'hosts'),
    quotaGlobal: G('quota'),
  };
}

/**
 * `agg` 重算的**转发**（真身在账本线：可覆写、`derived:true`、从 events 全量重算）。
 * core 不再自带第二份聚合实现。
 */
export function recomputeAgg(store) {
  if (typeof store?.recomputeAgg !== 'function') {
    throw err('DEPENDENCY_MISSING', 'recomputeAgg 必须由账本线提供（store.recomputeAgg）', { reasons: ['ledger_shell_missing:recomputeAgg'] });
  }
  return store.recomputeAgg();
}
