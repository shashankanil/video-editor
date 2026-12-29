import * as VideoEditor from "@editor/video/VideoEditor";
import { AudioClip, Caption, Change, Lock, Media, Shot, Title } from "@editor/video/model";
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
const placement = { start: Schema.Number, duration: Schema.Number };
const Placed = <Fields extends Schema.Struct.Fields>(item: Schema.Struct<Fields>) =>
  Schema.Struct({ item, ...placement });

const PendingProposal = Schema.Struct({
  id: Schema.String,
  summary: Schema.String,
  changes: Schema.Array(Change),
});

const CutResult = Schema.Struct({
  name: Schema.String,
  version: Schema.Int,
  width: Schema.Int,
  height: Schema.Int,
  fps: Schema.Number,
  duration: Schema.Number,
  media: Schema.Array(Media),
  shots: Schema.Array(Schema.Struct({ item: Shot, ...placement, locked: Schema.Boolean })),
  captions: Schema.Array(Placed(Caption)),
  titles: Schema.Array(Placed(Title)),
  audio: Schema.Array(Placed(AudioClip)),
  locks: Schema.Array(Lock),
  pending: Schema.Array(PendingProposal),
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
  description: "Create a video project in a new or empty folder. Defaults to 1920x1080 at 30 fps.",
  parameters: Schema.Struct({
    project,
    name: Schema.String,
    width: Schema.optionalKey(Schema.Int),
    height: Schema.optionalKey(Schema.Int),
    fps: Schema.optionalKey(Schema.Int),
  }),
  success: CutResult,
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
  description:
    "Copy a video, sound or picture into the project. Returns its mediaId. The cut does not change.",
  parameters: Schema.Struct({ project, file: Schema.String }),
  success: Media,
})
  .annotate(Tool.Title, "Import media")
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ReadTool = Tool.make("video_read_cut", {
  ...shared,
  description:
    "Read the current cut: media, shots in play order, captions, titles, audio, locks and pending proposals. Times are seconds. `in`/`out` are positions in the source file; the outer `start`/`duration` are on the timeline.",
  parameters: Schema.Struct({ project }),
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
    "Suggest edits for the user to review. Nothing changes until a proposal is applied. Make one proposal per decision: each is checked against the current cut alone and applied or rejected alone, so put changes that need each other in one proposal. Changes to a locked shot are refused.",
  parameters: Schema.Struct({
    project,
    proposals: Schema.Array(
      Schema.Struct({
        summary: Schema.String.annotate({ description: "What the user sees." }),
        changes: Schema.Array(Change),
      }),
    ).check(Schema.isMinLength(1), Schema.isMaxLength(50)),
  }),
  success: Schema.Struct({ proposals: Schema.Array(PendingProposal) }),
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

const UndoTool = Tool.make("video_undo", {
  ...shared,
  description: "Undo the last change to the cut, or with `redo` bring back the last one undone.",
  parameters: Schema.Struct({ project, redo: Schema.optionalKey(Schema.Boolean) }),
  success: CutResult,
})
  .annotate(Tool.Title, "Undo a video edit")
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const LockTool = Tool.make("video_lock_shot", {
  ...shared,
  description:
    "Lock a shot the user is happy with. Every later change to it, or to what sits on it, is refused. Only the user can unlock it.",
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
    "Render the cut to an MP4. `preview` is quick and can show pending proposals as if applied; `export` is full quality. A long render returns `running`: call again with the same input to keep waiting.",
  parameters: Schema.Struct({
    project,
    kind: Schema.Literals(["preview", "export"]),
    proposalIds: Schema.optionalKey(
      Schema.Array(Schema.String).annotate({ description: "For `preview` only." }),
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
      warnings: Schema.Array(Schema.String),
      ...MediaFacts.fields,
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
  ReadTool,
  ProposeTool,
  DecideTool,
  UndoTool,
  LockTool,
  RenderTool,
);
