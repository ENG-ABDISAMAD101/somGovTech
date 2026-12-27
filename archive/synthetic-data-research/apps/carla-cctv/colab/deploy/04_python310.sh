#!/bin/bash
# Python 3.10 venv (matches carla 0.9.15 client) via uv; carla 0.9.15 client + ANPR deps.
pip install -q uv
uv python install 3.10 > /content/work/py310.log 2>&1
uv venv -p 3.10 /content/py310 >> /content/work/py310.log 2>&1
PY=/content/py310/bin/python
uv pip install -p $PY -q numpy "opencv-python-headless<4.11" pillow filterpy lapx ultralytics easyocr >> /content/work/py310.log 2>&1
uv pip install -p $PY -q carla==0.9.15 >> /content/work/py310.log 2>&1 || \
uv pip install -p $PY -q https://github.com/gezp/carla_ros/releases/download/carla-0.9.15-ubuntu-22.04/carla-0.9.15-cp310-cp310-linux_x86_64.whl >> /content/work/py310.log 2>&1
$PY -c "import carla, cv2, easyocr; print('PY310_OK', carla.__file__)"
