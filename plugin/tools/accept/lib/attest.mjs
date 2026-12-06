// M1 判据的共用件：docs/attest 真机数据回放（Lane A · 验收基座）
// ────────────────────────────────────────────────────────────────────────────
// M1 三条线（ComfyUI provider / fleet / admission）一律**对着 docs/attest/ 的真机记录做回放**：
// 不依赖公网、GPU、真机在线；需要真机才能验的显式 skipped(needs-geekpro)，**绝不拿 fixture 冒充真机通过**。
'use strict';
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT } from './util.mjs';

export const ATTEST_DIR = path.join(REPO_ROOT, 'docs/attest');

/** 读一份 attest 证据（读不到就是 DEPENDENCY_MISSING：判据不能在没有证词的情况下判绿）。 */
export function loadAttest(file) {
  const abs = path.join(ATTEST_DIR, file);
  if (!fs.existsSync(abs)) {
    const e = new Error(`DEPENDENCY_MISSING: 证据文件缺失 docs/attest/${file} —— M1 判据只做真机回放，没有证词就不判`);
    e.code = 'DEPENDENCY_MISSING';
    throw e;
  }
  try {
    return JSON.parse(fs.readFileSync(abs, 'utf8'));
  } catch (e) {
    const err = new Error(`DEPENDENCY_MISSING: docs/attest/${file} 不是合法 JSON（${e.message}）`);
    err.code = 'DEPENDENCY_MISSING';
    throw err;
  }
}

export const GEEKPRO = 'geekpro-2026-12-03.json';
export const GEN = 'gen-geekpro-2026-12-03.json';
export const MANAGER = 'manager-geekpro-2026-12-03.json';
export const MANAGER_BEFORE = 'manager-before.json';

/** 真机记录里的显存/机器画像（GiB → MiB，四舍五入到整数）。 */
export function machineProfile(a = loadAttest(GEEKPRO)) {
  const gib = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 1024) : null);
  return {
    host: a.host, endpoint: a.endpoint, channel: a.channel, os: a.os,
    comfyuiVersion: a.comfyui_version, python: a.python, device: a.device,
    vramTotalMiB: gib(a.vram_total_GiB), vramFreeMiB: gib(a.vram_free_GiB_observed),
    ramTotalMiB: gib(a.ram_total_GiB), ramFreeMiB: gib(a.ram_free_GiB),
    routes: a.routes || [], verdict: a.verdict,
  };
}

/** 真机跑过的配方与逐次运行记录（回放用的唯一事实来源）。 */
export function genReplay(a = loadAttest(GEN)) {
  // 字段名一律照 docs/attest 的原文（真机是 Windows/ComfyUI 口径），判据不发明字段。
  const runs = (a.runs || []).map((r) => {
    const [w, hh] = String(r.resolution || '').split('x').map((x) => Number(x));
    const art = r.artifact || null;
    return {
      tag: r.tag ?? null,
      role: r.role ?? null,
      promptId: r.prompt_id ?? null,
      resolution: r.resolution ?? null,
      width: Number.isFinite(w) ? w : (art && art.width) ?? null,
      height: Number.isFinite(hh) ? hh : (art && art.height) ?? null,
      steps: r.steps ?? null,
      cfg: r.cfg ?? null,
      seed: r.seed ?? null,
      status: r.status ?? null,
      wsEvents: r.wsEvents || [],
      cachedNodes: r.cachedNodes || [],
      wallMs: r.wallMs ?? null,
      submitHttpMs: r.submitHttpMs ?? null,
      gpuMs: r.gpuMs ?? null,
      vramPeakMiB: r.vramPeakMiB ?? null,
      preSubmitFreeMiB: r.preSubmitFreeMiB ?? null,
      preSubmitUsedMiB: r.preSubmitUsedMiB ?? null,
      genuine: r.genuineArtifact === true,
      artifact: art,
      vramRecomputed: r.vramRecomputed || null,
      // 「同 seed 命中 KSampler 缓存」不是生成（attest 自己标 EXCLUDED-cache-hit / genuineArtifact:false）
      cacheHit: r.genuineArtifact === false || /EXCLUDED|cache/i.test(String(r.role || '')),
    };
  });
  const genuine = runs.filter((r) => r.genuine === true);
  const cacheHits = runs.filter((r) => r.cacheHit === true);
  return {
    recipe: a.recipe || {},
    profiles: a.profiles || [],
    apiContract: a.apiContract || {},
    guardrails: a.guardrails || {},
    failures: a.failures || [],
    verification: a.verification || {},
    runs,
    genuine,
    cacheHits,
    runsMeasured: runs.filter((r) => typeof r.gpuMs === 'number'),
  };
}

/** Manager 族协商的真机记录（capabilities / 安装态 / 安全级别）。 */
export function managerReplay(a = loadAttest(MANAGER)) {
  // attest 里 routes 是 {路径: {status, snippet}} 的 map；判据要的是"哪些路由通/不通"，规范化成数组
  const raw = a.routes || {};
  const routes = Array.isArray(raw) ? raw : Object.entries(raw).map(([path, v]) => ({ path, status: (v && v.status) ?? null, snippet: v && v.snippet ? String(v.snippet).slice(0, 80) : null }));
  const gp = (() => { try { return machineProfile(); } catch { return {}; } })();
  return {
    host: a.host, endpoint: a.endpoint, channel: a.channel,
    install: a.install || {}, ini: a.manager_config_ini || {},
    comfyuiVersion: (a.install && a.install.comfyui_version) || gp.comfyuiVersion || null,
    device: gp.device || null,
    routes, securityProbe: a.security_level_header_probe || null,
    verdict: a.verdict, healthAfter: a.health_after || null,
    rollback: a.rollback_discipline || null,
  };
}

/** 机器是否**真的**在线（判据绝不去连它；只用来决定该不该 skipped(needs-geekpro)）。 */
export function liveMachineRequested(argv = {}) {
  return argv.geekpro === true || process.env.DSH_ACCEPT_GEEKPRO === '1';
}

// ── 取证侧读数（判据的"对照答案"，**不是响应映射**：响应映射唯一权威在被测侧 replay.mjs）──
/** 真 ComfyUI 取证里的端点（Tailscale 内网，非回环 ⇒ --no-net 下必须被拒）。 */
export function managerEndpoint() { return String(loadAttest('manager-geekpro-2026-12-03.json').endpoint || ''); }
export function realEndpoint() { return String(loadAttest('geekpro-2026-12-03.json').endpoint || 'http://127.0.0.1:8188'); }
/** 判据用的"健康服务"地址：同一份取证的服务，主机换成回环（--no-net 允许，且不把真机端点说成刚探的）。 */
export function healthyEndpoint() { return realEndpoint().replace(/:\/\/([^:/]+)/, '://127.0.0.1'); }
/** 真机 nvidia_smi 取证：注册/探测的环境自审要吃它；缺它实现必须点名 NVML_UNAVAILABLE。 */
export function attestNvml() {
  const smi = loadAttest('geekpro-2026-12-03.json').nvidia_smi || {};
  return { ok: true, gpu: smi.gpu ?? null, total_MiB: smi.total_MiB ?? null, used_MiB: smi.used_MiB ?? null, free_MiB: smi.free_MiB ?? null, driver: smi.driver ?? null, source: 'docs/attest/geekpro-2026-12-03.json' };
}
