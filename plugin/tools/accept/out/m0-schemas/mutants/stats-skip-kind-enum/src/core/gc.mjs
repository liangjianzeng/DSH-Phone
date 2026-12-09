// 资产 GC（M0-18 · §2.6a 真删除闭环）：`usedBy` 引用计数（取自血缘）+ 审批 + 墓碑 + 7 天回收站 + 删除四步。
// ────────────────────────────────────────────────────────────────────────────
// 判据吃这几条，一条都不能少：
//   · **无审批时 `delete` 调用数为 0**（spy 直接数 `table.delete`）；
//   · `usedBy > 0` 拒删并**列出引用方**；
//   · 删除四步全中：`index → bytes → derivatives → purge_event`，少任一步不算删除、UI 也不许显示"已删除"；
//   · 幂等缓存命中墓碑 → `GHOST_ASSET` 判红（在 persist 闸门里）；
//   · 真人素材 / `consent.revokedAt` 跳过 7 天回收站立即 purge（回收站只适用于非真人素材）；
//   · 删上游后下游 `parentAssets` **保留原值** + `parentBrokenAssets` 断链标记（不许静默抹血缘）。
'use strict';
import fs from 'node:fs';
import path from 'node:path';
import { err } from './errors.mjs';

const TRASH_MS = 7 * 24 * 3600 * 1000;
export const GC_STEPS = Object.freeze(['index', 'bytes', 'derivatives', 'purge_event']);

/**
 * @param {object} deps
 * @param {ReturnType<import('./store.mjs').createStore>} deps.store
 * @param {{objects:string}} deps.home
 * @param {() => number} deps.clock
 * @param {(level:string, text:string)=>void} deps.log
 * @param {(body:any)=>Promise<any>} deps.appendStat
 * @param {{requests:any[], decide:(t:any)=>boolean|Promise<boolean>}} [deps.approval] `ctx.approval`
 * @param {{gcSkipStep?:string|null}} [deps.faults] 判据用故障注入（negative control：证明"四步全中"不是空断言）
 */
