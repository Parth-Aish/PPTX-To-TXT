"""Low-memory, layout-aware PDF text extractor with watermark & noise removal."""

from __future__ import annotations

import gc
import math
import os
import re
import statistics
import time
from collections import defaultdict
from typing import Any, BinaryIO

import pymupdf

from app.text_utils import (
    MAX_FILE_SIZE_BYTES,
    DocumentTooLargeError,
    DocumentValidationError,
    normalize_inline,
    normalize_text,
    parse_page_selection,
)

_DIGIT_NORM_RE = re.compile(r"\d+")
_PAGE_NUM_LINE_RE = re.compile(r"^(?:page\s*)?\d{1,4}(?:\s*(?:of|/)\s*\d{1,4})?$", re.I)
_HYPHEN_END_RE = re.compile(r"[a-z]{2,}-$")
_LOWER_START_RE = re.compile(r"^[a-z]{2,}")
_BULLET_START_RE = re.compile(r"^(?:[-*•▪◦‣]|(?:\d{1,3}|[a-zA-Z])[.)])\s+")


def validate_pdf_stream(stream: BinaryIO) -> bytes:
    """Verify upload size and %PDF- signature, returning raw bytes for PyMuPDF."""
    stream.seek(0, os.SEEK_END)
    size = stream.tell()
    stream.seek(0)

    if size == 0:
        raise DocumentValidationError("Uploaded file is empty.")
    if size > MAX_FILE_SIZE_BYTES:
        raise DocumentTooLargeError(
            f"File exceeds maximum allowed size of {MAX_FILE_SIZE_BYTES // (1024 * 1024)} MB."
        )

    header = stream.read(1024)
    stream.seek(0)
    if b"%PDF-" not in header:
        raise DocumentValidationError("Invalid file signature. Expected a .pdf document.")

    return stream.read()


def _color_luminance(color_int: int) -> float:
    """Compute WCAG relative luminance [0.0..1.0] from 24-bit RGB int."""
    r = (color_int >> 16) & 0xFF
    g = (color_int >> 8) & 0xFF
    b = color_int & 0xFF
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255.0


def _bbox_overlap_area(a: tuple[float, float, float, float], b: tuple[float, float, float, float]) -> float:
    x_overlap = max(0.0, min(a[2], b[2]) - max(a[0], b[0]))
    y_overlap = max(0.0, min(a[3], b[3]) - max(a[1], b[1]))
    return x_overlap * y_overlap


def _parse_custom_terms(custom_watermarks: str | None) -> list[str]:
    if not custom_watermarks:
        return []
    terms: list[str] = []
    for raw_line in custom_watermarks.replace("\r\n", "\n").split("\n"):
        cleaned = normalize_inline(raw_line).lower()
        if cleaned:
            terms.append(cleaned)
    return terms


def _is_custom_match(norm_key: str, custom_terms: list[str]) -> bool:
    for term in custom_terms:
        if len(term) <= 2:
            if norm_key == term:
                return True
        elif term in norm_key:
            return True
    return False


