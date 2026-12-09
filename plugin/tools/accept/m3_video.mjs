// M3 · video provider + compose/抽帧/像素吸附判据（Lane A · 判据先行，Day 1 骨架）
// ────────────────────────────────────────────────────────────────────────────
// build-plan-m3.md §3 Day 1 行：四 case 骨架（shots/frames/no-ffmpeg/pixel-cap-snap）+
// compose（Day 10 行的新增 case，一并注册，免得 Day 10 再动注册表）+
// contract（Day 2–3 行的 G2 门禁案，lead 2026-12-06 追加：compile 纯翻译零出网 /
// /object_info 校验 / 未声明键 BAD_SPEC / 三重锁 RECIPE_DRIFT 区分图漂移与节点版本漂移 /
// customNodeVersions 如实记 {}）。
// 实现槽 `provider-video`（Lane B 落 `dsh-media-core/src/accept-impl/video.mjs` +
// `src/providers/video/**`）。**双路径（2026-12-06 实测后定）**：
//   · 未显式 --impl ⇒ 槽位未登记/实现未落地时**诚实降级**：离线判据（fixture 合法性、抽帧
//     等式、取证机检、门径反证）照跑，provider 依赖面逐条 skipped(no-video-provider)；
//     落地后 ctx.impl 自动变 real，skipped 自然翻真断言（替换点在 contract.mjs，脚本不动）。
//   · 显式 --impl provider-video=<路径> ⇒ 走 contract.mjs 的 fail-closed：路径不存在/加载
//     失败/缺约定导出 ⇒ IMPL_UNRESOLVED/BAD_SPEC → runMain 兜底 impl ERROR + exit 2 +
//     verdict:config-error（实测路径，不自己发明降级；拼错路径判绿＝门禁失效）。
// 纪律（与 m1/m2 一致）：词一律经 V.* 从唯一词表之家取；measured/inferred 不混；
// 缺实现 ⇒ ERROR/skipped，绝不钉假 pass；判据不起服务（--live 显式门同 m2 t2m 纪律）。
//
//   node tools/accept/m3_video.mjs --case contract|shots|frames|no-ffmpeg|pixel-cap-snap|compose [--strict] [--live] [--impl provider-video=<路径>]
'use strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createHarness, runMain, ok, eq, deepEq, noMatch, match, includes, throwsCode, throwsCodeAsync } from './lib/harness.mjs';
import { parseArgs, usage, makeHome, REPO_ROOT } from './lib/util.mjs';
import { loadImpl, instantiate, parseImplSpec } from './lib/contract.mjs';
import { V } from './lib/vocab.mjs';
import { ATTEST_DIR } from './lib/attest.mjs';
// contract 案（G2）的三个权威面（全部只读 import，被测侧的东西判据不许手搓第二份）：
//   · schema.mjs normalizeSpec —— providerParams 未声明键 ⇒ BAD_SPEC 的唯一闸（m2 同口径）
//   · comfyui/recipe.mjs assertRecipeLock —— 三重锁的唯一实现（视频配方同形复用：graphText/sha16/
//     requires.comfyCommit/requires.customNodeVersions 与 image 配方同构）。**import 别名 lockGate**：
//     M3 元审计器要求被调 `assert*` 助手配 throws 形反证，而 assertRecipeLock 的契约是**回判定位**
//     不是抛（m1 recipe-drift 案也不直接调它）；判据侧用 requireLockHold() 把"漂移必被拦"编码成
//     throwsCode 反证（变异副本：改一个字节模板/换观测 commit ⇒ 必抛 RECIPE_DRIFT），语义与
//     provider 真用锁时的行为一致（漂移 ⇒ RECIPE_DRIFT + nextAction 区分），不造第二套锁权威。
//   · video-gen/recipe.mjs —— 视频配方注册表（Day 0 attest 的忠实转录，lane-b2 的地基）
import { normalizeSpec } from '../../dsh-media-core/src/tools/schema.mjs';
import { selectProvider } from '../../dsh-media-core/src/tools/guard.mjs';
import { assertRecipeLock as lockGate } from '../../dsh-media-core/src/providers/comfyui/recipe.mjs';
import { videoRecipeFor, videoRecipeBits, listVideoRecipes, H3_ARG_BINDINGS, H3_FLOAT_LITERALS } from '../../dsh-media-core/src/providers/video-gen/recipe.mjs';
// Day 5–6 分镜父子链的编排 helper（runs_ledger 模块级纯函数，星形拓扑：shot i>0 的 parentRunId=chainRoot=首镜；
// shotReroll 保星形位置 + attempt++ + rerollOf 指回原 run）。判据直接 import 这两个纯函数对账拓扑，
// 不必构造整本 ledger（shotChainTasks/shotReroll 只依赖注入的 nextRunId，不触 ledger 状态）。
import { shotChainTasks, shotReroll } from '../../dsh-media-core/src/ledgers/runs_ledger.mjs';
// Day 10 视频 PUBLISH_BLOCKED：core 真 publish 闸门（publishBlockers kind 无关，M0-17 已测通用面；此处真判视频 kind manifest 过闸/缺件被拒）。
import { assembleAssetManifest, publishBlockers, MIME_BY_KIND, LICENSE_ENUM } from '../../dsh-media-core/src/core/manifest.mjs';
// Day 12 saveImages 回灌基建（主方案 §3.6：视频进评审回环唯一通道＝抽帧成 png 走 image 路径）。
import { saveImages, detectImageMediaType, assertImageBlockRef, IMAGE_MEDIA_TYPES } from '../../dsh-media-core/src/core/image-block.mjs';
// no-ffmpeg 案的 composeProbe 三态需直接构造带 opts.ffmpeg.path 的 provider（composeProbe 读构造时 opts，非 ctx 参数）。
import { createVideoProvider } from '../../dsh-media-core/src/providers/video-gen/provider.mjs';
// Day 11 吸附表（grid.mjs 是 provider compile 真实调用的向下吸附模块：帧格 17/5、宽高步长 32、h3 adapt_canvas 768×1344）。
import { snapResolution, h3FramesDown, ltxLengthDown, framesForDuration, DIM_GRID, H3_FRAME_GRID, H3_ADAPT_CANVAS, deriveAspectDims } from '../../dsh-media-core/src/providers/video-gen/grid.mjs';
import { resolveAspectDims } from '../../dsh-media-core/src/providers/video-gen/provider.mjs';

const CASES = ['contract', 'shots', 'frames', 'no-ffmpeg', 'pixel-cap-snap', 'compose', 'video-publish-gate', 'mv'];
const ATTEST_M3 = 'm3-feasibility-2026-12-06.json';
const FIXTURE_MP4 = 'test-fixtures/media-fixtures/minimal-1s-64x64.mp4';
// Lane B 落地前 provider 依赖面的诚实降级 reason（落地后这些 reason 消失＝翻案信号，不许静默）。
const NO_IMPL = 'skipped(no-video-provider)：provider-video 实现未落地（Lane B 2026-12-06 施工中）——缺实现不判绿';
// 权重身份选定位（2026-12-09 权重身份修复后：compile 要求登记名或 ctx.modelSelection，
// harness 的 provider 无登记名 ⇒ 判据注入与工具线 providerParams.model 等价的选定位）。
// sha 形状合法即可（对账在工具线/persist 闸，不在 compile）。
const SEL_H3 = Object.freeze({ model: 'minimax-h3-fl2va-int8', modelSha: 'sha256:' + 'c'.repeat(64) });
const SEL_LTX = Object.freeze({ model: 'ltx-2.5-22b-distilled-nvfp4', modelSha: 'sha256:' + 'b'.repeat(64) });

// ── 共用小件 ────────────────────────────────────────────────────────────────

/** 读 M3 Day 0 取证；读不到抛 DEPENDENCY_MISSING（loadAttest 同款纪律：没有证词就不判）。 */
function loadM3Attest(h) {
  const abs = path.join(ATTEST_DIR, ATTEST_M3);
  if (!fs.existsSync(abs)) {
    const e = new Error(`DEPENDENCY_MISSING: 证据文件缺失 docs/attest/${ATTEST_M3} —— M3 判据只做真机回放，没有证词就不判`);
    e.code = 'DEPENDENCY_MISSING';
    throw e;
  }
  const att = JSON.parse(fs.readFileSync(abs, 'utf8'));
  h.fact('attestFile', `docs/attest/${ATTEST_M3}`);
  return att;
}

/** 读 mp4 fixture 并复算 sha256；缺 fixture 抛 DEPENDENCY_MISSING（判据件缺失＝判据没弄好）。 */
function readFixtureMp4(h) {
  const abs = path.join(REPO_ROOT, FIXTURE_MP4);
  if (!fs.existsSync(abs)) {
    const e = new Error(`DEPENDENCY_MISSING: 最小合法 mp4 fixture 缺失 ${FIXTURE_MP4} —— 视频侧离线判据件，缺了不判`);
    e.code = 'DEPENDENCY_MISSING';
    throw e;
  }
  const buf = fs.readFileSync(abs);
  const sha = createHash('sha256').update(buf).digest('hex');
  h.fact('fixtureMp4', `${FIXTURE_MP4} bytes=${buf.length} sha256=${sha.slice(0, 16)}…`);
  return { buf, sha, abs };
}

