// Python 兼容的 JSON 规范化（配方 sha16 的**唯一**算法之家）
// ────────────────────────────────────────────────────────────────────────────
// `docs/attest/gen-geekpro-2026-12-03.json` 的 `recipe.hashDefinition` 写死了：
//   "sha256 over the API-format workflow JSON (nodes dict, sort_keys=True,
//    separators=(',',':'), ensure_ascii=False), first 16 hex chars"
//
// 两条 JS 侧必须显式补的坑，否则同一张图会算出两个 sha16、`RECIPE_DRIFT` 变成天天误报：
//  ① **`1.0` 会被 `JSON.parse` 杀成 `1`**：attest 图里 `"cfg": 1.0`、`"denoise": 1.0`
//     是 Python 写出的浮点字面量，`json.dumps` 原样回 `1.0`；JS 里 `1.0 === 1`，
//     `JSON.stringify` 只会写 `1` ⇒ 哈希必然不一致。所以**规范化必须在 JSON 文本上做**，
//     数字 token 从原文照抄（见 tokenize）；JS 对象侧要写浮点，用 `pyfloat('1.0')` 显式标记。
//  ② **键序**：Python `sort_keys=True` 按**码点**比字符串，JS 默认 `sort()` 按 UTF-16 码元。
//     纯 ASCII 键名等价，但节点 id 里出现代理对就会分叉 ⇒ 这里显式按码点排。
//
// 本文件零依赖、无 I/O；`sha16` 只在这里定义一次，别处（provider/判据/自检）一律调它。
'use strict';

import { createHash } from 'node:crypto';

/** 浮点标记：`pyfloat('1.0')` 在规范化时原样输出 `1.0`（绕开 JS 数字没有整数/浮点之分）。 */
const PYF = Symbol.for('dsh.media.pyfloat');
export function pyfloat(text) {
  const t = String(text);
  if (!/^-?(0|[1-9]\d*)(\.\d+)?([eE][-+]?\d+)?$/.test(t)) throw new Error(`pyfloat 需要十进制字面量文本，收到 ${JSON.stringify(text)}`);
  return { [PYF]: t };
}
export const isPyfloat = (v) => !!v && typeof v === 'object' && typeof v[PYF] === 'string';
/** `pyfloat` 的标记键（结构签名要认它，但不该到处复制 Symbol）。 */
export const PYFLOAT_MARK = PYF;

/**
 * 把 JSON **文本**切成 token，保留数字与字符串的**原始字面量**。
 * 只用来规范化，不做校验（校验交给 JSON.parse 对照跑一遍）。
 * @param {string} text
 */
function tokenize(text) {
  const out = [];
  let i = 0;
  const n = text.length;
  const ws = () => { while (i < n && /[\s]/.test(text[i])) i++; };
  const string = () => {
    const start = i;
    if (text[i] !== '"') throw new Error(`JSON 期望字符串，位置 ${i}`);
    i++;
    while (i < n) {
      const c = text[i];
      if (c === '\\') { i += 2; continue; }
      if (c === '"') { i++; break; }
      i++;
    }
    return text.slice(start, i); // 含引号，原样（ensure_ascii=False 时非 ASCII 是裸字符）
  };
  while (i < n) {
    ws();
    if (i >= n) break;
    const c = text[i];
    if (c === '{' || c === '}' || c === '[' || c === ']' || c === ':') { out.push({ t: c }); i++; continue; }
    if (c === ',') { out.push({ t: ',' }); i++; continue; }
    if (c === '"') { const raw = string(); out.push({ t: 'str', raw, value: JSON.parse(raw) }); continue; }
    const m = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][-+]?\d+)?/.exec(text.slice(i));
    if (m && m[0].length) { out.push({ t: 'num', raw: m[0] }); i += m[0].length; continue; }
    const lit = /^(true|false|null)/.exec(text.slice(i));
    if (lit) { out.push({ t: lit[1] }); i += lit[1].length; continue; }
    throw new Error(`JSON 非法字符 ${JSON.stringify(c)}，位置 ${i}`);
  }
  return out;
}

