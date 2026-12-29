/** Turns a cut into the HTML composition HyperFrames plays and renders. */
import type {
  Aspect,
  CutContent,
  Footage,
  Project,
  Resolution,
} from "@editor/video-contract/project";

import * as Edit from "./edit.ts";

/** `resolution` is the short side; both shapes are 16 by 9. */
export const frameSize = (aspect: Aspect, resolution: Resolution) => {
  const long = (resolution * 16) / 9;
  return aspect === "16:9"
    ? { width: long, height: resolution }
    : { width: resolution, height: long };
};

const escape = (text: string) =>
  text.replace(
    /[&<>"']/g,
    (character) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!,
  );

const attributes = (values: Readonly<Record<string, string | number | true | undefined>>) =>
  Object.entries(values)
    .filter(([, value]) => value !== undefined)
    .map(([name, value]) =>
      value === true
        ? name
        : `${name}="${escape(typeof value === "number" ? String(Number(value.toFixed(6))) : value!)}"`,
    )
    .join(" ");

// System fonts keep rendering offline: HyperFrames downloads web fonts it is asked for.
const styles = (width: number, upright: boolean, captionSize: number) => `
html, body { margin: 0; background: #000; }
#cut { position: relative; overflow: hidden; background: #000; font-family: system-ui, sans-serif; color: #fff; }
.shot { position: absolute; inset: 0; width: 100%; height: 100%; }
.text { position: absolute; left: 6%; right: 6%; white-space: pre-line; overflow-wrap: anywhere; text-shadow: 0 0.06em 0.25em rgb(0 0 0 / 0.8); }
.caption { text-align: center; font-size: ${width * (upright ? 0.066 : 0.037) * captionSize}px; line-height: 1.3; font-weight: 600; }
.caption.bottom { bottom: 7%; }
.caption.top { top: 7%; }
.title { font-size: ${width * (upright ? 0.1 : 0.065)}px; line-height: 1.1; font-weight: 700; }
.title small { display: block; margin-top: 0.4em; font-size: 0.5em; font-weight: 400; }
.title.center { top: 0; bottom: 0; display: flex; flex-direction: column; justify-content: center; text-align: center; }
.title.lower-third { bottom: 20%; font-size: ${width * (upright ? 0.055 : 0.032)}px; }
`;

/** Media paths stay relative, so the page must be served from the project folder. */
export const compositionHtml = (
  project: Pick<Project, "name" | "fps" | "media">,
  cut: CutContent,
  footage: ReadonlyArray<Footage>,
  resolution: Resolution,
): string => {
  const { width, height } = frameSize(cut.aspect, resolution);
  const timeline = Edit.layout(project.fps, cut, footage);
  const media = new Map(project.media.map((item) => [item.id, item]));
  const byId = <T extends { readonly id: string }>(items: ReadonlyArray<T>) =>
    new Map(items.map((item) => [item.id, item]));
  const timing = (placement: { readonly start: number; readonly length: number }) => ({
    "data-start": placement.start,
    "data-duration": placement.length,
  });
  const picture = (
    mediaId: string,
    from: number,
    volume: number,
    shared: Readonly<Record<string, string | number>>,
  ) => {
    const source = media.get(mediaId)!;
    const audible = source.hasAudio && volume > 0;
    return source.kind === "image"
      ? `<img ${attributes({ ...shared, src: source.file })}>`
      : `<video ${attributes({
          ...shared,
          src: source.file,
          "data-media-start": from,
          "data-has-audio": audible ? "true" : undefined,
          "data-volume": audible ? volume : undefined,
          muted: audible ? undefined : true,
          playsinline: true,
        })}></video>`;
  };

  const shotById = byId(cut.shots);
  const shots = timeline.shots
    .flatMap(({ id, pieces }) => pieces.map((piece, number) => ({ id, piece, number })))
    .map(({ id, piece, number }, index) => {
      const shot = shotById.get(id)!;
      return picture(shot.mediaId, piece.in, shot.volume, {
        id: `${id}-${number}`,
        class: "clip shot",
        style: `object-fit: ${shot.fit}; object-position: ${shot.focusX * 100}% 50%; transform: translateX(${shot.offsetX * 100}%) scale(${shot.scale}); opacity: ${shot.opacity}`,
        ...timing(piece),
        // Neighbours meet on a frame boundary; separate tracks keep that from reading as an overlap.
        "data-track-index": index % 2,
      });
    });
  const brollById = byId(cut.broll);
  const broll = timeline.broll.map((placement, index) => {
    const clip = brollById.get(placement.id)!;
    return picture(clip.mediaId, clip.in, 0, {
      id: clip.id,
      class: "clip shot",
      style: "object-fit: cover",
      ...timing(placement),
      "data-track-index": 10 + index,
    });
  });
  const titleById = byId(cut.titles);
  const titles = timeline.titles.map((placement, index) => {
    const title = titleById.get(placement.id)!;
    return `<div ${attributes({
      id: title.id,
      class: `clip text title ${title.style}`,
      ...timing(placement),
      "data-track-index": 1_000 + index,
    })}><span>${escape(title.text)}</span>${
      title.subtitle === "" ? "" : `<small>${escape(title.subtitle)}</small>`
    }</div>`;
  });
  const captions = timeline.captions.map(
    (caption, index) =>
      `<div ${attributes({
        id: caption.id,
        class: `clip text caption ${caption.position}`,
        ...timing(caption),
        "data-track-index": 2_000 + index,
      })}>${escape(caption.text)}</div>`,
  );
  const audioById = byId(cut.audio);
  const audio = timeline.audio.map((placement, index) => {
    const clip = audioById.get(placement.id)!;
    return `<audio ${attributes({
      id: clip.id,
      src: media.get(clip.mediaId)!.file,
      ...timing(placement),
      "data-media-start": clip.in,
      "data-volume": clip.volume,
      "data-fade-in": clip.fadeIn || undefined,
      "data-fade-out": clip.fadeOut || undefined,
      "data-track-index": 10_000 + index,
    })}></audio>`;
  });

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${escape(project.name)}</title>
<style>${styles(width, cut.aspect === "9:16", cut.captionStyle.size)}</style>
</head>
<body>
<div ${attributes({
    id: "cut",
    "data-composition-id": "cut",
    "data-start": 0,
    "data-duration": timeline.length,
    "data-width": width,
    "data-height": height,
    "data-no-timeline": true,
    style: `width: ${width}px; height: ${height}px`,
  })}>
${[...shots, ...broll, ...titles, ...captions, ...audio].join("\n")}
</div>
</body>
</html>
`;
};
