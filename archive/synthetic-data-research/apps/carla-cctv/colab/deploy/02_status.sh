#!/bin/bash
# Instant status. Prints real byte progress; COMPLETE only when size is exact.
EXPECT=8386636048
F=/content/carla/CARLA_0.9.15.tar.gz
S=$(stat -c %s "$F" 2>/dev/null || echo 0)
python3 -c "s=$S;e=$EXPECT;print(f'{s/1e6:.0f} / {e/1e6:.0f} MB ({100*s/e:.1f}%)', 'COMPLETE' if s==e else 'IN PROGRESS')"
tail -c 300 /content/work/wget.log 2>/dev/null; echo
