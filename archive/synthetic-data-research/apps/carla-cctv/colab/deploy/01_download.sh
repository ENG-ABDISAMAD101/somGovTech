#!/bin/bash
# Resumable detached download of CARLA 0.9.15 (8,386,636,048 bytes). Returns immediately.
mkdir -p /content/carla /content/work
URL=https://carla-releases.s3.us-east-005.backblazeb2.com/Linux/CARLA_0.9.15.tar.gz
nohup wget -c --progress=dot:giga --tries=0 --timeout=60 -O /content/carla/CARLA_0.9.15.tar.gz "$URL" > /content/work/wget.log 2>&1 &
echo "download started (resumable)"
