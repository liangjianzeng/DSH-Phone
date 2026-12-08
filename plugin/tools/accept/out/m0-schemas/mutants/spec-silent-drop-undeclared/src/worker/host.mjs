// 宿主装配（产品路径）：`createMediaCore` 侧的 kernel 与 worker 通道**在这里真接起来**
// ────────────────────────────────────────────────────────────────────────────
// 为什么要有这个文件：`worker/index.mjs` 一直写着"产品路径只暴露两个东西（`createWorkerChannel`
// 与 `createWorker`）"，但仓里从来没有任何生产文件把 kernel 与通道接在一起 ——
// 全部 `createWorkerChannel(` 调用点都是自检/夹具/替身（lead 2026-12-04 让我给生产装配点的
// `file:line`，我扫完全仓只能回答"不存在"）。注释里的"产品路径"于是只是注释。
// 这个文件把它变成事实：**kernel 从这里进通道，IPC 错因此必须过 core 的唯一入账口**。
//
// 三条纪律（都是机判，写在 `selfcheck.mjs` 的组 8 里）：
//   1. **不给默认 kernel**。kernel 只能经 `opts.kernel` 交进来；拿不到就响亮 `BAD_SPEC`
//      （`reasons:['kernel_missing_no_default']`）。静默给个默认 kernel = 把"装配漏包"这条路
//      重新藏起来（lead 裁：正是今天罚过的那类兜底）。
//   2. **生产代码不读 `globalThis.__DSH_MEDIA_KERNEL__`**。想拿全局句柄走测试上下文的
//      `accept-impl/worker.mjs`（那条路会打上 `test-only` 标记，判据据此不认它是生产）。
//      宿主显式发布全局句柄，等于把"漏包"换了个体面的入口 —— 这里不开这个口子。
//   3. **不给默认存储/夹具合规**。`domains` 必须宿主注入；审批默认 **全拒**、compliance 默认 **无授权**。
//      默认值只许往"更严"的方向偏，不许往"能跑通"的方向偏。
//
// 出网纪律与其余 provider 相同：本文件零 fetch / 零 node:http，所有网络都经 worker 通道。
'use strict';

import { createMediaKernel } from '../core/kernel.mjs';
import { wrapIpcChannel } from '../core/ipc_ingest.mjs';
import { createLedgers } from '../ledgers/index.mjs';
import { createWorkerChannel as defaultChannelFactory } from './channel.mjs';

/** 生产通道的 kernel 来源标记：判据断言 `__ipcWrapSource === IPC_WRAP_SOURCE`。 */
export const IPC_WRAP_SOURCE = 'opts.kernel';

function hostError(code, message, extra = {}) {
  return Object.assign(new Error(`${code}: ${message}`), { code, ...extra });
}

/**
 * 装配 worker 通道：**唯一**允许把 kernel 交给通道的地方。
 * 包了之后出口错误先过 core 的唯一入账口（`core/ipc_ingest.mjs`）再**原样抛** ——
 * `code/transportStage/message` 一个字不动，`cancel/cancelAll/dispose` 不包。
 *
 * @param {object} opts 直接透传给通道工厂的选项（`home/secrets/noNet/logSink/…`），外加：
 * @param {any}    opts.kernel  必填，只能从这儿来（不给默认、不读全局）
 * @param {string} [opts.provider] 入账用的 provider 名
 * @param {string} [opts.runId]    run 归属；**帧号走 `opts.id`**，别拿它当 runId
 * @param {(o:object)=>any} [opts.workerChannelFactory] 通道工厂（测试注入用；生产走 channel.mjs）
 * @param {boolean} [opts.allowUnwrapped] 只给单元级测试：没 kernel 时返回**留痕的**裸通道而不是抛（产品路径不许用）
 * @param {(k:any,c:any,o:object)=>any} [opts.wrap]      入账壳（测试注入用；生产走 core/ipc_ingest.mjs）
 * @returns {any} 已入账的通道（带 `__ipcWrapped/__ipcWrapSource`）
 */
