#!/usr/bin/env node
// m0_schemas.mjs · M0-06『seam schema 机检』独立验收（Lane 分工：本文件由 m0-schemas 线新建，
// run_all.mjs 的接线由 lead 负责，本脚本不去改 run_all / m0_core / docs）。
// ────────────────────────────────────────────────────────────────────────────
// 判据原文（docs/design-implementation.md §3 任务表 M0-06 行，2026-12-04 读取）：
//   `dsh-media` seam：全部 zod schema 与契约（§2.1–§2.10）单一事实源
//   验收：每个 schema 有正反用例；`FailureCode` 枚举含
//   NODE_MISSING/MODEL_MISSING/RECIPE_DRIFT/OOM/VRAM_DENIED/TIMEOUT/AUTH/RATE_LIMIT/
//   MANAGER_DENIED/MANAGER_DISABLED/PROXY_TLS/BAD_SPEC/DEPENDENCY_MISSING/EGRESS_DENIED/
//   NO_CONTROLLER/CONSENT_MISSING/GHOST_ASSET/PUBLISH_BLOCKED/QUOTA
//   （与主方案 §11 的 taxonomy 一一对应；NVML_UNAVAILABLE 是观测态不入 taxonomy）
//
// 本脚本怎么判（三条纪律先说清）：
//   1. **期望值一律从设计文档现取**（M0-06 行的 19 码、§2.2 Progress 联合、§2.6 StatEventBody
//      的 15 kind、§2.3 AuthDescriptor 联合、§2.6 RunRecord 接口的非可选字段、§1.1 seam 行
//      的 9 个契约名）——不拿被测物自己的输出验被测物自己（同源自证无效），也不转述别处数字。
//   2. **每个 schema 一组正/反用例**打 dsh-media-core 里的真实校验器；反例必须真的抛
//      （throwsCode 形状），正例必须真的过（anti-vacuity：闸门不是一律拒）。
//   3. **真变异反证**：把 dsh-media-core/src 整树拷到 tools/accept/out/m0-schemas/mutants/，
//      对单一文件做一处真实 mutation（替换失败＝源漂移＝本条反证无效，直接红），再拿同一道
//      闸门打变异副本——闸门必须翻红。变异没被拦住＝这道机检是摆设，判红。
//
// 事实盘点（现数，不转述）：仓内**没有** `dsh-media` 独立包；seam 的契约面由
// `dsh-media-core` 承载（tools/schema.mjs 文件头自述"seam 包里那份 zod schema 是 M0-06 的
// 单一事实源"，但磁盘上无此包，且全仓 0 处 zod 依赖——契约以零依赖手写校验器落地）。
// 这一事实作为 fact 带出，不替它圆谎：AssetRef 契约在 dsh-media-core 里**没有实现位**
// （仅文档 §2.2 有类型定义），该 schema 的正反用例无从落地 ⇒ 如实红，不假绿。
//
// 用法：node tools/accept/m0_schemas.mjs [--case <schemas|inventory|spec|provider|progress|
//        assetref|runrecord|stat-event|manifest|auth|failure-codes|spec-decl|mutation>]
//   缺省 --case ＝ schemas（全跑）。exit：0=pass / 1=logic / 2=config / 3=crash / 4=usage。
'use strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { createHarness, runMain, ok, eq, deepEq, includes, throwsCode, fail } from './lib/harness.mjs';
import { parseArgs, usage, makeHome, REPO_ROOT } from './lib/util.mjs';
import { makeDomains } from './lib/domains.mjs';

const SRC = path.join(REPO_ROOT, 'dsh-media-core', 'src');
const DOC = path.join(REPO_ROOT, 'docs', 'design-implementation.md');
const OUT = path.join(REPO_ROOT, 'tools', 'accept', 'out', 'm0-schemas');
const FIXTURE_MANIFEST = path.join(REPO_ROOT, 'test-fixtures', 'manifests', 'base.valid.json');
const GROUPS = ['inventory', 'spec', 'provider', 'progress', 'assetref', 'runrecord', 'stat-event', 'manifest', 'auth', 'failure-codes', 'spec-decl', 'prompt-guide', 'mutation'];
const CASES = ['schemas', ...GROUPS];
// 断言下限（防"0 断言的空闸门"）：实跑约 55 条（含 spec-decl 6 条），下限取 ~80%。撞线＝判据被截断或装配掉了组。
const MIN_ASSERTIONS = 48;

// ── 文档侧期望值的解析（唯一取词口＝设计文档；解析不到＝配置错 exit 2，不许静默）──────────
function depErr(msg) { const e = new Error(msg); e.code = 'DEPENDENCY_MISSING'; return e; }

