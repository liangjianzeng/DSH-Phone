// 被测实现的**接口契约 + 装配点**（Lane A · 验收基座）
// ────────────────────────────────────────────────────────────────────────────
// 判据脚本只认这份签名（照 design-implementation.md §2.2/§2.4/§2.6/§2.7/§2.9/§2.10
// 抄写），实现从哪儿来由 `loadImpl()` 决定：
//
//   1. `--impl name=/abs/path.mjs`                     ← 手工指定，最高优先
//   2. 环境变量 `DSH_ACCEPT_IMPL_<NAME>`（NAME 大写、连字符转下划线）
//   3. `DSH_ACCEPT_IMPL_ROOT` 目录下的 `<name>.mjs|.js`
//   4. 仓库内候选路径（见 CANDIDATES）                   ← Lane 落真实现即命中
//   5. `tools/accept/fakes/<name>.mjs`                  ← Lane A 注入的替身（会在输出里打 impl …=fake）
//
// **替换点就在这里**：Lane 的真实现落到 CANDIDATES 任一路径、或导出 `DSH_ACCEPT_IMPL_ROOT`，
// 同一批判据立刻从"替身支撑"变成"真实现判定"，脚本一行不用改。输出里的
// `impl core=fake …` / `impl core=real <path>` 是判定依据：假实现撑起来的绿不算过线。
'use strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { REPO_ROOT, ACCEPT_DIR } from './util.mjs';

/**
 * @typedef {Object} GenerationSpec
 * @property {'image'|'music'|'video'|'voice'|'train'|'asr'|'vision-eval'|'dataset'} kind
 * @property {string} prompt
 * @property {string} [negative]
 * @property {string[]} [styleRefs]
 * @property {Array<{attachmentId?:string,assetId?:string,role?:'img2img'|'inpaint'|'voiceClone'|'control'}>} [refAssets]
 * @property {Object} [composition]
 * @property {Object} [render]
 * @property {Object} [quota]
 * @property {Record<string,unknown>} [providerParams]
 * @property {{publish?:boolean,naming?:string,dir?:string}} [delivery]
 */

/**
 * @typedef {Object} MediaProvider  // §2.2，provider 只实现这几个函数，不出网、不碰 fs
 * @property {string} name
 * @property {string} label
 * @property {string} version
 * @property {() => any[]} capabilities
 * @property {(ctx:any) => Promise<{ok:boolean,version?:string,reason?:string,queueDepth?:number,vram?:{totalMiB:number,freeMiB:number}}>} probe
 * @property {(spec:GenerationSpec, ctx:any) => any} compile            // 纯翻译，零副作用
 * @property {(task:any, ctx:any) => Promise<any>} submit               // 返回 dispatch:'queued'|'inline'
 * @property {(externalId:string, ctx:any) => AsyncIterable<any>} [watch]
 * @property {(externalId:string, ctx:any) => Promise<any>} [poll]
 * @property {(handle:any, ctx:any) => Promise<any[]>} artifacts
 * @property {(externalId:string, mode:'soft'|'hard', ctx:any) => Promise<{applied:boolean,note?:string}>} [cancel]
 */

/**
 * @typedef {Object} WorkerHttpClient  // §2.4，出网只走这里；全部经 core 的 egress 规则表
 * @property {(req:any) => Promise<any>} http
 * @property {(req:any) => Promise<{path:string,bytes:number,sha256:string,contentType:string}>} download
 * @property {(req:any) => AsyncIterable<{seq:number,kind:string,data:any}>} sseOpen
 * @property {(id:string, reason?:string) => Promise<void>} cancel
 * @property {(ticket:string) => Promise<{headerName:string,headerValue:string}>} authAcquire
 */

