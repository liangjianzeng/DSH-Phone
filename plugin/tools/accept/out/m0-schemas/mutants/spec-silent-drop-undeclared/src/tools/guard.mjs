// 四工具共用的闸门（M0-14：guard / 确认票 / 审批 / 返回上限 / 无偷换）
// ────────────────────────────────────────────────────────────────────────────
// 判据吃这里的四件事：
//   · **确认票先行**：先出票（含预计 gpuMs / queueWaitMs 与对端），拿到人工确认才动字节；
//   · **审批未通过 → 零出站**：`provider.submit` 的调用次数必须一次都不涨；
//   · **返回 ≤ 2 KB**：宿主 registry 不执行 `outputLimitBytes`（Spike A 实测），超限自己
//     落 tempDir + 回摘要 + `truncatedBy`，**不静默截断**；
//   · **无静默降级、无后端偷换**：provider/kind/capability 对不上就是错，不换个能跑的顶上。
'use strict';

import fs from 'node:fs';
import path from 'node:path';
import { fail, APPROVAL_ACTIONS_EXPORT } from './codes.mjs';

const MAX_RETURN_BYTES = 2048;
const DEFAULT_TICKET_TTL_MS = 5 * 60 * 1000;

/** 确认票账本（进程内；跨重启的在途票由 media_runs 承载，这里只保管短命票据）。 */
export function createTicketLedger({ clock = () => Date.now(), ttlMs = DEFAULT_TICKET_TTL_MS, log = () => {} } = {}) {
  const tickets = new Map();
  let n = 0;
  return {
    issue({ sessionId, spec, provider, estimate, actions, reason }) {
      const id = `ct-${(++n).toString().padStart(4, '0')}-${Math.random().toString(36).slice(2, 8)}`;
      const rec = {
        id, sessionId: sessionId ?? null, provider: provider ?? null,
        specDigest: digest(spec), estimate: estimate || null, actions: [...(actions || [])],
        reason: reason ?? null, issuedAt: clock(), expiresAt: clock() + ttlMs, confirmedAt: null, consumedAt: null,
      };
      tickets.set(id, rec);
      log('info', `确认票 ${id} 出票：actions=${rec.actions.join(',')} estimate=${JSON.stringify(rec.estimate)} provider=${rec.provider}`);
      return { ...rec };
    },
    peek(id) {
      const rec = tickets.get(id);
      return rec ? { ...rec } : null;
    },
    /** 一次性消费：过期/已用/与本次 spec 不符一律拒（不"再给一次机会"）。 */
    consume(id, { sessionId, spec, provider } = {}) {
      const rec = tickets.get(id);
      if (!rec) throw fail('BAD_SPEC', `确认票 ${id} 不存在或已过期 → 重新出票（不认旧票）`);
      if (rec.consumedAt) throw fail('BAD_SPEC', `确认票 ${id} 已被使用（一次性）`);
      if (clock() > rec.expiresAt) throw fail('BAD_SPEC', `确认票 ${id} 超时（TTL ${ttlMs} ms）→ 重新出票`);
      if (rec.specDigest !== digest(spec)) throw fail('BAD_SPEC', `确认票 ${id} 与本次 spec 不符（票面参数被改过 → 拒，不按新参数放行）`);
      if (provider && rec.provider && rec.provider !== provider) throw fail('BAD_SPEC', `确认票 ${id} 的 provider=${rec.provider} 与本次 ${provider} 不符（不许换后端复用旧票）`);
      if (sessionId != null && rec.sessionId != null && rec.sessionId !== sessionId) throw fail('MANAGER_DENIED', `确认票 ${id} 不属于本会话`);
      rec.consumedAt = clock();
      return { ...rec };
    },
    confirm(id) {
      const rec = tickets.get(id);
      if (!rec) throw fail('BAD_SPEC', `确认票 ${id} 不存在`);
      rec.confirmedAt = clock();
      return { ...rec };
    },
    list: () => [...tickets.values()].map((r) => ({ ...r })),
    size: () => tickets.size,
  };
}

