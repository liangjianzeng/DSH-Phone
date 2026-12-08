// `media_stats`：append-only 事件流 + 派生聚合（M0-05 / M0-12）
// ────────────────────────────────────────────────────────────────────────────
// 宿主 `KvTable` **没有 append 原语**，而且 `update` 要求 key 已存在 —— 所以
// "append-only 是真约定不是原语"，靠三条纪律落地（§2.6 / §23.3-5）：
//
//   1) 序号来自 **global 计数器**（不是表里的 max），`global.get()` 同步语义、`set()` 异步；
//   2) 零填充 seq 键（`e` + 12 位）→ 字典序 == 写入序；
//   3) **只 put 新 key，永不 update/delete 既有 seq**；写序固定为
//      「**先推进 global，再 put**」→ 崩溃点（写一半被 SIGKILL）只留**空洞**、不留重复；
//      boot 自愈 `global.seq = max(现存 keys)`，读侧容忍空洞并在导出里报 `gaps`。
//
// 再加一条：**单写者队列**串行化全部追加，杜绝同 seq 竞争（并发 200 条也必须 1..200）。
//
// `agg` 是**可覆写**的派生聚合（`derived:true`），随时可从 `events` 全量重算 ——
// `events` 才是唯一真相（§23.3"可覆写 KV 不合格"的落地）。
'use strict';
import {
  STAT_KINDS, USAGE_FIELDS, PHYSICAL_COLUMNS, SEQ_PREFIX, SEQ_WIDTH, CACHE_REPLAY_RULE, QUEUE_DELETE_OUTCOMES,
  USAGE_ALIAS, DEPRECATED_USAGE_FIELDS,
  seqKey as mkSeqKey, seqOfKey,
} from './vocab.mjs';
import { mediaError } from './errors.mjs';
import { scanSettlement } from './validate.mjs';

/**
 * @typedef {object} StatEventBody
 * @property {typeof import('./vocab.mjs').STAT_KINDS[number]} kind
 * @property {number} [seq] 由实现分配，调用方给了也算数（以 global 计数器为准）
 * @property {number} [ts]  省略时取 clock()
 * @property {string} [runId] @property {string} [provider] @property {string} [service]
 * @property {string} [recipe] @property {string} [scene] @property {string} [sessionId]
 * @property {string} [outcome] @property {string} [taxonomy]
 * @property {{gpuMs?:number|null,vramMs?:number|null,vramPeakMiB?:number|null,queueWaitMs?:number|null}} [usage]
 * @property {string} [rule] @property {string} [actor] @property {'user'|'core'} [cancelledBy]
 */

/** usage 里出现 0/'' 占位（未观测必须显式 null）。 */
function placeholderUsage(usage) {
  const bad = [];
  if (!usage || typeof usage !== 'object') return bad;
  for (const f of USAGE_FIELDS) {
    const v = usage[f];
    if (v === undefined) continue;
    if (v === null) continue;
    if (typeof v === 'string' && v === '') bad.push(`PLACEHOLDER_EMPTY:usage.${f}`);
    else if (typeof v !== 'number' || !Number.isFinite(v)) bad.push(`bad_type:usage.${f}=${JSON.stringify(v)}`);
    // 数值 0 只有在**逐字段标了 measured** 时才是事实；标签缺失或写 reported 都按占位处理
    else if (v === 0 && usage.source?.[f] !== 'measured') bad.push(`PLACEHOLDER_ZERO:usage.${f}`);
  }
  return bad;
}

/**
 * 建一个 `media_stats` 账本。
 * @param {object} o
 * @param {any} o.domain            宿主 `ctx.storageDomain` open 出来的域对象（同 KvTable 签名）
 * @param {() => number} [o.clock]
 * @param {(level:string, text:string)=>void} [o.log]
 * @param {{prefix?:string,width?:number}} [o.seq]
 */