/**
 * @typedef {Object} MediaCore  // 判据脚本对 core 的最小依赖面（真实现必须导出同形对象）
 * @property {() => any[]} tools                                       // 四个 media_* 工具定义
 * @property {() => Record<string,(a:any)=>Promise<any>>} hostMethods  // 与 Client 共用同一批
 * @property {(name:string, args:any, caller:'tool'|'card') => Promise<any>} callHost
 * @property {(input:any) => Promise<any>} persistArtifact             // §2.7 落库闸门
 * @property {(input:any) => Promise<any>} publish                     // Q11 fail-closed
 * @property {(input:any) => Promise<any>} gc                          // 引用计数 + 墓碑 + 四步
 * @property {{snapshot:()=>any[], reserve:(i:any)=>any, release:(g:any)=>void}} compute  // §2.9
 * @property {(body:any) => Promise<any>} appendStat                   // append-only 约定
 * @property {(opts?:any) => Promise<any>} reconcileRuns               // boot reconcile
 * @property {() => Promise<any>} metrics                              // §17.2 三口径
 * @property {() => Promise<any>} exportEvents                         // M0-12 导出面
 * @property {(runs:any[]) => Promise<any[]>} classifyAttribution      // §2.9 归因（喂 nvidia-smi 结果）
 */

export const CONTRACT = {
  core: {
    factory: 'createMediaCore',
    methods: ['tools', 'hostMethods', 'callHost', 'persistArtifact', 'publish', 'gc', 'appendStat', 'reconcileRuns', 'metrics', 'exportEvents', 'classifyAttribution'],
    objects: ['compute'],
    compute: ['snapshot', 'reserve', 'release'],
  },
  'provider-cloud': {
    factory: 'createCloudProvider',
    provider: ['name', 'label', 'version', 'capabilities', 'probe', 'compile', 'submit', 'artifacts'],
    providerOptional: ['watch', 'poll', 'cancel', 'models'],
  },
  worker: {
    factory: 'createWorkerChannel',
    methods: ['http', 'download', 'sseOpen', 'cancel', 'authAcquire'],
  },
  // 两本账（M0-04/05/12/13）是**独立被测物**，不挂在 core 名下：账本线入口
  // `dsh-media-core/src/ledgers/index.mjs:createLedgers`，适配层 `src/accept-impl/ledgers.mjs`。
  // 形状照该入口的 JSDoc 与实际返回面抄写（runs/stats/metrics 三本账本体 + 平铺常用面）。
  // ── M1 三条线（2026-12-04 开工）：实现未落地时吃 Lane A 骨架替身，--strict 逐个点名 ──
  'provider-comfyui': {
    // 成员名逐字对齐 impl-tools 落地的 dsh-media-core/src/providers/comfyui/provider.mjs
    // （compile→submit 的两段式：不接手搓图；watch 是 poll 的别名；artifacts 本地复算 sha256）
    factory: 'createComfyuiProvider',
    methods: ['probe', 'compile', 'submit', 'poll', 'watch', 'cancel', 'artifacts', 'models'],
  },
  // M3 视频线（lane-b3 2026-12-06 落地）：成员名逐字对齐 dsh-media-core/src/providers/video-gen/provider.mjs。
  // 与 comfyui 同构的 compile→submit 两段式 + poll/watch/cancel/artifacts；差异两处（都实证过）：
  //   · `models` 在 video 是**属性**（空对象）不是函数——视频的"模型"语义是配方（listVideoRecipes），
  //     不是文件枚举，故不入 methods（comfyui 的 models 是函数才入）。
  //   · 多 `capabilities`/`composeCapability`/`declaredParams` 三个视频特有面；methods 只列契约必须
  //     校验的 8 个函数面（composeCapability/declaredParams 是 compose/normalizeSpec 用，不进必须面）。
  // 出网纪律同源：零 fetch/socket，一切请求走注入 ctx.http 过 assertEgressAllowed；三重锁 POST 前跑完。
  'provider-video': {
    factory: 'createVideoProvider',
    methods: ['probe', 'compile', 'submit', 'poll', 'watch', 'cancel', 'artifacts', 'capabilities'],
  },
  fleet: {
    factory: 'createFleet',
    methods: ['probe', 'register', 'deregister', 'status', 'negotiateManager', 'logs', 'list'],
  },
  admission: {
    factory: 'createAdmission',
    methods: ['decide', 'degrade', 'classifyUnobserved', 'reconcileDenominator', 'suspendChoice', 'acquire', 'release'],
  },

  ledgers: {
    factory: 'createLedgers',
    objects: ['runs', 'stats'],                      // 两本账本体（宿主里 core 直接拿它们拼工具面）
    // metrics 是**可调用的**（createMetrics 返回 metrics 函数），asCoreStore 也是函数
    methods: ['appendStat', 'reconcileRuns', 'metrics', 'exportEvents', 'recomputeAgg', 'gaps', 'heal',
      'putRun', 'getRun', 'listRuns', 'transition', 'assertCountableForPersist', 'commitGeneration', 'asCoreStore'],
  },
};

