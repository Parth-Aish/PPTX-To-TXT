import * as pdfjsLib from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

export interface PdfThumbnail {
  pageNumber: number;
  dataUrl: string;
  width: number;
  height: number;
  aspectRatio: number;
}

export interface PdfPageText {
  pageNumber: number;
  text: string;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
    a.remove();
  }, 1500);
}

export function downloadBytes(
  bytes: Uint8Array,
  filename: string,
  mimeType = 'application/pdf'
): void {
  const safeCopy = new Uint8Array(bytes.byteLength);
  safeCopy.set(bytes);
  const blob = new Blob([safeCopy.buffer], { type: mimeType });
  downloadBlob(blob, filename);
}

/**
 * Parse 1-based page specification ("1-3, 5, 7-9" or "all") into sorted unique page numbers.
 */
export function parsePageRange(spec: string, totalPages: number): number[] {
  if (totalPages <= 0) return [];
  const raw = (spec || '').trim();
  if (!raw || raw.toLowerCase() === 'all') {
    return Array.from({ length: totalPages }, (_, i) => i + 1);
  }

  const out = new Set<number>();
  const tokens = raw.split(',').map((s) => s.trim());
  for (const tok of tokens) {
    if (!tok) {
      throw new Error(`Invalid empty segment in page range "${raw}"`);
    }
    if (!tok.includes('-')) {
      if (!/^\d+$/.test(tok)) {
        throw new Error(`Invalid page number "${tok}"`);
      }
      const p = Number(tok);
      if (p < 1 || p > totalPages) {
        throw new Error(`Page ${p} out of range (1..${totalPages})`);
      }
      out.add(p);
      continue;
    }

    const parts = tok.split('-').map((s) => s.trim());
    if (parts.length !== 2 || (!parts[0] && !parts[1])) {
      throw new Error(`Invalid range "${tok}"`);
    }
    const start = parts[0] ? Number(parts[0]) : 1;
    const end = parts[1] ? Number(parts[1]) : totalPages;
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 1 ||
      end > totalPages ||
      start > end
    ) {
      throw new Error(`Invalid range "${tok}" for ${totalPages}-page document`);
    }
    for (let p = start; p <= end; p++) {
      out.add(p);
    }
  }
  return Array.from(out).sort((a, b) => a - b);
}

export async function getPdfPageCount(bytes: Uint8Array): Promise<number> {
  const loadingTask = pdfjsLib.getDocument({ data: bytes.slice() });
  const pdf = await loadingTask.promise;
  try {
    return pdf.numPages;
  } finally {
    await pdf.destroy();
  }
}

export async function renderPdfThumbnails(
  bytes: Uint8Array,
  maxPages = 60,
  targetWidth = 220
): Promise<{ totalPages: number; thumbnails: PdfThumbnail[] }> {
  const loadingTask = pdfjsLib.getDocument({ data: bytes.slice() });
  const pdf = await loadingTask.promise;
  const totalPages = pdf.numPages;
  const count = Math.min(totalPages, maxPages);
  const thumbnails: PdfThumbnail[] = [];

  try {
    for (let i = 1; i <= count; i++) {
      const page = await pdf.getPage(i);
      const vp1 = page.getViewport({ scale: 1 });
      const scale = targetWidth / Math.max(vp1.width, 1);
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: ctx, viewport }).promise;
      }
      thumbnails.push({
        pageNumber: i,
        dataUrl: canvas.toDataURL('image/jpeg', 0.82),
        width: vp1.width,
        height: vp1.height,
        aspectRatio: vp1.width / Math.max(vp1.height, 1),
      });
      page.cleanup();
    }
    return { totalPages, thumbnails };
  } finally {
    await pdf.destroy();
  }
}

export async function renderPdfPageToCanvas(
  bytes: Uint8Array,
  pageNumber: number,
  targetWidth = 760
): Promise<{ canvas: HTMLCanvasElement; pdfWidth: number; pdfHeight: number }> {
  const loadingTask = pdfjsLib.getDocument({ data: bytes.slice() });
  const pdf = await loadingTask.promise;
  try {
    const safePage = Math.max(1, Math.min(pageNumber, pdf.numPages));
    const page = await pdf.getPage(safePage);
    const vp1 = page.getViewport({ scale: 1 });
    const scale = targetWidth / Math.max(vp1.width, 1);
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport }).promise;
    }
    page.cleanup();
    return { canvas, pdfWidth: vp1.width, pdfHeight: vp1.height };
  } finally {
    await pdf.destroy();
  }
}

export async function extractPdfTextPages(bytes: Uint8Array): Promise<PdfPageText[]> {
  const loadingTask = pdfjsLib.getDocument({ data: bytes.slice() });
  const pdf = await loadingTask.promise;
  const pages: PdfPageText[] = [];
  try {
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const tc = await page.getTextContent();
      const lines: string[] = [];
      let currentLine = '';
      let lastY: number | null = null;
      for (const item of tc.items) {
        if (!('str' in item)) continue;
        const y = Array.isArray(item.transform) ? item.transform[5] : null;
        if (lastY !== null && y !== null && Math.abs(y - lastY) > 4) {
          if (currentLine.trim()) lines.push(currentLine.trim());
          currentLine = item.str;
        } else {
          currentLine += (currentLine && item.str ? ' ' : '') + item.str;
        }
        lastY = y;
      }
      if (currentLine.trim()) lines.push(currentLine.trim());
      pages.push({ pageNumber: i, text: lines.join('\n') });
      page.cleanup();
    }
    return pages;
  } finally {
    await pdf.destroy();
  }
}
