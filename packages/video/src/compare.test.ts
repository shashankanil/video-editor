import {
  type Change,
  type CutContent,
  EMPTY_CONTENT,
  type Media,
} from "@editor/video-contract/project";
import { assert, describe, it } from "@effect/vitest";

import { type CompareContext, compareCuts, compareWithFootage } from "./compare.ts";
import { applyChanges, layout, sameValue } from "./edit.ts";

const master: Media = {
  id: "media_m",
  kind: "video",
  name: "master.mp4",
  file: "media/master.mp4",
  bytes: 1,
  duration: 60,
  hasAudio: true,
};
const context: CompareContext = {
  fps: { num: 30, den: 1 },
  media: [master],
  footage: [{ mediaId: "media_m", words: [{ text: "Hello", start: 31, end: 32 }], moments: [] }],
};
const apply = (cut: CutContent, changes: ReadonlyArray<Change>) =>
  applyChanges({ media: [master], lockedShotIds: new Set() }, cut, changes);
const shot = (id: string, start: number, end: number, more = {}): Change => ({
  type: "add-shot",
  shotId: id,
  mediaId: "media_m",
  in: start,
  out: end,
  ...more,
});
const base = apply(EMPTY_CONTENT, [
  shot("shot_a", 0, 10, {
    takes: [{ id: "take_2", mediaId: "media_m", in: 40, out: 45, note: "" }],
  }),
  shot("shot_b", 10, 20),
  shot("shot_c", 20, 30),
  shot("shot_d", 30, 40),
  {
    type: "set-title",
    title: {
      id: "title_b",
      shotId: "shot_b",
      start: 0,
      length: 2,
      text: "Name",
      subtitle: "",
      style: "center",
    },
  },
]);
const edits: ReadonlyArray<Change> = [
  { type: "use-take", shotId: "shot_a", takeId: "take_2" },
  { type: "remove-shot", shotId: "shot_b" },
  { type: "cut-range", shotId: "shot_c", in: 22, out: 25 },
  { type: "update-shot", shotId: "shot_c", set: { focusX: 0.2, volume: 0.5 } },
  { type: "move-shot", shotId: "shot_d", after: null },
  { type: "set-aspect", aspect: "9:16" },
  shot("shot_e", 50, 55),
];
const film = ({ notes: _notes, ...content }: CutContent) => content;
const lengthOf = (cut: CutContent) => layout(context.fps, cut).length;

describe("compareCuts", () => {
  const cut = apply(base, edits);
  const differences = compareCuts(context, base, cut);

  it("names each kind of change once, in film order", () => {
    assert.deepStrictEqual(
      differences.map(({ id }) => id),
      [
        "shot-moved:shot_d",
        "take:shot_a",
        "shot-removed:shot_b",
        "trim:shot_c",
        "framing:shot_c",
        "sound:shot_c",
        "shot-added:shot_e",
        "aspect",
      ],
    );
  });

  it("says how much each change adds, and together that is the whole difference", () => {
    const deltas = Object.fromEntries(differences.map(({ id, lengthDelta }) => [id, lengthDelta]));
    assert.approximately(deltas["trim:shot_c"]!, -3, 0.05);
    assert.approximately(deltas["take:shot_a"]!, -5, 0.05);
    const sum = differences.reduce((total, { lengthDelta }) => total + lengthDelta, 0);
    assert.approximately(sum, lengthOf(cut) - lengthOf(base), 0.001);
  });

  it("gives changes that lead from one cut to the other and back", () => {
    const back = differences.reduce((content, { revert }) => apply(content, revert), cut);
    assert.isTrue(sameValue(film(back), film(base)), "reverting everything gives the base");
    const forth = differences.reduce((content, { apply: redo }) => apply(content, redo), base);
    assert.isTrue(sameValue(film(forth), film(cut)), "applying everything gives the cut");
  });

  it("finds nothing between equal cuts", () => {
    assert.deepStrictEqual(compareCuts(context, cut, cut), []);
  });
});

describe("compareWithFootage", () => {
  const cut = apply(EMPTY_CONTENT, [
    shot("shot_a", 5, 10),
    shot("shot_b", 20, 30, { removed: [{ in: 22, out: 24 }] }),
    shot("shot_c", 40, 60),
    {
      type: "set-note",
      note: {
        title: "Skip the lead-in",
        reason: "Black frames",
        about: { mediaId: "media_m", in: 0, out: 5 },
      },
    },
    {
      type: "set-note",
      note: { title: "First half", reason: "", about: { mediaId: "media_m", in: 10, out: 15 } },
    },
  ]);
  const removed = compareWithFootage(context, cut);

  it("lists what was left out with its reason, splitting a gap explained in parts", () => {
    assert.deepStrictEqual(
      removed.map(({ title, lengthDelta }) => [title, lengthDelta]),
      [
        ["Skip the lead-in", -5],
        ["First half", -5],
        ["Left out", -5],
        ["Left out", -2],
        ["Left out “Hello”", -10],
      ],
    );
  });

  it("puts any one of them back where it belongs in the film", () => {
    for (const { revert, apply: again, lengthDelta } of removed) {
      const back = apply(cut, revert);
      assert.approximately(lengthOf(back), lengthOf(cut) - lengthDelta, 0.05);
      const starts = back.shots.map((one) => one.in);
      assert.deepStrictEqual(
        starts,
        starts.toSorted((left, right) => left - right),
      );
      assert.approximately(lengthOf(apply(back, again)), lengthOf(cut), 0.05);
    }
  });
});
