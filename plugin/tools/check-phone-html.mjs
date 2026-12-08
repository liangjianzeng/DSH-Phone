// 生成后自检：标签是否配对、markdown 残留、目录条数、链接改写是否成功
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const dir = process.argv[2]
let bad = 0
for (const f of readdirSync(dir).filter((n) => n.endsWith('.html'))) {
  const s = readFileSync(join(dir, f), 'utf8')
  const body = s
    .replace(/<script[\s\S]*?<\/script>/g, '')
    .replace(/<style[\s\S]*?<\/style>/g, '')
    // 代码块内的 | 与 ** 是正文内容，不参与 markdown 残留判定
    .replace(/<pre>[\s\S]*?<\/pre>/g, '')
  const open = (t) => (body.match(new RegExp('<' + t + '(?:\\s[^>]*)?>', 'g')) || []).length
  const close = (t) => (body.match(new RegExp('</' + t + '>', 'g')) || []).length
  const tags = ['table','thead','tbody','tr','td','th','ul','ol','li','pre','code','blockquote','div','p','h1','h2','h3','a','span','strong','main','header','nav','footer','button']
  const unbalanced = tags.map((t) => [t, open(t), close(t)]).filter((r) => r[1] !== r[2])
  const checks = [
    [/^\s*\|/m, '表格未转换'],
    [/\*\*[^*]+\*\*/, '粗体残留'],
    [/^```/m, '围栏残留'],
    [/\]\([^)]*\.md\)/, 'md 链接未改写'],
    [/&lt;span/, 'toc span 被转义'],
    /undefined/.test(body) ? [/undefined/, '出现 undefined'] : [/^\u0000$/, '无'],
  ]
  const leftovers = checks.filter(([re]) => re.test(body)).map(([, n]) => n)
  const tocCount = ((s.match(/id="toc"[\s\S]*?<\/nav>/) || [''])[0].match(/<a /g) || []).length
  const status = unbalanced.length || leftovers.length ? '✗' : '✓'
  if (status === '✗') bad++
  console.log(
    `${status} ${f}`,
    '| 不平衡:', unbalanced.length ? JSON.stringify(unbalanced) : '无',
    '| 残留:', leftovers.length ? leftovers.join(',') : '无',
    '| 目录:', tocCount,
    '| 表格:', open('table'),
    '| 代码块:', (s.match(/class="code"/g) || []).length,
  )
}
process.exit(bad ? 1 : 0)
