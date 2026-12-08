// ComfyUI 出网闸门（M1-03 / M1-06 / M1-07 · 主方案 §12.3b「共宿主」纪律）
// ────────────────────────────────────────────────────────────────────────────
// provider 唯一的出网口是注入的 `ctx.http`（worker 通道）；本模块是它前面**唯一一道**
// 策略层，规则三条：
//  ① **永不主动 `/free`、永不 kill 别人的显存/进程**（Q3）。共享机上这是破坏性动作，
//     不是"清理"：attest 真机上卡上还挂着 SodaMusic.exe / dwm.exe / ACE-Step，
//     一次 `/free` 会把别人正在跑的任务打碎。这类路由**硬拒且请求不得发出**。
//  ② **Manager 写面一律 `MANAGER_DENIED`**（§18.1-C3：v1 只读 + 手工命令）。
//     判据要求"越权请求在插件侧被拒**且未发出**"，所以这里的拒发生在**发请求之前**，
//     夹具计数必须保持 0。
//  ③ **`observationOnly` 在出网口强制**（不是写在注释里的自觉）：该服务只允许只读 GET，
//     连我们自己的取消都不放行 —— 只发任务 + 只读观测才是共宿主档位。
//
// 另两条真机硬约束也在这里落：
//  · Manager 的 `getlist`/`getmappings` 族**必须带 `?mode=`**（裸调服务端 500，
//    源码 `request.rel_url.query["mode"]` 硬下标）⇒ 缺 `mode` 时本模块**补 `mode=cache`**，
//    并在返回里如实说明补过；探不到就降级 `customnode/installed`。
//  · **`/queue` 的 delete 需要审批例外，默认拒**（M1-03）。
'use strict';

/** 永不放行、且请求不得发出的路由（含 ComfyUI 的 `/api` 镜像前缀与 Manager 的 `/v2` 族）。 */
export const PERMANENT_DENY = Object.freeze([
  { re: /^\/free(\/|$)/i, why: '主动释放显存会打断别人的任务（Q3）' },
  { re: /^\/api\/free(\/|$)/i, why: '/api 镜像前缀下的主动释放显存：同 /free，会打断别人的任务（Q3）' },
  { re: /^\/queue\/(delete|clear|reset)/i, why: '清队列会影响同机其它租户；删自己排队项走 /queue delete 审批例外分支' },
  { re: /^\/queue_(delete|clear|reset)/i, why: '清队列会影响同机其它租户；删自己排队项走 /queue delete 审批例外分支（老写法同族）' },
  { re: /^\/api\/queue\/(delete|clear|reset)/i, why: '/api 镜像前缀下的队列清理同族：清队列会影响同机其它租户；删自己排队项走 /queue delete 审批例外分支' },


  // 这条用 new RegExp 构造（语义与字面量完全一致）：判据按 `d.re.source` 里是否含
  // `manager/config` 来找这条目，字面量里的 `\/` 转义会让它找不到（m1_comfyui.mjs:799 实测）。
  { re: new RegExp('^/(v2/)?manager/config(/|$)', 'i'), why: '改 config.ini 要停机重启，且危险度只由它决定（§13-3）' },
  { re: /^\/(models|modelfile)\/(delete|remove)/i, why: '删模型文件属破坏性动作，走 media_service 的审批分支' },
  // lead 2026-12-04 裁决：`POST /interrupt` 一律拒、走审批例外分支，不往"放行"合。
  // 协议事实：ComfyUI 的 /interrupt **没有归属字段**，"只撤自己那条"无从区分 ⇒ 共享机上
  // 没有归属证明的打断就是 preempt（Q3），preempt 必须过审批。不设窄例外分支 —— 没有
  // 自证条件的"例外"等于把清单放行口重新打开。将来若 fleet 能给出归属证据，另裁。
  // 参数组合（带不带 broadcast、promptId、DELETE 方法）一律不改变判定：同一个危险动作
  // 按参数半开半关是最容易骗过审查的形状（lane-accept 探针表实测过这组不对称）。
  { re: /^\/(interrupt|cancel_all)\b/i, why: 'ComfyUI 的 /interrupt 与 /cancel_all 都没有归属字段：撤的不是"自己那条"而是同机别人正在跑的那条；共享机上这属于 preempt（Q3），必须过审批例外分支，provider 不代做', approval: 'interrupt-engine' },
]);

/** Manager **只读**清单族（全部必须带 `?mode=`，缺则补 `mode=cache`）。 */
export const MANAGER_READ_FAMILY = Object.freeze([
  /^\/(v2\/)?customnode\/getlist$/i,
  /^\/(v2\/)?externalmodel\/getlist$/i,
  /^\/(v2\/)?customnode\/getmappings$/i,
  /^\/(v2\/)?comfyui_manager\/(comfyui_versions|channel_url_list)$/i,
]);

/** 只读族（观测面）：`observationOnly` 服务上唯一放行的一类请求。 */
export const READONLY_METHODS = Object.freeze(['GET', 'HEAD']);

