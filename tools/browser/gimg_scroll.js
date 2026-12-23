// Google Images: load more results. Pass this file's text, unchanged, as `script` of browser.evaluate.
// Run it, then browser.wait delayMs 1500, 2-3 times.
window.scrollTo(0, document.body.scrollHeight);
return 'images on page: ' + document.querySelectorAll('img').length;
