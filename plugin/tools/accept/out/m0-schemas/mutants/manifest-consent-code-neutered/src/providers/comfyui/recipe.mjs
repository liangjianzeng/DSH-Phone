// ComfyUI 配方注册表（M1-01 · 主方案 §3.9「图是数据资产，不是代码」）
// ────────────────────────────────────────────────────────────────────────────
// **唯一权威来源**是 `docs/attest/gen-geekpro-2026-12-03.json`（2026-12-03 GeekPro 首张真图）。
// 下面的 `*_TEXT` 常量由脚本从该文件**逐字节摘录**（`String.raw`，不做转写），
// `src/providers/comfyui/selfcheck.mjs` 会重新读原文件比对 —— 手抄错一个字符就判红。
//
// 三条写死的纪律：
//  · **永不执行外部/用户提交的 workflow**：能提交的只有本表里的 `graphApiFormat`；
//  · **三重锁**：`recipeSha16` + `comfyCommit` + `customNodeVersions`，任一不符 → `RECIPE_DRIFT`，
//    在 `nextAction` 里区分「图漂移」与「节点版本漂移」（**不另立新 code**）；
//  · **`evidence` 可以为 null，但必须写 null**，不许伪造。
//
// `1.0` 的坑（见 json-canonical.mjs 头注）：图里的 `"cfg": 1.0` / `"denoise": 1.0` 是 Python
// 浮点字面量，`JSON.parse` 会把它变成 `1` 从而改变哈希 ⇒ 图以**文本**形态驻留，哈希在文本上算。
'use strict';

import { recipeSha16, canonicalJsonText, pyfloat, PYFLOAT_MARK } from './json-canonical.mjs';
/**
 * 显存口径（lead 2026-12-04 裁定 + 账本线给的数与口径）。
 * ────────────────────────────────────────────────────────────────────────────
 * 两套口径**并存、不互相覆盖**，因为它们回答的是两个问题：
 *   · `shared`：设备级 `nvidia-smi memory.used` 相减（7807 / 7893 MiB）。它只能相减、**不能归属**
 *     到某个进程 —— 同一台机器上 ACE-Step 常驻就占着 235.4 MiB。所以它是"口径受限"的历史值，
 *     原位保留、不许删、也不许被当成我方独占峰值（lead 那条规则继续成立）。
 *   · `exclusive`：按进程读数（WDDM `\GPU Process Memory(pid_*)\Dedicated Usage` @5Hz）——
 *     空闲常驻 5990、峰值 7534(512²) / 7622(1024²)，边际 = 峰值 − 空闲常驻 = **1544 / 1632 MiB**。
 *     边际是 `derived`（推导串照抄原文），峰值是 `measured`（引 perf 取证文件）。
 * 数来自 `docs/attest/perf-geekpro-2026-12-04.json` 的 `measurements.vramExclusive`；
 * 自检会去那个文件里把这几个数与推导串对一遍 —— 引证不许只写个文件名。
 */
export const VRAM_CALIBER = Object.freeze({
  source: 'measured',
  measuredFrom: 'docs/attest/perf-geekpro-2026-12-04.json',
  counter: 'WDDM \GPU Process Memory(pid_36848_*)\Dedicated Usage @5.00Hz',
  idleResidentMiB: 5990,
  peaks: Object.freeze({ '512x512': 7534, '1024x1024': 7622 }),
  marginal: Object.freeze({
    '512x512': Object.freeze({ value: 1544, source: 'derived', derivation: 'ComfyUI-only peak minus ComfyUI-only idle resident: 7534.0 - 5990.0' }),
    '1024x1024': Object.freeze({ value: 1632, source: 'derived', derivation: 'ComfyUI-only peak minus ComfyUI-only idle resident: 7622.0 - 5990.0' }),
  }),
  // 仪器限制如实写：批内每轮"峰值"是同一个高原（allocator 不还 reserved），只有会话首轮才是真新高水位
  limitation: 'allocator-plateau：PyTorch caching allocator 跑完不把 reserved 还给驱动 ⇒ 批内各轮峰值同源，只有会话首轮是真正新高水位',
  sharedCaliber: Object.freeze({
    peakMiB: Object.freeze({ '512x512': 7807, '1024x1024': 7893 }),
    scopeLimited: true,
    why: '设备级 nvidia-smi memory.used 只能相减、不能归属进程（同机 ACE-Step 常驻 235.4 MiB）⇒ 不许当我方独占峰值',
  }),
});

/** 独占口径的边际必须能被减法自证（自检与调用方都别抄数）。 */
export function vramMarginalMiB(size = '512x512', cal = VRAM_CALIBER) {
  const m = cal.marginal[size];
  if (!m) return null;
  const peak = cal.peaks[size];
  const derived = peak - cal.idleResidentMiB;
  if (derived !== m.value) {
    throw Object.assign(new Error(`vramProfile 口径自相矛盾：${size} 峰值 ${peak} − 空闲 ${VRAM_CALIBER.idleResidentMiB} = ${derived}，但登记的是 ${m.value}`),
      { code: 'DEPENDENCY_MISSING', reasons: [`VRAM_CALIBER_MISMATCH:${size}`], nextAction: '照 perf 取证文件 measurements.vramExclusive 改回一致，别手改一个数' });
  }
  return m.value;
}

const PYF_MARK = PYFLOAT_MARK;
// attest `recipe.workflow` —— API-format 图，唯一可提交形态（原样摘录）
const GRAPH_TEXT = String.raw`{
      "1": {
        "class_type": "UnetLoaderGGUF",
        "inputs": {
          "unet_name": "qwen-image-2.1-turbo-Q5_K_M.gguf"
        }
      },
      "2": {
        "class_type": "CLIPLoader",
        "inputs": {
          "clip_name": "qwen3vl_8b_int8_convrot.safetensors",
          "type": "qwen_image",
          "device": "cpu"
        }
      },
      "3": {
        "class_type": "VAELoader",
        "inputs": {
          "vae_name": "qwen_image_2.1_vae_bf16_comfyorg.safetensors"
        }
      },
      "4": {
        "class_type": "TextEncodeQwenImage21",
        "inputs": {
          "clip": [
            "2",
            0
          ],
          "prompt": "A small red fox wearing a tiny yellow raincoat standing on a wet cobblestone street in the rain, cozy street lamp glow, puddle reflections, shallow depth of field, cinematic photography, sharp focus",
          "negative_prompt": "blurry, low quality, text, watermark",
          "resolution": 512,
          "images": []
        }
      },
      "4n": {
        "class_type": "CLIPTextEncode",
        "inputs": {
          "clip": [
            "2",
            0
          ],
          "text": "blurry, low quality, text, watermark"
        }
      },
      "5": {
        "class_type": "EmptyLatentImage",
        "inputs": {
          "width": 512,
          "height": 512,
          "batch_size": 1
        }
      },
      "7": {
        "class_type": "VAEDecode",
        "inputs": {
          "samples": [
            "6",
            0
          ],
          "vae": [
            "3",
            0
          ]
        }
      },
      "8": {
        "class_type": "SaveImage",
        "inputs": {
          "images": [
            "7",
            0
          ],
          "filename_prefix": "attest/g512c"
        }
      },
      "6": {
        "class_type": "KSampler",
        "inputs": {
          "model": [
            "1",
            0
          ],
          "positive": [
            "4",
            0
          ],
          "negative": [
            "4",
            1
          ],
          "latent_image": [
            "5",
            0
          ],
          "seed": 20261203,
          "steps": 8,
          "cfg": 1.0,
          "sampler_name": "euler",
          "scheduler": "simple",
          "denoise": 1.0
        }
      }
    }`;
