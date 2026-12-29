import json,os,time
from datetime import datetime,timezone
from pathlib import Path
import numpy as np
os.system("ln -sf /lib/x86_64-linux-gnu/libtiff.so.6 /usr/lib/x86_64-linux-gnu/libtiff.so.5; ldconfig")
import carla
c=carla.Client("127.0.0.1",2000); c.set_timeout(20)
sv,cv=str(c.get_server_version()),str(c.get_client_version()); print(sv,cv)
assert "0.9.15" in sv and "0.9.15" in cv
w=c.get_world(); print(w.get_map().name)
bp=w.get_blueprint_library().find("sensor.camera.rgb")
bp.set_attribute("image_size_x","1280"); bp.set_attribute("image_size_y","720"); bp.set_attribute("fov","90")
sp=w.get_map().get_spawn_points()[0]; f=sp.get_forward_vector()
loc=carla.Location(sp.location.x-f.x*12,sp.location.y-f.y*12,sp.location.z+6.5)
tf=carla.Transform(loc,carla.Rotation(pitch=-18,yaw=sp.rotation.yaw,roll=0))
H={"f":None,"n":0}
def on(img):
  a=np.frombuffer(img.raw_data,np.uint8).reshape((img.height,img.width,4))
  H["n"]+=1; H["f"]=np.ascontiguousarray(a[:,:,:3].copy())
cam=w.spawn_actor(bp,tf); cam.listen(on); print("cam",cam.id)
st=w.get_settings(); t0=time.time()
while H["f"] is None and time.time()-t0<20:
  (w.tick() if st.synchronous_mode else w.wait_for_tick(seconds=2)); time.sleep(0.05)
for _ in range(8):
  (w.tick() if st.synchronous_mode else w.wait_for_tick(seconds=2))
fr=H["f"]; assert fr is not None and float(fr.mean())>2
h,w_=fr.shape[:2]; out=Path("/kaggle/working/phase2_cctv_frame.png")
try:
  import cv2; cv2.imwrite(str(out),fr); ev=str(out)
except Exception:
  p=Path("/kaggle/working/phase2_cctv_frame.ppm"); rgb=fr[:,:,::-1]
  open(p,"wb").write(f"P6\n{w_} {h}\n255\n".encode()+np.ascontiguousarray(rgb).tobytes()); ev=str(p)
meta={"phase":2,"accepted":True,"source":"simulated","camera_id":"cam-cctv-01","server_version":sv,"client_version":cv,"map":w.get_map().name,"resolution":[w_,h],"fov":90,"frame_id":H["n"],"frame_mean":float(fr.mean()),"evidence_path":ev,"timestamp":datetime.now(timezone.utc).isoformat(),"camera_actor_id":cam.id}
Path("/kaggle/working/phase2_cctv_meta.json").write_text(json.dumps(meta,indent=2))
print("PHASE2_OK"); print(json.dumps(meta))