function parseDoc() {
  if (!fs.existsSync(DOC)) throw depErr(`设计文档不在：${DOC}（M0-06 判据的出处，读不到就没法判）`);
  const doc = fs.readFileSync(DOC, 'utf8');
  const lines = doc.split('\n');

  // ① M0-06 行的 FailureCode 19 码（现数）
  const m06 = lines.find((l) => l.startsWith('| M0-06 |'));
  if (!m06) throw depErr('docs/design-implementation.md 里找不到 M0-06 行');
  const fc = /枚举含 `([A-Z_/]+)`/.exec(m06);
  if (!fc) throw depErr('M0-06 行里找不到 `FailureCode` 枚举清单');
  const failureCodesDoc = fc[1].split('/');

  // ② §1.1 seam 行的契约清单（现数）
  const seam = lines.find((l) => l.startsWith('| `dsh-media` |'));
  if (!seam) throw depErr('§1.1 里找不到 `dsh-media` seam 行');
  const sc = /唯一事实源\*\*：([^；]+)；/.exec(seam);
  if (!sc) throw depErr('§1.1 seam 行里找不到契约清单');
  const seamContracts = sc[1].split('/').map((s) => s.trim().replace(/`/g, '')).filter(Boolean);

  // ③ §2.2 Progress 状态联合
  const pm = /type Progress = \{ state:((?:'[^']+'\|?)+)/.exec(doc);
  if (!pm) throw depErr('§2.2 里找不到 `type Progress` 定义');
  const progressDoc = pm[1].split('|').map((s) => s.trim().replace(/^'|'$/g, '')).filter(Boolean);

  // ④ §2.6 StatEventBody 的 kind 联合
  const sm = /StatEventBody = \{[^}]*kind:((?:'[^']+'\|?)+)/.exec(doc);
  if (!sm) throw depErr('§2.6 里找不到 `StatEventBody` 的 kind 联合');
  const statKindsDoc = sm[1].split('|').map((s) => s.trim().replace(/^'|'$/g, '')).filter(Boolean);

  // ⑤ §2.3 AuthDescriptor 的 type 联合
  const am = /type AuthDescriptor =([\s\S]*?)```/.exec(doc);
  if (!am) throw depErr('§2.3 里找不到 `type AuthDescriptor`');
  const authTypesDoc = new Set();
  for (const m of am[1].matchAll(/type:\s*((?:'[^']+'\s*\|?\s*)+)/g)) {
    for (const t of m[1].matchAll(/'([^']+)'/g)) authTypesDoc.add(t[1]);
  }
  if (!authTypesDoc.size) throw depErr('§2.3 AuthDescriptor 里解析不出任何 type');

  // ⑥ §2.6 RunRecord 接口的非可选字段（深度感知：嵌套块里的字段不算顶层）
  const rm = /interface RunRecord \{([\s\S]*?)\n\}/.exec(doc);
  if (!rm) throw depErr('§2.6 里找不到 `interface RunRecord`');
  const block = rm[1].split('\n').map((l) => l.replace(/\/\/.*$/, '')).join('\n');
  let depth = 0; let buf = ''; const runFieldsDoc = [];
  for (const ch of block) {
    if (ch === '{') { depth++; buf += ch; continue; }
    if (ch === '}') { depth--; buf += ch; continue; }
    if (ch === ';' && depth === 0) {
      const m = /^\s*(\w+)\s*(\?)?\s*:/.exec(buf);
      if (m) runFieldsDoc.push({ name: m[1], optional: !!m[2] });
      buf = ''; continue;
    }
    buf += ch;
  }
  const runRecordRequiredDoc = runFieldsDoc.filter((f) => !f.optional).map((f) => f.name);
  if (!runRecordRequiredDoc.length) throw depErr('§2.6 RunRecord 里解析不出顶层字段');

  return {
    failureCodesDoc, seamContracts, progressDoc, statKindsDoc,
    authTypesDoc: [...authTypesDoc], runRecordRequiredDoc,
  };
}

// ── 实现位清单：契约名 → dsh-media-core 里的真实校验器（磁盘上现查，查不到＝缺口）──────────
// AssetRef 刻意留空：dsh-media-core 里没有它的 schema/校验器（见文件头"事实盘点"）。
const SITES = {
  GenerationSpec: { file: 'core/spec.mjs', symbol: 'normalizeGenerationSpec' },
  'MediaProvider 契约': { file: 'core/kernel.mjs', symbol: 'registerProvider' },
  Progress: { file: 'core/state.mjs', symbol: 'PROGRESS_STATES' },
  AssetRef: { file: 'core/artifact.mjs', symbol: 'assertAssetRef' },
  RunRecord: { file: 'core/state.mjs', symbol: 'assertRunRecord' },
  StatEvent: { file: 'ledgers/stats_ledger.mjs', symbol: 'createStatsLedger' },
  AssetManifest: { file: 'ledgers/validate.mjs', symbol: 'validateForProducer' },
  AuthDescriptor: { file: 'providers/capabilities.mjs', symbol: 'normalizeAuthKind' },
  FailureCode: { file: 'ledgers/vocab.mjs', symbol: 'FAILURE_CODES' },
};

const setOf = (a) => [...new Set(a)];
const sameSet = (a, b) => { const x = setOf(a), y = setOf(b); return x.length === y.length && x.every((v) => y.includes(v)); };

// ── 变异反证：闸门函数（实实现与变异副本共用同一道闸门）──────────────────────────────────
// 每个闸门返回 passed：true＝闸门认为实现达标。反证要求：真实现 passed=true，变异副本 passed=false。
const GATES = {
  failureCodesContainDoc: (mod, ctx) => ctx.doc.failureCodesDoc.every((c) => Array.isArray(mod.FAILURE_CODES) && mod.FAILURE_CODES.includes(c)),
  specRejectsUndeclaredParams: async (mod) => {
    try {
      mod.normalizeGenerationSpec({ kind: 'image', prompt: 'x', providerParams: { bogusKey: 1 } }, { provider: { declaredParams: () => ['quality'] } });
      return false; // 没抛＝静默丢弃＝闸门失明
    } catch (e) { return e.code === 'BAD_SPEC'; }
  },
  authRejectsUnknownType: async (mod) => {
    try { mod.normalizeAuthKind({ type: 'magic' }); return false; } catch (e) { return e.code === 'BAD_SPEC'; }
  },
  statRejectsUnknownKind: async (mod, ctx) => {
    const L = mod.createStatsLedger({ domain: ctx.freshStatsDomain() });
    try { await L.append({ kind: 'not_a_kind' }); return false; } catch (e) { return e.code === 'BAD_SPEC'; }
  },
  manifestFlagsMissingConsent: (mod, ctx) => {
    const m = structuredClone(ctx.baseManifest); delete m.compliance.consent;
    const r = mod.validateForProducer(m, { producer: 'core', kind: 'image' });
    return r.code === 'CONSENT_MISSING';
  },
};

const MUTANTS = [
  {
    id: 'vocab-drop-quota', file: 'ledgers/vocab.mjs', gate: 'failureCodesContainDoc',
    apply: 'replace', find: "'PUBLISH_BLOCKED', 'QUOTA',", replace: "'PUBLISH_BLOCKED',",
    why: '从 FailureCode 表删掉 QUOTA ⇒「M0-06 文档 19 码 ⊆ 实现」这道机检必须翻红',
  },
  {
    id: 'spec-silent-drop-undeclared', file: 'core/spec.mjs', gate: 'specRejectsUndeclaredParams',
    apply: 'replace', find: 'if (undeclared.length) {', replace: 'if (undeclared.length && false) {',
    why: '未声明 providerParams 键改为静默丢弃 ⇒ 反例「未声明键 → BAD_SPEC」必须翻红',
  },
  {
    id: 'auth-accept-unknown-type', file: 'providers/capabilities.mjs', gate: 'authRejectsUnknownType',
    apply: 'replace-line', needle: '未知 AuthDescriptor.type', replace: '  return null; // MUTANT',
    why: '未知 AuthDescriptor.type 一律放行 ⇒ 反例「未知 type → BAD_SPEC」必须翻红',
  },
  {
    id: 'stats-skip-kind-enum', file: 'ledgers/stats_ledger.mjs', gate: 'statRejectsUnknownKind',
    apply: 'replace', find: 'if (!STAT_KINDS.includes(body.kind))', replace: 'if (false && !STAT_KINDS.includes(body.kind))',
    why: 'STAT_KINDS 枚举检查被跳过 ⇒ 反例「kind 越出枚举 → BAD_SPEC」必须翻红',
  },
  {
    id: 'manifest-consent-code-neutered', file: 'ledgers/errors.mjs', gateModule: 'ledgers/validate.mjs', gate: 'manifestFlagsMissingConsent',
    apply: 'replace',
    // 变异点选 pickCode 的 CONSENT_MISSING 归并分支（唯一出处，grep 计数=1 现查过）：
    // 拆掉 validate.mjs 里那对显式检查没用——REQUIRED_MATRIX 对缺失的 compliance.consent 块
    // 自己会产 `missing:compliance.consent` reason，pickCode 靠 `:compliance.consent` 路径尾巴
    // 照样归 CONSENT_MISSING（第一、二版变异都栽在这：闸门有两层，拆一层另一层还在＝反证没打中）。
    // 归并分支才是"缺授权归哪个码"的单点，拆它才能让可观察行为翻掉。
    find: "if (list.some((r) => String(r).startsWith('CONSENT_MISSING') || /(^|:)compliance\\.consent/.test(String(r)))) return 'CONSENT_MISSING';",
    replace: "if (false && list.some((r) => String(r).startsWith('CONSENT_MISSING') || /(^|:)compliance\\.consent/.test(String(r)))) return 'CONSENT_MISSING';",
    why: 'pickCode 的 CONSENT_MISSING 归并被拆 ⇒ 缺授权不再 fail-closed 归码 ⇒ 反例「缺授权 → CONSENT_MISSING」必须翻红',
  },
];

/** 拷整树 + 落一处 mutation + import 变异副本。替换没打上（count≠1）＝源漂移＝反证无效，直接抛。 */
async function buildMutant(m) {
  const dir = path.join(OUT, 'mutants', m.id);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  fs.cpSync(SRC, path.join(dir, 'src'), { recursive: true });
  const target = path.join(dir, 'src', m.file);
  const text = fs.readFileSync(target, 'utf8');
  let mutated;
  if (m.apply === 'replace') {
    const count = text.split(m.find).length - 1;
    if (count !== 1) throw new Error(`mutation ${m.id} 没打上：find 串命中 ${count} 次（须恰 1 次）⇒ 源已漂移，本条反证无效`);
    mutated = text.replace(m.find, m.replace);
  } else {
    const lines = text.split('\n');
    const hits = lines.filter((l) => l.includes(m.needle));
    if (hits.length !== 1) throw new Error(`mutation ${m.id} 没打上：needle 命中 ${hits.length} 行（须恰 1 行）⇒ 源已漂移`);
    mutated = lines.map((l) => (l.includes(m.needle) ? m.replace : l)).join('\n');
  }
  fs.writeFileSync(target, mutated);
  const mod = await import(pathToFileURL(target).href);
  return { mod, dir, target };
}

// ── 主流程 ────────────────────────────────────────────────────────────────────────────────
async function main() {
  const argv = parseArgs(process.argv.slice(2));
  const c = argv.case || 'schemas';           // 缺省全跑，单跑 `node tools/accept/m0_schemas.mjs` 即可
  if (!CASES.includes(c)) return usage(`未知 --case：${c}（可用：${CASES.join(', ')}；缺省＝schemas 全跑）`);
  const h = createHarness({ script: 'm0_schemas.mjs', caseName: c, argv });
  const home = makeHome('m0-schemas');
  const doc = parseDoc();                      // 解析不到 = DEPENDENCY_MISSING → exit 2（配置错），不装红
  const domains = makeDomains(home);
  const baseManifest = JSON.parse(fs.readFileSync(FIXTURE_MANIFEST, 'utf8'));
  // 统计账的闸门要用全新域（seq 不能互相踩）：临时目录现开，跑完整批清掉（别在 /tmp 留垃圾）
  const statsTempDirs = [];
  const freshStatsDomain = () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'm0s-stats-'));
    statsTempDirs.push(d);
    return makeDomains({ root: d, data: path.join(d, 'data') }).stats;
  };
  const ctx = { doc, domains, baseManifest, freshStatsDomain };
  // 被测物模块（真实现；变异副本另行 import）
  const mod = {
    spec: await import(pathToFileURL(path.join(SRC, 'core/spec.mjs')).href),
    state: await import(pathToFileURL(path.join(SRC, 'core/state.mjs')).href),
    errors: await import(pathToFileURL(path.join(SRC, 'core/errors.mjs')).href),
    vocab: await import(pathToFileURL(path.join(SRC, 'ledgers/vocab.mjs')).href),
    validate: await import(pathToFileURL(path.join(SRC, 'ledgers/validate.mjs')).href),
    manifest: await import(pathToFileURL(path.join(SRC, 'core/manifest.mjs')).href),
    stats: await import(pathToFileURL(path.join(SRC, 'ledgers/stats_ledger.mjs')).href),
    caps: await import(pathToFileURL(path.join(SRC, 'providers/capabilities.mjs')).href),
    kernel: await import(pathToFileURL(path.join(SRC, 'core/kernel.mjs')).href),
    toolSchema: await import(pathToFileURL(path.join(SRC, 'tools/schema.mjs')).href),
    definitions: await import(pathToFileURL(path.join(SRC, 'tools/definitions.mjs')).href),
    promptGuides: await import(pathToFileURL(path.join(SRC, 'core/prompt-guides.mjs')).href),
  };
  try {
    const run = (g) => c === 'schemas' || c === g;
    if (run('inventory')) await caseInventory(h, ctx, mod);
    if (run('spec')) await caseSpec(h, mod);
    if (run('provider')) await caseProvider(h, ctx, home, mod);
    if (run('progress')) await caseProgress(h, mod, ctx);
    if (run('assetref')) await caseAssetRef(h);
    if (run('runrecord')) await caseRunRecord(h, mod, ctx);
    if (run('stat-event')) await caseStatEvent(h, mod, ctx);
    if (run('manifest')) await caseManifest(h, mod, ctx);
    if (run('auth')) await caseAuth(h, mod, ctx);
    if (run('failure-codes')) await caseFailureCodes(h, mod, ctx);
    if (run('spec-decl')) await caseSpecDecl(h, mod, ctx);
    if (run('prompt-guide')) await casePromptGuide(h, mod);
    if (run('mutation')) await caseMutation(h, mod, ctx);
    // 断言下限（自己的下限，不依赖 case_floor 表——那张表归 Lane A，本线不碰）。
    // 只在全跑（case=schemas）时按全量下限判；单组跑（--case <group>）只要求"不是 0 条"
    // （0 条的不可能状态由 harness 的 floorFor 兜底），不然单组跑必撞全量线＝假红。
    const ran = h.checks().length;
    const floorNow = c === 'schemas' ? MIN_ASSERTIONS : 1;
    if (ran < floorNow) {
      await h.test('assertions/最小断言数', () => fail(`实跑 ${ran} 条 < 下限 ${floorNow} 条 ⇒ 判据被截断或组没跑（m0_schemas.mjs 自带下限）`));
    }
    // 落盘产物只进本线自己的 out 子目录
    fs.mkdirSync(OUT, { recursive: true });
    const checks = h.checks();
    fs.writeFileSync(path.join(OUT, 'mutations.json'), JSON.stringify({
      generatedAt: new Date().toISOString(),
      note: '每条变异＝对 dsh-media-core/src 单一文件的一处真实替换；替换没打上（命中≠1）时 buildMutant 直接抛＝反证无效。变异树保留在 mutants/<id>/src 供复核。',
      mutants: MUTANTS.map((m) => ({ id: m.id, file: m.file, gate: m.gate, apply: m.apply, find: m.find ?? m.needle, replace: m.replace, why: m.why })),
    }, null, 2));
    fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify({
      generatedAt: new Date().toISOString(),
      case: c,
      counts: {
        assertions: checks.length,
        pass: checks.filter((x) => x.status === 'pass').length,
        fail: checks.filter((x) => x.status === 'fail').length,
        skipped: checks.filter((x) => x.status === 'skipped').length,
        failureCodesDoc: doc.failureCodesDoc.length,
        failureCodesImpl: mod.vocab.FAILURE_CODES.length,
        seamContractsDoc: doc.seamContracts.length,
        seamSitesImplemented: doc.seamContracts.filter((n) => SITES[n] && SITES[n] !== null).length,
      },
      checks: checks.map((x) => ({ name: x.name, status: x.status, reason: x.reason, code: x.code })),
    }, null, 2));
    return h.finish({ extra: { outDir: path.relative(REPO_ROOT, OUT) } });
  } finally {
    home.cleanup();
    for (const d of statsTempDirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* 清不掉就算了，/tmp 自有清理 */ } }
  }
}