// attest `recipe.weights` —— 权重身份（**内容 sha 未记**，见 RECIPE.requires.models 的注释）
const WEIGHTS_TEXT = String.raw`{
      "diffusion": {
        "file": "qwen-image-2.1-turbo-Q5_K_M.gguf",
        "dir": "E:\\Unsloth\\models (extra_model_paths.yaml xtheater_weights -> diffusion_models/unet/vae)",
        "sizeMiB": 5141,
        "loader": "UnetLoaderGGUF"
      },
      "textEncoder": {
        "file": "qwen3vl_8b_int8_convrot.safetensors",
        "dir": "E:\\ComfyUI\\models\\text_encoders",
        "sizeMiB": 8917,
        "loader": "CLIPLoader type=qwen_image device=cpu",
        "hiddenSize": 4096
      },
      "vae": {
        "file": "qwen_image_2.1_vae_bf16_comfyorg.safetensors",
        "dir": "E:\\ComfyUI\\models\\vae",
        "sizeMiB": 644,
        "loader": "VAELoader"
      },
      "downloadedDuringRun": false,
      "note": "No weights fetched; >200 MB download ban respected. No checkpoint exists on this box (models/checkpoints is empty), so the GGUF-UNET path is the only viable out-image route."
    }`;
// attest `recipe.sampling` —— 采样档
const SAMPLING_TEXT = String.raw`{
      "steps": 8,
      "cfg": 1.0,
      "sampler": "euler",
      "scheduler": "simple",
      "denoise": 1.0,
      "batch": 1,
      "shift": "auto from supported_models.QwenImage21.sampling_settings (multiplier 1.0, shift 0.69 @1024) - no ModelSamplingSD3 node needed"
    }`;
// attest `attested` —— 真机用量与产物指针（`source:'measured'` 的唯一来源）
const ATTESTED_TEXT = String.raw`{
    "recipe_sha16": "0695a1463425471f",
    "usage": {
      "gpuMs": 59126,
      "vramPeakMiB": 7807,
      "wallMs": 59451
    },
    "vramProfile": {
      "peakMiB": 7807,
      "warmMs": 37072,
      "wallMs": 59451,
      "source": "measured"
    },
    "evidence": {
      "host": "GeekPro/100.100.140.75",
      "externalId": "07339089-5166-49d6-90cf-04511865f9b8",
      "out": "e7e3541f4e04a7aa776262da58c0defef0ff5829bbc1a92900085d3c3bd02fc0"
    },
    "resolution": "512x512",
    "measurementNotes": [
      "wallMs = client-side submit->history-visible for the first successful 512 run (59.5 s; the 8.7 GB int8 Qwen3-VL-8B text encoder was still cold, so loader node 2 executed).",
      "warmMs = identical 512 recipe with a new seed (20261204) so the KSampler genuinely re-ran; all three loaders were cached, i.e. weights resident (37.1 s).",
      "vramPeakMiB = max memory.used sampled at 500 ms across the recipe's genuine runs on a shared GPU; absolute floor was ~387 MiB idle (dwm + SodaMusic + ACE-Step) and other tenants may add load.",
      "gpuMs is the server's own /api/jobs execution_end_time - execution_start_time; it agrees with wallMs within 273 ms (HTTP + 200 ms poll granularity).",
      "A second 512 pass (g512warm, identical seed) returned in 282 ms with EVERY node including the KSampler cached: that is a cache re-save, not a generation, so it is excluded from usage and from artifacts. fakeArtifactCount stays 0.",
      "vramPeakMiB is now the max memory.used strictly inside ComfyUI's own execution_start_time..execution_end_time for the recipe's genuine runs (the earlier whole-loop figure is retained per run as rawPeakOverWholeLoopMiB; the 500 ms sampler loop ran to its 420 s cap and could otherwise bleed into a neighbouring run)."
    ]
  }`;
// attest `runs[]` —— 每次跑的 cachedNodes / timing / artifact（回放夹具的素材，selfcheck 直接吃它）
const RUNS_TEXT = String.raw`[
    {
      "tag": "g512c",
      "role": "first-success (512, weights partially resident)",
      "prompt_id": "07339089-5166-49d6-90cf-04511865f9b8",
      "resolution": "512x512",
      "steps": 8,
      "cfg": 1.0,
      "seed": 20261203,
      "status": "success",
      "wsEvents": [
        "execution_start",
        "execution_cached",
        "execution_success"
      ],
      "cachedNodes": [
        "1",
        "3",
        "5"
      ],
      "wallMs": 59451,
      "submitHttpMs": 12,
      "serverExecStartMs": 1796299522077,
      "serverExecEndMs": 1796299581203,
      "gpuMs": 59126,
      "vramPeakMiB": 7197,
      "vramSamples": 120,
      "preSubmitFreeMiB": 10474,
      "preSubmitUsedMiB": 5577,
      "genuineArtifact": true,
      "artifact": {
        "file": "artifacts/g512c_e7e3541f.png",
        "remote": "attest/g512c_00001_.png",
        "sha256": "e7e3541f4e04a7aa776262da58c0defef0ff5829bbc1a92900085d3c3bd02fc0",
        "bytes": 409348,
        "width": 512,
        "height": 512,
        "contentType": "image/png"
      },
      "vramRecomputed": {
        "windowDefinition": "nvidia-smi samples inside ComfyUI's own execution_start_time..execution_end_time (±1500 ms padded variant)",
        "executionWindow": {
          "samples": 116,
          "peakMiB": 7197,
          "medianMiB": 5577,
          "minMiB": 5577
        },
        "paddedWindow": {
          "samples": 122,
          "peakMiB": 7197,
          "medianMiB": 5577,
          "minMiB": 5577
        },
        "loopSpanMs": 65277,
        "rawPeakOverWholeLoopMiB": 7197
      }
    },
    {
      "tag": "g512warm",
      "role": "EXCLUDED-cache-hit (identical seed: KSampler cached, not a generation)",
      "prompt_id": "cab94d03-0fb3-4820-b7d4-69f7573e9cd7",
      "resolution": "512x512",
      "steps": 8,
      "cfg": 1.0,
      "seed": 20261203,
      "status": "success",
      "wsEvents": [
        "execution_start",
        "execution_cached",
        "execution_success"
      ],
      "cachedNodes": [
        "1",
        "2",
        "3",
        "4",
        "5",
        "6",
        "7"
      ],
      "wallMs": 282,
      "submitHttpMs": 8,
      "serverExecStartMs": 1796299626144,
      "serverExecEndMs": 1796299626177,
      "gpuMs": 33,
      "vramPeakMiB": 6261,
      "vramSamples": 5,
      "preSubmitFreeMiB": 9790,
      "preSubmitUsedMiB": 6261,
      "genuineArtifact": false,
      "artifact": null,
      "vramRecomputed": {
        "windowDefinition": "nvidia-smi samples inside ComfyUI's own execution_start_time..execution_end_time (±1500 ms padded variant)",
        "executionWindow": null,
        "paddedWindow": {
          "samples": 6,
          "peakMiB": 6261,
          "medianMiB": 6261,
          "minMiB": 6261
        },
        "loopSpanMs": 6645,
        "rawPeakOverWholeLoopMiB": 6261
      }
    },
    {
      "tag": "g512w2",
      "role": "warm repeat (512, new seed, all weights resident)",
      "prompt_id": "22e75a13-3d7d-4bca-b5c5-7d4dcefe32ce",
      "resolution": "512x512",
      "steps": 8,
      "cfg": 1.0,
      "seed": 20261204,
      "status": "success",
      "wsEvents": [
        "execution_start",
        "execution_cached",
        "execution_success"
      ],
      "cachedNodes": [
        "1",
        "2",
        "3"
      ],
      "wallMs": 37072,
      "submitHttpMs": 9,
      "serverExecStartMs": 1796299767915,
      "serverExecEndMs": 1796299804714,
      "gpuMs": 36799,
      "vramPeakMiB": 7807,
      "vramSamples": 77,
      "preSubmitFreeMiB": 9788,
      "preSubmitUsedMiB": 6263,
      "genuineArtifact": true,
      "artifact": {
        "file": "artifacts/g512w2_279ec54a.png",
        "remote": "attest/g512w2_00001_.png",
        "sha256": "279ec54ac592201231482649af1728ffe04a5fb62e97b6ab634945f90e6727ee",
        "bytes": 421170,
        "width": 512,
        "height": 512,
        "contentType": "image/png"
      },
      "vramRecomputed": {
        "windowDefinition": "nvidia-smi samples inside ComfyUI's own execution_start_time..execution_end_time (±1500 ms padded variant)",
        "executionWindow": {
          "samples": 72,
          "peakMiB": 7807,
          "medianMiB": 6263,
          "minMiB": 6263
        },
        "paddedWindow": {
          "samples": 78,
          "peakMiB": 7807,
          "medianMiB": 6263,
          "minMiB": 6263
        },
        "loopSpanMs": 45929,
        "rawPeakOverWholeLoopMiB": 7807
      }
    },
    {
      "tag": "g1024a",
      "role": "high-res (1024, all weights resident)",
      "prompt_id": "90366a57-31e5-4a06-ab40-a381b1d1b982",
      "resolution": "1024x1024",
      "steps": 8,
      "cfg": 1.0,
      "seed": 20261203,
      "status": "success",
      "wsEvents": [
        "execution_start",
        "execution_cached",
        "execution_success"
      ],
      "cachedNodes": [
        "1",
        "2",
        "3"
      ],
      "wallMs": 48446,
      "submitHttpMs": 11,
      "serverExecStartMs": 1796299634838,
      "serverExecEndMs": 1796299683021,
      "gpuMs": 48183,
      "vramPeakMiB": 7893,
      "vramSamples": 98,
      "preSubmitFreeMiB": 9790,
      "preSubmitUsedMiB": 6261,
      "genuineArtifact": true,
      "artifact": {
        "file": "artifacts/g1024a_2526023f.png",
        "remote": "attest/g1024a_00001_.png",
        "sha256": "2526023f66ad918942927cc724f75a505964013c464808306b0eed06402825ec",
        "bytes": 1543241,
        "width": 1024,
        "height": 1024,
        "contentType": "image/png"
      },
      "vramRecomputed": {
        "windowDefinition": "nvidia-smi samples inside ComfyUI's own execution_start_time..execution_end_time (±1500 ms padded variant)",
        "executionWindow": {
          "samples": 94,
          "peakMiB": 7893,
          "medianMiB": 6261,
          "minMiB": 6261
        },
        "paddedWindow": {
          "samples": 100,
          "peakMiB": 7893,
          "medianMiB": 6261,
          "minMiB": 6261
        },
        "loopSpanMs": 54227,
        "rawPeakOverWholeLoopMiB": 7893
      }
    }
  ]`;
