---
description: Make a new video with the vidmaker pipeline (research, script, voice, shot-by-shot edit, render)
---

Make a video. The user's idea: $ARGUMENTS

Follow AGENTS.md, starting at "1. Session start": run `npm run check`, then ask the intake questions
in ONE `question` call (pre-fill the topic from the idea above). Research every fact on the web
before writing the script. Two approval gates only: the script and the voiceover. After the
voiceover is approved, edit shot by shot, posting each locked shot, then render (`npm run finish --
<slug>` or your own build) and announce the video.
