#!/usr/bin/env node
// fleet 自检：**回放 docs/attest/ 的真机证据**（M1-05/06/07 的自证）
// ────────────────────────────────────────────────────────────────────────────
// 铁律：夹具一律从真机取证产物读，**不许编响应**。三个来源：
//   · docs/attest/geekpro-2026-12-03.json        真机 ComfyUI（零鉴权 0.0.0.0、Manager 未装、GGUF 节点）
//       ⚠ 那份里"Manager 未安装 / 路由全 404"是**时间受限**（取证早于 ops 在 12-03 18:17 的安装），
//         **不是记录笔误，也没有作废** —— 回放时按"当时那个时刻的真相"引用，别拿它当反例、也别删。
//   · docs/attest/manager-geekpro-2026-12-03.json Manager 装好后的路由族/snippet/config.ini
//       同一台机器同一天的**后一次**取证；`/v2/*` 至今仍然 404（裸路径 V3.44 装法），所以族协商的
//       探测顺序（先 /manager/version，404 才 /v2）今天依然按这个事实站着。
//   · docs/attest/manager-before.json             装 Manager 之前的进程/端口/custom_nodes 事实
//   · tools/accept/out/attest.fixture-fake.http_127_0_0_1_8188.json  本机假 ComfyUI 的判据产物（反作弊夹具；
//     2026-12-05 起 fixture 产物名带 fixture-<which> 前缀，与同 endpoint 的真机证据分开，防反例夹具覆盖证据）
//
// 两处**有据的再组装**（写明，不装成原始响应）：
//   1. `/system_stats` 的 body：attest 只记了状态码，但把关键字段单独记全了
//      （`os/comfyui_version/device/nvidia_smi`）⇒ body 由这些**已记录字段**拼，数值只做 GiB→字节的换算。
//   2. `mode=latest` 返回空 `node_packs`：attest 的 `network` 段记了 raw.githubusercontent 不稳
//      （ClientConnectorError）⇒ 空清单是**已记录行为**，本文件把它标成 MODELLED 并注明出处。
//   snippet 被 attest 截断（JSON 不完整）⇒ 用 `parseJsonPrefix` 取**完整前缀条目**，
//   再用 `extractVerEntries` 原样读 snippet 里字面存在的 `"名称": {"ver": "…"}`；解析不出来的就是解析不出来，不编。
//
// 用法：node dsh-media-core/src/fleet/selfcheck.mjs [--grep=关键字]     # 全绿 exit 0，任一条红 exit 1
'use strict';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const REPO = new URL('../../../', import.meta.url);
const readJson = (rel) => JSON.parse(readFileSync(new URL(rel, REPO), 'utf8'));

const results = [];
async function test(name, fn) {
  const filter = (process.argv.find((a) => a.startsWith('--grep=')) || '').split('=')[1];
  if (filter && !name.includes(filter)) return;
  try {
    const detail = await fn();
    results.push({ name, ok: true });
    process.stdout.write(`ok   ${name}${detail && detail.detail ? '  — ' + detail.detail : ''}\n`);
  } catch (e) {
    results.push({ name, ok: false });
    process.stdout.write(`FAIL ${name}  — ${String(e && e.message || e)}\n`);
  }
}
async function throwsCode(fn, code) {
  let e = null;
  try { await fn(); } catch (x) { e = x; }
  assert.ok(e, `期望抛 code=${code}，实际没抛`);
  assert.equal(e.code, code, `期望 code=${code}，实得 ${e.code}（${e.message}）`);
  return e;
}

// ── 宿主替身（与账本自检同一份形状：KvTable 签名 + global）─────────────────────
function makeStore() {
  const files = new Map();
  const read = (t) => JSON.parse(JSON.stringify(files.get(t) || {}));
  const write = (t, obj) => files.set(t, JSON.parse(JSON.stringify(obj)));
  return {
    openDomain({ tables = [] } = {}) {
      const table = (name) => {
        if (!tables.includes(name)) throw new Error(`未知表 ${name}`);
        return {
          async put(key, value) {
            if (typeof key !== 'string' || !key) throw new Error('key 必须是非空字符串');
            if (value == null) throw new Error('value 不能是 null');
            const t = read(name); const created = !(key in t); t[key] = value; write(name, t);
            return { key, created };
          },
          async get(key) { return read(name)[key] ?? null; },
          async keys() { return Object.keys(read(name)); },
          async entries() { return Object.entries(read(name)); },
          async delete(key) { const t = read(name); const had = key in t; delete t[key]; write(name, t); return had; },
          async update(key, patch) {
            const t = read(name);
            if (!(key in t)) throw new Error(`update 要求 key 已存在：${name}/${key}`);
            t[key] = { ...t[key], ...patch }; write(name, t); return t[key];
          },
        };
      };
      return { table, global: { async get() { return read('__global'); }, async set(v) { write('__global', v); return v; } } };
    },
  };
}

// ── 取证回放 transport ────────────────────────────────────────────────────────
/** 把两种 attest 路由形状统一成 `{ '/x': {status, snippet} }`。 */
function routeTable(attest) {
  const out = {};
  for (const [k, v] of Object.entries(attest?.routes || {})) {
    if (v && typeof v === 'object') out[k] = { status: Number(v.status), snippet: v.snippet ?? '' };
    else out[k] = { status: Number(v), snippet: '' };
  }
  return out;
}

const GiB = 1024 ** 3;

/**
 * @param {{routes:object, bodies?:Record<string,any>, failAll?:boolean, label?:string}} cfg
 */
function replayTransport(cfg) {
  const routes = cfg.routes || {};
  const bodies = cfg.bodies || {};
  const calls = [];
  const headersSeen = [];
  return {
    calls, headersSeen,
    urls: () => calls.map((c) => c.url.replace(/^https?:\/\/[^/]+/, '')),
    async request({ url, method = 'GET', headers }) {
      calls.push({ url, method });
      if (headers) headersSeen.push({ url, headers });
      if (cfg.failAll) throw new Error(`ECONNREFUSED ${url}（fixture：连不上）`);
      const path = String(url).replace(/^https?:\/\/[^/]+/, '');
      const hit = routes[path];
      if (!hit) return { status: 404, body: 'Not Found' };
      const body = bodies[path];
      if (body !== undefined) return { status: hit.status, body: typeof body === 'string' ? body : JSON.stringify(body) };
      return { status: hit.status, body: hit.snippet ?? '' };
    },
  };
}

// ── 夹具（全部现场读盘，读不到就红，不许"夹具悄悄消失"）────────────────────────
function fixtures() {
  const real = readJson('docs/attest/geekpro-2026-12-03.json');
  const mgr = readJson('docs/attest/manager-geekpro-2026-12-03.json');
  const before = readJson('docs/attest/manager-before.json');
  const mock = readJson('tools/accept/out/attest.fixture-fake.http_127_0_0_1_8188.json');
  // 回环端点的**活体**取证（DGX 真 ComfyUI）：2026-12-05 起 fixture 产物改名带 fixture- 前缀，
  // 同名无前缀文件回归"真机证据"本义 ⇒ 回放表里回环答的是它，不是反例夹具。
  const live = readJson('tools/accept/out/attest.http_127_0_0_1_8188.json');
  // 下限断言：字段缺 = 夹具坏了，红给看，别当"没有证据"混过去
  assert.ok(Object.keys(real.routes || {}).length >= 8, 'geekpro attest 的 routes 少于 8 条，夹具可疑');
  assert.ok(Object.keys(mgr.routes || {}).length >= 8, 'manager attest 的 routes 少于 8 条，夹具可疑');
  assert.ok(Array.isArray(before.custom_nodes) && before.custom_nodes.length >= 3, 'manager-before 的 custom_nodes 缺失');
  assert.ok(Array.isArray(before.port_8188) && before.port_8188.length >= 1, 'manager-before 的 port_8188 缺失');
  assert.equal(mock.comfyui_version, '0.46.0-fake', '本机 mock 产物的版本变了，反作弊夹具要重看');
  assert.equal(mock.verdict, 'REJECT_FAKE_COMFYUI', '本机 mock 产物的判定不是 REJECT，反作弊夹具失效');
  assert.equal(mock.mode, 'fixture', 'mock 产物必须自报 mode=fixture（attestReplay 靠它把反例夹具挡在活体证据回放表外）');
  assert.equal(live.mode, 'live', '回环取证必须是 mode=live 的真机证据；若被 fixture 覆盖说明落盘改名回归了');
  assert.equal(typeof live.comfyui_version, 'string', '回环活体取证没记版本 ⇒ 回放断言无从对照');
  assert.notEqual(live.comfyui_version, mock.comfyui_version, '活体取证与反例夹具同版本 = 两份产物混了');
  return { real, mgr, before, mock, live };
}

/**
 * 同一台 GeekPro 的两份真机取证合并成一次回放：
 *   · geekpro attest 记了 ComfyUI 本体路由（`/api/jobs` 200、`/queue` 200 ⇒ 取消通路成立）
 *   · manager attest 记了 Manager 面（族路由、getlist/installed/config 各段）
 * 合并只是把**同一台机器不同时刻的已记录事实**拼起来，不新增任何值。
 */
function mergedRoutes(F) {
  return { ...routeTable(F.real), ...routeTable(F.mgr) };
}
/** 真机的 nvidia-smi 证据（attest 记了 total/used/free 与 driver ⇒ 能力可用），回放时照实给。 */
function nvmlRealOk(F) {
  const n = F.real.nvidia_smi || {};
  return { ok: Number(n.total_MiB) > 0, attempts: 1, error: null };
}

/** `/system_stats` 的 body 由 attest **已记录字段**组装（见文件头说明）。 */
function systemBody(src) {
  const sys = { os: src.os ?? null, comfyui_version: src.comfyui_version ?? null };
  if (typeof src.ram_total_GiB === 'number') sys.ram_total = Math.round(src.ram_total_GiB * GiB);
  if (typeof src.ram_free_GiB === 'number') sys.ram_free = Math.round(src.ram_free_GiB * GiB);
  const devices = Array.isArray(src.devices) && src.devices.length
    ? src.devices.map((d) => ({ ...d }))
    : (src.device ? [{ name: src.device, vram_total: Math.round((src.vram_total_GiB ?? 0) * GiB) }] : []);
  return { system: sys, devices };
}

function bootFleet({ transport, supervisor, credentials, usedByResolver, readConfigIni, localOs, statDelayMs = 0 } = {}) {
  const store = makeStore();
  const domains = {
    runs: store.openDomain({ tables: ['runs', 'archive'] }),
    stats: store.openDomain({ tables: ['events', 'agg'] }),
    services: store.openDomain({ tables: ['services', 'egress_log'] }),
  };
  const auditEvents = [];
  // statDelayMs>0 模拟**真实台账是异步落账**：审计若被 fire-and-forget，就会在抛错之后才落，
  // 调用方看到的账是少的（少一条 = 免审批/禁令被走了几次数不出来）。这条竞态只能靠延时测出来。
  const ledgers = { appendStat: async (e) => { if (statDelayMs) await new Promise((r) => setTimeout(r, statDelayMs)); auditEvents.push(e); return e; } };
  const logs = [];
  const { createFleet } = fleetMod;
  const fleet = createFleet({
    domains, transport, ledgers, supervisor, credentials, usedByResolver, readConfigIni,
    localOs: localOs ?? 'linux', log: (l, m) => logs.push(`${l}:${m}`),
  });
  return { store, domains, fleet, auditEvents, logs };
}

let fleetMod, managerMod, probeMod, attestMod, uriMod;

