'use strict';
/**
 * project.js — project-level commands that remove guesswork from the pipeline.
 *
 *   init        scaffold + project.json (intake answers live here, every other command reads them)
 *   status      what is done, what is next, the exact next command
 *   tts:batch   script.txt -> audio/segN.wav (local Kokoro, model loaded once) -> voiceover_full.mp3 + timeline
 *   shots:init  script + timeline -> assets/shotlist.json (one shot per line, windows filled in)
 *   shots:check validate every shot, render a proof strip per shot, write review/storyboard.html
 *   shots:plan  shotlist.json -> plan.json (durations from the timeline, never hand-computed)
 *   captions:auto  script + timeline -> segments.json -> captions.json -> caps/*.png
 *   finish      check -> plan -> captions -> render -> verify -> frames -> VIDEO READY report
 *   peek        labeled frame strip of one window of a clip (find the exact moment)
 */
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const C = require('../lib/common.js');

const TOOLS = path.resolve(__dirname, '..');

// ---------------------------------------------------------------------------
// arg helpers
// ---------------------------------------------------------------------------
function parseFlags(a, spec) {
  // spec: { name: 'string' | 'number' | 'bool' }
  const out = { _: [] };
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    if (x.startsWith('--')) {
      const key = x.slice(2);
      if (!(key in spec)) C.fail(`unknown option: ${x}\n  valid: ${Object.keys(spec).map((k) => '--' + k).join(' ')}`);
      if (spec[key] === 'bool') out[key] = true;
      else {
        const v = a[++i];
        if (v === undefined) C.fail(`${x} needs a value`);
        out[key] = spec[key] === 'number' ? Number(v) : v;
      }
    } else if (x === '-o') out.out = a[++i];
    else out._.push(x);
  }
  return out;
}

function onlyList(s) {
  if (!s) return null;
  return new Set(String(s).split(',').map((v) => v.trim()).filter(Boolean));
}

function runNode(script, args) {
  const r = spawnSync(process.execPath, [script, ...args], { stdio: 'inherit', cwd: C.ROOT });
  if (r.error) C.fail('failed to start node: ' + r.error.message);
  return r.status;
}

// ---------------------------------------------------------------------------
// init <slug> [--topic ..] [--ratio ..] [--voice ..] [--accent ..] [--source ..] [--length ..]
// ---------------------------------------------------------------------------
function cmdInit(a) {
  const f = parseFlags(a, { topic: 'string', ratio: 'string', voice: 'string', accent: 'string', source: 'string', length: 'string', gap: 'number', speed: 'number', 'font-size': 'number', tail: 'number' });
  const slug = f._[0];
  if (!slug) C.fail('usage: npm run init -- <slug> [--topic "..."] [--ratio 9:16|16:9] [--voice af_sarah] [--accent "R,G,B"] [--source internet|stock+internet|own|ai|mixed|playphrase] [--length 60s]');
  if (!/^[a-z0-9][a-z0-9-]*$/i.test(slug)) C.fail('slug must be letters, digits and dashes only (e.g. gta6-leak-story)');
  const p = C.paths(slug);
  for (const d of [p.media, p.audio, p.caps, p.shotsDir]) fs.mkdirSync(d, { recursive: true });
  const cfg = C.readJson(p.config, {});
  const set = (k, v) => { if (v !== undefined) cfg[k] = v; };
  set('slug', slug);
  set('topic', f.topic); set('ratio', f.ratio); set('voice', f.voice); set('accent', f.accent);
  set('source', f.source); set('length', f.length); set('gap', f.gap); set('speed', f.speed);
  set('fontSize', f['font-size']); set('tail', f.tail);
  if (cfg.ratio && !C.RATIOS[cfg.ratio]) C.fail(`unknown ratio "${cfg.ratio}" — use ${Object.keys(C.RATIOS).join(', ')}`);
  if (cfg.accent && !/^\d{1,3},\d{1,3},\d{1,3}$/.test(cfg.accent)) C.fail('--accent must be "R,G,B", e.g. "150,60,255"');
  C.writeJson(p.config, { ...C.PROJECT_DEFAULTS, ...cfg });
  if (!fs.existsSync(p.script)) fs.writeFileSync(p.script, '# One narration line per row. Each row = one voice segment = one shot.\n# Lines starting with # are ignored.\n');
  if (!fs.existsSync(p.research)) fs.writeFileSync(p.research, `# Research notes — ${cfg.topic || slug}\n\nFacts used in the script, each with its source URL:\n\n- \n`);
  const full = C.loadConfig(p);
  console.log('PROJECT ' + p.dir);
  console.log(`  topic: ${full.topic || '(not set)'}  |  ratio: ${full.ratio}  |  voice: ${full.voice}  |  accent: ${full.accent}  |  source: ${full.source}`);
  console.log('  project.json   intake answers (every command reads these)');
  console.log('  script.txt     approved narration, one line per segment');
  console.log('  research.md    facts + source URLs');
  console.log('NEXT: research facts (websearch), write script.txt, show the script table to the user.');
}

