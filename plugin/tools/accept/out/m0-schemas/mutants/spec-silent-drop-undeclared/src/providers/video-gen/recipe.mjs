// 视频配方注册表（M3-01a · 主方案 §3.9「图是数据资产，不是代码」· 镜像 providers/comfyui/recipe.mjs 的约定）
// ────────────────────────────────────────────────────────────────────────────
// **唯一权威来源**是 `docs/attest/m3-feasibility-2026-12-06.json`（Day 0 真跑，Q1–Q5 全 PASS）
// 与 `docs/attest/m3-day0-graphs/{h3_graph.py,ltx_graph.py}`（可提交图脚本存档）。
// 下面的 `*_TEXT` 常量由脚本从 Day 0 归档图**逐字段摘录**（节点集合/连线/权重文件名/采样档），
// 手抄错一个键名/连线就会在 compile 的结构锁或 schema 校验里红 —— 那是设计，不是意外。
//
// 三条写死的纪律（与 comfyui/recipe.mjs 同列）：
//  · **永不执行外部/用户提交的 workflow**：能提交的只有本表里的 `graphText` 派生图；
//  · **三重锁**：`recipeSha16` + `comfyCommit` + `customNodeVersions`，任一不符 → `RECIPE_DRIFT`，
//    在 `nextAction` 里区分「图漂移」与「节点版本漂移」（**不另立新 code**）；
//  · **`evidence` 可以为 null，但必须写 null**，不许伪造。
//
// 两条视频侧特有的诚实纪律：
//  · **h3 全核心节点 ⇒ 自定义节点版本集合记空对象 `{}`，不记 null 冒充**（lead 任务书 2026-12-06：
//    "h3 全核心节点 ⇒ 自定义节点版本集合为空也如实记空，不记 null 冒充"）。LTX 同理（LTXV* 全部
//    在 comfy_extras/nodes_lt*.py，2026-12-06 源码核实；ComfyUI-LTXVideo 自定义包一条都没用到）。
//  · **单模型显存增量不可观测 ⇒ vramProfile 一律 null**（GB10 上 nvidia-smi/NVML 读数 N/A，
//    Day 0 的 Staged 权重合计与池峰值都是**池口径**，不许冒充单模型峰值；wallMs 有官方日志
//    计时 ⇒ 是 measured，可以进 estimate，但 vramPeakMiB 必须 null）。
//
// `1.0` 的坑同 comfyui 侧（见 json-canonical.mjs 头注）：图里的 `denoise: 1.0` / `fps: 24.0` /
// `strength_model: 1.0` / `video_cfg: 1.0` 是 Python 浮点字面量，`JSON.parse` 会把它变成
// `1`/`24` 从而改变哈希 ⇒ 图以**文本**形态驻留，哈希在文本上算；compile 改写浮点位时用
// `pyfloat()` 显式标记。
'use strict';

import { recipeSha16 } from '../comfyui/json-canonical.mjs';
import fs from 'node:fs';

// ── Day 0 attest 的标量摘录（host/commit/权重/墙钟）────────────────────────────
// 出处：docs/attest/m3-feasibility-2026-12-06.json（2026-12-06 真跑，逐条 source:measured）
const ATTEST_H3 = Object.freeze({
  host: 'gx10-85f3 (DGX Spark, GB10/121.6G unified memory, aarch64, Ubuntu 24.04)',
  comfyCommit: '1e719279f56558b2c6d5d2f2aa590b197559f1f6',
  promptId: '14ddd28b-1812-4218-aa93-1eb0e8bde299',
  wallMs: 167410,
  wallMsSource: 'ComfyUI official log "Prompt executed in 167.41 seconds" (comfyui-8188.log)',
  artifactSha256: '86a9179d765f1597d736c1abaa4cc20d248ef8f67b8362bcd57ed6a5553edd23',
  stagedWeightMB: 35492, // TE 14956 + UNet 19995 + videoVAE 4965 + audioVAE 576 —— **池口径合计**，不是单模型峰值
  poolPeakGiB: 114.7, // 含 vLLM/ACE-Step/OS 常驻 ⇒ 池峰值，不许当单模型峰值用
});
const ATTEST_LTX = Object.freeze({
  host: ATTEST_H3.host,
  comfyCommit: ATTEST_H3.comfyCommit,
  promptId: 'e93836ab-bcc8-402f-8871-c282565a5a63',
  wallMs: 136150,
  wallMsSource: 'ComfyUI official log "Prompt executed in 136.15 seconds"',
  artifactSha256: '8902584ca256e49e68442611f755ed614f5d735e6db4acbc2d71165d996fe085',
  stagedWeightMB: 32443,
  poolPeakGiB: 116.1,
});

/**
 * h3 主路径模板（fl2va · 832×480×39 帧@24fps · 4 步 res_multistep/simple · turbo-8step LoRA@1.0 · seed 42）。
 * 逐字段摘录自 `docs/attest/m3-day0-graphs/h3_graph.py` 的 GRAPH（Day 0 真跑通过的那张图）。
 * **浮点字面量原样保留**（`1.0` / `24.0`）：JSON.parse 会把它们打成 1/24，哈希就不是 attest 那份了。
 */
const H3_GRAPH_TEXT = String.raw`{
  "1": {"class_type": "UNETLoader", "inputs": {"unet_name": "minimax_h3_fl2va_pruned_int8_convrot.safetensors", "weight_dtype": "default"}},
  "2": {"class_type": "CLIPLoader", "inputs": {"clip_name": "qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors", "type": "minimax", "device": "default"}},
  "3": {"class_type": "VAELoader", "inputs": {"vae_name": "minimax_h3_video_vae_fp16.safetensors"}},
  "4": {"class_type": "VAELoader", "inputs": {"vae_name": "minimax_h3_audio_vae_fp32.safetensors"}},
  "5": {"class_type": "LoraLoaderModelOnly", "inputs": {"model": ["1", 0], "lora_name": "minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors", "strength_model": 1.0}},
  "6": {"class_type": "MiniMaxH3ImageToVideo", "inputs": {"clip": ["2", 0], "vae": ["3", 0], "prompt": "A red fox walking across a wet cobblestone street at dawn, cinematic lighting, shallow depth of field, gentle steam rising from drains", "width": 832, "height": 480, "length": 39}},
  "7": {"class_type": "BasicGuider", "inputs": {"model": ["5", 0], "conditioning": ["6", 0]}},
  "8": {"class_type": "BasicScheduler", "inputs": {"model": ["5", 0], "scheduler": "simple", "steps": 4, "denoise": 1.0}},
  "9": {"class_type": "KSamplerSelect", "inputs": {"sampler_name": "res_multistep"}},
  "10": {"class_type": "RandomNoise", "inputs": {"noise_seed": 42}},
  "11": {"class_type": "SamplerCustomAdvanced", "inputs": {"noise": ["10", 0], "guider": ["7", 0], "sampler": ["9", 0], "sigmas": ["8", 0], "latent_image": ["6", 1]}},
  "12": {"class_type": "VAEDecode", "inputs": {"samples": ["11", 0], "vae": ["3", 0]}},
  "13": {"class_type": "VAEDecodeAudio", "inputs": {"samples": ["11", 0], "vae": ["4", 0]}},
  "14": {"class_type": "CreateVideo", "inputs": {"images": ["12", 0], "fps": 24.0, "audio": ["13", 0]}},
  "15": {"class_type": "SaveVideo", "inputs": {"video": ["14", 0], "filename_prefix": "m3_day0/h3_t2v_min", "format": "auto", "codec": "auto"}}
}`;

