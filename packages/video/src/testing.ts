/** Test footage, generated locally. */
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

/** Whether ffmpeg, ffprobe and a render browser are set up on this machine. */
export const mediaTools = HostProcess.Environment.pipe(
  Effect.map((env) => ({
    ffmpeg: Boolean(env.HYPERFRAMES_FFMPEG_PATH && env.HYPERFRAMES_FFPROBE_PATH),
    browser: Boolean(env.HYPERFRAMES_BROWSER_PATH),
  })),
);

export const ffmpeg = Effect.fnUntraced(function* (...args: ReadonlyArray<string>) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const env = yield* HostProcess.Environment;
  const code = yield* spawner.exitCode(
    ChildProcess.make(env.HYPERFRAMES_FFMPEG_PATH!, ["-v", "error", "-y", ...args], {
      env,
      stdin: "ignore",
    }),
  );
  if (code !== 0) return yield* Effect.die(new Error(`ffmpeg exited with ${code}`));
});

/** A solid colour with a steady tone, so a frame or a sound level says which clip it came from. */
export const makeClip = (
  file: string,
  options: {
    readonly color: string;
    readonly seconds: number;
    readonly tone?: number;
    readonly size?: string;
  },
) => {
  const size = options.size ?? "320x180";
  const video = `-f lavfi -i color=${options.color}:s=${size}:r=30:d=${options.seconds}`;
  const audio =
    options.tone === undefined
      ? ""
      : `-f lavfi -i sine=frequency=${options.tone}:duration=${options.seconds} -c:a aac`;
  const words = `${video} ${audio} -c:v libx264 -pix_fmt yuv420p`.split(/\s+/);
  return ffmpeg(...words, file);
};
