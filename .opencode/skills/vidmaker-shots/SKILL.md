---
name: vidmaker-shots
description: How to pick the exact right footage moment for every narration line and verify it (need → find → peek → strip → seen/why). Load at the start of the edit stage of a vidmaker video.
---

# Picking and verifying shots

Goal: every shot shows **the thing the line is talking about, at that moment**, so the user's
review is only about taste — never "why is this random clip here?".

## The loop (one shot at a time, in order)

```
need  ->  find candidates  ->  download a window  ->  look (sheet / peek)  ->  set clip+start
      ->  shots:check --only <id>  ->  read the STRIP  ->  write seen + why  ->  post progress
```

### 1. Write `need` before searching

Copy the concrete nouns/actions from the line into `need`. Answer: **who / what / doing what / where**.

| Line | Good `need` | Bad `need` |
|---|---|---|
| "A 15-year-old opened a project called Leonida." | "GitHub/Discord page of the Leonida project, or the teen dev's video" | "coding" |
| "His Discord hit 180 thousand members overnight." | "Discord server screen showing the member count" | "social media" |
| "Take-Two's lawyers moved fast." | "Take-Two logo / HQ / DMCA notice text" | "lawyers" |

Abstract line ("It changed everything.")? Use the concrete thing it refers to (previous line / topic).
Line longer than ~6 s or naming two things? Split it: copy the shot entry, give the copy
`"id": "<n>b"`, and give each its own `need` (optionally `"dur"` seconds on the first).

### 2. Choose the source by the need

| Need is… | Best source |
|---|---|
| a specific event, person speaking, gameplay, trailer moment, stream | **YouTube** (`yt:search` → `yt:scan`) |
| a logo, product shot, map, screenshot, headline, document, tweet, poster | **Google Images** (side browser → `img:get`) |
| a generic mood (city at night, coffee pouring, crowd) | stock (only if the source mode allows) or YouTube b-roll |
| something the user filmed | their files (`ingest`) — always first in own-footage mode |

### 3. Find the moment — don't guess it

YouTube:
1. `npm run yt:search -- "<names from need> <topic>"` → pick 1–3 videos whose **title/channel** fit
   (official channels, news, the creator themself). Avoid reaction channels with giant facecams.
2. `npm run yt:scan -- <url> --find "<words a narrator would SAY about it>" --slug <slug>`
   → transcript hits (when it is talked about), MOST REPLAYED peaks (what people rewatch),
   chapters. Commentary/news: the hit time ≈ when it's shown. Gameplay/trailers: use peaks + chapters.
3. `npm run yt:get -- <url> --slug <slug> --name <label> --from <hit-3> --to <hit+15>`
   → `CLIP` + `SHEET` (timestamps on every tile, in **clip** seconds: clip 0s = source `--from`).
4. Narrow down: `npm run peek -- projects\<slug>\assets\media\yt_<label>.mp4 --from 6 --to 12 --ratio <ratio>`
   (`read` the small PEEK image). Pick `start` = first timestamp where the need is clearly on
   screen AND stays on screen for the whole shot duration (window length printed in shotlist).

Images: follow the Google Images recipe in the `vidmaker-sourcing` skill; prefer official/press/wiki
sources, ≥ 1000 px, no watermark. Stills: set `motion` on purpose — `in` toward a face/subject with
`focus` [x,y], `out` for a reveal, `sweep` for panoramas/maps/long screenshots in 9:16, `left`/`right`
for wide scenes; `zoom` 0.06–0.12.

### 4. Verify by looking

```powershell
npm run shots:check -- <slug> --only <id>
```

It frames 4 moments of the shot exactly as the final video will (cover crop / letterbox) and prints
`STRIP <path>`. `read` that strip, then write:

- `seen`: literally what is in the frames — people, objects, on-screen text, and any watermark,
  logo, facecam, subtitles, black/loading frames. Describe, don't hope.
- `why`: one sentence linking it to the line, with the match level (below).

**Reject and re-pick if:** the need is not visible in at least 3 of the 4 frames · it's the wrong
person/game/product/version · a watermark/facecam/burned subtitle covers the subject · black,
transition or loading frames · the same footage window is already used (check prints a WARN).

### 5. Match levels (put the level in `why`)

- **L1 exact** — the named thing itself, at that moment (the actual leak headline, the actual trailer shot)
- **L2 same subject** — the named thing, another moment
- **L3 evidence** — screenshot/article/tweet/document about it
- **L4 context** — related place, company logo, the platform
- **L5 mood** — generic b-roll

Always try for L1–L3 (at least two different searches) before using L4/L5, and say so:
`why: "L4 — no footage of the Discord server exists; Discord logo + member-count screenshot."`

### 6. Post progress, then move on

> **Shot 7/14** · 21.4–25.0s · "His Discord hit 180 thousand members overnight." →
> `img_discord_count.png` (still, push-in on the counter) — screenshot of the server with
> 180,312 members. `C:\Users\PC\Desktop\vidmaker\projects\<slug>\assets\review\shots\shot_7.png`

Optional field `alt`: list one or two runner-up candidates (`"media/yt_x.mp4 @ 12.4"`) so a
"swap shot 7" request is instant.

## Never

- Never set `start` without having looked at that part of the clip (sheet, peek or strip).
- Never fill `seen` before reading the strip, never copy `need` into `seen`.
- Don't hand-edit plan.json — finish regenerates it from shotlist.json. For something the standard
  render can't do, build it with your own script in `projects\<slug>\scripts\`.
- Never download whole long videos when a window will do (`--from/--to`).
- Never reuse one clip window for two different lines.
