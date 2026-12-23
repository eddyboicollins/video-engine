#!/usr/bin/env node
'use strict';
/**
 * vidmaker.js — one command surface for the whole video pipeline.
 *
 * Run from the vidmaker root via npm scripts (see package.json) or directly:
 *   node tools/vidmaker.js <command> [args]
 */
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const TOOLS = __dirname;

function fail(msg) {
  console.error(msg);
  process.exit(1);
}

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { stdio: 'inherit', cwd: opts.cwd || ROOT, shell: false });
  if (r.error) fail('failed to start ' + cmd + ': ' + r.error.message);
  if (r.status !== 0) process.exit(r.status == null ? 1 : r.status);
}

function firstLine(s) { return String(s || '').split(/\r?\n/)[0].trim(); }

// ---------------------------------------------------------------------------
// check
// ---------------------------------------------------------------------------
function cmdCheck() {
  const browserPaths = [
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe',
  ];
  const rows = [];
  let ok = true;
  for (const [name, args, minMajor] of [['node', ['--version'], 22], ['ffmpeg', ['-version'], 0], ['ffprobe', ['-version'], 0]]) {
    const r = spawnSync(name, args, { encoding: 'utf8' });
    const good = !r.error && r.status === 0;
    let ver = good ? firstLine(r.stdout) : (r.error ? 'NOT FOUND' : 'exit ' + r.status);
    if (good && minMajor) {
      const major = parseInt((r.stdout || '').replace(/^v/i, ''), 10);
      if (major < minMajor) { ver += `  (need >= ${minMajor})`; ok = false; }
    }
    if (!good) ok = false;
    rows.push([name, good, ver]);
  }
  const browser = browserPaths.find((p) => fs.existsSync(p));
  const kw = spawnSync(process.execPath, [path.join(TOOLS, 'tts', 'kokoro-tts.js'), 'where', '--json'], { encoding: 'utf8' });
  let kInfo = null; try { kInfo = JSON.parse(kw.stdout); } catch {}
  rows.push(['kokoro (local TTS)', !!kInfo, !kInfo ? 'kokoro-tts.js failed: ' + firstLine(kw.stderr || '') : kInfo.runtimeInstalled && kInfo.modelOnDisk ? `installed (${kInfo.dtype}) at ${kInfo.home}` : `installs on first tts use into ${kInfo.home} (npm + ~92 MB model)`]);
  if (!kInfo) ok = false;

  const yt = spawnSync('yt-dlp', ['--version'], { encoding: 'utf8' });
  const ytOk = !yt.error && yt.status === 0;
  for (const [name, good, ver] of rows) console.log(`${good ? 'OK  ' : 'MISS'}  ${name.padEnd(22)} ${ver}`);
  console.log(`${browser ? 'OK  ' : 'opt '}  ${'browser (PlayPhrase)'.padEnd(22)} ${browser || 'not found — only PlayPhrase needs Edge/Chrome'}`);
  console.log(`${ytOk ? 'OK  ' : 'opt '}  ${'yt-dlp (YouTube)'.padEnd(22)} ${ytOk ? firstLine(yt.stdout) : 'not installed — needed for yt:search/scan/get: winget install yt-dlp.yt-dlp --accept-package-agreements --accept-source-agreements (run in background)'}`);
  if (!ok) {
    console.log('\nMissing pieces — install hints:');
    console.log('  Node.js >= 22 : winget install OpenJS.NodeJS.LTS --accept-package-agreements --accept-source-agreements');
    console.log('  ffmpeg+ffprobe : winget install Gyan.FFmpeg --accept-package-agreements --accept-source-agreements');
      process.exit(1);
  }
  console.log('\nAll prerequisites present.');
}

// init / status / tts batch / shots / captions auto / finish / peek live in project/project.js
const project = () => require('./project/project.js');

// ---------------------------------------------------------------------------
// ingest <slug> <file-or-folder> [<more>...]
// Copies the user's own videos/photos into projects/<slug>/assets/media/.
// Originals are never moved or modified. Existing files with the same name are skipped.
// ---------------------------------------------------------------------------
const INGEST_EXTS = new Set([
  '.mp4', '.mov', '.m4v', '.mkv', '.webm', '.avi', '.wmv',
  '.png', '.jpg', '.jpeg', '.webp', '.bmp', '.tif', '.tiff',
]);

