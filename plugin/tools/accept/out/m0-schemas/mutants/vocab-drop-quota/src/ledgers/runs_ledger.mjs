// `media_runs`：外部运行记录 + boot reconcile（M0-04）
// ────────────────────────────────────────────────────────────────────────────
// 这张表**只答两件事**："现在在跑什么" 与 "重启后接着跑什么"。它按 runId 覆写，
// 会吞掉中间态 → 不许拿它做历史聚合（一切指标的唯一数据源是 `media_stats`）。
//
// 三条判据级纪律（§2.6 / §2.6a）：
//   1. `endpoint` 必填 —— 重启后要能找回那台机器那端口；`externalId` 一旦拿到就不许被
//      reconcile 抹掉（下次 boot 还要拿它去远端取消，抹了＝远端孤儿白占 GPU）。
//   2. `refPaths[]` 是 TTL 清扫器的**唯一依据**：先落表再提交（防"提交了但没登记"），
//      `expiresAt` 由 core 按 `consent.ttlMs` 算，provider 只能申报 `path`。
//   3. 未知态 → `orphan_suspect` 并写一条 `media_stats{kind:'egress',rule:'boot_reconcile'}`，
//      **不许静默**；`restartCount` 递增是 boot 自愈的凭据。
//
// 诚实产物判据（§2.7 诚实行 / M0-16）也落在这里：全节点 `execution_cached` 命中的一次
// 提交**不算一次生成** —— state 不进 succeeded、不计 usage、不落资产，只写
// `settle{rule:'CACHE_REPLAY'}`。
'use strict';
import {
  RUN_STATES, TERMINAL_STATES, STATE_TRANSITIONS, EXTERNAL_ID_KINDS, DISPATCHES,
  LEASE_TIERS, LEASE_TTL_MS, CANCEL_MODES, CANCELLED_BY, ARCHIVE_AFTER_MS, USAGE_FIELDS, USAGE_SOURCES, RUN_FIELDS, WORKER_LOST_CAUSES,
  CACHE_REPLAY_RULE,
} from './vocab.mjs';
import { mediaError, pickCode } from './errors.mjs';
import { scanPlaceholders } from './validate.mjs';

const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o ?? {}, k);
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
/** 首次落库就必须显式存在的字段（缺一个就是断链／找不回那台机器）。 */
const REQUIRED_ON_CREATE = ['runId', 'owner', 'sessionId', 'turn', 'provider', 'service', 'endpoint', 'idemKey', 'state', 'dispatch', 'attempt'];

// ── M3-01b 分镜父子链（Day 5–6）：chainRoot/parentRunId 的编排消费者 ──────────────────
// 拓扑是**星形**（build-plan Day 5–6「三分镜挂一个父作业」）：N 个镜头 run 共享一个 chainRoot，
// 每个镜头 run 的 parentRunId 指回链首（父作业语义的 runId）。链字段是 §2.6 RunRecord 的可选位
// （typedef :40），这里只**生产**带链字段的 run 种子，落库仍走 putRun（validateRun/状态机不碰）。
// 编排靠 tool-loop（§6.1 路 B），本 helper 零 ctx.workflowEngine——它不提交、不出网、不读时钟，
// 是纯函数：给 shotCount 与一个 runId 源，还一组待落库的种子。nextRunId 注入（便于判据用确定性
// 假 runId 测），base 是 RunRecord 的其余必填字段（owner/sessionId/... 由 core 落账时补）。
//
// shotChainTasks：一次成片拆 N 镜 ⇒ N 个种子。shot 0 是链首（parentRunId=undefined，chainRoot=自身）；
// shot i>0 的 parentRunId=链首 runId、chainRoot=链首 runId。attempt 全 1（首次）。
// shotReroll：失败单镜重跑（§2.6「failed→queued 再耗一次配额」+「attempt++/parentRunId 指回原 run」）。
// 新 run 顶替失败镜的**链上位置**：parentRunId 与 chainRoot 沿用失败镜原值（保持星形位置不变），
// attempt=失败镜 attempt+1。重跑只产生该镜的新 run，不重跑全片（build-plan Day 5–6 验收）。
export function shotChainTasks({ shotCount, nextRunId, base = {} } = {}) {
  if (!Number.isInteger(shotCount) || shotCount < 1 || shotCount > 16) {
    throw mediaError('BAD_SPEC', `shotCount 必须是 1..16 的整数（收到 ${JSON.stringify(shotCount)}）——镜头链展开不猜数，与 provider compose 同口径`);
  }
  if (typeof nextRunId !== 'function') throw mediaError('BAD_SPEC', 'shotChainTasks 需要注入 nextRunId()（runId 由 core 落账时生成，helper 不自己造 id）');
  const tasks = [];
  let chainRoot = null;
  for (let i = 0; i < shotCount; i++) {
    const runId = nextRunId(i === 0 ? 'shot' : `shot${i}`);
    if (i === 0) chainRoot = runId;               // 链首：chainRoot=自身 runId
    tasks.push({
      ...base,
      runId,
      state: 'queued',
      dispatch: 'queued',
      attempt: 1,
      shotIndex: i,
      shotCount,
      parentRunId: i === 0 ? undefined : chainRoot,  // shot 0 无父（链首）；shot i>0 指回链首
      chainRoot,
    });
  }
  return tasks;
}

