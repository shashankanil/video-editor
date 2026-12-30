# The video editor fork

This is an unofficial fork of [T3 Code](https://github.com/pingdotgg/t3code). It is not made or
endorsed by the T3 Code authors. Their licence and copyright notices stay in place (`LICENSE`), and
`TRADEMARK.md` asks forks to use their own name and logo before anything is given to other people.

"Video Editor" is a placeholder name.

## What we added

| Path                                   | What it is                                                                           |
| -------------------------------------- | ------------------------------------------------------------------------------------ |
| `packages/product`                     | The app's identity: name, ids, folders, ports, URL scheme, update feed, icon         |
| `packages/video-contract`              | Types and calls shared by the screens and the server                                 |
| `packages/video`                       | Project format, edit rules, comparison, HyperFrames composition and rendering        |
| `apps/server/src/mcp/toolkits/video`   | The tools agents call                                                                |
| `apps/server/src/video`                | The calls the screens make                                                           |
| `apps/web/src/components/video`        | The screens: new thread, the video panel, cards, question, header and sidebar pieces |
| `packages/client-runtime/src/video.ts` | Rules the screens share: lengths, words, mentions, card placement, status            |
| `scripts/write-product-icons.ts`       | Draws every icon size from `packages/product/icon.svg`                               |

### Renaming the app

1. Edit `packages/product/src/product.ts` and replace `packages/product/icon.svg`.
2. Set the same name as `productName` in `apps/desktop/package.json`; Electron reads it from there.
   A test fails if the two differ.
3. Run `node scripts/write-product-icons.ts`.

Changing `dataDirectory`, `slug` or `appId` after people have used the app leaves their data behind.

Upstream's own tests expect T3 Code's names, so they run with `packages/product/src/upstream.ts`
through an alias in the Vitest configs. That is why none of them needed editing. The tests in
`packages/product` run with the real identity and check it shares nothing with T3 Code.

### How a project works

A project is a folder: `project.json`, `versions/`, `proposals/`, `questions/`, `footage/`, `jobs/`,
and `media/`, `previews/`, `exports/`, `cache/`. Everything but `cache/` matters.

- Each thread edits its own cut. **Main** changes only when the user edits it or brings a cut in,
  and that is one undoable step. An agent is refused on Main and on another thread's cut.
- A locked shot is refused in `packages/video/src/edit.ts`, the one place every edit goes through.
  Only the user can unlock. An agent that may write files could still edit `project.json` by hand;
  locks do not protect against that.
- Versions are whole cuts and are never rewritten.
- Comparing a cut with Main, another cut or the original footage gives a list of changes. Each can
  be rejected and accepted again.

### Rendering

HyperFrames is pinned at 0.10.80 (Apache-2.0) and used as a library in a separate process. We do not
use its command line tool, which reports usage. The app never uses an installed Chrome:

| Variable                                              | Needed                                        |
| ----------------------------------------------------- | --------------------------------------------- |
| `HYPERFRAMES_BROWSER_PATH`                            | Yes: a `chrome-headless-shell` binary         |
| `HYPERFRAMES_FFMPEG_PATH`, `HYPERFRAMES_FFPROBE_PATH` | When `ffmpeg` and `ffprobe` are not on `PATH` |

The render tests skip themselves when these are not set.

## Upstream files we changed

Most changes are one import and one replaced name.

### Identity

| Files                                                                                                                                                                                                                                 | Why                                                                                                                        |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `apps/desktop/src/app/`: `DesktopApp`, `DesktopCliCommand`, `DesktopCliShim`, `DesktopEarlyElectronStartup`, `DesktopEnvironment`, `DesktopLegacyLocalStorage`, `DesktopStatePaths`, `DesktopUserData`                                | Name, app id, port, terminal command, profile and data folders. The Electron profile also decides the single-instance lock |
| `apps/desktop/src/app/DesktopStartupRecovery.ts`, `updates/DesktopUpdates.ts`                                                                                                                                                         | No update feed or releases page until we have one                                                                          |
| `apps/desktop/src/electron/ElectronProtocol.ts`, `apps/server/src/httpCors.ts`, `packages/shared/src/remote.ts`                                                                                                                       | URL scheme                                                                                                                 |
| `apps/desktop/src/compileCache.ts`, `apps/desktop/src/wsl/DesktopWslEnvironment.ts`, `apps/server/src/cliCompileCache.ts`, `apps/server/src/cli/browser.ts`, `packages/shared/src/desktopAppControl.ts`, `packages/ssh/src/tunnel.ts` | Cache, runtime, socket and remote folders                                                                                  |
| `apps/server/src/config.ts`, `scripts/dev-runner.ts`, `scripts/scenarios/start-app.ts`                                                                                                                                                | Ports. The dev runner also copied T3 Code's database                                                                       |
| `apps/server/src/os-jank.ts`                                                                                                                                                                                                          | Data folder. Ignores a `T3CODE_HOME` inherited from a T3 Code terminal when it points at T3 Code's own folder              |
| `apps/server/src/cloud/bootService.ts`, `serviceLauncher.ts`, `process/agentScope.ts`, `entrypoint.test.ts`                                                                                                                           | Names of the background service and of systemd scopes                                                                      |
| `apps/server/src/project/AgentSessionScanner.ts`                                                                                                                                                                                      | Skips our worktrees as well as T3 Code's                                                                                   |
| `apps/server/src/telemetry/AnalyticsService.ts`, `packages/shared/src/otelEnvironment.ts`                                                                                                                                             | Usage data is off: it would have gone to T3 Code                                                                           |
| `packages/shared/src/managedPolicyFile.ts`                                                                                                                                                                                            | macOS managed preferences use our app id                                                                                   |
| `apps/web/src/branding.ts`, `apps/web/vite.config.ts`, `apps/web/public/manifest.webmanifest`                                                                                                                                         | Window title, start page, web app name, dev port                                                                           |
| `apps/desktop/scripts/electron-launcher.mjs`, `scripts/build-desktop-artifact.ts`                                                                                                                                                     | Bundle name, id, scheme and file names; a plain DMG background                                                             |
| `assets/{dev,prod,nightly}`, `apps/web/public` images                                                                                                                                                                                 | Our icon                                                                                                                   |

### Video

| Files                                                                                                                                                                                 | Why                                                                                         |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `apps/server/src/mcp/McpHttpServer.ts`                                                                                                                                                | Registers the agent tools                                                                   |
| `apps/server/src/server.ts`, `ws.ts`, `auth/RpcAuthorization.ts`, `observability/RpcInstrumentation.ts`, `packages/contracts/src/rpc.ts`, `packages/client-runtime/src/rpc/client.ts` | Serve the screens' calls                                                                    |
| `packages/shared/src/t3McpToolPresentation.ts`, `packages/client-runtime/src/t3ToolSummary.ts`                                                                                        | How the tools read in a thread. The summary is English only, so no translation file changes |
| `apps/server/src/provider/agentContextBudget.json`, `evals/mcp-tool-use/run.ts`                                                                                                       | Upstream's list of tools and its size: 84,610 bytes, was 65,481                             |

### Screens

Each of these is a hook, a slot or a label; what it shows lives in `apps/web/src/components/video`.

| Files                                                                                                                                                                                                                       | Why                                                                                                                       |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `apps/web/src/components/ChatView.tsx`                                                                                                                                                                                      | Provides the thread's film to everything below it; footage and Main on a new thread; adds the picked footage when sending |
| `chat/ChatComposer.tsx`, `chat/useComposerMenuItems.ts`                                                                                                                                                                     | The film's question above the message, the placeholder, and shots, times, words and clips under `@`                       |
| `ComposerPromptEditorTiptap.tsx`, `chat/CollapsedComposerPromptPreview.tsx`, `ChatMarkdown.tsx`, `pierre-icons.ts`, `packages/shared/src/markdownFileIcon.ts`                                                               | Names and icons for mentions of a part of a clip; clicking one shows it                                                   |
| `chat/MessagesTimeline.tsx`, `MessagesTimeline.logic.ts`, `session-logic.ts`                                                                                                                                                | A row for the cut, proposal and export cards                                                                              |
| `chat/ChatHeader.tsx`, `chat/DraftHeroHeadline.tsx`                                                                                                                                                                         | The cut's menu, Bring into Main and Export; the new thread's headline                                                     |
| `RightPanelTabs.tsx`, `chat/RightPanelSurfaceContent.tsx`, `chat/ChatRightPanel.tsx`, `rightPanelStore.ts`, `closedViewStore.ts`, `reopenClosedView.ts`, `lib/copyThreadReference.ts`, `hooks/usePreviewPanelInlineSize.ts` | The panel's video tabs, and a wider default for them                                                                      |
| `sidebar/SidebarThreadRow.tsx`                                                                                                                                                                                              | A thread's cut, its length and its status                                                                                 |
| `sidebar/SidebarChrome.tsx`, `ui/standalone-page.tsx`                                                                                                                                                                       | Our name in place of the T3 wordmark                                                                                      |
| `hooks/useHiddenNavigationEntries.ts`                                                                                                                                                                                       | Pull requests and Issues start hidden; Settings still shows them                                                          |
| `chat/TimelineToolActivityIcon.tsx`, `packages/client-runtime/src/work-log/entryIcon.ts`, `apps/mobile` `thread-work-log.tsx` and `AppSymbol.android.tsx`, `apps/mobile-nitro` `Timeline.tsx`                               | A film icon for the video tools                                                                                           |
| `packages/client-runtime/src/operations/threadTitle.ts`                                                                                                                                                                     | Leaves a clip's internal id out of the title made from a first message                                                    |
| `index.css`                                                                                                                                                                                                                 | Colours for proposed changes                                                                                              |

### Build

| Files                                                                                                         | Why                                                                                      |
| ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `apps/server/vite.config.ts`                                                                                  | Builds the render worker beside the server; test alias                                   |
| `scripts/lib/cli-external-packages.ts`, `scripts/build-desktop-artifact.ts`                                   | Keep HyperFrames out of the bundle and ship it as a package                              |
| `pnpm-workspace.yaml`                                                                                         | Stops Puppeteer's install script, which downloads Chrome                                 |
| `knip.jsonc`                                                                                                  | Knows the render package and the icon script are used                                    |
| `scripts/lib/third-party-licenses.ts`, `third-party-licenses.config.json`, `third-party-licenses/spdx`        | Licence notices for HyperFrames, Puppeteer and libvips; our packages are not third party |
| `vite.config.ts`, `apps/desktop/vite.config.ts`, `packages/client-runtime/vite.config.ts`                     | Test alias                                                                               |
| `package.json` of `apps/{desktop,server,web}`, `packages/{contracts,shared,ssh}`, `scripts`; `pnpm-lock.yaml` | Dependencies                                                                             |

`git diff --stat aeb0d6df6cb -- . ':!packages/product' ':!packages/video*'` shows the current list.

### Still T3 Code

- About a thousand mentions in the app's own text.
- The MCP server is still called `t3-code`; agents' saved permissions use that name.
- Starting a remote server over SSH installs T3 Code's published server, which has no video tools.
- `/etc/t3code`, `/Library/Application Support/T3Code` and the Windows registry key for managed
  policy; `~/.t3/device` on remote device hosts; the Linux screen capture helpers; the phone apps, which
  show a video thread as an ordinary one.
- Rendering does not work from inside WSL.

## Agent code stays identical to T3 Code

The ACP packages, the providers and the adapters are never edited here. This fails if any of them
differs from the T3 Code commit we are based on:

```sh
node scripts/check-agent-code.mjs
```

Outside Full access, Claude may therefore ask before it uses our read-only video tools: the list of
tools it may use without asking lives in T3 Code's adapter.

## Pulling upstream updates

`upstream` is fetch only; its push address is `DISABLED`.

```sh
git fetch upstream
git switch -c update-upstream main-editor
git merge upstream/main
pnpm install
```

- Conflicts in `pnpm-lock.yaml`: take upstream's file, then run `pnpm install`.
- Conflicts in icons: take ours, or run `node scripts/write-product-icons.ts`.
- `agentContextBudget.json`: run `AgentContextBudget.test.ts` and record what it measures.

Set `upstreamCommit` in `scripts/check-agent-code.mjs` to the upstream commit you merged and run it.

Then look for new places that name T3 Code, which no test can find:

```sh
git diff main-editor...upstream/main -- '*.ts' '*.tsx' '*.mjs' | grep -E '^\+.*(t3code|T3 Code|\.t3\b|com\.t3tools|t3\.codes)'
```

Run the tests of `packages/product`, `packages/video`, `apps/server/src/video`,
`apps/server/src/mcp/toolkits/video`, `packages/shared`, `apps/desktop` and `scripts`, then merge
`update-upstream` into `main-editor`.

## To check on a Mac

Nothing here has run on macOS yet.

- **Playback.** HEVC and ProRes clips in Electron's player; scrubbing a
  long file; the footage picker and dropped files.

- **Beside T3 Code.** Both open at once, with separate data (`~/.videoeditor`), ports, Dock icons and
  `videoeditor://` links. Quit one: the other stays.
- **Native modules.** `node-pty`, `koffi`, `ffi-rs`, `@napi-rs/keyring`, `onnxruntime-node`,
  `@transcribe-cpp` and `sharp` (HyperFrames uses it) load as arm64 inside the packaged app.
- **ffmpeg and ffprobe.** None is shipped yet. A darwin-arm64 build has to be chosen, signed and put
  outside the asar archive. A GPL build brings libx264; an LGPL build has to use VideoToolbox.
- **Render browser.** `chrome-headless-shell` 158.0.8127.107 exists for `mac-arm64`. Google's builds
  no longer support macOS 12. It needs a signature of its own and no quarantine flag.
- **Render worker.** `renderWorker.mjs` starts from the packaged app with
  `ELECTRON_RUN_AS_NODE=1`. HyperFrames reads files beside its modules, so it may need to be listed in
  `asarUnpack` in `scripts/build-desktop-artifact.ts`.
- **Signing and notarization.** Hardened runtime, entitlements for the helpers above, our own team
  id. The unsigned build needs right-click, Open.
- **Permissions.** Desktop, Documents and external disk prompts when importing media; the keychain
  item under the new name; microphone and screen capture prompts with the new name.
- **Packaging.** `node scripts/build-desktop-artifact.ts --platform mac --target dmg --arch arm64`,
  the DMG's look, and that no update check runs.
- **Quality.** Export 1080p in both shapes and compare colour, sound sync and speed with this
  Linux build.
