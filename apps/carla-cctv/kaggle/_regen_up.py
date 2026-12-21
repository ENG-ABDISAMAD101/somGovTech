from pathlib import Path

b = Path(__file__).with_name("_phase4_pack.b64").read_text().strip()
print("len", len(b))
out = Path(__file__).resolve().parent
n = 3500
chunks = [b[i : i + n] for i in range(0, len(b), n)]
for i, c in enumerate(chunks):
    mode = "w" if i == 0 else "a"
    cmd = f"open('/kaggle/working/phase4_pack.b64','{mode}').write({c!r}); print('PACK{i}', {len(c)})"
    (out / f"_up{i}.txt").write_text(cmd)
    print(i, len(c), len(cmd))
print("nchunks", len(chunks))
