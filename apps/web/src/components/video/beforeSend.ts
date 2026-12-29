import { cutOfThread, videoMentionPath } from "@t3tools/client-runtime/video";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { serializeComposerFileLink } from "@t3tools/shared/composerTrigger";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import type { ComposerHandleRef } from "~/composerHandleContext";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { videoEnvironment } from "~/state/video";

import { videoStoresOf } from "./videoSession";
import { relativePrefix } from "./videoFolder";

/** With more clips than this, a message about all of them does not list them. */
const MOST_LISTED = 6;

function openProject(environmentId: EnvironmentId, workspaceRoot: string) {
  const found = AsyncResult.getOrElse(
    appAtomRegistry.get(videoEnvironment.find({ environmentId, input: { cwd: workspaceRoot } })),
    () => [],
  )[0];
  return found === undefined
    ? null
    : AsyncResult.getOrElse(
        appAtomRegistry.get(
          videoEnvironment.project({ environmentId, input: { directory: found.directory } }),
        ),
        () => null,
      );
}

/** The question the user's own words answer, when the cut asks one. */
export function openQuestionOf(
  environmentId: EnvironmentId,
  workspaceRoot: string | null,
  threadId: string,
): { readonly directory: string; readonly questionId: string } | null {
  const project = workspaceRoot === null ? null : openProject(environmentId, workspaceRoot);
  const cut = project === null ? null : cutOfThread(project.cuts, threadId);
  if (project === null || cut === null || !cut.hasQuestion) return null;
  const { directory } = project;
  const view = AsyncResult.getOrElse(
    appAtomRegistry.get(
      videoEnvironment.cut({ environmentId, input: { directory, cutId: cut.id } }),
    ),
    () => null,
  );
  return view === null || view.question === null
    ? null
    : { directory, questionId: view.question.id };
}

/** Adds the clips the user left selected to a thread's first message. Called as it is sent. */
export function addOpeningFootage(input: {
  readonly environmentId: EnvironmentId;
  readonly workspaceRoot: string | null;
  readonly threadKey: string;
  readonly composerRef: ComposerHandleRef;
  readonly prompt: string;
}) {
  const { environmentId, workspaceRoot, prompt } = input;
  if (workspaceRoot === null || prompt.trim() === "" || prompt.trimStart().startsWith("/")) return;
  const project = openProject(environmentId, workspaceRoot);
  if (project === null) return;
  const { skippedMedia } = videoStoresOf(input.threadKey).session.getState();
  const chosen = project.media.filter(({ id }) => !skippedMedia.includes(id));
  if (chosen.length === project.media.length && chosen.length > MOST_LISTED) return;
  const prefix = relativePrefix(workspaceRoot, project.directory);
  const links = chosen
    .map(({ file }) => serializeComposerFileLink(videoMentionPath({ path: `${prefix}${file}` })))
    .filter((link) => !prompt.includes(link));
  if (links.length > 0) {
    input.composerRef.current?.insertTextAtEnd(`\n\n${links.join(" ")} `);
  }
}
