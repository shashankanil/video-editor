import {
  type Change,
  type CutContent,
  EMPTY_CONTENT,
  type Media,
} from "@editor/video-contract/project";
import { assert, describe, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import {
  applyChanges,
  EditError,
  type EditContext,
  keptRanges,
  layout,
  lockedShotDifference,
  overwritten,
  sameValue,
} from "./edit.ts";

const video: Media = {
  id: "media_v",
  kind: "video",
  name: "clip.mp4",
  file: "media/clip.mp4",
  bytes: 1,
  duration: 10,
  hasAudio: true,
};
const NTSC = { num: 30_000, den: 1_001 };
const THIRTY = { num: 30, den: 1 };
const context = (...locked: ReadonlyArray<string>): EditContext => ({
  media: [video],
  lockedShotIds: new Set(locked),
});
const apply = (cut: CutContent, ...changes: ReadonlyArray<Change>) =>
  applyChanges(context(), cut, changes);
const shot = (id: string, start = 0, end = 2): Change => ({
  type: "add-shot",
  shotId: id,
  mediaId: "media_v",
  in: start,
  out: end,
});
const caption = (id: string, shotId: string | null, start = 0): Change => ({
  type: "set-caption",
  caption: { id, shotId, start, length: 1, text: id, position: "bottom" },
});
const cutRange = (start: number, end: number): Change => ({
  type: "cut-range",
  shotId: "shot_b",
  in: start,
  out: end,
});
const base = apply(
  EMPTY_CONTENT,
  shot("shot_a"),
  shot("shot_b"),
  shot("shot_c"),
  caption("caption_b", "shot_b", 0.5),
  {
    type: "update-shot",
    shotId: "shot_b",
    set: { takes: [{ id: "take_2", mediaId: "media_v", in: 5, out: 6, note: "Slower" }] },
  },
);
const isEditError = Schema.is(EditError);
const codeOf = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    if (isEditError(error)) return error.code;
    throw error;
  }
  return "allowed";
};
const order = (cut: CutContent) => cut.shots.map(({ id }) => id);

describe("applyChanges", () => {
  it.each<Change>([
    { type: "update-shot", shotId: "shot_b", set: { out: 1 } },
    { type: "move-shot", shotId: "shot_b", after: null },
    { type: "split-shot", shotId: "shot_b", at: 1, newShotId: "shot_d" },
    { type: "remove-shot", shotId: "shot_b" },
    cutRange(0.5, 1),
    { type: "restore-range", shotId: "shot_b", in: 0.5, out: 1 },
    { type: "use-take", shotId: "shot_b", takeId: "take_2" },
    caption("caption_new", "shot_b"),
    // Moving the caption off the shot changes how the shot looks too.
    caption("caption_b", "shot_a"),
    { type: "remove-item", id: "caption_b" },
  ])("refuses $type on a locked shot", (change) => {
    assert.strictEqual(
      codeOf(() => applyChanges(context("shot_b"), base, [change])),
      "shot_locked",
    );
    assert.strictEqual(
      codeOf(() => apply(base, change)),
      "allowed",
    );
  });

  it("changes around a locked shot", () => {
    const next = applyChanges(context("shot_b"), base, [
      { type: "remove-shot", shotId: "shot_a" },
      { type: "move-shot", shotId: "shot_c", after: null },
    ]);
    assert.deepStrictEqual(order(next), ["shot_c", "shot_b"]);
  });

  it.each<Change>([
    shot("shot_d", 9, 11),
    { type: "update-shot", shotId: "shot_a", set: { in: 3 } },
    { type: "update-shot", shotId: "shot_a", set: { takeId: "take_none" } },
    cutRange(0, 2),
    cutRange(3, 4),
  ])("refuses a shot that would not work: %j", (change) => {
    assert.notStrictEqual(
      codeOf(() => apply(base, change)),
      "allowed",
    );
  });

  it("cuts words out of a shot, joins cuts that touch, and puts part of one back", () => {
    const kept = (cut: CutContent) => keptRanges(cut.shots[1]!);
    const cut = apply(base, cutRange(0.5, 1), cutRange(1, 1.5));
    assert.deepStrictEqual(kept(cut), [
      { in: 0, out: 0.5 },
      { in: 1.5, out: 2 },
    ]);
    const back = apply(cut, { type: "restore-range", shotId: "shot_b", in: 1, out: 1.5 });
    assert.deepStrictEqual(kept(back), [
      { in: 0, out: 0.5 },
      { in: 1, out: 2 },
    ]);
  });

  it("switches to another take with that take's own range", () => {
    const next = apply(base, cutRange(0.5, 1), {
      type: "use-take",
      shotId: "shot_b",
      takeId: "take_2",
    });
    const { in: start, out, removed, takeId } = next.shots[1]!;
    assert.deepStrictEqual([start, out, removed, takeId], [5, 6, [], "take_2"]);
  });

  it("keeps a caption at the same moment when its shot is split before it", () => {
    const start = (cut: CutContent) => layout(NTSC, cut).captions[0]!.start;
    const next = apply(base, {
      type: "split-shot",
      shotId: "shot_b",
      at: 0.4,
      newShotId: "shot_d",
    });
    assert.strictEqual(next.captions[0]!.shotId, "shot_d");
    // The two halves each snap to a frame.
    assert.approximately(start(next), start(base), 0.5 / 29.97);
  });
});

