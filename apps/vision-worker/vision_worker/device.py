from __future__ import annotations


def resolve_device(preference: str = "auto") -> str:
    pref = (preference or "auto").lower()
    if pref == "cpu":
        return "cpu"
    try:
        import torch

        cuda = bool(torch.cuda.is_available())
    except Exception:
        cuda = False
    if pref == "cuda":
        if not cuda:
            raise RuntimeError("CUDA requested but torch.cuda.is_available() is False")
        return "0"
    return "0" if cuda else "cpu"
