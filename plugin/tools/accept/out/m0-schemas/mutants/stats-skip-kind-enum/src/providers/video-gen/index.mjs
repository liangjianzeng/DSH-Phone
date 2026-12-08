// 视频生成 provider（M3）的门面：h3（MiniMax-H3 fl2va，全核心节点）与 LTX-2.5（nvfp4，comfy_extras）双引擎。
// 判据/fleet/注册只从这里取，别深引内部文件（内部形状会变，这里保持稳定）。
// 纪律与 comfyui provider 同源：compile 纯翻译零出网；出网唯一口 = ctx.http 过 assertEgressAllowed；
// 三重锁（结构 sha + comfyCommit + customNodeVersions）不符 ⇒ RECIPE_DRIFT/NODE_MISSING，POST 前就拒；
// 未观测量报 null 不报 0（GB10 NVML 掉线 ⇒ vramProfile/vramPeakMiB 恒 null）。
'use strict';

export { createVideoProvider, PROVIDER_NAME, MODEL_LABEL, createProvider } from './provider.mjs';
export {
  VIDEO_RECIPES,
  listVideoRecipes,
  videoRecipeFor,
  videoRecipeBits,
  H3_ARG_BINDINGS,
  LTX_ARG_BINDINGS,
  H3_FLOAT_BINDINGS,
  LTX_FLOAT_BINDINGS,
  DEFAULT_RESOLUTION,
  H3_FLOAT_LITERALS,
  LTX_FLOAT_LITERALS,
} from './recipe.mjs';
export {
  H3_FRAME_GRID,
  LTX_LENGTH_GRID,
  DIM_GRID,
  H3_ADAPT_CANVAS,
  floorToGrid,
  h3FramesDown,
  ltxLengthDown,
  snapResolution,
  framesForDuration,
} from './grid.mjs';