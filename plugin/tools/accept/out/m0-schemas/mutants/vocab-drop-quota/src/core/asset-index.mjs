// 资产双索引底座（W1 · 场景创作方案 §5.10「一库双索引」）：role/scene 词表与索引维护。
// ────────────────────────────────────────────────────────────────────────────
// 为什么一库双索引而不是第九张库（方案 §5.10 原则）：同一 `media_assets` 域、同一内容寻址、
// 同一 8 域纪律，场景资产**不新起库**；差异只在索引字段与资产 TAB 面。本模块承载四件事：
//   ① **词表**（机检，vocab 检查同 spec-decl 族）：role ∈ source|anchor|keyframe|take|film|
//      standard|frame；origin ∈ user_reshoot|system；take 池状态 draft→adopted→retired。
//   ② **二级索引表** `by_role`/`by_scene`（per-record 同构于 bySession：键＝role/sceneId，
//      值＝{assetIds:[]}）。表名是**物理名**（snake_case）——真宿主 UNIT_NAME_RE
//      `^[a-z][a-z0-9_]*$` 拒大写（storage-adapter.mjs 头注在册），逻辑名 byScene/byRole
//      只活在 API 面（listByRole/listByScene）。store.mjs 接线：
//      `bySceneTable: T('assets','by_scene')`、`byRoleTable: T('assets','by_role')`。
//   ③ **回填迁移** `backfillStandardRole(store)`：存量 manifest 无 role ⇒ role='standard'
//      （**只改 manifest 记录、不碰对象字节**；幂等，重复跑计数 0）。
//   ④ **take 池状态机** `setTakeStatus`：合法迁移 draft→adopted、adopted→retired、draft→retired；
//      非法迁移 BAD_SPEC 族。origin 由调用方写、这里只校验词表（补拍 free 的计费归属在账本线）。
//
// 一致性纪律：manifests 是**真相**，索引只是加速层。索引与 manifests 不一致时
// `verifyIndexes(store)` 点名漂移（可选 repair 重建）；list 查询走索引收窄＋manifest 复核
// （双保险，见 tools/index.mjs asset list）。未知 ≠ 0：表没接就是没接（明说），不拿空数组
// 冒充"查过了、没有"。
'use strict';
import { err } from './errors.mjs';
import { isPlainObject } from './util.mjs';

// ── 词表（唯一事实源；tools 线经 deps.assetRoleValues 注入消费，不 import core——单向依赖纪律）──

/** role 词表（方案 §5.10：`source|anchor|keyframe|take|film|standard|frame`，frame＝抽帧派生物）。 */
export const ROLE_VALUES = Object.freeze(['source', 'anchor', 'keyframe', 'take', 'film', 'standard', 'frame']);

/** take 来源词表（方案 §5.10 规则 3：`origin: user_reshoot|system`；系统补拍 free——计费在账本线）。 */
export const ORIGIN_VALUES = Object.freeze(['user_reshoot', 'system']);

/** take 池状态词表（draft→adopt→retired，与锚点同一套；X-Theater 候选池同构）。 */
export const TAKE_STATUSES = Object.freeze(['draft', 'adopted', 'retired']);

/** 合法迁移表（唯一裁判）：draft→adopted、adopted→retired、draft→retired；retired 是终态。 */
export const TAKE_TRANSITIONS = Object.freeze({
  draft: Object.freeze(['adopted', 'retired']),
  adopted: Object.freeze(['retired']),
  retired: Object.freeze([]),
});

/** 索引表逻辑名 ↔ 物理名（物理名落真宿主必须 snake_case；见文件头 ②）。 */
export const ASSET_INDEX_TABLES = Object.freeze({ byScene: 'by_scene', byRole: 'by_role' });

// ── 小工具 ──────────────────────────────────────────────────────────────────

/** id 归一到冒号形（manifests 表键在真宿主路径被 sanitize 成横杠形；索引值一律存冒号形，与 bySession 同口径）。 */
function colonIdOf(id) {
  const s = String(id);
  return s.startsWith('sha256-') ? `sha256:${s.slice(7)}` : s;
}

/** 该资产的 scene 索引信息（gc IN_USE 点名与 list 复核共用）：lineage.scene 优先、顶层 scene 兜底。
 *  镜号命名（"镜3"）要等 W4 media_scenes 注册场景名；今天 stepId 是最近可观测，**不编**。 */
