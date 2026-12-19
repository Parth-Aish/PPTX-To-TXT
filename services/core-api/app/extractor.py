"""High-accuracy, low-memory PPTX & PDF extraction dispatcher."""

from __future__ import annotations

import gc
import os
import re
import time
import xml.etree.ElementTree as ET
import zipfile
from typing import Any, BinaryIO

from pptx import Presentation
from pptx.enum.shapes import MSO_SHAPE_TYPE, PP_PLACEHOLDER

from app.pdf_extractor import extract_pdf
from app.text_utils import (
    MAX_FILE_SIZE_BYTES,
    MAX_UNCOMPRESSED_XML_BYTES,
    DocumentTooLargeError,
    DocumentValidationError,
    PageSelectionError,
    normalize_inline,
    normalize_text,
    parse_page_selection,
)

A_NS = "http://schemas.openxmlformats.org/drawingml/2006/main"
R_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
P_NS = "http://schemas.openxmlformats.org/presentationml/2006/main"
DGM_NS = "http://schemas.openxmlformats.org/drawingml/2006/diagram"
MC_NS = "http://schemas.openxmlformats.org/markup-compatibility/2006"

_TITLE_PLACEHOLDER_TYPES = {
    PP_PLACEHOLDER.TITLE,
    PP_PLACEHOLDER.CENTER_TITLE,
    PP_PLACEHOLDER.VERTICAL_TITLE,
}
_NON_BULLET_PLACEHOLDER_TYPES = {
    PP_PLACEHOLDER.TITLE,
    PP_PLACEHOLDER.CENTER_TITLE,
    PP_PLACEHOLDER.VERTICAL_TITLE,
    PP_PLACEHOLDER.SUBTITLE,
    PP_PLACEHOLDER.FOOTER,
    PP_PLACEHOLDER.DATE,
    PP_PLACEHOLDER.SLIDE_NUMBER,
    PP_PLACEHOLDER.HEADER,
}

PPTXValidationError = DocumentValidationError
PPTXTooLargeError = DocumentTooLargeError


def validate_pptx_stream(stream: BinaryIO) -> None:
    """Verify upload size, ZIP magic bytes, and core OOXML PPTX structure."""
    stream.seek(0, os.SEEK_END)
    size = stream.tell()
    stream.seek(0)

    if size == 0:
        raise PPTXValidationError("Uploaded file is empty.")
    if size > MAX_FILE_SIZE_BYTES:
        raise PPTXTooLargeError(
            f"File exceeds maximum allowed size of {MAX_FILE_SIZE_BYTES // (1024 * 1024)} MB."
        )

    magic = stream.read(4)
    stream.seek(0)
    if magic not in (b"PK\x03\x04", b"PK\x05\x06"):
        raise PPTXValidationError("Invalid file signature. Expected a .pptx (ZIP) archive.")

    try:
        with zipfile.ZipFile(stream, "r") as zf:
            infos = zf.infolist()
            names = {info.filename for info in infos}
            if "[Content_Types].xml" not in names or "ppt/presentation.xml" not in names:
                raise PPTXValidationError(
                    "Archive is a ZIP file but does not appear to be a valid .pptx presentation."
                )
            xml_total = sum(
                info.file_size
                for info in infos
                if info.filename.endswith((".xml", ".rels"))
            )
            if xml_total > MAX_UNCOMPRESSED_XML_BYTES:
                raise PPTXValidationError(
                    "Presentation XML content exceeds safe decompression limits."
                )
    except zipfile.BadZipFile as exc:
        raise PPTXValidationError("Corrupted or invalid .pptx ZIP archive.") from exc
    finally:
        stream.seek(0)


def _resolve_external_url(part: Any, r_id: str | None) -> str | None:
    """Resolve an external hyperlink relationship ID safely."""
    if not part or not r_id:
        return None
    try:
        rel = part.rels.get(r_id)
        if rel is not None and rel.is_external and rel.target_ref:
            return str(rel.target_ref).strip()
    except Exception:
        return None
    return None


