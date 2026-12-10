'use strict';
// ───────────────────────────────────────────────────────────────────────────
// scene-surface.mjs · media_scene 工具面（W4 · 一操作两调用者：面板与 agent 同一 Host 方法）
// ───────────────────────────────────────────────────────────────────────────
// 纪律：
//   · 场景工具面**本身不出网**——生成步骤一律走 media_generate（票在那边出）；
//     这里只做状态机/拍板/预算/停摆/挂账（noExternalActions 豁免位见 definitions.mjs）。
//   · 拍板权在人：advance 的 gate 判定由调用方传 decision；agent 直推被拒（GATE_PENDING）。
//   · 未知 action ⇒ BAD_SPEC 响亮拒，不静默。
// ───────────────────────────────────────────────────────────────────────────
import { fail } from './schema.mjs';
import { createSceneEngine } from '../core/scene-engine.mjs';

export function createSceneSurface(deps = {}) {
  const engine = deps.engine || createSceneEngine(deps);

  const scene = async (args = {}) => {
    const action = String(args?.action || '');
    switch (action) {
      case 'list': {
        const recs = await engine.list({ type: args.type || null });
        return { tool: 'media_scene', action, ok: true, scenes: recs.map((r) => ({ sceneId: r.sceneId, type: r.type, title: r.title, status: r.status, stepIndex: r.stepIndex, stepCount: r.steps.length, budgetUsed: r.budgetUsed, budgetCap: r.budgetCap, updatedAt: r.updatedAt })) };
      }
      case 'get': {
        if (!args.sceneId) throw fail('BAD_SPEC', 'media_scene{get} 需要 sceneId', { reasons: ['missing:sceneId'] });
        const rec = await engine.get(args.sceneId);
        return { tool: 'media_scene', action, ok: true, scene: rec };
      }
      case 'create': {
        const rec = await engine.create({ type: args.type, title: args.title });
        return { tool: 'media_scene', action, ok: true, scene: rec };
      }
      case 'advance': {
        if (!args.sceneId) throw fail('BAD_SPEC', 'media_scene{advance} 需要 sceneId', { reasons: ['missing:sceneId'] });
        const rec = await engine.advance(args.sceneId, { decision: args.decision, note: args.note });
        return { tool: 'media_scene', action, ok: true, scene: rec, nextStep: rec.steps[rec.stepIndex] || null };
      }
      case 'charge': {
        if (!args.sceneId) throw fail('BAD_SPEC', 'media_scene{charge} 需要 sceneId', { reasons: ['missing:sceneId'] });
        const rec = await engine.charge(args.sceneId, args.costMs);
        return { tool: 'media_scene', action, ok: true, scene: rec };
      }
      case 'add-asset': {
        if (!args.sceneId || !args.assetId) throw fail('BAD_SPEC', 'media_scene{add-asset} 需要 sceneId 与 assetId', { reasons: ['missing:sceneId/assetId'] });
        const rec = await engine.addAsset(args.sceneId, args.assetId, { role: args.role, shotLabel: args.shotLabel, origin: args.origin });
        return { tool: 'media_scene', action, ok: true, scene: rec };
      }
      case 'set-data': {
        if (!args.sceneId) throw fail('BAD_SPEC', 'media_scene{set-data} 需要 sceneId', { reasons: ['missing:sceneId'] });
        const rec = await engine.setData(args.sceneId, args.data);
        return { tool: 'media_scene', action, ok: true, scene: rec };
      }
      case 'stall-check': {
        const stalled = await engine.stallCheck();
        return { tool: 'media_scene', action, ok: true, stalled };
      }
      case 'registry': {
        return { tool: 'media_scene', action, ok: true, registry: engine.registry() };
      }
      default:
        throw fail('BAD_SPEC', `media_scene 未知 action：${action || '(空)'}（词表：list|get|create|advance|charge|add-asset|set-data|stall-check|registry）`, { reasons: [`unknown:action=${action}`] });
    }
  };

  return { hostMethods: () => Object.freeze({ scene }), scene };
}