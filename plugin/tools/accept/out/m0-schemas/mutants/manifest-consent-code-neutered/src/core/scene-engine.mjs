'use strict';
// ───────────────────────────────────────────────────────────────────────────
// scene-engine.mjs · 场景状态机（W4 · 方案 §5.8 / 失败分析 G1）
// ───────────────────────────────────────────────────────────────────────────
// 口径：
//   · 向导＝**确定性状态机**：步骤/闸门/判据全为场景注册表**数据**（声明式），
//     不是自由对话——X-Theater 教训：固定卡链＋拍板卡状态机才是可验收形态。
//   · **拍板权在人**：gate.kind='user' 的步骤推进唯一入口是拍板（decision=approved）；
//     agent/面板可代填、可建议，不可代拍。
//   · **状态真持久化**：scene 记录落 media_scenes 域（per-record，同 assets 纪律），
//     杀实例/重启续做（boot 对账范式照搬 media_runs）——MusicBox「杀 App 即清空」的反面。
//   · **停摆必须上屏（G1）**：同一步停留超 stallDaysMs 或连续重拍超 maxReshoots
//     ⇒ status='stalled'＋事件；不许静默（MusicBox 清扫 catch(e){} 停摆无从发现同种病）。
//   · **预算护栏**：budgetUsed > budgetCap×pauseFactor ⇒ status='paused'；
//     in-flight 跑完当前再停，不 hard cancel（cordis.patch.yml quota 同构）。
//   · 零依赖：只注入表与事件缝，测试用 fake 表可跑。
// ───────────────────────────────────────────────────────────────────────────

/** 场景类型词表（机检：词表外 type ⇒ BAD_SPEC）。theater=live（2026-12-09 Q7 用户拍板信号推翻 P2 占位）。 */
export const SCENE_TYPES = Object.freeze(['video-free', 'mv', 'music', 'theater']);

/** 场景注册表＝声明式数据（方案 §5.1 schema）。steps 的 gate.kind：
 *  user＝拍板卡推进；shot＝逐镜自评门禁（L2）；auto＝步骤自动可过。 */
export function sceneRegistry() {
  return [
    {
      type: 'video-free', title: '视频自由创作', status: 'live', budgetCap: 800,
      steps: [
        { id: 'board', title: '分镜表', gate: { kind: 'user' } },
        { id: 'shoot', title: '单镜循环', gate: { kind: 'shot' } },
        { id: 'review', title: '评审收片', gate: { kind: 'user' } },
      ],
    },
    {
      type: 'mv', title: 'MV 创作', status: 'live', budgetCap: 1000,
      steps: [
        { id: 'song', title: '选曲', gate: { kind: 'user' } },
        { id: 'cast', title: '选角', gate: { kind: 'user' } },
        { id: 'portrait', title: '定妆', gate: { kind: 'shot' } },
        { id: 'script', title: '剧本', gate: { kind: 'user' } },
        { id: 'board', title: '分镜', gate: { kind: 'shot' } },
        { id: 'shoot', title: '开机', gate: { kind: 'shot' } },
        { id: 'film', title: '成片', gate: { kind: 'user' } },
      ],
    },
    {
      type: 'music', title: '音乐创作', status: 'live', budgetCap: 600,
      steps: [
        { id: 'intent', title: '意图', gate: { kind: 'user' } },
        { id: 'style', title: '风格/声音', gate: { kind: 'user' } },
        { id: 'lyrics', title: '歌词/结构', gate: { kind: 'user' } },
        { id: 'generate', title: '生成', gate: { kind: 'auto' } },
        { id: 'verify', title: '核对', gate: { kind: 'shot' } },
        { id: 'master', title: '母带/发布', gate: { kind: 'user' } },
      ],
    },
    // 剧场 · 短剧＝多集短剧链（2026-12-09 Q7 用户拍板信号「P2 规划中？没做？」⇒ P2 占位推翻，live）。
    // 五步链：分集大纲→分集分镜→单集循环→分集评审→集链收片（lead 任务书 2026-12-09 拍板形态）。
    // 集迭代**不新增引擎原语**（硬约束）：data.episodes 顶层键（setData 一层合并合法，
    // [{no, logline}]）＋ shotLabel 按集分组（E{no}-镜{k}——Host reshoots 按 shotLabel 键控 ⇒
    // 重拍计数天然按集分组）＋ 锚点跨集继承（role=anchor 挂账 shotLabel=E{no} 标记所属集，
    // 后续集分镜锚点选择器/生成 payload 可引用＝保脸跨集核心）。状态机保持扁平五步，
    // 「逐集」是客户端外层迭代器＋数据建模（集光标），引擎不感知集概念。
    // gate 口径：outline/board/review/film=user（拍板权在人；board 与 video-free 分镜表同口径
    // ＝分镜是契约）；shoot=shot（逐镜自评门禁，与 video-free/mv shoot 同口径）。
    {
      type: 'theater', title: '剧场 · 短剧', status: 'live', budgetCap: 2000,
      steps: [
        { id: 'outline', title: '分集大纲', gate: { kind: 'user' } },
        { id: 'board', title: '分集分镜', gate: { kind: 'user' } },
        { id: 'shoot', title: '单集循环', gate: { kind: 'shot' } },
        { id: 'review', title: '分集评审', gate: { kind: 'user' } },
        { id: 'film', title: '集链收片', gate: { kind: 'user' } },
      ],
    },
  ];
}

