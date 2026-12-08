// 附件入资产库（2026-12-08）：用户给的图要当 i2v ref，而 i2v 只认库内 assetId。
// 写对象 + 写 manifest（实测 dims 走 probe，不编数）；已在库 ⇒ 幂等跳过。
// 用法：node tools/ingest-attachment.mjs <附件对象路径> <期望 sha256 hex> [lineageNote]
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createFfprobeProbe } from '../dsh-media-core/src/core/probe-ffprobe.mjs';

const [srcPath, expectSha, lineageNote = 'host-attachment'] = process.argv.slice(2);
if (!srcPath || !expectSha) { console.error('用法: ingest-attachment.mjs <src> <sha256hex> [note]'); process.exit(2); }
const bytes = fs.readFileSync(srcPath);
const sha = crypto.createHash('sha256').update(bytes).digest('hex');
if (sha !== expectSha) { console.error(`sha 不符：算得 ${sha} ≠ 期望 ${expectSha}`); process.exit(3); }
const id = `sha256:${sha}`;
const OBJ = `/home/jianzengliang/.deepseek-harness/media/objects/${sha.slice(0, 2)}/${id}`;
const MAN = `/home/jianzengliang/.dsh/storages/media_assets/manifests/sha256-${sha}.json`;
if (fs.existsSync(MAN)) { console.log(`已在库：${id.slice(7, 19)}… 幂等跳过`); process.exit(0); }
const m = await createFfprobeProbe('/tmp')(bytes, { kind: 'image', mime: 'image/jpeg' });
if (m.width == null || m.height == null) { console.error(`probe 无 dims：${JSON.stringify(m)}`); process.exit(4); }
fs.mkdirSync(path.dirname(OBJ), { recursive: true });
fs.writeFileSync(OBJ, bytes);
const tmpl = JSON.parse(fs.readFileSync('/home/jianzengliang/.dsh/storages/media_assets/manifests/sha256-6b4a1d9740c2b6fcbb09bc6ed3ad565d4a295a6b7ae9849f6c01e73e055db940.json', 'utf8'));
const r = tmpl.record;
r.id = id; r.kind = 'image'; r.mime = 'image/jpeg'; r.bytes = bytes.length;
r.width = m.width; r.height = m.height; r.fps = m.fps; r.durationS = null;
r.reported = { bytes: bytes.length, dims: { w: m.width, h: m.height }, duration: null };
Object.assign(r.lineage, { jobId: `att-ingest-${Date.now()}`, toolCallId: `att-ingest-${Date.now()}`, provider: 'host-attachment', service: 'dsh-attachments', recipe: null, model: null, modelSha: null, seed: null, comfyCommit: 'n/a', graphHash: 'n/a', promptHash: 'n/a' });
r.lineage.parentAssets = [];
r.truth.notes = [];
r.compliance.aiLabel = true;
Object.assign(r.evidence, { host: 'dsh-attachments', externalId: id, wallMs: null });
if (r.usage) for (const k of Object.keys(r.usage)) if (k !== 'source') r.usage[k] = null;
if (r.usage?.source) for (const k of Object.keys(r.usage.source)) r.usage.source[k] = null;
r.delivery = { publishedTo: null, publishedAt: null, aiLabeled: true, licenseCleared: true };
fs.writeFileSync(MAN, JSON.stringify({ version: tmpl.version, record: r }, null, 2) + '\n');
console.log(`入库 ${id.slice(7, 19)}… ${r.width}×${r.height} ${bytes.length}B（${lineageNote}）`);