export function assembleWorkerChannel(opts = {}) {
  const factory = opts.workerChannelFactory ?? defaultChannelFactory;
  const wrap = opts.wrap ?? wrapIpcChannel;
  const kernel = opts.kernel ?? null;
  const raw = factory(opts);
  const bare = (why) => {
    try {
      Object.defineProperty(raw, '__ipcWrapped', { value: false, enumerable: true, configurable: true });
      Object.defineProperty(raw, '__ipcWrapWhy', { value: why, enumerable: true, configurable: true });
      Object.defineProperty(raw, '__ipcWrapSource', { value: null, enumerable: true, configurable: true });
    } catch { /* 冻结过的通道只丢计数，别把装配带崩 */ }
    return raw;
  };
  if (!kernel) {
    // 装配（`createMediaHost.workerChannel` / 验收槽位）**不**退回裸通道、**不**造默认 kernel：
    // 漏包必须响亮失败，"IPC 错从账本边上走过去"要在第一次装配时就炸出来。
    // 唯一的例外是 `allowUnwrapped`：那是"我知道我在拿原语做单元级测试"的显式声明
    // （判据 `ipc-ledger` 的第 1 条就是靠裸通道构造出来的，不能因为装配纪律把夹具也炸掉），
    // 通道上一定留 `__ipcWrapped:false + __ipcWrapWhy`，红留在判据里而不是被藏起来。
    if (opts.allowUnwrapped === true) return bare('没给 kernel 且显式声明 allowUnwrapped ⇒ 裸通道（IPC 错不入账，判据该红在这里）');
    throw hostError('BAD_SPEC', 'worker 通道需要 kernel（经 opts.kernel 交进来）⇒ 不给默认 kernel、不读全局句柄', {
      reasons: ['kernel_missing_no_default'],
      nextAction: '宿主装配请先建 kernel 再传进来：createMediaHost() 会替你做这件事；单元测试拿原语请显式 allowUnwrapped:true（并承认它不入账）',
    });
  }
  if (typeof wrap !== 'function') {
    throw hostError('DEPENDENCY_MISSING', 'core 没暴露 wrapIpcChannel ⇒ 通道无从入账（IPC 错会绕过账本）', {
      reasons: ['VOCAB_MISSING:wrapIpcChannel'],
      nextAction: '等 core 侧导出 wrapIpcChannel（core/ipc_ingest.mjs）；在那之前装配必须红，不许裸用通道',
    });
  }
  let wrapped = null;
  try {
    wrapped = wrap(kernel, raw, {
      provider: opts.provider ?? 'dsh-media-worker',
      runId: opts.runId ?? null, // 帧号是 opts.id（会被存成 reqId），不拿来当 runId
    });
  } catch (e) {
    // 入账壳自己炸 ⇒ 也响：不许"包不上就当我包过了"
    throw hostError('DEPENDENCY_MISSING', `wrapIpcChannel 抛了 ⇒ 通道未入账，不许当已入账：${e?.code || e?.name || ''} ${String(e?.message).slice(0, 120)}`, {
      reasons: ['ipc_wrap_failed'], cause: e,
    });
  }
  for (const k of ['stats', 'dispose', 'cancel', 'cancelAll', 'pid', 'hello']) {
    if (!(k in wrapped) && typeof raw[k] === 'function') wrapped[k] = raw[k].bind(raw);
  }
  Object.defineProperty(wrapped, '__ipcWrapped', { value: true, enumerable: true, configurable: true });
  Object.defineProperty(wrapped, '__ipcWrapSource', { value: opts.wrapSource ?? IPC_WRAP_SOURCE, enumerable: true, configurable: true });
  // 审计面：`__ipcWrapSource` 说的是"入账壳从哪儿拿到 kernel"（装配的契约值），
  // `__ipcKernelOrigin` 说的是"kernel 本身谁给的"——两者分开，才不至于换个入口就把漏包洗白。
  if (opts.kernelOrigin) {
    try { Object.defineProperty(wrapped, '__ipcKernelOrigin', { value: opts.kernelOrigin, enumerable: true, configurable: true }); } catch { /* 冻结就丢计数 */ }
  }
  return wrapped;
}

/** 审批默认全拒：默认值只许往更严偏。 */
const DENY_ALL_APPROVAL = Object.freeze({ requests: [], decide: () => false });
/** 合规默认无授权（缺 consent 的下游会撞 CONSENT_MISSING，而不是悄悄放行）。 */
const NO_COMPLIANCE = Object.freeze({ compliance: { status: 'unverified', consent: null, license: null, provenance: null } });

/**
 * 产品装配入口：kernel + ledgers + worker 通道，一次接好。
 * 谁该调它：宿主（插件入口 / 会话装配处）。判据 `ipc-ledger` 断言的就是这条路径上的通道
 * `__ipcWrapped===true && __ipcWrapSource==='opts.kernel'`。
 *
 * @param {object} opts
 * @param {{root:string,temp:string,objects:string,workspace:string,logs:string}} opts.home
 * @param {object} opts.domains 六个存储域（`media_runs/media_stats/media_assets/media_models/media_services/media_quota`）——**必须宿主注入**，不给夹具默认
 * @param {any} [opts.secrets] ticket vault
 * @param {any[]} [opts.providers]
 * @param {any[]} [opts.models] 注入的模型登记（指纹由宿主给，provider 不许自带 —— 那条缺陷已修）
 * @param {any[]} [opts.services]
 * @param {any} [opts.approval] 缺省＝全拒
 * @param {(o:object)=>any} [opts.complianceResolver] 缺省＝无授权
 * @param {()=>number} [opts.clock]
 * @param {(l:string,t:string)=>void} [opts.log]
 * @param {object} [opts.config]
 * @param {(o:object)=>any} [opts.kernelFactory] 生产默认 `createMediaKernel`；测试可注入
 * @param {(o:object)=>any} [opts.workerChannelFactory]
 * @param {(k:any,c:any,o:object)=>any} [opts.wrap]
 */