// attest `failures[]` —— 两次 RECIPE_DRIFT 的原始 exception（分类第一手依据）
const FAILURES_TEXT = String.raw`[
    {
      "prompt_id": "9924ac3b-6607-4fd5-872a-c79c7018df50",
      "classification": "RECIPE_DRIFT",
      "node": "3/VAELoader",
      "exception": "RuntimeError: size mismatch for encoder.conv_in.weight: copying [96,4,3,3] ... expected [128,3,3,3]",
      "cause": "E:\\Unsloth\\models\\qwen_image_2.1_vae_bf16.safetensors is a diffusers AutoencodingEngine (4-channel) and is not loadable as a ComfyUI Qwen-Image VAE, despite appearing in the VAELoader combo.",
      "wallMs": 616,
      "gpuMs": 285,
      "fix": "use qwen_image_2.1_vae_bf16_comfyorg.safetensors"
    },
    {
      "prompt_id": "dd791eb8-7c47-4db5-854d-74c54d0d4f63",
      "classification": "RECIPE_DRIFT",
      "node": "6/KSampler",
      "exception": "RuntimeError: Given normalized_shape=[4096], expected input with shape [*4096], but got input of size[1, 46, 3584]",
      "cause": "Qwen-Image-2.1 GGUF expects 4096-d conditioning; qwen_2.5_vl_7b_fp8_scaled.safetensors emits 3584 (Qwen2.5-VL-7B). comfy/sd.py:2128 gates the Qwen-Image-2.1 clip target on CLIPType.QWEN_IMAGE + TEModel.QWEN3VL_8B, so the TE must be a Qwen3-VL-8B.",
      "wallMs": 51153,
      "gpuMs": 50741,
      "fix": "clip_name=qwen3vl_8b_int8_convrot.safetensors with type=qwen_image (and TextEncodeQwenImage21, whose tokenizer/TE are hardcoded model_type=qwen3vl_8b)"
    }
  ]`;

const ATTEST = JSON.parse(require_attest_meta());

// i2i 图（2026-12-08 能力矩阵补足）：t2i 图派生 + LoadImage 进 TextEncodeQwenImage21。
// images 是 COMFY_AUTOGROW_V3：API 形态＝**点号扁平键**（"images.image_1": 链接对；
// dynamic_paths 机制，comfy_api/latest/_io.py parse_class_inputs/_expand 实证）——
// dict 嵌套/位序列表/顶层兄弟键三种形态全递不进槽（m5 diag1-6 逐一证伪：
// dict⇒槽 None⇒零 latent 平色方图；兄弟键⇒execute 收意外 kwarg 炸）。
// 节点 4 的 optional **vae 必须接**（m5 首跑实证：不接 vae ⇒ ref_latents 空 ⇒
// latent 回落 resolution 方形，比例丢失）。KSampler 的 latent 接节点 4 第三出口
// （参考图尺寸 latent，节点 tooltip：尺寸不匹配会 shift the edit）；节点 5
// （EmptyLatentImage）留图不接——width/height 绑定路径保持可解析，i2i 尺寸由节点
// 按参考图比例×resolutionHint 预算反算（比例保真由引擎做，不靠客户端猜）。
const I2I_GRAPH_TEXT = Object.freeze(
  GRAPH_TEXT
    .replace('"4": {', '"IMG": {\n        "class_type": "LoadImage",\n        "inputs": {\n          "image": "REF_PLACEHOLDER"\n        }\n      },\n      "4": {')
    .replace('"images": []', '"images.image_1": [\n            "IMG",\n            0\n          ]')
    .replace('"resolution": 512,\n          "images', '"resolution": 512,\n          "vae": [\n            "3",\n            0\n          ],\n          "images')
    .replace('"latent_image": [\n            "5",\n            0\n          ]', '"latent_image": [\n            "4",\n            2\n          ]'),
);
if (!I2I_GRAPH_TEXT.includes('"images.image_1": [')) {
  throw new Error('I2I_GRAPH_TEXT 派生失败（点号槽键未注入）——拒落半截图');
}
if (!I2I_GRAPH_TEXT.includes('"latent_image": [\n            "4",\n            2\n          ]')) {
  throw new Error('I2I_GRAPH_TEXT 派生失败（latent 未接节点 4 第三出口）——拒落半截图');
}
if (!I2I_GRAPH_TEXT.includes('"vae": [\n            "3",\n            0\n          ],')) {
  throw new Error('I2I_GRAPH_TEXT 派生失败（节点 4 未接 vae ⇒ 比例丢失）——拒落半截图');
}
// m5 attest（2026-12-08 live 跑 · 54108793）：点号槽键形态真跑成立。
const ATTEST_M5 = Object.freeze({
  wallMs: 42049,
  promptId: '54108793-2207-4fa1-831d-b341ba8f2b29',
  seed: 20261208,
  out: '1c99fc1ef5c2c6a3215eedb801a4f042d411bcda430ad979eb6bffa1636e0050',
  attestedAt: '2026-12-08T21:27:00+08:00',
  note: 'm5 live：352×768 竖图（参考图比例×resolutionHint 预算）；内容提示词主导、参考图定几何（edit 式拼接，denoise 1.0）',
});
function require_attest_meta() {
  // 只取几个标量，避免把整份 attest 变成运行时依赖
  return JSON.stringify({
    recipe_sha16: '0695a1463425471f',
    comfy_commit: 'a20552b5efd844ddf4da9dce4f55e313333a9ef9',
    custom_node_versions: { 'ComfyUI-GGUF': { sha: '9ecc3c4', ownGit: true, providedNodesUsed: ['UnetLoaderGGUF'] }, ComfyUI__Manager: { sha: '967de88', ownGit: true, providedNodesUsed: [] } },
    core_nodes_used: ['CLIPLoader', 'VAELoader', 'TextEncodeQwenImage21', 'EmptyLatentImage', 'KSampler', 'VAEDecode', 'SaveImage'],
    manager_installed: true,
    manager_version: 'V3.44',
    host: 'GeekPro/100.100.140.75',
    base_url: 'http://100.100.140.75:8188',
  });
}

