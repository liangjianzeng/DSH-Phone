/**
 * worker → core 的**唯一 IPC 入账口**（lead 2026-12-04 裁 (a)：把 `recordIpcOccurrence` 从"接口存在"推到真调用）。
 *
 * 为什么要有这个文件：`kernel.recordIpcError` 只是"有人写了个函数"；**性质成立**要求
 * "worker 边界上冒出来的每一个 `err.code` 都必然经过它"。本文件就是那条边界的唯一包装点，
 * 由编排方（providers / worker 编排线）在拿通道时套上：
 *
 * ```js
 * const chan = wrapIpcChannel(kernel, createWorkerChannel({ ... }));
 * await chan.download({ url, id, maxBytes });     // 失败 ⇒ 先入账再原样抛，绝不吞
 * ```
 *
 * 三条硬规矩（selfcheck 的 I 段有机判，含"删掉调用必须转红"的变异副本）：
 *  1. **不许吞**：入账之后原样 `throw`，调用方看到的错误对象一字不改（取消、重试、SSE 语义都不受影响）。
 *  2. **不许绕过**：worker/providers 侧不许自己 `appendStat(...)`/`updateRun(...)` 记账（扫描机判，见 selfcheck I3）。
 *  3. **不许猜码**：只认 `worker/protocol.mjs:ERR_CODES` 里的码；表外码交给 `runFailureFor` 响亮抛，
 *     不 fallthrough 成 `UNKNOWN`、不原样透传。
 */
import { ERR_CODES } from '../worker/protocol.mjs';
import { runFailureFor } from './ipc_failure_map.mjs';

/** 已经被记过一次标记：嵌套包装（通道里再包一层）不重复入账。 */
const BOOKED = Symbol.for('dsh.media.ipc.booked');

/**
 * @param {object} kernel 需要 `recordIpcError(p)` / `assertIpcObserved(code, ledger)`（core/kernel.mjs 提供）
 * @param {object} [opts]
 * @param {(ctx:object)=>Promise<object>|object} [opts.ledger] 取证用：把账本快照交给 `assertIpcObserved` 复核
 * @param {(msg:string)=>void} [opts.log]
 * @param {boolean} [opts.mutate] **只给自检用**：true 时跳过入账调用，模拟"把调用点删了"——
 *                                selfcheck 靠它证明正向证据真的来自这条路径（没有它，正向只能证明函数能用）。
 */
export function ingestWorkerError(kernel, err, ctx = {}, opts = {}) {
  const code = err?.code;
  if (code == null) return err;                                   // 不是 IPC 错（本地编程错等）：不归这里记账
  if (!ERR_CODES.has(code)) {
    // 表外码不是"没码"，是**协议漂移**：worker 发了个词表里没有的码。这里必须**响亮拒绝**
    //（Lane A `m0_core --case ipc-ledger`：悄悄透传＝词表外字符串迟早进账本，污染枚举统计）。
    // 与规矩 1 不冲突：worker 原文一个字不丢 —— 进 `cause` 并附在 message 尾部；账本一行都不写。
    throw Object.assign(new Error(`VOCAB_UNKNOWN: IPC 码 '${code}' 不在 worker ERR_CODES / core 映射表里（协议漂移，不 fallthrough、不透传、不落账）｜worker 原文：${err?.message ?? '(无)'}`), {
      code: 'VOCAB_UNKNOWN', ipcCode: null, unmappedIpcCode: String(code), cause: err,
      reasons: [`unmapped_ipc_code:${code}`], nextAction: '先加 worker/protocol.mjs:ERR_CODES，再在 core/ipc_failure_map.mjs 登记映射',
    });
  }
  runFailureFor(String(code));
  // 2026-12-04 撞表裁决的延伸：入账**不改错误对象**——连去重标记都不许硬写。
  // 冻结的错误（自检与部分 provider 会交冻结件）必须能原样过去：写不动就不写，去重退化为"可能重复入账"，
  // 那也比"改坏 worker 的原始错误"轻（排障时 worker 的原文是唯一证据）。
  if (!err[BOOKED] && Object.isExtensible(err)) {
    Object.defineProperty(err, BOOKED, { value: true, enumerable: false, configurable: true });
    if (opts.mutate !== true) {
      return Promise.resolve(kernel.recordIpcError({
        ipcCode: code,
        runId: ctx.runId ?? null,
        reqId: ctx.reqId ?? null,                                  // 帧号另存：与 runId 不是一回事（Lane A 抓出的 C）
        provider: ctx.provider ?? null,
        detail: err?.detail ?? (err?.message ? String(err.message).slice(0, 200) : null),
      })).then(() => err);
    }
  }
  return Promise.resolve(err);
}

