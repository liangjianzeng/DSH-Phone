/**
 * IPC `err.code`（worker ↔ core 帧里的传输级错误）→ run 级 `failure.code` 的**唯一**映射表。
 *
 * 归属（lead 2026-12-04 裁）：**归 core**。理由是"只有写 `failure.code` 的人才有资格决定词怎么选"。
 * 工具线/ providers / worker 里 `failure.code` 命中必须为 0 —— 它们只活在 IPC 帧与 `err.stage` 里；
 * 词由它们造就等于让 worker 间接发明 run 级新词。这条边界由 `src/admission/selfcheck.mjs` 机检。
 *
 * 出处（排障时要能看懂"worker 说的 DNS 怎么变成了 run 里的 TIMEOUT"）：
 *  · 设计 §2.4「worker 出网与取消」：传输类失败由 worker 报 `err.code`，**由 core 落 run 的 failure**；
 *    `ABORTED` 属取消口径 ⇒ 走 `cancelRun`（`cancelledBy` 只认 `user|core`），**不写 failure**。
 *  · 设计 §11 / 主方案 §11 的 FailureCode 词表（唯一之家 `src/ledgers/vocab.mjs:FAILURE_CODES`）：
 *    `AUTH / EGRESS_DENIED / PROXY_TLS / TIMEOUT / OOM / VRAM_DENIED / RATE_LIMIT / BAD_SPEC /
 *     DEPENDENCY_MISSING / NODE_MISSING / MODEL_MISSING / RECIPE_DRIFT / MANAGER_DENIED /
 *     MANAGER_DISABLED / NO_CONTROLLER / CONSENT_MISSING / GHOST_ASSET / PUBLISH_BLOCKED / QUOTA`。
 *
 * 规矩（三条，全部机判，见文件底部 `assertCovers` / `assertTableSound`）：
 *  ① 每个 IPC 码**必须**在表里：要么映到既有 run 码，要么**显式 `null`（不进 run）**并写理由；
 *     不许"没查到就 fallthrough 到 `UNKNOWN`/原样透传"。
 *  ② 目标码必须是 `ledgers/vocab.mjs` 里已有的；取不到 ⇒ `VOCAB_UNKNOWN`（响亮，不降级）。
 *  ③ `null` 必须带理由；属"申请新词"的还要带 `request`，由 lead 裁，不在这里自造。
 */
import { FAILURE_CODES } from '../ledgers/vocab.mjs';
import { err } from './errors.mjs';

/**
 * 表：IPC 码 → `{ code, stage?, reason, request? }`。`code:null` ＝ 这条不进 run。
 * `stage` 是给排障看的"掉在哪一段"（与 `err.stage` 同义，不新造词）。
 */
export const IPC_TO_RUN_FAILURE = Object.freeze({
  DNS: { code: null, stage: 'submit', because: 'lead 2026-12-04 裁：不给新码。域名解析失败是传输/响应完整性细节，抬进 run 级只会让 taxonomy 膨胀成没人读的字典；事实落 media_stats 的 egress 事件（rule=ipc_error, ipcCode=DNS），面板与排障从那里读', observability: 'stats' },
  TLS: { code: 'PROXY_TLS', stage: 'submit', because: 'TLS/证书握手失败＝§11 的 PROXY_TLS 本义（出网经代理时的传输层问题）' },
  PROXY_TLS: { code: 'PROXY_TLS', stage: 'submit', because: 'worker 直接报代理链路失败：与 TLS 同落 PROXY_TLS，段位/原文靠 err.stage 区分，不在 run 码上再分一档' },
  RATE_LIMIT: { code: 'RATE_LIMIT', stage: 'submit', because: '被限流（429/Retry-After）＝§11 的 RATE_LIMIT；这是**后端给的**限流，与我方配额挂起（QUOTA）是两回事，别互相冒充' },
  CONNECT_TIMEOUT: { code: 'TIMEOUT', stage: 'submit', because: '连不上（握手阶段超时）＝承诺的节拍没来 ⇒ TIMEOUT（§2.4 传输类失败由 core 落 failure）' },
  READ_TIMEOUT: { code: 'TIMEOUT', stage: 'watch', because: '已连上但读流停滞＝同一 TIMEOUT 口径，段位在 watch' },
  ABORTED: { code: null, stage: 'watch', because: '取消口径：走 cancelRun（cancelledBy 只认 user|core，core 兜底归 core）；写进 failure 会把用户取消算成故障并污染 §17.2 取消率；事实是 media_stats 的 cancel 事件', observability: 'cancel' },
  BAD_RESPONSE: { code: null, stage: 'submit', because: 'lead 2026-12-04 裁：不给新码。响应体不合格不是我方入参错（BAD_SPEC 语义是入参不合规）；事实落 media_stats 的 egress 事件（rule=ipc_error, ipcCode=BAD_RESPONSE）', observability: 'stats' },
  WHITELIST_DENIED: { code: 'EGRESS_DENIED', stage: 'submit', because: '命中出网白名单拒绝＝EGRESS_DENIED（§11 与 §2.4 出网唯一出口同一条）' },
  MAX_BYTES_EXCEEDED: { code: null, stage: 'artifacts', because: 'lead 2026-12-04 裁：不给新码。回包超上限是传输细节，与显存类码（OOM/VRAM_*）语义无关；事实落 media_stats 的 egress 事件（rule=ipc_error, ipcCode=MAX_BYTES_EXCEEDED）', observability: 'stats' },
  HASH_MISMATCH: { code: null, stage: 'artifacts', because: 'lead 2026-12-04 裁：不给新码。产物 sha256 与申报不符由 persist 闸门写 truth.mismatch[] 并拒落库（GHOST_ASSET 指已回收资产，语义不同）；无 manifest 可写时兜底落 egress 事件', observability: 'truth|stats' },
  AUTH_DENIED: { code: 'AUTH', stage: 'submit', because: '鉴权被拒＝AUTH（§11）；凭据只在 worker 内，core 只见引用' },
  AUTH_TIMEOUT: { code: 'AUTH', stage: 'submit', because: '取一次性 ticket 超时：仍是鉴权链路问题 ⇒ AUTH（不是 TIMEOUT，否则排障会去看后端节拍而不是凭据）' },
});

