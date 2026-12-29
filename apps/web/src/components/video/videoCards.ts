import {
  cutOfThread,
  placeVideoCards,
  videoCardsOf,
  type VideoCard,
} from "@t3tools/client-runtime/video";
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { createContext, use } from "react";

import type { TimelineEntry } from "~/session-logic";
import { videoEnvironment } from "~/state/video";

/** Only what places the cards, so the timeline does not follow every change to the project. */
export interface VideoCardSource {
  readonly environmentId: EnvironmentId;
  readonly directory: string;
  readonly threadId: string;
  readonly working: boolean;
}

export const VideoCardSourceContext = createContext<VideoCardSource | null>(null);

const NO_CARDS = Atom.make("[]");

/** As text, because equal text does not re-render the timeline. */
const cardsOfThread = Atom.family((key: string) => {
  const [environmentId, directory, threadId] = JSON.parse(key) as [EnvironmentId, string, string];
  return Atom.make((get): string => {
    const project = AsyncResult.getOrElse(
      get(videoEnvironment.project({ environmentId, input: { directory } })),
      () => null,
    );
    const main = project?.cuts[0];
    const cut = project === null ? null : cutOfThread(project.cuts, threadId);
    if (project === null || main === undefined || cut === null) return "[]";
    const listed = <Item>(result: AsyncResult.AsyncResult<ReadonlyArray<Item>, unknown>) =>
      AsyncResult.getOrElse(result, (): ReadonlyArray<Item> => []);
    const input = { directory, cutId: cut.id };
    return JSON.stringify(
      videoCardsOf({
        cut,
        mainId: main.id,
        versions: listed(get(videoEnvironment.versions({ environmentId, input }))),
        mainVersions: listed(
          get(videoEnvironment.versions({ environmentId, input: { directory, cutId: main.id } })),
        ),
        proposals: listed(get(videoEnvironment.proposals({ environmentId, input }))),
        jobs: project.jobs,
      }),
    );
  });
});

/** The thread's entries with its cuts, proposals and exports among them. */
export function useVideoCardEntries(
  entries: ReadonlyArray<TimelineEntry>,
): ReadonlyArray<TimelineEntry> {
  const source = use(VideoCardSourceContext);
  const text = useAtomValue(
    source === null
      ? NO_CARDS
      : cardsOfThread(JSON.stringify([source.environmentId, source.directory, source.threadId])),
  );
  if (source === null || text === "[]") return entries;
  const cards = JSON.parse(text) as ReadonlyArray<VideoCard>;
  return withCards(entries, cards, source.working);
}

const isUserMessage = (entry: TimelineEntry) =>
  entry.kind === "message" && entry.message.role === "user";

function withCards(
  entries: ReadonlyArray<TimelineEntry>,
  cards: ReadonlyArray<VideoCard>,
  working: boolean,
): ReadonlyArray<TimelineEntry> {
  const placed = placeVideoCards({
    messagesAt: entries.filter(isUserMessage).map(({ createdAt }) => createdAt),
    cards,
    working,
  });
  if (placed.size === 0) return entries;
  const result: Array<TimelineEntry> = [];
  let segment = -1;
  const close = () => {
    for (const card of placed.get(segment) ?? []) {
      result.push({
        id: `video-card:${card.type}:${card.ref}`,
        kind: "video-card",
        createdAt: card.at,
        runId: null,
        card,
      });
    }
  };
  for (const entry of entries) {
    if (isUserMessage(entry)) {
      close();
      segment += 1;
    }
    result.push(entry);
  }
  close();
  return result;
}
