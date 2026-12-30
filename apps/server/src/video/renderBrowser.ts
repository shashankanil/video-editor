/** Downloads the pinned render browser from Google, once the user has allowed it. */
import * as RenderBrowser from "@editor/video/RenderBrowser";
import { toolPaths } from "@editor/video/toolPaths";
import { VideoEditorError } from "@editor/video-contract/rpc";
import * as VideoEditor from "@editor/video/VideoEditor";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as HttpClient from "effect/http/HttpClient";

import * as ServerConfig from "../config.ts";
import { makePreviewBrowser, type PreviewBrowserRelease } from "../preview/PreviewBrowser.ts";

/** HyperFrames is tried with this version, so it does not follow the one agents browse with. */
const VERSION = "158.0.8127.107";
const HOST = "storage.googleapis.com";
const release = (platform: string, bytes: number, sha256: string): PreviewBrowserRelease => ({
  version: VERSION,
  platform,
  url: `https://${HOST}/chrome-for-testing-public/${VERSION}/${platform}/chrome-headless-shell-${platform}.zip`,
  bytes,
  sha256,
});
const RELEASES: Partial<Record<string, PreviewBrowserRelease>> = {
  "darwin-arm64": release(
    "mac-arm64",
    105_065_585,
    "9ab7c86e4bee7ad5d0d6ae4eb7f23ebf82392cb404ed1e92664095bd152265e7",
  ),
  "linux-x64": release(
    "linux64",
    132_004_236,
    "a471489f6d63a8bf235009d2a74f4465e9adff3c79eb8620602775a284b999af",
  ),
};

/** `pinned` stands in for the real download in tests. */
export const make = Effect.fn("renderBrowser.make")(function* (
  baseDir: string,
  pinned?: PreviewBrowserRelease,
) {
  const path = yield* Path.Path;
  const platform = `${yield* HostProcess.Platform}-${yield* HostProcess.Architecture}`;
  const release = pinned ?? RELEASES[platform];
  // Undefined in a packaged app, which looks nowhere else.
  const { browser: chosen } = yield* toolPaths;
  // Without this layer's scope: a download has to end with its own.
  const services = Context.pick(
    FileSystem.FileSystem,
    Path.Path,
    HttpClient.HttpClient,
  )(yield* Effect.context<FileSystem.FileSystem | Path.Path | HttpClient.HttpClient>());
  const failed = (message: string) => new VideoEditorError({ code: "render_unavailable", message });

  const open = makePreviewBrowser({
    // Apart from the browser agents use, which removes versions it does not know.
    baseDir: path.join(baseDir, "render-browser"),
    release: release ?? null,
    wait: "300 millis",
  }).pipe(Effect.provide(services));

  return yield* RenderBrowser.make({
    bytes: release?.bytes ?? 0,
    from: HOST,
    installed:
      chosen === undefined
        ? open.pipe(
            Effect.flatMap(({ installed }) => installed),
            Effect.scoped,
          )
        : Effect.succeedSome(chosen),
    install: Effect.fnUntraced(function* (onProgress) {
      if (release === undefined)
        return yield* failed(`Films cannot be exported on ${platform} yet: no renderer for it.`);
      // The installation lives in this scope, so interrupting this ends it and clears its folder.
      const browser = yield* open;
      for (let done = false; !done;)
        done = yield* browser.executable.pipe(
          Effect.as(true),
          Effect.catchTags({
            PreviewBrowserInstallingError: ({ downloadedBytes, unpacking }) => {
              return Effect.as(onProgress({ received: downloadedBytes, unpacking }), false);
            },
            PreviewBrowserInstallError: ({ detail }) =>
              Effect.fail(failed(detail.replace("T3's home directory", "the app's data folder"))),
            PreviewBrowserUnsupportedError: ({ message }) => Effect.fail(failed(message)),
          }),
        );
    }, Effect.scoped),
  });
});

const layerRenderBrowser = Layer.effect(
  RenderBrowser.RenderBrowser,
  Effect.flatMap(ServerConfig.ServerConfig, ({ baseDir }) => make(baseDir)),
);

/** One value, so the screens and the agents' tools share one editor. */
export const layerVideoEditor = VideoEditor.layer.pipe(Layer.provide(layerRenderBrowser));
