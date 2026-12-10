// 抽帧派生（计划 W2①②③⑦ · 设计 §5.2「抽帧派生物」/§5.10 传播规则1）：视频产物 ⇒ 每秒 1 帧派生资产。
// ────────────────────────────────────────────────────────────────────────────
// 四条纪律（判据直接吃它们）：
//   · **能力探测**：probeFfmpeg 真编一段 wav→mp3（纯 node 生成 PCM wav 字节＋子进程 ffmpeg）
//     才算"在"，结果缓存（进程内，按二进制键）；缺 ⇒ COMPOSE_NO_FFMPEG 且**派生物数 0**——
//     X-Theater「28 字节占位冒充成片」事故的回归锁（vocab.mjs 注释在册）。
//     码的登记状态：`COMPOSE_NO_FFMPEG` **已在** ledgers/vocab.mjs 的 FAILURE_CODES（lead 批准
//     2026-12-06，M3-03「compose/抽帧路径缺 ffmpeg」）——本模块复用既有码，**无待登记项**；
//     它不是 worker IPC 码，不进 ipc_failure_map（那张表管 worker↔core 传输码）。
//   · **产物纪律**：写前各段（探测/抽帧/读帧）任一步失败 ⇒ 落库派生物数 0（全部抽完、读完、
//     验非空才开始写；失败即抛，tmp 清干净，不拿半成品冒充）。writer 段失败无法承诺 0——
//     已写派生物的回收走 gc 审批纪律（删除要审批），**不静默回滚**（静默删字节是另一种造假），
//     改为响亮抛错并在 error.partial 里如实列出已写清单，由调用方/lead 处置。
//   · **幂等**：键＝videoAssetId＋秒位；抽帧前先查 deps.hasDerivative(videoId, sec)，
//     已存在的秒位跳过（连 ffmpeg 都不起），重跑零重复（计划 W2⑦）。
//   · **consent/TTL 传播**（设计 §5.10 规则1）：派生物继承源资产 {consent, ttlMs}——缺省实现＝
//     persist.mjs 导出的 `inheritConsentFrom(sourceManifest)`（lead 2026-12-09 接线通报：原样继承、
//     内部 clone 防别名写穿；**动态 import** 取用——w1 落地前静态 named import 会链接期炸，
//     动态取不到就响亮拒，不在 import 期连坐）；deps.inheritConsent 可注入同名函数覆盖（测试用）。
//     继承不到（null）⇒ CONSENT_MISSING fail-closed，抽帧前就拒（产物 0），
//     真人源视频 72h 到期锚点随之到期，不许独立续命。
// 依赖面（deps，kernel 接线范式见 kernel.mjs 头注）：
//   { writer, objectsDir, tmpDir, probe=probeFfmpeg, inheritConsent?=persist.inheritConsentFrom,
//     hasDerivative, extract?=真 ffmpeg 实现, ffmpegBin?, clock?, log? }
//   · writer：putAsset 风格写手 async ({bytes:Buffer, manifest:object}) => {assetId, deduped?}|string；
//     lead 接线到 persist/w1 索引（manifest 形状按 REQUIRED_MATRIX 装配，过得了落库闸门）。
//   · extract：抽帧执行器（测试注入假实现；缺省＝真 ffmpeg 逐秒 -ss 抽取）。契约：
//     async ({videoPath, seconds:number[], outDir, ffmpegBin, timeoutMs, log})
//       => { files:[{sec:number, path:string}], errors:[{sec:number, error:string}] }
// 零依赖：只用 node: 内建＋本包 core 小件（errors/manifest）。ESM、中文注释、未知≠0、不伪造。
'use strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { err } from './errors.mjs';
import { assembleAssetManifest } from './manifest.mjs';

/** 抽帧默认口径：每秒 1 帧（SP6 口径）；防御上限 512 帧（provider extractFrames 同数）。 */
export const DEFAULT_FPS = 1;
export const DEFAULT_MAX_FRAMES = 512;
const ASSET_ID_RE = /^sha256:[0-9a-f]{64}$/;

