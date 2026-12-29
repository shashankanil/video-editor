/** The project format on disk. Times are seconds; `in`/`out` are positions in the source file. */
import * as Schema from "effect/Schema";

export const FORMAT_VERSION = 1;

const Id = Schema.String.check(Schema.isPattern(/^[a-z]+_[A-Za-z0-9-]{1,64}$/));
const Seconds = Schema.Number.check(Schema.isFinite(), Schema.isGreaterThanOrEqualTo(0));
const Duration = Schema.Number.check(Schema.isFinite(), Schema.isGreaterThan(0));
const Text = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(2_000));
/** HyperFrames clamps gain above 3.98 (+12 dB). */
const Volume = Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 3.98 }));
const Pixels = Schema.Int.check(Schema.isBetween({ minimum: 16, maximum: 7_680 }));

export const Canvas = Schema.Struct({
  // H.264 with 4:2:0 chroma needs even dimensions.
  width: Pixels.check(Schema.isMultipleOf(2)),
  height: Pixels.check(Schema.isMultipleOf(2)),
  /** Exact rational rate: 30000/1001 is NTSC. */
  fps: Schema.Struct({
    num: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 240_000 })),
    den: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1_001 })),
  }),
});
export type Canvas = typeof Canvas.Type;

export const Media = Schema.Struct({
  id: Id,
  kind: Schema.Literals(["video", "audio", "image"]),
  name: Schema.String,
  /** Relative to the project folder, always inside `media/`. */
  file: Schema.String.check(Schema.isPattern(/^media\/[A-Za-z0-9._-]+$/)),
  bytes: Schema.Int,
  /** 0 for a still image, which has no length of its own. */
  duration: Seconds,
  width: Schema.optionalKey(Schema.Int),
  height: Schema.optionalKey(Schema.Int),
  fps: Schema.optionalKey(Schema.Number),
  hasAudio: Schema.Boolean,
  videoCodec: Schema.optionalKey(Schema.String),
  audioCodec: Schema.optionalKey(Schema.String),
});
export type Media = typeof Media.Type;

const shotSettings = {
  in: Seconds,
  out: Duration,
  volume: Volume,
  fit: Schema.Literals(["contain", "cover"]),
  label: Schema.String.check(Schema.isMaxLength(200)),
};
export const Shot = Schema.Struct({ id: Id, mediaId: Id, ...shotSettings });
export type Shot = typeof Shot.Type;

/**
 * Captions, titles and audio sit on the whole timeline when `shotId` is null. Otherwise `start`
 * counts from the start of that shot, so they follow it when earlier shots change length.
 */
const placed = { shotId: Schema.NullOr(Id), start: Seconds };

export const Caption = Schema.Struct({
  id: Id,
  ...placed,
  duration: Duration,
  text: Text,
  position: Schema.Literals(["top", "bottom"]),
});
export type Caption = typeof Caption.Type;

export const Title = Schema.Struct({
  id: Id,
  ...placed,
  duration: Duration,
  text: Text,
  subtitle: Schema.String.check(Schema.isMaxLength(500)),
  style: Schema.Literals(["center", "lower-third"]),
});
export type Title = typeof Title.Type;

export const AudioClip = Schema.Struct({
  id: Id,
  ...placed,
  mediaId: Id,
  in: Seconds,
  out: Duration,
  volume: Volume,
  fadeIn: Seconds,
  fadeOut: Seconds,
});
export type AudioClip = typeof AudioClip.Type;

/** Everything undo can restore. Shots play back to back in array order. */
export const Cut = Schema.Struct({
  shots: Schema.Array(Shot),
  captions: Schema.Array(Caption),
  titles: Schema.Array(Title),
  audio: Schema.Array(AudioClip),
});
export type Cut = typeof Cut.Type;

export const EMPTY_CUT: Cut = { shots: [], captions: [], titles: [], audio: [] };

export const Author = Schema.Struct({
  kind: Schema.Literals(["user", "agent"]),
  /** The agent's thread, when it has one. */
  id: Schema.optionalKey(Schema.String),
});
export type Author = typeof Author.Type;

