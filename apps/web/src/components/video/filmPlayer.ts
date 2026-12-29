import { pieceIndexAt, type PlayPiece } from "@t3tools/client-runtime/video";

import type { PlaybackStore } from "./videoSession";

export interface FilmPiece extends PlayPiece {
  readonly kind: "video" | "image";
  readonly url: string | null;
  readonly volume: number;
  readonly style: Readonly<
    Record<"objectFit" | "objectPosition" | "transform" | "opacity", string>
  >;
}

export interface FilmClip {
  readonly id: string;
  readonly kind: "video" | "image" | "audio";
  readonly url: string | null;
  readonly start: number;
  readonly end: number;
  readonly in: number;
  readonly volume: number;
  readonly fadeIn: number;
  readonly fadeOut: number;
}

export interface Film {
  readonly length: number;
  readonly pieces: ReadonlyArray<FilmPiece>;
  readonly broll: ReadonlyArray<FilmClip>;
  readonly audio: ReadonlyArray<FilmClip>;
}

interface Deck {
  readonly video: HTMLVideoElement;
  readonly image: HTMLImageElement;
  url: string | null;
  /** Where the video should be once it can seek. */
  target: number | null;
}

const EMPTY: Film = { length: 0, pieces: [], broll: [], audio: [] };
/** The next cut is loaded this far ahead, so it starts without a gap. */
const JOIN = 1 / 60;
const DRIFT = 0.2;

/**
 * Plays a cut straight from its source files. Two decks take turns: while one plays, the other
 * waits at the next cut. Time comes from the playing file, so the picture never runs from its sound.
 */
export class FilmPlayer {
  readonly #stage: HTMLElement;
  readonly #playback: PlaybackStore;
  readonly #onError: (failed: boolean) => void;
  readonly #decks: readonly [Deck, Deck];
  readonly #overlay: Deck;
  readonly #sounds = new Map<string, HTMLAudioElement>();
  readonly #view: Window;
  #film = EMPTY;
  #front = 0;
  #index = -1;
  #playing = false;
  #frame = 0;
  #clock = 0;
  #seeks: number;
  readonly #stop: () => void;

