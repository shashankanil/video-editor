// The apps' own code under the real product identity; upstream's tests run it with T3 Code's.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { resolveDesktopAppControlAddress } from "@t3tools/shared/desktopAppControl";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveTelemetryStatus } from "@t3tools/shared/otelEnvironment";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { resolveLinuxDesktopEntryName } from "../../../apps/desktop/src/app/DesktopEarlyElectronStartup.ts";
import { resolveDesktopBaseDir } from "../../../apps/desktop/src/app/DesktopStatePaths.ts";
import { resolveUserDataPath } from "../../../apps/desktop/src/app/DesktopUserData.ts";
import {
  BOOT_SERVICE_LAUNCHD_LABEL,
  BOOT_SERVICE_UNIT_FILE,
} from "../../../apps/server/src/cloud/bootService.ts";
import { DEFAULT_PORT } from "../../../apps/server/src/config.ts";
import { DESKTOP_RENDERER_ORIGINS } from "../../../apps/server/src/httpCors.ts";
import { resolveBaseDir } from "../../../apps/server/src/os-jank.ts";
const joinPath = (...parts: ReadonlyArray<string>) => parts.join("/");
const baseDir = (t3Home: string | undefined) =>
  resolveDesktopBaseDir({
    homeDirectory: "/home/me",
    joinPath,
    t3Home: Option.fromUndefinedOr(t3Home),
  });

it("never opens T3 Code's data, even when a T3 Code terminal passes its home on", () => {
  for (const inherited of [undefined, "/home/me/.t3", "/home/me/.t3/", "~/.t3"])
    assert.strictEqual(baseDir(inherited), "/home/me/.workprint");
  assert.strictEqual(baseDir("/elsewhere"), "/elsewhere");
});

it.effect("keeps its own Electron profile, which also holds the single-instance lock", () =>
  Effect.gen(function* () {
    for (const isDevelopment of [true, false]) {
      const profile = yield* resolveUserDataPath({
        appDataDirectory: "/config",
        isDevelopment,
        platform: "darwin",
      });
      assert.match(profile, /^\/config\/workprint-/);
    }
  }).pipe(Effect.provide(NodeServices.layer)),
);

it("has its own desktop entry and control socket, and sends no usage data", () => {
  assert.strictEqual(
    resolveLinuxDesktopEntryName(false),
    "io.github.shashankanil.workprint.desktop",
  );
  const { address } = resolveDesktopAppControlAddress({
    stateDir: "/state",
    platform: "darwin",
    tempDir: "/tmp",
    userId: 501,
    joinPath,
  });
  assert.match(address, /^\/tmp\/workprint-501\//);
  assert.strictEqual(
    resolveTelemetryStatus({ env: { T3CODE_TELEMETRY_ENABLED: "true" } }).effectiveTier,
    "off",
  );
});

it.effect("resolves the same home in the server", () =>
  Effect.gen(function* () {
    for (const inherited of [undefined, "", "/home/me/.t3", "/home/me/.t3/", "~/.t3"])
      assert.strictEqual(yield* resolveBaseDir(inherited), "/home/me/.workprint");
    assert.strictEqual(yield* resolveBaseDir("/elsewhere"), "/elsewhere");
  }).pipe(
    Effect.provideService(HostProcess.HomeDirectory, "/home/me"),
    Effect.provide(NodeServices.layer),
  ),
);

it("has its own port, service and window origin", () => {
  assert.strictEqual(DEFAULT_PORT, 4783);
  assert.strictEqual(BOOT_SERVICE_UNIT_FILE, "workprint.service");
  assert.strictEqual(BOOT_SERVICE_LAUNCHD_LABEL, "io.github.shashankanil.workprint.service");
  assert.include(DESKTOP_RENDERER_ORIGINS, "workprint://app");
});
