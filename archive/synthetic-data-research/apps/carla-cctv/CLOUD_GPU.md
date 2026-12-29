# Run CARLA + SOMGOV bridge on a rented NVIDIA GPU (Ubuntu)

Your local PC (Intel UHD 620, ~1 GB) cannot run CARLA at usable quality.
Use a cloud GPU (**NVIDIA T4 16 GB or better**) for Unreal + the Python bridge.
Your laptop only runs the Next.js `/traffic` page and points it at the remote bridge.

## Architecture

```
Cloud GPU VM
  CarlaUE4 / CarlaUE4.sh  (RPC :2000)
  python -m carla_cctv.server  (MJPEG + detections :5000)
        ↑
Your PC browser  NEXT_PUBLIC_BRIDGE_URL=http://<VM_IP>:5000
                 → http://localhost:3000/traffic
```

## 1) Rent a GPU VM

Examples: AWS `g4dn.xlarge` (T4), GCP `n1-standard-4` + T4, Lambda / RunPod / Vast.ai  
OS: **Ubuntu 20.04 or 22.04**, NVIDIA driver + CUDA installed (`nvidia-smi` works).

Minimum: **16 GB VRAM**, 4+ vCPU, 30+ GB disk (CARLA package is large).

## 2) Install CARLA 0.9.15 on the VM

```bash
sudo apt update
sudo apt install -y build-essential libpng16-16 libtiff5 libjpeg8 libomp5 wget unzip
mkdir -p ~/carla && cd ~/carla
wget https://carla-releases.s3.us-east-005.backblazeb2.com/Windows/CARLA_0.9.15.zip
# Prefer Linux package when available:
# wget https://carla-releases.s3.us-east-005.backblazeb2.com/Linux/CARLA_0.9.15.tar.gz
# tar -xzf CARLA_0.9.15.tar.gz
```

On Linux use the official **Linux** tarball (`CARLA_0.9.15.tar.gz`), not the Windows zip.

```bash
cd ~/CARLA_0.9.15
./CarlaUE4.sh -quality-level=Epic -RenderOffScreen -carla-rpc-port=2000
```

Keep that terminal open. Confirm:

```bash
ss -lntp | grep 2000
```

## 3) Python 3.10 bridge on the same VM

```bash
sudo apt install -y python3.10 python3.10-venv
cd ~/govtech/apps/carla-cctv   # clone/copy the repo onto the VM
python3.10 -m venv .venv310
source .venv310/bin/activate
pip install -U pip wheel
pip install -r requirements.txt
# Install matching egg from the CARLA tree:
easy_install PythonAPI/carla/dist/carla-0.9.15-py3.10-linux-x86_64.egg
# (path/name varies — pick the py3.10 linux egg next to your CARLA install)

export CARLA_HOST=127.0.0.1
export CARLA_PORT=2000
python -m carla_cctv.server \
  --host "$CARLA_HOST" --port "$CARLA_PORT" \
  --town Town10HD_Opt --vehicles 60 --weather sunny \
  --http-port 5000 --bind 0.0.0.0
```

Health check on the VM:

```bash
curl -s http://127.0.0.1:5000/health
# expect "connected": true
```

## 4) Open ports 2000 and 5000 safely

**Do not** expose CARLA RPC (`2000`) to the whole internet if you can avoid it.
Best practice:

### Option A — SSH tunnels (recommended)

On your **laptop**:

```bash
ssh -L 2000:127.0.0.1:2000 -L 5000:127.0.0.1:5000 ubuntu@VM_PUBLIC_IP
```

Then on the laptop:

```env
CARLA_HOST=127.0.0.1
NEXT_PUBLIC_BRIDGE_URL=http://127.0.0.1:5000
```

Only SSH (22) needs to be open on the cloud firewall.

### Option B — Firewall allowlist (bridge only)

If the browser must hit the VM directly:

1. Cloud security group / firewall:
   - Allow **TCP 5000** only from **your home/office IP**
   - Keep **TCP 2000** closed publicly (bridge talks to CARLA on localhost)
2. On the VM (`ufw`):

```bash
sudo ufw default deny incoming
sudo ufw allow OpenSSH
sudo ufw allow from YOUR.PUBLIC.IP.HERE to any port 5000 proto tcp
sudo ufw enable
sudo ufw status
```

3. Laptop `.env.local`:

```env
NEXT_PUBLIC_BRIDGE_URL=http://VM_PUBLIC_IP:5000
```

Optional TLS: put Caddy/Nginx + Let’s Encrypt in front of `:5000` and use `https://…`.

### Option C — CARLA RPC remote (advanced)

Only if the bridge runs on your laptop and Unreal on the VM:

- Allow TCP **2000** from your IP only
- Laptop: `CARLA_HOST=VM_PUBLIC_IP` and run the bridge locally
- Still prefer tunneling (`ssh -L 2000:…`) over public 2000

## 5) Point SOMGOV `/traffic` at the bridge

On your PC (`apps/web/.env.local`):

```env
NEXT_PUBLIC_BRIDGE_URL=http://127.0.0.1:5000
# or http://VM_IP:5000 if using Option B
```

Restart Next.js:

```bash
pnpm --filter @somgov/web dev
```

Open http://localhost:3000/traffic — you should see Unreal RGB (real cars/shadows), or **CARLA offline** if the bridge cannot reach the server. Never a fake rectangle city.

## 6) Env reference

| Variable | Where | Meaning |
|---|---|---|
| `CARLA_HOST` | bridge process | CARLA RPC host (default `127.0.0.1`) |
| `CARLA_PORT` | bridge process | CARLA RPC port (default `2000`) |
| `NEXT_PUBLIC_BRIDGE_URL` | Next.js (browser) | Base URL for `/stream`, `/detections`, `/health` |
| `NEXT_PUBLIC_CCTV_URL` | Next.js | Legacy alias if `BRIDGE_URL` unset |

## 7) Honest local fallback

On Intel UHD 620, a Low / 640×360 / `-RenderOffScreen` smoke test may start but FPS will usually be unusable.
Treat local runs as diagnostics only; production CCTV quality needs the cloud GPU path above.
