#!/usr/bin/env node
// m5/m6 attest 跑手（2026-12-08 能力矩阵补足）：ComfyUI :8188 真跑，与 m4 同口径
// （/upload/image + /prompt + /history 客户端 poll wall）。产物只为取证，不入资产库。
// 用法：node tools/attest-m5m6.mjs [m5|m6|both]
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const BASE = 'http://127.0.0.1:8188';
const REF_ASSET = 'sha256:115db91e71aa9a2f4625a9ccd90fff0400d069e5fa514d811b239e6a3485bc0b'; // 红裙 jpg（资产库内容寻址对象）
const REF_PATH = `${process.env.HOME}/.deepseek-harness/media/objects/11/sha256:115db91e71aa9a2f4625a9ccd90fff0400d069e5fa514d811b239e6a3485bc0b`;

const { recipeFor: comfyRecipeFor } = await import('../dsh-media-core/src/providers/comfyui/recipe.mjs');
const { videoRecipeFor } = await import('../dsh-media-core/src/providers/video-gen/recipe.mjs');

const seed = 20261208;

async function uploadRef() {
  const bytes = readFileSync(REF_PATH);
  const fd = new FormData();
  fd.append('image', new Blob([bytes], { type: 'image/jpeg' }), 'ref-red-dress.jpg');
  fd.append('overwrite', 'true');
  const r = await fetch(`${BASE}/upload/image`, { method: 'POST', body: fd });
  if (!r.ok) throw new Error(`upload ${r.status}: ${await r.text()}`);
  return (await r.json()).name;
}

async function runGraph(graph, label) {
  const t0 = Date.now();
  const r = await fetch(`${BASE}/prompt`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: graph, client_id: `attest-${label}` }),
  });
  if (!r.ok) throw new Error(`prompt ${r.status}: ${(await r.text()).slice(0, 400)}`);
  const { prompt_id: pid } = await r.json();
  for (;;) {
    await new Promise((res) => setTimeout(res, 2000));
    const h = await fetch(`${BASE}/history/${pid}`);
    if (!h.ok) continue;
    const j = await h.json();
    const e = j[pid];
    if (!e) continue;
    const st = e.status || {};
    if (st.completed !== undefined) {
      return { pid, wallMs: Date.now() - t0, status: st.statusStr || 'success', outputs: e.outputs || {} };
    }
    if (st.status_str && /error/i.test(String(st.status_str))) {
      throw new Error(`graph error: ${JSON.stringify(st).slice(0, 400)}`);
    }
  }
}

async function fetchOutputBytes(outputs) {
  // 找任意带 filename 的输出节点，经 /view 取字节（引擎在远端主机，盘不本地）。
  for (const nodeOutputs of Object.values(outputs || {})) {
    for (const [key, val] of Object.entries(nodeOutputs || {})) {
      const cand = Array.isArray(val) ? val[0] : val;
      if (cand && typeof cand === 'object' && cand.filename && cand.type) {
        const q = new URLSearchParams({ filename: cand.filename, subfolder: cand.subfolder || '', type: cand.type });
        const r = await fetch(`${BASE}/view?${q}`);
        if (!r.ok) continue;
        const buf = Buffer.from(await r.arrayBuffer());
        return { nodeId: Object.keys(outputs).find((k) => outputs[k] === nodeOutputs), key, filename: cand.filename, subfolder: cand.subfolder || '', type: cand.type, bytes: buf.length, sha256: createHash('sha256').update(buf).digest('hex'), buf };
      }
    }
  }
  return null;
}

async function m5() {
  const recipe = comfyRecipeFor({ id: 'qwen.image21.gguf.i2i' });
  const graph = JSON.parse(recipe.graphText);
  const name = await uploadRef();
  graph.IMG.inputs.image = name;
  // 点号槽键（images.image_1）留在图文本里——别用 dict/裸字符串覆写（m5 diag1-4
  // 证伪：dict/裸串⇒槽 None⇒零 latent 平色方图；见 recipe.mjs I2I_GRAPH_TEXT 注）。
  graph['5'].inputs.width = 512; graph['5'].inputs.height = 512;
  graph['6'].inputs.seed = seed; graph['6'].inputs.steps = 8; graph['6'].inputs.cfg = 1.0;
  graph['8'].inputs.filename_prefix = 'attest/m5_qwen_i2i';
  const run = await runGraph(graph, 'm5');
  const out = await fetchOutputBytes(run.outputs);
  console.log(JSON.stringify({ id: 'm5-comfyui-i2i', promptId: run.pid, wallMs: run.wallMs, seed, sha16: recipe.sha16, out: out ? { nodeId: out.nodeId, filename: out.filename, subfolder: out.subfolder, type: out.type, sha256: out.sha256, bytes: out.bytes } : null }, null, 2));
}

async function m6() {
  const recipe = videoRecipeFor({ id: 'minimax.h3.fl2va.i2v' });
  const graph = JSON.parse(recipe.graphText);
  const name = await uploadRef();
  graph.IMG.inputs.image = name;
  graph['6'].inputs.width = 832; graph['6'].inputs.height = 480; graph['6'].inputs.length = 39;
  graph['8'].inputs.steps = 4;
  graph['10'].inputs.noise_seed = seed;
  graph['15'].inputs.filename_prefix = 'attest/m6_h3_i2v';
  const run = await runGraph(graph, 'm6');
  const out = await fetchOutputBytes(run.outputs);
  console.log(JSON.stringify({ id: 'm6-h3-i2v', promptId: run.pid, wallMs: run.wallMs, seed, sha16: recipe.sha16, out: out ? { nodeId: out.nodeId, filename: out.filename, subfolder: out.subfolder, type: out.type, sha256: out.sha256, bytes: out.bytes } : null }, null, 2));
}

const which = process.argv[2] || 'both';
const q = await fetch(`${BASE}/queue`);
if (q.ok) { const j = await q.json(); console.error(`queue: running=${(j.queue_running || []).length} pending=${(j.queue_pending || []).length}`); }
if (which === 'm5' || which === 'both') await m5();
if (which === 'm6' || which === 'both') await m6();