export function sceneInfoOf(m) {
  const ls = m?.lineage?.scene;
  const top = m?.scene;
  const sceneId = (isPlainObject(ls) && typeof ls.sceneId === 'string' && ls.sceneId) ? ls.sceneId
    : (isPlainObject(top) && typeof top.sceneId === 'string' && top.sceneId) ? top.sceneId : null;
  const shotLabel = (isPlainObject(ls) && (ls.shotLabel ?? null) != null) ? ls.shotLabel
    : (isPlainObject(top) && (top.shotLabel ?? null) != null) ? top.shotLabel
      : (isPlainObject(ls) && typeof ls.stepId === 'string' && ls.stepId) ? ls.stepId
        : (isPlainObject(top) && typeof top.stepId === 'string' && top.stepId) ? top.stepId : null;
  return { sceneId, shotLabel };
}

/** 引用方点名行（IN_USE 拒删文案的数据源：「被 MV·城市夜行 镜3 引用」）——不带裸 assetId 糊弄。 */
export function referrerRefOf(referrerId, referrerManifest) {
  const { sceneId, shotLabel } = sceneInfoOf(referrerManifest);
  return { assetId: referrerId, sceneId, shotLabel };
}

// ── 表解析（三种形态都收；缺什么明说什么，不静默兜底）──────────────────────
/**
 * 从 store/依赖对象解析资产域表访问器。三种形态：
 *   ① core store 形状：`manifestsTable()/deletedTable()/byRoleTable()/bySceneTable()`（首选；
 *      byRole/byScene 访问器由 kernel 线在 store.mjs 接线，缺席＝索引未接，如实回 null）；
 *   ② 直给表对象：`{manifests, byRole, byScene, deleted}`；
 *   ③ 域对象形状：`{domains:{assets:{table(name)}}}`（物理名取 ASSET_INDEX_TABLES）。
 * @param {object} store
 * @returns {{manifests:any|null, deleted:any|null, byRole:any|null, byScene:any|null}}
 */
export function resolveAssetTables(store) {
  if (!store || typeof store !== 'object') {
    throw err('DEPENDENCY_MISSING', 'resolveAssetTables 需要 store/依赖对象', { reasons: ['store_shape'] });
  }
  if (typeof store.manifestsTable === 'function') {
    const opt = (fn) => (typeof store[fn] === 'function' ? store[fn]() : null);
    return { manifests: store.manifestsTable(), deleted: opt('deletedTable'), byRole: opt('byRoleTable'), byScene: opt('bySceneTable') };
  }
  if (isPlainObject(store.tables) || store.manifests) {
    const t = store.tables || store;
    return { manifests: t.manifests ?? null, deleted: t.deleted ?? null, byRole: t.byRole ?? null, byScene: t.byScene ?? null };
  }
  const assets = store.domains?.assets;
  if (assets && typeof assets.table === 'function') {
    return { manifests: assets.table('manifests'), deleted: assets.table('deleted'), byRole: assets.table(ASSET_INDEX_TABLES.byRole), byScene: assets.table(ASSET_INDEX_TABLES.byScene) };
  }
  throw err('DEPENDENCY_MISSING', '解析资产表失败：store 既无 manifestsTable()、也无 tables.manifests、也无 domains.assets（core store / 直给表 / 域对象三选一）', { reasons: ['store_shape'] });
}

/** 索引表缺席时的响亮拒（listByRole/listByScene/verify 的硬路径用；报出该接的访问器名）。 */
function requireTable(t, what, accessorHint) {
  if (!t || typeof t.get !== 'function') {
    throw err('DEPENDENCY_MISSING', `${what} 表未接：store 缺 ${accessorHint}（kernel 线在 store.mjs 加访问器后即可用；本模块不拿空结果冒充"查过了没有"）`, { reasons: [`table_missing:${what}`] });
  }
  return t;
}

// ── 索引维护（put 资产时按 role/scene 写索引；delete/tombstone 时清）──────────

async function indexAddRow(table, key, assetId) {
  const row = (await table.get(key)) || { assetIds: [] };
  const ids = Array.isArray(row.assetIds) ? row.assetIds : [];
  if (!ids.includes(assetId)) await table.put(key, { ...row, assetIds: [...ids, assetId] });
}

async function stripFromIndex(table, key, assetId) {
  const row = await table.get(key);
  if (!row) return;
  const ids = Array.isArray(row.assetIds) ? row.assetIds : [];
  const next = ids.filter((x) => colonIdOf(x) !== colonIdOf(assetId));
  if (next.length !== ids.length) await table.put(key, { ...row, assetIds: next });
}