function collectMediaFiles(p, out) {
  let st;
  try { st = fs.statSync(p); } catch (e) { fail('ingest: path not found: ' + p); }
  if (st.isDirectory()) {
    const entries = fs.readdirSync(p, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      const full = path.join(p, e.name);
      if (e.isDirectory()) collectMediaFiles(full, out);
      else if (e.isFile() && INGEST_EXTS.has(path.extname(e.name).toLowerCase())) out.push(full);
    }
  } else if (st.isFile()) {
    if (!INGEST_EXTS.has(path.extname(p).toLowerCase())) {
      fail('ingest: unsupported file type: ' + p + '\n  supported: ' + [...INGEST_EXTS].join(' '));
    }
    out.push(p);
  }
}

function cmdIngest(rest) {
  if (rest.length < 2) fail('usage: vidmaker ingest <project-slug> <file-or-folder> [<more>...]');
  const slug = rest[0];
  const assetsDir = path.join(ROOT, 'projects', slug, 'assets');
  if (!fs.existsSync(assetsDir)) fail(`ingest: project not found: projects\\${slug} (run: npm run init -- ${slug})`);
  const mediaDir = path.join(assetsDir, 'media');
  fs.mkdirSync(mediaDir, { recursive: true });

  const files = [];
  for (const src of rest.slice(1)) collectMediaFiles(path.resolve(src), files);
  if (files.length === 0) fail('ingest: no supported video/photo files found');

  let copied = 0, skipped = 0;
  for (const src of files) {
    const base = path.basename(src);
    const dest = path.join(mediaDir, base);
    if (fs.existsSync(dest)) {
      skipped++;
      console.log('skip (already in media)  ' + base);
      continue;
    }
    fs.copyFileSync(src, dest);
    copied++;
    console.log('added  ' + base);
  }
  console.log(`\ningested ${copied} file(s) into ${mediaDir}` + (skipped ? ` (${skipped} already present, skipped)` : ''));
  console.log('next: for each video run  npm run scenes -- "<video>" --out "<video>_sheet.png"');
  console.log('      photos are ready for plan.json as stills (duration required, optional zoom)');
}

// ---------------------------------------------------------------------------
// pexels search | get
// ---------------------------------------------------------------------------
function cmdPexels(rest) {
  const action = rest[0];
  const a = rest.slice(1);
  const scraper = path.join(TOOLS, 'pexels', 'pexels-scraper.js');
  if (action === 'search') {
    const args = ['search', ...a];
    // default to videos unless --type is given
    if (!a.includes('--type')) args.splice(1, 0, '--type', 'video');
    run(process.execPath, [scraper, ...args]);
  } else if (action === 'get') {
    const ids = [], opts = [];
    for (let i = 0; i < a.length; i++) {
      const x = a[i];
      if (x === '--dir') { opts.push('--download', a[++i]); }
      else if (x === '--download') { opts.push(x, a[++i]); }
      else if (x === '--max-rendition-height') { opts.push(x, a[++i]); }
      else if (x.startsWith('--')) { opts.push(x); if (a[i + 1] !== undefined && !a[i + 1].startsWith('--')) opts.push(a[++i]); }
      else ids.push(...x.split(',').filter(Boolean));
    }
    if (ids.length === 0) fail('usage: vidmaker pexels get <id> [<id>...] [--dir DIR]');
    const args = ['ids', ...ids, ...opts];
    if (!opts.includes('--max-rendition-height')) args.push('--max-rendition-height', '1920');
    run(process.execPath, [scraper, ...args]);
  } else {
    fail('usage: vidmaker pexels search -q "QUERY" [--limit N] [--out file.jsonl]  |  vidmaker pexels get ID [ID...] --dir DIR');
  }
}

