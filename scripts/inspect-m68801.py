import json
from pathlib import Path

p = Path(r"d:\govtech\data\object-store\videos\vscn-b716cec8-0913-4fde-a483-f80338c95c9d\tracks.json")
d = json.loads(p.read_text(encoding="utf-8"))
t = next(x for x in d["tracks"] if x["track_id"] == 41)
for f in t["frames"]:
    b = f.get("bbox_raw") or f["bbox"]
    print(
        f"t={f['time_s']:5.1f} area={b['w']*b['h']:.3f} "
        f"x={b['x']:.3f} w={b['w']:.3f} conf={f.get('confidence')}"
    )
print("evidence", json.dumps(t.get("plate_evidence"), indent=2))
print("cands", t.get("ocr_candidates"))
