"""Shared normalization, page-range parsing, and validation primitives."""

from __future__ import annotations

import re

MAX_FILE_SIZE_BYTES = 25 * 1024 * 1024  # 25 MB upload limit
MAX_UNCOMPRESSED_XML_BYTES = 200 * 1024 * 1024  # Zip-bomb safeguard

_ZERO_WIDTH_RE = re.compile(r"[\u200b\u200c\u200d\ufeff]")
_SOFT_SPACES_RE = re.compile(r"[\u00a0\u202f\u2007\u2009]")
_ESCAPED_VTAB_RE = re.compile(r"_x000[bB]_")
_CTRL_CHARS_RE = re.compile(r"[\x00-\x08\x0c\x0e-\x1f\x7f]")
_MULTI_BLANK_RE = re.compile(r"\n{3,}")
_MULTI_SPACE_RE = re.compile(r"[ \t]{2,}")


class DocumentValidationError(ValueError):
    """Raised when an uploaded file is corrupted, encrypted, or unsupported."""


class DocumentTooLargeError(ValueError):
    """Raised when an uploaded file exceeds the 25 MB limit."""


class PageSelectionError(ValueError):
    """Raised when a page-range specification is malformed or out of bounds."""


def normalize_text(text: str) -> str:
    """Normalize line breaks, non-breaking spaces, vertical tabs, and whitespace."""
    if not text:
        return ""
    cleaned = text.replace("\r\n", "\n").replace("\r", "\n")
    cleaned = cleaned.replace("\x0b", "\n")
    cleaned = _ESCAPED_VTAB_RE.sub("\n", cleaned)
    cleaned = _SOFT_SPACES_RE.sub(" ", cleaned)
    cleaned = _ZERO_WIDTH_RE.sub("", cleaned)
    cleaned = _CTRL_CHARS_RE.sub("", cleaned)
    lines = [line.rstrip() for line in cleaned.split("\n")]
    cleaned = "\n".join(lines)
    cleaned = _MULTI_BLANK_RE.sub("\n\n", cleaned)
    return cleaned.strip()


def normalize_inline(text: str) -> str:
    """Normalize text into a single collapsed line."""
    cleaned = normalize_text(text)
    if not cleaned:
        return ""
    cleaned = cleaned.replace("\n", " ")
    return _MULTI_SPACE_RE.sub(" ", cleaned).strip()


def parse_page_selection(pages_spec: str | None, total_pages: int) -> list[int]:
    """Parse a 1-based page selection expression into sorted unique page numbers.

    Supports:
    - "all" or empty string -> [1..total_pages]
    - Single pages: "1, 4, 7"
    - Closed ranges: "2-5"
    - Open-ended ranges: "5-" (5..total_pages), "-3" (1..3)
    """
    if total_pages <= 0:
        return []

    raw = (pages_spec or "").strip()
    if not raw or raw.lower() == "all":
        return list(range(1, total_pages + 1))

    selected: set[int] = set()
    parts = [p.strip() for p in raw.split(",")]
    if any(p == "" for p in parts):
        raise PageSelectionError(
            f"Invalid page specification '{raw}': empty segment around comma."
        )

    for token in parts:
        if "-" not in token:
            if not token.isdigit():
                raise PageSelectionError(f"Invalid page number '{token}' in '{raw}'.")
            page_num = int(token)
            if page_num < 1 or page_num > total_pages:
                raise PageSelectionError(
                    f"Page {page_num} is out of range (document has {total_pages} pages)."
                )
            selected.add(page_num)
            continue

        if token.count("-") != 1:
            raise PageSelectionError(f"Invalid page range '{token}' in '{raw}'.")

        start_s, end_s = (s.strip() for s in token.split("-", 1))
        if not start_s and not end_s:
            raise PageSelectionError(f"Invalid empty range '-' in '{raw}'.")

        if start_s:
            if not start_s.isdigit():
                raise PageSelectionError(f"Invalid start page '{start_s}' in '{token}'.")
            start = int(start_s)
        else:
            start = 1

        if end_s:
            if not end_s.isdigit():
                raise PageSelectionError(f"Invalid end page '{end_s}' in '{token}'.")
            end = int(end_s)
        else:
            end = total_pages

        if start < 1 or end < 1:
            raise PageSelectionError(f"Page numbers must be >= 1 in '{token}'.")
        if start > total_pages or end > total_pages:
            raise PageSelectionError(
                f"Page range '{token}' exceeds document length ({total_pages} pages)."
            )
        if start > end:
            raise PageSelectionError(
                f"Invalid reversed page range '{token}' (start > end)."
            )

        selected.update(range(start, end + 1))

    return sorted(selected)
