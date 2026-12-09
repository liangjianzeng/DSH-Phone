#!/usr/bin/env node
// m0_promptcaps.mjs · M0-10 提示词字节冻结 + 能力清单机检（Lane：验收基建，独立文件）
// ────────────────────────────────────────────────────────────────────────────
// 判据原文（docs/design-implementation.md 任务表 M0-10 行 + build-plan-m0.md Day24 行）：
//   ① `--case prompt-freeze`：提示词**连续 10 轮文本零变化**；「文本变化却未更新基线 → 判红
//      （等于每轮灌 system 消息，风险 11）」⇒ 冻结对象是 `ctx.systemPrompt.section` 注册进宿主
//      的 **media-core 慢变段全文**（src/index.mjs 的模板 + kernel.capabilitiesPrompt() 的产出），
//      按**字节**（sha256 over utf8 Buffer）对基线对账；基线文件落盘并写明来源（来源文件 sha256）。
//   ② `--case caps`：**capability_expected.json 三态对账**（required/absent/optional 与注册表源码一致）。
//      「"本来就没有"与"悄悄掉了"混为一谈 → 判红」⇒ absent 是"源码明说不宣称"（如 music 的
//      NOT_ADVERTISED=ACE-Step 家族、comfyui 的 i2i/ws），required 是"必须在册"，optional 是
//      "在不在都合法但必须如实记"。注册表 = kernel.registerProvider 后的活注册表（provider 源码
//      capabilities() 现算），与冻结的期望清单对账。
//
// 被测物（真实现，非替身）：
//   · dsh-media-core/src/index.mjs            —— apply() 装配 + systemPrompt.section 模板（冻结对象）
//   · dsh-media-core/src/core/kernel.mjs      —— capabilitiesPrompt()（提示词能力段）+ registerProvider（注册表）
//   · dsh-media-core/src/providers/{comfyui,music,cloud-provider,capabilities}.mjs —— 能力声明源码
//   宿主面（storageDomain/jobs/tools/systemPrompt/approval）用验收基座的替身姿势注入（lib/store_fake
//   的 openDomain 与 m0_core 同款）——替身只扮宿主，不碰被测的 core/provider 一行。
//
// 用法
//   node tools/accept/m0_promptcaps.mjs --case prompt-freeze|caps|all
//   node tools/accept/m0_promptcaps.mjs --case prompt-freeze --update-baseline   # 现算并落盘基线
//   node tools/accept/m0_promptcaps.mjs --case caps --update-caps                # 现算并落盘三态清单
//   基线/清单缺省位置 tools/accept/out/m0-promptcaps/，可用环境变量改指向：
//     M0_PROMPTCAPS_BASELINE / M0_PROMPTCAPS_CAPS（反证用：指到被篡改的副本 → 必须翻红）
//
// 变异纪律（每个 case 内置，真变异、必须翻红；删断言不算变异）：
//   · prompt-freeze：把 src 树整份拷到临时目录，改 index.mjs 模板**一个字符**（全角冒号→半角）→
//     渲染文本必须与基线不同（抓得住）；再把基线哈希改一位 → 对账函数必须报漂移（抓得住）。
//     变异只发生在临时副本，真实源码一个字节不动。
//   · caps：临时副本里把 music 能力 kind 'music'→'ace_step'（absent_presented + required_missing
//     必须同时报）；comfyui maxRefs 0→2（absent_violated 必须报）；装配级变异：不注册 cloud
//     （optional_drift 必须报且**只**报这一条）、只注册 music（required_missing+optional_drift）。
//
// 退出码（与 lib/harness.mjs 分级表一致）：0=pass ／ 1=logic ／ 2=config（含基线未落盘、断言数低于下限）
// ／ 3=crash ／ 4=usage（漏 --case / 未知 case）。
'use strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHarness, runMain, ok, eq, deepEq, failure } from './lib/harness.mjs';
import { parseArgs, usage, makeHome, readJson, sha256 } from './lib/util.mjs';
import { openDomain } from './lib/store_fake.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..');
const SRC_ROOT = path.join(REPO_ROOT, 'dsh-media-core', 'src');           // 被测真实现（注册表/提示词的家）
const OUT_DIR = path.join(HERE, 'out', 'm0-promptcaps');                  // 本 lane 唯一落盘区
const BASELINE_FILE = process.env.M0_PROMPTCAPS_BASELINE || path.join(OUT_DIR, 'prompt-freeze-baseline.json');
const CAPS_FILE = process.env.M0_PROMPTCAPS_CAPS || path.join(OUT_DIR, 'capability_expected.json');

const CASES = ['prompt-freeze', 'caps', 'all'];
const ROUNDS = 10;                                                          // 判据原文：连续 10 轮
// 注册 provider 用的假 baseUrl —— 注册路径（compile/submit/artifacts 齐即可）不发任何请求，
// 值只进 capabilities 声明与提示词文本，因此本身就是被冻结内容的一部分（改它=改基线，须显式更新）。
const MUSIC_BASE_URL = 'http://127.0.0.1:8190';
const CLOUD_BASE_URL = 'http://127.0.0.1:9999';
const PROVIDER_ORDER = ['comfyui', 'music', 'cloud'];                       // 注册顺序固定 ⇒ 提示词行序固定

// 提示词来源文件（凡能改到冻结字节的都登记，provenance 一并算哈希）
const PROMPT_SOURCE_FILES = [
  'index.mjs', 'core/kernel.mjs', 'core/admission.mjs',
  'providers/comfyui/provider.mjs', 'providers/music/provider.mjs',
  'providers/cloud-provider.mjs', 'providers/capabilities.mjs',
];
// 能力清单来源文件（注册表声明之家；kernel 的 safeCaps/registerProvider 也影响在册内容）
const CAPS_SOURCE_FILES = [
  'core/kernel.mjs', 'providers/comfyui/provider.mjs', 'providers/music/provider.mjs',
  'providers/cloud-provider.mjs', 'providers/capabilities.mjs',
];

