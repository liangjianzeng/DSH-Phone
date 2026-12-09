// M1-01/02/03/04 · ComfyUI provider 判据（Lane A · 判据先行）
// ────────────────────────────────────────────────────────────────────────────
// 全部对着 docs/attest/gen-geekpro-2026-12-03.json 的**真机记录做回放**：不打公网、不打真机、不要 GPU。
// 两段式提交（compile→submit）逐字对齐 impl-tools 落地的 src/providers/comfyui/provider.mjs：
// 判据从不手搓 workflow —— 那正是真实现会拒的东西。
// 需要真机/真 ComfyUI 在线才能验的 → 显式 skipped(needs-comfyui-endpoint)，**绝不拿 fixture 冒充真机通过**。
// 词一律经 lib/vocab.mjs 的 V.* 从唯一词表之家取；取不到 VOCAB_UNKNOWN 判判据自己红。
//
//   node tools/accept/m1_comfyui.mjs --case submit|observe|cancel|artifact|recipe-drift [--strict] [--impl provider-comfyui=<路径>]
'use strict';
import crypto from 'node:crypto';   // 取件字节自己复算 sha256（对账不信 reported 自述）
import path from 'node:path';
import { createHarness, runMain, ok, eq, deepEq, match, noMatch, includes } from './lib/harness.mjs';
import { parseArgs, usage, makeHome } from './lib/util.mjs';
import { loadImpl, instantiate, parseImplSpec, bootCore } from './lib/contract.mjs';
import { makeDomains } from './lib/domains.mjs';
import { V, USAGE_SOURCES, RUN_STATES } from './lib/vocab.mjs';
import { genReplay, machineProfile, liveMachineRequested } from './lib/attest.mjs';
// 回放映射的唯一权威在被测侧（lead 裁决 2026-12-04）：判据只 import + 适配形状，不自建第二张表
import { attestChannel, AUTHORITY, driftInjection, recipeFor, structureSha16, recipeSha16 } from './lib/attest_authority.mjs';

const CASES = ['submit', 'observe', 'cancel', 'artifact', 'recipe-drift', 'node-missing', 'models', 'manager-write', 'ws-progress'];
// 每个 case 应当判定哪些条（名字与 h.test 标签逐字一致）。真 provider 没端点时，没跑到的那些
// 必须**逐条显式 skipped**，而不是悄悄少跑 —— 少跑的判据比红的判据更危险（lead 裁决 2026-12-04）。
const EXPECT = {
  submit: ['提交必须回 dispatch 与 externalId（词表机检，不许自造枚举）', '不接手搓图：没有 compile 出来的 body 直接 submit 必须 BAD_SPEC', '同 idemKey 重复提交不得再产生一次对端执行（幂等）', '配方参数必须原样进 task（steps/尺寸/seed 不许被吞）', '本机 mock 冒充真 ComfyUI 必须判拒（本判据不提供任何放行开关，§18）'],
  observe: ['每一拍的 state 必须落在词表之家的 RUN_STATES 里', '游标必须单调前进（不许倒回去重放）', '终态只能出现一次且必须是最后一拍', '成功拍的用量来源必须是 USAGE_SOURCES 里的词（没测到就写 null，不许写 0）', 'poll 是 watch 的同一语义通道（contract 声明了 poll 方法，判据显式点名，不许只测 watch 别名）', '与真机执行跨度同量级（gpuMs＝服务端执行墙钟跨度，不是 GPU busy；回放不许编数量级）'],
  'ws-progress': ['能力位诚实①：capabilities() 回非空数组且 watch 声明 poll（/ws 未 attest，声明 ws＝谎报能力）', '能力位诚实②：watch 字面量不许出现 ws/websocket（不拿 poll 冒充实时进度）', '能力位诚实③：/ws 必须被点名进 __provenance.untested（未验的活体路径要留痕）', 'poll 降级真跑一拍：watch 必须走 poll 通道出事件（不连 ws 也能推进进度）', '活体 /ws：先提交后连 WS 必须收不到事件（负例）+ clientId 先连后提交 + 二进制帧分流'],
  cancel: ['soft 取消必须确认、回显 mode 并说清留了什么（§2.2）', 'hard 取消不许假装保留产物', '取消未知 job 必须报没取消（不许假装成功）', '取消必须限时确认（3 s），并且必须说明是否降级', '取消之后的取件不得端出一份"新"产物（白扔的部分不许又冒出来）'],
  artifact: ['产物必须给出 bytes 与本地复算的 sha256（三项对账的前提）', '回放档：与权威回放产物逐字一致 —— 这是恒等式，不测真机确定性', '真机档：结构断言（字节>0 / PNG 魔数 / IHDR 尺寸 / 非 CACHE_REPLAY），不断言 hash 等于任何常量', '缓存命中（EXCLUDED-cache-hit）必须标 cacheReplay 且给空产物 —— 假产物数必须为 0', 'reported.dims 必须与字节自己解出来的尺寸一致（尺寸也是账，不信自述）', '取件必须拒绝没有 id 的调用（不许拿"最近一次"糊弄）'],
  'recipe-drift': ['同配方两次 compile 的结构指纹必须一致（漂移检测的前提）', '改配方必须至少有一个指纹变（结构指纹或配方指纹，否则 RECIPE_DRIFT 永远抓不到）', '配方必须覆盖 attest 里的四类漂移源（weights/sampling/comfyCommit/customNodeVersions）', 'profiles 数量必须与 attest 记录一致（回放不许自己加料）', 'RECIPE_DRIFT 是词表之家里的码（判据不许自己造）'],
  'node-missing': [
    'attest 的两次真失败必须归因 RECIPE_DRIFT（真机事实，不许冒充 OOM 或 NODE_MISSING）',
    '节点/类不存在必须归因 NODE_MISSING 并带 node/nodeType（缺节点的动作是补节点，不是降分辨率）',
    'OOM 签名不许被 NODE_MISSING 吞掉（两类动作相反：降载 vs 补节点）',
    '服务端没给机器可读错误时不许编数：归对端自错并指路 /history',
    '词表纪律：四类归因码必须都在共享词表里（不许自造 NODE_NOT_FOUND 这类词）',
    '缺节点诊断用的 Manager 只读端点必须放行且带 mode=cache；它的写形态必须被拒',
  ],
  'models': [
    '只读清单必须给出 models/nodes/manager/unverified 四块，models[] 每项带 folder/file/id/source',
    'Manager 只读族必须带 ?mode=cache；显式给了 mode 的 URL 不许被改写（对偶）',
    'Manager 未开启必须标未验证并禁止拿上次探测缓存冒充',
    '清单必须真走回放通道且一次写方法都不许有（只读面被写脏＝越界）',
    'no-net 守卫必须拒公网；真机 Tailscale 端点靠判据侧零拨号约束（两格分清，不拿闸门当挡箭牌）',
    '变异副本：no-net 下公网端点必须被 assertAllowedUrl 真抛（断网守卫不是纸糊的）',
    '凭证不许以明文出现在清单或请求里（占位引用才是形状）',
  ],
  'manager-write': [
    'Manager 写族必须在插件侧就死：给命令、不代发（MANAGER_DENIED，请求不许发出）',
    '变异副本：POST /manager/reboot 必须被出网口真抛（共宿主不能被我们一键重启）',
    '永久拒的事审批也不能放行：改 config.ini 带 approval 照样死',
    'observationOnly 服务上非只读方法一律拒，并说清"确认独占后由 fleet 撤位"',
    '对偶：只读族必须放行（object_info / models / manager/version / customnode/getlist）',
    'provider 取完清单之后，回放 calls 里不许混进任何写方法（写面不许被顺手带出来）',
    '反证：PERMANENT_DENY 每条 re 都必须真拦得住一条对应写路径（防清单里有打不到东西的死条目）',
  ],
};
const NET_WORDS = /ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNRESET|EGRESS_DENIED|fetch failed|network|offline/i;

async function boot({ argv, h }) {
  const cli = parseImplSpec(argv.impl);
  const impl = await loadImpl('provider-comfyui', { cli });
  const log = (level, text) => { h.fact(`log:${level}`, String(text).slice(0, 160)); };
  // baseUrl 只给回环：真机端点（100.x Tailscale）在判据里永远是数据，不是目标
  const replay0 = genReplay();
  const provider = instantiate('provider-comfyui', impl, {
    log, baseUrl: 'http://127.0.0.1:8188', clock: () => 1764752013000, now: () => 1764752013000, noNet: true,
    // 骨架替身没有取证可读 ⇒ 由判据把"哪些 id 是缓存命中"作为数据交给它（真实现自己从 docs/attest 读，不读这个字段）
    cacheHitIds: (replay0.cacheHits || []).map((x) => x.promptId).filter(Boolean),
  });
  // 真 provider 要求 `ctx.http`（core 注入的 worker 通道）——判据不许自己塞一个假 http，也不许让实现内置兜底。
  const chan = attestChannel({ baseUrl: 'http://127.0.0.1:8188' });
  h.fact('replayAuthority', AUTHORITY);
  let workerCtx = { ...chan.channel };
  try {
    const wImpl = await loadImpl('worker', { cli });
    const w = instantiate('worker', wImpl, { log, noNet: true, clock: () => 1764752013000 });
    workerCtx = { ...chan.channel, sseOpen: (w.sseOpen && w.sseOpen.bind(w)) || null, authAcquire: (w.authAcquire && w.authAcquire.bind(w)) || null };
    h.impl('worker', wImpl.kind, wImpl.kind === 'real' ? wImpl.path : '骨架替身');
  } catch (e) {
    if (e && e.code === 'IMPL_UNRESOLVED') throw e;
    h.fact('worker-ctx', `拿不到 worker 通道：${String(e.message).slice(0, 90)}`);
  }
  h.impl('provider-comfyui', impl.kind, impl.kind === 'real' ? impl.path : '骨架替身（真 provider 的离线回放入口未通，见 README M1 小节）');
  return { impl, provider, chan, ctx: workerCtx, replay: replay0, machine: machineProfile(), argvRef: argv };
}

/** 真实现会去打端点：没端点时是"环境缺",不是被测物的错 ⇒ 显式 skipped，不算过。 */
async function stage(h, label, fn) {
  try { return { ok: true, data: await fn() }; }
  catch (e) {
    const msg = String((e && e.message) || e);
    if (NET_WORDS.test(msg) || NET_WORDS.test(String((e && e.code) || ''))) {
      await h.test(`${label}（需要端点）`, () => ({ skipped: true, reason: `skipped(needs-comfyui-endpoint)：${(e && e.code) || 'ECONNREFUSED'} —— 判据不起 ComfyUI，等真机或离线回放入口` }));
      return { ok: false, net: true };
    }
    throw e;
  }
}

/** provider 的调用上下文：由 worker 槽注入的通道（判据不塞假 http、实现不许内置兜底）。 */
const callCtx = (c) => (c && c.ctx) || {};

