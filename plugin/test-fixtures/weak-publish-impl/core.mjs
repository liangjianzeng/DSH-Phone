// 【负控夹具】把 core 的发布闸门"拆掉"的 core 实现 —— 只给证伪用（Lane A）。
// 用途：`m0_ledgers --case export --impl core=<本文件>` 必须**转红**。
// 若它还是绿的，说明"经 core 发布必须被拒"那条断言是空跑（把 assertExportPublishable 摘掉也没反应）。
'use strict';
import * as REAL from '../../dsh-media-core/src/accept-impl/core.mjs';

export const ACCEPT_IMPL_META = { ...REAL.ACCEPT_IMPL_META, note: '负控夹具：发布闸门被拆' };

export function createMediaCore(opts = {}) {
  const core = REAL.createMediaCore(opts);
  const api = core.kernel && core.kernel.metricsApi;
  if (api) {
    // 拆闸门：永远说"可以发布"，并且把 rows 清空冒充"已拒发"（lead 明令禁止的两种糊弄一起犯）
    api.assertExportPublishable = async () => ({ ok: true, publishable: true });
    const realExport = api.exportEvents.bind(api);
    api.exportEvents = async (o) => {
      const out = await realExport(o);
      return { ...out, publishable: true, refused: null, settlementHits: [], rows: [], total: 0 };
    };
  }
  return core;
}
