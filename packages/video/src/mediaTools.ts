/** ffprobe and the render process. */
import type { Media } from "@editor/video-contract/project";
import { VideoEditorError } from "@editor/video-contract/rpc";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import type { RenderRequest } from "./renderWorker.ts";
import { toolPaths } from "./toolPaths.ts";

const Probe = Schema.fromJsonString(
  Schema.Struct({
    format: Schema.Struct({
      format_name: Schema.optionalKey(Schema.String),
      duration: Schema.optionalKey(Schema.String),
    }),
    streams: Schema.Array(
      Schema.Struct({
        codec_type: Schema.optionalKey(Schema.String),
        codec_name: Schema.optionalKey(Schema.String),
        width: Schema.optionalKey(Schema.Number),
        height: Schema.optionalKey(Schema.Number),
        avg_frame_rate: Schema.optionalKey(Schema.String),
        disposition: Schema.optionalKey(Schema.Struct({ attached_pic: Schema.Number })),
        side_data_list: Schema.optionalKey(
          Schema.Array(Schema.Struct({ rotation: Schema.optionalKey(Schema.Number) })),
        ),
      }),
    ),
  }),
);
const decodeProbe = Schema.decodeUnknownEffect(Probe);

const RenderEvent = Schema.fromJsonString(
  Schema.Union([
    Schema.Struct({
      type: Schema.Literal("progress"),
      progress: Schema.Number,
      stage: Schema.String,
    }),
    Schema.Struct({ type: Schema.Literal("done"), warnings: Schema.Array(Schema.String) }),
    Schema.Struct({ type: Schema.Literal("failed"), message: Schema.String }),
  ]),
);
const decodeRenderEvent = Schema.decodeUnknownEffect(RenderEvent);

const encodeRequest = (request: RenderRequest) => JSON.stringify(request);

export type MediaFacts = Omit<Media, "id" | "name" | "file" | "bytes">;

const missingTool = (tool: string, variable: string) =>
  new VideoEditorError({
    code: "render_unavailable",
    message: `${tool} was not found. Install ffmpeg or set ${variable}.`,
  });

export const probe = Effect.fn("VideoEditor.probe")(function* (file: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const env = yield* HostProcess.Environment;
  const unreadable = new VideoEditorError({
    code: "invalid_media",
    message: `${file} is not a video, sound or picture that ffmpeg can read.`,
  });
  const output = yield* spawner
    .string(
      ChildProcess.make(
        (yield* toolPaths).ffprobe,
        // `file:` keeps a name such as `concat:x` from selecting another ffmpeg protocol.
        ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", `file:${file}`],
        { env, stdin: "ignore" },
      ),
    )
    .pipe(
      Effect.mapError(() => missingTool("ffprobe", "HYPERFRAMES_FFPROBE_PATH")),
      Effect.catchDefect(() => Effect.fail(missingTool("ffprobe", "HYPERFRAMES_FFPROBE_PATH"))),
    );
  const { format, streams } = yield* decodeProbe(output).pipe(Effect.mapError(() => unreadable));
  const picture = streams.find(
    (stream) => stream.codec_type === "video" && stream.disposition?.attached_pic !== 1,
  );
  const sound = streams.find((stream) => stream.codec_type === "audio");
  if (picture === undefined && sound === undefined) return yield* unreadable;
  const image = picture !== undefined && /image2|_pipe$/.test(format.format_name ?? "");
  const duration = image ? 0 : Number(format.duration);
  if (!Number.isFinite(duration) || (!image && duration <= 0)) return yield* unreadable;
  // Phones store portrait video as rotated landscape.
  const sideways = picture?.side_data_list?.some(({ rotation }) => (rotation ?? 0) % 180 !== 0);
  const [num, den] = (picture?.avg_frame_rate ?? "0/0").split("/").map(Number);
  const fps = num! / den!;
  const facts: MediaFacts = {
    kind: picture === undefined ? "audio" : image ? "image" : "video",
    duration,
    hasAudio: sound !== undefined,
    ...(picture?.width !== undefined && picture.height !== undefined
      ? {
          width: sideways ? picture.height : picture.width,
          height: sideways ? picture.width : picture.height,
        }
      : {}),
    ...(!image && Number.isFinite(fps) && fps > 0 ? { fps } : {}),
    ...(picture?.codec_name === undefined ? {} : { videoCodec: picture.codec_name }),
    ...(sound?.codec_name === undefined ? {} : { audioCodec: sound.codec_name }),
  };
  return facts;
});

/** Runs ffmpeg and hands its output to `consume`. */
const ffmpeg = Effect.fnUntraced(function* (
  args: ReadonlyArray<string>,
  consume: (chunk: Uint8Array) => void,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const env = yield* HostProcess.Environment;
  const missing = missingTool("ffmpeg", "HYPERFRAMES_FFMPEG_PATH");
  const child = yield* spawner
    .spawn(
      ChildProcess.make((yield* toolPaths).ffmpeg, ["-v", "error", "-nostdin", "-y", ...args], {
        env,
        stdin: "ignore",
        stderr: "ignore",
      }),
    )
    .pipe(Effect.mapError(() => missing));
  const [, code] = yield* Effect.all(
    [
      child.stdout.pipe(Stream.runForEach((chunk) => Effect.sync(() => consume(chunk)))),
      child.exitCode,
    ],
    { concurrency: 2 },
  ).pipe(Effect.mapError(() => missing));
  if (code !== 0)
    return yield* new VideoEditorError({
      code: "invalid_media",
      message: "ffmpeg could not read this part of the file.",
    });
}, Effect.scoped);

