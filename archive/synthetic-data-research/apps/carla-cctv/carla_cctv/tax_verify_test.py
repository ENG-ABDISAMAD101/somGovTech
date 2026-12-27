"""Unit tests for tax display priority (no Mongo required)."""

from tax_verify import display_priority


def test_unreadable():
    d = display_priority(ocr_status="UNREADABLE", tax_status=None, license_status=None, registry=None)
    assert d["display_status"] == "UNREADABLE"
    assert d["color"] == "gray"


def test_unpaid_over_expired():
    d = display_priority(ocr_status="OK", tax_status="RED", license_status="expired", registry="matched")
    assert d["display_status"] == "UNPAID"
    assert "TAX_UNPAID" in d["conditions"]
    assert "LICENSE_EXPIRED" in d["conditions"]


def test_expired_when_tax_paid():
    d = display_priority(ocr_status="OK", tax_status="GREEN", license_status="expired", registry="matched")
    assert d["display_status"] == "EXPIRED"
    assert d["color"] == "yellow"


def test_paid():
    d = display_priority(ocr_status="OK", tax_status="GREEN", license_status="valid", registry="matched")
    assert d["display_status"] == "PAID"
    assert d["color"] == "green"


def test_not_registered():
    d = display_priority(ocr_status="OK", tax_status=None, license_status=None, registry="missing")
    assert d["display_status"] == "NOT_REGISTERED"


if __name__ == "__main__":
    test_unreadable()
    test_unpaid_over_expired()
    test_expired_when_tax_paid()
    test_paid()
    test_not_registered()
    print("tax_verify_test OK")
