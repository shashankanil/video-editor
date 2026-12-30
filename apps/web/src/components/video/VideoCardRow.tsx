import type { RenderJob, VersionView } from "@editor/video-contract/views";
import {
  formatDelta,
  formatLength,
  formatPosition,
  shotName,
  type VideoCard,
} from "@t3tools/client-runtime/video";
import { part, plural, T, useGT } from "gt-react";
import {
  CheckIcon,
  CircleCheckIcon,
  Columns2Icon,
  DiffIcon,
  FilmIcon,
  MergeIcon,
  PlayIcon,
  RotateCcwIcon,
  XIcon,
} from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";
import { useEnvironmentQuery } from "~/state/query";
import { videoEnvironment } from "~/state/video";

import { Button } from "../ui/button";
import { FilmStrip } from "./FilmStrip";
import { Frame } from "./Frame";
import { megabytes, ProgressBar } from "./RendererDialog";
import { WatchFileButton } from "./WatchFile";
import { seek } from "./videoSession";
import { openVideoPanel, useVideoActions, useVideoThread, type VideoThread } from "./videoThread";

/** A cut, a proposal, an export or a step of Main, shown where it happened in the thread. */
export function VideoCardRow({ card }: { readonly card: VideoCard }) {
  const video = useVideoThread();
  if (video === null || video.cut === null) return null;
  if (card.type === "proposal") return <ProposalCard video={video} id={card.ref} />;
  if (card.type === "render") return <RenderCard video={video} id={card.ref} />;
  if (card.type === "main") return <MainStep video={video} version={Number(card.ref)} />;
  return card.live ? (
    <CutCard video={video} version={Number(card.ref)} />
  ) : (
    <OlderCut video={video} version={Number(card.ref)} />
  );
}

