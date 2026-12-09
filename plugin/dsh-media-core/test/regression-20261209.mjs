// 回归判据 2026-12-09 —— 锁死本轮修复，杜绝静默回归。
// 跑法：node test/regression-20261209.mjs（纯 node:assert，无第三方依赖）
// 覆盖：① assertNoSubstitution 注册表键/内部名双认 ② isLoopbackUrl 本地免票判定
//       ③ video-gen compile 权重身份未定 ⇒ 提交前响亮拒（不再静默 null 血缘白烧 GPU）
//       ⑤ h3 i2v 解析修复（2026-12-09）：带 refAssets 未显式给 recipeId ⇒ 按引擎确定选 i2v 配方
//         （h3=i2v 不再被 found[0]=t2v 截胡后拿旧提示拒掉）；显式 recipeId/engine 优先级不变；
//         t2v 默认路径不受影响。
//       ⑥ composition.promptExpansion 审计位（2026-12-09 补）：归一收三字段、形状不合响亮拒。
//       ⑦ model 自动补位（2026-12-09 补，stub deps 无需 GPU）：未显式给 model ⇒ 能力标签对
//         media_models 唯一登记注入 modelSelection；0 条/多条 ⇒ 不补留给 compile 响亮拒。
// 活体集成验证（2026-12-09 08:30 实跑，非本文件覆盖）：mr-lvet3b 带 ref 未给 recipeId ⇒
//   自动解析 minimax.h3.fl2va.i2v、succeeded、5.167s、血缘带 h3 modelSha（判据见 docs §8）。
import assert from 'node:assert/strict';

const ROOT = new URL('../', import.meta.url).pathname;
const { assertNoSubstitution, isLoopbackUrl } = await import(ROOT + 'src/tools/guard.mjs');
const { createVideoProvider } = await import(ROOT + 'src/providers/video-gen/provider.mjs');

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log('  ok  ', name); }
  catch (e) { fail++; console.error('  FAIL', name, '\n       ', String(e.message).split('\n')[0]); }
};
const sha64 = (c) => 'sha256:' + c.repeat(64);
const LTX = 'ltx-2.5-22b-distilled-nvfp4';
const H3 = 'minimax-h3-fl2va-int8';
const CTX = { sessionId: 'ses_test', runId: 'mr_test', jobId: 'mr_test' };

console.log('[1] assertNoSubstitution：注册表键（video-gen）与内部名（video）是同一身份');
const task = { kind: 'video', provider: 'video', recipe: { sha16: 'abc123' } };
t('providerName=video-gen + 内部名=video ⇒ 放行（修复前此处必吃"后端偷换"）', () => {
  assertNoSubstitution({ spec: { kind: 'video' }, task, capability: {}, providerName: 'video-gen', providerInternalName: 'video', expectedRecipe: 'abc123' });
});
t('providerName=video（旧写法）⇒ 仍放行', () => {
  assertNoSubstitution({ spec: { kind: 'video' }, task, capability: {}, providerName: 'video', expectedRecipe: 'abc123' });
});
t('真偷换（provider=evil）⇒ 拒', () => {
  assert.throws(() => assertNoSubstitution({ spec: { kind: 'video' }, task: { ...task, provider: 'evil' }, capability: {}, providerName: 'video-gen', providerInternalName: 'video' }), /BAD_SPEC/);
});
t('kind 漂移 ⇒ 拒', () => {
  assert.throws(() => assertNoSubstitution({ spec: { kind: 'video' }, task: { ...task, kind: 'image' }, capability: {}, providerName: 'video-gen' }), /BAD_SPEC/);
});
t('recipe sha16 漂移 ⇒ RECIPE_DRIFT', () => {
  assert.throws(() => assertNoSubstitution({ spec: { kind: 'video' }, task, capability: {}, providerName: 'video-gen', providerInternalName: 'video', expectedRecipe: 'deadbeef' }), /DRIFT/);
});

console.log('[2] isLoopbackUrl：本地免票判定（2026-12-09 用户裁决「本地全部免票」）');
t('http://127.0.0.1:8188 ⇒ true', () => assert.equal(isLoopbackUrl('http://127.0.0.1:8188'), true));
t('http://localhost:8188 ⇒ true', () => assert.equal(isLoopbackUrl('http://localhost:8188'), true));
t('https://api.example.com ⇒ false', () => assert.equal(isLoopbackUrl('https://api.example.com'), false));
t('空/畸形/undefined ⇒ false（fail-closed 不豁免）', () => {
  assert.equal(isLoopbackUrl(''), false);
  assert.equal(isLoopbackUrl(undefined), false);
  assert.equal(isLoopbackUrl('not a url'), false);
});

