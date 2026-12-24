#!/usr/bin/env node
/**
 * kokoro-tts.js — local Kokoro-82M text-to-speech, driven from Node. No browser, no Python.
 *
 * Replaces snipsound-tts.js. snipsound's English voices (af_sarah, am_fenrir, bm_george, af_heart, ...)
 * are Kokoro-82M v1.0 running in the browser; this runs the same model + voice packs in Node via
 * kokoro-js (onnxruntime-node under @huggingface/transformers).
 *
 * Install is lazy and happens on first use:
 *   1. runtime  — `npm install kokoro-js` into <home>/runtime if it's not there yet
 *                 (ships the 54 Kokoro voice packs, ~28 MB)
 *   2. model    — onnx-community/Kokoro-82M-v1.0-ONNX, only the precision you ask for
 *                 (q8 ≈ 92 MB default, fp32 ≈ 326 MB), into <home>/models. An existing copy under
 *                 F:\ttsmodels or F:\models is used instead of downloading.
 * Later runs find both on disk and go straight to synthesis.
 *
 * <home> = $VIDMAKER_KOKORO_HOME, else F:\ttsmodels\kokoro (when F:\ttsmodels exists), else
 *          F:\models\kokoro (when F:\models exists), else tools/tts/.kokoro
 *
 * Same CLI as snipsound-tts.js:
 *   node kokoro-tts.js voices [--query TEXT] [--json]
 *   node kokoro-tts.js speak "Hello there." --voice af_heart [--speed 1] [--format wav|mp3-192|...] [-o out.wav] [--json]
 *   node kokoro-tts.js batch jobs.json          # [{"text","out","voice","speed"}] — model loaded once
 *   node kokoro-tts.js install [--dtype q8]     # pre-install runtime + model (optional)
 *   node kokoro-tts.js where                    # print home / runtime / model status
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const KOKORO_JS = "kokoro-js@1.2.1";
const MODEL_ID = "onnx-community/Kokoro-82M-v1.0-ONNX";
const DTYPE_FILE = { fp32: "model.onnx", fp16: "model_fp16.onnx", q8: "model_quantized.onnx", q4: "model_q4.onnx", q4f16: "model_q4f16.onnx" };
const FORMATS = ["wav", "mp3-128", "mp3-192", "mp3-256", "mp3-320", "ogg", "flac", "aac", "m4a"];
const SAMPLE_RATE = 24000;

const HELP = `
kokoro-tts — local Kokoro-82M TTS (Node only, installs itself on first use)

COMMANDS
  voices                 List the Kokoro voices (en-us / en-gb)
  speak <text>           Generate speech (default voice: af_heart)
  batch <jobs.json>      Many lines, model loaded once: [{"text","out","voice","speed"}]
  install                Install the runtime + model now (otherwise done on first speak/batch)
  where                  Show where the runtime and model live and whether they're installed

OPTIONS
  --voice ID             e.g. af_heart, af_sarah, am_fenrir, bm_george
  --speed 1.0            0.5 - 2.0
  --format FMT           ${FORMATS.join(" | ")} (default wav; non-wav needs ffmpeg)
  --dtype q8             Model precision: q8 (default, 92 MB) | fp32 (326 MB, best) | fp16 | q4 | q4f16
                         (or set VIDMAKER_KOKORO_DTYPE)
  -o, --out FILE         Output path
  --query TEXT           voices: substring filter
  --json                 Machine-readable output on stdout
  --verbose              Show install/download progress detail

ENV
  VIDMAKER_KOKORO_HOME   Where runtime + model are installed (default: see 'where')
`;

// ---------------------------------------------------------------------------
// args
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const out = { _: [] };
  const bools = new Set(["verbose", "json", "help", "refresh"]);
  const alias = { o: "out", v: "voice" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h") { out.help = true; continue; }
    if (!a.startsWith("-") || a === "-") { out._.push(a); continue; }
    let body = a.replace(/^--?/, "");
    let val;
    const eq = body.indexOf("=");
    if (eq !== -1) { val = body.slice(eq + 1); body = body.slice(0, eq); }
    const key = body.length === 1 ? alias[body] || body : body.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    if (val === undefined) {
      const next = argv[i + 1];
      if (bools.has(key) || next === undefined || next.startsWith("--")) val = true;
      else { val = next; i++; }
    }
    out[key] = val;
  }
  return out;
}

const log = (m) => process.stderr.write(m + "\n");

// ---------------------------------------------------------------------------
// locations
// ---------------------------------------------------------------------------

function kokoroHome() {
  if (process.env.VIDMAKER_KOKORO_HOME) return resolve(process.env.VIDMAKER_KOKORO_HOME);
  for (const root of ["F:\\ttsmodels", "F:\\models"]) if (existsSync(root)) return join(root, "kokoro");
  return join(HERE, ".kokoro");
}

const HOME = kokoroHome();
const RUNTIME = join(HOME, "runtime");
const MODELS = join(HOME, "models");
const KOKORO_PKG = join(RUNTIME, "node_modules", "kokoro-js", "package.json");

/** A local copy of the model in the requested precision: <root>/onnx-community/Kokoro-82M-v1.0-ONNX/onnx/<file>.
 *  Checks our own model dir first, then pre-existing model folders on F:. Returns the root or null. */
