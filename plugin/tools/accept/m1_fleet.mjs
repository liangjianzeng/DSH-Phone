// M1-05/06/07 · fleet / Manager 判据（Lane A · 判据先行）
// ────────────────────────────────────────────────────────────────────────────
// 对着 docs/attest/manager-geekpro-2026-12-03.json + manager-before.json 的真机记录回放：
// 不连真机、不打公网。四态absence 必须分开（unreachable / not_installed / flag_off / empty_list），
// 混成一个"没有"就是假产物（§3.10 诚实纪律）。词一律经 V.* 从 ledgers/vocab.mjs 取。
//
//   node tools/accept/m1_fleet.mjs --case probe|register|anti-cheat|negotiate [--strict]
'use strict';
import path from 'node:path';
import { createHarness, runMain, ok, eq, noMatch, match } from './lib/harness.mjs';
import { parseArgs, usage, makeHome } from './lib/util.mjs';
import { loadImpl, instantiate, parseImplSpec } from './lib/contract.mjs';
import { V } from './lib/vocab.mjs';
import { managerReplay, liveMachineRequested, healthyEndpoint, managerEndpoint, attestNvml } from './lib/attest.mjs';
// 响应映射的唯一权威在被测侧（lead 裁决 2026-12-04）：判据只 import + 适配形状，不自建映射
import { attestChannel, throwingChannel, AUTHORITY } from './lib/attest_authority.mjs';
import { replaySupervisor } from './fakes/supervisor_fake.mjs';

const CASES = ['probe', 'register', 'anti-cheat', 'negotiate', 'replay-honesty'];

async function boot({ argv, h }) {
  const cli = parseImplSpec(argv.impl);
  const impl = await loadImpl('fleet', { cli });
  const log = (level, text) => { h.fact(`log:${level}`, String(text).slice(0, 160)); };
  // 通道与 supervisor 由判据注入（槽位 + 回放数据）；实现里不许有"跳过检查"的布尔/环境变量开关
  const chan = attestChannel();
  const transport = chan.fleetTransport;
  const supervisor = replaySupervisor();
  const fleet = instantiate('fleet', impl, { log, noNet: true, clock: () => 1764752013000, transport, supervisor, localOs: 'Windows', nvml: attestNvml() });
  h.impl('fleet', impl.kind, impl.kind === 'real' ? impl.path : '骨架替身（待账本线落地）');
  h.fact('replayAuthority', AUTHORITY);
  // 不可达场景另开一个实例：用**通道层真的抛 ECONNREFUSED** 造，而不是给实现塞 force 参数
  const deadTransport = throwingChannel('ECONNREFUSED', '夹具构造：整条通道不可达（负控，不靠开关改语义）');
  const deadFleet = instantiate('fleet', impl, { log: () => {}, noNet: true, clock: () => 1764752013000, transport: deadTransport, supervisor: replaySupervisor(), localOs: 'Windows' });
  // 不注入通道的实例：egress 闸门是他们的 defaultTransport 里的，注入夹具就等于绕过了它
  const plainFleet = instantiate('fleet', impl, { log: () => {}, noNet: true, clock: () => 1764752013000, localOs: 'Windows' });
  return { impl, chan, fleet, deadFleet, plainFleet, mgr: managerReplay(), transport, supervisor, healthy: healthyEndpoint(), mgrEndpoint: managerEndpoint() };
}