def _format_linked_segment(raw_text: str, url: str | None) -> str:
    """Format a merged text segment with its optional hyperlink URL."""
    if not url:
        return raw_text
    leading_len = len(raw_text) - len(raw_text.lstrip(" \t"))
    trailing_len = len(raw_text) - len(raw_text.rstrip(" \t"))
    leading = raw_text[:leading_len]
    trailing = raw_text[len(raw_text) - trailing_len :] if trailing_len else ""
    core = raw_text.strip(" \t")
    if not core:
        return raw_text
    if core == url:
        return f"{leading}{core}{trailing}"
    return f"{leading}{core} ({url}){trailing}"


def _extract_paragraph_from_element(
    p_elem: Any,
    part: Any = None,
    is_bullet_context: bool = False,
) -> dict[str, Any] | None:
    """Extract normalized text, hyperlinks, soft breaks, and bullet level from an <a:p>."""
    segments: list[tuple[str, str | None]] = []

    for child in p_elem:
        tag = child.tag
        if tag in (f"{{{A_NS}}}r", f"{{{A_NS}}}fld"):
            t_elem = child.find(f"{{{A_NS}}}t")
            txt = t_elem.text if (t_elem is not None and t_elem.text) else ""
            if not txt:
                continue
            r_pr = child.find(f"{{{A_NS}}}rPr")
            url: str | None = None
            if r_pr is not None:
                hlink = r_pr.find(f"{{{A_NS}}}hlinkClick")
                if hlink is not None:
                    r_id = hlink.get(f"{{{R_NS}}}id")
                    url = _resolve_external_url(part, r_id)
            segments.append((txt, url))
        elif tag == f"{{{A_NS}}}br":
            segments.append(("\n", None))

    if not segments:
        return None

    # Merge consecutive runs that share the exact same hyperlink target.
    merged: list[tuple[str, str | None]] = []
    for txt, url in segments:
        if merged and url is not None and merged[-1][1] == url:
            merged[-1] = (merged[-1][0] + txt, url)
        else:
            merged.append((txt, url))

    assembled = "".join(_format_linked_segment(txt, url) for txt, url in merged)
    normalized = normalize_text(assembled)
    if not normalized:
        return None

    p_pr = p_elem.find(f"{{{A_NS}}}pPr")
    level = 0
    bullet: str | None = None
    if p_pr is not None:
        raw_lvl = p_pr.get("lvl")
        if raw_lvl is not None:
            try:
                level = max(0, int(raw_lvl))
            except ValueError:
                level = 0

        if p_pr.find(f"{{{A_NS}}}buNone") is not None:
            bullet = None
        elif p_pr.find(f"{{{A_NS}}}buAutoNum") is not None:
            bullet = "number"
        elif p_pr.find(f"{{{A_NS}}}buChar") is not None:
            bullet = "bullet"
        elif level > 0 or is_bullet_context:
            bullet = "bullet"
    elif is_bullet_context:
        bullet = "bullet"

    return {
        "type": "paragraph",
        "text": normalized,
        "level": level,
        "bullet": bullet,
    }


def _is_bullet_placeholder(shape: Any) -> bool:
    """Return True when shape is a body/content placeholder that inherits bullets."""
    try:
        if not shape.is_placeholder:
            return False
        ph_type = shape.placeholder_format.type
        return ph_type not in _NON_BULLET_PLACEHOLDER_TYPES
    except Exception:
        return False


def _extract_text_frame_blocks(
    text_frame: Any,
    part: Any,
    is_bullet_context: bool = False,
    is_title_shape: bool = False,
) -> list[dict[str, Any]]:
    """Extract paragraph blocks from a python-pptx TextFrame."""
    blocks: list[dict[str, Any]] = []
    first_non_empty_seen = False

    for para in text_frame.paragraphs:
        block = _extract_paragraph_from_element(
            para._p,
            part=part,
            is_bullet_context=(is_bullet_context and not is_title_shape),
        )
        if block is None:
            continue
        if is_title_shape and not first_non_empty_seen:
            block["is_title"] = True
            block["bullet"] = None
            first_non_empty_seen = True
        blocks.append(block)

    return blocks


