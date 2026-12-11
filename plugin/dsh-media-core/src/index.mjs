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
import { LICENSE_ENUM } from './core/manifest.mjs';
import { createFfprobeProbe } from './core/probe-ffprobe.mjs';
import { createRefDeleteChannel } from './core/ref_delete.mjs';
import { createWorkerChannel } from './worker/channel.mjs';
import { EgressGate } from './worker/egress.mjs';
import { computeRange } from './web-range.mjs';
// P1-3（2026-12-08）：面板数据 HTTP 后备通道的纯逻辑半（判据同测真实现）。
import { makePanelNodeHandler, panelAuthOf } from './core/panel-route.mjs';
// P1 评审回环（2026-12-07）：review 面（参数保真/配额闸/回灌计划）+ 评审卡 host 半 + reflow 钩子。
import { createReviewSurface } from './core/review.mjs';
import { createMediaReviewKind, createReflowHook } from './cards.mjs';
// 四工具的**声明与 schema 从工具线 import**（§1 单向依赖：core 只注册与消费，不是定义的家）。
import { toolDefinitions as TOOL_DEFS_FROM_LANE, APPROVAL_ACTIONS } from './tools/index.mjs';
import { createLedgers } from './ledgers/index.mjs';
import { DOMAIN_SPECS } from './core/domains.mjs';
import { openDomains } from './core/storage-adapter.mjs';
// 2026-12-11「开箱可配置」：内置 provider 类型目录 + 已知权重目录（纯数据）。
// GUI 配置表单从目录选类型/模型，不再要求用户手抄内部模块路径与 64hex sha。
import { catalogSnapshot, findKnownModel } from './provider-catalog.mjs';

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
  // 2026-12-09 W4：scenes 域独立开（DOMAIN_SPECS 六域 spec 一字不动；场景态另落 media_scenes）。
  const SCENES_SPEC = { scenes: { name: 'media_scenes', version: 1, layout: 'per-record', global: { seq: 0 }, tables: ['scenes'] } };
  const { domains: scenesDomains, dispose: closeScenes } = await openDomains(ctx, SCENES_SPEC, log);
  ctx.effect(() => closeScenes, 'media:scenes-domain');
  domains.scenes = scenesDomains.scenes;
  const ledgers = createLedgers({ domains, clock: () => Date.now(), log, telemetry: config.telemetry?.enabled === true });
  const home = resolveHome(ctx, config, log);

  // ── 出网唯一出口（M0-07 接线，lead 2026-12-06 裁）────────────────────────
  // 设计文档 :54 说的 `lib/egress.js` 落地为 `src/worker/egress.mjs`（EgressGate 规则表）
  // ＋ `src/worker/channel.mjs`（worker 子进程通道）。kernel.egress 消费的是 channel 返回面
  // （http/download/sseOpen/cancel/authAcquire 同形），未注入 ⇒ makeProviderCtx 一律
  // EGRESS_DENIED（不 fallback 裸 fetch）。allowlist 从 config.providers 白名单的 opts.baseUrl
  // 派生（单一事实源：白名单加载哪个 provider，就只放行哪个 origin；requireAllowlist=true
  // fail-closed，未登记 origin 一律拒）。worker 通道懒起（首次请求才 spawn），创建零开销。
  const egressAllowlist = (() => {
    const out = [];
    for (const entry of config.providers || []) {
      const opts = typeof entry === 'string' ? {} : (entry?.opts ?? {});
      const base = typeof opts.baseUrl === 'string' ? opts.baseUrl : null;
      if (!base) continue;
      try {
        const origin = new URL(base).origin;
        if (!out.some((a) => a.origin === origin)) out.push({ origin, enabled: true });
      } catch { /* baseUrl 形状不合由工厂自己响亮拒，这里只收合法的 origin */ }
    }
    return out;
  })();
  const egressAudit = (e) => {
    // 审计落 $DSH_HOME/media/temp（home.temp 已建）；写失败只记日志，绝不影响放行结论
    try { fs.appendFileSync(path.join(home.temp, 'egress-audit.ndjson'), JSON.stringify(e) + '\n'); } catch { /* 落盘失败不改业务结论 */ }
  };
  // 功能 B（2026-12-07）：GUI 新增 provider 的 baseUrl origin 运行时追加进 allowlist。
  // EgressGate 的 allowlist 是构造时收的**同一数组引用**（this.allowlist = allowlist），
  // push 即时生效。**只增不删**：撤放行仍要改文件重启（GUI 不做减法放行，防误操作放开口子）。
  const addEgressOrigin = (baseUrl) => {
    if (typeof baseUrl !== 'string') return null;
    try {
      const origin = new URL(baseUrl).origin;
      if (!egressAllowlist.some((a) => a.origin === origin)) {
        egressAllowlist.push({ origin, enabled: true });
        log('info', `egress allowlist 追加：${origin}（GUI 登记的 provider baseUrl）`);
      }
      return origin;
    } catch { return null; }
  };
  // 功能 C（2026-12-07）：受管服务行形状（boot 播种与 GUI saveProvider/removeProvider 唯一之家）。
  // provider 后端注册成功 ⇒ media_services 表落一行（ServicesPanel 的数据源；controlService
  // 起停也按 id/provider 对这张表找目标）。诚实纪律：running=null＝未探测＝未知（面板渲染
  // "未知"，不编数）；lanes 无实测语义 ⇒ null；containment 一律 'unverified'（POSIX 整组
  // 托管未接线、Windows Job 未实测——与 kernel.mjs controlService 的口径一致，不夸大）。
  const serviceRow = (name, baseUrl, launch = null) => ({
    id: name, provider: name, running: null,
    endpoint: baseUrl == null ? null : String(baseUrl),
    lanes: null,
    observationOnly: (config.observationOnlyServices || []).includes(name),
    // launch 在场 ⇒ mode=managed（supervisor 可起停）；缺席 ⇒ external（只连已有端点）。
    // containment：managed ＋ POSIX supervisor 在册 ⇒ 'posix-process-group'（整组终止已落地）；
    // 其余一律 'unverified'（不夸大）。
    containment: launch ? 'posix-process-group' : 'unverified',
    ...(launch ? { mode: 'managed', launch } : {}),
    updatedAt: kernel.clock(),
  });
  const egressGate = new EgressGate({ allowlist: egressAllowlist, requireAllowlist: true, audit: egressAudit });
  const workerChannel = createWorkerChannel({
    home, tempDir: home.temp, noNet: config.noNet === true,
    egress: egressGate, audit: egressAudit,
    logSink: logSink ? { write: (level, text) => logSink[level]?.(`media-core: ${text}`) } : null,
  });

  // ── 合规/授权来源（kernel 契约：`complianceResolver`——确认票＋凭据，agent 无法自签）──
  // 设计语义（accept-impl/core.mjs 头注）：真宿主里来自 `ctx.credentials` + 卡片确认。
  // 本部署的"卡片确认"＝ media_generate 的确认票（出网＋第三方费用，用户批准＝生成物可存储/渲染）：
  //   · granted     —— 票批了才算授权（没批到不了 persist 这步，这里再核一道是 belt-and-braces）
  //   · scope       —— store/render（生成物落库与渲染）
  //   · evidenceRef —— 指向票账本（kernel.tickets，票面含 spec/provider/estimate，可追溯）
  //   · aiLabel     —— 恒 true（AI 生成物必须标注，这不是裁量）
  //   · license*    —— 许可事实来自部署面 config.models[].licenseUsage（人工核过权重许可后登记，
  //                     按 bits.lineage.modelSha 对表取值）；config 没登记 ⇒ 'unknown'（枚举合法值，
  //                     honest 不编；publish 闸门对 unknown/missing 一律拒，这是 Q11 的设计行为）。
  // 票没批/账本没接 ⇒ 响亮 throw（fail-closed，不替用户签授权、不静默出空 compliance）。
  // sha256 → 许可事实（seed 循环同批构建；只收 LICENSE_ENUM 合法值，非法值响亮 warn 后按未登记处理）
  const licenseBySha = new Map();
  const complianceResolver = ({ run, bits } = {}) => {
    // 票批没批以账本为准：consume() 只对批过的票设置 consumedAt（拒批的票走不到这）。
    // 没有票 id / 票没被消费 ⇒ 授权没发生 ⇒ 响亮拒（fail-closed，不替用户签授权）。
    // 票 id 由工具线放在 run 块里（tools/index.mjs assemble 调用的 run.ticketId）。
    const ticketId = run?.ticketId ?? null;
    const rec = ticketId ? kernel.tickets?.peek?.(ticketId) : null;
    if (!rec || rec.consumedAt == null) {
      throw new Error(`CONSENT_MISSING: complianceResolver 拿不到已消费的确认票（ticketId=${ticketId ?? '无'}）⇒ 授权未发生，拒绝出合规块`);
    }
    const modelSha = bits?.lineage?.modelSha ?? null;
    const lic = modelSha ? licenseBySha.get(modelSha) ?? null : null;
    return {
      aiLabel: true, watermark: false,
      licenseModel: lic ? lic.licenseUsage : 'unknown',
      licenseUsage: lic ? lic.licenseUsage : 'unknown',
      licenseEvidence: lic ? { source: lic.licenseSource ?? 'config.models', modelSha } : null,
      music: [],   // 未实测许可＝unknown（枚举合法值，honest 不填占位）
      consent: {
        granted: true, scope: ['store', 'render'],
        evidenceRef: `ticket:${rec.id}`,
        grantedAt: rec.consumedAt, revokedAt: null,
      },
      visibility: 'private', ttlMs: null, purgedAt: null,
    };
  };

  // ── 内核（闸门/状态机/租约/配额/准入的真身都在 src/core/**）───────────
  const kernel = createMediaKernel({
    home, domains, log,
    ledgers: ledgers.asCoreStore(),                      // 契约只吃 `asCoreStore()` 的产物（壳自足才算契约，缺成员由 createStore 直接判红）
    // 2026-12-08：接上宿主 ffprobe 实测探针（此前缺席 ⇒ 全 manifest NO_PROBE 欠报）。
    // ffprobe 缺席时探针自回 PROBE_FAILED/NO_PROBE notes，闸门照旧放行"null + 说明"。
    probeMedia: createFfprobeProbe(home.temp),
    providers: [],                                     // 下面按白名单异步加载（不静态 import 未落地的包）
    complianceResolver,
    approval: ctx.approval ? {
      requests: [],
      decide: async (ticket) => {
        // 宿主契约（cordis_inspect 实测）：ApprovalRequest = {agent, toolName, callId?, reason?, signal?}，
        // request() 首行读 req.agent.session——缺 agent 直接 TypeError（2026-12-06 live 实证）。
        // agent 由工具执行边界穿线进来（execute(args, exec) → callHost → meta → detail）。
        // 没有 agent（卡片按钮/非工具调用）⇒ 宿主无处审计、无 UI 可路由 ⇒ fail-closed 拒，不硬调。
        if (!ticket.agent) return false;
        const outcome = await ctx.approval.request({
          agent: ticket.agent,
          toolName: ticket.tool ?? 'media-core',
          ...(ticket.callId ? { callId: ticket.callId } : {}),
          ...(ticket.reason ? { reason: ticket.reason } : {}),
          ...(ticket.signal ? { signal: ticket.signal } : {}),
        });
        // 宿主词表：'allowed-once' 是唯一授权；rejected/cancelled/unavailable 一律拒。
        // 旧版只认 true/approved/decision:'allow'，会把 'allowed-once' 误判成拒绝（用户点了确认仍 EGRESS_DENIED）。
        return outcome === 'allowed-once';
      },
    } : null,
    config: {
      quota: config.quota, compute: config.compute, jobs: config.jobs,
      persist: config.persist, telemetry: config.telemetry,
      exemptLocal: config.exemptLocal === true,
    },
    // M2-02 / §2.6a：refPaths TTL 清扫器的删除唯一出口。本部署（ACE-Step 原生 API 无删声纹端点、
    // 参考音频/产物都是本机文件）走**本地 realpath 复核**通道（src/core/ref_delete.mjs）：
    // 只删登记那条路径本身（symlink 删 symlink，绝不 realpath 解析到目标再删），白名单判定复用
    // ref_ttl 的 withinEngineRoots，ENOENT 幂等成功。缺席时 sweep 整轮拒（DEPENDENCY_MISSING），
    // 绝不 fallback 到 fs.rmSync。
    refDelete: createRefDeleteChannel({ servicesTable: () => kernel.store.servicesTable().entries() }).deleteRefFile,
  });
  KERNELS.set(ctx, kernel);
  // ── 2026-12-09 W4：media_scene 工具面由 kernel 自建（sceneSurface 进 kernel.HOST/hostMethods、
  // callHost 拦截 'scene'，见 kernel.mjs）；这里只留装配注释不重复包装。
  // scenes 域缺席 ⇒ kernel 不建 sceneSurface（kernel 已 warn，不假注册）。
  // egress 注入必须在 kernel 创建之后（makeProviderCtx 读 kernel.egress?.http）；
  // dispose 经 ctx.effect 在插件卸载时收通道（worker 子进程随进程退出兜底，LIVE_REAPERS）。
  kernel.egress = workerChannel;
  ctx.effect(() => () => workerChannel.dispose('plugin-dispose'), 'media:egress-channel');

  // ── P2（2026-12-07）：fleet 生产装配 + 显存准入注入 ────────────────────────
  // M1 线已把 fleet 真实现落地（src/fleet/**，m1_fleet 验收在跑），但生产装配缺席——
  // kernel.fleet=null ⇒ media_service 写操作一律"fleet 未注入"。这里补缝：
  //   · createProdFleet 包 kernel.egress（出网唯一出口）成 fleet transport，台账用
  //     kernel.store 的 services/egress_log 表（与 media_service list 同一本账）；
  //   · supervisor **故意不注入**（Lane C 整组托管未落地）⇒ start/stop/restart 响亮拒、
  //     logs 诚实回"读不到"，不拼 taskkill 装已实现；
  //   · admission（显存准入四级链观测器）经 kernel.setAdmission 晚注入 ⇒ generate 的
  //     提交闸拿到它；观测源＝nvidia-smi CLI（GB10 报 [N/A] ⇒ 自动降级 unobserved 串行）。
  // 装配失败**响亮落日志**（kernel.fleet 保持 null ⇒ 写操作照旧明说"未注入"），不静默装成已实现。
  try {
    const { createProdFleet } = await import('./core/fleet-prod.mjs');
    const { fleet, admission } = createProdFleet({ kernel, log, noNet: config.noNet === true });
    kernel.fleet = fleet;
    kernel.setAdmission(admission);
    log('info', 'P2 fleet 生产装配完成（kernel.fleet 在册；supervisor 缺席 ⇒ 起停/日志面诚实拒）');
  } catch (e) {
    log('error', `P2 fleet 生产装配失败（kernel.fleet 保持 null ⇒ media_service 写操作照旧明说"未注入"）：${e?.message || e}`);
  }

  // ── 功能 B（2026-12-07）：图形化配置层 kernel.configApi ────────────────────
  // 真值源＝media_config 域（entries 表按 `${kind}:${name}` 存登记；global.credentialKeys
  // 只存凭据键名，密钥本体走 ctx.credentials，永不落盘明文）。GUI「保存」＝写域＋当场
  // registerProvider/seedModels（免重启）；启动时域优先、cordis.patch.yml 兜底引导
  // （引导逻辑在下方 loadProviders 段，读同一份 configApi）。
  // 凭据服务缺席 ⇒ set/unset 响亮拒（DEPENDENCY_MISSING），不假装修好了。
  const configDomain = domains.config ?? null;
  const configEntries = () => (configDomain ? configDomain.table('entries') : null);
  const configGlobal = () => (configDomain ? configDomain.global : null);
  const credService = () => (typeof ctx.reflect?.get === 'function' ? ctx.reflect.get('credentials', false) : undefined);
  // 2026-12-11：模型登记唯一入口（saveModel 与 saveProvider 的已知权重目录自动登记共用）：
  // media_models 表（persist④ 对账源）＋ licenseBySha ＋ media_config 域，三处同写。
  // 无许可事实 ⇒ licenseBySha 删旧键（重登记降级为 unknown 时不许留旧许可冒充）。
  const registerModelRecord = async (rec) => {
    await kernel.seedModels([rec]);
    if (rec.licenseUsage) licenseBySha.set(rec.sha256, { licenseUsage: rec.licenseUsage, licenseSource: rec.licenseSource ?? null });
    else licenseBySha.delete(rec.sha256);
    const t = configEntries();
    if (t) await t.put(`model:${rec.sha256}`, { kind: 'model', ...rec, updatedAt: kernel.clock() });
  };
  kernel.configApi = {
    /** 列出全部登记（provider/model）＋凭据键名（只报 configured 态，不回显密钥）。 */
    async list() {
      const t = configEntries();
      const entries = t ? await t.entries() : [];
      const providers = [];
      const models = [];
      for (const [key, rec] of entries) {
        if (rec?.kind === 'provider') providers.push({ name: rec.name, spec: rec.spec ?? null, opts: rec.opts ?? {}, updatedAt: rec.updatedAt ?? null });
        else if (rec?.kind === 'model') models.push({ model: rec.model ?? rec.name, sha256: rec.sha256 ?? null, bytes: rec.bytes ?? null, source: rec.source ?? null, licenseUsage: rec.licenseUsage ?? null, licenseSource: rec.licenseSource ?? null, updatedAt: rec.updatedAt ?? null });
      }
      const g = configGlobal ? await configGlobal().get() : null;
      const credKeys = Array.isArray(g?.credentialKeys) ? g.credentialKeys : [];
      const creds = [];
      const cs = credService();
      for (const ref of credKeys) {
        let configured = false;
        try { configured = cs ? (await cs.describe(ref)).configured === true : false; } catch { /* 读失败按未配置报，不编数 */ }
        creds.push({ ref, configured });
      }
      // 注册表实况（运行时真值）：GUI 列表要能看出「登记了但没注册成功」的条目。
      const registered = [...kernel.providers.keys?.() ?? []];
      // 2026-12-11「开箱可配置」：内置目录随 list 下发（providerTypes/knownModels）——
      // GUI「添加 Provider/登记模型」表单的类型下拉与已知权重速填从这取数。
      // 加键安全：既有消费方（凭据卡等）各取所需，不改既有键。
      const snap = catalogSnapshot();
      return { providers, models, credentials: creds, registeredProviders: registered, domainBacked: !!t, providerTypes: snap.providerTypes, knownModels: snap.knownModels };
    },
    /**
     * 已注册能力清单（GUI 创作页签真值源，2026-12-07）：kind/provider 下拉从
     * 注册表派生，客户端不再写死类型清单；provider 保存/摘除即时反映（免重启）。
     */
    async capabilities() {
      const caps = kernel.providerCapabilities();
      // models 馈（2026-12-07）：创作面板的模型下拉从 media_models 表派生
      // （provider 声明了 'model' 参数才显示下拉；sha256 随行走，provider
      // compile 时按选定模型对账——没登记的模型到不了 persist 闸门④）。
      let models = [];
      try { models = (await kernel.store.modelsTable().entries()).map(([, v]) => v); } catch { models = []; }
      return {
        capabilities: caps,
        kinds: [...new Set(caps.map((c) => c.kind).filter(Boolean))],
        providers: [...new Set(caps.map((c) => c.provider))],
        models: models.map((m) => ({ model: m.model ?? null, sha256: m.sha256 ?? null, bytes: m.bytes ?? null })),
      };
    },
    /**
     * 生成偏好（默认优先）读（2026-12-09 主动设置入口）：与被动记忆同一真值源
     * （media_config entries 表 gen-prefs 行，键形 prefs:ses:<id>:<kind> / prefs:global:<kind>）。
     */
    async prefsGet({ kind, sessionId = null } = {}) {
      if (!kernel.prefs) throw Object.assign(new Error('DEPENDENCY_MISSING: prefs 表缺席（media_config 域未注入）'), { code: 'DEPENDENCY_MISSING' });
      const hit = await kernel.prefs.resolve({ sessionId: sessionId || null, kind: kind ? String(kind) : undefined });
      return { kind: kind ?? null, hit };
    },
    /**
     * 生成偏好（默认优先）写：主动设置默认，不依赖「先显式跑一次」。
     * 纪律：provider 归一成注册表键（内部名也认）；model 须在 media_models 登记；
     * 块体大小上限由 prefs store 把守；null 字段不覆盖旧值（合并语义）。
     */
    async prefsSet({ kind, sessionId = null, provider = null, model = null, providerParams = null, render = null, delivery = null } = {}) {
      if (!kernel.prefs) throw Object.assign(new Error('DEPENDENCY_MISSING: prefs 表缺席（media_config 域未注入）'), { code: 'DEPENDENCY_MISSING' });
      const k = String(kind ?? '').trim();
      if (!k) throw Object.assign(new Error('BAD_SPEC: prefsSet 需要 kind（video/image/music/voice/train）'), { code: 'BAD_SPEC' });
      let prov = provider == null ? null : String(provider).trim();
      if (prov) {
        let canonical = null;
        for (const [key, p] of kernel.providers.entries()) {
          if (key === prov || p?.provider?.name === prov || p?.name === prov) { canonical = key; break; }
        }
        if (!canonical) throw Object.assign(new Error(`BAD_SPEC: provider「${prov}」不在注册表（现有：${[...kernel.providers.keys()].join(', ')}）`), { code: 'BAD_SPEC' });
        prov = canonical;
      }
      if (model != null) {
        const want = String(model).trim();
        const rows = (await kernel.store.modelsTable().entries()).map(([, v]) => v);
        if (!rows.some((x) => x && (x.model === want || x.name === want))) {
          throw Object.assign(new Error(`BAD_SPEC: model「${want}」不在 media_models 登记（候选：${rows.map((x) => x?.model).filter(Boolean).join(', ')}）`), { code: 'BAD_SPEC' });
        }
        model = want;
      }
      const saved = await kernel.prefs.remember({ sessionId: sessionId || null, kind: k, provider: prov, model, providerParams, render, delivery });
      return { saved, key: sessionId ? `prefs:ses:${sessionId}:${k}` : `prefs:global:${k}`, provider: prov, model };
    },
    /**
     * 保存 provider 登记：写域＋当场 import()+registerProvider（免重启）。
     * 形状不合响亮拒（BAD_SPEC）；import/工厂失败如实报 error，域里**不落**半条登记
     * （先判后动：注册成功才写域，与 persist/publish 闸门同一纪律）。
     */
    async saveProvider({ name, spec, opts } = {}) {
      const key = String(name ?? '').trim();
      const mod = String(spec ?? '').trim();
      if (!key || !mod) throw Object.assign(new Error('BAD_SPEC: saveProvider 需要 name 与 spec'), { code: 'BAD_SPEC' });
      const entryOpts = opts && typeof opts === 'object' ? opts : {};
      // 与 boot 加载同一条路：import(spec) → createProvider ?? createCloudProvider ?? default → factory(opts)。
      const loaded = await import(mod);
      const factory = loaded.createProvider ?? loaded.createCloudProvider ?? loaded.default;
      if (typeof factory !== 'function') throw Object.assign(new Error(`provider ${mod} 没解析到工厂（createProvider/createCloudProvider/default）`), { code: 'BAD_SPEC' });
      // opts.model 与模型登记对得上 ⇒ 注入 modelSha（与 boot 同一规则，真值只在模型登记一处）。
      // 2026-12-11「开箱可配置」：未登记但命中**已知权重目录** ⇒ 按目录事实自动登记
      // （sha256/bytes/许可是目录注记里实测/核定过的文件身份事实，与部署者手填同源），
      // 再注入 modelSha——GUI「选类型＋点模型＝一步到位」。目录也没有 ⇒ 不编数，
      // provider 如实 unobserved（persist④ 会响亮拒落，不静默）。
      const modelsT = kernel.store.modelsTable();
      let modelAutoRegistered = null;
      if (entryOpts.model && !entryOpts.modelSha) {
        const mRec = await modelsT.get(entryOpts.model);
        if (mRec?.sha256) entryOpts.modelSha = mRec.sha256;
        else {
          const known = findKnownModel(String(entryOpts.model).trim());
          if (known) {
            const rec = { model: known.model, sha256: known.sha256, bytes: Number.isFinite(Number(known.bytes)) ? Number(known.bytes) : null, source: known.source, ...(known.licenseUsage ? { licenseUsage: known.licenseUsage, licenseSource: known.licenseSource ?? null } : {}) };
            await registerModelRecord(rec);
            entryOpts.modelSha = rec.sha256;
            modelAutoRegistered = rec.model;
            log('info', `configApi.saveProvider：模型「${rec.model}」按已知权重目录自动登记（${rec.sha256.slice(0, 14)}…）——sha/许可事实取自目录注记`);
          }
        }
      }
      const provider = factory(entryOpts);
      kernel.registerProvider(provider, { name: key });
      // 出网放行：GUI 新增 provider 的 baseUrl 必须进 egress allowlist（fail-closed 不放松，
      // 只**增**不删——删 allowlist 条目仍要改文件重启，GUI 不做减法放行）。
      addEgressOrigin(entryOpts.baseUrl);
      // 功能 C：GUI 登记即时落受管服务表（services 页签免重启可见；controlService 起停同表对目标）。
      // launch 在场（GUI 填了 command/readyProbe）⇒ mode=managed ⇒ supervisor 可起停。
      await kernel.seedServices([serviceRow(key, entryOpts.baseUrl, entryOpts.launch || null)]);
      const t = configEntries();
      if (t) await t.put(`provider:${key}`, { kind: 'provider', name: key, spec: mod, opts: entryOpts, updatedAt: kernel.clock() });
      log('info', `configApi.saveProvider：${key} 已登记并即时注册（${mod}）`);
      return { ok: true, name: key, spec: mod, modelAutoRegistered };
    },
    /** 删除 provider：摘注册表＋删域登记（幂等；baseUrl 的 allowlist 条目不回收——见上注）。 */
    async removeProvider({ name } = {}) {
      const key = String(name ?? '').trim();
      if (!key) throw Object.assign(new Error('BAD_SPEC: removeProvider 需要 name'), { code: 'BAD_SPEC' });
      kernel.unregisterProvider(key);
      // 功能 C：受管服务行同步摘除（services 页签/controlService 目标表与注册表同进退）。
      await kernel.store.servicesTable().delete(key);
      const t = configEntries();
      const had = t ? await t.delete(`provider:${key}`) : false;
      log('info', `configApi.removeProvider：${key}（注册表摘除=${!!had || !kernel.providers.has?.(key)}）`);
      return { ok: true, name: key };
    },
    /** 保存模型登记：写 media_models 表（persist④ 的对账源）＋ licenseBySha ＋ media_config 域。 */
    async saveModel({ model, sha256, bytes, source, licenseUsage, licenseSource } = {}) {
      const name = String(model ?? '').trim();
      const sha = String(sha256 ?? '').trim();
      if (!name || !/^sha256:[0-9a-f]{64}$/.test(sha)) throw Object.assign(new Error('BAD_SPEC: saveModel 需要 model 与 sha256:<64hex>'), { code: 'BAD_SPEC' });
      const lic = licenseUsage == null ? null : String(licenseUsage);
      if (lic != null && !LICENSE_ENUM.includes(lic)) throw Object.assign(new Error(`BAD_SPEC: licenseUsage=${lic} 不在枚举 ${LICENSE_ENUM.join('|')}`), { code: 'BAD_SPEC' });
      const rec = { model: name, sha256: sha, bytes: Number.isFinite(Number(bytes)) ? Number(bytes) : null, source: source ? String(source) : 'config', ...(lic ? { licenseUsage: lic, licenseSource: licenseSource == null ? null : String(licenseSource) } : {}) };
      await registerModelRecord(rec);
      log('info', `configApi.saveModel：${name}（${sha.slice(0, 14)}…）已登记`);
      return { ok: true, model: name, sha256: sha };
    },
    /** 删除模型登记：media_models 表＋licenseBySha＋域。 */
    async removeModel({ model, sha256 } = {}) {
      const name = String(model ?? '').trim();
      const sha = String(sha256 ?? '').trim();
      if (!name && !sha) throw Object.assign(new Error('BAD_SPEC: removeModel 需要 model 或 sha256'), { code: 'BAD_SPEC' });
      let targetSha = sha;
      if (!targetSha && name) {
        const mRec = await kernel.store.modelsTable().get(name);
        targetSha = mRec?.sha256 ?? null;
      }
      if (targetSha) {
        await kernel.removeModel(targetSha);
        licenseBySha.delete(targetSha);
      }
      const t = configEntries();
      if (t) await t.delete(`model:${targetSha || name}`);
      log('info', `configApi.removeModel：${name || targetSha}`);
      return { ok: true };
    },
    /** 写凭据：值只进 ctx.credentials（宿主密钥库），域里只记键名。UI 永不回显本体。 */
    async setCredential({ ref, value } = {}) {
      const key = String(ref ?? '').trim();
      if (!key || typeof value !== 'string' || value.length === 0) throw Object.assign(new Error('BAD_SPEC: setCredential 需要 ref 与非空 value'), { code: 'BAD_SPEC' });
      const cs = credService();
      if (!cs || typeof cs.set !== 'function') throw Object.assign(new Error('DEPENDENCY_MISSING: credentials 服务缺席，无法写凭据'), { code: 'DEPENDENCY_MISSING' });
      await cs.set(key, value);
      const g = configGlobal();
      if (g) {
        const cur = await g.get();
        const keys = Array.isArray(cur?.credentialKeys) ? cur.credentialKeys : [];
        if (!keys.includes(key)) await g.set({ ...cur, credentialKeys: [...keys, key] });
      }
      log('info', `configApi.setCredential：${key} 已写入（域只记键名）`);
      return { ok: true, ref: key };
    },
    /** 清凭据：credentials.unset ＋ 域里删键名。 */
    async unsetCredential({ ref } = {}) {
      const key = String(ref ?? '').trim();
      if (!key) throw Object.assign(new Error('BAD_SPEC: unsetCredential 需要 ref'), { code: 'BAD_SPEC' });
      const cs = credService();
      if (cs && typeof cs.unset === 'function') await cs.unset(key);
      const g = configGlobal();
      if (g) {
        const cur = await g.get();
        const keys = Array.isArray(cur?.credentialKeys) ? cur.credentialKeys : [];
        await g.set({ ...cur, credentialKeys: keys.filter((k) => k !== key) });
      }
      log('info', `configApi.unsetCredential：${key}`);
      return { ok: true, ref: key };
    },
    /**
     * P1-8（2026-12-08）：fleet 成员清单快照（Settings fleet 页真取数，替代 data:null 摆设）。
     * 只读：不探测、不起停（probe/lifecycle 仍走 media_service 工具面）。
     * · kernel.fleet 在册 ⇒ fleet.list() 台账行（name/type/mode/endpoint/state/…）。
     * · kernel.fleet 缺席（生产装配失败响亮落日志那条路）⇒ 诚实降级读 services 登记表
     *   （与 media_service{list} 同一本账），fleet 特有字段缺省如实（reachableFrom:['unknown']、
     *   managerFamily:'unknown'、attested:null、state:'absent'）——不编探测结果。
     * · 表也读不了 ⇒ DEPENDENCY_MISSING（不吞错装空清单）。
     */
    async fleet() {
      if (kernel.fleet && typeof kernel.fleet.list === 'function') {
        return { source: 'fleet', members: await kernel.fleet.list() };
      }
      const tbl = kernel.store?.servicesTable?.();
      if (!tbl || typeof tbl.entries !== 'function') {
        throw Object.assign(new Error('DEPENDENCY_MISSING: services 表未注入（fleet 清单无从读起）'), { code: 'DEPENDENCY_MISSING' });
      }
      const members = [];
      for (const [, rec] of await tbl.entries()) {
        if (!rec || typeof rec !== 'object') continue;
        members.push({
          name: rec.name ?? rec.id ?? null, type: rec.type ?? null, mode: rec.mode ?? null,
          endpoint: rec.endpoint ?? null, state: rec.state ?? 'absent',
          enabled: rec.enabled !== false, observationOnly: rec.observationOnly === true,
          reachableFrom: rec.reachability?.reachableFrom ?? ['unknown'],
          managerFamily: rec.manager?.family ?? 'unknown', attested: rec.attest?.verdict ?? null,
        });
      }
      members.sort((a, b) => String(a.name ?? '').localeCompare(String(b.name ?? '')));
      return { source: 'services-table', members };
    },
    /**
     * P1-8（2026-12-08）：quota 快照（Settings quota 页真取数）。
     * · sessionId 缺席 ⇒ 空会话视角（blank + 默认 limits）：usedGpuMs=0 是**真空账**
     *   （该会话确实没烧过），不是"未知"——未知≠0 纪律管的是观测缺数，不是空账本。
     * · ceilingGpuMs/peakHonesty 与 quota.projection 同口径（×pauseFactor 的暂停线 +
     *   峰值实话），不另立第二套算法。
     */
    async quota({ sessionId } = {}) {
      const sid = typeof sessionId === 'string' && sessionId ? sessionId : '__panel_default__';
      const snap = await kernel.quota.snapshot(sid);
      const rec = snap ?? {};
      const limits = rec.limits ?? null;
      const ceiling = limits?.maxGpuMs ? Math.round(limits.maxGpuMs * kernel.quota.pauseFactor) : null;
      return {
        sessionId: sid,
        usedGpuMs: rec.gpuMsUsed ?? 0,
        projectedGpuMs: rec.gpuMsUsed ?? 0,
        ceilingGpuMs: ceiling,
        maxGpuMs: limits?.maxGpuMs ?? null,
        // queueWaitMs 不给：它是**每次提交**的估计输入（projection 的 estimate.queueWaitMs），
        // 不是快照存量——快照面恒 null 就是"永远未知"的摆设字段（P1-8 DoD），砍。
        paused: !!rec.paused,
        peakHonesty: ceiling == null ? '本会话未设 gpuMs 上限' : `真实峰值 ≈ ${kernel.quota.pauseFactor}× 配额（${ceiling} ms）＋ 一个最大 job 的用量：在途作业不做 hard cancel，跑完当前这一个再停`,
        limits,
      };
    },
    /**
     * 提示词理解档案（2026-12-09）：带 target（provider/model/kind）⇒ 单条解析结果；
     * 不带 ⇒ 全量清单。只读不出站。无档案 ⇒ 如实回 null（不编通用扩写冒充模型定制）。
     */
    promptGuides({ provider = null, model = null, kind = null } = {}) {
      const hasTarget = provider != null || model != null || kind != null;
      if (!hasTarget) return { guides: kernel.promptGuides.listGuides() };
      const guide = kernel.promptGuides.guideFor({ provider, model, kind });
      return { target: { provider, model, kind }, guide };
    },
  };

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
      execute: async (args, exec) => kernel.callHost(def.hostMethod, args ?? {}, 'tool', exec),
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

  // ── ③a′ P1 评审回环：review 面 + 评审卡 kind + reflow 钩子（2026-12-07）──
  // 三件套全部可选装配（reflect.get 非抛查询，与 configApi 同款纪律）：
  //   · review 面（src/core/review.mjs）：评审记录（spec 快照，内存 Map）+ reroll 参数保真
  //     （确定性 seed 换血）+ 配额闸（QuotaGuard.admit/charge，rerun:true ⇒ 日重跑上限）+
  //     回灌计划（图像直取字节/视频 ffmpeg 抽帧）。
  //   · 评审卡 kind（src/cards.mjs）：host 半 verbs 路由（accept/reroll/variation/publish/
  //     retry-with-model）。client 半（ReviewCardBody）已在 client.js（并行会话落好），
  //     两侧以 action='media.review' 对齐。actionCards 服务缺席 ⇒ 响亮跳过不假注册。
  //   · reflow 钩子：generate 成功后登记评审记录 + 产物回灌会话（image block → agent 自评）。
  //     钩子包在 kernel.callHost 外面（不改工具线一行）：generate 成功且有 agent ⇒ 回灌；
  //     回灌失败绝不影响生成结论（try/catch 全包，产物已在账本/资产库）。
  // P1-5（2026-12-08）：评审记录持久化——review 面接 media_review/records 表（写穿 + 启动
  //   hydrate 回填），重启后评审卡仍可用、reroll 不拒（__rounds 同盘，不撞 idemKey 去重）。
  //   域缺席（storageDomain 没给 review）⇒ 纯内存降级（旧语义），不假持久化。
  const reviewDomain = domains.review ?? null;
  const reviewTable = reviewDomain ? reviewDomain.table('records') : null;
  const review = createReviewSurface({ kernel, log, reviewTable });
  kernel.review = review; // remote.review 方法体与自检要用（configApi 同款挂载纪律）
  if (reviewTable) {
    try {
      const n = await review.hydrate();
      log('info', `评审记录回填：${n} 条（media_review/records）`);
    } catch (e) {
      // 域读不回来 ⇒ 响亮记日志（评审面是 reroll 保真的唯一依据，不静默当"没有记录"）；
      // 但不打死 boot——生成/看板面照常，评审面降级为"新记录可用、旧记录不可用"。
      log('error', `评审记录回填失败（评审面降级：旧记录不可用，新记录照常登记）：${e?.message || e}`);
    }
  }
  const reflow = createReflowHook({ review, attachments: ctx.attachments ?? null, log });
  // callHost 包装：只拦 generate 的成功返回做回灌，其余原样透传（四工具双射不破——
  // 包的是 kernel.callHost 这个闭包入口，不是 hostMethods 的定义面）。
  const rawCallHost = kernel.callHost;
  kernel.callHost = async (name, args, caller, exec) => {
    const out = await rawCallHost(name, args, caller, exec);
    if (name === 'generate' && out?.ok === true && out.runId && exec?.agent) {
      try {
        await reflow.onGenerateSucceeded({
          runId: out.runId, payload: out, rawSpec: args?.spec ?? args ?? {},
          agent: exec.agent, sessionId: args?.sessionId ?? null, caller,
        });
      } catch (e) {
        log('warn', `reflow 钩子失败（不影响生成结论）：${e?.message || e}`);
      }
    }
    return out;
  };
  // 评审卡 kind 注册（actionCards 可选服务：reflect.get 非抛查询，缺席明说跳过）。
  const actionCards = ctx.reflect?.get?.('actionCards', false) ?? null;
  if (actionCards && typeof actionCards.register === 'function') {
    const kind = createMediaReviewKind({ review, kernel, actionCards, log });
    ctx.effect(() => actionCards.register(kind), 'media:cards.register(media.review)');
  } else {
    log('warn', 'actionCards 服务缺席 ⇒ 评审卡 kind 未注册（明说跳过；生成/看板面不受影响）');
  }

  // ── ③b GUI 斜杠命令 /media（只读看板；user-actions.md"一个操作两个调用方"）──
  // 数据面走与四工具**同一批** Host 方法（kernel.callHost，caller='command'），不另读账本、
  // 不分叉实现。只读 list 级数据：asset{get} 会发 card_shown 曝光统计（M1-12 每卡恰 1 条，
  // 按 runId/assetId 对账）——看板读取不算卡片曝光，所以不碰 get（许可/交付明细让 agent
  // 走工具面取）。ctx.commands 缺席 ⇒ 响亮跳过（不假注册）；重名注册失败也只记日志不打死 bundle。
  if (ctx.commands) {
    const fmtTs = (ts) => (Number.isFinite(Number(ts)) ? new Date(Number(ts)).toLocaleString('sv-SE') : '未知');
    const shortId = (v) => (typeof v === 'string' && v.length > 18 ? `${v.slice(0, 18)}…` : (v ?? 'null'));
    ctx.effect(() => {
      try {
        return ctx.commands.register({
          name: 'media',
          description: '媒体台账看板（只读）：队列/资产/服务/模型一览',
          handler: async (invocation) => {
            try {
              const section = String(invocation?.rawInput || '').trim().toLowerCase();
              const sections = ['', 'all', 'queue', 'assets', 'services', 'models'];
              if (!sections.includes(section)) return { kind: 'error', text: `/media 用法：/media（全部）| /media queue | /media assets | /media services | /media models（收到：${section || '(空)'}）` };
              const want = (s) => !section || section === 'all' || section === s;
              const lines = [`媒体台账看板 · ${fmtTs(Date.now())} · 只读`];
              if (want('queue')) {
                const j = await kernel.callHost('job', { action: 'list' }, 'command', null);
                const jobs = Array.isArray(j?.jobs) ? j.jobs : [];
                lines.push(`【队列】${jobs.length} 个 run${j?.truncated ? '（列表被截断）' : ''}`);
                for (const r of jobs) lines.push(`  · ${r.runId ?? '未知'}  state=${r.state ?? '未知'}  provider=${r.provider ?? '未知'}  externalId=${shortId(r.externalId)}  更新于 ${fmtTs(r.updatedAt)}`);
                if (!jobs.length) lines.push('  （暂无 run）');
              }
              if (want('assets')) {
                const a = await kernel.callHost('asset', { action: 'list' }, 'command', null);
                const ids = Array.isArray(a?.assetIds) ? a.assetIds : [];
                lines.push(`【资产】${a?.total ?? '未知'} 条（许可/交付明细请让 agent 跑 media_asset{get}）`);
                for (const id of ids) lines.push(`  · ${id}`);
                if (!ids.length) lines.push('  （暂无资产）');
              }
              if (want('services')) {
                const s = await kernel.callHost('service', { action: 'list' }, 'command', null);
                const rows = Array.isArray(s?.services) ? s.services : [];
                lines.push(`【服务】${rows.length} 个`);
                for (const r of rows) lines.push(`  · ${r.id ?? '未知'}  running=${r.running}  endpoint=${r.endpoint ?? '未登记'}  observationOnly=${r.observationOnly}`);
                if (!rows.length) lines.push('  （暂无登记服务）');
              }
              if (want('models')) {
                const m = await kernel.callHost('service', { action: 'models' }, 'command', null);
                const rows = Array.isArray(m?.models) ? m.models : [];
                lines.push(`【模型】${rows.length} 条${m?.note ? `（${m.note}）` : ''}`);
                for (const r of rows) lines.push(`  · ${r.model ?? '未知'}  present=${r.present}  bytes=${r.bytes ?? '未知'}  sha256=${shortId(r.sha256)}`);
                if (!rows.length) lines.push('  （登记表为空：未探测就是未探测）');
              }
              return { kind: 'success', text: lines.join('\n') };
            } catch (e) {
              return { kind: 'error', text: `媒体看板读取失败：${e?.code ? `${e.code}: ` : ''}${e?.message || e}` };
            }
          },
        });
      } catch (e) {
        log('warn', `/media 命令注册失败：${e?.message || e}（看板不可用，其余工具面不受影响）`);
        return undefined;
      }
    }, 'media:commands.register(media)');
  } else {
    log('warn', 'ctx.commands 缺席 ⇒ /media 看板未注册（明说跳过，不假注册）');
  }

  // ── ③c 面板数据缝：remote['media'] 命名空间（Host 侧 SRC 注册，纯 .mjs 不走构建产物）──
  // 客户端四页签取数走 ctx.remote['media']（ui-manifest 约定缝；client.js 以 $mount
  // 挂同名描述符组）。官方路径是 TypertRemoteService+编译器产物，本插件无构建链 ⇒
  // 走 Gateway 的 source-mode 发现：collectSrcClaims/resolveSrcDescriptor 运行时扫
  // ctx.reflect.props，读 typertRemote 绑定＋原型 remote-methods 描述符，现合成
  // InvocationDescriptor（方法形参名＝wire 字段名，JSON 直通；srcDescriptor 实证）。
  // 三件套：① 类实例＋原型描述符（与 @Remote 装饰器写入同形：version 1 + methods[]）
  // ② ctx.reflect.provide 注册（cordis Service 构造器同款调用，fiber 生命周期自动撤）
  // ③ typertRemote 绑定三元组（service/serviceKey/namespace，validateBinding 对账）。
  // 方法体走与四工具同一批 kernel.callHost（caller='command'＝GUI 人类面语义，同
  // /media 命令）；只读 list 面：asset{get} 发 card_shown 曝光统计 ⇒ remote 面同样
  // 不开放 get（与 /media 命令同一纪律）。非 owner peer 由 remoteAccess 过滤
  //（owner 直通＝GUI 用户；无 policy 注册时非 owner 一律拒，fail-closed 默认正确）。
  // ── ③c 面板数据缝：remote['media'] 命名空间（Host 侧 SRC 注册）──
  // 官方路径：TypertRemoteService 子类（cordis Service 构造器注册 ⇒ 服务目录在册、
  // gateway collectSrcClaims 可发现）。本插件无构建链 ⇒ 用 createRequire 从 DSH
  // 运行时 import cordis/typert-protocol（2026-12-06 实证：插件位置无法直接
  // import，但 DSH 安装目录可解析）。方法体走与四工具同一批 kernel.callHost
  // （caller='command'＝GUI 人类面语义）；只读 list 面（asset{get} 发曝光统计，
  // remote 面不开放 get）。非 owner peer 由 remoteAccess 过滤（owner 直通）。
  let TypertRemoteService = null;
  try {
    const { createRequire } = await import('node:module');
    // P0-8（2026-12-07）：createRequire 改解析式，不再硬编码用户绝对路径。
    // 宿主 DSH 的 node_modules 根由**当前运行的 dsh 可执行文件**派生：
    //   process.execPath = <prefix>/bin/node ⇒ node_modules 在 <prefix>/lib/node_modules。
    // 标准解析（以本模块 import.meta.url 为基准向上找）作回退；用户 npm-global 路径仅作
    // 最后兜底（保旧部署可用）。三级都试，任一命中即可——解析不出不再静默，降级仍走裸 provide。
    const req = createRequire(import.meta.url);
    const candidates = [];
    try {
      const exeDir = path.dirname(process.execPath); // <prefix>/bin
      candidates.push(path.join(path.dirname(exeDir), 'lib', 'node_modules', '@deepseek-ai', 'dsh') + path.sep);
    } catch { /* execPath 异常就跳过这一级 */ }
    // 旧部署兜底（2026-12-10 可移植整改：旧值写死 /home/jianzengliang 用户绝对路径，换机器
    // 即死候选；改由 homedir 派生 npm-global 前缀，机器无关）。
    candidates.push(path.join(os.homedir(), '.npm-global', 'lib', 'node_modules', '@deepseek-ai', 'dsh') + path.sep);
    // 解析形态实证（2026-12-07）：`req(spec, {paths})` 普通 require **不吃** paths 选项
    // （MODULE_NOT_FOUND）；只有 `req.resolve(spec, {paths})` 吃。故走 resolve-then-rerequire：
    // 先按候选目录解析出实体路径，再以该路径为锚 createRequire 加载。
    const SPEC = '@deepseek-ai/dsh-typert-protocol';
    let tp = null; let lastErr = null;
    for (const base of candidates) {
      try {
        const resolved = req.resolve(SPEC, { paths: [base] });
        tp = createRequire(resolved)(SPEC);
        break;
      } catch (e) { lastErr = e; }
    }
    if (!tp) tp = req(SPEC); // 标准解析回退（import.meta.url 基准向上找）
    TypertRemoteService = tp.TypertRemoteService;
  } catch (e) {
    log('warn', `TypertRemoteService 不可达 ⇒ remote[media] 数据缝降级为裸 provide：${e?.message || e}`);
  }
  // 方法体集中在一个 mixin 上，用 Object.defineProperty 拷到子类 prototype，
  // 让 TypertRemoteService 路径与裸类路径**都**在原型链上拿到 job/asset/service。
  // 修复（2026-12-07 用户截图实证，两轮）：
  //   第一轮：把方法放进 MediaRemoteHostBase，但 MediaRemoteHost extends 的是
  //   TypertRemoteService（裸 cordis Service，无方法）⇒ 继承链里没有这些方法 ⇒
  //   gateway 沿原型链找不到 ⇒ "Remote marker has no prototype method"。
  //   第二轮（本修复）：mixin 显式拷到 MediaRemoteHost.prototype，两条路径都成立。
  //   JS 单继承无法同时 extends 两个类，故用 mixin（Object.getPrototypeOf 遍历
  //   原型链是 gateway methodParameterNames 的实际查找方式，mixin 后能找到）。
  const MediaRemoteMethods = {
    async job(args) { return this.kernel.callHost('job', args ?? {}, 'command', null); },
    async asset(args) { return this.kernel.callHost('asset', args ?? {}, 'command', null); },
    async service(args) { return this.kernel.callHost('service', args ?? {}, 'command', null); },
    // 2026-12-09 W4：场景状态机数据缝（面板场景向导取数走同一条 callHost 路径）。
    async scene(args) { return this.kernel.callHost('scene', args ?? {}, 'command', null); },
    // 功能 B（2026-12-07）：图形化配置 CRUD（provider/模型/凭据）。走 kernel.configApi
    // （index.mjs 注入，吃 media_config 域 + registerProvider/seedModels 即时生效），
    // 不经 callHost——配置不是四工具之一，工具面不注册它（agent 不自己配自己）。
    async config(args) {
      const api = this.kernel?.configApi;
      if (!api) throw new Error('DEPENDENCY_MISSING: kernel.configApi 未注入');
      const { action, ...rest } = args ?? {};
      switch (action) {
        case 'list': return api.list();
        case 'capabilities': return api.capabilities();
        case 'prefsGet': return api.prefsGet(rest);
        case 'prefsSet': return api.prefsSet(rest);
        case 'saveProvider': return api.saveProvider(rest);
        case 'removeProvider': return api.removeProvider(rest);
        case 'saveModel': return api.saveModel(rest);
        case 'removeModel': return api.removeModel(rest);
        case 'setCredential': return api.setCredential(rest);
        case 'unsetCredential': return api.unsetCredential(rest);
        // P1-8（2026-12-08）：fleet/quota 两个只读快照面接进同一条 config 数据缝
        // （Settings 的 fleet/quota 页从 data:null 摆设升级为真取数；dock/凭据卡
        // 复用既有 list/job 面，不需新 action）。
        case 'fleet': return api.fleet(rest);
        case 'quota': return api.quota(rest);
        case 'promptGuides': return api.promptGuides(rest);
        default: throw new Error(`BAD_SPEC: 未知 config action「${action}」`);
      }
    },
  };
  // 把 mixin 的方法定义到 target.prototype 上（跳过 constructor），返回 target
  // 以便链式用于 class 表达式（const X = mixin(class {...})）。
  function mixinRemoteMethods(target) {
    for (const key of Object.keys(MediaRemoteMethods)) {
      if (key === 'constructor') continue;
      Object.defineProperty(target.prototype, key, {
        configurable: true, writable: true, value: MediaRemoteMethods[key],
      });
    }
    return target;
  }
  // 裸类路径（TypertRemoteService 不可达 / 验收模拟 ctx）：方法 + kernel 字段。
  class MediaRemoteHostBase {
    constructor(k) { this.kernel = k; }
  }
  mixinRemoteMethods(MediaRemoteHostBase);
  // 有 TypertRemoteService ⇒ 继承（cordis Service 构造器注册 + bindTypertRemote），
  // 再 mixin 拿到 job/asset/service（gateway source-mode 发现要求方法在原型链上）。
  // 无 ⇒ 退回裸类 + 手动绑定（验收模拟 ctx 等场景）。
  const MediaRemoteHost = TypertRemoteService
    ? mixinRemoteMethods(class extends TypertRemoteService {
        constructor(k) { super(ctx, 'mediaRemoteHost', { namespace: 'media' }); this.kernel = k; }
      })
    : MediaRemoteHostBase;
  Object.defineProperty(MediaRemoteHost.prototype, '@deepseek-ai/dsh-typert-protocol/remote-methods', {
    configurable: true,
    value: Object.freeze({
      version: 1,
      // 功能 B：config 进宿主发现面（gateway 沿原型链找方法，mixin 已拷上）；
      // client 的 $mount 描述符仍钉死 job/asset/service 三方法（m1_ui data-seam 判据），
      // config 由 client 直接经命名空间服务调用（$mount 只是声明面，不拦未声明方法的调用）。
      methods: Object.freeze(['job', 'asset', 'service', 'config', 'scene'].map((m) => Object.freeze({ method: m, invocation: Object.freeze({ kind: 'direct' }) }))),
    }),
  });
  let mediaRemoteHost;
  if (TypertRemoteService) {
    // TypertRemoteService 构造器需要完整 cordis ctx（reflect.provide、root 等）。
    // 验收模拟 ctx 没有这些 ⇒ 构造抛错 ⇒ 降级裸类（面板数据缝不可用，其余面照常）。
    try {
      mediaRemoteHost = new MediaRemoteHost(kernel);
    } catch (e) {
      log('warn', `TypertRemoteService 构造失败（模拟 ctx？）⇒ 降级裸 provide：${e?.message || e}`);
      mediaRemoteHost = new MediaRemoteHostBase(kernel);
      mediaRemoteHost.ctx = ctx;
      mediaRemoteHost.name = 'mediaRemoteHost';
      mediaRemoteHost.typertRemote = Object.freeze({ service: mediaRemoteHost, serviceKey: 'mediaRemoteHost', namespace: 'media' });
    }
  } else {
    mediaRemoteHost = new MediaRemoteHostBase(kernel);
    mediaRemoteHost.ctx = ctx;
    mediaRemoteHost.name = 'mediaRemoteHost';
    mediaRemoteHost.typertRemote = Object.freeze({ service: mediaRemoteHost, serviceKey: 'mediaRemoteHost', namespace: 'media' });
  }
  // reflect.provide 缺席（验收模拟 ctx 等）⇒ 响亮跳过：面板数据缝不可用，其余面照常。
  // TypertRemoteService 路径：构造器已注册服务（cordis Service 构造器），不重复 provide。
  // 裸 provide 路径（无 TypertRemoteService）：手动注册。
  const diag = { ts: new Date().toISOString(), provided: false, provideError: null, selfTest: null, selfTestError: null };
  // P0-8（2026-12-07 用户拍板选项 B）：boot 不再无条件写 /tmp/media-core-diag.json。
  // 诊断落盘改为显式开关 DSH_MEDIA_DIAG=1（排障时临时开）；常驻自检（invokeSelfTest 等）
  // 照跑、结果留在内存 diag 对象上，不落盘。
  const diagEnabled = process.env.DSH_MEDIA_DIAG === '1';
  const writeDiag = () => {
    if (!diagEnabled) return;
    try { fs.writeFileSync('/tmp/media-core-diag.json', JSON.stringify(diag, null, 1)); } catch { /* 诊断绝不影响主流程 */ }
  };
  try {
    if (TypertRemoteService) {
      // cordis Service 构造器已注册；验证服务可达即可。
      diag.provided = ctx.get('mediaRemoteHost') === mediaRemoteHost;
      if (!diag.provided) log('warn', 'TypertRemoteService 构造后 ctx.get 不可达（fiber 未提交？）');
    } else if (ctx.reflect && typeof ctx.reflect.provide === 'function') {
      ctx.reflect.provide('mediaRemoteHost', mediaRemoteHost, undefined);
      diag.provided = true;
    } else {
      log('warn', 'ctx.reflect.provide 缺席 ⇒ remote[media] 数据缝未注册（明说跳过，不假注册）');
    }
  } catch (e) {
    diag.provideError = String(e?.stack || e);
    log('warn', `mediaRemoteHost 注册失败：${diag.provideError}`);
  }
  // 自测：直接调 remote 方法体（kernel 通道），验证存储/账本可达。
  try {
    const out = await mediaRemoteHost.job({ action: 'list' });
    diag.selfTest = { ok: out?.ok === true, jobs: Array.isArray(out?.jobs) ? out.jobs.length : null };
  } catch (e) {
    diag.selfTestError = String(e?.message || e);
  }
  writeDiag();
  // P0-8（2026-12-07 选项 B）：诊断 round3/round4 的 gateway 复刻扫描（setTimeout(0) 块）
  // 已删——它是排障期临时代码（propEntry/getNamespace/protoHasDescriptor/discovered 遍历），
  // 验证全绿后无留存价值；真实发现由 gateway collectSrcClaims 懒加载负责（首次 RPC 才扫），
  // 与本插件 boot 无关。常驻自检（下方 t12s invokeSelfTest）走 typertGateway.invoke 真 dispatch，
  // 才是有信号价值的自证。
  // 启动自检（2026-12-07 用户拍板选项 B：保留 invokeSelfTest 作永久启动自检，每轮 boot 自证面板缝通）。
  // t12s 直接调 typertGateway.invoke 走真实 dispatch（claimsEndpoint→resolveSrcDescriptor→
  // validateArguments→Reflect.apply）。peer 用 owner 最小形状（principal.kind='owner' 直通
  // remoteAccess；signal 未 aborted 过 assertPeerLive）。这是无浏览器凭据下唯一能做的端到端验证；
  // 浏览器侧仍要用户开面板实证（$mount→inject→fetchList 那条路）。结果写 diag.invokeSelfTest。
  // 历史：round4 timeline/scanAt/gateway 复刻（诊断期临时代码）已于 2026-12-07 验证全绿后删除；
  // invokeSelfTest 曾随未提交改动被功能 C 提交（4bb8615）顺带清掉，依拍板补回为常驻自检。
  setTimeout(async () => {
    try {
      const gateway = ctx.get('typertGateway');
      if (!gateway || typeof gateway.invoke !== 'function') {
        diag.invokeSelfTest = { ok: false, reason: 'typertGateway 服务或 invoke 方法缺席' };
      } else {
        const peer = { principal: { kind: 'owner' }, signal: new AbortController().signal };
        const out = await gateway.invoke({ namespace: 'media', method: 'job', args: { args: { action: 'list' } }, peer });
        diag.invokeSelfTest = {
          ok: true,
          resultOk: out?.ok ?? null,
          jobs: Array.isArray(out?.jobs) ? out.jobs.length : null,
          resultKeys: out && typeof out === 'object' ? Object.keys(out).slice(0, 8) : typeof out,
        };
      }
    } catch (e) {
      diag.invokeSelfTest = { ok: false, error: String(e?.message || e), stack: String(e?.stack ?? '').split('\n').slice(0, 5) };
    }
    // P1 评审回环自检（2026-12-07）：review 面/评审卡 kind/reflow 钩子的在场状态。
    // 只报事实不造数：kind 注册状态从 actionCards 服务实查（view 不可用就报 null）。
    try {
      const ac = ctx.reflect?.get?.('actionCards', false) ?? null;
      let kindRegistered = null;
      try { kindRegistered = !!(ac && typeof ac.register === 'function'); } catch { kindRegistered = null; }
      diag.reviewSelfTest = {
        ok: !!kernel.review && typeof kernel.review.recordRun === 'function',
        records: kernel.review?.records?.size ?? null,
        kindRegistered,
        attachments: !!ctx.attachments,
        reflowHook: kernel.callHost !== rawCallHost, // 包装在场＝钩子已挂
      };
    } catch (e) {
      diag.reviewSelfTest = { ok: false, error: String(e?.message || e) };
    }
    // P2（2026-12-07）：fleet 生产装配 + 提交闸自检（活体证据：diag 里看得见 fleet 在不在册、
    // 显存观测态、提交闸函数在不在）。未观测报 null 不报 0；缺席明说，不装已实现。
    // 自检**不出网**：observationState 只读已灌快照（没探过 ⇒ 'unobserved'，不发起探测）。
    try {
      const fleetOk = !!(kernel.fleet && typeof kernel.fleet.status === 'function' && typeof kernel.fleet.probe === 'function');
      let admissionObs = null;
      try { admissionObs = kernel.compute?.observationState?.() ?? null; } catch { admissionObs = null; }
      diag.p2SelfTest = {
        fleetRegistered: fleetOk,
        // supervisor 缺席是**设计事实**（Lane C 整组托管未落地）：fleet 在册时明说，不在册时 null
        fleetSupervisor: fleetOk ? 'absent（Lane C 未落地 ⇒ start/stop/restart/logs 诚实拒）' : null,
        computeObservation: admissionObs,   // 'observed'|'unobserved'（没探过就是 unobserved，不猜）
        submissionGate: !!(kernel.submissionGate && typeof kernel.submissionGate.admissionGate === 'function'),
        serviceActions: 'list|status|start|stop|models|probe|logs',
      };
    } catch (e) {
      diag.p2SelfTest = { ok: false, error: String(e?.message || e) };
    }
    writeDiag(); // P0-8：门控落盘（DSH_MEDIA_DIAG=1 才写）；自检结果始终留在内存 diag
  }, 12000);

  // ── ④ 系统提示词慢变段（能力协商结果；注册表空必须明说空）─────────────
  ctx.systemPrompt.section({
    name: 'media-core',
    order: 720,
    interpolate: false,
    text: () => [
      '## 媒体生成（dsh-media-core）',
      kernel.capabilitiesPrompt(),
      '纪律：出网/第三方费用/删模型/起服务四类动作走确认票；不静默降级、不换后端、不静默丢参数；未观测的量报 null 不报 0。',
      // 2026-12-09：首次提示词扩写纪律（与能力行的 promptStyle token 配套）。
      // 全文档案不进常驻提示词（token 纪律）：这里只给分流规则，全文走 config{action:'promptGuides'}。
      '首次提示词扩写：用户首条提示词进 media_generate 前，按目标能力行的 promptStyle 扩写——' +
      'tags＝英文逗号标签式（主体→风格→构图→光线→质量，negative 同步给）；prose＝自然语言段落式（主体＋场景＋镜头运动＋氛围，i2v 只写运动变化）；' +
      'structured＝风格标签行＋氛围描述（人声语言走参数）；prose-plain＝口语纯文本（短句，标点控语气）；none＝无档案按用户原文直提。' +
      '扩写只改表达形式不改意图：专名/品牌保留不硬译，语言按档案 language 位。' +
      '原文＋所用档案记入 spec.composition.promptExpansion={original, guide, style}（审计位）；完整档案走 config{action:"promptGuides"}（只读）。',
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
  // stage='apply'（白名单还在加载）⇒ 注册表空是**加载中的正常态**，只记 info 不抛、不记 issue；
  // stage='providers-loaded'（加载落地）⇒ 空才是真体检对象，按上面两种情形判。
  const assertRegistryBooted = (stage) => {
  const loading = stage === 'apply';
  if (!kernel.providers.size) {
    const reason = 'NO_PROVIDER：provider 注册表为空，media_generate 一律拒绝（不内置兜底后端、不偷换后端）';
    if (loading) {
      log('info', `media-core boot(apply)：白名单加载中，注册表暂空——加载落地后再体检（providers-loaded）`);
      return;
    }
    const issue = { code: 'DEPENDENCY_MISSING', reason, configProviders: config.providers || [], stage };
    // 体检可能跑多次 ⇒ 只记一条，别把"一个配置错误"记成两条
    if (!kernel.bootIssues.some((x) => x.reason === reason)) kernel.bootIssues.push(issue);
    log('error', `media-core boot：${issue.reason}（config.providers=${JSON.stringify(issue.configProviders)}）`);
    if (wantProviders || config.requireProviders === true) {
      // 抛出必须传到 apply 的 await（见 loadProviders）：apply 是 async，throw ⇒ reject ⇒
      // cordis 记插件启动失败——"配了却全挂＝拒绝启动"才不是嘴硬。
      throw new Error(`${issue.code}: ${issue.reason}${wantProviders ? `；但 config.providers 明确配了 ${JSON.stringify(issue.configProviders)} ⇒ 配置错误，拒绝启动` : ''}`);
    }
    log('warn', `media-core boot(${stage})：注册表空但 config.providers 也为空 ⇒ 继续启动，工具面照常注册，generate 会明确拒绝（明说空、不换后端）`);
  }
  };

  // ── provider 白名单加载（core 主动 import；单条目失败只记日志，注册表保持不含它）──
  // 白名单条目两种形状：
  //   · 字符串 ＝ 裸模块路径（无 opts；工厂必须能零参构造，如 comfyui 自带默认 baseUrl）
  //   · `{ spec|module, opts }` ＝ 模块路径 + 工厂 opts（如 music 的 `{ baseUrl }`）
  // 工厂解析只认 `createProvider ?? createCloudProvider ?? default` 三个名字（各 provider 模块
  // 以 `createProvider` 别名导出自己的工厂）；解析不到工厂**响亮拒**该条目，绝不把 undefined
  // 塞进 registerProvider（那会抛 provider_shape，被 catch 吞成"注册表静默保持空"）。
  // apply 内 await 本 Promise：① 本地 import() 毫秒级，不拖启动；② 白名单非空却全挂时
  // assertRegistryBooted('providers-loaded') 的 throw 经 await 传进 apply ⇒ cordis 记启动失败
  // （此前 IIFE 的 .catch 把那个 throw 吞成 warn，"拒绝启动"只是嘴硬）。
  const loadProviders = (async () => {
    // 功能 B（2026-12-07）：**域优先、文件兜底引导**。真值源＝media_config 域
    //（GUI 保存即写域）；域空（首次部署/判据环境）才读 cordis.patch.yml，并把 yml
    // 配置**播种进域**（bootstrap——之后 GUI 与文件双通道都改域，yml 退为出厂默认）。
    // 判据环境（fake store 无 config 域）⇒ domainBacked=false ⇒ 走 yml 原路，零改动。
    const cfgT = configEntries();
    let providerCfg;
    let modelsCfg;
    let domainBacked = false;
    if (cfgT) {
      const entries = await cfgT.entries();
      const provs = [];
      const mods = [];
      for (const [, rec] of entries) {
        if (rec?.kind === 'provider' && rec.name && rec.spec) provs.push({ spec: rec.spec, opts: rec.opts ?? {}, name: rec.name });
        else if (rec?.kind === 'model' && rec.model && rec.sha256) mods.push(rec);
      }
      // 2026-12-11 修复（用户问「你把svg类型改不见了？」）：接管语义旧＝yml 全忽略 ⇒
      // 接管后新增进 yml 的出厂 provider（svg-gen 等）永不注册（svg 从 kind 列表消失的根因；
      // 客户端类型清单注册表驱动是有意设计，非 UI 改动所致）。改**加法合并**：域未有的
      // yml provider（按 spec 对账）播种进域＋进注册列表；用户既有配置不覆盖。
      const specName = (spec) => (/providers\/([^/]+)\//.exec(String(spec))?.[1]) || String(spec).split('/').pop() || 'unknown';
      if (provs.length || mods.length) {
        domainBacked = true;
        const have = new Set(provs.map((x) => String(x.spec)));
        let added = 0;
        for (const entry of (config.providers || [])) {
          const e = typeof entry === 'string' ? { spec: entry, opts: {}, name: null } : { spec: entry?.spec ?? entry?.module ?? null, opts: entry?.opts ?? {}, name: null };
          if (!e.spec || have.has(String(e.spec))) continue;
          have.add(String(e.spec));
          const nm = e.name || specName(e.spec);
          provs.push({ spec: e.spec, opts: e.opts, name: nm });
          added += 1;
          try { await cfgT.put(`provider:${nm}`, { kind: 'provider', name: nm, spec: e.spec, opts: e.opts, updatedAt: kernel.clock(), bootstrapped: true }); } catch { /* 播种失败只记日志 */ }
        }
        providerCfg = provs;
        modelsCfg = mods;
        log('info', `media_config 域接管配置：providers=${provs.length} models=${mods.length}（yml 出厂默认加法合并＋${added} 补播）`);
      }
    }
    if (!domainBacked) {
      // 兜底引导：yml 配置播种进域（播种失败只记日志——引导是尽力而为，注册仍按 yml 走）。
      // 引导名从 spec 的 `providers/<name>/` 段取（`.../providers/music/provider` 的末段是
      // 'provider'，直接 split('/').pop() 会让 music/video-gen 撞名）。
      const specName = (spec) => (/providers\/([^/]+)\//.exec(String(spec))?.[1]) || String(spec).split('/').pop() || 'unknown';
      providerCfg = (config.providers || []).map((entry) => (typeof entry === 'string' ? { spec: entry, opts: {}, name: null } : { spec: entry?.spec ?? entry?.module ?? null, opts: entry?.opts ?? {}, name: null }));
      modelsCfg = Array.isArray(config.models) ? config.models : [];
      if (cfgT && (providerCfg.length || modelsCfg.length)) {
        try {
          for (const p of providerCfg) {
            if (!p.spec) continue;
            const nm = p.name || specName(p.spec);
            await cfgT.put(`provider:${nm}`, { kind: 'provider', name: nm, spec: p.spec, opts: p.opts, updatedAt: kernel.clock(), bootstrapped: true });
          }
          for (const m of modelsCfg) {
            if (!m?.model || !/^sha256:[0-9a-f]{64}$/.test(String(m?.sha256 ?? ''))) continue;
            await cfgT.put(`model:${m.sha256}`, { kind: 'model', ...m, updatedAt: kernel.clock(), bootstrapped: true });
          }
          log('info', `media_config 域引导完成（yml 配置已播种；之后 GUI/文件改动都写域）`);
        } catch (e) {
          log('warn', `media_config 域引导失败（仍按 yml 加载，不拦启动）：${e?.message || e}`);
        }
      }
    }
    // 模型登记（persist 闸门④要求 lineage.modelSha 在 media_models 表里，"禁拿缓存冒充"）。
    // 行形状 {model, sha256:'sha256:<64hex>', bytes?, source?, licenseUsage?, licenseSource?}；
    // sha256 不合规就响亮拒该条（绝不拿占位词/夹具指纹冒充）。provider 条目的 opts.modelSha
    // 同步注入（cloud-provider 的取值次序第一优先 opts；music provider 同形支持）。
    const SHA_RE = /^sha256:[0-9a-f]{64}$/;
    const badModels = [];
    const shaByName = new Map();   // model 名 → sha256（单一真值源：模型登记）
    for (const m of modelsCfg) {
      const sha = String(m?.sha256 ?? '');
      if (!m?.model || !SHA_RE.test(sha)) { badModels.push(m?.model ?? '(无名)'); continue; }
      shaByName.set(String(m.model), sha);
      // 许可事实（可选）：只收 LICENSE_ENUM 合法值 ⇒ 进 licenseBySha 供 complianceResolver 按
      // modelSha 对表取值；非法值响亮 warn 后按未登记处理（compliance 落 unknown，publish 会拒）。
      const licUsage = m?.licenseUsage == null ? null : String(m.licenseUsage);
      let lic = null;
      if (licUsage != null) {
        if (LICENSE_ENUM.includes(licUsage)) {
          lic = { licenseUsage: licUsage, licenseSource: m?.licenseSource == null ? null : String(m.licenseSource) };
          licenseBySha.set(sha, lic);
        } else {
          log('warn', `模型登记[${m.model}] licenseUsage=${licUsage} 不在枚举 ${LICENSE_ENUM.join('|')} ⇒ 忽略（compliance 落 unknown）`);
        }
      }
      try {
        await kernel.seedModels([{ model: String(m.model), sha256: sha, bytes: Number.isFinite(Number(m.bytes)) ? Number(m.bytes) : null, source: m.source ? String(m.source) : 'config', ...(lic ?? {}) }]);
      } catch (e) {
        log('warn', `模型登记 ${m.model} 失败：${e?.message || e}（persist④ 会对不上，响亮拒）`);
      }
    }
    if (badModels.length) log('warn', `模型登记有 ${badModels.length} 条形状不合（缺 model 或 sha256 非 sha256:<64hex>）：${badModels.join(', ')}——未登记，generate 会 MODEL_MISSING 拒落`);
    const svcRows = [];   // 功能 C：注册成功的 provider ⇒ 受管服务行（循环后统一播种）
    for (const entry of providerCfg) {
      const spec = entry?.spec ?? null;
      const opts = { ...(entry?.opts ?? {}) };
      if (!spec) {
        log('warn', `provider 配置条目缺 spec/module：${JSON.stringify(entry)}（跳过，绝不换后端顶上）`);
        continue;
      }
      // 条目 opts.model 与模型登记名对上、且 opts 没显式给 modelSha ⇒ 自动注入
      //（真值只维护在模型登记一处；对不上/没登记 ⇒ 不注入，provider 如实 unobserved）。
      if (opts.model && shaByName.has(String(opts.model)) && !opts.modelSha) opts.modelSha = shaByName.get(String(opts.model));
      // GUI 登记的 baseUrl origin 进 egress allowlist（与 saveProvider 同规则；只增不删）。
      addEgressOrigin(opts.baseUrl);
      try {
        const mod = await import(spec);
        const factory = mod.createProvider ?? mod.createCloudProvider ?? mod.default;
        if (typeof factory !== 'function') {
          log('warn', `provider ${spec} 没解析到工厂（找过 createProvider/createCloudProvider/default）：该模块须以 createProvider 别名导出工厂（跳过，绝不静默）`);
          continue;
        }
        const provider = factory(opts);
        // 域接管的条目带登记名（GUI 命名）；yml 引导路径 name=null ⇒ 用 provider 自带 name。
        const regName = kernel.registerProvider(provider, entry?.name ? { name: entry.name } : undefined);
        // 功能 C：注册成功 ⇒ 受管服务表落一行（ServicesPanel 数据源；controlService 同表对目标）。
        svcRows.push(serviceRow(regName, opts.baseUrl));
      } catch (e) {
        log('warn', `provider ${spec} 加载失败：${e?.message || e}（注册表保持不含它，绝不换后端顶上）`);
      }
    }
    // 功能 C：受管服务播种（尽力而为——失败只记日志不拦启动，services 页签回落空列表）。
    if (svcRows.length) {
      try {
        await kernel.seedServices(svcRows);
        log('info', `受管服务已播种：${svcRows.map((r) => r.id).join(', ')}（running=未知——未探测不编数）`);
      } catch (e) {
        log('warn', `受管服务播种失败：${e?.message || e}`);
      }
    }
    // 白名单加载**跑完之后**再体检：否则异步 import 还没落地就误判成"注册表空"
    assertRegistryBooted('providers-loaded');
  })();
  await loadProviders;
  assertRegistryBooted('apply');

  // ── boot reconcile（未知态 → orphan_suspect，保留 externalId/endpoint/refPaths）──
  // 必须在 apply 返回**之前**完成：reconcile 只处理上一生命周期遗留的 run。放 setTimeout(0)
  // 会与 apply 后首批调用同窗（2026-12-06 探针实证：新写入的 queued run 被 reconcile 标成
  // orphan_suspect——restartCount bump、failure=null——随后 mark('submitted') 状态机断言炸）。
  // apply 内 await（表读毫秒级）封死该窗口；失败 fail-soft 只记日志，绝不拦启动。
  try {
    const r = await kernel.reconcileRuns({});
    log('info', `boot reconcile：reconciled=${r.reconciled} orphan_suspect=${r.orphan_suspect.length} 租约回收=${r.leasesReclaimed.length} 丢字段=${r.lostFields.length}`);
    if (r.lostFields.length) log('warn', `reconcile 丢字段（必须为空）：${r.lostFields.join(', ')}`);
  } catch (e) {
    log('warn', `reconcile 失败：${e?.message || e}`);
  }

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

  // ── 2026-12-09 W4/G1：场景停摆监视＋ORPHANED 读路径清扫 —— boot 一轮＋可配常驻 ──
  // 停摆必须上屏（MusicBox 清扫 catch(e){} 停摆无从发现同种病）；源资产被物理删 ⇒ 派生物 ORPHANED。
  ctx.effect(() => {
    if (!kernel.sceneEngine) return undefined;
    let cancelled = false;
    const run = (why) => {
      kernel.sceneEngine.stallCheck()
        .then((ids) => { if (ids.length) log('warn', `scene stall(${why})：${ids.join(', ')}（停摆上屏，G1 不许静默）`); })
        .catch((e) => log('warn', `scene stallCheck(${why}) 出错：${e?.message || e}`));
      const sweepOrphans = kernel.gcGate?.sweepOrphans;
      if (typeof sweepOrphans === 'function') {
        sweepOrphans().then((r) => { if (r?.marked) log('info', `orphan sweep(${why})：marked=${r.marked}`); }).catch((e) => log('warn', `orphan sweep(${why}) 出错：${e?.message || e}`));
      }
    };
    const t = setTimeout(() => { if (!cancelled) run('boot'); }, 0);
    const iv = setInterval(() => { if (!cancelled) run('interval'); }, 60 * 1000);
    return () => { cancelled = true; clearTimeout(t); clearInterval(iv); };
  }, 'media:scene-stall-sweep');

  // ── 媒体路由（§2.8）：默认关闭。Range/206 要等 M1 前置实测，实测不过只整取，**不许假装支持 206** ──
  if (config.webServer?.enabled) {
    // 前缀**不许带尾斜杠**：dsh-host-webserver 的 prefix 匹配是
    // `pathname === prefix || pathname.startsWith(prefix + '/')`，注册 `/media/objects/`
    // 会要求请求以 `/media/objects//` 开头 ⇒ 永不命中，全部落到通用空体 404（2026-12-07 实测）。
    const routePath = String(config.webServer.path || '/media/objects').replace(/\/+$/, '') || '/media/objects';
    ctx.effect(() => ctx.webServer.register({
      kind: 'prefix',
      path: routePath,
      // resource 自己算 Content-Type/Content-Length/ETag/Cache-Control；ETag 用 assetId，内容寻址给长命中
      // 宿主契约（dsh-host-webserver serveResource）：`resource(FetchRequest, PeerScope)` 两参——
      // req.url 是**绝对 URL 字符串**（对 `http://x` 解析），req.headers 是 Headers 对象（.get() 读），
      // peer 是**第二参**，不在 req 上。2026-12-07 实测三处都按此修。
      resource: async (req, peer) => {
        let pathname = '';
        try { pathname = new URL(String(req?.url || '/'), 'http://x').pathname; } catch { /* 畸形 URL 走 404 */ }
        let assetId = decodeURIComponent(pathname.slice(routePath.length)).replace(/^\/+/, '');
        // 存储层 sanitizeKey 把 record key 的 `:` 归一成 `-`（文件名 path-safe），list 的 keys()
        // 因此给横杠形；而 objectPath/磁盘对象是冒号形（assetIdOf 原样）。此处还原冒号形，
        // manifest.get 两种形态都收（get 侧同样过 sanitizeKey），objectPath 只认冒号形。
        if (/^sha256-/.test(assetId)) assetId = `sha256:${assetId.slice(7)}`;
        const m = await kernel.store.manifestsTable().get(assetId);
        if (!m) return new Response('not found', { status: 404 });
        await kernel.publishGate.assertAssetVisibleTo({ manifest: m, peer: peer ?? {} });   // 档位齐 ≠ 免校验
        const file = kernel.persist.objectPath(assetId);
        if (!fs.existsSync(file)) return new Response('missing object', { status: 410 });
        const buf = fs.readFileSync(file);
        const etag = `"${assetId}"`;
        const hdr = (name) => (typeof req?.headers?.get === 'function' ? req.headers.get(name) : req?.headers?.[name] ?? null);
        if (hdr('if-none-match') === etag) return new Response(null, { status: 304, headers: { etag } });
        const headers = { 'content-type': m.mime || 'application/octet-stream', 'content-length': String(buf.length), etag, 'cache-control': 'public, max-age=31536000, immutable' };
        const range = computeRange(buf, hdr('range'), config.webServer.supportsRange === true);
        if (range) {
          // 只有 supportsRange 且带 Range 头才走 206（computeRange 对未实测/无头一律返回 null ⇒ 整取）；
          // 宁可不给拖动，也不假装支持 206（§2.8）。切片逻辑抽在 src/web-range.mjs，判据测的就是这份真实现。
          return new Response(range.slice, { status: range.status, headers: { ...headers, 'content-length': String(range.contentLength), 'content-range': range.contentRange } });
        }
        return new Response(buf, { status: 200, headers });
      },
    }), 'media:webServer.route');
  }

  // ── P1-3（2026-12-08）：面板数据 HTTP 后备通道 /media/panel ────────────────
  // remote.media 命名空间缝断（$mount 失败/inject 未达/页面被端口转发代理）时，
  // client.js fetchList 退回这条 HTTP 路（fetch 主、remote 备是 device-manager 的
  // 方向；本插件按台账 DoD"remote 缝断时面板仍可用"定为 remote 主、fetch 备）。
  // 纯逻辑半（解析/鉴权口径/CORS/分派）在 src/core/panel-route.mjs——判据 import
  // 它测真实现（web-range.mjs 同款纪律）；这里只做 node req/res ↔ Fetch 适配壳。
  // 与 /media/objects 不同点：要收 POST（cancel 等写动作），而宿主 resource 路由
  // 按设计只应答 GET/HEAD（device-manager 2026-11-25 实测 405 教训）⇒ 注册 handler
  // 自适配；auth 与分派共用 panelAuthOf 同一口径（只读 GET 匿名、其余 required）。
  if (config.webServer?.enabled && mediaRemoteHost) {
    const panelPath = String(config.webServer.panelPath || '/media/panel').replace(/\/+$/, '') || '/media/panel';
    ctx.effect(() => ctx.webServer.register({
      kind: 'prefix',
      path: panelPath,
      auth: (request) => panelAuthOf(request, panelPath),
      handler: makePanelNodeHandler({ host: mediaRemoteHost, basePath: panelPath }),
    }), 'media:webServer.panel-route');
    log?.('info', `面板数据后备路由已注册：${panelPath}（remote 缝断时 client fetch 兜底）`);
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
 * 可移植次序（2026-12-10 多机整改）：显式 config.mediaRoot → `process.env.DSH_HOME`（宿主启动
 * 脚本/systemd 声明的数据根：DGX=~/.dsh、Windows 便携版=D:\DSH\data）→ `ctx.storage.rootDir`
 * → `~/.dsh/media`。旧次序 ctx.storage 在前，现网解析到了 legacy store（~/.deepseek-harness/media），
 * 对象字节劈两处；现以 DSH_HOME 为准，且不再兜底 legacy。
 */
function resolveHome(ctx, config, log) {
  const root = config.mediaRoot
    ? path.resolve(config.mediaRoot.replace(/^~(?=$|\/|\\)/, os.homedir()))
    : (() => {
      if (process.env.DSH_HOME) return path.join(process.env.DSH_HOME, 'media');
      const fromStorage = typeof ctx.storage?.rootDir === 'function' ? ctx.storage.rootDir() : (typeof ctx.storage?.path === 'function' ? ctx.storage.path() : null);
      if (fromStorage) return path.join(String(fromStorage), 'media');
      return path.join(os.homedir(), '.dsh', 'media');
    })();
  const home = { root, objects: path.join(root, 'objects'), temp: path.join(root, 'temp'), workspace: process.env.DSH_WORKSPACE || process.cwd() };
  for (const d of [home.objects, home.temp]) fs.mkdirSync(d, { recursive: true });
  log?.('info', `media home=${home.root} objects=${home.objects}`);
  return home;
}
