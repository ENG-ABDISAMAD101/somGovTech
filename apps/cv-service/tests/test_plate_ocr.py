"""OCR and detector-to-OCR pipeline tests (software behaviour; not an accuracy measurement).

Fake engines/detectors are used where exact outcomes must be controlled. Real RapidOCR is used only for
invariants (it never fabricates text for blank input, confidence stays in [0, 1], low confidence is flagged).
Run from apps/cv-service:  .venv/Scripts/python.exe -m unittest discover -s tests
"""
from __future__ import annotations

import os
import sys
import unittest
from pathlib import Path
from unittest import mock

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import plate_detector as pdet  # noqa: E402
import plate_ocr  # noqa: E402


class Normalisation(unittest.TestCase):
    def line(self, *texts, conf=0.9):
        return [{"text": t, "confidence": conf} for t in texts]

    def test_raw_is_kept_and_normalised_only_strips_and_uppercases(self):
        norm, fmt, reasons = plate_ocr.assess(self.line("ab-12 345"))
        self.assertEqual(norm, "AB12345")
        self.assertEqual(fmt, "generic_plausible")
        self.assertEqual(plate_ocr.normalize("o1l-5 b"), "O1L5B")       # no O->0 / I->1 folding

    def test_confusable_characters_are_not_folded_but_flagged_when_isolated(self):
        norm, _, reasons = plate_ocr.assess(self.line("12O45"))
        self.assertEqual(norm, "12O45")                                   # still an O
        self.assertIn("ambiguous_characters", reasons)
        self.assertEqual(plate_ocr.ambiguous_characters("AB1CD"), ["1@2"])
        self.assertEqual(plate_ocr.ambiguous_characters("ABC1234"), [])   # a normal letter/digit boundary is not flagged

    def test_unsupported_shapes_are_kept_and_flagged(self):
        for text in ("AB", "ABCDEFG", "12345678901"):
            norm, fmt, reasons = plate_ocr.assess(self.line(text))
            self.assertEqual(fmt, "unsupported_format", text)
            self.assertIn("unsupported_format", reasons)
            self.assertEqual(norm, text)

    def test_multi_line_needs_review(self):
        _, _, reasons = plate_ocr.assess(self.line("ABC", "1234"))
        self.assertIn("multi_line_reading_order_unverified", reasons)

    def test_no_somali_rules_encoded(self):
        src = Path(plate_ocr.__file__).read_text(encoding="utf-8")
        for token in ("MGD", "BN2290", "Somali plate format"):
            self.assertNotIn(token, src)


class FakeEngine:
    """Callable like RapidOCR: returns ([[box, text, score], ...], elapsed)."""

    def __init__(self, det_rows=None, rec_rows=None, boom=None):
        self.det_rows, self.rec_rows, self.boom, self.calls = det_rows, rec_rows, boom, []

    def __call__(self, img, use_det=True, use_cls=False, use_rec=True):
        self.calls.append(use_det)
        if self.boom:
            raise self.boom
        return (self.det_rows if use_det else self.rec_rows), [0]


def box(x0, y0, x1, y1):
    return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]


CROP = np.full((40, 120, 3), 200, np.uint8)


