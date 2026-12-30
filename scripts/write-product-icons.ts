// oxlint-disable effecttsgo/node-builtin-import -- A one-off asset generator with no Effect runtime.
/** Redraws every app icon from the drawings in packages/product: `node scripts/write-product-icons.ts`. */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import sharp from "sharp";

import { BRAND_ASSET_PATHS } from "./lib/brand-assets.ts";

const root = NodeURL.fileURLToPath(new URL("..", import.meta.url));
const product = NodePath.join(root, "packages/product");
/** The sprocket holes turn to noise when small, so 32 pixels has fewer and 16 has none. */
const drawing = (size: number) =>
  NodePath.join(product, size < 24 ? "icon-16.svg" : size <= 32 ? "icon-32.svg" : "icon.svg");
const square = (size: number) => {
  const file = drawing(size);
  return sharp(file, { density: file.endsWith("icon.svg") ? 288 : 2304 }).resize(size, size);
};

/** macOS and the web show the picture as is, so it carries its own margin and rounded corners. */
const tile = async (size: number, margin: number) => {
  const inner = Math.round(size * (1 - 2 * margin));
  const mask = Buffer.from(
    `<svg width="${inner}" height="${inner}"><rect width="${inner}" height="${inner}" rx="${inner * 0.225}"/></svg>`,
  );
  const picture = await square(inner)
    .composite([{ input: mask, blend: "dest-in" }])
    .png()
    .toBuffer();
  const before = Math.floor((size - inner) / 2);
  const after = size - inner - before;
  return sharp(picture)
    .extend({ top: before, left: before, bottom: after, right: after, background: "#0000" })
    .png()
    .toBuffer();
};

const ico = async () => {
  const sizes = [16, 24, 32, 48, 64, 128, 256];
  const images = await Promise.all(sizes.map((size) => tile(size, 0)));
  const header = Buffer.alloc(6 + 16 * sizes.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(sizes.length, 4);
  let offset = header.length;
  for (const [index, image] of images.entries()) {
    const entry = 6 + 16 * index;
    header.writeUInt8(sizes[index]! % 256, entry);
    header.writeUInt8(sizes[index]! % 256, entry + 1);
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(image.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += image.length;
  }
  return Buffer.concat([header, ...images]);
};

const webIcons = [
  "favicon.ico",
  "favicon-16x16.png",
  "favicon-32x32.png",
  "apple-touch-icon.png",
  "icon-192x192.png",
  "icon-512x512.png",
].map((name) => `apps/web/public/${name}`);

// The Mac build scales its other sizes down from the large picture.
for (const size of [16, 32])
  NodeFS.writeFileSync(NodePath.join(product, `mac-icon-${size}.png`), await tile(size, 0));

for (const file of [...Object.values(BRAND_ASSET_PATHS), ...webIcons]) {
  // The phone apps' Icon Composer projects are not part of this product.
  if (file.endsWith(".icon")) continue;
  const target = NodePath.join(root, file);
  const size = file.endsWith(".ico") ? 0 : (await sharp(target).metadata()).width;
  const image = file.endsWith(".ico")
    ? await ico()
    : /ios|apple-touch/.test(file)
      ? await square(size).flatten().png().toBuffer()
      : await tile(size, file.includes("macos") ? 100 / 1024 : 0);
  NodeFS.writeFileSync(target, image);
}
