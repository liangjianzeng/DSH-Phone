// P1 评审卡 host 半（plan §10"答案下方评审卡" + §8 评审回环编排）。
// ────────────────────────────────────────────────────────────────────────────
// 两件事：
//   ① `createMediaReviewKind` —— actionCards kind `media.review`（host 半）：
//      verbs accept/reroll/variation/publish/retry-with-model 的路由与闸门。
//      client 半（ReviewCardBody 按钮行）已在 client.js（并行会话落好），两侧
//      以 action 字符串 'media.review' 对齐；框架（dsh-action-cards）负责
//      fence 回收/decision 落会话日志/动词共锁，本模块只做业务路由。
//   ② `createReflowHook` —— generate 成功后的回灌钩子：登记评审记录（spec 快照）
//      → 产物转 image 素材（图像直取/视频抽帧，review.reflowPlan）→
//      attachments.saveImages 存附件 → agent.inbox.send 一条带 image block 的
//      user 消息（唤醒 agent 做多模态自评，plan §8-6/§3.6）。
//
// 契约实证（2026-12-07 读宿主源码，dsh-action-cards@0.2.3-alpha.2）：
//   · host 对 kind.details 只调 `safeParse`（lib/index.js:399）⇒ 本模块用
//     **鸭子类型 miniSchema**（不依赖 zod——本插件零 npm 依赖纪律，deps_guard
//     只准 node: 内置与相对路径）。这是未经用户明确拍板的判断：AskUserQuestion
//     未获答复，按 harness"继续用最佳判断"指令推进；host 契约面只有 safeParse，
//     鸭子形态与 ZodType 在调用面上逐方法同形。
//   · act(agent, proposal, verb, payload) 里 agent 是会话活根 ⇒ 确认票通道
//     （ctx.approval.request 要 req.agent.session）在卡片动词里**可用**——
//     reroll 重发 generate 时把 agent 穿进 callHost 的 exec，票能到人面前。
//   · decision 由 kind 自己经 actionCards.record 落（框架不代记）。
//
// 纪律：未观测报 null；记录缺席明说拒；retry-with-model 无 payload 不猜模型；
// 抽帧/存图失败如实记 skipped，不造假图；reflow 绝不影响生成主流程（try/catch 全包）。
'use strict';
import { randomUUID } from 'node:crypto';
import { err } from './core/errors.mjs';

/** 与 client.js REVIEW_VERBS（:61）逐字对齐——两侧动词集合是同一契约。 */
export const REVIEW_VERBS = Object.freeze(['accept', 'reroll', 'variation', 'publish', 'retry-with-model']);

/**
 * 鸭子类型 miniSchema：host 契约只调 safeParse（lib/index.js:399）。
 * 校验 proposal.details 必须带非空 runId（评审记录/回灌/落账全以 runId 为键）。
 */
export const reviewDetailsSchema = Object.freeze({
  safeParse(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return { success: false };
    const runId = typeof value.runId === 'string' ? value.runId.trim() : '';
    if (!runId) return { success: false };
    // 其余字段原样放行（fieldsSchema 只要求 record<string, JsonValue>；kind 自己再校验用到的键）
    return { success: true, data: { ...value, runId } };
  },
});

/**
 * @param {object} deps
 * @param {object} deps.review        createReviewSurface 产物
 * @param {object} deps.kernel        createMediaKernel 产物（callHost/publishGate/home）
 * @param {object} deps.actionCards   宿主 actionCards 服务（record 用；缺席则动词只回报不落decision——不假注册）
 * @param {(l:string,t:string)=>void} [deps.log]
 * @param {()=>number} [deps.clock]
 */
