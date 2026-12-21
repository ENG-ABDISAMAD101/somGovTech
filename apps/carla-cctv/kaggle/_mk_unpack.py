from pathlib import Path

# Unpacker command that reads from phase4_pack.b64 written in chunks
unpack = r'''
import os,base64,zlib
from pathlib import Path
raw=base64.b64decode(open('/kaggle/working/phase4_pack.b64','rb').read())
blob=zlib.decompress(raw)
i=0
n=0
while i < len(blob):
    nl=int.from_bytes(blob[i:i+2],'big'); i+=2
    name=blob[i:i+nl].decode(); i+=nl
    dl=int.from_bytes(blob[i:i+4],'big'); i+=4
    data=blob[i:i+dl]; i+=dl
    p=Path('/kaggle/working')/name
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_bytes(data); n+=1
    print('WROTE', name, len(data))
print('UNPACKED', n)
'''
Path("_unpack_cmd.txt").write_text(unpack.replace("\n", "; "))
print("unpack cmd len", len(Path("_unpack_cmd.txt").read_text()))