def _filter_watermarks(
    raw_pages: list[dict[str, Any]],
    watermark_mode: str,
    custom_terms: list[str],
) -> int:
    """Mark watermark lines in-place across selected pages; return removed count."""
    if watermark_mode == "off" and not custom_terms:
        return 0

    all_sizes: list[float] = []
    all_lums: list[float] = []
    exact_page_freq: dict[str, set[int]] = defaultdict(set)
    margin_pattern_freq: dict[tuple[str, float, str], set[int]] = defaultdict(set)

    for page_info in raw_pages:
        pnum = page_info["number"]
        ph = max(page_info["height"], 1.0)
        for line in page_info["lines"]:
            text_len = max(len(line["norm"]), 1)
            all_sizes.extend([line["max_size"]] * min(text_len, 40))
            all_lums.extend([line["min_lum"]] * min(text_len, 40))

            key = line["norm_lower"]
            if key:
                exact_page_freq[key].add(pnum)
                y0, y1 = line["bbox"][1], line["bbox"][3]
                if y0 < 0.14 * ph:
                    margin_pattern_freq[("top", round(y0 / ph, 2), _DIGIT_NORM_RE.sub("#", key))].add(pnum)
                elif y1 > 0.86 * ph:
                    margin_pattern_freq[("bot", round(y1 / ph, 2), _DIGIT_NORM_RE.sub("#", key))].add(pnum)

    median_size = statistics.median(all_sizes) if all_sizes else 11.0
    median_lum = statistics.median(all_lums) if all_lums else 0.0
    dark_ink_doc = median_lum < 0.45

    page_count = len(raw_pages)
    if watermark_mode == "aggressive":
        freq_threshold = max(2, math.ceil(page_count * 0.35)) if page_count >= 2 else 999
        lum_threshold = 0.58
        rot_sin_thresh = 0.03
        rot_cos_thresh = 0.99
    else:  # balanced
        freq_threshold = max(2, math.ceil(page_count * 0.5)) if page_count >= 2 else 999
        lum_threshold = 0.72
        rot_sin_thresh = 0.06
        rot_cos_thresh = 0.96

    removed = 0
    for page_info in raw_pages:
        pnum = page_info["number"]
        ph = max(page_info["height"], 1.0)
        lines = page_info["lines"]

        for idx, line in enumerate(lines):
            key = line["norm_lower"]
            if custom_terms and _is_custom_match(key, custom_terms):
                line["drop"] = True
                removed += 1
                continue

            if watermark_mode == "off":
                continue

            cos_a, sin_a = line["dir"]
            is_rotated = abs(sin_a) > rot_sin_thresh or cos_a < rot_cos_thresh
            is_faint = dark_ink_doc and line["min_lum"] >= lum_threshold
            is_low_alpha = line["min_alpha"] < (210 if watermark_mode == "aggressive" else 160)

            y0, y1 = line["bbox"][1], line["bbox"][3]
            in_margin = y0 < 0.14 * ph or y1 > 0.86 * ph

            is_repeating = len(key) <= 120 and len(exact_page_freq.get(key, ())) >= freq_threshold
            if not is_repeating and in_margin and page_count >= 2:
                zone = "top" if y0 < 0.14 * ph else "bot"
                anchor = round((y0 if zone == "top" else y1) / ph, 2)
                pat_key = (zone, anchor, _DIGIT_NORM_RE.sub("#", key))
                pat_thresh = 2 if watermark_mode == "aggressive" else freq_threshold
                if len(margin_pattern_freq.get(pat_key, ())) >= pat_thresh:
                    is_repeating = True

            is_oversized_wm = False
            if line["max_size"] >= median_size * 1.9:
                if is_rotated or is_faint or is_low_alpha or is_repeating:
                    is_oversized_wm = True
                elif watermark_mode == "aggressive" and line["max_size"] >= median_size * 2.4:
                    # Check if oversized text physically overlaps normal body lines
                    bbox = line["bbox"]
                    for j, other in enumerate(lines):
                        if j != idx and other["max_size"] <= median_size * 1.35:
                            if _bbox_overlap_area(bbox, other["bbox"]) > 0.0:
                                is_oversized_wm = True
                                break

            is_margin_pgnum = (
                watermark_mode == "aggressive"
                and in_margin
                and bool(_PAGE_NUM_LINE_RE.match(key))
            )

            if is_rotated or is_faint or is_low_alpha or is_repeating or is_oversized_wm or is_margin_pgnum:
                line["drop"] = True
                line["_only_repeating"] = (
                    is_repeating
                    and not (is_rotated or is_faint or is_low_alpha or is_oversized_wm or is_margin_pgnum)
                )
                removed += 1

        # In balanced mode, never empty a sole-content page due solely to repeating margin heuristics
        if watermark_mode == "balanced" and lines and all(l["drop"] for l in lines):
            for line in lines:
                if line.get("_only_repeating"):
                    line["drop"] = False
                    removed -= 1

    return removed


