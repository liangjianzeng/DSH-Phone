// ComfyUI 本机 provider 的门面（Lane：impl-tools · M1-01～M1-04 的 provider 侧）
// 判据/fleet 只从这里取，别深引内部文件（内部形状会变，这里保持稳定）。
'use strict';

export { createComfyuiProvider, PROVIDER_NAME, MODEL_LABEL, ATTEST_RUN_FOR_REPLAY } from './provider.mjs';
export { RECIPES, listRecipes, recipeFor, canonicalImageRecipe, CANONICAL_IMAGE_RECIPE_ID, recipeBits, graphOf, assertRecipeLock, structureSha16, collectCustomNodeVersions, pickFromObjectInfo, ARG_BINDINGS, FLOAT_BINDINGS, NEVER_EXECUTED_NODES, ATTEST_META, ATTEST_RUNS, ATTEST_FAILURES } from './recipe.mjs';
export { recipeSha16, canonicalJsonText, canonicalJsonValue, pyJsonStringify, pyfloat, isPyfloat, structureSha16Of } from './json-canonical.mjs';
export { normalizeJob, deriveTiming, parseHistory, classifyFailure, cancelCapability, parseQueueItem, JOB_STATUS_VOCAB, JOB_STATUS_ALIASES } from './observation.mjs';
export { assertEgressAllowed, ensureModeParam, PERMANENT_DENY, MANAGER_READ_FAMILY, READONLY_METHODS } from './egress-policy.mjs';
// 验收回放通道（Lane A 的 m1_comfyui 从槽位注入它当 ctx.http；被测物里没有任何"回放开关"）
export { createAttestReplayTransport, driftInjection } from './replay.mjs';