/**
 * LTX-2.5 辅路径模板（nvfp4 UNet · 512×512×49 帧@24fps · 9-sigma 单段 · euler_ancestral · DualCFG 1/1 · seed 42）。
 * 逐字段摘录自 `docs/attest/m3-day0-graphs/ltx_graph.py` 的 GRAPH。
 * **nvfp4 是用户量化纪律（NVFP4 > int8 > fp8）下的切换**：模板默认 int8，盘上 NVFP4 版已在位，
 * Day 0 真跑成立（attest Q3）。这是已记录的偏差，不是静默换后端。
 */
const LTX_GRAPH_TEXT = String.raw`{
  "1": {"class_type": "UNETLoader", "inputs": {"unet_name": "ltx-2.5-22b-distilled-transformer-nvfp4.safetensors", "weight_dtype": "default"}},
  "2": {"class_type": "CLIPLoader", "inputs": {"clip_name": "gemma4-12b-with-proj-ltx-2.5-comfy-int8-convrot.safetensors", "type": "ltxv", "device": "default"}},
  "3": {"class_type": "VAELoader", "inputs": {"vae_name": "ltx-2.5-video-vae-bf16.safetensors"}},
  "4": {"class_type": "VAELoader", "inputs": {"vae_name": "ltx-2.5-audio-vae-bf16.safetensors"}},
  "5": {"class_type": "CLIPTextEncode", "inputs": {"clip": ["2", 0], "text": "A red fox walking across a wet cobblestone street at dawn, cinematic lighting, shallow depth of field, gentle steam rising from drains"}},
  "6": {"class_type": "CLIPTextEncode", "inputs": {"clip": ["2", 0], "text": "pc game, console game, video game, cartoon, childish, ugly"}},
  "7": {"class_type": "LTXVConditioning", "inputs": {"positive": ["5", 0], "negative": ["6", 0], "frame_rate": 24.0}},
  "8": {"class_type": "EmptyLTXVLatentVideo", "inputs": {"width": 512, "height": 512, "length": 49, "batch_size": 1}},
  "9": {"class_type": "LTXVEmptyLatentAudio", "inputs": {"frames_number": 49, "frame_rate": 25.0, "batch_size": 1, "audio_vae": ["4", 0]}},
  "10": {"class_type": "LTXVConcatAVLatent", "inputs": {"video_latent": ["8", 0], "audio_latent": ["9", 0]}},
  "11": {"class_type": "LTXVDualCFGGuider", "inputs": {"model": ["1", 0], "positive": ["7", 0], "negative": ["7", 0], "video_cfg": 1.0, "audio_cfg": 1.0}},
  "12": {"class_type": "ManualSigmas", "inputs": {"sigmas": "1.0, 0.99375, 0.9875, 0.98125, 0.975, 0.909375, 0.725, 0.421875, 0.0"}},
  "13": {"class_type": "KSamplerSelect", "inputs": {"sampler_name": "euler_ancestral"}},
  "14": {"class_type": "RandomNoise", "inputs": {"noise_seed": 42}},
  "15": {"class_type": "SamplerCustomAdvanced", "inputs": {"noise": ["14", 0], "guider": ["11", 0], "sampler": ["13", 0], "sigmas": ["12", 0], "latent_image": ["10", 0]}},
  "16": {"class_type": "LTXVSeparateAVLatent", "inputs": {"av_latent": ["15", 0]}},
  "17": {"class_type": "VAEDecodeTiled", "inputs": {"samples": ["16", 0], "vae": ["3", 0], "tile_size": 512, "overlap": 64, "temporal_size": 64, "temporal_overlap": 16}},
  "18": {"class_type": "LTXVAudioVAEDecode", "inputs": {"samples": ["16", 1], "audio_vae": ["4", 0]}},
  "19": {"class_type": "CreateVideo", "inputs": {"images": ["17", 0], "fps": 24.0, "audio": ["18", 0]}},
  "20": {"class_type": "SaveVideo", "inputs": {"video": ["19", 0], "filename_prefix": "m3_day0/ltx25_t2v_nvfp4_min", "format": "auto", "codec": "auto"}}
}`;

/** h3 归一化 spec → 图内写入点（镜像 comfyui 的 ARG_BINDINGS 约定）。 */
export const H3_ARG_BINDINGS = Object.freeze({
  prompt: '6.prompt',
  width: '6.width',
  height: '6.height',
  length: '6.length',
  steps: '8.steps',
  scheduler: '8.scheduler',
  denoise: '8.denoise',
  sampler: '9.sampler_name',
  seed: '10.noise_seed',
  fps: '14.fps',
  loraStrength: '5.strength_model',
  filenamePrefix: '15.filename_prefix',
  // lead 2026-12-06 决策①：video VAE 默认档切 int8（官方源下载落位、sha256 与官方 LFS 指纹一致、
  // 引擎枚举收录），只动 VAELoader 的 vae_name 字符串（Day 0 图用的就是 VAELoader + vae_name）。
  // 模板文本仍是 Day 0 原图（fp16，sha16 锁住）；int8 是 compile 期的标量改写，结构锁不变。
  vaeVideo: '3.vae_name',
});

/** LTX 归一化 spec → 图内写入点。 */
export const LTX_ARG_BINDINGS = Object.freeze({
  prompt: '5.text',
  negative: '6.text',
  frameRate: '7.frame_rate',
  width: '8.width',
  height: '8.height',
  length: '8.length',
  audioFrames: '9.frames_number',
  audioFrameRate: '9.frame_rate',
  videoCfg: '11.video_cfg',
  audioCfg: '11.audio_cfg',
  sigmas: '12.sigmas',
  sampler: '13.sampler_name',
  seed: '14.noise_seed',
  fps: '19.fps',
  filenamePrefix: '20.filename_prefix',
});

