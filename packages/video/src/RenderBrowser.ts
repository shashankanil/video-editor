/** The browser that draws the film's frames. It is not part of the app: the user allows its download. */
import type { VideoEditorError } from "@editor/video-contract/rpc";
import type { Renderer } from "@editor/video-contract/views";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

export interface InstallProgress {
  readonly received: number;
  readonly unpacking: boolean;
}

/** Where the browser comes from. */
export interface RenderBrowserSource {
  /** Size of the download, and the host it comes from. */
  readonly bytes: number;
  readonly from: string;
  readonly installed: Effect.Effect<Option.Option<string>>;
  /** Leaves nothing behind when it fails or is interrupted. */
  readonly install: (
    onProgress: (progress: InstallProgress) => Effect.Effect<void>,
  ) => Effect.Effect<void, VideoEditorError>;
}

export class RenderBrowser extends Context.Service<
  RenderBrowser,
  {
    readonly state: Effect.Effect<Renderer>;
    /** The state now, then every change. */
    readonly changes: Stream.Stream<Renderer>;
    /** Waits until the browser is there, however long the user takes to allow it. */
    readonly executable: Effect.Effect<string>;
    /** Returns at once. Only for the user: callers must not offer it to agents. */
    readonly install: Effect.Effect<void>;
    readonly cancelInstall: Effect.Effect<void>;
  }
>()("@editor/video/RenderBrowser") {}

export const make = Effect.fn("RenderBrowser.make")(function* (source: RenderBrowserSource) {
  const scope = yield* Effect.scope;
  const missing = (error?: string): Renderer => ({
    status: "missing",
    bytes: source.bytes,
    from: source.from,
    ...(error === undefined ? {} : { error }),
  });
  const ref = yield* SubscriptionRef.make<Renderer>(missing());
  let installing: Fiber.Fiber<void> | undefined;

  /** Looks at the disk, where the browser can appear or vanish while the app runs. */
  const found = Effect.gen(function* () {
    const installed = yield* source.installed;
    const { status } = yield* SubscriptionRef.get(ref);
    if (Option.isSome(installed)) {
      if (status !== "ready") yield* SubscriptionRef.set(ref, { status: "ready" });
    } else if (status === "ready") yield* SubscriptionRef.set(ref, missing());
    return installed;
  });

  const executable: Effect.Effect<string> = Effect.gen(function* () {
    for (;;) {
      const installed = yield* found;
      if (Option.isSome(installed)) return installed.value;
      yield* SubscriptionRef.changes(ref).pipe(
        Stream.filter(({ status }) => status === "ready"),
        Stream.runHead,
      );
    }
  }).pipe(Effect.withSpan("RenderBrowser.executable"));

  const download = Effect.gen(function* () {
    let shown = 0;
    yield* source.install(({ received, unpacking }) => {
      const next: Renderer = unpacking
        ? { status: "unpacking" }
        : { status: "downloading", bytes: source.bytes, received };
      // Whole percents are enough for a progress bar.
      const percent = unpacking ? 101 : Math.floor((100 * received) / source.bytes);
      if (percent === shown) return Effect.void;
      shown = percent;
      return SubscriptionRef.set(ref, next);
    });
    yield* SubscriptionRef.set(ref, { status: "ready" });
  }).pipe(
    Effect.catch((error) => SubscriptionRef.set(ref, missing(error.message))),
    Effect.onInterrupt(() => SubscriptionRef.set(ref, missing())),
    Effect.ensuring(
      Effect.sync(() => {
        installing = undefined;
      }),
    ),
  );

  const install = Effect.gen(function* () {
    if (installing !== undefined || Option.isSome(yield* found)) return;
    yield* SubscriptionRef.set(ref, { status: "downloading", bytes: source.bytes, received: 0 });
    installing = yield* download.pipe(Effect.interruptible, Effect.forkIn(scope));
  }).pipe(Effect.uninterruptible, Effect.withSpan("RenderBrowser.install"));

  return RenderBrowser.of({
    state: Effect.andThen(found, SubscriptionRef.get(ref)),
    changes: SubscriptionRef.changes(ref),
    executable,
    install,
    cancelInstall: Effect.suspend(() =>
      installing === undefined ? Effect.void : Fiber.interrupt(installing),
    ).pipe(Effect.withSpan("RenderBrowser.cancelInstall")),
  });
});
