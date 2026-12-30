/**
 * Runs one HyperFrames render in its own process, so a render that crashes or runs out of memory
 * leaves the app alone. Reads a `RenderRequest` from stdin and writes `RenderEvent` lines to stdout.
 */
// oxlint-disable-next-line effecttsgo/node-builtin-import -- this process has no Effect runtime
import * as NodeChildProcess from "node:child_process";
import * as NodeStreamConsumers from "node:stream/consumers";

import { createRenderJob, executeRenderJob, resolveConfig } from "@hyperframes/producer";

export interface RenderRequest {
  readonly projectDir: string;
  readonly entryFile: string;
  readonly outputPath: string;
  readonly fps: { readonly num: number; readonly den: number };
  readonly quality: "draft" | "standard" | "high";
  readonly browserPath: string;
  /** Encode with VideoToolbox: the ffmpeg in the packaged app has no libx264. */
  readonly macEncoder: boolean;
}

export type RenderEvent =
  | { readonly type: "progress"; readonly progress: number; readonly stage: string }
  | { readonly type: "done"; readonly warnings: ReadonlyArray<string> }
  | { readonly type: "failed"; readonly message: string };

const send = (event: RenderEvent) =>
  new Promise<void>((resolve) =>
    process.stdout.write(`${JSON.stringify(event)}\n`, () => resolve()),
  );

const abort = new AbortController();
for (const signal of ["SIGTERM", "SIGINT"] as const)
  process.once(signal, () => abort.abort(new Error("The render was cancelled.")));

/**
 * HyperFrames gives VideoToolbox two seconds to answer and then quietly picks libx264, which the
 * packaged ffmpeg lacks. The first start of a new copy is slower than that, so it happens here.
 */
const startMacEncoder = () =>
  new Promise<void>((resolve, reject) => {
    NodeChildProcess.execFile(
      process.env.HYPERFRAMES_FFMPEG_PATH ?? "ffmpeg",
      [
        "-v",
        "error",
        "-nostdin",
        "-f",
        "lavfi",
        "-i",
        "color=size=320x240:rate=1:duration=1",
        "-c:v",
        "h264_videotoolbox",
        "-b:v",
        "1M",
        "-allow_sw",
        "1",
        "-f",
        "null",
        "-",
      ],
      { timeout: 60_000 },
      (error) =>
        error === null
          ? resolve()
          : reject(new Error(`This Mac's video encoder did not start. ${error.message}`)),
    );
  });

try {
  const request = (await NodeStreamConsumers.json(process.stdin)) as RenderRequest;
  if (request.macEncoder) await startMacEncoder();
  const job = createRenderJob({
    fps: request.fps,
    quality: request.quality,
    format: "mp4",
    entryFile: request.entryFile,
    useGpu: request.macEncoder,
    // Always this browser: never one HyperFrames finds on the machine.
    producerConfig: resolveConfig({ chromePath: request.browserPath }),
  });
  await executeRenderJob(
    job,
    request.projectDir,
    request.outputPath,
    (current) =>
      send({ type: "progress", progress: current.progress, stage: current.currentStage }),
    abort.signal,
  );
  await send({ type: "done", warnings: job.warnings.map(({ message }) => message) });
  process.exit(0);
} catch (error) {
  await send({ type: "failed", message: error instanceof Error ? error.message : String(error) });
  process.exit(1);
}
