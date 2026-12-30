import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  type Author,
  type Change,
  MAIN_CUT,
  type Media,
  type Project,
} from "@editor/video-contract/project";
import type { CutView, RenderRequest } from "@editor/video-contract/views";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { layerRenderBrowser, makeClip, mediaTools } from "./testing.ts";
import * as VideoEditor from "./VideoEditor.ts";

const THREAD = "thread-1";
const agent: Author = { kind: "agent", threadId: THREAD };
const stranger: Author = { kind: "agent", threadId: "thread-2" };
const user: Author = { kind: "user" };
const FPS = { num: 30, den: 1 };
const codeOf = <A>(operation: Effect.Effect<A, { readonly code: string }>) =>
  operation.pipe(
    Effect.as("allowed"),
    Effect.catch(({ code }) => Effect.succeed(code)),
  );
const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

const clip: Media = {
  id: "media_clip",
  kind: "video",
  name: "clip.mp4",
  file: "media/clip.mp4",
  bytes: 1,
  duration: 10,
  hasAudio: true,
};
const addShot = (shotId: string, start = 0, end = 2): Change => ({
  type: "add-shot",
  shotId,
  mediaId: clip.id,
  in: start,
  out: end,
});
const setVolume = (shotId: string, volume: number): Change => ({
  type: "update-shot",
  shotId,
  set: { volume },
});
const volumes = (view: CutView) => view.content.shots.map(({ volume }) => volume);
const order = (view: CutView) => view.content.shots.map(({ id }) => id);

/** Main holds two shots of one known clip, and a thread has a cut of its own. No ffmpeg needed. */
const project = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const editor = yield* VideoEditor.VideoEditor;
  const directory = path.join(yield* fs.makeTempDirectoryScoped(), "film");
  yield* editor.create(directory, "Film", FPS);
  const file = path.join(directory, "project.json");
  const saved = (yield* decodeJson(yield* fs.readFileString(file))) as Project;
  yield* fs.writeFileString(file, JSON.stringify({ ...saved, media: [clip] }));
  yield* editor.edit(directory, MAIN_CUT, user, "Two shots", [
    addShot("shot_a"),
    addShot("shot_b", 4, 6),
  ]);
  const { id: cutId } = yield* editor.openCut(directory, THREAD, "two-minute", MAIN_CUT);
  return { editor, directory, cutId };
});

const layerWith = (browser: "installed" | "missing") =>
  VideoEditor.layer.pipe(
    Layer.provide(layerRenderBrowser(browser)),
    Layer.provide(SecureRandom.layerWebCrypto),
    Layer.provideMerge(NodeServices.layer),
  );
const layer = layerWith("installed");

it.effect("an export waits for the user's answer about the render browser", () =>
  Effect.gen(function* () {
    const { editor, directory, cutId } = yield* project;
    const start = (cut: string) =>
      editor.startRender(directory, { kind: "preview", cutId: cut, proposalIds: [] });
    const stageOf = (id: string) =>
      editor.watch(directory).pipe(
        Stream.map(({ jobs }) => jobs.find((job) => job.id === id)),
        Stream.filter((job) => job !== undefined && job.stage !== "Waiting"),
        Stream.runHead,
        Effect.map(Option.getOrUndefined),
      );

    const refused = yield* start(MAIN_CUT);
    assert.include(yield* stageOf(refused.id), { status: "waiting" });
    assert.include((yield* stageOf(refused.id))?.stage, "allow a one-time download");
    assert.strictEqual((yield* editor.read(directory)).renderer.status, "missing");
    const cancelled = yield* editor.cancelRender(directory, refused.id);
    assert.strictEqual(cancelled.status, "cancelled");
    assert.include(cancelled.error, "Cancelled before");

    const allowed = yield* start(cutId);
    yield* stageOf(allowed.id);
    yield* editor.installRenderer;
    // The clip has no file, so failing shows that the render began.
    const ended = yield* editor.awaitRender(directory, allowed.id);
    assert.strictEqual(ended.status, "failed");
    assert.strictEqual((yield* editor.read(directory)).renderer.status, "ready");
  }).pipe(Effect.provide(layerWith("missing")), Effect.scoped),
);