export const CANDIDATES = {
  core: [
    'src/accept/impl/core.mjs', 'src/dsh-media-core/accept.mjs', 'src/dsh-media-core/index.js',
    'packages/dsh-media-core/accept.mjs', 'src/media-core/accept.mjs', 'src/core.mjs',
    // core 线落地的判据适配器（内核 + ACCEPT_IMPL_META）：落到仓库里即被自动发现，
    // 于是 `impl core=real` 不再依赖操作者手滑传对 --impl；显式 --impl 仍然最高优先。
    'dsh-media-core/src/accept-impl/core.mjs',
  ],
  'provider-cloud': [
    'src/accept/impl/provider-cloud.mjs', 'src/dsh-media-provider-cloud/accept.mjs',
    'packages/dsh-media-provider-cloud/accept.mjs', 'src/provider-cloud.mjs',
    // 工具线交付的判据适配器（真云端 provider：providers/cloud-provider.mjs 的再导出）。
    'dsh-media-core/src/accept-impl/provider_cloud.mjs',
  ],
  worker: [
    'src/accept/impl/worker.mjs', 'src/dsh-media-core/worker/accept.mjs', 'src/worker.mjs',
    // 工具线交付的判据适配器（真 worker 通道：worker/channel.mjs 的再导出）。
    'dsh-media-core/src/accept-impl/worker.mjs',
  ],
  'provider-comfyui': [
    'dsh-media-core/src/providers/comfyui/index.mjs', 'dsh-media-core/src/providers/comfyui.mjs',
    'src/accept/impl/provider-comfyui.mjs',
  ],
  'provider-video': [
    // M3 视频线判据适配器（lane-b3 2026-12-06 落地）：纯再导出 src/providers/video-gen/**，无逻辑无替身。
    // 与 provider_cloud/comfyui 槽同一手法：落到仓库里即被自动发现，impl 自动变 real。
    'dsh-media-core/src/accept-impl/video.mjs',
    'dsh-media-core/src/providers/video-gen/index.mjs',
  ],
  fleet: [
    'dsh-media-core/src/fleet/index.mjs', 'dsh-media-core/src/fleet.mjs', 'src/accept/impl/fleet.mjs',
  ],
  admission: [
    // core 线 2026-12-04 落地的验收适配器（只做装配与转调，逻辑在 src/admission/** 与 src/core/admission.mjs）
    'dsh-media-core/src/accept-impl/admission.mjs',
    'dsh-media-core/src/admission/index.mjs', 'dsh-media-core/src/admission.mjs', 'src/accept/impl/admission.mjs',
  ],
  ledgers: [
    'src/accept/impl/ledgers.mjs', 'dsh-media-core/src/ledgers/index.mjs',
    'dsh-media-core/src/accept-impl/ledgers.mjs', 'src/ledgers/index.mjs',
  ],
};

/** 已登记的被测物槽位名 —— **不在这里的名字一律拒绝**（见 assertKnownSlots）。 */
export const SLOTS = Object.keys(CONTRACT);
const ENV_PREFIX = 'DSH_ACCEPT_IMPL_';
/** 槽位名 → 环境变量后缀（`provider-cloud` → `PROVIDER_CLOUD`）。 */
export const envKeyOf = (name) => ENV_PREFIX + String(name).toUpperCase().replace(/-/g, '_');

/**
 * **未知槽位必须 fail-closed**（P0）：`--impl ledgers=…` 里写了 `CONTRACT` 没登记的槽位名，
 * 老行为是"整个丢掉"——不报错、不警告、照样 `verdict:pass`，人以为在验真实现，其实一直在验骨架替身。
 * 这比判红危险，所以：`--impl` / `DSH_ACCEPT_IMPL_*` 出现未登记槽位名 → 抛配置错误（跑器 exit 2）。
 * @throws {Error} code=`IMPL_UNRESOLVED`，implError.reasons[0] 以 `unknown-slot` 开头
 */