console.log('[3] video-gen compile：权重身份未定 ⇒ 提交前响亮拒（修复前静默 null ⇒ 白烧 GPU 再拒落）');
t('ltx 配方 + 登记名 h3 + 未给 model ⇒ BAD_SPEC「权重身份未定」', () => {
  const p = createVideoProvider({ model: H3, modelSha: sha64('c'), service: 'video' });
  assert.throws(
    () => p.compile({ kind: 'video', prompt: 'x', providerParams: { recipeId: 'ltx25.distilled.nvfp4.t2v' } }, CTX),
    /权重身份未定/,
  );
});
t('ltx 配方 + ctx.modelSelection 显式给定 ⇒ 通过且血缘带 sha', () => {
  const p = createVideoProvider({ model: H3, modelSha: sha64('c'), service: 'video' });
  const out = p.compile(
    { kind: 'video', prompt: 'x', providerParams: { recipeId: 'ltx25.distilled.nvfp4.t2v' } },
    { ...CTX, modelSelection: { model: LTX, modelSha: sha64('b') } },
  );
  assert.equal(out?.recipe?.id, 'ltx25.distilled.nvfp4.t2v');
  assert.equal(out?.lineage?.modelSha ?? out?.modelSha, sha64('b'), '血缘必须带选定模型的 sha');
});
t('h3 配方 + 登记名 h3 ⇒ 通过（登记名恰为引擎标签，旧路径不受影响）', () => {
  const p = createVideoProvider({ model: H3, modelSha: sha64('c'), service: 'video' });
  const out = p.compile({ kind: 'video', prompt: 'x', providerParams: { recipeId: 'minimax.h3.fl2va.t2v' } }, CTX);
  assert.ok(out, 'h3 路径必须照常工作');
});

console.log('[4] prefs store：会话级优先 / 全局兜底 / 合并语义 / 表缺席明说跳过');
{
  const m = new Map();
  const fakeTable = { get: async (k) => (m.has(k) ? m.get(k) : null), put: async (k, v) => { m.set(k, v); } };
  const { createPrefsStore } = await import(ROOT + 'src/core/prefs.mjs');
  const store = createPrefsStore({ table: fakeTable, log: () => {} });
  const mk = (key, kind, extra) => fakeTable.put(key, { kind: 'gen-prefs', key, genKind: kind, ...extra });
  await mk('prefs:global:video', 'video', { provider: 'video-gen', model: 'm-global', providerParams: { recipeId: 'r-global' } });
  await mk('prefs:ses:ses_A:video', 'video', { provider: 'video-gen', model: 'm-ses' });
  const a = await store.resolve({ sessionId: 'ses_A', kind: 'video' });
  const b = await store.resolve({ sessionId: 'ses_B', kind: 'video' });
  const c = await store.resolve({ sessionId: null, kind: 'video' });
  t('会话级优先（ses_A 见自己的行）', () => assert.equal(a.model, 'm-ses'));
  t('未知会话兜底全局', () => assert.equal(b.model, 'm-global'));
  t('无会话＝全局键', () => { assert.equal(c.model, 'm-global'); assert.equal(c.source, 'global'); });
  await store.remember({ sessionId: 'ses_B', kind: 'video', provider: 'video-gen', model: 'm-new' });
  const d = await store.resolve({ sessionId: 'ses_B', kind: 'video' });
  const cAfter = await store.resolve({ sessionId: null, kind: 'video' });
  t('回写落会话键、不串全局桶', () => { assert.equal(d.model, 'm-new'); assert.equal(cAfter.model, 'm-global'); });
  await store.remember({ sessionId: 'ses_A', kind: 'video', model: null, provider: null });
  const e = await store.resolve({ sessionId: 'ses_A', kind: 'video' });
  t('null 字段不覆盖旧值（合并语义）', () => assert.equal(e.model, 'm-ses'));
  const noStore = createPrefsStore({ table: null, log: () => {} });
  const f = await noStore.resolve({ sessionId: null, kind: 'video' });
  const g = await noStore.remember({ kind: 'video', provider: 'x' });
  t('表缺席 ⇒ resolve null / remember false（明说跳过，不抛不拦）', () => { assert.equal(f, null); assert.equal(g, false); });
}