describe("layout", () => {
  it("snaps shots to whole frames with no gaps", () => {
    const cut = apply(
      EMPTY_CONTENT,
      shot("shot_a", 0, 0.99),
      shot("shot_b", 1, 1.51),
      shot("shot_c", 0, 0.01),
    );
    const { shots, frames, length } = layout(NTSC, cut);
    assert.strictEqual(frames, 30 + 15 + 1);
    assert.approximately(length, (46 * 1_001) / 30_000, 1e-9);
    assert.approximately(shots[1]!.start, shots[0]!.length, 1e-9);
    assert.approximately(shots[2]!.start, shots[1]!.start + shots[1]!.length, 1e-9);
  });

  it("clips items to their shot and drops what falls outside", () => {
    const cut = apply(
      base,
      caption("caption_late", "shot_a", 1.5),
      caption("caption_gone", "shot_a", 5),
    );
    assert.deepStrictEqual(
      layout(THIRTY, cut).captions.map(({ id, length }) => [id, length]),
      [
        ["caption_late", 0.5],
        ["caption_b", 1],
      ],
    );
  });

  it("captions the words that are still in the cut, at phrase ends", () => {
    const word = (text: string, start: number, endsPhrase = false) => ({
      text,
      start,
      end: start + 0.2,
      endsPhrase,
    });
    const footage = {
      mediaId: "media_v",
      words: [
        word("Oops!", 0),
        word("Okay.", 0.3, true),
        word("Not", 0.8),
        word("quite.", 1.4),
        word("Unused", 8),
      ],
      moments: [],
    };
    const cut = apply(
      EMPTY_CONTENT,
      shot("shot_b"),
      { type: "set-caption-style", style: { show: true, fromSpeech: true, size: 1 } },
      cutRange(0.75, 1.1),
    );
    assert.deepStrictEqual(
      layout(THIRTY, cut, [footage]).captions.map(({ text }) => text),
      ["Oops! Okay.", "quite."],
    );
    assert.approximately(layout(THIRTY, cut, [footage]).captions[1]!.start, 1.4 - 0.35, 0.05);
  });
});

describe("overwritten", () => {
  const edit = (set: { volume?: number; out?: number }): Change => ({
    type: "update-shot",
    shotId: "shot_a",
    set,
  });
  const stale = (proposed: Change, meanwhile: Change) =>
    !sameValue(overwritten(base, [proposed]), overwritten(apply(base, meanwhile), [proposed]));
  it("only notices edits to the same thing", () => {
    assert.isFalse(stale(edit({ volume: 0.5 }), edit({ out: 1 })));
    assert.isTrue(stale(edit({ volume: 0.5 }), edit({ volume: 0.2 })));
    assert.isTrue(stale({ type: "remove-shot", shotId: "shot_a" }, caption("caption_x", "shot_a")));
    // Two cuts of different words can both be accepted.
    assert.isFalse(stale(cutRange(0.2, 0.4), cutRange(1, 1.2)));
  });
});

describe("lockedShotDifference", () => {
  it("ignores other shots, and sees the locked shot and what sits on it", () => {
    const locked = new Set(["shot_b"]);
    const other = apply(base, { type: "remove-shot", shotId: "shot_a" });
    const text = apply(base, { type: "remove-item", id: "caption_b" });
    assert.isUndefined(lockedShotDifference(locked, base, other));
    assert.strictEqual(lockedShotDifference(locked, base, text), "shot_b");
  });
});
