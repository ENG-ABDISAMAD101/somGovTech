#!/bin/bash
# Start CARLA 0.9.15 headless as non-root user (UE4 refuses root), detached, then verify RPC 2000.
set -u
id carla >/dev/null 2>&1 || useradd -m -u 1001 -s /bin/bash carla
LIB=$(ldconfig -p | awk '/libEGL_nvidia\.so\.0/{print $NF; exit}')
[ -z "$LIB" ] && LIB=$(find /usr /lib -name 'libEGL_nvidia.so.0' 2>/dev/null | head -1)
echo "EGL lib: $LIB"
ICD=/content/work/nvidia_icd.json
printf '{"file_format_version":"1.0.1","ICD":{"library_path":"%s","api_version":"1.3.277"}}\n' "$LIB" > $ICD
chown -R carla:carla /content/carla/server; chmod -R a+rwX /content/work
pkill -f CarlaUE4 2>/dev/null; sleep 2
LD=$(dirname "$LIB")
nohup runuser -u carla -- env HOME=/home/carla DISPLAY= VK_ICD_FILENAMES=$ICD VK_DRIVER_FILES=$ICD LD_LIBRARY_PATH=$LD \
  sh -c "cd /content/carla/server && ./CarlaUE4.sh -RenderOffScreen -nosound -vulkan -quality-level=Low -carla-rpc-port=2000 -carla-streaming-port=2001" \
  > /content/work/carla_server.log 2>&1 &
for i in $(seq 1 60); do
  sleep 3
  if ss -lnt | grep -q ':2000 '; then echo "RPC_OPEN after $((i*3))s"; exit 0; fi
done
echo "RPC_NOT_OPEN"; tail -n 40 /content/work/carla_server.log; exit 1