console.log('[5] h3 i2v 解析（2026-12-09 修复）：refAssets 定模式，显式 recipeId/engine 优先级不变');
{
  const p = createVideoProvider({ model: H3, modelSha: sha64('c'), service: 'video' });
  const REF = [{ assetId: 'sha256:6b4a1d9740c2b6fcbb09bc6ed3ad565d4a295a6b7ae9849f6c01e73e055db940', role: 'img2img' }];
  t('带 ref + 默认引擎 h3（无 recipeId）⇒ 解析到 h3 i2v 配方且图带 first_frame 条件化', () => {
    const out = p.compile({ kind: 'video', prompt: 'x', refAssets: REF }, CTX);
    assert.equal(out.recipe.id, 'minimax.h3.fl2va.i2v', '应解析到 h3 i2v 配方（m6 attest 在位）');
    assert.equal(out.mode, 'i2v');
    assert.equal(out.refImageName, 'dsh_i2v_ses_test_mr_test.png', 'ref 上传名应确定性派生自 ctx');
    const g = out.body.prompt;
    assert.equal(g['IMG'].class_type, 'LoadImage', 'i2v 图应含 LoadImage 首帧节点');
    assert.equal(g['IMG'].inputs.image, 'dsh_i2v_ses_test_mr_test.png', 'LoadImage.image 应被覆成上传名');
    assert.deepEqual(g['6'].inputs.first_frame, ['IMG', 0], 'MiniMaxH3ImageToVideo.first_frame 应连到 LoadImage');
  });
  t('带 ref + engine=ltx ⇒ ltx i2v 配方（不静默留 h3）', () => {
    const out = p.compile(
      { kind: 'video', prompt: 'x', refAssets: REF, providerParams: { engine: 'ltx' } },
      { ...CTX, modelSelection: { model: LTX, modelSha: sha64('b') } },
    );
    assert.equal(out.recipe.id, 'ltx25.distilled.nvfp4.i2v');
    assert.equal(out.mode, 'i2v');
  });
  t('带 ref + 显式 recipeId=h3 t2v ⇒ 仍拒且提示动态枚举两条 i2v 配方', () => {
    assert.throws(
      () => p.compile({ kind: 'video', prompt: 'x', refAssets: REF, providerParams: { recipeId: 'minimax.h3.fl2va.t2v' } }, CTX),
      (e) => /BAD_SPEC/.test(e.message) && e.message.includes('minimax.h3.fl2va.i2v') && e.message.includes('ltx25.distilled.nvfp4.i2v'),
    );
  });
  t('显式 recipeId=h3 i2v + 无 ref ⇒ 拒（不静默降档成 t2v）', () => {
    assert.throws(
      () => p.compile({ kind: 'video', prompt: 'x', providerParams: { recipeId: 'minimax.h3.fl2va.i2v' } }, CTX),
      /refAssets 为空/,
    );
  });
  t('无 ref + 默认 ⇒ t2v 默认路径不受影响', () => {
    const out = p.compile({ kind: 'video', prompt: 'x' }, CTX);
    assert.equal(out.recipe.id, 'minimax.h3.fl2va.t2v');
    assert.equal(out.mode, 't2v');
  });
}

console.log('[6] composition.promptExpansion 审计位（2026-12-09 补 schema）：归一收三字段，形状不合响亮拒');
{
  const { normalizeSpec, COMPOSITION_KEYS, PROMPT_EXPANSION_KEYS } = await import(ROOT + 'src/tools/schema.mjs');
  const ok = normalizeSpec({ kind: 'video', prompt: 'x', composition: { promptExpansion: { original: 'o', guide: 'g', style: 'prose' } } });
  t('promptExpansion {original,guide,style} ⇒ 原样保留进归一结果', () => {
    assert.deepEqual(ok.composition.promptExpansion, { original: 'o', guide: 'g', style: 'prose' });
  });
  t('COMPOSITION_KEYS 含 promptExpansion、PROMPT_EXPANSION_KEYS 三字段', () => {
    assert.ok(COMPOSITION_KEYS.includes('promptExpansion'));
    assert.deepEqual([...PROMPT_EXPANSION_KEYS].sort(), ['guide', 'original', 'style']);
  });
  t('promptExpansion 内未知键 ⇒ BAD_SPEC（不静默丢）', () => {
    assert.throws(() => normalizeSpec({ kind: 'video', prompt: 'x', composition: { promptExpansion: { original: 'o', bogus: 1 } } }), /BAD_SPEC/);
  });
  t('style 不在风格词表（tags/prose/structured/prose-plain/none）⇒ BAD_SPEC', () => {
    assert.throws(() => normalizeSpec({ kind: 'video', prompt: 'x', composition: { promptExpansion: { style: 'haiku' } } }), /BAD_SPEC/);
  });
  t('promptExpansion 非对象 ⇒ BAD_SPEC', () => {
    assert.throws(() => normalizeSpec({ kind: 'video', prompt: 'x', composition: { promptExpansion: 'prose' } }), /BAD_SPEC/);
  });
  t('三字段全可选（空对象 ⇒ 不抛、落空位）', () => {
    const o = normalizeSpec({ kind: 'video', prompt: 'x', composition: { promptExpansion: {} } });
    assert.deepEqual(o.composition.promptExpansion, {});
  });
}