/** 浮点档（写进图时必须保 Python 字面量形态，用 pyfloat()）。
 *  audioFrameRate 是 LTX 节点 9（LTXVEmptyLatentAudio.frame_rate）的 `25.0` 浮点位 ——
 *  它在 argBindings 里就必须同列浮点档，否则 compile 覆写它时 JSON.parse 会把 25.0 打成 25（2026-12-06 lane-b 修）。 */
export const H3_FLOAT_BINDINGS = Object.freeze(['denoise', 'fps', 'loraStrength']);
export const LTX_FLOAT_BINDINGS = Object.freeze(['frameRate', 'fps', 'videoCfg', 'audioCfg', 'audioFrameRate']);

/**
 * 调用方没给 width/height 时的回落分辨率。
 * **h3 的 832×480 是 Day 0 真跑档**（attest Q1 实跑出的就是它，measured），不是拍的；
 * LTX 的 512×512 同理（Day 0 attest Q3）。两者都恰在各自宽高网格上（32 步长），回落值不会再被吸附改动。
 */
export const DEFAULT_RESOLUTION = Object.freeze({ h3: { width: 832, height: 480 }, ltx: { width: 512, height: 512 } });

/**
 * 浮点位在**模板文本里**的字面量（调用方未覆写该键时，compile 用这些值以 pyfloat 形态写回，
 * 保 `1.0`/`24.0`/`25.0` 的 Python 形态 —— JSON.parse 会把它们打成 1/24/25，哈希与 attest 那份就对不上）。
 * 出处：Day 0 归档图逐字段摘录（h3_graph.py / ltx_graph.py），与 graphText 同源。
 */
export const H3_FLOAT_LITERALS = Object.freeze({ denoise: '1.0', fps: '24.0', loraStrength: '1.0' });
export const LTX_FLOAT_LITERALS = Object.freeze({ frameRate: '24.0', fps: '24.0', videoCfg: '1.0', audioCfg: '1.0', audioFrameRate: '25.0' });

/**
 * 节点存在性清单（**核心/自定义分开**，§3.9 纪律 4 后半）。
 * 2026-12-06 源码核实：h3 与 LTX 两条链的**全部**节点都在 ComfyUI 核心（comfy_extras/ 与
 * comfy/ 下）；custom_nodes 里装的 ComfyUI-GGUF / ComfyUI-LTXVideo 一条都没用到。
 * ⇒ `custom: []` 是**事实**，不是"没查"。自定义节点版本集合因此记 `{}`（如实记空）。
 */
const H3_CORE_NODES = Object.freeze([
  'UNETLoader', 'CLIPLoader', 'VAELoader', 'LoraLoaderModelOnly', 'MiniMaxH3ImageToVideo',
  'BasicGuider', 'BasicScheduler', 'KSamplerSelect', 'RandomNoise', 'SamplerCustomAdvanced',
  'VAEDecode', 'VAEDecodeAudio', 'CreateVideo', 'SaveVideo',
]);
const LTX_CORE_NODES = Object.freeze([
  'UNETLoader', 'CLIPLoader', 'VAELoader', 'CLIPTextEncode', 'LTXVConditioning',
  'EmptyLTXVLatentVideo', 'LTXVEmptyLatentAudio', 'LTXVConcatAVLatent', 'LTXVDualCFGGuider',
  'ManualSigmas', 'KSamplerSelect', 'RandomNoise', 'SamplerCustomAdvanced',
  'LTXVSeparateAVLatent', 'VAEDecodeTiled', 'LTXVAudioVAEDecode', 'CreateVideo', 'SaveVideo',
]);

/**
 * 权重清单（Day 0 attest `weights` 节摘录；**内容 sha256 未记** ⇒ sha:null + shaSource:'unobserved'，
 * 与 comfyui 侧同一条纪律：「能选到」≠「能装进」，只有内容 sha 挡得住错权重，而那件东西我们没有）。
 */
const H3_MODELS = Object.freeze([
  { role: 'diffusion', kind: 'diffusion_model', file: 'minimax_h3_fl2va_pruned_int8_convrot.safetensors', loader: 'UNETLoader', bytes: 20970379616, quant: 'int8_convrot', nvfp4OnDisk: false, sha: null, shaSource: 'unobserved' },
  { role: 'textEncoder', kind: 'clip', file: 'qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors', loader: 'CLIPLoader type=minimax', bytes: 15687142551, quant: 'NVFP4-AWQ', sha: null, shaSource: 'unobserved' },
  {
    role: 'vaeVideo', kind: 'vae', file: 'minimax_h3_video_vae_int8_convrot.safetensors', loader: 'VAELoader',
    bytes: 2811065184, quant: 'int8_convrot',
    sha: '52a2c8c73583c86e4f41cdcce3a6ad0ea562987bc0bf3d60a0cef5f5c8e60c0e',
    shaSource: 'reported-by-lead', // lead 2026-12-06 通报：官方源 Comfy-Org/MiniMax-H3（hf-mirror 通道）下载落位，sha256 与官方 LFS 指纹一致、引擎枚举收录；非本 provider 复算 ⇒ 来源如实标
    note: '默认档（lead 2026-12-06 决策①）：对齐量化纪律 NVFP4>int8>fp8；模板原配 int8_convrot 此前盘上缺失，已按用户批准下载落位',
  },
  {
    role: 'vaeVideoFallback', kind: 'vae', file: 'minimax_h3_video_vae_fp16.safetensors', loader: 'VAELoader',
    bytes: 5207808496, quant: 'fp16', sha: null, shaSource: 'unobserved',
    note: '降级预设（盘上已有，Day 0 实证可跑）；int8 缺失/不匹配时才允许回落，且必须记录偏差',
  },
  { role: 'audioVae', kind: 'vae', file: 'minimax_h3_audio_vae_fp32.safetensors', loader: 'VAELoader', bytes: 605254808, quant: 'fp32', sha: null, shaSource: 'unobserved', note: '0.6G 小模型，fp32 在纪律允许范围' },
  { role: 'lora', kind: 'lora', file: 'minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors', loader: 'LoraLoaderModelOnly', bytes: 1956193000, sha: null, shaSource: 'unobserved', note: '官方默认链自带；turbo 4step/768p 与 ref2v turbo 在 presets 里，不进默认链' },
]);
const LTX_MODELS = Object.freeze([
  { role: 'diffusion', kind: 'diffusion_model', file: 'ltx-2.5-22b-distilled-transformer-nvfp4.safetensors', loader: 'UNETLoader', bytes: 18721548408, quant: 'NVFP4', sha: null, shaSource: 'unobserved', note: '按用户量化纪律从模板默认 int8 切到盘上 NVFP4 版（Day 0 实证可跑）' },
  { role: 'textEncoder', kind: 'clip', file: 'gemma4-12b-with-proj-ltx-2.5-comfy-int8-convrot.safetensors', loader: 'CLIPLoader type=ltxv', bytes: 15372969374, quant: 'int8_convrot', nvfp4OnDisk: false, sha: null, shaSource: 'unobserved' },
  { role: 'vae', kind: 'vae', file: 'ltx-2.5-video-vae-bf16.safetensors', loader: 'VAELoader', bytes: 1472223346, quant: 'bf16', sha: null, shaSource: 'unobserved', note: '1.4G 小模型，bf16 在纪律允许范围' },
  { role: 'audioVae', kind: 'vae', file: 'ltx-2.5-audio-vae-bf16.safetensors', loader: 'VAELoader', bytes: 364866540, quant: 'bf16', sha: null, shaSource: 'unobserved' },
]);

