import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { compositionHtml } from "./composition.ts";
import type { Author, Change, Media } from "./model.ts";
import { makeClip, mediaTools } from "./testing.ts";
import * as VideoEditor from "./VideoEditor.ts";

const agent: Author = { kind: "agent", id: "thread-1" };
const user: Author = { kind: "user" };
const canvas = { width: 320, height: 180, fps: { num: 30, den: 1 } };
const codeOf = <A>(operation: Effect.Effect<A, { readonly code: string }>) =>
  operation.pipe(
    Effect.as("allowed"),
    Effect.catch(({ code }) => Effect.succeed(code)),
  );

const clip: Media = {
  id: "media_clip",
  kind: "video",
  name: "clip.mp4",
  file: "media/clip.mp4",
  bytes: 1,
  duration: 10,
  hasAudio: true,
};
const addShot = (shotId: string): Change => ({
  type: "add-shot",
  shotId,
  mediaId: clip.id,
  in: 0,
  out: 2,
});
const setVolume = (shotId: string, volume: number): Change => ({
  type: "update-shot",
  shotId,
  set: { volume },
});

/** A project with one known clip and two shots; no ffmpeg needed. */
const project = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const editor = yield* VideoEditor.VideoEditor;
  const directory = path.join(yield* fs.makeTempDirectoryScoped(), "film");
  const created = yield* editor.create(directory, "Film", canvas);
  yield* fs.writeFileString(
    path.join(directory, "project.json"),
    JSON.stringify({ ...created.project, media: [clip] }),
  );
  yield* editor.edit(directory, user, "Two shots", [addShot("shot_a"), addShot("shot_b")]);
  return { editor, directory };
});
const volumes = (state: VideoEditor.ProjectState) => state.cut.shots.map(({ volume }) => volume);

const layer = VideoEditor.layer.pipe(
  Layer.provide(SecureRandom.layerWebCrypto),
  Layer.provideMerge(NodeServices.layer),
);

