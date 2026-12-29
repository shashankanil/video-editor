import { expect } from "e2e";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { run } from "./shell.ts";
import { runPromise, test, WEB } from "./t3.ts";

const SECONDS = 6;
const SPOKEN = ["We", "um", "build", "boats."];

const makeClip = Effect.fn(function* (file: string) {
  const env = yield* HostProcess.Environment;
  const picture = `-f lavfi -i color=teal:s=640x360:r=30:d=${SECONDS}`;
  const sound = `-f lavfi -i sine=frequency=440:duration=${SECONDS}`;
  const args = `-v error -y ${picture} ${sound} -c:v libx264 -pix_fmt yuv420p -c:a aac`;
  yield* run(env.HYPERFRAMES_FFMPEG_PATH || "ffmpeg", [...args.split(" "), file]);
});

const decodeProject = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({ media: Schema.Array(Schema.Struct({ id: Schema.String })) }),
  ),
);

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

/** Writes what a speech engine would leave next to an imported clip. */
const transcribe = Effect.fn(function* (film: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { media } = yield* decodeProject(yield* fs.readFileString(path.join(film, "project.json")));
  const mediaId = media[0]!.id;
  const words = SPOKEN.map((text, index) => ({ text, start: index + 0.5, end: index + 1.3 }));
  yield* fs.makeDirectory(path.join(film, "footage"), { recursive: true });
  yield* fs.writeFileString(
    path.join(film, "footage", `${mediaId}.json`),
    yield* encodeJson({ mediaId, words, moments: [] }),
  );
});

test(
  "Footage becomes a cut, then the main cut and a file",
  WEB,
  async ({ t3, app, screen, browser }) => {
    const workspace = await t3.project("boats");
    const clip = `${workspace}-talk.mp4`;
    await runPromise(makeClip(clip));
    await t3.open();

    await screen.getByRole("button", "Add footage").tap({ timeout: 90_000 });
    await screen
      .getByRole("textbox", "Path of the clip on the computer that runs this project")
      .fill(clip);
    await screen.getByRole("button", "Add", { exact: true }).tap();
    await screen.getByRole("button", "Assemble clips").tap();
    await expect(screen.getByText("0:06 · Rough assembly")).toBeVisible({ timeout: 30_000 });
    await app.screenshot("footage");
    await runPromise(transcribe(`${workspace}/film`));

    await browser.locator("[contenteditable=true]").fill("Tighten this");
    await browser.keyboard.press("Enter");
    const tab = (name: string) => screen.getByRole("button", name, { exact: true });
    await tab("Script").tap();
    await screen.getByText("um", { exact: true }).tap();
    // Edits by hand wait until the agent has finished its turn.
    await expect(screen.getByRole("button", "Cut ⌫")).toBeEnabled({ timeout: 60_000 });
    await browser.keyboard.press("Delete");
    await expect(screen.getByText("0:05", { exact: true })).toBeVisible();
    await app.screenshot("cut");

    await tab("Changes").tap();
    await screen.getByRole("button", "Reject Cut “um”").tap();
    await expect(screen.getByText("0 accepted · 1 rejected")).toBeVisible();
    await screen.getByRole("button", "Accept Cut “um”").tap();
    await expect(screen.getByText("1 accepted · 0 rejected")).toBeVisible();

    await screen.getByRole("button", "Bring into Main").tap();
    await expect(screen.getByText("In Main", { exact: true })).toBeVisible();
    await screen.getByRole("button", "Undo", { exact: true }).first().tap();
    await expect(screen.getByRole("button", "Bring into Main")).toBeVisible();

    await screen.getByRole("button", "Export", { exact: true }).tap();
    await screen.getByText("720p").tap();
    await screen.getByRole("dialog").getByRole("button", "Export").tap();
    await screen.getByRole("button", "Play export").waitFor({ timeout: 120_000 });
    await app.screenshot("exported");
  },
);
