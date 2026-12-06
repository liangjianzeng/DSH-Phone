/**
 * 显存观测的**四级降级采集器**（§2.9 / M1-08，与主方案 §12.4 对齐）。
 *
 * 四级：`nvml` → `nvidia-smi --query-gpu`（CLI）→ ComfyUI `/system_stats` 自报 → `unobserved`。
 * 每级都记 `{attempted, ok, source, reason}`：**失败必须留下为什么**，降级不是静默换源。
 *
 * 三条硬规矩（都有机判，见 `assertNoGuesswork`）：
 *  ① **不重试成风暴**：每级每次调用最多试一次（照 `m0_env_attest.mjs` 的 `nvmlAttempts<=1`）；
 *     级与级之间只降级、不回补。整轮采集带 `retryAfterMs` 闸门，闸门没开就只回上一次的降级结论。
 *  ② **未知就是未知**：Windows 上 `--query-compute-apps` 的 `used_memory` 是 `[N/A]`、
 *     NVML `Failed to initialize` ⇒ 逐进程归因不可得 ⇒ `attribution:'unknown'` + `holder:'foreign'`，
 *     **绝不折算成我方占用**，也**绝不拿"总量 − 我方"倒推**外来占用（真机 geekpro：total 16311 /
 *     used 13738 / free 2313 MiB，邻居是 SodaMusic.exe / dwm.exe / ACE-Step，倒推会把邻居算成我方）。
 *  ③ **分母不对账就不猜数**：`nvidia-smi` 的 total 与 ComfyUI `/system_stats` 的 vram_total 差 >1%
 *     ⇒ 记 `denominatorConflict` 并把准入降级为 `unobserved`（单位陷阱：16311 MiB = 15.93 GiB，
 *     此前有人拿十进制 GB 当分母把 LTX 峰值算成 96.8%，真值是 99.2%）。
 */

/** 四级来源，顺序即优先级（§2.9）。 */
export const OBSERVATION_LEVELS = Object.freeze(['nvml', 'nvidia-smi', 'comfy-system_stats', 'unobserved']);

/** 数值收口：非有限数一律不许静默过（与 `core/queue.mjs:safeBudget` 同一立场）。 */
export function finiteNumber(v, { field, min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const n = typeof v === 'string' && v.trim() !== '' && !/^[\s]*$/i.test(v) ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isFinite(n) || n < min || n > max) return null;   // null＝"不知道"，不是 0
  return n;
}

/** GiB → MiB：只认 1024（真机 16311 MiB / 1024 = 15.93 GiB，与 ComfyUI 报的 15.93 对得上）。 */
export const gibToMib = (gib) => (finiteNumber(gib) == null ? null : Math.round(finiteNumber(gib) * 1024));

/** 归一化 `--query-compute-apps` 的一行；Windows 上 used_memory 是 `[N/A]` ⇒ null（不是 0）。 */
export function normalizeComputeApp(row = {}) {
  const pid = finiteNumber(row.pid, { min: 1 });
  const used = finiteNumber(row.used_memory_MiB ?? row.used_memory ?? row.memoryUsed);
  const raw = row.used_memory_MiB ?? row.used_memory ?? row.memoryUsed;
  return {
    pid: pid == null ? null : Math.trunc(pid),
    processName: row.process_name ?? row.name ?? null,
    usedMiB: used,
    unavailableReason: used == null ? `used_memory 不可得（收到 ${JSON.stringify(raw)}）` : null,
  };
}

/**
 * @param {object} p
 * @param {() => Promise<any>|any} [p.nvml]            NVML 探针（本机 gx10-85f3 就是它 `Failed to initialize`）
 * @param {() => Promise<any>|any} [p.nvidiaSmi]       `nvidia-smi --query-gpu=... --format=csv` 探针
 * @param {() => Promise<any>|any} [p.systemStats]     ComfyUI `/system_stats`
 * @param {() => Promise<any>|any} [p.studioSystem]    Studio `/api/system`（自报，只能当 reported）
 * @param {(k:string)=>number} [p.attempts]            已尝试次数（外部持有，防风暴）
 * @param {(k:string, n:number)=>void} [p.bumpAttempt]
 * @param {number} [p.retryAfterMs]
 * @param {number} [p.now]
 */
