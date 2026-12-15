/**
 * dsh-usage-stats — Host 半区。
 *
 * 聚合 ~/.dsh/sessions 下的持久会话日志（拼接 zstd 帧容器 JSONL），
 * 统计每次模型请求的 token usage（inputTokens / outputTokens / cacheReadTokens），
 * 按 年/月/日 × 模型路由 × 项目（会话 cwd）× 会话 出桶，经只读 HTTP 路由
 * GET /usage-stats/report 提供给浏览器侧的「用量统计」图表页。
 *
 * 要点：
 *  · 日志是"每批追加一个独立 zstd 帧"的容器：Node 的一次性/流式解压都不能
 *    整文件解（流式会报 Unknown frame descriptor），必须按魔数结构扫描帧边界、
 *    逐帧 zstdDecompressSync——与 DSH 自身持久层的做法一致（帧格式见
 *    dsh-session-persistence-jsonl/src/zstd.ts 的 scanZstdFrames）。
 *  · 会话目录名不保证以 session- 开头（子代理会话是 UUID 目录），一律扫描。
 *  · 每个会话目录优先 session.v4.jsonl.zstd（全程完整），无 v4 才用旧版
 *    session.jsonl.zstd；二者不会同时计入，避免重复。
 *  · 按 (mtimeMs, size) 增量复用单文件解析结果；聚合整体按 cacheTtlMs 过期，
 *    ?force=1 强制重扫。
 */