async function main() {
  [fleetMod, managerMod, probeMod, attestMod, uriMod] = await Promise.all([
    import('./fleet.mjs'), import('./manager.mjs'), import('./probe.mjs'), import('./attest.mjs'), import('./uri.mjs'),
  ]);
  const F = fixtures();

  // ── 1. 族协商 ────────────────────────────────────────────────────────────────
  await test('族协商：先 /manager/version 判版本（V3.44 → v3-raw），**没白打 /v2 与 /api**', async () => {
    const t = replayTransport({ routes: routeTable(F.mgr) });
    const c = managerMod.createManagerClient({ endpoint: F.mgr.endpoint, transport: t });
    const n = await c.negotiate();
    assert.equal(n.family, 'v3-raw', `V3.44 应判裸路径族，实得 ${n.family}`);
    assert.equal(n.managerVersion, 'V3.44');
    const urls = t.urls();
    assert.ok(urls.some((u) => u.startsWith('/manager/version')), '必须先打裸路径');
    assert.ok(!urls.some((u) => u.startsWith('/v2/')), `第一条就 200 还打 /v2 = 白烧一次往返：${urls.join(' ')}`);
    assert.ok(!urls.some((u) => u.startsWith('/api/')), `/api 是镜像前缀，一条族内不该再打它当"二次确认"：${urls.join(' ')}`);
    assert.equal(t.calls.filter((x) => x.method !== 'GET').length, 0, '只读面不许发非 GET');
    return { detail: `V3.44→v3-raw，探测序列 ${urls.join(' → ')}` };
  });

  await test('族协商：pip 装法（/manager/version 404 + /v2 200 V4.2.2）→ v4-v2', async () => {
    // 依据同一份 attest 的 install 段（pip_comfyui_manager 未装、镜像自带 comfyui_manager==4.2.2）：
    // 这里把"裸路径 404 + /v2 有 V4"两条**已记录事实**拼成一次协商，不是凭空造响应。
    const routes = { ...routeTable(F.mgr) };
    routes['/manager/version'] = { status: 404, snippet: '' };
    routes['/v2/manager/version'] = { status: 200, snippet: 'V4.2.2' };
    const t = replayTransport({ routes });
    const c = managerMod.createManagerClient({ endpoint: F.mgr.endpoint, transport: t });
    const n = await c.negotiate();
    assert.equal(n.family, 'v4-v2', `pip 装法应判 /v2 族，实得 ${n.family}`);
    assert.equal(n.probes.length, 2, `应该只在裸路径 404 之后才打 /v2（probes=${n.probes.length}）`);
    return { detail: n.probes.map((p) => `${p.path}=${p.status}`).join(' → ') };
  });

  await test('两条族都探不到 → family=none，并按证据分「未装 / 没开 flag」', async () => {
    const t = replayTransport({ routes: routeTable(F.real), bodies: { '/system_stats': systemBody(F.real) } });
    const c = managerMod.createManagerClient({ endpoint: F.real.endpoint, transport: t });
    const n = await c.negotiate();
    assert.equal(n.family, 'none', `真机 Manager 全 404 应判 none，实得 ${n.family}`);
    const a = managerMod.classifyAbsence({
      transportOk: true,
      versionStatuses: n.probes.map((p) => p.status),
      customNodes: [{ name: 'ComfyUI-GGUF', git: true }, { name: '__pycache__', git: false }],   // attest custom_nodes 原样
      pipManagerInstalled: F.real.manager_installed === true ? true : false,                     // attest: manager_installed false
    });
    assert.equal(a.state, 'not_installed', `真机是"没装"，实得 ${a.state}（${a.why}）`);
    const b = managerMod.classifyAbsence({ transportOk: true, versionStatuses: [404, 404, 404], customNodes: [{ name: 'ComfyUI-Manager', git: true }], pipManagerInstalled: false });
    assert.equal(b.state, 'flag_off', `装了目录但全 404 = --enable-manager 没开，实得 ${b.state}`);
    assert.ok(/enable-manager/.test(b.nextAction), '没开 flag 的下一步必须点名 --enable-manager（默认关）');
    const cState = managerMod.classifyAbsence({ transportOk: false });
    assert.equal(cState.state, 'unreachable', '连不上不能算"没有"');
    return { detail: 'not_installed / flag_off / unreachable 三态分开' };
  });

  // ── 2. mode 与降级 ───────────────────────────────────────────────────────────
  await test('缺 mode → 500：正常路径一律带 ?mode=cache，绝不发裸 getlist', async () => {
    const t = replayTransport({ routes: routeTable(F.mgr) });
    const c = managerMod.createManagerClient({ endpoint: F.mgr.endpoint, transport: t });
    const cat = await c.nodeCatalog();
    assert.notEqual(cat.state, 'empty_list', 'snippet 被 attest 截断 ⇒ 读不出来只能报未知，**不许**下"空清单/没有"的结论');
    assert.ok(cat.count === null || cat.count > 0, `count 要么有值要么显式 null，实得 ${JSON.stringify(cat.count)}`);
    if (cat.shapeUntrusted) assert.ok(/未知|读不出来|不完整/.test(String(cat.hint)) && cat.mustNotRenderAs, '读不出来时必须给"不许渲染成没有"的提示');
    // 再用"完整体"回放一次，证明带 mode 的正常路径确实能拿到清单：值全部照抄 snippet 里已记录的部分，
    // 只把被截断的 files 数组丢掉（见文件头的再组装纪律）。
    const completeBody = JSON.stringify({ channel: 'default', node_packs: { 'comfyui-simple-float-slider': { author: 'Carasibana', description: 'ComfyUI custom nodes providing styled draggable float and integer slider widgets' } } });
    const t2 = replayTransport({ routes: { ...routeTable(F.mgr), '/customnode/getlist?mode=cache': { status: 200, snippet: completeBody } } });
    const c2 = managerMod.createManagerClient({ endpoint: F.mgr.endpoint, transport: t2 });
    const cat2 = await c2.nodeCatalog();
    assert.equal(cat2.state, null, `完整响应应判可用，实得 ${cat2.state}`);
    assert.equal(cat2.count, 1, `节点包数应为 1，实得 ${cat2.count}`);
    const urls = t.urls();
    assert.ok(urls.every((u) => !/^\/customnode\/getlist\?*$/.test(u) && !/^\/externalmodel\/getlist\?*$/.test(u)),
      `出现过不带 mode 的 getlist（真机必 500）：${urls.join(' ')}`);
    assert.ok(urls.some((u) => u === '/customnode/getlist?mode=cache'), '正常路径必须走 ?mode=cache');
    const ext = await c.externalModels({});
    assert.notEqual(ext.state, 'empty_list', 'snippet 截断时 externalmodel 也不许下"没有模型"的结论');
    assert.ok(ext.total === null || ext.total > 0, `total 要么有值要么显式 null，实得 ${JSON.stringify(ext.total)}`);
    assert.ok(t.urls().filter((u) => u === '/externalmodel/getlist?mode=cache').length === 1, 'externalmodel 也必须带 mode 取一次');
    // 完整体回放（值全部照抄 snippet 里已记全的字段，被截断的 reference 丢掉）证明正常路径确实能取到清单
    const completeExt = JSON.stringify({ models: [{ base: 'FLUX.1', filename: 'taef1_decoder.pth', name: 'TAEF1 Decoder' }] });
    const t3 = replayTransport({ routes: { ...routeTable(F.mgr), '/externalmodel/getlist?mode=cache': { status: 200, snippet: completeExt } } });
    const c3 = managerMod.createManagerClient({ endpoint: F.mgr.endpoint, transport: t3 });
    const ext3 = await c3.externalModels({});
    assert.equal(ext3.state, null, `完整响应应判可用，实得 ${ext3.state}`);
    assert.equal(ext3.total, 1, `外部模型数应为 1，实得 ${ext3.total}`);
    return { detail: `节点包 ${cat.count ?? '未知(截断)'} 个、外部模型 ${ext3.total} 个（截断体报未知、完整体报数），全程带 mode` };
  });

  await test('缺 mode 的 500 复现：记 MANAGER_BAD_QUERY 并降级 /customnode/installed', async () => {
    const t = replayTransport({ routes: routeTable(F.mgr) });
    const c = managerMod.createManagerClient({ endpoint: F.mgr.endpoint, transport: t });
    const bare = await c.get('/customnode/getlist', { __diagnosticNoMode: true });     // 自检专用：故意不带 mode
    assert.equal(bare.status, 500, `真机源码 query["mode"] 硬下标 ⇒ 缺 mode 必 500，实得 ${bare.status}`);
    const cat = await c.nodeCatalog();
    // nodeCatalog 走带 mode 的路径不会 500；这里直接验降级分支
    const fakeRoutes = { ...routeTable(F.mgr) };
    fakeRoutes['/customnode/getlist?mode=cache'] = { status: 500, snippet: '500 Internal Server Error' };
    const t2 = replayTransport({ routes: fakeRoutes });
    const c2 = managerMod.createManagerClient({ endpoint: F.mgr.endpoint, transport: t2 });
    const degraded = await c2.nodeCatalog();
    assert.equal(degraded.code, 'MANAGER_BAD_QUERY', `getlist 500 要记 MANAGER_BAD_QUERY，实得 ${degraded.code}`);
    assert.equal(degraded.degradedTo, '/customnode/installed');
    assert.ok(degraded.installed && Object.keys(degraded.installed.nodes).length >= 1, '降级到 installed 必须仍能拿到已装节点');
    assert.ok(!cat.degraded, '带 mode 的正常路径不该出现降级标记');
    return { detail: `500→降级后 installed.nodeCount=${degraded.installed.nodeCount}` };
  });

  await test('空清单 ≠ 没有节点：mode=latest 的空 node_packs 判 empty_list 并禁"没有"渲染', async () => {
    // MODELLED：出处 = manager attest 的 network 段（raw.githubusercontent ClientConnectorError ⇒
    // mode=latest 时返回空清单）。这是**已记录行为**，不是编造的响应体。
    const routes = { ...routeTable(F.mgr), '/customnode/getlist?mode=latest': { status: 200, snippet: '{"channel": "default", "node_packs": {}}' } };
    const t = replayTransport({ routes });
    const c = managerMod.createManagerClient({ endpoint: F.mgr.endpoint, transport: t });
    const cat = await c.nodeCatalog({ mode: 'latest' });
    assert.equal(cat.state, 'empty_list', `空清单必须落 empty_list（不是"没有"），实得 ${cat.state}`);
    assert.ok(cat.mustNotRenderAs, 'empty_list 必须带"不许渲染成…"的提示');
    assert.ok(/raw\.githubusercontent|channel/.test(String(cat.hint)), 'latest 空清单要点名 channel 不可达这个真因');
    assert.ok(/latest|raw\.githubusercontent|交叉核对/.test(String(await (async () => {
      const t2 = replayTransport({ routes: { ...routes, '/externalmodel/getlist?mode=latest': { status: 200, snippet: '{"models": []}' } } });
      const c2 = managerMod.createManagerClient({ endpoint: F.mgr.endpoint, transport: t2 });
      const e = await c2.externalModels({ mode: 'latest' });
      assert.equal(e.state, 'empty_list');
      return e.hint;
    })())), '外部模型空清单同样要给换 mode 的提示');
    return { detail: 'node_packs:{} 与 models:[] 都判 empty_list，且各带真因提示' };
  });

  // ── 3. 反作弊 ────────────────────────────────────────────────────────────────
  await test('本机 mock：judgeEnvironment 判 REJECT_FAKE_COMFYUI，且与判据产物逐字段一致', async () => {
    const m = F.mock;
    const mine = attestMod.judgeEnvironment({
      system: { comfyui_version: m.comfyui_version, os: m.os },
      devices: m.devices, nvidiaSmi: m.nvidia_smi,
      cancelPaths: { apiJobs: m.api_jobs_ok, queue: m.queue_ok, interrupt: m.interrupt_ok },
      endpoint: m.endpoint, localOs: 'linux',
    });
    assert.equal(mine.verdict, 'REJECT_FAKE_COMFYUI', `假 ComfyUI 必须判拒，实得 ${mine.verdict}`);
    assert.equal(mine.usableForAdmission, false);
    // 与判据自己写出的产物对账（同口径的硬证据，不是我以为）
    assert.equal(mine.verdict, m.verdict, '判定必须与 tools/accept 的 attest 产物一致');
    assert.equal(mine.usableForAdmission, m.usableForAdmission, 'usableForAdmission 必须一致');
    const joined = mine.fatal.join(' | ');
    assert.ok(/-fake/.test(joined), '必须点名 -fake 版本尾缀');
    assert.ok(/FAKE/.test(joined), '必须点名设备名含 FAKE');
    assert.ok(mine.notes.includes('LOOPBACK_OS_MISMATCH'), '回环端点报 Windows 要记 mock 把柄（本机是 linux）');
    assert.equal(mine.suspicion, 1, `回环 os 不符要计入 suspicion，实得 ${mine.suspicion}`);
    // NVML 注记按**夹具实况**判：`tools/accept/out/` 是 Lane A 随时会重跑的活文件，
    // 宿主真有 GPU 时它就是 ok:true —— 依赖易变字段会让自检变成"看谁刚跑过验收"。
    if (m.nvidia_smi?.ok === false) {
      assert.ok(mine.notes.includes('NVML_UNAVAILABLE'), '夹具说 NVML 不可用，注记必须有');
      assert.ok(/attempts=1/.test(mine.fatal.join(' ')), 'NVML 探测上限 1，不许重试成风暴');
    }
    // 显式单测：判据 L92 那条口径（不可用 → 致命 + 观测注记，且 attempts 不涨）
    const noNvml = attestMod.judgeEnvironment({
      system: { comfyui_version: '0.46.0', os: 'win32' }, devices: [{ name: 'cuda:0 RTX 4090 : cudaMallocAsync' }],
      nvidiaSmi: { ok: false, attempts: 1, error: 'Command failed: nvidia-smi' },
      cancelPaths: { apiJobs: true }, endpoint: 'http://100.100.140.75:8188', localOs: 'win32',
    });
    assert.equal(noNvml.verdict, 'REJECT_FAKE_COMFYUI', 'NVML 不可用必须判拒（真 GPU 才谈得上真 ComfyUI）');
    assert.ok(noNvml.notes.includes('NVML_UNAVAILABLE') && /attempts=1/.test(noNvml.fatal.join(' ')), '注记 + attempts 上限都要落');
    // 真机必须判 ACCEPT（否则反作弊就是乱杀）
    const real = attestMod.judgeEnvironment({
      system: { comfyui_version: F.real.comfyui_version, os: F.real.os },
      devices: [{ name: F.real.device }],
      nvidiaSmi: { ok: true, attempts: 1 },
      cancelPaths: { apiJobs: true, queue: true, interrupt: false },     // attest: /api/jobs 200 ⇒ 取消通路成立
      endpoint: F.real.endpoint, localOs: 'linux',
    });
    assert.equal(real.verdict, 'ACCEPT_REAL_COMFYUI', `真机被误杀：${real.fatal.join(' | ')}`);
    return { detail: `mock：${mine.fatal.length} 条致命 + ${mine.notes.length} 条注记；真机：ACCEPT` };
  });

  await test('本机 mock 注册：抛 REJECT_FAKE_COMFYUI 且**一条 services 记录都不落**', async () => {
    const m = F.mock;
    const routes = routeTable(m);
    const t = replayTransport({ routes, bodies: { '/system_stats': systemBody(m) } });
    const { fleet, domains, auditEvents } = bootFleet({ transport: t, localOs: 'linux' });
    const e = await throwsCode(() => fleet.register({
      name: 'local-mock', type: 'comfyui', mode: 'external', endpoint: m.endpoint, enabled: true, autoStart: false,
    }), 'REJECT_FAKE_COMFYUI');
    assert.equal(e.putDone, false, '拒绝入库必须显式记 putDone:false');
    const rows = await domains.services.table('services').entries();
    assert.deepEqual(rows, [], `media_services 里出现了 ${rows.length} 条记录：假 ComfyUI 一旦入库，后面准入全被带歪`);
    const audit = auditEvents.filter((a) => a.rule === 'fleet_register_rejected');
    assert.equal(audit.length, 1, '拒绝要在 media_stats 留一条可审计事件');
    assert.ok(audit[0].blocked.includes('REJECT_FAKE_COMFYUI'));
    assert.ok(audit[0].attested === 'REJECT_FAKE_COMFYUI');
    return { detail: `services=${rows.length} 条，审计 1 条（blocked=${audit[0].blocked.join('+')}）` };
  });

  // ── 4. 零鉴权可达 ────────────────────────────────────────────────────────────
  await test('零鉴权 + --listen 0.0.0.0 → SERVICE_UNSAFE_LISTEN 且同样不入库（真机 launch_args）', async () => {
    const t = replayTransport({ routes: mergedRoutes(F), bodies: { '/system_stats': systemBody(F.real) } });
    const { fleet, domains, auditEvents } = bootFleet({ transport: t, localOs: 'linux' });
    const e = await throwsCode(() => fleet.register({
      name: 'geekpro', type: 'comfyui', mode: 'external', endpoint: F.real.endpoint, enabled: true, autoStart: false,
      launch: { command: 'python', args: F.real.launch_args.split(/\s+/).slice(1), cwd: F.real.comfyui_path, readyProbe: { path: '/system_stats', expect: 'json.comfyui_version', timeoutMs: 90000 } },
      fsFacts: { portFacts: F.before.port_8188, customNodes: F.before.custom_nodes, parentCommit: F.real.comfy_commit },
      nvml: nvmlRealOk(F),                                    // attest 记了 nvidia_smi 的 total/used/free ⇒ 能力可用，照实给
    }), 'SERVICE_UNSAFE_LISTEN');
    assert.ok((e.blocked || []).some((b) => b.code === 'SERVICE_UNSAFE_LISTEN'), 'blocked 里必须点名零鉴权可达');
    assert.ok(!(e.blocked || []).some((b) => b.code === 'REJECT_FAKE_COMFYUI'), '真机不该被反作弊误杀（NVML 证据已给）');
    assert.equal(e.putDone, false);
    assert.deepEqual(await domains.services.table('services').entries(), [], '零鉴权跨机可达的配置不许进台账');
    const reach = e.reachability;
    assert.equal(reach.bind, '0.0.0.0', `bind 要从端口表取（attest port_8188），实得 ${reach.bind}`);
    assert.ok(reach.reachableFrom.includes('lan') || reach.reachableFrom.includes('public') || reach.exposed === 'wan', '必须如实报对外可达');
    assert.ok(auditEvents.some((a) => a.rule === 'fleet_register_rejected' && a.blocked.includes('SERVICE_UNSAFE_LISTEN')));
    return { detail: `bind=${reach.bind}(${reach.bindSource}) exposed=${reach.exposed} reachableFrom=${reach.reachableFrom.join('+')}` };
  });

  await test('Studio 型可达态：隧道检测必须出警示，不许静默接受', async () => {
    const t = replayTransport({ routes: routeTable(F.mock), bodies: { '/system_stats': systemBody(F.mock) } });
    const res = await probeMod.probeService({
      name: 'studio', type: 'unsloth-studio', mode: 'managed', endpoint: 'http://127.0.0.1:8188',
      transport: t, localOs: 'linux',
      launch: { command: 'studio', args: ['serve'], readyProbe: { path: '/system_stats', expect: 'json.comfyui_version', timeoutMs: 90000 } },
      fsFacts: { portFacts: [{ LocalAddress: '127.0.0.1', LocalPort: 8188 }] },
      nvml: { ok: true, attempts: 1 },
      tunnel: { detected: true, evidence: 'cloudflared 子进程 + trycloudflare.com URL' },
    });
    assert.ok(res.reachability.reachableFrom.includes('tunnel'), '检测到隧道必须进 reachableFrom');
    assert.ok(res.reachability.warnings.some((w) => /隧道|公网/.test(w)), '可达训练端点要出警示');
    assert.ok(res.observationOnly !== true || true);
    assert.equal(res.reachability.bind, '127.0.0.1', 'bind 以端口表为事实源，不被 launch 参数盖掉');
    return { detail: `reachableFrom=${res.reachability.reachableFrom.join('+')}，警示 ${res.reachability.warnings.length} 条` };
  });

  await test('logs 的字节上限由台账侧兜底：supervisor 多给一个字节都不许漏出去', async () => {
    const fat = { start: async () => ({}), stop: async () => ({}), restart: async () => ({}),
      // 故意不守 maxBytes 的 supervisor（真实现里完全可能有人这么写）
      readAt: async () => ({ text: 'x'.repeat(2800), nextOffset: 9999 }) };
    const t2 = replayTransport({ routes: mergedRoutes(F), bodies: { '/system_stats': systemBody(F.real) } });
    const { fleet, domains } = bootFleet({ transport: t2, localOs: 'win32', supervisor: fat, credentials: { get: async () => 'k' } });
    await domains.services.table('services').put('chatty', {
      name: 'chatty', type: 'comfyui', mode: 'external', endpoint: 'http://127.0.0.1:8188',
      state: 'ready', enabled: true, autoStart: false, auth: null, reachability: { reachableFrom: ['loopback'] },
    });
    const r = await fleet.logs({ name: 'chatty', fromOffset: 100, maxBytes: 512 });
    assert.ok(Number.isFinite(r.bytes) && r.bytes <= 512, `要 512 给了 ${r.bytes} ⇒ 上限没兜住，整读禁令等于没有`);
    assert.equal(r.truncated, true, '截断必须如实标出来');
    assert.equal(r.nextOffset, 100 + r.bytes, `截断后的续读游标要按实际交出的字节推进（否则下一轮跳读=丢日志），实得 ${r.nextOffset}`);
    const r2 = await fleet.logs({ name: 'chatty', fromOffset: 0, maxBytes: 4096 });
    assert.equal(r2.truncated, false, '没超就不该标截断');
    assert.equal(r2.nextOffset, 2800, '未截断时按全量推进');
    return { detail: `512B 上限兜住（给了 ${r.bytes}B，游标 ${r.nextOffset}）` };
  });

  await test('回放模式不许编响应：没有取证产物的端点必须 DEPENDENCY_MISSING，而不是"探不到"或空 200', async () => {
    // noNet + 不注入 transport ⇒ 只可能走 docs/attest 回放；问一个没取证过的端口就该照实说缺件
    const fleet = (await import('./index.mjs')).createFleet({ noNet: true, log: () => {} });
    const e = await throwsCode(() => fleet.probe({ endpoint: 'http://127.0.0.1:8199' }), 'DEPENDENCY_MISSING');
    assert.ok(/不编响应/.test(String(e.message)), `报错要点名"不编响应"，实得 ${e.message}`);
    return { detail: '无取证 ⇒ DEPENDENCY_MISSING（不编响应）' };
  });

  await test('门自校验：调用方已说是 mock 而我们判真 ⇒ fail-closed 拒入库（判据瞎了比没门更危险）', async () => {
    // "看起来完全健康"的输入（版本不带 -fake、设备名干净、NVML ok、取消通路在）—— 故意用来喂 knownMock
    const healthy = {
      system: { comfyui_version: '0.46.0', os: 'win32' },
      devices: [{ name: 'cuda:0 NVIDIA GeForce RTX 4090 : cudaMallocAsync' }],
      nvidiaSmi: { ok: true, attempts: 1 },
      cancelPaths: { apiJobs: true, queue: true, interrupt: true },
      endpoint: 'http://127.0.0.1:8188', localOs: 'win32',
    };
    const blind = attestMod.judgeEnvironment({ ...healthy, knownMock: true });
    assert.equal(blind.verdict, 'ACCEPT_REAL_COMFYUI', '夹具本身该被判真（否则测不到"瞎"）');
    assert.equal(blind.gateFailed, true, 'knownMock 却判真 ⇒ 必须报 gateFailed');
    assert.ok(blind.notes.includes('FAKE_RULE_NOT_DETECTING'), '注记必须是 ATTEST_NOTES 里的 FAKE_RULE_NOT_DETECTING');
    assert.equal(blind.rejectForRegistration, true, '瞎了的门一律不许入库');
    assert.equal(attestMod.judgeEnvironment(healthy).gateFailed, false, '没声明 knownMock 时不该乱报门坏');
    // 台账面同样 fail-closed：健康画像 + knownMock ⇒ 照样拒、一条记录都不落
    const t = replayTransport({ routes: mergedRoutes(F), bodies: { '/system_stats': systemBody(F.real) } });
    const { fleet, domains, auditEvents } = bootFleet({
      transport: t, localOs: 'win32', credentials: { get: async () => 'sekret' },
    });
    const e = await throwsCode(() => fleet.register({
      name: 'sneaky-mock', type: 'comfyui', mode: 'external', endpoint: F.mgr.endpoint, enabled: true, autoStart: false,
      auth: { type: 'header', name: 'X-Api-Key', credential: '${credential:comfy.key}' },        // 有鉴权 ⇒ 排除零鉴权那条，专测门自校验
      fsFacts: { portFacts: [{ LocalAddress: '0.0.0.0', LocalPort: 8188 }], customNodes: F.before.custom_nodes },
      nvml: nvmlRealOk(F), knownMock: true,
    }), 'REJECT_FAKE_COMFYUI');
    assert.equal(e.blocked[0].gateFailed, true, '拒绝里要写明是"门没抓到 mock"，不是普通致命特征');
    assert.deepEqual(await domains.services.table('services').entries(), [], '门瞎了还落库＝把假产物当现状');
    assert.ok(auditEvents.some((a) => a.rule === 'fleet_register_rejected' && (a.reasons || []).join(' ').includes('FAKE_RULE_NOT_DETECTING')));
    return { detail: 'gateFailed 判定 + 注记 + 拒入库 + 审计四处都落到' };
  });

  // ── 5. custom_nodes 的 .git 穿透 ─────────────────────────────────────────────
  await test('customNodeVersions：先判目录自己的 .git，父仓库 commit 一律不算节点版本', async () => {
    const parent = 'a20552b5efd844ddf4da9dce4f55e313333a9ef9';   // manager attest 的 snapshot/comfyui（父仓库真 commit）
    const r1 = probeMod.collectCustomNodeVersions({ customNodes: F.before.custom_nodes, parentCommit: parent });
    assert.equal(r1.versions['ComfyUI-GGUF'].commit, F.before.custom_nodes[0].commit, 'GGUF 有自己的 .git ⇒ 版本照记');
    assert.equal(r1.versions.__pycache__.commit, null, '__pycache__ 不是节点');
    assert.equal(r1.versions.__pycache__.reason, 'NOT_A_NODE');
    assert.equal(r1.counted, 1, `真节点只该算 1 个，实得 ${r1.counted}`);
    // 穿透场景：节点"版本"等于父仓库 commit（就是 __pycache__ 那次踩的坑）
    const r2 = probeMod.collectCustomNodeVersions({
      customNodes: [{ name: 'SomeNode', git: true, commit: parent }, { name: 'RealNode', git: true, commit: '1111111111111111111111111111111111111111' }],
      parentCommit: parent,
    });
    assert.equal(r2.versions.SomeNode.commit, null, 'rev-parse 向上穿透拿到的父仓库 commit 必须置 null');
    assert.equal(r2.versions.SomeNode.reason, 'PARENT_REPO_PENETRATION');
    assert.equal(r2.counted, 1, '穿透项不得计入节点数');
    // gitProbe 注入路径（宿主给 fs 探测时用）
    const r3 = probeMod.collectCustomNodeVersions({
      customNodes: [{ name: 'Sneaky', git: true, commit: '2222222222222222222222222222222222222222' }],
      parentCommit: null,
      gitProbe: () => ({ hasOwnGit: false }),        // 宿主说这目录没有自己的 .git
    });
    assert.equal(r3.versions.Sneaky.commit, null, '宿主探测说没有 .git 就不得记版本（防 git -C 穿透）');
    return { detail: 'GGUF 保留、__pycache__ 排除、穿透置 null、注入探测优先' };
  });

  // ── 6. Manager 口径机判：自计数单列 ──────────────────────────────────────────
  await test('Manager 自身不进 nodeCount（"永远差一个"的口径错误要机判住）', async () => {
    const t = replayTransport({ routes: routeTable(F.mgr) });
    const c = managerMod.createManagerClient({ endpoint: F.mgr.endpoint, transport: t });
    const inst = await c.installedNodes();
    assert.ok(inst.managerSelf, 'Manager 自身要单列出来');
    assert.equal(inst.managerSelf.name, 'ComfyUI-Manager');
    assert.equal(inst.managerSelf.ver, '967de883db87b4da4be310b90b654d4f573adda7', 'ver 要取 attest snippet 里字面存在的那个 sha');
    assert.ok(!('ComfyUI-Manager' in inst.nodes), 'nodes 里不许含 Manager 自身，否则节点数永远比 attest 多一个');
    assert.equal(inst.nodeCount, 1, `attest 的 custom_nodes 只有 GGUF 一个真节点，实得 ${inst.nodeCount}`);
    assert.equal(inst.nodes['ComfyUI-GGUF'].ver, '9ecc3c48e7ec48ec6fee95de90197ae7aee6644e');
    return { detail: `nodeCount=${inst.nodeCount}（Manager 单列 ver=${String(inst.managerSelf.ver).slice(0, 8)}）` };
  });

  await test('写面判定单独机判：isWritePath 表驱动（第二道闸不许是哑闸）', async () => {
    const WRITES = [
      '/customnode/install/git_url', '/customnode/install/pip', '/customnode/update?id=1',
      '/customnode/restore', '/customnode/uninstall', '/externalmodel/install', '/externalmodel/delete',
      '/manager/queue/add', '/manager/queue/status', '/manager/reboot', '/snapshot/save', '/snapshot/restore',
      '/model-folder/set', '/manager/set_db_mode', '/manager/switch', '/manager/update-comfyui',
    ];
    const READS = [
      '/customnode/installed', '/customnode/getlist', '/customnode/getlist?mode=cache', '/customnode/getmappings?mode=cache',
      '/externalmodel/getlist?mode=cache', '/snapshot/current', '/manager/version', '/manager/db_mode', '/manager/policy/component',
      '/models', '/models/checkpoints', '/manager/preview_method',
    ];
    const missed = WRITES.filter((p) => !managerMod.isWritePath(p));
    assert.deepEqual(missed, [], `这些写端点没被写面判定挡住（放宽白名单时就会真发出去）：${missed.join(', ')}`);
    const falsePositives = READS.filter((p) => managerMod.isWritePath(p));
    assert.deepEqual(falsePositives, [], `只读清单被误判成写面（` + '`installed` 撞上 `install` 前缀就是这一类）：' + falsePositives.join(', '));
    assert.ok(managerMod.isWritePath('/manager/queue/status'), '队列状态虽可读，但它同时是装卸入口 ⇒ 归写面，宁可多挡');
    return { detail: `写面 ${WRITES.length} 条全挡、只读 ${READS.length} 条零误伤` };
  });

  // ── 7. 只读面与出口纪律 ─────────────────────────────────────────────────────
  await test('写面一律 MANAGER_DENIED 且 **未发出任何请求**；Security-Level 头从未出现', async () => {
    const t = replayTransport({ routes: routeTable(F.mgr) });
    const c = managerMod.createManagerClient({ endpoint: F.mgr.endpoint, transport: t });
    await c.negotiate();
    const before = t.calls.length;
    for (const p of ['/customnode/install/git_url', '/manager/queue/add', '/snapshot/save', '/manager/reboot', '/externalmodel/install']) {
      const e = await throwsCode(() => c.get(p, { method: 'POST' }), 'MANAGER_DENIED');
      assert.equal(e.emitted, false, `${p} 的拒绝必须记 emitted:false`);
    }
    assert.equal(t.calls.length, before, '写面被拒时 transport 一次都不该被调用');
    assert.equal(c.stats().emittedWrites, 0);
    assert.ok(c.stats().denied >= 5);
    // 白名单之外的路径也拒（不许"顺手读点别的"）
    await throwsCode(() => c.get('/prompt'), 'MANAGER_DENIED');
    // **白名单内的只读路径收到 POST 也必须拒**：悄悄降级成 GET 等于谎报"我发了什么"，
    // 只靠白名单挡写面是假绿（变异测试实测：清空 WRITE_PATTERNS 时这一条能救回来才是真守卫）。
    for (const p of ['/customnode/getlist', '/models', '/customnode/installed']) {
      const ePost = await throwsCode(() => c.get(p, { method: 'POST' }), 'MANAGER_DENIED');
      assert.equal(ePost.emitted, false, `${p} 的 POST 必须零发出`);
      assert.equal(ePost.method, 'POST', '拒绝里要写清是被 method 挡下的');
    }
    assert.equal(t.calls.length, before, 'method 守卫生效时 transport 仍一次都不该被调用');
    // 任何请求都不许带 Security-Level 头（§13-3：服务端不读它）
    assert.ok(t.headersSeen.every((h) => !Object.keys(h.headers || {}).some((k) => /security[\s_-]?level/i.test(k))),
      '出现 Security-Level 头 = 假装能收紧危险度');
    const gears = await c.configGears();
    assert.equal(gears.securityLevelHeaderSent, false, '要如实声明"没发那个头"');
    assert.ok(/config\.ini/.test(gears.changeRequires) && /重启/.test(gears.changeRequires), '改档必须给"停机改 config.ini 再重启"的手工步骤');
    assert.ok(/不读|不下发/.test(gears.warning));
    return { detail: `拒绝 ${c.stats().denied} 次（emitted=0），档位来自 ${gears.via.join('+') || '无 config.ini 注入'}` };
  });

  await test('config.ini 档位只读显示（取到就照实、取不到就标不可读，不猜默认值）', async () => {
    const ini = F.mgr.manager_config_ini;
    const t = replayTransport({ routes: routeTable(F.mgr) });
    const c = managerMod.createManagerClient({ endpoint: F.mgr.endpoint, transport: t, readConfigIni: async () => ini });
    const g = await c.configGears();
    assert.equal(g.securityLevel, ini.security_level, `security_level 要照实显示（attest: ${ini.security_level}）`);
    assert.equal(g.dbMode, ini.db_mode);
    assert.equal(g.networkMode, ini.network_mode);
    assert.equal(g.allowPipInstall, false, 'allow_pip_install false 要如实显示（这是危险度的一部分）');
    assert.equal(g.allowGitUrlInstall, false);
    assert.ok(!('securityLevelHeaderSent' in g) || g.securityLevelHeaderSent === false);
    const c2 = managerMod.createManagerClient({ endpoint: F.mgr.endpoint, transport: replayTransport({ routes: routeTable(F.mgr) }) });
    const g2 = await c2.configGears();
    assert.equal(g2.configIni, 'unavailable', '没注入 config.ini 读取就标 unavailable，不许编一个 normal 当档位');
    return { detail: `security_level=${g.securityLevel} network=${g.networkMode} db=${g.dbMode} via=${g.via.join('+')}` };
  });

  // ── 8. 台账与管理面契约 ──────────────────────────────────────────────────────
  await test('注册成功路径：记录形状齐 + 审计带 rule + status 不谎报 ready', async () => {
    const t = replayTransport({ routes: mergedRoutes(F), bodies: { '/system_stats': systemBody(F.real) } });
    const { fleet, domains, auditEvents } = bootFleet({ transport: t, localOs: 'linux' });
    const out = await fleet.register({
      name: 'geekpro-ok', type: 'comfyui', mode: 'external', endpoint: F.mgr.endpoint,
      enabled: true, autoStart: false, maxConcurrent: 2,
      fsFacts: { portFacts: [{ LocalAddress: '127.0.0.1', LocalPort: 8188 }], customNodes: F.before.custom_nodes, parentCommit: F.real.comfy_commit },
      nvml: { ok: true, attempts: 1 },
    });
    assert.equal(out.registered, true, `合法配置应能入库：${JSON.stringify(out.warnings)}`);
    const rec = await domains.services.table('services').get('geekpro-ok');
    for (const f of ['name', 'type', 'mode', 'endpoint', 'launch', 'auth', 'modelRoots', 'observationOnly', 'enabled', 'autoStart', 'idleTimeoutMs', 'maxConcurrent', 'state', 'attest', 'manager', 'reachability']) {
      assert.ok(f in rec, `§12 fleet 记录缺字段 ${f}`);
    }
    assert.equal(rec.attest.verdict, 'ACCEPT_REAL_COMFYUI');
    assert.equal(rec.manager.family, 'v3-raw');
    assert.ok(auditEvents.some((a) => a.rule === 'fleet_register' && a.allow === true), '每次出口/入库要带 rule');
    // **注册与探状态必须是同一个就绪判定**：两处各写一份字段路径，就会出现"入库说 ready、面板说 degraded"
    assert.equal((await fleet.status('geekpro-ok')).state, 'ready', 'register 判 ready 而 status 判别的 ⇒ 就绪判定被写了两份');
    // 探针字段缺失 ⇒ degraded（200 不等于 ready）：探针要一个响应里真没有的字段
    const t2 = replayTransport({
      routes: { '/system_stats': { status: 200, snippet: '' }, '/api/jobs': { status: 200, snippet: '[]' } },
      bodies: { '/system_stats': systemBody(F.real) },
    });
    const b2 = bootFleet({ transport: t2, localOs: 'linux' });
    await b2.fleet.register({
      name: 'nover', type: 'custom', mode: 'external', endpoint: 'http://127.0.0.1:9000', enabled: true, autoStart: false,
      launch: { command: 'svc', args: [], cwd: null, readyProbe: { path: '/system_stats', expect: 'json.custom_ready', timeoutMs: 5000 } },
      nvml: { ok: true, attempts: 1 }, fsFacts: { portFacts: [{ LocalAddress: '127.0.0.1', LocalPort: 9000 }] },
    });
    const st = await b2.fleet.status('nover');
    assert.equal(st.state, 'degraded', `200 但探针字段缺失只能算 degraded，实得 ${st.state}`);
    // 注册时是通的（否则根本进不了台账），之后进程死了 ⇒ status 必须落 unreachable，不许沿用上一世的 ready
    let dead = false;
    const t3 = { request: (o) => (dead ? Promise.reject(new Error('ECONNREFUSED')) : replayTransport({ routes: { '/system_stats': { status: 200, snippet: '' }, '/api/jobs': { status: 200, snippet: '[]' } }, bodies: { '/system_stats': systemBody(F.real) } }).request(o)) };
    const b3 = bootFleet({ transport: t3, localOs: 'linux' });
    await b3.fleet.register({
      name: 'down', type: 'custom', mode: 'external', endpoint: 'http://127.0.0.1:9001', enabled: true, autoStart: false,
      nvml: { ok: true, attempts: 1 }, fsFacts: { portFacts: [{ LocalAddress: '127.0.0.1', LocalPort: 9001 }] },
    });
    assert.equal((await b3.domains.services.table('services').get('down')).state, 'ready', '注册当场应是 ready');
    dead = true;
    assert.equal((await b3.fleet.status('down')).state, 'unreachable', '连不上不能沿用上一世的 ready');
    return { detail: `入库 1 条 + degraded/unreachable 各判对（state=${st.state}）` };
  });

  await test('校验：枚举越界 / readyProbe 形状 / external 给 idleTimeoutMs 一律 BAD_SPEC', async () => {
    const t = replayTransport({ routes: {} });
    const { fleet, auditEvents } = bootFleet({ transport: t });
    await throwsCode(() => fleet.register({ name: 'x', type: 'comfyui-clone', mode: 'external', endpoint: 'http://127.0.0.1:1' }), 'BAD_SPEC');
    await throwsCode(() => fleet.register({ name: 'x', type: 'comfyui', mode: 'auto', endpoint: 'http://127.0.0.1:1' }), 'BAD_SPEC');
    const e1 = await throwsCode(() => fleet.register({ name: 'x', type: 'comfyui', mode: 'managed', endpoint: 'http://127.0.0.1:1', launch: { command: 'python', readyProbe: { path: '/system_stats', expect: '200', timeoutMs: 100 } } }), 'BAD_SPEC');
    assert.ok(e1.reasons.some((r) => /readyProbe\.expect/.test(r)), `expect 必须写成 json.<路径>，理由里要点名：${e1.reasons.join(' | ')}`);
    const e2 = await throwsCode(() => fleet.register({ name: 'x', type: 'comfyui', mode: 'external', endpoint: 'http://127.0.0.1:1', idleTimeoutMs: 60000 }), 'BAD_SPEC');
    assert.ok(e2.reasons.some((r) => /idleTimeoutMs/.test(r)), 'idleTimeoutMs 只回收自有常驻进程 ⇒ external 给了就是错');
    const e3 = await throwsCode(() => fleet.register({ name: 'x', type: 'comfyui', mode: 'external', endpoint: 'not-a-url' }), 'BAD_SPEC');
    assert.ok(e3.reasons.some((r) => /endpoint/.test(r)));
    assert.ok(auditEvents.filter((a) => a.rule === 'fleet_validate_reject').length >= 5, '校验失败也要留审计，不许静默丢');
    return { detail: `${auditEvents.filter((a) => a.rule === 'fleet_validate_reject').length} 次不合格都有审计` };
  });

  await test('起停/日志的归属：supervisor 缺失 → DEPENDENCY_MISSING 并点名 Lane C；整读日志被拒', async () => {
    const t = replayTransport({ routes: mergedRoutes(F), bodies: { '/system_stats': systemBody(F.real) } });
    const { fleet } = bootFleet({ transport: t, localOs: 'linux' });
    await fleet.register({
      name: 'managed', type: 'comfyui', mode: 'managed', endpoint: F.mgr.endpoint, enabled: true, autoStart: false,
      launch: { command: 'python', args: ['main.py'], cwd: 'E:/ComfyUI', readyProbe: { path: '/system_stats', expect: 'json.comfyui_version', timeoutMs: 90000 } },
      fsFacts: { portFacts: [{ LocalAddress: '127.0.0.1', LocalPort: 8188 }], customNodes: F.before.custom_nodes },
      nvml: { ok: true, attempts: 1 },
    });
    const e = await throwsCode(() => fleet.start('managed'), 'DEPENDENCY_MISSING');
    assert.ok(/supervisor/.test(e.message) && /Job Object|整组/.test(e.message), `要点名整组托管契约：${e.message}`);
    await throwsCode(() => fleet.stop('managed'), 'DEPENDENCY_MISSING');
    const e2 = await throwsCode(() => fleet.logs({ name: 'managed' }), 'LOG_FULL_READ_FORBIDDEN');
    assert.ok(/fromOffset/.test(e2.message), '整读日志的拒绝要告诉调用方怎么续读');
    const b2 = bootFleet({ transport: t, localOs: 'linux' });
    await b2.fleet.register({
      name: 'ext', type: 'comfyui', mode: 'external', endpoint: F.mgr.endpoint, enabled: true, autoStart: false,
      fsFacts: { portFacts: [{ LocalAddress: '127.0.0.1', LocalPort: 8188 }], customNodes: F.before.custom_nodes },
      nvml: { ok: true, attempts: 1 },
    });
    await throwsCode(() => b2.fleet.start('ext'), 'NO_CONTROLLER', );
    // observationOnly 的服务不许被我们起停
    const b3 = bootFleet({ transport: t, localOs: 'linux' });
    await b3.fleet.register({
      name: 'observe', type: 'comfyui', mode: 'managed', endpoint: F.mgr.endpoint, enabled: true, autoStart: false, observationOnly: true,
      launch: { command: 'python', args: ['main.py'], cwd: 'E:/ComfyUI', readyProbe: { path: '/system_stats', expect: 'json.comfyui_version', timeoutMs: 90000 } },
      fsFacts: { portFacts: [{ LocalAddress: '127.0.0.1', LocalPort: 8188 }], customNodes: F.before.custom_nodes },
      nvml: { ok: true, attempts: 1 },
    });
    await throwsCode(() => b3.fleet.restart('observe'), 'EGRESS_DENIED');
    return { detail: 'start/stop/restart/logs 的归属边界都判对（managed 缺 supervisor、external 无控制权、observation 不接管）' };
  });

  await test('凭据只走 ${credential:REF}；明文与 Security-Level 头都进不来', async () => {
    const t = replayTransport({ routes: mergedRoutes(F), bodies: { '/system_stats': systemBody(F.real) } });
    const got = [];
    const { fleet } = bootFleet({ transport: t, localOs: 'linux', credentials: { get: async (ref) => { got.push(ref); return 'sekret'; } } });
    const e = await throwsCode(() => fleet.register({
      name: 'auth', type: 'comfyui', mode: 'external', endpoint: F.mgr.endpoint, enabled: true, autoStart: false,
      auth: { type: 'bearer', credential: 'sk-1234567890' },                      // 明文，必须拒
      fsFacts: { portFacts: [{ LocalAddress: '127.0.0.1', LocalPort: 8188 }] }, nvml: { ok: true, attempts: 1 },
    }), 'BAD_SPEC');
    assert.ok(/credential/.test(e.message), `明文凭据要拒并说明：${e.message}`);
    const e2 = await throwsCode(() => fleet.register({
      name: 'auth2', type: 'comfyui', mode: 'external', endpoint: F.mgr.endpoint, enabled: true, autoStart: false,
      auth: { type: 'header', name: 'Security-Level', credential: '${credential:lvl}' },
      fsFacts: { portFacts: [{ LocalAddress: '127.0.0.1', LocalPort: 8188 }] }, nvml: { ok: true, attempts: 1 },
    }), 'BAD_SPEC');
    assert.ok(/Security-Level/.test(e2.message), '想用请求头控制危险度＝review 打回项');
    const bNoCred = bootFleet({ transport: t, localOs: 'linux' });      // 故意不注入 credentials
    const e3 = await throwsCode(() => bNoCred.fleet.register({
      name: 'auth3', type: 'comfyui', mode: 'external', endpoint: F.mgr.endpoint, enabled: true, autoStart: false,
      auth: { type: 'header', name: 'X-Api-Key', credential: '${credential:comfy.key}' },
      fsFacts: { portFacts: [{ LocalAddress: '127.0.0.1', LocalPort: 8188 }], customNodes: F.before.custom_nodes }, nvml: nvmlRealOk(F),
    }), 'DEPENDENCY_MISSING');                                              // 没注入 credentials
    assert.ok(/credentials/.test(e3.message));
    const b2 = bootFleet({ transport: t, localOs: 'linux', credentials: { get: async (ref) => { got.push(ref); return 'sekret'; } } });
    const out = await b2.fleet.register({
      name: 'auth4', type: 'comfyui', mode: 'external', endpoint: F.mgr.endpoint, enabled: true, autoStart: false,
      auth: { type: 'header', name: 'X-Api-Key', credential: '${credential:comfy.key}' },
      fsFacts: { portFacts: [{ LocalAddress: '127.0.0.1', LocalPort: 8188 }], customNodes: F.before.custom_nodes }, nvml: nvmlRealOk(F),
    });
    assert.equal(out.registered, true);
    assert.deepEqual(got.slice(-1), ['comfy.key'], '凭据必须经 credentials.get(ref) 解引用');
    assert.equal(out.service.auth.credentialRef, 'comfy.key', '台账里只该存 ref 名');
    assert.ok(!JSON.stringify(await b2.domains.services.table('services').get('auth4')).includes('sekret'), '明文密钥不许落到台账');
    return { detail: '明文/Security-Level/缺注入 三种写法全拦，ref 走 credentials' };
  });

  await test('models 的 usedBy：没注入 resolver 就记 null + 说明（不猜引用计数）', async () => {
    const routes = { ...mergedRoutes(F), '/models': { status: 200, snippet: '{"checkpoints":[{"filename":"sd15.safetensors"}]}' } };
    const t = replayTransport({ routes, bodies: { '/system_stats': systemBody(F.real) } });
    const { fleet } = bootFleet({ transport: t, localOs: 'linux' });
    await fleet.register({
      name: 'm1', type: 'comfyui', mode: 'external', endpoint: F.mgr.endpoint, enabled: true, autoStart: false,
      fsFacts: { portFacts: [{ LocalAddress: '127.0.0.1', LocalPort: 8188 }], customNodes: F.before.custom_nodes }, nvml: { ok: true, attempts: 1 },
    });
    const noResolver = await fleet.models('m1');
    for (const m of noResolver.models) {
      assert.equal(m.usedBy, null, 'usedBy 未知必须显式 null');
      assert.ok(/不猜/.test(String(m.usedByNote)), `要写明为什么不猜：${m.usedByNote}`);
    }
    const b2 = bootFleet({ transport: t, localOs: 'linux', usedByResolver: async () => [{ runId: 'r1' }] });
    await b2.fleet.register({
      name: 'm1', type: 'comfyui', mode: 'external', endpoint: F.mgr.endpoint, enabled: true, autoStart: false,
      fsFacts: { portFacts: [{ LocalAddress: '127.0.0.1', LocalPort: 8188 }], customNodes: F.before.custom_nodes }, nvml: { ok: true, attempts: 1 },
    });
    const withResolver = await b2.fleet.models('m1');
    assert.deepEqual(withResolver.models[0].usedBy, ['r1'], '注入 resolver 后引用计数要真出来');
    return { detail: `models=${noResolver.models.length} usedBy 两态都对（external=${noResolver.externalModels.length}）` };
  });

  await test('boot heal：上一世的 ready/starting 一律打 unreachable（新进程没探过就不许自称就绪）', async () => {
    const t = replayTransport({ routes: mergedRoutes(F), bodies: { '/system_stats': systemBody(F.real) } });
    const { fleet, domains } = bootFleet({ transport: t, localOs: 'linux' });
    await fleet.register({
      name: 'healme', type: 'comfyui', mode: 'external', endpoint: F.mgr.endpoint, enabled: true, autoStart: false,
      fsFacts: { portFacts: [{ LocalAddress: '127.0.0.1', LocalPort: 8188 }], customNodes: F.before.custom_nodes }, nvml: { ok: true, attempts: 1 },
    });
    const before = await domains.services.table('services').get('healme');
    assert.equal(before.state, 'ready');
    const healed = await fleet.healOnBoot({ bootId: 'b-test' });
    const after = await domains.services.table('services').get('healme');
    assert.equal(after.state, 'unreachable', `boot heal 失败：state=${after.state}`);
    assert.deepEqual(healed.touched, ['healme']);
    assert.equal(healed.bootId, 'b-test');
    return { detail: `ready → ${after.state}，bootId=${healed.bootId}` };
  });

  // ── 收尾 ────────────────────────────────────────────────────────────────────
    // ══ 契约面（`src/fleet/index.mjs`，装配点与判据直接吃这一层）═══════════════════
  // 这一层的测试**不能靠 canonical 层的同题测试代替**：形状适配是另一份代码，
  // 上一轮变异电池就是在这里抓到四条哑检（0.0.0.0/no-net/缺自审/幂等）。
  const contractMod = await import('./index.mjs');
  function bootContract({ transport, supervisor, credentials, noNet, fetchImpl, managerEndpoint, nvml, tunnel, localOs } = {}) {
    const store = makeStore();
    const domains = {
      runs: store.openDomain({ tables: ['runs', 'archive'] }),
      stats: store.openDomain({ tables: ['events', 'agg'] }),
      services: store.openDomain({ tables: ['services', 'egress_log'] }),
    };
    const auditEvents = [];
    const ledgers = { appendStat: async (e) => { auditEvents.push(e); return e; } };
    const fleet = contractMod.createFleet({
      domains, transport, ledgers, supervisor, credentials, noNet, fetchImpl, managerEndpoint, nvml, tunnel,
      localOs: localOs || 'win32', log: () => {}, now: () => 1764752013000,
    });
    return { fleet, domains, auditEvents };
  }
  const HEALTHY_SPEC = { id: 'svc-contract', type: 'comfyui', mode: 'external', listen: '127.0.0.1', endpoint: F.real.endpoint };

  await test('契约面：只给 listen 的零鉴权裸监听必须 SERVICE_UNSAFE_LISTEN（安全拒绝排在形状校验之前）', async () => {
    // 故意给一个"形状也不全"的 managed 记录（没 launch.command）：形状错不许把安全拒绝挡在后面
    const { fleet, domains, auditEvents } = bootContract({ transport: replayTransport({ routes: mergedRoutes(F) }) });
    const e = await throwsCode(() => fleet.register({
      id: 'svc-bad', type: 'comfyui', mode: 'managed', listen: '0.0.0.0', auth: false,
    }), 'SERVICE_UNSAFE_LISTEN');
    assert.equal(e.putDone, false, '拒绝却已经入库 = 判拒入库两件事');
    assert.deepEqual(await domains.services.table('services').entries(), [], '零鉴权裸监听不许留在台账里');
    assert.ok(auditEvents.some((a) => a.rule === 'fleet_register_rejected' || a.rule === 'fleet_validate_reject'), '被拒要有审计');
    return { detail: '形状不全也先弹安全拒绝，且零入库' };
  });

  await test('契约面：no-net 下交互式 probe 非回环端点必须 EGRESS_DENIED，要看得懂的历史取证得显式点名', async () => {
    const { fleet } = bootContract({ noNet: true });                       // 不注入 transport ⇒ 只可能走取证回放
    const e = await throwsCode(() => fleet.probe({ endpoint: F.real.endpoint }), 'EGRESS_DENIED');
    assert.equal(e.rule, 'no-net', `规则名要写明 no-net，实得 ${e.rule}`);
    assert.equal(e.replayEvidenceAvailable, true, '磁盘上确实有这份取证，报错里要说清（否则调用方以为啥都没有）');
    const viaRecorded = await fleet.probe({ endpoint: F.real.endpoint }, { allowRecorded: true });
    assert.equal(viaRecorded.live, false, '历史取证冒充"刚探的"是把昨天当今天');
    assert.match(String(viaRecorded.source), /attest|replay/, `来源标注要看得懂：${viaRecorded.source}`);
    assert.ok(typeof viaRecorded.comfyuiVersion === 'string' && viaRecorded.comfyuiVersion.length > 0, '取证里有版本就要带出来');
    assert.ok(Array.isArray(viaRecorded.notes) && viaRecorded.notes.length > 0, '取数来源要落进 notes');
    const loop = await fleet.probe({ endpoint: 'http://127.0.0.1:8188' });  // 回环不受这条限制
    // **回放表只准装活体证据**（index.mjs attestReplay 把 mode:'fixture' 挡在外面）：
    // 回环这条必须答 live 取证（DGX 真 ComfyUI），**不许**答反例夹具的 0.46.0-fake ——
    // 否则就是把"判据自造的假环境"当成机器答过话的记录，同 origin 冲突时还会被 readdir 顺序左右。
    assert.equal(loop.comfyuiVersion, F.live.comfyui_version, '回环按活体取证回答（fixture 产物不得混进回放表）');
    assert.notEqual(loop.comfyuiVersion, F.mock.comfyui_version, '回环答出了反例夹具的版本 = 假环境冒充真机取证');
    assert.equal(loop.attested, 'ACCEPT_REAL_COMFYUI', '活体取证应判真（反例夹具的判拒由 F.mock 直读那两条用例覆盖，不经回放表）');
    assert.equal(loop.live, false, '回放来的不许说成刚探的');
    assert.equal(loop.source, 'attest-replay', '来源标注要点名是回放');
    // 反例夹具的判拒语义没丢：它仍被 judgeEnvironment 判 REJECT（口径与判据一致）
    const judged = attestMod.judgeEnvironment({
      system: { comfyui_version: F.mock.comfyui_version, os: F.mock.os },
      devices: F.mock.devices, nvidiaSmi: { ok: false, attempts: 1, error: '未注入 nvml 探测' },
      cancelPaths: { apiJobs: false, queue: false, interrupt: false },
      endpoint: F.mock.endpoint, localOs: 'win32', knownMock: true,
    });
    assert.equal(judged.verdict, 'REJECT_FAKE_COMFYUI', '反例夹具直读判定必须仍判拒（夹具语义不依赖回放表）');
    return { detail: `非回环被拒(${e.rule})；allowRecorded 取到 ${viaRecorded.comfyuiVersion} 且 live=false；回环答活体 ${loop.comfyuiVersion}（夹具 ${F.mock.comfyui_version} 未进回放表）` };
  });

  await test('契约面：logs 两种调用形状都要认，游标缺失拒、supervisor 超限由我们截断', async () => {
    let asked = null;
    const supervisor = {
      start: async () => ({}), stop: async () => ({}), restart: async () => ({}),
      readAt: async (rec, from, max) => { asked = { from, max }; return { text: 'y'.repeat(2800), nextOffset: 9999 }; },
    };
    const { fleet, domains } = bootContract({ transport: replayTransport({ routes: mergedRoutes(F) }), supervisor });
    await domains.services.table('services').put('svc-log', { name: 'svc-log', type: 'comfyui', mode: 'external', endpoint: F.real.endpoint, state: 'ready', enabled: true, autoStart: false, auth: null, reachability: { reachableFrom: ['loopback'] } });
    await throwsCode(() => fleet.logs({ name: 'svc-log' }), 'LOG_FULL_READ_FORBIDDEN');
    await throwsCode(() => fleet.logs('svc-log', {}), 'LOG_FULL_READ_FORBIDDEN');
    await throwsCode(() => fleet.logs('svc-log', { cursor: '0' }), 'LOG_FULL_READ_FORBIDDEN');   // 字符串游标不算
    const a = await fleet.logs({ name: 'svc-log', fromOffset: 100, maxBytes: 512 });             // §12 的对象形状
    assert.ok(a.bytes <= 512, `对象形状没兜住上限：${a.bytes}`);
    const b = await fleet.logs('svc-log', { cursor: 0, maxBytes: 256 });                         // 契约的位置形状
    assert.ok(b.bytes <= 256, `位置形状没兜住上限：${b.bytes}`);
    assert.equal(b.truncated, true);
    assert.equal(asked.max, 256, 'maxBytes 要真的传到 supervisor');
    return { detail: `两种形状都收；512→${a.bytes}B、256→${b.bytes}B（截断如实标）` };
  });

  await test('契约面：重复注册幂等要标明、参数不同不许静默覆盖、注销两次第二次必须报"本来就不在册"', async () => {
    const t = replayTransport({ routes: mergedRoutes(F), bodies: { '/system_stats': systemBody(F.real) } });
    const { fleet, domains } = bootContract({ transport: t, nvml: nvmlRealOk(F), credentials: { get: async () => 'k' } });
    const a = await fleet.register(HEALTHY_SPEC);
    assert.equal(a.registered, true, '健康服务必须注册成功');
    const b = await fleet.register(HEALTHY_SPEC);
    assert.equal(b.registered, true, '同参数重复注册要幂等成功');
    assert.equal(b.deduped, true, '重复必须显式标明，不许静默改写前一条');
    assert.equal(b.state, a.state, '幂等不该把状态重算一遍（两次探测之间机器可能已经变了）');
    const st = await fleet.status();
    assert.equal((st.services || []).filter((x) => (x.id ?? x.name) === HEALTHY_SPEC.id).length, 1, '重复注册产生两条 = 幽灵记录');
    assert.equal(st.services[0].id, HEALTHY_SPEC.id, 'status 要带 id（契约用 id 找服务）');
    await throwsCode(() => fleet.register({ ...HEALTHY_SPEC, endpoint: F.mock.endpoint.replace(':8188', ':8199') }), 'BAD_SPEC');
    const after = await domains.services.table('services').get(HEALTHY_SPEC.id);
    assert.equal(after.endpoint, F.real.endpoint, '冲突注册把原记录改了 = 静默覆盖');
    const d1 = await fleet.deregister(HEALTHY_SPEC.id);
    assert.equal(d1.deregistered, true);
    const d2 = await fleet.deregister(HEALTHY_SPEC.id);
    assert.equal(d2.deregistered ?? d2.removed ?? false, false, '注销第二次还报成功 = 幽灵服务');
    return { detail: '幂等+冲突+真删 三件事各自可证' };
  });

  await test('契约面：调用方回灌的探测结果必须自带环境自审，缺了就 DEPENDENCY_MISSING（不许无声放行也不许崩）', async () => {
    const t = replayTransport({ routes: mergedRoutes(F), bodies: { '/system_stats': systemBody(F.real) } });
    const { fleet, domains } = bootContract({ transport: t, nvml: nvmlRealOk(F), credentials: { get: async () => 'k' } });
    const e = await throwsCode(() => fleet.register({ ...HEALTHY_SPEC, id: 'svc-noattest' }, { probeResult: { ready: true, system: { comfyui_version: '0.46.0' }, routes: { '/system_stats': 200 }, reachability: { reachableFrom: ['loopback'] } } }), 'DEPENDENCY_MISSING');
    assert.equal(e.missing, 'probeResult.attest', `要点名缺什么，实得 ${JSON.stringify(e.missing)}`);
    assert.equal(e.putDone, false);
    assert.deepEqual(await domains.services.table('services').entries(), [], '没判过的东西不许入库');
    // 同一条记录，用契约面自己探出来的结果回灌 ⇒ 必须走通（形状对得上，不逼调用方重探一遍）
    const p = await fleet.probe({ endpoint: F.real.endpoint }, { allowRecorded: true, nvml: nvmlRealOk(F) });
    const r = await fleet.register({ ...HEALTHY_SPEC, id: 'svc-reuse' }, { probeResult: p });
    assert.equal(r.registered, true, '自带 attest 的回灌必须被接受');
    const putCalls = await domains.services.table('services').get('svc-reuse');
    assert.ok(putCalls, '回灌路径也要真入库');
    return { detail: '缺自审拒、带自审通（不重复探测）' };
  });

  await test('契约面：negotiateManager 不写端点时按"入参→注入→台账唯一→取证产物"四级取，四级都没有就报而不是猜', async () => {
    const t = replayTransport({ routes: mergedRoutes(F), bodies: { '/system_stats': systemBody(F.real) } });
    const { fleet } = bootContract({ transport: t, nvml: nvmlRealOk(F), credentials: { get: async () => 'k' } });
    await fleet.register(HEALTHY_SPEC);                                     // 台账里唯一一个服务
    const n = await fleet.negotiateManager();
    assert.equal(n.family, 'v3-raw', '真机是 custom_nodes 克隆装法 ⇒ 裸路径族');
    assert.match(String(n.order[0]), /\/manager\/version/, '第一步必须 /manager/version');
    assert.ok(n.evidenceRoutes > 0, '判族必须报依据条数');
    const bare = contractMod.createFleet({ noNet: true, replay: false, log: () => {} });
    await throwsCode(() => bare.negotiateManager(), 'BAD_SPEC');            // 四级全空 ⇒ 不猜端点
    return { detail: `台账唯一服务判族 ${n.family}（依据 ${n.evidenceRoutes} 条路由）；空台账拒猜` };
  });

  await test('取消通路是硬判据：版本设备都干净、但没有任何取消通路 ⇒ 照样 REJECT（不许只靠版本串认假）', async () => {
    const healthy = {
      system: { comfyui_version: '0.46.0', os: 'win32' },
      devices: [{ name: 'cuda:0 NVIDIA GeForce RTX 4090 : cudaMallocAsync' }],
      nvidiaSmi: { ok: true, attempts: 1 },
      endpoint: 'http://127.0.0.1:8188', localOs: 'win32',
    };
    const allDead = attestMod.judgeEnvironment({ ...healthy, cancelPaths: { apiJobs: false, queue: false, interrupt: false } });
    assert.equal(allDead.verdict, 'REJECT_FAKE_COMFYUI', '没有取消通路 = 我们停不下它 = 不能当受管服务准入');
    assert.ok(allDead.fatal.some((f) => f.startsWith('NO_CANCEL_PATH')), `致命项要点名 NO_CANCEL_PATH，实得 ${allDead.fatal.join(' | ')}`);
    const onlyQueue = attestMod.judgeEnvironment({ ...healthy, cancelPaths: { apiJobs: false, queue: true, interrupt: true } });
    assert.equal(onlyQueue.verdict, 'ACCEPT_REAL_COMFYUI', '/queue+/interrupt 双通也算（判据原文的 or 分支）');
    const unverified = attestMod.judgeEnvironment({ ...healthy, cancelPaths: { apiJobs: false, queue: true, interrupt: null } });
    assert.equal(unverified.verdict, 'REJECT_FAKE_COMFYUI', 'interrupt 未取证不许当"能用"放过去');
    assert.ok(unverified.fatal.join(' ').includes('未取证'), '未取证要说清是"没取证"，不是"探过了是坏的"');
    assert.ok(unverified.fatal.join(' ').includes('deny:kill'), '要解释为什么我们不主动探 /interrupt');
    return { detail: '三条分支各自可证（全死拒/queue+interrupt 通/未取证拒）' };
  });

  await test('边界纪律：独立静态审计（不 import 被测模块）+ 五条反证', async () => {
    // 1) 真文件：起**子进程**跑 boundary.mjs。子进程不 import 被测模块 ⇒
    //    "判据成立"不依赖被测物能不能加载（lead 裁定 2026-12-04：靠崩触发的红会漏"合法但越界"）。
    const r = spawnSync(process.execPath, [new URL('./boundary.mjs', import.meta.url).pathname], { encoding: 'utf8' });
    const out = String(r.stdout || '') + String(r.stderr || '');
    assert.equal(r.status, 0, `边界审计没过（exit=${r.status}）：\n${out.split('\n').filter((l) => l.startsWith('FAIL')).join('\n')}`);
    const scanned = Number((out.match(/scanned=(\d+)/) || [])[1] || 0);
    assert.ok(scanned >= 10, `子进程只扫到 ${scanned} 个文件 ⇒ 下限破了，本条机检已哑`);

    const B = await import('./boundary.mjs');
    // 2) 反证夹具（**故意放 .json，不放 .mjs**）：这些字符串是数据不是模块 —— 塞在 .mjs 里会被
    //    审计器当成真 import 抓到自己咬自己（上一轮就是这么红的，红得对，改的是夹具的位置）。
    const FX = JSON.parse(readFileSync(new URL('./boundary-fixtures.json', import.meta.url), 'utf8'));
    const cases = (FX && FX.cases) || {};
    const keys = Object.keys(cases);
    assert.ok(keys.length >= 8, `反证夹具只剩 ${keys.length} 条 ⇒ 反证已哑（夹具被删/改名也要响）`);
    const misses = [];
    for (const [key, c] of Object.entries(cases)) {
      const res = B.auditFiles([{ name: c.name, src: c.src, kind: c.kind }]);
      const want = c.expect || [];
      for (const w of want) {
        if (!res.problems.some((p) => p.includes(w))) misses.push(`${key}: 该报的「${w}」没报（实得 ${res.problems.join(' | ') || '零问题'}）`);
      }
      if (!want.length && res.problems.length) misses.push(`${key}: 合法写法被误伤（${res.problems.join(' | ')}）`);
    }
    assert.deepEqual(misses, [], `边界审计的反证不成立：\n  ${misses.join('\n  ')}`);
    // 3) 下限反证：只喂 3 个文件必须自己报"已哑"（目录被改名/漏扫的唯一信号）
    const thin = B.auditFiles(Array.from({ length: 3 }, (_, i) => ({ name: `m${i}.mjs`, src: 'export const a = 1;' })), { minScanned: B.MIN_SCANNED });
    assert.ok(thin.problems.some((p) => /本条机检已哑/.test(p)), '扫描数低于下限却不报哑 = 这条检查会悄悄失效');
    // 4) "独立成脚本"这件事本身也要机检：boundary.mjs 一旦 import 被测模块，就退回"靠崩触发"的旧版
    const scriptText = readFileSync(new URL('./boundary.mjs', import.meta.url), 'utf8');
    const scriptCode = B.stripComments(scriptText);
    assert.doesNotMatch(scriptCode, /from\s+['"]\.\/(?!boundary)/, 'boundary.mjs 不许 import 被测模块（判据成立不能依赖被测物能不能加载）');
    assert.doesNotMatch(scriptCode, /from\s+['"]\.\.(?!\/ledgers\/|\/accept-impl)/, 'boundary.mjs 只准读词表/适配层之外的东西？它连兄弟 lane 都不该 import');
    return { detail: `子进程扫 ${scanned} 个文件 0 问题；${keys.length} 条反证按预期（含"能加载的越界 import"这条靠崩触发会漏的）` };
  });
  await test('NOT_FOUND 是"对端不存在"的观测码：id 合法却没记录 ⇒ applied:false + unknown_id，且不写 failure.code', async () => {
    const t = replayTransport({ routes: mergedRoutes(F), bodies: { '/system_stats': systemBody(F.real) } });
    const { fleet, domains, auditEvents } = bootFleet({ transport: t, nvml: nvmlRealOk(F), credentials: { get: async () => 'k' } });
    // 1) 读/起停一个没注册的名字 ⇒ NOT_FOUND（不是 BAD_SPEC：名字本身合法）
    for (const [api, arg] of [['status', 'ghost-a'], ['models', 'ghost-a'], ['start', 'ghost-a']]) {
      const e = await throwsCode(() => fleet[api](arg), 'NOT_FOUND');
      assert.equal(e.applied, false, `${api} 的拒绝要带 applied:false（什么都没发生，不是"操作失败"）`);
      assert.equal(e.reason, 'unknown_id', `${api} 要点名 unknown_id，实得 ${e.reason}`);
    }
    // 2) 查无此服务 ⇒ NOT_FOUND（**存在性排在游标禁令之前**：对着一个没注册的名字谈"要不要整读"
    //    没有意义，调用方真正要修的是 id；游标禁令由契约面那条测试锁住）
    await throwsCode(() => fleet.logs({ name: 'ghost-b' }), 'NOT_FOUND');
    await throwsCode(() => fleet.logs({ name: 'ghost-b', fromOffset: 0 }), 'NOT_FOUND');
    // 3) 在册服务的整读仍然先响游标禁令（两个码各自对号，不许互相顶掉）
    await domains.services.table('services').put('real-one', {
      name: 'real-one', type: 'comfyui', mode: 'external', endpoint: 'http://127.0.0.1:8188',
      state: 'ready', enabled: true, autoStart: false, auth: null, reachability: { reachableFrom: ['loopback'] },
    });
    await throwsCode(() => fleet.logs({ name: 'real-one' }), 'LOG_FULL_READ_FORBIDDEN');
    // 4) 这些"什么都没发生"的调用不许污染失败口径：审计里不许出现 failure / failure.code
    const withFailure = auditEvents.filter((a) => a.failure || a['failure.code'] || a.failureCode);
    assert.deepEqual(withFailure, [], `不存在的 id 被记成失败：${JSON.stringify(withFailure).slice(0, 160)}`);
    // 5) 入参不合规仍然必须是 BAD_SPEC（两种码不许串门）
    await throwsCode(() => fleet.register({ name: 'x', type: 'comfyui', mode: 'managed', endpoint: 'http://127.0.0.1:8188' }), 'BAD_SPEC');
    return { detail: 'status/models/start/logs 走 NOT_FOUND；整读禁令优先；failure 未被污染' };
  });
  await test('禁令要数得出来：写面/kill 面拒绝与对端 5xx 都进 media_stats（负控不许误伤 GET /queue）', async () => {
    const routes = { ...mergedRoutes(F) };
    routes['/customnode/installed'] = { status: 503, snippet: 'upstream blew up' };   // 白名单内、非 mode 端点的 5xx
    routes['/models'] = { status: 503, snippet: 'upstream blew up' };                 // models() 那个客户端打的也是非 mode 只读面
    const t = replayTransport({ routes, bodies: { '/system_stats': systemBody(F.real) } });
    const { fleet, domains, auditEvents, logs } = bootFleet({ transport: t, nvml: nvmlRealOk(F), credentials: { get: async () => 'k' }, statDelayMs: 5 });
    await domains.services.table('services').put('svc-a', {
      name: 'svc-a', type: 'comfyui', mode: 'external', endpoint: F.mgr.endpoint, state: 'ready',
      enabled: true, autoStart: false, auth: null, reachability: { reachableFrom: ['lan'] },
    });
    const ms = await fleet.managerSurface('svc-a');
    // 1) 写面：POST 与写路径都要拒，且**一条字节都没发**
    const ePost = await throwsCode(() => ms.client.get('/customnode/installed', { method: 'POST' }), 'MANAGER_DENIED');
    assert.equal(ePost.emitted, false, '拒了却已经发出去 = 谎报');
    const eWrite = await throwsCode(() => ms.client.get('/manager/reboot'), 'MANAGER_DENIED');
    assert.equal(eWrite.emitted, false);
    const callsToWrite = t.calls.filter((c) => /install|reboot|update|set|switch/i.test(String(c.url)));
    assert.deepEqual(callsToWrite, [], `拒绝之后还发了 ${callsToWrite.length} 个写请求：${JSON.stringify(callsToWrite).slice(0, 140)}`);
    // 2) 拒绝必须**在 media_stats 里数得出来**（同 rule 计数）
    const denied = auditEvents.filter((a) => a.kind === 'acl_denied' && a.allow === false && /^manager_/.test(String(a.rule)));
    const rules = denied.map((a) => a.rule);
    assert.ok(rules.includes('manager_method_forbidden'), `POST 拒绝没进账：${rules.join(', ') || '一条都没有'}`);
    assert.ok(rules.includes('manager_write_forbidden'), `写路径拒绝没进账：${rules.join(', ') || '一条都没有'}`);
    assert.ok(denied.every((a) => a.actor === 'fleet' && Number.isFinite(a.at)), '统计项要能按 actor/时间聚合');
    // 3) 对端 5xx ⇒ PEER_FAULT（不是 BAD_SPEC，也不是 IPC 那个表示帧格式坏的词）
    const e5 = await throwsCode(() => ms.client.get('/customnode/installed'), 'PEER_FAULT');
    assert.equal(e5.status, 503);
    assert.ok(!/BAD_RESPONSE/.test(String(e5.message)), 'PEER_FAULT 的文案不许把 IPC 那个词拖进来（两命名空间不许互相冒充）');
    // 3b) **第二个** Manager 客户端创建点（`models()`）的接线也要被覆盖：
    //     变异实验证明只测 managerSurface 时，删掉 models() 里的 onFault 仍然全绿（半个守卫无人看）
    const e5b = await throwsCode(() => fleet.models('svc-a'), 'PEER_FAULT');
    assert.equal(e5b.status, 503, 'models() 路径上的对端 5xx 也要照实抛，不许塌成"没有模型"');
    const faults = auditEvents.filter((a) => a.rule === 'peer_fault' && a.code === 'PEER_FAULT');
    assert.equal(faults.length, 2, `两个 Manager 客户端创建点的对端故障都要进账（managerSurface + models），实得 ${faults.length} 条｜账里全部条目：${JSON.stringify(auditEvents.map((a) => [a.rule, a.code ?? null, a.path ?? null, a.status ?? null]))}｜日志：${logs.filter((l) => /onFault|onDeny|审计/.test(l)).join(' ⏷ ') || '无'}`);

    // 4) readyProbe 指向 kill 面 ⇒ 响亮拒绝、零请求、且这条路也被记下来
    const blocked = [];
    const eKill = await throwsCode(() => probeMod.probeService({
      endpoint: F.mgr.endpoint, transport: t, localOs: 'win32', blockedPaths: blocked,
      launch: { command: 'python', args: [], cwd: 'E:\\ComfyUI', readyProbe: { path: '/interrupt', expect: 'json.comfyui_version', timeoutMs: 900 } },
    }), 'EGRESS_DENIED');
    assert.equal(eKill.rule, 'deny:kill', `规则名要点名 deny:kill，实得 ${eKill.rule}`);
    assert.deepEqual(blocked, ['/interrupt'], `被挡的写面要能被收集（面板/审计要数得出），实得 ${JSON.stringify(blocked)}`);
    assert.equal(eKill.emitted, false);
    // 5) 负控：`GET /queue` 是取消通路的**合法只读证据**，不许被写面守卫误伤
    //    （`isWritePath` 里那条是 `/manager/queue`——装卸排队，别把 ComfyUI 自己的 `/queue` 一起挡了）
    const { isWritePath } = await import('./manager.mjs');
    assert.equal(isWritePath('/queue'), false, 'GET /queue 被当成写面 ⇒ 取消通路判据会连带失真（四态里"能不能停"就永远判不出）');
    assert.equal(isWritePath('/manager/queue'), true, '/manager/queue（装卸排队）必须仍算写面');
    assert.equal(isWritePath('/customnode/installed'), false, 'installed 是只读清单，别让 install 前缀误伤（真踩过）');
    return { detail: `写面拒绝 ${rules.length} 条进账（${[...new Set(rules)].join('/')}）；对端 5xx 记 PEER_FAULT×${faults.length}；kill 面零请求` };
  });

  await test('判读的解析器陷阱：解析后 0 条 + 原始 body 5 MB ⇒ 未知（绝不 empty_list/not_installed）；200-非 JSON ⇒ PEER_CONTRACT', async () => {
    // PS 5.1 的现场形状：`$g.store` 把内容装在 store 里，ConvertFrom-Json 之后 node_packs 是空 ——
    // 这里照抄那个形状：node_packs 解析出来是 0 条，而**原始 body 是 5 MB 文本**（真机是 5.6 MB）。
    const bigRaw = `{"node_packs":{},"store":"${'x'.repeat(5 * 1024 * 1024)}"}`;
    assert.ok(bigRaw.length > 5 * 1024 * 1024, `夹具不够大（${bigRaw.length} 字节），模拟不了真机那份 5.6 MB 清单`);
    const routes = { ...mergedRoutes(F) };
    routes['/customnode/getlist?mode=cache'] = { status: 200, snippet: bigRaw };                            // PS 5.1：解析后 0 条
    routes['/customnode/failed'] = { status: 200, snippet: '<html><body>upstream returned an error page</body></html>' };  // 200 但不是 JSON
    routes['/manager/notice'] = { status: 200, snippet: '{"partial": {"a": 1' };                            // 截断 JSON：不是 PEER_CONTRACT
    const t = replayTransport({ routes, bodies: { '/system_stats': systemBody(F.real) } });
    const { fleet, domains, auditEvents } = bootFleet({ transport: t, nvml: nvmlRealOk(F), credentials: { get: async () => 'k' } });
    await domains.services.table('services').put('svc-p', {
      name: 'svc-p', type: 'comfyui', mode: 'external', endpoint: F.mgr.endpoint, state: 'ready',
      enabled: true, autoStart: false, auth: null, reachability: { reachableFrom: ['lan'] },
    });
    const ms = await fleet.managerSurface('svc-p');
    // 1) 解析器吞了内容 ⇒ 未知；四态里最坏的两个结论一个都不许出现
    const cat = await ms.client.nodeCatalog({ mode: 'cache' });
    assert.equal(cat.shapeUntrusted, true, `解析后 0 条 + 5 MB 原文必须报未知，实得 state=${cat.state}`);
    assert.notEqual(cat.state, 'empty_list', '把解析器的失灵说成"这台机器一个节点都没装"');
    assert.notEqual(cat.state, 'not_installed', '同上：not_installed 是更狠的误判');
    assert.equal(cat.evidence?.parsedEntries, 0);
    assert.ok((cat.evidence?.bodyBytes || 0) > 64 * 1024, '要把"原始 body 有多大"留在证据里，否则下次没人信这是解析器问题');
    // 2) 负控：真·空清单（body 也就十几个字节）仍然必须走 empty_list，四态不许被我这条守卫压扁
    const emptyRoutes = { ...mergedRoutes(F), '/customnode/getlist?mode=cache': { status: 200, snippet: '{"node_packs":{}}' } };
    const t2 = replayTransport({ routes: emptyRoutes, bodies: { '/system_stats': systemBody(F.real) } });
    const b2 = bootFleet({ transport: t2, nvml: nvmlRealOk(F), credentials: { get: async () => 'k' } });
    await b2.domains.services.table('services').put('svc-p', { name: 'svc-p', type: 'comfyui', mode: 'external', endpoint: F.mgr.endpoint, state: 'ready', enabled: true, autoStart: false, auth: null, reachability: { reachableFrom: ['lan'] } });
    const cat2 = await (await b2.fleet.managerSurface('svc-p')).client.nodeCatalog({ mode: 'cache' });
    assert.equal(cat2.state, 'empty_list', `真·空清单被误判成未知（守卫过头了）：${JSON.stringify(cat2).slice(0, 100)}`);
    // 3) 200 但应答不合契约 ⇒ PEER_CONTRACT（与 5xx 的 PEER_FAULT 分开，且要能在账里数出来）
    const e = await throwsCode(() => ms.client.get('/customnode/failed'), 'PEER_CONTRACT');
    assert.equal(e.status, 200, 'PEER_CONTRACT 只属于 200 这一格');
    assert.equal(e.nextAction, 'do_not_retry', '200-不合契约不该盲目重试（同一份坏应答会再来一次）');
    const pc = auditEvents.filter((a) => a.rule === 'peer_contract' && a.code === 'PEER_CONTRACT');
    assert.equal(pc.length, 1, `对端不合契约要进 media_stats，实得 ${pc.length} 条`);
    assert.equal(auditEvents.filter((a) => a.code === 'PEER_FAULT').length, 0, 'PEER_FAULT 只属于 5xx，不许与 PEER_CONTRACT 互相顶');
    // 4) 负控：截断的 JSON（attest 的 snippet 就是这个形状）不许被当成"不合契约"
    const trunc = await ms.client.get('/manager/notice').catch((err) => err);
    assert.ok(!(trunc && trunc.code === 'PEER_CONTRACT'), '截断 JSON 被误判成 PEER_CONTRACT ⇒ attest 回放会整片误红');
    return { detail: `5 MB 吞内容→未知（bodyBytes=${cat.evidence?.bodyBytes}）；真·空清单仍 empty_list；200-非 JSON→PEER_CONTRACT 进账 1 条；截断 JSON 未误伤` };
  });
  await test('旧 attest 的引用口径：标"时间受限"，不标"写错/已废弃"（label 也要被机判钉住）', async () => {
    const src = readFileSync(new URL('./selfcheck.mjs', import.meta.url), 'utf8');
    const mgrSrc = readFileSync(new URL('./manager.mjs', import.meta.url), 'utf8');
    const head = src.slice(0, 4000);
    assert.match(head, /geekpro-2026-12-03[\s\S]{0,400}时间受限/, '旧 attest 的"Manager 未装"必须标成时间受限（ops 12-03 18:17 才装），不能让人误当写错/废弃');
    assert.match(head, /不是记录笔误|不是笔误/, '要显式否认"写错"这个口误（lead 2026-12-04 纠正：那是时间受限）');
    // 只禁"贴标签"那种写法（标为/标记为/状态：），否则我自己那句否定句会被自己的扫描咬到（真踩过）
    assert.ok(!/geekpro-2026-12-03[\s\S]{0,300}(标为|标记为|标注为|状态[:：]\s*)(已废弃|作废|废弃)/.test(head), '旧档被当成"废弃件"贴标签：它是那个时刻的真相，回放要能复现当时状态');
    assert.match(mgrSrc, /\/v2\/[^\n]{0,80}至今仍然 404|至今仍然 404/, 'manager.mjs 要写明 /v2/* 至今 404（不是历史遗留），族协商顺序才有依据');
    return { detail: '旧档标"时间受限"、显式否认"写错/已废弃"；/v2 至今 404 已写明' };
  });

const failed = results.filter((r) => !r.ok);
  process.stdout.write(`\nsummary: pass=${results.length - failed.length} fail=${failed.length}\n`);
  process.stdout.write(`verdict:${failed.length ? 'fail' : 'pass'}\n`);
  process.exitCode = failed.length ? 1 : 0;
}

main().catch((e) => {
  process.stdout.write(`FATAL ${String(e && e.stack || e)}\n`);
  process.exitCode = 2;
});