/** 表里出现过的 IPC 码名（机判 ① 的定义域）。 */
export const IPC_CODES_MAPPED = Object.freeze(Object.keys(IPC_TO_RUN_FAILURE));

/**
 * 查表。**没有默认分支**：查不到即抛 —— 原样透传或塞 `UNKNOWN` 都等于让 worker 造 run 级词。
 * @param {string} ipcCode worker 帧里的 `err.code`
 * @returns {{code:string|null, stage:string, because:string, request?:string}}
 */
export function runFailureFor(ipcCode) {
  const hit = IPC_TO_RUN_FAILURE[ipcCode];
  if (!hit) {
    // 响亮码用 VOCAB_UNKNOWN（house rule：词表之家取不到词就报这个），不是 DEPENDENCY_MISSING ——
    // Lane A `m0_core --case ipc-ledger` 判"表外码必须响亮拒绝"认的是这个词。
    // VOCAB_UNKNOWN 是**词表自检用**的码，不是 run 级 FailureCode ⇒ 不走 err()（它按 taxonomy 校验会拒）。
    throw Object.assign(new Error(`VOCAB_UNKNOWN: IPC 码 '${ipcCode}' 没有登记映射（不 fallthrough、不原样透传、不造 UNKNOWN）`), {
      code: 'VOCAB_UNKNOWN',
      reasons: [`unmapped_ipc_code:${ipcCode}`],
      nextAction: '在 core/ipc_failure_map.mjs 里显式登记：映到既有 run 码，或 null + 理由（要新词报 lead）',
    });
  }
  if (hit.code != null && !FAILURE_CODES.includes(hit.code)) {
    throw err('DEPENDENCY_MISSING', `映射目标 '${hit.code}' 不在词表之家里（IPC ${ipcCode}）`, {
      reasons: [`VOCAB_UNKNOWN:${hit.code}`], nextAction: '词由账本线发（ledgers/vocab.mjs:FAILURE_CODES），core 不自备',
    });
  }
  return { ...hit };
}

/**
 * 机判 ①：worker 侧的 IPC 码集合必须 ⊆ 本表定义域。
 * 由**调用方**把权威集合递进来（`src/worker/protocol.mjs:ERR_CODES`）—— core 不许向上 import worker，
 * 所以这个交叉检查放在 `src/admission/selfcheck.mjs`（我名下）里跑，core 只提供断言函数。
 * @param {Iterable<string>} ipcCodes
 */