// ---------------------------------------------------------------------------
// status <slug>
// ---------------------------------------------------------------------------
function cmdStatus(a) {
  const slug = a[0];
  if (!slug) {
    const dir = path.join(C.ROOT, 'projects');
    const list = fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name) : [];
    console.log('usage: npm run status -- <slug>\nprojects: ' + (list.join(', ') || '(none)'));
    return;
  }
  const p = C.requireProject(slug);
  const cfg = C.loadConfig(p);
  const lines = C.readScript(p);
  const tl = C.loadTimeline(p);
  const rows = [];
  let next = null;
  const step = (ok, name, detail, cmd) => {
    rows.push(`${ok ? '[x]' : '[ ]'} ${name.padEnd(12)} ${detail}`);
    if (!ok && !next) next = cmd;
  };

  step(fs.existsSync(p.config) && !!cfg.topic, 'intake', `topic="${cfg.topic || ''}" ratio=${cfg.ratio} voice=${cfg.voice} source=${cfg.source}`,
    `npm run init -- ${slug} --topic "..." --ratio 9:16 --voice af_sarah --accent "R,G,B" --source internet`);
  step(lines.length > 0, 'script', `${lines.length} line(s) in script.txt`, 'write projects\\' + slug + '\\script.txt (one narration line per row), then get the user\'s approval (GATE 1)');
  const segFiles = fs.existsSync(p.audio) ? fs.readdirSync(p.audio).filter((f) => /^seg\d+\.(mp3|wav|m4a|ogg|flac)$/i.test(f)) : [];
  const tlOk = !!tl && tl.segments.length === lines.length && lines.length > 0;
  step(tlOk, 'voiceover', tl ? `${tl.segments.length} segment(s), total ${C.fmtT(tl.total)} (${segFiles.length} seg file(s))` : 'not built',
    `npm run tts:batch -- ${slug}    (then play voiceover_full.mp3 for the user — GATE 2)`);

  const sl = C.readJson(p.shotlist, null);
  if (!sl) step(false, 'shotlist', 'not created', `npm run shots:init -- ${slug}`);
  else {
    const shots = sl.shots || [];
    const filled = shots.filter((s) => s.clip).length;
    const seen = shots.filter((s) => s.clip && String(s.seen || '').trim() && String(s.why || '').trim()).length;
    step(filled === shots.length && shots.length > 0, 'footage', `${filled}/${shots.length} shot(s) have a clip`, `pick footage for the empty shots (see .opencode/skills/vidmaker-shots), then npm run shots:check -- ${slug}`);
    step(seen === shots.length && shots.length > 0, 'verified', `${seen}/${shots.length} shot(s) have "seen" + "why"`, `npm run shots:check -- ${slug}  -> look at each strip, fill "seen" and "why"`);
  }
  const fin = fs.existsSync(p.final);
  const stale = fin && fs.existsSync(p.shotlist) && fs.statSync(p.shotlist).mtimeMs > fs.statSync(p.final).mtimeMs;
  step(fin && !stale, 'final', fin ? (stale ? 'final.mp4 is OLDER than shotlist.json (re-render)' : p.final) : 'not rendered', `npm run finish -- ${slug}`);

  console.log(`STATUS ${slug}`);
  for (const r of rows) console.log('  ' + r);
  console.log('NEXT: ' + (next || `done — announce ${p.final} to the user (VIDEO READY block)`));
}

// ---------------------------------------------------------------------------
// tts:batch <slug> [--voice id] [--speed n] [--only 2,5] [--gap s]
// ---------------------------------------------------------------------------
function parseLengthSeconds(s) {
  if (!s) return null;
  const m = String(s).match(/(\d+(?:\.\d+)?)\s*(s|sec|m|min)?/i);
  if (!m) return null;
  const v = parseFloat(m[1]);
  return /^m/i.test(m[2] || '') ? v * 60 : v;
}

