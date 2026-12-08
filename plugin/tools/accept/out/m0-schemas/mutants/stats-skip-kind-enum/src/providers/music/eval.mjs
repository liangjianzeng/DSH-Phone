// `music/eval.mjs` —— M2-03 音频量化自评（provider.mjs 的 evaluate() 面引用本文件）
// ────────────────────────────────────────────────────────────────────────────
// 量化项与 ffmpeg 纪律（provider.mjs 头部第 3 条纪律的落地，逐条对应）：
//   · **时长**：WAV 直接解析 RIFF 头（纯本地计算，零外部进程）；非 WAV 用 ffprobe。
//     ffprobe 路径 = 配置项显式给的 `ffmpeg.probePath`，或由 `ffmpeg.path` 推同目录兄弟二进制
//     （dirname 拼接，**不硬编码任何绝对路径**）；推不出/跑不通 ⇒ durationSec 诚实 null + unverified。
//   · **响度**：ffmpeg `ebur128` 取综合响度 I（LUFS）。ffmpeg 路径一律来自配置（opts.ffmpeg.path，
//     与 transcodeState 同一取值口），**绝不硬编码 /usr/bin/ffmpeg、绝不假设在 PATH**；
//     没配/跑不通 ⇒ loudnessLufs 诚实 null + 进 unverified，**绝不拿占位数冒充测过**。
//   · **静音段**：ffmpeg `silencedetect`（noise/duration 阈值可配），silenceRatio = 静音总秒数/实测时长；
//     时长测不出 ⇒ silenceRatio 诚实 null + unverified（分母没有就不造比值）。
//   · **节拍检测**：本机没有现成库 ⇒ **恒 null + 恒 unverified**，不硬造一个数（beat 不进判据）。
//
// verdict 语义（三态纪律的落点）：'pass' 只表示"**已测项里没坏信号**"—— 没测全（如 ffmpeg 没配 ⇒
//   响度/静音未测）**不冒充 pass 也不冒充 reroll**，诚实进 unverified 清单，由调用方（eval-signal 判据）
//   决定"未测"算不算数；'reroll' 只在**测出来的坏信号**或"时长都测不出（没法核验）"时给。
//   时长测不出 ⇒ reasons 带 duration_unmeasured ⇒ reroll（连时长都验不了的东西不判绿）。
//
// 本文件零 fetch / 零 node:http / 零 fs 写；起进程只做一件事：跑配置里给的 ffmpeg/ffprobe
//   本地二进制做量化（spawn 失败/超时/非零退出 ⇒ 对应指标 null + unverified，不抛假绿）。
'use strict';

import { spawn } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';

/** 自评阈值默认值（全部可被 opts.evalThresholds 覆盖；改这里的数就是改判据，别静默改）。 */
export const DEFAULT_EVAL_THRESHOLDS = Object.freeze({
  /** 实测时长 vs 调用方期望（如对端自报 metas.duration）的容差比：|实测-期望|/期望 ≤ 0.05。 */
  durationToleranceRatio: 0.05,
  /** 静音占比上限：silenceRatio > 0.5 ⇒ 'mostly_silent' ⇒ reroll（音乐里一半以上是静音不该过）。 */
  silenceRatioMax: 0.5,
  /** 综合响度下限：I < -45 LUFS ⇒ 'near_silent' ⇒ reroll（数字静音/几乎无声的成片）。 */
  minIntegratedLufs: -45,
  /** silencedetect 的噪声阈（dB）与最短静音段（秒）：比默认(-60dB/0.25s)更贴近"音乐里的静音"。 */
  silenceNoiseDb: -40,
  silenceMinDurSec: 0.5,
  /** 单个 ffmpeg/ffprobe 进程的时限：到点 SIGKILL，对应指标诚实 null。 */
  toolTimeoutMs: 30000,
});

const MAX_TOOL_OUTPUT = 8 * 1024 * 1024; // 单路输出封顶 8MB：防对端/坏输入把自检撑爆