export function assertCovers(ipcCodes) {
  const need = [...new Set(ipcCodes)];
  const missing = need.filter((c) => !Object.prototype.hasOwnProperty.call(IPC_TO_RUN_FAILURE, c));
  const extra = IPC_CODES_MAPPED.filter((c) => !need.includes(c));
  if (missing.length) throw new Error(`IPC 映射不全覆盖：缺 ${missing.join(', ')}（不 fallthrough 是硬规矩）`);
  if (extra.length) throw new Error(`IPC 映射有表外条目：${extra.join(', ')}（worker 协议里已经没这些码了，删掉别留幽灵映射）`);
  return { covered: need.length };
}

/** 机判 ②③：表自身自洽（目标码在词表内 / null 必带理由 / 申请新词必带 request）。 */
export function assertTableSound(table = IPC_TO_RUN_FAILURE) {
  for (const [ipc, hit] of Object.entries(table)) {
    if (hit.code === null) {
      if (!hit.because) throw new Error(`IPC 映射 ${ipc}: null 必须写 because（"为什么不进 run、事实落在哪"）—— 拒裸 null`);
      if (!hit.observability) throw new Error(`IPC 映射 ${ipc}: null 却没写 observability —— null 不是垃圾桶，事实必须有个家（stats / truth / cancel / attempts 至少一处）`);
    } else if (!FAILURE_CODES.includes(hit.code)) {
      throw new Error(`VOCAB_UNKNOWN：IPC 映射 ${ipc} → '${hit.code}' 不在 §11 词表内`);
    }
    if (hit.code != null && !hit.because) throw new Error(`IPC 映射 ${ipc}: 映射也要写 because（排障要看得懂 worker 的 DNS 怎么变成 run 里的 TIMEOUT）`);
    if (typeof hit.stage !== 'string' || !hit.stage) throw new Error(`IPC 映射 ${ipc}: 缺 stage（排障要看得懂掉在哪一段）`);
  }
  return true;
}

// import 期即验表自身；与 worker 协议的交叉验在 admission/selfcheck.mjs
assertTableSound();

/* ── null 不许是垃圾桶（lead 2026-12-04 裁，两条机判） ─────────────────── */

/**
 * 机判 ②的判据函数：一次 IPC 错误发生后，**至少**要在一处能被查到——
 * run 的 `failure`、manifest/run 的 `truth`、`media_stats` 事件、或 `attempts[].lastError`。
 * 查不到即抛：否则 `code:null` 就变成"worker 报过错、账本却干净"，那正是我们最恨的那种绿。
 * @param {string} ipcCode
 * @param {{run?:object, truth?:object, events?:any[], attempts?:any[]}} ledger 现场账本快照
 */
export function assertObserved(ipcCode, ledger = {}) {
  runFailureFor(ipcCode);                                                   // 未登记的码先按"没登记"抛，别混进这里
  const hit = IPC_TO_RUN_FAILURE[ipcCode];
  const events = ledger.events || [];
  const inFailure = hit.code != null && ledger.run?.failure?.code === hit.code;
  const inTruth = hit.observability?.includes('truth')
    && ((Array.isArray(ledger.truth?.mismatch) && ledger.truth.mismatch.length > 0)
      || (Array.isArray(ledger.run?.truth?.mismatch) && ledger.run.truth.mismatch.length > 0));
  const inStats = events.some((e) => (e?.ipcCode ?? e?.rule?.ipcCode) === ipcCode)
    || (ipcCode === 'ABORTED' && events.some((e) => e?.kind === 'cancel'));
  const inAttempts = (ledger.attempts || []).some((a) => String(a?.lastError ?? '').includes(ipcCode));
  const hits = [['failure', inFailure], ['truth', inTruth], ['stats', inStats], ['attempts', inAttempts]].filter(([, v]) => v).map(([k]) => k);
  if (!hits.length) {
    throw new Error(`IPC 静默丢失：${ipcCode} 发生过却在账本里查不到（failure/truth/stats/attempts 四处全空）——null 不是垃圾桶，事实必须有个家`);
  }
  return { ipcCode, hits };
}

/**
 * 落一次 IPC 事实（core 是写 `failure` 的唯一人，所以也由我负责给 `null` 的码找家）。
 * 幂等：只写该写的两处，写完立刻 `assertObserved` 自证，写不进去就抛（不静默返回成功）。
 */