export async function collectObservation(p = {}) {
  const { nvml, nvidiaSmi, systemStats, studioSystem } = p;
  const now = p.now ?? Date.now();
  const retryAfterMs = p.retryAfterMs ?? 15_000;
  const attemptsOf = p.attempts ?? (() => 0);
  const chain = [];
  let picked = null;

  const tryLevel = async (level, fn, normalize) => {
    if (picked) return;                                   // 已经拿到就不回头补试（降级是单向的）
    if (!fn) { chain.push({ level, attempted: false, ok: false, reason: '未注入探针' }); return; }
    // 防风暴的闸门状态由**调用方持有**（`attemptState`）：谁调用谁负责别把探针打成风暴，
    // 采集器自己不留全局态（否则多块卡/多实例互相污染计数）。照 `m0_env_attest.mjs` 的 `nvmlAttempts<=1`。
    const st = p.attemptState ?? { counts: {}, at: {} };
    const tried = Number(st.counts?.[level] ?? p.attempts?.(level) ?? 0);
    const lastAt = Number(st.at?.[level] ?? 0);
    if (tried >= 1 && now - lastAt < retryAfterMs) {
      chain.push({ level, attempted: false, ok: false, reason: `nvmlAttempts<=1 闸门未开（已试 ${tried} 次，${retryAfterMs}ms 内不重试）` });
      return;                                             // ① 不重试成风暴
    }
    st.counts = { ...(st.counts || {}), [level]: tried + 1 };
    st.at = { ...(st.at || {}), [level]: now };
    p.bumpAttempt?.(level, tried + 1);
    try {
      const raw = await fn();
      const norm = normalize ? normalize(raw) : raw;
      if (!norm || norm.ok === false) throw new Error(norm?.reason || '探针返回不可用');
      picked = { ...norm, source: level, level, observedAt: norm.observedAt ?? now };
      chain.push({ level, attempted: true, ok: true, reason: null });
    } catch (e) {
      chain.push({ level, attempted: true, ok: false, reason: String(e?.message || e).slice(0, 200) });
    }
  };

  await tryLevel('nvml', nvml, normalizeNvml);
  await tryLevel('nvidia-smi', nvidiaSmi, normalizeNvidiaSmi);
  await tryLevel('comfy-system_stats', systemStats, normalizeSystemStats);
  await tryLevel('studio-api_system', studioSystem, (r) => normalizeSystemStats(r, 'reported'));
  // 链要**四级都留痕**（面板与排障要看见"我们试过哪些源、各为什么"），已拿到观测的后续级别记 skip。
  for (const lv of ['nvml', 'nvidia-smi', 'comfy-system_stats', 'studio-api_system']) {
    if (!chain.some((c) => c.level === lv)) chain.push({ level: lv, attempted: false, ok: false, reason: '上一级已给出可用观测 ⇒ 降级单向，不回补' });
  }
  chain.sort((a, b) => ['nvml', 'nvidia-smi', 'comfy-system_stats', 'studio-api_system', 'unobserved'].indexOf(a.level) - ['nvml', 'nvidia-smi', 'comfy-system_stats', 'studio-api_system', 'unobserved'].indexOf(b.level));

  if (!picked && p.cache?.lastGood && now - (p.cache.lastGood.observedAt ?? 0) <= (p.cacheTtlMs ?? retryAfterMs * 4)) {
    // 闸门没开、这一轮没探 ⇒ 交回**我们自己上一次**的观测并标 `cached:true`。
    // 这不是"猜数"：数来自上一轮真实观测，只是带着"可能是旧的"的明标；面板照 §2.9 显示未观测/待刷新。
    return { ...p.cache.lastGood, cached: true, stale: true, chain };
  }
  if (!picked) {
    const out = {
      admission: 'unobserved', source: 'unobserved', device: null,
      vramTotalMiB: null, vramUsedMiB: null, vramFreeMiB: null,
      holders: [], perProcessAvailable: false, denominatorConflict: null,
      chain, note: '四级全不可用 ⇒ 准入退化为"互斥组 + maxConcurrent=1 串行"，绝不猜数（§2.9）',
    };
    if (p.cache) p.cache.lastGood = null;                    // 真降级到底 ⇒ 缓存也作废，别拿旧数撑着"看起来可观测"
    return out;
  }

  const apps = (picked.computeApps || []).map(normalizeComputeApp);
  const perProcessAvailable = apps.length > 0 && apps.every((a) => a.usedMiB != null);
  const out2 = {
    admission: 'observed',
    source: picked.source,
    sourceKind: picked.sourceKind || (picked.source === 'comfy-system_stats' || picked.source === 'studio-api_system' ? 'reported' : 'measured'),
    device: picked.device ?? 'cuda:0',
    vramTotalMiB: picked.vramTotalMiB ?? null,
    vramUsedMiB: picked.vramUsedMiB ?? null,
    vramFreeMiB: picked.vramFreeMiB ?? null,
    computeApps: apps,
    holders: apps.map((a) => ({
      pid: a.pid, processName: a.processName,
      miB: a.usedMiB,                                        // 拿不到就是 null，不折算
      attribution: a.usedMiB == null ? 'unknown' : null,      // ② 未知就是未知
      holder: 'foreign',                                      // 归因前先一律 foreign，与 media_runs 的 PID 对账后才转 managed
      unavailableReason: a.unavailableReason,
    })),
    perProcessAvailable,
    denominatorConflict: null,
    chain,
    observedAt: picked.observedAt,
  };
  if (p.cache) p.cache.lastGood = out2;
  return out2;
}