export function createMediaReviewKind(deps = {}) {
  const { review, kernel, actionCards } = deps;
  const log = deps.log || (() => {});
  if (!review || !kernel) throw err('DEPENDENCY_MISSING', 'media.review kind 需要 review + kernel', { reasons: ['missing:review|kernel'] });
  const record = (agent, decision) => {
    if (!actionCards || typeof actionCards.record !== 'function') {
      log('warn', `actionCards 服务缺席 ⇒ decision 不落会话日志（${decision.action}/${decision.phase}）——动词结果只在返回值里，不假注册`);
      return;
    }
    try { actionCards.record(agent, decision); } catch (e) { log('warn', `actionCards.record 失败：${e?.message || e}`); }
  };

  /** 动词共锁后的业务路由。返回值形状＝宿主 ActionCardResult（accepted/settled/refused）。 */
  async function act(agent, proposal, verb, payload) {
    const { runId } = proposal.details;
    const rec = review.getRecord(runId);
    const sessionId = rec?.sessionId ?? null;
    // ── accept：产物用户认了。decision 落账（phase=accepted），评审耗时口径的 card_act 同步落。
    if (verb === 'accept') {
      const decision = { cardId: proposal.cardId, action: proposal.action, phase: 'accepted', data: { runId, assetIds: rec?.assetIds ?? [] } };
      record(agent, decision);
      await safeReport(runId, 'act', sessionId, rec?.provider);
      return { status: 'settled', decision };
    }
    // ── publish：发布闸门（fail-closed：许可/血缘不齐 → PUBLISH_BLOCKED 原样上抛为 refused）。
    if (verb === 'publish') {
      const assetId = Array.isArray(rec?.assetIds) && rec.assetIds.length ? rec.assetIds[0] : null;
      if (!assetId) return { status: 'refused', reason: `run ${runId} 无产物记录（重启后内存记录不保留）⇒ 无可发布资产，不猜 assetId` };
      try {
        const out = await kernel.publishGate.publish({ assetId, workspace: kernel.home?.workspace ?? null, actor: 'card', naming: 'renders' });
        const decision = { cardId: proposal.cardId, action: proposal.action, phase: 'published', data: { runId, assetId, workspaceFile: out?.workspaceFile ?? null } };
        record(agent, decision);
        await safeReport(runId, 'act', sessionId, rec?.provider);
        return { status: 'settled', decision };
      } catch (e) {
        return { status: 'refused', reason: `发布闸门拒：${e?.message || e}` };
      }
    }
    // ── retry-with-model：换模型重跑。client 卡按钮带 payload（P1-9，2026-12-08：
    //    ReviewCardBody 选择面经 act('retry-with-model', {provider, model}) 下发，
    //    选项来自 config.capabilities 实况 + details 预选）。无点名信息仍拒——
    //    不猜模型、不偷换后端（§2.10）；client 半已保证两个都空时按钮禁用。
    if (verb === 'retry-with-model') {
      const want = payload && (payload.provider || payload.model);
      if (!want) return { status: 'refused', reason: 'retry-with-model 需要 payload.provider 或 payload.model（当前卡片按钮未携带选择 ⇒ 不猜模型、不偷换后端）' };
      return rerollFlow(agent, proposal, verb, runId, sessionId, { providerOverride: String(payload.provider || want) });
    }
    // ── reroll / variation：同 spec 换 seed 重跑（参数保真，plan §8-7）。
    if (verb === 'reroll' || verb === 'variation') {
      return rerollFlow(agent, proposal, verb, runId, sessionId, {});
    }
    return { status: 'refused', reason: `未知动词 ${verb}（只认 ${REVIEW_VERBS.join('|')}）` };
  }

  /**
   * reroll/variation/retry-with-model 共同流：
   *   参数保真推导 → 配额闸（日重跑上限/paused；ask 交确认票不静默放行）→
   *   预生成 runId → 异步重发 generate（caller='card'，agent 穿线进票通道）→
   *   成功则 charge(rerun:true) 落账 → decision 落会话日志 → 立即回 accepted
   *   （generate 是分钟级作业，**不在 act 里 await 它**——框架的共锁会被挂死；
   *   产物就绪后由 reflow 钩子登记新 run 并发新卡）。
   */
  async function rerollFlow(agent, proposal, verb, runId, sessionId, { providerOverride } = {}) {
    let derived;
    try {
      derived = await review.rerollParams({ runId, verb, providerOverride }); // P1-5：async（轮次写穿落盘）
    } catch (e) {
      return { status: 'refused', reason: `参数保真推导失败：${e?.message || e}` };
    }
    const newRunId = review.newRunId();
    const provider = providerOverride || derived.spec.provider || null;
    const rec = review.getRecord(runId);
    // 配额闸：dailyReruns 用尽/paused ⇒ QUOTA 抛（catch 成 refused）；ask ⇒ 记进 decision 数据，
    // 重发的 generate 自带确认票（estimate 上票面），用户不点头就 EGRESS_DENIED——不静默放行。
    let gateAsk = null;
    try {
      const gate = await review.rerollGate({ runId, sessionId, provider, estimate: rec?.estimate, newRunId });
      gateAsk = gate.ask ? (gate.why || '配额需确认') : null;
    } catch (e) {
      return { status: 'refused', reason: `配额闸拒：${e?.message || e}` };
    }
    // 异步重发：act 立即回 accepted，generate 在后台跑（分钟级）。
    // agent 穿进 callHost 第 4 参 exec ⇒ 重发的确认票走宿主 approval 到人面前
    // （review.regenerate 已支持；工具线 execute 同款穿线）。
    const genPromise = review.regenerate({
      spec: derived.spec, provider, sessionId: sessionId ?? rec?.sessionId ?? null, caller: 'card',
      runId: newRunId, agent,
    });
    genPromise.then(async (payload) => {
      // P2（2026-12-07）：工具线 generate 已自带 chargeQuota（rerun:false，成功路径扣 gpuMs，
      // idemKey 去重在 QuotaGuard 内）。这里**不再 charge(rerun:true)**——同 idemKey 二次
      // charge 会被去重吞掉（deduped:true），只会制造"扣了两次"的假账本噪声。
      // rerunsToday 的口径变化（如实披露）：P1 时重跑计 rerunsToday 靠这里 charge(rerun:true)；
      // P2 起工具线 charge 是 rerun:false ⇒ rerunsToday 不再随成功重跑增长。dailyReruns 的
      // 防线仍在：rerollGate 的 admit(rerun:true) 查的是**历史累计**（rec.rerunsToday），
      // 且确认票（出网/第三方费用）仍是每次重跑的人工闸。失败重跑不计数的缺口不变
      // （chargeFailedRerun 语义归工具线之外的回队线，v1 无回队线 ⇒ 无失败重跑可计）。
      try {
        if (payload?.ok) {
          log('info', `reroll 重跑成功（run=${newRunId} verb=${verb}）：配额扣费已由工具线 chargeQuota 落账（idemKey 去重），本处不二次 charge`);
        }
      } catch (e) { log('warn', `reroll 成功回调失败（run=${newRunId}）：${e?.message || e}`); }
    }).catch((e) => {
      log('warn', `reroll 重发失败（run=${newRunId} verb=${verb}）：${e?.message || e}`);
    });
    const decision = {
      cardId: proposal.cardId, action: proposal.action, phase: verb === 'reroll' ? 'rerolled' : verb === 'variation' ? 'varied' : 'retried',
      data: { runId, newRunId, seed: derived.seed, round: derived.round, provider, ...(gateAsk ? { quotaAsk: gateAsk } : {}) },
    };
    record(agent, decision);
    await safeReport(runId, 'act', sessionId, rec?.provider);
    return { status: 'accepted' };
  }

  /** card_act 落账（失败不改变动词结论——账是账，业务是业务）。 */
  async function safeReport(runId, action, sessionId, provider) {
    try { await review.reportCard({ runId, action, sessionId, provider }); } catch (e) { log('warn', `reportCard(${action}) 失败：${e?.message || e}`); }
  }

  return {
    action: 'media.review',
    details: reviewDetailsSchema,
    verbs: Object.freeze({
      accept: Object.freeze({}),                       // 只落 decision（会话日志），不动工作区
      reroll: Object.freeze({ writes: true }),         // 起 GPU 作业：只读沙箱模式拒
      variation: Object.freeze({ writes: true }),
      publish: Object.freeze({ writes: true }),        // 写工作区文件
      'retry-with-model': Object.freeze({ writes: true }),
    }),
    act,
  };
}

