/**
 * 词表加载期机判（lead 2026-12-04 裁：把这类校验提到加载期）。
 *
 * 为什么要这么干：`EXTERNAL_ID_KINDS is not defined` 那种 bug 藏在**兜底分支**里（只有账本没接上、
 * 走 core 自己那条 `updateRun` 时才执行），正常运行与常规用例都撞不到它 —— 靠测试测不出来，
 * 因为触发它需要先崩一次。把"词表必须引到"变成 import 期的硬条件，缺词就整个模块起不来，
 * 红因直接指向"词没发下来"，而不是等到生产路径上冒出一个 ReferenceError。
 *
 * 只吃 `ledgers/vocab.mjs` 一个来源（§1 单向依赖：core 是消费方，不 own 词表）。
 */
import * as VOCAB from '../ledgers/vocab.mjs';

/** core 侧实际消费的词表：名字 → 期望形状（'array' = 非空数组；'fn' = 函数；'map' = 非空对象）。 */
const REQUIRED = Object.freeze({
  RUN_STATES: 'array',
  TERMINAL_STATES: 'array',
  STATE_TRANSITIONS: 'map',
  CANCEL_MODES: 'array',
  CANCELLED_BY: 'array',
  EXTERNAL_ID_KINDS: 'array',
  FAILURE_CODES: 'array',
  STAT_KINDS: 'array',
  PHYSICAL_COLUMNS: 'array',
  SETTLEMENT_WORDS: 'array',
  LEASE_TIERS: 'array',
  USAGE_FIELDS: 'array',
  USAGE_SOURCES: 'array',
  CACHE_REPLAY_RULE: 'string',
  SEQ_PREFIX: 'string',
  seqKey: 'fn',
});

/**
 * @param {string[]} [names] 只验子集（默认全表）
 * @returns {typeof VOCAB} 原样返回，方便调用方顺手取词
 */
export function assertVocabLoaded(names = Object.keys(REQUIRED)) {
  const missing = [];
  for (const n of names) {
    const want = REQUIRED[n];
    if (!want) throw new Error(`vocabcheck 自检失败：要求了一个没登记的词表项 '${n}'（要用作准入依据就先在 REQUIRED 里写清形状）`);
    const v = VOCAB[n];
    if (v === undefined) { missing.push(`${n}=未导出`); continue; }
    if (want === 'array' && (!Array.isArray(v) || !v.length)) missing.push(`${n}=不是非空数组`);
    if (want === 'map' && (!v || typeof v !== 'object' || !Object.keys(v).length)) missing.push(`${n}=不是非空对象`);
    if (want === 'fn' && typeof v !== 'function') missing.push(`${n}=不是函数`);
    if (want === 'string' && (typeof v !== 'string' || !v)) missing.push(`${n}=不是非空字符串`);
  }
  if (missing.length) {
    throw new Error(`VOCAB_UNKNOWN：词表之家缺项或形状不符 —— ${missing.join(', ')}（唯一之家 src/ledgers/vocab.mjs；core 侧不许自备兜底词表）`);
  }
  // 交叉不变量：终态必须是状态集的子集，且每个 state 的迁移目标也必须存在
  const states = new Set(VOCAB.RUN_STATES);
  for (const [from, targets] of Object.entries(VOCAB.STATE_TRANSITIONS)) {
    if (!states.has(from)) throw new Error(`VOCAB_UNKNOWN：STATE_TRANSITIONS 有未知起点 '${from}'`);
    for (const t of targets) if (!states.has(t)) throw new Error(`VOCAB_UNKNOWN：STATE_TRANSITIONS[${from}] 指向未知 state '${t}'`);
  }
  for (const t of VOCAB.TERMINAL_STATES) if (!states.has(t)) throw new Error(`VOCAB_UNKNOWN：TERMINAL_STATES 含未知 state '${t}'`);
  return VOCAB;
}

// import 期就跑：任何 core 文件 `import './vocabcheck.mjs'` 即触发全表体检
assertVocabLoaded();
