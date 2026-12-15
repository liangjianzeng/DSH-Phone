/**
 * dsh-usage-stats — Client 半区（Web）。
 *
 * 在左侧栏注册「用量统计」入口（sidebar.panellist），并在中央 main 插槽
 * 注册同名面板（key: usage-stats）：一个独立于会话的全局图表页。
 *
 * 数据来自 Host 只读路由 GET /usage-stats/report（Host 半区聚合持久会话日志）。
 * 页面提供：
 *  · 时间粒度 年/月/日 切换；
 *  · 分组维度：不分组（输入/输出/缓存读堆叠）/ 按模型 / 按项目；
 *  · 模型、项目多选过滤；
 *  · 汇总卡片、堆叠柱状图（点击柱子弹出该时段明细）、Top 会话表。
 *
 * 规范遵循（与 dsh-device-manager 同款约束）：
 *  · 只注册进既有插槽，不新建应用树、不改宿主 DOM；
 *  · 容器与控件用 --dsw-alias-* 主题令牌，图表自绘 SVG；
 *  · 文案走 Client locale 服务（zh / en，namespace = usageStats）。
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-usage-stats',
  factory(require) {
    const React = require('react');
    const { createElement: h, useState, useEffect, useMemo, useRef, useCallback } = React;

    const NS = 'usageStats';
    const PANEL_ID = 'usage-stats';

    const DICTS = {
      zh: {
        'meta.title': '用量统计',
        'meta.description': '聚合全部历史会话日志的模型 token 消耗，按 年/月/日 × 模型 × 项目 查看图表与会话排行。',
        'panel': '用量统计',
        'page.title': '用量统计',
        'page.subtitle': '跨会话历史 API token 消耗（数据来自持久会话日志，只读聚合）',
        'toolbar.granularity': '时间粒度',
        'gran.year': '年',
        'gran.month': '月',
        'gran.day': '日',
        'toolbar.groupBy': '分组',
        'toolbar.group.none': '输入 / 输出 / 缓存',
        'toolbar.group.model': '按模型',
        'toolbar.group.workspace': '按项目',
        'toolbar.dateRange': '日期范围',
        'toolbar.dateFrom': '起始',
        'toolbar.dateTo': '截止',
        'toolbar.dateClear': '清除日期',
        'toolbar.refresh': '刷新',
        'toolbar.refreshing': '刷新中…（全量重扫约 10 秒）',
        'toolbar.updated': '更新于',
        'toolbar.scanMs': '本次扫描',
        'toolbar.files': '个日志文件',
        'filter.models': '模型',
        'filter.workspaces': '项目',
        'filter.all': '全部',
        'filter.invert': '反选',
        'filter.none': '零个',
        'filter.search': '搜索…',
        'card.requests': '请求次数',
        'card.input': '输入 token',
        'card.output': '输出 token',
        'card.cache': '缓存命中读取',
        'card.total': '合计 token',
        'card.cacheRatio': '缓存命中率',
        'card.range': '时间范围',
        'seg.input': '输入',
        'seg.output': '输出',
        'seg.cache': '缓存读',
        'chart.empty': '当前筛选下没有数据。',
        'chart.loading': '正在加载会话日志聚合…',
        'chart.error': '加载失败',
        'detail.title': '时段明细',
        'detail.close': '关闭',
        'detail.total': '合计',
        'detail.requests': '请求',
        'detail.breakdown': '构成',
        'sessions.title': '会话消耗排行（Top {n}）',
        'sessions.col.workspace': '项目',
        'sessions.col.range': '起止',
        'sessions.col.requests': '请求数',
        'sessions.col.input': '输入',
        'sessions.col.output': '输出',
        'sessions.col.cache': '缓存读',
        'sessions.col.total': '合计',
        'sessions.empty': '暂无会话记录。',
        'note.tokens': '日志只记录 token 数，不含金额；费用请按各提供商单价折算。',
      },
      en: {
        'meta.title': 'Usage statistics',
        'meta.description': 'Aggregate historical session logs into token usage charts by year/month/day, model, and project.',
        'panel': 'Usage stats',
        'page.title': 'Usage statistics',
        'page.subtitle': 'Cross-session API token consumption (read-only aggregation of durable session logs)',
        'toolbar.granularity': 'Granularity',
        'gran.year': 'Year',
        'gran.month': 'Month',
        'gran.day': 'Day',
        'toolbar.groupBy': 'Group by',
        'toolbar.group.none': 'Input / output / cache',
        'toolbar.group.model': 'Model',
        'toolbar.group.workspace': 'Project',
        'toolbar.dateRange': 'Date range',
        'toolbar.dateFrom': 'From',
        'toolbar.dateTo': 'To',
        'toolbar.dateClear': 'Clear dates',
        'toolbar.refresh': 'Refresh',
        'toolbar.refreshing': 'Refreshing… (full rescan takes ~10s)',
        'toolbar.updated': 'Updated',
        'toolbar.scanMs': 'Scan time',
        'toolbar.files': 'log files',
        'filter.models': 'Models',
        'filter.workspaces': 'Projects',
        'filter.all': 'All',
        'filter.invert': 'Invert',
        'filter.none': 'None',
        'filter.search': 'Search…',
        'card.requests': 'Requests',
        'card.input': 'Input tokens',
        'card.output': 'Output tokens',
        'card.cache': 'Cache-read tokens',
        'card.total': 'Total tokens',
        'card.cacheRatio': 'Cache hit ratio',
        'card.range': 'Range',
        'seg.input': 'Input',
        'seg.output': 'Output',
        'seg.cache': 'Cache read',
        'chart.empty': 'No data under the current filters.',
        'chart.loading': 'Loading session log aggregation…',
        'chart.error': 'Failed to load',
        'detail.title': 'Bucket detail',
        'detail.close': 'Close',
        'detail.total': 'Total',
        'detail.requests': 'Requests',
        'detail.breakdown': 'Breakdown',
        'sessions.title': 'Top sessions by consumption ({n})',
        'sessions.col.workspace': 'Project',
        'sessions.col.range': 'Range',
        'sessions.col.requests': 'Requests',
        'sessions.col.input': 'Input',
        'sessions.col.output': 'Output',
        'sessions.col.cache': 'Cache',
        'sessions.col.total': 'Total',
        'sessions.empty': 'No session records yet.',
        'note.tokens': 'Logs record token counts only, not money; convert with each provider\u2019s prices.',
      },
    };

    // ---- 图表配色 ----
// 固定三段用官方 chart token（深浅两套主题下都是清晰的中亮度色）；
// 分组维度（模型/项目 Top N）用自绘中亮度色板，深浅背景上都可见。
const SEGMENT_COLORS = {
  input: 'var(--dsw-alias-chart-messages, #4d93f8)',
  output: 'var(--dsw-alias-chart-tools, #a78bfa)',
  cache: 'var(--dsw-alias-chart-system, #adb2b8)',
};
const PALETTE = [
  '#4f9cf9', '#8ad3a8', '#f2b04c', '#b7a6f7', '#f08a8a',
  '#6fd3d8', '#d8a3c8', '#a3c86f', '#8fb8f0', '#e0c268',
  '#79c99a', '#c98f79',
];
const OTHER_COLOR = 'var(--dsw-alias-label-tertiary, #9aa4b2)';

// 组件局部样式（hover 态等），随页面卸载移除；类名统一 us- 前缀避免撞宿主。
const PAGE_CSS = `
.us-btn { transition: background .12s ease, border-color .12s ease; }
.us-btn:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(0,0,0,.05)) !important; }
.us-ms-opt { transition: background .1s ease; }
.us-ms-opt:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(0,0,0,.05)); }
.us-row:hover td { background: var(--dsw-alias-interactive-bg-hover, rgba(0,0,0,.04)); }
`;

    const fmtInt = (n) => Number(n || 0).toLocaleString('en-US');
    const fmtTokens = (n) => {
      const v = Number(n || 0);
      if (v >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
      if (v >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
      if (v >= 1e3) return `${(v / 1e3).toFixed(1)}k`;
      return String(Math.round(v));
    };
    const fmtDate = (ts) => {
      if (!ts) return '?';
      const d = new Date(ts + 8 * 3600 * 1000);
      return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
    };
    const fmtTime = (ts) => {
      if (!ts) return '?';
      const d = new Date(ts + 8 * 3600 * 1000);
      return `${fmtDate(ts)} ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
    };

    /** 取字典：优先宿主 locale，退回内置。 */
    function makeTr(locale) {
      const bound = locale && typeof locale.bind === 'function' ? locale.bind(NS) : null;
      return (key, vars) => {
        let text = null;
        if (bound) {
          try {
            const candidate = bound(key, vars);
            if (typeof candidate === 'string' && candidate !== key) text = candidate;
          } catch { /* 忽略 */ }
        }
        if (text === null) {
          const lang = (locale && typeof locale.current === 'function' ? locale.current() : 'zh') || 'zh';
          const dict = DICTS[String(lang).startsWith('zh') ? 'zh' : 'en'] || DICTS.zh;
          text = dict[key] ?? key;
        }
        if (vars) for (const [k, v] of Object.entries(vars)) text = text.replaceAll(`{${k}}`, String(v));
        return text;
      };
    }

    // ---- 堆叠柱状图（自绘 SVG）----
    function StackedBarChart({ buckets, segmentKeys, segmentLabels, colors, selectedKey, onSelect, height = 300 }) {
      const [hover, setHover] = useState(null);
      if (!buckets.length) return null;
      const width = Math.max(640, buckets.length * 26);
      const padLeft = 56;
      const padBottom = 42;
      const padTop = 12;
      const plotH = height - padTop - padBottom;
      const maxTotal = Math.max(...buckets.map((b) => b.value), 1);
      // 顶部取整到 1/2/5 × 10^n 的刻度
      const niceMax = (() => {
        const rough = maxTotal * 1.08;
        const pow = 10 ** Math.floor(Math.log10(rough));
        for (const m of [1, 2, 5, 10]) {
          if (rough <= m * pow) return m * pow;
        }
        return 10 * pow;
      })();
      const ticks = 4;
      const barSlot = (width - padLeft - 16) / buckets.length;
      const barW = Math.min(34, Math.max(4, barSlot * 0.62));
      const yOf = (v) => padTop + plotH - (v / niceMax) * plotH;
      const labelEvery = Math.max(1, Math.ceil(buckets.length / Math.floor((width - padLeft - 16) / 64)));
      return h('div', { style: { overflowX: 'auto' } },
        h('svg', {
          viewBox: `0 0 ${width} ${height}`, width, height,
          role: 'img', 'aria-label': 'stacked usage chart',
          style: { display: 'block' },
        },
        // 网格与 Y 轴刻度
        ...Array.from({ length: ticks + 1 }, (_, i) => {
          const v = (niceMax / ticks) * i;
          const y = yOf(v);
          return h('g', { key: `grid-${i}` },
            h('line', {
              x1: padLeft, y1: y, x2: width - 8, y2: y,
              stroke: 'var(--dsw-alias-border-l1, rgba(0,0,0,.05))', strokeDasharray: i === 0 ? '' : '3 4',
            }),
            h('text', {
              x: padLeft - 8, y: y + 4, textAnchor: 'end',
              fontSize: 10, fill: 'var(--dsw-alias-label-secondary, #6b7683)',
            }, fmtTokens(v)),
          );
        }),
        // 柱子
        ...buckets.map((bucket, i) => {
          const x = padLeft + i * barSlot + (barSlot - barW) / 2;
          let acc = 0;
          const rects = bucket.segments.filter((s) => s.value > 0).map((s, j) => {
            const y0 = yOf(acc + s.value);
            const y1 = yOf(acc);
            acc += s.value;
            return h('rect', {
              key: `${bucket.key}-${j}`,
              x, y: y0, width: barW, height: Math.max(0.5, y1 - y0),
              fill: s.color, rx: 1,
              opacity: hover && hover !== bucket.key ? 0.45 : selectedKey && selectedKey !== bucket.key ? 0.55 : 1,
            });
          });
          const dim = bucket.key === selectedKey;
          return h('g', {
            key: bucket.key,
            style: { cursor: 'pointer' },
            onClick: () => onSelect(bucket.key === selectedKey ? null : bucket.key),
            onMouseEnter: () => setHover(bucket.key),
            onMouseLeave: () => setHover(null),
          },
          // 命中区（比柱子略宽，方便点选）
          h('rect', {
            x: padLeft + i * barSlot, y: padTop, width: barSlot, height: plotH,
            fill: 'transparent',
          }),
          ...rects,
          dim ? h('line', {
            x1: x - 2, y1: padTop + plotH, x2: x + barW + 2, y2: padTop + plotH,
            stroke: 'var(--dsw-alias-brand-primary, #247bbf)', strokeWidth: 2,
          }) : null,
          );
        }),
        // X 轴标签
        ...buckets.map((bucket, i) => {
          if (i % labelEvery !== 0 && i !== buckets.length - 1) return null;
          const x = padLeft + i * barSlot + barSlot / 2;
          const label = String(bucket.key).length > 10 ? String(bucket.key).slice(-8) : bucket.key;
          return h('text', {
            key: `label-${bucket.key}`,
            x, y: height - padBottom + 16, textAnchor: 'middle',
            fontSize: 10, fill: 'var(--dsw-alias-label-secondary, #6b7683)',
            transform: buckets.length > 40 ? `rotate(-38 ${x} ${height - padBottom + 16})` : '',
          }, label);
        }),
        // hover 数值（画在图顶部，避免定位计算）
        hover ? (() => {
          const bucket = buckets.find((b) => b.key === hover);
          if (!bucket) return null;
          return h('text', {
            x: width - 12, y: padTop + 10, textAnchor: 'end', fontSize: 11,
            fill: 'var(--dsw-alias-label-primary, #1f2328)',
          }, `${bucket.key} · ${fmtTokens(bucket.value)} (${fmtInt(bucket.requests)} req)`);
        })() : null,
        ),
      );
    }

    // ---- 多选下拉（模型/项目过滤）----
    function MultiSelect({ label, options, selected, onChange, tr }) {
      const [open, setOpen] = useState(false);
      const [query, setQuery] = useState('');
      const ref = useRef(null);
      const triggerRef = useRef(null);
      // 弹层用 fixed + 视口钳定：触发点可能贴屏幕边缘（窄屏/换行后），
      // 纯 CSS 的 left/right 锚定在窄屏必然裁掉一侧，这里按实测矩形夹进视口。
      const [pos, setPos] = useState(null);
      const place = useCallback(() => {
        const el = triggerRef.current;
        if (!el) return;
        const r = el.getBoundingClientRect();
        const vw = (typeof window !== 'undefined' && window.innerWidth) || 1280;
        const vh = (typeof window !== 'undefined' && window.innerHeight) || 800;
        const width = Math.min(320, vw - 16);
        const left = Math.max(8, Math.min(r.left, vw - width - 8));
        const top = Math.max(8, Math.min(r.bottom + 4, vh - 96));
        const maxHeight = Math.max(120, Math.min(400, vh - top - 8));
        setPos({ left, top, width, maxHeight });
      }, []);
      useEffect(() => {
        if (!open) return undefined;
        const onDoc = (e) => {
          if (ref.current && !ref.current.contains(e.target)) setOpen(false);
        };
        document.addEventListener('mousedown', onDoc);
        place();
        const re = () => place();
        window.addEventListener('resize', re);
        window.addEventListener('scroll', re, true);
        return () => {
          document.removeEventListener('mousedown', onDoc);
          window.removeEventListener('resize', re);
          window.removeEventListener('scroll', re, true);
        };
      }, [open, place]);
      const allKeys = useMemo(() => options.map((o) => o.key), [options]);
      const visible = options.filter((o) => !query || o.key.toLowerCase().includes(query.toLowerCase()));
      const currentSet = () => new Set(selected ?? allKeys);
      const summary = selected === null
        ? tr('filter.all')
        : selected.size === 0 ? tr('filter.none')
          : selected.size === options.length ? tr('filter.all')
            : `${selected.size}/${options.length}`;
      const emit = (set) => onChange(set.size === allKeys.length ? null : set);
      const toggle = (key) => {
        const next = currentSet();
        if (next.has(key)) next.delete(key); else next.add(key);
        emit(next);
      };
      const setAll = () => onChange(null);
      const setNone = () => onChange(new Set());
      // 反选：当前选中集合的补集（"全部"视为全选中，反选即清空）
      const invert = () => {
        const now = currentSet();
        const next = new Set(allKeys.filter((k) => !now.has(k)));
        emit(next);
      };
      const btn = {
        padding: '4px 8px', borderRadius: 6, fontSize: 12, cursor: 'pointer',
        border: '1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.1))',
        background: 'var(--dsw-alias-bg-layer-1, #fff)',
        color: 'var(--dsw-alias-label-primary, #1f2328)',
      };
      return h('div', { ref, style: { position: 'relative' } },
        h('button', {
          ref: triggerRef,
          type: 'button',
          className: 'us-btn',
          onClick: () => setOpen((v) => !v),
          style: {
            display: 'inline-flex', alignItems: 'center', gap: 6,
            padding: '5px 10px', borderRadius: 8, cursor: 'pointer',
            border: '1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.1))',
            background: 'var(--dsw-alias-bg-layer-1, #fff)',
            color: 'var(--dsw-alias-label-primary, #1f2328)',
            fontSize: 12,
          },
        },
        h('span', { style: { color: 'var(--dsw-alias-label-secondary, #6b7683)' } }, `${label}: `),
        h('strong', null, summary),
        h('span', { 'aria-hidden': true, style: { fontSize: 10, opacity: 0.7 } }, '▾'),
        ),
        open && pos ? h('div', {
          // fixed + 视口钳定（place() 计算）：任何屏宽都不裁边
          style: {
            position: 'fixed', zIndex: 60, left: pos.left, top: pos.top, width: pos.width,
            maxHeight: pos.maxHeight, display: 'flex', flexDirection: 'column',
            background: 'var(--dsw-alias-bg-overlay, #fff)',
            border: '1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.1))',
            borderRadius: 10,
            boxShadow: '0 8px 24px rgba(0,0,0,.22)',
            padding: 10,
          },
        },
        h('input', {
          value: query, onChange: (e) => setQuery(e.target.value),
          placeholder: tr('filter.search'),
          style: {
            width: '100%', boxSizing: 'border-box', padding: '5px 8px', borderRadius: 6, fontSize: 12,
            border: '1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.1))',
            background: 'var(--dsw-alias-bg-base, #fff)',
            color: 'var(--dsw-alias-label-primary, #1f2328)',
          },
        }),
        // 操作按钮独立一行：三个等宽，任何视口下都完整可见
        h('div', { style: { display: 'flex', gap: 6, margin: '8px 0' } },
          h('button', { type: 'button', className: 'us-btn', onClick: setAll, style: { ...btn, flex: 1 } }, tr('filter.all')),
          h('button', { type: 'button', className: 'us-btn', onClick: invert, style: { ...btn, flex: 1, fontWeight: 600 } }, tr('filter.invert')),
          h('button', { type: 'button', className: 'us-btn', onClick: setNone, style: { ...btn, flex: 1 } }, tr('filter.none')),
        ),
        h('div', { style: { overflowY: 'auto', minHeight: 0 } },
          ...visible.map((o) => {
            const checked = selected === null || selected.has(o.key);
            return h('label', {
              key: o.key,
              className: 'us-ms-opt',
              style: {
                display: 'flex', alignItems: 'center', gap: 8, padding: '4px 6px',
                borderRadius: 6, cursor: 'pointer', fontSize: 12,
                color: 'var(--dsw-alias-label-primary, #1f2328)',
              },
            },
            h('input', {
              type: 'checkbox', checked, onChange: () => toggle(o.key),
              style: { accentColor: 'var(--dsw-alias-brand-primary, #247bbf)' },
            }),
            h('span', {
              style: { flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
              title: o.key,
            }, o.key),
            h('span', {
              style: {
                opacity: 0.6, fontVariantNumeric: 'tabular-nums',
                color: 'var(--dsw-alias-label-secondary, #6b7683)',
              },
            }, fmtTokens(o.total)),
            );
          }),
        ),
        ) : null,
      );
    }

    // 小按钮通用样式（刷新、关闭等）
    const btnStyle = () => ({
      padding: '4px 8px', borderRadius: 6, fontSize: 12, cursor: 'pointer',
      border: '1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.1))',
      background: 'var(--dsw-alias-bg-layer-1, #fff)',
      color: 'var(--dsw-alias-label-primary, #1f2328)',
    });

    // ---- 页面主体 ----
    function UsageStatsPage({ tr }) {
      const [data, setData] = useState(null);
      const [error, setError] = useState(null);
      const [loading, setLoading] = useState(true);
      const [granularity, setGranularity] = useState('month');
      const [groupBy, setGroupBy] = useState('none');
      const [modelFilter, setModelFilter] = useState(null); // null=全部，Set=子集
      const [wsFilter, setWsFilter] = useState(null);
      const [selectedBucket, setSelectedBucket] = useState(null);
      // 日期范围（YYYY-MM-DD，上海时区日期，含两端）；null=该端不过滤。
      const [dateFrom, setDateFrom] = useState(null);
      const [dateTo, setDateTo] = useState(null);
      // 请求序号：连续改日期时丢弃过期响应，避免旧结果覆盖新结果。
      const reqSeq = useRef(0);

      const load = useCallback(async (force, from, to) => {
        const seq = ++reqSeq.current;
        setLoading(true);
        setError(null);
        try {
          const params = new URLSearchParams();
          if (force) params.set('force', '1');
          if (from) params.set('from', from);
          if (to) params.set('to', to);
          const qs = params.toString();
          const url = `/usage-stats/report${qs ? `?${qs}` : ''}`;
          const response = await fetch(url, { method: 'GET', credentials: 'same-origin', cache: 'no-store' });
          const payload = await response.json();
          if (seq !== reqSeq.current) return; // 已有更新的请求发出
          if (!response.ok || payload?.ok === false) {
            throw new Error(payload?.error ?? `HTTP ${response.status}`);
          }
          setData(payload.value ?? payload);
        } catch (e) {
          if (seq !== reqSeq.current) return;
          setError(String(e?.message ?? e));
        } finally {
          if (seq === reqSeq.current) setLoading(false);
        }
      }, []);

      // 日期变化即重查（Host 按区间键控缓存，重复区间秒回）。
      useEffect(() => { void load(false, dateFrom, dateTo); }, [load, dateFrom, dateTo]);

      // 过滤后的模型/项目选项（用于下拉与图例）
      const modelOptions = useMemo(() => (data?.models ?? []).map((m) => ({ key: m.key, total: m.total })), [data]);
      const wsOptions = useMemo(() => (data?.workspaces ?? []).map((w) => ({ key: w.key, total: w.total })), [data]);

      // 过滤判定：cell 同时满足模型与项目筛选才计入
      const cellPasses = useCallback((cell) => {
        if (modelFilter !== null && !modelFilter.has(cell.model)) return false;
        if (wsFilter !== null && !wsFilter.has(cell.workspace)) return false;
        return true;
      }, [modelFilter, wsFilter]);

      // 图表数据：桶内 cells 精确过滤后展开成堆叠段
      const chart = useMemo(() => {
        if (!data) return { buckets: [], segmentKeys: [], segmentLabels: [], colors: [] };
        const rawBuckets = data.buckets[granularity] ?? [];
        if (groupBy === 'none') {
          const out = [];
          for (const b of rawBuckets) {
            let input = 0; let output = 0; let cache = 0; let requests = 0;
            for (const cell of b.cells ?? []) {
              if (!cellPasses(cell)) continue;
              input += cell.input; output += cell.output; cache += cell.cache; requests += cell.requests;
            }
            const total = input + output + cache;
            if (total <= 0) continue;
            out.push({
              key: b.key, value: total, requests, raw: b,
              segments: [
                { label: tr('seg.input'), value: input, color: SEGMENT_COLORS.input },
                { label: tr('seg.output'), value: output, color: SEGMENT_COLORS.output },
                { label: tr('seg.cache'), value: cache, color: SEGMENT_COLORS.cache },
              ],
            });
          }
          return {
            buckets: out,
            segmentKeys: ['input', 'output', 'cache'],
            segmentLabels: [tr('seg.input'), tr('seg.output'), tr('seg.cache')],
            colors: [SEGMENT_COLORS.input, SEGMENT_COLORS.output, SEGMENT_COLORS.cache],
          };
        }
        // 按模型/项目分组：先按过滤后总量排出 Top 段，再逐桶展开；其余归入 (other)
        const dimTotals = new Map();
        for (const b of rawBuckets) {
          for (const cell of b.cells ?? []) {
            if (!cellPasses(cell)) continue;
            const name = groupBy === 'model' ? cell.model : cell.workspace;
            dimTotals.set(name, (dimTotals.get(name) ?? 0) + cell.total);
          }
        }
        const ordered = [...dimTotals.entries()].sort((a, b) => b[1] - a[1]).map(([k]) => k);
        const top = ordered.slice(0, 11);
        const hasOther = ordered.length > top.length;
        const segmentNames = [...top, ...(hasOther ? ['(other)'] : [])];
        const colorOf = (name) => {
          if (name === '(other)') return OTHER_COLOR;
          const i = top.indexOf(name);
          return PALETTE[i % PALETTE.length];
        };
        const out = [];
        for (const b of rawBuckets) {
          const segments = [];
          let otherValue = 0;
          const perSegment = new Map(segmentNames.map((n) => [n, { input: 0, output: 0, cache: 0, requests: 0 }]));
          for (const cell of b.cells ?? []) {
            if (!cellPasses(cell)) continue;
            const name = groupBy === 'model' ? cell.model : cell.workspace;
            const target = top.includes(name) ? name : (hasOther ? '(other)' : null);
            if (target === null) continue;
            const acc = perSegment.get(target);
            acc.input += cell.input; acc.output += cell.output; acc.cache += cell.cache; acc.requests += cell.requests;
          }
          let value = 0; let requests = 0;
          for (const name of segmentNames) {
            const acc = perSegment.get(name);
            const segTotal = acc.input + acc.output + acc.cache;
            if (segTotal <= 0) continue;
            segments.push({ label: name, value: segTotal, color: colorOf(name) });
            value += segTotal; requests += acc.requests;
          }
          if (value <= 0) continue;
          out.push({ key: b.key, value, requests, raw: b, segments });
        }
        return {
          buckets: out,
          segmentKeys: segmentNames,
          segmentLabels: segmentNames.map((n) => (n.length > 28 ? `${n.slice(0, 26)}…` : n)),
          colors: segmentNames.map(colorOf),
        };
      }, [data, granularity, groupBy, cellPasses, tr]);

      // 汇总卡片：对过滤后的 cells 精确求和
      const summary = useMemo(() => {
        if (!data) return null;
        let requests = 0; let input = 0; let output = 0; let cache = 0;
        for (const b of data.buckets[granularity] ?? []) {
          for (const cell of b.cells ?? []) {
            if (!cellPasses(cell)) continue;
            requests += cell.requests;
            input += cell.input; output += cell.output; cache += cell.cache;
          }
        }
        const total = input + output + cache;
        return {
          requests, input, output, cache, total,
          cacheRatio: input + cache > 0 ? cache / (input + cache) : 0,
        };
      }, [data, granularity, cellPasses]);

      // 选中桶的明细：按当前过滤从 cells 精确汇总
      const selectedDetail = useMemo(() => {
        if (!selectedBucket || !data) return null;
        const list = data.buckets[granularity] ?? [];
        const bucket = list.find((b) => b.key === selectedBucket);
        if (!bucket) return null;
        const byModel = new Map();
        const byWs = new Map();
        let input = 0; let output = 0; let cache = 0; let requests = 0;
        for (const cell of bucket.cells ?? []) {
          if (!cellPasses(cell)) continue;
          requests += cell.requests;
          input += cell.input; output += cell.output; cache += cell.cache;
          const addTo = (map, key) => {
            let e = map.get(key);
            if (!e) { e = { key, requests: 0, input: 0, output: 0, cache: 0, total: 0 }; map.set(key, e); }
            e.requests += cell.requests;
            e.input += cell.input; e.output += cell.output; e.cache += cell.cache;
            e.total += cell.total;
          };
          addTo(byModel, cell.model);
          addTo(byWs, cell.workspace);
        }
        return {
          key: bucket.key,
          requests, input, output, cache,
          total: input + output + cache,
          models: [...byModel.values()].sort((a, b) => b.total - a.total),
          workspaces: [...byWs.values()].sort((a, b) => b.total - a.total),
        };
      }, [selectedBucket, data, granularity, cellPasses]);

      const sessions = useMemo(() => (data?.sessions ?? []).slice(0, 30), [data]);

      const cardStyle = {
        padding: '10px 14px', borderRadius: 10,
        border: '1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.1))',
        background: 'var(--dsw-alias-bg-layer-1, #fff)',
        minWidth: 128,
      };
      const cardLabel = { fontSize: 11, color: 'var(--dsw-alias-label-secondary, #6b7683)', marginBottom: 4 };
      const cardValue = { fontSize: 17, fontWeight: 600, color: 'var(--dsw-alias-label-primary, #1f2328)', fontVariantNumeric: 'tabular-nums' };

      return h('div', {
        style: {
          height: '100%', overflow: 'auto', boxSizing: 'border-box',
          padding: '18px 22px 32px',
          background: 'var(--dsw-alias-bg-base, #f6f8fa)',
          color: 'var(--dsw-alias-label-primary, #1f2328)',
        },
      },
      // 组件局部样式（hover 态），随页面卸载自动移除
      h('style', null, PAGE_CSS),
      // 标题行
      h('div', { style: { display: 'flex', alignItems: 'baseline', gap: 12, flexWrap: 'wrap', marginBottom: 14 } },
        h('h1', { style: { fontSize: 20, margin: 0, fontWeight: 700 } }, tr('page.title')),
        // 版本标记：判断浏览器加载的是新版还是旧版 bundle
        h('span', {
          style: {
            fontSize: 10, fontWeight: 700, padding: '2px 6px', borderRadius: 6,
            background: 'var(--dsw-alias-interactive-bg-active, rgba(0,0,0,.08))',
            color: 'var(--dsw-alias-label-secondary, #6b7683)',
          },
          title: 'client bundle version',
        }, 'v4'),
        h('span', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary, #6b7683)' } }, tr('page.subtitle')),
        h('div', { style: { flex: 1 } }),
        data ? h('span', {
          style: { fontSize: 11, color: 'var(--dsw-alias-label-secondary, #6b7683)' },
        }, `${tr('toolbar.updated')} ${fmtTime(data.generatedAt)} · ${tr('toolbar.scanMs')} ${(data.scanMs / 1000).toFixed(1)}s · ${data.fileCount} ${tr('toolbar.files')}`) : null,
        h('button', {
          type: 'button', className: 'us-btn', onClick: () => void load(true, dateFrom, dateTo), disabled: loading,
          style: { ...btnStyle(tr), fontWeight: 600 },
        }, loading ? tr('toolbar.refreshing') : tr('toolbar.refresh')),
      ),
      // 工具栏
      h('div', {
        style: {
          display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap', marginBottom: 14,
          padding: '10px 12px', borderRadius: 10,
          border: '1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.1))',
          background: 'var(--dsw-alias-bg-layer-1, #fff)',
        },
      },
      h('span', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary, #6b7683)' } }, tr('toolbar.granularity')),
      ...['year', 'month', 'day'].map((g) => h('button', {
        key: g, type: 'button',
        className: 'us-btn',
        onClick: () => { setGranularity(g); setSelectedBucket(null); },
        style: {
          padding: '5px 12px', borderRadius: 8, fontSize: 12, cursor: 'pointer',
          border: `1px solid ${granularity === g ? 'var(--dsw-alias-button-ghost-active-border, rgba(0,0,0,.25))' : 'var(--dsw-alias-border-l2, rgba(0,0,0,.1))'}`,
          background: granularity === g ? 'var(--dsw-alias-interactive-bg-active, rgba(0,0,0,.08))' : 'transparent',
          color: 'var(--dsw-alias-label-primary, #1f2328)',
          fontWeight: granularity === g ? 600 : 400,
        },
      }, g === 'year' ? tr('gran.year') : g === 'month' ? tr('gran.month') : tr('gran.day'))),
      h('span', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary, #6b7683)', marginLeft: 8 } }, tr('toolbar.groupBy')),
      h('select', {
        value: groupBy,
        onChange: (e) => { setGroupBy(e.target.value); setSelectedBucket(null); },
        style: {
          padding: '5px 8px', borderRadius: 8, fontSize: 12,
          border: '1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.1))',
          background: 'var(--dsw-alias-bg-base, #fff)',
          color: 'var(--dsw-alias-label-primary, #1f2328)',
        },
      },
      h('option', { value: 'none' }, tr('toolbar.group.none')),
      h('option', { value: 'model' }, tr('toolbar.group.model')),
      h('option', { value: 'workspace' }, tr('toolbar.group.workspace')),
      ),
      h('div', { style: { flex: 1 } }),
      h(MultiSelect, { label: tr('filter.models'), options: modelOptions, selected: modelFilter, onChange: setModelFilter, tr }),
      h(MultiSelect, { label: tr('filter.workspaces'), options: wsOptions, selected: wsFilter, onChange: setWsFilter, tr }),
      // 日期范围（上海时区日期，含两端；起始晚于截止由 Host 自动对调）
      h('span', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary, #6b7683)', marginLeft: 8 } }, tr('toolbar.dateRange')),
      h('input', {
        type: 'date', value: dateFrom ?? '', 'aria-label': tr('toolbar.dateFrom'),
        onChange: (e) => setDateFrom(e.target.value || null),
        style: {
          padding: '4px 6px', borderRadius: 8, fontSize: 12,
          border: `1px solid ${dateFrom ? 'var(--dsw-alias-brand-primary, #247bbf)' : 'var(--dsw-alias-border-l2, rgba(0,0,0,.1))'}`,
          background: 'var(--dsw-alias-bg-base, #fff)',
          color: 'var(--dsw-alias-label-primary, #1f2328)',
        },
      }),
      h('span', { style: { fontSize: 12, opacity: 0.6 } }, '–'),
      h('input', {
        type: 'date', value: dateTo ?? '', 'aria-label': tr('toolbar.dateTo'),
        onChange: (e) => setDateTo(e.target.value || null),
        style: {
          padding: '4px 6px', borderRadius: 8, fontSize: 12,
          border: `1px solid ${dateTo ? 'var(--dsw-alias-brand-primary, #247bbf)' : 'var(--dsw-alias-border-l2, rgba(0,0,0,.1))'}`,
          background: 'var(--dsw-alias-bg-base, #fff)',
          color: 'var(--dsw-alias-label-primary, #1f2328)',
        },
      }),
      (dateFrom || dateTo) ? h('button', {
        type: 'button', className: 'us-btn',
        onClick: () => { setDateFrom(null); setDateTo(null); },
        style: btnStyle(tr),
      }, tr('toolbar.dateClear')) : null,
      ),
      // 汇总卡片
      summary && !loading ? h('div', {
        style: { display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 14 },
      },
      ...[
        [tr('card.requests'), fmtInt(summary.requests)],
        [tr('card.input'), fmtTokens(summary.input)],
        [tr('card.output'), fmtTokens(summary.output)],
        [tr('card.cache'), fmtTokens(summary.cache)],
        [tr('card.total'), fmtTokens(summary.total)],
        [tr('card.cacheRatio'), `${(summary.cacheRatio * 100).toFixed(1)}%`],
        [tr('card.range'), data ? `${fmtDate(data.range.first)} ~ ${fmtDate(data.range.last)}` : '?'],
      ].map(([label, value]) => h('div', { key: label, style: cardStyle },
        h('div', { style: cardLabel }, label),
        h('div', { style: cardValue, title: String(value) }, value),
      )),
      ) : null,
      // 图表
      h('div', {
        style: {
          marginBottom: 14, padding: '12px 14px', borderRadius: 10,
          border: '1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.1))',
          background: 'var(--dsw-alias-bg-layer-1, #fff)',
        },
      },
      // 图例
      h('div', {
        style: { display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 8, fontSize: 11 },
      },
      ...chart.segmentKeys.map((name, i) => h('span', {
        key: name, style: { display: 'inline-flex', alignItems: 'center', gap: 5 },
        title: name,
      },
      h('span', {
        style: {
          width: 10, height: 10, borderRadius: 3, display: 'inline-block',
          background: chart.colors[i],
        },
      }),
      h('span', {
        style: {
          maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
          color: 'var(--dsw-alias-label-secondary, #6b7683)',
        },
      }, chart.segmentLabels[i]),
      )),
      ),
      loading ? h('div', { style: { padding: '48px 0', textAlign: 'center', fontSize: 13, color: 'var(--dsw-alias-label-secondary, #6b7683)' } }, tr('chart.loading'))
        : error ? h('div', { style: { padding: '48px 0', textAlign: 'center', fontSize: 13, color: 'var(--dsw-alias-state-error-primary, #d1242f)' } }, `${tr('chart.error')}: ${error}`)
          : chart.buckets.length === 0 ? h('div', { style: { padding: '48px 0', textAlign: 'center', fontSize: 13, color: 'var(--dsw-alias-label-secondary, #6b7683)' } }, tr('chart.empty'))
            : h(StackedBarChart, {
              buckets: chart.buckets,
              segmentKeys: chart.segmentKeys,
              segmentLabels: chart.segmentLabels,
              colors: chart.colors,
              selectedKey: selectedBucket,
              onSelect: setSelectedBucket,
            }),
      ),
      // 选中桶的明细
      selectedDetail ? h('div', {
        style: {
          marginBottom: 14, padding: '12px 14px', borderRadius: 10,
          border: '1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.1))',
          background: 'var(--dsw-alias-bg-layer-1, #fff)',
        },
      },
      h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 } },
        h('strong', { style: { fontSize: 14 } }, `${tr('detail.title')}: ${selectedDetail.key}`),
        h('div', { style: { flex: 1 } }),
        h('button', { type: 'button', className: 'us-btn', onClick: () => setSelectedBucket(null), style: btnStyle(tr) }, tr('detail.close')),
      ),
      h('div', { style: { fontSize: 12, marginBottom: 8, fontVariantNumeric: 'tabular-nums' } },
        `${tr('detail.total')}: ${fmtInt(selectedDetail.total)} · ${tr('detail.requests')}: ${fmtInt(selectedDetail.requests)} · ${tr('seg.input')}: ${fmtTokens(selectedDetail.input)} · ${tr('seg.output')}: ${fmtTokens(selectedDetail.output)} · ${tr('seg.cache')}: ${fmtTokens(selectedDetail.cache)}`,
      ),
      h('div', { style: { display: 'flex', gap: 24, flexWrap: 'wrap' } },
      ...[['models', selectedDetail.models], ['workspaces', selectedDetail.workspaces]].map(([dim, entries]) => {
        if (!entries || !entries.length) return null;
        const sorted = [...entries].sort((a, b) => b.total - a.total).slice(0, 10);
        return h('div', { key: dim, style: { minWidth: 240 } },
          h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-label-secondary, #6b7683)', marginBottom: 4 } },
            dim === 'models' ? tr('toolbar.group.model') : tr('toolbar.group.workspace')),
          ...sorted.map((e) => h('div', {
            key: e.key,
            style: {
              display: 'flex', gap: 8, fontSize: 12, padding: '2px 0',
              fontVariantNumeric: 'tabular-nums',
            },
          },
          h('span', {
            style: { flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
            title: e.key,
          }, e.key),
          h('span', null, fmtTokens(e.total)),
          h('span', { style: { opacity: 0.6 } }, `${fmtInt(e.requests)} req`),
          )),
        );
      }),
      ),
      ) : null,
      // 会话排行
      h('div', {
        style: {
          padding: '12px 14px', borderRadius: 10,
          border: '1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.1))',
          background: 'var(--dsw-alias-bg-layer-1, #fff)',
        },
      },
      h('strong', { style: { fontSize: 14, display: 'block', marginBottom: 8 } },
        tr('sessions.title', { n: Math.min(30, sessions.length) })),
      sessions.length === 0
        ? h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary, #6b7683)', padding: '16px 0' } }, tr('sessions.empty'))
        : h('div', { style: { overflowX: 'auto' } },
          h('table', {
            style: { width: '100%', borderCollapse: 'collapse', fontSize: 12, fontVariantNumeric: 'tabular-nums' },
          },
          h('thead', null,
            h('tr', { style: { textAlign: 'left', color: 'var(--dsw-alias-label-secondary, #6b7683)' } },
              ...[
                tr('sessions.col.workspace'), tr('sessions.col.range'), tr('sessions.col.requests'),
                tr('sessions.col.input'), tr('sessions.col.output'), tr('sessions.col.cache'), tr('sessions.col.total'),
              ].map((label, i) => h('th', {
                key: i,
                style: { padding: '6px 8px', borderBottom: '1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.1))', fontWeight: 600 },
              }, label)),
            ),
          ),
          h('tbody', null,
            ...sessions.map((s) => h('tr', { key: s.id, className: 'us-row' },
              h('td', {
                style: tdStyle, maxWidth: 260, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
              }, h('span', { title: `${s.workspace}\n${s.id}` }, s.workspace)),
              h('td', { style: tdStyle }, `${fmtDate(s.first)} ~ ${fmtDate(s.last)}`),
              h('td', { style: { ...tdStyle, textAlign: 'right' } }, fmtInt(s.requests)),
              h('td', { style: { ...tdStyle, textAlign: 'right' } }, fmtTokens(s.input)),
              h('td', { style: { ...tdStyle, textAlign: 'right' } }, fmtTokens(s.output)),
              h('td', { style: { ...tdStyle, textAlign: 'right' } }, fmtTokens(s.cache)),
              h('td', { style: { ...tdStyle, textAlign: 'right', fontWeight: 600 } }, fmtTokens(s.total)),
            )),
          ),
          ),
        ),
      h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-label-secondary, #6b7683)', marginTop: 8 } }, tr('note.tokens')),
      ),
      );
    }

    const tdStyle = {
      padding: '5px 8px', borderBottom: '1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.1))',
      color: 'var(--dsw-alias-label-primary, #1f2328)',
    };

    // ---- 侧栏入口图标 ----
    function PanelEntryIcon(props) {
      const size = props.size ?? 18;
      const active = props.active ?? false;
      return h('svg', {
        viewBox: '0 0 36 36', width: size, height: size, 'aria-hidden': true,
        style: { display: 'block' },
      },
      h('rect', { x: 5, y: 20, width: 6, height: 10, rx: 1.4, fill: active ? '#2f6fd0' : '#4f9cf9' }),
      h('rect', { x: 15, y: 12, width: 6, height: 18, rx: 1.4, fill: active ? '#2f6fd0' : '#4f9cf9', opacity: 0.85 }),
      h('rect', { x: 25, y: 6, width: 6, height: 24, rx: 1.4, fill: active ? '#2f6fd0' : '#4f9cf9', opacity: 0.7 }),
      h('path', {
        d: 'M5 16 L14 10 L21 13 L31 4', fill: 'none',
        stroke: '#8ad3a8', strokeWidth: 2.2, strokeLinecap: 'round', strokeLinejoin: 'round',
      }),
      );
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        const locale = ctx.get?.('locale') ?? ctx.locale;
        const slots = ctx.get?.('slots') ?? ctx.slots;
        if (!slots?.inject || !slots?.register) return undefined;

        const disposers = [];
        try {
          if (locale?.register) {
            for (const [lang, dict] of Object.entries(DICTS)) {
              disposers.push(locale.register(NS, lang, dict));
            }
          }
        } catch { /* 字典重复注册时忽略 */ }

        const tr = makeTr(locale);

        // 左侧栏入口
        disposers.push(slots.inject('sidebar.panellist', () => slots.register({
          name: 'sidebar.panellist',
          id: PANEL_ID,
          order: 20,
          label: () => tr('panel'),
          locale: NS,
        }, PanelEntryIcon)));

        // 中央 main 面板（与入口同 id）
        disposers.push(slots.inject('main', () => slots.register({
          name: 'main',
          key: PANEL_ID,
          locale: NS,
        }, (props) => h(UsageStatsPage, { tr: props.t ? makeTrFromHost(props.t) : tr }))));

        function makeTrFromHost(hostT) {
          return (key, vars) => {
            try {
              const text = hostT(key, vars);
              if (typeof text === 'string' && text !== key && !text.startsWith(`${NS}.`)) {
                return vars ? text.replaceAll(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? `{${k}}`)) : text;
              }
            } catch { /* 退回内置字典 */ }
            return tr(key, vars);
          };
        }

        return () => {
          for (const dispose of disposers) {
            try { dispose?.(); } catch { /* 忽略 */ }
          }
        };
      },
    };
  },
});
