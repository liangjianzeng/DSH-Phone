// run 编排：幂等提交、boot reconcile、超时兜底、**带硬超时且幂等的 cancel**、worker 看门狗、ctx.jobs 托管。
// ────────────────────────────────────────────────────────────────────────────
// 四条实测结论写死在这里（都是跑出来的，不是抄的）：
//   · **`owner` 必填**：`ctx.jobs.start()` 省略 owner ＝ unowned job，任何 caller 可见可控 ⇒ 这里 `owner === undefined` 直接抛。
//   · **`cancel` 自带硬超时且幂等**：重复 cancel 是记录在案的 no-op（只产一个 `cancelled` 事件）；provider/worker
//     卡死时在 `cancelTimeoutMs` 到点**本地强制结算**（`forced:true`、run 仍落 `cancelled`、`failure:null`），
//     **owner Agent 的 teardown 永不等待卡死的 worker**。返回 `{applied, settledWith, tookMs, duplicate, forced}`。
//   · **幂等提交**：只要已经拿到 `externalId` 且不是明确终态，重放一律复用（`worker_lost`/`orphan_suspect` 也算 ——
//     远端那个作业还在跑，二次提交＝多占一次 GPU）。
//   · **两套判死口径不许混算**：进程退出 ⇒ 即时 `WORKER_LOST`（走 exit 事件，不等心跳）；心跳停滞 ⇒
//     `silence > hbMissLimit × hbIntervalMs` 才判。"2 个心跳周期内拉起"只约束前者。
'use strict';
import fs from 'node:fs';
import path from 'node:path';
import { err } from './errors.mjs';
import { assertTransition, cancelAttribution, assertRunRecord, isTerminal } from './state.mjs';
import { FAILURE_CODES } from '../ledgers/vocab.mjs';
// 生产路径（provider 抛 IPC 错）也要过唯一入账口：Lane A `m0_core --case ipc-ledger` 2026-12-04 抓出
// "只有包了通道的路径会落账、provider 边界的错没人记"。码表与映射都不在这里复制（单写者同源）。
import { ERR_CODES } from '../worker/protocol.mjs';
import { recordIpcOccurrence, runFailureFor } from './ipc_failure_map.mjs';
import { acquireLease, chooseLeaseTier, isLeaseExpired, reclaimExpired } from './lease.mjs';
import './vocabcheck.mjs';   // 加载期词表体检（缺词即起不来，见该文件注释）

/**
 * @param {object} deps
 * @param {ReturnType<import('./store.mjs').createStore>} deps.store
 * @param {() => number} deps.clock
 * @param {(level:string,text:string)=>void} deps.log
 * @param {(body:any)=>Promise<any>} deps.appendStat
 * @param {{release:(g:any)=>void}} [deps.compute] grant 的 finally 兜底
 * @param {{quotaGuard?:import('./quota.mjs').QuotaGuard}} [deps]
 * @param {{cancelTimeoutMs?:number, hbIntervalMs?:number, hbMissLimit?:number, restartBudgetMs?:number}} [deps.config]
 */
/**
 * 硬超时预算的**唯一**算式（§2.4：submit/cancel 必须自带硬超时）。
 * 为什么单列成函数并机判：`Math.max(1000, NaN) === NaN`，而 `setTimeout(fn, NaN)` 被 Node 当 1 ms
 * （只留一句 TimeoutNaNWarning）—— 于是"给了超时"实际是"必定立刻超时"；反过来若 NaN 一路走到
 * `Infinity`，直取型（无 cancel）的 provider 就让作业**永远挂着**，兜底比较永远不成立。
 * 两种都是"没有超时兜底"，所以这里把所有来源都过一遍 Number.isFinite，最后落到字面量常量。
 * @returns {number} 一定是有限正数
 */
