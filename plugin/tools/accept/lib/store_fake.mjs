// 假 storageDomain（KvTable 形状）＋ 崩溃注入用落盘实现（Lane A · 验收基座）
// ────────────────────────────────────────────────────────────────────────────
// 为什么要有它：两本账（M0-04/05）与三道闸门的判据都需要「重启/掉电后还在」的 KV，
// 而宿主 `ctx.storageDomain` 在判据脚本里拿不到。这里**严格照宿主签名**做替身：
//   DomainFacility.defineDomain({name,version,layout,global,tables}) → open() →
//   domain.table(k).{put,get,entries,keys,size,delete,deleteMany,update} +
//   domain.global.{get,set}
// 宿主的两个坑必须原样复现，否则判据是假的：
//   ① **无 append 原语**；② `update` 要求 key 已存在（否则抛）。
// append-only 因此是**约定**：seq 来自 global 计数器、先推进 global 再 put、只 put 新 key。
//
// spy：所有 update/delete/deleteMany 调用都计数并留痕 —— `--case stats` 断言 events
// 表上这三类调用为 0 就靠它。
'use strict';
import fs from 'node:fs';
import path from 'node:path';

export class KvError extends Error { constructor(m, code) { super(m); this.code = code || 'KV_ERROR'; } }

export function defineDomain(spec) { return { spec, open: () => openDomain(spec) }; }

export function openDomain(spec) {
  const dir = spec.dir;
  fs.mkdirSync(dir, { recursive: true });
  const spies = { put: 0, update: 0, delete: 0, deleteMany: 0, get: 0, entries: 0, keys: 0, byTable: {} };
  const touch = (t, op) => {
    spies[op]++;
    spies.byTable[t] = spies.byTable[t] || { put: 0, update: 0, delete: 0, deleteMany: 0 };
    spies.byTable[t][op] = (spies.byTable[t][op] || 0) + 1;
  };
  const file = (t) => path.join(dir, `${t}.json`);
  const readTable = (t) => {
    if (t === '__global') return readJson(file('__global'), {});
    if (!(spec.tables || []).includes(t) && t !== '__global') {
      throw new KvError(`未知表 ${t}（domain=${spec.name}，已声明 ${JSON.stringify(spec.tables)}）`, 'UNKNOWN_TABLE');
    }
    return readJson(file(t), {});
  };
  const writeTable = (t, obj) => {
    const p = file(t);
    const tmp = p + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
    fs.renameSync(tmp, p); // 原子替换：kill -9 不会留下半截 JSON
  };

  const mkTable = (name) => ({
    name,
    async put(key, value) {
      assertKey(key); assertValue(value);
      const t = readTable(name);
      const existed = Object.prototype.hasOwnProperty.call(t, key);
      t[key] = value;
      writeTable(name, t);
      touch(name, 'put');
      return { key, created: !existed };
    },
    async get(key) { touch(name, 'get'); return readTable(name)[key] ?? null; },
    async entries() { touch(name, 'entries'); return Object.entries(readTable(name)); },
    async keys() { touch(name, 'keys'); return Object.keys(readTable(name)); },
    async size() { return Object.keys(readTable(name)).length; },
    async delete(key) {
      const t = readTable(name);
      const had = Object.prototype.hasOwnProperty.call(t, key);
      delete t[key];
      writeTable(name, t);
      touch(name, 'delete');
      return had;
    },
    async deleteMany(keys) {
      const t = readTable(name);
      let n = 0;
      for (const k of keys) if (Object.prototype.hasOwnProperty.call(t, k)) { delete t[k]; n++; }
      writeTable(name, t);
      touch(name, 'deleteMany');
      return n;
    },
    async update(key, patch) {
      const t = readTable(name);
      if (!Object.prototype.hasOwnProperty.call(t, key)) {
        throw new KvError(`update 要求 key 已存在（宿主同规则）：${spec.name}.${name}/${key}`, 'KEY_NOT_FOUND');
      }
      t[key] = typeof patch === 'function' ? patch(t[key]) : { ...t[key], ...(patch || {}) };
      writeTable(name, t);
      touch(name, 'update');
      return t[key];
    },
    /** 判据专用：绕过 spy 直接读盘（模拟"另一个进程重启后读到的东西"）。 */
    raw() { return readTable(name); },
  });

  const domain = {
    name: spec.name,
    layout: spec.layout || 'per-record',
    table: (name) => mkTable(name),
    global: {
      async get() { return readTable('__global'); },
      async set(v) { writeTable('__global', v); return v; },
    },
    spies,
    /** 崩溃注入：第 n 次落盘后直接 SIGKILL 自己（子进程用）。 */
    crashAfter(opCount) {
      let n = 0;
      const orig = writeTable;
      writeTable = (t, obj) => {
        orig(t, obj);
        if (++n >= opCount) process.kill(process.pid, 'SIGKILL');
      };
    },
    reload() { return openDomain({ ...spec, __reactivated: true }); },
  };
  return domain;
}

