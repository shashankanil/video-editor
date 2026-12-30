---
name: remote
description: Work with a Workprint on another computer, move files to and from it, and render where the graphics card is. Use when files or rendering are on a different machine.
---

# Another computer

There are two ways it can be set up. `list_environments` shows which computers can render what.

**Workprint is here, and a linked computer renders.** You do nothing special. `render_scene` picks a computer that can do the job, sends the files, and brings the video back. Use `on` to choose: `"here"`, or a computer's name. Only the user can link one, on Workprint's Agents page.

**Workprint itself is on another computer**, for example a server you reach over MCP.

- Send a file: `upload_url` with its name, then run the `curl` command it gives you. The answer is the new asset. `import_assets` is only for files already on that computer.
- Get a file: `download_url` for an asset, or with no arguments for the last export. Then `curl -o film.mp4 '<url>'`.
- Nobody sees a window there. `play` does nothing, so check with `look`.

**An engine isn't ready.** If `list_environments` says `can_set_up`, tell the user what will be downloaded and how large it is, call `set_up_environment`, and check again until it is ready. If it can't be set up, three.js and shaders work everywhere and can often do the job.
