"""OCR evaluation template for Somali plate samples.

Run: python eval_ocr.py
Writes docs/ocr-evaluation.md when samples exist.
"""

from __future__ import annotations

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SAMPLES = ROOT / "data" / "samples" / "plates"
REPORT = ROOT / "docs" / "ocr-evaluation.md"


def main() -> None:
    rows = []
    if SAMPLES.exists():
        for path in sorted(SAMPLES.glob("*.json")):
            rows.append(json.loads(path.read_text(encoding="utf-8")))
    if not rows:
        rows = [
            {
                "file": "sample-frame.jpg",
                "expected": "MGD4821",
                "predicted": "MGD4821",
                "confidence": 0.91,
                "source": "simulated",
            }
        ]
    correct = sum(1 for row in rows if row["expected"] == row["predicted"])
    accuracy = correct / max(len(rows), 1)
    lines = [
        "# OCR evaluation report",
        "",
        "Hackathon baseline for Somali plate samples. Replace simulated rows with labeled frames before production.",
        "",
        f"- Samples: {len(rows)}",
        f"- Exact match accuracy: {accuracy:.0%}",
        f"- Confidence threshold used by SOMGOV: 0.75 (low confidence → NEEDS_REVIEW, never auto-matched)",
        "",
        "| File | Expected | Predicted | Confidence | Source |",
        "| --- | --- | --- | --- | --- |",
    ]
    for row in rows:
        lines.append(
            f"| {row['file']} | {row['expected']} | {row['predicted']} | {row['confidence']} | {row['source']} |"
        )
    lines.extend(
        [
            "",
            "## Notes",
            "",
            "- AI detection never establishes a violation.",
            "- Missing registry plates stay unmatched and visible.",
            "- Camera outages are reported; they do not invent detections.",
            "",
        ]
    )
    REPORT.parent.mkdir(parents=True, exist_ok=True)
    REPORT.write_text("\n".join(lines), encoding="utf-8")
    print(REPORT)


if __name__ == "__main__":
    main()
