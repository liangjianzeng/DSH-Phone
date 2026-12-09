#!/usr/bin/env node
// m0_egress.mjs · M0-07「lib/egress.js 唯一出口 + 规则表」验收判据（独立 lane）
// ────────────────────────────────────────────────────────────────────────────
// 判据原文（docs/design-implementation.md L345 + docs/archive/build-plan-m0.md 行 21/22）：
//   · `/free`、`/queue{delete}`、`/manager/reboot` 一律 `EGRESS_DENIED` 且写审计；
//   · 未登记 endpoint 拒；每次出口调用（**含被拒的**）都留审计（审计闭环）；
//   · worker 侧出网**唯一**经过 egress：规则表在**发帧之前**判，命中即拒、对端零命中；
//   · observationOnly 服务上只允许只读；断网（noNet）下公网一律拒。
//
// 被测物（全部现数、现读盘，不许同源自证）：
//   · dsh-media-core/src/worker/egress.mjs            —— worker 通道规则表（EgressGate）
//   · dsh-media-core/src/worker/channel.mjs           —— 唯一出口接线（发帧前过闸门）
//   · dsh-media-core/src/providers/comfyui/egress-policy.mjs —— provider 侧策略层
//   · 已知缺口（如实报，不假绿）：core 侧产品本体 `lib/egress.js`（§1.3 的 HTTP+subprocess
//     双收口）尚未落地 ⇒ 本脚本判的是**已落地的 worker 侧层**，core 侧一条显式 skipped。
//
// 用法
//   node tools/accept/m0_egress.mjs                     # 全部 case
//   node tools/accept/m0_egress.mjs --case rule-table|wiring|policy|static|mutation
// exit code：0=pass / 1=logic / 2=config / 3=crash / 4=usage（lib/harness.mjs 分级表）
//
// 纪律：
//   · 全程**不出公网**：行为验证只打 127.0.0.1 随机端口夹具；公网判定只在纯字符串层
//     （evaluate/assertAllowedUrl 不发任何包）与静态扫描层做。
//   · 每组 case 都带真变异反证（mutation 组）：对**被测文件本体**做字符串级真实变异
//     （删规则/掐审计/废守卫），变异副本必须在对应断言上翻红；「删断言」不算变异。
//   · 变异基线漂移（替换串命中 ≠1 次）⇒ 直接判红，不许静默跳过。
'use strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { createHarness, runMain, ok, eq, includes, throwsCode, throwsCodeAsync } from './lib/harness.mjs';
import { parseArgs, usage, makeHome, walk, ACCEPT_DIR, REPO_ROOT } from './lib/util.mjs';

const CASES = ['all', 'rule-table', 'wiring', 'policy', 'static', 'mutation'];

const SRC = path.join(REPO_ROOT, 'dsh-media-core', 'src');
const EG_PATH = path.join(SRC, 'worker', 'egress.mjs');
const CH_PATH = path.join(SRC, 'worker', 'channel.mjs');
const MW_PATH = path.join(SRC, 'worker', 'media-worker.mjs');
const POL_PATH = path.join(SRC, 'providers', 'comfyui', 'egress-policy.mjs');
const OUT = path.join(ACCEPT_DIR, 'out', 'm0-egress');
const MUTANTS = path.join(OUT, 'mutants');

/** 被测物必须真在盘上；缺了是 config-error（exit 2），不是用例红。 */
function requireReal(p) {
  if (!fs.existsSync(p)) {
    throw Object.assign(new Error(`DEPENDENCY_MISSING: 被测物不在盘上：${path.relative(REPO_ROOT, p)}`), { code: 'DEPENDENCY_MISSING' });
  }
  return p;
}
const rel = (p) => path.relative(REPO_ROOT, p);
const importFile = (p) => import(pathToFileURL(p).href);

/** 粗剥注释（块注释 + 行注释）后再做字符机检；与 provider selfcheck 同口径的保守版。 */
function stripComments(src) {
  return String(src)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');
}

// ── 回环夹具（只绑 127.0.0.1:0，逐路径现数命中）─────────────────────────────
function startFixture() {
  const hits = new Map(); // pathname -> count（现数，不预设）
  const srv = http.createServer((req, res) => {
    let p = '/';
    try { p = new URL(req.url, 'http://127.0.0.1').pathname; } catch { /* 原样计 */ }
    hits.set(p, (hits.get(p) || 0) + 1);
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, path: p, method: req.method, bytes: Buffer.concat(chunks).length }));
    });
  });
  return new Promise((resolve, reject) => {
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      resolve({
        origin: `http://127.0.0.1:${port}`,
        hits,
        hitCount(p) { return hits.get(p) || 0; },
        close() { return new Promise((r) => srv.close(r)); },
      });
    });
  });
}

