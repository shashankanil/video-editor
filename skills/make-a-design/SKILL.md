---
name: make-a-design
description: Make a title, caption, lower third, logo or full-screen card to put on a film. Use before calling save_design.
---

# Make a design

First check `list_designs`. If one fits, place it with `add_design` and different values.

A design is a piece of HTML and CSS drawn over the film.

- **The canvas is the film's own size:** 1920 by 1080 when wide, 1080 by 1920 when tall, 1080 by 1080 when square. Size things in `vw`, `vh` or `vmin` so one design suits all three.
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
- Keep text above 3.4vmin, and inside the middle 90% of the frame. On tall films keep the bottom 18% clear, where apps put their buttons.
- White text over footage needs a shadow, a panel or a dark area behind it.
- Entrances take 0.3 to 0.6 seconds. Exits are quicker. Nothing bounces unless the film is playful.
- Leave it up long enough to read twice: about 0.4 seconds a word, and never under 1.5 seconds.

After saving, `add_design` and `look` at the film during the entrance, in the middle, and near the end.