function digest(obj) {
  const seen = new WeakSet();
  const walk = (x) => {
    if (x === undefined) return '__undefined__';
    if (typeof x === 'function') return '__fn__';
    if (x === null || typeof x !== 'object') return x;
    if (seen.has(x)) return '__circular__';
    seen.add(x);
    if (Array.isArray(x)) return x.map(walk);
    const out = {};
    for (const k of Object.keys(x).sort()) out[k] = walk(x[k]);
    return out;
  };
  try {
    return JSON.stringify(walk(obj));
  } catch {
    return String(obj);
  }
}

/**
 * 本地端点判定（2026-12-09 用户裁决「本地全部免票」）：只有明确的 loopback 端点
 * （127.0.0.0/8、::1、localhost）才算本地；解析失败/缺省/空 ⇒ false（fail-closed，
 * 不豁免）。豁免只减"人工审批"这一步，票照常出、账照常记、对端照常亮在票面。
 * @param {string} url 对端 baseUrl（如 http://127.0.0.1:8188）
 * @returns {boolean}
 */
export function isLoopbackUrl(url) {
  if (typeof url !== 'string' || !url.trim()) return false;
  let h;
  try { h = new URL(url.trim()).hostname; } catch { return false; }
  h = String(h).replace(/^\[|\]$/g, '').toLowerCase();
  if (h === 'localhost' || h === '::1' || h === '::ffff:127.0.0.1') return true;
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h);
}

/**
 * 人工审批（`ctx.approval` 的抽象）。四动作都在这里过：**先出票、再审批、才动字节**。
 * @param {object} deps core 注入面（`approval` 或 `approve` 二选一）
 * @param {string[]} actions 需要的确认动作
 * @param {object} detail 票面内容（给用户看的：对端、预计耗时、是否花钱）
 */
export async function requestApproval(deps, actions, detail = {}) {
  const need = [...new Set(actions || [])];
  for (const a of need) {
    if (!APPROVAL_ACTIONS_EXPORT.includes(a)) throw fail('BAD_SPEC', `未知确认动作 ${a}（只认 ${APPROVAL_ACTIONS_EXPORT.join('/')}）`);
  }
  if (!need.length) return { approved: true, actions: [], note: 'no-approval-needed' };
  const approval = deps?.approval;
  let approved = false;
  let decisionBy = null;
  if (approval && typeof approval.request === 'function') {
    const r = await approval.request({ actions: need, ...detail });
    approved = r === true || r?.approved === true;
    decisionBy = 'ctx.approval.request';
  } else if (approval && typeof approval.decide === 'function') {
    // `decide` 允许同步（判据的替身 `() => true`）也允许异步（宿主弹窗要等人点）——
    // 一律 await：只认同步返回值的话，宿主给个 async decide 就会被当成"没同意"，
    // 表现是"用户明明点了确认却永远 EGRESS_DENIED"，极难查。
    const r = await approval.decide({ actions: need, ...detail });
    approved = r === true || r?.approved === true;
    decisionBy = 'ctx.approval.decide';
    if (typeof approval.requests?.push === 'function') approval.requests.push({ actions: need, approved, at: deps?.clock?.() ?? Date.now(), ...detail });
  } else if (typeof deps?.approve === 'function') {
    approved = (await deps.approve({ actions: need, ...detail })) === true;
    decisionBy = 'deps.approve';
  } else {
    // 没有审批通道 = 无法确认 → 一律拒（fail-closed），不"当作已同意"
    throw fail('EGRESS_DENIED', `缺少审批通道（ctx.approval 未注入）：${need.join('/')} 无法确认 → 拒绝出站`);
  }
  if (!approved) {
    // 审批未过 → 上游不得产生任何出站；这条断言由判据用 provider.__trace.submits 复核
    throw fail('EGRESS_DENIED', `人工审批未通过：${need.join('/')} → 未提交、未产生任何出站`, { actions: need, decisionBy, stage: 'submit' });
  }
  return { approved: true, actions: need, decisionBy };
}