function Card(props: {
  readonly label: string;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  return (
    <section
      aria-label={props.label}
      className={cn("rounded-xl border bg-card p-2.5 text-card-foreground", props.className)}
    >
      {props.children}
    </section>
  );
}

function CardHeader(props: { readonly title: string; readonly children?: ReactNode }) {
  return (
    <div className="mb-2 flex min-w-0 items-baseline justify-between gap-3">
      <b className="min-w-0 truncate font-semibold text-sm" dir="auto">
        {props.title}
      </b>
      <span className="shrink-0 text-muted-foreground text-xs tabular-nums">{props.children}</span>
    </div>
  );
}

const useVersions = (video: VideoThread, cutId: string): ReadonlyArray<VersionView> =>
  useEnvironmentQuery(
    videoEnvironment.versions({
      environmentId: video.environmentId,
      input: { directory: video.directory, cutId },
    }),
  ).data ?? [];

const playFrom = (video: VideoThread, time: number) => {
  openVideoPanel(video, "preview");
  seek(video.playback, time);
  video.playback.setState({ playing: true });
};

/** The cut as it is now. The length here follows every edit; the messages above stay as written. */
function CutCard({ video, version }: { readonly video: VideoThread; readonly version: number }) {
  const gt = useGT();
  const cut = video.cut!;
  const made = useVersions(video, cut.id).find(({ id }) => id === version);
  const against = "footage";
  const changes =
    useEnvironmentQuery(
      videoEnvironment.comparison({
        environmentId: video.environmentId,
        input: { directory: video.directory, cutId: cut.id, against },
      }),
    ).data?.items.length ?? 0;
  const title = made?.label ?? made?.summary ?? cut.name;
  const shots = cut.timeline.shots.length;
  const edited =
    made !== undefined && Math.abs(made.length - cut.timeline.length) >= 0.5 ? made.length : null;
  return (
    <>
      <Card label={title}>
        <CardHeader title={title}>
          {gt`${plural(
            { count: shots },
            {
              one: part`${{ length: formatLength(cut.timeline.length) }} · ${{ count: shots }} shot`,
              other: part`${{ length: formatLength(cut.timeline.length) }} · ${{ count: shots }} shots`,
            },
          )}`}
          {cut.content.aspect === "9:16" ? " · 9:16" : ""}
        </CardHeader>
        {shots === 0 ? null : (
          <button
            type="button"
            aria-label={gt`Play ${{ cut: title }}`}
            className="group relative block w-full cursor-pointer overflow-hidden rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            onClick={() => playFrom(video, 0)}
          >
            <FilmStrip folder={video} project={video.project} cut={cut} className="h-13" />
            <span className="absolute start-2 top-1/2 grid size-7 -translate-y-1/2 place-items-center rounded-full bg-black/75 text-white">
              <PlayIcon className="size-3.5 fill-current" />
            </span>
          </button>
        )}
        {edited === null ? null : (
          <p className="mt-2 text-muted-foreground text-xs tabular-nums">
            {gt`${{ before: formatLength(edited) }} when ${{ agent: video.agentName }} finished, ${{ now: formatLength(cut.timeline.length) }} after later edits.`}
          </p>
        )}
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <Button
            size="compact"
            variant="outline"
            disabled={shots === 0}
            onClick={() => playFrom(video, 0)}
          >
            <PlayIcon />
            <T>Play</T>
          </Button>
          {changes === 0 ? null : (
            <Button
              size="compact"
              variant="outline"
              onClick={() => {
                video.session.setState({ against });
                openVideoPanel(video, "changes");
              }}
            >
              <DiffIcon />
              {gt`${plural(
                { count: changes },
                {
                  one: part`Review ${{ count: changes }} change`,
                  other: part`Review ${{ count: changes }} changes`,
                },
              )}`}
            </Button>
          )}
          {video.main.length === 0 || cut.inMain ? null : (
            <Button
              size="compact"
              variant="outline"
              onClick={() => {
                video.session.setState({ compared: { a: video.main.id, b: cut.id } });
                openVideoPanel(video, "compare");
              }}
            >
              <Columns2Icon />
              <T>Compare with Main</T>
            </Button>
          )}
        </div>
      </Card>
      <Takes video={video} />
    </>
  );
}

function OlderCut({ video, version }: { readonly video: VideoThread; readonly version: number }) {
  const gt = useGT();
  const actions = useVideoActions(video);
  const cut = video.cut!;
  const made = useVersions(video, cut.id).find(({ id }) => id === version);
  if (made === undefined) return null;
  const title = made.label ?? made.summary;
  return (
    <section
      aria-label={title}
      className="flex items-center gap-2.5 rounded-xl border px-2.5 py-1.5 text-sm"
    >
      <FilmIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate text-muted-foreground" dir="auto">
        {title}
      </span>
      <span className="text-muted-foreground text-xs tabular-nums">
        {gt`${{ length: formatLength(made.length) }} then`}
      </span>
      <Button
        size="xs"
        variant="ghost"
        disabled={!video.canEdit || cut.version === version}
        onClick={() => void actions.restoreVersion(cut.id, version)}
      >
        <T>Restore</T>
      </Button>
    </section>
  );
}

/** Shots that were filmed more than once, with the take in use marked. */
function Takes({ video }: { readonly video: VideoThread }) {
  const gt = useGT();
  const actions = useVideoActions(video);
  const cut = video.cut!;
  const shots = cut.content.shots.filter(({ takes }) => takes.length > 1);
  if (shots.length === 0) return null;
  return shots.map((shot) => {
    const media = video.project.media.find(({ id }) => id === shot.mediaId);
    const name = shotName(shot, media?.name ?? "");
    const locked = cut.locks.some(({ shotId }) => shotId === shot.id);
    return (
      <Card key={shot.id} label={gt`Takes: ${{ shot: name }}`} className="mt-2">
        <CardHeader title={gt`Takes: ${{ shot: name }}`}>{locked ? gt`Locked` : null}</CardHeader>
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
          {shot.takes.map((take, index) => {
            const inUse = take.id === shot.takeId;
            return (
              <figure key={take.id} className="min-w-0">
                <Frame
                  folder={video}
                  media={video.project.media.find(({ id }) => id === take.mediaId)}
                  at={(take.in + take.out) / 2}
                  className={cn(
                    "aspect-video rounded-md",
                    inUse && "outline-2 outline-foreground -outline-offset-2",
                  )}
                />
                <figcaption className="mt-1.5 flex items-center justify-between gap-2 text-xs">
                  <span className="tabular-nums">
                    <b className="font-medium">{gt`Take ${{ number: index + 1 }}`}</b>{" "}
                    <span className="text-muted-foreground">
                      {formatPosition(take.out - take.in)}
                    </span>
                  </span>
                  {inUse ? (
                    <span className="flex items-center gap-1 text-muted-foreground">
                      <CheckIcon aria-hidden className="size-3.5" />
                      <T>In this cut</T>
                    </span>
                  ) : (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={!video.canEdit || locked}
                      onClick={() =>
                        void actions.edit(cut.id, gt`Use take ${{ number: index + 1 }}`, [
                          { type: "use-take", shotId: shot.id, takeId: take.id },
                        ])
                      }
                    >
                      <T>Use take</T>
                    </Button>
                  )}
                </figcaption>
              </figure>
            );
          })}
        </div>
      </Card>
    );
  });
}

function ProposalCard({ video, id }: { readonly video: VideoThread; readonly id: string }) {
  const gt = useGT();
  const actions = useVideoActions(video);
  const cut = video.cut!;
  const versions = useVersions(video, cut.id);
  const proposal = useEnvironmentQuery(
    videoEnvironment.proposals({
      environmentId: video.environmentId,
      input: { directory: video.directory, cutId: cut.id },
    }),
  ).data?.find((entry) => entry.id === id);
  if (proposal === undefined) return null;
  const waiting = proposal.status === "pending";
  const length = cut.proposals.find((entry) => entry.id === id)?.length ?? null;
  const undone =
    proposal.status === "accepted" &&
    proposal.version !== undefined &&
    versions.length > 0 &&
    !versions.some((entry) => entry.id === proposal.version);
  return (
    <Card
      label={proposal.summary}
      className={cn(waiting && "border-proposal/55 bg-proposal/8 dark:bg-proposal/10")}
    >
      <div className="mb-1 flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="whitespace-nowrap rounded-sm border border-proposal/45 px-1.5 font-semibold text-2xs text-proposal-foreground">
          {gt`${{ agent: video.agentName }} proposes`}
        </span>
        <b className="min-w-0 flex-1 font-semibold text-sm" dir="auto">
          {proposal.summary}
        </b>
        {waiting && length !== null ? (
          <span className="text-muted-foreground text-xs tabular-nums">
            {formatDelta(length - cut.timeline.length) || gt`Same length`}
          </span>
        ) : null}
      </div>
      {proposal.reason === "" ? null : (
        <p className="text-muted-foreground text-sm" dir="auto">
          {proposal.reason}
        </p>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        {waiting ? (
          length === null ? (
            <>
              <span className="flex-1 text-muted-foreground text-xs">
                <T>The cut has changed since, so this no longer fits.</T>
              </span>
              <Button
                size="compact"
                variant="outline"
                disabled={!video.canEdit}
                onClick={() => void actions.decideProposal(id, false)}
              >
                <T>Dismiss</T>
              </Button>
            </>
          ) : (
            <>
              <Button
                size="compact"
                disabled={!video.canEdit}
                onClick={() => void actions.decideProposal(id, true)}
              >
                <T>Accept</T>
              </Button>
              <Button
                size="compact"
                variant="outline"
                disabled={!video.canEdit}
                onClick={() => void actions.decideProposal(id, false)}
              >
                <T>Reject</T>
              </Button>
              <Button
                size="compact"
                variant="ghost"
                onClick={() => {
                  video.session.setState({ proposalId: id, showsProposals: true });
                  playFrom(video, startOf(video, proposal.changes));
                }}
              >
                <PlayIcon />
                <T>Play change</T>
              </Button>
            </>
          )
        ) : (
          <>
            <span className="flex items-center gap-1.5 font-medium text-muted-foreground text-xs">
              {undone ? (
                <>
                  <RotateCcwIcon aria-hidden className="size-3.5" />
                  <T>Undone</T>
                </>
              ) : proposal.status === "accepted" ? (
                <>
                  <CheckIcon aria-hidden className="size-3.5" />
                  <T>Accepted</T>
                </>
              ) : (
                <>
                  <XIcon aria-hidden className="size-3.5" />
                  <T>Rejected</T>
                </>
              )}
            </span>
            {proposal.status === "accepted" && proposal.version === cut.version ? (
              <Button
                size="xs"
                variant="ghost"
                disabled={!video.canEdit}
                onClick={() => void actions.undo(cut.id)}
              >
                <T>Undo</T>
              </Button>
            ) : null}
          </>
        )}
      </div>
    </Card>
  );
}

/** A little before the first shot a proposal touches. */
function startOf(video: VideoThread, changes: ReadonlyArray<object>): number {
  const touched = new Set(
    changes.flatMap((change) =>
      "shotId" in change && typeof change.shotId === "string" ? [change.shotId] : [],
    ),
  );
  const first = video.cut!.timeline.shots.find((shot) => touched.has(shot.id));
  return Math.max(0, (first?.start ?? 0) - 1);
}

const fileName = (path: string) => path.split(/[/\\]/).at(-1) ?? path;

function RenderCard({ video, id }: { readonly video: VideoThread; readonly id: string }) {
  const gt = useGT();
  const actions = useVideoActions(video);
  const job = video.project.jobs.find((entry) => entry.id === id);
  if (job === undefined) return null;
  const cutId = job.request.cutId;
  const name = video.project.cuts.find((cut) => cut.id === cutId)?.name ?? "";
  const running = job.status === "waiting" || job.status === "running";
  const percent = Math.floor(job.percent);
  const needsDownload = job.status === "waiting" && video.project.renderer.status !== "ready";
  const title = {
    waiting: gt`Export of ${{ cut: name }} is waiting`,
    running: gt`Exporting ${{ cut: name }}`,
    done: gt`Exported ${{ cut: name }}`,
    failed: gt`Export of ${{ cut: name }} failed`,
    cancelled: gt`Export of ${{ cut: name }} cancelled`,
  }[job.status];
  return (
    <Card label={title}>
      <div className="mb-2 flex items-center gap-2">
        {job.status === "done" ? (
          <CircleCheckIcon aria-hidden className="size-4 text-success-foreground" />
        ) : (
          <FilmIcon aria-hidden className="size-4 text-muted-foreground" />
        )}
        <b className="min-w-0 flex-1 truncate font-semibold text-sm" dir="auto">
          {title}
        </b>
        <span className="text-muted-foreground text-xs tabular-nums">
          {running ? `${percent}%` : job.bytes === undefined ? null : megabytes(job.bytes)}
        </span>
      </div>
      {running ? (
        <div className="mb-2">
          <ProgressBar label={gt`Export progress`} percent={percent} />
        </div>
      ) : null}
      <p className="text-muted-foreground text-xs tabular-nums" dir="auto">
        {needsDownload
          ? gt`Exporting needs one download. The export starts by itself afterwards.`
          : (job.error ?? specOf(job))}
      </p>
      {running ? (
        <div className="mt-2 flex flex-wrap gap-2">
          {needsDownload && video.canOperate ? (
            <Button
              size="compact"
              onClick={() => video.session.setState({ rendererHiddenFor: [] })}
            >
              <T>Show download</T>
            </Button>
          ) : null}
          <Button size="compact" variant="outline" onClick={() => void actions.cancelRender(id)}>
            <T>Cancel export</T>
          </Button>
        </div>
      ) : job.status === "done" && job.file !== undefined ? (
        <WatchFileButton
          folder={video}
          file={job.file.slice(video.directory.length).replace(/^[/\\]+/, "")}
          title={fileName(job.file)}
          label={gt`Play export`}
          className="mt-2"
        />
      ) : null}
    </Card>
  );
}

const specOf = (job: RenderJob) =>
  [
    ...(job.file === undefined ? [] : [fileName(job.file)]),
    "MP4",
    "H.264",
    `${job.width} × ${job.height}`,
    formatLength(job.length),
  ].join(" · ");

function MainStep({ video, version }: { readonly video: VideoThread; readonly version: number }) {
  const gt = useGT();
  const actions = useVideoActions(video);
  return (
    <div className="flex items-center gap-2 text-muted-foreground text-xs before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border">
      <MergeIcon aria-hidden className="size-3.5" />
      <span dir="auto">{gt`${{ cut: video.cut!.name }} brought into Main`}</span>
      {video.main.version === version ? (
        <Button
          size="xs"
          variant="ghost"
          disabled={!video.canEdit}
          onClick={() => void actions.undo(video.main.id)}
        >
          <T>Undo</T>
        </Button>
      ) : null}
    </div>
  );
}
