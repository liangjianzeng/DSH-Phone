// `@local/dsh-media-core` 的 Host 插件入口（M0-06 · bundle 骨架）
// ────────────────────────────────────────────────────────────────────────────
// 只做四件事，全部走**已实测**的宿主姿势：
//   ① 六张 storageDomain（§2.6）+ 两本账注入（账本线 `src/ledgers/index.mjs`，append 语义只有一份实现）；
//   ② `ctx.jobs` 的 controller 注册：`ctx.effect(() => ctx.jobs.attachController(name), label)`
//      —— 必须经 `ctx.jobs`（直接调实例方法会落 global 层、放行所有 owner），disposer 是裸函数**没有 `.map`**，
//      且 controller 所在 scope 必须罩住 owner ⇒ 注册在**插件级（非 scoped）**context；
//   ③ 四个 `media_*` 工具 `ctx.tools.register` + 一个 `ctx.tools.guard`，两侧（工具行 / 卡片按钮）共用同一批
//      Host 方法（`kernel.callHost`），不许各说各话；
//   ④ `ctx.systemPrompt.section` 的慢变段（provider 能力协商结果，注册表空就明说空）。
//
// 依赖注入（并行开发就靠这几个口，签名见 src/core/kernel.mjs 文件头）：
//   providers ← `config.providers` 白名单**由 core 主动 import()**（§1.5 退路 ①：自定义 Service 能否被
//               别的 bundle inject 仍标未验证）；名单为空 ⇒ 注册表空 ⇒ `media_generate` 直接 BAD_SPEC，**不偷换后端**。
//   ledgers    ← `createLedgers({domains}).asCoreStore()`（账本线产出，可被 opts 覆盖）。
//   egress     ← M0-07 的 `lib/egress.js`：未注入 ⇒ 任何 http 调用 EGRESS_DENIED（不 fallback 裸 fetch）。
//   fleet      ← M1 fleet 线：未注入 ⇒ media_service 的写操作明说"未注入"，不假装已实现。
'use strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createMediaKernel } from './core/kernel.mjs';
import { createRefDeleteChannel } from './core/ref_delete.mjs';
import { computeRange } from './web-range.mjs';
// 四工具的**声明与 schema 从工具线 import**（§1 单向依赖：core 只注册与消费，不是定义的家）。
import { toolDefinitions as TOOL_DEFS_FROM_LANE, APPROVAL_ACTIONS } from './tools/index.mjs';
import { createLedgers } from './ledgers/index.mjs';
import { DOMAIN_SPECS } from './core/domains.mjs';
import { openDomains } from './core/storage-adapter.mjs';

/** 宿主能力清单（§1.1 core 行）。`subprocess` 系 core 代 provider 起停 worker/fleet。 */
export const inject = [
  'tools', 'sessions', 'storage', 'storageDomain', 'sessionProjections', 'credentials', 'approval',
  'userQuestions', 'webServer', 'attachments', 'jobs', 'skills', 'systemPrompt', 'commands',
  'authorization', 'fs', 'sandboxPolicy', 'subprocess',
];

