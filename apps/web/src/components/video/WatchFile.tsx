import { PlayIcon } from "lucide-react";
import { useState } from "react";

import { useAssetUrlState } from "~/assets/assetUrls";

import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { mediaResource, type VideoFolder } from "./Frame";

/** Plays a file of the project by itself: an export, or footage a question is about. */
export function WatchFileButton(props: {
  readonly folder: VideoFolder;
  /** Path inside the project folder. */
  readonly file: string;
  readonly title: string;
  readonly label: string;
  readonly range?: { readonly in: number; readonly out: number };
  readonly className?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        type="button"
        size="compact"
        variant="outline"
        className={props.className}
        onClick={() => setOpen(true)}
      >
        <PlayIcon />
        {props.label}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogPopup className="sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>
              <span dir="ltr">{props.title}</span>
            </DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <Player folder={props.folder} file={props.file} range={props.range} />
          </DialogPanel>
        </DialogPopup>
      </Dialog>
    </>
  );
}

function Player(props: {
  readonly folder: VideoFolder;
  readonly file: string;
  readonly range: { readonly in: number; readonly out: number } | undefined;
}) {
  const { folder, range } = props;
  const url = useAssetUrlState(folder.environmentId, mediaResource(folder.directory, props.file));
  return (
    <div className="grid aspect-video max-h-[70dvh] w-full place-items-center overflow-hidden rounded-lg bg-black">
      {url._tag === "Success" ? (
        <video
          controls
          autoPlay
          playsInline
          className="size-full"
          src={range === undefined ? url.url : `${url.url}#t=${range.in},${range.out}`}
        >
          <track kind="captions" />
        </video>
      ) : null}
    </div>
  );
}
