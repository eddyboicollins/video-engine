---
description: Make a new video with the vidmaker pipeline (research, script, voice, shot-by-shot edit, render)
---

Make a video. The user's idea: $ARGUMENTS

Follow AGENTS.md exactly, starting at "1. Session start": run `npm run check`, load the `browser`
skill, then ask the intake questions in ONE `question` call (pre-fill the topic from the idea above).
Two approval gates only: the script and the voiceover. After the voiceover is approved, edit
shot by shot, posting each locked shot, then run `npm run finish -- <slug>` and announce the video.