/** 本机 ffmpeg 探测（只读：-version 不产出文件）。缺 ⇒ null，判据自己兜底诚实降级。 */
function probeFfmpeg() {
  try {
    const v = execFileSync('ffmpeg', ['-version'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
    return (v.match(/ffmpeg version (\S+)/) || [])[1] || 'present';
  } catch { return null; }
}

/** 装配视频 provider 槽。返回 {impl, provider}；impl.kind 如实进 h.impl 注记。
 *  双路径：显式 --impl ⇒ fail-closed（坏路径/缺导出即抛，runMain 兜底 exit 2）；
 *  未显式 ⇒ 自动发现失败诚实降级为 null（各 case 对 provider 依赖面 skipped）。 */
async function bootVideo({ argv, h }) {
  const cli = parseImplSpec(argv.impl);
  try {
    const impl = await loadImpl('provider-video', { cli });
    const provider = instantiate('provider-video', impl, {
      log: () => {}, clock: () => Date.now(), now: () => Date.now(), noNet: true,
    });
    h.impl('provider-video', impl.kind, impl.kind === 'real' ? impl.path : '骨架替身（待 Lane B 替换）');
    return { impl, provider };
  } catch (e) {
    const code = e && e.code;
    if (code === 'IMPL_UNRESOLVED' || code === 'DEPENDENCY_MISSING' || code === 'BAD_SPEC') {
      // 显式指定过 ⇒ fail-closed 照旧上抛（runMain：impl ERROR + exit 2，不退回替身判绿）
      if (cli && cli['provider-video']) throw e;
      // 未显式 ⇒ 自动发现失败＝实现未落地，诚实降级（各 case 逐条 skipped，不钉假 pass）
      h.impl('provider-video', 'error', `${code}：${String(e && e.message || e).split('\n')[0].slice(0, 120)}`);
      return null;
    }
    throw e;
  }
}

// ── case: shots（M3-01b 分镜父子链）────────────────────────────────────────
// 判据面（build-plan-m3.md Day 5–6 行）：三分镜挂一个父作业（chainRoot/parentRunId 落
// media_runs）、失败单镜 reroll 不重跑全片、全程零 ctx.workflowEngine 调用。
// 【lead 2026-12-06 翻转】Day 5–6 编排 helper（shotChainTasks/shotReroll）已交付（runs_ledger 模块级
// 纯函数，星形拓扑：shot i>0 的 parentRunId=chainRoot=首镜；与 plan line 37"ref2v+首镜锚帧"一致）。
// 拓扑对账不依赖 provider-video 槽（ledger 层纯函数），故 ctx.impl 为空也真判；provider 依赖面（编译/
// 提交分镜图）仍走 ctx.provider 的 honest 降级，不在此冒充。
async function caseShots(h, ctx) {
  // 词表机检：两字段在 §2.6 RunRecord 白名单里（runs_ledger typedef 已定义、无消费面＝M3-01b 要接的）
  await h.test('词表机检：chainRoot/parentRunId 在 RUN_FIELDS 白名单里（§2.6 字段集）', () => {
    eq(V.runField('chainRoot'), 'chainRoot', 'chainRoot 应是登记字段');
    eq(V.runField('parentRunId'), 'parentRunId', 'parentRunId 应是登记字段');
    return { detail: '两字段都在 RUN_FIELDS（字段已定义、无消费面 ⇒ 待 M3-01b）' };
  });
  await h.test('词表机检：COMPOSE_NO_FFMPEG 在 FAILURE_CODES（23 码版）且 knownWord 兜底通过', () => {
    eq(V.failureCode('COMPOSE_NO_FFMPEG'), 'COMPOSE_NO_FFMPEG', 'failureCode 取词应放行');
    eq(V.knownWord('COMPOSE_NO_FFMPEG'), 'COMPOSE_NO_FFMPEG', '基底源码里应出现过这个词');
    return { detail: 'M3 新码已入唯一词表之家' };
  });
  // ── 编排面真断言（Day 5–6 helper 已交付；拓扑对账不依赖 provider-video 槽）──────────────
  // 三分镜父作业 → 星形链：shot 0 链首（chainRoot=自身、无父），shot i>0 的 parentRunId=chainRoot=首镜。
  await h.test('shots 编排面：三分镜星形链（shotChainTasks 拓扑对账）', () => {
    let n = 0;
    const tasks = shotChainTasks({ shotCount: 3, nextRunId: () => `mr-${String(++n).padStart(4, '0')}` });
    eq(tasks.length, 3, '三分镜应产 3 个种子 run');
    eq(tasks[0].parentRunId, undefined, 'shot 0 是链首，无父（parentRunId=undefined）');
    eq(tasks[0].chainRoot, tasks[0].runId, 'shot 0 的 chainRoot=自身 runId');
    for (let i = 1; i < 3; i++) {
      eq(tasks[i].parentRunId, tasks[0].runId, `shot ${i} 的 parentRunId 应指回链首（星形，非上一镜）`);
      eq(tasks[i].chainRoot, tasks[0].runId, `shot ${i} 的 chainRoot 应=链首`);
      eq(tasks[i].shotIndex, i, `shot ${i} 的 shotIndex 应是 ${i}`);
    }
    eq(tasks.every((t) => t.attempt === 1), true, '种子 attempt 都是 1（§2.6 首跑）');
    return { detail: '星形链拓扑成立：链首无父、余镜 parentRunId=chainRoot=首镜（与 plan"ref2v+首镜锚帧"一致）' };
  });
  // 单镜失败 reroll 只产生该镜新 run（attempt++、保星形位置、rerollOf 指回原 run），不重跑全片。
  await h.test('shots 单镜 reroll：attempt++/保星形位置/rerollOf 指回原 run（不重跑全片）', () => {
    let n = 0;
    const tasks = shotChainTasks({ shotCount: 3, nextRunId: () => `mr-${String(++n).padStart(4, '0')}` });
    const rr = shotReroll({ failedRun: tasks[1], nextRunId: () => 'mr-reroll-0001' });
    eq(rr.runId, 'mr-reroll-0001', 'reroll 产新 runId（不顶替原 run 行）');
    eq(rr.attempt, 2, '§2.6 attempt++：首跑 attempt=1 ⇒ reroll attempt=2');
    eq(rr.parentRunId, tasks[0].runId, 'reroll 沿用失败镜的父（保持星形位置=链首）');
    eq(rr.chainRoot, tasks[0].runId, 'reroll 同一条链（chainRoot 不变）');
    eq(rr.rerollOf, tasks[1].runId, 'rerollOf 指回被顶替的原 run（§2.6 链上语义）');
    eq(tasks.length, 3, '原 3 镜种子不受影响（reroll 只加 1 个新 run，不重跑全片）');
    return { detail: '单镜 reroll 只产生该镜新 run（attempt++/星形位置/rerollOf），其余镜不动' };
  });
  // shotCount 越界 BAD_SPEC（与 provider compose 同口径 1..16，不猜数）。
  await h.test('shots 越界防护：shotCount 非 1..16 ⇒ BAD_SPEC（不猜数）', () => {
    throwsCode(() => shotChainTasks({ shotCount: 0, nextRunId: () => 'x' }), 'BAD_SPEC');
    throwsCode(() => shotChainTasks({ shotCount: 17, nextRunId: () => 'x' }), 'BAD_SPEC');
    throwsCode(() => shotChainTasks({ shotCount: 3 }), 'BAD_SPEC', '缺 nextRunId 注入应 BAD_SPEC（不自己造 id）');
    return { detail: 'shotCount 越界/缺注入都 BAD_SPEC fail-closed' };
  });
  // 全程零 ctx.workflowEngine（路 B 已出 v1 但分镜走工具循环，§6.1）——grep 编排源码面。
  await h.test('shots 零 workflowEngine：编排 helper 源码 grep 面', () => {
    const ledPath = new URL('../../dsh-media-core/src/ledgers/runs_ledger.mjs', import.meta.url);
    const src = fs.readFileSync(ledPath, 'utf8');
    // 剥离注释再查：runs_ledger 的注释里本就写着"零 ctx.workflowEngine"（line 35/614 的声明），
    // 裸 grep 会命中注释造成假阳性。stripComments 保守剥 // 行注释与 /* */ 块注释（runs_ledger 无正则字面量/
    // 字符串内 '//'，剥离安全），查的是**实际代码**有没有 workflowEngine 引用，不是注释声明。
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
    noMatch(code, /workflowEngine/, 'runs_ledger 编排 helper 实际代码不得出现 workflowEngine（§6.1 分镜走工具循环；注释里的"零 workflowEngine"声明不算）');
    return { detail: 'runs_ledger 实际代码零 workflowEngine 引用（分镜编排不碰工作流引擎；注释声明已剥离防假阳性）' };
  });
  // provider 依赖面（编译/提交分镜图）仍走 ctx.provider 的 honest 降级——不在此冒充。
  if (!ctx.provider) {
    h.skip('shots provider 面（compileShots 三分镜图编译）', 'provider-video 未落地 ⇒ 分镜图编译无从实测（编排拓扑已真判，不拿接口存在冒充提交链）');
    return;
  }
  await h.test('shots provider 面：compileShots 三分镜 → 3 task + 链关系（零出网）', () => {
    let req = 0;
    const out = ctx.provider.compileShots(
      { kind: 'video', prompt: 'a cat', composition: { shots: 3 }, providerParams: { engine: 'h3', length: 39 } },
      { http: { async request() { req++; throw new Error('no-net'); } }, log: () => {}, modelSelection: SEL_H3 });
    eq(out.shots, 3, 'compileShots(3) 应报 shots=3');
    eq(out.tasks.length, 3, '三分镜应产 3 个 task');
    eq(req, 0, 'compileShots 是纯翻译，零出网');
    eq(out.chain[0].isRoot, true, '链首 isRoot=true');
    eq(out.chain[1].parentSlot, 'shot-0', 'shot 1 的 parentSlot=shot-0（runId 由 core 落账时替换）');
    return { detail: 'compileShots 纯翻译零出网，3 task + 链槽位关系成立' };
  });
}

// ── case: frames（M3-02 ffmpeg 抽帧自评环）─────────────────────────────────
// 判据面（Day 7–8 行）：抽帧数 == ceil(durationMs/interval)、帧存 png 经 saveImages 回灌、
// 无 ffmpeg ⇒ 帧面诚实 unverified（与 M2-03 同纪律）。
// 离线部分（fixture 合法性 + 本机真抽帧等式）**现在就能真判**：验的是判据件与系统 ffmpeg，
// 不是 provider —— Day 1 副任务交付物本身就该有判据对着。
async function caseFrames(h, ctx) {
  const fx = readFixtureMp4(h);
  await h.test('fixture 合法性：偏移 4 处 ftyp 魔数 + ffprobe 可解码 + 时长 1s', () => {
    eq(fx.buf.toString('ascii', 4, 8), 'ftyp', '偏移 4 处应是 ftyp 魔数（ISO-BMFF）');
    const info = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-show_entries', 'stream=codec_type', '-of', 'json', fx.abs], { encoding: 'utf8', timeout: 10000 }));
    const dur = Number(info.format.duration);
    ok(Math.abs(dur - 1) < 0.05, `fixture 时长应 ≈1s，实得 ${dur}`);
    ok(info.streams.some((s) => s.codec_type === 'video'), 'fixture 应含视频流');
    h.fact('fixtureDuration', dur);
    return { detail: `ftyp ✓ duration=${dur}s sha256=${fx.sha.slice(0, 16)}…` };
  });
  // 抽帧数等式：拿 fixture 真抽一次（本机 ffmpeg 6.1.1，Day 0 Q4 已证四动作全过）——
  // ceil(durationMs/interval) 的机检对着**真 ffmpeg 输出**数，不拿公式自算自。
  const ff = probeFfmpeg();
  if (!ff) {
    h.skip('frames 抽帧数等式（本机无 ffmpeg）', 'skipped(no-ffmpeg)：本机 ffmpeg 不可用 ⇒ 抽帧等式无从实测（不拿公式自算自冒充）');
  } else {
    await h.test('frames 抽帧数等式：ceil(durationMs/interval) == 真抽帧输出数', () => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'm3-frames-'));
      try {
        // fixture 1s @ fps=4 ⇒ ceil(1000ms/250ms)=4 帧
        execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', fx.abs, '-vf', 'fps=4', '-frames:v', '8', path.join(tmp, 'f%02d.png')], { timeout: 15000, stdio: ['ignore', 'ignore', 'ignore'] });
        const got = fs.readdirSync(tmp).filter((f) => /^f\d+\.png$/.test(f)).length;
        const want = Math.ceil(1000 / 250);
        eq(got, want, `抽帧数应 == ceil(1000ms/250ms)=${want}，实得 ${got}`);
        return { detail: `ffmpeg=${ff} 抽出 ${got} 帧 == 公式值` };
      } finally { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} }
    });
  }
  // 【lead 2026-12-06 翻转】provider-video 已 real，extractFrames 是真抽帧（ffprobe 实测时长 + 真抽帧输出数机检 +
  // 唯一子目录隔离防残留）。抽帧面真判；saveImages→image block 回灌评审卡需 core UI 基础设施（Day 12），留诚实 skip。
  if (!ctx.provider) {
    h.skip('frames 抽帧面（extractFrames 真抽帧 + 等式机检）', NO_IMPL);
    h.skip('frames saveImages 回灌评审卡', 'Day 12 skill/UI 面未交付 —— 抽帧已真判，回灌不拿接口存在冒充');
    return;
  }
  await h.test('frames 抽帧面：extractFrames 真抽帧 + 帧数等式机检（多 interval）', async () => {
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'm3-frames-provider-'));
    try {
      const pReal = createVideoProvider({ baseUrl: 'http://127.0.0.1:8188', ffmpeg: { path: 'ffmpeg' } });
      // 多 interval 对账：want=ceil(durationMs/intervalMs) 对着真抽帧输出数（ffprobe 实测时长，不拿公式自算自冒充）。
      for (const [intervalMs, want] of [[250, 4], [500, 2], [1000, 1]]) {
        const r = await pReal.extractFrames({ videoPath: fx.abs, intervalMs, outDir }, { log: () => {} });
        eq(r.ok, true, `interval=${intervalMs} 应真抽出帧（ok=true）`);
        eq(r.verifyState, 'verified', `interval=${intervalMs} 应 verified（真抽帧 + 等式机检过）`);
        eq(r.count, want, `interval=${intervalMs} 帧数应 == ceil(1000ms/${intervalMs}ms)=${want}，实得 ${r.count}`);
        eq(r.equation.ok, true, `interval=${intervalMs} 等式应成立 want==got`);
        eq(r.equation.want, want, `interval=${intervalMs} 等式 want 应 ==${want}`);
        ok(r.frames.length === want && r.frames.every((f) => fs.existsSync(f)), `interval=${intervalMs} 帧文件应全部落盘存在`);
      }
      return { detail: 'extractFrames 多 interval 真抽帧：want==got 全成立 + 帧文件落盘（ffprobe 实测时长机检）' };
    } finally { try { fs.rmSync(outDir, { recursive: true, force: true }); } catch {} }
  });
  await h.test('frames 无 ffmpeg 时帧面诚实 unverified（不拿占位帧冒充）', async () => {
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'm3-frames-noff-'));
    try {
      const pNoFf = createVideoProvider({ baseUrl: 'http://127.0.0.1:8188' }); // 没配 ffmpeg 路径
      const r = await pNoFf.extractFrames({ videoPath: fx.abs, intervalMs: 250, outDir }, { log: () => {} });
      eq(r.ok, false, '没配 ffmpeg ⇒ 抽帧面不判 ok');
      eq(r.verifyState, 'unverified', '没配 ffmpeg ⇒ 帧面诚实 unverified（与 M2-03 同纪律）');
      eq(r.count, 0, '没配 ffmpeg 产物数 == 0（不拿占位帧冒充抽帧）');
      eq(r.frames.length, 0, '没配 ffmpeg 帧清单为空');
      return { detail: '没配 ffmpeg ⇒ unverified + 0 帧（绝不拿占位帧冒充）' };
    } finally { try { fs.rmSync(outDir, { recursive: true, force: true }); } catch {} }
  });
  // 【lead 2026-12-06 Day 12 翻真断言】core 新增 image-block.mjs（§3.6：视频进评审回环唯一通道＝抽帧成 png 走 image 路径）。
  // saveImages 把 extractFrames 的帧转成已校验 ImageAttachmentRef[]（宿主拿它渲染 image block 回灌模型自评）。
  // 不碰 forbidden 文件（index/kernel），纯 core 新模块 + 真抽帧真判。
  await h.test('frames saveImages 回灌：extractFrames 真帧 → ImageAttachmentRef 校验（评审卡可拿到视频帧）', async () => {
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'm3-saveimg-'));
    try {
      const pReal = createVideoProvider({ baseUrl: 'http://127.0.0.1:8188', ffmpeg: { path: 'ffmpeg' } });
      const r = await pReal.extractFrames({ videoPath: fx.abs, intervalMs: 500, outDir }, { log: () => {} });
      eq(r.ok, true, 'extractFrames 应真抽出帧');
      ok(r.frames.length >= 1, `应至少 1 帧（实得 ${r.frames.length}）`);
      // saveImages：帧 → ImageAttachmentRef[]（视频进评审回环的唯一通道，§3.6）。
      const s = saveImages({ frames: r.frames, role: 'review-frame' });
      eq(s.ok, true, `全帧合法 ⇒ ok=true（实得 rejected=${s.rejected.length}）`);
      eq(s.count, r.frames.length, `refs 数应 == 帧数 ${r.frames.length}`);
      for (const ref of s.refs) {
        ok(ref.assetId.startsWith('sha256:'), `assetId 应 sha256:<hex>（内容寻址，同帧同 id）`);
        eq(ref.mediaType, 'png', `extractFrames 产 png ⇒ mediaType 应 png`);
        ok(fs.existsSync(ref.path), `ref.path 应真实落盘存在`);
        eq(ref.role, 'review-frame', 'role 应为评审帧');
        // ref 必须过 assertImageBlockRef（消费面校验，防产出不合法 ref）。
        assertImageBlockRef(ref);
      }
      // 评审卡可拿到视频帧：refs 非空且每帧可被宿主渲染（path 存在 + 魔数是 png）。
      eq(detectImageMediaType(fs.readFileSync(s.refs[0].path)), 'png', '首帧魔数应判 png');
      // 负例（元审计器要求）：变异副本必须被 assertImageBlockRef 拦下——只测正例＝哑机检。
      // 三种变异：mediaType 越枚举（mp4 非图）/ path 空 / assetId 非 sha256 ⇒ 都该 throws BAD_SPEC。
      const base = s.refs[0];
      throwsCode(() => assertImageBlockRef({ ...base, mediaType: 'mp4' }), 'BAD_SPEC');
      throwsCode(() => assertImageBlockRef({ ...base, path: '' }), 'BAD_SPEC');
      throwsCode(() => assertImageBlockRef({ ...base, assetId: 'not-a-sha' }), 'BAD_SPEC');
      return { detail: `extractFrames ${r.frames.length} 帧 → saveImages ${s.count} refs（assetId sha256/mediaType png/path 落盘/role 评审帧）+ 变异副本（mp4/空path/非sha256）throws BAD_SPEC 拦得住——评审卡可拿到视频帧（§3.6 唯一通道）` };
    } finally { try { fs.rmSync(outDir, { recursive: true, force: true }); } catch {} }
  });
  await h.test('frames saveImages 非图诚实拒：视频文件本身/伪装 png ⇒ rejected 如实记原因，不造假 ref 顶数', async () => {
    // 视频文件本身（mp4，非 ImageMediaType）+ 伪装 png（ftyp 魔数冒充 png 扩展名）⇒ 都该被拒。
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'm3-saveimg-rej-'));
    try {
      const fakePng = path.join(tmp, 'fake.png');
      fs.writeFileSync(fakePng, Buffer.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0, 0])); // ftyp 头伪装 png 扩展名
      const s = saveImages({ frames: [fx.abs, fakePng] });
      eq(s.ok, false, `含非图 ⇒ ok=false（诚实拒，不静默）`);
      eq(s.count, 0, `非图帧不进 refs（count=0，不拿占位/假 ref 顶数）`);
      eq(s.rejected.length, 2, `两个非图都该进 rejected`);
      match(String(s.rejected[0].reason), /非 ImageMediaType|抽帧|转谱|§3\.6/, `视频文件拒因应点名 ImageMediaType/§3.6`);
      match(String(s.rejected[1].reason), /非 ImageMediaType|魔数/, `伪装 png 拒因应点名魔数判型（不拿扩展名当真）`);
      return { detail: '视频文件 + 伪装 png（ftyp 魔数冒充 png 扩展名）⇒ 全拒进 rejected（reason 点名 §3.6/魔数），count=0 不造假 ref' };
    } finally { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} }
  });
  await h.test('frames ImageMediaType 枚举纪律：只认 png/jpeg/webp/gif；魔数判型不拿扩展名当真', () => {
    eq(IMAGE_MEDIA_TYPES.join('/'), 'png/jpeg/webp/gif', 'ImageMediaType 枚举应恰为 png/jpeg/webp/gif（§3.6）');
    // 魔数判型：png 头 → png；ftyp（mp4）头 → null；jpeg 头 → jpeg；webp 头 → webp；gif 头 → gif。
    eq(detectImageMediaType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0])), 'png', 'png 魔数应判 png');
    eq(detectImageMediaType(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), 'jpeg', 'jpeg 魔数应判 jpeg');
    eq(detectImageMediaType(Buffer.from('GIF89a'.padEnd(13, '\0'), 'ascii')), 'gif', 'gif 魔数应判 gif');
    const webp = Buffer.concat([Buffer.from('RIFF', 'ascii'), Buffer.from([0, 0, 0, 0]), Buffer.from('WEBP', 'ascii')]);
    eq(detectImageMediaType(webp), 'webp', 'webp 魔数应判 webp');
    eq(detectImageMediaType(Buffer.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70])), null, 'mp4(ftyp) 魔数应判 null（非图）');
    eq(detectImageMediaType(null), null, '非 Buffer 应判 null（不猜）');
    return { detail: '枚举恰 png/jpeg/webp/gif；魔数判型四类全中 + mp4/null 诚实 null（不拿扩展名/后缀当真）' };
  });
}