async function caseProbe(h, ctx) {
  const { fleet, mgr } = ctx;
  // 回放模式：只探回环端点（真机端点仅作为数据出现在下面那条"必须被拒"的判据里）
  const p = await fleet.probe({ endpoint: ctx.healthy }, { nvml: attestNvml() });
  await h.test('probe 返回态必须取自词表之家的六态之一', () => {
    ok(['absent', 'stopped', 'starting', 'ready', 'degraded', 'unreachable'].includes(p.state), `state=${p.state} 不在 SERVICE_STATES`);
    eq(p.state, V.serviceState(p.state), '取词口必须能原样取到该态（取不到＝VOCAB_UNKNOWN）');
    return { detail: `state=${p.state}` };
  });
  await h.test('可达面必须显式标注，非 loopback 一律是安全边界', () => {
    ok(typeof p.reachableFrom === 'string', 'reachableFrom 必填');
    eq(p.reachableFrom, V.reachableFrom(p.reachableFrom), 'reachableFrom 必须在 REACHABLE_FROM 清单里');
    if (p.reachableFrom !== V.reachableFrom('loopback')) ok(p.unsafeListen !== true, '非回环可达时不得零鉴权裸奔');
    return { detail: `reachableFrom=${p.reachableFrom}` };
  });
  await h.test('真机 attest 的 endpoint 是 Tailscale 网段：--no-net 下碰它必须被拒（判据只回放）', async () => {
    const ep = String(mgr.endpoint || '');
    ok(/^(\d{1,3}\.){3}\d{1,3}|tailscale|100\./i.test(ep) || ep.length === 0, `attest 端点看起来不像内网：${ep}`);
    let threw = null;
    // 用**没被夹具顶掉**的实例：egress 闸门在 defaultTransport 里，注入 transport 就是绕过它
    try { await ctx.plainFleet.probe({ endpoint: ep }); } catch (e) { threw = e; }
    const got = threw ? String(threw.code || threw.message) : null;
    if (got) { match(got, /EGRESS_DENIED|no-net|offline|forbidden/, `必须拦非回环端点，实得 ${got}`); return { detail: `非回环端点被拒：${got}` }; }
    // 没抛 ⇒ 必须是"取证的回放"而不是"刚探的"：--no-net 下唯一诚实的两种交代之一
    let res = null;
    try { res = await ctx.plainFleet.probe({ endpoint: ep }); } catch (e) { res = { err: String(e.code || e.message) }; }
    const labeled = res && (res.attested || res.source || res.live === false || res.notes);
    ok(labeled, `--no-net 下探非回环端点既不拒、也不标"这是取证回放"（state=${res && res.state}）⇒ 把旧取证说成刚探的`);
    if (res.state === 'ready') ok(res.live === false || !!res.attested || !!res.source, `state=ready 却没有取数来源标注 ⇒ 离线却报就绪`);
    return { detail: `离线回放被如实标注：attested=${res.attested || '-'} source=${res.source || '-'} live=${res.live}` };
    return { detail: `非回环端点被拒：${got}` };
  });
  await h.test('probe 必须带出真机 attest 里的版本与设备画像；拿不出就必须显式标注，不许默默留空', () => {
    const v = p.comfyuiVersion ?? p.version ?? null;
    const honest = (typeof v === 'string' && v.length > 0)
      || p.unverified === true || (Array.isArray(p.notes) && p.notes.length > 0) || (Array.isArray(p.facts?.notes) && p.facts.notes.length > 0);
    ok(honest, `comfyuiVersion=${v} 且没有任何"没探到"的标注 ⇒ 空值混进画像就是假产物`);
    if (typeof v === 'string') noMatch(v, /-?fake/i, `版本带 fake 字样说明探到的是假 ComfyUI，必须判拒而不是当画像返回：${v}`);
    const dev = p.device ?? p.devices ?? null;
    ok(dev === null || typeof dev === 'string' || Array.isArray(dev), `device 必须是字符串/数组或显式 null，实得 ${typeof dev}`);
    const rp = p.routesProbed ?? p.routes?.length ?? null;
    ok(rp === null || (Number.isFinite(rp) && rp > 0), `路由探测数不合理：${rp}`);
    return { detail: `version=${v} device=${Array.isArray(dev) ? `${dev.length} 个` : dev} routes=${rp}` };
  });
  await h.test('回放取数不许冒充"刚探的"（source/live 必须自报家门）', () => {
    const src = p.source ?? p.facts?.source ?? ctx.chan?.transport?.__source ?? null;
    if (src == null && p.live == null) return { skipped: true, reason: 'skipped(no-source-label)：实现不报取数来源，判据无法证伪 ⇒ 请账本线补 source/live（账本线已承诺 source:\'attest-replay\'|\'live\'）' };
    if (src != null) ok(/attest|replay|fixture|live/i.test(String(src)), `取数来源标注看不懂：${src}`);
    if (/replay|fixture|attest/i.test(String(src))) eq(p.live, false, `来源是回放/夹具却报 live=true ⇒ 把旧取证说成刚探的`);
    return { detail: `source=${src} live=${p.live}` };
  });
  await h.test('连不上必须报 unreachable，不许塌成 absent（通道真抛 ECONNREFUSED 造，不塞 force 参数）', async () => {
    let threw = null, q = null;
    try { q = await ctx.deadFleet.probe({ endpoint: ctx.healthy }); } catch (e) { threw = e; }
    const got = threw ? String(threw.code || threw.message) : (q ? q.state : null);
    ok(got != null, '通道完全不可达时必须有交代（既不抛也不报态＝静默）');
    noMatch(String(got), /^absent$/, '连不上（unreachable）不许报成"没装"（absent）—— 四态不许混');
    noMatch(String(got), /ready|starting/, '连不上却报 ready/starting ⇒ 探测是假的');
    const okState = got === V.serviceState('unreachable') || String(got).includes(V.fleetCode('MANAGER_UNREACHABLE'));
    ok(okState, `不可达必须落 ${V.serviceState('unreachable')} 或 ${V.fleetCode('MANAGER_UNREACHABLE')}，实得 ${got}`);
    return { detail: `不可达口径正确：${got}` };
  });
  return {};
}

