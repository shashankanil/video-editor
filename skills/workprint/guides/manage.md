---
name: manage
description: Run Workprint itself for the user - films, versions and the library, what the window shows, skills, which agents have Workprint, linked computers, and letting agents on other computers in. Use for settings, tidying up, and showing the user something.
---

# Managing Workprint

Everything the user can do in the window has a tool.

**Films.** `get_state` lists them, with the last changes that `undo` would take back. Give it a film's id to read that film without opening it. To try another version, `duplicate` the film first: the copy opens, and the first stays as it was. `duplicate` also copies designs and scenes. A copy of a built-in design can be changed.

**The library.** `list_assets` marks files that are `missing`. Find where the file went, then `relink_asset`. Everything that uses it stays as it was. It also swaps a rough copy for a better one, if the new one is at least as long as what the films use. `reveal` shows a file in Finder.

**The window.** `show` takes the user to a page, or straight to a clip, title, design, scene or skill. `play` plays, pauses, goes to a time and mutes. `get_state` says what they are looking at now under `watching`, with what they have selected, so "this clip" means `selected`. Don't move the window while they are working in it, unless they asked to see something.

**Skills.** `save_skill` writes one, or replaces it. `delete_skill` can't be undone.

**Settings.** Change these only when the user asks, and say what you changed:

| | |
| --- | --- |
| Which agents here have Workprint | `list_agents`, `set_agent` |
| Computers that render for this one | `list_environments`, `link_computer`, `unlink_computer`, `set_up_environment` with `on` |
| Agents on other computers | `get_network`, `set_network` |

`set_agent`, `link_computer`, `unlink_computer` and `set_network` work only for agents on Workprint's own computer. From elsewhere, ask the user to do it there.

`set_network` never gives you the key. On Workprint's computer, `workprint network` prints the full command to run on the other one. Suggest Tailscale before `lan`: it is encrypted. `new_key` shuts out everyone who joined before.
