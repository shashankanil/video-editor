import { MAIN_CUT, type Change } from "@editor/video-contract/project";
import type { CutSummary, CutView, ProjectView } from "@editor/video-contract/views";
import {
  cutNameFromTitle,
  cutOfThread,
  videoMentionPath,
  type VideoMention,
} from "@t3tools/client-runtime/video";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { serializeComposerFileLink } from "@t3tools/shared/composerTrigger";
import { useGT } from "gt-react";
import { createContext, use, useEffect, type ReactNode } from "react";
import { useStore } from "zustand";

import type { ComposerHandleRef } from "~/composerHandleContext";
import { useRightPanelStore, type VideoPanelView } from "~/rightPanelStore";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { videoEnvironment } from "~/state/video";

import { stackedThreadToast, toastManager } from "../ui/toast";
import { VideoCardSourceContext, type VideoCardSource } from "./videoCards";
import { relativePrefix } from "./videoFolder";
import {
  videoStoresOf,
  type Playback,
  type VideoSession,
  type VideoThreadStores,
} from "./videoSession";

export interface VideoThread extends VideoThreadStores {
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef;
  readonly project: ProjectView;
  readonly directory: string;
  readonly main: CutSummary;
  /** The thread's own cut, once it has one. */
  readonly cut: CutView | null;
  readonly agentName: string;
  readonly working: boolean;
  readonly canOperate: boolean;
  /** The user may edit now: they are allowed to, and no agent is in the middle of a turn. */
  readonly canEdit: boolean;
  /** Folder of the video project inside the workspace, with its slash, for mentions. */
  readonly mentionPrefix: string;
  readonly composerRef: ComposerHandleRef;
  /** Sends a message as the user, as if typed. */
  readonly sendMessage: (text: string) => void;
}

const VideoThreadContext = createContext<VideoThread | null>(null);

/** null outside a video project. */
export const useVideoThread = () => use(VideoThreadContext);

export const usePlayback = <Value,>(
  video: VideoThread,
  select: (playback: Playback) => Value,
): Value => useStore(video.playback, select);

export const useVideoSession = <Value,>(
  video: VideoThread,
  select: (session: VideoSession) => Value,
): Value => useStore(video.session, select);

/** The video project a workspace folder is, or holds. */
function useVideoProject(
  environmentId: EnvironmentId | null,
  workspaceRoot: string | null,
): { readonly project: ProjectView | null; readonly lookAgain: () => void } {
  const found = useEnvironmentQuery(
    environmentId === null || workspaceRoot === null
      ? null
      : videoEnvironment.find({ environmentId, input: { cwd: workspaceRoot } }),
  );
  const directory = found.data?.[0]?.directory;
  const project = useEnvironmentQuery(
    environmentId === null || directory === undefined
      ? null
      : videoEnvironment.project({ environmentId, input: { directory } }),
  ).data;
  return { project, lookAgain: found.refresh };
}

export function VideoThreadProvider(props: {
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef | null;
  readonly workspaceRoot: string | null;
  /** The title of a thread that has started; null for a draft or a thread without its own cut. */
  readonly startedTitle: string | null;
  readonly canOperate: boolean;
  readonly working: boolean;
  readonly agentName: string;
  readonly composerRef: ComposerHandleRef;
  readonly sendMessage: (text: string) => void;
  readonly children: ReactNode;
}) {
  const { environmentId, threadRef, workspaceRoot, startedTitle, canOperate } = props;
  const { project, lookAgain } = useVideoProject(environmentId, workspaceRoot);
  const summary =
    project === null || threadRef === null ? null : cutOfThread(project.cuts, threadRef.threadId);
  const cut = useEnvironmentQuery(
    project === null || summary === null
      ? null
      : videoEnvironment.cut({
          environmentId,
          input: { directory: project.directory, cutId: summary.id },
        }),
  ).data;
  const openCut = useAtomCommand(videoEnvironment.openCut);
  const renameCut = useAtomCommand(videoEnvironment.renameCut);
  const directory = project?.directory ?? null;
  const cutId = summary?.id ?? null;
  const cutName = summary?.name ?? null;
  const threadKey = threadRef === null ? null : scopedThreadKey(threadRef);

  const threadId = threadRef?.threadId ?? null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the cut lives on the server: a started thread gets one, and it follows the title the server writes later
  useEffect(() => {
    if (!canOperate || threadId === null || threadKey === null) return;
    if (directory === null || startedTitle === null) return;
    const { session } = videoStoresOf(threadKey);
    const { givenName } = session.getState();
    const name = cutNameFromTitle(startedTitle);
    if (cutId === null) {
      if (givenName !== null) return;
      session.setState({ givenName: name });
      void openCut({ environmentId, input: { directory, threadId, name, from: MAIN_CUT } });
    } else if (givenName !== null && givenName === cutName && givenName !== name) {
      session.setState({ givenName: name });
      void renameCut({ environmentId, input: { directory, cutId, name } });
    }
  }, [
    canOperate,
    cutId,
    cutName,
    directory,
    environmentId,
    openCut,
    renameCut,
    startedTitle,
    threadId,
    threadKey,
  ]);

  const hasProject = project !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- an agent can make the project on the server during a turn, and nothing announces that
  useEffect(() => {
    if (!hasProject && !props.working) lookAgain();
  }, [hasProject, props.working, lookAgain]);

  const hasCut = cutId !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the video tabs in the persisted panel store once the server reports the thread's cut
  useEffect(() => {
    if (hasCut && threadId !== null) {
      useRightPanelStore.getState().openVideoTabs(scopeThreadRef(environmentId, threadId));
    }
  }, [hasCut, environmentId, threadId]);

  const value: VideoThread | null =
    project === null || project.cuts[0] === undefined || threadRef === null || threadKey === null
      ? null
      : {
          ...videoStoresOf(threadKey),
          environmentId,
          threadRef,
          project,
          directory: project.directory,
          main: project.cuts[0],
          cut: summary === null ? null : cut,
          agentName: props.agentName,
          working: props.working,
          canOperate,
          canEdit: canOperate && !props.working,
          mentionPrefix: relativePrefix(workspaceRoot, project.directory),
          composerRef: props.composerRef,
          sendMessage: props.sendMessage,
        };
  const cards: VideoCardSource | null =
    directory === null || threadId === null
      ? null
      : { environmentId, directory, threadId, working: props.working };
  return (
    <VideoCardSourceContext value={cards}>
      <VideoThreadContext value={value}>{props.children}</VideoThreadContext>
    </VideoCardSourceContext>
  );
}