/** 分母对账：nvidia 侧 MiB 与 ComfyUI 侧 GiB 必须差 ≤1%，超了就降级 unobserved（不猜数）。 */
export function reconcileDenominator({ nvidiaTotalMiB, systemStatsVramTotalGiB, tolerancePct = 1 } = {}) {
  const a = finiteNumber(nvidiaTotalMiB, { min: 1 });
  const b = gibToMib(systemStatsVramTotalGiB);
  if (a == null || b == null) return { status: 'unknown', reason: '分母缺一侧观测 ⇒ 不做对账，也不补数', a, b };
  // 单位陷阱机判：GiB 被当 MiB 传进来（值小到不像显存）
  if (a < 1024) return { status: 'unit_error', a, b, reason: `nvidia total=${a} 小到像 GiB 被当 MiB 传（真机 16311 MiB = 15.93 GiB）⇒ 不猜数` };
  const diffPct = Math.abs(a - b) / Math.max(a, b) * 100;
  if (diffPct > tolerancePct) {
    return { status: 'conflict', a, b, diffPct: Number(diffPct.toFixed(3)), reason: `两侧分母差 ${diffPct.toFixed(2)}% > ${tolerancePct}% ⇒ 降级 unobserved（此前拿十进制 GB 当分母把 99.2% 算成 96.8%，就是这类错）` };
  }
  return { status: 'ok', a, b, diffPct: Number(diffPct.toFixed(3)) };
}

/**
 * 机判：观测结论里不许出现"倒推"与"把未知当 0"。
 * 任何调用方（含我自己）把 foreign 记成 `total − ours` 都直接抛。
 */
