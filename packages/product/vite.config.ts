import "vite-plus/test/config";
import { defineConfig } from "vite-plus";

// Unlike every other test config, this one keeps the real product identity.
export default defineConfig({
  run: {
    tasks: {
      test: {
        command: "vp test run",
        cache: {
          input: [{ auto: true }, "!**/node_modules/.vite/**", "!**/node_modules/.vitest-cache/**"],
          output: [],
          untrackedEnv: ["GITHUB_ACTIONS", "GITHUB_STEP_SUMMARY"],
        },
      },
    },
  },
  test: { include: ["src/**/*.test.ts"] },
});
