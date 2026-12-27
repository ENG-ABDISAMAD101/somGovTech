"""Blender automation: build a thin Somali plate MOG-1234 (29 cm x 12 cm), UV-map the front face,
assign the plate texture, add 4 mounting bolts, export FBX + .blend, re-import the FBX to verify,
and render a preview. Units: metres. Front face normal = -Y (faces the camera placed at -Y).

Run: blender --background --python make_somali_plate.py -- <out_dir> <texture_png>
"""
import bpy
import bmesh
import math
import sys
from pathlib import Path
from mathutils import Vector

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
OUT = Path(argv[0]) if argv else Path("out")
TEX = Path(argv[1]) if len(argv) > 1 else OUT / "T_SomaliLicensePlate.png"
# CARLA docs name the plate material "LicensePlate" (auto-texture assignment in Unreal). Default keeps the original name.
PLATE_MAT = argv[2] if len(argv) > 2 else "M_SomaliPlate"
OUT.mkdir(parents=True, exist_ok=True)

PLATE_W, PLATE_H, PLATE_T = 0.29, 0.12, 0.004  # metres
BOLT_R, BOLT_D = 0.0065, 0.003


def log(*a):
    print("[plate]", *a, flush=True)


bpy.ops.wm.read_factory_settings(use_empty=True)

# ---- plate body: unit cube scaled to 29 x 4 x 12 mm (X width, Y thickness, Z height)
me = bpy.data.meshes.new("PlateBody")
bm = bmesh.new()
bmesh.ops.create_cube(bm, size=1.0)
for v in bm.verts:
    v.co.x *= PLATE_W
    v.co.y *= PLATE_T
    v.co.z *= PLATE_H
uv_layer = bm.loops.layers.uv.new("UVMap")
for f in bm.faces:
    if f.normal.y < -0.5:  # front face (-Y): map the texture 0..1 across the plate face
        for loop in f.loops:
            p = loop.vert.co
            loop[uv_layer].uv = ((p.x + PLATE_W / 2) / PLATE_W, (p.z + PLATE_H / 2) / PLATE_H)
    else:  # other faces: plain border UVs, no text
        for loop in f.loops:
            loop[uv_layer].uv = (0.0, 0.0)
bm.normal_update()
bm.to_mesh(me)
bm.free()
body = bpy.data.objects.new("SM_SomaliLicensePlate", me)
bpy.context.collection.objects.link(body)

# ---- materials
mat_plate = bpy.data.materials.new(PLATE_MAT)
mat_plate.use_nodes = True
nt = mat_plate.node_tree
bsdf = nt.nodes.get("Principled BSDF")
img = bpy.data.images.load(str(TEX.resolve()))
tex_node = nt.nodes.new("ShaderNodeTexImage")
tex_node.image = img
nt.links.new(tex_node.outputs["Color"], bsdf.inputs["Base Color"])
bsdf.inputs["Roughness"].default_value = 0.35
body.data.materials.append(mat_plate)

mat_bolt = bpy.data.materials.new("M_PlateBolt")
mat_bolt.use_nodes = True
mat_bolt.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (0.35, 0.35, 0.37, 1)
mat_bolt.node_tree.nodes["Principled BSDF"].inputs["Metallic"].default_value = 0.9
mat_bolt.node_tree.nodes["Principled BSDF"].inputs["Roughness"].default_value = 0.4

# ---- 4 mounting bolts on the front face (cylinders along Y)
bolt_objs = []
for sx in (-1, 1):
    for sz in (-1, 1):
        bpy.ops.mesh.primitive_cylinder_add(
            vertices=16, radius=BOLT_R, depth=BOLT_D,
            location=(sx * (PLATE_W / 2 - 0.02), -PLATE_T / 2 - BOLT_D / 2 + 0.0005, sz * (PLATE_H / 2 - 0.015)),
            rotation=(math.radians(90), 0, 0),
        )
        b = bpy.context.active_object
        b.name = f"Bolt_{'L' if sx < 0 else 'R'}{'B' if sz < 0 else 'T'}"
        b.data.materials.append(mat_bolt)
        bolt_objs.append(b)

# ---- join into one mesh object (keeps both material slots)
bpy.ops.object.select_all(action="DESELECT")
body.select_set(True)
bpy.context.view_layer.objects.active = body
for b in bolt_objs:
    b.select_set(True)
bpy.ops.object.join()
plate = bpy.context.active_object
plate.name = "SM_SomaliLicensePlate"
plate.location = (0.0, 0.0, 0.0)
bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)

fbx = OUT / "SM_SomaliLicensePlate.fbx"
blend = OUT / "SomaliLicensePlate.blend"
bpy.ops.object.select_all(action="DESELECT")
plate.select_set(True)
bpy.context.view_layer.objects.active = plate
bpy.ops.export_scene.fbx(
    filepath=str(fbx),
    use_selection=True,
    apply_unit_scale=True,
    apply_scale_options="FBX_SCALE_UNITS",
    axis_forward="-Z",
    axis_up="Y",
    path_mode="COPY",
    embed_textures=False,
)
bpy.ops.wm.save_as_mainfile(filepath=str(blend.resolve()))
log("EXPORTED", fbx, fbx.stat().st_size, "bytes")
log("SAVED", blend)

# ---- verify: report geometry of the joined object
dims = plate.dimensions
log("DIMENSIONS_M", round(dims.x, 4), round(dims.y, 4), round(dims.z, 4))
log("MATERIAL_SLOTS", [s.material.name for s in plate.material_slots])
log("UV_LAYERS", [u.name for u in plate.data.uv_layers])
front = sum(1 for p in plate.data.polygons if p.normal.y < -0.5)
log("FRONT_FACES_NORMAL_NEG_Y", front)

# ---- re-import the FBX into a clean scene to verify the exported file itself
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.fbx(filepath=str(fbx))
imported = [o for o in bpy.data.objects if o.type == "MESH"]
log("FBX_REIMPORT_MESHES", [o.name for o in imported])
for o in imported:
    log("FBX_REIMPORT_DIMS", o.name, [round(v, 4) for v in o.dimensions])
    log("FBX_REIMPORT_VERTS", o.name, len(o.data.vertices), "polys", len(o.data.polygons))
    log("FBX_REIMPORT_MATERIALS", o.name, [s.material.name if s.material else None for s in o.material_slots])

# ---- render a preview of the imported FBX from the front (evidence image)
bpy.ops.object.light_add(type="SUN", location=(0, -1, 1))
bpy.context.active_object.data.energy = 3.0
cam_data = bpy.data.cameras.new("PreviewCam")
cam_data.lens = 50
cam = bpy.data.objects.new("PreviewCam", cam_data)
bpy.context.collection.objects.link(cam)
cam.location = (0.0, -0.75, 0.0)
cam.rotation_euler = (math.radians(90), 0, 0)
bpy.context.scene.camera = cam
scene = bpy.context.scene
scene.render.engine = "BLENDER_WORKBENCH"
scene.display.shading.light = "STUDIO"
scene.display.shading.color_type = "TEXTURE"
scene.render.resolution_x = 1160
scene.render.resolution_y = 480
scene.render.image_settings.file_format = "PNG"
scene.render.filepath = str((OUT / "preview_front_render.png").resolve())
bpy.ops.render.render(write_still=True)
log("RENDER", scene.render.filepath)