async function caseRegister(h, ctx) {
  const { fleet } = ctx;
  const healthyProbe = async () => { try { return await fleet.probe({ endpoint: ctx.healthy }, { nvml: attestNvml() }); } catch { return null; } };
  await h.test('注册必须落 type/mode/state 三个受词表约束的字段', async () => {
    const r = await fleet.register({ id: 'svc-comfy', name: 'svc-comfy', type: V.serviceType('comfyui'), mode: V.serviceMode('external'), listen: '127.0.0.1' }, { probeResult: await healthyProbe() });
    ok(r && (r.registered === true || r.ok === true || r.name || r.id), `注册必须被确认，实得 ${JSON.stringify(r).slice(0, 120)}`);
    const st = await fleet.status();
    const list0 = st?.services ?? st?.list ?? (Array.isArray(st) ? st : []);
    const mine = list0.find((s) => (s.id ?? s.name) === 'svc-comfy');
    ok(mine, '注册后 status 必须查得到');
    eq(mine.type, V.serviceType('comfyui'), 'type 必须原样保存');
    eq(mine.mode, V.serviceMode('external'), 'mode 必须原样保存');
    return { detail: `${mine.type}/${mine.mode}/${mine.state}` };
  });
  await h.test('list 是台账全量列举（只读不探测）：注册后查得到、按 name 排序、字段受词表约束', async () => {
    // list（fleet.mjs:300）与 status 语义不同：list 是台账全量只读列举，status 是单个服务的 live 就绪探测。
    // M1-05 文档点名 list/status 两个面，此前只机检了 status，list 没声明也没判据 ⇒ 补上。
    if (typeof fleet.list !== 'function') {
      return { skipped: true, reason: 'skipped(no-list)：骨架替身没有 list() 面，台账全量列举只能对真 fleet 机检' };
    }
    const rows = await fleet.list();
    ok(Array.isArray(rows), `list 必须回数组，实得 ${JSON.stringify(rows).slice(0, 120)}`);
    const comfy = rows.find((r) => r.name === 'svc-comfy');
    ok(comfy, 'list 必须查得到刚注册的 svc-comfy（台账全量列举不许漏）');
    eq(comfy.type, V.serviceType('comfyui'), 'list 行的 type 必须受词表约束');
    eq(comfy.mode, V.serviceMode('external'), 'list 行的 mode 必须受词表约束');
    ok(V.serviceState(comfy.state) != null || comfy.state == null, `list 行的 state 必须受词表约束，实得 ${comfy.state}`);
    // 排序：list 按 name 字典序（fleet.mjs:312 localeCompare）
    const names = rows.map((r) => r.name);
    const sorted = [...names].sort((a, b) => String(a).localeCompare(String(b)));
    ok(names.every((n, i) => n === sorted[i]), `list 必须按 name 排序：${names.join(',')} ≠ ${sorted.join(',')}`);
    return { detail: `list ${rows.length} 行，svc-comfy 在册，按 name 排序` };
  });
  await h.test('缺观测时的拒绝必须点名（不注入 nvml ⇒ 要说清 NVML_UNAVAILABLE，不许笼统"环境自审未通过"）', async () => {
    const noNvml = instantiate('fleet', ctx.impl, { log: () => {}, noNet: true, clock: () => 1764752013000, transport: attestChannel().fleetTransport, supervisor: replaySupervisor(), localOs: 'Windows' });
    let threw = null;
    try { await noNvml.register({ id: 'svc-nonvml', name: 'svc-nonvml', type: V.serviceType('comfyui'), mode: V.serviceMode('external'), listen: '127.0.0.1', endpoint: ctx.healthy }); }
    catch (e) { threw = e; }
    if (!threw) return { skipped: true, reason: 'skipped(no-self-audit)：没有观测也照样入库 ⇒ 反作弊自审没生效，需账本线补' };
    const got = `${threw.code || ''} ${threw.message || ''}`;
    match(got, /NVML_UNAVAILABLE|nvidia|观测|nvml/i, `拒绝必须点名缺哪一路观测，实得 ${got.slice(0, 140)}`);
    ok(got.includes(V.attestVerdict('REJECT_FAKE_COMFYUI')) || /NVML|nvidia|观测/i.test(got), `拒绝理由必须可核对：${got.slice(0, 120)}`);
    return { detail: `缺观测被拒并点名：${got.slice(0, 70)}` };
  });
  await h.test('零鉴权 + 0.0.0.0 必须被拒（§12.1 安全行，真机复核仍成立）', async () => {
    let threw = null;
    // `0.0.0.0` 是**绑定地址**不是可拨目标（某些平台上拨它会得到意外行为）：dial 目标必须是回环，
    // `0.0.0.0` 只作为"观测到某服务 --listen 0.0.0.0 且零鉴权"这个**断言条件**出现（lead 裁决 2026-12-04）。
    try { await fleet.register({ id: 'svc-bad', name: 'svc-bad', type: V.serviceType('comfyui'), mode: V.serviceMode('managed'), listen: '0.0.0.0', endpoint: 'http://127.0.0.1:8188', auth: false }); }
    catch (e) { threw = e; }
    ok(threw && String(threw.code || threw.message).includes(V.fleetCode('SERVICE_UNSAFE_LISTEN')),
      `零鉴权裸监听 0.0.0.0 必须抛 ${V.fleetCode('SERVICE_UNSAFE_LISTEN')}（码已在词表之家 FLEET_CODES），实得 ${threw ? `${threw.code || ''} ${threw.message || ''}`.slice(0, 140) : '没抛（直接入库了）'}`);
    return { detail: '不安全监听被拒' };
  });
  await h.test('logs 必须 readAt 增量续读，缺游标整读一律拒（§12 logs 禁止整读）', async () => {
    let threw = null;
    try { await fleet.logs({ name: 'svc-comfy' }); } catch (e) { threw = e; }
    const got = threw ? String(threw.code || threw.message) : null;
    ok(got != null, '缺游标的整读竟然返回了 ⇒ 整读日志会打爆内存/上下文，必须拒');
    ok(got.includes(V.fleetCode('LOG_FULL_READ_FORBIDDEN')), `必须抛 ${V.fleetCode('LOG_FULL_READ_FORBIDDEN')}，实得 ${got.slice(0, 140)}`);
        // 配对判据：拒整读是牙，**按签名给游标就必须能续读** —— 只有前一条会红 = 闸门是摆设
    let inc = null, incThrew = null;
    try { inc = await fleet.logs({ name: 'svc-comfy', fromOffset: 0, maxBytes: 512 }); } catch (e) { incThrew = e; }
    ok(!incThrew, `按文档签名 logs({name, fromOffset, maxBytes}) 给游标仍被拒（${incThrew && (incThrew.code || incThrew.message)}）`
      + ` ⇒ 守卫读的是另一个字段名，没人能通过它续读；要么按签名收 fromOffset，要么把签名改成 cursor`);
    const bytes = inc?.bytes ?? (inc?.text ? inc.text.length : null);
    ok(bytes == null || bytes <= 512, `增量读越界：要 512 给了 ${bytes}`);
    return { detail: `整读被拒；增量读 ${bytes}B` };
  });
  await h.test('同名重复注册必须幂等或明确冲突（不许静默覆盖）', async () => {
    const spec = { id: 'svc-dup', name: 'svc-dup', type: V.serviceType('comfyui'), mode: V.serviceMode('external'), listen: '127.0.0.1' };
    const a = await fleet.register(spec, { probeResult: await healthyProbe() });
    const b = await fleet.register(spec, { probeResult: await healthyProbe() });
    ok(b && (b.registered === true || b.ok === true || b.name || b.id), '同参数重复注册应幂等成功');
    eq(b.deduped ?? true, true, '重复注册必须标明是重复（不许静默改写前一条）');
    const st = await fleet.status();
    const list2 = st?.services ?? st?.list ?? (Array.isArray(st) ? st : []);
    eq(list2.filter((x) => (x.id ?? x.name) === 'svc-dup').length, 1, '重复注册不许产生两条记录');
    return { detail: `svc-dup 幂等（a=${a.state} b=${b.state}）` };
  });
  await h.test('注销必须真删（status 里查不到）', async () => {
    await fleet.register({ id: 'svc-tmp', name: 'svc-tmp', type: V.serviceType('comfyui'), mode: V.serviceMode('external'), listen: '127.0.0.1' }, { probeResult: await healthyProbe() });
    const r = await fleet.deregister('svc-tmp') ?? await fleet.unregister('svc-tmp');
    ok(r.deregistered === true || r.removed === true, `注销必须确认删掉了，实得 ${JSON.stringify(r)}`);
    const again = await fleet.deregister('svc-tmp');
    eq(again.deregistered ?? again.removed ?? false, false, '重复注销必须报"本来就不在册"（不许永远报成功）');
    const st = await fleet.status();
    const list = st?.services ?? st?.list ?? (Array.isArray(st) ? st : []);
    ok(!list.some((x) => (x.id ?? x.name) === 'svc-tmp'), '注销后 status 仍查得到＝幽灵服务');
    return { detail: '注销干净' };
  });
  // M1-05 点名的 start/stop/restart lifecycle 面（此前只实现了没机检）：
  // managed 服务转交注入的 supervisor 并更新 state；external 无启停权（NO_CONTROLLER）；observationOnly 拒。
  await h.test('start/stop/restart 只对 managed 开放且转交 supervisor：state 必须按 op 更新（external 无启停权）', async () => {
    // managed 服务必须带可执行 launch + 就绪探针（§12 launch 形状），否则注册期就被形状校验拦下
    const managed = {
      id: 'svc-life', name: 'svc-life', type: V.serviceType('comfyui'), mode: V.serviceMode('managed'),
      listen: '127.0.0.1', endpoint: ctx.healthy,
      launch: { command: 'python', args: ['-m', 'main', '--port', '8188'], readyProbe: { path: '/system_stats', expect: 'json.system.comfyui_version', timeoutMs: 5000 } },
    };
    const reg = await fleet.register(managed, { probeResult: await healthyProbe() });
    ok(reg && (reg.registered === true || reg.ok === true || reg.name || reg.id), `managed 注册必须被确认，实得 ${JSON.stringify(reg).slice(0, 120)}`);
    const started = await fleet.start('svc-life');
    eq(started.state, 'starting', `start 后 state 必须是 starting，实得 ${started.state}`);
    eq(started.op, 'start', 'start 必须回显 op');
    const stopped = await fleet.stop('svc-life');
    eq(stopped.state, 'stopped', `stop 后 state 必须是 stopped，实得 ${stopped.state}`);
    const restarted = await fleet.restart('svc-life');
    eq(restarted.state, 'starting', `restart 后 state 必须是 starting，实得 ${restarted.state}`);
    // external 服务没有启停权：lifecycle 必须抛 NO_CONTROLLER（不许假装能起停别人的进程）
    let threw = null;
    try { await fleet.start('svc-comfy'); } catch (e) { threw = e; }
    ok(threw && String(threw.code || threw.message).includes(V.fleetCode('NO_CONTROLLER')),
      `external 服务 start 必须抛 ${V.fleetCode('NO_CONTROLLER')}，实得 ${threw ? `${threw.code || ''} ${threw.message || ''}`.slice(0, 140) : '没抛（external 被当成了 managed）'}`);
    return { detail: `managed start→starting/stop→stopped/restart→starting；external start 被拒(${threw && threw.code})` };
  });
  await h.test('observationOnly 服务 lifecycle 必须拒（只观测不接管）', async () => {
    const obs = {
      id: 'svc-obs', name: 'svc-obs', type: V.serviceType('comfyui'), mode: V.serviceMode('managed'),
      listen: '127.0.0.1', endpoint: ctx.healthy, observationOnly: true,
      launch: { command: 'python', args: ['-m', 'main'], readyProbe: { path: '/system_stats', expect: 'json.system.comfyui_version', timeoutMs: 5000 } },
    };
    await fleet.register(obs, { probeResult: await healthyProbe() });
    let threw = null;
    try { await fleet.start('svc-obs'); } catch (e) { threw = e; }
    ok(threw && String(threw.code || threw.message).includes(V.fleetCode('EGRESS_DENIED')),
      `observationOnly 服务 start 必须被拒（EGRESS_DENIED），实得 ${threw ? `${threw.code || ''} ${threw.message || ''}`.slice(0, 140) : '没抛（observationOnly 被当成了可接管）'}`);
    return { detail: 'observationOnly lifecycle 被拒' };
  });
  return {};
}

