'use strict';
/**
 * yt.js — YouTube sourcing that finds the RIGHT moment instead of guessing.
 *
 *   yt:search "query" [--n 8]
 *       list candidate videos (id, duration, views, channel, title, url)
 *   yt:scan <url|id> [--find "word|other words"] [--slug s]
 *       title/duration/resolution, chapters, MOST-REPLAYED peaks, and timestamped
 *       transcript hits for your keywords -> tells you WHERE in the video the thing is.
 *       Saves the full timestamped transcript (research/yt_<id>.txt) for grep.
 *   yt:get <url|id> --slug s --from 41 --to 55 --name label [--height 1080]
 *       downloads ONLY that window to assets/media/yt_<label>.mp4, verifies it,
 *       records the source (clip 0s = source <from>s) and builds a scenes sheet.
 *
 * Needs yt-dlp on PATH (winget install yt-dlp.yt-dlp) + ffmpeg.
 */
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const C = require('../lib/common.js');

function need() {
  if (!C.which('yt-dlp')) C.fail('yt-dlp not found. Install it in the BACKGROUND and tell the user:\n  winget install yt-dlp.yt-dlp --accept-package-agreements --accept-source-agreements');
}

function ytdlp(args, opts = {}) {
  return spawnSync('yt-dlp', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, ...opts });
}

function toUrl(x) {
  if (/^https?:\/\//i.test(x)) return x;
  if (/^[\w-]{11}$/.test(x)) return 'https://www.youtube.com/watch?v=' + x;
  C.fail('not a YouTube URL or 11-char video id: ' + x);
}

function flags(a, spec) {
  const out = { _: [] };
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    if (x.startsWith('--')) {
      const k = x.slice(2);
      if (!(k in spec)) C.fail(`unknown option ${x} (valid: ${Object.keys(spec).map((s) => '--' + s).join(' ')})`);
      if (spec[k] === 'bool') out[k] = true;
      else { const v = a[++i]; if (v === undefined) C.fail(x + ' needs a value'); out[k] = spec[k] === 'number' ? Number(v) : v; }
    } else out._.push(x);
  }
  return out;
}

const human = (n) => (n == null || n === 'NA' ? '?' : Number(n) >= 1e6 ? (Number(n) / 1e6).toFixed(1) + 'M' : Number(n) >= 1e3 ? (Number(n) / 1e3).toFixed(0) + 'k' : String(n));

// ---------------------------------------------------------------------------
function cmdSearch(a) {
  need();
  const f = flags(a, { n: 'number' });
  const q = f._.join(' ').trim();
  if (!q) C.fail('usage: npm run yt:search -- "query words" [--n 8]');
  const n = Math.max(1, Math.min(25, f.n || 8));
  const r = ytdlp(['--skip-download', '--flat-playlist', '--no-warnings', '--print', '%(id)s\t%(duration)s\t%(view_count)s\t%(channel)s\t%(title)s', `ytsearch${n}:${q}`]);
  if (r.status !== 0 && !r.stdout) C.fail('yt-dlp search failed: ' + (r.stderr || '').trim().split('\n').slice(-3).join('\n'));
  const rows = (r.stdout || '').trim().split(/\r?\n/).filter(Boolean).map((l) => l.split('\t'));
  console.log(`YT SEARCH "${q}" — ${rows.length} result(s)`);
  rows.forEach(([id, dur, views, ch, title], i) => {
    console.log(`${String(i + 1).padStart(2)}. ${C.mmss(dur).padStart(7)}  ${human(views).padStart(6)} views  ${(ch || '').slice(0, 22).padEnd(22)}  ${title}`);
    console.log(`    https://www.youtube.com/watch?v=${id}`);
  });
  console.log('NEXT: npm run yt:scan -- <url> --find "keyword|other keyword"   (finds the exact moment)');
}

// ---------------------------------------------------------------------------
// VTT -> [{t, text}] with the rolling-duplicate lines of auto captions removed
function parseVtt(txt) {
  const out = [];
  let prev = new Set();
  const toSec = (s) => {
    const m = s.trim().match(/(?:(\d+):)?(\d+):(\d+)[.,](\d+)/);
    return m ? (Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number('0.' + m[4])) : 0;
  };
  for (const block of txt.replace(/\r/g, '').split(/\n\n+/)) {
    const lines = block.split('\n');
    const ti = lines.findIndex((l) => l.includes('-->'));
    if (ti < 0) continue;
    const [a, b] = lines[ti].split('-->');
    const t0 = toSec(a), t1 = toSec(b);
    if (t1 - t0 < 0.05) continue; // 10ms transition cues
    const texts = lines.slice(ti + 1)
      .map((l) => l.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim())
      .filter(Boolean);
    const cur = new Set(texts);
    for (const t of texts) if (!prev.has(t)) out.push({ t: t0, text: t });
    prev = cur;
  }
  return out;
}

