import type { Product } from "./identity.ts";

/** Everything that names this app. To rename it, edit this file and packages/product/icon.svg. */
export const product: Product = {
  name: "Video Editor",
  slug: "videoeditor",
  appId: "app.videoeditor.desktop",
  linuxAppId: "app.videoeditor.VideoEditor",
  dataDirectory: ".videoeditor",
  urlScheme: "videoeditor",
  command: "videoeditor",
  ports: { server: 4783, devServer: 24773, devWeb: 28733 },
  updateRepository: null,
  telemetryHost: null,
  foreignDataDirectory: ".t3",
};