export function assertKnownSlots({ cli, env = process.env } = {}) {
  const known = new Set(SLOTS);
  const bad = [];
  for (const k of Object.keys(cli || {})) if (!known.has(k)) bad.push({ src: '--impl', name: k });
  for (const k of Object.keys(env || {})) {
    if (!k.startsWith(ENV_PREFIX) || k === ENV_PREFIX + 'ROOT') continue;
    if (!SLOTS.some((s) => envKeyOf(s) === k)) bad.push({ src: k, name: k.slice(ENV_PREFIX.length).toLowerCase().replace(/_/g, '-') });
  }
  if (!bad.length) return;
  const first = bad[0];
  const detail = bad.map((b) => `${b.src} 里的 \`${b.name}\``).join('、');
  const e = new Error(`未登记的被测物槽位 ${detail} → 已登记的只有 ${SLOTS.join(', ')}；槽位名拼错会被静默丢弃（拿替身判绿），故直接判配置错误`);
  e.code = 'IMPL_UNRESOLVED';
  e.implError = { name: first.name, reasons: [`unknown-slot：${first.src} 指定了未登记的槽位 \`${first.name}\`（已登记：${SLOTS.join(', ')}）`] };
  throw e;
}

/**
 * 解析 `--impl a=/p.mjs,b=/q.mjs` 原始串 → cli 对象。**畸形写法也 fail-closed**：
 * 缺 `=`、值为空、槽位未登记，一律配置错误（跑器 exit 2），不许"丢掉这半截照样跑"。
 */
export function parseImplSpec(raw) {
  if (raw == null || raw === '') return null;
  const out = {};
  for (const part of String(raw).split(',')) {
    const t = part.trim();
    if (!t) continue;
    const i = t.indexOf('=');
    if (i < 0) throw implConfigError(t.split(/\s+/)[0] || t, `--impl=\`${t}\` 少了 \`槽位=路径\` 的等号`);
    const k = t.slice(0, i).trim(), v = t.slice(i + 1).trim();
    if (!k) throw implConfigError(t, `--impl=\`${t}\` 缺槽位名`);
    if (!v) throw implConfigError(k, `--impl ${k}= 的路径是空的（空值＝没指定，容易被当成已注入）`);
    out[k] = v;
  }
  assertKnownSlots({ cli: Object.keys(out).length ? out : null });
  return Object.keys(out).length ? out : null;
}
function implConfigError(name, reason) {
  const e = new Error(`--impl 写法不合法：${reason}`);
  e.code = 'IMPL_UNRESOLVED';
  e.implError = { name, reasons: [reason] };
  return e;
}

/** 该槽位是否被**任何显式来源**指定过（判据用它区分"自动发现"与"显式注入"，不许按有无 env 猜）。 */
export function isExplicitlySpecified(name, { cli, env = process.env } = {}) {
  if (cli && cli[name]) return true;
  if (env[envKeyOf(name)]) return true;
  const root = env[ENV_PREFIX + 'ROOT'];
  return Boolean(root) && (fs.existsSync(path.join(root, `${name}.mjs`)) || fs.existsSync(path.join(root, `${name}.js`)));
}

/**
 * 解析实现来源；返回 `{name, kind:'real'|'fake', path, from, mod}`。
 *
 * **显式指定即承诺**（`--impl name=…` / `DSH_ACCEPT_IMPL_<NAME>` / `DSH_ACCEPT_IMPL_ROOT`）：
 * 这些来源一旦给出，就不许"找不到就退回替身"——路径不存在 / 模块加载失败 / 缺约定导出，
 * 一律抛 `IMPL_UNRESOLVED`（配置错误，跑器据此 exit 2）。否则拼错一个路径就能拿替身判绿，
 * 比判据空跑更危险：它连"我在用 fake"都不说。
 * 只有自动发现（CANDIDATES → fakes）才允许静默降级到替身，且必须打 `impl <name>=fake`。
 */