/**
 * COMPOSE_NO_FFMPEG 错误工厂（"缺 ⇒ 抛 COMPOSE_NO_FFMPEG 族错误"的唯一造错口）。
 * 码已在词表之家（ledgers/vocab.mjs FAILURE_CODES，lead 批准 2026-12-06/M3-03），err() 的
 * taxonomy 校验直接放行；**无待登记项**。若 lead 日后要在 worker IPC 命名空间登记同义码，
 * 那是 ipc_failure_map.mjs 的职责（core 是 failure.code 唯一写人），不在本模块。
 */
export function noFfmpegError(detail, extra = {}) {
  return err('COMPOSE_NO_FFMPEG', detail, {
    // 2026-12-09 修复（w9-chaos 发现）：...extra 前移——显式 reasons/nextAction 赢，
    // 其余 extra 键保留；旧序 ...extra 后置会在 extra.reasons 在场时覆盖基础标记。
    ...extra,
    reasons: ['compose_no_ffmpeg', ...(extra.reasons || [])],
    nextAction: '在本机安装 ffmpeg，或把可用的二进制指给 deps.ffmpegBin / opts.ffmpegBin；派生路径缺它时产物数为 0，绝不拿占位帧冒充',
  });
}

// ── ① 能力探测：真编一段 wav→mp3 才算在 ─────────────────────────────────────

/**
 * 生成一段极小的 PCM wav（44 字节 RIFF 头＋16bit 单声道正弦）。不用 zlib——PCM wav 本就不压缩，
 * 现算字节比预生成更不易漂移（0.2s × 8kHz ≈ 3.2KB，一次探测的代价可忽略）。
 */
