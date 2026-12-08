// P1 评审回环（plan §8 第 7 步"重跑必须保真" + §17.2 曝光/动词落账 + 日重跑上限）。
// ────────────────────────────────────────────────────────────────────────────
// 职责（只有编排与闸门，落库/发布/配额都在 kernel 既有面里）：
//   · `recordRun`     —— generate 成功后登记评审记录（spec 快照 + assetIds + reflow 计划位）。
//                         **内存 Map，不进账本**：spec 全文不是账本字段（run 行禁写 kind/prompt，
//                         manifest 只存 promptHash），账本扩字段要动 vocab/判据，超出 P1 面。
//                         重启后记录丢失 ⇒ reroll 拒（REVIEW_RECORD_MISSING），不猜参数重跑。
//   · `rerollParams`  —— reroll/variation 的参数保真推导：同 spec 同 provider，seed 换血。
//                         seed 推导是确定性哈希（原 seed + runId + 动词 + 轮次），不掷骰子——
//                         "可复现的 reroll 参数"（plan §9 eval 行）指**给定输入可重导出**，
//                         不是随机。variation 与 reroll 的差别只在动词名进哈希 ⇒ 两条 run 不同 seed。
//   · `rerollGate`    —— 日重跑上限（QuotaGuard.admit(rerun:true) 已含 dailyReruns 机判）。
//                         admit 返回 ask:true 时**不静默放行**：交回确认票通道（调用方走
//                         ctx.approval），拒就拒。charge(rerun:true) 落账（chargeFailedRerun
//                         语义：失败的重跑也计一次，防"永远失败也永远免费"）。
//   · `reflowPlan`    —— 产物 → 可回灌素材：图像类直接取对象字节；视频抽帧成 png（唯一通道，
//                         §3.6/M3 Day12：ImageBlock 只认 png/jpeg/webp/gif）；其余 kind 如实 skip。
//                         只产素材，存附件/发消息是 index.mjs 的事（它持 ctx.attachments/inbox）。
//   · `reportCard`    —— card_shown/card_act 唯一写入口（metrics.reportCard；client 半不持
//                         storageDomain，经 Host 方法回报，plan §10 端侧边界条款）。
//
// 纪律：未观测报 null 不报 0；记录缺席明说 REVIEW_RECORD_MISSING，不拿 manifest 的
// promptHash 冒充可重跑的 spec（hash 不可逆）。ffmpeg 缺失/失败 ⇒ 如实回 reason，不造假帧。
'use strict';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { err } from './errors.mjs';
import { randomId } from './util.mjs';

/** mime → ImageBlock 认的四类（其余 null——调用方如实 skip，不猜）。 */
function mimeToMediaType(mime) {
  const m = String(mime || '').toLowerCase();
  if (m === 'image/png') return 'image/png';
  if (m === 'image/jpeg' || m === 'image/jpg') return 'image/jpeg';
  if (m === 'image/webp') return 'image/webp';
  if (m === 'image/gif') return 'image/gif';
  return null;
}

/**
 * @param {object} deps
 * @param {object} deps.kernel   createMediaKernel 产物（callHost/quota/reportCard/newRunId/store/persist）
 * @param {(l:string,t:string)=>void} [deps.log]
 * @param {()=>number} [deps.clock]
 * @param {string} [deps.tempDir]  抽帧临时目录（缺省 kernel.home.temp）
 * @param {object} [deps.reviewTable]  P1-5：评审记录持久化表（media_review/records，async KV 形状）。
 *   给了 ⇒ recordRun/markReflow/rerollParams 写穿落盘 + hydrate() 重启回填；不给 ⇒ 纯内存
 *   （判据/测试环境的降级姿势，语义同旧版）。
 */
