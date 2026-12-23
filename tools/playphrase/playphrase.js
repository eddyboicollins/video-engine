#!/usr/bin/env node
/**
 * playphrase.js — zero-dependency CLI for PlayPhrase.me movie/TV phrase clips.
 *
 * PlayPhrase returns short pre-cut movie/TV clips in which the searched phrase is
 * spoken, with the original scene audio already synced to the picture. That makes
 * it a literal visual + voice source for "say this phrase" videos without TTS.
 *
 * How it works:
 *   - PlayPhrase bot-protection rejects plain HTTP clients ("Old page, reload"),
 *     so `search` drives a real headless Brave/Chrome/Edge over raw CDP, opens
 *     https://www.playphrase.me/#/search?q=<phrase>&language=<lang>, and reads the
 *     page's own JSON response from /api/v1/phrases/search (no login, no API key).
 *   - Every result carries a signed Wasabi/S3 `video-url` that expires 15 minutes
 *     after the search. `search --dir/--slug` downloads immediately; `get` uses
 *     fresh cached URLs and automatically re-runs the phrase query for stale ones.
 *
 * Node >= 22 (uses global WebSocket + fetch). No npm install.
 *
 * Quick start (run from the vidmaker root):
 *   npm run playphrase:search -- -q "listen carefully" --out results.jsonl
 *   npm run playphrase:search -- -q "break a leg" -q "you can do it" --slug my-video --pick 1
 *   npm run playphrase:get -- 671831a8ae9fb1315a8187d6 --slug my-video
 *   node tools/playphrase/playphrase.js --help
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const C = require("../lib/common.js");

const TOOL_DIR = dirname(fileURLToPath(import.meta.url));
const SITE = "https://www.playphrase.me";
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const VERSION = "1.0.0";
const CACHE_FILE = join(TOOL_DIR, ".cache", "records.json");
const BROWSER_ROOT = join(TOOL_DIR, ".browser");
const CACHE_MAX = 500;
const URL_SAFETY_MS = 30_000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const camel = (s) => s.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
const round = (n, d = 3) => {
  const f = 10 ** d;
  return Math.round(n * f) / f;
};

// ---------------------------------------------------------------------------
// CDP (minimal Chrome DevTools Protocol client, launches a headless browser)
// ---------------------------------------------------------------------------
const BROWSERS = [
  process.env.BROWSER_PATH,
  "C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe",
  "C:\\Program Files (x86)\\BraveSoftware\\Brave-Browser\\Application\\brave.exe",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
].filter(Boolean);

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.handlers = new Map();
    ws.onmessage = (ev) => {
      let msg;
      try {
        msg = JSON.parse(typeof ev.data === "string" ? ev.data : ev.data.toString());
      } catch {
        return;
      }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`${msg.error.message} (${msg.error.code})`));
        else resolve(msg.result);
      } else if (msg.method) {
        for (const h of this.handlers.get(msg.method) || []) h(msg.params || {});
      }
    };
    ws.onerror = () => {};
  }
  static async connect(wsUrl) {
    const ws = new WebSocket(wsUrl);
    await Promise.race([
      new Promise((res, rej) => {
        ws.onopen = res;
        ws.onerror = (e) => rej(new Error("DevTools ws error: " + (e?.message || "?")));
      }),
      sleep(15000).then(() => {
        throw new Error("DevTools ws handshake timed out");
      }),
    ]);
    return new CDP(ws);
  }
  on(method, fn) {
    if (!this.handlers.has(method)) this.handlers.set(method, []);
    this.handlers.get(method).push(fn);
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression, { awaitPromise = true, timeoutMs = 120000 } = {}) {
    const call = this.send("Runtime.evaluate", { expression, awaitPromise, returnByValue: true, userGesture: true });
    if (!timeoutMs) return call;
    return Promise.race([
      call,
      sleep(timeoutMs).then(() => {
        throw new Error(`eval timed out after ${timeoutMs / 1000}s`);
      }),
    ]);
  }
  async value(expression, opts) {
    const r = await this.eval(expression, opts);
    if (r.exceptionDetails) {
      throw new Error("page exception: " + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
    }
    return r.result?.value;
  }
  close() {
    try {
      this.ws.close();
    } catch {}
  }
}

let activeBrowser = null;
function killBrowser(b) {
  if (!b) return;
  try {
    b.cdp.close();
  } catch {}
  try {
    b.child.kill();
  } catch {}
  if (activeBrowser === b) activeBrowser = null;
}
process.on("exit", () => killBrowser(activeBrowser));

async function launchBrowser({ profile = "search", width = 540, height = 960, headless = true } = {}) {
  const bin = BROWSERS.find((p) => existsSync(p));
  if (!bin) throw new Error("no Brave/Chrome/Edge browser found (set BROWSER_PATH to the executable)");
  const profileDir = join(BROWSER_ROOT, profile);
  await mkdir(profileDir, { recursive: true });
  const portFile = join(profileDir, "DevToolsActivePort");
  try {
    const [port] = (await readFile(portFile, "utf8")).split("\n");
    const probe = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1000) }).catch(() => null);
    if (!probe?.ok) await rm(portFile, { force: true });
  } catch {}
  const args = [
    ...(headless ? ["--headless=new"] : []),
    "--remote-debugging-port=0",
    "--remote-allow-origins=*",
    "--remote-debugging-address=127.0.0.1",
    `--user-data-dir=${profileDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding",
    "--disable-backgrounding-occluded-windows",
    "--mute-audio",
    `--window-size=${width},${height}`,
    "--hide-scrollbars",
    "about:blank",
  ];
  const child = spawn(bin, args, { stdio: "ignore", windowsHide: true });
  let port = null;
  for (let i = 0; i < 300; i++) {
    try {
      const txt = await readFile(portFile, "utf8");
      const first = txt.split("\n")[0].trim();
      if (first) {
        port = Number(first);
        break;
      }
    } catch {}
    await sleep(100);
  }
  if (!port) {
    child.kill();
    throw new Error("browser did not expose a DevTools port");
  }
  let page = null;
  for (let i = 0; i < 300 && !page; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      page = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
    } catch {}
    if (!page) await sleep(150);
  }
  if (!page) {
    child.kill();
    throw new Error("browser did not expose a page target");
  }
  const cdp = await CDP.connect(page.webSocketDebuggerUrl);
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  await cdp.send("Network.enable");
  await cdp.send("Network.setUserAgentOverride", { userAgent: UA, acceptLanguage: "en-US,en;q=0.9", platform: "Win32" });
  await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
    source: `Object.defineProperty(navigator,'webdriver',{get:()=>false}); Object.defineProperty(navigator,'languages',{get:()=>['en-US','en']});`,
  });
  await cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 600 });
  const browser = { child, port, cdp, bin, profileDir };
  activeBrowser = browser;
  return browser;
}

async function goto(cdp, url, { waitMs = 0, timeoutMs = 30000 } = {}) {
  await cdp.send("Page.navigate", { url });
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    let state = "";
    try {
      state = await cdp.value("document.readyState", { timeoutMs: 3000 });
    } catch {}
    if (state === "complete") break;
    await sleep(150);
  }
  if (waitMs) await sleep(waitMs);
}

// ---------------------------------------------------------------------------
// PlayPhrase search session: sniff the page's own /api/v1/phrases/search JSON
// ---------------------------------------------------------------------------
function searchPageUrl(query, language = "en") {
  return `${SITE}/#/search?q=${encodeURIComponent(query)}&language=${encodeURIComponent(language)}`;
}

function urlQuery(url) {
  try {
    return (new URL(url).searchParams.get("q") || "").trim().toLowerCase();
  } catch {
    return "";
  }
}

class SearchSession {
  constructor(browser) {
    this.browser = browser;
    this.cdp = browser.cdp;
    this.responses = new Map(); // requestId -> { requestId, url, status, finished, failed }
    this.cdp.on("Network.responseReceived", (p) => {
      const url = p.response?.url || "";
      if (!/\/api\/v1\/phrases\/search\b/.test(url)) return;
      this.responses.set(p.requestId, {
        requestId: p.requestId,
        url,
        status: p.response?.status || 0,
        finished: false,
        failed: false,
      });
    });
    this.cdp.on("Network.loadingFinished", (p) => {
      const r = this.responses.get(p.requestId);
      if (r) r.finished = true;
    });
    this.cdp.on("Network.loadingFailed", (p) => {
      const r = this.responses.get(p.requestId);
      if (r) r.failed = true;
    });
  }

  async waitFor(q, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    let candidate = null;
    while (Date.now() < deadline) {
      for (const r of this.responses.values()) {
        if (r.failed) continue;
        if (urlQuery(r.url) !== q) continue;
        if (r.finished) return r;
        if (!candidate) candidate = r;
      }
      await sleep(120);
    }
    return candidate; // maybe unfinished — getBody below will retry briefly
  }

  async getBody(requestId) {
    let lastErr = null;
    for (let i = 0; i < 12; i++) {
      try {
        const r = await this.cdp.send("Network.getResponseBody", { requestId });
        return r.base64Encoded ? Buffer.from(r.body, "base64").toString("utf8") : r.body;
      } catch (e) {
        lastErr = e;
        await sleep(200);
      }
    }
    throw lastErr || new Error("could not read response body");
  }

  /** Search one phrase; retries once with a hard reload on failure. */
  async search(query, language = "en", { timeoutMs = 15000 } = {}) {
    const q = query.trim().toLowerCase();
    let lastErr = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      this.responses.clear();
      if (attempt === 0) {
        await goto(this.cdp, searchPageUrl(query, language), { waitMs: 0, timeoutMs: 30000 });
      } else {
        await this.cdp.send("Page.reload", { ignoreCache: true }).catch(() => {});
        await sleep(300);
      }
      const entry = await this.waitFor(q, timeoutMs);
      if (!entry) {
        lastErr = new Error(`no /api/v1/phrases/search response within ${timeoutMs / 1000}s`);
        continue;
      }
      try {
        const text = await this.getBody(entry.requestId);
        if (entry.status && entry.status >= 400) {
          throw new Error(`PlayPhrase API HTTP ${entry.status}: ${text.slice(0, 80).trim()}`);
        }
        return JSON.parse(text);
      } catch (e) {
        lastErr = e;
      }
    }
    throw lastErr || new Error("search failed");
  }
}

