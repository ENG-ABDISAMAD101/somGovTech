"""
SOMGOV Blender CCTV scene v2 — headless Cycles CPU.

Test frame (improved):
  D:\\Blender\\blender-3.6.23-windows-x64\\blender.exe -b ^
    --python apps/blender-cctv/scripts/generate_scene.py -- ^
    --mode test_frame --camera cam-km4 --samples 24 ^
    --out apps/blender-cctv/out/test_frame_v2.png

Do NOT start full clips until the improved frame is approved.
"""
from __future__ import annotations

import argparse
import json
import math
import sys
import time
from pathlib import Path

import bpy
import bpy_extras
from mathutils import Vector

SCRIPT_DIR = Path(__file__).resolve().parent
ROOT = SCRIPT_DIR.parent
ASSETS = ROOT / "assets"
OUT = ROOT / "out"
WEB_CCTV = ROOT.parent / "web" / "public" / "cctv"

# Defaults; clip mode overrides via args / configure_cycles_clip
FPS = 12
RES_X = 960
RES_Y = 540
SAMPLES_TEST = 24
SAMPLES_CLIP = 24
CLIP_SECONDS_DEFAULT = 10.0
CLIP_FPS = 12
CLIP_RES = (960, 540)

# Phase 4 — dedicated CCTV presets (position, rotation, FOV, vehicle mix)
CAMERAS = {
    "cam-km4": {
        "id": "CAM-KM4",
        "name": "KM4 North",
        "district": "Hodan",
        "location": (0.0, -18.0, 6.5),
        "look_at": (0.0, 14.0, 0.6),
        "pitch_deg": -15.0,
        "lens_mm": 35.0,
        "vehicle_mix": ["sedan", "sedan", "minibus", "bajaj", "pickup", "motorbike", "sedan", "bajaj"],
        "visible_buildings": "full",
    },
    "cam-km5": {
        "id": "CAM-KM5",
        "name": "KM5 Junction",
        "district": "Wadajir",
        "location": (-2.0, -16.5, 6.8),
        "look_at": (1.5, 12.0, 0.6),
        "pitch_deg": -16.0,
        "lens_mm": 32.0,
        "vehicle_mix": ["pickup", "bajaj", "sedan", "minibus", "motorbike", "sedan", "bajaj", "pickup"],
        "visible_buildings": "full",
    },
    "cam-bakara": {
        "id": "CAM-BAKARA",
        "name": "Bakara Approach",
        "district": "Hamar Weyne",
        "location": (2.2, -17.5, 6.5),
        "look_at": (-0.5, 13.0, 0.7),
        "pitch_deg": -15.0,
        "lens_mm": 35.0,
        "vehicle_mix": ["bajaj", "bajaj", "sedan", "motorbike", "pickup", "sedan", "minibus", "bajaj"],
        "visible_buildings": "market",
    },
    "cam-maka": {
        "id": "CAM-MAKA-AL-MUKARAMA",
        "name": "Maka al Mukarama",
        "district": "Waberi",
        "location": (1.0, -19.0, 6.6),
        "look_at": (-1.0, 15.0, 0.5),
        "pitch_deg": -14.0,
        "lens_mm": 38.0,
        "vehicle_mix": ["sedan", "minibus", "sedan", "pickup", "bajaj", "motorbike", "sedan", "minibus"],
        "visible_buildings": "avenue",
    },
}

PLATE_TEXTS = [
    "SO-1001",
    "SO-1002",
    "SO-1003",
    "SO-2101",
    "SO-2102",
    "SO-3301",
    "SO-4401",
    "SO-5501",
]

LANE_X = {"northbound": -1.75, "southbound": 1.75}
SAFE_GAP_M = 12.0


def _parse_args(argv: list[str]) -> argparse.Namespace:
    if "--" in argv:
        argv = argv[argv.index("--") + 1 :]
    else:
        argv = []
    p = argparse.ArgumentParser()
    p.add_argument("--mode", choices=["test_frame", "clip", "bake_only", "time_frames"], default="test_frame")
    p.add_argument("--camera", default="cam-km4", choices=list(CAMERAS.keys()))
    p.add_argument("--seconds", type=float, default=CLIP_SECONDS_DEFAULT)
    p.add_argument("--samples", type=int, default=0)
    p.add_argument("--out", type=str, default="")
    p.add_argument("--fps", type=int, default=CLIP_FPS)
    p.add_argument("--res-x", type=int, default=CLIP_RES[0])
    p.add_argument("--res-y", type=int, default=CLIP_RES[1])
    p.add_argument("--max-frames", type=int, default=0, help="Stop after N new frames (0=all)")
    p.add_argument("--max-vehicles", type=int, default=0, help="0 = full mix")
    p.add_argument("--time-n", type=int, default=3, help="For time_frames mode")
    return p.parse_args(argv)


def clear_scene() -> None:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    for obj in list(bpy.data.objects):
        bpy.data.objects.remove(obj, do_unlink=True)