// 兜底常量的依据（lead 2026-12-04 给的 GeekPro 真机数，非拍脑袋）：
//   队列等待 P50 30.4 s / **P95 57.8 s**（512²）；P50 75.8 s / **P95 119.4 s**（1024²）；
//   空队等待 1–2 ms；1024² 稳态 service 19.0–19.3 s。
// ⇒ 最坏合法路径 ≈ 119.4 + 19.3 ≈ **139 s**。旧兜底 30 s 会在合法排队中途把提交掐死（把自己的兜底
//   当成故障，比没兜底更坏），现按 ~1.3× P95 全路径取 180 s。P95 已经两分钟，任何个位数秒的兜底都是错的。
export const HARD_FLOOR_MS = 1000;                 // 显式给的正数下限（防 1ms 抖动）
export const MEASURED_P95_FULL_PATH_MS = 139_000;  // 真机 P95 排队 + 1024² service，自检拿它当校准基线
export const LAST_RESORT_MS = 180_000;
export function safeBudget(ms, config = {}, log = () => {}, who = '?') {
  const cand = [ms, config?.submitTimeoutMs, config?.generateTimeoutMs, config?.hardTimeoutMs, LAST_RESORT_MS]
    .map((v) => Number(v))
    .find((v) => Number.isFinite(v) && v > 0);
  if (cand === undefined) {
    log('error', `withTimeout 所有预算来源都不可用（ms=${ms}, config=${JSON.stringify(config || {})}）⇒ 用最后兜底 ${LAST_RESORT_MS}ms`);
    return LAST_RESORT_MS;
  }
  if (!Number.isFinite(Number(ms)) || Number(ms) <= 0) {
    log('warn', `withTimeout 收到不可用的 ms=${JSON.stringify(ms)}（provider ${who}）⇒ 走保守默认 ${Math.max(HARD_FLOOR_MS, cand)}ms，绝不静默变成永不超时`);
  }
  return Math.max(HARD_FLOOR_MS, cand);
}
// 机判（import 期即验，坏一次就整个模块起不来，不许靠人记得跑）：NaN/0/负数/字符串都必须收敛到正有限数
for (const bad of [NaN, undefined, null, 0, -5, 'abc', Infinity]) {
  const got = safeBudget(bad, {}, () => {}, 'selfcheck');
  if (!Number.isFinite(got) || got < 1000) throw new Error(`queue 自检失败：safeBudget(${String(bad)}) 返回 ${got}（预算不可用却没收敛到保守默认）`);
}
if (safeBudget(NaN, { submitTimeoutMs: NaN }, () => {}, 'selfcheck') !== LAST_RESORT_MS) {
  throw new Error('queue 自检失败：config 里的 NaN 逃过了保守默认（Math.max(NaN) 陷阱复发）');
}

/**
 * 掉线这个事实的 `failure.code` 只能取词表之家的值（lead 2026-12-04 裁 C：账本线已批准在
 * `ledgers/vocab.mjs:FAILURE_CODES` 新增 `WORKER_LOST`；此前被拒的是 **state** 里出现 `worker_lost`，
 * 那条继续有效 ⇒ state 仍走 `orphan_suspect`）。
 * 落地之前**不许借 `NODE_MISSING`/`TIMEOUT` 讲故事**，也不许在实现里写死字符串：取不到就响亮
 * `VOCAB_UNKNOWN`（与判据侧 `V.failureCode()` 同一规矩），让红因指向"词还没发下来"而不是我的逻辑。
 */
export const WORKER_LOST_CODE = 'WORKER_LOST';
export function workerLostFailureCode() {
  if (!Array.isArray(FAILURE_CODES) || !FAILURE_CODES.includes(WORKER_LOST_CODE)) {
    throw err('DEPENDENCY_MISSING', `词表之家尚无 FailureCode '${WORKER_LOST_CODE}'：不借相邻的码讲 worker 掉线这个故事`, {
      reasons: [`VOCAB_UNKNOWN:${WORKER_LOST_CODE}`],
      nextAction: '等账本线在 ledgers/vocab.mjs:FAILURE_CODES 增补 WORKER_LOST（lead 已批准），不要在 core 侧写死',
    });
  }
  return WORKER_LOST_CODE;
}

