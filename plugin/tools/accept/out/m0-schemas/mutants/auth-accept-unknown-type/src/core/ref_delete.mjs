// M2-02 / §2.6a：refPaths TTL 清扫器的**删除唯一出口**（`refDelete` 注入进 kernel）。
// ────────────────────────────────────────────────────────────────────────────
// 为什么是"本地 realpath 复核"而不是 egress HTTP：
//   · ACE-Step 原生 API **没有**删声纹/参考音的端点 ⇒ "egress HTTP 删除"在本部署没有落点；
//   · 参考音频（voiceprint）与产物都是**本机文件**（`home.objects/temp` 与引擎目录），
//     真删除只能落在文件系统上；ref_ttl.mjs:45 的裁决原文就是"要么在引擎侧删、
//     要么自己 realpath 复核，core 这层不冒充防住" ⇒ 本文件就是那条"自己 realpath 复核"。
// 纪律（与 ref_ttl 的 sweeper 同口径，不互相冒充）：
//   · 白名单判定**复用** `ref_ttl.mjs` 的 `withinEngineRoots`（唯一实现，不抄第二份）；
//   · 删除语义是"**只删登记那条路径本身**"：symlink 删 symlink、**绝不 realpath 解析到目标再删** ——
//     这正好堵上 sweeper 防不住的符号链接逃逸缝（sweeper 只看字符串前缀，删的是路径本身）；
//   · ENOENT（文件已不在）＝幂等成功：已删＝已删，登记项由 sweeper 摘，不制造死循环重试；
//   · 其余失败一律抛带 taxonomy code 的 `MediaError` ⇒ sweeper 捕获后放回登记项 + 记 failure（§2.6a 行 3）。
'use strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { err } from './errors.mjs';
import { withinEngineRoots } from './ref_ttl.mjs';

/**
 * @param {object} p
 * @param {() => Promise<Map<string,any>>|Map<string,any>} p.servicesTable  查 `media_services` 的 modelRoots 白名单
 *        （sweeper 已在 purgeOne ⓪ 校验过白名单，这里是**第二道**，防表里没登记的 engine 溜进来）
 * @param {{log?:Function}} [p.log]
 */