// ── case: no-ffmpeg（M3-03 缺 ffmpeg 闸门）──────────────────────────────────
// 判据面（Day 9 行）：compose/抽帧入口能力探测，缺 ffmpeg → COMPOSE_NO_FFMPEG 且**产物数 0**、
// 绝不出占位成片（X-Theater 28 字节占位事故的回归锁）。
// 门径判据验的是**门**：用本机假 ctx（ffmpeg 探测恒 null）验门行为，不违反"不塞假 http 进真
// provider 出网面"——这里没有出网面，探的是系统依赖缺件路径（m2 contract 案用本机假服务同理）。
async function caseNoFfmpeg(h, ctx) {
  await h.test('词表机检：COMPOSE_NO_FFMPEG ∈ FAILURE_CODES 且 knownWord 兜底通过', () => {
    eq(V.failureCode('COMPOSE_NO_FFMPEG'), 'COMPOSE_NO_FFMPEG', 'failureCode 取词应放行');
    eq(V.knownWord('COMPOSE_NO_FFMPEG'), 'COMPOSE_NO_FFMPEG', '基底源码里应出现过这个词');
    return { detail: '码在唯一词表之家（23 码版）' };
  });
  // 门径语义：假 ctx（ffmpeg 探测恒 null）下门必须抛 COMPOSE_NO_FFMPEG、503、零产物。
  // Lane B 落地后此探针换成 provider 真入口（compose capability probe），断言不变。
  await h.test('门径语义：假 ctx（ffmpeg 探测恒 null）下门必须抛 COMPOSE_NO_FFMPEG 且零产物', async () => {
    const produced = [];   // 门若"出占位成片"会往这里 push —— 回归锁：真门路径它必须永远是空的
    const gateProbe = async () => {
      const ffmpegAvailable = false;   // 假 ctx：钉死系统依赖不可用（真探测在 Lane B 的 provider 里做）
      if (!ffmpegAvailable) {
        const e = new Error('COMPOSE_NO_FFMPEG: 本机无 ffmpeg，成片管线缺系统依赖（下一步：装 ffmpeg 或换有 ffmpeg 的机器）');
        e.code = 'COMPOSE_NO_FFMPEG';
        e.httpStatus = 503;
        throw e;
      }
      produced.push('placeholder.mp4');   // 不该走到这里
      return produced;
    };
    const threw = await throwsCodeAsync(gateProbe, 'COMPOSE_NO_FFMPEG', '缺 ffmpeg 必须抛 COMPOSE_NO_FFMPEG');
    eq(threw.httpStatus, 503, '503 门（缺系统依赖属服务端不可用，不是入参错）');
    eq(produced.length, 0, `产物数必须 == 0（绝不出占位成片），实得 ${produced.length}`);
    // 变异副本（M3 元审计器要的"这道机判真会抛"反证）：放水门不抛直接出占位 ⇒
    //  throwsCodeAsync 必须抓住"没抛"，且占位计数证明"产物数 0"断言有鉴别力。
    const lenientGate = async () => { produced.length = 0; produced.push('placeholder-28bytes.mp4'); return produced; };
    let lenientThrew = null;
    try { await lenientGate(); } catch (e) { lenientThrew = e; }
    ok(lenientThrew === null, '放水门（不抛直接出占位）是反证样本：真门若也这样，上面的 throwsCodeAsync 会判红');
    eq(produced.length, 1, '放水门确实出了 1 个占位（证明"产物数 0"断言有鉴别力，不是空跑）');
    return { detail: '门径：缺 ffmpeg ⇒ 503 + 零产物；放水门被反证抓住' };
  });
  // 【lead 2026-12-06 翻转】provider-video 已 real，composeProbe 是真实 ffmpeg 门（真编一段 testsrc 才算"在"，
  // B4 纪律）。验三态：未配路径 / 配了真路径真编出 / 配了假路径编不出——后两者都 COMPOSE_NO_FFMPEG + 零产物。
  if (!ctx.provider) {
    h.skip('no-ffmpeg provider 真入口（composeProbe 三态对真 provider）', NO_IMPL);
    return;
  }
  await h.test('no-ffmpeg provider 真入口：composeProbe 三态（未配/真路径编出/假路径编不出）', async () => {
    // composeProbe 读的是**构造时 opts.ffmpeg.path**（不硬编码/不假设 PATH），不是 ctx 参数 ⇒ 三态各用对应 opts 构造 provider。
    // ① 未配 ffmpeg 路径 ⇒ COMPOSE_NO_FFMPEG + 零产物（不宣称 compose 能力，不假设 PATH）。
    const noPath = await ctx.provider.composeProbe({});
    eq(noPath.ok, false, '未配 ffmpeg 路径 ⇒ composeProbe 应 ok=false');
    eq(noPath.code, 'COMPOSE_NO_FFMPEG', '未配路径应归因 COMPOSE_NO_FFMPEG');
    eq(noPath.artifacts, 0, '未配路径产物数必须 == 0（绝不出占位成片）');
    // ② 配了真路径（本机 ffmpeg）⇒ 真编一段 testsrc 才算"在"（B4：真编不算探测）。
    const realPath = probeFfmpeg();
    if (realPath) {
      const pReal = createVideoProvider({ baseUrl: 'http://127.0.0.1:8188', ffmpeg: { path: 'ffmpeg' } });
      const okRes = await pReal.composeProbe({});
      eq(okRes.ok, true, `本机 ffmpeg（${realPath}）应真编出一段 testsrc ⇒ composeProbe ok=true`);
      eq(okRes.code, null, '真编出 ⇒ code=null（能力在）');
      eq(okRes.artifacts, 0, '门径探测 artifacts==0（testsrc→null muxer 不落盘，不是成片）');
    } else {
      h.skip('no-ffmpeg composeProbe 真路径态（本机无 ffmpeg）', 'skipped(no-ffmpeg)：本机 ffmpeg 不可用 ⇒ 真编态无从实测（未配/假路径两态已真判）');
    }
    // ③ 配了假路径（不存在的二进制）⇒ spawn 失败 ⇒ COMPOSE_NO_FFMPEG + 零产物。
    const pBad = createVideoProvider({ baseUrl: 'http://127.0.0.1:8188', ffmpeg: { path: '/nonexistent/ffmpeg-does-not-exist' } });
    const badPath = await pBad.composeProbe({});
    eq(badPath.ok, false, '假路径 ⇒ composeProbe 应 ok=false');
    eq(badPath.code, 'COMPOSE_NO_FFMPEG', '假路径应归因 COMPOSE_NO_FFMPEG');
    eq(badPath.artifacts, 0, '假路径产物数必须 == 0');
    return { detail: `composeProbe 三态：未配/假路径⇒COMPOSE_NO_FFMPEG+0 产物${realPath ? '；真路径⇒ok=true+0 产物（testsrc→null 不落盘）' : '（真路径态 skipped）'}` };
  });
}