function buildWavBytes({ seconds = 0.2, sampleRate = 8000, freqHz = 440 } = {}) {
  const n = Math.max(1, Math.floor(seconds * sampleRate));
  const data = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i += 1) {
    const v = Math.round(Math.sin((2 * Math.PI * freqHz * i) / sampleRate) * 12000);
    data.writeInt16LE(v, i * 2);
  }
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(sampleRate, 24); h.writeUInt32LE(sampleRate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

/** 起子进程收输出（超时杀）；spawn 失败（ENOENT 等）走 error 通道，不炸 promise 链。 */
function spawnCapture(bin, args, timeoutMs) {
  return new Promise((resolve) => {
    let p;
    try { p = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (e) { resolve({ code: null, stdout: '', stderr: String(e?.message || e), error: e?.code || 'SPAWN_FAILED', timedOut: false }); return; }
    let out = '';
    let errText = '';
    let done = false;
    const timer = setTimeout(() => { try { p.kill('SIGKILL'); } catch { /* 杀不掉也如实报 */ } }, timeoutMs);
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { errText += d; });
    p.on('error', (e) => { if (done) return; done = true; clearTimeout(timer); resolve({ code: null, stdout: out, stderr: errText, error: e?.code || 'SPAWN_FAILED', timedOut: false }); });
    p.on('close', (code) => { if (done) return; done = true; clearTimeout(timer); resolve({ code, stdout: out, stderr: errText, error: null, timedOut: false }); });
  });
}

const tail = (s, n = 300) => String(s || '').split('\n').filter(Boolean).slice(-3).join(' | ').slice(0, n);
const finite = (v, d) => (Number.isFinite(v) && v > 0 ? v : d);

// 进程内探测缓存：键＝二进制路径（能力是二进制的属性，与 tmpDir/timeout 无关）。
// 成功与失败都缓存（ENOENT/编不出都是进程生命周期内的确定事实）；宿主重启即重探。
const probeCache = new Map();
/** 清缓存（测试/宿主用；生产路径不需要——缓存命中本来就该命中）。 */
export function resetFfmpegProbeCache() { probeCache.clear(); }

/**
 * ffmpeg 能力探测（**真实现**：编一段 wav→mp3 到临时目录，成功且产物非空才算在）。
 * 返回结果对象不抛（缺件语义由调用方翻成 COMPOSE_NO_FFMPEG 错误——与 provider composeProbe
 * 同形态：探测面给事实，抛不抛由派生路径定）。`cached` 位如实标本次是否缓存命中（可观测，
 * 不拿"看起来一样"冒充走了缓存）。
 * @param {{ffmpegBin?:string, tmpDir?:string, timeoutMs?:number}} [opts]
 * @returns {Promise<{ok:boolean, code:string|null, ffmpegBin:string, note:string, cached:boolean, at:number, detail?:string}>}
 */
export async function probeFfmpeg(opts = {}) {
  const bin = typeof opts.ffmpegBin === 'string' && opts.ffmpegBin.trim() ? opts.ffmpegBin.trim() : 'ffmpeg';
  const hit = probeCache.get(bin);
  if (hit) return { ...hit.result, cached: true };
  const result = await runProbeEncode(bin, opts.tmpDir, finite(opts.timeoutMs, 20_000));
  const at = Date.now();
  probeCache.set(bin, { result, at });
  return { ...result, cached: false, at };
}

async function runProbeEncode(bin, tmpDir, timeoutMs) {
  let dir = null;
  try {
    const base = typeof tmpDir === 'string' && tmpDir.trim() ? tmpDir.trim() : os.tmpdir();
    dir = fs.mkdtempSync(path.join(base, 'ffmpeg-probe-'));
    const wav = path.join(dir, 'probe.wav');
    const mp3 = path.join(dir, 'probe.mp3');
    fs.writeFileSync(wav, buildWavBytes());
    const r = await spawnCapture(bin, ['-v', 'error', '-y', '-i', wav, '-codec:a', 'libmp3lame', mp3], timeoutMs);
    if (r.error === 'ENOENT' || r.error === 'SPAWN_FAILED') {
      return { ok: false, code: 'COMPOSE_NO_FFMPEG', ffmpegBin: bin, note: `找不到 ffmpeg 二进制（${bin}）：探测口径是"真编一段 wav→mp3 才算在"，起不来＝不在，不拿占位冒充` };
    }
    if (r.timedOut) {
      return { ok: false, code: 'COMPOSE_NO_FFMPEG', ffmpegBin: bin, note: `wav→mp3 编码超时（> ${timeoutMs}ms）：无法证明在 ⇒ 按缺处理（不假装探过）` };
    }
    if (r.code !== 0) {
      return { ok: false, code: 'COMPOSE_NO_FFMPEG', ffmpegBin: bin, note: `ffmpeg 在 ${bin} 但编不出一段 wav→mp3（exit ${r.code}）：${tail(r.stderr)}`, detail: tail(r.stderr) };
    }
    if (!fs.existsSync(mp3) || fs.statSync(mp3).size === 0) {
      return { ok: false, code: 'COMPOSE_NO_FFMPEG', ffmpegBin: bin, note: 'exit 0 但 mp3 没产出或是空文件：不算在（不出货纪律同样适用于探测本身）' };
    }
    return { ok: true, code: null, ffmpegBin: bin, note: `wav→mp3 真编成功（${fs.statSync(mp3).size} 字节），编码器管线可用；这是能力探测，不是成片` };
  } catch (e) {
    return { ok: false, code: 'COMPOSE_NO_FFMPEG', ffmpegBin: bin, note: `能力探测异常：${e?.message || e}` };
  } finally {
    if (dir) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 临时目录删不掉不拦正路 */ } }
  }
}

// ── ② 抽帧派生 ───────────────────────────────────────────────────────────────

/** assetId 归一：manifests 表键有横杠形（sanitizeKey）而磁盘对象文件名是冒号形（persist.mjs 在册）。 */
function normalizeAssetId(id) {
  const s = String(id ?? '');
  const colon = s.startsWith('sha256-') ? `sha256:${s.slice(7)}` : s;
  if (!ASSET_ID_RE.test(colon)) throw err('BAD_SPEC', `assetId 形状不合（${JSON.stringify(id)}，要 sha256:<64hex>）`, { reasons: ['bad_asset_id'] });
  return colon;
}

