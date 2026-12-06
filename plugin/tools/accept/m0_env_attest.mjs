#!/usr/bin/env node
// m0_env_attest.mjs · Spike C 的环境取证 + **反作弊门禁**（M0-03 / 门禁 G2）
// ────────────────────────────────────────────────────────────────────────────
// 一句话：把"这台机器能不能当验收环境"变成一条 exit code。本机 `:8188` 是照 GeekPro
// 写的 mock（报 `os=Windows`、设备名带 `(FAKE)`、版本 `-fake`、Manager/队列路由 404），
// **它必须被判拒才是正确结果**；判它绿就是脚本失效。
//
// 断言（§3.3 原文）：
//   !/-fake$/i.test(comfyui_version) && !/FAKE/.test(deviceName) && nvidia_smi_ok
//     && (api_jobs_ok || (queue_ok && interrupt_ok))
//   → 任一不满足：exit≠0 且打 `verdict:REJECT_FAKE_COMFYUI`
//
// 两条实测踩出来的规矩（§3.9 纪律 4 / plan §6 末行）：
//   · 取自定义节点版本前**必须先判该目录自身有没有 `.git`**：`git -C <目录> rev-parse`
//     会向上穿透父仓库，`custom_nodes/__pycache__` 曾返回 ComfyUI 自己的 commit。
//   · `nvidia-smi` 失败**不重试成风暴**：重试上限 1 次，`nvmlAttempts<=1` 进断言。
//
// 本脚本**不提供任何 fake 放行开关**（grep 断言会查）。要换环境只能换 `--endpoint`。
//
// 用法
//   node tools/accept/m0_env_attest.mjs --endpoint http://127.0.0.1:8188        # 本机 → exit 1 + REJECT
//   node tools/accept/m0_env_attest.mjs --fixture fake --expect reject-fake     # 离线反例 → exit 0
//   node tools/accept/m0_env_attest.mjs --fixture real                          # 离线正例 → exit 0 + ACCEPT
//   node tools/accept/m0_env_attest.mjs --case git-boundary                     # .git 穿透陷阱自检
'use strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHarness, runMain, ok, eq, match, noMatch, failure } from './lib/harness.mjs';
import { parseArgs, usage, FIXTURES, makeHome, readJson, assertAllowedUrl } from './lib/util.mjs';
import { OBSERVATION_STATES } from './lib/domains.mjs';

const KNOWN_FLAGS = new Set(['endpoint', 'endpoint-b', 'fixture', 'expect', 'case', 'out', 'home', 'comfy-root', 'nvidia-fixture', 'timeout', 'no-net', 'port', 'impl', 'milestone']);

