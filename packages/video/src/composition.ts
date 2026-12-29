/** Turns a cut into the HTML composition HyperFrames plays and renders. */
import * as Edit from "./edit.ts";
import type { Cut, Project } from "./model.ts";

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
const styles = (height: number) => `
html, body { margin: 0; background: #000; }
#cut { position: relative; overflow: hidden; background: #000; font-family: system-ui, sans-serif; color: #fff; }
.shot { position: absolute; inset: 0; width: 100%; height: 100%; }
.text { position: absolute; left: 6%; right: 6%; white-space: pre-line; overflow-wrap: anywhere; text-shadow: 0 0.06em 0.25em rgb(0 0 0 / 0.8); }
.caption { text-align: center; font-size: ${height * 0.045}px; line-height: 1.3; font-weight: 600; }
.caption.bottom { bottom: 7%; }
.caption.top { top: 7%; }
.title { font-size: ${height * 0.09}px; line-height: 1.1; font-weight: 700; }
.title small { display: block; margin-top: 0.4em; font-size: 0.5em; font-weight: 400; }
.title.center { top: 0; bottom: 0; display: flex; flex-direction: column; justify-content: center; text-align: center; }
.title.lower-third { bottom: 20%; font-size: ${height * 0.055}px; }
`;

/** Media paths stay relative, so the page must be served from the project folder. */
export const compositionHtml = (
  project: Pick<Project, "name" | "canvas" | "media">,
  cut: Cut,
): string => {
  const { canvas } = project;
  const timeline = Edit.layout(canvas, cut);
  const media = new Map(project.media.map((item) => [item.id, item]));
  const timing = (placement: Edit.Placement) => ({
    "data-start": placement.start,
    "data-duration": placement.duration,
  });

  const shots = timeline.shots.map((placement, index) => {
    const { shot } = placement;
    const source = media.get(shot.mediaId)!;
    const audible = source.hasAudio && shot.volume > 0;
    const shared = {
      id: shot.id,
      class: "clip shot",
      src: source.file,
      style: `object-fit: ${shot.fit}`,
      ...timing(placement),
      // Neighbours meet on a frame boundary; separate tracks keep that from reading as an overlap.
      "data-track-index": index % 2,
    };
    return source.kind === "image"
      ? `<img ${attributes(shared)}>`
      : `<video ${attributes({
          ...shared,
          "data-media-start": shot.in,
          "data-has-audio": audible ? "true" : undefined,
          "data-volume": audible ? shot.volume : undefined,
          muted: audible ? undefined : true,
          playsinline: true,
        })}></video>`;
  });
  const titles = timeline.titles.map(
    (placement, index) =>
      `<div ${attributes({
        id: placement.item.id,
        class: `clip text title ${placement.item.style}`,
        ...timing(placement),
        "data-track-index": 100 + index,
      })}><span>${escape(placement.item.text)}</span>${
        placement.item.subtitle === "" ? "" : `<small>${escape(placement.item.subtitle)}</small>`
      }</div>`,
  );
  const captions = timeline.captions.map(
    (placement, index) =>
      `<div ${attributes({
        id: placement.item.id,
        class: `clip text caption ${placement.item.position}`,
        ...timing(placement),
        "data-track-index": 1_000 + index,
      })}>${escape(placement.item.text)}</div>`,
  );
  const audio = timeline.audio.map(
    (placement, index) =>
      `<audio ${attributes({
        id: placement.item.id,
        src: media.get(placement.item.mediaId)!.file,
        ...timing(placement),
        "data-media-start": placement.item.in,
        "data-volume": placement.item.volume,
        "data-fade-in": placement.item.fadeIn || undefined,
        "data-fade-out": placement.item.fadeOut || undefined,
        "data-track-index": 10_000 + index,
      })}></audio>`,
  );

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${escape(project.name)}</title>
<style>${styles(canvas.height)}</style>
</head>
<body>
<div ${attributes({
    id: "cut",
    "data-composition-id": "cut",
    "data-start": 0,
    "data-duration": timeline.duration,
    "data-width": canvas.width,
    "data-height": canvas.height,
    "data-no-timeline": true,
    style: `width: ${canvas.width}px; height: ${canvas.height}px`,
  })}>
${[...shots, ...titles, ...captions, ...audio].join("\n")}
</div>
</body>
</html>
`;
};
