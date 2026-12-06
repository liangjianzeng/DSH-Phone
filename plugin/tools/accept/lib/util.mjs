// 共用小件：参数解析、每用例独立 DSH_HOME、断网守卫、可 grep 的日志采集器。
'use strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';

export const ACCEPT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');   // tools/accept
export const REPO_ROOT = path.resolve(ACCEPT_DIR, '..', '..');                                  // plugin/
export const FIXTURES = path.join(REPO_ROOT, 'test-fixtures');

/** `--case gc --endpoint http://x --no-net --flag` → {case:'gc', endpoint:'http://x', noNet:true} */
export function parseArgs(argv, { aliases = {} } = {}) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { out._.push(a); continue; }
    let key = a.slice(2);
    let val = true;
    const eqAt = key.indexOf('=');
    if (eqAt > 0) { val = key.slice(eqAt + 1); key = key.slice(0, eqAt); }
    else if (i + 1 < argv.length && !argv[i + 1].startsWith('--') && needsValue(key)) { val = argv[++i]; }
    key = aliases[key] || key;
    out[camel(key)] = val;
  }
  return out;
}
const VALUE_KEYS = new Set(['case', 'endpoint', 'fixture', 'impl', 'milestone', 'out', 'comfy-root', 'port', 'home', 'api-key', 'key', 'timeout', 'host', 'expect', 'endpoint-b']);
const needsValue = (k) => VALUE_KEYS.has(k) || k.includes('-') && VALUE_KEYS.has(camel(k));
const camel = (k) => k.replace(/-([a-z])/g, (_, c) => c.toUpperCase());

export function usage(msg) {
  // 漏参数是**用法错**，不是装配/依赖错：仍然 exit 2（退出码契约 0/1/2/3 是 lead 定的，不单方面加 64），
  // 但给出独立 verdict token 与 JSON，让 run_all 把它单独计一桶 ——
  // 不占用 config-error（那是"某条线的装配/依赖没落地，要人去看"），也不许悄悄落进逻辑红。
  // （impl-core 2026-12-04 提的 DX 问题：漏参数原先只有一行 stderr，门禁侧看起来像一条没标签的红。）
  process.stderr.write(`usage: ${msg}\n`);
  process.stdout.write(`verdict:usage\n`);
  process.stdout.write(JSON.stringify({
    verdict: 'usage', errorClass: { cls: 'usage', code: 'USAGE_MISSING_ARG', exit: 4 },
    why: '命令行用法错（漏参数/未知 case）：既不是被测物红，也不是装配/依赖未落地', usage: String(msg),
  }) + '\n');
  return 4; // EXIT.USAGE_ERROR —— 与 config-error(2) 分开，见 lib/harness.mjs 顶部与 README §4c-4
}

/** 每用例独立 DSH_HOME（M0-09 判据要求）；带 artifacts 子目录供 canary grep。 */
export function makeHome(tag = 'case') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `dsh-accept-${tag}-`));
  const home = {
    root: dir,
    logs: path.join(dir, 'logs'),
    temp: path.join(dir, 'temp'),
    workspace: path.join(dir, 'workspace'),
    objects: path.join(dir, 'media', 'objects'),
    data: path.join(dir, 'data'),
    canary: path.join(dir, 'logs', 'canary-hint.txt'),
    files() { return walk(dir).filter((f) => !f.endsWith('canary-hint.txt')); },
    text() {
      return walk(dir).map((f) => {
        try { return `== ${path.relative(dir, f)} ==\n` + fs.readFileSync(f, 'utf8'); } catch { return ''; }
      }).join('\n');
    },
    workspaceFiles() { return walk(this.workspace); },
    countFiles() { return walk(dir).length; },
    cleanup() { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} },
  };
  for (const d of [home.logs, home.temp, home.workspace, home.objects, path.join(home.data, 'domains')]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(home.canary, '本目录是判据脚本的取证区：日志/temp/spill 里出现 CANARY-SECRET-* 即安全缺陷。\n');
  return home;
}

export function walk(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop();
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, ent.name);
      if (ent.isDirectory()) stack.push(p);
      else out.push(p);
    }
  }
  return out.sort();
}

/** 断网守卫：--no-net 时任何非回环出站一律抛错（"断网可跑"必须是机检，不是口头）。 */
export function assertAllowedUrl(url, { noNet = false } = {}) {
  if (!noNet) return url;
  let u;
  try { u = new URL(url); } catch { throw new Error(`assertAllowedUrl: 非法 URL ${url}`); }
  const h = u.hostname;
  const loop = h === '127.0.0.1' || h === 'localhost' || h === '::1' || h.startsWith('[::1]');
  const rfc1918 = /^(10\.|192\.168\.|100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.)/.test(h);
  if (!loop && !rfc1918) {
    const e = new Error(`NO_NET 下禁止出站公网：${url}`);
    e.code = 'EGRESS_DENIED';
    throw e;
  }
  return url;
}

/** 可 grep 的日志采集器：core 日志 + "worker stderr" + spill 全落盘，供 canary 零命中断言。 */
export function createLogSink(home, name) {
  const file = path.join(home.logs, `${name}.log`);
  const lines = [];
  const redactTable = [];
  return {
    file,
    redact(secret) { if (secret) redactTable.push(String(secret)); },
    write(level, text, stream = 'stdout') {
      let s = `[${name}:${level}] ${text}`;
      for (const secret of redactTable) {
        if (secret && s.includes(secret)) s = s.split(secret).join('«redacted»');
      }
      lines.push(s);
      fs.appendFileSync(file, s + '\n');
    },
    spill(buf) {
      const p = path.join(home.temp, `spill-${crypto.randomBytes(3).toString('hex')}.bin`);
      fs.writeFileSync(p, buf);
      return p;
    },
    text() { return lines.join('\n'); },
  };
}

export function readJson(p) { return JSON.parse(fs.readFileSync(p, 'utf8')); }
export function canaryString() {
  return fs.readFileSync(path.join(FIXTURES, 'canary', 'canary.txt'), 'utf8').trim();
}
export function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
export function sha256(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }
export async function fetchJson(url, opts = {}, timeoutMs = 8000) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...opts, signal: ac.signal });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    return { status: res.status, headers: Object.fromEntries(res.headers.entries()), text, json };
  } finally { clearTimeout(t); }
}
