#!/usr/bin/env node
// SVG provider 自检（llama.cpp llama-server OpenAI 兼容多模态 · Unlimited-SVG 图片重绘）
// ────────────────────────────────────────────────────────────────────────────
// 判的不是"能不能画好"（那是模型的事，要真权重＋真图＋出网），而是 provider 自己的
// **确定性逻辑**——全部离线、内存假 llama-server（零公网、零 key）：
//   · compile 纯翻译：endpoint/mode/recipe/参数落位；空 prompt/缺源图/多张/参数越界/未声明键
//     ⇒ 响亮拒（不静默补、不偷换 kind、不丢参数）。compile 期零请求。
//   · submit 同步直取：SVG_RE 提 <svg>…</svg>、结构校验下限、width-height/viewBox 尺寸解析、
//     源图 data-url 内联（sniffMime 嗅内容不看提示位）、usage.gpuMs 实测＋vramPeakMiB null（不猜显存）。
//   · artifacts 形态②出货：bytes=svgText UTF-8、sha256 本地复算（不抄自报值）、contentType svg+xml、
//     reported.dims/duration null（SVG 无时长不编）、lineage 登记面齐。
//   · probe 单通道：/health 非 200 ⇒ DEPENDENCY_MISSING（确认服务在跑，不回落 ComfyUI/云）。
//   · 源码机检：零 fetch / 零 node:http / 零 fs 写（出网一律经 ctx.http，§1.2）。
// 对端契约缺陷码按表取（peerContractCode()，词没入表⇒响亮 VOCAB_UNKNOWN，不自备兜底词）。
'use strict';

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { createSvgProvider, svgGateIssues } from './provider.mjs';
import { peerContractCode } from '../common.mjs';

// 计数、两层看门狗、beforeExit 兜底、条数下限都在共享骨架里（与 music/comfyui 同款）。
import { createSelfcheckHarness } from '../../tools/selfcheck_skeleton.mjs';
const h = createSelfcheckHarness({
  script: 'src/providers/svg-gen/selfcheck.mjs',
  expectedCases: Number(process.env.DSH_SELFCHECK_EXPECTED || 40),
  watchdogMs: Number(process.env.DSH_SELFCHECK_WATCHDOG || 60000),
  caseTimeoutMs: Number(process.env.DSH_SELFCHECK_CASE_TIMEOUT || 30000),
});
const ok = h.ok;
const drain = h.drain;
const leaked = { push: (x) => h.pushLeak(x) };
const throwsAsync = h.throwsAsync;

/** 契约缺陷码**按表取**：词没入表时实现会响亮 VOCAB_UNKNOWN/DEPENDENCY_MISSING，入表后就是它本身。 */
function contractRe() {
  try { return new RegExp(peerContractCode()); } catch { return /VOCAB_UNKNOWN|DEPENDENCY_MISSING/; }
}

// 2026-12-11 钉同步：真 1×1 PNG（假字节 ffprobe 量不出 ⇒ probe-null 进血缘；魔数不变，嗅探钉不受影响）
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);

/** 内存假 llama-server：只服务 /health（GET）与 /v1/chat/completions（POST），别的都 404。
 *  content＝choices[0].message.content（含或不含 <svg> 片段，验提取/结构校验/截断各分支）。 */
function makeLlama({
  healthStatus = 200,
  health = { status: 'ok', version: 'llama-server b1234' },
  chatStatus = 200,
  content = '<svg width="100" height="50" viewBox="0 0 100 50"><rect width="100" height="50" fill="#e33"/></svg>',
  refBytes = PNG,
} = {}) {
  const calls = [];
  const ctx = {
    runId: 'svg-selfcheck-run',
    // 2026-12-11 钉同步：参考图预处理要 tempDir scratch（假 ctx 补齐，否则 path.join(undefined) 响亮失败）
    tempDir: fs.mkdtempSync(path.join(os.tmpdir(), 'svg-selfcheck-')),
    log: () => {},
    http: async (req) => {
      calls.push({ method: req.method || 'GET', url: req.url, bodyJson: req.bodyJson });
      const u = new URL(req.url);
      if (u.pathname === '/health') return { status: healthStatus, json: health, headers: {} };
      if (u.pathname === '/v1/chat/completions' && (req.method || 'GET') === 'POST') {
        if (chatStatus !== 200) return { status: chatStatus, json: { error: 'peer_boom' }, headers: {} };
        return { status: 200, json: { choices: [{ message: { content } }] }, headers: {} };
      }
      return { status: 404, json: { error: 'route_not_served' }, headers: {} };
    },
    readAsset: (id) => (id ? refBytes : null),
  };
  return { ctx, calls };
}

