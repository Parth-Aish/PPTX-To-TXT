# DeckText

Ultra-lightweight PowerPoint (`.pptx`) and PDF (`.pdf`) to structured plain text and Markdown converter optimized to stay near or under **150 MB RAM** on Render's 512 MB Free Web Service tier.

## Features

- **Dual Format Support (`.pptx` & `.pdf`):** Auto-detects file type by magic bytes (`PK\x03\x04` vs `%PDF-`) and filename extension in a single stateless `/api/extract` endpoint.
- **PPTX Deep Extraction:** Top-to-bottom, left-to-right `(top, left)` reading order, nested `MSO_SHAPE_TYPE.GROUP` recursion, bullet hierarchies, soft breaks, inline hyperlinks (`text (url)`), merged-cell-aware tables (Markdown or aligned plain text), SmartArt `diagramData` XML + `mc:AlternateContent` fallbacks, and `[Speaker Notes]`.
- **PDF Layout & De-Hyphenation:** Multi-column reading-order sorting (XY-cut band & gutter detection), safe end-of-line de-hyphenation, and clean `=== Page N ===` boundaries.
- **Page / Slide Selection:** Filter 1-based pages or slides with expressions like `all`, `1-3, 7, 10-12`, `5-`, or `-2` (with strict `400` validation and selected/skipped telemetry).
- **Watermark & Repeated-Noise Removal:** Configurable `off`, `balanced`, and `aggressive` filters plus custom watermark terms—detecting high-frequency cross-page banners/headers/footers, rotated/angled text, faint/low-alpha spans, and oversized background watermarks.
- **SpaceX Mission-Control UI:** Single-file (`< 35 KB`) zero-dependency HTML/CSS/JS workspace with dark/light modes, instant client-side re-formatting, batch uploads, and `.txt` / `.zip` export.

## Repository Structure

```
.
├── app/
│   ├── __init__.py
│   ├── text_utils.py       # Normalization, page-range parsing & shared exceptions
│   ├── pdf_extractor.py    # Layout-aware PyMuPDF extractor & watermark filter
│   ├── extractor.py        # Recursive PPTX engine & unified format dispatcher
│   ├── main.py             # FastAPI server & stateless /api/extract endpoint
│   └── static/
│       └── index.html      # Zero-dependency SpaceX mission-control UI
├── tests/
│   ├── __init__.py
│   ├── test_extractor.py   # PPTX extraction & API tests
│   └── test_pdf_extractor.py # PDF layout, range selection & watermark tests
├── render.yaml             # Render Free Web Service blueprint
├── requirements.txt
└── README.md
```

## Local Development

```bash
python -m venv .venv

# Windows (PowerShell)
.venv\Scripts\Activate.ps1
# macOS / Linux
# source .venv/bin/activate

pip install -r requirements.txt
pytest -v
uvicorn app.main:app --host 127.0.0.1 --port 8000 --workers 1
```

Open `http://127.0.0.1:8000` in your browser.

## API Endpoints

- `GET /` — Serves the single-page DeckText UI.
- `GET /health` — Health check (`{"status": "ok", "version": "1.0.0"}`).
- `POST /api/extract` — Accepts multipart `files` (`.pptx` / `.pdf`, max 25 MB each) and form fields:
  - `include_headers` (`true` | `false`)
  - `include_notes` (`true` | `false`)
  - `table_format` (`markdown` | `plain`)
  - `strip_empty_slides` (`true` | `false`)
  - `pages` (`"all"`, `"1-3, 7, 10-"`, `"-2"`, etc.)
  - `watermark_mode` (`"off"` | `"balanced"` | `"aggressive"`)
  - `custom_watermarks` (newline-separated terms)
  - `output` (`"json"` | `"text"`)

## Deploy to Render (Free Tier)

1. Push this repository to GitHub (`Parth-Aish/PPTX-To-TXT`).
2. In the [Render Dashboard](https://dashboard.render.com/), choose **New +** -> **Blueprint** (or **Web Service**) and connect your repository.
3. Render reads [`render.yaml`](render.yaml) automatically:
   - **Build Command:** `pip install -r requirements.txt`
   - **Start Command:** `uvicorn app.main:app --host 0.0.0.0 --port $PORT --workers 1`
   - **Health Check Path:** `/health`
