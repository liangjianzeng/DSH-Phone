// 回归判据 2026-12-09 —— 锁死本轮修复，杜绝静默回归。
// 跑法：node test/regression-20261209.mjs（纯 node:assert，无第三方依赖）
// 覆盖：① assertNoSubstitution 注册表键/内部名双认 ② isLoopbackUrl 本地免票判定
//       ③ video-gen compile 权重身份未定 ⇒ 提交前响亮拒（不再静默 null 血缘白烧 GPU）
// 未覆盖（需重启后集成验证）：index.mjs model 自动补位（deps 重，判据见 docs/agent-media-flow.md §5）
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

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);