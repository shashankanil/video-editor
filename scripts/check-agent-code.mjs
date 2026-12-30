// Fails when code that talks to agents (ACP, providers, adapters) differs from T3 Code.
// After merging upstream, set `upstreamCommit` to the upstream commit that was merged.
import * as NodeChildProcess from "node:child_process";
import * as NodeURL from "node:url";

const upstreamCommit = "aeb0d6df6cba49907edc7dab83446dcfb1b85174";

const pinnedPaths = [
  "packages/effect-acp",
  "packages/provider-acp",
  "packages/provider-acp-registry",
  "packages/provider-copilot",
  "packages/provider-core",
  "apps/server/src/provider",
  "apps/server/src/orchestration-v2",
  // A measurement of the tool list, which our video tools make longer. No code reads it at run time.
  ":(exclude)apps/server/src/provider/agentContextBudget.json",
];

const cwd = NodeURL.fileURLToPath(new URL("..", import.meta.url));
const git = (...args) =>
  NodeChildProcess.execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

try {
  git("merge-base", "--is-ancestor", upstreamCommit, "HEAD");
} catch {
  console.error(`T3 Code commit ${upstreamCommit} is not in this history. Fetch the full history.`);
  process.exit(1);
}

const changed = [
  git("diff", "--name-status", upstreamCommit, "--", ...pinnedPaths),
  git("ls-files", "--others", "--exclude-standard", "--", ...pinnedPaths),
].filter(Boolean);

if (changed.length > 0) {
  console.error(
    `Agent code differs from T3 Code ${upstreamCommit.slice(0, 11)}:\n${changed.join("\n")}`,
  );
  process.exit(1);
}
console.log(`Agent code matches T3 Code ${upstreamCommit.slice(0, 11)}.`);
