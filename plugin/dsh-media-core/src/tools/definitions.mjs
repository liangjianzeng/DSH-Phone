// 四个 `media_*` 工具的注册声明（§3 表 M0-14 · 与 §2.1–§2.5 的入参形状对齐）
// ────────────────────────────────────────────────────────────────────────────
// 三条被机检的纪律就写在这份声明里（判据逐条 grep 它）：
//   ① **四工具 ↔ 四 Host 方法双射**：`hostMethod` 字段唯一、无旁路动作；
//   ② **并发安全显式声明**（Spike A 实测 registry **不执行** `outputLimitBytes`，所以返回
//      截断在我们自己这层做，`isConcurrencySafe` 必须逐工具显式给布尔）；
//   ③ **确认票先行**：`approvalActions` 列出该工具哪些动作要先出票（含预计 gpuMs /
//      queueWaitMs，可取消）再动手 —— 四动作 出网 / 第三方费用 / 删模型 / 起服务 全覆盖，
//      描述里用 `【动作】` 标出，Agent 无从误判为"随时可点"。
'use strict';

import { MEDIA_KINDS, M0_REGISTERED_KINDS, NAMING_PATTERNS, REF_ROLES, QUALITIES, FORMATS, SPEC_KEYS, REF_ASSET_KEYS, RENDER_KEYS, DELIVERY_KEYS } from './schema.mjs';
import { APPROVAL_ACTIONS } from './codes.mjs';

export { APPROVAL_ACTIONS };

// -- 工具输出契约（宿主强制；缺了 register 直接 TypeError）----------------------
// dsh >=0.2.1 的 ctx.tools.register 校验 output = { schema, render, presentationMeta? }：
//   1. schema 真的会拿来校验返回值（pipeline.createSuccessResult -> validateJsonSchemaValue）；
//   2. render(args, value) 的返回是模型看到的内容块，必须可快照成 JSON（type/text...）。
// 这里先落最小合法契约：根为 object、不加 additionalProperties => 不断言具体键。
// 原因：四条 Host 方法的返回面并不齐 -- 正常体带 tool/ok，而超过 outputLimitBytes 的有界
// 截断体（guard.boundReturn）只有 summary/preview/fileRef/bytes/truncated，publish/gc/
// controlService 又委派给 deps 的第三方形状。带 required 的强 schema 会在截断路径上误判失败；
// 逐工具的真实 schema 待 M0 契约表定稿后再收紧。
function renderMediaValue(value) {
  let text;
  try {
    text = JSON.stringify(value);
  } catch {
    text = String(value);
  }
  if (typeof text !== "string") text = String(text);
  // 与 guard.RETURN_LIMIT_BYTES 同量级：text 块只是模型视角摘要
  const LIMIT = 2048;
  return text.length > LIMIT ? `${text.slice(0, LIMIT)}...(截断，共 ${text.length} 字符)` : text;
}

const OUTPUT_CONTRACT = Object.freeze({
  schema: { type: "object" },
  render: (_args, value) => [{ type: "text", text: renderMediaValue(value) }],
});

const NO_SILENT_FALLBACK = '失败只回显不降级：不自动换 provider、不改 kind、不偷偷重试、不用占位产物冒充成片。';

/**
 * @typedef {Object} ToolDefinition
 * @property {string} name
 * @property {string} hostMethod                 与 Client 共用同一批 Host 方法名
 * @property {boolean} isConcurrencySafe         显式声明（registry 不兜底）
 * @property {string[]} approvalActions          需要确认票先行的动作
 * @property {string} description
 * @property {object} input                      入参形状（供投影与文档；校验在 guard.mjs）
 */

