# OCR evaluation report

Hackathon baseline for Somali plate samples. Replace simulated rows with labeled frames before production.

- Samples: 1
- Exact match accuracy: 100%
- Confidence threshold used by SOMGOV: 0.75 (low confidence → NEEDS_REVIEW, never auto-matched)

| File | Expected | Predicted | Confidence | Source |
| --- | --- | --- | --- | --- |
| sample-frame.jpg | MGD4821 | MGD4821 | 0.91 | simulated |

## Notes

- AI detection never establishes a violation.
- Missing registry plates stay unmatched and visible.
- Camera outages are reported; they do not invent detections.
