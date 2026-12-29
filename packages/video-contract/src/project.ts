/**
 * The video project as stored on disk. Times are seconds. `in` and `out` are positions in a source
 * file; `start` and `length` are positions in the film.
 */
import * as Schema from "effect/Schema";

export const FORMAT_VERSION = 2;
/** The cut every project has. It changes only when the user edits it or brings a cut into it. */
export const MAIN_CUT = "main";

export const Id = Schema.String.check(Schema.isPattern(/^(main|[a-z]+_[A-Za-z0-9-]{1,64})$/));
export const Seconds = Schema.Number.check(Schema.isFinite(), Schema.isGreaterThanOrEqualTo(0));
const Length = Schema.Number.check(Schema.isFinite(), Schema.isGreaterThan(0));
const Text = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(2_000));
const Name = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200));
/** 1 is unchanged; 3.98 is +12 dB, the most HyperFrames plays. */
const Volume = Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 3.98 }));
const Share = Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 1 }));

export const Aspect = Schema.Literals(["16:9", "9:16"]);
export type Aspect = typeof Aspect.Type;

/** The short side in pixels: 1080 is 1920x1080, or 1080x1920 for 9:16. */
export const Resolution = Schema.Literals([360, 720, 1080, 2160]);
export type Resolution = typeof Resolution.Type;

/** Exact rational rate: 30000/1001 is NTSC. */
export const FrameRate = Schema.Struct({
  num: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 240_000 })),
  den: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1_001 })),
});
export type FrameRate = typeof FrameRate.Type;

export const Range = Schema.Struct({ in: Seconds, out: Length });
export type Range = typeof Range.Type;

// ── Source media ──────────────────────────────────────────────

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

export const Word = Schema.Struct({
  text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  start: Seconds,
  end: Seconds,
  speaker: Schema.optionalKey(Schema.String),
  /** Captions may break after this word. */
  endsPhrase: Schema.optionalKey(Schema.Boolean),
});
export type Word = typeof Word.Type;

/** A described stretch of footage, for the Footage list and its search. */
export const Moment = Schema.Struct({
  ...Range.fields,
  title: Name,
  tags: Schema.Array(Schema.String),
});
export type Moment = typeof Moment.Type;

/** `footage/<mediaId>.json`: what is said and seen in one file. Words are in time order. */
export const Footage = Schema.Struct({
  mediaId: Id,
  words: Schema.Array(Word),
  moments: Schema.Array(Moment),
});
export type Footage = typeof Footage.Type;

// ── What a cut contains ───────────────────────────────────────

/** Another recording of the same shot. */
export const Take = Schema.Struct({
  id: Id,
  mediaId: Id,
  ...Range.fields,
  note: Schema.String.check(Schema.isMaxLength(500)),
});
export type Take = typeof Take.Type;

const shotSettings = {
  mediaId: Id,
  ...Range.fields,
  /** Parts left out between `in` and `out`, in time order. Cutting words adds one. */
  removed: Schema.Array(Range),
  label: Schema.String.check(Schema.isMaxLength(200)),
  volume: Volume,
  fit: Schema.Literals(["contain", "cover"]),
  /** The part to keep in frame when the picture is cropped: 0 is its left edge, 1 its right. */
  focusX: Share,
  scale: Schema.Number.check(Schema.isBetween({ minimum: 1, maximum: 4 })),
  /** Sideways shift, as a share of the frame's width. */
  offsetX: Schema.Number.check(Schema.isBetween({ minimum: -1, maximum: 1 })),
  opacity: Share,
  takes: Schema.Array(Take),
  /** The take in use. Its media and range are copied to the shot, which can then be trimmed. */
  takeId: Schema.NullOr(Id),
};
export const Shot = Schema.Struct({ id: Id, ...shotSettings });
export type Shot = typeof Shot.Type;

/**
 * Items sit on the whole film when `shotId` is null. Otherwise `start` counts from the start of
 * that shot, so they follow it when earlier shots change length.
 */
const placed = { shotId: Schema.NullOr(Id), start: Seconds };

