import type { VideoEditorError } from "@editor/video/errors";
import * as VideoEditor from "@editor/video/VideoEditor";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import { threadWorkspaceRoot } from "../../../project/threadWorkspaceRoot.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { assertFullAccess, loadCaller } from "../../threadAccess.ts";
import { VideoToolkit } from "./tools.ts";

/** Below the shortest tool timeout among the providers. */
const RENDER_WAIT = "45 seconds";

const toFailure = (error: VideoEditorError) =>
  new OrchestratorMcpFailure({
    code:
      error.code === "render_unavailable" ||
      error.code === "render_failed" ||
      error.code === "storage_failed"
        ? "orchestration_error"
        : "invalid_request",
    message: `${error.code}: ${error.message}`,
  });

/** Where a path really leads, following links even when its last parts do not exist yet. */
const realPath = Effect.fnUntraced(function* (target: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  let existing = target;
  while (true) {
    const real = yield* Effect.option(fs.realPath(existing));
    if (Option.isSome(real)) return path.join(real.value, path.relative(existing, target));
    if (path.dirname(existing) === existing) return target;
    existing = path.dirname(existing);
  }
});

/** An agent below full access only reaches files in its thread's workspace. */
const allowedPath = Effect.fn("VideoToolkit.allowedPath")(function* (requested: string) {
  const path = yield* Path.Path;
  const caller = yield* loadCaller();
  const root =
    caller.caller === undefined ? undefined : yield* threadWorkspaceRoot(caller.caller.id);
  if (root === undefined)
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "This thread has no workspace folder.",
    });
  const target = yield* realPath(path.resolve(root, requested));
  const inside = path.relative(yield* realPath(root), target);
  if (inside === ".." || inside.startsWith(`..${path.sep}`) || path.isAbsolute(inside))
    yield* assertFullAccess(
      caller,
      `${requested} is outside this thread's workspace. Only a full-access thread can use it.`,
    );
  return target;
});

const author = Effect.map(McpInvocationContext.McpInvocationContext, ({ thread }) => ({
  kind: "agent" as const,
  ...(thread === undefined ? {} : { id: thread.threadId }),
}));

const cutResult = ({ project, timeline, pending }: VideoEditor.ProjectState) => {
  const locked = new Set(project.locks.map(({ shotId }) => shotId));
  const { width, height, fps } = project.canvas;
  return {
    name: project.name,
    version: project.head,
    width,
    height,
    fps: fps.num / fps.den,
    duration: timeline.duration,
    media: project.media,
    shots: timeline.shots.map(({ shot, start, duration }) => ({
      item: shot,
      start,
      duration,
      locked: locked.has(shot.id),
    })),
    captions: timeline.captions,
    titles: timeline.titles,
    audio: timeline.audio,
    locks: project.locks,
    pending: pending.map(({ id, summary, changes }) => ({ id, summary, changes })),
  };
};

export const layer = McpToolAccess.toLayer(
  VideoToolkit,
  Effect.gen(function* () {
    const editor = yield* VideoEditor.VideoEditor;
    return {
      video_create_project: McpToolAccess.actsAsCaller((input) =>
        Effect.gen(function* () {
          const state = yield* editor
            .create(yield* allowedPath(input.project), input.name, {
              width: input.width ?? 1920,
              height: input.height ?? 1080,
              fps: { num: input.fps ?? 30, den: 1 },
            })
            .pipe(Effect.mapError(toFailure));
          return cutResult(state);
        }),
      ),
      video_inspect_media: McpToolAccess.readsAsCaller((input) =>
        allowedPath(input.file).pipe(
          Effect.flatMap((file) => editor.inspect(file).pipe(Effect.mapError(toFailure))),
        ),
      ),
      video_import_media: McpToolAccess.actsAsCaller((input) =>
        Effect.gen(function* () {
          const directory = yield* allowedPath(input.project);
          const file = yield* allowedPath(input.file);
          return yield* editor.importMedia(directory, file).pipe(Effect.mapError(toFailure));
        }),
      ),
      video_read_cut: McpToolAccess.readsAsCaller((input) =>
        allowedPath(input.project).pipe(
          Effect.flatMap((directory) => editor.read(directory).pipe(Effect.mapError(toFailure))),
          Effect.map(cutResult),
        ),
      ),
      video_propose: McpToolAccess.actsAsCaller((input) =>
        Effect.gen(function* () {
          const directory = yield* allowedPath(input.project);
          const proposals = yield* editor
            .propose(directory, yield* author, input.proposals)
            .pipe(Effect.mapError(toFailure));
          return {
            proposals: proposals.map(({ id, summary, changes }) => ({ id, summary, changes })),
          };
        }),
      ),
      video_decide_proposal: McpToolAccess.actsAsCaller((input) =>
        Effect.gen(function* () {
          const directory = yield* allowedPath(input.project);
          const by = yield* author;
          const state = yield* (
            input.decision === "apply"
              ? editor.apply(directory, input.proposalId, by)
              : editor
                  .reject(directory, input.proposalId, input.reason)
                  .pipe(Effect.andThen(editor.read(directory)))
          ).pipe(Effect.mapError(toFailure));
          return cutResult(state);
        }),
      ),
      video_undo: McpToolAccess.actsAsCaller((input) =>
        allowedPath(input.project).pipe(
          Effect.flatMap((directory) =>
            (input.redo === true ? editor.redo(directory) : editor.undo(directory)).pipe(
              Effect.mapError(toFailure),
            ),
          ),
          Effect.map(cutResult),
        ),
      ),
      video_lock_shot: McpToolAccess.actsAsCaller((input) =>
        Effect.gen(function* () {
          const directory = yield* allowedPath(input.project);
          const { locks } = yield* editor
            .lock(directory, input.shotId, yield* author, input.reason)
            .pipe(Effect.mapError(toFailure));
          return { locks };
        }),
      ),
      video_render: McpToolAccess.actsAsCaller((input) =>
        Effect.gen(function* () {
          const directory = yield* allowedPath(input.project);
          if (input.kind === "export" && input.proposalIds !== undefined)
            return yield* new OrchestratorMcpFailure({
              code: "invalid_request",
              message: "An export holds the applied cut only. Apply the proposals, or use preview.",
            });
          const request: VideoEditor.RenderKind =
            input.kind === "export"
              ? { kind: "export" }
              : { kind: "preview", proposalIds: input.proposalIds ?? [] };
          const video = yield* editor
            .render(directory, request)
            .pipe(Effect.timeoutOption(RENDER_WAIT), Effect.mapError(toFailure));
          if (Option.isSome(video)) return { status: "done" as const, ...video.value };
          const progress = yield* editor
            .renderProgress(directory, request)
            .pipe(Effect.mapError(toFailure));
          return { status: "running" as const, ...(progress ?? { percent: 100, stage: "Saving" }) };
        }),
      ),
    };
  }),
);