/** @returns {ToolDefinition[]} 顺序固定：generate / job / asset / service */
export function toolDefinitions() {
  const defs = [
    {
      name: 'media_generate',
      hostMethod: 'generate',
      output: OUTPUT_CONTRACT,
      isConcurrencySafe: true, // 只读校验 + 有界提交；同参重放走幂等键，不重复扣配额
      approvalActions: ['出网', '第三方费用'],
      description:
        '提交一次受控生成（出图/出乐/出片/配音/训练）。' +
        '【出网】+【第三方费用】：先出确认票（预计 gpuMs / queueWaitMs 与对端），用户确认后才提交，未确认不产生任何出站。' +
        `kind ∈ ${M0_REGISTERED_KINDS.join('|')}（M4 才加 asr/vision-eval/dataset）；` +
        'providerParams 只在 provider 显式声明的键内接受，未声明键直接 BAD_SPEC。' +
        'i2v：refAssets[].assetId（库内图像资产）＋ 配方按引擎取 i2v（h3=minimax.h3.fl2va.i2v、ltx=ltx25.distilled.nvfp4.i2v；' +
        '省略 providerParams.recipeId 时工具线按参考图自动选同引擎 i2v 配方，显式 recipeId 优先）；' +
        'width/height 不给 ⇒ 按参考图实测 dims 保原图比例派生。' +
        // 2026-12-09 h3 r2v 落地（attest m7）：主体参考 1..9 张；自动选只覆盖 i2v（语义不同不替用户挑）。
        'r2v（仅 h3，minimax.h3.fl2va.r2v）：主体参考 1..9 张（非首帧——参考图是"画的是什么"的身份来源），' +
        '必须显式 providerParams.recipeId（带 ref 的自动选只指 i2v，i2v/r2v 语义不同不替用户挑）；' +
        'prompt 里用 <Picture 1>、<Picture 2>… 按序指名每张图片（节点 description 约定，1-based）；' +
        'providerParams.refImageSize=match|max（默认 match＝保比例缩到生成像素面积；max＝2048px 短边，参考 token 逐步随采样、更慢）。' +
        // 2026-12-11 SVG 矢量重绘（Unlimited-SVG）落地：kind=svg 双路径（svg-gen 直连 / svg-comfyui 走 ComfyUI 节点）。
        'kind=svg（矢量重绘 i2svg）：把一张位图**重绘成可编辑分层 SVG**（Unlimited-SVG，区分前景/背景、推理遮挡、逐层重绘，非像素描边）。' +
        '源图＝refAssets[0].assetId（库内图像资产；v1 不接 attachmentId，与 video i2v 同口径；只吃单张）。' +
        'prompt 可选——缺省由 schema 填模型触发词 "SVG:"（纯矢量化留空即可，也可给短指令）；svg 的 promptStyle=none，原文直提不改写不扩写。' +
        'providerParams：temperature（CAD/图表 0–0.3，照片/插画 0.5–0.8；插画温度 0 会 1 万+ token 死循环）、' +
        'maxTokens（复杂图常需 1w–3w，默认 30000，给小了截断出不了 </svg>）。' +
        '同 kind 两条路径：svg-gen（直连 llama.cpp :8092，注册序默认）/ svg-comfyui（走 ComfyUI 节点，附赠 2048 补灰预处理＋光栅化预览）；' +
        '点名用 spec.provider，不静默偷换。flagship 工作流＝两段管线：先 kind=image 文生图出底图，再 i2svg 矢量化 ⇒ 可编辑矢量交付（icon/logo/插画）。' +
        NO_SILENT_FALLBACK +
        // 2026-12-08 会话内轻量版：合并提问纪律＋偏好回写说明（只追加，不动既有【动作】标记——判据逐条 grep 它们）。
        '协作纪律：待决点（provider 歧义、参数/分辨率选择、配额确认、服务未起等）须在提交前**合并成一次提问**交给用户，' +
        '禁止拆成多轮逐条追问；用户显式选定的 provider/参数块由本工具记住（会话级优先、全局兜底），' +
        '同类生成下次只补缺失字段并在 summary.defaultsApplied 回显来源——已回显的字段不要再问一遍。' +
        // 2026-12-09：首次提示词扩写（与系统提示词段/能力行 promptStyle token 同口径）。
        '首次提示词扩写：按目标模型的 promptStyle 档案扩写用户首条提示词（tags/prose/structured/prose-plain/none 分流见系统提示词段），' +
        '只改表达形式不改意图、专名不硬译；原文＋档案记入 spec.composition.promptExpansion={original, guide, style} 留审计位；' +
        '完整档案走 config{action:"promptGuides"} 只读查询（带 provider/model/kind 解析单条，缺省回全量）。',
      input: {
        spec: {
          kind: MEDIA_KINDS,
          prompt: 'string(1..32768)',
          negative: 'string?',
          styleRefs: 'string[]?',
          refAssets: 'Array<{attachmentId?|assetId?, role?img2img|inpaint|voiceClone|control}>?',
          composition: 'object?',
          render: 'object?（选定即锁，重试保真）',
          quota: 'object?',
          providerParams: 'object?（provider 白名单内）',
          delivery: 'object?（publish/naming/dir；naming ∈ ' + NAMING_PATTERNS.join('|') + '）',
          confirmTicket: 'string?（缺则本工具自己出票并等确认）',
          clientRequestId: 'string?（同参重试幂等）',
        },
        jobId: 'string?',
      },
    },
    {
      name: 'media_job',
      hostMethod: 'job',
      output: OUTPUT_CONTRACT,
      isConcurrencySafe: true, // 纯读；大输出走 readAt 分段，禁整读
      approvalActions: ['起服务'],
      description:
        '查作业与增量取输出：action ∈ get|list|read|cancel。' +
        '输出**只能 readAt 分段取**（offset+limit，limit ≤ 65536）；不带 offset 的整读一律记违规并只回尾窗。' +
        'cancel 是**幂等**的（重复调用 no-op，不追加第二条取消事件）；' +
        '直取型无 externalId，取消走 core 超时兜底（会写 TIMEOUT，不写 failure 里的假 ABORTED）。' +
        '对需要先拉起引擎的队列型后端，本工具不自起进程：要【起服务】请走 media_service（那里才出确认票），这里只回显 serviceState。',
      input: {
        action: 'get|list|read|cancel',
        runId: 'string?',
        jobId: 'string?',
        offset: 'number?',
        limit: 'number(1..65536)?',
        sessionId: 'string?',
        state: 'string?（list 过滤）',
        mode: 'soft|hard?（cancel）',
        reason: 'string?',
      },
    },
    {
      name: 'media_asset',
      hostMethod: 'asset',
      output: OUTPUT_CONTRACT,
      isConcurrencySafe: true, // 读多写少；delete 是四步且需审批，不放并发批里
      approvalActions: ['删模型'],
      description:
        '资产库六动作：action ∈ get|list|favorite|delete|publish|ingest。' +
        'get 返回**归一化 AssetManifest**（R 字段齐全、未观测量为 null）；' +
        'favorite 只写 `favoriteAt` 水印，不产生第二份文件（去重按 sha256 + 血缘）；' +
        'delete 走四步（软删→引用计数→TTL 清扫→物理删），`usedBy>0` 直接拒删并回显占用者，' +
        '被引用的**模型**要删必须走【删模型】审批；删已删的资产回 GHOST_ASSET 而不是"删除成功"；' +
        'publish 把资产发布到交付目录（文件名带分辨率标签）；' +
        'ingest 把图像入库（三源选一：bytesBase64 面板字节／path 宿主磁盘绝对路径／attachmentId 宿主附件对象；' +
        '推理上下文只传引用不搬字节是设计纪律；落库闸实测尺寸，' +
        '血缘 provider=host-upload；i2v/i2i 参考图来源之一）。',
      input: {
        action: 'get|list|favorite|delete|publish|ingest',
        assetId: 'string?',
        sha256: 'string?',
        sessionId: 'string?',
        kind: 'string?',
        limit: 'number(1..500)?',
        reason: 'string?',
        // 2026-12-09：面板 IN_USE 拒删后的强制删除入口（gc 原生 force；下游血缘断链标记）。
        force: 'boolean?(delete：跳过引用计数拒删，下游血缘断链标记)',
        bytesBase64: 'string?（ingest：面板字节 base64；与 path/attachmentId 三选一）',
        path: 'string?（ingest：宿主磁盘绝对路径，宿主侧直读，推理零字节开销；≤32MB）',
        attachmentId: 'string?（ingest：宿主附件对象 id（sha256-<hex> 或裸 hex），宿主侧直读；≤32MB）',
        mime: 'string?（ingest：image/*）',
        source: 'string?（ingest：upload|camera）',
      },
    },
    {
      name: 'media_service',
      hostMethod: 'service',
      output: OUTPUT_CONTRACT,
      isConcurrencySafe: false, // 起停是有副作用的进程操作，串行；Windows Job 托管未实测
      approvalActions: ['起服务', '出网'],
      description:
        '服务生命周期：action ∈ list|status|start|stop|models|probe|logs。' +
        'list/status/models/probe/logs 只读；**start/stop 需要【起服务】确认票**（会起常驻进程/占显存），' +
        '对 `observationOnly` 的服务，任何破坏性调用（含 stop）一律 EGRESS_DENIED。' +
        'stop 只允许释放 provider **自己起**的常驻进程，不给 ComfyUI/Studio 发卸载或 kill 指令；' +
        '拉起引擎或让引擎去联网拉模型都算【出网】，同样先出确认票再动字节。' +
        'models 返回带 sha256 的清单，**禁拿上次探测缓存冒充**（缺失就是缺失）。' +
        'status 在 fleet 在册时附一次只读就绪探测（`live` 字段；探测失败如实带 error，不谎报 ready）。' +
        'probe 试一个候选配置但不碰 live 实例（fleet 缺席 ⇒ 明说 deferred，不假装探过）。' +
        'logs 只许带 `from` 游标续读（禁整读）；数据源是 fleet 输出环，Lane C supervisor 未落地时' +
        '如实回"读不到"（不返回空串冒充"没有新日志"）。' +
        'POSIX 侧整组托管已实测；Windows Job Object **未实测**，status 会如实回 `containment:"unverified"`。',
      input: {
        action: 'list|status|start|stop|models|probe|logs',
        service: 'string?',
        provider: 'string?',
        model: 'string?',
        reason: 'string?',
        candidate: 'object?',
        from: 'number?',
        maxBytes: 'number?',
      },
    },
    // 2026-12-09 W4：场景创作状态机工具面（一操作两调用者：面板与 agent 同一 Host 方法）。
    {
      name: 'media_scene',
      hostMethod: 'scene',
      output: OUTPUT_CONTRACT,
      isConcurrencySafe: true, // 状态机推进是记录级操作，幂等可重放
      // 豁免位（评审 v1.0）：场景面**本身不出网**——生成步骤一律走 media_generate（票在那边出）；
      // 此面只碰状态/拍板/预算/停摆/挂账。空 approvalActions 只在此豁免位下被双射接受。
      noExternalActions: true,
      approvalActions: [],
      description:
        '场景创作状态机（向导＝确定性状态机，**拍板权在人**）：action ∈ list|get|create|advance|charge|add-asset|stall-check|registry。' +
        '工具面本身**不出网**——生成步骤走 media_generate（确认票在那边出）；此面只碰场景/拍板/预算/停摆/资产挂账。' +
        'gate.kind=user 的步骤推进只认 decision=approved（agent 直推被拒 GATE_PENDING）；' +
        'budgetUsed>cap×1.2 ⇒ paused（in-flight 跑完当前再停）；同一步停留超阈或连续重拍超限 ⇒ stalled 且上屏（不许静默）。' +
        '场景注册表是声明式数据（registry），改数据不改代码换流程。',
      input: {
        action: 'list|get|create|advance|charge|add-asset|stall-check|registry',
        sceneId: 'string?',
        type: 'string? (video-free|mv|music|theater)',
        title: 'string?',
        decision: 'string? (approved|suggested|rejected)',
        note: 'string?',
        costMs: 'number?',
        assetId: 'string?',
        role: 'string? (source|anchor|keyframe|take|film|standard|frame)',
        shotLabel: 'string?',
        origin: 'string? (user_reshoot|system)',
      },
    },
  ];
  for (const d of defs) d.parameters = parametersFor(d.name);
  return defs;
}

