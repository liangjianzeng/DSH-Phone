// `@local/dsh-skill-media-studio` 的 Host 插件入口（M2-05 · skill 本体）
// ────────────────────────────────────────────────────────────────────────────
// 四份剧本（eval / music / style-packs / storyboard）以 assets/<name>/SKILL.md 落盘，
// 经 `ctx.skills.registerProvider` 注册（姿势对标 @deepseek-ai/dsh-skill-office 0.2.3-alpha.2
// 的 src/index.ts，本机实读；API 契约见 @deepseek-ai/dsh-skill lib/types/index.d.ts）：
//   · list() 只交**路由摘要**（name/description）进技能目录 —— 剧本正文不进常驻提示词；
//   · get() 在 agent 主动加载（skill 工具 / 用户显式调用）时才读全文 —— "用时才付 token"
//     （docs/dsh-multimodal-studio-plan.md §9：persona 每轮都在，skill 用时才付）。
//
// 零运行时依赖纪律（与 dsh-device-manager 同款）：不 import 任何 @deepseek-ai/* 包。
// rank 600 = dsh-skill index.d.ts 里的 BUNDLED_SKILL_RANK（"Standard precedence rank for
// packaged skill providers"），此处按文档值写死并点名出处，不引包。
//
// 剧本文件的 YAML frontmatter 只解析 name/description 两个单行键（不引 yaml 包）；
// 解析失败 = 该剧本从目录缺席并 warn（与 dsh-skill-office 的 readSkill 同语义）。
'use strict';
import { readFile } from 'node:fs/promises';
import { isAbsolute, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Cordis 插件身份（与 dsh-skill-office 同姿势）。 */
export const name = 'skill-media-studio';
/** 服务依赖声明位：skills 注册表（dsh-media-core 的 inject 表同款写法）。 */
export const inject = ['skills'];

/** Config：剧本资源根。null = 包内 assets/（随包发布；style-packs 的"资源基址用包内文件"）。 */
export const Config = {
  assetRoot: { type: 'string', default: null },
};

/** 四份剧本名（M2-05 判据 --case skill 与本表对账；顺序即 design-implementation.md M2-05 行的顺序）。 */
export const SKILL_NAMES = Object.freeze(['eval', 'music', 'style-packs', 'storyboard']);

/** 注册表 provider 名（能力对账表 skills[].provider 必须与此一致）。 */
export const PROVIDER_NAME = 'dsh-skill-media-studio';

/** BUNDLED_SKILL_RANK = 600（@deepseek-ai/dsh-skill lib/types/index.d.ts 文档值；不引包，出处见文件头）。 */
const BUNDLED_RANK = 600;

/**
 * 解析 SKILL.md 的 frontmatter：只取 name/description 两个单行键（零依赖纪律，不引 yaml 包）。
 * @param {string} raw 全文
 * @param {string} file 文件名（错误信息用）
 * @returns {{description: string, content: string}}
 */
export function parseSkillFrontmatter(raw, file) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(raw);
  if (!m) throw new Error(`skill-media-studio: ${file} 缺 YAML frontmatter`);
  const get = (key) => {
    const hit = new RegExp(`^${key}:\\s*(.*)$`, 'm').exec(m[1]);
    return hit ? hit[1].trim().replace(/^["']|["']$/g, '') : undefined;
  };
  const description = get('description');
  if (typeof description !== 'string' || description.length === 0) {
    throw new Error(`skill-media-studio: ${file} 的 frontmatter 缺 description`);
  }
  return { description, content: raw.slice(m[0].length).trim() };
}

/**
 * @param {any} ctx 插件级 context（含 skills 注册表）
 * @param {{assetRoot?: string|null}} config cordis.patch.yml 的 config 行
 */
export function apply(ctx, config) {
  const assetRoot = config && config.assetRoot
    ? config.assetRoot
    : fileURLToPath(new URL('../assets/', import.meta.url));
  if (!isAbsolute(assetRoot)) throw new Error('skill-media-studio: assetRoot 必须是绝对目录');

  const reportedFailures = new Map();
  /** 读一份剧本；失败按"持续/可恢复"分诊（与 dsh-skill-office readSkill 同语义）。 */
  async function readSkill(skillName, signal) {
    const file = join(assetRoot, skillName, 'SKILL.md');
    let raw;
    try {
      raw = await readFile(file, { encoding: 'utf8', signal });
    } catch (error) {
      if (signal && signal.aborted === true) throw error;
      const code = error && error.code;
      const persistent = code === 'ENOENT' || code === 'ENOTDIR';
      const failure = String(error);
      if (reportedFailures.get(skillName) !== failure) {
        reportedFailures.set(skillName, failure);
        ctx.logger.warn(`skill-media-studio: 剧本 "${skillName}" 不可用：${failure}`);
      }
      return { kind: 'failed', error, persistent };
    }
    let parsed;
    try {
      parsed = parseSkillFrontmatter(raw, `${skillName}/SKILL.md`);
    } catch (error) {
      const failure = String(error);
      if (reportedFailures.get(skillName) !== failure) {
        reportedFailures.set(skillName, failure);
        ctx.logger.warn(`skill-media-studio: 剧本 "${skillName}" 不可用：${failure}`);
      }
      return { kind: 'failed', error, persistent: true };
    }
    reportedFailures.delete(skillName);
    return { kind: 'loaded', ...parsed };
  }

  ctx.skills.registerProvider((control) => ({
    name: PROVIDER_NAME,
    async list(options) {
      const reads = await Promise.all(SKILL_NAMES.map(async (skillName) => ({
        skillName, read: await readSkill(skillName, options && options.signal),
      })));
      const candidates = [];
      for (const { skillName, read } of reads) {
        if (read.kind === 'failed') continue;   // 缺位的剧本从目录缺席（M3-01 靠这个判 storyboard 红）
        const directory = join(assetRoot, skillName);
        candidates.push({
          name: skillName,
          description: read.description,
          invocation: { modelInvocable: true, userInvocable: true },
          provider: PROVIDER_NAME,
          source: 'bundled',
          rank: BUNDLED_RANK,
          resourceBase: { kind: 'directory', path: directory.split(sep).join('/') },
          locator: join(directory, 'SKILL.md'),
        });
      }
      // complete = 每个剧本要么读到了、要么是"持续缺失"（缺文件不重试）；瞬时读错误才需要重试。
      return { candidates, complete: reads.every(({ read }) => read.kind === 'loaded' || read.persistent) };
    },
    async get(candidate, options) {
      const { rank: _rank, locator: _locator, ...summary } = candidate;
      const read = await readSkill(candidate.name, options && options.signal);
      if (read.kind === 'failed') {
        if (!read.persistent) throw read.error;
        control.invalidate();
        return undefined;
      }
      return { ...summary, content: read.content };
    },
  }));
}
