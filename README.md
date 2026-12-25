# DECKTEXT OS (`v2`) — Hybrid Document & Image Engineering Suite

[![CI](https://github.com/Parth-Aish/PPTX-To-TXT/actions/workflows/ci.yml/badge.svg)](https://github.com/Parth-Aish/PPTX-To-TXT/actions/workflows/ci.yml)
[![Live App](https://img.shields.io/badge/Live_App-decktext--os.vercel.app-000000?style=flat-square)](https://decktext-os.vercel.app/)
[![Python 3.11](https://img.shields.io/badge/Python-3.11-3776AB?style=flat-square)](https://www.python.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-Vite_PWA-3178C6?style=flat-square)](https://www.typescriptlang.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-22C55E?style=flat-square)](./LICENSE)

**Live App:** https://decktext-os.vercel.app/ · Legacy v1 redirect (`HTTP 302`): https://decktext.onrender.com/

> **Evolution:** Started as **DeckText v1** — a standalone **58 MB RAM** FastAPI PPTX & PDF text extractor with watermark stripping (permanently preserved at Git tag [`v1-legacy`](https://github.com/Parth-Aish/PPTX-To-TXT/releases/tag/v1-legacy)).  
> Upgraded into **DeckText OS v2**: a **34-tool**, SpaceX-themed hybrid platform combining zero-upload client-side WASM/Canvas processing, **3 RAM-guarded Render Docker microservices**, **BYOK Gemini AI**, and an installable **offline PWA**.

---

## Key Service Endpoints

| Node | Route | Purpose | Guardrails |
| :--- | :--- | :--- | :--- |
| `core-api` | `GET /health` | Service readiness & RAM telemetry | JSON health check |
| `core-api` | `POST /api/pdf/redact` | True permanent PyMuPDF redaction | Strips underlying PDF text stream |
| `office-api` | `POST /api/convert/office-to-pdf` | Headless LibreOffice conversion | `asyncio.Semaphore(1)`, magic-byte check |
| `office-api` | `POST /api/convert/html-to-pdf` | WeasyPrint HTML/URL to PDF | DNS/IP SSRF blocking |
| `ocr-api` | `POST /api/pdf/ocr` | OCRmyPDF + Tesseract (`eng` + `hin`) | `MAX_OCR_PAGES=20`, single-thread cap |

### Local Testing & Build Verification
```bash
# Run microservice pytest suites (core-api, office-api, ocr-api)
pytest services/core-api/tests -v
pytest services/office-api/tests -v
pytest services/ocr-api/tests -v

# Typecheck and build the Vite PWA frontend
cd apps/web && npm ci && npx tsc --noEmit && npm run build
```

---

## Architecture Overview

```text
+------------------------------------------------------------------------------+
|  VERCEL STATIC EDGE / OFFLINE PWA  (apps/web — Vite + React + TypeScript)    |
|  • Command Hub (/), ⌘K Search, Unified 3-Zone Workbench (/tool/:slug)        |
|  • Tier-0 Zero-Upload Engine (20+ tools): pdf-lib, pdf.js, JSZip, Canvas     |
|    Merge · Split · Organize · Crop · Annotate · Forms · DeckSign (SHA-256)   |
|    Compare (Text + Pixel Diff) · Scan · DeckIMG Bulk Suite · Workflows       |
|  • Quick Local OCR (<=5 pages via Tesseract.js WASM)                         |
|  • BYOK Gemini AI (direct browser -> Google AI Studio REST; $0 server cost)  |
|    AI Summarizer · AI Smart Split · AI Translate PDF (+ LLM text fallback)   |
+----------------+----------------------+----------------------+---------------+
                 | On-demand /health    | On-demand /health    | On-demand
                 | hover wake only      | hover wake only      | hover wake only
                 v                      v                      v
+---------------------------+  +-----------------------+  +-----------------------+
| NODE 01: core-api         |  | NODE 02: office-api   |  | NODE 03: ocr-api      |
| FastAPI (~120 MB RAM)     |  | Docker FastAPI        |  | Docker FastAPI        |
| • Preserved v1 DeckText   |  | 512 MB Guarded        |  | 512 MB Guarded        |
|   watermark & range core  |  | asyncio.Semaphore(1)  |  | asyncio.Semaphore(1)  |
| • Compress / Repair /     |  | • LibreOffice headless|  | • OCRmyPDF + Tesseract|
|   AES-256 Protect/Unlock  |  |   DOC/PPT/XLS -> PDF  |  |   eng & hin packs     |
| • Permanent PyMuPDF Redact|  | • WeasyPrint HTML/URL |  | • MAX_OCR_PAGES=20    |
| • MD/DOCX/XLSX/PPTX/PDF-A |  |   with DNS/IP SSRF    |  |   free-tier cap       |
| • Layout-Preserving Blocks|  |   blocking guard      |  |                       |
+---------------------------+  +-----------------------+  +-----------------------+
```

---

## Security & Free-Tier Reliability
- **Strict Zero-Exposure BYOK AI:** User Gemini API keys stay strictly inside browser `sessionStorage` or `localStorage` and call Google's REST endpoint directly from the client.
- **512 MB Free-Tier Guards:** `office-api` and `ocr-api` serialize heavy jobs via `asyncio.Semaphore(1)`, run single-threaded (`--jobs 1`), isolate temp profiles inside `tempfile.TemporaryDirectory()`, and enforce `MAX_UPLOAD_MB=25` + `MAX_OCR_PAGES=20`.
- **SSRF Protection (`office-api`):** `/api/convert/html-to-pdf` resolves DNS before fetching and rejects loopback (`127.0.0.0/8`, `::1`), private (`10/8`, `172.16/12`, `192.168/16`), link-local (`169.254/16`), and internal hostnames.
- **True Permanent Redaction (`core-api`):** `/api/pdf/redact` executes `page.add_redact_annot(...)` + `page.apply_redactions()` to strip underlying PDF text streams (not superficial black overlays).
- **Magic-Byte Validation:** Every microservice verifies container signatures (`%PDF-`, OOXML `PK\x03\x04`, OLE `\xd0\xcf\x11\xe0`) before processing.

---

## Monorepo Layout
```text
PPTX-To-TXT/
├── apps/web/                 # Vercel SPA + Offline PWA (includes apps/web/vercel.json)
├── services/core-api/        # Render Node 01: FastAPI Core PDF + preserved v1 DeckText engine
├── services/office-api/      # Render Node 02: Docker LibreOffice + WeasyPrint
├── services/ocr-api/         # Render Node 03: Docker OCRmyPDF + Tesseract (eng, hin)
├── render.yaml               # 1-Click Render Blueprint for all 3 free-tier Docker services
├── vercel.json               # Root Vercel SPA + PWA Service Worker config
└── MORNING_DEPLOY_GUIDE.md   # Step-by-step deploy checklist & verification log
```

---

## Quick Deployment

### 1. Render Blueprint (All 3 Microservices)
1. In **Render Dashboard → Blueprints → New Blueprint Instance**, connect **`Parth-Aish/PPTX-To-TXT`**.
2. Render deploys `decktext-core-api`, `decktext-office-api`, and `decktext-ocr-api` from `render.yaml`.
3. Copy each service's `.onrender.com` URL. *(Remember to pause or delete any old standalone v1 Render service to avoid duplicate free-tier hours.)*

### 2. Vercel Frontend (`apps/web`)
1. In **Vercel Dashboard → New Project → Import `Parth-Aish/PPTX-To-TXT`**.
2. Set **Root Directory** to `apps/web` (`apps/web/vercel.json` handles deep SPA rewrites and PWA cache headers).
3. Add these environment variables:
   - `VITE_CORE_API_URL=https://decktext-core-api.onrender.com`
   - `VITE_OFFICE_API_URL=https://decktext-office-api.onrender.com`
   - `VITE_OCR_API_URL=https://decktext-ocr-api.onrender.com`
4. Deploy. Once live, set `ALLOWED_ORIGINS` on each Render service to your exact Vercel domain.

---

## Recovering DeckText v1 (`58 MB` Standalone Extractor)
```bash
git checkout v1-legacy
```

## License
MIT © [Parth Aishpunani](https://github.com/Parth-Aish)