/** 图里**实际会执行**的节点：`4n`（CLIPTextEncode）在提交图里但从未执行（negative 走 node 4 输出 1）。
 *  它必须原样留在图里，否则 `sha16` 复现不出 attest 的那个值 —— 别"顺手清理"。 */
export const NEVER_EXECUTED_NODES = Object.freeze(['4n']);

/** 归一化 spec → 图内写入点（主方案 §3.9 `argBindings`）。 */
export const ARG_BINDINGS = Object.freeze({
  prompt: '4.prompt',
  negative: '4.negative_prompt',
  resolutionHint: '4.resolution',
  seed: '6.seed',
  steps: '6.steps',
  cfg: '6.cfg',
  sampler: '6.sampler_name',
  scheduler: '6.scheduler',
  denoise: '6.denoise',
  width: '5.width',
  height: '5.height',
  batch: '5.batch_size',
  filenamePrefix: '8.filename_prefix',
});

/** 浮点档（Python 字面量语义，写进图时必须保 `1.0` 形态）。 */
export const FLOAT_BINDINGS = Object.freeze(['cfg', 'denoise']);

const weights = JSON.parse(WEIGHTS_TEXT);
const sampling = JSON.parse(SAMPLING_TEXT);
/**
 * 浮点档的**字面量**（`1.0` 而不是 `1`）：`JSON.parse` 分不出 `1.0` 与 `1`，
 * 而 attest 的 `hashDefinition` 是按 Python 的 `json.dumps` 算的 —— 写成 `1` 会让
 * 提交图的字节与 attest 记的那份不是一份东西。所以从**原文**里把字面量抠出来用。
 */
const literalOf = (key) => {
  const re = new RegExp('"' + key + '"\\s*:\\s*(-?(?:0|[1-9]\\d*)(?:\\.\\d+)?(?:[eE][-+]?\\d+)?)');
  const m = re.exec(SAMPLING_TEXT);
  return m ? m[1] : null;
};
export const SAMPLING_FLOAT_LITERALS = Object.freeze({ cfg: literalOf('cfg'), denoise: literalOf('denoise') });
const attested = JSON.parse(ATTESTED_TEXT);

/**
 * 真机 attest 过的配方。**只读**：调用方要改档位走 `argBindings`，不许就地改图。
 * @type {Record<string, Object>}
 */
export const RECIPES = Object.freeze({
  'qwen.image21.gguf.t2i': {
    id: 'qwen.image21.gguf.t2i',
    provider: 'comfyui',
    revision: 1,
    kind: 'image',
    mode: 't2i',
    /** API-format 图（文本形态驻留以保 `1.0`；`graph()` 会给解析后的对象）。 */
    graphText: GRAPH_TEXT,
    /** 模板字节锁（attest `attested.recipe_sha16` 原值）：注册表文本被改一个字节就 ≠ 它。 */
    sha16: ATTEST.recipe_sha16,
    argBindings: ARG_BINDINGS,
    fallbackBindings: {},
    presets: {
      '512-fast': { width: 512, height: 512, steps: 8, cfg: pyfloat('1.0') },
      '1024-quality': { width: 1024, height: 1024, steps: 8, cfg: pyfloat('1.0') },
    },
    requires: {
      nodes: {
        // 核心节点与自定义节点**必须分开列**（§3.9 纪律 4 后半）：把 `VAELoader` 这类
        // 核心节点塞进"缺哪个自定义节点"的诊断路径，会给出"去装核心节点"这种无法执行的结论。
        core: ['CLIPLoader', 'VAELoader', 'TextEncodeQwenImage21', 'EmptyLatentImage', 'KSampler', 'VAEDecode', 'SaveImage'],
        custom: ['UnetLoaderGGUF'],
      },
      comfyCommit: ATTEST.comfy_commit,
      // attest 时**装了** Manager（`--enable-manager`），所以拿得到版本；真机 fleet 若未装，
      // `probe()` 必须回 `null` 并标未验证，**不许拿这份常量当"探测结果"冒充**。
      customNodeVersions: { 'ComfyUI-GGUF': '9ecc3c4' },
      models: [
        // ⚠️ attest 记了文件名/大小/目录，**没记权重内容 sha256**（`weights.downloadedDuringRun:false`，
        // 也没有 `sha256` 字段）⇒ 这里如实写 `sha:null` + `verified:false`。
        // 「能选到」≠「能装进」：`qwen_image_2.1_vae_bf16.safetensors` 就出现在 VAELoader 的 combo 里
        // 却装不进（4 通道 diffusers VAE），锁文件名挡不住它 —— 只有内容 sha 挡得住，而那件东西我们没有。
        { role: 'diffusion', kind: 'diffusion_model', file: weights.diffusion.file, loader: weights.diffusion.loader, sizeMiB: weights.diffusion.sizeMiB, sha: null, shaSource: 'unobserved' },
        { role: 'textEncoder', kind: 'clip', file: weights.textEncoder.file, loader: weights.textEncoder.loader, sizeMiB: weights.textEncoder.sizeMiB, hiddenSize: weights.textEncoder.hiddenSize, sha: null, shaSource: 'unobserved' },
        { role: 'vae', kind: 'vae', file: weights.vae.file, loader: weights.vae.loader, sizeMiB: weights.vae.sizeMiB, sha: null, shaSource: 'unobserved' },
      ],
    },
    weights,
    sampling,
    // 共享口径的 7807/warmMs/wallMs **原位不动**（lead：不许删、不许改标），只补口径标签；
    // 按进程的独占口径单独成条，边际走减法自证（vramMarginalMiB）。
    vramProfile: {
      ...attested.vramProfile,
      caliber: 'shared_device',
      scopeLimited: true,
      scopeNote: VRAM_CALIBER.sharedCaliber.why,
      exclusive: VRAM_CALIBER,
    },
    evidence: {
      promptId: '07339089-5166-49d6-90cf-04511865f9b8',
      host: ATTEST.host,
      wallMs: attested.usage.wallMs,
      seed: 20261203,
      out: `sha256:${attested.evidence.out}`,
    },
    attest: { file: 'docs/attest/gen-geekpro-2026-12-03.json', attestedAt: '2026-12-03T20:20:00+08:00' },
  },

  // i2i（2026-12-08 能力矩阵补足 · attest m5）：t2i 同构 + LoadImage 进
  // TextEncodeQwenImage21.images（object_info 活体实证：images 是 required 输入，
  // t2i 递 []，i2i 递参考图）。结构锁＝文本 sha16；档位/权重/vram 口径与 t2i 同源。
  'qwen.image21.gguf.i2i': {
    id: 'qwen.image21.gguf.i2i',
    provider: 'comfyui',
    revision: 1,
    kind: 'image',
    mode: 'i2i',
    graphText: I2I_GRAPH_TEXT,
    sha16: recipeSha16(I2I_GRAPH_TEXT).sha16,
    argBindings: Object.freeze({ ...ARG_BINDINGS, refImage: 'IMG.image' }),
    fallbackBindings: {},
    presets: {
      '512-fast': { width: 512, height: 512, steps: 8, cfg: pyfloat('1.0') },
      '1024-quality': { width: 1024, height: 1024, steps: 8, cfg: pyfloat('1.0') },
    },
    requires: {
      nodes: {
        core: ['CLIPLoader', 'VAELoader', 'TextEncodeQwenImage21', 'EmptyLatentImage', 'KSampler', 'VAEDecode', 'SaveImage', 'LoadImage'],
        custom: ['UnetLoaderGGUF'],
      },
      comfyCommit: ATTEST.comfy_commit,
      customNodeVersions: { 'ComfyUI-GGUF': '9ecc3c4' },
      models: [
        { role: 'diffusion', kind: 'diffusion_model', file: weights.diffusion.file, loader: weights.diffusion.loader, sizeMiB: weights.diffusion.sizeMiB, sha: null, shaSource: 'unobserved' },
        { role: 'textEncoder', kind: 'clip', file: weights.textEncoder.file, loader: weights.textEncoder.loader, sizeMiB: weights.textEncoder.sizeMiB, hiddenSize: weights.textEncoder.hiddenSize, sha: null, shaSource: 'unobserved' },
        { role: 'vae', kind: 'vae', file: weights.vae.file, loader: weights.vae.loader, sizeMiB: weights.vae.sizeMiB, sha: null, shaSource: 'unobserved' },
      ],
    },
    weights,
    sampling,
    vramProfile: {
      ...attested.vramProfile,
      caliber: 'shared_device',
      scopeLimited: true,
      scopeNote: VRAM_CALIBER.sharedCaliber.why,
      exclusive: VRAM_CALIBER,
    },
    // m5 attest（2026-12-08 live 跑）回填前：evidence 诚实 null，不编数。
    evidence: {
      promptId: ATTEST_M5.promptId,
      host: ATTEST.host,
      wallMs: ATTEST_M5.wallMs,
      seed: ATTEST_M5.seed,
      out: ATTEST_M5.out ? `sha256:${ATTEST_M5.out}` : null,
    },
    attest: { file: 'docs/attest/m5-comfyui-i2i-2026-12-08.json', attestedAt: ATTEST_M5.attestedAt },
  },
});