// ---------------------------------------------------------------------------
// playphrase search | get
// ---------------------------------------------------------------------------
function cmdPlayphrase(rest) {
  const action = rest[0];
  const a = rest.slice(1);
  const cli = path.join(TOOLS, 'playphrase', 'playphrase.js');
  if (action === 'search') {
    run(process.execPath, [cli, 'search', ...a]);
  } else if (action === 'get') {
    const refs = [], opts = [];
    const valueOpts = new Set(['--dir', '--slug', '--from', '--name', '--profile']);
    for (let i = 0; i < a.length; i++) {
      const x = a[i];
      if (valueOpts.has(x)) { opts.push(x, a[++i]); }
      else if (x.startsWith('--')) { opts.push(x); }
      else refs.push(...x.split(',').filter(Boolean));
    }
    if (refs.length === 0) fail('usage: vidmaker playphrase get <id|url> [<id>...] (--dir DIR | --slug PROJECT) [--from results.jsonl] [--overwrite] [--name label]');
    run(process.execPath, [cli, 'get', ...refs, ...opts]);
  } else {
    fail('usage: vidmaker playphrase search -q "PHRASE" [-q "PHRASE" ...] [--limit 5] [--out f.jsonl] [--dir DIR | --slug PROJECT] [--pick 1,3]\n' +
         '       vidmaker playphrase get <id|url> [<id>...] (--dir DIR | --slug PROJECT) [--from f.jsonl] [--overwrite] [--name label]');
  }
}

// ---------------------------------------------------------------------------
// tts (passthrough to kokoro-tts.js — local Kokoro-82M, installs itself on first use)
// ---------------------------------------------------------------------------
function cmdTts(rest) {
  if (rest[0] === 'batch' && rest[1] && !/\.json$/i.test(rest[1])) return project().cmdTtsBatch(rest.slice(1));
  run(process.execPath, [path.join(TOOLS, 'tts', 'kokoro-tts.js'), ...rest]);
}

// ---------------------------------------------------------------------------
// voiceover (passthrough to build_voiceover.js)
// ---------------------------------------------------------------------------
function cmdVoiceover(rest) {
  run(process.execPath, [path.join(TOOLS, 'tts', 'build_voiceover.js'), ...rest]);
}

// ---------------------------------------------------------------------------
// scenes <video> [--out sheet.png] [--small] [--tiles N] [--mode auto|scene|interval]
// ---------------------------------------------------------------------------
function cmdScenes(a) {
  let video = '', out = '', small = false, tiles = '', mode = '';
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    if (x === '--small' || x === '-s') small = true;
    else if (x === '--out' || x === '-o') out = a[++i];
    else if (x === '--tiles') tiles = a[++i];
    else if (x === '--mode') mode = a[++i];
    else if (!x.startsWith('-') && !video) video = x;
    else fail('unknown option: ' + x);
  }
  if (!video) fail('usage: vidmaker scenes <video> [--out sheet.png] [--small] [--tiles N] [--mode auto|scene|interval]');
  const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(TOOLS, 'scenes', 'make_scenes_sheet.ps1'), '-Video', path.resolve(video)];
  if (out) args.push('-Out', path.resolve(out));
  if (small) args.push('-Small');
  if (tiles) args.push('-Tiles', String(tiles));
  if (mode) args.push('-Mode', mode);
  run('powershell', args);
}

// ---------------------------------------------------------------------------
// captions make <segments.json> <captions.json>
// captions render <captions.json> <outDir> [--font-size N]
// ---------------------------------------------------------------------------
function cmdCaptions(rest) {
  const sub = rest[0];
  const a = rest.slice(1);
  if (sub === 'auto') return project().cmdCaptionsAuto(a);
  if (sub === 'make') {
    if (a.length < 2) fail('usage: vidmaker captions make <segments.json> <captions.json>');
    run(process.execPath, [path.join(TOOLS, 'captions', 'make_captions.js'), path.resolve(a[0]), path.resolve(a[1])]);
  } else if (sub === 'render') {
    if (a.length < 2) fail('usage: vidmaker captions render <captions.json> <outDir> [--font-size N]');
    const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(TOOLS, 'captions', 'render_captions.ps1'),
      '-CaptionsJson', path.resolve(a[0]), '-OutDir', path.resolve(a[1])];
    for (let i = 2; i < a.length; i++) {
      if (a[i] === '--font-size' && a[i + 1]) args.push('-FontSize', a[++i]);
      else if (a[i] === '--accent-color' && a[i + 1]) args.push('-AccentColor', a[++i]);
      else fail('unknown option: ' + a[i]);
    }
    run('powershell', args);
  } else {
    fail('usage: vidmaker captions make <segments.json> <captions.json>  |  vidmaker captions render <captions.json> <outDir> [--font-size N]');
  }
}

