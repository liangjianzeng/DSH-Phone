#!/usr/bin/env node
// fleet 的**静态边界审计**（独立脚本，`node dsh-media-core/src/fleet/boundary.mjs`）
// ────────────────────────────────────────────────────────────────────────────
// 为什么单独成文件、而且**绝不 import 被测模块**（lead 裁定 2026-12-04）：
//   判据的成立不能依赖被测物崩。上一版这条检查写在 selfcheck 里，靠"越界 import 导致模块加载失败"
//   触发 —— 只能抓到"恰好崩"的那些。越界对象如果是一个**能正常加载**的文件（兄弟 lane 的纯函数、
//   `tools/accept/lib/` 里一个无副作用模块），加载不失败 ⇒ 这条检查静默不响。
//   而我们要防的恰恰是"合法但越界"。
//
// 所以这里只做纯文本扫描：读文件、剥注释（带字符串状态机，`'http://x'` 不会被误当注释）、扫规则。
// 配套两条反证（永久放在 selfcheck 里，不是一次性手工变异）：
//   · 注入一个能加载的越界 import（`../core/util.mjs`）⇒ 必须红；
//   · 注入一个合法 import（`../providers/capabilities.mjs` + `node:fs`）⇒ 不许误伤。
'use strict';
import { readFileSync, readdirSync } from 'node:fs';

/** 生产模块可用的 node 内置（零外部依赖 = 可被插件 core 直接吃）。 */
export const NODE_BUILTINS_PROD = Object.freeze(['node:fs']);
/** 自检/脚本类文件额外允许（测试要断言、要起子进程跑本脚本）。 */
export const NODE_BUILTINS_TEST = Object.freeze(['node:fs', 'node:assert/strict', 'node:path', 'node:child_process']);
/** 允许跨目录复用的三件套：词表之家、出口规则表、鉴权描述归一。别的 lane 一律不许 import。 */
export const PARENT_ALLOWED = Object.freeze(['../ledgers/', '../worker/egress.mjs', '../providers/capabilities.mjs']);
/** 验收适配层（`src/accept-impl/fleet.mjs`）只准吃 fleet 目录。 */
export const ADAPTER_ALLOWED = Object.freeze(['../fleet/']);
/** 至少要扫到这么多文件，否则本条机检已经哑了（目录改名/漏扫都会悄悄零命中）。 */
export const MIN_SCANNED = 10;
/** 提到这个头就必须同时写清"我们拒发/抛"（§13-1：档位由服务端 config.ini 决定，客户端塞了也没用还误导人）。 */
const DANGER_HEADER = /Security-Level/i;
const REJECT_WORDS = /抛|拒绝|不许|禁止|reject|throw|rethrow|deny/i;

const TESTISH = (name) => /selfcheck|selftest|boundary|check/i.test(name);

/**
 * 剥注释但**保留行列结构**（注释替换成空格）：
 * 带最小字符串状态机，避免把 `'http://127.0.0.1:8188'`、模板串里的 `//` 当行注释吃掉后半行。
 * @param {string} src
 * @returns {string}
 */
export function stripComments(src) {
  const out = [];
  let i = 0;
  let mode = 'code';      // code | line | block | sq | dq | tpl
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (mode === 'code') {
      if (c === '/' && n === '/') { out.push(' ', ' '); mode = 'line'; i += 2; continue; }
      if (c === '/' && n === '*') { out.push(' ', ' '); mode = 'block'; i += 2; continue; }
      if (c === "'") { mode = 'sq'; out.push(c); i++; continue; }
      if (c === '"') { mode = 'dq'; out.push(c); i++; continue; }
      if (c === '`') { mode = 'tpl'; out.push(c); i++; continue; }
      out.push(c); i++; continue;
    }
    if (mode === 'line') {
      if (c === '\n') { mode = 'code'; out.push('\n'); i++; continue; }
      out.push(' '); i++; continue;
    }
    if (mode === 'block') {
      if (c === '*' && n === '/') { out.push(' ', ' '); mode = 'code'; i += 2; continue; }
      out.push(c === '\n' ? '\n' : ' '); i++; continue;
    }
    // 字符串/模板串内部：原样保留，只处理转义与结束符（模板串里的 ${} 当普通文本处理，够用）
    const quote = mode === 'sq' ? "'" : mode === 'dq' ? '"' : '`';
    if (c === '\\') { out.push(c, n ?? ''); i += 2; continue; }
    if (c === quote) { mode = 'code'; out.push(c); i++; continue; }
    out.push(c); i++;
  }
  return out.join('');
}

