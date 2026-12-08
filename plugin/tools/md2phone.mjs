#!/usr/bin/env node
/**
 * md2phone.mjs —— 把本项目的设计文档转成**手机阅读**用的自包含 HTML（零依赖、零外部资源）。
 *
 * 用法：node tools/md2phone.mjs <outDir> <file.md> [more.md ...]
 * 产物：<outDir>/<basename>.html，文档间 `.md` 互链自动改写为同目录 `.html`。
 *
 * 为什么不用现成 markdown 库：本仓库文档只用固定子集（标题/表格/围栏/列表/引用/行内码/链接），
 * 零依赖才能像其它插件工具那样在任意主机直接跑（对齐 tools/pack.mjs 的部署习惯）。
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { basename, dirname, extname, join } from 'node:path'

const outDir = process.argv[2]
const files = process.argv.slice(3)
if (!outDir || files.length === 0) {
  console.error('用法: node tools/md2phone.mjs <outDir> <file.md> [...]')
  process.exit(2)
}
mkdirSync(outDir, { recursive: true })

const esc = (s) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** 行内格式：先抠出行内码保护起来，再处理粗体与链接，最后还原 */
function inline(text, rewriteLink) {
  const codes = []
  let s = text.replace(/`([^`]+)`/g, (_, c) => {
    codes.push(c)
    return `\u0000${codes.length - 1}\u0000`
  })
  s = esc(s)
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
  s = s.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (m, label, href) => {
    const [url, title] = href.split(/\s+/)
    const safe = esc(rewriteLink(url))
    return `<a href="${safe}"${title ? ` title="${esc(title.replace(/^"|"$/g, ''))}"` : ''}>${label}</a>`
  })
  s = s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${esc(codes[Number(i)])}</code>`)
  return s
}

/** 竖线分隔，但忽略行内码里的竖线（本仓库表格里有 `/v1/images/generations|edits|variations` 这类） */
function splitRow(line) {
  const cells = []
  let cur = ''
  let inCode = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (ch === '`') inCode = !inCode
    if (ch === '|' && !inCode) {
      cells.push(cur)
      cur = ''
      continue
    }
    cur += ch
  }
  cells.push(cur)
  // markdown 的 |a|b| 会切出首尾两个空串，必须丢掉，否则每张表左边多一条隐形空列，
  // 而且首列样式（class=k）会打到那条幽灵列上
  const t = line.trim()
  if (t.endsWith('|')) cells.pop()
  if (t.startsWith('|')) cells.shift()
  return cells.map((c) => c.trim())
}

