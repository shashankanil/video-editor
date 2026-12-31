---
name: remote
description: Work with a Workprint on another computer, move files to and from it, and render where the graphics card is. Use when files or rendering are on a different machine.
---

# Another computer

There are two ways it can be set up. `list_environments` shows which computers can render what.

**Workprint is here, and a linked computer renders.** You do nothing special. `render_scene` picks a computer that can do the job, sends the files, and brings the video back. Use `on` to choose: `"here"`, or a computer's name. `link_computer` adds one when the user asks, if their SSH key already opens it.

**Workprint itself is on another computer.** That one lets others in with a switch on its Agents page, or `workprint network tailscale` on a server. Then, where you are:

- With Workprint installed: `workprint join <address> <key>`. Every agent here then works in that film. `workprint join off` goes back.
- Without it: add `<address>/mcp` to the agent as an HTTP server, with the header `Authorization: Bearer <key>`.

The other computer shows both, filled in. The key lets anyone holding it edit, so don't put it in a file others can read.

- Send a file: after `join`, `import_assets` sends files and folders from your computer by itself. Otherwise use `upload_url` with the file's name, then run the `curl` command it gives you. The answer is the new asset. If the connection drops, run it again with the same link.
- Get a file: `download_url` for an asset, or with no arguments for the last export and its .srt. Then `curl -o film.mp4 '<url>'`.
- On a server nobody sees a window. `play` does nothing, so check with `look`.
- "Doesn't answer" means Workprint is closed there, the computer is asleep, or it is off the network. Tell the user. Nothing already done is lost.

**An engine isn't ready.** If `list_environments` says `can_set_up`, tell the user what will be downloaded and how large it is, call `set_up_environment` (with `on` for a linked computer), and check again until it is ready. If it can't be set up, three.js and shaders work everywhere and can often do the job.