export const Caption = Schema.Struct({
  id: Id,
  ...placed,
  length: Length,
  text: Text,
  position: Schema.Literals(["top", "bottom"]),
});
export type Caption = typeof Caption.Type;

export const CaptionStyle = Schema.Struct({
  show: Schema.Boolean,
  /** Also caption the words spoken in the kept footage, broken at phrases. */
  fromSpeech: Schema.Boolean,
  size: Schema.Number.check(Schema.isBetween({ minimum: 0.5, maximum: 3 })),
});
export type CaptionStyle = typeof CaptionStyle.Type;

export const Title = Schema.Struct({
  id: Id,
  ...placed,
  length: Length,
  text: Text,
  subtitle: Schema.String.check(Schema.isMaxLength(500)),
  style: Schema.Literals(["center", "lower-third"]),
});
export type Title = typeof Title.Type;

/** Picture laid over the shots, without its sound. */
export const Broll = Schema.Struct({ id: Id, ...placed, mediaId: Id, ...Range.fields });
export type Broll = typeof Broll.Type;

export const AudioClip = Schema.Struct({
  id: Id,
  ...placed,
  mediaId: Id,
  ...Range.fields,
  volume: Volume,
  fadeIn: Seconds,
  fadeOut: Seconds,
});
export type AudioClip = typeof AudioClip.Type;

/** Why something is as it is. Reviews show it; it never affects the film. */
export const Note = Schema.Struct({
  title: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(500)),
  reason: Schema.String.check(Schema.isMaxLength(2_000)),
  /** A shot, title or other item, or a stretch of footage that was left out. */
  about: Schema.Union([
    Schema.Struct({ itemId: Id }),
    Schema.Struct({ mediaId: Id, ...Range.fields }),
  ]),
});
export type Note = typeof Note.Type;

/** Everything a version holds and undo can restore. Shots play back to back in array order. */
export const CutContent = Schema.Struct({
  aspect: Aspect,
  shots: Schema.Array(Shot),
  captionStyle: CaptionStyle,
  captions: Schema.Array(Caption),
  titles: Schema.Array(Title),
  broll: Schema.Array(Broll),
  audio: Schema.Array(AudioClip),
  notes: Schema.Array(Note),
});
export type CutContent = typeof CutContent.Type;

export const EMPTY_CONTENT: CutContent = {
  aspect: "16:9",
  shots: [],
  captionStyle: { show: true, fromSpeech: false, size: 1 },
  captions: [],
  titles: [],
  broll: [],
  audio: [],
  notes: [],
};

// ── Changes ───────────────────────────────────────────────────

