/**
 * The calls the app's screens make. Every call here acts as the user; agents have their own tools,
 * which refuse to change Main, another thread's cut, or a locked shot.
 */
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";

import { Against, Change, Footage, FrameRate, Id, Media, Proposal, Seconds } from "./project.ts";
import {
  Comparison,
  CutView,
  ProjectView,
  RenderJob,
  RenderRequest,
  VersionView,
} from "./views.ts";

export class VideoEditorError extends Schema.TaggedError<VideoEditorError>()("VideoEditorError", {
  code: Schema.Literals([
    "shot_locked",
    /** An agent tried to change Main or another thread's cut. */
    "not_your_cut",
    "not_found",
    "invalid_change",
    /** What it changes was edited after it was made. */
    "stale",
    "already_decided",
    "nothing_to_undo",
    "invalid_project",
    "invalid_media",
    "render_unavailable",
    "render_failed",
    "storage_failed",
  ]),
  /** Written to be shown. */
  message: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
}) {}

/** Absolute path of the project folder. */
const directory = Schema.String;
const cut = { directory, cutId: Id };

/** The transport's own authorization error is passed in, so this package needs nothing from it. */
export const videoRpcs = <AuthorizationError extends Schema.Top>(
  authorizationError: AuthorizationError,
) => {
  const error = Schema.Union([VideoEditorError, authorizationError]);
  return [
    /** Projects in a workspace: the folder itself and the folders directly in it. */
    Rpc.make("video.find", {
      payload: { cwd: Schema.String },
      success: Schema.Array(Schema.Struct({ directory, name: Schema.String })),
      error,
    }),
    Rpc.make("video.create", {
      payload: { directory, name: Schema.String, fps: FrameRate },
      success: ProjectView,
      error,
    }),
    /** The project now, then again after every change. */
    Rpc.make("video.watch", { payload: { directory }, success: ProjectView, error, stream: true }),
    /** Copies the file into the project. */
    Rpc.make("video.importMedia", {
      payload: { directory, source: Schema.String },
      success: Media,
      error,
    }),
    /** Empty when nobody has described or transcribed the file yet. */
    Rpc.make("video.readFootage", {
      payload: { directory, mediaId: Id },
      success: Footage,
      error,
    }),
    /** A still as a JPEG on the server's disk; turn it into a URL with `assets.createUrl`. */
    Rpc.make("video.frame", {
      payload: { directory, mediaId: Id, at: Seconds },
      success: Schema.Struct({ path: Schema.String }),
      error,
    }),
    /** Loudness from 0 to 1 over the whole file, for waveforms. */
    Rpc.make("video.peaks", {
      payload: { directory, mediaId: Id },
      success: Schema.Struct({ perSecond: Schema.Int, values: Schema.Array(Schema.Number) }),
      error,
    }),

    /** The thread's cut. Started from `from` the first time, with its locks. */
    Rpc.make("video.openCut", {
      payload: { directory, threadId: Schema.String, name: Schema.String, from: Id },
      success: CutView,
      error,
    }),
    Rpc.make("video.renameCut", {
      payload: { ...cut, name: Schema.String },
      success: CutView,
      error,
    }),
    /** As it is now, at an older version, or as it would be with proposals accepted. */
    Rpc.make("video.readCut", {
      payload: {
        ...cut,
        version: Schema.optionalKey(Schema.Int),
        withProposals: Schema.optionalKey(Schema.Array(Id)),
      },
      success: CutView,
      error,
    }),
    /** The user's own edit. All changes or none. */
    Rpc.make("video.edit", {
      payload: { ...cut, summary: Schema.String, changes: Schema.Array(Change) },
      success: CutView,
      error,
    }),
    Rpc.make("video.undo", { payload: cut, success: CutView, error }),
    Rpc.make("video.redo", { payload: cut, success: CutView, error }),
    Rpc.make("video.setLock", {
      payload: { ...cut, shotId: Id, locked: Schema.Boolean },
      success: CutView,
      error,
    }),
    /** Main becomes this cut, locks included. Undo it with `video.undo` on Main. */
    Rpc.make("video.bringIntoMain", { payload: cut, success: CutView, error }),

    /** Newest first, back to where the cut started. */
    Rpc.make("video.versions", {
      payload: cut,
      success: Schema.Array(VersionView),
      error,
    }),
    /** Makes a new version with the old content, so it can be undone. */
    Rpc.make("video.restoreVersion", {
      payload: { ...cut, version: Schema.Int },
      success: CutView,
      error,
    }),
    Rpc.make("video.nameVersion", {
      payload: { ...cut, version: Schema.Int, label: Schema.String },
      success: CutView,
      error,
    }),

    /** Every proposal made for the cut, decided ones included. Oldest first. */
    Rpc.make("video.proposals", { payload: cut, success: Schema.Array(Proposal), error }),
    Rpc.make("video.decideProposal", {
      payload: {
        directory,
        proposalId: Id,
        accept: Schema.Boolean,
        feedback: Schema.optionalKey(Schema.String),
      },
      success: CutView,
      error,
    }),
    /** What this cut changed, compared with the original footage, Main or any other cut. */
    Rpc.make("video.compare", {
      payload: { ...cut, against: Against },
      success: Comparison,
      error,
    }),
    /** Rejecting takes the change out of the cut; accepting a rejected one puts it back. */
    Rpc.make("video.decideChanges", {
      payload: {
        ...cut,
        against: Against,
        changeIds: Schema.Array(Schema.String),
        accept: Schema.Boolean,
      },
      success: Comparison,
      error,
    }),
    /** Exactly one of `optionId` and `text`. Telling the agent is up to the caller. */
    Rpc.make("video.answerQuestion", {
      payload: {
        directory,
        questionId: Id,
        optionId: Schema.optionalKey(Id),
        text: Schema.optionalKey(Schema.String),
      },
      success: CutView,
      error,
    }),

    /** The page `<hyperframes-player>` shows. Its media paths are relative to `directory`. */
    Rpc.make("video.composition", {
      payload: { ...cut, withProposals: Schema.optionalKey(Schema.Array(Id)) },
      success: Schema.Struct({ html: Schema.String }),
      error,
    }),
    /** Returns at once. Follow the job in `video.watch`. The same request joins a running job. */
    Rpc.make("video.startRender", {
      payload: { directory, request: RenderRequest },
      success: RenderJob,
      error,
    }),
    Rpc.make("video.cancelRender", {
      payload: { directory, jobId: Id },
      success: RenderJob,
      error,
    }),
    /** Starts the download that renders wait for. Ask the user first. Follow it in `video.watch`. */
    Rpc.make("video.installRenderer", { payload: {}, success: Schema.Void, error }),
    Rpc.make("video.cancelRendererInstall", { payload: {}, success: Schema.Void, error }),
  ] as const;
};
