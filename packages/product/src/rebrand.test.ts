// oxlint-disable effecttsgo/node-builtin-import -- Reads static files; nothing here uses Effect.
import * as NodeFS from "node:fs";
import * as NodeURL from "node:url";

import { hashSource } from "generaltranslation/id";
import { describe, expect, it } from "vite-plus/test";

import { rebrandCatalog, rebrandSource } from "./buildPlugin.ts";
import { rebrand } from "./rebrand.ts";

const file = (path: string) => NodeURL.fileURLToPath(new URL(`../../../${path}`, import.meta.url));
const catalog = (app: string, locale: string) =>
  JSON.parse(NodeFS.readFileSync(file(`apps/${app}/src/i18n/translations/${locale}.json`), "utf8"));

describe("rebrand", () => {
  it.each([
    [
      "Restart T3 Code on a T3 thread's machine",
      "Restart Workprint on a Workprint thread's machine",
    ],
    [
      "Run `npx t3 triage`, then `sudo npx t3 browser setup`",
      "Run `workprint triage`, then `sudo workprint browser setup`",
    ],
    ["name=T3%20Code", "name=Workprint"],
    [
      "https://github.com/pingdotgg/t3code/issues/new",
      "https://github.com/shashankanil/workprint/issues/new",
    ],
  ])("changes %j", (from, to) => expect(rebrand(from)).toBe(to));

  it.each([
    "Link T3 Chat",
    "T3_HOME",
    "T3.workflow(…)",
    "T3-Captured-At",
    "com.t3tools.t3code",
    "t3@1.2.3",
    "{ server: t3 }",
  ])("keeps %j", (text) => expect(rebrand(text)).toBe(text));

  it("leaves what the server tells agents alone, and the name of the original", () => {
    const text = 'const text = "You are running in T3 Code";';
    for (const path of [
      "apps/server/src/provider/a.ts",
      "packages/provider-core/src/server/a.ts",
      "packages/product/src/product.ts",
    ])
      expect(rebrandSource(file(path), text, "server"), path).toBe(text);
    expect(rebrandSource(file("apps/server/src/ws.ts"), text, "server")).toContain("Workprint");
  });

  // The library finds a translation by hashing the English text, which the build has changed.
  it.each(["web", "desktop"])("still finds every translation of %s after the change", (app) => {
    const [english, german] = [catalog(app, "en"), catalog(app, "de")];
    const shipped = rebrandCatalog(german, english);
    const renamed = Object.entries<unknown>(english).flatMap(([key, source]) =>
      typeof source === "string" && rebrand(source) !== source ? [{ key, source }] : [],
    );
    expect(renamed.length).toBeGreaterThan(0);
    for (const { key, source } of renamed) {
      const keys = (["MESSAGE_TREE", "JSX"] as const).map((dataFormat) =>
        hashSource({ source: rebrand(source), dataFormat }),
      );
      const found = keys.find((candidate) => candidate in shipped);
      expect(found, source).toBeDefined();
      expect(shipped[found!], source).toBe(shipped[key]);
    }
  });
});
