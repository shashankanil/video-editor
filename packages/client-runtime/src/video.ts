/** Rules the video screens share: lengths, where a moment of the film comes from, and mentions. */
import type {
  Change,
  CutContent,
  Footage,
  Proposal,
  Shot,
  Word,
} from "@editor/video-contract/project";
import type {
  CutSummary,
  CutView,
  RenderJob,
  Timeline,
  VersionView,
} from "@editor/video-contract/views";

const pad = (value: number) => String(value).padStart(2, "0");

/** `1:43`, or `1:02:03` from an hour up. */
export function formatLength(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  return hours > 0
    ? `${hours}:${pad(minutes)}:${pad(total % 60)}`
    : `${minutes}:${pad(total % 60)}`;
}

/** Where a playhead is, which must not read as a second it has not reached. */
export const formatPosition = (seconds: number) => formatLength(Math.floor(seconds + 1e-3));

/** `2.1 s`, `10 s`, and `1:12` from a minute up. */
export function formatDuration(seconds: number): string {
  if (seconds >= 59.5) return formatLength(seconds);
  return `${seconds >= 10 ? Math.round(seconds) : Number(seconds.toFixed(1))} s`;
}

/** What a change adds to the film: `−2.1 s`, `+1:12`. Empty when nothing changes. */
export const formatDelta = (seconds: number) =>
  Math.abs(seconds) < 0.05 ? "" : `${seconds < 0 ? "−" : "+"}${formatDuration(Math.abs(seconds))}`;

type TimelineShot = Timeline["shots"][number];

/** The shot on screen at a time in the film; the last one at its end. */
export function shotIndexAt(shots: ReadonlyArray<TimelineShot>, time: number): number {
  let low = 0;
  let high = shots.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (shots[middle]!.start <= time + 1e-6) low = middle;
    else high = middle - 1;
  }
  return high < 0 ? -1 : low;
}

/** The second of the source file that plays at a time in the film. */
export function sourceTimeAt(shot: TimelineShot, time: number): number {
  let piece = shot.pieces[0];
  for (const next of shot.pieces) if (next.start <= time + 1e-6) piece = next;
  if (piece === undefined) return 0;
  return Math.min(piece.out, piece.in + Math.max(0, time - piece.start));
}

/** Where a second of the source file is in the film, or the first kept moment after it. */
export function filmTimeOf(shot: TimelineShot, sourceTime: number): number {
  for (const piece of shot.pieces) {
    if (sourceTime < piece.out) return piece.start + Math.max(0, sourceTime - piece.in);
  }
  return shot.start + shot.length;
}

export interface ShotWord extends Word {
  /** Its place in the file's transcript. */
  readonly index: number;
  readonly kept: boolean;
}

/** The words of the footage a shot covers, including the ones cut out of it. */
export function wordsOfShot(shot: Shot, words: ReadonlyArray<Word>): ReadonlyArray<ShotWord> {
  return words.flatMap((word, index) => {
    const middle = (word.start + word.end) / 2;
    if (middle < shot.in || middle >= shot.out) return [];
    const kept = !shot.removed.some((range) => middle >= range.in && middle < range.out);
    return [{ ...word, index, kept }];
  });
}

export const wordsAsText = (words: ReadonlyArray<Pick<Word, "text">>) =>
  words
    .map(({ text }) => text.trim())
    .join(" ")
    .replace(/\s+([,.!?;:])/g, "$1");

export interface WordSelection {
  readonly shotId: string;
  readonly mediaId: string;
  readonly words: ReadonlyArray<ShotWord>;
}

/** Seconds of film the selected words take up. */
export const selectionLength = (selection: ReadonlyArray<WordSelection>) =>
  selection.reduce((total, { words }) => {
    const first = words[0];
    const last = words.at(-1);
    return first === undefined || last === undefined ? total : total + last.end - first.start;
  }, 0);

