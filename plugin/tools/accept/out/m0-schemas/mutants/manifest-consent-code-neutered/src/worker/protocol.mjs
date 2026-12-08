// worker ↔ core 线协议（design-implementation.md §2.4 · M0-08 / M0-15）
// ────────────────────────────────────────────────────────────────────────────
// 一条 stdio 上一套 NDJSON 帧：`\n` 结尾、单帧 ≤ 64 KB，超限一律走 `fileRef`
// （encodeFrame 硬失败，不分片 —— 分片会让"帧内可见鉴权头"这类取证口径失效）。
//
// 帧词表按 §2.4 表实现，并带上 Lane C 实测回填的四条（spikes/m0-02-egress/README.md
// 「§2.4 需要回填的问题」）：
//   · `req.idemKey` 显式字段（原来只能借 `x-idem-key` 头传，各家头名会漂）
//   · `err.stage` 必填（core 归一 FailureCode 要吃它）
//   · 落盘字段统一 `fileRef`（相对 tempDir）；`path` 只为判据便利同时回，**读侧不得依赖**
//   · `cancel_all` 回 `resp{ok:true, drained}`，disposer 拿到它才继续收进程
//   · `auth_grant` 带关联 `id`，凭据值经 `fileRef` 传（明文回包只许 `authGrantMode:'ipc'` 调试档）
//
// caps 的**实现范围**（照 §2.4 的 Lane C 口径，不许"声明了却静默挂住"）：
//   已实现：http / download / multipart / sse（M0-15 闭环）
//   未实现：ws —— 照样回 `err{code:'BAD_RESPONSE', stage:'dispatch', detailRedacted:'unknown op …'}`
'use strict';

export const PROTOCOL_VERSION = 1;
export const MAX_FRAME_BYTES = 64 * 1024;

/** hello 里声明的能力；REQUIRED_CAPS 是 core 侧的准入闸门（缺一项即拒用 + 重启）。 */
export const CAPS = ['http', 'download', 'sse', 'ws', 'multipart'];
export const REQUIRED_CAPS = ['http', 'download', 'multipart'];
/** 已实现 / 仅声明（`ws_open` 明确回 BAD_RESPONSE，不是挂住）。 */
export const IMPLEMENTED_CAPS = ['http', 'download', 'multipart', 'sse'];

/** §2.4 `err.code` 词表（含 Lane C 补的四条）。 */
export const ERR_CODES = new Set([
  'DNS', 'TLS', 'PROXY_TLS', 'CONNECT_TIMEOUT', 'READ_TIMEOUT', 'ABORTED', 'BAD_RESPONSE',
  'WHITELIST_DENIED', 'RATE_LIMIT',
  'MAX_BYTES_EXCEEDED', 'HASH_MISMATCH', // download 自带 maxBytes / expectedSha256 却无码可用的洞
  'AUTH_DENIED', 'AUTH_TIMEOUT',         // 鉴权类失败（ref 解析失败 / ticket 已用 / grant 超时）
]);

/**
 * **这里没有第二张映射表**（2026-12-04 lead 裁决，撞表事件）。
 *
 * IPC 码（本文件的 `ERR_CODES`）是 worker 的**传输相位词**；run 级 `failure.code/stage`
 * 由 core 唯一权威表 `../core/ipc_failure_map.mjs:IPC_TO_RUN_FAILURE` 决定 —— 只有写
 * `failure.code` 的人有权决定词怎么选，worker 是产生 IPC 码的一方，不是决定 run 级词的一方。
 *
 * 曾经这里有过一张 `FAILURE_MAP` + `toFailure()`，取值与 core 不一致且语义是错的：
 *   DNS→TIMEOUT（把解析失败说成超时，排障方向直接带偏）、BAD_RESPONSE/MAX_BYTES_EXCEEDED/
 *   HASH_MISMATCH→BAD_SPEC（把响应/完整性问题算成"我方入参不合规"），
 *   外加 `?? 'BAD_SPEC'` 的 fallthrough（lead 明令禁止"没查到就 fallthrough/透传/UNKNOWN"）
 *   以及 `stage` 归一制（`dispatch→compile`、其余一律 `fetch`，与 core 的 submit|watch|artifacts 两套口径混写）。
 * 现在 worker 只做两件事：**IPC 码原样带出**（`err.code`/`err.ipcCode`）＋ **自己的传输相位另起字段**
 * （`err.transportStage`），错误对象原样抛出、不被吞；run 级 `stage` 由 core 映射产出。
 *
 * 机检：core 线 `src/admission/selfcheck.mjs` 的 I10 逐码比对 —— 本文件再出现第二张表就红。
 */

