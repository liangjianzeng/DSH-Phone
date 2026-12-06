// 落盘规则（Lane A · 验收基座）—— 豁免口径的唯一权威表，跑器与 --clean 共用
// ────────────────────────────────────────────────────────────────────────────
// 规则（lead 裁定 2026-12-03，README「落盘规则」小节同文）：
//   · `artifacts/**`（内容寻址、可再生）与 `spikes/**/runlog/**`（含 `temp/*.bin`）
//     **豁免**"新文件只准出 `tools/accept/fixtures/`"这条，但必须同时满足：
//       ① 全部可由脚本再生（→ 在 test-fixtures/laydown.json 里申报再生器）；
//       ② 提供 `--clean` 或 self-clean，跑完不留 `temp/`。
//   · `docs/attest/**` 是**证据**：永久豁免，且 clean **一律拒绝**删它。
//
// 只判三类信号，别把别人的源码目录当违规：
//   hard  EVIDENCE_MISSING   证据目录没了/空了（任何脚本都不许动它）
//   hard  OUT_OF_BOUNDS      验收基座自己的根里落出规定外的文件（.bin/.log/临时件）
//   soft  NOT_SELF_CLEANED   runlog/**\/temp/** 有残体（豁免条件 ② 未满足）
//   soft  UNDECLARED_REGEN   豁免根里的文件没申报再生器（豁免条件 ① 未证明）
// soft 在非 strict 下只打 WARN；--strict 计红。
'use strict';
import fs from 'node:fs';
import path from 'node:path';

export const RULES = {
  ownRoots: ['tools/accept', 'test-fixtures'],
  // 冻结窗口锁也在白名单里：它是 harness 自己的运行期状态（可随时删、由脚本自管），不是产物也不是证据。
  // out/<脚本名>/ 下是**判据脚本自己的运行产物**（report.json/mutations.json/mutants/**），
  // 与 out/attest.*.json 同级、可再生（重跑即重建），不是证据也不是越界杂物——lead 裁决 2026-12-05 收进白名单。
  // 口径：`out/<某段>/` 这一层下的文件都算判据脚本自管产物（report/mutations/基线/能力清单/mutants 树），
  // 可再生（重跑或 --update-* 即重建），不是证据也不是越界杂物；但 out/ 根目录仍只认 attest.*.json 与
  // harness-lock.json（证据级/运行态级），不许判据往 out/ 根乱落。lead 裁决 2026-12-05。
  ownAllowed: ['tools/accept/**/*.mjs', 'tools/accept/README.md', 'tools/accept/out/attest.*.json', 'tools/accept/out/harness-lock.json', 'tools/accept/out/*/**', 'test-fixtures/**'],
  exempt: ['artifacts/**', 'spikes/**/runlog/**', 'docs/attest/**'],
  selfCleanPatterns: ['spikes/**/runlog/**/temp/**'],
  evidenceRoots: ['docs/attest'],
  manifest: 'test-fixtures/laydown.json',
};

/** 极简 glob：只支持 ** / * / 字面段（不引第三方）。 */
export function globToRe(glob) {
  let re = '^';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') { re += '.*'; i++; if (glob[i + 2] === '/') i += 2; else if (glob[i + 1] === '/') i++; }
      else re += '[^/]*';
    } else if (/[.+?^${}()|[\]\\]/.test(c)) re += '\\' + c;
    else re += c;
  }
  return new RegExp(re + '$');
}
const anyMatch = (rel, patterns) => (patterns || []).some((g) => globToRe(g).test(rel));

function walkFiles(absRoot, rel = '') {
  const abs = path.join(absRoot, rel);
  if (!fs.existsSync(abs)) return [];
  const st = fs.statSync(abs);
  if (st.isFile()) return [rel];
  const out = [];
  for (const ent of fs.readdirSync(abs, { withFileTypes: true })) {
    if (['node_modules', '.git', '__pycache__'].includes(ent.name)) continue;
    const r = rel ? `${rel}/${ent.name}` : ent.name;
    if (ent.isDirectory()) out.push(...walkFiles(absRoot, r));
    else out.push(r);
  }
  return out;
}

