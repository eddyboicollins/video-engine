// Google Images: open result number INDEX in the viewer (the "i" from gimg_list.js).
// Change ONLY the number on the next line, then pass the text as `script` of browser.evaluate.
// Afterwards: browser.wait delayMs 1500, then run gimg_full.js.
const INDEX = 0;
const list = window.__gimg;
if (!list || !list[INDEX]) return 'list is empty or INDEX out of range: run gimg_list.js first';
const img = list[INDEX];
img.scrollIntoView({ block: 'center' });
img.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
return 'opened ' + INDEX + ': ' + (img.alt || '(no alt)');