function findLocalModel(dtype) {
  const file = DTYPE_FILE[dtype];
  const roots = [MODELS, "F:\\ttsmodels", "F:\\models", "F:\\ttsmodels\\kokoro\\models", "F:\\models\\kokoro\\models"];
  for (const root of roots) {
    const dir = join(root, ...MODEL_ID.split("/"));
    if (existsSync(join(dir, "onnx", file)) && existsSync(join(dir, "config.json")) && existsSync(join(dir, "tokenizer.json"))) return root;
  }
  return null;
}

// ---------------------------------------------------------------------------
// lazy install
// ---------------------------------------------------------------------------

function runtimeInstalled() {
  return existsSync(KOKORO_PKG);
}

function ensureRuntime({ verbose }) {
  if (runtimeInstalled()) return false;
  mkdirSync(RUNTIME, { recursive: true });
  const pj = join(RUNTIME, "package.json");
  if (!existsSync(pj)) writeFileSync(pj, JSON.stringify({ name: "vidmaker-kokoro-runtime", private: true, type: "module" }, null, 2));
  log(`kokoro: runtime not installed — npm install ${KOKORO_JS} into ${RUNTIME} (one time)…`);
  // npm is npm.cmd on Windows, which needs a shell; pass one fixed command string (no user input in it)
  const cmd = `npm install ${KOKORO_JS} --no-audit --no-fund --loglevel ${verbose ? "info" : "error"}`;
  const r = spawnSync(cmd, { cwd: RUNTIME, stdio: ["ignore", "inherit", "inherit"], shell: true });
  if (r.status !== 0 || !runtimeInstalled()) throw new Error(`npm install ${KOKORO_JS} failed (exit ${r.status})`);
  log("kokoro: runtime installed");
  return true;
}

async function importRuntime() {
  const req = (p) => import(pathToFileURL(p).href);
  const kokoroDir = dirname(KOKORO_PKG);
  const kokoro = await req(join(kokoroDir, JSON.parse(readFileSync(KOKORO_PKG, "utf8")).exports.node.import));
  // the exact transformers.js instance kokoro-js resolves, so env settings apply to it
  const tfPkgDir = join(RUNTIME, "node_modules", "@huggingface", "transformers");
  const tfPkg = JSON.parse(readFileSync(join(tfPkgDir, "package.json"), "utf8"));
  const tfEntry = tfPkg.exports?.node?.import?.default || tfPkg.exports?.node?.import || tfPkg.module || tfPkg.main;
  const tf = await req(join(tfPkgDir, typeof tfEntry === "string" ? tfEntry : "dist/transformers.node.mjs"));
  return { KokoroTTS: kokoro.KokoroTTS, env: tf.env };
}

