import * as NodeURL from "node:url";

/** For test configs only: gives upstream's tests the names they expect. */
export const upstreamIdentity = {
  find: /^@editor\/product$/,
  replacement: NodeURL.fileURLToPath(new URL("./upstream.ts", import.meta.url)),
};