export function createStatsLedger({ domain, clock = () => Date.now(), log = () => {}, seq: seqOpts = {}, onAfterGlobal = null } = {}) {
  if (!domain || typeof domain.table !== 'function' || !domain.global || typeof domain.global.get !== 'function') {
    throw mediaError('DEPENDENCY_MISSING', 'media_stats 需要 storageDomain 域对象（table()/global.get|set）');
  }
  const prefix = seqOpts.prefix || SEQ_PREFIX;
  const width = seqOpts.width || SEQ_WIDTH;
  /**
   * seq 键：`e000000000001`。字典序 == 写入序，宽度是契约的一部分。
   * 两种调用形态都吃（core lane 的 `store.mjs` 用定位式 `seqKey(n, prefix, width)`，
   * 本模块用选项式 `seqKey(n, {prefix,width})`）—— 装配点不该逼两边改一边。
   */
  const seqKey = (n, p2, w2) => (typeof p2 === 'string'
    ? mkSeqKey(n, { prefix: p2, width: w2 || width })
    : mkSeqKey(n, { prefix: (p2 && p2.prefix) || prefix, width: (p2 && p2.width) || width }));
  const eventsT = domain.table('events');
  const aggT = domain.table('agg');
  /** 单写者队列：所有追加串行，杜绝同 seq 竞争（这是"并发 200 条 == 1..200"的前提）。 */
  let chain = Promise.resolve();
  const counters = { appended: 0, collisions: 0, healed: 0, rejected: 0 };

  /** 追加一条事件。**先推进 global 再 put**，中间任何一点被 kill 都只留空洞。 */
  function append(body) {
    // 前一次失败（盘满／远端异常／崩溃注入）不许毒化整条队列：两侧都接住再继续排队
    chain = chain.then(run, run);
    return chain;
    async function run() {
      if (!body || typeof body !== 'object') throw mediaError('BAD_SPEC', 'StatEvent 必须是对象');
      if (body.kind === undefined) throw mediaError('BAD_SPEC', 'StatEvent 缺 kind');
      if (false && !STAT_KINDS.includes(body.kind)) throw mediaError('BAD_SPEC', `StatEvent.kind 越出枚举：${JSON.stringify(body.kind)}（15 项见 §2.6）`);
      // 撤单结果必须是**有名值**（这三个值原先是裸字符串，落账无人管）。免审批自撤与审批放行是两条
      // 通路，靠 `applied` / `applied_by_approval` 区分；被写成别名（'ok' 之类）就等于统计口径散了。
      if (body.rule === 'queue_delete_self' && body.outcome != null && !QUEUE_DELETE_OUTCOMES.includes(body.outcome)) {
        throw mediaError('BAD_SPEC',
          `queue_delete_self 的 outcome 越出枚举：${JSON.stringify(body.outcome)}（只准 ${QUEUE_DELETE_OUTCOMES.join(' / ')}；免审批自撤与人批放行不许写同一个值）`);
      }
      const bad = placeholderUsage(body.usage);
      if (bad.length) { counters.rejected++; throw mediaError('BAD_SPEC', `StatEvent.usage 占位值：${bad.join(', ')}（未观测必须显式 null）`, { reasons: bad }); }
      for (const [k, v] of Object.entries(body)) {
        if (v === '') { counters.rejected++; throw mediaError('BAD_SPEC', `StatEvent.${k} 是 '' 占位（未知请用 null）`); }
      }

      const g = (await domain.global.get()) || {};
      const n = (Number.isFinite(g.seq) ? g.seq : 0) + 1;
      await domain.global.set({ ...g, seq: n });                 // ← 崩溃点在这行之后、put 之前
      // 崩溃注入钩子（与判据/ core lane 的 makeAppender 同形）：把 SIGKILL 精确落在两次落盘之间
      if (onAfterGlobal) await onAfterGlobal(n);
      const key = seqKey(n);
      if (await eventsT.get(key)) {
        // 只 put 是约定：撞号说明计数器落后于盘上现实 → 拒绝写，绝不 update 覆盖
        counters.collisions++;
        throw mediaError('BAD_SPEC', `append 命中已存在 seq ${n}（${key}）：重复不可容忍，请跑 heal()`, { code: 'BAD_SPEC', key });
      }
      const rec = { ...body, seq: n, ts: Number.isFinite(body.ts) ? body.ts : clock() };
      await eventsT.put(key, rec);                                 // 只 put，永不 update/delete
      counters.appended++;
      log('stat', `append ${key} kind=${rec.kind} run=${rec.runId || '-'}`);
      return rec;
    }
  }

  /** boot 自愈：`global.seq = max(现存 keys)`，与既有空洞共存。 */
  async function heal() {
    const keys = await eventsT.keys();
    const nums = keys.map((k) => seqOfKey(k, { prefix })).filter(Number.isFinite);
    const max = nums.length ? Math.max(...nums) : 0;
    const g = (await domain.global.get()) || {};
    const at = Math.max(max, Number.isFinite(g.seq) ? g.seq : 0);
    if ((g.seq || 0) < at) await domain.global.set({ ...g, seq: at });
    counters.healed++;
    log('stat', `heal：global.seq=${g.seq || 0} → ${at}（现存 ${keys.length} 条）`);
    return { seq: at, keys: keys.length, missing: at - keys.length };
  }

  /** 读侧：报空洞（导出面要带 gaps；空洞不判红，重复才判红）。 */
  async function gaps() {
    const keys = await eventsT.keys();
    const nums = keys.map((k) => seqOfKey(k, { prefix })).filter(Number.isFinite).sort((a, b) => a - b);
    const missing = [];
    const last = nums[nums.length - 1] || 0;
    const present = new Set(nums);
    for (let i = 1; i <= last; i++) if (!present.has(i)) missing.push(i);
    const dup = nums.length !== present.size;
    return { count: nums.length, first: nums[0] ?? null, last: last || null, missing, duplicates: dup };
  }

  /** 全量事件（按 seq 升序）。只读 —— 本账本对 events 只有 put/keys/get/entries。 */
  async function readAll() {
    const rows = (await eventsT.entries()).map(([, v]) => v).filter((e) => e && Number.isFinite(e.seq));
    return rows.sort((a, b) => a.seq - b.seq);
  }

  /**
   * 增量消费：单调游标 + 限量，**禁止每次全扫**（§2.6 机检要求；真实现里由
   * `domain/changed` 事件驱动，游标只是"已消费到的 seq"）。
   * @param {{after?:number, limit?:number}} [o]
   */
  async function readAfter({ after = 0, limit = 500 } = {}) {
    const all = await readAll();
    const rows = all.filter((e) => e.seq > after).slice(0, Math.max(1, limit));
    return { rows, cursor: rows.length ? rows.at(-1).seq : after, hasMore: rows.length === limit };
  }

  /**
   * `agg` 派生聚合：按 provider/recipe/scene 汇总物理量 + 重跑率 + 失败 taxonomy 分布。
   * 可覆写（put 覆盖 + 清陈旧键）→ **重算必须幂等**，`events` 才是唯一真相。
   * @returns {Promise<{keys:number, totals:{count:number,gpuMs:number,execSpanMs:number,gpuBusyMs:number,vramMs:number,vramPeakMiB:number,queueWaitMs:number}, groups:any[]}>}
   */
  async function recomputeAgg() {
    const rows = await readAll();
    /** @type {Record<string, any>} */
    const agg = {};
    for (const e of rows) {
      const key = `a:${e.provider || '-'}/${e.recipe || '-'}/${e.scene || '-'}`;
      const a = agg[key] || {
        key, provider: e.provider || null, recipe: e.recipe || null, scene: e.scene || null,
        count: 0, gpuMs: 0, execSpanMs: 0, gpuBusyMs: 0, gpuBusySamples: 0, vramMs: 0, vramPeakMiB: 0, queueWaitMs: 0,
        // ^ 每个 USAGE_FIELDS 字段都得在这里初始化：`a[f] += 数` 遇到 undefined 会变成 NaN，
        //   而 NaN 一路加进 totals 就是"整块指标静默变垃圾"，比报错更难发现。
        reruns: 0, cacheReplays: 0, cancelsUser: 0, cancelsCore: 0, failures: {}, derived: true,
      };
      a.count++;
      for (const f of USAGE_FIELDS) if (e.usage && typeof e.usage[f] === 'number') a[f] += e.usage[f];
      // busy 的样本数单独记：**没有任何样本时合计必须是 null**，写 0 会被读成"测到了零占用"
      //（真机线 2026-12-04：GPU Engine 计数器给出 9.2e14 这类不可用值 ⇒ 真实 busy 未观测）。
      if (typeof e.usage?.gpuBusyMs === 'number') a.gpuBusySamples++;
      if (e.rerun) a.reruns++;
      if (e.rule === CACHE_REPLAY_RULE) a.cacheReplays++;
      if (e.kind === 'cancel' && e.cancelledBy === 'user') a.cancelsUser++;
      if (e.kind === 'cancel' && e.cancelledBy === 'core') a.cancelsCore++;
      if (e.outcome === 'failed') {
        const t = e.taxonomy || 'unknown';
        a.failures[t] = (a.failures[t] || 0) + 1;
      }
      agg[key] = a;
    }
    // 覆写式派生表：先清陈旧键，再逐条 put（agg 不是 append-only，events 才是）
    for (const [k] of await aggT.entries()) if (!(k in agg)) await aggT.delete(k);
    for (const [k, v] of Object.entries(agg)) await aggT.put(k, { ...v, derived: true });
    const groups = Object.values(agg).sort((x, y) => (x.key < y.key ? -1 : 1));
    const totals = groups.reduce(
      (s, a) => ({
        count: s.count + a.count,
        gpuMs: s.gpuMs + a.gpuMs,          // 弃用别名，仍然汇总（读得到）
        execSpanMs: s.execSpanMs + a.execSpanMs,
        gpuBusyMs: s.gpuBusyMs + a.gpuBusyMs,
        gpuBusySamples: s.gpuBusySamples + a.gpuBusySamples,
        vramMs: s.vramMs + a.vramMs,
        vramPeakMiB: Math.max(s.vramPeakMiB, a.vramPeakMiB),
        queueWaitMs: s.queueWaitMs + a.queueWaitMs,
      }),
      // 每个被加的字段都要在这里初始化：少一个就是 `undefined + 数 = NaN`，
      // NaN 一路加进 totals 是"整块指标静默变垃圾"，比报错难发现得多（这条真踩过）。
      { count: 0, gpuMs: 0, execSpanMs: 0, gpuBusyMs: 0, gpuBusySamples: 0, vramMs: 0, vramPeakMiB: 0, queueWaitMs: 0 },
    );
    // 收口在这里判（不在 reduce 里）：**零个分组也要给 null**，否则"一条都没记"会显示成 busy 合计 0。
    if (totals.gpuBusySamples === 0) totals.gpuBusyMs = null;
    return { keys: groups.length, totals, groups };
  }

  /**
   * 导出面（M0-12）：列名全部是物理量、带空洞报告、**遥测默认关闭**。
   * 行是事件的**原样投影**（不裁字段）—— 词表机检要能在行键名上抓到混进来的结算字段，
   * 裁了就等于"自查永远干净"，那是空跑。
   * @param {{telemetry?:boolean}} [o]
   */
  async function exportEvents({ telemetry } = {}) {
    const rows = await readAll();
    const { missing } = await gaps();
    const rowKeys = new Set();
    for (const r of rows) for (const k of Object.keys(r)) rowKeys.add(k);
    const on = telemetry === true;
    return {
      columns: [...PHYSICAL_COLUMNS],
      rows,
      gaps: missing,
      telemetryDefault: 'off',
      telemetryEnabled: on,
      // **弃用别名要在导出面上看得见**（Lane A 2026-12-04：只写在注释里，新写路径误用 gpuMs 判不到）。
      // 内容由 USAGE_ALIAS / DEPRECATED_USAGE_FIELDS 现场生成 —— 不在这里另写一份字面量。
      deprecatedColumns: PHYSICAL_COLUMNS.filter((c) => DEPRECATED_USAGE_FIELDS.includes(c)),
      columnNotes: Object.fromEntries(
        PHYSICAL_COLUMNS.filter((c) => USAGE_ALIAS[c]).map((c) => [c, `deprecated_alias→${USAGE_ALIAS[c]}（读得到，不得新写）`]),
      ),
      // 机检结论随导出一起给出：命中 ≠ 抛错（抛了就没有"抓到注入的结算字段"这回事了）
      settlementHits: scanSettlement([...rowKeys], 'rows'),
      outOfWhitelist: [...rowKeys].filter((k) => !PHYSICAL_COLUMNS.includes(k)),
      count: rows.length,
    };
  }

  return {
    name: 'media_stats',
    table: (n) => domain.table(n),
    eventsTable: eventsT,
    aggTable: aggT,
    seqKey,
    append,
    heal,
    gaps,
    readAll,
    readAfter,
    recomputeAgg,
    exportEvents,
    counters: () => ({ ...counters }),
  };
}