/**
 * provider 选取：**无后端偷换**。
 * · 指定了 provider 却没注册 → BAD_SPEC（不换个 provider 顶上）；
 * · 没指定且候选 >1 → BAD_SPEC（要求显式指定，绝不"挑一个看起来能跑的"）；
 * · 能力矩阵不覆盖该 kind → BAD_SPEC（也不换 kind）。
 */
export function selectProvider(deps, spec) {
  const registry = deps?.providers || {};
  const entries = registry instanceof Map ? [...registry.entries()] : Object.entries(registry);
  if (!entries.length) throw fail('DEPENDENCY_MISSING', '没有注册任何 provider → 无法生成（不内置兜底后端）');
  const find = (name) => entries.find(([k, p]) => k === name || p?.name === name)?.[1];
  let picked = null;
  let pickedName = null;
  if (spec.provider) {
    picked = find(spec.provider);
    pickedName = spec.provider;
    if (!picked) {
      throw fail('BAD_SPEC', `provider="${spec.provider}" 未注册（现有：${entries.map(([k]) => k).join(', ')}）→ 拒绝执行，**不自动换 provider**`, { available: entries.map(([k]) => k) });
    }
  } else {
    const capable = entries.filter(([, p]) => capabilityCovers(p, spec));
    if (!capable.length) {
      throw fail('BAD_SPEC', `没有 provider 的能力矩阵覆盖 kind=${spec.kind} → 拒绝执行，**不改 kind 顶上**（可先 media_service{action:"models"} 查可用性）`);
    }
    if (capable.length > 1) {
      throw fail('BAD_SPEC', `kind=${spec.kind} 有 ${capable.length} 个候选 provider（${capable.map(([k]) => k).join(', ')}）→ 必须显式指定 spec.provider，不替用户挑`, { available: capable.map(([k]) => k) });
    }
    [pickedName, picked] = capable[0];
  }
  const cap = capabilityOf(picked, spec);
  if (!cap) throw fail('BAD_SPEC', `${pickedName} 未声明 kind=${spec.kind} 的能力 → 拒绝执行，不降级执行`);
  if (cap.directOnly === false && spec.render?.variants > (cap.maxVariants ?? 1)) {
    throw fail('BAD_SPEC', `${pickedName} 最多 ${cap.maxVariants} 个变体，要了 ${spec.render.variants} → 拒，不悄悄减变体`);
  }
  return { provider: picked, providerName: pickedName, capability: cap };
}

function capabilityOf(provider, spec) {
  const caps = typeof provider?.capabilities === 'function' ? provider.capabilities() : [];
  const list = Array.isArray(caps) ? caps : [];
  const byKind = list.filter((c) => c && (c.kind === spec.kind || (Array.isArray(c.kind) && c.kind.includes(spec.kind))));
  if (byKind.length <= 1) return byKind[0] || null;
  // 同 kind 多能力（video h3/ltx 双链）：spec 显式点名 recipeId/engine 就按它选；
  // 点名的配方没有任何能力覆盖 ⇒ 响亮拒，**不默认抓第一个**（票面/summary 会报错锚）。
  const pp = spec?.providerParams || {};
  if (typeof pp.recipeId === 'string' && pp.recipeId.trim()) {
    const hit = byKind.find((c) => Array.isArray(c.recipes) && c.recipes.includes(pp.recipeId.trim()));
    if (!hit) throw fail('BAD_SPEC', `recipeId=${pp.recipeId} 不在任何能力的 recipes 覆盖内（${byKind.map((c) => (c.recipes || []).join(',')).join(' | ') || '无声明'}）→ 拒不猜能力`, { candidates: byKind.map((c) => c.recipes || []) });
    return hit;
  }
  if (typeof pp.engine === 'string' && pp.engine.trim()) {
    const hit = byKind.find((c) => c.engine === pp.engine.trim());
    if (hit) return hit;
  }
  return byKind[0];
}

function capabilityCovers(provider, spec) {
  return !!capabilityOf(provider, spec);
}