// ── 为什么不导出 `Config`（激活前提，勿再贴普通对象进来）────────────────────────
// cordis 对插件 `Config` 的要求是**原生 Schemastery schema**：`resolveConfig` 会调
// `runtime.Config["~standard"].validate(config)`（cordis/lib/index.js），普通对象没有
// `~standard` ⇒ `TypeError: Cannot read properties of undefined (reading 'validate')`
// ⇒ 该条目激活失败（GUI 装得上、但 entry 起不来，就是这条）。
//
// 而 app-boot 的组装逻辑（dsh-app-boot configOf 分支）是：`Config` 为 undefined/null 时
// **直接跳过校验、照常激活**（`dsh-device-manager` 就是无 Config 的活先例）。所以这里
// 干脆不导出 `Config`，让 cordis 原样把 `cordis.patch.yml` 里那行 config 透传给 `apply`。
//
// 为什么不用 Schemastery 写一个真 Config：
//   · M0-11 零依赖纪律（tools/accept/deps_guard 检查①）**禁止 package.json 出现 `dependencies`
//     字段**（空对象也算，变异反证钉死），所以不能把 `@deepseek-ai/schemastery` 塞进依赖；
//   · peerDependencies 豁免路由依赖 DSH loader 的 interception 解析，本地 link 形态下不稳。
// 缺省值不丢：额度/护栏的策略默认在 `src/core/kernel.mjs` 的 `DEFAULT_CONFIG` + `mergeDefaults`
// 里兜底；`cordis.patch.yml` 已显式给全 quota/compute/lease/persist/jobs/webServer/telemetry，
// 未给的 refTtl/mediaRoot 在 apply 里都是 `?.` truthy 判断，undefined 安全。
//
// 数字类护栏若以后要进 Config，仍**只放策略系数**，额度数字一律进 media_quota 域（§2.6/§2.10）。

/** ctx → kernel 的旁路（Client 半 / 卡片 lane 经这里拿同一份内核，不去 new 第二份）。 */
const KERNELS = new WeakMap();
export const getMediaKernel = (ctx) => KERNELS.get(ctx) ?? null;

/**
 * @param {any} ctx 插件级（非 scoped）PluginContext —— jobs controller 的 scope 必须罩住 owner
 * @param {any} config cordis.patch.yml 的 config 行
 */