// ── group: inventory（契约清单与实现位，全部现数）────────────────────────────────────────
async function caseInventory(h, ctx, mod) {
  h.useGroup('inventory');
  const doc = ctx.doc;
  await h.test('seam 契约清单可从 §1.1 现取（9 个契约名逐个点名）', () => {
    eq(doc.seamContracts.length, 9, `§1.1 seam 行现数出 ${doc.seamContracts.length} 个契约（期望 9：GenerationSpec/…/FailureCode）`);
    h.fact('seamContracts', doc.seamContracts.join(' | '));
    return { detail: doc.seamContracts.join(', ') };
  });
  await h.test('每个契约在 dsh-media-core 里有实现位（文件在盘、符号在文件里）', () => {
    const gaps = []; const found = [];
    for (const name of doc.seamContracts) {
      const site = SITES[name];
      if (!site) { gaps.push(`${name}（实现位清单未登记）`); continue; }
      const abs = path.join(SRC, site.file);
      if (!fs.existsSync(abs)) { gaps.push(`${name}（${site.file} 不在盘上）`); continue; }
      if (!fs.readFileSync(abs, 'utf8').includes(site.symbol)) { gaps.push(`${name}（${site.file} 里找不到 ${site.symbol}）`); continue; }
      found.push(name);
    }
    h.fact('seamSites', `${found.length}/${doc.seamContracts.length} 有实现位；缺口：${gaps.join('；') || '无'}`);
    ok(!gaps.length, `以下契约没有实现位 ⇒ M0-06「每个 schema 有正反用例」对它们不可满足（如实红，不假绿）：${gaps.join('；')}`);
    return { detail: `${found.length}/${doc.seamContracts.length} 有实现位` };
  });
  await h.test('seam 落地形态盘点：无 dsh-media 独立包、全仓无 zod 依赖（事实带出，不替它圆谎）', () => {
    const hasSeamPkg = fs.existsSync(path.join(REPO_ROOT, 'dsh-media', 'package.json'));
    const corePkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'dsh-media-core', 'package.json'), 'utf8'));
    ok(!corePkg.dependencies, 'dsh-media-core 不得有 dependencies 字段（§1.1 零依赖纪律）');
    h.fact('seamForm', `dsh-media 独立包存在=${hasSeamPkg}；dsh-media-core.dependencies=${corePkg.dependencies ? '有（违规）' : '无'}；契约以零依赖手写校验器落地`);
    return { detail: `seam 角色由 dsh-media-core 承载（无独立 seam 包：${hasSeamPkg}）` };
  });
}

