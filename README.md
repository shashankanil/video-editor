# Workprint

A light video player for the Mac that AI agents can edit in. You watch; they cut.

Agents connect over [MCP](https://modelcontextprotocol.io) from the app you already use them in. Everything they do shows up in the player as it happens, and you can undo it.

- **Watch:** play a video or your film. Trim, split, reorder and reframe clips on the strip below it.
- **Assets:** your videos, sounds and images. Files stay where they are and are never changed.
- **Designs:** titles, name tags, captions and cards. Agents can make new ones in HTML and CSS.
- **Agents:** the command that connects your agent, and the skills it reads before it starts.

Export writes an H.264 MP4 to `Movies/Workprint`.

## How it is built

Rust and [Tauri](https://tauri.app), with a plain HTML, CSS and JavaScript window. There is no bundled browser or ffmpeg: macOS plays, reads and exports the video.

| File | What it does |
| --- | --- |
| `src-tauri/src/store.rs` | The library, films, designs, every edit, and undo |
| `src-tauri/src/app.rs` | Every action by name. The window and agents both go through it |
| `src-tauri/src/mcp.rs` | The MCP server, on this Mac only and behind a private key |
| `src-tauri/src/media.rs` | Reading files, stills and export, with AVFoundation |
| `src-tauri/src/render.rs` | Draws designs to pictures for export |
| `ui/` | The window. `design.js` draws designs for both the preview and the export |
| `designs/`, `skills/` | What comes with the app |

## Work on it

```sh
cd src-tauri && cargo test                  # needs ffmpeg, to make test videos
npx @tauri-apps/cli@2 build --bundles app   # from the main folder
tests/run.sh /tmp/some-folder               # presses the real buttons; the folder needs a film with a few clips
```