/** token 流 → 规范化文本（键按码点排序、无空白、数字/字符串照抄原文）。 */
function emit(tokens) {
  let p = 0;
  const peek = () => tokens[p];
  const eat = (t) => {
    const tok = tokens[p];
    if (!tok || tok.t !== t) throw new Error(`JSON 期望 ${t}，收到 ${tok ? tok.t : 'EOF'}`);
    p++;
    return tok;
  };
  const value = () => {
    const tok = peek();
    if (!tok) throw new Error('JSON 提前结束');
    if (tok.t === '{') return object();
    if (tok.t === '[') return array();
    if (tok.t === 'str') { p++; return tok.raw; }
    if (tok.t === 'num') { p++; return tok.raw; }
    if (tok.t === 'true' || tok.t === 'false' || tok.t === 'null') { p++; return tok.t; }
    throw new Error(`JSON 意外的 token：${tok.t}`);
  };
  const object = () => {
    eat('{');
    const pairs = [];
    if (peek() && peek().t !== '}') {
      for (;;) {
        const key = eat('str');
        eat(':');
        pairs.push([key.value, key.raw, value()]);
        if (peek() && peek().t === ',') { p++; continue; }
        break;
      }
    }
    eat('}');
    pairs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)); // 码点序
    const seen = new Set();
    for (const [, raw] of pairs) {
      if (seen.has(raw)) throw new Error(`JSON 有重复键 ${raw}（规范化会吞掉一份 → 哈希不可复现）`);
      seen.add(raw);
    }
    return `{${pairs.map(([, raw, v]) => `${raw}:${v}`).join(',')}}`;
  };
  const array = () => {
    eat('[');
    const items = [];
    if (peek() && peek().t !== ']') {
      for (;;) {
        items.push(value());
        if (peek() && peek().t === ',') { p++; continue; }
        break;
      }
    }
    eat(']');
    return `[${items.join(',')}]`;
  };
  const root = value();
  if (p !== tokens.length) throw new Error('JSON 尾部有多余内容');
  return root;
}

/**
 * JSON 文本 → Python `json.dumps(sort_keys=True, separators=(',',':'), ensure_ascii=False)` 等价串。
 * @param {string} text 原始 JSON 文本（数字字面量会被照抄）
 * @returns {string} 规范化串
 */
export function canonicalJsonText(text) {
  return emit(tokenize(String(text)));
}

/**
 * JS 值 → 同一规范化串。数字走 `String(n)`（整数语义），需要浮点字面量请用 `pyfloat('1.0')`。
 * @param {unknown} value
 */
export function canonicalJsonValue(value) {
  return canonicalJsonText(toJsonText(value));
}

function toJsonText(value) {
  if (isPyfloat(value)) return value[PYF];
  if (value === null || typeof value === 'boolean') return String(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error(`配方里出现 ${value}（NaN/Infinity 会让哈希不可复现，也会让超时预算静默失效）`);
    return Number.isInteger(value) ? String(value) : String(value);
  }
  if (typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(toJsonText).join(',')}]`;
  if (value instanceof Uint8Array) throw new Error('配方不接受二进制');
  if (typeof value === 'object') {
    const keys = Object.keys(value).filter((k) => value[k] !== undefined);
    keys.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${keys.map((k) => `${JSON.stringify(k)}:${toJsonText(value[k])}`).join(',')}}`;
  }
  throw new Error(`配方不接受的值类型：${typeof value}`);
}

/**
 * 带 `pyfloat` 支持的 JSON 串（提交体专用）。
 *
 * 为什么不用 `JSON.stringify`：图里 "cfg": 1.0 / "denoise": 1.0 必须是 Python 浮点形态，
 * `JSON.stringify(1.0)` 会写 `1` —— 提交的字节与配方锁的输入就不是同一份东西了。
 * 键按码点排序输出（ComfyUI 不在乎键序，但**可复现**在乎）。
 * @param {unknown} value
 * @returns {string}
 */
export function pyJsonStringify(value) {
  return toJsonText(value);
}

/**
 * 配方锁的**唯一**入口：规范化 → sha256 → 前 16 个十六进制字符。
 * @param {string|unknown} graphOrText API-format 图（JSON 文本优先，能保住 `1.0`）
 * @returns {{sha16:string, canonical:string}}
 */
export function recipeSha16(graphOrText) {
  const canonical = typeof graphOrText === 'string' ? canonicalJsonText(graphOrText) : canonicalJsonValue(graphOrText);
  const sha = createHash('sha256').update(canonical, 'utf8').digest('hex');
  return { sha16: sha.slice(0, 16), canonical };
}

/**
 * 对象版结构签名入口：把"节点集合 + 连线 + 入参形态"哈希掉，标量只留类型。
 * provider 侧用它做"提交图必须派生自注册表模板"的锁（细节见 recipe.mjs 的同名实现）。
 * @param {Object} graph
 * @returns {string}
 */
export function structureSha16Of(graph) {
  const shape = (v) => {
    if (Array.isArray(v)) return v.length === 2 && typeof v[0] === 'string' && typeof v[1] === 'number' ? `link:${v[0]}#${v[1]}` : `list:${v.map(shape).join('|')}`;
    if (isPyfloat(v)) return 'num';
    if (typeof v === 'number') return 'num';
    if (typeof v === 'string') return 'str';
    if (typeof v === 'boolean') return 'bool';
    if (v === null || v === undefined) return 'null';
    return 'obj';
  };
  const sig = {};
  for (const [id, node] of Object.entries(graph || {})) {
    sig[id] = { c: node?.class_type ?? null, i: Object.fromEntries(Object.entries(node?.inputs || {}).map(([k, val]) => [k, shape(val)])) };
  }
  return recipeSha16(sig).sha16;
}
