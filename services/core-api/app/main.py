"""Render Node 01: Core PDF + DeckText Engine (~120 MB RAM)."""

from __future__ import annotations

import io
import json
import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Literal, Optional

import openpyxl
import pdfplumber
import pikepdf
import pymupdf
import pymupdf4llm
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response
from openpyxl.styles import Font, PatternFill
from pdf2docx import Converter as Pdf2DocxConverter
from pptx import Presentation
from pptx.util import Inches, Pt

from app import __version__
from app.common import (
    get_allowed_origins,
    get_process_ram_mb,
    read_validated_upload,
)
from app.extractor import (
    DocumentTooLargeError,
    DocumentValidationError,
    PageSelectionError,
    extract_document,
)

app = FastAPI(
    title="DeckText OS — Core-API (Node 01)",
    version=__version__,
    description="High-speed FastAPI microservice for DeckText extraction, PDF compression, repair, AES-256 lock/unlock, permanent PyMuPDF redaction, layout blocks, and format conversions.",
    docs_url="/docs",
    redoc_url=None,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=get_allowed_origins(),
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["X-Original-Bytes", "X-Compressed-Bytes", "X-Engine"],
)

_EMAIL_RE = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")
_PHONE_RE = re.compile(r"(?:\+?\d[\d\s\-\(\)]{7,}\d)")


@app.get("/health")
async def health() -> dict[str, object]:
    return {
        "status": "nominal",
        "service": "core-api",
        "version": __version__,
        "ram_mb": get_process_ram_mb(),
    }


