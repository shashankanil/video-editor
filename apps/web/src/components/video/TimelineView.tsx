import type { Change, Shot } from "@editor/video-contract/project";
import {
  formatDuration,
  formatPosition,
  shotIndexAt,
  sourceTimeAt,
  wordsAsText,
} from "@t3tools/client-runtime/video";
import { T, useGT } from "gt-react";
import { XIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";

import { Button } from "../ui/button";
import { CutPlayer } from "./CutPlayer";
import type { CutShot } from "./cutShots";
import { FootageView } from "./FootageView";
import { Frame } from "./Frame";
import { IconAction, Transport } from "./PlayerControls";
import { LockButton, useCurrentShot, type CutViewProps } from "./PreviewView";
import { Tracks } from "./Tracks";
import { mentionInComposer, useVideoActions, useVideoSession } from "./videoThread";

/** Player, tracks and inspector. Wide enough, footage search joins them. */
export function TimelineView(props: CutViewProps) {
  const { video, cut, shots } = props;
  const gt = useGT();
  const { current } = useCurrentShot(props);
  const selectedId = useVideoSession(video, (session) => session.shotId);
  const inspected = shots.find(({ id }) => id === selectedId) ?? current;
  const said = current === undefined ? "" : wordsAsText(current.words.filter(({ kept }) => kept));
  return (
    <div className="@container flex min-h-0 flex-1 flex-col">
      <div className="grid min-h-0 flex-1 grid-cols-1 grid-rows-[auto_auto_minmax(0,1fr)] @5xl:grid-cols-[13.5rem_minmax(0,1fr)_15.5rem] @5xl:grid-rows-[minmax(0,1fr)_auto]">
        <aside
          aria-label={gt`Footage`}
          className="hidden min-h-0 flex-col border-e @5xl:row-start-1 @5xl:flex"
        >
          <FootageView {...props} narrow />
        </aside>
        <div className="flex min-h-0 min-w-0 flex-col px-4 pt-3">
          <CutPlayer
            folder={video}
            project={video.project}
            cut={cut}
            playback={video.playback}
            label={cut.name}
            className="h-66 w-full @5xl:h-auto @5xl:flex-1"
          />
          <Transport
            video={video}
            cut={cut}
            proposed={props.proposed}
            hasSpeech={shots.some(({ words }) => words.length > 0)}
          />
          <p
            className="mb-1.5 hidden h-10 shrink-0 overflow-y-auto text-center text-muted-foreground text-xs leading-5 @5xl:block"
            dir="auto"
          >
            {said}
          </p>
        </div>
        <div className="relative row-start-2 min-w-0 border-y @5xl:col-span-3 @5xl:border-b-0">
          <RangeBar {...props} />
          <Tracks {...props} />
        </div>
        <aside
          aria-label={gt`Inspector`}
          className="min-h-0 overflow-y-auto @5xl:col-start-3 @5xl:row-start-1 @5xl:border-s"
        >
          {inspected === undefined ? null : (
            <Inspector key={inspected.id} props={props} item={inspected} />
          )}
        </aside>
      </div>
    </div>
  );
}

/** Asks about a stretch of the film, named by the footage that plays in it. */
function RangeBar({ video, cut, shots }: CutViewProps) {
  const gt = useGT();
  const range = useVideoSession(video, (session) => session.range);
  if (range === null) return null;
  const ask = () => {
    for (const { placed, shot } of shots) {
      const start = Math.max(range.in, placed.start);
      const end = Math.min(range.out, placed.start + placed.length);
      if (end - start < 0.05) continue;
      mentionInComposer(video, {
        mediaId: shot.mediaId,
        range: { in: sourceTimeAt(placed, start), out: sourceTimeAt(placed, end - 0.01) },
        shotId: shot.id,
      });
    }
    video.session.setState({ range: null });
  };
  return (
    <div
      role="toolbar"
      aria-label={gt`Selected time`}
      className="absolute end-3 bottom-full z-10 mb-2 flex items-center gap-2 rounded-xl border border-info/60 bg-popover py-1 ps-3 pe-1.5 text-xs shadow-lg"
    >
      <span className="tabular-nums" dir="ltr">
        {formatPosition(range.in)}–{formatPosition(range.out)} ·{" "}
        {formatDuration(range.out - range.in)}
      </span>
      <Button size="sm" disabled={cut.timeline.shots.length === 0} onClick={ask}>
        <T>Ask agent</T>
      </Button>
      <IconAction
        label={gt`Clear selection`}
        onClick={() => video.session.setState({ range: null })}
      >
        <XIcon />
      </IconAction>
    </div>
  );
}

type Settings = Partial<Pick<Shot, "scale" | "offsetX" | "opacity" | "volume">>;

function Inspector({ props, item }: { readonly props: CutViewProps; readonly item: CutShot }) {
  const { video, cut } = props;
  const gt = useGT();
  const actions = useVideoActions(video);
  const [draft, setDraft] = useState<Settings>({});
  const locked = item.lock !== undefined;
  const disabled = !video.canEdit || locked;
  const shot = { ...item.shot, ...draft };
  const change = (summary: string, changes: ReadonlyArray<Change>) =>
    actions.edit(cut.id, summary, changes);
  const save = () => {
    if (Object.keys(draft).length === 0) return;
    void change(gt`Adjust ${{ shot: item.name }}`, [
      { type: "update-shot", shotId: item.id, set: draft },
    ]).then(() => setDraft({}));
  };
  const trim = (edge: "in" | "out") => {
    const { time } = video.playback.getState();
    const inside = cut.timeline.shots[shotIndexAt(cut.timeline.shots, time)]?.id === item.id;
    if (!inside) return;
    const at = sourceTimeAt(item.placed, time);
    if (at <= item.shot.in + 0.05 || at >= item.shot.out - 0.05) return;
    void change(
      edge === "in"
        ? gt`Trim the start of ${{ shot: item.name }}`
        : gt`Trim the end of ${{ shot: item.name }}`,
      [{ type: "update-shot", shotId: item.id, set: { [edge]: at } }],
    );
  };
  const volumeDb = shot.volume <= 0.001 ? -60 : Math.round(20 * Math.log10(shot.volume));

  return (
    <div className="@container px-4 pt-2.5 pb-3">
      <div className="flex min-w-0 items-center gap-2.5">
        <Frame
          folder={video}
          media={item.media}
          at={item.placed.pieces[0]?.in ?? item.shot.in}
          className="h-9 w-16 shrink-0 rounded-sm"
        />
        <span className="flex min-w-0 flex-1 flex-col leading-snug">
          <b className="truncate font-semibold text-sm" dir="auto">
            {item.name}
          </b>
          <small className="text-muted-foreground text-xs tabular-nums" dir="ltr">
            {formatPosition(shot.in)}–{formatPosition(shot.out)} ·{" "}
            {formatDuration(item.placed.length)}
          </small>
        </span>
        <LockButton video={video} cutId={cut.id} item={item} />
      </div>
      <div className="flex flex-wrap gap-1.5 py-2">
        <Button size="xs" variant="outline" disabled={disabled} onClick={() => trim("in")}>
          <T>Trim start</T>
        </Button>
        <Button size="xs" variant="outline" disabled={disabled} onClick={() => trim("out")}>
          <T>Trim end</T>
        </Button>
        <Button
          size="xs"
          variant="outline"
          onClick={() =>
            mentionInComposer(video, {
              mediaId: item.shot.mediaId,
              range: { in: item.shot.in, out: item.shot.out },
              shotId: item.id,
            })
          }
        >
          <T>Ask agent</T>
        </Button>
      </div>
      <div className="grid grid-cols-1 gap-x-5 @md:grid-cols-2">
        <Group title={gt`Picture`}>
          <Slider
            label={gt`Scale`}
            min={100}
            max={300}
            value={Math.round(shot.scale * 100)}
            text={`${Math.round(shot.scale * 100)}%`}
            disabled={disabled}
            onChange={(value) => setDraft({ ...draft, scale: value / 100 })}
            onCommit={save}
          />
          <Slider
            label={gt`Position X`}
            min={-50}
            max={50}
            value={Math.round(shot.offsetX * 100)}
            text={`${Math.round(shot.offsetX * 100)}%`}
            disabled={disabled}
            onChange={(value) => setDraft({ ...draft, offsetX: value / 100 })}
            onCommit={save}
          />
          <Slider
            label={gt`Opacity`}
            min={0}
            max={100}
            value={Math.round(shot.opacity * 100)}
            text={`${Math.round(shot.opacity * 100)}%`}
            disabled={disabled}
            onChange={(value) => setDraft({ ...draft, opacity: value / 100 })}
            onCommit={save}
          />
        </Group>
        <Group title={gt`Sound`}>
          <Slider
            label={gt`Voice`}
            min={-40}
            max={12}
            value={Math.max(-40, volumeDb)}
            text={shot.volume <= 0.001 ? gt`Muted` : `${volumeDb} dB`}
            disabled={disabled || item.media?.hasAudio !== true}
            onChange={(value) =>
              setDraft({ ...draft, volume: value <= -40 ? 0 : Math.min(3.98, 10 ** (value / 20)) })
            }
            onCommit={save}
          />
        </Group>
      </div>
      {item.shot.takes.length < 2 ? null : (
        <Group title={gt`Takes`}>
          <div className="flex gap-1.5">
            {item.shot.takes.map((take, index) => (
              <button
                key={take.id}
                type="button"
                disabled={disabled}
                aria-pressed={take.id === item.shot.takeId}
                aria-label={
                  gt`Take ${{ number: index + 1 }}` + (take.note === "" ? "" : `: ${take.note}`)
                }
                className={cn(
                  "relative max-w-23 flex-1 cursor-pointer overflow-hidden rounded-md border-2 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default disabled:opacity-60",
                  take.id === item.shot.takeId ? "border-foreground" : "border-transparent",
                )}
                onClick={() =>
                  void change(gt`Use take ${{ number: index + 1 }} of ${{ shot: item.name }}`, [
                    { type: "use-take", shotId: item.id, takeId: take.id },
                  ])
                }
              >
                <Frame
                  folder={video}
                  media={video.project.media.find(({ id }) => id === take.mediaId)}
                  at={(take.in + take.out) / 2}
                  className="aspect-video"
                />
                <span className="absolute start-1 bottom-1 rounded-sm bg-black/60 px-1 font-bold text-2xs text-white">
                  {index + 1}
                </span>
              </button>
            ))}
          </div>
        </Group>
      )}
      {locked ? (
        <p className="pt-1.5 text-muted-foreground text-xs">
          <T>Locked shots cannot be changed by you or an agent until unlocked.</T>
        </p>
      ) : null}
    </div>
  );
}

function Group(props: { readonly title: string; readonly children: React.ReactNode }) {
  return (
    <section className="border-t py-2">
      <h4 className="mb-1 font-semibold text-xs">{props.title}</h4>
      {props.children}
    </section>
  );
}

function Slider(props: {
  readonly label: string;
  readonly min: number;
  readonly max: number;
  readonly value: number;
  readonly text: string;
  readonly disabled: boolean;
  readonly onChange: (value: number) => void;
  /** The drag or key press ended, so the edit can be made once. */
  readonly onCommit: () => void;
}) {
  return (
    <label className="grid h-6 grid-cols-[4rem_minmax(0,1fr)_2.75rem] items-center gap-2 text-xs">
      <span className="truncate">{props.label}</span>
      <input
        type="range"
        dir="ltr"
        min={props.min}
        max={props.max}
        value={props.value}
        disabled={props.disabled}
        aria-valuetext={props.text}
        className="h-4 w-full min-w-0 accent-foreground disabled:opacity-50"
        onChange={(event) => props.onChange(Number(event.currentTarget.value))}
        onPointerUp={props.onCommit}
        onKeyUp={props.onCommit}
        onBlur={props.onCommit}
      />
      <output className="text-end text-muted-foreground tabular-nums">{props.text}</output>
    </label>
  );
}
