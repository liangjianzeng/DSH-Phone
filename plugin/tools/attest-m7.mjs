#!/usr/bin/env node
// m7 attest 跑手（2026-12-09 h3 r2v 落地）：ComfyUI :8188 真跑，与 m5/m6 同口径
// （/upload/image + /prompt + /history 客户端 poll wall）。产物只为取证，不入资产库。
// 与 m6 的两点不同：
//   ① 图走**真 compile**（r2v 配方）——验 compile→图→引擎全链，不只验图字节；
//   ② prompt 带 <Picture 1> 标签——节点 description 明说参考条件化用同名标签
//      （"<Picture i> / <Video k> / <Audio j> reference conditioning … Use the same tags when prompting"）。
// 用法：node tools/attest-m7.mjs
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pyJsonStringify } from '../dsh-media-core/src/providers/comfyui/json-canonical.mjs';

const BASE = 'http://127.0.0.1:8188';
const REF_ASSET = '***'; // 红裙 jpg（资产库内容寻址对象；m4/m6 同一张）
const REF_PATH = `${process.env.HOME}/.deepseek-harness/media/objects/11/sha256:115db91e71aa9a2f4625a9ccd90fff0400d069e5fa514d811b239e6a3485bc0b`;
const SEED = 20261209;
const PROMPT = 'A red fox <Picture 1> walking across a wet cobblestone street at dawn, cinematic lighting, shallow depth of field, gentle steam rising from drains';

const { createVideoProvider } = await import('../dsh-media-core/src/providers/video-gen/provider.mjs');
const { videoRecipeFor } = await import('../dsh-media-core/src/providers/video-gen/recipe.mjs');
const { snapResolution } = await import('../dsh-media-core/src/providers/video-gen/grid.mjs');

const recipe = videoRecipeFor({ id: 'minimax.h3.fl2va.r2v' });
const p = createVideoProvider({});

// ① 真 compile：r2v 配方＋单参考图＋<Picture 1> 标签 prompt＋seed。
const task = p.compile({
  kind: 'video',
  prompt: PROMPT,
  providerParams: { recipeId: 'minimax.h3.fl2va.r2v', seed: SEED },
  refAssets: [{ assetId: REF_ASSET, role: 'img2img' }],
}, { runId: 'attest-m7', sessionId: 'attest', modelSelection: { model: 'minimax-h3-fl2va-int8', modelSha: 'sha256:' + 'c'.repeat(64) } });

const graph = task.body.prompt;

// ② 结构 sanity（响亮拒不静默）：compile 产物必须是 r2v 形状，且档位与生产语义一致。
//    分辨率期望＝snapResolution(defaultResolution, adaptCanvas)——h3 短边<768 会等比抬到 768
//    （Day-0 attest 事实；m6 的 832×480 是直改图绕过 compile 的档位，本次走真 compile 链，
//    生产档即 adaptCanvas 后的档位，attest 如实记）。
const n6 = graph['6'];
if (!n6 || n6.class_type !== 'MiniMaxH3ReferenceToVideo') throw new Error(`node6 不是 ReferenceToVideo：${n6 && n6.class_type}`);
if (!String(n6.inputs.prompt).includes('<Picture 1>')) throw new Error('node6 prompt 缺 <Picture 1> 标签');
const dflt = recipe.defaultResolution || { width: 832, height: 480 };
const expSnap = snapResolution('h3', dflt.width, dflt.height, { adaptCanvas: true });
if (!expSnap) throw new Error('snapResolution 期望值算不出');
if (n6.inputs.width !== expSnap.snapped.width || n6.inputs.height !== expSnap.snapped.height || n6.inputs.length !== 39) {
  throw new Error(`档位不对：${n6.inputs.width}×${n6.inputs.height}×${n6.inputs.length}（期望 ${expSnap.snapped.width}×${expSnap.snapped.height}×39）`);
}
if (n6.inputs.ref_image_size !== 'match') throw new Error(`ref_image_size 应为 match（模板锁），实得 ${n6.inputs.ref_image_size}`);
const refKeys = Object.keys(n6.inputs.ref_images || {});
if (refKeys.length !== 1 || refKeys[0] !== 'ref_image_0') throw new Error(`ref_images 应裁到 1 张：${JSON.stringify(refKeys)}`);
const imgNodes = Object.keys(graph).filter((k) => k.startsWith('IMG'));
if (imgNodes.length !== 1) throw new Error(`IMG 节点应裁到 1 个：${imgNodes.join(',')}`);
if (graph['8'].inputs.steps !== 4) throw new Error(`steps 应为 4，实得 ${graph['8'].inputs.steps}`);
if (graph['10'].inputs.noise_seed !== SEED) throw new Error(`seed 应为 ${SEED}，实得 ${graph['10'].inputs.noise_seed}`);
if (task.mode !== 'r2v') throw new Error(`task.mode 应为 r2v，实得 ${task.mode}`);
const upName = task.refImageNames[0];
if (!upName || !upName.endsWith('.png')) throw new Error(`上传名形状不对：${upName}`);
console.error(`compile ok：node6=${n6.class_type} ${n6.inputs.width}×${n6.inputs.height}×${n6.inputs.length} steps=4 seed=${SEED} ref=${refKeys[0]}→${upName} mode=${task.mode}`);

