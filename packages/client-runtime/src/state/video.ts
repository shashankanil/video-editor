import type { ProjectView } from "@editor/video-contract/views";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import type * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { request, subscribe } from "../rpc/client.ts";
import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
  createEnvironmentSubscriptionAtomFamily,
} from "./runtime.ts";

const rendering = ({ jobs, renderer }: ProjectView) => JSON.stringify([jobs, renderer]);
const film = (project: ProjectView) =>
  JSON.stringify({ ...project, jobs: null, renderer: null, revision: 0 });
/** A render or its download reports progress often; nothing else about the project moved. */
const onlyRendering = (left: ProjectView, right: ProjectView) =>
  rendering(left) !== rendering(right) && film(left) === film(right);

export function createVideoEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const edits = createAtomCommandScheduler();
  /** Edits of one project run in the order they were made. */
  const inOrder = {
    scheduler: edits,
    concurrency: {
      mode: "serial" as const,
      key: ({
        environmentId,
        input,
      }: {
        readonly environmentId: string;
        readonly input: { readonly directory: string };
      }) => JSON.stringify([environmentId, input.directory]),
    },
  };
  /** Reads again whenever the project changes, and keeps the last answer until the next one. */
  const following = <
    Tag extends
      | "video.readCut"
      | "video.compare"
      | "video.versions"
      | "video.proposals"
      | "video.readFootage",
  >(
    tag: Tag,
  ) =>
    createEnvironmentSubscriptionAtomFamily(runtime, {
      label: `environment-data:${tag}`,
      idleTtlMs: 30_000,
      subscribe: (input: Parameters<typeof request<Tag>>[1] & { readonly directory: string }) =>
        subscribe("video.watch", { directory: input.directory }).pipe(
          Stream.changesWith(onlyRendering),
          Stream.switchMap(() =>
            // One that fails, such as a proposal answered meanwhile, leaves what is on screen.
            Stream.fromEffect(request(tag, input).pipe(Effect.option)),
          ),
          Stream.filter(Option.isSome),
          Stream.map(({ value }) => value),
        ),
    });

  return {
    find: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:video.find",
      tag: "video.find",
      staleTimeMs: 5_000,
    }),
    project: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:video.watch",
      tag: "video.watch",
    }),
    cut: following("video.readCut"),
    comparison: following("video.compare"),
    versions: following("video.versions"),
    proposals: following("video.proposals"),
    footage: following("video.readFootage"),
    frame: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:video.frame",
      tag: "video.frame",
      staleTimeMs: Number.POSITIVE_INFINITY,
      idleTtlMs: 10 * 60_000,
    }),
    peaks: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:video.peaks",
      tag: "video.peaks",
      staleTimeMs: Number.POSITIVE_INFINITY,
      idleTtlMs: 10 * 60_000,
    }),
    create: createEnvironmentRpcCommand(runtime, { label: "video:create", tag: "video.create" }),
    importMedia: createEnvironmentRpcCommand(runtime, {
      label: "video:import",
      tag: "video.importMedia",
    }),
    openCut: createEnvironmentRpcCommand(runtime, {
      label: "video:open-cut",
      tag: "video.openCut",
      ...inOrder,
    }),
    renameCut: createEnvironmentRpcCommand(runtime, {
      label: "video:rename-cut",
      tag: "video.renameCut",
      ...inOrder,
    }),
    edit: createEnvironmentRpcCommand(runtime, {
      label: "video:edit",
      tag: "video.edit",
      ...inOrder,
    }),
    undo: createEnvironmentRpcCommand(runtime, {
      label: "video:undo",
      tag: "video.undo",
      ...inOrder,
    }),
    redo: createEnvironmentRpcCommand(runtime, {
      label: "video:redo",
      tag: "video.redo",
      ...inOrder,
    }),
    setLock: createEnvironmentRpcCommand(runtime, {
      label: "video:lock",
      tag: "video.setLock",
      ...inOrder,
    }),
    bringIntoMain: createEnvironmentRpcCommand(runtime, {
      label: "video:bring-into-main",
      tag: "video.bringIntoMain",
      ...inOrder,
    }),
    restoreVersion: createEnvironmentRpcCommand(runtime, {
      label: "video:restore-version",
      tag: "video.restoreVersion",
      ...inOrder,
    }),
    decideProposal: createEnvironmentRpcCommand(runtime, {
      label: "video:decide-proposal",
      tag: "video.decideProposal",
      ...inOrder,
    }),
    decideChanges: createEnvironmentRpcCommand(runtime, {
      label: "video:decide-changes",
      tag: "video.decideChanges",
      ...inOrder,
    }),
    answerQuestion: createEnvironmentRpcCommand(runtime, {
      label: "video:answer-question",
      tag: "video.answerQuestion",
      ...inOrder,
    }),
    startRender: createEnvironmentRpcCommand(runtime, {
      label: "video:start-render",
      tag: "video.startRender",
    }),
    cancelRender: createEnvironmentRpcCommand(runtime, {
      label: "video:cancel-render",
      tag: "video.cancelRender",
    }),
    installRenderer: createEnvironmentRpcCommand(runtime, {
      label: "video:install-renderer",
      tag: "video.installRenderer",
    }),
    cancelRendererInstall: createEnvironmentRpcCommand(runtime, {
      label: "video:cancel-renderer-install",
      tag: "video.cancelRendererInstall",
    }),
  };
}
