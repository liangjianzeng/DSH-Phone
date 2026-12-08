/**
 * `src/admission/**` 的门面（也是验收契约 `CANDIDATES.admission` 的第一候选路径）。
 *
 * 归属：M1-08 显存准入 + 配额护栏（lead 2026-12-04 派给 core 线）。
 * 这里**只有 re-export**，不放逻辑 —— 逻辑分三处，各有唯一之家：
 *  · `observe.mjs`  四级降级（NVML → nvidia-smi → ComfyUI 自报 → unobserved）+ 分母对账 + 归因守卫
 *  · `estimate.mjs` 数值纪律（NaN 不静默过）+ usage per-field source + 1.2× 护栏 + 账本事件数机判
 *  · `../core/admission.mjs` grant 状态机与悲观扣水位（§2.9 的 `compute` 对象本体）
 */
export * from './observe.mjs';
export * from './estimate.mjs';
export { createAdmission, ADMISSION_METHODS } from '../accept-impl/admission.mjs';