export async function loadImpl(name, { cli, implRoot, env = process.env } = {}) {
  assertKnownSlots({ cli, env });                    // 未知槽位 = 配置错误，绝不静默丢弃（P0）
  if (!CONTRACT[name]) {
    const e = new Error(`被测物 \`${name}\` 未登记在 CONTRACT（已登记：${SLOTS.join(', ')}）`);
    e.code = 'IMPL_UNRESOLVED';
    e.implError = { name, reasons: [`unknown-slot：判据请求了未登记的槽位 \`${name}\``] };
    throw e;
  }
  const root = implRoot || env[ENV_PREFIX + 'ROOT'];
  // 优先级：--impl > DSH_ACCEPT_IMPL_<NAME> > DSH_ACCEPT_IMPL_ROOT。
  // **只有最高优先的那个来源算数**：它坏了就报 ERROR，不许降级去问下一个来源——
  // 否则 env 里挂着真实现时，`--impl core=/nope/x.mjs` 会被 env"救活"，期望红的注入用例反而跑成真实现崩成 exit 3。
  const sources = [];
  if (cli && cli[name]) sources.push({ p: cli[name], from: '--impl' });
  if (env[envKeyOf(name)]) sources.push({ p: env[envKeyOf(name)], from: envKeyOf(name) });
  if (root) sources.push({ p: [path.join(root, `${name}.mjs`), path.join(root, `${name}.js`)], from: 'DSH_ACCEPT_IMPL_ROOT' });
  const specified = sources.filter((s) => s.p);

  if (specified.length) {
    const c = specified[0];
    const paths = Array.isArray(c.p) ? c.p : [c.p];
    const reasons = [];
    for (const p of paths) {
      const abs = path.resolve(p);
      if (!fs.existsSync(abs)) { reasons.push(`${c.from}=${abs} 文件不存在`); continue; }
      let mod = null;
      try { mod = await import(pathToFileURL(abs).href); }
      catch (e) { reasons.push(`${c.from}=${abs} 模块加载失败：${e.message.split('\n')[0]}`); continue; }
      const missing = checkContract(name, mod);
      if (missing.length) { reasons.push(`${c.from}=${abs} 缺约定导出 ${missing.join(', ')}`); continue; }
      // **kind 看来源，不看是否显式**：显式 --impl 指到 fakes/ 里也得如实报 fake，
      // 否则 --strict 会被"显式指定"骗过去、拿替身判绿（2026-12-04 自查抓到）。
      const looksFake = /[/\\]fakes[/\\]/.test(abs) || /_fake\.mjs$/.test(abs);
      return { name, kind: looksFake ? 'fake' : 'real', path: abs, from: c.from, mod, explicit: true, rank: looksFake ? 2 : 0 };
    }
    const e = new Error(`显式指定的实现 ${name}（来源 ${c.from}）不可用 → ${reasons.join(' | ')}`);
    e.code = 'IMPL_UNRESOLVED';
    e.implError = { name, reasons };
    throw e;
  }

  const candidates = [];
  for (const rel of CANDIDATES[name] || []) candidates.push({ p: path.join(REPO_ROOT, rel), kind: 'real', from: 'candidate' });
  candidates.push({ p: path.join(ACCEPT_DIR, 'fakes', `${name}.mjs`), kind: 'fake', from: 'Lane A 替身' });
  candidates.push({ p: path.join(ACCEPT_DIR, 'fakes', `${name.replace(/-/g, '_')}_fake.mjs`), kind: 'fake', from: 'Lane A 替身' });

  for (const c of candidates) {
    if (!c.p || !fs.existsSync(c.p)) continue;
    let mod;
    try { mod = await import(pathToFileURL(c.p).href); }
    catch (e) {
      const err = new Error(`实现 ${c.p}（${c.kind}）加载失败：${e.message.split('\n')[0]}`);
      err.code = c.kind === 'fake' ? 'IMPL_UNRESOLVED' : 'BAD_SPEC';
      err.implError = { name, reasons: [`${c.from}=${c.p} 加载失败：${e.message.split('\n')[0]}`] };
      throw err;
    }
    const missing = checkContract(name, mod);
    if (missing.length) {
      const e = new Error(`实现 ${c.p}（${c.kind}）不满足契约 ${name}：缺 ${missing.join(', ')}`);
      e.code = 'BAD_SPEC';
      e.implError = { name, reasons: [`${c.from}=${c.p} 缺约定导出 ${missing.join(', ')}`] };
      throw e;
    }
    return { name, kind: c.kind, path: c.p, from: c.from, mod, explicit: false, rank: c.kind === 'real' ? 1 : 2 };
  }
  const e = new Error(`找不到实现 ${name}（候选：${(CANDIDATES[name] || []).join(', ')} 与 fakes/${name}.mjs）`);
  e.code = 'DEPENDENCY_MISSING';
  e.implError = { name, reasons: ['候选与替身都不存在'] };
  throw e;
}