// 最小断言数（本脚本自守；case_floor.mjs 是共享表，本 lane 无权改 ⇒ 自己兜底）。
// 取"稳定实测量"的约 80%：少跑近一半必是判据/装配出了问题，绝不允许哑判据判绿。
const MIN_ASSERTIONS = { 'prompt-freeze': 6, caps: 9, all: 14 };

// ── 指纹/provenance ────────────────────────────────────────────────────────
function fileProvenance(rels) {
  const out = {};
  for (const rel of rels) {
    const abs = path.join(SRC_ROOT, rel);
    const buf = fs.readFileSync(abs);
    out[`dsh-media-core/src/${rel}`] = { sha256: sha256(buf), bytes: buf.length };
  }
  return out;
}
/** 现算来源文件哈希与记录比对；缺文件/内容漂移都算 issue（基线过期的一种）。 */
function verifyProvenance(recorded) {
  const issues = [];
  for (const [rel, rec] of Object.entries(recorded || {})) {
    const abs = path.join(REPO_ROOT, rel);
    try {
      const buf = fs.readFileSync(abs);
      const now = { sha256: sha256(buf), bytes: buf.length };
      if (now.sha256 !== rec.sha256 || now.bytes !== rec.bytes) {
        issues.push({ code: 'SOURCE_DRIFT', file: rel, recorded: rec.sha256, now: now.sha256 });
      }
    } catch {
      issues.push({ code: 'SOURCE_MISSING', file: rel });
    }
  }
  return issues;
}

// ── 宿主替身 + 真实现装配 ──────────────────────────────────────────────────
async function importFrom(root, rel) {
  return import(pathToFileURL(path.join(root, rel)).href);
}

/**
 * 起一份真实现：plugin apply()（src/index.mjs）+ 按固定顺序 registerProvider 真 provider。
 * 宿主面（storageDomain/jobs/tools/systemPrompt/approval/effect）是替身姿势；core/provider 全真。
 * @param {{srcRoot?:string, home?:object, providers?:string[]}} opts
 */
async function bootPlugin(opts = {}) {
  const srcRoot = opts.srcRoot || SRC_ROOT;
  const home = opts.home || makeHome('promptcaps');
  const want = opts.providers || PROVIDER_ORDER;
  const mod = await importFrom(srcRoot, 'index.mjs');
  const sections = [], toolDefs = [], guards = [], logs = [];
  const mklog = (lvl) => (t) => { logs.push(`${lvl}: ${t}`); };
  const ctx = {
    logger: { info: mklog('info'), warn: mklog('warn'), error: mklog('error'), debug: mklog('debug') },
    storageDomain: { defineDomain: (spec) => openDomain({ ...spec, dir: path.join(home.data, 'domains', spec.name) }) },
    jobs: { attachController: async () => null },
    tools: { register: (d) => { toolDefs.push(d); }, guard: (g) => guards.push(g) },
    systemPrompt: { section: (s) => { sections.push(s); } },
    approval: { request: async () => true },
    effect: (fn) => fn(),                       // 同步跑注册回调；disposer 本判据用不上
    storage: { rootDir: () => home.root },
  };
  // config 按宿主姿势补齐（Config schema 的 default 会由宿主填进来；显式 undefined 会把
  // kernel 的 mergeDefaults 默认值打成 undefined —— mergeDefaults 对非对象值直接覆盖）
  const kernel = await mod.apply(ctx, {
    mediaRoot: path.join(home.root, 'media'), providers: [],
    quota: {}, compute: {}, jobs: {}, persist: {}, telemetry: {},
  });
  // provider 走与部署同一条注册路径（kernel.registerProvider；插件白名单 import() 那条路要求
  // 模块导出 createProvider 别名，comfyui/music 导出的是具名工厂 ⇒ 这里显式实例化再注册）
  const mods = {
    comfyui: await importFrom(srcRoot, 'providers/comfyui/provider.mjs'),
    music: await importFrom(srcRoot, 'providers/music/provider.mjs'),
    cloud: await importFrom(srcRoot, 'providers/cloud-provider.mjs'),
    video: await importFrom(srcRoot, 'providers/video-gen/provider.mjs'),
  };
  const made = [];
  if (want.includes('comfyui')) made.push(mods.comfyui.createComfyuiProvider({}));
  if (want.includes('music')) made.push(mods.music.createMusicProvider({ baseUrl: MUSIC_BASE_URL }));
  if (want.includes('cloud')) made.push(mods.cloud.createCloudProvider({ baseUrl: CLOUD_BASE_URL }));
  // 2026-12-09：video 不在默认注册序（PROVIDER_ORDER 固定 ⇒ 冻结文本行序固定），
  // 但投影对账案要它——bootPlugin({providers:['video']}) 单独起一份。
  if (want.includes('video')) made.push(mods.video.createVideoProvider({}));
  for (const p of made) kernel.registerProvider(p);
  const section = sections.find((s) => s.name === 'media-core');
  if (!section) throw failure('DEPENDENCY_MISSING', 'src/index.mjs 没有注册 name=media-core 的 systemPrompt 段（冻结对象不存在）');
  return { kernel, sections, section, toolDefs, guards, logs, home, made, mods, srcRoot };
}

/** 活注册表现数：kernel.providers 是 registerProvider 写入的真 Map（entries 现取）。 */
function liveRegistry(kernel) {
  return [...kernel.providers.entries()].map(([key, holder]) => ({
    key,
    providerName: holder.provider?.name ?? null,
    caps: (holder.capabilities || []).map((c) => ({
      kind: c.kind ?? null, model: c.model ?? null, service: c.service ?? null,
      watch: c.watch ?? null, maxRefs: c.maxRefs ?? null,
      styles: Array.isArray(c.styles) ? [...c.styles] : [],
    })),
  }));
}

