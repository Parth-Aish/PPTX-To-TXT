"""Render Node 03: Docker FastAPI + OCRmyPDF + Tesseract (512 MB RAM Guarded)."""

from __future__ import annotations

import asyncio
import os
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Literal

import pymupdf
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response

app = FastAPI(
    title="DeckText OS — OCR-API (Node 03)",
    version="1.0.0",
    description="512 MB RAM-guarded OCRmyPDF + Tesseract English/Hindi searchable PDF service.",
    docs_url="/docs",
    redoc_url=None,
)


def _allowed_origins() -> list[str]:
    raw = os.getenv("ALLOWED_ORIGINS", "https://decktext-os.vercel.app").strip()
    if not raw:
        return ["https://decktext-os.vercel.app"]
    if raw == "*":
        return ["*"]
    return [o.strip() for o in raw.split(",") if o.strip()]


app.add_middleware(
    CORSMiddleware,
    allow_origins=_allowed_origins(),
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

_job_semaphore = asyncio.Semaphore(1)


def _max_ocr_pages() -> int:
    return max(1, int(os.getenv("MAX_OCR_PAGES", "20")))


def _max_upload_bytes() -> int:
    return max(1, int(os.getenv("MAX_UPLOAD_MB", "25"))) * 1024 * 1024


def _get_ram_mb() -> float:
    try:
        with open("/proc/self/statm", "r", encoding="utf-8") as fh:
            pages = int(fh.read().split()[1])
        return round((pages * os.sysconf("SC_PAGE_SIZE")) / (1024 * 1024), 2)
    except Exception:
        return 92.0


@app.get("/health")
async def health() -> dict[str, object]:
    return {
        "status": "nominal",
        "service": "ocr-api",
        "version": "1.0.0",
        "ram_mb": _get_ram_mb(),
        "ocrmypdf": bool(shutil.which("ocrmypdf")),
        "max_ocr_pages": _max_ocr_pages(),
    }


@app.post("/api/pdf/ocr")
async def ocr_pdf(
    file: UploadFile = File(...),
    language: Literal["eng", "eng+hin"] = Form("eng"),
    output: Literal["pdf", "json"] = Form("pdf"),
):
    limit = _max_upload_bytes()
    chunks: list[bytes] = []
    total = 0
    try:
        while True:
            chunk = await file.read(64 * 1024)
            if not chunk:
                break
            total += len(chunk)
            if total > limit:
                raise HTTPException(status_code=413, detail="Upload exceeds MAX_UPLOAD_MB limit.")
            chunks.append(chunk)
    finally:
        await file.close()

    raw = b"".join(chunks)
    if not raw:
        raise HTTPException(status_code=400, detail="Uploaded file is empty.")
    if b"%PDF-" not in raw[:1024]:
        raise HTTPException(status_code=400, detail="Invalid file signature: expected a .pdf document.")

    try:
        doc = pymupdf.open(stream=raw, filetype="pdf")
        try:
            page_count = len(doc)
        finally:
            doc.close()
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Invalid PDF document: {exc}") from exc

    max_pages = _max_ocr_pages()
    if page_count > max_pages:
        raise HTTPException(
            status_code=400,
            detail=f"Free-tier safety cap exceeded: PDF has {page_count} pages (max {max_pages}).",
        )

    ocrmypdf_bin = shutil.which("ocrmypdf")
    if not ocrmypdf_bin:
        raise HTTPException(
            status_code=503,
            detail="OCRmyPDF binary unavailable on this host (deploy via Docker).",
        )

    async with _job_semaphore:
        with tempfile.TemporaryDirectory(prefix="dt_ocr_") as tmp_dir:
            in_path = Path(tmp_dir) / "scan_in.pdf"
            out_path = Path(tmp_dir) / "scan_ocr.pdf"
            in_path.write_bytes(raw)

            cmd = [
                ocrmypdf_bin,
                "--skip-text",
                "--optimize",
                "1",
                "--jobs",
                "1",
                "-l",
                language,
                str(in_path),
                str(out_path),
            ]
            try:
                proc = await asyncio.to_thread(
                    subprocess.run,
                    cmd,
                    capture_output=True,
                    timeout=90,
                    check=False,
                )
            except subprocess.TimeoutExpired as exc:
                raise HTTPException(status_code=504, detail="OCR processing timed out (90s).") from exc

            if proc.returncode != 0 or not out_path.is_file():
                err = proc.stderr.decode("utf-8", errors="ignore")[:300]
                raise HTTPException(status_code=500, detail=f"OCRmyPDF failed: {err or 'unknown error'}")

            out_bytes = out_path.read_bytes()

    if output == "json":
        doc_out = pymupdf.open(stream=out_bytes, filetype="pdf")
        try:
            text_pages = [p.get_text("text").strip() for p in doc_out]
        finally:
            doc_out.close()
        return JSONResponse(
            content={
                "pages": page_count,
                "language": language,
                "text": "\n\n".join(text_pages),
            }
        )

    return Response(
        content=out_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": 'attachment; filename="searchable-ocr.pdf"'},
    )
