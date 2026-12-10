// w15 配方漂移判据（r2v 占位槽裁剪 × assertRecipeLock 结构锁）——独立可跑：node dsh-media-core/test/recipe-drift.test.mjs
// ────────────────────────────────────────────────────────────────────────────
// 背景（w6-wire m8 spike 坐实，2026-12-09）：r2v 模板预接 9 个 LoadImage 占位槽（IMG0..IMG8），
// compile 按实际参考图数裁剪（留 IMG0..N-1、删其余节点与 ref_images dict 尾项，24→16 节点）；
// 而 assertRecipeLock 的 wantStruct 按**全模板**算结构签名 ⇒ 参考图 < 9 张时永远不等 ⇒
// 生产工具线提交必触发 RECIPE_DRIFT(structure)。m7 attest 当时手工提交绕过锁所以没暴露。
// 修复口径 (a)：wantStruct 按「同规则删未用占位槽后的结构」计算（模板 ∩ refCount 数），
// 删槽规则唯一实现＝comfyui/recipe.mjs 的 trimUnusedRefSlots（锁侧与判据侧共用，不手搓第二套）。
//
// 纪律（计划 §0 / 失败分析 §2 G3）：**每个 case 附注入法**（"怎么让它红"写在 case 上方注释）；
// 测试 100% fake（fake http 计数器/fake readAsset）——不起 ComfyUI、不碰 GPU、零外部依赖。
// 判定纪律：锁的判据是 **compile→assertRecipeLock 全链**（与 submit :610 的 observed 构造同形），
// 不是手搓图比哈希——手搓图测不出 compile 裁槽与锁口径的错位（那正是本 bug 的形态）。
import assert from 'node:assert/strict';

const ROOT = new URL('../', import.meta.url).pathname;
const { createVideoProvider, MODEL_LABEL_H3 } = await import(ROOT + 'src/providers/video-gen/provider.mjs');
const { videoRecipeFor, H3_R2V_MAX_REFS } = await import(ROOT + 'src/providers/video-gen/recipe.mjs');
const { assertRecipeLock, structureSha16 } = await import(ROOT + 'src/providers/comfyui/recipe.mjs');
const { structureSha16Of } = await import(ROOT + 'src/providers/comfyui/json-canonical.mjs');
const { FAILURE_CODES } = await import(ROOT + 'src/ledgers/vocab.mjs');

let pass = 0, fail = 0;
const t = async (name, fn) => {
  try { await fn(); pass += 1; console.log('  ok  ', name); }
  catch (e) { fail += 1; console.error('  FAIL', name, '\n       ', String(e.message).split('\n')[0]); }
};
const sha64 = (c) => 'sha256:' + String(c).repeat(64);

// ── 夹具 ─────────────────────────────────────────────────────────────────────
// provider 只走 compile/submit 的纯翻译面：登记 h3 模型身份（pickModel 对账用），不起服务。
const provider = createVideoProvider({ model: MODEL_LABEL_H3, modelSha: sha64('c') });
const ctx = { sessionId: 'ses_w15', runId: 'run_w15' };
const R2V = 'minimax.h3.fl2va.r2v';
const I2V = 'minimax.h3.fl2va.i2v';
const T2V = 'minimax.h3.fl2va.t2v';

/** spec 工厂：r2v/i2v 带 n 张假参考图（assetId 内容寻址形状；compile 只验非空不读字节）。 */
const specFor = (recipeId, n) => ({
  kind: 'video',
  prompt: 'w15 drift test: a red fox walking across a wet cobblestone street at dawn',
  providerParams: { recipeId },
  refAssets: Array.from({ length: n }, (_, i) => ({ assetId: sha64('r' + i) })),
});

/**
 * 锁判定（与 submit :610-616 的 observed 构造**同形**）：结构签名取 compile 产物指纹，
 * refCount 取 task.refAssets 数（w15 修复后 submit 同款注入），其余三重锁位给配方登记值
 * （objectInfoClasses 不冒充观测 ⇒ null 走 unverified，诚实纪律不破）。
 */
const lockVerdict = (recipe, task) => assertRecipeLock(recipe, {
  graphStructureSha16: task.graphStructureSha16,
  recipeSha16: task.submittedSha16 ?? null,
  refCount: Array.isArray(task.refAssets) ? task.refAssets.length : 0,
  comfyCommit: recipe.requires.comfyCommit,
  customNodeVersions: recipe.requires.customNodeVersions,
  objectInfoClasses: null,
});

// 模板基数：h3 主链 15 节点（1..15）＋ r2v 预接 9 张占位槽＝24；裁到 n 张参考图 ⇒ 15+n。
const H3_BASE_NODES = 15;