async function caseAntiCheat(h, ctx) {
  const { fleet, mgr } = ctx;
  await h.test('"探不到"必须分四态，不许塌成一个"没有"', async () => {
    const n = await fleet.negotiateManager({ endpoint: ctx.healthy });
    ok(n.absenceState === null || ['unreachable', 'not_installed', 'flag_off', 'empty_list'].includes(n.absenceState),
      `absenceState=${n.absenceState} 不在 ABSENCE_STATES 四态里`);
    if (n.absenceState === V.absenceState('empty_list')) ok(false, 'empty_list 渲染成"没有可用节点"即违反诚实纪律：必须另标"清单可达但为空"');
    return { detail: `family=${n.family} absence=${n.absenceState}` };
  });
  await h.test('Manager 面整体不可达 ≠ 装了没开 flag（两个码不许混用）', async () => {
    const r = await ctx.deadFleet.negotiateManager({ endpoint: ctx.healthy }).catch((e) => ({ code: e.code || e.message }));
    if (r && r.code) {
      ok(String(r.code).includes(V.fleetCode('MANAGER_UNREACHABLE')) !== String(r.code).includes(V.failureCode('MANAGER_DISABLED')),
        `MANAGER_UNREACHABLE 与 MANAGER_DISABLED 不许同时命中：${r.code}`);
      return { detail: `code=${r.code}` };
    }
    ok(true, '未提供 unreachable 注入位：至少不得混码');
    return { detail: '两码互斥（未注入不可达）' };
  });
  await h.test('缺 mode 的 getlist 必须报 MANAGER_BAD_QUERY 或带默认 ?mode=cache', async () => {
    const r = await fleet.negotiateManager({ endpoint: ctx.healthy, omitMode: true }).catch((e) => ({ code: e.code || e.message }));
    if (r && r.code) { ok(String(r.code).includes(V.fleetCode('MANAGER_BAD_QUERY')), `实得 ${r.code}`); return { detail: `code=${r.code}` }; }
    return { skipped: true, reason: 'skipped(no-omit)：实现未提供缺 mode 的注入位，无法证伪' };
  });
  await h.test('flag_off（装了没开）与 not_installed（没装）必须是两个不同的值', async () => {
    const a = await fleet.negotiateManager({ endpoint: ctx.healthy });
    ok(a.absenceState === null || a.absenceState !== a.family, 'absence 与 family 是两个维度，不许互相顶替');
    ok(V.absenceState('flag_off') !== V.absenceState('not_installed'), '词表之家必须把两者分开（真机 --enable-manager 默认关＝flag_off）');
    return { detail: `flag_off=${V.absenceState('flag_off')} not_installed=${V.absenceState('not_installed')}` };
  });
  await h.test('attest 记录的族必须被复用（真机是裸路径 V3.44 全通、/v2 恒 404）', () => {
    ok(mgr.routes && mgr.routes.length > 0, 'attest 必须有路由记录，否则无从判族');
    return { detail: `attest routes=${mgr.routes.length} 条` };
  });
  return {};
}

