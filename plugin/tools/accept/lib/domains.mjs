// 八张域的声明（照 design-implementation.md §2.6 域清单 + P1-5 review 追加域 + W4 scenes 域，
// 一字不差地落成代码）
// ────────────────────────────────────────────────────────────────────────────
// 判据脚本用它开"每用例独立 DSH_HOME"下的两本账 + 四张辅助域。宿主真实现里换成
// `ctx.storageDomain.defineDomain(...)` 即可，**spec 形状一致**（name/version/layout/
// global/tables），所以这份声明可以直接被 Lane 抄进 core。
'use strict';
import path from 'node:path';
import { openDomain } from './store_fake.mjs';

export const DOMAIN_SPECS = {
  runs: { name: 'media_runs', version: 1, layout: 'per-record', global: { seq: 0, lastReconcileAt: 0 }, tables: ['runs', 'archive'] },
  stats: { name: 'media_stats', version: 1, layout: 'per-record', global: { seq: 0 }, tables: ['events', 'agg'] },
  assets: { name: 'media_assets', version: 1, layout: 'per-record', global: { indexVersion: 0 }, tables: ['manifests', 'bySession', 'deleted', 'by_scene', 'by_role'] },
  models: { name: 'media_models', version: 1, layout: 'per-record', global: { lastProbeAt: 0 }, tables: ['refs', 'origins'] },
  services: { name: 'media_services', version: 1, layout: 'single', global: { bootId: '' }, tables: ['services', 'egress_log'] },
  quota: { name: 'media_quota', version: 1, layout: 'single', global: { day: '' }, tables: ['sessions', 'hosts'] },
  // P1-5（2026-12-08）：评审记录持久化（与 src/core/domains.mjs 的 review 域同形状）。
  review: { name: 'media_review', version: 1, layout: 'per-record', global: { lastHydrateAt: 0 }, tables: ['records'] },
  // 2026-12-09 W4：场景创作状态机域（与 src/index.mjs 的 SCENES_SPEC 同形状）。
  scenes: { name: 'media_scenes', version: 1, layout: 'per-record', global: { seq: 0 }, tables: ['scenes'] },
};

/** §23.3-5 的 StatEvent.kind（2026-12-09 W4：+scene 场景归因维度；唯一之家在 src/ledgers/vocab.mjs，判据经 lib/vocab.mjs 取词；此处为参照副本）。 */
export const STAT_KINDS = [
  'submit', 'start', 'firstbyte', 'settle', 'cancel', 'queue_wait', 'vram_grant', 'quota',
  'egress', 'card_shown', 'card_act', 'acl_denied', 'consent', 'publish', 'purge', 'scene',
];

/** §2.2/M0-06 的 FailureCode 参照副本（唯一之家在 dsh-media-core/src/ledgers/vocab.mjs，判据经 lib/vocab.mjs 取词；
 *  此处仅参照，NVML_UNAVAILABLE 是观测态，**不在**此列。M3 增 COMPOSE_NO_FFMPEG 2026-12-06，随 vocab 同步）。 */
export const FAILURE_CODES = [
  'NODE_MISSING', 'MODEL_MISSING', 'RECIPE_DRIFT', 'OOM', 'VRAM_DENIED', 'TIMEOUT', 'AUTH', 'RATE_LIMIT',
  'MANAGER_DENIED', 'MANAGER_DISABLED', 'PROXY_TLS', 'BAD_SPEC', 'DEPENDENCY_MISSING', 'EGRESS_DENIED',
  'NO_CONTROLLER', 'CONSENT_MISSING', 'GHOST_ASSET', 'PUBLISH_BLOCKED', 'QUOTA',
  'COMPOSE_NO_FFMPEG',
];

export const OBSERVATION_STATES = ['NVML_UNAVAILABLE'];

/** 打开一个 home 下的六张域。 */
export function makeDomains(home, { dir } = {}) {
  const root = dir || path.join(home.data, 'domains');
  const out = {};
  for (const [k, spec] of Object.entries(DOMAIN_SPECS)) {
    out[k] = openDomain({ ...spec, dir: path.join(root, spec.name) });
  }
  out.__root = root;
  return out;
}
