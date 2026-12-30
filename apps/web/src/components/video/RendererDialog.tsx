import { T, useGT } from "gt-react";
import { useState } from "react";

import { useAtomCommand } from "~/state/use-atom-command";
import { videoEnvironment } from "~/state/video";

import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { useVideoActions, useVideoSession, useVideoThread, type VideoThread } from "./videoThread";

export const megabytes = (bytes: number) =>
  `${(bytes / 1_000_000).toFixed(bytes < 10_000_000 ? 1 : 0)} MB`;

export function ProgressBar(props: { readonly label: string; readonly percent: number }) {
  return (
    <div
      role="progressbar"
      aria-label={props.label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={props.percent}
      className="h-1.5 overflow-hidden rounded-full bg-muted"
    >
      <span className="block h-full bg-info" style={{ width: `${props.percent}%` }} />
    </div>
  );
}

const jobsWaiting = ({ project }: VideoThread) =>
  project.renderer.status === "ready"
    ? []
    : project.jobs.filter(({ status }) => status === "waiting").map(({ id }) => id);

/** Asks before the app downloads what exporting needs. Opens for an agent's export too. */
export function RendererDialog() {
  const video = useVideoThread();
  return video === null ? null : <Question video={video} />;
}

function Question({ video }: { readonly video: VideoThread }) {
  const gt = useGT();
  const actions = useVideoActions(video);
  const install = useAtomCommand(videoEnvironment.installRenderer);
  const cancelInstall = useAtomCommand(videoEnvironment.cancelRendererInstall);
  const [sending, setSending] = useState(false);
  const hiddenFor = useVideoSession(video, (session) => session.rendererHiddenFor);
  const waiting = jobsWaiting(video);
  const { renderer } = video.project;
  const open = video.canOperate && waiting.some((id) => !hiddenFor.includes(id));
  const hide = () => video.session.setState({ rendererHiddenFor: waiting });
  const send = async (command: typeof install) => {
    setSending(true);
    await command({ environmentId: video.environmentId, input: {} });
    setSending(false);
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) hide();
      }}
    >
      <DialogPopup className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            <T>Exporting needs one download</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              The app draws each frame of the film with Chrome Headless Shell, a program made by
              Google. It is downloaded once. Editing and preview work without it.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {renderer.status === "missing" ? (
            <div className="flex flex-col gap-2 text-sm">
              {renderer.error === undefined ? null : (
                <p role="alert" className="text-destructive-foreground" dir="auto">
                  {renderer.error}
                </p>
              )}
              <p className="tabular-nums">
                {gt`${{ size: megabytes(renderer.bytes) }} from ${{ host: renderer.from }}`}
              </p>
              <a
                href="https://www.google.com/chrome/terms/"
                target="_blank"
                rel="noopener noreferrer"
                className="self-start text-muted-foreground underline underline-offset-2 hover:text-foreground"
              >
                <T>Google's terms</T>
              </a>
            </div>
          ) : renderer.status === "downloading" ? (
            <div className="flex flex-col gap-2 text-sm">
              <ProgressBar
                label={gt`Download progress`}
                percent={Math.floor((100 * renderer.received) / renderer.bytes)}
              />
              <p className="text-muted-foreground tabular-nums">
                {gt`${{ received: megabytes(renderer.received) }} of ${{ size: megabytes(renderer.bytes) }}`}
              </p>
            </div>
          ) : (
            <p className="text-sm">
              <T>Checked. Unpacking…</T>
            </p>
          )}
        </DialogPanel>
        <DialogFooter>
          {renderer.status === "missing" ? (
            <>
              <Button
                variant="outline"
                onClick={() => {
                  for (const id of waiting) void actions.cancelRender(id);
                }}
              >
                <T>Cancel export</T>
              </Button>
              <Button disabled={sending} onClick={() => void send(install)}>
                {renderer.error === undefined ? <T context="verb">Download</T> : <T>Try again</T>}
              </Button>
            </>
          ) : (
            <>
              <Button variant="outline" disabled={sending} onClick={() => void send(cancelInstall)}>
                <T>Cancel download</T>
              </Button>
              <Button onClick={hide}>
                <T>Continue in background</T>
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