def _extract_table_block(table: Any, part: Any) -> dict[str, Any] | None:
    """Extract a 2D table matrix while preserving grid geometry on merged cells."""
    rows: list[list[str]] = []
    seen_tcs: set[Any] = set()

    for row in table.rows:
        row_cells: list[str] = []
        for cell in row.cells:
            tc = cell._tc
            if tc in seen_tcs or getattr(cell, "is_spanned", False):
                row_cells.append("")
                continue
            seen_tcs.add(tc)

            cell_parts: list[str] = []
            for para in cell.text_frame.paragraphs:
                p_block = _extract_paragraph_from_element(para._p, part=part)
                if p_block:
                    cell_parts.append(normalize_inline(p_block["text"]))
            row_cells.append(" ".join(cell_parts).strip())
        if any(cell != "" for cell in row_cells):
            rows.append(row_cells)

    if not rows:
        return None
    return {"type": "table", "rows": rows}


def _extract_xml_paragraphs_and_text(
    elem: Any,
    part: Any = None,
) -> list[str]:
    """Extract text from XML nodes, handling mc:AlternateContent without duplication."""
    lines: list[str] = []

    def _walk(node: Any) -> None:
        tag = node.tag
        if tag == f"{{{MC_NS}}}AlternateContent":
            choice = node.find(f"{{{MC_NS}}}Choice")
            fallback = node.find(f"{{{MC_NS}}}Fallback")
            before = len(lines)
            if choice is not None:
                _walk(choice)
            if len(lines) == before and fallback is not None:
                _walk(fallback)
            return

        if tag == f"{{{A_NS}}}p":
            block = _extract_paragraph_from_element(node, part=part, is_bullet_context=False)
            if block:
                lines.append(block["text"])
            return

        for child in node:
            _walk(child)

    _walk(elem)

    # Fallback: capture standalone <a:t> nodes not wrapped in an <a:p>
    if not lines:
        raw_texts = [
            normalize_inline(t_node.text)
            for t_node in elem.iter(f"{{{A_NS}}}t")
            if t_node.text and normalize_inline(t_node.text)
        ]
        if raw_texts:
            lines.extend(raw_texts)

    return lines


def _extract_diagram_data_lines(graphic_elem: Any, slide_part: Any) -> list[str]:
    """Extract SmartArt text from related ppt/diagrams/data*.xml parts."""
    if slide_part is None:
        return []

    lines: list[str] = []
    seen_rids: set[str] = set()

    for rel_ids in graphic_elem.iter(f"{{{DGM_NS}}}relIds"):
        dm_rid = rel_ids.get(f"{{{R_NS}}}dm")
        if not dm_rid or dm_rid in seen_rids:
            continue
        seen_rids.add(dm_rid)

        rel = slide_part.rels.get(dm_rid)
        if rel is None or rel.is_external:
            continue

        try:
            target_part = rel.target_part
            root = ET.fromstring(target_part.blob)
        except Exception:
            continue

        for pt in root.iter(f"{{{DGM_NS}}}pt"):
            pt_type = pt.get("type", "")
            if pt_type in ("parTrans", "sibTrans", "pres"):
                continue
            dgm_t = pt.find(f"{{{DGM_NS}}}t")
            if dgm_t is None:
                continue
            pt_lines = _extract_xml_paragraphs_and_text(dgm_t, part=target_part)
            lines.extend(pt_lines)

    return lines


def _shape_sort_key(shape: Any, idx: int) -> tuple[int, int, int]:
    """Sort key for top-to-bottom, left-to-right visual reading order."""
    top = getattr(shape, "top", None)
    left = getattr(shape, "left", None)
    return (
        int(top) if top is not None else 0,
        int(left) if left is not None else 0,
        idx,
    )


