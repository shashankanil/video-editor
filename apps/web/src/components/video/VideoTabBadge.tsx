import { useGT } from "gt-react";

import type { VideoPanelView } from "~/rightPanelStore";
import { useEnvironmentQuery } from "~/state/query";
import { videoEnvironment } from "~/state/video";

import { useVideoSession, useVideoThread, type VideoThread } from "./videoThread";

/** How many changes still wait for the user, on the Changes tab. */
export function VideoTabBadge({ view }: { readonly view: VideoPanelView }) {
  const video = useVideoThread();
  return view === "changes" && video !== null && video.cut !== null ? (
    <PendingChanges video={video} cutId={video.cut.id} />
  ) : null;
}

function PendingChanges({ video, cutId }: { readonly video: VideoThread; readonly cutId: string }) {
  const gt = useGT();
  const against = useVideoSession(video, (session) => session.against);
  const comparison = useEnvironmentQuery(
    videoEnvironment.comparison({
      environmentId: video.environmentId,
      input: { directory: video.directory, cutId, against },
    }),
  ).data;
  const count = comparison?.items.filter(({ state }) => state === "pending").length ?? 0;
  return count === 0 ? null : (
    <span
      aria-label={gt`${{ count }} to review`}
      className="min-w-4 shrink-0 rounded-full bg-proposal/15 px-1 text-center font-bold text-3xs text-proposal-foreground leading-4"
    >
      {count}
    </span>
  );
}
