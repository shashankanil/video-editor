import type { CutSummary } from "@editor/video-contract/views";
import { cutOfThread, cutStatus, formatLength } from "@t3tools/client-runtime/video";
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { T, useGT } from "gt-react";
import { GitBranchIcon } from "lucide-react";

import { videoEnvironment } from "~/state/video";

type SidebarCut = Pick<
  CutSummary,
  "name" | "length" | "inMain" | "hasQuestion" | "pendingProposals" | "shotCount" | "canUndo"
>;

const NO_CUT = Atom.make("null");

/** As text: a row re-renders only when what it shows changes. */
const cutOfRow = Atom.family((key: string) => {
  const [environmentId, cwd, threadId] = JSON.parse(key) as [EnvironmentId, string, string];
  return Atom.make((get): string => {
    const found = AsyncResult.getOrElse(
      get(videoEnvironment.find({ environmentId, input: { cwd } })),
      () => [],
    )[0];
    if (found === undefined) return "null";
    const project = AsyncResult.getOrElse(
      get(videoEnvironment.project({ environmentId, input: { directory: found.directory } })),
      () => null,
    );
    const cut = project === null ? null : cutOfThread(project.cuts, threadId);
    if (cut === null) return "null";
    const { name, length, inMain, hasQuestion, pendingProposals, shotCount, canUndo } = cut;
    return JSON.stringify({
      name,
      length,
      inMain,
      hasQuestion,
      pendingProposals,
      shotCount,
      canUndo,
    } satisfies SidebarCut);
  });
});

/** The cut a thread's row stands for. `live` is off for rows out of view. */
export function useSidebarCut(input: {
  readonly environmentId: EnvironmentId;
  readonly workspaceRoot: string | null;
  readonly threadId: string;
  readonly live: boolean;
}): SidebarCut | null {
  const { environmentId, workspaceRoot, threadId } = input;
  const text = useAtomValue(
    workspaceRoot === null || !input.live
      ? NO_CUT
      : cutOfRow(JSON.stringify([environmentId, workspaceRoot, threadId])),
  );
  return JSON.parse(text) as SidebarCut | null;
}

/** What the cut adds to the row's status, when the agent itself is not running or failing. */
export function sidebarCutStatus(
  cut: SidebarCut | null,
  agentIsIdle: boolean,
  gt: ReturnType<typeof useGT>,
) {
  const status =
    cut === null || !agentIsIdle ? null : cutStatus(cut, { working: false, waiting: false });
  switch (status) {
    case "needs-you":
      return {
        label: gt`Needs you`,
        icon: "input" as const,
        className: "text-warning-foreground",
      };
    case "review":
      return {
        label: gt({ context: "thread status: edits to look at" })`Review`,
        icon: "review" as const,
        className: "text-proposal-foreground",
      };
    case "done":
      return {
        label: gt({ context: "thread status" })`Done`,
        icon: "done" as const,
        className: "text-success-foreground",
      };
    default:
      return null;
  }
}

export function SidebarCutLabel({ cut }: { readonly cut: SidebarCut }) {
  return (
    <span className="flex min-w-0 flex-1 items-center gap-1.5 text-secondary-label text-xs">
      <GitBranchIcon aria-hidden className="size-3.5 shrink-0" />
      <span className="min-w-0 truncate" dir="auto">
        {cut.name}
      </span>
      {cut.inMain && cut.canUndo ? (
        <span className="shrink-0 rounded-sm border px-1 text-3xs">
          <T>in Main</T>
        </span>
      ) : null}
      <span className="flex-1" />
      <span className="shrink-0 tabular-nums">
        {cut.shotCount === 0 ? null : formatLength(cut.length)}
      </span>
    </span>
  );
}
