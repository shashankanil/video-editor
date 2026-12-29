/**
 * Pure edit rules. Every way of changing a cut goes through `applyChanges` or
 * `lockedShotDifference`, so a locked shot is refused here whoever asks.
 */
import type {
  AudioClip,
  Change,
  CutContent,
  Footage,
  FrameRate,
  Media,
  Note,
  Range,
  Shot,
} from "@editor/video-contract/project";
import type { Timeline } from "@editor/video-contract/views";
import * as Schema from "effect/Schema";

export class EditError extends Schema.TaggedError<EditError>()("EditError", {
  code: Schema.Literals(["shot_locked", "not_found", "invalid_change"]),
  message: Schema.String,
}) {}

const fail = (code: EditError["code"], message: string): never => {
  throw new EditError({ code, message });
};

export interface EditContext {
  readonly media: ReadonlyArray<Media>;
  readonly lockedShotIds: ReadonlySet<string>;
}

// ── Ranges of source time ─────────────────────────────────────

/** Sorted, with overlapping and touching ranges joined. */
export const joinRanges = (ranges: ReadonlyArray<Range>): ReadonlyArray<Range> => {
  const joined: Array<Range> = [];
  for (const range of ranges.toSorted((left, right) => left.in - right.in)) {
    const last = joined.at(-1);
    if (last !== undefined && range.in <= last.out + 0.001)
      joined[joined.length - 1] = { in: last.in, out: Math.max(last.out, range.out) };
    else joined.push({ in: range.in, out: range.out });
  }
  return joined;
};

/** What is left of `from` without `ranges`. Slivers under a millisecond are dropped. */
export const withoutRanges = (from: Range, ranges: ReadonlyArray<Range>): ReadonlyArray<Range> => {
  const left: Array<Range> = [];
  let at = from.in;
  for (const range of joinRanges(ranges)) {
    const end = Math.min(range.in, from.out);
    if (end > at) left.push({ in: at, out: end });
    at = Math.max(at, range.out);
  }
  if (at < from.out) left.push({ in: at, out: from.out });
  return left.filter((range) => range.out - range.in > 0.001);
};

/** The footage a shot plays, in order. */
export const keptRanges = (shot: Pick<Shot, "in" | "out" | "removed">) =>
  withoutRanges(shot, shot.removed);

const secondsOf = (ranges: ReadonlyArray<Range>) =>
  ranges.reduce((total, range) => total + range.out - range.in, 0);

// ── Changes ───────────────────────────────────────────────────

const findShot = (cut: CutContent, shotId: string): Shot =>
  cut.shots.find(({ id }) => id === shotId) ??
  fail("not_found", `No shot ${shotId} in the current cut.`);

const assertUnlocked = (context: EditContext, shotId: string | null) => {
  if (shotId !== null && context.lockedShotIds.has(shotId))
    fail("shot_locked", `Shot ${shotId} is locked. Only the user can unlock it.`);
};

const assertRange = (media: Media, clip: { readonly in: number; readonly out: number }) => {
  if (clip.out <= clip.in)
    fail("invalid_change", `out (${clip.out}) must be after in (${clip.in}).`);
  // Container durations are rounded; allow a millisecond.
  if (media.kind !== "image" && clip.out > media.duration + 0.001)
    fail(
      "invalid_change",
      `out (${clip.out}) is past the end of ${media.name} (${media.duration} s).`,
    );
};

const findMedia = (context: EditContext, mediaId: string): Media =>
  context.media.find(({ id }) => id === mediaId) ??
  fail("not_found", `No media ${mediaId} in this project. Import it first.`);

const checkShot = (context: EditContext, shot: Shot) => {
  const media = findMedia(context, shot.mediaId);
  if (media.kind === "audio")
    fail("invalid_change", `${media.name} has no picture. Add it with set-audio.`);
  assertRange(media, shot);
  for (const take of shot.takes) assertRange(findMedia(context, take.mediaId), take);
  if (shot.takeId !== null && !shot.takes.some(({ id }) => id === shot.takeId))
    fail("not_found", `Shot ${shot.id} has no take ${shot.takeId}.`);
  const removed = joinRanges(shot.removed);
  if (withoutRanges(shot, removed).length === 0)
    fail("invalid_change", `Nothing would be left of shot ${shot.id}. Remove the shot instead.`);
  return { ...shot, removed };
};

const checkBroll = (context: EditContext, clip: CutContent["broll"][number]) => {
  const media = findMedia(context, clip.mediaId);
  if (media.kind === "audio") fail("invalid_change", `${media.name} has no picture.`);
  assertRange(media, clip);
  return clip;
};