const BASE = 'http://127.0.0.1:8092';
const svgSpec = (over = {}) => ({
  kind: 'svg',
  prompt: 'SVG:',
  refAssets: [{ assetId: 'asset-src-1', role: 'img2img' }],
  ...over,
});

async function main() {
  // ── 1. 构造校验（坏配置不静默收） ────────────────────────────────────────
  {
    let e = null;
    try { createSvgProvider({}); } catch (x) { e = x; }
    ok('1 缺 baseUrl ⇒ BAD_SPEC（不猜推理端点）', e?.code === 'BAD_SPEC', `${e?.code}`);
    e = null;
    try { createSvgProvider({ baseUrl: 'ftp://x' }); } catch (x) { e = x; }
    ok('1 baseUrl 缺 scheme ⇒ BAD_SPEC', e?.code === 'BAD_SPEC', `${e?.code}`);
    const p = createSvgProvider({ baseUrl: BASE });
    ok('1 合法构造 ⇒ name=dsh-media-provider-svg', p.name === 'dsh-media-provider-svg', p.name);
  }

  // ── 2. 能力矩阵（只写实证过的，不填好看值） ──────────────────────────────
  {
    const p = createSvgProvider({ baseUrl: BASE });
    const [c] = p.capabilities();
    ok('2 kind=svg modes=[i2svg] maxRefs=1 maxVariants=1',
      c.kind === 'svg' && JSON.stringify(c.modes) === '["i2svg"]' && c.maxRefs === 1 && c.maxVariants === 1,
      JSON.stringify({ k: c.kind, m: c.modes, r: c.maxRefs, v: c.maxVariants }));
    ok('2 watch=none（同步直取）cancelModes=[]（llama-server 无单请求取消路由）declaredParams 三键',
      c.watch === 'none' && Array.isArray(c.cancelModes) && c.cancelModes.length === 0 &&
      JSON.stringify(c.declaredParams) === '["temperature","maxTokens","model"]',
      JSON.stringify({ w: c.watch, cm: c.cancelModes, dp: c.declaredParams }));
    ok('2 vramProfile=null（显存没实测⇒不估数冒充）service=svc-svg-local',
      c.vramProfile === null && c.service === 'svc-svg-local', JSON.stringify({ v: c.vramProfile, s: c.service }));
  }

  // ── 3. compile 纯翻译（不发请求、不落盘） ────────────────────────────────
  {
    const t = makeLlama();
    const p = createSvgProvider({ baseUrl: BASE });
    const task = p.compile(svgSpec(), t.ctx);
    ok('3 compile ⇒ endpoint=baseUrl+/v1/chat/completions mode=i2svg kind=svg',
      task.endpoint === `${BASE}/v1/chat/completions` && task.mode === 'i2svg' && task.kind === 'svg',
      JSON.stringify({ e: task.endpoint, m: task.mode, k: task.kind }));
    ok('3 recipe.id=svg-unlimited-direct ＋ sha16 是 16 位 hex',
      task.recipe?.id === 'svg-unlimited-direct' && /^[0-9a-f]{16}$/.test(task.recipe?.sha16 || ''),
      JSON.stringify(task.recipe));
    // 2026-12-11 钉同步（披露）：杜绝半截修一——默认 24000 ⇒ 30000（顶格档；服务器 -n 30000 帽，
    // prompt 实测 ~1.3k@1600² 补方 ⇒ 30000+prompt+512 余量 ≤32768 不溢出）；截断类改由结构闸＋有界重试兜
    ok('3 缺省参数落位：temperature 0.0 / maxTokens 30000（顶格档＋结构闸重试）',
      task.temperature === 0 && task.maxTokens === 30000, JSON.stringify({ t: task.temperature, mt: task.maxTokens }));
    ok('3 compile 期零请求（纯翻译：calls 空）', t.calls.length === 0, `calls=${t.calls.length}`);

    let e = null;
    try { p.compile(svgSpec({ prompt: '' }), t.ctx); } catch (x) { e = x; }
    ok('3 空 prompt ⇒ BAD_SPEC（svg 触发词由 schema 填；到这儿还空＝上游没归一，响亮拒不静默补）', e?.code === 'BAD_SPEC', `${e?.code}`);
    e = null;
    try { p.compile(svgSpec({ refAssets: [] }), t.ctx); } catch (x) { e = x; }
    ok('3 缺源图 refAssets[0] ⇒ BAD_SPEC（i2svg 必有源图）', e?.code === 'BAD_SPEC', `${e?.code}`);
    e = null;
    try { p.compile(svgSpec({ refAssets: [{ assetId: 'a' }, { assetId: 'b' }] }), t.ctx); } catch (x) { e = x; }
    ok('3 多张源图 ⇒ BAD_SPEC（只吃单张，不猜重绘哪张）', e?.code === 'BAD_SPEC', `${e?.code}`);
    e = null;
    try { p.compile(svgSpec({ providerParams: { temperature: 2.0 } }), t.ctx); } catch (x) { e = x; }
    ok('3 temperature=2.0 越界 ⇒ BAD_SPEC（节点口径 0–1.5）', e?.code === 'BAD_SPEC', `${e?.code}`);
    e = null;
    try { p.compile(svgSpec({ providerParams: { maxTokens: 100 } }), t.ctx); } catch (x) { e = x; }
    ok('3 maxTokens=100 低于下限 ⇒ BAD_SPEC（节点口径 256–65536 整数）', e?.code === 'BAD_SPEC', `${e?.code}`);
    e = null;
    try { p.compile({ ...svgSpec(), kind: 'image' }, t.ctx); } catch (x) { e = x; }
    ok('3 kind≠svg ⇒ BAD_SPEC（不静默换 kind）', e?.code === 'BAD_SPEC', `${e?.code}`);
    e = null;
    try { p.compile(svgSpec({ providerParams: { cfg: 7 } }), t.ctx); } catch (x) { e = x; }
    ok('3 未声明 providerParams 键 ⇒ BAD_SPEC（白名单逃生舱，不静默丢）', e?.code === 'BAD_SPEC', `${e?.code}`);
  }

  // ── 4. submit 同步直取（提取＋校验＋解析＋usage 诚实） ───────────────────
  {
    const SVG = '<svg width="100" height="50" viewBox="0 0 100 50"><rect width="100" height="50" fill="#e33"/></svg>';
    const t = makeLlama({ content: `Sure, here is the SVG:\n${SVG}\nHope that helps` });
    const p = createSvgProvider({ baseUrl: BASE });
    const task = p.compile(svgSpec(), t.ctx);
    const r = await p.submit(task, t.ctx);
    ok('4 submit ⇒ dispatch:inline（直取型：无 externalId、无 watch）',
      r.dispatch === 'inline' && r.externalId === undefined, JSON.stringify({ d: r.dispatch, e: r.externalId }));
    ok('4 handle.inline.svgText 提出 <svg>…</svg> 片段（剥掉前后自然语言）',
      r.handle?.inline?.svgText === SVG, JSON.stringify({ s: (r.handle?.inline?.svgText || '').slice(0, 40) }));
    ok('4 dims 从 width/height 解析 ⇒ 100×50',
      r.handle?.inline?.dims?.width === 100 && r.handle?.inline?.dims?.height === 50, JSON.stringify(r.handle?.inline?.dims));
    const expectSha = 'sha256:' + createHash('sha256').update(Buffer.from(SVG, 'utf8')).digest('hex');
    ok('4 sha256 本地复算与独立复算一致', r.handle?.inline?.sha256 === expectSha, r.handle?.inline?.sha256);
    ok('4 usage.gpuMs 实测（number）＋ source=measured ＋ vramPeakMiB=null（不猜显存）',
      typeof r.usage?.gpuMs === 'number' && r.usage?.source === 'measured' && r.usage?.vramPeakMiB === null,
      JSON.stringify(r.usage));
    const sent = t.calls.find((c) => c.url.includes('/v1/chat/completions'));
    // 2026-12-11 钉同步（披露）：system 指令补进（输出形态契约）⇒ user 消息不在 index 0，按 role 查。
    const msgs4 = sent?.bodyJson?.messages || [];
    const um4 = msgs4.find((m) => m.role === 'user');
    const imgPart = um4?.content?.[0];
    // 2026-12-11 钉同步（披露）：官方口径补灰底正方形经 ffmpeg 重编码 ⇒ data-url 恒为 jpeg（原 png 亦然）；
    // probe 失败回落原图时才见原 mime（另案不钉）。
    ok('4 源图内联成 data-url（image_url part，补方重编码 jpeg）＋ text part 带触发词',
      imgPart?.type === 'image_url' && String(imgPart?.image_url?.url || '').startsWith('data:image/jpeg;base64,') &&
      um4?.content?.[1]?.text === 'SVG:',
      JSON.stringify({ t: imgPart?.type, u: String(imgPart?.image_url?.url || '').slice(0, 28) }));
    ok('4b system 指令在场（仅 SVG 输出形态契约；用户 prompt 逐字不动）',
      msgs4[0]?.role === 'system' && /svg/i.test(String(msgs4[0]?.content || '')), JSON.stringify(String(msgs4[0]?.content || '')).slice(0, 40));
    ok('4 请求体 max_tokens/temperature/stream:false 落位',
      sent?.bodyJson?.max_tokens === 30000 && sent?.bodyJson?.temperature === 0 && sent?.bodyJson?.stream === false,
      JSON.stringify({ mt: sent?.bodyJson?.max_tokens, t: sent?.bodyJson?.temperature, s: sent?.bodyJson?.stream }));
  }

  // ── 5. dims 回落 viewBox ＋ sniffMime 嗅内容 ─────────────────────────────
  {
    const t = makeLlama({ content: '<svg viewBox="0 0 200 120"><circle cx="10" cy="10" r="5"/></svg>' });
    const p = createSvgProvider({ baseUrl: BASE });
    const r = await p.submit(p.compile(svgSpec(), t.ctx), t.ctx);
    ok('5 无 width/height 但有 viewBox ⇒ dims 200×120（回落解析，不编数）',
      r.handle?.inline?.dims?.width === 200 && r.handle?.inline?.dims?.height === 120, JSON.stringify(r.handle?.inline?.dims));

    // 2026-12-11 钉同步（披露）：闸 v2 空壳检——mock 补 rect（空 svg 不再冒充产物）
    const t2 = makeLlama({ refBytes: JPEG, content: '<svg width="10" height="10"><rect width="1" height="1"/></svg>' });
    const p2 = createSvgProvider({ baseUrl: BASE });
    await p2.submit(p2.compile(svgSpec(), t2.ctx), t2.ctx);
    const sent = t2.calls.find((c) => c.url.includes('/v1/chat/completions'));
    const url = (sent?.bodyJson?.messages || []).find((m) => m.role === 'user')?.content?.[0]?.image_url?.url || '';
    ok('5 JPEG magic ⇒ data:image/jpeg（sniffMime 嗅内容字节，不只看提示位）',
      url.startsWith('data:image/jpeg;base64,'), url.slice(0, 28));
  }

  // ── 6. 对端契约违例（响亮拒，不把截断/循环/空文本当成功往下传） ──────────
  {
    const p = createSvgProvider({ baseUrl: BASE });
    await throwsAsync('6 应答里没有 <svg> 片段（模型拒画） ⇒ PEER_CONTRACT（不拿自然语言冒充产物）',
      async () => { const t = makeLlama({ content: 'I cannot generate SVG for this image.' }); await p.submit(p.compile(svgSpec(), t.ctx), t.ctx); }, contractRe());
    await throwsAsync('6 200 但 content 空 ⇒ PEER_CONTRACT（不拿空文本冒充 SVG）',
      async () => { const t = makeLlama({ content: '   ' }); await p.submit(p.compile(svgSpec(), t.ctx), t.ctx); }, contractRe());
    await throwsAsync('6 截断输出（有 <svg 无 </svg>，max_tokens 太小） ⇒ 提不出完整片段 ⇒ PEER_CONTRACT',
      async () => { const t = makeLlama({ content: '<svg width="10" height="10"><rect x="0"' }); await p.submit(p.compile(svgSpec(), t.ctx), t.ctx); }, contractRe());
    await throwsAsync('6 源图不在资产库（readAsset⇒null） ⇒ MODEL_MISSING（不拿占位 ref 编字节）',
      async () => { const t = makeLlama(); t.ctx.readAsset = () => null; await p.submit(p.compile(svgSpec(), t.ctx), t.ctx); }, /MODEL_MISSING/);
    await throwsAsync('6 ctx.readAsset 未注入 ⇒ DEPENDENCY_MISSING（取不到源图字节，拒提交）',
      async () => { const t = makeLlama(); delete t.ctx.readAsset; await p.submit(p.compile(svgSpec(), t.ctx), t.ctx); }, /DEPENDENCY_MISSING/);
    await throwsAsync('6 HTTP 500 ⇒ PEER_FAULT（对端自身出错、retryable），不冒充我方入参错',
      async () => { const t = makeLlama({ chatStatus: 500 }); await p.submit(p.compile(svgSpec(), t.ctx), t.ctx); }, /PEER_FAULT/);
  }

  // ── 7. artifacts（形态②出货：字节＋本地复算＋血缘登记） ──────────────────
  {
    const SVG = '<svg width="64" height="32" viewBox="0 0 64 32"><path d="M0 0"/></svg>';
    const t = makeLlama({ content: SVG });
    const p = createSvgProvider({ baseUrl: BASE, model: 'unlimited-svg-q8', modelSha: 'sha256:' + 'a'.repeat(64) });
    const r = await p.submit(p.compile(svgSpec(), t.ctx), t.ctx);
    const arts = await p.artifacts(r.handle, t.ctx);
    ok('7 artifacts ⇒ 单产物 bytes=svgText UTF-8 ＋ contentType=image/svg+xml',
      arts.length === 1 && Buffer.from(arts[0].bytes).toString('utf8') === SVG && arts[0].contentType === 'image/svg+xml',
      JSON.stringify({ n: arts.length, ct: arts[0]?.contentType }));
    const expectSha = 'sha256:' + createHash('sha256').update(Buffer.from(SVG, 'utf8')).digest('hex');
    ok('7 sha256 本地复算（不抄自报值，与 music/voice 同口径）', arts[0].sha256 === expectSha, arts[0].sha256);
    ok('7 reported.dims=64×32 ＋ duration=null（SVG 无时长⇒不编）',
      arts[0].reported?.dims?.width === 64 && arts[0].reported?.dims?.height === 32 && arts[0].reported?.duration === null,
      JSON.stringify(arts[0].reported));
    const lin = arts[0].lineage || {};
    ok('7 lineage：provider/service/recipe/model 登记 ＋ params temperature/maxTokens 进血缘',
      lin.provider === 'dsh-media-provider-svg' && lin.service === 'svc-svg-local' && lin.recipe === 'svg-unlimited-direct' &&
      // 2026-12-11 钉同步（披露）：杜绝半截修一——默认档 24000 ⇒ 30000
      lin.model === 'unlimited-svg-q8' && lin.params?.maxTokens === 30000 && lin.params?.refPreFailed === null,
      JSON.stringify({ p: lin.provider, s: lin.service, r: lin.recipe, m: lin.model, pm: lin.params }));
    await throwsAsync('7 artifacts 缺 inline.svgText ⇒ BAD_SPEC（不拿占位文件冒充产物）',
      async () => { await p.artifacts({ inline: {} }, t.ctx); }, /BAD_SPEC/);
  }

  // ── 8. probe 单通道（svg-gen 只走 llama-server，不回落） ──────────────────
  {
    const t = makeLlama({ health: { status: 'ok', version: 'llama-server b1234' } });
    const p = createSvgProvider({ baseUrl: BASE });
    const pr = await p.probe(t.ctx);
    ok('8 /health 200 ⇒ probe ok ＋ facts 申报双路由（/health、/v1/chat/completions）',
      pr.ok === true && Array.isArray(pr.facts?.routes) && pr.facts.routes.length === 2, JSON.stringify(pr));
    const t2 = makeLlama({ healthStatus: 503 });
    const pr2 = await p.probe(t2.ctx);
    ok('8 /health 非 200 ⇒ ok:false ＋ DEPENDENCY_MISSING（确认服务在跑，不回落 ComfyUI/云）',
      pr2.ok === false && pr2.code === 'DEPENDENCY_MISSING', JSON.stringify({ ok: pr2.ok, c: pr2.code }));
  }

  // ── 9. 源码机检（零依赖纪律：出网一律经 ctx.http） ───────────────────────
  {
    const src = fs.readFileSync(new URL('./provider.mjs', import.meta.url), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    // 2026-12-11 钉同步（披露）：用户裁决参考图预处理 ⇒ tempDir scratch 写放行
    // （svgprobe-/svgref- 前缀、用完即删）；仍零 fetch / 零 node:http / 零任意路径写。
    const writes = src.match(/writeFileSync\([^)]*\)/g) || [];
    ok('9 机检：provider.mjs 零 fetch / 零 node:http；fs 写仅限 tempDir scratch（用完即删）',
      !/\bfetch\s*\(/.test(src) && !/node:http/.test(src) &&
      writes.length > 0 && writes.every((w) => /writeFileSync\((tmp|src|dst),/.test(w)) &&
      // 2026-12-11 钉同步（披露）：降采样分支删除后 scratch join 仅剩 probe 一处 ⇒ 阈值 3⇒1。
      (src.match(/path\.join\(ctx\.tempDir/g) || []).length >= 1 && !/appendFile|createWriteStream/.test(src),
      JSON.stringify({ writes: writes.length, tempJoins: (src.match(/path\.join\(ctx\.tempDir/g) || []).length }));
    // 2026-12-11 杜绝半截修一：结构闸单元测试钉（坏类＝观测到的重复属性/未闭合/失衡；良构零报）
    // 2026-12-11 钉同步（披露）：闸 v2——正例补 rect（空壳检），反例加 109B 活体垃圾形状（无 > 根 tag＋零绘制元素）
    ok('10 结构闸：重复属性/零完整标签/空壳拒收、良构零报（杜绝半截修一·v2）',
      svgGateIssues('<svg width="1" width="2"><g></svg>').length >= 2 &&
      svgGateIssues('<svg width="{62, 0, 170}cache</text').length >= 2 &&
      svgGateIssues('<svg><g></svg>').length >= 1 &&
      svgGateIssues('<svg xmlns="x"><rect width="1" height="1"/></svg>').length === 0,
      JSON.stringify(svgGateIssues('<svg width="{62, 0, 170}cache</text')));
  }
}

try {
  await main();
} catch (err) {
  leaked.push(err instanceof Error ? `${err.code || err.name}: ${err.message}` : String(err));
} finally {
  process.stdout.write('');
}
await drain();
h.report({ script: 'src/providers/svg-gen/selfcheck.mjs' });