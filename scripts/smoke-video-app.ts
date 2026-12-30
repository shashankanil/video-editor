// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console, effecttsgo/global-timers, t3code/no-global-process-runtime -- standalone script with no Effect runtime: drives the packaged app on the machine that built it
// Uses a packaged app the way a tester would: imports a clip, cuts a word, exports the film and
// checks the file. Lets the app download its render browser from Google, as a user would. Fails when
// the app needs an ffmpeg that is not inside it, or carries any file of Google Chrome.
//
//   node scripts/smoke-video-app.ts --app "/Applications/Workprint.app" --artifacts-dir out
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";
import * as NodeUtil from "node:util";
import { chromium, type Browser, type Page } from "playwright-core";

const { values } = NodeUtil.parseArgs({
  options: { app: { type: "string" }, "artifacts-dir": { type: "string" } },
});
if (!values.app) throw new Error("Usage: smoke-video-app.ts --app <app> [--artifacts-dir <dir>]");
const artifacts = NodePath.resolve(values["artifacts-dir"] ?? "video-app-check");
NodeFS.mkdirSync(artifacts, { recursive: true });

const mac = process.platform === "darwin";
const app = NodeFS.realpathSync(values.app);
const name = NodePath.basename(app, ".app");
// Elsewhere --app names the executable of an unpacked build.
const executable = mac ? NodePath.join(app, "Contents/MacOS", name) : app;
const resources = mac
  ? NodePath.join(app, "Contents/Resources")
  : NodePath.join(NodePath.dirname(app), "resources");
const tools = NodePath.join(resources, "media-tools");
const tool = (file: string) => NodePath.join(tools, file);

const run = (command: string, args: ReadonlyArray<string>, env: NodeJS.ProcessEnv = process.env) =>
  NodeChildProcess.execFileSync(command, args, { encoding: "utf8", env, timeout: 120_000 });
/** codesign and spctl answer on stderr. */
const ask = (command: string, args: ReadonlyArray<string>) => {
  const { status, stdout, stderr } = NodeChildProcess.spawnSync(command, args, {
    encoding: "utf8",
    timeout: 120_000,
  });
  return { status, text: `${stdout}${stderr}`.trim() };
};

const MACH_O = new Set(["cffaedfe", "cefaedfe", "feedface", "feedfacf", "cafebabe", "cafebabf"]);
function* files(folder: string): Generator<string> {
  for (const entry of NodeFS.readdirSync(folder, { withFileTypes: true })) {
    const file = NodePath.join(folder, entry.name);
    if (entry.isDirectory()) yield* files(file);
    else if (entry.isFile()) yield file;
  }
}
const isMachO = (file: string) => {
  const descriptor = NodeFS.openSync(file, "r");
  try {
    const magic = Buffer.alloc(4);
    NodeFS.readSync(descriptor, magic, 0, 4, 0);
    return MACH_O.has(magic.toString("hex"));
  } finally {
    NodeFS.closeSync(descriptor);
  }
};

function checkSignatures() {
  const whole = ask("codesign", ["--verify", "--deep", "--strict", "--verbose=2", app]);
  console.log(whole.text.split("\n").slice(-3).join("\n"));
  NodeAssert.equal(whole.status, 0, "The app's signature is not valid.");
  const binaries = [...files(app)].filter(isMachO);
  for (const file of binaries) {
    const { status, text } = ask("codesign", ["--verify", "--strict", file]);
    NodeAssert.equal(status, 0, text);
  }
  console.log(`All ${binaries.length} programs and libraries inside the app are signed.`);
  // What Gatekeeper says about a downloaded copy. An unidentified developer is expected: that is
  // the "Open Anyway" route. A broken signature would be "damaged", with no way to open it.
  ask("xattr", ["-w", "com.apple.quarantine", "0081;00000000;Safari;", app]);
  const { text } = ask("spctl", ["--assess", "--type", "execute", "--verbose=4", app]);
  ask("xattr", ["-dr", "com.apple.quarantine", app]);
  console.log(text);
  NodeAssert.doesNotMatch(text, /invalid|modified|sealed|not signed at all|damaged/i);
}