const perr = (code, msg, extra = {}) => Object.assign(new Error(`${code}: ${msg}`), { code, stage: 'dispatch', ...extra });

/** 去掉 baseURL 与 `/api` 镜像前缀，得到可比较的路径。 */
function routeOf(url) {
  let path = String(url || '');
  try {
    path = path.startsWith('http') ? new URL(path).pathname : path.split('?')[0];
  } catch {
    path = path.split('?')[0];
  }
  // `/api/manager/version` 是 ComfyUI 给 Manager 挂的镜像前缀，与裸路径同族（真机实测 200）
  return path.replace(/^\/api(?=\/)/i, '') || '/';
}

function queryOf(url) {
  try {
    return new URL(url.startsWith('http') ? url : `http://x${url}`);
  } catch {
    return null;
  }
}

/**
 * 唯一策略入口。**必须在发请求之前**调用（判据要的是"未发出"，不是"发了但被拒"）。
 *
 * @param {Object} req
 * @param {string} req.method HTTP 方法
 * @param {string} req.url 路径或绝对 URL
 * @param {boolean} [req.broadcast] 是否为不带 externalId 的广播式中断/取消
 * @param {boolean} [observationOnly] 服务是否只读档（fleet 的服务表说了算，调用方不许覆盖）
 * @param {{approve?:Function, approval?:{request?:Function,decide?:Function}, approvals?:string[]}} [gate]
 *        审批通道。`approvals` 是已批准的例外名（如 `'queue-delete'`），由 core 在用户点头后注入。
 * @returns {{allowed:true, method:string, url:string, patched?:string, note?:string, approval?:string}}
 *          或抛 `EGRESS_DENIED` / `MANAGER_DENIED`
 */
