import { useVideoThread } from "./videoThread";

const VIDEO_PANEL_WIDTH_STORAGE_KEY = "t3code:video-panel-width";

/** A film needs more room than a diff, so video projects keep a panel width of their own. */
export function useVideoPanelWidth(widthStorageKey: string | undefined) {
  if (useVideoThread() === null) return { widthStorageKey };
  return {
    widthStorageKey: VIDEO_PANEL_WIDTH_STORAGE_KEY,
    defaultWidth: Math.max(540, Math.floor(window.innerWidth * 0.48)),
  };
}
