/**
 * Pure edit rules. Every way of changing a cut goes through `applyChanges` or
 * `lockedShotDifference`, so a locked shot is refused here whoever asks.
 */
import * as Schema from "effect/Schema";

import type { AudioClip, Canvas, Change, Cut, Media, Shot } from "./model.ts";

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

const findShot = (cut: Cut, shotId: string): Shot =>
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
  return shot;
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
  cut: Cut,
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

const removePlaced = <T extends Placed>(
  context: EditContext,
  items: ReadonlyArray<T>,
  id: string,
): ReadonlyArray<T> => {
  const item = items.find((candidate) => candidate.id === id);
  if (item === undefined) return fail("not_found", `No ${id} in the current cut.`);
  assertUnlocked(context, item.shotId);
  return items.filter((candidate) => candidate !== item);
};

const required = (id: string | undefined): string =>
  id ?? fail("invalid_change", "The change has no id yet; run assignIds first.");

const applyChange = (context: EditContext, cut: Cut, change: Change): Cut => {
  switch (change.type) {
    case "add-shot": {
      const id = required(change.shotId);
      if (cut.shots.some((shot) => shot.id === id))
        fail("invalid_change", `Shot ${id} already exists.`);
      const shot = checkShot(context, {
        id,
        mediaId: change.mediaId,
        in: change.in,
        out: change.out,
        volume: change.volume ?? 1,
        fit: change.fit ?? "contain",
        label: change.label ?? "",
      });
      return { ...cut, shots: insertAfter(cut.shots, shot, change.after) };
    }
    case "update-shot": {
      const shot = findShot(cut, change.shotId);
      assertUnlocked(context, shot.id);
      const next = checkShot(context, { ...shot, ...change.set });
      return { ...cut, shots: cut.shots.with(cut.shots.indexOf(shot), next) };
    }
    case "move-shot": {
      const shot = findShot(cut, change.shotId);
      assertUnlocked(context, shot.id);
      if (change.after === shot.id) fail("invalid_change", "A shot cannot follow itself.");
      const rest = cut.shots.filter((candidate) => candidate !== shot);
      return { ...cut, shots: insertAfter(rest, shot, change.after) };
    }
    case "split-shot": {
      const shot = findShot(cut, change.shotId);
      assertUnlocked(context, shot.id);
      if (change.at <= shot.in || change.at >= shot.out)
        fail("invalid_change", `Split point ${change.at} must be inside ${shot.in}-${shot.out}.`);
      const second: Shot = { ...shot, id: required(change.newShotId), in: change.at };
      if (cut.shots.some(({ id }) => id === second.id))
        fail("invalid_change", `Shot ${second.id} already exists.`);
      const offset = change.at - shot.in;
      // What starts in the second half moves to the new shot at the same moment.
      const rehome = <T extends Placed & { readonly start: number }>(items: ReadonlyArray<T>) =>
        items.map((item) =>
          item.shotId === shot.id && item.start >= offset
            ? { ...item, shotId: second.id, start: item.start - offset }
            : item,
        );
      return {
        shots: cut.shots.toSpliced(cut.shots.indexOf(shot), 1, { ...shot, out: change.at }, second),
        captions: rehome(cut.captions),
        titles: rehome(cut.titles),
        audio: rehome(cut.audio),
      };
    }
    case "remove-shot": {
      const shot = findShot(cut, change.shotId);
      assertUnlocked(context, shot.id);
      const elsewhere = (item: Placed) => item.shotId !== shot.id;
      return {
        shots: cut.shots.filter((candidate) => candidate !== shot),
        captions: cut.captions.filter(elsewhere),
        titles: cut.titles.filter(elsewhere),
        audio: cut.audio.filter(elsewhere),
      };
    }
    case "set-caption": {
      const caption = { ...change.caption, id: required(change.caption.id) };
      return { ...cut, captions: setPlaced(context, cut, cut.captions, caption) };
    }
    case "remove-caption":
      return { ...cut, captions: removePlaced(context, cut.captions, change.id) };
    case "set-title": {
      const title = { ...change.title, id: required(change.title.id) };
      return { ...cut, titles: setPlaced(context, cut, cut.titles, title) };
    }
    case "remove-title":
      return { ...cut, titles: removePlaced(context, cut.titles, change.id) };
    case "set-audio": {
      const clip = checkAudio(context, { ...change.audio, id: required(change.audio.id) });
      return { ...cut, audio: setPlaced(context, cut, cut.audio, clip) };
    }
    case "remove-audio":
      return { ...cut, audio: removePlaced(context, cut.audio, change.id) };
  }
};

