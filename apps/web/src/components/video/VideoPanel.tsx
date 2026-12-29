import { T, useGT } from "gt-react";
import { AudioLinesIcon, FilmIcon, LayersIcon, TextIcon } from "lucide-react";
import type { KeyboardEvent } from "react";

import type { VideoPanelView } from "~/rightPanelStore";

import { ChangesView } from "./ChangesView";
import { CompareView } from "./CompareView";
import { stepShot, useCutShots } from "./cutShots";
import { FootageView } from "./FootageView";
import { PreviewView } from "./PreviewView";
import { ScriptView } from "./ScriptView";
import { TimelineView } from "./TimelineView";
import { VideoEmpty } from "./VideoEmpty";
import { togglePlaying } from "./videoSession";
import { useShownCut, useVideoActions, useVideoThread, type VideoThread } from "./videoThread";

export function VideoPanel(props: { readonly view: VideoPanelView; readonly visible: boolean }) {
  const video = useVideoThread();
  // A hidden player would keep its files open and its sound on.
  if (!props.visible) return null;
  if (video === null) {
    return (
      <p className="p-6 text-muted-foreground text-sm">
        <T>This folder has no video project.</T>
      </p>
    );
  }
  return <ThreadPanel video={video} view={props.view} />;
}

function ThreadPanel({
  video,
  view,
}: {
  readonly video: VideoThread;
  readonly view: VideoPanelView;
}) {
  const gt = useGT();
  const actions = useVideoActions(video);
  const { cut, proposalIds } = useShownCut(video);
  const shots = useCutShots(video, video.project, cut);
  const proposed = proposalIds.length > 0;
  const touched = new Set(
    (video.cut?.proposals ?? [])
      .filter(({ id }) => proposalIds.includes(id))
      .flatMap(({ changes }) =>
        changes.flatMap((change) => ("shotId" in change && change.shotId ? [change.shotId] : [])),
      ),
  );

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const target = event.target as HTMLElement;
    if (event.defaultPrevented || target.closest("input, textarea, [contenteditable]")) return;
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z" && cut !== null) {
      event.preventDefault();
      if (!video.canEdit) return;
      void (event.shiftKey ? actions.redo(cut.id) : actions.undo(cut.id));
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey || view === "compare") return;
    if (event.key === " " && target.closest("button, [role=button]") === null) {
      event.preventDefault();
      togglePlaying(video.playback);
    } else if (cut !== null && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
      event.preventDefault();
      stepShot(video.playback, cut, event.key === "ArrowUp" ? -1 : 1);
    }
  };

  const content = () => {
    if (view === "compare") return <CompareView video={video} />;
    if (cut === null) {
      return (
        <VideoEmpty icon={FilmIcon} title={gt`No cut yet`}>
          {gt`This thread gets its own cut of the film with your first message.`}
        </VideoEmpty>
      );
    }
    const shared = { video, cut, shots, proposed, touched };
    if (view === "footage") return <FootageView {...shared} />;
    if (shots.length === 0) {
      return (
        <VideoEmpty
          icon={
            { preview: FilmIcon, script: TextIcon, changes: LayersIcon, timeline: AudioLinesIcon }[
              view
            ]
          }
          title={gt`Nothing placed yet`}
        >
          {gt`Shots appear here as ${{ agent: video.agentName }} places them.`}
        </VideoEmpty>
      );
    }
    switch (view) {
      case "preview":
        return <PreviewView {...shared} />;
      case "script":
        return <ScriptView {...shared} />;
      case "changes":
        return <ChangesView {...shared} />;
      case "timeline":
        return <TimelineView {...shared} />;
    }
  };
  return (
    <section
      tabIndex={-1}
      aria-label={gt`Video`}
      className="flex min-h-0 flex-1 flex-col overflow-hidden outline-none"
      onKeyDown={onKeyDown}
    >
      {content()}
    </section>
  );
}