// ── 三态对账（纯函数：冻结的期望清单 × 活的注册表）─────────────────────────
// 码语义：required 缺 ⇒ CAP_REQUIRED_MISSING（"悄悄掉了"）；absent 冒出来 ⇒ CAP_ABSENT_PRESENTED
// （"本来就没有"却宣称了）；absent 字段越界 ⇒ CAP_ABSENT_VIOLATED；optional 与记录不符 ⇒
// CAP_OPTIONAL_DRIFT（基线没跟上现实）。全部 logic 红（exit 1）。
function reconcileCaps(manifest, live) {
  const issues = [];
  for (const r of manifest.required || []) {
    const hit = live.some((e) => e.key === r.provider && e.caps.some((c) => c.kind === r.kind && c.model === r.model));
    if (!hit) issues.push({ code: 'CAP_REQUIRED_MISSING', id: r.id, detail: `在册注册表里没有 ${r.provider} 的 ${r.kind}/${r.model}` });
  }
  for (const a of (manifest.absent || []).filter((x) => Array.isArray(x.matchAny))) {
    for (const e of live) {
      for (const c of e.caps) {
        // 扫描面 = 会被宣称出去的位（kind/model/service/注册名/provider 名/styles）；
        // **不扫 notAdvertised** —— 那是"缺席声明"，扫它必误报。
        const ids = [c.kind, c.model, c.service, e.key, e.providerName, ...(c.styles || [])];
        const hit = a.matchAny.find((m) => ids.includes(m));
        if (hit != null) issues.push({ code: 'CAP_ABSENT_PRESENTED', id: a.id, matched: hit, where: `${e.key}:${c.kind}/${c.model}` });
      }
    }
  }
  for (const a of (manifest.absent || []).filter((x) => x.field)) {
    const e = live.find((x) => x.key === a.provider);
    if (!e) continue;                                    // provider 不在册 ⇒ 字段无从违反（required/optional 会报）
    for (const c of e.caps) {
      if (a.equals !== undefined && c[a.field] !== a.equals) {
        issues.push({ code: 'CAP_ABSENT_VIOLATED', id: a.id, detail: `${e.key}.${a.field}=${JSON.stringify(c[a.field])}，应为 ${JSON.stringify(a.equals)}` });
      }
      if (a.notEquals !== undefined && c[a.field] === a.notEquals) {
        issues.push({ code: 'CAP_ABSENT_VIOLATED', id: a.id, detail: `${e.key}.${a.field} 不得为 ${JSON.stringify(a.notEquals)}` });
      }
    }
  }
  for (const o of manifest.optional || []) {
    const present = live.some((e) => e.key === o.provider);
    const want = o.stateAtGeneration === 'present';
    if (present !== want) {
      issues.push({ code: 'CAP_OPTIONAL_DRIFT', id: o.id, detail: `记录 ${o.stateAtGeneration}，实为 ${present ? 'present' : 'absent'}（${o.provider}）` });
    }
  }
  return issues;
}

/** 提示词对账（纯函数）：live 文本 × 冻结基线，字节级。 */
function comparePromptBaseline(liveText, baseline) {
  const buf = Buffer.from(liveText, 'utf8');
  const issues = [];
  const liveHash = sha256(buf);
  if (liveHash !== baseline.promptSha256) issues.push({ code: 'PROMPT_HASH_DRIFT', now: liveHash, baseline: baseline.promptSha256 });
  if (liveText !== baseline.promptText) issues.push({ code: 'PROMPT_TEXT_DRIFT', nowChars: [...liveText].length, baselineChars: [...String(baseline.promptText || '')].length });
  if (buf.length !== baseline.promptBytes) issues.push({ code: 'PROMPT_BYTES_DRIFT', now: buf.length, baseline: baseline.promptBytes });
  return issues;
}

// ── 变异副本（只动临时目录，真实源码零触碰）────────────────────────────────
function mutateCopySrc(mutations) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'promptcaps-mut-'));
  // 2026-12-09 修：副本必须复刻真树的**相对层级**——providers/video-gen/recipe.mjs 用
  // import.meta.url 解 `../../../../docs/attest/…`（真树里上溯 4 级＝插件根，docs/attest
  // 在那里）。只拷 src/ 会少一层 ⇒ 上溯 4 级落到 `/` ⇒ ENOENT '/docs/attest/…'（活体实证）。
  // 修法：嵌套 tmp/dsh-media-core/src ＋ docs/attest 拷到 tmp/docs/attest，
  // 副本内任意位置的相对解析与真树一致；返回值仍是 src 根（三个调用点只当 srcRoot 用）。
  const srcRoot = path.join(tmp, 'dsh-media-core', 'src');
  fs.mkdirSync(srcRoot, { recursive: true });
  fs.cpSync(SRC_ROOT, srcRoot, { recursive: true });
  fs.cpSync(path.join(REPO_ROOT, 'docs', 'attest'), path.join(tmp, 'docs', 'attest'), { recursive: true });
  for (const m of mutations) {
    const abs = path.join(srcRoot, m.rel);
    const src = fs.readFileSync(abs, 'utf8');
    const count = src.split(m.from).length - 1;
    if (count !== 1) {
      fs.rmSync(tmp, { recursive: true, force: true });
      throw failure('BAD_SPEC_ASSEMBLY', `变异目标在 ${m.rel} 命中 ${count} 次（必须恰为 1 次才谈得上"改一个字节"）：${JSON.stringify(m.from.slice(0, 48))}`);
    }
    const out = src.replace(m.from, m.to);
    if (out === src) {
      fs.rmSync(tmp, { recursive: true, force: true });
      throw failure('BAD_SPEC_ASSEMBLY', `变异未改变任何字节：${m.rel}`);
    }
    fs.writeFileSync(abs, out);
  }
  // 返回 src 根（嵌套结构内）；调用方的 rmSync 清它。tmp/docs（attest 副本）随系统 tmpdir 清理。
  return srcRoot;
}
function codepointDiff(a, b) {
  const A = [...a], B = [...b];
  let n = 0;
  const len = Math.max(A.length, B.length);
  for (let i = 0; i < len; i++) if (A[i] !== B[i]) n++;
  return n;
}

