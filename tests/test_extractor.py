"""Comprehensive automated tests for DeckText extractor and FastAPI endpoints."""

from __future__ import annotations

import io
import zipfile

import pytest
from fastapi.testclient import TestClient
from lxml import etree
from pptx import Presentation
from pptx.opc.constants import RELATIONSHIP_TYPE as RT
from pptx.opc.packuri import PackURI
from pptx.opc.package import Part
from pptx.oxml import parse_xml
from pptx.oxml.ns import nsdecls, qn
from pptx.util import Inches

from app.extractor import (
    MAX_FILE_SIZE_BYTES,
    PPTXTooLargeError,
    PPTXValidationError,
    extract_pptx,
    format_document,
)
from app.main import app


def _build_complex_pptx() -> io.BytesIO:
    """Programmatically construct a complex .pptx in memory for testing."""
    prs = Presentation()
    blank_layout = prs.slide_layouts[6]
    title_content_layout = prs.slide_layouts[1]

    # --- Slide 1: Title, Reading Order, Bullets, Soft Returns, Hyperlinks ---
    slide1 = prs.slides.add_slide(title_content_layout)
    slide1.shapes.title.text = "Executive\u00a0Overview"

    # Insert bottom-right box BEFORE top-left box in XML to verify (top, left) sorting
    bottom_box = slide1.shapes.add_textbox(Inches(5.0), Inches(4.5), Inches(3.5), Inches(1.0))
    bottom_box.text_frame.text = "Fourth reading item"

    top_left_box = slide1.shapes.add_textbox(Inches(0.8), Inches(1.5), Inches(3.5), Inches(1.0))
    p0 = top_left_box.text_frame.paragraphs[0]
    r0 = p0.add_run()
    r0.text = "First\x0bline break"
    p1 = top_left_box.text_frame.add_paragraph()
    p1.level = 1
    r1a = p1.add_run()
    r1a.text = "Visit "
    r1b = p1.add_run()
    r1b.text = "DeckText "
    r1b.hyperlink.address = "https://example.com/docs"
    r1c = p1.add_run()
    r1c.text = "Docs"
    r1c.hyperlink.address = "https://example.com/docs"

    # Body placeholder with nested bullet levels
    body_ph = slide1.placeholders[1]
    bp0 = body_ph.text_frame.paragraphs[0]
    bp0.text = "Second reading item"
    bp0.level = 0
    bp1 = body_ph.text_frame.add_paragraph()
    bp1.text = "Nested bullet child"
    bp1.level = 2

    # Speaker notes
    slide1.notes_slide.notes_text_frame.text = "Remind audience about Q4 target.\x0bKeep it brief."

    # --- Slide 2: Deeply Nested Groups + Table with Merged Cells ---
    slide2 = prs.slides.add_slide(title_content_layout)
    slide2.shapes.title.text = "Architecture & Metrics"

    outer_group = slide2.shapes.add_group_shape()
    inner_group = outer_group.shapes.add_group_shape()
    deep_box_b = inner_group.shapes.add_textbox(Inches(3.0), Inches(2.5), Inches(2.0), Inches(0.8))
    deep_box_b.text_frame.text = "Deep Group B"
    deep_box_a = inner_group.shapes.add_textbox(Inches(1.0), Inches(1.5), Inches(2.0), Inches(0.8))
    deep_box_a.text_frame.text = "Deep Group A"

    outer_box = outer_group.shapes.add_textbox(Inches(1.0), Inches(3.6), Inches(3.0), Inches(0.8))
    outer_box.text_frame.text = "Outer Group Item"

    # 3x3 Table with a horizontal merge in row 2
    table_shape = slide2.shapes.add_table(3, 3, Inches(0.8), Inches(4.5), Inches(6.0), Inches(1.8))
    table = table_shape.table
    table.cell(0, 0).text = "Metric"
    table.cell(0, 1).text = "Target"
    table.cell(0, 2).text = "Status"
    table.cell(1, 0).text = "Memory"
    table.cell(1, 1).text = "< 150 MB"
    table.cell(1, 2).text = "Pass"
    table.cell(2, 0).merge(table.cell(2, 1))
    table.cell(2, 0).text = "Total Summary"
    table.cell(2, 2).text = "100%"

    # --- Slide 3: SmartArt Diagram XML + Inline GraphicFrame Fallback ---
    slide3 = prs.slides.add_slide(blank_layout)

    # 3a. Real SmartArt diagramData part linked via dgm:relIds
    diagram_xml = (
        b'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        b'<dgm:dataModel xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram" '
        b'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">'
        b"  <dgm:ptLst>"
        b'    <dgm:pt modelId="0" type="doc"/>'
        b'    <dgm:pt modelId="1" type="node"><dgm:t><a:p><a:r><a:t>SmartArt Step One</a:t></a:r></a:p></dgm:t></dgm:pt>'
        b'    <dgm:pt modelId="2" type="parTrans"><dgm:t><a:p><a:r><a:t>Transition Ignored</a:t></a:r></a:p></dgm:t></dgm:pt>'
        b'    <dgm:pt modelId="3" type="node"><dgm:t><a:p><a:r><a:t>SmartArt Step Two</a:t></a:r></a:p></dgm:t></dgm:pt>'
        b"  </dgm:ptLst>"
        b"</dgm:dataModel>"
    )
    dgm_part = Part(
        PackURI("/ppt/diagrams/data1.xml"),
        "application/vnd.openxmlformats-officedocument.drawingml.diagramData+xml",
        package=slide3.part.package,
        blob=diagram_xml,
    )
    dgm_rid = slide3.part.relate_to(
        dgm_part,
        "http://schemas.openxmlformats.org/officeDocument/2006/relationships/diagramData",
    )

    graphic_frame_xml = (
        f'<p:graphicFrame {nsdecls("p", "a", "r")} '
        f'xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram">'
        f"  <p:nvGraphicFramePr>"
        f'    <p:cNvPr id="99" name="Diagram 1"/>'
        f"    <p:cNvGraphicFramePr/>"
        f"    <p:nvPr/>"
        f"  </p:nvGraphicFramePr>"
        f'  <p:xfrm><a:off x="914400" y="914400"/><a:ext cx="3657600" cy="1828800"/></p:xfrm>'
        f"  <a:graphic>"
        f'    <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/diagram">'
        f'      <dgm:relIds r:dm="{dgm_rid}"/>'
        f"    </a:graphicData>"
        f"  </a:graphic>"
        f"</p:graphicFrame>"
    )
    sp_tree = slide3._element.find(f".//{qn('p:spTree')}")
    sp_tree.append(parse_xml(graphic_frame_xml))

    # 3b. Inline mc:AlternateContent block directly in spTree (Choice vs Fallback deduplication)
    alt_xml = (
        f'<mc:AlternateContent {nsdecls("p", "a")} '
        f'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">'
        f'  <mc:Choice Requires="a14">'
        f"    <p:sp>"
        f'      <p:nvSpPr><p:cNvPr id="101" name="AltChoice"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>'
        f"      <p:spPr/>"
        f"      <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>Alternate Choice Text</a:t></a:r></a:p></p:txBody>"
        f"    </p:sp>"
        f"  </mc:Choice>"
        f"  <mc:Fallback>"
        f"    <p:sp>"
        f'      <p:nvSpPr><p:cNvPr id="102" name="AltFallback"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>'
        f"      <p:spPr/>"
        f"      <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>Fallback Should Be Skipped</a:t></a:r></a:p></p:txBody>"
        f"    </p:sp>"
        f"  </mc:Fallback>"
        f"</mc:AlternateContent>"
    )
    sp_tree.append(etree.fromstring(alt_xml))

    # --- Slide 4: Completely Empty Slide ---
    prs.slides.add_slide(blank_layout)

    buf = io.BytesIO()
    prs.save(buf)
    buf.seek(0)
    return buf