/**
 * 真抽帧执行器（缺省）：逐秒 `ffmpeg -ss <t> -i <video> -frames:v 1 <out>.png`。
 * 逐秒起进程而不用 fps 滤镜全抽：幂等要求"先查已有再抽"——全抽会把已派生的秒位也白抽一遍。
 * 单秒失败只记该秒 errors[]，由 extractFrames 整批判失败（任一步失败⇒产物 0，不留半成品）。
 */
async function ffmpegExtract(ctx) {
  const { videoPath, seconds, outDir, ffmpegBin = 'ffmpeg', timeoutMs = 30_000, log } = ctx;
  const files = [];
  const errors = [];
  for (const sec of seconds) {
    const out = path.join(outDir, `frame-${String(sec).replace('.', '_')}.png`);
    const r = await spawnCapture(ffmpegBin, ['-v', 'error', '-y', '-ss', String(sec), '-i', videoPath, '-frames:v', '1', out], timeoutMs);
    if (r.error === 'ENOENT' || r.error === 'SPAWN_FAILED') { errors.push({ sec, error: `找不到 ffmpeg 二进制（${ffmpegBin}）` }); continue; }
    if (r.timedOut) { errors.push({ sec, error: `抽帧超时（> ${timeoutMs}ms）@ t=${sec}s` }); continue; }
    if (r.code !== 0) { errors.push({ sec, error: `ffmpeg exit ${r.code} @ t=${sec}s: ${tail(r.stderr, 160)}` }); continue; }
    if (!fs.existsSync(out) || fs.statSync(out).size === 0) { errors.push({ sec, error: `exit 0 但帧文件缺失/为空 @ t=${sec}s（不拿空帧冒充）` }); continue; }
    files.push({ sec, path: out });
    if (log) log('info', `[derive] 抽帧 t=${sec}s → ${path.basename(out)}`);
  }
  return { files, errors };
}

/**
 * 帧时间轴：每秒 1 帧（opts.fps 可调）。帧数＝ceil(durationS × fps)（SP6 口径：10s ⇒ t0–t9 共 10 帧；
 * 5.5s ⇒ 6 帧），超 maxFrames 截断并如实报告（capped 位——不静默砍帧冒充全抽）。
 * durationS 是源 manifest 的**实测**块（core 探针在落库时测的）；没实测 ⇒ 响亮拒（未知≠0：
 * 不拿公式自算自冒充时间轴，也不猜帧数）。
 */
function frameTimeline(durationS, fps, maxFrames) {
  const total = Math.ceil(durationS * fps);
  const capped = total > maxFrames;
  const count = Math.min(total, maxFrames);
  const seconds = Array.from({ length: count }, (_, i) => Number((i / fps).toFixed(6)));
  return { seconds, total, capped };
}

/** 派生 manifest 装配：复用 assembleAssetManifest（REQUIRED_MATRIX 唯一事实源，不手抄字段表），再叠派生专属覆盖。 */
function buildFrameManifest({ sourceManifest, videoId, frameBytes, sec, fps, inherited, clock }) {
  const L = sourceManifest.lineage || {};
  const base = assembleAssetManifest({
    kind: 'image',
    bits: {
      bytes: frameBytes,
      contentType: 'image/png',
      lineage: {
        provider: L.provider ?? null, service: L.service ?? null, recipe: L.recipe ?? null,
        recipeSha16: L.recipeSha16 ?? null, model: L.model ?? null, modelSha: L.modelSha ?? null,
        seed: L.seed ?? null, params: L.params ?? {},
      },
    },
    run: {
      jobId: L.jobId ?? null, sessionId: L.sessionId ?? null, turn: L.turn ?? null, toolCallId: L.toolCallId ?? null,
    },
    // 帧图 dims 未实测（deps 没有图像探针缝）⇒ null + notes，绝不给假数（persist 闸门②b 同纪律）
    notes: ['NO_PROBE'],
  });
  const m = {
    ...base,
    // 派生专属（W1 additive 字段位；role 词表是否含 'frame' 由 W1 机检裁——lead 已裁 role='frame'，见 W2 汇报）
    role: 'frame',
    scene: sourceManifest.scene ?? null,          // 场景索引跟随源（帧属于同一条场景产物链）
    origin: sourceManifest.origin ?? null,        // origin 继承（W1①字段；源没有 ⇒ null，不造）
    lineage: {
      ...base.lineage,
      parentAssets: [videoId],                    // 血缘唯一父＝源视频（usedBy 引用计数自动生效，gc.mjs 既有）
      frameTsSec: sec,                            // 帧时间戳（秒；fps=1 时即整秒位）
      frameFps: fps,                              // 抽帧口径随帧留痕（重跑对账用）
    },
    compliance: {
      ...base.compliance,
      consent: inherited.consent ?? null,         // 继承源 {consent, ttlMs}（§5.10 规则1：不许独立续命）
      ttlMs: inherited.ttlMs ?? null,
      visibility: sourceManifest.compliance?.visibility ?? base.compliance.visibility,
    },
    updatedAt: clock(),
    createdAt: clock(),                            // 派生物诞生时刻＝现在（persist 落盘时按既有纪律保留首落 createdAt）
  };
  return m;
}