export function createReviewSurface(deps = {}) {
  const kernel = deps.kernel;
  if (!kernel || typeof kernel.callHost !== 'function') throw err('DEPENDENCY_MISSING', 'review 面需要 kernel（callHost/quota/reportCard）', { reasons: ['missing:kernel'] });
  const log = deps.log || (() => {});
  const clock = deps.clock || kernel.clock || (() => Date.now());
  const tempDir = deps.tempDir || kernel.home?.temp || null;
  const reviewTable = deps.reviewTable && typeof deps.reviewTable.put === 'function' ? deps.reviewTable : null;

  /** runId → 评审记录。P1-5 起：有 reviewTable 时写穿持久化（重启 hydrate 回填），
   *  无 reviewTable 时仍是会话级内存 Map（与 tools 层 cardShownSeen 同口径）。 */
  const records = new Map();
  const RECORDS_MAX = 1_000;

  /** 写穿落盘（P1-5）：有表才写；写失败**响亮不静默**——评审记录是 reroll 保真的唯一依据，
   *  落盘失败明说（调用方在 reflow 钩子的 try/catch 里，不影响生成结论，但日志必须带出来）。 */
  async function persistRec(rec) {
    if (!reviewTable || !rec) return;
    try {
      await reviewTable.put(rec.runId, JSON.parse(JSON.stringify(rec)));
    } catch (e) {
      log('warn', `评审记录落盘失败（run ${rec.runId}）：${e?.message || e}——本条记录只在内存里，重启即丢`);
    }
  }

  /**
   * 重启回填（P1-5）：把盘上的评审记录读回内存 Map。调用方（index.mjs boot）在装配后
   * await 一次。空表/读失败都如实：读失败响亮抛（DEPENDENCY_MISSING 不装样子——评审面
   * 是 reroll 的唯一依据，读不回来就该说，不静默当"没有记录"）。
   * @returns {Promise<number>} 回填条数
   */
  async function hydrate() {
    if (!reviewTable) return 0;
    let entries;
    try {
      entries = await reviewTable.entries();
    } catch (e) {
      throw err('DEPENDENCY_MISSING', `评审记录域读不回来：${e?.message || e}`, { reasons: ['review_table_unreadable'] });
    }
    // 按 recordedAt 升序入 Map（写入序＝淘汰序的依据；盘上无序，时刻才是序）
    const rows = entries
      .map(([k, v]) => (v && typeof v === 'object' && v.runId === k ? v : { ...v, runId: k }))
      .sort((a, b) => (a.recordedAt ?? 0) - (b.recordedAt ?? 0));
    for (const rec of rows) {
      if (records.size >= RECORDS_MAX) {
        const oldest = records.keys().next().value;
        records.delete(oldest);
        // 淘汰的最旧记录也同步删盘（否则盘比内存大，重启又把它 hydrate 回来＝淘汰失效）
        if (reviewTable) reviewTable.delete(oldest).catch(() => {});
      }
      records.set(rec.runId, rec);
    }
    return records.size;
  }

  /**
   * generate 成功后登记（index.mjs reflow 钩子调）。spec 是 normalizeSpec 之后的产物
   * （providerParams 已过 declaredParams 闸），快照即"当时真正提交的参数"。
   * P1-5 起 async：有 reviewTable 时写穿落盘（await 完才返回——调用方都在 async 上下文里）。
   */
  async function recordRun({ runId, sessionId, provider, spec, assetIds, kind, model, estimate } = {}) {
    if (!runId || !spec) throw err('BAD_SPEC', 'recordRun 需要 runId + spec（参数保真的唯一依据）', { reasons: ['missing:runId|spec'] });
    if (records.size >= RECORDS_MAX) {
      const oldest = records.keys().next().value;
      records.delete(oldest); // 写入序淘汰最旧（有界防长会话膨胀，与 tools 层同款手法）
      if (reviewTable) reviewTable.delete(oldest).catch(() => {}); // P1-5：盘上同删（淘汰才真淘汰）
    }
    const rec = {
      runId, sessionId: sessionId ?? null, provider: provider ?? null,
      spec: JSON.parse(JSON.stringify(spec)), // 深快照：调用方后续改 spec 不穿透
      assetIds: Array.isArray(assetIds) ? [...assetIds] : [],
      kind: kind ?? null, model: model ?? null,
      estimate: estimate ?? null,
      recordedAt: clock(),
      reflow: null, // { via:'image'|'frames'|'skipped', refs:[], frames:[], reason:string|null }
    };
    records.set(runId, rec);
    await persistRec(rec);
    return rec;
  }

  function getRecord(runId) {
    return typeof runId === 'string' && runId.length ? records.get(runId) ?? null : null;
  }

  /** reflow 计划回填（抽帧/存图完成后）。P1-5 起 async：回填也写穿（重启后 reflow 态不丢）。 */
  async function markReflow(runId, reflow) {
    const rec = getRecord(runId);
    if (!rec) return null;
    rec.reflow = reflow;
    await persistRec(rec);
    return rec;
  }

  /**
   * reroll/variation 参数保真推导（plan §8-7"重跑必须保真"）。
   * · 同 spec（深拷贝自记录）、同 provider（点名，不重选——点名失败 kernel.pickProvider
   *   会明说未注册，不偷换后端）。
   * · seed 换血：确定性哈希（原 seed + runId + 动词 + 轮次）⇒ 恒在 spec.render.seed
   *   合法域（0..2^53-1 整数，schema.mjs:141）。原 spec 无 seed ⇒ 以 runId+verb+round
   *   为基（不填 0 冒充"seed=0 是原样"——0 是合法 seed 值，填它会改变语义）。
   * · round：同 runId 同动词的第几次重跑（进哈希 ⇒ 每次点击参数不同，幂等键随 seed 变，
   *   不会撞 idemKey 去重被吞）。
   * @returns {Promise<{spec:object, seed:number, round:number, baseSeed:number|null}>}
   * P1-5 起 async：轮次计数（__rounds）写穿落盘——重启后 round 接着涨，不回到 1 撞 idemKey 去重。
   */
  async function rerollParams({ runId, verb, providerOverride } = {}) {
    const rec = getRecord(runId);
    if (!rec) {
      throw err('BAD_SPEC', `run ${runId || '(空)'} 无评审记录（域读不回来或确未登记）⇒ 拒 reroll：不拿 manifest 的 promptHash 猜参数`, { reasons: ['REVIEW_RECORD_MISSING'], runId: runId ?? null });
    }
    if (!['reroll', 'variation', 'retry-with-model'].includes(verb)) throw err('BAD_SPEC', `rerollParams 只认 reroll|variation|retry-with-model（收到 ${verb}）`, { reasons: [`bad_enum:verb=${verb}`] });
    const spec = JSON.parse(JSON.stringify(rec.spec));
    const baseSeed = Number.isFinite(spec?.render?.seed) ? spec.render.seed : null;
    rec.__rounds = rec.__rounds || {};
    const round = (rec.__rounds[verb] || 0) + 1;
    rec.__rounds[verb] = round;
    const seed = deriveSeed({ baseSeed, runId, verb, round });
    spec.render = { ...(spec.render || {}), seed };
    if (providerOverride) spec.provider = providerOverride; // retry-with-model：点名换 provider（仍走 selectProvider 闸）
    await persistRec(rec); // P1-5：轮次写穿（重启后不撞 idemKey 去重）
    return { spec, seed, round, baseSeed };
  }

  /**
   * reroll 配额闸：日重跑上限 + paused/并发检查（QuotaGuard.admit(rerun:true) 全包）。
   * ask:true（介于 1×~1.2× 或并发满）**不静默放行**——交回调用方走确认票。
   */
  async function rerollGate({ runId, sessionId, provider, estimate, newRunId } = {}) {
    const quota = kernel.quota;
    if (!quota || typeof quota.admit !== 'function') throw err('DEPENDENCY_MISSING', 'reroll 配额闸需要 kernel.quota（QuotaGuard）', { reasons: ['missing:quota'] });
    const rec = getRecord(runId);
    const spec = rec ? rec.spec : {};
    const admit = await quota.admit({
      sessionId: sessionId ?? rec?.sessionId ?? 'ses',
      spec, estimate: estimate ?? rec?.estimate ?? {}, provider, runId: newRunId ?? null, rerun: true,
    });
    if (!admit.allowed) throw err('QUOTA', admit.why || '配额拒绝', { reasons: ['quota_denied'] });
    if (admit.ask) return { allowed: true, ask: true, why: admit.why, projection: admit.projection };
    return { allowed: true, ask: false, projection: admit.projection };
  }

  /**
   * charge 落账（rerun:true ⇒ rerunsToday 计数 +1）。idemKey 用新 run 的（天然幂等）。
   * **P2 起 cards.mjs 不再调用它**：工具线 generate 已自带 chargeQuota（rerun:false，
   * 成功路径扣 gpuMs、idemKey 去重在 QuotaGuard 内）；同 idemKey 二次 charge 会被去重
   * 吞掉，只制造假账本噪声。保留本函数是给"回队线/未来 rerun 计数"留的唯一出口
   * （chargeFailedRerun 语义：失败回队重跑也计一次，防"永远失败也永远免费"）。
   */
  async function chargeReroll({ sessionId, idemKey, usage, runId, provider } = {}) {
    const quota = kernel.quota;
    if (!quota || typeof quota.charge !== 'function') throw err('DEPENDENCY_MISSING', 'reroll charge 需要 kernel.quota', { reasons: ['missing:quota'] });
    return quota.charge({ sessionId, idemKey, usage: usage || {}, runId, provider, rerun: true });
  }

  /**
   * 重发一次生成（reroll/variation/retry-with-model 的共同出口）。
   * 走 kernel.callHost('generate', …, 'card')——与工具行/卡片按钮同一条 Host 路径
   * （tools/index.mjs caller 白名单已含 'card'），确认票/配额/落账全在工具线里，
   * 这里不复制任何闸门。
   * `agent`（可选）：会话活根——kernel.callHost 第 4 参 exec 只吃 `{agent,callId,signal}`，
   * 传了它确认票才能走宿主 approval 到人面前（工具线 execute 同款穿线）。
   */
  async function regenerate({ spec, provider, sessionId, caller = 'card', agent = null, runId } = {}) {
    if (!spec || typeof spec !== 'object') throw err('BAD_SPEC', 'regenerate 需要 spec', { reasons: ['missing:spec'] });
    const args = { spec, sessionId: sessionId ?? null, provider: provider ?? spec.provider ?? null };
    if (runId) args.runId = runId; // 预生成的 runId：配额闸/charge/reflow 登记同键，账实一致
    return kernel.callHost('generate', args, caller, agent ? { agent } : null);
  }

  /** 新 runId（mr- 前缀，与工具线同款）。 */
  function newRunId() {
    return typeof kernel.newRunId === 'function' ? kernel.newRunId() : randomId('mr');
  }

  /** 曝光/动词落账（metrics.reportCard 唯一入口；runId 必填——没有 runId 算不出评审耗时）。 */
  async function reportCard({ runId, action, sessionId, provider, scene, ts } = {}) {
    if (typeof kernel.reportCard !== 'function') throw err('DEPENDENCY_MISSING', 'reportCard 需要 kernel.reportCard（metrics 面）', { reasons: ['missing:reportCard'] });
    return kernel.reportCard({ runId, action, sessionId: sessionId ?? null, provider: provider ?? null, scene: scene ?? null, ts: ts ?? clock() });
  }

  /**
   * 回灌计划（reflow）：产物 → 可回贴会话的 image block 素材。
   * @param {string} runId
   * @param {object} [opts]
   * @param {number} [opts.maxFrames=3]  视频抽帧上限（评审够看即可，不整片回灌）
   * @returns {Promise<{kind:string, assetIds:string[], frames:string[], bytes:Array<{assetId:string,mediaType:string,data:Buffer}>, skipped:string[]}>}
   *   `frames`：视频抽出的帧文件路径（ffmpeg 临时目录产物）；`bytes`：图像类产物原始字节；
   *   `skipped`：不支持回灌/抽帧失败的原因（如实记，不造假帧）。
   */
  async function reflowPlan(runId, opts = {}) {
    const rec = getRecord(runId);
    if (!rec) throw err('BAD_SPEC', `run ${runId || '(空)'} 无评审记录 ⇒ 无回灌计划`, { reasons: ['REVIEW_RECORD_MISSING'], runId: runId ?? null });
    const kind = rec.kind || 'image';
    const assetIds = Array.isArray(rec.assetIds) ? rec.assetIds : [];
    if (!assetIds.length) return { kind, assetIds: [], frames: [], bytes: [], skipped: [`run ${runId} 无产物（assetIds 空）——不回灌、不造假图`] };
    const objectPath = typeof kernel.persist?.objectPath === 'function' ? kernel.persist.objectPath : null;
    if (!objectPath) throw err('DEPENDENCY_MISSING', 'reflowPlan 需要 kernel.persist.objectPath（对象字节路径）', { reasons: ['missing:objectPath'] });
    const IMAGE_MIME = /^image\/(png|jpeg|jpg|webp|gif)$/i;
    const bytes = [];
    const frames = [];
    const skipped = [];
    for (const assetId of assetIds) {
      const m = await kernel.store.manifestsTable().get(assetId);
      const mime = m?.mime || '';
      const p = objectPath(assetId);
      const mediaType = mimeToMediaType(mime);
      if (mediaType) {
        // 图像类：对象字节直接走 attachments.saveImages（不必抽帧）
        if (!fs.existsSync(p)) { skipped.push(`${assetId}: 对象文件不在（${p}）`); continue; }
        bytes.push({ assetId, mediaType, data: fs.readFileSync(p) });
        continue;
      }
      if (kind === 'video' || /^video\//i.test(mime)) {
        // 视频：抽帧成 png（唯一通道）。ffmpeg 缺失/失败 ⇒ skipped 如实记，不造假帧。
        if (!fs.existsSync(p)) { skipped.push(`${assetId}: 对象文件不在（${p}）`); continue; }
        const extracted = await extractFrames(p, { maxFrames: opts.maxFrames ?? 3, tempDir, runId, assetId });
        if (extracted.frames?.length) frames.push(...extracted.frames);
        else skipped.push(`${assetId}: 抽帧失败——${extracted.reason || '未知'}（视频评审回环唯一通道是抽帧，失败不造假图）`);
        continue;
      }
      skipped.push(`${assetId}: kind=${kind} mime=${mime || '未知'} 不支持回灌（ImageBlock 只认 png/jpeg/webp/gif；音频转谱未落地）`);
    }
    return { kind, assetIds, frames, bytes, skipped };
  }

  return { records, recordRun, getRecord, markReflow, rerollParams, rerollGate, chargeReroll, regenerate, newRunId, reportCard, reflowPlan, hydrate };
}