const checkAudio = (context: EditContext, clip: AudioClip) => {
  const media = findMedia(context, clip.mediaId);
  if (!media.hasAudio) fail("invalid_change", `${media.name} has no sound.`);
  assertRange(media, clip);
  return clip;
};

const insertAfter = (
  shots: ReadonlyArray<Shot>,
  shot: Shot,
  after: string | null | undefined,
): ReadonlyArray<Shot> => {
  if (after === undefined) return [...shots, shot];
  if (after === null) return [shot, ...shots];
  const index = shots.findIndex(({ id }) => id === after);
  if (index < 0) fail("not_found", `No shot ${after} to place it after.`);
  return shots.toSpliced(index + 1, 0, shot);
};

type Placed = { readonly id: string; readonly shotId: string | null };

/** Replaces the item with the same id, or appends it. Both its old and new shot must be unlocked. */
const setPlaced = <T extends Placed>(
  context: EditContext,
  cut: CutContent,
  items: ReadonlyArray<T>,
  item: T,
): ReadonlyArray<T> => {
  if (item.shotId !== null) findShot(cut, item.shotId);
  assertUnlocked(context, item.shotId);
  const index = items.findIndex(({ id }) => id === item.id);
  if (index < 0) return [...items, item];
  assertUnlocked(context, items[index]!.shotId);
  return items.with(index, item);
};

const placedItems = (cut: CutContent): ReadonlyArray<Placed> => [
  ...cut.captions,
  ...cut.titles,
  ...cut.broll,
  ...cut.audio,
];

/** Applies the same filter to everything that can sit on a shot. */
const filterPlaced = (cut: CutContent, keep: (item: Placed) => boolean): CutContent => ({
  ...cut,
  captions: cut.captions.filter(keep),
  titles: cut.titles.filter(keep),
  broll: cut.broll.filter(keep),
  audio: cut.audio.filter(keep),
});

const replaceShot = (cut: CutContent, shot: Shot, ...next: ReadonlyArray<Shot>): CutContent => ({
  ...cut,
  shots: cut.shots.toSpliced(cut.shots.indexOf(shot), 1, ...next),
});

const required = (id: string | undefined): string =>
  id ?? fail("invalid_change", "The change has no id yet; run assignIds first.");

