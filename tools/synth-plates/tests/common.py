import copy
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
REPO = ROOT.parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from synth.spec import load_config  # noqa: E402


def pilot_cfg():
    return copy.deepcopy(load_config(ROOT / "config" / "pilot.json"))


def tiny_cfg(profiles=("night",)):
    """6 bases (one per category, all in train) x (clean + len(profiles)) images. Used for determinism runs."""
    from synth.spec import CATEGORY_ORDER

    cfg = pilot_cfg()
    cfg["counts"] = {c: {"train": 1, "val": 0, "test": 0} for c in CATEGORY_ORDER}
    cfg["require_all_splits"] = False
    cfg["derivative_profiles"] = list(profiles)
    cfg["derivatives_per_base"] = len(profiles)
    cfg["dataset_id"] = "pilot-tiny"
    return cfg


def tempdir():
    """Isolated temp dir (under the OS temp dir); removed by the caller's cleanup()."""
    return tempfile.TemporaryDirectory(prefix="somgov-synth-test-")