/**
 * reflow 钩子（generate 成功后）：登记评审记录 + 产物回灌会话（image block）。
 * index.mjs 在 callHost 外包一层：name==='generate' && payload.ok && exec.agent ⇒ 调这里。
 * 全程 try/catch：回灌失败绝不影响生成结论（产物已在账本/资产库里，回灌是增益不是闸门）。
 *
 * @param {object} deps
 * @param {object} deps.review       createReviewSurface 产物
 * @param {object} deps.attachments   ctx.attachments（saveImages）；缺席 ⇒ 只登记不回灌（明说）
 * @param {(l:string,t:string)=>void} [deps.log]
 */
export function createReflowHook(deps = {}) {
  const { review, attachments } = deps;
  const log = deps.log || (() => {});

  /**
   * @param {object} p
   * @param {string} p.runId
   * @param {object} p.payload        generate 的返回 payload（summary/assetIds/estimate/idemKey）
   * @param {object} p.rawSpec        调用方提交的原始 spec（generate 会再归一化 ⇒ 快照 raw 即保真）
   * @param {object} p.agent          会话活根（inbox 宿主）；缺席 ⇒ 只登记不回灌
   * @param {string} [p.sessionId]
   * @param {string} [p.caller]
   */
  async function onGenerateSucceeded({ runId, payload, rawSpec, agent, sessionId, caller } = {}) {
    const summary = payload?.summary || {};
    // ① 登记评审记录（reroll 参数保真的唯一依据；spec 深快照在 recordRun 里）
    //    P1-5：recordRun/markReflow 改 async（写穿持久化），这里全部 await。
    const rec = await review.recordRun({
      runId, sessionId: sessionId ?? null, provider: summary.provider ?? null,
      spec: rawSpec, assetIds: payload?.assetIds ?? [],
      kind: summary.kind ?? null, model: summary.model ?? null, estimate: payload?.estimate ?? null,
    });
    // ② 回灌：无 agent（卡片/GUI 调用）⇒ 不回灌、明说；有 agent ⇒ 素材→附件→inbox 消息。
    if (!agent || typeof agent.inbox?.send !== 'function') {
      await review.markReflow(runId, { via: 'skipped', reason: agent ? 'agent.inbox 缺席' : '无 agent（非工具调用）⇒ 不回灌', refs: [], frames: [] });
      return { recorded: true, reflowed: false, reason: '无 agent ⇒ 未回灌（产物与评审记录照常落账）' };
    }
    if (!attachments || typeof attachments.saveImages !== 'function') {
      await review.markReflow(runId, { via: 'skipped', reason: 'ctx.attachments 缺席 ⇒ 无法存附件', refs: [], frames: [] });
      log('warn', `run ${runId} 回灌跳过：attachments 服务缺席（明说，不假存）`);
      return { recorded: true, reflowed: false, reason: 'attachments 缺席' };
    }
    // 素材计划：图像直取字节 / 视频抽帧 / 其余如实 skip
    const plan = await review.reflowPlan(runId, { maxFrames: 3 });
    const inputs = [];
    for (const b of plan.bytes || []) inputs.push({ data: b.data, mediaType: b.mediaType, name: `${runId}-${b.assetId.slice(7, 15)}` });
    for (const fp of plan.frames || []) {
      const fs = await import('node:fs');
      inputs.push({ data: fs.readFileSync(fp), mediaType: 'image/png', name: `${runId}-${pathBase(fp)}` });
    }
    if (!inputs.length) {
      await review.markReflow(runId, { via: 'skipped', reason: (plan.skipped || []).join('；') || '无可回灌素材', refs: [], frames: [] });
      return { recorded: true, reflowed: false, reason: (plan.skipped || [])[0] || '无可回灌素材' };
    }
    // 存附件（宿主校验字节/限额；超限抛 AttachmentError ⇒ 如实记，不降级不截断冒充）
    let refs;
    try {
      refs = await attachments.saveImages(inputs);
    } catch (e) {
      await review.markReflow(runId, { via: 'skipped', reason: `saveImages 拒：${e?.message || e}`, refs: [], frames: [] });
      log('warn', `run ${runId} 回灌存附件失败：${e?.message || e}`);
      return { recorded: true, reflowed: false, reason: String(e?.message || e) };
    }
    // ③ 回灌消息：user 消息带 image block（**只有 user 消息可携带图像**，dsh-llm types.d.ts:66）
    //    + 自评指令。id 用 randomUUID（与宿主 createUserMessage 的 id 语义等价：稳定唯一字符串）。
    const content = [
      { type: 'text', text: reflowInstruction({ runId, kind: summary.kind ?? rec.kind, provider: summary.provider ?? null, model: summary.model ?? null, frames: (plan.frames || []).length, images: (plan.bytes || []).length }) },
      ...refs.map((ref) => ({ type: 'image', attachment: ref })),
    ];
    const message = { id: randomUUID(), role: 'user', content, source: { kind: 'user' } };
    agent.inbox.send(message, 'next-turn', true);
    await review.markReflow(runId, { via: plan.bytes?.length ? 'image' : 'frames', refs, frames: plan.frames || [], skipped: plan.skipped || [] });
    return { recorded: true, reflowed: true, refs: refs.length, skipped: plan.skipped || [] };
  }

  return { onGenerateSucceeded };
}

/** 回灌消息里的自评指令（文本块）。教模型出评审卡的 fence 形状（host 回收契约）。 */
function reflowInstruction({ runId, kind, provider, model, frames, images }) {
  const what = frames ? `随附 ${frames} 张评审帧（视频 ${provider || 'provider'} 产物抽帧）` : `随附 ${images} 张产物图`;
  return [
    `【媒体评审回灌】生成 run=${runId}（kind=${kind || '未知'}${provider ? `，provider=${provider}` : ''}${model ? `，model=${model}` : ''}）已完成，${what}。`,
    '请对产物做多模态自评（构图/主体一致性/清晰度/与 prompt 的符合度），然后给用户出一张评审卡：在回答正文写一个 ```action-card 围栏代码块，内容为 JSON：',
    `{"action":"media.review","title":"评审 <简述>","brief":"<一句话结论>","details":{"runId":"${runId}"}}`,
    '自评不达标可主动建议 reroll/variation（受会话配额与日重跑上限约束）；用户点卡片动词后由 host 路由，你不必代跑。',
  ].join('\n');
}

function pathBase(p) {
  const i = String(p).lastIndexOf('/');
  return i >= 0 ? String(p).slice(i + 1) : String(p);
}