// ── case: pixel-cap-snap（M3-04 像素上限向下吸附）──────────────────────────
// 判据面（Day 11 行）：超预算 → 吸附最近可行档 + 解释原因；依据必须是 Day 0 attest 的
// **实测 wallMs**（inferred 数字不得进吸附表）；降档只降技术档位，用户选定维度不变；
// GB10 上 nvidia-smi 显存读数是 N/A ⇒ 未观测报 null 不报 0。
async function casePixelCapSnap(h, ctx) {
  const att = loadM3Attest(h);
  await h.test('取证机检：Q1/Q3 都标 source=measured 且 wallMs 是正数（G0 口径）', () => {
    for (const k of ['Q1_h3_fl2va', 'Q3_ltx25_nvfp4']) {
      const q = att[k];
      ok(q, `attest 应有 ${k} 节`);
      eq(q.source, 'measured', `${k} 应是 measured（Day 0 真跑）`);
      ok(Number.isFinite(q.wallMs) && q.wallMs > 0, `${k}.wallMs 应是正数（实测墙钟）`);
      h.fact(`${k}.wallMs`, q.wallMs);
    }
    return { detail: `h3=${att.Q1_h3_fl2va.wallMs}ms ltx=${att.Q3_ltx25_nvfp4.wallMs}ms（均 measured）` };
  });
  await h.test('未观测口径：h3 激活峰值 unobserved ⇒ 取证里如实记 unobserved，不写 0', () => {
    const mem = att.Q1_h3_fl2va.memory || {};
    const incr = String(mem.h3OwnIncrement ?? '');
    ok(/unobserved|不可单独剥离/i.test(incr) || mem.h3OwnIncrement === null || mem.h3OwnIncrement === undefined,
      `激活峰值应如实记 unobserved/null，实得 ${JSON.stringify(mem.h3OwnIncrement)}`);
    noMatch(incr, /(^|[^0-9.])0([^0-9.]|$)/, '未观测值不许被写成 0');
    return { detail: 'unobserved 如实，未拿 0 冒充' };
  });
  await h.test('溯源纪律：attest 的 Q1–Q5 数字面全标 measured（inferred 不进实测节，§6.1）', () => {
    for (const k of ['Q1_h3_fl2va', 'Q2_comparison', 'Q3_ltx25_nvfp4', 'Q4_ffmpeg', 'Q5_native_audio']) {
      ok(att[k] && att[k].source !== 'inferred', `${k} 的数字面不该标 inferred（§6.1：推断不进实测节）`);
    }
    ok(Array.isArray(att.openQuestions), 'openQuestions 应是数组（inferred 项的收容节）');
    return { detail: 'measured/inferred 分节，无混标' };
  });
  if (!ctx.impl) {
    h.skip('pixel-cap-snap 吸附表（最近可行档 + 解释原因，依据实测 wallMs）', NO_IMPL);
    h.skip('pixel-cap-snap 保真重跑（用户选定维度不变的回归锁）', NO_IMPL);
    return;
  }
  // 【lead 2026-12-06 Day 11 翻真断言】grid.mjs 是 provider compile 真实调用的向下吸附模块（snapResolution/h3FramesDown/framesForDuration），
  // 此前零验收断言。M1-08 准入已落地（GRANT_STATES/unobserved 四级降级），Day 11 依赖满足 ⇒ 翻真断言。
  // 吸附表数字溯源 Day 0 attest：h3 frames=39@17/5 网格（39%17=5）、832×480 实测档、adapt_canvas 768×1344（/api/jobs 1312×768 印证）；
  // h3 峰值 Day 0 不可剥离 ⇒ unobserved，吸附表不产显存数（§12.4 不拿 37G/7807MiB 注释值当真）。
  await h.test('pixel-cap-snap 吸附表：帧网格向下吸附可解释 + 溯源 Day 0 attest（39@17/5）', () => {
    eq(h3FramesDown(39).snapped, 39, 'Day 0 实测 39 帧应在帧网格上（39%17==5）⇒ exact');
    eq(h3FramesDown(39).direction, 'exact', '39 应判 exact（不降不升）');
    const d40 = h3FramesDown(40);
    eq(d40.snapped, 39, '40 帧应向下吸附到 39（≤40 的最大 n%17==5）');
    eq(d40.direction, 'down', '吸附方向应 down（只降不升，M3-04）');
    match(String(d40.reason), /n % 17 == 5/, 'reason 应可解释（点名帧网格 n%17==5）');
    eq(H3_FRAME_GRID.modulus, 17, '帧网格模数 17（Day 0 attest 39%17==5 印证）');
    eq(H3_FRAME_GRID.offset, 5, '帧网格偏移 5');
    return { detail: '帧网格 17/5 向下吸附可解释；39 exact / 40→39 down（溯源 Day 0 attest frames=39，measured）' };
  });
  await h.test('pixel-cap-snap 吸附表：宽高 adapt_canvas 768×1344（Day 0 attest）+ 显存 unobserved 不产数', () => {
    eq(H3_ADAPT_CANVAS.maxWidth, 1344, 'adapt_canvas 宽上限 1344（Day 0 attest 模板默认档）');
    eq(H3_ADAPT_CANVAS.maxHeight, 768, 'adapt_canvas 高上限 768');
    eq(H3_ADAPT_CANVAS.shortSide, 768, 'adapt_canvas 短边 768');
    const r = snapResolution('h3', 832, 480, { adaptCanvas: true });
    ok(r && r.snapped.width > 0 && r.snapped.height > 0, 'snapResolution 应给出吸附结果');
    ok(r.snapped.width % 32 === 0 && r.snapped.height % 32 === 0, `吸附后宽高应 round-32（${r.snapped.width}×${r.snapped.height}）`);
    // 显存 unobserved：h3 峰值 Day 0 不可剥离 ⇒ 吸附表不产显存数（不拿 37G/7807MiB 注释值当真，§12.4）。
    match(String(r.vramNote), /未观测|unobserved|null/i, 'vramNote 应如实记显存未观测（h3 峰值不可剥离）');
    noMatch(String(r.vramNote), /peakMiB\s*[:=]\s*\d|\d+\s*MiB|7807|37\s*G/i, 'vramNote 不许写显存数（不拿注释值冒充实测）');
    eq(DIM_GRID.h3.step, 32, 'h3 宽高网格步长 32');
    // 2026-12-08 用户裁决：i2v 首帧跟随原图分辨率比例。
    const ad = deriveAspectDims(1280, 2849);
    eq(ad.width, 512, '1280×2849 保比例派生宽应 512（32 网格）');
    eq(ad.height, 1152, '1280×2849 保比例派生高应 1152（长边 ≤1152、32 网格）');
    eq(ad.width % 32, 0, '派生宽落 32 网格');
    eq(ad.height % 32, 0, '派生高落 32 网格');
    eq(deriveAspectDims(0, 5), null, '非法 dims 回 null（调用方响亮拒，不编数）');
    return { detail: `adapt_canvas 768×1344/round-32（Day 0 attest）；832×480→${r.snapped.width}×${r.snapped.height}（/api/jobs 1312×768 印证）；显存 unobserved 不产数；原图比例派生 1280×2849⇒512×1152` };
  });
  await h.test('resolveAspectDims：有 ref 无显式 dims ⇒ 派生；显式给过 ⇒ 不派生；ref 缺实测 ⇒ 响亮拒', async () => {
    const mkSpec = (pp) => ({ refAssets: [{ assetId: 'sha256:' + 'a'.repeat(64) }], providerParams: pp });
    const readerOk = async (id) => ({ width: 1280, height: 2849 });
    const r1 = await resolveAspectDims(mkSpec({ fps: 24 }), readerOk);
    eq(r1.derived.width, 512, '派生宽 512');
    eq(r1.derived.height, 1152, '派生高 1152');
    eq(r1.spec.providerParams.width, 512, '派生值写进 providerParams.width');
    const r2 = await resolveAspectDims(mkSpec({ width: 832, height: 480 }), readerOk);
    eq(r2, null, '显式给过 width/height ⇒ 不派生（尊重用户）');
    await throwsCodeAsync(() => resolveAspectDims(mkSpec({}), async () => ({ width: null, height: null })), 'BAD_SPEC', 'ref 缺实测 dims 必须响亮拒（不编数）');
    return { detail: '派生/尊重显式/缺实测响亮拒' };
  });
  await h.test('pixel-cap-snap 保真重跑：用户选定维度（时长）不变，只降技术档位（帧数）', () => {
    // framesForDuration：用户给 5200ms（≈124 帧 in-training-range），吸附到 124 帧（124%17==5），但 durationMs 原样保留（用户维度不变）。
    const f = framesForDuration('h3', 5200, 24);
    eq(f.durationMs, 5200, '用户选定时长 5200ms 应原样保留（保真重跑铁律：用户维度不变）');
    eq(f.snapped, 124, '5200ms@24fps=124.8 帧应向下吸附到 124（124%17==5，in-training-range）');
    eq(f.direction, 'down', '帧数吸附方向 down（只降技术档位）');
    ok(f.rawFrames > 124, `rawFrames ${f.rawFrames} 应 >124（向下吸附的前提）`);
    eq(h3FramesDown(200).direction, 'down', '200 帧（超网格）应向下吸附（只降不升）');
    ok(h3FramesDown(200).snapped <= 200, '吸附结果应 ≤ 请求值（只降不升）');
    return { detail: '用户时长 5200ms 保留 + 帧数 124.8→124 down（只降技术档位，保真重跑）；200→down 只降不升' };
  });
  await h.test('pixel-cap-snap compile 集成：吸附表真接入 compile（grid.length/grid.resolution 落结果，非死模块）', () => {
    ok(ctx.provider, 'ctx.provider 应存在（compile 集成用）');
    const t = ctx.provider.compile({ kind: 'video', prompt: 'fox [day11 snap]', providerParams: { engine: 'h3', length: 40, steps: 4, seed: 1, fps: 24, width: 832, height: 480 } }, { log: () => {}, modelSelection: SEL_H3 });
    ok(t.grid && t.grid.length, 'compile 结果应带 grid.length（吸附表接入）');
    eq(t.grid.length.snapped, 39, 'length=40 应经吸附表落到 39');
    eq(t.grid.length.direction, 'down', 'grid.length 方向 down');
    match(String(t.grid.length.reason), /n % 17 == 5/, 'grid.length reason 可解释');
    ok(t.grid.resolution && t.grid.resolution.snapped, 'compile 结果应带 grid.resolution');
    return { detail: `compile 集成：length 40→${t.grid.length.snapped}(down) + resolution ${t.grid.resolution.snapped.width}×${t.grid.resolution.snapped.height}（吸附表真接入 compile，非死模块）` };
  });
}