def make_material(
    name: str,
    color: tuple[float, float, float],
    roughness: float = 0.7,
    tex_path: Path | None = None,
    scale: float = 8.0,
    metallic: float = 0.0,
    specular: float = 0.35,
) -> bpy.types.Material:
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    nodes, links = nt.nodes, nt.links
    nodes.clear()
    out = nodes.new("ShaderNodeOutputMaterial")
    bsdf = nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Roughness"].default_value = roughness
    if "Metallic" in bsdf.inputs:
        bsdf.inputs["Metallic"].default_value = metallic
    if "Specular" in bsdf.inputs:
        bsdf.inputs["Specular"].default_value = specular
    elif "Specular IOR Level" in bsdf.inputs:
        bsdf.inputs["Specular IOR Level"].default_value = specular
    if tex_path and tex_path.is_file():
        tex = nodes.new("ShaderNodeTexImage")
        tex.image = bpy.data.images.load(str(tex_path))
        # Slight color mix toward warm sand/asphalt tint for East African look
        mix = nodes.new("ShaderNodeMixRGB")
        mix.blend_type = "MULTIPLY"
        mix.inputs["Fac"].default_value = 0.25
        mix.inputs[2].default_value = (*color, 1.0)
        coord = nodes.new("ShaderNodeTexCoord")
        mapn = nodes.new("ShaderNodeMapping")
        mapn.inputs["Scale"].default_value = (scale, scale, scale)
        links.new(coord.outputs["Generated"], mapn.inputs["Vector"])
        links.new(mapn.outputs["Vector"], tex.inputs["Vector"])
        links.new(tex.outputs["Color"], mix.inputs[1])
        links.new(mix.outputs["Color"], bsdf.inputs["Base Color"])
    else:
        bsdf.inputs["Base Color"].default_value = (*color, 1.0)
    links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    return mat


def add_box(
    name: str,
    size: tuple[float, float, float],
    loc: tuple[float, float, float],
    mat: bpy.types.Material | None = None,
) -> bpy.types.Object:
    bpy.ops.mesh.primitive_cube_add(size=1, location=loc)
    obj = bpy.context.active_object
    obj.name = name
    obj.scale = size
    bpy.ops.object.transform_apply(scale=True)
    if mat:
        obj.data.materials.append(mat)
    return obj


def add_window_cutouts(parent_name: str, building: bpy.types.Object, rows: int, cols: int, mat_glass: bpy.types.Material) -> None:
    """Fake windows as dark recessed planes (cheap, no boolean)."""
    dims = building.dimensions
    sx, sy, sz = dims.x, dims.y, dims.z
    cx, cy, cz = building.location
    for r in range(rows):
        for c in range(cols):
            # Front face (−Y) and street face
            u = (c + 0.5) / cols - 0.5
            v = 0.25 + 0.55 * (r + 0.5) / rows
            wx = cx + u * sx * 0.7
            wz = cz - sz / 2 + v * sz
            bpy.ops.mesh.primitive_cube_add(size=1, location=(wx, cy - sy / 2 - 0.02, wz))
            win = bpy.context.active_object
            win.name = f"{parent_name}_win_{r}_{c}"
            win.scale = (sx * 0.12, 0.04, sz * 0.12)
            bpy.ops.object.transform_apply(scale=True)
            win.data.materials.append(mat_glass)


def build_mogadishu_building(
    name: str,
    loc: tuple[float, float, float],
    size: tuple[float, float, float],
    facade_mat: bpy.types.Material,
    roof_mat: bpy.types.Material,
    glass_mat: bpy.types.Material,
    accent_mat: bpy.types.Material,
) -> None:
    """Low-rise flat-roof building with parapet, door band, fake windows — low poly."""
    sx, sy, h = size
    x, y, _ = loc
    body = add_box(name, (sx / 2, sy / 2, h / 2), (x, y, h / 2), facade_mat)
    # Parapet / roof lip
    add_box(f"{name}_parapet", (sx / 2 + 0.12, sy / 2 + 0.12, 0.18), (x, y, h + 0.1), roof_mat)
    # Flat roof slab
    add_box(f"{name}_roof", (sx / 2 - 0.05, sy / 2 - 0.05, 0.08), (x, y, h + 0.02), roof_mat)
    # Ground-floor darker band
    add_box(f"{name}_plinth", (sx / 2 + 0.02, sy / 2 + 0.02, 0.55), (x, y, 0.55), accent_mat)
    # Door
    add_box(f"{name}_door", (0.55, 0.08, 1.0), (x, y - sy / 2 - 0.04, 1.05), make_material(f"{name}_door_mat", (0.25, 0.18, 0.12), 0.6))
    rows = 2 if h < 8 else 3
    cols = 3 if sx > 7 else 2
    add_window_cutouts(name, body, rows, cols, glass_mat)


def build_palm(name: str, loc: tuple[float, float], trunk_mat: bpy.types.Material, frond_mat: bpy.types.Material) -> None:
    """Cheap palm: tapered trunk + 5–6 angled frond planes (not a single cone)."""
    px, py = loc
    bpy.ops.mesh.primitive_cone_add(radius1=0.22, radius2=0.12, depth=5.0, location=(px, py, 2.5))
    trunk = bpy.context.active_object
    trunk.name = f"{name}_trunk"
    trunk.data.materials.append(trunk_mat)
    # Fronds as flat elongated cubes angled out
    for i in range(6):
        ang = i * (math.pi * 2 / 6)
        fx = px + math.cos(ang) * 0.35
        fy = py + math.sin(ang) * 0.35
        bpy.ops.mesh.primitive_cube_add(size=1, location=(fx, fy, 5.3))
        fr = bpy.context.active_object
        fr.name = f"{name}_frond_{i}"
        fr.scale = (0.15, 1.4, 0.05)
        fr.rotation_euler = (math.radians(25), 0.0, ang)
        bpy.ops.object.transform_apply(scale=True, rotation=False)
        fr.data.materials.append(frond_mat)
    # Crown center
    bpy.ops.mesh.primitive_uv_sphere_add(radius=0.35, location=(px, py, 5.1), segments=8, ring_count=6)
    crown = bpy.context.active_object
    crown.name = f"{name}_crown"
    crown.data.materials.append(frond_mat)