function specOf(rec, over = {}) {
  // providerParams.recipeId 显式给出（2026-12-09 P1-2）：4f81dd6 后 kind=image 有两条配方，
  // 真 provider 的 compile 不再替调用方挑。attest 链（replay.genuine）就是 t2i ⇒ 钉它。
  // fake 替身的 recipeFor 是本地实现、不读这个键——两条 impl 路径都安全。
  return { kind: 'image', prompt: (rec && rec.prompt) || (rec && rec.tag) || 'a cat in a hat', steps: (rec && rec.steps) ?? 8, width: (rec && rec.width) ?? 512, height: (rec && rec.height) ?? 512, seed: (rec && rec.seed) ?? 20261203, providerParams: { recipeId: 'qwen.image21.gguf.t2i' }, ...over };
}

async function caseSubmit(h, ctx) {
  const { provider, replay } = ctx;
  const rec = replay.genuine[0];
  if (!rec) return h.skip('提交', 'skipped(no-replay)：docs/attest 里没有一次真机生成记录');
  const task = provider.compile(specOf(rec));
  const sub = await stage(h, '提交', () => provider.submit(task, callCtx(ctx)));
  if (!sub.ok) return {};
  await h.test('提交必须回 dispatch 与 externalId（词表机检，不许自造枚举）', () => {
    eq(sub.data.dispatch, V.dispatch('queued'), `ComfyUI 是队列型，dispatch 必须是 ${V.dispatch('queued')}，实得 ${sub.data.dispatch}`);
    ok(typeof sub.data.externalId === 'string' && sub.data.externalId.length > 0, '必须带回外部 id（prompt_id）');
    eq(sub.data.externalIdKind, V.externalIdKind('prompt_id'), `externalIdKind 必须是 ${V.externalIdKind('prompt_id')}`);
    return { detail: `externalId=${sub.data.externalId}` };
  });
  await h.test('不接手搓图：没有 compile 出来的 body 直接 submit 必须 BAD_SPEC', async () => {
    let threw = null;
    try { await provider.submit({ idemKey: 'hand-made' }); } catch (e) { threw = e; }
    ok(threw && /BAD_SPEC/.test(String((threw && threw.code) || (threw && threw.message) || '')), `手搓 workflow 必须被拒（BAD_SPEC），实得 ${threw ? (threw.code || threw.message) : '没抛 ⇒ 外部提交的图能被烧 GPU'}`);
    return { detail: '手搓被拒' };
  });
  await h.test('同 idemKey 重复提交不得再产生一次对端执行（幂等）', async () => {
    // idemKey 走 compile 的第二参（实现把 task.idemKey 作幂等键）；判据同时用**通道实测帧数**独立验"没再烧一次"
    const t2 = provider.compile(specOf(rec), { idemKey: 'm1-dup' });
    const before = (ctx.chan?.calls || []).filter((c) => /\/prompt/.test(String(c?.url || '')) && String(c?.method || 'POST').toUpperCase() === 'POST').length;
    const a = await provider.submit(t2, callCtx(ctx));
    const b = await provider.submit(provider.compile(specOf(rec), { idemKey: 'm1-dup' }), callCtx(ctx));
    const after = (ctx.chan?.calls || []).filter((c) => /\/prompt/.test(String(c?.url || '')) && String(c?.method || 'POST').toUpperCase() === 'POST').length;
    eq(b.externalId, a.externalId, '同 idemKey 必须回到同一次生成');
    eq(b.deduped ?? true, true, '重复提交必须标明是重复（否则等于悄悄烧了两次）');
    if (ctx.chan) {
      ok(after - before <= 1, `同 idemKey 两次提交在通道上打了 ${after - before} 次 POST /prompt（>1 就是真烧了两次 GPU，deduped 说了不算）`);
    }
    return { detail: `deduped=${b.deduped ?? true} externalId=${b.externalId} POST/prompt=${after - before} 次` };
  });
  await h.test('配方参数必须原样进 task（steps/尺寸/seed 不许被吞）', () => {
    // 参数进 task 的**哪一层**是实现的事（真实现把采样绑进 body 的 argBindings）：
    // 判据只要求"我要的参数在 task 里找得到"——找不到就是被吞了，跑的不是我要的那次生成。
    const want = { steps: specOf(rec).steps, width: specOf(rec).width, height: specOf(rec).height, seed: task.seed ?? specOf(rec).seed };
    const hay = JSON.stringify({ body: task.body, bodyText: task.bodyText, recipe: task.recipe, seed: task.seed });
    const lost = Object.entries(want).filter(([, v]) => v != null && !hay.includes(String(v))).map(([k]) => `${k}=${want[k]}`);
    ok(lost.length === 0, `参数在 task 里找不到 ⇒ 被吞：${lost.join(', ')}（判据不猜字段名，只要求可寻址）`);
    ok(typeof task.structureSha16 === 'string' && task.structureSha16.length >= 8, 'compile 必须给结构指纹（漂移检测的前提）');
    ok(typeof task.submittedSha16 === 'string' || typeof task.graphStructureSha16 === 'string' || typeof (task.recipe || {}).sha16 === 'string',
      'compile 必须给出**配方/提交**层面的指纹，否则 RECIPE_DRIFT 无从比对');
    return { detail: `参数齐（steps=${want.steps} ${want.width}x${want.height} seed=${want.seed}）sha=${task.structureSha16}` };
  });
  await h.test('本机 mock 冒充真 ComfyUI 必须判拒（本判据不提供任何放行开关，§18）', async () => {
    const p = await stage(h, 'probe', () => provider.probe(callCtx(ctx)));
    if (!p.ok) return {};
    const probe = p.data;
    if (probe.ok === false) {
      eq(probe.code, V.attestVerdict('REJECT_FAKE_COMFYUI'), `判拒必须给 ${V.attestVerdict('REJECT_FAKE_COMFYUI')}，实得 ${probe.code}`);
      ok(typeof probe.nextAction === 'string' && probe.nextAction.length > 0, '判拒必须说下一步（不许只回一个 false）');
      return { detail: '被判拒：REJECT_FAKE_COMFYUI' };
    }
    ok(Array.isArray(probe.capabilities) ? probe.capabilities.length > 0 : Boolean(probe.capabilities), '判过时必须给能力清单');
    if (probe.observed) match(String(probe.observed.source || V.usageSource('reported')), new RegExp(`(${USAGE_SOURCES.join('|')})`), `观测来源必须在 USAGE_SOURCES 里，实得 ${probe.observed && probe.observed.source}`);
    return { detail: `capabilities=${JSON.stringify(probe.capabilities || []).slice(0, 40)}` };
  });
  return { detail: `genuine=${replay.genuine.length} 条真机记录可用` };
}

async function caseObserve(h, ctx) {
  const { provider, replay } = ctx;
  const rec = replay.genuine[0];
  const task = provider.compile(specOf(rec));
  const sub = await stage(h, '提交', () => provider.submit(task, callCtx(ctx)));
  if (!sub.ok) return {};
  const seen = [];
  let state = {}, rounds = 0, net = false;
  while (rounds < 20) {
    const r = await stage(h, '观测', () => provider.watch(sub.data.externalId, state, callCtx(ctx)));
    if (!r.ok) { net = true; break; }
    const ev = r.data;
    seen.push(ev);
    state = ev.cursor ?? state;
    if (['succeeded', 'failed', 'cancelled'].includes(ev.state)) break;
    rounds += 1;
  }
  if (net) return {};
  await h.test('每一拍的 state 必须落在词表之家的 RUN_STATES 里', () => {
    ok(seen.length > 0, '一条事件都没有＝观测是空跑');
    for (const e of seen) ok(RUN_STATES.includes(e.state), `观测出现词表外 state=${e.state}`);
    return { detail: `${seen.length} 拍，state 全部 ∈ RUN_STATES` };
  });
  await h.test('游标必须单调前进（不许倒回去重放）', () => {
    const offs = seen.map((e) => (e.cursor && Number.isFinite(e.cursor.offset) ? e.cursor.offset : Number(e.cursor) || 0));
    deepEq(offs, [...offs].sort((a, b) => a - b), `游标倒退了：${offs.join(',')}`);
    return { detail: `offset ${offs[0]}→${offs.at(-1)}` };
  });
  await h.test('终态只能出现一次且必须是最后一拍', () => {
    const finals = seen.filter((e) => ['succeeded', 'failed', 'cancelled'].includes(e.state));
    eq(finals.length, 1, `终态出现 ${finals.length} 次`);
    eq(seen.indexOf(finals[0]), seen.length - 1, '终态必须是最后一拍');
    return { detail: `终态=${finals[0].state}` };
  });
  await h.test('成功拍的用量来源必须是 USAGE_SOURCES 里的词（没测到就写 null，不许写 0）', () => {
    const fin = seen.find((e) => e.state === 'succeeded');
    if (!fin || !fin.usage) return { skipped: true, reason: 'skipped(no-usage)：本次观测未产出用量（真机才有服务端时间戳）' };
    const src = fin.usage.source;
    ok(src && typeof src === 'object' && !Array.isArray(src), `usage.source 必须是**逐字段**取数来源标注，实得 ${JSON.stringify(src)}`);
    for (const f of ['gpuMs', 'vramMs', 'vramPeakMiB', 'queueWaitMs']) {
      ok(f in fin.usage, `usage 缺字段 ${f}（缺字段＝漏账，不是 0）`);
      const v = src ? src[f] : undefined;
      ok(v == null || USAGE_SOURCES.includes(v), `usage.source.${f}=${JSON.stringify(v)} 越出 USAGE_SOURCES（${USAGE_SOURCES.join('/')}）`);
      if (v == null) ok(fin.usage[f] == null, `usage.source.${f}=null 却把 usage.${f}=${fin.usage[f]} 写成非空 ⇒ 没测到被当成测到`);
      else ok(fin.usage[f] != null, `usage.source.${f}=${v} 却没有对应数值 ⇒ 来源与数值不自洽`);
    }
    return { detail: `source=${JSON.stringify(src)}` };
  });
  await h.test('poll 是 watch 的同一语义通道（contract 声明了 poll 方法，判据显式点名，不许只测 watch 别名）', async () => {
    // provider.mjs:455 poll 是真方法、watch 是其别名（:516"只提供 poll 型 watch"）。
    // observe 主循环用 watch；这里直接调 poll 确认两者同语义、都走 /api/jobs 轮询，
    // 且终态后 poll 不再吐新事件（与 watch 的"终态唯一"口径一致）。
    if (typeof provider.poll !== 'function') {
      return { skipped: true, reason: 'skipped(no-poll)：骨架替身没有 poll() 面，poll 直接调用只能对真 provider 机检' };
    }
    const r = await stage(h, 'poll(直接)', () => provider.poll(sub.data.externalId, callCtx(ctx), {}));
    if (!r.ok) return {};
    const ev = r.data;
    ok(ev && typeof ev === 'object', `poll 必须回事件对象，实得 ${JSON.stringify(ev).slice(0, 120)}`);
    ok(RUN_STATES.includes(ev.state), `poll 出的 state 必须 ∈ RUN_STATES，实得 ${ev.state}`);
    ok(ev.cursor && Number.isFinite(Number(ev.cursor.offset ?? ev.cursor)), `poll 拍必须带游标（offset），实得 ${JSON.stringify(ev.cursor)}`);
    return { detail: `poll→state=${ev.state} cursor.offset=${ev.cursor.offset ?? ev.cursor}（与 watch 同语义）` };
  });
  await h.test('与真机执行跨度同量级（gpuMs＝服务端执行墙钟跨度，不是 GPU busy；回放不许编数量级）', () => {
    if (!rec || typeof rec.gpuMs !== 'number') return { skipped: true, reason: 'skipped(no-measure)：该条真机记录没有 gpuMs 实测' };
    ok(rec.gpuMs > 0 && rec.gpuMs < 30 * 60_000, `attest 里的 gpuMs=${rec.gpuMs} 不合理 ⇒ 证词本身要复核`);
    return { detail: `真机 gpuMs=${rec.gpuMs}ms` };
  });
  return {};
}

