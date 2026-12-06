// deps_guard.mjs · M0-11 零依赖机检（design-implementation.md §3 M0-11）
// ────────────────────────────────────────────────────────────────────────────
// 对每个 bundle 目录判三件事，全部以盘上真实文件为证据（不读任何自报）：
//   ① package.json **无 `dependencies` 字段**（零运行期依赖；字段存在即违规，空对象也算——
//      口径是"字段不得存在"，值原样报出来给人看）。peerDependencies 不算 dependencies 字段
//      （那是宿主注入的声明位），但会作为 fact 带出来，不悄悄吞掉。
//   ② RUNTIME 源码**无未声明的 `@deepseek-ai/*` import**（插件不得 import 宿主未同意供给的内部）。
//      只扫运行期源码（.js/.mjs/.cjs/.ts/… 且不在 test/tools/fixtures 等目录树下）；
//      验收/测试 harness（tools/accept/**、bundle 的 test/、tools/）不在扫描面内。
//      只认四种真 import 语法（static import / import() / require() / re-export），
//      注释行与字符串里的包名**不算**（否则扫描器退化成裸 grep，误伤说明文字）。
//      **peerDep 豁免（lead 裁决 2026-12-04）**：import 的包名若声明在**同一 bundle 自己的
//      peerDependencies** 里，属"宿主供给契约"（DSH bundle 标准部署形态：宿主提供、bundle 不自带），
//      豁免——但豁免**必须作为 fact 带出**（peerProvided：文件+包名+peerDep 已声明），不许静默吞掉；
//      peerDependencies 未声明的 `@deepseek-ai/*` import **照旧违规**。包名取 specifier 前两段
//      （@scope/name）；子路径 import（pkg/sub）归到其宿主包（契约覆盖整包）。
//   ③ `files` 白名单**不含模型/媒体**（防把大体积模型/音视频塞进插件包）。
//      - files 是数组：白名单条目本身不许命中模型/媒体模式；且目录/glob 条目展开后
//        实际会随包发布的文件里不许有模型/媒体（如 files 含 "src" 而 src/models/ 下有 gguf）。
//      - files 缺省（null）：npm 会发布除 ignore 外的一切 ⇒ 改判"盘上是否真有会被发布的
//        模型/媒体文件"。files 缺省本身**不是**违规。
//      - 盘上有模型文件但没进白名单 ⇒ 不会随包发布 ⇒ 不判红（判的是"会发布什么"，不是"盘上有什么"）。
//
// 每条检查都能红：违规原文（文件:行 / 字段值 / 文件路径）逐字带回，由调用方（m0_core.mjs
// --case deps）转成断言；变异反证（种违规→必须红）也在调用方钉死。
'use strict';
import fs from 'node:fs';
import path from 'node:path';

// ── 检查③ 词表：模型/媒体模式（声明式清单，两边都能机判）──────────────────
// 目录名：任何路径段命中即算（models/、weights/ 等）。
export const MODEL_MEDIA_DIR_NAMES = Object.freeze(['models', 'model', 'weights', 'checkpoints', 'audio', 'video']);
// 扩展名：权重与音视频 blob。刻意不含图片（png/jpg/gif/svg）——icon 与小图是正常包内容；
// 音视频只收容器/编码文件，不收 .txt 元数据。
export const MODEL_MEDIA_EXTS = Object.freeze([
  '.gguf', '.safetensors', '.ckpt', '.pth', '.pt', '.onnx', '.h5', '.bin', '.npz',   // 权重
  '.wav', '.mp3', '.flac', '.ogg', '.m4a', '.aac',                                    // 音频
  '.mp4', '.mov', '.avi', '.mkv', '.webm',                                            // 视频
]);

