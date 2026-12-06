// 六张 storageDomain 的声明（§2.6 域清单落成代码）
// ────────────────────────────────────────────────────────────────────────────
// 宿主里由 `src/index.mjs` 拿去 `ctx.storageDomain.defineDomain(...).open()`；
// 判据侧 `tools/accept/lib/domains.mjs` 有一份同形状的对照物（`name/version/layout/global/tables`），
// 两边靠 M0 的落库断言锁住，不靠人眼对齐。
//
// 归属：`runs` / `stats` 两本账的**写入语义**在账本线（`src/ledgers/**`），这里只声明域；
// `assets` / `models` / `services` / `quota` 四张辅助域由 core 读写（落库闸门、模型对账、
// 墓碑与回收站、出网审计、配额护栏）。
'use strict';

export const DOMAIN_SPECS = Object.freeze({
  runs: { name: 'media_runs', version: 1, layout: 'per-record', global: { seq: 0, lastReconcileAt: 0 }, tables: ['runs', 'archive'] },
  stats: { name: 'media_stats', version: 1, layout: 'per-record', global: { seq: 0 }, tables: ['events', 'agg'] },
  assets: { name: 'media_assets', version: 1, layout: 'per-record', global: { indexVersion: 0 }, tables: ['manifests', 'bySession', 'deleted'] },
  models: { name: 'media_models', version: 1, layout: 'per-record', global: { lastProbeAt: 0 }, tables: ['refs', 'origins'] },
  services: { name: 'media_services', version: 1, layout: 'single', global: { bootId: '' }, tables: ['services', 'egress_log'] },
  quota: { name: 'media_quota', version: 1, layout: 'single', global: { day: '' }, tables: ['sessions', 'hosts'] },
});

/** 六张域的名字（自检用：注册表少一张就是配错）。 */
export const DOMAIN_KEYS = Object.freeze(Object.keys(DOMAIN_SPECS));

/**
 * 把声明变成可读的建域参数（宿主 `defineDomain` 直接吃）。
 * @param {string} key `runs|stats|assets|models|services|quota`
 */
export function domainSpecFor(key) {
  const spec = DOMAIN_SPECS[key];
  if (!spec) throw new Error(`未知域：${key}（可选 ${DOMAIN_KEYS.join('/')}）`);
  return { ...spec, global: { ...spec.global }, tables: [...spec.tables] };
}