export function assertNoGuesswork(obs = {}) {
  if (obs.attributionMode === 'total_minus_ours') throw new Error('准入违规：外来占用不许用"总量 − 我方"倒推（§2.9 归因只准 compute-apps → PID 对账 → 端口反查 → 再不行只报总量 + unknown）');
  for (const h of obs.holders || []) {
    if (h.miB == null && (h.attribution === 'ours' || h.attribution === 'managed')) {
      throw new Error(`准入违规：拿不到逐进程显存（${h.unavailableReason || 'used_memory 不可得'}）却把 ${h.processName} 记成我方占用`);
    }
    if (h.miB == null && h.attribution !== 'unknown') throw new Error(`准入违规：miB 未知必须标 attribution:'unknown'，实得 ${JSON.stringify(h.attribution)}`);
  }
  if (obs.denominatorConflict && ['conflict', 'unit_error'].includes(obs.denominatorConflict.status) && obs.admission === 'observed') {
    throw new Error('准入违规：分母对账不过却仍报 observed（不猜数是硬规矩）');
  }
  return true;
}

/* ── 三个探针的归一化（形状不对就抛，交降级链记原因） ───────────────────── */
function normalizeNvml(r) {
  if (!r) throw new Error('NVML 无返回');
  if (r.nvml_ok === false || /Failed to initialize/i.test(String(r.error || r.reason || ''))) {
    throw new Error(`NVML_UNAVAILABLE（观测态，不入 taxonomy）：${r.error || r.reason || 'Failed to initialize'}`);
  }
  const total = finiteNumber(r.memory_total_MiB ?? r.totalMiB, { min: 1 });
  if (total == null) throw new Error('NVML 没给 memory_total_MiB');
  return {
    ok: true, device: r.device ?? 'cuda:0',
    vramTotalMiB: total,
    vramUsedMiB: finiteNumber(r.memory_used_MiB ?? r.usedMiB),
    vramFreeMiB: finiteNumber(r.memory_free_MiB ?? r.freeMiB),
    computeApps: Array.isArray(r.compute_apps) ? r.compute_apps : [],
    observedAt: r.observedAt,
  };
}
function normalizeNvidiaSmi(r) {
  const total = finiteNumber(r?.total_MiB ?? r?.totalMiB ?? r?.memory_total_MiB, { min: 1 });
  if (total == null) throw new Error('nvidia-smi 没给 total_MiB（Windows 上 used_memory 常为 [N/A]，但 total 必须有）');
  return {
    ok: true, device: r.device ?? r.gpu ?? 'cuda:0',
    vramTotalMiB: total,
    vramUsedMiB: finiteNumber(r.used_MiB ?? r.usedMiB ?? r.memory_used_MiB),
    vramFreeMiB: finiteNumber(r.free_MiB ?? r.freeMiB ?? r.memory_free_MiB),
    computeApps: Array.isArray(r.compute_apps) ? r.compute_apps : [],
    driver: r.driver ?? null,
    observedAt: r.observedAt,
  };
}
function normalizeSystemStats(r, sourceKind = 'reported') {
  const g = r?.devices?.[0] || r;
  const totalGiB = finiteNumber(g?.vram_total ?? g?.vram_total_GiB ?? g?.vramTotalGiB);
  const totalMiB = finiteNumber(g?.vram_total_MiB ?? g?.total_MiB, { min: 1 }) ?? gibToMib(totalGiB);
  if (totalMiB == null) throw new Error('自报侧没给 vram_total（不补数）');
  return {
    ok: true, sourceKind, device: g?.device ?? 'cuda:0',
    vramTotalMiB: totalMiB,
    vramUsedMiB: finiteNumber(g?.vram_used_MiB ?? g?.vram_used),
    vramFreeMiB: finiteNumber(g?.vram_free_MiB ?? g?.vram_free ?? g?.vram_free_GiB) ?? gibToMib(finiteNumber(g?.vram_free_GiB)),
    computeApps: [],                                        // 自报侧没有逐进程 ⇒ 归因不可得
    observedAt: r?.observedAt ?? r?.probedAt,
  };
}