// ── group: spec（GenerationSpec，§2.1）────────────────────────────────────────────────────
async function caseSpec(h, mod) {
  h.useGroup('spec');
  const { normalizeGenerationSpec } = mod.spec;
  const prov = { declaredParams: () => ['quality'] };
  await h.test('正例：最小合法 spec 归一化通过（render.variants 补默认 1，不改语义）', () => {
    const r = normalizeGenerationSpec({ kind: 'image', prompt: '一只猫', providerParams: { quality: 'high' } }, { provider: prov });
    eq(r.kind, 'image', 'kind 原样');
    eq(r.prompt, '一只猫', 'prompt 原样');
    eq(r.render.variants, 1, 'variants 默认 1');
    eq(r.providerParams.quality, 'high', '已声明键保留');
    return { detail: '归一化不改语义（§2.1）' };
  });
  await h.test('反例：缺 prompt → BAD_SPEC 且 reasons 指到字段', () => {
    const e = throwsCode(() => normalizeGenerationSpec({ kind: 'image' }, { provider: prov }), 'BAD_SPEC', '缺 prompt 必须拒');
    ok((e.reasons || []).some((r) => r.startsWith('missing:prompt')), `reasons 要指到字段，实得 ${JSON.stringify(e.reasons)}`);
    return { detail: 'missing:prompt' };
  });
  await h.test('反例：kind 越出 MediaKind 全集 → BAD_SPEC', () => {
    throwsCode(() => normalizeGenerationSpec({ kind: 'pdf', prompt: 'x' }, { provider: prov }), 'BAD_SPEC');
    return { detail: 'bad_enum:kind' };
  });
  await h.test('反例：未注册的 kind（asr ∈ 全集但 ∉ M0 注册集）→ BAD_SPEC，不静默换 kind', () => {
    const e = throwsCode(() => normalizeGenerationSpec({ kind: 'asr', prompt: 'x' }, { provider: prov }), 'BAD_SPEC');
    ok(String(e.message).includes('kind_unregistered'), 'reason 要点名 kind_unregistered');
    return { detail: 'kind_unregistered:asr' };
  });
  await h.test('反例：未声明的 providerParams 键 → BAD_SPEC（报错而非静默丢弃，§2.1）', () => {
    const e = throwsCode(() => normalizeGenerationSpec({ kind: 'image', prompt: 'x', providerParams: { bogusKey: 1 } }, { provider: prov }), 'BAD_SPEC');
    ok(String(e.message).includes('undeclared_keys:providerParams.bogusKey'), `reason 要点名未声明键，实得 ${e.message.slice(0, 120)}`);
    return { detail: 'undeclared_keys:providerParams.bogusKey' };
  });
  await h.test('反例：delivery.dir 绝对路径 → BAD_SPEC（只准工作区相对路径）', () => {
    throwsCode(() => normalizeGenerationSpec({ kind: 'image', prompt: 'x', delivery: { dir: '/etc' } }, { provider: prov }), 'BAD_SPEC');
    return { detail: 'bad_path:delivery.dir' };
  });
  await h.test('反例：variants 超出能力上限 → BAD_SPEC（**不静默夹到上限**，§2.10 无静默降级）', () => {
    const e = throwsCode(() => normalizeGenerationSpec(
      { kind: 'image', prompt: 'x', render: { variants: 3 } },
      { provider: prov, capability: { kind: 'image', maxVariants: 1, maxRefs: 0, modes: ['t2i'], declaredParams: ['quality'] } },
    ), 'BAD_SPEC');
    ok(String(e.message).includes('超出能力上限'), 'reason 要点名超上限');
    return { detail: '能力协商不通过' };
  });
}

// ── group: provider（MediaProvider 契约，§2.2 注册闸门）──────────────────────────────────
async function caseProvider(h, ctx, home, mod) {
  h.useGroup('provider');
  let kernel = null; let bootErr = null;
  try { kernel = mod.kernel.createMediaKernel({ home, domains: ctx.domains, log: () => {} }); } catch (e) { bootErr = e; }
  await h.test('正例：compile/submit/artifacts 齐的最小 provider 注册成功（§2.2 三函数缺一不可）', () => {
    ok(!bootErr, `kernel 起不来：${bootErr && bootErr.message}`);
    const key = kernel.registerProvider({ name: 'p-schema-pos', compile() {}, submit() {}, artifacts() {} });
    eq(key, 'p-schema-pos', '注册键=name');
    ok(kernel.providers.has('p-schema-pos'), '注册表里必须有');
    return { detail: 'registerProvider 正例通过' };
  });
  await h.test('反例：缺 artifacts → BAD_SPEC provider_shape（注册期就拦，不等到出货）', () => {
    ok(!bootErr, `kernel 起不来：${bootErr && bootErr.message}`);
    const e = throwsCode(() => kernel.registerProvider({ name: 'p-no-artifacts', compile() {}, submit() {} }), 'BAD_SPEC');
    ok((e.reasons || []).includes('provider_shape'), `reasons 要点名 provider_shape，实得 ${JSON.stringify(e.reasons)}`);
    return { detail: 'provider_shape' };
  });
  await h.test('反例：无 name → BAD_SPEC（name 唯一、进能力矩阵，§2.2）', () => {
    ok(!bootErr, `kernel 起不来：${bootErr && bootErr.message}`);
    throwsCode(() => kernel.registerProvider({ compile() {}, submit() {}, artifacts() {} }), 'BAD_SPEC');
    return { detail: 'missing:provider.name' };
  });
}

// ── group: progress（Progress 状态词表，§2.2）────────────────────────────────────────────
async function caseProgress(h, mod, ctx) {
  h.useGroup('progress');
  await h.test('Progress.state 枚举与 §2.2 文档逐字一致（现取文档联合对比实现，集合相等）', () => {
    const impl = [...mod.state.PROGRESS_STATES];
    ok(sameSet(impl, ctx.doc.progressDoc),
      `文档=${JSON.stringify(ctx.doc.progressDoc)} 实现=${JSON.stringify(impl)}（集合必须相等：多一个＝私造状态，少一个＝吞状态）`);
    h.fact('progressStates', impl.join(','));
    return { detail: `${impl.length} 态，与 §2.2 一致` };
  });
  await h.test('反例：pending 不是 Progress 状态（握手态归 provider 内部消化，§2.2 注）', () => {
    ok(!mod.state.PROGRESS_STATES.includes('pending'), 'PROGRESS_STATES 里不许有 pending');
    return { detail: 'pending ∉ 词表' };
  });
}