function cmdTtsBatch(a) {
  const f = parseFlags(a, { voice: 'string', speed: 'number', only: 'string', gap: 'number' });
  const p = C.requireProject(f._[0]);
  const cfg = C.loadConfig(p);
  const lines = C.readScript(p);
  if (!lines.length) C.fail('script.txt has no narration lines: ' + p.script);
  const voice = f.voice || cfg.voice;
  const speed = f.speed || cfg.speed || 1;
  const only = onlyList(f.only);
  fs.mkdirSync(p.audio, { recursive: true });

  // stale segment files would be stitched into the voiceover: remove extras beyond the script length
  for (const name of fs.readdirSync(p.audio)) {
    const m = name.match(/^seg(\d+)\.(mp3|wav|m4a|ogg|flac)$/i);
    if (m && parseInt(m[1], 10) > lines.length) { fs.rmSync(path.join(p.audio, name)); console.log(`removed stale ${name} (script has ${lines.length} lines)`); }
  }

  const jobs = [];
  lines.forEach((text, i) => {
    const n = i + 1;
    if (only && !only.has(String(n))) return;
    for (const ext of ['mp3', 'm4a', 'ogg', 'flac']) {
      const old = path.join(p.audio, `seg${n}.${ext}`);
      if (fs.existsSync(old)) fs.rmSync(old);
    }
    jobs.push({ text, out: path.join(p.audio, `seg${n}.wav`), voice, speed });
  });
  if (!jobs.length) C.fail('--only matched no script line');
  const jobsFile = path.join(p.audio, 'tts_jobs.json');
  C.writeJson(jobsFile, jobs);
  console.log(`TTS: ${jobs.length} line(s), voice ${voice}, local Kokoro (first run installs kokoro-js + the ~92 MB model once)`);
  const st = runNode(path.join(TOOLS, 'tts', 'kokoro-tts.js'), ['batch', jobsFile]);
  if (st !== 0) C.fail('TTS batch had failures (see FAIL lines above). Fix and re-run with --only <n,...>');

  const gap = f.gap != null ? f.gap : cfg.gap;
  const r = spawnSync(process.execPath, [path.join(TOOLS, 'tts', 'build_voiceover.js'), '--dir', p.audio, '--gap', String(gap), '--out', p.voiceover, '--timeline', p.timeline, '--json'], { encoding: 'utf8', cwd: C.ROOT });
  if (r.status !== 0) C.fail('voiceover stitch failed:\n' + (r.stderr || r.stdout));
  const tl = C.loadTimeline(p);
  console.log('\n  #   start    dur   narration');
  tl.segments.forEach((s, i) => console.log(`${String(s.n).padStart(3)}  ${s.start.toFixed(2).padStart(6)}  ${s.duration.toFixed(2).padStart(5)}   ${lines[i] || '(no script line!)'}`));
  const target = parseLengthSeconds(cfg.length);
  console.log(`TOTAL ${tl.total.toFixed(2)}s (+${cfg.tail}s tail)` + (target ? `   target ${target}s -> ${tl.total > target + 1.5 ? 'TOO LONG: tighten the script' : tl.total < target - 5 ? 'short' : 'ok'}` : ''));
  console.log('AUDIO ' + p.voiceover);
  console.log('Show the AUDIO path to the user (it plays in chat) — GATE 2: voice + pacing approval.');
}

// ---------------------------------------------------------------------------
// shotlist helpers
// ---------------------------------------------------------------------------
const SHOT_KEYS = ['id', 'seg', 'window', 'line', 'need', 'clip', 'start', 'source', 'seen', 'why', 'fit'];

function blankShot(n) {
  return { id: String(n), seg: n, window: '', line: '', need: '', clip: '', start: null, source: '', seen: '', why: '', fit: 'auto' };
}

function orderShot(s) {
  const o = {};
  for (const k of SHOT_KEYS) if (k in s) o[k] = s[k];
  for (const k of Object.keys(s)) if (!(k in o)) o[k] = s[k];
  return o;
}

/** sync shotlist with script + timeline; returns { sl, lines, tl } */
function syncShotlist(p, cfg, { create = false, quiet = false } = {}) {
  const lines = C.readScript(p);
  const tl = C.loadTimeline(p);
  if (!lines.length) C.fail('script.txt is empty: ' + p.script);
  if (!tl) C.fail(`no voiceover timeline yet — run: npm run tts:batch -- ${p.slug}`);
  if (tl.segments.length !== lines.length) C.fail(`script.txt has ${lines.length} lines but the voiceover has ${tl.segments.length} segments — re-run: npm run tts:batch -- ${p.slug}`);
  let sl = C.readJson(p.shotlist, null);
  if (!sl) {
    if (!create) C.fail(`no shotlist yet — run: npm run shots:init -- ${p.slug}`);
    sl = { _how: '', shots: [] };
  }
  sl._how = 'One entry per shot, in order. Fill: need (what the viewer must literally see), clip (media/...), start (seconds in the clip, videos only), source (URL). Then run shots:check, LOOK at the strip and fill seen (what is actually in the frames) + why (how it matches the line). Extra shot inside one line: copy the entry, give it id "3b" and optionally "dur". Optional per shot: fit auto|cover|contain, zoom, motion in|out|left|right|up|down|sweep|none, focus [x,y].';
  const shots = Array.isArray(sl.shots) ? sl.shots : [];
  const out = [];
  const orphans = [];
  for (let n = 1; n <= lines.length; n++) {
    let group = shots.filter((s) => Number(s.seg) === n);
    if (!group.length) group = [blankShot(n)];
    const w = tl.windows[n - 1];
    const end = n === lines.length ? w.end + Number(cfg.tail || 0) : w.end;
    for (const s of group) {
      s.seg = n;
      s.id = String(s.id || n);
      s.line = lines[n - 1];
      s.window = `${w.start.toFixed(2)}-${end.toFixed(2)} (${(end - w.start).toFixed(2)}s)`;
      out.push(orderShot(s));
    }
  }
  // ids must be unique (each shot gets its own strip): duplicates become 3b, 3c, ...
  const ids = new Set();
  for (const s of out) {
    if (ids.has(s.id)) {
      let k = 1;
      while (ids.has(`${s.seg}${String.fromCharCode(97 + k)}`)) k++;
      s.id = `${s.seg}${String.fromCharCode(97 + k)}`;
    }
    ids.add(s.id);
  }
  for (const s of shots) if (!(Number(s.seg) >= 1 && Number(s.seg) <= lines.length)) orphans.push(s);
  if (orphans.length) {
    sl._orphans = [...(sl._orphans || []), ...orphans];
    if (!quiet) console.log(`moved ${orphans.length} shot(s) whose line no longer exists to "_orphans"`);
  }
  sl.shots = out;
  C.writeJson(p.shotlist, sl);
  return { sl, lines, tl };
}