function topPeaks(heatmap, k = 5, minGap = 12) {
  if (!Array.isArray(heatmap) || !heatmap.length) return [];
  const sorted = [...heatmap].sort((x, y) => y.value - x.value);
  const out = [];
  for (const h of sorted) {
    if (out.length >= k) break;
    if (out.some((o) => Math.abs(o.start_time - h.start_time) < minGap)) continue;
    out.push(h);
  }
  return out.sort((x, y) => x.start_time - y.start_time);
}

function cmdScan(a) {
  need();
  const f = flags(a, { find: 'string', slug: 'string', lang: 'string' });
  if (!f._[0]) C.fail('usage: npm run yt:scan -- <url|id> [--find "word|other words"] [--slug <project>]');
  const url = toUrl(f._[0]);
  const dir = f.slug ? path.join(C.requireProject(f.slug).assets, 'research') : path.join(os.tmpdir(), 'vidmaker-yt');
  fs.mkdirSync(dir, { recursive: true });
  const lang = f.lang || 'en';
  console.log('scanning ' + url + ' (metadata + subtitles, ~5-20s) ...');
  const r = ytdlp(['--skip-download', '--no-playlist', '--no-warnings', '--write-info-json', '--write-subs', '--write-auto-subs',
    '--sub-langs', `${lang},${lang}-orig,${lang}.*`, '--sub-format', 'vtt', '-o', path.join(dir, '%(id)s.%(ext)s'), url]);
  const idm = url.match(/[?&]v=([\w-]{11})/) || url.match(/youtu\.be\/([\w-]{11})/) || url.match(/shorts\/([\w-]{11})/);
  let id = idm ? idm[1] : null;
  const infos = fs.readdirSync(dir).filter((n) => n.endsWith('.info.json') && (!id || n.startsWith(id)));
  if (!infos.length) C.fail('yt-dlp could not read this video:\n' + (r.stderr || '').trim().split('\n').slice(-4).join('\n'));
  const info = C.readJson(path.join(dir, infos.sort((x, y) => fs.statSync(path.join(dir, y)).mtimeMs - fs.statSync(path.join(dir, x)).mtimeMs)[0]));
  id = info.id;
  const maxH = Math.max(0, ...(info.formats || []).filter((x) => x.vcodec && x.vcodec !== 'none').map((x) => x.height || 0));

  console.log(`\nVIDEO   ${info.title}`);
  console.log(`        ${info.channel || info.uploader || ''} | ${C.mmss(info.duration)} | up to ${maxH || '?'}p | ${human(info.view_count)} views | ${info.upload_date || ''}`);
  console.log(`        ${info.webpage_url || url}`);
  if (info.chapters && info.chapters.length) {
    console.log('CHAPTERS');
    for (const c of info.chapters) console.log(`  ${C.mmss(c.start_time).padStart(7)}  ${c.title}`);
  }
  const peaks = topPeaks(info.heatmap);
  if (peaks.length) {
    console.log('MOST REPLAYED (what viewers rewatch — usually the key visual moments)');
    for (const h of peaks) console.log(`  ${C.mmss(h.start_time).padStart(7)} - ${C.mmss(h.end_time)}   strength ${(h.value * 100).toFixed(0)}%   (--from ${Math.floor(h.start_time)} --to ${Math.ceil(h.end_time) + 4})`);
  }

  const vtts = fs.readdirSync(dir).filter((n) => n.startsWith(id) && n.endsWith('.vtt'));
  const pick = vtts.find((n) => n === `${id}.${lang}.vtt`) || vtts.find((n) => !/-orig|auto/.test(n)) || vtts[0];
  let cues = [];
  let txtFile = null;
  if (pick) {
    cues = parseVtt(fs.readFileSync(path.join(dir, pick), 'utf8'));
    txtFile = path.join(dir, `yt_${id}.txt`);
    fs.writeFileSync(txtFile, `# ${info.title}\n# ${info.webpage_url || url}\n` + cues.map((c) => `[${C.mmss(c.t)}] (${c.t.toFixed(1)}s) ${c.text}`).join('\n') + '\n');
    console.log(`TRANSCRIPT ${cues.length} lines -> ${txtFile}`);
  } else {
    console.log('TRANSCRIPT none available (no subtitles) — use chapters, most-replayed and the scenes sheet');
  }

  const hits = [];
  if (f.find && cues.length) {
    const terms = f.find.split(/[|,]/).map((s) => s.trim().toLowerCase()).filter(Boolean);
    for (let i = 0; i < cues.length; i++) {
      const window = (cues[i].text + ' ' + (cues[i + 1] ? cues[i + 1].text : '')).toLowerCase();
      const hit = terms.filter((t) => window.includes(t));
      if (hit.length && !(hits.length && hits[hits.length - 1].i === i - 1 && hits[hits.length - 1].terms.join() === hit.join())) {
        hits.push({ i, t: cues[i].t, terms: hit, text: cues[i].text + (cues[i + 1] ? ' / ' + cues[i + 1].text : '') });
      }
    }
    console.log(`HITS for "${f.find}": ${hits.length}${hits.length > 25 ? ' (first 25)' : ''}`);
    for (const h of hits.slice(0, 25)) console.log(`  ${C.mmss(h.t).padStart(7)} (${h.t.toFixed(1)}s)  [${h.terms.join(', ')}]  ${h.text}`);
    if (!hits.length) console.log('  none — try synonyms, names, or the words a narrator would actually SAY');
  }
  const summary = { id, url: info.webpage_url || url, title: info.title, channel: info.channel || info.uploader, duration: info.duration, maxHeight: maxH, chapters: info.chapters || [], peaks, hits: hits.slice(0, 50), transcript: txtFile };
  const sumFile = path.join(dir, `yt_${id}.json`);
  C.writeJson(sumFile, summary);
  for (const n of fs.readdirSync(dir)) if (n.startsWith(id) && (n.endsWith('.info.json') || n.endsWith('.vtt'))) { try { fs.rmSync(path.join(dir, n)); } catch { /* ignore */ } }
  console.log('SAVED ' + sumFile);
  console.log('NEXT: speech hits tell you WHEN it is talked about; download a window around it with yt:get, then peek/scenes to confirm it is SHOWN.');
}