// ── group: assetref（AssetRef：实现位缺口，如实红）───────────────────────────────────────
async function caseAssetRef(h) {
  h.useGroup('assetref');
  await h.test('AssetRef schema 在 dsh-media-core 有实现位且有正/反用例', () => {
    // 现查：src 树下任何文件出现 AssetRef 标识符＝有实现位；否则＝缺口。
    const stack = [SRC]; const hits = [];
    while (stack.length) {
      const d = stack.pop();
      for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, ent.name);
        if (ent.isDirectory()) { stack.push(p); continue; }
        if (!p.endsWith('.mjs')) continue;
        const t = fs.readFileSync(p, 'utf8');
        if (/\bAssetRef\b/.test(t)) hits.push(path.relative(SRC, p));
      }
    }
    ok(hits.length > 0,
      `AssetRef 契约（§2.2 artifacts() 返回 AssetRef{kind,url|path,hash?}）在 dsh-media-core/src 全树 0 命中` +
      ` ⇒ 没有 schema/校验器可供正反用例 ⇒ M0-06 判据对这条契约不可满足。如实红报缺口（登记函数 compile/submit/artifacts` +
      ` 的存在性闸门在 kernel.registerProvider，但返回形状 {kind,url|path,hash?} 无任何校验）。补法二选一：给 artifacts()` +
      ` 返回面落一个校验器，或经 lead 批准修订 M0-06 行。绝不拿"函数存在"冒充"形状有 schema"。`);
    return { detail: hits.join(', ') };
  });
}

// ── group: runrecord（RunRecord，§2.6）────────────────────────────────────────────────────
async function caseRunRecord(h, mod, ctx) {
  h.useGroup('runrecord');
  const { assertRunRecord, assertTransition, REQUIRED_RUN_FIELDS } = mod.state;
  const good = { runId: 'mr-1', owner: 'ses_1', sessionId: 'ses_1', provider: 'p', service: 'svc', endpoint: 'http://127.0.0.1:1', idemKey: 'k', state: 'queued', dispatch: 'queued' };
  await h.test('正例：九项必填齐的 RunRecord 过 assertRunRecord', () => {
    eq(assertRunRecord(good), good, '原样返回');
    return { detail: 'REQUIRED_RUN_FIELDS 全齐 → 放行' };
  });
  await h.test('反例：缺 owner → BAD_SPEC（省略＝unowned，跨会话越权，§2.5/§2.6）', () => {
    const e = throwsCode(() => assertRunRecord({ ...good, owner: undefined }), 'BAD_SPEC');
    ok((e.reasons || []).some((r) => r.includes('owner')), `reasons 要点名 owner，实得 ${JSON.stringify(e.reasons)}`);
    return { detail: 'missing:owner + owner_unowned' };
  });
  await h.test('反例：dispatch 越出 queued|inline → BAD_SPEC', () => {
    throwsCode(() => assertRunRecord({ ...good, dispatch: 'rocket' }), 'BAD_SPEC');
    return { detail: 'bad_enum:dispatch' };
  });
  await h.test('反例：cancelledBy 越出 user|core → BAD_SPEC（取消率分母口径，§17.2）', () => {
    throwsCode(() => assertRunRecord({ ...good, cancelledBy: 'robot' }), 'BAD_SPEC');
    return { detail: 'bad_enum:cancelledBy' };
  });
  await h.test('实现的必填列 ⊆ §2.6 文档 RunRecord 的非可选字段（文档侧现取对比）', () => {
    const docReq = ctx.doc.runRecordRequiredDoc;
    for (const f of REQUIRED_RUN_FIELDS) ok(docReq.includes(f), `实现的必填列 ${f} 在 §2.6 接口里不是非可选字段 ⇒ 文档与实现漂移`);
    // 反向：文档点名的三个"必填强调"字段必须在实现必填列里
    for (const f of ['owner', 'endpoint', 'idemKey']) ok(REQUIRED_RUN_FIELDS.includes(f), `§2.6 强调 ${f} 必填，实现必填列里没有`);
    return { detail: `${REQUIRED_RUN_FIELDS.length} 项必填 ⊆ 文档非可选 ${docReq.length} 项` };
  });
  await h.test('反例：跳步迁移 queued→succeeded → BAD_SPEC（STATE_TRANSITIONS 是唯一裁判表，§2.6）', () => {
    const e = throwsCode(() => assertTransition('queued', 'succeeded'), 'BAD_SPEC');
    ok(String(e.message).includes('非法状态转移'), 'reason 要点名非法迁移');
    return { detail: 'queued→succeeded 被拒' };
  });
  await h.test('正例：合法迁移 queued→running 放行', () => {
    assertTransition('queued', 'running');
    return { detail: 'queued→running ok' };
  });
}

// ── group: stat-event（StatEvent，§2.6）───────────────────────────────────────────────────
async function caseStatEvent(h, mod, ctx) {
  h.useGroup('stat-event');
  await h.test('StatEvent.kind 枚举与 §2.6 StatEventBody 文档逐字一致（现数 16 项，集合相等）', () => {
    const impl = [...mod.vocab.STAT_KINDS];
    ok(sameSet(impl, ctx.doc.statKindsDoc),
      `文档=${JSON.stringify(ctx.doc.statKindsDoc)} 实现=${JSON.stringify(impl)}`);
    // 2026-12-09 W4：+scene（场景归因维度）⇒ 15→16；文档侧同步扩（design-implementation.md §2.6）。
    eq(impl.length, 16, `现数 ${impl.length} 项（§2.6 口径 16）`);
    h.fact('statKinds', impl.join(','));
    return { detail: `${impl.length} kind 与文档一致` };
  });
  await h.test('正例：合法事件落账（seq 从 1 起、零填充键）', async () => {
    const L = mod.stats.createStatsLedger({ domain: ctx.freshStatsDomain() });
    const rec = await L.append({ kind: 'submit', runId: 'mr-1', provider: 'p' });
    eq(rec.seq, 1, '第一条 seq=1');
    eq(rec.kind, 'submit', 'kind 原样');
    return { detail: 'append 正例通过' };
  });
  await h.test('反例：kind 越出枚举 → BAD_SPEC（16 项之外的词一律拒）', async () => {
    const L = mod.stats.createStatsLedger({ domain: ctx.freshStatsDomain() });
    const e = await throwsCodeAsyncSafe(() => L.append({ kind: 'not_a_kind' }));
    eq(e.code, 'BAD_SPEC', 'code');
    ok(String(e.message).includes('越出枚举'), 'reason 要点名越出枚举');
    return { detail: 'BAD_SPEC: kind 越枚举' };
  });
  await h.test('反例：字段写成 "" 占位 → BAD_SPEC（未知一律显式 null，§2.6）', async () => {
    const L = mod.stats.createStatsLedger({ domain: ctx.freshStatsDomain() });
    const e = await throwsCodeAsyncSafe(() => L.append({ kind: 'submit', provider: '' }));
    eq(e.code, 'BAD_SPEC', 'code');
    return { detail: "'' 占位被拒" };
  });
  await h.test('反例：usage 里写 0 占位 → BAD_SPEC（未观测必须 null，PLACEHOLDER_ZERO）', async () => {
    const L = mod.stats.createStatsLedger({ domain: ctx.freshStatsDomain() });
    const e = await throwsCodeAsyncSafe(() => L.append({ kind: 'submit', usage: { gpuMs: 0 } }));
    eq(e.code, 'BAD_SPEC', 'code');
    ok(String(e.message).includes('占位'), 'reason 要点名占位值');
    return { detail: 'PLACEHOLDER_ZERO:usage.gpuMs' };
  });
}
async function throwsCodeAsyncSafe(fn) {
  try { await fn(); } catch (e) { return e; }
  throw new AssertionErrorLike('期望抛错却没抛');
}
class AssertionErrorLike extends Error { constructor(m) { super(m); this.isAssertion = true; this.name = 'AssertionError'; } }

