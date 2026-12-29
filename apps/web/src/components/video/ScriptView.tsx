import {
  changesForWords,
  filmTimeOf,
  formatDuration,
  formatPosition,
  selectionLength,
  wordsAsText,
  type ShotWord,
} from "@t3tools/client-runtime/video";
import { part, plural, T, useGT } from "gt-react";
import { LockIcon, XIcon } from "lucide-react";
import type { KeyboardEvent } from "react";

import { cn } from "~/lib/utils";

import { Button } from "../ui/button";
import { Kbd } from "../ui/kbd";
import { CutPlayer } from "./CutPlayer";
import { useCutShots, type CutShot } from "./cutShots";
import { Frame } from "./Frame";
import { IconAction, Transport } from "./PlayerControls";
import { useCurrentShot, type CutViewProps } from "./PreviewView";
import { seek, type SelectedWords } from "./videoSession";
import { mentionInComposer, usePlayback, useVideoActions, useVideoSession } from "./videoThread";

export function ScriptView(props: CutViewProps) {
  const { video, cut } = props;
  const gt = useGT();
  const actions = useVideoActions(video);
  // Words are picked in the cut as it is; what a proposal would take out is struck through.
  const base = useCutShots(video, video.project, video.cut);
  const { index, current } = useCurrentShot(props);
  const selected = useVideoSession(video, (session) => session.words);
  const focusFrom = selected ?? firstWord(base);
  const picked = selectionOf(base, selected);

  const select = (words: SelectedWords | null) =>
    video.session.setState({ words, shotId: null, range: null });
  const cutWords = () => {
    if (picked === null || picked.item.lock !== undefined || !video.canEdit) return;
    const { changes, restores } = changesForWords([picked]);
    const said = wordsAsText(picked.words);
    void actions
      .edit(
        cut.id,
        restores ? gt`Put back “${{ words: said }}”` : gt`Cut “${{ words: said }}”`,
        changes,
      )
      .then((done) => {
        if (done !== null) select(null);
      });
  };
  const askAgent = () => {
    if (picked === null) return;
    const [first, last] = [picked.words[0]!, picked.words.at(-1)!];
    mentionInComposer(video, {
      mediaId: picked.mediaId,
      range: { in: first.start, out: last.end },
      shotId: picked.shotId,
      words: wordsAsText(picked.words),
    });
    select(null);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    const at = target.dataset.word?.split(":");
    if (at === undefined || event.metaKey || event.ctrlKey || event.altKey) return;
    const [shotId, place] = [at[0]!, Number(at[1])];
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (step !== 0) {
      const next = neighbour(base, shotId, place, step, event.shiftKey);
      if (next === null) return;
      event.preventDefault();
      select(
        event.shiftKey && selected?.shotId === shotId
          ? { ...selected, to: next.index }
          : { shotId: next.shotId, from: next.index, to: next.index },
      );
      event.currentTarget
        .querySelector<HTMLElement>(`[data-word="${next.shotId}:${next.index}"]`)
        ?.focus();
    } else if (event.key === " ") {
      select({ shotId, from: place, to: place });
    } else if (event.key === "Delete" || event.key === "Backspace") {
      cutWords();
    } else if (event.key === "Enter") {
      askAgent();
    } else if (event.key === "Escape" && selected !== null) {
      select(null);
    } else {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  };

  const speaks = base.some(({ words }) => words.length > 0);
  return (
    <div className="relative flex min-h-0 flex-1 flex-col" onKeyDown={onKeyDown}>
      <div className="@container shrink-0 border-b">
        <div className="flex gap-4 px-4 py-3">
          <CutPlayer
            folder={video}
            project={video.project}
            cut={cut}
            playback={video.playback}
            label={cut.name}
            className="h-34 w-60 shrink-0 @xl:h-42 @xl:w-75"
          />
          <div className="flex min-w-0 flex-1 flex-col">
            <b className="truncate font-semibold text-sm" dir="auto">
              {current?.name}
            </b>
            <span className="text-muted-foreground text-xs tabular-nums">
              {gt`Shot ${{ number: index + 1 }} of ${{ total: props.shots.length }}`}
            </span>
            <Transport
              video={video}
              cut={cut}
              proposed={props.proposed}
              hasSpeech={speaks}
              className="my-2 flex-wrap gap-y-1.5"
            />
            <p className="mt-auto text-muted-foreground text-xs">
              <T>Click a word, then Shift-click to extend. Delete cuts, Enter asks the agent.</T>
            </p>
          </div>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-1 pb-16">
        {base.map((item) => (
          <Paragraph
            key={item.id}
            props={props}
            item={item}
            current={current?.id === item.id}
            selected={selected?.shotId === item.id ? selected : null}
            tabStop={focusFrom?.shotId === item.id ? focusFrom.to : null}
            proposedWords={props.shots.find(({ id }) => id === item.id)?.words ?? null}
            onSelect={select}
          />
        ))}
        {speaks ? null : (
          <p className="p-2 text-muted-foreground text-sm">
            <T>No transcript yet. Ask the agent to transcribe the footage to edit by its words.</T>
          </p>
        )}
      </div>
      {picked === null ? null : (
        <div
          role="toolbar"
          aria-label={gt`Selected words`}
          className="absolute inset-x-4 bottom-3 flex items-center gap-2 rounded-xl border border-info/60 bg-popover py-1.5 ps-3.5 pe-2 text-xs shadow-lg"
        >
          <span className="tabular-nums">
            {gt`${plural(
              { count: picked.words.length },
              {
                one: part`${{ count: picked.words.length }} word`,
                other: part`${{ count: picked.words.length }} words`,
              },
            )}`}
            {" · "}
            {formatDuration(selectionLength([picked]))}
          </span>
          <span className="flex-1" />
          {picked.item.lock === undefined ? null : <LockedMark />}
          <Button
            size="sm"
            variant="outline"
            disabled={picked.item.lock !== undefined || !video.canEdit}
            onClick={cutWords}
          >
            {picked.words.every(({ kept }) => !kept) ? gt`Put back` : gt`Cut`}
            <Kbd>⌫</Kbd>
          </Button>
          <Button size="sm" onClick={askAgent}>
            {gt`Ask agent`}
            <Kbd>↵</Kbd>
          </Button>
          <IconAction label={gt`Clear selection`} onClick={() => select(null)}>
            <XIcon />
          </IconAction>
        </div>
      )}
    </div>
  );
}

export function LockedMark() {
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap text-muted-foreground text-xs">
      <LockIcon className="size-3" />
      <T>Locked</T>
    </span>
  );
}