/**
 * 模板字节锁：**写死的常量**（sha16 在文本上算，保 1.0/24.0 字面量）。
 * 值来自 Day 0 归档图（`docs/attest/m3-day0-graphs/*.py` 的 GRAPH 字典按 attest 哈希定义
 * `sha256(workflow JSON, sort_keys, separators=(',',':'), ensure_ascii=False) 前 16 位` 现算，
 * 2026-12-06 与注册表内嵌文本逐字节一致——内嵌图是归档图的忠实转录，含浮点字面量）。
 * **为什么必须写死而不是加载时现算**：现算的话，改 graphText 会连 sha16 一起变，锁就永远
 * 不会红（comfyui 侧的锁值来自 attest 记录，同因）。Day 0 attest 本身没记 sha16 ⇒ 这两个
 * 常量就是注册时的锚点，改模板文本必然 ≠ 常量 ⇒ RECIPE_DRIFT。
 */
const H3_SHA16 = '91035c2869a71896';

// h3 i2v（2026-12-08 能力矩阵补足）：t2v 同构 + LoadImage 首帧条件化——
// MiniMaxH3ImageToVideo 的 optional first_frame/last_frame（活体 object_info 实证）。
// 模板文本由 H3_GRAPH_TEXT 派生；sha16 在文本上算锁（与 LTX_I2V_SHA16 同纪律）。
const H3_I2V_GRAPH_TEXT = Object.freeze(
  H3_GRAPH_TEXT
    .replace('"6": {"class_type": "MiniMaxH3ImageToVideo"', '"IMG": {"class_type": "LoadImage", "inputs": {"image": "REF_PLACEHOLDER"}},\n  "6": {"class_type": "MiniMaxH3ImageToVideo"')
    .replace('"length": 39}},', '"length": 39, "first_frame": ["IMG", 0]}},'),
);
if (!H3_I2V_GRAPH_TEXT.includes('"first_frame": ["IMG", 0]')) {
  throw new Error('H3_I2V_GRAPH_TEXT 派生失败（first_frame 未注入）——拒落半截图');
}
const H3_I2V_SHA16 = recipeSha16(H3_I2V_GRAPH_TEXT).sha16;
// m6 attest（2026-12-08 live 跑 · 804af2a6）：首帧条件化真跑成立（832×480×39 帧）。
const ATTEST_H3_I2V = Object.freeze({
  wallMs: 74444,
  note: 'm6 live：first_frame 条件化真跑（832×480，39 帧档）',
  promptId: '804af2a6-7e26-4efd-8714-465890908015',
  host: 'comfyui:8188',
  seed: 20261208,
  out: '910e29d21bb115a8055cb09aad6ad1bbd01e33d47cb374485748b221cb448063',
  attestedAt: '2026-12-08T21:14:00+08:00',
});

// h3 r2v（2026-12-09 能力扩充 · 用户指示"先实现 h3 的 r2v 能力"）：参考生视频（ref2va）。
// MiniMaxH3ReferenceToVideo（comfy_extras/nodes_minimax_h3.py:259）：prompt＋参考图/视频/音频
// ⇒ conditioning + AV latent。**节点与 ImageToVideo 输出同构**（positive/LATENT ⇒ 图尾节点
// 7–15 全复用），差别只在节点 6：class_type＋ref_image_size（COMBO match|max，默认 match）
// ＋ref_images（COMFY_AUTOGROW_V3：模板前缀 ref_image_、max=9——活体 object_info 与节点源码
// TemplatePrefix(max=9) 双证）。参考语义＝**主体参考**（非首帧）：prompt 里用 <Picture i>
// 标签按序指名（1-based per type，节点 description 原文）；vae 不接则参考图只条件化文本
// 编码器（节点 tooltip）⇒ 与 i2v 同接 vae。
// 模板同构 i2v：H3_GRAPH_TEXT 派生＋9 张 LoadImage（IMG0..IMG8）预接满 ref_images dict；
// compile 按实际 refs 数裁（留 IMG0..N-1、删其余节点与 dict 尾项）——模板字节锁不随图数动。
export const H3_R2V_MAX_REFS = 9; // 节点 autogrow max=9（nodes_minimax_h3.py TemplatePrefix；活体 object_info 同）
const H3_R2V_GRAPH_TEXT = Object.freeze(
  H3_GRAPH_TEXT
    .replace('"6": {"class_type": "MiniMaxH3ImageToVideo"', '"6": {"class_type": "MiniMaxH3ReferenceToVideo"')
    .replace('"length": 39}},',
      '"length": 39, "ref_image_size": "match", "ref_images": {"ref_image_0": ["IMG0", 0], "ref_image_1": ["IMG1", 0], "ref_image_2": ["IMG2", 0], "ref_image_3": ["IMG3", 0], "ref_image_4": ["IMG4", 0], "ref_image_5": ["IMG5", 0], "ref_image_6": ["IMG6", 0], "ref_image_7": ["IMG7", 0], "ref_image_8": ["IMG8", 0]}}},')
    .replace('{\n  "1": {"class_type": "UNETLoader"',
      '{\n' + Array.from({ length: H3_R2V_MAX_REFS }, (_, i) => `  "IMG${i}": {"class_type": "LoadImage", "inputs": {"image": "REF_PLACEHOLDER"}},\n`).join('') + '  "1": {"class_type": "UNETLoader"'),
);
if (!H3_R2V_GRAPH_TEXT.includes('"class_type": "MiniMaxH3ReferenceToVideo"')
  || !H3_R2V_GRAPH_TEXT.includes('"ref_image_8": ["IMG8", 0]')
  || H3_R2V_GRAPH_TEXT.split('REF_PLACEHOLDER').length - 1 !== H3_R2V_MAX_REFS) {
  throw new Error('H3_R2V_GRAPH_TEXT 派生失败（ReferenceToVideo/ref_images 9 项/9×LoadImage 不齐）——拒落半截图');
}
const H3_R2V_SHA16 = recipeSha16(H3_R2V_GRAPH_TEXT).sha16;
const H3_R2V_CORE_NODES = Object.freeze([
  ...H3_CORE_NODES.filter((n) => n !== 'MiniMaxH3ImageToVideo'), 'MiniMaxH3ReferenceToVideo', 'LoadImage',
]);
// m7 attest（2026-12-09 live 跑）：r2v 主体参考条件化真跑——**真 compile 链**（r2v 配方＋
// <Picture 1> 标签 prompt），生产档 1312×768（defaultResolution 832×480 经 adaptCanvas 短边
// 抬 768 吸附；m6 的 832×480 是直改图绕过 compile 的档位，本次不沿用）；39 帧档；单参考图。
const ATTEST_H3_R2V = Object.freeze({
  wallMs: 84314, // m7 live 实测（客户端 poll wall：submit→history completed）
  note: 'm7 live：ref2va 主体参考条件化真跑（真 compile 链；生产档 1312×768＝adaptCanvas 后档位；39 帧档；prompt 带 <Picture 1> 标签；单参考图）',
  promptId: 'b149f04c-d52a-4c06-a144-a8e8576560ad',
  host: 'comfyui:8188',
  seed: 20261209,
  out: '247051c355d40d6ab0bfb344af5d299eed229e4331a3f48aba6ecfafc94be221',
  attestedAt: '2026-12-09T15:03:38+08:00',
});
const LTX_SHA16 = 'f94eb8460c828975';

