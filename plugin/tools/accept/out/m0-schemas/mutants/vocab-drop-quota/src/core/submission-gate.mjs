// P2 编排闭环：生成提交前的**两道闸**（配额准入 §11 护栏 + 显存准入 §12.4/§2.9）接进工具线。
// ────────────────────────────────────────────────────────────────────────────
// 为什么单独一个文件：kernel.mjs 与 tools/index.mjs 都是判据/并行会话锁定的文件，
// 两道闸的**接线**必须最小侵入 —— 这里只出"闸函数工厂"，kernel 把它作为 deps 注入
// 工具面（deps.admissionGate），工具线在 generate 里调一次。判定逻辑全在既有实现里
// （QuotaGuard.admit/charge/markActive/markIdle、createAdmission.decide → createCompute.reserve），
// 本文件只做编排与诚实归因，**不写第二套判定**。
//
// 四条不许漂的口径：
//   ① ask ≠ 放行：QuotaGuard 返回 ask:true（1×~1.2× / 并发满）⇒ 必须走确认票
//      （'第三方费用'），用户点头才提交；**不许静默通过**（P1 rerollGate 同款纪律）。
//      没有确认票通道 ⇒ 拒（fail-closed），不"当作已同意"。
//      **去重（2026-12-08 用户裁决）**：主确认票已含'第三方费用'时，配额闸**不再重复弹**
//      同一动作（同一动作对同一 generation 问两遍＝重复弹窗）。这不是"静默放行"——人工
//      已对'第三方费用'点过头（主票），这里只是不重复问；票面/日志明标"已由主票覆盖"留痕。
//      主票未含'第三方费用'（如 voice 只'出网'）时照旧弹第二道。
//   ② 未观测不猜数：显存闸走 createAdmission.decide（观测四级链 nvml → nvidia-smi →
//      /system_stats → unobserved）；全不可用 ⇒ compute 快照自动落 unobserved ⇒
//      reserve 退化为"互斥组串行"（cap=1），绝不按 0 放行。自报侧（:8188 是 0.46.0-fake，
//      其显存数不可用作准入依据）⇒ 生产装配**不注入** systemStats 探针（见 fleet-prod.mjs）。
//   ③ grant 生命周期闭环：decide 给 grant ⇒ mark submitting；工具线 finally 里 release
//      （提交失败/异常/取消都走到）。闸没给 grant（admission 未注入）⇒ 明说跳过，不假装已准入。
//   ④ null 会话不进配额闸：配额是**每会话语义**（media_quota 域按 sessionId 分桶），
//      sessionId=null 的调用（判据/无会话工具行）⇒ 配额闸明说跳过，不拿 'ses' 兜底把
//      两个会话搅成一个桶。显存闸是设备全局的，与 sessionId 无关，照常评估。
'use strict';
import { fail } from '../tools/schema.mjs';

/**
 * @param {object} deps
 * @param {object} deps.kernel          createMediaKernel 产物（quota/clock/log）
 * @param {() => object|null} [deps.getAdmission]  createAdmission 产物读取器（index.mjs 装配后才有；
 *        **调用时现取**——kernel 构造在前、fleet/admission 注入在后，构造期读一次会永远 null）
 * @param {(l:string,t:string)=>void} [deps.log]
 */