  constructor(stage: HTMLElement, playback: PlaybackStore, onError: (failed: boolean) => void) {
    this.#stage = stage;
    this.#playback = playback;
    this.#onError = onError;
    this.#view = stage.ownerDocument.defaultView ?? window;
    this.#decks = [this.#makeDeck(), this.#makeDeck()];
    this.#overlay = this.#makeDeck();
    this.#overlay.video.muted = true;
    this.#seeks = playback.getState().seeks;
    const unsubscribe = playback.subscribe((state) => {
      if (state.seeks !== this.#seeks) {
        this.#seeks = state.seeks;
        this.#seek(state.time);
      }
      if (state.playing !== this.#playing) this.#setPlaying(state.playing);
    });
    // Frames stop in a hidden window, and the files would play on past their cuts.
    const document = stage.ownerDocument;
    const onVisibility = () => {
      if (document.hidden) playback.setState({ playing: false });
    };
    document.addEventListener("visibilitychange", onVisibility);
    this.#stop = () => {
      unsubscribe();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }

  setFilm(film: Film) {
    // A signed address changes when it is renewed; the file already playing stays as it is.
    const known = new Map(
      [...this.#film.pieces, ...this.#film.broll, ...this.#film.audio].flatMap((item) =>
        item.url === null ? [] : [[mediaKey(item.url), item.url] as const],
      ),
    );
    const keep = <Item extends { readonly url: string | null }>(item: Item): Item =>
      item.url === null ? item : { ...item, url: known.get(mediaKey(item.url)) ?? item.url };
    this.#film = {
      length: film.length,
      pieces: film.pieces.map(keep),
      broll: film.broll.map(keep),
      audio: film.audio.map(keep),
    };
    for (const [id, sound] of this.#sounds) {
      if (film.audio.some((clip) => clip.id === id)) continue;
      sound.pause();
      sound.removeAttribute("src");
      this.#sounds.delete(id);
    }
    const { time, playing } = this.#playback.getState();
    const next = Math.min(time, film.length);
    if (next !== time) this.#playback.setState({ time: next });
    this.#seek(next);
    if (playing !== this.#playing) this.#setPlaying(playing);
  }

  dispose() {
    this.#stop();
    this.#setPlaying(false);
    for (const deck of [...this.#decks, this.#overlay]) {
      deck.video.removeAttribute("src");
      deck.video.load();
      deck.video.remove();
      deck.image.remove();
    }
    for (const sound of this.#sounds.values()) {
      sound.pause();
      sound.removeAttribute("src");
    }
    this.#sounds.clear();
  }

  #makeDeck(): Deck {
    const document = this.#stage.ownerDocument;
    const video = document.createElement("video");
    const image = document.createElement("img");
    const deck: Deck = { video, image, url: null, target: null };
    video.playsInline = true;
    video.preload = "auto";
    video.disablePictureInPicture = true;
    image.alt = "";
    for (const element of [video, image]) {
      element.style.cssText = "position:absolute;inset:0;width:100%;height:100%;visibility:hidden";
      this.#stage.append(element);
    }
    const settle = () => {
      if (deck.target !== null && Math.abs(video.currentTime - deck.target) > 0.001) {
        const target = deck.target;
        deck.target = null;
        video.currentTime = target;
        return;
      }
      deck.target = null;
      if (deck === this.#decks[this.#front]) {
        this.#onError(false);
        this.#reveal();
      }
    };
    video.addEventListener("loadeddata", settle);
    video.addEventListener("seeked", settle);
    video.addEventListener("error", () => {
      if (video.getAttribute("src") === null || deck !== this.#decks[this.#front]) return;
      this.#onError(true);
      this.#playback.setState({ playing: false });
    });
    return deck;
  }

  /** Points a deck at a moment. While it is busy seeking, only the latest request is kept. */
  #cue(deck: Deck, piece: Pick<FilmPiece, "kind" | "url">, at: number) {
    if (piece.kind === "image") {
      if (deck.image.getAttribute("src") !== piece.url && piece.url !== null) {
        deck.image.src = piece.url;
      }
      return;
    }
    if (piece.url === null) return;
    if (deck.url !== piece.url) {
      deck.url = piece.url;
      deck.target = at;
      deck.video.src = piece.url;
      return;
    }
    if (deck.video.readyState < 1 || deck.video.seeking) {
      deck.target = at;
    } else if (Math.abs(deck.video.currentTime - at) > 0.001) {
      deck.video.currentTime = at;
    }
  }

  #reveal() {
    const piece = this.#film.pieces[this.#index];
    const front = this.#decks[this.#front];
    const back = this.#decks[1 - this.#front];
    if (front === undefined || back === undefined) return;
    // The last picture stays until the next one is ready, so scrubbing never flashes black.
    if (piece?.kind === "video" && (front.video.readyState < 2 || front.video.seeking)) return;
    for (const element of [front.video, front.image]) {
      const shown = piece !== undefined && (element === front.image) === (piece.kind === "image");
      element.style.visibility = shown ? "visible" : "hidden";
      if (shown) Object.assign(element.style, piece.style);
    }
    back.video.style.visibility = "hidden";
    back.image.style.visibility = "hidden";
  }

