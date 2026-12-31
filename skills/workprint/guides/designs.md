---
name: designs
description: Make a title, caption, lower third, logo or full-screen card to put on a film. Use before calling save_design.
---

# Make a design

A design is flat and lies over the film. For anything with depth, light or particles, make a scene instead: see the scenes guide.

First check `list_designs`. If one fits, place it with `add_design` and different values.

For subtitles, don't place lines yourself. `transcribe`, then `set_captions` with `from_speech: true`. It uses the plain `subtitle` design. `caption` lights the words up, and a design of your own works if it has a `text` field. Fix a misheard word with `update_design` on that line.

A design is a piece of HTML and CSS drawn over the film.

- **The canvas is the film's own size:** 1920 by 1080. Size things in `vw`, `vh` or `vmin`.
- **It is see-through** wherever you draw nothing.
- **No scripts and nothing from the internet.** Use system fonts (`-apple-system`, `ui-serif`, `ui-rounded`, `ui-monospace`), inline SVG and image fields.
- **Move things with CSS animations only.** The player sets their time directly, so the preview and the export match. Transitions and `:hover` do nothing.
- **`--duration`** holds how long the design is on screen. Leave with: `animation: out .4s ease-in calc(var(--duration) - .4s) both`.
- **Fields** go in as `{{key}}`, in text or in CSS. Values are escaped. Use an image field as `<img src="{{logo}}">`.

```html
<style>
  .card { position: absolute; left: 6vw; bottom: 9vh; padding: 1.6vmin 2.6vmin; background: {{accent}}; color: #fff;
          font: 600 4.4vmin/1.15 -apple-system; animation: in .5s cubic-bezier(.2,.8,.2,1) both, out .35s ease-in calc(var(--duration) - .35s) forwards }
  @keyframes in { from { opacity: 0; transform: translateY(3vh) } }
  @keyframes out { to { opacity: 0 } }
</style>
<div class="card">{{text}}</div>
```

## Make it good

- One idea on screen at a time. Two sizes of type at most.
- Keep text above 3.4vmin, and inside the middle 90% of the frame.
- White text over footage needs a shadow, a panel or a dark area behind it.
- Entrances take 0.3 to 0.6 seconds. Exits are quicker. Nothing bounces unless the film is playful.
- Leave it up long enough to read twice: about 0.4 seconds a word, and never under 1.5 seconds.

**Match the built-in look** unless the user wants another. It is neon tube on near-black:

- White text and white tubes. The colour is only in the light around them: `text-shadow: 0 0 .5vmin {{glow}}, 0 0 2vmin {{glow}}, 0 0 6vmin {{glow}}` for text, the same as `filter: drop-shadow(…)` for lines.
- `ui-rounded` type, bold, on `rgb(7 7 12/.85)`. Red `#ff3b5c` and cyan `#2de2ff`. One lit thing at a time.
- Signs flicker on, tubes draw themselves (`stroke-dashoffset` with `pathLength="100"`), and long text lights up as it is read. `get_design` with `title`, `end-card` or `caption` shows how.

After saving, `add_design` and `look` at the film during the entrance, in the middle, and near the end.