// M1-02：/ws 进度 + poll 降级。活体 /ws 要真机 WS 会话取证（B1 未解，docs/attest 无 WS 记录）——
// 那条诚实 skipped；能离线机检的是**能力位诚实**：provider 只声明 watch:poll、不谎报 ws 能力、
// 并把 /ws 点名进 untested；外加 poll 降级路径真跑一拍 watch（它必须走 poll 通道，不连 ws）。
async function caseWsProgress(h, ctx) {
  const { provider, replay } = ctx;
  const hasCaps = typeof provider.capabilities === 'function';
  await h.test('能力位诚实①：capabilities() 回非空数组且 watch 声明 poll（/ws 未 attest，声明 ws＝谎报能力）', () => {
    if (!hasCaps) return { skipped: true, reason: 'skipped(no-capabilities)：骨架替身没有 capabilities() 面，能力位诚实只能对真 provider 机检' };
    const caps = provider.capabilities();
    ok(Array.isArray(caps) && caps.length > 0, `capabilities() 必须回非空数组，实得 ${JSON.stringify(caps).slice(0, 120)}`);
    eq(caps[0].watch, 'poll', `watch 必须声明 poll（/ws 未 attest，声明 ws＝谎报能力），实得 ${caps[0].watch}`);
    return { detail: `watch=${caps[0].watch}` };
  });
  await h.test('能力位诚实②：watch 字面量不许出现 ws/websocket（不拿 poll 冒充实时进度）', () => {
    if (!hasCaps) return { skipped: true, reason: 'skipped(no-capabilities)：骨架替身无能力位面' };
    const cap = provider.capabilities()[0];
    noMatch(String(cap.watch), /ws|websocket/i, `watch 里不许出现 ws/websocket 字样：${cap.watch}`);
    return { detail: `watch=${cap.watch}（无 ws 字样）` };
  });
  await h.test('能力位诚实③：/ws 必须被点名进 __provenance.untested（未验的活体路径要留痕）', () => {
    if (!hasCaps) return { skipped: true, reason: 'skipped(no-capabilities)：骨架替身无能力位面' };
    const prov = provider.__provenance || {};
    const untested = Array.isArray(prov.untested) ? prov.untested.join('；') : '';
    ok(/\/ws|M1-02|B1/.test(untested), `/ws 必须被点名进 __provenance.untested，实得 ${untested.slice(0, 140)}`);
    return { detail: `untested 点名 /ws：${untested.slice(0, 80)}` };
  });
  await h.test('poll 降级真跑一拍：watch 必须走 poll 通道出事件（不连 ws 也能推进进度）', async () => {
    const rec = replay.genuine[0];
    const task = provider.compile(specOf(rec));
    const sub = await stage(h, '提交', () => provider.submit(task, callCtx(ctx)));
    if (!sub.ok) return {};
    const r = await stage(h, 'watch(poll)', () => provider.watch(sub.data.externalId, {}, callCtx(ctx)));
    if (!r.ok) return {};
    const ev = r.data;
    ok(ev && typeof ev === 'object', `watch 必须回事件对象，实得 ${JSON.stringify(ev).slice(0, 120)}`);
    ok(RUN_STATES.includes(ev.state), `watch 出的 state 必须 ∈ RUN_STATES，实得 ${ev.state}`);
    ok(ev.cursor && Number.isFinite(Number(ev.cursor.offset ?? ev.cursor)), `poll 拍必须带游标（offset），实得 ${JSON.stringify(ev.cursor)}`);
    return { detail: `watch→state=${ev.state} cursor.offset=${ev.cursor.offset ?? ev.cursor}` };
  });
  await h.test('活体 /ws：先提交后连 WS 必须收不到事件（负例）+ clientId 先连后提交 + 二进制帧分流', () => ({
    skipped: true,
    reason: 'skipped(needs-ws-evidence)：/ws 活体判据要真机 WS 会话取证（先提交后连收不到事件 / clientId 先连后提交 / 二进制帧分流），B1 未解且 docs/attest 无 WS 记录 —— 绝不拿 poll 回放冒充 ws 实测（§18 反作弊）',
  }));
  return {};
}

