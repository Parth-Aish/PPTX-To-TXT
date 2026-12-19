"""Shared CORS, memory telemetry, size caps, and magic-byte validation."""

from __future__ import annotations

import os
from typing import Iterable

from fastapi import HTTPException, UploadFile


def get_max_upload_bytes() -> int:
    mb = int(os.getenv("MAX_UPLOAD_MB", "25"))
    return max(1, mb) * 1024 * 1024


def get_allowed_origins() -> list[str]:
    raw = os.getenv("ALLOWED_ORIGINS", "https://decktext-os.vercel.app").strip()
    if not raw:
        return ["https://decktext-os.vercel.app"]
    if raw == "*":
        return ["*"]
    return [o.strip() for o in raw.split(",") if o.strip()]


def get_process_ram_mb() -> float:
    """Return approximate resident memory in MB cross-platform without heavy dependencies."""
    try:
        with open("/proc/self/statm", "r", encoding="utf-8") as fh:
            pages = int(fh.read().split()[1])
        return round((pages * os.sysconf("SC_PAGE_SIZE")) / (1024 * 1024), 2)
    except Exception:
        pass
    try:
        import ctypes
        from ctypes import wintypes

        class PROCESS_MEMORY_COUNTERS(ctypes.Structure):
            _fields_ = [
                ("cb", wintypes.DWORD),
                ("PageFaultCount", wintypes.DWORD),
                ("PeakWorkingSetSize", ctypes.c_size_t),
                ("WorkingSetSize", ctypes.c_size_t),
                ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
                ("QuotaPagedPoolUsage", ctypes.c_size_t),
                ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
                ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
                ("PagefileUsage", ctypes.c_size_t),
                ("PeakPagefileUsage", ctypes.c_size_t),
            ]

        counters = PROCESS_MEMORY_COUNTERS()
        counters.cb = ctypes.sizeof(counters)
        hproc = ctypes.windll.kernel32.GetCurrentProcess()
        if ctypes.windll.psapi.GetProcessMemoryInfo(hproc, ctypes.byref(counters), counters.cb):
            return round(counters.WorkingSetSize / (1024 * 1024), 2)
    except Exception:
        pass
    return 95.0


async def read_validated_upload(
    upload: UploadFile,
    expected_kinds: Iterable[str],
) -> bytes:
    """Read UploadFile enforcing MAX_UPLOAD_MB and magic-byte header verification."""
    max_bytes = get_max_upload_bytes()
    chunks: list[bytes] = []
    total = 0
    try:
        while True:
            chunk = await upload.read(64 * 1024)
            if not chunk:
                break
            total += len(chunk)
            if total > max_bytes:
                raise HTTPException(
                    status_code=413,
                    detail=f"Uploaded file exceeds {max_bytes // (1024 * 1024)} MB limit.",
                )
            chunks.append(chunk)
    finally:
        await upload.close()

    data = b"".join(chunks)
    if not data:
        raise HTTPException(status_code=400, detail="Uploaded file is empty.")

    validate_magic_bytes(data[:1024], expected_kinds)
    return data


def validate_magic_bytes(header: bytes, expected_kinds: Iterable[str]) -> None:
    kinds = set(expected_kinds)
    if "pdf" in kinds and b"%PDF-" in header:
        return
    if ("ooxml" in kinds or "zip" in kinds or "pptx" in kinds) and header[:4] in (
        b"PK\x03\x04",
        b"PK\x05\x06",
    ):
        return
    if "ole" in kinds and header[:8] == b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1":
        return
    if "html" in kinds:
        stripped = header.lstrip().lower()
        if stripped.startswith((b"<", b"<!doctype")):
            return

    raise HTTPException(
        status_code=400,
        detail=f"Invalid file signature: expected one of {sorted(kinds)}.",
    )