def build_environment(style: str = "full") -> None:
    road_mat = make_material(
        "Road", (0.18, 0.17, 0.16), 0.92, ASSETS / "textures" / "asphalt_02_diff_1k.jpg", 3.5, specular=0.15
    )
    sand_mat = make_material(
        "Sand", (0.62, 0.50, 0.32), 0.98, ASSETS / "textures" / "aerial_grass_rock_diff_1k.jpg", 10.0, specular=0.05
    )
    walk_mat = make_material(
        "Walk", (0.55, 0.50, 0.44), 0.85, ASSETS / "textures" / "concrete_floor_worn_001_diff_1k.jpg", 5.0, specular=0.2
    )
    curb_mat = make_material("Curb", (0.48, 0.45, 0.40), 0.75, specular=0.25)
    wall_mat = make_material("Wall", (0.78, 0.70, 0.55), 0.8)
    glass_mat = make_material("Glass", (0.15, 0.22, 0.28), 0.15, metallic=0.1, specular=0.7)
    roof_mat = make_material("Roof", (0.55, 0.50, 0.45), 0.85)
    accent_mat = make_material("Accent", (0.55, 0.42, 0.30), 0.75)
    facade_mats = [
        make_material("BldgWarm", (0.82, 0.72, 0.55), 0.72),
        make_material("BldgCream", (0.90, 0.86, 0.76), 0.68),
        make_material("BldgTan", (0.72, 0.58, 0.42), 0.72),
        make_material("BldgWhite", (0.92, 0.90, 0.85), 0.65),
        make_material("BldgPeach", (0.88, 0.70, 0.58), 0.7),
    ]
    mark_mat = make_material("Mark", (0.95, 0.93, 0.85), 0.35, specular=0.4)
    trunk_mat = make_material("Trunk", (0.38, 0.26, 0.14), 0.9)
    frond_mat = make_material("Frond", (0.22, 0.42, 0.16), 0.75)

    # Ground + road + sidewalks with curb
    add_box("Ground", (42, 62, 0.04), (0, 8, -0.06), sand_mat)
    add_box("Road", (7.2, 56, 0.07), (0, 8, 0.02), road_mat)
    # Raised sidewalks
    add_box("Sidewalk_L", (2.4, 56, 0.14), (-5.8, 8, 0.10), walk_mat)
    add_box("Sidewalk_R", (2.4, 56, 0.14), (5.8, 8, 0.10), walk_mat)
    # Curbs
    add_box("Curb_L", (0.18, 56, 0.22), (-3.55, 8, 0.12), curb_mat)
    add_box("Curb_R", (0.18, 56, 0.22), (3.55, 8, 0.12), curb_mat)
    # Sidewalk slab seams (cheap detail)
    for i, y in enumerate(range(-16, 40, 3)):
        add_box(f"Seam_L_{i}", (2.35, 0.04, 0.02), (-5.8, float(y), 0.18), curb_mat)
        add_box(f"Seam_R_{i}", (2.35, 0.04, 0.02), (5.8, float(y), 0.18), curb_mat)

    # Lane markings
    for i, y in enumerate(range(-18, 40, 4)):
        if i % 2 == 0:
            add_box(f"Dash_{i}", (0.12, 1.5, 0.015), (0.0, float(y), 0.10), mark_mat)
    add_box("Edge_L", (0.1, 56, 0.015), (-3.35, 8, 0.10), mark_mat)
    add_box("Edge_R", (0.1, 56, 0.015), (3.35, 8, 0.10), mark_mat)

    # Compound walls with pillars
    for i, y in enumerate(range(-14, 34, 7)):
        add_box(f"Wall_L_{i}", (0.22, 6.2, 2.3), (-7.4, float(y), 1.15), wall_mat)
        add_box(f"Wall_R_{i}", (0.22, 6.2, 2.3), (7.4, float(y), 1.15), wall_mat)
        add_box(f"Pillar_L_{i}", (0.35, 0.35, 2.6), (-7.4, float(y) + 3.2, 1.3), wall_mat)
        add_box(f"Pillar_R_{i}", (0.35, 0.35, 2.6), (7.4, float(y) + 3.2, 1.3), wall_mat)

    # Buildings — closer to street so they read in CCTV frame
    buildings = [
        (-11.5, -6, 8.5, 7, 7.5, 0),
        (-12.0, 4, 7.5, 8, 9.0, 1),
        (-11.0, 14, 9.0, 6.5, 6.5, 2),
        (-12.5, 24, 8.0, 7, 8.5, 3),
        (11.5, -4, 7.5, 7, 8.0, 4),
        (12.0, 6, 8.5, 6.5, 10.0, 0),
        (11.0, 16, 9.0, 7.5, 7.0, 1),
        (12.5, 26, 7.5, 6, 9.0, 2),
    ]
    if style == "market":
        # Slightly denser / shorter
        buildings = buildings[:6] + [(-10.5, 32, 6, 5, 5.5, 4), (10.5, 32, 6, 5, 5.5, 3)]
    for i, (bx, by, sx, sy, h, mi) in enumerate(buildings):
        build_mogadishu_building(
            f"Bldg_{i}",
            (bx, by, 0),
            (sx, sy, h),
            facade_mats[mi % len(facade_mats)],
            roof_mat,
            glass_mat,
            accent_mat,
        )

    # Palms along sidewalks
    for i, (px, py) in enumerate([(-6.6, -5), (-6.8, 5), (-6.5, 15), (-6.7, 25), (6.6, -3), (6.8, 7), (6.5, 17), (6.7, 27)]):
        build_palm(f"Palm_{i}", (px, py), trunk_mat, frond_mat)

    # Dusty shoulder strips
    add_box("Shoulder_L", (1.2, 56, 0.03), (-4.5, 8, 0.04), sand_mat)
    add_box("Shoulder_R", (1.2, 56, 0.03), (4.5, 8, 0.04), sand_mat)

    setup_world_and_sun()


