// P2 编排闭环：fleet 的**生产装配**（把 src/fleet/** 的真实现接进 kernel.fleet）。
// ────────────────────────────────────────────────────────────────────────────
// 现状（核查结论，2026-12-07）：M1 线已把 fleet 的台账/探测/Manager 只读/反作弊/日志
// 续读全部落地（src/fleet/**，m1_fleet.mjs 验收在跑），但**生产装配缺席**——
// index.mjs 建 kernel 时不传 fleet ⇒ kernel.fleet=null ⇒ media_service 的写操作
// 一律"fleet 未注入 ⇒ 拒绝执行"。本文件补的就是这条装配缝：
//
//   · transport：包 kernel.egress（出网唯一出口，§1.3）——fleet 面全只读 GET，
//     出口规则表（allowlist/observationOnly）先决，被拒留痕（fleet.mjs audit 同款）。
//   · store：kernel.store 的 services/egress_log 表（与 media_service list/status 同一本账，
//     不另开第二本）。
//   · supervisor：**不注入**——Lane C 的整组托管（Windows Job Object/两 PID 一起停）未落地，
//     start/stop/restart 由 fleet.mjs lifecycle 响亮拒（DEPENDENCY_MISSING 点名归属），
//     logs 的 supervisor.readAt 缺席 ⇒ 工具线明说"读不到 ≠ 没有日志"。不拼 taskkill 装已实现。
//   · ledgers：kernel 的 appendStat（审计进同一本 media_stats）。
//   · 观测探针：nvidia-smi CLI + ComfyUI /system_stats（经 egress）——显存准入四级链的
//     生产数据源（GB10 上 nvidia-smi 报 [N/A] ⇒ 自动降级 unobserved，不猜数）。
//
// 纪律：本文件**不含第二套判定**——起停判定在 fleet.mjs lifecycle、观测归一在
// admission/observe.mjs、egress 规则在 worker/egress.mjs。这里只装配与归因。
'use strict';
import { execFile } from 'node:child_process';
import { createFleet } from '../fleet/index.mjs';
import { createAdmission } from '../accept-impl/admission.mjs';
import { createPosixSupervisor } from './supervisor-posix.mjs';

/** nvidia-smi CLI 探针（--query-compute-apps 的 used_memory 在 Windows 上是 [N/A] ⇒ 归一层收 null）。 */
function nvidiaSmiProbe() {
  return new Promise((resolve) => {
    execFile('nvidia-smi', [
      '--query-gpu=name,memory.total,memory.used,memory.free,driver_version',
      '--query-compute-apps=pid,process_name,used_memory',
      '--format=csv,noheader,nounits',
    ], { timeout: 10_000, windowsHide: true }, (e, stdout) => {
      if (e) { resolve(null); return; }   // CLI 不在/超时 ⇒ 交降级链记原因，不重试成风暴
      const lines = String(stdout || '').trim().split('\n').filter(Boolean);
      if (!lines.length) { resolve(null); return; }
      const head = lines[0].split(',').map((s) => s.trim());
      const num = (s) => (/^\d+$/.test(s) ? Number(s) : null);   // [N/A] ⇒ null（不折算、不报 0）
      const out = {
        ok: true,
        gpu: head[0] || null, driver: head[4] || null,
        total_MiB: num(head[1]), used_MiB: num(head[2]), free_MiB: num(head[3]),
        compute_apps: lines.slice(1).map((l) => {
          const c = l.split(',').map((s) => s.trim());
          return { pid: num(c[0]), process_name: c[1] || null, used_memory_MiB: num(c[2]) };
        }),
        observedAt: Date.now(),
      };
      resolve(out);
    });
  });
}

/**
 * 生产 fleet 装配（index.mjs 在 kernel 创建后调用；失败响亮抛，不静默降级成"没有 fleet"）。
 * @param {object} deps
 * @param {object} deps.kernel     createMediaKernel 产物（store/egress/clock/log）
 * @param {(l:string,t:string)=>void} [deps.log]
 * @param {boolean} [deps.noNet]  config.noNet（验收/离线模式 ⇒ 不出真网，探针全 null）
 */
