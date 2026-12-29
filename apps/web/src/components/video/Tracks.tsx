import { formatPosition } from "@t3tools/client-runtime/video";
import { useGT } from "gt-react";
import { LockIcon, XIcon } from "lucide-react";
import type { KeyboardEvent, PointerEvent, ReactNode } from "react";
import { useState } from "react";
import { useStore } from "zustand";

import { cn } from "~/lib/utils";
import { useEnvironmentQuery } from "~/state/query";
import { videoEnvironment } from "~/state/video";

import { Frame, type VideoFolder } from "./Frame";
import { Playhead } from "./PlayerControls";
import type { CutViewProps } from "./PreviewView";
import { seek } from "./videoSession";
import { useVideoActions, useVideoSession } from "./videoThread";

const LABEL_WIDTH = "ps-18";

/** The film's tracks, one lane each, on one ruler. */
export function Tracks(props: CutViewProps) {
  const { video, cut, shots, touched } = props;
  const gt = useGT();
  const actions = useVideoActions(video);
  const selectedId = useVideoSession(video, (session) => session.shotId);
  const range = useVideoSession(video, (session) => session.range);
  const { content, timeline } = cut;
  const length = Math.max(timeline.length, 0.01);
  const share = (seconds: number) => `${(seconds / length) * 100}%`;
  const box = (item: { readonly start: number; readonly length: number }) => ({
    left: share(item.start),
    width: share(item.length),
  });
  const mediaOf = (id: string) => video.project.media.find((item) => item.id === id);
  const empty = (text: string) => (
    <span className="absolute inset-y-0 start-1 flex items-center text-muted-foreground">
      {text}
    </span>
  );
  const clip =
    "absolute inset-y-0 overflow-hidden text-ellipsis whitespace-nowrap rounded-sm border border-background bg-accent px-1 text-muted-foreground";

  return (
    <div className="@container relative select-none py-1.5 pe-3 text-2xs">
      <Ruler video={video} length={length} />
      <div className="relative">
        <Lane label={gt`Titles`}>
          {timeline.titles.length === 0 ? empty(gt`None`) : null}
          {timeline.titles.map((item) => (
            <span
              key={item.id}
              className={cn(clip, "flex items-center bg-input text-foreground")}
              style={box(item)}
              dir="auto"
            >
              {content.titles.find(({ id }) => id === item.id)?.text}
            </span>
          ))}
        </Lane>
        <Lane label={gt`B-roll`}>
          {timeline.broll.length === 0 ? empty(gt`Add from footage search`) : null}
          {timeline.broll.map((item) => {
            const source = content.broll.find(({ id }) => id === item.id);
            const media = source === undefined ? undefined : mediaOf(source.mediaId);
            return (
              <span key={item.id} className={cn(clip, "px-0")} style={box(item)}>
                <Frame folder={video} media={media} at={source?.in ?? 0} className="size-full" />
                <button
                  type="button"
                  disabled={!video.canEdit}
                  aria-label={gt`Remove ${{ clip: media?.name ?? "" }}`}
                  className="absolute end-0.5 top-0.5 grid size-4 cursor-pointer place-items-center rounded-sm bg-black/70 text-white outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:hidden"
                  onClick={() =>
                    void actions.edit(cut.id, gt`Remove B-roll`, [
                      { type: "remove-item", id: item.id },
                    ])
                  }
                >
                  <XIcon className="size-3" />
                </button>
              </span>
            );
          })}
        </Lane>
        <Lane label={gt`Video`} className="h-13 @3xl:h-18">
          {shots.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={selectedId === item.id}
              className="absolute inset-y-0 cursor-pointer overflow-hidden rounded-sm border-background border-e-2 text-start text-white outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              style={box(item.placed)}
              onClick={() => {
                video.session.setState({ shotId: item.id, words: null, range: null });
                seek(video.playback, item.placed.start);
              }}
            >
              <Frame
                folder={video}
                media={item.media}
                at={item.placed.pieces[0]?.in ?? item.shot.in}
                focusX={item.shot.focusX}
                className="size-full"
              />
              <span className="absolute inset-x-0 bottom-0 flex items-center gap-1 bg-linear-to-t from-black/85 to-transparent px-1 pt-2 pb-px font-medium">
                {item.lock === undefined ? null : (
                  <LockIcon className="size-2.5 shrink-0" aria-label={gt`Locked`} />
                )}
                <span className="truncate" dir="auto">
                  {item.name}
                </span>
              </span>
              {selectedId === item.id ? (
                <span className="absolute inset-0 rounded-sm border-2 border-info" />
              ) : touched.has(item.id) ? (
                <span className="absolute inset-0 rounded-sm border-2 border-proposal" />
              ) : null}
            </button>
          ))}
        </Lane>
        <Lane label={gt`Captions`}>
          {timeline.captions.length === 0 ? empty(gt`Off`) : null}
          {timeline.captions.map((item) => (
            <span
              key={item.id}
              className={cn(clip, "flex items-center")}
              style={box(item)}
              dir="auto"
            >
              {item.text}
            </span>
          ))}
        </Lane>
        <Lane label={gt`Dialogue`} className="h-6 @3xl:h-8">
          {shots.map((item) =>
            item.media?.hasAudio !== true || item.shot.volume === 0
              ? null
              : item.placed.pieces.map((piece) => (
                  <span
                    key={`${item.id}:${piece.in}`}
                    className={cn(clip, "px-0")}
                    style={box(piece)}
                  >
                    <Waveform
                      folder={video}
                      mediaId={item.shot.mediaId}
                      from={piece.in}
                      to={piece.out}
                      gain={item.shot.volume}
                      className="stroke-success"
                    />
                  </span>
                )),
          )}
        </Lane>
        <Lane label={gt`Music`} className="h-6 @3xl:h-8">
          {timeline.audio.length === 0 ? empty(gt`None`) : null}
          {timeline.audio.map((item) => {
            const source = content.audio.find(({ id }) => id === item.id);
            return source === undefined ? null : (
              <span key={item.id} className={cn(clip, "px-0")} style={box(item)}>
                <Waveform
                  folder={video}
                  mediaId={source.mediaId}
                  from={source.in}
                  to={source.in + item.length}
                  gain={source.volume}
                  className="stroke-muted-foreground"
                />
                <span className="absolute start-1 top-px rounded-sm bg-background px-1 tabular-nums">
                  {decibels(source.volume)} dB
                </span>
              </span>
            );
          })}
        </Lane>
        <div className={cn("pointer-events-none absolute inset-0", LABEL_WIDTH)} dir="ltr">
          <div className="relative size-full">
            {range === null ? null : (
              <span
                className="absolute inset-y-0 border-info border-x bg-info/25"
                style={{ left: share(range.in), width: share(range.out - range.in) }}
              />
            )}
            <Playhead playback={video.playback} length={length} className="-top-5.5 bottom-0" />
          </div>
        </div>
      </div>
    </div>
  );
}