/** Cuts the selected words, or puts them back when all of them are already cut. */
export function changesForWords(selection: ReadonlyArray<WordSelection>): {
  readonly restores: boolean;
  readonly changes: ReadonlyArray<Change>;
} {
  const restores = selection.every(({ words }) => words.every(({ kept }) => !kept));
  return {
    restores,
    changes: selection.flatMap(({ shotId, words }) => {
      const first = words[0];
      const last = words.at(-1);
      if (first === undefined || last === undefined) return [];
      return [
        {
          type: restores ? ("restore-range" as const) : ("cut-range" as const),
          shotId,
          in: first.start,
          out: last.end,
        },
      ];
    }),
  };
}

/** What a shot is called when nobody named it: its first words, or the file it came from. */
export function shotName(
  shot: Pick<Shot, "label" | "in" | "out" | "removed" | "mediaId">,
  mediaName: string,
): string {
  return shot.label.trim() || mediaName.replace(/\.[^.]+$/, "");
}

// ── Mentions ──────────────────────────────────────────────────

/**
 * A clip, a shot, a stretch of time or some words, written as a file mention with a media fragment:
 * `media/talk.mp4#t=12.4,15.2&shot=shot_1&say=we started here`. Every agent and client can read it.
 */
export interface VideoMention {
  /** Path of the media file, as the composer mentions it. */
  readonly path: string;
  readonly range?: { readonly in: number; readonly out: number };
  readonly shotId?: string;
  readonly words?: string;
}

const MENTION_WORDS_MAX = 160;
const second = (value: number) => String(Number(value.toFixed(2)));