/**
 * 参数面（JSON Schema）。宿主 registry **不替我们校验**（Spike A 实测），但这张表必须给得出：
 * 骨架替身给不出 → 判据把这条记 skipped、`--strict` 计红。校验的**执行**在 `guard.mjs`
 * （`normalizeSpec` 对未知键 BAD_SPEC），这张表是声明面，两者必须同源。
 */
const SPEC_SCHEMA = {
  type: 'object',
  required: ['kind', 'prompt'],
  additionalProperties: false,
  properties: {
    kind: { type: 'string', enum: [...M0_REGISTERED_KINDS] },
    prompt: { type: 'string', minLength: 1, maxLength: 32768 },
    negative: { type: 'string' },
    styleRefs: { type: 'array', items: { type: 'string' } },
    refAssets: {
      type: 'array',
      description: '参考图（video i2v/r2v 配方消费）。i2v（首帧条件化，单图）：h3=minimax.h3.fl2va.i2v、ltx=ltx25.distilled.nvfp4.i2v；带 ref 且未显式给 recipeId 时自动选同引擎 i2v 配方。r2v（主体参考，1..9 张，仅 h3=minimax.h3.fl2va.r2v）：必须显式 recipeId，prompt 用 <Picture i> 按序指名（2026-12-09 attest m7）。assetId＝资产库图像资产内容寻址 id（media_asset{action:"list",kind:"image"} 可列；video i2v/r2v 不接 attachmentId）。width/height 不给 ⇒ 工具线按参考图 manifest 实测 dims 保原图比例派生（长边≤1152、落 32 网格）；ref 缺实测 ⇒ 响亮拒不编数。',
      items: {
        type: 'object',
        properties: { attachmentId: { type: 'string' }, assetId: { type: 'string' }, role: { type: 'string', enum: [...REF_ROLES] } },
      },
    },
    composition: { type: 'object' },
    render: {
      type: 'object',
      // 声明面 ⊆ 校验面（schema.mjs render 白名单 + 设计文档 §2.1 render 块逐字对齐）。
      // P0-雷修复（2026-12-07）：原声明面多塞 aspect/naming 两键，校验面不认 ⇒ agent 按声明传必吃
      // BAD_SPEC（schema 撒谎）。aspect 唯一合法位＝composition.aspect，naming 唯一合法位＝delivery.naming。
      properties: {
        variants: { type: 'integer', minimum: 1, maximum: 8 },
        quality: { type: 'string', enum: [...QUALITIES] },
        format: { type: 'string', enum: [...FORMATS] },
      },
    },
    quota: { type: 'object' },
    providerParams: { type: 'object', description: '只接受 provider 显式声明的键，未声明键 → BAD_SPEC（不静默丢）' },
    delivery: {
      type: 'object',
      properties: { publish: { type: 'boolean' }, dir: { type: 'string' }, naming: { type: 'string', enum: [...NAMING_PATTERNS] } },
    },
    clientRequestId: { type: 'string', description: '同参重试幂等键' },
  },
};