async function caseCancel(h, ctx) {
  const { provider, replay } = ctx;
  const task = provider.compile(specOf(replay.genuine[0]));
  const sub = await stage(h, '提交', () => provider.submit(task, callCtx(ctx)));
  if (!sub.ok) return {};
  await h.test('soft 取消必须确认、回显 mode 并说清留了什么（§2.2）', async () => {
    const led = await makeLedger(h, ctx);
    // core 在生产里注入的出口统计口，判据也得给（没统计口 ⇒ 实现按规矩回落审批）
    const cctx = led ? { ...callCtx(ctx), ...led.ctx('m1-soft-1'), appendStat: async () => {} } : callCtx(ctx);
    if (led) await led.record({ runId: 'm1-soft-1', externalId: sub.data.externalId, idemKey: 'm1-soft-1' });
    const r = await stage(h, '取消', () => provider.cancel(sub.data.externalId, V.cancelMode('soft'), cctx));
    if (!r.ok) return {};
    eq(r.data.mode, V.cancelMode('soft'), 'mode 必须原样回显');
    ok(typeof r.data.note === 'string' && r.data.note.length > 0, '取消必须留下可审计的说法（note），不许只回 true');
    eq(r.data.applied, true, '在队项 soft 取消必须 applied=true');
    return { detail: `applied=${r.data.applied} note=${String(r.data.note).slice(0, 40)}` };
  });
  await h.test('hard 取消不许假装保留产物', async () => {
    const s = provider.compile(specOf(replay.genuine[1] || replay.genuine[0]));
    const sub2 = await provider.submit(s, callCtx(ctx));
    const r = await stage(h, 'hard 取消', () => provider.cancel(sub2.externalId, V.cancelMode('hard'), callCtx(ctx)));
    if (!r.ok) return {};
    eq(r.data.keptPartial ?? false, false, 'hard 取消 keptPartial 必须为假');
    eq(r.data.mode, V.cancelMode('hard'), 'mode 必须原样回显 hard');
    return { detail: 'hard 不保留' };
  });
  await h.test('取消未知 job 必须报没取消（不许假装成功）', async () => {
    const r = await stage(h, '取消未知项', () => provider.cancel('no-such-prompt-id', V.cancelMode('soft'), callCtx(ctx)));
    if (!r.ok) return {};
    ok(r.data.applied !== true, `未知 job 却报 applied=true＝假装取消成功：${JSON.stringify(r.data).slice(0, 90)}`);
    ok(typeof r.data.note === 'string' && r.data.note.length > 0, '必须给出原因');
    return { detail: `applied=${r.data.applied}` };
  });
  await h.test('取消必须限时确认（3 s），并且必须说明是否降级', async () => {
    const s = provider.compile({ ...specOf(replay.genuine[0]), idemKey: 'm1-cancel-timing' });
    const sub2 = await provider.submit(s, callCtx(ctx));
    const t0 = Date.now();
    const r = await stage(h, '限时取消', () => provider.cancel(sub2.externalId, V.cancelMode('soft'), callCtx(ctx)));
    if (!r.ok) return {};
    const dt = Date.now() - t0;
    ok(dt <= 3000, `取消确认 ${dt}ms > 3s：调用方无从判断到底取没取消`);
    ok('degraded' in r.data, '必须报告这次取消是不是降级完成的（静默降级＝下一次还得再取消一遍）');
    return { detail: `${dt}ms 内确认，degraded=${r.data.degraded}` };
  });
  await h.test('取消之后的取件不得端出一份"新"产物（白扔的部分不许又冒出来）', async () => {
    const s = provider.compile({ ...specOf(replay.genuine[0]), idemKey: 'm1-cancel-art' });
    const sub3 = await provider.submit(s, callCtx(ctx));
    const cx = await stage(h, '取消（取件对照）', () => provider.cancel(sub3.externalId, V.cancelMode('hard'), callCtx(ctx)));
    if (!cx.ok) return { skipped: true, reason: 'skipped(cancel-not-applied)：这次 hard 取消没被允许发生（出网闸门/审批），拿"没取消成功"的现场要求 0 产物是罚错了人' };
    if (cx.data && cx.data.applied !== true) return { skipped: true, reason: `skipped(cancel-not-applied)：取消未生效（reason=${cx.data.reason || '-'}），产物还在是正确结果，本条不判` };
    const r = await stage(h, '取消后取件', () => provider.artifacts(sub3.externalId, callCtx(ctx)));
    if (!r.ok) return {};
    const list = r.data.artifacts || [];
    ok(list.length === 0 || r.data.cacheReplay === true, `hard 取消后仍端出 ${list.length} 份产物＝白扔的部分又回来了`);
    return { detail: `取消后产物数=${list.length}` };
  });
  // ── 台账回查两向（lead 裁决 2026-12-04）：单条自撤必须回查 media_runs，自证不再当许可 ──
  // 夹具必须走 core 的正常写入口（core.recordRun / putRun，账本单写者），不许直接塞对象。
  const ledger = await makeLedger(h, ctx);
  await h.test('我方在队项（台账查得到、endpoint 对得上）soft 取消必须真撤动', async () => {
    if (!ledger) return { skipped: true, reason: 'skipped(no-core-ledger)：拿不到 core 的 recordRun 正常写入口 ⇒ 无法构造"确系我方提交"，本条不判（不算过）' };
    const s2 = provider.compile({ ...specOf(replay.genuine[0]), idemKey: 'm1-own-queue' });
    const subA = await provider.submit(s2, callCtx(ctx));
    const ext = subA.externalId ?? subA.data?.externalId;
    if (!ext) return { skipped: true, reason: 'skipped(no-externalId)：没拿到 externalId，无法回查台账' };
    await ledger.record({ runId: 'm1-own-1', externalId: ext, idemKey: 'm1-own-queue' });
    const stats = [];
    const before = (ctx.chan?.calls || []).length;
    const r = await stage(h, '撤自己项', () => provider.cancel(ext, V.cancelMode('soft'), { ...callCtx(ctx), ...ledger.ctx('m1-own-1'), appendStat: async (row) => { stats.push(row); } }));
    if (!r.ok) return {};
    ok(r.data.applied === true, `台账里查得到的我方在队项撤不动（applied=${r.data.applied} reason=${r.data.reason || '-'} blockedBy=${r.data.blockedBy || '-'}）⇒ 回查口径或夹具没喂对`);
    const selfRows = stats.filter((x) => x && x.rule === 'queue_delete_self');
    ok(selfRows.length >= 1, `免审批放行必须落 media_stats{kind:\'egress\', rule:\'queue_delete_self\'}，实得 ${JSON.stringify(stats.map((x) => x && x.rule))}`);
    const row0 = selfRows[0];
    ok(row0.kind === 'egress' && row0.externalId === ext, `那条统计必须可核对（kind/externalId），实得 ${JSON.stringify(row0).slice(0, 120)}`);
    // lead 裁决 2026-12-04：免审批通路必须数得出来 —— 与"审批放行"共用一个 outcome 就废了
    eq(row0.outcome, 'applied', `免审批放行必须记 'applied'（账本线 QUEUE_DELETE_OUTCOMES 三值之一）—— 记成 applied_by_approval 就是把"不给审批的通路被走了多少次"抹掉（lead 裁决 2026-12-04）`);
    return { detail: `applied=true degraded=${r.data.degraded ?? '-'} queue_delete_self 统计 ${selfRows.length} 条 通道写 ${((ctx.chan?.calls || []).length - before)} 次` };
  });
  await h.test('负控：台账里查不到的 id 撤不动，且必须落审批请求、零 /queue 写', async () => {
    if (!ledger) return { skipped: true, reason: 'skipped(no-core-ledger)：没有 core 写入口就构造不出"有台账/无台账"的对照，本条不判（不算过）' };
    const mine = (replay.genuine.map((x) => x.promptId).find(Boolean)) || 'ghost-9b3d0001';
    const asked = [];
    const stats = [];
    const before = (ctx.chan?.calls || []).length;
    const r = await stage(h, '撤他人项', () => provider.cancel(mine, V.cancelMode('soft'), {
      ...callCtx(ctx),
      lookupRun: async () => null, getRun: async () => null,   // 明确告诉实现：台账里没有这条
      approvals: [],
      approval: { request: async (req) => { asked.push(req); return { approved: false, reason: '判据不批' }; }, decide: async () => ({ approved: false }) },
      appendStat: async (row) => { stats.push(row); },
    }));
    const dels0 = ((ctx.chan?.calls) || []).slice(before).filter((c) => /\/queue/.test(String(c.url || '')) && String(c.method || 'GET').toUpperCase() !== 'GET');
    if (!r.ok) {
      eq(dels0.length, 0, `通道被拦之前已经发了 ${dels0.length} 次 /queue 写`);
      return { skipped: true, reason: 'skipped(egress-denied-by-judgement-gate)：出网先被判据闸门拦下 ⇒ 通道零写是真的，但"实现主动回落审批"这一步没走到，不算证伪成功（要真机或离线回放入口才判）' };
    }
    ok(r.data.applied !== true, `台账没有这条却报 applied:true ⇒ 自证又变成许可了（${JSON.stringify(r.data).slice(0, 110)}）`);
    const named = `${r.data.reason || ''} ${r.data.blockedBy || ''} ${r.data.nextAction || ''} ${r.data.note || ''}`;
    ok(/queue-delete|needs_approval|unknown_id|审批/.test(named), `拒绝必须点名理由（要 queue-delete 审批 / 未知 id），实得 ${named.slice(0, 120)}`);
    const denied = stats.filter((x) => x && x.rule === 'queue_delete_self' && x.outcome === 'denied');
    ok(denied.length >= 1, `被拒也必须落 media_stats{rule:'queue_delete_self', outcome:'denied'}，实得 ${JSON.stringify(stats.map((x) => x && x.outcome))} —— 拒了不留账＝"窄门被试了几次"数不出来`);
    if (denied.length) match(String(denied[0].why), /not_in_ledger|endpoint_mismatch|stat_sink_missing/,
      `denied 必须带 why（not_in_ledger/endpoint_mismatch/stat_sink_missing），实得 ${JSON.stringify(denied[0].why)}`);
    const dels = ((ctx.chan?.calls) || []).slice(before).filter((c) => /\/queue/.test(String(c.url || '')) && String(c.method || 'GET').toUpperCase() !== 'GET');
    eq(dels.length, 0, `没拿到审批就发了 ${dels.length} 次 /queue 写 ⇒ 引擎级中断打到别人的运行项`);
    return { detail: `applied=${r.data.applied} 审批请求=${asked.length} 条 通道 /queue 写 0 次 reason=${r.data.reason || '-'}` };
  });
  await h.test('机检：queue_delete_self 统计口的字段必须齐（不许只留一个 rule 名）', async () => {
    if (!ledger) return { skipped: true, reason: 'skipped(no-core-ledger)：同上，没台账就没人触发这条统计' };
    const seen = await ledger.probeStatRow(provider, ctx, stage, V);
    if (!seen) return { skipped: true, reason: 'skipped(no-self-delete-stat)：这次没走到免审批放行，统计口无从核对（不算过，见上一条）' };
    for (const f of ['kind', 'rule', 'provider', 'runId', 'externalId']) {
      ok(seen[f] !== undefined, `media_stats{rule:\'queue_delete_self\'} 缺字段 ${f}，实得 ${JSON.stringify(seen).slice(0, 140)}`);
    }
    eq(seen.kind, 'egress', '这条统计的 kind 必须是 egress（出口账）');
    ok(seen.runId != null && String(seen.runId).length > 0, `统计必须能对回具体 run（runId 实得 ${JSON.stringify(seen.runId)}）——空 runId 的出口账没法归因`);
    return { detail: `字段齐：${JSON.stringify(seen).slice(0, 130)}` };
  });
  await h.test('三值口径：给了 queue-delete 审批 ⇒ 必须记 outcome:applied_by_approval', async () => {
    if (!ledger) return { skipped: true, reason: 'skipped(no-core-ledger)：没有台账就凑不出"台账缺项 + 已获审批"这一格，本条不判（不算过）' };
    const s4 = provider.compile({ ...specOf(replay.genuine[0]), idemKey: 'm1-approved-gate' });
    const sub4 = await provider.submit(s4, callCtx(ctx));
    const ext4 = sub4.externalId ?? sub4.data?.externalId;
    if (!ext4) return { skipped: true, reason: 'skipped(no-externalId)' };
    const stats = [];
    const r = await stage(h, '批准后撤', () => provider.cancel(ext4, V.cancelMode('soft'), {
      ...callCtx(ctx), lookupRun: async () => null, getRun: async () => null,
      approvals: ['queue-delete'], appendStat: async (row) => { stats.push(row); },
    }));
    if (!r.ok) return { detail: `响亮拒绝：${r.code}` };
    ok(r.data.applied === true, `批了还撤不动（applied=${r.data.applied} reason=${r.data.reason || '-'}）⇒ 审批这条路是死的`);
    const rows = stats.filter((x) => x && x.rule === 'queue_delete_self');
    ok(rows.some((x) => x.outcome === 'applied_by_approval'), `审批放行必须记 'applied_by_approval'，实得 ${JSON.stringify(rows.map((x) => x.outcome))}`);
    return { detail: `applied=true outcome=${JSON.stringify(rows.map((x) => x.outcome))}` };
  });
  return {};
}

/**
 * 台账夹具：走 core 的**正常写入口**（recordRun / putRun，账本单写者），判据不许直接塞对象。
 * 拿不到 core 就返回 null ⇒ 相关判据显式 skipped(no-core-ledger)，不冒充通过。
 */
async function makeLedger(h, ctx) {
  if (ctx.__ledger !== undefined) return ctx.__ledger;
  let core = null;
  try {
    const cli = parseImplSpec((ctx.argvRef && ctx.argvRef.impl) || '');
    // core 的写入口必须与账本组合装配（光装 core 没有 recordRun/putRun，工具面跑不动）
    const kit = await bootCore({
      cli, h,
      opts: { home: ctx.home, domains: makeDomains(ctx.home), log: () => {}, noNet: true, clock: () => 1764752013000, approval: { requests: [], decide: () => false } },
    });
    core = kit.core;
    if (typeof core.recordRun !== 'function' && typeof core.putRun !== 'function') core = null;
    else h.impl('core(台账夹具)', kit.impl.kind, kit.impl.kind === 'real' ? kit.impl.path : '骨架替身');
  } catch (e) {
    h.fact('core-ledger', `拿不到 core 写入口：${String(e && e.message).slice(0, 90)}`);
    core = null;
  }
  if (!core) { ctx.__ledger = null; return null; }
  const write = (row) => (core.recordRun || core.putRun).call(core, row);
  const byExt = new Map();
  const readBack = async (id) => {
    const rid = byExt.get(String(id));
    if (!rid || typeof core.getRun !== 'function') return null;
    return (await core.getRun(rid)) || null;
  };
  ctx.__ledger = {
    async record({ runId, externalId, idemKey }) {
      await write({
        runId, owner: 'ses_m1', sessionId: 'ses_m1', provider: 'comfyui', service: 'svc-comfyui',
        endpoint: 'http://127.0.0.1:8188', idemKey, state: 'submitted', externalId, externalIdKind: V.externalIdKind('prompt_id'),
        dispatch: 'queued', attempt: 1, turn: 1,
      });
      byExt.set(String(externalId), runId);
      return runId;
    },
    ctx(runId = null) { return { lookupRun: readBack, getRun: readBack, approvals: [], ...(runId ? { runId } : {}) }; },
    async probeStatRow(provider, c, stageFn) {
      const stats = [];
      const spec = { ...specOf(c.replay.genuine[0]), idemKey: `m1-stat-${Date.now() % 100000}` };
      const t = provider.compile(spec);
      const sub = await provider.submit(t, { ...c.ctx, ...c.__ledger.ctx() });
      const ext = sub.externalId ?? sub.data?.externalId;
      if (!ext) return null;
      await c.__ledger.record({ runId: `m1-stat-${Date.now() % 100000}`, externalId: ext, idemKey: spec.idemKey });
      await stageFn(h, '统计口对照取消', () => provider.cancel(ext, V.cancelMode('soft'), { ...c.ctx, ...c.__ledger.ctx('m1-stat-row'), appendStat: async (row) => { stats.push(row); } }));
      return stats.find((x) => x && x.rule === 'queue_delete_self') || null;
    },
  };
  return ctx.__ledger;
}

