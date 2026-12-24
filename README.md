# video-engine (vidmaker)

Zero-dependency, agent-driven video pipeline for Windows: **research → script → TTS voiceover →
shot-by-shot edit with verified footage → captions → ffmpeg render**. Built to be driven by a coding
agent (tuned for [opencode](https://opencode.ai) with local models) — the agent instructions live in
[`AGENTS.md`](AGENTS.md), detailed recipes in [`.opencode/skills/`](.opencode/skills).

Only two binaries are needed: **Node ≥ 22** and **ffmpeg/ffprobe** (+ optional **yt-dlp** for
YouTube). No `npm install`, no API keys.

```powershell
npm run check                       # environment
npm run help                        # every command
```

## Flow

| Stage | Command | Gate |
|---|---|---|
| Intake → project | `npm run init -- <slug> --topic "..." --ratio 9:16 --voice af_sarah --source internet` | |
| Research + script | agent writes `research.md` + `script.txt` | **1: script** |
| Voiceover | `npm run tts:batch -- <slug>` | **2: voice** |
| Shot list | `npm run shots:init -- <slug>` | |
| Footage | `yt:search` · `yt:scan` · `yt:get` · Google Images (browser snippets) + `img:get` · `peek` | |
| Verify each shot | `npm run shots:check -- <slug> --only <id>` → proof strip + storyboard | (live progress) |
| Render + announce | `npm run finish -- <slug>` | |

Anytime: `npm run status -- <slug>` prints what's done and the exact next command.

### Why a shot list

Each narration line gets a shot entry in `assets/shotlist.json` with `need` (what must be visible),
`clip`/`start`/`source`, and — after the agent looks at the rendered proof strip — `seen` and `why`.
`finish` refuses to render unverified shots, so footage is never picked blind.

### Stills

Photos animate with a supersampled, eased Ken Burns move (`motion`: in/out/left/right/up/down/sweep,
`zoom`, `focus`) — no jitter, no linear crawl.

## Layout

```
AGENTS.md                 agent playbook (loaded automatically by opencode)
.opencode/skills/         vidmaker-shots, vidmaker-sourcing, vidmaker-playphrase, vidmaker-troubleshoot
.opencode/commands/       /video, /status, /reshoot, /finish
tools/vidmaker.js         CLI behind every npm script
tools/project/            init, status, tts batch, shot list, captions, finish, peek
tools/yt/ tools/img/      YouTube windows + transcript search, web image download
tools/browser/            ready-made browser.evaluate snippets (Google Images)
tools/render/assemble.js  plan.json -> ffmpeg (fit, letterbox, stills, captions, audio)
tools/tts/                local Kokoro-82M TTS (kokoro-tts.js, self-installs into .kokoro/) + voiceover stitcher
projects/<slug>/          per-video work (git-ignored); scripts/ = the agent's own code for that video
```
