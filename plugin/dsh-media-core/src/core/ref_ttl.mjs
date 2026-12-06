// refPaths TTL 清扫器（M2-02 · §2.6a：引擎侧落盘与真删除的闭环）
// ────────────────────────────────────────────────────────────────────────────
// 纪律（出处：docs/design-implementation.md §2.6a + M2-02 行，逐条对着写）：
//   · **只按 `RunRecord.refPaths[]` 删** —— 这张表是清扫器的唯一依据（§2.6a 行 1）；
//     不去扫引擎目录、不按文件名猜、不"顺手清理"任何没登记的东西。
//   · **路径必须落在该 service 登记的引擎目录白名单（`media_services.services[].modelRoots`）内**；
//     越界 / service 未登记 / modelRoots 未登记 / 相对路径 ⇒ 一律 `EGRESS_DENIED`，**零次删除**
//     （防把别人机器上的目录删了，§2.6a 行 3）。宁可拒也不误删。
//   · **删除动作必须走唯一出口**：本模块不内置 `fs.rmSync` 兜底 —— `deleteFile` 未注入 ⇒ 整轮
//     sweep 拒（`DEPENDENCY_MISSING`）。真实现里这个出口是 egress 的 HTTP 删除接口或 subprocess
//     （§2.6a"删除动作必须走 egress 唯一出口"）；由装配方注入，core 不自持通道。
//   · **真删除四步**照 `gc.mjs` 的 `GC_STEPS` 口径：`index → bytes → derivatives → purge_event`，
//     缺任一步不算删除、对外不得宣称"已删除"（§2.6a 行 4 / gc.mjs 头注）。
//     refPaths 没有注册派生物 ⇒ `derivatives` 步是**如实的 no-op**（记 done + note），不造假。
//   · 删成功与失败都追加 `media_stats{kind:'purge'}`（`rule:ttl|revoked|manual`，§2.6a 行 4 原文），
//     失败另记 `failure`，**不许静默**。
//   · `consent.revokedAt` 非空 ⇒ 跳过任何等待立即 purge（回收站/72h 都不适用于已撤回授权，§2.6a 行 4）。
//   · `expiresAt:null` ＝ 无期限（非真人素材，§2.7 合规行）⇒ **永不被 TTL 扫到**；只有 manual 能删它。
'use strict';
import path from 'node:path';
import { err } from './errors.mjs';

/**
 * purge 事件的 rule 三值。出处：design-implementation.md §2.6a
 * 「清扫写 `{kind:'purge', rule:ttl|revoked|manual}`」—— 不是新词，是设计文档逐字给的枚举。
 */
export const PURGE_RULES = Object.freeze(['ttl', 'revoked', 'manual']);

/**
 * 真人声纹素材默认 TTL（72 h）。出处：§2.6a「`expiresAt` 由 core 按 `consent.ttlMs`
 * （真人 uploads 默认 72 h）算」+ M2-02 行「`consent/visibility/ttlMs`（真人 uploads 72 h）」。
 * 这是**登记侧**的缺省值（provider/工具线调 `registerRefPaths` 时按它算 expiresAt）；
 * 清扫器只认账里已落好的 `expiresAt`，不回头猜。
 */
export const VOICEPRINT_REF_TTL_MS = 72 * 3600 * 1000;

/** 真删除四步（与 `gc.mjs:GC_STEPS` 同口径；refPaths 侧 `index`＝从 `refPaths[]` 摘登记项）。 */
export const REF_TTL_STEPS = Object.freeze(['index', 'bytes', 'derivatives', 'purge_event']);

/**
 * 路径是否落在引擎目录白名单内（纯函数，单测直接吃）。
 * 口径：resolve 后**逐根**比对前缀，且根边界必须落在路径分隔符上（`/root` 不许罩住 `/rootkit`）。
 * 已知局限（如实写明，不装已解决）：`path.resolve` 会消掉 `..`，所以 `/wl/a/../../etc` 解析成
 * `/etc` 后自然越界被拒；但**符号链接逃逸**（白名单目录里的 symlink 指出去）本函数看不见 ——
 * 真删除出口（deleteFile 的实现方）要么在引擎侧删、要么自己 realpath 复核，core 这层不冒充防住。
 * @param {string} p @param {string[]} roots
 */
export function withinEngineRoots(p, roots) {
  if (typeof p !== 'string' || !p.length) return false;
  const abs = path.resolve(p);
  return (Array.isArray(roots) ? roots : []).some((root) => {
    if (typeof root !== 'string' || !root.length) return false;
    const r = path.resolve(root);
    return abs === r || abs.startsWith(r.endsWith(path.sep) ? r : r + path.sep);
  });
}

