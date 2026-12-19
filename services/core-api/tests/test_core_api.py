"""Automated tests for DeckText OS core-api."""

from __future__ import annotations

import io
import json
import subprocess
import sys
from pathlib import Path
from unittest.mock import patch

import openpyxl
import pymupdf
import pytest
from fastapi.testclient import TestClient
from pptx import Presentation

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from app.common import get_allowed_origins  # noqa: E402
from app.main import app  # noqa: E402

client = TestClient(app)


def _make_sample_pdf(
    pages: list[str] | None = None, watermark: str | None = None
) -> bytes:
    doc = pymupdf.open()
    for body in pages or [
        "Quarterly Engineering Brief\nContact: security@decktext.io or +1-555-019-8234.",
        "Second Page Narrative\nSystem latency stays under 50 ms across nodes.",
    ]:
        page = doc.new_page(width=595, height=842)
        if watermark:
            for y in (70, 420):
                page.insert_text((72, y), watermark, fontsize=11, color=(0.82, 0.82, 0.82))
        page.insert_text((72, 160), body, fontsize=12, color=(0, 0, 0))
    raw = doc.tobytes()
    doc.close()
    return raw


def _make_sample_pptx() -> bytes:
    prs = Presentation()
    s1 = prs.slides.add_slide(prs.slide_layouts[1])
    s1.shapes.title.text = "Slide One Title"
    s1.placeholders[1].text = "Clean slide bullet one."
    s2 = prs.slides.add_slide(prs.slide_layouts[1])
    s2.shapes.title.text = "Slide Two Skip"
    buf = io.BytesIO()
    prs.save(buf)
    return buf.getvalue()


def test_health():
    res = client.get("/health")
    assert res.status_code == 200
    body = res.json()
    assert body["status"] == "nominal"
    assert body["service"] == "core-api"
    assert body["ram_mb"] > 0


def test_magic_byte_rejection():
    res = client.post(
        "/api/pdf/compress",
        files={"file": ("fake.pdf", b"not-a-pdf-payload", "application/pdf")},
    )
    assert res.status_code == 400
    assert "signature" in res.json()["detail"].lower()


def test_decktext_extract_pptx_and_watermark_pdf():
    pptx_bytes = _make_sample_pptx()
    res_pptx = client.post(
        "/api/decktext/extract",
        files={"file": ("deck.pptx", pptx_bytes, "application/vnd.openxmlformats-officedocument.presentationml.presentation")},
        data={"pages": "1", "output": "json"},
    )
    assert res_pptx.status_code == 200
    data_pptx = res_pptx.json()
    assert "Slide One Title" in data_pptx["text"]
    assert "Slide Two Skip" not in data_pptx["text"]

    pdf_bytes = _make_sample_pdf(
        pages=["Body line A", "Body line B", "Body line C"],
        watermark="CONFIDENTIAL DRAFT",
    )
    res_pdf = client.post(
        "/api/decktext/extract",
        files={"file": ("notes.pdf", pdf_bytes, "application/pdf")},
        data={"pages": "1-2", "watermark_mode": "aggressive", "output": "json"},
    )
    assert res_pdf.status_code == 200
    data_pdf = res_pdf.json()
    assert data_pdf["selected_pages"] == 2
    assert "CONFIDENTIAL DRAFT" not in data_pdf["text"]
    assert "Body line A" in data_pdf["text"]


def test_compress_and_repair_pdf():
    pdf_bytes = _make_sample_pdf()
    res = client.post(
        "/api/pdf/compress",
        files={"file": ("sample.pdf", pdf_bytes, "application/pdf")},
        data={"level": "medium"},
    )
    assert res.status_code == 200
    assert b"%PDF-" in res.content[:16]
    assert int(res.headers["X-Original-Bytes"]) == len(pdf_bytes)
    assert int(res.headers["X-Compressed-Bytes"]) == len(res.content)

    rep = client.post(
        "/api/pdf/repair",
        files={"file": ("sample.pdf", pdf_bytes, "application/pdf")},
    )
    assert rep.status_code == 200
    assert b"%PDF-" in rep.content[:16]


def test_protect_and_unlock_pdf():
    pdf_bytes = _make_sample_pdf()
    prot = client.post(
        "/api/pdf/protect",
        files={"file": ("doc.pdf", pdf_bytes, "application/pdf")},
        data={"password": "spacex-password"},
    )
    assert prot.status_code == 200

    wrong_unlock = client.post(
        "/api/pdf/unlock",
        files={"file": ("locked.pdf", prot.content, "application/pdf")},
        data={"password": "wrong"},
    )
    assert wrong_unlock.status_code == 401

    good_unlock = client.post(
        "/api/pdf/unlock",
        files={"file": ("locked.pdf", prot.content, "application/pdf")},
        data={"password": "spacex-password"},
    )
    assert good_unlock.status_code == 200
    doc = pymupdf.open(stream=good_unlock.content, filetype="pdf")
    assert not doc.needs_pass
    doc.close()


