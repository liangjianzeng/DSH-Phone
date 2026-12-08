// 指标与导出面的 **core 侧接线**（M0-12 / M0-13）。
// ────────────────────────────────────────────────────────────────────────────
// 口径的唯一实现也在账本线（`src/ledgers/metrics.mjs` + `stats_ledger.exportEvents`）：
//   · FPYR 分母排除①提交前被拒五类 ②端侧感知/数据集 ③**CACHE_REPLAY 那条 run**；
//   · 评审耗时 ＝ `card_act.at − card_shown.at`，缺 `card_shown` 计"未曝光"不记 0，报 P50+P95；
//   · 取消率分子只数 `cancelledBy:'user'`，core 侧另列；
//   · 样本 < 50 只报数不判达标（对外材料不得承诺 ≤25 s 达成率）。
// core 在这里只补两件账本线不该管的事：
//   ① `card_shown` / `card_act` 的**写入者**是 core（Client 半不持 storageDomain，只能经 Host 方法回报"首次取用"）；
//   ② 结算类列名机检的**拒发**（账本线返回 `settlementHits` 供观测，core 侧对"对外发布"这条路径直接拒）。
'use strict';
import { PHYSICAL_COLUMNS } from '../ledgers/vocab.mjs';
import { err } from './errors.mjs';
import './vocabcheck.mjs';   // 加载期词表体检（缺词即起不来，见该文件注释）

/**
 * @param {object} deps
 * @param {ReturnType<import('./store.mjs').createStore>} deps.store 带 `ledgers`（账本本体）
 * @param {{telemetryEnabled?:boolean}} [deps.config] 遥测默认关闭（§6：不做后端偷传）
 */
