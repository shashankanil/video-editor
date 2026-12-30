import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { toolPathsFor } from "./toolPaths.ts";

const environment = {
  HYPERFRAMES_FFMPEG_PATH: "/from/env/ffmpeg",
  HYPERFRAMES_BROWSER_PATH: "/from/env/browser",
};

it.layer(NodeServices.layer)("toolPaths", (it) => {
  it.effect("uses only the packaged app's own tools, whatever the environment says", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const resources = path.join(
        yield* fs.makeTempDirectoryScoped(),
        "Video Editor.app/Contents/Resources",
      );
      const packaged = (archive: string) =>
        path
          .toFileUrl(path.join(resources, archive, "apps/server/dist/server.mjs"))
          .pipe(Effect.flatMap(({ href }) => toolPathsFor(href)));

      // Built without the tools, such as the Linux package.
      assert.deepStrictEqual(yield* packaged("app.asar"), {
        ffmpeg: "/from/env/ffmpeg",
        ffprobe: "ffprobe",
        browser: "/from/env/browser",
        bundled: false,
      });

      const tools = path.join(resources, "media-tools");
      yield* fs.makeDirectory(tools, { recursive: true });
      yield* fs.writeFileString(path.join(tools, "ffmpeg"), "");
      for (const archive of ["app.asar", "app.asar.unpacked"])
        assert.deepStrictEqual(yield* packaged(archive), {
          ffmpeg: path.join(tools, "ffmpeg"),
          ffprobe: path.join(tools, "ffprobe"),
          browser: path.join(tools, "chrome-headless-shell/chrome-headless-shell"),
          bundled: true,
        });
    }).pipe(Effect.scoped, Effect.provideService(HostProcess.Environment, environment)),
  );
});
