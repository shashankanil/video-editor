import { describe, expect, it } from "vite-plus/test";

import {
  changesForWords,
  cutStatus,
  filmTimeOf,
  parseVideoMention,
  placeVideoCards,
  sourceTimeAt,
  type VideoCard,
  videoCardsOf,
  videoMentionPath,
} from "./video.ts";

const at = (minute: number) => `2026-01-01T00:${String(minute).padStart(2, "0")}:00.000Z`;
const word = (index: number, kept: boolean) => ({
  text: `word${index}`,
  start: index,
  end: index + 0.5,
  index,
  kept,
});

describe("words", () => {
  it("cuts a selection that still has kept words, and restores one that is all cut", () => {
    const select = (...kept: ReadonlyArray<boolean>) => [
      { shotId: "shot_a", mediaId: "media_a", words: kept.map((is, index) => word(index, is)) },
    ];
    expect(changesForWords(select(true, false))).toEqual({
      restores: false,
      changes: [{ type: "cut-range", shotId: "shot_a", in: 0, out: 1.5 }],
    });
    expect(changesForWords(select(false, false)).changes[0]?.type).toBe("restore-range");
  });

  it("finds a moment of the film in the footage across a cut, and back", () => {
    const shot = {
      id: "shot_a",
      start: 10,
      length: 5,
      pieces: [
        { in: 0, out: 2, start: 10, length: 2 },
        { in: 6, out: 9, start: 12, length: 3 },
      ],
    };
    expect(sourceTimeAt(shot, 11)).toBe(1);
    expect(sourceTimeAt(shot, 13)).toBe(7);
    expect(filmTimeOf(shot, 7)).toBe(13);
    // Taken out: the film goes on with what follows it.
    expect(filmTimeOf(shot, 4)).toBe(12);
  });
});

it("reads back every part of a mention, whatever was said", () => {
  const path = videoMentionPath({
    path: "film/media/talk.mp4",
    range: { in: 1.234, out: 5 },
    shotId: "shot_a",
    words: "R&D #1 / the rest",
  });
  expect(parseVideoMention(path)).toEqual({
    path: "film/media/talk.mp4",
    range: { in: 1.23, out: 5 },
    shotId: "shot_a",
    words: "R D 1 the rest",
  });
});

describe("cards", () => {
  const cards = videoCardsOf({
    cut: { id: "cut_a", inMain: false },
    mainId: "main",
    versions: [
      { id: 4, at: at(12), by: { kind: "agent", threadId: "thread" } },
      { id: 3, at: at(4), by: { kind: "user" } },
      { id: 2, at: at(3), by: { kind: "agent", threadId: "thread" } },
      { id: 1, at: at(2), by: { kind: "agent", threadId: "thread" } },
    ],
    mainVersions: [],
    proposals: [{ id: "proposal_a", at: at(5) }],
    jobs: [],
  });
  const shown = (working: boolean) =>
    [...placeVideoCards({ messagesAt: [at(1), at(10)], cards, working })].map(
      ([message, placed]) => [
        message,
        placed.map(({ type, ref, live }: VideoCard) => `${type} ${ref}${live ? " live" : ""}`),
      ],
    );

  it("shows one cut for each message, and only the newest one as it is now", () => {
    expect(shown(false)).toEqual([
      [0, ["cut 2", "proposal proposal_a"]],
      [1, ["cut 4 live"]],
    ]);
  });

  it("keeps the last finished cut live while the agent works on the next", () => {
    expect(shown(true)).toEqual([[0, ["cut 2 live", "proposal proposal_a"]]]);
  });
});

it("says a thread needs the user before anything else, and is done only once in Main", () => {
  const cut = {
    hasQuestion: false,
    pendingProposals: 0,
    inMain: false,
    shotCount: 2,
    canUndo: true,
  };
  const idle = { working: false, waiting: false };
  expect(cutStatus({ ...cut, hasQuestion: true, pendingProposals: 1 }, idle)).toBe("needs-you");
  expect(cutStatus({ ...cut, pendingProposals: 1 }, { ...idle, working: true })).toBe("working");
  expect(cutStatus(cut, idle)).toBe("review");
  expect(cutStatus({ ...cut, inMain: true }, idle)).toBe("done");
  // A cut nobody has touched is the same as Main without being finished.
  expect(cutStatus({ ...cut, inMain: true, canUndo: false }, idle)).toBeNull();
});