/** worker 自己的传输相位（**不是** run 级 stage，别拿去写 `failure.stage`）。 */
export const TRANSPORT_STAGES = Object.freeze(['dispatch', 'http', 'download', 'multipart', 'sse', 'cancel', 'auth']);

/**
 * 把帧里的传输相位规格里化：认得的原样带出，认不得的标 `unknown`（**不猜、不映成 run 级段位**）。
 * @param {string} [stage]
 * @returns {string}
 */
export function transportStageOf(stage) {
  const s = String(stage || '');
  return s || 'unknown'; // **原样带出**：未知相位不映成任何 run 级段位，也不吞掉
}

/** 这个传输相位是本文件登记过的吗（给机检/日志用，不参与任何映射）。 */
export function isKnownTransportStage(stage) {
  return TRANSPORT_STAGES.includes(String(stage || ''));
}

export class FrameTooLarge extends Error {
  constructor(bytes, limit) {
    super(`NDJSON 帧 ${bytes} B 超过 ${limit} B 上限（超限请走 fileRef）`);
    this.name = 'FrameTooLarge';
    this.bytes = bytes;
    this.limit = limit;
    // IPC 相位词（core 唯一权威表里 MAX_BYTES_EXCEEDED ⇒ code:null + 落 egress 事件）。
    // 不写 run 级词：worker 不是决定 failure.code 的人（2026-12-04 lead 裁）。
    this.code = 'MAX_BYTES_EXCEEDED';
  }
}

export class FrameMalformed extends Error {
  constructor(text, cause) {
    super(`NDJSON 帧解析失败：${cause?.message || cause}`);
    this.name = 'FrameMalformed';
    this.code = 'BAD_RESPONSE'; // 帧不合格 ＝ 响应不合格（同样是 IPC 相位词，不映 run 级）
    this.snippet = String(text).slice(0, 200);
  }
}

/** @returns {Buffer} 含结尾 `\n` 的帧字节 */
export function encodeFrame(frame, maxBytes = MAX_FRAME_BYTES) {
  const body = JSON.stringify(frame);
  const bytes = Buffer.byteLength(body, 'utf8');
  if (bytes > maxBytes) throw new FrameTooLarge(bytes, maxBytes);
  return Buffer.from(`${body}\n`, 'utf8');
}

export function frameSize(frame) {
  return Buffer.byteLength(JSON.stringify(frame), 'utf8');
}

/**
 * 增量行解析器：喂 stdout 原始 chunk，`onFrame` 按送达顺序拿到对象。
 * 超上限的行是**协议违规**，报一次并丢掉（不猜、不分片）。
 */
export function createNdjsonParser({ onFrame, onMalformed, maxBytes = MAX_FRAME_BYTES }) {
  let pending = Buffer.alloc(0);
  let overflowed = false;
  return {
    feed(chunk) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      pending = pending.length === 0 ? buf : Buffer.concat([pending, buf]);
      for (;;) {
        const index = pending.indexOf(0x0a);
        if (index < 0) {
          if (pending.length > maxBytes && !overflowed) {
            overflowed = true;
            onMalformed(new FrameMalformed(`unterminated frame over ${maxBytes} bytes`, new Error('frame overflow')), '');
            pending = Buffer.alloc(0);
          }
          return;
        }
        const line = pending.subarray(0, index);
        pending = pending.subarray(index + 1);
        if (line.length === 0) continue;
        if (line.length > maxBytes) {
          onMalformed(new FrameMalformed(line.toString('utf8'), new Error(`frame over ${maxBytes} bytes`)), line.toString('utf8'));
          continue;
        }
        try {
          onFrame(JSON.parse(line.toString('utf8')));
        } catch (e) {
          onMalformed(new FrameMalformed(line.toString('utf8'), e), line.toString('utf8'));
        }
      }
    },
    /** 未成帧的余量（排障用）。 */
    pendingBytes: () => pending.length,
  };
}
