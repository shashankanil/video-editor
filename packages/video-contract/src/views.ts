/** What the app shows: worked out from the project on disk, never stored in it. */
import * as Schema from "effect/Schema";

import {
  Against,
  Aspect,
  ChangeState,
  CutContent,
  Difference,
  FrameRate,
  Id,
  Lock,
  Media,
  Proposal,
  Question,
  QuestionOption,
  Resolution,
  Seconds,
  Version,
} from "./project.ts";

const Placement = Schema.Struct({ id: Schema.String, start: Seconds, length: Seconds });

/**
 * Where everything lands in the film. Shots snap to whole frames, so they never gap or overlap.
 * Items past the end of their shot are clipped, and left out when nothing remains.
 */
export const Timeline = Schema.Struct({
  length: Seconds,
  frames: Schema.Int,
  shots: Schema.Array(
    Schema.Struct({
      ...Placement.fields,
      /** The footage it plays, without the removed parts. `start` is in the film. */
      pieces: Schema.Array(
        Schema.Struct({ start: Seconds, length: Seconds, in: Seconds, out: Seconds }),
      ),
    }),
  ),
  /** Written captions and, when the caption style asks for them, spoken ones. */
  captions: Schema.Array(
    Schema.Struct({
      ...Placement.fields,
      text: Schema.String,
      position: Schema.Literals(["top", "bottom"]),
      spoken: Schema.Boolean,
    }),
  ),
  titles: Schema.Array(Placement),
  broll: Schema.Array(Placement),
  audio: Schema.Array(Placement),
});
export type Timeline = typeof Timeline.Type;

export const CutSummary = Schema.Struct({
  id: Id,
  name: Schema.String,
  threadId: Schema.NullOr(Schema.String),
  startedFrom: Schema.NullOr(Id),
  aspect: Aspect,
  length: Seconds,
  shotCount: Schema.Int,
  /** The current version. It changes with every edit, undo and redo. */
  version: Schema.Int,
  canUndo: Schema.Boolean,
  canRedo: Schema.Boolean,
  locks: Schema.Array(Lock),
  pendingProposals: Schema.Int,
  hasQuestion: Schema.Boolean,
  /** Main now holds exactly what this cut holds. */
  inMain: Schema.Boolean,
  /** Main moved on since this cut started, so bringing it in would replace that work. */
  mainChanged: Schema.Boolean,
});
export type CutSummary = typeof CutSummary.Type;

/** `length` is the film's length once accepted; null when it no longer fits the cut. */
export const ProposalView = Schema.Struct({
  ...Proposal.fields,
  length: Schema.NullOr(Seconds),
});
export type ProposalView = typeof ProposalView.Type;

/** `length` is the film's length once chosen; null when the option no longer fits the cut. */
export const QuestionView = Schema.Struct({
  ...Question.fields,
  options: Schema.Array(
    Schema.Struct({ ...QuestionOption.fields, length: Schema.NullOr(Seconds) }),
  ),
});
export type QuestionView = typeof QuestionView.Type;

export const CutView = Schema.Struct({
  ...CutSummary.fields,
  content: CutContent,
  timeline: Timeline,
  /** Waiting for a decision, oldest first. */
  proposals: Schema.Array(ProposalView),
  question: Schema.NullOr(QuestionView),
});
export type CutView = typeof CutView.Type;

export const ReviewItem = Schema.Struct({
  ...Difference.fields,
  state: ChangeState,
  /** The film's length if this alone were switched: rejected now, or accepted when rejected. */
  lengthIfSwitched: Schema.NullOr(Seconds),
  /** It touches a locked shot, so it cannot be switched. */
  locked: Schema.Boolean,
});
export type ReviewItem = typeof ReviewItem.Type;

export const Comparison = Schema.Struct({
  cutId: Id,
  against: Against,
  /** Length of what it is compared with. */
  baseLength: Seconds,
  length: Seconds,
  /** In film order. Includes rejected ones, which the cut no longer has. */
  items: Schema.Array(ReviewItem),
});
export type Comparison = typeof Comparison.Type;

export const VersionView = Schema.Struct({
  id: Version.fields.id,
  at: Version.fields.at,
  by: Version.fields.by,
  summary: Version.fields.summary,
  broughtIn: Version.fields.broughtIn,
  label: Schema.NullOr(Schema.String),
  length: Seconds,
});
export type VersionView = typeof VersionView.Type;

export const RenderRequest = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("export"),
    cutId: Id,
    /** May differ from the cut's own shape. */
    aspect: Aspect,
    resolution: Resolution,
    captions: Schema.Boolean,
  }),
  /** Quick and rough, as the cut would be with these proposals accepted. */
  Schema.Struct({
    kind: Schema.Literal("preview"),
    cutId: Id,
    proposalIds: Schema.Array(Id),
  }),
]);
export type RenderRequest = typeof RenderRequest.Type;

export const RenderJob = Schema.Struct({
  id: Id,
  request: RenderRequest,
  /** The version it renders. Later edits do not affect it. */
  version: Schema.Int,
  startedAt: Schema.String,
  status: Schema.Literals(["waiting", "running", "done", "failed", "cancelled"]),
  /** 0 to 100. */
  percent: Schema.Number,
  stage: Schema.String,
  width: Schema.Int,
  height: Schema.Int,
  length: Seconds,
  /** Absolute path, once done. */
  file: Schema.optionalKey(Schema.String),
  bytes: Schema.optionalKey(Schema.Int),
  warnings: Schema.optionalKey(Schema.Array(Schema.String)),
  error: Schema.optionalKey(Schema.String),
});
export type RenderJob = typeof RenderJob.Type;

/** The program that turns a cut into a video file. The app gets it when the user first needs it. */
export const Renderer = Schema.Union([
  Schema.Struct({ status: Schema.Literal("ready") }),
  Schema.Struct({
    status: Schema.Literal("missing"),
    /** Size of the download, and the host it comes from. */
    bytes: Schema.Int,
    from: Schema.String,
    /** Why the last download failed. Written to be shown. */
    error: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    status: Schema.Literal("downloading"),
    bytes: Schema.Int,
    received: Schema.Int,
  }),
  Schema.Struct({ status: Schema.Literal("unpacking") }),
]);
export type Renderer = typeof Renderer.Type;

/** Sent whenever anything in the project changes. Read a cut again when its `version` moves. */
export const ProjectView = Schema.Struct({
  directory: Schema.String,
  id: Id,
  name: Schema.String,
  fps: FrameRate,
  media: Schema.Array(Media),
  /** Main first. */
  cuts: Schema.Array(CutSummary),
  /** Newest first. */
  jobs: Schema.Array(RenderJob),
  /** Until it is ready, unfinished jobs wait for it. */
  renderer: Renderer,
  /** Goes up with every change, including ones no summary shows. */
  revision: Schema.Int,
});
export type ProjectView = typeof ProjectView.Type;