// ---------------------------------------------------------------------------
// Record normalization
// ---------------------------------------------------------------------------
function parseMovie(info) {
  const s = String(info || "").trim();
  const m = s.match(/^(.*?)\s*\((\d{4})\)\s*(?:\[([0-9:]+)\])?$/);
  if (!m) return { title: s || null, year: null, timestamp: null };
  return { title: m[1].trim(), year: Number(m[2]), timestamp: m[3] || null };
}

/** Signed Wasabi/S3 URL expiry (epoch ms) parsed from X-Amz-Date + X-Amz-Expires. */
function urlExpiresAt(u) {
  try {
    const sp = new URL(u).searchParams;
    const d = sp.get("X-Amz-Date");
    const exp = Number(sp.get("X-Amz-Expires"));
    const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(d || "");
    if (!m || !Number.isFinite(exp)) return null;
    return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) + exp * 1000;
  } catch {
    return null;
  }
}

function normalizePhrase(ph, { query, language = "en", rank = 0 } = {}) {
  const vi = ph["video-info"] || {};
  const mv = parseMovie(vi.info);
  const startMs = Number.isFinite(ph.start) ? ph.start : null;
  const endMs = Number.isFinite(ph.end) ? ph.end : null;
  const videoUrl = ph["video-url"] || null;
  const exp = videoUrl ? urlExpiresAt(videoUrl) : null;
  return {
    id: ph.id || null,
    query: query ?? null,
    language,
    rank,
    text: ph.text || "",
    words: (ph.words || []).map((w) => ({
      text: w.text,
      start: w.start,
      end: w.end,
      index: w.index,
      searched: !!w["searched?"],
    })),
    duration: startMs != null && endMs != null ? round((endMs - startMs) / 1000, 3) : null,
    startMs,
    endMs,
    movie: vi.info || null,
    title: mv.title || null,
    year: mv.year,
    timestamp: mv.timestamp || null,
    imdb: vi.imdb || null,
    sourceUrl: vi["source-url"] || null,
    pageUrl: query != null ? searchPageUrl(query, language) : null,
    downloadFileName: ph["download-file-name"] || null,
    videoUrl,
    videoDownloadUrl: ph["video-download-url"] || null,
    urlExpiresAt: exp ? new Date(exp).toISOString() : null,
  };
}

