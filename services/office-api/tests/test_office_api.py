"""Tests for office-api including SSRF protections and mocked LibreOffice/WeasyPrint."""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient
import pytest

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from app.main import _allowed_origins, app  # noqa: E402

client = TestClient(app)


def test_health():
    res = client.get("/health")
    assert res.status_code == 200
    body = res.json()
    assert body["status"] == "nominal"
    assert body["service"] == "office-api"


def test_ssrf_blocks_private_and_loopback_urls():
    for bad_url in (
        "http://127.0.0.1:8000/secret",
        "http://localhost/admin",
        "http://169.254.169.254/latest/meta-data/",
        "http://10.0.0.5/internal",
        "http://192.168.1.1/router",
        "http://172.16.0.10/",
        "http://[::1]:8000/",
        "file:///etc/passwd",
    ):
        res = client.post("/api/convert/html-to-pdf", data={"url": bad_url})
        assert res.status_code in (400, 403), f"Expected SSRF rejection for {bad_url}"


def test_office_to_pdf_magic_byte_rejection():
    res = client.post(
        "/api/convert/office-to-pdf",
        files={"file": ("malware.docx", b"not-zip-or-ole", "application/octet-stream")},
    )
    assert res.status_code == 400
    assert "signature" in res.json()["detail"].lower()


def test_office_to_pdf_executes_headless_when_binary_available():
    fake_ooxml = b"PK\x03\x04fake-docx-content"

    def fake_run(cmd, **_kwargs):
        out_dir = Path(cmd[cmd.index("--outdir") + 1])
        (out_dir / "input.pdf").write_bytes(b"%PDF-1.4\n%fake-libreoffice-out\n")
        return subprocess.CompletedProcess(cmd, 0, b"", b"")

    with (
        patch("app.main.shutil.which", return_value="/usr/bin/libreoffice"),
        patch("app.main.subprocess.run", side_effect=fake_run),
    ):
        res = client.post(
            "/api/convert/office-to-pdf",
            files={"file": ("report.docx", fake_ooxml, "application/vnd.openxmlformats-officedocument.wordprocessingml.document")},
        )
    assert res.status_code == 200
    assert res.content.startswith(b"%PDF-")


def test_html_to_pdf_upload_contract_with_renderer():
    with patch("app.main._render_html_to_pdf_bytes", return_value=b"%PDF-1.4\n%weasy-mock\n"):
        res = client.post(
            "/api/convert/html-to-pdf",
            files={"file": ("index.html", b"<!doctype html><html><body><h1>Hi</h1></body></html>", "text/html")},
            data={"page_size": "A4", "margin_mm": "12"},
        )
    assert res.status_code == 200
    assert res.content.startswith(b"%PDF-")


def test_allowed_origins_default_locked(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.delenv("ALLOWED_ORIGINS", raising=False)
    assert _allowed_origins() == ["https://decktext-os.vercel.app"]

    monkeypatch.setenv("ALLOWED_ORIGINS", "   ")
    assert _allowed_origins() == ["https://decktext-os.vercel.app"]

    monkeypatch.setenv("ALLOWED_ORIGINS", "*")
    assert _allowed_origins() == ["*"]