export function readManifest(repoRoot) {
  const p = path.join(repoRoot, RULES.manifest);
  if (!fs.existsSync(p)) return { exists: false, path: RULES.manifest, regenerators: [], selfClean: [] };
  try { return { exists: true, path: RULES.manifest, ...(JSON.parse(fs.readFileSync(p, 'utf8'))) }; }
  catch (e) { return { exists: true, path: RULES.manifest, parseError: String(e.message), regenerators: [], selfClean: [] }; }
}

/**
 * 扫落盘（只读，不改盘）。
 * @returns {{violations:Array, soft:Array, evidence:Object, stats:Object}}
 */
export function scanLaydown({ repoRoot, manifest = readManifest(repoRoot) } = {}) {
  const violations = [], soft = [];
  // ① 证据必须在（被删/清空 = 事故，hard）
  const evFiles = RULES.evidenceRoots.flatMap((r) => walkFiles(path.join(repoRoot, r), '').map((f) => `${r}/${f}`));
  if (!evFiles.length) violations.push({ why: 'EVIDENCE_MISSING', detail: `${RULES.evidenceRoots.join(', ')} 不存在或为空：证据永久豁免，任何 clean 都不许删它` });

  // ② 验收基座自己的根：只准落规定内的文件（hard）
  for (const root of RULES.ownRoots) {
    const abs = root.split('/')[0] === 'tools' ? path.join(repoRoot, root) : path.join(repoRoot, root);
    for (const rel of walkFiles(abs)) {
      const full = `${root}/${rel}`;
      if (anyMatch(full, RULES.ownAllowed)) continue;
      if (anyMatch(full, RULES.exempt)) continue;
      violations.push({ why: 'OUT_OF_BOUNDS', detail: `${full}：验收基座只准在 ${RULES.ownAllowed.join(', ')} 里落文件（产物请落 tools/accept/out/，夹具进 tools/accept/fixtures/）` });
    }
  }

  // ③ 豁免条件 ②：runlog 下不许留 temp（soft）
  for (const pat of RULES.selfCleanPatterns) {
    const root = pat.split('/**')[0];
    for (const rel of walkFiles(path.join(repoRoot, root))) {
      const full = `${root}/${rel}`;                       // 模式按仓库根写，比对也要带上根前缀
      if (!globToRe(pat).test(full)) continue;
      const bytes = fs.statSync(path.join(repoRoot, full)).size;
      soft.push({ why: 'NOT_SELF_CLEANED', path: full, bytes, hint: `该 spike 必须提供 --clean/self-clean，跑完不留 temp/（${RULES.manifest} 的 selfClean 里申报 owner）` });
    }
  }

  // ④ 豁免条件 ①：artifacts 里的文件必须申报再生器（soft）
  for (const rel of walkFiles(path.join(repoRoot, 'artifacts'))) {
    const declared = (manifest.regenerators || []).find((rg) => globToRe(rg.pattern).test(`artifacts/${rel}`) && proven(rg, repoRoot));
    if (!declared) {
      soft.push({ why: 'UNDECLARED_REGEN', path: `artifacts/${rel}`, hint: `没在 ${RULES.manifest} 的 regenerators 里申报再生器 → 无法证明"可由脚本再生"，豁免不成立` });
    }
  }
  if (manifest.parseError) violations.push({ why: 'BAD_MANIFEST', detail: `${RULES.manifest} 解析失败：${manifest.parseError}` });

  return {
    violations, soft,
    evidence: { roots: RULES.evidenceRoots, count: evFiles.length, files: evFiles, protected: true },
    stats: { manifest: manifest.path, manifestExists: manifest.exists !== false, regenerators: (manifest.regenerators || []).length, selfCleanDecls: (manifest.selfClean || []).length },
  };
}
function proven(rg, repoRoot) {
  if (rg.script && fs.existsSync(path.join(repoRoot, rg.script))) return true;
  if (rg.evidence && fs.existsSync(path.join(repoRoot, rg.evidence))) return true;
  return false;
}

/**
 * 自清：只删申报范围内的产物；**证据目录一律拒绝**（E_REFUSE_EVIDENCE）。
 * @param {{repoRoot:string, what?:string[], dryRun?:boolean}} o
 */
