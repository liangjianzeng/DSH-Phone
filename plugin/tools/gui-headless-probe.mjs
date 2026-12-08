#!/usr/bin/env node
// headless 复现器（2026-12-08 立）：带真 token 起 chrome headless 进 GUI，抓浏览器侧
// 真控制台红字＋主区域 DOM 真相＋截图。终结"求用户贴 URL/贴控制台"。
// 用法：node tools/gui-headless-probe.mjs [port]   token 读 ~/.dsh/web-token.txt。
// 产物：/tmp/gui-headless.png（主区域截图）、stdout 报错清单。
import { readFileSync, writeFileSync } from 'node:fs';
import { execSync, spawn } from 'node:child_process';

const PORT = process.argv[2] || '3080';
const TOKF = `${process.env.HOME || '/home/jianzengliang'}/.dsh/web-token.txt`;
const token = readFileSync(TOKF, 'utf8').trim();
const URL = `http://127.0.0.1:${PORT}/?token=${token}`;
const CDP = 9444;
const PROFILE = '/tmp/gui-headless-profile';

const chrome = spawn('google-chrome', [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  `--remote-debugging-port=${CDP}`, `--user-data-dir=${PROFILE}`,
  '--window-size=1440,900', URL,
], { stdio: 'ignore', detached: true });
chrome.unref();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await sleep(6000);

const list = await (await fetch(`http://127.0.0.1:${CDP}/json/list`)).json();
const page = list.find((t) => t.type === 'page' && /127\.0\.0\.1/.test(t.url || '')) || list.find((t) => t.type === 'page');
if (!page) { console.log('verdict:no-page'); process.exit(1); }
const ws = new WebSocket(page.webSocketDebuggerUrl);
let seq = 0;
const send = (method, params = {}) => ws.send(JSON.stringify({ id: ++seq, method, params }));
const events = [];
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.method === 'Runtime.exceptionThrown') {
    const d = m.params.exceptionDetails;
    events.push('EXC ' + (d.exception?.description || d.text || '').slice(0, 600));
  }
  if (m.method === 'Runtime.consoleAPICalled' && (m.params.type === 'error' || m.params.type === 'warning')) {
    events.push(`CONSOLE-${m.params.type} ` + m.params.args.map((a) => a.value || a.description || '').join(' ').slice(0, 600));
  }
  if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') events.push('LOG-ERR ' + (m.params.entry.text || '').slice(0, 600));
};
await new Promise((r) => { ws.onopen = r; });
send('Runtime.enable'); send('Log.enable'); send('Page.enable');
await sleep(2500); // 初始加载事件
// 点媒体入口（左栏 panellist 条目或主区域入口）
const clickExpr = `(() => {
  const cands = [...document.querySelectorAll('button,[role=button],a,div[tabindex]')];
  const b = cands.find((el) => /媒体|Media/i.test(el.textContent || '') || /media/i.test(el.getAttribute('aria-label') || el.title || '') || el.querySelector('[data-media-create]'));
  if (!b) return { click: false, found: cands.length };
  const r = b.getBoundingClientRect();
  return { click: true, x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), label: (b.textContent || '').trim().slice(0, 20) };
})()`;
const clickRes = await new Promise((resolve) => {
  const onMsg = (ev) => { const m = JSON.parse(ev.data); if (m.id === seq && m.result) resolve(m.result.result?.value); };
  ws.addEventListener('message', onMsg);
  send('Runtime.evaluate', { expression: clickExpr, returnByValue: true });
  setTimeout(() => resolve(null), 5000);
});
console.log('click target:', JSON.stringify(clickRes));
if (clickRes && clickRes.click) {
  send('Input.dispatchMouseEvent', { type: 'mousePressed', x: clickRes.x, y: clickRes.y, button: 'left', clickCount: 1 });
  send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: clickRes.x, y: clickRes.y, button: 'left', clickCount: 1 });
}
await sleep(3500);
// DOM 真相：主区域中心元素链＋媒体节点数＋innerText 片段
const dom = await new Promise((resolve) => {
  const expr = `(() => {
    const el = document.elementFromPoint(Math.round(innerWidth * 0.62), Math.round(innerHeight * 0.5));
    const path = [];
    let n = el;
    while (n && path.length < 7) {
      const cls = typeof n.className === 'string' ? n.className.split(/\\s+/).slice(0, 2).join('.') : '';
      path.push(n.tagName + (cls ? '.' + cls : '') + (n.getAttribute && n.getAttribute('data-media-create') ? '[mc]' : ''));
      n = n.parentElement;
    }
    return {
      center: path.join(' < '),
      mediaNodes: document.querySelectorAll('[data-media-create]').length,
      bodyLen: (document.body.innerText || '').length,
      snippet: (document.body.innerText || '').slice(0, 160),
    };
  })()`;
  const onMsg = (ev) => { const m = JSON.parse(ev.data); if (m.id === seq && m.result) resolve(m.result.result?.value); };
  ws.addEventListener('message', onMsg);
  send('Runtime.evaluate', { expression: expr, returnByValue: true });
  setTimeout(() => resolve(null), 5000);
});
console.log('dom:', JSON.stringify(dom));
const shot = await new Promise((resolve) => {
  const onMsg = (ev) => { const m = JSON.parse(ev.data); if (m.id === seq && m.result?.data) resolve(m.result.data); };
  ws.addEventListener('message', onMsg);
  send('Page.captureScreenshot', { format: 'png' });
  setTimeout(() => resolve(null), 8000);
});
if (shot) { writeFileSync('/tmp/gui-headless.png', Buffer.from(shot, 'base64')); console.log('screenshot: /tmp/gui-headless.png'); }
console.log('--- browser events:');
events.slice(0, 20).forEach((e) => console.log(e));
if (!events.length) console.log('(none)');
ws.close();
try { process.kill(-chrome.pid); } catch { /* already gone */ }