/**
 * put 侧维护：manifest 落库后按 role/scene 写索引（幂等：同 id 重放不重复追加）。
 * 无 role/scene 的 manifest（存量未回填、标准模式）⇒ 无事可做，如实返回 skipped。
 * @param {object} m manifest（含 id/role/scene）
 * @param {ReturnType<typeof resolveAssetTables>} tables
 */
export async function indexPut(m, tables) {
  if (!m || typeof m !== 'object') throw err('BAD_SPEC', 'indexPut 需要 manifest 对象', { reasons: ['manifest_shape'] });
  if (!tables?.manifests) throw err('DEPENDENCY_MISSING', 'indexPut 需要 manifests 表（取 id/role 真相）', { reasons: ['table_missing:manifests'] });
  const id = colonIdOf(m.id ?? '');
  let touched = false;
  if (typeof m.role === 'string' && m.role) {
    requireTable(tables.byRole, 'by_role', 'byRoleTable()');
    await indexAddRow(tables.byRole, m.role, id);
    touched = true;
  }
  const { sceneId } = sceneInfoOf(m);
  if (sceneId) {
    requireTable(tables.byScene, 'by_scene', 'bySceneTable()');
    await indexAddRow(tables.byScene, sceneId, id);
    touched = true;
  }
  return { assetId: id, touched };
}

/**
 * delete/tombstone 侧维护：从 by_role/by_scene 摘掉该资产（索引行保留空数组——与 bySession
 * 的 removeFromSession 同构；空行无害，verifyIndexes 不拿它判漂移）。
 * @param {string} assetId
 * @param {object|null} m 删除前的 manifest（缺席 ⇒ 无法知 role/scene，回 skipped 不猜）
 * @param {ReturnType<typeof resolveAssetTables>} tables
 */
export async function indexRemove(assetId, m, tables) {
  const id = colonIdOf(assetId);
  let touched = false;
  if (typeof m?.role === 'string' && m.role && tables?.byRole) { await stripFromIndex(tables.byRole, m.role, id); touched = true; }
  const { sceneId } = sceneInfoOf(m);
  if (sceneId && tables?.byScene) { await stripFromIndex(tables.byScene, sceneId, id); touched = true; }
  return { assetId: id, touched };
}

// ── 查询（走索引；manifests 复核在 tools 线做，这里只回索引行）───────────────

/**
 * 按 role 列资产（索引路径）。role 词表外 ⇒ BAD_SPEC（设计 §5.10 验收锚点：枚举外角色→BAD_SPEC）。
 * @param {object} store @param {string} role
 * @returns {Promise<{role:string, assetIds:string[], count:number}>}
 */
export async function listByRole(store, role) {
  if (typeof role !== 'string' || !ROLE_VALUES.includes(role)) {
    throw err('BAD_SPEC', `role 过滤值 ${JSON.stringify(role)} 不在词表（${ROLE_VALUES.join('|')}）`, { reasons: [`bad_enum:role=${role}`] });
  }
  const t = resolveAssetTables(store);
  const byRole = requireTable(t.byRole, 'by_role', 'byRoleTable()');
  const row = await byRole.get(role);
  const assetIds = row && Array.isArray(row.assetIds) ? row.assetIds.map(colonIdOf) : [];
  return { role, assetIds, count: assetIds.length };
}

/**
 * 按 scene 列资产（索引路径）。sceneId 是自由字符串（场景 id 无词表），形态不合 ⇒ BAD_SPEC。
 * @param {object} store @param {string} sceneId
 * @returns {Promise<{sceneId:string, assetIds:string[], count:number}>}
 */
export async function listByScene(store, sceneId) {
  if (typeof sceneId !== 'string' || !sceneId.length) {
    throw err('BAD_SPEC', `scene 过滤值必须是字符串 sceneId（实得 ${JSON.stringify(sceneId)}）`, { reasons: ['bad_shape:sceneId'] });
  }
  const t = resolveAssetTables(store);
  const byScene = requireTable(t.byScene, 'by_scene', 'bySceneTable()');
  const row = await byScene.get(sceneId);
  const assetIds = row && Array.isArray(row.assetIds) ? row.assetIds.map(colonIdOf) : [];
  return { sceneId, assetIds, count: assetIds.length };
}

// ── 回填迁移（幂等；只改 manifest 记录不碰对象字节）─────────────────────────