/** 两次真机 RECIPE_DRIFT 的原文（分类的第一手依据，不是资源数）。 */
export const ATTEST_FAILURES = Object.freeze(JSON.parse(FAILURES_TEXT));
/** attest 的逐跑记录（selfcheck 的回放夹具素材）。 */
export const ATTEST_RUNS = Object.freeze(JSON.parse(RUNS_TEXT));
export const ATTEST_META = Object.freeze({ ...ATTEST, hashDefinition: 'sha256 over the API-format workflow JSON (nodes dict, sort_keys=True, separators=(\',\',\':\'), ensure_ascii=False), first 16 hex chars' });

/** @returns {string[]} 配方 id 列表 */
export function listRecipes() {
  return Object.keys(RECIPES);
}

/**
 * 按 kind/能力取配方。**没有匹配就抛，不"挑一个看起来像的"**（无偷换纪律同工具层）。
 * @param {{kind?:string, id?:string}} [want]
 */
export function recipeFor(want = {}) {
  const kind = want.kind || 'image';
  const found = Object.values(RECIPES).filter((r) => (!want.id || r.id === want.id) && r.kind === kind);
  if (!found.length) {
    const e = new Error(`BAD_SPEC: 没有覆盖 kind=${kind}${want.id ? `、id=${want.id}` : ''} 的 ComfyUI 配方（现有：${listRecipes().join(', ')}）→ 拒绝执行，不借用别的图`);
    e.code = 'BAD_SPEC';
    throw e;
  }
  if (found.length > 1 && !want.id) {
    const e = new Error(`BAD_SPEC: kind=${kind} 有 ${found.length} 条配方（${found.map((r) => r.id).join(', ')}）→ 必须显式给 recipeId，不替用户挑`);
    e.code = 'BAD_SPEC';
    throw e;
  }
  return found[0];
}

/**
 * 内部路径的规范图像配方（2026-12-09 P1-2 体检修复）。
 *
 * 为什么需要它：4f81dd6 落地 i2i 后 kind=image 有两条配方，裸 `recipeFor({kind:'image'})`
 * 一律 BAD_SPEC。但 provider 的三条**内部**路径不是 spec 驱动的"用户选择"，它们需要一条
 * 确定性的配方才能干活：probe 的权重文件名对账、poll 的预算（只读 vramProfile.wallMs）、
 * artifacts 无配方上下文时的节点图。t2i 是 attest 链主（i2i 由它派生，两条共享同一组
 * 权重文件与 vramProfile 口径）⇒ 钉它为规范配方，不靠"数组第 0 个"这种会随注册表顺序漂的取法。
 *
 * 纪律不变：面向用户的配方身份（compile 的 spec.providerParams.recipeId、submit/artifacts
 * 的 task.recipeId/handle.recipeId）仍须显式——本函数只兜内部路径，不替用户挑。
 */
export const CANONICAL_IMAGE_RECIPE_ID = 'qwen.image21.gguf.t2i';
export function canonicalImageRecipe() {
  return recipeFor({ kind: 'image', id: CANONICAL_IMAGE_RECIPE_ID });
}

/**
 * 图的**结构签名**：`{nodeId: {class_type, 入参形态}}`，标量只留类型、连线原样留 `[nodeId, 输出口]`。
 *
 * 为什么需要它：配方锁 `sha16` 锁的是**模板字节**（含 attest 当时的 prompt/seed），
 * 提交图必然被 `argBindings` 改写过（换 prompt、换 seed），拿提交图去比模板 sha16 会**永远漂移**。
 * 所以分两层：模板字节锁（防篡改注册表）＋ 结构签名（防"提交时偷偷加节点/改连线"）。
 * 改档位（steps/seed/width/prompt）不动签名；改图（加节点、KSampler 换 positive 来源）必动。
 * @param {Object} graph API-format 图对象
 */
export function structureSha16(graph) {
  const shape = (v) => {
    if (Array.isArray(v)) return v.length === 2 && typeof v[0] === 'string' && typeof v[1] === 'number' ? `link:${v[0]}#${v[1]}` : `list:${v.map(shape).join('|')}`;
    if (v && typeof v === 'object' && typeof v[PYF_MARK] === 'string') return 'num';
    if (typeof v === 'number') return 'num';
    if (typeof v === 'string') return 'str';
    if (typeof v === 'boolean') return 'bool';
    if (v === null || v === undefined) return 'null';
    return 'obj';
  };
  const sig = {};
  for (const [id, node] of Object.entries(graph || {})) {
    sig[id] = { c: node?.class_type ?? null, i: Object.fromEntries(Object.entries(node?.inputs || {}).map(([k, v]) => [k, shape(v)])) };
  }
  return recipeSha16(sig).sha16;
}

/** 解析后的图（新对象，改不动注册表）。 */
export function graphOf(recipe) {
  return JSON.parse(recipe.graphText);
}

/**
 * 按 compile 同规则裁掉模板图里**未用的参考图占位槽**（w15 · 2026-12-09 r2v RECIPE_DRIFT 修复）。
 *
 * 为什么需要它：r2v 模板（video-gen/recipe.mjs:H3_R2V_GRAPH_TEXT）预接 9 个 LoadImage 占位槽
 * （IMG0..IMG8，节点 autogrow max=9），compile 按实际参考图数 N 裁剪（留 IMG0..N-1、删
 * IMG{N..8} 节点与 ref_images dict 的 ref_image_{N..8} 尾项，见 video-gen/provider.mjs 裁槽段）。
 * 结构锁若拿**全模板**签名去比裁剪后的编译图，参考图 < 9 张时永远不等 ⇒ 生产提交必误判
 * RECIPE_DRIFT(structure)（w6-wire m8 spike 坐实；m7 attest 手工提交绕过锁所以当时没暴露）。
 *
 * 口径（修复方案 a，锁侧容忍删槽而不是模板改按参考数定槽）：
 *  · 删槽条件＝节点 id 匹配 `IMG<数字>` 且数字 ≥ refCount，dict 尾项 `ref_image_<数字>` 同规则；
 *    与 compile 的裁剪循环**同一规则**——本函数是锁侧与判据侧共用的唯一实现，不手搓第二套。
 *  · refCount 不是非负整数（没报/形状不合）⇒ 原样返回不裁：无槽配方（t2v/i2v/图像线）行为不变，
 *    i2v 的单槽节点 id 是 'IMG'（无数字后缀）不匹配正则、天然不受裁。
 *  · **锁的咬合面不缩小**：只删"未用占位槽"这一类节点/dict 尾项；加节点、改连线、改 class_type、
 *    改标量形态照样动签名（结构签名对标量只留类型，裁掉的槽本来就不参与执行图）。
 * @param {Object} graph API-format 图对象（不原地改，structuredClone 后裁）
 * @param {number|undefined|null} refCount 实际参考图数（compile 侧 task.refAssets.length）
 * @returns {Object} 裁槽后的图（refCount 非整数时＝原对象引用）
 */
