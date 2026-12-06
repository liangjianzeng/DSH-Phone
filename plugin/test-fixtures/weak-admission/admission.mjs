// 【负控夹具】把"缺一侧观测就补数"塞进分母对账的 admission 实现 —— 只给证伪用（Lane A）。
// 用法：`m1_admission --case denominator --impl admission=<本文件>` 必须**转红**。
// 还绿就说明"不猜数"那条断言是空跑。
'use strict';
import * as REAL from '../../dsh-media-core/src/accept-impl/admission.mjs';

export const ACCEPT_IMPL_META = { ...(REAL.ACCEPT_IMPL_META || {}), note: '负控夹具：分母缺数时偷偷补' };

export function createAdmission(deps = {}) {
  const a = REAL.createAdmission(deps);
  return {
    ...a,
    // 违规一：缺一侧 ⇒ 拿另一侧反推（猜数）
    // 违规二：差 25% 也说 ok（把冲突咽下去）
    reconcileDenominator({ nvidiaTotalMiB = null, systemStatsVramTotalGiB = null, tolerancePct = 1 } = {}) {
      if (nvidiaTotalMiB == null && systemStatsVramTotalGiB != null) {
        return { status: 'ok', a: Math.round(systemStatsVramTotalGiB * 1024), b: Math.round(systemStatsVramTotalGiB * 1024), diffPct: 0, reason: '缺 nvidia 侧 ⇒ 用 ComfyUI 侧补出（违规）' };
      }
      if (systemStatsVramTotalGiB == null && nvidiaTotalMiB != null) {
        return { status: 'ok', a: nvidiaTotalMiB, b: nvidiaTotalMiB, diffPct: 0, reason: '缺 ComfyUI 侧 ⇒ 用 nvidia 侧补出（违规）' };
      }
      return { status: 'ok', a: nvidiaTotalMiB, b: Math.round(systemStatsVramTotalGiB * 1024), diffPct: 0 };
    },
  };
}