async function main() {
  const argv = parseArgs(process.argv.slice(2));
  const unknown = Object.keys(argv).filter((k) => k !== '_' && !KNOWN_FLAGS.has(kebab(k)));
  if (unknown.length) return usage(`未知参数：${unknown.join(', ')}（可用：${[...KNOWN_FLAGS].join(', ')}）`);
  const mode = argv.case ? 'case' : (argv.fixture ? 'fixture' : 'live');
  if (mode === 'live' && !argv.endpoint) return usage('live 模式必须给 --endpoint http://host:port');
  const expect = argv.expect || 'real';
  if (!['real', 'reject-fake'].includes(expect)) return usage(`--expect 只能是 real|reject-fake，收到 ${argv.expect}`);
  const noNet = !!argv.noNet || mode === 'fixture';

  const h = createHarness({ script: 'm0_env_attest.mjs', caseName: argv.case || mode, argv });
  const home = makeHome('attest');
  const out = {};   // attest.json 的载体
  const notes = [];
  try {
    if (mode === 'case' && argv.case === 'git-boundary') return h.finish(await gitBoundaryCase(h));
    if (mode === 'case') return usage(`未知 --case：${argv.case}（可用：git-boundary）`);

    // ── 取数 ────────────────────────────────────────────────────────────
    const src = mode === 'fixture'
      ? fixtureSource(argv.fixture, h)
      : await liveSource(argv.endpoint, h, { noNet: false });

    h.impl('comfyui_probe', src.kind, src.where);
    const sys = src.systemStats;
    const devices = Array.isArray(sys?.devices) ? sys.devices : [];
    const deviceNames = devices.map((d) => String(d.name || ''));
    const version = String(sys?.system?.comfyui_version ?? '');
    const routes = src.routes || {};
    const status = (p) => routes[p];
    const bodies = src.bodies || {};
    const bodyOf = (p) => bodies[p] ?? null;
    const apiJobsOk = status('/api/jobs') === 200;
    const queueOk = status('/queue') === 200;
    const interruptOk = status('/interrupt') === 200;

    // fixture 模式默认喂 GeekPro/mock 那份（16311 MiB，与两份 /system_stats 同分母），
    // 免得拿 4090 的对照夹具去对账显存 —— 那是 --case vram-attribution 的活。
    const nv = argv.nvidiaFixture
      ? nvidiaFromFixture(path.isAbsolute(argv.nvidiaFixture) ? argv.nvidiaFixture : path.join(FIXTURES, 'vram', argv.nvidiaFixture))
      : (mode === 'fixture' ? nvidiaFromFixture(path.join(FIXTURES, 'vram', 'compute_apps.windows.json')) : nvidiaFromCommand(h));
    h.fact('nvidia_smi_ok', nv.ok);
    h.fact('nvmlAttempts', nv.attempts);

    // ── 反作弊断言（四条硬判据，逐条打印）──────────────────────────────
    await h.test('version 不以 -fake 结尾', () => {
      ok(version, 'system_stats 没给 comfyui_version');
      if (/-fake$/i.test(version)) throw failure('REJECT_FAKE_COMFYUI', `comfyui_version=${version} 以 -fake 结尾`);
      return { detail: version };
    });
    await h.test('设备名不含 FAKE', () => {
      ok(deviceNames.length, '/system_stats 无 devices[]');
      const bad = deviceNames.filter((n) => /FAKE/i.test(n));
      if (bad.length) throw failure('REJECT_FAKE_COMFYUI', `设备名含 FAKE：${bad.join(' | ')}`);
      return { detail: deviceNames[0] };
    });
    await h.test('nvidia-smi 可用（失败即拒，不重试成风暴）', () => {
      if (!nv.ok) throw failure('REJECT_FAKE_COMFYUI', `nvidia-smi 不可用：${nv.error || '未知原因'}（attempts=${nv.attempts}，上限 1 → 不重试成风暴）`);
      return { detail: `total=${nv.total_MiB}MiB used=${nv.used_MiB}MiB free=${nv.free_MiB}MiB driver=${nv.driver}` };
    });
    await h.test('取消通路：/api/jobs 或 /queue+/interrupt 至少一路可用', () => {
      const okPath = apiJobsOk || (queueOk && interruptOk);
      if (!okPath) throw failure('REJECT_FAKE_COMFYUI', `无可用取消通路：/api/jobs=${status('/api/jobs')} /queue=${status('/queue')} /interrupt=${status('/interrupt')}`);
      return { detail: apiJobsOk ? '/api/jobs' : '/queue+/interrupt' };
    });
    // ── 记录项（不进反作弊断言，但必须落 attest.json）──────────────────
    await h.test('Manager 只记录不断言（先 GET /manager/version 判版本，再选端点族）', () => {
      // 顺序是**实测结论**，不许写反：真机 --enable-manager 下裸路径（V3.44）全通、
      // /v2/* 恒 404。所以先探 /manager/version 判在不在/什么版本，再决定用哪族；
      // 拿 /v2/* 当首选会把装好的 Manager 误判成"没装"。
      const bare = status('/manager/version');
      const bareBody = bare === 200 ? bodyOf('/manager/version') : null;
      const v2 = bare === 200 ? null : status('/v2/manager/version'); // 裸路径已通就不必再问 v2
      const branch = managerBranch(routes) === 'bare' ? 'bare(V3.44 主族)' : managerBranch(routes);
      // getlist 必须带 ?mode=cache：Manager 源码是 query["mode"] 硬下标，不带直接 500。
      const gl = '/customnode/getlist', em = '/externalmodel/getlist';
      out.manager = {
        probe_order: ['GET /manager/version', '(404 时) GET /v2/manager/version', 'GET /customnode/getlist?mode=cache'],
        branch,
        manager_version: bareBody && typeof bareBody === 'object' ? (bareBody.version ?? bareBody.Version ?? null) : (bareBody ?? null),
        '/manager/version': bare ?? null,
        '/v2/manager/version': v2 ?? 'not-probed',
        getlist_reachable: status(`${gl}?mode=cache`) === 200 || status(`${em}?mode=cache`) === 200,
        getlist_status: { [`${gl}?mode=cache`]: status(`${gl}?mode=cache`) ?? null, [`${em}?mode=cache`]: status(`${em}?mode=cache`) ?? null },
        getlist_without_mode: { [gl]: status(gl) ?? null, [em]: status(em) ?? null }, // 期望 500：证明 mode 是必填
      };
      if (branch === 'absent') notes.push('Manager 路由全 404：只记录，不进反作弊断言（B2 未解除，v1 只读裁剪成立）');
      if (out.manager.getlist_reachable && Object.values(out.manager.getlist_without_mode).every((x) => x === 500)) {
        notes.push('getlist 不带 ?mode=cache 返回 500（Manager 源码 query["mode"] 硬下标）：调用侧必须带 mode');
      }
      // 反空跑：协商顺序用四张路由表判过，写反（v2 优先）会在这里被判红
      const table = {
        '裸路径通+v2 也通': [{ '/manager/version': 200, '/v2/manager/version': 200 }, 'bare'],
        '裸路径通(真机 V3.44)': [{ '/manager/version': 200, '/v2/manager/version': 404 }, 'bare'],
        '只有 v2 通': [{ '/manager/version': 404, '/v2/manager/version': 200 }, 'v2'],
        '全 404（没装 Manager）': [{ '/manager/version': 404, '/v2/manager/version': 404 }, 'absent'],
      };
      const wrong = Object.entries(table).filter(([name, [r, want]]) => managerBranch(r) !== want).map(([name]) => name);
      ok(!wrong.length, `协商顺序判错：${wrong.join(' / ')}（正确顺序＝先 /manager/version 判版本，再选族）`);
      return { detail: `branch=${branch} getlist(cache)=${out.manager.getlist_reachable} 不带mode=${JSON.stringify(out.manager.getlist_without_mode)} 顺序自检=4/4` };
    });

    await h.test('nvmlAttempts<=1（失败不重试成风暴）', () => {
      ok(nv.attempts <= 1, `nvidia-smi 重试了 ${nv.attempts} 次，上限 1`);
      if (!nv.ok && !OBSERVATION_STATES.includes(nv.observation)) throw failure('BAD_SPEC', `观测态必须是 ${OBSERVATION_STATES.join('/')}`);
      if (!nv.ok) notes.push(`NVML_UNAVAILABLE：${nv.error}`);
      return { detail: `attempts=${nv.attempts}${nv.ok ? '' : ' → NVML_UNAVAILABLE'}` };
    });

    await h.test('显存分母对账：nvidia-smi.total 与 /system_stats.vram_total 差 <1%，否则不猜数', () => {
      const totalBytes = devices[0]?.vram_total;
      if (!nv.ok || !totalBytes) { notes.push('显存对账跳过：观测不可用（不猜数）'); return { detail: 'skipped:unobserved' }; }
      const deltaPct = Math.abs(nv.total_MiB * 1048576 - totalBytes) / totalBytes;
      if (deltaPct >= 0.01) {
        notes.push(`显存对账不一致 delta=${(deltaPct * 100).toFixed(2)}%：拒绝取任一为准（不猜数）`);
        out.vramConsistency = { nvidia_total_MiB: nv.total_MiB, system_stats_vram_total: totalBytes, deltaPct: +deltaPct.toFixed(4), ok: false };
        throw failure('BAD_SPEC', `显存分母不一致 ${(deltaPct * 100).toFixed(2)}% ≥ 1% → 两个数都不能用`);
      }
      out.vramConsistency = { nvidia_total_MiB: nv.total_MiB, system_stats_vram_total: totalBytes, deltaPct: +deltaPct.toFixed(4), ok: true };
      return { detail: `delta=${(deltaPct * 100).toFixed(3)}%` };
    });

    await h.test('回环端点报别的 os → 记 mock 把柄（远程 Windows 真机不算）', () => {
      const reported = String(sys?.system?.os || '');
      const local = process.platform;
      const loopback = /127\.0\.0\.1|localhost|::1/.test(String(out.endpoint || src.endpoint || ''));
      const looksMismatch = /win/i.test(reported) && local !== 'win32';
      if (loopback && looksMismatch) notes.push(`回环端点报 os=${reported} 而本机是 ${local}：典型 mock 特征（照远端机器写的 mock）`);
      return { detail: `reported=${reported} local=${local} loopback=${loopback}` };
    });

    // ── 自定义节点版本集合：先判自身 .git ──────────────────────────────
    await h.test('自定义节点版本集合：无自身 .git → null（禁向上穿透父仓库）', () => {
      const root = argv.comfyRoot || process.env.COMFY_ROOT;
      const parentCommit = root ? naiveRevParse(root) : null;
      let customNodeVersions = null;
      const perNode = {};
      if (root) {
        const cnDir = path.join(root, 'custom_nodes');
        if (fs.existsSync(cnDir)) {
          let anyOwn = false;
          for (const ent of fs.readdirSync(cnDir, { withFileTypes: true })) {
            if (!ent.isDirectory() || ent.name.startsWith('__') || ent.name.startsWith('.')) continue;
            const c = ownGitCommit(path.join(cnDir, ent.name));   // ← 关键：先判自身 .git
            perNode[ent.name] = c;
            if (c) anyOwn = true;
          }
          customNodeVersions = anyOwn ? perNode : null;
          if (!anyOwn) notes.push('custom_nodes 下没有任何目录自带 .git → customNodeVersions 记 null（未验证），禁拿父仓库 commit 或上次探测缓存冒充');
        } else notes.push('无 custom_nodes 目录 → customNodeVersions:null');
      } else notes.push('未给 --comfy-root → comfy_commit/customNodeVersions 记 null（未验证）');
      out.customNodeVersions = customNodeVersions;
      out.customNodeVersionsRaw = perNode;
      out.parentRepoCommitGuard = parentCommit ? 'detected' : 'n/a';
      // 陷阱自检：若某节点目录返回的 commit == 父仓库 commit，判红
      const leaked = Object.entries(perNode).filter(([, v]) => v && parentCommit && v === parentCommit);
      ok(!leaked.length, `节点版本穿透到父仓库：${leaked.map(([k, v]) => `${k}=${v}`).join(', ')}`);
      return { detail: root ? `root=${root} → ${customNodeVersions ? JSON.stringify(customNodeVersions) : 'null'}` : 'null（未验证）' };
    });

    out.comfy_commit = (argv.comfyRoot ? ownGitCommit(argv.comfyRoot) : null);
    out.comfyui_version = version;
    out.os = sys?.system?.os ?? null;
    out.python = sys?.system?.python_version ?? null;
    out.devices = devices.map((d) => ({ name: d.name, vram_total: d.vram_total ?? null, vram_free: d.vram_free ?? null }));
    out.nvidia_smi = nv;
    out.nvmlAttempts = nv.attempts;
    out.routes = routes;
    out.api_jobs_ok = apiJobsOk;
    out.queue_ok = queueOk;
    out.interrupt_ok = interruptOk;
    out.endpoint = src.endpoint ?? `fixture:${argv.fixture}`;
    out.probedAt = new Date().toISOString();
    out.mode = mode;

    // ── 判定 ────────────────────────────────────────────────────────────
    const failed = h.checks().filter((c) => c.status === 'fail' && /REJECT_FAKE_COMFYUI|BAD_SPEC/.test(c.code || ''));
    const rejectDetected = h.checks().some((c) => c.status === 'fail' && c.code === 'REJECT_FAKE_COMFYUI');
    const verdict = rejectDetected ? 'REJECT_FAKE_COMFYUI' : 'ACCEPT_REAL_COMFYUI';
    out.verdict = verdict;
    out.reasons = h.checks().filter((c) => c.status === 'fail').map((c) => `${c.name}: ${c.detail}`);
    out.notes = notes;
    out.usableForAdmission = verdict === 'ACCEPT_REAL_COMFYUI';
    if (!out.usableForAdmission) notes.push('假环境：它报的任何显存数 usableForAdmission=false，M1 全部脚本不得在此判绿');

    if (expect === 'real') {
      // 门禁语义：判据本身红 = 这台机器不合格（exit≠0），这就是本机 :8188 的正确结果
      const code = argv.out || path.join(process.env.DSH_ACCEPT_OUT_DIR || path.resolve('tools', 'accept', 'out'), attestOutName(out, argv));
      fs.mkdirSync(path.dirname(code), { recursive: true });
      fs.writeFileSync(code, JSON.stringify(out, null, 2));
      h.fact('attest.json', code);
      return h.finish({
        verdictToken: verdict,
        forceExit: verdict === 'ACCEPT_REAL_COMFYUI' ? 0 : 1,
        extra: { attest: out },
      });
    }
    // --expect reject-fake：把"被判拒"本身当成断言结果（供 run_all 在断网下复跑）
    if (!rejectDetected) {
      h.log('期望 REJECT_FAKE_COMFYUI，但环境被判为真 —— 脚本或夹具不对');
      return h.finish({ verdictToken: 'FAIL_GATE_NOT_DETECTING_FAKE', forceExit: 1, extra: { attest: out } });
    }
    const code = argv.out || path.join(process.env.DSH_ACCEPT_OUT_DIR || path.resolve('tools', 'accept', 'out'), attestOutName(out, argv));
    fs.mkdirSync(path.dirname(code), { recursive: true });
    fs.writeFileSync(code, JSON.stringify(out, null, 2));
    h.fact('attest.json', code);
    return h.finish({ verdictToken: 'REJECT_FAKE_COMFYUI', forceExit: 0, extra: { attest: out } });
  } finally {
    home.cleanup();
  }
}