export function shotReroll({ failedRun, nextRunId, base = {} } = {}) {
  if (!isObj(failedRun) || typeof failedRun.runId !== 'string' || !failedRun.chainRoot) {
    throw mediaError('BAD_SPEC', 'shotReroll 需要失败镜的 run（带 runId 与 chainRoot）——无链根则不知顶替哪个位置');
  }
  if (typeof nextRunId !== 'function') throw mediaError('BAD_SPEC', 'shotReroll 需要注入 nextRunId()');
  const runId = nextRunId(`reroll${failedRun.shotIndex ?? 0}`);
  return {
    ...base,
    runId,
    state: 'queued',
    dispatch: 'queued',
    attempt: (Number.isInteger(failedRun.attempt) ? failedRun.attempt : 1) + 1,  // §2.6 attempt++
    shotIndex: failedRun.shotIndex ?? 0,
    shotCount: failedRun.shotCount ?? 1,
    parentRunId: failedRun.parentRunId,     // 沿用失败镜的父（保持星形位置）
    chainRoot: failedRun.chainRoot,         // 同一条链
    rerollOf: failedRun.runId,              // 指回被顶替的原 run（§2.6 parentRunId 指回原 run 的链上语义）
  };
}

/**
 * @typedef {object} RunRecord  §2.6 的 RunRecord（字段名与文档逐字对齐）
 * @property {string} runId
 * @property {string} [jobId] @property {string} owner @property {string} sessionId
 * @property {number} turn @property {string} [toolCallId]
 * @property {string} provider @property {string} service @property {string} endpoint
 * @property {string} [scene]
 * @property {{id:string,sha16:string,comfyCommit?:string|null,customNodeVersions?:Record<string,string>|null}} [recipe]
 * @property {string} idemKey @property {number} attempt
 * @property {string} [parentRunId] @property {string} [chainRoot]
 * @property {'queued'|'inline'} dispatch @property {string|null} [externalId]
 * @property {typeof import('./vocab.mjs').EXTERNAL_ID_KINDS[number]} [externalIdKind]
 * @property {typeof import('./vocab.mjs').RUN_STATES[number]} state
 * @property {'soft'|'hard'} [cancelMode] @property {boolean} [cancelApplied]
 * @property {'user'|'core'} [cancelledBy]
 * @property {{tier:'short'|'long'|'train',holder:string,acquiredAt:number,ttlMs:number,renewAt:number}} [lease]
 * @property {Array<{path:string,expiresAt:number|null,engine:string}>} refPaths
 * @property {{gpuMs?:number|null,vramPeakMiB?:number|null,vramMs?:number|null,queueWaitMs?:number|null,source:Record<string,'measured'|'reported'|null>}} [usage]
 * @property {{code:string,stage:string,detailRedacted:string,retryable:boolean,nextAction:string}} [failure]
 * @property {string[]} artifacts
 * @property {{lastPolledAt?:number,pollCursor?:string,wsCursor?:number,restartCount:number}} recovery
 * @property {number} createdAt @property {number} updatedAt
 */

/**
 * 建一个 `media_runs` 账本。
 * @param {object} o
 * @param {any} o.domain            `media_runs` 域（tables: runs / archive）
 * @param {import('./stats_ledger.mjs').StatsLedger} [o.stats]  写审计事件用（不传就不写，绝不假装写过）
 * @param {() => number} [o.clock]
 * @param {(level:string,text:string)=>void} [o.log]
 * @param {boolean} [o.telemetryOff]  遥测开关（默认关闭；只影响是否额外上报，不影响落库）
 */
