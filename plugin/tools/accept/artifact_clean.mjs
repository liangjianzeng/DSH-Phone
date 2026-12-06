#!/usr/bin/env node
// artifact_clean.mjs · 落盘规则的执行器与自检（Lane A · 验收基座）
// ────────────────────────────────────────────────────────────────────────────
// 口径（lead 裁定 2026-12-03，同 tools/accept/README.md「落盘规则」小节）：
//   · `artifacts/**`（内容寻址、可再生）与 `spikes/**/runlog/**`（含 temp/*.bin）豁免
//     「新文件只准出 tools/accept/fixtures/」，但必须 ① 可由脚本再生（test-fixtures/laydown.json
//     里申报再生器）② 能自清（跑完不留 temp/）。
//   · `docs/attest/**` 是证据：永久豁免，clean **一律拒绝**删它（E_REFUSE_EVIDENCE）。
//
// 用法
//   node tools/accept/artifact_clean.mjs --check [--strict]
//   node tools/accept/artifact_clean.mjs --clean [--what runlog-temp,artifacts] [--dry-run]
//   node tools/accept/artifact_clean.mjs --selfcheck          # 判据自检（防这张表空跑）
//
// exit：0 绿（soft 只在 strict 下算红）／1 有红项／2 用法错或试图删证据／3 自身崩
'use strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanLaydown, cleanLaydown, selfCheck, readManifest, RULES } from './lib/laydown.mjs';
import { fingerprintSelfCheck } from './lib/harness.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
import { fingerprintOf, fingerprintLine, HARNESS_LIBS } from './lib/harness.mjs';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const FP = fingerprintOf([...HARNESS_LIBS.map((r) => path.join(HERE, 'lib', r)), path.join(HERE, 'artifact_clean.mjs'), path.join(HERE, 'lib', 'laydown.mjs')]);
const argv = process.argv.slice(2);
const has = (f) => argv.includes(`--${f}`);
const val = (k) => { const p = argv.find((a) => a.startsWith(`--${k}=`)); if (p) return p.slice(k.length + 3); const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : null; };

function check({ strict }) {
  const manifest = readManifest(REPO);
  const s = scanLaydown({ repoRoot: REPO, manifest });
  process.stdout.write(`落盘口径：豁免根 ${RULES.exempt.join(', ')}；证据根 ${RULES.evidenceRoots.join(', ')}（不可删）；申报表 ${manifest.path}${manifest.exists ? '' : '（缺）'}\n`);
  for (const v of s.violations) process.stdout.write(`FAIL ${v.why}  — ${v.detail}\n`);
  for (const x of s.soft) process.stdout.write(`${strict ? 'FAIL' : 'WARN'} ${x.why}  — ${x.path}（${x.bytes != null ? x.bytes + ' B' : '-'}）→ ${x.hint}\n`);
  process.stdout.write(`evidence: ${s.evidence.roots.join(',')} 文件数=${s.evidence.count} protected=${s.evidence.protected}；申报表条目 再生器=${s.stats.regenerators} selfClean=${s.stats.selfCleanDecls}\n`);
  const red = s.violations.length + (strict ? s.soft.length : 0);
  process.stdout.write(`summary: violations=${s.violations.length} soft=${s.soft.length} strict=${strict} evidence=${s.evidence.count}\n`);
  process.stdout.write(`verdict:${red ? 'fail' : s.soft.length ? 'pass(with-warnings)' : 'pass'}\n`);
  process.stdout.write(JSON.stringify({
    script: 'artifact_clean.mjs', mode: 'check', harnessFingerprint: FP, strict,
    verdict: red ? 'fail' : 'pass', violations: s.violations, soft: s.soft.map((x) => ({ why: x.why, path: x.path })),
    evidence: { count: s.evidence.count, protected: s.evidence.protected }, stats: s.stats,
  }) + '\n');
  return red ? 1 : 0;
}

function clean({ what, dryRun }) {
  const r = cleanLaydown({ repoRoot: REPO, what, dryRun });
  for (const rel of r.removed) process.stdout.write(`${r.dryRun ? 'would-remove' : 'removed'} ${rel}\n`);
  for (const x of r.refused) process.stdout.write(`REFUSED ${x.path}  — ${x.why}\n`);
  process.stdout.write(`summary: removed=${r.removed.length} refused=${r.refused.length} bytes=${r.bytesFreed}${r.dryRun ? ' (dry-run)' : ''}\n`);
  const evTouched = r.refused.some((x) => x.why.startsWith('E_REFUSE_EVIDENCE'));
  const unknown = r.refused.some((x) => x.why.startsWith('未知'));
  process.stdout.write(`verdict:${evTouched ? 'E_REFUSE_EVIDENCE' : unknown ? 'fail' : 'pass'}\n`);
  process.stdout.write(JSON.stringify({ script: 'artifact_clean.mjs', mode: 'clean', harnessFingerprint: FP, what, dryRun, ...r, verdict: evTouched ? 'E_REFUSE_EVIDENCE' : unknown ? 'fail' : 'pass' }) + '\n');
  return evTouched || unknown ? 2 : 0;
}

async function selftest() {
  // harness 指纹自检（lead 2026-12-03：验收结果必须可归因到 harness 版本）
  const cases = await fingerprintSelfCheck({
    spawn: (await import('node:child_process')).spawn, execPath: process.execPath,
    script: path.join(HERE, 'm0_env_attest.mjs'), expectScript: path.join(HERE, 'm0_env_attest.mjs'),
  });
  for (const c of cases) {
    process.stdout.write(`${c.pass ? 'ok  ' : 'FAIL'} fingerprint/${c.name}${c.pass ? '' : `  — ${c.got}`}\n`);
  }
  let fpFail = cases.filter((c) => !c.pass).length;
  let fpTotal = cases.length;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'laydown-selfcheck-'));
  let fail = 0, total = 0;
  try {
    for (const c of selfCheck({ tmpRoot: tmp })) {
      total++;
      process.stdout.write(`${c.pass ? 'ok  ' : 'FAIL'} selfcheck/${c.name}${c.pass ? '' : `  — got ${JSON.stringify(c.got)} want ${c.want}`}\n`);
      if (!c.pass) fail++;
    }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  process.stdout.write(`summary: pass=${(total - fail) + (fpTotal - fpFail)} fail=${fail + fpFail} skipped=0\n`);
  process.stdout.write(`verdict:${fail + fpFail ? 'fail' : 'pass'}\n`);
  process.stdout.write(JSON.stringify({ script: 'artifact_clean.mjs', mode: 'selfcheck', harnessFingerprint: FP, verdict: fail + fpFail ? 'fail' : 'pass', failures: fail + fpFail, fingerprintCases: fpTotal, fingerprintFailures: fpFail }) + '\n');
  return fail + fpFail ? 1 : 0;
}

try {
  process.stdout.write(fingerprintLine(FP) + '\n');
  if (has('selfcheck')) process.exit(await selftest());
  else if (has('clean')) process.exit(clean({ what: (val('what') || 'runlog-temp').split(',').map((x) => x.trim()).filter(Boolean), dryRun: has('dry-run') }));
  else process.exit(check({ strict: has('strict') }));
} catch (e) {
  process.stdout.write(`FAIL artifact_clean.mjs  — 自身异常：${e?.stack || e}\nverdict:crash\n`);
  process.exit(3);
}