// ── case: compose（Day 10 行新增：拼接 + 音轨 + srt 字幕）───────────────────
// 判据面：片长 = 分镜表总和 ±5%（ffprobe 实测）、音轨/字幕对齐抽查、lineage 完整、
// 缺件时 PUBLISH_BLOCKED 且工作区零文件。Lane B 未落地 ⇒ honest skipped；
// compose 的**门径**（缺 ffmpeg ⇒ COMPOSE_NO_FFMPEG）已在 no-ffmpeg 案真判，不重复造探针。
async function caseCompose(h, ctx) {
  const att = loadM3Attest(h);
  await h.test('取证机检：Q5 原生音轨 PASS（compose BGM 路线的取舍依据存在）', () => {
    ok(att.Q5_native_audio, 'attest 应有 Q5_native_audio 节');
    eq(att.Q5_native_audio.source, 'measured', 'Q5 应是 measured');
    match(String(att.Q5_native_audio.h3_fl2va || ''), /aac/, 'h3 音轨应记 aac（Day 0 实测）');
    return { detail: '逐镜原生 + 跨镜对齐为备选依据' };
  });
  await h.test('门径复用：compose 与抽帧共用 COMPOSE_NO_FFMPEG 门（词表出处即此二用）', () => {
    const code = V.failureCode('COMPOSE_NO_FFMPEG');
    eq(code, 'COMPOSE_NO_FFMPEG', 'compose/抽帧缺 ffmpeg 同码（词表注释写死）');
    return { detail: '门径单点，no-ffmpeg 案已验' };
  });
  // 【lead 2026-12-06 翻转】provider-video 已 real，composeVideos 是真拼接（concat demuxer + ffprobe 实测片长 ±5% 机检）。
  // 拼接/片长/缺件诚实失败真判；音轨对齐/srt 字幕/PUBLISH_BLOCKED 合规闸门需 core/skill 侧（Day 10 余下 + Day 12），留诚实 skip。
  if (!ctx.provider) {
    h.skip('compose 拼接（composeVideos 真拼接 + 片长 ±5% ffprobe 实测）', NO_IMPL);
    h.skip('compose 缺件诚实失败（不出占位成片）', NO_IMPL);
    return;
  }
  const fx = readFixtureMp4(h);
  await h.test('compose 拼接：composeVideos 真拼接 3 段 + ffprobe 实测片长 ±5% 机检', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'm3-compose-'));
    try {
      // 复制 fixture 3 份模拟三分镜（同编码参数，concat -c copy 可拼）；期望 3×1s=3000ms。
      const segs = [1, 2, 3].map((i) => { const d = path.join(tmp, `seg${i}.mp4`); fs.copyFileSync(fx.abs, d); return d; });
      const pReal = createVideoProvider({ baseUrl: 'http://127.0.0.1:8188', ffmpeg: { path: 'ffmpeg' } });
      const outPath = path.join(tmp, 'out.mp4');
      const r = await pReal.composeVideos({ videoPaths: segs, expectedDurationMs: 3000, outPath }, { log: () => {} });
      eq(r.ok, true, '拼接 3 段应成功');
      eq(r.segments, 3, '应拼 3 段');
      ok(Number.isFinite(r.durationMs) && r.durationMs > 0, `ffprobe 应实测出正片长，实得 ${r.durationMs}`);
      eq(r.withinTolerance, true, `片长应在 ±5% 内（期望 3000ms，实测 ${Math.round(r.durationMs)}ms）`);
      ok(fs.existsSync(outPath) && fs.statSync(outPath).size > 0, '成片应真实落盘且非空（不拿占位冒充）');
      return { detail: `拼接 3 段 + ffprobe 实测 ${Math.round(r.durationMs)}ms（期望 3000ms，偏差 ${((Math.abs(r.durationMs - 3000) / 3000) * 100).toFixed(1)}% 在 ±5% 内）+ 成片真实落盘` };
    } finally { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} }
  });
  await h.test('compose 缺件诚实失败：任一分镜不存在 ⇒ 不出占位成片', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'm3-compose-miss-'));
    try {
      const segs = [1].map((i) => { const d = path.join(tmp, `seg${i}.mp4`); fs.copyFileSync(fx.abs, d); return d; });
      const pReal = createVideoProvider({ baseUrl: 'http://127.0.0.1:8188', ffmpeg: { path: 'ffmpeg' } });
      const r = await pReal.composeVideos({ videoPaths: [...segs, path.join(tmp, 'missing.mp4')], outPath: path.join(tmp, 'o.mp4') }, { log: () => {} });
      eq(r.ok, false, '缺件应诚实失败（不造占位段冒充）');
      ok(!fs.existsSync(path.join(tmp, 'o.mp4')), '缺件时成片不应落盘（工作区零文件）');
      match(String(r.note || ''), /缺件/, '报错应点名缺件');
      return { detail: '缺件 ⇒ 诚实失败 + 零成片（§3.10 不拿占位冒充）' };
    } finally { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} }
  });
  await h.test('compose 音轨保留：concat -c copy 后成片带原生 aac 音轨 + 3 段时长对齐（Day 10 余下·离线可做面）', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'm3-compose-aud-'));
    try {
      // fixture 带 1.0s aac 音轨（Day 0 Q5：h3 fl2va 原生音轨）；3 段拼接 ⇒ 音轨应 ≈3s（concat -c copy 保字节不丢流）。
      const segs = [1, 2, 3].map((i) => { const d = path.join(tmp, `seg${i}.mp4`); fs.copyFileSync(fx.abs, d); return d; });
      const pReal = createVideoProvider({ baseUrl: 'http://127.0.0.1:8188', ffmpeg: { path: 'ffmpeg' } });
      const outPath = path.join(tmp, 'out-aud.mp4');
      const r = await pReal.composeVideos({ videoPaths: segs, expectedDurationMs: 3000, outPath }, { log: () => {} });
      eq(r.ok, true, '带音轨 3 段拼接应成功');
      ok(fs.existsSync(outPath), '成片应落盘');
      // ffprobe 实测成片音轨流：codec 应 aac、时长应 ≈3×1.0s（±15% 容 concat 边界帧）。
      const info = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=codec_name,duration', '-of', 'json', outPath], { encoding: 'utf8', timeout: 15000 }));
      const a0 = (info.streams || [])[0];
      ok(a0, '成片应保留音轨流（concat -c copy 不丢流；fl2va 原生音轨逐镜保留）');
      eq(a0.codec_name, 'aac', '音轨 codec 应 aac（Day 0 Q5 实测 h3 fl2va 原生音轨）');
      const adur = Number(a0.duration);
      ok(Number.isFinite(adur) && adur > 2.4 && adur < 3.6, `3 段音轨时长应 ≈3s（实测 ${adur}s；±15% 容 concat 边界）`);
      return { detail: `成片带 aac 音轨 ${adur}s（3×1.0s 拼接，concat -c copy 保流；Day 10 音轨保留离线可做面已真判）` };
    } finally { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} }
  });
  await h.test('compose 没配 ffmpeg ⇒ COMPOSE_NO_FFMPEG（与抽帧/门径同码）', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'm3-compose-noff-'));
    try {
      const segs = [1].map((i) => { const d = path.join(tmp, `seg${i}.mp4`); fs.copyFileSync(fx.abs, d); return d; });
      const pNoFf = createVideoProvider({ baseUrl: 'http://127.0.0.1:8188' }); // 没配 ffmpeg 路径
      const r = await pNoFf.composeVideos({ videoPaths: segs, outPath: path.join(tmp, 'o.mp4') }, { log: () => {} });
      eq(r.ok, false, '没配 ffmpeg ⇒ compose 不判 ok');
      eq(r.code, 'COMPOSE_NO_FFMPEG', '没配 ffmpeg 应归因 COMPOSE_NO_FFMPEG（与抽帧/门径同码）');
      ok(!fs.existsSync(path.join(tmp, 'o.mp4')), '没配 ffmpeg 时成片不应落盘');
      return { detail: '没配 ffmpeg ⇒ COMPOSE_NO_FFMPEG + 零成片（门径单点）' };
    } finally { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} }
  });
  // 【lead 2026-12-06 Day 10 srt 字幕】provider 新增 muxSubtitle（srt→mov_text 字幕流，Day 0 Q4 srt_mux 同形态）。
  // 离线真判 mux 机制（fixture + 真 srt）；"时间轴来自实测"的逐镜对齐归 mv --live（活体多镜成片）。
  await h.test('compose srt mux：muxSubtitle 真挂 mov_text 字幕流（ffprobe 实测，不拿 exit 0 冒充）', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'm3-srt-'));
    try {
      const srt = path.join(tmp, 'sub.srt');
      fs.writeFileSync(srt, '1\n00:00:00,000 --> 00:00:01,000\nA red fox walks at dawn\n', 'utf8');
      const pReal = createVideoProvider({ baseUrl: 'http://127.0.0.1:8188', ffmpeg: { path: 'ffmpeg' } });
      const out = path.join(tmp, 'out.mp4');
      const r = await pReal.muxSubtitle({ videoPath: fx.abs, srtPath: srt, outPath: out }, { log: () => {} });
      eq(r.ok, true, 'srt mux 应成功');
      eq(r.subtitleCodec, 'mov_text', '成片应挂 mov_text 字幕流（Day 0 Q4 srt_mux 同形态）');
      ok(fs.existsSync(out) && fs.statSync(out).size > 0, '成片应真实落盘且非空');
      return { detail: `muxSubtitle 真挂 ${r.subtitleCodec} 字幕流（fixture 1s + 真 srt；ffprobe 实测流存在）` };
    } finally { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} }
  });
  await h.test('compose srt 缺件诚实失败：srt 不存在 ⇒ 不造空字幕冒充', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'm3-srt-miss-'));
    try {
      const pReal = createVideoProvider({ baseUrl: 'http://127.0.0.1:8188', ffmpeg: { path: 'ffmpeg' } });
      const r = await pReal.muxSubtitle({ videoPath: fx.abs, srtPath: path.join(tmp, 'nope.srt'), outPath: path.join(tmp, 'o.mp4') }, { log: () => {} });
      eq(r.ok, false, 'srt 缺件应诚实失败');
      match(String(r.note || ''), /缺件/, '报错应点名缺件');
      ok(!fs.existsSync(path.join(tmp, 'o.mp4')), '缺件时成片不应落盘（工作区零文件）');
      return { detail: 'srt 缺件 ⇒ 诚实失败 + 零成片（§3.10 不拿空字幕/占位冒充）' };
    } finally { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} }
  });
  await h.test('compose srt 没配 ffmpeg ⇒ COMPOSE_NO_FFMPEG（与拼接/抽帧同码）', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'm3-srt-noff-'));
    try {
      const srt = path.join(tmp, 'sub.srt'); fs.writeFileSync(srt, '1\n00:00:00,000 --> 00:00:01,000\nx\n', 'utf8');
      const pNoFf = createVideoProvider({ baseUrl: 'http://127.0.0.1:8188' }); // 没配 ffmpeg
      const r = await pNoFf.muxSubtitle({ videoPath: fx.abs, srtPath: srt, outPath: path.join(tmp, 'o.mp4') }, { log: () => {} });
      eq(r.ok, false, '没配 ffmpeg ⇒ mux 不判 ok');
      eq(r.code, 'COMPOSE_NO_FFMPEG', '没配 ffmpeg 应归因 COMPOSE_NO_FFMPEG（门径单点）');
      ok(!fs.existsSync(path.join(tmp, 'o.mp4')), '没配 ffmpeg 时成片不应落盘');
      return { detail: '没配 ffmpeg ⇒ COMPOSE_NO_FFMPEG + 零成片（门径单点，同拼接/抽帧）' };
    } finally { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} }
  });
  // 【lead 2026-12-06 Day 10 srt 时间轴】"时间轴来自实测"：srt cue 边界=ffprobe 实测各段时长的累积（不手写死数字）。
  // 离线用 fixture 拼 3 段真测时间轴 + muxSubtitle 真挂 ⇒ 验证时间轴与成片对齐（零 GPU；mv --live 的真实镜头版同理）。
  await h.test('compose srt 时间轴：ffprobe 实测段时长构 srt（累积边界）+ muxSubtitle 真挂 + 时间轴与成片对齐', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'm3-srt-tl-'));
    try {
      const durOf = (p) => Number(JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'json', p], { encoding: 'utf8', timeout: 15000 })).format.duration);
      const segs = [1, 2, 3].map((i) => { const d = path.join(tmp, `seg${i}.mp4`); fs.copyFileSync(fx.abs, d); return d; });
      const segDurs = segs.map(durOf); // 各段 ~1s（ffprobe 实测，非写死）
      // srt 构建：cue 边界=实测时长累积（时间轴来自实测）。
      const fmt = (s) => { const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = Math.floor(s % 60), ms = Math.round((s % 1) * 1000); return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')},${String(ms).padStart(3, '0')}`; };
      let acc = 0; const cues = [];
      segDurs.forEach((d, i) => { const start = acc; acc += d; cues.push(`${i + 1}\n${fmt(start)} --> ${fmt(acc)}\n第 ${i + 1} 镜（时间轴=实测累积）\n`); });
      eq(cues.length, 3, 'srt 应 3 cue（每镜一条，边界=实测时长累积）');
      const srt = path.join(tmp, 'sub.srt'); fs.writeFileSync(srt, cues.join('\n'), 'utf8');
      const pReal = createVideoProvider({ baseUrl: 'http://127.0.0.1:8188', ffmpeg: { path: 'ffmpeg' } });
      const composed = path.join(tmp, 'composed.mp4');
      const cr = await pReal.composeVideos({ videoPaths: segs, outPath: composed }, { log: () => {} });
      eq(cr.ok, true, '3 段拼接应成功');
      const withSubs = path.join(tmp, 'with-subs.mp4');
      const mr = await pReal.muxSubtitle({ videoPath: composed, srtPath: srt, outPath: withSubs }, { log: () => {} });
      eq(mr.ok, true, 'srt mux 应成功');
      eq(mr.subtitleCodec, 'mov_text', '成片应挂 mov_text 字幕流');
      // 时间轴对齐抽查：srt 总时长（实测累积）应 ≈ 成片实测时长（时间轴来自实测 ⇒ 与实际对齐）。
      const composedDur = durOf(composed);
      ok(Math.abs(acc - composedDur) < 0.3, `srt 时间轴总长 ${acc.toFixed(2)}s 应与成片实测 ${composedDur.toFixed(2)}s 对齐（时间轴来自实测）`);
      return { detail: `3 cue 时间轴=${segDurs.map((d) => d.toFixed(2)).join('/')}s（ffprobe 实测累积）→ srt 总长 ${acc.toFixed(2)}s ≈ 成片 ${composedDur.toFixed(2)}s + mov_text 真挂（零 GPU 离线真判）` };
    } finally { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} }
  });
  h.skip('compose 跨镜音轨对齐抽查（真镜头版）', 'srt mux 机制 + 时间轴实测对齐已离线真判（fixture 3 段）；跨镜音轨对齐抽查的真镜头版归 mv --live（活体多镜真成片，已 round 14 真判 3 处 aac）—— 不拿接口存在冒充。视频 PUBLISH_BLOCKED 已由独立案 --case video-publish-gate 离线真判（core 真 assembleAssetManifest 视频 kind manifest 过通用闸门零 blocker + 三种缺件对应 blocker）。');
}

// ── case: contract（G2 门禁 · Day 2–3 行 · lead 2026-12-06 追加）────────────
// 判据面：① compile 纯翻译零出网（provider 面，未落地⇒skipped）；② /object_info 校验（在线
// GET 只读 :8188，不可达诚实 skipped——判据不起服务）；③ 未声明 providerParams 键 ⇒ BAD_SPEC
// （normalizeSpec 唯一闸，m2 同口径）；④ 三重锁 RECIPE_DRIFT：recipeSha16/comfyCommit/
// customNodeVersions 任一不符 ⇒ RECIPE_DRIFT，nextAction 区分"图漂移"与"节点版本漂移"
// （不另立新码）；⑤ h3/ltx 全核心节点 ⇒ customNodeVersions 如实记 {}（不记 null 冒充）。
// 三重锁手法（m1 recipe-drift 案同纪律）：不手搓第二套锁——用被测侧自己的 assertRecipeLock
// （comfyui/recipe.mjs，视频配方同形复用），判据侧 requireLockHold() 把"漂移必被拦"编码成
// throwsCode 反证（M3 变异副本纪律：改字节/换 commit ⇒ 必抛 RECIPE_DRIFT），正例证锁不空转。

/** 锁判定包抛：assertRecipeLock 的契约是回判定位（{ok,lock,nextAction}）不是抛；provider 真用锁
 *  时漂移 ⇒ RECIPE_DRIFT。判据侧同语义包装，好让 throwsCode 做变异反证（不造第二套锁权威）。 */
function requireLockHold(recipe, observed) {
  const r = lockGate(recipe, observed);
  if (!r.ok) {
    const e = new Error(`RECIPE_DRIFT: ${r.lock} — ${r.nextAction}`);
    e.code = 'RECIPE_DRIFT';
    e.lock = r.lock;
    e.nextAction = r.nextAction;
    throw e;
  }
  return r;
}

/** 在线只读探测 /object_info（回环 GET，判据不起服务；不可达⇒null，调用方诚实 skipped）。 */
async function probeObjectInfo() {
  try {
    const res = await fetch('http://127.0.0.1:8188/object_info', { signal: AbortSignal.timeout(4000) });
    if (!res.ok) return { ok: false, why: `http_${res.status}` };
    return { ok: true, info: await res.json() };
  } catch (e) {
    // fetch 失败的真相在 cause（ECONNREFUSED/ETIMEDOUT…）；外层只包一层 TypeError，不剥cause＝归因失真
    return { ok: false, why: (e && e.cause && (e.cause.code || e.cause.message)) || (e && (e.code || e.name)) || 'unreachable' };
  }
}