export function createMediaHost(opts = {}) {
  const {
    home, domains, secrets = null, providers = [], models = [], services = [],
    approval = DENY_ALL_APPROVAL, complianceResolver = () => NO_COMPLIANCE,
    clock = () => Date.now(), log = () => {}, config = {},
    egress = null, fleet = null, probeMedia = null,
    kernelFactory = createMediaKernel, workerChannelFactory = defaultChannelFactory,
    wrap = wrapIpcChannel,
  } = opts;

  if (!home || typeof home !== 'object' || !home.root) {
    throw hostError('BAD_SPEC', 'createMediaHost 需要 home（root/temp/objects/workspace/logs）⇒ 不猜目录、不用 os.tmpdir() 兜底', {
      reasons: ['home_missing'], nextAction: '宿主传自己的 home；测试可以自建临时目录，但那是测试的事',
    });
  }
  if (!domains && !(opts.kernel || opts.core)) {
    throw hostError('BAD_SPEC', 'createMediaHost 需要 domains（六个存储域）⇒ 不给默认存储，更不拿验收夹具的 storage_fake 顶产品路径', {
      reasons: ['domains_missing'], nextAction: '宿主注入六个域；若你已经有 core（kernel/core），把它交进来即可复用同一份账',
    });
  }

  // kernel 的来路只有三条，全部留痕在 `kernelOrigin`（判据可以查"这台的 kernel 究竟谁给的"）：
  //   · opts.kernel / opts.core —— 编排方已经把 core 建好了，装配复用同一个（同一个 domains 上
  //     开第二个 kernel 会双写账，复用才是对的）；
  //   · kernelFactory —— 装配自己建，生产默认 core/kernel.mjs:createMediaKernel。
  // 三条之外没有第四条：不读全局、不造默认。
  const handed = opts.kernel ?? opts.core ?? null;
  const kernelOrigin = handed ? (opts.kernel ? 'opts.kernel' : 'opts.core') : 'host.kernelFactory';
  // 账本只在**我们建 kernel** 时自己起；复用编排方交来的 core 时沿用它那一份，
  // 绝不在同一份 domains 上开第二个账本实例（双写比不写更糟）。
  const ledgers = domains ? createLedgers({ domains, log }) : (handed?.ledgers ?? null);
  const kernel = handed || kernelFactory({
    home, domains, clock, log, providers, egress, fleet, probeMedia,
    approval, complianceResolver, faults: {}, config,
  });
  if (!kernel || typeof kernel.wrapWorkerChannel !== 'function') {
    // 造出来的东西没有入账口 ⇒ 说明装配面接错人，响，不许带着裸通道上路
    throw hostError('DEPENDENCY_MISSING', 'kernelFactory 交出来的对象没有 wrapWorkerChannel ⇒ 通道无从入账', {
      reasons: ['kernel_lacks_wrap_api'], nextAction: 'core 侧导出 wrapWorkerChannel（kernel.mjs:271）后再装配',
    });
  }
  if (models?.length) void kernel.seedModels(models);
  if (services?.length) void kernel.seedServices(services);

  const opened = [];
  const host = {
    kernel,
    ledgers,
    /** 产品路径的通道装配：kernel 从这里进，出口错误因此必过唯一入账口。 */
    workerChannel(o = {}) {
      const w = assembleWorkerChannel({
        home, secrets, clock,
        logSink: o.logSink ?? defaultLogSink(log),
        ...o,
        kernel, // 放在展开之后：编排方不许用 opts.kernel 覆盖成别的
        kernelOrigin,
        workerChannelFactory,
        wrap,
      });
      opened.push(w);
      return w;
    },
    /** 已开通道数（收尾清点用；漏 dispose 会被这里抓到）。 */
    openChannels: () => opened.length,
    async dispose(reason = 'host-dispose') {
      const errs = [];
      for (const w of opened.splice(0).reverse()) {
        try { await w.dispose?.(reason); } catch (e) { errs.push(`${e?.code || e?.name}: ${String(e?.message).slice(0, 80)}`); }
      }
      return { closed: true, errors: errs };
    },
  };
  return host;
}

/** 通道日志默认只回灌给宿主的 log()：落盘策略归宿主，本文件不碰 fs。 */
function defaultLogSink(log) {
  return { file: null, write: (lvl, txt) => { try { log(lvl, txt); } catch { /* 日志面不许带崩装配 */ } } };
}