def test_full_extraction_accuracy():
    buf = _build_complex_pptx()
    res = extract_pptx(
        buf,
        filename="complex.pptx",
        include_headers=True,
        include_notes=True,
        table_format="markdown",
        strip_empty_slides=True,
    )

    assert res["filename"] == "complex.pptx"
    assert res["slide_count"] == 4
    assert res["non_empty_slide_count"] == 3

    text = res["text"]
    assert "\x0b" not in text
    assert "\u00a0" not in text

    # Slide 1 checks: header, normalized title, reading order, bullets, hyperlinks, notes
    assert "=== Slide 1: Executive Overview ===" in text
    assert "First\nline break" in text
    assert "Visit DeckText Docs (https://example.com/docs)" in text
    assert "    - Nested bullet child" in text
    assert "[Speaker Notes]\nRemind audience about Q4 target.\nKeep it brief." in text

    # Reading order: top-left (1.5") -> body (approx 1.75") -> bottom-right (4.5")
    assert text.index("First\nline break") < text.index("Second reading item") < text.index("Fourth reading item")

    # Slide 2 checks: deeply nested groups in reading order + Markdown table with merged cell
    assert "=== Slide 2: Architecture & Metrics ===" in text
    assert text.index("Deep Group A") < text.index("Deep Group B") < text.index("Outer Group Item")
    assert "| Metric | Target | Status |" in text
    assert "| Memory | < 150 MB | Pass |" in text
    assert "| Total Summary |  | 100% |" in text

    # Slide 3 checks: SmartArt diagramData + mc:AlternateContent without fallback duplication
    assert "=== Slide 3 ===" in text
    assert "SmartArt Step One" in text
    assert "SmartArt Step Two" in text
    assert "Transition Ignored" not in text
    assert "Alternate Choice Text" in text
    assert "Fallback Should Be Skipped" not in text

    # Slide 4 stripped because strip_empty_slides=True
    assert "=== Slide 4 ===" not in text


