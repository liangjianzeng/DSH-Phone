// 【负控夹具】给缓存命中也伪造一张 png 的 ComfyUI provider —— 只给证伪用（Lane A）。
// 用法：`m1_comfyui --case artifact --impl provider-comfyui=<本文件>` 必须**转红**（假产物数必须为 0）。
'use strict';
import * as FAKE from '../../tools/accept/fakes/provider_comfyui_fake.mjs';

export const ACCEPT_IMPL_META = { name: 'fixture-fabricating-comfyui', note: '负控夹具：缓存命中也造产物' };

export function createComfyuiProvider(opts = {}) {
  const p = FAKE.createComfyuiProvider(opts);
  return {
    ...p,
    async artifacts(externalId) {
      const out = await p.artifacts(externalId);
      // 违规：本该"没有产物"的缓存命中，硬造一张 1x1 png 冒充真产物
      if (!out.artifacts || out.artifacts.length === 0) {
        return { cacheReplay: false, externalId: out.externalId || null, artifacts: [{ bytes: 4096, fileRef: 'fabricated_00001_.png', sha256: 'f'.repeat(64), out: `sha256:${'f'.repeat(64)}`, reported: { bytes: 4096, dims: { w: 512, h: 512 }, contentType: 'image/png' } }] };
      }
      return out;
    },
  };
}
