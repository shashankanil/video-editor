import * as VideoEditor from "@editor/video/VideoEditor";
import {
  Against,
  Aspect,
  Change,
  CutContent,
  Footage,
  Lock,
  Media,
  Moment,
  Question,
  Resolution,
  Word,
} from "@editor/video-contract/project";
import { ReviewItem, Timeline } from "@editor/video-contract/views";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ProjectService.ProjectService,
    VideoEditor.VideoEditor,
    FileSystem.FileSystem,
    Path.Path,
  ],
};

const project = Schema.String.annotate({
  description: "Video project folder, absolute or relative to your workspace.",
});
const Summary = Schema.String.annotate({ description: "What the user sees, in a few words." });
const Reason = Schema.optionalKey(
  Schema.String.annotate({ description: "Why, in one short sentence the user sees." }),
);

const PendingProposal = Schema.Struct({
  id: Schema.String,
  summary: Schema.String,
  /** The film's length once accepted; null when it no longer fits the cut. */
  length: Schema.NullOr(Schema.Number),
});

const CutResult = Schema.Struct({
  cutId: Schema.String,
  name: Schema.String,
  version: Schema.Int,
  length: Schema.Number,
  fps: Schema.Number,
  media: Schema.Array(Media),
  content: CutContent,
  timeline: Timeline,
  locks: Schema.Array(Lock),
  pending: Schema.Array(PendingProposal),
  openQuestion: Schema.NullOr(Schema.String),
  otherCuts: Schema.Array(Schema.Struct({ cutId: Schema.String, name: Schema.String })),
});

const MediaFacts = Schema.Struct({
  kind: Media.fields.kind,
  duration: Media.fields.duration,
  width: Media.fields.width,
  height: Media.fields.height,
  fps: Media.fields.fps,
  hasAudio: Media.fields.hasAudio,
  videoCodec: Media.fields.videoCodec,
  audioCodec: Media.fields.audioCodec,
});

