// 判据侧的**唯一取词口**（Lane A · 验收基座）
// ────────────────────────────────────────────────────────────────────────────
// 2026-12-04 lead 裁决：harness 不许发明词表里没有的枚举值。今天已经两次因为
// "某层自己造了个词"浪费回合（我这条就是：断言 `state==='worker_lost'`，而 §2.6 的
// RUN_STATES 里根本没有这个词 —— worker 掉线是**观测/失败事实**，不是生命周期状态）。
//
// 所以：判据里用到的 state / kind / outcome / cancelledBy / dispatch / usageSource…
// 一律经 `V.*` 取，**词不在唯一词表之家（dsh-media-core/src/ledgers/vocab.mjs）里
// 就抛 VOCAB_UNKNOWN → 跑器 exit 2（判 harness 红）**，比误伤被测好得多。
// code / taxonomy 这类 vocab 里还没有清单的，用 `V.knownWord()` 兜底：必须在基底源码里
// 出现过，否则同样红 —— 总之不许判据单方面造词。
'use strict';
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT } from './util.mjs';
import {
  STAT_KINDS, USAGE_FIELDS, USAGE_SOURCES, PHYSICAL_COLUMNS, SETTLEMENT_WORDS,
  RUN_STATES, TERMINAL_STATES, STATE_TRANSITIONS, EXTERNAL_ID_KINDS, DISPATCHES,
  LEASE_TIERS, CANCEL_MODES, CANCELLED_BY, PRE_SUBMIT_REJECT_CODES, NON_GENERATIVE_TAXA,
  LICENSE_USAGE, MIN_SAMPLES, FPYR_TARGET, FAILURE_CODES,
  WORKER_LOST_CAUSES, SERVICE_TYPES, SERVICE_MODES, SERVICE_STATES, REACHABLE_FROM,
  MANAGER_FAMILIES, ABSENCE_STATES, ATTEST_VERDICTS, ATTEST_NOTES, FLEET_CODES, RUN_FIELDS,
} from '../../../dsh-media-core/src/ledgers/vocab.mjs';
// M1 准入相关的词也有"之家"：观测四级链与两个观测态定义在基底，判据一律 import，不在本文件另立名字。
import { OBSERVATION_LEVELS as _OBS_LEVELS } from '../../../dsh-media-core/src/admission/observe.mjs';
import { ADMISSION_STATES as _ADM_STATES } from '../../../dsh-media-core/src/core/admission.mjs';

export const OBSERVATION_LEVELS = Object.freeze([..._OBS_LEVELS]);
export const ADMISSION_STATES = Object.freeze([..._ADM_STATES]);

export {
  STAT_KINDS, USAGE_FIELDS, USAGE_SOURCES, PHYSICAL_COLUMNS, SETTLEMENT_WORDS,
  RUN_STATES, TERMINAL_STATES, STATE_TRANSITIONS, EXTERNAL_ID_KINDS, DISPATCHES,
  LEASE_TIERS, CANCEL_MODES, CANCELLED_BY, PRE_SUBMIT_REJECT_CODES, NON_GENERATIVE_TAXA,
  LICENSE_USAGE, MIN_SAMPLES, FPYR_TARGET, FAILURE_CODES,
  WORKER_LOST_CAUSES, SERVICE_TYPES, SERVICE_MODES, SERVICE_STATES, REACHABLE_FROM,
  MANAGER_FAMILIES, ABSENCE_STATES, ATTEST_VERDICTS, ATTEST_NOTES, FLEET_CODES, RUN_FIELDS,
};

/** 唯一词表之家在仓库里的位置（门禁与自检都按这个路径读）。 */
export const VOCAB_FILE = 'dsh-media-core/src/ledgers/vocab.mjs';

function unknown(kind, value, list) {
  const e = new Error(`判据在用不存在的词：${kind}='${value}' 不在 ${VOCAB_FILE} 的清单里（可选：${(list || []).join(', ') || ' vocab 无此清单'}）`);
  e.code = 'VOCAB_UNKNOWN';
  e.vocab = { kind, value, known: list || [] };
  return e;
}
const pick = (kind, list) => (v) => {
  if (!list.includes(v)) throw unknown(kind, v, list);
  return v;
};