// ── case ① r2v 单参考图：compile→锁 全链过 ────────────────────────────────────
// G3 注入法：把 assertRecipeLock 的 wantStruct 改回「全模板结构签名」（删 trimUnusedRefSlots
// 调用）⇒ 本 case 红（修前形态：16 节点编译图 ≠ 24 节点模板签名 ⇒ drift=structure）。
// 反之把 compile 裁槽段（provider.mjs ref_images 裁剪循环）删掉 ⇒ 本 case 仍绿但 case ⑦ 的
// 节点数断言红——两侧任一动了都逃不出本 case 网。
await t('① r2v 单 ref：compile 裁到 16 节点，结构锁过（修前必红——wantStruct 按全模板算）', () => {
  const recipe = videoRecipeFor({ id: R2V });
  const task = provider.compile(specFor(R2V, 1), ctx);
  assert.equal(Object.keys(task.body.prompt).length, H3_BASE_NODES + 1, 'compile 应裁到 15+1=16 节点');
  const lock = lockVerdict(recipe, task);
  assert.equal(lock.drift, false, `结构锁误判漂移：${lock.nextAction}`);
  assert.equal(lock.ok, true);
});

// ── case ② r2v 满槽 9 张：模板原样（裁槽是 no-op），锁过 ─────────────────────
// G3 注入法：把 trimUnusedRefSlots 的删槽条件从 `>= refCount` 改成 `> 0`（满槽也裁）
// ⇒ 本 case 红（9 张时模板本就不该动，动了签名就漂）。本 case 修前也绿（9 张不裁槽，
// 全模板签名恰好相等）——它的职责是钉死"满槽路径不被修复波及"。
await t('② r2v 9 ref（满槽）：24 节点不裁，结构锁过', () => {
  const recipe = videoRecipeFor({ id: R2V });
  const task = provider.compile(specFor(R2V, H3_R2V_MAX_REFS), ctx);
  assert.equal(Object.keys(task.body.prompt).length, H3_BASE_NODES + H3_R2V_MAX_REFS);
  const lock = lockVerdict(recipe, task);
  assert.equal(lock.drift, false, `结构锁误判漂移：${lock.nextAction}`);
  assert.equal(lock.ok, true);
});

// ── case ③ r2v 3 张：中间档裁槽（24→18），锁过 ───────────────────────────────
// G3 注入法：trimUnusedRefSlots 只删节点不删 ref_images dict 尾项、且结构签名把 dict
// 项数算进去（shape 对 object 返回项数而非 'obj'）⇒ 本 case 红。修前形态同 case ①（红）。
await t('③ r2v 3 ref：裁到 18 节点，结构锁过（修前必红）', () => {
  const recipe = videoRecipeFor({ id: R2V });
  const task = provider.compile(specFor(R2V, 3), ctx);
  assert.equal(Object.keys(task.body.prompt).length, H3_BASE_NODES + 3);
  const lock = lockVerdict(recipe, task);
  assert.equal(lock.drift, false, `结构锁误判漂移：${lock.nextAction}`);
  assert.equal(lock.ok, true);
});

// ── case ④ i2v 不回归：单 IMG 槽模板，锁口径与修前一致 ───────────────────────
// G3 注入法：trimUnusedRefSlots 把 i2v 的 'IMG' 槽（节点 id 无数字后缀）也当占位槽删掉
// ⇒ 本 case 红；或锁侧对 refCount=0 的 t2v 误裁 ⇒ t2v 半红。修前修后都绿＝不回归的证据。
await t('④ i2v/t2v 不回归：单槽 i2v 与无槽 t2v 锁照过', () => {
  const i2v = videoRecipeFor({ id: I2V });
  const tI2v = provider.compile(specFor(I2V, 1), ctx);
  const l1 = lockVerdict(i2v, tI2v);
  assert.equal(l1.drift, false, `i2v 结构锁误判漂移：${l1.nextAction}`);
  assert.equal(l1.ok, true);
  const t2v = videoRecipeFor({ id: T2V });
  const tT2v = provider.compile(specFor(T2V, 0), ctx);
  const l2 = lockVerdict(t2v, tT2v);
  assert.equal(l2.drift, false, `t2v 结构锁误判漂移：${l2.nextAction}`);
  assert.equal(l2.ok, true);
});