def _xy_sort_blocks(blocks: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Order blocks naturally across multi-column bands via XY-cut partitioning."""
    if len(blocks) <= 1:
        return blocks

    # 1. Partition along horizontal Y-gaps (non-overlapping vertical bands)
    by_y = sorted(blocks, key=lambda b: (b["bbox"][1], b["bbox"][0]))
    bands: list[list[dict[str, Any]]] = []
    cur_band: list[dict[str, Any]] = [by_y[0]]
    cur_y1 = by_y[0]["bbox"][3]

    for blk in by_y[1:]:
        if blk["bbox"][1] >= cur_y1 - 1.5:
            bands.append(cur_band)
            cur_band = [blk]
            cur_y1 = blk["bbox"][3]
        else:
            cur_band.append(blk)
            cur_y1 = max(cur_y1, blk["bbox"][3])
    bands.append(cur_band)

    if len(bands) > 1:
        ordered: list[dict[str, Any]] = []
        for band in bands:
            ordered.extend(_xy_sort_blocks(band))
        return ordered

    # 2. Single vertical band: check for a clean vertical column gutter (>= 14 pt)
    by_x = sorted(blocks, key=lambda b: (b["bbox"][0], b["bbox"][1]))
    cols: list[list[dict[str, Any]]] = []
    cur_col: list[dict[str, Any]] = [by_x[0]]
    cur_x1 = by_x[0]["bbox"][2]

    for blk in by_x[1:]:
        if blk["bbox"][0] >= cur_x1 + 14.0:
            cols.append(cur_col)
            cur_col = [blk]
            cur_x1 = blk["bbox"][2]
        else:
            cur_col.append(blk)
            cur_x1 = max(cur_x1, blk["bbox"][2])
    cols.append(cur_col)

    if len(cols) > 1:
        ordered = []
        for col in cols:
            ordered.extend(_xy_sort_blocks(col))
        return ordered

    # 3. Leaf group: top-to-bottom, left-to-right
    return sorted(blocks, key=lambda b: (round(b["bbox"][1], 1), round(b["bbox"][0], 1)))


def _assemble_block_text(lines: list[dict[str, Any]]) -> str:
    """Join lines within a block, preserving paragraphs and safe de-hyphenation."""
    if not lines:
        return ""

    ordered = sorted(lines, key=lambda l: (round(l["bbox"][1], 1), round(l["bbox"][0], 1)))
    paragraphs: list[str] = []
    cur = ordered[0]["text"]
    prev = ordered[0]

    for nxt in ordered[1:]:
        prev_h = max(prev["bbox"][3] - prev["bbox"][1], prev["max_size"], 8.0)
        y_gap = nxt["bbox"][1] - prev["bbox"][3]
        nxt_txt = nxt["text"]

        is_new_para = (
            y_gap > prev_h * 0.55
            or bool(_BULLET_START_RE.match(nxt_txt))
        )
        if is_new_para:
            paragraphs.append(cur)
            cur = nxt_txt
        elif _HYPHEN_END_RE.search(cur) and _LOWER_START_RE.match(nxt_txt):
            cur = cur[:-1] + nxt_txt
        else:
            cur = f"{cur} {nxt_txt}"
        prev = nxt

    paragraphs.append(cur)
    return normalize_text("\n\n".join(paragraphs))


def _build_page_blocks(kept_lines: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Group surviving lines into spatial blocks, sort multi-column order, and format."""
    if not kept_lines:
        return []

    by_orig_blk: dict[int, list[dict[str, Any]]] = defaultdict(list)
    for line in kept_lines:
        by_orig_blk[line["block_id"]].append(line)

    spatial_blocks: list[dict[str, Any]] = []
    for blk_lines in by_orig_blk.values():
        x0 = min(l["bbox"][0] for l in blk_lines)
        y0 = min(l["bbox"][1] for l in blk_lines)
        x1 = max(l["bbox"][2] for l in blk_lines)
        y1 = max(l["bbox"][3] for l in blk_lines)
        text = _assemble_block_text(blk_lines)
        if text:
            spatial_blocks.append({"bbox": (x0, y0, x1, y1), "text": text})

    ordered = _xy_sort_blocks(spatial_blocks)
    return [{"type": "paragraph", "text": b["text"], "level": 0, "bullet": None} for b in ordered]


def format_pdf_document(
    pages: list[dict[str, Any]],
    include_headers: bool = True,
    strip_empty_pages: bool = True,
) -> tuple[str, int]:
    """Render structured PDF pages to clean UTF-8 text; returns (text, empty_filtered_count)."""
    rendered_pages: list[str] = []
    empty_filtered = 0

    for page in pages:
        has_body = len(page["blocks"]) > 0
        if strip_empty_pages and not has_body:
            empty_filtered += 1
            continue

        parts: list[str] = []
        if include_headers:
            parts.append(f"=== Page {page['number']} ===")

        for block in page["blocks"]:
            if block.get("text"):
                parts.append(block["text"])

        page_text = normalize_text("\n".join(parts))
        if page_text or not strip_empty_pages:
            if not page_text and include_headers:
                page_text = f"=== Page {page['number']} ==="
            rendered_pages.append(page_text)

    return normalize_text("\n\n".join(rendered_pages)), empty_filtered


def extract_pdf(
    stream: BinaryIO,
    filename: str = "document.pdf",
    include_headers: bool = True,
    strip_empty_slides: bool = True,
    pages: str = "all",
    watermark_mode: str = "balanced",
    custom_watermarks: str = "",
) -> dict[str, Any]:
    """Extract layout-aware, watermark-filtered text from an in-memory PDF stream."""
    started = time.perf_counter()
    pdf_bytes = validate_pdf_stream(stream)
    custom_terms = _parse_custom_terms(custom_watermarks)

    doc = None
    raw_pages: list[dict[str, Any]] = []
    total_pages = 0
    selected_numbers: list[int] = []

    try:
        try:
            doc = pymupdf.open(stream=pdf_bytes, filetype="pdf")
        except Exception as exc:
            raise DocumentValidationError("Corrupted or unreadable PDF document.") from exc

        if doc.needs_pass:
            raise DocumentValidationError("PDF is password-protected and cannot be extracted.")

        total_pages = doc.page_count
        selected_numbers = parse_page_selection(pages, total_pages)

        for page_num in selected_numbers:
            page = doc.load_page(page_num - 1)
            rect = page.rect
            page_dict = page.get_text("dict")
            page_lines: list[dict[str, Any]] = []

            for blk_idx, blk in enumerate(page_dict.get("blocks", [])):
                if blk.get("type") != 0:
                    continue
                for line in blk.get("lines", []):
                    spans = line.get("spans", [])
                    if not spans:
                        continue

                    raw_chars = "".join(s.get("text", "") for s in spans)
                    cleaned = normalize_inline(raw_chars)
                    if not cleaned:
                        continue

                    sizes = [float(s.get("size", 11.0)) for s in spans if s.get("text", "").strip()]
                    lums = [_color_luminance(int(s.get("color", 0))) for s in spans if s.get("text", "").strip()]
                    alphas = [int(s.get("alpha", 255)) for s in spans if s.get("text", "").strip()]

                    page_lines.append(
                        {
                            "block_id": blk_idx,
                            "bbox": tuple(float(v) for v in line.get("bbox", (0, 0, 0, 0))),
                            "dir": tuple(float(v) for v in line.get("dir", (1.0, 0.0))),
                            "text": cleaned,
                            "norm": cleaned,
                            "norm_lower": cleaned.lower(),
                            "max_size": max(sizes) if sizes else 11.0,
                            "min_lum": min(lums) if lums else 0.0,
                            "min_alpha": min(alphas) if alphas else 255,
                            "drop": False,
                        }
                    )

            raw_pages.append(
                {
                    "number": page_num,
                    "width": float(rect.width),
                    "height": float(rect.height),
                    "lines": page_lines,
                }
            )
    finally:
        if doc is not None:
            doc.close()
        del doc, pdf_bytes
        gc.collect()

    watermark_removed_count = _filter_watermarks(
        raw_pages,
        watermark_mode=watermark_mode,
        custom_terms=custom_terms,
    )

    pages_data: list[dict[str, Any]] = []
    for rp in raw_pages:
        kept = [l for l in rp["lines"] if not l["drop"]]
        blocks = _build_page_blocks(kept)
        pages_data.append(
            {
                "number": rp["number"],
                "title": "",
                "is_empty": len(blocks) == 0,
                "blocks": blocks,
                "notes": "",
            }
        )

    rendered, empty_filtered = format_pdf_document(
        pages_data,
        include_headers=include_headers,
        strip_empty_pages=strip_empty_slides,
    )

    elapsed_ms = round((time.perf_counter() - started) * 1000, 2)
    word_count = len(rendered.split()) if rendered else 0
    selected_count = len(selected_numbers)
    skipped_pages = max(0, total_pages - selected_count)
    non_empty_count = sum(1 for p in pages_data if not p["is_empty"])

    return {
        "filename": filename,
        "file_type": "pdf",
        "slide_count": selected_count,
        "non_empty_slide_count": non_empty_count,
        "total_pages": total_pages,
        "selected_pages": selected_count,
        "skipped_pages": skipped_pages,
        "filtered_empty_pages": empty_filtered,
        "watermark_removed_count": watermark_removed_count,
        "word_count": word_count,
        "char_count": len(rendered),
        "extraction_ms": elapsed_ms,
        "slides": pages_data,
        "text": rendered,
    }
