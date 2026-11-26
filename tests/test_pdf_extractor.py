"""Unit and API integration tests for PDF extraction, page selection, and watermark filtering."""

from __future__ import annotations

import io

import pymupdf
import pytest
from fastapi.testclient import TestClient

from app.extractor import (
    DocumentValidationError,
    PageSelectionError,
    extract_document,
    parse_page_selection,
)
from app.main import app
from tests.test_extractor import _build_complex_pptx


def _build_test_pdf() -> io.BytesIO:
    """Build a 4-page PDF in memory with columns, de-hyphenation, headers, and watermarks."""
    doc = pymupdf.open()

    for page_idx in range(1, 5):
        page = doc.new_page(width=595, height=842)

        # Repeating top banner across all 4 pages (frequency >= 50%)
        page.insert_text((50, 35), "ACME INTERNAL DO NOT DISTRIBUTE", fontsize=9, color=(0.1, 0.1, 0.1))
        # Repeating footer with page numbers
        page.insert_text((50, 810), f"Page {page_idx} of 4", fontsize=9, color=(0.1, 0.1, 0.1))

        # Diagonal light-gray rotated watermark
        page.insert_text(
            (180, 460),
            "CONFIDENTIAL",
            fontsize=38,
            color=(0.82, 0.82, 0.82),
            rotate=0,
            morph=(pymupdf.Point(250, 440), pymupdf.Matrix(45)),
        )

        # Faint oversized horizontal background watermark
        page.insert_text((190, 320), "DRAFT", fontsize=44, color=(0.86, 0.86, 0.86))

        if page_idx == 1:
            # Full-width heading + 2-column layout + hyphenated line wrap
            page.insert_text((50, 90), "Quarterly Architecture Report", fontsize=16, color=(0.05, 0.05, 0.05))

            # Left column
            page.insert_text((50, 140), "Left Column Top", fontsize=11, color=(0.05, 0.05, 0.05))
            page.insert_text((50, 156), "High-efficiency perfor-", fontsize=11, color=(0.05, 0.05, 0.05))
            page.insert_text((50, 172), "mance under load.", fontsize=11, color=(0.05, 0.05, 0.05))

            # Right column (physically higher y than bottom of left column to verify column grouping)
            page.insert_text((320, 140), "Right Column Top", fontsize=11, color=(0.05, 0.05, 0.05))
            page.insert_text((320, 156), "Right Column Bottom", fontsize=11, color=(0.05, 0.05, 0.05))
        elif page_idx == 2:
            page.insert_text((50, 120), "Second page unique body.", fontsize=11, color=(0.05, 0.05, 0.05))
            page.insert_text((50, 150), "PROPRIETARY-TOKEN-X", fontsize=11, color=(0.05, 0.05, 0.05))
        elif page_idx == 3:
            page.insert_text((50, 120), "Third page unique body.", fontsize=11, color=(0.05, 0.05, 0.05))
        elif page_idx == 4:
            page.insert_text((50, 120), "Fourth page unique body.", fontsize=11, color=(0.05, 0.05, 0.05))

    buf = io.BytesIO(doc.tobytes())
    doc.close()
    buf.seek(0)
    return buf


def test_parse_page_selection():
    assert parse_page_selection("all", 6) == [1, 2, 3, 4, 5, 6]
    assert parse_page_selection("", 4) == [1, 2, 3, 4]
    assert parse_page_selection("1-3, 2-4, 6", 6) == [1, 2, 3, 4, 6]
    assert parse_page_selection("5-", 7) == [5, 6, 7]
    assert parse_page_selection("-2", 7) == [1, 2]

    for bad in ("0", "8", "5-2", "1,,2", "abc", "-", "1-2-3"):
        with pytest.raises(PageSelectionError):
            parse_page_selection(bad, 7)


