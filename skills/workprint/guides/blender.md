---
name: blender
description: Build a scene in Blender with real light, shadows, materials and models. Use before saving a scene with the blender engine.
---

# Blender scenes

Read the `scenes` guide first: the steps are the same. `list_environments` tells you if Blender is ready here or on a linked computer. If it `can_set_up`, tell the user the download size, then `set_up_environment`.

The code is Python for Blender 5. It starts with an empty scene. `bpy`, `math`, `Vector` and `wp` are already there. Up is `z`, and the camera normally looks along `+y`.

```python
import wp
wp.world((.004, .004, .01))
floor = bpy.ops.mesh.primitive_plane_add(size=60) and None or bpy.context.object
wp.give(floor, wp.material((.02, .02, .03), metallic=.6, roughness=.18))
screen = wp.plane("beach", width=6, location=(0, 0, 1.9))
wp.text("MOONLIGHT", size=.7, depth=.08, location=(0, -1.6, .45), surface=wp.material((1, .1, .2), glow=6))
wp.light((5, -5, 6), power=500, size=4)
cam = wp.camera((-3, -11, 2.4), target=(0, 0, 1.5), lens=42, blur=2.8)
wp.move(cam, "location", {0: (-3, -11, 2.4), wp.duration: (2, -9.5, 2)})
```

| Name | What it does |
| --- | --- |
| `wp.plane(file, width, location, rotation, lit, start)` | A panel showing a picture or playing footage. Bright by itself; `lit=True` makes it take light like paper |
| `wp.text(words, size, depth, location, surface, fit)` | Solid letters. `fit` is the widest they may get; longer words shrink |
| `wp.material(color, metallic, roughness, glow, alpha)` and `wp.give(thing, material)` | Surfaces. `glow` gives off light |
| `wp.light(location, target, power, size, color)` | A soft square light |
| `wp.camera(location, target, lens, blur)` | `blur` is an f-number; lower is blurrier |
| `wp.world(color, strength)` | Light from everywhere |
| `wp.move(thing, property, {seconds: value}, smooth)` | Animate anything |
| `wp.look_at(thing, target)`, `wp.model(file)`, `wp.file(name)` | Aim, bring in a `.glb`, get a file's path |
| `wp.use_cycles()` | The slow, most realistic renderer |
| `wp.width`, `wp.height`, `wp.fps`, `wp.duration` | The render's settings |

For movement you can't keyframe, define `def frame(t):`. It is called before each frame.

- It renders with EEVEE. Each frame takes one to two seconds, so 5 seconds of video takes 3 to 5 minutes. Tell the user before a long one, and keep scenes under 10 seconds.
- Three lights are enough: a large soft one, a weak one opposite, and a bright one behind the subject.
- A shiny dark floor makes almost anything look better.
- Blender runs with no internet and sees no files except the ones in `files`.
