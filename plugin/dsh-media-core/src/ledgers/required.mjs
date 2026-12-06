// 落库 / 申报面的**字段表唯一之家**（§2.7 生产者矩阵 + M0-16 落库闸门共用同一份行）
// ────────────────────────────────────────────────────────────────────────────
// 2026-12-03 lead 裁决：这张表只能有一份，且放在账本侧 —— §1 单向依赖允许 `core → ledgers`，
// 反过来禁止（所以不是 `ledgers/validate.mjs` 去 import core 的字段表，而是本文件当唯一事实源）。
// **裁判仍然只有一个**：落库闸门是 `src/core/manifest.mjs:validateManifest`，它 import 本表来判；
// 账本侧的 `validateForProducer` 用同一份表卡"提交前的申报面"（producer 轴不同，行集相同）。
// 防漂移：core 在 import 期做**对象同一性**检查（`validate.mjs` 若又长出第二份字面量表 → 立刻抛）。
'use strict';

export const MEASURED_KINDS = ['image', 'video', 'music'];
export const EVIDENCE_KINDS = ['image', 'video', 'music', 'train'];

/**
 * producer 轴：申报面只卡 provider 该交的行，落库面全量卡。
 * 'provider+core*' 三种都算"provider 有申报义务、core 复核/盖章"。
 */
export const PRODUCERS = Object.freeze(['core', 'provider', 'provider+core', 'provider+core_seal', 'provider+core_audit']);
export const PROVIDER_SIDE = new Set(['provider', 'provider+core', 'provider+core_seal', 'provider+core_audit']);

/**
 * §2.7 生产者矩阵（`path` 为点号路径；`required:'R'|'O'`，O ＝ 可空但**字段必须存在**；
 * `nullable:true` ＝ 显式 null 是合法值；`kinds` ＝ 只有这些 kind 下才是 R）。
 * @type {Array<{path:string, block:string, producer:string, required:'R'|'O', nullable?:boolean, kinds?:string[], note?:string}>}
 */
