// dsh-media-core 内置目录（纯数据 · 零 import）——2026-12-11「开箱可配置」整改。
// ────────────────────────────────────────────────────────────────────────────
// 为什么有它：多机可移植整改（2026-12-10）把包内 cordis.patch.yml 的 providers/models
// 清空成主机中立基线后，新机器部署面对的是「全空 + 只能手改 YAML」——用户侧没有
// 可用的配置入口。本文件把两类**主机无关的事实**做成内置目录，经 configApi.list()
// 随 GUI 数据缝下发（config.list 本就在面板只读闭集里，不开新通道）：
//   · PROVIDER_TYPES —— 本包自带的 provider 家族：模块路径（spec）、默认地址、
//     默认模型名。GUI「添加 Provider」从类型目录选，不再要求用户手抄内部模块路径。
//   · KNOWN_MODELS  —— 已知权重目录：权重**文件身份事实**（sha256/bytes/许可核定），
//     与权重放在哪台机器无关（sha256 标识的是文件内容）。事实来源＝2026-12-06 在
//     gx10-85f3 磁盘实测 sha256sum + 官方许可原文核定（与 install/media-core.dgx.
//     cordis-override.yml 同批注记同源）；目录随包分发＝把「部署者人工核过的事实」
//     变成「选类型/点模型即填入」，免用户手抄 64hex。
//
// 纪律（与全包同源）：
//   · 目录只收**核过的事实**：没有实测 sha 的模型（如 kokoro-82m）不进 KNOWN_MODELS，
//     宁缺勿编——用户走自定义手填，provider 侧 unobserved 如实落账。
//   · spec 字符串走 package.json exports 的 `./providers/*` 映射（与 cordis.patch.yml
//     白名单条目、GUI saveProvider 的 import() 同一解析口径），任何机器上装本包即
//     可解析——不依赖主机绝对路径。
//   · 标签文案不在这里：UI 字符串归 client.js 词表（按 id 对表），本文件只给机器事实。
'use strict';

/**
 * 内置 provider 类型目录。字段契约（GUI 与 saveProvider 自动登记共用）：
 *   id             —— 稳定键（client 词表 cfgTypeId_<id> 对表；改名＝破坏契约）
 *   spec           —— 工厂模块路径（package exports 子路径，import() 可解析）
 *   kinds          —— 该类型声明的生成 kind（展示用；真值以 provider capabilities 为准）
 *   baseUrlDefault —— 默认服务地址（本机惯例端口；远程已有服务由用户改填）
 *   modelDefault   —— 默认模型名（与 provider 工厂缺省一致；可空）
 *   knownModels    —— 该类型可用的已知权重模型名（KNOWN_MODELS.model 子集）
 *   note           —— 一句话说明（直显数据，非 UI chrome）
 */
export const PROVIDER_TYPES = Object.freeze([
  Object.freeze({
    id: 'comfyui-image',
    spec: '@local/dsh-media-core/providers/comfyui/provider',
    kinds: ['image'],
    baseUrlDefault: 'http://127.0.0.1:8188',
    modelDefault: null,
    knownModels: [],
    note: '接任意 ComfyUI 实例（图像 t2i/i2i 配方）。',
  }),
  Object.freeze({
    id: 'svg-gen',
    spec: '@local/dsh-media-core/providers/svg-gen/provider',
    kinds: ['svg'],
    baseUrlDefault: 'http://127.0.0.1:8092',
    modelDefault: 'unlimited-svg-q8',
    knownModels: [],
    note: '矢量重绘 i2svg（Unlimited-SVG 直连 llama.cpp 多模态 :8092；服务手动起）。',
  }),
  Object.freeze({
    id: 'video-gen',
    spec: '@local/dsh-media-core/providers/video-gen/provider',
    kinds: ['video'],
    baseUrlDefault: 'http://127.0.0.1:8188',
    modelDefault: 'minimax-h3-fl2va-int8',
    knownModels: ['minimax-h3-fl2va-int8', 'ltx-2.5-22b-distilled-nvfp4'],
    note: '视频生成（ComfyUI h3/ltx 双链同实例；单条目按 opts.model 注入一个权重身份）。',
  }),
  Object.freeze({
    id: 'music',
    spec: '@local/dsh-media-core/providers/music/provider',
    kinds: ['music'],
    baseUrlDefault: 'http://127.0.0.1:8900',
    modelDefault: 'acestep-v15-turbo',
    knownModels: ['acestep-v15-turbo'],
    note: '接 ACE-Step 原生服务（release_task/query_result/v1/audio）。',
  }),
  Object.freeze({
    id: 'voice',
    spec: '@local/dsh-media-core/providers/voice/provider',
    kinds: ['voice'],
    baseUrlDefault: 'http://127.0.0.1:8901',
    modelDefault: 'kokoro-82m',
    knownModels: [],
    note: '接 llama-server TTS（Kokoro 形）。权重 sha 无实测目录——自定义手填或留空（unobserved）。',
  }),
]);