/** 入账失败的降级记录：有界环，排障时看得见"有一条 IPC 账没记上"，而不是静悄悄。 */
const INGEST_NOTES = new WeakMap();
const NOTE_CAP = 50;
export function noteIngestFailure(kernel, info) {
  const list = INGEST_NOTES.get(kernel) || [];
  list.push({ ...info, at: Date.now() });
  if (list.length > NOTE_CAP) list.splice(0, list.length - NOTE_CAP);
  INGEST_NOTES.set(kernel, list);
  return list.length;
}
export function takeIpcIngestNotes(kernel) { return [...(INGEST_NOTES.get(kernel) || [])]; }

/** 需要包装的通道方法（worker 边界上会往外抛 IPC 错的四个出口，见 `worker/channel.mjs:701`）。 */
export const IPC_WRAPPED_METHODS = Object.freeze(['http', 'download', 'multipart', 'sseOpen']);

/**
 * 包一层通道：每个出口的 rejection 先过唯一入账口，再**原样抛出**。
 * 不返回新错误对象、不改 `code`/`stage`/`message`——排障时 worker 的原文必须一个字都没被动过。
 */
export function wrapIpcChannel(kernel, channel, opts = {}) {
  if (!channel || typeof channel !== 'object') throw new Error('wrapIpcChannel 需要一个 worker 通道');
  if (typeof kernel?.recordIpcError !== 'function') {
    throw Object.assign(new Error('wrapIpcChannel 需要 kernel.recordIpcError —— 入账口只有一个，在 core'), { code: 'DEPENDENCY_MISSING', reasons: ['missing_ingest_sink'] });
  }
  const out = { ...channel };
  for (const m of IPC_WRAPPED_METHODS) {
    const orig = channel[m];
    if (typeof orig !== 'function') continue;
    out[m] = async function wrapped(...args) {
      // Lane A 抓出的 C：原来把**帧的 request id 当 runId** ⇒ 每条 IPC 账都对不上任何一次 run，
      // provider 的 IPC 错率数不出来。runId 只认调用方给的 runId，`id` 是帧号，另存 reqId 供排障对帧。
      const ctx = {
        runId: args[0]?.runId ?? args[0]?.id ?? null,
        reqId: args[0]?.id ?? null,
        provider: args[0]?.provider ?? opts.provider ?? null,
        op: m,
      };
      try {
        return await orig.apply(channel, args);
      } catch (e) {
        // A（Lane A `m0_core --case ipc-ledger` 2026-12-04 抓出）：入账**绝不能**改变抛出的错误对象。
        // 原先 `await ingestWorkerError(...)` 在 catch 里裸奔，它一抛（如 run 不存在的 BAD_SPEC）就
        // 取代 `throw e`，worker 的 CONNECT_TIMEOUT 原文丢失 —— 那就是我自己立的规矩 1 被我自己破了。
        try {
          await ingestWorkerError(kernel, e, ctx, opts);          // 先入账
        } catch (bookErr) {
          // 区分两类"入账没成"：**协议漂移（表外码）必须响亮**（Lane A ipc-ledger：悄悄透传＝词表外字符串
          // 迟早进账本），它不是"记账故障"，降级成 note 就等于把违规咽下去；worker 原文由 `cause` 保住。
          // 真·记账故障（如 run 不存在的 BAD_SPEC）才降级成 note —— A 的规矩：不许改变抛出的错误对象。
          if (bookErr?.code === 'VOCAB_UNKNOWN') throw bookErr;
          noteIngestFailure(kernel, { ipcCode: e?.ipcCode ?? e?.code ?? null, runId: ctx.runId, reqId: ctx.reqId, op: m, reason: `${bookErr?.code ? bookErr.code + ': ' : ''}${String(bookErr?.message || bookErr)}` });
        }
        throw e;                                                  // **永远**原样抛：记账失败只能降级成 note
      }
    };
    out[m].wrapped = 'ipc-ingest';
  }
  /** 自检用：这条通道的包装是否真的在位（被删掉时这里就取不到）。 */
  out.ipcIngestState = () => IPC_WRAPPED_METHODS.filter((m) => out[m]?.wrapped === 'ipc-ingest');
  return out;
}
