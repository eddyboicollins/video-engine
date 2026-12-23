// Google Images: read the FULL-SIZE image currently open in the viewer -> JSON {url, w, h, alt, page}.
// Pass this file's text, unchanged, as `script` of browser.evaluate (after gimg_open.js + a 1500 ms wait).
// Then download with:  npm run img:get -- "<url>" --slug <project> --name <label> --page "<page>"
const cands = Array.prototype.slice.call(document.querySelectorAll('img')).filter(function (im) {
  const s = im.currentSrc || im.src || '';
  if (!/^https?:/.test(s)) return false;
  if (/gstatic\.com|q=tbn|favicon|\/logos?\//i.test(s)) return false;
  return im.naturalWidth >= 200 && im.naturalHeight >= 150;
});
cands.sort(function (a, b) { return b.naturalWidth * b.naturalHeight - a.naturalWidth * a.naturalHeight; });
const best = cands[0];
if (!best) return 'no full-size image yet: wait 1500 ms and run again, or pick another result';
const link = best.closest('a');
return JSON.stringify({ url: best.currentSrc || best.src, w: best.naturalWidth, h: best.naturalHeight, alt: best.alt || '', page: link ? link.href : '' });