/**
 * 存量资产回填 role='standard'（方案 §5.10：标准创作产物回填该角色，迁移不重写字节）。
 * 幂等：已有 role 的记录跳过（重复跑 backfilled=0）；索引表接了就同步维护 by_role，
 * 没接**如实报 indexSkipped**（不拿"索引也更新了"冒充）。
 * @param {object} store
 * @param {{log?: (level:string,text:string)=>void}} [opts]
 * @returns {Promise<{scanned:number, backfilled:number, indexUpdated:boolean, indexSkipped:boolean}>}
 */
export async function backfillStandardRole(store, { log = () => {} } = {}) {
  const t = resolveAssetTables(store);
  if (!t.manifests || typeof t.manifests.entries !== 'function') {
    throw err('DEPENDENCY_MISSING', 'backfillStandardRole 需要 manifests 表（store.manifestsTable()）', { reasons: ['table_missing:manifests'] });
  }
  let scanned = 0; let backfilled = 0;
  const indexOk = !!(t.byRole && typeof t.byRole.put === 'function');
  for (const [key, m] of await t.manifests.entries()) {
    scanned++;
    if (!m || typeof m !== 'object') continue;                 // 脏行：跳过并计数可见（不静默修）
    if (m.role != null) continue;                              // 已有 role ⇒ 幂等跳过（不重写、不漂移）
    await t.manifests.put(key, { ...m, role: 'standard' });    // 只改 manifest 记录；对象字节一个不碰
    backfilled++;
    if (indexOk) await indexAddRow(t.byRole, 'standard', colonIdOf(m.id ?? key));
  }
  if (!indexOk) log('warn', 'backfillStandardRole：by_role 索引表未接 ⇒ 只回填了 manifest 字段（indexSkipped:true，不冒充索引已更新）');
  return { scanned, backfilled, indexUpdated: indexOk && backfilled > 0, indexSkipped: !indexOk };
}

// ── 索引自检（不一致点名；repair 才重建）────────────────────────────────────

/**
 * 索引 vs manifests 一致性自检。manifests 是真相：expected 从 manifests 全量推导，
 * actual 读索引表；漂移双向点名（missing＝manifests 有而索引漏；extra＝索引有而 manifests
 * 无/角色不符）。id 比对一律归一冒号形（真宿主路径 manifests 键是 sanitize 后的横杠形）。
 * 索引表没接 ⇒ `{ok:null, indexPresent:false}`——**未知不是 0**，不拿空报告冒充"一致"。
 * @param {object} store
 * @param {{repair?:boolean}} [opts] repair=true ⇒ 用 expected 重建两张索引表（漂移才动）
 * @returns {Promise<{ok:boolean|null, indexPresent:boolean, scanned:number, drift:object, repaired:boolean}>}
 */
export async function verifyIndexes(store, { repair = false } = {}) {
  const t = resolveAssetTables(store);
  if (!t.manifests || typeof t.manifests.entries !== 'function') {
    throw err('DEPENDENCY_MISSING', 'verifyIndexes 需要 manifests 表', { reasons: ['table_missing:manifests'] });
  }
  if (!t.byRole || !t.byScene) {
    return { ok: null, indexPresent: false, scanned: 0, drift: null, repaired: false, note: 'by_role/by_scene 表未接 ⇒ 无法对账（缺观测不冒充一致）' };
  }
  // expected：从 manifests 推导 role→ids / sceneId→ids（id 归一冒号形）
  const expRole = new Map(); const expScene = new Map();
  let scanned = 0;
  const push = (map, key, id) => { if (!map.has(key)) map.set(key, new Set()); map.get(key).add(id); };
  for (const [key, m] of await t.manifests.entries()) {
    scanned++;
    if (!m || typeof m !== 'object') continue;
    if (typeof m.role === 'string' && m.role) push(expRole, m.role, colonIdOf(m.id ?? key));
    const { sceneId } = sceneInfoOf(m);
    if (sceneId) push(expScene, sceneId, colonIdOf(m.id ?? key));
  }
  // actual：读索引表（同归一）
  const actualOf = async (table) => {
    const map = new Map();
    for (const [key, row] of await table.entries()) {
      const ids = row && Array.isArray(row.assetIds) ? row.assetIds.map(colonIdOf) : [];
      map.set(key, new Set(ids));
    }
    return map;
  };
  const compare = (expected, actual) => {
    const missing = {}; const extra = {};
    for (const [key, expIds] of expected) {
      const actIds = actual.get(key) ?? new Set();
      const miss = [...expIds].filter((x) => !actIds.has(x));
      if (miss.length) missing[key] = miss;
    }
    for (const [key, actIds] of actual) {
      const expIds = expected.get(key) ?? new Set();
      const ex = [...actIds].filter((x) => !expIds.has(x));
      if (ex.length) extra[key] = ex;
    }
    return { missing, extra };
  };
  const roleActual = await actualOf(t.byRole);
  const sceneActual = await actualOf(t.byScene);
  const roleDrift = compare(expRole, roleActual);
  const sceneDrift = compare(expScene, sceneActual);
  const hasDrift = Object.keys(roleDrift.missing).length + Object.keys(roleDrift.extra).length
    + Object.keys(sceneDrift.missing).length + Object.keys(sceneDrift.extra).length > 0;
  let repaired = false;
  if (repair && hasDrift) {
    // 重建：索引表整表重写为 expected（表小、按 role/sceneId 键；重写不碰 manifests/字节）
    const writeMap = async (table, expectedMap) => {
      for (const [key, row] of await table.entries()) await table.delete(key);
      for (const [key, ids] of expectedMap) await table.put(key, { assetIds: [...ids] });
    };
    await writeMap(t.byRole, expRole);
    await writeMap(t.byScene, expScene);
    repaired = true;
  }
  return { ok: !hasDrift, indexPresent: true, scanned, drift: { role: roleDrift, scene: sceneDrift }, repaired };
}

