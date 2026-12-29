# NOTICE: data used to train this model

Model: YOLO11n fine-tuned for one class (`license_plate`) by the SomGovTech ANPR proof of concept.

## Data
Open Images V7 (Google). Class: "Vehicle registration plate" (/m/01jfm_). Official split boundaries (train / validation / test) were kept.
- Images: listed by Open Images as CC BY 2.0 (https://creativecommons.org/licenses/by/2.0/). Authors and landing pages for every
  image used are in ATTRIBUTION.csv (6119 images: train 5000, val 719, test 400).
- Annotations: CC BY 4.0, Google LLC (https://creativecommons.org/licenses/by/4.0/).
- Google states it makes no representation or warranty about the licence status of each image. This project did not verify
  uploaders' rights beyond the licence metadata.

## Modifications
Bounding boxes were converted to single-class YOLO labels. Only images whose plate boxes were all individual, human-confirmed
(Confidence 1), non-depiction boxes were kept. Images may have been downscaled by the Open Images distribution. No other edits.

## Status
- Downloaded 2026-12-28 06:50:37Z. Selection seed 42. Downloader: unsigned S3 bucket `open-images-dataset`.
- No endorsement by Google or the image authors is implied.
- Whether trained weights require attribution is unsettled; keep this notice and ATTRIBUTION.csv with the weights.
- Scope: mostly non-Somali plates. No Somali-plate accuracy is implied. The synthetic DEMO pilot was not used.

## Counts
{
  "acquisition": {
    "class": {
      "mid": "/m/01jfm_",
      "name": "Vehicle registration plate"
    },
    "splits": {
      "train": {
        "all_box_rows": 14610229,
        "images_with_plate_boxes": 5368,
        "plate_boxes": 7852,
        "images_all_boxes_clean": 5360,
        "candidates_with_metadata": 5360,
        "licence_counts": {
          "https://creativecommons.org/licenses/by/2.0": 5360
        },
        "eligible_after_licence_filter": 5360,
        "target": 5000,
        "selected": 5000
      },
      "val": {
        "all_box_rows": 303980,
        "images_with_plate_boxes": 724,
        "plate_boxes": 987,
        "images_all_boxes_clean": 719,
        "candidates_with_metadata": 719,
        "licence_counts": {
          "https://creativecommons.org/licenses/by/2.0": 719
        },
        "eligible_after_licence_filter": 719,
        "target": 1000,
        "selected": 719
      },
      "test": {
        "all_box_rows": 937327,
        "images_with_plate_boxes": 2065,
        "plate_boxes": 2843,
        "images_all_boxes_clean": 2048,
        "candidates_with_metadata": 2048,
        "licence_counts": {
          "https://creativecommons.org/licenses/by/2.0": 2048
        },
        "eligible_after_licence_filter": 2048,
        "target": 400,
        "selected": 400
      }
    },
    "download_failures": {
      "train": 0,
      "val": 0,
      "test": 0
    },
    "downloaded": {
      "train": 5000,
      "val": 719,
      "test": 400
    }
  },
  "cleaning_excluded": {
    "train": 0,
    "val": 0,
    "test": 0
  },
  "final": {
    "train": 5000,
    "val": 719,
    "test": 400
  }
}