import type { CutSummary, CutView, ReviewItem } from "@editor/video-contract/views";
import {
  formatDuration,
  formatLength,
  formatPosition,
  shotIndexAt,
  shotName,
} from "@t3tools/client-runtime/video";
import { part, plural, T, useGT } from "gt-react";
import { CheckIcon, MergeIcon } from "lucide-react";
import { useState } from "react";
import { useStore } from "zustand";

import { useEnvironmentQuery } from "~/state/query";
import { videoEnvironment } from "~/state/video";

import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { CutPlayer } from "./CutPlayer";
import { FilmStrip } from "./FilmStrip";
import { Frame } from "./Frame";
import { PlayButton } from "./PlayerControls";
import { useBringIntoMain } from "./bringIntoMain";
import { createPlayback, seek, type PlaybackStore } from "./videoSession";
import { useVideoSession, type VideoThread } from "./videoThread";

export function CompareView({ video }: { readonly video: VideoThread }) {
  const gt = useGT();
  const { cuts } = video.project;
  const chosen = useVideoSession(video, (session) => session.compared);
  const own = video.cut?.id ?? cuts.at(-1)!.id;
  const pick = (id: string | undefined, otherwise: string) =>
    cuts.find((cut) => cut.id === id) ?? cuts.find((cut) => cut.id === otherwise) ?? cuts[0]!;
  const a = pick(chosen?.a, video.main.id);
  const b = pick(chosen?.b, own);
  const cutA = useCut(video, a);
  const cutB = useCut(video, b);
  // A plays and leads; B follows it. Both sit at the same share of their own length when dragged.
  const [playA] = useState(createPlayback);
  const [playB] = useState(createPlayback);
  const lengthA = cutA?.timeline.length ?? 0;
  const lengthB = cutB?.timeline.length ?? 0;
  const position = useStore(playA, ({ time }) =>
    lengthA === 0 ? 0 : Math.round((time / lengthA) * 1000),
  );
  const moveTo = (share: number) => {
    seek(playA, share * lengthA);
    seek(playB, share * lengthB);
  };
  const playing = useStore(playA, (state) => state.playing);
  const comparison = useEnvironmentQuery(
    a.id === b.id
      ? null
      : videoEnvironment.comparison({
          environmentId: video.environmentId,
          input: { directory: video.directory, cutId: b.id, against: a.id },
        }),
  ).data;
  const differences = comparison?.items.filter(({ state }) => state !== "rejected") ?? [];
  const marked = new Set(differences.flatMap(({ shotId }) => (shotId === null ? [] : [shotId])));
  const longest = Math.max(lengthA, lengthB);

  return (
    <div className="flex min-h-0 flex-1 flex-col px-4 pt-3">
      <div className="grid shrink-0 grid-cols-2 gap-3">
        <Side
          video={video}
          name="A"
          summary={a}
          cut={cutA}
          playback={playA}
          onPick={(id) => video.session.setState({ compared: { a: id, b: b.id } })}
        />
        <Side
          video={video}
          name="B"
          summary={b}
          cut={cutB}
          playback={playB}
          onPick={(id) => video.session.setState({ compared: { a: a.id, b: id } })}
        />
      </div>
      <div className="flex shrink-0 items-center gap-3 border-b py-3">
        <span
          className="contents"
          onClickCapture={(event) => {
            event.stopPropagation();
            playA.setState({ playing: !playing });
            playB.setState({ playing: !playing });
          }}
        >
          <PlayButton playback={playA} label={gt`Play both`} />
        </span>
        <input
          type="range"
          dir="ltr"
          min={0}
          max={1000}
          value={position}
          aria-label={gt`Position in both cuts`}
          className="h-4 min-w-0 flex-1 accent-foreground"
          onChange={(event) => moveTo(Number(event.currentTarget.value) / 1000)}
        />
        <span className="w-9 text-end text-muted-foreground text-xs tabular-nums">
          {Math.round(position / 10)}%
        </span>
      </div>
      <div className="flex shrink-0 flex-col gap-1.5 pt-3 pb-0.5" aria-hidden>
        {[
          { name: "A", cut: cutA },
          { name: "B", cut: cutB },
        ].map(({ name, cut }) => (
          <div key={name} className="flex items-center gap-2">
            <Letter>{name}</Letter>
            {cut === null ? (
              <span className="h-9" />
            ) : (
              <FilmStrip
                folder={video}
                project={video.project}
                cut={cut}
                scale={longest}
                marked={marked}
                className="h-9 rounded-md"
              />
            )}
          </div>
        ))}
      </div>
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="grid grid-cols-[minmax(0,1fr)_5.5rem_5.5rem] items-center gap-2 px-1 pt-2.5 pb-1.5 text-muted-foreground text-xs">
          <b className="font-semibold text-foreground">
            {gt`${plural(
              { count: differences.length },
              {
                one: part`${{ count: differences.length }} difference`,
                other: part`${{ count: differences.length }} differences`,
              },
            )}`}
          </b>
          <span className="text-end">A</span>
          <span className="text-end">B</span>
        </div>
        <ul className="min-h-0 flex-1 overflow-y-auto pb-3">
          {differences.map((item) => (
            <DifferenceRow
              key={item.id}
              video={video}
              item={item}
              cuts={[cutA, cutB]}
              onOpen={() => {
                for (const [cut, playback] of [
                  [cutA, playA],
                  [cutB, playB],
                ] as const) {
                  const placed = cut?.timeline.shots.find(({ id }) => id === item.shotId);
                  if (placed !== undefined) seek(playback, placed.start);
                }
              }}
            />
          ))}
          {differences.length > 0 ? null : (
            <li className="px-1 py-3 text-muted-foreground text-xs">
              <T>These two cuts are the same.</T>
            </li>
          )}
        </ul>
      </div>
    </div>
  );
}