def setup_world_and_sun() -> None:
    """Warm East African daylight + mild atmospheric haze via world strength."""
    world = bpy.data.worlds.new("World")
    bpy.context.scene.world = world
    world.use_nodes = True
    nt = world.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputWorld")
    bg = nt.nodes.new("ShaderNodeBackground")
    bg.inputs["Strength"].default_value = 0.7
    hdri = ASSETS / "hdri" / "kloppenheim_06_puresky_1k.hdr"
    if hdri.is_file():
        env = nt.nodes.new("ShaderNodeTexEnvironment")
        env.image = bpy.data.images.load(str(hdri))
        mapn = nt.nodes.new("ShaderNodeMapping")
        mapn.inputs["Rotation"].default_value[2] = math.radians(40)
        coord = nt.nodes.new("ShaderNodeTexCoord")
        # Warm tint
        mix = nt.nodes.new("ShaderNodeMixRGB")
        mix.blend_type = "MULTIPLY"
        mix.inputs["Fac"].default_value = 0.2
        mix.inputs[2].default_value = (1.0, 0.92, 0.78, 1.0)
        nt.links.new(coord.outputs["Generated"], mapn.inputs["Vector"])
        nt.links.new(mapn.outputs["Vector"], env.inputs["Vector"])
        nt.links.new(env.outputs["Color"], mix.inputs[1])
        nt.links.new(mix.outputs["Color"], bg.inputs["Color"])
    else:
        bg.inputs["Color"].default_value = (0.55, 0.68, 0.90, 1.0)
        print("WARN: HDRI missing")
    nt.links.new(bg.outputs["Background"], out.inputs["Surface"])

    bpy.ops.object.light_add(type="SUN", location=(12, -10, 22))
    sun = bpy.context.active_object
    sun.name = "Sun"
    sun.data.energy = 4.0
    sun.data.angle = math.radians(4.5)  # soft shadows
    sun.data.color = (1.0, 0.94, 0.82)  # warm
    sun.rotation_euler = (math.radians(52), math.radians(12), math.radians(-40))


def _ensure_plate_image(text: str) -> bpy.types.Image:
    path = ASSETS / "plates" / f"{text}.png"
    if path.is_file():
        return bpy.data.images.load(str(path))
    img = bpy.data.images.new(text, 640, 220)
    img.pixels = [0.95, 0.94, 0.90, 1.0] * (640 * 220)
    path.parent.mkdir(parents=True, exist_ok=True)
    img.filepath_raw = str(path)
    img.file_format = "PNG"
    img.save()
    print(f"WARN: blank plate for {text}")
    return img


def make_wheel(parent: bpy.types.Object, name: str, loc: tuple[float, float, float], radius: float = 0.32) -> bpy.types.Object:
    bpy.ops.mesh.primitive_cylinder_add(radius=radius, depth=0.2, location=parent.location, vertices=16)
    w = bpy.context.active_object
    w.name = name
    w.rotation_euler[1] = math.radians(90)
    w.location = Vector(parent.location) + Vector(loc)
    mat = make_material(f"{name}_mat", (0.06, 0.06, 0.06), 0.9)
    w.data.materials.append(mat)
    # Hub
    bpy.ops.mesh.primitive_cylinder_add(radius=radius * 0.35, depth=0.22, location=w.location, vertices=10)
    hub = bpy.context.active_object
    hub.name = f"{name}_hub"
    hub.rotation_euler[1] = math.radians(90)
    hub.data.materials.append(make_material(f"{name}_hub_mat", (0.45, 0.45, 0.48), 0.4, metallic=0.5))
    hub.parent = w
    hub.matrix_parent_inverse = w.matrix_world.inverted()
    w.parent = parent
    w.matrix_parent_inverse = parent.matrix_world.inverted()
    return w


def attach_plate(root: bpy.types.Object, name: str, plate_text: str, y_back: float, z: float = 0.55) -> None:
    plate_img = _ensure_plate_image(plate_text)
    bpy.ops.mesh.primitive_plane_add(size=1, location=(0, y_back, z))
    plate = bpy.context.active_object
    plate.name = f"{name}_plate"
    plate.scale = (0.48, 0.17, 1.0)
    plate.rotation_euler[0] = math.radians(90)
    bpy.ops.object.transform_apply(scale=True, rotation=True)
    pmat = bpy.data.materials.new(f"{name}_plate_mat")
    pmat.use_nodes = True
    nt = pmat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Roughness"].default_value = 0.45
    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.image = plate_img
    nt.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    plate.data.materials.append(pmat)
    plate.parent = root
    plate.matrix_parent_inverse = root.matrix_world.inverted()