/** Writes the picture at `at` seconds as a JPEG, 360 pixels high. */
export const frame = (source: string, at: number, target: string) =>
  ffmpeg(
    [
      "-ss",
      String(at),
      "-i",
      `file:${source}`,
      "-frames:v",
      "1",
      "-vf",
      "scale=-2:360",
      "-q:v",
      "4",
      "-f",
      "image2",
      "-update",
      "1",
      `file:${target}`,
    ],
    () => {},
  );

export const PEAKS_PER_SECOND = 20;
const PEAK_RATE = 8_000;

/** The loudest sample of every twentieth of a second, from 0 to 1. */
export const peaks = Effect.fn("VideoEditor.peaks")(function* (source: string) {
  const window = PEAK_RATE / PEAKS_PER_SECOND;
  const values: Array<number> = [];
  let [loudest, count] = [0, 0];
  let low: number | undefined;
  yield* ffmpeg(
    ["-i", `file:${source}`, "-vn", "-ac", "1", "-ar", String(PEAK_RATE), "-f", "s16le", "pipe:1"],
    (chunk) => {
      for (const byte of chunk) {
        // A sample's two bytes can arrive in different chunks.
        if (low === undefined) {
          low = byte;
          continue;
        }
        const sample = ((((byte << 8) | low) << 16) >> 16) / 32_768;
        low = undefined;
        loudest = Math.max(loudest, Math.abs(sample));
        if (++count === window) {
          values.push(Math.round(loudest * 1_000) / 1_000);
          [loudest, count] = [0, 0];
        }
      }
    },
  );
  return values;
});

export const render = Effect.fn("VideoEditor.render")(function* (
  request: Omit<RenderRequest, "browserPath" | "macEncoder">,
  onProgress: (progress: { readonly percent: number; readonly stage: string }) => void,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const path = yield* Path.Path;
  const env = yield* HostProcess.Environment;
  const tools = yield* toolPaths;
  if (tools.browser === undefined)
    return yield* new VideoEditorError({
      code: "render_unavailable",
      message:
        "No render browser. Set HYPERFRAMES_BROWSER_PATH to a chrome-headless-shell; the app never uses an installed Chrome.",
    });
  // A bundle holds this module in another file, with the worker built beside it.
  const worker = yield* path
    .fromFileUrl(
      new URL(
        import.meta.url.endsWith(".ts") ? "./renderWorker.ts" : "./renderWorker.mjs",
        import.meta.url,
      ),
    )
    .pipe(Effect.orDie);
  const failed = (message: string) =>
    new VideoEditorError({ code: "render_failed", message: `The render failed: ${message}` });
  const child = yield* spawner
    .spawn(
      ChildProcess.make(yield* HostProcess.ExecutablePath, [worker], {
        env: {
          ...env,
          ELECTRON_RUN_AS_NODE: "1",
          ...(tools.bundled
            ? { HYPERFRAMES_FFMPEG_PATH: tools.ffmpeg, HYPERFRAMES_FFPROBE_PATH: tools.ffprobe }
            : {}),
        },
        stdin: {
          stream: Stream.encodeText(
            Stream.make(
              encodeRequest({
                ...request,
                browserPath: tools.browser,
                macEncoder: tools.bundled,
              }),
            ),
          ),
          endOnDone: true,
        },
        // Time for the worker to close its browser.
        forceKillAfter: "10 seconds",
      }),
    )
    .pipe(Effect.mapError((cause) => failed(cause.message)));
  let result: { readonly warnings: ReadonlyArray<string> } | undefined;
  let failure: string | undefined;
  let stderrTail = "";
  yield* Effect.all(
    [
      child.stdout.pipe(
        Stream.decodeText(),
        Stream.splitLines,
        Stream.runForEach((line) =>
          decodeRenderEvent(line).pipe(
            Effect.flatMap((event) => {
              if (event.type === "progress")
                onProgress({ percent: event.progress, stage: event.stage });
              else if (event.type === "done") result = event;
              else failure = event.message;
              return Effect.void;
            }),
            // A library may print to stdout.
            Effect.catchTags({ SchemaError: () => Effect.void }),
          ),
        ),
      ),
      child.stderr.pipe(
        Stream.decodeText(),
        Stream.runForEach((text) =>
          Effect.sync(() => {
            stderrTail = (stderrTail + text).slice(-2_000);
          }),
        ),
      ),
      child.exitCode,
    ],
    { concurrency: "unbounded" },
  ).pipe(Effect.mapError((cause) => failed(cause.message)));
  if (result === undefined) return yield* failed(failure ?? stderrTail.trim());
  return result;
}, Effect.scoped);