export const REQUIRED_MATRIX = Object.freeze([
  // 身份：core（node:crypto 实测），算不出就不出货
  { path: 'id', block: '身份', producer: 'core', required: 'R', note: 'sha256 与实测对账不符即丢弃' },
  { path: 'kind', block: '身份', producer: 'core', required: 'R' },
  { path: 'mime', block: '身份', producer: 'core', required: 'R' },
  { path: 'bytes', block: '身份', producer: 'core', required: 'R', note: 'core 实测补齐，申报面可缺' },
  // 实测：core（自研探针 / ffprobe）。探针不可用 → null + truth.notes，不给假数
  { path: 'width', block: '实测', producer: 'core', required: 'R', nullable: true, kinds: MEASURED_KINDS },
  { path: 'height', block: '实测', producer: 'core', required: 'R', nullable: true, kinds: MEASURED_KINDS },
  { path: 'durationMs', block: '实测', producer: 'core', required: 'R', nullable: true, kinds: MEASURED_KINDS },
  { path: 'fps', block: '实测', producer: 'core', required: 'R', nullable: true, kinds: MEASURED_KINDS },
  // 自报：provider。给不出＝null；与实测不一致以 core 为准并写 truth.mismatch[]
  { path: 'reported', block: '自报', producer: 'provider', required: 'O' },
  { path: 'reported.bytes', block: '自报', producer: 'provider', required: 'O', nullable: true },
  { path: 'reported.dims', block: '自报', producer: 'provider', required: 'O', nullable: true },
  { path: 'reported.duration', block: '自报', producer: 'provider', required: 'O', nullable: true },
  // 派生：core（ffmpeg）。无 ffmpeg → null + notes:'NO_FFMPEG'，不许造假图
  { path: 'preview', block: '派生', producer: 'core', required: 'O' },
  { path: 'preview.poster', block: '派生', producer: 'core', required: 'O', nullable: true },
  { path: 'preview.thumbs', block: '派生', producer: 'core', required: 'O', nullable: true },
  { path: 'preview.waveform', block: '派生', producer: 'core', required: 'O', nullable: true },
  // 血缘（工具调用上下文）：core。缺则拒收 —— 断链＝不可追溯
  { path: 'lineage', block: '血缘', producer: 'core', required: 'R' },
  { path: 'lineage.jobId', block: '血缘', producer: 'core', required: 'R' },
  { path: 'lineage.sessionId', block: '血缘', producer: 'core', required: 'R' },
  { path: 'lineage.turn', block: '血缘', producer: 'core', required: 'R' },
  { path: 'lineage.toolCallId', block: '血缘', producer: 'core', required: 'R' },
  // 血缘（配方注册表）：core 自算 sha16/graphHash/promptHash。后端无此概念 → 显式 'n/a'
  { path: 'lineage.provider', block: '血缘', producer: 'core', required: 'R' },
  { path: 'lineage.service', block: '血缘', producer: 'core', required: 'R' },
  { path: 'lineage.recipe', block: '血缘', producer: 'core', required: 'R' },
  { path: 'lineage.recipeSha16', block: '血缘', producer: 'core', required: 'R', note: '三重锁之一' },
  { path: 'lineage.comfyCommit', block: '血缘', producer: 'core', required: 'R', note: "无此概念 → 'n/a'，禁 0/''" },
  { path: 'lineage.customNodeVersions', block: '血缘', producer: 'core', required: 'R', nullable: true, note: 'Manager 未开启 → null +（未验证）' },
  { path: 'lineage.graphHash', block: '血缘', producer: 'core', required: 'R' },
  { path: 'lineage.promptHash', block: '血缘', producer: 'core', required: 'R' },
  // 血缘（模型/种子/参数）：provider 自报 + core 对账
  { path: 'lineage.model', block: '血缘', producer: 'provider+core', required: 'R' },
  { path: 'lineage.modelSha', block: '血缘', producer: 'provider+core', required: 'R', note: '与 media_models 对不上 → MODEL_MISSING 拒落' },
  { path: 'lineage.seed', block: '血缘', producer: 'provider+core', required: 'R', nullable: true, note: '无 seed 语义 → null，不许填 0 冒充' },
  { path: 'lineage.params', block: '血缘', producer: 'provider+core', required: 'R', nullable: true },
  { path: 'lineage.parentAssets', block: '血缘', producer: 'core', required: 'R', note: '数组可空，字段不可缺' },
  // 诚实：provider 申报，core 归一化双份并定稿（审计那份记真相、上屏那份单独）
  { path: 'truth', block: '诚实', producer: 'provider+core', required: 'R' },
  { path: 'truth.stub', block: '诚实', producer: 'provider+core', required: 'R' },
  { path: 'truth.placeholder', block: '诚实', producer: 'provider+core', required: 'R' },
  { path: 'truth.kindStub', block: '诚实', producer: 'provider+core', required: 'R' },
  { path: 'truth.degradation', block: '诚实', producer: 'provider+core', required: 'R', note: '我们主动降档' },
  { path: 'truth.degradationNotice', block: '诚实', producer: 'provider+core', required: 'R', nullable: true },
  { path: 'truth.notes', block: '诚实', producer: 'provider+core', required: 'R', note: '探针/依赖不可用' },
  { path: 'truth.mismatch', block: '诚实', producer: 'provider+core', required: 'R', note: 'provider 骗我们' },
  // 合规：provider 声明 + core 盖章
  { path: 'compliance', block: '合规', producer: 'provider+core_seal', required: 'R' },
  { path: 'compliance.aiLabel', block: '合规', producer: 'provider+core_seal', required: 'R' },
  { path: 'compliance.watermark', block: '合规', producer: 'provider+core_seal', required: 'R' },
  { path: 'compliance.licenseModel', block: '合规', producer: 'provider+core_seal', required: 'R' },
  { path: 'compliance.licenseUsage', block: '合规', producer: 'provider+core_seal', required: 'R', note: '枚举必含 missing' },
  { path: 'compliance.music', block: '合规', producer: 'provider+core_seal', required: 'R' },
  { path: 'compliance.consent', block: '合规', producer: 'core', required: 'R', note: '缺字段＝未授权（fail-closed）' },
  { path: 'compliance.consent.granted', block: '合规', producer: 'core', required: 'R' },
  { path: 'compliance.consent.scope', block: '合规', producer: 'core', required: 'R' },
  { path: 'compliance.consent.evidenceRef', block: '合规', producer: 'core', required: 'R', nullable: true },
  { path: 'compliance.consent.grantedAt', block: '合规', producer: 'core', required: 'R', nullable: true },
  { path: 'compliance.consent.revokedAt', block: '合规', producer: 'core', required: 'R', nullable: true },
  { path: 'compliance.visibility', block: '合规', producer: 'core', required: 'R', note: '默认 private' },
  { path: 'compliance.ttlMs', block: '合规', producer: 'core', required: 'R', nullable: true, note: 'null＝无期限（非真人素材）' },
  { path: 'compliance.purgedAt', block: '合规', producer: 'core', required: 'R', nullable: true },
  // 取证：provider + core 补 wallMs/out/attestRef。允许 null 但必须**显式写 null**。
  // `at:'complete'` ＝ 填充时机"完成时"（§2.7 第 4 列）→ 提交前的申报面不卡它。
  { path: 'evidence', block: '取证', producer: 'provider+core', required: 'R', kinds: EVIDENCE_KINDS, at: 'complete' },
  { path: 'evidence.host', block: '取证', producer: 'provider+core', required: 'R', nullable: true, kinds: EVIDENCE_KINDS, at: 'complete' },
  { path: 'evidence.externalId', block: '取证', producer: 'provider+core', required: 'R', nullable: true, kinds: EVIDENCE_KINDS, at: 'complete' },
  { path: 'evidence.wallMs', block: '取证', producer: 'core', required: 'R', nullable: true, kinds: EVIDENCE_KINDS, at: 'complete' },
  { path: 'evidence.warmMs', block: '取证', producer: 'core', required: 'R', nullable: true, kinds: EVIDENCE_KINDS, at: 'complete' },
  { path: 'evidence.out', block: '取证', producer: 'core', required: 'R', nullable: true, kinds: EVIDENCE_KINDS, at: 'complete' },
  { path: 'evidence.attestRef', block: '取证', producer: 'core', required: 'R', nullable: true, kinds: EVIDENCE_KINDS, at: 'complete' },
  // 用量：core 计量 + provider 观测，逐字段标 measured/reported；未观测 → null 而非 0
  { path: 'usage', block: '用量', producer: 'core', required: 'R' },
  { path: 'usage.gpuMs', block: '用量', producer: 'core', required: 'R', nullable: true },
  { path: 'usage.vramPeakMiB', block: '用量', producer: 'core', required: 'R', nullable: true },
  { path: 'usage.vramMs', block: '用量', producer: 'core', required: 'R', nullable: true },
  { path: 'usage.queueWaitMs', block: '用量', producer: 'core', required: 'R', nullable: true },
  { path: 'usage.source', block: '用量', producer: 'core', required: 'R' },
  { path: 'usage.source.gpuMs', block: '用量', producer: 'core', required: 'R', nullable: true },
  { path: 'usage.source.vramPeakMiB', block: '用量', producer: 'core', required: 'R', nullable: true },
  { path: 'usage.source.vramMs', block: '用量', producer: 'core', required: 'R', nullable: true },
  { path: 'usage.source.queueWaitMs', block: '用量', producer: 'core', required: 'R', nullable: true },
  // `gpuMs` 是**弃用别名**（真机定案：里面装的是墙钟跨度 execution_end − execution_start）：
  // 读路径继续认它、行也保留，新写请走 `execSpanMs`（`vocab.USAGE_ALIAS`）。
  // 交付：core（publish 路径）。未发布 → publishedAt:null，**不用 0**
  { path: 'delivery', block: '交付', producer: 'core', required: 'R' },
  { path: 'delivery.publishedTo', block: '交付', producer: 'core', required: 'R', nullable: true },
  { path: 'delivery.publishedAt', block: '交付', producer: 'core', required: 'R', nullable: true },
  { path: 'delivery.aiLabeled', block: '交付', producer: 'core', required: 'R' },
  { path: 'delivery.licenseCleared', block: '交付', producer: 'core', required: 'R' },
]);