/**
 * 抽帧派生主入口：视频产物 ⇒ 每秒 1 帧派生资产（内容寻址、带帧时间戳、幂等）。
 *
 * 顺序即纪律（写前全验完才动 writer；任一步失败 ⇒ 落库派生物数 0）：
 *   deps 形状 → 视频 manifest 校验 → 视频字节在盘 → 实测时长 → 时间轴 → 幂等过滤（已存在的秒位
 *   连 ffmpeg 都不起）→ 能力探测（缺 ⇒ COMPOSE_NO_FFMPEG）→ 抽帧 → 读帧验非空 → 逐帧 writer 落库。
 *
 * @param {object} deps 见文件头依赖面
 * @param {object} videoManifest 源视频 AssetManifest（id/kind='video'/durationS 实测/lineage/compliance…）
 * @param {{fps?:number, maxFrames?:number, probeTimeoutMs?:number, extractionTimeoutMs?:number, ffmpegBin?:string, log?:function}} [opts]
 * @returns {Promise<{videoAssetId:string, fps:number, durationS:number, requestedSeconds:number,
 *   skippedExisting:number, extracted:number, derivativeCount:number, capped:boolean,
 *   written:Array<{sec:number, assetId:string, deduped?:boolean}>, probe:object, note:string}>}
 */
