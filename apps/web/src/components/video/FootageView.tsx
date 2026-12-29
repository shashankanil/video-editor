import type { Footage, Media } from "@editor/video-contract/project";
import {
  formatDuration,
  formatLength,
  formatPosition,
  searchFootage,
  shotIndexAt,
} from "@t3tools/client-runtime/video";
import { part, plural, T, useGT } from "gt-react";
import { AtSignIcon, AudioLinesIcon, PlusIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { useFootage } from "~/state/video";

import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Frame } from "./Frame";
import type { CutViewProps } from "./PreviewView";
import { seek } from "./videoSession";
import { mentionInComposer, useVideoActions, useVideoSession } from "./videoThread";

/** B-roll added by hand runs this long, or to the end of its shot. */
const BROLL_SECONDS = 4;
const MOST_MOMENTS = 80;

/** Finds footage by file name, by what is said, and by what an agent described. */
export function FootageView(props: CutViewProps & { readonly narrow?: boolean }) {
  const { video, cut, narrow } = props;
  const gt = useGT();
  const actions = useVideoActions(video);
  const query = useVideoSession(video, (session) => session.footageQuery);
  const { media } = video.project;
  const footage = useFootage(
    video,
    media.filter(({ kind }) => kind !== "image").map(({ id }) => id),
  );
  const terms = query.trim().toLocaleLowerCase();
  const files = media.filter(({ name }) =>
    terms.split(/\s+/).every((term) => name.toLocaleLowerCase().includes(term)),
  );
  const found = momentsOf(media, footage, terms);
  const shown = found.slice(0, MOST_MOMENTS);

  const placeAtPlayhead = (item: Media, from: number) => {
    const { time } = video.playback.getState();
    const placed = cut.timeline.shots[shotIndexAt(cut.timeline.shots, time)];
    if (placed === undefined) return;
    const start = Math.max(0, Math.min(time, placed.start + placed.length - 0.2) - placed.start);
    const room = Math.min(BROLL_SECONDS, placed.length - start);
    const out = item.kind === "video" ? Math.min(item.duration, from + room) : from + room;
    void actions.edit(cut.id, gt`Lay ${{ clip: item.name }} over the picture`, [
      {
        type: "set-broll",
        broll: { shotId: placed.id, start, mediaId: item.id, in: from, out },
      },
    ]);
  };
  const buttons = (item: Media, range?: { readonly in: number; readonly out: number }) => (
    <span className="flex gap-1.5">
      {item.kind === "audio" ? null : (
        <SharedTooltipTrigger
          label={gt`Lay over the cut at the playhead`}
          render={
            <Button
              size="xs"
              variant="outline"
              disabled={!video.canEdit || cut.timeline.shots.length === 0}
              onClick={() => placeAtPlayhead(item, range?.in ?? 0)}
            >
              <PlusIcon />
              <T>At playhead</T>
            </Button>
          }
        />
      )}
      <SharedTooltipTrigger
        label={gt`Add to message`}
        render={
          <Button
            size="icon-xs"
            variant="outline"
            aria-label={gt`Add ${{ clip: item.name }} to message`}
            onClick={() =>
              mentionInComposer(video, {
                mediaId: item.id,
                ...(range === undefined ? {} : { range }),
              })
            }
          >
            <AtSignIcon />
          </Button>
        }
      />
    </span>
  );

  return (
    <div
      className={cn("min-h-0 flex-1 overflow-y-auto", narrow ? "px-3 py-2.5" : "px-4 pt-2.5 pb-4")}
    >
      <Input
        type="search"
        size="sm"
        value={query}
        placeholder={gt`Search names and what is said`}
        aria-label={gt`Search footage`}
        onChange={(event) => video.session.setState({ footageQuery: event.currentTarget.value })}
      />
      <p className="py-2 text-muted-foreground text-xs" aria-live="polite">
        {terms === ""
          ? gt`${plural(
              { count: media.length },
              {
                one: part`${{ count: media.length }} file`,
                other: part`${{ count: media.length }} files`,
              },
            )}`
          : gt`${plural(
              { count: files.length + found.length },
              {
                one: part`${{ count: files.length + found.length }} match`,
                other: part`${{ count: files.length + found.length }} matches`,
              },
            )}`}
      </p>
      <div
        className={cn(
          "grid gap-3",
          narrow ? "grid-cols-1" : "grid-cols-[repeat(auto-fill,minmax(11.75rem,1fr))]",
        )}
      >
        {files.map((item) => (
          <figure key={item.id} className="min-w-0">
            {item.kind === "audio" ? (
              <span className="grid aspect-video place-items-center rounded-lg bg-muted text-muted-foreground">
                <AudioLinesIcon className="size-6" />
              </span>
            ) : (
              <Frame
                folder={video}
                media={item}
                at={item.duration / 3}
                className="aspect-video rounded-lg"
              />
            )}
            <figcaption className="mt-1.5 grid grid-cols-[minmax(0,1fr)_auto] gap-x-2 gap-y-1 text-xs">
              <b className="truncate font-medium" dir="ltr">
                {item.name}
              </b>
              <span className="text-muted-foreground tabular-nums">
                {item.kind === "image" ? gt`Image` : formatLength(item.duration)}
              </span>
              {buttons(item)}
            </figcaption>
          </figure>
        ))}
      </div>
      {shown.length === 0 ? null : (
        <>
          <h3 className="mt-4.5 mb-1.5 font-semibold text-xs">
            {terms === "" ? gt`Moments` : gt`Said and seen`}
          </h3>
          <ul>
            {shown.map(({ item, ...moment }) => {
              const placed = cut.content.shots.find(
                (shot) => shot.mediaId === item.id && moment.in < shot.out && moment.out > shot.in,
              );
              const usedSeconds = placed === undefined ? 0 : secondsUsed(props, item.id, moment);
              return (
                <li
                  key={`${item.id}:${moment.in}:${moment.title}`}
                  className="flex items-center gap-2 rounded-lg p-1 hover:bg-accent"
                >
                  <button
                    type="button"
                    disabled={usedSeconds === 0}
                    aria-label={gt`Go to ${{ moment: moment.title }} in the cut`}
                    className="flex min-w-0 flex-1 items-center gap-3 rounded-md text-start outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring enabled:cursor-pointer"
                    onClick={() => {
                      const at = timeInCut(props, item.id, moment);
                      if (at !== null) seek(video.playback, at);
                    }}
                  >
                    {item.kind === "audio" ? null : (
                      <Frame
                        folder={video}
                        media={item}
                        at={(moment.in + moment.out) / 2}
                        className="aspect-video w-18 shrink-0 rounded-sm"
                      />
                    )}
                    <span className="min-w-0 flex-1">
                      <b className="line-clamp-2 font-medium text-sm" dir="auto">
                        {moment.title}
                      </b>
                      <span className="text-muted-foreground text-xs tabular-nums">
                        {formatPosition(moment.in)}–{formatPosition(moment.out)}
                        {" · "}
                        {usedSeconds === 0
                          ? gt`not used`
                          : gt`${{ length: formatDuration(usedSeconds) }} in cut`}
                      </span>
                    </span>
                  </button>
                  {narrow ? null : buttons(item, { in: moment.in, out: moment.out })}
                </li>
              );
            })}
          </ul>
        </>
      )}
      {terms !== "" && files.length + found.length === 0 ? (
        <p className="py-4 text-muted-foreground text-sm">
          <T>Nothing matches. Search covers file names, transcripts and described moments.</T>
        </p>
      ) : null}
    </div>
  );
}