interface AsarFolder {
  readonly files?: Readonly<Record<string, AsarFolder>>;
}
function* asarNames(folder: AsarFolder): Generator<string> {
  for (const [entry, inner] of Object.entries(folder.files ?? {})) {
    yield entry;
    yield* asarNames(inner);
  }
}
/** Google's terms do not let us hand on its build, so nothing of it may be in the package. */
function checkNoChrome() {
  // Puppeteer's own source files carry the browser's name.
  const isChromeName = (file: string) =>
    /headless[-_ ]shell|google[-_ ]?chrome/i.test(file) && !/\.[cm]?[jt]s(\.map)?$/.test(file);
  const root = mac ? app : NodePath.dirname(app);
  const inside = [...files(root)];
  const archive = NodePath.join(resources, "app.asar");
  const descriptor = NodeFS.openSync(archive, "r");
  const size = Buffer.alloc(16);
  NodeFS.readSync(descriptor, size, 0, 16, 0);
  const header = Buffer.alloc(size.readUInt32LE(12));
  NodeFS.readSync(descriptor, header, 0, header.length, 16);
  NodeFS.closeSync(descriptor);
  const packed = [...asarNames(JSON.parse(header.toString("utf8")))];
  NodeAssert.ok(packed.length > 100, "The app's archive could not be read.");
  const found = [
    ...inside.filter(
      (file) =>
        isChromeName(NodePath.relative(root, file)) ||
        (NodePath.basename(file) === "ABOUT" &&
          NodeFS.readFileSync(file, "utf8").startsWith("Google Chrome")),
    ),
    ...packed.filter(isChromeName),
  ];
  NodeAssert.deepEqual(found, [], "Files of Google Chrome are inside the app.");
  console.log(`None of the app's ${inside.length + packed.length} files is from Google Chrome.`);
}

const home = NodeFS.realpathSync(
  NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "video-app-check-")),
);
const base = NodePath.join(home, "data");
const downloaded = NodePath.join(base, "render-browser");
const project = NodePath.join(home, "boats");
const clip = NodePath.join(home, "talk.mp4");
const traps = NodePath.join(home, "traps");
const trapped = NodePath.join(home, "trapped.log");
const SPOKEN = ["We", "um", "build", "boats."];

/** Anything that reaches for the machine's own ffmpeg or browser gets one of these. */
function setTraps() {
  NodeFS.mkdirSync(traps);
  for (const file of ["ffmpeg", "ffprobe", "chrome", "google-chrome", "chromium", "browser"])
    NodeFS.writeFileSync(
      NodePath.join(traps, file),
      `#!/bin/sh\necho "${file} $*" >> "${trapped}"\nexit 1\n`,
      { mode: 0o755 },
    );
  return {
    PATH: `${traps}:${process.env.PATH}`,
    HYPERFRAMES_FFMPEG_PATH: NodePath.join(traps, "ffmpeg"),
    HYPERFRAMES_FFPROBE_PATH: NodePath.join(traps, "ffprobe"),
    HYPERFRAMES_BROWSER_PATH: NodePath.join(traps, "browser"),
  };
}

const environment: NodeJS.ProcessEnv = {
  ...process.env,
  ...setTraps(),
  // Real on macOS: a fake home has no login keychain, and the app waits for it.
  ...(mac ? {} : { HOME: home }),
  XDG_CONFIG_HOME: NodePath.join(home, ".config"),
  XDG_DATA_HOME: NodePath.join(home, ".local/share"),
  T3CODE_HOME: base,
  T3CODE_TELEMETRY_ENABLED: "false",
  T3CODE_DISABLE_AUTO_UPDATE: "true",
};

function prepare() {
  const picture = "-f lavfi -i testsrc2=s=1280x720:r=30:d=6";
  const sound = "-f lavfi -i sine=frequency=440:duration=6";
  const encode = "-c:v h264_videotoolbox -allow_sw 1 -b:v 4M -pix_fmt yuv420p -c:a aac -shortest";
  run(tool("ffmpeg"), [...`-v error -y ${picture} ${sound} ${encode}`.split(" "), clip]);

  NodeFS.mkdirSync(project);
  NodeFS.mkdirSync(NodePath.join(base, "userdata"), { recursive: true });
  const replayAgent = NodePath.join(
    import.meta.dirname,
    "../apps/server/scripts/dev-replay-agent.ts",
  );
  // A recorded agent, so the check needs no account and costs nothing.
  NodeFS.writeFileSync(
    NodePath.join(base, "userdata/settings.json"),
    JSON.stringify({
      providerInstances: {
        devReplay: {
          displayName: "Replay",
          driver: "acpRegistry",
          config: { source: "local", commandPath: process.execPath, commandArgs: [replayAgent] },
        },
      },
    }),
  );
  const cli = NodePath.join(resources, "app.asar/apps/server/dist/bin.mjs");
  run(executable, [cli, "project", "add", project, "--base-dir", base], {
    ...environment,
    ELECTRON_RUN_AS_NODE: "1",
  });
}

