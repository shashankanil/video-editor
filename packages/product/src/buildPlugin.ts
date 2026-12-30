// oxlint-disable effecttsgo/node-builtin-import -- a build plugin has no Effect runtime
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { hashSource } from "generaltranslation/id";

import { product } from "./product.ts";
import { rebrand, rebrandNames, rebrandTranslation } from "./rebrand.ts";

const root = NodeURL.fileURLToPath(new URL("../../..", import.meta.url));

/** Code that talks to agents stays word for word what T3 Code has, on the server. */
const AGENT_CODE = [
  "apps/server/src/provider/",
  "apps/server/src/orchestration-v2/",
  "apps/server/src/mcp/",
  "apps/server/src/mcpApps/",
  "packages/effect-acp/",
  "packages/provider-",
  "packages/contracts/src/agentTools.ts",
  "packages/contracts/src/orchestrationV2.ts",
  "packages/contracts/src/orchestratorMcp.ts",
];

/** Names that code reads back: the workflow file API and the list of commands. */
const NEVER = [
  "packages/product/",
  "apps/server/src/workflows/WorkflowRuntime.ts",
  "apps/server/src/feedback/FeedbackReport.ts",
];

/** These install or start T3 Code's own command line, on this machine or another one. */
const T3_COMMAND_LINE = [
  "packages/ssh/",
  "packages/shared/src/cliRelease.ts",
  "apps/desktop/src/wsl/",
  "apps/server/src/cli/install.ts",
  "apps/server/src/cli/uninstall.ts",
  "apps/server/src/cli/update.ts",
  "apps/server/src/cloud/pinnedRuntime.ts",
  "apps/server/src/cloud/servicePreflight.ts",
];

const CATALOG = /[\\/]i18n[\\/]translations[\\/][\w-]+\.json$/;
type Tree = string | { readonly [key: string]: Tree } | ReadonlyArray<Tree>;

/** Applies `change` to every text. `<code>t3</code>` is the command, which its text alone can't say. */
const mapText = (tree: unknown, change: (text: string) => string): unknown =>
  typeof tree === "string"
    ? change(tree)
    : Array.isArray(tree)
      ? tree.map((branch) => mapText(branch, change))
      : tree !== null && typeof tree === "object"
        ? Object.fromEntries(
            Object.entries(tree).map(([key, branch]) => [
              key,
              key === "c" && branch === "t3" ? product.command : mapText(branch, change),
            ]),
          )
        : tree;

const FORMATS = ["MESSAGE_TREE", "JSX"] as const;
const keyOf = (source: Tree, dataFormat: (typeof FORMATS)[number]) =>
  hashSource({ source: source as Parameters<typeof hashSource>[0]["source"], dataFormat });

/**
 * A translation is looked up by the hash of its English text, which the build changes. The old key
 * stays for messages whose hash was taken before that.
 */
export function rebrandCatalog(
  translations: Readonly<Record<string, Tree>>,
  english: Readonly<Record<string, Tree>>,
) {
  const result: Record<string, unknown> = {};
  for (const [key, translation] of Object.entries(translations)) {
    const source = english[key];
    const allText = JSON.stringify(source ?? "");
    const text = mapText(translation, (part) => rebrandTranslation(part, allText));
    result[key] = text;
    if (source === undefined) continue;
    const renamed = mapText(source, rebrand) as Tree;
    if (JSON.stringify(renamed) === allText) continue;
    const format = FORMATS.find((candidate) => keyOf(source, candidate) === key);
    if (format !== undefined) result[keyOf(renamed, format)] = text;
  }
  return result;
}

/** Text of one source file as this app ships it. */
export function rebrandSource(file: string, code: string, target: "client" | "server") {
  const path = NodePath.relative(root, file).replaceAll("\\", "/");
  const within = (places: ReadonlyArray<string>) => places.some((place) => path.startsWith(place));
  if (path.startsWith("../") || path.includes("node_modules/") || within(NEVER)) return code;
  if (target === "server" && within(AGENT_CODE)) return code;
  return within(T3_COMMAND_LINE) ? rebrandNames(code) : rebrand(code);
}

/**
 * Puts this app's name where T3 Code's is, in everything the build reads. Tests run without it, so
 * upstream's keep passing.
 */
export function rebrandPlugin(target: "client" | "server") {
  const fileOf = (id: string) => id.replace(/[?#].*$/, "");
  return {
    name: "workprint:rebrand",
    enforce: "post" as const,
    load(id: string) {
      const file = fileOf(id);
      if (process.env.VITEST || !CATALOG.test(file)) return null;
      const read = (path: string) => JSON.parse(NodeFS.readFileSync(path, "utf8"));
      const english = read(NodePath.join(NodePath.dirname(file), "en.json"));
      return {
        code: JSON.stringify(rebrandCatalog(read(file), english)),
        moduleType: "json" as const,
      };
    },
    transform(code: string, id: string) {
      const file = fileOf(id);
      if (process.env.VITEST || !/\.(?:[cm]?[jt]sx?|html)$/.test(file)) return null;
      const changed = rebrandSource(file, code, target);
      return changed === code ? null : { code: changed, map: null };
    },
  };
}
