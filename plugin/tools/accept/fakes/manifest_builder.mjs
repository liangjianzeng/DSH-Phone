// 判据侧的 manifest 装配 + ProviderCtx 装配（Lane A · 验收基座）
// ────────────────────────────────────────────────────────────────────────────
// 为什么放这里：`AssetManifest` 的**字段形状唯一事实源是 test-fixtures/manifests/
// base.valid.json**（与 §2.7 生产者矩阵逐行对齐）。判据脚本要造产物就 clone 它、
// 只覆盖该覆盖的块，避免"脚本里再手写一份字段表"造成两处漂移。
// core 自算块（身份/实测/truth/evidence/usage/delivery）在这里按矩阵填，provider 只
// 交出它该自报的 reported + lineageBits —— 真实现落地后由 Lane 的 core 自己填。
'use strict';
import fs from 'node:fs';
import path from 'node:path';
import { FIXTURES, readJson } from '../lib/util.mjs';

export function baseManifest() {
  return structuredClone(readJson(path.join(FIXTURES, 'manifests', 'base.valid.json')));
}
export function defectList() {
  return readJson(path.join(FIXTURES, 'manifests', 'defects.json')).defects;
}
export function applyDefect(base, defect) {
  const m = structuredClone(base);
  for (const op of defect.mutate || []) {
    const ks = op.path.split('.');
    let cur = m;
    for (const k of ks.slice(0, -1)) {
      if (cur[k] == null || typeof cur[k] !== 'object') { cur = null; break; }
      cur = cur[k];
    }
    if (!cur) throw new Error(`applyDefect ${defect.id}: 路径 ${op.path} 不存在`);
    if (op.op === 'delete') delete cur[ks.at(-1)];
    else if (op.op === 'set') cur[ks.at(-1)] = structuredClone(op.value);
    else throw new Error(`applyDefect: 未知 op ${op.op}`);
  }
  return m;
}

/**
 * 把 provider 自报位 + core 实测位装配成一条完整 manifest。
 * @param {object} p
 * @param {object} p.spec          GenerationSpec
 * @param {object} p.bits          provider.artifacts() 的一项（bytes/reported/lineage/evidenceBits）
 * @param {object} p.run           RunRecord（供血缘）
 * @param {string} [p.kind]        覆盖 kind（video/music 用例）
 * @param {object} [p.measured]    实测覆盖 {width,height,durationMs,fps}
 * @param {object} [p.usage]       用量（未观测必须传 null）
 * @param {object} [p.compliance]  合规覆盖
 * @param {object} [p.evidence]    取证覆盖
 */
export function buildManifest({ spec = {}, bits = {}, run = {}, kind, measured = {}, usage = {}, compliance = {}, evidence = {}, truth = {} } = {}) {
  const m = baseManifest();
  m.kind = kind || spec.kind || 'image';
  m.id = 'sha256:RECOMPUTED';
  const isImageLike = ['image', 'video', 'music'].includes(m.kind);
  m.mime = m.kind === 'video' ? 'video/mp4' : m.kind === 'music' ? 'audio/mpeg' : 'image/png';
  m.width = isImageLike ? (measured.width ?? 1024) : (measured.width ?? null);
  m.height = isImageLike ? (measured.height ?? 576) : (measured.height ?? null);
  m.durationMs = measured.durationMs ?? null;
  m.fps = measured.fps ?? null;
  m.reported = { bytes: bits.reported?.bytes ?? null, dims: bits.reported?.dims ?? null, duration: bits.reported?.duration ?? null };
  Object.assign(m.lineage, {
    jobId: run.jobId ?? 'media-fixture1', sessionId: run.sessionId ?? 'ses_fixture', turn: run.turn ?? 1,
    toolCallId: run.toolCallId ?? 'tc_fixture', parentAssets: [],
  }, bits.lineage || {});
  Object.assign(m.truth, truth);
  Object.assign(m.compliance, compliance);
  if (compliance.consent === undefined && !('consent' in compliance)) m.compliance.consent = baseManifest().compliance.consent;
  Object.assign(m.evidence, { host: bits.evidenceBits?.host ?? 'fixture', externalId: bits.evidenceBits?.externalId ?? null, wallMs: 1000, warmMs: null, out: 'n/a', attestRef: 'docs/attest/geekpro-2026-12-03.json' }, evidence);
  Object.assign(m.usage, {
    gpuMs: usage.gpuMs ?? 1000, vramPeakMiB: usage.vramPeakMiB ?? null, vramMs: usage.vramMs ?? null, queueWaitMs: usage.queueWaitMs ?? null,
    source: { gpuMs: usage.gpuMs == null ? null : 'measured', vramPeakMiB: usage.vramPeakMiB == null ? null : 'reported', vramMs: usage.vramMs == null ? null : 'reported', queueWaitMs: usage.queueWaitMs == null ? null : 'measured', ...(usage.source || {}) },
  });
  m.runId = run.runId ?? 'mr-fixture';
  return m;
}

/** ProviderCtx（§2.2）：provider 拿不到裸 fetch/fs，只能经这里给的受控面。 */
export function makeProviderCtx({ home, worker, runId = 'run-fixture', sessionId = 'ses_fixture', authRef = null, logSink, clock = () => Date.now(), signal }) {
  const http = (opts) => worker.http(opts);
  http.download = (opts) => worker.download(opts);
  http.sseOpen = (opts) => worker.sseOpen(opts);
  http.cancel = (id, reason) => worker.cancel(id, reason);
  const ctx = {
    runId, sessionId,
    signal: signal || new AbortController().signal,
    tempDir: home.temp,
    log: (level, text) => logSink?.write(level, text),
    http,
    authRef,
    secrets: { async resolve(ref) { return worker.authAcquire(ref).headerValue; } },
    clock,
    writeTemp(p, buf) {
      const rel = path.relative(home.temp, p);
      if (rel.startsWith('..')) throw new Error(`tempDir 之外禁写：${p}`);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, buf);
      return p;
    },
    readTemp(p) {
      if (!p || !fs.existsSync(p)) return null;
      const rel = path.relative(home.temp, p);
      if (rel.startsWith('..')) throw new Error(`tempDir 之外禁读：${p}`);
      return fs.readFileSync(p);
    },
  };
  if (typeof authRef === 'function') {
    // 一次性 ticket：每次**访问**现签一张（submit / cancel / poll 各拿自己的票）
    Object.defineProperty(ctx, 'authRef', { get: () => authRef(), enumerable: true });
  }
  return ctx;
}
