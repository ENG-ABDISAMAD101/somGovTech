"""Phase 3 vehicle detect on CARLA RGB. source=simulated. No OCR/GT plates."""
import json,os,time
from datetime import datetime,timezone
from pathlib import Path
import numpy as np
os.system("ln -sf /lib/x86_64-linux-gnu/libtiff.so.6 /usr/lib/x86_64-linux-gnu/libtiff.so.5; ldconfig >/dev/null 2>&1")
CLS={2:"car",3:"motorcycle",5:"bus",7:"truck"}

def capture():
    import carla
    c=carla.Client("127.0.0.1",2000); c.set_timeout(20)
    sv,cv=str(c.get_server_version()),str(c.get_client_version())
    assert "0.9.15" in sv and "0.9.15" in cv
    w=c.get_world(); bp=w.get_blueprint_library().find("sensor.camera.rgb")
    bp.set_attribute("image_size_x","1280"); bp.set_attribute("image_size_y","720"); bp.set_attribute("fov","90")
    sp=w.get_map().get_spawn_points()[0]; f=sp.get_forward_vector()
    loc=carla.Location(sp.location.x-f.x*12,sp.location.y-f.y*12,sp.location.z+6.5)
    tf=carla.Transform(loc,carla.Rotation(pitch=-18,yaw=sp.rotation.yaw,roll=0))
    H={"f":None,"n":0}
    def on(img):
        a=np.frombuffer(img.raw_data,np.uint8).reshape((img.height,img.width,4))
        H["n"]+=1; H["f"]=np.ascontiguousarray(a[:,:,:3].copy())
    cam=w.spawn_actor(bp,tf); cam.listen(on); st=w.get_settings(); t0=time.time()
    while H["f"] is None and time.time()-t0<20:
        (w.tick() if st.synchronous_mode else w.wait_for_tick(seconds=2)); time.sleep(0.05)
    for _ in range(8):
        (w.tick() if st.synchronous_mode else w.wait_for_tick(seconds=2))
    fr=H["f"]; assert fr is not None and float(fr.mean())>2
    meta={"server_version":sv,"client_version":cv,"map":w.get_map().name,"camera_actor_id":cam.id,"frame_id":H["n"],"frame_mean":float(fr.mean()),"capture":"live_carla"}
    try: cam.stop(); cam.destroy()
    except Exception: pass
    return fr, meta

def load_ppm(p):
    raw=open(p,"rb").read(); assert raw.startswith(b"P6")
    body=raw[2:]
    while body[:1] in (b"\n",b"\r",b" "): body=body[1:]
    hdr=[]
    while len(hdr)<2:
        nl=body.find(b"\n"); line=body[:nl]; body=body[nl+1:]
        if not line.startswith(b"#"): hdr.append(line)
    w,h=map(int,hdr[0].split()); assert int(hdr[1])==255
    rgb=np.frombuffer(body[:w*h*3],np.uint8).reshape((h,w,3))
    return rgb[:,:,::-1].copy()

def yolo():
    try:
        from ultralytics import YOLO
    except ImportError:
        os.system("/kaggle/working/miniconda/envs/carla310/bin/pip install -q ultralytics opencv-python-headless")
        from ultralytics import YOLO
    return YOLO("yolov8n.pt")

def main():
    try:
        bgr,cam=capture()
    except Exception as e:
        print("CAPTURE_FALLBACK",e)
        bgr=load_ppm("/kaggle/working/phase2_cctv_frame.ppm")
        cam={"capture":"phase2_ppm_fallback"}
    h,w=bgr.shape[:2]; model=yolo(); t0=time.time()
    res=model.predict(bgr,classes=list(CLS),conf=0.35,verbose=False,device=0)
    ms=(time.time()-t0)*1000
    dets=[]
    if res and res[0].boxes is not None:
        for box in res[0].boxes:
            xyxy=[int(v) for v in box.xyxy[0].tolist()]
            cid=int(box.cls[0]); conf=float(box.conf[0])
            dets.append({"class_id":cid,"class_name":CLS.get(cid,str(cid)),"confidence":round(conf,4),"xyxy":xyxy})
    ev="/kaggle/working/phase3_vehicles.png"
    try:
        import cv2
        vis=bgr.copy()
        for d in dets:
            x1,y1,x2,y2=d["xyxy"]; cv2.rectangle(vis,(x1,y1),(x2,y2),(0,220,0),2)
            cv2.putText(vis,f"{d['class_name']} {d['confidence']:.2f}",(x1,max(20,y1-6)),cv2.FONT_HERSHEY_SIMPLEX,0.5,(0,220,0),1)
        cv2.imwrite(ev,vis)
    except Exception:
        ev="/kaggle/working/phase3_vehicles.ppm"; rgb=bgr[:,:,::-1]
        open(ev,"wb").write(f"P6\n{w} {h}\n255\n".encode()+np.ascontiguousarray(rgb).tobytes())
    meta={"phase":3,"accepted":len(dets)>=1,"source":"simulated","model":"yolov8n.pt","device":"cuda:0","resolution":[w,h],"vehicle_count":len(dets),"detections":dets,"latency_ms":round(ms,2),"evidence_path":ev,"camera":cam,"timestamp":datetime.now(timezone.utc).isoformat()}
    Path("/kaggle/working/phase3_meta.json").write_text(json.dumps(meta,indent=2))
    print("PHASE3_OK" if meta["accepted"] else "PHASE3_NO_VEHICLE"); print(json.dumps(meta))

if __name__=="__main__":
    main()
