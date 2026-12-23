'use strict';
/**
 * assemble.js — render the final video from a declarative plan.json.
 *
 * You never hand-write a filter graph. This module:
 *   - accepts video clips AND still images (png/jpg/jpeg/webp/bmp/tif) as segment clips.
 *     Images need an explicit "duration" (they have none) and are animated by default with a
 *     smooth, eased, supersampled Ken Burns move: "zoom" (default 0.08, 0 = static),
 *     "motion" (auto|in|out|left|right|up|down|sweep|none), "focus" ([x,y] 0..1).
 *   - trims each clip segment (start/duration)
 *   - normalizes every branch (fps, SAR, pixel format, exact WxH) so mixed sources never break concat
 *   - "cover":    scale+crop to fill the frame (portrait clips in 9:16)
 *   - "contain":  blurred darkened fill + centered letterbox (landscape clips in 9:16)
 *   - "auto":     cover when the clip aspect matches the output, else contain
 *   - concatenates all segments
 *   - lays one audio file under the whole video (pads/trims to the target duration)
 *   - overlays caption PNGs with between(t,start,end) timing
 *
 * Called by tools/vidmaker.js  ->  npm run render -- <plan.json> [--out f] [--crf N] [--preset P]
 */
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const RATIOS = {
  '9:16': [1080, 1920],
  '16:9': [1920, 1080],
  '1:1': [1080, 1080],
  '4:5': [1080, 1350],
  '3:4': [1080, 1440],
  '4:3': [1440, 1080],
};

// Still-image extensions accepted as segment clips (converted to video internally).
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.tif', '.tiff']);

// Still-image animation ("Ken Burns").
//   zoom   : how far the camera travels (0.08 = 8% push). Default for stills: 0.08. 0 = static.
//   motion : in | out | left | right | up | down | sweep | none | auto
//            auto  = alternate in/out across consecutive stills (deterministic)
//            sweep = glide across a panorama/tall image edge to edge (cover only; falls back to "in")
//   focus  : [x, y] 0..1 — the point the camera pushes toward / holds on (default [0.5, 0.5]).
// Smoothness: the still is supersampled (SUPERSAMPLE x the output box) before zoompan, so
// zoompan's integer-pixel crop steps become sub-pixel in the output -> no jitter/wobble.
// Motion is eased (cosine in-out): starts and ends gently instead of a linear crawl.
const DEFAULT_STILL_ZOOM = 0.08;
const MOTIONS = new Set(['auto', 'in', 'out', 'left', 'right', 'up', 'down', 'sweep', 'none']);
const SUPERSAMPLE = 3;
const MAX_SWEEP_PIXELS = 16000; // cap the long side of a supersampled sweep source

const even = (v) => Math.max(2, Math.round(v / 2) * 2);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

function isImage(file) {
  return IMAGE_EXTS.has(path.extname(file).toLowerCase());
}

/**
 * Filter chain for one still image -> exactly round(dur*fps) frames of W x H video in [v<i>].
 * The input is a single decoded frame; every output frame is generated here.
 */