// ── take 池状态机 ───────────────────────────────────────────────────────────

/**
 * take 状态迁移（唯一裁判表 TAKE_TRANSITIONS）。合法：draft→adopted、adopted→retired、
 * draft→retired；其余一律 BAD_SPEC（状态不符＝status_mismatch；词表外＝bad_enum）。
 * **只改 manifest 记录不碰对象字节**；重拍追加新 take（origin 由调用方写），这里只校验词表。
 * 现状缺省：manifest 无 status ⇒ 视为 'draft'（take 池出生态；不拿 null 冒充已定状态，也不编 adopted）。
 * @param {object} store
 * @param {string} assetId
 * @param {string} from 期望的当前态
 * @param {string} to 目标态
 * @param {{origin?:string, clock?:()=>number}} [opts] origin 给了就校验词表并写入；clock 缺省 Date.now
 * @returns {Promise<{assetId:string, from:string, to:string, origin:string|null}>}
 */
export async function setTakeStatus(store, assetId, from, to, opts = {}) {
  if (typeof assetId !== 'string' || !assetId.length) throw err('BAD_SPEC', 'setTakeStatus 需要 assetId', { reasons: ['missing:assetId'] });
  if (!TAKE_STATUSES.includes(from)) throw err('BAD_SPEC', `take 状态 ${JSON.stringify(from)} 不在词表（${TAKE_STATUSES.join('|')}）`, { reasons: [`bad_enum:from=${from}`] });
  if (!TAKE_STATUSES.includes(to)) throw err('BAD_SPEC', `take 目标状态 ${JSON.stringify(to)} 不在词表（${TAKE_STATUSES.join('|')}）`, { reasons: [`bad_enum:to=${to}`] });
  if (opts.origin != null && !ORIGIN_VALUES.includes(opts.origin)) {
    throw err('BAD_SPEC', `origin ${JSON.stringify(opts.origin)} 不在词表（${ORIGIN_VALUES.join('|')}）`, { reasons: [`bad_enum:origin=${opts.origin}`] });
  }
  const t = resolveAssetTables(store);
  if (!t.manifests || typeof t.manifests.get !== 'function') throw err('DEPENDENCY_MISSING', 'setTakeStatus 需要 manifests 表', { reasons: ['table_missing:manifests'] });
  const m = await t.manifests.get(assetId);
  if (!m) throw err('BAD_SPEC', `资产 ${assetId} 不存在（take 状态无处可写，不猜）`, { reasons: ['asset_missing'] });
  const cur = m.status ?? 'draft';
  if (cur !== from) {
    throw err('BAD_SPEC', `take ${assetId} 当前状态=${cur}、期望 from=${from} ⇒ 状态机不许（先读现状再迁移；合法迁移 ${Object.entries(TAKE_TRANSITIONS).map(([k, v]) => `${k}→${v.join('/') || '终态'}`).join('，')}）`, { reasons: ['status_mismatch', `cur=${cur}`, `want=${from}`] });
  }
  if (!TAKE_TRANSITIONS[from].includes(to)) {
    throw err('BAD_SPEC', `非法迁移 ${from}→${to}（合法：draft→adopted、adopted→retired、draft→retired；retired 是终态）`, { reasons: [`illegal_transition:${from}->${to}`] });
  }
  const clock = typeof opts.clock === 'function' ? opts.clock : () => Date.now();
  const next = { ...m, status: to, updatedAt: clock() };
  if (opts.origin != null) next.origin = opts.origin;
  await t.manifests.put(assetId, next);
  return { assetId, from: cur, to, origin: next.origin ?? null };
}

