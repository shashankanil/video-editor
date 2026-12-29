import type { CutSummary } from "@editor/video-contract/views";
import { useGT } from "gt-react";

import { toastManager } from "../ui/toast";
import { useVideoActions, type VideoThread } from "./videoThread";

/** Makes a cut the main one. The toast and the thread both offer the way back. */
export function useBringIntoMain(video: VideoThread) {
  const gt = useGT();
  const actions = useVideoActions(video);
  return (cut: Pick<CutSummary, "id" | "name">) =>
    void actions.bringIntoMain(cut.id).then((main) => {
      if (main === null) return;
      toastManager.add({
        type: "success",
        title: gt`${{ cut: cut.name }} is now the main cut`,
        actionProps: {
          children: gt`Undo`,
          onClick: () => void actions.undo(video.main.id),
        },
      });
    });
}
