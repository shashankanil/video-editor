import { msg } from "gt-react";
import {
  AudioLinesIcon,
  Columns2Icon,
  FilmIcon,
  LayersIcon,
  SearchIcon,
  TextIcon,
  type LucideIcon,
} from "lucide-react";

import { useRightPanelStore, VIDEO_PANEL_VIEWS, type VideoPanelView } from "~/rightPanelStore";

import { useVideoThread } from "./videoThread";

export const VIDEO_SURFACES = {
  preview: { label: msg("Preview"), icon: FilmIcon, shortcut: "V" },
  script: { label: msg("Script"), icon: TextIcon, shortcut: "R" },
  changes: { label: msg("Changes"), icon: LayersIcon, shortcut: "C" },
  footage: { label: msg("Footage"), icon: SearchIcon, shortcut: "G" },
  timeline: { label: msg("Timeline"), icon: AudioLinesIcon, shortcut: "E" },
  compare: { label: msg("Compare"), icon: Columns2Icon, shortcut: "O" },
} as const satisfies Record<
  VideoPanelView,
  { readonly label: string; readonly icon: LucideIcon; readonly shortcut: string }
>;

/** Surfaces about code, which say nothing about a film. */
const CODE_SHORTCUTS = new Set(["D", "P", "L", "M"]);

/** The surfaces a video thread offers first, or null in any other thread. */
export function useVideoSurfaceActions() {
  const video = useVideoThread();
  if (video === null) return null;
  return VIDEO_PANEL_VIEWS.map((view) => ({
    ...VIDEO_SURFACES[view],
    available: true,
    disabledReason: "",
    onClick: () => useRightPanelStore.getState().openVideo(video.threadRef, view),
  }));
}

export const withVideoSurfaces = <Action extends { readonly shortcut: string }, Video>(
  video: ReadonlyArray<Video> | null,
  actions: ReadonlyArray<Action>,
): ReadonlyArray<Action | Video> =>
  video === null
    ? actions
    : [...video, ...actions.filter(({ shortcut }) => !CODE_SHORTCUTS.has(shortcut))];
