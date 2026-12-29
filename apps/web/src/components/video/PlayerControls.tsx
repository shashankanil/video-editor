import type { CutView } from "@editor/video-contract/views";
import { formatLength, formatPosition } from "@t3tools/client-runtime/video";
import { useGT } from "gt-react";
import { CaptionsIcon, PauseIcon, PlayIcon, SkipBackIcon, SkipForwardIcon } from "lucide-react";
import type { KeyboardEvent, PointerEvent, ReactNode } from "react";
import { useStore } from "zustand";

import { cn } from "~/lib/utils";

import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { stepShot } from "./cutShots";
import { useVideoActions, useVideoSession, type VideoThread } from "./videoThread";
import { seek, togglePlaying, type PlaybackStore } from "./videoSession";

export function IconAction(props: {
  readonly label: string;
  readonly onClick: () => void;
  readonly disabled?: boolean;
  readonly pressed?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <SharedTooltipTrigger
      label={props.label}
      render={
        <Button
          variant="ghost-muted"
          size="icon-sm"
          aria-label={props.label}
          aria-pressed={props.pressed}
          data-pressed={props.pressed || undefined}
          disabled={props.disabled}
          onClick={props.onClick}
        >
          {props.children}
        </Button>
      }
    />
  );
}

export function PlayButton(props: { readonly playback: PlaybackStore; readonly label?: string }) {
  const gt = useGT();
  const playing = useStore(props.playback, (state) => state.playing);
  const label = playing ? gt`Pause` : (props.label ?? gt`Play`);
  return (
    <button
      type="button"
      aria-label={label}
      className="grid size-8 shrink-0 cursor-pointer place-items-center rounded-full bg-foreground text-background outline-none hover:bg-foreground/90 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-info"
      onClick={() => togglePlaying(props.playback)}
    >
      {playing ? (
        <PauseIcon className="size-3.5 fill-current" />
      ) : (
        <PlayIcon className="size-3.5 translate-x-px fill-current" />
      )}
    </button>
  );
}

export function PlaybackTime(props: { readonly playback: PlaybackStore; readonly length: number }) {
  const position = useStore(props.playback, ({ time }) => formatPosition(time));
  return (
    <span className="ms-1.5 whitespace-nowrap text-muted-foreground text-xs tabular-nums" dir="ltr">
      <b className="font-semibold text-foreground">{position}</b> / {formatLength(props.length)}
    </span>
  );
}

/** Moves with the film without rendering React on every frame. */
export function Playhead(props: {
  readonly playback: PlaybackStore;
  readonly length: number;
  readonly className?: string;
}) {
  const { playback, length } = props;
  return (
    <span
      ref={(node) => {
        if (node === null) return;
        const place = () => {
          node.style.left = `${Math.min(1, playback.getState().time / Math.max(length, 0.01)) * 100}%`;
        };
        place();
        return playback.subscribe(place);
      }}
      className={cn(
        "pointer-events-none absolute -ms-px w-0.5 bg-foreground ring-1 ring-black/60",
        props.className,
      )}
    />
  );
}

/** A strip or ruler the playhead is dragged along. */
export function Scrubber(props: {
  readonly playback: PlaybackStore;
  readonly length: number;
  readonly label: string;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  const { playback, length } = props;
  const seconds = useStore(playback, ({ time }) => Math.floor(time));
  const scrub = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    seek(playback, clamp((event.clientX - box.left) / box.width) * length);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const step = event.shiftKey ? 5 : 1;
    const { time } = playback.getState();
    const target =
      event.key === "ArrowRight"
        ? time + step
        : event.key === "ArrowLeft"
          ? time - step
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? length
              : null;
    if (target === null) return;
    event.preventDefault();
    event.stopPropagation();
    seek(playback, Math.min(length, target));
  };
  return (
    <div
      role="slider"
      tabIndex={0}
      dir="ltr"
      aria-label={props.label}
      aria-valuemin={0}
      aria-valuemax={Math.round(length)}
      aria-valuenow={Math.min(seconds, Math.round(length))}
      aria-valuetext={`${formatPosition(seconds)} / ${formatLength(length)}`}
      className={cn(
        "relative cursor-pointer touch-none rounded-md outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        props.className,
      )}
      onKeyDown={onKeyDown}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        scrub(event);
      }}
      onPointerMove={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) scrub(event);
      }}
    >
      {props.children}
    </div>
  );
}

const clamp = (share: number) => Math.min(1, Math.max(0, share));

/** Plays the cut as it is, or as it would be with what the agent proposes. */
function BeforeAfter({ video }: { readonly video: VideoThread }) {
  const gt = useGT();
  const showsProposals = useVideoSession(video, (session) => session.showsProposals);
  return (
    <ToggleGroup
      aria-label={gt`Compare the proposal`}
      value={[showsProposals ? "after" : "before"]}
      onValueChange={([value]) => {
        if (value !== undefined) video.session.setState({ showsProposals: value === "after" });
      }}
    >
      <ToggleGroupItem value="before">{gt`Before`}</ToggleGroupItem>
      <ToggleGroupItem value="after">{gt`After`}</ToggleGroupItem>
    </ToggleGroup>
  );
}

export function Transport(props: {
  readonly video: VideoThread;
  readonly cut: CutView;
  readonly proposed: boolean;
  readonly hasSpeech: boolean;
  readonly className?: string;
  readonly children?: ReactNode;
}) {
  const { video, cut } = props;
  const gt = useGT();
  const actions = useVideoActions(video);
  const captioned = cut.timeline.captions.length > 0;
  const style = cut.content.captionStyle;
  return (
    <div className={cn("flex min-w-0 shrink-0 items-center gap-1", props.className ?? "h-11")}>
      <IconAction label={gt`Previous shot`} onClick={() => stepShot(video.playback, cut, -1)}>
        <SkipBackIcon />
      </IconAction>
      <PlayButton playback={video.playback} />
      <IconAction label={gt`Next shot`} onClick={() => stepShot(video.playback, cut, 1)}>
        <SkipForwardIcon />
      </IconAction>
      <PlaybackTime playback={video.playback} length={cut.timeline.length} />
      <span className="flex-1" />
      {props.proposed ? <BeforeAfter video={video} /> : null}
      {props.children}
      <IconAction
        label={captioned ? gt`Turn captions off` : gt`Turn captions on`}
        pressed={captioned}
        disabled={
          !video.canEdit || (!captioned && !props.hasSpeech && cut.content.captions.length === 0)
        }
        onClick={() =>
          void actions.edit(cut.id, captioned ? gt`Turn captions off` : gt`Turn captions on`, [
            {
              type: "set-caption-style",
              style: {
                ...style,
                show: !captioned,
                fromSpeech: style.fromSpeech || cut.content.captions.length === 0,
              },
            },
          ])
        }
      >
        <CaptionsIcon />
      </IconAction>
    </div>
  );
}