class ReadingWithFakeEngine(unittest.TestCase):
    def read(self, engine):
        with mock.patch.object(plate_ocr, "get_engine", return_value=engine):
            return plate_ocr.read_plate_crop(CROP)

    def test_confidence_is_the_engines_own_lowest_line_score(self):
        eng = FakeEngine(det_rows=[[box(5, 2, 100, 18), "ABC", 0.97], [box(5, 22, 100, 38), "1234", 0.81]])
        r = self.read(eng)
        self.assertEqual(r.status, "text_read")
        self.assertEqual(r.raw_text, "ABC\n1234")
        self.assertEqual(r.confidence, 0.81)                  # min of the lines, not an average, not boosted
        self.assertEqual([l["confidence"] for l in r.lines], [0.97, 0.81])
        self.assertEqual(r.normalized, "ABC1234")

    def test_reading_order_and_same_row_fragments(self):
        eng = FakeEngine(det_rows=[[box(60, 22, 100, 38), "34", 0.9], [box(5, 2, 60, 18), "AB", 0.9],
                                   [box(5, 22, 58, 38), "12", 0.88]])
        r = self.read(eng)
        self.assertEqual([l["text"] for l in r.lines], ["AB", "1234"])

    def test_low_confidence_is_read_and_flagged_not_dropped(self):
        r = self.read(FakeEngine(det_rows=[[box(5, 5, 100, 30), "AB1234", 0.41]]))
        self.assertEqual(r.status, "text_read")
        self.assertEqual(r.raw_text, "AB1234")
        self.assertEqual(r.confidence, 0.41)
        self.assertIn("low_ocr_confidence", r.review_reasons)

    def test_odd_format_is_not_discarded(self):
        r = self.read(FakeEngine(det_rows=[[box(5, 5, 100, 30), "KEEP-ME", 0.95]]))
        self.assertEqual(r.status, "text_read")
        self.assertEqual(r.raw_text, "KEEP-ME")
        self.assertEqual(r.normalized, "KEEPME")
        self.assertIn("unsupported_format", r.review_reasons)

    def test_recognition_only_fallback_when_no_text_box(self):
        eng = FakeEngine(det_rows=None, rec_rows=[["XY 7788", 0.88]])
        r = self.read(eng)
        self.assertEqual((r.status, r.raw_text, r.confidence), ("text_read", "XY 7788", 0.88))
        self.assertIn(False, eng.calls)

    def test_nothing_read(self):
        r = self.read(FakeEngine(det_rows=None, rec_rows=None))
        self.assertEqual(r.status, "no_text")
        self.assertIsNone(r.raw_text)
        self.assertIsNone(r.confidence)

    def test_engine_exception_is_reported(self):
        r = self.read(FakeEngine(boom=RuntimeError("ort failure")))
        self.assertEqual(r.status, "error")
        self.assertIn("ort failure", r.error)

    def test_unavailable_and_invalid(self):
        with mock.patch.object(plate_ocr, "ocr_available", return_value=False):
            self.assertEqual(plate_ocr.read_plate_crop(CROP).status, "unavailable")
        for bad in (None, np.zeros((0, 0, 3), np.uint8), "x"):
            self.assertEqual(plate_ocr.read_plate_crop(bad).status, "error")


@unittest.skipUnless(plate_ocr.ocr_available(), "rapidocr_onnxruntime not installed")
class RealEngineInvariants(unittest.TestCase):
    def test_blank_and_noise_do_not_produce_text_with_high_confidence(self):
        rng = np.random.default_rng(0)
        for img in (np.full((60, 180, 3), 255, np.uint8), np.zeros((60, 180, 3), np.uint8),
                    rng.integers(0, 255, (60, 180, 3), dtype=np.uint8)):
            r = plate_ocr.read_plate_crop(img)
            if r.status == "text_read":                      # allowed, but never confident nonsense without a flag
                self.assertTrue(0.0 <= r.confidence <= 1.0)
                if r.confidence < plate_ocr.review_confidence():
                    self.assertIn("low_ocr_confidence", r.review_reasons)
            else:
                self.assertIn(r.status, {"no_text"})
                self.assertIsNone(r.raw_text)

    def test_blur_degrades_gracefully(self):
        import cv2
        img = np.full((70, 240, 3), 255, np.uint8)
        cv2.putText(img, "KJT 4821", (8, 50), cv2.FONT_HERSHEY_DUPLEX, 1.6, (0, 0, 0), 3, cv2.LINE_AA)
        sharp = plate_ocr.read_plate_crop(img)
        blurred = plate_ocr.read_plate_crop(cv2.GaussianBlur(img, (0, 0), 9))
        self.assertEqual(sharp.status, "text_read")
        self.assertIsInstance(sharp.raw_text, str)
        if blurred.status == "text_read":
            self.assertLessEqual(blurred.confidence, 1.0)
            self.assertFalse(blurred.raw_text == "" or blurred.raw_text is None)


