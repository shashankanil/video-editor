/** Serves the screens' video calls. Each acts as the user; agents go through their own tools. */
import * as VideoEditor from "@editor/video/VideoEditor";
import { VideoEditorError, type videoRpcs } from "@editor/video-contract/rpc";
import { PEAKS_PER_SECOND } from "@editor/video/mediaTools";
import {
  AuthFilesystemReadScope,
  AuthOrchestrationOperateScope,
  type EnvironmentAuthorizationError,
} from "@t3tools/contracts/auth";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import type * as RpcGroup from "effect/rpc/RpcGroup";

type VideoRpc = ReturnType<typeof videoRpcs<typeof EnvironmentAuthorizationError>>[number];

const USER = { kind: "user" } as const;

export const VIDEO_RPC_SCOPES = {
  "video.find": AuthFilesystemReadScope,
  "video.watch": AuthFilesystemReadScope,
  "video.readFootage": AuthFilesystemReadScope,
  "video.frame": AuthFilesystemReadScope,
  "video.peaks": AuthFilesystemReadScope,
  "video.readCut": AuthFilesystemReadScope,
  "video.versions": AuthFilesystemReadScope,
  "video.compare": AuthFilesystemReadScope,
  "video.composition": AuthFilesystemReadScope,
  "video.create": AuthOrchestrationOperateScope,
  "video.importMedia": AuthOrchestrationOperateScope,
  "video.openCut": AuthOrchestrationOperateScope,
  "video.renameCut": AuthOrchestrationOperateScope,
  "video.edit": AuthOrchestrationOperateScope,
  "video.undo": AuthOrchestrationOperateScope,
  "video.redo": AuthOrchestrationOperateScope,
  "video.setLock": AuthOrchestrationOperateScope,
  "video.bringIntoMain": AuthOrchestrationOperateScope,
  "video.restoreVersion": AuthOrchestrationOperateScope,
  "video.nameVersion": AuthOrchestrationOperateScope,
  "video.decideProposal": AuthOrchestrationOperateScope,
  "video.decideChanges": AuthOrchestrationOperateScope,
  "video.answerQuestion": AuthOrchestrationOperateScope,
  "video.startRender": AuthOrchestrationOperateScope,
  "video.cancelRender": AuthOrchestrationOperateScope,
} as const satisfies Record<VideoRpc["_tag"], string>;

export const videoHandlers = Effect.gen(function* () {
  const editor = yield* VideoEditor.VideoEditor;
  const path = yield* Path.Path;
  /** The server's own working directory means nothing to a client. */
  const absolute = (directory: string) =>
    path.isAbsolute(directory)
      ? Effect.succeed(path.normalize(directory))
      : Effect.fail(
          new VideoEditorError({
            code: "invalid_project",
            message: `${directory} is not an absolute path.`,
          }),
        );
  const at = <A>(
    directory: string,
    operation: (directory: string) => Effect.Effect<A, VideoEditorError>,
  ) => Effect.flatMap(absolute(directory), operation);

  return {
    "video.find": ({ cwd }) => at(cwd, editor.find),
    "video.create": ({ directory, name, fps }) =>
      at(directory, (folder) => editor.create(folder, name, fps)),
    "video.watch": ({ directory }) => Stream.unwrap(Effect.map(absolute(directory), editor.watch)),
    "video.importMedia": ({ directory, source }) =>
      at(directory, (folder) =>
        Effect.flatMap(absolute(source), (file) => editor.importMedia(folder, file)),
      ),
    "video.readFootage": ({ directory, mediaId }) =>
      at(directory, (folder) => editor.readFootage(folder, mediaId)),
    "video.frame": ({ directory, mediaId, at: time }) =>
      at(directory, (folder) =>
        Effect.map(editor.frame(folder, mediaId, time), (file) => ({ path: file })),
      ),
    "video.peaks": ({ directory, mediaId }) =>
      at(directory, (folder) =>
        Effect.map(editor.peaks(folder, mediaId), (values) => ({
          perSecond: PEAKS_PER_SECOND,
          values,
        })),
      ),
    "video.openCut": ({ directory, threadId, name, from }) =>
      at(directory, (folder) => editor.openCut(folder, threadId, name, from)),
    "video.renameCut": ({ directory, cutId, name }) =>
      at(directory, (folder) => editor.renameCut(folder, cutId, name)),
    "video.readCut": ({ directory, cutId, ...options }) =>
      at(directory, (folder) => editor.readCut(folder, cutId, options)),
    "video.edit": ({ directory, cutId, summary, changes }) =>
      at(directory, (folder) => editor.edit(folder, cutId, USER, summary, changes)),
    "video.undo": ({ directory, cutId }) =>
      at(directory, (folder) => editor.undo(folder, cutId, USER)),
    "video.redo": ({ directory, cutId }) =>
      at(directory, (folder) => editor.redo(folder, cutId, USER)),
    "video.setLock": ({ directory, cutId, shotId, locked }) =>
      at(directory, (folder) =>
        locked ? editor.lock(folder, cutId, shotId, USER) : editor.unlock(folder, cutId, shotId),
      ),
    "video.bringIntoMain": ({ directory, cutId }) =>
      at(directory, (folder) => editor.bringIntoMain(folder, cutId)),
    "video.versions": ({ directory, cutId }) =>
      at(directory, (folder) => editor.versions(folder, cutId)),
    "video.restoreVersion": ({ directory, cutId, version }) =>
      at(directory, (folder) => editor.restoreVersion(folder, cutId, version, USER)),
    "video.nameVersion": ({ directory, cutId, version, label }) =>
      at(directory, (folder) => editor.nameVersion(folder, cutId, version, label)),
    "video.decideProposal": ({ directory, proposalId, accept, feedback }) =>
      at(directory, (folder) => editor.decideProposal(folder, proposalId, USER, accept, feedback)),
    "video.compare": ({ directory, cutId, against }) =>
      at(directory, (folder) => editor.compare(folder, cutId, against)),
    "video.decideChanges": ({ directory, cutId, against, changeIds, accept }) =>
      at(directory, (folder) => editor.decideChanges(folder, cutId, against, changeIds, accept)),
    "video.answerQuestion": ({ directory, questionId, ...answer }) =>
      at(directory, (folder) => editor.answerQuestion(folder, questionId, answer)),
    "video.composition": ({ directory, cutId, withProposals }) =>
      at(directory, (folder) =>
        Effect.map(editor.composition(folder, cutId, withProposals), (html) => ({ html })),
      ),
    "video.startRender": ({ directory, request }) =>
      at(directory, (folder) => editor.startRender(folder, request)),
    "video.cancelRender": ({ directory, jobId }) =>
      at(directory, (folder) => editor.cancelRender(folder, jobId)),
  } satisfies RpcGroup.HandlersFrom<VideoRpc>;
});
