import type { Aspect, Resolution } from "@editor/video-contract/project";
import { formatLength } from "@t3tools/client-runtime/video";
import { T, useGT } from "gt-react";
import { DownloadIcon } from "lucide-react";
import { useId, useState } from "react";

import { useEnvironmentQuery } from "~/state/query";
import { videoEnvironment } from "~/state/video";

import { Button } from "../ui/button";
import {
  Dialog,
  DialogClose,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { Frame } from "./Frame";
import { IconAction } from "./PlayerControls";
import { useVideoActions, type VideoThread } from "./videoThread";

export function ExportButton(props: { readonly video: VideoThread; readonly labelled?: boolean }) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const { video } = props;
  const disabled =
    !video.canEdit || ((video.cut ?? video.main).length === 0 && video.main.length === 0);
  return (
    <>
      {props.labelled ? (
        <Button size="sm" disabled={disabled} onClick={() => setOpen(true)}>
          <DownloadIcon />
          {gt({ context: "verb, exports the film" })`Export`}
        </Button>
      ) : (
        <IconAction
          label={gt({ context: "verb, exports the film" })`Export`}
          disabled={disabled}
          onClick={() => setOpen(true)}
        >
          <DownloadIcon />
        </IconAction>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogPopup className="sm:max-w-xl">
          <ExportForm video={video} onDone={() => setOpen(false)} />
        </DialogPopup>
      </Dialog>
    </>
  );
}

function ExportForm({
  video,
  onDone,
}: {
  readonly video: VideoThread;
  readonly onDone: () => void;
}) {
  const gt = useGT();
  const actions = useVideoActions(video);
  const own = video.cut;
  const [cutId, setCutId] = useState(own !== null && own.length > 0 ? own.id : video.main.id);
  const [shape, setShape] = useState<Aspect | null>(null);
  const [resolution, setResolution] = useState<Resolution>(1080);
  const [captions, setCaptions] = useState(true);
  const cut = useEnvironmentQuery(
    videoEnvironment.cut({
      environmentId: video.environmentId,
      input: { directory: video.directory, cutId },
    }),
  ).data;
  const aspect = shape ?? cut?.content.aspect ?? "16:9";
  const long = (resolution * 16) / 9;
  const size = aspect === "16:9" ? `${long} × ${resolution}` : `${resolution} × ${long}`;
  const first = cut?.content.shots[0];
  const start = async () => {
    const job = await actions.startRender({ kind: "export", cutId, aspect, resolution, captions });
    if (job !== null) onDone();
  };
  return (
    <form
      className="contents"
      onSubmit={(event) => {
        event.preventDefault();
        void start();
      }}
    >
      <DialogHeader>
        <DialogTitle>
          <T context="heading, exports the film">Export</T>
        </DialogTitle>
      </DialogHeader>
      <DialogPanel>
        <div className="flex flex-col gap-5 sm:flex-row">
          <div className="grid h-58 w-50 shrink-0 place-items-center self-center rounded-lg bg-black">
            <Frame
              folder={video}
              media={video.project.media.find(({ id }) => id === first?.mediaId)}
              at={first?.in ?? 0}
              {...(first === undefined ? {} : { focusX: first.focusX })}
              className={aspect === "16:9" ? "aspect-video w-full" : "aspect-9/16 h-full"}
            />
          </div>
          <div className="flex min-w-0 flex-1 flex-col gap-2.5">
            <Choice
              label={gt({ context: "a version of the film" })`Cut`}
              value={cutId}
              options={[
                ...(own === null || own.length === 0 ? [] : [[own.id, own.name] as const]),
                [video.main.id, gt`Main`],
              ]}
              onPick={(id) => {
                setCutId(id);
                setShape(null);
              }}
            />
            <Choice
              label={gt`Shape`}
              value={aspect}
              options={[
                ["16:9", "16:9"],
                ["9:16", "9:16"],
              ]}
              onPick={setShape}
            />
            <Choice
              label={gt`Size`}
              value={String(resolution)}
              options={[
                ["2160", "4K"],
                ["1080", "1080p"],
                ["720", "720p"],
              ]}
              onPick={(value) => setResolution(Number(value) as Resolution)}
            />
            <Choice
              label={gt`Captions`}
              value={captions ? "on" : "off"}
              options={[
                ["on", gt`Burned in`],
                ["off", gt`Off`],
              ]}
              onPick={(value) => setCaptions(value === "on")}
            />
            <p className="mt-auto text-muted-foreground text-xs tabular-nums" dir="ltr">
              {["MP4", "H.264", size, formatLength(cut?.length ?? 0)].join(" · ")}
            </p>
          </div>
        </div>
      </DialogPanel>
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>
          <T>Cancel</T>
        </DialogClose>
        <Button type="submit" disabled={cut === null || cut.length === 0}>
          <T context="verb, exports the film">Export</T>
        </Button>
      </DialogFooter>
    </form>
  );
}

function Choice<Value extends string>(props: {
  readonly label: string;
  readonly value: Value;
  readonly options: ReadonlyArray<readonly [Value, string]>;
  readonly onPick: (value: Value) => void;
}) {
  const id = useId();
  return (
    <div className="flex items-center justify-between gap-3">
      <span id={id} className="shrink-0 text-sm">
        {props.label}
      </span>
      <ToggleGroup
        aria-labelledby={id}
        className="min-w-0"
        value={[props.value]}
        onValueChange={([value]) => {
          const picked = props.options.find(([option]) => option === value);
          if (picked !== undefined) props.onPick(picked[0]);
        }}
      >
        {props.options.map(([value, label]) => (
          <ToggleGroupItem key={value} value={value}>
            <span className="max-w-30 truncate" dir="auto">
              {label}
            </span>
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </div>
  );
}