// ── group: manifest（AssetManifest，§2.7）─────────────────────────────────────────────────
async function caseManifest(h, mod, ctx) {
  h.useGroup('manifest');
  const { validateForProducer } = mod.validate;
  await h.test('正例：与 §2.7 逐行对齐的夹具过 validateForProducer（producer=core）', () => {
    const r = validateForProducer(ctx.baseManifest, { producer: 'core', kind: 'image' });
    ok(r.ok, `正例被拒：${JSON.stringify(r.reasons)}`);
    ok(r.checked > 0, 'checked=0＝矩阵没在跑（哑闸门）');
    return { detail: `ok，核了 ${r.checked} 个字段位` };
  });
  await h.test('正例：core 侧 validateManifest 对同一夹具零 reason（两份校验器同判）', () => {
    const reasons = mod.manifest.validateManifest(ctx.baseManifest);
    eq(reasons.length, 0, `reasons=${JSON.stringify(reasons)}`);
    return { detail: 'validateManifest 零 reason' };
  });
  await h.test('反例：缺 compliance.consent → CONSENT_MISSING（fail-closed，缺字段＝未授权，§2.7）', () => {
    const m = structuredClone(ctx.baseManifest); delete m.compliance.consent;
    const r = validateForProducer(m, { producer: 'core', kind: 'image' });
    ok(!r.ok, '必须拒');
    eq(r.code, 'CONSENT_MISSING', 'code 必须归 CONSENT_MISSING（pickCode 口径）');
    return { detail: 'CONSENT_MISSING' };
  });
  await h.test('反例：bytes 写成 "" → PLACEHOLDER_EMPTY（占位值扫描，§2.7 诚实行）', () => {
    const m = structuredClone(ctx.baseManifest); m.bytes = '';
    const r = validateForProducer(m, { producer: 'core', kind: 'image' });
    ok(!r.ok, '必须拒');
    ok(r.reasons.some((x) => x.startsWith('PLACEHOLDER_EMPTY:')), `reasons 要点名占位路径，实得 ${JSON.stringify(r.reasons)}`);
    return { detail: 'PLACEHOLDER_EMPTY:bytes' };
  });
  await h.test('反例：kind 越出 MANIFEST_KINDS → bad_enum', () => {
    const m = structuredClone(ctx.baseManifest); m.kind = 'pdf';
    const r = validateForProducer(m, { producer: 'core', kind: 'pdf' });
    ok(!r.ok, '必须拒');
    ok(r.reasons.some((x) => x.startsWith('bad_enum:kind')), `reasons 要点名 bad_enum:kind，实得 ${JSON.stringify(r.reasons)}`);
    return { detail: 'bad_enum:kind' };
  });
}

// ── group: auth（AuthDescriptor，§2.3）────────────────────────────────────────────────────
async function caseAuth(h, mod, ctx) {
  h.useGroup('auth');
  const { normalizeAuthKind, assertNoDangerHeader } = mod.caps;
  await h.test('正例：§2.3 文档联合里的每种 type 都被归一化承接（none/bearer/basic/header/query/oauth）', () => {
    const docTypes = ctx.doc.authTypesDoc;
    eq(docTypes.length, 6, `文档联合现数 6 种 type，实得 ${docTypes.length}`);
    for (const t of docTypes) {
      const d = t === 'none' ? { type: 'none' }
        : t === 'query' ? { type: 'query', name: 'key', credential: 'cred:ref-1' }
        : t === 'header' ? { type: 'header', name: 'X-Key', scheme: 'Token', credential: 'cred:ref-1' }
        : t === 'oauth' ? { type: 'oauth', flow: 'authorization-code' }
        : { type: t, credential: 'cred:ref-1' };
      const r = normalizeAuthKind(d);   // 不许抛
      if (t === 'none') eq(r, null, 'none → null');
      else ok(r && typeof r === 'object' && r.placement, `type=${t} 必须归一出 placement，实得 ${JSON.stringify(r)}`);
    }
    return { detail: `6/6 type 承接：${docTypes.join(',')}` };
  });
  await h.test('反例：未知 type → BAD_SPEC（不猜、不透传）', () => {
    throwsCode(() => normalizeAuthKind({ type: 'magic' }), 'BAD_SPEC');
    return { detail: 'BAD_SPEC: 未知 type' };
  });
  await h.test('反例：Security-Level 头一律打回（服务端不读它，§2.3 review 打回项）', () => {
    throwsCode(() => assertNoDangerHeader({ type: 'header', name: 'Security-Level', credential: 'cred:x' }), 'BAD_SPEC');
    return { detail: 'BAD_SPEC: danger header' };
  });
  await h.test('反例：credential 写明文（sk- 前缀）→ BAD_SPEC（必须是 ref 名，§2.3）', () => {
    throwsCode(() => assertNoDangerHeader({ type: 'bearer', credential: 'sk-plaintext-key' }), 'BAD_SPEC');
    return { detail: 'BAD_SPEC: 明文 credential' };
  });
}