const momentsOf = (
  media: ReadonlyArray<Media>,
  footage: ReadonlyMap<string, Footage>,
  terms: string,
) =>
  media.flatMap((item) => {
    const known = footage.get(item.id);
    return known === undefined
      ? []
      : searchFootage(known, terms).map((moment) => ({ ...moment, item }));
  });

interface Stretch {
  readonly in: number;
  readonly out: number;
}

const playedPieces = ({ cut }: CutViewProps, mediaId: string) => {
  const shots = new Set(
    cut.content.shots.filter((shot) => shot.mediaId === mediaId).map(({ id }) => id),
  );
  return cut.timeline.shots.filter(({ id }) => shots.has(id)).flatMap(({ pieces }) => pieces);
};

const secondsUsed = (props: CutViewProps, mediaId: string, stretch: Stretch) =>
  playedPieces(props, mediaId).reduce(
    (total, piece) =>
      total + Math.max(0, Math.min(piece.out, stretch.out) - Math.max(piece.in, stretch.in)),
    0,
  );

function timeInCut(props: CutViewProps, mediaId: string, stretch: Stretch): number | null {
  const piece = playedPieces(props, mediaId).find(
    (candidate) => candidate.in < stretch.out && candidate.out > stretch.in,
  );
  return piece === undefined ? null : piece.start + Math.max(0, stretch.in - piece.in);
}