function resolveDtype(opts) {
  const d = String(opts.dtype || process.env.VIDMAKER_KOKORO_DTYPE || "q8");
  if (!DTYPE_FILE[d]) throw new Error(`--dtype must be one of ${Object.keys(DTYPE_FILE).join(", ")}`);
  return d;
}

/** Install runtime if missing, point transformers.js at a local model or our cache dir, load the model. */
async function loadKokoro(opts) {
  const dtype = resolveDtype(opts);
  const installedRuntime = ensureRuntime(opts);
  const { KokoroTTS, env } = await importRuntime();

  const local = findLocalModel(dtype);
  mkdirSync(MODELS, { recursive: true });
  env.cacheDir = MODELS;
  if (local) {
    env.localModelPath = local + (local.endsWith("\\") || local.endsWith("/") ? "" : "/");
    env.allowLocalModels = true;
    env.allowRemoteModels = false;
  } else {
    env.allowRemoteModels = true;
    log(`kokoro: model ${MODEL_ID} (${dtype}, ${DTYPE_FILE[dtype]}) not on disk — downloading once into ${MODELS}…`);
  }

  let lastPct = -10;
  const progress = local ? undefined : (p) => {
    if (p.status === "progress" && p.file?.endsWith(".onnx") && p.total) {
      const pct = Math.floor((p.loaded / p.total) * 100);
      if (pct >= lastPct + 10) { lastPct = pct; log(`kokoro: downloading ${p.file} ${pct}% of ${(p.total / 1e6).toFixed(0)} MB`); }
    } else if (opts.verbose && p.status === "done") log(`kokoro: fetched ${p.file}`);
  };

  const t0 = Date.now();
  const tts = await KokoroTTS.from_pretrained(MODEL_ID, { dtype, device: "cpu", progress_callback: progress });
  const where = local ? `local ${join(local, ...MODEL_ID.split("/"))}` : `downloaded to ${MODELS}`;
  log(`kokoro: model ready (${dtype}, ${where}, ${((Date.now() - t0) / 1000).toFixed(1)}s)`);
  return { tts, dtype, installedRuntime, modelSource: local ? "local" : "downloaded" };
}

// ---------------------------------------------------------------------------
// synthesis
// ---------------------------------------------------------------------------

/** Kokoro takes ~510 phoneme tokens per call; split long text into sentence chunks under ~350 chars. */
function chunkText(text) {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= 350) return [clean];
  const sentences = clean.match(/[^.!?…]+[.!?…]+["')\]]*\s*|[^.!?…]+$/g) || [clean];
  const chunks = [];
  let cur = "";
  for (const s of sentences) {
    if ((cur + s).length > 350 && cur) { chunks.push(cur.trim()); cur = ""; }
    if (s.length > 350) {
      // a run-on sentence: break on commas / spaces
      let rest = s;
      while (rest.length > 350) {
        let cut = rest.lastIndexOf(", ", 350);
        if (cut < 100) cut = rest.lastIndexOf(" ", 350);
        if (cut < 1) cut = 350;
        chunks.push(rest.slice(0, cut + 1).trim());
        rest = rest.slice(cut + 1);
      }
      cur += rest;
    } else cur += s;
  }
  if (cur.trim()) chunks.push(cur.trim());
  return chunks;
}

async function synth(tts, text, voice, speed) {
  if (!Object.hasOwn(tts.voices, voice)) throw new Error(`unknown voice "${voice}" (run: node kokoro-tts.js voices)`);
  const parts = [];
  let sr = SAMPLE_RATE;
  for (const chunk of chunkText(text)) {
    const audio = await tts.generate(chunk, { voice, speed: speed ?? 1 });
    sr = audio.sampling_rate || sr;
    parts.push(audio.audio);
    parts.push(new Float32Array(Math.round(sr * 0.12))); // short breath between chunks
  }
  if (parts.length > 1) parts.pop();
  const len = parts.reduce((n, p) => n + p.length, 0);
  const pcm = new Float32Array(len);
  let o = 0;
  for (const p of parts) { pcm.set(p, o); o += p.length; }
  return { pcm, sampleRate: sr, seconds: len / sr };
}

function wavBuffer(pcm, sampleRate) {
  const buf = Buffer.alloc(44 + pcm.length * 2);
  buf.write("RIFF", 0); buf.writeUInt32LE(36 + pcm.length * 2, 4); buf.write("WAVE", 8);
  buf.write("fmt ", 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24); buf.writeUInt32LE(sampleRate * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write("data", 36); buf.writeUInt32LE(pcm.length * 2, 40);
  for (let i = 0; i < pcm.length; i++) buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, pcm[i])) * 32767), 44 + i * 2);
  return buf;
}

