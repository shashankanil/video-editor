/**
 * Runs one HyperFrames render in its own process, so a render that crashes or runs out of memory
 * leaves the app alone. Reads a `RenderRequest` from stdin and writes `RenderEvent` lines to stdout.
 */
import * as NodeStreamConsumers from "node:stream/consumers";

import { createRenderJob, executeRenderJob, resolveConfig } from "@hyperframes/producer";

export interface RenderRequest {
  readonly projectDir: string;
  readonly entryFile: string;
  readonly outputPath: string;
  readonly fps: { readonly num: number; readonly den: number };
  readonly quality: "draft" | "standard" | "high";
  readonly browserPath: string;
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

try {
  const request = (await NodeStreamConsumers.json(process.stdin)) as RenderRequest;
  const job = createRenderJob({
    fps: request.fps,
    quality: request.quality,
    format: "mp4",
    entryFile: request.entryFile,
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