/** 判据取词口。取不到即 VOCAB_UNKNOWN（配置错误，exit 2），绝不静默放过。 */
export const V = {
  state: pick('state', RUN_STATES),
  terminalState: pick('terminalState', TERMINAL_STATES),
  kind: pick('kind', STAT_KINDS),
  usageField: pick('usageField', USAGE_FIELDS),
  usageSource: pick('usageSource', USAGE_SOURCES),
  externalIdKind: pick('externalIdKind', EXTERNAL_ID_KINDS),
  dispatch: pick('dispatch', DISPATCHES),
  leaseTier: pick('leaseTier', LEASE_TIERS),
  cancelMode: pick('cancelMode', CANCEL_MODES),
  cancelledBy: pick('cancelledBy', CANCELLED_BY),
  preSubmitRejectCode: pick('preSubmitRejectCode', PRE_SUBMIT_REJECT_CODES),
  column: pick('column', PHYSICAL_COLUMNS),
  license: pick('license', LICENSE_USAGE),
  /** vocab 里还没有清单的 code/taxonomy/rule：必须在**基底源码**里出现过才算存在。 */
  knownWord(v, { of = 'code' } = {}) {
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(String(v))) throw unknown(of, v, ['须是字母数字下划线']);
    if (!knownWordsInBase().has(String(v))) {
      const e = new Error(`判据在用基底里查无此词：${of}='${v}'（${VOCAB_FILE} 与 dsh-media-core/src/** 里都没出现过 → 要么基底补词，要么判据别造词）`);
      e.code = 'VOCAB_UNKNOWN';
      e.vocab = { kind: of, value: v, known: [] };
      throw e;
    }
    return v;
  },
  /** §2.6 的 FailureCode（含 2026-12-04 lead 批准的 WORKER_LOST）：越枚举一律 VOCAB_UNKNOWN。 */
  failureCode: pick('failure.code', FAILURE_CODES),
  workerLostCause: pick('recovery.workerLostCause', WORKER_LOST_CAUSES),
  // ── M1（fleet / Manager / attest）：一律从唯一词表之家取 ──
  serviceType: pick('service.type', SERVICE_TYPES),
  serviceMode: pick('service.mode', SERVICE_MODES),
  serviceState: pick('service.state', SERVICE_STATES),
  reachableFrom: pick('reachableFrom', REACHABLE_FROM),
  managerFamily: pick('managerFamily', MANAGER_FAMILIES),
  absenceState: pick('absenceState', ABSENCE_STATES),
  attestVerdict: pick('attestVerdict', ATTEST_VERDICTS),
  attestNote: pick('attestNote', ATTEST_NOTES),
  fleetCode: pick('fleet.code', FLEET_CODES),
  runField: pick('runField', RUN_FIELDS),
  /** 观测四级链（nvml → nvidia-smi → comfy-system_stats → unobserved）：顺序与字面量都由基底给。 */
  observationLevel: pick('observation.level', OBSERVATION_LEVELS),
  /** 观测态两值 observed/unobserved：第三态一律 VOCAB_UNKNOWN。 */
  admissionState: pick('admission.state', ADMISSION_STATES),
  taxonomy(v) { return V.knownWord(v, { of: 'taxonomy' }); },
  rule(v) { return V.knownWord(v, { of: 'rule' }); },
  /** 只做存在性核对（断言里已经写成字面量时用它兜一层）。 */
  assertState(v) { return V.state(v); },
};

let _baseWords = null;
/** 基底（唯一词表之家 + 账本 + core 内核）里出现过的所有标识符/字符串词。 */
export function knownWordsInBase() {
  if (_baseWords) return _baseWords;
  const words = new Set();
  const roots = ['dsh-media-core/src'];
  const walk = (dir) => {
    const abs = path.join(REPO_ROOT, dir);
    if (!fs.existsSync(abs)) return;
    for (const ent of fs.readdirSync(abs, { withFileTypes: true })) {
      const r = `${dir}/${ent.name}`;
      if (ent.isDirectory()) { if (ent.name !== 'node_modules') walk(r); continue; }
      if (!/\.(mjs|js|ts)$/.test(ent.name)) continue;
      const text = fs.readFileSync(path.join(REPO_ROOT, r), 'utf8');
      for (const m of text.matchAll(/'([A-Za-z][A-Za-z0-9_.-]*)'|`([A-Za-z][A-Za-z0-9_.-]*)`|\b([A-Z][A-Z0-9_]{2,})\b|\b([a-z][a-z0-9_]{3,})\b/g)) {
        const w = m[1] || m[2] || m[3] || m[4];
        if (w) words.add(w);
      }
    }
  };
  for (const r of roots) walk(r);
  _baseWords = words;
  return words;
}