class StubDetector:
    def __init__(self, boxes):
        self._boxes, self.conf, self.iou, self.last_ms = boxes, 0.25, 0.45, 12.0

    def detect(self, image):
        return list(self._boxes)


class PipelineWithStubs(unittest.TestCase):
    IMG = np.full((300, 400, 3), 120, np.uint8)

    def setUp(self):
        import plate_vision
        self.pv = plate_vision

    def run_pipeline(self, boxes, ocr_results):
        it = iter(ocr_results)
        with mock.patch.dict(os.environ, {"PLATE_DETECTOR": "learned"}), \
                mock.patch.object(pdet, "get_detector", return_value=StubDetector(boxes)), \
                mock.patch.object(plate_ocr, "read_plate_crop", side_effect=lambda c: next(it)), \
                mock.patch.object(self.pv, "_opencv_plate_rois", side_effect=AssertionError("heuristic ran")):
            return self.pv.read_plates_multi(self.IMG)

    @staticmethod
    def ocr(raw, conf, **kw):
        lines = [{"text": t, "confidence": conf} for t in raw.split("\n")]
        norm, fmt, reasons = plate_ocr.assess(lines)
        if conf < plate_ocr.review_confidence():
            reasons.insert(0, "low_ocr_confidence")
        return plate_ocr.PlateOcr(status="text_read", lines=lines, raw_text=raw, confidence=conf, normalized=norm,
                                  format_status=fmt, review_reasons=reasons, **kw)

    B1, B2 = pdet.PlateBox(20, 30, 120, 60, 0.83), pdet.PlateBox(220, 150, 330, 190, 0.61)

    def test_two_plates_keep_detector_and_ocr_confidence_separate(self):
        dets, dbg = self.run_pipeline([self.B1, self.B2], [self.ocr("ab-1234", 0.93), self.ocr("KJT 4821", 0.88)])
        self.assertEqual(len(dets), 2)
        first = next(d for d in dets if d.raw_text == "ab-1234")
        self.assertEqual((first.plate, first.ocr_confidence, first.detection_confidence), ("AB1234", 0.93, 0.83))
        self.assertEqual(dbg["plateDetector"]["status"], "plate_read")
        self.assertEqual(len(dbg["plateDetector"]["boxes"]), 2)

    def test_low_confidence_ocr_status_and_review(self):
        dets, dbg = self.run_pipeline([self.B1], [self.ocr("AB1234", 0.52)])
        self.assertEqual(dbg["plateDetector"]["status"], "low_confidence_ocr")
        s = self.pv.summarize_result(dets, dbg)
        self.assertTrue(s["manualReview"])
        self.assertIn("low_ocr_confidence", s["reviewReasons"])
        self.assertEqual(s["rawText"], "AB1234")
        self.assertEqual(s["ocrConfidence"], 0.52)
        self.assertEqual(s["detectionConfidence"], 0.83)

    def test_low_detector_confidence_adds_review_reason(self):
        dets, _ = self.run_pipeline([pdet.PlateBox(20, 30, 120, 60, 0.30)], [self.ocr("AB1234", 0.95)])
        self.assertIn("low_detection_confidence", dets[0].review_reasons)

    def test_plate_found_but_ocr_failed(self):
        dets, dbg = self.run_pipeline([self.B1], [plate_ocr.PlateOcr(status="no_text")])
        self.assertEqual(dets, [])
        self.assertEqual(dbg["plateDetector"]["status"], "ocr_failed")
        s = self.pv.summarize_result(dets, dbg)
        self.assertEqual((s["rawText"], s["normalizedPlate"], s["ocrConfidence"]), (None, "", 0.0))
        self.assertTrue(s["manualReview"])
        self.assertEqual(len(s["plateBoxes"]), 1)                  # the located plate is still reported

    def test_ocr_unavailable(self):
        dets, dbg = self.run_pipeline([self.B1], [plate_ocr.PlateOcr(status="unavailable", error="missing")])
        self.assertEqual(dbg["plateDetector"]["status"], "ocr_unavailable")
        self.assertTrue(self.pv.summarize_result(dets, dbg)["manualReview"])

    def test_no_plate(self):
        dets, dbg = self.run_pipeline([], [])
        s = self.pv.summarize_result(dets, dbg)
        self.assertEqual((dets, s["detectionStatus"], s["manualReview"], s["systemError"]), ([], "no_plate", False, False))

    def test_system_errors_flagged(self):
        with mock.patch.dict(os.environ, {"PLATE_DETECTOR": "learned", "PLATE_MODEL_PATH": "missing.onnx"}):
            pdet._detector = None
            dets, dbg = self.pv.read_plates_multi(self.IMG)
        s = self.pv.summarize_result(dets, dbg)
        self.assertEqual(s["detectionStatus"], "model_unavailable")
        self.assertTrue(s["systemError"])

    def test_no_failure_state_ever_claims_unregistered(self):
        cases = [([], []), ([self.B1], [plate_ocr.PlateOcr(status="no_text")]), ([self.B1], [self.ocr("AB1234", 0.3)])]
        for boxes, ocrs in cases:
            dets, dbg = self.run_pipeline(boxes, ocrs)
            s = self.pv.summarize_result(dets, dbg)
            flat = " ".join(str(k).lower() + " " + str(v).lower() for k, v in s.items())
            self.assertNotIn("unregistered", flat)
            self.assertFalse(s["establishesViolation"])