def _extract_shapes_recursive(
    shapes: Any,
    slide_part: Any,
    title_elem: Any,
    visited_elems: set[Any],
    extracted_lines_set: set[str],
) -> list[dict[str, Any]]:
    """Recursively extract blocks from shapes & nested groups in visual reading order."""
    blocks: list[dict[str, Any]] = []
    ordered = sorted(
        enumerate(shapes),
        key=lambda pair: _shape_sort_key(pair[1], pair[0]),
    )

    for _, shape in ordered:
        visited_elems.add(shape._element)

        if shape.shape_type == MSO_SHAPE_TYPE.GROUP:
            child_blocks = _extract_shapes_recursive(
                shape.shapes,
                slide_part=slide_part,
                title_elem=title_elem,
                visited_elems=visited_elems,
                extracted_lines_set=extracted_lines_set,
            )
            blocks.extend(child_blocks)
            continue

        if shape.has_table:
            table_block = _extract_table_block(shape.table, part=slide_part)
            if table_block:
                for row in table_block["rows"]:
                    for cell in row:
                        if cell:
                            extracted_lines_set.add(normalize_inline(cell))
                blocks.append(table_block)
            continue

        if shape.has_text_frame:
            is_title_shape = title_elem is not None and shape._element is title_elem
            tf_blocks = _extract_text_frame_blocks(
                shape.text_frame,
                part=slide_part,
                is_bullet_context=_is_bullet_placeholder(shape),
                is_title_shape=is_title_shape,
            )
            for b in tf_blocks:
                extracted_lines_set.add(normalize_inline(b["text"]))
            blocks.extend(tf_blocks)
            continue

        # Fallback for SmartArt, Diagram XML, or custom graphicFrame shapes
        dgm_lines = _extract_diagram_data_lines(shape._element, slide_part=slide_part)
        if not dgm_lines:
            dgm_lines = _extract_xml_paragraphs_and_text(shape._element, part=slide_part)

        unique_lines: list[str] = []
        for line in dgm_lines:
            norm = normalize_inline(line)
            if norm and norm not in extracted_lines_set:
                extracted_lines_set.add(norm)
                unique_lines.append(line)

        if unique_lines:
            blocks.append({"type": "smartart", "lines": unique_lines})

    return blocks


def _extract_unvisited_sp_tree_nodes(
    slide: Any,
    visited_elems: set[Any],
    extracted_lines_set: set[str],
) -> list[dict[str, Any]]:
    """Capture text inside mc:AlternateContent or unhandled spTree elements."""
    blocks: list[dict[str, Any]] = []
    sp_tree = slide._element.find(f".//{{{P_NS}}}spTree")
    if sp_tree is None:
        return blocks

    for child in sp_tree:
        if child in visited_elems:
            continue
        # Only inspect AlternateContent or graphicFrame/custom XML not seen by python-pptx
        if child.tag not in (
            f"{{{MC_NS}}}AlternateContent",
            f"{{{P_NS}}}graphicFrame",
        ):
            continue

        lines = _extract_diagram_data_lines(child, slide_part=slide.part)
        if not lines:
            lines = _extract_xml_paragraphs_and_text(child, part=slide.part)

        unique_lines: list[str] = []
        for line in lines:
            norm = normalize_inline(line)
            if norm and norm not in extracted_lines_set:
                extracted_lines_set.add(norm)
                unique_lines.append(line)

        if unique_lines:
            blocks.append({"type": "smartart", "lines": unique_lines})

    return blocks


def _extract_notes(slide: Any) -> str:
    """Extract normalized speaker notes from a slide, or empty string if none."""
    if not slide.has_notes_slide:
        return ""
    try:
        notes_tf = slide.notes_slide.notes_text_frame
    except Exception:
        return ""
    if notes_tf is None:
        return ""

    parts: list[str] = []
    notes_part = getattr(slide.notes_slide, "part", None)
    for para in notes_tf.paragraphs:
        block = _extract_paragraph_from_element(para._p, part=notes_part)
        if block:
            parts.append(block["text"])
    return normalize_text("\n".join(parts))


