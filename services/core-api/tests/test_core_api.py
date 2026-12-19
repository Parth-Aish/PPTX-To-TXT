"""Automated tests for DeckText OS core-api."""

from __future__ import annotations

import io
import json
import sys
from pathlib import Path

import openpyxl
import pymupdf
from fastapi.testclient import TestClient
from pptx import Presentation

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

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