// ── 基线/清单的现算与落盘 ──────────────────────────────────────────────────
async function runRounds(rounds = ROUNDS) {
  // 每轮都是**全新一次 boot**（新 home、新 kernel、新注册）——"轮"按生产语义理解：
  // 每轮会话各自装配慢变段；boot 间零变化才算真冻结（同 boot 内重复渲染只证明闭包没变脏）。
  const texts = [], hashes = [];
  for (let i = 0; i < rounds; i++) {
    const home = makeHome(`promptcaps-round${i}`);
    try {
      const b = await bootPlugin({ home });
      const t1 = b.section.text();
      const t2 = b.section.text();                       // 同 boot 内二次渲染：必须相等（闭包无脏状态）
      eq(t1, t2, `round${i}：同 boot 内两次渲染不等（闭包有脏状态）`);
      texts.push(t1);
      hashes.push(sha256(Buffer.from(t1, 'utf8')));
    } finally {
      home.cleanup();
    }
  }
  return { texts, hashes };
}

async function regeneratePromptBaseline() {
  const { texts, hashes } = await runRounds();
  const distinct = new Set(hashes);
  if (distinct.size !== 1) {
    throw failure('PROMPT_NOT_STABLE', `连续 ${ROUNDS} 轮渲染出现 ${distinct.size} 种哈希 —— 现状就不冻结，拒绝落基线：${[...distinct].join(', ')}`);
  }
  const text = texts[0];
  const buf = Buffer.from(text, 'utf8');
  const probe = await bootPlugin({});
  const payload = {
    case: 'prompt-freeze',
    criteria: 'docs/design-implementation.md M0-10：连续 10 轮文本零变化；文本变化却未更新基线 → 判红（风险 11）',
    rounds: ROUNDS,
    generatedAt: new Date().toISOString(),
    generatedBy: 'node tools/accept/m0_promptcaps.mjs --case prompt-freeze --update-baseline',
    generator: { node: process.version, platform: process.platform },
    // 基线由**真实当前实现**现算：下面每个哈希都来自盘上文件/真实渲染，无任何手写数。
    promptSha256: sha256(buf),
    promptBytes: buf.length,
    promptText: text,
    roundHashes: hashes,
    section: { name: probe.section.name, order: probe.section.order, interpolate: probe.section.interpolate },
    registryKeys: [...probe.kernel.providers.keys()],
    provenance: { files: fileProvenance(PROMPT_SOURCE_FILES) },
  };
  probe.home.cleanup();
  fs.mkdirSync(path.dirname(BASELINE_FILE), { recursive: true });
  fs.writeFileSync(BASELINE_FILE, JSON.stringify(payload, null, 2) + '\n');
  process.stdout.write(`baseline written: ${BASELINE_FILE}\n`);
  process.stdout.write(`  promptSha256=${payload.promptSha256} bytes=${payload.promptBytes} rounds=${ROUNDS} registryKeys=${payload.registryKeys.join(',')}\n`);
  return payload;
}

