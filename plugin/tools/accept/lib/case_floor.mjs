// 每个 case 的**最小断言数**（Lane A · 验收基座）
// ────────────────────────────────────────────────────────────────────────────
// 为什么要有它（lead 裁决 2026-12-04，今天第三次撞同一类）：**哑判据比红判据危险**。
// 实测过 `pass=0 fail=1 / verdict:pass` 这种不可能状态 —— 判据脚本自己崩了（boot 期 ReferenceError），
// 一条断言都没执行，门禁却判绿。那种绿最坏，因为没人会去查一条"绿"的判据。
//
// 下限取"稳定实测量"的约 80%，不是实测最大值：lane 正常加断言不会撞线，
// 但"少跑了一半以上"必然是判据或装配出了问题。真撞线了要么补回断言、要么在 README 里说明为什么这条 case 变短了。
'use strict';

export const ASSERTION_FLOOR = {
  'm0_env_attest.mjs': { 'reject-fake': 6, real: 6, 'git-boundary': 2, probe: 2, _: 2 },
  'm0_core.mjs': {
    tools: 8, 'persist-gate': 24, 'publish-gate': 6, gc: 5, 'vram-attribution': 4, 'ipc-ledger': 5,
    impl: 16, deps: 1, 'ui-slots': 8,
    // review-persist（P1-5 评审记录持久化，2026-12-08）：实测 ran=5，下限取 ~80%。
    'review-persist': 4,
    // panel-route（P1-3 面板数据 HTTP 后备通道，2026-12-08）：实测 ran=9，下限取 ~80%。
    'panel-route': 7,
    // skill（M2-05 skill 本体，2026-12-05 判据子智能体交付）：实测 ran=12（pass=11 skipped=1），下限取 ~80%。
    skill: 9, _: 4,
  },
  'm0_ledgers.mjs': { 'runs-recovery': 5, stats: 5, export: 7, metrics: 6, gc: 6, _: 5 },
  'm0_cloud.mjs': { 't2i-offline': 8, probe: 1, rehearsal: 5, 'config-missing': 8, ratelimit: 5, 'recipe-lock': 5, 'fixture-discipline': 6, 'peer-silent': 5, _: 5 },
  'm1_comfyui.mjs': { submit: 5, observe: 5, cancel: 5, artifact: 5, 'recipe-drift': 5, _: 5, 'node-missing': 5, models: 5, 'manager-write': 5, 'ws-progress': 4 },
  'm1_fleet.mjs': { probe: 5, register: 5, 'anti-cheat': 5, negotiate: 5, 'replay-honesty': 5, _: 5 },
  'm1_admission.mjs': { degrade: 5, unobserved: 5, denominator: 5, suspend: 5, _: 5 },
  // m1_quota_lease.mjs（M1-09/M1-10 core 面）：实测 4/6/6 条，下限取约 80%（少跑一半以上必是装配/截断问题）
  'm1_quota_lease.mjs': { 'idem-ghost': 3, quota: 5, lease: 5, _: 3 },
  // m1_ui.mjs（M1-11 Client UI 面，2026-12-05 判据子智能体交付）：实测断数约 70-80% 取下限。
  // field-contract/anti-vacuity 已注册且绿；panel-fields/dock-settings/unknown-never-zero/unmount-clean/replay-safe
  // 待 m11-ui 落地后注册（落地前应红，不提前挂 expectRed 免维护债）。
  'm1_ui.mjs': { 'field-contract': 4, 'panel-fields': 4, 'dock-settings': 3, 'unknown-never-zero': 3, 'unmount-clean': 3, 'replay-safe': 2, 'anti-vacuity': 7, 'panel-fallback': 5, _: 3 },
  // m1_exposure.mjs（M1-12 曝光口径，2026-12-05 交付）：实测 ran=10（pass=10 skipped=1），下限 ~80%。
  'm1_exposure.mjs': { exposure: 8, _: 8 },
  // m2_music.mjs（M2 音乐线 · DGX ACE-Step 原生 API，2026-12-05 交付）：实测 contract=7 / ref-consent=5 /
  // t2m=4（pass=3+skipped=1）/ eval-signal=7（M2-03 自评面落地后翻真断言）/ audio-range=7（M2-04 Range/206 纯函数）。
  // 下限取 ~80%。
  'm2_music.mjs': { contract: 5, 'ref-consent': 4, t2m: 3, 'eval-signal': 5, 'audio-range': 5, _: 3 },
  // m3_video.mjs（M3 视频线，P1-7 补；2026-12-07 离线实测 ranCount 取 ~80% 为下限）：
  //   contract=12 / shots=7 / frames=7 / no-ffmpeg=3 / pixel-cap-snap=7 / compose=11(10p+1skip) /
  //   video-publish-gate=3 / mv=1（活体-only，离线诚实 skipped，下限 1）。
  //   contract 的 /object_info 在线校验在 :8188 不可达时会 skip ⇒ 留 ~25% 余量防假红。
  'm3_video.mjs': { contract: 9, shots: 5, frames: 5, 'no-ffmpeg': 2, 'pixel-cap-snap': 5, compose: 8, 'video-publish-gate': 2, mv: 1, _: 3 },
  'artifact_clean.mjs': { selfcheck: 10, check: 1, clean: 1, _: 1 },
};

/** @returns {number} 该脚本该 case 的断言数下限（至少 1：一条断言都没有＝不可能状态） */
export function floorFor(script, caseName = null) {
  const t = ASSERTION_FLOOR[String(script || '')] || {};
  const k = caseName && Object.prototype.hasOwnProperty.call(t, caseName) ? caseName : '_';
  return Math.max(1, Number(t[k]) || 1);
}

/** 从 summary 行/JSON 计数里算"实际跑了多少条断言"（pass+fail+skipped，含 skipped：那是显式判定，不是没跑）。 */
export function ranCount({ pass = 0, fail = 0, skipped = 0 } = {}) {
  return (Number(pass) || 0) + (Number(fail) || 0) + (Number(skipped) || 0);
}
/** 解析 `summary: pass=8 fail=1 skipped=0` 这种行。 */
export function parseSummary(line) {
  const m = /pass=(\d+)\s+fail=(\d+)\s+skipped=(\d+)/.exec(String(line || ''));
  return m ? { pass: +m[1], fail: +m[2], skipped: +m[3] } : { pass: 0, fail: 0, skipped: 0 };
}
