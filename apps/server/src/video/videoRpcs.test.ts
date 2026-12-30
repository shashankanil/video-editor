// The screens' calls through the app's own RPC group and authorization, over real files.
import { layerRenderBrowser } from "@editor/video/testing";
import * as VideoEditor from "@editor/video/VideoEditor";
import type { Change } from "@editor/video-contract/project";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  type AuthEnvironmentScope,
  AuthFilesystemReadScope,
  AuthOrchestrationOperateScope,
  EnvironmentAuthorizationError,
} from "@t3tools/contracts/auth";
import { videoRpcs } from "@editor/video-contract/rpc";
import { RpcScopeAuthorization, WsRpcGroup } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as RpcTest from "effect/rpc/RpcTest";

import * as RpcAuthorization from "../auth/RpcAuthorization.ts";
import { VIDEO_RPC_SCOPES, videoHandlers } from "./videoRpcs.ts";

const group = RpcGroup.make(...videoRpcs(EnvironmentAuthorizationError)).middleware(
  RpcScopeAuthorization,
);
const connect = (scopes: ReadonlyArray<AuthEnvironmentScope>) =>
  RpcTest.makeClient(group).pipe(
    Effect.provide(Layer.merge(group.toLayer(videoHandlers), RpcAuthorization.layer(scopes))),
  );
const reasonOf = <A, E extends { readonly _tag: string }>(call: Effect.Effect<A, E>) =>
  call.pipe(
    Effect.as("allowed"),
    Effect.catch((error) => Effect.succeed("code" in error ? String(error.code) : error._tag)),
  );

const layer = VideoEditor.layer.pipe(
  Layer.provide(layerRenderBrowser()),
  Layer.provide(SecureRandom.layerWebCrypto),
  Layer.provideMerge(NodeServices.layer),
);

it.layer(layer)("video calls", (it) => {
  it.effect("are part of the app's RPC group", () =>
    Effect.sync(() => {
      for (const tag of Object.keys(VIDEO_RPC_SCOPES)) assert.isTrue(WsRpcGroup.requests.has(tag));
    }),
  );

  it.effect("let the user edit Main and a thread's cut, and a reader only look", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = path.join(yield* fs.makeTempDirectoryScoped(), "film");
      const user = yield* connect([AuthFilesystemReadScope, AuthOrchestrationOperateScope]);
      const reader = yield* connect([AuthFilesystemReadScope]);

      const create = { directory, name: "Film", fps: { num: 30, den: 1 } };
      assert.strictEqual(
        yield* reasonOf(reader["video.create"](create)),
        "EnvironmentAuthorizationError",
      );
      assert.strictEqual(
        yield* reasonOf(user["video.create"]({ ...create, directory: "film" })),
        "invalid_project",
      );
      yield* user["video.create"](create);
      const { id: cutId } = yield* user["video.openCut"]({
        directory,
        threadId: "thread-1",
        name: "vertical",
        from: "main",
      });
      const changes: ReadonlyArray<Change> = [{ type: "set-aspect", aspect: "9:16" }];
      yield* user["video.edit"]({ directory, cutId, summary: "Vertical", changes });
      const review = yield* reader["video.compare"]({ directory, cutId, against: "main" });
      assert.deepStrictEqual(
        review.items.map(({ id, state }) => [id, state]),
        [["aspect", "pending"]],
      );
      assert.strictEqual(
        yield* reasonOf(reader["video.bringIntoMain"]({ directory, cutId })),
        "EnvironmentAuthorizationError",
      );
      const main = yield* user["video.bringIntoMain"]({ directory, cutId });
      assert.strictEqual(main.aspect, "9:16");
      const undone = yield* user["video.undo"]({ directory, cutId: "main" });
      assert.strictEqual(undone.aspect, "16:9");
    }).pipe(Effect.scoped),
  );
});