function imageBranch(parts, s, i, W, H, fps) {
  const N = Math.max(1, Math.round(s.dur * fps));
  const N1 = Math.max(1, N - 1);
  const iw = s.imgW, ih = s.imgH;
  const [fx, fy] = s.focus;
  const contain = s.fit === 'contain';

  // the box the moving picture fills: whole frame (cover) or the centered letterbox (contain)
  let boxW = W, boxH = H;
  if (contain) {
    const k = Math.min(W / iw, H / ih);
    boxW = Math.min(W, even(iw * k));
    boxH = Math.min(H, even(ih * k));
  }

  const head = `[${i}:v]trim=end_frame=1,setpts=PTS-STARTPTS,setsar=1`;
  if (contain) parts.push(`${head},split=2[ia${i}][ib${i}]`);
  const fgHead = contain ? `[ia${i}]` : `${head},`;

  // cover: crop the still to the box aspect around the focus point (no distortion in zoompan)
  let cropStr = '';
  if (!contain) {
    const bar = boxW / boxH;
    let cw = iw, ch = ih;
    if (iw / ih > bar) cw = Math.floor(ih * bar); else ch = Math.floor(iw / bar);
    cw = clamp(cw, 2, iw); ch = clamp(ch, 2, ih);
    const cx = Math.round(clamp(fx * iw - cw / 2, 0, iw - cw));
    const cy = Math.round(clamp(fy * ih - ch / 2, 0, ih - ch));
    if (cw !== iw || ch !== ih) cropStr = `crop=${cw}:${ch}:${cx}:${cy},`;
  }

  const hold = `loop=loop=${N - 1}:size=1:start=0,setpts=N/(${fps}*TB)`;
  let motion = s.motion;
  let chain;

  if (motion === 'sweep') {
    const iar = iw / ih, bar = boxW / boxH;
    if (!contain && Math.abs(iar - bar) / bar > 0.05) {
      const ease = `(0.5-0.5*cos(PI*n/${N1}))`;
      if (iar > bar) {
        // wider than the frame: glide left -> right across the full width
        let SH = even(boxH * SUPERSAMPLE), SW = even(iw * SH / ih);
        if (SW > MAX_SWEEP_PIXELS) { SW = even(MAX_SWEEP_PIXELS); SH = even(ih * SW / iw); }
        const cropW = even(SH * bar);
        chain = `scale=${SW}:${SH}:flags=lanczos,format=yuv420p,${hold},crop=${cropW}:${SH}:x='(in_w-out_w)*${ease}':y=0,scale=${boxW}:${boxH}:flags=bicubic`;
      } else {
        // taller than the frame: glide top -> bottom
        let SW = even(boxW * SUPERSAMPLE), SH = even(ih * SW / iw);
        if (SH > MAX_SWEEP_PIXELS) { SH = even(MAX_SWEEP_PIXELS); SW = even(iw * SH / ih); }
        const cropH = even(SW / bar);
        chain = `scale=${SW}:${SH}:flags=lanczos,format=yuv420p,${hold},crop=${SW}:${cropH}:x=0:y='(in_h-out_h)*${ease}',scale=${boxW}:${boxH}:flags=bicubic`;
      }
    } else {
      motion = 'in';
    }
  }

  if (!chain && (motion === 'none' || !(s.zoom > 0))) {
    chain = `${cropStr}scale=${boxW}:${boxH}:flags=lanczos,format=yuv420p,${hold}`;
  }

  if (!chain) {
    const Z = s.zoom;
    const E = `(0.5-0.5*cos(PI*on/${N1}))`; // eased 0 -> 1
    const tx = `(iw-iw/zoom)`, ty = `(ih-ih/zoom)`;
    let z, x = `${tx}*${fx}`, y = `${ty}*${fy}`;
    switch (motion) {
      case 'out': z = `1+${Z}*(1-${E})`; break;
      case 'left': z = `${1 + Z}`; x = `${tx}*(1-${E})`; break;
      case 'right': z = `${1 + Z}`; x = `${tx}*${E}`; break;
      case 'up': z = `${1 + Z}`; y = `${ty}*(1-${E})`; break;
      case 'down': z = `${1 + Z}`; y = `${ty}*${E}`; break;
      default: z = `1+${Z}*${E}`; // in
    }
    const SW = even(boxW * SUPERSAMPLE), SH = even(boxH * SUPERSAMPLE);
    chain = `${cropStr}scale=${SW}:${SH}:flags=lanczos,format=yuv420p,zoompan=z='${z}':x='${x}':y='${y}':d=${N}:s=${boxW}x${boxH}:fps=${fps}`;
  }

  const tail = `setsar=1,fps=${fps},format=yuv420p`;
  if (!contain) {
    parts.push(`${fgHead}${chain},${tail}[v${i}]`);
    return;
  }
  parts.push(`${fgHead}${chain},${tail}[kf${i}]`);
  // static blurred, darkened fill behind the moving letterboxed still
  const bw = even(W / 4), bh = even(H / 4);
  parts.push(`[ib${i}]scale=${bw}:${bh}:force_original_aspect_ratio=increase,crop=${bw}:${bh},gblur=sigma=10,scale=${W}:${H},eq=brightness=-0.10,format=yuv420p,${hold},${tail}[kb${i}]`);
  parts.push(`[kb${i}][kf${i}]overlay=(W-w)/2:(H-h)/2:shortest=1,${tail}[v${i}]`);
}

function probeJson(args) {
  const r = spawnSync('ffprobe', ['-v', 'error', ...args, '-of', 'json'], { encoding: 'utf8' });
  if (r.error) throw new Error('could not run ffprobe: ' + r.error.message);
  if (r.status !== 0) throw new Error('ffprobe failed: ' + (r.stderr || '').trim());
  try { return JSON.parse(r.stdout); } catch { throw new Error('ffprobe returned invalid JSON for ' + args[args.length - 1]); }
}

