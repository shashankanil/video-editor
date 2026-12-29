import type { Footage, Lock, Media, Shot } from "@editor/video-contract/project";
import type { CutView, ProjectView, Timeline } from "@editor/video-contract/views";
import { shotIndexAt, shotName, wordsOfShot, type ShotWord } from "@t3tools/client-runtime/video";

import { useFootage } from "~/state/video";

import type { VideoFolder } from "./Frame";
import { seek, type PlaybackStore } from "./videoSession";

export interface CutShot {
  readonly id: string;
  readonly name: string;
  readonly shot: Shot;
  readonly placed: Timeline["shots"][number];
  readonly media: Media | undefined;
  readonly words: ReadonlyArray<ShotWord>;
  readonly lock: Lock | undefined;
}

/** A cut's shots in film order, with what is said in each. */
export function useCutShots(
  folder: VideoFolder,
  project: Pick<ProjectView, "media">,
  cut: CutView | null,
): ReadonlyArray<CutShot> {
  const mediaIds = [...new Set((cut?.content.shots ?? []).map(({ mediaId }) => mediaId))].sort();
  const footage = useFootage(folder, mediaIds);
  return cut === null ? [] : cutShots(cut, project, footage);
}

function cutShots(
  cut: CutView,
  project: Pick<ProjectView, "media">,
  footage: ReadonlyMap<string, Footage>,
): ReadonlyArray<CutShot> {
  const media = new Map(project.media.map((item) => [item.id, item]));
  const shots = new Map(cut.content.shots.map((shot) => [shot.id, shot]));
  return cut.timeline.shots.flatMap((placed) => {
    const shot = shots.get(placed.id);
    if (shot === undefined) return [];
    const source = media.get(shot.mediaId);
    return [
      {
        id: shot.id,
        name: shotName(shot, source?.name ?? ""),
        shot,
        placed,
        media: source,
        words: wordsOfShot(shot, footage.get(shot.mediaId)?.words ?? []),
        lock: cut.locks.find(({ shotId }) => shotId === shot.id),
      },
    ];
  });
}

/** Goes to the start of the next shot, or of this one before the one ahead of it. */
export function stepShot(playback: PlaybackStore, cut: Pick<CutView, "timeline">, by: 1 | -1) {
  const { shots } = cut.timeline;
  const { time } = playback.getState();
  const index = shotIndexAt(shots, time);
  const current = shots[index];
  if (current === undefined) return;
  const target = by < 0 && time - current.start > 0.5 ? current : shots[index + by];
  if (target !== undefined) seek(playback, target.start);
}
