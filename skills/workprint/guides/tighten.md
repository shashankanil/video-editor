---
name: tighten
description: Make a film shorter without losing what matters. Use when the user says it drags, or gives a target length.
---

# Tighten

1. `get_state` for the length. Work out how much has to go.
2. `look` through the film every few seconds. List what each clip adds.
3. Cut in this order, and stop when it's short enough:
   1. Whole clips that repeat another clip's job.
   2. Slow starts and ends of clips.
   3. Pauses in speech. `inspect` the film for `silence`, which gives film times ready for `cut_ranges`. Leave about 0.2 seconds at each side, and leave a pause that means something.
   4. Repeated and dropped sentences. `transcribe`, then `inspect` with `want: ["speech"], words: true`, and cut between words, never inside one.
   5. The middle of long holds, only where the picture barely changes. Otherwise it jumps.
4. Send all the cuts in one `cut_ranges` call. Its times are from before the call, so you don't have to add up shifts, and the user can undo it as one step.
5. `look` on both sides of every new join. Where someone jumps, cover it with a cutaway (`add_layer`), or go closer on one side (`update_clip` with `zoom: 1.2`).
6. Say what went and the new length. Name anything you cut that the user might miss.

Put subtitles on after cutting, not before.