// ---------------------------------------------------------------------------
// render <plan.json> [--out file] [--crf N] [--preset P]
// ---------------------------------------------------------------------------
function cmdRender(a) {
  if (!a[0]) fail('usage: vidmaker render <plan.json> [--out file] [--crf N] [--preset P]');
  const plan = a[0];
  const ov = {};
  for (let i = 1; i < a.length; i++) {
    if (a[i] === '--out' || a[i] === '-o') ov.out = a[++i];
    else if (a[i] === '--crf') ov.crf = Number(a[++i]);
    else if (a[i] === '--preset') ov.preset = a[++i];
    else fail('unknown option: ' + a[i]);
  }
  let renderPlan;
  try { ({ renderPlan } = require('./render/assemble.js')); } catch (e) { fail('cannot load renderer: ' + e.message); }
  try {
    const res = renderPlan(path.resolve(plan), ov);
    for (const w of res.warnings) console.log('WARN  ' + w);
    console.log('RENDERED ' + res.out);
    console.log(`  ${res.width}x${res.height} @ ${res.fps}fps  |  ${res.duration.toFixed(2)}s  |  segments: ${res.segments}  captions: ${res.captions}  audio: ${res.audio}`);
    console.log(`  review shots: npm run shot -- "${res.out}" --times 1,6,12 --dir "<reviewDir>"`);
  } catch (e) {
    fail('render failed: ' + e.message);
  }
}

// ---------------------------------------------------------------------------
// shot <video> --at T -o out.png   |   shot <video> --times T1,T2,... [--dir DIR] [--prefix review]
// ---------------------------------------------------------------------------
function grab(video, t, out) {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const r = spawnSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', '-ss', String(t), '-i', video, '-frames:v', '1', out], { encoding: 'utf8' });
  if (r.error) fail('could not run ffmpeg: ' + r.error.message);
  if (r.status !== 0 || !fs.existsSync(out)) fail('shot failed at ' + t + 's: ' + (r.stderr || '').trim());
}

function cmdShot(a) {
  let video = '', at = null, out = '', times = null, dir = '', prefix = 'review';
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    if (x === '--at') at = a[++i];
    else if (x === '--times') times = a[++i];
    else if (x === '-o' || x === '--out') out = a[++i];
    else if (x === '--dir') dir = a[++i];
    else if (x === '--prefix') prefix = a[++i];
    else if (!x.startsWith('-') && !video) video = x;
    else fail('unknown option: ' + x);
  }
  if (!video) fail('usage: vidmaker shot <video> --at T -o out.png   |   --times T1,T2,... [--dir DIR] [--prefix review]');
  video = path.resolve(video);
  if (!fs.existsSync(video)) fail('video not found: ' + video);

  if (at != null) {
    if (!out) fail('shot: -o <file.png> is required with --at');
    out = path.resolve(out);
    grab(video, at, out);
    console.log('SHOT ' + at + 's -> ' + out);
  } else if (times) {
    const arr = times.split(',').map((s) => parseFloat(s.trim())).filter((n) => !isNaN(n));
    if (arr.length === 0) fail('shot: --times needs comma-separated seconds, e.g. 1,6,12');
    const d = path.resolve(dir || path.dirname(video));
    fs.mkdirSync(d, { recursive: true });
    arr.forEach((t, i) => {
      const f = path.join(d, `${prefix}_${String(i + 1).padStart(2, '0')}.png`);
      grab(video, t, f);
      console.log(`SHOT ${t}s -> ${f}`);
    });
  } else {
    fail('shot: give --at T -o file.png, or --times T1,T2,...');
  }
}