const useCut = (video: VideoThread, { id }: CutSummary) =>
  useEnvironmentQuery(
    videoEnvironment.cut({
      environmentId: video.environmentId,
      input: { directory: video.directory, cutId: id },
    }),
  ).data;

function Letter({ children }: { readonly children: string }) {
  return (
    <span className="grid size-5 shrink-0 place-items-center rounded-sm bg-accent font-bold text-xs">
      {children}
    </span>
  );
}

function Side(props: {
  readonly video: VideoThread;
  readonly name: "A" | "B";
  readonly summary: CutSummary;
  readonly cut: CutView | null;
  readonly playback: PlaybackStore;
  readonly onPick: (cutId: string) => void;
}) {
  const { video, name, summary, cut, playback } = props;
  const gt = useGT();
  const bring = useBringIntoMain(video);
  const second = useStore(playback, ({ time }) => Math.floor(time));
  const placed = cut?.timeline.shots[shotIndexAt(cut.timeline.shots, second)];
  const shot = cut?.content.shots.find(({ id }) => id === placed?.id);
  const title =
    shot === undefined
      ? ""
      : shotName(shot, video.project.media.find(({ id }) => id === shot.mediaId)?.name ?? "");
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex items-center gap-2 text-xs">
        <Letter>{name}</Letter>
        <div className="min-w-0 flex-1">
          <Select
            value={summary.id}
            onValueChange={(value) => {
              if (value !== null) props.onPick(value);
            }}
          >
            <SelectTrigger size="sm" className="w-full min-w-0" aria-label={gt`Cut ${{ name }}`}>
              <SelectValue>{summary.name}</SelectValue>
            </SelectTrigger>
            <SelectPopup alignItemWithTrigger={false}>
              {video.project.cuts.map((item) => (
                <SelectItem key={item.id} value={item.id}>
                  {item.name}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
        <span className="text-muted-foreground tabular-nums">{formatLength(summary.length)}</span>
      </div>
      {cut === null ? (
        <div className="aspect-video max-h-95 rounded-lg bg-muted" />
      ) : (
        <CutPlayer
          folder={video}
          project={video.project}
          cut={cut}
          playback={playback}
          label={summary.name}
          className="aspect-video max-h-95 w-full"
        />
      )}
      <p className="truncate text-muted-foreground text-xs tabular-nums" dir="auto">
        {gt`${{ shot: title }} · ${{ time: formatPosition(second) }} of ${{ length: formatLength(summary.length) }}`}
      </p>
      {summary.id === video.main.id ? (
        <InMain>{gt`This is the main cut`}</InMain>
      ) : summary.inMain ? (
        <InMain>{gt`In Main`}</InMain>
      ) : (
        <Button
          size="sm"
          variant="outline"
          disabled={!video.canEdit || summary.shotCount === 0}
          onClick={() => bring(summary)}
        >
          <MergeIcon />
          {gt`Bring ${{ name }} into Main`}
        </Button>
      )}
    </div>
  );
}

export function InMain({ children }: { readonly children: string }) {
  return (
    <span className="inline-flex h-7 items-center gap-1 whitespace-nowrap font-medium text-success-foreground text-xs">
      <CheckIcon className="size-3.5" />
      {children}
    </span>
  );
}

function DifferenceRow(props: {
  readonly video: VideoThread;
  readonly item: ReviewItem;
  readonly cuts: ReadonlyArray<CutView | null>;
  readonly onOpen: () => void;
}) {
  const { item, video } = props;
  const gt = useGT();
  const shot = props.cuts
    .flatMap((cut) => cut?.content.shots ?? [])
    .find(({ id }) => id === item.shotId);
  const mediaId = item.footage?.mediaId ?? shot?.mediaId;
  const cell = (side: ReviewItem["before"]) =>
    side === null
      ? gt`not in`
      : item.kind === "take" && side.take !== undefined
        ? gt`take ${{ number: side.take }}`
        : formatDuration(side.length);
  return (
    <li>
      <button
        type="button"
        className="grid w-full cursor-pointer grid-cols-[3.25rem_minmax(0,1fr)_5.5rem_5.5rem] items-center gap-2 rounded-lg p-1 text-start text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        onClick={props.onOpen}
      >
        <Frame
          folder={video}
          media={video.project.media.find(({ id }) => id === mediaId)}
          at={item.footage?.in ?? shot?.in ?? 0}
          className="h-7.5 rounded-sm"
        />
        <b className="truncate font-medium text-sm" dir="auto">
          {item.title}
        </b>
        <span className="text-end text-muted-foreground tabular-nums">{cell(item.before)}</span>
        <span className="text-end text-muted-foreground tabular-nums">{cell(item.after)}</span>
      </button>
    </li>
  );
}