export function videoMentionPath({ path, range, shotId, words }: VideoMention): string {
  if (range === undefined) return path;
  const said =
    words
      ?.replace(/[&#/\\]/g, " ")
      .replace(/\s+/g, " ")
      .trim() ?? "";
  const short =
    said.length <= MENTION_WORDS_MAX
      ? said
      : `${said.slice(0, MENTION_WORDS_MAX / 2).trimEnd()} … ${said.slice(-MENTION_WORDS_MAX / 2).trimStart()}`;
  return [
    `${path}#t=${second(range.in)},${second(range.out)}`,
    ...(shotId === undefined ? [] : [`shot=${shotId}`]),
    ...(short === "" ? [] : [`say=${short}`]),
  ].join("&");
}

export function parseVideoMention(mention: string): VideoMention | null {
  const match = /^(.+)#t=([\d.]+),([\d.]+)((?:&(?:shot|say)=[^&]*)*)$/.exec(mention);
  if (match === null) return null;
  const [, path, start, end, rest] = match;
  const range = { in: Number(start), out: Number(end) };
  if (!Number.isFinite(range.in) || !Number.isFinite(range.out)) return null;
  const shotId = /&shot=([^&]*)/.exec(rest!)?.[1];
  const words = /&say=([^&]*)/.exec(rest!)?.[1];
  return {
    path: path!,
    range,
    ...(shotId === undefined ? {} : { shotId }),
    ...(words === undefined ? {} : { words }),
  };
}

/** Imported files carry their id in front of the name they had. */
const IMPORTED_FILE = /^media_[0-9a-f]+-/;

/** Prose that names imported files, with the names they had. */
export const withoutMediaIds = (text: string) => text.replace(/\bmedia_[0-9a-f]{12}-/g, "");

/** What a chip for this path says when it is footage or a part of it; null for any other file. */
export function videoPathLabel(path: string): string | null {
  const mention = parseVideoMention(path);
  if (mention !== null) return videoMentionLabel(mention);
  return IMPORTED_FILE.test(path.slice(path.lastIndexOf("/") + 1))
    ? videoMentionLabel({ path })
    : null;
}

/** What a mention's chip says: `“we started here”` or `talk.mp4 0:12–0:15`. */
export function videoMentionLabel(mention: VideoMention): string {
  if (mention.words !== undefined) return `“${mention.words}”`;
  const name = mention.path.slice(mention.path.lastIndexOf("/") + 1).replace(IMPORTED_FILE, "");
  return mention.range === undefined
    ? name
    : `${name} ${formatPosition(mention.range.in)}–${formatPosition(mention.range.out)}`;
}

// ── Cuts and threads ──────────────────────────────────────────

export const cutOfThread = <Summary extends Pick<CutSummary, "threadId">>(
  cuts: ReadonlyArray<Summary>,
  threadId: string,
) => cuts.find((cut) => cut.threadId === threadId) ?? null;

/** What a thread's row says about its cut, on top of whether the agent is running. */
export type CutStatus = "working" | "needs-you" | "review" | "done";

export function cutStatus(
  cut: Pick<CutSummary, "hasQuestion" | "pendingProposals" | "inMain" | "shotCount" | "canUndo">,
  agent: { readonly working: boolean; readonly waiting: boolean },
): CutStatus | null {
  if (agent.waiting || (cut.hasQuestion && !agent.working)) return "needs-you";
  if (agent.working) return "working";
  if (cut.inMain && cut.canUndo) return "done";
  if (cut.pendingProposals > 0 || cut.canUndo) return "review";
  return null;
}

/** A name for a new thread's cut, from its title: `two-minute-film`. */
export function cutNameFromTitle(title: string): string {
  const words = title
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(" ")
    .slice(0, 4);
  return words.join("-").slice(0, 40) || "new-cut";
}

// ── Cards in the conversation ─────────────────────────────────

/** Something the project knows that belongs beside the messages. `ref` names it in the project. */
export interface VideoCard {
  readonly type: "cut" | "proposal" | "render" | "main";
  readonly ref: string;
  readonly at: string;
  /** The newest cut card, which shows the cut as it is now. Older ones are history. */
  readonly live: boolean;
}

/** Everything a thread's cut did, oldest first. */
export function videoCardsOf(input: {
  readonly cut: Pick<CutSummary, "id" | "inMain">;
  readonly mainId: string;
  /** Newest first, as the server lists them. */
  readonly versions: ReadonlyArray<Pick<VersionView, "id" | "at" | "by">>;
  readonly mainVersions: ReadonlyArray<Pick<VersionView, "id" | "at" | "broughtIn">>;
  readonly proposals: ReadonlyArray<Pick<Proposal, "id" | "at">>;
  readonly jobs: ReadonlyArray<Pick<RenderJob, "id" | "startedAt" | "request">>;
}): ReadonlyArray<VideoCard> {
  const { cut } = input;
  const card = (type: VideoCard["type"], ref: string | number, at: string): VideoCard => ({
    type,
    ref: String(ref),
    at,
    live: false,
  });
  return [
    ...input.versions
      .filter(({ by }) => by.kind === "agent")
      .map(({ id, at }) => card("cut", id, at)),
    ...input.proposals.map(({ id, at }) => card("proposal", id, at)),
    ...input.jobs
      .filter(
        ({ request }) =>
          request.kind === "export" &&
          (request.cutId === cut.id || (cut.inMain && request.cutId === input.mainId)),
      )
      .map(({ id, startedAt }) => card("render", id, startedAt)),
    ...input.mainVersions
      .filter(({ broughtIn }) => broughtIn?.cutId === cut.id)
      .map(({ id, at }) => card("main", id, at)),
  ].sort((left, right) => Date.parse(left.at) - Date.parse(right.at));
}

/**
 * Where the cards go: after everything that answers the user message they follow. Between two user
 * messages only the last cut is shown, and none while the agent still works on it.
 */
export function placeVideoCards(input: {
  /** When each user message was sent, in order. */
  readonly messagesAt: ReadonlyArray<string>;
  readonly cards: ReadonlyArray<VideoCard>;
  readonly working: boolean;
}): ReadonlyMap<number, ReadonlyArray<VideoCard>> {
  const sentAt = input.messagesAt.map((at) => Date.parse(at));
  const last = sentAt.length - 1;
  const placed = new Map<number, Array<VideoCard>>();
  for (const card of input.cards) {
    const at = Date.parse(card.at);
    let segment = last;
    while (segment >= 0 && sentAt[segment]! > at) segment -= 1;
    if (segment < 0 || (card.type === "cut" && input.working && segment === last)) continue;
    const others = (placed.get(segment) ?? []).filter(
      ({ type }) => card.type !== "cut" || type !== "cut",
    );
    placed.set(segment, [...others, card]);
  }
  const newest = Math.max(
    -1,
    ...[...placed]
      .filter(([, cards]) => cards.some(({ type }) => type === "cut"))
      .map(([at]) => at),
  );
  return new Map(
    [...placed].map(([segment, cards]) => [
      segment,
      cards.map((card) =>
        card.type === "cut" && segment === newest ? { ...card, live: true } : card,
      ),
    ]),
  );
}

// ── Playback ──────────────────────────────────────────────────

/** One unbroken run of one source file in the film. */
export interface PlayPiece {
  readonly shotId: string;
  readonly mediaId: string;
  readonly start: number;
  readonly end: number;
  readonly in: number;
}

export function playPieces(cut: Pick<CutView, "content" | "timeline">): ReadonlyArray<PlayPiece> {
  const mediaByShot = new Map(cut.content.shots.map(({ id, mediaId }) => [id, mediaId]));
  return cut.timeline.shots.flatMap(({ id, pieces }) => {
    const mediaId = mediaByShot.get(id);
    return mediaId === undefined
      ? []
      : pieces.map((piece) => ({
          shotId: id,
          mediaId,
          start: piece.start,
          end: piece.start + piece.length,
          in: piece.in,
        }));
  });
}

export function pieceIndexAt(pieces: ReadonlyArray<PlayPiece>, time: number): number {
  let low = 0;
  let high = pieces.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (pieces[middle]!.start <= time + 1e-6) low = middle;
    else high = middle - 1;
  }
  return high < 0 ? -1 : low;
}

/** Shots that add each whole video to an empty cut, in the order given. */
export const assemblyOf = (
  media: ReadonlyArray<{ readonly id: string; readonly kind: string; readonly duration: number }>,
): ReadonlyArray<Change> =>
  media
    .filter(({ kind, duration }) => kind === "video" && duration > 0)
    .map(({ id, duration }) => ({ type: "add-shot", mediaId: id, in: 0, out: duration }));

export const usesMedia = (content: Pick<CutContent, "shots" | "broll" | "audio">, id: string) =>
  [...content.shots, ...content.broll, ...content.audio].some(({ mediaId }) => mediaId === id);

/** Phrases of a transcript that contain every word of a search. */
export function searchFootage(
  footage: Footage,
  query: string,
): ReadonlyArray<{ readonly in: number; readonly out: number; readonly title: string }> {
  const terms = query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return footage.moments;
  const matches = (text: string) => {
    const lower = text.toLocaleLowerCase();
    return terms.every((term) => lower.includes(term));
  };
  const moments = footage.moments.filter(({ title, tags }) => matches([title, ...tags].join(" ")));
  const phrases: Array<{ in: number; out: number; title: string }> = [];
  let phrase: Word[] = [];
  for (const [index, word] of footage.words.entries()) {
    phrase.push(word);
    const next = footage.words[index + 1];
    const ends =
      word.endsPhrase === true ||
      /[.!?]$/.test(word.text.trim()) ||
      next === undefined ||
      next.start - word.end > 0.8 ||
      phrase.length >= 24;
    if (!ends) continue;
    const title = wordsAsText(phrase);
    if (matches(title)) phrases.push({ in: phrase[0]!.start, out: word.end, title });
    phrase = [];
  }
  return [...moments, ...phrases].sort((left, right) => left.in - right.in);
}