def test_permanent_redaction_strips_underlying_text():
    pdf_bytes = _make_sample_pdf()
    res = client.post(
        "/api/pdf/redact",
        files={"file": ("secret.pdf", pdf_bytes, "application/pdf")},
        data={
            "redact_emails": "true",
            "redact_phones": "true",
            "keywords": "Brief",
        },
    )
    assert res.status_code == 200
    doc = pymupdf.open(stream=res.content, filetype="pdf")
    extracted = "\n".join(page.get_text("text") for page in doc)
    doc.close()
    assert "security@decktext.io" not in extracted
    assert "555-019-8234" not in extracted


def test_conversions_and_translate_blocks():
    pdf_bytes = _make_sample_pdf()
    md = client.post(
        "/api/convert/pdf-to-markdown",
        files={"file": ("in.pdf", pdf_bytes, "application/pdf")},
    )
    assert md.status_code == 200
    assert "Narrative" in md.json()["markdown"]

    xlsx = client.post(
        "/api/convert/pdf-to-excel",
        files={"file": ("in.pdf", pdf_bytes, "application/pdf")},
    )
    assert xlsx.status_code == 200
    wb = openpyxl.load_workbook(io.BytesIO(xlsx.content))
    assert len(wb.sheetnames) >= 1

    blocks_res = client.post(
        "/api/translate/extract-blocks",
        files={"file": ("in.pdf", pdf_bytes, "application/pdf")},
    )
    assert blocks_res.status_code == 200
    blocks = blocks_res.json()["blocks"]
    assert len(blocks) >= 1

    blocks[0]["text"] = "Translated Title Header"
    recon = client.post(
        "/api/translate/reconstruct",
        files={"file": ("in.pdf", pdf_bytes, "application/pdf")},
        data={"blocks_json": json.dumps(blocks[:1])},
    )
    assert recon.status_code == 200
    doc = pymupdf.open(stream=recon.content, filetype="pdf")
    assert "Translated Title Header" in doc[0].get_text("text")
    doc.close()


def test_compress_pdf_never_grows_tiny_pdf():
    doc = pymupdf.open()
    page = doc.new_page(width=595, height=842)
    page.insert_text((72, 100), "Tiny text PDF payload.", fontsize=12, color=(0, 0, 0))
    tiny_pdf = doc.tobytes(garbage=4, deflate=True)
    doc.close()

    def fake_bloated_gs(cmd, **_kwargs):
        out_arg = next(a for a in cmd if a.startswith("-sOutputFile="))
        out_file = Path(out_arg.split("=", 1)[1])
        out_file.write_bytes(tiny_pdf + b"\n" + b"%bloat" * 400)
        return subprocess.CompletedProcess(cmd, 0, b"", b"")

    with (
        patch("app.main.shutil.which", return_value="/usr/bin/gs"),
        patch("app.main.subprocess.run", side_effect=fake_bloated_gs),
    ):
        res = client.post(
            "/api/pdf/compress",
            files={"file": ("tiny.pdf", tiny_pdf, "application/pdf")},
            data={"level": "medium"},
        )

    assert res.status_code == 200
    assert len(res.content) <= len(tiny_pdf)
    assert int(res.headers["X-Compressed-Bytes"]) <= len(tiny_pdf)
    assert res.headers["X-Engine"] in {"original-optimal", "pymupdf"}


def test_decktext_balanced_preserves_sole_top_margin_line():
    doc = pymupdf.open()
    for i in (1, 2):
        page = doc.new_page(width=595, height=842)
        page.insert_text((72, 70), f"DeckText Live Audit A — Page {i}", fontsize=12, color=(0, 0, 0))
    pdf_bytes = doc.tobytes()
    doc.close()

    res = client.post(
        "/api/decktext/extract",
        files={"file": ("audit.pdf", pdf_bytes, "application/pdf")},
        data={"watermark_mode": "balanced", "output": "json"},
    )
    assert res.status_code == 200
    data = res.json()
    assert "DeckText Live Audit A" in data["text"]
    assert "Page 1" in data["text"]
    assert "Page 2" in data["text"]
    assert data["watermark_removed_count"] == 0

    # Faint watermark on the same page should still be stripped while preserving the sole dark header
    doc_wm = pymupdf.open()
    for i in (1, 2):
        page = doc_wm.new_page(width=595, height=842)
        page.insert_text((72, 70), f"DeckText Live Audit A — Page {i}", fontsize=12, color=(0, 0, 0))
        page.insert_text((72, 420), "FAINT WATERMARK", fontsize=12, color=(0.86, 0.86, 0.86))
    pdf_wm = doc_wm.tobytes()
    doc_wm.close()

    res_wm = client.post(
        "/api/decktext/extract",
        files={"file": ("audit_wm.pdf", pdf_wm, "application/pdf")},
        data={"watermark_mode": "balanced", "output": "json"},
    )
    assert res_wm.status_code == 200
    data_wm = res_wm.json()
    assert "DeckText Live Audit A" in data_wm["text"]
    assert "FAINT WATERMARK" not in data_wm["text"]
    assert data_wm["watermark_removed_count"] == 2


def test_allowed_origins_default_locked(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.delenv("ALLOWED_ORIGINS", raising=False)
    assert get_allowed_origins() == ["https://decktext-os.vercel.app"]

    monkeypatch.setenv("ALLOWED_ORIGINS", "   ")
    assert get_allowed_origins() == ["https://decktext-os.vercel.app"]

    monkeypatch.setenv("ALLOWED_ORIGINS", "*")
    assert get_allowed_origins() == ["*"]