import { readdirSync, statSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { zstdDecompressSync } from 'node:zlib';

const ZSTD_MAGIC = 0xFD2FB528; // 小端读入的 zstd 帧魔数
const ASSISTANT_PREFIX = '{"type":"assistant/message"';
const ASIA_SHANGHAI_OFFSET_MS = 8 * 3600 * 1000; // 中国无夏令时，固定 +8 即可

/** 结构扫描拼接帧的边界（不理解的帧即停，容错损坏尾部）。 */
function scanZstdFrames(buffer) {
  const frames = [];
  let offset = 0;
  while (offset < buffer.length) {
    const start = offset;
    if (buffer.length - offset < 4) break;
    if (buffer.readUInt32LE(offset) !== ZSTD_MAGIC) break;
    offset += 4;
    if (offset === buffer.length) break;
    const descriptor = buffer.readUInt8(offset);
    offset += 1;
    if ((descriptor & 0x18) !== 0) break; // 保留位：不是合法帧
    const contentSizeFlag = descriptor >>> 6;
    const singleSegment = (descriptor & 0x20) !== 0;
    const checksum = (descriptor & 0x04) !== 0;
    const dictionaryFlag = descriptor & 0x03;
    const dictionaryBytes = dictionaryFlag === 3 ? 4 : dictionaryFlag;
    const contentSizeBytes = contentSizeFlag === 0 ? (singleSegment ? 1 : 0) : 1 << contentSizeFlag;
    const remainingHeaderBytes = (singleSegment ? 0 : 1) + dictionaryBytes + contentSizeBytes;
    if (buffer.length - offset < remainingHeaderBytes) break;
    offset += remainingHeaderBytes;
    for (;;) {
      if (buffer.length - offset < 3) break;
      const blockHeader = buffer.readUIntLE(offset, 3);
      offset += 3;
      const lastBlock = (blockHeader & 1) !== 0;
      const blockType = (blockHeader >>> 1) & 0x03;
      const blockSize = blockHeader >>> 3;
      if (blockType === 0x03) break; // 保留块类型
      const payloadBytes = blockType === 0x01 ? 1 : blockSize;
      if (buffer.length - offset < payloadBytes) break;
      offset += payloadBytes;
      if (lastBlock) break;
    }
    if (checksum) {
      if (buffer.length - offset < 4) break;
      offset += 4;
    }
    frames.push({ start, end: offset });
  }
  return frames;
}

/** 时间戳 → 上海时区的 {year, month, day}（固定 +8，无 DST）。 */
function shanghaiParts(ts) {
  const d = new Date(ts + ASIA_SHANGHAI_OFFSET_MS);
  return {
    year: String(d.getUTCFullYear()),
    month: `${String(d.getUTCMonth() + 1).padStart(2, '0')}`,
    day: `${String(d.getUTCDate()).padStart(2, '0')}`, // getUTCDate 已是 1-based，勿再 +1（2026-12-16 修复：否则日桶整体后移一天，出现 2026-11-31 这类非法日期）
  };
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * 解析 ?from / ?to（YYYY-MM-DD，上海时区日期，含两端）为 [fromTs, toTs) 毫秒区间。
 * 两者皆空 → null（不过滤）；from 晚于 to → 自动对调（选日期先后无约束）。
 * 注意：time 缺失（0）的记录在日期过滤时无法归位，一律排除。
 */
function parseDateRange(fromParam, toParam) {
  const from = (fromParam ?? '').trim();
  const to = (toParam ?? '').trim();
  if (!from && !to) return null;
  if (from && !DATE_RE.test(from)) throw new Error(`invalid date "${from}" (want YYYY-MM-DD)`);
  if (to && !DATE_RE.test(to)) throw new Error(`invalid date "${to}" (want YYYY-MM-DD)`);
  const dayStart = (s) => {
    const [y, m, d] = s.split('-').map(Number);
    return Date.UTC(y, m - 1, d) - ASIA_SHANGHAI_OFFSET_MS; // 该上海日 00:00 的 epoch
  };
  let fromTs = from ? dayStart(from) : null;
  let toTs = to ? dayStart(to) + 24 * 3600 * 1000 : null; // 次日 00:00（不含）
  if (fromTs !== null && toTs !== null && fromTs >= toTs) {
    [fromTs, toTs] = [toTs - 24 * 3600 * 1000, fromTs + 24 * 3600 * 1000];
  }
  return { fromTs, toTs, from: from || null, to: to || null };
}

/** 记录是否落在日期区间内（单端可为 null；time 缺失的记录被排除）。 */
function recInRange(rec, range) {
  if (!rec.time) return false;
  if (range.fromTs !== null && rec.time < range.fromTs) return false;
  if (range.toTs !== null && rec.time >= range.toTs) return false;
  return true;
}

/**
 * 解析单个会话日志文件 → { cwd, records }。
 * records: [{ time, route, input, output, cache }]，route = provider/model。
 */
function parseLogFile(path) {
  const buffer = readFileSync(path);
  const frames = scanZstdFrames(buffer);
  let cwd = '';
  const records = [];
  for (const { start, end } of frames) {
    let text;
    try {
      text = zstdDecompressSync(buffer.subarray(start, end)).toString('utf8');
    } catch {
      continue; // 损坏帧跳过，其余帧照常
    }
    for (const line of text.split('\n')) {
      if (!line.startsWith(ASSISTANT_PREFIX)) continue;
      let ev;
      try { ev = JSON.parse(line); } catch { continue; }
      const data = ev?.data;
      const usage = data?.usage;
      if (!usage || typeof usage !== 'object') continue;
      const source = data?.message?.source ?? {};
      const model = typeof source.model === 'string' && source.model ? source.model : '?';
      const provider = typeof source.provider === 'string' && source.provider ? source.provider : '';
      records.push({
        time: Number(ev.time) || 0,
        route: provider ? `${provider}/${model}` : model,
        input: Number(usage.inputTokens) || 0,
        output: Number(usage.outputTokens) || 0,
        cache: Number(usage.cacheReadTokens) || 0,
      });
    }
  }
  return { records };
}

/** 从会话目录的任意日志里取 session 头的 cwd（v4 与旧版格式字段一致）。 */
function readSessionCwd(path) {
  try {
    const buffer = readFileSync(path);
    const frames = scanZstdFrames(buffer);
    for (const { start, end } of frames) {
      let text;
      try { text = zstdDecompressSync(buffer.subarray(start, end)).toString('utf8'); } catch { continue; }
      const firstLine = text.split('\n', 1)[0];
      if (!firstLine.startsWith('{"type":"session"')) continue;
      try {
        const header = JSON.parse(firstLine);
        if (typeof header.cwd === 'string') return header.cwd;
      } catch { /* 忽略 */ }
      break; // session 头只会在第一个完整帧
    }
  } catch { /* 忽略 */ }
  return '';
}

/**
 * 归一化配置。sessionsDir 为 null 时用 `$DSH_HOME/sessions`（DSH_HOME 未设才退 ~/.dsh/sessions）。
 * 2026-12-10 多机整改：旧值写死 join(homedir(), '.dsh')——DSH_HOME≠~/.dsh 的机器（如 Windows
 * 便携版 D:\DSH\data）会话日志在 $DSH_HOME/sessions，读 ~/.dsh 会读空/读错目录。
 */
function normalizeConfig(raw) {
  const config = raw && typeof raw === 'object' ? raw : {};
  const sessionsDir = typeof config.sessionsDir === 'string' && config.sessionsDir
    ? config.sessionsDir.replace(/\/+$/, '')
    : join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'sessions');
  const cacheTtlMs = Number.isFinite(config.cacheTtlMs) && config.cacheTtlMs >= 0
    ? config.cacheTtlMs : 60000;
  const maxIncrementalBytes = Number.isFinite(config.maxIncrementalBytes) && config.maxIncrementalBytes > 0
    ? config.maxIncrementalBytes : 64 * 1024 * 1024;
  return { sessionsDir, cacheTtlMs, maxIncrementalBytes };
}

function emptyTotals() {
  return { requests: 0, input: 0, output: 0, cache: 0, total: 0 };
}

function addTotals(target, rec) {
  target.requests += 1;
  target.input += rec.input;
  target.output += rec.output;
  target.cache += rec.cache;
  target.total += rec.input + rec.output + rec.cache;
}

/**
 * 由全部会话记录构建聚合结果。
 * sessions: [{ dir, sessionId, cwd, records }]
 */
function buildReport(sessions) {
  const day = new Map();
  const month = new Map();
  const year = new Map();
  const modelBucket = new Map();
  const wsBucket = new Map();
  const sessionRows = [];
  const totals = emptyTotals();
  let first = null;
  let last = null;

  const bucketOf = (map, key) => {
    let b = map.get(key);
    if (!b) {
      // cells：桶内 模型×项目 交叉单元，客户端据此做精确的交叉过滤与求和。
      b = { key, requests: 0, input: 0, output: 0, cache: 0, total: 0, models: new Map(), workspaces: new Map(), cells: new Map() };
      map.set(key, b);
    }
    return b;
  };
  const dimOf = (bucket, dim, key) => {
    let d = bucket[dim].get(key);
    if (!d) {
      d = { requests: 0, input: 0, output: 0, cache: 0, total: 0 };
      bucket[dim].set(key, d);
    }
    return d;
  };
  const cellOf = (bucket, model, workspace) => {
    const key = `${model}\u0000${workspace}`;
    let c = bucket.cells.get(key);
    if (!c) {
      c = { model, workspace, requests: 0, input: 0, output: 0, cache: 0, total: 0 };
      bucket.cells.set(key, c);
    }
    return c;
  };

  for (const session of sessions) {
    const row = {
      id: session.sessionId,
      workspace: session.cwd || '(unknown)',
      requests: 0, input: 0, output: 0, cache: 0, total: 0,
      first: null, last: null,
    };
    for (const rec of session.records) {
      if (rec.time) {
        first = first === null ? rec.time : Math.min(first, rec.time);
        last = last === null ? rec.time : Math.max(last, rec.time);
        row.first = row.first === null ? rec.time : Math.min(row.first, rec.time);
        row.last = row.last === null ? rec.time : Math.max(row.last, rec.time);
      }
      const parts = rec.time ? shanghaiParts(rec.time) : { year: '?', month: '?', day: '?' };
      const dayKey = `${parts.year}-${parts.month}-${parts.day}`;
      const monthKey = `${parts.year}-${parts.month}`;
      const yearKey = parts.year;
      for (const [map, key] of [[day, dayKey], [month, monthKey], [year, yearKey]]) {
        const b = bucketOf(map, key);
        addTotals(b, rec);
        addTotals(dimOf(b, 'models', rec.route), rec);
        addTotals(dimOf(b, 'workspaces', row.workspace), rec);
        addTotals(cellOf(b, rec.route, row.workspace), rec);
      }
      const mb = bucketOf(modelBucket, rec.route);
      addTotals(mb, rec);
      const wb = bucketOf(wsBucket, row.workspace);
      addTotals(wb, rec);
      addTotals(totals, rec);
      addTotals(row, rec);
    }
    if (row.requests > 0) sessionRows.push(row);
  }

  const toList = (map, { byTotal = false } = {}) => [...map.values()]
    .map((b) => ({
      key: b.key,
      requests: b.requests, input: b.input, output: b.output, cache: b.cache, total: b.total,
      models: [...b.models.entries()].map(([k, v]) => ({ key: k, ...v })),
      workspaces: [...b.workspaces.entries()].map(([k, v]) => ({ key: k, ...v })),
      cells: [...b.cells.values()],
    }))
    .sort((a, b) => {
      if (byTotal) return b.total - a.total;
      return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
    });

  sessionRows.sort((a, b) => b.total - a.total);

  return {
    generatedAt: Date.now(),
    range: { first, last },
    fileCount: sessions.length,
    totals,
    cacheHitRatio: totals.input + totals.cache > 0
      ? totals.cache / (totals.input + totals.cache) : 0,
    buckets: { day: toList(day), month: toList(month), year: toList(year) },
    models: toList(modelBucket, { byTotal: true }),
    workspaces: toList(wsBucket, { byTotal: true }),
    sessions: sessionRows,
  };
}

/** 扫描全部会话目录；返回 [{ dir, sessionId, cwd, records }] 与文件计数。 */
function scanSessions(config, fileCache, log) {
  const sessions = [];
  let fileCount = 0;
  let rootEntries;
  try {
    rootEntries = readdirSync(config.sessionsDir);
  } catch (error) {
    log(`会话目录不可读：${config.sessionsDir}（${String(error?.message ?? error)}）`);
    return { sessions, fileCount };
  }
  const livePaths = new Set();
  for (const ws of rootEntries) {
    const wsPath = join(config.sessionsDir, ws);
    let wsStat;
    try { wsStat = statSync(wsPath); } catch { continue; }
    if (!wsStat.isDirectory()) continue;
    let sessEntries;
    try { sessEntries = readdirSync(wsPath); } catch { continue; }
    for (const sess of sessEntries) {
      const dir = join(wsPath, sess);
      let dirStat;
      try { dirStat = statSync(dir); } catch { continue; }
      if (!dirStat.isDirectory()) continue;
      const v4 = join(dir, 'session.v4.jsonl.zstd');
      const legacy = join(dir, 'session.jsonl.zstd');
      let path = null;
      if (existsSync(v4)) path = v4;
      else if (existsSync(legacy)) path = legacy;
      if (!path) continue;
      let stat;
      try { stat = statSync(path); } catch { continue; }
      livePaths.add(path);
      fileCount += 1;
      const cached = fileCache.get(path);
      const incremental = stat.size <= config.maxIncrementalBytes;
      if (cached && incremental && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
        sessions.push({ dir, sessionId: sess, cwd: cached.cwd, records: cached.records });
        continue;
      }
      // 大文件不做增量（每次重解析）；小文件解析后入缓存。
      const parsed = parseLogFile(path);
      let cwd = '';
      if (incremental) {
        cwd = readSessionCwd(path);
        fileCache.set(path, { mtimeMs: stat.mtimeMs, size: stat.size, cwd, records: parsed.records });
      } else {
        cwd = readSessionCwd(path);
      }
      sessions.push({ dir, sessionId: sess, cwd, records: parsed.records });
    }
  }
  // 清掉已消失文件的缓存
  for (const path of [...fileCache.keys()]) {
    if (!livePaths.has(path)) fileCache.delete(path);
  }
  return { sessions, fileCount };
}

export function apply(ctx, rawConfig) {
  const config = normalizeConfig(rawConfig);
  const fileCache = new Map();
  // 聚合缓存按日期区间键控（rangeKey = fromTs|toTs，无过滤为空串）；
  // 单文件解析缓存 fileCache 与区间无关，跨键共享。
  const reportCache = new Map();
  const buildingByKey = new Map();

  const log = (message) => {
    try { ctx.logger?.('usage-stats')?.info(message); } catch { /* 忽略 */ }
  };

  const ensureReport = async (force, range) => {
    const rangeKey = range ? `${range.fromTs ?? ''}|${range.toTs ?? ''}` : '';
    const now = Date.now();
    const hit = reportCache.get(rangeKey);
    if (!force && hit && now - hit.lastBuiltAt < config.cacheTtlMs) return hit.report;
    if (buildingByKey.has(rangeKey)) return buildingByKey.get(rangeKey);
    const building = (async () => {
      const startedAt = Date.now();
      const { sessions, fileCount } = scanSessions(config, fileCache, log);
      let scoped = sessions;
      if (range) {
        scoped = sessions.map((s) => ({
          ...s, records: s.records.filter((rec) => recInRange(rec, range)),
        }));
      }
      const built = buildReport(scoped);
      built.scanMs = Date.now() - startedAt;
      built.fileCount = fileCount;
      built.dateRange = range ? { from: range.from, to: range.to } : null;
      reportCache.set(rangeKey, { report: built, lastBuiltAt: Date.now() });
      return built;
    })();
    buildingByKey.set(rangeKey, building);
    try {
      return await building;
    } finally {
      buildingByKey.delete(rangeKey);
    }
  };

  const json = (response, payload, status = 200) => {
    const body = Buffer.from(JSON.stringify(payload));
    response.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'content-length': body.length,
      'cache-control': 'no-store',
    });
    response.end(body);
  };

  const routeResource = async (request) => {
    const url = new URL(request.url, 'http://localhost');
    // 前缀路由可能拿到完整路径（/usage-stats/report）或剥离后的（/report）；取最后一段。
    const segments = url.pathname.split('/').filter(Boolean);
    const action = segments[segments.length - 1] || '';
    if (action !== 'report') {
      return new Response(JSON.stringify({ ok: false, error: `unknown action "${action}"` }), {
        status: 404, headers: { 'content-type': 'application/json; charset=utf-8' },
      });
    }
    try {
      const force = url.searchParams.get('force') === '1';
      let range = null;
      try {
        range = parseDateRange(url.searchParams.get('from'), url.searchParams.get('to'));
      } catch (error) {
        return new Response(JSON.stringify({ ok: false, error: String(error?.message ?? error) }), {
          status: 400, headers: { 'content-type': 'application/json; charset=utf-8' },
        });
      }
      const data = await ensureReport(force, range);
      return new Response(JSON.stringify({ ok: true, value: data }), {
        status: 200, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
      });
    } catch (error) {
      return new Response(JSON.stringify({ ok: false, error: String(error?.message ?? error) }), {
        status: 500, headers: { 'content-type': 'application/json; charset=utf-8' },
      });
    }
  };

  // node req/res → Fetch Request/Response 适配（webServer 的 handler 是 node 风格）。
  const routeHandler = async (req, res) => {
    const method = String(req?.method ?? 'GET').toUpperCase();
    let body;
    if (method !== 'GET' && method !== 'HEAD') {
      const chunks = [];
      for await (const part of req) chunks.push(part);
      body = Buffer.concat(chunks);
    }
    const headers = new Headers();
    for (const [key, value] of Object.entries(req?.headers ?? {})) {
      if (value === undefined) continue;
      for (const one of Array.isArray(value) ? value : [value]) headers.append(key, one);
    }
    const request = new Request(new URL(String(req?.url ?? '/'), 'http://localhost'), {
      method, headers, body: body === undefined ? undefined : body,
    });
    const response = await routeResource(request);
    const payload = method === 'HEAD' ? null : Buffer.from(await response.arrayBuffer());
    const flat = {};
    response.headers.forEach((value, key) => { flat[key] = value; });
    res.writeHead(response.status, flat);
    res.end(payload);
  };

  const service = (from, key) => {
    try { return from.get?.(key) ?? null; } catch { return null; }
  };

  let routeRegistered = false;
  const registerHttpRoute = (from = ctx) => {
    if (routeRegistered) return true;
    const webServer = service(from, 'webServer');
    if (!webServer?.register) return false;
    try {
      const dispose = webServer.register({
        kind: 'prefix',
        path: '/usage-stats',
        // 只读报表 GET 匿名放行（与 device-manager 同策略）；其余一律要凭据。
        auth: (request) => {
          const method = String(request?.method ?? 'GET').toUpperCase();
          if (method === 'OPTIONS') return 'anonymous';
          return method === 'GET' ? 'anonymous' : 'required';
        },
        handler: routeHandler,
      });
      ctx.effect?.(() => dispose);
      routeRegistered = true;
      log('HTTP 路由已注册 /usage-stats/report');
      return true;
    } catch (error) {
      log(`HTTP 路由注册失败：${String(error?.message ?? error)}`);
      return true; // 已尝试过，不再重试
    }
  };
  if (!registerHttpRoute(ctx)) {
    if (typeof ctx.inject === 'function') {
      ctx.inject(['webServer'], (inner) => {
        registerHttpRoute(inner ?? ctx);
      });
    }
    // 轮询兜底：webServer 可能比插件激活晚到。
    const startedAt = Date.now();
    const tick = () => {
      if (routeRegistered) return;
      if (registerHttpRoute(ctx)) return;
      if (Date.now() - startedAt > 15000) {
        log('webServer 服务在 15s 内未就绪，/usage-stats/report 未注册');
        return;
      }
      setTimeout(tick, 200);
    };
    setTimeout(tick, 200);
  }

  log(`用量统计 Host 侧就绪：sessionsDir=${config.sessionsDir}`);
}