const PARAMETERS = {
  media_generate: {
    type: 'object',
    required: ['spec'],
    additionalProperties: false,
    properties: {
      spec: SPEC_SCHEMA,
      provider: { type: 'string', description: '显式指定 provider；多能力候选时必填（禁止实现方偷换后端）' },
      jobId: { type: 'string' },
      runId: { type: 'string' },
      sessionId: { type: 'string' },
      idemKey: { type: 'string', description: '提交幂等键（同键重放不重复扣配额）' },
      confirmTicket: { type: 'string', description: '已持有的确认票；缺则本工具自己出票并等确认' },
      workspace: { type: 'string' },
    },
  },
  media_job: {
    type: 'object',
    required: ['action'],
    additionalProperties: false,
    properties: {
      action: { type: 'string', enum: ['get', 'list', 'read', 'cancel'] },
      runId: { type: 'string' },
      jobId: { type: 'string' },
      offset: { type: 'integer', minimum: 0, description: 'readAt 游标：read 必填，禁整读' },
      limit: { type: 'integer', minimum: 1, maximum: 65536 },
      mode: { type: 'string', enum: ['soft', 'hard'] },
      state: { type: 'string' },
      sessionId: { type: 'string' },
      reason: { type: 'string' },
    },
  },
  media_asset: {
    type: 'object',
    required: ['action'],
    additionalProperties: false,
    properties: {
      action: { type: 'string', enum: ['get', 'list', 'favorite', 'delete', 'publish', 'ingest'] },
      assetId: { type: 'string' },
      sessionId: { type: 'string' },
      kind: { type: 'string', enum: [...MEDIA_KINDS] },
      limit: { type: 'integer', minimum: 1, maximum: 500 },
      approved: { type: 'boolean', description: 'delete 的审批位：未审批 delete=0' },
      reason: { type: 'string' },
      bytesBase64: { type: 'string', description: 'ingest：面板字节 base64（image/*；与 path/attachmentId 三选一）' },
      path: { type: 'string', description: 'ingest：宿主磁盘绝对路径（宿主侧直读字节，推理上下文零开销）' },
      attachmentId: { type: 'string', description: 'ingest：宿主附件对象 id（sha256-<hex> 或裸 hex；宿主侧直读）' },
      mime: { type: 'string', description: 'ingest：image/*' },
      source: { type: 'string', enum: ['upload', 'camera'], description: 'ingest：来源（面板上传/拍照）' },
      // 2026-12-09 W1：双索引过滤参数（声明面诚实；校验在 tools 层走索引/词表）。
      role: { type: 'string', enum: ['source', 'anchor', 'keyframe', 'take', 'film', 'standard', 'frame'], description: 'list：按资产角色过滤（索引路径）' },
      scene: { type: 'string', description: 'list：按 sceneId 过滤（索引路径；场景分组视图用）' },
    },
  },
  media_service: {
    type: 'object',
    required: ['action'],
    additionalProperties: false,
    properties: {
      action: { type: 'string', enum: ['list', 'status', 'start', 'stop', 'models', 'probe', 'logs'] },
      service: { type: 'string' },
      provider: { type: 'string' },
      model: { type: 'string' },
      reason: { type: 'string' },
      candidate: { type: 'object', description: 'probe 的候选配置（name/type/mode/endpoint[/launch/auth/modelRoots]）；缺省时从登记表取行' },
      from: { type: 'integer', minimum: 0, description: 'logs 的 readAt 游标（禁整读：缺它一律 BAD_SPEC）' },
      maxBytes: { type: 'integer', minimum: 1, description: 'logs 单次读取上限（缺省 64 KiB，fleet 侧兜底截断）' },
    },
  },
  // 2026-12-09 W4：场景创作状态机（声明面；校验执行在 scene-surface/engine）。
  media_scene: {
    type: 'object',
    required: ['action'],
    additionalProperties: false,
    properties: {
      action: { type: 'string', enum: ['list', 'get', 'create', 'advance', 'charge', 'add-asset', 'set-data', 'stall-check', 'registry'] },
      sceneId: { type: 'string' },
      type: { type: 'string', enum: ['video-free', 'mv', 'music', 'theater'] },
      title: { type: 'string' },
      decision: { type: 'string', enum: ['approved', 'suggested', 'rejected'], description: 'user gate 拍板；推进只认 approved（拍板权在人）' },
      note: { type: 'string' },
      costMs: { type: 'integer', minimum: 0, description: '预算扣账（gpuMs 口径，与 media_generate 同源）' },
      assetId: { type: 'string' },
      role: { type: 'string', enum: ['source', 'anchor', 'keyframe', 'take', 'film', 'standard', 'frame'] },
      shotLabel: { type: 'string', description: 'take 池镜号（重拍计数与 IN_USE 点名用）' },
      origin: { type: 'string', enum: ['user_reshoot', 'system'], description: 'take 来源；system＝补拍 free 但计数' },
      data: { type: 'object', description: 'set-data：流程数据（分镜表/歌词/风格选择等；一层合并写）' },
    },
  },
};

