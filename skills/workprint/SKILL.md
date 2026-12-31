---
name: workprint
description: Make and edit videos in Workprint - cut footage, cut to speech, add music, subtitles and titles, correct colour, build 3D and generated scenes with three.js, shaders, Blender or CUDA, and export an MP4. Use when the user wants a video made, edited, shortened, titled or rendered, or mentions Workprint.
---

# Workprint

Workprint is a video player that you edit in through its MCP tools. The user watches the film change as you work. If the tools aren't listed, ask the user to open Workprint and restart this session.

Start with `get_state`. Then read the guide for the job with `get_skill`:

| Job | Guide |
| --- | --- |
| Footage into a film | `first-cut` |
| Make it shorter | `tighten` |
| Music, voice-overs, levels, speech | `sound` |
| Titles, captions, name tags, cards | `designs` |
| 3D, footage on planes in space, particles, generated pictures | `scenes` |
| Realistic 3D with light and materials | `blender` |
| Simulations and heavy pixel work on an NVIDIA card | `cuda` |
| Workprint is on another computer, or something can't render here | `remote` |
| Check and export | `finish` |
| Films and versions, moved files, what the user sees, agents, linked computers, network | `manage` |

## Always

- Look before you change something and after: `look` for films, `preview_scene` for scenes. For sound, `inspect` measures levels and silence, and `transcribe` gives the words. You can't watch or listen, so don't claim to.
- Do related changes in one call (`edit_batch`, or `set_clips` and `cut_ranges`), so the user can undo them in one step.
- Source files are never changed. Every edit can be undone.
- Tell the user what you made, how long it is and what you weren't sure of.