export const Lock = Schema.Struct({
  shotId: Id,
  by: Author,
  at: Schema.String,
  reason: Schema.optionalKey(Schema.String),
});
export type Lock = typeof Lock.Type;

/** `versions/<id>.json`: written once, never changed. */
export const Version = Schema.Struct({
  id: Schema.Int,
  parent: Schema.NullOr(Schema.Int),
  at: Schema.String,
  by: Author,
  summary: Schema.String,
  proposalId: Schema.optionalKey(Id),
  cut: Cut,
});
export type Version = typeof Version.Type;

/** `project.json`: the only file that says which version is current. */
export const Project = Schema.Struct({
  formatVersion: Schema.Literal(FORMAT_VERSION),
  id: Id,
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  createdAt: Schema.String,
  canvas: Canvas,
  media: Schema.Array(Media),
  /** Outside the versions, so undo never lifts a lock. */
  locks: Schema.Array(Lock),
  head: Schema.Int,
  lastVersion: Schema.Int,
  /** Versions undone since the last edit, most recent last. */
  redo: Schema.Array(Schema.Int),
});
export type Project = typeof Project.Type;

const setFields = Schema.Struct({
  in: Schema.optionalKey(shotSettings.in),
  out: Schema.optionalKey(shotSettings.out),
  volume: Schema.optionalKey(shotSettings.volume),
  fit: Schema.optionalKey(shotSettings.fit),
  label: Schema.optionalKey(shotSettings.label),
});

const NewId = Schema.optionalKey(
  Id.annotate({ description: "Leave out for a new one; the result names it." }),
);
const After = Schema.optionalKey(
  Schema.NullOr(Id).annotate({
    description: "The shot to place it after. null puts it first. Leave out to put it last.",
  }),
);

export const Change = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("add-shot"),
    shotId: NewId,
    mediaId: Id,
    in: shotSettings.in,
    out: shotSettings.out,
    volume: Schema.optionalKey(shotSettings.volume),
    fit: Schema.optionalKey(shotSettings.fit),
    label: Schema.optionalKey(shotSettings.label),
    after: After,
  }),
  Schema.Struct({ type: Schema.Literal("update-shot"), shotId: Id, set: setFields }),
  Schema.Struct({ type: Schema.Literal("move-shot"), shotId: Id, after: After }),
  Schema.Struct({
    type: Schema.Literal("split-shot"),
    shotId: Id,
    at: Duration.annotate({ description: "Seconds in the source file, between in and out." }),
    newShotId: NewId,
  }),
  Schema.Struct({
    type: Schema.Literal("remove-shot"),
    shotId: Id,
  }).annotate({ description: "Also removes the captions, titles and audio placed on the shot." }),
  Schema.Struct({
    type: Schema.Literal("set-caption"),
    caption: Schema.Struct({ ...Caption.fields, id: NewId }),
  }),
  Schema.Struct({ type: Schema.Literal("remove-caption"), id: Id }),
  Schema.Struct({
    type: Schema.Literal("set-title"),
    title: Schema.Struct({ ...Title.fields, id: NewId }),
  }),
  Schema.Struct({ type: Schema.Literal("remove-title"), id: Id }),
  Schema.Struct({
    type: Schema.Literal("set-audio"),
    audio: Schema.Struct({ ...AudioClip.fields, id: NewId }),
  }),
  Schema.Struct({ type: Schema.Literal("remove-audio"), id: Id }),
]);
export type Change = typeof Change.Type;

/** `proposals/<id>.json`. */
export const Proposal = Schema.Struct({
  id: Id,
  /** Position among proposals made together, which share `at`. */
  order: Schema.Int,
  summary: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(500)),
  by: Author,
  at: Schema.String,
  changes: Schema.Array(Change),
  /** What the changes would overwrite, as it was when proposed. */
  before: Schema.Record(Schema.String, Schema.Unknown),
  status: Schema.Literals(["pending", "applied", "rejected"]),
  decidedAt: Schema.optionalKey(Schema.String),
  appliedVersion: Schema.optionalKey(Schema.Int),
  reason: Schema.optionalKey(Schema.String),
});
export type Proposal = typeof Proposal.Type;
