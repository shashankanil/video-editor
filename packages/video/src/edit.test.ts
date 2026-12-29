import { assert, describe, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import {
  applyChanges,
  EditError,
  type EditContext,
  layout,
  lockedShotDifference,
  overwritten,
  sameValue,
} from "./edit.ts";
import { type Change, type Cut, EMPTY_CUT, type Media } from "./model.ts";

const video: Media = {
  id: "media_v",
  kind: "video",
  name: "clip.mp4",
  file: "media/clip.mp4",
  bytes: 1,
  duration: 10,
  hasAudio: true,
};
const context = (...locked: ReadonlyArray<string>): EditContext => ({
  media: [video],
  lockedShotIds: new Set(locked),
});
const shot = (id: string, start = 0, end = 2): Change => ({
  type: "add-shot",
  shotId: id,
  mediaId: "media_v",
  in: start,
  out: end,
});
const caption = (id: string, shotId: string | null, start = 0): Change => ({
  type: "set-caption",
  caption: { id, shotId, start, duration: 1, text: id, position: "bottom" },
});
const base = applyChanges(context(), EMPTY_CUT, [
  shot("shot_a"),
  shot("shot_b"),
  shot("shot_c"),
  caption("caption_b", "shot_b", 0.5),
]);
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
const order = (cut: Cut) => cut.shots.map(({ id }) => id);

describe("applyChanges", () => {
  it.each<Change>([
    { type: "update-shot", shotId: "shot_b", set: { out: 1 } },
    { type: "move-shot", shotId: "shot_b", after: null },
    { type: "split-shot", shotId: "shot_b", at: 1, newShotId: "shot_d" },
    { type: "remove-shot", shotId: "shot_b" },
    caption("caption_new", "shot_b"),
    // Moving the caption off the shot changes how the shot looks too.
    caption("caption_b", "shot_a"),
    { type: "remove-caption", id: "caption_b" },
  ])("refuses $type on a locked shot", (change) => {
    assert.strictEqual(
      codeOf(() => applyChanges(context("shot_b"), base, [change])),
      "shot_locked",
    );
    assert.strictEqual(
      codeOf(() => applyChanges(context(), base, [change])),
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

  it("refuses a range outside the source", () => {
    assert.strictEqual(
      codeOf(() => applyChanges(context(), base, [shot("shot_d", 9, 11)])),
      "invalid_change",
    );
    assert.strictEqual(
      codeOf(() =>
        applyChanges(context(), base, [{ type: "update-shot", shotId: "shot_a", set: { in: 3 } }]),
      ),
      "invalid_change",
    );
  });

  it("keeps a caption at the same moment when its shot is split before it", () => {
    const start = (cut: Cut) => layout(canvas, cut).captions[0]!.start;
    const next = applyChanges(context(), base, [
      { type: "split-shot", shotId: "shot_b", at: 0.4, newShotId: "shot_d" },
    ]);
    assert.strictEqual(next.captions[0]!.shotId, "shot_d");
    // The two halves each snap to a frame.
    assert.approximately(start(next), start(base), 0.5 / 29.97);
  });
});

const canvas = { width: 320, height: 180, fps: { num: 30_000, den: 1_001 } };

describe("layout", () => {
  it("snaps shots to whole frames with no gaps", () => {
    const cut = applyChanges(context(), EMPTY_CUT, [
      shot("shot_a", 0, 0.99),
      shot("shot_b", 1, 1.51),
      shot("shot_c", 0, 0.001),
    ]);
    const { shots, frames, duration } = layout(canvas, cut);
    assert.strictEqual(frames, 30 + 15 + 1);
    assert.approximately(duration, (46 * 1_001) / 30_000, 1e-9);
    assert.approximately(shots[1]!.start, shots[0]!.duration, 1e-9);
    assert.approximately(shots[2]!.start, shots[1]!.start + shots[1]!.duration, 1e-9);
  });

  it("clips items to their shot and drops what falls outside", () => {
    const cut = applyChanges(context(), base, [
      caption("caption_late", "shot_a", 1.5),
      caption("caption_gone", "shot_a", 5),
    ]);
    const captions = layout({ ...canvas, fps: { num: 30, den: 1 } }, cut).captions;
    assert.deepStrictEqual(
      captions.map(({ item, duration }) => [item.id, duration]),
      [
        ["caption_b", 1],
        ["caption_late", 0.5],
      ],
    );
  });
});

describe("overwritten", () => {
  const edit = (set: { volume?: number; out?: number }): Change => ({
    type: "update-shot",
    shotId: "shot_a",
    set,
  });
  const stale = (proposed: Change, meanwhile: Change) =>
    !sameValue(
      overwritten(base, [proposed]),
      overwritten(applyChanges(context(), base, [meanwhile]), [proposed]),
    );
  it("only notices edits to the same field", () => {
    assert.isFalse(stale(edit({ volume: 0.5 }), edit({ out: 1 })));
    assert.isTrue(stale(edit({ volume: 0.5 }), edit({ volume: 0.2 })));
    assert.isTrue(stale({ type: "remove-shot", shotId: "shot_a" }, caption("caption_x", "shot_a")));
  });
});

describe("lockedShotDifference", () => {
  it("ignores other shots, and sees the locked shot and what sits on it", () => {
    const locked = new Set(["shot_b"]);
    const other = applyChanges(context(), base, [{ type: "remove-shot", shotId: "shot_a" }]);
    const text = applyChanges(context(), base, [{ type: "remove-caption", id: "caption_b" }]);
    assert.isUndefined(lockedShotDifference(locked, base, other));
    assert.strictEqual(lockedShotDifference(locked, base, text), "shot_b");
  });
});
