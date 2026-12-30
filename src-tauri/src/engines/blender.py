# Runs a scene's code in Blender and renders its frames. The code uses the `wp` module made here.
import bpy, json, math, os, random, sys, traceback, types
from mathutils import Vector

job = json.load(open("job.json"))
FPS = job["fps"]
random.seed(1)

for block in (bpy.data.objects, bpy.data.meshes, bpy.data.materials, bpy.data.lights, bpy.data.cameras):
    for item in list(block): block.remove(item)
scene = bpy.context.scene
r = scene.render
r.resolution_x, r.resolution_y, r.resolution_percentage = job["width"], job["height"], 100
r.fps, r.fps_base = FPS, 1
r.image_settings.file_format, r.image_settings.quality = "JPEG", 97
scene.frame_start, scene.frame_end = 0, max(1, math.ceil(job["duration"] * FPS) - 1)
scene.view_settings.view_transform = "AgX"

wp = types.ModuleType("wp")
wp.width, wp.height, wp.duration, wp.fps = job["width"], job["height"], job["duration"], FPS

def _values():
    made = {}
    for f in job["fields"]:
        value = job["values"].get(f["key"], f["default"])
        if f["kind"] == "number": value = float(value)
        if f["kind"] == "color":
            # As light, not as written: 0 to 1, without the screen's curve.
            value = tuple((c / 12.92 if c <= .04045 else ((c + .055) / 1.055) ** 2.4) for c in (int(value[i:i + 2], 16) / 255 for i in (1, 3, 5)))
        made[f["key"]] = value
    return made
wp.values = _values()

def file(key):
    """The path of a library file the scene was given."""
    if key not in job["files"]: raise KeyError(f"the scene has no file named {key!r}; it has: {', '.join(job['files']) or 'none'}")
    return job["files"][key]["path"]

def look_at(thing, target):
    thing.rotation_euler = (Vector(target) - thing.location).to_track_quat("-Z", "Y").to_euler()

def camera(location=(0, -10, 2), target=(0, 0, 0), lens=50, blur=None):
    """Place the camera. `blur` is an f-number such as 2.0 for a soft background."""
    data = bpy.data.cameras.new("Camera"); made = bpy.data.objects.new("Camera", data)
    scene.collection.objects.link(made); scene.camera = made
    made.location = location; data.lens = lens; look_at(made, target)
    if blur:
        data.dof.use_dof = True; data.dof.aperture_fstop = blur
        data.dof.focus_distance = (Vector(target) - Vector(location)).length
    return made

def light(location=(4, -4, 6), target=(0, 0, 0), power=800, size=3, color=(1, 1, 1)):
    data = bpy.data.lights.new("Light", "AREA"); made = bpy.data.objects.new("Light", data)
    scene.collection.objects.link(made)
    made.location = location; data.energy, data.size, data.color = power, size, color; look_at(made, target)
    return made

def world(color=(0.01, 0.01, 0.015), strength=1.0):
    scene.world = scene.world or bpy.data.worlds.new("World")
    scene.world.use_nodes = True
    node = scene.world.node_tree.nodes.get("Background") or scene.world.node_tree.nodes.new("ShaderNodeBackground")
    node.inputs[0].default_value, node.inputs[1].default_value = (*color, 1), strength