console.log('[7] model 自动补位（2026-12-09 补，stub deps 零 GPU）：能力标签对 media_models 唯一登记；0/多条不补');
{
  const { createToolSurface } = await import(ROOT + 'src/tools/index.mjs');
  const shaH3 = sha64('e');
  const mkDeps = (modelRows) => {
    const captured = {};
    const logs = [];
    const cap = { kind: 'video', model: H3, service: 'video', modes: ['t2v'], maxVariants: 1, watch: 'poll', recipes: ['minimax.h3.fl2va.t2v'] };
    const stub = {
      provider: { name: 'video' },
      capabilities: () => [cap],
      compile: (s, ctx) => { captured.ctx = ctx; throw Object.assign(new Error('SENTINEL_COMPILE'), { code: 'BAD_SPEC' }); },
      submit: async () => ({ dispatch: 'queued', externalId: 'stub-ext' }),
      poll: async () => ({ state: 'succeeded' }),
      artifacts: async () => [],
    };
    const deps = {
      providers: new Map([['video-gen', stub]]),
      registeredKinds: ['video'],
      tables: {
        runs: { entries: async () => [] },
        manifests: { get: async () => null },
        models: { entries: async () => modelRows.map((m, i) => [`row${i}`, m]) },
        services: { get: async (k) => (k === 'video-gen' ? { endpoint: 'http://127.0.0.1:8188' } : null) },
      },
      exemptLocal: true,
      admissionGate: async () => ({ grant: null }),
      makeProviderCtx: () => ({ sessionId: 'ses_test', runId: 'mr_t7', jobId: 'mr_t7' }),
      log: (lvl, txt) => logs.push(String(txt)),
    };
    return { surface: createToolSurface(deps), captured, logs };
  };
  // [7] 的判据是异步的（generate 是 async）⇒ 用 await 版包装，t() 同步包不住 Promise。
  const tA = async (name, fn) => {
    try { await fn(); pass++; console.log('  ok  ', name); }
    catch (e) { fail++; console.error('  FAIL', name, '\n       ', String(e.message).split('\n')[0]); }
  };
  // createToolSurface 的对外面是 {tools, hostMethods, callHost, …}；generate 在 hostMethods 里。
  const gen = (d) => d.surface.hostMethods().generate({ spec: { kind: 'video', prompt: 'x' }, sessionId: 'ses_test' }, { sessionId: 'ses_test', caller: 'regression' });
  await tA('未显式 model + 唯一登记 ⇒ ctx.modelSelection 注入 + 日志明说自动补位', async () => {
    const d = mkDeps([{ model: H3, sha256: shaH3 }]);
    await assert.rejects(() => gen(d), /SENTINEL_COMPILE/); // 走到 compile 即证明过了模型对账段
    assert.deepEqual(d.captured.ctx.modelSelection, { model: H3, modelSha: shaH3 });
    assert.ok(d.logs.some((l) => l.includes('自动补位')), '日志必须明说补位来源');
  });
  await tA('0 条登记 ⇒ 不补（ctx.modelSelection 缺席，留给 compile 响亮拒）', async () => {
    const d = mkDeps([]);
    await assert.rejects(() => gen(d), /SENTINEL_COMPILE/);
    assert.equal(d.captured.ctx.modelSelection, undefined);
    assert.ok(!d.logs.some((l) => l.includes('自动补位')));
  });
  await tA('多条同标签登记 ⇒ 不替用户挑（不补）', async () => {
    const d = mkDeps([{ model: H3, sha256: shaH3 }, { model: H3, sha256: sha64('f') }]);
    await assert.rejects(() => gen(d), /SENTINEL_COMPILE/);
    assert.equal(d.captured.ctx.modelSelection, undefined);
  });
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);