/**
 * ffmpeg 抽帧（视频进评审回环的唯一通道，§3.6）。
 * 短命本地派生操作（与 gc 派生物同族），不走 worker 托管通道（那是 provider worker 的）；
 * execFile + timeout，ffmpeg 缺席/超时/非零退出 ⇒ 如实回 reason，不抛不打。
 * @returns {Promise<{frames:string[], reason:string|null}>}
 */
function extractFrames(videoPath, { maxFrames = 3, tempDir, runId, assetId } = {}) {
  return new Promise((resolve) => {
    if (!tempDir) { resolve({ frames: [], reason: '无临时目录（kernel.home.temp 缺席）' }); return; }
    const dir = path.join(tempDir, `reflow-${runId || randomId('r')}-${assetId || randomId('a')}`);
    try { fs.mkdirSync(dir, { recursive: true }); } catch (e) { resolve({ frames: [], reason: `临时目录建不出：${e?.message || e}` }); return; }
    const outPattern = path.join(dir, 'frame-%02d.png');
    // fps=2 + frames:v 上限：短片（≤1.5s）也能抽到帧；均匀性不保证（评审帧够用，不整片回灌）
    const args = ['-y', '-i', videoPath, '-vf', 'fps=2', '-frames:v', String(Math.max(1, maxFrames)), outPattern];
    execFile('ffmpeg', args, { timeout: 60_000, windowsHide: true }, (e, stdout, stderr) => {
      if (e) {
        const code = e.code === 'ENOENT' ? 'NO_FFMPEG（ffmpeg 不在 PATH）' : `ffmpeg 失败：${e.message || e}`;
        resolve({ frames: [], reason: `${code}${stderr ? `；stderr 尾：${String(stderr).split('\n').slice(-2).join(' ')}` : ''}` });
        return;
      }
      let files = [];
      try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.png')).sort().map((f) => path.join(dir, f)); } catch { /* 空目录＝没抽出帧 */ }
      resolve({ frames: files, reason: files.length ? null : 'ffmpeg 退出 0 但没产出帧文件（不猜成功）' });
    });
  });
}

/**
 * 确定性 seed 推导（不掷骰子；plan §9 eval"可复现的 reroll 参数"）。
 * 输入任意 → sha256 → 取前 13 个 hex 位（52 bit）⇒ 恒在 spec.render.seed 合法域内。
 */
function deriveSeed({ baseSeed, runId, verb, round }) {
  const basis = `seed|${baseSeed == null ? 'none' : baseSeed}|${runId}|${verb}|${round}`;
  const hex = createHash('sha256').update(basis, 'utf8').digest('hex').slice(0, 13);
  return parseInt(hex, 16); // 13 hex = 52 bit ≤ 2^53-1（schema.mjs:141 的 int 域）
}