function writeAudio(outPath, { pcm, sampleRate }, format) {
  mkdirSync(dirname(outPath), { recursive: true });
  const wav = wavBuffer(pcm, sampleRate);
  if (format === "wav") { writeFileSync(outPath, wav); return; }
  const codec = {
    "mp3-128": ["-c:a", "libmp3lame", "-b:a", "128k"], "mp3-192": ["-c:a", "libmp3lame", "-b:a", "192k"],
    "mp3-256": ["-c:a", "libmp3lame", "-b:a", "256k"], "mp3-320": ["-c:a", "libmp3lame", "-b:a", "320k"],
    ogg: ["-c:a", "libvorbis", "-q:a", "6"], flac: ["-c:a", "flac"], aac: ["-c:a", "aac", "-b:a", "192k"], m4a: ["-c:a", "aac", "-b:a", "192k"],
  }[format];
  const r = spawnSync("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", "-f", "wav", "-i", "pipe:0", ...codec, outPath], { input: wav });
  if (r.status !== 0) throw new Error(`ffmpeg encode to ${format} failed: ${String(r.stderr || "").trim() || "is ffmpeg on PATH?"}`);
}

const extFor = (format) => (format.startsWith("mp3") ? "mp3" : format);

// ---------------------------------------------------------------------------
// commands
// ---------------------------------------------------------------------------

async function commandVoices(opts) {
  ensureRuntime(opts);
  const { KokoroTTS } = await importRuntime();
  const all = Object.getOwnPropertyDescriptor(KokoroTTS.prototype, "voices").get.call({});
  const q = opts.query && String(opts.query).toLowerCase();
  const lang = opts.lang && String(opts.lang).toLowerCase();
  const rows = Object.entries(all)
    .map(([id, v]) => ({ id, name: v.name, language: v.language, gender: v.gender, grade: v.overallGrade, engine: "kokoro" }))
    .filter((v) => (!lang || v.language.startsWith(lang)) && (!q || `${v.id} ${v.name} ${v.language} ${v.gender}`.toLowerCase().includes(q)));
  if (opts.json) { process.stdout.write(JSON.stringify(rows, null, 2) + "\n"); return; }
  process.stdout.write(`  ${rows.length} Kokoro voices\n\n  id            name        lang   gender  grade\n`);
  for (const v of rows) process.stdout.write(`  ${v.id.padEnd(13)} ${String(v.name).padEnd(11)} ${v.language.padEnd(6)} ${v.gender.padEnd(7)} ${v.grade}\n`);
  process.stdout.write(`\n  usage: node kokoro-tts.js speak "text" --voice <id>\n`);
}

