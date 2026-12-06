// 真宿主 storageDomain 适配层：把建域收口到一处，并把底层 Domain 归一成账本/内核/判据
// 一直用的那个 KvTable 形状（`tools/accept/lib/store_fake.mjs` 的签名）。
// ────────────────────────────────────────────────────────────────────────────
// 为什么需要它：插件的账本/内核/判据全是对着**判据假 store**（store_fake.mjs）的 KvTable 形状写的，
// 而真实 `ctx.storageDomain`（@deepseek-ai/dsh-storage-domain）的 Domain 接口在多处不同：
//   · 建域：真实是**异步** `facility.open(spec)`；判据假 store 是 `defineDomain(spec).open()`（同步）。
//     插件旧代码写 `ctx.storageDomain.defineDomain(...).open()`，`defineDomain` 不是真服务的方法 ⇒ 激活即炸。
//   · spec：真实要求 `tables` 是**对象**（每表带 zod `valueSchema`）、`global` 带 `{schema, initial}`；
//     判据假 store 吃 `tables:[字符串]`、`global:{普通对象}`。
//   · 表名：真实 `UNIT_NAME_RE = /^[a-z][a-z0-9_]*$/` 只收小写；插件的 `bySession` 带大写 S 会被拒。
//   · 读：真实 `table.get(k)` 同步、缺省 `undefined`；`entries()/keys()` 返回**迭代器**；`size` 是**属性**。
//     判据假 store 全是 async 方法、返回数组、`size` 是方法、`get` 缺省 `null`。
//   · 写：真实 `update(key, fn)` 只收**函数**；判据假 store 收**对象 patch**（也收函数）。
//
// 本层做两件事，让**账本/内核/判据一行不改**：
//   ① 建域收口：优先真宿主的 `facility.open(spec)`；缺席时退回判据假 store 的 `defineDomain(spec).open()`
//      （判据脚本就这么注入，见 tools/accept/m0_promptcaps.mjs 的 bootPlugin）。
//   ② 形状归一：把底层 Domain（真 sync 或假 async 都收）包成统一的 async KvTable 形状喂给账本/内核。
//      真宿主走 wrap（sync→async、迭代器→数组、size 属性→方法、对象 patch→函数）；判据假 store 本身已是
//      目标形状，wrap 对它是一层无害的透传（async 方法再包一层 async、数组再展开一次）。
//
// 零依赖纪律（tools/accept/deps_guard 检查①禁 `dependencies` 字段）⇒ 不 import zod / schemastery /
// @deepseek-ai/*。真实 storageDomain 只在 `open` 里调 `valueSchema.parse(raw)` / `global.schema.parse(...)`
// （读回已存记录）与 `global.schema.safeParse(null)` 检一次（须拒 null，null 是"从未写入"哨兵）；
// `defineDomain` 不被调用（我们直接传 spec 给 `facility.open`）。所以下面的鸭子 schema 只需
// `{parse, safeParse}` 两个方法即可满足全部调用点。
'use strict';

// 表名映射：真实 UNIT_NAME_RE 只收 `^[a-z][a-z0-9_]*$`，插件的 `bySession` 带大写 S。
// 键=插件/判据用的逻辑表名，值=落到真宿主的物理表名。其余表名本就合规，恒等映射。
const PHYSICAL_TABLE = Object.freeze({ bySession: 'by_session' });

// 鸭子 zod：放行一切（parse 原样返回；safeParse 对 null 报失败——满足宿主的"global 不得收 null"，
// 其余值放行）。记录的真假校验由插件自己的 validate.mjs 负责，这里只满足宿主的调用形状。
const permissiveSchema = Object.freeze({
  parse: (v) => v,
  safeParse: (v) => (v === null ? { success: false, error: new Error('null global rejected') } : { success: true, data: v }),
});