/**
 * 提交前的"偷换"对账：compile 出来的 task 必须仍是同一个 kind / provider / recipe。
 * 任何一环被悄悄换掉（例如把 img2img 降级成 t2i）都判 `BAD_SPEC` / `RECIPE_DRIFT`。
 */
export function assertNoSubstitution({ spec, task, capability, providerName, expectedRecipe, providerInternalName }) {
  if (!task || typeof task !== 'object') throw fail('BAD_SPEC', 'compile 没返回 BackendTask');
  if (task.kind && task.kind !== spec.kind) throw fail('BAD_SPEC', `compile 把 kind 从 ${spec.kind} 换成了 ${task.kind} → 静默降级，拒`);
  // 2026-12-09：注册表键与 provider 内部名（PROVIDER_NAME）是同一身份的两种写法，都认。
  if (task.provider && providerName && String(task.provider) !== String(providerName)
    && (providerInternalName == null || String(task.provider) !== String(providerInternalName))
    && !String(task.provider).startsWith('dsh-media-provider')) {
    throw fail('BAD_SPEC', `compile 交回的任务指向别的 provider（${task.provider} ≠ ${providerName}）→ 后端偷换，拒`);
  }
  if (expectedRecipe && task.recipe?.sha16 && task.recipe.sha16 !== expectedRecipe) {
    throw fail('RECIPE_DRIFT', `recipe sha16 漂移：期望 ${expectedRecipe}，实得 ${task.recipe.sha16} → 拒（三重锁第一环）`);
  }
  if (capability?.watch === 'none' && task.externalId) {
    throw fail('BAD_SPEC', `能力矩阵说 watch:none，任务却带了 externalId → 契约不符，拒（直取型不得伪装成队列型）`);
  }
  return true;
}

/** 返回体上限：超限落 tempDir，只回摘要 + preview + `truncatedBy`（不静默截断）。 */
export function boundReturn(obj, { limit = MAX_RETURN_BYTES, tempDir, crypto, log = () => {} } = {}) {
  const json = safeStringify(obj);
  const bytes = Buffer.byteLength(json, 'utf8');
  if (bytes <= limit) return { value: obj, bytes, truncated: false };
  if (!tempDir) throw fail('BAD_SPEC', `返回体 ${bytes} B 超过 ${limit} B，且没有 tempDir 可落 → 判实现缺陷（不静默截断）`);
  const name = `tool-return-${(crypto?.randomBytes?.(4).toString('hex') ?? Math.random().toString(16).slice(2))}.json`;
  const abs = path.join(tempDir, name);
  fs.mkdirSync(tempDir, { recursive: true });
  fs.writeFileSync(abs, json, { mode: 0o600 });
  log('warn', `工具返回 ${bytes} B 超 ${limit} B → 落 ${name}，只回摘要（truncatedBy=core.outputLimitBytes）`);
  return {
    value: {
      summary: summarize(obj),
      preview: json.slice(0, 200),
      fileRef: name,
      bytes,
      truncated: true,
      truncatedBy: 'core.outputLimitBytes',
    },
    bytes,
    truncated: true,
  };
}

function summarize(obj) {
  if (obj === null || typeof obj !== 'object') return { type: typeof obj, value: obj };
  if (Array.isArray(obj)) return { type: 'array', length: obj.length };
  const out = { type: 'object', keys: [] };
  for (const [k, v] of Object.entries(obj)) {
    if (out.keys.length >= 20) break;
    out.keys.push(Array.isArray(v) ? `${k}[](${v.length})` : typeof v === 'object' && v ? `${k}{}` : `${k}=${typeof v}`);
  }
  return out;
}

export function safeStringify(v) {
  const seen = new WeakSet();
  return JSON.stringify(v, (k, x) => {
    if (typeof x === 'function') return '__fn__';
    if (x === null || typeof x !== 'object') return x;
    if (seen.has(x)) return '__circular__';
    seen.add(x);
    return x;
  });
}

export const RETURN_LIMIT_BYTES = MAX_RETURN_BYTES;
