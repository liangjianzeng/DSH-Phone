// M1 共用 · **回放权威的单点入口**（Lane A）
// ────────────────────────────────────────────────────────────────────────────
// lead 裁决 2026-12-04：**单一权威在被测侧**（`dsh-media-core/src/providers/comfyui/replay.mjs`），
// 判据只负责提问，不负责定义"世界怎么回答"。本文件只做三件事，**不含任何响应映射**：
//   1) 从工具线指定的装配点 import（`src/accept-impl/comfyui.mjs` 再导出，同一份映射、同一份取证）；
//   2) 把 provider 通道的形状适配成 fleet / core 需要的形状（纯形状搬运，不改语义）；
//   3) 造**夹具反例**（throwingChannel / deadStore）—— 负控靠夹具数据构造，不靠会改语义的布尔开关。
// 这里**禁止**出现 `omitMode500` 那类"把真机形状改软"的开关：真机 `getlist` 不带 `?mode=` 就是 500，
// 谁把它改软谁就是在替被测物跳过事实（与放行开关同类，见 gate:反作弊后门 与其反证夹具）。
'use strict';

import {
  createAttestReplayTransport,
  driftInjection,
  recipeFor,
  RECIPES,
  structureSha16,
  recipeSha16,
} from '../../../dsh-media-core/src/accept-impl/comfyui.mjs';

export { driftInjection, recipeFor, RECIPES, structureSha16, recipeSha16 };

export const AUTHORITY = 'dsh-media-core/src/providers/comfyui/replay.mjs（经 src/accept-impl/comfyui.mjs 装配点）';

const BASE = 'http://127.0.0.1:8188';

/**
 * provider / fleet 共用的回放通道。
 * `t` 是被测侧的权威 transport；返回体额外给：
 *   `channel` —— 给 core 槽的 worker 形状通道（http/download/readTemp/tempDir）
 *   `requests` —— 实际打过的帧（判"未发出""第一步不是 /v2"用它，不信实现自述）
 *   `fleetTransport` —— fleet 槽要的 `{request({url,method}) → {status,body}}`
 */
export function attestChannel({ baseUrl = BASE } = {}) {
  const t = createAttestReplayTransport({ baseUrl });
  const toText = (res) => {
    if (res == null) return '';
    if (typeof res === 'string') return res;
    if (res.json != null) return JSON.stringify(res.json);
    if (res.bytes != null) return typeof res.bytes === 'string' ? res.bytes : '';
    return res.body ?? '';
  };
  const download = async ({ url, dest = null } = {}) => {
    const res = await t.http({ url, binary: true, dest });
    const bytes = res.bytes ?? (await (t.readTemp ? t.readTemp(res) : Promise.resolve('')));
    const text = typeof bytes === 'string' ? bytes : '';
    return {
      path: res.path || dest || null,
      fileRef: res.fileRef || res.headers?.['x-file'] || String(url).split('/').pop(),
      bytes: res.byteLength ?? Buffer.byteLength(text),
      sha256: res.sha256 ?? t.artifactSha256 ?? null,
      contentType: res.headers?.['content-type'] || 'application/octet-stream',
      timing: res.timing || {},
    };
  };
  return {
    transport: t,
    provenance: t.provenance || null,
    artifactSha256: t.artifactSha256 ?? null,
    calls: t.calls || [],
    channel: { http: t.http, download, readTemp: t.readTemp || null, tempDir: t.tempDir || null },
    fleetTransport: {
      __source: 'attest-replay(权威 transport 适配，无自有映射)',
      live: false,
      async request({ url, method = 'GET' } = {}) {
        const res = await t.http({ url, method });
        return { status: res.status, body: toText(res), headers: res.headers || {} };
      },
    },
    close: () => { try { t.close?.(); } catch { /* 临时目录清理失败不影响判定 */ } },
  };
}

/** 负控夹具：整条通道不可达（真抛 ECONNREFUSED，不是给被测物塞 force/skip 参数）。 */
export function throwingChannel(code = 'ECONNREFUSED', message = '夹具构造：通道不可达') {
  const e = () => { const err = new Error(`${message}`); err.code = code; throw err; };
  return {
    __source: 'fixture(counterexample)',
    live: false,
    http: e,
    download: e,
    request: e,
    readTemp: e,
    tempDir: null,
    close() {},
  };
}