export const SCENE_STATUSES = Object.freeze(['active', 'paused', 'stalled', 'completed', 'canceled']);

const DEFAULT_PAUSE_FACTOR = 1.2;   // 与 cordis.patch.yml quota.pauseFactor 同构
const DEFAULT_STALL_DAYS_MS = 3 * 24 * 3600 * 1000;
// 2026-12-09 W6 L3：导出为单一事实源——l3-degradation 的补拍上限经 kernel 注入同源常量（不手抄数）。
export const DEFAULT_MAX_RESHOOTS = 3;

/** @param {{scenesTable:{get:Function,put:Function,keys:Function}, emit?:Function, clock?:Function, pauseFactor?:number, stallDaysMs?:number, maxReshoots?:number}} deps */
export function createSceneEngine(deps = {}) {
  const table = deps.scenesTable;
  if (!table || typeof table.get !== 'function' || typeof table.put !== 'function') {
    throw Object.assign(new Error('DEPENDENCY_MISSING: media_scenes 表未注入'), { code: 'DEPENDENCY_MISSING' });
  }
  const clock = deps.clock || (() => Date.now());
  const emit = deps.emit || (() => {});
  const pauseFactor = Number.isFinite(deps.pauseFactor) ? deps.pauseFactor : DEFAULT_PAUSE_FACTOR;
  const stallDaysMs = Number.isFinite(deps.stallDaysMs) ? deps.stallDaysMs : DEFAULT_STALL_DAYS_MS;
  const maxReshoots = Number.isFinite(deps.maxReshoots) ? deps.maxReshoots : DEFAULT_MAX_RESHOOTS;
  const registry = sceneRegistry();
  const regOf = (type) => registry.find((r) => r.type === type) || null;

  const newId = () => `scene-${clock().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

  async function create({ type, title }) {
    if (!SCENE_TYPES.includes(type)) throw Object.assign(new Error(`BAD_SPEC: 场景类型 ${String(type)} 不在词表（${SCENE_TYPES.join('|')}）`), { code: 'BAD_SPEC' });
    const reg = regOf(type);
    const rec = {
      sceneId: newId(), type, title: String(title || reg.title), status: 'active',
      stepIndex: 0, steps: reg.steps.map((s) => s.id), gates: [], assets: [],
      reshoots: {}, budgetUsed: 0, budgetCap: reg.budgetCap,
      stepAt: clock(), createdAt: clock(), updatedAt: clock(),
      // 2026-12-09 W5：流程数据持久位（分镜表/歌词/风格选择等确定性状态；中断恢复 G4 靠它）。
      data: {},
    };
    await table.put(rec.sceneId, rec);
    emit('scene_create', { sceneId: rec.sceneId, type });
    return rec;
  }

  async function get(sceneId) {
    const rec = await table.get(sceneId);
    if (!rec) throw Object.assign(new Error(`GHOST_SCENE: 场景 ${sceneId} 不存在`), { code: 'GHOST_SCENE' });
    return rec;
  }

  async function list(filter = {}) {
    const ids = await table.keys();
    const out = [];
    for (const id of ids) {
      const rec = await table.get(id);
      if (!rec) continue;
      if (filter.type && rec.type !== filter.type) continue;
      out.push(rec);
    }
    return out;
  }

  /** 拍板推进：gate.kind='user' 的步骤只认 decision='approved'；其余记录拍板痕迹。 */
  async function advance(sceneId, { decision, note } = {}) {
    const rec = await get(sceneId);
    if (rec.status === 'completed' || rec.status === 'canceled') {
      throw Object.assign(new Error(`BAD_SPEC: 场景 ${sceneId} 已 ${rec.status}，不可推进`), { code: 'BAD_SPEC' });
    }
    const reg = regOf(rec.type);
    const step = reg && reg.steps[rec.stepIndex];
    if (!step) throw Object.assign(new Error('BAD_SPEC: 步骤越界（注册表与记录漂移）'), { code: 'BAD_SPEC' });
    if (step.gate && step.gate.kind === 'user' && decision !== 'approved') {
      // 拍板权在人：agent 直推被拒（评审纪律）。
      throw Object.assign(new Error(`GATE_PENDING: 步骤「${step.title}」需用户拍板（decision=approved）`), { code: 'GATE_PENDING' });
    }
    rec.gates.push({ stepId: step.id, decision: decision || 'auto', note: note || null, at: clock() });
    rec.stepIndex += 1;
    rec.stepAt = clock();
    rec.updatedAt = clock();
    if (rec.status === 'stalled' || rec.status === 'paused') rec.status = 'active';
    if (rec.stepIndex >= rec.steps.length) rec.status = 'completed';
    await table.put(sceneId, rec);
    emit('scene_advance', { sceneId, stepId: step.id, decision: decision || 'auto' });
    return rec;
  }

  /** 预算扣账：> cap×pauseFactor ⇒ paused（in-flight 跑完当前再停，不 hard cancel）。 */
  async function charge(sceneId, costMs) {
    const rec = await get(sceneId);
    const cost = Number(costMs);
    if (!Number.isFinite(cost) || cost < 0) throw Object.assign(new Error('BAD_SPEC: costMs 非有限非负'), { code: 'BAD_SPEC' });
    rec.budgetUsed += cost;
    rec.updatedAt = clock();
    if (rec.budgetUsed > rec.budgetCap * pauseFactor) rec.status = 'paused';
    await table.put(sceneId, rec);
    emit('scene_charge', { sceneId, costMs: cost, budgetUsed: rec.budgetUsed, paused: rec.status === 'paused' });
    return rec;
  }

  /** 资产挂账：role ∈ 词表（与 W1 role 词表同口径＋frame）；take 重拍计数（system 补拍 free 但计数）。 */
  async function addAsset(sceneId, assetId, { role, shotLabel, origin } = {}) {
    const rec = await get(sceneId);
    const ROLE_VOCAB = ['source', 'anchor', 'keyframe', 'take', 'film', 'standard', 'frame'];
    if (!ROLE_VOCAB.includes(role)) throw Object.assign(new Error(`BAD_SPEC: role ${String(role)} 不在词表`), { code: 'BAD_SPEC' });
    rec.assets.push({ assetId, role, shotLabel: shotLabel || null, origin: origin || null, at: clock() });
    if (role === 'take' && shotLabel) {
      rec.reshoots[shotLabel] = (rec.reshoots[shotLabel] || 0) + 1;
    }
    rec.updatedAt = clock();
    await table.put(sceneId, rec);
    return rec;
  }

  /** 2026-12-09 W5：流程数据合并写（分镜表/歌词/风格选择等；active 才可写；一层合并）。 */
  async function setData(sceneId, data) {
    const rec = await get(sceneId);
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw Object.assign(new Error('BAD_SPEC: data 必须是对象'), { code: 'BAD_SPEC' });
    }
    if (rec.status !== 'active') {
      throw Object.assign(new Error(`GATE_PENDING: 场景 ${sceneId} 状态 ${rec.status}，不可写 data`), { code: 'GATE_PENDING' });
    }
    rec.data = { ...(rec.data || {}), ...data };
    rec.updatedAt = clock();
    await table.put(sceneId, rec);
    emit('scene_set_data', { sceneId, keys: Object.keys(data).join(',') });
    return rec;
  }

  /** 停摆监视（G1）：同一步停留超 stallDaysMs 或某镜重拍超 maxReshoots ⇒ stalled＋事件。 */
  async function stallCheck() {
    const now = clock();
    const stalled = [];
    for (const rec of await list()) {
      if (rec.status !== 'active') continue;
      const dwell = now - (rec.stepAt || rec.createdAt);
      const reshootHit = Object.entries(rec.reshoots || {}).some(([, n]) => n > maxReshoots);
      if (dwell > stallDaysMs || reshootHit) {
        rec.status = 'stalled';
        rec.updatedAt = now;
        await table.put(rec.sceneId, rec);
        emit('scene_stalled', { sceneId: rec.sceneId, dwellMs: dwell, reshootHit });
        stalled.push(rec.sceneId);
      }
    }
    return stalled;
  }

  return { create, get, list, advance, charge, addAsset, setData, stallCheck, registry: () => registry };
}