"""Export the existing Somali plate (from SomaliLicensePlate.blend) to PLY and GLB for runtime tests.
Run: blender --background <blend> --python export_plate_ply_glb.py -- <out_dir>
Reports dimensions and UV presence so the export can be checked before CARLA sees it.
"""
import bpy
import sys
from pathlib import Path

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
OUT = Path(argv[0]) if argv else Path("out")
OUT.mkdir(parents=True, exist_ok=True)

obj = bpy.data.objects.get("SM_SomaliLicensePlate")
assert obj is not None, "SM_SomaliLicensePlate not found in blend"
bpy.ops.object.select_all(action="DESELECT")
obj.select_set(True)
bpy.context.view_layer.objects.active = obj
print("DIMS", [round(v, 5) for v in obj.dimensions])
print("UV_LAYERS", [u.name for u in obj.data.uv_layers])
print("MATERIALS", [s.material.name if s.material else None for s in obj.material_slots])

ply = OUT / "SM_SomaliLicensePlate.ply"
try:
    bpy.ops.wm.ply_export(filepath=str(ply), export_selected_objects=True, apply_modifiers=True)
    print("PLY_OK", ply, ply.stat().st_size)
except Exception as exc:  # noqa: BLE001
    print("PLY_FAIL", str(exc)[:200])

glb = OUT / "SM_SomaliLicensePlate.glb"
try:
    bpy.ops.export_scene.gltf(filepath=str(glb), export_format="GLB", use_selection=True, export_apply=True)
    print("GLB_OK", glb, glb.stat().st_size)
except Exception as exc:  # noqa: BLE001
    print("GLB_FAIL", str(exc)[:200])