it.layer(layer)("VideoEditor cuts", (it) => {
  it.effect("keeps each thread on its own cut, and Main for the user", () =>
    Effect.gen(function* () {
      const { editor, directory, cutId } = yield* project;
      const again = yield* editor.openCut(directory, THREAD, "other name", MAIN_CUT);
      assert.deepStrictEqual([again.id, again.name], [cutId, "two-minute"]);
      const change = [setVolume("shot_a", 0.5)];
      const [suggestion] = yield* editor.propose(directory, cutId, agent, [
        { summary: "Quieter", changes: change },
      ]);
      assert.deepStrictEqual(
        yield* Effect.all([
          codeOf(editor.edit(directory, MAIN_CUT, agent, "Main", change)),
          codeOf(editor.propose(directory, MAIN_CUT, agent, [{ summary: "x", changes: change }])),
          codeOf(editor.undo(directory, MAIN_CUT, agent)),
          codeOf(editor.lock(directory, MAIN_CUT, "shot_a", agent)),
          codeOf(editor.edit(directory, cutId, stranger, "Theirs", change)),
          codeOf(editor.edit(directory, cutId, { kind: "agent" }, "Nobody", change)),
          codeOf(editor.decideProposal(directory, suggestion!.id, stranger, true)),
          codeOf(editor.restoreVersion(directory, cutId, 0, stranger)),
        ]),
        Array.from({ length: 8 }, () => "not_your_cut"),
      );
      const mine = yield* editor.edit(directory, cutId, agent, "Mine", change);
      assert.deepStrictEqual(volumes(mine), [0.5, 1]);
      assert.deepStrictEqual(volumes(yield* editor.readCut(directory, MAIN_CUT)), [1, 1]);
    }),
  );

  it.effect("brings a cut into Main in one undoable step, locks included", () =>
    Effect.gen(function* () {
      const { editor, directory, cutId } = yield* project;
      yield* editor.edit(directory, cutId, agent, "Shorter", [
        { type: "remove-shot", shotId: "shot_a" },
        addShot("shot_c", 7, 8),
      ]);
      yield* editor.lock(directory, cutId, "shot_c", user);
      const other = yield* editor.openCut(directory, "thread-2", "tighter", MAIN_CUT);

      const main = yield* editor.bringIntoMain(directory, cutId);
      assert.deepStrictEqual(order(main), ["shot_b", "shot_c"]);
      assert.deepStrictEqual(
        main.locks.map(({ shotId }) => shotId),
        ["shot_c"],
      );
      const cuts = (yield* editor.read(directory)).cuts;
      const flags = cuts.map(({ inMain, mainChanged }) => [inMain, mainChanged]);
      assert.deepStrictEqual(flags, [
        [true, false],
        [true, false],
        [false, true],
      ]);
      // It would drop the shot the user locked, which Main now holds.
      assert.strictEqual(yield* codeOf(editor.bringIntoMain(directory, other.id)), "shot_locked");

      const undone = yield* editor.undo(directory, MAIN_CUT, user);
      assert.deepStrictEqual([order(undone), undone.locks], [["shot_a", "shot_b"], []]);
      const redone = yield* editor.redo(directory, MAIN_CUT, user);
      assert.deepStrictEqual([order(redone), redone.locks.length], [["shot_b", "shot_c"], 1]);
    }),
  );

  it.effect("undoes back to where the cut started, and a new edit ends the redo", () =>
    Effect.gen(function* () {
      const { editor, directory, cutId } = yield* project;
      yield* editor.edit(directory, cutId, agent, "Half", [setVolume("shot_a", 0.5)]);
      assert.deepStrictEqual(volumes(yield* editor.undo(directory, cutId, agent)), [1, 1]);
      assert.deepStrictEqual(volumes(yield* editor.redo(directory, cutId, agent)), [0.5, 1]);
      yield* editor.undo(directory, cutId, agent);
      yield* editor.edit(directory, cutId, user, "Double", [setVolume("shot_a", 2)]);
      assert.strictEqual(yield* codeOf(editor.redo(directory, cutId, user)), "nothing_to_undo");
      yield* editor.undo(directory, cutId, user);
      // Main's own history is not this cut's to undo.
      assert.strictEqual(yield* codeOf(editor.undo(directory, cutId, user)), "nothing_to_undo");
    }),
  );

  it.effect("lists versions with their names and lengths, and goes back to one", () =>
    Effect.gen(function* () {
      const { editor, directory, cutId } = yield* project;
      const first = yield* editor.edit(directory, cutId, agent, "Trim", [
        { type: "update-shot", shotId: "shot_a", set: { out: 1 } },
      ]);
      yield* editor.nameVersion(directory, cutId, first.version, "First cut");
      yield* editor.edit(directory, cutId, agent, "Drop B", [
        { type: "remove-shot", shotId: "shot_b" },
      ]);
      const back = yield* editor.restoreVersion(directory, cutId, first.version, user);
      assert.deepStrictEqual([back.length, back.canUndo], [3, true]);
      const versions = yield* editor.versions(directory, cutId);
      assert.deepStrictEqual(
        versions.map(({ summary, label, length }) => [summary, label, length]),
        [
          ["Went back to “First cut”", null, 3],
          ["Drop B", null, 1],
          ["Trim", "First cut", 3],
          ["Two shots", null, 4],
        ],
      );
    }),
  );

  it.effect("tells watchers about every change", () =>
    Effect.gen(function* () {
      const { editor, directory, cutId } = yield* project;
      const seen = yield* editor.watch(directory).pipe(
        Stream.map(({ cuts }) => cuts.find(({ id }) => id === cutId)!.length),
        Stream.takeUntil((length) => length === 2),
        Stream.runCollect,
        Effect.forkChild({ startImmediately: true }),
      );
      yield* editor.edit(directory, cutId, agent, "Drop", [
        { type: "remove-shot", shotId: "shot_b" },
      ]);
      assert.strictEqual((yield* Fiber.join(seen)).at(-1), 2);
    }),
  );
});