async function commandSpeak(opts) {
  const text = opts._.slice(1).join(" ").trim();
  if (!text) throw new Error('speak needs text: node kokoro-tts.js speak "hello there"');
  const voice = String(opts.voice || "af_heart");
  const format = String(opts.format || "wav");
  if (!FORMATS.includes(format)) throw new Error(`--format must be one of ${FORMATS.join(", ")}`);
  const speed = opts.speed != null ? Number(opts.speed) : 1;
  const started = Date.now();
  const k = await loadKokoro(opts);
  const audio = await synth(k.tts, text, voice, speed);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const outPath = resolve(opts.out ? String(opts.out) : `kokoro-${voice}-${stamp}.${extFor(format)}`);
  writeAudio(outPath, audio, format);
  const bytes = statSync(outPath).size;
  const elapsed = (Date.now() - started) / 1000;
  if (opts.json) {
    process.stdout.write(JSON.stringify({
      voice: { id: voice, engine: "kokoro" }, format: extFor(format), file: outPath, bytes,
      audioSeconds: +audio.seconds.toFixed(2), elapsedSeconds: +elapsed.toFixed(1),
      dtype: k.dtype, model: k.modelSource, runtimeInstalledNow: k.installedRuntime,
    }, null, 2) + "\n");
    return;
  }
  process.stdout.write(`  voice    ${voice} (kokoro ${k.dtype})\n  file     ${outPath}\n  audio    ${audio.seconds.toFixed(2)}s · ${(bytes / 1024).toFixed(0)} KB · ${extFor(format)}\n  elapsed  ${elapsed.toFixed(1)}s\n`);
}

async function commandBatch(opts) {
  const jobsFile = opts._[1];
  if (!jobsFile) throw new Error("batch needs a jobs file: node kokoro-tts.js batch jobs.json");
  const jobs = JSON.parse(readFileSync(resolve(String(jobsFile)), "utf8").replace(/^\uFEFF/, ""));
  if (!Array.isArray(jobs) || !jobs.length) throw new Error("jobs file must be a non-empty JSON array");
  const k = await loadKokoro(opts);
  let failed = 0;
  for (let i = 0; i < jobs.length; i++) {
    const job = jobs[i];
    const label = `TTS ${i + 1}/${jobs.length}`;
    const started = Date.now();
    try {
      const outPath = resolve(String(job.out));
      const ext = outPath.split(".").pop().toLowerCase();
      const format = ext === "mp3" ? "mp3-192" : FORMATS.includes(ext) ? ext : "wav";
      const audio = await synth(k.tts, String(job.text), String(job.voice || "af_heart"), job.speed ?? 1);
      writeAudio(outPath, audio, format);
      process.stdout.write(`${label} ok ${audio.seconds.toFixed(2)}s audio, ${((Date.now() - started) / 1000).toFixed(1)}s -> ${outPath}\n`);
    } catch (err) {
      failed++;
      process.stdout.write(`${label} FAIL ${String(err.message).slice(0, 300)}\n`);
    }
  }
  if (failed) process.exitCode = 1;
}

async function commandInstall(opts) {
  await loadKokoro(opts);
  process.stdout.write(`  kokoro installed: runtime ${RUNTIME}\n  model ${findLocalModel(resolveDtype(opts)) || MODELS}\n`);
}

function commandWhere(opts) {
  const dtype = resolveDtype(opts);
  const local = findLocalModel(dtype);
  const info = { home: HOME, runtime: RUNTIME, runtimeInstalled: runtimeInstalled(), modelDir: MODELS, dtype, modelOnDisk: local ? join(local, ...MODEL_ID.split("/")) : null };
  if (opts.json) { process.stdout.write(JSON.stringify(info, null, 2) + "\n"); return; }
  for (const [kk, v] of Object.entries(info)) process.stdout.write(`  ${kk.padEnd(16)} ${v ?? "(not downloaded yet)"}\n`);
}

// ---------------------------------------------------------------------------

const opts = parseArgs(process.argv.slice(2));
const command = opts._[0];
try {
  if (!command || opts.help || command === "help") process.stdout.write(HELP);
  else if (command === "voices") await commandVoices(opts);
  else if (command === "speak") await commandSpeak(opts);
  else if (command === "batch") await commandBatch(opts);
  else if (command === "install") await commandInstall(opts);
  else if (command === "where") commandWhere(opts);
  else { process.stderr.write(`  unknown command "${command}"\n${HELP}`); process.exitCode = 1; }
} catch (err) {
  process.stderr.write(`\n  error: ${err.message}\n`);
  process.exitCode = 1;
}
