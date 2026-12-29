# CELL A — start detached, resumable CARLA 0.9.15 download (returns immediately)
import os, subprocess, json
os.makedirs("/kaggle/working/carla", exist_ok=True)
URL="https://carla-releases.s3.us-east-005.backblazeb2.com/Linux/CARLA_0.9.15.tar.gz"
print(subprocess.run("nvidia-smi -L; curl -sI -m 20 "+URL+" | head -3",shell=True,capture_output=True,text=True).stdout)
# If the curl line above shows no HTTP/1.1 200, Internet is OFF in Settings -> fix that first.
subprocess.run("pkill -f CARLA_0.9.15.tar.gz; true",shell=True)
subprocess.Popen(f"setsid nohup wget -c --progress=dot:mega --tries=0 --timeout=60 -O /kaggle/working/carla/CARLA_0.9.15.tar.gz {URL} > /kaggle/working/carla_wget.log 2>&1 &",shell=True)
print("started (detached)")

# CELL B — status; re-run any time (instant). Done when size == 8386636048
import os
p="/kaggle/working/carla/CARLA_0.9.15.tar.gz"; N=8386636048
s=os.path.getsize(p) if os.path.exists(p) else 0
print(f"{s/1e6:.0f} / {N/1e6:.0f} MB  ({100*s/N:.1f}%)", "COMPLETE" if s==N else "")
print(open("/kaggle/working/carla_wget.log").read()[-300:])

# CELL C — extract (run once B says COMPLETE), detached
import subprocess
subprocess.Popen("cd /kaggle/working/carla && setsid nohup tar xzf CARLA_0.9.15.tar.gz > /kaggle/working/carla_tar.log 2>&1 && touch /kaggle/working/carla/.extracted &",shell=True)
print("extracting; check os.path.exists('/kaggle/working/carla/.extracted') and CarlaUE4.sh")