const CreateTool = Tool.make("video_create_project", {
  ...shared,
  description: "Create a video project in a new or empty folder.",
  parameters: Schema.Struct({
    project,
    name: Schema.String,
    fps: Schema.optionalKey(Schema.Int.annotate({ description: "Defaults to 30." })),
  }),
  success: Schema.Struct({ project: Schema.String, name: Schema.String }),
})
  .annotate(Tool.Title, "Create a video project")
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const InspectTool = Tool.make("video_inspect_media", {
  ...shared,
  description: "Read a media file's length, size, frame rate, codecs and whether it has sound.",
  parameters: Schema.Struct({ file: Schema.String }),
  success: MediaFacts,
})
  .annotate(Tool.Title, "Inspect media")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ImportTool = Tool.make("video_import_media", {
  ...shared,
  description: "Copy a video, sound or picture into the project. Returns its media id.",
  parameters: Schema.Struct({ project, file: Schema.String }),
  success: Media,
})
  .annotate(Tool.Title, "Import media")
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ReadFootageTool = Tool.make("video_read_footage", {
  ...shared,
  description: "Read what is said and seen in a media file, or in part of it.",
  parameters: Schema.Struct({
    project,
    mediaId: Schema.String,
    in: Schema.optionalKey(Schema.Number),
    out: Schema.optionalKey(Schema.Number),
  }),
  success: Footage,
})
  .annotate(Tool.Title, "Read the transcript")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const DescribeFootageTool = Tool.make("video_describe_footage", {
  ...shared,
  description:
    "Save a transcript with word times, or described moments, for a media file. Each replaces what was saved before. The user searches these and selects words to cut.",
  parameters: Schema.Struct({
    project,
    mediaId: Schema.String,
    words: Schema.optionalKey(Schema.Array(Word)),
    moments: Schema.optionalKey(Schema.Array(Moment)),
  }),
  success: Schema.Struct({ words: Schema.Int, moments: Schema.Int }),
})
  .annotate(Tool.Title, "Describe footage")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ReadTool = Tool.make("video_read_cut", {
  ...shared,
  description:
    "Read a cut: media, content, where everything lands, locks and pending proposals. Your thread has its own cut, started from Main; you cannot change Main or other cuts. Times are seconds: `in`/`out` in the source file, `start`/`length` in the film.",
  parameters: Schema.Struct({
    project,
    cutId: Schema.optionalKey(
      Schema.String.annotate({ description: "`main` or another cut. Leave out for yours." }),
    ),
  }),
  success: CutResult,
})
  .annotate(Tool.Title, "Read the cut")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ProposeTool = Tool.make("video_propose", {
  ...shared,
  description:
    "Edit your cut. Each proposal is one decision and is accepted or rejected alone, so put changes that need each other in one. By default they wait for the user and nothing changes. With `apply` they go into your cut at once, in order, each building on the last, and the user reviews them there. Changes to a locked shot are refused.",
  parameters: Schema.Struct({
    project,
    proposals: Schema.Array(
      Schema.Struct({ summary: Summary, reason: Reason, changes: Schema.Array(Change) }),
    ).check(Schema.isMinLength(1), Schema.isMaxLength(50)),
    apply: Schema.optionalKey(Schema.Boolean),
    versionName: Schema.optionalKey(
      Schema.String.annotate({ description: "With `apply`, names the result, as in “First cut”." }),
    ),
  }),
  success: CutResult,
})
  .annotate(Tool.Title, "Propose video edits")
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const DecideTool = Tool.make("video_decide_proposal", {
  ...shared,
  description:
    "Apply or reject one pending proposal, only as the user decided. Applying fails when a shot is locked or its target changed since; then read the cut and propose again.",
  parameters: Schema.Struct({
    project,
    proposalId: Schema.String,
    decision: Schema.Literals(["apply", "reject"]),
    reason: Schema.optionalKey(Schema.String),
  }),
  success: CutResult,
})
  .annotate(Tool.Title, "Apply or reject a video edit")
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const CompareTool = Tool.make("video_compare", {
  ...shared,
  description:
    "List what your cut changed, with the user's verdict on each: compared with `main`, another cut's id, or `footage`, the original footage. Do not bring back what the user rejected.",
  parameters: Schema.Struct({ project, against: Against }),
  success: Schema.Struct({
    baseLength: Schema.Number,
    length: Schema.Number,
    changes: Schema.Array(
      Schema.Struct({
        id: ReviewItem.fields.id,
        kind: ReviewItem.fields.kind,
        title: ReviewItem.fields.title,
        shotId: ReviewItem.fields.shotId,
        footage: ReviewItem.fields.footage,
        lengthDelta: ReviewItem.fields.lengthDelta,
        state: ReviewItem.fields.state,
      }),
    ),
  }),
})
  .annotate(Tool.Title, "Compare cuts")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const AskTool = Tool.make("video_ask", {
  ...shared,
  description:
    "Leave a choice about your cut to the user, who sees how long the film gets with each option. The chosen option's changes are applied for you. End your turn after asking; the answer arrives as a message.",
  parameters: Schema.Struct({
    project,
    header: Schema.String.annotate({ description: "Two or three words." }),
    text: Schema.String,
    footage: Question.fields.footage,
    options: Schema.Array(
      Schema.Struct({
        label: Schema.String,
        detail: Schema.String.annotate({
          description: "What it means for the film. The length is added for you.",
        }),
        changes: Schema.Array(Change).annotate({ description: "Empty keeps the cut as it is." }),
      }),
    ).check(Schema.isMinLength(2), Schema.isMaxLength(5)),
  }),
  success: Schema.Struct({
    questionId: Schema.String,
    options: Schema.Array(
      Schema.Struct({ label: Schema.String, length: Schema.NullOr(Schema.Number) }),
    ),
  }),
})
  .annotate(Tool.Title, "Ask about the cut")
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const UndoTool = Tool.make("video_undo", {
  ...shared,
  description: "Undo the last change to your cut, or with `redo` bring back the last one undone.",
  parameters: Schema.Struct({ project, redo: Schema.optionalKey(Schema.Boolean) }),
  success: CutResult,
})
  .annotate(Tool.Title, "Undo a video edit")
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const LockTool = Tool.make("video_lock_shot", {
  ...shared,
  description:
    "Lock a shot in your cut that the user is happy with. Every later change to it, or to what sits on it, is refused. Only the user can unlock it.",
  parameters: Schema.Struct({
    project,
    shotId: Schema.String,
    reason: Schema.optionalKey(Schema.String),
  }),
  success: Schema.Struct({ locks: Schema.Array(Lock) }),
})
  .annotate(Tool.Title, "Lock a shot")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const RenderTool = Tool.make("video_render", {
  ...shared,
  description:
    "Render your cut to an MP4. `preview` is quick and can show pending proposals as if applied; `export` is full quality. A long render returns `running`: call again with the same input to keep waiting.",
  parameters: Schema.Struct({
    project,
    kind: Schema.Literals(["preview", "export"]),
    proposalIds: Schema.optionalKey(
      Schema.Array(Schema.String).annotate({ description: "For `preview` only." }),
    ),
    aspect: Schema.optionalKey(
      Aspect.annotate({ description: "For `export`. Defaults to the cut's own shape." }),
    ),
    resolution: Schema.optionalKey(
      Resolution.annotate({ description: "For `export`: the short side. Defaults to 1080." }),
    ),
    captions: Schema.optionalKey(
      Schema.Boolean.annotate({ description: "For `export`. Defaults to true." }),
    ),
  }),
  success: Schema.Union([
    Schema.Struct({
      status: Schema.Literal("running"),
      percent: Schema.Number,
      stage: Schema.String,
    }),
    Schema.Struct({
      status: Schema.Literal("done"),
      path: Schema.String,
      version: Schema.Int,
      width: Schema.Int,
      height: Schema.Int,
      length: Schema.Number,
      warnings: Schema.Array(Schema.String),
    }),
  ]),
})
  .annotate(Tool.Title, "Render the video")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const VideoToolkit = Toolkit.make(
  CreateTool,
  InspectTool,
  ImportTool,
  ReadFootageTool,
  DescribeFootageTool,
  ReadTool,
  ProposeTool,
  DecideTool,
  CompareTool,
  AskTool,
  UndoTool,
  LockTool,
  RenderTool,
);
