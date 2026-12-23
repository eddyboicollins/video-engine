---
name: vidmaker-sourcing
description: Step-by-step recipes to get footage for a vidmaker video — YouTube windows with yt-dlp, Google Images through the side browser (ready-made evaluate snippets), web images, optional Pexels stock, the user's own files, AI visuals. Load at the start of the edit stage.
---

# Sourcing recipes

Every visual ends up as a file in `projects\<slug>\assets\media\` referenced from `shotlist.json`.
Use the source mode in `project.json` (`source`). Downloads record their URL in `assets\sources.json`
automatically — copy that URL into the shot's `source`.

## A. YouTube (real events, people, gameplay, trailers, news)

```powershell
npm run yt:search -- "gta 6 leak executable hostage" --n 8
npm run yt:scan -- https://www.youtube.com/watch?v=XXXXXXXXXXX --find "executable, hostage, crypto" --slug <slug>
npm run yt:get -- https://www.youtube.com/watch?v=XXXXXXXXXXX --slug <slug> --name leak_news --from 38 --to 58
npm run peek -- projects\<slug>\assets\media\yt_leak_news.mp4 --from 2 --to 10 --ratio 9:16
```

- `yt:scan` prints chapters, MOST REPLAYED peaks and transcript hits with timestamps, and saves the
  full timestamped transcript to `assets\research\yt_<id>.txt` (use `grep` on it for more words).
- `yt:get` downloads ONLY `--from..--to` (source seconds), max 1080p, verifies with ffprobe and
  makes `yt_<name>_sheet.png`. Inside the downloaded clip, time 0 = source `--from`.
  `shotlist.start` is always **clip** time.
- Take ~3 s before and ~10 s after the moment so you can fine-tune `start` without re-downloading.
- 9:16 project: vertical sources (Shorts) fill the frame; 16:9 sources are letterboxed over a
  blurred fill automatically (`fit: auto`). Force `"fit": "cover"` only when the subject is centered.
- yt-dlp missing → `winget install yt-dlp.yt-dlp --accept-package-agreements --accept-source-agreements`
  in the background; tell the user.

## B. Google Images in the side browser (logos, products, maps, screenshots, headlines)

Load the browser skill first if it isn't loaded. Calling the browser tools one by one is the most
reliable way. For `browser.evaluate`, `read` the snippet file and pass its full text as `script`
(only `gimg_open.js` has one number to edit). Need different page logic? Write your own snippet as
a file in `projects\<slug>\scripts\` and pass its text the same way — don't nest code inside
template strings in a script program (that breaks the brackets).

1. `browser.tabs.open` url `https://www.google.com/search?udm=2&q=discord+server+member+count` (focus false) → tabID
2. `browser.wait` tabID, timeout 15000
3. `browser.evaluate` tabID, script = text of `tools\browser\gimg_scroll.js` → `browser.wait` delayMs 1500 → repeat once
4. `browser.evaluate` tabID, script = text of `tools\browser\gimg_list.js` → JSON `[{i, alt, site, page}]`.
   Pick the result whose `alt`/`site` best matches the shot's `need` (official sites, press, wiki first).
5. `browser.evaluate` tabID, script = text of `tools\browser\gimg_open.js` with `const INDEX = <i>;`
6. `browser.wait` tabID, delayMs 1500
7. `browser.evaluate` tabID, script = text of `tools\browser\gimg_full.js` → `{url, w, h, alt, page}`.
   If it says "no full-size image yet", wait 1500 and run it once more. If `w` < 1000, try the next result.
8. Download (server side, browser User-Agent, Referer retry, thumbnail guard):
   ```powershell
   npm run img:get -- "<url>" --slug <slug> --name discord_count --page "<page>"
   ```
9. `npm run peek -- projects\<slug>\assets\media\img_discord_count.png --ratio 9:16` if you need to see the crop.
10. When done with images, close only the tabs you opened.

Crop or focus instead of editing images: set `"focus": [x, y]` (0..1) on the shot so the 9:16 crop and
the push-in center on the subject; maps/diagrams: `"fit": "contain"`; panoramas: `"motion": "sweep"`.

Fallbacks: the result page itself (`page` URL) often has a bigger original — open it with
`browser.tabs.open`, run `gimg_full.js` there (it works on any page: it returns the largest image).
Wikipedia/Wikimedia, official press kits and store pages are reliable high-res sources.

## C. Stock (only when `source` is `stock+internet` or the user OKs it)

```powershell
npm run pexels:search -- -q "city night traffic" --limit 12 --out projects\<slug>\assets\research\pexels_city.jsonl
npm run pexels:get -- 7197718 5226999 --dir projects\<slug>\assets\media
```

Stock is for mood shots (L5). Never use it where the line names a specific thing.

## D. The user's own footage (`source: own`)

```powershell
npm run ingest -- <slug> "C:\path\to\folder"
npm run scenes -- projects\<slug>\assets\media\<clip>.mp4
```

Use their files first for every shot; only add web footage if they asked.

## E. Movie/TV scenes saying a phrase

Load the `vidmaker-playphrase` skill.

## F. Anything else

Other sites, APIs, screen captures, generated charts or title cards: write a script in
`projects\<slug>\scripts\`, save the result into `assets\media\`, and put the URL or `"script: <file>"`
in the shot's `source`.

## G. AI-generated visuals (`source: ai` / `mixed`)

Generate with whatever image/video tool is available, save into `assets\media\` (png/jpg/mp4), set
`source` to `"AI: <tool> — <prompt>"`. Treat like any other still/clip.

## Licensing note for the user

Mention in the final report that YouTube/web material is third-party (URLs are in `sources.md`);
short commentary clips are common practice but the user decides what is OK to publish.
