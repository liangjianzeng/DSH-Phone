// publish fail-closed 闸门（M0-17 · Q11）+ 媒体取用鉴权（§2.8 档位齐 ≠ 免校验）。
// ────────────────────────────────────────────────────────────────────────────
// 纪律：**先判后动**。所有闸门在碰文件系统之前判完，被挡时工作区**零文件**产生（判据直接数文件数），
// 也不盖章 —— `delivery.*` 只由 core 在真交付时写，卡片发布按钮与 agent 侧走**同一个方法**，
// 返回逐字段相等（两侧各说各话是旧仓病根），`actor` 只是留痕、不参与判定。
'use strict';
import fs from 'node:fs';
import path from 'node:path';
import { err } from './errors.mjs';
import { publishBlockers, LICENSE_ENUM, VISIBILITIES } from './manifest.mjs';

/**
 * @param {object} deps
 * @param {ReturnType<import('./store.mjs').createStore>} deps.store
 * @param {{workspace:string, objects:string}} deps.home
 * @param {() => number} deps.clock
 * @param {(level:string, text:string)=>void} deps.log
 * @param {(body:any)=>Promise<any>} deps.appendStat
 * @param {(p:{assetId:string, target:string, manifest:object}) => Promise<void>|void} [deps.beforeWrite]
 *        落盘规则钩子（`tools/accept/artifact_clean.mjs` 的申报口径由调用方给）
 */