const optionalShotSettings = {
  mediaId: Schema.optionalKey(shotSettings.mediaId),
  in: Schema.optionalKey(shotSettings.in),
  out: Schema.optionalKey(shotSettings.out),
  removed: Schema.optionalKey(shotSettings.removed),
  label: Schema.optionalKey(shotSettings.label),
  volume: Schema.optionalKey(shotSettings.volume),
  fit: Schema.optionalKey(shotSettings.fit),
  focusX: Schema.optionalKey(shotSettings.focusX),
  scale: Schema.optionalKey(shotSettings.scale),
  offsetX: Schema.optionalKey(shotSettings.offsetX),
  opacity: Schema.optionalKey(shotSettings.opacity),
  takes: Schema.optionalKey(shotSettings.takes),
  takeId: Schema.optionalKey(shotSettings.takeId),
};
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
    ...optionalShotSettings,
    mediaId: shotSettings.mediaId,
    in: shotSettings.in,
    out: shotSettings.out,
    after: After,
  }),
  Schema.Struct({
    type: Schema.Literal("update-shot"),
    shotId: Id,
    set: Schema.Struct(optionalShotSettings),
  }),
  Schema.Struct({ type: Schema.Literal("move-shot"), shotId: Id, after: After }),
  Schema.Struct({
    type: Schema.Literal("split-shot"),
    shotId: Id,
    at: Length.annotate({ description: "Seconds in the source file, between in and out." }),
    newShotId: NewId,
  }),
  Schema.Struct({ type: Schema.Literal("remove-shot"), shotId: Id }).annotate({
    description: "Also removes the captions, titles, b-roll and audio placed on the shot.",
  }),
  Schema.Struct({
    type: Schema.Literal("cut-range"),
    shotId: Id,
    ...Range.fields,
  }).annotate({
    description:
      "Leave out part of a shot, such as some words. Source seconds: the first word's start to the last word's end.",
  }),
  Schema.Struct({
    type: Schema.Literal("restore-range"),
    shotId: Id,
    ...Range.fields,
  }).annotate({ description: "Put back footage left out inside a shot. Source seconds." }),
  Schema.Struct({ type: Schema.Literal("use-take"), shotId: Id, takeId: Id }),
  Schema.Struct({ type: Schema.Literal("set-aspect"), aspect: Aspect }),
  Schema.Struct({ type: Schema.Literal("set-caption-style"), style: CaptionStyle }),
  Schema.Struct({
    type: Schema.Literal("set-caption"),
    caption: Schema.Struct({ ...Caption.fields, id: NewId }),
  }),
  Schema.Struct({
    type: Schema.Literal("set-title"),
    title: Schema.Struct({ ...Title.fields, id: NewId }),
  }),
  Schema.Struct({
    type: Schema.Literal("set-broll"),
    broll: Schema.Struct({ ...Broll.fields, id: NewId }),
  }),
  Schema.Struct({
    type: Schema.Literal("set-audio"),
    audio: Schema.Struct({ ...AudioClip.fields, id: NewId }),
  }),
  Schema.Struct({ type: Schema.Literal("remove-item"), id: Id }).annotate({
    description: "Remove a caption, title, b-roll or audio clip.",
  }),
  Schema.Struct({ type: Schema.Literal("set-note"), note: Note }).annotate({
    description:
      "Say why footage was left out or an item was changed. The user reads it in review.",
  }),
]);
export type Change = typeof Change.Type;

// ── History, proposals, questions ─────────────────────────────

export const Author = Schema.Struct({
  kind: Schema.Literals(["user", "agent"]),
  /** The agent's thread. */
  threadId: Schema.optionalKey(Schema.String),
});
export type Author = typeof Author.Type;

export const Lock = Schema.Struct({
  shotId: Id,
  by: Author,
  at: Schema.String,
  reason: Schema.optionalKey(Schema.String),
});
export type Lock = typeof Lock.Type;

/** `versions/<id>.json`: written once, never changed. Ids are shared by all cuts of a project. */
export const Version = Schema.Struct({
  id: Schema.Int,
  parent: Schema.NullOr(Schema.Int),
  at: Schema.String,
  by: Author,
  summary: Schema.String,
  proposalId: Schema.optionalKey(Id),
  /** Set on a version of Main that brought in another cut. */
  broughtIn: Schema.optionalKey(Schema.Struct({ cutId: Id, version: Schema.Int })),
  content: CutContent,
});
export type Version = typeof Version.Type;

export const ChangeState = Schema.Literals(["pending", "accepted", "rejected"]);
export type ChangeState = typeof ChangeState.Type;

/** What a cut is compared with: `footage` for the original footage, or a cut's id such as `main`. */
export const Against = Schema.Union([Schema.Literal("footage"), Id]);
export type Against = typeof Against.Type;

const Side = Schema.Struct({
  /** Seconds in the film. */
  length: Seconds,
  label: Schema.String,
  /** Counts from 1, when the shot has takes. */
  take: Schema.optionalKey(Schema.Int),
});

