import * as Schema from "effect/Schema";

export class VideoEditorError extends Schema.TaggedError<VideoEditorError>()("VideoEditorError", {
  code: Schema.Literals([
    "shot_locked",
    "not_found",
    "invalid_change",
    "stale_proposal",
    "already_decided",
    "nothing_to_undo",
    "invalid_project",
    "invalid_media",
    "render_unavailable",
    "render_failed",
    "storage_failed",
  ]),
  message: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
}) {}