// ---------------------------------------------------------------------------
// help
// ---------------------------------------------------------------------------
function printHelp() {
  console.log(`vidmaker — one command surface for the video pipeline (run from the vidmaker root)

PROJECT FLOW (use these — they read project.json, script.txt and the timeline for you)
  npm run status -- <slug>                        what is done + the exact NEXT command
  npm run init -- <slug> --topic "..." --ratio 9:16 --voice af_sarah --accent "R,G,B" --source internet --length 60s
  npm run tts:batch -- <slug> [--only 3,5] [--voice id]   script.txt -> segN.wav -> voiceover_full.mp3 + timeline
  npm run shots:init -- <slug>                    shotlist.json: one shot per script line, windows filled in
  npm run shots:check -- <slug> [--only 3,4b]     validate shots + proof strip per shot + review/storyboard.html
  npm run finish -- <slug> [--draft]              check -> plan -> captions -> render -> verify -> VIDEO READY

SOURCING
  npm run yt:search -- "query" [--n 8]            YouTube candidates (duration, views, channel, url)
  npm run yt:scan -- <url> --find "a|b" [--slug s]  chapters, most-replayed peaks, transcript keyword timestamps
  npm run yt:get -- <url> --slug s --name label --from 41 --to 55   download ONLY that window (+ sheet)
  npm run img:get -- "<image url>" --slug s --name label [--page "<page url>"]   web/Google image download
  npm run peek -- <clip> --from 40 --to 48 [--frames 6] [--ratio 9:16]   labeled strip of one window
  npm run scenes -- VIDEO.mp4 [--out sheet.png] [--small] [--tiles 16]   whole-clip contact sheet
  npm run ingest -- <slug> <path> [<path>...]     copy the user's own videos/photos into assets/media
  npm run pexels:search -- -q "QUERY" [--limit 12] [--out f.jsonl]   (optional stock)
  npm run pexels:get -- ID [ID...] --dir DIR      (optional stock)
  npm run playphrase:search -- -q "PHRASE" [--limit 5] [--out f.jsonl] [--slug s] [--pick 1,3]   movie/TV scenes saying a phrase (PlayPhrase)
  npm run playphrase:get -- ID|URL [ID...] --dir DIR | --slug s   download phrase clips (+ ffprobe + USE line; playbook §5b)

LOW-LEVEL (the flow commands call these for you)
  npm run check                                   verify node / ffmpeg / ffprobe / browser / yt-dlp
  npm run tts:voices | tts:speak -- "TEXT" --voice af_sarah --format mp3-192 -o out.mp3
  npm run voiceover -- --dir AUDIO_DIR [--gap 0.7]
  npm run shots:plan -- <slug>                    shotlist.json -> plan.json
  npm run captions:auto -- <slug>                 script + timeline -> captions PNGs
  npm run captions:make | captions:render         manual caption steps
  npm run render -- plan.json [--out file] [--crf 20] [--preset medium]
  npm run shot -- video --times 1,6,12 --dir reviewDir   (or --at 12.6 -o shot.png)

Visual sources: YouTube (yt-dlp), Google Images / web photos (browser + img:get), optional stock,
AI-generated media, or the user's own files — whichever the user chose at intake.
Direct form: node tools/vidmaker.js <command> [args]`);
}

// ---------------------------------------------------------------------------
const argv = process.argv.slice(2);
const cmd = argv[0];
const rest = argv.slice(1);
switch (cmd) {
  case 'check': cmdCheck(); break;
  case 'init': project().cmdInit(rest); break;
  case 'status': project().cmdStatus(rest); break;
  case 'shots': {
    const sub = { init: 'cmdShotsInit', check: 'cmdShotsCheck', plan: 'cmdShotsPlan' }[rest[0]];
    if (!sub) fail('usage: vidmaker shots init|check|plan <slug>');
    project()[sub](rest.slice(1));
    break;
  }
  case 'finish': project().cmdFinish(rest); break;
  case 'peek': project().cmdPeek(rest); break;
  case 'yt': {
    const yt = require('./yt/yt.js');
    const sub = { search: 'cmdSearch', scan: 'cmdScan', get: 'cmdGet' }[rest[0]];
    if (!sub) fail('usage: vidmaker yt search|scan|get ...');
    yt[sub](rest.slice(1));
    break;
  }
  case 'img': {
    if (rest[0] !== 'get') fail('usage: vidmaker img get "<image url>" --slug <project> --name <label>');
    require('./img/grab.js').cmdGet(rest.slice(1)).catch((e) => fail('img:get failed: ' + e.message));
    break;
  }
  case 'ingest': cmdIngest(rest); break;
  case 'pexels': cmdPexels(rest); break;
  case 'playphrase': cmdPlayphrase(rest); break;
  case 'tts': cmdTts(rest); break;
  case 'voiceover': cmdVoiceover(rest); break;
  case 'scenes': cmdScenes(rest); break;
  case 'captions': cmdCaptions(rest); break;
  case 'render': cmdRender(rest); break;
  case 'shot': cmdShot(rest); break;
  case 'help': case '--help': case '-h': case undefined: printHelp(); break;
  default: console.error('unknown command: ' + cmd + '\n'); printHelp(); process.exit(1);
}
