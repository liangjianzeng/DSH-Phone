// 八张 storageDomain 的声明（§2.6 域清单落成代码；config/review 两张是清单外的追加域）
// ────────────────────────────────────────────────────────────────────────────
// 宿主里由 `src/index.mjs` 拿去 `ctx.storageDomain.defineDomain(...).open()`；
// 判据侧 `tools/accept/lib/domains.mjs` 有一份同形状的对照物（`name/version/layout/global/tables`），
// 两边靠 M0 的落库断言锁住，不靠人眼对齐。
//
// 归属：`runs` / `stats` 两本账的**写入语义**在账本线（`src/ledgers/**`），这里只声明域；
// `assets` / `models` / `services` / `quota` 四张辅助域由 core 读写（落库闸门、模型对账、
// 墓碑与回收站、出网审计、配额护栏）；`config` 是图形化配置层（功能 B，2026-12-07）：
// provider/模型登记的运行时真值源，GUI 保存即写域＋当场重注册（免重启），启动时域优先、
// cordis.patch.yml 兜底引导。密钥本体**不进域**（只存 ctx.credentials 的键名）。
'use strict';

export const DOMAIN_SPECS = Object.freeze({
  runs: { name: 'media_runs', version: 1, layout: 'per-record', global: { seq: 0, lastReconcileAt: 0 }, tables: ['runs', 'archive'] },
  stats: { name: 'media_stats', version: 1, layout: 'per-record', global: { seq: 0 }, tables: ['events', 'agg'] },
  // W1（2026-12-09，场景创作 §5.10「一库双索引」）：assets 域增 by_scene/by_role 两张二级索引表
  // （per-record 同构于 bySession：键＝sceneId/role，值＝{assetIds:[]}）。表名是**物理名**
  // （snake_case）——真宿主 UNIT_NAME_RE `^[a-z][a-z0-9_]*$` 拒大写，storage-adapter 的
  // PHYSICAL_TABLE 只映射了 bySession；逻辑名 byScene/byRole 活在 API 面（asset-index.mjs 的
  // ASSET_INDEX_TABLES/listByRole/listByScene）。store.mjs 接线：
  //   bySceneTable: T('assets','by_scene')、byRoleTable: T('assets','by_role')。
  // additive 纪律：存量域重开即补建两张表（不重写字节）；索引未接时 core 如实报 indexSkipped。
  assets: { name: 'media_assets', version: 1, layout: 'per-record', global: { indexVersion: 0 }, tables: ['manifests', 'bySession', 'deleted', 'by_scene', 'by_role'] },
  models: { name: 'media_models', version: 1, layout: 'per-record', global: { lastProbeAt: 0 }, tables: ['refs', 'origins'] },
  services: { name: 'media_services', version: 1, layout: 'single', global: { bootId: '' }, tables: ['services', 'egress_log'] },
  quota: { name: 'media_quota', version: 1, layout: 'single', global: { day: '' }, tables: ['sessions', 'hosts'] },
  // 功能 B（2026-12-07）：图形化配置层。single 布局（配置是单部署单管理员的小对象，
  // 整文档重写可接受）；entries 表按 `${kind}:${name}` 存 provider/model 登记，
  // global.credentialKeys 只存凭据键名（密钥本体走 ctx.credentials，永不落盘明文）。
  config: { name: 'media_config', version: 1, layout: 'single', global: { credentialKeys: [] }, tables: ['entries'] },
  // P1-5（2026-12-08）：评审记录持久化。per-record 布局（一条 run 一行，写穿即 put，
  // 重启 hydrate 回来 ⇒ reroll 不拒）；records 表按 runId 存评审记录（spec 深快照 +
  // assetIds + reflow + __rounds）。global 只记 hydrate 时刻（对账用，不存记录本体）。
  review: { name: 'media_review', version: 1, layout: 'per-record', global: { lastHydrateAt: 0 }, tables: ['records'] },
});

/** 八张域的名字（自检用：注册表少一张就是配错）。 */
export const DOMAIN_KEYS = Object.freeze(Object.keys(DOMAIN_SPECS));

/**
 * 把声明变成可读的建域参数（宿主 `defineDomain` 直接吃）。
 * @param {string} key `runs|stats|assets|models|services|quota|config`
 */
export function domainSpecFor(key) {
  const spec = DOMAIN_SPECS[key];
  if (!spec) throw new Error(`未知域：${key}（可选 ${DOMAIN_KEYS.join('/')}）`);
  return { ...spec, global: { ...spec.global }, tables: [...spec.tables] };
}
