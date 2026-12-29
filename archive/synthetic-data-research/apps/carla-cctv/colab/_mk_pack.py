import zipfile, pathlib
here = pathlib.Path(__file__).parent; root = here.parent
z = zipfile.ZipFile(here/"somgov_pack.zip", "w", zipfile.ZIP_DEFLATED)
for p in (root/"carla_cctv").glob("*.py"): z.write(p, f"carla_cctv/{p.name}")
for n in ("phase4_mini.py", "phase9_bench_live.py"): z.write(here/n, n)
for p in (here/"deploy").iterdir(): z.write(p, f"deploy/{p.name}")
z.close(); print("pack ok")