it.layer(layer)("VideoEditor review", (it) => {
  it.effect("leaves the cut alone until a proposal is accepted, one at a time", () =>
    Effect.gen(function* () {
      const { editor, directory, cutId } = yield* project;
      const [shorter, loud] = yield* editor.propose(directory, cutId, agent, [
        {
          summary: "Drop A",
          reason: "Slow start",
          changes: [{ type: "remove-shot", shotId: "shot_a" }],
        },
        { summary: "Louder B", changes: [setVolume("shot_b", 2)] },
      ]);
      const proposed = yield* editor.readCut(directory, cutId);
      assert.deepStrictEqual(volumes(proposed), [1, 1]);
      assert.deepStrictEqual(
        proposed.proposals.map(({ summary, length }) => [summary, length]),
        [
          ["Drop A", 2],
          ["Louder B", 4],
        ],
      );
      const imagined = yield* editor.readCut(directory, cutId, { withProposals: [shorter!.id] });
      assert.strictEqual(imagined.length, 2);

      yield* editor.decideProposal(directory, shorter!.id, user, false, "I like it");
      const applied = yield* editor.decideProposal(directory, loud!.id, user, true);
      assert.deepStrictEqual([volumes(applied), applied.proposals], [[1, 2], []]);
      assert.strictEqual(
        yield* codeOf(editor.decideProposal(directory, shorter!.id, user, true)),
        "already_decided",
      );
      assert.deepStrictEqual(
        (yield* editor.proposals(directory, cutId)).map(({ summary, status }) => [summary, status]),
        [
          ["Drop A", "rejected"],
          ["Louder B", "accepted"],
        ],
      );
    }),
  );

  it.effect("refuses a proposal whose target changed since, and keeps it pending", () =>
    Effect.gen(function* () {
      const { editor, directory, cutId } = yield* project;
      const [first] = yield* editor.propose(directory, cutId, agent, [
        { summary: "Quieter", changes: [setVolume("shot_a", 0.5)] },
      ]);
      yield* editor.edit(directory, cutId, user, "Mine", [setVolume("shot_a", 0.8)]);
      assert.strictEqual(
        yield* codeOf(editor.decideProposal(directory, first!.id, user, true)),
        "stale",
      );
      const view = yield* editor.readCut(directory, cutId);
      assert.deepStrictEqual(volumes(view), [0.8, 1]);
      assert.isNull(view.proposals[0]!.length);
    }),
  );

  it.effect("refuses every way of changing a locked shot, for agents and the user", () =>
    Effect.gen(function* () {
      const { editor, directory, cutId } = yield* project;
      const [early] = yield* editor.propose(directory, cutId, agent, [
        { summary: "Quieter", changes: [setVolume("shot_a", 0.5)] },
      ]);
      const change = [setVolume("shot_a", 0.1)];
      const option = (changes: ReadonlyArray<Change>) => ({ label: "x", detail: "", changes });
      const asked = yield* editor.ask(directory, cutId, agent, {
        header: "Sound",
        text: "How loud?",
        options: [option(change), option([])],
      });
      const { version } = yield* editor.edit(directory, cutId, user, "Loud", [
        setVolume("shot_a", 2),
      ]);
      yield* editor.lock(directory, cutId, "shot_a", agent, "Approved");
      assert.deepStrictEqual(
        yield* Effect.all([
          codeOf(editor.propose(directory, cutId, agent, [{ summary: "Again", changes: change }])),
          codeOf(editor.decideProposal(directory, early!.id, user, true)),
          codeOf(editor.edit(directory, cutId, user, "Direct", change)),
          codeOf(editor.undo(directory, cutId, user)),
          codeOf(editor.restoreVersion(directory, cutId, version - 1, user)),
          codeOf(editor.composition(directory, cutId, [early!.id])),
          codeOf(
            editor.answerQuestion(directory, asked.question!.id, {
              optionId: asked.question!.options[0]!.id,
            }),
          ),
          codeOf(editor.decideChanges(directory, cutId, MAIN_CUT, ["sound:shot_a"], false)),
        ]),
        Array.from({ length: 8 }, () => "shot_locked"),
      );
      const { items } = yield* editor.compare(directory, cutId, MAIN_CUT);
      assert.deepStrictEqual(
        items.map(({ id, locked }) => [id, locked]),
        [["sound:shot_a", true]],
      );
      yield* editor.unlock(directory, cutId, "shot_a");
      assert.deepStrictEqual(volumes(yield* editor.undo(directory, cutId, user)), [1, 1]);
    }),
  );

  it.effect("rejects and accepts changes one by one, against Main and the footage", () =>
    Effect.gen(function* () {
      const { editor, directory, cutId } = yield* project;
      yield* editor.edit(
        directory,
        cutId,
        agent,
        "Skip the pause",
        [{ type: "cut-range", shotId: "shot_a", in: 0.5, out: 1 }],
        "Dead air",
      );
      yield* editor.edit(directory, cutId, agent, "Drop B", [
        { type: "remove-shot", shotId: "shot_b" },
      ]);
      const toMain = yield* editor.compare(directory, cutId, MAIN_CUT);
      assert.deepStrictEqual([toMain.baseLength, toMain.length], [4, 1.5]);
      assert.deepStrictEqual(
        toMain.items.map(({ id, title, reason, lengthIfSwitched }) => [
          id,
          title,
          reason,
          lengthIfSwitched,
        ]),
        [
          ["trim:shot_a", "Skip the pause", "Dead air", 2],
          ["shot-removed:shot_b", "Drop B", "", 3.5],
        ],
      );
      const rejected = yield* editor.decideChanges(
        directory,
        cutId,
        MAIN_CUT,
        ["shot-removed:shot_b"],
        false,
      );
      assert.strictEqual(rejected.length, 3.5);
      assert.deepStrictEqual(
        rejected.items.map(({ id, state }) => [id, state]),
        [
          ["trim:shot_a", "pending"],
          ["shot-removed:shot_b", "rejected"],
        ],
      );
      const accepted = yield* editor.decideChanges(
        directory,
        cutId,
        MAIN_CUT,
        rejected.items.map(({ id }) => id),
        true,
      );
      assert.strictEqual(accepted.length, 1.5);
      assert.deepStrictEqual(
        accepted.items.map(({ state }) => state),
        ["accepted", "accepted"],
      );

      const toFootage = yield* editor.compare(directory, cutId, "footage");
      assert.deepStrictEqual([toFootage.baseLength, toFootage.length], [10, 1.5]);
      const pause = toFootage.items.find(({ title }) => title === "Skip the pause")!;
      const back = yield* editor.decideChanges(directory, cutId, "footage", [pause.id], false);
      assert.strictEqual(back.length, 2);
      assert.strictEqual(back.items.find(({ id }) => id === pause.id)!.state, "rejected");
    }),
  );

  it.effect("asks one question with the length of each answer, and applies the choice", () =>
    Effect.gen(function* () {
      const { editor, directory, cutId } = yield* project;
      const question = {
        header: "Second shot",
        text: "Keep it?",
        options: [
          {
            label: "Cut it",
            detail: "",
            changes: [{ type: "remove-shot", shotId: "shot_b" }] satisfies ReadonlyArray<Change>,
          },
          { label: "Keep it", detail: "", changes: [] },
        ],
      };
      const asked = yield* editor.ask(directory, cutId, agent, question);
      assert.deepStrictEqual(
        asked.question!.options.map(({ length }) => length),
        [2, 4],
      );
      assert.strictEqual(
        yield* codeOf(editor.ask(directory, cutId, agent, question)),
        "invalid_change",
      );
      const { id, options } = asked.question!;
      const answered = yield* editor.answerQuestion(directory, id, { optionId: options[0]!.id });
      assert.deepStrictEqual([answered.length, answered.question], [2, null]);
      assert.strictEqual(
        yield* codeOf(editor.answerQuestion(directory, id, { text: "Hm" })),
        "already_decided",
      );
    }),
  );
});

