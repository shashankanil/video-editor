// The video tools through their real access declarations and the real VideoEditor, over real files.
import * as VideoEditor from "@editor/video/VideoEditor";
import { layerRenderBrowser, makeClip, mediaTools } from "@editor/video/testing";
import type { Change } from "@editor/video-contract/project";
import { assert, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import type * as Tool from "effect/ai/Tool";

import * as McpToolkitSupport from "../../../../testkit/McpToolkitSupport.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as VideoHandlers from "./handlers.ts";
import { VideoToolkit } from "./tools.ts";

const threadId = ThreadId.make("thread:video");
type Tools = typeof VideoToolkit.tools;

/** Calls the tools as a live thread whose workspace is `<root>/workspace`. */
const asThread = Effect.fnUntraced(function* (runtimeMode: RuntimeMode) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
  const workspace = path.join(root, "workspace");
  yield* fs.makeDirectory(workspace);
  const shell = { ...liveThreadShell(threadId, { runtimeMode }), worktreePath: workspace };
  const toolkit = yield* VideoToolkit.pipe(
    Effect.provide(McpToolAccess.HandlersLayer.layer(VideoHandlers.layer)),
  );
  const call = <Name extends keyof Tools & string>(
    name: Name,
    input: Tool.ParametersEncoded<Tools[Name]>,
  ) =>
    toolkit.handle(name, input as never).pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.map(
        (results) =>
          results.at(-1)!.result as Tool.Success<Tools[Name]> & {
            readonly code?: string;
            readonly message?: string;
          },
      ),
      Effect.provideService(ThreadManagementService.ThreadManagementService, {
        ...threads,
        getThreadShell: () => Effect.succeed(shell),
      }),
      Effect.provideService(McpInvocationContext.McpInvocationContext, {
        environmentId: EnvironmentId.make("environment:video"),
        requestNamespace: "provider-session:video",
        thread: {
          threadId,
          providerSessionId: "provider-session:video",
          providerInstanceId: ProviderInstanceId.make("codex"),
        },
        client: undefined,
        capabilities: new Set(["orchestration"] as const),
        issuedAt: 0,
      }),
    );
  return { call, root, workspace };
});

const layer = VideoEditor.layer.pipe(
  Layer.provide(layerRenderBrowser()),
  Layer.provideMerge(McpToolkitSupport.makeMcpTestBaseLayer({ name: "video-tools" })),
);

it.layer(layer)("video tools", (it) => {
  it.effect("keep a thread below full access inside its workspace, links included", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { call, root, workspace } = yield* asThread("auto");
      const outside = path.join(root, "outside");
      yield* fs.makeDirectory(outside);
      yield* fs.symlink(outside, path.join(workspace, "link"));
      const create = (project: string) =>
        call("video_create_project", { project, name: "Film" }).pipe(
          Effect.map((result) => result.code),
        );
      assert.strictEqual(yield* create("../outside/film"), "capability_denied");
      assert.strictEqual(yield* create("link/film"), "capability_denied");
      assert.isUndefined(yield* create("film"));
      const probe = yield* call("video_inspect_media", { file: path.join(outside, "a.mp4") });
      assert.strictEqual(probe.code, "capability_denied");

      const trusted = yield* asThread("full-access");
      const elsewhere = path.join(trusted.root, "film");
      const made = yield* trusted.call("video_create_project", {
        project: elsewhere,
        name: "Film",
      });
      assert.isUndefined(made.code);
    }).pipe(Effect.scoped),
  );

  it.effect("take an agent from a file to an export, and stop at a locked shot", (ctx) =>
    Effect.gen(function* () {
      const tools = yield* mediaTools;
      if (!tools.ffmpeg || !tools.browser)
        return ctx.skip("Set the HYPERFRAMES_* paths to run this test.");
      const path = yield* Path.Path;
      const { call, workspace } = yield* asThread("auto");
      const project = "film";
      yield* makeClip(path.join(workspace, "clip.mp4"), { color: "red", seconds: 3, tone: 440 });
      yield* call("video_create_project", { project, name: "Film" });
      const media = yield* call("video_import_media", { project, file: "clip.mp4" });
      const shot = (out: number): ReadonlyArray<Change> => [
        { type: "add-shot", mediaId: media.id, in: 0, out },
      ];
      const { pending, cutId } = yield* call("video_propose", {
        project,
        proposals: [
          { summary: "Keep one second", changes: shot(1) },
          { summary: "Keep two seconds", changes: shot(2) },
        ],
      });
      assert.notStrictEqual(cutId, "main");
      const [short, long] = pending;
      const preview = yield* call("video_render", {
        project,
        kind: "preview",
        proposalIds: [long!.id],
      });
      assert.deepInclude(preview, { status: "done", width: 640, height: 360 });
      assert.approximately((preview as { length: number }).length, 2, 0.05);

      yield* call("video_decide_proposal", { project, proposalId: short!.id, decision: "apply" });
      const cut = yield* call("video_decide_proposal", {
        project,
        proposalId: long!.id,
        decision: "reject",
      });
      assert.deepStrictEqual([cut.content.shots.length, cut.pending.length, cut.length], [1, 0, 1]);
      const main = yield* call("video_read_cut", { project, cutId: "main" });
      assert.strictEqual(main.length, 0);

      const shotId = cut.content.shots[0]!.id;
      const asked = yield* call("video_ask", {
        project,
        header: "Shape",
        text: "Which part?",
        options: [
          {
            label: "First half",
            detail: "",
            changes: [{ type: "update-shot", shotId, set: { out: 0.5 } }],
          },
          { label: "All of it", detail: "", changes: [] },
        ],
      });
      assert.deepStrictEqual(
        asked.options.map(({ length }) => length),
        [0.5, 1],
      );
      const review = yield* call("video_compare", { project, against: "footage" });
      assert.deepStrictEqual(
        review.changes.map(({ kind, lengthDelta }) => [kind, lengthDelta]),
        [["footage-removed", -2]],
      );

      yield* call("video_lock_shot", { project, shotId });
      const refused = yield* call("video_propose", {
        project,
        proposals: [{ summary: "Drop it", changes: [{ type: "remove-shot", shotId }] }],
        apply: true,
      });
      assert.include(refused.message, "shot_locked");
      assert.include((yield* call("video_undo", { project })).message, "shot_locked");

      const file = yield* call("video_render", {
        project,
        kind: "export",
        aspect: "9:16",
        resolution: 360,
      });
      assert.deepInclude(file, { status: "done", width: 360, height: 640 });
      assert.approximately((file as { length: number }).length, 1, 0.05);
    }).pipe(Effect.scoped),
  );
});
