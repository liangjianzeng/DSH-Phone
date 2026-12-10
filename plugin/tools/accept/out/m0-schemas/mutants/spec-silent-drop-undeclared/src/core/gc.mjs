// 资产 GC（M0-18 · §2.6a 真删除闭环）：`usedBy` 引用计数（取自血缘）+ 审批 + 墓碑 + 7 天回收站 + 删除四步。
// ────────────────────────────────────────────────────────────────────────────
// 判据吃这几条，一条都不能少：
//   · **无审批时 `delete` 调用数为 0**（spy 直接数 `table.delete`）；
//   · `usedBy > 0` 拒删并**列出引用方**；
//   · 删除四步全中：`index → bytes → derivatives → purge_event`，少任一步不算删除、UI 也不许显示"已删除"；
//   · 幂等缓存命中墓碑 → `GHOST_ASSET` 判红（在 persist 闸门里）；
//   · 真人素材 / `consent.revokedAt` 跳过 7 天回收站立即 purge（回收站只适用于非真人素材）；
//   · 删上游后下游 `parentAssets` **保留原值** + `parentBrokenAssets` 断链标记（不许静默抹血缘）。
//
// W1（2026-12-09，场景创作 §5.10）增补三条，旧判据一条不动：
//   · IN_USE 拒删在裸 `referrers` 之外给 `referrerRefs`（{assetId, sceneId?, shotLabel?} 点名，
//     「被 MV·城市夜行 镜3 引用」的数据源；case_gc 的裸 id 锚点保留）；
//   · `sweepOrphans()` 读路径源活性检查：源 deleted/物理缺 ⇒ 派生物标 `orphaned:true` ＋
//     stats 事件（kind:'purge' rule:'orphaned_source'，不新增 vocab kind——lead 裁决）；
//   · `reuseProblem(assetId)`：ORPHANED/源断链的 fail-closed 判据（reuse/publish 消费方用）。
'use strict';
import fs from 'node:fs';
import path from 'node:path';
import { err } from './errors.mjs';
// W1（2026-12-09）：引用方点名（referrerRefs 数据源）——sceneInfo 解析链的唯一实现位在
// asset-index.mjs（sceneInfoOf/referrerRefOf），gc 只消费，不抄第二份解析逻辑。
import { referrerRefOf } from './asset-index.mjs';

const TRASH_MS = 7 * 24 * 3600 * 1000;
export const GC_STEPS = Object.freeze(['index', 'bytes', 'derivatives', 'purge_event']);

/** id 归一到冒号形（manifests 表键在真宿主路径是 sanitize 后的横杠形；磁盘对象文件名是冒号形）。 */
const colonIdOf = (id) => { const s = String(id); return s.startsWith('sha256-') ? `sha256:${s.slice(7)}` : s; };

/**
 * @param {object} deps
 * @param {ReturnType<import('./store.mjs').createStore>} deps.store
 * @param {{objects:string}} deps.home
 * @param {() => number} deps.clock
 * @param {(level:string, text:string)=>void} deps.log
 * @param {(body:any)=>Promise<any>} deps.appendStat
 * @param {{requests:any[], decide:(t:any)=>boolean|Promise<boolean>}} [deps.approval] `ctx.approval`
 * @param {{gcSkipStep?:string|null}} [deps.faults] 判据用故障注入（negative control：证明"四步全中"不是空断言）
 * @param {{indexRemove?:Function}} [deps.assetIndex] W1 缝：createAssetIndex 产物（kernel 线注入）。
 *        给了 ⇒ 删除时清 by_role/by_scene 索引（失败不挡删除——manifests 已删是事实，索引可重建）；
 *        没给 ⇒ 明说跳过一次（不静默）。
 */