class HttpResponseShape(unittest.TestCase):
    def test_detect_frame_returns_measured_fields_only(self):
        from fastapi.testclient import TestClient
        import importlib
        with mock.patch.dict(os.environ, {"CV_ALLOW_SIMULATED": "0"}):
            import main
            main = importlib.reload(main)
        import plate_vision as pv
        det = pv.PlateDetection(plate="AB1234", ocr_confidence=0.9, bbox={"x": .1, "y": .1, "w": .2, "h": .1},
                                detector="learned-onnx", detection_confidence=0.77, raw_text="ab-1234",
                                format_status="generic_plausible", review_reasons=[])
        debug = {"detector": "learned-onnx", "plateDetector": {"status": "plate_read", "boxes": []}}
        read = pv.PlateRead("AB1234", 0.9, "live", "n", {**debug, "summary": pv.summarize_result([det], debug)}, 0.77)
        with mock.patch.object(main, "read_plate_from_path", return_value=read):
            r = TestClient(main.app).post("/detect/frame", files={"file": ("f.jpg", b"x", "image/jpeg")})
        body = r.json()
        self.assertEqual(r.status_code, 200)
        self.assertEqual((body["plate"], body["rawText"], body["normalizedPlate"]), ("AB1234", "ab-1234", "AB1234"))
        self.assertEqual((body["ocrConfidence"], body["detectionConfidence"]), (0.9, 0.77))
        self.assertEqual(body["detectionStatus"], "plate_read")
        self.assertFalse(body["manualReview"])
        self.assertFalse(body["establishesViolation"])


class UndecodableFile(unittest.TestCase):
    def test_corrupt_image_is_invalid_input_not_no_plate(self):
        import tempfile
        import plate_vision as pv
        with tempfile.NamedTemporaryFile(suffix=".jpg", delete=False) as f:
            f.write(b"not an image")
        try:
            r = pv.read_plate_from_path(Path(f.name))
        finally:
            os.unlink(f.name)
        self.assertEqual(r.plate, "")
        self.assertEqual(r.debug["summary"]["detectionStatus"], "invalid_input")
        self.assertTrue(r.debug["summary"]["systemError"])



