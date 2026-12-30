import { assemblyOf, formatLength } from "@t3tools/client-runtime/video";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT, Var } from "gt-react";
import { AudioLinesIcon, CheckIcon, GitBranchIcon, PlusIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { useEnvironmentQuery } from "~/state/query";
import { videoEnvironment } from "~/state/video";

import { Button } from "../ui/button";
import { AddFootageButton } from "./AddFootage";
import { FilmStrip } from "./FilmStrip";
import { Frame } from "./Frame";
import { useVideoActions, useVideoSession, useVideoThread, type VideoThread } from "./videoThread";

/** The clips a new thread is about. All of them, until the user leaves some out. */
export function NewThreadFootage() {
  const video = useVideoThread();
  if (video === null || video.project.media.length === 0) return null;
  return <FootageCards video={video} />;
}

function FootageCards({ video }: { readonly video: VideoThread }) {
  const gt = useGT();
  const skipped = useVideoSession(video, (session) => session.skippedMedia);
  const { media } = video.project;
  return (
    <div
      role="group"
      aria-label={gt`Footage for this thread`}
      data-new-thread-footage=""
      className="pointer-events-auto flex snap-x gap-3 overflow-x-auto [scrollbar-width:thin] overscroll-x-contain pb-5"
    >
      {media.map((item) => {
        const on = !skipped.includes(item.id);
        return (
          <button
            key={item.id}
            type="button"
            aria-pressed={on}
            className={cn(
              "flex shrink-0 cursor-pointer snap-start flex-col rounded-xl border bg-card p-1.5 pb-2 text-start outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              // With more than fit, the next one shows that the row goes on.
              media.length === 1
                ? "mx-auto w-60"
                : media.length > 3
                  ? "w-[44%] sm:w-[30%]"
                  : "w-[calc((100%-0.75rem)/2)] sm:w-[calc((100%-1.5rem)/3)]",
              on ? "border-foreground" : "border-border hover:border-muted-foreground",
            )}
            onClick={() =>
              video.session.setState({
                skippedMedia: on
                  ? [...skipped, item.id]
                  : skipped.filter((mediaId) => mediaId !== item.id),
              })
            }
          >
            <span className="relative block w-full">
              {item.kind === "audio" ? (
                <span
                  className={cn(
                    "grid aspect-video place-items-center rounded-lg bg-muted text-muted-foreground",
                    on ? null : "opacity-45",
                  )}
                >
                  <AudioLinesIcon className="size-6" />
                </span>
              ) : (
                <Frame
                  folder={video}
                  media={item}
                  at={item.duration / 3}
                  className={cn("aspect-video rounded-lg", on ? null : "opacity-45")}
                />
              )}
              <span className="absolute end-1.5 top-1.5 grid size-5.5 place-items-center rounded-full border border-white/25 bg-black/75 text-white">
                {on ? <CheckIcon className="size-3.5" /> : <PlusIcon className="size-3.5" />}
              </span>
            </span>
            <b className="mt-2 w-full truncate px-1 font-medium text-sm" dir="ltr">
              {item.name}
            </b>
            <span className="px-1 text-muted-foreground text-xs tabular-nums">
              {item.kind === "image" ? gt`Image` : formatLength(item.duration)}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** Below the message: ways to begin, and what the thread's cut starts from. */
export function NewThreadStart(props: {
  readonly environmentId: EnvironmentId;
  readonly workspaceRoot: string | null;
  readonly canOperate: boolean;
}) {
  const gt = useGT();
  const video = useVideoThread();
  if (props.workspaceRoot === null) return null;
  const suggest = (text: string) =>
    video?.composerRef.current?.insertTextAtEnd(text, { ensureLeadingBoundary: true });
  return (
    <>
      <div
        data-new-thread-start=""
        className="pointer-events-auto flex flex-wrap justify-center gap-2 pt-1"
      >
        {video === null || video.project.media.length === 0 ? null : (
          <>
            <Button
              size="compact"
              variant="outline"
              onClick={() =>
                suggest(
                  gt`Cut this footage into a film of about two minutes. Open on the strongest moment and keep one clear story.`,
                )
              }
            >
              <T>Two-minute film</T>
            </Button>
            <Button
              size="compact"
              variant="outline"
              onClick={() =>
                suggest(
                  gt`Make a vertical version of the main cut for phones. Keep faces in frame and leave the edit as it is.`,
                )
              }
            >
              <T>Same film, vertical</T>
            </Button>
          </>
        )}
        {props.canOperate ? (
          <AddFootageButton
            environmentId={props.environmentId}
            workspaceRoot={props.workspaceRoot}
            directory={video?.directory ?? null}
          />
        ) : null}
      </div>
      {video === null || video.project.media.length === 0 ? null : <MainCut video={video} />}
    </>
  );
}

function MainCut({ video }: { readonly video: VideoThread }) {
  const gt = useGT();
  const actions = useVideoActions(video);
  const { environmentId, directory, main, project } = video;
  const input = { directory, cutId: main.id };
  const cut = useEnvironmentQuery(videoEnvironment.cut({ environmentId, input })).data;
  const versions = useEnvironmentQuery(videoEnvironment.versions({ environmentId, input })).data;
  const latest = versions?.[0];
  const assembly = assemblyOf(project.media);
  if (cut === null) return null;
  return (
    <section
      aria-label={gt`Main cut`}
      className="pointer-events-auto mt-2 border-border border-t pt-3.5"
    >
      <div className="mb-2 flex items-center justify-between gap-3 text-xs">
        <b className="shrink-0 font-semibold">
          <T>Main cut</T>
        </b>
        {cut.timeline.shots.length > 0 ? (
          <span className="truncate text-muted-foreground tabular-nums" dir="auto">
            {formatLength(main.length)}
            {latest === undefined ? null : ` · ${latest.label ?? latest.summary}`}
          </span>
        ) : (
          <span className="text-muted-foreground">
            <T>Empty</T>
          </span>
        )}
      </div>
      {cut.timeline.shots.length > 0 ? (
        <FilmStrip folder={video} project={project} cut={cut} className="h-11 rounded-lg" />
      ) : (
        <div className="flex h-11 items-center justify-between gap-3 rounded-lg border border-border border-dashed px-3 text-muted-foreground text-xs">
          <T>Threads start from the main cut. You can lay all clips end to end first.</T>
          <Button
            size="xs"
            variant="outline"
            disabled={!video.canEdit || assembly.length === 0}
            onClick={() => void actions.edit(main.id, gt`Rough assembly`, assembly)}
          >
            <T>Assemble clips</T>
          </Button>
        </div>
      )}
    </section>
  );
}

/** In the strip under the message: which cut the thread edits. */
export function ThreadCutLabel() {
  const video = useVideoThread();
  if (video === null) return null;
  const { cut } = video;
  return (
    <span className="flex min-w-0 items-center gap-1.5 px-1 text-muted-foreground text-xs">
      <GitBranchIcon aria-hidden className="size-3.5 shrink-0" />
      <span className="truncate">
        {cut === null ? (
          <T>New alternate cut from Main</T>
        ) : (
          <T>
            <Var>{cut.name}</Var>, alternate cut of Main
          </T>
        )}
      </span>
    </span>
  );
}
