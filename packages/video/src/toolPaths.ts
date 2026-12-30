/** Where ffmpeg and ffprobe are, and the render browser a developer chose. */
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

export interface ToolPaths {
  readonly ffmpeg: string;
  readonly ffprobe: string;
  /** Undefined means the one the app downloads, always so in a packaged app. */
  readonly browser: string | undefined;
  /** The copies inside a packaged app. Their ffmpeg has no libx264. */
  readonly bundled: boolean;
}

/**
 * A packaged app always uses its own copies, so nothing in a user's shell can change them.
 * Running from source uses the HYPERFRAMES_* variables, and PATH for ffmpeg.
 */
export const toolPathsFor = Effect.fn("VideoEditor.toolPathsFor")(function* (moduleUrl: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const env = yield* HostProcess.Environment;
  const file = yield* path.fromFileUrl(new URL(moduleUrl)).pipe(Effect.orDie);
  const resources = /^(.*)[\\/]app\.asar(?:\.unpacked)?[\\/]/.exec(file)?.[1];
  if (resources !== undefined) {
    const folder = path.join(resources, "media-tools");
    const ffmpeg = path.join(folder, "ffmpeg");
    if (yield* fs.exists(ffmpeg).pipe(Effect.orElseSucceed(() => false)))
      return {
        ffmpeg,
        ffprobe: path.join(folder, "ffprobe"),
        browser: undefined,
        bundled: true,
      } satisfies ToolPaths;
  }
  return {
    ffmpeg: env.HYPERFRAMES_FFMPEG_PATH || "ffmpeg",
    ffprobe: env.HYPERFRAMES_FFPROBE_PATH || "ffprobe",
    browser: env.HYPERFRAMES_BROWSER_PATH || undefined,
    bundled: false,
  } satisfies ToolPaths;
});

export const toolPaths = toolPathsFor(import.meta.url);