// ---------------------------------------------------------------------------
function cmdGet(a) {
  need();
  const f = flags(a, { slug: 'string', from: 'number', to: 'number', name: 'string', height: 'number', 'no-sheet': 'bool' });
  if (!f._[0] || !f.slug || !f.name) C.fail('usage: npm run yt:get -- <url|id> --slug <project> --name <label> --from 41 --to 55 [--height 1080]');
  const url = toUrl(f._[0]);
  const p = C.requireProject(f.slug);
  const name = f.name.replace(/[^\w-]/g, '_');
  const H = f.height || 1080;
  const base = path.join(p.media, `yt_${name}`);
  for (const ext of ['mp4', 'webm', 'mkv', 'part']) { const old = `${base}.${ext}`; if (fs.existsSync(old)) fs.rmSync(old); }
  const args = ['-f', `bv*[height<=${H}][ext=mp4]/bv*[height<=${H}]/b[height<=${H}]/b`, '--no-playlist', '--no-warnings', '--remux-video', 'mp4', '-o', `${base}.%(ext)s`];
  let windowTxt = 'full video';
  if (f.from != null || f.to != null) {
    const from = Math.max(0, f.from || 0);
    if (!(f.to > from)) C.fail('--to must be greater than --from (seconds in the SOURCE video)');
    if (f.to - from > 600) C.fail('window longer than 10 min — download a tighter window');
    args.push('--download-sections', `*${from}-${f.to}`, '--force-keyframes-at-cuts');
    windowTxt = `${from}-${f.to}s`;
  }
  args.push('--no-simulate', '--print', 'after_move:title', url);
  console.log(`downloading ${windowTxt} of ${url} (<=${H}p) -> ${base}.mp4 ...`);
  const r = ytdlp(args, { stdio: ['ignore', 'pipe', 'pipe'] });
  const out = ['mp4', 'webm', 'mkv'].map((e) => `${base}.${e}`).find((x) => fs.existsSync(x));
  if (!out) C.fail('download failed (no file):\n' + (r.stderr || '').trim().split('\n').slice(-5).join('\n'));
  let info;
  try { info = C.probe(out); } catch (e) { C.fail('downloaded file is unreadable: ' + e.message); }
  if (!(info.duration > 0.3)) C.fail('downloaded file has no usable video (duration ' + info.duration + ')');
  const title = (r.stdout || '').trim().split(/\r?\n/).pop() || '';
  const rel = path.relative(p.assets, out).replace(/\\/g, '/');
  C.recordSource(p, { file: rel, type: 'youtube', url, title, from: f.from ?? 0, to: f.to ?? null, note: `clip 0s = source ${f.from ?? 0}s` });
  console.log(`CLIP ${out}`);
  console.log(`     ${info.duration.toFixed(2)}s  ${info.width}x${info.height}  "${title}"  (clip 0s = source ${f.from ?? 0}s; exit code ${r.status} — verified by ffprobe)`);
  if (!f['no-sheet']) {
    const sheet = path.join(p.media, `yt_${name}_sheet.png`);
    const s = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, '..', 'scenes', 'make_scenes_sheet.ps1'), '-Video', out, '-Out', sheet], { encoding: 'utf8' });
    if (fs.existsSync(sheet)) {
      const times = (s.stdout || '').split(/\r?\n/).find((l) => l.startsWith('TIMES:'));
      console.log(`SHEET ${sheet}`);
      if (times) console.log('     ' + times);
    }
  }
  console.log(`USE  in shotlist.json: "clip": "${rel}", "start": <seconds inside THIS clip>, "source": "${url}"`);
}

module.exports = { cmdSearch, cmdScan, cmdGet, parseVtt };
