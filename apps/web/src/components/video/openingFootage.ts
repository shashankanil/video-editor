import { videoMentionPath } from "@t3tools/client-runtime/video";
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
  const found = AsyncResult.getOrElse(
    appAtomRegistry.get(videoEnvironment.find({ environmentId, input: { cwd: workspaceRoot } })),
    () => [],
  )[0];
  if (found === undefined) return;
  const { directory } = found;
  const project = AsyncResult.getOrElse(
    appAtomRegistry.get(videoEnvironment.project({ environmentId, input: { directory } })),
    () => null,
  );
  if (project === null) return;
  const { skippedMedia } = videoStoresOf(input.threadKey).session.getState();
  const chosen = project.media.filter(({ id }) => !skippedMedia.includes(id));
  if (chosen.length === project.media.length && chosen.length > MOST_LISTED) return;
  const prefix = relativePrefix(workspaceRoot, directory);
  const links = chosen
    .map(({ file }) => serializeComposerFileLink(videoMentionPath({ path: `${prefix}${file}` })))
    .filter((link) => !prompt.includes(link));
  if (links.length > 0) {
    input.composerRef.current?.insertTextAtEnd(`\n\n${links.join(" ")} `);
  }
}
