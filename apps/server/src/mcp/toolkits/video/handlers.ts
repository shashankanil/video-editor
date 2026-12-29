import * as VideoEditor from "@editor/video/VideoEditor";
import { MAIN_CUT } from "@editor/video-contract/project";
import type { VideoEditorError } from "@editor/video-contract/rpc";
import type { CutView, RenderRequest } from "@editor/video-contract/views";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import { threadWorkspaceRoot } from "../../../project/threadWorkspaceRoot.ts";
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

/** The calling thread. It owns one cut in every project it edits. */
const callingThread = Effect.gen(function* () {
  const { caller } = yield* loadCaller();
  if (caller === undefined)
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "Only a thread can edit video.",
    });
  return caller;
});

const cutName = (title: string) =>
  title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40) || "cut";

export const layer = McpToolAccess.toLayer(
  VideoToolkit,
  Effect.gen(function* () {
    const editor = yield* VideoEditor.VideoEditor;

    /** The caller's own cut in a project, started from Main the first time. */
    const ownCut = Effect.fnUntraced(function* (requested: string) {
      const directory = yield* allowedPath(requested);
      const thread = yield* callingThread;
      const view = yield* editor
        .openCut(directory, thread.id, cutName(thread.title), MAIN_CUT)
        .pipe(Effect.mapError(toFailure));
      return { directory, view, by: { kind: "agent" as const, threadId: thread.id } };
    });

    const cutResult = Effect.fnUntraced(function* (directory: string, view: CutView) {
      const project = yield* editor.read(directory).pipe(Effect.mapError(toFailure));
      return {
        cutId: view.id,
        name: view.name,
        version: view.version,
        length: view.length,
        fps: project.fps.num / project.fps.den,
        media: project.media,
        content: view.content,
        timeline: view.timeline,
        locks: view.locks,
        pending: view.proposals.map(({ id, summary, length }) => ({ id, summary, length })),
        openQuestion: view.question?.text ?? null,
        otherCuts: project.cuts
          .filter(({ id }) => id !== view.id)
          .map(({ id, name }) => ({ cutId: id, name })),
      };
    });

    return {
      video_create_project: McpToolAccess.actsAsCaller((input) =>
        Effect.gen(function* () {
          const { directory, name } = yield* editor
            .create(yield* allowedPath(input.project), input.name, {
              num: input.fps ?? 30,
              den: 1,
            })
            .pipe(Effect.mapError(toFailure));
          return { project: directory, name };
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
      video_read_footage: McpToolAccess.readsAsCaller((input) =>
        Effect.gen(function* () {
          const footage = yield* editor
            .readFootage(yield* allowedPath(input.project), input.mediaId)
            .pipe(Effect.mapError(toFailure));
          const { in: from = 0, out = Number.POSITIVE_INFINITY } = input;
          return {
            ...footage,
            words: footage.words.filter((word) => word.end > from && word.start < out),
            moments: footage.moments.filter((moment) => moment.out > from && moment.in < out),
          };
        }),
      ),
      video_describe_footage: McpToolAccess.actsAsCaller((input) =>
        Effect.gen(function* () {
          const { project, ...footage } = input;
          const { words, moments } = yield* editor
            .describeFootage(yield* allowedPath(project), footage)
            .pipe(Effect.mapError(toFailure));
          return { words: words.length, moments: moments.length };
        }),
      ),
      video_read_cut: McpToolAccess.readsAsCaller((input) =>
        Effect.gen(function* () {
          const directory = yield* allowedPath(input.project);
          const thread = yield* callingThread;
          const { cuts } = yield* editor.read(directory).pipe(Effect.mapError(toFailure));
          // Reading starts no cut: until its first edit, a thread sees Main.
          const own = cuts.find(({ threadId }) => threadId === thread.id)?.id ?? MAIN_CUT;
          const view = yield* editor
            .readCut(directory, input.cutId ?? own)
            .pipe(Effect.mapError(toFailure));
          return yield* cutResult(directory, view);
        }),
      ),
      video_propose: McpToolAccess.actsAsCaller((input) =>
        Effect.gen(function* () {
          const { directory, view, by } = yield* ownCut(input.project);
          if (input.apply !== true) {
            yield* editor
              .propose(directory, view.id, by, input.proposals)
              .pipe(Effect.mapError(toFailure));
          } else {
            for (const [index, { summary, changes, reason }] of input.proposals.entries())
              yield* editor.edit(directory, view.id, by, summary, changes, reason).pipe(
                Effect.mapError((error) => {
                  const { code, message } = toFailure(error);
                  return new OrchestratorMcpFailure({
                    code,
                    message: `${message} The ${index} before it were applied; “${summary}” and later ones were not.`,
                  });
                }),
              );
            if (input.versionName !== undefined) {
              const { version } = yield* editor
                .readCut(directory, view.id)
                .pipe(Effect.mapError(toFailure));
              yield* editor
                .nameVersion(directory, view.id, version, input.versionName)
                .pipe(Effect.mapError(toFailure));
            }
          }
          const next = yield* editor.readCut(directory, view.id).pipe(Effect.mapError(toFailure));
          return yield* cutResult(directory, next);
        }),
      ),
      video_decide_proposal: McpToolAccess.actsAsCaller((input) =>
        Effect.gen(function* () {
          const { directory, by } = yield* ownCut(input.project);
          const view = yield* editor
            .decideProposal(
              directory,
              input.proposalId,
              by,
              input.decision === "apply",
              input.reason,
            )
            .pipe(Effect.mapError(toFailure));
          return yield* cutResult(directory, view);
        }),
      ),
      video_compare: McpToolAccess.readsAsCaller((input) =>
        Effect.gen(function* () {
          const directory = yield* allowedPath(input.project);
          const thread = yield* callingThread;
          const { cuts } = yield* editor.read(directory).pipe(Effect.mapError(toFailure));
          const own = cuts.find(({ threadId }) => threadId === thread.id);
          if (own === undefined)
            return yield* new OrchestratorMcpFailure({
              code: "invalid_request",
              message: "You have not edited this project yet, so there is nothing to compare.",
            });
          const { baseLength, length, items } = yield* editor
            .compare(directory, own.id, input.against)
            .pipe(Effect.mapError(toFailure));
          return {
            baseLength,
            length,
            changes: items.map(({ id, kind, title, shotId, footage, lengthDelta, state }) => ({
              id,
              kind,
              title,
              shotId,
              ...(footage === undefined ? {} : { footage }),
              lengthDelta,
              state,
            })),
          };
        }),
      ),
      video_ask: McpToolAccess.actsAsCaller(({ project, ...question }) =>
        Effect.gen(function* () {
          const { directory, view, by } = yield* ownCut(project);
          const asked = yield* editor
            .ask(directory, view.id, by, question)
            .pipe(Effect.mapError(toFailure));
          return {
            questionId: asked.question!.id,
            options: asked.question!.options.map(({ label, length }) => ({ label, length })),
          };
        }),
      ),
      video_undo: McpToolAccess.actsAsCaller((input) =>
        Effect.gen(function* () {
          const { directory, view, by } = yield* ownCut(input.project);
          const next = yield* (
            input.redo === true
              ? editor.redo(directory, view.id, by)
              : editor.undo(directory, view.id, by)
          ).pipe(Effect.mapError(toFailure));
          return yield* cutResult(directory, next);
        }),
      ),
      video_lock_shot: McpToolAccess.actsAsCaller((input) =>
        Effect.gen(function* () {
          const { directory, view, by } = yield* ownCut(input.project);
          const { locks } = yield* editor
            .lock(directory, view.id, input.shotId, by, input.reason)
            .pipe(Effect.mapError(toFailure));
          return { locks };
        }),
      ),
      video_render: McpToolAccess.actsAsCaller((input) =>
        Effect.gen(function* () {
          const { directory, view } = yield* ownCut(input.project);
          if (input.kind === "export" && input.proposalIds !== undefined)
            return yield* new OrchestratorMcpFailure({
              code: "invalid_request",
              message: "An export holds the applied cut only. Apply the proposals, or use preview.",
            });
          const request: RenderRequest =
            input.kind === "export"
              ? {
                  kind: "export",
                  cutId: view.id,
                  aspect: input.aspect ?? view.aspect,
                  resolution: input.resolution ?? 1080,
                  captions: input.captions ?? true,
                }
              : { kind: "preview", cutId: view.id, proposalIds: input.proposalIds ?? [] };
          const { id } = yield* editor
            .startRender(directory, request)
            .pipe(Effect.mapError(toFailure));
          const finished = yield* editor
            .awaitRender(directory, id)
            .pipe(Effect.timeoutOption(RENDER_WAIT), Effect.mapError(toFailure));
          if (Option.isNone(finished)) {
            const { jobs } = yield* editor.read(directory).pipe(Effect.mapError(toFailure));
            const job = jobs.find((candidate) => candidate.id === id);
            return {
              status: "running" as const,
              percent: job?.percent ?? 0,
              stage: job?.stage ?? "Working",
            };
          }
          const job = finished.value;
          if (job.status !== "done" || job.file === undefined)
            return yield* new OrchestratorMcpFailure({
              code: "orchestration_error",
              message: job.error ?? "The render was cancelled.",
            });
          return {
            status: "done" as const,
            path: job.file,
            version: job.version,
            width: job.width,
            height: job.height,
            length: job.length,
            warnings: job.warnings ?? [],
          };
        }),
      ),
    };
  }),
);