// ── 检查② 词表：什么算"import 了宿主包"────────────────────────────────────
// 只认这四种语法形态；@deepseek-ai/ 前缀精确匹配（@deepseek-ai/foo）。
// 捕获组带回完整 specifier，供 peerDep 豁免判定包名（见 checkHostImports）。
const HOST_IMPORT_FORMS = Object.freeze([
  { form: 'static import', re: /\bimport\s+(?:[\w$*{},\s]*?\bfrom\s*)?["'](@deepseek-ai\/[^"']+)["']/g },
  { form: 'dynamic import()', re: /\bimport\s*\(\s*["'](@deepseek-ai\/[^"']+)["']/g },
  { form: 'require()', re: /\brequire\s*\(\s*["'](@deepseek-ai\/[^"']+)["']/g },
  { form: 're-export', re: /\bexport\s+(?:\*|\{[^}]*?\})\s*from\s*["'](@deepseek-ai\/[^"']+)["']/g },
]);

// 宿主包名＝specifier 前两段（@scope/name）。子路径 import（@deepseek-ai/pkg/sub）归到宿主包：
// peerDep 契约按整包计，子路径由宿主包一并供给。
function hostPkgNameOf(spec) {
  const segs = String(spec).split('/');
  return String(spec).startsWith('@') ? segs.slice(0, 2).join('/') : (segs[0] || '');
}

// ── 扫描面 ─────────────────────────────────────────────────────────────────
export const SOURCE_EXTS = Object.freeze(['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts', '.jsx', '.tsx']);
// 运行期源码扫描时跳过的目录（测试/验收/脚本 harness 不算 RUNTIME 源码）。
const SKIP_RUNTIME_DIRS = Object.freeze(['node_modules', '.git', 'test', 'tests', '__tests__', 'fixtures', 'tools', 'scripts', 'examples', 'docs', 'out', 'dist', 'coverage', 'evidence', 'runlog']);
// bundle 发现与文件枚举时跳过的目录。
const SKIP_WALK_DIRS = Object.freeze(['node_modules', '.git', 'out', 'dist', 'coverage']);

function walkFiles(dir, skipDirs) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop();
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; }
    for (const ent of ents) {
      const p = path.join(d, ent.name);
      if (ent.isDirectory()) { if (!skipDirs.includes(ent.name)) stack.push(p); }
      else out.push(p);
    }
  }
  return out.sort();
}

// 去掉"整行注释"行（trim 后以双斜杠、斜杠星、星号、星斜杠开头）：注释里的包名不是 import。
function stripCommentLines(text) {
  return text.split('\n').map((l) => (/^\s*(\/\/|\/\*|\*\/|\*)/.test(l) ? ' '.repeat(l.length) : l)).join('\n');
}

function lineOf(text, idx) {
  let n = 1;
  for (let i = 0; i < idx && i < text.length; i += 1) if (text[i] === '\n') n += 1;
  return n;
}

function isMediaPath(p) {
  const norm = String(p).replace(/\\/g, '/');
  const segs = norm.split('/').filter(Boolean);
  for (const s of segs.slice(0, -1)) if (MODEL_MEDIA_DIR_NAMES.includes(s)) return true;   // 目录段
  const last = segs[segs.length - 1] || '';
  if (MODEL_MEDIA_DIR_NAMES.includes(last)) return true;                                     // 目录条目本身（如 "models"）
  const ext = path.extname(last).toLowerCase();
  return MODEL_MEDIA_EXTS.includes(ext);
}

const globy = (s) => /[*?]/.test(s);
function globToRe(glob) {
  const esc = s => s.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  let re = '';
  for (let i = 0; i < glob.length; i += 1) {
    const c = glob[i];
    if (c === '*') { re += glob[i + 1] === '*' ? '.*' : '[^/]*'; if (glob[i + 1] === '*') i += 1; }
    else if (c === '?') re += '[^/]';
    else re += esc(c);
  }
  return new RegExp(`^${re}$`);
}