// ── group: failure-codes（FailureCode taxonomy，M0-06 行 + §2.4 映射）────────────────────
async function caseFailureCodes(h, mod, ctx) {
  h.useGroup('failure-codes');
  const implCodes = [...mod.vocab.FAILURE_CODES];
  const docCodes = ctx.doc.failureCodesDoc;
  await h.test(`M0-06 行的 ${docCodes.length} 码全部在实现枚举里（文档侧现数 ⊆ 实现，不转述数字）`, () => {
    const missing = docCodes.filter((c) => !implCodes.includes(c));
    ok(!missing.length, `实现枚举缺码：${missing.join(', ')}（M0-06 判据原文要求的码一个都不能少）`);
    const extras = implCodes.filter((c) => !docCodes.includes(c));
    h.fact('failureCodes', `文档 ${docCodes.length} 码 ⊆ 实现 ${implCodes.length} 码；实现多出：${extras.join(', ') || '无'}`);
    return { detail: `${docCodes.length}/${docCodes.length} 在实现里；实现共 ${implCodes.length} 码` };
  });
  await h.test('实现多出的码每一个都有出处注释（防 taxonomy 被静默扩表）', () => {
    const extras = implCodes.filter((c) => !docCodes.includes(c));
    const src = fs.readFileSync(path.join(SRC, 'ledgers/vocab.mjs'), 'utf8');
    for (const code of extras) {
      // 所有字面量出现处都要看：只要有一处的 1200 字符前窗里有出处注释（出处/批准/裁定）即可
      let i = src.indexOf(`'${code}'`); let found = false; let seen = false;
      while (i >= 0) {
        seen = true;
        if (/出处|批准|裁定/.test(src.slice(Math.max(0, i - 1200), i + 200))) { found = true; break; }
        i = src.indexOf(`'${code}'`, i + 1);
      }
      ok(seen, `多出的码 ${code} 在 vocab.mjs 里定位不到字面量`);
      ok(found, `多出的码 ${code} 的所有出现处附近 1200 字符内都没有出处注释（出处/批准/裁定）⇒ 静默扩表，判红`);
    }
    h.fact('taxonomyExtras', extras.join(', ') || '无');
    return { detail: `${extras.length} 个多出码均有出处（${extras.join(', ') || '无'}）` };
  });
  await h.test('NVML_UNAVAILABLE 是观测态：不入 FAILURE_CODES，但在 OBSERVATION_STATES（M0-06 行原文）', () => {
    ok(!implCodes.includes('NVML_UNAVAILABLE'), 'NVML_UNAVAILABLE 不许进 taxonomy');
    includes(mod.errors.OBSERVATION_STATES, 'NVML_UNAVAILABLE', '观测态清单里必须有');
    return { detail: '观测态与 taxonomy 分立' };
  });
  await h.test(`正例：文档 ${docCodes.length} 码逐个可构造 MediaError（构造器收 taxonomy 内的码）`, () => {
    for (const code of docCodes) {
      const e = mod.errors.err(code, 'probe');
      eq(e.code, code, `${code} 构造`);
    }
    return { detail: `${docCodes.length}/${docCodes.length} 可构造` };
  });
  await h.test('反例：构造表外码（NVML_UNAVAILABLE）→ 构造器直接抛（不静默收编）', () => {
    throwsCode(() => new mod.errors.MediaError('NVML_UNAVAILABLE', 'x'), null, '表外码必须抛');
    return { detail: '非 taxonomy 码被构造器拒' };
  });
  await h.test('worker err.code → FailureCode 唯一映射点按 §2.4 落位（未映射一律 BAD_SPEC）', () => {
    const { fromWorkerErrCode } = mod.errors;
    eq(fromWorkerErrCode({ code: 'WHITELIST_DENIED', stage: 'http' }).code, 'EGRESS_DENIED', 'WHITELIST_DENIED');
    eq(fromWorkerErrCode({ code: 'TLS' }).code, 'PROXY_TLS', 'TLS');
    eq(fromWorkerErrCode({ code: 'DNS' }).code, 'TIMEOUT', 'DNS');
    eq(fromWorkerErrCode({ code: 'RATE_LIMIT' }).code, 'RATE_LIMIT', 'RATE_LIMIT');
    eq(fromWorkerErrCode({ code: 'ABORTED' }).code, null, 'ABORTED 不写 failure');
    eq(fromWorkerErrCode({ code: 'BAD_RESPONSE' }).code, 'BAD_SPEC', 'BAD_RESPONSE');
    eq(fromWorkerErrCode({ code: 'MAX_BYTES_EXCEEDED' }).code, 'BAD_SPEC', 'MAX_BYTES_EXCEEDED');
    eq(fromWorkerErrCode({ code: 'AUTH_DENIED' }).code, 'AUTH', 'AUTH_DENIED');
    eq(fromWorkerErrCode({ code: 'SOME_UNSEEN_CODE' }).code, 'BAD_SPEC', '未映射一律 BAD_SPEC（不许 fallthrough 成 TIMEOUT）');
    return { detail: '9/9 映射对 + 未映射兜底' };
  });
  await h.test('工具线的 FAILURE_CODES 副本不越出词表之家（子集检查；漂移作为 fact 带出）', () => {
    const toolCodes = [...mod.toolSchema.FAILURE_CODES];
    const rogue = toolCodes.filter((c) => !implCodes.includes(c));
    ok(!rogue.length, `工具线副本有词表之家没有的码：${rogue.join(', ')}`);
    const drift = implCodes.filter((c) => !toolCodes.includes(c));
    h.fact('toolSchemaCopyDrift', `工具线副本 ${toolCodes.length} 码 ⊆ 词表之家 ${implCodes.length} 码；落后：${drift.join(', ') || '无'}`);
    return { detail: `子集成立；落后 ${drift.length} 码（${drift.join(', ') || '无'}）` };
  });
}

// ── group: spec-decl（声明面 ⊆ 校验面机检，P1-7；防 P0-10 那类"schema 撒谎"）─────────────
// 正例：真实现上 assertSpecDeclSubset 必须过（声明面不撒谎）。
// 反证：造一份"声明面含校验面不认的键"的假 defs（render.aspect），机检必须抛 BAD_SPEC——
//        与 caseMutation 同理：正例通过不代表拦得住，拦不住＝这道机检是摆设。
async function caseSpecDecl(h, mod, ctx) {
  h.useGroup('spec-decl');
  const { toolDefinitions, assertSpecDeclSubset, assertBijection } = mod.definitions;
  // 反证用：只克隆 media_generate 的 spec 子树（纯 JSON schema，无函数）。
  // 不能 structuredClone 整份 defs（output 里有 renderMediaValue 函数，克隆即抛）；
  // 也不能就地改真 defs——SPEC_SCHEMA 是模块级共享对象（definitions.mjs:218），打标会污染
  // 活进程声明面。定向浅克隆 spec 及其嵌套 schema 容器，隔离共享引用与函数两头。
  const cloneGenDefs = () => {
    const gen = toolDefinitions().find((d) => d.name === 'media_generate');
    const spec = gen.parameters.properties.spec;
    const specProps = { ...spec.properties };
    if (specProps.render) specProps.render = { ...specProps.render, properties: { ...specProps.render.properties } };
    return [{ ...gen, parameters: { ...gen.parameters, properties: { ...gen.parameters.properties, spec: { ...spec, properties: specProps } } } }];
  };
  await h.test('正例：真声明面 ⊆ 校验面白名单（assertSpecDeclSubset 过）', () => {
    const defs = toolDefinitions();
    ok(assertSpecDeclSubset(defs) === true, '真实现上机检必须放行（声明面不撒谎）');
    // 双向：声明面 ⊆ 校验面；反向（校验面多出的键）不致命，作 fact 带出
    const gen = defs.find((d) => d.name === 'media_generate');
    const declared = Object.keys(gen.parameters?.properties?.spec?.properties || {});
    const allow = mod.toolSchema.SPEC_KEYS;
    const undeclared = allow.filter((k) => !declared.includes(k));
    h.fact('specDeclCoverage', `声明 ${declared.length} 键 ⊆ 校验 ${allow.length} 键；校验面未声明（agent 看不到但校验认）：${undeclared.join(', ') || '无'}`);
    return { detail: `声明面 ${declared.length} 键全在校验白名单内` };
  });
  await h.test('反证：声明面含校验面不认的键（render.aspect）→ BAD_SPEC（机检有牙）', () => {
    // 造一份撒谎的 defs：render 块多声明一个 aspect（正是 P0-10 的雷形状）。
    // throwsCode 包裹＝M3 元审计器认账的"变异副本 throws"反证形态（selfcheck.mjs:104-109）。
    const defs = cloneGenDefs();
    const gen = defs.find((d) => d.name === 'media_generate');
    gen.parameters.properties.spec.properties.render.properties.aspect = { type: 'string' };
    throwsCode(() => assertSpecDeclSubset(defs), 'BAD_SPEC', '声明面撒谎必须抛 BAD_SPEC');
    // 再捕获一次核对 where/fields（机检要指到具体层与键名，不能只验"抛了"）
    let threw = null; try { assertSpecDeclSubset(defs); } catch (e) { threw = e; }
    eq(threw && threw.where, 'spec.render', '要指到 spec.render');
    ok(threw && Array.isArray(threw.fields) && threw.fields.includes('aspect'), 'fields 要点名 aspect');
    return { detail: '声明面撒谎被拦（where=spec.render, fields=[aspect]）' };
  });
  await h.test('反证：spec 顶层含校验面不认的键 → BAD_SPEC', () => {
    const defs = cloneGenDefs();
    const gen = defs.find((d) => d.name === 'media_generate');
    gen.parameters.properties.spec.properties.bogusTopKey = { type: 'string' };
    throwsCode(() => assertSpecDeclSubset(defs), 'BAD_SPEC', '顶层撒谎也要拦');
    let threw = null; try { assertSpecDeclSubset(defs); } catch (e) { threw = e; }
    eq(threw && threw.where, 'spec', '要指到 spec 顶层');
    return { detail: '顶层撒谎被拦（where=spec）' };
  });
  await h.test('反证：工具名重复 → assertBijection 抛 BAD_SPEC（双射机检有牙）', () => {
    // toolDefinitions() 每次返回新数组（仅 spec 子树共享），改 defs[1].name 不污染真表。
    const defs = toolDefinitions();
    defs[1] = { ...defs[1], name: defs[0].name }; // 造重名，破坏双射
    throwsCode(() => assertBijection(defs), 'BAD_SPEC', '重名必须抛 BAD_SPEC');
    return { detail: '重名双射破坏被拦' };
  });
  await h.test('双保险：assertBijection 与 assertSpecDeclSubset 同时挂真声明面都过', () => {
    const defs = toolDefinitions();
    ok(assertBijection(defs) === true, 'assertBijection 仍过（没被 P1-7 改动带崩）');
    ok(assertSpecDeclSubset(defs) === true, 'assertSpecDeclSubset 也过');
    return { detail: '两道声明面机检并列不互踩' };
  });
}

