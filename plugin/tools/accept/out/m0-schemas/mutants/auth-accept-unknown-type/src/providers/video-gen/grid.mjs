// 视频网格/像素预算模块（M3-04 · lead 任务书 2026-12-06）
// ────────────────────────────────────────────────────────────────────────────
// 两条引擎网格事实（Day 0 attest + 节点 schema 现取核实，2026-12-06）：
//
//  · **h3**：帧网格 `n % 17 == 5` @24fps（5/22/39/56/73/…/124…）；`temporal_shape`；
//    `adapt_canvas`（短边 768、768×1344 上限、round-32）。
//    ⚠ 训练范围旗：~124–362 帧（节点 tooltip，source=inferred）；Day 0 的 39 帧在
//    「支持但训练范围外」档 ⇒ **默认镜头时长未定档**（lead 决策②），本模块只提供
//    网格数学，不替用户定默认值。
//  · **LTX**：长度步长 8、宽高步长 32（EmptyLTXVLatentVideo 的 schema：length step 8、
//    width/height step 32，2026-12-06 从 /object_info 现取核实）。
//
// 纪律（M3-04）：
//  · **请求分辨率向引擎网格向下取整**（只降不升）：h3 round-32 + adapt_canvas 上限；
//    LTX 步长 32。向下取整的理由与主方案 §12.4 同列：像素预算只向下吸附并解释原因，
//    向上取整会超预算且用户没要。
//  · **只记 measured wallMs；VRAM 未观测 ⇒ null**：GB10 上 NVML 掉线，单模型显存增量
//    不可剥离 ⇒ 本模块**不产出任何显存数**，vramProfile 由配方侧恒 null（不许拿池峰值冒充）。
//  · 取整必须**可解释**：每次吸附都回传 {requested, snapped, reason, direction}，
//    降级要留两条数据（审计那份与上屏那份分开）的纪律在调用方落地，本模块只供事实。
'use strict';

/** h3 帧网格：`n % 17 == 5`，最小 5（节点 schema：length min 5, step 17）。 */
export const H3_FRAME_GRID = Object.freeze({ modulus: 17, offset: 5, min: 5, max: 3600 });
/** LTX 长度网格：步长 8（EmptyLTXVLatentVideo.length step 8，min 1）。 */
export const LTX_LENGTH_GRID = Object.freeze({ step: 8, min: 8 });
/** 宽高网格：h3 round-32（MiniMaxH3ImageToVideo width/height step 32, min 32）；LTX 步长 32（min 64）。 */
export const DIM_GRID = Object.freeze({ h3: { step: 32, min: 32 }, ltx: { step: 32, min: 64 } });

/** h3 adapt_canvas 的画布上限与短边（Day 0 attest：768×1344 上限、短边 768、round-32）。 */
export const H3_ADAPT_CANVAS = Object.freeze({ shortSide: 768, maxWidth: 1344, maxHeight: 768, round: 32 });

/** 向下取整到 step 网格（至少 min）。`floor` 语义：只降不升。 */
export function floorToGrid(value, step, min = 0) {
  const v = Number(value);
  const s = Number(step);
  if (!Number.isFinite(v) || !Number.isFinite(s) || s <= 0) return null;
  const snapped = Math.max(min, Math.floor(v / s) * s);
  return snapped;
}

/** h3 帧网格：向**下**吸附到 `n % 17 == 5`（不低于 5）。 */
export function h3FramesDown(requested) {
  const { modulus, offset, min } = H3_FRAME_GRID;
  const v = Number(requested);
  if (!Number.isFinite(v)) return null;
  if (v < min) return { requested: v, snapped: min, direction: 'up', reason: `低于帧网格下限 ${min}（节点 schema length.min）⇒ 抬到下限，这是网格合法性而非像素预算` };
  // 找 ≤ v 的最大 n 满足 n ≡ offset (mod modulus)
  const k = Math.floor((v - offset) / modulus);
  const snapped = Math.max(min, offset + k * modulus);
  return {
    requested: v,
    snapped,
    direction: snapped === v ? 'exact' : 'down',
    reason: snapped === v ? `恰在帧网格上（n % ${modulus} == ${offset}）` : `向**下**吸附到帧网格 n % ${modulus} == ${offset}（只降不升，M3-04）`,
  };
}

/** LTX 长度：向**下**吸附到步长 8（不低于 8）。 */
export function ltxLengthDown(requested) {
  const { step, min } = LTX_LENGTH_GRID;
  const v = Number(requested);
  if (!Number.isFinite(v)) return null;
  if (v < min) return { requested: v, snapped: min, direction: 'up', reason: `低于长度网格下限 ${min}（EmptyLTXVLatentVideo.length step 8）⇒ 抬到下限` };
  const snapped = Math.floor(v / step) * step;
  return {
    requested: v,
    snapped,
    direction: snapped === v ? 'exact' : 'down',
    reason: snapped === v ? `恰在长度网格上（步长 ${step}）` : `向**下**吸附到长度网格（步长 ${step}，只降不升，M3-04）`,
  };
}

/**
 * 请求分辨率 → 引擎网格（**向下**取整）。
 * @param {'h3'|'ltx'} engine
 * @param {number} width
 * @param {number} height
 * @param {object} [opts]
 * @param {boolean} [opts.adaptCanvas] h3 专用：按 adapt_canvas（短边 768、768×1344 上限）吸附
 */