/** per-shot exact timeline durations: window split across the shots of the line */
function shotDurations(sl, tl, cfg) {
  const res = new Map();
  const last = tl.windows.length;
  for (let n = 1; n <= last; n++) {
    const group = sl.shots.filter((s) => s.seg === n);
    const w = tl.windows[n - 1];
    const L = (w.end - w.start) + (n === last ? Number(cfg.tail || 0) : 0);
    const fixed = group.filter((s) => Number(s.dur) > 0);
    const free = group.filter((s) => !(Number(s.dur) > 0));
    const fixedSum = fixed.reduce((a, s) => a + Number(s.dur), 0);
    let t = w.start;
    group.forEach((s, i) => {
      let d;
      if (Number(s.dur) > 0) d = Number(s.dur);
      else d = (L - fixedSum) / free.length;
      if (i === group.length - 1) d = (w.start + L) - t; // last shot absorbs rounding so lines never drift
      res.set(s, { start: t, dur: d, end: t + d });
      t += d;
    });
  }
  return res;
}

function resolveFit(fit, info, ratio) {
  if (fit === 'cover' || fit === 'contain') return fit;
  const [W, H] = C.RATIOS[ratio];
  const a = info.width / info.height, o = W / H;
  return Math.abs(a - o) / o > 0.10 ? 'contain' : 'cover';
}

/** validate one shot; returns { state, problems[], info, fit } */
function inspectShot(p, cfg, s, d) {
  const problems = [];
  if (!s.clip) return { state: 'EMPTY', problems: ['no clip chosen yet'] };
  const file = path.isAbsolute(s.clip) ? s.clip : path.join(p.assets, s.clip);
  if (!fs.existsSync(file)) return { state: 'ERROR', problems: [`clip not found: ${file}`] };
  let info;
  try { info = C.probe(file); } catch (e) { return { state: 'ERROR', problems: [e.message] }; }
  if (d.dur < 0.3) problems.push(`shot is only ${d.dur.toFixed(2)}s — too short (check "dur" values on this line)`);
  if (!info.image) {
    if (s.start == null || s.start === '' || isNaN(Number(s.start))) return { state: 'ERROR', problems: ['video shot needs "start" (seconds inside the clip) — pick it from the scenes sheet / peek strip'], info, file };
    const st = Number(s.start);
    if (st < 0) problems.push('start must be >= 0');
    if (st + d.dur > info.duration + 0.02) {
      const maxStart = Math.max(0, info.duration - d.dur);
      return { state: 'ERROR', problems: [`clip is ${info.duration.toFixed(2)}s; start ${st} + ${d.dur.toFixed(2)}s runs past the end. Max start = ${maxStart.toFixed(2)} — or download a longer chunk`], info, file };
    }
  }
  if (problems.length) return { state: 'ERROR', problems, info, file };
  const fit = resolveFit(s.fit || 'auto', info, cfg.ratio);
  if (!String(s.seen || '').trim()) return { state: 'UNSEEN', problems: ['look at the strip, then write "seen" (what is literally in the frames) and "why"'], info, file, fit };
  if (!String(s.why || '').trim()) return { state: 'NOWHY', problems: ['write "why": how this moment matches the narration line'], info, file, fit };
  if (!String(s.source || '').trim()) return { state: 'OK', problems: ['(tip) "source" is empty — add the URL for attribution'], info, file, fit };
  return { state: 'OK', problems: [], info, file, fit };
}

function shotStrip(p, cfg, s, d, r, small) {
  const out = path.join(p.shotsDir, `shot_${String(s.id).replace(/[^\w-]/g, '_')}.png`);
  const { tileW, tileH } = C.tileFor(cfg.ratio, small);
  const frames = [];
  if (r.info.image) {
    const motion = s.zoom === 0 ? 'static' : `${s.motion || 'auto'} ${s.zoom != null ? s.zoom : 0.08}`;
    frames.push({ file: r.file, label: `still | ${motion}` });
  } else {
    const st = Number(s.start), du = d.dur;
    const ts = [st + 0.05, st + du / 3, st + (2 * du) / 3, st + Math.max(0.05, du - 0.12)];
    for (const t of ts) frames.push({ file: r.file, t: Math.min(t, Math.max(0, r.info.duration - 0.06)), label: `${t.toFixed(1)}s` });
  }
  const clipPart = r.info.image ? path.basename(r.file) : `${path.basename(r.file)} @ ${Number(s.start).toFixed(2)}-${(Number(s.start) + d.dur).toFixed(2)}s`;
  const header = `SHOT ${s.id} | video ${d.start.toFixed(2)}-${d.end.toFixed(2)}s (${d.dur.toFixed(2)}s) | ${clipPart} | ${r.fit}`;
  const line = s.line.length > 95 ? s.line.slice(0, 92) + '...' : s.line;
  C.makeStrip({ frames, out, header, sub: `"${line}"`, tileW, tileH, fit: r.fit });
  return out;
}