export function createMetrics({ store, config = {} }) {
  // 注入形态两种都收：完整账本本体，或已把 metrics/exportEvents 挂在壳上的 asCoreStore()
  const ledgers = (typeof store.ledgers?.metrics === 'function' && typeof store.ledgers?.exportEvents === 'function')
    ? store.ledgers
    : (typeof store.metrics === 'function' && typeof store.exportEvents === 'function' ? store : null);
  if (!ledgers) {
    throw err('DEPENDENCY_MISSING', '指标与导出面必须来自账本线注入（store.ledgers.metrics / exportEvents）；core 不再自带第二份口径', {
      reasons: ['ledger_shell_missing:metrics'],
    });
  }

  /**
   * 导出面（M0-12）：**报而不拦**（与账本线 `stats_ledger.exportEvents` 同契约）。
   * 命中必须把毒行**与命中清单**原样吐回来，由判据自己数命中、自己判红；在这里抛错＝机检空跑
   * （"抛了就没有'抓到注入的结算字段'这回事了"——账本线注释原话，包装层不许反过来）。
   * 真正**拒发**只发生在两条路上：① `telemetry:true` 要把用量外发出去；② 对外承诺/发布前
   * 显式调 {@link assertExportPublishable}。
   */
  async function exportEvents({ since = 0, limit = 5000, telemetry } = {}) {
    const wantTelemetry = telemetry === true || config.telemetryEnabled === true;
    const out = await ledgers.exportEvents({ telemetry: wantTelemetry });
    const hits = [...(out.settlementHits || [])];
    const rows = (out.rows || []).filter((r) => (r.seq || 0) > since).slice(0, limit);
    return {
      ...out, rows, total: (out.rows || []).length,
      settlementHits: hits,
      outOfWhitelist: [...(out.outOfWhitelist || [])],
      // **拒绝放行 ≠ 销毁证词**（lead 2026-12-04 裁决）：命中时明确标"这份不能作为用量发布"，
      // 但行与命中一律原样带回 —— 判据要自己数命中数、自己下 verdict。
      refused: hits.length ? 'SETTLEMENT_FIELDS' : null,
      reason: hits.length ? '本项目无结算主体：命中结算类列名 ⇒ 拒绝作为"用量"放行（观测与证据仍原样给）' : null,
      publishable: hits.length === 0 && (out.outOfWhitelist || []).length === 0,
      // 真要外发（遥测开）是另一条路：那条**真拦**（本项目遥测默认关闭）
      exportRefused: wantTelemetry === true && hits.length > 0,
      refuseReason: wantTelemetry === true && hits.length ? `遥测外发被拒：导出列名含结算类字段 ${hits.map((h) => h?.key ?? h).join(', ')}` : null,
    };
  }

  /** 对外承诺 / 发布 / 外发之前必须过的一关：命中即抛（观测用的导出面不调它）。 */
  async function assertExportPublishable(o) {
    const out = o || (await exportEvents({ telemetry: false }));
    const hits = out.settlementHits || [];
    if (hits.length) {
      throw err('BAD_SPEC', `导出列名含结算类字段（本项目无结算主体），不得作为"用量"对外发布：${hits.map((h) => h?.key ?? h).join(', ')}`, {
        reasons: hits.map((h) => String(h?.key ?? h)), nextAction: '删掉写结算字段的写入方；观测面仍可原样导出这些行',
      });
    }
    const oow = out.outOfWhitelist || [];
    if (oow.length) {
      throw err('BAD_SPEC', `导出含物理量白名单外的列，不能作为用量发布：${oow.join(', ')}`, { reasons: oow.map((k) => `column:${k}`) });
    }
    return true;
  }

  /** §17.2 三口径（转发账本线，含 CACHE_REPLAY 排除）。 */
  const metrics = () => ledgers.metrics();

  /** 首次取用/评审动作的写入口（卡片侧经 Host 方法回报，不直写 storageDomain）。
 *  职责分工（lead 2026-12-05 裁决，消 m12-exposure 标出的双写隐患）：
 *   · `card_act`（评审动作 accept/reroll/…）——**只有本函数产**（tools 层不产评审动作），
 *     每动作一条，不做"每卡一次"去重（动作语义本就多条）。
 *   · `card_shown`（首次取用/曝光）——活写入口其实是 tools 层 `media_asset{get}` 的 emit
 *     （src/tools/index.mjs 写入侧去重，key=runId 优先退回 assetId）。本函数的 shown 分支
 *     当前**零调用方**（休眠），但为防将来客户端真来回报时绕过 tools 层去重、同一卡两条
 *     card_shown，这里加**同款去重**（同 key 语义：runId 优先；有界 Map 防长会话膨胀）。
 *     两条路径各自"每卡一次"，合起来仍不超"每卡一次"（同 key 只认第一条）。
 *  注意：这是写入侧的每卡一次保证，不是"真正首次可见渲染"的证明（可见性判定在浏览器侧）。 */
  const reportShownSeen = new Map();
  const REPORT_SHOWN_SEEN_MAX = 10_000;
  async function reportCard({ runId, action, sessionId, provider, scene, ts } = {}) {
    if (!runId) throw err('BAD_SPEC', 'reportCard 需要 runId（没有 runId 的卡片事件算不出评审耗时）', { reasons: ['missing:runId'] });
    const kind = action === 'shown' ? 'card_shown' : action === 'act' ? 'card_act' : null;
    if (!kind) throw err('BAD_SPEC', `reportCard 未知 action：${action}（只准 shown|act）`, { reasons: [`bad_enum:card_action=${action}`] });
    if (kind === 'card_shown') {
      // 写入侧每卡一次（与 tools 层 emit 同 key 语义：runId 即本函数唯一键——它强制 runId 必填）。
      if (reportShownSeen.has(runId)) {
        // 重复回报：不再 appendStat（账本保持每卡 1 条），返回 null 让调用方知道"已曝光过"。
        return null;
      }
      if (reportShownSeen.size >= REPORT_SHOWN_SEEN_MAX) {
        const oldest = reportShownSeen.keys().next().value;
        reportShownSeen.delete(oldest);
      }
      reportShownSeen.set(runId, ts ?? null);
    }
    return store.appendStat({ kind, runId, sessionId: sessionId ?? null, provider: provider ?? null, scene: scene ?? null, ts, actor: 'client', outcome: action });
  }

  return { exportEvents, assertExportPublishable, metrics, reportCard, recomputeAgg: () => store.recomputeAgg(), PHYSICAL_COLUMNS };
}