/** i2v 图锁字节：从 m4 归档直读（单一事实源，免手抄转录错）。
 *  归档 = 2026-12-08 真跑那张 canonical 图（ref = 库内图 sha256:6b4a1d97…，attest m4）。 */
const LTX_I2V_GRAPH_TEXT = fs.readFileSync(new URL('../../../../docs/attest/m4-ltx-i2v-graph.json', import.meta.url), 'utf8');
const LTX_I2V_SHA16 = recipeSha16(LTX_I2V_GRAPH_TEXT).sha16;

/**
 * 真机 attest 过的视频配方。**只读**：调用方要改档位走 argBindings，不许就地改图。
 * @type {Record<string, Object>}
 */
export const VIDEO_RECIPES = Object.freeze({
  'minimax.h3.fl2va.t2v': {
    id: 'minimax.h3.fl2va.t2v',
    provider: 'video',
    revision: 1,
    kind: 'video',
    engine: 'h3',
    mode: 't2v',
    /** API-format 图（文本形态驻留以保 1.0/24.0 字面量；graphOf() 会给解析后的对象）。 */
    graphText: H3_GRAPH_TEXT,
    sha16: H3_SHA16,
    argBindings: H3_ARG_BINDINGS,
    floatBindings: H3_FLOAT_BINDINGS,
    /**
     * presets：**只降技术档位**（步数/分辨率/LoRA 强度/VAE 量化档），用户选定维度（时长/候选数）不动
     * （保真重跑铁律，主方案 §12.4）。默认档保真优先，降档才进 presets。
     * `vaeVideo` 预设只动 `VAELoader.vae_name` 一个字符串（lead 2026-12-06 决策①执行通报第 2 条）。
     * turbo-8step LoRA 已在默认链里（Day 0 构图）；4step@768p 与 latent upscale 是另两条
     * 盘上已有的降档/升档路，**Day 0 未 attest 过 ⇒ 登记但标 unattested，compile 拒绝使用**。
     */
    presets: {
      'day0-min': { width: 832, height: 480, length: 39, steps: 4 }, // Day 0 实跑档（attest Q1；VAE=fp16 原图）
      'vae-int8': { vaeVideo: 'minimax_h3_video_vae_int8_convrot.safetensors' }, // 默认 VAE 档（lead 决策①，只动 vae_name）
      'vae-fp16-fallback': { vaeVideo: 'minimax_h3_video_vae_fp16.safetensors' }, // 降级档（Day 0 实证可跑；回落必须记偏差）
    },
    /** 默认 video VAE（lead 2026-12-06 决策①）：int8 对齐量化纪律；fp16 仅降级用。
     *  ⚠ 诚实旗：int8 默认档**尚未经真跑 attest**（Day 0 真跑用的是 fp16 原图）；
     *  权重落位与引擎收录已由 lead 通报（sha256 与官方 LFS 指纹一致），真跑验证留 lead 排期。
     *  回落 fp16 时必须在 deviation 里记偏差，不静默。 */
    vaeDefault: 'minimax_h3_video_vae_int8_convrot.safetensors',
    vaeFallback: 'minimax_h3_video_vae_fp16.safetensors',
    vaeDefaultAttested: false, // Day 0 真跑的是 fp16；int8 档待 live 验证（lead 排期）
    // 未给分辨率时的回落：Day 0 真跑档（attest Q1 实跑就是 832×480，measured）。
    // 与 defaultLength 不同：**时长**未定档（决策②）⇒ null；**分辨率**有实测锚 ⇒ 可以给回落值。
    defaultResolution: Object.freeze({ width: 832, height: 480 }),
    unattestedPresets: Object.freeze([
      'turbo-4step-768p', // loras/minimax_h3_fl2v_turbo_4step_768p：盘上有，未 attest
      'ref2v-turbo-4step', // 参考生视频（主体一致性锚候选路径），未 attest
      'latent-upscale', // latent_upscale_models/minimax_h3_latent_upscaler：未 attest
    ]),
    requires: {
      nodes: { core: [...H3_CORE_NODES], custom: [] }, // 全核心节点（2026-12-06 源码核实）
      comfyCommit: ATTEST_H3.comfyCommit,
      // h3 全核心节点 ⇒ 自定义节点版本集合**如实记空对象**，不记 null 冒充（lead 任务书 2026-12-06）。
      customNodeVersions: {},
      models: H3_MODELS,
    },
    sampling: Object.freeze({ steps: 4, sampler: 'res_multistep', scheduler: 'simple', denoise: 1.0, fps: 24, length: 39 }),
    /**
     * 显存口径：**单模型增量不可观测**（GB10 上 NVML 掉线，nvidia-smi 读数 N/A ⇒ 一律 unobserved/null，
     * 绝不拿池峰值冒充单模型峰值）。Staged 权重合计与池峰值是池口径事实，原样登记但标 caliber。
     */
    vramProfile: null,
    vramCaliber: Object.freeze({
      source: 'measured',
      caliber: 'pool_staged_weights',
      stagedWeightMB: ATTEST_H3.stagedWeightMB,
      poolPeakGiB: ATTEST_H3.poolPeakGiB,
      perModelIncrement: 'unobserved', // NVML 掉线 ⇒ 单模型增量不可剥离，不猜数
      why: 'Day 0 attest：激活峰值 unobserved；Staged 35.5G 是 TE+UNet+VAE 的池口径合计，不是单模型峰值',
    }),
    wallMs: Object.freeze({ value: ATTEST_H3.wallMs, source: 'measured', note: ATTEST_H3.wallMsSource }),
    evidence: {
      promptId: ATTEST_H3.promptId,
      host: ATTEST_H3.host,
      wallMs: ATTEST_H3.wallMs,
      seed: 42,
      out: `sha256:${ATTEST_H3.artifactSha256}`,
    },
    attest: { file: 'docs/attest/m3-feasibility-2026-12-06.json', attestedAt: '2026-12-06T09:16:00+08:00', graph: 'docs/attest/m3-day0-graphs/h3_graph.py' },
    /**
     * ⚠ 训练范围旗 + 默认镜头时长定档（2026-12-08 用户裁决修订决策②：留空 ⇒ 回落本配方
     * attest 档，不再拒跑；票面 wallMs 预算是成本可见的安全阀）。h3 训练范围 ~124–362 帧
     * （节点 tooltip，source=inferred 自节点文档）；Day 0 的 39 帧在「支持但训练范围外」档
     * ——**默认档即 attest 档**，frameRangeFlag 如实保留越界旗，不洗白。
     */
    defaultLength: 39, // 留空回落档 = Day 0 attest 真跑档（训练范围外旗见 frameRangeFlag）
    frameRangeFlag: Object.freeze({
      trainedRangeFrames: [124, 362],
      trainedRangeSource: 'inferred', // 节点 tooltip（MiniMaxH3ImageToVideo.length），不是实测
      day0Frames: 39,
      day0Position: 'supported-but-outside-trained-range',
      note: '39 帧真跑成立（measured），但默认镜头时长定档前必须补一次 124 帧训练范围内实证（lead 排期，决策②）；定档前 defaultLength 恒 null',
    }),
  },

  // h3 i2v（2026-12-08 能力矩阵补足 · attest m6）：首帧图像条件化图生视频。
  // 结构锁＝t2v 图＋LoadImage＋first_frame；其余档位/口径与 h3 t2v 同源同纪律。
  'minimax.h3.fl2va.i2v': {
    id: 'minimax.h3.fl2va.i2v',
    provider: 'video',
    revision: 1,
    kind: 'video',
    engine: 'h3',
    mode: 'i2v',
    graphText: H3_I2V_GRAPH_TEXT,
    sha16: H3_I2V_SHA16,
    argBindings: Object.freeze({ ...H3_ARG_BINDINGS, refImage: 'IMG.image' }),
    floatBindings: H3_FLOAT_BINDINGS,
    presets: {
      'day0-min': { width: 832, height: 480, length: 39, steps: 4 },
      'vae-int8': { vaeVideo: 'minimax_h3_video_vae_int8_convrot.safetensors' },
      'vae-fp16-fallback': { vaeVideo: 'minimax_h3_video_vae_fp16.safetensors' },
    },
    vaeDefault: 'minimax_h3_video_vae_int8_convrot.safetensors',
    vaeFallback: 'minimax_h3_video_vae_fp16.safetensors',
    vaeDefaultAttested: false,
    defaultResolution: Object.freeze({ width: 832, height: 480 }),
    unattestedPresets: Object.freeze([
      'turbo-4step-768p',
      'ref2v-turbo-4step',
      'latent-upscale',
    ]),
    requires: {
      nodes: { core: [...H3_CORE_NODES, 'LoadImage'], custom: [] },
      comfyCommit: ATTEST_H3.comfyCommit,
      customNodeVersions: {},
      models: H3_MODELS,
    },
    sampling: Object.freeze({ steps: 4, sampler: 'res_multistep', scheduler: 'simple', denoise: 1.0, fps: 24, length: 39 }),
    vramProfile: null,
    vramCaliber: Object.freeze({
      source: 'measured',
      caliber: 'pool_staged_weights',
      stagedWeightMB: ATTEST_H3.stagedWeightMB,
      poolPeakGiB: ATTEST_H3.poolPeakGiB,
      perModelIncrement: 'unobserved',
      why: '同 h3 t2v：GB10 NVML 掉线 ⇒ 单模型增量不可剥离，不猜数',
    }),
    wallMs: Object.freeze({ value: ATTEST_H3_I2V.wallMs, source: ATTEST_H3_I2V.wallMs != null ? 'measured' : null, note: ATTEST_H3_I2V.note }),
    evidence: {
      promptId: ATTEST_H3_I2V.promptId,
      host: ATTEST_H3_I2V.host,
      wallMs: ATTEST_H3_I2V.wallMs,
      seed: ATTEST_H3_I2V.seed,
      out: ATTEST_H3_I2V.out ? `sha256:${ATTEST_H3_I2V.out}` : null,
    },
    attest: { file: 'docs/attest/m6-h3-i2v-2026-12-08.json', attestedAt: ATTEST_H3_I2V.attestedAt },
    defaultLength: 39,
    frameRangeFlag: Object.freeze({
      trainedRangeFrames: [124, 362],
      trainedRangeSource: 'inferred',
      day0Frames: 39,
      day0Position: 'supported-but-outside-trained-range',
      note: '同 h3 t2v：39 帧在训练范围外（旗不洗白）',
    }),
    maxRefs: 1, // 首帧条件化单图（MiniMaxH3ImageToVideo.first_frame）；能力声明 maxRefsByMode 同源此值
  },

  // h3 r2v（2026-12-09 能力扩充 · 用户指示）：参考生视频（ref2va）——主体参考条件化。
  // 结构锁＝t2v 图＋MiniMaxH3ReferenceToVideo＋9×LoadImage 预接 ref_images；档位/口径与 h3 i2v 同源同纪律。
  // prompt 须用 <Picture i> 标签按序指名参考图（节点 description；1-based per type）——
  // agent 流程与 UI 文案都带这条约定（definitions.mjs refAssets 描述＋client.js r2v 提示）。
  'minimax.h3.fl2va.r2v': {
    id: 'minimax.h3.fl2va.r2v',
    provider: 'video',
    revision: 1,
    kind: 'video',
    engine: 'h3',
    mode: 'r2v',
    graphText: H3_R2V_GRAPH_TEXT,
    sha16: H3_R2V_SHA16,
    argBindings: Object.freeze({
      ...H3_ARG_BINDINGS,
      // r2v 参考图绑定：IMGk.image（k=0..8；模板预接 9 张，compile 按实际 refs 数裁剪）。
      // 与 i2v 的 refImage:'IMG.image' 同形态——绑定表＝spec→图写入点的契约（首图沿用 refImage 键名，
      // 血缘/上传名兼容 i2v 的 refImageName 字段口径）。
      ...Object.fromEntries(Array.from({ length: H3_R2V_MAX_REFS }, (_, i) => [i === 0 ? 'refImage' : `refImage${i}`, `IMG${i}.image`])),
      refImageSize: '6.ref_image_size',
    }),
    floatBindings: H3_FLOAT_BINDINGS,
    presets: {
      'day0-min': { width: 832, height: 480, length: 39, steps: 4 },
      'vae-int8': { vaeVideo: 'minimax_h3_video_vae_int8_convrot.safetensors' },
      'vae-fp16-fallback': { vaeVideo: 'minimax_h3_video_vae_fp16.safetensors' },
    },
    vaeDefault: 'minimax_h3_video_vae_int8_convrot.safetensors',
    vaeFallback: 'minimax_h3_video_vae_fp16.safetensors',
    vaeDefaultAttested: false, // 同 h3 i2v：int8 默认档真跑验证留 lead 排期
    defaultResolution: Object.freeze({ width: 832, height: 480 }),
    unattestedPresets: Object.freeze([
      'turbo-4step-768p', // loras/minimax_h3_fl2v_turbo_4step_768p：盘上有，未 attest
      'latent-upscale', // latent_upscale_models/minimax_h3_latent_upscaler：未 attest
      // 注：t2v/i2v 条目里的 'ref2v-turbo-4step' 未 attested 旗保留不动（锁字节）——
      // 该预设的主体（ref2v 路径）现已是本配方本身；turbo-4step 变体仍未 attest。
    ]),
    requires: {
      nodes: { core: [...H3_R2V_CORE_NODES], custom: [] }, // ReferenceToVideo/LoadImage 均核心节点（nodes_minimax_h3.py 在 comfy_extras）
      comfyCommit: ATTEST_H3.comfyCommit,
      customNodeVersions: {}, // 全核心节点 ⇒ 如实记空（同 h3 全链口径）
      models: H3_MODELS,
    },
    sampling: Object.freeze({ steps: 4, sampler: 'res_multistep', scheduler: 'simple', denoise: 1.0, fps: 24, length: 39 }),
    vramProfile: null,
    vramCaliber: Object.freeze({
      source: 'measured',
      caliber: 'pool_staged_weights',
      stagedWeightMB: ATTEST_H3.stagedWeightMB,
      poolPeakGiB: ATTEST_H3.poolPeakGiB,
      perModelIncrement: 'unobserved',
      why: '同 h3 t2v：GB10 NVML 掉线 ⇒ 单模型增量不可剥离，不猜数',
    }),
    wallMs: Object.freeze({ value: ATTEST_H3_R2V.wallMs, source: ATTEST_H3_R2V.wallMs != null ? 'measured' : null, note: ATTEST_H3_R2V.note }),
    evidence: {
      promptId: ATTEST_H3_R2V.promptId,
      host: ATTEST_H3_R2V.host,
      wallMs: ATTEST_H3_R2V.wallMs,
      seed: ATTEST_H3_R2V.seed,
      out: ATTEST_H3_R2V.out ? `sha256:${ATTEST_H3_R2V.out}` : null,
    },
    attest: { file: 'docs/attest/m7-h3-r2v-2026-12-09.json', attestedAt: ATTEST_H3_R2V.attestedAt },
    defaultLength: 39, // 回落档＝attest 真跑档（2026-12-08 裁决修订决策②同口径）
    frameRangeFlag: Object.freeze({
      trainedRangeFrames: [124, 362],
      trainedRangeSource: 'inferred', // ReferenceToVideo.length 节点 tooltip（"trained range is ~124-362"，与 ImageToVideo 同档）
      day0Frames: 39,
      day0Position: 'supported-but-outside-trained-range',
      note: '同 h3 i2v：39 帧在训练范围外（旗不洗白）；节点默认档 124 帧在范围内但参考 token 逐步随采样 ⇒ 更慢',
    }),
    /** r2v 特有：参考图上限（节点 autogrow max=9）与 ref_image_size 档位口径。
     *  模板锁 'match'（字节锁）；改档走 providerParams.refImageSize（compile 写 6.ref_image_size）。
     *  ref_image_size 语义（节点 tooltip）：'match'＝参考图保比例降采样到生成像素面积；
     *  'max'＝参考管线 2048px 短边（主体一致性最好，但参考 token 逐步随采样 ⇒ 可能慢数倍）。 */
    maxRefs: 9,
    refImageSizeDefault: 'match',
  },

  'ltx25.distilled.nvfp4.t2v': {
    id: 'ltx25.distilled.nvfp4.t2v',
    provider: 'video',
    revision: 1,
    kind: 'video',
    engine: 'ltx',
    mode: 't2v',
    /** 量化档定案旗（lead 决策③ 2026-12-06）：nvfp4 定案，**不做 int8 对比、代码里不留
     *  int8 切换分支**。模板默认 int8，盘上 NVFP4 版按用户量化纪律（NVFP4>int8>fp8）切换，
     *  Day 0 真跑成立（attest Q3）。 */
    quantLock: 'nvfp4',
    graphText: LTX_GRAPH_TEXT,
    sha16: LTX_SHA16,
    argBindings: LTX_ARG_BINDINGS,
    floatBindings: LTX_FLOAT_BINDINGS,
    presets: {
      'day0-min': { width: 512, height: 512, length: 49, steps: 9 }, // Day 0 实跑档（attest Q3；steps=9-sigma 单段）
    },
    unattestedPresets: Object.freeze([
      'two-stage-upscale', // 官方模板第二阶段 latent upscale：Day 0 未纳入，未 attest
    ]),
    requires: {
      nodes: { core: [...LTX_CORE_NODES], custom: [] }, // LTXV* 全在 comfy_extras（2026-12-06 源码核实）
      comfyCommit: ATTEST_LTX.comfyCommit,
      customNodeVersions: {}, // 如实记空（ComfyUI-LTXVideo 包在盘但本配方一条节点都没用到）
      models: LTX_MODELS,
    },
    sampling: Object.freeze({
      steps: 9, // 9-sigma 单段（ManualSigmas 的字面量就是 9 个 sigma 值）
      sampler: 'euler_ancestral',
      sigmas: '1.0, 0.99375, 0.9875, 0.98125, 0.975, 0.909375, 0.725, 0.421875, 0.0',
      videoCfg: 1.0,
      audioCfg: 1.0,
      fps: 24,
      length: 49,
    }),
    vramProfile: null, // 同 h3：单模型增量 unobserved
    vramCaliber: Object.freeze({
      source: 'measured',
      caliber: 'pool_staged_weights',
      stagedWeightMB: ATTEST_LTX.stagedWeightMB,
      poolPeakGiB: ATTEST_LTX.poolPeakGiB,
      perModelIncrement: 'unobserved',
      why: 'Day 0 attest：单模型增量不可剥离；Staged 32.4G 是池口径合计',
    }),
    wallMs: Object.freeze({ value: ATTEST_LTX.wallMs, source: 'measured', note: ATTEST_LTX.wallMsSource }),
    evidence: {
      promptId: ATTEST_LTX.promptId,
      host: ATTEST_LTX.host,
      wallMs: ATTEST_LTX.wallMs,
      seed: 42,
      out: `sha256:${ATTEST_LTX.artifactSha256}`,
    },
    attest: { file: 'docs/attest/m3-feasibility-2026-12-06.json', attestedAt: '2026-12-06T09:16:00+08:00', graph: 'docs/attest/m3-day0-graphs/ltx_graph.py' },
    /** LTX 的音轨偏差（Day 0 实测）：音轨 1.93s 比视频 2.04s 短 ~0.11s ⇒ compose 按视频轨对齐。 */
    audioDeviation: Object.freeze({ note: 'LTX 产物音轨比视频短 ~0.11s（模型行为，Day 0 如实记录）；compose 拼接时按视频轨时长对齐', source: 'measured' }),
    // 未给分辨率时的回落：Day 0 真跑档（attest Q3 实跑就是 512×512，measured）。时长未定档（决策②）⇒ 见 defaultLength 旗。
    defaultResolution: Object.freeze({ width: 512, height: 512 }),
    defaultLength: 49, // 留空回落档 = Day 0 attest 真跑档（2026-12-08 用户裁决修订决策②）
  },
  /**
   * LTX i2v（2026-12-08 attest m4 · docs/attest/m4-ltx-i2v-2026-12-08.json）：首帧条件化图生视频。
   * 图锁字节从归档直读（单一事实源）：当天真跑那张 canonical 图（ref = 库内图 sha256:6b4a1d97…）。
   * `IMG.image` 是占位名：compile 按 ctx 覆成确定性上传名；submit 先 /upload/image 把 ref 字节
   * 用同名传上去再提交图。ref 身份经 assetId（内容寻址）进 lineage，不拿文件名冒充。
   */
  'ltx25.distilled.nvfp4.i2v': {
    id: 'ltx25.distilled.nvfp4.i2v',
    provider: 'video',
    revision: 1,
    kind: 'video',
    engine: 'ltx',
    mode: 'i2v',
    quantLock: 'nvfp4',
    graphText: LTX_I2V_GRAPH_TEXT,
    sha16: LTX_I2V_SHA16,
    argBindings: Object.freeze({ ...LTX_ARG_BINDINGS, refImage: 'IMG.image' }),
    floatBindings: LTX_FLOAT_BINDINGS,
    presets: {},
    unattestedPresets: Object.freeze([]),
    requires: {
      nodes: { core: [...LTX_CORE_NODES, 'LoadImage'], custom: [] }, // LoadImage 是核心节点；LTXV* 仍全在 comfy_extras
      comfyCommit: ATTEST_LTX.comfyCommit,
      customNodeVersions: {},
      models: LTX_MODELS,
    },
    sampling: Object.freeze({
      steps: 9,
      sampler: 'euler_ancestral',
      sigmas: '1.0, 0.99375, 0.9875, 0.98125, 0.975, 0.909375, 0.725, 0.421875, 0.0',
      videoCfg: 1.0,
      audioCfg: 1.0,
      fps: 24,
      length: 121, // m4 attest 真跑档（121 帧@24fps ≈ 5.04s）；**默认时长仍未定档** ⇒ 调用方显式给
    }),
    vramProfile: null,
    vramCaliber: Object.freeze({
      source: 'measured',
      caliber: 'pool_staged_weights',
      stagedWeightMB: ATTEST_LTX.stagedWeightMB,
      poolPeakGiB: ATTEST_LTX.poolPeakGiB,
      perModelIncrement: 'unobserved',
      why: '同 m3 Day-0 口径：单模型增量不可剥离；i2v 复用同一权重池',
    }),
    wallMs: Object.freeze({ value: 109342, source: 'measured', note: 'm4 attest 真跑：客户端轮询墙钟（submit→history completed），2026-12-08' }),
    evidence: {
      promptId: 'f8c15c88-1769-402e-ac25-6c87da25054b',
      host: ATTEST_LTX.host,
      wallMs: 109342,
      seed: 294716358,
      out: 'sha256:07a946b1276a073664103df182961c5cf986cf1cc1007d28da4f298895cadd0c',
      refAssetSha256: 'sha256:6b4a1d9740c2b6fcbb09bc6ed3ad565d4a295a6b7ae9849f6c01e73e055db940',
    },
    attest: { file: 'docs/attest/m4-ltx-i2v-2026-12-08.json', attestedAt: '2026-12-08T15:20:00+08:00', graph: 'docs/attest/m4-ltx-i2v-graph.json' },
    audioDeviation: Object.freeze({ note: 'LTX 产物音轨比视频短 ~0.11s（模型行为，同 m3 Day-0）；compose 拼接时按视频轨对齐', source: 'measured' }),
    defaultResolution: Object.freeze({ width: 512, height: 512 }),
    defaultLength: 121, // 留空回落档 = m4 attest 真跑档（121 帧@24fps ≈ 5.04s；2026-12-08 用户裁决修订决策②）
    maxRefs: 1, // 首帧条件化单图；能力声明 maxRefsByMode 同源此值
  },
});