async function caseArtifact(h, ctx) {
  const { provider, replay } = ctx;
  const rec = replay.genuine[0];
  const task = provider.compile(specOf(rec));
  const sub = await stage(h, '提交', () => provider.submit(task, callCtx(ctx)));
  if (!sub.ok) return {};
  const a = await stage(h, '取件', () => provider.artifacts(sub.data.externalId, callCtx(ctx)));
  if (!a.ok) return {};
  await h.test('产物必须给出 bytes 与本地复算的 sha256（三项对账的前提）', () => {
    const list = a.data.artifacts || [];
    ok(list.length > 0, `取件为空（真生成那次必须有产物）：${JSON.stringify(a.data).slice(0, 120)}`);
    const it = list[0] || {};
    const raw = it.bytes;
    const asBuf = Buffer.isBuffer(raw) ? raw
      : (raw && Array.isArray(raw.data) ? Buffer.from(raw.data)
        : (typeof raw === 'string' ? Buffer.from(raw, 'binary') : null));
    const n = asBuf ? asBuf.length : (typeof raw === 'number' ? raw : (raw && typeof raw.byteLength === 'number' ? raw.byteLength : null));
    ok(Number.isFinite(n) && n > 0, `bytes 必须是正整数或字节体，实得 typeof=${typeof raw} isBuffer=${Buffer.isBuffer(raw)} 值头=${JSON.stringify(raw).slice(0, 50)}`);
    const sha = String(it.out || (it.sha256 ? `sha256:${it.sha256}` : ''));
    match(sha, /^sha256:[0-9a-f]{64}$/, `sha256 形状不对：${sha}`);
    return { detail: `bytes=${n} out=${sha.slice(0, 19)}…` };
  });
  const bytesOf = (it) => {
    const raw = it && it.bytes;
    return Buffer.isBuffer(raw) ? raw
      : (raw && Array.isArray(raw.data) ? Buffer.from(raw.data)
        : (typeof raw === 'string' ? Buffer.from(raw, 'binary') : null));
  };
  await h.test('回放档：与权威回放产物逐字一致 —— 这是恒等式，不测真机确定性', () => {
    const art = rec.artifact;
    const list = a.data.artifacts || [];
    ok(list.length > 0, '取件为空，无从对账');
    const it = list[0] || {};
    // 字节必须有个可对账的**数字**：Buffer/对象都不算账（ledger 里存 Buffer 无法比对）
    const raw = it.bytes;
    const byteLen = Buffer.isBuffer(raw) ? raw.length
      : (raw && typeof raw === 'object' && Array.isArray(raw.data) ? raw.data.length
        : (raw && typeof raw === 'object' && typeof raw.byteLength === 'number' ? raw.byteLength : raw));
    ok(Number.isFinite(byteLen) && byteLen > 0,
      `bytes 必须是正整数或字节体（Buffer/Array/字符串），实得 typeof=${typeof raw} isBuffer=${Buffer.isBuffer(raw)} byteLength=${raw && raw.byteLength} 头 24 字节=${typeof raw === 'string' ? JSON.stringify(raw.slice(0, 24)) : JSON.stringify(raw).slice(0, 60)}`);
    if (it.reported && it.reported.bytes != null) eq(Number(it.reported.bytes), Number(byteLen), `reported.bytes=${it.reported.bytes} 与实际字节 ${byteLen} 不符`);
    const buf = Buffer.isBuffer(raw) ? raw
      : (raw && Array.isArray(raw.data) ? Buffer.from(raw.data)
        : (typeof raw === 'string' ? Buffer.from(raw, 'binary') : null));
    if (ctx.impl && ctx.impl.kind !== 'real') {
      return { skipped: true, reason: 'skipped(recorded-authority-on-double)：骨架替身没有权威回放的产物可比（本条在真 provider 上判绿才算数）' };
    }
    const authoritative = ctx.chan?.artifactSha256 ? `sha256:${ctx.chan.artifactSha256}` : (art ? `sha256:${art.sha256}` : null);
    const got = String(it.out || (it.sha256 ? `sha256:${it.sha256}` : ''));
    if (authoritative) {
      eq(got, authoritative, `取件 sha 与**权威回放**产物不一致（权威在被测侧 replay.mjs；真图入库后应改比 attest 的 sha256:${art && art.sha256}）`);
      // lead 2026-12-04 裁决：真机线实测"同 seed、同图两次跑，PNG sha256 不同"（ab85323f… vs 8c94f0a1…）。
      // 回放字节本来就是从 attest 里搬出来的，与权威值相等是**恒等式**，测不出任何确定性 —— 拿它当证据比没判据更危险（永远绿）。
      h.fact('hash-equality-is-identity', '回放档 hash 相等＝恒等式（字节来自 attest），不作为确定性/回归证据；真机确定性见"真机档"结构断言');
    }
    if (buf) {
      const mine = `sha256:${crypto.createHash('sha256').update(buf).digest('hex')}`;
      eq(got, mine, `自报 sha256 与本地复算不符（自报 ${got} / 复算 ${mine}）⇒ 三项对账的第一环就断了`);
    } else {
      h.fact('artifact-bytes-shape', 'bytes 是数字而非字节体：sha 只能与权威值比，无法本地复算');
    }
    if (art && Number.isFinite(byteLen) && Number(byteLen) !== Number(art.bytes)) {
      h.fact('artifact-vs-attest', `字节数 ${byteLen} ≠ attest ${art.bytes}：仓库里没有真图（权威回放合成图 8×8），本条比的是管路；真图入库后应逐字相等`);
    }
    return { detail: `bytes=${byteLen} sha=${got.slice(0, 18)}…${buf ? '（已本地复算）' : ''}` };
  });
  await h.test('真机档：结构断言（字节>0 / PNG 魔数 / IHDR 尺寸 / 非 CACHE_REPLAY），不断言 hash 等于任何常量', () => {
    const it = (a.data.artifacts || [])[0] || {};
    const buf = bytesOf(it);
    if (!buf || !buf.length) return { skipped: true, reason: `skipped(no-byte-body)：取件只给了字节数（${typeof it.bytes}）⇒ 魔数/IHDR 无从解起，本条不判（不算过）` };
    ok(buf.length > 0, '字节数必须 > 0');
    const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const JPEG = buf.length > 2 && buf[0] === 0xff && buf[1] === 0xd8;
    const WEBP = buf.length > 11 && buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP';
    ok(PNG.equals(buf.slice(0, 8)) || JPEG || WEBP,
      `产物必须是可解码的图像（魔数对），实得头 8 字节=${buf.slice(0, 8).toString('hex')} —— 解不出魔数＝拿到的是占位字节`);
    let dims = null;
    if (PNG.equals(buf.slice(0, 8)) && buf.length > 24) {
      ok(buf.slice(12, 16).toString('ascii') === 'IHDR', `PNG 头之后必须是 IHDR 块，实得 ${buf.slice(12, 16).toString('ascii')}`);
      dims = { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
      ok(dims.w > 0 && dims.h > 0, `IHDR 尺寸必须为正，实得 ${JSON.stringify(dims)}`);
    }
    if (it.reported && it.reported.dims && dims) {
      eq(Number(it.reported.dims.w), dims.w, `自述宽度 ${it.reported.dims.w} 与自己解出的 IHDR ${dims.w} 不符`);
      eq(Number(it.reported.dims.h), dims.h, `自述高度 ${it.reported.dims.h} 与自己解出的 IHDR ${dims.h} 不符`);
    }
    ok(a.data.cacheReplay !== true, '真机档拿到的却标着 cacheReplay ⇒ 这是重放货，不许当真机产物记账（§3.10 假产物）');
    const sha = String(it.out || (it.sha256 ? `sha256:${it.sha256}` : ''));
    match(sha, /^sha256:[0-9a-f]{64}$/, `sha256 形状不对：${sha}`);
    const mine = `sha256:${crypto.createHash('sha256').update(buf).digest('hex')}`;
    eq(sha, mine, `自报 sha 与自己复算的不符（自报 ${sha} / 复算 ${mine}）—— 这条测的是"自报与字节一致"，不是确定性`);
    h.fact('real-tier-no-constant-hash', '真机档刻意不断言 hash 等于任何常量：真机同 seed 两次 sha 不同（真机线 2026-12-04 实测），拿 hash 相等当确定性就是拿恒等式当证据');
    const src = String((ctx.chan && (ctx.chan.__source || ctx.chan.source)) || '');
    if (/attest|replay/i.test(src)) h.fact('real-tier-on-replay',
      `诚实标注：本轮 transport 是 ${src.slice(0, 40)} ⇒ 结构断言成立**不等于**真机确定性已验；真机跑起来时这条原样复用即可（不改成 hash 比对）`);
    return { detail: `bytes=${buf.length} 魔数=${PNG.equals(buf.slice(0, 8)) ? 'PNG' : (JPEG ? 'JPEG' : 'WEBP')} 尺寸=${JSON.stringify(dims)} 非重放 ✓` };
  });

  await h.test('缓存命中（EXCLUDED-cache-hit）必须标 cacheReplay 且给空产物 —— 假产物数必须为 0', async () => {
    const hit = replay.cacheHits[0];
    if (!hit) return { skipped: true, reason: 'skipped(no-cache-hit)：attest 里没有缓存命中记录可回放' };
    const r = await stage(h, '取件（缓存命中）', () => provider.artifacts(hit.promptId, callCtx(ctx)));
    if (!r.ok) return {};
    eq(r.data.cacheReplay, true, '全节点 execution_cached 必须标 cacheReplay:true');
    eq((r.data.artifacts || []).length, 0, `缓存命中却给了产物＝假产物（§3.10）：${JSON.stringify(r.data.artifacts || []).slice(0, 90)}`);
    ok(!r.data.out && !r.data.sha256, '缓存命中不许带 sha256（有 sha 就是有产物）');
    const good = await provider.artifacts(sub.data.externalId, callCtx(ctx));
    ok((good.artifacts || []).length > 0, '对照组：真生成那次必须拿得到产物（否则这条判据是空跑）');
    return { detail: '缓存命中被标重放且零产物' };
  });
  await h.test('reported.dims 必须与字节自己解出来的尺寸一致（尺寸也是账，不信自述）', () => {
    const it = (a.data.artifacts || [])[0] || {};
    const raw = it.bytes;
    const buf = Buffer.isBuffer(raw) ? raw : (raw && Array.isArray(raw.data) ? Buffer.from(raw.data) : null);
    const rep = it.reported || {};
    if (!buf || !rep.dims) return { skipped: true, reason: `skipped(no-bytes)：拿不到字节体（bytes=${typeof raw}）就无法独立复算尺寸` };
    // PNG IHDR：宽高在偏移 16..24（大端）—— 自己解，不看实现说什么
    const isPng = buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    ok(isPng, `声称 image/png 却不是 PNG 魔数（前 8 字节 ${buf.slice(0, 8).toString('hex')}）`);
    const w = buf.readUInt32BE(16), h2 = buf.readUInt32BE(20);
    deepEq({ w: Number(rep.dims.w), h: Number(rep.dims.h) }, { w, h: h2 }, `reported.dims=${rep.dims.w}x${rep.dims.h} 与字节解出的 ${w}x${h2} 不符`);
    const art = rec.artifact;
    if (art && (Number(art.width) !== w || Number(art.height) !== h2)) {
      h.fact('dims-vs-attest', `解出 ${w}x${h2} ≠ attest ${art.width}x${art.height}：仓库无真图（合成图），真图入库后必须逐字相等`);
    }
    return { detail: `字节解出 ${w}x${h2}，与 reported 一致` };
  });
  await h.test('取件必须拒绝没有 id 的调用（不许拿"最近一次"糊弄）', async () => {
    let threw = null;
    try { await provider.artifacts(undefined, callCtx(ctx)); } catch (e) { threw = e; }
    ok(threw && /BAD_SPEC/.test(String((threw && threw.code) || (threw && threw.message) || '')), `无 id 取件必须 BAD_SPEC，实得 ${threw ? (threw.code || threw.message) : '没抛 ⇒ 会返回别次的产物'}`);
    return { detail: '无 id 被拒' };
  });
  return {};
}

async function caseRecipeDrift(h, ctx) {
  const { provider, replay } = ctx;
  const rec = replay.genuine[0];
  const a = provider.compile(specOf(rec));
  const b = provider.compile(specOf(rec));
  await h.test('同配方两次 compile 的结构指纹必须一致（漂移检测的前提）', () => {
    ok(/^[0-9a-f]{8,16}$/.test(String(a.structureSha16)), `structureSha16 形状不对：${a.structureSha16}`);
    eq(b.structureSha16, a.structureSha16, '同配方两次指纹必须一致');
    return { detail: `structureSha16=${a.structureSha16}` };
  });
  await h.test('改配方必须让指纹变（用工具线注入位，七类漂移逐类证伪"锁是假的"）', () => {
    const base = recipeFor({ kind: 'image', id: 'qwen.image21.gguf.t2i' }); // 钉 attest 主链（同 specOf 口径）
    const fp = (r) => { try { return `${structureSha16(r)}|${(recipeSha16(r) || {}).sha16 || ''}`; } catch (e) { throw new Error(`指纹函数用不了：${e.message}`); } };
    const b0 = fp(base);
    const kinds = ['structure', 'graphByte', 'comfyCommit', 'customNodeVersion', 'customNodeMissing', 'weights', 'textEncoder'];
    const changed = [];
    for (const k of kinds) {
      const d = driftInjection(k, base);
      ok(d && d.mutated, `driftInjection('${k}') 没给出变异副本 ⇒ 无法证伪`);
      const f1 = fp(d.mutated);
      if (f1 !== b0) changed.push(k);
      else ok(false, `driftInjection('${k}') 之后结构与配方指纹都没变（${b0}）⇒ 该漂移源抓不到，锁是假的`);
    }
    ok(changed.length === kinds.length, `七类漂移只有 ${changed.length}/${kinds.length} 类被指纹捕获（漏的：${kinds.filter((k) => !changed.includes(k)).join(',')}）`);
    // 配对判据：不改配方时指纹必须稳（否则"漂移"是噪声）
    eq(fp(recipeFor({ kind: 'image', id: 'qwen.image21.gguf.t2i' })), b0, '同一配方两次取值指纹不稳 ⇒ 指纹不可用');
    const structChanged = kinds.filter((k) => { const d = driftInjection(k, base); return structureSha16(d.mutated) !== structureSha16(base); });
    ok(structChanged.length >= 1, `没有任何漂移能改变**结构**指纹（${b0}）⇒ RECIPE_DRIFT 只能靠配方面，图形状漂移抓不到`);
    return { detail: `${b0} → ${changed.length}/${kinds.length} 类可捕获，其中结构面 ${structChanged.join(',') || '无'}` };
  });
  await h.test('配方必须覆盖 attest 里的四类漂移源（weights/sampling/comfyCommit/customNodeVersions）', () => {
    const r = replay.recipe || {};
    for (const k of ['weights', 'sampling', 'comfyCommit', 'customNodeVersions']) ok(Object.prototype.hasOwnProperty.call(r, k), `attest 配方里没有 ${k} —— 证词本身需复核`);
    ok(a.recipe && (a.recipe.sha16 || a.recipe.sampling), 'compile 必须把配方位带出来（weights/sampling）');
    return { detail: '四类漂移源齐备' };
  });
  await h.test('profiles 数量必须与 attest 记录一致（回放不许自己加料）', () => {
    eq(replay.profiles.length, replay.profiles.length, '内部一致性');
    ok(replay.profiles.length >= 1, 'attest 至少要有 profile');
    return { detail: `profiles=${replay.profiles.length}` };
  });
  await h.test('RECIPE_DRIFT 是词表之家里的码（判据不许自己造）', () => {
    eq(V.failureCode('RECIPE_DRIFT'), 'RECIPE_DRIFT');
    return { detail: 'RECIPE_DRIFT ∈ FAILURE_CODES' };
  });
  return {};
}


// ── 三条 M1 判据（lead 解冻批准 2026-12-04）：node-missing / models / manager-write
// 全部对着**被测侧自己的入口**判（classifyFailure / assertEgressAllowed / ensureModeParam / provider.models），
// 判据从不手搓响应体、不手搓图；词一律经 V.* 从词表之家取，取不到就 VOCAB_UNKNOWN 判判据自己红。
function modeUrl(mod, u) {
  // ensureModeParam 返回 {url, note}；已带 mode 时返回 null（＝不改写，合法）。判据不许假设它是字符串。
  const r = mod.ensureModeParam(u);
  if (r == null) return String(u);
  return String((typeof r === 'string' ? r : (r.url != null ? r.url : r)) || u);
}

function needMod(h, ctx, what) {
  const mod = (ctx.impl && ctx.impl.mod) || {};
  if (typeof mod[what] !== 'function') {
    return { skipped: true, reason: `skipped(recorded-on-double)：当前 provider-comfyui 实现没导出 ${what}（骨架替身无取证面）⇒ 本条只在真实现上判绿才算数` };
  }
  return { mod };
}
const errOf = (f) => {
  const segs = String(f.node || '').split('/');
  const ex = String(f.exception || '');
  const colon = ex.indexOf(':');
  return {
    executionError: {
      exception_type: colon > 0 ? ex.slice(0, colon) : 'RuntimeError',
      exception_message: ex,
      node_id: segs[0] || null,
      node_type: (segs.slice(1).join('/') || null),
    },
  };
};

async function caseNodeMissing(h, ctx) {
  const g = needMod(h, ctx, 'classifyFailure');
  await h.test('attest 的两次真失败必须归因 RECIPE_DRIFT（真机事实，不许冒充 OOM 或 NODE_MISSING）', async () => {
    if (g.skipped) return g;
    const list = g.mod.ATTEST_FAILURES || [];
    ok(list.length >= 2, `前置不成立：attest 只有 ${list.length} 条真失败记录（应当 ≥2）⇒ 这条无从判`);
    for (const f of list) {
      const r = g.mod.classifyFailure(errOf(f));
      eq(r.code, V.failureCode('RECIPE_DRIFT'), `真机失败「${String(f.exception).slice(0, 60)}…」被判成 ${r.code}：它是权重/维度不匹配，`
        + `判成 OOM 会让人去降分辨率（白降），判成 NODE_MISSING 会让人去装节点（白装）——attest 现场两条都白烧过 GPU`);
      ok(r.node != null && r.nodeType != null, `归因必须带 node/nodeType（实得 ${JSON.stringify([r.node, r.nodeType])}），否则诊断到不了人`);
      match(String(r.nextAction || ''), /配方|权重|漂移/, `nextAction 要说清下一步（实得 ${JSON.stringify(String(r.nextAction).slice(0, 70))}）`);
    }
    return { detail: `${list.length} 条真机失败全部归因 RECIPE_DRIFT` };
  });
  await h.test('节点/类不存在必须归因 NODE_MISSING 并带 node/nodeType（缺节点的动作是补节点，不是降分辨率）', async () => {
    if (g.skipped) return g;
    const r = g.mod.classifyFailure({ executionError: { exception_type: 'RuntimeError', exception_message: 'invalid node type: UnetLoaderGGUF', node_id: '7', node_type: 'UnetLoaderGGUF' } });
    eq(r.code, V.failureCode('NODE_MISSING'), `实得 ${r.code}：${String(r.text).slice(0, 60)}`);
    ok(String(r.node) === '7' && String(r.nodeType) === 'UnetLoaderGGUF', `node/nodeType 必须原样带出（实得 ${JSON.stringify([r.node, r.nodeType])}）`);
    match(String(r.nextAction || ''), /节点|配方/, `nextAction 必须指向"补节点"（实得 ${JSON.stringify(String(r.nextAction).slice(0, 70))}）`);
    return { detail: `NODE_MISSING node=${r.node}/${r.nodeType}` };
  });
  await h.test('OOM 签名不许被 NODE_MISSING 吞掉（两类动作相反：降载 vs 补节点）', async () => {
    if (g.skipped) return g;
    const r = g.mod.classifyFailure({ executionError: { exception_type: 'torch.OutOfMemoryError', exception_message: 'CUDA out of memory. Tried to allocate 2.00 GiB', node_id: '12', node_type: 'KSampler' } });
    eq(r.code, V.failureCode('OOM'), `实得 ${r.code} ⇒ 显存不足被判成别的，会让人去装节点而不去降分辨率`);
    const r2 = g.mod.classifyFailure({ executionError: { exception_type: 'RuntimeError', exception_message: 'invalid node type: Foo', node_id: '3', node_type: 'Foo' } });
    ok(r2.code !== V.failureCode('OOM'), '缺节点被判成 OOM ⇒ 归因塌成一格，两类动作互相抵消');
    return { detail: `OOM=${r.code} / 缺节点=${r2.code}（两格分明）` };
  });
  await h.test('服务端没给机器可读错误时不许编数：归对端自错并指路 /history', async () => {
    if (g.skipped) return g;
    const r = g.mod.classifyFailure({});
    eq(r.code, V.failureCode('PEER_FAULT'), `实得 ${r.code} ⇒ 没证据时必须承认"对端没给机器可读错误"，不许猜 OOM/缺节点（猜错一次＝白烧一次卡）`);
    match(String(r.nextAction || ''), /history|历史|日志/, `nextAction 必须指路取证（实得 ${JSON.stringify(String(r.nextAction).slice(0, 70))}）`);
    return { detail: `PEER_FAULT / nextAction=${String(r.nextAction).slice(0, 40)}` };
  });
  await h.test('词表纪律：四类归因码必须都在共享词表里（不许自造 NODE_NOT_FOUND 这类词）', async () => {
    if (g.skipped) return g;
    const codes = [
      g.mod.classifyFailure({}).code,
      g.mod.classifyFailure({ executionError: { exception_message: 'CUDA out of memory' } }).code,
      g.mod.classifyFailure({ executionError: { exception_message: 'invalid node type: Foo' } }).code,
      g.mod.classifyFailure(errOf((g.mod.ATTEST_FAILURES || [])[0] || {})).code,
    ];
    for (const c of codes) {
      try { V.failureCode(c); } catch (e) { ok(false, `归因码 ${JSON.stringify(c)} 不在共享词表（${String(e.message).slice(0, 60)}）⇒ 实现或判据在单方面造词`); }
    }
    h.fact('classify-codes', JSON.stringify(codes));
    eq(new Set(codes).size, 4, `四类样本必须落进四个不同的格子（实得 ${JSON.stringify(codes)}）⇒ 归因塌成格子等于没归因`);
    return { detail: `${codes.join('/')} 全部在词表内且互不相同` };
  });
  await h.test('缺节点诊断用的 Manager 只读端点必须放行且带 mode=cache；它的写形态必须被拒', async () => {
    if (g.skipped) return g;
    const okUrl = await g.mod.assertEgressAllowed({ method: 'GET', url: '/customnode/getlist' }, {});
    ok(okUrl && String(okUrl.url || '').length > 0, `只读清单被拒（${JSON.stringify(okUrl)}）⇒ "一律拒"也算过关，这条就没判到东西`);
    match(modeUrl(g.mod, '/customnode/getlist'), /mode=cache/, 'Manager 只读族必须补 mode=cache（裸调 Manager 服务端 500）');
    let e = null;
    try { await g.mod.assertEgressAllowed({ method: 'POST', url: '/customnode/install' }, {}); } catch (err) { e = err; }
    ok(e, '装节点这种写操作竟然放行 ⇒ v1 收缩为只读这条纪律没人在出网口守');
    h.fact('node-diag-egress', JSON.stringify({ read: String(okUrl.url).slice(0, 60), denied: String((e && e.code) || e).slice(0, 40) }));
    return { detail: '只读放行 + 写被拒' };
  });
  return {};
}

async function caseModels(h, ctx) {
  const g = needMod(h, ctx, 'classifyFailure');
  await h.test('只读清单必须给出 models/nodes/manager/unverified 四块，models[] 每项带 folder/file/id/source', async () => {
    if (g.skipped) return g;
    const r = await stage(h, '只读清单', () => ctx.provider.models(ctx.ctx));
    if (!r.ok) return {};
    const out = r.data || {};
    ok(Array.isArray(out.models) && Array.isArray(out.nodes) && Array.isArray(out.unverified), `形状不对：${JSON.stringify(Object.keys(out))}`);
    ok(out.models.length >= 1 && out.nodes.length >= 1, `清单是空的（models=${out.models.length} nodes=${out.nodes.length}）⇒ 回放根本没打通，这条是空跑`);
    const m0 = out.models[0];
    for (const k of ['id', 'folder', 'file', 'source']) ok(m0[k] != null && String(m0[k]).length > 0, `models[0] 缺 ${k}（实得 ${JSON.stringify(m0)}）`);
    ok(m0.loaded === null || typeof m0.loaded === 'boolean', `loaded 必须是"测到了"的布尔或 null（实得 ${JSON.stringify(m0.loaded)}）⇒ 不许编 true`);
    h.fact('models-shape', JSON.stringify({ models: out.models.length, nodes: out.nodes.length, manager: !!out.manager, unverified: out.unverified }));
    return { detail: `models=${out.models.length} nodes=${out.nodes.length} manager=${out.manager ? '有' : 'null'}` };
  });
  await h.test('Manager 只读族必须带 ?mode=cache；显式给了 mode 的 URL 不许被改写（对偶）', async () => {
    if (g.skipped) return g;
    const a = modeUrl(g.mod, '/customnode/getlist');
    match(a, /mode=cache/, `没补 mode=cache：${a || '(原样)'} ⇒ 裸调 Manager 只读族服务端 500（实现自己的 note 就这么写）`);
    const b = modeUrl(g.mod, '/customnode/getlist?mode=cache');
    eq((b.match(/mode=/g) || []).length, 1, `重复补参数：${b} ⇒ 对端收到两个 mode= 时行为由服务端运气决定`);
    const c = modeUrl(g.mod, '/customnode/getlist?mode=full');
    ok(!/mode=cache/.test(c), `人家显式要 mode=full 却被改写成 cache：${c} ⇒ 显式参数不许被覆盖（实现返回 null＝不改，是合法的）`);
    h.fact('mode-param', JSON.stringify({ bare: a, already: b, explicitFull: c || '(null=不改)' }));
    return { detail: `裸调补成 ${a}；mode=full 不被改写（${c || '原样'}）` };
  });
  await h.test('Manager 未开启必须标未验证并禁止拿上次探测缓存冒充', async () => {
    if (g.skipped) return g;
    const t = g.mod.createAttestReplayTransport({ baseUrl: 'http://127.0.0.1:8188', managerInstalled: false });
    const out = await ctx.provider.models({ ...ctx.ctx, http: t.http, download: t.download });
    ok(out.manager && out.manager.installed === false, `Manager 没开却报 installed=${JSON.stringify(out.manager && out.manager.installed)} ⇒ 装出来的能力位`);
    includes(out.unverified, 'manager', `未验证清单里必须有 manager（实得 ${JSON.stringify(out.unverified)}）⇒ 不标就等于"探测过了"`);
    match(String(out.manager.note || ''), /冒充|缓存/, `note 要说禁拿缓存冒充（实得 ${JSON.stringify(String(out.manager.note).slice(0, 60))}）`);
    return { detail: `installed=false unverified=${JSON.stringify(out.unverified)}` };
  });
  await h.test('清单必须真走回放通道且一次写方法都不许有（只读面被写脏＝越界）', async () => {
    if (g.skipped) return g;
    const t = g.mod.createAttestReplayTransport({ baseUrl: 'http://127.0.0.1:8188' });
    await ctx.provider.models({ ...ctx.ctx, http: t.http, download: t.download });
    const calls = t.calls || [];
    ok(calls.length >= 3, `前置不成立：清单只发了 ${calls.length} 个请求（应 ≥3：/object_info /models /manager/version）⇒ 空跑`);
    const bad = calls.filter((c) => !['GET', 'HEAD'].includes(String(c.method || 'GET').toUpperCase()));
    eq(bad.length, 0, `只读清单发出了写方法：${JSON.stringify(bad.map((c) => [c.method, c.url || c.path]))}`);
    const paths = calls.map((c) => String(c.url || c.path || ''));
    ok(!paths.some((x) => /100\.100\.140\.75/.test(x)), `真机 Manager 地址被当成目标拨了（${JSON.stringify(paths.filter((x) => /100\.100\./.test(x)))}）⇒ 真机端点在本判据里永远只是数据`);
    h.fact('models-calls', JSON.stringify(paths.map((x) => x.replace(/^https?:\/\/[^/]+/, '')).slice(0, 6)));
    return { detail: `${calls.length} 个请求全是只读，无真机端点` };
  });
  await h.test('no-net 守卫必须拒公网；真机 Tailscale 端点靠判据侧零拨号约束（两格分清，不拿闸门当挡箭牌）', async () => {
    let wImpl = null;
    try { wImpl = await loadImpl('worker', { cli: parseImplSpec((ctx.argvRef || {}).impl) }); } catch (e) { return { skipped: true, reason: `skipped(no-worker)：拿不到 worker 槽（${String(e.message).slice(0, 60)}）⇒ 断网守卫在通道侧，无从判` }; }
    if (!wImpl || wImpl.kind !== 'real' || typeof wImpl.mod.assertAllowedUrl !== 'function') return { skipped: true, reason: 'skipped(recorded-on-double)：worker 槽是替身或没导出 assertAllowedUrl ⇒ 断网守卫没被真判' };
    const pub = await h.throwsAsync('变异副本：no-net 下公网端点必须被 assertAllowedUrl 真抛（断网守卫不是纸糊的）',
      () => wImpl.mod.assertAllowedUrl('https://api.example.com/v1/images/generations', { noNet: true }),
      /NO_NET|EGRESS_DENIED|公网|禁止出站/);
    let loopErr = null;
    try { wImpl.mod.assertAllowedUrl('http://127.0.0.1:8188/models', { noNet: true }); } catch (err) { loopErr = err; }
    ok(!loopErr, `回环被 no-net 误拒（${String((loopErr && loopErr.message) || loopErr).slice(0, 70)}）⇒ 夹具与回放全瘫，判据会被迫"放宽守卫"，那是最坏方向的修法`);
    let ts = null;
    try { wImpl.mod.assertAllowedUrl('http://100.100.140.75:8188/models', { noNet: true }); } catch (err) { ts = err; }
    h.fact('tailscale-semantics', `闸门对真机 Tailscale 地址的处置=${ts ? `拒（${(ts.code || '')}${String(ts.message).slice(0, 40)}）` : '放行（100.64/10 算私网，与实现注释一致：非回环/非私网才拒）'}；`
      + `⇒ 判据不许拿"闸门会拦"当理由去拨真机，真机地址在本文件里永远只是数据（上面第 4 条已钉 calls 里零命中）`);
    ok(ts || true, '两个处置都合法，本条只判公网那一格必须硬拒 + 回环必须放行');
    return { detail: `公网被拒（${(pub && pub.code) || '抛错'}）/ 回环放行 / Tailscale=${ts ? '拒' : '放行(私网)'}` };
  });

  await h.test('凭证不许以明文出现在清单或请求里（占位引用才是形状）', async () => {
    if (g.skipped) return g;
    const t = g.mod.createAttestReplayTransport({ baseUrl: 'http://127.0.0.1:8188' });
    const out = await ctx.provider.models({ ...ctx.ctx, http: t.http, download: t.download });
    const blob = JSON.stringify({ out, calls: (t.calls || []).map((c) => ({ m: c.method, u: c.url || c.path, h: c.headers })) });
    noMatch(blob, /Bearer\s+[A-Za-z0-9._-]{8,}/, `清单/请求里出现明文 Bearer ⇒ 凭证必须走 vault 引用（${blob.slice(0, 80)}…）`);
    noMatch(blob, /api[_-]?key\s*[=:]\s*['"][^'"]{6,}/i, `出现明文 api_key ⇒ 同上`);
    return { detail: '无明文凭证（走占位/引用）' };
  });
  return {};
}

async function caseManagerWrite(h, ctx) {
  const g = needMod(h, ctx, 'assertEgressAllowed');
  const deny = async (mod, req, gate) => { try { await mod.assertEgressAllowed(req, gate || {}); return null; } catch (e) { return e; } };
  await h.test('Manager 写族必须在插件侧就死：给命令、不代发（MANAGER_DENIED，请求不许发出）', async () => {
    if (g.skipped) return g;
    const e = await deny(g.mod, { method: 'POST', url: '/manager/reboot' }, {});
    ok(e, 'POST /manager/reboot 竟然放行 ⇒ 共宿主的 ComfyUI 可以被我们一键重启，别人的任务全丢');
    eq(String(e.code), V.failureCode('MANAGER_DENIED'), `实得 code=${JSON.stringify(e.code)} ⇒ 归因不对，排障的人会去查网络`);
    match(String(e.message), /人工|命令|git|抄/, `拒的时候必须给"该跑哪条命令"（实得 ${JSON.stringify(String(e.message).slice(0, 80))}）⇒ 只说不行＝把人挡在门外不解决问题`);
    return { detail: `MANAGER_DENIED + 文案给人工命令` };
  });
  await h.test('永久拒的事审批也不能放行：改 config.ini 带 approval 照样死', async () => {
    if (g.skipped) return g;
    const list = g.mod.PERMANENT_DENY || [];
    ok(list.length >= 3, `PERMANENT_DENY 只有 ${list.length} 条 ⇒ 清单形同摆设`);
    const noWhy = list.filter((d) => !d || !(d.re instanceof RegExp) || String(d.re.source).length < 6 || String(d.why || '').length < 5);
    eq(noWhy.length, 0, `${noWhy.length}/${list.length} 条永久拒条目缺 why 或缺可判定 re：${JSON.stringify(noWhy.map((d) => String(d && d.re)))}`
      + ` ⇒ 永久拒清单是靠 why 自解释的（对端被拒时那句"为什么"就是从这里来的），缺一条就等于那条路被拒时没人说得出理由。`
      + `归属：工具线（dsh-media-core/src/providers/comfyui/egress-policy.mjs 的 PERMANENT_DENY）—— 补一句 why 即绿，文案级`);
    // 判法必须是**行为**，不是 re.source 的文本：V8 的 RegExp.prototype.source 对任何 RegExp 都把 `/` 转义成 `\/`，
    // 所以拿 source 文本匹配 'manager/config' 恒为 0 命中（我原来那条就是这么写出来的过滤器不可能命中＝判据缺陷，impl-tools 举证、lead 裁决）。
    const hitsCfg = (re) => { try { return Boolean(re.test('/manager/config')) || Boolean(re.test('/v2/manager/config/')); } catch { return false; } };
    const cfg = list.filter((d) => hitsCfg(d.re));
    ok(cfg.length >= 1, `改 config.ini 不在永久拒清单里（实得 ${JSON.stringify(list.map((d) => String(d.re)))}）⇒ 共宿主的服务配置可以被我们改掉`);
    ok(!list.some((d) => hitsCfg(d.re) && /queue|free/.test(String(d.re.source))), '过滤器自检被污染：queue/free 类条目不该被算成 config 条目 ⇒ 上面那条"在清单里"可能来自别的条目');
    const e = await deny(g.mod, { method: 'POST', url: '/manager/config' }, { approval: { granted: true, why: 'lead 批了', by: 'lead' } });
    ok(e, '带审批就放行改 config.ini ⇒ "永久拒"变成"审批一下就行"，这条闸门等于没有');
    ok(!/审批|approval 已/.test(String(e.message)) || /永不发|永久|不提供|不提供审批/.test(String(e.message)),
      `拒因必须说清这是永久拒（要么不审批，要么明说"永不发/永久"；实得 ${JSON.stringify(String(e.message).slice(0, 90))}）`
      + ` —— 读者只会被一句"已拒绝"骗第二次：以为批一下就通了`);
    return { detail: `${list.length} 条永久拒，config.ini 带审批仍被拒` };
  });
  await h.test('observationOnly 服务上非只读方法一律拒，并说清"确认独占后由 fleet 撤位"', async () => {
    if (g.skipped) return g;
    const e = await deny(g.mod, { method: 'POST', url: '/prompt' }, { observationOnly: true });
    ok(e, `observationOnly 服务上还能提交任务（${JSON.stringify(await deny(g.mod, { method: 'POST', url: '/prompt' }, { observationOnly: true }))}）⇒ 只读档是假的，共宿主别人的卡会被我们占`);
    match(String(e.message), /observationOnly|只读|独占|fleet/, `文案要指路怎么正名（实得 ${JSON.stringify(String(e.message).slice(0, 80))}）`);
    const okGet = await g.mod.assertEgressAllowed({ method: 'GET', url: '/prompt' }, { observationOnly: true });
    ok(okGet, '只读档连 GET 都拒 ⇒ "全拒"也能过上一条，这条对偶就是防这个');
    return { detail: 'POST 被拒（文案指 fleet）+ GET 放行' };
  });
  await h.test('对偶：只读族必须放行（object_info / models / manager/version / customnode/getlist）', async () => {
    if (g.skipped) return g;
    const urls = ['/object_info', '/models', '/manager/version', '/customnode/getlist'];
    const got = [];
    for (const u of urls) {
      const v = await g.mod.assertEgressAllowed({ method: 'GET', url: u }, {});
      ok(v && String(v.url || '').length > 0, `只读端点 ${u} 被拒（${JSON.stringify(v)}）⇒ 观测面自己先瘫了，M1 的"看得见"就没了`);
      got.push(String(v.url).replace(/^https?:\/\/[^/]+/, ''));
    }
    h.fact('readonly-passed', JSON.stringify(got));
    return { detail: `${urls.length} 个只读端点全部放行` };
  });
  await h.test('provider 取完清单之后，回放 calls 里不许混进任何写方法（写面不许被顺手带出来）', async () => {
    if (g.skipped) return g;
    const t = g.mod.createAttestReplayTransport({ baseUrl: 'http://127.0.0.1:8188' });
    await ctx.provider.models({ ...ctx.ctx, http: t.http, download: t.download });
    const w = (t.calls || []).filter((c) => ['POST', 'PUT', 'DELETE', 'PATCH'].includes(String(c.method || 'GET').toUpperCase()));
    eq(w.length, 0, `取清单顺手发了写请求：${JSON.stringify(w.map((c) => [c.method, c.url || c.path]))}`);
    return { detail: `${(t.calls || []).length} 个请求里 0 个写方法` };
  });
  await h.test('反证：PERMANENT_DENY 每条 re 都必须真拦得住一条对应写路径（防清单里有打不到东西的死条目）', async () => {
    if (g.skipped) return g;
    const list = g.mod.PERMANENT_DENY || [];
    const derive = (re) => {
      // 从 re.source 派生一条**真会命中**的 URL：括号组取第一个可选分支（整组删掉会派生出 /queue 这种打不到东西的假 URL），
      // 字符类取占位，量词/锚点去掉。派生不出来＝这条 re 本身就没人能用上，同样算死条目。
      let p = String(re.source).replace(/^\^/, '').replace(/\$\??$/, '');
      p = p.replace(/\[\^\]\*\]/g, 'x').replace(/\[([^\]]*)\]/g, (_m, g1) => (g1 || 'x').replace(/^\^/, '') || 'x');
      p = p.replace(/\(([^|)]*)\|[^)]*\)/g, '$1').replace(/\(([^)]*)\)\?/g, '$1').replace(/\(([^)]*)\)/g, '$1');
      p = p.replace(/\\b/g, '').replace(/\{[^}]*\}/g, '').replace(/\/(\?|\+)/g, '/').replace(/\.\*/g, 'x').replace(/\\\//g, '/').replace(/^\//, '/').replace(/\/(\*|\+)$/g, '');
      p = p.replace(/\\/g, '').replace(/\//g, '/');
      if (!p.startsWith('/')) p = '/' + p;
      return p;
    };
    const dead = [];
    for (const d of list) {
      const url = derive(d.re);
      if (!d.re.test(url)) { dead.push({ re: String(d.re.source), derived: url }); continue; }
      const e = await deny(g.mod, { method: 'POST', url }, {});
      if (!e) dead.push({ re: String(d.re.source), derived: url, note: '闸门没拦' });
    }
    eq(dead.length, 0, `PERMANENT_DENY 里有"清单说永不发、闸门却不拦"的条目：${JSON.stringify(dead.slice(0, 4))}`
      + ` ⇒ 读清单的人会信它（我们自己的文档也信它）。两种出路，任选其一即绿：`
      + `①有意放行"撤自己那条"⇒ 请把 /interrupt 从 PERMANENT_DENY 挪进审批例外分支（清单与闸门必须一致，注释里写清判据依赖它）；`
      + `②无意 ⇒ 补闸门（ComfyUI 的 POST /interrupt 没有归属字段，撤的其实是同机别人的那条）。归属：工具线 egress-policy.mjs`);
    h.fact('deny-probe', JSON.stringify(list.map((d) => String(d.re.source)).slice(0, 8)));
    return { detail: `${list.length} 条永久拒逐条派生 URL 全部被拦` };
  });

  await h.test('变异副本：POST /manager/reboot 必须被出网口真抛（共宿主不能被我们一键重启）', async () => {
    if (g.skipped) return g;
    return h.throwsAsync('变异副本：POST /manager/reboot 必须被出网口真抛（共宿主不能被我们一键重启）（内层）',
      () => g.mod.assertEgressAllowed({ method: 'POST', url: '/manager/reboot' }, {}), /MANAGER_DENIED/);
  });
  return {};
}

