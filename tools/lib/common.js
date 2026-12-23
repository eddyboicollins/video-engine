'use strict';
/**
 * common.js — shared helpers for the vidmaker tools (zero dependencies).
 * Paths, project config, ffprobe, labeled frame strips.
 */
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.tif', '.tiff']);
const VIDEO_EXTS = new Set(['.mp4', '.mov', '.m4v', '.mkv', '.webm', '.avi', '.wmv']);
const RATIOS = { '9:16': [1080, 1920], '16:9': [1920, 1080], '1:1': [1080, 1080], '4:5': [1080, 1350], '3:4': [1080, 1440], '4:3': [1440, 1080] };
// drawtext on this ffmpeg build needs the drive colon escaped inside quotes
const FONT = "'C\\:/Windows/Fonts/arialbd.ttf'";

function fail(msg, code = 1) {
  console.error(msg);
  process.exit(code);
}

const isImage = (f) => IMAGE_EXTS.has(path.extname(f).toLowerCase());
const isVideo = (f) => VIDEO_EXTS.has(path.extname(f).toLowerCase());
const even = (v) => Math.max(2, Math.round(v / 2) * 2);
const fmtT = (t) => (t == null || isNaN(t) ? '?' : Number(t).toFixed(2) + 's');
const mmss = (t) => {
  const s = Math.max(0, Number(t) || 0);
  const m = Math.floor(s / 60);
  return `${m}:${(s - m * 60).toFixed(1).padStart(4, '0')}`;
};

function readJson(file, fallback) {
  if (!fs.existsSync(file)) {
    if (fallback !== undefined) return fallback;
    throw new Error('file not found: ' + file);
  }
  const txt = fs.readFileSync(file, 'utf8').replace(/^﻿/, '');
  try { return JSON.parse(txt); } catch (e) { throw new Error(`invalid JSON in ${file}: ${e.message}`); }
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
}

// ---------------------------------------------------------------------------
// project paths + config
// ---------------------------------------------------------------------------
const PROJECT_DEFAULTS = {
  topic: '',
  length: '',
  ratio: '9:16',
  source: 'internet',       // internet | stock+internet | own | ai | mixed | playphrase
  voice: 'af_sarah',
  speed: 1,
  gap: 0.7,
  accent: '255,138,0',      // caption tab color "R,G,B"
  fontSize: null,           // null = 64 for vertical/square, 84 for landscape
  captionMaxChars: 25,
  tail: 0.6,                // seconds of picture held after the last word
  fps: 30,
};

function paths(slug) {
  if (!slug || /[\\/]/.test(slug)) fail('give a project slug (folder name under projects\\), e.g. why-cats-purr');
  const dir = path.join(ROOT, 'projects', slug);
  const assets = path.join(dir, 'assets');
  return {
    slug, dir, assets,
    config: path.join(dir, 'project.json'),
    script: path.join(dir, 'script.txt'),
    research: path.join(dir, 'research.md'),
    media: path.join(assets, 'media'),
    audio: path.join(assets, 'audio'),
    caps: path.join(assets, 'caps'),
    review: path.join(assets, 'review'),
    shotsDir: path.join(assets, 'review', 'shots'),
    voiceover: path.join(assets, 'voiceover_full.mp3'),
    timeline: path.join(assets, 'voiceover_timeline.json'),
    shotlist: path.join(assets, 'shotlist.json'),
    plan: path.join(assets, 'plan.json'),
    segments: path.join(assets, 'segments.json'),
    captions: path.join(assets, 'captions.json'),
    sources: path.join(assets, 'sources.json'),
    final: path.join(assets, 'final.mp4'),
  };
}

function requireProject(slug) {
  const p = paths(slug);
  if (!fs.existsSync(p.assets)) fail(`project not found: projects\\${slug}  (create it: npm run init -- ${slug})`);
  return p;
}

function loadConfig(p) {
  const cfg = { ...PROJECT_DEFAULTS, ...readJson(p.config, {}) };
  if (!RATIOS[cfg.ratio]) fail(`project.json: unknown ratio "${cfg.ratio}" — use ${Object.keys(RATIOS).join(', ')}`);
  if (cfg.fontSize == null) cfg.fontSize = RATIOS[cfg.ratio][0] > RATIOS[cfg.ratio][1] ? 84 : 64;
  return cfg;
}

/** script.txt -> narration lines (one per segment). Blank lines and lines starting with # are ignored. */
function readScript(p) {
  if (!fs.existsSync(p.script)) return [];
  return fs.readFileSync(p.script, 'utf8').replace(/^﻿/, '').split(/\r?\n/)
    .map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))
    // tolerate "1. text" / "1) text" / "| 1 | text" numbering
    .map((l) => l.replace(/^\d{1,2}\s*[.)\]:]\s+/, ''));
}

/** voiceover_timeline.json -> { total, segments:[{n,start,end,duration}], windows:[{n,start,end}] } */
function loadTimeline(p) {
  if (!fs.existsSync(p.timeline)) return null;
  const tl = readJson(p.timeline);
  const segs = tl.segments || [];
  // picture window for segment i: from its first word to the next segment's first word (covers the gap)
  const windows = segs.map((s, i) => ({ n: s.n, start: s.start, end: i + 1 < segs.length ? segs[i + 1].start : tl.total }));
  return { ...tl, windows };
}

