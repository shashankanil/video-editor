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
   3. The middle of long holds, only where the picture barely changes. Otherwise it jumps.
4. Send all the cuts in one `cut_ranges` call. Its times are from before the call, so you don't have to add up shifts, and the user can undo it as one step.
5. `look` on both sides of every new join.
6. Say what went and the new length. Name anything you cut that the user might miss.

There may be speech you can't hear. Avoid cutting inside a shot of someone talking, and say so if you had to.
