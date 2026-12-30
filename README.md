<p align="center"><img src="docs/icon.png" width="128" alt=""></p>
<h1 align="center">Workprint</h1>
<p align="center">A light video player that AI agents can edit in. You watch; they cut.</p>

<p align="center"><img src="docs/watch.jpg" alt="A film in Workprint, with its clips below it"></p>

Ask Claude Code, Codex or another agent for a film. It works in Workprint while you watch, and you can undo anything it does.

> Put my footage on a floating 3D screen with a neon title, then cut to the astronaut for four seconds.

**[Download for Mac](https://github.com/shashankanil/workprint/releases/latest)** (Apple silicon, macOS 13 or later)

The app isn't signed by Apple yet, so macOS blocks it the first time. Open it once, then go to **System Settings > Privacy & Security** and choose **Open Anyway**.

## What it does

- **Watch.** Play a video or your film. Trim, split, reorder and reframe clips on the strip below it.
- **Assets.** Your videos, sounds, pictures and 3D models. Files stay where they are and are never changed.
- **Designs.** Titles, name tags, captions and cards. Agents can make new ones.
- **Scenes.** Video made with code, in four engines. Start from a ready-made one, turn its knobs, and render it to a clip.
- **Export.** A 1080p H.264 MP4 in `Movies/Workprint`.

<img src="docs/scenes.jpg" alt="Ready-made scenes in three.js, shaders, Blender and CUDA">
<img src="docs/scene.jpg" alt="One scene, playing live beside its controls">

| Engine | Good for | Runs on |
| --- | --- | --- |
| three.js | Footage on planes in space, 3D words, particles | Everything |
| Shader | Moving backgrounds, light, abstract pictures | Everything |
| Blender | Realistic light, materials, reflections | A Mac with Blender installed, or Linux |
| CUDA | Simulations, millions of points, heavy pixel work | Linux with an NVIDIA card |

## Agents connect by themselves

When you open Workprint, it adds its tools and guides to the agents already on your Mac: Claude Code, Codex, Cursor, Gemini CLI, OpenCode, Grok, Droid, Pi, Claude, VS Code and Zed. It changes only its own entry in each one's settings, and keeps a copy of the file from before. The **Agents** page has a switch for each.

Sessions that were already open need a restart to see it.

## Render on another computer

Install Workprint on a Linux computer (x86_64). This needs `bubblewrap` and no root:

```sh
curl -fsSL https://raw.githubusercontent.com/shashankanil/workprint/main/install.sh | sh -s -- blender cuda
```

Leave out `blender` (a 387 MB download) or `cuda` if you don't need them. It adds itself to the agents on that computer too, unless you add `--no-agents`.

- **From your Mac:** on the Agents page, link it by its SSH address. Scenes that need Blender or CUDA render there, and the video comes back to your library.
- **For agents on that computer:** they already have it. They edit, render and export there with no window.
- **For agents somewhere else:** install Workprint next to them, and set `WORKPRINT_URL` and `WORKPRINT_TOKEN` for `workprint mcp`. Agents that take a web address can use `https://…/mcp` with the token as a bearer token. The token is in `~/.local/share/workprint/token`. Start the server with `workprint serve --host <address> --url <https address>`, and put HTTPS or a private network such as Tailscale in front of it.

`workprint status` shows what a computer can render.

## Safety

Scenes are programs that agents write, so they run shut in. They have no network, and see no files except the ones the scene names. On Linux that is done with bubblewrap, on the Mac with the system's own sandbox. The server listens only on its own computer unless you say otherwise, and needs a key.

## Limits

- Films are 1920 × 1080 at 30 frames a second.
- Each clip keeps its own sound. There is no separate music track yet.
- Agents see frames but can't hear, so they can't cut to speech yet.

## How it is built

Rust and [Tauri](https://tauri.app), with plain HTML, CSS and JavaScript. There is no bundled browser or ffmpeg in the Mac app: macOS plays, draws and exports.

| Where | What |
| --- | --- |
| `src-tauri/src/store.rs` | The library, films, every edit, and undo |
| `src-tauri/src/app.rs` | Every action by name. The window and agents both go through it |
| `src-tauri/src/mcp.rs`, `connector.rs`, `agents.rs` | The MCP server, what agents start, and adding it to their settings |
| `src-tauri/src/scenes.rs`, `engines/`, `sandbox.rs` | Rendering scenes, shut in |
| `src-tauri/src/machines.rs`, `server.rs` | Linked computers, and running without a window |
| `src-tauri/src/media/`, `render/` | Reading and writing video, and drawing pages to pictures |
| `ui/`, `designs/`, `scenes/`, `skills/` | The window, and what comes with it |

```sh
(cd src-tauri && cargo test)                       # needs ffmpeg, to make test videos
npx @tauri-apps/cli@2 build --bundles app          # the Mac app
(cd src-tauri && cargo build --no-default-features) # the Linux server
tests/run.sh <folder>                              # presses the window's real buttons
node tests/scenes.mjs <folder>                     # renders in every engine that is ready
```