export function cleanLaydown({ repoRoot, what = ['runlog-temp'], dryRun = false } = {}) {
  const removed = [], refused = [];
  let bytesFreed = 0;
  const isEvidence = (rel) => RULES.evidenceRoots.some((r) => rel === r || rel.startsWith(r + '/'));
  for (const w of what) {
    if (w === 'evidence' || String(w).includes('docs/attest') || isEvidence(String(w))) {
      refused.push({ path: String(w), why: 'E_REFUSE_EVIDENCE：docs/attest/** 是证据，永久豁免且不得被 clean 删除' });
      continue;
    }
    if (w === 'runlog-temp') {
      for (const pat of RULES.selfCleanPatterns) {
        const root = pat.split('/**')[0];
        for (const rel of walkFiles(path.join(repoRoot, root))) {
          const full = `${root}/${rel}`;
          if (!globToRe(pat).test(full) || isEvidence(full)) continue;
          const abs = path.join(repoRoot, full);
          bytesFreed += fs.statSync(abs).size;
          removed.push(full);
          if (!dryRun) fs.rmSync(abs, { force: true });
        }
      }
      if (!dryRun) for (const r of new Set(removed.map((x) => path.dirname(x)))) pruneEmpty(path.join(repoRoot, r));
      continue;
    }
    if (w === 'harness-out') {
      // harness 自己的运行期状态（冻结窗口锁等）：可再生、可随时删。
      // 但 out/attest.*.json 是**证据**，与 docs/attest 同级，clean 一律拒绝。
      for (const rel of walkFiles(path.join(repoRoot, 'tools/accept/out'))) {
        if (/^attest\./.test(rel)) { refused.push({ path: `tools/accept/out/${rel}`, why: 'E_REFUSE_EVIDENCE：out/attest.*.json 是证据，不得被 clean 删除' }); continue; }
        removed.push(`tools/accept/out/${rel}`);
        const abs = path.join(repoRoot, 'tools/accept/out', rel);
        bytesFreed += fs.existsSync(abs) ? fs.statSync(abs).size : 0;
        if (!dryRun && fs.existsSync(abs)) fs.unlinkSync(abs);
      }
      continue;
    }
    if (w === 'artifacts') {
      for (const rel of walkFiles(path.join(repoRoot, 'artifacts'))) {
        if (isEvidence(`artifacts/${rel}`)) { refused.push({ path: `artifacts/${rel}`, why: 'E_REFUSE_EVIDENCE' }); continue; }
        removed.push(`artifacts/${rel}`);
        bytesFreed += fs.statSync(path.join(repoRoot, 'artifacts', rel)).size;
        if (!dryRun) fs.rmSync(path.join(repoRoot, 'artifacts', rel), { force: true });
      }
      continue;
    }
    refused.push({ path: String(w), why: `未知 --what：${w}（可用 runlog-temp | artifacts | harness-out）` });
  }
  return { removed, refused, bytesFreed, dryRun };
}
function pruneEmpty(dir) {
  let cur = dir;
  while (cur && cur !== path.parse(cur).root) {
    if (!fs.existsSync(cur) || !fs.statSync(cur).isDirectory()) return;
    if (fs.readdirSync(cur).length) return;
    fs.rmdirSync(cur);
    cur = path.dirname(cur);
  }
}

/**
 * 判据自检：拿三棵合成树（证据缺失 / temp 残留+未申报 / 全都合规）验这张表不是空跑。
 * 由 artifact_clean.mjs --selfcheck 与 run_all 的门禁条目调用。
 */
