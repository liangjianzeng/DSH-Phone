// 2026-12-08 回填：旧 manifest 的实测 dims 补真值 + 已发布产物名加 -WxH。
// 只动 record 的实测位/truth.notes/delivery.publishedTo；其他块不碰。
import fs from 'node:fs';
import path from 'node:path';
import { createFfprobeProbe } from '../dsh-media-core/src/core/probe-ffprobe.mjs';

const MANIFESTS = '/home/jianzengliang/.dsh/storages/media_assets/manifests';
const OBJECTS = '/home/jianzengliang/.deepseek-harness/media/objects';
const probe = createFfprobeProbe('/tmp');

for (const f of fs.readdirSync(MANIFESTS).filter((x) => x.endsWith('.json'))) {
  const p = path.join(MANIFESTS, f);
  const j = JSON.parse(fs.readFileSync(p, 'utf8'));
  const r = j.record;
  const id = r.id; // sha256:<hex>
  const objPath = path.join(OBJECTS, id.slice(7, 9), id);
  if (!fs.existsSync(objPath)) { console.log(`${f.slice(7, 19)}… object 不在，跳过`); continue; }
  const bytes = fs.readFileSync(objPath);
  const m = await probe(bytes, { kind: r.kind, mime: r.mime });
  const before = { w: r.width, h: r.height, d: r.durationMs ?? r.durationS, fps: r.fps, notes: r.truth?.notes };
  // 实测位填真值（秒制契约：durationMs 键顺手改名为 durationS）
  if (m.width != null) r.width = m.width;
  if (m.height != null) r.height = m.height;
  if ('durationMs' in r) { r.durationS = m.durationS ?? null; delete r.durationMs; }
  else r.durationS = m.durationS ?? null;
  if (m.fps != null) r.fps = m.fps;
  // NO_PROBE 摘除（探针这次真跑出了值）
  if (Array.isArray(r.truth?.notes) && m.width != null) {
    r.truth.notes = r.truth.notes.filter((n) => n !== 'NO_PROBE');
  }
  // 已发布文件改名加 -WxH
  let renamed = null;
  if (r.delivery?.publishedTo && r.width != null && r.height != null) {
    const oldP = r.delivery.publishedTo;
    if (fs.existsSync(oldP) && !/-\d+x\d+\./.test(path.basename(oldP))) {
      const ext = path.extname(oldP);
      const newP = path.join(path.dirname(oldP), `${path.basename(oldP, ext)}-${r.width}x${r.height}${ext}`);
      fs.renameSync(oldP, newP);
      r.delivery.publishedTo = newP;
      renamed = newP;
    }
  }
  fs.writeFileSync(p, JSON.stringify(j, null, 2) + '\n');
  console.log(`${f.slice(7, 19)}… ${r.kind} ${before.w}×${before.h}/${before.d} ⇒ ${r.width}×${r.height}/${r.durationS}s/${r.fps}fps${renamed ? ` · 改名→ ${path.basename(renamed)}` : ''}`);
}