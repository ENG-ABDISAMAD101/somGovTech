"""Inspect real CARLA geometry for plate placement (no OCR, no GT). Run on Colab with CARLA 0.9.15 up."""
import carla, json, time

c = carla.Client("127.0.0.1", 2000)
c.set_timeout(30)
print("SERVER", c.get_server_version(), "CLIENT", c.get_client_version())
w = c.get_world()
bpl = w.get_blueprint_library()

print("=== STATIC PROPS (extent in metres, half-size) ===")
for bp in bpl.filter("static.prop.*"):
    print("PROP", bp.id)

print("=== VEHICLE EXTENTS ===")
vbps = [b for b in bpl.filter("vehicle.*") if int(b.get_attribute("number_of_wheels").as_int()) == 4]
sp = w.get_map().get_spawn_points()
probe_sp = sp[0]
for i, bp in enumerate(vbps[:12]):
    t = carla.Transform(carla.Location(probe_sp.location.x + 300 + i * 12, probe_sp.location.y, probe_sp.location.z + 2), carla.Rotation())
    try:
        v = w.spawn_actor(bp, t)
        e = v.bounding_box.extent
        loc = v.bounding_box.location
        print("VEH", bp.id, "extent", round(e.x, 3), round(e.y, 3), round(e.z, 3), "bbox_loc", round(loc.x, 3), round(loc.y, 3), round(loc.z, 3))
        v.destroy()
    except Exception as ex:
        print("VEH_FAIL", bp.id, ex)

print("=== PROP EXTENTS (spawn at far location, read bbox, destroy) ===")
for bp in bpl.filter("static.prop.*"):
    try:
        p = w.spawn_actor(bp, carla.Transform(carla.Location(probe_sp.location.x + 500, probe_sp.location.y + 500, probe_sp.location.z + 3), carla.Rotation()))
        e = p.bounding_box.extent
        print("PROPBOX", bp.id, round(e.x * 2, 3), round(e.y * 2, 3), round(e.z * 2, 3), "(full size m: x,y,z)")
        p.destroy()
    except Exception as ex:
        print("PROP_FAIL", bp.id, str(ex)[:120])
print("PROBE_DONE")
