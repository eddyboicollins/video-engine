const fs = require('fs');

// Converts segment windows + caption phrases into per-phrase timings.
// snipsound TTS gives no word timings, so phrase boundaries are estimated
// proportionally to phrase character length within each segment.
//
// Usage: node make_captions.js segments.json captions.json
//
// segments.json format:
//   [
//     { "start": 0.0, "end": 5.53, "phrases": ["Women and dogs.", "Why does it work?"] },
//     { "start": 6.33, "end": 17.59, "phrases": ["Reason #1:", "oxytocin -"], "holdTo": 40.0 }
//   ]
//   - start/end = segment window in the final audio timeline (seconds)
//   - phrases   = caption lines, in order (keep each <= ~30 chars for readability)
//   - holdTo    (optional) = extend the LAST phrase of this segment to this time,
//                            e.g. hold the final caption until the video ends

const [inFile, outFile] = process.argv.slice(2);
if (!inFile || !outFile) {
    console.error('usage: node make_captions.js segments.json captions.json');
    process.exit(1);
}
if (!fs.existsSync(inFile)) { console.error('segments file not found: ' + inFile); process.exit(1); }

const segments = JSON.parse(fs.readFileSync(inFile, 'utf8'));
if (!Array.isArray(segments) || segments.length === 0) { console.error('segments.json must be a non-empty array'); process.exit(1); }

const captions = [];
let idx = 0;
segments.forEach((seg, si) => {
    const phrases = seg.phrases || [];
    if (phrases.length === 0) return;
    const totalChars = phrases.reduce((a, p) => a + p.length, 0);
    let cursor = seg.start;
    let cum = 0;
    phrases.forEach((p, i) => {
        const t0 = cursor;
        cum += p.length;
        const isLast = i === phrases.length - 1;
        let t1;
        if (isLast && seg.holdTo !== undefined) {
            t1 = seg.holdTo;                       // explicit hold (e.g. final caption to video end)
        } else if (isLast) {
            t1 = seg.end;
        } else {
            t1 = seg.start + (seg.end - seg.start) * (cum / totalChars);
        }
        captions.push({ id: idx++, text: p, start: +t0.toFixed(2), end: +t1.toFixed(2) });
        cursor = t1;
    });
});

fs.writeFileSync(outFile, JSON.stringify(captions, null, 2));
console.log('wrote ' + captions.length + ' captions -> ' + outFile);
console.log(captions.map(c => `${c.id} [${c.start}-${c.end}] ${c.text}`).join('\n'));