// Google Images: list result thumbnails as JSON [{i, alt, site, page}].
// Pass this file's text, unchanged, as `script` of browser.evaluate. Re-run after any navigation.
const thumbs = [];
document.querySelectorAll('img').forEach(function (img) {
  const src = img.currentSrc || img.src || '';
  const box = img.getBoundingClientRect();
  if (box.width < 70 || box.height < 50) return;
  if (!(src.indexOf('data:image') === 0 || src.indexOf('encrypted-tbn') !== -1 || src.indexOf('q=tbn') !== -1)) return;
  thumbs.push(img);
});
window.__gimg = thumbs;
const rows = thumbs.slice(0, 40).map(function (img, i) {
  const lp = img.closest('[data-lpage]');
  const card = img.closest('div[jsaction]') || img.parentElement;
  const text = ((card && card.innerText) || '').replace(/\s+/g, ' ').trim().slice(0, 70);
  return { i: i, alt: (img.alt || '').slice(0, 90), site: text, page: lp ? lp.getAttribute('data-lpage') : '' };
});
return JSON.stringify(rows);
