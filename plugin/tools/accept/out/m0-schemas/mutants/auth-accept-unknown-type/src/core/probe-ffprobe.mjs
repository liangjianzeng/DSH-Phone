// core 实测探针（ffprobe）：图像/视频 dims 的唯一实现位（kernel opts.probeMedia 注入点）。
// ────────────────────────────────────────────────────────────────────────────
// 为什么存在：2026-12-08 之前生产装配没接 probeMedia（index.mjs 零命中）⇒ 所有 manifest
// 的 width/height/durationS/fps 恒 null + NO_PROBE——"null + 说明"诚实但**欠报**：
// 宿主明明有 ffprobe。本模块把宿主二进制接进 core，persist 闸门②b 与 publish 命名据此拿真值。
//
// 纪律：
//  · ffprobe 缺席/坏字节 ⇒ 如实回 notes（NO_PROBE/PROBE_FAILED:*），**不编数**；
//  · 只读不写对象存储（temp 落临时文件，读完即删）；
//  · fps 从 avg_frame_rate 有理数解析（"24/1"⇒24，"24000/1001"⇒23.98，两位小数）。
'use strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

function parseRate(r) {
  if (r == null || r === '') return null;
  const parts = String(r).split('/');
  const a = Number(parts[0]);
  const b = Number(parts[1] ?? '1');
  if (!Number.isFinite(a) || !Number.isFinite(b) || b === 0) return null;
  return Math.round((a / b) * 100) / 100;
}

/**
 * @param {string} tempDir core home.temp（探针临时文件落这里）
 * @param {{ffprobeBin?:string}} [opts] 测试可注入假二进制路径
 * @returns {(bytes:Buffer, hint?:{kind?:string,mime?:string}) => Promise<{width:number|null,height:number|null,durationS:number|null,fps:number|null,notes:string[]}>}
 */
export function createFfprobeProbe(tempDir, opts = {}) {
  const bin = opts.ffprobeBin || 'ffprobe';
  return async function probeMedia(bytes, hint = {}) {
    let f = null;
    try {
      f = path.join(tempDir, `probe-${crypto.randomBytes(6).toString('hex')}.bin`);
      fs.writeFileSync(f, bytes);
      const r = await new Promise((resolve, reject) => {
        const p = spawn(bin, ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', f], { stdio: ['ignore', 'pipe', 'pipe'] });
        let out = '';
        let err = '';
        p.stdout.on('data', (d) => { out += d; });
        p.stderr.on('data', (d) => { err += d; });
        p.on('error', reject);
        p.on('close', (code) => resolve({ code, out, err }));
      });
      if (r.code !== 0) {
        return { width: null, height: null, durationS: null, fps: null, notes: [`PROBE_FAILED:ffprobe_exit_${r.code}`] };
      }
      const j = JSON.parse(r.out);
      const s = (j.streams || []).find((x) => x && x.codec_type === 'video') || (j.streams || [])[0];
      if (!s) return { width: null, height: null, durationS: null, fps: null, notes: ['PROBE_FAILED:no_stream'] };
      const width = s.width != null ? Number(s.width) : null;
      const height = s.height != null ? Number(s.height) : null;
      const fps = parseRate(s.avg_frame_rate ?? s.average_rate);
      const nb = s.nb_frames != null ? Number(s.nb_frames) : null;
      let durationS = null;
      if (j.format && j.format.duration != null && Number.isFinite(Number(j.format.duration))) {
        durationS = Math.round(Number(j.format.duration) * 1000) / 1000; // 秒（3 位小数 ≈ ms 精度）
      } else if (nb != null && fps != null && fps > 0) {
        durationS = Math.round((nb / fps) * 1000) / 1000;
      }
      const notes = (width == null || height == null) ? ['PROBE_UNAVAILABLE'] : [];
      return { width, height, durationS, fps, notes };
    } catch (e) {
      return { width: null, height: null, durationS: null, fps: null, notes: [`PROBE_FAILED:${e?.code || e?.name || 'ERR'}`] };
    } finally {
      if (f) { try { fs.unlinkSync(f); } catch { /* 临时文件删不掉不拦正路 */ } }
    }
  };
}