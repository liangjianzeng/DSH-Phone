// `dsh-media-provider-svg`（llama.cpp llama-server **OpenAI 兼容多模态 SVG** · Unlimited-SVG）
// ────────────────────────────────────────────────────────────────────────────
// 能力：把一张位图**重绘成可编辑 SVG**（不是像素描边）——模型区分前景/背景、推理遮挡、
// 按图层顺序逐层重绘（baidu/Unlimited-SVG，DeepSeek-OCR 架构，2.9B-A0.5B，MIT）。
// 路由面（llama-server /v1/chat/completions，OpenAI 兼容多模态；与 ComfyUI-UnlimitedSVG
// 节点同一后端约定）：
//
//   GET  /health              存活（llama-server 恒 {"status":"ok"}）
//   POST /v1/chat/completions {model, messages:[{role:user, content:[
//                                 {type:image_url, image_url:{url:'data:image/png;base64,…'}},
//                                 {type:text, text:'SVG:'}]}],
//                              max_tokens, temperature, stream:false}
//                             ⇒ 200 + choices[0].message.content（含 <svg>…</svg> 的文本）
//
// **同步直取型**（dispatch:'inline'）：与 voice 同形——SVG 文本就在应答体里，没有队列、
// 没有 task_id。worker 通道对 JSON 应答回 r.json，submit 就地提取 <svg> 片段。
//
// 源图：refAssets[0].assetId（资产库图像资产；v1 不接 attachmentId，与 video i2v 同口径）。
// 字节经 ctx.readAsset 取回、base64 内联进 data-url（**不经 ComfyUI 上传**——那是 svg-comfyui
// 那条路径的事；本 provider 直连推理端点，一跳）。
//
// 参数口径（照 ComfyUI-UnlimitedSVG 节点 README 的踩坑记录，如实转写不另立一套）：
//   · temperature：CAD/图表 0–0.3；照片/插画 0.5–0.8（插画温度 0 会 1 万+ token 死循环）。
//   · max_tokens：复杂图常要 1w–3w token，给小了截断出不了 </svg>。默认 30000。
//   · 参考图预处理（2026-12-11 用户裁决＋质量修）：原样喂（不降采样）——活体证明循环/崩服务
//     根因是 prompt 槽格式与 token 溢出，不是图尺寸；原图尺寸＋正确槽格式细节高一档（251 路径）。
//     probe 量实测 dims 进血缘；probe 坏 ⇒ 回落原图＋refPre.failed（审计可见，不静默）。
//
// 与其余 provider 同规：零 fetch / 零 node:http，出网一律经 `ctx.http`（§1.2）；
// fs 写仅限 tempDir 预处理 scratch（用完即删），不碰任意路径。
'use strict';

import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { perr, requireHttp, assertDeclaredParams, lineageBits, mapSubmitStatus, pickModel, peerContractCode } from '../common.mjs';

const PROVIDER_NAME = 'dsh-media-provider-svg';
const SERVICE = 'svc-svg-local';
const RECIPE_ID = 'svg-unlimited-direct';
const DECLARED_PARAMS = Object.freeze(['temperature', 'maxTokens', 'model']);
// 与 ComfyUI-UnlimitedSVG 节点同口径的提取正则（首个 <svg …> 到首个 </svg>，DOTALL+IGNORECASE）。
const SVG_RE = /<svg\b[\s\S]*?<\/svg>/i;