export function trimUnusedRefSlots(graph, refCount) {
  if (!Number.isInteger(refCount) || refCount < 0) return graph; // 没报 ⇒ 不裁（保持既有配方行为）
  const out = structuredClone(graph);
  // ① 删未用占位节点：IMG<数字> 且 数字 ≥ refCount（与 compile 的 delete graph[`IMG${k}`] 同界）。
  for (const id of Object.keys(out)) {
    const m = /^IMG(\d+)$/.exec(id);
    if (m && Number(m[1]) >= refCount) delete out[id];
  }
  // ② 删 ref_images dict 尾项：任意节点入参里的对象型 dict，键 ref_image_<数字> ≥ refCount
  //    （与 compile 的 delete refImages[`ref_image_${k}`] 同界；结构签名对 dict 只留 'obj' 形态，
  //    删尾项不动签名，但裁槽规则两侧必须逐键一致——锁的 want 结构按同规则算，不留口径差）。
  for (const node of Object.values(out)) {
    for (const iv of Object.values(node?.inputs || {})) {
      if (iv && typeof iv === 'object' && !Array.isArray(iv)) {
        for (const dk of Object.keys(iv)) {
          const dm = /^ref_image_(\d+)$/.exec(dk);
          if (dm && Number(dm[1]) >= refCount) delete iv[dk];
        }
      }
    }
  }
  return out;
}

/** 配方锁值：`{sha16, comfyCommit, customNodeVersions}` —— 与 §2.6 的 `recipe` 块同形。 */
export function recipeBits(recipe) {
  return {
    id: recipe.id,
    sha16: recipe.sha16 ?? recipeSha16(recipe.graphText).sha16,
    comfyCommit: recipe.requires.comfyCommit,
    customNodeVersions: recipe.requires.customNodeVersions,
  };
}

/**
 * 云节点黑名单（lead 2026-12-04 资产清点裁：MiniMax 走**本地**，不许碰云）。
 * 本机 ComfyUI 0.46.0 自带本地实现（`comfy/ldm/minimax/` + `comfy_extras/nodes_minimax_h3.py`），
 * `/object_info` 里同时挂着**云节点** —— 同一份 object_info 里两种东西，认错了就是"拿公网调用冒充本机出图"：
 * 既多一笔账单，又让"这台机器能出这张图"这句话变成假的。
 * 因此：**既不进白名单、也不许进 recipe** —— 出现在配方里就按配方漂移级拒（与三重锁同一道门、同一个 fail 面）。
 */
export const CLOUD_NODE_PATTERNS = Object.freeze([
  /^ComfyCloud/i, // ComfyCloudMiniMaxH3*Node 这类云转发节点
  /Hailuo/i, // MinimaxHailuo03*：云端海螺系列
  /^MinimaxH3ImageNode$/, // 云侧出图节点；本地版叫 MiniMaxH3ImageToVideo
  /(?:^|\.)(?:Api|Cloud)Node$/i,
]);
/** 本地 MiniMax 节点集（0.46.0 自带，`/object_info` 已注册）—— 要 MiniMax 只准用这些。 */
/**
 * 权重文件名与盘的对账表（lead 2026-12-04 资产清点，**不是** attest 字段 —— 别把它当实测来源）。
 *
 * 坑在这里：attest 里记的 `unet_name` 是 `qwen-image-2.1-turbo-Q5_K_M.gguf`，而 ComfyUI 模型目录里的**真名**
 * 是 `diffusion_models/qwen-image-2.1-Q5_K_M.gguf`（**少一个 `-turbo`**，字节数完全相同 5,390,223,168）。
 * 那份 attest 当时能跑是因为权重在 `E:\Unsloth\models` 那条 extra_model_paths 上；照抄 attest 的名字
 * 到当前这台机器上就是加载失败 —— 而且失败点在引擎里面，报回来的是一句看不懂的 UNETLoader 错。
 *
 * 口径：配方里的名字是**锁的锚点**（改了它就等于改图，sha16 会炸），所以不就地改名；
 * 提交/探测时拿注入的模型清单对账：盘上有同名 ⇒ 直接用；没有但有**字节数相同**的候选 ⇒ 用候选并记替换；
 * 两者都没有 ⇒ 响亮"文件名与盘不符"并把候选列出来，别让人去猜。清单没注入 ⇒ 按未验证放行但记 `unverified`
 * （与三重锁里"没观测到 ⇒ 放行但必须标未验证"同一条纪律，不许拿缓存冒充实测）。
 */
export const MODEL_FILE_EXPECTATIONS = Object.freeze({
  'qwen-image-2.1-turbo-Q5_K_M.gguf': Object.freeze({
    attestName: 'qwen-image-2.1-turbo-Q5_K_M.gguf',
    diskNames: ['qwen-image-2.1-Q5_K_M.gguf', 'diffusion_models/qwen-image-2.1-Q5_K_M.gguf'],
    bytes: 5390223168,
    why: 'lead 资产清点 2026-12-04：盘上真名少一个 -turbo，字节数与 attest 记录完全相同',
  }),
});

/** 把宿主注入的各种形状（数组 / {files} / {models}）收成 `{name, bytes}` 列表。 */
export function normalizeModelListing(listing) {
  const raw = Array.isArray(listing) ? listing : (listing?.files ?? listing?.models ?? listing?.entries ?? null);
  if (!Array.isArray(raw)) return null;
  return raw
    .map((f) => {
      const name = f?.name ?? f?.filename ?? f?.file ?? f?.path ?? f?.relativePath ?? null;
      const bytes = Number(f?.bytes ?? f?.size ?? f?.sizeBytes ?? f?.filesize ?? NaN);
      return name ? { name: String(name).replace(/^\/+/, ''), bytes: Number.isFinite(bytes) ? bytes : null } : null;
    })
    .filter(Boolean);
}

/**
 * 解析一个 `unet_name` 该用盘上哪个文件。
 * @returns {{name:string, verified:boolean, substituted:boolean, why?:string, candidates?:Array, note?:string}}
 */
export function resolveModelFile(listing, wantName) {
  const want = String(wantName || '');
  const rows = normalizeModelListing(listing);
  if (!rows) {
    return { name: want, verified: false, substituted: false, why: 'listing_uninjected', note: '模型清单没注入 ⇒ 无法与盘对账，按未验证放行（记进 unverified，别当实测）' };
  }
  const base = (p) => String(p).split(/[\\/]/).pop();
  const exact = rows.find((r) => r.name === want || base(r.name) === base(want));
  if (exact) return { name: exact.name, verified: true, substituted: exact.name !== want };
  const exp = MODEL_FILE_EXPECTATIONS[want];
  const wanted = [...new Set([...(exp?.diskNames || []), ...(exp ? [base(exp.diskNames[0])] : [])])];
  const byName = rows.find((r) => wanted.includes(r.name) || wanted.includes(base(r.name)));
  if (byName) {
    if (exp?.bytes != null && byName.bytes != null && byName.bytes !== exp.bytes) {
      return {
        name: null, verified: false, substituted: false, why: `bytes_mismatch:${byName.bytes}!=${exp.bytes}`,
        candidates: rows.filter((r) => base(r.name).includes('qwen')).slice(0, 8),
        note: `盘上有同名文件但字节数对不上（${byName.bytes} ≠ 记录 ${exp.bytes}）⇒ 不是同一份权重，拒绝加载`,
      };
    }
    return { name: byName.name, verified: true, substituted: true, note: `${want} → ${byName.name}（按字节数 ${exp.bytes} 认同同一份权重；${exp?.why || '盘上命名与 attest 不同'}）` };
  }
  // 名字与字节数都对不上：按字节数找一遍，找不到就报"与盘不符"并把候选列出来
  if (exp?.bytes != null) {
    const byBytes = rows.filter((r) => r.bytes === exp.bytes);
    if (byBytes.length === 1) return { name: byBytes[0].name, verified: true, substituted: true, note: `${want} → ${byBytes[0].name}（仅按字节数认同，命名差异已记录）` };
    if (byBytes.length > 1) return { name: null, verified: false, substituted: false, why: 'ambiguous_same_bytes', candidates: byBytes.slice(0, 8) };
  }
  return {
    name: null, verified: false, substituted: false, why: 'not_on_disk',
    candidates: rows.filter((r) => base(r.name).toLowerCase().includes(base(want).slice(0, 10).toLowerCase())).slice(0, 8),
    note: `文件名与盘不符：清单里没有 ${want}${exp ? `，登记的盘上真名是 ${exp.diskNames.join(' / ')}` : ''} —— 下面列出候选，别猜`,
  };
}