function parametersFor(name) {
  const p = PARAMETERS[name];
  if (!p) throw Object.assign(new Error(`BAD_SPEC: ${name} 没有参数面（真实现必须给得出 JSON Schema）`), { code: 'BAD_SPEC' });
  return p;
}

/** 双射自检：工具名 ↔ Host 方法名，一对一、无重复、无旁路。 */
export function assertBijection(definitions = toolDefinitions()) {
  const names = definitions.map((d) => d.name);
  const methods = definitions.map((d) => d.hostMethod);
  if (new Set(names).size !== names.length) throw Object.assign(new Error('BAD_SPEC: 工具名重复'), { code: 'BAD_SPEC' });
  if (new Set(methods).size !== methods.length) throw Object.assign(new Error('BAD_SPEC: Host 方法名重复（双射被破坏）'), { code: 'BAD_SPEC' });
  for (const d of definitions) {
    if (!d.name.startsWith('media_') || !d.hostMethod) throw Object.assign(new Error(`BAD_SPEC: 工具 ${d.name} 声明不完整`), { code: 'BAD_SPEC' });
    if (typeof d.isConcurrencySafe !== 'boolean') throw Object.assign(new Error(`BAD_SPEC: ${d.name} 未显式声明 isConcurrencySafe`), { code: 'BAD_SPEC' });
    if (!Array.isArray(d.approvalActions) || (!d.approvalActions.length && d.noExternalActions !== true)) throw Object.assign(new Error(`BAD_SPEC: ${d.name} 未声明 approvalActions（或显式 noExternalActions 豁免）`), { code: 'BAD_SPEC' });
    const p = d.parameters;
    if (!p || p.type !== 'object' || !Object.keys(p.properties || {}).length || !Array.isArray(p.required) || !p.required.length) {
      throw Object.assign(new Error(`BAD_SPEC: ${d.name} 的 parameters 不是带 properties 的 object schema（宿主不替我们校验，这张表必须自己给全）`), { code: 'BAD_SPEC' });
    }
    if (d.name === 'media_generate' && (!('spec' in p.properties) || !('provider' in p.properties) || p.required[0] !== 'spec')) {
      throw Object.assign(new Error('BAD_SPEC: media_generate 的 parameters 必须含 spec(必填) 与 provider'), { code: 'BAD_SPEC' });
    }
    if (d.name !== 'media_generate' && p.required[0] !== 'action') {
      throw Object.assign(new Error(`BAD_SPEC: ${d.name} 的 parameters.required[0] 必须是 action`), { code: 'BAD_SPEC' });
    }
    for (const a of d.approvalActions) {
      if (!APPROVAL_ACTIONS.includes(a)) throw Object.assign(new Error(`BAD_SPEC: ${d.name} 的 approvalActions 含未知动作 ${a}`), { code: 'BAD_SPEC' });
      if (!d.description.includes(`【${a}】`)) throw Object.assign(new Error(`BAD_SPEC: ${d.name} 的描述没有标出【${a}】，Agent 会误判成随时可点`), { code: 'BAD_SPEC' });
    }
  }
  return true;
}