// ③ 上传参考图字节（jpg 字节以 compile 给的 .png 名上传——m6 已证内容嗅探可解码）。
const bytes = readFileSync(REF_PATH);
const fd = new FormData();
fd.append('image', new Blob([bytes], { type: 'image/jpeg' }), upName);
fd.append('overwrite', 'true');
fd.append('type', 'input');
const up = await fetch(`${BASE}/upload/image`, { method: 'POST', body: fd });
if (!up.ok) throw new Error(`upload ${up.status}: ${(await up.text()).slice(0, 300)}`);
const upJson = await up.json();
if (upJson.name !== upName) throw new Error(`上传名回显不符：${upJson.name} ≠ ${upName}`);
console.error(`upload ok：${upJson.name}（${bytes.length} bytes）`);

// ④ 产物命名前缀（attest 归档目录；其余字节不动——档位全由 compile 定）。
graph['15'].inputs.filename_prefix = 'attest/m7_h3_r2v';

// ⑤ 提交＋客户端 poll wall（m5/m6 同口径：wallMs = submit→history completed）。
//    序列化必须走 pyJsonStringify（生产路径 task.bodyText 同款）——裸 JSON.stringify 会把
//    pyfloat('1.0'/'24.0') 压成 {}（Symbol 键不可枚举），ComfyUI 报 invalid_input_type。
const bodyText = pyJsonStringify({ prompt: graph, client_id: 'attest-m7' });
if (!/"strength_model":1\.0/.test(bodyText) || !/"fps":24\.0/.test(bodyText)) {
  throw new Error(`提交字节浮点形态不对：strength_model/fps 未按 1.0/24.0 写出`);
}
const t0 = Date.now();
const r = await fetch(`${BASE}/prompt`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: bodyText,
});
if (!r.ok) throw new Error(`prompt ${r.status}: ${(await r.text()).slice(0, 400)}`);
const { prompt_id: pid } = await r.json();
console.error(`submitted：prompt_id=${pid}，开始 poll…`);
let run = null;
for (;;) {
  await new Promise((res) => setTimeout(res, 2000));
  const h = await fetch(`${BASE}/history/${pid}`);
  if (!h.ok) continue;
  const j = await h.json();
  const e = j[pid];
  if (!e) continue;
  const st = e.status || {};
  if (st.completed !== undefined) {
    run = { pid, wallMs: Date.now() - t0, status: st.statusStr || 'success', outputs: e.outputs || {} };
    break;
  }
  if (st.status_str && /error/i.test(String(st.status_str))) {
    throw new Error(`graph error: ${JSON.stringify(st).slice(0, 500)}`);
  }
}
console.error(`completed：wallMs=${run.wallMs} status=${run.status}`);

// ⑥ 取产物字节＋sha256＋ffprobe（m5m6 同款 /view 路径；盘在引擎主机，经回环取）。
let out = null;
for (const [nodeId, nodeOutputs] of Object.entries(run.outputs)) {
  for (const [key, val] of Object.entries(nodeOutputs || {})) {
    const cand = Array.isArray(val) ? val[0] : val;
    if (cand && typeof cand === 'object' && cand.filename && cand.type) {
      const q = new URLSearchParams({ filename: cand.filename, subfolder: cand.subfolder || '', type: cand.type });
      const vr = await fetch(`${BASE}/view?${q}`);
      if (!vr.ok) continue;
      const buf = Buffer.from(await vr.arrayBuffer());
      out = {
        nodeId, key, filename: cand.filename, subfolder: cand.subfolder || '', type: cand.type,
        bytes: buf.length, sha256: createHash('sha256').update(buf).digest('hex'),
      };
      // ffprobe 实测尺寸/帧数（m6 口径：nb_frames 与 24fps 网格有歧义 ⇒ 如实记，帧数以请求值为准）。
      const tmp = join(tmpdir(), `m7_h3_r2v_${pid.slice(0, 8)}.mp4`);
      writeFileSync(tmp, buf);
      try {
        const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,nb_frames', '-of', 'json', tmp], { encoding: 'utf8' }));
        out.probe = probe.streams && probe.streams[0] ? { width: probe.streams[0].width, height: probe.streams[0].height, nbFrames: probe.streams[0].nb_frames } : null;
      } catch (e) { out.probe = null; out.probeError = String(e && e.message || e).slice(0, 200); }
      break;
    }
  }
  if (out) break;
}

// ⑦ comfyCommit 活体对账（引擎盘 git commit vs 配方三重锁）。
let engineCommit = null;
try { engineCommit = execFileSync('git', ['-C', `${process.env.HOME}/ComfyUI`, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(); } catch { /* 如实 null */ }

console.log(JSON.stringify({
  id: 'm7-h3-r2v',
  recipeId: recipe.id,
  recipeSha16: recipe.sha16,
  promptId: run.pid,
  wallMs: run.wallMs,
  statusStr: run.status,
  seed: SEED,
  upName,
  refAsset: REF_ASSET,
  requested: { width: n6.inputs.width, height: n6.inputs.height, length: n6.inputs.length, steps: graph['8'].inputs.steps, refImageSize: n6.inputs.ref_image_size },
  snapReason: expSnap.reason,
  engineCommit,
  lockComfyCommit: recipe.comfyCommit || null,
  out,
}, null, 2));
