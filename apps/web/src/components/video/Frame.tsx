import type { Media } from "@editor/video-contract/project";

import { useAssetUrlState } from "~/assets/assetUrls";
import { useEnvironmentQuery } from "~/state/query";
import { videoEnvironment } from "~/state/video";
import { cn } from "~/lib/utils";

import type { VideoThread } from "./videoThread";

export type VideoFolder = Pick<VideoThread, "environmentId" | "directory">;

export const mediaResource = (directory: string, path: string) =>
  ({ _tag: "draft-workspace-file", cwd: directory, path }) as const;

/** A still from a source file. It fills its box; the box sets the shape. */
export function Frame(props: {
  readonly folder: VideoFolder;
  readonly media: Media | undefined;
  readonly at: number;
  /** The part to keep when the picture is cropped, from 0 to 1. */
  readonly focusX?: number;
  readonly className?: string;
}) {
  const { folder, media } = props;
  const still = useEnvironmentQuery(
    media?.kind === "video"
      ? videoEnvironment.frame({
          environmentId: folder.environmentId,
          input: {
            directory: folder.directory,
            mediaId: media.id,
            at: Math.round(props.at * 10) / 10,
          },
        })
      : null,
  ).data;
  const path =
    media?.kind === "image"
      ? media.file
      : still === null
        ? null
        : still.path.slice(folder.directory.length).replace(/^[/\\]+/, "");
  const url = useAssetUrlState(
    folder.environmentId,
    path === null ? null : mediaResource(folder.directory, path),
  );
  return (
    <span className={cn("block overflow-hidden bg-muted", props.className)}>
      {url._tag === "Success" ? (
        <img
          src={url.url}
          alt=""
          decoding="async"
          draggable={false}
          className="size-full object-cover"
          style={{ objectPosition: `${(props.focusX ?? 0.5) * 100}% 35%` }}
        />
      ) : null}
    </span>
  );
}
