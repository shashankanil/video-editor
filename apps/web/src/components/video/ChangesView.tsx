import type { Shot } from "@editor/video-contract/project";
import type { Comparison, ReviewItem } from "@editor/video-contract/views";
import {
  formatDelta,
  formatDuration,
  formatLength,
  formatPosition,
  wordsAsText,
} from "@t3tools/client-runtime/video";
import { part, plural, useGT } from "gt-react";
import { CheckIcon, ChevronRightIcon, LayersIcon, XIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";
import { useEnvironmentQuery } from "~/state/query";
import { useFootage, videoEnvironment } from "~/state/video";

import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { Frame } from "./Frame";
import type { CutViewProps } from "./PreviewView";
import { LockedMark } from "./ScriptView";
import { VideoEmpty } from "./VideoEmpty";
import { seek } from "./videoSession";
import { useVideoActions, useVideoSession, type VideoThread } from "./videoThread";

const REMOVED =
  "repeating-linear-gradient(135deg, color-mix(in oklab, var(--proposal) 18%, transparent) 0 4px, transparent 4px 8px)";

/** What this cut does to the footage, or to Main, one decision at a time. */
export function ChangesView(props: CutViewProps) {
  const { video, cut } = props;
  const gt = useGT();
  const actions = useVideoActions(video);
  const against = useVideoSession(video, (session) => session.against);
  const openId = useVideoSession(video, (session) => session.openChangeId);
  const comparison = useEnvironmentQuery(
    videoEnvironment.comparison({
      environmentId: video.environmentId,
      input: { directory: video.directory, cutId: cut.id, against },
    }),
  ).data;
  const items = comparison?.items ?? [];
  const accepted = items.filter(({ state }) => state === "accepted").length;
  const rejected = items.filter(({ state }) => state === "rejected").length;
  const waiting = items.filter(({ state }) => state === "pending").map(({ id }) => id);
  const said = useFootage(video, [
    ...new Set(items.flatMap(({ footage }) => (footage === undefined ? [] : [footage.mediaId]))),
  ]);
  // One edit can take out several pieces; its reason then describes them all, so the words tell them apart.
  const note = (item: ReviewItem) => {
    const shared = items.some(({ id, title }) => id !== item.id && title === item.title);
    const words = shared ? wordsIn(said, item) : "";
    return words === "" ? item.reason : gt`“${{ words }}”`;
  };
  const toggle = (id: string) =>
    video.session.setState({ openChangeId: openId === id ? null : id });
  const decide = (ids: ReadonlyArray<string>, accept: boolean) =>
    void actions.decideChanges(cut.id, against, ids, accept);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b px-4 py-2.5">
        <div className="flex flex-col leading-snug">
          <b className="font-semibold text-sm">
            {gt`${plural(
              { count: items.length },
              {
                one: part`${{ count: items.length }} change`,
                other: part`${{ count: items.length }} changes`,
              },
            )}`}
          </b>
          <span className="text-muted-foreground text-xs tabular-nums">
            {gt`${{ accepted }} accepted · ${{ rejected }} rejected`}
          </span>
        </div>
        <span className="flex-1" />
        <ToggleGroup
          aria-label={gt`Compare with`}
          value={[against]}
          onValueChange={([value]) => {
            if (value !== undefined) video.session.setState({ against: value, openChangeId: null });
          }}
        >
          <ToggleGroupItem value="footage">{gt`Original`}</ToggleGroupItem>
          <ToggleGroupItem value={video.main.id}>{gt`Main`}</ToggleGroupItem>
        </ToggleGroup>
        {comparison === null ? null : (
          <span className="whitespace-nowrap text-sm text-muted-foreground tabular-nums" dir="ltr">
            {formatLength(comparison.baseLength)} →{" "}
            <b className="text-foreground">{formatLength(comparison.length)}</b>
          </span>
        )}
        <Button
          size="sm"
          variant="outline"
          disabled={!video.canEdit || waiting.length === 0}
          onClick={() => decide(waiting, true)}
        >{gt`Accept all`}</Button>
      </div>
      {comparison === null ? null : items.length === 0 ? (
        <VideoEmpty icon={LayersIcon} title={gt`No changes yet`}>
          {against === "footage"
            ? gt`This cut plays the footage as it was filmed.`
            : gt`This cut is the same as Main.`}
        </VideoEmpty>
      ) : (
        <>
          {against === "footage" ? (
            <Overview
              video={video}
              comparison={comparison}
              cut={cut}
              openId={openId}
              onOpen={toggle}
            />
          ) : null}
          <ul className="min-h-0 flex-1 overflow-y-auto border-t">
            {items.map((item) => (
              <ChangeRow
                key={item.id}
                item={item}
                note={note(item)}
                open={openId === item.id}
                canEdit={video.canEdit}
                onToggle={() => toggle(item.id)}
                onDecide={(accept) => decide([item.id], accept)}
              >
                <ChangeDetail props={props} item={item} />
              </ChangeRow>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

/** What is said in the footage a change is about. */
function wordsIn(said: ReturnType<typeof useFootage>, { footage }: ReviewItem) {
  if (footage === undefined) return "";
  return wordsAsText(
    (said.get(footage.mediaId)?.words ?? []).filter(({ start, end }) => {
      const middle = (start + end) / 2;
      return middle >= footage.in && middle < footage.out;
    }),
  );
}

function ChangeRow(props: {
  readonly item: ReviewItem;
  readonly note: string;
  readonly open: boolean;
  readonly canEdit: boolean;
  readonly onToggle: () => void;
  readonly onDecide: (accept: boolean) => void;
  readonly children: ReactNode;
}) {
  const { item } = props;
  const gt = useGT();
  const rejected = item.state === "rejected";
  const delta = formatDelta(item.lengthDelta);
  const kind = {
    "footage-removed": gt`cut`,
    "shot-added": gt`shot`,
    "shot-removed": gt`shot`,
    "shot-moved": gt`order`,
    trim: gt`trim`,
    take: gt`take`,
    framing: gt`framing`,
    sound: gt`sound`,
    caption: gt`caption`,
    title: gt`title`,
    broll: gt`B-roll`,
    audio: gt`music`,
    aspect: gt`shape`,
    "caption-style": gt`captions`,
  }[item.kind];
  return (
    <li className="border-b">
      <div className="flex items-center gap-2 pe-3">
        <button
          type="button"
          aria-expanded={props.open}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 py-2 ps-4 pe-1 text-start outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          onClick={props.onToggle}
        >
          <ChevronRightIcon
            className={cn(
              "size-3.5 shrink-0 rtl:rotate-180",
              props.open && "rotate-90 rtl:rotate-90",
            )}
          />
          <span className="flex min-w-0 flex-1 flex-col leading-snug">
            <b
              className={cn(
                "font-medium text-sm",
                rejected && "text-muted-foreground line-through",
              )}
              dir="auto"
            >
              {item.title}
            </b>
            {props.note === "" ? null : (
              <small className="text-muted-foreground text-xs" dir="auto">
                {props.note}
              </small>
            )}
          </span>
          {item.locked ? <LockedMark /> : null}
          <span
            className={cn(
              "whitespace-nowrap text-xs tabular-nums",
              rejected ? "text-muted-foreground" : "text-proposal-foreground",
            )}
          >
            {rejected ? gt`undone` : delta || kind}
          </span>
        </button>
        <div role="group" aria-label={item.title} className="flex shrink-0 gap-0.5">
          <Verdict
            label={
              item.locked && rejected
                ? gt`This shot is locked`
                : gt`Accept ${{ change: item.title }}`
            }
            pressed={item.state === "accepted"}
            disabled={!props.canEdit || (item.locked && rejected)}
            tone="accept"
            onClick={() => props.onDecide(true)}
          />
          <Verdict
            label={item.locked ? gt`This shot is locked` : gt`Reject ${{ change: item.title }}`}
            pressed={rejected}
            disabled={!props.canEdit || (item.locked && !rejected)}
            tone="reject"
            onClick={() => props.onDecide(false)}
          />
        </div>
      </div>
      {props.open ? <div className="pt-1 pr-4 pb-3.5 ps-10">{props.children}</div> : null}
    </li>
  );
}

function Verdict(props: {
  readonly label: string;
  readonly pressed: boolean;
  readonly disabled: boolean;
  readonly tone: "accept" | "reject";
  readonly onClick: () => void;
}) {
  return (
    <SharedTooltipTrigger
      label={props.label}
      render={
        <button
          type="button"
          aria-label={props.label}
          aria-pressed={props.pressed}
          disabled={props.disabled}
          className={cn(
            "grid size-7 cursor-pointer place-items-center rounded-md border border-input text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default disabled:opacity-45",
            !props.pressed && "enabled:hover:bg-accent enabled:hover:text-foreground",
            props.pressed &&
              (props.tone === "accept"
                ? "border-proposal bg-proposal text-proposal-contrast"
                : "border-foreground bg-foreground text-background"),
          )}
          onClick={props.onClick}
        >
          {props.tone === "accept" ? (
            <CheckIcon className="size-4" />
          ) : (
            <XIcon className="size-4" />
          )}
        </button>
      }
    />
  );
}

/** The footage in one bar: what plays, and hatched where it was taken out. */
function Overview(props: {
  readonly video: VideoThread;
  readonly comparison: Comparison;
  readonly cut: CutViewProps["cut"];
  readonly openId: string | null;
  readonly onOpen: (id: string) => void;
}) {
  const { video, cut } = props;
  const gt = useGT();
  const shots = new Map(cut.content.shots.map((shot) => [shot.id, shot]));
  const kept = cut.timeline.shots.flatMap((placed) => {
    const shot = shots.get(placed.id);
    return shot === undefined
      ? []
      : placed.pieces.map((piece) => ({
          key: `${placed.id}:${piece.in}`,
          mediaId: shot.mediaId,
          in: piece.in,
          out: piece.out,
          shot,
          start: piece.start,
        }));
  });
  const removed = props.comparison.items.flatMap((item) =>
    item.kind === "footage-removed" && item.footage !== undefined && item.state !== "rejected"
      ? [{ key: item.id, item, ...item.footage, shot: undefined as Shot | undefined, start: 0 }]
      : [],
  );
  const order = new Map(video.project.media.map(({ id }, index) => [id, index]));
  const parts = [...kept, ...removed].sort(
    (left, right) =>
      (order.get(left.mediaId) ?? 0) - (order.get(right.mediaId) ?? 0) || left.in - right.in,
  );
  return (
    <div
      role="group"
      aria-label={gt`The original footage, with removed parts hatched`}
      className="mx-4 my-2.5 flex h-11 shrink-0 gap-px overflow-hidden rounded-md"
      dir="ltr"
    >
      {parts.map((piece) =>
        "item" in piece ? (
          <button
            key={piece.key}
            type="button"
            tabIndex={-1}
            aria-label={piece.item.title}
            className={cn(
              "min-w-0 cursor-pointer bg-card",
              props.openId === piece.key && "inset-ring-2 inset-ring-proposal",
            )}
            style={{ flex: `${piece.out - piece.in} 1 0`, backgroundImage: REMOVED }}
            onClick={() => props.onOpen(piece.key)}
          />
        ) : (
          <button
            key={piece.key}
            type="button"
            tabIndex={-1}
            aria-label={gt`Go to ${{ time: formatPosition(piece.start) }}`}
            className="min-w-0.5 cursor-pointer"
            style={{ flex: `${piece.out - piece.in} 1 0` }}
            onClick={() => seek(video.playback, piece.start)}
          >
            <Frame
              folder={video}
              media={video.project.media.find(({ id }) => id === piece.mediaId)}
              at={piece.in}
              className="size-full"
            />
          </button>
        ),
      )}
    </div>
  );
}

function ChangeDetail({
  props,
  item,
}: {
  readonly props: CutViewProps;
  readonly item: ReviewItem;
}) {
  const { video, cut } = props;
  const gt = useGT();
  const { footage } = item;
  const said = useFootage(video, footage === undefined ? [] : [footage.mediaId]);
  const words = wordsIn(said, item);
  const shot = cut.content.shots.find(({ id }) => id === item.shotId);
  const removes = item.kind === "footage-removed" || item.kind === "shot-removed";
  const rejected = item.state === "rejected";
  const media = video.project.media.find(({ id }) => id === (footage?.mediaId ?? shot?.mediaId));
  const at = footage?.in ?? shot?.in ?? 0;
  const until = footage?.out ?? shot?.out ?? at;

  if (removes && footage !== undefined) {
    return (
      <>
        <div className="grid grid-cols-[8rem_minmax(0,1fr)_8rem] items-start gap-2">
          <Still caption={gt`Before ${{ time: formatPosition(Math.max(0, at - 1)) }}`}>
            <Frame
              folder={video}
              media={media}
              at={Math.max(0, at - 1)}
              className="aspect-video rounded-md"
            />
          </Still>
          <Still
            caption={
              rejected
                ? gt`Kept in ${{ length: formatDuration(until - at) }}`
                : gt`Removed ${{ length: formatDuration(until - at) }}`
            }
          >
            <Frame
              folder={video}
              media={media}
              at={(at + until) / 2}
              className={cn(
                "aspect-video rounded-md ring-2 ring-inset",
                rejected ? "ring-border" : "outline-2 outline-proposal -outline-offset-2",
              )}
            />
          </Still>
          <Still caption={gt`After ${{ time: formatPosition(until + 1) }}`}>
            <Frame
              folder={video}
              media={media}
              at={until + 1}
              className="aspect-video rounded-md"
            />
          </Still>
        </div>
        <Said text={words} removed={!rejected} />
      </>
    );
  }
  if (item.kind === "framing" || item.kind === "aspect") {
    const before = item.revert.flatMap((change) =>
      change.type === "update-shot" ? [change.set] : [],
    )[0];
    const upright = cut.content.aspect === "9:16";
    return (
      <div className="flex items-start gap-2">
        <Still caption={gt`Before`}>
          <Frame
            folder={video}
            media={media ?? video.project.media[0]}
            at={at}
            focusX={before?.focusX ?? 0.5}
            className="aspect-video w-55 rounded-md"
          />
        </Still>
        <Still caption={gt`After`}>
          <Frame
            folder={video}
            media={media ?? video.project.media[0]}
            at={at}
            focusX={shot?.focusX ?? 0.5}
            className={cn("rounded-md", upright ? "aspect-9/16 w-18" : "aspect-video w-55")}
          />
        </Still>
      </div>
    );
  }
  return (
    <>
      <div className="grid grid-cols-2 gap-2">
        <Still caption={gt`Before`}>
          <Side side={item.before} absent={gt`Not there`} />
        </Still>
        <Still caption={gt`After`}>
          <Side side={item.after} absent={gt`Not there`} />
        </Still>
      </div>
      {media === undefined ? null : (
        <Frame folder={video} media={media} at={at} className="mt-2 aspect-video w-40 rounded-md" />
      )}
      <Said text={words} removed={false} />
    </>
  );
}

function Still(props: { readonly caption: string; readonly children: ReactNode }) {
  return (
    <figure className="flex min-w-0 flex-col-reverse gap-1">
      <figcaption className="truncate text-2xs text-muted-foreground tabular-nums">
        {props.caption}
      </figcaption>
      {props.children}
    </figure>
  );
}

function Side({ side, absent }: { readonly side: ReviewItem["before"]; readonly absent: string }) {
  return (
    <p className="rounded-md border p-2 text-sm" dir="auto">
      {side === null ? (
        <span className="text-muted-foreground">{absent}</span>
      ) : (
        <>
          {side.label}{" "}
          <span className="text-muted-foreground tabular-nums">{formatDuration(side.length)}</span>
        </>
      )}
    </p>
  );
}

function Said({ text, removed }: { readonly text: string; readonly removed: boolean }) {
  return text === "" ? null : (
    <p
      dir="auto"
      className={cn("mt-2 text-sm", removed && "text-proposal-foreground line-through")}
    >
      {text}
    </p>
  );
}