export function checkContract(name, mod) {
  const c = CONTRACT[name];
  if (!c) return ['未知契约 ' + name];
  const missing = [];
  if (c.factory && typeof mod[c.factory] !== 'function') missing.push(c.factory + '()');
  for (const m of c.methods || []) if (typeof mod[c.factory]?.[m] !== 'function' && typeof mod[m] !== 'function') {
    // 工厂产出的方法在下面 assertImplShape 里查；这里只查顶层导出（宽松）
  }
  return missing;
}

/** 工厂产出对象后再核一次方法齐不齐（缺一项即 BAD_SPEC，不许"以后补"）。 */
export function assertImplShape(name, obj) {
  const c = CONTRACT[name];
  const missing = [];
  for (const m of c.methods || []) if (typeof obj?.[m] !== 'function') missing.push(m + '()');
  for (const o of c.objects || []) if (!obj?.[o] || typeof obj[o] !== 'object') missing.push(o);
  for (const m of c.compute || []) if (typeof obj?.compute?.[m] !== 'function') missing.push('compute.' + m + '()');
  for (const p of c.provider || []) if (obj?.[p] === undefined) missing.push(p);
  if (missing.length) {
    const e = new Error(`${name} 实现缺成员：${missing.join(', ')}`);
    e.code = 'BAD_SPEC';
    throw e;
  }
  return obj;
}

/**
 * 账本名下该由 `ledgers` 提供的成员。装配时**谁真用谁**：
 * 账本线真实现落地（rank 小）就用它；两边都是替身时保持用 core 那份（不改历史判据行为）；
 * 两边都真 → 账本成员归账本线（M0-04/05/12/13 在它名下）。
 */
export const LEDGER_MEMBERS = Object.freeze([
  'appendStat', 'reconcileRuns', 'metrics', 'exportEvents', 'recomputeAgg', 'statAppender',
  'runsTable', 'archiveTable', 'eventsTable', 'aggTable', 'putRun', 'getRun', 'listRuns', 'transition',
  'attachExternalId', 'registerRefPaths', 'recordUsage', 'acquireLease', 'releaseLease', 'markCancelling',
  'commitGeneration', 'assertCountableForPersist', 'archiveOldRuns', 'nextRunId', 'gaps', 'heal',
  'readEventsAfter', 'ledgerCounters', 'asCoreStore', 'validateManifest',
]);

/**
 * `m0_ledgers` 的装配点：把 `core` 与 `ledgers` 两份实现拼成一个被测物。
 * @returns {object} 组合后的 core（另挂 `__composition` 供判据与 JSON 报告点名来源）
 */
export function composeLedgerCore({ coreBase, ledgers, coreImpl, ledgersImpl }) {
  const rankOf = (i) => (typeof i?.rank === 'number' ? i.rank : i?.kind === 'real' ? 1 : 2);
  const rc = rankOf(coreImpl), rl = rankOf(ledgersImpl);
  const fromLedgers = rl < rc || (rl === rc && rl < 2);   // 两边都替身 → 保持 core 那份
  const core = { ...coreBase };
  const taken = [];
  if (ledgers && fromLedgers) {
    for (const m of LEDGER_MEMBERS) {
      if (ledgers[m] === undefined) continue;
      core[m] = ledgers[m];
      taken.push(m);
    }
  }
  core.ledgers = ledgers;
  core.__composition = {
    members: 'ledgers+core',
    ledgerMembersFrom: fromLedgers ? 'ledgers' : 'core',
    taken: fromLedgers ? taken : [],
    core: { kind: coreImpl?.kind, from: coreImpl?.from, path: coreImpl?.path, rank: rc },
    // ── M1 三条线（2026-12-04 开工）：实现未落地时吃 Lane A 骨架替身，--strict 逐个点名 ──
  'provider-comfyui': {
    // 成员名逐字对齐 impl-tools 落地的 dsh-media-core/src/providers/comfyui/provider.mjs
    // （compile→submit 的两段式：不接手搓图；watch 是 poll 的别名；artifacts 本地复算 sha256）
    factory: 'createComfyuiProvider',
    methods: ['probe', 'compile', 'submit', 'poll', 'watch', 'cancel', 'artifacts', 'models'],
  },
  fleet: {
    factory: 'createFleet',
    methods: ['probe', 'register', 'deregister', 'status', 'negotiateManager', 'logs', 'list'],
  },
  admission: {
    factory: 'createAdmission',
    methods: ['decide', 'degrade', 'classifyUnobserved', 'reconcileDenominator', 'suspendChoice', 'acquire', 'release'],
  },

  ledgers: { kind: ledgersImpl?.kind, from: ledgersImpl?.from, path: ledgersImpl?.path, rank: rl },
  };
  return core;
}

