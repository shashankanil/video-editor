---
name: first-cut
description: Turn raw footage into a first cut. Use when the user has clips and wants a film.
---

# First cut

1. `get_state` and `list_assets`. If the user named files that aren't there, `import_assets`.
2. Look before choosing. For each video, `look` at 8 to 12 times spread over its length, then closer around anything promising. Save what you saw with `update_asset` so nobody has to look twice.
3. Settle the brief: what it is about, and how long. Ask only if a wrong guess would waste the user's time.
4. Build it in one go with `set_clips`.
   - Open on the strongest picture, not the earliest.
   - Leave out setup, camera shake and the moment someone reaches for the stop button.
   - Change the size or angle of the shot between neighbours. Two similar shots in a row look like a mistake.
   - Give a new place 3 to 5 seconds. Details need 1.5 to 3.
   - Films are 1920 by 1080. A clip of another shape is cropped to fill it: set `focus` so the subject stays in view, and `fill: false` only when the edges matter.
5. `look` at the film just before and just after each join. Fix anything that flashes or jumps.
6. `play` from the start, and tell the user the length, the order and any choice you were unsure about.

You can't hear the footage. Don't claim to know what anyone says. If speech matters, ask the user where the good lines are.