def _format_table(rows: list[list[str]], table_format: str) -> str:
    """Render a 2D table as pipe-delimited Markdown or aligned plain text columns."""
    if not rows:
        return ""

    col_count = max(len(r) for r in rows)
    normalized_rows = [r + [""] * (col_count - len(r)) for r in rows]

    if table_format == "markdown":
        def _esc(val: str) -> str:
            return val.replace("|", "\\|")

        header = "| " + " | ".join(_esc(c) for c in normalized_rows[0]) + " |"
        divider = "| " + " | ".join("---" for _ in range(col_count)) + " |"
        body = [
            "| " + " | ".join(_esc(c) for c in row) + " |"
            for row in normalized_rows[1:]
        ]
        return "\n".join([header, divider, *body])

    # Clean space-aligned plain text columns
    widths = [
        max(len(row[c]) for row in normalized_rows)
        for c in range(col_count)
    ]
    lines: list[str] = []
    for row in normalized_rows:
        padded = [
            row[c].ljust(widths[c]) if c < col_count - 1 else row[c]
            for c in range(col_count)
        ]
        lines.append("   ".join(padded).rstrip())
    return "\n".join(lines)


def format_document(
    slides: list[dict[str, Any]],
    include_headers: bool = True,
    include_notes: bool = True,
    table_format: str = "markdown",
    strip_empty_slides: bool = True,
) -> str:
    """Format extracted slide structures into clean UTF-8 plain text or Markdown."""
    rendered_slides: list[str] = []

    for slide in slides:
        has_body = len(slide["blocks"]) > 0
        has_notes = include_notes and bool(slide["notes"])
        if strip_empty_slides and not has_body and not has_notes:
            continue

        lines: list[str] = []
        title = slide.get("title", "")

        if include_headers:
            if title:
                lines.append(f"=== Slide {slide['number']}: {title} ===")
            else:
                lines.append(f"=== Slide {slide['number']} ===")

        list_counter = 0
        for block in slide["blocks"]:
            btype = block["type"]
            if btype == "paragraph":
                # Avoid repeating the slide title right under its header
                if include_headers and block.get("is_title") and title:
                    continue

                text = block["text"]
                level = block.get("level", 0)
                bullet = block.get("bullet")
                indent = "  " * level

                if bullet == "number":
                    list_counter += 1
                    prefix = f"{indent}{list_counter}. "
                elif bullet == "bullet":
                    list_counter = 0
                    prefix = f"{indent}- "
                else:
                    list_counter = 0
                    prefix = indent

                para_lines = text.split("\n")
                lines.append(f"{prefix}{para_lines[0]}")
                cont_indent = " " * len(prefix)
                for extra_line in para_lines[1:]:
                    lines.append(f"{cont_indent}{extra_line}" if extra_line else "")

            elif btype == "table":
                list_counter = 0
                if lines and lines[-1] != "":
                    lines.append("")
                lines.append(_format_table(block["rows"], table_format))
                lines.append("")

            elif btype == "smartart":
                list_counter = 0
                for sa_line in block["lines"]:
                    for sub_line in sa_line.split("\n"):
                        lines.append(f"- {sub_line}" if sub_line else "")

        if include_notes and slide["notes"]:
            if lines and lines[-1] != "":
                lines.append("")
            lines.append("[Speaker Notes]")
            lines.append(slide["notes"])

        slide_text = normalize_text("\n".join(lines))
        if slide_text or not strip_empty_slides:
            if not slide_text and include_headers:
                slide_text = f"=== Slide {slide['number']} ==="
            rendered_slides.append(slide_text)

    return normalize_text("\n\n".join(rendered_slides))


