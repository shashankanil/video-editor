import type { Product } from "./identity.ts";

/** T3 Code's identity. Only upstream's own tests run with it, so they need no edits here. */
export const product: Product = {
  name: "T3 Code",
  slug: "t3code",
  appId: "com.t3tools.t3code",
  linuxAppId: "com.t3tools.T3Code",
  dataDirectory: ".t3",
  urlScheme: "t3code",
  command: "t3",
  ports: { server: 3773, devServer: 13773, devWeb: 5733 },
  updateRepository: { owner: "pingdotgg", repo: "t3code" },
  telemetryHost: "https://ingest.t3.codes",
  foreignDataDirectory: null,
  repositoryUrl: "https://github.com/pingdotgg/t3code",
  t3Services: true,
  forkOf: null,
};
