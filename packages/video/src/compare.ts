/** What a cut changed, compared with another cut or with the original footage. */
import type {
  Change,
  CutContent,
  Difference,
  Footage,
  FrameRate,
  Media,
  Note,
  Range,
  Shot,
} from "@editor/video-contract/project";

import { joinRanges, keptRanges, layout, placedOn, sameValue, withoutRanges } from "./edit.ts";

export interface CompareContext {
  readonly fps: FrameRate;
  readonly media: ReadonlyArray<Media>;
  readonly footage: ReadonlyArray<Footage>;
}

type PlacedKind = "caption" | "title" | "broll" | "audio";
type PlacedItem = { readonly id: string; readonly shotId: string | null };

const noteFor = (cut: CutContent, itemId: string): Note | undefined =>
  cut.notes.find(({ about }) => "itemId" in about && about.itemId === itemId);

const placedOf = (cut: CutContent): ReadonlyArray<{ kind: PlacedKind; item: PlacedItem }> => [
  ...cut.captions.map((item) => ({ kind: "caption" as const, item })),
  ...cut.titles.map((item) => ({ kind: "title" as const, item })),
  ...cut.broll.map((item) => ({ kind: "broll" as const, item })),
  ...cut.audio.map((item) => ({ kind: "audio" as const, item })),
];

/** The change that puts an item back exactly as it is in `cut`. */
const putItem = (cut: CutContent, id: string): ReadonlyArray<Change> => {
  const caption = cut.captions.find((item) => item.id === id);
  if (caption !== undefined) return [{ type: "set-caption", caption }];
  const title = cut.titles.find((item) => item.id === id);
  if (title !== undefined) return [{ type: "set-title", title }];
  const broll = cut.broll.find((item) => item.id === id);
  if (broll !== undefined) return [{ type: "set-broll", broll }];
  const audio = cut.audio.find((item) => item.id === id);
  return audio === undefined ? [] : [{ type: "set-audio", audio }];
};

/** The nearest shot before `shot` in `cut` that `other` has too. */
const anchor = (cut: CutContent, shot: Shot, other: CutContent): string | null => {
  const ids = new Set(other.shots.map(({ id }) => id));
  return cut.shots.slice(0, cut.shots.indexOf(shot)).findLast(({ id }) => ids.has(id))?.id ?? null;
};

/** Puts a shot of `cut`, with everything on it, into `other`. */
const putShot = (cut: CutContent, shot: Shot, other: CutContent): ReadonlyArray<Change> => {
  const { id, ...settings } = shot;
  return [
    { type: "add-shot", shotId: id, ...settings, after: anchor(cut, shot, other) },
    ...placedOn(cut, id).flatMap((item) => putItem(cut, item.id)),
  ];
};

const pick = (shot: Shot, fields: ReadonlyArray<keyof Shot>) =>
  Object.fromEntries(fields.map((field) => [field, shot[field]])) as Partial<Shot>;

/** Shots that keep their order between the two lists; the others were moved. */
const inOrder = (from: ReadonlyArray<string>, to: ReadonlyArray<string>): ReadonlySet<string> => {
  const best: Array<ReadonlyArray<string>> = [];
  for (const [index, id] of to.entries()) {
    const position = from.indexOf(id);
    const longest = best
      .slice(0, index)
      .filter((chain) => from.indexOf(chain.at(-1)!) < position)
      .reduce<ReadonlyArray<string>>((a, b) => (b.length > a.length ? b : a), []);
    best.push([...longest, id]);
  }
  return new Set(best.reduce<ReadonlyArray<string>>((a, b) => (b.length > a.length ? b : a), []));
};

const SHOT_FACETS = [
  { kind: "framing", title: "Framing", fields: ["fit", "focusX", "scale", "offsetX", "opacity"] },
  { kind: "sound", title: "Sound level", fields: ["volume"] },
] as const;

