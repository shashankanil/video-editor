/**
 * Puts ffmpeg, ffprobe and the render browser, with their licences, in one folder for the packaged
 * app. docs/editor.md says why ffmpeg is built here. Everything downloaded is pinned by its hash.
 *
 *   node packages/video/scripts/build-media-tools.mjs --output <folder>
 *
 * macOS on Apple Silicon is what ships. Linux x64 works too, to try the script and the build.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";

const FFMPEG = {
  version: "8.1.4",
  // Checked against ffmpeg.org's signature with key FCF986EA15E6E293A5644F10B4322F04D67658D8.
  url: "https://ffmpeg.org/releases/ffmpeg-8.1.4.tar.xz",
  sha256: "8155bdaf6640bfcec206d543a152832d1737a225eb64edf7d9e4f912f0f04bac",
};
const LIBVPX = {
  version: "1.17.0",
  url: "https://github.com/webmproject/libvpx/archive/refs/tags/v1.17.0.tar.gz",
  sha256: "1020f184046187baa2985dbde38e0691f49c44088bca7a1842b0236c6081dc0a",
};
const BROWSER_VERSION = "158.0.8127.107";
const browserUrl = (platform) =>
  `https://storage.googleapis.com/chrome-for-testing-public/${BROWSER_VERSION}/${platform}/chrome-headless-shell-${platform}.zip`;

// Chrome 158 needs macOS 13 as well.
const MACOS_MINIMUM = "13.0";

const TARGETS = {
  "darwin-arm64": {
    browser: {
      url: browserUrl("mac-arm64"),
      sha256: "9ab7c86e4bee7ad5d0d6ae4eb7f23ebf82392cb404ed1e92664095bd152265e7",
    },
    libvpx: ["--target=arm64-darwin22-gcc"],
    ffmpeg: [
      "--arch=arm64",
      "--cc=clang",
      "--enable-videotoolbox",
      "--enable-audiotoolbox",
      "--enable-neon",
    ],
    cflags: `-mmacosx-version-min=${MACOS_MINIMUM}`,
  },
  "linux-x64": {
    browser: {
      url: browserUrl("linux64"),
      sha256: "a471489f6d63a8bf235009d2a74f4465e9adff3c79eb8620602775a284b999af",
    },
    // No assembler needed.
    libvpx: ["--target=generic-gnu"],
    ffmpeg: ["--disable-x86asm"],
    cflags: "",
  },
};

const LIBVPX_FLAGS = [
  "--disable-examples",
  "--disable-tools",
  "--disable-docs",
  "--disable-unit-tests",
  "--disable-vp8-encoder",
  "--disable-vp9-encoder",
  "--enable-vp9-highbitdepth",
  "--enable-pic",
];

// Neither --enable-gpl nor --enable-nonfree: that keeps the result under the LGPL.
const FFMPEG_FLAGS = [
  "--disable-autodetect",
  "--disable-debug",
  "--disable-doc",
  "--disable-ffplay",
  "--disable-network",
  "--disable-shared",
  "--enable-static",
  "--enable-zlib",
  // HyperFrames always reads VP8 and VP9 with this decoder, because it keeps transparency.
  "--enable-libvpx",
];

const { values } = NodeUtil.parseArgs({
  options: { output: { type: "string" }, cache: { type: "string" } },
});
if (values.output === undefined) throw new Error("Say where to put the tools: --output <folder>");

// oxlint-disable-next-line t3code/no-global-process-runtime -- The compiler targets the actual host; this script has no Effect runtime.
const host = `${process.platform}-${process.arch}`;
const target = TARGETS[host];
if (target === undefined)
  throw new Error(`The media tools can only be built on ${Object.keys(TARGETS).join(" or ")}.`);

const script = NodeURL.fileURLToPath(import.meta.url);
const output = NodePath.resolve(values.output);
const cache = NodePath.resolve(
  values.cache ?? NodePath.join(NodePath.dirname(script), "../node_modules/.cache/media-tools"),
);
// The pins and flags are all in this file, so its hash names the result.
const key = `${host}-${NodeCrypto.createHash("sha256").update(NodeFS.readFileSync(script)).digest("hex").slice(0, 16)}`;
const built = NodePath.join(cache, key);

const run = (command, args, options = {}) =>
  NodeChildProcess.execFileSync(command, args, {
    stdio: ["ignore", "inherit", "inherit"],
    ...options,
  });
const read = (command, args) =>
  NodeChildProcess.execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", 2] });

const hash = (file) =>
  NodeCrypto.createHash("sha256").update(NodeFS.readFileSync(file)).digest("hex");

/** Kept between runs, and checked every time. */
function download({ url, sha256 }) {
  const folder = NodePath.join(cache, "downloads", sha256);
  const file = NodePath.join(folder, NodePath.basename(url));
  if (NodeFS.existsSync(file) && hash(file) === sha256) return file;
  NodeFS.mkdirSync(folder, { recursive: true });
  console.log(`Downloading ${url}`);
  run("curl", [
    "--fail",
    "--silent",
    "--show-error",
    "--location",
    "--retry",
    "4",
    "--retry-all-errors",
    // Starts again when the server stops answering.
    "--connect-timeout",
    "20",
    "--speed-limit",
    "1024",
    "--speed-time",
    "20",
    "-o",
    file,
    url,
  ]);
  const actual = hash(file);
  if (actual !== sha256) throw new Error(`${url} has SHA-256 ${actual}, expected ${sha256}.`);
  return file;
}