// ── 检查①：package.json 无 dependencies 字段 ───────────────────────────────
export function checkDependenciesField(pkg) {
  if (!Object.prototype.hasOwnProperty.call(pkg, 'dependencies')) {
    return { pass: true, violations: [], detail: 'package.json 无 dependencies 字段' };
  }
  const v = pkg.dependencies;
  const kind = Array.isArray(v) ? 'array' : (v === null ? 'null' : typeof v);
  return {
    pass: false,
    violations: [`dependencies 字段存在（${kind}）：${JSON.stringify(v)}`],
    detail: `dependencies 字段存在，值=${JSON.stringify(v)}`,
  };
}

// ── 检查②：RUNTIME 源码无未声明的 @deepseek-ai/* import ─────────────────────
// peerDep 豁免（lead 裁决 2026-12-04）：import 的包名在同一 bundle 的 peerDependencies 里声明过
// ⇒ 宿主供给契约，豁免但必须作为 fact 带出（peerProvided，文件+包名+peerDep 已声明，不许静默吞）；
// 未声明 ⇒ 照旧违规。豁免只影响"声明过的包"，不是 blanket pass。
// @param {string[]} [peerDepNames] 该 bundle 自己的 peerDependencies 键（guardBundle 传入）
export function checkHostImports(dir, peerDepNames = []) {
  const peerSet = new Set(Array.isArray(peerDepNames) ? peerDepNames : []);
  const files = walkFiles(dir, SKIP_RUNTIME_DIRS).filter((f) => SOURCE_EXTS.includes(path.extname(f).toLowerCase()));
  const violations = [];
  const peerProvided = [];
  for (const f of files) {
    let text;
    try { text = stripCommentLines(fs.readFileSync(f, 'utf8')); } catch { continue; }
    const rel = path.relative(dir, f).replace(/\\/g, '/');
    const lines = text.split('\n');
    for (const { form, re } of HOST_IMPORT_FORMS) {
      re.lastIndex = 0;
      for (const m of text.matchAll(re)) {
        const line = lineOf(text, m.index);
        const pkgName = hostPkgNameOf(m[1]);
        if (peerSet.has(pkgName)) {
          peerProvided.push(`${rel}:${line} [${form}] ${pkgName} ⇒ peerDependencies 已声明（宿主供给，豁免）`);
        } else {
          const snippet = String(m[0]).replace(/\s+/g, ' ').slice(0, 120);
          violations.push(`${rel}:${line} [${form}] ${lines[line - 1].trim()} ⇒ 命中 "${snippet}"`);
        }
      }
    }
  }
  const peerNote = peerProvided.length
    ? `；另有 peer-provided ${peerProvided.length} 处（peerDependencies 声明、宿主供给、豁免）：${peerProvided.join('; ')}`
    : '';
  return violations.length
    ? { pass: false, violations, peerProvided, scanned: files.length, detail: `扫了 ${files.length} 个运行期源码文件，命中 ${violations.length} 处未在 peerDependencies 声明的 @deepseek-ai/* import${peerNote}` }
    : { pass: true, violations, peerProvided, scanned: files.length, detail: `扫了 ${files.length} 个运行期源码文件（test/tools/fixtures 不计入），0 处未声明的 @deepseek-ai/* import${peerNote}` };
}