const applyChange = (context: EditContext, cut: CutContent, change: Change): CutContent => {
  const unlocked = (shotId: string) => {
    const shot = findShot(cut, shotId);
    assertUnlocked(context, shot.id);
    return shot;
  };
  switch (change.type) {
    case "add-shot": {
      const { type: _type, shotId, after, ...settings } = change;
      const id = required(shotId);
      if (cut.shots.some((shot) => shot.id === id))
        fail("invalid_change", `Shot ${id} already exists.`);
      const shot = checkShot(context, {
        id,
        removed: [],
        label: "",
        volume: 1,
        fit: "cover",
        focusX: 0.5,
        scale: 1,
        offsetX: 0,
        opacity: 1,
        takes: [],
        takeId: null,
        ...settings,
      });
      return { ...cut, shots: insertAfter(cut.shots, shot, after) };
    }
    case "update-shot": {
      const shot = unlocked(change.shotId);
      return replaceShot(cut, shot, checkShot(context, { ...shot, ...change.set }));
    }
    case "move-shot": {
      const shot = unlocked(change.shotId);
      if (change.after === shot.id) fail("invalid_change", "A shot cannot follow itself.");
      const rest = cut.shots.filter((candidate) => candidate !== shot);
      return { ...cut, shots: insertAfter(rest, shot, change.after) };
    }
    case "split-shot": {
      const shot = unlocked(change.shotId);
      if (change.at <= shot.in || change.at >= shot.out)
        fail("invalid_change", `Split point ${change.at} must be inside ${shot.in}-${shot.out}.`);
      const id = required(change.newShotId);
      if (cut.shots.some((candidate) => candidate.id === id))
        fail("invalid_change", `Shot ${id} already exists.`);
      const first = checkShot(context, { ...shot, out: change.at });
      const second = checkShot(context, { ...shot, id, in: change.at, takes: [], takeId: null });
      const offset = secondsOf(keptRanges(first));
      // What starts in the second half moves to the new shot at the same moment.
      const rehome = <T extends Placed & { readonly start: number }>(items: ReadonlyArray<T>) =>
        items.map((item) =>
          item.shotId === shot.id && item.start >= offset
            ? { ...item, shotId: id, start: item.start - offset }
            : item,
        );
      return {
        ...replaceShot(cut, shot, first, second),
        captions: rehome(cut.captions),
        titles: rehome(cut.titles),
        broll: rehome(cut.broll),
        audio: rehome(cut.audio),
      };
    }
    case "remove-shot": {
      const shot = unlocked(change.shotId);
      return replaceShot(
        filterPlaced(cut, (item) => item.shotId !== shot.id),
        shot,
      );
    }
    case "cut-range": {
      const shot = unlocked(change.shotId);
      if (change.out <= shot.in || change.in >= shot.out || change.out <= change.in)
        fail("invalid_change", `${change.in}-${change.out} is not inside shot ${shot.id}.`);
      const removed = [...shot.removed, { in: change.in, out: change.out }];
      return replaceShot(cut, shot, checkShot(context, { ...shot, removed }));
    }
    case "restore-range": {
      const shot = unlocked(change.shotId);
      const removed = shot.removed.flatMap((range) => withoutRanges(range, [change]));
      return replaceShot(cut, shot, checkShot(context, { ...shot, removed }));
    }
    case "use-take": {
      const shot = unlocked(change.shotId);
      const take =
        shot.takes.find(({ id }) => id === change.takeId) ??
        fail("not_found", `Shot ${shot.id} has no take ${change.takeId}.`);
      return replaceShot(
        cut,
        shot,
        checkShot(context, {
          ...shot,
          mediaId: take.mediaId,
          in: take.in,
          out: take.out,
          removed: [],
          takeId: take.id,
        }),
      );
    }
    case "set-aspect":
      return { ...cut, aspect: change.aspect };
    case "set-caption-style":
      return { ...cut, captionStyle: change.style };
    case "set-caption": {
      const caption = { ...change.caption, id: required(change.caption.id) };
      return { ...cut, captions: setPlaced(context, cut, cut.captions, caption) };
    }
    case "set-title": {
      const title = { ...change.title, id: required(change.title.id) };
      return { ...cut, titles: setPlaced(context, cut, cut.titles, title) };
    }
    case "set-broll": {
      const clip = checkBroll(context, { ...change.broll, id: required(change.broll.id) });
      return { ...cut, broll: setPlaced(context, cut, cut.broll, clip) };
    }
    case "set-audio": {
      const clip = checkAudio(context, { ...change.audio, id: required(change.audio.id) });
      return { ...cut, audio: setPlaced(context, cut, cut.audio, clip) };
    }
    case "remove-item": {
      const item =
        placedItems(cut).find(({ id }) => id === change.id) ??
        fail("not_found", `No ${change.id} in the current cut.`);
      assertUnlocked(context, item.shotId);
      return filterPlaced(cut, ({ id }) => id !== item.id);
    }
    case "set-note": {
      const others = cut.notes.filter((note) => !sameValue(note.about, change.note.about));
      return { ...cut, notes: [...others, change.note] };
    }
  }
};

/** All changes or none. Throws `EditError`. */
export const applyChanges = (
  context: EditContext,
  cut: CutContent,
  changes: ReadonlyArray<Change>,
): CutContent => changes.reduce((current, change) => applyChange(context, current, change), cut);

/** Names new items up front, so a proposal creates the same ids whenever it is applied. */
export const assignIds = (
  changes: ReadonlyArray<Change>,
  newId: (prefix: string) => string,
): ReadonlyArray<Change> =>
  changes.map((change): Change => {
    switch (change.type) {
      case "add-shot":
        return { ...change, shotId: change.shotId ?? newId("shot") };
      case "split-shot":
        return { ...change, newShotId: change.newShotId ?? newId("shot") };
      case "set-caption":
        return {
          ...change,
          caption: { ...change.caption, id: change.caption.id ?? newId("caption") },
        };
      case "set-title":
        return { ...change, title: { ...change.title, id: change.title.id ?? newId("title") } };
      case "set-broll":
        return { ...change, broll: { ...change.broll, id: change.broll.id ?? newId("broll") } };
      case "set-audio":
        return { ...change, audio: { ...change.audio, id: change.audio.id ?? newId("audio") } };
      default:
        return change;
    }
  });