export function createRunsLedger({ domain, stats, clock = () => Date.now(), log = () => {}, telemetryOff = true } = {}) {
  if (!domain || typeof domain.table !== 'function' || !domain.global) {
    throw mediaError('DEPENDENCY_MISSING', 'media_runs 需要 storageDomain 域对象（table()/global）');
  }
  const runsT = domain.table('runs');
  const archiveT = domain.table('archive');
  const counters = { created: 0, updated: 0, reconciled: 0, orphan: 0, recovered: 0, cacheReplayRejected: 0, archived: 0, rejected: 0 };

  // ── 校验 ────────────────────────────────────────────────────────────────
  /** @returns {string[]} 形如 `missing:owner` / `bad_enum:state=…` 的理由清单 */
  function validateRun(run, { partial = false } = {}) {
    const reasons = [];
    if (!isObj(run)) return ['BAD_SPEC:RunRecord 必须是对象'];
    if (!partial) for (const f of REQUIRED_ON_CREATE) if (!hasOwn(run, f) || run[f] === undefined) reasons.push(`missing:${f}`);
    for (const f of ['owner', 'endpoint', 'idemKey']) {
      if (hasOwn(run, f) && (typeof run[f] !== 'string' || !run[f].length)) reasons.push(`missing:${f}`);
    }
    if (hasOwn(run, 'state') && !RUN_STATES.includes(run.state)) reasons.push(`bad_enum:state=${run.state}`);
    if (hasOwn(run, 'dispatch') && !DISPATCHES.includes(run.dispatch)) reasons.push(`bad_enum:dispatch=${run.dispatch}`);
    if (hasOwn(run, 'externalIdKind') && run.externalIdKind != null && !EXTERNAL_ID_KINDS.includes(run.externalIdKind)) {
      reasons.push(`bad_enum:externalIdKind=${run.externalIdKind}`);
    }
    // 收紧（2026-12-04，与 impl-tools 的契约机检同步）：**有 externalId 就必须说得出它是哪种 id**。
    // 光有 id 没有 kind ⇒ 重启后无法判定该去哪个后端查它，取证只能猜；反之只有 kind 没 id 也是噪声。
    if (hasOwn(run, 'externalId') && run.externalId != null) {
      if (!hasOwn(run, 'externalIdKind') || run.externalIdKind == null) reasons.push('missing:externalIdKind');
      else if (run.externalIdKind === 'none') reasons.push('inconsistent:externalIdKind=none 但 externalId 有值');
    } else if (hasOwn(run, 'externalIdKind') && run.externalIdKind != null && run.externalIdKind !== 'none') {
      reasons.push('inconsistent:externalIdKind 有值但 externalId 为空');
    }
    if (hasOwn(run, 'attempt') && !Number.isInteger(run.attempt)) reasons.push(`bad_type:attempt`);
    if (hasOwn(run, 'refPaths') && !Array.isArray(run.refPaths)) reasons.push(`not_array:refPaths`);
    if (Array.isArray(run.refPaths)) {
      run.refPaths.forEach((r, i) => {
        if (!isObj(r)) { reasons.push(`bad_type:refPaths[${i}]`); return; }
        if (typeof r.path !== 'string' || !r.path.length) reasons.push(`missing:refPaths[${i}].path`);
        if (typeof r.engine !== 'string' || !r.engine.length) reasons.push(`missing:refPaths[${i}].engine`);
        if (!hasOwn(r, 'expiresAt')) reasons.push(`missing:refPaths[${i}].expiresAt`);
        else if (r.expiresAt !== null && !Number.isFinite(r.expiresAt)) reasons.push(`bad_type:refPaths[${i}].expiresAt`);
      });
    }
    if (hasOwn(run, 'artifacts') && !Array.isArray(run.artifacts)) reasons.push(`not_array:artifacts`);
    if (hasOwn(run, 'usage') && run.usage != null) {
      if (!isObj(run.usage)) reasons.push('bad_type:usage');
      else {
        for (const f of USAGE_FIELDS) {
          const v = run.usage[f];
          if (v === undefined) continue;
          // 收紧：出现过的量必须声明来源（`measured|reported|null`）。没有来源的数＝不知道是探针量的
          // 还是后端报的，§2.7 的实测/自报对账（truth.mismatch）从此无从谈起。
          if (!run.usage.source || !hasOwn(run.usage.source, f)) {
            reasons.push(`missing:usage.source.${f}`);
          } else {
            const src = run.usage.source[f];
            if (src === null) {
              // 来源 null ＝"不知道这数哪来的"。跟一个具体的数放在一起就是假账：
              // §2.7 的实测/自报对账（truth.mismatch）从此无从谈起。两边要么都未知，要么说得出来源。
              if (v !== null) reasons.push(`inconsistent:usage.${f} 有值但 usage.source.${f}=null（来源未知）`);
            } else if (!USAGE_SOURCES.includes(src)) {
              reasons.push(`bad_enum:usage.source.${f}=${JSON.stringify(src)}`);
            } else if (v === 0) {
              reasons.push(`PLACEHOLDER_ZERO:usage.${f}`);   // 到这里只剩 reported 能为 0：0 是占位不是实测
            }
          }
          if (v === null) continue;
          if (typeof v !== 'number' || !Number.isFinite(v)) reasons.push(`bad_type:usage.${f}=${JSON.stringify(v)}`);
        }
      }
    }
    if (hasOwn(run, 'lease') && run.lease != null) {
      if (!isObj(run.lease)) reasons.push('bad_type:lease');
      else {
        if (!LEASE_TIERS.includes(run.lease.tier)) reasons.push(`bad_enum:lease.tier=${run.lease.tier}`);
        if (!Number.isFinite(run.lease.ttlMs) || run.lease.ttlMs <= 0) reasons.push('bad_type:lease.ttlMs');
      }
    }
    // worker 掉线的**死法**必须说清（lead 裁定 2026-12-04 边界 2）：标了 workerLost 却不写死法，
    // 就把"7 ms 即时判"与"3 拍心跳停滞"塌成一格 —— 两套判死口径正是排障要看的区别。
    if (isObj(run.recovery)) {
      const rc = run.recovery;
      if (rc.workerLost === true && !hasOwn(rc, 'workerLostCause')) reasons.push('missing:recovery.workerLostCause');
      if (hasOwn(rc, 'workerLostCause') && rc.workerLostCause != null && !WORKER_LOST_CAUSES.includes(rc.workerLostCause)) {
        reasons.push(`bad_enum:recovery.workerLostCause=${rc.workerLostCause}`);
      }
    }
    if (hasOwn(run, 'cancelMode') && run.cancelMode != null && !CANCEL_MODES.includes(run.cancelMode)) reasons.push(`bad_enum:cancelMode=${run.cancelMode}`);
    if (hasOwn(run, 'cancelledBy') && run.cancelledBy != null && !CANCELLED_BY.includes(run.cancelledBy)) reasons.push(`bad_enum:cancelledBy=${run.cancelledBy}`);
    // 占位值：库里不许出现 ''（未知用 null）；usage 里的 0 另按未观测处理
    reasons.push(...scanPlaceholders({ ...run, usage: undefined }, 'run').filter((r) => !r.includes('.usage.')));
    return reasons;
  }

  /** 漂移字段（§2.6 没有的键）。不致命，但必须可见 —— 见 vocab:RUN_FIELDS 的注释。 */
  function runDrift(run) {
    if (!isObj(run)) return [];
    return Object.keys(run).filter((k) => !RUN_FIELDS.includes(k));
  }

  // ── 写路径 ──────────────────────────────────────────────────────────────
  /**
   * 落一条 run（首次 put 全量校验；已存在则浅合并 + 局部校验）。
   * 覆写是这张表的常态（state 机推进），所以 `update` 允许 —— append-only 只属于 stats。
   * @param {Partial<RunRecord>} input
   * @param {{partial?:boolean, expectState?:string[]}} [opts]
   */
  async function putRun(input, { partial, expectState } = {}) {
    if (!isObj(input) || typeof input.runId !== 'string' || !input.runId) {
      counters.rejected++;
      throw mediaError('BAD_SPEC', 'RunRecord.runId 必填（`mr-<short>`）');
    }
    const existing = await runsT.get(input.runId);
    const isCreate = !existing;
    const p = partial === true || !isCreate;
    const reasons = validateRun(input, { partial: p });
    if (reasons.length) {
      counters.rejected++;
      const code = pickCode(reasons, 'BAD_SPEC');
      throw mediaError(code, `拒绝落库 media_runs/${input.runId}：${reasons.join(', ')}`, { reasons });
    }
    if (expectState && !expectState.includes((existing || {}).state)) {
      counters.rejected++;
      throw mediaError('BAD_SPEC', `run ${input.runId} 当前 state=${(existing || {}).state}，不在期望 ${expectState.join('/')} 内`);
    }
    const drift = runDrift(input);
    if (drift.length) log('warn', `run ${input.runId} 含 §2.6 之外的字段（漂移，不致命）：${drift.join(', ')} —— 模型/配方请写进 manifest 血缘与 media_models，别在 run 表里留第二份真相`);
    const now = clock();
    const merged = {
      ...(existing || {}),
      ...stripUndefined(input),
      recovery: { restartCount: 0, ...((existing || {}).recovery || {}), ...(input.recovery || {}) },
      refPaths: input.refPaths ?? (existing || {}).refPaths ?? [],
      artifacts: input.artifacts ?? (existing || {}).artifacts ?? [],
      createdAt: (existing || {}).createdAt ?? input.createdAt ?? now,
      updatedAt: now,
    };
    await runsT.put(merged.runId, merged);
    if (isCreate) counters.created++; else counters.updated++;
    log('run', `${isCreate ? 'put' : 'update'} ${merged.runId} state=${merged.state}`);
    return merged;
  }

  const getRun = (runId) => runsT.get(runId);

  /** 状态推进：只准走 STATE_TRANSITIONS，跳步（queued→succeeded）一律 BAD_SPEC。 */
  async function transition(runId, next, patch = {}, { reason } = {}) {
    if (!RUN_STATES.includes(next)) throw mediaError('BAD_SPEC', `未知 state：${next}`);
    const cur = await runsT.get(runId);
    if (!cur) throw mediaError('BAD_SPEC', `run ${runId} 不存在`);
    const allowed = STATE_TRANSITIONS[cur.state] || [];
    if (cur.state !== next && !allowed.includes(next)) {
      throw mediaError('BAD_SPEC', `非法状态迁移 ${cur.state} → ${next}（允许：${allowed.join('/') || '终态不可动'}）${reason ? '：' + reason : ''}`);
    }
    return putRun({ ...patch, runId, state: next }, { partial: true });
  }

  /**
   * 外部 id 只能**首次**写入；拿到不同的 second value 一律拒（防"换 externalId"造孤儿）。
   */
  async function attachExternalId(runId, externalId, kind = 'none') {
    if (externalId != null && (typeof externalId !== 'string' || !externalId.length)) {
      throw mediaError('BAD_SPEC', `externalId 必须是非空字符串或 null，收到 ${JSON.stringify(externalId)}`);
    }
    if (!EXTERNAL_ID_KINDS.includes(kind)) throw mediaError('BAD_SPEC', `externalIdKind 越出枚举：${kind}`);
    const cur = await runsT.get(runId);
    if (!cur) throw mediaError('BAD_SPEC', `run ${runId} 不存在`);
    if (cur.externalId != null && cur.externalId !== externalId) {
      throw mediaError('BAD_SPEC', `run ${runId} 已绑定 externalId=${cur.externalId}，拒绝改成 ${externalId}（远端那个作业仍在跑，换号＝孤儿）`);
    }
    return putRun({ runId, externalId: externalId ?? null, externalIdKind: kind }, { partial: true });
  }

  /**
   * 引擎侧落盘登记（§2.6a）：provider 只能申报 `path`，`expiresAt` 由 core 按
   * `consent.ttlMs` 算 —— 这是 TTL 清扫器的唯一依据，**先落表再提交**。
   */
  async function registerRefPaths(runId, entries, { ttlMs = null } = {}) {
    if (!Array.isArray(entries)) throw mediaError('BAD_SPEC', 'refPaths 必须是数组（无登记＝空数组，不许缺字段）');
    const now = clock();
    const normalized = entries.map((e) => {
      if (!isObj(e)) throw mediaError('BAD_SPEC', `refPaths 项必须是对象，收到 ${JSON.stringify(e)}`);
      const expires = e.expiresAt === undefined ? (ttlMs == null ? null : now + ttlMs) : e.expiresAt;
      return { path: e.path, expiresAt: expires === undefined ? null : expires, engine: e.engine };
    });
    const cur = await runsT.get(runId);
    if (!cur) throw mediaError('BAD_SPEC', `run ${runId} 不存在`);
    const seen = new Set((cur.refPaths || []).map((r) => `${r.engine}|${r.path}`));
    const merged = [...(cur.refPaths || [])];
    for (const r of normalized) if (!seen.has(`${r.engine}|${r.path}`)) merged.push(r);
    return putRun({ runId, refPaths: merged }, { partial: true });
  }

  /** 用量记账：逐字段标来源；未观测 → null（不许 0 冒充）。 */
  async function recordUsage(runId, usage = {}, source = {}) {
    const cur = await runsT.get(runId);
    if (!cur) throw mediaError('BAD_SPEC', `run ${runId} 不存在`);
    const next = { ...(cur.usage || {}), source: { ...((cur.usage || {}).source || {}), ...source } };
    // `gpuMs` 是**弃用别名**（真机定案：它装的从来是墙钟跨度 execution_end − execution_start，不是 GPU 占用）。
    // 读路径照旧认它，新写一律归一到权威字段 `execSpanMs` 并留痕 —— "不得新写"要有可审计的执行，不能靠自觉。
    let incoming = usage;
    if (hasOwn(usage, 'gpuMs') && !hasOwn(usage, 'execSpanMs') && usage.gpuMs != null) {
      incoming = { ...usage, execSpanMs: usage.gpuMs };
      const seen = new Set([...((cur.usage || {}).legacyWritten || []), ...source.legacyWritten || []]);
      seen.add('gpuMs');
      next.legacyWritten = [...seen];
      // 来源标签也要跟着搬：权威字段没有 provenance，比字段本身缺失更糟（数出来的数没人知道从哪来）
      if (next.source.gpuBusyMs === undefined && source.gpuBusyMs === undefined) {
        const gpuSrc = source.gpuMs ?? next.source.gpuMs ?? null;
        if (next.source.execSpanMs === undefined) next.source.execSpanMs = gpuSrc;
      }
    }
    if (incoming.gpuMs != null && incoming.execSpanMs != null && incoming.gpuMs !== incoming.execSpanMs) {
      throw mediaError('BAD_SPEC', `run ${runId}：gpuMs(${incoming.gpuMs}) 与 execSpanMs(${incoming.execSpanMs}) 同时写且不相等 ⇒ 同一物理量两份口径，必须有人裁定后再写`);
    }
    // 墙钟当占用：没量过就别填 gpuBusyMs（方法名 + measured 标签是它唯一的合法性来源）
    if (hasOwn(incoming, 'gpuBusyMs') && incoming.gpuBusyMs != null) {
      const mergedSrc = { ...next.source };
      if (mergedSrc.gpuBusyMs !== 'measured') throw mediaError('BAD_SPEC', `run ${runId}：gpuBusyMs 只有按 busy 口径**实测**才许有值（source.gpuBusyMs 必须是 measured）；未观测请写 null，拿墙钟跨度冒充占用会把准入并发算歪`);
      if (typeof incoming.gpuBusyMethod !== 'string' || incoming.gpuBusyMethod.trim().length < 4) throw mediaError('BAD_SPEC', `run ${runId}：gpuBusyMs 有值却缺 gpuBusyMethod（用什么计数器量的），无法复核 ⇒ 拒绝`);
    }
    for (const f of USAGE_FIELDS) if (hasOwn(incoming, f)) next[f] = incoming[f] === undefined ? null : incoming[f];
    return putRun({ runId, usage: next }, { partial: true });
  }

  /** 租约：按时长档授予（§11）。同一 holder 续期；他人持有且未过期 → 拒。 */
  async function acquireLease(runId, { holder, tier = 'short', ttlMs } = {}) {
    if (!holder) throw mediaError('BAD_SPEC', 'lease.holder 必填（无主租约＝泄漏的入口）');
    if (!LEASE_TIERS.includes(tier)) throw mediaError('BAD_SPEC', `未知租约档：${tier}（可用 ${LEASE_TIERS.join('/')}）`);
    const cur = await runsT.get(runId);
    if (!cur) throw mediaError('BAD_SPEC', `run ${runId} 不存在`);
    const now = clock();
    if (cur.lease && cur.lease.holder !== holder && (cur.lease.renewAt || 0) + cur.lease.ttlMs > now) {
      throw mediaError('BAD_SPEC', `run ${runId} 租约在 ${cur.lease.holder} 手里且未过期，${holder} 不得抢占`);
    }
    const lease = { tier, holder, acquiredAt: cur.lease?.holder === holder ? cur.lease.acquiredAt : now, ttlMs: ttlMs || LEASE_TTL_MS[tier], renewAt: now };
    return putRun({ runId, lease }, { partial: true });
  }
  async function releaseLease(runId, holder) {
    const cur = await runsT.get(runId);
    if (!cur || !cur.lease) return { released: false, reason: '无租约' };
    if (holder && cur.lease.holder !== holder) throw mediaError('BAD_SPEC', `租约属于 ${cur.lease.holder}，${holder} 无权释放`);
    return putRun({ runId, lease: null }, { partial: true }).then((r) => ({ ...r, released: true }));
  }

  /** 取消登记：`cancelledBy` 决定 §17.2 取消率的分子归属（user 进分子，core 另列）。 */
  async function markCancelling(runId, { mode = 'hard', cancelledBy = 'user', applied = false } = {}) {
    if (!CANCELLED_BY.includes(cancelledBy)) throw mediaError('BAD_SPEC', `cancelledBy 越出枚举：${cancelledBy}`);
    return transition(runId, 'cancelling', { cancelMode: mode, cancelApplied: applied, cancelledBy });
  }

  /**
   * 取消登记（§17.2 取消率的**唯一写入点**）。真取消/超时兜底由 core 与 worker 做，
   * 这里只把事实落账：state → `cancelling`（带 `cancelMode/cancelApplied/cancelledBy`）
   * ＋ 一条 `media_stats{kind:'cancel'}`。
   *
   * 口径纪律：`cancelledBy` 缺省 `user`；**超时兜底/配额挂起/租约回收/owner 析构＝core**，
   * 传 `timeoutFallback:true` 而没显式给 `cancelledBy` 时自动归 `core`（否则取消率会被
   * 虚高到用户头上）。已终态的 run 不再写 cancel 事件 —— 给一个不存在的取消计数＝造假。
   *
   * @param {string} runId
   * @param {{mode?:'soft'|'hard', cancelledBy?:'user'|'core', applied?:boolean, reason?:string,
   *          timeoutFallback?:boolean, taxonomy?:string}} [o]
   * @returns {Promise<{applied:boolean, note:string, timeoutFallback:boolean, run:any, statEvent:any}>}
   */
  async function cancelRun(runId, { mode = 'hard', cancelledBy, applied = false, reason = '', timeoutFallback = false, taxonomy } = {}) {
    if (!CANCEL_MODES.includes(mode)) throw mediaError('BAD_SPEC', `cancelMode 越出枚举：${mode}`);
    const who = cancelledBy || (timeoutFallback ? 'core' : 'user');
    if (!CANCELLED_BY.includes(who)) throw mediaError('BAD_SPEC', `cancelledBy 越出枚举：${who}`);
    const cur = await runsT.get(runId);
    if (!cur) throw mediaError('BAD_SPEC', `run ${runId} 不存在，取消无从登记`);
    if (TERMINAL_STATES.includes(cur.state)) {
      return { applied: false, note: `已是终态 ${cur.state}，不重复计取消`, timeoutFallback: false, run: cur, statEvent: null };
    }
    const rule = timeoutFallback ? 'timeout_fallback' : (applied ? 'provider_applied' : 'pending');
    const run = await transition(runId, 'cancelling', { cancelMode: mode, cancelApplied: applied, cancelledBy: who }, { reason });
    const statEvent = stats
      ? await stats.append({
        kind: 'cancel', runId, provider: cur.provider, service: cur.service, sessionId: cur.sessionId,
        recipe: cur.recipe?.id ?? null, scene: cur.scene ?? null,
        cancelledBy: who, rule, outcome: 'cancelled', taxonomy: taxonomy ?? (reason || undefined), actor: who,
      })
      : null;
    log('run', `cancel ${runId} mode=${mode} by=${who} applied=${applied} rule=${rule}`);
    return { applied, note: `${mode} 取消已登记（${who}，${rule}）${reason ? '：' + reason : ''}`, timeoutFallback, run, statEvent };
  }

  /** 取消落定：`cancelling → cancelled`（幂等，已终态直接回原样，不重复写事件）。 */
  async function markCancelled(runId, { cancelledBy, applied = true } = {}) {
    const cur = await runsT.get(runId);
    if (!cur) throw mediaError('BAD_SPEC', `run ${runId} 不存在`);
    if (cur.state === 'cancelled') return { cancelled: true, already: true, run: cur };
    if (TERMINAL_STATES.includes(cur.state)) return { cancelled: false, already: false, run: cur, note: `终态 ${cur.state} 不得改写为 cancelled` };
    const run = await transition(runId, 'cancelled', {
      cancelApplied: applied,
      ...(cancelledBy ? { cancelledBy } : {}),
    });
    return { cancelled: true, already: false, run };
  }

  // ── 诚实产物：缓存回放不算一次生成 ──────────────────────────────────────
  /**
   * 一次提交的收口（M0-16 的账本半边）。
   *
   * 真生成 vs 缓存回放的**唯一信号**是 `/history` 的 `execution_cached`：
   * 全节点命中 ⇒ 不算一次生成 —— state 不进 succeeded、不计 usage、不落资产、
   * 不进配额计量，只写一条 `media_stats{kind:'settle', rule:'CACHE_REPLAY'}`。
   * provider 自报 `cachedNodes` 与 core 从 `/history` 读到的不符 ⇒ 返回 truth.mismatch[]
   * 供落库侧 fail-closed（publish 拒）。
   *
   * @param {string} runId
   * @param {object} commit
   * @param {string[]} [commit.nodeIds]           本次执行的节点全集
   * @param {string[]} [commit.executionCached]   core 从 /history 读到的
   * @param {string[]} [commit.cachedNodes]       provider 自报
   * @param {object} [commit.usage] @param {object} [commit.usageSource]
   * @param {string[]} [commit.artifacts] @param {number} [commit.wallMs]
   * @param {string} [commit.outcome]
   * @returns {Promise<{counted:boolean, rule:string|null, run:any, statEvent:any, truthMismatch:string[], assets:'written'|'refused'}>}
   */
  async function commitGeneration(runId, commit = {}) {
    const cur = await runsT.get(runId);
    if (!cur) throw mediaError('BAD_SPEC', `run ${runId} 不存在（收口前必须先落 run）`);
    const all = Array.isArray(commit.nodeIds) ? commit.nodeIds : null;
    const cachedCore = Array.isArray(commit.executionCached) ? commit.executionCached : null;
    const reported = Array.isArray(commit.cachedNodes) ? commit.cachedNodes : null;

    const truthMismatch = [];
    if (reported && cachedCore && stableSetDiff(reported, cachedCore).length) {
      truthMismatch.push(`cachedNodes 自报 ${reported.length} 与 /history.execution_cached ${cachedCore.length} 不符`);
    }
    const fullCacheHit = !!(all && all.length && cachedCore && all.every((n) => cachedCore.includes(n)));

    if (fullCacheHit) {
      counters.cacheReplayRejected++;
      // **不进 succeeded / 不计 usage / 不落资产**：只写 settle{rule:'CACHE_REPLAY'}
      const ev = stats
        ? await stats.append({
          kind: 'settle', runId, provider: cur.provider, service: cur.service,
          recipe: cur.recipe?.id ?? null, scene: cur.scene ?? null, sessionId: cur.sessionId,
          outcome: 'cache_replay', rule: CACHE_REPLAY_RULE, actor: 'core',
          usage: emptyUsage(),                       // 全 null：没有用量，不是零用量
        })
        : null;
      // recovery 是 RunRecord 的合法字段：登记"这轮 poll 看过了"，但不改 state
      const run = await putRun({ runId, recovery: { ...(cur.recovery || {}), lastPolledAt: clock() } }, { partial: true });
      log('run', `cache_replay ${runId}：不计生成、不落资产（全节点 execution_cached 命中）`);
      return { counted: false, rule: CACHE_REPLAY_RULE, run, statEvent: ev, truthMismatch, assets: 'refused' };
    }

    const usage = commit.usage || {};
    const failed = commit.outcome === 'failed';
    // 收口是权威写入，走 putRun（state 机只管人工 transition，不拦真完成）
    const run = await putRun({
      runId,
      state: failed ? 'failed' : 'succeeded',
      usage: { ...(cur.usage || {}), ...usage, source: { ...((cur.usage || {}).source || {}), ...(commit.usageSource || {}) } },
      artifacts: commit.artifacts ?? cur.artifacts ?? [],
      recovery: { ...(cur.recovery || {}), lastPolledAt: clock() },
    }, { partial: true });
    const ev = stats
      ? await stats.append({
        kind: 'settle', runId, provider: cur.provider, service: cur.service,
        recipe: cur.recipe?.id ?? null, scene: cur.scene ?? null, sessionId: cur.sessionId,
        outcome: commit.outcome === 'failed' ? 'failed' : 'succeeded',
        taxonomy: commit.taxonomy ?? null, actor: 'core', usage: sanitizeUsage(usage),
      })
      : null;
    return { counted: true, rule: null, run, statEvent: ev, truthMismatch, assets: 'written' };
  }

  /**
   * 落库前的缓存回放闸门：某 run 的**最后一条 settle** 是 CACHE_REPLAY ⇒ 拒绝落资产。
   * 真相取自 `media_stats`（唯一数据源），不靠 run 上自造的标记位。
   */
  async function assertCountableForPersist(runId) {
    if (!runId || !stats) return { allowed: true };
    const rows = await stats.readAll();
    const settles = rows.filter((e) => e.kind === 'settle' && e.runId === runId);
    const last = settles.at(-1);
    if (last && last.rule === CACHE_REPLAY_RULE) {
      counters.cacheReplayRejected++;
      throw mediaError('BAD_SPEC', `run ${runId} 是缓存回放（settle.rule=${CACHE_REPLAY_RULE}）：不得计为一次生成，拒绝落库资产`, {
        reasons: [`CACHE_REPLAY_NOT_A_GENERATION:${runId}`],
      });
    }
    return { allowed: true, settles: settles.length };
  }

  // ── boot reconcile ──────────────────────────────────────────────────────
  /**
   * 重启对账（M0-04 判据）：非终态 run 逐个问远端。
   *   · 远端还认得 → 回到远端真值（不瞎标 orphan）
   *   · 问不出来   → `orphan_suspect` + 写一条 egress 审计事件（不许静默）
   * 全程**只补 state / recovery**，`externalId / endpoint / refPaths` 一个都不许丢。
   * @param {{probe?:(run:any)=>Promise<{reachable?:boolean,externalKnown?:boolean,state?:string}>|{reachable?:boolean,externalKnown?:boolean,state?:string}, egressAudit?:boolean, now?:number}} [o]
   */
  async function reconcileRuns({ probe, egressAudit = true, now = clock() } = {}) {
    const out = { reconciled: 0, orphan_suspect: [], recovered: [], lostFields: [], untouched: [], probeErrors: [] };
    for (const [runId, run] of await runsT.entries()) {
      if (TERMINAL_STATES.includes(run.state)) { out.untouched.push(runId); continue; }   // 终态不动
      out.reconciled++; counters.reconciled++;
      let verdict = { reachable: false, externalKnown: false };
      if (typeof probe === 'function') {
        try {
          const v = await probe(run);
          if (isObj(v)) verdict = v;
        } catch (e) {
          out.probeErrors.push({ runId, error: String((e && e.message) || e) });
          verdict = { reachable: false, externalKnown: false, probeThrew: true };
        }
      }
      const known = verdict.externalKnown === true && RUN_STATES.includes(verdict.state) && !TERMINAL_STATES.includes(verdict.state)
        ? verdict.state
        : (verdict.externalKnown === true && TERMINAL_STATES.includes(verdict.state) ? verdict.state : null);
      const next = known || 'orphan_suspect';
      const patch = {
        runId,
        state: next,
        recovery: { ...(run.recovery || {}), lastPolledAt: now, restartCount: ((run.recovery || {}).restartCount || 0) + 1 },
      };
      await runsT.update(runId, patch);         // 浅合并：externalId/endpoint/refPaths 原样保留
      if (next === 'orphan_suspect') {
        out.orphan_suspect.push(runId); counters.orphan++;
        if (egressAudit && stats) {
          await stats.append({
            kind: 'egress', runId, provider: run.provider, service: run.service, endpoint: run.endpoint,
            sessionId: run.sessionId, outcome: 'orphan_suspect', rule: 'boot_reconcile', actor: 'core',
          });
        }
      } else {
        out.recovered.push(runId); counters.recovered++;
      }
      // 字段没丢才算对账成功（判据直接看这个数组空不空）
      const fresh = await runsT.get(runId);
      for (const f of ['externalId', 'endpoint', 'refPaths']) {
        if (!fresh || !hasOwn(fresh, f)) out.lostFields.push(`${runId}.${f}`);
      }
    }
    const g = (await domain.global.get()) || {};
    await domain.global.set({ seq: 0, lastReconcileAt: 0, ...g, lastReconcileAt: now });   // boot 自愈的凭据
    log('run', `reconcile：${out.reconciled} 条（orphan ${out.orphan_suspect.length}／recovered ${out.recovered.length}）`);
    return out;
  }

  /** 终态 run 过保留期搬 `archive`（§2.6：终态 30 天后）。**不由 reconcile 自动触发**。 */
  async function archiveOldRuns({ now = clock(), ttlMs = ARCHIVE_AFTER_MS, limit = 500 } = {}) {
    const moved = [];
    for (const [runId, run] of await runsT.entries()) {
      if (moved.length >= limit) break;
      if (!TERMINAL_STATES.includes(run.state)) continue;
      if (!Number.isFinite(run.updatedAt) || now - run.updatedAt < ttlMs) continue;
      await archiveT.put(runId, { ...run, archivedAt: now });
      await runsT.delete(runId);
      moved.push(runId);
    }
    counters.archived += moved.length;
    return { moved, ttlMs, now };
  }

  /** 有界投影（工具返回 ≤2 KB 的那份摘要，M0-14 用；账本只提供数据不拼 UI）。 */
  async function listRuns({ owner, state, limit = 50 } = {}) {
    const rows = [];
    for (const [, r] of await runsT.entries()) {
      if (owner && r.owner !== owner) continue;
      if (state && r.state !== state) continue;
      rows.push({
        runId: r.runId, state: r.state, provider: r.provider, service: r.service, endpoint: r.endpoint,
        externalId: r.externalId ?? null, scene: r.scene ?? null, sessionId: r.sessionId,
        createdAt: r.createdAt, updatedAt: r.updatedAt, artifacts: (r.artifacts || []).length,
      });
      if (rows.length >= limit) break;
    }
    return rows;
  }

  /** 生成 runId（`mr-<short>`）：global 计数器推进一次取一个，零依赖不引 uuid。 */
  async function nextRunId(prefixTag = '') {
    const g = (await domain.global.get()) || {};
    const n = (Number.isFinite(g.seq) ? g.seq : 0) + 1;
    await domain.global.set({ seq: 0, lastReconcileAt: 0, ...g, seq: n });
    const short = n.toString(36).padStart(4, '0') + (prefixTag ? `-${prefixTag}` : '');
    return `mr-${short}`;
  }

  return {
    name: 'media_runs',
    table: (n) => domain.table(n),
    runsTable: runsT,
    archiveTable: archiveT,
    putRun, getRun, listRuns, transition, attachExternalId, registerRefPaths, recordUsage,
    acquireLease, releaseLease, markCancelling, cancelRun, markCancelled, commitGeneration, assertCountableForPersist,
    reconcileRuns, archiveOldRuns, nextRunId,
    validateRun, runDrift,
    // M3-01b 分镜父子链（Day 5–6）：chainRoot/parentRunId 的编排消费者（纯函数，零 workflowEngine）
    shotChainTasks, shotReroll,
    counters: () => ({ ...counters }),
    telemetryOff,
  };
}

// ── 小工具 ────────────────────────────────────────────────────────────────
function stripUndefined(o) {
  const out = {};
  for (const [k, v] of Object.entries(o || {})) if (v !== undefined) out[k] = v;
  return out;
}
/** 全 null 的用量块：没有用量 ≠ 零用量（不许拿 0 冒充未知）。 */
function emptyUsage() {
  const u = { source: {} };
  for (const f of USAGE_FIELDS) { u[f] = null; u.source[f] = null; }
  return u;
}
function sanitizeUsage(usage) {
  const u = { ...(usage || {}) };
  for (const f of USAGE_FIELDS) if (u[f] === undefined) u[f] = null;
  return u;
}
/** 两个 id 集合的差异（顺序无关），用于 provider 自报 vs core 实测的对账。 */
function stableSetDiff(a, b) {
  const sb = new Set(b);
  const sa = new Set(a);
  const diff = [...a.filter((x) => !sb.has(x)), ...b.filter((x) => !sa.has(x))];
  return diff.sort();
}
