#{"name":"Showroom","engine":"blender","description":"Your footage on a wall screen above a wet floor, with real reflections and soft focus.","duration":5,"files":["clip"],"fields":[{"key":"title","label":"Title","kind":"text","default":"TONIGHT"},{"key":"left","label":"Left light","kind":"color","default":"#ff3b5c"},{"key":"right","label":"Right light","kind":"color","default":"#2de2ff"},{"key":"wet","label":"Wet floor","kind":"number","default":"0.8","min":0,"max":1}]}
import bpy, math, wp

wp.world((.003, .003, .008))
v = wp.values

def box(size, location, surface):
    bpy.ops.mesh.primitive_cube_add(size=1, location=location)
    made = bpy.context.object
    made.scale = size
    return wp.give(made, surface)

bpy.ops.mesh.primitive_plane_add(size=60)
floor = wp.give(bpy.context.object, wp.material((.012, .012, .016), metallic=.5, roughness=.5 - .42 * v["wet"]))
if v["wet"]:
    # Uneven wetness breaks the reflection up.
    tree = floor.active_material.node_tree
    noise, ramp = tree.nodes.new("ShaderNodeTexNoise"), tree.nodes.new("ShaderNodeMapRange")
    noise.inputs["Scale"].default_value = 14
    ramp.inputs["To Min"].default_value, ramp.inputs["To Max"].default_value = .03, .42 - .3 * v["wet"]
    tree.links.new(noise.outputs[0], ramp.inputs[0])
    shader = next(n for n in tree.nodes if n.type == "BSDF_PRINCIPLED")
    tree.links.new(ramp.outputs[0], shader.inputs["Roughness"])

wall = wp.material((.03, .03, .038), roughness=.7)
for i in range(-9, 10): box((1.42, .3, 7), (i * 1.5, 2.4, 3.5), wall)

wp.plane("clip", width=6.6, location=(0, 1.9, 2.55))
box((6.85, .12, 3.95), (0, 2.08, 2.55), wp.material((.01, .01, .012), metallic=.9, roughness=.3))

for side, name in ((-1, "left"), (1, "right")):
    box((.05, .05, 5.2), (side * 4.3, 1.5, 2.6), wp.material(v[name], glow=9))
    wp.light((side * 5, -1, 3), target=(0, 1, 1.5), power=160, size=2, color=v[name])

if v["title"].strip():
    words = wp.text(v["title"], size=.8, fit=5.8, depth=.07, location=(0, -1.2, .3), bevel=.012, surface=wp.material((.95, .95, 1), roughness=.3, glow=.7))

cam = wp.camera((-2.6, -9.5, 1.5), target=(0, 0, 1.65), lens=38, blur=3.2)
aim = bpy.data.objects.new("Aim", None)
bpy.context.scene.collection.objects.link(aim)
aim.location = (0, 0, 1.65)
follow = cam.constraints.new("TRACK_TO")
follow.target, follow.track_axis, follow.up_axis = aim, "TRACK_NEGATIVE_Z", "UP_Y"
wp.move(cam, "location", {0: (-2.6, -9.5, 1.5), wp.duration: (1.6, -8.3, 1.15)})
