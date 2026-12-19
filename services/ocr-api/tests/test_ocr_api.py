"""Tests for ocr-api validating magic bytes, page limits, and OCRmyPDF integration."""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path
from unittest.mock import patch

import pymupdf
import pytest
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from app.main import _allowed_origins, app  # noqa: E402

client = TestClient(app)


def _make_pdf(num_pages: int = 1) -> bytes:
    doc = pymupdf.open()
    for i in range(num_pages):
        pg = doc.new_page()
        pg.insert_text((72, 100), f"OCR test page {i + 1}")
    raw = doc.tobytes()
    doc.close()
    return raw


def test_health():
    res = client.get("/health")
    assert res.status_code == 200
    assert res.json()["service"] == "ocr-api"
    assert res.json()["max_ocr_pages"] == 20


def test_rejects_invalid_magic_bytes():
    res = client.post(
        "/api/pdf/ocr",
        files={"file": ("bad.pdf", b"not-a-pdf", "application/pdf")},
    )
    assert res.status_code == 400
    assert "signature" in res.json()["detail"].lower()


def test_enforces_max_ocr_pages_cap():
    too_big = _make_pdf(22)
    res = client.post(
        "/api/pdf/ocr",
        files={"file": ("22p.pdf", too_big, "application/pdf")},
    )
    assert res.status_code == 400
    assert "safety cap" in res.json()["detail"].lower()


def test_ocr_pdf_executes_when_binary_available():
    pdf_in = _make_pdf(2)

    def fake_ocr(cmd, **_kwargs):
        out_path = Path(cmd[-1])
        out_path.write_bytes(pdf_in)
        return subprocess.CompletedProcess(cmd, 0, b"", b"")

    with (
        patch("app.main.shutil.which", return_value="/usr/bin/ocrmypdf"),
        patch("app.main.subprocess.run", side_effect=fake_ocr),
    ):
        res_pdf = client.post(
            "/api/pdf/ocr",
            files={"file": ("scan.pdf", pdf_in, "application/pdf")},
            data={"language": "eng+hin", "output": "pdf"},
        )
        assert res_pdf.status_code == 200
        assert res_pdf.content.startswith(b"%PDF-")

        res_json = client.post(
            "/api/pdf/ocr",
            files={"file": ("scan.pdf", pdf_in, "application/pdf")},
            data={"language": "eng", "output": "json"},
        )
        assert res_json.status_code == 200
        assert "OCR test page 1" in res_json.json()["text"]


def test_allowed_origins_default_locked(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.delenv("ALLOWED_ORIGINS", raising=False)
    assert _allowed_origins() == ["https://decktext-os.vercel.app"]

    monkeypatch.setenv("ALLOWED_ORIGINS", "   ")
    assert _allowed_origins() == ["https://decktext-os.vercel.app"]

    monkeypatch.setenv("ALLOWED_ORIGINS", "*")
    assert _allowed_origins() == ["*"]
