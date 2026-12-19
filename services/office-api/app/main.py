"""Render Node 02: Docker FastAPI + LibreOffice + WeasyPrint (512 MB RAM Guarded)."""

from __future__ import annotations

import asyncio
import ipaddress
import os
import shutil
import socket
import subprocess
import tempfile
from pathlib import Path
from typing import Literal, Optional
from urllib.parse import urlparse

import httpx
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response

app = FastAPI(
    title="DeckText OS — Office-API (Node 02)",
    version="1.0.0",
    description="512 MB RAM-guarded headless LibreOffice and WeasyPrint conversion service with strict single-job concurrency and SSRF protection.",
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

# Strict single-job concurrency lock protecting 512 MB Render container from OOM
_job_semaphore = asyncio.Semaphore(1)

_ALLOWED_OFFICE_EXTS = {".doc", ".docx", ".ppt", ".pptx", ".xls", ".xlsx"}


def _get_ram_mb() -> float:
    try:
        with open("/proc/self/statm", "r", encoding="utf-8") as fh:
            pages = int(fh.read().split()[1])
        return round((pages * os.sysconf("SC_PAGE_SIZE")) / (1024 * 1024), 2)
    except Exception:
        return 110.0


def _max_upload_bytes() -> int:
    return max(1, int(os.getenv("MAX_UPLOAD_MB", "25"))) * 1024 * 1024


async def _read_bounded_upload(upload: UploadFile) -> bytes:
    limit = _max_upload_bytes()
    chunks: list[bytes] = []
    total = 0
    try:
        while True:
            chunk = await upload.read(64 * 1024)
            if not chunk:
                break
            total += len(chunk)
            if total > limit:
                raise HTTPException(status_code=413, detail="Upload exceeds MAX_UPLOAD_MB limit.")
            chunks.append(chunk)
    finally:
        await upload.close()
    raw = b"".join(chunks)
    if not raw:
        raise HTTPException(status_code=400, detail="Uploaded file is empty.")
    return raw


def _is_blocked_ip(ip_str: str) -> bool:
    ip = ipaddress.ip_address(ip_str)
    return bool(
        ip.is_private
        or ip.is_loopback
        or ip.is_link_local
        or ip.is_reserved
        or ip.is_multicast
        or ip.is_unspecified
    )


def validate_public_url(url: str) -> str:
    """Block private, loopback, link-local, metadata, and internal hostnames against SSRF."""
    parsed = urlparse((url or "").strip())
    if parsed.scheme.lower() not in {"http", "https"}:
        raise HTTPException(status_code=400, detail="URL scheme must be http or https.")
    host = (parsed.hostname or "").strip().lower()
    if not host:
        raise HTTPException(status_code=400, detail="URL hostname is missing.")
    if host in {"localhost", "metadata.google.internal"} or host.endswith((".local", ".internal")):
        raise HTTPException(status_code=403, detail=f"SSRF Guard: blocked internal host '{host}'.")

    # Reject raw private/loopback IP literals directly
    try:
        if _is_blocked_ip(host):
            raise HTTPException(
                status_code=403, detail=f"SSRF Guard: blocked private/loopback IP '{host}'."
            )
    except ValueError:
        pass

    try:
        infos = socket.getaddrinfo(host, parsed.port or (443 if parsed.scheme == "https" else 80))
    except socket.gaierror as exc:
        raise HTTPException(status_code=400, detail=f"DNS resolution failed for '{host}'.") from exc

    if not infos:
        raise HTTPException(status_code=400, detail="No DNS records found for URL host.")

    for info in infos:
        resolved_ip = info[4][0]
        if _is_blocked_ip(resolved_ip):
            raise HTTPException(
                status_code=403,
                detail=f"SSRF Guard: target host resolves to blocked non-public IP ({resolved_ip}).",
            )
    return parsed.geturl()


def _render_html_to_pdf_bytes(html_str: str, base_url: Optional[str], css_text: str) -> bytes:
    try:
        import weasyprint
    except Exception as exc:
        raise HTTPException(
            status_code=503,
            detail=f"WeasyPrint system rendering engine unavailable locally: {exc}",
        ) from exc

    doc = weasyprint.HTML(string=html_str, base_url=base_url)
    return doc.write_pdf(stylesheets=[weasyprint.CSS(string=css_text)])


@app.get("/health")
async def health() -> dict[str, object]:
    return {
        "status": "nominal",
        "service": "office-api",
        "version": "1.0.0",
        "ram_mb": _get_ram_mb(),
        "libreoffice": bool(shutil.which("libreoffice") or shutil.which("soffice")),
    }


@app.post("/api/convert/office-to-pdf")
async def office_to_pdf(file: UploadFile = File(...)):
    filename = os.path.basename(file.filename or "document")
    ext = Path(filename).suffix.lower()
    if ext not in _ALLOWED_OFFICE_EXTS:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported Office format '{ext}'. Allowed: {sorted(_ALLOWED_OFFICE_EXTS)}",
        )

    raw = await _read_bounded_upload(file)
    sig = raw[:8]
    if not (sig[:4] in (b"PK\x03\x04", b"PK\x05\x06") or sig == b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"):
        raise HTTPException(
            status_code=400,
            detail="Invalid Office file signature: expected OOXML (.docx/.pptx/.xlsx) or OLE (.doc/.ppt/.xls).",
        )

    soffice = shutil.which("libreoffice") or shutil.which("soffice")
    if not soffice:
        raise HTTPException(
            status_code=503,
            detail="LibreOffice binary is not installed in this host environment (deploy via Docker).",
        )

    async with _job_semaphore:
        with tempfile.TemporaryDirectory(prefix="dt_office_") as tmp_dir:
            tmp_path = Path(tmp_dir)
            in_path = tmp_path / f"input{ext}"
            profile_dir = tmp_path / "lo_profile"
            profile_dir.mkdir(exist_ok=True)
            in_path.write_bytes(raw)

            cmd = [
                soffice,
                "--headless",
                "--norestore",
                f"-env:UserInstallation={profile_dir.as_uri()}",
                "--convert-to",
                "pdf",
                "--outdir",
                str(tmp_path),
                str(in_path),
            ]
            try:
                proc = await asyncio.to_thread(
                    subprocess.run,
                    cmd,
                    capture_output=True,
                    timeout=60,
                    check=False,
                )
            except subprocess.TimeoutExpired as exc:
                raise HTTPException(status_code=504, detail="LibreOffice conversion timed out (60s).") from exc

            out_pdf = tmp_path / "input.pdf"
            if proc.returncode != 0 or not out_pdf.is_file():
                err = proc.stderr.decode("utf-8", errors="ignore")[:300]
                raise HTTPException(
                    status_code=500, detail=f"LibreOffice conversion failed: {err or 'unknown error'}"
                )
            pdf_bytes = out_pdf.read_bytes()

    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": 'attachment; filename="office-converted.pdf"'},
    )


