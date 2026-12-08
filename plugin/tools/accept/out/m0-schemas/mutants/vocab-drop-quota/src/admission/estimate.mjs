/**
 * 准入预估与配额护栏的**数值纪律**（M1-08 / §2.9 / §2.10）。
 *
 * 三件事：
 *  ① **NaN 一律不许静默过**：`finiteOrNull()` 是唯一的数值入口（与 `core/queue.mjs:safeBudget` 同一立场）。
 *     `NaN` 进 `setTimeout` 会被 Node 当 1 ms、进比较会永远为假 —— 预估上就是"看着有数其实没数"。
 *  ② **无排队写 `null` 不写 `0`**：`queueWaitMs` 在真机那次首跑就没观测到显著等待
 *     （`docs/attest/gen-geekpro-2026-12-03.json`），填 0 会让 §17.2 的等待口径把"没等"当成"等了 0ms"，
 *     样本被拉低且无法追回。逐字段 `usage.source`（`measured|reported`）是账本契约，缺 source 的数不许进账。
 *  ③ **1.2× 只拦出队与新提交**：累计用量 > 会话配额 ×1.2 ⇒ `paused` + 新提交直接 `{code:'QUOTA'}`；
 *     已 in-flight 的**跑完当前这一个再停**（不 hard cancel）⇒ 真实峰值 = 1.2×配额 + 一个最大 job 的用量，
 *     这句话必须出现在确认票的"预计用量"里（§2.10），否则票面在骗人。
 *  ④ **扣费/占用以账本 `quota` 事件数为准，不信实现自报**：`assertChargeAccounting()` 是机判 ——
 *     我自己吃过 `idemKey: randomId()` 的亏（自报 `{charged:false}` 而账上两条），所以这条不许靠嘴。
 */
import { USAGE_FIELDS, USAGE_SOURCES } from '../ledgers/vocab.mjs';
import { threeOptions } from '../core/admission.mjs';

export { threeOptions };

/** 唯一数值入口：非有限数 ⇒ `null`（"不知道"），绝不悄悄变 0，也不抛（抛不抛由调用方决定）。 */
export function finiteOrNull(v, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) && n >= min && n <= max ? n : null;
}

/** 需要"必须有数"的场合：拿不到就 BAD_SPEC 式抛，理由里带上是哪个字段。 */
export function requireFinite(v, field, { min = 0 } = {}) {
  const n = finiteOrNull(v, { min });
  if (n == null) throw Object.assign(new Error(`准入预估 ${field} 必须是有限正数，收到 ${JSON.stringify(v)}（NaN/Infinity/字符串都不许静默过）`), { code: 'BAD_SPEC', reasons: [`bad_number:${field}`] });
  return n;
}

/**
 * 组装 `media_runs.usage`（§2.6 物理量 + per-field source）。
 * @param {object} p `{ gpuMs, vramMs, vramPeakMiB, queueWaitMs }`（值）+ `{ source }`（来源声明）
 * @param {string} [p.defaultSource] 未声明来源时的兜底：默认 `reported`（core 不自称 measured）
 */
export function usageRecord(p = {}, { defaultSource = 'reported' } = {}) {
  const src = p.source || {};
  const usage = {};
  const source = {};
  for (const f of USAGE_FIELDS) {
    const v = finiteOrNull(p[f], { min: 0 });
    usage[f] = v;
    if (v == null) { source[f] = null; continue; }                    // null ⇒ 没有来源可说（不写 0、不编来源）
    const s = src[f] ?? defaultSource;
    if (!USAGE_SOURCES.includes(s)) {
      throw Object.assign(new Error(`usage.source.${f}='${s}' 越出枚举 ${USAGE_SOURCES.join('/')}（数字来自 provider 应答就是 reported，只有我们自己探针测的才配 measured）`), { code: 'BAD_SPEC', reasons: [`bad_enum:usage.source.${f}`] });
    }
    source[f] = s;
  }
  return { usage, source };
}

/**
 * 从 attest 的 profile 造 `vramProfile`（`docs/attest/gen-geekpro-2026-12-03.json` 的口径）。
 * 关键纪律（设计 §2.9 明写"实现侧必须照抄的两个口径"）：
 *  · `peakMiB` 只取**落在 ComfyUI `execution_start_time..execution_end_time` 窗口内**的采样峰值；
 *    整轮 poll 循环的原始峰值另存 `rawPeakOverWholeLoopMiB`，两者不许互换（整窗会把邻居的运行算进我方）。
 *  · `gpuMs` 取服务端 `execution_end_time - execution_start_time`；客户端 `wallMs` 另存（实测差 273ms）。
 *  · **派生的"边际"值（峰值 − 提交前基线）不许写进 `vramProfile.peakMiB`** —— 它是共享口径下的派生值
 *    （基线含 dwm/SodaMusic/ACE-Step 与常驻权重），只能另存 `marginalMiB` 并标 derived。
 */
