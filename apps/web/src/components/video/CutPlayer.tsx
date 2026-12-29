import type { CutView, ProjectView } from "@editor/video-contract/views";
import { playPieces } from "@t3tools/client-runtime/video";
import { T } from "gt-react";
import { useEffect, useState } from "react";
import { useStore } from "zustand";

import { useAssetUrls } from "~/assets/assetUrls";
import { cn } from "~/lib/utils";

import { mediaResource, type VideoFolder } from "./Frame";
import { FilmPlayer, type Film, type FilmClip } from "./filmPlayer";
import type { PlaybackStore } from "./videoSession";

/** Plays a cut in place, with its captions and titles. Fills the width or height it is given. */
export function CutPlayer(props: {
  readonly folder: VideoFolder;
  readonly project: Pick<ProjectView, "media">;
  readonly cut: Pick<CutView, "content" | "timeline">;
  readonly playback: PlaybackStore;
  readonly label: string;
  /** What the frame is fitted into. */
  readonly className?: string;
}) {
  const { cut, folder, playback, project } = props;
  const [player, setPlayer] = useState<FilmPlayer | null>(null);
  const [failed, setFailed] = useState(false);

  const used = new Set(
    [...cut.content.shots, ...cut.content.broll, ...cut.content.audio].map(
      ({ mediaId }) => mediaId,
    ),
  );
  const media = project.media.filter(({ id }) => used.has(id));
  const urls = useAssetUrls(
    folder.environmentId,
    media.map(({ file }) => mediaResource(folder.directory, file)),
  );
  const film = filmOf(cut, media, urls);

  // The player owns media elements outside React and lives as long as this stage.
  const attach = (stage: HTMLDivElement | null) => {
    if (stage === null) return;
    const created = new FilmPlayer(stage, playback, setFailed);
    setPlayer(created);
    return () => {
      created.dispose();
      setPlayer(null);
    };
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands the cut to the player, which lives outside React
  useEffect(() => {
    player?.setFilm(film);
  }, [player, film]);

  const upright = cut.content.aspect === "9:16";
  return (
    <div
      className={cn(
        "flex min-h-0 min-w-0 items-center justify-center @container-size",
        props.className,
      )}
    >
      <div
        role="img"
        aria-label={props.label}
        className={cn(
          "relative overflow-hidden rounded-lg bg-black text-white ring-1 ring-border",
          upright
            ? "aspect-9/16 h-[min(100cqh,calc(100cqw*16/9))]"
            : "aspect-video w-[min(100cqw,calc(100cqh*16/9))]",
        )}
      >
        <div ref={attach} className="absolute inset-0" />
        <FilmText cut={cut} playback={playback} />
        {failed ? (
          <p className="absolute inset-0 grid place-items-center bg-black/80 p-6 text-center text-sm">
            <T>This file cannot be played here. It can still be edited and exported.</T>
          </p>
        ) : null}
      </div>
    </div>
  );
}

/** Sizes match the exported film: shares of the frame's width. */
function FilmText(props: {
  readonly cut: Pick<CutView, "content" | "timeline">;
  readonly playback: PlaybackStore;
}) {
  const { content, timeline } = props.cut;
  const shown = <Item extends { id: string; start: number; length: number }>(
    items: ReadonlyArray<Item>,
    time: number,
  ) => items.find((item) => time >= item.start && time < item.start + item.length)?.id ?? null;
  const captionId = useStore(props.playback, ({ time }) => shown(timeline.captions, time));
  const titleId = useStore(props.playback, ({ time }) => shown(timeline.titles, time));
  const caption = timeline.captions.find(({ id }) => id === captionId);
  const title = content.titles.find(({ id }) => id === titleId);
  const upright = content.aspect === "9:16";
  const share = (size: number) => `${size * 100}cqw`;
  const shadow = { textShadow: "0 0.06em 0.25em rgb(0 0 0 / 0.8)" };
  return (
    <div className="pointer-events-none absolute inset-0 @container">
      {title === undefined ? null : title.style === "center" ? (
        <div
          className="absolute inset-x-[6%] inset-y-0 flex flex-col justify-center whitespace-pre-line text-center font-bold"
          style={{ ...shadow, lineHeight: 1.1, fontSize: share(upright ? 0.1 : 0.065) }}
        >
          <span>{title.text}</span>
          {title.subtitle === "" ? null : (
            <small className="block font-normal" style={{ marginTop: "0.8em", fontSize: "0.5em" }}>
              {title.subtitle}
            </small>
          )}
        </div>
      ) : (
        <div
          className="absolute inset-x-[6%] bottom-[20%] whitespace-pre-line font-bold"
          style={{ ...shadow, lineHeight: 1.1, fontSize: share(upright ? 0.055 : 0.032) }}
        >
          <span>{title.text}</span>
          {title.subtitle === "" ? null : (
            <small className="block font-normal" style={{ marginTop: "0.8em", fontSize: "0.5em" }}>
              {title.subtitle}
            </small>
          )}
        </div>
      )}
      {caption === undefined ? null : (
        <div
          className={cn(
            "absolute inset-x-[6%] whitespace-pre-line text-center font-semibold",
            caption.position === "top" ? "top-[7%]" : "bottom-[7%]",
          )}
          style={{
            ...shadow,
            lineHeight: 1.3,
            fontSize: share((upright ? 0.066 : 0.037) * content.captionStyle.size),
          }}
        >
          {caption.text}
        </div>
      )}
    </div>
  );
}

function filmOf(
  cut: Pick<CutView, "content" | "timeline">,
  media: ReadonlyArray<ProjectView["media"][number]>,
  urls: ReadonlyArray<string | null>,
): Film {
  const sources = new Map(
    media.map((item, index) => [item.id, { ...item, url: urls[index] ?? null }]),
  );
  const shots = new Map(cut.content.shots.map((shot) => [shot.id, shot]));
  const clips = (
    placed: ReadonlyArray<{ readonly id: string; readonly start: number; readonly length: number }>,
    items: ReadonlyArray<{
      readonly id: string;
      readonly mediaId: string;
      readonly in: number;
      readonly volume?: number;
      readonly fadeIn?: number;
      readonly fadeOut?: number;
    }>,
  ): ReadonlyArray<FilmClip> =>
    placed.flatMap(({ id, start, length }) => {
      const item = items.find((candidate) => candidate.id === id);
      const source = item === undefined ? undefined : sources.get(item.mediaId);
      if (item === undefined || source === undefined) return [];
      return [
        {
          id,
          kind: source.kind,
          url: source.url,
          start,
          end: start + length,
          in: item.in,
          volume: item.volume ?? 0,
          fadeIn: item.fadeIn ?? 0,
          fadeOut: item.fadeOut ?? 0,
        },
      ];
    });
  return {
    length: cut.timeline.length,
    pieces: playPieces(cut).map((piece) => {
      const shot = shots.get(piece.shotId)!;
      const source = sources.get(piece.mediaId);
      return {
        ...piece,
        kind: source?.kind === "image" ? "image" : "video",
        url: source?.url ?? null,
        volume: source?.hasAudio === true ? shot.volume : 0,
        style: {
          objectFit: shot.fit,
          objectPosition: `${shot.focusX * 100}% 50%`,
          transform: `translateX(${shot.offsetX * 100}%) scale(${shot.scale})`,
          opacity: String(shot.opacity),
        },
      };
    }),
    broll: clips(cut.timeline.broll, cut.content.broll),
    audio: clips(cut.timeline.audio, cut.content.audio),
  };
}
