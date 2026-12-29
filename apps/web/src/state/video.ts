import type { Footage } from "@editor/video-contract/project";
import { createVideoEnvironmentAtoms } from "@t3tools/client-runtime/state/video";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useAtomValue } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../connection/runtime";

export const videoEnvironment = createVideoEnvironmentAtoms(connectionAtomRuntime);

const footageOfAll = Atom.family((key: string) => {
  const [environmentId, directory, ...mediaIds] = JSON.parse(key) as [
    EnvironmentId,
    string,
    ...ReadonlyArray<string>,
  ];
  return Atom.make((get): ReadonlyMap<string, Footage> => {
    const known = new Map<string, Footage>();
    for (const mediaId of mediaIds) {
      const footage = AsyncResult.getOrElse(
        get(videoEnvironment.footage({ environmentId, input: { directory, mediaId } })),
        () => null,
      );
      if (footage !== null) known.set(mediaId, footage);
    }
    return known;
  });
});

/** What is said and seen in each of these files, by media id. Files still loading are left out. */
export const useFootage = (
  folder: { readonly environmentId: EnvironmentId; readonly directory: string },
  mediaIds: ReadonlyArray<string>,
) =>
  useAtomValue(footageOfAll(JSON.stringify([folder.environmentId, folder.directory, ...mediaIds])));
