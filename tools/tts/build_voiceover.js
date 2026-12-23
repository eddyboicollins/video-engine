#!/usr/bin/env node
/**
 * build_voiceover.js — stitch segN.mp3 TTS files into ONE preview voiceover + timeline JSON
 *
 * Why: snipsound produces one file per script segment. The user wants to HEAR the
 * full voiceover as one file at the approval gate — and later stages (assembly
 * adelay, caption windows) need the exact start/end of every segment.
 *
 * Usage:
 *   node build_voiceover.js --dir <audioDir> [--gap 0.7] [--prefix seg]
 *                           [--out <file.mp3>] [--timeline <file.json>]
 *                           [--format mp3|wav] [--json]
 *
 * Output:
 *   - <audioDir>/../voiceover_full.mp3        one combined preview voiceover
 *   - <audioDir>/../voiceover_timeline.json   { gap, total, segments:[{n,file,start,end,duration}] }
 *
 * Zero dependencies: Node >= 22 + ffmpeg/ffprobe on PATH.
 */
import { spawnSync } from 'node:child_process';
import { readdirSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

function parseArgs(argv) {
  const o = { dir: '', gap: 0.7, prefix: 'seg', out: '', timeline: '', format: 'mp3', json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === '--dir') o.dir = next();
    else if (a === '--gap') o.gap = parseFloat(next());
    else if (a === '--prefix') o.prefix = next();
    else if (a === '--out') o.out = next();
    else if (a === '--timeline') o.timeline = next();
    else if (a === '--format') o.format = next();
    else if (a === '--json') o.json = true;
    else if (a === '-h' || a === '--help') {
      console.log('usage: node build_voiceover.js --dir <audioDir> [--gap 0.7] [--prefix seg] [--out file.mp3] [--timeline file.json] [--format mp3|wav] [--json]');
      process.exit(0);
    } else {
      console.error('unknown option: ' + a);
      process.exit(1);
    }
  }
  if (!o.dir) { console.error('--dir is required (folder containing segN.mp3 files)'); process.exit(1); }
  return o;
}

const opts = parseArgs(process.argv.slice(2));
const audioDir = resolve(opts.dir);
if (!existsSync(audioDir)) { console.error('audio dir not found: ' + audioDir); process.exit(1); }
if (!(opts.gap >= 0)) { console.error('--gap must be >= 0'); process.exit(1); }
if (!['mp3', 'wav'].includes(opts.format)) { console.error('--format must be mp3 or wav'); process.exit(1); }

const outFile = resolve(opts.out || join(audioDir, '..', `voiceover_full.${opts.format}`));
const timelineFile = resolve(opts.timeline || join(audioDir, '..', 'voiceover_timeline.json'));

// --- discover segN files, sorted numerically ---
const re = new RegExp(`^${opts.prefix}(\\d+)\\.(mp3|wav|m4a|ogg|flac)$`, 'i');
const files = readdirSync(audioDir)
  .map((name) => { const m = name.match(re); return m ? { name, n: parseInt(m[1], 10) } : null; })
  .filter(Boolean)
  .sort((a, b) => a.n - b.n);

if (files.length === 0) {
  console.error(`no ${opts.prefix}N.(mp3|wav|m4a|ogg|flac) files in ${audioDir}`);
  process.exit(1);
}

function probeDuration(file) {
  const r = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error('ffprobe failed on ' + file + ': ' + (r.stderr || '').trim());
  const d = parseFloat(r.stdout.trim());
  if (!(d > 0)) throw new Error('could not read duration of ' + file);
  return d;
}

// --- timeline ---
const segments = [];
let cursor = 0;
for (const f of files) {
  const file = join(audioDir, f.name);
  const duration = probeDuration(file);
  const start = cursor;
  const end = start + duration;
  segments.push({ n: f.n, file: f.name, start: +start.toFixed(3), end: +end.toFixed(3), duration: +duration.toFixed(3) });
  cursor = end + opts.gap;
}
const total = +segments[segments.length - 1].end.toFixed(3);

// --- build the filter graph: resample + place each segment with adelay, mix, pad to total ---
const parts = [];
const labels = [];
segments.forEach((s, i) => {
  const ms = Math.round(s.start * 1000);
  parts.push(`[${i}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,adelay=${ms}|${ms}[a${i}]`);
  labels.push(`[a${i}]`);
});
parts.push(`${labels.join('')}amix=inputs=${segments.length}:normalize=0:duration=longest,apad=whole_dur=${total}[aout]`);

const ffArgs = ['-y', '-hide_banner', '-loglevel', 'error'];
for (const s of segments) ffArgs.push('-i', join(audioDir, s.file));
ffArgs.push('-filter_complex', parts.join(';'), '-map', '[aout]');
if (opts.format === 'mp3') ffArgs.push('-c:a', 'libmp3lame', '-b:a', '192k');
else ffArgs.push('-c:a', 'pcm_s16le');
ffArgs.push('-ar', '48000', '-t', String(total + 0.15), outFile);

const run = spawnSync('ffmpeg', ffArgs, { encoding: 'utf8' });
if (run.status !== 0) {
  console.error('ffmpeg failed (exit ' + run.status + '):\n' + (run.stderr || '').trim());
  process.exit(1);
}
if (!existsSync(outFile)) { console.error('ffmpeg reported success but no output file was written'); process.exit(1); }

// --- write timeline JSON ---
const timeline = { gap: opts.gap, total, audio: outFile, segments };
mkdirSync(dirname(timelineFile), { recursive: true });
writeFileSync(timelineFile, JSON.stringify(timeline, null, 2));

const outDuration = (() => { try { return probeDuration(outFile); } catch { return null; } })();

if (opts.json) {
  console.log(JSON.stringify({ ...timeline, outDuration }, null, 2));
} else {
  console.log(`segments: ${segments.length}  gap: ${opts.gap}s  speech: ${(total - opts.gap * (segments.length - 1)).toFixed(2)}s  total: ${total}s`);
  console.log('  #  start    end     dur    file');
  for (const s of segments) console.log(String(s.n).padStart(3) + '  ' + String(s.start.toFixed(2)).padStart(6) + '  ' + String(s.end.toFixed(2)).padStart(6) + '  ' + String(s.duration.toFixed(2)).padStart(5) + '  ' + s.file);
  console.log('AUDIO:    ' + outFile + (outDuration ? `  (${outDuration.toFixed(2)}s)` : ''));
  console.log('TIMELINE: ' + timelineFile);
  console.log('Listen:   open the AUDIO path in your player — one file, full voiceover.');
}