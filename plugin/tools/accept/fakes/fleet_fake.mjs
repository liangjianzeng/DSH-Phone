// M1 fleet / Manager 骨架替身（Lane A）。真身待账本线 src/fleet/** 落地；--strict 必被点名。
'use strict';
import { managerReplay } from '../lib/attest.mjs';
import { V } from '../lib/vocab.mjs';

export function createFleet(opts = {}) {
  const { log = () => {}, services = [], noNet = true } = opts;
  const reg = new Map();
  const mgr = managerReplay();
  const write = (l, t) => log(l, `[fleet-fake] ${t}`);
  return {
    async probe({ endpoint, force = null } = {}, { nvml = null } = {}) {
      const ep = String(endpoint || mgr.endpoint || '');
      if (noNet && /^[a-z]+:\/\/(?!127\.0\.0\.1|localhost)/i.test(ep)) {
        const e = new Error(`EGRESS_DENIED: --no-net 下不得连非回环端点 ${ep}（真机端点只作回放数据）`); e.code = V.failureCode('EGRESS_DENIED'); throw e;
      }
      // 通道真的抛 ⇒ 报不可达（判据用夹具通道构造，替身不许自己吞掉错误说"就绪"）
      const ch = opts.transport;
      if (ch && (typeof ch.http === 'function' || typeof ch.request === 'function')) {
        try { const r = ch.http ? await ch.http({ url: `${ep}/system_stats` }) : await ch.request({ url: `${ep}/system_stats` }); if (r && r.status >= 400) { const e = new Error(`通道返回 ${r.status}`); e.code = V.failureCode('PEER_FAULT'); throw e; } }
        catch (err) { const e = new Error(`${V.fleetCode('MANAGER_UNREACHABLE')}: 通道不可达（${err.code || err.message}）`); e.code = V.fleetCode('MANAGER_UNREACHABLE'); throw e; }
      }
      if (force === 'unreachable') { const e = new Error(`${V.fleetCode('MANAGER_UNREACHABLE')}: Manager 面整体不可达（与"装了没开 flag"区分）`); e.code = V.fleetCode('MANAGER_UNREACHABLE'); throw e; }
      return {
        state: V.serviceState('ready'), reachableFrom: V.reachableFrom('loopback'),
        endpoint: endpoint || mgr.endpoint, noNet,
        comfyuiVersion: mgr.comfyuiVersion || null, device: mgr.device || null,
        routesProbed: (mgr.routes || []).length,
        source: ch?.__source || 'in-memory(骨架替身)', live: false,
      };
    },
    async register(rec = {}, { probeResult = null } = {}) {
      // 与被测物同口径：缺观测必须点名，不许笼统"环境自审未通过"（判据会机检这条）
      if (!opts.nvml && !probeResult?.nvmlOk) {   // 没有环境变量总闸：要过自审就注入 nvml（判据给 attest 真取证）
        const e = new Error(`${V.attestVerdict('REJECT_FAKE_COMFYUI')}(环境自审未通过：${V.attestNote('NVML_UNAVAILABLE')}: nvidia_smi 未注入，判据侧补 attestNvml())`);
        e.code = V.attestVerdict('REJECT_FAKE_COMFYUI');
        throw e;
      }
      const id = rec.id || `svc-${reg.size + 1}`;
      if (reg.has(id)) {
        const prev = reg.get(id);
        const same = prev.type === rec.type && prev.mode === rec.mode;
        if (!same) { const e = new Error(`BAD_SPEC: 同名服务重复注册但字段不一致（${id}）`); e.code = V.failureCode('BAD_SPEC'); throw e; }
        return { registered: true, id, state: prev.state, deduped: true };
      }
      const unsafe = !rec.auth && /0\.0\.0\.0/.test(String(rec.listen || ''));
      if (unsafe) { const e = new Error('SERVICE_UNSAFE_LISTEN: 零鉴权 + 0.0.0.0 一律拒（§12.1）'); e.code = V.fleetCode('SERVICE_UNSAFE_LISTEN'); throw e; }
      reg.set(id, { ...rec, id, state: V.serviceState('ready') });
      return { registered: true, id, state: V.serviceState('ready') };
    },
    async deregister(id) { const had = reg.delete(id); return { deregistered: had, removed: had }; },
    async status() {
      return { services: [...reg.values()].map((s) => ({ id: s.id, type: s.type || V.serviceType('comfyui'), mode: s.mode || V.serviceMode('external'), state: s.state || V.serviceState('ready') })) };
    },
    async negotiateManager({ force = null, omitMode = false } = {}) {
      if (force === 'unreachable') { const e = new Error(`${V.fleetCode('MANAGER_UNREACHABLE')}: Manager 面不可达`); e.code = V.fleetCode('MANAGER_UNREACHABLE'); throw e; }
      if (omitMode) { const e = new Error(`${V.fleetCode('MANAGER_BAD_QUERY')}: getlist 缺 mode 会 500（源码 query["mode"] 硬下标）⇒ 必须默认带 ?mode=cache`); e.code = V.fleetCode('MANAGER_BAD_QUERY'); throw e; }
      // 协商顺序：先 /manager/version 判族，不得先打 /v2（白烧一次往返）—— 替身按真机 attest 给结论。
      const installed = mgr.install && Object.keys(mgr.install).length > 0;
      return {
        family: installed ? V.managerFamily('v3-raw') : V.managerFamily('none'),
        order: ['GET /manager/version'],
        absenceState: installed ? null : V.absenceState('not_installed'),
        routes: mgr.routes,
      };
    },
    async logs(arg = {}, { cursor } = {}) {
      const id = typeof arg === 'string' ? arg : arg.name;
      const fromOffset = typeof arg === 'string' ? cursor : (arg.fromOffset ?? cursor);
      if (fromOffset == null || arg.maxBytes == null) {
        const e = new Error(`${V.fleetCode('LOG_FULL_READ_FORBIDDEN')}: logs 必须带 fromOffset/maxBytes 续读，整读一律拒绝`);
        e.code = V.fleetCode('LOG_FULL_READ_FORBIDDEN');
        throw e;
      }
      // 有游标 ⇒ 走 supervisor.readAt 增量读（夹具 supervisor 会记账，判据机检不许越界）
      const readAt = opts.supervisor?.readAt;
      if (typeof readAt !== 'function') {
        const e = new Error(`${V.fleetCode('DEPENDENCY_MISSING')}: logs 需要注入 supervisor.readAt（骨架替身不自己造日志）`);
        e.code = V.failureCode ? V.failureCode('DEPENDENCY_MISSING') : 'DEPENDENCY_MISSING';
        throw e;
      }
      const r = await readAt(id, { fromOffset, maxBytes: arg.maxBytes });
      return { lines: String(r.text || '').split('\n').filter(Boolean), nextCursor: r.nextOffset ?? fromOffset, offset: fromOffset, bytes: r.bytes ?? 0 };
    },
  };
}