export function selfCheck({ fs: fsp = fs, tmpRoot }) {
  const cases = [];
  const mk = (name, files) => {
    const root = path.join(tmpRoot, name);
    for (const [rel, body] of Object.entries(files)) {
      const abs = path.join(root, rel);
      fsp.mkdirSync(path.dirname(abs), { recursive: true });
      fsp.writeFileSync(abs, body);
    }
    return root;
  };
  const whys = (r) => [...r.violations.map((v) => v.why), ...r.soft.map((s) => s.why)];

  // A 证据没了 → hard
  const a = mk('a_no_evidence', { 'tools/accept/x.mjs': 'export const x=1;\n', 'artifacts/keep.png': 'x', 'test-fixtures/laydown.json': '{"regenerators":[{"pattern":"artifacts/*.png","evidence":"docs/attest/g.json"}]}' });
  cases.push({ name: '证据目录缺失 → EVIDENCE_MISSING', got: whys(scanLaydown({ repoRoot: a })), want: 'EVIDENCE_MISSING' });

  // B temp 残留 + 未申报再生器 → 两个 soft 都要抓到
  const b = mk('b_dirty', {
    'docs/attest/g.json': '{}', 'artifacts/keep.png': 'x',
    'spikes/m0-99-x/runlog/01/temp/leftover.bin': 'junk',
    'test-fixtures/laydown.json': '{"regenerators":[]}',
  });
  const rb = whys(scanLaydown({ repoRoot: b }));
  cases.push({ name: 'runlog 留 temp → NOT_SELF_CLEANED', got: rb, want: 'NOT_SELF_CLEANED' });
  cases.push({ name: 'artifacts 未申报再生器 → UNDECLARED_REGEN', got: rb, want: 'UNDECLARED_REGEN' });

  // C 全合规 → 什么也不报（防"永远报红"的反向空跑）
  const c = mk('c_clean', {
    'docs/attest/g.json': '{}', 'artifacts/keep.png': 'x', 'tools/accept/x.mjs': 'export const x=1;\n',
    'tools/accept/out/attest.http_127_0_0_1_8188.json': '{}',
    'spikes/m0-99-x/runlog/01/ledger.json': '{}',
    'test-fixtures/laydown.json': '{"regenerators":[{"pattern":"artifacts/*.png","evidence":"docs/attest/g.json"}]}',
  });
  const rc = scanLaydown({ repoRoot: c });
  cases.push({ name: '合规树 → 零信号（反向空跑检查）', got: [...rc.violations.map((v) => v.why), ...rc.soft.map((s) => s.why)], want: '' });

  // D 基座自己落错地方 → OUT_OF_BOUNDS
  const d = mk('d_stray', { 'docs/attest/g.json': '{}', 'tools/accept/scratch.bin': 'junk', 'test-fixtures/laydown.json': '{"regenerators":[]}' });
  cases.push({ name: '基座根里落 .bin → OUT_OF_BOUNDS', got: whys(scanLaydown({ repoRoot: d })), want: 'OUT_OF_BOUNDS' });

  // E clean 试图删证据 → 必须拒绝且一个文件都不掉
  const evBefore = fs.readdirSync(path.join(c, 'docs/attest')).length;
  const cleaned = cleanLaydown({ repoRoot: c, what: ['docs/attest', 'runlog-temp'] });
  const evAfter = fs.readdirSync(path.join(c, 'docs/attest')).length;
  cases.push({ name: 'clean 请求删证据 → E_REFUSE_EVIDENCE 且证据文件数不变', got: cleaned.refused.some((x) => x.why.startsWith('E_REFUSE_EVIDENCE')) && evBefore === evAfter && evBefore > 0 ? 'ok' : `refused=${cleaned.refused.length} ${evBefore}→${evAfter}`, want: 'ok' });

  // G out/ 的新位置不得变成无人管区域：harness-out 只准收运行期状态，out/attest.*.json 是证据必须被拒
  const outDir = path.join(c, 'tools/accept/out');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'attest.probe.json'), '{}');
  fs.writeFileSync(path.join(outDir, 'harness-lock.json'), '{"owner":"x"}');
  const cleanedOut = cleanLaydown({ repoRoot: c, what: ['harness-out'] });
  cases.push({
    name: 'clean --what harness-out 只收运行期状态，out/attest.*.json 被拒',
    got: cleanedOut.refused.some((x) => x.path.includes('out/attest.') && x.why.startsWith('E_REFUSE_EVIDENCE'))
      && fs.existsSync(path.join(outDir, 'attest.probe.json'))
      && !fs.existsSync(path.join(outDir, 'harness-lock.json')) ? 'ok'
      : `refused=${JSON.stringify(cleanedOut.refused.map((x) => x.path))} attest还在=${fs.existsSync(path.join(outDir, 'attest.probe.json'))}`,
    want: 'ok',
  });

  // F self-clean 真的把 temp 收干净
  cleanLaydown({ repoRoot: b, what: ['runlog-temp'] });
  const afterB = whys(scanLaydown({ repoRoot: b }));
  cases.push({ name: '--clean 后 NOT_SELF_CLEANED 归零', got: afterB.includes('NOT_SELF_CLEANED') ? 'still-there' : 'gone', want: 'gone' });

  return cases.map((c2) => ({ ...c2, pass: (c2.got || []).toString().split(',').includes(c2.want) || (c2.want === '' && (c2.got || []).length === 0) }));
}