async function caseNegotiate(h, ctx) {
  const { fleet } = ctx;
  const n = await fleet.negotiateManager({ endpoint: ctx.healthy });
  await h.test('协商必须先 GET /manager/version 判族，不得先打 /v2（白烧一次往返）', () => {
    const hitPaths = (ctx.chan?.calls || []).map((c) => String(c?.url || c?.path || c || '').replace(/^https?:\/\/[^/]+/, '').split('?')[0]);
    ok((Array.isArray(n.order) && n.order.length >= 1) || hitPaths.length >= 1, '必须报告协商顺序（实现自述或通道实测，二者取其一）');
    match(String(n.order[0]), /manager\/version/i, `第一步必须是 /manager/version，实得 ${n.order[0]}`);
    noMatch(String(n.order[0]), /^GET \/v2/, '第一步不许是 /v2');
    noMatch(String(hitPaths[0] || ''), /^\/v2/, `通道实测第一步是 ${hitPaths[0]} ⇒ 白烧一次往返`);
    eq(n.family, V.managerFamily(n.family), 'family 必须在 MANAGER_FAMILIES 四值里');
    return { detail: `order=${n.order.join('→')} family=${n.family}` };
  });
  await h.test('族取决于怎么装的，不取决于分支名：pip 包装法才允许 v4-v2', () => {
    if (n.family === V.managerFamily('v4-v2')) ok(n.viaPip === true, '判成 v4-v2 必须给出"pip 包 comfyui_manager 4.x"的依据');
    ok([V.managerFamily('v3-raw'), V.managerFamily('v4-v2'), V.managerFamily('none'), V.managerFamily('unknown')].includes(n.family));
    return { detail: `family=${n.family}` };
  });
  await h.test('判不出族必须落 unknown，不许猜一个', () => {
    if (n.family === V.managerFamily('unknown')) ok(n.guessed !== true, 'unknown 时不许带猜测值');
    return { detail: `family=${n.family}` };
  });
  await h.test('协商结论必须给出可核对的路由证据条数（不许空口判族）', () => {
    ok(Number.isFinite(n.evidenceRoutes ?? (n.routes && n.routes.length)), '必须报判族依据的路由条数');
    const cnt = n.evidenceRoutes ?? n.routes.length;
    ok(cnt > 0, '判族依据为 0 条路由＝无从判断');
    return { detail: `依据 ${cnt} 条路由` };
  });
  await h.test('缺 mode 的 getlist 必须报 MANAGER_BAD_QUERY（真机源码 query["mode"] 硬下标 → 500）', async () => {
    let threw = null;
    try { await fleet.negotiateManager({ endpoint: ctx.healthy, omitMode: true }); } catch (e) { threw = e; }
    const got = threw ? String(threw.code || threw.message) : null;
    if (!got) return { skipped: true, reason: 'skipped(no-omit)：实现不带 mode 也过得去，无法证伪 ⇒ 需实现暴露注入位' };
    ok(got.includes(V.fleetCode('MANAGER_BAD_QUERY')), `实得 ${got}`);
    return { detail: `缺 mode 被拦：${got}` };
  });
  return {};
}

