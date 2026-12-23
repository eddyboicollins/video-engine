# playphrase-scraper

Zero-dependency CLI that turns a phrase into **PlayPhrase.me movie/TV clips** — short
pre-cut scenes in which the phrase is spoken, with the **original dialogue audio already
synced to the picture**. No TTS, no API key, no login, no `npm install`.

```bash
npm run playphrase:search -- -q "listen carefully" --out results.jsonl
npm run playphrase:get -- 671831a8ae9fb1315a8187d6 --slug my-video
```

Runs from the vidmaker root through `tools\vidmaker.js` (`playphrase:search`, `playphrase:get`),
or directly: `node tools/playphrase/playphrase.js …`. Needs Node >= 22 (built-in WebSocket)
and an installed Brave / Chrome / Edge (or `BROWSER_PATH` pointing to one).

---

## Commands

### `search` — phrase → candidate clips

```powershell
npm run playphrase:search -- -q "listen carefully" --out results.jsonl
npm run playphrase:search -- -q "break a leg" -q "you can do it" --limit 5 --out results.json
npm run playphrase:search -- -q "break a leg" --slug my-video --pick 1,3
```

- `-q "PHRASE"` — repeat `-q` to run several phrases in **one** browser session.
- `--limit N` — results kept per phrase (default 10; the free tier returns 5).
- `--language en` — phrase language code.
- `--out FILE` — write records to a file (`.jsonl` default, `.json` = array) instead of stdout.
- `--pretty` — indent JSONL records.
- `--dir DIR` / `--download DIR` — download every kept result into `DIR`.
- `--slug PROJECT` — download into `projects\<slug>\assets\media` and record each clip in
  `assets\sources.json` (type `playphrase`).
- `--pick 1,3-5` — with `--dir`/`--slug`, only download these result ranks per phrase.
- `--overwrite` — re-download files that already exist.

Records go to **stdout** (or `--out`); the readable candidate table and `CLIP`/`USE` lines go
to **stderr**, so piping stdout stays clean:

```
=== listen carefully === 5 shown / 721 matches (language en)
   1. [1.34s] Listen carefully.  — Dune: Part Two (2024) [01:41:25]  id=671831a8ae9fb1315a8187d6
   2. [1.42s] Everyone listen carefully.  — Lawless (2012) [00:39:18]  id=674fc9d6...
   ...
```

When downloading (via `search --dir/--slug`, or `get`), each clip is ffprobe-verified and
gets a ready-to-paste shotlist line:

```
CLIP  C:\...\projects\my-video\assets\media\pp_break-a-leg_67087117.mp4
      1.48s  1280x714  24.00 fps  audio: yes  "Break a leg. — The Queen's Corgi (2019) [00:44:14]"
USE   in shotlist.json: "clip": "media/pp_break-a-leg_67087117.mp4", "start": 0, "source": "https://www.playphrase.me/#/search?q=break%20a%20leg&language=en"
```

### `get` — download by id or signed URL

```powershell
npm run playphrase:get -- 671831a8ae9fb1315a8187d6 6707599c0ea8974796ae72d0 --slug my-video
npm run playphrase:get -- 671831a8ae9fb1315a8187d6 --dir projects\my-video\assets\media --from results.jsonl
npm run playphrase:get -- "https://s3.eu-central-1.wasabisys.com/video-eu.playphrase.me/...signed..." --dir .\media --name "listen"
```

- `<id|video-url>` — phrase id from a search record, or a signed `video-url` directly
  (several ids / URLs allowed; comma-separated works too).
- `--dir DIR` — output folder (required unless `--slug` is given).
- `--slug PROJECT` — save into `projects\<slug>\assets\media` + record in `assets\sources.json`.
- `--from FILE` — look up ids in a file written by `search --out FILE` (JSONL or JSON array).
- `--name LABEL` — file name label (`pp_LABEL.mp4` for a single clip).
- `--overwrite` — re-download files that already exist.