export function createQueue({ store, clock, log = () => {}, appendStat, compute = null, quotaGuard = null, config = {} }) {
  const runsT = store.runsTable();
  const archiveT = store.archiveTable();
  const cancelTimeoutMs = Number(config.cancelTimeoutMs ?? 3000);
  const hbIntervalMs = Number(config.hbIntervalMs ?? 300);
  const hbMissLimit = Number(config.hbMissLimit ?? 3);
  /** runId → {cancel(), settled} —— 在途 producer，owner 析构与 kill 都要 await 它。 */
  const inFlight = new Map();
  const counters = { fullRead: 0, readAt: 0, submits: 0, duplicateHits: 0 };

  async function putRun(rec) {
    const now = clock();
    const run = { restartCount: 0, ...rec, updatedAt: now, createdAt: rec.createdAt ?? now };
    assertRunRecord(run);                                    // owner / endpoint / idemKey 缺一项即 BAD_SPEC
    const prior = await runsT.get(run.runId);                // 覆写既有 run 也要过状态机（吞中间态是事故源）
    if (prior?.state && run.state) assertTransition(prior.state, run.state, { runId: run.runId });
    else if (run.state) assertTransition(null, run.state, { runId: run.runId });
    await runsT.put(run.runId, run);
    return run;
  }
  const getRun = (runId) => runsT.get(runId);

  /**
   * **写 run 的唯一入口**（lead 2026-12-04 裁：账本单写者）。工具线要 `recordRun`，但它不该知道表名、
   * 也不该自己凑 `owner/turn/service/endpoint/attempt` —— 那些是 core 作为编排方才有的上下文。
   * 这里补齐 core 侧上下文之后，**仍然把行交给账本的 `putRun`**（`ledgers/runs_ledger.mjs`）：
   * §2.6 字段校验、`runDrift()` 漂移告警、seq/append-only、终态收口都在它那边，绕开＝漂移检查看不见。
   * 账本没接上时才退回本模块的 `putRun`（同一条 assertRunRecord 路径），并且响亮 warn。
   */
  async function recordRun(row = {}) {
    if (!row?.runId) throw err('BAD_SPEC', 'recordRun 需要 runId（不落账的生成不算成功，§2.5）', { reasons: ['missing:runId'] });
    const defined = Object.fromEntries(Object.entries(row).filter(([, v]) => v !== undefined && v !== null));
    const prior = await runsT.get(row.runId);
    const rec = {
      restartCount: 0, attempt: 1, turn: 1, scene: null, dispatch: 'queued',
      ...(prior || {}), ...defined,
      owner: row.owner || prior?.owner || row.sessionId || 'dsh-local',
      sessionId: row.sessionId || prior?.sessionId || 'ses_unowned',
      // provider 还没回 endpoint 时 `endpoint: null` 是合法输入，但 RunRecord 要求非空 ⇒ 'pending' 是
      // "尚未知"的显式标记（与 measured 的 null+notes 同一口径），submit 后由 task.endpoint 覆盖。
      endpoint: row.endpoint ?? prior?.endpoint ?? 'pending',
      state: row.state || prior?.state || 'queued',
    };
    if (rec.sessionId === 'ses_unowned') log('warn', `run ${rec.runId} 没有 sessionId ⇒ 落 'ses_unowned' 并响亮告警：调用方（工具面）该把会话 id 传进来，配额/指标都按会话分桶`);
    const L = store?.ledgers;
    if (L && typeof L.putRun === 'function') return L.putRun(rec);
    log('warn', `recordRun(${rec.runId})：账本 putRun 未注入 ⇒ 退回 core 侧 putRun（同一套 assertRunRecord，但没有 runDrift/seq 视角，请尽快接账本）`);
    return putRun(rec);
  }

  /** 唯一的状态写入口：过状态机 + 追加 settle/cancel 事件。 */
  async function updateRun(runId, patch = {}, { from, event } = {}) {
    const run = await runsT.get(runId);
    if (!run) throw err('BAD_SPEC', `run ${runId} 不存在`, { reasons: ['run_missing'] });
    const next = patch.state ?? from;
    if (next && next !== run.state) assertTransition(run.state, next, { runId });
    const merged = { ...run, ...patch, ...(patch.recovery ? { recovery: { ...(run.recovery || {}), ...patch.recovery } } : {}), updatedAt: clock() };
    await runsT.put(runId, merged);
    if (event) await appendStat(event);
    if (next && isTerminal(next)) {
      await quotaGuard?.markIdle?.({ sessionId: merged.sessionId, runId });
      compute?.release?.(merged.grant);
    }
    return merged;
  }

  async function listRuns({ owner, states, limit = 50 } = {}) {
    const rows = (await runsT.entries()).map(([, r]) => r);
    return rows
      .filter((r) => (owner == null || r.owner === owner))
      .filter((r) => !states || !states.length || states.includes(r.state))
      .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
      .slice(0, limit);
  }

  /**
   * 幂等提交（§3.2-5 的重放判定）。`idemKey` 命中已提交记录 ⇒ 复用，**后端提交次数不增加**。
   * @param {{run:object, doSubmit:() => Promise<{dispatch:string, externalId?:string, estimate?:object}>, sessionId?:string}} p
   */
  async function submitIdempotent({ run, doSubmit } = {}) {
    if (!run?.runId) throw err('BAD_SPEC', 'submitIdempotent 需要 run.runId', { reasons: ['missing:runId'] });
    const existing = await runsT.get(run.runId);
    if (existing?.externalId && !['failed', 'cancelled'].includes(existing.state)) {
      counters.duplicateHits++;
      await appendStat({ kind: 'submit', runId: run.runId, provider: existing.provider, outcome: 'deduped', rule: `idemKey=${existing.idemKey}`, actor: 'core' });
      return { deduped: true, run: existing, note: `idemKey=${existing.idemKey} 已提交，复用 ${existing.externalId}` };
    }
    counters.submits++;
    const r = await doSubmit();
    // `evidenceBits` 以前整个被丢 ⇒ run 行答不出"哪一版 provider 出的这张图"。带上可回答的子集，
    // 取不到写 null（占位词 'unknown'/'n/a' 是 Lane A 负控的靶子，这里一个都不许出现）。
    const eb = r.evidenceBits || {};
    const evidenceBits = eb ? {
      providerVersion: eb.providerVersion ?? null, echoTrace: eb.echoTrace ?? null, requestId: eb.requestId ?? null,
      paramsSha16: eb.paramsSha16 ?? null, modelSha: eb.modelSha ?? null, modelShaSource: eb.modelShaSource ?? null,
    } : null;
    const saved = await putRun({ ...(existing || {}), ...run, state: 'submitted', dispatch: r.dispatch, externalId: r.externalId ?? null, estimate: r.estimate ?? existing?.estimate ?? null, evidenceBits });
    await appendStat({
      kind: 'submit', runId: run.runId, provider: run.provider, service: run.service, recipe: run.recipe?.id,
      sessionId: run.sessionId, outcome: 'submitted', usage: { gpuMs: r.estimate?.gpuMs ?? null, queueWaitMs: r.estimate?.queueWaitMs ?? null }, actor: 'core',
    });
    return { deduped: false, run: saved };
  }

  /**
   * boot reconcile：未知态 → `orphan_suspect`，且**保留** `externalId / endpoint / refPaths`（重启后要能找回那台机器那端口）。
   * @param {{probe?:(run:object)=>Promise<{reachable:boolean, externalKnown?:boolean, state?:string}>}} [p]
   */
  async function reconcileRuns({ probe } = {}) {
    const out = { reconciled: 0, orphan_suspect: [], recovered: [], lostFields: [], leasesReclaimed: [] };
    for (const [runId, run] of await runsT.entries()) {
      if (isTerminal(run.state)) continue;
      out.reconciled++;
      let verdict = { reachable: false, externalKnown: false };
      try { verdict = probe ? (await probe(run)) || verdict : verdict; } catch { verdict = { reachable: false }; }
      const bump = { ...run.recovery, restartCount: (run.recovery?.restartCount || 0) + 1 };
      if (verdict.externalKnown && verdict.state) {
        await updateRun(runId, { state: verdict.state, recovery: bump });
        out.recovered.push(runId);
      } else {
        await updateRun(runId, { state: 'orphan_suspect', recovery: bump });
        out.orphan_suspect.push(runId);
        await appendStat({ kind: 'egress', runId, outcome: 'orphan_suspect', rule: 'boot_reconcile', actor: 'core' });
      }
      const fresh = await runsT.get(runId);
      for (const f of ['externalId', 'endpoint', 'refPaths']) if (!Object.prototype.hasOwnProperty.call(fresh || {}, f)) out.lostFields.push(`${runId}.${f}`);
    }
    // 租约回收：重启后没人续租的一律过期 ⇒ core 侧取消（**不进取消率分子**）
    const all = (await runsT.entries()).map(([, r]) => r);
    for (const { runId, lease } of reclaimExpired(all, clock())) {
      await updateRun(runId, { state: 'cancelling', cancelMode: 'hard', cancelledBy: 'core' });
      await updateRun(runId, { state: 'cancelled' });
      await appendStat({ kind: 'cancel', runId, outcome: 'cancelled', cancelledBy: 'core', rule: 'lease_expired', actor: 'core' });
      out.leasesReclaimed.push(runId);
      log('warn', `租约过期回收：${runId}（tier=${lease.tier}, holder=${lease.holder}）`);
    }
    const g = (await store.runsGlobal().get()) || {};
    await store.runsGlobal().set({ ...g, lastReconcileAt: clock() });
    return out;
  }

  /**
   * 取消一条 run：**幂等 + 硬超时 + 远端失败标 orphan_suspect**。
   * @param {{runId:string, mode?:'soft'|'hard', by?:'user'|'core', reason?:string, provider?:{cancel?:(id:string,mode:string,ctx:any)=>Promise<any>, name?:string}, providerCtx?:object}} p
   */
  async function cancelRun(p = {}) {
    const { runId, mode = 'hard', by = 'user', reason = null, provider = null, providerCtx = {} } = p;
    const started = Date.now();                               // 硬超时量的是真实时间，不跟被测 clock 走
    const run = await runsT.get(runId);
    if (!run) throw err('BAD_SPEC', `job ${runId} 不存在`, { reasons: ['run_missing'] });
    if (run.state === 'cancelled') {
      return { applied: run.cancelApplied ?? false, settledWith: 'already-cancelled', tookMs: Date.now() - started, duplicate: true, forced: false, runId };
    }
    if (isTerminal(run.state)) {
      return { applied: false, settledWith: `terminal:${run.state}`, tookMs: Date.now() - started, duplicate: true, forced: false, runId };
    }
    const attrib = cancelAttribution({ by, reason });
    await updateRun(runId, { state: 'cancelling', cancelMode: mode, cancelledBy: attrib.cancelledBy });

    let applied = false, remoteFailed = false;
    const work = async () => {
      if (provider?.cancel && run.externalId) {
        const r = await provider.cancel(run.externalId, mode, providerCtx);
        applied = !!r?.applied;
        if (!applied) remoteFailed = true;
      }
      const job = inFlight.get(runId);
      if (job?.cancel) await job.cancel(reason || `core cancel ${mode}`);
    };
    let timer;
    let forced = false;
    try {
      await Promise.race([
        work(),
        new Promise((resolve) => { timer = setTimeout(() => { forced = true; log('warn', `cancel 硬超时 ${cancelTimeoutMs} ms ⇒ 本地强制结算（teardown 不等卡死的 worker）`); resolve(null); }, cancelTimeoutMs); }),
      ]);
    } catch (e) {
      remoteFailed = true;
      log('warn', `provider cancel 抛错：${e?.code || e?.message}`);
    } finally {
      clearTimeout(timer);
      inFlight.delete(runId);
    }
    const settled = await updateRun(runId, {
      state: remoteFailed && !forced ? 'orphan_suspect' : 'cancelled',
      cancelApplied: applied,
      failure: null,                                          // 取消不写 failure（判据：cancel 后不写 failure）
    });
    await appendStat({
      kind: 'cancel', runId, provider: run.provider, sessionId: run.sessionId, outcome: 'cancelled',
      cancelledBy: attrib.cancelledBy, rule: reason || (forced ? 'cancel_forced' : 'cancel'), actor: 'core',
    });
    compute?.release?.(run.grant);
    if (remoteFailed && !forced) await appendStat({ kind: 'egress', runId, outcome: 'orphan_suspect', rule: 'cancel_remote_failed', actor: 'core' });
    return {
      applied, settledWith: settled.state, tookMs: Date.now() - started, duplicate: false, forced, runId,
      countsTowardCancelRate: attrib.countsTowardCancelRate,
    };
  }

  /** 在途 producer 登记（owner 析构 / kill 两条路径都 await 它）。 */
  function attachProducer(runId, { cancel, done }) {
    if (inFlight.has(runId)) throw err('BAD_SPEC', `run ${runId} 已有在途 producer（重复登记会漏 cancel）`, { reasons: ['producer_double_attach'] });
    inFlight.set(runId, { cancel, done });
    return () => inFlight.delete(runId);
  }

  /**
   * 超时兜底：`directOnly`（OpenAI images / A1111 / TGI 这类不实现 cancel 的后端）也必须收口（Q8）。
   * 超时写 `TIMEOUT` 事件，并在 provider 有 cancel 时补发 hard cancel。
   */
  async function withTimeout({ provider, runId = 'mr-timeout', externalId = null, providerCtx, ms = 30000, work } = {}) {
    // **硬超时不许是 NaN/负数**：`setTimeout(fn, NaN)` 会被 Node 当成 1 ms（只留一句 TimeoutNaNWarning），
    // 于是"有超时"变成"必定立刻超时"，或者反过来 NaN 走上层默认＝根本没有超时 —— 两种都是 §2.4
    // "cancel/submit 必须自带硬超时"的反面。调用方（工具线的 estimate）给不出可信数字时，退回配置预算。
    const budget = safeBudget(ms, config, (lv, t) => log(lv, t), provider?.name);
    let timer;
    const guard = new Promise((_, rej) => {
      timer = setTimeout(() => {
        const e = err('TIMEOUT', `${budget} ms 内未收口（provider ${provider?.name || '?'} ${provider?.cancel ? '有' : '无'} cancel）`, { stage: 'watch', retryable: true, nextAction: '确认后端是否仍在跑；必要时手动中断该 externalId' });
        rej(e);
      }, budget);
    });
    try {
      return await Promise.race([Promise.resolve().then(() => work()), guard]);
    } catch (e) {
      // —— 生产路径的 IPC 入账（Lane A ipc-ledger 第 1 条：真 IPC 错必须两处落账：egress 事件 + attempts[].lastError）
      // 规矩同 `ipc_ingest.mjs`：**入账绝不允许改变抛出的错误对象**，失败只降级成 note。
      const ipcCode = e?.ipcCode ?? (ERR_CODES.has(e?.code) ? e.code : null);
      let taxonomy = null;
      if (ipcCode) {
        try {
          const book = runFailureFor(ipcCode);                 // 表外码在这里响亮抛 VOCAB_UNKNOWN（本层降级掉，直连 API 仍响亮）
          taxonomy = book.code ?? null;                        // null＝"没有 run 级词"，ipcCode 自己留在 egress 事件上
        } catch (mapErr) {
          log('error', `IPC 码 ${ipcCode} 映射失败 ⇒ run 级 taxonomy 留 null（词表外字符串不许进账本）：${String(mapErr?.message || mapErr)}`);
          taxonomy = null;
        }
        try {
          await recordIpcOccurrence({
            ipcCode, runId, provider: provider?.name ?? null,
            detail: e?.message ? String(e.message).slice(0, 200) : null,
            appendStat,
            updateRun: (id, patch) => updateRun(id, patch),
            stampTruth: async (id, note) => { const cur = await getRun(id); if (!cur) return null; return updateRun(id, { truth: { ...(cur.truth || {}), mismatch: [...new Set([...(cur.truth?.mismatch || []), note])] } }); },
            markAttempt: async (id, code) => { const cur = await getRun(id); if (!cur) return null; return updateRun(id, { attempts: [...(cur.attempts || []), { at: clock(), lastError: `IPC ${code}`, stage: runFailureFor(code).stage }] }); },
          });
        } catch (bookErr) {
          log('error', `IPC 入账失败（已降级为 note，不影响抛出的错误）：${String(bookErr?.message || bookErr)}`);
        }
      } else {
        taxonomy = FAILURE_CODES.includes(e?.code) ? e.code : 'BAD_SPEC';
        if (!FAILURE_CODES.includes(e?.code)) log('warn', `taxonomy '${e?.code}' 不在词表之家 ⇒ 记 BAD_SPEC 并留 warn（不原样透传词表外字符串）`);
      }
      await appendStat({ kind: 'submit', runId, provider: provider?.name ?? null, outcome: 'rejected', taxonomy, actor: 'core' });
      if (e?.code === 'TIMEOUT' && provider?.cancel && externalId) {
        const r = await provider.cancel(externalId, 'hard', providerCtx || {}).catch((x) => ({ applied: false, note: String(x?.message || x) }));
        e.cancelAttempted = true;
        e.cancelApplied = !!r?.applied;
      }
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * worker 看门狗（心跳停滞口径，与"进程退出即时判定"分开）。
   * @param {{hbFile:string, periodMs?:number, periods?:number, timeoutMs?:number, runId?:string}} p
   */
  async function watchWorker({ hbFile, periodMs = hbIntervalMs, periods = hbMissLimit, timeoutMs = 4000, runId = 'mr-worker' } = {}) {
    const started = Date.now();
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      let hb = null;
      try { hb = JSON.parse(fs.readFileSync(hbFile, 'utf8')); } catch { /* 还没落第一拍 */ }
      const nowMs = Date.now();
      const staleForMs = hb?.lastTickAt != null ? nowMs - hb.lastTickAt : null;
      const stale = !hb || (staleForMs != null && staleForMs > periodMs * periods);
      if (stale) {
        // 掉线**不占 §17.2 分母**：标记走 `queue_wait{rule:'WORKER_LOST'}`（`submit` 是 FPYR 分母基数、
        // `settle` 是结算行，写这两类都会污染口径 —— 账本线 metrics 只吃 submit/settle/card_*/cancel）。
        await appendStat({ kind: 'queue_wait', rule: 'WORKER_LOST', outcome: 'stalled', actor: 'core', runId });
        const cur = await runsT.get(runId);
        // **不自造第 9 个 state**：§2.6 的 8 态里没有 `worker_lost`，账本线的 `transition()` 也会拒收；
        // 掉线事实落在 `recovery.workerLost` + 上面那条事件里。
        //
        // `failure.code` 的口径（账本线 2026-12-04 裁，语义归词表之家）：**不许借 `NODE_MISSING`** ——
        // 那个码在 §2.6 里指 Comfy 图缺节点，排障的人会被带去翻自定义节点，而真相是 worker 进程没了。
        // 19 个码里没有"worker 死亡"，所以按**我们能观测到的两种死法**分别落到语义正确的码：
        //   · 进程已退出（hb 里的 pid 已不存在）⇒ `DEPENDENCY_MISSING`（worker 是我们依赖的组件，它不在了）
        //   · 进程还在但心跳停滞 ⇒ `TIMEOUT`（依赖在、承诺的节拍没来）
        // 原文与事实（`WORKER_LOST：…`、`recovery.workerLost/workerLostAt/staleForMs`）保持不变，
        // 同一件事在账本里只允许一个版本的事实源。
        const pid = Number.isInteger(hb?.pid) ? hb.pid : null;
        let pidAlive = null;
        if (pid != null) {
          try { process.kill(pid, 0); pidAlive = true; }
          catch (e) { pidAlive = e?.code === 'ESRCH' ? false : null; }   // EPERM 等 ⇒ 未知，不硬判
        }
        const died = pidAlive === false;
        const lostCode = workerLostFailureCode();   // 值只从词表之家拿（见文件底部），这里只持有名字
        const lostMessage = died
          ? `WORKER_LOST：worker 进程已退出（pid=${pid} 已不存在，hb 停在 ${staleForMs}ms 前）`
          : `WORKER_LOST：worker 心跳停滞 ${staleForMs}ms（阈值 ${periodMs}×${periods}，pid=${pid ?? '未知'}${pidAlive === true ? ' 仍在' : ' 存在性未知(EPERM 不硬判)'}）`;
        let stateWritten = cur?.state ?? null;
        if (cur && !isTerminal(cur.state) && cur.state !== 'orphan_suspect') {
          await updateRun(runId, {
            state: 'orphan_suspect',
            failure: { code: lostCode, stage: 'submit', message: lostMessage, retryable: true },
            recovery: {
              ...(cur.recovery || {}), lastHeartbeat: hb?.lastTickAt ?? null, workerLost: true,
              staleForMs, workerLostAt: nowMs, workerPid: pid, workerPidAlive: pidAlive, workerLostCause: died ? 'process_exit' : 'heartbeat_stale',
            },
          });
          stateWritten = 'orphan_suspect';
        }
        return {
          lost: true, workerLost: true, stateWritten, detectedInMs: nowMs - started, staleForMs,
          periodMs, periods, lastHeartbeat: hb?.lastTickAt ?? null,
          failureCode: stateWritten === 'orphan_suspect' ? lostCode : null,
          lostCause: died ? 'process_exit' : (pidAlive === true ? 'heartbeat_stale' : 'unknown'),
          note: 'state 走 orphan_suspect（§2.6 八态无 worker_lost）；掉线事实见 recovery.workerLost 与 queue_wait{rule:WORKER_LOST}；failure.code 按死法取 DEPENDENCY_MISSING(进程退出)/TIMEOUT(心跳停滞)，不借 NODE_MISSING',
        };
      }
      await new Promise((r) => setTimeout(r, Math.max(10, periodMs / 4)));
    }
    return { lost: false };
  }

  /** 归档：终态 30 天后搬 `archive`（`media_runs` 只答"现在在跑什么"，历史聚合一律走 media_stats）。 */
  async function archiveTerminal(olderThanMs = 30 * 24 * 3600 * 1000, now = clock()) {
    const moved = [];
    for (const [id, r] of await runsT.entries()) {
      if (!isTerminal(r.state)) continue;
      if (now - (r.updatedAt || r.createdAt || now) < olderThanMs) continue;
      await archiveT.put(id, r);
      await runsT.delete(id);
      moved.push(id);
    }
    return { moved: moved.length, ids: moved };
  }

  /** 租约：按预计工作量选档并领取；罩不住就拒（跨窗口不得沿用短租约跑长活）。 */
  async function grantLease({ runId, holder, kind, wallMs, durationMs, ttlMs, allowedTiers }) {
    const tier = chooseLeaseTier({ wallMs, durationMs, kind });
    const lease = acquireLease({ tier, holder, now: clock(), runId, ttlMs, allowedTiers, estWorkMs: wallMs });
    await updateRun(runId, { lease });
    await appendStat({ kind: 'vram_grant', rule: `lease:${tier}`, runId, outcome: 'leased', actor: 'core' });
    return lease;
  }

  return {
    putRun, getRun, recordRun, updateRun, listRuns, submitIdempotent, reconcileRuns, cancelRun, attachProducer,
    withTimeout, watchWorker, archiveTerminal, grantLease, isLeaseExpired,
    inFlight: () => [...inFlight.keys()], counters: () => ({ ...counters }),
  };
}

/**
 * `ctx.jobs` 的**唯一**合法用法（§2.5 + Spike A 实测）：
 *   · 不自建 JobRegistry（abstract Service，重复加载会抛），只 `attachController` + `start/kill/wait/read/remove`；
 *   · controller **必须经 `ctx.jobs`** 在插件级（非 scoped）context 注册：`ctx.effect(() => ctx.jobs.attachController(name), label)`
 *     —— 直接调实例方法会落 global 层、放行所有 owner（实测反面）；disposer 是裸函数，**没有 `.map`**；
 *   · `owner` 必填：省略 ⇒ unowned ⇒ 任何 caller 可 get/kill（实测复现）⇒ 这里直接抛；
 *   · `outputLimitBytes` 宿主不执行（声明 200 B 实测返 300 B）⇒ **截断在我们呈现层做**。
 * @param {{controllerName?:string, outputLimitBytes?:number}} [cfg]
 */
export function createJobHost(cfg = {}) {
  const controllerName = cfg.controllerName || 'media-core';
  const outputLimitBytes = Number(cfg.outputLimitBytes ?? 2048);
  /** @param {any} ctx cordis PluginContext */
  function attach(ctx) {
    // 返回裸 disposer（由 ctx.effect 的清理驱动）；**不许** .map / .dispose 链式调用
    return ctx.effect(() => ctx.jobs.attachController(controllerName), 'media:jobs-controller');
  }
  /**
   * 起一条长跑作业。`spec.owner` 缺失即抛 —— 这是"跨会话越权"唯一的机检点。
   * @param {any} jobs ctx.jobs（registry facade）
   * @param {{kind?:string, label:string, owner:string, toolCall?:string, run:(job:any)=>{cancel:()=>any, done:Promise<any>}}} spec
   */
  function start(jobs, spec) {
    if (!spec || (typeof spec === 'object' && spec.owner === undefined)) {
      throw err('NO_CONTROLLER', 'ctx.jobs.start 缺 owner ⇒ unowned job（任何 caller 可见可控），一律拒绝', { reasons: ['owner_unowned'] });
    }
    if (typeof spec.run !== 'function') throw err('BAD_SPEC', 'job spec.run 必须是 (job) => {cancel, done}', { reasons: ['bad_type:run'] });
    return jobs.start({
      kind: spec.kind || 'media',
      label: spec.label,
      owner: spec.owner,
      toolCall: spec.toolCall,
      outputLimitBytes,
      run: spec.run,
    });
  }
  /** 有界呈现：宿主不执行 outputLimitBytes ⇒ 超限落 tempDir，帧内只回摘要 + preview + id。 */
  function bounded(payload, { tempDir, id = 'out' } = {}) {
    const text = JSON.stringify(payload);
    const size = Buffer.byteLength(text, 'utf8');
    if (size <= outputLimitBytes) return { payload, truncatedBy: null, bytes: size };
    const file = `${id}-${Date.now().toString(16)}.json`;
    if (tempDir) fs.writeFileSync(path.join(tempDir, file), text);
    return {
      payload: { truncated: true, fileRef: file, preview: text.slice(0, 400), bytes: size, id },
      truncatedBy: 'core.outputLimitBytes', bytes: size,
    };
  }
  return { attach, start, bounded, controllerName, outputLimitBytes };
}