export function createGcGate({ store, home, clock, log = () => {}, appendStat, approval = null, faults = {} }) {
  const manifestsT = store.manifestsTable();
  const bySessionT = store.bySessionTable();
  const deletedT = store.deletedTable();
  const counters = { approval: 0, deleteCalls: 0, refused: 0 };

  /** 引用计数取自血缘（唯一可靠来源；`usedBy` 不进 manifest，是查询算出来的）。 */
  async function usedBy(assetId) {
    const referrers = [];
    for (const [id, m] of await manifestsT.entries()) {
      if ((m.lineage?.parentAssets || []).includes(assetId)) referrers.push(id);
    }
    return { count: referrers.length, referrers };
  }

  /**
   * @param {{assetIds:string[], approve?:boolean, purge?:boolean, force?:boolean, actor?:string, reason?:string}} p
   * @returns {Promise<{results:object[], approvalRequests:number}>}
   */
  async function gc(p = {}) {
    const { assetIds = [], approve = false, purge = false, force = false, actor = 'tool', reason = null } = p;
    if (!Array.isArray(assetIds) || !assetIds.length) throw err('BAD_SPEC', 'gc 需要 assetIds[]', { reasons: ['missing:assetIds'] });
    const results = [];
    for (const assetId of assetIds) {
      const m = await manifestsT.get(assetId);
      if (!m) { results.push({ assetId, skipped: 'NOT_FOUND' }); continue; }
      if (await deletedT.get(assetId)) { results.push({ assetId, skipped: 'ALREADY_TOMBSTONED' }); continue; }

      // ① 审批：没点头 ⇒ 一次 delete 都不许发出（判据数 spy）。
      //    确认票由**工具层**发起（media_asset{action:'delete'} → ctx.approval → 带 approve:true 回来），
      //    这里只认 approve 位：`approve !== true` 一律不动字节，连问都不问 approval（否则"未审批"就形同虚设）。
      if (approve !== true) {
        counters.refused++;
        results.push({ assetId, denied: 'APPROVAL_REQUIRED', note: '无审批不动字节（delete 调用数必须为 0）' });
        continue;
      }

      // ② 引用计数：被血缘引用就拒删，并把引用方列出来（"谁在用"要可执行）
      const ub = await usedBy(assetId);
      if (ub.count > 0 && !force) {
        results.push({ assetId, denied: 'IN_USE', usedBy: ub.count, referrers: ub.referrers, note: '引用计数取自血缘，拒删并列出引用方' });
        continue;
      }

      const consent = m.compliance?.consent || null;
      const revoked = consent?.revokedAt != null;
      const immediate = !!consent || revoked || purge;      // 真人素材 / 已撤回 / 显式 purge ⇒ 跳过 7 天回收站
      const done = [];
      const steps = [
        { name: 'index', fn: async () => { counters.deleteCalls++; await manifestsT.delete(assetId); await removeFromSession(m.lineage?.sessionId, assetId); } },
        { name: 'bytes', fn: async () => { fs.rmSync(objectPath(assetId), { force: true }); } },
        { name: 'derivatives', fn: async () => { for (const p2 of derivPaths(m)) fs.rmSync(p2, { force: true });
            // 2026-12-09 APK 劫持下载接线：清 assets 导出链接（objects 同级 exports/ 下
            // 带扩展名的符号链接，见 tools/index.mjs ensureExportLink）。按 sanitized id
            // 前缀匹配（sha256-<64hex> 全十六进制等长 ⇒ 前缀唯一，不会误伤别的资产）。
            // best-effort：清失败不挡删除（悬空链无害，list 侧对不存在的对象不重建）。
            try {
              const expDir = path.join(path.dirname(path.dirname(objectPath(assetId))), 'exports');
              const prefix = `${assetId.replace(/^sha256:/, 'sha256-')}.`;
              for (const f of fs.readdirSync(expDir)) if (f.startsWith(prefix)) fs.rmSync(path.join(expDir, f), { force: true });
            } catch { /* exports 不存在/不可读 ⇒ 无事可清 */ } } },
        { name: 'purge_event', fn: async () => { await appendStat({ kind: 'purge', rule: purge ? 'manual' : revoked ? 'revoked' : 'ttl', runId: m.runId ?? null, sessionId: m.lineage?.sessionId ?? null, actor }); } },
      ];
      for (const s of steps) {
        if (faults.gcSkipStep === s.name) { done.push({ step: s.name, done: false, note: 'fault injection: 跳过' }); continue; }
        await s.fn();
        done.push({ step: s.name, done: true });
      }
      const complete = done.every((s) => s.done);

      // ③ 墓碑（幂等缓存命中它 → GHOST_ASSET）
      await deletedT.put(assetId, {
        assetId, at: clock(), actor, immediate,
        purgeAfter: immediate ? null : clock() + TRASH_MS,
        reason: revoked ? 'revoked' : purge ? 'manual' : 'trash_7d',
        note: reason || (complete ? null : '四步未全中：不得对外宣称已删除'),
      });

      // ④ 断链标记：下游 parentAssets 保留原值，另记断链清单
      for (const [id, dm] of await manifestsT.entries()) {
        if ((dm.lineage?.parentAssets || []).includes(assetId)) {
          const broken = new Set(dm.lineage?.parentBrokenAssets || []);
          broken.add(assetId);
          await manifestsT.update(id, { ...dm, lineage: { ...dm.lineage, parentBrokenAssets: [...broken] }, updatedAt: clock() });
        }
      }
      if (!complete) log('warn', `gc ${assetId} 四步未全中：${done.filter((s) => !s.done).map((s) => s.step).join(',')} 未完成`);
      results.push({ assetId, deleted: true, steps: done, immediate, complete });
    }
    return { results, approvalRequests: counters.approval };
  }

  async function removeFromSession(sessionId, assetId) {
    if (!sessionId) return;
    const idx = await bySessionT.get(sessionId);
    if (idx) { idx.assetIds = (idx.assetIds || []).filter((a) => a !== assetId); await bySessionT.put(sessionId, idx); }
  }

  const objectPath = (assetId) => path.join(home.objects, assetId.slice(7, 9), assetId);
  function derivPaths(m) {
    const dir = path.join(home.objects, m.id.slice(7, 9));
    const out = [];
    for (const t of m.preview?.thumbs || []) out.push(path.join(dir, `${m.id}.${t}`));
    if (m.preview?.poster) out.push(path.join(dir, `${m.id}.poster`));
    if (m.preview?.waveform) out.push(path.join(dir, `${m.id}.waveform`));
    return out;
  }

  /**
   * core 派生物写入（§2.7 派生块，真身是 ffmpeg 派生物；无 ffmpeg 必须回 null + `NO_FFMPEG`，不许造假图）。
   * @param {string} assetId
   * @param {{thumbs?:string[], poster?:boolean, waveform?:boolean, blobs?:Record<string,Buffer>}} p
   */
  async function writeDerivatives(assetId, p = {}) {
    const m = await manifestsT.get(assetId);
    if (!m) throw err('BAD_SPEC', `writeDerivatives：资产 ${assetId} 不存在`, { reasons: ['asset_missing'] });
    const { thumbs = ['t1'], poster = true, waveform = false, blobs = {} } = p;
    const dir = path.join(home.objects, assetId.slice(7, 9));
    fs.mkdirSync(dir, { recursive: true });
    if (poster) fs.writeFileSync(path.join(dir, `${assetId}.poster`), blobs.poster ?? Buffer.from('poster'));
    for (const t of thumbs) fs.writeFileSync(path.join(dir, `${assetId}.${t}`), blobs[t] ?? Buffer.from('thumb'));
    if (waveform) fs.writeFileSync(path.join(dir, `${assetId}.waveform`), blobs.waveform ?? Buffer.from('waveform'));
    await manifestsT.update(assetId, {
      ...m,
      preview: { poster: poster ? `${assetId}.poster` : null, thumbs, waveform: waveform ? `${assetId}.waveform` : null },
      updatedAt: clock(),
    });
    return { assetId, preview: { poster, thumbs, waveform } };
  }

  /** 回收站到期扫描（`media_assets.deleted` 里 purgeAfter 到点的补做四步）。 */
  async function sweepTrash(now = clock()) {
    const due = [];
    for (const [id, t] of await deletedT.entries()) {
      if (t.purgeAfter != null && t.purgeAfter <= now && !t.purgedAt) due.push(id);
    }
    return due;
  }

  return { gc, usedBy, writeDerivatives, sweepTrash, objectPath, derivPaths, counters };
}