@app.post("/api/convert/html-to-pdf")
async def html_to_pdf(
    file: Optional[UploadFile] = File(None),
    url: Optional[str] = Form(None),
    page_size: Literal["A4", "Letter"] = Form("A4"),
    margin_mm: int = Form(14),
):
    safe_margin = max(0, min(50, margin_mm))
    css_text = f"@page {{ size: {page_size}; margin: {safe_margin}mm; }}"

    html_content = ""
    base_url: Optional[str] = None

    if file is not None and file.filename:
        raw = await _read_bounded_upload(file)
        if b"<" not in raw[:512]:
            raise HTTPException(status_code=400, detail="Uploaded HTML file does not contain valid markup.")
        html_content = raw.decode("utf-8", errors="replace")
    elif url and url.strip():
        safe_url = validate_public_url(url)
        async with httpx.AsyncClient(follow_redirects=False, timeout=20.0) as client_http:
            resp = await client_http.get(safe_url, headers={"User-Agent": "DeckText-OS/1.0"})
            if resp.is_redirect:
                loc = resp.headers.get("location", "")
                if loc:
                    validate_public_url(loc)
                    resp = await client_http.get(loc, headers={"User-Agent": "DeckText-OS/1.0"})
            if resp.status_code >= 400:
                raise HTTPException(status_code=502, detail=f"Upstream URL returned HTTP {resp.status_code}.")
            html_content = resp.text
            base_url = safe_url
    else:
        raise HTTPException(status_code=400, detail="Provide either an HTML file or a public https:// URL.")

    async with _job_semaphore:
        pdf_bytes = await asyncio.to_thread(_render_html_to_pdf_bytes, html_content, base_url, css_text)

    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": 'attachment; filename="webpage.pdf"'},
    )