function Lane(props: {
  readonly label: string;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  return (
    <div className={cn("relative mt-0.75 flex h-5.5", LABEL_WIDTH, props.className)}>
      <span className="absolute inset-y-0 start-3 flex items-center text-muted-foreground">
        {props.label}
      </span>
      <div className="relative min-w-0 flex-1" dir="ltr">
        {props.children}
      </div>
    </div>
  );
}

/** Steps a ruler can use, so its labels stay readable at any length. */
const STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];

/** Drag to select time; a click moves the playhead. */
function Ruler(props: { readonly video: CutViewProps["video"]; readonly length: number }) {
  const { video, length } = props;
  const gt = useGT();
  const [from, setFrom] = useState<number | null>(null);
  const seconds = useStore(video.playback, ({ time }) => Math.floor(time));
  const step = STEPS.find((candidate) => length / candidate <= 11) ?? 7200;
  const ticks = Array.from({ length: Math.ceil(length / step) }, (_, index) => index * step);
  const timeAt = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    return Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)) * length;
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const by = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (by === 0) return;
    event.preventDefault();
    event.stopPropagation();
    const { time } = video.playback.getState();
    const next = Math.min(length, Math.max(0, time + by));
    if (event.shiftKey) {
      const { range } = video.session.getState();
      const fixed = range === null ? time : Math.abs(range.in - time) < 0.01 ? range.out : range.in;
      video.session.setState({
        range: { in: Math.min(fixed, next), out: Math.max(fixed, next) },
        shotId: null,
        words: null,
      });
    }
    seek(video.playback, next);
  };
  return (
    <div className={cn("h-5.5", LABEL_WIDTH)} dir="ltr">
      <div
        role="slider"
        tabIndex={0}
        aria-label={gt`Ruler: arrows move the playhead, Shift and arrows select time`}
        aria-valuemin={0}
        aria-valuemax={Math.round(length)}
        aria-valuenow={Math.min(seconds, Math.round(length))}
        aria-valuetext={formatPosition(seconds)}
        className="relative h-full cursor-text touch-none border-b outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        onKeyDown={onKeyDown}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          const time = timeAt(event);
          setFrom(time);
          video.session.setState({ range: null });
          seek(video.playback, time);
        }}
        onPointerMove={(event) => {
          if (from === null || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
          const time = timeAt(event);
          seek(video.playback, time);
          const box = event.currentTarget.getBoundingClientRect();
          if ((Math.abs(time - from) / length) * box.width < 4) return;
          video.session.setState({
            range: { in: Math.min(from, time), out: Math.max(from, time) },
            shotId: null,
            words: null,
          });
        }}
        onPointerUp={() => setFrom(null)}
      >
        {ticks.map((time) => (
          <span
            key={time}
            className="pointer-events-none absolute top-0.75 border-input border-l ps-0.75 text-muted-foreground tabular-nums leading-4"
            style={{ left: `${(time / length) * 100}%` }}
          >
            {formatPosition(time)}
          </span>
        ))}
      </div>
    </div>
  );
}

