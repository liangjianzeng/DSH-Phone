// 提示词理解档案（prompt guides）：用户首次提示词 → 按**目标模型的理解方式**扩写的单一事实源。
// ────────────────────────────────────────────────────────────────────────────
// 为什么放 core、为什么是数据不是逻辑：
//   · 扩写者＝会话 agent（它持有用户意图/上下文/语言）；本模块只供"特定模型怎么理解
//     提示词"的事实档案，经 capabilitiesPrompt/系统提示词段/config 面下发。插件不再
//     塞第二个 LLM（增延迟增故障面；agent 本身就是扩写器）。
//   · 零依赖纯数据＋解析函数（deps_guard 纪律：只准 node: 内置与相对路径——这里连内置都不用）。
//   · **不猜就明说**：未登记的 kind/model ⇒ 回 kind 缺省；kind 也没有 ⇒ null（调用方明说
//     "无档案，按用户原文直提"，不编一份通用扩写冒充模型定制）。
// 口径（与"不静默降级"同源）：
//   · 模型定制 > 家族缺省 > kind 缺省 > null——解析序固定，不许调用方各判一份。
//   · 档案是**建议**不是强制：agent 扩写仍以用户意图为准，档案只管"表达形式"
//     （标签式/段落式/结构化），不改意图、不丢专名。
//   · 审计：扩写后的 prompt 进 spec.prompt；原文＋所用档案记 spec.composition.promptExpansion
//     （composition 是自由 object，白名单内，不动 schema）。
'use strict';

/** kind 缺省档案（模型未登记时的兜底；登记面见下）。 */
const KIND_DEFAULTS = Object.freeze({
  image: Object.freeze({
    style: 'tags',
    language: 'en',
    guidance: '英文逗号分隔标签式：主体→风格→构图→光线→质量词；中文输入先忠实译成英文标签再扩写；专有名词/品牌名保留原词不硬译；negative 建议同步给出（质量/畸变类负面词）。',
    negativeHint: '建议填：lowres, bad anatomy, bad hands, text, watermark（按模型家族微调）',
  }),
  video: Object.freeze({
    style: 'prose',
    language: 'en',
    guidance: '自然语言段落式（不要标签汤）：主体＋场景＋镜头运动＋光线氛围＋节奏；时长感用"缓慢/骤然"等词表达；i2v 时 prompt 描述**运动与变化**，不复述首帧已含的静态内容。',
    negativeHint: '多数视频模型无 negative 面：把不要的东西写进段落（"without text overlays"）或不写',
  }),
  music: Object.freeze({
    style: 'structured',
    language: 'auto',
    guidance: '结构化：风格/流派/乐器/人声标签行＋一句氛围描述；歌词与人声语言分开表达（语言字段归 providerParams）；标签用英文、氛围描述可中文。',
    negativeHint: '按 providerParams 的负面面走（若有）；没有就不写',
  }),
  voice: Object.freeze({
    style: 'prose-plain',
    language: 'match-input',
    guidance: '口语化纯文本：要念什么就写什么；语气用标点控制（逗号停顿/问号升调），不写舞台指示（"轻声地说"不会被念出来）；语言跟随用户输入语言。',
    negativeHint: '无负面面；发音问题靠同音字/注音在文本内解决',
  }),
  train: Object.freeze({
    style: 'tags',
    language: 'en',
    guidance: '数据集/训练场景：caption 风格随数据集惯例（booru 式标签或自然语言描述集）；未登记数据集 ⇒ 明说无档案。',
    negativeHint: '随训练配方',
  }),
});