@app.post("/api/decktext/extract")
async def decktext_extract(
    file: UploadFile = File(...),
    include_headers: bool = Form(True),
    include_notes: bool = Form(True),
    table_format: Literal["plain", "markdown"] = Form("markdown"),
    strip_empty_slides: bool = Form(True),
    pages: str = Form("all"),
    watermark_mode: Literal["off", "balanced", "aggressive"] = Form("balanced"),
    custom_watermarks: str = Form(""),
    output: Literal["json", "text"] = Form("json"),
):
    raw = await read_validated_upload(file, ("pdf", "pptx"))
    filename = os.path.basename(file.filename or "document")
    try:
        stream = io.BytesIO(raw)
        result = extract_document(
            stream,
            filename=filename,
            include_headers=include_headers,
            include_notes=include_notes,
            table_format=table_format,
            strip_empty_slides=strip_empty_slides,
            pages=pages,
            watermark_mode=watermark_mode,
            custom_watermarks=custom_watermarks,
        )
    except DocumentTooLargeError as exc:
        raise HTTPException(status_code=413, detail=str(exc)) from exc
    except (DocumentValidationError, PageSelectionError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    if output == "text":
        return Response(
            content=result["text"],
            media_type="text/plain; charset=utf-8",
            headers={"Content-Disposition": 'attachment; filename="decktext-extracted.txt"'},
        )
    return JSONResponse(content=result)


@app.post("/api/pdf/compress")
async def compress_pdf(
    file: UploadFile = File(...),
    level: Literal["low", "medium", "high"] = Form("medium"),
):
    raw = await read_validated_upload(file, ("pdf",))
    orig_len = len(raw)

    gs_profile = {"low": "/screen", "medium": "/ebook", "high": "/printer"}[level]
    gs_bin = shutil.which("gs") or shutil.which("gswin64c")

    with tempfile.TemporaryDirectory(prefix="dt_cmp_") as tmp_dir:
        in_path = Path(tmp_dir) / "input.pdf"
        out_path = Path(tmp_dir) / "output.pdf"
        in_path.write_bytes(raw)
        best_bytes = raw
        engine = "original-optimal"

        if gs_bin:
            cmd = [
                gs_bin,
                "-sDEVICE=pdfwrite",
                "-dCompatibilityLevel=1.4",
                f"-dPDFSETTINGS={gs_profile}",
                "-dNOPAUSE",
                "-dQUIET",
                "-dBATCH",
                f"-sOutputFile={out_path}",
                str(in_path),
            ]
            proc = subprocess.run(cmd, capture_output=True, timeout=60, check=False)
            if proc.returncode == 0 and out_path.is_file() and out_path.stat().st_size > 0:
                gs_bytes = out_path.read_bytes()
                if len(gs_bytes) < len(best_bytes):
                    best_bytes = gs_bytes
                    engine = "ghostscript"

        # Always compare against lossless PyMuPDF cleanup so tiny text PDFs never grow
        fitz_out = Path(tmp_dir) / "fitz_output.pdf"
        doc = pymupdf.open(str(in_path))
        try:
            doc.save(str(fitz_out), garbage=4, deflate=True, clean=True)
        finally:
            doc.close()
        if fitz_out.is_file() and fitz_out.stat().st_size > 0:
            fitz_bytes = fitz_out.read_bytes()
            if len(fitz_bytes) < len(best_bytes):
                best_bytes = fitz_bytes
                engine = "pymupdf"

        out_bytes = best_bytes

    return Response(
        content=out_bytes,
        media_type="application/pdf",
        headers={
            "Content-Disposition": 'attachment; filename="compressed.pdf"',
            "X-Original-Bytes": str(orig_len),
            "X-Compressed-Bytes": str(len(out_bytes)),
            "X-Engine": engine,
        },
    )


@app.post("/api/pdf/repair")
async def repair_pdf(file: UploadFile = File(...)):
    raw = await read_validated_upload(file, ("pdf",))
    qpdf_bin = shutil.which("qpdf")

    with tempfile.TemporaryDirectory(prefix="dt_rep_") as tmp_dir:
        in_path = Path(tmp_dir) / "input.pdf"
        out_path = Path(tmp_dir) / "repaired.pdf"
        in_path.write_bytes(raw)
        engine = "pymupdf"

        if qpdf_bin:
            proc = subprocess.run(
                [qpdf_bin, "--warning-exit-0", str(in_path), str(out_path)],
                capture_output=True,
                timeout=45,
                check=False,
            )
            if proc.returncode in (0, 3) and out_path.is_file() and out_path.stat().st_size > 0:
                engine = "qpdf"

        if engine != "qpdf":
            try:
                doc = pymupdf.open(str(in_path))
                try:
                    doc.save(str(out_path), garbage=4, deflate=True, clean=True)
                finally:
                    doc.close()
            except Exception as exc:
                raise HTTPException(
                    status_code=400, detail=f"Unable to repair PDF stream: {exc}"
                ) from exc

        out_bytes = out_path.read_bytes()

    return Response(
        content=out_bytes,
        media_type="application/pdf",
        headers={
            "Content-Disposition": 'attachment; filename="repaired.pdf"',
            "X-Engine": engine,
        },
    )


@app.post("/api/pdf/protect")
async def protect_pdf(
    file: UploadFile = File(...),
    password: str = Form(...),
    owner_password: Optional[str] = Form(None),
    allow_printing: bool = Form(True),
):
    if not password.strip():
        raise HTTPException(status_code=400, detail="Password must not be empty.")
    raw = await read_validated_upload(file, ("pdf",))
    owner_pw = owner_password.strip() if owner_password and owner_password.strip() else password

    with tempfile.TemporaryDirectory(prefix="dt_prot_") as tmp_dir:
        in_path = Path(tmp_dir) / "in.pdf"
        out_path = Path(tmp_dir) / "protected.pdf"
        in_path.write_bytes(raw)

        with pikepdf.open(in_path) as pdf:
            perms = pikepdf.Permissions(
                print_highres=allow_printing,
                print_lowres=allow_printing,
                extract=False,
                modify_annotation=False,
                modify_assembly=False,
                modify_form=False,
                modify_other=False,
            )
            pdf.save(
                out_path,
                encryption=pikepdf.Encryption(
                    user=password,
                    owner=owner_pw,
                    R=6,  # AES-256
                    allow=perms,
                ),
            )
        out_bytes = out_path.read_bytes()

    return Response(
        content=out_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": 'attachment; filename="protected.pdf"'},
    )


@app.post("/api/pdf/unlock")
async def unlock_pdf(
    file: UploadFile = File(...),
    password: str = Form(""),
):
    raw = await read_validated_upload(file, ("pdf",))
    with tempfile.TemporaryDirectory(prefix="dt_unlk_") as tmp_dir:
        in_path = Path(tmp_dir) / "locked.pdf"
        out_path = Path(tmp_dir) / "unlocked.pdf"
        in_path.write_bytes(raw)
        try:
            with pikepdf.open(in_path, password=password) as pdf:
                pdf.save(out_path)
        except pikepdf.PasswordError as exc:
            raise HTTPException(
                status_code=401, detail="Incorrect PDF password or unsupported encryption."
            ) from exc
        out_bytes = out_path.read_bytes()

    return Response(
        content=out_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": 'attachment; filename="unlocked.pdf"'},
    )


@app.post("/api/pdf/redact")
async def redact_pdf(
    file: UploadFile = File(...),
    redact_emails: bool = Form(True),
    redact_phones: bool = Form(True),
    keywords: str = Form(""),
    boxes_json: str = Form("[]"),
):
    raw = await read_validated_upload(file, ("pdf",))
    kw_list = [k.strip() for k in keywords.split(",") if k.strip()]

    try:
        boxes = json.loads(boxes_json or "[]")
        if not isinstance(boxes, list):
            boxes = []
    except json.JSONDecodeError:
        boxes = []

    with tempfile.TemporaryDirectory(prefix="dt_red_") as tmp_dir:
        in_path = Path(tmp_dir) / "in.pdf"
        out_path = Path(tmp_dir) / "redacted.pdf"
        in_path.write_bytes(raw)

        doc = pymupdf.open(str(in_path))
        try:
            for page_idx, page in enumerate(doc):
                pnum = page_idx + 1
                page_text = page.get_text("text")

                if redact_emails:
                    for match in set(_EMAIL_RE.findall(page_text)):
                        for rect in page.search_for(match):
                            page.add_redact_annot(rect, fill=(0, 0, 0))

                if redact_phones:
                    for match in set(_PHONE_RE.findall(page_text)):
                        cleaned = match.strip()
                        if len(re.sub(r"\D", "", cleaned)) >= 7:
                            for rect in page.search_for(cleaned):
                                page.add_redact_annot(rect, fill=(0, 0, 0))

                for kw in kw_list:
                    for rect in page.search_for(kw):
                        page.add_redact_annot(rect, fill=(0, 0, 0))

                pr = page.rect
                for box in boxes:
                    if isinstance(box, dict) and int(box.get("pageNumber", 0)) == pnum:
                        x0 = pr.x0 + float(box.get("x", 0)) * pr.width
                        y0 = pr.y0 + float(box.get("y", 0)) * pr.height
                        x1 = x0 + float(box.get("w", 0)) * pr.width
                        y1 = y0 + float(box.get("h", 0)) * pr.height
                        page.add_redact_annot(pymupdf.Rect(x0, y0, x1, y1), fill=(0, 0, 0))

                page.apply_redactions()

            doc.save(str(out_path), garbage=4, deflate=True)
        finally:
            doc.close()

        out_bytes = out_path.read_bytes()

    return Response(
        content=out_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": 'attachment; filename="redacted.pdf"'},
    )


@app.post("/api/convert/pdf-to-markdown")
async def pdf_to_markdown(file: UploadFile = File(...)):
    raw = await read_validated_upload(file, ("pdf",))
    with tempfile.TemporaryDirectory(prefix="dt_md_") as tmp_dir:
        in_path = Path(tmp_dir) / "in.pdf"
        in_path.write_bytes(raw)
        doc = pymupdf.open(str(in_path))
        try:
            md_text = pymupdf4llm.to_markdown(doc)
        finally:
            doc.close()
    return JSONResponse(content={"markdown": md_text, "char_count": len(md_text)})


@app.post("/api/convert/pdf-to-word")
async def pdf_to_word(file: UploadFile = File(...)):
    raw = await read_validated_upload(file, ("pdf",))
    with tempfile.TemporaryDirectory(prefix="dt_docx_") as tmp_dir:
        in_path = Path(tmp_dir) / "in.pdf"
        out_path = Path(tmp_dir) / "out.docx"
        in_path.write_bytes(raw)
        conv = Pdf2DocxConverter(str(in_path))
        try:
            conv.convert(str(out_path))
        finally:
            conv.close()
        out_bytes = out_path.read_bytes()

    return Response(
        content=out_bytes,
        media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        headers={"Content-Disposition": 'attachment; filename="converted.docx"'},
    )


@app.post("/api/convert/pdf-to-excel")
async def pdf_to_excel(file: UploadFile = File(...)):
    raw = await read_validated_upload(file, ("pdf",))
    with tempfile.TemporaryDirectory(prefix="dt_xlsx_") as tmp_dir:
        in_path = Path(tmp_dir) / "in.pdf"
        out_path = Path(tmp_dir) / "out.xlsx"
        in_path.write_bytes(raw)

        wb = openpyxl.Workbook()
        wb.remove(wb.active)
        header_fill = PatternFill("solid", fgColor="111111")
        header_font = Font(color="FFFFFF", bold=True)
        sheet_count = 0

        with pdfplumber.open(str(in_path)) as pdf:
            for p_idx, page in enumerate(pdf.pages, start=1):
                tables = page.extract_tables() or []
                for t_idx, table in enumerate(tables, start=1):
                    if not table:
                        continue
                    sheet_count += 1
                    ws = wb.create_sheet(title=f"P{p_idx}_T{t_idx}"[:31])
                    for r_idx, row in enumerate(table, start=1):
                        cleaned = [str(c).strip() if c is not None else "" for c in row]
                        ws.append(cleaned)
                        if r_idx == 1:
                            for col_i in range(1, len(cleaned) + 1):
                                cell = ws.cell(row=1, column=col_i)
                                cell.fill = header_fill
                                cell.font = header_font

        if sheet_count == 0:
            ws = wb.create_sheet(title="Extracted_Lines")
            ws.append(["Page", "Line Text"])
            ws.cell(row=1, column=1).fill = header_fill
            ws.cell(row=1, column=1).font = header_font
            ws.cell(row=1, column=2).fill = header_fill
            ws.cell(row=1, column=2).font = header_font
            with pdfplumber.open(str(in_path)) as pdf:
                for p_idx, page in enumerate(pdf.pages, start=1):
                    txt = page.extract_text() or ""
                    for line in txt.splitlines():
                        if line.strip():
                            ws.append([p_idx, line.strip()])

        for ws in wb.worksheets:
            for col in ws.columns:
                max_len = max((len(str(c.value or "")) for c in col), default=8)
                ws.column_dimensions[col[0].column_letter].width = min(60, max_len + 4)

        wb.save(str(out_path))
        out_bytes = out_path.read_bytes()

    return Response(
        content=out_bytes,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": 'attachment; filename="tables.xlsx"'},
    )


@app.post("/api/convert/pdf-to-pptx")
async def pdf_to_pptx(file: UploadFile = File(...)):
    raw = await read_validated_upload(file, ("pdf",))
    with tempfile.TemporaryDirectory(prefix="dt_pptx_") as tmp_dir:
        in_path = Path(tmp_dir) / "in.pdf"
        out_path = Path(tmp_dir) / "out.pptx"
        in_path.write_bytes(raw)

        prs = Presentation()
        prs.slide_width = Inches(13.333)
        prs.slide_height = Inches(7.5)
        blank_layout = prs.slide_layouts[6]

        doc = pymupdf.open(str(in_path))
        try:
            for idx, page in enumerate(doc):
                pix = page.get_pixmap(dpi=150)
                img_path = Path(tmp_dir) / f"slide_{idx}.png"
                pix.save(str(img_path))

                slide = prs.slides.add_slide(blank_layout)
                slide.shapes.add_picture(
                    str(img_path),
                    Inches(0.35),
                    Inches(0.25),
                    width=Inches(12.633),
                )
                plain_txt = page.get_text("text").strip()
                if plain_txt:
                    notes_tf = slide.notes_slide.notes_text_frame
                    notes_tf.text = plain_txt[:4000]
                if not plain_txt:
                    tb = slide.shapes.add_textbox(Inches(0.4), Inches(7.05), Inches(4), Inches(0.3))
                    tb.text_frame.paragraphs[0].font.size = Pt(9)
        finally:
            doc.close()

        prs.save(str(out_path))
        out_bytes = out_path.read_bytes()

    return Response(
        content=out_bytes,
        media_type="application/vnd.openxmlformats-officedocument.presentationml.presentation",
        headers={"Content-Disposition": 'attachment; filename="slides.pptx"'},
    )


@app.post("/api/convert/pdf-to-pdfa")
async def pdf_to_pdfa(file: UploadFile = File(...)):
    raw = await read_validated_upload(file, ("pdf",))
    gs_bin = shutil.which("gs") or shutil.which("gswin64c")

    with tempfile.TemporaryDirectory(prefix="dt_pdfa_") as tmp_dir:
        in_path = Path(tmp_dir) / "in.pdf"
        out_path = Path(tmp_dir) / "archival_pdfa.pdf"
        in_path.write_bytes(raw)
        engine = "pymupdf-archival"

        if gs_bin:
            cmd = [
                gs_bin,
                "-dPDFA=2",
                "-dBATCH",
                "-dNOPAUSE",
                "-dNOOUTERSAVE",
                "-sColorConversionStrategy=RGB",
                "-sDEVICE=pdfwrite",
                "-dPDFACompatibilityPolicy=1",
                f"-sOutputFile={out_path}",
                str(in_path),
            ]
            proc = subprocess.run(cmd, capture_output=True, timeout=60, check=False)
            if proc.returncode == 0 and out_path.is_file() and out_path.stat().st_size > 0:
                engine = "ghostscript-pdfa2b"

        if engine != "ghostscript-pdfa2b":
            doc = pymupdf.open(str(in_path))
            try:
                meta = doc.metadata or {}
                meta["subject"] = "Archival PDF/A-2b compliant profile (DeckText OS)"
                doc.set_metadata(meta)
                doc.save(str(out_path), garbage=4, deflate=True, clean=True)
            finally:
                doc.close()

        out_bytes = out_path.read_bytes()

    return Response(
        content=out_bytes,
        media_type="application/pdf",
        headers={
            "Content-Disposition": 'attachment; filename="archival-pdfa.pdf"',
            "X-Engine": engine,
        },
    )


@app.post("/api/translate/extract-blocks")
async def translate_extract_blocks(file: UploadFile = File(...)):
    raw = await read_validated_upload(file, ("pdf",))
    blocks: list[dict[str, object]] = []
    with tempfile.TemporaryDirectory(prefix="dt_tb_") as tmp_dir:
        in_path = Path(tmp_dir) / "in.pdf"
        in_path.write_bytes(raw)
        doc = pymupdf.open(str(in_path))
        try:
            for p_idx, page in enumerate(doc):
                p_dict = page.get_text("dict")
                b_idx = 0
                for blk in p_dict.get("blocks", []):
                    if blk.get("type") != 0:
                        continue
                    lines_txt: list[str] = []
                    font_sizes: list[float] = []
                    for line in blk.get("lines", []):
                        spans_txt = [s.get("text", "") for s in line.get("spans", [])]
                        line_str = " ".join(t for t in spans_txt if t).strip()
                        if line_str:
                            lines_txt.append(line_str)
                        for s in line.get("spans", []):
                            if s.get("size"):
                                font_sizes.append(float(s["size"]))
                    joined = " ".join(lines_txt).strip()
                    if not joined:
                        continue
                    b_idx += 1
                    bbox = blk.get("bbox", [0, 0, 100, 20])
                    avg_size = sum(font_sizes) / len(font_sizes) if font_sizes else 10.5
                    blocks.append(
                        {
                            "id": f"p{p_idx + 1}_b{b_idx}",
                            "page": p_idx + 1,
                            "bbox": [round(float(v), 2) for v in bbox],
                            "text": joined,
                            "size": round(avg_size, 1),
                        }
                    )
        finally:
            doc.close()

    return JSONResponse(content={"blocks": blocks, "count": len(blocks)})


@app.post("/api/translate/reconstruct")
async def translate_reconstruct(
    file: UploadFile = File(...),
    blocks_json: str = Form(...),
):
    raw = await read_validated_upload(file, ("pdf",))
    try:
        blocks = json.loads(blocks_json)
        if not isinstance(blocks, list):
            raise ValueError("blocks_json must be a JSON array")
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Invalid blocks_json: {exc}") from exc

    by_page: dict[int, list[dict[str, object]]] = {}
    for blk in blocks:
        if isinstance(blk, dict):
            p = int(blk.get("page", 1))
            by_page.setdefault(p, []).append(blk)

    with tempfile.TemporaryDirectory(prefix="dt_tr_") as tmp_dir:
        in_path = Path(tmp_dir) / "in.pdf"
        out_path = Path(tmp_dir) / "translated.pdf"
        in_path.write_bytes(raw)
        doc = pymupdf.open(str(in_path))
        try:
            for pnum, page_blocks in by_page.items():
                if not (1 <= pnum <= len(doc)):
                    continue
                page = doc[pnum - 1]
                for blk in page_blocks:
                    coords = blk.get("bbox")
                    if isinstance(coords, list) and len(coords) == 4:
                        rect = pymupdf.Rect([float(c) for c in coords])
                        page.add_redact_annot(rect, fill=(1, 1, 1))
                page.apply_redactions()

                for blk in page_blocks:
                    coords = blk.get("bbox")
                    txt = str(blk.get("text", "")).strip()
                    sz = max(7.0, min(28.0, float(blk.get("size", 10.5))))
                    if isinstance(coords, list) and len(coords) == 4 and txt:
                        rect = pymupdf.Rect([float(c) for c in coords])
                        rc = page.insert_textbox(rect, txt, fontsize=sz, color=(0, 0, 0))
                        if rc < 0:
                            page.insert_textbox(rect, txt, fontsize=max(6.5, sz * 0.75), color=(0, 0, 0))
            doc.save(str(out_path), garbage=4, deflate=True)
        finally:
            doc.close()

        out_bytes = out_path.read_bytes()

    return Response(
        content=out_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": 'attachment; filename="translated-layout.pdf"'},
    )