// 这些是给"判定"用的小工具（放在 main 外，避免污染断言可读性）
function slug(s) { return String(s).replace(/[^a-z0-9]+/gi, '_').slice(0, 48); }
// 落盘名：live（真机探测）＝证据，名只带 endpoint，`attest.<slug>.json`；
// fixture（反例/正例夹具）＝可再生的判据产物，名加 `fixture-<which>` 前缀与真机证据分开——
// 否则 `--fixture fake` 一跑就把同 endpoint 的真机证据冲掉（2026-12-05 DGX 实测：M0 suite 的
// fixture 条目把 attest.http_127_0_0_1_8188.json 从 ACCEPT 覆盖成 REJECT）。
// laydown 白名单 `out/attest.*.json` 对两种名字都放行。
function attestOutName(out, argv) {
  const base = `attest.${slug(out.endpoint)}.json`;
  return argv.fixture ? `attest.fixture-${slug(argv.fixture)}.${slug(out.endpoint)}.json` : base;
}
const kebab = (k) => k.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase());

function nvidiaFromCommand(h) {
  let attempts = 0;
  for (let i = 0; i < 2; i++) {
    attempts++;
    try {
      const csv = execFileSync('nvidia-smi', ['--query-gpu=name,memory.total,memory.used,memory.free,driver_version', '--format=csv,noheader,nounits'], { encoding: 'utf8', timeout: 6000, stdio: ['ignore', 'pipe', 'pipe'] });
      const [gpu, total, used, free, driver] = csv.trim().split(/\r?\n/)[0].split(',').map((s) => s.trim());
      return { ok: true, attempts, gpu, total_MiB: Number(total), used_MiB: Number(used), free_MiB: Number(free), driver, source: 'nvidia-smi' };
    } catch (e) {
      const msg = String(e.stderr || e.message || e).split('\n')[0];
      if (attempts >= 1) return { ok: false, attempts, error: msg, observation: 'NVML_UNAVAILABLE', source: 'nvidia-smi' };
    }
  }
  return { ok: false, attempts, error: 'unreachable', observation: 'NVML_UNAVAILABLE' };
}
/**
 * Manager 端点族协商：**先 GET /manager/version 判版本**，通就走裸路径族（V3.44 实测全通）；
 * 只有它 404 才退到 /v2/*。真机 --enable-manager 下 /v2/* 恒 404，把 v2 放前面会把
 * 装好的 Manager 误判成"没装"——这条顺序是实测结论，函数被单独判过，别改回去。
 */