/** 模型定制档案：键＝精确模型名；家族归并见 FAMILY_PATTERNS。 */
const MODEL_OVERRIDES = Object.freeze({
  // ComfyUI 图链（qwen-image / SD 系图）：标签式最吃香，质量词按家族惯例
  'qwen-image-2.1-turbo': Object.freeze({
    style: 'tags', language: 'en',
    guidance: 'turbo 蒸馏模型：标签精炼、权重适中，避免堆几十个质量词（turbo 步数少，词多反糊）；主体描述放最前；中文输入译成英文标签。',
  }),
  // minimax h3：段落式，双语都吃但英文一致性更稳；镜头运动词是它的强项
  'minimax-h3': Object.freeze({
    style: 'prose', language: 'en',
    guidance: 'h3 对镜头运动词响应好：明确写 pan/dolly/zoom/static 与速度；人物一致性靠主体描述词保持（跨帧同一措辞）；832×480 默认档细节预算有限，描述抓大放小。',
  }),
  // ltx-2.5：段落式＋首帧条件——i2v 描述运动而非复述画面
  'ltx-2.5': Object.freeze({
    style: 'prose', language: 'en',
    guidance: 'ltx i2v：首帧已定构图/主体，prompt 只写**接下来发生什么**（动作、镜头、光线变化）；t2v 时才写全量场景描述；distilled 档对冗长提示不敏感，抓关键运动词。',
  }),
  // ACE-Step 音乐：风格标签＋描述行
  'acestep-v15': Object.freeze({
    style: 'structured', language: 'auto',
    guidance: '风格标签行（流派/年代/乐器/BPM 感）＋一句氛围；人声语言走 vocal_language 参数不写在标签里；turbo 档对标签顺序敏感：主要流派放最前。',
  }),
  // kokoro 配音：纯口语文本
  'kokoro-82m': Object.freeze({
    style: 'prose-plain', language: 'match-input',
    guidance: '82m 小模型：短句优于长句（≤40 字/句稳）；多音字用上下文锁定；英文输入时避免罕见缩写（TTS 前端可能读错）。',
  }),
});

/** 家族归并：模型名含子串即命中（登记序＝匹配序，先登记先赢）。 */
const FAMILY_PATTERNS = Object.freeze([
  Object.freeze({ match: (m) => /qwen-image/i.test(m), kind: 'image' }),
  Object.freeze({ match: (m) => /minimax-h3|h3-fl2va/i.test(m), kind: 'video' }),
  Object.freeze({ match: (m) => /ltx/i.test(m), kind: 'video' }),
  Object.freeze({ match: (m) => /acestep/i.test(m), kind: 'music' }),
  Object.freeze({ match: (m) => /kokoro/i.test(m), kind: 'voice' }),
]);

/**
 * 解析目标模型的提示词档案：模型定制 ＞ kind 缺省 ＞ null（明说无档案）。
 * @param {{provider?:string, model?:string|null, kind?:string}} target
 * @returns {{style:string, language:string, guidance:string, negativeHint?:string,
 *            source:'model'|'kind', matchedModel:string|null}|null}
 */
export function guideFor(target = {}) {
  const { model = null, kind } = target;
  // ① 模型定制（精确名 ＞ 子串家族）
  if (model && typeof model === 'string') {
    const exact = MODEL_OVERRIDES[model];
    if (exact) return { ...exact, source: 'model', matchedModel: model };
    for (const [name, g] of Object.entries(MODEL_OVERRIDES)) {
      if (model.includes(name) || name.includes(model)) return { ...g, source: 'model', matchedModel: model };
    }
    for (const fam of FAMILY_PATTERNS) {
      if (fam.match(model)) {
        const kd = KIND_DEFAULTS[fam.kind];
        if (kd) return { ...kd, source: 'model', matchedModel: model, guidance: `${kd.guidance}（家族档案：${model}）` };
      }
    }
  }
  // ② kind 缺省
  if (kind && KIND_DEFAULTS[kind]) return { ...KIND_DEFAULTS[kind], source: 'kind', matchedModel: model ?? null };
  // ③ 无档案：明说 null，不编通用扩写冒充模型定制
  return null;
}

/** 全量档案清单（config 面/GUI 用；只交事实）。 */
export function listGuides() {
  return {
    kindDefaults: Object.entries(KIND_DEFAULTS).map(([kind, g]) => ({ kind, ...g })),
    modelOverrides: Object.entries(MODEL_OVERRIDES).map(([model, g]) => ({ model, ...g })),
  };
}

/**
 * 系统提示词用的单行摘要（capabilitiesPrompt 每条能力尾挂）：
 * `promptStyle=tags(en)` 这种短token——完整 guidance 不进常驻提示词（token 纪律：
 * 剧本正文不进 persona 的同款口径；agent 需要全文时走 config{action:'promptGuides'}）。
 */
export function promptStyleToken(target = {}) {
  const g = guideFor(target);
  if (!g) return 'promptStyle=none(无档案，按用户原文直提)';
  return `promptStyle=${g.style}(${g.language})`;
}