class UndecodableFrameFromPath(unittest.TestCase):
    """read_plates_from_path (used by /detect/frame) must label an undecodable file invalid_input, not a heuristic no-plate."""

    def test_corrupt_bytes_are_invalid_input_system_error(self):
        import tempfile
        import plate_vision as pv
        with tempfile.NamedTemporaryFile(suffix=".jpg", delete=False) as f:
            f.write(b"not an image")
        try:
            detections, debug = pv.read_plates_from_path(Path(f.name), fast=True)
        finally:
            os.unlink(f.name)
        self.assertEqual(detections, [])
        summary = pv.summarize_result(detections, debug)
        self.assertEqual(summary["detectionStatus"], "invalid_input")
        self.assertTrue(summary["systemError"])
        self.assertFalse(summary["establishesViolation"])


# --------------------------------------------------------------------------- layout parsing (fictional text only)

def _lines(*segs):
    """segs: (text, conf, x0, y0, x1, y1). One OCR line per segment (rows are not merged here)."""
    return [{"text": t, "confidence": c, "segments": [{"text": t, "confidence": c, "box": [x0, y0, x1, y1]}]} for t, c, x0, y0, x1, y1 in segs]


class LayoutParsing(unittest.TestCase):
    def test_small_letters_header_above_the_identifier_is_separated_and_kept(self):
        cand, header, status = plate_ocr.parse_layout(_lines(("FICTIONALIA", 0.9, 40, 10, 200, 30), ("KX 1234", 0.99, 40, 40, 200, 90)))
        self.assertEqual((cand, header, status), ("KX1234", "FICTIONALIA", "header_separated"))

    def test_legitimate_letter_prefix_inside_one_segment_is_untouched(self):
        cand, header, status = plate_ocr.parse_layout(_lines(("KX1234", 0.99, 40, 40, 200, 90)))
        self.assertEqual((cand, header, status), ("KX1234", None, "no_header"))

    def test_letters_beside_the_identifier_are_not_stripped(self):
        # same row, same height: could be a real prefix, so it stays
        cand, header, status = plate_ocr.parse_layout(_lines(("KX", 0.99, 10, 40, 60, 90), ("1234", 0.99, 70, 40, 200, 90)))
        self.assertEqual(status, "ambiguous_layout")
        self.assertEqual(cand, "KX1234")
        self.assertIsNone(header)

    def test_header_as_tall_as_the_identifier_is_ambiguous(self):
        _, header, status = plate_ocr.parse_layout(_lines(("FICTIONALIA", 0.9, 40, 10, 200, 55), ("KX1234", 0.99, 40, 60, 200, 105)))
        self.assertEqual((header, status), (None, "ambiguous_layout"))

    def test_text_below_the_identifier_is_not_a_header(self):
        _, header, status = plate_ocr.parse_layout(_lines(("KX1234", 0.99, 40, 10, 200, 60), ("FICTIONALIA", 0.9, 40, 70, 200, 90)))
        self.assertEqual((header, status), (None, "ambiguous_layout"))

    def test_small_text_with_digits_is_not_treated_as_a_header(self):
        _, header, status = plate_ocr.parse_layout(_lines(("AB 23", 0.9, 40, 10, 100, 30), ("KX1234", 0.99, 40, 40, 200, 90)))
        self.assertEqual((header, status), (None, "ambiguous_layout"))

    def test_two_identifier_sized_rows_are_ambiguous(self):
        cand, header, status = plate_ocr.parse_layout(_lines(("AB 123", 0.9, 40, 10, 200, 50), ("CD 456", 0.9, 40, 60, 200, 100)))
        self.assertEqual((cand, header, status), ("AB123CD456", None, "ambiguous_layout"))

    def test_header_that_does_not_overlap_the_identifier_horizontally_is_ambiguous(self):
        _, header, status = plate_ocr.parse_layout(_lines(("FICTIONALIA", 0.9, 300, 10, 400, 30), ("KX1234", 0.99, 40, 40, 200, 90)))
        self.assertEqual((header, status), (None, "ambiguous_layout"))

    def test_broadcaster_banner_text_never_becomes_a_candidate(self):
        cand, header, status = plate_ocr.parse_layout(_lines(("FICTIONAL NEWS TV", 0.97, 10, 10, 250, 40)))
        self.assertEqual((header, status), (None, "no_header"))
        cand2, header2, status2 = plate_ocr.parse_layout(_lines(("FICTIONAL NEWS", 0.97, 10, 10, 150, 40), ("LIVE TV", 0.97, 10, 50, 120, 75)))
        self.assertEqual((header2, status2), (None, "no_identifier_segment"))
        self.assertEqual(cand2, "FICTIONALNEWSLIVETV")

    def test_no_geometry_means_no_parsing(self):
        cand, header, status = plate_ocr.parse_layout([{"text": "FICTIONALIA\nKX1234", "confidence": 0.9}])
        self.assertEqual((cand, header, status), ("FICTIONALIAKX1234", None, "no_geometry"))

    def test_no_guessing_or_repair(self):
        cand, _, _ = plate_ocr.parse_layout(_lines(("FICTIONALIA", 0.9, 40, 10, 200, 30), ("KX 1Z34", 0.99, 40, 40, 200, 90)))
        self.assertEqual(cand, "KX1Z34")        # Z is not "corrected" to 2

    def test_reading_keeps_raw_text_and_exposes_the_parsed_candidate_separately(self):
        rows = [[box(40, 10, 200, 30), "FICTIONALIA", 0.9], [box(40, 40, 200, 90), "KX 1234", 0.99]]
        with mock.patch.object(plate_ocr, "get_engine", return_value=FakeEngine(det_rows=rows)):
            res = plate_ocr.read_plate_crop(CROP)
        self.assertEqual(res.status, "text_read")
        self.assertEqual(res.raw_text, "FICTIONALIA\nKX 1234")          # untouched
        self.assertEqual(res.normalized, "FICTIONALIAKX1234")            # whole reading
        self.assertEqual((res.candidate, res.header_text, res.parse_status), ("KX1234", "FICTIONALIA", "header_separated"))
        self.assertNotIn("multi_line_reading_order_unverified", res.review_reasons)
        self.assertNotIn("unsupported_format", res.review_reasons)
        self.assertAlmostEqual(res.confidence, 0.9)                      # confidence is still the lowest segment score

    def test_ambiguous_layout_keeps_the_whole_reading_and_is_flagged_for_review(self):
        rows = [[box(10, 40, 60, 90), "KX", 0.99], [box(70, 40, 200, 90), "1234", 0.99]]
        with mock.patch.object(plate_ocr, "get_engine", return_value=FakeEngine(det_rows=rows)):
            res = plate_ocr.read_plate_crop(CROP)
        self.assertEqual((res.candidate, res.parse_status), (res.normalized, "ambiguous_layout"))
        self.assertIn("ambiguous_layout", res.review_reasons)

    def test_low_ocr_confidence_still_flags_a_separated_candidate(self):
        rows = [[box(40, 10, 200, 30), "FICTIONALIA", 0.5], [box(40, 40, 200, 90), "KX 1234", 0.6]]
        with mock.patch.object(plate_ocr, "get_engine", return_value=FakeEngine(det_rows=rows)):
            res = plate_ocr.read_plate_crop(CROP)
        self.assertEqual(res.parse_status, "header_separated")
        self.assertEqual(res.review_reasons[0], "low_ocr_confidence")

if __name__ == "__main__":
    unittest.main()