// ── manifest 词表机检（persist 落库闸消费：词表外 ⇒ BAD_SPEC，设计 §5.10 验收锚点）──

/**
 * W1 新增字段的词表/形态机检（additive 字段：缺席合法，给了就必须在册）。
 * role/origin/status 词表外 ⇒ bad_enum；scene 形态不合 ⇒ bad_shape（{sceneId:string, stepId?:string}）。
 * @param {object} m manifest
 * @returns {string[]} reasons（空＝合法）
 */
export function manifestVocabReasons(m = {}) {
  const reasons = [];
  if (m.role != null && !ROLE_VALUES.includes(m.role)) reasons.push(`bad_enum:role=${JSON.stringify(m.role)}`);
  if (m.origin != null && !ORIGIN_VALUES.includes(m.origin)) reasons.push(`bad_enum:origin=${JSON.stringify(m.origin)}`);
  if (m.status != null && !TAKE_STATUSES.includes(m.status)) reasons.push(`bad_enum:status=${JSON.stringify(m.status)}`);
  if (m.scene != null) {
    if (!isPlainObject(m.scene) || typeof m.scene.sceneId !== 'string' || !m.scene.sceneId.length) {
      reasons.push('bad_shape:scene（应为 {sceneId:string, stepId?:string}；标准模式资产 scene=null）');
    } else if (m.scene.stepId != null && typeof m.scene.stepId !== 'string') {
      reasons.push(`bad_shape:scene.stepId=${JSON.stringify(m.scene.stepId)}（应为 string|null）`);
    }
  }
  return reasons;
}

// ── 工厂（kernel 装配点；与 createPersistGate/createGcGate 同风格）───────────

/**
 * @param {object} deps
 * @param {object} deps.store core store（或 resolveAssetTables 收的另两种形态）
 * @param {() => number} [deps.clock]
 * @param {(level:string,text:string)=>void} [deps.log]
 * @param {(body:any)=>Promise<any>} [deps.appendStat] 透传给未来事件（本模块自身不写 stats；ORPHANED 事件在 gc.mjs sweep）
 */
export function createAssetIndex({ store, clock = () => Date.now(), log = () => {} } = {}) {
  if (!store) throw err('DEPENDENCY_MISSING', 'createAssetIndex 需要 store', { reasons: ['missing:store'] });
  const tables = resolveAssetTables(store);
  const counters = { indexPuts: 0, indexRemoves: 0, backfills: 0, takeTransitions: 0, indexErrors: 0 };
  /** 索引维护失败不推翻主业务（manifests 已落/已删是事实），但必须响亮可见（不静默）。 */
  const safe = async (fn, what) => {
    try { return await fn(); }
    catch (e) { counters.indexErrors++; log('warn', `asset-index ${what} 失败（manifests 是真相，索引可 verify+repair 重建）：${e?.code || ''} ${e?.message || e}`); return null; }
  };
  return {
    tables,
    counters: () => ({ ...counters }),
    indexPut: (m) => safe(async () => { const r = await indexPut(m, tables); counters.indexPuts++; return r; }, 'indexPut'),
    indexRemove: (assetId, m) => safe(async () => { const r = await indexRemove(assetId, m, tables); counters.indexRemoves++; return r; }, 'indexRemove'),
    listByRole: (role) => listByRole(store, role),
    listByScene: (sceneId) => listByScene(store, sceneId),
    verifyIndexes: (opts) => verifyIndexes(store, opts),
    backfillStandardRole: async (opts) => { const r = await backfillStandardRole(store, { log, ...opts }); counters.backfills++; return r; },
    setTakeStatus: async (assetId, from, to, o = {}) => { const r = await setTakeStatus(store, assetId, from, to, { clock, ...o }); counters.takeTransitions++; return r; },
  };
}