it.layer(layer)("VideoEditor", (it) => {
  it.effect("leaves the cut alone until a proposal is applied, one at a time", () =>
    Effect.gen(function* () {
      const { editor, directory } = yield* project;
      const [quiet, loud] = yield* editor.propose(directory, agent, [
        { summary: "Quieter A", changes: [setVolume("shot_a", 0.5)] },
        { summary: "Louder B", changes: [setVolume("shot_b", 2)] },
      ]);
      const proposed = yield* editor.read(directory);
      assert.deepStrictEqual(volumes(proposed), [1, 1]);
      assert.deepStrictEqual(
        proposed.pending.map(({ summary }) => summary),
        ["Quieter A", "Louder B"],
      );

      yield* editor.reject(directory, quiet!.id, "Too quiet");
      const applied = yield* editor.apply(directory, loud!.id, user);
      assert.deepStrictEqual(volumes(applied), [1, 2]);
      assert.deepStrictEqual(applied.pending, []);
      assert.strictEqual(
        yield* codeOf(editor.apply(directory, quiet!.id, user)),
        "already_decided",
      );
      assert.deepStrictEqual(
        (yield* editor.history(directory)).map(({ summary }) => summary),
        ["Louder B", "Two shots", "New project"],
      );
    }),
  );

  it.effect("refuses a proposal whose target changed since, and keeps it pending", () =>
    Effect.gen(function* () {
      const { editor, directory } = yield* project;
      const [first] = yield* editor.propose(directory, agent, [
        { summary: "Quieter", changes: [setVolume("shot_a", 0.5)] },
      ]);
      yield* editor.edit(directory, user, "Mine", [setVolume("shot_a", 0.8)]);
      assert.strictEqual(yield* codeOf(editor.apply(directory, first!.id, user)), "stale_proposal");
      const state = yield* editor.read(directory);
      assert.deepStrictEqual(volumes(state), [0.8, 1]);
      assert.strictEqual(state.pending.length, 1);
    }),
  );

  it.effect("refuses every way of changing a locked shot, for agents and the user", () =>
    Effect.gen(function* () {
      const { editor, directory } = yield* project;
      const [early] = yield* editor.propose(directory, agent, [
        { summary: "Quieter", changes: [setVolume("shot_a", 0.5)] },
      ]);
      yield* editor.edit(directory, user, "Loud", [setVolume("shot_a", 2)]);
      yield* editor.lock(directory, "shot_a", agent, "Approved");
      const change = [setVolume("shot_a", 0.1)];
      assert.deepStrictEqual(
        yield* Effect.all([
          codeOf(editor.propose(directory, agent, [{ summary: "Again", changes: change }])),
          codeOf(editor.apply(directory, early!.id, user)),
          codeOf(editor.edit(directory, user, "Direct", change)),
          codeOf(editor.undo(directory)),
          codeOf(editor.composition(directory, [early!.id])),
        ]),
        ["shot_locked", "shot_locked", "shot_locked", "shot_locked", "shot_locked"],
      );
      assert.deepStrictEqual(volumes(yield* editor.read(directory)), [2, 1]);
      yield* editor.unlock(directory, "shot_a");
      assert.deepStrictEqual(volumes(yield* editor.undo(directory)), [1, 1]);
    }),
  );

  it.effect("undoes and redoes, and a new edit ends the redo", () =>
    Effect.gen(function* () {
      const { editor, directory } = yield* project;
      yield* editor.edit(directory, user, "Half", [setVolume("shot_a", 0.5)]);
      assert.deepStrictEqual(volumes(yield* editor.undo(directory)), [1, 1]);
      assert.deepStrictEqual(volumes(yield* editor.redo(directory)), [0.5, 1]);
      yield* editor.undo(directory);
      yield* editor.edit(directory, user, "Double", [setVolume("shot_a", 2)]);
      assert.strictEqual(yield* codeOf(editor.redo(directory)), "nothing_to_undo");
      yield* editor.undo(directory);
      yield* editor.undo(directory);
      assert.strictEqual(yield* codeOf(editor.undo(directory)), "nothing_to_undo");
    }),
  );

  it.effect("keeps both of two edits made at once", () =>
    Effect.gen(function* () {
      const { editor, directory } = yield* project;
      yield* Effect.all(
        [
          editor.edit(directory, user, "A", [setVolume("shot_a", 0.5)]),
          editor.edit(directory, agent, "B", [setVolume("shot_b", 0.5)]),
        ],
        { concurrency: 2 },
      );
      assert.deepStrictEqual(volumes(yield* editor.read(directory)), [0.5, 0.5]);
    }),
  );

  it.effect("does not create a project over existing files", () =>
    Effect.gen(function* () {
      const { editor, directory } = yield* project;
      assert.strictEqual(
        yield* codeOf(editor.create(directory, "Again", canvas)),
        "invalid_project",
      );
    }),
  );

  it.effect("does not write through a linked folder", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { editor, directory } = yield* project;
      const elsewhere = yield* fs.makeTempDirectoryScoped();
      yield* fs.symlink(elsewhere, path.join(directory, "proposals"));
      const change = { summary: "Quieter", changes: [setVolume("shot_a", 0.5)] };
      assert.strictEqual(
        yield* codeOf(editor.propose(directory, agent, [change])),
        "invalid_project",
      );
      assert.deepStrictEqual(yield* fs.readDirectory(elsewhere), []);
    }),
  );

  it.effect("escapes text in the composition", () =>
    Effect.gen(function* () {
      const { editor, directory } = yield* project;
      const { project: saved, cut } = yield* editor.edit(directory, user, "Text", [
        {
          type: "set-caption",
          caption: {
            shotId: null,
            start: 0,
            duration: 1,
            text: `<script>"&'</script>`,
            position: "top",
          },
        },
      ]);
      const html = compositionHtml(saved, cut);
      assert.include(html, "&lt;script&gt;&quot;&amp;&#39;&lt;/script&gt;");
      assert.notInclude(html, "<script");
    }),
  );

  it.effect("imports, proposes, accepts some, rejects some and exports a real file", (ctx) =>
    Effect.gen(function* () {
      const tools = yield* mediaTools;
      if (!tools.ffmpeg || !tools.browser)
        return ctx.skip("Set the HYPERFRAMES_* paths to run this test.");
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const env = yield* HostProcess.Environment;
      const editor = yield* VideoEditor.VideoEditor;
      const root = yield* fs.makeTempDirectoryScoped();
      const directory = path.join(root, "film");
      yield* makeClip(path.join(root, "red clip.mp4"), { color: "red", seconds: 3, tone: 440 });
      yield* makeClip(path.join(root, "blue.mp4"), { color: "blue", seconds: 3 });

      yield* editor.create(directory, "My film", canvas);
      const red = yield* editor.importMedia(directory, path.join(root, "red clip.mp4"));
      const blue = yield* editor.importMedia(directory, path.join(root, "blue.mp4"));
      assert.deepInclude(red, { kind: "video", width: 320, height: 180, hasAudio: true });
      assert.isFalse(blue.hasAudio);

      const shot = (mediaId: string, end: number): ReadonlyArray<Change> => [
        { type: "add-shot", mediaId, in: 1, out: end },
      ];
      const [first, second, third] = yield* editor.propose(directory, agent, [
        { summary: "Open on red", changes: shot(red.id, 2) },
        { summary: "Cut to blue", changes: shot(blue.id, 1.5) },
        { summary: "End on red", changes: shot(red.id, 3) },
      ]);
      yield* editor.apply(directory, first!.id, user);
      yield* editor.apply(directory, second!.id, user);
      yield* editor.reject(directory, third!.id);

      const file = yield* editor.render(directory, { kind: "export" });
      assert.deepInclude(file, {
        kind: "video",
        width: 320,
        height: 180,
        hasAudio: true,
        fps: 30,
      });
      assert.approximately(file.duration, 1.5, 0.05);
      const pixel = (at: number) =>
        spawner.string(
          ChildProcess.make(
            env.HYPERFRAMES_FFMPEG_PATH!,
            ["-v", "error", "-ss", String(at), "-i", file.path, "-frames:v", "1"].concat([
              "-vf",
              "signalstats,metadata=print:file=-",
              "-f",
              "null",
              "-",
            ]),
            { env, stdin: "ignore" },
          ),
        );
      const hue = (output: string) => Number(/HUEAVG=([\d.]+)/.exec(output)?.[1]);
      assert.isAbove(Math.abs(hue(yield* pixel(0.5)) - hue(yield* pixel(1.25))), 30);
      assert.deepStrictEqual(
        (yield* fs.readDirectory(directory)).filter((name) => name.startsWith(".")),
        [],
      );
    }).pipe(Effect.scoped),
  );
});