/** Everything `cut` has that `base` does not have in the same way, in film order. */
export const compareCuts = (
  context: CompareContext,
  base: CutContent,
  cut: CutContent,
): ReadonlyArray<Difference> => {
  const lengths = (content: CutContent) =>
    new Map(layout(context.fps, content).shots.map(({ id, length }) => [id, length]));
  const [baseLengths, cutLengths] = [lengths(base), lengths(cut)];
  const side = (shot: Shot, of: ReadonlyMap<string, number>) => {
    const take = shot.takes.findIndex(({ id }) => id === shot.takeId);
    return {
      length: of.get(shot.id) ?? 0,
      label: shot.label,
      ...(take < 0 ? {} : { take: take + 1 }),
    };
  };
  const footageOf = ({ mediaId, in: from, out }: Shot) => ({ mediaId, in: from, out });
  const name = (shot: Shot) => shot.label || "a shot";
  const differences: Array<Difference> = [];
  const add = (
    difference: Omit<Difference, "title" | "reason">,
    itemId: string | null,
    fallback: string,
  ) => {
    const note = itemId === null ? undefined : noteFor(cut, itemId);
    differences.push({ ...difference, title: note?.title ?? fallback, reason: note?.reason ?? "" });
  };

  const baseShots = new Map(base.shots.map((shot) => [shot.id, shot]));
  const cutShots = new Map(cut.shots.map((shot) => [shot.id, shot]));
  const common = (content: CutContent) =>
    content.shots.map(({ id }) => id).filter((id) => baseShots.has(id) && cutShots.has(id));
  const settled = inOrder(common(base), common(cut));

  const gone = base.shots.filter(({ id }) => !cutShots.has(id));
  const reportGone = (after: string | null) => {
    for (const shot of gone.filter((candidate) => anchor(base, candidate, cut) === after))
      add(
        {
          id: `shot-removed:${shot.id}`,
          kind: "shot-removed",
          shotId: shot.id,
          footage: footageOf(shot),
          before: side(shot, baseLengths),
          after: null,
          lengthDelta: -(baseLengths.get(shot.id) ?? 0),
          revert: putShot(base, shot, cut),
          apply: [{ type: "remove-shot", shotId: shot.id }],
        },
        shot.id,
        `Removed ${name(shot)}`,
      );
  };

  reportGone(null);
  for (const shot of cut.shots) {
    const before = baseShots.get(shot.id);
    const facts = { shotId: shot.id, footage: footageOf(shot), after: side(shot, cutLengths) };
    if (before === undefined) {
      add(
        {
          ...facts,
          id: `shot-added:${shot.id}`,
          kind: "shot-added",
          before: null,
          lengthDelta: facts.after.length,
          revert: [{ type: "remove-shot", shotId: shot.id }],
          apply: putShot(cut, shot, base),
        },
        shot.id,
        `Added ${name(shot)}`,
      );
      continue;
    }
    const was = side(before, baseLengths);
    const set = (from: Shot, fields: ReadonlyArray<keyof Shot>): ReadonlyArray<Change> => [
      { type: "update-shot", shotId: shot.id, set: pick(from, fields) },
    ];
    const source = ["mediaId", "in", "out", "removed"] as const;
    const take = shot.takeId !== before.takeId;
    if (take || !sameValue(pick(shot, source), pick(before, source))) {
      const kind = take ? "take" : "trim";
      // The takes travel along, or the other cut may not know this one.
      const fields = take ? ([...source, "takes", "takeId"] as const) : source;
      add(
        {
          ...facts,
          id: `${kind}:${shot.id}`,
          kind,
          before: was,
          lengthDelta: facts.after.length - was.length,
          revert: set(before, fields),
          apply: set(shot, fields),
        },
        shot.id,
        take ? `Another take of ${name(shot)}` : `Trimmed ${name(shot)}`,
      );
    }
    for (const { kind, title, fields } of SHOT_FACETS)
      if (!sameValue(pick(shot, fields), pick(before, fields)))
        add(
          {
            ...facts,
            id: `${kind}:${shot.id}`,
            kind,
            before: was,
            lengthDelta: 0,
            revert: set(before, fields),
            apply: set(shot, fields),
          },
          shot.id,
          `${title} of ${name(shot)}`,
        );
    if (!settled.has(shot.id))
      add(
        {
          ...facts,
          id: `shot-moved:${shot.id}`,
          kind: "shot-moved",
          before: was,
          lengthDelta: 0,
          revert: [{ type: "move-shot", shotId: shot.id, after: anchor(base, before, cut) }],
          apply: [{ type: "move-shot", shotId: shot.id, after: anchor(cut, shot, base) }],
        },
        shot.id,
        `Moved ${name(shot)}`,
      );
    reportGone(shot.id);
  }

  // An item on a shot that was added or removed goes with that shot.
  const travels = (item: PlacedItem) =>
    item.shotId !== null && baseShots.has(item.shotId) !== cutShots.has(item.shotId);
  const [baseItems, cutItems] = [placedOf(base), placedOf(cut)];
  for (const id of new Set([...cutItems, ...baseItems].map(({ item }) => item.id))) {
    const now = cutItems.find(({ item }) => item.id === id);
    const was = baseItems.find(({ item }) => item.id === id);
    const either = (now ?? was)!;
    if (sameValue(now?.item, was?.item)) continue;
    if ((now === undefined || was === undefined) && travels(either.item)) continue;
    const text = "text" in either.item ? `“${String(either.item.text)}”` : "a clip";
    const verb = was === undefined ? "Added" : now === undefined ? "Removed" : "Changed";
    const label = { length: 0, label: text };
    add(
      {
        id: `${either.kind}:${id}`,
        kind: either.kind,
        shotId: either.item.shotId,
        before: was === undefined ? null : label,
        after: now === undefined ? null : label,
        lengthDelta: 0,
        revert: was === undefined ? [{ type: "remove-item", id }] : putItem(base, id),
        apply: now === undefined ? [{ type: "remove-item", id }] : putItem(cut, id),
      },
      id,
      `${verb} ${either.kind === "broll" ? "b-roll" : either.kind} ${text}`,
    );
  }
  const whole = { shotId: null, before: null, after: null, lengthDelta: 0 };
  if (cut.aspect !== base.aspect)
    add(
      {
        ...whole,
        id: "aspect",
        kind: "aspect",
        revert: [{ type: "set-aspect", aspect: base.aspect }],
        apply: [{ type: "set-aspect", aspect: cut.aspect }],
      },
      null,
      `${base.aspect} to ${cut.aspect}`,
    );
  if (!sameValue(cut.captionStyle, base.captionStyle))
    add(
      {
        ...whole,
        id: "caption-style",
        kind: "caption-style",
        revert: [{ type: "set-caption-style", style: base.captionStyle }],
        apply: [{ type: "set-caption-style", style: cut.captionStyle }],
      },
      null,
      "Caption style",
    );
  return differences;
};