export function createProdFleet({ kernel, log = () => {}, noNet = false } = {}) {
  if (!kernel || !kernel.store || !kernel.egress) {
    throw new Error('createProdFleet 需要 kernel（store/egress）—— 出网唯一出口缺席时不装 fleet（不 fallback 裸 fetch）');
  }
  const egressHttp = kernel.egress.http;

  // transport：只 GET（fleet 面全只读）；出口先过 egress 规则表，被拒抛 EGRESS_DENIED（fleet 侧留痕）。
  const transport = {
    async request({ url, method = 'GET', headers = {}, timeoutMs } = {}) {
      const m = String(method || 'GET').toUpperCase();
      if (m !== 'GET') throw Object.assign(new Error(`fleet transport 只读面不许发 ${m}：${url}`), { code: 'MANAGER_DENIED' });
      const r = await egressHttp({ url, method: 'GET', headers, timeoutMs, traceId: 'fleet' });
      return { status: Number(r?.status ?? 0), json: r?.json ?? null, body: r?.json != null ? JSON.stringify(r.json) : null, headers: r?.headers ?? {} };
    },
  };

  // gate：kernel.egress 内部已有 EgressGate；fleet 侧再包一层 evaluate（同一规则表，不另立）。
  // egreeGate 实例没经 kernel 露出 ⇒ 用 egressHttp 的拒绝行为兜底：规则表拒 ⇒ http 抛
  // EGRESS_DENIED ⇒ fleet audit 留痕。这里给 fleet 一个恒 allow 的 evaluate 会让审计丢 rule，
  // 所以如实回 'egress-channel'（规则细节在 egress 审计里，不复制第二份规则表）。
  const gate = { evaluate: () => ({ allow: true, rule: 'egress-channel' }) };

  // **读时补齐**（冒烟 2026-12-07 真踩过第二个坑）：boot/GUI 播种的 serviceRow 是
  // `{id, provider, running, endpoint, lanes, observationOnly, containment}`——没有 fleet
  // 台账记录的 `name/type/mode`。fleet.mjs 的 requireService/status/lifecycle 全按
  // `rec.name` 作键回写（`servicesT.put(rec.name, next)`）⇒ 播种行直接进 fleet 会
  // `KvError: key 必须是非空字符串，收到 undefined`。修法：**只包 fleet 这一份表视图**，
  // get/entries 读时把缺的 name/type/mode 从播种行推导补齐（name=id 键、type=custom、
  // mode=external——不猜 managed）；put/delete 直通真表。kernel 工具面的 list/status
  // 读的是**未包装**的真表（tools/index.mjs tables.services）⇒ 面板行字段集合不动，
  // m1_ui 的锚点对账不受影响；fleet 回写的富化行（带 name/type/mode/state）留在真表里，
  // list 映射只挑锚点字段，多出来的字段面板看不见。
  const svcTable = kernel.store.servicesTable();
  const fleetShape = (rec, key) => (rec && typeof rec === 'object'
    ? { ...rec, name: rec.name ?? rec.id ?? key ?? null, type: rec.type ?? 'custom', mode: rec.mode ?? 'external' }
    : rec);
  const servicesView = {
    async get(key) { return fleetShape(await svcTable.get(key), key); },
    async entries() { const out = []; for (const [k, v] of await svcTable.entries()) out.push([k, fleetShape(v, k)]); return out; },
    put: (key, rec) => svcTable.put(key, rec),
    delete: (key) => svcTable.delete(key),
  };

  const fleet = createFleet({
    // **形状适配（冒烟 2026-12-07 真踩过）**：kernel.store.servicesTable 是**访问器**
    // `() => table`（call 一次才拿到表对象）；fleet.mjs:42 的 `opts.store?.servicesTable`
    // 直接当表用（`.get`/`.put`/`.entries`）。两种递法都错：
    //   · 递访问器本体 ⇒ fleet 拿到函数当表（`servicesT.get is not a function`）；
    //   · 递 `() => kernel.store.servicesTable()`（再包一层）⇒ 同样函数当表。
    // 正解：**call 一次**把表对象递进去（与 m1_fleet 判据的 domains 路径同形——
    // 判据走 `opts.domains.services.table('services')` 拿到的也是表对象）。
    // 代价：表对象在装配期固化（kernel.store 的表是惰性访问器，域在 boot 期已开 ⇒ 安全）。
    // servicesTable 递的是**读时补齐视图**（servicesView，见上方装配注释）——播种行缺
    // name/type/mode 会在 fleet 回写时炸 BAD_KEY，视图在读侧补齐，写侧直通真表。
    store: {
      servicesTable: servicesView,
      egressLogTable: kernel.store.egressLogTable(),
      servicesGlobal: kernel.store.servicesGlobal(),
    },
    transport, gate,
    ledgers: { appendStat: kernel.appendStat },
    // supervisor（2026-12-07 落地）：POSIX 整组托管——start spawn detached 子进程
    // （独立进程组）、stop kill(-pgid) 整组终止、readAt 日志续读。Windows 侧
    // （Job Object）未落地 ⇒ win32 不注入（lifecycle 响亮拒，不拼 taskkill 装）。
    ...(process.platform === 'win32' ? {} : { supervisor: createPosixSupervisor({ kernel, log }) }),
    localOs: process.platform === 'win32' ? 'windows' : 'linux',
    log: (l, m) => log(l, `fleet: ${m}`),
    now: kernel.clock,
  });

  // 观测探针（显存准入四级链的生产数据源）：**只注入 nvidia-smi CLI**。
  // ComfyUI /system_stats 自报侧故意不接：本机 :8188 是 0.46.0-fake，它报的显存数
  // 不可用作准入依据（admission.mjs 头注①）；自报侧接进来只会让"不可信观测"污染四级链。
  // GB10 上 nvidia-smi 报 [N/A] ⇒ normalizeNvidiaSmi 收 null ⇒ 自动降级 unobserved 串行，
  // 不猜数（m1_admission 的②③条就是判这个的）。noNet ⇒ 探针全 null（离线验收/判据模式）。
  const admission = createAdmission({
    clock: kernel.clock,
    appendStat: kernel.appendStat,
    log,
    config: kernel.config?.compute,
    nvml: null,                                   // GB10 NVML 掉线（真机实证）⇒ 不注入，链上留痕"未注入探针"
    nvidiaSmi: noNet ? null : nvidiaSmiProbe,
    systemStats: null,                             // 自报侧不可信（:8188 fake）⇒ 不注入（见上）
  });

  return { fleet, admission };
}