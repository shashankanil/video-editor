import type { CutView } from "@editor/video-contract/views";
import { cn } from "~/lib/utils";

import { Frame, type VideoFolder } from "./Frame";
import type { ProjectView } from "@editor/video-contract/views";

/** Above this many shots a strip shows some of them, or each would be thinner than a pixel. */
const MOST_FRAMES = 60;

/** One still per shot, as wide as the shot is long. */
export function FilmStrip(props: {
  readonly folder: VideoFolder;
  readonly project: Pick<ProjectView, "media">;
  readonly cut: Pick<CutView, "content" | "timeline">;
  /** Seconds the full width stands for, to draw two cuts to one scale. */
  readonly scale?: number;
  readonly marked?: ReadonlySet<string>;
  readonly selectedId?: string | null;
  readonly className?: string;
}) {
  const { cut, project } = props;
  const shots = new Map(cut.content.shots.map((shot) => [shot.id, shot]));
  const every = Math.max(1, Math.ceil(cut.timeline.shots.length / MOST_FRAMES));
  const span = props.scale ?? cut.timeline.length;
  return (
    <span className={cn("flex w-full gap-px overflow-hidden", props.className)}>
      {cut.timeline.shots.map((placed, index) => {
        const shot = shots.get(placed.id);
        if (shot === undefined) return null;
        return (
          <span
            key={placed.id}
            className="relative min-w-0 shrink"
            style={{ flexBasis: `${(placed.length / Math.max(span, 0.01)) * 100}%` }}
          >
            {index % every === 0 ? (
              <Frame
                folder={props.folder}
                media={project.media.find(({ id }) => id === shot.mediaId)}
                at={placed.pieces[0]?.in ?? shot.in}
                focusX={shot.focusX}
                className="size-full"
              />
            ) : (
              <span className="block size-full bg-muted" />
            )}
            {props.selectedId === placed.id ? (
              <span className="absolute inset-0 border-2 border-info" />
            ) : props.marked?.has(placed.id) ? (
              <span className="absolute inset-0 border-2 border-proposal" />
            ) : null}
          </span>
        );
      })}
    </span>
  );
}