def test_formatting_toggles():
    buf = _build_complex_pptx()
    res = extract_pptx(buf, filename="toggles.pptx")
    slides = res["slides"]

    # Plain text tables, no headers, no notes, keep empty slides
    plain_text = format_document(
        slides,
        include_headers=False,
        include_notes=False,
        table_format="plain",
        strip_empty_slides=False,
    )
    assert "=== Slide 1" not in plain_text
    assert "Executive Overview" in plain_text  # Title still preserved when headers are hidden
    assert "[Speaker Notes]" not in plain_text
    assert "| Metric | Target |" not in plain_text
    assert "Metric" in plain_text and "Target" in plain_text and "< 150 MB" in plain_text

    # Keep empty slides with headers ON
    with_empty = format_document(
        slides,
        include_headers=True,
        include_notes=True,
        table_format="markdown",
        strip_empty_slides=False,
    )
    assert "=== Slide 4 ===" in with_empty


def test_validation_guards():
    with pytest.raises(PPTXValidationError, match="empty"):
        extract_pptx(io.BytesIO(b""))

    with pytest.raises(PPTXValidationError, match="signature"):
        extract_pptx(io.BytesIO(b"NOTAZIPFILE"))

    # Valid ZIP but missing ppt/presentation.xml
    non_pptx_zip = io.BytesIO()
    with zipfile.ZipFile(non_pptx_zip, "w") as zf:
        zf.writestr("hello.txt", "world")
    non_pptx_zip.seek(0)
    with pytest.raises(PPTXValidationError, match="valid .pptx"):
        extract_pptx(non_pptx_zip)

    # Oversized stream (> 25 MB)
    huge = io.BytesIO(b"PK\x03\x04" + b"\x00" * (MAX_FILE_SIZE_BYTES + 1))
    with pytest.raises(PPTXTooLargeError):
        extract_pptx(huge)


def test_fastapi_endpoints():
    client = TestClient(app)

    # Index & health
    home = client.get("/")
    assert home.status_code == 200
    assert "DeckText" in home.text

    health = client.get("/health")
    assert health.status_code == 200
    assert health.json()["status"] == "ok"

    # Extract JSON (batch of 2)
    buf1 = _build_complex_pptx()
    buf2 = _build_complex_pptx()
    resp = client.post(
        "/api/extract",
        files=[
            ("files", ("alpha.pptx", buf1.getvalue(), "application/vnd.openxmlformats-officedocument.presentationml.presentation")),
            ("files", ("beta.pptx", buf2.getvalue(), "application/vnd.openxmlformats-officedocument.presentationml.presentation")),
        ],
        data={"table_format": "markdown", "include_notes": "true"},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert len(body["files"]) == 2
    assert body["files"][0]["filename"] == "alpha.pptx"
    assert body["files"][1]["filename"] == "beta.pptx"
    assert "SmartArt Step One" in body["files"][0]["text"]

    # Extract plain text response
    resp_txt = client.post(
        "/api/extract",
        files=[("files", ("alpha.pptx", buf1.getvalue(), "application/octet-stream"))],
        data={"output": "text"},
    )
    assert resp_txt.status_code == 200
    assert resp_txt.headers["content-type"].startswith("text/plain")
    assert "=== Slide 1: Executive Overview ===" in resp_txt.text

    # Invalid file returns HTTP 422
    bad_resp = client.post(
        "/api/extract",
        files=[("files", ("fake.pptx", b"not-a-zip", "application/octet-stream"))],
    )
    assert bad_resp.status_code == 422