export async function apply(ctx, config = {}) {
  // cordis 的 ctx 是 Proxy：取未 inject 的服务（如 log）会当场抛
  // "cannot get property \"log\" without inject"，`?.` 拦不住 getter 抛错 → 先探测再取。
  const logSink = (() => {
    try { if (ctx.logger) return ctx.logger; } catch { /* 服务未注入 */ }
    try { return ctx.log; } catch { /* 服务未注入 */ }
    return null;
  })();
  const log = (level, text) => {
    try { logSink?.[level]?.(`media-core: ${text}`); } catch { /* 日志失败绝不影响主流程 */ }
  };

  // ── ① 六张域（§2.6 一字不差的 spec）+ 两本账注入 ──────────────────────
  // 真宿主 storageDomain 的 Domain 接口与判据对着的假形状（store_fake.mjs）多处不同（建域方式、
  // 读返回、size/update、表名大小写），全部在 src/core/storage-adapter.mjs 收口：openDomains 用真
  // `ctx.storageDomain.open(spec)` 建域后包成假形状，账本/内核/判据一行不改。dispose 经 ctx.effect
  // 在插件卸载时 close 六张域（真实 open 的注释明确：调用方拥有句柄、须 Domain.close() 释放）。
  const { domains, dispose: closeDomains } = await openDomains(ctx, DOMAIN_SPECS, log);
  ctx.effect(() => closeDomains, 'media:storage-domains');
  const ledgers = createLedgers({ domains, clock: () => Date.now(), log, telemetry: config.telemetry?.enabled === true });
  const home = resolveHome(ctx, config, log);

  // ── 内核（闸门/状态机/租约/配额/准入的真身都在 src/core/**）───────────
  const kernel = createMediaKernel({
    home, domains, log,
    ledgers: ledgers.asCoreStore(),                      // 契约只吃 `asCoreStore()` 的产物（壳自足才算契约，缺成员由 createStore 直接判红）
    providers: [],                                     // 下面按白名单异步加载（不静态 import 未落地的包）
    approval: ctx.approval ? {
      requests: [],
      decide: async (ticket) => {
        const r = await ctx.approval.request({ actions: ticket.actions, meta: ticket.meta, reason: ticket.reason ?? null });
        return r === true || r?.approved === true || r?.decision === 'allow';
      },
    } : null,
    config: {
      quota: config.quota, compute: config.compute, jobs: config.jobs,
      persist: config.persist, telemetry: config.telemetry,
    },
    // M2-02 / §2.6a：refPaths TTL 清扫器的删除唯一出口。本部署（ACE-Step 原生 API 无删声纹端点、
    // 参考音频/产物都是本机文件）走**本地 realpath 复核**通道（src/core/ref_delete.mjs）：
    // 只删登记那条路径本身（symlink 删 symlink，绝不 realpath 解析到目标再删），白名单判定复用
    // ref_ttl 的 withinEngineRoots，ENOENT 幂等成功。缺席时 sweep 整轮拒（DEPENDENCY_MISSING），
    // 绝不 fallback 到 fs.rmSync。
    refDelete: createRefDeleteChannel({ servicesTable: () => kernel.store.servicesTable().entries() }).deleteRefFile,
  });
  KERNELS.set(ctx, kernel);

  // ── ② ctx.jobs controller（实测写法：经 ctx.jobs、裸 disposer、插件级 scope）──
  ctx.effect(() => ctx.jobs.attachController(kernel.config.jobs.controllerName || 'media-core'), 'media:jobs-controller');

  // ── ③ 四个工具 + 一个 guard（工具行与卡片按钮共用 callHost）───────────
  // 同一性守卫：注册用的定义必须就是工具线那份函数（core 侧再抄一份 → 立刻判红，与字段表同一手法）
  if (kernel.tools !== TOOL_DEFS_FROM_LANE) {
    throw new Error('duplicate_tools_definition：core 自带了第二份工具定义，唯一之家是 src/tools/index.mjs');
  }
  const defs = TOOL_DEFS_FROM_LANE();
  for (const def of defs) {
    const unknown = (def.approvalActions || []).filter((a) => !APPROVAL_ACTIONS.includes(a));
    if (unknown.length) throw new Error(`BAD_SPEC: ${def.name}.approvalActions 含工具线词表之外的动作 ${unknown.join(', ')}`);
    // **整份透传**工具线的定义（含它的 input/parameters/description），core 只补两件自己的事：
    // ① `execute` 绑到 kernel 的 host 方法（注册是 core 的义务）；② `isConcurrencySafe` 显式化
    // （缺省会被宿主当成不安全 ⇒ 整条工具面被串行化）。这里**不重列字段清单** —— 重列＝第二份定义。
    ctx.effect(() => ctx.tools.register({
      ...def,
      isConcurrencySafe: def.isConcurrencySafe === true,
      execute: async (args) => kernel.callHost(def.hostMethod, args ?? {}, 'tool'),
    }), `media:tools.register(${def.name})`);
  }
  ctx.effect(() => ctx.tools.guard((exec) => {
    const name = exec?.tool ?? exec?.definition?.name;
    if (!String(name || '').startsWith('media_')) return undefined;            // 不管别人的工具
    const args = exec?.args ?? {};
    const dir = args?.spec?.delivery?.dir ?? args?.dir;
    if (typeof dir === 'string' && (/^[/\\]/.test(dir) || dir.includes('..'))) {
      return { reason: `delivery.dir 必须是工作区相对路径（收到 ${dir}）`, info: { code: 'BAD_SPEC' } };
    }
    if (name === 'media_generate' && args?.spec?.kind === 'train' && kernel.config.lease?.trainDisabled === true) {
      return { reason: 'train 档租约未启用（v1 只做 short/long），长活请拆段', info: { code: 'BAD_SPEC' } };
    }
    return undefined;
  }), 'media:tools.guard');

  // ── ④ 系统提示词慢变段（能力协商结果；注册表空必须明说空）─────────────
  ctx.systemPrompt.section({
    name: 'media-core',
    order: 720,
    interpolate: false,
    text: () => [
      '## 媒体生成（dsh-media-core）',
      kernel.capabilitiesPrompt(),
      '纪律：出网/第三方费用/删模型/起服务四类动作走确认票；不静默降级、不换后端、不静默丢参数；未观测的量报 null 不报 0。',
    ].join('\n'),
  });

  // ── boot 期注册表体检（lead 2026-12-04 裁：注册表空是**配置错误**，boot 期就要响亮说，
  //    不等第一次工具调用才炸）──
  // 但**默认不把 bundle 打死**：`config.providers` 允许为空（纯浏览/管资产的会话也要能起），
  // 且"注册表空 ⇒ 明说空、不换后端"是我们定的行为，`capabilitiesPrompt()` 会把它写进系统提示词。
  // 两种情形才真抛：① 白名单非空却一个都没加载成功（配了 = 要求有，配了却全挂＝配置错误）；
  // ② 显式 `config.requireProviders:true`（部署上要求"没有 provider 就别起"）。
  const wantProviders = (config.providers || []).length > 0;
  kernel.bootIssues = [];
  const assertRegistryBooted = (stage) => {
  if (!kernel.providers.size) {
    const reason = 'NO_PROVIDER：provider 注册表为空，media_generate 一律拒绝（不内置兜底后端、不偷换后端）';
    const issue = { code: 'DEPENDENCY_MISSING', reason, configProviders: config.providers || [], stage };
    // 体检会跑两次（apply 同步期 + 白名单异步加载之后）⇒ 只记一条，别把"一个配置错误"记成两条
    if (!kernel.bootIssues.some((x) => x.reason === reason)) kernel.bootIssues.push(issue);
    log('error', `media-core boot：${issue.reason}（config.providers=${JSON.stringify(issue.configProviders)}）`);
    if (wantProviders || config.requireProviders === true) {
      throw new Error(`${issue.code}: ${issue.reason}${wantProviders ? '；但 config.providers 明确配了 ' + issue.configProviders.join('/') + ' ⇒ 配置错误，拒绝启动' : ''}`);
    }
    log('warn', `media-core boot(${stage})：注册表空但 config.providers 也为空 ⇒ 继续启动，工具面照常注册，generate 会明确拒绝（明说空、不换后端）`);
  }
  };

  // ── provider 白名单加载（core 主动 import；失败只记日志，注册表保持空）──
  // 白名单条目两种形状：
  //   · 字符串 ＝ 裸模块路径（无 opts；工厂必须能零参构造，如 comfyui 自带默认 baseUrl）
  //   · `{ spec|module, opts }` ＝ 模块路径 + 工厂 opts（如 music 的 `{ baseUrl }`）
  // 工厂解析只认 `createProvider ?? createCloudProvider ?? default` 三个名字（各 provider 模块
  // 以 `createProvider` 别名导出自己的工厂）；解析不到工厂**响亮拒**该条目，绝不把 undefined
  // 塞进 registerProvider（那会抛 provider_shape，被 catch 吞成"注册表静默保持空"）。
  ctx.effect(() => {
    let dead = false;
    (async () => {
      for (const entry of config.providers || []) {
        const spec = typeof entry === 'string' ? entry : (entry?.spec ?? entry?.module ?? null);
        const opts = typeof entry === 'string' ? {} : (entry?.opts ?? {});
        if (!spec) {
          log('warn', `provider 白名单条目缺 spec/module：${JSON.stringify(entry)}（跳过，绝不换后端顶上）`);
          continue;
        }
        try {
          const mod = await import(spec);
          const factory = mod.createProvider ?? mod.createCloudProvider ?? mod.default;
          if (typeof factory !== 'function') {
            log('warn', `provider ${spec} 没解析到工厂（找过 createProvider/createCloudProvider/default）：该模块须以 createProvider 别名导出工厂（跳过，绝不静默）`);
            continue;
          }
          const provider = factory(opts);
          kernel.registerProvider(provider);
        } catch (e) {
          log('warn', `provider ${spec} 加载失败：${e?.message || e}（注册表保持不含它，绝不换后端顶上）`);
        }
      }
      // 白名单加载**跑完之后**再体检：否则异步 import 还没落地就误判成"注册表空"
      assertRegistryBooted('providers-loaded');
    })().catch((e) => log('warn', `provider 加载异常：${e?.message || e}`));
    return () => { dead = true; void dead; };
  }, 'media:providers');
  assertRegistryBooted('apply');

  // ── boot reconcile（未知态 → orphan_suspect，保留 externalId/endpoint/refPaths）──
  ctx.effect(() => {
    let cancelled = false;
    const t = setTimeout(() => {
      if (cancelled) return;
      kernel.reconcileRuns({}).then((r) => {
        log('info', `boot reconcile：reconciled=${r.reconciled} orphan_suspect=${r.orphan_suspect.length} 租约回收=${r.leasesReclaimed.length} 丢字段=${r.lostFields.length}`);
        if (r.lostFields.length) log('warn', `reconcile 丢字段（必须为空）：${r.lostFields.join(', ')}`);
      }).catch((e) => log('warn', `reconcile 失败：${e?.message || e}`));
    }, 0);
    return () => { cancelled = true; clearTimeout(t); };
  }, 'media:boot-reconcile');

  // ── M2-02 / §2.6a：refPaths TTL 清扫器 —— boot 扫一轮；配了 sweepIntervalMs 才常驻 ──
  // fail-closed：删除出口（refDelete）未注入 ⇒ sweep 抛 DEPENDENCY_MISSING，这里只记日志
  // **不替它兜底删任何东西**（宁可拒也不误删）；清扫本身出错也只记日志，不把 bundle 打死。
  ctx.effect(() => {
    let cancelled = false;
    const runSweep = (why) => {
      kernel.refTtl.sweep({ actor: 'core' }).then((r) => {
        log('info', `refTTL sweep(${why})：scanned=${r.scanned} due=${r.due} purged=${r.purged} denied=${r.denied} failed=${r.failed}`);
        if (r.denied || r.failed) log('warn', `refTTL sweep(${why}) 有拒删/失败：denied=${r.denied} failed=${r.failed}（详见 purge 事件，不许静默）`);
      }).catch((e) => {
        // DEPENDENCY_MISSING（删除出口未注入）是**预期内的拒**，其余才值得响亮报
        log(e?.code === 'DEPENDENCY_MISSING' ? 'info' : 'error', `refTTL sweep(${why}) 拒跑：${e?.code || ''} ${e?.message || e}`);
      });
    };
    const t = setTimeout(() => { if (!cancelled) runSweep('boot'); }, 0);
    const intervalMs = Number(config.refTtl?.sweepIntervalMs);
    const iv = Number.isFinite(intervalMs) && intervalMs > 0 ? setInterval(() => { if (!cancelled) runSweep('interval'); }, intervalMs) : null;
    return () => { cancelled = true; clearTimeout(t); if (iv) clearInterval(iv); };
  }, 'media:ref-ttl-sweep');

  // ── 媒体路由（§2.8）：默认关闭。Range/206 要等 M1 前置实测，实测不过只整取，**不许假装支持 206** ──
  if (config.webServer?.enabled) {
    const routePath = config.webServer.path || '/media/objects/';
    ctx.effect(() => ctx.webServer.register({
      kind: 'prefix',
      path: routePath,
      // resource 自己算 Content-Type/Content-Length/ETag/Cache-Control；ETag 用 assetId，内容寻址给长命中
      resource: async (req) => {
        const assetId = decodeURIComponent(String(req?.url || '').slice(routePath.length).split('?')[0]);
        const m = await kernel.store.manifestsTable().get(assetId);
        if (!m) return new Response('not found', { status: 404 });
        await kernel.publishGate.assertAssetVisibleTo({ manifest: m, peer: req?.peer ?? {} });   // 档位齐 ≠ 免校验
        const file = kernel.persist.objectPath(assetId);
        if (!fs.existsSync(file)) return new Response('missing object', { status: 410 });
        const buf = fs.readFileSync(file);
        const etag = `"${assetId}"`;
        if (req?.headers?.['if-none-match'] === etag) return new Response(null, { status: 304, headers: { etag } });
        const headers = { 'content-type': m.mime || 'application/octet-stream', 'content-length': String(buf.length), etag, 'cache-control': 'public, max-age=31536000, immutable' };
        const range = computeRange(buf, req?.headers?.range, config.webServer.supportsRange === true);
        if (range) {
          // 只有 supportsRange 且带 Range 头才走 206（computeRange 对未实测/无头一律返回 null ⇒ 整取）；
          // 宁可不给拖动，也不假装支持 206（§2.8）。切片逻辑抽在 src/web-range.mjs，判据测的就是这份真实现。
          return new Response(range.slice, { status: range.status, headers: { ...headers, 'content-length': String(range.contentLength), 'content-range': range.contentRange } });
        }
        return new Response(buf, { status: 200, headers });
      },
    }), 'media:webServer.route');
  }

  log?.('info', `media-core ready：domains=6 providers=${kernel.providers.size} telemetry=${config.telemetry?.enabled === true ? 'on' : 'off(默认)'}`);

  // ── cordis Fiber 返回值约定（本文件最关键的一条，勿改回 `return kernel`）────────────
  // apply 是 async ⇒ 返回值是 Promise ⇒ cordis Fiber._execute 走 `"then" in effect` 分支，
  // 对 resolve 值调 safeCollect（cordis/lib/index.js）：**只接受函数或 null/undefined**，
  // 普通对象当场 `throw TypeError("Invalid effect")`。直接 `return kernel`（普通对象）就是
  // 这条炸的——所有 effect 都成功、错误却在 apply 返回时出现，正是 Promise resolve 成 kernel
  // 后被 safeCollect 拒绝。
  // 解法：返回一个**空函数载体**，把 kernel 的可枚举属性挂上去。cordis 把它收集为 no-op
  // disposer（卸载时调用返回 undefined，干净）；判据 `await mod.apply()` 拿到的仍是带
  // .providers/.registerProvider/.capabilitiesPrompt 的对象。kernel 方法全是闭包式（不用
  // this，见 src/core/kernel.mjs），Object.assign 复制安全。
  const kernelHandle = () => {};
  Object.assign(kernelHandle, kernel);
  return kernelHandle;
}

