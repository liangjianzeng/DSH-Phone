// 生成偏好库（2026-12-08 会话内轻量版）：用户显式选过的 provider/参数回写一处，
// 同类生成下次自动补齐——「决定一次、记住一次、不再问」。
// ────────────────────────────────────────────────────────────────────────────
// 为什么放这里、为什么这么轻：
//   · 真值源＝`media_config` 域 entries 表，行形状 `{kind:'gen-prefs', ...}`。
//     `configApi.list()` 只认 kind='provider'/'model' 两类行，**其余 kind 天然被忽略**
//     （index.mjs 实读 :279-286），所以偏好行不会污染 GUI 登记列表，也不需要动
//     DOMAIN_SPECS（域表声明是判据同源对账文件，加表要同步判据——本轮不动）。
//   · 键形如 `prefs:ses:<sessionId>:<genKind>` / `prefs:global:<genKind>`。
//     会话级优先、全局兜底；sessionId=null 的调用天然落全局键（不拿 'ses' 兜底，
//     与提交闸口径④同款：别把两个会话搅成一个桶）。
//   · **偏好永远不拦生成**：resolve/remember 的一切异常都吞掉＋warn（偏好是加速件，
//     不是闸门）；缺席（域未注入/判据替身装配）⇒ 工具线明说跳过，不假装已应用。
//   · 只回写**显式选过/用过的**事实位（provider/model/参数块快照），不存提示词正文
//     （prompt 每次都变，存了也没得补；长文本进域是坏账）。块体有大小上限，超限拒写＋warn。
'use strict';

const PREFS_KIND = 'gen-prefs';
const MAX_BLOCK_BYTES = 4096;   // 单个参数块（providerParams/render/delivery）JSON 上限
const MAX_TOTAL_BYTES = 16384;  // 整行上限（防长会话键无限堆积出巨行）

function sizeOf(value) {
  try { return Buffer.byteLength(JSON.stringify(value ?? null), 'utf8'); } catch { return Infinity; }
}

/**
 * @param {object} deps
 * @param {{get:(k:string)=>Promise<any>, put:(k:string,v:any)=>Promise<any>}|null} [deps.table]
 *        entries 表句柄（kernel 从 media_config 域取）。null ⇒ 一切操作明说跳过。
 * @param {()=>number} [deps.clock]
 * @param {(level:string,text:string)=>void} [deps.log]
 */
export function createPrefsStore(deps = {}) {
  const table = deps.table ?? null;
  const clock = deps.clock || (() => Date.now());
  const log = deps.log || (() => {});
  let warnedNoTable = false;

  const keyOf = ({ sessionId, kind }) => {
    const scope = sessionId ? `ses:${sessionId}` : 'global';
    return `prefs:${scope}:${kind}`;
  };

  function readOne(key) {
    if (!table) return Promise.resolve(null);
    return Promise.resolve()
      .then(() => table.get(key))
      .then((rec) => (rec && rec.kind === PREFS_KIND ? rec : null))
      .catch((e) => { log('warn', `prefs 读失败（按无偏好处理，不拦生成）：key=${key} ${e?.message || e}`); return null; });
  }

  /**
   * 解析当前生效偏好：会话级优先，全局兜底。
   * @returns {Promise<{provider:string|null, model:string|null, providerParams:object|null,
   *                    render:object|null, delivery:object|null, source:string, updatedAt:number|null}|null>}
   */
  async function resolve({ sessionId = null, kind } = {}) {
    if (!table) {
      if (!warnedNoTable) { warnedNoTable = true; log('warn', 'prefs 表缺席（media_config 域未注入）⇒ 偏好补齐/回写跳过（明说，不假装已应用）'); }
      return null;
    }
    if (!kind) return null;
    // 会话级优先、全局兜底（sessionId=null 只查全局键，不拿会话兜底串桶）。
    const hit = (sessionId ? await readOne(keyOf({ sessionId, kind })) : null)
      || await readOne(keyOf({ sessionId: null, kind }));
    if (!hit) return null;
    return {
      provider: hit.provider ?? null,
      model: hit.model ?? null,
      providerParams: hit.providerParams ?? null,
      render: hit.render ?? null,
      delivery: hit.delivery ?? null,
      source: hit.key?.startsWith('prefs:ses:') ? 'session' : 'global',
      updatedAt: hit.updatedAt ?? null,
    };
  }

  /**
   * 回写一次显式选择/使用事实。null 块不覆盖已有值（合并语义：新显式覆盖、缺省保留）。
   * @returns {Promise<boolean>} 是否真的写了（缺席/超限/异常 ⇒ false，不抛）
   */
  async function remember({ sessionId = null, kind, provider = null, model = null, providerParams = null, render = null, delivery = null } = {}) {
    if (!table || !kind) return false;
    try {
      const key = keyOf({ sessionId, kind });
      const prev = await readOne(key);
      const pick = (next, old) => (next != null ? next : (old ?? null));
      const row = {
        kind: PREFS_KIND,
        key,
        genKind: kind,
        sessionId: sessionId ?? null,
        provider: pick(provider, prev?.provider ?? null),
        model: pick(model, prev?.model ?? null),
        providerParams: pick(providerParams, prev?.providerParams ?? null),
        render: pick(render, prev?.render ?? null),
        delivery: pick(delivery, prev?.delivery ?? null),
        updatedAt: clock(),
      };
      for (const block of ['providerParams', 'render', 'delivery']) {
        if (sizeOf(row[block]) > MAX_BLOCK_BYTES) { log('warn', `prefs 块 ${block} 超 ${MAX_BLOCK_BYTES}B ⇒ 该块不写（其余照写；长内容不进域）`); row[block] = prev?.[block] ?? null; }
      }
      if (sizeOf(row) > MAX_TOTAL_BYTES) { log('warn', `prefs 整行超 ${MAX_TOTAL_BYTES}B ⇒ 本次不写（不截断冒充完整）`); return false; }
      await table.put(key, row);
      return true;
    } catch (e) {
      log('warn', `prefs 回写失败（不改变生成结论）：${e?.message || e}`);
      return false;
    }
  }

  return { resolve, remember };
}

export default createPrefsStore;