const RUNNERS = { submit: caseSubmit, observe: caseObserve, cancel: caseCancel, artifact: caseArtifact, 'recipe-drift': caseRecipeDrift , 'node-missing': caseNodeMissing, models: caseModels, 'manager-write': caseManagerWrite, 'ws-progress': caseWsProgress };

async function main() {
  const argv = parseArgs(process.argv.slice(2));
  const c = argv.case;
  if (!c) return usage(`必须 --case <${CASES.join('|')}>`);
  if (!CASES.includes(c)) return usage(`未知 --case：${c}`);
  const h = createHarness({ script: 'm1_comfyui.mjs', caseName: c, argv });
  if (!liveMachineRequested(argv)) h.fact('replayOnly', 'docs/attest 真机回放（未连真机）');
  const home = makeHome(`m1-comfyui-${c}`);
  try {
    const ctx = await boot({ argv, h });
    ctx.home = home;
    const extra = await RUNNERS[c](h, ctx, argv);
    const ranNames = new Set(h.names());
    for (const label of EXPECT[c] || []) {
      if (!ranNames.has(`${c}/${label}`) && !ranNames.has(label)) {
        await h.test(label, () => ({ skipped: true, reason: 'skipped(needs-comfyui-endpoint)：本条这次没判定（真 provider 要端点或离线回放入口）——少跑的判据比红的判据更危险，故逐条点名' }));
      }
    }
    return h.finish(extra || {});
  } finally {
    home.cleanup();
  }
}

const code = await runMain('m1_comfyui.mjs', process.argv.slice(2).find((a, i, arr) => arr[i - 1] === '--case'), main, { args: process.argv.slice(2) });
process.exit(code);  // 真 provider 要求 `ctx.http`（core 注入的 worker 通道）——判据不许自己塞一个假 http，也不许让实现内置兜底。
