---
name: vidmaker-playphrase
description: Movie/TV scenes that literally say a phrase (PlayPhrase.me) — when to use them, search and download clips, put them in the shot list, the no-voiceover mode, and fixes. Load when a line needs a real scene saying a phrase, idiom or quote, or the project source is playphrase.
---

# PlayPhrase — movie/TV scenes saying the phrase

PlayPhrase.me searches movie/TV dialogue. Each result is a pre-cut clip (usually 1–8 s) where the
phrase is spoken, with the **original scene audio synced**, the spoken text, `Title (Year) [hh:mm:ss]`,
IMDb id and word timings. Wrapped as `playphrase:search` / `playphrase:get`
(all flags: `node tools\playphrase\playphrase.js --help`).

**Use it** for idioms and sayings ("break a leg"), language-learning shorts (LISTEN → WATCH →
REPEAT), famous quotes, "how do movies say X". The scene must literally say the phrase, with a
clear face/mouth in frame. In the script table write `PlayPhrase: search "<phrase>"`.
**Don't use it** for generic b-roll, news, products, or a person who isn't saying the line.

## Recipe (standard TTS video)

1. **Search** (repeat `-q` to reuse one headless browser session):
   ```powershell
   npm run playphrase:search -- -q "break a leg" -q "you can do it" --out projects\<slug>\assets\media\playphrase.json
   ```
   Prints up to **5 results per phrase** (free tier; `count` = total matches), e.g.
   `1. [1.03s] Break a leg. — The Queen's Corgi (2019) [00:44:14]  id=67087117afdac43db60a54dc`.
   Pick: exact phrase without extra words, recognizable title, usable duration, visible speaker.
   None fits → try a shorter/different phrase, or a YouTube clip of the scene.
2. **Download** by id (`--pick 1,3` on search downloads straight away; `--from <file>` reads ids):
   ```powershell
   npm run playphrase:get -- 67087117afdac43db60a54dc --slug <slug>
   ```
   Saves `assets\media\pp_<phrase>_<id8>.mp4`, records it in `sources.json`, and prints a
   `USE` line with `clip`, `start`, `source` for shotlist.json. `audio: NO` → reject the clip.
3. **Shot list:** paste the `USE` values. The phrase is spoken at clip time 0, so `start` is always 0.
   Narration line longer than the clip → split it: PlayPhrase shot gets `"dur"` = clip length, a
   copy (`id: "1b"`) covers the rest with other footage. 9:16: compare `"fit": "cover"` vs auto;
   `focus` pushes toward a face. Then `shots:check --only <id>` → read the strip → `seen` + `why`.
4. **Attribution:** sources.json already has movie/IMDb/URL; mention the title in the progress post.

## No-voiceover video (only when the user explicitly asks)

Skip TTS and Gate 2: the clips' own synced dialogue is the whole soundtrack. `shots:*` / `finish`
need `voiceover_timeline.json`, so build this one with your own scripts in `projects\<slug>\scripts\`
(timeline from clip durations, render keeping clip audio, check sync and cuts). Working example:
`projects\playphrase-english\` (its `tools\` folder). Mention the movie titles in the script table.

## When it breaks

- `no /api/v1/phrases/search response` → site changed or bot check. Retry once (`--headed` to
  watch); still failing → tell the user and use a YouTube clip of the scene. Plain `fetch` is blocked.
- `no Brave/Chrome/Edge browser found` → `npm run check`; set `BROWSER_PATH` to the browser exe.
- `SKIP <id>: unknown id` → run `playphrase:search` for that phrase first.
- Signed clip URLs expire after 15 min (`get` re-queries itself, prints `refreshing …`); a hard
  `HTTP 403` → search the phrase again and re-`get`.