def build_procedural_vehicle(kind: str, name: str, plate_text: str) -> tuple[bpy.types.Object, list[bpy.types.Object]]:
    """Improved low-poly vehicles — still cheap, more readable silhouettes."""
    colors = {
        "sedan": (0.12, 0.28, 0.48),
        "minibus": (0.88, 0.78, 0.18),
        "bajaj": (0.08, 0.55, 0.32),
        "motorbike": (0.18, 0.18, 0.20),
        "pickup": (0.52, 0.12, 0.10),
    }
    body_mat = make_material(f"{name}_body", colors[kind], 0.38, metallic=0.15, specular=0.55)
    glass_mat = make_material(f"{name}_glass", (0.2, 0.28, 0.35), 0.12, metallic=0.05, specular=0.8)
    chrome = make_material(f"{name}_chrome", (0.55, 0.55, 0.58), 0.25, metallic=0.7, specular=0.8)

    wheels: list[bpy.types.Object] = []

    if kind == "sedan":
        bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0, 0.55))
        root = bpy.context.active_object
        root.name = name
        root.scale = (0.9, 2.1, 0.45)
        bpy.ops.object.transform_apply(scale=True)
        root.data.materials.append(body_mat)
        # Cabin
        bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0.15, 1.15))
        cabin = bpy.context.active_object
        cabin.scale = (0.82, 1.15, 0.4)
        bpy.ops.object.transform_apply(scale=True)
        cabin.data.materials.append(body_mat)
        cabin.parent = root
        cabin.matrix_parent_inverse = root.matrix_world.inverted()
        # Windshield
        bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0.85, 1.2))
        ws = bpy.context.active_object
        ws.scale = (0.78, 0.08, 0.32)
        bpy.ops.object.transform_apply(scale=True)
        ws.data.materials.append(glass_mat)
        ws.parent = root
        ws.matrix_parent_inverse = root.matrix_world.inverted()
        for i, wl in enumerate([(-0.78, 1.25, 0.32), (0.78, 1.25, 0.32), (-0.78, -1.25, 0.32), (0.78, -1.25, 0.32)]):
            wheels.append(make_wheel(root, f"{name}_w{i}", wl, 0.33))
        attach_plate(root, name, plate_text, -2.15, 0.5)

    elif kind == "minibus":
        bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0, 1.1))
        root = bpy.context.active_object
        root.name = name
        root.scale = (1.05, 2.6, 1.05)
        bpy.ops.object.transform_apply(scale=True)
        root.data.materials.append(body_mat)
        # Window band
        bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0.1, 1.55))
        band = bpy.context.active_object
        band.scale = (1.06, 2.3, 0.35)
        bpy.ops.object.transform_apply(scale=True)
        band.data.materials.append(glass_mat)
        band.parent = root
        band.matrix_parent_inverse = root.matrix_world.inverted()
        for i, wl in enumerate([(-0.9, 1.6, 0.38), (0.9, 1.6, 0.38), (-0.9, -1.55, 0.38), (0.9, -1.55, 0.38)]):
            wheels.append(make_wheel(root, f"{name}_w{i}", wl, 0.38))
        attach_plate(root, name, plate_text, -2.65, 0.55)

    elif kind == "bajaj":
        # Tuk-tuk: cabin + open rear canopy silhouette
        bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0.2, 0.85))
        root = bpy.context.active_object
        root.name = name
        root.scale = (0.7, 1.1, 0.75)
        bpy.ops.object.transform_apply(scale=True)
        root.data.materials.append(body_mat)
        bpy.ops.mesh.primitive_cube_add(size=1, location=(0, -0.55, 1.15))
        canopy = bpy.context.active_object
        canopy.scale = (0.72, 0.55, 0.55)
        bpy.ops.object.transform_apply(scale=True)
        canopy.data.materials.append(make_material(f"{name}_canopy", (0.95, 0.95, 0.92), 0.5))
        canopy.parent = root
        canopy.matrix_parent_inverse = root.matrix_world.inverted()
        # Nose
        bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0.95, 0.7))
        nose = bpy.context.active_object
        nose.scale = (0.55, 0.35, 0.45)
        bpy.ops.object.transform_apply(scale=True)
        nose.data.materials.append(body_mat)
        nose.parent = root
        nose.matrix_parent_inverse = root.matrix_world.inverted()
        for i, wl in enumerate([(-0.55, 0.55, 0.28), (0.55, 0.55, 0.28), (0.0, -0.85, 0.28)]):
            wheels.append(make_wheel(root, f"{name}_w{i}", wl, 0.26))
        attach_plate(root, name, plate_text, -1.2, 0.45)

    elif kind == "motorbike":
        bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0, 0.55))
        root = bpy.context.active_object
        root.name = name
        root.scale = (0.28, 0.85, 0.35)
        bpy.ops.object.transform_apply(scale=True)
        root.data.materials.append(body_mat)
        bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0.15, 0.95))
        tank = bpy.context.active_object
        tank.scale = (0.22, 0.4, 0.2)
        bpy.ops.object.transform_apply(scale=True)
        tank.data.materials.append(body_mat)
        tank.parent = root
        tank.matrix_parent_inverse = root.matrix_world.inverted()
        # Rider block (silhouette)
        bpy.ops.mesh.primitive_cube_add(size=1, location=(0, -0.05, 1.25))
        rider = bpy.context.active_object
        rider.scale = (0.25, 0.25, 0.4)
        bpy.ops.object.transform_apply(scale=True)
        rider.data.materials.append(make_material(f"{name}_rider", (0.1, 0.1, 0.12), 0.7))
        rider.parent = root
        rider.matrix_parent_inverse = root.matrix_world.inverted()
        for i, wl in enumerate([(0.0, 0.7, 0.28), (0.0, -0.7, 0.28)]):
            wheels.append(make_wheel(root, f"{name}_w{i}", wl, 0.28))
        attach_plate(root, name, plate_text, -0.95, 0.4)

    else:  # pickup
        bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0.5, 0.7))
        root = bpy.context.active_object
        root.name = name
        root.scale = (0.95, 1.1, 0.55)
        bpy.ops.object.transform_apply(scale=True)
        root.data.materials.append(body_mat)
        # Cabin
        bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0.85, 1.35))
        cabin = bpy.context.active_object
        cabin.scale = (0.9, 0.7, 0.45)
        bpy.ops.object.transform_apply(scale=True)
        cabin.data.materials.append(body_mat)
        cabin.parent = root
        cabin.matrix_parent_inverse = root.matrix_world.inverted()
        # Bed
        bpy.ops.mesh.primitive_cube_add(size=1, location=(0, -0.9, 0.85))
        bed = bpy.context.active_object
        bed.scale = (0.92, 1.15, 0.35)
        bpy.ops.object.transform_apply(scale=True)
        bed.data.materials.append(make_material(f"{name}_bed", (0.35, 0.35, 0.36), 0.6, metallic=0.3))
        bed.parent = root
        bed.matrix_parent_inverse = root.matrix_world.inverted()
        for i, wl in enumerate([(-0.85, 1.35, 0.35), (0.85, 1.35, 0.35), (-0.85, -1.35, 0.35), (0.85, -1.35, 0.35)]):
            wheels.append(make_wheel(root, f"{name}_w{i}", wl, 0.36))
        attach_plate(root, name, plate_text, -2.15, 0.5)

    # Bumper hint
    bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 2.0 if kind != "motorbike" else 0.9, 0.35))
    bump = bpy.context.active_object
    bump.name = f"{name}_bump"
    bump.scale = (0.7 if kind != "motorbike" else 0.2, 0.08, 0.12)
    bpy.ops.object.transform_apply(scale=True)
    bump.data.materials.append(chrome)
    bump.parent = root
    bump.matrix_parent_inverse = root.matrix_world.inverted()

    root["plate_text"] = plate_text
    root["vehicle_kind"] = kind
    return root, wheels