def material(color=(0.8, 0.8, 0.8), metallic=0.0, roughness=0.4, glow=0.0, alpha=1.0):
    """A surface. `glow` above 0 makes it give off light."""
    made = bpy.data.materials.new("Material"); made.use_nodes = True
    node = next(n for n in made.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    for name, value in (("Base Color", (*color, 1)), ("Metallic", metallic), ("Roughness", roughness), ("Emission Color", (*color, 1)), ("Emission Strength", glow), ("Alpha", alpha)):
        node.inputs[name].default_value = value
    return made

def give(thing, surface):
    thing.data.materials.clear(); thing.data.materials.append(surface); return thing

def plane(key, width=4.0, location=(0, 0, 0), rotation=(math.pi / 2, 0, 0), lit=False, start=0.0):
    """A flat panel showing a picture or a playing video from the library. It faces the camera's usual side."""
    info = job["files"][key] if file(key) else None
    image = bpy.data.images.load(info["path"])
    w, h = image.size
    bpy.ops.mesh.primitive_plane_add(size=1, location=location, rotation=rotation)
    made = bpy.context.object; made.name = key; made.scale = (width, width * h / max(w, 1), 1)
    surface = bpy.data.materials.new(key); surface.use_nodes = True
    nodes, links = surface.node_tree.nodes, surface.node_tree.links
    texture = nodes.new("ShaderNodeTexImage"); texture.image = image
    if info["kind"] == "video":
        user = texture.image_user
        user.frame_duration, user.frame_start, user.frame_offset = max(1, image.frame_duration), 0, round(start * FPS)
        user.use_auto_refresh = True; user.use_cyclic = True
    if lit:
        node = next(n for n in nodes if n.type == "BSDF_PRINCIPLED"); links.new(texture.outputs[0], node.inputs["Base Color"])
    else:
        out = next(n for n in nodes if n.type == "OUTPUT_MATERIAL"); glow = nodes.new("ShaderNodeEmission")
        links.new(texture.outputs[0], glow.inputs[0]); links.new(glow.outputs[0], out.inputs[0])
    return give(made, surface)

def text(words, size=1.0, depth=0.1, location=(0, 0, 0), rotation=(math.pi / 2, 0, 0), bevel=0.01, surface=None, fit=None):
    data = bpy.data.curves.new("Text", "FONT"); made = bpy.data.objects.new("Text", data)
    scene.collection.objects.link(made)
    data.body, data.size, data.extrude, data.bevel_depth = words, size, depth, bevel
    data.align_x = data.align_y = "CENTER"
    made.location, made.rotation_euler = location, rotation
    if fit:
        bpy.context.view_layer.update()
        shrink = min(1, fit / max(made.dimensions.x, 1e-6))
        data.size, data.extrude, data.bevel_depth = size * shrink, depth * shrink, bevel * shrink
    return give(made, surface or material())

def model(key):
    """Bring in a .glb model. Returns its top objects."""
    before = set(bpy.data.objects); bpy.ops.import_scene.gltf(filepath=file(key))
    return [o for o in bpy.data.objects if o not in before and o.parent is None]

def move(thing, path, times, smooth=True):
    """Animate a property: move(box, "location", {0: (0, 0, 0), 2: (0, 0, 3)}). Times are in seconds."""
    bpy.context.preferences.edit.keyframe_new_interpolation_type = "BEZIER" if smooth else "LINEAR"
    for time, value in times.items():
        setattr(thing, path, value); thing.keyframe_insert(path, frame=time * FPS)

for thing in (file, look_at, camera, light, world, material, give, plane, text, model, move): setattr(wp, thing.__name__, thing)
sys.modules["wp"] = wp

cycles = os.environ.get("WP_CYCLES") or job.get("cycles")
def use_cycles():
    r.engine = "CYCLES"; scene.cycles.samples = 48; scene.cycles.use_denoising = True
    prefs = bpy.context.preferences.addons["cycles"].preferences
    for kind in ("OPTIX", "CUDA", "METAL"):
        try:
            prefs.compute_device_type = kind; prefs.get_devices()
            if any(d.type == kind for d in prefs.devices):
                for d in prefs.devices: d.use = d.type == kind
                scene.cycles.device = "GPU"; return
        except TypeError: pass
wp.use_cycles = use_cycles
if cycles: use_cycles()
else:
    r.engine = "BLENDER_EEVEE"
    # Real reflections. A little slower, and most of what makes it look expensive.
    scene.eevee.use_raytracing = True
    scene.eevee.taa_render_samples = 32

try:
    world()
    code = compile(open("scene.py").read(), "scene.py", "exec")
    space = {"__name__": "__main__", "bpy": bpy, "wp": wp, "math": math, "Vector": Vector}
    exec(code, space)
    if scene.camera is None: camera()
    for n, time in enumerate(job["times"]):
        at = time * FPS
        scene.frame_set(int(at), subframe=at % 1)
        if callable(space.get("frame")): space["frame"](time); bpy.context.view_layer.update()
        r.filepath = os.path.abspath(f"{n:05}.jpg")
        bpy.ops.render.render(write_still=True)
        print(f"wp:{n + 1}", flush=True)
except BaseException:
    print("wp:error\n" + traceback.format_exc(), flush=True)
    sys.exit(3)