/** Unpacks an archive that holds a single folder and returns that folder. */
function source(pin, work, name) {
  const folder = NodePath.join(work, name);
  NodeFS.mkdirSync(folder);
  const archive = download(pin);
  if (archive.endsWith(".zip")) run("unzip", ["-q", archive, "-d", folder]);
  else run("tar", ["-xf", archive, "-C", folder]);
  const [root, ...others] = NodeFS.readdirSync(folder);
  if (root === undefined || others.length > 0) throw new Error(`Unexpected layout in ${archive}.`);
  return NodePath.join(folder, root);
}

function build(work) {
  const result = NodePath.join(work, "result");
  const licenses = NodePath.join(result, "licenses");
  NodeFS.mkdirSync(licenses, { recursive: true });
  const jobs = `-j${NodeOS.availableParallelism()}`;
  const env = { ...process.env, MACOSX_DEPLOYMENT_TARGET: MACOS_MINIMUM };

  const browser = source(target.browser, work, "browser");
  // codesign takes a folder named after the program inside it for a bundle, and refuses to sign it.
  NodeFS.cpSync(browser, NodePath.join(result, "render-browser"), { recursive: true });

  const vpx = source(LIBVPX, work, "libvpx");
  const prefix = NodePath.join(work, "prefix");
  run("./configure", [`--prefix=${prefix}`, ...target.libvpx, ...LIBVPX_FLAGS], { cwd: vpx, env });
  run("make", [jobs, "install"], { cwd: vpx, env });
  NodeFS.copyFileSync(NodePath.join(vpx, "LICENSE"), NodePath.join(licenses, "libvpx-LICENSE"));
  NodeFS.copyFileSync(NodePath.join(vpx, "PATENTS"), NodePath.join(licenses, "libvpx-PATENTS"));

  const ffmpeg = source(FFMPEG, work, "ffmpeg");
  const flags = [...target.ffmpeg, ...FFMPEG_FLAGS];
  run(
    "./configure",
    [
      ...flags,
      // Homebrew's libraries must not get in.
      "--pkg-config=false",
      `--extra-cflags=-I${prefix}/include ${target.cflags}`,
      `--extra-ldflags=-L${prefix}/lib ${target.cflags}`,
    ],
    { cwd: ffmpeg, env },
  );
  const config = NodeFS.readFileSync(NodePath.join(ffmpeg, "config.h"), "utf8");
  if (!/#define FFMPEG_LICENSE "LGPL version 2\.1 or later"/.test(config))
    throw new Error("This ffmpeg would not be under the LGPL 2.1.");
  run("make", [jobs, "ffmpeg", "ffprobe"], { cwd: ffmpeg, env });
  for (const tool of ["ffmpeg", "ffprobe"]) {
    NodeFS.copyFileSync(NodePath.join(ffmpeg, tool), NodePath.join(result, tool));
    NodeFS.chmodSync(NodePath.join(result, tool), 0o755);
  }
  for (const file of ["COPYING.LGPLv2.1", "LICENSE.md"])
    NodeFS.copyFileSync(NodePath.join(ffmpeg, file), NodePath.join(licenses, `ffmpeg-${file}`));
  NodeFS.writeFileSync(
    NodePath.join(licenses, "README.txt"),
    `This app runs these programs as separate processes. They are not part of its own code.

FFmpeg ${FFMPEG.version} (ffmpeg, ffprobe), LGPL 2.1 or later: ffmpeg-COPYING.LGPLv2.1
  Unmodified source: ${FFMPEG.url}
  SHA-256: ${FFMPEG.sha256}
  Configured with: ${flags.join(" ")}
  You may replace both files with your own build.

libvpx ${LIBVPX.version} (inside FFmpeg, decoders only), BSD: libvpx-LICENSE, libvpx-PATENTS
  Unmodified source: ${LIBVPX.url}
  SHA-256: ${LIBVPX.sha256}
  Configured with: ${LIBVPX_FLAGS.join(" ")}

chrome-headless-shell ${BROWSER_VERSION}, Google's build of Chromium:
  ../render-browser/LICENSE.headless_shell and ../render-browser/ABOUT
  ${target.browser.url}
  SHA-256: ${target.browser.sha256}
`,
  );
  return result;
}

/** Fails when a tool does not start or needs a library that only the build machine has. */
function check(folder) {
  const version = read(NodePath.join(folder, "ffmpeg"), ["-hide_banner", "-version"]);
  const listed = (kind) => read(NodePath.join(folder, "ffmpeg"), ["-hide_banner", kind]);
  if (/--enable-(gpl|nonfree)/.test(version)) throw new Error("This ffmpeg is not an LGPL build.");
  const needed = [
    ["-decoders", ["h264", "hevc", "prores", "aac", "libvpx-vp9", "libvpx"]],
    [
      "-encoders",
      ["aac", "mjpeg", "png", ...(host === "darwin-arm64" ? ["h264_videotoolbox"] : [])],
    ],
    ["-filters", ["scale", "colorspace", "psnr", "atempo", "amix", "afade", "tpad"]],
  ];
  for (const [kind, names] of needed) {
    const words = new Set(listed(kind).split(/\s+/));
    for (const name of names)
      if (!words.has(name)) throw new Error(`This ffmpeg has no ${name} (${kind}).`);
  }
  if (host !== "darwin-arm64") return;
  for (const tool of ["ffmpeg", "ffprobe", "render-browser/chrome-headless-shell"]) {
    const libraries = read("otool", ["-L", NodePath.join(folder, tool)])
      .split("\n")
      .slice(1)
      .map((line) => line.trim())
      .filter((line) => line !== "" && !/^(\/usr\/lib\/|\/System\/Library\/)/.test(line));
    if (libraries.length > 0) throw new Error(`${tool} needs ${libraries.join(", ")}.`);
  }
}

if (NodeFS.existsSync(built)) console.log(`Using the media tools in ${built}`);
else {
  NodeFS.mkdirSync(cache, { recursive: true });
  const work = NodeFS.mkdtempSync(NodePath.join(cache, "build-"));
  try {
    const result = build(work);
    check(result);
    NodeFS.renameSync(result, built);
  } finally {
    NodeFS.rmSync(work, { recursive: true, force: true });
  }
}
NodeFS.rmSync(output, { recursive: true, force: true });
NodeFS.cpSync(built, output, { recursive: true });