// ── Day 4 活体对账 helper（--live 显式门；判据不起服务，只对已起的 :8188 说话）──────
// fetch-based 真 ctx.http：provider 契约要求 ctx.http 是函数且带 .download（guard 分流用）。
// download 落盘到 tempDir 供 ffprobe 实测产物字节（artifacts 返回的 path 指向它）；不碰任何假计数器。
function makeLiveHttp(baseUrl, tempDir) {
  const abs = (u) => (/^https?:\/\//i.test(String(u)) ? String(u) : baseUrl + String(u));
  const http = async (args) => {
    const t0 = Date.now();
    const res = await fetch(abs(args.url), {
      method: args.method || 'GET',
      headers: args.headers,
      body: args.bodyJson != null ? (typeof args.bodyJson === 'string' ? args.bodyJson : JSON.stringify(args.bodyJson)) : undefined,
      signal: AbortSignal.timeout(args.timeoutMs || 30000),
    });
    const ct = res.headers.get('content-type') || '';
    let json = null; let bytes = null;
    if (ct.includes('json')) { try { json = await res.json(); } catch { json = null; } }
    else { bytes = new Uint8Array(await res.arrayBuffer()); }
    return { id: `live-${t0}`, ok: res.ok, status: res.status, headers: Object.fromEntries(res.headers), json, bytes, timing: { ms: Date.now() - t0 } };
  };
  http.download = async (args) => {
    const res = await fetch(abs(args.url), { signal: AbortSignal.timeout(args.timeoutMs || 90000) });
    const bytes = new Uint8Array(await res.arrayBuffer());
    const fp = path.join(tempDir, `live-dl-${Date.now()}.mp4`);
    fs.writeFileSync(fp, bytes);
    return { id: `live-dl-${Date.now()}`, ok: res.ok, status: res.status, bytes, path: fp };
  };
  return http;
}

async function probeLiveEndpoint() {
  try {
    const res = await fetch('http://127.0.0.1:8188/system_stats', { signal: AbortSignal.timeout(4000) });
    if (!res.ok) return { ok: false, why: `http_${res.status}` };
    return { ok: true };
  } catch (e) {
    // fetch 失败的真相在 cause（ECONNREFUSED/ETIMEDOUT…）；不剥 cause＝归因失真（probeObjectInfo 同纪律）
    return { ok: false, why: (e && e.cause && (e.cause.code || e.cause.message)) || (e && (e.code || e.name)) || 'unreachable' };
  }
}

async function caseContract(h, ctx, argv) {
  const att = loadM3Attest(h);
  await h.test('词表机检：RECIPE_DRIFT ∈ FAILURE_CODES（判据不许自己造码）', () => {
    eq(V.failureCode('RECIPE_DRIFT'), 'RECIPE_DRIFT', 'RECIPE_DRIFT 应在唯一词表之家');
    return { detail: '三重锁的归因码在词表里（23 码版），不另立新码' };
  });
  await h.test('配方注册表事实：videoRecipeFor 解析 h3/ltx 两配方，锁位 sha16 两次取值确定', () => {
    eq(listVideoRecipes().length, 5, '视频配方应恰为五条：h3 t2v / h3 i2v（m6 2026-12-08 attest）/ h3 r2v（m7 2026-12-09 attest）/ ltx t2v / ltx i2v（m4 2026-12-08 attest）');
    const h3 = videoRecipeFor({ engine: 'h3' });
    const ltx = videoRecipeFor({ engine: 'ltx' });
    eq(h3.id, 'minimax.h3.fl2va.t2v', 'h3 配方 id');
    eq(ltx.id, 'ltx25.distilled.nvfp4.t2v', 'ltx 配方 id');
    const b1 = videoRecipeBits(h3);
    const b2 = videoRecipeBits(h3);
    eq(b2.sha16, b1.sha16, '同配方两次取锁位 sha16 必须一致（漂移检测的前提）');
    ok(/^[0-9a-f]{16}$/.test(b1.sha16), `sha16 形状应是 16 hex，实得 ${b1.sha16}`);
    return { detail: `h3=${b1.sha16} ltx=${videoRecipeBits(ltx).sha16}（均确定）` };
  });
  await h.test('i2v（m4）：refs↔配方两头显式判 + refImage 落 IMG.image + 权重身份对账', () => {
    const refId = 'sha256:6b4a1d9740c2b6fcbb09bc6ed3ad565d4a295a6b7ae9849f6c01e73e055db940';
    const fake = { runId: 'mr-acc-i2v', sessionId: 'ses-acc' };
    const icspec = { kind: 'video', prompt: 'i2v probe', providerParams: { recipeId: 'ltx25.distilled.nvfp4.i2v', length: 121 }, refAssets: [{ assetId: refId, role: 'img2img' }] };
    const t = ctx.provider.compile(icspec, { ...fake, modelSelection: SEL_LTX });
    eq(t.mode, 'i2v', 'mode 应是 i2v');
    eq(t.body.prompt.IMG.inputs.image, t.refImageName, 'refImage 绑定应落 IMG.image（与上传同名）');
    ok(/^dsh_i2v_/.test(t.refImageName), `上传名应有确定性前缀，实得 ${t.refImageName}`);
    // 2026-12-09 修后口径：t2v 拒 refs 的判据改为**显式钉 t2v recipeId**＋refs（engine-only＋refs
    // 会按参考图自动选同引擎 i2v 配方，不再落 t2v 被拒）。
    let g1 = null; try { ctx.provider.compile({ kind: 'video', prompt: 'x', providerParams: { recipeId: 'ltx25.distilled.nvfp4.t2v', length: 121 }, refAssets: [{ assetId: refId }] }, fake); } catch (e) { g1 = e.code; }
    eq(g1, 'BAD_SPEC', 't2v 配方（显式 recipeId）+ refs 应拒（不静默换图）');
    const tAuto = ctx.provider.compile({ kind: 'video', prompt: 'x', providerParams: { engine: 'ltx', length: 121 }, refAssets: [{ assetId: refId }] }, { ...fake, modelSelection: { model: 'ltx-2.5-22b-distilled-nvfp4', modelSha: 'sha256:4b94231e734c1950f8f6826cb8bd8715d94be5b3e04f8256ee060c5bc3886c30' } });
    eq(tAuto.mode, 'i2v', 'engine-only＋refs 应自动选同引擎 i2v 配方（2026-12-09 修复）');
    eq(tAuto.recipe.id, 'ltx25.distilled.nvfp4.i2v', '自动选中的应是 ltx i2v 配方');
    let g2 = null; try { ctx.provider.compile({ kind: 'video', prompt: 'x', providerParams: { recipeId: 'ltx25.distilled.nvfp4.i2v', length: 121 } }, fake); } catch (e) { g2 = e.code; }
    eq(g2, 'BAD_SPEC', 'i2v 配方无 refs 应拒（不静默降档）');
    const tSel = ctx.provider.compile({ ...icspec, providerParams: { recipeId: 'ltx25.distilled.nvfp4.i2v', length: 121, model: 'ltx-2.5-22b-distilled-nvfp4' } }, { ...fake, modelSelection: { model: 'ltx-2.5-22b-distilled-nvfp4', modelSha: 'sha256:4b94231e734c1950f8f6826cb8bd8715d94be5b3e04f8256ee060c5bc3886c30' } });
    eq(tSel.modelSha, 'sha256:4b94231e734c1950f8f6826cb8bd8715d94be5b3e04f8256ee060c5bc3886c30', '工具线选定模型 sha 应进血缘');
    return { detail: `i2v sha16=${videoRecipeBits(videoRecipeFor({ id: 'ltx25.distilled.nvfp4.i2v' })).sha16}` };
  });
  await h.test('selectProvider 多能力选能力：recipeId/engine 点名 ⇒ 取对应能力，不默认抓第一个（票面锚点对）', () => {
    const deps = { providers: new Map([['video-gen', ctx.provider]]) };
    const byRecipe = selectProvider(deps, { kind: 'video', providerParams: { recipeId: 'ltx25.distilled.nvfp4.i2v', length: 121 } });
    eq(byRecipe.capability.model, 'ltx-2.5-22b-distilled-nvfp4', 'i2v recipeId 应选到 ltx 能力');
    const byEngine = selectProvider(deps, { kind: 'video', providerParams: { engine: 'h3', length: 39 } });
    eq(byEngine.capability.engine, 'h3', 'engine=h3 点名应选 h3 能力');
    eq(byEngine.capability.defaults.length, 39, 'h3 capability defaults 同源（defaultLength 39）');
    eq(byRecipe.capability.recipeDefaults['ltx25.distilled.nvfp4.i2v'].length, 121, 'ltx capability recipeDefaults i2v 同源 121');
    eq(byRecipe.capability.recipeDefaults['ltx25.distilled.nvfp4.i2v'].seed, 294716358, 'i2v seed 与模板图同源（m4 实证 294716358）');
    ok('seed' in byEngine.capability.defaults, 'defaults 含 seed 位（图读同源；未观测报 null 不报缺键）');
    const noHint = selectProvider(deps, { kind: 'video', providerParams: { length: 39 } });
    ok(noHint.capability && noHint.capability.kind === 'video', '无点名 ⇒ 回落到第一能力（兼容旧行为）');
    throwsCode(() => selectProvider(deps, { kind: 'video', providerParams: { recipeId: 'no.such.recipe', length: 39 } }), 'BAD_SPEC');
    return { detail: 'h3/ltx 双链按 recipes/engine 显式选；未覆盖 recipeId 响亮拒' };
  });
  await h.test('length 留空 ⇒ 回落配方 defaultLength（attest 档，2026-12-08 裁决），grid 记回落旗', () => {
    const ref = { assetId: 'sha256:6b4a1d9740c2b6fcbb09bc6ed3ad565d4a295a6b7ae9849f6c01e73e055db940' };
    const t = ctx.provider.compile({ kind: 'video', prompt: 'x', providerParams: { recipeId: 'ltx25.distilled.nvfp4.i2v' }, refAssets: [ref] }, { runId: 'mr-dflt', sessionId: 'ses-dflt', modelSelection: SEL_LTX });
    eq(t.grid.lengthDefaulted?.frames, 121, '留空应回落 i2v attest 档 121 帧');
    const t2 = ctx.provider.compile({ kind: 'video', prompt: 'fox', providerParams: { engine: 'ltx', length: 49 } }, { runId: 'mr-dflt2', sessionId: 's', modelSelection: SEL_LTX });
    eq(t2.grid.lengthDefaulted, null, '显式给 length 不应带回落旗');
    return { detail: '留空=attest 档默认；显式=不带旗；票面预算仍是安全阀' };
  });
  await h.test('溯源纪律：两配方锁位 comfyCommit 与 Day 0 attest（comfy.commit）一致', () => {
    ok(att.comfy && att.comfy.commit, 'attest 应有 comfy.commit（配方锁的锚点）');
    for (const eng of ['h3', 'ltx']) {
      const bits = videoRecipeBits(videoRecipeFor({ engine: eng }));
      eq(bits.comfyCommit, att.comfy.commit, `${eng} 配方 comfyCommit 应与 attest 一致（不许漂移登记）`);
    }
    return { detail: `comfyCommit=${String(att.comfy.commit).slice(0, 7)}…（两配方同源）` };
  });
  await h.test('h3/ltx 全核心节点 ⇒ customNodeVersions 如实记空对象 {}（不记 null 冒充）', () => {
    for (const eng of ['h3', 'ltx']) {
      const rec = videoRecipeFor({ engine: eng });
      const bits = videoRecipeBits(rec);
      ok(bits.customNodeVersions !== null && bits.customNodeVersions !== undefined,
        `${eng} customNodeVersions 不许是 null（"没查"与"查了为空"是两回事，null 冒充＝说谎）`);
      deepEq(bits.customNodeVersions, {}, `${eng} 全核心节点 ⇒ 自定义节点版本集合应如实记空对象`);
      deepEq(rec.requires.nodes.custom, [], `${eng} 自定义节点清单应为空（2026-12-06 源码核实的事实）`);
    }
    return { detail: '两配方 customNodeVersions={} 且 nodes.custom=[]（事实，不是没查）' };
  });
  await h.test('未声明 providerParams 键 ⇒ BAD_SPEC（不静默丢）；声明键放行', () => {
    const declared = Object.keys(H3_ARG_BINDINGS);
    ok(declared.length >= 10, `h3 声明面应有十余键（实得 ${declared.length}）`);
    const base = { kind: 'video', prompt: 'a drone shot over a neon city at night', providerParams: { length: 39, steps: 4 } };
    const good = normalizeSpec(base, { declaredParams: declared });
    eq(good.providerParams.length, 39, '声明键（length）应原样透传');
    eq(good.providerParams.steps, 4, '声明键（steps）应原样透传');
    const threw = throwsCode(
      () => normalizeSpec({ ...base, providerParams: { length: 39, bogusKnob: 1 } }, { declaredParams: declared }),
      'BAD_SPEC', '未声明键必须 BAD_SPEC（逃生舱只在显式声明的键内接受）');
    match(threw.message, /bogusKnob/, '报错必须点名未声明的键（查得到才好改）');
    return { detail: `declared=${declared.length} 键；bogusKnob ⇒ BAD_SPEC 且被点名` };
  });
  await h.test('三重锁：锁位一致 ⇒ 成立（漂移检测的前提，正例证锁不空转）', () => {
    const rec = videoRecipeFor({ engine: 'h3' });
    const bits = videoRecipeBits(rec);
    const r = requireLockHold(rec, { recipeSha16: bits.sha16, comfyCommit: bits.comfyCommit, customNodeVersions: bits.customNodeVersions });
    eq(r.ok, true, '锁位一致应成立');
    return { detail: '三重锁一致（template/structure/graph/comfyCommit/customNodeVersions 全对齐）' };
  });
  await h.test('图漂移：配方图字节不符 ⇒ RECIPE_DRIFT 且 nextAction 说"图漂移"（不另立码）', () => {
    const rec = videoRecipeFor({ engine: 'h3' });
    const bits = videoRecipeBits(rec);
    const threw = throwsCode(
      () => requireLockHold(rec, { recipeSha16: 'deadbeefdeadbeef', comfyCommit: bits.comfyCommit, customNodeVersions: bits.customNodeVersions }),
      'RECIPE_DRIFT', '图字节漂移必须归因 RECIPE_DRIFT');
    eq(threw.lock, 'graph', '漂移源应定位 graph（recipeSha16 不符）');
    match(threw.nextAction, /图漂移/, 'nextAction 必须区分出"图漂移"');
    return { detail: `lock=${threw.lock}；nextAction="${String(threw.nextAction).slice(0, 26)}…"` };
  });
  await h.test('节点版本漂移：观测引擎 commit 不符 ⇒ RECIPE_DRIFT 且 nextAction 说"节点版本漂移"', () => {
    const rec = videoRecipeFor({ engine: 'h3' });
    const bits = videoRecipeBits(rec);
    const threw = throwsCode(
      () => requireLockHold(rec, { recipeSha16: bits.sha16, comfyCommit: 'f'.repeat(40), customNodeVersions: bits.customNodeVersions }),
      'RECIPE_DRIFT', '引擎 commit 漂移必须归因 RECIPE_DRIFT');
    eq(threw.lock, 'comfyCommit', '漂移源应定位 comfyCommit');
    match(threw.nextAction, /节点版本漂移/, 'nextAction 必须区分出"节点版本漂移"（引擎侧）');
    return { detail: `lock=${threw.lock}；nextAction="${String(threw.nextAction).slice(0, 26)}…"` };
  });
  // ② /object_info 校验：在线 GET 只读（回环），不可达诚实 skipped——判据不起服务（m2 t2m 同纪律）。
  const oi = await probeObjectInfo();
  if (!oi.ok) {
    h.skip('contract /object_info 校验（两配方 requires.nodes.core 全在引擎里）',
      `skipped(needs-comfyui-endpoint)：:8188/object_info 不可达（${oi.why}）——判据不起服务，等真机或离线回放入口`);
  } else {
    await h.test('contract /object_info 校验：两配方 requires.nodes.core 全在现取引擎 schema 里', () => {
      const classes = new Set(Object.keys(oi.info || {}));
      ok(classes.size > 0, '/object_info 应返回非空节点清单');
      for (const eng of ['h3', 'ltx']) {
        const rec = videoRecipeFor({ engine: eng });
        const miss = rec.requires.nodes.core.filter((c) => !classes.has(c));
        eq(miss.length, 0, `${rec.id} 的核心节点不在 /object_info：${miss.join(', ')}`);
        h.fact(`${eng}CoreNodes`, `${rec.requires.nodes.core.length} 个全命中`);
      }
      return { detail: `h3+ltx 核心节点全在（引擎 classes=${classes.size}）——compile 产物的 schema 校验前提成立` };
    });
  }
  // ① compile 纯翻译零出网 + compile 产物结构 + 浮点保真 + LTX prompt 回归（provider 面，impl=real 真判）。
  // 【lead 2026-12-06 翻转】provider-video 已 real，compile 是纯翻译（不接收 ctx、零出网），可对着假 http 计数器真判。
  if (!ctx.impl) {
    h.skip('contract compile 纯翻译零出网（假 ctx 记请求数 == 0）', NO_IMPL);
    h.skip('contract compile 产物结构 + 浮点保真', NO_IMPL);
    return;
  }
  await h.test('contract compile 纯翻译零出网：假 http 计数器 == 0 + 产物结构齐全', () => {
    let req = 0;
    const fakeCtx = { http: { async request() { req++; throw new Error('no-net'); } }, log: () => {}, modelSelection: SEL_H3 };
    const out = ctx.provider.compile({ kind: 'video', prompt: 'a drone shot over a neon city', providerParams: { engine: 'h3', length: 39 } }, fakeCtx);
    eq(req, 0, 'compile 是纯翻译，假 http 计数器必须 == 0（出网唯一口在 submit，不在 compile）');
    ok(out.body && out.body.prompt, 'compile 产物应有 body.prompt（API-format 图）');
    ok(/^[0-9a-f]{16}$/.test(out.submittedSha16 || ''), `submittedSha16 应是 16 hex 模板锁，实得 ${out.submittedSha16}`);
    ok(out.graphStructureSha16, '应有 graphStructureSha16（结构锁指纹，供 submit 验"派生自模板"）');
    eq(out.recipe.id, 'minimax.h3.fl2va.t2v', 'h3 compile 应解析到 h3 配方');
    eq(out.submittedSha16, out.recipe.sha16, 'submittedSha16 应== recipe.sha16（模板字节锁，不漂）');
    return { detail: `compile 零出网（req=${req}）；模板锁 ${out.submittedSha16}；结构锁 ${String(out.graphStructureSha16).slice(0, 12)}…` };
  });
  await h.test('contract compile 浮点保真：attest 的 1.0/24.0 字面量不被 JSON.stringify 压成 1/24', () => {
    const fakeCtx = { http: { async request() { throw new Error('no-net'); } }, log: () => {}, modelSelection: SEL_H3 };
    // fps:24（整数，== H3_FLOAT_LITERALS.fps '24.0' 数值）⇒ bodyText 应保 24.0；denoise:1 ⇒ 保 1.0。
    const out = ctx.provider.compile({ kind: 'video', prompt: 't', providerParams: { engine: 'h3', fps: 24, denoise: 1, length: 39 } }, fakeCtx);
    ok(out.bodyText.includes('24.0'), `bodyText 应保 fps 的 attest 字面量 24.0（H3_FLOAT_LITERALS.fps=${H3_FLOAT_LITERALS.fps}），实得含裸 24？${!out.bodyText.includes('24.0')}`);
    ok(out.bodyText.includes('1.0'), 'bodyText 应保 denoise 的 attest 字面量 1.0（不被压成 1）');
    // 真改档位（fps:30 ≠ 24.0）⇒ 按给定值 30（不强行套 24.0）。
    const out2 = ctx.provider.compile({ kind: 'video', prompt: 't', providerParams: { engine: 'h3', fps: 30, length: 39 } }, fakeCtx);
    ok(/"fps"\s*:\s*30/.test(out2.bodyText) || out2.bodyText.includes(':30'), 'fps:30（真改档）应按给定值 30 写入');
    return { detail: '浮点字面量保真：24.0/1.0 原样；真改档 30 不套模板值（配方锁字节一致性前提）' };
  });
  await h.test('contract compile LTX prompt 落 text 键：bindingTarget 解析 nodeId.inputKey（回归锁）', () => {
    const fakeCtx = { http: { async request() { throw new Error('no-net'); } }, log: () => {}, modelSelection: SEL_LTX };
    // LTX 图 prompt 键是 'text'（CLIPTextEncode，节点 5），不是 'prompt'。旧 findInputNode(graph,'prompt') 找不到 ⇒ BAD_SPEC 误杀。
    // 修复：prompt/negative 优先走 ARG_BINDINGS（'5.text'），bindingTarget 解析 nodeId.inputKey。
    const out = ctx.provider.compile({ kind: 'video', prompt: 'LTXPROMPT', providerParams: { engine: 'ltx', length: 97 } }, fakeCtx);
    eq(out.body.prompt['5']?.inputs?.text, 'LTXPROMPT', 'LTX prompt 应落节点 5 的 text 键（CLIPTextEncode.text）');
    eq(out.submittedSha16, out.recipe.sha16, 'LTX submittedSha16 应== recipe.sha16（模板锁不漂）');
    return { detail: 'LTX prompt 落 text 键（bindingTarget 修复回归锁；H3 prompt 落 prompt 键同理不回归）' };
  });
  // ④ Day 4 活体对账（--live 显式门）：真机出一镜（h3 主路径单镜短视频）→ /api/jobs 观测面、产物取回、execution_cached 判据。
  //    ComfyUI 不可达诚实 skipped（判据不起服务）；不用回放冒充活体（判红，lead 2026-12-04 裁决同构）。
  //    全链只跑一次（compile→submit→poll→artifacts），各判据从记录读数，不重跑不重烧 GPU。
  if (argv && argv.live) {
    const live = await probeLiveEndpoint();
    if (!live.ok) {
      h.skip('Day 4 活体对账：真机出一镜（--live）', `skipped(needs-comfyui-endpoint)：:8188 不可达（${live.why}）——判据不起服务，等真机`);
    } else if (!ctx.impl) {
      h.skip('Day 4 活体对账：真机出一镜（--live）', NO_IMPL);
    } else {
      const tempDir = ctx.home.temp;
      fs.mkdirSync(tempDir, { recursive: true });
      // 活体 provider 须真出网新实例（bootVideo 的 noNet 实例只供 compile 零出网判）；observationOnly=false（要提交生成）。
      const liveCtx = { http: makeLiveHttp('http://127.0.0.1:8188', tempDir), readTemp: (p) => fs.readFileSync(p), log: () => {}, service: { observationOnly: false }, modelSelection: SEL_H3 };
      const liveProvider = createVideoProvider({ baseUrl: 'http://127.0.0.1:8188' });
      // Day 0 对齐配置（attest Q1：832×480/39 帧/fps24/steps4，wallMs 167410）。engine 是 compile 特选取配方器（非声明键，contract 案已证可用）。
      // seed 用 Date.now() 派生（每次 --live 都是真新生成）：固定 seed 重提会命中 ComfyUI 节点缓存
      //（2026-12-06 实测 seed=42 整图 execution_cached 全 15 节点、5ms 回放），同 seed 重提＝§3.10"重存不计为生成"。
      // 活体生成测试要的就是真烧 GPU 出一镜 ⇒ 每次新 seed 强制缓存未命中；产物时长/属性与 seed 无关，对账 Day 0 不受影响。
      const spec = { kind: 'video', prompt: 'A red fox walking across a wet cobblestone street at dawn, cinematic lighting, shallow depth of field, gentle steam rising from drains', providerParams: { engine: 'h3', length: 39, steps: 4, seed: Date.now() % 2000000000, fps: 24, width: 832, height: 480 } };
      const R = { externalId: null, finalState: null, usage: null, arts: null, err: null, failDetail: null };
      try {
        const task = liveProvider.compile(spec, liveCtx);
        const sub = await liveProvider.submit(task, liveCtx);
        R.externalId = sub && sub.externalId;
        let st = null;
        for (let i = 0; i < 200; i++) {
          st = await liveProvider.poll(R.externalId, liveCtx, {});
          if (st && (st.state === 'succeeded' || st.state === 'failed')) break;
          await new Promise((r) => setTimeout(r, 3000));
        }
        R.finalState = st ? st.state : null;
        R.usage = st ? (st.usage || null) : null;
        if (st && st.state === 'failed') R.failDetail = st.failure || null;
        if (st && st.state === 'succeeded') R.arts = await liveProvider.artifacts(R.externalId, liveCtx);
      } catch (e) { R.err = e; }
      await h.test('Day 4 活体：submit 成功（prompt_id 取得，三重锁不误杀）', () => {
        ok(!R.err, `submit 链抛错：${R.err ? String(R.err.message || R.err) : ''}${R.failDetail ? `；fail=${JSON.stringify(R.failDetail).slice(0, 200)}` : ''}`);
        ok(R.externalId, 'submit 应回 externalId（prompt_id）');
        return { detail: `prompt_id=${String(R.externalId).slice(0, 12)}…；comfyCommit 引擎侧不回 ⇒ unverified 不阻断（git 已独立核验 commit 一致）` };
      });
      await h.test('Day 4 活体：poll 达 succeeded + usage gpuMs measured / VRAM null 诚实', () => {
        ok(!R.err, `poll 抛错：${R.err ? String(R.err.message || R.err) : ''}`);
        eq(R.finalState, 'succeeded', `poll 终态应 succeeded（实得 ${R.finalState}${R.failDetail ? `；failure=${JSON.stringify(R.failDetail).slice(0, 160)}` : ''}）`);
        const u = R.usage || {};
        ok(u.gpuMs != null, 'gpuMs 应有值（ComfyUI 日志计时 measured）');
        eq(u.vramPeakMiB, null, 'VRAM 峰值 GB10 NVML 掉线 ⇒ 诚实报 null（不冒充 0）');
        ok(u.source && u.source.gpuMs === 'measured', 'gpuMs source 应标 measured');
        return { detail: `gpuMs=${u.gpuMs}(measured)；vramPeakMiB=${u.vramPeakMiB}(null 诚实)；queueWaitMs=${u.queueWaitMs}` };
      });
      await h.test('Day 4 活体：产物取回 + ffprobe 可解码 + execution_cached 不计为生成', () => {
        ok(!R.err, `artifacts 抛错：${R.err ? String(R.err.message || R.err) : ''}`);
        ok(R.arts && Array.isArray(R.arts.artifacts) && R.arts.artifacts.length > 0, '应取回至少一个视频产物');
        eq(R.arts.cacheReplay, false, '首提非缓存回放（execution_cached 不计为生成，§3.10）');
        const a = R.arts.artifacts[0];
        ok(a.bytes > 0 && /^[0-9a-f]{64}$/.test(a.sha256 || ''), '产物字节非空 + sha256 形状');
        let durNote = '';
        if (a.path && fs.existsSync(a.path)) {
          const info = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'json', a.path], { encoding: 'utf8', timeout: 15000 }));
          const dur = Number(info.format && info.format.duration);
          ok(Number.isFinite(dur) && dur > 0, 'ffprobe 应实测产物时长 >0');
          durNote = `；ffprobe 实测 ${dur}s 可解码`;
        }
        return { detail: `产物 ${a.filename}（${a.bytes}B，${a.mediaType}）${durNote}；cacheReplay=${R.arts.cacheReplay}` };
      });
      await h.test('Day 4 活体：数字与 Day 0 attest 对得上（产物属性硬对齐 + wallMs 冷/热口径）', () => {
        ok(!R.err, `对账抛错：${R.err ? String(R.err.message || R.err) : ''}`);
        const a0 = att.Q1_h3_fl2va || {};
        const u = R.usage || {};
        const notes = [];
        // ① 产物时长硬对齐 Day 0（39 帧 @24fps ⇒ 1.625s；这是生成内容的属性，冷/热跑都该一致）。
        const a = R.arts && R.arts.artifacts && R.arts.artifacts[0];
        if (a && a.path && fs.existsSync(a.path) && a0.config) {
          const info = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'json', a.path], { encoding: 'utf8', timeout: 15000 }));
          const dur = Number(info.format && info.format.duration);
          ok(Math.abs(dur - a0.config.durationS) < 0.5, `产物时长 ${dur}s 应与 Day 0 ${a0.config.durationS}s 对齐（39 帧 @24fps）`);
          notes.push(`产物时长 ${dur}s ≈ Day 0 ${a0.config.durationS}s（硬对齐）`);
        }
        // ② wallMs 冷/热口径：Day 0 是冷跑（首跑加载模型 167s）；本次模型已在 VRAM 是热跑，免磁盘加载 ⇒ 快于冷跑属预期。
        //    只断言"确为真新生成且计时来自服务端"（measured），不拿热跑硬等冷跑值（那会把正常的热跑误判成漂移）。
        if (u.gpuMs != null && a0.wallMs) {
          ok(u.gpuMs > 0 && u.source && u.source.gpuMs === 'measured', `gpuMs=${u.gpuMs} 应为正且 measured（服务端时间戳）`);
          ok(u.gpuMs < a0.wallMs * 1.5, `热跑 gpuMs ${u.gpuMs} 不应远超冷跑 Day 0 ${a0.wallMs}（共宿主竞争才可能更慢；快是模型已加载）`);
          notes.push(`wallMs ${u.gpuMs}ms(measured) ＜ 冷跑 ${a0.wallMs}ms（热跑免模型加载，口径诚实）`);
        }
        return { detail: notes.join('；') || `gpuMs=${u.gpuMs} vs Day 0 ${a0.wallMs}` };
      });
    }
  }
}