// ── 检查③：files 白名单不含模型/媒体 ───────────────────────────────────────
export function checkMediaShipping(dir, pkg) {
  const all = walkFiles(dir, SKIP_WALK_DIRS).map((f) => path.relative(dir, f).replace(/\\/g, '/'));
  const filesArr = pkg.files;
  let mode, shipped;
  const violations = [];
  if (!Array.isArray(filesArr)) {
    // files 缺省：npm 发布除 ignore 外的一切 ⇒ 盘上所有文件都会随包发布。
    // 缺省本身不是违规；判的是盘上是否真有模型/媒体会被发出去。
    mode = 'ship-everything';
    shipped = all;
  } else {
    mode = 'whitelist';
    shipped = new Set(['package.json']);                 // npm 恒发布 package.json
    for (const raw of filesArr) {
      const entry = String(raw).replace(/\\/g, '/').replace(/\/+$/, '');
      if (!entry) continue;
      if (isMediaPath(entry)) violations.push(`files 白名单条目 "${raw}" 命中模型/媒体模式`);
      const abs = path.join(dir, entry);
      if (globy(entry)) {
        const re = globToRe(entry);
        for (const f of all) if (re.test(f)) shipped.add(f);
      } else if (fs.existsSync(abs) && fs.statSync(abs).isDirectory()) {
        for (const f of all) if (f === entry || f.startsWith(`${entry}/`)) shipped.add(f);
      } else if (fs.existsSync(abs)) {
        shipped.add(entry);
      }
      // 白名单里写了但盘上不存在的条目：npm 静默忽略，不构成发布，也不在此判红（不是模型/媒体才继续）。
    }
  }
  for (const f of [...shipped].sort()) {
    if (isMediaPath(f)) violations.push(`会随包发布模型/媒体文件：${f}（mode=${mode}）`);
  }
  const shippedList = [...shipped];
  return {
    pass: violations.length === 0,
    violations,
    mode,
    detail: violations.length
      ? `files=${mode}，命中 ${violations.length} 处：${violations.slice(0, 3).join('; ')}${violations.length > 3 ? ' …' : ''}`
      : `files=${mode}（会发布 ${shippedList.length} 个文件），白名单与发布集均无模型/媒体`,
  };
}

// ── 单 bundle 总检 ─────────────────────────────────────────────────────────
/** @returns {{dir,name,pkgName,peerDeps,checks:{depsField,hostImports,media}}} 读不到/坏 JSON 直接抛（调用方转红）。 */
export function guardBundle(dir) {
  const pkgPath = path.join(dir, 'package.json');
  let raw;
  try { raw = fs.readFileSync(pkgPath, 'utf8'); } catch (e) { throw new Error(`读不到 ${pkgPath}：${e.message}`); }
  let pkg;
  try { pkg = JSON.parse(raw); } catch (e) { throw new Error(`${pkgPath} 不是合法 JSON：${e.message}`); }
  // 检查②的豁免只看**该 bundle 自己的** peerDependencies（lead 裁决 2026-12-04）：
  // 别的 bundle 声明过不算数——豁免是"宿主与这个 bundle 之间的供给契约"。
  const peerDepNames = pkg.peerDependencies && typeof pkg.peerDependencies === 'object'
    ? Object.keys(pkg.peerDependencies)
    : [];
  return {
    dir,
    name: path.basename(dir),
    pkgName: pkg.name ?? '(无名)',
    peerDeps: peerDepNames,
    checks: {
      depsField: checkDependenciesField(pkg),
      hostImports: checkHostImports(dir, peerDepNames),
      media: checkMediaShipping(dir, pkg),
    },
  };
}

// ── bundle 发现 ─────────────────────────────────────────────────────────────
/** bundle 标记＝package.json 里有 dsh.bundle.patch，或目录里有 cordis.patch.yml（两者任一）。
 *  只有 package.json 的目录（如 spikes/*、仓库根）不是 bundle，不进扫描面。 */
export function discoverBundles(root) {
  const out = [];
  const visit = (d) => {
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const ent of ents) {
      if (!ent.isDirectory() || SKIP_WALK_DIRS.includes(ent.name)) continue;
      const sub = path.join(d, ent.name);
      const pkgPath = path.join(sub, 'package.json');
      if (!fs.existsSync(pkgPath)) { visit(sub); continue; }
      let pkg = null;
      try { pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')); } catch { pkg = null; }
      const isBundle = Boolean(pkg) && Boolean(
        (pkg.dsh && pkg.dsh.bundle && pkg.dsh.bundle.patch) || fs.existsSync(path.join(sub, 'cordis.patch.yml')),
      );
      if (isBundle) out.push({ dir: sub, name: ent.name, pkg });
      else visit(sub);   // 不是 bundle 就继续往深里找（bundle 可以嵌套）
    }
  };
  visit(root);
  return out.sort((a, b) => a.name.localeCompare(b.name));
}