async function regenerateCapsManifest() {
  // 三态清单由真实 provider 源码现算：实例化 → capabilities()（注册表声明之家）+ NOT_ADVERTISED 常量。
  // required/absent 的**判定语义**（哪些必须在册、哪些明说没有）是冻结在清单里的裁量，why 逐条写明。
  const mods = {
    comfyui: await importFrom(SRC_ROOT, 'providers/comfyui/provider.mjs'),
    music: await importFrom(SRC_ROOT, 'providers/music/provider.mjs'),
    cloud: await importFrom(SRC_ROOT, 'providers/cloud-provider.mjs'),
  };
  const comfy = mods.comfyui.createComfyuiProvider({});
  const music = mods.music.createMusicProvider({ baseUrl: MUSIC_BASE_URL });
  const cloud = mods.cloud.createCloudProvider({ baseUrl: CLOUD_BASE_URL });
  const comfyCap = comfy.capabilities()[0];
  const musicCap = music.capabilities()[0];
  const cloudCap = cloud.capabilities()[0];
  if (!comfyCap || !musicCap || !cloudCap) throw failure('DEPENDENCY_MISSING', 'provider capabilities() 为空，无法现算三态清单');
  const payload = {
    case: 'caps',
    criteria: 'docs/design-implementation.md M0-10：required/absent/optional 与注册表源码一致；"本来就没有"与"悄悄掉了"混为一谈 → 判红',
    generatedAt: new Date().toISOString(),
    generatedBy: 'node tools/accept/m0_promptcaps.mjs --case caps --update-caps',
    generator: { node: process.version, platform: process.platform },
    derivation: 'required 条目取自真实 provider capabilities() 现算；absent 名单取自 music 源码 NOT_ADVERTISED 常量；字段判据取自 comfyui capability 声明；optional 记录验收装配的在册状态',
    required: [
      {
        id: 'comfyui:image', provider: 'comfyui', kind: comfyCap.kind, model: comfyCap.model,
        source: 'dsh-media-core/src/providers/comfyui/provider.mjs:capability',
        why: '本机出图链（GGUF+QwenImage21）是 M0 主能力；pickProvider 点名缺席即拒、不偷换后端 ⇒ 它必须在册',
      },
      {
        id: 'music:music', provider: music.name, kind: musicCap.kind, model: musicCap.model,
        source: 'dsh-media-core/src/providers/music/provider.mjs:capabilities()',
        why: '音乐通道走 DGX ACE-Step 原生 API（release_task/query_result/v1/audio，lead 2026-12-05 裁决改道，不再走已离线的 GeekPro :8190 壳）；声明即能力，不宣称没有的',
      },
    ],
    absent: [
      {
        id: 'ace-step-family', matchAny: [...mods.music.NOT_ADVERTISED],
        source: 'dsh-media-core/src/providers/music/provider.mjs:NOT_ADVERTISED',
        why: '盘上无权重 ⇒ 节点在 /object_info 里也不许宣称（"本来就没有"）；谁把它悄悄加进能力矩阵就是红',
      },
      {
        // 2026-12-09：与 capability_expected.json 同步（清单在 70dc02f 已修成 m5 口径，
        // 但生成器默认值停在 M1 口径——--update-caps 一次就会把它冲回 equals:0 判红）。
        id: 'comfyui-i2i', provider: 'comfyui', field: 'maxRefs', equals: 1,
        source: 'dsh-media-core/src/providers/comfyui/provider.mjs:capability.maxRefs（i2i 单参考图，m5 attest）',
        why: 'i2i 单参考图已 attest（docs/attest/m5-comfyui-i2i-2026-12-08.json，2026-12-08）⇒ maxRefs=1；越界双向都红：回 0＝悄悄丢掉已 attest 的能力，变 2+＝悄悄放了没 attest 的输入（2026-12-09 修：m5 落地后本判据未同步，absent 名单停在 M1 口径）',
      },
      {
        id: 'comfyui-ws-watch', provider: 'comfyui', field: 'watch', notEquals: 'ws',
        source: 'dsh-media-core/src/providers/comfyui/provider.mjs:capability.watch 注释',
        why: '/ws 进度属 M1-02（B1 未解），源码明确不声明 ws 能力；watch 冒烟成 ws＝宣称了没实测的通道',
      },
    ],
    optional: [
      {
        id: 'cloud-direct', provider: cloud.name, stateAtGeneration: 'present',
        detail: { kind: cloudCap.kind, model: cloudCap.model },
        why: '云通道按 config.providers/baseUrl 可开关，部署上在不在都合法 ⇒ optional；但验收装配固定注册它，在册状态变了必须显式 --update-caps（optional 不是"随便"，是"在不在都要如实记"）',
      },
    ],
    provenance: { files: fileProvenance(CAPS_SOURCE_FILES) },
  };
  // skills 段保留（真 harness bug 修复，lead 2026-12-06）：skills 是 m0_core --case skill 的
  // 对账对象（"目录里悄悄少一份剧本"的判红依据），但本生成器只现算三态数组——若旧文件里有
  // skills 段而这里不带上，--update-caps 一次就把它静默冲掉。三态数组与 skills 段互不串味
  // （m0_core 明令 skill 条目不得混进 required/absent/optional），所以原样 carry over。
  try {
    if (fs.existsSync(CAPS_FILE)) {
      const prev = JSON.parse(fs.readFileSync(CAPS_FILE, 'utf8'));
      if (Array.isArray(prev.skills) && prev.skills.length >= 1) payload.skills = prev.skills;
    }
  } catch { /* 旧文件坏了不拦再生；skills 缺失由 m0_core --case skill 判红兜底 */ }
  fs.mkdirSync(path.dirname(CAPS_FILE), { recursive: true });
  fs.writeFileSync(CAPS_FILE, JSON.stringify(payload, null, 2) + '\n');
  process.stdout.write(`caps manifest written: ${CAPS_FILE}\n`);
  process.stdout.write(`  required=${payload.required.length} absent=${payload.absent.length} optional=${payload.optional.length}\n`);
  return payload;
}

function loadBaseline() {
  if (!fs.existsSync(BASELINE_FILE)) {
    throw failure('DEPENDENCY_MISSING', `提示词基线未落盘：${BASELINE_FILE} —— 先跑 \`--case prompt-freeze --update-baseline\` 由真实实现现算落盘（基线不许凭空写数；缺基线时本判据拒绝判绿）`);
  }
  return readJson(BASELINE_FILE);
}
function loadCapsManifest() {
  if (!fs.existsSync(CAPS_FILE)) {
    throw failure('DEPENDENCY_MISSING', `能力清单未落盘：${CAPS_FILE} —— 先跑 \`--case caps --update-caps\` 由真实注册表现算落盘`);
  }
  return readJson(CAPS_FILE);
}