// ── case: rule-table（EgressGate 规则表行为，真文件直测）────────────────────
async function caseRuleTable(h) {
  h.useGroup('rule-table');
  const mod = await importFile(requireReal(EG_PATH));
  const { EgressGate, EgressDenied, assertAllowedUrl } = mod;

  // 现数规则表：DENY 是模块私有，用行为反推——四类永久拒 each 必须有对应命中。
  const OK_ORIGIN = 'http://127.0.0.1:9001';    // 登记且 enabled
  const OFF_ORIGIN = 'http://127.0.0.1:9002';   // 登记但 enabled:false
  const OBS_ORIGIN = 'http://127.0.0.1:9003';   // observationOnly
  const UNREG_ORIGIN = 'http://10.1.2.3:9004';  // 未登记（私网段，纯字符串判定，不发任何包）
  const mkGate = (extra = {}) => {
    const audits = [];
    const gate = new EgressGate({
      requireAllowlist: true,
      allowlist: [
        { origin: OK_ORIGIN, enabled: true },
        { origin: OFF_ORIGIN, enabled: false },
        { origin: OBS_ORIGIN, enabled: true }, // 只读档也要先登记：evaluate 的顺序是 deny→noNet→allowlist→observationOnly
      ],
      observationOnly: [OBS_ORIGIN],
      audit: (e) => audits.push(e),
      ...extra,
    });
    return { gate, audits };
  };

  await h.test('POST /free → deny:free（§1.3 永久拒第一条），assert 抛 EGRESS_DENIED', async () => {
    const { gate } = mkGate();
    const r = gate.evaluate(`${OK_ORIGIN}/free`, 'POST');
    eq(r.allow, false, '/free 必须被拒');
    eq(r.rule, 'deny:free', '命中规则名必须是 deny:free');
    const e = await throwsCodeAsync(() => Promise.resolve(gate.assert(`${OK_ORIGIN}/free`, 'POST')), 'EGRESS_DENIED');
    ok(e instanceof EgressDenied || e.name === 'EgressDenied', `抛的必须是 EgressDenied，实得 ${e && e.name}`);
    eq(e.rule, 'deny:free', '异常里要带命中规则');
  });

  await h.test('/queue 的 delete 变体（DELETE 方法与 ?delete=true）→ deny:queue-delete', async () => {
    const { gate } = mkGate();
    eq(gate.evaluate(`${OK_ORIGIN}/queue`, 'DELETE').rule, 'deny:queue-delete', 'DELETE /queue 必须拒');
    eq(gate.evaluate(`${OK_ORIGIN}/queue?delete=true`, 'POST').rule, 'deny:queue-delete', '?delete=true 变体必须拒');
    eq(gate.evaluate(`${OK_ORIGIN}/queue`, 'POST').allow, true, '普通 POST /queue（提交）不在本条拒绝范围');
  });

  await h.test('POST /manager/reboot → deny:manager-reboot', async () => {
    const { gate } = mkGate();
    eq(gate.evaluate(`${OK_ORIGIN}/manager/reboot`, 'POST').rule, 'deny:manager-reboot', '/manager/reboot 必须拒');
  });

  await h.test('kill 语义信号（/interrupt、/kill、/shutdown）→ deny:kill', async () => {
    const { gate } = mkGate();
    for (const p of ['/interrupt', '/kill', '/shutdown']) {
      eq(gate.evaluate(`${OK_ORIGIN}${p}`, 'POST').rule, 'deny:kill', `${p} 属 kill 语义，必须拒`);
    }
  });

  await h.test('未登记 endpoint 一律拒（requireAllowlist=true 时）', async () => {
    const { gate } = mkGate();
    const r = gate.evaluate(`${UNREG_ORIGIN}/prompt`, 'GET');
    eq(r.allow, false, '未登记 origin 必须拒');
    eq(r.rule, 'allowlist:unregistered-origin', `拒因须点名未登记，实得 ${r.rule}`);
  });

  await h.test('登记但 enabled:false → allowlist:disabled', async () => {
    const { gate } = mkGate();
    eq(gate.evaluate(`${OFF_ORIGIN}/prompt`, 'GET').rule, 'allowlist:disabled', '被停用的登记项必须拒');
  });

  await h.test('observationOnly：GET 放行、非 GET 一律拒（含我们自己的取消）', async () => {
    const { gate } = mkGate();
    eq(gate.evaluate(`${OBS_ORIGIN}/prompt`, 'GET').allow, true, '只读档 GET 必须放行');
    // 探针路由刻意避开 /queue、/free 等永久拒路由：DENY 表排在 observationOnly 之前（先匹配先决），
    // 用 DELETE /queue 探会把 deny:queue-delete 当成 observationOnly 的拒因（判据别写歪）。
    for (const m of ['POST', 'DELETE', 'PATCH']) {
      const r = gate.evaluate(`${OBS_ORIGIN}/prompt`, m);
      eq(r.allow, false, `只读档 ${m} 必须拒`);
      eq(r.rule, 'observationOnly:destructive', `拒因须点名 observationOnly，实得 ${r.rule}`);
    }
  });

  await h.test('审计闭环：出口调用含被拒的都写审计（次数现数相等）', async () => {
    const { gate, audits } = mkGate();
    const probes = [
      [`${OK_ORIGIN}/free`, 'POST'],          // 拒
      [`${OK_ORIGIN}/echo`, 'GET'],           // 放
      [`${UNREG_ORIGIN}/x`, 'GET'],           // 拒
      [`${OBS_ORIGIN}/queue`, 'POST'],        // 拒
      [`${OFF_ORIGIN}/x`, 'GET'],              // 拒
      [`not a url`, 'GET'],                    // 拒（malformed）
    ];
    for (const [u, m] of probes) gate.evaluate(u, m);
    eq(audits.length, probes.length, '每次出口调用（含被拒的）都必须留一条审计——少一条就是闭环破了');
    const denials = audits.filter((a) => a.allow === false);
    ok(denials.length >= 4, `被拒的调用也必须进审计，实得 deny 审计 ${denials.length} 条（≥4：free/unreg/obsOnly/disabled/malformed 共 5 拒）`);
    ok(denials.every((a) => typeof a.rule === 'string' && a.rule.length > 0), '每条拒审计必须带命中 rule');
    ok(audits.some((a) => a.allow === true && String(a.rule || '').startsWith('allowlist:')), '放行侧也要有审计（带 rule）');
  });

  await h.test('noNet 守卫：公网一律拒、回环/私网放行（纯字符串层，不发任何包）', async () => {
    const { gate } = mkGate({ requireAllowlist: false, noNet: true });
    // 注意：DENY 规则表排在 noNet 之前（先匹配先决），probe 不许用 /free 这类永久拒路由，
    // 否则命中的是 deny:* 而不是 no-net:public-host（实现语义正确，判据别写歪）。
    for (const pub of ['http://8.8.8.8/x', 'https://example.com/v1/images/generations', 'http://1.2.3.4:8080/prompt']) {
      const r = gate.evaluate(pub, 'GET');
      eq(r.allow, false, `noNet 下公网必须拒：${pub}`);
      eq(r.rule, 'no-net:public-host', `拒因须点名 no-net，实得 ${r.rule}`);
    }
    eq(gate.evaluate('http://127.0.0.1:1/x', 'GET').allow, true, '回环必须放行');
    eq(gate.evaluate('http://192.168.1.5/x', 'GET').allow, true, 'RFC1918 私网必须放行');
    // assertAllowedUrl 同一口径
    throwsCode(() => assertAllowedUrl('http://8.8.8.8/x', { noNet: true }), 'EGRESS_DENIED', 'assertAllowedUrl 公网必须抛');
    eq(assertAllowedUrl('http://127.0.0.1:1/x', { noNet: true }), 'http://127.0.0.1:1/x', '回环原样返回');
  });

  await h.test('malformed URL → malformed-url 拒（不许解析失败就当放行）', async () => {
    const { gate } = mkGate();
    const r = gate.evaluate('::not a url::', 'GET');
    eq(r.allow, false, '非法 URL 必须拒');
    eq(r.rule, 'malformed-url', `拒因须点名 malformed-url，实得 ${r.rule}`);
  });

  await h.test('正例对照：登记+enabled 的 GET 放行（防「全拒闸门」蒙混）', async () => {
    const { gate } = mkGate();
    const r = gate.evaluate(`${OK_ORIGIN}/prompt`, 'GET');
    eq(r.allow, true, '合规请求必须放行（否则这是全拒闸门，不是规则表）');
    eq(r.rule, `allowlist:${OK_ORIGIN}`, `放行 rule 须带 origin，实得 ${r.rule}`);
  });
}