// ---------------------------------------------------------------------------
// ffprobe
// ---------------------------------------------------------------------------
function probe(file) {
  const r = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-show_entries', 'format=duration', '-of', 'json', file], { encoding: 'utf8' });
  if (r.error) throw new Error('could not run ffprobe (is ffmpeg installed? npm run check): ' + r.error.message);
  if (r.status !== 0) throw new Error('ffprobe failed on ' + file + ': ' + (r.stderr || '').trim());
  const j = JSON.parse(r.stdout || '{}');
  const s = (j.streams || [])[0] || {};
  return { width: s.width || 0, height: s.height || 0, duration: parseFloat(j.format && j.format.duration) || 0, image: isImage(file) };
}

function hasAudio(file) {
  const r = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=index', '-of', 'csv=p=0', file], { encoding: 'utf8' });
  return r.status === 0 && (r.stdout || '').trim().length > 0;
}

function pngSize(file) {
  const b = Buffer.alloc(24);
  const fd = fs.openSync(file, 'r');
  try { fs.readSync(fd, b, 0, 24, 0); } finally { fs.closeSync(fd); }
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
}

function which(cmd) {
  const r = spawnSync(process.platform === 'win32' ? 'where' : 'which', [cmd], { encoding: 'utf8' });
  return r.status === 0 ? (r.stdout || '').split(/\r?\n/)[0].trim() : '';
}

// ---------------------------------------------------------------------------
// labeled strip: N frames side by side + a 2-line header.
// frames: [{ file, t (seconds; ignored for images), label }]
// fit: 'cover' | 'contain' — frames are framed the way the final video will show them.
// ---------------------------------------------------------------------------
function makeStrip({ frames, out, header = '', sub = '', tileW = 320, tileH = 180, fit = 'contain' }) {
  if (!frames.length) throw new Error('makeStrip: no frames');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vmstrip-'));
  try {
    const args = ['-y', '-hide_banner', '-loglevel', 'error'];
    const parts = [];
    const fsz = Math.max(14, Math.round(tileH / 10));            // per-tile timestamp label
    const rowW = Math.max(frames.length * (tileW + 4), 760);     // single stills get a readable header
    const hsz = Math.max(14, Math.min(26, Math.round(rowW / 56))); // header text
    frames.forEach((f, i) => {
      if (isImage(f.file)) args.push('-i', f.file);
      else args.push('-ss', String(Math.max(0, f.t || 0)), '-i', f.file);
      fs.writeFileSync(path.join(tmp, `l${i}.txt`), f.label || '');
      const frame = fit === 'cover'
        ? `scale=${tileW}:${tileH}:force_original_aspect_ratio=increase,crop=${tileW}:${tileH}`
        : `scale=${tileW}:${tileH}:force_original_aspect_ratio=decrease,pad=${tileW}:${tileH}:(ow-iw)/2:(oh-ih)/2:color=black`;
      parts.push(`[${i}:v]trim=end_frame=1,setsar=1,${frame},drawtext=fontfile=${FONT}:textfile=l${i}.txt:expansion=none:fontsize=${fsz}:fontcolor=white:box=1:boxcolor=black@0.7:boxborderw=6:x=8:y=8,pad=iw+4:ih:0:0:color=0x111111[t${i}]`);
    });
    const n = frames.length;
    parts.push(n > 1 ? `${frames.map((_, i) => `[t${i}]`).join('')}hstack=inputs=${n}[row]` : `[t0]null[row]`);
    const headH = Math.round(hsz * 3.6);
    fs.writeFileSync(path.join(tmp, 'h1.txt'), header);
    fs.writeFileSync(path.join(tmp, 'h2.txt'), sub);
    parts.push(`[row]pad=${rowW}:ih+${headH}:0:${headH}:color=0x111111,drawtext=fontfile=${FONT}:textfile=h1.txt:expansion=none:fontsize=${hsz}:fontcolor=0xFFB347:x=10:y=${Math.round(hsz * 0.4)},drawtext=fontfile=${FONT}:textfile=h2.txt:expansion=none:fontsize=${hsz}:fontcolor=white:x=10:y=${Math.round(hsz * 1.9)}[out]`);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    args.push('-filter_complex', parts.join(';'), '-map', '[out]', '-frames:v', '1', out);
    const r = spawnSync('ffmpeg', args, { encoding: 'utf8', cwd: tmp });
    if (r.error) throw new Error('could not run ffmpeg: ' + r.error.message);
    if (!fs.existsSync(out)) throw new Error('strip failed: ' + (r.stderr || '').trim().split(/\r?\n/).slice(-6).join('\n'));
    return out;
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

/** tile size for strips/thumbnails matching the output aspect */
function tileFor(ratio, small) {
  const [W, H] = RATIOS[ratio] || RATIOS['16:9'];
  const h = W >= H ? (small ? 144 : 216) : (small ? 240 : 320);
  return { tileW: even(h * W / H), tileH: even(h) };
}

/** append/merge an entry into assets/sources.json (keyed by file) */
function recordSource(p, entry) {
  const list = readJson(p.sources, []);
  const i = list.findIndex((e) => e.file === entry.file);
  const rec = { ...(i >= 0 ? list[i] : {}), ...entry, added: new Date().toISOString().slice(0, 19) };
  if (i >= 0) list[i] = rec; else list.push(rec);
  writeJson(p.sources, list);
}

module.exports = {
  ROOT, RATIOS, IMAGE_EXTS, VIDEO_EXTS, FONT, PROJECT_DEFAULTS,
  fail, isImage, isVideo, even, fmtT, mmss, readJson, writeJson,
  paths, requireProject, loadConfig, readScript, loadTimeline,
  probe, hasAudio, pngSize, which, makeStrip, tileFor, recordSource,
};