Ids are remembered in `tools\playphrase\.cache\records.json` (latest 500). If the cached
signed URL is still valid (> 30 s before expiry) the clip downloads with plain HTTP; if it
has expired, `get` automatically re-runs the phrase query in the headless browser to mint a
fresh URL (matching the same phrase id, falling back to the same text + movie). A `403`
mid-download also triggers one refresh-and-retry.

---

## How it works

1. **Real browser over raw CDP.** `https://www.playphrase.me/api/v1/phrases/search?...`
   answers plain HTTP clients with `403 Old page, reload` (bot protection), so the CLI
   launches headless Brave/Chrome/Edge (`--remote-debugging-port=0`), sets a normal UA and
   hides `navigator.webdriver`, then opens
   `https://www.playphrase.me/#/search?q=<phrase>&language=<lang>`.
2. **Sniff the page's own JSON.** It listens to `Network.responseReceived` for
   `/api/v1/phrases/search?…`, waits for `Network.loadingFinished`, and reads the body with
   `Network.getResponseBody`. No HTML scraping, no request forging — the page makes the call
   itself with its own session/csrf headers.
3. **Normalize.** The API's phrase objects are flattened into one record per clip.
4. **Download.** Each result carries a pre-cut mp4 (`video-url`, signed Wasabi/S3 URL,
   `X-Amz-Expires=900`). Downloads go through plain `fetch` (no browser needed) and are
   written atomically (`.part` → rename), then checked with `ffprobe`.
5. **Cache.** Normalized records are merged into `tools\playphrase\.cache\records.json` so
   `get <id>` works in later commands and can refresh expired links on its own.

Browser profile lives in `tools\playphrase\.browser\<profile>` (default `search`).
Use `--headed` to watch the browser for debugging, `--profile NAME` to isolate sessions.

### Record fields

| Field | Meaning |
|---|---|
| `id` | PlayPhrase phrase id (24-hex) |
| `query`, `language`, `rank` | search phrase, language code, 1-based position for that query |
| `text` | the phrase as spoken in the clip (e.g. `"Listen carefully."`) |
| `words[]` | `{ text, start, end, index, searched }` — word timings in ms inside the clip |
| `duration` | clip length in seconds (`(end - start) / 1000`) |
| `startMs`, `endMs` | phrase position in the source movie, ms |
| `movie` | `"Dune: Part Two (2024) [01:41:25]"` (title, year, timestamp in the movie) |
| `title`, `year`, `timestamp` | parsed parts of `movie` |
| `imdb`, `sourceUrl` | IMDb id + URL of the movie/TV title |
| `pageUrl` | PlayPhrase search URL for the phrase |
| `downloadFileName` | original download name (e.g. `listen-carefully.mp4`) |
| `videoUrl` | signed pre-cut clip URL (expires; `urlExpiresAt`) |
| `videoDownloadUrl` | same file with `Content-Disposition: attachment` |
| `urlExpiresAt` | ISO expiry parsed from `X-Amz-Date` + `X-Amz-Expires` |
| `file` | local path (only when downloaded in that run) |

Downloaded files are named `pp_<phrase-slug>_<id8>.mp4` (e.g.
`pp_listen-carefully_671831a8.mp4`), so different movies saying the same phrase never collide.

---

## Caveats

- The search endpoint (`/api/v1/phrases/search`) is **internal/undocumented** and can change
  without notice; if the tool reports `no /api/v1/phrases/search response`, the site was
  probably changed or is showing a bot challenge — open the PlayPhrase page with `--headed`
  to check.
- The free tier returns **5 results per phrase query** (`count` shows the total matches).
- Signed clip URLs expire after **15 minutes**; download right away or let `get` refresh them.
- Clips are pre-cut with a little padding around the phrase, so the file's duration is often
  slightly longer than `duration` (the phrase timestamps); the phrase starts at clip time 0.
- Movie/TV clips are copyrighted; use short excerpts with attribution (`movie`, `sourceUrl`
  are recorded in the record and in `assets\sources.json`).