/** Notes that say why, on everything these changes touch. `cut` is the cut before them. */
export const explain = (
  cut: CutContent,
  changes: ReadonlyArray<Change>,
  title: string,
  reason: string,
): ReadonlyArray<Change> => {
  const about = new Map<string, Note["about"]>();
  const item = (itemId: string | undefined) => {
    if (itemId !== undefined) about.set(itemId, { itemId });
  };
  const footage = (shotId: string, range?: Range) => {
    const shot = cut.shots.find(({ id }) => id === shotId);
    if (shot === undefined) return;
    const left = { mediaId: shot.mediaId, in: range?.in ?? shot.in, out: range?.out ?? shot.out };
    about.set(`${left.mediaId}:${left.in}:${left.out}`, left);
  };
  for (const change of changes) {
    switch (change.type) {
      case "cut-range":
        footage(change.shotId, change);
        item(change.shotId);
        break;
      case "remove-shot":
        footage(change.shotId);
        item(change.shotId);
        break;
      case "set-caption":
        item(change.caption.id);
        break;
      case "set-title":
        item(change.title.id);
        break;
      case "set-broll":
        item(change.broll.id);
        break;
      case "set-audio":
        item(change.audio.id);
        break;
      case "remove-item":
        item(change.id);
        break;
      case "set-aspect":
      case "set-caption-style":
      case "set-note":
        break;
      default:
        item(change.shotId);
    }
  }
  // Notes the author wrote themselves come later in the list and win.
  return [...about.values()].map((target) => ({
    type: "set-note",
    note: { title, reason, about: target },
  }));
};

const itemById = (cut: CutContent, id: string): unknown =>
  cut.shots.find((shot) => shot.id === id) ??
  placedItems(cut).find((item) => item.id === id) ??
  null;

export const placedOn = (cut: CutContent, shotId: string) =>
  placedItems(cut).filter((item) => item.shotId === shotId);

/**
 * What `changes` would overwrite, keyed `id` or `id.field`. A proposal keeps this, and accepting it
 * later compares again: a different value means someone changed the same thing in between.
 * Proposals for different fields or different words of one shot stay independent.
 */
export const overwritten = (
  cut: CutContent,
  changes: ReadonlyArray<Change>,
): Readonly<Record<string, unknown>> => {
  const before: Record<string, unknown> = {};
  const shotFields = (shotId: string, fields: ReadonlyArray<string>) => {
    const shot = itemById(cut, shotId) as Record<string, unknown> | null;
    for (const field of fields) before[`${shotId}.${field}`] = shot?.[field] ?? null;
  };
  const item = (id: string) => {
    before[id] = itemById(cut, id);
  };
  for (const change of changes) {
    switch (change.type) {
      case "add-shot":
      case "move-shot":
      case "set-note":
        break;
      case "update-shot":
        shotFields(change.shotId, Object.keys(change.set));
        break;
      case "split-shot":
      case "cut-range":
      case "restore-range":
        shotFields(change.shotId, ["mediaId", "in", "out"]);
        break;
      case "use-take":
        shotFields(change.shotId, ["mediaId", "in", "out", "removed", "takeId"]);
        break;
      case "remove-shot":
        item(change.shotId);
        before[`${change.shotId}.placed`] = placedOn(cut, change.shotId);
        break;
      case "set-aspect":
        before["aspect"] = cut.aspect;
        break;
      case "set-caption-style":
        before["captionStyle"] = cut.captionStyle;
        break;
      case "set-caption":
        item(required(change.caption.id));
        break;
      case "set-title":
        item(required(change.title.id));
        break;
      case "set-broll":
        item(required(change.broll.id));
        break;
      case "set-audio":
        item(required(change.audio.id));
        break;
      case "remove-item":
        item(change.id);
    }
  }
  return before;
};

/** Key order can differ between a value read from disk and one built here. */
const stable = (value: unknown): string =>
  JSON.stringify(value, (_key, inner: unknown) =>
    typeof inner === "object" && inner !== null && !Array.isArray(inner)
      ? Object.fromEntries(Object.entries(inner).sort(([left], [right]) => (left < right ? -1 : 1)))
      : inner,
  );

export const sameValue = (left: unknown, right: unknown) => stable(left) === stable(right);

/** The first locked shot that jumping from one version to another would change, if any. */
export const lockedShotDifference = (
  lockedShotIds: ReadonlySet<string>,
  from: CutContent,
  to: CutContent,
): string | undefined => {
  const state = (cut: CutContent, id: string) => ({
    shot: itemById(cut, id),
    placed: placedOn(cut, id),
  });
  for (const id of lockedShotIds) if (!sameValue(state(from, id), state(to, id))) return id;
  // Reordering locked shots against each other moves one of them.
  const order = (cut: CutContent) =>
    cut.shots.map(({ id }) => id).filter((id) => lockedShotIds.has(id));
  return order(from).find((id, index) => order(to)[index] !== id);
};

// ── Layout ────────────────────────────────────────────────────

const PHRASE_LENGTH = 44;
const PHRASE_GAP = 0.7;

