# Workprint, the video editor fork

Workprint is an unofficial fork of [T3 Code](https://github.com/pingdotgg/t3code). It is not made or
endorsed by the T3 Code authors. Their licence and copyright notices stay in place (`LICENSE`), and
`TRADEMARK.md` asks forks to use their own name and logo before anything is given to other people.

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
| `scripts/write-product-icons.ts`       | Draws every icon size from the drawings in `packages/product`                        |

### Renaming the app

1. Edit `packages/product/src/product.ts` and replace `icon.svg`, `icon-32.svg` and
   `icon-16.svg` beside it.
2. Set the same name as `productName` in `apps/desktop/package.json`; Electron reads it from there.
   A test fails if the two differ.
3. Run `node scripts/write-product-icons.ts`.

Changing `dataDirectory`, `slug` or `appId` after people have used the app leaves their data behind.

Upstream's own tests expect T3 Code's names, so they run with `packages/product/src/upstream.ts`
through an alias in the Vitest configs. That is why none of them needed editing. The tests in
`packages/product` run with the real identity and check it shares nothing with T3 Code.

### Our name in T3 Code's text

`packages/product/src/rebrand.ts` holds the rules that turn T3 Code's name, its `t3` command and its
links into ours. `buildPlugin.ts` applies them while Vite reads the source of the web app, the desktop
app and the server, so upstream's strings and translation files stay untouched and new ones are
covered after a merge. A translation is found by a hash of its English text, so the plugin also adds
the keys for the changed text.

It leaves alone what agents read (`AGENT_CODE` in `buildPlugin.ts`), names that code compares, and the
commands that install T3 Code's own command line. It is off in tests, and a server started from source
is not built, so its messages still say T3 Code. `t3Services` in `product.ts` hides what only works
with T3 Tools' services: usage data, feedback, T3 Connect notifications and the phone app's links.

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
use its command line tool, which reports usage. The app never uses an installed Chrome.

Frames are drawn by Google's `chrome-headless-shell`. Its files say "Google Chrome, all rights
reserved", so we do not hand it on: the app downloads the pinned version from Google the first time a
render needs it (`apps/server/src/video/renderBrowser.ts`), after asking. Renders, an agent's too,
wait for the answer. Only the screens can start the download; agents have no tool for it.

The packaged Mac app carries its own ffmpeg and ffprobe, and uses only those and the browser it
downloaded (`packages/video/src/toolPaths.ts`). Running from source, it reads:

| Variable                                              | Needed                                        |
| ----------------------------------------------------- | --------------------------------------------- |
| `HYPERFRAMES_BROWSER_PATH`                            | To use another copy than the downloaded one   |
| `HYPERFRAMES_FFMPEG_PATH`, `HYPERFRAMES_FFPROBE_PATH` | When `ffmpeg` and `ffprobe` are not on `PATH` |

The render tests skip themselves when these are not set.

### The Mac package

`packages/video/scripts/build-media-tools.mjs` puts ffmpeg and ffprobe in `Contents/Resources/media-tools`,
outside the asar archive because macOS cannot start or sign a program inside one. Addresses, versions
and SHA-256 hashes are pinned at the top of that file. The licences and the way to get the same source
are in `media-tools/licenses`.

- **ffmpeg 8.1.4 and ffprobe** are built from ffmpeg.org's source, whose signature we checked. The Mac
  builds people usually download (Homebrew, evermeet, osxexperts, martin-riedl, `ffmpeg-static`)
  include x264 and are GPL. We found no LGPL build from a source we would trust, so ours has no
  `--enable-gpl` or `--enable-nonfree`. It uses only libraries that come with macOS, plus libvpx's
  decoders, which HyperFrames asks for by name when it reads VP8 and VP9.
- It has no libx264, so exports use Apple's VideoToolbox. Exports made from source with another
  ffmpeg use libx264 and differ slightly in size and look.
- HDR clips are converted to SDR by the render browser and come out darker than on Linux, because
  the `zscale` filter needs one more library. AV1 clips cannot be exported on Macs without an AV1
  decoder.
  macOS 13 is the oldest version that runs it.

**Building it.** On an Apple Silicon Mac with Xcode 26 and Rust:

```sh
node scripts/build-desktop-artifact.ts --platform mac --target dmg --arch arm64
node scripts/smoke-video-app.ts --app "/Applications/Workprint.app"
```

The second command checks every signature, then imports a clip, cuts a word and exports, and fails if
the app touches an ffmpeg or a browser that is not its own, or carries any file of Google Chrome. It
downloads the render browser through the app's own question, so it needs the network. The workflow **Workprint for Mac**
(`.github/workflows/video-editor-mac.yml`) does both on GitHub's machine when started by hand, and
keeps the DMG and screenshots with the run.

**Signing.** The app has an ad-hoc signature: valid, but naming nobody. Apple Silicon runs nothing
without one. `scripts/sign-macos-ad-hoc.ts` signs everything inside the app, because one file
missed makes macOS call a downloaded copy damaged, with no way to open it.

To drop the warning testers see now, a paid Apple Developer account is needed. Then add a "Developer
ID Application" certificate and an App Store Connect API key as repository secrets, pass them to the
build with `--signed`, and turn on the hardened runtime with entitlements for JIT, unsigned executable
memory, the camera, the microphone and Apple Events.
`--signed` currently also asks for T3 Code's passkey setup (`resolveMacPasskeySigningConfiguration`),
which has to become optional.

### Installing the test version

For a Mac with an Apple chip and macOS 13 or later.

1. Open the `.dmg` and drag Workprint to Applications.
2. Open it from Applications. macOS says it could not verify the app. Click **Done**, not
   **Move to Trash**.
3. Open **System Settings > Privacy & Security**, scroll down to **Security**, and click **Open Anyway**
   next to the message about Workprint. The button is there for about an hour after step 2.
4. Click **Open Anyway** again and enter your password.

This is needed once for each version. Control-click and Open no longer gets past the warning since
macOS 15. If macOS says the app is damaged, the download is broken or badly signed: please report it
and don't work around it.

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
| `README.md`                                                                                                                                                                                                                           | Says what this fork is, and that it is unofficial                                                                          |
| `apps/{web,desktop,server}/vite.config.ts`                                                                                                                                                                                            | Put our name in T3 Code's text (see above)                                                                                 |
| `apps/web/src/components/t3WordmarkPath.ts`, `wrapped/shareCard.ts`                                                                                                                                                                   | Our initial in place of the T3 mark                                                                                        |
| `settings/SettingsPanels.tsx`, `settings/settingsSearch.ts`, `onboarding/WelcomePage.tsx`, `apps/server/src/serverSettings.ts`, `environment/ServerEnvironment.ts`                                                                    | Hide what needs T3 Tools' services; About says this is an unofficial fork (`ForkNotice.tsx`)                               |
| `apps/desktop/src/app/DesktopAppIdentity.ts`                                                                                                                                                                                          | The same line in the system's About window                                                                                 |
| `apps/web/src/i18n/translations/*.json`                                                                                                                                                                                               | Translations of our own messages                                                                                           |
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
| `index.css`                                                                                                                                                                                                                 | Colours for proposed changes; a new thread with footage scrolls as one column                                             |

### Build

| Files                                                                                                         | Why                                                                                                                                             |
| ------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/server/vite.config.ts`                                                                                  | Builds the render worker beside the server; test alias                                                                                          |
| `scripts/lib/cli-external-packages.ts`, `scripts/build-desktop-artifact.ts`                                   | Keep HyperFrames out of the bundle and ship it as a package                                                                                     |
| `scripts/build-desktop-artifact.ts`, `scripts/sign-macos.ts`                                                  | The Mac app carries the media tools and gets an ad-hoc signature; our small icons; no update zip without an update feed; our name as the author |
| `pnpm-workspace.yaml`                                                                                         | Stops Puppeteer's install script, which downloads Chrome                                                                                        |
| `knip.jsonc`                                                                                                  | Knows the render package and our scripts are used                                                                                               |
| `scripts/lib/third-party-licenses.ts`, `third-party-licenses.config.json`, `third-party-licenses/spdx`        | Licence notices for HyperFrames, Puppeteer and libvips; our packages are not third party                                                        |
| `vite.config.ts`, `apps/desktop/vite.config.ts`, `packages/client-runtime/vite.config.ts`                     | Test alias; bundles our name into the desktop app's start file                                                                                  |
| `package.json` of `apps/{desktop,server,web}`, `packages/{contracts,shared,ssh}`, `scripts`; `pnpm-lock.yaml` | Dependencies                                                                                                                                    |

`git diff --stat aeb0d6df6cb -- . ':!packages/product' ':!packages/video*'` shows the current list.

### Still T3 Code

- Messages written by the provider code, which stays identical, and everything agents read.
- The disk image's background, which shows the T3 mark (`apps/desktop/resources/dmg`), and the phone apps.
- Pairing links open `app.t3.codes`, and the SSH, WSL and standalone command line installers fetch T3
  Code's releases.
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

- **HyperFrames and VideoToolbox.** Colour, speed and file size of an export, and HDR clips from an
  iPhone.

- **Playback.** HEVC and ProRes clips in Electron's player; scrubbing a
  long file; the footage picker and dropped files.
- **Beside T3 Code.** Both open at once, with separate data (`~/.workprint`), ports, Dock icons and
  `workprint://` links. Quit one: the other stays.
- **Native modules.** `node-pty`, `koffi`, `ffi-rs`, `@napi-rs/keyring`, `onnxruntime-node`,
  `@transcribe-cpp` and `sharp` (HyperFrames uses it) load as arm64 inside the packaged app.
- **Permissions.** Desktop, Documents and external disk prompts when importing media; the keychain
  item under the new name; microphone and screen capture prompts with the new name.
- **Packaging.** Run the workflow above. Then install the DMG on a Mac by hand, with the steps for
  testers, and check that no update check runs.
- **Quality.** Export 1080p in both shapes and compare colour, sound sync and speed with this
  Linux build.