// ── case ⑤ 锁失败面：真漂移 ⇒ RECIPE_DRIFT 在册＋reasons 点名 want/got 结构哈希 ──
// G3 注入法：把 fail('structure', …) 的 detail 里 gotStruct/wantStruct 任一个删掉
// ⇒ 本 case 红（判据要求两侧哈希都点名，不许只报一边让人猜）；把 trimUnusedRefSlots
// 的删除条件放宽到"任意节点都能删"⇒ 改连线也过锁 ⇒ 本 case 红（锁的咬合面不许因修复缩小）。
await t('⑤ 真结构漂移（改连线）仍被咬：RECIPE_DRIFT 在册＋detail 点名 want/got 哈希', async () => {
  assert.ok(FAILURE_CODES.includes('RECIPE_DRIFT'), 'RECIPE_DRIFT 必须在 FAILURE_CODES 词表在册');
  const recipe = videoRecipeFor({ id: R2V });
  const task = provider.compile(specFor(R2V, 1), ctx);
  // 真漂移注入：节点 11 的 latent_image 连线从 ["6",1] 改成 ["6",0]（改连线必动结构签名）
  const mutated = structuredClone(task.body.prompt);
  mutated['11'].inputs.latent_image = ['6', 0];
  const gotStruct = structureSha16Of(mutated);
  const lock = assertRecipeLock(recipe, {
    graphStructureSha16: gotStruct,
    recipeSha16: task.submittedSha16 ?? null,
    refCount: 1,
    comfyCommit: recipe.requires.comfyCommit,
    customNodeVersions: recipe.requires.customNodeVersions,
    objectInfoClasses: null,
  });
  assert.equal(lock.drift, true, '改连线的提交图必须被结构锁咬住（不咬＝锁是假的）');
  assert.equal(lock.lock, 'structure');
  const wantStruct = lock.detail?.wantStruct;
  assert.match(String(wantStruct), /^[0-9a-f]{16}$/, 'detail 必须点名 want 结构哈希（16 hex）');
  assert.equal(lock.detail?.gotStruct, gotStruct, 'detail 必须点名 got 结构哈希且与实得一致');
  assert.ok(String(lock.nextAction).includes(String(wantStruct)) && String(lock.nextAction).includes(gotStruct),
    'nextAction 文案要同时带 want/got 两个哈希（reasons 可定位）');
  // want 侧哈希必须等于"同规则裁槽后模板"的签名（不是全模板签名——那是修前的错口径）
  const { trimUnusedRefSlots } = await import(ROOT + 'src/providers/comfyui/recipe.mjs');
  assert.equal(wantStruct, structureSha16(trimUnusedRefSlots(JSON.parse(recipe.graphText), 1)));
});

// ── case ⑥ submit 全链（fake http）：r2v 单 ref 提交不再被误判漂移 ────────────
// G3 注入法：submit 的 observed 构造里删掉 refCount 注入（provider.mjs :610 段）
// ⇒ 锁侧收不到参考图数、按全模板算 wantStruct ⇒ 本 case 红（修前形态：RECIPE_DRIFT 抛出）。
// 本 case 是"生产工具线提交"形态的替身：compile→submit（三重锁）→fake 引擎回 prompt_id。
await t('⑥ submit 全链：r2v 单 ref 提交过锁、/prompt 发出（修前必红——RECIPE_DRIFT）', async () => {
  const calls = [];
  const fakeHttp = async (args) => {
    const p = new URL(args.url).pathname;
    calls.push(`${String(args.method || 'GET').toUpperCase()} ${p}`);
    if (p === '/prompt') return { status: 200, json: { prompt_id: 'w15-fake-prompt', number: 1 } };
    if (p === '/system_stats') return { status: 200, json: {} };
    if (p === '/object_info') return { status: 200, json: {} };
    if (p === '/queue') return { status: 200, json: { queue_running: [], queue_pending: [] } };
    return { status: 200, json: {} };
  };
  fakeHttp.multipart = async (args) => { calls.push(`MULTI ${new URL(args.url).pathname}`); return { status: 200, json: { name: args.file?.filename } }; };
  const ctx6 = { ...ctx, http: fakeHttp, readAsset: () => Buffer.from('fake-ref-bytes-w15'), idemKey: 'w15-idem-1' };
  const task = provider.compile(specFor(R2V, 1), ctx);
  const out = await provider.submit(task, ctx6);
  assert.equal(out.dispatch, 'queued', `submit 应过锁排队：${out.note ?? ''}`);
  assert.ok(calls.includes('POST /prompt'), '图必须真发出（fake 引擎回 prompt_id）');
  assert.ok(calls.includes('MULTI /upload/image'), 'r2v 参考图必须先同名上传');
});

// ── case ⑦ r2v 1..9 全档：裁槽数与节点数逐档对账，锁全过 ─────────────────────
// G3 注入法：compile 裁槽循环的边界从 `k = refs.length` 改成 `k = refs.length + 1`
// （多裁一张）⇒ n=1 档节点数 15 红；trimUnusedRefSlots 与 compile 裁剪规则错位
// （任一侧改边界另一侧没跟）⇒ 对应档位锁红。判据原文"r2v 1..9 张参考图全链过"的机检化。
await t('⑦ r2v 1..9 全档：节点数=15+n 且每档锁过（修前 1..8 档必红）', () => {
  const recipe = videoRecipeFor({ id: R2V });
  for (let n = 1; n <= H3_R2V_MAX_REFS; n++) {
    const task = provider.compile(specFor(R2V, n), ctx);
    assert.equal(Object.keys(task.body.prompt).length, H3_BASE_NODES + n, `n=${n} 档节点数不对`);
    const lock = lockVerdict(recipe, task);
    assert.equal(lock.drift, false, `n=${n} 档结构锁误判漂移：${lock.nextAction}`);
    assert.equal(lock.ok, true, `n=${n} 档锁未过`);
  }
});

console.log(`summary: pass=${pass} fail=${fail}`);
process.exitCode = fail ? 1 : 0;