/** Every ffmpeg, ffprobe and browser the app starts, by the path of its program. */
function watchTools(root: number) {
  const family = new Set([root]);
  const seen = new Set<string>();
  const look = () =>
    NodeChildProcess.execFile("ps", ["-axo", "pid=,ppid=,command="], (error, stdout) => {
      if (error) return;
      const rows = stdout.split("\n").flatMap((line) => {
        const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
        return match
          ? [{ pid: Number(match[1]), parent: Number(match[2]), command: match[3]! }]
          : [];
      });
      for (let grew = true; grew;) {
        grew = false;
        for (const { pid, parent } of rows)
          if (family.has(parent) && !family.has(pid)) {
            family.add(pid);
            grew = true;
          }
      }
      for (const { pid, command } of rows) {
        if (!family.has(pid)) continue;
        const program =
          /^(.*?\/(?:ffmpeg|ffprobe|chrome-headless-shell|Google Chrome|chrome|chromium))(?: |$)/.exec(
            command,
          )?.[1];
        // The folder of the browser has the browser's name too.
        if (program !== undefined && !command.startsWith(`${program}/`)) seen.add(program);
      }
    });
  const timer = setInterval(look, 200);
  return { seen, stop: () => clearInterval(timer) };
}

const devTools = (child: NodeChildProcess.ChildProcess) =>
  new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("The app did not start.")), 90_000);
    let output = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      process.stderr.write(chunk);
      output += chunk.toString();
      const url = /DevTools listening on (ws:\/\/\S+)/.exec(output)?.[1];
      if (url === undefined) return;
      clearTimeout(timer);
      resolve(url);
    });
    child.once("exit", (code) => reject(new Error(`The app exited with ${code}.`)));
    child.once("error", reject);
  });

/** Writes what a speech engine would leave next to an imported clip. */
function transcribe() {
  const { media } = JSON.parse(NodeFS.readFileSync(NodePath.join(project, "project.json"), "utf8"));
  const mediaId: string = media[0].id;
  const words = SPOKEN.map((text, index) => ({ text, start: index + 0.5, end: index + 1.3 }));
  NodeFS.mkdirSync(NodePath.join(project, "footage"), { recursive: true });
  NodeFS.writeFileSync(
    NodePath.join(project, "footage", `${mediaId}.json`),
    JSON.stringify({ mediaId, words, moments: [] }),
  );
}

let shots = 0;
const shot = (page: Page, label: string) =>
  page.screenshot({ path: NodePath.join(artifacts, `${++shots}-${label}.png`), timeout: 15_000 });

async function makeFilm(page: Page) {
  const button = (label: string) => page.getByRole("button", { name: label, exact: true });
  await button("Add footage").waitFor({ timeout: 60_000 });
  // The button opens macOS's own file dialog, which nothing here can click. Playwright would hand
  // over the contents without the path that the app needs.
  const devtools = await page.context().newCDPSession(page);
  const { result } = await devtools.send("Runtime.evaluate", {
    expression: `document.querySelector('input[type="file"][accept*=".mxf"]')`,
  });
  await devtools.send("DOM.setFileInputFiles", { files: [clip], objectId: result.objectId! });
  await button("Assemble clips").click();
  await page.getByText("0:06 · Rough assembly").waitFor();
  await shot(page, "footage");
  transcribe();

  await page.locator("[contenteditable=true]").fill("Tighten this");
  await page.keyboard.press("Enter");
  await button("Script").click();
  await page.getByText("um", { exact: true }).click();
  // Edits by hand wait until the agent has finished its turn.
  await page.locator("button:enabled", { hasText: /^Cut\s*⌫$/ }).waitFor({ timeout: 90_000 });
  await page.keyboard.press("Delete");
  await page.getByText("0:05", { exact: true }).first().waitFor();
  await shot(page, "cut");
  await button("Preview").click();
  await page.waitForFunction(() =>
    [...document.querySelectorAll("video")].some(({ videoWidth }) => videoWidth > 0),
  );
  await shot(page, "preview");

  await button("Export").click();
  await page.getByText("720p").click();
  await page.getByRole("dialog").getByRole("button", { name: "Export" }).click();
  const question = page.getByRole("dialog", { name: "Exporting needs one download" });
  await question.getByText("from storage.googleapis.com").waitFor();
  await shot(page, "download");
  NodeAssert.ok(!NodeFS.existsSync(downloaded), "The app downloaded before it was allowed to.");
  let started = performance.now();
  await question.getByRole("button", { name: "Download", exact: true }).click();
  await question.getByRole("progressbar").waitFor();
  await question.waitFor({ state: "hidden", timeout: 300_000 });
  console.log(`The download took ${Math.round((performance.now() - started) / 1000)} s.`);
  started = performance.now();
  await button("Play export").waitFor({ timeout: 600_000 });
  console.log(`The export took ${Math.round((performance.now() - started) / 1000)} s.`);
  await shot(page, "exported");
}

