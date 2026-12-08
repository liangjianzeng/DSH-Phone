// 上传复现器：headless 进 GUI ⇒ 点媒体 ⇒ 给 file input 塞真图 ⇒ 读面板反馈＋截图
import { readFileSync, writeFileSync } from 'node:fs';
const PORT = process.argv[2] || '3080';
const FILE = process.argv[3] || '/home/jianzengliang/ComfyUI/output/attest/m5_qwen_i2i_00004_.png';
const TOKF = `${process.env.HOME}/.dsh/web-token.txt`;
const token = readFileSync(TOKF, 'utf8').trim();
const URL = `http://127.0.0.1:${PORT}/?token=${token}`;
const CDP = 9445;
import { spawn } from 'node:child_process';
const chrome = spawn('google-chrome', ['--headless=new', '--disable-gpu', '--no-first-run',
  `--remote-debugging-port=${CDP}`, '--user-data-dir=/tmp/gui-up-profile', '--window-size=1440,900', URL],
  { stdio: 'ignore', detached: true });
chrome.unref();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await sleep(6000);
const list = await (await fetch(`http://127.0.0.1:${CDP}/json/list`)).json();
const page = list.find((t) => t.type === 'page' && /127\.0\.0\.1/.test(t.url || '')) || list.find((t) => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
let seq = 0;
const send = (method, params = {}) => ws.send(JSON.stringify({ id: ++seq, method, params }));
const events = [];
let chooserPending = null;
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.method === 'Runtime.exceptionThrown') events.push('EXC ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text || '').slice(0, 400));
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') events.push('CONSOLE-ERR ' + m.params.args.map((a) => a.value || a.description || '').join(' ').slice(0, 400));
  if (m.method === 'Page.fileChooserOpened' && chooserPending) {
    const cb = chooserPending; chooserPending = null;
    ws.send(JSON.stringify({ id: ++seq, method: 'Page.handleFileChooser', params: { selection: m.params.mode === 'multiple' ? 'multiple' : 'single', filePaths: [FILE] } }));
    cb();
  }
};
const rpc = (method, params = {}) => new Promise((resolve) => {
  const id = ++seq;
  const onMsg = (ev) => { const m = JSON.parse(ev.data); if (m.id === id) { ws.removeEventListener('message', onMsg); resolve(m.result || m); } };
  ws.addEventListener('message', onMsg);
  ws.send(JSON.stringify({ id, method, params }));
});
await new Promise((r) => { ws.onopen = r; });
send('Runtime.enable');
send('Page.enable');
await sleep(1500);
// 进媒体主区域
const click = await rpc('Runtime.evaluate', { returnByValue: true, expression: `(() => {
  const b = [...document.querySelectorAll('button,[role=button],a,div[tabindex]')].find((el) => /媒体|Media/i.test(el.textContent || ''));
  if (!b) return null; const r = b.getBoundingClientRect();
  return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
})()` });
if (click?.result?.value) {
  send('Input.dispatchMouseEvent', { type: 'mousePressed', ...click.result.value, button: 'left', clickCount: 1 });
  send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...click.result.value, button: 'left', clickCount: 1 });
}
await sleep(2500);
// 塞文件：DOM.setFileFiles 在本 chrome 版本缺席 ⇒ 页内 from base64 构 File
// ＋ DataTransfer 赋 input.files ＋ 派 change（与真实用户选文件同一路径）。
const b64 = readFileSync(FILE).toString('base64');
const setRes = await rpc('Runtime.evaluate', { returnByValue: true, awaitPromise: true, expression: `(async () => {
  const bin = atob(${JSON.stringify(b64)});
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  const f = new File([arr], 'm5-ref.png', { type: 'image/png' });
  const inp = document.querySelector('input[type=file][accept="image/*"]:not([capture])');
  if (!inp) return 'no-input';
  const dt = new DataTransfer();
  dt.items.add(f);
  inp.files = dt.files;
  inp.dispatchEvent(new Event('change', { bubbles: true }));
  return inp.files.length;
})()` });
console.log('setFile:', JSON.stringify(setRes?.result?.value || setRes).slice(0, 200));
await sleep(4000);
// 读参考区反馈＋仓库下拉选项
const state = await rpc('Runtime.evaluate', { returnByValue: true, expression: `(() => {
  const t = document.body.innerText || '';
  const idx = t.indexOf('参考图');
  const around = idx >= 0 ? t.slice(idx, idx + 220) : '(无参考图字样)';
  const selects = [...document.querySelectorAll('select')].map((s) => [...s.options].slice(0, 6).map((o) => o.textContent.trim().slice(0, 40)));
  const err = /失败|错误|无接缝|error/i.test(t) ? t.match(/[^\\n]*(失败|错误|无接缝|error)[^\\n]*/i)[0].slice(0, 120) : null;
  return { around, err, selectsWithOpts: selects.filter((o) => o.length) };
})()` });
console.log('state:', JSON.stringify(state?.result?.value, null, 1).slice(0, 1200));
const shot = await rpc('Page.captureScreenshot', { format: 'png' });
if (shot?.data) { writeFileSync('/tmp/gui-upload.png', Buffer.from(shot.data, 'base64')); console.log('screenshot: /tmp/gui-upload.png'); }
console.log('--- events:'); events.slice(0, 10).forEach((e) => console.log(e)); if (!events.length) console.log('(none)');
ws.close();
try { process.kill(-chrome.pid); } catch { /* gone */ }