/**
 * `$DSH_HOME/media/{objects,temp}` + 工作区。
 * （未验证）宿主是否暴露 DSH_HOME 的正式 accessor：先试 `ctx.storage`，再退 `process.env.DSH_HOME`，
 * 最后退 `os.homedir()/.deepseek-harness` —— 三条都试不到就明确报错，**不悄悄写到别处**。
 */
function resolveHome(ctx, config, log) {
  const root = config.mediaRoot
    ? path.resolve(config.mediaRoot.replace(/^~(?=$|\/|\\)/, os.homedir()))
    : (() => {
      const fromStorage = typeof ctx.storage?.rootDir === 'function' ? ctx.storage.rootDir() : (typeof ctx.storage?.path === 'function' ? ctx.storage.path() : null);
      if (fromStorage) return path.join(String(fromStorage), 'media');
      if (process.env.DSH_HOME) return path.join(process.env.DSH_HOME, 'media');
      return path.join(os.homedir(), '.deepseek-harness', 'media');
    })();
  const home = { root, objects: path.join(root, 'objects'), temp: path.join(root, 'temp'), workspace: process.env.DSH_WORKSPACE || process.cwd() };
  for (const d of [home.objects, home.temp]) fs.mkdirSync(d, { recursive: true });
  log?.('info', `media home=${home.root} objects=${home.objects}`);
  return home;
}