const decibels = (volume: number) =>
  volume <= 0.001 ? "−∞" : String(Math.round(20 * Math.log10(volume))).replace("-", "−");

const MOST_BARS = 400;

/** Loudness of a stretch of a file, drawn once as a path. */
function Waveform(props: {
  readonly folder: VideoFolder;
  readonly mediaId: string;
  readonly from: number;
  readonly to: number;
  readonly gain: number;
  readonly className: string;
}) {
  const peaks = useEnvironmentQuery(
    videoEnvironment.peaks({
      environmentId: props.folder.environmentId,
      input: { directory: props.folder.directory, mediaId: props.mediaId },
    }),
  ).data;
  if (peaks === null) return null;
  const first = Math.floor(props.from * peaks.perSecond);
  const last = Math.max(first + 1, Math.ceil(props.to * peaks.perSecond));
  const bars = Math.min(MOST_BARS, last - first);
  const each = (last - first) / bars;
  let path = "";
  for (let bar = 0; bar < bars; bar += 1) {
    let loudest = 0;
    const end = Math.max(first + bar * each + 1, first + (bar + 1) * each);
    for (let index = Math.floor(first + bar * each); index < end; index += 1) {
      loudest = Math.max(loudest, peaks.values[index] ?? 0);
    }
    const height = Math.max(0.6, Math.min(9.5, loudest * props.gain * 10));
    path += `M${bar + 0.5} ${10 - height}v${height * 2}`;
  }
  return (
    <svg
      viewBox={`0 0 ${bars} 20`}
      preserveAspectRatio="none"
      aria-hidden
      className={cn("block size-full", props.className)}
    >
      <path d={path} fill="none" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