def extract_pptx(
    stream: BinaryIO,
    filename: str = "presentation.pptx",
    include_headers: bool = True,
    include_notes: bool = True,
    table_format: str = "markdown",
    strip_empty_slides: bool = True,
    pages: str = "all",
) -> dict[str, Any]:
    """Extract structured slides and formatted text from an in-memory PPTX stream."""
    started = time.perf_counter()
    validate_pptx_stream(stream)

    prs = None
    slides_data: list[dict[str, Any]] = []
    total_slides = 0
    selected_numbers: list[int] = []

    try:
        prs = Presentation(stream)
        all_slides = list(prs.slides)
        total_slides = len(all_slides)
        selected_numbers = parse_page_selection(pages, total_slides)
        selected_set = set(selected_numbers)

        for idx, slide in enumerate(all_slides, start=1):
            if idx not in selected_set:
                continue
            title_shape = None
            title_elem = None
            title_text = ""
            try:
                title_shape = slide.shapes.title
                if title_shape is not None and title_shape.has_text_frame:
                    title_elem = title_shape._element
                    first_line = next(
                        (
                            normalize_inline(p.text)
                            for p in title_shape.text_frame.paragraphs
                            if normalize_inline(p.text)
                        ),
                        "",
                    )
                    title_text = first_line
            except Exception:
                title_shape = None
                title_elem = None

            visited_elems: set[Any] = set()
            extracted_lines_set: set[str] = set()

            blocks = _extract_shapes_recursive(
                slide.shapes,
                slide_part=slide.part,
                title_elem=title_elem,
                visited_elems=visited_elems,
                extracted_lines_set=extracted_lines_set,
            )
            blocks.extend(
                _extract_unvisited_sp_tree_nodes(
                    slide,
                    visited_elems=visited_elems,
                    extracted_lines_set=extracted_lines_set,
                )
            )
            notes = _extract_notes(slide)

            slides_data.append(
                {
                    "number": idx,
                    "title": title_text,
                    "is_empty": len(blocks) == 0 and not notes,
                    "blocks": blocks,
                    "notes": notes,
                }
            )
    finally:
        # Release Presentation XML tree eagerly to keep RSS well under 150 MB
        del prs
        gc.collect()

    rendered = format_document(
        slides_data,
        include_headers=include_headers,
        include_notes=include_notes,
        table_format=table_format,
        strip_empty_slides=strip_empty_slides,
    )
    elapsed_ms = round((time.perf_counter() - started) * 1000, 2)
    word_count = len(rendered.split()) if rendered else 0
    selected_count = len(selected_numbers)
    non_empty_count = sum(1 for s in slides_data if not s["is_empty"])
    empty_filtered = (selected_count - non_empty_count) if strip_empty_slides else 0

    return {
        "filename": filename,
        "file_type": "pptx",
        "slide_count": selected_count,
        "non_empty_slide_count": non_empty_count,
        "total_pages": total_slides,
        "selected_pages": selected_count,
        "skipped_pages": max(0, total_slides - selected_count),
        "filtered_empty_pages": empty_filtered,
        "watermark_removed_count": 0,
        "word_count": word_count,
        "char_count": len(rendered),
        "extraction_ms": elapsed_ms,
        "slides": slides_data,
        "text": rendered,
    }


def extract_document(
    stream: BinaryIO,
    filename: str = "document",
    include_headers: bool = True,
    include_notes: bool = True,
    table_format: str = "markdown",
    strip_empty_slides: bool = True,
    pages: str = "all",
    watermark_mode: str = "balanced",
    custom_watermarks: str = "",
) -> dict[str, Any]:
    """Auto-detect PPTX vs PDF by magic bytes/extension and extract structured text."""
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
    lower_name = (filename or "").lower()

    if b"%PDF-" in header:
        return extract_pdf(
            stream,
            filename=filename,
            include_headers=include_headers,
            strip_empty_slides=strip_empty_slides,
            pages=pages,
            watermark_mode=watermark_mode,
            custom_watermarks=custom_watermarks,
        )

    if header[:4] in (b"PK\x03\x04", b"PK\x05\x06"):
        return extract_pptx(
            stream,
            filename=filename,
            include_headers=include_headers,
            include_notes=include_notes,
            table_format=table_format,
            strip_empty_slides=strip_empty_slides,
            pages=pages,
        )

    if lower_name.endswith(".pdf"):
        raise DocumentValidationError("Invalid file signature. Expected a .pdf document.")
    if lower_name.endswith(".pptx"):
        raise DocumentValidationError("Invalid file signature. Expected a .pptx (ZIP) archive.")
    raise DocumentValidationError(
        "Unsupported file format. Upload a valid .pptx presentation or .pdf document."
    )
