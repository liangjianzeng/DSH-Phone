// 起停/日志的假 supervisor（Lane A 造的夹具；Lane C 的 supervisor 落地后由 CANDIDATES 顶上）
// 只记账不真起进程。判据用它机检"整读必须被拒、增量读不许越界"（§12 logs 禁止整读）。
'use strict';
export function replaySupervisor({ maxBytesHardCap = 64 * 1024 } = {}) {
  const reads = [];
  return {
    reads,
    async start(name) { return { started: true, name }; },
    async stop(name) { return { stopped: true, name }; },
    async restart(name) { return { restarted: true, name }; },
    async statusOf(name) { return { name, running: true }; },
    async readAt(name, { fromOffset = null, maxBytes = null } = {}) {
      reads.push({ name, fromOffset, maxBytes, n: reads.length + 1 });
      const text = 'line-1\nline-2\n'.repeat(200);
      if (fromOffset == null || maxBytes == null) {
        // 被测物把整读透传到这里 ⇒ 判据必须红（整读日志会打爆内存/上下文）
        return { offset: 0, nextOffset: text.length, bytes: text.length, text };
      }
      const from = Math.max(0, Number(fromOffset));
      const slice = text.slice(from, from + Math.min(Number(maxBytes), maxBytesHardCap));
      return { offset: from, nextOffset: from + slice.length, bytes: slice.length, text: slice };
    },
  };
}
