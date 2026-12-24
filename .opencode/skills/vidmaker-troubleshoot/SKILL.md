---
name: vidmaker-troubleshoot
description: Fixes for vidmaker failures — browser evaluate/script SyntaxErrors, yt-dlp, image downloads, TTS, ffmpeg on PowerShell, render/plan errors. Load when a vidmaker command or browser call fails.
---

# Troubleshooting

First: read the line the tool printed. Every vidmaker command names the shot, file or field that is
wrong. Fix that input, re-run once. If the same command fails twice, tell the user what failed and
what you'll try instead.

## Browser

**`SyntaxError: Unexpected token ')'. Code must be plain JavaScript written as a program body.`**
You wrapped browser calls in a script program and the brackets didn't balance — typically:

```
const r = await browser.evaluate({ tabID: t, script: `
  ...
`)          <- the object was never closed: needed `})
```

Nested template strings and quotes inside quotes cause the same thing.
Fix: call `browser.evaluate` directly as a tool call, with `script` = the text of a snippet file
(from `tools\browser\`, or your own in `projects\<slug>\scripts\`) — read the file, pass it as is.

**`evaluate` returns `{}` / undefined** — the snippet must end with `return ...` (they all do); you
probably passed only part of the file.

**`list is empty or INDEX out of range`** — the page changed; run `gimg_list.js` again, then open.

**Google shows a consent / "unusual traffic" page** — tell the user (they may need to click it in
the side panel once). Never solve CAPTCHAs.

## YouTube (yt-dlp)

- `yt-dlp not found` → install in background (`winget install yt-dlp.yt-dlp ...`), then open a new
  shell or refresh PATH:
  `$env:Path = [System.Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [System.Environment]::GetEnvironmentVariable('Path','User')`
- Non-zero exit after a good download is normal — `yt:get` checks the file with ffprobe and says so.
- `Sign in to confirm you're not a bot` / 429 → wait a minute, try another video; tell the user.
- No transcript → use MOST REPLAYED + chapters + the scenes sheet.
- `run past the end` in shots:check → the window you downloaded is too short: lower `start`, or
  re-download a wider window with `yt:get` (same `--name` overwrites).

## Images (img:get)

- `HTTP 403` even with Referer → open the `page` URL in the browser and run `gimg_full.js` there,
  or pick another result.
- `not an image` → you passed the web page URL; use the `url` from `gimg_full.js`.
- `LOW-RES` warning → it'll look soft full-screen; find a bigger version unless it's tiny on screen anyway.

## TTS (tts:batch)

- `FAIL` lines → re-run only those: `npm run tts:batch -- <slug> --only 4,9`.
- TTS is local Kokoro-82M (`tools\tts\kokoro-tts.js`, Node only). The first run installs kokoro-js + the ~92 MB model into `tools\tts\.kokoro\` (or `F:\ttsmodels\kokoro` when that drive is present, or `%VIDMAKER_KOKORO_HOME%`); later runs reuse it. Don't delete that folder. `node tools/tts/kokoro-tts.js where` shows install state.
- `script has N lines but the voiceover has M segments` → re-run `tts:batch` after editing script.txt.

## Render (finish)

- `STOP: ... no usable footage` / `never looked at` → fix those shots (shots:check lists them).
- `clip not found` → the `clip` path is relative to `assets\` (e.g. `media/yt_x.mp4`).
- `RENDERED WITH ISSUES: duration` → re-run finish once; if it persists, report the numbers.

## PlayPhrase

See the `vidmaker-playphrase` skill ("When it breaks").
- Most render errors come from shotlist.json/project.json — fix the input first. If the standard
  render truly can't do what the video needs, build that part with your own ffmpeg script in
  `projects\<slug>\scripts\` (see the PowerShell + ffmpeg notes below) and verify with ffprobe.

## PowerShell + ffmpeg (when you run ffmpeg yourself)

1. Don't use `$ErrorActionPreference = "Stop"` around ffmpeg (it writes its banner to stderr).
2. `-vsync` is gone: use `-fps_mode cfr|vfr`.
3. Filter chains are separated by `;`, not newlines; `tile=4x4` (no spaces).
4. drawtext font path: `fontfile='C\:/Windows/Fonts/arialbd.ttf'`.
5. Image sequences start at 1 unless `-start_number 0`.
6. Keep `-o` names for yt-dlp simple — `%(...)s` templates get mangled by PowerShell `$` interpolation
   when typed by hand (the npm commands pass them safely).