def test_pdf_layout_dehyphenation_and_watermarks():
    pdf_buf = _build_test_pdf()

    # Watermark mode OFF preserves watermarks
    off_res = extract_document(
        pdf_buf,
        filename="report.pdf",
        watermark_mode="off",
    )
    assert off_res["file_type"] == "pdf"
    assert off_res["total_pages"] == 4
    assert off_res["selected_pages"] == 4
    assert off_res["watermark_removed_count"] == 0
    assert "CONFIDENTIAL" in off_res["text"]
    assert "ACME INTERNAL DO NOT DISTRIBUTE" in off_res["text"]

    # Balanced mode + custom watermark strips rotated, faint, repeated, and custom noise
    pdf_buf.seek(0)
    bal_res = extract_document(
        pdf_buf,
        filename="report.pdf",
        watermark_mode="balanced",
        custom_watermarks="PROPRIETARY-TOKEN-X",
    )
    txt = bal_res["text"]
    assert bal_res["watermark_removed_count"] >= 12
    assert "=== Page 1 ===" in txt
    assert "=== Page 4 ===" in txt
    assert "CONFIDENTIAL" not in txt
    assert "DRAFT" not in txt
    assert "ACME INTERNAL DO NOT DISTRIBUTE" not in txt
    assert "Page 1 of 4" not in txt
    assert "PROPRIETARY-TOKEN-X" not in txt

    # Multi-column order & de-hyphenation checks
    assert "High-efficiency performance under load." in txt
    assert (
        txt.index("Quarterly Architecture Report")
        < txt.index("Left Column Top")
        < txt.index("High-efficiency performance under load.")
        < txt.index("Right Column Top")
        < txt.index("Right Column Bottom")
    )
    assert "Second page unique body." in txt
    assert "Fourth page unique body." in txt


def test_pdf_page_selection_and_validation():
    pdf_buf = _build_test_pdf()
    res = extract_document(
        pdf_buf,
        filename="report.pdf",
        pages="1, 3-",
        watermark_mode="aggressive",
    )
    assert res["total_pages"] == 4
    assert res["selected_pages"] == 3
    assert res["skipped_pages"] == 1
    assert "=== Page 1 ===" in res["text"]
    assert "=== Page 2 ===" not in res["text"]
    assert "=== Page 3 ===" in res["text"]
    assert "=== Page 4 ===" in res["text"]

    # Encrypted PDF rejected cleanly
    enc_doc = pymupdf.open()
    enc_page = enc_doc.new_page()
    enc_page.insert_text((50, 50), "Secret")
    enc_bytes = enc_doc.tobytes(encryption=pymupdf.PDF_ENCRYPT_AES_256, user_pw="pass123", owner_pw="owner123")
    enc_doc.close()
    with pytest.raises(DocumentValidationError, match="password-protected"):
        extract_document(io.BytesIO(enc_bytes), filename="locked.pdf")


def test_api_mixed_pptx_and_pdf_and_range_errors():
    client = TestClient(app)
    pptx_buf = _build_complex_pptx()
    pdf_buf = _build_test_pdf()

    resp = client.post(
        "/api/extract",
        files=[
            ("files", ("deck.pptx", pptx_buf.getvalue(), "application/vnd.openxmlformats-officedocument.presentationml.presentation")),
            ("files", ("doc.pdf", pdf_buf.getvalue(), "application/pdf")),
        ],
        data={
            "pages": "1-2",
            "watermark_mode": "balanced",
            "include_headers": "true",
        },
    )
    assert resp.status_code == 200
    files = resp.json()["files"]
    assert len(files) == 2

    assert files[0]["file_type"] == "pptx"
    assert files[0]["total_pages"] == 4
    assert files[0]["selected_pages"] == 2
    assert files[0]["skipped_pages"] == 2
    assert "=== Slide 1: Executive Overview ===" in files[0]["text"]
    assert "=== Slide 3 ===" not in files[0]["text"]

    assert files[1]["file_type"] == "pdf"
    assert files[1]["total_pages"] == 4
    assert files[1]["selected_pages"] == 2
    assert files[1]["skipped_pages"] == 2
    assert files[1]["watermark_removed_count"] > 0
    assert "=== Page 1 ===" in files[1]["text"]
    assert "=== Page 3 ===" not in files[1]["text"]
    assert "CONFIDENTIAL" not in files[1]["text"]

    # Invalid page range returns HTTP 400
    bad_range = client.post(
        "/api/extract",
        files=[("files", ("doc.pdf", pdf_buf.getvalue(), "application/pdf"))],
        data={"pages": "2-99"},
    )
    assert bad_range.status_code == 400
    assert "exceeds document length" in bad_range.json()["detail"]

    # Invalid syntax returns HTTP 400
    bad_syntax = client.post(
        "/api/extract",
        files=[("files", ("doc.pdf", pdf_buf.getvalue(), "application/pdf"))],
        data={"pages": "1, foo"},
    )
    assert bad_syntax.status_code == 400