/** DOMAIN_SPECS 的一项 → 真宿主 `facility.open(spec)` 吃的 spec（tables 对象 + global {schema,initial}）。 */
function toRealSpec(spec) {
  const tables = {};
  // 真 spec 的 tables 键必须是**物理名**（小写合规），否则 json 后端 validateDescriptor 的 UNIT_NAME_RE 会拒。
  for (const t of spec.tables) tables[PHYSICAL_TABLE[t] ?? t] = { valueSchema: permissiveSchema };
  return {
    name: spec.name,
    version: spec.version,
    tables,
    ...(spec.layout === undefined ? {} : { layout: spec.layout }),
    ...(spec.global === undefined ? {} : { global: { schema: permissiveSchema, initial: spec.global } }),
  };
}

/** 真 Domain 的 global 归一：同步 get 包成 async（判据假 store 的 async get 再包一层也无害）。 */
function wrapGlobal(realGlobal) {
  return {
    async get() { return realGlobal.get(); },
    set(v) { return realGlobal.set(v); },
  };
}

/**
 * per-record key 归一：真宿主的 record key 会落成文件名（`<tableDir>/<key>.json`），必须 path-safe
 * （`/^[a-zA-Z0-9_-]+$/`，dsh-storage-json 的 assertSafeKey，写时当场拒）。插件的语义键里有不合规字符：
 *   · assetId / 模型 sha：`sha256:<hex>`（冒号）
 *   · agg 派生键：`a:<provider>/<recipe>/<scene>`（冒号+斜杠）
 * 这里把不合规字符逐个映射到 `-`，**同一原始键永远映射到同一归一键**（put/get/delete/update 对称），
 * 所以读回一致；**存的仍是完整对象**（m.id / lineage.modelSha 等值原样保留，对外响应/判据不受影响）。
 * 仅在真宿主 `facility.open` 路径生效；判据假 store（defineDomain 路径）不校验 key，原样透传 ⇒ 判据零改动。
 * 碰撞面：本插件的键空间里只有上述两类含不合规字符，且归一后仍可区分（sha 前缀统一、agg 三段以 `/`
 * 为界）；第三方键（runId/sessionId/服务 id）本就合规，归一是恒等。不静默吞错：归一失败原样抛出。
 */
const sanitizeKey = (k) => String(k).replace(/[^a-zA-Z0-9_-]/g, '-');

/** 底层 KvTable 归一成统一 async 形状。真（sync 读/迭代器/size 属性）与假（async 读/数组/size 方法）都收。
 *  isReal=true（真宿主路径）时读写键都过 sanitizeKey；假路径恒等（判据 key 字面量断言不受扰）。 */
function wrapTable(realTable, tableName, isReal = false) {
  const k = isReal ? sanitizeKey : (x) => x;
  return {
    name: tableName,
    async get(key) {
      const v = await realTable.get(k(key));
      return v === undefined ? null : v;
    },
    async entries() { return [...(await realTable.entries())]; },
    async keys() { return [...(await realTable.keys())].map(k); },
    async size() {
      // 真域 size 是属性（数字）；判据假 store 是 async 方法。两种都收（运行期当前无人调，纯健壮性）。
      const s = realTable.size;
      return typeof s === 'function' ? await s.call(realTable) : s;
    },
    async put(key, value) { await realTable.put(k(key), value); return { key, created: true }; },
    async delete(key) { return realTable.delete(k(key)); },
    async deleteMany(keys) { return realTable.deleteMany(keys.map(k)); },
    async update(key, patch) {
      // 真 update 只收函数 fn(current)；判据假 store 收对象 patch（也收函数）。统一喂函数：对象 patch→浅合并闭包。
      const fn = typeof patch === 'function' ? patch : (current) => ({ ...(current || {}), ...(patch || {}) });
      return realTable.update(k(key), fn);
    },
  };
}

/** 底层 Domain 归一：table(name) 按 resolveName 解析物理/逻辑表名，global 归一成 async。
 *  resolveName：真域路径传"逻辑名→物理名"映射（真 spec 的表按物理名建）；判据假 store 路径传恒等
 *  （假 store 的表按逻辑名建，映射反而找不到表）。isReal 同义透传给 wrapTable（key 归一只在真路径生效）。 */
