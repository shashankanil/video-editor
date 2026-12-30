import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as RenderBrowser from "./renderBrowser.ts";

// The installer reports progress by real time.
it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer), { excludeTestServices: true })(
  "render browser",
  (it) => {
    it.effect("asks the network for nothing until told to, and leaves nothing after a cancel", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs.makeTempDirectoryScoped();
        let requests = 0;
        let body: Stream.Stream<Uint8Array> = Stream.concat(
          Stream.make(new Uint8Array(40)),
          Stream.never,
        );
        const browser = yield* RenderBrowser.make(baseDir, {
          version: "1.2.3",
          platform: "fixture",
          url: "https://example.com/browser.zip",
          bytes: 100,
          sha256: "not the hash of what arrives",
        }).pipe(
          Effect.provideService(HostProcess.Environment, {}),
          Effect.provideService(
            HttpClient.HttpClient,
            HttpClient.make((request) =>
              Effect.sync(() => {
                requests++;
                const response = HttpClientResponse.fromWeb(request, new Response(null));
                return Object.defineProperty(response, "stream", { value: body });
              }),
            ),
          ),
        );
        const reaches = (test: (state: Effect.Success<typeof browser.state>) => boolean) =>
          browser.changes.pipe(Stream.filter(test), Stream.runHead);
        const left = fs
          .readDirectory(path.join(baseDir, "render-browser"), { recursive: true })
          .pipe(Effect.map((names) => names.filter((name) => /install-|zip|1\.2\.3/.test(name))));

        assert.deepInclude(yield* browser.state, { status: "missing", bytes: 100 });
        assert.strictEqual(requests, 0);

        yield* browser.install;
        yield* reaches((state) => state.status === "downloading" && state.received === 40);
        yield* browser.cancelInstall;
        const cancelled = yield* browser.state;
        assert.strictEqual(cancelled.status, "missing");
        assert.notProperty(cancelled, "error");
        assert.deepStrictEqual(yield* left, []);

        // The right size with the wrong contents is refused, and can be tried again.
        body = Stream.make(new Uint8Array(100));
        yield* browser.install;
        yield* reaches((state) => state.status === "missing" && state.error !== undefined);
        const refused = yield* browser.state;
        assert.match(refused.status === "missing" ? refused.error! : "", /SHA-256/);
        assert.deepStrictEqual(yield* left, []);
        assert.strictEqual(requests, 2);
      }).pipe(Effect.scoped),
    );
  },
);