/**
 * 跑一个本地工具（ffmpeg/ffprobe），收 stdout/stderr，带时限与输出封顶。
 * 永不抛：spawn 失败/超时/非零退出都回 {code, stdout, stderr, error}，由调用方诚实落 null。
 */
function runTool(toolPath, args, { input, timeoutMs } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(toolPath, args, { stdio: ['pipe', 'pipe', 'pipe'], env: {} }); // 空 env：不继承、不假设
    } catch (e) {
      resolve({ code: null, stdout: '', stderr: '', error: `spawn 失败：${e?.message || e}` });
      return;
    }
    let stdout = '';
    let stderr = '';
    let done = false;
    const finish = (r) => { if (!done) { done = true; resolve(r); } };
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* 已经走了 */ }
      finish({ code: null, stdout, stderr, error: `超时 ${timeoutMs}ms ⇒ SIGKILL` });
    }, Number(timeoutMs) > 0 ? Number(timeoutMs) : DEFAULT_EVAL_THRESHOLDS.toolTimeoutMs);
    child.stdout.on('data', (c) => { if (stdout.length < MAX_TOOL_OUTPUT) stdout += c; });
    child.stderr.on('data', (c) => { if (stderr.length < MAX_TOOL_OUTPUT) stderr += c; });
    child.on('error', (e) => { clearTimeout(timer); finish({ code: null, stdout, stderr, error: `进程起不来：${e?.message || e}` }); });
    child.on('close', (code) => { clearTimeout(timer); finish({ code, stdout, stderr, error: null }); });
    if (input && child.stdin && child.stdin.writable) {
      child.stdin.on('error', () => { /* EPIPE：工具提前退出，close 事件会收尾 */ });
      child.stdin.end(input);
    } else if (child.stdin && child.stdin.writable) {
      child.stdin.end();
    }
  });
}

/** WAV ⇒ 时长（秒）：纯 RIFF 头解析，零外部进程。解析不出（非 WAV/fmt 缺/流式 size=0xFFFFFFFF）⇒ null。 */
export function parseWavDurationSec(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 12) return null;
  if (bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE') return null;
  let byteRate = 0;
  let channels = 0;
  let bits = 0;
  let sampleRate = 0;
  let dataSize = null;
  let off = 12;
  while (off + 8 <= bytes.length) {
    const id = bytes.toString('ascii', off, off + 4);
    const size = bytes.readUInt32LE(off + 4);
    const body = off + 8;
    if (id === 'fmt ' && size >= 16) {
      channels = bytes.readUInt16LE(body + 2);
      sampleRate = bytes.readUInt32LE(body + 4);
      byteRate = bytes.readUInt32LE(body + 8);
      bits = bytes.readUInt16LE(body + 14);
      if (!(byteRate > 0) && sampleRate > 0 && channels > 0 && bits > 0) byteRate = sampleRate * channels * (bits / 8);
    } else if (id === 'data') {
      dataSize = size;
    }
    // 0xFFFFFFFF/0xFFFFFFFE＝流式/未知大小 ⇒ 不猜（交给 ffprobe 或诚实 null）
    if (size === 0xffffffff || size === 0xfffffffe) break;
    off = body + size + (size % 2); // chunk 按偶数对齐
  }
  if (dataSize == null || !(byteRate > 0)) return null;
  const sec = dataSize / byteRate;
  return Number.isFinite(sec) && sec > 0 ? sec : null;
}

/** RIFF/WAVE 魔数判定（决定要不要走 RIFF 解析、以及非 WAV 时的 unverified 措辞）。 */
export function looksWav(bytes) {
  return Buffer.isBuffer(bytes) && bytes.length >= 12
    && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WAVE';
}

/** 路径是否还在盘上（是个可读文件）：决定 ffprobe/ffmpeg 走文件路径还是 stdin 管道。 */
async function isFile(p) {
  try { return (await stat(p)).isFile(); } catch { return false; }
}

