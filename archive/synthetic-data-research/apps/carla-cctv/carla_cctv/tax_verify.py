"""Local tax display helpers for the CARLA bridge.

Authoritative tax is computed by SOMGOV API (deriveTaxStatus + license).
This module only maps API payloads → dashboard priority labels.
Tax and licence stay separate.
"""

from __future__ import annotations

from typing import Any


def display_priority(
    *,
    ocr_status: str,
    tax_status: str | None,
    license_status: str | None,
    registry: str | None,
) -> dict[str, Any]:
    """Return dashboard alert colour + conditions (never mutates DB)."""
    conditions: list[str] = []

    if ocr_status in ("UNREADABLE", "LOW_CONFIDENCE"):
        conditions.append(ocr_status)
        return {
            "display_status": ocr_status,
            "color": "gray",
            "priority": 0,
            "conditions": conditions,
            "tax_status": tax_status,
            "license_status": license_status,
            "registry": registry,
        }

    if registry in ("missing", "unmatched", None) and not tax_status:
        conditions.append("NOT_REGISTERED")
        return {
            "display_status": "NOT_REGISTERED",
            "color": "gray",
            "priority": 1,
            "conditions": conditions,
            "tax_status": "GRAY",
            "license_status": license_status,
            "registry": registry or "missing",
        }

    if tax_status == "RED":
        conditions.append("TAX_UNPAID")
    elif tax_status == "GREEN":
        conditions.append("TAX_PAID")
    elif tax_status == "GRAY":
        conditions.append("TAX_UNKNOWN")

    if license_status == "expired":
        conditions.append("LICENSE_EXPIRED")

    # Priority: unpaid tax > expired licence > paid > unknown
    if "TAX_UNPAID" in conditions:
        display, color, priority = "UNPAID", "red", 3
    elif "LICENSE_EXPIRED" in conditions:
        display, color, priority = "EXPIRED", "yellow", 2
    elif "TAX_PAID" in conditions:
        display, color, priority = "PAID", "green", 1
    else:
        display, color, priority = "UNKNOWN", "gray", 1

    return {
        "display_status": display,
        "color": color,
        "priority": priority,
        "conditions": conditions,
        "tax_status": tax_status,
        "license_status": license_status,
        "registry": registry,
    }