/**
 * 已知权重目录。行形状＝saveModel 的登记形状（model/sha256/bytes/source/
 * licenseUsage/licenseSource）＋ forTypes/measuredFrom 注记位。
 * ⚠ 事实边界：sha256/bytes 是 2026-12-06 对 gx10-85f3 磁盘权重本体的 sha256sum
 * 实测；许可是官方原文核定（核定日期与出处见 licenseSource）。别的机器上跑**同名
 * 不同内容**的权重 ⇒ sha 对不上，persist 闸门会响亮拒——目录不替任何机器背书。
 */
export const KNOWN_MODELS = Object.freeze([
  Object.freeze({
    model: 'acestep-v15-turbo',
    sha256: 'sha256:3f6e0797fad420a39bd33979eb6e840e30989e34a3794e843d23b60ec6e422d7',
    bytes: 4787825604,
    source: 'catalog:known-weights',
    licenseUsage: 'commercial-ok',
    licenseSource: 'MIT LICENSE（ACE-Step-1.5 权重目录带 LICENSE 文件，2026-12-06 读原文核实；MIT 允许商用/再分发）',
    forTypes: ['music'],
    measuredFrom: 'gx10-85f3:/mnt/models-ssd/musicgen-server/vendor/ACE-Step-1.5/checkpoints/acestep-v15-turbo/model.safetensors（sha256sum 实测 2026-12-06）',
  }),
  Object.freeze({
    model: 'minimax-h3-fl2va-int8',
    sha256: 'sha256:e889202c41dafb67b10d67b97f0d8541508036a6090af23425a5c2615d03c47a',
    bytes: 20970379616,
    source: 'catalog:known-weights',
    licenseUsage: 'attribution',
    licenseSource: 'https://huggingface.co/MiniMaxAI/MiniMax-H3（MiniMax H3 Community License Agreement, 2026-08-02；2026-12-06 直读官方 LICENSE 核定）。限制：① 地域＝全球排除 EU/UK/KR/US；② 商用产品 UI 须显著标 "MiniMax H3"；③ 年营收 > $2000 万须另取书面授权。本地文件为官方 FL2VA transformer 的第三方 int8_convrot 量化派生（Model Derivative）。',
    forTypes: ['video-gen'],
    measuredFrom: 'gx10-85f3:~/ComfyUI/models/diffusion_models/（sha256sum 实测 2026-12-06，int8_convrot）',
  }),
  Object.freeze({
    model: 'ltx-2.5-22b-distilled-nvfp4',
    sha256: 'sha256:4b94231e734c1950f8f6826cb8bd8715d94be5b3e04f8256ee060c5bc3886c30',
    bytes: 18721548408,
    source: 'catalog:known-weights',
    licenseUsage: 'non-commercial',
    licenseSource: 'https://github.com/Lightricks/LTX-2/blob/main/LICENSE-2_x（LTX-2.x Community License Agreement, 2026-08-11 rev 2026-11-11；2026-12-06 直读官方原文核定）。商用门槛：年营收 ≥ $1000 万的 Commercial Entity 任何商用须购付费 Commercial Use Agreement；个人/非商用/dev 测试放行。',
    forTypes: ['video-gen'],
    measuredFrom: 'gx10-85f3:~/ComfyUI/models/diffusion_models/ltx-2.5-22b-distilled-transformer-nvfp4.safetensors（与 Lightricks/LTX-2.5 仓库同名文件一致，sha256sum 实测 2026-12-06）',
  }),
]);

/** 按模型名查已知权重目录（精确匹配；未登记 ⇒ null，绝不模糊凑）。 */
export function findKnownModel(name) {
  const want = String(name ?? '').trim();
  if (!want) return null;
  return KNOWN_MODELS.find((m) => m.model === want) ?? null;
}

/**
 * 目录快照（configApi.list() 下发 GUI 用）。两份目录都是 Object.freeze 的纯数据，
 * 直接给引用（零拷贝；调用方改不动）。返回形状是 config.list 响应的一部分——
 * 加键安全（消费方各取所需），不改既有键。
 */
export function catalogSnapshot() {
  return { providerTypes: PROVIDER_TYPES, knownModels: KNOWN_MODELS };
}