def animate_fleet(camera_id: str, seconds: float, max_vehicles: int = 0) -> list[dict]:
    scene = bpy.context.scene
    scene.render.fps = FPS
    total_frames = max(1, int(seconds * FPS))
    scene.frame_start = 1
    scene.frame_end = total_frames

    mix = list(CAMERAS[camera_id]["vehicle_mix"])
    if max_vehicles and max_vehicles > 0:
        mix = mix[:max_vehicles]
    meta: list[dict] = []
    north_y = -28.0
    south_y = 38.0
    for i, kind in enumerate(mix):
        plate = PLATE_TEXTS[i % len(PLATE_TEXTS)]
        name = f"veh_{i:02d}_{kind}"
        root, wheels = build_procedural_vehicle(kind, name, plate)
        print(f"Built procedural {name}")

        if i % 2 == 0:
            lane = "northbound"
            x = LANE_X[lane]
            y0 = north_y
            north_y += SAFE_GAP_M + (2.0 if kind == "minibus" else 0.0)
            heading = 0.0
            direction = 1.0
        else:
            lane = "southbound"
            x = LANE_X[lane]
            y0 = south_y
            south_y -= SAFE_GAP_M + (2.0 if kind == "minibus" else 0.0)
            heading = math.radians(180)
            direction = -1.0

        v_cruise = 8.5 + (i % 3) * 0.8
        root.rotation_euler[2] = heading
        root.location = (x, y0, 0.0)

        for f in range(1, total_frames + 1):
            t = (f - 1) / FPS
            if t < 3.0:
                dist = 0.5 * v_cruise * (t * t / 3.0)
            else:
                dist = 0.5 * v_cruise * 3.0 + v_cruise * (t - 3.0)
            y = y0 + direction * dist
            root.location = (x, y, 0.0)
            root.keyframe_insert(data_path="location", frame=f)
            root.keyframe_insert(data_path="rotation_euler", frame=f)
            ang = direction * (dist / 0.35)
            for w in wheels:
                w.rotation_euler[0] = ang
                w.keyframe_insert(data_path="rotation_euler", frame=f)

        meta.append({"id": name, "kind": kind, "plate": plate, "lane": lane, "object": root.name})
    return meta


def setup_cctv_camera(camera_id: str) -> bpy.types.Object:
    cfg = CAMERAS[camera_id]
    loc = Vector(cfg["location"])
    look = Vector(cfg["look_at"])
    bpy.ops.object.camera_add(location=loc)
    cam = bpy.context.active_object
    cam.name = f"CCTV_{cfg['id']}"
    direction = look - loc
    yaw = math.atan2(direction.x, direction.y)
    # Blender camera faces -Z; X = 90+pitch, Y(roll)=0, Z=yaw
    cam.rotation_mode = "XYZ"
    cam.rotation_euler = (
        math.radians(90.0 + cfg["pitch_deg"]),
        0.0,  # roll exactly 0
        yaw,
    )
    cam.data.lens = float(cfg["lens_mm"])
    cam.data.sensor_width = 36.0
    cam.data.clip_start = 0.3
    cam.data.clip_end = 250.0
    bpy.context.scene.camera = cam
    pole_mat = make_material("Pole", (0.28, 0.28, 0.30), 0.55, metallic=0.4)
    add_box(f"Pole_{camera_id}", (0.12, 0.12, loc.z / 2), (loc.x, loc.y, loc.z / 2), pole_mat)
    return cam


def setup_compositor_cctv_look() -> None:
    """Milder CCTV look — less barrel, lighter vignette."""
    scene = bpy.context.scene
    scene.use_nodes = True
    tree = scene.node_tree
    tree.nodes.clear()
    links = tree.links

    rl = tree.nodes.new("CompositorNodeRLayers")
    dist = tree.nodes.new("CompositorNodeLensdist")
    dist.inputs["Distort"].default_value = 0.035  # was 0.08
    dist.inputs["Dispersion"].default_value = 0.004

    bright = tree.nodes.new("CompositorNodeBrightContrast")
    bright.inputs["Contrast"].default_value = -0.06
    bright.inputs["Bright"].default_value = 0.01

    soft = tree.nodes.new("CompositorNodeBlur")
    soft.filter_type = "GAUSS"
    soft.size_x = 1
    soft.size_y = 1

    ellipse = tree.nodes.new("CompositorNodeEllipseMask")
    ellipse.width = 0.98
    ellipse.height = 0.92
    blur_v = tree.nodes.new("CompositorNodeBlur")
    blur_v.filter_type = "GAUSS"
    blur_v.size_x = 40
    blur_v.size_y = 40
    mix_v = tree.nodes.new("CompositorNodeMixRGB")
    mix_v.blend_type = "MULTIPLY"
    mix_v.inputs[2].default_value = (0.35, 0.35, 0.35, 1.0)  # lighter darkening

    # Use blurred mask as factor with low strength via second mix
    fac_mix = tree.nodes.new("CompositorNodeMixRGB")
    fac_mix.blend_type = "MIX"
    fac_mix.inputs["Fac"].default_value = 0.28  # was ~0.55

    comp = tree.nodes.new("CompositorNodeComposite")

    links.new(rl.outputs["Image"], dist.inputs["Image"])
    links.new(dist.outputs["Image"], bright.inputs["Image"])
    links.new(bright.outputs["Image"], soft.inputs["Image"])
    links.new(ellipse.outputs["Mask"], blur_v.inputs["Image"])
    links.new(soft.outputs["Image"], mix_v.inputs[1])
    links.new(blur_v.outputs["Image"], mix_v.inputs["Fac"])
    links.new(soft.outputs["Image"], fac_mix.inputs[1])
    links.new(mix_v.outputs["Image"], fac_mix.inputs[2])
    links.new(fac_mix.outputs["Image"], comp.inputs["Image"])

    # Softness only in compositor — Cycles motion blur OFF (cost cut)
    scene.render.use_motion_blur = False