/**
 * 声明面 ⊆ 校验面机检（P1-7，2026-12-07）。与 assertBijection 并列、挂同一启动点（createToolSurface）。
 *
 * 防的是 P0-10 那类"schema 撒谎"：声明面（SPEC_SCHEMA，agent 可见的工具 schema）若声明了校验面
 * （schema.mjs normalizeSpec 白名单）不认的键，agent 按声明传参必吃 BAD_SPEC——声明与校验漂移。
 * 这里逐层对比：声明键集必须是校验白名单的子集（反向漂移＝校验面多出的键不致命，只作 fact 带出）。
 * @param {Array} [defs] toolDefinitions() 结果
 * @returns {true}
 */
export function assertSpecDeclSubset(defs = toolDefinitions()) {
  const gen = defs.find((d) => d.name === 'media_generate');
  if (!gen) throw Object.assign(new Error('BAD_SPEC: 找不到 media_generate 工具定义'), { code: 'BAD_SPEC' });
  const spec = gen.parameters?.properties?.spec;
  if (!spec || spec.type !== 'object') throw Object.assign(new Error('BAD_SPEC: media_generate 的 spec 参数不是 object schema'), { code: 'BAD_SPEC' });
  const sp = spec.properties || {};
  // 逐层：[路径, 声明键集, 校验白名单]。render/delivery/refAssets 有子 properties；composition/quota 是裸 object（无子声明，跳过）。
  const checks = [
    ['spec', Object.keys(sp), SPEC_KEYS],
    ...(sp.render?.properties ? [['spec.render', Object.keys(sp.render.properties), RENDER_KEYS]] : []),
    ...(sp.delivery?.properties ? [['spec.delivery', Object.keys(sp.delivery.properties), DELIVERY_KEYS]] : []),
    ...(sp.refAssets?.items?.properties ? [['spec.refAssets[]', Object.keys(sp.refAssets.items.properties), REF_ASSET_KEYS]] : []),
  ];
  for (const [where, declared, allow] of checks) {
    const rogue = declared.filter((k) => !allow.includes(k));
    if (rogue.length) {
      throw Object.assign(
        new Error(`BAD_SPEC: 声明面 ${where} 含校验面不认的键 ${rogue.join(', ')}（允许：${allow.join(', ')}）——按声明传参必吃 BAD_SPEC，声明与校验漂移`),
        { code: 'BAD_SPEC', fields: rogue, where },
      );
    }
  }
  return true;
}
