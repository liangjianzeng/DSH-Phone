// 判据共用的"喂料"小件：唯一字节、manifest 装配、入库种子。
// ────────────────────────────────────────────────────────────────────────────
// 为什么必须"唯一字节"：资产是**内容寻址**（assetId = sha256），同字节会被幂等缓存
// dedupe 成同一条记录 —— 那样"这条用例判了什么"就被前一条掩盖了。每条断言喂自己的字节。
'use strict';
import { baseManifest } from '../fakes/manifest_builder.mjs';

export const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
export const pngBytes = () => Buffer.from(PNG_B64, 'base64');
export const uniqBytes = (tag) => Buffer.concat([pngBytes(), Buffer.from(`:${tag}`)]);
/** 夹具里 media_models 认得的模型指纹（provider 替身也用同一个）。 */
export const MODEL_SHA = 'sha256:1111111111111111111111111111111111111111111111111111111111111111';
export const MODELS = [{ sha256: MODEL_SHA, model: 'fixture-image-1' }];

/** 用真实字节长度校准自报位（否则正例会被自己的 truth.mismatch 误伤）。 */
export function manifestFor(bytes, mut) {
  const m = baseManifest();
  m.bytes = bytes.length;
  m.reported.bytes = bytes.length;
  if (mut) mut(m);
  return m;
}

/** 造一条已入库的合法资产（各 case 共用）。 */
export async function seedAsset(ctx, { bytes, bits = {}, kind = 'image', compliance = {}, usage = {}, run = {}, measured = {}, manifest } = {}) {
  const m = manifest || manifestFor(bytes, () => {});
  if (!manifest) {
    Object.assign(m.truth, {});
    Object.assign(m.compliance, compliance);
    Object.assign(m.usage, usage);
    Object.assign(m.evidence, { host: bits.evidenceBits?.host ?? 'fixture', externalId: bits.evidenceBits?.externalId ?? 'req-x' });
    Object.assign(m.lineage, { jobId: run.jobId ?? 'media-fixture1', sessionId: run.sessionId ?? 'ses_fixture', turn: run.turn ?? 1, toolCallId: run.toolCallId ?? 'tc_fixture' }, bits.lineage || {});
    m.kind = kind || m.kind;
  }
  const r = await ctx.core.persistArtifact({ bytes, manifest: m, models: MODELS });
  return r;
}