/** @returns {string[]} 配方 id 列表 */
export function listVideoRecipes() {
  return Object.keys(VIDEO_RECIPES);
}

/**
 * 按 engine/id 取配方。**没有匹配就抛，不"挑一个看起来像的"**（无偷换纪律同工具层）。
 * @param {{engine?:string, id?:string}} [want]
 */
export function videoRecipeFor(want = {}) {
  const found = Object.values(VIDEO_RECIPES).filter((r) => (!want.id || r.id === want.id) && (!want.engine || r.engine === want.engine));
  if (!found.length) {
    const e = new Error(`BAD_SPEC: 没有覆盖 engine=${want.engine ?? '?'}${want.id ? `、id=${want.id}` : ''} 的视频配方（现有：${listVideoRecipes().join(', ')}）→ 拒绝执行，不借用别的图`);
    e.code = 'BAD_SPEC';
    throw e;
  }
  if (found.length > 1 && !want.id && !want.engine) {
    const e = new Error(`BAD_SPEC: 有 ${found.length} 条视频配方（${found.map((r) => r.id).join(', ')}）→ 必须显式给 recipeId 或 engine，不替用户挑`);
    e.code = 'BAD_SPEC';
    throw e;
  }
  return found[0];
}

/** 配方锁值：`{sha16, comfyCommit, customNodeVersions}` —— 与 §2.6 的 recipe 块同形。 */
export function videoRecipeBits(recipe) {
  return {
    id: recipe.id,
    sha16: recipe.sha16 ?? recipeSha16(recipe.graphText).sha16,
    comfyCommit: recipe.requires.comfyCommit,
    customNodeVersions: recipe.requires.customNodeVersions,
  };
}