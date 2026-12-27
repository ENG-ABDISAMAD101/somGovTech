# SOMGOV — Somali license plate asset (MOG-1234)

**Status: this is our own plate model. It is NOT the official CARLA `LicensePlate.rar` asset.**
The official download failed (see the report). Nothing here was substituted for it silently.

## Files
- `make_plate_texture.py` — renders `T_SomaliLicensePlate.png` (1160×480, 2.4167:1 = 29 cm × 12 cm) with text `MOG-1234`.
- `make_somali_plate.py` — Blender Python: builds the thin plate body (29 × 4 × 12 mm), UVs on the front face, material with the texture, four mounting bolts; exports FBX and `.blend`; re-imports the FBX to check it; renders a front preview.

## Geometry (metres)
- Body: 0.29 (X, width) × 0.004 (Y, thickness) × 0.12 (Z, height).
- Front face normal: −Y (faces a camera placed at −Y).
- Bolts: 4 cylinders, radius 6.5 mm, depth 3 mm, on the front face near the corners.

## Build
    python make_plate_texture.py <out_dir>
    blender --background --python make_somali_plate.py -- <out_dir> <out_dir>/T_SomaliLicensePlate.png

## Output names
- `SM_SomaliLicensePlate.fbx`
- `T_SomaliLicensePlate.png`
- `SomaliLicensePlate.blend`
- `preview_front_render.png`

## What this asset is NOT
- It is not CARLA-integrated. The CARLA 0.9.15 packaged runtime has no way to load a custom mesh; see the feasibility notes in the report.
- It is not a real registry record. Every use must be labelled `source: simulated`.
- It must never be fed as ground truth into OCR; OCR must read the RGB crop only.
