// gc 判据（M0-18）· 同一套断言由 m0_core 与 m0_ledgers 共用
// ────────────────────────────────────────────────────────────────────────────
// 设计文档 §4 把 `--case gc` 记在 m0_ledgers 名下，任务表 M0-18 又落在 core 闸门上；
// 两处都跑**同一份**断言，避免"两个脚本各判各的"。判据本体见函数体。
'use strict';
import fs from 'node:fs';
import path from 'node:path';
import { ok, eq, deepEq, includes, throwsCodeAsync } from './harness.mjs';
import { seedAsset, uniqBytes, manifestFor, MODELS } from './seed.mjs';
import { baseManifest } from '../fakes/manifest_builder.mjs';
import { loadImpl } from './contract.mjs';

export async function caseGc(h, ctx) {
  const { core, domains } = ctx;
  const models = [{ sha256: 'sha256:1111111111111111111111111111111111111111111111111111111111111111' }];

  await h.test('无审批时 delete 调用数为 0', async () => {
    const a = await seedAsset(ctx, { bytes: Buffer.from('gc-nope-' + Math.random()), models });
    const spiesBefore = domains.assets.spies.byTable.manifests?.delete || 0;
    const r = await core.gc({ assetIds: [a.assetId], approve: false });
    const spiesAfter = domains.assets.spies.byTable.manifests?.delete || 0;
    eq(spiesAfter, spiesBefore, '未审批不得调用 table.delete');
    eq(r.results[0].denied, 'APPROVAL_REQUIRED');
    ok(await core.manifestsTable.get(a.assetId), '未审批后记录仍在');
    return { detail: 'delete 调用数增量 0' };
  });

  await h.test('usedBy>0 拒删并列出引用方', async () => {
    const parent = await seedAsset(ctx, { bytes: Buffer.from('gc-parent-' + Math.random()), models });
    const childManifest = baseManifest();
    childManifest.lineage.parentAssets = [parent.assetId];
    const child = await core.persistArtifact({ bytes: Buffer.from('gc-child-' + Math.random()), manifest: childManifest, models });
    const r = await core.gc({ assetIds: [parent.assetId], approve: true });
    eq(r.results[0].denied, 'IN_USE', '被血缘引用时拒删');
    eq(r.results[0].usedBy, 1);
    includes(r.results[0].referrers, child.assetId, '必须列出引用方');
    ok(await core.manifestsTable.get(parent.assetId), '拒删后上游仍在');
    return { detail: `usedBy=${r.results[0].usedBy} referrers=${r.results[0].referrers.length}` };
  });

  await h.test('删除四步全中（索引 / 字节 / 派生物 / purge 事件）', async () => {
    const a = await seedAsset(ctx, { bytes: Buffer.from('gc-four-' + Math.random()), models });
    await core.seedDerivatives(a.assetId, { thumbs: ['t1', 't2'], poster: true });
    const dir = path.join(ctx.home.objects, a.assetId.slice(7, 9));
    ok(fs.existsSync(path.join(dir, a.assetId)), '前置：实体字节在');
    ok(fs.existsSync(path.join(dir, `${a.assetId}.poster`)), '前置：派生物在');
    const evBefore = (await core.eventsTable.entries()).filter(([, e]) => e.kind === 'purge').length;
    const r = await core.gc({ assetIds: [a.assetId], approve: true, purge: true });
    const res = r.results[0];
    deepEq(res.steps.map((s) => [s.step, s.done]), [['index', true], ['bytes', true], ['derivatives', true], ['purge_event', true]], '四步缺一判红');
    ok(res.complete, '四步必须全中');
    ok(!(await core.manifestsTable.get(a.assetId)), '索引必须删');
    ok(!fs.existsSync(path.join(dir, a.assetId)), '实体字节必须真删（Q5 真删除）');
    ok(!fs.existsSync(path.join(dir, `${a.assetId}.poster`)) && !fs.existsSync(path.join(dir, `${a.assetId}.t1`)), '派生物必须真删');
    const evAfter = (await core.eventsTable.entries()).filter(([, e]) => e.kind === 'purge').length;
    eq(evAfter, evBefore + 1, '必须写 purge 事件，不许静默');
    return { detail: '四步全中' };
  });

  await h.test('少任一步判红（注入跳过 bytes 步 → 断言必须识破）', async () => {
    // 透传已解析实现（原来 loadImpl('core',{}) 不吃 cli：注入真实现时这条负控永远打在替身上）
    const factory = ctx.impl?.mod?.createMediaCore || (await loadImpl('core', {})).mod.createMediaCore;
    const broken = factory({ home: ctx.home, domains: ctx.domains, log: ctx.log, clock: () => 1764752013000, gcSkipStep: 'bytes' });
    const a = await seedAsset(ctx, { bytes: Buffer.from('gc-skip-' + Math.random()), models });
    const r = await broken.gc({ assetIds: [a.assetId], approve: true, purge: true });
    const res = r.results[0];
    ok(res.complete === false, '跳过一步后 complete 必须为 false，否则"四步全中"是空断言');
    const bytesStep = res.steps.find((s) => s.step === 'bytes');
    eq(bytesStep.done, false, '被注入的步骤必须标红');
    ok(fs.existsSync(path.join(ctx.home.objects, a.assetId.slice(7, 9), a.assetId)), '注入生效：实体字节还在（说明我们真能识破假删除）');
    return { detail: '负控通过：缺步骤会被判红' };
  });

  await h.test('幂等缓存命中墓碑 → GHOST_ASSET 判红', async () => {
    const bytes = Buffer.from('gc-ghost-' + Math.random());
    const a = await seedAsset(ctx, { bytes, models });
    await core.gc({ assetIds: [a.assetId], approve: true, purge: true });
    ok(await core.deletedTable.get(a.assetId), '前置：墓碑已写');
    await throwsCodeAsync(() => core.persistArtifact({ bytes, manifest: baseManifest(), models }), 'GHOST_ASSET', '已回收 assetId 被幂等缓存命中必须判红（M1-09）');
    return { detail: '同字节重放命中墓碑 → GHOST_ASSET' };
  });

  await h.test('删上游后下游 parentAssets 留断链标记（不静默抹血缘）', async () => {
    const parent = await seedAsset(ctx, { bytes: Buffer.from('gc-link-parent-' + Math.random()), models });
    const cm = baseManifest();
    cm.lineage.parentAssets = [parent.assetId];
    const child = await core.persistArtifact({ bytes: Buffer.from('gc-link-child-' + Math.random()), manifest: cm, models });
    const r = await core.gc({ assetIds: [parent.assetId], approve: true, purge: true, force: true });
    ok(r.results[0].deleted, 'force purge 路径必须真删上游');
    const stored = await core.manifestsTable.get(child.assetId);
    includes(stored.lineage.parentBrokenAssets || [], parent.assetId, '下游必须留断链标记');
    includes(stored.lineage.parentAssets, parent.assetId, '原 parentAssets 不得被静默抹掉');
    return { detail: 'parentBrokenAssets 已标' };
  });

  await h.test('真人素材 / revokedAt 跳过 7 天回收站，立即 purge', async () => {
    const m = baseManifest();
    m.compliance.consent.granted = true;
    const a = await core.persistArtifact({ bytes: Buffer.from('gc-person-' + Math.random()), manifest: m, models });
    await core.gc({ assetIds: [a.assetId], approve: true });
    const tomb = await core.deletedTable.get(a.assetId);
    ok(tomb, '墓碑必须写');
    ok(tomb.immediate === true, '真人素材不得进 7 天回收站');
    eq(tomb.purgeAfter, null, '立即 purge 不应有 purgeAfter');
    const m2 = baseManifest();
    m2.compliance.consent.revokedAt = 1764800000000;
    const b = await core.persistArtifact({ bytes: Buffer.from('gc-revoked-' + Math.random()), manifest: m2, models });
    await core.gc({ assetIds: [b.assetId], approve: true });
    const tomb2 = await core.deletedTable.get(b.assetId);
    eq(tomb2.reason, 'revoked', 'revokedAt 走 revoked 路径');
    return { detail: 'immediate=true / reason=revoked' };
  });
  void models;
  return {};
}
