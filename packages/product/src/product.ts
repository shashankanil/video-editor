import type { Product } from "./identity.ts";

/** Everything that names this app. To rename it, edit this file and packages/product/icon.svg. */
export const product: Product = {
  name: "Workprint",
  slug: "workprint",
  appId: "io.github.shashankanil.workprint",
  linuxAppId: "io.github.shashankanil.workprint",
  dataDirectory: ".workprint",
  urlScheme: "workprint",
  command: "workprint",
  ports: { server: 4783, devServer: 24773, devWeb: 28733 },
  updateRepository: null,
  telemetryHost: null,
  foreignDataDirectory: ".t3",
  repositoryUrl: "https://github.com/shashankanil/workprint",
  t3Services: false,
  forkOf: {
    name: "T3 Code",
    company: "T3 Tools",
    url: "https://github.com/pingdotgg/t3code",
  },
};