/** Files a cut takes its picture from. Files it never uses are not part of the comparison. */
export const footageUsed = (context: CompareContext, cut: CutContent): ReadonlyArray<Media> =>
  context.media.filter(
    ({ id, kind }) => kind === "video" && cut.shots.some(({ mediaId }) => mediaId === id),
  );

const overlap = (left: Range, right: Range) =>
  Math.max(0, Math.min(left.out, right.out) - Math.max(left.in, right.in));

/** The parts of the footage that `cut` leaves out, in source order. */
export const compareWithFootage = (
  context: CompareContext,
  cut: CutContent,
): ReadonlyArray<Difference> =>
  footageUsed(context, cut).flatMap((media) => {
    const shots = cut.shots.filter(({ mediaId }) => mediaId === media.id);
    const kept = joinRanges(shots.flatMap(keptRanges));
    const notes = cut.notes.flatMap(({ title, reason, about }) =>
      "mediaId" in about && about.mediaId === media.id
        ? [{ title, reason, range: { in: about.in, out: about.out } }]
        : [],
    );
    const footage = context.footage.find(({ mediaId }) => mediaId === media.id);
    const frame = context.fps.den / context.fps.num;
    // A gap explained in parts is reviewed in those parts.
    const parts = withoutRanges({ in: 0, out: media.duration }, kept).flatMap((gap) => {
      const marks = [
        ...new Set(
          notes
            .flatMap(({ range }) => [range.in, range.out])
            .filter((at) => at > gap.in + frame && at < gap.out - frame),
        ),
      ].toSorted((left, right) => left - right);
      const edges = [gap.in, ...marks, gap.out];
      return edges.slice(1).map((out, index) => ({ in: edges[index]!, out }));
    });
    return parts
      .filter((gap) => gap.out - gap.in >= frame)
      .map((gap): Difference => {
        const note = notes
          .filter(({ range }) => overlap(range, gap) > (gap.out - gap.in) / 2)
          .toSorted((left, right) => overlap(right.range, gap) - overlap(left.range, gap))[0];
        const said = (footage?.words ?? [])
          .filter((word) => overlap({ in: word.start, out: word.end }, gap) > 0)
          .slice(0, 8)
          .map(({ text }) => text)
          .join(" ");
        const length = gap.out - gap.in;
        const milliseconds = (at: number) => Math.round(at * 1_000);
        const key = `${media.id.slice(media.id.indexOf("_") + 1)}-${milliseconds(gap.in)}-${milliseconds(gap.out)}`;
        const host = shots.find((shot) => gap.in >= shot.in && gap.out <= shot.out);
        const shotId = `shot_back-${key}`.slice(0, 69);
        const previous = shots
          .filter((shot) => shot.in <= gap.in)
          .toSorted((left, right) => right.in - left.in)[0];
        const next = shots.toSorted((left, right) => left.in - right.in)[0];
        const beforeNext = cut.shots[cut.shots.indexOf(next!) - 1]?.id ?? null;
        return {
          id: `footage-removed:${key}`,
          kind: "footage-removed",
          title: note?.title ?? (said === "" ? "Left out" : `Left out “${said}”`),
          reason: note?.reason ?? "",
          shotId: host?.id ?? null,
          footage: { mediaId: media.id, ...gap },
          before: { length, label: media.name },
          after: null,
          lengthDelta: -length,
          revert:
            host === undefined
              ? [
                  {
                    type: "add-shot",
                    shotId,
                    mediaId: media.id,
                    ...gap,
                    after: previous?.id ?? beforeNext,
                  },
                ]
              : [{ type: "restore-range", shotId: host.id, ...gap }],
          apply:
            host === undefined
              ? [{ type: "remove-shot", shotId }]
              : [{ type: "cut-range", shotId: host.id, ...gap }],
        };
      });
  });
