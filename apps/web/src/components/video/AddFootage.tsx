import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useAtomRefresh } from "@effect/atom-react";
import { T, useGT } from "gt-react";
import { PlusIcon } from "lucide-react";
import { useId, useRef, useState } from "react";

import { usePrimaryEnvironmentId } from "~/state/environments";
import { useAtomCommand } from "~/state/use-atom-command";
import { videoEnvironment } from "~/state/video";

import { resolveLocalFilePath } from "../chat/folderDrop";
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
import { Input } from "../ui/input";
import { stackedThreadToast, toastManager } from "../ui/toast";

const FPS = { num: 30, den: 1 };
/** Used when the folder the user chose already holds other files. */
const FOLDER = "film";

const nameOf = (path: string) =>
  path
    .replace(/[/\\]+$/, "")
    .split(/[/\\]/)
    .at(-1) ?? path;

/**
 * Copies clips into the video project, and makes the project first when the folder has none.
 * On the desktop the system's file dialog picks them. Elsewhere the files are on another machine,
 * so the user types where they are.
 */
export function AddFootageButton(props: {
  readonly environmentId: EnvironmentId;
  readonly workspaceRoot: string;
  /** Folder of the video project; null when there is none yet. */
  readonly directory: string | null;
}) {
  const { environmentId, workspaceRoot } = props;
  const gt = useGT();
  const pathId = useId();
  const input = useRef<HTMLInputElement>(null);
  const primary = usePrimaryEnvironmentId();
  const create = useAtomCommand(videoEnvironment.create, { reportFailure: false });
  const importMedia = useAtomCommand(videoEnvironment.importMedia, { reportFailure: false });
  const lookAgain = useAtomRefresh(
    videoEnvironment.find({ environmentId, input: { cwd: workspaceRoot } }),
  );
  const [adding, setAdding] = useState(0);
  const [asksPath, setAsksPath] = useState(false);
  const [path, setPath] = useState("");
  const picksFiles =
    window.desktopBridge?.getPathForFile !== undefined && environmentId === primary;

  const fail = (title: string, description?: string) =>
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title,
        ...(description === undefined ? {} : { description }),
      }),
    );

  const projectFolder = async (): Promise<string | null> => {
    if (props.directory !== null) return props.directory;
    const name = nameOf(workspaceRoot);
    const inside = `${workspaceRoot.replace(/[/\\]+$/, "")}/${FOLDER}`;
    for (const directory of [workspaceRoot, inside]) {
      const made = await create({ environmentId, input: { directory, name, fps: FPS } });
      if (made._tag === "Success") {
        lookAgain();
        return directory;
      }
    }
    fail(gt`The video project was not made`, gt`Choose an empty folder for it.`);
    return null;
  };

  const add = async (files: ReadonlyArray<string>) => {
    if (files.length === 0) return;
    setAdding(files.length);
    const directory = await projectFolder();
    for (const source of directory === null ? [] : files) {
      const added = await importMedia({ environmentId, input: { directory: directory!, source } });
      if (added._tag === "Failure") {
        fail(
          gt`${{ file: nameOf(source) }} was not added`,
          gt`It is not a clip this app can read.`,
        );
      }
      setAdding((left) => left - 1);
    }
    setAdding(0);
  };

  return (
    <>
      <Button
        size="compact"
        variant="outline"
        disabled={adding > 0}
        onClick={() => (picksFiles ? input.current?.click() : setAsksPath(true))}
      >
        <PlusIcon />
        {adding > 0 ? gt`Adding footage…` : gt`Add footage`}
      </Button>
      {picksFiles ? (
        <input
          ref={input}
          type="file"
          multiple
          hidden
          accept="video/*,audio/*,image/*,.mov,.mkv,.mxf"
          onChange={(event) => {
            const files = [...(event.currentTarget.files ?? [])];
            event.currentTarget.value = "";
            void add(
              files.flatMap((file) => {
                const local = resolveLocalFilePath(file, window.desktopBridge?.getPathForFile);
                if (local !== null) return [local];
                fail(gt`${{ file: file.name }} was not added`);
                return [];
              }),
            );
          }}
        />
      ) : (
        <Dialog open={asksPath} onOpenChange={setAsksPath}>
          <DialogPopup className="sm:max-w-md">
            <form
              className="contents"
              onSubmit={(event) => {
                event.preventDefault();
                setAsksPath(false);
                setPath("");
                void add([path.trim()].filter(Boolean));
              }}
            >
              <DialogHeader>
                <DialogTitle>
                  <T>Add footage</T>
                </DialogTitle>
              </DialogHeader>
              <DialogPanel>
                <label htmlFor={pathId} className="mb-1.5 block text-sm">
                  <T>Path of the clip on the computer that runs this project</T>
                </label>
                <Input
                  id={pathId}
                  value={path}
                  autoFocus
                  spellCheck={false}
                  dir="ltr"
                  placeholder="/Users/me/Movies/interview.mov"
                  onChange={(event) => setPath(event.currentTarget.value)}
                />
              </DialogPanel>
              <DialogFooter>
                <DialogClose render={<Button variant="outline" />}>
                  <T>Cancel</T>
                </DialogClose>
                <Button type="submit" disabled={path.trim() === ""}>
                  <T>Add</T>
                </Button>
              </DialogFooter>
            </form>
          </DialogPopup>
        </Dialog>
      )}
    </>
  );
}
