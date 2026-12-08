#!/usr/bin/env node
/**
 * pm-deck-9p.mjs —— 把多模态生成插件的**产品设计方案**渲染成 9 屏手机卡片（零依赖、零外链）。
 *
 * 用法：node tools/pm-deck-9p.mjs <out.html>
 * 设计目标：像小红书 9 图那样一屏一个论点，图先说话、文字收尾；PM 与研发能看同一份。
 * 内容以 docs/dsh-multimodal-studio-plan.md 为事实源，改结论请改这里再重跑。
 */
import { writeFileSync } from 'node:fs'

const out = process.argv[2] || 'docs/phone/product-design-9p.html'
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const T = (s) => esc(s).replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/`([^`]+)`/g, '<c>$1</c>')

/* ---------------- 图形：全部内联 SVG / CSS，无外部图片 ---------------- */

const svg = (w, h, body, cls = '') =>
  `<svg class="fig ${cls}" viewBox="0 0 ${w} ${h}" role="img" preserveAspectRatio="xMidYMid meet">${body}</svg>`

// 旅程 + 情绪曲线
const flow = (d) => {
  const n = d.steps.length
  const W = 620, H = 210, padX = 34, topY = 44, baseY = 118, amp = 34
  const x = (i) => padX + (i * (W - padX * 2)) / (n - 1)
  const pts = d.steps.map((s, i) => `${x(i)},${baseY - (s.emo || 0) * amp}`).join(' ')
  const dots = d.steps
    .map(
      (s, i) =>
        `<circle cx="${x(i)}" cy="${baseY - (s.emo || 0) * amp}" r="5.5" class="dot e${s.emo > 0 ? 'p' : s.emo < 0 ? 'n' : 'z'}"/>` +
        `<text x="${x(i)}" y="20" class="st">STEP ${i + 1}</text>` +
        `<text x="${x(i)}" y="${H - 32}" class="lb">${esc(s.t)}</text>` +
        (s.d ? `<text x="${x(i)}" y="${H - 14}" class="sb">${esc(String(s.d).length > 8 ? String(s.d).slice(0, 8) + '…' : s.d)}</text>` : ''),
    )
    .join('')
  return svg(
    W,
    H,
    `<line x1="${padX - 12}" y1="${baseY}" x2="${W - padX + 12}" y2="${baseY}" class="axis"/>` +
      `<polyline points="${pts}" class="curve"/>${dots}`,
    'fig-flow',
  )
}

// 象限图
const quad = (d) => {
  const W = 620, H = 360, m = 54
  const px = (v) => m + (v / 100) * (W - m * 2)
  const py = (v) => H - m - (v / 100) * (H - m * 2)
  const dots = d.items
    .map(
      (p) =>
        `<g class="q ${p.tone || ''}"><circle cx="${px(p.x)}" cy="${py(p.y)}" r="${p.r || 15}"/>` +
        `<text x="${px(p.x)}" y="${py(p.y) + (p.r || 15) + 16}" class="ql">${esc(p.l)}</text></g>`,
    )
    .join('')
  return svg(
    W,
    H,
    `<rect x="${m}" y="${m - 18}" width="${(W - m * 2) / 2}" height="${(H - m * 2) / 2 + 18}" class="ideal"/>` +
      `<line x1="${px(50)}" y1="${m - 18}" x2="${px(50)}" y2="${H - m}" class="axis"/>` +
      `<line x1="${m}" y1="${py(50)}" x2="${W - m}" y2="${py(50)}" class="axis"/>` +
      `<text x="${m}" y="${H - 18}" class="ax">${esc(d.x[0])}</text>` +
      `<text x="${W - m}" y="${H - 18}" class="ax e">${esc(d.x[1])}</text>` +
      `<text x="${m - 8}" y="${m - 26}" class="ax">${esc(d.y[1])}</text>` +
      `<text x="${m - 8}" y="${H - m + 26}" class="ax">${esc(d.y[0])}</text>${dots}`,
    'fig-quad',
  )
}

// 场景散点（气泡＝付费意愿）
const scatter = (d) => {
  const W = 620, H = 330, m = 46
  const px = (v) => m + (v / 100) * (W - m * 2)
  const py = (v) => H - m - (v / 100) * (H - m * 2)
  const bubbles = d.items
    .map(
      (p) =>
        `<g class="bub ${p.tone || ''}"><circle cx="${px(p.x)}" cy="${py(p.y)}" r="${12 + (p.r || 3) * 3.2}"/>` +
        `<text x="${px(p.x)}" y="${py(p.y) - (12 + (p.r || 3) * 3.2) - 8}" class="bl">${esc(p.l)}</text></g>`,
    )
    .join('')
  return svg(
    W,
    H,
    `<line x1="${m}" y1="${H - m}" x2="${W - m}" y2="${H - m}" class="axis"/>` +
      `<line x1="${m}" y1="${m - 14}" x2="${m}" y2="${H - m}" class="axis"/>` +
      `<text x="${W - m}" y="${H - 20}" class="ax e">${esc(d.x[1])}</text>` +
      `<text x="${m - 6}" y="${m - 22}" class="ax">${esc(d.y[1])}</text>${bubbles}`,
    'fig-scatter',
  )
}

// 时间轴（里程碑）
const timeline = (d) =>
  `<div class="tl">${d.items
    .map(
      (it) =>
        `<div class="tl-i ${it.tone || ''}"><div class="tl-m">${esc(it.m)}</div>` +
        `<div class="tl-b"><div class="tl-t">${esc(it.t)}</div><div class="tl-d">${T(it.d)}</div></div></div>`,
    )
    .join('')}</div>`

// 风险热力矩阵
const matrix = (d) => {
  const head = `<div class="mx mh"></div>${d.cols.map((c) => `<div class="mx mh">${esc(c)}</div>`).join('')}`
  const body = d.rows
    .map(
      (r, ri) =>
        `<div class="mx mh">${esc(r)}</div>` +
        d.cols
          .map((_, ci) => {
            const lv = ri + ci
            const items = (d.cells[`${ri}-${ci}`] || []).map(T).join('<i></i>')
            return `<div class="mx lv${lv}">${items ? `<span>${items}</span>` : ''}</div>`
          })
          .join(''),
    )
    .join('')
  return `<div class="mxg" style="grid-template-columns:76px repeat(${d.cols.length},1fr)">${head}${body}</div>`
}

// 成本堆叠条
const stack = (d) =>
  `<div class="stk">${d.segs
    .map(
      (s, i) =>
        `<div class="sg t${i % 5}" style="flex:${s.v}"><span>${esc(s.l)}</span><b>${s.v}%</b></div>`,
    )
    .join('')}</div>` +
  `<div class="stk-lg">${d.segs.map((s, i) => `<i class="t${i % 5}">${esc(s.l)} ${s.v}%</i>`).join('')}</div>`

// 显存 / 配额水位
const gauge = (d) =>
  `<div class="gau">${d.segs
    .map(
      (s) =>
        `<div class="g"><div class="gh"><span>${esc(s.l)}</span><b>${esc(s.note || s.used + '/' + s.total)}</b></div>` +
        `<div class="gbar"><i style="width:${Math.min(100, (s.used / s.total) * 100)}%" class="${s.tone || ''}"></i></div></div>`,
    )
    .join('')}</div>`

// 横向条（RICE）
const bars = (d) =>
  `<div class="barr">${d.items
    .map(
      (b) =>
        `<div class="brw"><div class="brl">${esc(b.l)}</div>` +
        `<div class="brt"><i style="width:${(b.v / d.max) * 100}%" class="${b.tone || ''}"></i></div>` +
        `<div class="brv">${esc(b.note ?? b.v)}</div></div>`,
    )
    .join('')}</div>`

// 手机线框（真机框里画 UI）
const phone = (w) =>
  `<figure class="ph"><div class="frame"><div class="screen">` +
  w.ui
    .map((e) => {
      switch (e.k) {
        case 'status':
          return `<div class="u-st"><span>9:41</span><span class="u-dots"><i></i><i></i><i></i></span></div>`
        case 'nav':
          return `<div class="u-nav"><b>${esc(e.t)}</b>${(e.btns || []).map((b) => `<i>${esc(b)}</i>`).join('')}</div>`
        case 'card':
          return `<div class="u-card"><div class="u-ct">${esc(e.t)}${e.tag ? `<em class="tg ${e.tone || ''}">${esc(e.tag)}</em>` : ''}</div>${
            e.sub ? `<div class="u-cd">${esc(e.sub)}</div>` : ''
          }${(e.rows || []).map((r) => `<div class="u-rw"><span>${esc(r[0])}</span><b>${esc(r[1])}</b></div>`).join('')}</div>`
        case 'grid':
          return `<div class="u-g${e.n === 4 ? ' g4' : ''}">${Array.from({ length: e.n || 6 })
            .map((_, i) => `<i class="${e.sel === i ? 'sel' : ''}">${e.labels && e.labels[i] ? `<s>${esc(e.labels[i])}</s>` : ''}</i>`)
            .join('')}</div>`
        case 'prog':
          return `<div class="u-p"><i style="width:${e.v}%"></i><s>${esc(e.label)}</s></div>`
        case 'btns':
          return `<div class="u-b">${(e.items || [])
            .map((b) => `<i class="${b.tone || ''}">${esc(b.l)}</i>`)
            .join('')}</div>`
        case 'row':
          return `<div class="u-row"><span>${esc(e.l)}</span><b class="${e.tone || ''}">${esc(e.r)}</b></div>`
        case 'chips':
          return `<div class="u-c">${(e.items || []).map((c) => `<i>${esc(c)}</i>`).join('')}</div>`
        case 'lamp':
          return `<div class="u-l"><i class="${e.tone || 'ok'}"></i><span>${esc(e.l)}</span><b>${esc(e.r)}</b></div>`
        case 'tab':
          return `<div class="u-tab">${(e.items || [])
            .map((t, i) => `<i class="${i === (e.active ?? 0) ? 'on' : ''}">${esc(t)}</i>`)
            .join('')}</div>`
        default:
          return ''
      }
    })
    .join('') +
  `</div></div><figcaption><b>${esc(w.title)}</b>${esc(w.caption || '')}</figcaption></figure>`

/* ---------------- 块分发 ---------------- */
const R = {
  stats: (d) =>
    `<div class="stt">${d.items
      .map((s) => `<div class="st-c ${s.tone || ''}"><b>${esc(s.n)}</b><span>${esc(s.l)}</span>${s.sub ? `<i>${T(s.sub)}</i>` : ''}</div>`)
      .join('')}</div>`,
  list: (d) =>
    `<ul class="lst ${d.cols === 2 ? 'c2' : ''}">${d.items
      .map(
        (it) =>
          `<li><b>${T(it.t)}</b>${it.tag ? `<em class="tg ${it.tone || ''}">${esc(it.tag)}</em>` : ''}${
            it.d ? `<p>${T(it.d)}</p>` : ''
          }</li>`,
      )
      .join('')}</ul>`,
  chips: (d) => `<div class="chp ${d.tone || ''}">${d.items.map((c) => `<i>${T(c)}</i>`).join('')}</div>`,
  vs: (d) =>
    `<div class="vs"><div class="v yes"><h5>${esc(d.left.title)}</h5><ul>${d.left.items.map((i) => `<li>${T(i)}</li>`).join('')}</ul></div>` +
    `<div class="v no"><h5>${esc(d.right.title)}</h5><ul>${d.right.items.map((i) => `<li>${T(i)}</li>`).join('')}</ul></div></div>`,
  table: (d) =>
    `<div class="tw"><table><thead><tr>${d.head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${d.rows
      .map(
        (r) =>
          `<tr>${r.map((c, i) => `<td${i === 0 ? ' class="k"' : ''}>${T(String(c))}</td>`).join('')}</tr>`,
      )
      .join('')}</tbody></table></div>`,
  quote: (d) => `<blockquote class="iron"><span>铁律</span><p>${T(d.text)}</p>${d.by ? `<cite>${esc(d.by)}</cite>` : ''}</blockquote>`,
  check: (d) =>
    `<ul class="ck">${d.items.map((i) => `<li><i>✓</i><span>${T(i)}</span></li>`).join('')}</ul>`,
  note: (d) => `<p class="src">${T(d.text)}</p>`,
  svg,
  flow,
  quad,
  scatter,
  timeline,
  matrix,
  stack,
  gauge,
  bars,
  wires: (d) => `<div class="wires">${d.items.map(phone).join('')}</div>`,
}

/* ---------------- 样式：手机优先，暗色跟随系统 ---------------- */
const CSS = `
:root{--bg:#0f1114;--fg:#e9eaec;--mu:#9aa1ab;--cd:#171a1f;--cd2:#1d2127;--ln:#282d34;--ac:#5b8cff;
--ok:#38c172;--wr:#f0a63a;--bd:#ef5a6f;--sb:rgba(255,255,255,.06)}
@media (prefers-color-scheme:light){:root{--bg:#f5f6f8;--fg:#16181c;--mu:#5f6773;--cd:#fff;--cd2:#f0f2f5;
--ln:#e2e5ea;--sb:rgba(0,0,0,.04)}}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--fg);overflow-x:clip;
font:15.5px/1.75 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif}
#bar{position:fixed;top:0;left:0;height:2px;width:0;background:var(--ac);z-index:60;transition:width .12s linear}
.deck{scroll-snap-type:y mandatory;overflow-y:auto;height:100dvh}
.deck.long{scroll-snap-type:none;height:auto}
.pg{position:relative;scroll-snap-align:start;min-height:100dvh;max-width:468px;margin:0 auto;
padding:16px 16px 74px;display:flex;flex-direction:column;border-bottom:1px solid var(--ln)}
.deck.long .pg{min-height:0;padding:20px 16px 26px}
.pg::before{content:'';position:absolute;inset:0;pointer-events:none;opacity:.55;
background:radial-gradient(120% 46% at 12% -4%,var(--ac) 0,transparent 62%);mix-blend-mode:screen}
@media (prefers-color-scheme:light){.pg::before{opacity:.14}}
.pg>*{position:relative;z-index:1}
.ph-h{display:flex;align-items:center;gap:10px;margin:6px 0 2px}
.ph-badge{font:700 13px/1 ui-monospace,Menlo,monospace;letter-spacing:.04em;background:var(--ac);color:#fff;
padding:7px 9px;border-radius:11px;flex:none}
.ph-badge s{opacity:.65;font-weight:500;margin-left:2px;text-decoration:none}
.ph-ic{width:34px;height:34px;flex:none;border-radius:11px;background:var(--sb);display:grid;place-items:center;color:var(--ac)}
.ph-ic svg{width:19px;height:19px}
.ph-tx em{font:600 10.5px/1 ui-monospace,Menlo,monospace;color:var(--mu);letter-spacing:.14em;text-transform:uppercase}
.ph-tx h2{margin:5px 0 0;font-size:20px;line-height:1.3;letter-spacing:-.2px}
.lede{margin:9px 0 14px;color:var(--mu);font-size:14.5px}
.body{flex:1;display:flex;flex-direction:column;gap:15px}
.ph-f{margin-top:16px;padding-top:9px 56px 9px 0;border-top:1px dashed var(--ln);display:flex;justify-content:space-between;
font-size:11px;color:var(--mu)}
/* 统计块 */
.stt{display:grid;grid-template-columns:1fr 1fr;gap:9px}
.st-c{background:var(--cd);border:1px solid var(--ln);border-radius:16px;padding:11px 12px}
.st-c b{display:block;font:700 24px/1.15 ui-monospace,Menlo,monospace;letter-spacing:-.5px;color:var(--ac)}
.st-c span{display:block;font-size:12.5px;color:var(--mu);margin-top:3px}
.st-c i{display:block;font-size:11px;color:var(--mu);font-style:normal;margin-top:4px}
.st-c.ok b{color:var(--ok)}.st-c.wr b{color:var(--wr)}.st-c.bd b{color:var(--bd)}
/* 列表卡 */
.lst{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:8px}
.lst.c2{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.lst li{background:var(--cd);border:1px solid var(--ln);border-left:3px solid var(--ac);border-radius:12px;padding:10px 12px}
.lst.c2 li{padding:9px 10px}
.lst li>b{font-size:14.5px;display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.lst li p{margin:4px 0 0;font-size:13px;color:var(--mu);line-height:1.6}
.tg{font:600 10.5px/1.7 ui-monospace,Menlo,monospace;font-style:normal;padding:1px 6px;border-radius:6px;
background:var(--sb);color:var(--mu)}
.tg.ok{color:var(--ok);background:color-mix(in srgb,var(--ok) 16%,transparent)}
.tg.wr{color:var(--wr);background:color-mix(in srgb,var(--wr) 16%,transparent)}
.tg.bd{color:var(--bd);background:color-mix(in srgb,var(--bd) 16%,transparent)}
/* 筹码 */
.chp{display:flex;flex-wrap:wrap;gap:6px}
.chp i{font-style:normal;font-size:12.5px;padding:5px 10px;border-radius:999px;background:var(--cd);
border:1px solid var(--ln);color:var(--fg)}
.chp.ok i{border-color:color-mix(in srgb,var(--ok) 40%,var(--ln))}
.chp.bd i{border-color:color-mix(in srgb,var(--bd) 40%,var(--ln))}
/* 做/不做 */
.vs{display:grid;grid-template-columns:1fr 1fr;gap:9px}
.v{border-radius:14px;padding:10px 12px;border:1px solid var(--ln);background:var(--cd)}
.v h5{margin:0 0 6px;font-size:13px;letter-spacing:.02em}
.v.yes h5{color:var(--ok)}.v.no h5{color:var(--bd)}
.v ul{margin:0;padding-left:1.1em;font-size:12.8px;color:var(--mu);line-height:1.65}
.v li{margin:4px 0}
/* 表 */
.tw{border:1px solid var(--ln);border-radius:14px;overflow-x:auto;background:var(--cd)}
.tw table{border-collapse:collapse;width:100%;font-size:12.8px}
.tw th,.tw td{padding:8px 9px;border-bottom:1px solid var(--ln);text-align:left;vertical-align:top}
.tw th{background:var(--cd2);font-size:11.5px;color:var(--mu);white-space:nowrap}
.tw td.k{font-weight:700;white-space:nowrap}
.tw tr:last-child td{border-bottom:0}
/* 铁律 / 清单 / 来源 */
.iron{margin:0;padding:12px 14px;border-radius:14px;background:linear-gradient(180deg,var(--cd2),var(--cd));
border:1px solid var(--ln);border-left:4px solid var(--wr)}
.iron>span{font:700 10.5px/1 ui-monospace,Menlo,monospace;color:var(--wr);letter-spacing:.16em}
.iron p{margin:7px 0 0;font-size:14px;line-height:1.7}
.iron cite{display:block;margin-top:6px;font-size:11.5px;color:var(--mu);font-style:normal}
.ck{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:6px}
.ck li{display:flex;gap:8px;font-size:13.2px;align-items:flex-start}
.ck i{color:var(--ok);font-style:normal;font-weight:700;flex:none}
.ck s{text-decoration:none}
.src{margin:0;font-size:11.5px;color:var(--mu);line-height:1.65;padding-left:10px;border-left:2px solid var(--ln)}
b{font-weight:700}c{font-family:ui-monospace,Menlo,monospace;font-size:.87em;background:var(--sb);padding:.08em .3em;border-radius:5px}
/* 图形 */
.fig{width:100%;height:auto;display:block;background:var(--cd);border:1px solid var(--ln);border-radius:14px;padding:6px}
.fig text{font-family:inherit}
.fig .axis{stroke:var(--ln);stroke-width:1}
.fig .curve{fill:none;stroke:var(--ac);stroke-width:2.4;stroke-linecap:round;stroke-linejoin:round}
.fig .dot{fill:var(--cd)}.fig .dot.p{stroke:var(--ok)}.fig .dot.z{stroke:var(--mu)}.fig .dot.n{stroke:var(--bd)}
.fig .dot{stroke-width:2.2}
.fig .st{fill:var(--mu);font-size:8.5px;text-anchor:middle;letter-spacing:.08em}
.fig .lb{fill:var(--fg);font-size:11.5px;font-weight:600;text-anchor:middle}
.fig .sb{fill:var(--mu);font-size:9px;text-anchor:middle;letter-spacing:0}
.fig .ideal{fill:var(--ac);opacity:.10}
.fig .ax{fill:var(--mu);font-size:10.5px;text-anchor:start}
.fig .ax.e{text-anchor:end}
.fig .q circle{fill:var(--sb);stroke:var(--mu);stroke-width:1.4}
.fig .q.hi circle{fill:color-mix(in srgb,var(--ac) 26%,transparent);stroke:var(--ac);stroke-width:2}
.fig .ql{fill:var(--fg);font-size:11px;text-anchor:middle;font-weight:600}
.fig .bub circle{fill:color-mix(in srgb,var(--ac) 20%,transparent);stroke:var(--ac);stroke-width:1.4}
.fig .bub.p1 circle{fill:color-mix(in srgb,var(--ok) 22%,transparent);stroke:var(--ok)}
.fig .bub.p2 circle{fill:var(--sb);stroke:var(--mu)}
.fig .bl{fill:var(--fg);font-size:11px;text-anchor:middle;font-weight:600}
/* 时间轴 */
.tl{display:flex;flex-direction:column;gap:7px;position:relative;padding-left:12px}
.tl::before{content:'';position:absolute;left:3px;top:6px;bottom:6px;width:2px;background:var(--ln)}
.tl-i{position:relative;background:var(--cd);border:1px solid var(--ln);border-radius:12px;padding:9px 11px}
.tl-i::before{content:'';position:absolute;left:-11px;top:14px;width:8px;height:8px;border-radius:50%;
background:var(--ac);box-shadow:0 0 0 3px var(--bg)}
.tl-i.p2::before{background:var(--mu)}.tl-i.wr::before{background:var(--wr)}
.tl-m{font:700 11px/1 ui-monospace,Menlo,monospace;color:var(--ac);letter-spacing:.1em}
.tl-t{font-size:14px;font-weight:700;margin:4px 0 2px}
.tl-d{font-size:12.5px;color:var(--mu);line-height:1.6}
/* 风险矩阵 */
.mxg{display:grid;gap:5px}
.mx{border-radius:10px;min-height:56px;padding:6px 7px;font-size:11.5px;background:var(--cd);border:1px solid var(--ln)}
.mx.mh{background:none;border:0;color:var(--mu);font-size:11px;min-height:0;display:flex;align-items:flex-end;font-weight:600}
.mx.lv0{background:color-mix(in srgb,var(--ok) 14%,var(--cd))}
.mx.lv1{background:color-mix(in srgb,var(--ok) 22%,var(--cd))}
.mx.lv2{background:color-mix(in srgb,var(--wr) 20%,var(--cd))}
.mx.lv3{background:color-mix(in srgb,var(--wr) 32%,var(--cd))}
.mx.lv4{background:color-mix(in srgb,var(--bd) 28%,var(--cd))}
.mx span{display:flex;flex-direction:column;gap:3px}
.mx i{font-style:normal;font-weight:600}
.mx i+i::before{content:''}
/* 成本堆叠 */
.stk{display:flex;height:38px;border-radius:12px;overflow:hidden;border:1px solid var(--ln)}
.stk .sg{display:flex;align-items:center;justify-content:center;gap:4px;min-width:0;color:#fff;
font-size:10.5px;white-space:nowrap;overflow:hidden;padding:0 4px}
.stk .sg b{font-family:ui-monospace,Menlo,monospace;opacity:.85;font-weight:600}
.stk .sg.t0{background:#3b6ef5}.stk .sg.t1{background:#7b5cf0}.stk .sg.t2{background:#0f9d8f}
.stk .sg.t3{background:#d98c2b}.stk .sg.t4{background:#c4506a}
.stk-lg{display:flex;flex-wrap:wrap;gap:9px;margin-top:7px}
.stk-lg i{font-style:normal;font-size:11.5px;color:var(--mu);display:flex;align-items:center;gap:5px}
.stk-lg i::before{content:'';width:9px;height:9px;border-radius:3px;background:var(--mu)}
.stk-lg i.t0::before{background:#3b6ef5}.stk-lg i.t1::before{background:#7b5cf0}.stk-lg i.t2::before{background:#0f9d8f}
.stk-lg i.t3::before{background:#d98c2b}.stk-lg i.t4::before{background:#c4506a}
/* 水位 */
.gau{display:flex;flex-direction:column;gap:9px}
.gh{display:flex;justify-content:space-between;font-size:12.5px;margin-bottom:4px}
.gh b{font-family:ui-monospace,Menlo,monospace;font-size:11.5px;color:var(--mu);font-weight:600}
.gbar{height:9px;border-radius:999px;background:var(--sb);overflow:hidden}
.gbar i{display:block;height:100%;border-radius:999px;background:var(--ac)}
.gbar i.wr{background:var(--wr)}.gbar i.bd{background:var(--bd)}.gbar i.ok{background:var(--ok)}
/* 横条 */
.barr{display:flex;flex-direction:column;gap:7px}
.brw{display:grid;grid-template-columns:1fr 2.1fr 46px;gap:8px;align-items:center}
.brl{font-size:12.8px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.brt{height:10px;border-radius:999px;background:var(--sb);overflow:hidden}
.brt i{display:block;height:100%;border-radius:999px;background:var(--ac)}
.brt i.ok{background:var(--ok)}.brt i.wr{background:var(--wr)}.brt i.p2{background:var(--mu)}
.brv{font:600 11.5px/1 ui-monospace,Menlo,monospace;color:var(--mu);text-align:right}
/* 手机线框 */
.wires{display:flex;gap:10px;overflow-x:auto;padding-bottom:6px;scroll-snap-type:x mandatory}
.ph{margin:0;flex:none;width:158px;scroll-snap-align:start}
.frame{border:2px solid var(--ln);border-radius:22px;padding:4px;background:var(--cd2)}
.screen{background:var(--bg);border-radius:18px;padding:7px;display:flex;flex-direction:column;gap:6px;min-height:288px}
.ph figcaption{font-size:11px;color:var(--mu);margin-top:6px;line-height:1.5}
.ph figcaption b{display:block;font-size:12.5px;color:var(--fg);margin-bottom:2px}
.u-st{display:flex;justify-content:space-between;font:600 8.5px/1 ui-monospace,Menlo,monospace;color:var(--mu)}
.u-dots{display:flex;gap:2px}.u-dots i{width:5px;height:5px;border-radius:50%;background:var(--ln)}
.u-nav{display:flex;justify-content:space-between;align-items:center;font-size:11px;font-weight:700}
.u-nav i{font-style:normal;color:var(--mu);border:1px solid var(--ln);border-radius:6px;padding:0 4px;font-size:9px}
.u-card{background:var(--cd);border:1px solid var(--ln);border-radius:10px;padding:7px}
.u-ct{font-size:10.5px;font-weight:700;display:flex;align-items:center;gap:4px;flex-wrap:wrap}
.u-cd{font-size:9px;color:var(--mu);margin-top:3px;line-height:1.45}
.u-rw{display:flex;justify-content:space-between;font-size:9px;color:var(--mu);margin-top:4px;
border-top:1px dashed var(--ln);padding-top:3px}
.u-rw b{color:var(--fg);font-family:ui-monospace,Menlo,monospace;font-weight:600}
.u-g{display:grid;grid-template-columns:repeat(3,1fr);gap:4px}
.u-g.g4{grid-template-columns:repeat(2,1fr)}
.u-g i{aspect-ratio:1;border-radius:7px;background:var(--sb);border:1px solid var(--ln);position:relative}
.u-g i.sel{border:2px solid var(--ac);background:color-mix(in srgb,var(--ac) 22%,transparent)}
.u-g i s{position:absolute;left:3px;bottom:2px;font-size:7.5px;color:var(--mu);text-decoration:none}
.u-p{position:relative;height:16px;border-radius:8px;background:var(--sb);overflow:hidden}
.u-p i{position:absolute;inset:0 auto 0 0;background:var(--ac);border-radius:8px}
.u-p s{position:absolute;inset:0;display:grid;place-items:center;font-size:8.5px;color:#fff;text-decoration:none}
.u-b{display:flex;gap:4px;flex-wrap:wrap}
.u-b i{font-style:normal;font-size:9px;padding:4px 6px;border-radius:8px;background:var(--cd);
border:1px solid var(--ln);color:var(--fg)}
.u-b i.pri{background:var(--ac);color:#fff;border-color:var(--ac)}
.u-b i.gh{background:none;color:var(--mu)}
.u-row{display:flex;justify-content:space-between;font-size:9.5px;background:var(--cd);border:1px solid var(--ln);
border-radius:8px;padding:5px 6px}
.u-row b{font-family:ui-monospace,Menlo,monospace;font-weight:600}
.u-row b.ok{color:var(--ok)}.u-row b.wr{color:var(--wr)}.u-row b.bd{color:var(--bd)}
.u-c{display:flex;gap:3px;flex-wrap:wrap}
.u-c i{font-style:normal;font-size:8.5px;padding:2px 5px;border-radius:999px;background:var(--sb);color:var(--mu)}
.u-l{display:flex;align-items:center;gap:5px;font-size:9.5px;background:var(--cd);border:1px solid var(--ln);
border-radius:8px;padding:5px 6px}
.u-l i{width:7px;height:7px;border-radius:50%;background:var(--mu);flex:none}
.u-l i.ok{background:var(--ok);box-shadow:0 0 0 2px color-mix(in srgb,var(--ok) 30%,transparent)}
.u-l i.wr{background:var(--wr);box-shadow:0 0 0 2px color-mix(in srgb,var(--wr) 30%,transparent)}
.u-l i.off{background:var(--mu)}
.u-l span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.u-l b{font-family:ui-monospace,Menlo,monospace;font-size:8.5px;color:var(--mu)}
.u-tab{margin-top:auto;display:flex;gap:3px;border-top:1px solid var(--ln);padding-top:5px}
.u-tab i{flex:1;text-align:center;font-style:normal;font-size:8.5px;color:var(--mu);padding:3px 0;border-radius:6px}
.u-tab i.on{background:var(--sb);color:var(--ac);font-weight:700}
/* 导航 */
.dots{position:fixed;bottom:calc(10px + env(safe-area-inset-bottom));left:50%;transform:translateX(-50%);
z-index:55;display:flex;gap:6px;padding:8px 12px;border-radius:999px;border:1px solid var(--ln);
background:color-mix(in srgb,var(--bg) 84%,transparent);backdrop-filter:saturate(1.4) blur(10px);
box-shadow:0 4px 18px rgba(0,0,0,.28)}
.dots button{width:8px;height:8px;padding:0;border-radius:50%;border:0;background:var(--ln);cursor:pointer;
transition:all .18s}
.dots button.on{width:22px;background:var(--ac);border-radius:999px}
.tools{position:fixed;right:12px;bottom:calc(42px + env(safe-area-inset-bottom));z-index:55;display:flex;
flex-direction:column;gap:7px}
.tools button{width:38px;height:34px;border-radius:12px;border:1px solid var(--ln);background:var(--cd);
color:var(--mu);font:600 11px/1 inherit;cursor:pointer;box-shadow:0 2px 10px rgba(0,0,0,.18)}
@media print{#bar,.dots,.tools{display:none}.deck{height:auto;scroll-snap-type:none}
.pg{min-height:0;page-break-after:always;border:0}.pg::before{display:none}}
`

const JS = `
(function(){
  var deck=document.getElementById('deck'),bar=document.getElementById('bar'),
      pgs=[].slice.call(document.querySelectorAll('.pg')),
      dots=[].slice.call(document.querySelectorAll('#dots button')),
      mode=document.getElementById('mode'),topBtn=document.getElementById('top'),cur=0;
  function setCur(i){if(i===cur)return;cur=i;dots.forEach(function(d,k){d.classList.toggle('on',k===i)})}
  dots.forEach(function(d,i){d.onclick=function(){pgs[i].scrollIntoView({behavior:'smooth',block:'start'})}});
  function onScroll(){
    var h=deck.scrollHeight-deck.clientHeight;
    bar.style.width=(h>0?(deck.scrollTop||document.documentElement.scrollTop)/h*100:0)+'%';
    var mid=(deck.scrollTop||document.documentElement.scrollTop)+window.innerHeight*0.45,i=0;
    pgs.forEach(function(p,k){if(p.offsetTop<=mid)i=k});setCur(i);
  }
  deck.addEventListener('scroll',onScroll,{passive:true});addEventListener('scroll',onScroll,{passive:true});onScroll();
  mode.onclick=function(){var l=deck.classList.toggle('long');mode.textContent=l?'分页':'长图';window.scrollTo({top:0})};
  topBtn.onclick=function(){deck.scrollTo({top:0,behavior:'smooth'});window.scrollTo({top:0,behavior:'smooth'})};
})();
`

/* ---------------- 页面骨架 ---------------- */
const ICONS = {
  why: '<path d="M12 3v10M12 17h.01M5 9l7-6 7 6M7 21h10v-6H7z"/>',
  who: '<circle cx="9" cy="8" r="3"/><path d="M3 20a6 6 0 0112 0M17 11a3 3 0 100-6M21 20a5 5 0 00-4-5"/>',
  pos: '<path d="M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z"/>',
  journey: '<path d="M3 17l5-6 4 3 4-6 5 4M3 21h18"/>',
  rice: '<path d="M4 20V9M10 20V4M16 20v-7M22 20H2"/>',
  ui: '<rect x="6" y="3" width="12" height="18" rx="3"/><path d="M10 18h4"/>',
  cost: '<circle cx="12" cy="12" r="8"/><path d="M12 4v8l6 3"/>',
  plan: '<path d="M8 3v4M16 3v4M4 9h16M5 5h14v16H5z"/>',
  cover: '<circle cx="12" cy="12" r="8"/><path d="M10 9l6 3-6 3z"/>',
}

const page = (p, i, all) =>
  `<section class="pg" id="p${i + 1}" style="--ac:${p.accent}">
  <header class="ph-h">
    <div class="ph-badge">${String(i + 1).padStart(2, '0')}<s>/09</s></div>
    <div class="ph-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${ICONS[p.icon]}</svg></div>
    <div class="ph-tx"><em>${esc(p.eyebrow)}</em><h2>${esc(p.title)}</h2></div>
  </header>
  <p class="lede">${T(p.lede)}</p>
  <div class="body">${p.blocks.map((b) => (R[b.type] || (() => ''))(b)).join('\n')}</div>
  <footer class="ph-f"><span>${esc(p.footer || 'DSH 多模态生成 · 产品设计方案 v1.0')}</span><i>${i + 1}/9</i></footer>
</section>`

/* ---------------- 文案与数据：唯一事实源 ---------------- */
const PAGES = []
PAGES.push(
  {
    eyebrow: 'Product proposal · DSH 0.2.3-alpha.2',
    title: '多模态生成：图像 / 音乐 / 视频',
    accent: '#5b8cff',
    icon: 'cover',
    lede:
      '把「生成」做成 **Harness 的一等能力**：由 agent + 工具 + 编排 + 评审回环驱动，而不是再做一个带按钮的 App。用户给意图，系统给**可交付资产**。',
    blocks: [
      { type: 'chips', items: ['Agent 驱动', '端云混合', '**诚实产物**', '资产可追溯', '算力有闸口'] },
      {
        type: 'stats',
        items: [
          { n: '4', l: '个模型可见入口', sub: '`media_generate` / `media_job` / `media_asset` / `media_service`' },
          { n: '1', l: '个新增 Host seam', sub: '`ctx.media`，与 `ctx.web` / `ctx.lsp` 同构' },
          { n: '6', l: '个里程碑 M0→M5', sub: 'M0 只做一个云端图像 provider' },
          { n: '0', l: '个新建独立 App', sub: 'MusicBox / X-Theater 降级为场景包' },
        ],
      },
      {
        type: 'list',
        items: [
          { t: '结论一：不建新 App，只补一个 seam', d: '三仓已经证明「自建前端 + 自带队列」是负债；复用 DSH 客户端槽位与 `jobs` / `actionCards` 才回本得快。', tag: '取舍', tone: 'ok' },
          { t: '结论二：先图像与音乐，视频压后', d: '不是不想做视频，是显存与单次 GPU·秒决定顺序：LTX 峰值 15.8 G 已贴着 16 G 卡的天花板。', tag: '排序', tone: 'wr' },
          { t: '结论三：护城河是账本，不是模型', d: '模型人人能调，能长期用下去靠的是溯源、成本留痕与「假产物为 0」的信任。', tag: '护城河' },
        ],
      },
      { type: 'note', text: '本份所有 DSH 接口结论以本机 `dsh 0.2.3-alpha.2` 实时 inspect + 安装文档为准；工程细节见 `docs/dsh-multimodal-studio-plan.md`（765 行 / 22 节）。' },
    ],
    footer: '产品设计方案 v1.0 · 2026-12-03',
  },
  {
    eyebrow: 'Why now · 问题与机会',
    title: '三个仓，各造了一遍最贵的轮子',
    accent: '#ef5a6f',
    icon: 'why',
    lede:
      '重复的不是业务代码，而是**最贵的三件事**：GPU 编排、完成信号判定、资产台账。三份 ACE-Step 服务代码是**字节级相同**的复制（`ee7f0ee8…`）。',
    blocks: [
      {
        type: 'stats',
        items: [
          { n: '3×', l: '同一份 server.py', tone: 'bd', sub: 'X-Theater / MusicBox / 第三份已分叉' },
          { n: '11d', l: '红灯测试没人管', tone: 'bd', sub: 'X-Theater `V12_nodes_registry_ops`，无 CI' },
          { n: '630', l: 'MB 单仓体积', tone: 'wr', sub: '其中 474 MB 是 APK、433 MB 是 `_probe/`' },
          { n: '0', l: '个统一资产账本', tone: 'bd', sub: '产物落在各自目录，无人知道哪些能用' },
        ],
      },
      {
        type: 'table',
        head: ['仓库', '定位', '生成实现', '体检（实测）'],
        rows: [
          ['MusicBox', '端侧 APP 音乐+MV', '自建队列 + ACE-Step', '404 测试 / 359 通过 / 0 失败'],
          ['X-Theater', '桌面 H5 剧场', 'ComfyUI 直连', '15 测试 / 14 通过 / **1 红**，无 LICENSE'],
          ['TongYi-Lite', '端侧智能体', '薄客户端转发 ComfyUI', '文档私有 404，生成**不在端侧**'],
        ],
      },
      {
        type: 'list',
        items: [
          { t: '根因一：没有资产账本', d: '产物没有 manifest / lineage / truth，复用只能靠翻目录。', tag: '可下沉' },
          { t: '根因二：没有算力闸口', d: '两个仓各自起 ComfyUI，互不知道对方在占显存。', tag: '可下沉' },
          { t: '根因三：完成信号靠猜', d: '轮询目录 + 文件存在性，假成功与卡死混在一起。', tag: '可下沉' },
          { t: '根因四：假产物无人标记', d: '占位图与真出图在库里长得一样，信任被慢慢耗光。', tag: '可下沉' },
        ],
      },
      {
        type: 'list',
        items: [
          { t: '机会：harness 已经把地基铺好', d: '`jobs` / `actionCards` / `storage` / `sessionProjections` / `workflowEngine` 都在线可用，我们只差**一个 seam + 四个工具**。', tag: '实测', tone: 'ok' },
        ],
      },
      { type: 'note', text: '数据来源：`plugin/.research/fact-sheet-legacy-repos.md`（三仓实跑测试输出、目录树、复制件哈希）。' },
    ],
  },
  {
    eyebrow: 'Who · 用户与场景',
    title: '先服务「要出片的人」，不服务「想玩节点的人」',
    accent: '#7b5cf0',
    icon: 'who',
    lede: '三类人有真金白银的诉求；节点编辑器玩家不是目标用户——他们已经有 ComfyUI 了。',
    blocks: [
      {
        type: 'list',
        cols: 2,
        items: [
          { t: 'A 短视频创作者', tag: '周更 5–15 条', d: '要封面、分镜关键帧、BGM。最在乎**一次过**与风格一致，忍不了重来。' },
          { t: 'B 独立音乐人 / MV', tag: '低频高价值', d: '要主题曲 + 一支能发的 MV。最在乎**可版权、可追溯、尺寸保真**。' },
          { t: 'C 品牌 / 运营', tag: '高频批量', d: '一次 20–50 张素材。最在乎批量稳定、命名规范、**合规留痕**。' },
          { t: 'D 技术作者（次要）', tag: '偶发', d: '要演示图与配图。本身不产出收入，但会写教程、提 issue、替项目在社区里说话。' },
        ],
      },
      {
        type: 'scatter',
        x: ['低频', '高频'],
        y: ['低单价', '高单价'],
        items: [
          { x: 82, y: 46, r: 4, l: '封面/海报' },
          { x: 70, y: 72, r: 3, l: '分镜关键帧' },
          { x: 34, y: 86, r: 5, l: 'BGM/主题曲' },
          { x: 22, y: 94, r: 4, l: '成片 MV' },
          { x: 90, y: 30, r: 2, l: '演示配图', tone: 'p2' },
          { x: 46, y: 40, r: 2, l: '口型/字幕', tone: 'p2' },
        ],
      },
      { type: 'chips', tone: 'ok', items: ['**P0** 图像（封面 / 海报 / 关键帧）', '**P0** 音乐（BGM / 主题曲）', '**P1** 视频（成本与显存压着）', '**P2** 口型 / 字幕 / 端侧预筛'] },
      { type: 'note', text: '气泡大小＝**复用价值**：同一产物被再次使用或改版的频次。开源项目不看付费意愿，看留不留下来（访谈口径，未做定量验证）；坐标为团队共识打分，非调研统计值。' },
    ],
  },
  {
    eyebrow: 'Positioning · 定位与边界',
    title: '不做「又一个生成 App」，做有账本的生成能力',
    accent: '#0f9d8f',
    icon: 'pos',
    lede: '我们的位置：**Agent 编排 + 资产可追溯**的右上象限。左下已经拥挤，且不赚钱。',
    blocks: [
      {
        type: 'quad',
        x: ['人肉点按钮', 'Agent 编排'],
        y: ['一次性产物', '有资产账本'],
        items: [
          { x: 76, y: 74, l: '我们', tone: 'hi', r: 20 },
          { x: 30, y: 40, l: 'MusicBox' },
          { x: 22, y: 24, l: 'X-Theater' },
          { x: 14, y: 62, l: 'ComfyUI' },
          { x: 62, y: 20, l: 'Replicate / fal' },
        ],
      },
      {
        type: 'vs',
        left: {
          title: '我们做',
          items: [
            '统一生成入口与参数归一',
            '资产账本（lineage / truth / cost）',
            '评审回环：自评 + 用户 accept/reroll',
            '服务 fleet 与模型资产治理',
            '全局显存与预算仲裁',
            '诚实产物：假的一律打标签',
          ],
        },
        right: {
          title: '我们不做',
          items: [
            '自建前端 App（复用 DSH 客户端槽位）',
            '节点编辑器（ComfyUI 的主场）',
            '训练 UI（Unsloth Studio 的主场）',
            '剪辑器（只导出交付物，不做大而全）',
            '端侧重模型推理（手机只做感知活）',
            '自动删模型、自动释放显存（只建议不动手）',
          ],
        },
      },
      {
        type: 'stats',
        items: [
          { n: 'NSM', l: '每周被 accept 且可交付的资产数', tone: 'ok', sub: '不是「生成了多少次」——那是虚荣指标' },
          { n: '≥60%', l: '首次可交付率（目标）', sub: 'M2 起度量；口径：无需重跑即被 accept' },
          { n: '0', l: '未标注的假产物', tone: 'bd', sub: '硬约束，出现一例即视为回归' },
          { n: 'P95', l: '单条成片 GPU·秒上限', sub: '与配额护栏联动，超 1.2× 自动挂起' },
        ],
      },
      { type: 'note', text: '象限位置由三仓诊断 + DSH 已具备的 `jobs`/`actionCards`/`storage` 能力推出；成本口径待 M0 实测回填。' },
    ],
  },
  {
    eyebrow: 'Core loop · 核心体验',
    title: '从一句话到能发的东西，中间只该有一次摩擦',
    accent: '#38c172',
    icon: 'journey',
    lede: '唯一允许出现的摩擦是**开工前的确认票**——报清 GPU·秒与排队时长，它买回的是信任，不是麻烦。',
    blocks: [
      {
        type: 'flow',
        steps: [
          { t: '说意图', d: '「做支 30s 国风 MV」', emo: 1 },
          { t: '归一参数', d: '场景包补齐尺寸/时长', emo: 1 },
          { t: '确认票', d: '预计 GPU·秒 + 排队时长', emo: -1 },
          { t: '排队生成', d: '显存仲裁 / 进度可见', emo: -2 },
          { t: '系统自评', d: 'VLM 预筛 + 理由回显', emo: 1 },
          { t: '评审卡', d: 'accept / reroll / variation', emo: 2 },
          { t: '入库交付', d: '带溯源的可交付资产', emo: 2 },
        ],
      },
      {
        type: 'list',
        items: [
          { t: '等待必须有交代', d: '排队位置、预计剩余、已花成本三件齐全；只有转圈不给数字，视为体验缺陷。', tag: '红线' },
          { t: '失败必须给下一步', d: '区分「显存不足 / 参数越界 / provider 掉了 / 模型缺失」，每条带可执行动作。', tag: '红线' },
          { t: '重跑不许降级', d: '承诺尺寸＝交付尺寸；想省必须先问，绝不悄悄降分辨率糊弄。', tag: '红线', tone: 'wr' },
        ],
      },
      { type: 'quote', text: '任何 stub / placeholder / 未真跑的产物，必须带显式 `truth` 标签出现在资产库与评审卡上——**宁可少给，不可假给**。', by: '诚实产物纪律 · 工程方案 §3.10' },
      { type: 'check', items: ['中断可恢复：任务落 `jobs`，页面刷新不丢进度', '取消要真取消：provider 侧 `soft` 优先，`hard` 需二次确认', '全程可审计：谁在什么时候花了多少钱，一条流水能查'] },
    ],
  },
  {
    eyebrow: 'Scope · 功能与优先级',
    title: '先跑通一条真链路，再谈十个功能',
    accent: '#d98c2b',
    icon: 'rice',
    lede: 'RICE 打分口径：Reach＝周触达人数档（1–10），Impact＝3 高 / 2 中 / 1 低，Confidence 0.4–0.9，Effort 人日。',
    blocks: [
      {
        type: 'table',
        head: ['能力包', 'R', 'I', 'C', 'E', '分', '级'],
        rows: [
          ['生成入口 `media_generate`', '9', '3', '.9', '5', '**4.86**', 'P0'],
          ['评审卡 accept/reroll', '8', '3', '.8', '4', '**4.80**', 'P0'],
          ['资产账本 `media_asset`', '7', '3', '.8', '6', '**2.80**', 'P0'],
          ['配额护栏 + 确认票', '7', '2', '.9', '3', '**4.20**', 'P0'],
          ['服务 fleet `media_service`', '5', '2', '.7', '6', '1.17', 'P1'],
          ['配方注册表（sha16 锁）', '4', '2', '.6', '5', '0.96', 'P1'],
          ['显存/算力仲裁', '4', '3', '.5', '8', '**0.75**', 'P1'],
          ['场景包（MV / 短视频）', '6', '2', '.6', '7', '1.03', 'P1'],
          ['端侧预筛（ASR/VLM）', '3', '1', '.4', '6', '0.20', 'P2'],
          ['训练闭环 → Unsloth', '2', '2', '.4', '10', '0.16', 'P2'],
        ],
      },
      {
        type: 'bars',
        max: 5,
        items: [
          { l: '生成入口', v: 4.86, note: '4.86' },
          { l: '评审卡', v: 4.8, note: '4.80' },
          { l: '资产账本', v: 2.8, note: '2.80' },
          { l: '配额护栏', v: 4.2, tone: 'ok', note: '4.20' },
          { l: '场景包', v: 1.03, tone: 'wr', note: '1.03' },
          { l: '服务 fleet', v: 1.17, tone: 'wr', note: '1.17' },
          { l: '算力仲裁', v: 0.75, tone: 'wr', note: '0.75' },
          { l: '端侧预筛', v: 0.2, tone: 'p2', note: '0.20' },
        ],
      },
      { type: 'chips', tone: 'bd', items: ['**先验证再动工**：`JobKind` 扩展、客户端槽位实名、`webServer` Range 语义、Manager V3 协商（未验证）'] },
      { type: 'note', text: '分数用于排序不用于承诺工期；P1/P2 里凡依赖未验证项，一律先在 M0 出验证脚本再排期。' },
    ],
  },
  {
    eyebrow: 'UI · 界面方案',
    title: '五个界面，全部寄生在 DSH 客户端里',
    accent: '#3b6ef5',
    icon: 'ui',
    lede: '不新开页面栈：会话内卡片 + 侧栏面板 + 设置分区。左右滑动看五张线框。',
    blocks: [
      {
        type: 'wires',
        items: [
          {
            title: '① 会话内生成卡',
            caption: 'composer.dock：预计 GPU·秒、排队位置、真取消',
            ui: [
              { k: 'status' },
              { k: 'nav', t: '生成 · 封面图', btns: ['详情'] },
              { k: 'card', t: '国风海报 1024×1536', sub: 'provider 本机 · 预计 42s · 已耗 0 GPU·秒', tag: '排队 2/5', rows: [['配方', 'poster-v3'], ['显存', '不占本机']] },
              { k: 'prog', v: 34, label: '生成中 34%' },
              { k: 'btns', items: [{ l: '取消', tone: 'gh' }, { l: '查看参数', tone: 'gh' }] },
              { k: 'tab', items: ['会话', '资产', '服务'] },
            ],
          },
          {
            title: '② 评审卡 actionCard',
            caption: '九宫格 + 自评理由，一次点清',
            ui: [
              { k: 'status' },
              { k: 'nav', t: '挑一张', btns: ['9 张'] },
              { k: 'grid', n: 9, sel: 4, labels: ['✓', '', '', '', '最佳', '', '', '', ''] },
              { k: 'card', t: '系统自评 8.4/10', sub: '构图居中、留白足；文字压到主体（理由可展开）' },
              { k: 'btns', items: [{ l: 'Accept', tone: 'pri' }, { l: 'Reroll' }, { l: '变体' }, { l: '发布', tone: 'gh' }] },
              { k: 'tab', items: ['会话', '资产', '服务'] },
            ],
          },
          {
            title: '③ 资产库',
            caption: '时间线 + 溯源徽标 + 一键交付',
            ui: [
              { k: 'status' },
              { k: 'nav', t: '我的资产', btns: ['筛选'] },
              { k: 'chips', items: ['全部', '图像', '音乐', '视频', '已发布'] },
              { k: 'card', t: 'MV 成片 003.mp4', sub: '1080×1920 · 30.0s · 昨天 21:40', tag: '已验证', rows: [['来源', 'MV 场景包'], ['GPU·秒', '128 s']] },
              { k: 'card', t: '占位封面（未真跑）', sub: 'dry-run 产物，不可交付', tag: 'STUB', tone: 'bd' },
              { k: 'btns', items: [{ l: '交付' }, { l: '溯源' }, { l: '删除', tone: 'gh' }] },
              { k: 'tab', items: ['会话', '资产', '服务'], active: 1 },
            ],
          },
          {
            title: '④ 服务与模型',
            caption: 'fleet 面板：灯 + 启停 + 模型校验',
            ui: [
              { k: 'status' },
              { k: 'nav', t: '服务', btns: ['诊断'] },
              { k: 'lamp', l: 'ComfyUI 本机', r: ':8188', tone: 'ok' },
              { k: 'lamp', l: 'ACE-Step 音乐', r: ':8190', tone: 'wr' },
              { k: 'lamp', l: 'Unsloth Studio', r: '未启动', tone: 'off' },
              { k: 'card', t: '模型清单', sub: 'SDXL 6.9G ✓SHA-256 · LTX 11.2G 校验中', rows: [['配方', '17 个'], ['漂移', '1 个']] },
              { k: 'btns', items: [{ l: '启动' }, { l: '安装模型' }, { l: '只读观测', tone: 'gh' }] },
              { k: 'tab', items: ['会话', '资产', '服务'], active: 2 },
            ],
          },
          {
            title: '⑤ 算力条',
            caption: '谁在占显存、排队中、抢占需审批',
            ui: [
              { k: 'status' },
              { k: 'nav', t: '算力', btns: ['配额'] },
              { k: 'row', l: 'H3-Image 常驻', r: '37/80 G', tone: 'ok' },
              { k: 'row', l: 'LTX-2.5 峰值', r: '15.8/16 G', tone: 'wr' },
              { k: 'row', l: '本机空闲', r: '12%', tone: 'bd' },
              { k: 'card', t: '排队中 · 2 个任务', sub: '视频任务需 16G，等待释放或改走云端' },
              { k: 'btns', items: [{ l: '改走云端', tone: 'pri' }, { l: '继续等' }, { l: '申请抢占', tone: 'gh' }] },
            ],
          },
        ],
      },
      {
        type: 'list',
        cols: 2,
        items: [
          { t: '卡片曝光/点击', d: '`gen_card_view`、`approve`、`reroll`、`cancel`', tag: '埋点' },
          { t: '失败原因分布', d: '按 taxonomy 打点，指导下一轮白名单参数', tag: '埋点' },
          { t: '禁止清单', d: '不自建路由、不塞全屏浮层、不劫持输入框、不塞满工具列表。', tag: '纪律', tone: 'bd' },
          { t: '主题跟随', d: '只用 `--dsw-alias-*` 令牌，亮暗两套都验。', tag: '纪律' },
        ],
      },
    ],
  },
  {
    eyebrow: 'Resource & Trust · 资源用量与信任',
    title: '显存和 GPU·秒，是这个产品的物理边界',
    accent: '#c4506a',
    icon: 'cost',
    lede: '开源项目没有账单，但一样会死于两件事：**把共用的机器搞挂**与**假产物**。所以用量统计与护栏是功能，不是运维细节。',
    blocks: [
      {
        type: 'stack',
        segs: [
          { l: '图像出图', v: 34 },
          { l: '视频抽帧/生成', v: 28 },
          { l: '音乐编曲', v: 18 },
          { l: '评审重跑', v: 12 },
          { l: '模型校验/下载', v: 8 },
        ],
      },
      {
        type: 'gauge',
        segs: [
          { l: 'DGX gx10-85f3 · H3-Image 常驻', used: 37, total: 80, note: '37 / 80 G 本机实测' },
          { l: 'GeekPro · LTX-2.5 峰值', used: 15.8, total: 16.32, note: '15.8 / 16.32 G 另一台主机', tone: 'wr' },
          { l: 'GeekPro · ACE-Step 常驻', used: 7, total: 16.32, note: '约 7 G（推算，未验证）', tone: 'ok' },
        ],
      },
      {
        type: 'list',
        items: [
          { t: '配额护栏：1.2× 自动挂起', d: '单次会话累计 GPU·秒 / 显存峰值·秒超配额 1.2 倍即挂起，需用户显式续期。', tag: '护栏', tone: 'wr' },
          { t: '重跑上限与夜间窗口', d: '单资产 reroll 有次数上限；大批量可排到夜间低竞争窗口。', tag: '护栏' },
          { t: '队列可靠性三件套', d: '幂等键 + 租约心跳 + 配额归还，杜绝孤儿任务与白跑（是配额回退，不是退款）。', tag: '护栏', tone: 'ok' },
          { t: '显存只建议不动手', d: '观测态运行，永不对别人的服务发 `/free` 或 kill。', tag: '纪律' },
        ],
      },
      { type: 'quote', text: '**保真重跑铁律**：计费尺寸与交付尺寸永远一致。要省成本只能显式降级并向用户确认，绝不悄悄降分辨率糊弄。', by: '沿自 MusicBox 线上教训 · 工程方案 §11' },
      { type: 'note', text: 'GPU 时长构成为示例分布，**待 `media_stats` 实测回填**；显存两行分别为 DGX 与 GeekPro 实测，ACE-Step 为推算，已标未验证。本项目无计费主体，只记物理量不记钱。' },
    ],
  },
  {
    eyebrow: 'Roadmap · 里程碑、指标与风险',
    title: 'M0 只证明一件事：一条链路真能跑通',
    accent: '#5b8cff',
    icon: 'plan',
    lede: 'M0 先交三个 spike + 两本账；验收脚本自 M1 起强制，跑不过不进下一个。',
    blocks: [
      {
        type: 'timeline',
        items: [
          { m: 'M0', t: '一条真链路（图像）', d: '三个 spike（JobKind+attachController / worker 出网 / 真 ComfyUI 验收机）+ 两本账（外部任务账本、append-only 审计账本）；spike 不过不写 provider' },
          { m: 'M1', t: '评审回环', d: 'actionCard accept/reroll/variation，自评理由回显，埋点上线', tone: '' },
          { m: 'M2', t: '服务 fleet', d: 'ComfyUI 本机纳管：状态/启停/探测/模型校验（**只建议不删**）' },
          { m: 'M3', t: '音乐 + 场景包', d: 'ACE-Step provider、两阶段配音、MV 场景包（MusicBox 能力下沉）' },
          { m: 'M4', t: '视频 + 算力仲裁', d: 'LTX 类视频、显存互斥组与配额表、抢占需审批' },
          { m: 'M5', t: '训练闭环 + 端侧', tone: 'p2', d: 'LoRA 训练回灌 Unsloth、端侧 ASR/VLM 预筛（手机只做感知活）' },
        ],
      },
      {
        type: 'table',
        head: ['指标', '目标', '口径'],
        rows: [
          ['首次可交付率', '≥60%', '无需重跑即被 accept 的资产占比'],
          ['单条成片 GPU·秒', 'P95 内', '超配额 1.2× 记一次护栏触发'],
          ['假产物数', '0', '未带 truth 标签的占位产物'],
          ['评审平均耗时', '≤25s', '卡片曝光到首次决策'],
          ['取消率', '≤12%', '生成中被用户取消的占比'],
        ],
      },
      {
        type: 'matrix',
        rows: ['高影响', '中影响', '低影响'],
        cols: ['低概率', '中概率', '高概率'],
        cells: {
          '0-2': ['显存互踩导致整机卡死'],
          '0-1': ['ComfyUI 模板漂移', '云端配额 / 涨价'],
          '1-2': ['假产物污染资产库', '客户端槽位实名变更'],
          '1-1': ['`JobKind` 扩展不支持'],
          '2-2': ['埋点口径不可比'],
          '2-1': ['文档与实现漂移'],
        },
      },
      {
        type: 'check',
        items: [
          'M0 DoD：从一句话到库里出现一个**带溯源、带成本、可下载**的真实资产',
          'M0 DoD：断网 / 显存不足 / provider 掉线三种故障都有可读原因与下一步',
          '已拍板 Q1–Q11：中枢在 DSH 插件、首个 provider 云端图像、**永久禁止主动 `/free`**、场景包禁注册工具、资产库落 storageDomain、TongYi-Lite 能力对齐即冻结、provider 自带 worker 出网、同步后端走直取支路、预算触顶三选一确认票、真人素材 72h TTL、publish fail-closed',
        ],
      },
      { type: 'note', text: '里程碑编号以工程方案 §18 为唯一事实源，本屏只表达顺序；评审已发现三处错位，待 §18 回填后重生成。风险矩阵概率为主观评估，随 M0 验证脚本结果重排；指标目标值为团队承诺口径，需在 M1 复盘校准。' },
    ],
  },
)

const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#0f1114" media="(prefers-color-scheme: dark)">
<title>DSH 多模态生成 · 产品设计方案（9 屏）</title>
<style>${CSS}</style>
</head>
<body>
<div id="bar"></div>
<div class="deck" id="deck">
${PAGES.map(page).join('\n')}
</div>
<nav class="dots" id="dots" aria-label="页码">${PAGES
  .map((_, i) => `<button data-i="${i}" aria-label="第 ${i + 1} 页"></button>`)
  .join('')}</nav>
<div class="tools">
  <button id="mode">长图</button>
  <button id="top">↑</button>
</div>
<script>${JS}</script>
</body>
</html>`

writeFileSync(out, html)
console.log(`✓ ${out}  (${PAGES.length} 屏)`)