export function createRefDeleteChannel({ servicesTable, log = () => {} } = {}) {
  async function resolveWhitelist(service, engine) {
    const want = [service ?? null, engine ?? null].filter((x) => typeof x === 'string' && x.length);
    const table = typeof servicesTable === 'function' ? await servicesTable() : servicesTable;
    // 两种表形状都认（宿主 KvTable 的 entries() 返 [key,value] 数组；Map 返迭代器）：
    // ref_ttl.mjs 的 sweep 也是 `(await store.servicesTable().entries()).map(([, x]) => x)`。
    let recs;
    if (table instanceof Map) recs = [...table.entries()];
    else if (Array.isArray(table)) recs = table;
    else recs = [...(table.entries?.() ?? [])];
    if (!Array.isArray(recs)) {
      throw err('DEPENDENCY_MISSING', `删除通道拿不到 media_services 表（servicesTable 既不是 Map 也不是 entries 数组）⇒ 无法核对白名单，拒删`, { reasons: ['services_table_missing'] });
    }
    for (const [, rec] of recs) {
      if (want.some((w) => w === rec.name || w === rec.id)) {
        return Array.isArray(rec.modelRoots) ? rec.modelRoots.filter((x) => typeof x === 'string' && x.length) : [];
      }
    }
    return null; // 没登记记录
  }

  /**
   * sweeper 的 deleteFile 契约（ref_ttl.mjs:64/157）：`(p:{path,engine,service,endpoint,runId}) => Promise<any>`。
   * 成功＝返回真删结果；失败＝抛 MediaError（sweeper 会捕获、放回登记项、记 failure）。
   */
  async function deleteRefFile(p = {}) {
    const { path: refPath, engine, service, endpoint, runId } = p;
    if (typeof refPath !== 'string' || !refPath.length) {
      throw err('BAD_SPEC', '删除通道收到空 path ⇒ 无从删除', { reasons: ['empty_path'] });
    }
    if (!path.isAbsolute(refPath)) {
      throw err('EGRESS_DENIED', `删除通道收到相对路径 ${JSON.stringify(refPath)} ⇒ 无法证明落在引擎目录内，拒删`, { reasons: ['path_not_absolute'] });
    }
    // ① 白名单（第二道）：service/engine 必须登记且有 modelRoots，且 path 落在其内。
    const roots = await resolveWhitelist(service, engine);
    if (roots === null) {
      throw err('EGRESS_DENIED',
        `service/engine「${[service, engine].filter(Boolean).join('/') || '无'}」在 media_services 里没有登记记录 ⇒ 无法核对引擎目录白名单，拒删 ${refPath}（run ${runId ?? '?'}）`,
        { reasons: ['service_not_registered'], path: refPath, service: service ?? engine ?? null });
    }
    if (!roots.length) {
      throw err('EGRESS_DENIED',
        `service ${service ?? engine ?? '?'} 未登记 modelRoots ⇒ 没有"可以删"的凭据，拒删 ${refPath}`,
        { reasons: ['model_roots_not_registered'], path: refPath });
    }
    if (!withinEngineRoots(refPath, roots)) {
      throw err('EGRESS_DENIED',
        `删除通道收到白名单外路径 ${refPath}（白名单 ${roots.join(', ')}）⇒ 拒删（防删到别人机器上的目录）`,
        { reasons: ['path_outside_whitelist'], path: refPath, roots });
    }
    // ② 只删路径本身：unlink 删的是**目录项本身**，symlink 就是删链、绝不解析到目标（这是 unlink 的
    //    固有语义，不需要 open 复核 —— open 反而会引入 ELOOP/解析歧义：本内核上 O_PATH|O_NOFOLLOW
    //    打开 symlink 抛 ELOOP，单独 O_PATH 又会解析到目标 inode）。先 lstat 取链接/文件形态做记录。
    let st = null;
    try {
      st = await fs.lstat(refPath);
    } catch (e) {
      if (e?.code === 'ENOENT') {
        // 文件已不在＝已删（幂等成功）。登记项由 sweeper 摘，不制造死循环。
        log('info', `refDelete ${runId ?? '?'}：${refPath} 已不存在 ⇒ 视为已删（幂等）`);
        return { path: refPath, deleted: true, alreadyGone: true };
      }
      throw err('DEPENDENCY_MISSING', `删除通道无法 lstat ${refPath}（${e?.code || 'EUNKNOWN'}）`, { reasons: [`lstat_failed:${e?.code || 'EUNKNOWN'}`], path: refPath, runId: runId ?? null });
    }
    try {
      await fs.unlink(refPath); // 删的是 refPath 这个目录项本身；symlink 就是 symlink，不解析到目标
    } catch (e) {
      if (e?.code === 'ENOENT') {
        log('info', `refDelete ${runId ?? '?'}：${refPath} 在 unlink 前已被移除 ⇒ 视为已删（幂等）`);
        return { path: refPath, deleted: true, alreadyGone: true };
      }
      throw err('DEPENDENCY_MISSING', `删除通道 unlink ${refPath} 失败（${e?.code || 'EUNKNOWN'}）`, { reasons: [`unlink_failed:${e?.code || 'EUNKNOWN'}`], path: refPath, runId: runId ?? null });
    }
    log('info', `refDelete ${runId ?? '?'}：已删 ${refPath}（service ${service ?? engine ?? '?'}，白名单 ${roots.length} 项）`);
    return { path: refPath, deleted: true, inode: st.ino ?? null, wasSymlink: st.isSymbolicLink() === true };
  }

  return { deleteRefFile };
}