// ── case: mv（Day 10 余下 · 15s 三分镜 MV 端到端 · lead 2026-12-06）──────────
// 判据面：真生成 3 镜（h3 124 帧@24fps=5.17s/镜；124%17=5 ✓ h3 帧格；in-training-range 124–362，
// M0/M1 门绿后解锁用户决策②）→ concat 拼接 → 成片时长 ≈15.5s（分镜表总和 ±5%，ffprobe 实测）
// + 每镜原生 aac 音轨保留（跨镜对齐抽查=逐镜音轨流 3 处）+ 拼接后音轨时长对齐。
// 活体：须 :8188 在听（用户授权错峰）+ --live；不可达诚实 skipped（判据不起服务）。
// ── case: video-publish-gate（Day 10 余下·视频 PUBLISH_BLOCKED 离线真判）──────
// M0-17 已测通用 publish 闸门（kind 无关 publishBlockers + persist/publish 全链），但所用 manifest 非视频 kind。
// 此处用 core 真 assembleAssetManifest 构**视频 kind** manifest，真判：合规视频 manifest 零 blocker（可过闸）+
// 三种缺件（aiLabel/license/consent）⇒ PUBLISH_BLOCKED 类 blocker + manifest 工作区零文件（不造占位）。
// 不碰 core 全链（persist/publish 需 core 实例，M0 已测）——只真判视频 manifest 的闸门判定面。
async function caseVideoPublishGate(h, ctx) {
  const compliantVideoManifest = () => assembleAssetManifest({
    kind: 'video',
    spec: { kind: 'video', prompt: 'fox MV [day10 publish gate]', providerParams: { engine: 'h3', length: 124, fps: 24 } },
    bits: { bytes: Buffer.from('fake-video-bytes-day10'), mime: MIME_BY_KIND.video, width: 1312, height: 768, durationMs: 15500 },
    measured: { wallMs: 15500, source: 'measured' },
    compliance: { aiLabel: true, licenseUsage: 'attribution', consent: { granted: true, scope: ['store'], grantedAt: 1764752001000, revokedAt: null }, visibility: 'private' },
    truth: { stub: false },
  });
  await h.test('视频 PUBLISH_BLOCKED：合规视频 manifest 零 blocker（视频 kind 真过通用闸门，非 fake）', () => {
    eq(MIME_BY_KIND.video, 'video/mp4', 'manifest MIME 表应含 video→video/mp4');
    const man = compliantVideoManifest();
    eq(man.kind, 'video', 'assembleAssetManifest 应产 video kind');
    const blockers = publishBlockers(man);
    eq(blockers.length, 0, `合规视频 manifest 应零 blocker（实得 ${JSON.stringify(blockers)}）`);
    return { detail: '视频 kind manifest 过通用 publish 闸门零 blocker（M0-17 通用面 + 视频 kind 真判）' };
  });
  await h.test('视频 PUBLISH_BLOCKED：三种缺件 ⇒ 对应 blocker（aiLabel/license/consent）', () => {
    // aiLabel 缺
    const m1 = compliantVideoManifest(); m1.compliance.aiLabel = false;
    includes(publishBlockers(m1), 'compliance.aiLabel', '缺 aiLabel 应阻断');
    // license missing
    const m2 = compliantVideoManifest(); m2.compliance.licenseUsage = 'missing';
    includes(publishBlockers(m2), 'compliance.licenseUsage', 'license=missing 应阻断');
    // consent 缺
    const m3 = compliantVideoManifest(); delete m3.compliance.consent;
    includes(publishBlockers(m3), 'compliance.consent', '缺 consent 应阻断');
    // consent 撤回
    const m4 = compliantVideoManifest(); m4.compliance.consent.revokedAt = 1764800000000;
    includes(publishBlockers(m4), 'compliance.consent.revokedAt', 'consent 撤回应阻断');
    return { detail: '视频 manifest 三种缺件 + 撤回 ⇒ 对应 blocker（与 M0-17 同纪律，视频 kind 真判）' };
  });
  await h.test('视频 PUBLISH_BLOCKED：缺件 manifest 不落工作区文件（零文件纪律）+ 许可枚举真含 missing', () => {
    // 闸门判定面：缺件 manifest 的 blocker 非空 ⇒ 工作区不应有该资产文件（此处只验判定，不造文件）。
    const bad = compliantVideoManifest(); bad.compliance.aiLabel = false;
    ok(publishBlockers(bad).length > 0, '缺件 manifest blocker 应非空（⇒ 不落工作区）');
    // 许可枚举真含 missing（词表纪律：枚举必含 missing，M0 已写死）
    includes(LICENSE_ENUM, 'missing', 'LICENSE_ENUM 应含 missing（枚举纪律）');
    ok(LICENSE_ENUM.includes('attribution'), 'LICENSE_ENUM 应含 attribution（合规视频所用）');
    return { detail: '缺件 ⇒ blocker 非空（零文件纪律）；许可枚举真含 missing/attribution' };
  });
}