def configure_cycles(samples: int, res_x: int | None = None, res_y: int | None = None, fps: int | None = None) -> None:
    global RES_X, RES_Y, FPS
    if res_x:
        RES_X = res_x
    if res_y:
        RES_Y = res_y
    if fps:
        FPS = fps
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = samples
    scene.cycles.use_denoising = True
    scene.cycles.denoiser = "OPENIMAGEDENOISE"
    scene.cycles.preview_samples = samples
    scene.cycles.use_adaptive_sampling = True
    scene.cycles.adaptive_threshold = 0.02
    scene.cycles.adaptive_min_samples = 4
    scene.cycles.max_bounces = 4
    scene.cycles.diffuse_bounces = 2
    scene.cycles.glossy_bounces = 2
    scene.cycles.transmission_bounces = 2
    scene.cycles.transparent_max_bounces = 4
    scene.cycles.volume_bounces = 0
    scene.cycles.caustics_reflective = False
    scene.cycles.caustics_refractive = False
    try:
        scene.render.use_persistent_data = True
    except Exception:  # noqa: BLE001
        pass
    scene.render.resolution_x = RES_X
    scene.render.resolution_y = RES_Y
    scene.render.resolution_percentage = 100
    scene.render.fps = FPS
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGB"
    scene.render.threads_mode = "AUTO"
    scene.render.use_motion_blur = False
    try:
        scene.cycles.tile_size = 64
    except Exception:  # noqa: BLE001
        pass


def project_bbox(obj: bpy.types.Object, scene: bpy.types.Scene, cam: bpy.types.Object) -> dict | None:
    mat = obj.matrix_world
    coords = [mat @ Vector(c) for c in obj.bound_box]
    xs, ys = [], []
    for co in coords:
        ndc = bpy_extras.object_utils.world_to_camera_view(scene, cam, co)
        if ndc.z <= 0:
            continue
        xs.append(ndc.x)
        ys.append(ndc.y)
    if not xs:
        return None
    x0, x1 = max(0.0, min(xs)), min(1.0, max(xs))
    y0, y1 = max(0.0, min(ys)), min(1.0, max(ys))
    top = 1.0 - y1
    bottom = 1.0 - y0
    w, h = x1 - x0, bottom - top
    if w <= 0 or h <= 0:
        return None
    return {"x": x0, "y": top, "w": w, "h": h}


def export_ground_truth(camera_id: str, vehicle_meta: list[dict], out_path: Path) -> None:
    scene = bpy.context.scene
    cam = scene.camera
    frames = []
    for f in range(scene.frame_start, scene.frame_end + 1):
        scene.frame_set(f)
        vehicles = []
        for m in vehicle_meta:
            obj = bpy.data.objects.get(m["object"])
            if not obj:
                continue
            bb = project_bbox(obj, scene, cam)
            if not bb:
                continue
            vehicles.append({"id": m["id"], "plate": m["plate"], "kind": m["kind"], "bbox": bb})
        frames.append({"frame": f, "time_s": (f - 1) / FPS, "vehicles": vehicles})
    payload = {
        "camera_id": camera_id,
        "camera_label": CAMERAS[camera_id]["id"],
        "camera_name": CAMERAS[camera_id]["name"],
        "resolution": [RES_X, RES_Y],
        "fps": FPS,
        "frames": frames,
    }
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    print(f"Wrote ground truth {out_path}")


def export_camera_config() -> None:
    """Phase 4 — write camera presets for review (no render)."""
    OUT.mkdir(parents=True, exist_ok=True)
    payload = {
        "cameras": [
            {
                "key": k,
                "id": v["id"],
                "name": v["name"],
                "district": v["district"],
                "location_m": list(v["location"]),
                "look_at_m": list(v["look_at"]),
                "pitch_deg": v["pitch_deg"],
                "roll_deg": 0.0,
                "lens_mm": v["lens_mm"],
                "vehicle_mix": v["vehicle_mix"],
                "visible_buildings": v["visible_buildings"],
            }
            for k, v in CAMERAS.items()
        ]
    }
    path = OUT / "cameras.json"
    path.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    print(f"Wrote {path}")


def build_all(camera_id: str, seconds: float, max_vehicles: int = 0) -> list[dict]:
    clear_scene()
    style = CAMERAS[camera_id].get("visible_buildings", "full")
    build_environment(style=style)
    meta = animate_fleet(camera_id, seconds, max_vehicles=max_vehicles)
    setup_cctv_camera(camera_id)
    setup_compositor_cctv_look()
    return meta


def render_test_frame(camera_id: str, samples: int, out_png: Path) -> float:
    meta = build_all(camera_id, seconds=2.0)
    configure_cycles(samples, 1280, 720, 25)
    scene = bpy.context.scene
    scene.frame_set(15)
    out_png.parent.mkdir(parents=True, exist_ok=True)
    scene.render.filepath = str(out_png)
    t0 = time.perf_counter()
    bpy.ops.render.render(write_still=True)
    dt = time.perf_counter() - t0
    export_ground_truth(camera_id, meta, OUT / f"{camera_id}_test_gt_v2.json")
    export_camera_config()
    log = {
        "mode": "test_frame",
        "version": "v2",
        "camera_id": camera_id,
        "samples": samples,
        "resolution": [RES_X, RES_Y],
        "device": "CPU",
        "render_seconds": round(dt, 2),
        "png": str(out_png),
    }
    (OUT / "test_frame_v2_report.json").write_text(json.dumps(log, indent=2), encoding="utf-8")
    print(json.dumps(log, indent=2))
    return dt