function wrapDomain(realDomain, resolveName, isReal = false) {
  return {
    name: realDomain.name,
    table(name) {
      return wrapTable(realDomain.table(resolveName(name)), name, isReal);
    },
    get global() {
      // 真 Domain 的 global 是 getter（无 global 声明时访问即抛）；插件六张域都声明了 global，安全。
      return wrapGlobal(realDomain.global);
    },
    close() { return realDomain.close(); },
  };
}

/**
 * 建六张域，返回**统一 async 形状**的域对象（键=DOMAIN_SPECS 的键）。
 * 建域优先真宿主 `ctx.storageDomain.open(spec)`；缺席时退回判据假 store 的 `defineDomain(spec).open()`。
 * @param {any} ctx 插件级 context（真宿主持 storageDomain；判据 bootPlugin 注入 defineDomain 假身）
 * @param {Record<string,any>} DOMAIN_SPECS src/core/domains.mjs 的声明
 * @param {(level:string,text:string)=>void} [log]
 * @returns {Promise<{domains:Record<string,any>, dispose:()=>Promise<void>>}>
 */
export async function openDomains(ctx, DOMAIN_SPECS, log = () => {}) {
  const facility = ctx?.storageDomain;
  if (!facility) {
    const e = new Error('storageDomain 服务缺席：无法建域');
    e.code = 'DEPENDENCY_MISSING';
    throw e;
  }
  const useRealOpen = typeof facility.open === 'function';
  const useFakeDefine = !useRealOpen && typeof facility.defineDomain === 'function';
  if (!useRealOpen && !useFakeDefine) {
    const e = new Error('storageDomain 既无 open() 也无 defineDomain()：无法建域');
    e.code = 'DEPENDENCY_MISSING';
    throw e;
  }
  const out = {};
  const opened = [];
  try {
    for (const [key, spec] of Object.entries(DOMAIN_SPECS)) {
      let underlying;
      let resolveName;
      if (useRealOpen) {
        underlying = await facility.open(toRealSpec(spec));
        // 真域的表按物理名建 ⇒ 逻辑名要映射到物理名。
        resolveName = (n) => PHYSICAL_TABLE[n] ?? n;
      } else {
        // 判据假 store：吃 {name,version,layout,global,tables:[字符串],dir}。dir 由假 store 自己落盘，这里不传。
        // defineDomain 有两种返回形状，都要兼容（旧 index.mjs 就是 `def.open ? def.open() : def`）：
        //   · store_fake.mjs 的 defineDomain → {spec, open}，须 .open() 才得 Domain；
        //   · 判据 bootPlugin 内联的 defineDomain（m0_promptcaps.mjs:126）→ 直接返回 Domain（无 .open）。
        const def = facility.defineDomain(spec);
        underlying = (def && typeof def.open === 'function') ? def.open() : def;
        // 假 store 的表按逻辑名建 ⇒ 恒等映射。
        resolveName = (n) => n;
      }
      opened.push(underlying);
      out[key] = wrapDomain(underlying, resolveName, useRealOpen);
    }
  } catch (e) {
    // 打开域失败时，关闭已打开的域，避免 "already open" 错误
    log('error', `openDomains 失败，清理已打开的 ${opened.length} 个域：${e?.message || e}`);
    for (const d of opened) { try { await d.close?.(); } catch (closeErr) { log('warn', `close 域失败：${closeErr?.message || closeErr}`); } }
    throw e;
  }
  // 把"关掉全部域"做成 disposer 交给插件的 ctx.effect：插件卸载时域一起释放
  //（真实 open 的注释明确：调用方拥有返回句柄，须 Domain.close() 释放）。
  return {
    domains: out,
    dispose: async () => {
      for (const d of opened) { try { await d.close?.(); } catch (e) { log('warn', `close 域失败：${e?.message || e}`); } }
    },
  };
}