function checkExport() {
  const [file, ...others] = [...files(NodePath.join(project, "exports"))].filter((entry) =>
    entry.endsWith(".mp4"),
  );
  if (file === undefined || others.length > 0) throw new Error("Expected exactly one export.");
  NodeFS.copyFileSync(file, NodePath.join(artifacts, "export.mp4"));
  const { format, streams } = JSON.parse(
    run(tool("ffprobe"), ["-v", "error", "-of", "json", "-show_format", "-show_streams", file]),
  );
  const facts = {
    seconds: Number(format.duration),
    streams: streams.map((stream: Record<string, unknown>) =>
      [stream.codec_name, stream.width, stream.height, stream.pix_fmt].filter(Boolean).join(" "),
    ),
  };
  console.log("Exported:", JSON.stringify(facts));
  NodeAssert.deepEqual(facts.streams, ["h264 1280 720 yuv420p", "aac"]);
  NodeAssert.ok(facts.seconds > 4.9 && facts.seconds < 5.5, "The cut word is not gone.");
  // Every frame decodes.
  run(tool("ffmpeg"), ["-v", "error", "-xerror", "-i", file, "-f", "null", "-"]);
}

let child: NodeChildProcess.ChildProcess | undefined;
let browser: Browser | undefined;
let page: Page | undefined;
try {
  checkNoChrome();
  if (mac) checkSignatures();
  prepare();
  child = NodeChildProcess.spawn(
    executable,
    ["--remote-debugging-port=0", ...(mac ? [] : ["--no-sandbox", "--disable-gpu"])],
    { stdio: ["ignore", "inherit", "pipe"], env: environment },
  );
  const watch = watchTools(child.pid!);
  browser = await chromium.connectOverCDP(await devTools(child), { timeout: 60_000 });
  const context = browser.contexts()[0]!;
  page = context.pages()[0] ?? (await context.waitForEvent("page", { timeout: 60_000 }));
  page.setDefaultTimeout(30_000);
  await makeFilm(page);
  watch.stop();
  checkExport();

  const outside = [...watch.seen].filter(
    (program) => !program.startsWith(`${tools}/`) && !program.startsWith(`${downloaded}/`),
  );
  console.log("Tools the app started:", [...watch.seen]);
  NodeAssert.deepEqual(outside, [], "The app used tools from this machine.");
  NodeAssert.ok(watch.seen.has(tool("ffmpeg")), "The app's own ffmpeg was not seen running.");
  NodeAssert.ok(
    [...watch.seen].some((program) => program.startsWith(`${downloaded}/`)),
    "The downloaded browser was not seen running.",
  );
  NodeAssert.ok(!NodeFS.existsSync(trapped), "The app reached for a tool on PATH.");
  console.log(
    "The packaged app imported, cut and exported a film with its own tools and the browser it downloaded.",
  );
} catch (error) {
  process.exitCode = 1;
  console.error(error);
  if (NodeFS.existsSync(trapped)) console.error(NodeFS.readFileSync(trapped, "utf8"));
  console.error(
    "Pages:",
    browser?.contexts().flatMap((context) => context.pages().map((open) => open.url())),
  );
  await page
    ?.screenshot({ path: NodePath.join(artifacts, "failed.png"), timeout: 15_000 })
    .catch((cause) => console.error(cause));
  const logs = NodePath.join(base, "userdata/logs");
  if (NodeFS.existsSync(logs))
    NodeFS.cpSync(logs, NodePath.join(artifacts, "logs"), { recursive: true });
} finally {
  if (child?.pid !== undefined && child.exitCode === null && child.signalCode === null) {
    const exited = new Promise((resolve) => child?.once("exit", resolve));
    child.kill("SIGTERM");
    await Promise.race([exited, NodeTimersPromises.setTimeout(10_000, undefined, { ref: false })]);
    child.kill("SIGKILL");
  }
  await browser?.close().catch(() => {});
  NodeFS.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
}
process.exit();