export function createPublishGate({ store, home, clock, log = () => {}, appendStat, beforeWrite = null }) {
  const manifestsT = store.manifestsTable();
  const counters = { workspaceWrites: 0, blocked: 0, published: 0 };

  /**
   * @param {{assetId:string, actor?:'tool'|'card', naming?:string, dir?:string, aiLabelEvidence?:string}} p
   * @returns {Promise<{assetId:string, delivery:object, workspaceFile:string, actor:string}>}
   */
  async function publish(p = {}) {
    const { assetId, actor = 'tool', naming = 'renders', dir } = p;
    if (typeof assetId !== 'string' || !assetId.startsWith('sha256:')) throw err('BAD_SPEC', `publish：assetId 非法 ${assetId}`, { reasons: ['bad_id'] });
    const m = await manifestsT.get(assetId);
    if (!m) throw err('BAD_SPEC', `publish：资产 ${assetId} 不存在`, { reasons: ['asset_missing'] });

    // ① 闸门：全部判完再动（blocked 非空 ⇒ 一条字节都不写、一个章都不盖）
    const blocked = publishBlockers(m);
    if (blocked.length) {
      counters.blocked++;
      throw err('PUBLISH_BLOCKED', `拒绝发布 ${assetId}：${blocked.join(', ')}（Q11 fail-closed，工作区零文件）`, { blocked, actor });
    }

    // ② 实体必须在：缺字节不许"造个占位文件"冒充成片
    const src = path.join(home.objects, assetId.slice(7, 9), assetId);
    if (!fs.existsSync(src)) throw err('DEPENDENCY_MISSING', `实体字节缺失：${src}`, { reasons: ['object_missing'] });

    // ③ 交付副本：workspace 只放交付副本（对象存储才是真相）
    const outDir = path.join(home.workspace, dir || naming);
    fs.mkdirSync(outDir, { recursive: true });
    // 扩展名从 mime 子型派生；`+xml`/参数后缀剥掉（image/svg+xml → svg，与 tools 侧 extForMime 同口径），非字母数字剔除。
    const ext = (String(m.mime || '').split('/')[1] || 'bin').split(/[+;]/)[0].replace(/[^a-z0-9]/g, '') || 'bin';
    // 2026-12-08 用户要求：产物名带分辨率，方便识别。实测 dims 在场才加 `-WxH`；
    // 缺（旧 manifest 未回填/探针不可用）⇒ 不加，不编数。
    const resTag = m.width != null && m.height != null ? `-${m.width}x${m.height}` : '';
    const out = path.join(outDir, `${assetId.slice(7, 23)}${resTag}.${ext}`);
    if (beforeWrite) await beforeWrite({ assetId, target: out, manifest: m });
    fs.copyFileSync(src, out);
    counters.workspaceWrites++;
    counters.published++;

    // ④ core 盖章（aiLabeled / licenseCleared 由 core 落，provider 说了不算）
    const delivery = { ...(m.delivery || {}), publishedTo: out, publishedAt: clock(), aiLabeled: true, licenseCleared: true };
    await manifestsT.update(assetId, { ...m, delivery, updatedAt: clock() });
    await appendStat({
      kind: 'publish', runId: m.runId ?? null, provider: m.lineage?.provider ?? null, service: m.lineage?.service ?? null,
      recipe: m.lineage?.recipe ?? null, sessionId: m.lineage?.sessionId ?? null, outcome: 'published', actor,
    });
    log('info', `published ${assetId} → ${out} (actor=${actor})`);
    return { assetId, delivery, workspaceFile: out, actor };
  }

  /**
   * 媒体路由的**自校验**（§2.8）：`visibility:'session'` 以下只允许 owner 会话取用；越权回 403 并留痕
   * （`media_stats{kind:'acl_denied'}`）。档位齐（`WebAuthPolicy:'required'`）≠ 免校验。
   * @param {{manifest:object, peer?:{sessionId?:string, scope?:string}, visibility?:string}} p
   */
  async function assertAssetVisibleTo({ manifest, peer = {}, visibility }) {
    const want = visibility || manifest?.compliance?.visibility || 'private';
    if (!VISIBILITIES.includes(want)) throw err('BAD_SPEC', `未知 visibility：${want}`, { reasons: [`bad_enum:visibility=${want}`] });
    if (want === 'public') return { allowed: true, visibility: want };
    const owner = manifest?.lineage?.sessionId ?? null;
    // 无主资产（lineage.sessionId 为空，如工具直连产物）沿用 job 域已定原则
    // （design-implementation §1「owner 省略＝unowned，任何 caller 可见可控」）：
    // 调用方已过路由层鉴权（WebAuthPolicy:'required' ⇒ token 认证的 owner peer），即可取用。
    // 有主资产才做会话比对——否则 owner=null 时 `peer.sessionId === owner` 永假，私有资产死锁。
    const ok = owner == null
      ? true
      : (want === 'session' || want === 'private')
        ? !!peer.sessionId && peer.sessionId === owner
        : !!peer.sessionId;                                    // team：过鉴权即可，成员表由 M1 的 authorization 判
    if (!ok) {
      await appendStat({
        kind: 'acl_denied', runId: manifest?.runId ?? null, sessionId: peer.sessionId ?? null,
        outcome: 'denied', rule: `visibility:${want}`, actor: peer.sessionId ? 'peer' : 'anonymous',
      });
      throw err('EGRESS_DENIED', `越权取用被拒：资产 visibility=${want} 只允许 owner 会话（已写 acl_denied 留痕）`, {
        reasons: [`acl_denied:visibility=${want}`], status: 403,
      });
    }
    return { allowed: true, visibility: want, owner };
  }

  /** 许可枚举的可执行说明（卡片/面板直接显示，别让人猜 'missing' 是什么意思）。 */
  function licenseHint(usage) {
    if (!LICENSE_ENUM.includes(usage)) return `licenseUsage=${usage} 不在枚举里，先补 ${LICENSE_ENUM.join('|')}`;
    if (usage === 'missing') return '许可未知 ⇒ 不许发布：请补 licenseUsage（商用需授权书）';
    if (usage === 'non-commercial') return '仅限非商用；商用请先取得授权';
    if (usage === 'no-redistribution') return '禁止二次分发：发布前请确认场景';
    if (usage === 'attribution') return '需署名：发布文案必须带来源';
    return '商用可用';
  }

  return { publish, assertAssetVisibleTo, licenseHint, counters };
}
