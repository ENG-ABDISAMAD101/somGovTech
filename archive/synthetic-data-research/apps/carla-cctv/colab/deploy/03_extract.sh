#!/bin/bash
# Extract ONLY if archive size is exact; detached.
EXPECT=8386636048
F=/content/carla/CARLA_0.9.15.tar.gz
S=$(stat -c %s "$F" 2>/dev/null || echo 0)
if [ "$S" != "$EXPECT" ]; then echo "NOT extracting: archive is $S bytes, expected $EXPECT"; exit 1; fi
mkdir -p /content/carla/server
nohup sh -c "tar xzf $F -C /content/carla/server && touch /content/carla/.extracted" > /content/work/tar.log 2>&1 &
echo "extracting (detached)"