type Placement = { readonly start: number; readonly length: number };
type SpokenWord = { readonly text: string; readonly start: number; readonly end: number };

/** Words into captions: at phrase ends, pauses, and before a line gets too long. */
const phrases = (words: ReadonlyArray<SpokenWord & { readonly endsPhrase: boolean }>) => {
  const lines: Array<Array<SpokenWord>> = [];
  let open = false;
  for (const word of words) {
    const line = lines.at(-1);
    const length = line?.reduce((total, { text }) => total + text.length + 1, 0) ?? 0;
    if (
      open &&
      line !== undefined &&
      word.start - line.at(-1)!.end < PHRASE_GAP &&
      length + word.text.length <= PHRASE_LENGTH
    )
      line.push(word);
    else lines.push([word]);
    open = !word.endsPhrase;
  }
  return lines;
};

/**
 * Where everything lands. Every kept range snaps to whole frames, so the length is known before
 * rendering. Pass the footage to get captions for what is said.
 */
export const layout = (
  fps: FrameRate,
  cut: CutContent,
  footage: ReadonlyArray<Footage> = [],
): Timeline => {
  const rate = fps.num / fps.den;
  const seconds = (frames: number) => frames / rate;
  let frames = 0;
  const shots = cut.shots.map((shot) => {
    const start = seconds(frames);
    const pieces = keptRanges(shot).map((range) => {
      const at = seconds(frames);
      const length = Math.max(1, Math.round((range.out - range.in) * rate));
      frames += length;
      return { start: at, length: seconds(length), in: range.in, out: range.out };
    });
    return { id: shot.id, start, length: seconds(frames) - start, pieces };
  });
  const total = seconds(frames);
  const place = <
    T extends { readonly id: string; readonly shotId: string | null; readonly start: number },
  >(
    items: ReadonlyArray<T>,
    lengthOf: (item: T) => number,
  ): ReadonlyArray<Placement & { readonly id: string; readonly item: T }> =>
    items.flatMap((item) => {
      const host = shots.find(({ id }) => id === item.shotId);
      if (item.shotId !== null && host === undefined) return [];
      const start = (host?.start ?? 0) + item.start;
      const end = Math.min(
        start + lengthOf(item),
        host === undefined ? total : host.start + host.length,
      );
      // Half a frame: anything shorter would not show.
      return end - start < 0.5 / rate ? [] : [{ id: item.id, item, start, length: end - start }];
    });
  const placements = (items: ReadonlyArray<Placement & { readonly id: string }>) =>
    items.map(({ id, start, length }) => ({ id, start, length }));
  const rangeLength = (item: Range) => item.out - item.in;

  const { show, fromSpeech } = cut.captionStyle;
  const written = place(show ? cut.captions : [], (item) => item.length).map(
    ({ id, item, start, length }) => ({
      id,
      start,
      length,
      text: item.text,
      position: item.position,
      spoken: false,
    }),
  );
  const spoken = cut.shots.flatMap((shot, index) => {
    if (!show || !fromSpeech || shot.volume === 0) return [];
    const words = footage.find(({ mediaId }) => mediaId === shot.mediaId)?.words ?? [];
    const heard = shots[index]!.pieces.flatMap((piece) =>
      words.flatMap((word) => {
        const middle = (word.start + word.end) / 2;
        if (middle < piece.in || middle >= piece.out) return [];
        const at = (time: number) =>
          piece.start + Math.min(Math.max(time - piece.in, 0), piece.length);
        return [
          {
            text: word.text,
            start: at(word.start),
            end: at(word.end),
            endsPhrase: word.endsPhrase === true,
          },
        ];
      }),
    );
    return phrases(heard).map((line, number) => ({
      id: `spoken-${shot.id}-${number}`,
      start: line[0]!.start,
      length: Math.max(line.at(-1)!.end - line[0]!.start, 1 / rate),
      text: line.map(({ text }) => text).join(" "),
      position: "bottom" as const,
      spoken: true,
    }));
  });
  // A caption someone wrote replaces the spoken one it would cover.
  const clear = spoken.filter(
    (line) =>
      !written.some(
        (caption) =>
          caption.position === "bottom" &&
          caption.start < line.start + line.length &&
          line.start < caption.start + caption.length,
      ),
  );
  return {
    length: total,
    frames,
    shots,
    captions: [...written, ...clear].toSorted((left, right) => left.start - right.start),
    titles: placements(place(cut.titles, (item) => item.length)),
    broll: placements(place(cut.broll, rangeLength)),
    audio: placements(place(cut.audio, rangeLength)),
  };
};