  #enter(index: number, at: number) {
    const piece = this.#film.pieces[index];
    this.#index = index;
    if (piece === undefined) {
      this.#reveal();
      return;
    }
    const other = this.#decks[1 - this.#front];
    if (
      piece.kind === "video" &&
      other !== undefined &&
      other.url === piece.url &&
      this.#decks[this.#front]?.url !== piece.url
    ) {
      this.#decks[this.#front]?.video.pause();
      this.#front = 1 - this.#front;
    }
    const front = this.#decks[this.#front]!;
    front.video.volume = Math.min(1, piece.volume);
    front.video.muted = piece.volume === 0;
    this.#cue(front, piece, at);
    this.#reveal();
    this.#prepareNext();
  }

  #prepareNext() {
    const piece = this.#film.pieces[this.#index];
    const next = this.#film.pieces[this.#index + 1];
    if (!this.#playing || piece === undefined || next === undefined || joins(piece, next)) return;
    this.#cue(this.#decks[1 - this.#front]!, next, next.in);
  }

  #seek(time: number) {
    const index = pieceIndexAt(this.#film.pieces, time);
    const piece = this.#film.pieces[index];
    this.#clock = this.#view.performance.now();
    this.#enter(index, piece === undefined ? 0 : piece.in + Math.max(0, time - piece.start));
    if (this.#playing) this.#playFront();
    this.#layer(time);
  }

  #playFront() {
    const piece = this.#film.pieces[this.#index];
    const front = this.#decks[this.#front]!;
    if (piece?.kind !== "video") {
      front.video.pause();
      return;
    }
    if (front.video.paused) front.video.play().catch(() => undefined);
  }

  #setPlaying(playing: boolean) {
    this.#playing = playing;
    this.#view.cancelAnimationFrame(this.#frame);
    if (!playing) {
      for (const deck of [...this.#decks, this.#overlay]) deck.video.pause();
      for (const sound of this.#sounds.values()) sound.pause();
      return;
    }
    const { time } = this.#playback.getState();
    if (this.#film.length > 0 && time >= this.#film.length - 0.05) {
      this.#playback.setState({ time: 0 });
      this.#seek(0);
    } else {
      this.#clock = this.#view.performance.now();
      this.#prepareNext();
      this.#playFront();
    }
    this.#frame = this.#view.requestAnimationFrame(this.#tick);
  }

  readonly #tick = (now: number) => {
    if (!this.#playing) return;
    const piece = this.#film.pieces[this.#index];
    if (piece !== undefined) {
      const front = this.#decks[this.#front]!;
      const before = this.#playback.getState().time;
      const waiting = front.video.seeking || front.target !== null || front.video.readyState < 2;
      const time =
        piece.kind === "image"
          ? before + (now - this.#clock) / 1000
          : waiting
            ? before
            : piece.start + front.video.currentTime - piece.in;
      this.#clock = now;
      if (time >= piece.end - JOIN) this.#advance(piece);
      else if (time !== before) this.#playback.setState({ time: Math.max(piece.start, time) });
      this.#layer(this.#playback.getState().time);
    }
    if (this.#playing) this.#frame = this.#view.requestAnimationFrame(this.#tick);
  };

  #advance(piece: FilmPiece) {
    const next = this.#film.pieces[this.#index + 1];
    if (next === undefined) {
      this.#playback.setState({ time: this.#film.length, playing: false });
      return;
    }
    if (joins(piece, next)) {
      this.#index += 1;
      this.#reveal();
      this.#prepareNext();
    } else {
      this.#decks[this.#front]!.video.pause();
      this.#front = 1 - this.#front;
      const front = this.#decks[this.#front]!;
      this.#index += 1;
      front.video.volume = Math.min(1, next.volume);
      front.video.muted = next.volume === 0;
      this.#cue(front, next, next.in);
      this.#reveal();
      this.#prepareNext();
      this.#playFront();
    }
    this.#playback.setState({ time: next.start });
  }

  /** B-roll over the picture, and music under it. */
  #layer(time: number) {
    const cover = this.#film.broll.findLast((clip) => time >= clip.start && time < clip.end);
    const { video, image } = this.#overlay;
    if (cover === undefined) {
      video.style.visibility = "hidden";
      image.style.visibility = "hidden";
      video.pause();
    } else {
      const at = cover.in + time - cover.start;
      const shown = cover.kind === "image" ? image : video;
      if (
        this.#overlay.url !== cover.url ||
        !this.#playing ||
        Math.abs(video.currentTime - at) > DRIFT
      ) {
        this.#cue(
          this.#overlay,
          { kind: cover.kind === "image" ? "image" : "video", url: cover.url },
          at,
        );
      }
      shown.style.objectFit = "cover";
      shown.style.visibility = "visible";
      (shown === image ? video : image).style.visibility = "hidden";
      if (this.#playing && cover.kind === "video" && video.paused) {
        video.play().catch(() => undefined);
      }
    }
    for (const clip of this.#film.audio) this.#sound(clip, time);
  }

  #sound(clip: FilmClip, time: number) {
    const active = this.#playing && time >= clip.start && time < clip.end;
    let sound = this.#sounds.get(clip.id);
    if (!active || clip.url === null) {
      sound?.pause();
      return;
    }
    if (sound === undefined) {
      sound = this.#stage.ownerDocument.createElement("audio");
      sound.src = clip.url;
      this.#sounds.set(clip.id, sound);
    }
    const at = clip.in + time - clip.start;
    if (Math.abs(sound.currentTime - at) > DRIFT && !sound.seeking) sound.currentTime = at;
    const fade = Math.min(
      clip.fadeIn > 0 ? (time - clip.start) / clip.fadeIn : 1,
      clip.fadeOut > 0 ? (clip.end - time) / clip.fadeOut : 1,
      1,
    );
    sound.volume = Math.min(1, Math.max(0, clip.volume * fade));
    if (sound.paused) sound.play().catch(() => undefined);
  }
}

/** The file runs straight on, as when a shot was split without cutting anything. */
const joins = (piece: FilmPiece, next: FilmPiece) =>
  piece.kind === "video" &&
  next.kind === "video" &&
  piece.mediaId === next.mediaId &&
  Math.abs(piece.in + piece.end - piece.start - next.in) < 0.002;

/** Two signed addresses of one file differ only in the signature before its name. */
const mediaKey = (url: string) => url.slice(url.lastIndexOf("/") + 1);