async function caseMV(h, ctx, argv) {
  const att = loadM3Attest(h);
  if (!argv || !argv.live) {
    h.skip('Day 10 余下：15s 三分镜 MV 端到端（--live）', 'skipped(needs-comfyui-endpoint)：MV 端到端须真烧 GPU 生成 3 镜，--live 才跑；判据不起服务');
    return;
  }
  const live = await probeLiveEndpoint();
  if (!live.ok) {
    h.skip('Day 10 余下：15s 三分镜 MV 端到端（--live）', `skipped(needs-comfyui-endpoint)：:8188 不可达（${live.why}）——等真机`);
    return;
  }
  if (!ctx.impl) {
    h.skip('Day 10 余下：15s 三分镜 MV 端到端（--live）', NO_IMPL);
    return;
  }
  const tempDir = ctx.home.temp;
  fs.mkdirSync(tempDir, { recursive: true });
  const liveCtx = { http: makeLiveHttp('http://127.0.0.1:8188', tempDir), readTemp: (p) => fs.readFileSync(p), log: () => {}, service: { observationOnly: false }, modelSelection: SEL_H3 };
  // ffmpeg 配置供 composeVideos（concat + ffprobe 实测片长）；本机 ffmpeg 在 PATH（B4 已验）。
  const liveProvider = createVideoProvider({ baseUrl: 'http://127.0.0.1:8188', ffmpeg: { path: 'ffmpeg' } });
  // 3 镜 MV：每镜 124 帧@24fps=5.17s（124%17=5 ✓；in-training-range）。seed 用 Date.now()+镜序派生（真新生成非缓存回放）。
  const SHOTS = 3, FRAMES = 124, FPS = 24;
  const shotDurMs = (FRAMES / FPS) * 1000; // ≈5166.7ms
  const expectedTotalMs = SHOTS * shotDurMs; // ≈15500ms
  const R = { shots: [], compose: null, err: null };
  try {
    for (let i = 0; i < SHOTS; i++) {
      const spec = { kind: 'video', prompt: `A red fox walking across a wet cobblestone street at dawn, cinematic lighting, shallow depth of field [shot ${i + 1}/${SHOTS}]`, providerParams: { engine: 'h3', length: FRAMES, steps: 4, seed: (Date.now() + i * 7919) % 2000000000, fps: FPS, width: 832, height: 480 } };
      const task = liveProvider.compile(spec, liveCtx);
      const sub = await liveProvider.submit(task, liveCtx);
      let st = null;
      for (let k = 0; k < 400; k++) { // 124 帧比 39 帧慢 ⇒ 轮询上限放宽（400×3s=20min/镜）
        st = await liveProvider.poll(sub.externalId, liveCtx, {});
        if (st && (st.state === 'succeeded' || st.state === 'failed')) break;
        await new Promise((r) => setTimeout(r, 3000));
      }
      const arts = (st && st.state === 'succeeded') ? await liveProvider.artifacts(sub.externalId, liveCtx) : null;
      R.shots.push({ i, externalId: sub && sub.externalId, state: st ? st.state : null, usage: st ? (st.usage || null) : null, arts, failDetail: st && st.state === 'failed' ? st.failure : null });
    }
    // 3 镜全有产物 ⇒ 取各镜产物路径 concat 拼接（provider 不 mkdir，outPath 目录须已存在）。
    const paths = R.shots.filter((s) => s.arts && s.arts.artifacts && s.arts.artifacts.length).map((s) => s.arts.artifacts[0].path);
    if (paths.length === SHOTS) {
      const outPath = path.join(tempDir, 'mv-15s.mp4');
      R.compose = await liveProvider.composeVideos({ videoPaths: paths, expectedDurationMs: expectedTotalMs, outPath }, { log: () => {} });
    }
  } catch (e) { R.err = e; }

  await h.test('MV 端到端：3 镜真生成全 succeeded（h3 124 帧@24fps in-training-range）', () => {
    ok(!R.err, `生成链抛错：${R.err ? String(R.err.message || R.err) : ''}`);
    const states = R.shots.map((s) => s.state);
    eq(states.filter((s) => s === 'succeeded').length, SHOTS, `3 镜应全 succeeded（实得 ${JSON.stringify(states)}${R.shots.map((s) => s.failDetail ? JSON.stringify(s.failDetail).slice(0, 120) : '').join('|')}）`);
    return { detail: `3 镜 prompt_id=${R.shots.map((s) => String(s.externalId).slice(0, 8)).join(',')}；gpuMs=${R.shots.map((s) => (s.usage ? s.usage.gpuMs : null)).join('/')}` };
  });
  await h.test('MV 端到端：每镜产物 ffprobe 可解码 + 时长 ≈5.17s + 原生 aac 音轨（跨镜对齐抽查 3 处）', () => {
    ok(!R.err, `抛错：${R.err ? String(R.err.message || R.err) : ''}`);
    const durs = []; const auds = [];
    for (const s of R.shots) {
      const a = s.arts && s.arts.artifacts && s.arts.artifacts[0];
      ok(a && a.path && fs.existsSync(a.path), `镜 ${s.i} 产物应落盘`);
      const info = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-show_entries', 'stream=codec_type,codec_name', '-of', 'json', a.path], { encoding: 'utf8', timeout: 15000 }));
      const dur = Number(info.format && info.format.duration);
      ok(Math.abs(dur - FRAMES / FPS) < 0.4, `镜 ${s.i} 时长 ${dur}s 应 ≈${(FRAMES / FPS).toFixed(2)}s（124 帧@24fps）`);
      durs.push(dur);
      // 跨镜音轨对齐抽查（逐镜 1 处，共 3 处）：每镜应带 aac 音轨（Day 0 Q5 h3 fl2va 原生）。
      const a0 = (info.streams || []).find((x) => x.codec_type === 'audio');
      ok(a0 && a0.codec_name === 'aac', `镜 ${s.i} 应带 aac 原生音轨（fl2va；跨镜对齐抽查 3 处之一）`);
      auds.push(a0 ? a0.codec_name : 'none');
    }
    return { detail: `3 镜时长 ${durs.map((d) => d.toFixed(2)).join('/')}s（各 ≈5.17s）+ 音轨 ${auds.join('/')}（逐镜 aac，对齐抽查 3 处）` };
  });
  await h.test('MV 端到端：concat 成片时长 ≈15.5s（分镜表总和 ±5%）+ 拼接后 aac 音轨时长对齐', () => {
    ok(!R.err, `拼接抛错：${R.err ? String(R.err.message || R.err) : ''}`);
    ok(R.compose && R.compose.ok, `拼接应成功（实得 ${R.compose ? JSON.stringify(R.compose).slice(0, 200) : 'null'}）`);
    ok(R.compose.withinTolerance, `成片时长应在分镜表总和 ±5% 内（期望 ${Math.round(expectedTotalMs)}ms，实测 ${Math.round(R.compose.durationMs)}ms）`);
    // 音轨保留 + 时长对齐：concat -c copy 后成片应带 aac 音轨且时长 ≈3×5.17s。
    const ainfo = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=codec_name,duration', '-of', 'json', R.compose.outPath], { encoding: 'utf8', timeout: 15000 }));
    const a0 = (ainfo.streams || [])[0];
    ok(a0 && a0.codec_name === 'aac', '成片应保留 aac 音轨（fl2va 原生，concat -c copy 不丢流）');
    const adur = Number(a0.duration);
    ok(Math.abs(adur - expectedTotalMs / 1000) < (expectedTotalMs / 1000) * 0.15, `音轨时长 ${adur}s 应 ≈${(expectedTotalMs / 1000).toFixed(1)}s（3 镜拼接，±15% 容边界）`);
    return { detail: `成片 ${Math.round(R.compose.durationMs)}ms（期望 ${Math.round(expectedTotalMs)}ms，±5% 内）+ aac 音轨 ${adur}s 对齐` };
  });
}

const RUNNERS = { contract: caseContract, shots: caseShots, frames: caseFrames, 'no-ffmpeg': caseNoFfmpeg, 'pixel-cap-snap': casePixelCapSnap, compose: caseCompose, 'video-publish-gate': caseVideoPublishGate, mv: caseMV };

async function main() {
  const argv = parseArgs(process.argv.slice(2));
  const c = argv.case;
  if (!c) return usage(`必须 --case <${CASES.join('|')}>`);
  if (!CASES.includes(c)) return usage(`未知 --case：${c}`);
  const h = createHarness({ script: 'm3_video.mjs', caseName: c, argv });
  h.fact('milestone', 'M3（Day 1 判据骨架；实现槽 provider-video 由 Lane B 施工中）');
  const kit = await bootVideo({ argv, h });   // 显式 --impl 坏路径 ⇒ 上抛（runMain exit 2）；未显式未落地 ⇒ null（诚实降级）
  const ctx = { home: makeHome(`m3-video-${c}`), argv, impl: kit ? kit.impl : null, provider: kit ? kit.provider : null };
  try {
    const extra = await RUNNERS[c](h, ctx, argv);
    return h.finish(extra || {});
  } finally {
    ctx.home.cleanup();
  }
}

const code = await runMain('m3_video.mjs', process.argv.slice(2).find((a, i, arr) => arr[i - 1] === '--case'), main, { args: process.argv.slice(2) });
process.exit(code);