function Paragraph({
  props,
  item,
  ...row
}: {
  readonly props: CutViewProps;
  readonly item: CutShot;
  readonly current: boolean;
  readonly selected: SelectedWords | null;
  readonly tabStop: number | null;
  /** The shot's words with the shown proposals; null when they drop the shot. */
  readonly proposedWords: ReadonlyArray<ShotWord> | null;
  readonly onSelect: (words: SelectedWords) => void;
}) {
  const { video } = props;
  const gt = useGT();
  const spoken = usePlayback(video, ({ time }) => {
    if (time < item.placed.start || time >= item.placed.start + item.placed.length) return null;
    return (
      item.words.findLast(({ start, kept }) => kept && filmTimeOf(item.placed, start) <= time)
        ?.index ?? null
    );
  });
  const [low, high] =
    row.selected === null
      ? [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]
      : [
          Math.min(row.selected.from, row.selected.to),
          Math.max(row.selected.from, row.selected.to),
        ];
  const staying = new Set(
    (row.proposedWords ?? []).filter(({ kept }) => kept).map(({ index }) => index),
  );
  return (
    <section className={cn("flex gap-3 rounded-lg px-2 py-2.5", row.current && "bg-accent")}>
      <div className="flex shrink-0 flex-col items-center gap-0.5 text-2xs text-muted-foreground tabular-nums">
        <button
          type="button"
          aria-label={gt`Go to ${{ shot: item.name }}`}
          className="cursor-pointer rounded-md outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          onClick={() => seek(video.playback, item.placed.start)}
        >
          <Frame
            folder={video}
            media={item.media}
            at={item.placed.pieces[0]?.in ?? item.shot.in}
            focusX={item.shot.focusX}
            className="h-9 w-16 rounded-md"
          />
        </button>
        {formatPosition(item.placed.start)}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 text-xs">
          <b className="min-w-0 truncate font-semibold" dir="auto">
            {item.name}
          </b>
          {item.lock === undefined ? null : <LockedMark />}
          <span className="flex-1" />
          <span className="text-muted-foreground tabular-nums">
            {formatDuration(item.placed.length)}
          </span>
        </div>
        {item.words.length === 0 ? (
          <p className="text-sm text-muted-foreground leading-loose">{gt`No speech in this shot`}</p>
        ) : (
          <p className="select-none text-base leading-8" dir="auto">
            {item.words.map((word) => {
              const isSelected = word.index >= low && word.index <= high;
              return (
                <span key={word.index}>
                  <span
                    role="button"
                    tabIndex={row.tabStop === word.index ? 0 : -1}
                    aria-pressed={isSelected}
                    data-word={`${item.id}:${word.index}`}
                    className={cn(
                      "cursor-pointer rounded-sm px-px outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                      !word.kept && "text-muted-foreground line-through",
                      word.kept &&
                        props.proposed &&
                        !staying.has(word.index) &&
                        "bg-proposal/15 text-proposal-foreground line-through",
                      isSelected && "bg-info/30 hover:bg-info/35",
                      spoken === word.index && "border-current border-b-2",
                    )}
                    onClick={(event) => {
                      event.currentTarget.focus();
                      row.onSelect(
                        event.shiftKey && row.selected !== null
                          ? { ...row.selected, to: word.index }
                          : { shotId: item.id, from: word.index, to: word.index },
                      );
                      if (word.kept && !event.shiftKey) {
                        seek(video.playback, filmTimeOf(item.placed, word.start));
                      }
                    }}
                  >
                    {word.text.trim()}
                  </span>{" "}
                </span>
              );
            })}
          </p>
        )}
      </div>
    </section>
  );
}

function firstWord(shots: ReadonlyArray<CutShot>): SelectedWords | null {
  const item = shots.find(({ words }) => words.length > 0);
  const word = item?.words[0];
  return item === undefined || word === undefined
    ? null
    : { shotId: item.id, from: word.index, to: word.index };
}

function selectionOf(shots: ReadonlyArray<CutShot>, selected: SelectedWords | null) {
  const item = shots.find(({ id }) => id === selected?.shotId);
  if (item === undefined || selected === null) return null;
  const low = Math.min(selected.from, selected.to);
  const high = Math.max(selected.from, selected.to);
  const words = item.words.filter(({ index }) => index >= low && index <= high);
  return words.length === 0 ? null : { item, shotId: item.id, mediaId: item.shot.mediaId, words };
}

function neighbour(
  shots: ReadonlyArray<CutShot>,
  shotId: string,
  place: number,
  step: 1 | -1 | number,
  sameShot: boolean,
) {
  const words = shots.flatMap((item) =>
    item.words.map(({ index }) => ({ shotId: item.id, index })),
  );
  const at = words.findIndex((word) => word.shotId === shotId && word.index === place);
  const next = at < 0 ? undefined : words[at + step];
  return next === undefined || (sameShot && next.shotId !== shotId) ? null : next;
}
