# DeckText

Ultra-lightweight PowerPoint (`.pptx`) to structured plain text and Markdown converter designed to run reliably under **150 MB RAM** on Render's 512 MB Free Web Service tier.

## Features

- **Visual Reading Order:** Sorts shapes per slide top-to-bottom, left-to-right `(top, left)`.
- **Deep Structure Extraction:** Preserves slide titles, nested bullet hierarchies, soft line breaks, inline hyperlinks (`text (url)`), and recursively traverses arbitrarily nested grouped shapes (`MSO_SHAPE_TYPE.GROUP`).
- **Tables & SmartArt:** Extracts tables with merged-cell awareness (switchable between pipe-delimited Markdown and space-aligned plain text) and parses SmartArt `diagramData` XML plus `mc:AlternateContent` fallbacks without duplication.
- **Speaker Notes & Normalization:** Extracts presenter notes into `[Speaker Notes]` blocks, strips `\x0b`, normalizes non-breaking spaces, and outputs clean UTF-8.
- **Stateless & Memory-Safe:** Streams uploads into bounded `SpooledTemporaryFile` buffers (25 MB limit), validates ZIP/PPTX signatures, and releases XML trees immediately after extraction.
- **Instant Client-Side Formatting:** Toggle slide headers, speaker notes, empty-slide stripping, or table style in the browser with zero extra server requests; supports batch `.pptx` upload and `.zip` export.

## Repository Structure

```
.
├── app/
│   ├── __init__.py
│   ├── extractor.py        # Recursive PPTX, table, SmartArt XML & notes engine
│   ├── main.py             # FastAPI server & stateless /api/extract endpoint
│   └── static/
│       └── index.html      # Zero-dependency HTML/CSS/JS workspace
├── tests/
│   ├── __init__.py
│   └── test_extractor.py   # Automated pytest extraction & API suite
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
- `POST /api/extract` — Accepts multipart `files` (`.pptx`, max 25 MB each), optional `include_headers`, `include_notes`, `table_format` (`markdown` | `plain`), `strip_empty_slides`, and `output` (`json` | `text`).

## Deploy to Render (Free Tier)

1. Push this repository to GitHub.
2. In the [Render Dashboard](https://dashboard.render.com/), choose **New +** -> **Blueprint** (or **Web Service**) and connect your repository.
3. Render reads [`render.yaml`](render.yaml) automatically:
   - **Build Command:** `pip install -r requirements.txt`
   - **Start Command:** `uvicorn app.main:app --host 0.0.0.0 --port $PORT --workers 1`
   - **Health Check Path:** `/health`