export function vramProfileFromAttest(row = {}, { baselineUsedMiB = null } = {}) {
  const peak = requireFinite(row.vramPeakMiB ?? row.peakMiB, 'vramPeakMiB', { min: 1 });
  const wall = finiteOrNull(row.wallMs, { min: 0 });
  const warm = finiteOrNull(row.warmMs, { min: 0 });
  const gpu = finiteOrNull(row.gpuMs ?? row.executionMs, { min: 0 });
  const raw = finiteOrNull(row.rawPeakOverWholeLoopMiB, { min: 1 });
  const out = {
    peakMiB: peak,
    wallMs: wall,
    warmMs: warm,
    gpuMs: gpu,
    rawPeakOverWholeLoopMiB: raw,
    source: row.source === 'measured' ? 'measured' : 'reported',
    semantics: row.source === 'measured'
      ? 'wallMs=本图首跑、warmMs=三 loader 全命中，两个相对态；不是"冷启动耗时"（该机 ComfyUI 不可重启，见设计 §8 第 11 行）'
      : '自报值，只做参考，不当准入依据',
  };
  const base = finiteOrNull(baselineUsedMiB, { min: 0 });
  if (base != null) {
    out.marginalMiB = Math.max(0, peak - base);
    out.marginalNote = '派生值（峰值 − 提交前 memory.used 基线），基线含邻居与常驻权重 ⇒ 只给 reserve 当参考，禁止写回 peakMiB';
  }
  return out;
}

/** 机判：派生值不许冒充独占峰值；整窗峰值不许冒充窗口峰值。 */
export function assertProfileHonest(profile = {}) {
  if (profile.peakMiB != null && profile.marginalMiB != null && profile.peakMiB === profile.marginalMiB && profile.rawPeakOverWholeLoopMiB == null) {
    throw new Error('profile 违规：peakMiB 写成了"峰值−基线"的边际派生值（共享口径），派生值只能放 marginalMiB');
  }
  if (profile.peakMiB != null && profile.rawPeakOverWholeLoopMiB != null && profile.peakMiB > profile.rawPeakOverWholeLoopMiB) {
    throw new Error('profile 违规：窗口峰值大于整轮峰值 ⇒ 采样窗口口径反了（整轮 ≥ 窗口）');
  }
  if (profile.source === 'measured' && (profile.wallMs == null || profile.peakMiB == null)) {
    throw new Error('profile 违规：标了 measured 却没有实测的 wallMs/peakMiB');
  }
  return true;
}

/**
 * 配额护栏（§2.10）：1.2× 挂起 + 三选一；**不做 hard cancel**。
 * @param {{usedGpuMs:number, quotaGpuMs:number, maxJobGpuMs?:number, paused?:boolean}} p
 */
export function evaluateQuotaGuardrail(p = {}) {
  const used = requireFinite(p.usedGpuMs ?? 0, 'usedGpuMs', { min: 0 });
  const quota = requireFinite(p.quotaGpuMs, 'quotaGpuMs', { min: 1 });
  const factor = finiteOrNull(p.factor, { min: 1 }) ?? 1.2;
  const maxJob = finiteOrNull(p.maxJobGpuMs, { min: 0 });
  const over = used > quota * factor;
  return {
    paused: over || p.paused === true,
    usedGpuMs: used, quotaGpuMs: quota, factor,
    thresholdGpuMs: Math.round(quota * factor),
    // §2.10 的实话：真实峰值不是 1.2×，是 1.2× + 一个最大 job（在途的那个跑完才停）
    realPeakGpuMs: maxJob == null ? null : Math.round(quota * factor + maxJob),
    inFlightPolicy: 'run_current_then_stop',                 // 不 hard cancel：丢掉用户等到一半的产物，换来的只是"少跑一个 job"
    code: over ? 'QUOTA' : null,
    reason: over ? `累计 ${used} ms > 配额 ${quota}×${factor} ⇒ 挂起该会话媒体调度：新提交直接 {code:'QUOTA'}，在途作业跑完当前这一个再停` : null,
    options: over ? threeOptions() : undefined,
    // 确认票"预计用量"必须带这句，否则票面在骗人
    ticketNotice: over
      ? `预计用量上限 = ${Math.round(quota * factor)} ms（配额×${factor}）${maxJob == null ? '' : ` + 一个最大作业 ${maxJob} ms = ${Math.round(quota * factor + maxJob)} ms`}；已 in-flight 的不硬取消`
      : undefined,
  };
}

/**
 * **机判 ④**：扣费/占用以账本 `quota` 事件数为准（不信实现自报）。
 * @param {() => Promise<Array<[key, event]>>|Array<[key, event]>} entriesOrFn  `media_stats` 的 entries()
 * @param {{sessionId:string, idemKeys?:string[], maxChargesPerKey?:number}} p
 */
export async function assertChargeAccounting(entriesOrFn, { sessionId, idemKeys = [], maxChargesPerKey = 1 } = {}) {
  const rows = (await (typeof entriesOrFn === 'function' ? entriesOrFn() : entriesOrFn))
    .map((r) => (Array.isArray(r) ? r[1] : r))
    .filter((e) => e?.kind === 'quota' && e?.sessionId === sessionId);
  const chargesBy = new Map();
  for (const e of rows) {
    if (e.rule !== 'charge') continue;                       // return/pause/resume 是合法的另一类，别混进扣费数
    if (e.outcome === 'deduped') continue;                   // 去重审计行（若实现选择落账）也不算扣费
    const k = e.idemKey ?? e.runId ?? '(null)';
    chargesBy.set(k, (chargesBy.get(k) || 0) + 1);
  }
  const offenders = [...chargesBy].filter(([, n]) => n > maxChargesPerKey);
  if (offenders.length) {
    throw new Error(`配额账本违规：session=${sessionId} 这些幂等键被重复记账 ${offenders.map(([k, n]) => `${k}×${n}`).join(', ')}（> ${maxChargesPerKey}）——账本是唯一真相，自报的 charged/deduped 不算数`);
  }
  for (const k of idemKeys) if (!chargesBy.has(k)) throw new Error(`配额账本违规：idemKey=${k} 一条 charge 事件都没有（要么没扣上，要么扣了没落账）`);
  return { sessionId, keys: chargesBy.size, rows: rows.length, chargesBy: Object.fromEntries(chargesBy) };
}