/** One thing that differs between two cuts, or between a cut and the original footage. */
export const Difference = Schema.Struct({
  /** The same difference keeps its id for as long as it exists. */
  id: Schema.String,
  kind: Schema.Literals([
    "footage-removed",
    "shot-added",
    "shot-removed",
    "shot-moved",
    "trim",
    "take",
    "framing",
    "sound",
    "caption",
    "title",
    "broll",
    "audio",
    "aspect",
    "caption-style",
  ]),
  title: Schema.String,
  reason: Schema.String,
  shotId: Schema.NullOr(Id),
  /** The footage concerned, for its frames and words. */
  footage: Schema.optionalKey(Schema.Struct({ mediaId: Id, ...Range.fields })),
  /** null when that side does not have it. */
  before: Schema.NullOr(Side),
  after: Schema.NullOr(Side),
  /** Seconds this change adds to the film; negative makes it shorter. */
  lengthDelta: Schema.Number,
  /** Rejecting applies `revert` to the cut; accepting it again applies `apply`. */
  revert: Schema.Array(Change),
  apply: Schema.Array(Change),
});
export type Difference = typeof Difference.Type;

/** The user's verdict on a difference. A rejected one is gone from the cut, so it is kept here. */
export const Decision = Schema.Struct({
  against: Against,
  state: Schema.Literals(["accepted", "rejected"]),
  at: Schema.String,
  difference: Difference,
});
export type Decision = typeof Decision.Type;

export const Cut = Schema.Struct({
  id: Id,
  name: Name,
  /** The one thread whose agent may change this cut. null for Main. */
  threadId: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  /** The cut this one was started from. null for Main. */
  startedFrom: Schema.NullOr(Id),
  /** The version it started at. Undo stops there. */
  base: Schema.Int,
  head: Schema.Int,
  /** Versions undone since the last edit, most recent last. */
  redo: Schema.Array(Schema.Int),
  /** Outside the versions, so undo never lifts a lock. */
  locks: Schema.Array(Lock),
  named: Schema.Array(Schema.Struct({ version: Schema.Int, label: Name })),
  decisions: Schema.Array(Decision),
});
export type Cut = typeof Cut.Type;

/** `project.json`: the only file that says which version of each cut is current. */
export const Project = Schema.Struct({
  formatVersion: Schema.Literal(FORMAT_VERSION),
  id: Id,
  name: Name,
  createdAt: Schema.String,
  fps: FrameRate,
  media: Schema.Array(Media),
  /** Main is always the first. */
  cuts: Schema.Array(Cut),
  lastVersion: Schema.Int,
});
export type Project = typeof Project.Type;

/** `proposals/<id>.json`: an edit to one cut that waits for a yes or no. */
export const Proposal = Schema.Struct({
  id: Id,
  cutId: Id,
  /** Position among proposals made together, which share `at`. */
  order: Schema.Int,
  summary: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(500)),
  reason: Schema.String.check(Schema.isMaxLength(2_000)),
  by: Author,
  at: Schema.String,
  changes: Schema.Array(Change),
  /** What the changes would overwrite, as it was when proposed. */
  before: Schema.Record(Schema.String, Schema.Unknown),
  status: ChangeState,
  decidedAt: Schema.optionalKey(Schema.String),
  /** The version accepting it made. */
  version: Schema.optionalKey(Schema.Int),
  /** Why the user rejected it. */
  feedback: Schema.optionalKey(Schema.String),
});
export type Proposal = typeof Proposal.Type;

export const QuestionOption = Schema.Struct({
  id: Id,
  label: Name,
  detail: Schema.String.check(Schema.isMaxLength(500)),
  /** Applied to the cut when chosen. Empty keeps the cut as it is. */
  changes: Schema.Array(Change),
});

/** `questions/<id>.json`: something the agent leaves to the user. A cut has at most one open. */
export const Question = Schema.Struct({
  id: Id,
  cutId: Id,
  header: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(80)),
  text: Text,
  by: Author,
  at: Schema.String,
  options: Schema.Array(QuestionOption),
  /** Footage the question is about, to show on request. */
  footage: Schema.optionalKey(Schema.Struct({ mediaId: Id, ...Range.fields })),
  answer: Schema.optionalKey(
    Schema.Struct({
      at: Schema.String,
      optionId: Schema.NullOr(Id),
      /** The user's own words instead of an option. The cut does not change. */
      text: Schema.optionalKey(Schema.String),
    }),
  ),
});
export type Question = typeof Question.Type;