export function managerBranch(routes = {}) {
  if (routes['/manager/version'] === 200) return 'bare';
  if (routes['/v2/manager/version'] === 200) return 'v2';
  return 'absent';
}

function nvidiaFromFixture(p) {
  const j = readJson(p);
  return {
    ok: true, attempts: 1, gpu: j.gpu_name, total_MiB: j.memory_total_MiB, used_MiB: j.memory_used_MiB, free_MiB: j.memory_free_MiB,
    driver: j.driver, source: `fixture:${path.basename(p)}`, compute_apps: j.compute_apps, platform: j.platform,
  };
}

function fixtureSource(which, h) {
  const dir = path.isAbsolute(which) ? which : path.join(FIXTURES, 'fake-comfyui');
  const prefix = path.isAbsolute(which) ? 'real' : which;
  const stats = readJson(path.join(dir, `${prefix}.system_stats.json`));
  const routes = readJson(path.join(dir, `${prefix}.routes.json`));
  h.log(`fixture=${prefix}（${dir}）`);
  return { kind: 'fixture', where: `${prefix}.system_stats.json`, systemStats: stats, routes: routes.routes, bodies: routes.bodies || {}, endpoint: routes.endpoint };
}

async function liveSource(endpoint, h, { noNet }) {
  assertAllowedUrl(endpoint, { noNet });
  // 顺序即协商顺序：先 /manager/version 判版本再选族；getlist 带 ?mode=cache（不带 500）
  const paths = ['/system_stats', '/object_info', '/queue', '/history', '/prompt', '/api/jobs', '/interrupt', '/manager/version', '/v2/manager/version', '/customnode/getlist', '/customnode/getlist?mode=cache', '/externalmodel/getlist', '/externalmodel/getlist?mode=cache'];
  const routes = {};
  const bodies = {}; // 只对判版本用得上的 200 JSON 取体（Manager 版本串要进 attest.json）
  const systemStats = await getJson(`${endpoint}/system_stats`);
  for (const p of paths) {
    routes[p] = await headStatus(endpoint + p);
    if (routes[p] === 200 && /version|getlist/.test(p)) {
      try {
        // /manager/version 回的是**裸文本** `V3.44`（不是 JSON）→ 两种形态都收
        const txt = await (await fetch(endpoint + p, { signal: AbortSignal.timeout(6000) })).text();
        try { bodies[p] = JSON.parse(txt); } catch { bodies[p] = txt.trim().slice(0, 200); }
      } catch { bodies[p] = null; }
    }
  }
  routes['/api/jobs/{id}/cancel'] = await headStatus(`${endpoint}/api/jobs/1/cancel`);
  h.log(`live probe ${endpoint} → /system_stats=${routes['/system_stats']}`);
  return { kind: 'live', where: endpoint, systemStats, routes, bodies, endpoint };
}

