---
name: scenes
description: Make 3D and generated video with three.js or a shader, including footage and pictures on planes in space. Use before calling save_scene.
---

# Make a scene

A scene is code that draws one picture for any moment you ask for. Rendering it makes a 1920 by 1080 video in the library, which you use as a clip.

**Start from a starter if one is close.** `list_scenes` shows them with their knobs. `start_scene` makes one with your footage and values, and is ready to preview. Change it with `update_scene`, or take its code from `get_scene` and build on it.

To write your own:

1. Pick an engine.
   - **three**: 3D shapes, text, models, and footage or pictures on planes. The usual choice. Works everywhere.
   - **shader**: one formula for the whole frame. Best for backgrounds, liquids, light and patterns. Works everywhere.
   - **blender**: real light, shadows and materials. Slower. See the `blender` guide.
   - **cuda**: simulations with millions of points. See the `cuda` guide.
2. `save_scene`. It returns the scene's id.
3. `preview_scene` at the start, middle and end. Look at the pictures. Fix, save with the same id, and preview again until it is good.
4. `render_scene`, then `scene_status`. It waits for the rendering and gives the asset id; if it says `running`, call it again. Don't sleep in between.
5. `add_clip` with that asset. Rendering again later replaces the video in the film by itself.

**The picture may depend only on `t`.** Frames are drawn one by one, not in real time, and maybe out of order. Never use clocks, `requestAnimationFrame` or a running total. `Math.random()` gives the same numbers every time.

**Give it knobs.** List the words, colours and numbers someone might want to change in `fields`, and read them from `values`. The user gets a box, a colour picker or a slider for each: `{"key": "title", "label": "Title", "kind": "text", "default": "TONIGHT"}`, or `"kind": "number"` with `min` and `max`. In a shader they are uniforms with the same name (`float` or `vec3`). In Python they are in `wp.values`, with colours as three fractions.

There is no internet. Use library files, named in `files`: `{"beach": "<asset id>"}`.

## three

The code is a JavaScript module. Its default export sets the scene up, and returns a function that is called for each frame.

```js
export default async ({ THREE, scene, camera, plane, text, glow, ease }) => {
  const beach = await plane('beach', { width: 4.2, radius: .12 })
  const title = await text('MOONLIGHT', { size: .5, depth: .12, color: '#ff3b5c' })
  title.position.set(0, -1.6, .6)
  scene.add(beach, title)
  glow({ strength: .5 })
  return (t) => {
    beach.rotation.y = ease(t, 0, 2.5, -.9, -.15)
    title.position.y = ease(t, .6, 1.8, -2.6, -1.45)
    camera.position.z = ease(t, 0, 5, 7, 5.6)
  }
}
```

What it gets:

| Name | What it does |
| --- | --- |
| `THREE`, `scene`, `camera`, `renderer` | three.js. The camera looks down from `z = 6`, where the frame is about 6.7 wide and 3.8 high at `z = 0` |
| `await plane(file, { width, radius, bend, start, speed, opacity })` | A flat panel showing a picture or **playing footage**. `radius` rounds its corners, `bend` curves it (try .3), `start` is seconds into the source |
| `await texture(file, { start, speed })` | The same picture or footage, to put on your own material |
| `await text(words, { size, depth, color, bevel, fit })` | Solid 3D letters, centred. Latin letters only. `fit` is the widest they may get; longer words shrink |
| `label(words, { size, color, font, weight, fit })` | Flat, sharp text in any language and font |
| `await model(file)` | A `.glb` model from the library |
| `glow({ strength, radius, threshold })` | Bright parts shine |
| `ease(t, from, to, a, b)` | Goes smoothly from `a` at `from` seconds to `b` at `to`, and holds |
| `random(n)` | A fixed number from 0 to 1 for each `n` |
| `values` | The knobs: text, `#rrggbb` colours and numbers |
| `width`, `height`, `duration` | The picture's size, and the scene's length in seconds |

Soft studio light is already there, so `MeshStandardMaterial` and `MeshPhysicalMaterial` look right. Add your own lights for drama, or turn it down with `scene.environmentIntensity`. Set `scene.background` to a colour. `import` works for `three` and for these from `three/addons/`: `geometries/RoundedBoxGeometry.js`, `lines/Line2.js` (with `LineGeometry.js` and `LineMaterial.js`), `math/ImprovedNoise.js`, `math/MeshSurfaceSampler.js`, `objects/Reflector.js`, `loaders/SVGLoader.js`, `postprocessing/BokehPass.js`, `utils/BufferGeometryUtils.js`.

For many copies of one thing use `InstancedMesh`. For particles use `Points`, and work out each position from `t`.

## shader

GLSL, as on Shadertoy. You get `iTime`, `iResolution`, `iDuration`, and each file by its own name as a `sampler2D`. Footage plays.

```glsl
void mainImage(out vec4 color, in vec2 pixel) {
  vec2 uv = pixel / iResolution.xy;
  float wave = sin(uv.x * 9. + iTime) * .08;
  vec3 c = mix(vec3(.02, .02, .05), vec3(1., .23, .36), smoothstep(.02, 0., abs(uv.y - .5 - wave)));
  color = vec4(c, 1.);
}
```

Use `texture(beach, uv)` for a file called `beach`.

## Make it good

- One clear subject. Start or end on a frame that would work as a still.
- Move the camera slowly, or the subject, seldom both. Ease everything. Nothing starts or stops at full speed.
- Dark background, one or two bright colours, and light from one side reads as expensive. Grey light from everywhere doesn't.
- Footage planes need depth around them: an angle of 10 to 25 degrees, something in front, something behind.
- Keep glow under .8, and keep text clear of it.
