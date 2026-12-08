// 零依赖小件：稳定序列化、内容寻址、时钟、脱敏。全 core 共用，只准用 node: 内置。
'use strict';
import crypto from 'node:crypto';

/** 与判据侧 stableStringify 同口径（键排序、丢弃 `__` 前缀），idemKey 与"同方法两调用者返回相等"都吃它。 */
export function stableStringify(value) {
  const seen = new WeakSet();
  const walk = (x) => {
    if (x === undefined) return '__undefined__';
    if (typeof x === 'function') return '__fn__';
    if (x === null || typeof x !== 'object') return x;
    if (seen.has(x)) return '__circular__';
    seen.add(x);
    if (Array.isArray(x)) return x.map(walk);
    const out = {};
    for (const k of Object.keys(x).sort()) if (!k.startsWith('__')) out[k] = walk(x[k]);
    return out;
  };
  return JSON.stringify(walk(value));
}

export const sha256Hex = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
export const assetIdOf = (buf) => 'sha256:' + sha256Hex(buf);
export const shortHash = (s, n = 8) => crypto.createHash('sha1').update(String(s)).digest('hex').slice(0, n);
export const randomId = (prefix, bytes = 6) => `${prefix}-${crypto.randomBytes(bytes).toString('hex')}`;

/** 幂等键：spec + seed + recipe + model 归一化哈希（§2.6 RunRecord.idemKey）。 */
export function computeIdemKey({ spec, provider, recipeSha16, model, modelSha, seed }) {
  return 'idem:' + sha256Hex(Buffer.from(stableStringify({
    kind: spec?.kind, prompt: spec?.prompt, negative: spec?.negative ?? null,
    styleRefs: spec?.styleRefs ?? [], refAssets: spec?.refAssets ?? [],
    composition: spec?.composition ?? {}, render: spec?.render ?? {},
    providerParams: spec?.providerParams ?? {},
    provider: provider ?? null, recipeSha16: recipeSha16 ?? null,
    model: model ?? null, modelSha: modelSha ?? null, seed: seed ?? null,
  }), 'utf8'));
}

export const hasOwn = (obj, p) => Object.prototype.hasOwnProperty.call(obj ?? {}, p);
export const getPath = (obj, p) => p.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
export function setPath(obj, p, v) {
  const ks = p.split('.');
  let cur = obj;
  for (const k of ks.slice(0, -1)) {
    if (cur[k] == null || typeof cur[k] !== 'object') cur[k] = {};
    cur = cur[k];
  }
  cur[ks.at(-1)] = v;
  return obj;
}
export const isPlainObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v) && !Buffer.isBuffer(v);
export const isPositiveInt = (v) => Number.isInteger(v) && v > 0;
export const isNonNegativeNumber = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;

/** 字节预算：工具返回一律"摘要 + id"，超限落 tempDir（registry 不执行 outputLimitBytes，§2.4 实测）。 */
export const byteLength = (o) => Buffer.byteLength(typeof o === 'string' ? o : JSON.stringify(o), 'utf8');

/**
 * 脱敏：任何写日志/写账的路径都要过这里。凭据值永不进日志，命中即打 `***`
 * （判据 m0_core/tools 会 grep 日志目录，命中 canary 即安全缺陷）。
 */
export function makeRedactor() {
  const secrets = new Set();
  return {
    /** 注册明文凭据（只在内存，绝不落盘）。 */
    register(secret) { if (typeof secret === 'string' && secret.length >= 6) secrets.add(secret); },
    redact(text) {
      let s = String(text ?? '');
      for (const secret of secrets) if (secret && s.includes(secret)) s = s.split(secret).join('***');
      // 兜底：形如 Authorization: Bearer xxx 的结构一律遮掉值位
      s = s.replace(/(authorization|x-api-key|api[-_]?key|token)\s*[:=]\s*([^\s,;"]+)/gi, (_m, k) => `${k}=***`);
      return s;
    },
    size() { return secrets.size; },
  };
}

import { SETTLEMENT_WORDS as LEDGER_SETTLEMENT_WORDS } from '../ledgers/vocab.mjs';
import './vocabcheck.mjs';   // 加载期词表体检（缺词即起不来，见该文件注释）

/** 结算类字段名词表（M0-12）：取自账本线 `vocab.mjs`，本项目无结算主体，出现即判红。 */
export const SETTLEMENT_WORDS = LEDGER_SETTLEMENT_WORDS;

export function findSettlementWords(names = []) {
  const hits = [];
  for (const n of names) {
    const lower = String(n).toLowerCase();
    for (const w of SETTLEMENT_WORDS) if (lower.includes(w)) hits.push(`${n}~${w}`);
  }
  return hits;
}
