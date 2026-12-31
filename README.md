<p align="center"><img src="docs/icon.png" width="128" alt=""></p>
<h1 align="center">Workprint</h1>
<p align="center">A light video player that AI agents can edit in. You watch; they cut.</p>

<p align="center"><img src="docs/watch.jpg" alt="A film in Workprint, with its clips below it"></p>

Ask Claude Code, Codex or another agent for a film. It works in Workprint while you watch, and you can undo any edit it makes.

> Put my footage on a floating 3D screen with a neon title, then cut to the astronaut for four seconds.

**[Download for Mac](https://github.com/shashankanil/workprint/releases/latest)** (Apple silicon, macOS 13 or later)

The app isn't signed by Apple yet, so macOS blocks it the first time. Open it once, then go to **System Settings > Privacy & Security** and choose **Open Anyway**.

## What it does

- **Watch.** Play a video or your film. Trim, split, reorder and reframe clips on the strip below it. Set their speed, volume, colour, zoom, and how one becomes the next.
- **Sound.** Music and voice-overs under the film. Music drops by itself while people speak.
- **Speech.** Turned into words on your own computer, so agents can cut to what is said and make subtitles.
- **Assets.** Your videos, sounds, pictures and 3D models. Files stay where they are and are never changed.
- **Designs.** Titles, name tags, captions and cards. Agents can make new ones.
- **Scenes.** Video made with code, in four engines. Start from a ready-made one, turn its knobs, and render it to a clip.
- **Export.** An H.264 MP4 in `Movies/Workprint`, up to 4K, at the loudness YouTube or podcasts want, with subtitles on the picture or beside it.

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

`workprint status` shows what a computer can render.

## Agents on other computers

Agents on your other computers can edit in the Workprint on this one, and the other way round. It's off until you turn it on.

1. **Where the film is:** turn on **Over Tailscale** on the Agents page, or run `workprint network tailscale` on Linux. It shows an address and a key.
2. **Where the agent is:** paste what it shows.
   - With Workprint installed there, for every agent: `workprint join http://100.x.y.z:47800 <key>`. Files the agent uses are sent over by themselves.
   - Without it, straight from Claude Code: `claude mcp add --transport http workprint http://100.x.y.z:47800/mcp --header "Authorization: Bearer <key>"`. Other agents that take an HTTP server work the same way.

Tailscale encrypts what is sent. **This network** does the same on your home or office network, but there others could read it. **New key** shuts out everyone who joined. `workprint join off` and `workprint network off` go back.

On the open internet, put HTTPS in front: `workprint serve --url https://your.address` behind a proxy. For `workprint mcp` in a container, set `WORKPRINT_URL` and `WORKPRINT_TOKEN` instead of joining.

## What agents can do

Everything you can do in the window, and more. 65 tools, in the same place for every agent:

| | |
| --- | --- |
| Know the footage | `list_assets`, `import_assets`, `update_asset`, `remove_asset`, `relink_asset`, `look`, `inspect`, `transcribe`, `cancel_transcription` |
| Films | `get_state`, `new_film`, `open_film`, `rename_film`, `delete_film`, `duplicate`, `play`, `show`, `undo`, `redo` |
| Cut | `edit_batch`, `set_clips`, `add_clip`, `update_clip`, `remove`, `split`, `cut_ranges` |
| Over and under | `add_layer`, `update_layer`, `add_sound`, `update_sound`, `set_captions` |
| Designs | `list_designs`, `get_design`, `save_design`, `delete_design`, `add_design`, `update_design` |
| Scenes | `list_scenes`, `start_scene`, `update_scene`, `get_scene`, `save_scene`, `delete_scene`, `preview_scene`, `render_scene`, `scene_status`, `cancel_scene`, `list_environments`, `set_up_environment` |
| Finish | `export`, `export_status`, `cancel_export`, `upload_url`, `download_url`, `reveal` |
| Skills | `list_skills`, `get_skill`, `save_skill`, `delete_skill` |
| Settings | `list_agents`, `set_agent`, `link_computer`, `unlink_computer`, `get_network`, `set_network` |

## Safety

Scenes are programs that agents write, so they run shut in. They have no network, and see no files except the ones the scene names. On Linux that is done with bubblewrap, on the Mac with the system's own sandbox. Workprint listens only on its own computer until you let others in, and always needs a key. Web pages can't connect. Only agents on its own computer can change who gets in, link computers, or switch agents on and off. No tool gives out the key.

## Limits

- Films are 1920 × 1080 at 30 frames a second. A larger export is scaled up.
- Agents see frames, read speech and measure sound. They can't judge how a voice or a song feels.
- Turning speech into words downloads 190 MB the first time. It handles many languages, some better than others.

## How it is built

Rust and [Tauri](https://tauri.app), with plain HTML, CSS and JavaScript. There is no bundled browser or ffmpeg in the Mac app: macOS plays, draws and exports.

| Where | What |
| --- | --- |
| `src-tauri/src/store.rs` | The library, films, every edit, and undo |
| `src-tauri/src/app.rs` | Every action by name. The window and agents both go through it |
| `src-tauri/src/mcp.rs`, `connector.rs`, `agents.rs` | The MCP server, what agents start, and adding it to their settings |
| `src-tauri/src/net.rs` | Letting agents on other computers in, and joining another Workprint |
| `src-tauri/src/mix.rs`, `speech.rs`, `inspect.rs` | The film's sound, speech to words, and measuring |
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
