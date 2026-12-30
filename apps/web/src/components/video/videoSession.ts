import { createStore, type StoreApi } from "zustand/vanilla";

/** Where a player is. `seeks` counts jumps, so a player can tell one from its own progress. */
export interface Playback {
  readonly time: number;
  readonly playing: boolean;
  readonly seeks: number;
}

export type PlaybackStore = StoreApi<Playback>;

export const createPlayback = (): PlaybackStore =>
  createStore(() => ({ time: 0, playing: false, seeks: 0 }));

export const seek = (playback: PlaybackStore, time: number) =>
  playback.setState(({ seeks }) => ({ time: Math.max(0, time), seeks: seeks + 1 }));

export const togglePlaying = (playback: PlaybackStore) =>
  playback.setState(({ playing }) => ({ playing: !playing }));

/** Words of one shot, as places in its file's transcript. `from` is where the selection began. */
export interface SelectedWords {
  readonly shotId: string;
  readonly from: number;
  readonly to: number;
}

/** What the user has picked in one thread's panel. It outlives the panel, not the app. */
export interface VideoSession {
  readonly shotId: string | null;
  readonly words: SelectedWords | null;
  /** Seconds of the film. */
  readonly range: { readonly in: number; readonly out: number } | null;
  /** Whether the panel shows the cut as it is or with what the agent proposes. */
  readonly showsProposals: boolean;
  /** One proposal being looked at alone; null shows all that wait. */
  readonly proposalId: string | null;
  /** What Changes compares the cut with. */
  readonly against: string;
  readonly openChangeId: string | null;
  readonly footageQuery: string;
  /** The two cuts in Compare. */
  readonly compared: { readonly a: string; readonly b: string } | null;
  /** Clips the user left out of the thread being started. */
  readonly skippedMedia: ReadonlyArray<string>;
  /** The name this app gave the thread's cut, so a later title can replace it. */
  readonly givenName: string | null;
  /** Renders the user has closed the download question for. */
  readonly rendererHiddenFor: ReadonlyArray<string>;
}

export interface VideoThreadStores {
  readonly playback: PlaybackStore;
  readonly session: StoreApi<VideoSession>;
}

const stores = new Map<string, VideoThreadStores>();

export function videoStoresOf(threadKey: string): VideoThreadStores {
  const existing = stores.get(threadKey);
  if (existing !== undefined) return existing;
  const created: VideoThreadStores = {
    playback: createPlayback(),
    session: createStore(() => ({
      shotId: null,
      words: null,
      range: null,
      showsProposals: true,
      proposalId: null,
      against: "footage",
      openChangeId: null,
      footageQuery: "",
      compared: null,
      skippedMedia: [],
      givenName: null,
      rendererHiddenFor: [],
    })),
  };
  stores.set(threadKey, created);
  return created;
}