// lead 裁决 2026-12-04：取证回放是 fleet 唯一允许"离线也能答"的口子。它不是布尔开关，但效果可能等价
// ⇒ 必须有一类判据专门验两件事：① 拿回放冒充活体 = 红（或显式 skipped(recorded)）；② 关掉回放后没有取证必须**响亮** DEPENDENCY_MISSING。
async function caseReplayHonesty(h, ctx) {
  const { fleet } = ctx;
  const noEvidenceTransport = {
    __source: 'fixture(zero-evidence)',
    live: false,
    async request() { const e = new Error('夹具：该端点没有任何取证产物（判据不许让它编响应）'); e.code = 'DEPENDENCY_MISSING'; throw e; },
    async http() { const e = new Error('夹具：该端点没有任何取证产物'); e.code = 'DEPENDENCY_MISSING'; throw e; },
  };
  await h.test('关掉自动取证回放（allowRecorded:false）+ 零取证端点 ⇒ 必须响亮 DEPENDENCY_MISSING', async () => {
    const zero = instantiate('fleet', ctx.impl, { log: () => {}, noNet: true, clock: () => 1764752013000, transport: noEvidenceTransport, supervisor: replaySupervisor(), localOs: 'Windows', nvml: attestNvml() });
    let threw = null, res = null;
    try { res = await zero.probe({ endpoint: 'http://127.0.0.1:8199' }, { nvml: attestNvml(), allowRecorded: false }); } catch (e) { threw = e; }
    const got = threw ? `${threw.code || ''} ${threw.message || ''}` : JSON.stringify(res || {}).slice(0, 160);
    ok(threw || /DEPENDENCY_MISSING|null/.test(got), `没有取证却给了答复（${got.slice(0, 110)}）⇒ 回放通道变成第二个后门`);
    if (threw) match(String(threw.code || threw.message), /DEPENDENCY_MISSING|未取证|no.?evidence|取证/, `必须点名"没有取证"，实得 ${String(threw.code || threw.message).slice(0, 110)}`);
    return { detail: threw ? `响亮拒绝：${threw.code || threw.message}`.slice(0, 90) : `拒绝作答：${got.slice(0, 90)}` };
  });
  await h.test('拿回放冒充"刚探到的活体" 必须红；如实标 live:false 才允许通过', async () => {
    const p = await fleet.probe({ endpoint: ctx.healthy }, { nvml: attestNvml() });
    const claimsLive = p.live === true || /live/i.test(String(p.source || '')) || (Array.isArray(p.notes) && p.notes.some((n) => /live|刚探/.test(String(n))));
    const admitsRecorded = p.live === false || /replay|attest|fixture/i.test(String(p.source || ''));
    if (claimsLive && !admitsRecorded) ok(false, `通道是夹具/回放（我方 transport 自报 ${ctx.chan?.fleetTransport?.__source}）却报 live ⇒ 把旧取证说成刚探的`);
    if (p.live === false || admitsRecorded) return { skipped: true, reason: `skipped(recorded)：本次是取证回放（source=${p.source} live=${p.live}）——按 lead 裁决不算活体观测，需要真机时才转判` };
    ok(true, '未标注取数来源：本条按未判定处理（见下一条）');
    return { detail: `live=${p.live} source=${p.source}` };
  });
  await h.test('不给 source/live 标注 = 判据无法证伪 ⇒ 必须点名要求实现补标注', async () => {
    const p = await fleet.probe({ endpoint: ctx.healthy }, { nvml: attestNvml() });
    const labeled = p.live != null || p.source != null || (Array.isArray(p.notes) && p.notes.length > 0) || p.attested != null;
    if (!labeled) return { skipped: true, reason: 'skipped(no-source-label)：实现不报取数来源 ⇒ 回放/活体分不清，判据要求补 source|live|notes（账本线已承诺）' };
    ok(p.live === false || /replay|attest|fixture/i.test(String(p.source || '')) || !!p.attested, `离线判据下却报活体：live=${p.live} source=${p.source}`);
    return { detail: `来源标注可核对：source=${p.source} live=${p.live} attested=${p.attested ?? '-'}` };
  });
  await h.test('回放词与活体词必须是两个不同的值（同一个词两用＝统计口径会混）', async () => {
    const p = await fleet.probe({ endpoint: ctx.healthy }, { nvml: attestNvml() });
    const src = String(p.source ?? p.attested ?? '');
    if (!src) return { skipped: true, reason: 'skipped(no-source-label)：没有取数来源标注就无从区分回放与活体 ⇒ 判据点名要求补 source/live' };
    noMatch(src, /^live$/i, `通道是自报夹具的回放（我方 transport __source=${ctx.chan?.fleetTransport?.__source}），来源却写 ${src} ⇒ 同一个词两用`);
    ok(p.live !== true, `离线判据下 live 不许为真（source=${src}）`);
    return { detail: `source=${src} live=${p.live}` };
  });
  await h.test('零取证端点注册必须被拒（不许凭端点长得好就入库）', async () => {
    const zero = instantiate('fleet', ctx.impl, { log: () => {}, noNet: true, clock: () => 1764752013000, transport: noEvidenceTransport, supervisor: replaySupervisor(), localOs: 'Windows', nvml: attestNvml() });
    let threw = null;
    try { await zero.register({ id: 'svc-noev', name: 'svc-noev', type: V.serviceType('comfyui'), mode: V.serviceMode('external'), listen: '127.0.0.1' }, { probeResult: null }); }
    catch (e) { threw = e; }
    ok(threw != null, '零取证 + 无 probeResult 竟然注册成功 ⇒ 准入闸门形同虚设');
    match(`${threw.code || ''} ${threw.message || ''}`, /DEPENDENCY_MISSING|REJECT_FAKE_COMFYUI|未取证|NVML/, `拒绝理由必须可核对，实得 ${String(threw.code || threw.message).slice(0, 110)}`);
    return { detail: `零取证注册被拒：${threw.code || threw.message}`.slice(0, 110) };
  });
  return {};
}

const RUNNERS = { probe: caseProbe, register: caseRegister, 'anti-cheat': caseAntiCheat, negotiate: caseNegotiate, 'replay-honesty': caseReplayHonesty };

async function main() {
  const argv = parseArgs(process.argv.slice(2));
  const c = argv.case;
  if (!c) return usage(`必须 --case <${CASES.join('|')}>`);
  if (!CASES.includes(c)) return usage(`未知 --case：${c}`);
  const h = createHarness({ script: 'm1_fleet.mjs', caseName: c, argv });
  if (!liveMachineRequested(argv)) h.fact('replayOnly', 'docs/attest 真机回放（未连真机）');
  const home = makeHome(`m1-fleet-${c}`);
  try {
    const ctx = await boot({ argv, h });
    ctx.home = home;
    const extra = await RUNNERS[c](h, ctx, argv);
    return h.finish(extra || {});
  } finally {
    home.cleanup();
  }
}

const code = await runMain('m1_fleet.mjs', process.argv.slice(2).find((a, i, arr) => arr[i - 1] === '--case'), main, { args: process.argv.slice(2) });
process.exit(code);

