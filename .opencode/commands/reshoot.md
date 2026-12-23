---
description: Replace the footage of specific shots in a vidmaker project, then re-render
---

Re-pick footage. Request: $ARGUMENTS   (format: `<slug> <shot ids> [what the user wants instead]`)

1. Load the `vidmaker-shots` and `vidmaker-sourcing` skills (and the `browser` skill if not loaded).
2. For each named shot in `projects\<slug>\assets\shotlist.json`: update `need` with the user's wish,
   find new footage, set `clip`/`start`/`source`, clear `seen`/`why`.
3. `npm run shots:check -- <slug> --only <ids>` → read each STRIP → fill `seen` + `why` → post a
   progress line per shot with the strip path.
4. `npm run finish -- <slug>` and announce the result (VIDEO READY block, per AGENTS.md §6).