/** ffprobe 路径：配置显式给的优先；否则由 ffmpeg.path 推同目录兄弟二进制（不硬编码目录）。 */
export function resolveProbePath(ffmpegPath, probePathOpt) {
  if (typeof probePathOpt === 'string' && probePathOpt.trim()) return probePathOpt.trim();
  if (typeof ffmpegPath === 'string' && ffmpegPath.trim()) {
    const dir = path.dirname(ffmpegPath.trim());
    if (dir && dir !== '.') return path.join(dir, 'ffprobe');
  }
  return null;
}

/** ebur128 汇总里的综合响度：只认 `Summary:` 段里的 `I: x LUFS`。
 *  进度行（t: … I: -70.0 LUFS …）在门限生效前是未收敛的瞬时值，拿它会测出 -70 这种假数 ⇒
 *  没有 Summary 段就诚实 null（未测），不拿第一个匹配冒充。 */
function parseIntegratedLufs(stderr) {
  const s = String(stderr || '');
  const idx = s.lastIndexOf('Summary:');
  if (idx < 0) return null;
  const m = /\bI:\s+(-?\d+(?:\.\d+)?)\s*LUFS/.exec(s.slice(idx));
  return m ? Number(m[1]) : null;
}

/** silencedetect 事件流 ⇒ 静音总秒数。start/end 配对求和；结尾悬空的 start 用实测时长收口
 *  （时长未知就不收口，标 trailingUnmeasured，ratio 诚实 null）。 */
function parseSilence(stderr, durationSec) {
  const events = [];
  const re = /silence_(start|end):\s*(-?\d+(?:\.\d+)?)/g;
  let m;
  while ((m = re.exec(String(stderr || '')))) events.push({ kind: m[1], t: Number(m[2]) });
  let total = 0;
  let open = null;
  for (const e of events) {
    if (e.kind === 'start') { if (open == null) open = e.t; }
    else if (open != null) { total += Math.max(0, e.t - open); open = null; }
  }
  let trailingUnmeasured = false;
  if (open != null) {
    if (Number.isFinite(durationSec)) total += Math.max(0, durationSec - open);
    else trailingUnmeasured = true;
  }
  return { totalSilenceSec: total, trailingUnmeasured, sawAny: events.length > 0 };
}

const r3 = (x) => (Number.isFinite(x) ? Math.round(x * 1000) / 1000 : null);
const r4 = (x) => (Number.isFinite(x) ? Math.round(x * 10000) / 10000 : null);

/**
 * 音频量化自评（M2-03）。
 * @param {object} source  { bytes?: Buffer, bytesPath?: string } —— 二者取一（bytesPath 由本文件读，
 *                           provider 侧零 fs；读失败 ⇒ 诚实 ok:false，不抛假绿）
 * @param {object} cfg      { ffmpegPath, probePath, expectedDurationSec, thresholds }
 *                           ffmpegPath/probePath 一律来自配置（opts.ffmpeg.*），绝不默认 PATH。
 * @returns {Promise<{ok:boolean, metrics:{durationSec,loudnessLufs,silenceRatio,beat},
 *                    verdict:'pass'|'reroll', reasons:string[], unverified:string[]}>}
 */