export function createGcGate({ store, home, clock, log = () => {}, appendStat, approval = null, faults = {}, assetIndex = null }) {
  const manifestsT = store.manifestsTable();
  const bySessionT = store.bySessionTable();
  const deletedT = store.deletedTable();
  const counters = { approval: 0, deleteCalls: 0, refused: 0, indexErrors: 0 };
  if (!assetIndex || typeof assetIndex.indexRemove !== 'function') {
    log('warn', 'gc：assetIndex 未注入 ⇒ 删除时 by_role/by_scene 索引清理跳过（kernel 线接 createAssetIndex 后生效）');
  }

  /** 引用计数取自血缘（唯一可靠来源；`usedBy` 不进 manifest，是查询算出来的）。
   *  W1⑤：`referrers` 保持裸 id 数组（判据锚点：case_gc `referrers.includes(child.assetId)` 不许破），
   *  另给 `refs`（结果里的 `referrerRefs` 数据源）：逐引用方点名 {assetId, sceneId?, shotLabel?}——
   *  IN_USE 拒删文案「被 MV·城市夜行 镜3 引用」的 sceneId/镜号从这里来；镜号命名要等 W4
   *  media_scenes 注册，今天 stepId 是最近可观测，**null 不编**（解析链见 asset-index:sceneInfoOf）。 */
  async function usedBy(assetId) {
    const referrers = [];
    const refs = [];
    for (const [id, m] of await manifestsT.entries()) {
      if ((m.lineage?.parentAssets || []).includes(assetId)) {
        referrers.push(id);
        refs.push(referrerRefOf(id, m));
      }
    }
    return { count: referrers.length, referrers, refs };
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
      //    W1⑤：referrers 裸 id 锚点不动；referrerRefs 逐个点名 {assetId, sceneId?, shotLabel?}
      const ub = await usedBy(assetId);
      if (ub.count > 0 && !force) {
        results.push({ assetId, denied: 'IN_USE', usedBy: ub.count, referrers: ub.referrers, referrerRefs: ub.refs, note: '引用计数取自血缘，拒删并列出引用方（referrerRefs 带 sceneId/镜号点名）' });
        continue;
      }

      const consent = m.compliance?.consent || null;
      const revoked = consent?.revokedAt != null;
      const immediate = !!consent || revoked || purge;      // 真人素材 / 已撤回 / 显式 purge ⇒ 跳过 7 天回收站
      const done = [];
      const steps = [
        { name: 'index', fn: async () => { counters.deleteCalls++; await manifestsT.delete(assetId); await removeFromSession(m.lineage?.sessionId, assetId);
            // W1④ 缝：by_role/by_scene 索引清理（assetIndex 注入才生效）。失败不挡删除——
            // manifests 删除已发生是事实；索引漂移 verify+repair 可重建，但响亮 warn（不静默）。
            if (assetIndex && typeof assetIndex.indexRemove === 'function') {
              try { await assetIndex.indexRemove(assetId, m); }
              catch (e) { counters.indexErrors++; log('warn', `gc：索引清理失败（删除结论不变）：${e?.code || ''} ${e?.message || e}`); }
            } } },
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

  /**
   * W1⑥ 清扫**读路径**（源活性检查，设计 §5.10 传播规则 1）：派生物（lineage.parentAssets
   * 非空）的源在 deleted 表或物理缺 ⇒ manifest 标 `orphaned:true` ＋ stats 事件。
   * 写路径已有闸（persist.mjs:105-107 在册：parentAssets 命中墓碑直接拒 GHOST_ASSET）；
   * 清扫补的是读路径——ORPHANED 标记 ⇒ reuse/publish fail-closed（判定处见下与工具面）。
   * ── stats 事件口径（lead 裁决 2026-12-09）：STAT_KINDS 是 §2.6 闭集 15 项，**不新增 kind**
   *    （CACHE_REPLAY 先例：kind:'purge' ＋ rule:'orphaned_source' 做标记）。独立 kind 是
   *    vocab.mjs 的裁决，不在本包。
   * 幂等：已 orphaned 跳过（不重复发事件）；事件写失败响亮 warn 不挡标记（manifests 标记是事实）。
   * @returns {Promise<{scanned:number, marked:number, assetIds:string[], skipped:number}>}
   */
  async function sweepOrphans() {
    const markedIds = [];
    let scanned = 0; let skipped = 0;
    for (const [id, m] of await manifestsT.entries()) {
      scanned++;
      const parents = m?.lineage?.parentAssets || [];
      if (!parents.length) continue;                        // 非派生物 ⇒ 无从断链
      if (m.orphaned === true) { skipped++; continue; }     // 已标记 ⇒ 幂等跳过（事件不重复）
      const missing = [];
      for (const parent of parents) {
        const tomb = await deletedT.get(parent);
        const phys = !fs.existsSync(objectPath(colonIdOf(parent)));
        if (tomb || phys) missing.push({ assetId: parent, why: tomb ? 'tombstoned' : 'object_missing' });
      }
      if (!missing.length) continue;
      await manifestsT.update(id, { ...m, orphaned: true, orphanedAt: clock(), orphanedBy: missing.map((x) => x.assetId), updatedAt: clock() });
      markedIds.push(id);
      try {
        await appendStat({ kind: 'purge', rule: 'orphaned_source', outcome: 'marked_orphaned', assetId: id, missingParents: missing, runId: m.runId ?? null, sessionId: m.lineage?.sessionId ?? null, actor: 'gc-sweep' });
      } catch (e) { log('warn', `gc sweepOrphans：orphaned 事件写失败（标记已落 manifests，事件丢失在此可见）：${e?.message || e}`); }
    }
    if (markedIds.length) log('info', `gc sweepOrphans：${markedIds.length} 个派生物标 ORPHANED（源已删/物理缺）⇒ reuse/publish fail-closed`);
    return { scanned, marked: markedIds.length, assetIds: markedIds, skipped };
  }

  /**
   * W1⑥ reuse 闸判据（供 derive/refAssets 消费方与 publish 纵深调用）：派生物源断链 ⇒ fail-closed。
   * 返回 reasons[]（空＝可用）；`orphaned:true` 或血缘源命中墓碑/物理缺 ⇒ ['orphaned:...']。
   * 本函数只判**标记与源活性**，不改字节不写账（读判据，调用方决定拒的形态）。
   * @param {string} assetId
   * @returns {Promise<{assetId:string, orphaned:boolean, reasons:string[]}>}
   */
  async function reuseProblem(assetId) {
    const m = await manifestsT.get(assetId);
    if (!m) return { assetId, orphaned: false, reasons: ['asset_missing'] };
    if (m.orphaned === true) return { assetId, orphaned: true, reasons: [`orphaned:${(m.orphanedBy || []).join(',') || 'unspecified'}`] };
    const parents = m.lineage?.parentAssets || [];
    const broken = [];
    for (const parent of parents) {
      if (await deletedT.get(parent)) broken.push(`tombstoned:${parent}`);
      else if (!fs.existsSync(objectPath(colonIdOf(parent)))) broken.push(`object_missing:${parent}`);
    }
    return { assetId, orphaned: broken.length > 0, reasons: broken.map((b) => `orphaned_source:${b}`) };
  }

  return { gc, usedBy, writeDerivatives, sweepTrash, sweepOrphans, reuseProblem, objectPath, derivPaths, counters };
}