/**
 * 新增用量字段**暂时不进必填集**的登记处。
 * 进必填＝「字段必须存在」（R 与 O 一样卡存在），会把别人名下还没铺的 manifest 当场拒掉；
 * 所以先登记在此，等 core/provider 铺完再逐行搬进 `REQUIRED_MATRIX`。
 * 每条必须带理由；一旦某字段在上面的矩阵里有了行，这条就变成**过期登记** ——
 * `selftest.mjs` 会判红要人删，与豁免清单共用同一套「只进不出」的机制。
 *
 * **新字段没有 owner 就是没人对它负责**（lead 2026-12-04）：`USAGE_FIELDS` 里长出一个字段而这里
 * 没有它、矩阵里也没有它，就是"这列谁填、什么时候填、填不出来算谁的"三个问题都没人答 ——
 * 那种列最后一定变成常年 null 的装饰。所以自检按字段反查两处（矩阵 / 本登记），两处都没有就判红，
 * **不靠人记得**。今天这条已经真响过一次：我把 `gpuBusyMs` 加进表却没登记，自检当场叫了。
 */
export const PENDING_REQUIRED_USAGE_ROWS = Object.freeze([
  { path: 'usage.execSpanMs', reason: '新立权威字段（真机 59126/36799/48183 证明历史 gpuMs 就是它），等 core 在 settle 处填' },
  { path: 'usage.source.execSpanMs', reason: '逐字段来源标签要跟着字段一起铺，先不卡存在' },
  { path: 'usage.gpuBusyMs', reason: '真机未观测（GPU Engine 计数器给出 9.2e14 这类不可用值），合法值是 null；等有人真能按 busy 口径量了再进必填' },
  { path: 'usage.source.gpuBusyMs', reason: '逐字段来源标签跟着 gpuBusyMs 一起铺；未观测时它是显式 null 而不是缺键，先不卡存在' },
]);