export function createSubmissionGate(deps = {}) {
  const kernel = deps.kernel;
  if (!kernel || !kernel.quota || typeof kernel.quota.admit !== 'function') {
    throw fail('DEPENDENCY_MISSING', 'submissionGate 需要 kernel.quota（QuotaGuard）', { reasons: ['missing:quota'] });
  }
  const log = deps.log || (() => {});
  const getAdmission = typeof deps.getAdmission === 'function' ? deps.getAdmission : () => deps.admission ?? null;
  let warnedNoAdmission = false;   // 显存闸缺席只响亮一次（每次生成都刷 warn 会把日志淹了）

  /**
   * generate 提交前的一道闸（工具线在**确认票消费之后、账本落行之前**调用——
   * 拒了就不留 queued 行，与 m0_ledgers 的"pre-submit 拒绝不进分母"同口径）。
   * @param {{sessionId:string|null, spec:object, estimate:object, provider:string,
   *          runId:string, idemKey:string, ticketId?:string,
   *          requestApproval?:(detail:object)=>Promise<any>}} o
   * @returns {Promise<{grant:any|null, quotaAsk:boolean, quotaAskCoveredByMain:boolean, quotaSkipped:boolean, vramSkipped:boolean, why:string|null}>}
   *   throw QUOTA/VRAM_DENIED/BAD_SPEC ⇒ 工具线原码透传（提交没发生、账本没落行）。
   */
  async function admissionGate(o = {}) {
    const { sessionId, spec, estimate, provider, runId, idemKey } = o;
    const out = { grant: null, quotaAsk: false, quotaSkipped: false, vramSkipped: false, why: null };

    // ── 闸一：配额准入（paused/并发/日重跑/1.2× 全在 QuotaGuard.admit 里机判）──
    if (!sessionId) {
      out.quotaSkipped = true;   // 口径④：无会话 ⇒ 配额闸跳过（明说，不拿 'ses' 兜底）
    } else {
      const verdict = await kernel.quota.admit({ sessionId, spec, estimate, provider, runId, rerun: false });
      if (!verdict.allowed) throw fail('QUOTA', verdict.why || '配额拒绝', { reasons: verdict.reasons || ['quota_denied'], options: verdict.options, nextAction: verdict.nextAction });
      if (verdict.ask) {
        // 去重（2026-12-08 用户裁决）：主确认票已含'第三方费用'⇒ 不重复弹同一动作。
        // 人工已对'第三方费用'点过头（主票），这里只留痕不再问；主票未含则照旧弹。
        const mainCovers = Array.isArray(o.mainActions) && o.mainActions.includes('第三方费用');
        if (mainCovers) {
          out.quotaAsk = true;
          out.quotaAskCoveredByMain = true;
          out.why = verdict.why ?? null;
          log('stat', `配额 ask 已由主确认票覆盖（主票含'第三方费用'），免第二道：session=${sessionId} run=${runId}（${verdict.why}）`);
        } else {
          // ask ≠ 放行：交确认票（'第三方费用'——配额越界就是要不要多烧钱的人工决定）。
          if (typeof o.requestApproval !== 'function') {
            throw fail('QUOTA', `配额要求人工确认（${verdict.why}）但没有确认票通道 ⇒ 拒绝提交（不静默放行）`, { reasons: ['ask_without_approval_channel'], options: verdict.options });
          }
          const approved = await o.requestApproval({
            tool: 'media_generate', quotaAsk: true, why: verdict.why, projection: verdict.projection,
            ticketId: o.ticketId ?? null, runId, sessionId, provider,
          });
          if (approved !== true && approved?.approved !== true) {
            throw fail('QUOTA', `配额确认未通过（${verdict.why}）⇒ 不提交（在途作业不取消，新提交一律拒）`, { reasons: ['quota_ask_denied'], options: verdict.options });
          }
          out.quotaAsk = true;
          out.why = verdict.why ?? null;
          log('warn', `配额 ask 经确认票放行：session=${sessionId} run=${runId}（${verdict.why}）`);
        }
      } else {
        out.why = verdict.why ?? null;
      }
      // 在途登记（配额并发计数的事实源；工具线 finally 里 markIdle 收）
      await kernel.quota.markActive({ sessionId, runId, provider });
    }

    // ── 闸二：显存准入（观测四级链 → 悲观预留；未观测 ⇒ 串行，不猜数）──
    const admission = getAdmission();
    if (admission && typeof admission.decide === 'function') {
      const peakMiB = estimate?.peakMiB ?? null;
      const d = await admission.decide({
        provider, model: spec?.model ?? null, runId,
        peakMiB: Number.isFinite(peakMiB) && peakMiB > 0 ? peakMiB : undefined,
        exclusiveGroup: provider ?? null,   // 同 provider 同组：ComfyUI 单实例内部串行 ⇒ 实例数＝并行度
      });
      if (!d.admitted) {
        // decide 不抛：VRAM_DENIED/串行满/BAD_SPEC 都在 code 里 —— 原码透传，票面给三选一。
        throw fail(d.code || 'VRAM_DENIED', d.reason || '显存准入拒绝', { reasons: d.reasons || ['vram_denied'], options: d.options, nextAction: d.nextAction });
      }
      out.grant = d.grant || null;
      if (out.grant && typeof admission.mark === 'function') {
        try { admission.mark(out.grant, 'submitting'); } catch (e) { log('warn', `grant mark submitting 失败（不拦提交，账上可见）：${e?.message || e}`); }
      }
    } else {
      out.vramSkipped = true;
      if (!warnedNoAdmission) {
        warnedNoAdmission = true;
        log('warn', '显存准入未注入（admission.decide 缺席）⇒ 生成跳过显存闸（明说跳过，不猜数、不假装已准入）');
      }
    }

    return out;
  }

  /**
   * 生成成功后的扣费（工具线在 settle 前调用；失败路径**不扣**——消耗没发生，
   * chargeFailedRerun 的"失败回队重跑也计"语义归 reroll 线，这里只管成功扣费）。
   * idemKey 去重在 QuotaGuard 内（在途 Promise 串行化），不复制。
   */
  async function chargeSuccess({ sessionId, idemKey, usage, runId, provider, rerun = false } = {}) {
    if (!sessionId || !idemKey) return null;
    try {
      return await kernel.quota.charge({ sessionId, idemKey, usage: usage || {}, runId, provider, rerun });
    } catch (e) {
      // 扣费失败不推翻生成结论（产物已落库），但必须响亮——两本账缺一本就是坏账。
      log('error', `quota.charge 失败（生成结论不变，账上缺这笔扣费）：run=${runId} ${e?.message || e}`);
      return null;
    }
  }

  /** 在途销账（工具线 finally：成功/失败/取消都走到；markIdle 只删自家 runId，幂等）。 */
  async function markIdle({ sessionId, runId } = {}) {
    if (!sessionId || !runId) return;
    try { await kernel.quota.markIdle({ sessionId, runId }); } catch (e) { log('warn', `quota.markIdle 失败（不拦结论）：${e?.message || e}`); }
  }

  /** grant 的 finally 出口（提交失败/异常/取消都走到；release 幂等，TTL 只兜崩溃）。 */
  function releaseGrant(grant) {
    if (!grant) return;
    const admission = getAdmission();
    if (!admission || typeof admission.release !== 'function') return;
    try { admission.release(grant); } catch (e) { log('warn', `grant release 失败（TTL 兜底会收）：${e?.message || e}`); }
  }

  return { admissionGate, chargeSuccess, markIdle, releaseGrant };
}