/** kernel 需要的注入件：缺任何一个都是**判据没把被测物喂全**，该判 harness 红，不该判被测红。 */
export const KERNEL_INJECTIONS = Object.freeze(['home', 'domains', 'log', 'clock', 'approval']);

/**
 * 装配一个 kernel 的**共用入口**：core + ledgers 组合（账本成员谁真用谁），并把"再装配一个"
 * 的工厂交回给用例（用例里绝不许自己 loadImpl('core',{}) —— 那会绕过 --impl 吃替身）。
 * 2026-12-04：工具层在 core 不给 recordRun/putRun 时 fail-closed 抛 DEPENDENCY_MISSING，
 * 所以任何跑工具面的脚本都必须带上账本槽，不能只装 core。
 */
export async function bootCore({ cli = null, opts = {}, h = null, extra = {} }) {
  const impl = await loadImpl('core', { cli });
  const ledgersImpl = await loadImpl('ledgers', { cli });
  const base = { ...opts, ...extra };
  const ledgers = instantiate('ledgers', ledgersImpl, base);
  const core = composeLedgerCore({
    coreBase: instantiate('core', impl, base, { require: KERNEL_INJECTIONS }),
    ledgers, coreImpl: impl, ledgersImpl,
  });
  const instantiateCore = (o = {}) => {
    const merged = { ...base, ...o };
    const l = instantiate('ledgers', ledgersImpl, merged);
    return composeLedgerCore({ coreBase: instantiate('core', impl, merged), ledgers: l, coreImpl: impl, ledgersImpl });
  };
  if (h) {
    h.impl('core', impl.kind, impl.kind === 'real' ? impl.path : '骨架替身（待 Lane 替换）');
    h.impl('ledgers', ledgersImpl.kind, ledgersImpl.kind === 'real'
      ? ledgersImpl.path
      : `骨架替身（账本成员暂由 core 那份提供：${core.__composition.ledgerMembersFrom}）`);
  }
  return { impl, ledgersImpl, ledgers, core, instantiateCore };
}

export function instantiate(name, impl, opts, { require = [], members = [] } = {}) {
  const c = CONTRACT[name];
  const missing = require.filter((k) => opts?.[k] === undefined || opts[k] === null);
  if (missing.length) {
    const e = new Error(`装配 ${name} 缺注入件 ${missing.join(', ')} —— harness 没把被测物喂全，判 harness 红（不是被测实现的问题；kernel 缺 approval 会 fail-closed 报 EGRESS_DENIED，那是正确行为）`);
    e.code = 'HARNESS_INJECTION_MISSING';
    throw e;
  }
  const factory = impl.mod[c.factory];
  if (typeof factory !== 'function') {
    const e = new Error(`${name} 未导出 ${c.factory}`);
    e.code = 'BAD_SPEC';
    throw e;
  }
  const obj = assertImplShape(name, factory(opts || {}));
  const noMember = members.filter((m) => typeof obj?.[m] !== 'function');
  if (noMember.length) {
    const e = new Error(`装配 ${name} 缺被测物成员 ${noMember.join(', ')}（判据要用它们；缺件属于 harness/契约未对齐，判 harness 红）`);
    e.code = 'HARNESS_INJECTION_MISSING';
    throw e;
  }
  return obj;
}