// ── case: wiring（唯一出口接线：真 channel + 真 worker 子进程 + 回环夹具）──
async function caseWiring(h, fixture) {
  h.useGroup('wiring');
  const { createWorkerChannel } = await importFile(requireReal(CH_PATH));
  const home = makeHome('m0-egress-wiring');
  const gateAudits = [];
  const w = createWorkerChannel({ home, noNet: true, audit: (e) => gateAudits.push(e), secrets: {} });
  try {
    await h.test('发帧前拒：POST /free → EGRESS_DENIED 且夹具零命中（§3.2-2 口径）', async () => {
      const before = fixture.hitCount('/free');
      const e = await throwsCodeAsync(
        () => w.http({ url: `${fixture.origin}/free`, method: 'POST', timeoutMs: 20000 }),
        'EGRESS_DENIED',
      );
      ok(e.rule === 'deny:free' || /deny:free/.test(String(e.message || '')), `拒因须带 deny:free，实得 ${e.rule ?? e.message}`);
      eq(fixture.hitCount('/free'), before, '被拒的请求不得到达对端（发帧前拒 = 服务端零命中）');
      ok(fixture.hitCount('/free') === 0, `夹具 /free 命中必须为 0，实得 ${fixture.hitCount('/free')}`);
      const denied = w.egressAudit().filter((a) => a.allow === false && a.rule === 'deny:free');
      ok(denied.length >= 1, `通道审计必须留下 deny:free 记录（含被拒的），实得 ${denied.length} 条`);
      ok(w.stats().denials >= 1, `stats.denials 必须现数 ≥1，实得 ${w.stats().denials}`);
    });

    await h.test('正例对照：合规回环请求真实到达夹具（通道不是全拒闸门）', async () => {
      const r = await w.http({ url: `${fixture.origin}/echo`, method: 'GET', timeoutMs: 20000 });
      eq(r.ok, true, '通道必须真把请求发出去并拿回响应');
      eq(r.status, 200, `夹具应回 200，实得 ${r.status}`);
      ok(r.json && r.json.ok === true && r.json.path === '/echo', `响应须对账夹具回显，实得 ${JSON.stringify(r.json)}`);
      ok(fixture.hitCount('/echo') >= 1, `夹具 /echo 命中现数须 ≥1，实得 ${fixture.hitCount('/echo')}`);
    });

    await h.test('noNet 经通道：公网 URL 在发帧前被拒（不发任何公网包）', async () => {
      const e = await throwsCodeAsync(
        () => w.http({ url: 'http://public.example.com/v1/images/generations', method: 'POST', timeoutMs: 20000 }),
        'EGRESS_DENIED',
      );
      ok(/no-net|public/i.test(`${e.rule || ''} ${e.message || ''}`), `拒因须点名 no-net/公网，实得 ${e.rule || e.message}`);
    });

    await h.test('通道源码接线：request 与 sseOpen 两条出网路径都在发帧前过 gate.evaluate', async () => {
      const src = fs.readFileSync(requireReal(CH_PATH), 'utf8');
      const iReq = src.indexOf('async function request(');
      const iSse = src.indexOf('async function* sseOpen(');
      ok(iReq > 0 && iSse > iReq, `通道源码里必须同时有 request 与 sseOpen 两条出网路径（实得 iReq=${iReq} iSse=${iSse}）`);
      const reqSeg = src.slice(iReq, iSse);
      ok(reqSeg.includes('gate.evaluate('), 'request() 段内必须有 gate.evaluate（发帧前判）');
      ok(reqSeg.indexOf('gate.evaluate(') < reqSeg.indexOf('sendFrame(frame)'), 'request() 里闸门判定必须先于 sendFrame');
      const iAfterSse = src.indexOf('async function cancel(', iSse);
      const sseSeg = src.slice(iSse, iAfterSse > iSse ? iAfterSse : iSse + 4000);
      ok(sseSeg.includes('gate.evaluate('), 'sseOpen() 段内必须有 gate.evaluate');
      const n = (src.match(/gate\.evaluate\(/g) || []).length;
      ok(n >= 2, `gate.evaluate 调用点现数须 ≥2（request+sseOpen），实得 ${n}`);
      ok(!/\bfetch\s*\(/.test(stripComments(src)), '通道自身不许直接 fetch（唯一出口=闸门，不是旁路）');
    });
  } finally {
    await w.dispose('m0-egress done').catch(() => {});
    home.cleanup();
  }
}

// ── case: policy（comfyui egress-policy.mjs：provider 侧策略层）────────────
async function casePolicy(h) {
  h.useGroup('policy');
  const mod = await importFile(requireReal(POL_PATH));
  const { assertEgressAllowed, PERMANENT_DENY } = mod;
  const deny = async (url, method, extra = {}) => {
    const e = await throwsCodeAsync(() => assertEgressAllowed({ url, method, ...extra }), null, `${method} ${url} 必须被拒`);
    return e;
  };

  await h.test('POST /free 与 /api/free 镜像 → EGRESS_DENIED（永不主动释放显存，Q3）', async () => {
    for (const u of ['/free', '/api/free', '/free/']) {
      const e = await deny(u, 'POST');
      eq(e.code, 'EGRESS_DENIED', `${u} 的拒码必须是 EGRESS_DENIED，实得 ${e.code}`);
      ok(e.permanent === true, `${u} 须标 permanent:true（永久拒，配置放不开）`);
    }
  });

  await h.test('POST /queue 非自证 delete → 默认拒（审批例外分支 fail-closed）', async () => {
    const e = await deny('/queue', 'POST', { bodyJson: { delete: [1, 2] }, externalId: '' });
    eq(e.code, 'EGRESS_DENIED', '批量删队列项默认必须拒（无审批通道 = 无法确认 → fail-closed）');
    eq(e.needsApproval, 'queue-delete', '拒因须指向 queue-delete 审批例外');
  });

  await h.test('POST /interrupt 无审批 → EGRESS_DENIED（lead 2026-12-04 裁：无归属字段即 preempt）', async () => {
    const e = await deny('/interrupt', 'POST');
    eq(e.code, 'EGRESS_DENIED', '/interrupt 默认必须拒');
    eq(e.needsApproval, 'interrupt-engine', '须指向 interrupt-engine 审批名');
  });

  await h.test('observationOnly 服务：非 GET 一律拒（连我们自己的取消都不放）', async () => {
    // observationOnly 是**第二个参数 gate** 的字段（fleet 的服务表说了算，调用方不许在 req 里覆盖）
    const e = await throwsCodeAsync(
      () => assertEgressAllowed({ url: '/prompt', method: 'POST' }, { observationOnly: true }),
      'EGRESS_DENIED', '只读档 POST 必须拒');
    eq(e.observationOnly, true, '拒因须带 observationOnly 标记');
    const good = await assertEgressAllowed({ url: '/prompt', method: 'GET' }, { observationOnly: true });
    eq(good.allowed, true, '只读档 GET 必须放行');
  });

  await h.test('Manager 写面 → MANAGER_DENIED；/manager/config 属硬拒表 → EGRESS_DENIED（两条码不混）', async () => {
    for (const u of ['/manager/reboot', '/customnode/install', '/snapshot/restore']) {
      const e = await deny(u, 'POST');
      eq(e.code, 'MANAGER_DENIED', `${u} 属 Manager 写面，拒码须为 MANAGER_DENIED，实得 ${e.code}`);
    }
    // manager/config 在 PERMANENT_DENY 里（改 config.ini 要停机重启，§13-3）⇒ 硬拒码，不是 MANAGER_DENIED
    const e2 = await deny('/manager/config', 'POST');
    eq(e2.code, 'EGRESS_DENIED', `/manager/config 属引擎级硬拒（PERMANENT_DENY），拒码须为 EGRESS_DENIED，实得 ${e2.code}`);
  });

  await h.test('正例对照：合规 GET 放行 + PERMANENT_DENY 表逐条有 re/why（现数）', async () => {
    const good = await assertEgressAllowed({ url: '/prompt', method: 'GET' });
    eq(good.allowed, true, '合规 GET 必须放行（防全拒闸门）');
    ok(Array.isArray(PERMANENT_DENY) && PERMANENT_DENY.length >= 5, `PERMANENT_DENY 现数须 ≥5，实得 ${PERMANENT_DENY?.length}`);
    ok(PERMANENT_DENY.every((d) => d.re instanceof RegExp && typeof d.why === 'string' && d.why.length > 0), '每条永久拒都必须有正则与拒因文案');
    ok(PERMANENT_DENY.some((d) => d.re.source.includes('free')), '表里必须有 /free 条目');
  });
}

// ── case: static（唯一出口静态机检：计数/路径全部现数）─────────────────────
async function caseStatic(h) {
  h.useGroup('static');
  requireReal(EG_PATH); requireReal(CH_PATH); requireReal(MW_PATH); requireReal(POL_PATH);

  await h.test('provider 产品代码零 fetch / 零 node:http(s)（selfcheck 测试文件除外，现数）', async () => {
    const files = walk(path.join(SRC, 'providers')).filter((f) => f.endsWith('.mjs') && !/selfcheck/.test(path.basename(f)));
    ok(files.length >= 3, `providers 产品文件现数须 ≥3（扫描面不能为空），实得 ${files.length}`);
    const badFetch = [], badHttp = [];
    for (const f of files) {
      const code = stripComments(fs.readFileSync(f, 'utf8'));
      if (/(^|[^.\w])fetch\s*\(/.test(code)) badFetch.push(rel(f));
      if (/from\s+'node:https?'|require\('node:https?'\)/.test(code)) badHttp.push(rel(f));
    }
    eq(badFetch.length, 0, `provider 侧出现直接 fetch（旁路出口）：${badFetch.join(', ') || '无'}`);
    eq(badHttp.length, 0, `provider 侧出现 node:http(s) 直连（旁路出口）：${badHttp.join(', ') || '无'}`);
    h.fact('providers.productFiles', files.length);
  });

  await h.test('worker 树里只有传输本体 media-worker.mjs 持 node:http(s)；它自己零 child_process', async () => {
    const files = walk(path.join(SRC, 'worker')).filter((f) => f.endsWith('.mjs'));
    const netFiles = files.filter((f) => /from\s+'node:https?'|require\('node:https?'\)/.test(stripComments(fs.readFileSync(f, 'utf8'))));
    const names = netFiles.map((f) => path.basename(f)).sort();
    deepEqNames(names, ['media-worker.mjs'], 'worker 树里持 node:http(s) 的文件必须恰好只有传输本体 media-worker.mjs（帧只来自 core 侧已闸门的通道）');
    const mw = stripComments(fs.readFileSync(requireReal(MW_PATH), 'utf8'));
    eq((mw.match(/child_process|spawn\s*\(/g) || []).length, 0, 'media-worker.mjs 不许有 subprocess 出口（worker 侧唯一出口=HTTP 经通道闸门）');
    h.fact('worker.netFiles', names);
  });

  await h.test('能拉起 worker 的入口现数点名（spawn/media-worker 的 import 方全列出）', async () => {
    const all = walk(SRC).filter((f) => f.endsWith('.mjs') && !/selfcheck/.test(path.basename(f)));
    const importers = [];
    for (const f of all) {
      const code = stripComments(fs.readFileSync(f, 'utf8'));
      if (/from\s+'[^']*(spawn|media-worker)\.mjs'/.test(code) && path.basename(f) !== 'media-worker.mjs') importers.push(rel(f));
    }
    ok(importers.length >= 1, '至少要有通道/spawn 模块 import worker 传输（否则 worker 根本起不来，判据面塌了）');
    ok(!importers.some((f) => /providers[\\/]/.test(f)), `provider 侧不许直接 import worker 传输（必须经 ctx.http 通道）：${importers.filter((f) => /providers[\\/]/.test(f)).join(', ') || '无'}`);
    h.fact('worker.launchers', importers);
  });

  await h.test('core 侧产品本体 lib/egress.js（§1.3 HTTP+subprocess 双收口）落地状态', async () => {
    const candidates = [path.join(SRC, 'lib', 'egress.js'), path.join(REPO_ROOT, 'lib', 'egress.js'), path.join(REPO_ROOT, 'dsh-media-core', 'lib', 'egress.js')];
    const found = candidates.filter((p) => fs.existsSync(p));
    if (found.length === 0) {
      h.fact('core-egress-js', 'absent');
      return { skipped: true, reason: 'skipped(M0-07-core-body)：core 侧 lib/egress.js 产品本体未落地（m0_core.mjs 同判 NOT_YET）。本脚本判的是已落地的 worker 侧层（egress.mjs + channel 接线 + comfyui 策略），core 双收口落地后须接管本 case 并删此 skip——在那之前它不算绿' };
    }
    h.fact('core-egress-js', rel(found[0]));
    ok(true, `core 侧本体已落地：${rel(found[0])}`);
  });
}

function deepEqNames(a, b, msg) {
  eq(JSON.stringify(a), JSON.stringify(b), msg);
}

// ── case: mutation（真变异反证：每个变异必须在对应断言上翻红）──────────────
async function applyMutation(h, name, srcPath, from, to) {
  const src = fs.readFileSync(srcPath, 'utf8');
  const n = src.split(from).length - 1;
  if (n !== 1) {
    throw new Error(`MUTATION_BASELINE_DRIFT: ${name} 的变异串在 ${rel(srcPath)} 命中 ${n} 次（须恰 1 次）——被测文件已漂移，变异基线作废，不许静默跳过`);
  }
  fs.mkdirSync(MUTANTS, { recursive: true });
  const outPath = path.join(MUTANTS, `${name}.mjs`);
  fs.writeFileSync(outPath, src.replace(from, to));
  return outPath;
}

async function caseMutation(h, fixture) {
  h.useGroup('mutation');
  const realEg = await importFile(requireReal(EG_PATH));
  const realPol = await importFile(requireReal(POL_PATH));
  const { createWorkerChannel } = await importFile(requireReal(CH_PATH));
  const home = makeHome('m0-egress-mut');

  const denyFreeLine = `  { rule: 'deny:free', test: (u) => /^\\/free\\/?$/i.test(u.pathname) },`;
  const denyAuditBody = `  #deny(url, method, rule) {
    this.#audit({ at: Date.now(), url, method, allow: false, rule });`;
  const polFreeLine = `  { re: /^\\/free(\\/|$)/i, why: '主动释放显存会打断别人的任务（Q3）' },`;
  const nonNetThrow = `  if (!LOOPBACK.has(h) && !RFC1918.test(h)) throw new EgressDenied(url, 'no-net:public-host');`;

  // M1：删 deny:free 规则 → 变异副本必须放行 /free（证明规则表那组断言有牙）
  await h.test('M1 删 deny:free 规则 → 变异副本放行 /free（原断言必翻红）', async () => {
    const p = await applyMutation(h, 'm1-drop-deny-free', EG_PATH, denyFreeLine, '');
    const mut = await importFile(p);
    const realGate = new realEg.EgressGate({ requireAllowlist: false });
    const mutGate = new mut.EgressGate({ requireAllowlist: false });
    eq(realGate.evaluate('http://127.0.0.1:9/free', 'POST').allow, false, '前提：真实副本必须拒 /free');
    eq(mutGate.evaluate('http://127.0.0.1:9/free', 'POST').allow, true, '变异副本必须放行 /free——若仍拒，说明变异没生效或规则在别处兜底，反证无效');
  });

  // M2：掐掉 #deny 的审计 → 变异副本拒了却不留审计（审计闭环断言翻红）
  await h.test('M2 掐掉被拒调用的审计写入 → 变异副本拒而不审计（审计闭环断言翻红）', async () => {
    const p = await applyMutation(h, 'm2-drop-deny-audit', EG_PATH, denyAuditBody,
      `  #deny(url, method, rule) {
    if (false) this.#audit({ at: Date.now(), url, method, allow: false, rule });`);
    const mut = await importFile(p);
    const realAudits = [];
    const mutAudits = [];
    const realGate = new realEg.EgressGate({ requireAllowlist: false, audit: (e) => realAudits.push(e) });
    const mutGate = new mut.EgressGate({ requireAllowlist: false, audit: (e) => mutAudits.push(e) });
    realGate.evaluate('http://127.0.0.1:9/free', 'POST');
    mutGate.evaluate('http://127.0.0.1:9/free', 'POST');
    eq(realAudits.length, 1, '前提：真实副本拒一次必须留一条审计');
    eq(mutAudits.length, 0, '变异副本拒而不审计——「含被拒的都写审计」这条断言在变异下必翻红');
  });

  // M3：通道级变异——把 M1 变异闸门注入真通道，/free 必须真的到达夹具
  //     （证明「发帧前拒 + 夹具零命中」这条接线断言有牙：规则一删，请求就出门）
  await h.test('M3 变异闸门注入真通道 → /free 真的到达夹具（零命中断言翻红）', async () => {
    const p = await applyMutation(h, 'm3-drop-deny-free', EG_PATH, denyFreeLine, '');
    const mut = await importFile(p);
    const before = fixture.hitCount('/free');
    const w = createWorkerChannel({ home, noNet: true, egress: new mut.EgressGate({ requireAllowlist: false, noNet: true }), secrets: {} });
    try {
      const r = await w.http({ url: `${fixture.origin}/free`, method: 'POST', timeoutMs: 20000 });
      eq(r.ok, true, '变异闸门下 /free 应当被发出并拿回响应（否则说明拒绝发生在别处，M3 反证无效）');
      ok(fixture.hitCount('/free') > before, `夹具 /free 命中必须增加（现数 ${before} → ${fixture.hitCount('/free')}）：规则一删请求就出门，证明接线断言有牙`);
    } finally {
      await w.dispose('m3 done').catch(() => {});
    }
  });

  // M4：egress-policy 删 /free 永久拒条目 → 变异副本放行 POST /free
  await h.test('M4 egress-policy 删 /free 条目 → 变异副本放行 POST /free（策略断言翻红）', async () => {
    const p = await applyMutation(h, 'm4-policy-drop-free', POL_PATH, polFreeLine, '');
    const mut = await importFile(p);
    const realErr = await throwsCodeAsync(() => realPol.assertEgressAllowed({ url: '/free', method: 'POST' }), 'EGRESS_DENIED');
    ok(realErr.code === 'EGRESS_DENIED', `前提：真实策略层必须拒，实得 ${realErr.code}`);
    const r = await mut.assertEgressAllowed({ url: '/free', method: 'POST' });
    eq(r.allowed, true, '变异副本必须放行 /free——否则反证无效');
  });

  // M5：废掉 noNet 公网抛错 → 变异副本在断网下放行公网 URL
  await h.test('M5 废掉 noNet 公网抛错 → 变异副本断网放行公网（断网守卫断言翻红）', async () => {
    const p = await applyMutation(h, 'm5-drop-nonet-throw', EG_PATH, nonNetThrow,
      `  if (false) throw new EgressDenied(url, 'no-net:public-host');`);
    const mut = await importFile(p);
    throwsCode(() => realEg.assertAllowedUrl('http://8.8.8.8/x', { noNet: true }), 'EGRESS_DENIED', '前提：真实守卫必须抛');
    eq(mut.assertAllowedUrl('http://8.8.8.8/x', { noNet: true }), 'http://8.8.8.8/x', '变异副本断网下放行公网——「不出公网」断言在变异下必翻红');
  });

  home.cleanup();
}

// ── main ────────────────────────────────────────────────────────────────────
async function main(argv) {
  const c = argv.case || 'all';
  if (!CASES.includes(c)) return usage(`未知 --case：${c}（可用：${CASES.join('|')}）`);
  const h = createHarness({ script: 'm0_egress.mjs', caseName: c, argv, scriptPath: path.join(ACCEPT_DIR, 'm0_egress.mjs') });
  fs.mkdirSync(OUT, { recursive: true });
  h.impl('worker-egress', 'real', rel(EG_PATH));
  h.impl('worker-channel', 'real', rel(CH_PATH));
  h.impl('comfyui-egress-policy', 'real', rel(POL_PATH));
  h.fact('repo', REPO_ROOT);
  h.fact('out', rel(OUT));

  const wants = (g) => c === 'all' || c === g;
  let fixture = null;
  try {
    if (wants('wiring') || wants('mutation')) {
      fixture = await startFixture(); // 只绑 127.0.0.1，绝不出公网
      h.fact('fixture.origin', fixture.origin);
    }
    if (wants('rule-table')) await caseRuleTable(h);
    if (wants('wiring')) await caseWiring(h, fixture);
    if (wants('policy')) await casePolicy(h);
    if (wants('static')) await caseStatic(h);
    if (wants('mutation')) await caseMutation(h, fixture);
    h.fact('fixture.hits.final', fixture ? Object.fromEntries(fixture.hits) : null);
    return h.finish({ extra: { mutantsDir: fs.existsSync(MUTANTS) ? rel(MUTANTS) : null } });
  } finally {
    if (fixture) await fixture.close().catch(() => {});
  }
}

const argv = parseArgs(process.argv.slice(2));
const code = await runMain('m0_egress.mjs', argv.case || null, () => main(argv), argv);
process.exit(code);