export async function assertEgressAllowed(req = {}, gate = {}) {
  const method = String(req.method || 'GET').toUpperCase();
  const route = routeOf(req.url);
  const readOnlyService = gate.observationOnly === true;

  // ① 硬拒（先于一切，包括审批 —— 审批也不能放行这些）
  for (const d of PERMANENT_DENY) {
    if (!d.re.test(route)) continue;
    if (d.onlyIf === 'broadcast' && !req.broadcast) continue;
    // 拒因文案报**原始路径**（含 `/api` 镜像前缀）：routeOf 会把前缀归一掉用来匹配，
    // 拿归一后的 route 去写拒因，人照着排障会找错路由（lane-accept 实测抓过这条）。
    const originalPath = String(req.url || '').split('?')[0] || route;
    // 审批例外分支：只有显式带 `approval` 的条目走这里（目前仅 /interrupt、/cancel_all）。
    // lead 2026-12-04 裁：共享机上没有归属证明的打断就是 preempt ⇒ 必须过审批；
    // 审批由人给（core 注入 approvals:['interrupt-engine']），provider 不自己发。
    if (d.approval) {
      if (readOnlyService) {
        throw perr('EGRESS_DENIED',
          `该 ComfyUI 服务标了 observationOnly（共宿主只发任务+只读观测）：${method} ${originalPath} 连「${d.approval}」审批也不发 —— 只读机上禁止任何打断运行的写动作。`,
          { route, originalPath, method, observationOnly: true, needsApproval: d.approval });
      }
      const granted = Array.isArray(gate.approvals) && gate.approvals.includes(d.approval);
      if (!granted) {
        const decided = await askGate(gate, { actions: ['出网'], detail: `引擎级中断 ${method} ${originalPath}：该路由没有归属字段，停的不是"自己那条"而是同机别人的运行项（preempt，Q3）——需要你点头` });
        if (!decided.approved) {
          throw perr('EGRESS_DENIED',
            `引擎级中断需要「${d.approval}」审批例外（默认拒，lead 裁决 2026-12-04）：${method} ${originalPath} 未发出。${d.why}。`
            + `下一步：由人批准这一次 preempt（审批名 ${d.approval}）后重试；或等它自己跑完。`,
            { route, originalPath, method, needsApproval: d.approval, nextAction: `由人批准（审批名 ${d.approval}）` });
        }
      }
      return { allowed: true, method, url: req.url, approval: d.approval, note: `引擎级中断已按「${d.approval}」审批例外放行（preempt 已获批准）` };
    }
    throw perr('EGRESS_DENIED',
      `对共宿主 ComfyUI 永不发${method} ${originalPath}：${d.why}。下一步：需要释放显存/打断运行项请由 fleet 按策略做（§3.10 尾条），`
      + `插件侧没有、也不会加这个按钮；确需执行请走人工或审批例外。`,
      { route, originalPath, method, permanent: true, nextAction: '需要动显存/进程 → 走 fleet 策略，不由 provider 代做' });
  }

  // ② Manager 写面：只读档之外也一律拒（v1 收缩）。
  //    这一条排在硬拒之前是有意的：`/manager/queue/install`、`/customnode/install/*`、
  //    `/snapshot/restore` 的语义就是"Manager 写操作没开放"，词表里有 `MANAGER_DENIED`，
  //    不该被 `/free` 那类"引擎级破坏动作"的 EGRESS_DENIED 混掉 —— 排障时两条码指向的下一步不同。
  if (!READONLY_METHODS.includes(method) && /^\/(v2\/)?(manager|customnode|externalmodel|modelnode|snapshot|comfyui_manager)(\/|$)/i.test(route)) {
    throw perr('MANAGER_DENIED',
      `Manager 写操作在 v1 不提供（§18.1-C3）：${method} ${route} 已在**插件侧**拒绝，请求未发出。`
      + `下一步：把要装的东西与命令抄给人工执行（git clone + checkout + 重启 ComfyUI），或让 fleet 拿到"停机改 config.ini 并重启"的授权后再开。`,
      { route, method, manualCommandHint: 'cd custom_nodes && git clone <repo> && git -C <pkg> checkout <sha> && 重启 ComfyUI' });
  }

  // ③ 只读服务档：除只读 GET 外全部拒（包括我们自己的取消）
  if (readOnlyService && !READONLY_METHODS.includes(method)) {
    throw perr('EGRESS_DENIED',
      `该 ComfyUI 服务标了 observationOnly（共宿主只发任务+只读观测）：${method} ${route} 被出网口拒了，请求未发出。`
      + `下一步：要能取消/清理，先在 media_service{action:"list"} 里确认这台是不是共享机；`
      + `确认独占后再由 fleet 撤掉 observationOnly 位。`,
      { route, method, observationOnly: true });
  }

  // ④ 需要审批例外的分支：/queue 的 delete（取消自己排队项，会动队列）
  if (/^\/queue$/i.test(route) && method === 'POST') {
    // **窄例外**：撤回"本次自己刚提交的那一条"排队项，不算抢占、不清队列、不碰别人的显存/运行项，
    // 所以不必等审批。条件全部卡死在请求自证上（少一条就回到审批路径）：
    //   ① 调用方声明 ownQueuedItem；② delete 只有一条且是整数队列号；③ 带着 externalId。
    // 批量删 / 号不明 / 无 externalId ⇒ 一律走审批（清空队列那种事永远需要点头）。
    const delList = Array.isArray(req.bodyJson?.delete) ? req.bodyJson.delete : null;
    const ownSingle = req.ownQueuedItem === true && delList?.length === 1 && Number.isInteger(delList[0])
      && typeof req.externalId === 'string' && req.externalId.length > 0;
    if (ownSingle) return { allowed: true, method, url: req.url, approval: 'own-queued-item', note: `只撤自己提交的单条队列项（${delList[0]}），非队列清理` };
    const granted = Array.isArray(gate.approvals) && gate.approvals.includes('queue-delete');
    if (!granted) {
      const decided = await askGate(gate, { actions: ['出网'], detail: `对 ComfyUI 队列发出 delete（取消排队项 ${req.externalId ?? '未知'}）会改动共享队列，需要你点头` });
      if (!decided.approved) {
        throw perr('EGRESS_DENIED',
          `取消排队项需要"出网"审批例外（默认拒，M1-03）：${method} ${route} 未发出。`
          + `下一步：不删排队项也能止损 —— 等它自己跑完或让 fleet 处理；要现在删，请明确批准这一次队列改动。`,
          { route, method, needsApproval: 'queue-delete' });
      }
      return { allowed: true, method, url: req.url, approval: 'queue-delete', note: '队列改动已经审批例外' };
    }
    return { allowed: true, method, url: req.url, approval: 'queue-delete' };
  }

  // ⑤ 只读族的 `mode` 参数硬约束（真机裸调 500）
  const patched = ensureModeParam(req.url);
  if (!patched) return { allowed: true, method, url: req.url };
  return { allowed: true, method, url: patched.url, patched: patched.url, note: patched.note };
}

async function askGate(gate, { actions, detail }) {
  const a = gate.approval || gate;
  try {
    if (typeof a?.request === 'function') {
      const r = await a.request({ actions, detail });
      return { approved: r === true || r?.approved === true };
    }
    if (typeof a?.decide === 'function') {
      const r = await a.decide({ actions, detail });
      return { approved: (await r) === true || (await r)?.approved === true };
    }
    if (typeof gate.approve === 'function') {
      const r = await gate.approve({ actions, detail });
      return { approved: r === true || r?.approved === true };
    }
  } catch {
    return { approved: false };
  }
  return { approved: false }; // 没有审批通道 = 无法确认 → fail-closed
}

/**
 * 只读族缺 `mode` 时补 `mode=cache`（真机：不带 `mode` 直接 500）。
 * @param {string} url
 * @returns {{url:string, note:string}|null} 不需要补则 null
 */
export function ensureModeParam(url) {
  const route = routeOf(url);
  if (!MANAGER_READ_FAMILY.some((re) => re.test(route))) return null;
  const u = queryOf(url);
  if (!u) return null;
  if (u.searchParams.has('mode')) return null;
  u.searchParams.set('mode', 'cache');
  return { url: u.toString().replace(/^http:\/\/x/, ''), note: 'Manager 只读族必须带 mode（裸调服务端 500）：已补 mode=cache' };
}
