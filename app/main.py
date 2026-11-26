"""DeckText FastAPI application."""

from __future__ import annotations

import os
import tempfile
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse, JSONResponse, PlainTextResponse

from app import __version__
from app.extractor import (
    MAX_FILE_SIZE_BYTES,
    DocumentTooLargeError,
    DocumentValidationError,
    PageSelectionError,
    extract_document,
)

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
INDEX_HTML = STATIC_DIR / "index.html"
CHUNK_SIZE = 64 * 1024  # 64 KB streaming chunks
SPOOL_THRESHOLD = 8 * 1024 * 1024  # 8 MB in-RAM spool before SpooledTemporaryFile spills

app = FastAPI(
    title="DeckText",
    version=__version__,
    description="Ultra-lightweight PowerPoint (.pptx) & PDF (.pdf) to structured plain text / Markdown extractor.",
    docs_url="/docs",
    redoc_url=None,
)


@app.get("/", include_in_schema=False)
async def serve_index() -> FileResponse:
    """Serve the single-page DeckText workspace."""
    return FileResponse(
        INDEX_HTML,
        media_type="text/html; charset=utf-8",
        headers={"Cache-Control": "no-cache"},
    )


@app.get("/health")
async def health_check() -> dict[str, str]:
    """Health check endpoint for Render."""
    return {"status": "ok", "version": __version__}


async def _spool_upload(upload: UploadFile) -> tempfile.SpooledTemporaryFile:
    """Read an UploadFile into a bounded SpooledTemporaryFile without touching permanent disk."""
    spool = tempfile.SpooledTemporaryFile(max_size=SPOOL_THRESHOLD, mode="w+b")
    total_bytes = 0
    try:
        while True:
            chunk = await upload.read(CHUNK_SIZE)
            if not chunk:
                break
            total_bytes += len(chunk)
            if total_bytes > MAX_FILE_SIZE_BYTES:
                raise DocumentTooLargeError(
                    f"'{upload.filename}' exceeds the 25 MB maximum upload limit."
                )
            spool.write(chunk)
        spool.seek(0)
        return spool
    except Exception:
        spool.close()
        raise
    finally:
        await upload.close()


@app.post("/api/extract")
async def extract_endpoint(
    files: list[UploadFile] = File(...),
    include_headers: bool = Form(True),
    include_notes: bool = Form(True),
    table_format: Literal["plain", "markdown"] = Form("markdown"),
    strip_empty_slides: bool = Form(True),
    pages: str = Form("all"),
    watermark_mode: Literal["off", "balanced", "aggressive"] = Form("balanced"),
    custom_watermarks: str = Form(""),
    output: Literal["json", "text"] = Form("json"),
):
    """Extract clean structured text/Markdown from one or more .pptx or .pdf files."""
    if not files:
        raise HTTPException(status_code=400, detail="No files uploaded.")

    results = []
    for upload in files:
        filename = os.path.basename(upload.filename or "document")
        try:
            with await _spool_upload(upload) as spool:
                result = extract_document(
                    spool,
                    filename=filename,
                    include_headers=include_headers,
                    include_notes=include_notes,
                    table_format=table_format,
                    strip_empty_slides=strip_empty_slides,
                    pages=pages,
                    watermark_mode=watermark_mode,
                    custom_watermarks=custom_watermarks,
                )
                results.append(result)
        except PageSelectionError as exc:
            raise HTTPException(status_code=400, detail=f"{filename}: {exc}") from exc
        except DocumentTooLargeError as exc:
            raise HTTPException(status_code=413, detail=str(exc)) from exc
        except DocumentValidationError as exc:
            raise HTTPException(status_code=422, detail=f"{filename}: {exc}") from exc
        except Exception as exc:
            raise HTTPException(
                status_code=422,
                detail=f"{filename}: Failed to parse document ({type(exc).__name__}).",
            ) from exc

    if output == "text":
        combined = "\n\n".join(
            f"# {item['filename']}\n\n{item['text']}" if len(results) > 1 else item["text"]
            for item in results
        )
        return PlainTextResponse(combined, media_type="text/plain; charset=utf-8")

    return JSONResponse({"files": results})