/** 从代码文本里取 import/export-from/require 的模块说明符（含 `import('x')`）。 */
function specsOf(code) {
  const specs = [];
  for (const m of code.matchAll(/\bfrom\s+['"]([^'"]+)['"]/g)) specs.push(m[1]);
  for (const m of code.matchAll(/\bimport\s*\(\s*['"]([^'"]+)['"]/g)) specs.push(m[1]);
  for (const m of code.matchAll(/\brequire\s*\(\s*['"]([^'"]+)['"]/g)) specs.push(m[1]);
  return specs;
}

/**
 * 审计一批文件（纯函数：selfcheck 用它跑反证夹具，不碰真文件）。
 * @param {Array<{name:string, src:string, kind?:'prod'|'test'|'adapter'}>} files
 * @returns {{problems:string[], scanned:number}}
 */
export function auditFiles(files, { minScanned = 0 } = {}) {
  const problems = [];
  // 下限检查放在这里（而不是只放在读盘的 auditBoundary 里），是为了让它**可被反证**：
  // 自检能喂一批"太少"的文件进来，验证这条真会响 —— 不能验证的机检等于没有机检。
  if (files.length < minScanned) problems.push(`只扫到 ${files.length} 个文件（下限 ${minScanned}）⇒ 本条机检已哑，目录被改名或漏扫`);
  for (const f of files) {
    const kind = f.kind || (TESTISH(f.name) ? 'test' : 'prod');
    const code = stripComments(f.src);
    const specs = specsOf(code);
    const allowParent = kind === 'adapter' ? ADAPTER_ALLOWED : PARENT_ALLOWED;
    const builtins = kind === 'test' ? NODE_BUILTINS_TEST : NODE_BUILTINS_PROD;
    for (const spec of specs) {
      if (spec.startsWith('./') || spec === '.' || spec === '..') continue;                   // 目录内互引
      if (spec.startsWith('node:')) {
        if (!builtins.includes(spec)) problems.push(`${f.name}: 意外的 node 内置 ${spec}（core 必须零外部依赖，且测试专用件不许进生产模块）`);
        continue;
      }
      if (allowParent.some((p) => spec === p || spec.startsWith(p))) continue;
      problems.push(`${f.name}: 越界 import ${spec}`);
    }
    if (/(^|[^.\w])fetch\s*\(/m.test(code) && !/globalThis\.fetch/.test(code)) {
      problems.push(`${f.name}: 直接调 fetch ⇒ 绕过注入 transport 与出口规则表（出口只准走 transport，且先过 gate.evaluate）`);
    } else if (/(^|[^.\w])fetch\s*\(/m.test(code)) {
      problems.push(`${f.name}: 既写了 globalThis.fetch 又出现裸调用 —— 取用 fetch 的位置必须唯一（本条文案故意不写那个函数名带括号，否则扫描器会咬到自己）`);
    }
    if (/(^|[^.\w])require\s*\(\s*['"]/.test(code)) problems.push(`${f.name}: require() 混进 ESM`);
    if (/@deepseek-ai\//.test(code)) problems.push(`${f.name}: 依赖宿主包（core 必须零运行期依赖）`);
    if (DANGER_HEADER.test(code) && !REJECT_WORDS.test(code)) {
      problems.push(`${f.name}: 提到 Security-Level 却没写拒绝语义（§13-1：档位由服务端 config.ini 决定，客户端塞这个头只会误导人）`);
    }
  }
  return { problems, scanned: files.length };
}

/** 读盘并审计 fleet 目录 + 验收适配层。 */
export function auditBoundary({ fleetDir, adapterFile } = {}) {
  const dir = fleetDir || new URL('.', import.meta.url);
  const adapter = adapterFile || new URL('../accept-impl/fleet.mjs', import.meta.url);
  const files = [];
  for (const name of readdirSync(dir)) {
    if (!String(name).endsWith('.mjs')) continue;
    files.push({ name, src: readFileSync(new URL(name, dir), 'utf8'), kind: TESTISH(name) ? 'test' : 'prod' });
  }
  try { files.push({ name: 'accept-impl/fleet.mjs', src: readFileSync(adapter, 'utf8'), kind: 'adapter' }); }
  catch { files.push({ name: 'accept-impl/fleet.mjs', src: '', kind: 'adapter', missing: true }); }
  const { problems, scanned } = auditFiles(files, { minScanned: MIN_SCANNED });
  const missing = files.filter((f) => f.missing).map((f) => f.name);
  if (missing.length) problems.push(`适配层没扫到：${missing.join(', ')}（不存在也要响，别当"没有就不查"）`);
  // 出口必须真的过门：这两条是"注入 transport 不许被绕过"的最低可机检形状
  const idx = files.find((f) => f.name === 'index.mjs');
  if (!idx) problems.push('没有 index.mjs（契约面）—— 装配点找不到入口，本条检查无从成立');
  else {
    const code = stripComments(idx.src);
    if (!/gate\.evaluate\(/.test(code)) problems.push('index.mjs: transport 没有先过 egress 规则表（gate.evaluate）');
    if (!/globalThis\.fetch/.test(code)) problems.push('index.mjs: 取用 fetch 的唯一位置不见了（离线模式不许默认碰网）');
  }
  return { problems, scanned, files: files.map((f) => f.name) };
}

// ── CLI ───────────────────────────────────────────────────────────────────────
if (import.meta.url === `file://${process.argv[1]}`) {
  const r = auditBoundary();
  for (const p of r.problems) process.stdout.write(`FAIL 边界纪律 — ${p}\n`);
  if (!r.problems.length) process.stdout.write(`ok   边界纪律：零越界 import、零裸 fetch、零宿主依赖，出口都过规则表\n`);
  process.stdout.write(`\nsummary: scanned=${r.scanned} problems=${r.problems.length}\n`);
  process.stdout.write(`verdict:${r.problems.length ? 'fail' : 'pass'}\n`);
  process.exit(r.problems.length ? 1 : 0);
}
