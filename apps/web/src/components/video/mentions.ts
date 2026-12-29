import {
  filmTimeOf,
  formatLength,
  formatPosition,
  parseVideoMention,
  sourceTimeAt,
  shotIndexAt,
  videoMentionPath,
  wordsAsText,
} from "@t3tools/client-runtime/video";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react";

import type { ComposerCommandItem } from "../chat/ComposerCommandMenu";
import { useCutShots } from "./cutShots";
import { seek } from "./videoSession";
import { openVideoPanel, useVideoThread, type VideoThread } from "./videoThread";

const MOST_ITEMS = 7;
const AROUND_PLAYHEAD = 5;
const NO_FOLDER = { environmentId: "" as EnvironmentId, directory: "" };

/** The project's own records and copies: clips are offered by name, the rest is not for reading. */
const INTERNAL =
  /^(?:(?:cache|footage|media|previews|proposals|questions|versions)(?:\/|$)|project\.json$)/;

export function useIsVideoInternal(): (path: string) => boolean {
  const prefix = useVideoThread()?.mentionPrefix ?? null;
  return (path) =>
    prefix !== null && path.startsWith(prefix) && INTERNAL.test(path.slice(prefix.length));
}

/** Shots, the moment around the playhead, spoken words and clips for the composer's @ menu. */
export function useVideoMentionItems(): (input: {
  readonly query: string;
  readonly searchTarget: Extract<ComposerCommandItem, { type: "path" }>["searchTarget"];
}) => ReadonlyArray<ComposerCommandItem> {
  const gt = useGT();
  const video = useVideoThread();
  const shots = useCutShots(
    video ?? NO_FOLDER,
    video?.project ?? { media: [] },
    video?.cut ?? null,
  );
  return ({ query, searchTarget }) => {
    if (video === null) return [];
    const terms = query.trim().toLocaleLowerCase();
    const matches = (text: string) => text.toLocaleLowerCase().includes(terms);
    const item = (id: string, path: string, label: string, description: string) => ({
      id: `video:${id}`,
      type: "path" as const,
      path,
      pathKind: "file" as const,
      searchTarget,
      label,
      description,
    });
    const pathOf = (file: string) => `${video.mentionPrefix}${file}`;
    const range = ({ in: from, out }: { readonly in: number; readonly out: number }) => ({
      in: from,
      out,
    });
    const named = shots
      .filter(({ name, media }) => media !== undefined && matches(name))
      .map(({ id, name, shot, placed, media }) =>
        item(
          `shot:${id}`,
          videoMentionPath({ path: pathOf(media!.file), range: range(shot), shotId: id }),
          name,
          gt`Shot at ${{ time: formatPosition(placed.start) }}`,
        ),
      );
    const said =
      terms.length < 2
        ? []
        : shots.flatMap(({ id, words, media }) => {
            const kept = words.filter((word) => word.kept);
            const at = kept.findIndex(({ text }) => matches(text));
            if (at < 0 || media === undefined) return [];
            const phrase = kept.slice(at, at + 5);
            const text = wordsAsText(phrase);
            return [
              item(
                `words:${id}`,
                videoMentionPath({
                  path: pathOf(media.file),
                  range: { in: phrase[0]!.start, out: phrase.at(-1)!.end },
                  shotId: id,
                  words: text,
                }),
                `“${text}”`,
                gt`Words`,
              ),
            ];
          });
    const clips = video.project.media
      .filter(({ name }) => matches(name))
      .map((media) =>
        item(
          `clip:${media.id}`,
          pathOf(media.file),
          media.name,
          media.duration > 0
            ? gt`Clip, ${{ length: formatLength(media.duration) }}`
            : gt({ context: "a still image" })`Image`,
        ),
      );
    const around = terms === "" ? aroundPlayhead(video) : null;
    return [
      ...named.slice(0, terms === "" ? 3 : MOST_ITEMS),
      ...(around === null
        ? []
        : [item("range", around.path, around.label, gt`Time around the playhead`)]),
      ...said.slice(0, 2),
      ...clips,
    ].slice(0, MOST_ITEMS);
  };
}

function aroundPlayhead(video: VideoThread) {
  const { cut } = video;
  if (cut === null) return null;
  const { time } = video.playback.getState();
  const placed = cut.timeline.shots[shotIndexAt(cut.timeline.shots, time)];
  const shot = cut.content.shots.find(({ id }) => id === placed?.id);
  const media = video.project.media.find(({ id }) => id === shot?.mediaId);
  if (placed === undefined || shot === undefined || media === undefined) return null;
  const from = Math.max(placed.start, time - AROUND_PLAYHEAD);
  const to = Math.min(placed.start + placed.length, time + AROUND_PLAYHEAD);
  return {
    label: `${formatPosition(from)}–${formatPosition(to)}`,
    path: videoMentionPath({
      path: `${video.mentionPrefix}${media.file}`,
      range: { in: sourceTimeAt(placed, from), out: sourceTimeAt(placed, to) },
      shotId: shot.id,
    }),
  };
}

/** Shows a mentioned moment in Preview. False when the path is not one in this thread's cut. */
export function useOpenVideoMention(): (path: string) => boolean {
  const video = useVideoThread();
  return (path) => {
    const mention = parseVideoMention(path);
    const cut = video?.cut ?? null;
    if (video === null || cut === null || mention?.range === undefined) return false;
    const media = video.project.media.find(({ file }) => mention.path.endsWith(file));
    const shot =
      cut.content.shots.find(({ id }) => id === mention.shotId) ??
      cut.content.shots.find(
        ({ mediaId, in: from, out }) =>
          mediaId === media?.id && from < mention.range!.out && out > mention.range!.in,
      );
    const placed = cut.timeline.shots.find(({ id }) => id === shot?.id);
    if (placed === undefined) return false;
    openVideoPanel(video, "preview");
    seek(video.playback, filmTimeOf(placed, mention.range.in));
    return true;
  };
}