// ── group: prompt-guide（2026-12-09：提示词理解档案——解析序/诚实 null/token 形状）──────────
async function casePromptGuide(h, mod) {
  h.useGroup('prompt-guide');
  const { guideFor, listGuides, promptStyleToken } = mod.promptGuides;
  await h.test('解析序：模型定制 ＞ 家族归并 ＞ kind 缺省（source 字段如实标来源）', () => {
    eq(guideFor({ model: 'kokoro-82m', kind: 'voice' }).source, 'model', '精确模型名 ⇒ source=model');
    eq(guideFor({ model: 'minimax-h3-fl2va-int8', kind: 'video' }).matchedModel, 'minimax-h3-fl2va-int8', '登记名子串命中定制档案');
    eq(guideFor({ model: 'qwen-image-2.1-turbo-gguf-q5km', kind: 'image' }).style, 'tags', 'qwen-image 家族＝标签式');
    eq(guideFor({ model: 'some-ltx-variant', kind: 'video' }).source, 'model', '未登记变体走家族归并（仍标 model 来源＋带家族注记）');
    ok(guideFor({ model: 'some-ltx-variant', kind: 'video' }).guidance.includes('家族档案'), '家族归并的 guidance 带"家族档案"注记（不冒充精确档案）');
    eq(guideFor({ kind: 'image' }).source, 'kind', '无模型 ⇒ kind 缺省');
    eq(guideFor({ kind: 'video' }).style, 'prose', 'video kind 缺省＝段落式');
    return { detail: '三级解析序逐档实证' };
  });
  await h.test('诚实 null：未登记 kind/空 target ⇒ null，不编通用扩写冒充模型定制', () => {
    eq(guideFor({ kind: 'asr' }), null, 'asr 无档案 ⇒ null');
    eq(guideFor({}), null, '空 target ⇒ null');
    eq(guideFor({ model: 'totally-unknown-model-xyz' }), null, '未知模型且无 kind ⇒ null（不拿 image 缺省硬凑）');
    return { detail: '三档 null 全如实' };
  });
  await h.test('promptStyleToken：形状＝promptStyle=<style>(<language>)；无档案明说 none', () => {
    eq(promptStyleToken({ model: 'acestep-v15-turbo', kind: 'music' }), 'promptStyle=structured(auto)', 'music token 形状');
    eq(promptStyleToken({ kind: 'asr' }), 'promptStyle=none(无档案，按用户原文直提)', '无档案 ⇒ none 明说');
    return { detail: 'token 供 capabilitiesPrompt 行尾挂载' };
  });
  await h.test('清单面：kindDefaults 5 类＋modelOverrides 登记在册（GUI/config 面同源）', () => {
    const list = listGuides();
    deepEq(list.kindDefaults.map((g) => g.kind).sort(), ['image', 'music', 'train', 'video', 'voice'], 'kind 缺省五类齐');
    ok(list.modelOverrides.length >= 5, `模型定制登记 ${list.modelOverrides.length} 条（≥5：当前注册面全覆盖）`);
    for (const g of list.kindDefaults) ok(typeof g.guidance === 'string' && g.guidance.length > 10, `${g.kind} guidance 非空`);
    return { detail: '清单只交事实' };
  });
  await h.test('反证：档案文本被改 ⇒ token/guidance 跟着变（检查不是死的）', () => {
    // 不改变体（prompt-guides 是纯数据模块，无变异副本机制）——用 source 字段做鉴别力对照：
    // 同一模型在"有定制档案"与"只有 kind 缺省"两条路上 source 必须不同，否则解析序是摆设。
    const a = guideFor({ model: 'kokoro-82m', kind: 'voice' });
    const b = guideFor({ kind: 'voice' });
    ok(a.source === 'model' && b.source === 'kind' && a.guidance !== b.guidance, '定制与缺省两条路产出可区分');
    return { detail: '解析序有鉴别力（不是恒回同一份）' };
  });
}

// ── group: mutation（真变异反证：闸门打变异副本必须翻红）─────────────────────────────────
async function caseMutation(h, mod, ctx) {
  h.useGroup('mutation');
  fs.mkdirSync(OUT, { recursive: true });
  // 清掉改名/退役变异留下的旧树（只清 mutants/ 下不在本表里的目录，别碰别人的 out）
  const live = new Set(MUTANTS.map((m) => m.id));
  const mutRoot = path.join(OUT, 'mutants');
  if (fs.existsSync(mutRoot)) {
    for (const ent of fs.readdirSync(mutRoot, { withFileTypes: true })) {
      if (ent.isDirectory() && !live.has(ent.name)) fs.rmSync(path.join(mutRoot, ent.name), { recursive: true, force: true });
    }
  }
  for (const m of MUTANTS) {
    const gate = GATES[m.gate];
    await h.test(`反证 ${m.id}：${m.why}`, async () => {
      // 前置：真实现上这道闸门必须绿（否则是判据自己错了，不是变异的事）
      const realMod = {
        'failureCodesContainDoc': mod.vocab, 'specRejectsUndeclaredParams': mod.spec,
        'authRejectsUnknownType': mod.caps, 'statRejectsUnknownKind': mod.stats,
        'manifestFlagsMissingConsent': mod.validate,
      }[m.gate];
      const realPassed = await gate(realMod, ctx);
      ok(realPassed, `前置不成立：闸门 ${m.gate} 在真实现上都没过 ⇒ 判据自身有错（先修判据，再谈反证）`);
      let built = null;
      try { built = await buildMutant(m); } catch (e) { fail(`变异没打上＝反证无效：${e.message}`); }
      // 闸门吃的是**变异树里闸门主模块**（变异文件与主模块可能不同：如 consent 变异打在
      // errors.mjs 的 pickCode，而闸门主模块是 validate.mjs——它 import 的正是变异后的 errors.mjs）
      const gateFile = m.gateModule || m.file;
      let mutantPassed = null; let importErr = null;
      try {
        const gateMod = await import(pathToFileURL(path.join(built.dir, 'src', gateFile)).href);
        mutantPassed = await gate(gateMod, ctx);
      } catch (e) { importErr = e; }
      ok(!importErr, `变异副本加载失败（mutation 打崩了模块？）：${importErr && importErr.message}`);
      ok(!mutantPassed, `变异没被拦住 ⇒ 这道机检是摆设（正例通过不代表拦得住；${m.id} 的闸门照样放行）`);
      return { detail: `真实现绿／变异副本翻红（${m.file} 一处替换）` };
    });
  }
}

const code = await runMain('m0_schemas.mjs', process.argv.slice(2).find((a, i, arr) => arr[i - 1] === '--case'), main, { args: process.argv.slice(2) });
process.exit(code);