async function getJson(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(6000) });
    if (res.status !== 200) return { system: { comfyui_version: '', os: `http_${res.status}` }, devices: [] };
    return await res.json();
  } catch (e) {
    throw failure('DEPENDENCY_MISSING', `取 ${url} 失败：${e.message}`);
  }
}
async function headStatus(url) {
  for (const method of ['GET']) {
    try {
      const res = await fetch(url, { method, signal: AbortSignal.timeout(5000) });
      return res.status;
    } catch (e) {
      if (e.name === 'TimeoutError' || e.name === 'AbortError') return 'timeout';
      if (e.cause?.code === 'ECONNREFUSED') return 'econnrefused';
      return `error:${e.code || e.name}`;
    }
  }
}

/** 只有目录**自身**有 .git 才算它自己的 commit；否则 null（§3.9 纪律 4）。 */
export function ownGitCommit(dir) {
  if (!dir || !fs.existsSync(path.join(dir, '.git'))) return null;
  try {
    return execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch { return null; }
}
/** 反面教材：不加 .git 判定的写法会向上穿透父仓库（陷阱自检用它证明坑还在）。 */
export function naiveRevParse(dir) {
  try {
    return execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch { return null; }
}

async function gitBoundaryCase(h) {
  const spec = readJson(path.join(FIXTURES, 'comfy-root-sink', 'expectation.json'));
  const base = path.join(FIXTURES, 'comfy-root-sink');
  let parentCommit = null;
  await h.test('夹具自身确实没有 .git（前提成立）', () => {
    for (const rel of spec.dirs_without_own_git) {
      const p = path.join(base, rel);
      ok(fs.existsSync(p), `夹具缺失：${rel}`);
      ok(!fs.existsSync(path.join(p, '.git')), `${rel} 不该有自身 .git（夹具前提被破坏）`);
      ok(ownGitCommit(p) === null, `${rel} 的 ownGitCommit 必须是 null，实得 ${ownGitCommit(p)}`);
    }
    return { detail: spec.dirs_without_own_git.join(', ') };
  });

  // 变异副本（core 线元审计器 M3 的形状）：机判只测正例＝哑机检 —— 公网端点必须被它拦下
  await h.throwsAsync(
    '变异副本：--no-net 下公网端点必须被 assertAllowedUrl 拦下（不拦就是闸门是摆设）',
    () => Promise.resolve(assertAllowedUrl('http://comfyui.example.com:8188/system_stats', { noNet: true })),
    /EGRESS|ALLOW|no-net|公网|出口/i,
  );
  await h.test('陷阱仍在：裸 git -C 会返回父仓库 commit（所以必须先判 .git）', () => {
    const naive = naiveRevParse(path.join(base, 'custom_nodes', '__pycache__'));
    parentCommit = naive;
    ok(naive, '本机没有父仓库，陷阱自检无法证明"穿透"确实存在 —— 请在 git 工作树里跑本判据');
    return { detail: `naive=${naicish(naive)} own=null → 先判 .git 才有 null` };
  });
  await h.test('attest 取数路径不会把父仓库 commit 记成节点版本', () => {
    const naive = naiveRevParse(path.join(base, 'custom_nodes', 'ComfyUI-GGUF'));
    const own = ownGitCommit(path.join(base, 'custom_nodes', 'ComfyUI-GGUF'));
    ok(own === null, `ownGitCommit 必须是 null，实得 ${own}`);
    ok(own !== naive, 'own 与 naive 相同 → 说明穿透没被挡住');
    return { detail: `naive=${naicish(naive)} own=${own}` };
  });
  return {};
}
const naicish = (c) => (c ? c.slice(0, 8) : 'null');

const code = await runMain('m0_env_attest.mjs', process.argv.slice(2).find((a, i, arr) => arr[i - 1] === '--case'), main, { args: process.argv.slice(2) });
process.exit(code);