function assertKey(k) {
  if (typeof k !== 'string' || !k.length) throw new KvError(`key 必须是非空字符串，收到 ${JSON.stringify(k)}`, 'BAD_KEY');
}
function assertValue(v) {
  if (v === undefined || v === null) throw new KvError('value 不能是 null/undefined（删除请用 delete）', 'BAD_VALUE');
  try { JSON.stringify(v); } catch { throw new KvError('value 必须可 JSON 序列化', 'BAD_VALUE'); }
}
function readJson(p, fallback) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) {
    if (e.code === 'ENOENT') return fallback;
    throw new KvError(`读 ${p} 失败：${e.message}`, 'KV_CORRUPT');
  }
}

/**
 * append-only 约定（§2.6 / §23.3-5）：seq 取自 domain.global 计数器，**先推进 global
 * 再 put**，零填充 key 保证字典序＝写入序，只 put 新 key。崩溃点落在两次落盘之间 →
 * 只留空洞、不留重复（这是判据要证的东西，不是实现细节）。
 */
export function makeAppender(domain, tableName, { prefix = 'e', width = 12, clock = () => Date.now(), onAfterGlobal = null } = {}) {
  const table = domain.table(tableName);
  let chain = Promise.resolve(); // 单写者队列：杜绝同 seq 竞争
  const seqKey = (n) => prefix + String(n).padStart(width, '0');
  return {
    seqKey,
    append(body) {
      chain = chain.then(async () => {
        const g = await domain.global.get();
        const n = (g.seq || 0) + 1;
        await domain.global.set({ ...g, seq: n });   // ← 崩溃点在此：只留空洞，不留重复
        if (onAfterGlobal) await onAfterGlobal(n);   // 崩溃注入钩子：判据用它把 SIGKILL 精确落在两次落盘之间
        const rec = { ...body, seq: n, ts: body.ts ?? clock() };
        const existed = await table.get(seqKey(n));
        if (existed) {
          const e = new Error(`append 命中已存在 seq ${n}：重复不可容忍（空洞可容忍）`);
          e.code = 'SEQ_COLLISION';
          throw e;
        }
        await table.put(seqKey(n), rec);
        return rec;
      });
      return chain;
    },
    /** boot 自愈：global.seq = max(现存 keys)，读侧容忍空洞。 */
    async heal() {
      const keys = await table.keys();
      const nums = keys.map((k) => Number(k.slice(prefix.length))).filter(Number.isFinite);
      const max = nums.length ? Math.max(...nums) : 0;
      const g = await domain.global.get();
      if ((g.seq || 0) < max) await domain.global.set({ ...g, seq: max });
      return { seq: Math.max(max, g.seq || 0), keys: keys.length };
    },
    /** 读侧：报空洞（导出面要带 gaps，见 M0-12）。 */
    async gaps() {
      const keys = (await table.keys()).sort();
      const nums = keys.map((k) => Number(k.slice(prefix.length))).filter(Number.isFinite).sort((a, b) => a - b);
      const missing = [];
      for (let i = 1; i <= (nums[nums.length - 1] || 0); i++) if (!nums.includes(i)) missing.push(i);
      return { count: nums.length, missing };
    },
  };
}