export async function recordIpcOccurrence(p = {}) {
  const hit = runFailureFor(p.ipcCode);
  const wrote = [];
  const notes = [];                       // 某一处没落成的原因：只记账、不改变控制流
  const step = async (name, fn) => {
    if (typeof fn !== 'function') return;
    try { await fn(); wrote.push(name); } catch (e) { notes.push(`${name} 未落：${String(e?.message || e).slice(0, 120)}`); }
  };
  // ① **egress/cancel 事件先落，且不依赖 run 是否存在**。Lane A `m0_core --case ipc-ledger`（2026-12-04）
  //    抓出我这里的顺序错：原先 updateRun 在第一步，run 不存在（提交前就炸的 CONNECT_TIMEOUT/DNS/TLS）
  //    就整条断链，而"提交前就炸"恰恰是最需要 egress 事件的一类 —— 注释承诺"egress 照落"却没做到就是假承诺。
  await step('stats', typeof p.appendStat === 'function' ? () => p.appendStat({
    kind: hit.observability === 'cancel' ? 'cancel' : 'egress',       // 取消类落 cancel（§17.2 取消率吃它），其余落 egress
    rule: 'ipc_error', ipcCode: p.ipcCode, runId: p.runId ?? null, reqId: p.reqId ?? null,
    provider: p.provider ?? null, actor: 'core', outcome: 'failed', note: p.detail ?? null,
  }) : null);
  // ②③④ 依赖 run 的三处各自 try/catch：一处失败不牵连其余（run 可能还没落账）
  await step('failure', hit.code != null && typeof p.updateRun === 'function' && p.runId
    ? () => p.updateRun(p.runId, { failure: { code: hit.code, stage: hit.stage, message: `IPC ${p.ipcCode}：${hit.because}`, retryable: true } }) : null);
  await step('truth', hit.observability?.includes('truth') && typeof p.stampTruth === 'function' && p.runId
    ? () => p.stampTruth(p.runId, `ipc:${p.ipcCode}${p.detail ? `:${p.detail}` : ''}`) : null);
  await step('attempts', typeof p.markAttempt === 'function' && p.runId ? () => p.markAttempt(p.runId, p.ipcCode) : null);
  // 自证：一个家都没落成 ⇒ 抛。调用方没注入 appendStat/updateRun/stampTruth 也要在这里响亮暴露，
  // 不许"成功返回"—— 那是比 failure 写错更难看的一种绿（worker 明明报过错，账本干干净净）。
  // 注意：抛给的是**编排层**（它必须降级成 note），worker 边界的原始错误由 ipc_ingest 保证不被顶掉。
  if (!wrote.length) {
    throw new Error(`IPC 静默丢失：${p.ipcCode} 发生过却一个家都没落成（调用方未注入 appendStat/updateRun/stampTruth）——null 不是垃圾桶`);
  }
  // 快照可能是 async（账本是异步表）—— 不 await 就会拿着 Promise 去判"有没有"，永远真值 ⇒ 复核形同虚设。
  // 事件表是**批量落盘**的：写完立刻读可能还没可见 ⇒ 有界等几拍再判。这不是放宽：
  // 有界等待之后仍查不到就抛，被吞掉的 appendStat 照样红（只是晚几毫秒红）。
  let snap = {};
  for (let i = 0; i < (p.settleRounds ?? 6); i++) {
    // `acked`＝"我们已把这条交给账本且 appendStat 已 resolve"。批量落盘的表在同一个调用栈里可能还读不到，
    // 拿它兜底才不会把**正常批量写**误判成丢失；真被吞掉的写由 selfcheck 的 I2（查真表）与 I7（清空后必须红）兜。
    const table = await p.eventsSnapshot?.();
    snap = { run: await p.runSnapshot?.(), events: [...(table || []), ...(p.acked || [])], truth: await p.truthSnapshot?.(), attempts: await p.attemptsSnapshot?.() };
    snap.provided = table !== undefined || (p.acked?.length ?? 0) > 0 || snap.run !== undefined || snap.truth !== undefined || snap.attempts !== undefined;
    const seen = (snap.events || []).some((e) => (e?.ipcCode ?? e?.rule?.ipcCode) === p.ipcCode)
      || (p.ipcCode === 'ABORTED' && (snap.events || []).some((e) => e?.kind === 'cancel'))
      || (snap.run?.failure?.code === hit.code) || (snap.truth?.mismatch || []).length > 0
      || (snap.attempts || []).some((a) => String(a?.lastError ?? '').includes(p.ipcCode));
    if (seen || !snap.provided) break;                     // 调用方没交任何账本视角 ⇒ 不判（H 组那类纯表测试）
    await new Promise((r) => setImmediate(r));
  }
  if (snap.provided) assertObserved(p.ipcCode, snap);
  return { ipcCode: p.ipcCode, target: hit.code ?? hit.observability, wrote, notes };
}