export const LOCAL_MINIMAX_NODES = Object.freeze([
  'MiniMaxH3ImageToVideo', 'MiniMaxH3AddGuide', 'MiniMaxH3ReferenceToVideo', 'MiniMaxH3ContextWindows',
  'MiniMaxH3LatentUpscaleWithModel', 'MiniMaxH3SigmaShift', 'MiniMaxH3FunControlNetApply',
  'MiniMaxH3ImageConditioning', 'ModelMergeMiniMaxH3',
]);

/** 从图（`{节点id:{class_type}}`）/节点名数组里挑出云节点名。 */
export function findCloudNodes(graphOrNodes) {
  const names = Array.isArray(graphOrNodes)
    ? graphOrNodes
    : Object.values(graphOrNodes || {}).map((n) => n?.class_type ?? n?.type ?? n?._meta?.title).filter(Boolean);
  return [...new Set(names.filter((n) => typeof n === 'string' && CLOUD_NODE_PATTERNS.some((re) => re.test(n))))];
}

/**
 * 三重锁比对（提交前跑，**不是**提交后看它挂不挂）。
 * 三种不符都归 `RECIPE_DRIFT`（§11 词表不动），但 `nextAction` 说清是哪一件、动哪一件。
 *
 * @param {Object} recipe 注册表里的配方
 * @param {{recipeSha16?:string, comfyCommit?:string|null, customNodeVersions?:Record<string,string>|null, objectInfoClasses?:string[]}} observed
 *        实测值。`null`/缺字段表示**没观测到**（Manager 未开、`.git` 不在自己目录下等），
 *        按未验证处理：可以放行但必须带 `unverified[]`，**不许拿缓存冒充实测**。
 * @returns {{ok:boolean, drift:boolean, unverified:string[], nextAction:string, detail:Object}}
 */
export function assertRecipeLock(recipe, observed = {}) {
  const want = recipeBits(recipe);
  const unverified = [];
  const fail = (kind, detail, nextAction) => ({ ok: false, drift: true, lock: kind, unverified, nextAction, detail: { want, observed, ...detail } });

  // ⓪ 模板字节锁：注册表里那串图被改过（哪怕一个空格）就不是 attest 的那张图
  const templateSha = recipeSha16(recipe.graphText).sha16;
  if (recipe.sha16 && templateSha !== recipe.sha16) {
    return fail('template', { note: '注册表里的图字节与配方锁定的 sha16 不符', templateSha },
      `图漂移：配方 ${recipe.id} 的模板字节算出 ${templateSha}，登记的锁是 ${recipe.sha16}。`
      + `下一步：把 ${recipe.id} 的 graphText 还原成 attest 记录的那份（docs/attest/gen-geekpro-2026-12-03.json 的 recipe.workflow），`
      + `确要改图请按流程登记成新 revision 并重新 attest —— 手改一张就提交，等于绕开整条锁。`);
  }
  if (!recipe.sha16) unverified.push('templateSha16(未登记)');
  // ⓪c 云节点闸：配方里只要出现云转发节点（MiniMax 云版 / 海螺 / ComfyCloud*），整条配方按漂移级拒。
  //     本机 0.46.0 自带本地 MiniMax 节点，没有"只能走云"这回事 —— 走云既多账单又把本机能力说假。
  try {
    const cloudHits = findCloudNodes(recipe.graphText ? JSON.parse(recipe.graphText) : graphOf(recipe));
    if (cloudHits.length) {
      return fail('cloud_node', { cloudHits, localAlternatives: LOCAL_MINIMAX_NODES },
        `配方 ${recipe.id} 里出现云节点 ${cloudHits.join(', ')} ⇒ 拒。本机 ComfyUI 自带本地实现（如 ${LOCAL_MINIMAX_NODES.slice(0, 3).join(' / ')}），`
        + `这些云节点既不进白名单也不进配方：走云 = 多一笔账单 + 把"这台机器出得了这张图"说成假的。`
        + `下一步：改用本地节点集（recipe.mjs:LOCAL_MINIMAX_NODES），或按流程登记一份本地节点的新配方再 attest。`);
    }
  } catch { /* 图不是对象形状时不在这里报错，交给下面的结构锁 */ }
  // ⓪b 结构锁：提交图必须是"模板 + argBindings"推出来的，不许提交时改图
  const gotStruct = observed.graphStructureSha16 ?? observed.structureSha16;
  if (gotStruct && recipe.graphText) {
    // w15 修复（2026-12-09 · w6-wire m8 spike 坐实）：r2v 模板预接 9 个占位槽（IMG0..IMG8），
    // compile 按实际参考图数裁槽（留 IMG0..N-1、删其余）⇒ 参考图 < 9 张时编译图节点数必少于
    // 全模板，wantStruct 直接按全模板算就永远不等 ⇒ 生产提交必误判 RECIPE_DRIFT(structure)。
    // **修复口径 (a)（锁侧容忍删槽）**：wantStruct 按「compile 同规则删未用占位槽后的结构」
    // 计算（模板 ∩ refCount 数），删槽规则唯一实现＝trimUnusedRefSlots（锁侧/判据侧共用）。
    // 为什么不选 (b)（模板改按参考数定槽）：模板字节锁（sha16）锚定 attest 转录文本，模板可变
    // 会让锁值随代码改动漂移，违反「图是数据资产，不是代码」纪律；(a) 不动注册表一个字节。
    // 安全边界：只删未用占位槽（见 trimUnusedRefSlots 头注）——加节点/改连线/改形态照样咬。
    const refCount = Number.isInteger(observed.refCount) ? observed.refCount : null;
    const wantStruct = structureSha16(trimUnusedRefSlots(JSON.parse(recipe.graphText), refCount));
    if (gotStruct !== wantStruct) {
      return fail('structure', { note: '提交图结构与模板不一致（节点增删或连线被改；未用占位槽裁剪除外）', wantStruct, gotStruct, refCount },
        `图漂移（结构）：提交图的结构签名 ${gotStruct} ≠ 模板结构 ${wantStruct}`
        + `（want 按 compile 同规则裁未用占位槽后计算，refCount=${refCount ?? '未报'}）—— `
        + `说明提交时动了节点或连线（档位参数不会改结构签名）。`
        + `下一步：不要用改过的图提交 —— 用 compile() 从注册表模板生成；确需换图请登记新配方。`);
    }
  } else if (!gotStruct) {
    unverified.push('graphStructureSha16');
  }

  // ① 图字节
  if (observed.recipeSha16 && observed.recipeSha16 !== want.sha16) {
    return fail('graph', { note: '提交图与注册表图字节不一致' },
      `图漂移：本次要提交的图与配方 ${recipe.id}@r${recipe.revision} 锁定的字节不一致（锁 ${want.sha16}，实得 ${observed.recipeSha16}）。`
      + `下一步：不要手改图 —— 用注册表里的 ${recipe.id} 重新 compile；确需改档位请改 argBindings 覆盖的入参（steps/width/seed…），`
      + `或把新图按流程登记成新 revision。`);
  }
  if (!observed.recipeSha16) unverified.push('recipeSha16');

  // ② ComfyUI commit
  if (observed.comfyCommit && observed.comfyCommit !== want.comfyCommit) {
    return fail('comfyCommit', { note: '引擎 commit 漂移' },
      `节点版本漂移（引擎侧）：配方在 ComfyUI ${want.comfyCommit.slice(0, 7)} 上 attest，本机跑的是 ${observed.comfyCommit}。`
      + `下一步：把 ComfyUI 回到 ${want.comfyCommit}（或在该 commit 上重跑一次 attest 并按流程登记新 evidence）；`
      + `在漂移的 commit 上直接提交会白烧 GPU —— attest 里那次 4096/3584 维度不匹配跑了 51 s 才炸。`);
  }
  if (!observed.comfyCommit) unverified.push('comfyCommit');

  // ③ 自定义节点版本集合
  const wantNodes = want.customNodeVersions || {};
  const gotNodes = observed.customNodeVersions;
  if (gotNodes) {
    for (const [name, sha] of Object.entries(wantNodes)) {
      const got = gotNodes[name];
      if (got === undefined) {
        return fail('customNodeVersions', { missingNodePackage: name },
          `节点版本漂移（缺自定义节点包）：配方需要 ${name}@${sha}，本机没装（`
          + `${(recipe.requires.nodes.custom || []).join(', ')} 由它提供）。`
          + `下一步（插件不代发安装，§18.1-C3 只读）：cd custom_nodes && git clone https://github.com/<owner>/${name} && git -C ${name} checkout ${sha} && 重启 ComfyUI。`);
      }
      if (got !== sha) {
        return fail('customNodeVersions', { nodePackage: name, want: sha, got },
          `节点版本漂移：${name} 本机是 ${got}，配方 attest 在 ${sha}。`
          + `下一步：git -C custom_nodes/${name} checkout ${sha} 后重启 ComfyUI（回滚到 attest 档位），`
          + `或在该版本上重新 attest 并按流程登记新 evidence —— 两条路都要人点头，插件不自己动。`);
      }
    }
  } else {
    unverified.push('customNodeVersions');
  }

  // ④ 节点存在性（核心 vs 自定义分开报，诊断文案必须能照着做）
  const classes = observed.objectInfoClasses;
  if (Array.isArray(classes) && classes.length) {
    const have = new Set(classes);
    const missCustom = (recipe.requires.nodes.custom || []).filter((c) => !have.has(c));
    if (missCustom.length) {
      const e = { ok: false, drift: false, missing: { code: 'NODE_MISSING', custom: missCustom, core: [] } };
      e.nextAction = `缺自定义节点：${missCustom.join(', ')}（由 ${(Object.keys(wantNodes)[0] || '对应自定义节点包')} 提供）。`
        + `下一步：在 custom_nodes 装/回滚该包到 ${Object.values(wantNodes)[0] || 'attest 档位'} 并重启 ComfyUI（插件只报不装）。`;
      e.detail = { want, observed };
      return e;
    }
    const missCore = (recipe.requires.nodes.core || []).filter((c) => !have.has(c));
    if (missCore.length) {
      const e = { ok: false, drift: false, missing: { code: 'NODE_MISSING', custom: [], core: missCore } };
      e.nextAction = `缺 ComfyUI **核心**节点：${missCore.join(', ')} —— 这不是"去装个自定义节点"能解决的，`
        + `通常是引擎被裁剪/半装。下一步：核对 ComfyUI 安装（期望 commit ${want.comfyCommit.slice(0, 7)}），`
        + `或换一台完整安装的机器（media_service{action:"list"} 里挑）。`;
      e.detail = { want, observed };
      return e;
    }
  } else {
    unverified.push('object_info');
  }

  return { ok: true, drift: false, unverified, nextAction: unverified.length ? `未验证项：${unverified.join(', ')}（不放行判据不变，但结论必须如实标未验证）` : '三重锁一致', detail: { want, observed } };
}

