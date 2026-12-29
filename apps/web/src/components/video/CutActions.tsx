import { formatLength } from "@t3tools/client-runtime/video";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import {
  ChevronDownIcon,
  Columns2Icon,
  GitBranchIcon,
  MergeIcon,
  Redo2Icon,
  Undo2Icon,
} from "lucide-react";
import { useState } from "react";

import { useEnvironmentQuery } from "~/state/query";
import { videoEnvironment } from "~/state/video";
import { buildThreadRouteParams } from "~/threadRoutes";

import { Button } from "../ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemDetail,
  MenuItemLabel,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { InMain } from "./CompareView";
import { ExportButton } from "./ExportDialog";
import { useBringIntoMain } from "./bringIntoMain";
import { openVideoPanel, useVideoActions, useVideoThread, type VideoThread } from "./videoThread";

const MOST_VERSIONS = 8;

/** The thread's cut in its header: which one it is, its versions, Main and export. */
export function CutActions() {
  const video = useVideoThread();
  if (video === null || video.cut === null) return null;
  return (
    <div className="flex shrink-0 items-center gap-1">
      <CutMenu video={video} />
      <BringIntoMain video={video} />
      <ExportButton video={video} />
    </div>
  );
}

function BringIntoMain({ video }: { readonly video: VideoThread }) {
  const gt = useGT();
  const bring = useBringIntoMain(video);
  const cut = video.cut!;
  if (cut.inMain && cut.canUndo) return <InMain>{gt`In Main`}</InMain>;
  const waiting = cut.question !== null || cut.proposals.length > 0;
  const label = cut.inMain
    ? gt`This cut is the same as Main`
    : cut.timeline.shots.length === 0
      ? gt`This cut has no shots yet`
      : waiting
        ? gt`Answer what is waiting in this thread first`
        : cut.mainChanged
          ? gt`Main has changed since this cut started. Bringing it in replaces that; you can undo it.`
          : gt`Make this cut the main cut`;
  return (
    <SharedTooltipTrigger
      label={label}
      render={
        <Button
          size="compact"
          variant="outline"
          aria-label={gt`Bring into Main`}
          disabled={!video.canEdit || waiting || cut.inMain || cut.timeline.shots.length === 0}
          onClick={() => bring(cut)}
        />
      }
    >
      <MergeIcon />
      <span className="hidden @3xl/thread-header:inline">
        <T>Bring into Main</T>
      </span>
    </SharedTooltipTrigger>
  );
}

function CutMenu({ video }: { readonly video: VideoThread }) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const cut = video.cut!;
  return (
    <Menu open={open} onOpenChange={setOpen}>
      <MenuTrigger
        aria-label={gt`Cut ${{ cut: cut.name }}: versions and other cuts`}
        render={<Button size="compact" variant="ghost" />}
      >
        <GitBranchIcon />
        <span className="hidden max-w-24 truncate @md/thread-header:inline" dir="auto">
          {cut.name}
        </span>
        <ChevronDownIcon />
      </MenuTrigger>
      <MenuPopup align="end" className="w-72">
        <CutMenuItems video={video} />
      </MenuPopup>
    </Menu>
  );
}

function CutMenuItems({ video }: { readonly video: VideoThread }) {
  const gt = useGT();
  const navigate = useNavigate();
  const actions = useVideoActions(video);
  const cut = video.cut!;
  const versions =
    useEnvironmentQuery(
      videoEnvironment.versions({
        environmentId: video.environmentId,
        input: { directory: video.directory, cutId: cut.id },
      }),
    ).data ?? [];
  const others = video.project.cuts.filter(
    ({ id, threadId }) => id !== cut.id && threadId !== null,
  );
  return (
    <>
      <MenuItem disabled={!video.canEdit || !cut.canUndo} onClick={() => void actions.undo(cut.id)}>
        <Undo2Icon />
        <T>Undo last edit</T>
      </MenuItem>
      <MenuItem disabled={!video.canEdit || !cut.canRedo} onClick={() => void actions.redo(cut.id)}>
        <Redo2Icon />
        <T>Redo</T>
      </MenuItem>
      <MenuSeparator />
      <MenuGroup>
        <MenuGroupLabel>
          <T>Versions</T>
        </MenuGroupLabel>
        {versions.slice(0, MOST_VERSIONS).map((version) => (
          <MenuItem
            key={version.id}
            disabled={!video.canEdit || version.id === cut.version}
            onClick={() => void actions.restoreVersion(cut.id, version.id)}
          >
            <MenuItemLabel>
              <span dir="auto">{version.label ?? version.summary}</span>
            </MenuItemLabel>
            <MenuItemDetail>
              {version.id === cut.version ? gt`Now` : formatLength(version.length)}
            </MenuItemDetail>
          </MenuItem>
        ))}
      </MenuGroup>
      <MenuSeparator />
      <MenuGroup>
        <MenuGroupLabel>
          <T>Other cuts</T>
        </MenuGroupLabel>
        {others.map((other) => (
          <MenuItem
            key={other.id}
            onClick={() =>
              void navigate({
                to: "/$environmentId/$threadId",
                params: buildThreadRouteParams(
                  scopeThreadRef(video.environmentId, ThreadId.make(other.threadId!)),
                ),
              })
            }
          >
            <GitBranchIcon />
            <MenuItemLabel>
              <span dir="auto">{other.name}</span>
            </MenuItemLabel>
            <MenuItemDetail>{formatLength(other.length)}</MenuItemDetail>
          </MenuItem>
        ))}
        <MenuItem
          onClick={() => {
            video.session.setState({ compared: { a: video.main.id, b: cut.id } });
            openVideoPanel(video, "compare");
          }}
        >
          <Columns2Icon />
          <T>Compare cuts</T>
        </MenuItem>
      </MenuGroup>
    </>
  );
}
