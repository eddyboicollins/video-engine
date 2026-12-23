'use strict';
/**
 * grab.js — download one web image (Google Images hi-res URL, wiki, press kit...) safely.
 *
 *   img:get <imageUrl> --slug <project> --name <label> [--page <source page url>] [--min 720]
 *   img:get <imageUrl> -o <file>                       (outside a project)
 *
 * - sends a real browser User-Agent; on 401/403 retries with a Referer (page, then site origin)
 * - refuses HTML pages ("that's the page, not the image")
 * - converts gif/avif/svg-ish formats to png so the renderer always reads it
 * - prints the real resolution and flags thumbnails (shortest side < --min, default 720)
 * - records url + page in assets/sources.json for attribution
 */
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const C = require('../lib/common.js');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const EXT = { 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/bmp': 'bmp', 'image/tiff': 'tif' };
const CONVERT = new Set(['image/gif', 'image/avif', 'image/heic', 'image/heif', 'image/x-icon', 'image/vnd.microsoft.icon']);

function flags(a) {
  const out = { _: [] };
  const spec = { slug: 1, name: 1, page: 1, min: 1, out: 1 };
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    if (x === '-o') out.out = a[++i];
    else if (x.startsWith('--')) {
      const k = x.slice(2);
      if (!spec[k]) C.fail(`unknown option ${x} (valid: --slug --name --page --min -o)`);
      out[k] = a[++i];
    } else out._.push(x);
  }
  return out;
}

async function fetchImage(url, referers) {
  let last = '';
  for (const ref of [null, ...referers]) {
    const headers = { 'User-Agent': UA, Accept: 'image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8,*/*;q=0.5', 'Accept-Language': 'en-US,en;q=0.9' };
    if (ref) headers.Referer = ref;
    let res;
    try { res = await fetch(url, { headers, redirect: 'follow', signal: AbortSignal.timeout(30000) }); }
    catch (e) { last = 'network error: ' + e.message; continue; }
    if (res.status === 401 || res.status === 403) { last = `HTTP ${res.status}${ref ? ' (with Referer ' + ref + ')' : ''}`; continue; }
    if (!res.ok) return { error: `HTTP ${res.status} ${res.statusText}` };
    const type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    const buf = Buffer.from(await res.arrayBuffer());
    return { type, buf, referer: ref };
  }
  return { error: last || 'blocked' };
}

function sniff(buf) {
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg';
  if (buf.slice(0, 8).toString('hex') === '89504e470d0a1a0a') return 'image/png';
  if (buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP') return 'image/webp';
  if (buf.slice(0, 3).toString() === 'GIF') return 'image/gif';
  if (buf.slice(4, 12).toString().includes('ftypavif')) return 'image/avif';
  return '';
}

async function cmdGet(a) {
  const f = flags(a);
  const url = f._[0];
  if (!url || !/^https?:\/\//i.test(url)) C.fail('usage: npm run img:get -- "<image url>" --slug <project> --name <label> [--page "<page url>"] [--min 720]\n   or: npm run img:get -- "<image url>" -o out.jpg');
  if (/encrypted-tbn\d?\.gstatic\.com|[?&]q=tbn:/i.test(url)) C.fail('that is a Google THUMBNAIL (encrypted-tbn). Open the result in the viewer and take the full-size URL (tools/browser/gimg_full.js).');
  let p = null;
  let base;
  if (f.out) base = path.resolve(f.out).replace(/\.[a-z0-9]+$/i, '');
  else {
    if (!f.slug || !f.name) C.fail('give --slug <project> --name <label>   (or -o <file>)');
    p = C.requireProject(f.slug);
    base = path.join(p.media, 'img_' + f.name.replace(/[^\w-]/g, '_'));
  }
  const referers = [];
  if (f.page) referers.push(f.page);
  try { referers.push(new URL(url).origin + '/'); } catch { /* ignore */ }
  const r = await fetchImage(url, referers);
  if (r.error) C.fail(`download failed: ${r.error}\n  try: a different result, the image's own page URL as --page, or another size from the viewer`);
  let type = r.type;
  if (!type.startsWith('image/')) {
    const sn = sniff(r.buf);
    if (!sn) C.fail(`not an image (content-type "${type || 'unknown'}", ${r.buf.length} bytes) — you probably passed the web PAGE url, not the image url`);
    type = sn;
  }
  if (r.buf.length < 2000) C.fail(`suspiciously small (${r.buf.length} bytes) — likely a placeholder/thumbnail`);
  fs.mkdirSync(path.dirname(base), { recursive: true });
  let out;
  if (EXT[type]) {
    out = `${base}.${EXT[type]}`;
    fs.writeFileSync(out, r.buf);
  } else if (CONVERT.has(type) || type === 'image/svg+xml') {
    const tmp = `${base}.download`;
    fs.writeFileSync(tmp, r.buf);
    out = `${base}.png`;
    const cv = spawnSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', '-i', tmp, '-frames:v', '1', out], { encoding: 'utf8' });
    fs.rmSync(tmp, { force: true });
    if (!fs.existsSync(out)) C.fail(`could not convert ${type} to png: ${(cv.stderr || '').trim().split('\n').pop()} — pick a jpg/png/webp result instead`);
  } else {
    C.fail(`unsupported image type ${type} — pick a jpg/png/webp result`);
  }
  let info;
  try { info = C.probe(out); } catch (e) { fs.rmSync(out, { force: true }); C.fail('saved file is not a readable image: ' + e.message); }
  const min = Number(f.min || 720);
  const short = Math.min(info.width, info.height);
  if (p) C.recordSource(p, { file: path.relative(p.assets, out).replace(/\\/g, '/'), type: 'image', url, page: f.page || '', size: `${info.width}x${info.height}` });
  console.log(`IMAGE ${out}`);
  console.log(`      ${info.width}x${info.height}  ${(r.buf.length / 1024).toFixed(0)} KB  ${type}${r.referer ? '  (needed Referer ' + r.referer + ')' : ''}`);
  if (short < min) console.log(`WARN  LOW-RES: shortest side ${short}px < ${min}px — looks like a thumbnail/preview. Prefer a bigger version (it will look soft full-screen).`);
  if (p) console.log(`USE   in shotlist.json: "clip": "${path.relative(p.assets, out).replace(/\\/g, '/')}", "source": "${f.page || url}"   (stills: no "start"; optional "motion"/"focus")`);
}

module.exports = { cmdGet };