/** All changes or none. Throws `EditError`. */
export const applyChanges = (context: EditContext, cut: Cut, changes: ReadonlyArray<Change>): Cut =>
  changes.reduce((current, change) => applyChange(context, current, change), cut);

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
      case "set-audio":
        return { ...change, audio: { ...change.audio, id: change.audio.id ?? newId("audio") } };
      default:
        return change;
    }
  });

const itemById = (cut: Cut, id: string): unknown =>
  [...cut.shots, ...cut.captions, ...cut.titles, ...cut.audio].find((item) => item.id === id) ??
  null;

const placedOn = (cut: Cut, shotId: string) => ({
  captions: cut.captions.filter((item) => item.shotId === shotId),
  titles: cut.titles.filter((item) => item.shotId === shotId),
  audio: cut.audio.filter((item) => item.shotId === shotId),
});

/**
 * What `changes` would overwrite, keyed `id` or `id.field`. A proposal keeps this, and applying it
 * later compares again: a different value means someone changed the same thing in between.
 * Two proposals for different fields of one shot stay independent.
 */
export const overwritten = (
  cut: Cut,
  changes: ReadonlyArray<Change>,
): Readonly<Record<string, unknown>> => {
  const before: Record<string, unknown> = {};
  const shotFields = (shotId: string, fields: ReadonlyArray<string>) => {
    const shot = itemById(cut, shotId) as Record<string, unknown> | null;
    for (const field of fields) before[`${shotId}.${field}`] = shot?.[field] ?? null;
  };
  for (const change of changes) {
    switch (change.type) {
      case "add-shot":
      case "move-shot":
        break;
      case "update-shot":
        shotFields(change.shotId, Object.keys(change.set));
        break;
      case "split-shot":
        shotFields(change.shotId, ["in", "out"]);
        break;
      case "remove-shot":
        before[change.shotId] = itemById(cut, change.shotId);
        before[`${change.shotId}.placed`] = placedOn(cut, change.shotId);
        break;
      case "set-caption":
        before[required(change.caption.id)] = itemById(cut, required(change.caption.id));
        break;
      case "set-title":
        before[required(change.title.id)] = itemById(cut, required(change.title.id));
        break;
      case "set-audio":
        before[required(change.audio.id)] = itemById(cut, required(change.audio.id));
        break;
      default:
        before[change.id] = itemById(cut, change.id);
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
  from: Cut,
  to: Cut,
): string | undefined => {
  const state = (cut: Cut, id: string) => ({ shot: itemById(cut, id), placed: placedOn(cut, id) });
  for (const id of lockedShotIds) if (!sameValue(state(from, id), state(to, id))) return id;
  // Reordering locked shots against each other moves one of them.
  const order = (cut: Cut) => cut.shots.map(({ id }) => id).filter((id) => lockedShotIds.has(id));
  return order(from).find((id, index) => order(to)[index] !== id);
};

export interface Placement {
  readonly start: number;
  readonly duration: number;
}
export interface Timeline {
  readonly duration: number;
  readonly frames: number;
  readonly shots: ReadonlyArray<Placement & { readonly shot: Shot }>;
  readonly captions: ReadonlyArray<Placement & { readonly item: Cut["captions"][number] }>;
  readonly titles: ReadonlyArray<Placement & { readonly item: Cut["titles"][number] }>;
  readonly audio: ReadonlyArray<Placement & { readonly item: AudioClip }>;
}

/**
 * Where everything lands. Shots snap to whole frames, so no gap or overlap opens between them and
 * the length is known before rendering. Items past the end of their shot or the film are clipped,
 * and dropped when nothing is left.
 */
export const layout = (canvas: Canvas, cut: Cut): Timeline => {
  const rate = canvas.fps.num / canvas.fps.den;
  const seconds = (frames: number) => frames / rate;
  let frames = 0;
  const shots = cut.shots.map((shot) => {
    const start = seconds(frames);
    const length = Math.max(1, Math.round((shot.out - shot.in) * rate));
    frames += length;
    return { shot, start, duration: seconds(length) };
  });
  const total = seconds(frames);
  const place = <T extends { readonly shotId: string | null; readonly start: number }>(
    items: ReadonlyArray<T>,
    lengthOf: (item: T) => number,
  ) =>
    items.flatMap((item) => {
      const host = shots.find(({ shot }) => shot.id === item.shotId);
      if (item.shotId !== null && host === undefined) return [];
      const start = (host?.start ?? 0) + item.start;
      const end = Math.min(
        start + lengthOf(item),
        host === undefined ? total : host.start + host.duration,
      );
      return end - start < 1 / rate / 2 ? [] : [{ item, start, duration: end - start }];
    });
  return {
    duration: total,
    frames,
    shots,
    captions: place(cut.captions, (item) => item.duration),
    titles: place(cut.titles, (item) => item.duration),
    audio: place(cut.audio, (item) => item.out - item.in),
  };
};