/** ffprobe 量宽高（temp 落盘 + spawn，与 probe-ffprobe 同形）。失败 ⇒ null（不编数）。 */
async function probeImageDims(buf, ctx) {
  const ext = sniffMime(buf) === 'image/png' ? 'png' : 'jpg';
  const tmp = path.join(ctx.tempDir, `svgprobe-${randomBytes(4).toString('hex')}.${ext}`);
  try {
    fs.writeFileSync(tmp, buf);
    const json = await new Promise((resolve, reject) => {
      const p = spawn('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_streams', tmp], { stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      p.stdout.on('data', (d) => { out += d; });
      p.on('error', reject);
      p.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(`ffprobe exit ${code}`))));
    });
    const st = JSON.parse(json).streams?.find((x) => x.width && x.height);
    return st ? { width: st.width, height: st.height } : null;
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/** 官方口径补灰底正方形（0x808080 居中）：输入方＝画布方，避免模型把竖图 letterbox 进方画布留灰条。
 *  活体对照（2026-12-11）：补方版人物/场景比竖版完整；灰条由模型画布行为产生，落库后另做 viewBox 裁切交付。 */
async function ffmpegPadSquareImage(buf, dims, ctx) {
  const raw = Math.max(dims.width, dims.height);
  // 2026-12-11 杜绝半截修一：官方口径长边 >2048 才降采样——限死视觉 token，保 30000 生成头寸不溢出上下文
  const capped = raw > 2048;
  const sideRaw = Math.min(raw, 2048);
  const side = sideRaw % 2 === 0 ? sideRaw : sideRaw + 1;
  const src = path.join(ctx.tempDir, `svgpad-src-${randomBytes(4).toString('hex')}.${sniffMime(buf) === 'image/png' ? 'png' : 'jpg'}`);
  const dst = path.join(ctx.tempDir, `svgpad-out-${randomBytes(4).toString('hex')}.jpg`);
  try {
    fs.writeFileSync(src, buf);
    const vf = (capped ? `scale=w='if(gt(iw,ih),2048,-1)':h='if(gt(iw,ih),-1,2048)':flags=lanczos,` : '') + `pad=${side}:${side}:(ow-iw)/2:(oh-ih)/2:color=0x808080`;
    await new Promise((resolve, reject) => {
      const p = spawn('ffmpeg', ['-v', 'error', '-y', '-i', src, '-vf', vf, '-q:v', '2', dst], { stdio: ['ignore', 'pipe', 'pipe'] });
      let errBuf = '';
      p.stderr.on('data', (d) => { errBuf += d; });
      p.on('error', reject);
      p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exit ${code}: ${errBuf.slice(0, 120)}`))));
    });
    return fs.readFileSync(dst);
  } finally {
    fs.rmSync(src, { force: true });
    fs.rmSync(dst, { force: true });
  }
}

/** mime 内容嗅探（data-url 的 mime 是提示位，llama.cpp mmproj 自带内容嗅探；嗅不出回落 png）。 */
function sniffMime(bytes) {
  const b = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  if (b.length >= 4 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 12 && b.slice(0, 4).toString('ascii') === 'RIFF' && b.slice(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  return 'image/png';
}

/** 从 <svg> 根标签确定性解析尺寸（width/height 属性优先，回落 viewBox）。解析不出 ⇒ null（不编数）。 */
function parseSvgDims(svgText) {
  const head = String(svgText).slice(0, 4096); // 根标签区域足够
  const w = /<svg[^>]*\bwidth="([\d.]+)(px)?"/i.exec(head);
  const h = /<svg[^>]*\bheight="([\d.]+)(px)?"/i.exec(head);
  if (w && h) {
    const width = Math.round(Number(w[1])); const height = Math.round(Number(h[1]));
    if (Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0) return { width, height };
  }
  const vb = /viewBox="([\d.eE+-]+[\s,]+[\d.eE+-]+[\s,]+[\d.eE+-]+[\s,]+[\d.eE+-]+)"/i.exec(head);
  if (vb) {
    const p = vb[1].trim().split(/[\s,]+/).map(Number);
    if (p.length === 4 && p.every(Number.isFinite) && p[2] > 0 && p[3] > 0) return { width: Math.round(p[2]), height: Math.round(p[3]) };
  }
  return null;
}

/**
 * 结构校验下限（零依赖做不了完整 XML 解析——那是浏览器/渲染端的事）：
 * svg 根开始 + </svg> 闭合 + 非空。坏了就响亮拒，不把截断/循环文本当成功往下传。
 */
// 2026-12-11 杜绝半截修一：零依赖结构闸＝观测到的坏类检查（重复属性／属性内裸 <／未闭合／g·defs·text 失衡），
// 不冒充全 XML parser；闭合但坏 XML 的产物（活体：根标签重复属性）从此落不了库。
function svgGateIssues(frag) {
  const issues = [];
  const t = String(frag).trim();
  if (!/^<svg[\s>]/.test(t) || !t.endsWith('</svg>')) issues.push('unclosed');
  // 2026-12-11 闸 v3：tag 令牌器（属性引号内含 > 不误切）＋平衡栈（嵌套序校验）＋文本段裸 <——
  // v2 缺结构层检查，活体 54KB 产物 697 行 mismatched tag 漏过落库（ad14fc00 在册待清）。
  const tagRe = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/g;
  const tags = [];
  let mm;
  while ((mm = tagRe.exec(t)) !== null) tags.push(mm);
  if (tags.length === 0) issues.push('no-tag');
  if (!/<(path|rect|circle|ellipse|line|polygon|polyline|text|image|use)\b/.test(t)) issues.push('empty-content');
  for (const tag of tags) {
    const names = [...tag[3].matchAll(/\s([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=/g)].map((x) => x[1]);
    const dup = names.filter((n, i) => names.indexOf(n) !== i);
    if (dup.length) issues.push('dup-attr:' + dup[0]);
    if (tag[3].includes('<')) issues.push('raw-lt-in-attr');
  }
  const stack = [];
  let bad = null;
  for (const tag of tags) {
    if (/\/\s*$/.test(tag[3])) continue; // self-closing
    if (tag[1] !== '/') stack.push(tag[2]);
    else {
      const top = stack.pop();
      if (top !== tag[2]) { bad = `${top || 'null'}/close:${tag[2]}`; break; }
    }
  }
  if (bad) issues.push('imbalance:' + bad);
  else if (stack.length) issues.push('unclosed:' + stack[stack.length - 1]);
  if (t.replace(tagRe, '').includes('<')) issues.push('raw-lt-text');
  return issues;
}

function assertSvgStructural(svgText) {
  const s = String(svgText).trim();
  if (!s) throw perr(peerContractCode(), 'SVG 片段为空 ⇒ 丢（不拿空文本冒充产物）', { peer: true });
  if (!/^<svg[\s>]/i.test(s)) throw perr(peerContractCode(), 'SVG 片段不以 <svg 根标签开始 ⇒ 结构非法（对端契约缺陷）', { peer: true });
  if (!/<\/svg>\s*$/i.test(s)) throw perr(peerContractCode(), 'SVG 片段没有闭合 </svg>（常见原因：max_tokens 截断、温度过低循环）⇒ 结构非法', { peer: true });
}

export function createSvgProvider(opts = {}) {
  const baseUrl = String(opts.baseUrl || '').replace(/\/+$/, '');
  if (!baseUrl) throw perr('BAD_SPEC', 'createSvgProvider 需要 baseUrl（llama-server 多模态 SVG 服务，形如 http://127.0.0.1:8092）');
  if (!/^https?:\/\//.test(baseUrl)) throw perr('BAD_SPEC', `baseUrl 形状不合（${baseUrl}）：要带 scheme`);
  const model = opts.model || 'unlimited-svg';
  // 权重 sha256 只收部署侧注入的 `sha256:<64hex>`（media_models 对账口径，与 music/voice 同源）。
  const modelShaRaw = typeof opts.modelSha === 'string' ? opts.modelSha.trim() : '';
  const modelSha = /^sha256:[0-9a-f]{64}$/.test(modelShaRaw) ? modelShaRaw : null;
  const modelShaSource = modelSha ? 'opts' : (modelShaRaw ? 'malformed' : 'unobserved');
  const submitTimeoutMs = Number(opts.submitTimeoutMs ?? 900_000); // 复杂图 1w–3w token，给足墙钟
  const maxSvgBytes = Number(opts.maxSvgBytes ?? 16 * 1024 * 1024);
  const trace = { submits: 0, artifacts: 0, probes: 0 };

  async function guard(ctx, req) {
    const http = requireHttp(ctx, `svg ${req.method} ${req.url}`);
    return http({ url: `${baseUrl}${req.url}`, method: req.method || 'GET', bodyJson: req.bodyJson, timeoutMs: req.timeoutMs, authRef: ctx?.authRef });
  }

  const provider = {
    name: opts.name || PROVIDER_NAME,
    label: opts.label || 'llama-server OpenAI 兼容多模态 SVG（/v1/chat/completions 同步直取 · Unlimited-SVG）',
    version: opts.version || '0.1.0',
    providerPackage: PROVIDER_NAME,

    /** 能力矩阵只写实证过的：同步直取（watch:'none'）、llama-server 无单请求取消路由 ⇒ 空、显存未实测 ⇒ null。 */
    capabilities: () => [{
      kind: 'svg',
      model,
      service: SERVICE,
      modes: ['i2svg'],
      maxRefs: 1,
      maxVariants: 1,
      declaredParams: [...DECLARED_PARAMS],
      watch: 'none',        // 应答体里就是 SVG 文本 ⇒ inline 直取，不轮询
      cancelModes: [],      // llama-server 没有单请求取消路由 ⇒ 空数组（不填好看值；超时兜底）
      vramProfile: null,    // 没实测过显存 ⇒ null，不估数冒充（llama.cpp 独立进程，自带 -np 1 串行）
    }],
    declaredParams: () => [...DECLARED_PARAMS],

    async probe(ctx) {
      trace.probes++;
      const r = await guard(ctx, { url: '/health', method: 'GET', timeoutMs: Number(opts.probeTimeoutMs ?? 4000) });
      if (r.status !== 200) return { ok: false, code: 'DEPENDENCY_MISSING', reason: `health_${r.status}`, nextAction: '确认 llama-server SVG 服务在跑（svg-gen 只走这一条通道，不回落 ComfyUI/云 API）' };
      return { ok: true, version: r.json?.version ?? null, facts: { routes: ['GET /health', 'POST /v1/chat/completions'], asyncProtocol: false }, unverified: [] };
    },

    /** 纯翻译：不发请求、不落盘。源图字节在 submit 才取（compile 不碰 ctx.readAsset 之外的世界）。 */
    compile(spec, ctx) {
      if (!spec || typeof spec !== 'object') throw perr('BAD_SPEC', 'compile 需要 GenerationSpec');
      if (spec.kind !== 'svg') throw perr('BAD_SPEC', `${spec.kind} 不在 svg provider 的能力矩阵里（只接 kind:'svg'）→ 不静默换 kind`);
      assertDeclaredParams(spec, DECLARED_PARAMS, provider.name);
      const params = { ...(spec.providerParams || {}) };
      const prompt = String(spec.prompt || '').trim();
      if (!prompt) throw perr('BAD_SPEC', 'prompt 不能为空（svg 缺省由 schema 填触发词 "SVG:"；到这儿还空＝上游没归一，响亮拒不静默补）');
      const refAssets = Array.isArray(spec.refAssets) ? spec.refAssets : [];
      const src = refAssets[0];
      if (!src || !src.assetId) throw perr('BAD_SPEC', 'svg（i2svg）需要源图：refAssets[0].assetId（资产库图像资产；v1 不接 attachmentId，与 video i2v 同口径）');
      if (refAssets.length > 1) throw perr('BAD_SPEC', `svg i2svg 只吃单张源图（收到 ${refAssets.length} 张）→ 拒不猜`);
      const sel = pickModel(ctx, model, modelSha);
      const temperature = Number.isFinite(Number(params.temperature)) ? Number(params.temperature) : 0.0;
      const maxTokens = Number.isFinite(Number(params.maxTokens)) ? Number(params.maxTokens) : 30000; // 2026-12-11 杜绝半截修一：顶格档 30000（服务器 -n 30000 帽；prompt 实测 ~1.3k@1600² 补方 ⇒ 30000+prompt+余量 ≤32768）
      if (temperature < 0 || temperature > 1.5) throw perr('BAD_SPEC', `providerParams.temperature=${temperature} 越界（节点口径 0–1.5：CAD/图表 0–0.3，照片/插画 0.5–0.8）`);
      if (!Number.isInteger(maxTokens) || maxTokens < 256 || maxTokens > 65536) throw perr('BAD_SPEC', `providerParams.maxTokens=${maxTokens} 越界（节点口径 256–65536 整数，复杂图建议 ≥4096）`);
      return {
        kind: 'svg',
        provider: provider.name,
        service: SERVICE,
        mode: 'i2svg',
        endpoint: `${baseUrl}/v1/chat/completions`,
        recipe: { id: RECIPE_ID, sha16: createHash('sha256').update(JSON.stringify({ prompt, temperature, maxTokens, model: sel.model })).digest('hex').slice(0, 16) },
        traceId: ctx?.runId ?? null,
        idemKey: opts.idemKey || `idem-${ctx?.runId || 'run'}`,
        modelId: sel.model,
        modelSha: sel.modelSha,
        providerVersion: provider.version,
        prompt, temperature, maxTokens,
        refAssets,
      };
    },

    /** 同步直取：POST 的应答体 JSON 里带 SVG 文本。submit 就地提取 <svg>、结构校验、解析 dims。 */
    async submit(task, ctx) {
      if (!task?.endpoint) throw perr('BAD_SPEC', 'submit 需要 compile() 出来的 task');
      trace.submits++;
      // 源图字节：ctx.readAsset（与 video-gen i2v 同口径）。库里没有 ⇒ 响亮拒，不拿占位字节。
      if (typeof ctx?.readAsset !== 'function') throw perr('DEPENDENCY_MISSING', 'ctx.readAsset 未注入 ⇒ 取不到源图字节，拒提交');
      const refId = task.refAssets?.[0]?.assetId;
      const refBytes = ctx.readAsset(refId);
      if (!refBytes || !refBytes.length) throw perr('MODEL_MISSING', `源图 ${refId} 不在资产库 ⇒ 拒提交（不拿占位 ref 编字节）`);
      const buf = Buffer.isBuffer(refBytes) ? refBytes : Buffer.from(refBytes);
      // 参考图自动预处理（用户裁决 2026-12-11）：大图先缩到模型友好尺寸再喂（见头注）。
      let refBuf = buf;
      let refMime = sniffMime(buf);
      const refPre = { scaled: false, srcBytes: buf.length };
      // 2026-12-11 质量修：768 降采样是误判——循环/崩服务根因是 prompt 槽格式与 token 溢出，
      // 不是图尺寸（活体：原图尺寸＋正确槽格式 ⇒ finish stop、251 路径，细节比 768 版高一档）。
      // 官方口径＝不降采样（节点仅长边 >2048 才动作；本图 1808 不到阈值）。probe 保留：血缘 dims 实测不编。
      try {
        const dims = await probeImageDims(buf, ctx);
        if (dims) {
          refPre.srcW = dims.width; refPre.srcH = dims.height;
          const padded = await ffmpegPadSquareImage(buf, dims, ctx); // 官方口径：灰底补方
          refBuf = padded; refMime = 'image/jpeg';
          refPre.padded = true; refPre.outBytes = padded.length;
          refPre.downscaled = Math.max(dims.width, dims.height) > 2048;
        } else {
          refPre.failed = 'probe-null'; // 量不出尺寸 ⇒ 原样喂，审计位如实记
        }
      } catch (e) {
        refPre.failed = String(e?.message || e).slice(0, 120); // 工具链坏 ⇒ 回落原图，不静默
      }
      const dataUrl = `data:${refMime};base64,${refBuf.toString('base64')}`;
      // 2026-12-11 补 provider 契约缺口：合同本假定应答含 <svg>（SVG_RE 就地提取），
      // 但旧版只发 user 消息 ⇒ 模型自由发挥出口散文（活体败：应答开头「设计。」无 <svg>）。
      // system 指令只约束输出形态（仅 <svg> 代码），用户 prompt/temperature/ref 逐字不动。
      const body = {
        model: task.modelId,
        messages: [
          // 2026-12-11 三修（活体 T4 实测）：0.5B 级模型的**模式开关对 user 文本槽极敏感**——
          // 自然语言指令（含「触发词＋原文拼接」「两段 text」变体）全部落进坐标散文叙事；
          // 仅纯触发词 'SVG:' 进矢量化模式（节点同口径）。槽位约定：
          //   · user 文本槽 ＝ 纯触发词 'SVG:'（模型契约）；
          //   · 用户原文逐字进 system 意图槽（意图不丢；promptStyle=none 不改写纪律保持）。
          // maxTokens 默认 30000 ⇒ 24000：图视觉 token＋生成不得超 32768 上下文
          // （--no-context-shift，溢出即崩服务——活体：100KB 重复 token 请求打死 llama-server）。
          { role: 'system', content: `You are an SVG vectorization engine. Your entire response must be exactly one valid <svg>...</svg> document, starting with the character < and ending with </svg>. Never output explanations, prose, coordinates, or repeated text. User redraw requirements: ${task.prompt}` },
          { role: 'user', content: [
            { type: 'image_url', image_url: { url: dataUrl } },
            { type: 'text', text: 'SVG:' },
          ]}],
        max_tokens: task.maxTokens,
        temperature: task.temperature,
        stream: false,
      };
      // 2026-12-11 杜绝半截修一：结构闸＋上下文感知有界重试（≤1 次重发，血缘披露，不静默）。
      // 失败分类：①顶格截断（finish=length）⇒ 按实测 headroom 帽重发；②早停崩（stop 但未闭合，
      // truncated=0）⇒ 模型侧 stochastic，重试一次换运气；③闭合但坏 XML ⇒ 闸拒，重试一次。
      let wallMs = 0, attempt = 0, retryReason = null, usedMaxTokens = task.maxTokens, r = null, text = null, m = null;
      for (attempt = 1; attempt <= 2; attempt += 1) {
        if (attempt === 2) {
          const promptTok = Number(r?.json?.usage?.prompt_tokens ?? 1500);
          usedMaxTokens = Math.min(30000, Math.max(256, 32768 - promptTok - 512));
        }
        const bodyAttempt = attempt === 1 ? body : { ...body, max_tokens: usedMaxTokens };
        const t0 = Date.now();
        r = await guard(ctx, { url: '/v1/chat/completions', method: 'POST', bodyJson: bodyAttempt, timeoutMs: submitTimeoutMs });
        wallMs = Date.now() - t0;
        mapSubmitStatus(r, 'POST /v1/chat/completions');
        text = r.json?.choices?.[0]?.message?.content;
        if (typeof text !== 'string' || !text.trim()) {
          throw perr(peerContractCode(), 'chat/completions 200 但 choices[0].message.content 缺失/空 ⇒ 对端契约违例（不拿空文本冒充 SVG）', { peer: true });
        }
        m = SVG_RE.exec(text);
        const finish = r.json?.choices?.[0]?.finish_reason;
        const issues = m ? svgGateIssues(m[0]) : [];
        const bad = finish === 'length' || !m || issues.length > 0;
        if (!bad) break;
        retryReason = finish === 'length' ? `TRUNCATED@${bodyAttempt.max_tokens}`
          : !m ? `EARLY_STOP(finish=${finish})`
          : `GATE(${issues.slice(0, 3).join(',')})`;
      }
      if (!m) {
        throw perr(peerContractCode(), `模型输出里没有 <svg> 片段（重试已耗尽：${retryReason || 'n/a'}）。响应开头: ${String(text).slice(0, 200).replace(/\n/g, ' ')}`, { peer: true });
      }
      const gateFinal = svgGateIssues(m[0]);
      if (gateFinal.length) {
        throw perr(peerContractCode(), `SVG 结构闸拒收：${gateFinal.slice(0, 4).join(', ')}（重试已耗尽：${retryReason || 'n/a'}）`, { peer: true });
      }
      const svgText = m[0];
      assertSvgStructural(svgText);
      const dims = parseSvgDims(svgText);
      const bytes = Buffer.from(svgText, 'utf8');
      if (bytes.length > maxSvgBytes) throw perr(peerContractCode(), `SVG 字节 ${bytes.length} 超上限 ${maxSvgBytes} ⇒ 拒（不占位）`, { peer: true });
      return {
        dispatch: 'inline', // 直取型：无 externalId（账本记 none）、无 watch
        handle: {
          inline: {
            svgText,
            dims,
            bytes: bytes.length,
            sha256: `sha256:${createHash('sha256').update(bytes).digest('hex')}`,
            params: { temperature: task.temperature, maxTokens: usedMaxTokens, refPre, retry: retryReason ? { attempts: 2, reason: retryReason } : null }, // 血缘 reproducible 位（含预处理＋重试审计）
          },
        },
        // 墙钟是实测（推理主导）⇒ 报 gpuMs 让配额账 meaningful；显存未观测 ⇒ vramPeakMiB null（不猜）。
        // 2026-12-11：inline 直取**无队列**⇒ queueWaitMs 未观测 ⇒ null（不报编造的 0；
        // 落库闸 PLACEHOLDER_ZERO 拒 usage.* 的无数值来源 0——活体：生成成功却被拦在 persist）。
        usage: { gpuMs: wallMs, queueWaitMs: null, vramMs: null, vramPeakMiB: null, source: 'measured' },
      };
    },

    /** inline bits 形态出货（asset 形态②）：SVG 文本 → UTF-8 字节、sha256 本地复算（不抄自报值）。 */
    async artifacts(handle, ctx) {
      trace.artifacts++;
      const inline = handle?.inline;
      if (!inline?.svgText) throw perr('BAD_SPEC', 'artifacts 需要 submit 交回的 inline 取回位（svgText）');
      const bytes = Buffer.from(inline.svgText, 'utf8');
      if (!bytes.length) throw perr(peerContractCode(), '取回的 SVG 是空字节 ⇒ 丢，不用占位文件冒充', { peer: true });
      const sha256 = `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
      const sel = pickModel(ctx, model, modelSha);
      const params = inline.params || {};
      return [{
        bytes,
        sha256, // 本地复算，不抄自报值（与 music/voice 同口径）
        contentType: 'image/svg+xml',
        reported: { bytes: bytes.length, dims: inline.dims ?? null, duration: null }, // SVG 无时长 ⇒ null（不编）
        lineage: lineageBits({
          provider: PROVIDER_NAME, service: SERVICE, recipe: RECIPE_ID, recipeSha16: null,
          model: sel.model, modelSha: sel.modelSha, seed: null,
          params: { temperature: params.temperature ?? null, maxTokens: params.maxTokens ?? null, refPadded: params.refPre?.padded ?? null, refPreFailed: params.refPre?.failed ?? null },
        }),
        evidenceBits: { host: 'llama-server-oai-svg', modelId: sel.model, modelShaSource: sel.modelShaSource, providerVersion: provider.version },
      }];
    },
  };
  return provider;
}

export { createSvgProvider as createProvider };
export { svgGateIssues };
export { PROVIDER_NAME as SVG_PROVIDER_NAME, SERVICE as SVG_SERVICE };