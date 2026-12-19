# DECKTEXT OS (`v2`) // DEPLOYMENT & VERIFICATION GUIDE

Upgraded in-place inside **`C:\Users\Parth\Downloads\PPTX-TXT\`** (`https://github.com/Parth-Aish/PPTX-To-TXT`).  
The original standalone **58 MB RAM** extractor is permanently tagged as **`v1-legacy`** (`8b0b4b0`), and the in-progress v1 SpaceX HTML refresh is preserved on branch `feat/spacex-calm-ui`.

---

## 1. Monorepo Architecture

| Component | Path | Runtime / Stack | Notes |
| :--- | :--- | :--- | :--- |
| **Web Command Hub & PWA** | `apps/web/` | Vite + React + TS + `pdf-lib` + `pdfjs-dist` + `JSZip` + `Tesseract.js` + `diff-match-patch` | 34 tools, `⌘K` search, `/workflows`, `/api-docs`, BYOK Gemini AI, `apps/web/vercel.json` |
| **Node 01 — Core API** | `services/core-api/` | FastAPI + PyMuPDF + `pymupdf4llm` + `pikepdf` + `pdfplumber` + `pdf2docx` + `python-pptx` + `openpyxl` | Preserved v1 DeckText engine + compress/repair/protect/unlock/redact/conversions/layout blocks |
| **Node 02 — Office API** | `services/office-api/` | Docker FastAPI + LibreOffice + WeasyPrint (`asyncio.Semaphore(1)`) | Office → PDF + SSRF-guarded HTML/URL → PDF |
| **Node 03 — OCR API** | `services/ocr-api/` | Docker FastAPI + OCRmyPDF + Tesseract (`eng`, `hin`) (`asyncio.Semaphore(1)`, `MAX_OCR_PAGES=20`) | Searchable OCR PDF + JSON text output |

---

## 2. Copy-Paste Deployment Steps

### Step 1 — Push `main` & `v1-legacy` Tag to GitHub
```powershell
cd C:\Users\Parth\Downloads\PPTX-TXT
git push origin main
git push origin v1-legacy
```

### Step 2 — Deploy `render.yaml` Blueprint (3 Free-Tier Docker Services)
1. Go to **Render Dashboard → Blueprints → New Blueprint Instance**.
2. Connect **`Parth-Aish/PPTX-To-TXT`**.
3. Deploy `decktext-core-api`, `decktext-office-api`, and `decktext-ocr-api`.
4. **Pause or delete** your old standalone v1 `decktext` Render web service so you do not double-spend free instance hours.

### Step 3 — Deploy `apps/web` to Vercel
1. Go to **Vercel Dashboard → Add New Project → Import `Parth-Aish/PPTX-To-TXT`**.
2. Set **Root Directory** = **`apps/web`** (reads `apps/web/vercel.json` so `/tool/merge-pdf`, `/workflows`, and `/api-docs` never 404 on refresh).
3. Add these **3 Environment Variables**:
   - `VITE_CORE_API_URL` = `https://decktext-core-api.onrender.com`
   - `VITE_OFFICE_API_URL` = `https://decktext-office-api.onrender.com`
   - `VITE_OCR_API_URL` = `https://decktext-ocr-api.onrender.com`
4. Click **Deploy**, then lock `ALLOWED_ORIGINS` on all 3 Render services to your live Vercel URL.
