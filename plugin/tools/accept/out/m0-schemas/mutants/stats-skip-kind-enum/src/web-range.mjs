// 媒体对象的 Range/206 计算（§2.8 音频 UI `<audio>` 拖动）· 纯函数 ⇒ 判据可单测**真实现**。
// ────────────────────────────────────────────────────────────────────────────
// 为什么单独一个文件：这段"解析 bytes Range → 切片 → 拼 Content-Range"的逻辑原来内联在
// index.mjs 的 webServer 路由闭包里，没法单测。抽成纯函数后：index.mjs 的路由调它（真实现就是它），
// tools/accept/m2_music.mjs 的 audio-range 判据也 import 它 —— 判据测的不是副本，是路由真正跑的代码。
//
// 纪律（与 index.mjs 路由同一口径）：**只有 supportsRange 且带 Range 头才走 206**；其余一律返回
// null ⇒ 调用方整取 200。宁可不给拖动，也不假装支持 206（§2.8：206 断言依实测结论，没实测过不许装）。
'use strict';

/**
 * @param {Buffer} buf 完整对象字节
 * @param {string|undefined} rangeHeader 请求的 Range 头（形如 `bytes=0-99` / `bytes=100-`）
 * @param {boolean} supportsRange 配置是否声明支持 Range（未实测过 ⇒ 不走 206）
 * @returns {null | {status:206, slice:Buffer, contentLength:number, contentRange:string}}
 *   null ＝ 不适用（整取 200）；非 null ＝ 206 的部分内容。
 */
export function computeRange(buf, rangeHeader, supportsRange) {
  if (!supportsRange || !rangeHeader) return null;
  const m = /bytes=(\d*)-(\d*)/.exec(rangeHeader);
  if (!m) return null;                       // 畸形头（无 bytes= 前缀）⇒ 整取 200，不假装 206、不崩
  const start = Number(m[1] || 0);
  const end = m[2] ? Number(m[2]) : buf.length - 1;
  const slice = buf.subarray(start, end + 1);
  if (slice.length === 0) return null;       // 不可满足区间（start 越界）⇒ 整取 200，不吐坏 206
  // Content-Range 报**实际服务**的区间：上界越界已被 subarray 夹到末尾，头里不许再报原始越界值。
  const actualEnd = start + slice.length - 1;
  return { status: 206, slice, contentLength: slice.length, contentRange: `bytes ${start}-${actualEnd}/${buf.length}` };
}