def _frame_path(frames_dir: Path, f: int) -> Path:
    return frames_dir / f"frame_{f:04d}.png"


def render_clip(
    camera_id: str,
    seconds: float,
    samples: int,
    res_x: int,
    res_y: int,
    fps: int,
    max_frames: int = 0,
    max_vehicles: int = 0,
    time_only: int = 0,
) -> dict:
    global FPS
    FPS = fps
    meta = build_all(camera_id, seconds, max_vehicles=max_vehicles)
    configure_cycles(samples, res_x, res_y, fps)
    scene = bpy.context.scene
    frames_dir = OUT / camera_id / "frames"
    frames_dir.mkdir(parents=True, exist_ok=True)

    total = scene.frame_end
    per_frame: list[float] = []
    rendered = 0
    skipped = 0
    t_all = time.perf_counter()

    for f in range(scene.frame_start, total + 1):
        out_f = _frame_path(frames_dir, f)
        if out_f.is_file() and out_f.stat().st_size > 1000:
            skipped += 1
            if time_only:
                # timing mode wants fresh renders
                pass
            else:
                continue
        if time_only and rendered >= time_only:
            break
        if max_frames and rendered >= max_frames:
            break
        scene.frame_set(f)
        scene.render.filepath = str(out_f.with_suffix(""))  # Blender adds .png
        # Force exact path without double extension quirks
        scene.render.filepath = str(frames_dir / f"frame_{f:04d}")
        t0 = time.perf_counter()
        bpy.ops.render.render(write_still=True)
        dt = time.perf_counter() - t0
        per_frame.append(dt)
        rendered += 1
        avg = sum(per_frame) / len(per_frame)
        print(f"FRAME {f}/{total} sec={dt:.2f} avg={avg:.2f} rendered={rendered} skipped={skipped}")
        if time_only and rendered >= time_only:
            break

    wall = time.perf_counter() - t_all
    avg = sum(per_frame) / len(per_frame) if per_frame else 0.0
    remaining = max(0, total - skipped - rendered) if not time_only else max(0, total - time_only)
    # For resume: count existing
    existing = sum(1 for i in range(1, total + 1) if _frame_path(frames_dir, i).is_file())
    still_needed = max(0, total - existing) if not time_only else max(0, total - time_only)
    estimate_total_s = avg * total if avg else None
    estimate_remaining_s = avg * still_needed if avg else None

    report = {
        "camera_id": camera_id,
        "camera_label": CAMERAS[camera_id]["id"],
        "seconds": seconds,
        "fps_render": fps,
        "frames_total": total,
        "samples": samples,
        "resolution": [res_x, res_y],
        "max_vehicles": max_vehicles or len(CAMERAS[camera_id]["vehicle_mix"]),
        "timed_frames": len(per_frame),
        "seconds_per_frame": [round(x, 2) for x in per_frame],
        "seconds_per_frame_avg": round(avg, 2),
        "wall_seconds_this_run": round(wall, 1),
        "frames_existing": existing,
        "frames_still_needed": still_needed,
        "estimate_full_clip_seconds": round(estimate_total_s, 1) if estimate_total_s else None,
        "estimate_full_clip_hours": round(estimate_total_s / 3600, 2) if estimate_total_s else None,
        "estimate_remaining_seconds": round(estimate_remaining_s, 1) if estimate_remaining_s else None,
        "frames_dir": str(frames_dir),
    }
    report_path = OUT / camera_id / ("timing_report.json" if time_only else "render_progress.json")
    report_path.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps(report, indent=2))

    if not time_only and existing >= total:
        export_ground_truth(camera_id, meta, OUT / camera_id / "ground_truth.json")
        # also copy GT next to web output later
        print("All frames present — ground_truth exported")
    elif not time_only:
        # Export GT even mid-run so detection can wait; final GT matches animation
        export_ground_truth(camera_id, meta, OUT / camera_id / "ground_truth.json")

    return report


def main() -> None:
    args = _parse_args(sys.argv)
    OUT.mkdir(parents=True, exist_ok=True)
    samples = args.samples or (SAMPLES_TEST if args.mode == "test_frame" else SAMPLES_CLIP)
    if args.mode == "test_frame":
        out_png = Path(args.out) if args.out else OUT / "test_frame_v2.png"
        dt = render_test_frame(args.camera, samples, out_png)
        print(f"TEST_FRAME_V2_DONE seconds={dt:.2f} path={out_png}")
    elif args.mode in ("clip", "time_frames"):
        report = render_clip(
            args.camera,
            args.seconds,
            samples,
            args.res_x,
            args.res_y,
            args.fps,
            max_frames=args.max_frames,
            max_vehicles=args.max_vehicles,
            time_only=args.time_n if args.mode == "time_frames" else 0,
        )
        print("CLIP_TIMING_DONE" if args.mode == "time_frames" else "CLIP_RENDER_DONE", report.get("seconds_per_frame_avg"))
    elif args.mode == "bake_only":
        global FPS
        FPS = args.fps
        meta = build_all(args.camera, args.seconds, max_vehicles=args.max_vehicles)
        export_camera_config()
        blend = OUT / f"{args.camera}_v2.blend"
        bpy.ops.wm.save_as_mainfile(filepath=str(blend))
        export_ground_truth(args.camera, meta, OUT / args.camera / "ground_truth.json")
        print(f"Saved {blend}")


if __name__ == "__main__":
    main()
