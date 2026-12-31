---
name: finish
description: Check a film and export it. Use when the user wants the finished file.
---

# Finish

1. `get_state`. Read every design's text for spelling, and check that none runs past the end or overlaps another by accident.
2. `look` at the first frame, the last frame, both sides of each join, and the middle of each design.
3. Fix clear mistakes. Ask about matters of taste.
4. `inspect` the film for `loudness` and `silence`. A peak above -1 dB, or a silence nobody meant, needs fixing: see the sound guide.
5. `list_scenes`. If one in the film is `stale`, its code changed after it was rendered: `render_scene` it again.
6. `export` with what the user needs, and leave out the rest:
   - `loudness`: -14 for YouTube and most sites, -16 for podcasts.
   - `subtitles`: `drawn` on the picture, `file` for an .srt beside it that sites can take, or `both`.
   - `height`: 1080, or 720 for a smaller file. `quality`: `small` to send in a chat, `high`, or `best` to edit again later.
7. Then `export_status`, which waits for it. If it says `running`, call it again; don't sleep in between. Give the user the file's path and length. If you are on a different computer from Workprint, use `download_url`.
