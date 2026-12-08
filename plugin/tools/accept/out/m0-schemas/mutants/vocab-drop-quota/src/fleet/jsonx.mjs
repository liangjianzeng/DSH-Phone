// 截断 JSON 的宽容读取（attest 的 snippet 就是截断的，必须"读到哪算哪、读不到就说读不到"）
// ────────────────────────────────────────────────────────────────────────────
// 为什么单独一个文件：`docs/attest/*.json` 里的响应体是按 snippet 截断存的（例如
// `/customnode/getlist?mode=cache` 只留了开头几百字节），回放夹具与管理面都要处理"JSON 不完整"。
// 这里定的是一条**诚实纪律**：
//   · 完整解析成功 ⇒ 才允许下"空清单"这种结论；
//   · 解析不了 ⇒ 只能报 `shapeUntrusted`（未知），**不许**把"我读不出来"降级成"它没有"。
//   与"空清单 ≠ 没有节点"是同一条原则的两个方向。
'use strict';

/**
 * 尽量解析一个（可能被截断的）JSON 文本。
 * @returns {{obj:any|null, complete:boolean}} `complete:false` 表示只拿到前缀条目或什么都没拿到
 */
export function parseJsonPrefix(text) {
  const t = String(text ?? '');
  const start = t.indexOf('{');
  const startA = t.indexOf('[');
  const head = start < 0 ? startA : (startA < 0 || start < startA ? start : startA);
  if (head < 0) return { obj: null, complete: false };
  try { return { obj: JSON.parse(t.slice(head)), complete: true }; } catch { /* 截断，走前缀解析 */ }
  const closer = t[head] === '{' ? '}' : ']';
  let depth = 0, inStr = false, esc = false, lastTopComma = -1;
  for (let i = head; i < t.length; i++) {
    const c = t[i];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') { inStr = true; continue; }
    if (c === '{' || c === '[') depth++;
    else if (c === '}' || c === ']') {
      depth--;
      if (depth === 0) { try { return { obj: JSON.parse(t.slice(head, i + 1)), complete: false }; } catch { break; } }
    } else if (c === ',' && depth === 1) lastTopComma = i;
  }
  if (lastTopComma > head) {
    const cut = `${t.slice(head, lastTopComma + 1).replace(/,\s*$/, '')}${closer}`;
    try { return { obj: JSON.parse(cut), complete: false }; } catch { /* 降级到容器内 salvaging */ }
  }
  return { obj: null, complete: false };
}

/**
 * 在（可能截断的）文本里按 key 抢救一个容器的内容。
 * @param {string} text
 * @param {string} key 例如 `node_packs` / `models`
 * @returns {{found:boolean, complete:boolean, value:any}}
 */
export function salvageContainer(text, key) {
  const t = String(text ?? '');
  const m = new RegExp(`"${key}"\\s*:\\s*([{\[])`).exec(t);
  if (!m) return { found: false, complete: false, value: undefined };
  const open = m[1];
  const closer = open === '{' ? '}' : ']';
  const start = m.index + m[0].length - 1;
  let depth = 0, inStr = false, esc = false, end = -1, lastTopComma = -1;
  for (let i = start; i < t.length; i++) {
    const c = t[i];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') { inStr = true; continue; }
    if (c === '{' || c === '[') depth++;
    else if (c === '}' || c === ']') { depth--; if (depth === 0) { end = i; break; } }
    else if (c === ',' && depth === 1) lastTopComma = i;
  }
  if (end > 0) {
    try { return { found: true, complete: true, value: JSON.parse(t.slice(start, end + 1)) }; } catch { /* 继续 */ }
  }
  if (lastTopComma > start) {
    const cut = `${t.slice(start, lastTopComma + 1).replace(/,\s*$/, '')}${closer}`;
    try { return { found: true, complete: false, value: JSON.parse(cut) }; } catch { /* 读不出来就报读不出来 */ }
  }
  return { found: true, complete: false, value: open === '{' ? {} : [] };
}

/**
 * `"名称": {"ver": "sha"}` 形式的条目：截断前已写出的部分照样能读出来。
 * 只用于 `customnode/installed` 这类"名字→对象"的根字典，Manager 自身常被截断在值中间。
 */
export function extractVerEntries(text) {
  const out = {};
  for (const m of String(text ?? '').matchAll(/"([^"\\]+)"\s*:\s*\{\s*"ver"\s*:\s*"([^"\\]*)"/g)) out[m[1]] = { ver: m[2] };
  return out;
}

/** 统一"取数结论"：`present` 有没有这个结构、`complete` 是不是完整读到了。 */
export function readShape(bodyText, key) {
  const salvaged = salvageContainer(bodyText, key);
  if (!salvaged.found) return { present: false, complete: false, value: undefined };
  return { present: true, complete: salvaged.complete, value: salvaged.value };
}
