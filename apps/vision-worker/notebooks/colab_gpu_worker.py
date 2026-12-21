"""
Optional GPU execution (Kaggle/Colab) using the same pipeline + API job contract.

Does not assume free GPU. Run only when CUDA is available.

Usage sketch:
  !pip install ultralytics opencv-python-headless easyocr requests filterpy scipy
  %cd /content
  # copy apps/vision-worker onto the runtime
  import os
  os.environ['SOMGOV_API_URL'] = 'https://your-api'
  os.environ['CV_INGEST_TOKEN'] = '...'
  os.environ['VISION_OBJECT_STORE'] = '/content/object-store'
  from vision_worker.worker import main
  main()
"""

print(__doc__)