const esc = (v) => String(v == null ? '' : v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function writeStoryboard(p, cfg, rows) {
  const file = path.join(p.review, 'storyboard.html');
  const badge = { OK: '#3ddc84', UNSEEN: '#ffb347', NOWHY: '#ffb347', EMPTY: '#777', ERROR: '#ff5c5c' };
  const body = rows.map(({ s, d, r, strip }) => `
  <section class="shot">
    <div class="meta"><b>#${esc(s.id)}</b> <span class="st" style="background:${badge[r.state]}">${r.state}</span>
      <span class="t">${d.start.toFixed(2)}–${d.end.toFixed(2)}s (${d.dur.toFixed(2)}s)</span></div>
    <p class="line">“${esc(s.line)}”</p>
    ${strip ? `<img src="shots/${esc(path.basename(strip))}?v=${Date.now()}" alt="shot ${esc(s.id)}">` : '<div class="empty">no footage yet</div>'}
    <dl>
      <dt>need</dt><dd>${esc(s.need)}</dd>
      <dt>clip</dt><dd>${esc(s.clip)}${s.start != null && r.info && !r.info.image ? ' @ ' + esc(s.start) + 's' : ''}</dd>
      <dt>seen</dt><dd>${esc(s.seen)}</dd>
      <dt>why</dt><dd>${esc(s.why)}</dd>
      <dt>source</dt><dd>${/^https?:/.test(s.source || '') ? `<a href="${esc(s.source)}">${esc(s.source)}</a>` : esc(s.source)}</dd>
      ${r.problems.length ? `<dt>todo</dt><dd class="todo">${esc(r.problems.join(' · '))}</dd>` : ''}
    </dl>
  </section>`).join('\n');
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Storyboard — ${esc(cfg.topic || p.slug)}</title>
<style>body{background:#0d0f14;color:#e8ecf4;font:14px/1.45 "Segoe UI",system-ui,sans-serif;margin:0;padding:20px}
h1{font-size:20px;margin:0 0 4px}.sub{color:#9aa3b5;margin-bottom:18px}.shot{background:#161a22;border:1px solid #2a3040;border-radius:10px;padding:12px 14px;margin:0 0 14px}
.meta{display:flex;gap:10px;align-items:center}.st{color:#111;font-weight:700;border-radius:4px;padding:1px 6px;font-size:12px}.t{color:#9aa3b5}
.line{font-size:16px;margin:6px 0 10px}img{max-width:100%;border-radius:6px;display:block}.empty{padding:28px;text-align:center;color:#777;border:1px dashed #333;border-radius:6px}
dl{display:grid;grid-template-columns:70px 1fr;gap:3px 10px;margin:10px 0 0}dt{color:#9aa3b5}dd{margin:0}.todo{color:#ffb347}a{color:#4da3ff}</style></head>
<body><h1>${esc(cfg.topic || p.slug)}</h1><div class="sub">${rows.length} shots · ${cfg.ratio} · generated ${new Date().toLocaleString()}</div>${body}</body></html>`;
  fs.mkdirSync(p.review, { recursive: true });
  fs.writeFileSync(file, html);
  return file;
}

// ---------------------------------------------------------------------------
// shots:init <slug>
// ---------------------------------------------------------------------------
function cmdShotsInit(a) {
  const p = C.requireProject(a[0]);
  const cfg = C.loadConfig(p);
  const { sl } = syncShotlist(p, cfg, { create: true });
  console.log(`SHOTLIST ${p.shotlist}  (${sl.shots.length} shot(s))`);
  for (const s of sl.shots) console.log(`  ${String(s.id).padEnd(4)} ${s.window.padEnd(22)} ${s.clip ? '[' + s.clip + '] ' : ''}${s.line}`);
  console.log('NEXT: for each shot write "need", find footage, set clip/start/source, then: npm run shots:check -- ' + p.slug + ' --only <id>');
}

// ---------------------------------------------------------------------------
// shots:check <slug> [--only 3,4b] [--small] [--strict]
// ---------------------------------------------------------------------------
function checkAll(p, cfg, { only = null, small = true, quiet = false } = {}) {
  const { sl, tl } = syncShotlist(p, cfg, { quiet });
  const durs = shotDurations(sl, tl, cfg);
  const rows = [];
  // overlapping reuse of the same footage
  const used = [];
  for (const s of sl.shots) {
    const d = durs.get(s);
    const r = inspectShot(p, cfg, s, d);
    if (r.info && !r.info.image && r.state !== 'ERROR') {
      const a0 = Number(s.start), a1 = a0 + d.dur;
      for (const u of used) {
        if (u.clip === s.clip && a0 < u.b1 && u.b0 < a1) r.problems.push(`WARN same footage as shot ${u.id} (${u.b0.toFixed(1)}-${u.b1.toFixed(1)}s) — viewers will see a repeat`);
      }
      used.push({ id: s.id, clip: s.clip, b0: a0, b1: a1 });
    }
    rows.push({ s, d, r, strip: null });
  }
  for (const row of rows) {
    const { s, d, r } = row;
    if (!r.info) continue;
    const existing = path.join(p.shotsDir, `shot_${String(s.id).replace(/[^\w-]/g, '_')}.png`);
    if (only && !only.has(String(s.id)) && !only.has(String(s.seg))) { if (fs.existsSync(existing)) row.strip = existing; continue; }
    try { row.strip = shotStrip(p, cfg, s, d, r, small); } catch (e) { r.problems.push('strip failed: ' + e.message.split('\n')[0]); }
  }
  const board = writeStoryboard(p, cfg, rows);
  return { rows, board, sl };
}

function cmdShotsCheck(a) {
  const f = parseFlags(a, { only: 'string', big: 'bool' });
  const p = C.requireProject(f._[0]);
  const cfg = C.loadConfig(p);
  const only = onlyList(f.only);
  const { rows, board } = checkAll(p, cfg, { only, small: !f.big });
  const count = {};
  for (const { s, d, r, strip } of rows) {
    count[r.state] = (count[r.state] || 0) + 1;
    if (only && !only.has(String(s.id)) && !only.has(String(s.seg))) continue;
    console.log(`SHOT ${String(s.id).padEnd(4)} ${r.state.padEnd(6)} ${d.start.toFixed(2)}-${d.end.toFixed(2)}s  "${s.line}"`);
    if (s.clip) console.log(`     clip: ${s.clip}${r.info && !r.info.image ? ' @ ' + s.start + 's' : ''}${r.fit ? '  fit ' + r.fit : ''}`);
    for (const pr of r.problems) console.log('     -> ' + pr);
    if (strip) console.log('     STRIP ' + strip);
  }
  console.log(`\nSUMMARY ${rows.length} shot(s): ` + Object.entries(count).map(([k, v]) => `${v} ${k}`).join(', '));
  console.log('STORYBOARD ' + board);
  const notOk = rows.filter((x) => x.r.state !== 'OK').length;
  console.log(notOk ? `NEXT: fix the ${notOk} shot(s) not OK (EMPTY = pick footage, ERROR = fix clip/start, UNSEEN/NOWHY = look at STRIP and fill "seen" + "why").` : `NEXT: npm run finish -- ${p.slug}`);
}

// ---------------------------------------------------------------------------
// shots:plan <slug>  ->  plan.json
// ---------------------------------------------------------------------------
function buildPlan(p, cfg, sl, tl) {
  const durs = shotDurations(sl, tl, cfg);
  const segments = sl.shots.map((s) => {
    const d = durs.get(s);
    const file = path.isAbsolute(s.clip) ? s.clip : path.join(p.assets, s.clip);
    const seg = { clip: s.clip.replace(/\\/g, '/') };
    if (!C.isImage(file)) seg.start = Number(s.start);
    seg.duration = +d.dur.toFixed(3);
    if (s.fit && s.fit !== 'auto') seg.fit = s.fit;
    for (const k of ['zoom', 'motion', 'focus']) if (s[k] != null) seg[k] = s[k];
    return seg;
  });
  const total = +(tl.total + Number(cfg.tail || 0)).toFixed(3);
  const plan = {
    _generated: `by npm run shots:plan from shotlist.json — edit shotlist.json and re-run, not this file`,
    out: 'final.mp4', ratio: cfg.ratio, fps: cfg.fps || 30, crf: 20, preset: 'medium',
    audio: path.relative(p.assets, p.voiceover).replace(/\\/g, '/'),
    duration: total,
    segments,
    captions: { json: 'captions.json', dir: 'caps' },
  };
  C.writeJson(p.plan, plan);
  return plan;
}

function cmdShotsPlan(a) {
  const p = C.requireProject(a[0]);
  const cfg = C.loadConfig(p);
  const { sl, tl } = syncShotlist(p, cfg);
  const missing = sl.shots.filter((s) => !s.clip);
  if (missing.length) C.fail(`shots without a clip: ${missing.map((s) => s.id).join(', ')} — pick footage first`);
  const plan = buildPlan(p, cfg, sl, tl);
  console.log(`PLAN ${p.plan}  (${plan.segments.length} segments, ${plan.duration}s)`);
}

// ---------------------------------------------------------------------------
// captions:auto <slug>
// ---------------------------------------------------------------------------
function greedy(words, max) {
  const out = [];
  let cur = '';
  for (const w of words) {
    const next = cur ? cur + ' ' + w : w;
    if (cur && next.length > max) { out.push(cur); cur = w; } else cur = next;
  }
  if (cur) out.push(cur);
  return out;
}

/** split a narration line into caption phrases of <= max chars: sentence boundaries first, then balanced word splits */
function splitPhrases(text, max) {
  const sentences = text.split(/(?<=[.!?…])\s+/).filter(Boolean);
  const out = [];
  for (const s of sentences) {
    // glue tiny fragments ("Not officially.") to the previous phrase when it still fits
    const parts = splitBalanced(s, max);
    if (out.length && parts.length === 1 && (out[out.length - 1] + ' ' + parts[0]).length <= max && parts[0].length < 12) out[out.length - 1] += ' ' + parts[0];
    else out.push(...parts);
  }
  return out;
}

function splitBalanced(text, max) {
  const words = text.split(/\s+/).filter(Boolean);
  const base = greedy(words, max);
  const k = base.length;
  if (k <= 1) return base;
  const total = text.length;
  for (let target = Math.ceil(total / k); target <= max; target++) {
    const c = greedy(words, target);
    if (c.length <= k) return c;
  }
  return base;
}

function captionsAuto(p, cfg, tl, lines) {
  const total = tl.total + Number(cfg.tail || 0);
  const segs = tl.segments.map((s, i) => ({ start: s.start, end: s.end, phrases: splitPhrases(lines[i], cfg.captionMaxChars || 25) }));
  segs[segs.length - 1].holdTo = +total.toFixed(3);
  C.writeJson(p.segments, segs);
  let st = runNode(path.join(TOOLS, 'captions', 'make_captions.js'), [p.segments, p.captions]);
  if (st !== 0) C.fail('captions make failed');
  const r = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(TOOLS, 'captions', 'render_captions.ps1'),
    '-CaptionsJson', p.captions, '-OutDir', p.caps, '-FontSize', String(cfg.fontSize), '-AccentColor', cfg.accent], { stdio: 'inherit', cwd: C.ROOT });
  if (r.status !== 0) C.fail('captions render failed');
  const caps = C.readJson(p.captions);
  const W = C.RATIOS[cfg.ratio][0];
  const wide = caps.filter((c) => {
    const f = path.join(p.caps, `cap_${c.id}.png`);
    return fs.existsSync(f) && C.pngSize(f).width > W * 0.92;
  });
  if (wide.length) console.log(`WARN ${wide.length} caption(s) wider than the frame: ${wide.map((c) => `#${c.id} "${c.text}"`).join(', ')} — lower captionMaxChars in project.json`);
  return caps.length;
}

function cmdCaptionsAuto(a) {
  const p = C.requireProject(a[0]);
  const cfg = C.loadConfig(p);
  const lines = C.readScript(p);
  const tl = C.loadTimeline(p);
  if (!tl) C.fail(`no voiceover timeline — run: npm run tts:batch -- ${p.slug}`);
  if (tl.segments.length !== lines.length) C.fail(`script has ${lines.length} lines, voiceover has ${tl.segments.length} — re-run tts:batch`);
  const n = captionsAuto(p, cfg, tl, lines);
  console.log(`CAPTIONS ${n} -> ${p.caps}  (accent ${cfg.accent}, ${cfg.fontSize}px)`);
}

// ---------------------------------------------------------------------------
// finish <slug> [--draft]
// ---------------------------------------------------------------------------
function cmdFinish(a) {
  const f = parseFlags(a, { draft: 'bool', 'allow-unverified': 'bool' });
  const p = C.requireProject(f._[0]);
  const cfg = C.loadConfig(p);

  console.log('1/5 checking every shot ...');
  const { rows, sl, board } = checkAll(p, cfg, { quiet: true, only: new Set() }); // validate only; keep existing strips
  const bad = rows.filter((x) => x.r.state === 'EMPTY' || x.r.state === 'ERROR');
  const unseen = rows.filter((x) => x.r.state === 'UNSEEN' || x.r.state === 'NOWHY');
  if (bad.length) {
    for (const { s, r } of bad) console.log(`  SHOT ${s.id} ${r.state}: ${r.problems.join(' | ')}`);
    C.fail(`STOP: ${bad.length} shot(s) have no usable footage. Fix them, then re-run finish.`);
  }
  if (unseen.length && !f['allow-unverified']) {
    for (const { s } of unseen) console.log(`  SHOT ${s.id} not verified ("seen"/"why" empty)`);
    C.fail(`STOP: ${unseen.length} shot(s) were never looked at. Run shots:check, view each STRIP, fill "seen" + "why". (Only the USER may ask for --allow-unverified.)`);
  }

  const tl = C.loadTimeline(p);
  console.log('2/5 writing plan.json from shotlist.json ...');
  const plan = buildPlan(p, cfg, sl, tl);

  console.log('3/5 captions ...');
  const ncap = captionsAuto(p, cfg, tl, C.readScript(p));

  const crf = f.draft ? 23 : 20, preset = f.draft ? 'fast' : 'medium';
  console.log(`4/5 rendering ${plan.segments.length} shots, ${plan.duration}s, crf ${crf} ${preset} (usually 1-5 min) ...`);
  const { renderPlan } = require('../render/assemble.js');
  let res;
  try { res = renderPlan(p.plan, { crf, preset }); } catch (e) { C.fail('render failed: ' + e.message); }
  for (const w of res.warnings) console.log('  WARN ' + w);

  console.log('5/5 verifying output ...');
  const info = C.probe(res.out);
  const audio = C.hasAudio(res.out);
  const [W, H] = C.RATIOS[cfg.ratio];
  const issues = [];
  if (Math.abs(info.duration - plan.duration) > 0.35) issues.push(`duration ${info.duration.toFixed(2)}s != planned ${plan.duration}s`);
  if (info.width !== W || info.height !== H) issues.push(`resolution ${info.width}x${info.height} != ${W}x${H}`);
  if (!audio) issues.push('no audio stream');
  const times = [0.8, info.duration * 0.33, info.duration * 0.66, Math.max(0, info.duration - 1)];
  const frames = times.map((t, i) => {
    const out = path.join(p.review, `final_${String(i + 1).padStart(2, '0')}.png`);
    spawnSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', '-ss', t.toFixed(2), '-i', res.out, '-frames:v', '1', out]);
    return fs.existsSync(out) ? out : null;
  }).filter(Boolean);

  // attribution list
  const srcLines = sl.shots.map((s) => `- shot ${s.id} (${s.window}): ${s.clip}${s.source ? ' — ' + s.source : ''}`);
  const srcMd = path.join(p.assets, 'sources.md');
  fs.writeFileSync(srcMd, `# Sources — ${cfg.topic || p.slug}\n\n${srcLines.join('\n')}\n`);

  const nImg = plan.segments.filter((s) => C.isImage(s.clip)).length;
  const bar = '='.repeat(64);
  console.log(`\n${bar}\n${issues.length ? 'VIDEO RENDERED WITH ISSUES' : 'VIDEO READY'}${f.draft ? ' (draft quality)' : ''}`);
  console.log(`FILE      ${res.out}`);
  console.log(`LENGTH    ${info.duration.toFixed(2)}s   ${info.width}x${info.height} @ ${res.fps}fps   audio: ${audio ? 'yes' : 'NO'}`);
  console.log(`CONTENT   ${plan.segments.length} shots (${plan.segments.length - nImg} video, ${nImg} stills), ${ncap} captions, voice ${cfg.voice}`);
  console.log(`FRAMES    ${frames.join('\n          ')}`);
  console.log(`STORYBOARD ${board}`);
  console.log(`SOURCES   ${srcMd}`);
  for (const i of issues) console.log(`ISSUE     ${i}`);
  console.log(bar);
  console.log('Announce this to the user NOW: paste FILE + FRAMES paths in your reply (they render in chat), then ask what to change.');
  if (issues.length) process.exitCode = 1;
}

// ---------------------------------------------------------------------------
// peek <clip> --from A --to B [--frames 6] [-o out.png] [--ratio 9:16]
// ---------------------------------------------------------------------------
function cmdPeek(a) {
  const f = parseFlags(a, { from: 'number', to: 'number', frames: 'number', out: 'string', ratio: 'string', big: 'bool' });
  const clip = f._[0];
  if (!clip) C.fail('usage: npm run peek -- <clip> --from 40 --to 48 [--frames 6] [-o out.png] [--ratio 9:16]');
  const file = path.resolve(clip);
  if (!fs.existsSync(file)) C.fail('clip not found: ' + file);
  const info = C.probe(file);
  const ratio = f.ratio || '16:9';
  if (!C.RATIOS[ratio]) C.fail('unknown --ratio ' + ratio);
  const { tileW, tileH } = C.tileFor(ratio, !f.big);
  let frames;
  let from = 0, to = 0;
  if (info.image) {
    frames = [{ file, label: `${info.width}x${info.height}` }];
  } else {
    from = Math.max(0, f.from != null ? f.from : 0);
    to = Math.min(info.duration - 0.05, f.to != null ? f.to : info.duration);
    if (!(to > from)) C.fail(`--to must be > --from (clip is ${info.duration.toFixed(2)}s)`);
    const n = Math.max(2, Math.min(12, f.frames || 6));
    frames = [];
    for (let i = 0; i < n; i++) {
      const t = from + ((to - from) * i) / (n - 1);
      frames.push({ file, t, label: `${t.toFixed(1)}s` });
    }
  }
  const base = path.basename(file, path.extname(file));
  const out = path.resolve(f.out || path.join(path.dirname(file), `${base}_peek_${from.toFixed(0)}-${to.toFixed(0)}.png`));
  const fit = resolveFit('auto', info, ratio);
  C.makeStrip({ frames, out, header: `${path.basename(file)} | ${info.width}x${info.height} | ${info.image ? 'still' : `${C.fmtT(from)} - ${C.fmtT(to)} of ${C.fmtT(info.duration)}`} | as ${ratio} ${fit}`, sub: 'pick the exact start time for the shot from these timestamps', tileW, tileH, fit });
  console.log('PEEK ' + out);
}

module.exports = {
  cmdInit, cmdStatus, cmdTtsBatch, cmdShotsInit, cmdShotsCheck, cmdShotsPlan, cmdCaptionsAuto, cmdFinish, cmdPeek,
  splitPhrases,
};