export async function extractFrames(deps = {}, videoManifest = null, opts = {}) {
  // ⓪ deps 形状：缺件响亮拒（静默兜底＝另一种静默降级；核进范式见 kernel.mjs 头注）
  for (const k of ['writer', 'hasDerivative']) {
    if (!deps || typeof deps[k] !== 'function') {
      throw err('DEPENDENCY_MISSING', `extractFrames 缺依赖 ${k}（${k === 'writer' ? 'putAsset 风格写手' : 'writer 侧派生索引查询 (videoId, sec)=>boolean，幂等键的读面'} 未注入）`, { reasons: [`missing:deps.${k}`], nextAction: '由 lead 在 kernel 接线处注入（W2 汇报的接线缝清单）' });
    }
  }
  if (!deps || typeof deps.objectsDir !== 'string' || !deps.objectsDir) throw err('DEPENDENCY_MISSING', 'extractFrames 缺 deps.objectsDir（对象库目录：视频字节与派生落盘的根）', { reasons: ['missing:deps.objectsDir'] });
  if (!deps || typeof deps.tmpDir !== 'string' || !deps.tmpDir) throw err('DEPENDENCY_MISSING', 'extractFrames 缺 deps.tmpDir（抽帧临时目录）', { reasons: ['missing:deps.tmpDir'] });
  const clock = typeof deps.clock === 'function' ? deps.clock : () => Date.now();
  const log = typeof opts.log === 'function' ? opts.log : (typeof deps.log === 'function' ? deps.log : () => {});

  // ① 视频 manifest 校验（派生对象是已落库的视频产物，不是凭空造帧）
  if (!videoManifest || typeof videoManifest !== 'object') throw err('BAD_SPEC', 'extractFrames 需要视频 AssetManifest', { reasons: ['missing:videoManifest'] });
  const videoId = normalizeAssetId(videoManifest.id);
  if (videoManifest.kind !== 'video') throw err('BAD_SPEC', `extractFrames 只吃 kind='video' 的源（收到 ${JSON.stringify(videoManifest.kind)}）：帧派生的父必须是视频`, { reasons: [`bad_kind:${videoManifest.kind}`] });

  // ② 视频字节在盘（对象库布局与 persist/gc 同式：objects/<前2hex>/<assetId>）
  const videoPath = path.join(deps.objectsDir, videoId.slice(7, 9), videoId);
  if (!fs.existsSync(videoPath)) {
    throw err('BAD_SPEC', `源视频字节不在对象库：${videoPath}（抽帧对象是已落盘的产物；若源已被回收，落库闸门的 GHOST_ASSET 会在 writer 侧接着拦）`, { reasons: ['video_bytes_missing', `assetId=${videoId}`] });
  }

  // ③ 实测时长（未知≠0：没实测就响亮拒，不拿公式自算自冒充时间轴）
  const durationS = videoManifest.durationS;
  if (!Number.isFinite(durationS) || durationS <= 0) {
    throw err('DEPENDENCY_MISSING', `源视频 durationS 未实测（${JSON.stringify(durationS)}）：帧时间轴无从构造，不猜帧数`, { reasons: ['duration_not_measured'], nextAction: '先经 core 探针（probe-ffprobe）补实测再派生；探针不可用时 manifest 会带 NO_PROBE notes，那是"未测"不是"零秒"' });
  }
  const fps = opts.fps == null ? DEFAULT_FPS : opts.fps;
  if (!Number.isFinite(fps) || fps <= 0) throw err('BAD_SPEC', `opts.fps 必须是正数（收到 ${JSON.stringify(opts.fps)}）`, { reasons: ['bad_fps'] });
  const maxFrames = opts.maxFrames == null ? DEFAULT_MAX_FRAMES : opts.maxFrames;
  if (!Number.isInteger(maxFrames) || maxFrames <= 0) throw err('BAD_SPEC', `opts.maxFrames 必须是正整数（收到 ${JSON.stringify(opts.maxFrames)}）`, { reasons: ['bad_max_frames'] });
  const { seconds, total, capped } = frameTimeline(durationS, fps, maxFrames);

  // ④ 幂等过滤：先查 writer 侧已有派生（键＝videoAssetId＋秒位），已存在的秒位连抽都不抽
  const existing = new Array(seconds.length);
  for (let i = 0; i < seconds.length; i += 1) existing[i] = !!(await deps.hasDerivative(videoId, seconds[i]));
  const missing = seconds.filter((_, i) => !existing[i]);
  const skippedExisting = seconds.length - missing.length;
  if (!missing.length) {
    log('info', `[derive] ${videoId} 全部 ${seconds.length} 个秒位已有派生物 ⇒ 幂等重跑零新增（ffmpeg 一次未起）`);
    return {
      videoAssetId: videoId, fps, durationS, requestedSeconds: seconds.length, skippedExisting,
      extracted: 0, derivativeCount: 0, capped, written: [], probe: null,
      note: `幂等重跑：${skippedExisting} 个秒位已有派生（键＝videoAssetId＋秒位），本次新增 0`,
    };
  }

  // ⑤ consent 继承（fail-closed：继承不到 ⇒ 抽帧前就拒，产物 0；§5.10 规则1 不许独立续命）
  //    缺省实现＝persist.mjs 的 inheritConsentFrom（动态取，见文件尾 defaultInheritConsent）；
  //    deps.inheritConsent 注入优先（测试注入同名函数——lead 接线通报 2026-12-09）。
  const inheritFn = typeof deps.inheritConsent === 'function' ? deps.inheritConsent : await defaultInheritConsent();
  if (!inheritFn) {
    throw err('DEPENDENCY_MISSING', 'inheritConsent 缺件：deps.inheritConsent 未注入，且 persist.mjs 还没导出 inheritConsentFrom（w1-index 落地中）⇒ consent/TTL 传播无从继承，拒抽（产物 0）', { reasons: ['missing:deps.inheritConsent', 'persist_inheritConsentFrom_absent'], nextAction: '等 w1 的 inheritConsentFrom 落进 persist.mjs，或由 lead 在 kernel 接线处注入同名函数' });
  }
  const inherited = await inheritFn(videoManifest);
  if (!inherited || !inherited.consent) {
    throw err('CONSENT_MISSING', `源视频 ${videoId} 继承不到 {consent, ttlMs}（inheritConsent 回了 ${JSON.stringify(inherited)}）⇒ 派生帧无授权依据，拒抽（产物 0）`, { reasons: ['consent_not_inheritable', `video=${videoId}`], nextAction: '真人源素材走选角 consent 通道（granted+scope+evidenceRef）后再派生；AI 原创脸源按合规 resolver 盖章' });
  }

  // ⑥ 能力探测（缺 ⇒ COMPOSE_NO_FFMPEG，产物 0；探测抛错也按"未证明在"处理——不假装探过）
  const probeFn = typeof deps.probe === 'function' ? deps.probe : (o) => probeFfmpeg(o);
  let probeResult;
  try {
    probeResult = await probeFn({ ffmpegBin: opts.ffmpegBin ?? deps.ffmpegBin, tmpDir: deps.tmpDir, timeoutMs: opts.probeTimeoutMs });
  } catch (e) {
    throw noFfmpegError(`能力探测抛错（${e?.message || e}）⇒ 按"未证明在"处理`, { reasons: ['probe_threw'] });
  }
  if (!probeResult || probeResult.ok !== true) {
    throw noFfmpegError(probeResult?.note || '能力探测未回 ok:true ⇒ 按缺处理', { reasons: ['probe_not_ok'], probe: probeResult ?? null });
  }

  // ⑦ 抽帧（tmp 唯一子目录；任一秒失败 ⇒ 整批拒，已抽的也不写——产物纪律）
  fs.mkdirSync(deps.tmpDir, { recursive: true });
  const workDir = fs.mkdtempSync(path.join(deps.tmpDir, 'derive-frames-'));
  const extractFn = typeof deps.extract === 'function' ? deps.extract : ffmpegExtract;
  let extracted;
  try {
    extracted = await extractFn({ videoPath, seconds: missing, outDir: workDir, ffmpegBin: opts.ffmpegBin ?? deps.ffmpegBin ?? 'ffmpeg', timeoutMs: opts.extractionTimeoutMs ?? 30_000, log });
  } catch (e) {
    cleanup(workDir);
    throw err('DEPENDENCY_MISSING', `抽帧执行器抛错（${e?.message || e}）⇒ 派生物数 0`, { reasons: ['extractor_threw'], nextAction: '查 ffmpeg 二进制/视频可读性；缺 ffmpeg 的正路是 COMPOSE_NO_FFMPEG（探测段已拦），这里抛错说明执行器自身坏了' });
  }
  if (!extracted || !Array.isArray(extracted.files)) {
    cleanup(workDir);
    throw err('DEPENDENCY_MISSING', '抽帧执行器没回 {files:[]} 形状 ⇒ 派生物数 0（不拿形状不明的返回冒充抽帧成功）', { reasons: ['extractor_shape'] });
  }
  const extractErrors = Array.isArray(extracted.errors) ? extracted.errors : [];
  if (extractErrors.length || extracted.files.length !== missing.length) {
    cleanup(workDir);
    throw err('DEPENDENCY_MISSING', `抽帧不完整（缺 ${missing.length} 帧，errors=${extractErrors.length}：${extractErrors.map((x) => `t=${x.sec}s ${x.error}`).slice(0, 3).join('; ')}）⇒ 任一步失败产物数 0，不拿部分帧冒充全抽`, { reasons: ['extract_incomplete'], extractErrors });
  }

  // ⑧ 读帧验非空（空文件/缺失＝没抽到，不拿 0 字节帧落库冒充）
  const bySec = new Map(extracted.files.map((f) => [f.sec, f.path]));
  const frames = [];
  for (const sec of missing) {
    const p = bySec.get(sec);
    if (!p || !fs.existsSync(p) || fs.statSync(p).size === 0) {
      cleanup(workDir);
      throw err('DEPENDENCY_MISSING', `帧文件缺失或为空（t=${sec}s）⇒ 派生物数 0`, { reasons: ['frame_file_missing', `sec=${sec}`] });
    }
    frames.push({ sec, bytes: fs.readFileSync(p) });
  }

  // ⑨ 写库（writer 段）：全部验完才动笔。writer 失败无法承诺 0（已写的回收走 gc 审批纪律，
  //    不静默回滚——静默删字节是另一种造假），响亮抛错并如实列 partial，由调用方/lead 处置。
  const written = [];
  try {
    for (const f of frames) {
      const manifest = buildFrameManifest({ sourceManifest: videoManifest, videoId, frameBytes: f.bytes, sec: f.sec, fps, inherited, clock });
      const res = await deps.writer({ bytes: f.bytes, manifest });
      const assetId = typeof res === 'string' ? res : res?.assetId;
      if (!assetId) throw new Error(`writer 没回 assetId（t=${f.sec}s）——写手形状不合，派生不落账`);
      written.push({ sec: f.sec, assetId, deduped: typeof res === 'object' ? !!res.deduped : undefined });
    }
  } catch (e) {
    cleanup(workDir);
    const wrapped = e && e.code ? e : err('DEPENDENCY_MISSING', `writer 落库失败（t=${frames[written.length]?.sec ?? '?'}s 起）：${e?.message || e}；已写 ${written.length} 帧如实列出（回收走 gc 审批，不静默回滚）`, {
      reasons: ['writer_failed'], partial: { writtenCount: written.length, writtenAssetIds: written.map((w) => w.assetId) },
    });
    if (wrapped.partial === undefined) wrapped.partial = { writtenCount: written.length, writtenAssetIds: written.map((w) => w.assetId) };
    throw wrapped;
  }

  cleanup(workDir);
  const note = capped
    ? `抽帧 ${written.length} 帧（时间轴需 ${total} 帧，超 maxFrames=${maxFrames} 已截断——capped 如实报告，不冒充全抽）；跳过已存在 ${skippedExisting} 秒位`
    : `抽帧 ${written.length} 帧（每秒 ${fps} 帧 × ${durationS}s，t0–t${seconds.at(-1)}s）；跳过已存在 ${skippedExisting} 秒位`;
  log('info', `[derive] ${videoId} 派生完成：新增 ${written.length}，跳过 ${skippedExisting}${capped ? '（capped）' : ''}`);
  return {
    videoAssetId: videoId, fps, durationS, requestedSeconds: seconds.length, skippedExisting,
    extracted: frames.length, derivativeCount: written.length, capped, written,
    probe: { ok: true, note: probeResult.note, cached: !!probeResult.cached },
    note,
  };
}

function cleanup(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 临时目录删不掉不拦正路 */ }
}

// ── inheritConsent 缺省实现（lead 接线通报 2026-12-09）────────────────────────
// 真身＝persist.mjs 的 inheritConsentFrom(sourceManifest) => {consent, ttlMs}|null（原样继承、
// 内部 clone）。**动态 import**：w1 落地前 persist.mjs 还没有这个导出，静态 named import 会在
// 链接期炸（"does not provide an export named"），把整个 derive.mjs 连坐成加载不了——动态取，
// 取不到（undefined）就记 null，调用时响亮拒。deps.inheritConsent 注入优先（测试注入同名函数）。
let inheritConsentSlot;
async function defaultInheritConsent() {
  if (!inheritConsentSlot) {
    let fn = null;
    try {
      const mod = await import('./persist.mjs');
      fn = typeof mod.inheritConsentFrom === 'function' ? mod.inheritConsentFrom : null;
    } catch { fn = null; }
    inheritConsentSlot = fn;
  }
  return inheritConsentSlot;
}