const slug = (text, seen) => {
  let base = text
    .replace(/[`*_\[\]()#]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^\w\u4e00-\u9fff.\-]/g, '')
    .toLowerCase()
  if (!base) base = 'sec'
  let id = base
  let n = 2
  while (seen.has(id)) id = `${base}-${n++}`
  seen.add(id)
  return id
}

/** 独占一行的图片 → <figure>；本地图内联成 data URI，产物仍是零外部资源的单文件 */
function figure(alt, src, baseDir) {
  let url = esc(src)
  if (baseDir && !/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(src)) {
    try {
      const mime = {
        '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml',
        '.webp': 'image/webp', '.gif': 'image/gif',
      }[extname(src).toLowerCase()]
      if (mime) url = `data:${mime};base64,${readFileSync(join(baseDir, decodeURIComponent(src))).toString('base64')}`
    } catch {
      console.error(`md2phone: 图片读不到，保留原路径: ${src}`)
    }
  }
  return `<figure class="fig"><img src="${url}" alt="${esc(alt)}" loading="lazy"><figcaption>${esc(alt)}</figcaption></figure>`
}

function convert(md, rewriteLink, baseDir) {
  const lines = md.replace(/\r\n/g, '\n').split('\n')
  const out = []
  const toc = []
  const seen = new Set()
  let title = ''
  let i = 0
  /** 把连续的列表行按缩进建成树：子项必须嵌进父 <li>，不能拍平成兄弟（那是非法 HTML） */
  const buildList = (items) => {
    const roots = []
    const stack = []
    for (const it of items) {
      while (stack.length && stack[stack.length - 1].indent >= it.indent) stack.pop()
      const parent = stack[stack.length - 1]
      if (parent) parent.children.push(it)
      else roots.push(it)
      stack.push(it)
    }
    const render = (list) => {
      if (!list.length) return ''
      const ordered = list[0].ordered
      const tag = ordered ? 'ol' : 'ul'
      return `<${tag}>${list
        .map((it) => `<li>${inline(it.text, rewriteLink)}${render(it.children)}</li>`)
        .join('')}</${tag}>`
    }
    return render(roots)
  }

  while (i < lines.length) {
    const line = lines[i]

    // 围栏代码块
    const fence = line.match(/^ {0,3}(`{3,})(\w*)\s*$/)
    if (fence) {
      const lang = fence[2] || ''
      const closeRe = new RegExp('^ {0,3}' + fence[1] + '\\s*$')
      const buf = []
      i++
      while (i < lines.length && !closeRe.test(lines[i])) buf.push(lines[i++])
      i++ // 跳过收尾围栏
      const pad = Math.min(...buf.filter((l) => l.trim()).map((l) => l.match(/^ */)[0].length).concat([3]))
      const code = buf.map((l) => l.slice(pad))
      out.push(
        `<div class="code"${lang ? ` data-lang="${esc(lang)}"` : ''}><pre><code>${esc(
          code.join('\n'),
        )}</code></pre></div>`,
      )
      continue
    }

    // 标题
    const h = line.match(/^(#{1,4})\s+(.*)$/)
    if (h) {
      const level = h[1].length
      const text = h[2].trim()
      if (level === 1 && !title) {
        title = text.replace(/[*`]/g, '')
        out.push(`<h1 id="top">${inline(text, rewriteLink)}</h1>`)
      } else {
        const id = slug(text, seen)
        out.push(`<h${level} id="${id}">${inline(text, rewriteLink)}</h${level}>`)
        if (level <= 3) toc.push({ level, id, text: text.replace(/[*`]/g, '') })
      }
      i++
      continue
    }

    // 分隔线
    if (/^---+\s*$/.test(line)) {
      out.push('<hr>')
      i++
      continue
    }

    // 引用块
    if (/^>\s?/.test(line)) {
      const buf = []
      while (i < lines.length && /^>\s?/.test(lines[i])) buf.push(lines[i++].replace(/^>\s?/, ''))
      out.push(`<blockquote>${buf.map((b) => `<p>${inline(b, rewriteLink)}</p>`).join('')}</blockquote>`)
      continue
    }

    // 表格
    if (/^\|/.test(line) && i + 1 < lines.length && /^\|[\s:|-]+\|?\s*$/.test(lines[i + 1])) {
      const head = splitRow(line)
      i += 2
      const rows = []
      while (i < lines.length && /^\|/.test(lines[i])) rows.push(splitRow(lines[i++]))
      const wide = head.length >= 4
      out.push(
        `<div class="tbl-wrap${wide ? ' wide' : ''}"><table><thead><tr>` +
          head.map((c) => `<th>${inline(c, rewriteLink)}</th>`).join('') +
          '</tr></thead><tbody>' +
          rows
            .map(
              (r) =>
                '<tr>' +
                head
                  .map((_, idx) => `<td${idx === 0 ? ' class="k"' : ''}>${inline(r[idx] ?? '', rewriteLink)}</td>`)
                  .join('') +
                '</tr>',
            )
            .join('') +
          '</tbody></table></div>',
      )
      continue
    }

    // 列表：整个连续列表块一次吃掉，建成树后渲染（缩进项嵌进父 <li>）
    if (/^(\s*)([-*]|\d+\.)\s+/.test(line)) {
      const items = []
      while (i < lines.length) {
        const m = lines[i].match(/^(\s*)([-*]|\d+\.)\s+(.*)$/)
        if (m) {
          items.push({ indent: m[1].length, ordered: /\d/.test(m[2]), text: m[3], children: [] })
          i++
          continue
        }
        // 遇到块级结构就收口：缩进代码块 / 标题 / 表格 / 引用 / 分隔线都不许被当成列表续行
        if (/^ {0,3}(`{3,}|#{1,4}\s|>|\||-{3,}\s*$)/.test(lines[i])) break
        // 缩进的续行归到上一条目；空行只有在下一行仍是列表时才留在块内
        if (/^\s{2,}\S/.test(lines[i]) && items.length) {
          items[items.length - 1].text += ' ' + lines[i].trim()
          i++
          continue
        }
        if (lines[i].trim() === '' && i + 1 < lines.length && /^(\s*)([-*]|\d+\.)\s+/.test(lines[i + 1])) {
          i++
          continue
        }
        break
      }
      out.push(buildList(items))
      continue
    }

    // 独占一行的图片（alt 即图注）；不处理的话会被下面的链接正则吃成 "!<a>"
    const img = line.match(/^!\[([^\]]*)\]\(([^)\s]+)\)\s*$/)
    if (img) {
      out.push(figure(img[1], img[2], baseDir))
      i++
      continue
    }

    // 空行
    if (line.trim() === '') {
      i++
      continue
    }

    // 段落
    const buf = [line]
    i++
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !/^(#{1,4}\s|```|>|\||\s*[-*]\s|\s*\d+\.\s)/.test(lines[i])
    )
      buf.push(lines[i++])
    out.push(`<p>${inline(buf.join(' '), rewriteLink)}</p>`)
  }
  return { html: out.join('\n'), toc, title: title || '设计文档' }
}

const CSS = `
:root{--bg:#fbfbfa;--fg:#1c1c1e;--muted:#6b7280;--line:#e5e7eb;--card:#fff;--accent:#2f6feb;
--code-bg:#f3f4f6;--mark:#fff3c4;--shadow:0 1px 2px rgba(0,0,0,.06)}
@media (prefers-color-scheme:dark){:root{--bg:#111315;--fg:#e8e8ea;--muted:#9aa0a6;--line:#2a2d31;
--card:#17191c;--accent:#6ea8fe;--code-bg:#1d2024;--mark:#4a3f14;--shadow:none}}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
html,body{margin:0;padding:0;max-width:100%;overflow-x:clip}
body{background:var(--bg);color:var(--fg);
font:16px/1.8 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;
overflow-wrap:break-word}
header.bar{position:sticky;top:0;z-index:30;background:color-mix(in srgb,var(--bg) 88%,transparent);
backdrop-filter:saturate(1.4) blur(10px);border-bottom:1px solid var(--line)}
.bar-in{max-width:760px;margin:0 auto;padding:8px 14px;display:flex;gap:8px;align-items:center}
.bar-in .t{font-size:13px;font-weight:600;color:var(--muted);flex:1;min-width:0;
overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
button{font:inherit;color:inherit;background:var(--card);border:1px solid var(--line);border-radius:999px;
padding:4px 10px;box-shadow:var(--shadow);cursor:pointer;flex:none}
button:active{transform:translateY(1px)}
.bar-in a.btn{flex:none;color:inherit;background:var(--card);border:1px solid var(--line);border-radius:999px;padding:4px 10px;box-shadow:var(--shadow);font-size:14px;text-decoration:none}
#bar{position:fixed;top:0;left:0;height:2px;background:var(--accent);width:0;z-index:40;transition:width .1s linear}
main{max-width:760px;margin:0 auto;padding:14px 12px 92px}
h1,h2,h3,h4,p,li,td,th{overflow-wrap:break-word}
h1{font-size:23px;line-height:1.42;margin:14px 0 4px;letter-spacing:-.2px}
h2{font-size:20px;line-height:1.4;margin:34px 0 10px;padding-top:14px;border-top:2px solid var(--line)}
h3{font-size:17px;margin:24px 0 8px;color:var(--fg)}
h2 .num{color:var(--accent);font-variant-numeric:tabular-nums;margin-right:6px}
p{margin:10px 0}
a{color:var(--accent);text-decoration:none;border-bottom:1px solid color-mix(in srgb,var(--accent) 35%,transparent)}
strong{font-weight:700}
hr{border:0;border-top:1px solid var(--line);margin:26px 0}
blockquote{margin:14px 0;padding:10px 14px;background:var(--card);border-left:3px solid var(--accent);
border-radius:0 10px 10px 0;box-shadow:var(--shadow);color:var(--fg)}
blockquote p{margin:4px 0;font-size:15px}
code{font-family:ui-monospace,SFMono-Regular,"SF Mono",Menlo,Consolas,monospace;font-size:.86em;
background:var(--code-bg);padding:.1em .35em;border-radius:5px}
.code{background:var(--code-bg);border:1px solid var(--line);border-radius:12px;margin:14px 0;position:relative;overflow:hidden}
.code::before{content:attr(data-lang);position:absolute;top:6px;right:10px;font-size:11px;color:var(--muted);
letter-spacing:.06em;text-transform:uppercase}
.code pre{margin:0;padding:12px;overflow-x:auto;-webkit-overflow-scrolling:touch;max-width:100%}
.tbl-wrap>table{min-width:0}
.code code{background:none;padding:0;font-size:13px;line-height:1.65;white-space:pre;display:block}
.tbl-wrap{margin:14px 0;border:1px solid var(--line);border-radius:12px;background:var(--card);
box-shadow:var(--shadow);overflow-x:auto;-webkit-overflow-scrolling:touch}
.tbl-wrap.wide::after{content:'左右滑动看全表 →';display:none;text-align:center;font-size:11px;
color:var(--muted);padding:5px;border-top:1px solid var(--line)}
.tbl-wrap.wide.overflow::after{display:block}
figure.fig{margin:16px 0;padding:10px 10px 8px;background:var(--card);border:1px solid var(--line);
border-radius:12px;box-shadow:var(--shadow)}
.fig img{display:block;width:100%;height:auto;border-radius:6px}
.fig figcaption{margin-top:6px;font-size:13px;line-height:1.5;color:var(--muted);text-align:center}
table{border-collapse:collapse;width:100%;max-width:100%;font-size:14px;table-layout:auto;margin:0}
th,td{padding:8px 10px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top;min-width:0}
th{background:color-mix(in srgb,var(--code-bg) 70%,transparent);font-weight:600;font-size:13px}
td.k{font-weight:600;white-space:nowrap;min-width:5.5em;max-width:11em}
tbody tr:last-child td{border-bottom:0}
ul,ol{padding-left:1.35em;margin:10px 0}
li{margin:5px 0}
li>ul,li>ol{margin:5px 0}
#toc{position:fixed;inset:0;z-index:50;display:none}
#toc.open{display:block}
#toc .mask{position:absolute;inset:0;background:rgba(0,0,0,.42)}
#toc .panel{position:absolute;left:0;top:0;bottom:0;width:min(86vw,330px);background:var(--bg);
border-right:1px solid var(--line);overflow-y:auto;padding:14px 0 40px;-webkit-overflow-scrolling:touch}
#toc a{display:block;padding:7px 16px;border:0;color:var(--fg);font-size:14px;line-height:1.45}
#toc a.l3{padding-left:30px;font-size:13px;color:var(--muted)}
#toc .hd{padding:4px 16px 10px;font-size:12px;color:var(--muted);letter-spacing:.08em}
#toc a .n{color:var(--accent);font-variant-numeric:tabular-nums;font-weight:600;margin-right:4px}
#toc a.l2{font-weight:600}
#top-btn{position:fixed;right:14px;bottom:18px;z-index:35;opacity:0;pointer-events:none;transition:opacity .2s;
border-radius:50%;width:40px;height:40px;padding:0;line-height:40px;text-align:center}
#top-btn.show{opacity:.92;pointer-events:auto}
footer{max-width:760px;margin:0 auto;padding:0 14px 40px;color:var(--muted);font-size:12px}
@media print{header.bar,#toc,#top-btn,#bar{display:none!important}body{background:#fff;color:#000}
main{max-width:none;padding:0}.tbl-wrap{overflow:visible}.tbl-wrap.wide::after{display:none}}
`

const JS = `
(function(){
  var t=document.getElementById('toc'),btn=document.getElementById('toc-btn'),
      bar=document.getElementById('bar'),top=document.getElementById('top-btn');
  btn.onclick=function(){t.classList.toggle('open')};
  t.querySelector('.mask').onclick=function(){t.classList.remove('open')};
  t.addEventListener('click',function(e){if(e.target.tagName==='A')t.classList.remove('open')});
  var sizes=[15,16,17.5,19],k='dsh-md-font',cur=parseInt(localStorage.getItem(k)||'1',10);
  if(isNaN(cur)||cur<0||cur>3)cur=1;
  var fb=document.getElementById('font-btn');
  function apply(){document.body.style.fontSize=sizes[cur]+'px';fb.textContent='A'+(cur===1?'':(cur<1?'−':'+'))}
  fb.onclick=function(){cur=(cur+1)%sizes.length;localStorage.setItem(k,cur);apply()};
  apply();
  function onScroll(){
    var h=document.documentElement,max=h.scrollHeight-h.clientHeight;
    bar.style.width=(max>0?(h.scrollTop/max*100):0)+'%';
    top.classList.toggle('show',h.scrollTop>600);
  }
  addEventListener('scroll',onScroll,{passive:true});onScroll();
  top.onclick=function(){scrollTo({top:0,behavior:'smooth'})};
  // 只有真横向溢出的表才显示“横滑”提示，别拿假提示骗用户
  requestAnimationFrame(function(){
    [].slice.call(document.querySelectorAll('.tbl-wrap')).forEach(function(w){
      if(w.scrollWidth>w.clientWidth+2)w.classList.add('overflow');
    });
  });
})();
`

function page({ title, toc, html, rel }) {
  const tocHtml = toc
    .map((t) => {
      // 先转义再包数字，否则 <span> 会被转义成正文里的尖括号
      const text = esc(t.text).replace(/^(\d+(?:\.\d+)*)[\s.、]/, '<span class="n">$1</span>')
      return `<a class="l${t.level}" href="#${t.id}">${text}</a>`
    })
    .join('\n')
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#111315" media="(prefers-color-scheme: dark)">
<meta name="theme-color" content="#fbfbfa" media="(prefers-color-scheme: light)">
<title>${esc(title)}</title>
<style>${CSS}</style>
</head>
<body>
<div id="bar"></div>
<header class="bar"><div class="bar-in">
<button id="toc-btn" aria-label="目录">☰ 目录</button>
<div class="t">${esc(title)}</div>
${rel ? `<a class="btn" href="${rel}" aria-label="返回文档集">清单</a>` : ''}
<button id="font-btn" aria-label="字号">A</button>
</div></header>
<nav id="toc"><div class="mask"></div><div class="panel">
<div class="hd">目录 · ${toc.length} 节</div>
${tocHtml}
</div></nav>
<main>
${html}
</main>
<footer>本文由 <code>tools/md2phone.mjs</code> 从同名 Markdown 生成；正文以 Markdown 为准，改文档后重跑一次即可。</footer>
<button id="top-btn" aria-label="回到顶部">↑</button>
<script>${JS}</script>
</body>
</html>`
}

const names = files.map((f) => `${basename(f).replace(/\.md$/, '')}.html`)
const set = new Set(names)
mkdirSync(outDir, { recursive: true })

// 第一遍：转换全部文档
const built = files.map((f) => {
  const md = readFileSync(f, 'utf8')
  const base = basename(f).replace(/\.md$/, '') + '.html'
  const { html, toc, title } = convert(md, (url) => {
    const clean = url.split('#')[0]
    if (/\.md$/i.test(clean)) {
      const cand = basename(clean).replace(/\.md$/, '.html')
      if (set.has(cand)) { const hash = url.indexOf('#'); return hash < 0 ? cand : cand + url.slice(hash) }
    }
    return url
  }, dirname(f))
  return { base, html, toc, title }
})

// 第二遍：写文件；多于一个文档时加一个顶层清单
const indexName = 'index.html'
if (built.length > 1) {
  const list = built
    .map(
      (b) =>
        `<h2><a href="${b.base}">${esc(b.title)}</a></h2><p class="sub">${esc(
          (b.toc[0] ? `${b.toc.length} 节 · 首节 ${b.toc[0].text}` : ''),
        )}</p>`,
    )
    .join('\n')
  writeFileSync(
    join(outDir, indexName),
    page({
      title: '多模态生成插件 · 文档',
      toc: [],
      html: `<h1>DSH 多模态生成插件 · 文档集</h1>
<p>点标题进入。<strong>正文以 Markdown 为准</strong>，这份只是手机阅读壳。</p>
${list}`,
      rel: '',
    }),
  )
}

for (const b of built) {
  writeFileSync(join(outDir, b.base), page({ ...b, rel: built.length > 1 ? indexName : '' }))
  console.log(`✓ ${join(outDir, b.base)}  (${b.toc.length} 节)`)
}
if (built.length > 1) console.log(`✓ ${join(outDir, indexName)}`)

/* ---------------- 单文件版：三份文档合成一个 HTML，手机上只需传一个文件 ---------------- */

const LABELS = {
  'dsh-multimodal-studio-plan': '方案',
  'fact-sheet-legacy-repos': '三仓调研',
  'fact-sheet-comfyui-unsloth': '接口清单',
}
const EXTRA_CSS = `
main{padding-bottom:88px}
#tabs{position:fixed;left:0;right:0;bottom:0;z-index:36;display:flex;gap:6px;padding:8px 10px
calc(8px + env(safe-area-inset-bottom));background:color-mix(in srgb,var(--bg) 92%,transparent);
backdrop-filter:saturate(1.4) blur(10px);border-top:1px solid var(--line)}
#tabs button{flex:1;font-size:13px;padding:9px 6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#tabs button.on{background:var(--accent);color:#fff;border-color:var(--accent)}
#toc .grp{padding:14px 16px 4px;font-size:12px;color:var(--muted);letter-spacing:.06em;font-weight:700}
section.doc[hidden]{display:none}
@media print{#tabs{display:none}section.doc{display:block!important}}
`
const EXTRA_JS = `
(function(){
  var docs=[].slice.call(document.querySelectorAll('section.doc')),
      tabs=[].slice.call(document.querySelectorAll('#tabs button')),
      titles=[].slice.call(document.querySelectorAll('#toc [data-doc]'));
  function show(n){
    docs.forEach(function(d,i){d.hidden=i!==n});
    tabs.forEach(function(t,i){t.classList.toggle('on',i===n)});
    titles.forEach(function(e){e.style.display=String(e.dataset.doc)===String(n)?'':'none'});
    document.querySelector('.bar-in .t').textContent=tabs[n].textContent;
    scrollTo({top:0,behavior:'smooth'});
  }
  tabs.forEach(function(t,i){t.onclick=function(){show(i)}});
  document.addEventListener('click',function(e){
    var a=e.target.closest&&e.target.closest('a.doclink');
    if(a){e.preventDefault();show(+a.dataset.goto);document.getElementById('toc').classList.remove('open')}
  });
  show(0);
})();
`

if (built.length > 1 && !process.argv.includes('--no-single')) {
  const byBase = new Map(built.map((b, i) => [b.base, i]))
  const sections = []
  const tocParts = []
  built.forEach((b, idx) => {
    const label = LABELS[basename(b.base, '.html')] || b.title.slice(0, 6)
    let h = b.html
      .replace(/ id="([^"]+)"/g, (_, id) => ` id="d${idx}-${id}"`)
      .replace(/ href="#([^"]+)"/g, (_, id) => ` href="#d${idx}-${id}"`)
      // 跨文档链接在单文件版里改成"切到那一节"
      .replace(/ href="([^"#]+\.html)"/g, (m, href) =>
        byBase.has(href) ? ` class="doclink" data-goto="${byBase.get(href)}" href="#d${byBase.get(href)}-top"` : m,
      )
    sections.push(`<section class="doc" data-doc="${idx}"${idx ? ' hidden' : ''}>\n${h}\n</section>`)
    tocParts.push(`<div class="grp" data-doc="${idx}">${esc(label)} · ${b.toc.length} 节</div>`)
    for (const t of b.toc) {
      const text = esc(t.text).replace(/^(\d+(?:\.\d+)*)[\s.、]/, '<span class="n">$1</span>')
      tocParts.push(`<a class="g l${t.level}" data-doc="${idx}" href="#d${idx}-${t.id}">${text}</a>`)
    }
  })
  const single = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#111315" media="(prefers-color-scheme: dark)">
<meta name="theme-color" content="#fbfbfa" media="(prefers-color-scheme: light)">
<title>DSH 多模态生成插件 · 方案与事实清单</title>
<style>${CSS}${EXTRA_CSS}</style>
</head>
<body>
<div id="bar"></div>
<header class="bar"><div class="bar-in">
<button id="toc-btn" aria-label="目录">☰ 目录</button>
<div class="t">方案</div>
<button id="font-btn" aria-label="字号">A</button>
</div></header>
<nav id="toc"><div class="mask"></div><div class="panel">
<div class="hd">目录 · ${built.reduce((n, b) => n + b.toc.length, 0)} 节 / ${built.length} 份文档</div>
${tocParts.join('\n')}
</div></nav>
${sections.join('\n')}
<footer>由 <code>tools/md2phone.mjs</code> 合并生成；正文以 Markdown 为准，改文档后重跑一次即可。</footer>
<div id="tabs">${built
    .map(
      (b, i) =>
        `<button${i === 0 ? ' class="on"' : ''} aria-label="切到 ${esc(b.title)}">${esc(
          LABELS[basename(b.base, '.html')] || b.title.slice(0, 6),
        )}</button>`,
    )
    .join('')}</div>
<button id="top-btn" aria-label="回到顶部">↑</button>
<script>${JS}${EXTRA_JS}</script>
</body>
</html>`
  writeFileSync(join(outDir, 'all.html'), single)
  console.log(`✓ ${join(outDir, 'all.html')}  (单文件版，${built.length} 份合并)`)
}
