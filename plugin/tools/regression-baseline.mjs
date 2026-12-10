#!/usr/bin/env node
// regression-baseline.mjs — W0 回归基线：无头 Chrome＋CDP 截图基线＋sha256 比对（2026-12-09 立）。
//
// 纪律出处：
//   · DESIGN.md §8：3083＝自测实例（tmux 起）；token **动态抓自日志/终端、永不写死**；
//     端到端验证＝无头 Chrome＋CDP → 导航带 token → 查 [data-media-*] 锚点。
//   · plan §0.4/§0.6＋评审 v1.0 F7：无基线图的"截图比对"是同义反复 ⇒ 基线 PNG 入
//     docs/regression-anchors/baseline/＋本比对脚本；变化≠红——**告警项，交给人判断**。
//   · 失败分析 §2（G2）：本脚本只报差异不判红；判红是 scene_gate.mjs 与红登记册的事。
//
// 用法：
//   node tools/regression-baseline.mjs                                # 默认 http://127.0.0.1:3083，token 自动抓＋逐个验证
//   node tools/regression-baseline.mjs --url file:///abs/path.html    # 静态页机制自证（无需 token；无 [data-media-*] 只证截图机制）
//   node tools/regression-baseline.mjs --compare                      # 重拍对比基线 sha256（变化=告警 exit 2，非红）
//   node tools/regression-baseline.mjs --url http://127.0.0.1:3080 --token ***   # 显式 token（仍会验证）
//
// 参数：
//   --url <url>          目标 URL（http(s):// 或 file://；也接受存在的绝对路径，自动转 file://）。默认 http://127.0.0.1:3083
//   --token ***         显式 token（跳过自动抓；仍做 HTTP 验证，401 响亮拒不猜）
//   --out <dir>          产物目录。默认 docs/regression-anchors/baseline
//   --compare            比对模式：重拍到 <out>/compare/，与基线 manifest sha256 对比；不写基线文件
//   --tabs <a,b,c>       页签列表。默认 create,assets,queue,services,models（client.js TAB_DEFS 五页签）
//   --tmux-session <n>   token 源 1 的 tmux 会话名。默认 dsh<port>
//   --width / --height   视口。默认 1440x900（与 gui-headless-probe.mjs 同档）
//
// 退出码：0=正常（--compare 下=无差异）；1=脚本/环境错（含 token 抓不到、chrome 起不来、用法错）；
//         2=--compare 检出差异（**告警非红**——UI 动画/异步加载/时钟文本可致像素漂移，交人判断）。
//
// token 抓取顺序（http 模式；每个候选都过 HTTP 验证闸：303/200=收，401/403=拒，其余=拒并记录）：
//   1. tmux capture-pane -t dsh<port> -p **-J** -S -3000   ← 必须 -J：2026-12-09 实测 80 列窗格把
//      81 字符的 token 行折行，不带 -J 会丢最后一个字符（42≠43 字符，验证 401）。
//   2. /tmp/dsh-<port>.log（本机 tmux 启动命令的 tee 落盘惯例）。
//   3. ~/.dsh/web-restart.log —— 只认**带本端口锚定**的 token 行（dsh-web-launch.sh 的 URL 行含端口）。
//   4. journalctl -u dsh-web.service --since <监听进程启动时刻>（3080 systemd 惯例；窗口锚定防拿旧启动的 token）。
//   5. ~/.dsh/web-token.txt（最后兜底：无端口元数据，全靠验证闸裁决）。
//   全部失败 ⇒ exit 1 响亮报错（逐源证据），**不猜**。注意（2026-12-09 实测）：打印的 launch token
//   可能在进程存活期间失效（auth 插件/上下文重载后不重打印）——验证闸是唯一纪律，失效时请**人工**
//   重启目标实例再试；本脚本绝不重启/杀任何实例进程（3080/3083/8188 一律只读访问）。
import { spawn, execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const DEFAULT_URL = 'http://127.0.0.1:3083';
const DEFAULT_TABS = ['create', 'assets', 'queue', 'services', 'models'];
const TAB_TITLES = { create: 'Create', assets: 'Assets', queue: 'Queue', services: 'Services', models: 'Models' };
const TOKEN_RE = /token=([A-Za-z0-9_-]{20,})/;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const mask = (s) => String(s).replace(/([A-Za-z0-9_-]{20,})/g, '<MASKED>'); // token 永不落日志/manifest

// ── 参数 ────────────────────────────────────────────────────────────────────
function usage(code) {
  process.stderr.write(`用法：node tools/regression-baseline.mjs [--url URL] [--token TOK] [--out DIR] [--compare] [--tabs a,b,c] [--tmux-session NAME] [--width W] [--height H]\n`);
  process.exit(code);
}
const argv = process.argv.slice(2);
const opt = { url: DEFAULT_URL, token: null, out: null, compare: false, tabs: DEFAULT_TABS, tmux: null, width: 1440, height: 900 };
for (let i = 0; i < argv.length; i += 1) {
  const a = argv[i];
  const take = (name) => { if (argv[i + 1] === undefined) { process.stderr.write(`${name} 缺参数值\n`); usage(1); } return argv[++i]; };
  if (a === '--url') opt.url = take(a);
  else if (a === '--token') opt.token = take(a);
  else if (a === '--out') opt.out = take(a);
  else if (a === '--compare') opt.compare = true;
  else if (a === '--tabs') opt.tabs = take(a).split(',').map((s) => s.trim()).filter(Boolean);
  else if (a === '--tmux-session') opt.tmux = take(a);
  else if (a === '--width') opt.width = Number(take(a));
  else if (a === '--height') opt.height = Number(take(a));
  else if (a === '--help' || a === '-h') usage(0);
  else { process.stderr.write(`未知参数：${a}\n`); usage(1); }
}
if (!Number.isInteger(opt.width) || !Number.isInteger(opt.height) || opt.width < 320 || opt.height < 240) {
  process.stderr.write('视口非法（需 ≥320x240 的整数）\n'); usage(1);
}
if (!opt.tabs.length) { process.stderr.write('--tabs 为空\n'); usage(1); }
const OUT = path.resolve(REPO, opt.out || path.join('docs', 'regression-anchors', 'baseline'));

// ── URL 规整 ────────────────────────────────────────────────────────────────
let target; // { kind:'file'|'http', url:URL, file?:string }
{
  const raw = opt.url;
  if (raw.startsWith('file://')) {
    target = { kind: 'file', url: new URL(raw) };
  } else if (/^https?:\/\//i.test(raw)) {
    target = { kind: 'http', url: new URL(raw) };
  } else if (raw.startsWith('/') && existsSync(raw)) {
    target = { kind: 'file', url: pathToFileURL(raw) };
  } else {
    process.stderr.write(`--url 既非 http(s)/file URL 也不是存在的绝对路径：${raw}\n`);
    process.exit(1);
  }
}
const port = target.kind === 'http' ? (target.url.port || (target.url.protocol === 'https:' ? '443' : '80')) : null;

// ── token 抓取与验证（http 模式） ───────────────────────────────────────────
function sh(cmd, args, timeoutMs = 15000) {
  try { return execFileSync(cmd, args, { encoding: 'utf8', timeout: timeoutMs, stdio: ['ignore', 'pipe', 'pipe'] }); }
  catch (e) { return null; }
}
async function probeToken(tok) {
  // 验证闸：303（铸 cookie）/200=收；401/403=拒；其余/网络错=拒并记录。不猜。
  const u = new URL(target.url.href);
  u.searchParams.set('token', tok);
  try {
    const r = await fetch(u.href, { redirect: 'manual', signal: AbortSignal.timeout(8000) });
    return { ok: r.status === 303 || r.status === 200, status: r.status };
  } catch (e) {
    return { ok: false, status: `ERR:${String(e.message || e).slice(0, 60)}` };
  }
}
function tmuxSources() {
  const session = opt.tmux || `dsh${port}`;
  const out = [];
  const pane = sh('tmux', ['capture-pane', '-t', session, '-p', '-J', '-S', '-3000']);
  if (pane === null) out.push({ source: `tmux:${session}`, found: false, why: 'tmux 不可用或会话不存在' });
  else {
    const ms = [...pane.matchAll(new RegExp(TOKEN_RE.source, 'g'))];
    const tok = ms.length ? ms[ms.length - 1][1] : null;
    out.push({ source: `tmux:${session}(-J)`, found: !!tok, tok, why: tok ? null : '窗格里无 token= 行' });
  }
  const logf = `/tmp/dsh-${port}.log`;
  if (existsSync(logf)) {
    const txt = readFileSync(logf, 'utf8');
    const ms = [...txt.matchAll(new RegExp(TOKEN_RE.source, 'g'))];
    const tok = ms.length ? ms[ms.length - 1][1] : null;
    out.push({ source: logf, found: !!tok, tok, why: tok ? null : '日志无 token= 行' });
  } else out.push({ source: logf, found: false, why: '文件不存在' });
  const restartLog = path.join(os.homedir(), '.dsh', 'web-restart.log');
  if (existsSync(restartLog)) {
    // 端口锚定：只认 URL 行里带本端口的 token（防拿别的端口的 token 冒充）。
    const txt = readFileSync(restartLog, 'utf8');
    const anchored = new RegExp(`:${port}/\\?token=([A-Za-z0-9_-]{20,})`, 'g');
    const ms = [...txt.matchAll(anchored)];
    const tok = ms.length ? ms[ms.length - 1][1] : null;
    out.push({ source: `${restartLog}(port:${port} 锚定)`, found: !!tok, tok, why: tok ? null : '无本端口的 token 行' });
  } else out.push({ source: restartLog, found: false, why: '文件不存在' });
  // journal：窗口锚定到监听进程启动时刻（防拿旧启动的 token）。
  const ssOut = sh('ss', ['-ltnp']);
  const pidLine = ssOut ? ssOut.split('\n').find((l) => l.includes(`:${port} `)) : null;
  const pid = pidLine ? (pidLine.match(/pid=(\d+)/) || [])[1] : null;
  if (pid) {
    const etimes = sh('ps', ['-o', 'etimes=', '-p', pid])?.trim();
    if (etimes && /^\d+$/.test(etimes)) {
      const since = new Date(Date.now() - Number(etimes) * 1000 - 120_000).toISOString().replace('T', ' ').slice(0, 19);
      const j = sh('journalctl', ['-u', 'dsh-web.service', '--since', since, '--no-pager'], 30000);
      const ms = j ? [...j.matchAll(new RegExp(TOKEN_RE.source, 'g'))] : [];
      const cands = ms.map((m) => m[1]).slice(-3); // 最多试最近 3 个（新→旧）
      out.push({ source: `journalctl dsh-web.service(since ${since})`, found: cands.length > 0, toks: cands, why: cands.length ? null : '窗口内无 token 行或 journalctl 不可用' });
    } else out.push({ source: 'journalctl(进程启动窗口)', found: false, why: `ps etimes 取不到（pid=${pid}）` });
  } else out.push({ source: 'journalctl(进程启动窗口)', found: false, why: `ss 未见 :${port} 监听` });
  const tokf = path.join(os.homedir(), '.dsh', 'web-token.txt');
  if (existsSync(tokf)) {
    const tok = readFileSync(tokf, 'utf8').trim();
    out.push({ source: `${tokf}(无端口元数据，验证闸裁决)`, found: TOKEN_RE.test('token=' + tok) && tok.length >= 20, tok: tok.length >= 20 ? tok : null, why: tok.length >= 20 ? null : '文件内容形状不对' });
  } else out.push({ source: tokf, found: false, why: '文件不存在' });
  return out;
}
async function grabToken2() {
  const sources = tmuxSources();
  const evidence = [];
  for (const s of sources) {
    const cands = s.toks || (s.tok ? [s.tok] : []);
    if (!cands.length) { evidence.push({ source: s.source, found: false, why: s.why }); continue; }
    for (const tok of cands) {
      const p = await probeToken(tok);
      if (p.ok) { evidence.push({ source: s.source, found: true, accepted: true, probe: p.status }); return { token: tok, source: s.source, evidence }; }
      evidence.push({ source: s.source, found: true, accepted: false, probe: p.status, why: '验证闸拒绝（token 失效/错误——不猜，换下一源）' });
    }
  }
  return { token: null, source: null, evidence };
}

// ── chrome 生命周期 ─────────────────────────────────────────────────────────
function findChrome() {
  for (const bin of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']) {
    const p = sh('which', [bin]);
    if (p) return p.trim();
  }
  return null;
}
async function freeCdpPort() {
  for (let i = 0; i < 40; i += 1) {
    const portN = 9400 + Math.floor(Math.random() * 500);
    try { const r = await fetch(`http://127.0.0.1:${portN}/json/version`, { signal: AbortSignal.timeout(400) }); if (r.ok) continue; } catch { return portN; }
  }
  throw new Error('9400-9899 找不到空闲 CDP 端口');
}

// ── CDP 客户端（node 内置 WebSocket，零依赖——与 gui-headless-probe.mjs 同范式） ──
function makeCdp(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let seq = 0;
    const pending = new Map();
    ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
    ws.onerror = (e) => reject(new Error('CDP ws error'));
    ws.onopen = () => {
      const send = (method, params = {}) => new Promise((res, rej) => {
        const id = ++seq; pending.set(id, res);
        ws.send(JSON.stringify({ id, method, params }));
        setTimeout(() => { if (pending.has(id)) { pending.delete(id); rej(new Error(`${method} 超时`)); } }, 20000);
      });
      const evalJs = async (expression) => {
        const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
        if (r.result?.exceptionDetails) throw new Error('页面 JS 异常：' + JSON.stringify(r.result.exceptionDetails).slice(0, 200));
        return r.result?.result?.value;
      };
      resolve({ send, evalJs, close: () => { try { ws.close(); } catch { /* noop */ } } });
    };
  });
}