function probeDuration(file) {
  const j = probeJson(['-show_entries', 'format=duration', file]);
  const d = parseFloat(j.format && j.format.duration);
  if (!(d > 0)) throw new Error('cannot read duration: ' + file);
  return d;
}

function probeVideo(file) {
  const j = probeJson(['-select_streams', 'v:0', '-show_entries', 'stream=width,height,duration', '-show_entries', 'format=duration', file]);
  const s = j.streams && j.streams[0];
  if (!s) throw new Error('no video stream in ' + file);
  const duration = parseFloat(j.format && j.format.duration) || parseFloat(s.duration) || 0;
  return { width: s.width, height: s.height, duration };
}

/**
 * renderPlan(planPath, overrides) -> summary object. Throws Error with a readable message on failure.
 */
function renderPlan(planPath, overrides = {}, log = console.log) {
  planPath = path.resolve(planPath);
  if (!fs.existsSync(planPath)) throw new Error('plan not found: ' + planPath);
  const planDir = path.dirname(planPath);
  let plan;
  try { plan = JSON.parse(fs.readFileSync(planPath, 'utf8')); }
  catch (e) { throw new Error('plan is not valid JSON: ' + e.message); }
  const abs = (p) => (path.isAbsolute(p) ? p : path.resolve(planDir, p));

  // --- output frame ---
  const ratio = plan.ratio || '9:16';
  let W = plan.width, H = plan.height;
  if (!(W && H)) {
    if (!RATIOS[ratio]) throw new Error(`unknown ratio "${ratio}" — use ${Object.keys(RATIOS).join(', ')} or set "width"/"height"`);
    [W, H] = RATIOS[ratio];
  }
  W = Math.round(W / 2) * 2; H = Math.round(H / 2) * 2; // x264 needs even dimensions
  const fps = Number(plan.fps) > 0 ? Number(plan.fps) : 30;
  const crf = overrides.crf ?? plan.crf ?? 20;
  const preset = overrides.preset ?? plan.preset ?? 'medium';
  const out = abs(overrides.out ?? plan.out ?? 'final.mp4');
  const outAspect = W / H;

  // --- segments ---
  if (!Array.isArray(plan.segments) || plan.segments.length === 0) throw new Error('plan.segments must be a non-empty array');
  const warnings = [];
  const globalZoom = Number(plan.zoom) || 0;
  const segs = plan.segments.map((s, i) => {
    const label = `segment ${i + 1}`;
    if (!s || !s.clip) throw new Error(`${label}: missing "clip"`);
    const clip = abs(s.clip);
    if (!fs.existsSync(clip)) throw new Error(`${label}: clip not found: ${clip}`);
    const isImg = isImage(clip);
    const info = probeVideo(clip);
    const start = Math.max(0, Number(s.start) || 0);
    let dur;
    if (s.duration != null) dur = Number(s.duration);
    else if (s.end != null) dur = Number(s.end) - start;
    else if (isImg) throw new Error(`${label}: image "${path.basename(clip)}" has no duration — set "duration" explicitly`);
    else dur = info.duration - start; // whole remaining clip
    if (!(dur > 0.05)) throw new Error(`${label}: duration must be > 0 (got ${dur})`);
    if (!isImg) {
      const avail = info.duration - start;
      if (dur > avail + 0.02) {
        warnings.push(`${label}: wanted ${dur.toFixed(2)}s from start=${start} but the clip only has ${avail.toFixed(2)}s — clamped`);
        dur = avail;
      }
    }
    // stills: animated by default (smooth eased Ken Burns). "zoom": 0 or "motion": "none" = static.
    let zoom = s.zoom != null ? Number(s.zoom) : (plan.zoom != null ? globalZoom : (isImg ? DEFAULT_STILL_ZOOM : 0));
    if (!(zoom >= 0)) zoom = 0;
    let motion = String(s.motion || plan.motion || 'auto').toLowerCase();
    if (!MOTIONS.has(motion)) throw new Error(`${label}: motion must be ${[...MOTIONS].join('|')} (got "${motion}")`);
    let focus = [0.5, 0.5];
    const fsrc = s.focus ?? plan.focus;
    if (fsrc != null) {
      if (!Array.isArray(fsrc) || fsrc.length !== 2 || !fsrc.every((v) => Number(v) >= 0 && Number(v) <= 1)) {
        throw new Error(`${label}: focus must be [x, y] with values 0..1 (e.g. [0.5, 0.3] = upper middle)`);
      }
      focus = fsrc.map(Number);
    }
    let fit = s.fit || plan.fit || 'auto';
    if (fit === 'auto') {
      const clipAspect = info.width / info.height;
      fit = Math.abs(clipAspect - outAspect) / outAspect > 0.10 ? 'contain' : 'cover';
    }
    if (fit !== 'cover' && fit !== 'contain') throw new Error(`${label}: fit must be auto|cover|contain (got "${fit}")`);
    // floor (not round) to milliseconds, minus 0.5ms, so trim=duration never includes the
    // next frame (e.g. 41/30 = 1.36667s must become 1.366, not 1.367, or frame 41 slips in).
    const startMs = Math.floor(start * 1000) / 1000;
    const durMs = Math.max(0.001, Math.floor(dur * 1000 - 0.5) / 1000);
    return { clip, start: startMs, dur: durMs, fit, i, isImg, zoom, motion, focus, imgW: info.width, imgH: info.height };
  });
  // "auto" motion alternates zoom-in / zoom-out across consecutive stills (deterministic, never random)
  let stillIdx = 0;
  for (const s of segs) {
    if (!s.isImg) continue;
    if (s.motion === 'auto') s.motion = stillIdx % 2 === 0 ? 'in' : 'out';
    if (s.zoom === 0) s.motion = 'none';
    stillIdx++;
  }
  const sumDur = segs.reduce((a, s) => a + s.dur, 0);
  const T = +(plan.duration != null ? Number(plan.duration) : sumDur).toFixed(3);
  if (!(T > 0.5)) throw new Error('total duration must be > 0.5s');
  if (T > sumDur + 0.001) warnings.push(`total duration ${T}s is longer than the footage (${sumDur.toFixed(2)}s) — last frame is held for the difference`);

  // --- audio ---
  let audio = null;
  if (plan.audio) {
    audio = abs(plan.audio);
    if (!fs.existsSync(audio)) throw new Error('audio not found: ' + audio);
  }

  // --- captions ---
  let caps = null;
  if (plan.captions) {
    const c = plan.captions;
    let items;
    if (Array.isArray(c.items)) items = c.items;
    else {
      if (!c.json) throw new Error('captions: give a "json" path or inline "items"');
      const jp = abs(c.json);
      if (!fs.existsSync(jp)) throw new Error('captions json not found: ' + jp);
      items = JSON.parse(fs.readFileSync(jp, 'utf8'));
    }
    if (!Array.isArray(items) || items.length === 0) throw new Error('captions: empty list');
    const defaultDir = abs(c.dir || '.');
    const y = c.y != null ? Number(c.y) : Math.round(H * 0.72);
    const x = c.x != null ? Number(c.x) : null; // null = centered
    caps = items.map((it, j) => {
      // optional per-item overrides: file (png name), dir, x, y — lets one plan layer
      // captions + title/step badges/graphics at different positions and sizes.
      const dir = it.dir ? abs(it.dir) : defaultDir;
      const png = path.join(dir, it.file || `cap_${it.id ?? j}.png`);
      if (!fs.existsSync(png)) throw new Error('caption PNG not found: ' + png + ' (run captions render first)');
      if (!(Number(it.end) > Number(it.start))) throw new Error(`caption ${it.id ?? j}: end must be > start`);
      return { png, start: Number(it.start), end: Number(it.end), y: it.y != null ? Number(it.y) : y, x: it.x != null ? Number(it.x) : x };
    });
  }

  // --- inputs ---
  const inputs = [];
  for (const s of segs) {
    // stills are read ONCE (single frame); the image branch generates every output frame itself
    inputs.push('-i', s.clip);
  }
  const audioIdx = segs.length;
  if (audio) inputs.push('-i', audio);
  else inputs.push('-f', 'lavfi', '-t', String(T), '-i', 'anullsrc=r=48000:cl=stereo');
  const capBase = segs.length + 1;
  if (caps) for (const c of caps) inputs.push('-i', c.png);

  // --- filter graph ---
  const parts = [];
  const n = segs.length;
  segs.forEach((s, i) => {
    if (s.isImg) { imageBranch(parts, s, i, W, H, fps); return; }
    // normalize EVERY branch: trim -> reset pts -> sar 1 -> target fps -> exact frame count -> yuv420p.
    // trim=end_frame matters: for non-fps sources (e.g. 23.976) the fps filter can emit one extra frame per
    // clip, which would push every later cut (and the synced audio) out of step.
    const nFrames = Math.max(1, Math.round(s.dur * fps));
    parts.push(`[${i}:v]trim=start=${s.start}:duration=${s.dur},setpts=PTS-STARTPTS,setsar=1,fps=${fps},trim=end_frame=${nFrames},setpts=PTS-STARTPTS,format=yuv420p[pre${i}]`);
    const src = `pre${i}`;
    if (s.fit === 'cover') {
      parts.push(`[${src}]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1,format=yuv420p[v${i}]`);
    } else {
      // blurred darkened fill + centered letterbox. split=2 is required: one input pad cannot feed two chains.
      const bw = Math.max(2, Math.round(W / 4 / 2) * 2), bh = Math.max(2, Math.round(H / 4 / 2) * 2);
      parts.push(`[${src}]split=2[b${i}][f${i}]`);
      parts.push(`[b${i}]scale=${bw}:${bh}:force_original_aspect_ratio=increase,crop=${bw}:${bh},gblur=sigma=10,scale=${W}:${H},eq=brightness=-0.10[bg${i}]`);
      parts.push(`[f${i}]scale=${W}:${H}:force_original_aspect_ratio=decrease[fg${i}]`);
      parts.push(`[bg${i}][fg${i}]overlay=(W-w)/2:(H-h)/2,setsar=1,format=yuv420p[v${i}]`);
    }
  });
  parts.push(`${segs.map((_, i) => `[v${i}]`).join('')}concat=n=${n}:v=1:a=0[vcat]`);
  const padDur = Math.max(0.1, +(T - sumDur + 0.5).toFixed(2));
  parts.push(`[vcat]tpad=stop_mode=clone:stop_duration=${padDur},trim=duration=${T},setpts=PTS-STARTPTS[vbase]`);

  const gain = plan.audioGain != null && Number(plan.audioGain) !== 1 ? `volume=${Number(plan.audioGain)},` : '';
  if (audio) {
    const aStart = Number(plan.audioStart) || 0;
    parts.push(`[${audioIdx}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,${gain}atrim=start=${aStart},asetpts=PTS-STARTPTS,apad=whole_dur=${T},atrim=end=${T},asetpts=PTS-STARTPTS[aout]`);
  } else {
    parts.push(`[${audioIdx}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=end=${T},asetpts=PTS-STARTPTS[aout]`);
  }

  let cur = 'vbase';
  if (caps) {
    caps.forEach((c, j) => {
      const xExpr = c.x == null ? '(W-w)/2' : String(c.x);
      parts.push(`[${cur}][${capBase + j}:v]overlay=x=${xExpr}:y=${c.y}:enable='between(t,${c.start},${c.end})'[cap${j}]`);
      cur = 'cap' + j;
    });
  }

  const args = [
    '-y', '-hide_banner', '-loglevel', 'error',
    ...inputs,
    '-filter_complex', parts.join(';'),
    '-map', `[${cur}]`, '-map', '[aout]',
    '-c:v', 'libx264', '-crf', String(crf), '-preset', String(preset), '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '192k',
    '-movflags', '+faststart',
    '-t', String(T),
    out,
  ];

  fs.mkdirSync(path.dirname(out), { recursive: true });
  const imgCount = segs.filter((s) => s.isImg).length;
  log(`rendering: ${n} segment(s)${imgCount ? ` (${imgCount} image${imgCount > 1 ? 's' : ''})` : ''} -> ${W}x${H}@${fps}fps, ${T}s${caps ? `, ${caps.length} caption(s)` : ''}${audio ? `, audio: ${path.basename(audio)}` : ', silent'}`);
  if (fs.existsSync(out)) fs.rmSync(out);
  const r = spawnSync('ffmpeg', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw new Error('could not run ffmpeg: ' + r.error.message);
  if (r.status !== 0 || !fs.existsSync(out)) {
    const tail = (r.stderr || '').trim().split(/\r?\n/).slice(-25).join('\n');
    throw new Error(`ffmpeg failed (exit ${r.status})\n${tail}`);
  }

  // --- verify the result, never trust the exit code alone ---
  let info;
  try { info = probeVideo(out); } catch (e) { throw new Error('render finished but output is unreadable: ' + e.message); }
  const outDur = probeDuration(out);
  return {
    out,
    width: info.width, height: info.height, fps,
    duration: outDur, requested: T,
    segments: n, captions: caps ? caps.length : 0,
    audio: audio ? path.basename(audio) : '(silent)',
    warnings,
  };
}

module.exports = { renderPlan, RATIOS, IMAGE_EXTS, isImage, probeDuration, probeVideo };