function urlRecord(u) {
  let base = "clip.mp4";
  try {
    base = basename(new URL(u).pathname) || base;
  } catch {}
  if (!/\.[a-z0-9]{2,5}$/i.test(base)) base += ".mp4";
  const exp = urlExpiresAt(u);
  return {
    id: null,
    query: null,
    language: null,
    rank: null,
    text: "",
    words: [],
    duration: null,
    startMs: null,
    endMs: null,
    movie: null,
    title: null,
    year: null,
    timestamp: null,
    imdb: null,
    sourceUrl: null,
    pageUrl: SITE + "/",
    downloadFileName: base,
    videoUrl: u,
    videoDownloadUrl: u,
    urlExpiresAt: exp ? new Date(exp).toISOString() : null,
  };
}

function urlExpiryMs(rec) {
  if (rec.urlExpiresAt) {
    const t = Date.parse(rec.urlExpiresAt);
    if (Number.isFinite(t)) return t;
  }
  return rec.videoUrl ? urlExpiresAt(rec.videoUrl) : null;
}

function isFresh(rec) {
  if (!rec || !rec.videoUrl) return false;
  const exp = urlExpiryMs(rec);
  if (exp == null) return true; // unknown signing scheme — just try it
  return exp > Date.now() + URL_SAFETY_MS;
}