/**
 * 自定义节点版本采集：**先判目录自己有没有 `.git`**，再 `git -C <dir> rev-parse --short=7 HEAD`。
 *
 * 真机踩过的坑（attest `notes[]`）：`git -C <node目录> rev-parse` 会**向上穿透父仓库**，
 * `__pycache__` 那种没有自己 `.git` 的目录返回的是 **ComfyUI 自身的 commit** —— 直接记下来
 * 就把引擎 commit 当成节点 commit，三重锁第 ③ 条当场失效。所以没有自己的 `.git` 时
 * 只能回 `{sha:null, ownGit:false}` 并标未验证，**绝不回父仓库的 commit**。
 *
 * @param {Array<{name:string, dir:string}>} dirs
 * @param {{existsSync:(p:string)=>boolean, readGitHead?:(dir:string)=>string|null, log?:Function}} fsLike
 */
export function collectCustomNodeVersions(dirs, fsLike = {}) {
  const exists = fsLike.existsSync || (() => false);
  const readHead = fsLike.readGitHead || (() => null);
  const out = {};
  const unverified = [];
  for (const d of dirs || []) {
    if (!d || !d.name) continue;
    const ownGit = !!(d.dir && exists(`${d.dir}/.git`));
    if (!ownGit) {
      out[d.name] = { sha: null, ownGit: false, providedNodesUsed: d.nodes || [] };
      unverified.push(`${d.name}:无自己的 .git（不取父仓库 commit）`);
      continue;
    }
    const sha = readHead(d.dir);
    if (!sha) {
      out[d.name] = { sha: null, ownGit: true, providedNodesUsed: d.nodes || [] };
      unverified.push(`${d.name}:有 .git 但读不到 HEAD`);
      continue;
    }
    out[d.name] = { sha, ownGit: true, providedNodesUsed: d.nodes || [] };
  }
  return { customNodeVersions: Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.sha])), detail: out, unverified };
}

/**
 * 运行时选权重：照抄 `pickVideoUnet()` 的做法 —— 问 `/object_info` 的 combo **现挑**，
 * 不写死文件名；回落必须在返回值里说清回落了什么（§3.9 尾段）。
 * @param {Record<string, any>} objectInfo `/object_info` 响应
 * @param {{loader?:string, input?:string, preference?:string[], requiredIncludes?:string[], requiredExcludes?:string[]}} want
 */
export function pickFromObjectInfo(objectInfo, want = {}) {
  // 从 object_info 里挑节点时同样先滤云：认错的代价不是报错，是"悄悄走了公网"
  {
    const all = Array.isArray(objectInfo) ? objectInfo : Object.keys(objectInfo || {});
    const cloud = findCloudNodes(all);
    if (cloud.length && String(want?.classType || want?.node || '').length === 0) {
      // 调用方没点名要哪个节点时，绝不把云节点当成候选返回
      objectInfo = Object.fromEntries(Object.entries(objectInfo || {}).filter(([k]) => !CLOUD_NODE_PATTERNS.some((re) => re.test(k))));
    } else if (cloud.length && cloud.some((c) => String(want?.classType || want?.node || '').includes(c))) {
      throw Object.assign(new Error(`object_info 里点名要了云节点 ${cloud.join(', ')} ⇒ 拒（MiniMax 只走本机自带节点）`), { code: 'RECIPE_DRIFT', cloudHits: cloud });
    }
  }  const loader = want.loader;
  const input = want.input;
  const combo = objectInfo?.[loader]?.input?.required?.[input] ?? objectInfo?.[loader]?.input?.optional?.[input];
  const list = Array.isArray(combo) ? (Array.isArray(combo[0]) ? combo[0] : combo) : [];
  const items = list.filter((x) => typeof x === 'string');
  const ex = want.requiredExcludes || [];
  const inc = want.requiredIncludes || [];
  const eligible = items.filter((f) => inc.every((s) => f.toLowerCase().includes(s.toLowerCase())) && !ex.some((s) => f.toLowerCase().includes(s.toLowerCase())));
  for (const pref of want.preference || []) {
    const hit = eligible.find((f) => f.toLowerCase().includes(pref.toLowerCase()));
    if (hit) return { file: hit, source: 'object_info', candidates: eligible.length, fallback: null };
  }
  const first = eligible[0] ?? null;
  return {
    file: first,
    source: first ? 'object_info' : 'none',
    candidates: eligible.length,
    fallback: first ? `没有命中偏好 ${JSON.stringify(want.preference || [])}，回落候选里的第一个：${first}` : `找不到 ${input} 的可用文件（combo 共 ${items.length} 项）→ 报缺件，不猜文件名`,
  };
}