export async function evaluateAudio(source, cfg = {}) {
  const thresholds = { ...DEFAULT_EVAL_THRESHOLDS, ...(cfg.thresholds && typeof cfg.thresholds === 'object' ? cfg.thresholds : {}) };
  const metrics = { durationSec: null, loudnessLufs: null, silenceRatio: null, beat: null };
  const reasons = [];
  const unverified = [];

  // ── 节拍：本机没有现成库 ⇒ 恒 null + 恒 unverified（不硬造数，不进判据）──────────
  unverified.push('节拍检测：本机无现成库 ⇒ 不测（beat 恒 null，不拿占位数冒充）');

  // ── ① 取字节 ────────────────────────────────────────────────────────────────
  let bytes = Buffer.isBuffer(source?.bytes) ? source.bytes : null;
  if (!bytes && typeof source?.bytesPath === 'string' && source.bytesPath.trim()) {
    try {
      bytes = await readFile(source.bytesPath.trim());
    } catch (e) {
      return {
        ok: false,
        metrics,
        verdict: 'reroll',
        reasons: [`audio_unreadable：${source.bytesPath} 读不出来（${e?.code || e?.message || e}）⇒ 没法测的东西不判绿`],
        unverified: ['响度/静音段/节拍：音频都没读到，全部未测'],
      };
    }
  }
  if (!bytes || bytes.length === 0) {
    return {
      ok: false,
      metrics,
      verdict: 'reroll',
      reasons: ['audio_empty：没有字节（空产物/没取到件）⇒ 不判绿，重roll'],
      unverified: ['响度/静音段/节拍/时长：无字节可测，全部未测'],
    };
  }

  // ── ② 时长：WAV 走 RIFF 头（零进程）；非 WAV 走 ffprobe（配置路径）──────────────
  // ffprobe 测时长要**可 seek**：bytesPath 还在盘上就直接给文件路径（mp3 走管道会回 N/A，2026-12-05
  // 真机实测）；字节只存在于内存（如 url 下载后临时件已清）才走 stdin 管道。
  const pathOnDisk = typeof source?.bytesPath === 'string' && source.bytesPath.trim() !== '' && await isFile(source.bytesPath.trim());
  const usePipe = !pathOnDisk && Buffer.isBuffer(bytes);
  const isWav = looksWav(bytes);
  let durationMeasured = false;
  if (isWav) {
    const sec = parseWavDurationSec(bytes);
    if (sec != null) { metrics.durationSec = r3(sec); durationMeasured = true; }
    else unverified.push('时长：RIFF 头解析不出（fmt 缺/流式 size）⇒ 未测（不猜）');
  }
  if (!durationMeasured) {
    const probePath = resolveProbePath(cfg.ffmpegPath, cfg.probePath);
    if (!probePath) {
      unverified.push(isWav ? '时长：ffprobe 未配置（ffmpeg.probePath 没给、ffmpeg.path 也推不出兄弟二进制）⇒ 未测'
        : '时长：非 WAV 且 ffprobe 未配置 ⇒ 未测（ffprobe 路径只能来自配置，不假设在 PATH）');
    } else {
      const args = ['-hide_banner', '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1'];
      let r;
      if (usePipe) {
        r = await runTool(probePath, ['-hide_banner', '-v', 'error', '-i', 'pipe:0', ...args], { input: bytes, timeoutMs: thresholds.toolTimeoutMs });
      } else {
        // 字节没进内存的兜底形态：让工具直接读文件路径（大文件不灌管道）
        r = await runTool(probePath, [...args, source.bytesPath.trim()], { timeoutMs: thresholds.toolTimeoutMs });
      }
      const v = r.code === 0 ? Number(String(r.stdout).trim()) : NaN;
      if (r.code === 0 && Number.isFinite(v) && v > 0) { metrics.durationSec = r3(v); durationMeasured = true; }
      else unverified.push(`时长：ffprobe 没测出来（${r.error || `退出码 ${r.code}`}）⇒ 未测（不猜）`);
    }
  }

  // 期望时长对账（如对端 metas.duration 自报值）：偏差超容差 ⇒ reroll 理由
  const expected = Number(cfg.expectedDurationSec);
  if (Number.isFinite(expected) && expected > 0) {
    if (!durationMeasured) {
      reasons.push('duration_unmeasured：时长没测出来，没法与自报值对账 ⇒ 保守 reroll');
    } else {
      const dev = Math.abs(metrics.durationSec - expected) / expected;
      if (dev > thresholds.durationToleranceRatio) {
        reasons.push(`duration_off：实测 ${metrics.durationSec}s vs 期望 ${expected}s（偏差 ${(dev * 100).toFixed(1)}% > 容差 ${(thresholds.durationToleranceRatio * 100).toFixed(0)}%）`);
      }
    }
  }
  if (!durationMeasured && !reasons.some((x) => x.startsWith('duration_unmeasured'))) {
    // 时长测不出本身就是"没测全"：verdict 不许 pass（三态纪律），但也不编坏信号 ⇒ 只进 reasons 的保守项
    reasons.push('duration_unmeasured：时长测不出来 ⇒ 没测全就不判绿');
  }

  // ── ③④ 响度 + 静音段：ffmpeg 路径只从配置取；没配/跑不通 ⇒ 诚实 null + unverified ──
  const ffmpegPath = typeof cfg.ffmpegPath === 'string' && cfg.ffmpegPath.trim() ? cfg.ffmpegPath.trim() : null;
  const toolTarget = usePipe ? 'pipe:0' : source.bytesPath.trim();
  const feedStdin = usePipe ? bytes : undefined;
  if (!ffmpegPath) {
    unverified.push('响度：ffmpeg 路径没配 ⇒ 未测（本机 ffmpeg 不在 PATH，命令可用性是环境属性不是事实）');
    unverified.push('静音段：ffmpeg 路径没配 ⇒ 未测（同上）');
  } else {
    // 响度：ebur128 综合响度 I（LUFS）
    const loud = await runTool(ffmpegPath, ['-hide_banner', '-nostats', '-i', toolTarget, '-af', 'ebur128', '-f', 'null', '-'], { input: feedStdin, timeoutMs: thresholds.toolTimeoutMs });
    const lufs = loud.code === 0 ? parseIntegratedLufs(loud.stderr) : null;
    if (lufs != null && Number.isFinite(lufs)) {
      metrics.loudnessLufs = r3(lufs);
      if (lufs < thresholds.minIntegratedLufs) reasons.push(`near_silent：综合响度 ${lufs} LUFS < ${thresholds.minIntegratedLufs} LUFS ⇒ 近乎无声的成片`);
    } else {
      unverified.push(`响度：ebur128 没测出综合响度（${loud.error || `退出码 ${loud.code}`}）⇒ 未测（不拿占位数冒充）`);
    }
    // 静音段：silencedetect
    const sil = await runTool(ffmpegPath, ['-hide_banner', '-nostats', '-i', toolTarget, '-af', `silencedetect=noise=${thresholds.silenceNoiseDb}dB:d=${thresholds.silenceMinDurSec}`, '-f', 'null', '-'], { input: feedStdin, timeoutMs: thresholds.toolTimeoutMs });
    if (sil.code === 0) {
      const s = parseSilence(sil.stderr, metrics.durationSec);
      if (s.trailingUnmeasured) {
        unverified.push('静音段：有悬空静音段但时长未测 ⇒ 比值算不出（诚实 null）');
      } else if (metrics.durationSec != null && metrics.durationSec > 0) {
        const ratio = r4(s.totalSilenceSec / metrics.durationSec);
        metrics.silenceRatio = ratio;
        if (ratio > thresholds.silenceRatioMax) reasons.push(`mostly_silent：静音占比 ${ratio} > ${thresholds.silenceRatioMax} ⇒ 大半是静音的成片`);
      } else {
        unverified.push('静音段：silencedetect 跑了但时长未知 ⇒ silenceRatio 诚实 null（分母没有就不造比值）');
      }
    } else {
      unverified.push(`静音段：silencedetect 没跑成（${sil.error || `退出码 ${sil.code}`}）⇒ 未测（不拿占位数冒充）`);
    }
  }

  const verdict = reasons.length === 0 ? 'pass' : 'reroll';
  return {
    ok: verdict === 'pass', // ok＝评完且已测项无坏信号；未测项在 unverified 里诚实列着，不藏
    metrics,
    verdict,
    reasons,
    unverified,
  };
}