export function snapResolution(engine, width, height, opts = {}) {
  const w = Number(width);
  const h = Number(height);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return null;
  const grid = DIM_GRID[engine];
  if (!grid) return null;
  const notes = [];
  let sw = floorToGrid(w, grid.step, grid.min);
  let sh = floorToGrid(h, grid.step, grid.min);
  if (sw < grid.min) { sw = grid.min; notes.push(`宽低于网格下限 ${grid.min} ⇒ 抬到下限`); }
  if (sh < grid.min) { sh = grid.min; notes.push(`高低于网格下限 ${grid.min} ⇒ 抬到下限`); }
  if (engine === 'h3' && opts.adaptCanvas) {
    // adapt_canvas：短边 768、上限 768×1344、round-32（Day 0 attest 事实）。
    // 短边不足 768 时抬到 768（这是节点画布语义，不是预算降级）；超过上限时按上限内 round-32 收缩。
    const short = Math.min(sw, sh);
    if (short < H3_ADAPT_CANVAS.shortSide) {
      const scale = H3_ADAPT_CANVAS.shortSide / short;
      sw = floorToGrid(sw * scale, H3_ADAPT_CANVAS.round, H3_ADAPT_CANVAS.round);
      sh = floorToGrid(sh * scale, H3_ADAPT_CANVAS.round, H3_ADAPT_CANVAS.round);
      notes.push(`adapt_canvas：短边 ${short} < ${H3_ADAPT_CANVAS.shortSide} ⇒ 等比抬到短边 ${H3_ADAPT_CANVAS.shortSide}（round-32）`);
    }
    if (sw > H3_ADAPT_CANVAS.maxWidth || sh > H3_ADAPT_CANVAS.maxHeight) {
      const scale = Math.min(H3_ADAPT_CANVAS.maxWidth / sw, H3_ADAPT_CANVAS.maxHeight / sh);
      sw = floorToGrid(sw * scale, H3_ADAPT_CANVAS.round, H3_ADAPT_CANVAS.round);
      sh = floorToGrid(sh * scale, H3_ADAPT_CANVAS.round, H3_ADAPT_CANVAS.round);
      notes.push(`adapt_canvas：超 ${H3_ADAPT_CANVAS.maxWidth}×${H3_ADAPT_CANVAS.maxHeight} 上限 ⇒ 收进上限（round-32）`);
    }
  }
  const direction = (sw <= w && sh <= h) ? (sw === w && sh === h ? 'exact' : 'down') : 'up';
  return {
    engine,
    requested: { width: w, height: h },
    snapped: { width: sw, height: sh },
    direction,
    reason: notes.length ? notes.join('；') : (direction === 'exact' ? `恰在 ${engine} 宽高网格上（步长 ${grid.step}）` : `向**下**吸附到 ${engine} 宽高网格（步长 ${grid.step}，只降不升，M3-04）`),
    vramNote: '显存增量未观测（GB10 NVML 掉线）⇒ 本模块不产出显存数；vramProfile 恒 null',
  };
}

/**
 * 镜头时长（ms）→ 帧数（按 fps），再按引擎网格向下吸附。
 * **默认时长未定档**（lead 决策②）：调用方必须显式给时长，本函数不产默认值。
 * @param {'h3'|'ltx'} engine
 * @param {number} durationMs
 * @param {number} fps
 */
export function framesForDuration(engine, durationMs, fps) {
  const d = Number(durationMs);
  const f = Number(fps);
  if (!Number.isFinite(d) || d <= 0 || !Number.isFinite(f) || f <= 0) return null;
  const rawFrames = (d / 1000) * f;
  if (engine === 'h3') {
    const g = h3FramesDown(Math.round(rawFrames));
    return { ...g, rawFrames, fps: f, durationMs: d, grid: `n % ${H3_FRAME_GRID.modulus} == ${H3_FRAME_GRID.offset}` };
  }
  if (engine === 'ltx') {
    const g = ltxLengthDown(Math.round(rawFrames));
    return { ...g, rawFrames, fps: f, durationMs: d, grid: `step ${LTX_LENGTH_GRID.step}` };
  }
  return null;
}
/**
 * i2v 首帧跟随原图分辨率比例（2026-12-08 用户裁决）：保比例缩放，长边 ≤ maxLong、
 * 短边 ≥ minShort，再落到 step 网格（round，不编非网格值）。
 * @returns {{width:number,height:number}} 网格对齐后的目标 dims
 */
export function deriveAspectDims(w, h, opts = {}) {
  const maxLong = Number.isFinite(opts.maxLong) ? opts.maxLong : 1152;
  const minShort = Number.isFinite(opts.minShort) ? opts.minShort : 256;
  const step = Number.isFinite(opts.step) ? opts.step : 32;
  if (!(w > 0 && h > 0)) return null; // 调用方响亮拒，不编数
  let scale = Math.min(1, maxLong / Math.max(w, h));
  if (Math.min(w, h) * scale < minShort) scale = minShort / Math.min(w, h); // 极端长条：保短边下限（长边可超 maxLong，如实）
  const snap = (v) => Math.max(step, Math.round((v * scale) / step) * step);
  return { width: snap(w), height: snap(h) };
}