/**
 * @param {object} deps
 * @param {object} deps.store               core store（`runsTable/archiveTable/servicesTable/manifestsTable` + `ledgers.putRun`）
 * @param {() => number} [deps.clock]
 * @param {(level:string,text:string)=>void} [deps.log]
 * @param {(body:any)=>Promise<any>} deps.appendStat   写 `media_stats{kind:'purge'}` 的唯一通道
 * @param {null | ((p:{path:string,engine:string,service:string|null,endpoint:string|null,runId:string})=>Promise<any>)} deps.deleteFile
 *        删除唯一出口（egress HTTP 删除 / subprocess）。**缺席 ⇒ 整轮 sweep 拒**，不 fallback 裸 fs。
 * @param {{refTtlSkipStep?:string|null}} [deps.faults] 判据用故障注入（negative control：证明四步不是空断言）
 */
export function createRefTtlSweeper({ store, clock = () => Date.now(), log = () => {}, appendStat, deleteFile = null, faults = {} }) {
  if (!store || typeof store.runsTable !== 'function' || typeof store.servicesTable !== 'function') {
    throw err('DEPENDENCY_MISSING', 'createRefTtlSweeper 需要 store.runsTable()/servicesTable()', { reasons: ['store_shape'] });
  }
  if (typeof appendStat !== 'function') {
    throw err('DEPENDENCY_MISSING', 'createRefTtlSweeper 需要 appendStat（purge 事件不许静默）', { reasons: ['missing:appendStat'] });
  }
  const counters = { swept: 0, due: 0, purged: 0, denied: 0, failed: 0 };

  /** 写回 refPaths（走账本 putRun 保校验；账本没接上才退回裸表）。 */
  async function writeRefPaths(runId, next) {
    const L = store.ledgers;
    if (L && typeof L.putRun === 'function') return L.putRun({ runId, refPaths: next }, { partial: true });
    const cur = await store.runsTable().get(runId);
    if (!cur) throw err('BAD_SPEC', `run ${runId} 不存在，refPaths 无处可写`, { reasons: ['run_missing'] });
    return store.runsTable().put(runId, { ...cur, runId, refPaths: next, updatedAt: clock() });
  }

  /** 该 run 的产物里有没有已撤回的真人授权（revokedAt 非空 ⇒ 立即 purge，§2.6a 行 4）。 */
  async function revokedFor(run) {
    const manifestsT = typeof store.manifestsTable === 'function' ? store.manifestsTable() : null;
    if (!manifestsT) return false;
    for (const assetId of run.artifacts || []) {
      const m = await manifestsT.get(assetId);
      if (m?.compliance?.consent?.revokedAt != null) return true;
    }
    return false;
  }

  /**
   * 白名单解析（§2.6a 行 3）：run.service 优先，ref.engine 兜底；查无记录 / 无 modelRoots ⇒ 拒。
   * @throws 一律 `EGRESS_DENIED`（越界/未登记是同一条"这条路不通"的语义，不另立词）
   */
  function whitelistFor(run, ref, services) {
    const want = [run.service ?? null, ref.engine ?? null].filter((x) => typeof x === 'string' && x.length);
    const rec = services.find((s) => want.includes(s.name) || want.includes(s.id)) || null;
    if (!rec) {
      throw err('EGRESS_DENIED',
        `refPath ${ref.path}（run ${run.runId}）：service/engine「${want.join('/')}」在 media_services 里没有登记记录 ⇒ 无法核对引擎目录白名单，拒删（宁可拒也不误删）`,
        { reasons: ['service_not_registered'], path: ref.path, service: run.service ?? ref.engine ?? null });
    }
    const roots = Array.isArray(rec.modelRoots) ? rec.modelRoots.filter((x) => typeof x === 'string' && x.length) : [];
    if (!roots.length) {
      throw err('EGRESS_DENIED',
        `service ${rec.name} 未登记 modelRoots（引擎目录白名单）⇒ 拒删 ${ref.path}（没有白名单＝没有"可以删"的凭据）`,
        { reasons: ['model_roots_not_registered'], path: ref.path, service: rec.name });
    }
    return { rec, roots };
  }

  /** 单条 refPath 的真删除四步。越界在**任何一步之前**拒（拒＝零次删除、零次出站）。 */
  async function purgeOne(run, ref, { rule, services, actor }) {
    const base = { runId: run.runId, provider: run.provider ?? null, service: run.service ?? null, sessionId: run.sessionId ?? null, actor };
    // ⓪ 白名单 + 路径形态校验：不过 ⇒ EGRESS_DENIED，purge 事件记 denied，登记项**保留**（下次扫还会拒，不静默）
    let roots;
    try {
      if (typeof ref.path !== 'string' || !path.isAbsolute(ref.path)) {
        throw err('EGRESS_DENIED', `refPath ${JSON.stringify(ref.path)} 不是绝对路径 ⇒ 无法证明落在引擎目录白名单内，拒删`, { reasons: ['path_not_absolute'] });
      }
      const wl = whitelistFor(run, ref, services);
      roots = wl.roots;
      if (!withinEngineRoots(ref.path, roots)) {
        throw err('EGRESS_DENIED', `refPath ${ref.path} 不在 service ${wl.rec.name} 登记的引擎目录白名单（${roots.join(', ')}）内 ⇒ 拒删（防删到别人机器上的目录）`, { reasons: ['path_outside_whitelist'], path: ref.path, roots });
      }
    } catch (e) {
      counters.denied++;
      log('error', `refTTL 拒删 ${run.runId}:${ref.path} — ${e?.code || ''} ${e?.message || e}`);
      await appendStat({ kind: 'purge', ...base, rule, outcome: 'denied', taxonomy: e?.code || 'EGRESS_DENIED' });
      return { runId: run.runId, path: ref.path, denied: e?.code || 'EGRESS_DENIED', reason: e?.detail || String(e?.message || e) };
    }

    // ①–④ 四步（顺序与 gc.mjs:GC_STEPS 一致）。index 失败 ⇒ 后续字节步不做（表都写不动，
    // 删了字节就是无主文件）；bytes 失败 ⇒ 把登记项**放回**（下轮 sweep 重试，不丢追踪）。
    const done = [];
    let abort = false;
    let indexRemoved = false;
    const steps = [
      {
        name: 'index',
        fn: async () => {
          const next = (run.refPaths || []).filter((x) => !(x.engine === ref.engine && x.path === ref.path));
          if (next.length === (run.refPaths || []).length) throw err('BAD_SPEC', `refPaths 里没有 ${ref.engine}|${ref.path}，摘除无从谈起`, { reasons: ['refpath_missing'] });
          await writeRefPaths(run.runId, next);
          indexRemoved = true;
        },
      },
      {
        name: 'bytes',
        fn: async () => {
          await deleteFile({ path: ref.path, engine: ref.engine, service: run.service ?? null, endpoint: run.endpoint ?? null, runId: run.runId });
        },
      },
      {
        name: 'derivatives',
        fn: async () => {
          // refPaths 不注册派生物（§2.6a：一个 run 可能在引擎侧留下多份**中间件**，派生物在 manifest.preview）
          // ⇒ 如实 no-op，记 done + note，不造假、也不跳过（跳过会让"四步全中"变成空断言）。
        },
      },
      {
        name: 'purge_event',
        fn: async () => {
          const complete = done.every((s) => s.done);
          await appendStat({
            kind: 'purge', ...base, rule,
            outcome: complete ? 'success' : 'failed',
            taxonomy: complete ? null : (done.find((s) => !s.done)?.code || 'DEPENDENCY_MISSING'),
          });
        },
      },
    ];
    for (const s of steps) {
      if (s.name !== 'purge_event' && abort) { done.push({ step: s.name, done: false, code: null, note: '前序步骤失败，未执行' }); continue; }
      if (faults.refTtlSkipStep === s.name) { done.push({ step: s.name, done: false, code: null, note: 'fault injection: 跳过' }); if (s.name !== 'purge_event') abort = true; continue; }
      try {
        await s.fn();
        done.push({ step: s.name, done: true });
      } catch (e) {
        done.push({ step: s.name, done: false, code: e?.code || null, note: String(e?.message || e) });
        if (s.name !== 'purge_event') abort = true;
      }
    }
    // bytes 失败但 index 已摘 ⇒ 放回登记项（文件还在、追踪不能断）；失败另记 failure，不许静默（§2.6a 行 3）
    if (indexRemoved && done.find((s) => s.step === 'bytes' && !s.done)) {
      const cur = await (store.ledgers && typeof store.ledgers.getRun === 'function' ? store.ledgers.getRun(run.runId) : store.runsTable().get(run.runId));
      const merged = [...((cur || {}).refPaths || [])];
      if (!merged.some((x) => x.engine === ref.engine && x.path === ref.path)) merged.push({ path: ref.path, expiresAt: ref.expiresAt, engine: ref.engine });
      await writeRefPaths(run.runId, merged);
      const failure = { code: done.find((s) => s.step === 'bytes' && !s.done)?.code || 'DEPENDENCY_MISSING', stage: 'persist', detailRedacted: `refTTL 删 ${ref.path} 失败：${done.find((s) => s.step === 'bytes' && !s.done)?.note || ''}`, retryable: true, nextAction: '删除出口失败 ⇒ 下轮 sweep 重试；连续失败查 deleteFile 通道' };
      if (cur && !cur.failure) await writeFailure(run.runId, failure);
    }
    const complete = done.every((s) => s.done);
    if (complete) counters.purged++; else counters.failed++;
    if (!complete) log('warn', `refTTL ${run.runId}:${ref.path} 四步未全中：${done.filter((s) => !s.done).map((s) => s.step).join(',')}（不得对外宣称已删除）`);
    return { runId: run.runId, path: ref.path, rule, deleted: complete, steps: done };
  }

  async function writeFailure(runId, failure) {
    const L = store.ledgers;
    if (L && typeof L.putRun === 'function') return L.putRun({ runId, failure }, { partial: true });
    const cur = await store.runsTable().get(runId);
    if (!cur) return null;
    return store.runsTable().put(runId, { ...cur, runId, failure, updatedAt: clock() });
  }

  /**
   * 一轮清扫。
   * @param {{now?:number, runId?:string, rule?:'ttl'|'revoked'|'manual', actor?:string}} [p]
   *   · 缺省（rule 不给）：TTL 到期的按 `ttl` 删；产物授权已撤回的**无视 TTL 立即**按 `revoked` 删。
   *   · `rule:'manual'` 必须点名 runId：该 run 的全部 refPaths 立即删（不看 expiresAt）。
   * @returns {Promise<{scanned:number,due:number,purged:number,denied:number,failed:number,results:object[]}>}
   */
  async function sweep({ now = clock(), runId = null, rule = null, actor = 'core' } = {}) {
    if (rule != null && !PURGE_RULES.includes(rule)) throw err('BAD_SPEC', `未知 purge rule：${JSON.stringify(rule)}（只认 ${PURGE_RULES.join('/')}，§2.6a）`, { reasons: [`bad_enum:rule=${rule}`] });
    if (rule === 'manual' && !runId) throw err('BAD_SPEC', 'manual 清扫必须点名 runId（manual＝对指定 run 的全部 refPaths 立即删，不是全局开关）', { reasons: ['manual_requires_runId'] });
    if (typeof deleteFile !== 'function') {
      // fail-closed：没有删除唯一出口 ⇒ 整轮拒。**不 fallback 到 fs.rmSync**（§2.6a：删除必须走 egress 唯一出口）
      throw err('DEPENDENCY_MISSING', 'refTTL sweep：删除唯一出口（deleteFile）未注入 ⇒ 整轮拒绝（宁可拒也不误删；不 fallback 裸 fs）', { reasons: ['delete_channel_not_injected'] });
    }
    const runsT = store.runsTable();
    const archiveT = typeof store.archiveTable === 'function' ? store.archiveTable() : null;
    const services = (await store.servicesTable().entries()).map(([, x]) => x);
    const out = { scanned: 0, due: 0, purged: 0, denied: 0, failed: 0, results: [] };
    counters.swept++;
    // 候选 run：runs 表全量 + archive 表（终态 30 天搬走之后 refPaths 仍是清扫依据，§2.6a 行 1）
    const runs = [];
    const seen = new Set();
    for (const [, r] of await runsT.entries()) { runs.push(r); seen.add(r.runId); }
    if (archiveT) for (const [, r] of await archiveT.entries()) if (!seen.has(r.runId)) runs.push(r);
    for (const run of runs) {
      if (runId && run.runId !== runId) continue;
      out.scanned++;
      const refs = Array.isArray(run.refPaths) ? run.refPaths : [];
      if (!refs.length) continue;
      const revoked = await revokedFor(run);
      for (const ref of refs) {
        const expired = ref.expiresAt != null && Number.isFinite(ref.expiresAt) && ref.expiresAt <= now;
        const due = rule === 'manual' || revoked || expired;
        if (!due) continue;                       // expiresAt:null 且无撤回 ⇒ 无期限，永不 TTL 扫到
        out.due++; counters.due++;
        const effectiveRule = rule === 'manual' ? 'manual' : revoked ? 'revoked' : 'ttl';
        const r = await purgeOne(run, ref, { rule: effectiveRule, services, actor });
        out.results.push(r);
        if (r.denied) out.denied++;
      }
    }
    out.purged = out.results.filter((r) => r.deleted).length;
    out.failed = out.results.filter((r) => !r.deleted && !r.denied).length;
    return out;
  }

  return { sweep, withinEngineRoots, whitelistFor, counters: () => ({ ...counters }), VOICEPRINT_REF_TTL_MS };
}