it.layer(layer)("VideoEditor files", (it) => {
  it.effect("keeps both of two edits made at once", () =>
    Effect.gen(function* () {
      const { editor, directory, cutId } = yield* project;
      yield* Effect.all(
        [
          editor.edit(directory, cutId, user, "A", [setVolume("shot_a", 0.5)]),
          editor.edit(directory, cutId, agent, "B", [setVolume("shot_b", 0.5)]),
        ],
        { concurrency: 2 },
      );
      assert.deepStrictEqual(volumes(yield* editor.readCut(directory, cutId)), [0.5, 0.5]);
    }),
  );

  it.effect("finds projects in a workspace, and never makes one over existing files", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const { editor, directory } = yield* project;
      const film = [{ directory, name: "Film" }];
      assert.deepStrictEqual(yield* editor.find(path.dirname(directory)), film);
      assert.deepStrictEqual(yield* editor.find(directory), film);
      assert.strictEqual(yield* codeOf(editor.create(directory, "Again", FPS)), "invalid_project");
    }),
  );

  it.effect("does not write through a linked folder", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { editor, directory, cutId } = yield* project;
      const elsewhere = yield* fs.makeTempDirectoryScoped();
      yield* fs.symlink(elsewhere, path.join(directory, "proposals"));
      const change = { summary: "Quieter", changes: [setVolume("shot_a", 0.5)] };
      assert.strictEqual(
        yield* codeOf(editor.propose(directory, cutId, agent, [change])),
        "invalid_project",
      );
      assert.deepStrictEqual(yield* fs.readDirectory(elsewhere), []);
    }),
  );

  it.effect("stores words and moments, refusing ones outside the file", () =>
    Effect.gen(function* () {
      const { editor, directory } = yield* project;
      const words = [{ text: "Okay.", start: 1, end: 1.5 }];
      yield* editor.describeFootage(directory, { mediaId: clip.id, words });
      const moments = [{ in: 0, out: 3, title: "Falls", tags: ["moon"] }];
      yield* editor.describeFootage(directory, { mediaId: clip.id, moments });
      const saved = yield* editor.readFootage(directory, clip.id);
      assert.deepStrictEqual(saved, { mediaId: clip.id, words, moments });
      const late = [{ text: "Late", start: 11, end: 12 }];
      assert.strictEqual(
        yield* codeOf(editor.describeFootage(directory, { mediaId: clip.id, words: late })),
        "invalid_change",
      );
    }),
  );

  it.effect("escapes text in the composition", () =>
    Effect.gen(function* () {
      const { editor, directory, cutId } = yield* project;
      const text = `<script>"&'</script>`;
      yield* editor.edit(directory, cutId, user, "Text", [
        {
          type: "set-caption",
          caption: { shotId: null, start: 0, length: 1, text, position: "top" },
        },
      ]);
      const html = yield* editor.composition(directory, cutId);
      assert.include(html, "&lt;script&gt;&quot;&amp;&#39;&lt;/script&gt;");
      assert.notInclude(html, "<script");
    }),
  );

  it.effect("takes two clips to a reviewed cut, Main and real files in both shapes", (ctx) =>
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

      yield* editor.create(directory, "My film", FPS);
      const red = yield* editor.importMedia(directory, path.join(root, "red clip.mp4"));
      const blue = yield* editor.importMedia(directory, path.join(root, "blue.mp4"));
      assert.deepInclude(red, { kind: "video", width: 320, height: 180, hasAudio: true });
      assert.isFalse(blue.hasAudio);
      const still = yield* editor.frame(directory, red.id, 99);
      assert.deepInclude(yield* editor.inspect(still), { kind: "image", height: 360 });
      const loudness = yield* editor.peaks(directory, red.id);
      assert.approximately(loudness.length, 60, 2);
      assert.isAbove(loudness[30]!, 0.05);

      const { id: cutId } = yield* editor.openCut(directory, THREAD, "first", MAIN_CUT);
      const shot = (mediaId: string, end: number): ReadonlyArray<Change> => [
        { type: "add-shot", mediaId, in: 1, out: end },
      ];
      const [first, second, third] = yield* editor.propose(directory, cutId, agent, [
        { summary: "Open on red", changes: shot(red.id, 2) },
        { summary: "Cut to blue", changes: shot(blue.id, 2) },
        { summary: "End on red", changes: shot(red.id, 3) },
      ]);
      yield* editor.decideProposal(directory, first!.id, user, true);
      const cut = yield* editor.decideProposal(directory, second!.id, user, true);
      yield* editor.decideProposal(directory, third!.id, user, false);
      // Leaves two pieces of blue, 1-1.25 and 1.75-2.
      yield* editor.edit(directory, cutId, user, "Cut some words", [
        { type: "cut-range", shotId: cut.content.shots[1]!.id, in: 1.25, out: 1.75 },
      ]);
      yield* editor.bringIntoMain(directory, cutId);

      const request = (cut: string, aspect: "16:9" | "9:16"): RenderRequest => ({
        kind: "export",
        cutId: cut,
        aspect,
        resolution: 360,
        captions: true,
      });
      const wide = yield* editor.startRender(directory, request(MAIN_CUT, "16:9"));
      const same = yield* editor.startRender(directory, request(MAIN_CUT, "16:9"));
      assert.strictEqual(same.id, wide.id);
      const tall = yield* editor.startRender(directory, request(cutId, "9:16"));
      const dropped = yield* editor.startRender(directory, {
        kind: "preview",
        cutId,
        proposalIds: [],
      });
      const stopped = yield* editor.cancelRender(directory, dropped.id);
      assert.strictEqual(stopped.status, "cancelled");

      for (const [job, width, height] of [
        [wide, 640, 360],
        [tall, 360, 640],
      ] as const) {
        const done = yield* editor.awaitRender(directory, job.id);
        assert.deepInclude(done, { status: "done", percent: 100, width, height }, done.error);
        const facts = yield* editor.inspect(done.file!);
        assert.deepInclude(facts, { kind: "video", width, height, hasAudio: true, fps: 30 });
        assert.approximately(facts.duration, 1.5, 0.05);
      }
      const file = (yield* editor.awaitRender(directory, wide.id)).file!;
      const pixel = (at: number) =>
        spawner.string(
          ChildProcess.make(
            env.HYPERFRAMES_FFMPEG_PATH!,
            ["-v", "error", "-ss", String(at), "-i", file, "-frames:v", "1"].concat([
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
      const [early, late] = [hue(yield* pixel(0.5)), hue(yield* pixel(1.4))];
      assert.isAbove(Math.abs(early - late), 30);

      const { jobs } = yield* editor.read(directory);
      assert.sameMembers(
        jobs.map(({ status }) => status),
        ["done", "done", "cancelled"],
      );
      assert.deepStrictEqual(
        (yield* fs.readDirectory(directory)).filter((name) => name.startsWith(".")),
        [],
      );
    }).pipe(Effect.scoped),
  );
});
