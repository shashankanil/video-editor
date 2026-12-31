---
name: first-cut
description: Turn raw footage into a first cut. Use when the user has clips and wants a film.
---

# First cut

1. `get_state` and `list_assets`. If the user named files that aren't there, `import_assets`.
2. Look before choosing. `inspect` a video for `shots`, so you `look` once in each shot instead of at random, then closer around anything promising. One with no cuts in it: `look` at 8 to 12 times spread over its length. Save what you saw with `update_asset` so nobody has to look twice.
3. If people talk in it, `transcribe` the videos and read them with `inspect` (`want: ["speech"]`). Choose the lines first and the pictures second. Tell the user the first time: it downloads 190 MB.
4. Settle the brief: what it is about, and how long. Ask only if a wrong guess would waste the user's time.
5. Build it in one go with `set_clips`.
   - Open on the strongest picture, not the earliest.
   - Leave out setup, camera shake and the moment someone reaches for the stop button.
   - Change the size or angle of the shot between neighbours. Two similar shots in a row look like a mistake.
   - Give a new place 3 to 5 seconds. Details need 1.5 to 3.
   - Cut to speech from the word times (`words: true`): start about 0.1 seconds before the first word and end 0.2 after the last.
   - Cover a jump in someone's speech with a cutaway: `add_layer` at full width, and the voice goes on under it.
   - Plain cuts between shots. A dissolve is for time passing, and black for a new chapter (`join`).
   - Films are 1920 by 1080. A clip of another shape is cropped to fill it: set `focus` so the subject stays in view, and `fill: false` only when the edges matter.
6. `look` at the film just before and just after each join. Fix anything that flashes or jumps.
7. `play` from the start, and tell the user the length, the order and any choice you were unsure about.

Music, voices and levels are in the `sound` guide. You know words and levels, not how a voice or a song feels, so ask the user about those.