const normText = (s) =>
  String(s || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

// ---------------------------------------------------------------------------
// Record cache (tools/playphrase/.cache/records.json) keyed by phrase id
// ---------------------------------------------------------------------------
async function loadCache() {
  try {
    const j = JSON.parse(await readFile(CACHE_FILE, "utf8"));
    if (j && j.records && typeof j.records === "object") return j.records;
  } catch {}
  return {};
}

async function saveCache(records) {
  const entries = Object.values(records)
    .filter((r) => r && r.id)
    .sort((a, b) => String(b.cachedAt || "").localeCompare(String(a.cachedAt || "")))
    .slice(0, CACHE_MAX);
  const out = { updated: new Date().toISOString(), records: Object.fromEntries(entries.map((r) => [r.id, r])) };
  await mkdir(dirname(CACHE_FILE), { recursive: true });
  await writeFile(CACHE_FILE, JSON.stringify(out, null, 2));
}

function remember(records, list, query) {
  const now = new Date().toISOString();
  for (const r of list) {
    if (!r || !r.id) continue;
    const prev = records[r.id] || {};
    const rec = { ...prev, ...r, query: r.query ?? query ?? prev.query ?? null, cachedAt: now };
    delete rec.file;
    records[r.id] = rec;
  }
}

// ---------------------------------------------------------------------------
// Download helpers
// ---------------------------------------------------------------------------
function slugify(s, max = 52) {
  return String(s || "")
    .toLowerCase()
    .replace(/['\u2019]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, max)
    .replace(/-+$/g, "");
}

function fileNameFor(rec, { name = null, index = null } = {}) {
  const src = rec.downloadFileName || "";
  const ext = (extname(src) || ".mp4").toLowerCase().replace(/^\./, "") || "mp4";
  const base =
    name != null && name !== ""
      ? slugify(name)
      : slugify(src ? src.replace(/\.[a-z0-9]+$/i, "") : rec.text || "clip") || "clip";
  const id8 = rec.id ? String(rec.id).replace(/[^a-z0-9]/gi, "").slice(0, 8) : "";
  const suffix = id8 && !base.toLowerCase().includes(id8) ? "_" + id8 : "";
  const idx = index != null ? `_${index}` : "";
  return `pp_${base}${suffix}${idx}.${ext}`;
}

async function downloadRecord(rec, dir, { overwrite = false, name = null, index = null } = {}) {
  if (!rec || !rec.videoUrl) throw new Error("record has no video-url");
  const file = join(dir, fileNameFor(rec, { name, index }));
  if (!overwrite) {
    try {
      const st = statSync(file);
      if (st.size > 0) return { file, skipped: true, bytes: st.size };
    } catch {}
  }
  const res = await fetch(rec.videoUrl, {
    headers: { "user-agent": UA, accept: "*/*", referer: SITE + "/" },
    redirect: "follow",
    signal: AbortSignal.timeout(180_000),
  });
  if (!res.ok || !res.body) {
    const err = new Error(`HTTP ${res.status}${res.statusText ? " " + res.statusText : ""}`);
    err.status = res.status;
    throw err;
  }
  await mkdir(dir, { recursive: true });
  const tmp = file + ".part";
  try {
    await pipeline(Readable.fromWeb(res.body), createWriteStream(tmp));
    await rename(tmp, file);
  } catch (e) {
    await rm(tmp, { force: true }).catch(() => {});
    throw e;
  }
  const st = statSync(file);
  if (st.size < 1024) {
    await rm(file, { force: true }).catch(() => {});
    throw new Error(`downloaded file is too small (${st.size} bytes)`);
  }
  return { file, skipped: false, bytes: st.size };
}

function ffprobe(file) {
  const r = spawnSync(
    "ffprobe",
    ["-v", "error", "-show_entries", "format=duration:stream=codec_type,codec_name,width,height,r_frame_rate", "-of", "json", file],
    { encoding: "utf8" }
  );
  if (r.error || r.status !== 0) return null;
  try {
    const j = JSON.parse(r.stdout || "{}");
    const streams = j.streams || [];
    const v = streams.find((s) => s.codec_type === "video") || {};
    const a = streams.find((s) => s.codec_type === "audio");
    let fps = null;
    if (v.r_frame_rate) {
      const [n, d] = String(v.r_frame_rate).split("/").map(Number);
      if (d) fps = n / d;
    }
    return {
      duration: parseFloat(j.format?.duration) || 0,
      width: v.width || 0,
      height: v.height || 0,
      fps,
      hasAudio: !!a,
      vcodec: v.codec_name || null,
      acodec: a?.codec_name || null,
    };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Argument parsing + shared helpers
// ---------------------------------------------------------------------------
const HELP = `
playphrase — PlayPhrase.me movie/TV phrase clips: search + download (original scene audio)

A phrase search returns short pre-cut movie/TV clips in which the phrase is spoken,
with the original dialogue audio already synced to the picture (no TTS needed).

USAGE
  node playphrase.js search -q "PHRASE" [-q "PHRASE" ...] [options]
  node playphrase.js get <id|video-url> [<id|video-url> ...] (--dir DIR | --slug PROJECT) [options]

SEARCH OPTIONS
  -q, --query PHRASE    Phrase to search (repeat -q for several phrases in one browser session)
  --limit N             Max results kept per phrase (default 10; the free tier returns 5)
  --language CODE       Phrase language (default en)
  --out FILE            Write records to FILE (.jsonl default, .json = array)
  --format jsonl|json   Output format when --out has no recognised extension
  --pretty              Pretty-print JSONL records
  --dir DIR             Download results into DIR (alias: --download DIR)
  --download DIR        Alias of --dir for search
  --slug PROJECT        Download into projects/<PROJECT>/assets/media and log sources.json
  --pick 1,3-5          With --dir/--slug: only download these result ranks per phrase
  --overwrite           Re-download files that already exist
  --profile NAME        Browser profile folder under tools/playphrase/.browser (default search)
  --headed              Show the browser window (debugging)

GET OPTIONS
  <id|video-url>        Phrase id from a search record, or a signed video-url directly
  --dir DIR             Where to save clips (required unless --slug is given)
  --slug PROJECT        Save into projects/<PROJECT>/assets/media + record in sources.json
  --from FILE           Look up ids in a file written by \`search --out FILE\`
  --name LABEL          File name label (single clip: pp_LABEL.mp4)
  --overwrite           Re-download files that already exist
  --profile NAME        Browser profile folder under tools/playphrase/.browser
  --headed              Show the browser window (debugging)

HOW IT WORKS
  PlayPhrase blocks plain HTTP clients, so \`search\` drives a real headless Brave/Chrome/Edge
  over CDP, opens https://www.playphrase.me/#/search?q=..., and reads the page's own
  /api/v1/phrases/search JSON response. No login, no API key.
  Every result carries a signed Wasabi/S3 video-url that expires 15 minutes after the search.
  \`search --dir/--slug\` downloads immediately; \`get\` uses fresh cached URLs and automatically
  re-runs the phrase query for expired ones.
  Record fields: id, query, language, rank, text, words[{text,start,end,searched}], duration,
  startMs, endMs, movie, title, year, timestamp, imdb, sourceUrl, pageUrl, downloadFileName,
  videoUrl, videoDownloadUrl, urlExpiresAt (+ file when downloaded).
  Ids are remembered in tools/playphrase/.cache/records.json.

EXAMPLES
  npm run playphrase:search -- -q "listen carefully" --out results.jsonl
  npm run playphrase:search -- -q "break a leg" -q "you can do it" --slug my-video --pick 1
  npm run playphrase:get -- 671831a8ae9fb1315a8187d6 --slug my-video
  npm run playphrase:get -- 671831a8ae9fb1315a8187d6 --dir projects/my-video/assets/media --from results.jsonl
  node tools/playphrase/playphrase.js get "https://s3.eu-central-1.wasabisys.com/..." --dir ./media
`;

function parseArgs(argv) {
  const out = { _: [] };
  const bools = new Set(["help", "version", "pretty", "overwrite", "headed"]);
  const alias = { q: "query", o: "out", n: "limit", h: "help" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h") {
      out.help = true;
      continue;
    }
    if (!a.startsWith("-") || a === "-") {
      out._.push(a);
      continue;
    }
    let body = a.replace(/^--?/, "");
    let val;
    const eq = body.indexOf("=");
    if (eq !== -1) {
      val = body.slice(eq + 1);
      body = body.slice(0, eq);
    }
    const key = body.length === 1 && alias[body] ? alias[body] : camel(body);
    if (val === undefined) {
      const next = argv[i + 1];
      if (bools.has(key) || next === undefined || next.startsWith("-")) val = true;
      else {
        val = next;
        i++;
      }
    }
    if (key === "query") out.query = [].concat(out.query ?? [], val);
    else if (key in out) out[key] = [].concat(out[key], val);
    else out[key] = val;
  }
  return out;
}

function parsePick(spec) {
  if (spec == null || spec === true) return null;
  const set = new Set();
  for (const part of String(spec).split(",")) {
    const m = part.trim().match(/^(\d+)(?:\s*-\s*(\d+))?$/);
    if (!m) continue;
    const a = Number(m[1]);
    const b = m[2] ? Number(m[2]) : a;
    for (let i = Math.min(a, b); i <= Math.max(a, b); i++) set.add(i);
  }
  return set.size ? set : null;
}

function resolveTarget(opts) {
  const project = opts.slug && opts.slug !== true ? C.requireProject(String(opts.slug)) : null;
  const explicit = opts.dir && opts.dir !== true ? opts.dir : opts.download && opts.download !== true ? opts.download : null;
  const dir = explicit ? resolve(String(explicit)) : project ? project.media : null;
  return { dir, project };
}

function resolveFormat(opts) {
  if (opts.format) return String(opts.format).toLowerCase() === "json" ? "json" : "jsonl";
  if (opts.out && /\.json$/i.test(String(opts.out))) return "json";
  return "jsonl";
}

async function writeRecords(records, { out, format, pretty, log }) {
  const lines =
    format === "json"
      ? JSON.stringify(records, null, 2) + "\n"
      : records.map((r) => (pretty ? JSON.stringify(r, null, 2) : JSON.stringify(r))).join("\n") + (records.length ? "\n" : "");
  if (out && out !== true) {
    await mkdir(dirname(resolve(String(out))), { recursive: true });
    await writeFile(String(out), lines);
    log(`SAVED ${resolve(String(out))}  (${records.length} record(s), ${format})`);
  } else {
    process.stdout.write(lines);
  }
}

async function reportClip(rec, file, { project = null, skipped = false, emit = console.log } = {}) {
  const abs = resolve(file);
  const info = ffprobe(abs);
  emit(`CLIP ${abs}${skipped ? "  (already present, skipped)" : ""}`);
  if (info) {
    const parts = [
      `${info.duration.toFixed(2)}s`,
      `${info.width}x${info.height}`,
      info.fps != null ? `${info.fps.toFixed(2)} fps` : null,
      `audio: ${info.hasAudio ? "yes" : "NO"}`,
    ].filter(Boolean);
    const label = [rec.text, rec.movie].filter(Boolean).join(" — ");
    emit(`     ${parts.join("  ")}${label ? `  "${label}"` : ""}`);
    if (info.duration > 0 && rec.duration != null && Math.abs(info.duration - rec.duration) > 0.5) {
      emit(`     note: file is ${info.duration.toFixed(2)}s, phrase timestamps say ${rec.duration.toFixed(2)}s`);
    }
    if (!info.hasAudio) emit("     WARN no audio stream found in this clip");
  } else {
    emit("     WARN ffprobe could not read the file");
  }
  if (project) {
    const rel = relative(project.assets, abs).split("\\").join("/");
    C.recordSource(project, {
      file: rel,
      type: "playphrase",
      url: rec.pageUrl || rec.sourceUrl || SITE + "/",
      page: rec.sourceUrl || "",
      title: [rec.text, rec.movie].filter(Boolean).join(" — "),
      imdb: rec.imdb || "",
      movie: rec.movie || "",
      text: rec.text || "",
      duration: rec.duration ?? null,
      note: "PlayPhrase.me pre-cut phrase clip — original scene audio, dialogue starts at 0s inside the clip",
    });
    emit(`USE  in shotlist.json: "clip": "${rel}", "start": 0, "source": "${rec.pageUrl || rec.sourceUrl || ""}"`);
  } else {
    emit(`USE  in shotlist.json: "clip": "${abs}", "start": 0, "source": "${rec.pageUrl || rec.sourceUrl || SITE + "/"}"`);
  }
}

// ---------------------------------------------------------------------------
// search
// ---------------------------------------------------------------------------
async function cmdSearch(opts) {
  let queries = (opts.query || []).map((s) => String(s).trim()).filter(Boolean);
  if (!queries.length) {
    const pos = opts._.slice(1);
    if (pos.length) queries = [pos.join(" ").trim()];
  }
  queries = [...new Set(queries)];
  if (!queries.length) throw new Error('search needs a query: -q "phrase" (repeat -q for several phrases)');

  const language = String(opts.language || "en").toLowerCase();
  const limit = opts.limit != null && opts.limit !== true ? Math.max(1, Number(opts.limit) || 1) : 10;
  const format = resolveFormat(opts);
  const target = resolveTarget(opts);
  const dir = target.dir;
  const pick = parsePick(opts.pick);
  const overwrite = !!opts.overwrite;
  const cache = await loadCache();
  const allRecords = [];
  const log = (s = "") => process.stderr.write(s + "\n");
  let queryFailed = 0;
  let downloadFailed = 0;
  let downloaded = 0;

  log(`searching ${queries.length} phrase(s) in headless browser (profile "${opts.profile || "search"}", language ${language}) ...`);
  const browser = await launchBrowser({ profile: String(opts.profile || "search"), headless: !opts.headed });
  try {
    const session = new SearchSession(browser);
    for (const query of queries) {
      let json;
      try {
        json = await session.search(query, language);
      } catch (e) {
        queryFailed++;
        log(`\n=== ${query} === ERROR: ${e.message}`);
        continue;
      }
      const phrases = Array.isArray(json.phrases) ? json.phrases : [];
      const kept = phrases.slice(0, limit).map((ph, i) => normalizePhrase(ph, { query, language, rank: i + 1 }));
      log(`\n=== ${query} === ${kept.length} shown / ${json.count ?? "?"} matches (language ${language})`);
      for (const r of kept) {
        const dur = r.duration != null ? r.duration.toFixed(2) + "s" : "?s";
        log(`  ${String(r.rank).padStart(2)}. [${dur}] ${r.text}  — ${r.movie || "?"}  id=${r.id}`);
      }
      if (!kept.length) log("  (no results)");
      remember(cache, kept, query);

      if (dir) {
        const chosen = pick ? kept.filter((r) => pick.has(r.rank)) : kept;
        if (pick && !chosen.length && kept.length) {
          log(`  WARN --pick ${opts.pick} matched none of ranks 1..${kept.length} for "${query}"`);
        }
        for (const r of chosen) {
          try {
            const res = await downloadRecord(r, dir, { overwrite });
            r.file = res.file;
            downloaded++;
            log("");
            await reportClip(r, res.file, { project: target.project, skipped: res.skipped, emit: log });
          } catch (e) {
            downloadFailed++;
            log(`  ! download ${r.id}: ${e.message}`);
          }
        }
      }
      allRecords.push(...kept);
    }
  } finally {
    killBrowser(browser);
  }

  await saveCache(cache);
  log("");
  await writeRecords(allRecords, { out: opts.out, format, pretty: !!opts.pretty, log });
  if (dir && downloaded) log("NEXT  shotlist.json: use the printed USE lines (clip path, start 0, source pageUrl).");
  if (!dir && allRecords.length && !opts.out) {
    log("NEXT  download: npm run playphrase:get -- <id> [<id>...] --dir DIR | --slug PROJECT  (or pass --out FILE and --from FILE)");
  }
  log(
    `DONE  ${queries.length - queryFailed}/${queries.length} phrase(s), ${allRecords.length} result(s)` +
      (dir ? `, ${downloaded} clip(s) in ${dir}` : "") +
      (queryFailed + downloadFailed ? `, ${queryFailed + downloadFailed} error(s)` : "")
  );
  return queryFailed + downloadFailed ? 1 : 0;
}

// ---------------------------------------------------------------------------
// get
// ---------------------------------------------------------------------------
/** Refresh expired records by re-running their phrase query; returns how many now have fresh URLs. */
async function refreshTargets(targets, cache, { profile = "search", headed = false } = {}) {
  const groups = new Map();
  for (const t of targets) {
    const rec = t.rec;
    if (!rec || !rec.query) continue;
    const lang = rec.language || "en";
    const key = lang + "\u0000" + rec.query;
    if (!groups.has(key)) groups.set(key, { query: rec.query, language: lang, targets: [] });
    groups.get(key).targets.push(t);
  }
  if (!groups.size) return 0;
  let refreshed = 0;
  console.log(`refreshing ${targets.length} expired signed URL(s) via ${groups.size} phrase query(ies) in headless browser ...`);
  const browser = await launchBrowser({ profile: String(profile), headless: !headed });
  try {
    const session = new SearchSession(browser);
    for (const g of groups.values()) {
      let json;
      try {
        json = await session.search(g.query, g.language);
      } catch (e) {
        console.log(`WARN  could not refresh "${g.query}": ${e.message}`);
        continue;
      }
      const phrases = Array.isArray(json.phrases) ? json.phrases : [];
      const recs = phrases.map((ph, i) => normalizePhrase(ph, { query: g.query, language: g.language, rank: i + 1 }));
      remember(cache, recs, g.query);
      for (const t of g.targets) {
        const old = t.rec;
        let fresh = recs.find((r) => r.id === t.id);
        if (!fresh) fresh = recs.find((r) => normText(r.text) === normText(old.text) && (!old.movie || r.movie === old.movie));
        if (fresh) {
          t.rec = { ...old, ...fresh, query: g.query, language: g.language };
          refreshed++;
          console.log(`  fresh ${old.id}  "${fresh.text}" — ${fresh.movie || "?"}`);
        } else {
          console.log(
            `WARN  ${old.id} "${old.text}" is no longer in the top ${recs.length} for "${g.query}"` +
              (recs.length ? ` (got ids: ${recs.map((r) => r.id).join(", ")})` : "")
          );
        }
      }
    }
  } finally {
    killBrowser(browser);
  }
  return refreshed;
}

async function cmdGet(opts) {
  const refs = [];
  for (const x of opts._.slice(1)) refs.push(...String(x).split(",").filter(Boolean));
  if (!refs.length) throw new Error("get needs at least one phrase id or video URL");

  const { dir, project } = resolveTarget(opts);
  if (!dir) throw new Error("get needs --dir DIR (or --slug PROJECT to download into projects/<slug>/assets/media)");
  await mkdir(dir, { recursive: true });

  const overwrite = !!opts.overwrite;
  const profile = String(opts.profile || "search");
  const cache = await loadCache();

  if (opts.from && opts.from !== true) {
    const txt = await readFile(String(opts.from), "utf8");
    const trimmed = txt.trim();
    const rows = trimmed.startsWith("[") ? JSON.parse(trimmed) : trimmed.split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
    remember(cache, rows, null);
  }

  const targets = [];
  let failed = 0;
  for (const ref of refs) {
    if (/^https?:\/\//i.test(ref)) {
      targets.push({ kind: "url", id: null, rec: urlRecord(ref), label: ref });
    } else {
      const id = ref.trim();
      const rec = cache[id];
      if (!rec) {
        console.log(`SKIP  ${id}: unknown id (not in local cache — run playphrase:search first, or pass the signed video-url directly)`);
        failed++;
        continue;
      }
      targets.push({ kind: "id", id, rec, label: id });
    }
  }

  // Expired signed URLs: re-query once in a single browser session.
  const stale = targets.filter((t) => t.kind === "id" && !isFresh(t.rec));
  if (stale.length) {
    const refreshable = stale.filter((t) => t.rec && t.rec.query);
    for (const t of stale) {
      if (!t.rec.query) console.log(`WARN  ${t.id}: cached URL expired and no phrase query is known — re-run playphrase:search`);
    }
    if (refreshable.length) await refreshTargets(refreshable, cache, { profile, headed: !!opts.headed });
  }

  const single = targets.length === 1;
  let ok = 0;
  let skipped = 0;
  for (let i = 0; i < targets.length; i++) {
    const t = targets[i];
    const nameOpt = opts.name && opts.name !== true ? (single ? String(opts.name) : `${opts.name}_${i + 1}`) : null;
    let res = null;
    let lastErr = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        if (!t.rec || !t.rec.videoUrl) throw new Error("no video-url (refresh failed or unknown id)");
        res = await downloadRecord(t.rec, dir, { overwrite, name: nameOpt });
        break;
      } catch (e) {
        lastErr = e;
        if (attempt === 0 && e.status === 403 && t.kind === "id" && t.rec.query) {
          const n = await refreshTargets([t], cache, { profile, headed: !!opts.headed });
          if (n > 0) continue;
        }
        break;
      }
    }
    if (!res) {
      failed++;
      console.log(`FAIL  ${t.label}: ${lastErr ? lastErr.message : "download failed"}`);
      continue;
    }
    if (t.rec.id) {
      const rec = { ...(cache[t.rec.id] || {}), ...t.rec, cachedAt: new Date().toISOString() };
      delete rec.file;
      cache[t.rec.id] = rec;
    }
    await reportClip(t.rec, res.file, { project, skipped: res.skipped });
    if (res.skipped) skipped++;
    else ok++;
  }

  await saveCache(cache);
  console.log(`\nDONE  ${ok} downloaded, ${skipped} already present${failed ? `, ${failed} failed` : ""}  ->  ${dir}`);
  return failed ? 1 : 0;
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------
async function main() {
  const argv = process.argv.slice(2);
  const opts = parseArgs(argv);
  const command = opts._[0];
  if (!command || opts.help || command === "help") {
    process.stdout.write(HELP);
    return 0;
  }
  if (command === "version" || opts.version) {
    process.stdout.write(VERSION + "\n");
    return 0;
  }
  if (command === "search") return cmdSearch(opts);
  if (command === "get" || command === "download") return cmdGet(opts);
  throw new Error(`unknown command "${command}" — try --help`);
}

main()
  .then((code) => {
    if (code) process.exitCode = code;
  })
  .catch((err) => {
    process.stderr.write(`\n  error: ${err.message}\n`);
    process.exitCode = 1;
  });
