// 验收适配层：把 **fleet / Manager 只读面的真实现**挂到 `tools/accept` 的装配点上（M1-05/06/07）
// ────────────────────────────────────────────────────────────────────────────
// 用法（`tools/accept/lib/contract.mjs` 的 CANDIDATES.fleet 第一条就是 `src/fleet/index.mjs`，
// 所以零注入也能被发现；显式注入写法不变）：
//   node tools/accept/m1_fleet.mjs --case register \
//        --impl fleet=$(pwd)/dsh-media-core/src/accept-impl/fleet.mjs
//   或 DSH_ACCEPT_IMPL_FLEET=<同上绝对路径>
//
// **本文件只做两件事**：给装配点一个 `createFleet` 工厂 + 声明哪些成员已落地、哪些属另两条线。
// 判定逻辑一律在 `src/fleet/**`，这里不写第二套（两个真相迟早各说各话）。
//
// **诚实边界**：`start/stop/restart` 属 Lane C 的整组托管（Windows Job Object、两 PID 一起停），
// `seedServices/reconcileModels/usedByOf` 属 core（M0-16/17）；没注入就抛 `DEPENDENCY_MISSING`
// 并点名归属，绝不拿替身判绿。也不提供任何"跳过反作弊 / 放行写面 / 绕过 egress"的开关 ——
// 有开关的闸门等于没有闸门。
'use strict';
import { createFleet as createFleetContract, FLEET_VERSION } from '../fleet/index.mjs';
import { createManagerClient, classifyAbsence, isWritePath, managerManualCommands } from '../fleet/manager.mjs';
import { judgeEnvironment } from '../fleet/attest.mjs';
import { collectCustomNodeVersions } from '../fleet/probe.mjs';
import { fleetError } from '../fleet/errors.mjs';

/** 本适配层真正落地的成员（`CONTRACT.fleet.methods` 六个都在里面）。 */
export const REAL_MEMBERS = Object.freeze([
  'probe', 'register', 'deregister', 'status', 'negotiateManager', 'logs',          // 契约六件
  'list', 'models', 'managerSurface', 'healOnBoot', 'unregister',                    // §12 管理面
  'nodeCatalog', 'installedNodes', 'externalModels', 'configGears', 'manualCommands', // Manager 只读
  'judgeEnvironment', 'classifyAbsence', 'collectCustomNodeVersions', 'isWritePath',   // 纯函数（口径唯一之家）
]);
/** 契约可能要求、但归属另两条线的成员（调用即 DEPENDENCY_MISSING，除非显式注入）。 */
export const DELEGATED_MEMBERS = Object.freeze(['start', 'stop', 'restart', 'seedServices', 'reconcileModels', 'usedByOf']);
const OWNER = {
  start: 'M1 服务托管（Lane C 的 supervisor：整组启停 + Windows Job Object）',
  stop: 'M1 服务托管（Lane C 的 supervisor）',
  restart: 'M1 服务托管（Lane C 的 supervisor）',
  seedServices: 'M0-17/M1（core 的 media_services 播种）',
  reconcileModels: 'M0-16（core 的 media_models 对账）',
  usedByOf: 'M0-16（media_assets 血缘 → 引用计数，由 core 提供 resolver）',
};

/**
 * 装配点入口：转调 `src/fleet/index.mjs` 的契约工厂，再把"归属另两条线"的成员换成照实抛错。
 * @param {{log?:Function, noNet?:boolean, clock?:Function, domains?:any, store?:any, transport?:any,
 *          gate?:any, ledgers?:any, supervisor?:any, credentials?:any, usedByResolver?:Function,
 *          readConfigIni?:Function, fetchImpl?:Function, localOs?:string|null}} opts
 */
export function createFleet(opts = {}) {
  const fleet = createFleetContract(opts);
  const notLanded = (member) => async () => {
    throw fleetError('DEPENDENCY_MISSING',
      `${member} 未落地：属 ${OWNER[member]}。fleet 适配层不代打替身 —— 注入对应实现再来判这条。`,
      { member, owner: OWNER[member] });
  };
  return {
    ...fleet,
    // 起停是进程动作，不是 HTTP：没有 Lane C 的 supervisor 就照实说缺件（不拼 Start-Process、不另造托管）
    start: opts.supervisor?.start ? fleet.start : notLanded('start'),
    stop: opts.supervisor?.stop ? fleet.stop : notLanded('stop'),
    restart: opts.supervisor?.restart ? fleet.restart : notLanded('restart'),
    seedServices: notLanded('seedServices'),
    reconcileModels: notLanded('reconcileModels'),
    usedByOf: opts.usedByResolver ? fleet.usedByOf ?? notLanded('usedByOf') : notLanded('usedByOf'),
    __accept: { version: FLEET_VERSION, real: REAL_MEMBERS, delegated: DELEGATED_MEMBERS },
  };
}

/** 显式注入时也可用这个名字（与契约 factory 同名等价）。 */
export { createFleet as createFleetImpl };

/**
 * 默认 transport：**必须注入 fetch 实现与 egress gate**，本层不默认碰网络（§1.3 出网只有一个口子）。
 */
export function makeEgressTransport({ fetchImpl, gate, timeoutMs = 15_000 } = {}) {
  if (typeof fetchImpl !== 'function') {
    throw fleetError('DEPENDENCY_MISSING', 'makeEgressTransport 需要注入 fetchImpl：适配层不默认用 globalThis.fetch，否则等于绕过 §1.3 的出口规则表');
  }
  if (!gate || typeof gate.evaluate !== 'function') {
    throw fleetError('DEPENDENCY_MISSING', 'makeEgressTransport 需要注入 egress gate（否则出口没有规则表可查）');
  }
  return {
    async request({ url, method = 'GET', headers, timeoutMs: perCall }) {
      const v = gate.evaluate(url, method);
      if (!v.allow) throw fleetError('EGRESS_DENIED', `出口被规则 ${v.rule} 拒绝：${method} ${url}`, { rule: v.rule, url });
      const ac = new AbortController();
      const to = setTimeout(() => ac.abort(), perCall || timeoutMs);
      try {
        const res = await fetchImpl(url, { method, headers, signal: ac.signal, redirect: 'manual' });
        const body = typeof res?.text === 'function' ? await res.text() : String(res?.body ?? '');
        return { status: Number(res?.status ?? 0), body };
      } finally {
        clearTimeout(to);
      }
    },
  };
}

export { judgeEnvironment, classifyAbsence, collectCustomNodeVersions, isWritePath, managerManualCommands, createManagerClient };

/** 判据侧识别用标记（与 accept-impl/ledgers.mjs 同形状）。 */
export const DSH_ACCEPT_IMPL = {
  lane: 'M1-05/06/07（fleet 台账 + Manager 只读 + 反作弊）',
  owner: 'impl-ledgers',
  version: FLEET_VERSION,
  real: REAL_MEMBERS,
  delegated: DELEGATED_MEMBERS.map((m) => ({ member: m, owner: OWNER[m] })),
  switches: Object.freeze({ bypassAttest: '不提供', allowWrites: '不提供', skipEgressGate: '不提供' }),
};
