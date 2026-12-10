'use strict';
// scene-engine.test.mjs · W4 状态机机检（G3：每条 case 附注入法——怎么让它红）
// 独立可跑：node dsh-media-core/test/scene-engine.test.mjs
import { createSceneEngine, sceneRegistry, SCENE_TYPES } from '../src/core/scene-engine.mjs';
import { createSceneSurface } from '../src/tools/scene-surface.mjs';

let pass = 0, fail = 0;
const ok = (name, cond, detail) => { if (cond) { pass++; console.log(`ok   ${name}`); } else { fail++; console.log(`FAIL ${name}${detail ? ' — ' + detail : ''}`); } };

// fake 表（同 domains 表结构缝：get/put/keys）
const fakeTable = () => { const m = new Map(); return { m, get: (k) => Promise.resolve(m.get(k) || null), put: (k, v) => { m.set(k, v); return Promise.resolve(); }, keys: () => Promise.resolve([...m.keys()]) }; };
const fakeClock = (start = 1_000_000) => { let t = start; return { now: () => t, advance: (ms) => { t += ms; } }; };

const t = fakeTable(); const clk = fakeClock(); const events = [];
const engine = createSceneEngine({ scenesTable: t, emit: (rule, p) => events.push({ rule, ...p }), clock: clk.now });

// ① create＋list＋registry 词表
const mv = await engine.create({ type: 'mv', title: '城市夜行' });
ok('create 落表', mv.sceneId && t.m.has(mv.sceneId));
ok('registry 四场景', sceneRegistry().length === 4 && SCENE_TYPES.length === 4);
const bad = await engine.create({ type: 'nope' }).catch((e) => e.code);
ok('词表外 type 拒（注入法：传 type:"nope"）', bad === 'BAD_SPEC', `got=${bad}`);

// ② 拍板权在人：user gate 非 approved 直推被拒
const g = await engine.advance(mv.sceneId, { decision: 'suggested' }).catch((e) => e.code);
ok('user gate 代推被拒 GATE_PENDING（注入法：decision 非 approved）', g === 'GATE_PENDING', `got=${g}`);
const approved = await engine.advance(mv.sceneId, { decision: 'approved' });
ok('approved 推进＋拍板痕迹', approved.stepIndex === 1 && approved.gates[0].decision === 'approved');

// ③ 预算护栏：×1.2 ⇒ paused
await engine.charge(mv.sceneId, 1100);
ok('预算 1100/1000 未过 1.2 倍仍 active', (await engine.get(mv.sceneId)).status === 'active');
await engine.charge(mv.sceneId, 200);
ok('预算 1300>1000×1.2 ⇒ paused（注入法：charge 超 cap×1.2）', (await engine.get(mv.sceneId)).status === 'paused');

// ④ 停摆监视（G1）：停留超阈 ⇒ stalled＋事件（paused 是预算态，不混判——停留检查用新 active 场景）
const mv2 = await engine.create({ type: 'mv', title: '停留检查' });
clk.advance(4 * 24 * 3600 * 1000);
const stalled = await engine.stallCheck();
ok('停留 4 天 ⇒ stalled', stalled.includes(mv2.sceneId) && (await engine.get(mv2.sceneId)).status === 'stalled');
ok('停摆事件上屏（G1 不许静默）', events.some((e) => e.rule === 'scene_stalled'));
ok('paused 场景不被 stallCheck 混判', stalled.includes(mv.sceneId) === false);

// ⑤ 重拍计数超限 ⇒ stalled
const vf = await engine.create({ type: 'video-free' });
for (let i = 0; i < 4; i++) await engine.addAsset(vf.sceneId, `asset-shot1-${i}`, { role: 'take', shotLabel: '镜1', origin: 'system' });
await engine.stallCheck();
ok('镜1 重拍 4 次>3 ⇒ stalled（注入法：连续 system 补拍）', (await engine.get(vf.sceneId)).status === 'stalled');

// ⑥ 资产挂账 role 词表
const roleBad = await engine.addAsset(vf.sceneId, 'x', { role: 'mystery' }).catch((e) => e.code);
ok('role 词表外拒（注入法：role:"mystery"）', roleBad === 'BAD_SPEC', `got=${roleBad}`);

// ⑦ 完成态推进拒
const mu = await engine.create({ type: 'music' });
for (let i = 0; i < 6; i++) await engine.advance(mu.sceneId, { decision: 'approved' }).catch((e) => e);
ok('music 六步走完 ⇒ completed', (await engine.get(mu.sceneId)).status === 'completed');
const done = await engine.advance(mu.sceneId, { decision: 'approved' }).catch((e) => e.code);
ok('completed 再推拒', done === 'BAD_SPEC', `got=${done}`);

// ⑧ 工具面（一操作两调用者的 Host 方法）
const surface = createSceneSurface({ engine });
const lst = await surface.scene({ action: 'list' });
ok('scene{list} 信封', lst.ok && Array.isArray(lst.scenes) && lst.scenes.length === 4);
const reg = await surface.scene({ action: 'registry' });
ok('scene{registry} 数据驱动换流程', reg.ok && reg.registry.length === 4);
const unk = await surface.scene({ action: 'nope' }).catch((e) => e.code);
ok('未知 action 响亮拒', unk === 'BAD_SPEC', `got=${unk}`);
const host = surface.hostMethods();
ok('hostMethods 含 scene（与 generate/job/asset/service 同批合并由 tools 层做）', typeof host.scene === 'function');

console.log(`\nsummary: pass=${pass} fail=${fail}`);
process.exit(fail ? 1 : 0);