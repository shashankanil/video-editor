// oxlint-disable effecttsgo/node-builtin-import -- Reads static files; nothing here uses Effect.
import * as NodeFS from "node:fs";

import { describe, expect, it } from "vite-plus/test";

import { product } from "./product.ts";
import { product as t3Code } from "./upstream.ts";

const read = (path: string) =>
  NodeFS.readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");

describe("product", () => {
  it("shares no identifier, folder or port with T3 Code", () => {
    for (const key of [
      "name",
      "slug",
      "appId",
      "linuxAppId",
      "dataDirectory",
      "urlScheme",
      "command",
      "updateRepository",
      "telemetryHost",
    ] as const)
      expect(product[key], key).not.toEqual(t3Code[key]);
    const taken = Object.values(t3Code.ports);
    for (const port of Object.values(product.ports)) expect(taken).not.toContain(port);
    expect(product.foreignDataDirectory).toBe(t3Code.dataDirectory);
  });

  it("uses a slug that is safe in socket, systemd and package names", () => {
    expect(product.slug).toMatch(/^[a-z][a-z0-9]*$/);
    expect(product.urlScheme).toMatch(/^[a-z][a-z0-9+.-]*$/);
  });

  it("is what the static files say", () => {
    const manifest = JSON.parse(read("apps/web/public/manifest.webmanifest"));
    expect([manifest.name, manifest.short_name]).toEqual([product.name, product.name]);
    expect(JSON.parse(read("apps/desktop/package.json")).productName).toBe(product.name);
  });
});