export const openVideoPanel = (video: VideoThread, view: VideoPanelView) =>
  useRightPanelStore.getState().openVideo(video.threadRef, view);

/** Adds a clip, a shot, a stretch of time or some words to the message being written. */
export function mentionInComposer(
  video: VideoThread,
  mention: Omit<VideoMention, "path"> & { readonly mediaId: string },
) {
  const { mediaId, ...rest } = mention;
  const media = video.project.media.find(({ id }) => id === mediaId);
  if (media === undefined) return;
  const path = videoMentionPath({ ...rest, path: `${video.mentionPrefix}${media.file}` });
  video.composerRef.current?.insertTextAtEnd(`${serializeComposerFileLink(path)} `, {
    ensureLeadingBoundary: true,
  });
}

/** Runs a change and tells the user when the engine refuses it. */
export function useVideoActions(video: VideoThread) {
  const gt = useGT();
  const { environmentId, directory } = video;
  const edit = useAtomCommand(videoEnvironment.edit, { reportFailure: false });
  const undo = useAtomCommand(videoEnvironment.undo, { reportFailure: false });
  const redo = useAtomCommand(videoEnvironment.redo, { reportFailure: false });
  const setLock = useAtomCommand(videoEnvironment.setLock, { reportFailure: false });
  const bringIntoMain = useAtomCommand(videoEnvironment.bringIntoMain, { reportFailure: false });
  const restoreVersion = useAtomCommand(videoEnvironment.restoreVersion, { reportFailure: false });
  const decideProposal = useAtomCommand(videoEnvironment.decideProposal, { reportFailure: false });
  const decideChanges = useAtomCommand(videoEnvironment.decideChanges, { reportFailure: false });
  const startRender = useAtomCommand(videoEnvironment.startRender, { reportFailure: false });
  const cancelRender = useAtomCommand(videoEnvironment.cancelRender, { reportFailure: false });
  const answerQuestion = useAtomCommand(videoEnvironment.answerQuestion, { reportFailure: false });

  const settle = async <A, E>(pending: Promise<AtomCommandResult<A, E>>): Promise<A | null> => {
    const result = await pending;
    if (result._tag === "Success") return result.value;
    const error = squashAtomCommandFailure(result);
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: gt`That change was not made`,
        ...(error instanceof Error ? { description: error.message } : {}),
      }),
    );
    return null;
  };
  const at = <Input extends object>(input: Input) => ({
    environmentId,
    input: { directory, ...input },
  });

  return {
    edit: (cutId: string, summary: string, changes: ReadonlyArray<Change>) =>
      settle(edit(at({ cutId, summary, changes }))),
    undo: (cutId: string) => settle(undo(at({ cutId }))),
    redo: (cutId: string) => settle(redo(at({ cutId }))),
    setLock: (cutId: string, shotId: string, locked: boolean) =>
      settle(setLock(at({ cutId, shotId, locked }))),
    bringIntoMain: (cutId: string) => settle(bringIntoMain(at({ cutId }))),
    restoreVersion: (cutId: string, version: number) =>
      settle(restoreVersion(at({ cutId, version }))),
    decideProposal: (proposalId: string, accept: boolean) =>
      settle(decideProposal(at({ proposalId, accept }))),
    decideChanges: (
      cutId: string,
      against: string,
      changeIds: ReadonlyArray<string>,
      accept: boolean,
    ) => settle(decideChanges(at({ cutId, against, changeIds, accept }))),
    startRender: (request: Parameters<typeof startRender>[0]["input"]["request"]) =>
      settle(startRender(at({ request }))),
    cancelRender: (jobId: string) => settle(cancelRender(at({ jobId }))),
    answerQuestion: (
      questionId: string,
      answer: { readonly optionId: string } | { readonly text: string },
    ) => settle(answerQuestion(at({ questionId, ...answer }))),
  };
}

/** The cut as the panel shows it: with what the agent proposes, unless the user looks at before. */
export function useShownCut(video: VideoThread): {
  readonly cut: CutView | null;
  readonly proposalIds: ReadonlyArray<string>;
} {
  const { cut, environmentId, directory } = video;
  const showsProposals = useVideoSession(video, (session) => session.showsProposals);
  const chosen = useVideoSession(video, (session) => session.proposalId);
  const fitting = (cut?.proposals ?? [])
    .filter(({ length }) => length !== null)
    .map(({ id }) => id);
  const proposalIds = chosen !== null && fitting.includes(chosen) ? [chosen] : fitting;
  const proposed = useEnvironmentQuery(
    cut === null || proposalIds.length === 0 || !showsProposals
      ? null
      : videoEnvironment.cut({
          environmentId,
          input: { directory, cutId: cut.id, withProposals: proposalIds },
        }),
  ).data;
  return { cut: showsProposals && proposalIds.length > 0 ? (proposed ?? cut) : cut, proposalIds };
}