// ── case: prompt-freeze ─────────────────────────────────────────────────────
async function casePromptFreeze(h) {
  h.impl('core', 'real', SRC_ROOT);                       // 被测物＝盘上真实现（无替身参与提示词路径）
  const baseline = loadBaseline();
  h.fact('baselineFile', BASELINE_FILE);
  h.fact('baselineGeneratedAt', baseline.generatedAt);

  await h.test('连续 10 轮（每轮全新 boot）渲染字节零变化', async () => {
    eq(baseline.rounds, ROUNDS, '基线记录的轮数与判据原文不符');
    const { texts, hashes } = await runRounds(ROUNDS);
    const distinct = [...new Set(hashes)];
    eq(distinct.length, 1, `10 轮出现 ${distinct.size} 种哈希：${distinct.join(', ')}`);
    eq(hashes[0], baseline.promptSha256, '第 1 轮哈希≠基线哈希（文本变化却未更新基线 → 判红，风险 11）');
    // 字节口径复核：utf8 Buffer 长度、字符数都现数
    const bytes = Buffer.from(texts[0], 'utf8');
    eq(bytes.length, baseline.promptBytes, 'utf8 字节数与基线不符');
    h.fact('rounds', ROUNDS);
    h.fact('roundHashes', hashes);
    h.fact('promptBytes', bytes.length);
    h.fact('promptChars', [...texts[0]].length);
    return { detail: `${ROUNDS} 轮全为 ${hashes[0]}（${bytes.length} B）` };
  });

  await h.test('防空闸门：冻结文本确由注册表现算（非恒定占位）', async () => {
    const home = makeHome('promptcaps-content');
    try {
      const b = await bootPlugin({ home });
      const text = b.section.text();
      eq(b.section.name, 'media-core');
      eq(b.section.interpolate, false, '慢变段必须 interpolate:false（宿主不许再加工，冻结才是字节级）');
      eq(b.section.order, 720, '段 order 漂移（装配姿势变了）');
      ok(text.includes('## 媒体生成（dsh-media-core）'), '缺固定段头');
      for (const frag of ['- comfyui · image/', '- dsh-media-provider-music · music/', '- dsh-media-provider-cloud:direct · image/', '显存准入：unobserved（退化串行，不猜数）']) {
        ok(text.includes(frag), `缺注册表实算片段：${frag}`);
      }
      ok(Buffer.from(text, 'utf8').length >= 200, `文本过短（${Buffer.from(text, 'utf8').length} B），疑似占位`);
      eq(sha256(Buffer.from(text, 'utf8')), baseline.promptSha256, '内容探针 boot 与基线不一致');
      h.fact('registryKeys', [...b.kernel.providers.keys()]);
      h.fact('toolDefs', b.toolDefs.length);
      h.fact('guards', b.guards.length);
      return { detail: `段头+3 条 provider 能力行+显存准入行齐，${Buffer.from(text, 'utf8').length} B` };
    } finally {
      home.cleanup();
    }
  });

  await h.test('与冻结基线逐字节对账（hash/text/bytes 三口径）', async () => {
    const home = makeHome('promptcaps-compare');
    try {
      const b = await bootPlugin({ home });
      const issues = comparePromptBaseline(b.section.text(), baseline);
      eq(issues.length, 0, `基线对账漂移：${JSON.stringify(issues)}`);
      return { detail: `sha256=${baseline.promptSha256} 一致` };
    } finally {
      home.cleanup();
    }
  });

  await h.test('provenance：基线登记的来源文件哈希与盘上现状一致', async () => {
    const issues = verifyProvenance(baseline.provenance?.files);
    eq(issues.length, 0, `来源文件漂移（提示词来源变了但基线未更新）：${JSON.stringify(issues)}`);
    return { detail: `${Object.keys(baseline.provenance?.files || {}).length} 个来源文件哈希一致` };
  });

  await h.test('真变异反证：模板改一个字符（全角冒号→半角）必须被抓住', async () => {
    const tmp = mutateCopySrc([
      { rel: 'index.mjs', from: '纪律：出网', to: '纪律:出网' },     // 单字符变异，命中数=1 由 mutateCopySrc 把门
    ]);
    const home = makeHome('promptcaps-mut1');
    try {
      const b = await bootPlugin({ srcRoot: tmp, home });
      const mutated = b.section.text();
      ok(mutated !== baseline.promptText, '模板改了一个字符、渲染文本却没变 ⇒ 冻结是摆设');
      const diff = codepointDiff(baseline.promptText, mutated);
      ok(diff >= 1, 'diff 计数为 0');
      const issues = comparePromptBaseline(mutated, baseline);
      ok(issues.some((i) => i.code === 'PROMPT_HASH_DRIFT' || i.code === 'PROMPT_TEXT_DRIFT'), `变异未被对账函数报出：${JSON.stringify(issues)}`);
      h.fact('mutation1', { file: 'index.mjs', edit: '纪律：→纪律:', codepointDiff: diff, issues: issues.map((i) => i.code) });
      return { detail: `1 字符变异 → ${diff} 个码位差，对账报 ${issues.map((i) => i.code).join(',')}` };
    } finally {
      home.cleanup();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  await h.test('真变异反证：基线哈希改一位必须被对账函数报漂移', async () => {
    const tampered = JSON.parse(JSON.stringify(baseline));
    const hsh = tampered.promptSha256;
    const flip = hsh.slice(-1) === '0' ? '1' : '0';
    tampered.promptSha256 = hsh.slice(0, -1) + flip;                      // 真改一位，绝不"删断言"
    ok(tampered.promptSha256 !== hsh, '篡改没改成哈希');
    const home = makeHome('promptcaps-mut2');
    try {
      const b = await bootPlugin({ home });
      const issues = comparePromptBaseline(b.section.text(), tampered);
      ok(issues.some((i) => i.code === 'PROMPT_HASH_DRIFT'), `基线改一位却未被报出：${JSON.stringify(issues)}`);
      const clean = comparePromptBaseline(b.section.text(), baseline);
      eq(clean.length, 0, '未篡改的基线反而报漂移（对账函数自身坏了）');
      h.fact('mutation2', { tampered: tampered.promptSha256, original: hsh });
      return { detail: '基线哈希改一位 → PROMPT_HASH_DRIFT；未篡改对照 0 漂移' };
    } finally {
      home.cleanup();
    }
  });
}

// ── case: caps ──────────────────────────────────────────────────────────────
async function caseCaps(h) {
  h.impl('core', 'real', SRC_ROOT);
  const manifest = loadCapsManifest();
  h.fact('capsFile', CAPS_FILE);
  h.fact('capsGeneratedAt', manifest.generatedAt);

  const home = makeHome('promptcaps-caps');
  let live;
  try {
    const b = await bootPlugin({ home });
    live = liveRegistry(b.kernel);
    h.fact('liveRegistryKeys', live.map((e) => e.key));
    h.fact('liveCapCount', live.reduce((n, e) => n + e.caps.length, 0));

    await h.test('活注册表现数：三个真 provider 都在册（键名/能力数现数）', async () => {
      deepEq(live.map((e) => e.key).sort(), ['comfyui', 'dsh-media-provider-cloud:direct', 'dsh-media-provider-music'], '注册表键名与验收装配不符');
      ok(live.every((e) => e.caps.length >= 1), '有注册表条目 capabilities 为空');
      return { detail: `${live.length} 个 provider / ${live.reduce((n, e) => n + e.caps.length, 0)} 条能力` };
    });

    await h.test('required 对账：清单要求在册的能力全部真实在册（provider+kind+model 全等）', async () => {
      ok(Array.isArray(manifest.required) && manifest.required.length >= 2, 'required 条目过少（<2），清单疑似残缺');
      const issues = reconcileCaps({ required: manifest.required }, live);
      eq(issues.length, 0, `required 缺位（"悄悄掉了"）：${JSON.stringify(issues)}`);
      return { detail: `${manifest.required.length} 条 required 全在册：${manifest.required.map((r) => r.id).join(', ')}` };
    });

    await h.test('absent 名单对账：ACE-Step 家族没有被任何能力宣称（名单与源码常量现值一致）', async () => {
      const musicMod = await importFrom(SRC_ROOT, 'providers/music/provider.mjs');
      const entry = (manifest.absent || []).find((a) => a.id === 'ace-step-family');
      ok(entry, '清单缺 ace-step-family absent 条目');
      deepEq([...entry.matchAny].sort(), [...musicMod.NOT_ADVERTISED].sort(), 'absent 名单与 music 源码 NOT_ADVERTISED 现值不一致（清单没跟住源码）');
      const issues = reconcileCaps({ absent: [entry] }, live);
      eq(issues.length, 0, `"本来就没有"的能力冒出来了：${JSON.stringify(issues)}`);
      return { detail: `扫描 ${live.length} provider 的能力声明面，0 命中 ${entry.matchAny.join('/')}` };
    });

    await h.test('absent 字段对账：comfyui maxRefs=1（i2i 单参考图，m5 attest 2026-12-08）、watch≠ws（/ws 未实测）', async () => {
      const fieldEntries = (manifest.absent || []).filter((a) => a.field);
      ok(fieldEntries.length >= 2, '字段型 absent 条目少于 2（i2i/ws 两条判据缺一不可）');
      const issues = reconcileCaps({ absent: fieldEntries }, live);
      eq(issues.length, 0, `absent 字段越界：${JSON.stringify(issues)}`);
      return { detail: `${fieldEntries.map((a) => `${a.id}(${a.field})`).join(', ')} 全部守住了源码声明` };
    });

    await h.test('optional 对账：cloud 在册状态与清单记录一致（在不在都要如实记）', async () => {
      ok(Array.isArray(manifest.optional) && manifest.optional.length >= 1, 'optional 条目缺失');
      const issues = reconcileCaps({ optional: manifest.optional }, live);
      eq(issues.length, 0, `optional 漂移（基线没跟上现实）：${JSON.stringify(issues)}`);
      return { detail: manifest.optional.map((o) => `${o.id}=${o.stateAtGeneration}`).join(', ') };
    });

    await h.test('provenance：注册表来源文件哈希与清单登记一致', async () => {
      const issues = verifyProvenance(manifest.provenance?.files);
      eq(issues.length, 0, `注册表来源变了但 capability_expected.json 未更新：${JSON.stringify(issues)}`);
      return { detail: `${Object.keys(manifest.provenance?.files || {}).length} 个来源文件哈希一致` };
    });

    // 2026-12-09 r2v 单选回归教训：provider 能力声明了 maxRefsByMode（r2v 九张），但 kernel
    // 投影白名单漏发 ⇒ 客户端拿到的是投影对象 ⇒ r2vMaxRefs 兜底 1 ⇒ 九张多选退化单选
    // （provider 声明了、客户端读不到＝另一种静默丢）。本案钉「provider 声明 → 投影下发」
    // 同源：客户端要读的字段必须随能力下发。
    await h.test('kernel 投影随能力下发 maxRefsByMode：h3 r2v=9/i2v=1（客户端可读，投影不漏字段）', async () => {
      const home3 = makeHome('promptcaps-proj');
      try {
        const b = await bootPlugin({ home: home3, providers: ['video'] });
        const caps = b.kernel.providerCapabilities();
        const h3 = caps.find((c) => c && /minimax/i.test(String(c.model)));
        ok(!!h3, 'h3 能力缺席（video 投影为空）');
        ok(h3.modes.includes('r2v'), `h3 modes 应含 r2v（实得 ${JSON.stringify(h3.modes)}）`);
        eq(h3.maxRefsByMode && h3.maxRefsByMode.r2v, 9, 'maxRefsByMode.r2v 应为 9——投影漏发此字段＝客户端多选退化单选（2026-12-09 教训）');
        eq(h3.maxRefsByMode && h3.maxRefsByMode.i2v, 1, 'maxRefsByMode.i2v 应为 1（首帧单图）');
        // 回归：2026-08 矩阵补足字段不因本次 addition 丢失
        ok(Array.isArray(h3.recipes) && h3.recipes.includes('minimax.h3.fl2va.r2v'), 'r2v 配方应在投影 recipes 清单');
        eq(h3.recipeModes && h3.recipeModes['minimax.h3.fl2va.r2v'], 'r2v', 'recipeModes 应同源下发');
        return { detail: `投影带出：modes=${h3.modes.join('|')} maxRefsByMode=${JSON.stringify(h3.maxRefsByMode)}` };
      } finally {
        home3.cleanup();
      }
    });

    await h.test('真变异反证①：music 能力 kind 改成 ace_step ⇒ absent+required 双红必须被抓住', async () => {
      const tmp = mutateCopySrc([
        { rel: 'providers/music/provider.mjs', from: "capabilities: () => [{\n      kind: 'music',", to: "capabilities: () => [{\n      kind: 'ace_step'," },
      ]);
      const home2 = makeHome('promptcaps-capmut1');
      try {
        const b = await bootPlugin({ srcRoot: tmp, home: home2 });
        const mutatedLive = liveRegistry(b.kernel);
        const issues = reconcileCaps(manifest, mutatedLive);
        const codes = issues.map((i) => i.code);
        ok(codes.includes('CAP_ABSENT_PRESENTED'), `宣称了"本来就没有"的能力却没被报出：${JSON.stringify(issues)}`);
        ok(codes.includes('CAP_REQUIRED_MISSING'), `原 music 能力掉了却没被报出：${JSON.stringify(issues)}`);
        h.fact('capMutation1', { edit: "kind 'music'→'ace_step'", codes });
        return { detail: `变异被双码报出：${[...new Set(codes)].join(',')}` };
      } finally {
        home2.cleanup();
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    });

    await h.test('真变异反证②：comfyui maxRefs 1→2 ⇒ i2i absent 越界必须被抓住', async () => {
      // 2026-12-09 修：变异目标跟随真实现——4f81dd6 起 comfyui i2i maxRefs 已是 1
      //（attest m5/m6），旧目标 'maxRefs: 0,' 零命中 ⇒ BAD_SPEC_ASSEMBLY。
      const tmp = mutateCopySrc([
        { rel: 'providers/comfyui/provider.mjs', from: 'maxRefs: 1,', to: 'maxRefs: 2,' },
      ]);
      const home2 = makeHome('promptcaps-capmut2');
      try {
        const b = await bootPlugin({ srcRoot: tmp, home: home2 });
        const issues = reconcileCaps(manifest, liveRegistry(b.kernel));
        const hit = issues.find((i) => i.code === 'CAP_ABSENT_VIOLATED' && i.id === 'comfyui-i2i');
        ok(hit, `maxRefs 变 2（悄悄支持了未 attest 的 i2i）却没被报出：${JSON.stringify(issues)}`);
        h.fact('capMutation2', { edit: 'maxRefs 1→2', hit: hit.id });
        return { detail: `CAP_ABSENT_VIOLATED/${hit.id}：${hit.detail}` };
      } finally {
        home2.cleanup();
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    });

    await h.test('真变异反证③（装配级）：不注册 cloud ⇒ optional_drift 必须报且只报这一条', async () => {
      const home2 = makeHome('promptcaps-capmut3');
      try {
        const b = await bootPlugin({ home: home2, providers: ['comfyui', 'music'] });
        const issues = reconcileCaps(manifest, liveRegistry(b.kernel));
        eq(issues.length, 1, `期望恰好 1 条漂移，实得：${JSON.stringify(issues)}`);
        eq(issues[0].code, 'CAP_OPTIONAL_DRIFT', '报的不是 optional 漂移（误报/漏报）');
        h.fact('capMutation3', { edit: '不注册 cloud', issues: issues.map((i) => i.code) });
        return { detail: 'cloud 掉册 → 仅 CAP_OPTIONAL_DRIFT，无误报' };
      } finally {
        home2.cleanup();
      }
    });

    await h.test('真变异反证④（装配级）：只注册 music ⇒ required_missing+optional_drift 必须被抓住', async () => {
      const home2 = makeHome('promptcaps-capmut4');
      try {
        const b = await bootPlugin({ home: home2, providers: ['music'] });
        const issues = reconcileCaps(manifest, liveRegistry(b.kernel));
        const codes = issues.map((i) => i.code);
        ok(codes.includes('CAP_REQUIRED_MISSING'), `comfyui 掉册却没被报出：${JSON.stringify(issues)}`);
        ok(codes.includes('CAP_OPTIONAL_DRIFT'), `cloud 掉册却没被报出：${JSON.stringify(issues)}`);
        h.fact('capMutation4', { edit: '只注册 music', codes });
        return { detail: `music-only 装配 → ${[...new Set(codes)].join(',')}` };
      } finally {
        home2.cleanup();
      }
    });
  } finally {
    home.cleanup();
  }
}

// ── 最小断言数自守（case_floor.mjs 是共享表，本 lane 不越权改它）──────────
async function enforceFloor(h, caseName) {
  const floor = MIN_ASSERTIONS[caseName] || 1;
  const ran = h.checks().length;                    // 含此前所有 pass/fail/skipped（本条自身即将入列）
  ok(ran >= floor - 1, `断言数 ${ran} 低于下限 ${floor}（case_floor 表外的自守下限）⇒ 判据哑了或被截断`);
  h.fact('assertionFloor', { case: caseName, floor, ranBeforeThisCheck: ran });
  return { detail: `实跑 ${ran}+1 ≥ 下限 ${floor}` };
}

async function main() {
  const argv = parseArgs(process.argv.slice(2));
  const c = argv.case;
  if (!c) return usage(`必须 --case <${CASES.join('|')}>`);
  if (!CASES.includes(c)) return usage(`未知 --case：${c}（可用：${CASES.join(', ')}）`);
  const h = createHarness({ script: 'm0_promptcaps.mjs', caseName: c, argv });
  if (argv.updateBaseline) await regeneratePromptBaseline();
  if (argv.updateCaps) await regenerateCapsManifest();
  if (c === 'prompt-freeze' || c === 'all') {
    h.useGroup('prompt-freeze');
    await casePromptFreeze(h);
  }
  if (c === 'caps' || c === 'all') {
    h.useGroup('caps');
    await caseCaps(h);
  }
  // 最小断言数自守放在最后：此时 checks 里是全部判据断言，下限按本次 --case 的总量取。
  await h.test('assertions/最小断言数', () => enforceFloor(h, c));
  return h.finish();
}

const caseArg = process.argv.slice(2).find((a, i, arr) => (arr[i - 1] === '--case' || a.startsWith('--case=')));
const code = await runMain('m0_promptcaps.mjs', typeof caseArg === 'string' ? caseArg.replace(/^--case=?/, '') : null, main, { args: process.argv.slice(2) });
process.exit(code);