// ── 主流程 ──────────────────────────────────────────────────────────────────
const t0 = Date.now();
mkdirSync(OUT, { recursive: true });
const shotsDir = opt.compare ? path.join(OUT, 'compare') : OUT;
mkdirSync(shotsDir, { recursive: true });

let chromeBin = null, chrome = null, profileDir = null;
const manifest = {
  script: 'tools/regression-baseline.mjs',
  mode: target.kind === 'file' ? 'static' : 'http',
  url: target.kind === 'file' ? target.url.href : (() => { const u = new URL(target.url.href); u.searchParams.delete('token'); return u.href; })(),
  tokenSource: null,
  takenAt: new Date().toISOString(),
  viewport: { width: opt.width, height: opt.height },
  shots: {},
};

async function main() {
  chromeBin = findChrome();
  if (!chromeBin) throw new Error('找不到 chrome（google-chrome/chromium 都不在 PATH）');
  let token = opt.token, tokenSource = opt.token ? 'explicit(未验证即拒用——见下)' : null;
  if (target.kind === 'http') {
    if (opt.token) {
      const p = await probeToken(opt.token);
      if (!p.ok) throw new Error(`--token 验证失败（HTTP ${p.status}）——token 失效就响亮拒，不拿它硬闯`);
      tokenSource = 'explicit(验证通过)';
    } else {
      const g = await grabToken2();
      if (!g.token) {
        const lines = g.evidence.map((e) => `    · ${e.source}：${e.found ? `候选被验证闸拒（probe=${e.probe}）` : `未找到（${e.why}）`}`).join('\n');
        throw new Error(`token 抓取失败——逐源证据：\n${lines}\n  结论：不猜。token 可能在进程存活期间失效（实测 2026-12-09：打印 token 曾 valid→invalid 无重打印）；\n  请人工重启目标实例（tmux/systemd，本脚本绝不代重启）后重试，或 --token ***`);
      }
      token = g.token; tokenSource = g.source;
      manifest.tokenEvidence = g.evidence;
    }
  }
  manifest.tokenSource = tokenSource;

  const cdpPort = await freeCdpPort();
  profileDir = `${os.tmpdir()}/dsh-baseline-${process.pid}-${Date.now()}`;
  chrome = spawn(chromeBin, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-dev-shm-usage', '--hide-scrollbars', '--force-device-scale-factor=1',
    `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profileDir}`,
    `--window-size=${opt.width},${opt.height}`, 'about:blank',
  ], { stdio: 'ignore', detached: true });
  chrome.unref();

  let list = null;
  for (let i = 0; i < 40; i += 1) {
    await sleep(500);
    try { list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`, { signal: AbortSignal.timeout(1000) })).json(); if (list?.length) break; } catch { /* 重试 */ }
  }
  const page = list?.find((t) => t.type === 'page');
  if (!page) throw new Error('chrome 起了但 /json/list 无 page target');
  const cdp = await makeCdp(page.webSocketDebuggerUrl);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');

  const navUrl = new URL(target.url.href);
  if (target.kind === 'http') navUrl.searchParams.set('token', token);
  await cdp.send('Page.navigate', { url: navUrl.href });
  // 等加载：readyState complete + body 有内容，最多 25s；再 settle（GUI 是重 SPA）。
  let loaded = false;
  for (let i = 0; i < 50; i += 1) {
    await sleep(500);
    try {
      const rs = await cdp.evalJs(`document.readyState`);
      const bl = await cdp.evalJs(`(document.body&&document.body.innerText||'').length`);
      if (rs === 'complete' && bl > 0) { loaded = true; break; }
    } catch { /* 导航中途 */ }
  }
  if (!loaded) throw new Error('页面加载超时（25s 内未 complete+有内容）');
  await sleep(target.kind === 'http' ? 7000 : 1500); // GUI settle / 静态页短等

  const shot = async (name) => {
    const r = await cdp.send('Page.captureScreenshot', { format: 'png' });
    const buf = Buffer.from(r.result?.data || '', 'base64');
    if (!buf.length) throw new Error(`${name} 截图空`);
    const file = path.join(shotsDir, `${name}.png`);
    writeFileSync(file, buf);
    return { file: `${name}.png`, sha256: sha256(buf), bytes: buf.length };
  };

  if (target.kind === 'file') {
    // 静态页机制自证：单张视口截图＋锚点计数（静态原型页预期 0 个 [data-media-*]——只证截图机制）。
    const base = path.basename(target.url.pathname).replace(/\.[^.]+$/, '') || 'page';
    const anchors = await cdp.evalJs(`document.querySelectorAll('[data-media-page],[data-media-panel],[data-media-create-kind]').length`);
    manifest.shots[base] = { ...(await shot(base)), found: true, clicked: false, verified: true, mediaAnchorCount: anchors };
    manifest.note = 'static 模式：无 token/无页签逻辑；只证 chrome+CDP+截图+manifest 机制。mediaAnchorCount=页面 [data-media-*] 宿主锚点数（静态原型页预期 0）。';
  } else {
    // ① studio  landing：点媒体入口（左栏 [data-media-nav-icon] 或 文本 媒体/Media），查 [data-media-page]。
    const studio = { found: false, clicked: false, verified: false };
    const entryHit = await cdp.evalJs(`(() => {
      const nav = document.querySelector('[data-media-nav-icon]');
      if (nav) { const r = nav.getBoundingClientRect(); return { x: Math.round(r.x + r.width/2), y: Math.round(r.y + r.height/2), via: 'nav-icon' }; }
      const cands = [...document.querySelectorAll('button,[role=button],a,div[tabindex]')];
      const b = cands.find((el) => /媒体|Media/i.test(el.textContent || '') || /media/i.test(el.getAttribute('aria-label') || el.title || ''));
      if (!b) return null;
      const r = b.getBoundingClientRect();
      return { x: Math.round(r.x + r.width/2), y: Math.round(r.y + r.height/2), via: 'text' };
    })()`);
    if (entryHit) {
      studio.found = true; studio.clicked = true;
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: entryHit.x, y: entryHit.y, button: 'left', clickCount: 1 });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: entryHit.x, y: entryHit.y, button: 'left', clickCount: 1 });
      await sleep(2500);
      studio.verified = !!(await cdp.evalJs(`!!document.querySelector('[data-media-page]')`));
      studio.via = entryHit.via;
    } else studio.why = '媒体入口不可点（无 [data-media-nav-icon] 也无 媒体/Media 文本候选）';
    if (studio.found) manifest.shots.studio = { ...(await shot('studio')), ...studio };
    else manifest.shots.studio = studio;

    // ② 右栏五页签：dockkit tab 条（dataset.dockkitTab 或 role=tab 文本）。右栏收着就先点展开钮（尽力而为）。
    const findTabExpr = (tab) => `(() => {
      const id = ${JSON.stringify(tab)};
      const els = [...document.querySelectorAll('[data-dockkit-tab]')];
      let el = els.find((e) => { const v = e.dataset.dockkitTab || ''; return v === id || v.endsWith(':' + id); });
      if (!el) el = [...document.querySelectorAll('[role="tab"]')].find((e) => new RegExp('^' + ${JSON.stringify(TAB_TITLES[tab] || tab)} + '$', 'i').test((e.textContent || '').trim()));
      if (!el) return null;
      el.scrollIntoView({ block: 'nearest' });
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x + r.width/2), y: Math.round(r.y + r.height/2), ds: el.dataset.dockkitTab || null, text: (el.textContent||'').trim().slice(0,24) };
    })()`;
    const expandExpr = `(() => {
      const btns = [...document.querySelectorAll('button,[role=button]')];
      const b = btns.find((el) => /right sidebar|sidebar right|右侧边栏|右边栏|展开.*侧/i.test(el.getAttribute('aria-label') || el.title || ''));
      if (!b) return null;
      const r = b.getBoundingClientRect();
      return { x: Math.round(r.x + r.width/2), y: Math.round(r.y + r.height/2) };
    })()`;
    let expandTried = false;
    for (const tab of opt.tabs) {
      const rec = { found: false, clicked: false, verified: false };
      let hit = await cdp.evalJs(findTabExpr(tab));
      if (!hit) {
        if (!expandTried) {
          expandTried = true;
          const ex = await cdp.evalJs(expandExpr);
          if (ex) {
            rec.expandClicked = true;
            await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: ex.x, y: ex.y, button: 'left', clickCount: 1 });
            await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: ex.x, y: ex.y, button: 'left', clickCount: 1 });
            await sleep(1500);
            hit = await cdp.evalJs(findTabExpr(tab));
          }
        }
      }
      if (hit) {
        rec.found = true;
        await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: hit.x, y: hit.y, button: 'left', clickCount: 1 });
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: hit.x, y: hit.y, button: 'left', clickCount: 1 });
        rec.clicked = true;
        await sleep(2000);
        rec.verified = !!(await cdp.evalJs(`!!document.querySelector('[data-media-panel="${tab}"]')`));
        rec.tabId = hit.ds;
      } else rec.why = 'DOM 无此页签（右栏未开/插件未加载/锚点破——如实记，不冒充）';
      manifest.shots[tab] = { ...(rec.found ? await shot(tab) : {}), ...rec };
    }
    // ③ 锚点探针（DESIGN.md §8.2 判据）：[data-media-page]/[data-media-create-kind] 出现＋无 Remote marker 错误文本。
    manifest.anchorProbe = await cdp.evalJs(`({
      mediaPage: document.querySelectorAll('[data-media-page]').length,
      mediaCreateKind: document.querySelectorAll('[data-media-create-kind]').length,
      mediaPanel: [...document.querySelectorAll('[data-media-panel]')].map((e) => e.getAttribute('data-media-panel')),
      remoteMarkerErr: (document.body.innerText || '').includes('Remote marker has no prototype method'),
    })`);
  }
  cdp.close();
}

let fatal = null;
try { await main(); } catch (e) { fatal = e; }
finally {
  if (chrome) { try { process.kill(-chrome.pid); } catch { /* already gone */ } }
  if (profileDir) { try { rmSync(profileDir, { recursive: true, force: true }); } catch { /* noop */ } }
}

if (fatal) {
  process.stderr.write(`regression-baseline: 失败——${fatal.message}\n`);
  process.exit(1);
}

manifest.ms = Date.now() - t0;
if (!opt.compare) {
  writeFileSync(path.join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  process.stdout.write(`基线落盘：${OUT}\n`);
  for (const [name, s] of Object.entries(manifest.shots)) {
    process.stdout.write(`  ${s.sha256 ? 'SHOT' : 'MISS'} ${name} — ${s.sha256 ? `${s.sha256.slice(0, 12)} ${s.bytes}B` : s.why || '未截图'}${s.verified ? '（verified）' : ''}\n`);
  }
  process.stdout.write(`summary: shots=${Object.values(manifest.shots).filter((s) => s.sha256).length}/${Object.keys(manifest.shots).length} (${manifest.ms}ms)\n`);
  process.stdout.write('verdict:BASELINE-WRITTEN\n');
  process.exit(0);
}

// ── --compare：重拍已落在 shotsDir（compare/），对比基线 manifest ─────────────
const baseManifestPath = path.join(OUT, 'manifest.json');
if (!existsSync(baseManifestPath)) {
  process.stderr.write('regression-baseline: --compare 需要基线 manifest.json（先跑一次正常模式落基线）\n');
  process.exit(1);
}
const baseManifest = JSON.parse(readFileSync(baseManifestPath, 'utf8'));
const compareManifest = { ...manifest, compareAgainst: { takenAt: baseManifest.takenAt, url: baseManifest.url } };
const names = [...new Set([...Object.keys(baseManifest.shots || {}), ...Object.keys(manifest.shots)])];
const diffs = [];
const rows = [];
for (const name of names) {
  const b = (baseManifest.shots || {})[name];
  const n = manifest.shots[name];
  // 基线 sha 以**盘上 PNG 文件**为准（文件是证据，manifest 是元数据）；
  // 文件与 manifest 记录不符 ⇒ 明说（带外改动也逃不掉）。
  let bSha = b?.sha256 || null;
  let baseNote = null;
  if (b?.file) {
    const baseFile = path.join(OUT, b.file);
    if (existsSync(baseFile)) {
      const diskSha = sha256(readFileSync(baseFile));
      if (bSha && diskSha !== bSha) baseNote = `基线文件≠manifest 记录（disk=${diskSha.slice(0, 12)} manifest=${bSha.slice(0, 12)}）——以文件为准`;
      bSha = diskSha;
    }
  }
  const nSha = n?.sha256 || null;
  let verdict;
  if (bSha && nSha) verdict = bSha === nSha ? 'same' : 'CHANGED';
  else if (!bSha && nSha) verdict = 'added-in-new';
  else if (bSha && !nSha) verdict = 'missing-in-new';
  else verdict = 'both-missing';
  rows.push(`  ${verdict === 'same' ? 'same ' : verdict === 'CHANGED' ? 'CHANGED' : verdict.padEnd(15)} ${name}${bSha || nSha ? ` — base=${(bSha || '-').slice(0, 12)} new=${(nSha || '-').slice(0, 12)}` : ''}${baseNote ? ` — ${baseNote}` : ''}${n?.why ? ` — ${n.why}` : ''}`);
  if (verdict !== 'same') diffs.push({ name, verdict, base: bSha, next: nSha, note: baseNote });
  compareManifest.shots[name] = { ...(n || {}), compareVerdict: verdict, baseShaOnDisk: bSha };
}
writeFileSync(path.join(shotsDir, 'manifest.json'), JSON.stringify(compareManifest, null, 2) + '\n');
process.stdout.write(`compare：基线 ${baseManifest.takenAt} vs 重拍 ${manifest.takenAt}\n${rows.join('\n')}\n`);
if (diffs.length) {
  process.stdout.write(`差异项 ${diffs.length}：${diffs.map((d) => `${d.name}(${d.verdict})`).join('、')}\n`);
  process.stdout.write('判定：告警（非红）——变化交人判断（动画/异步加载/时钟文本可致像素漂移）；确认属回归⇒登红登记册 docs/regression-anchors/red-register.md\n');
  process.stdout.write(`summary: same=${names.length - diffs.length} diff=${diffs.length} (${manifest.ms}ms)\n`);
  process.stdout.write('verdict:WARN-DIFF\n');
  process.exit(2);
}
process.stdout.write(`summary: same=${names.length} diff=0 (${manifest.ms}ms)\n`);
process.stdout.write('verdict:CLEAN\n');
process.exit(0);