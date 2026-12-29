import type { CutView } from "@editor/video-contract/views";
import {
  formatDuration,
  formatPosition,
  shotIndexAt,
  wordsAsText,
} from "@t3tools/client-runtime/video";
import { useGT } from "gt-react";
import { LockIcon, LockOpenIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";

import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { CutPlayer } from "./CutPlayer";
import type { CutShot } from "./cutShots";
import { ExportButton } from "./ExportDialog";
import { FilmStrip } from "./FilmStrip";
import { Frame } from "./Frame";
import { IconAction, Playhead, Scrubber, Transport } from "./PlayerControls";
import { seek } from "./videoSession";
import { usePlayback, useVideoActions, useVideoSession, type VideoThread } from "./videoThread";

export interface CutViewProps {
  readonly video: VideoThread;
  /** As shown, which may include proposals. */
  readonly cut: CutView;
  readonly shots: ReadonlyArray<CutShot>;
  readonly proposed: boolean;
  /** Shots the shown proposals touch. */
  readonly touched: ReadonlySet<string>;
}

export function PreviewView(props: CutViewProps) {
  const { video, cut, shots } = props;
  const gt = useGT();
  const upright = cut.content.aspect === "9:16";
  const player = (
    <CutPlayer
      folder={video}
      project={video.project}
      cut={cut}
      playback={video.playback}
      label={cut.name}
      className={upright ? "h-full w-full items-start" : "aspect-video max-h-[420px] w-full"}
    />
  );
  const strip = (
    <Scrubber
      playback={video.playback}
      length={cut.timeline.length}
      label={gt`Position in the film`}
      className="h-10 shrink-0"
    >
      <SelectedStrip {...props} />
      <Playhead playback={video.playback} length={cut.timeline.length} className="-inset-y-0.75" />
    </Scrubber>
  );
  const hasSpeech = shots.some(({ words }) => words.length > 0);
  if (upright) {
    return (
      <div className="flex min-h-0 flex-1 flex-col px-4 pb-2">
        <PreviewHead {...props} />
        <div className="flex min-h-0 flex-1 gap-4">
          <div className="flex w-[52%] min-w-0 pb-2">{player}</div>
          <div className="flex min-w-0 flex-1 flex-col">
            <Framing {...props} />
            <ShotList {...props} compact />
          </div>
        </div>
        <Transport video={video} cut={cut} proposed={props.proposed} hasSpeech={hasSpeech}>
          <ExportButton video={video} labelled />
        </Transport>
        {strip}
      </div>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col px-4 pb-2">
      <PreviewHead {...props} />
      {player}
      <Transport video={video} cut={cut} proposed={props.proposed} hasSpeech={hasSpeech} />
      {strip}
      <ShotList {...props} />
    </div>
  );
}

function SelectedStrip({ video, cut, touched }: CutViewProps) {
  const shotId = useVideoSession(video, (session) => session.shotId);
  return (
    <FilmStrip
      folder={video}
      project={video.project}
      cut={cut}
      marked={touched}
      selectedId={shotId}
      className="h-10 gap-0.5 rounded-md"
    />
  );
}

/** The shot under the playhead. */
export function useCurrentShot({ video, cut, shots }: CutViewProps) {
  const index = usePlayback(video, ({ time }) => shotIndexAt(cut.timeline.shots, time));
  return { index, current: shots[index] };
}

function PreviewHead(props: CutViewProps) {
  const { video, cut, shots } = props;
  const gt = useGT();
  const actions = useVideoActions(video);
  const { index, current } = useCurrentShot(props);
  return (
    <div className="flex h-11 min-w-0 shrink-0 items-center gap-2">
      <b className="min-w-0 truncate font-semibold text-sm" dir="auto">
        {current?.name}
      </b>
      <span className="whitespace-nowrap text-muted-foreground text-xs tabular-nums">
        {current === undefined
          ? null
          : gt`Shot ${{ number: index + 1 }} of ${{ total: shots.length }}`}
      </span>
      <span className="flex-1" />
      <ToggleGroup
        aria-label={gt`Frame shape`}
        value={[cut.content.aspect]}
        disabled={!video.canEdit}
        onValueChange={([value]) => {
          if (value !== "16:9" && value !== "9:16") return;
          void actions.edit(cut.id, gt`Change the shape to ${{ shape: value }}`, [
            { type: "set-aspect", aspect: value },
          ]);
        }}
      >
        <ToggleGroupItem value="16:9">16:9</ToggleGroupItem>
        <ToggleGroupItem value="9:16">9:16</ToggleGroupItem>
      </ToggleGroup>
    </div>
  );
}

/** Which part of a wide shot an upright film keeps. */
function Framing(props: CutViewProps) {
  const { video, cut } = props;
  const gt = useGT();
  const actions = useVideoActions(video);
  const { current } = useCurrentShot(props);
  const [draft, setDraft] = useState<{ readonly shotId: string; readonly value: number } | null>(
    null,
  );
  if (current === undefined) return null;
  const value = draft?.shotId === current.id ? draft.value : Math.round(current.shot.focusX * 100);
  const save = () => {
    if (draft === null || draft.shotId !== current.id) return;
    void actions
      .edit(cut.id, gt`Reframe ${{ shot: current.name }}`, [
        { type: "update-shot", shotId: current.id, set: { focusX: draft.value / 100 } },
      ])
      .then(() => setDraft(null));
  };
  return (
    <div className="mb-2 rounded-lg border p-3 text-xs">
      <label className="block">
        <span className="mb-1.5 block truncate" dir="auto">
          {gt`Framing: ${{ shot: current.name }}`}
        </span>
        <input
          type="range"
          dir="ltr"
          min={0}
          max={100}
          value={value}
          disabled={!video.canEdit || current.lock !== undefined}
          className="h-4 w-full accent-foreground disabled:opacity-50"
          onChange={(event) =>
            setDraft({ shotId: current.id, value: Number(event.currentTarget.value) })
          }
          onPointerUp={save}
          onKeyUp={save}
          onBlur={save}
        />
      </label>
      <span className="flex justify-between text-muted-foreground" dir="ltr">
        <span>{gt`Left`}</span>
        <span>{gt`Right`}</span>
      </span>
    </div>
  );
}

function ShotList(props: CutViewProps & { readonly compact?: boolean }) {
  const { video, cut, shots } = props;
  const gt = useGT();
  const { current } = useCurrentShot(props);
  const selectedId = useVideoSession(video, (session) => session.shotId);
  return (
    <ul aria-label={gt`Shots`} className="mt-2 min-h-0 flex-1 overflow-y-auto">
      {shots.map((item) => (
        <li
          key={item.id}
          className={cn(
            "flex items-center gap-1 rounded-lg pe-1",
            selectedId === item.id
              ? "bg-info/20"
              : current?.id === item.id
                ? "bg-accent"
                : undefined,
          )}
        >
          <button
            type="button"
            aria-pressed={selectedId === item.id}
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-lg p-1 text-start outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            onClick={() => {
              video.session.setState({
                shotId: selectedId === item.id ? null : item.id,
                words: null,
                range: null,
              });
              seek(video.playback, item.placed.start);
            }}
          >
            <Frame
              folder={video}
              media={item.media}
              at={item.placed.pieces[0]?.in ?? item.shot.in}
              focusX={item.shot.focusX}
              className={"h-9 w-16 shrink-0 rounded-sm"}
            />
            <span className="flex min-w-0 flex-1 flex-col leading-snug">
              <b className="truncate font-medium text-sm" dir="auto">
                {item.name}
              </b>
              {props.compact ? null : (
                <small className="truncate text-muted-foreground text-xs" dir="auto">
                  {wordsAsText(item.words.filter(({ kept }) => kept)) || gt`No speech`}
                </small>
              )}
            </span>
            {props.compact ? null : (
              <span className="text-muted-foreground text-xs tabular-nums">
                {formatPosition(item.placed.start)}
              </span>
            )}
            <span className="w-11 whitespace-nowrap text-end text-muted-foreground text-xs tabular-nums">
              {formatDuration(item.placed.length)}
            </span>
          </button>
          <LockButton video={video} cutId={cut.id} item={item} />
        </li>
      ))}
    </ul>
  );
}

export function LockButton(props: {
  readonly video: VideoThread;
  readonly cutId: string;
  readonly item: CutShot;
}) {
  const gt = useGT();
  const actions = useVideoActions(props.video);
  const locked = props.item.lock !== undefined;
  return (
    <IconAction
      label={locked ? gt`Unlock shot` : gt`Lock shot: agents cannot change it`}
      pressed={locked}
      disabled={!props.video.canEdit}
      onClick={() => void actions.setLock(props.cutId, props.item.id, !locked)}
    >
      {locked ? <LockIcon /> : <LockOpenIcon />}
    </IconAction>
  );
}
