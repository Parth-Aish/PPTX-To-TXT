import JSZip from 'jszip';
import {
  PDFCheckBox,
  PDFDocument,
  PDFDropdown,
  PDFRadioGroup,
  PDFTextField,
  StandardFonts,
  degrees,
  rgb,
} from 'pdf-lib';
import * as pdfjsLib from 'pdfjs-dist';
import { parsePageRange } from './pdfJsHelper';

export interface OrganizePlanItem {
  id: string;
  /** 1-based original page number, or null for an inserted blank page */
  sourcePageNumber: number | null;
  rotationDelta: number;
}

export interface AnnotationOverlay {
  id: string;
  pageNumber: number; // 1-based
  type: 'text' | 'highlight' | 'rect' | 'line' | 'ink' | 'image';
  /** Normalized 0..1 coordinates measured from top-left */
  x: number;
  y: number;
  w?: number;
  h?: number;
  x2?: number;
  y2?: number;
  text?: string;
  colorHex?: string;
  fontSize?: number;
  points?: Array<{ x: number; y: number }>;
  imageBytes?: Uint8Array;
  imageMime?: string;
}

export interface DetectedFormField {
  name: string;
  kind: 'text' | 'checkbox' | 'dropdown' | 'radio';
  value: string | boolean;
  options?: string[];
}

export interface CustomNewFormField {
  id: string;
  pageNumber: number;
  kind: 'text' | 'checkbox';
  name: string;
  x: number; // normalized 0..1 top-left
  y: number;
  w: number;
  h: number;
}

export type WorkflowStep =
  | { id: string; type: 'remove-pages'; pagesSpec: string }
  | { id: string; type: 'extract-pages'; pagesSpec: string }
  | { id: string; type: 'rotate-pdf'; angle: 90 | 180 | 270 }
  | { id: string; type: 'page-numbers'; position: 'bottom-right' | 'bottom-center' | 'bottom-left'; format: 'simple' | 'of' | 'page' }
  | { id: string; type: 'watermark-pdf'; text: string; opacity: number; angle: number };

function hexToRgbTuple(hex = '#ffffff'): [number, number, number] {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return [1, 1, 1];
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  return [r, g, b];
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function imageBytesToPngBytes(
  bytes: Uint8Array,
  mime: string
): Promise<Uint8Array> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy.buffer], { type: mime || 'image/png' });
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D unavailable');
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  const outBlob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/png'));
  if (!outBlob) throw new Error('PNG conversion failed');
  return new Uint8Array(await outBlob.arrayBuffer());
}

async function embedAnyImage(doc: PDFDocument, bytes: Uint8Array, mime: string) {
  const lower = (mime || '').toLowerCase();
  if (lower.includes('jpeg') || lower.includes('jpg')) {
    return doc.embedJpg(bytes);
  }
  if (lower.includes('png')) {
    return doc.embedPng(bytes);
  }
  const pngBytes = await imageBytesToPngBytes(bytes, mime);
  return doc.embedPng(pngBytes);
}

// ─── 1. Merge PDF ───────────────────────────────────────────────────────────
export async function mergePdfs(fileBuffers: Uint8Array[]): Promise<Uint8Array> {
  if (!fileBuffers.length) throw new Error('Upload at least 2 PDFs or 1 PDF to merge.');
  const merged = await PDFDocument.create();
  for (const buf of fileBuffers) {
    const src = await PDFDocument.load(buf);
    const copied = await merged.copyPages(src, src.getPageIndices());
    copied.forEach((p) => merged.addPage(p));
  }
  return merged.save();
}

// ─── 2. Split PDF ───────────────────────────────────────────────────────────
export async function splitPdf(
  bytes: Uint8Array,
  mode: 'ranges' | 'everyN' | 'all',
  rangesSpec: string,
  everyN = 1
): Promise<{ bytes: Uint8Array; isZip: boolean; filename: string; partCount: number }> {
  const src = await PDFDocument.load(bytes);
  const total = src.getPageCount();
  if (total === 0) throw new Error('PDF contains 0 pages.');

  const groups: Array<{ label: string; pages: number[] }> = [];

  if (mode === 'all') {
    for (let p = 1; p <= total; p++) {
      groups.push({ label: `page_${String(p).padStart(3, '0')}`, pages: [p] });
    }
  } else if (mode === 'everyN') {
    const n = Math.max(1, Math.floor(everyN));
    for (let p = 1; p <= total; p += n) {
      const end = Math.min(total, p + n - 1);
      const chunk: number[] = [];
      for (let k = p; k <= end; k++) chunk.push(k);
      groups.push({ label: `pages_${p}-${end}`, pages: chunk });
    }
  } else {
    const segments = rangesSpec
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (!segments.length) {
      throw new Error('Enter at least one range such as "1-3, 5, 7-9".');
    }
    segments.forEach((seg, idx) => {
      const pages = parsePageRange(seg, total);
      groups.push({ label: `part_${idx + 1}_p${seg.replace(/[^0-9-]/g, '')}`, pages });
    });
  }

  if (groups.length === 1 && mode === 'ranges') {
    const outDoc = await PDFDocument.create();
    const indices = groups[0].pages.map((p) => p - 1);
    const copied = await outDoc.copyPages(src, indices);
    copied.forEach((pg) => outDoc.addPage(pg));
    return {
      bytes: await outDoc.save(),
      isZip: false,
      filename: `${groups[0].label}.pdf`,
      partCount: 1,
    };
  }

  const zip = new JSZip();
  for (const grp of groups) {
    const partDoc = await PDFDocument.create();
    const copied = await partDoc.copyPages(
      src,
      grp.pages.map((p) => p - 1)
    );
    copied.forEach((pg) => partDoc.addPage(pg));
    zip.file(`${grp.label}.pdf`, await partDoc.save());
  }
  const zipBytes = await zip.generateAsync({ type: 'uint8array' });
  return {
    bytes: zipBytes,
    isZip: true,
    filename: 'decktext-split.zip',
    partCount: groups.length,
  };
}

// ─── 3. Organize PDF (Reorder, Rotate, Duplicate, Blank Page, Delete) ───────
export async function organizePdf(
  bytes: Uint8Array,
  plan: OrganizePlanItem[]
): Promise<Uint8Array> {
  if (!plan.length) throw new Error('Cannot export 0 pages.');
  const src = await PDFDocument.load(bytes);
  const out = await PDFDocument.create();
  const refPage = src.getPage(0);
  const { width, height } = refPage ? refPage.getSize() : { width: 595, height: 842 };

  for (const item of plan) {
    if (item.sourcePageNumber === null) {
      const blank = out.addPage([width, height]);
      if (item.rotationDelta % 360 !== 0) {
        blank.setRotation(degrees(item.rotationDelta));
      }
      continue;
    }
    const idx = item.sourcePageNumber - 1;
    const [copied] = await out.copyPages(src, [idx]);
    const currentRot = copied.getRotation().angle;
    copied.setRotation(degrees((currentRot + item.rotationDelta) % 360));
    out.addPage(copied);
  }
  return out.save();
}

// ─── 4. Remove Pages ────────────────────────────────────────────────────────
export async function removePages(bytes: Uint8Array, pagesToRemove: number[]): Promise<Uint8Array> {
  const src = await PDFDocument.load(bytes);
  const total = src.getPageCount();
  const dropSet = new Set(pagesToRemove);
  const keepIndices = Array.from({ length: total }, (_, i) => i).filter(
    (idx) => !dropSet.has(idx + 1)
  );
  if (!keepIndices.length) throw new Error('Cannot remove every page from the PDF.');
  const out = await PDFDocument.create();
  const copied = await out.copyPages(src, keepIndices);
  copied.forEach((p) => out.addPage(p));
  return out.save();
}

// ─── 5. Extract Pages ───────────────────────────────────────────────────────
export async function extractPages(bytes: Uint8Array, pagesToKeep: number[]): Promise<Uint8Array> {
  if (!pagesToKeep.length) throw new Error('Select at least one page to extract.');
  const src = await PDFDocument.load(bytes);
  const total = src.getPageCount();
  const validIndices = pagesToKeep
    .filter((p) => p >= 1 && p <= total)
    .map((p) => p - 1);
  if (!validIndices.length) throw new Error('No valid pages selected.');
  const out = await PDFDocument.create();
  const copied = await out.copyPages(src, validIndices);
  copied.forEach((p) => out.addPage(p));
  return out.save();
}

// ─── 6. Images / Scan to PDF ────────────────────────────────────────────────
export async function imagesToPdf(
  items: Array<{ bytes: Uint8Array; mime: string }>,
  opts: {
    pageSize: 'A4' | 'Letter' | 'Fit';
    orientation: 'portrait' | 'landscape';
    margin: 'none' | 'small' | 'normal';
  }
): Promise<Uint8Array> {
  if (!items.length) throw new Error('Add at least one image.');
  const doc = await PDFDocument.create();
  const marginPt = opts.margin === 'none' ? 0 : opts.margin === 'small' ? 20 : 42;

  for (const item of items) {
    const embedded = await embedAnyImage(doc, item.bytes, item.mime);
    let pw: number;
    let ph: number;

    if (opts.pageSize === 'Fit') {
      pw = embedded.width + marginPt * 2;
      ph = embedded.height + marginPt * 2;
    } else {
      const baseW = opts.pageSize === 'A4' ? 595.28 : 612;
      const baseH = opts.pageSize === 'A4' ? 841.89 : 792;
      pw = opts.orientation === 'landscape' ? baseH : baseW;
      ph = opts.orientation === 'landscape' ? baseW : baseH;
    }

    const page = doc.addPage([pw, ph]);
    const maxW = Math.max(10, pw - marginPt * 2);
    const maxH = Math.max(10, ph - marginPt * 2);
    const scale = Math.min(maxW / embedded.width, maxH / embedded.height);
    const drawW = embedded.width * scale;
    const drawH = embedded.height * scale;

    page.drawImage(embedded, {
      x: (pw - drawW) / 2,
      y: (ph - drawH) / 2,
      width: drawW,
      height: drawH,
    });
  }

  return doc.save();
}

// ─── 7. PDF to JPG ──────────────────────────────────────────────────────────
export async function pdfToJpg(
  bytes: Uint8Array,
  pagesSpec: string,
  dpi: 150 | 220 | 300
): Promise<{ bytes: Uint8Array; isZip: boolean; filename: string; count: number }> {
  const pdf = await pdfjsLib.getDocument({ data: bytes.slice() }).promise;
  try {
    const pages = parsePageRange(pagesSpec || 'all', pdf.numPages);
    const scale = dpi / 72;
    const renders: Array<{ name: string; bytes: Uint8Array }> = [];

    for (const p of pages) {
      const page = await pdf.getPage(p);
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
      const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.92));
      if (blob) {
        renders.push({
          name: `page_${String(p).padStart(3, '0')}.jpg`,
          bytes: new Uint8Array(await blob.arrayBuffer()),
        });
      }
      page.cleanup();
    }

    if (renders.length === 1) {
      return {
        bytes: renders[0].bytes,
        isZip: false,
        filename: renders[0].name,
        count: 1,
      };
    }

    const zip = new JSZip();
    for (const item of renders) {
      zip.file(item.name, item.bytes);
    }
    return {
      bytes: await zip.generateAsync({ type: 'uint8array' }),
      isZip: true,
      filename: 'decktext-pages-jpg.zip',
      count: renders.length,
    };
  } finally {
    await pdf.destroy();
  }
}

// ─── 8. Rotate PDF ──────────────────────────────────────────────────────────
export async function rotatePdf(
  bytes: Uint8Array,
  rotationsByPage: Record<number, number>,
  globalRotation = 0
): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes);
  const pages = doc.getPages();
  pages.forEach((pg, idx) => {
    const delta = rotationsByPage[idx + 1] ?? globalRotation;
    if (delta !== 0) {
      const curr = pg.getRotation().angle;
      pg.setRotation(degrees((curr + delta) % 360));
    }
  });
  return doc.save();
}

// ─── 9. Add Page Numbers ────────────────────────────────────────────────────
export async function addPageNumbers(
  bytes: Uint8Array,
  opts: {
    position:
      | 'top-left'
      | 'top-center'
      | 'top-right'
      | 'bottom-left'
      | 'bottom-center'
      | 'bottom-right';
    startNumber: number;
    format: 'simple' | 'of' | 'page';
    fontSize: number;
    margin: number;
  }
): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes);
  const font = await doc.embedFont(StandardFonts.HelveticaBold);
  const pages = doc.getPages();
  const total = pages.length;

  pages.forEach((page, idx) => {
    const num = opts.startNumber + idx;
    const totalNum = opts.startNumber + total - 1;
    const label =
      opts.format === 'of'
        ? `${num} / ${totalNum}`
        : opts.format === 'page'
        ? `Page ${num}`
        : `${num}`;

    const { width, height } = page.getSize();
    const textW = font.widthOfTextAtSize(label, opts.fontSize);
    const margin = Math.max(8, opts.margin);

    let x = width / 2 - textW / 2;
    if (opts.position.endsWith('left')) x = margin;
    if (opts.position.endsWith('right')) x = Math.max(margin, width - textW - margin);

    const y = opts.position.startsWith('top')
      ? Math.max(margin, height - margin - opts.fontSize)
      : margin;

    page.drawText(label, {
      x,
      y,
      size: opts.fontSize,
      font,
      color: rgb(0.12, 0.12, 0.12),
    });
  });

  return doc.save();
}

// ─── 10. Add Watermark ──────────────────────────────────────────────────────
export async function addWatermark(
  bytes: Uint8Array,
  opts: {
    kind: 'text' | 'image';
    text?: string;
    imageBytes?: Uint8Array;
    imageMime?: string;
    opacity: number;
    rotation: number;
    layout: 'center' | 'tile';
    fontSize: number;
  }
): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes);
  const font = await doc.embedFont(StandardFonts.HelveticaBold);
  const embeddedImg =
    opts.kind === 'image' && opts.imageBytes
      ? await embedAnyImage(doc, opts.imageBytes, opts.imageMime || 'image/png')
      : null;

  const textVal = (opts.text || 'CONFIDENTIAL').trim();
  const safeOpacity = Math.max(0.05, Math.min(1, opts.opacity));

  for (const page of doc.getPages()) {
    const { width, height } = page.getSize();
    if (opts.kind === 'image' && embeddedImg) {
      const targetW = Math.min(width * 0.45, embeddedImg.width);
      const scale = targetW / embeddedImg.width;
      const drawW = embeddedImg.width * scale;
      const drawH = embeddedImg.height * scale;

      if (opts.layout === 'center') {
        page.drawImage(embeddedImg, {
          x: (width - drawW) / 2,
          y: (height - drawH) / 2,
          width: drawW,
          height: drawH,
          opacity: safeOpacity,
          rotate: degrees(opts.rotation),
        });
      } else {
        const stepX = Math.max(140, drawW * 1.4);
        const stepY = Math.max(140, drawH * 1.6);
        for (let y = 40; y < height; y += stepY) {
          for (let x = 20; x < width; x += stepX) {
            page.drawImage(embeddedImg, {
              x,
              y,
              width: drawW * 0.55,
              height: drawH * 0.55,
              opacity: safeOpacity,
              rotate: degrees(opts.rotation),
            });
          }
        }
      }
      continue;
    }

    const sz = Math.max(10, opts.fontSize);
    const tw = font.widthOfTextAtSize(textVal, sz);
    if (opts.layout === 'center') {
      page.drawText(textVal, {
        x: width / 2 - tw / 2,
        y: height / 2 - sz / 2,
        size: sz,
        font,
        color: rgb(0.25, 0.25, 0.25),
        opacity: safeOpacity,
        rotate: degrees(opts.rotation),
      });
    } else {
      const stepX = Math.max(160, tw + 70);
      const stepY = 145;
      for (let y = 45; y < height; y += stepY) {
        for (let x = 20; x < width; x += stepX) {
          page.drawText(textVal, {
            x,
            y,
            size: Math.max(12, sz * 0.65),
            font,
            color: rgb(0.3, 0.3, 0.3),
            opacity: safeOpacity,
            rotate: degrees(opts.rotation),
          });
        }
      }
    }
  }

  return doc.save();
}

// ─── 11. Crop PDF ───────────────────────────────────────────────────────────
export async function cropPdf(
  bytes: Uint8Array,
  normBox: { x: number; y: number; w: number; h: number },
  scope: 'current' | 'all',
  currentPageNumber: number
): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes);
  const pages = doc.getPages();

  pages.forEach((page, idx) => {
    if (scope === 'current' && idx + 1 !== currentPageNumber) return;
    const { x: mx, y: my, width: mw, height: mh } = page.getMediaBox();
    const cropX = mx + normBox.x * mw;
    const cropW = Math.max(24, normBox.w * mw);
    const cropH = Math.max(24, normBox.h * mh);
    // Top-left norm Y -> PDF bottom-left Y
    const cropY = my + mh * (1 - normBox.y - normBox.h);
    page.setCropBox(cropX, Math.max(my, cropY), cropW, cropH);
  });

  return doc.save();
}

// ─── 12. Edit / Annotate PDF ────────────────────────────────────────────────
export async function applyAnnotations(
  bytes: Uint8Array,
  annotations: AnnotationOverlay[]
): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes);
  const font = await doc.embedFont(StandardFonts.HelveticaBold);
  const pages = doc.getPages();

  for (const ann of annotations) {
    const page = pages[ann.pageNumber - 1];
    if (!page) continue;
    const { width, height } = page.getSize();
    const [r, g, b] = hexToRgbTuple(ann.colorHex || '#111111');
    const col = rgb(r, g, b);

    if (ann.type === 'text' && ann.text) {
      const sz = ann.fontSize || 14;
      page.drawText(ann.text, {
        x: ann.x * width,
        y: height - ann.y * height - sz,
        size: sz,
        font,
        color: col,
      });
    } else if (ann.type === 'highlight') {
      const rw = (ann.w ?? 0.2) * width;
      const rh = (ann.h ?? 0.04) * height;
      page.drawRectangle({
        x: ann.x * width,
        y: height - ann.y * height - rh,
        width: rw,
        height: rh,
        color: col,
        opacity: 0.3,
      });
    } else if (ann.type === 'rect') {
      const rw = (ann.w ?? 0.18) * width;
      const rh = (ann.h ?? 0.1) * height;
      page.drawRectangle({
        x: ann.x * width,
        y: height - ann.y * height - rh,
        width: rw,
        height: rh,
        borderColor: col,
        borderWidth: 2,
      });
    } else if (ann.type === 'line') {
      page.drawLine({
        start: { x: ann.x * width, y: height - ann.y * height },
        end: {
          x: (ann.x2 ?? ann.x + 0.18) * width,
          y: height - (ann.y2 ?? ann.y) * height,
        },
        thickness: 2,
        color: col,
      });
    } else if (ann.type === 'ink' && ann.points && ann.points.length > 1) {
      for (let i = 1; i < ann.points.length; i++) {
        const prev = ann.points[i - 1];
        const curr = ann.points[i];
        page.drawLine({
          start: { x: prev.x * width, y: height - prev.y * height },
          end: { x: curr.x * width, y: height - curr.y * height },
          thickness: 2,
          color: col,
        });
      }
    } else if (ann.type === 'image' && ann.imageBytes) {
      const img = await embedAnyImage(doc, ann.imageBytes, ann.imageMime || 'image/png');
      const rw = (ann.w ?? 0.22) * width;
      const rh = rw * (img.height / Math.max(img.width, 1));
      page.drawImage(img, {
        x: ann.x * width,
        y: height - ann.y * height - rh,
        width: rw,
        height: rh,
      });
    }
  }

  return doc.save();
}

// ─── 13. PDF Forms (Fill & Build) ───────────────────────────────────────────
export async function inspectAcroFormFields(bytes: Uint8Array): Promise<DetectedFormField[]> {
  const doc = await PDFDocument.load(bytes);
  const form = doc.getForm();
  const fields = form.getFields();
  const detected: DetectedFormField[] = [];

  for (const field of fields) {
    const name = field.getName();
    if (field instanceof PDFTextField) {
      detected.push({ name, kind: 'text', value: field.getText() || '' });
    } else if (field instanceof PDFCheckBox) {
      detected.push({ name, kind: 'checkbox', value: field.isChecked() });
    } else if (field instanceof PDFDropdown) {
      detected.push({
        name,
        kind: 'dropdown',
        value: field.getSelected()[0] || '',
        options: field.getOptions(),
      });
    } else if (field instanceof PDFRadioGroup) {
      detected.push({
        name,
        kind: 'radio',
        value: field.getSelected() || '',
        options: field.getOptions(),
      });
    }
  }
  return detected;
}

export async function fillAndBuildPdfForm(
  bytes: Uint8Array | null,
  values: Record<string, string | boolean>,
  flatten: boolean,
  customFields: CustomNewFormField[]
): Promise<Uint8Array> {
  const doc = bytes ? await PDFDocument.load(bytes) : await PDFDocument.create();
  if (doc.getPageCount() === 0) {
    doc.addPage([595.28, 841.89]);
  }
  const form = doc.getForm();
  const font = await doc.embedFont(StandardFonts.Helvetica);

  // Fill existing AcroForm fields
  for (const [name, val] of Object.entries(values)) {
    try {
      const f = form.getField(name);
      if (f instanceof PDFTextField && typeof val === 'string') {
        f.setText(val);
      } else if (f instanceof PDFCheckBox && typeof val === 'boolean') {
        if (val) f.check();
        else f.uncheck();
      } else if (f instanceof PDFDropdown && typeof val === 'string' && val) {
        f.select(val);
      } else if (f instanceof PDFRadioGroup && typeof val === 'string' && val) {
        f.select(val);
      }
    } catch {
      // ignore unmatched names
    }
  }

  // Stamp newly created interactive form fields
  const pages = doc.getPages();
  for (const cf of customFields) {
    const page = pages[cf.pageNumber - 1] || pages[0];
    const { width, height } = page.getSize();
    const fx = cf.x * width;
    const fw = Math.max(40, cf.w * width);
    const fh = Math.max(18, cf.h * height);
    const fy = height - cf.y * height - fh;

    if (cf.kind === 'text') {
      const tf = form.createTextField(cf.name);
      tf.setText('');
      tf.addToPage(page, { x: fx, y: Math.max(10, fy), width: fw, height: fh, borderWidth: 1 });
      page.drawText(cf.name, {
        x: fx,
        y: Math.max(10, fy) + fh + 4,
        size: 9,
        font,
        color: rgb(0.25, 0.25, 0.25),
      });
    } else {
      const cb = form.createCheckBox(cf.name);
      cb.addToPage(page, { x: fx, y: Math.max(10, fy), width: 16, height: 16, borderWidth: 1 });
      page.drawText(cf.name, {
        x: fx + 22,
        y: Math.max(10, fy) + 4,
        size: 10,
        font,
        color: rgb(0.1, 0.1, 0.1),
      });
    }
  }

  if (flatten) {
    form.flatten();
  }
  return doc.save();
}

// ─── 14. Sign PDF (DeckSign + SHA-256 Integrity Certificate) ────────────────
export async function signPdfDeckSign(
  bytes: Uint8Array,
  opts: {
    sigPngBytes: Uint8Array;
    pageNumber: number;
    normBox: { x: number; y: number; w: number; h: number };
    appendCertificate: boolean;
    signerName: string;
  }
): Promise<{ pdfBytes: Uint8Array; sha256: string }> {
  const doc = await PDFDocument.load(bytes);
  const srcHash = await sha256Hex(bytes);
  const pages = doc.getPages();
  const targetPage = pages[Math.max(0, Math.min(opts.pageNumber - 1, pages.length - 1))];
  const img = await doc.embedPng(opts.sigPngBytes);

  const { width, height } = targetPage.getSize();
  const drawW = opts.normBox.w * width;
  const drawH = drawW * (img.height / Math.max(img.width, 1));
  const drawX = opts.normBox.x * width;
  const drawY = height - opts.normBox.y * height - drawH;

  targetPage.drawImage(img, {
    x: drawX,
    y: Math.max(10, drawY),
    width: drawW,
    height: drawH,
  });

  if (opts.appendCertificate) {
    const certPage = doc.addPage([595.28, 841.89]);
    const mono = await doc.embedFont(StandardFonts.Courier);
    const monoBold = await doc.embedFont(StandardFonts.CourierBold);
    const pw = 595.28;
    const ph = 841.89;

    certPage.drawRectangle({ x: 0, y: 0, width: pw, height: ph, color: rgb(0, 0, 0) });
    certPage.drawRectangle({
      x: 36,
      y: 36,
      width: pw - 72,
      height: ph - 72,
      borderColor: rgb(1, 1, 1),
      borderWidth: 1,
    });

    certPage.drawText('DECKSIGN // ELECTRONIC SIGNATURE + SHA-256 INTEGRITY CERTIFICATE', {
      x: 56,
      y: ph - 82,
      size: 11,
      font: monoBold,
      color: rgb(1, 1, 1),
    });

    certPage.drawLine({
      start: { x: 56, y: ph - 98 },
      end: { x: pw - 56, y: ph - 98 },
      thickness: 1,
      color: rgb(0.4, 0.4, 0.4),
    });

    const signedAt = new Date().toISOString();
    const lines = [
      `SIGNER IDENTITY : ${opts.signerName || 'AUTHORIZED SIGNATORY'}`,
      `SIGNED PAGE     : PAGE ${opts.pageNumber} OF ${pages.length}`,
      `TIMESTAMP (UTC) : ${signedAt}`,
      `VERIFY ENGINE   : DECKTEXT OS CLIENT WEBCRYPTO (ZERO UPLOAD)`,
      `SOURCE SHA-256  : ${srcHash}`,
      `INTEGRITY NOTE  : Electronic Signature + SHA-256 Integrity Certificate`,
    ];

    lines.forEach((line, idx) => {
      certPage.drawText(line, {
        x: 56,
        y: ph - 140 - idx * 24,
        size: 9.5,
        font: mono,
        color: rgb(0.85, 0.85, 0.85),
      });
    });

    certPage.drawText('EMBEDDED SIGNATURE SPECIMEN:', {
      x: 56,
      y: ph - 320,
      size: 10,
      font: monoBold,
      color: rgb(0.7, 0.7, 0.7),
    });

    certPage.drawRectangle({
      x: 56,
      y: ph - 430,
      width: 240,
      height: 92,
      color: rgb(1, 1, 1),
    });
    const specW = 200;
    const specH = Math.min(72, specW * (img.height / Math.max(img.width, 1)));
    certPage.drawImage(img, {
      x: 76,
      y: ph - 420 + (72 - specH) / 2,
      width: specW,
      height: specH,
    });
  }

  const outBytes = await doc.save();
  const finalHash = await sha256Hex(outBytes);
  return { pdfBytes: outBytes, sha256: finalHash };
}

// ─── 15. Clean Unicode Translated PDF Export (Canvas -> PDF) ──────────────
export async function buildTranslatedPdf(
  heading: string,
  translatedPages: string[]
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const pageW = 1240;
  const pageH = 1754;
  const margin = 90;
  const maxTextW = pageW - margin * 2;

  for (let i = 0; i < translatedPages.length; i++) {
    const canvas = document.createElement('canvas');
    canvas.width = pageW;
    canvas.height = pageH;
    const ctx = canvas.getContext('2d');
    if (!ctx) continue;

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, pageW, pageH);
    ctx.fillStyle = '#000000';
    ctx.font = 'bold 20px "Inter", system-ui, sans-serif';
    ctx.fillText(`${heading} — PAGE ${i + 1}`, margin, 74);

    ctx.strokeStyle = '#CCCCCC';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(margin, 92);
    ctx.lineTo(pageW - margin, 92);
    ctx.stroke();

    ctx.font = '24px "Inter", system-ui, sans-serif';
    const rawLines = (translatedPages[i] || '').split(/\r?\n/);
    let cursorY = 140;

    for (const para of rawLines) {
      if (!para.trim()) {
        cursorY += 18;
        continue;
      }
      const words = para.split(/\s+/);
      let line = '';
      for (const word of words) {
        const candidate = line ? `${line} ${word}` : word;
        if (ctx.measureText(candidate).width > maxTextW && line) {
          ctx.fillText(line, margin, cursorY);
          cursorY += 34;
          line = word;
        } else {
          line = candidate;
        }
        if (cursorY > pageH - margin) break;
      }
      if (line && cursorY <= pageH - margin) {
        ctx.fillText(line, margin, cursorY);
        cursorY += 38;
      }
      if (cursorY > pageH - margin) break;
    }

    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.9));
    if (!blob) continue;
    const imgBytes = new Uint8Array(await blob.arrayBuffer());
    const jpg = await doc.embedJpg(imgBytes);
    const pdfPage = doc.addPage([595.28, 841.89]);
    pdfPage.drawImage(jpg, { x: 0, y: 0, width: 595.28, height: 841.89 });
  }

  if (doc.getPageCount() === 0) doc.addPage([595.28, 841.89]);
  return doc.save();
}

// ─── 16. Custom Workflows (Uint8Array Pipeline Handoff) ───────────────────────
export async function runWorkflowPipeline(
  initialBuffers: Uint8Array[],
  steps: WorkflowStep[]
): Promise<{ bytes: Uint8Array; logs: string[] }> {
  if (!initialBuffers.length) throw new Error('Upload at least one PDF to run workflow.');
  let current = initialBuffers.length > 1 ? await mergePdfs(initialBuffers) : initialBuffers[0];
  const logs: string[] = [
    `INGEST: ${initialBuffers.length} PDF(s) ready (${(current.byteLength / 1024).toFixed(1)} KB)`,
  ];

  for (const step of steps) {
    const doc = await PDFDocument.load(current);
    const total = doc.getPageCount();

    if (step.type === 'remove-pages') {
      const toRemove = parsePageRange(step.pagesSpec, total);
      current = await removePages(current, toRemove);
      logs.push(`REMOVE PAGES (${step.pagesSpec}): stripped ${toRemove.length} page(s)`);
    } else if (step.type === 'extract-pages') {
      const toKeep = parsePageRange(step.pagesSpec, total);
      current = await extractPages(current, toKeep);
      logs.push(`EXTRACT PAGES (${step.pagesSpec}): retained ${toKeep.length} page(s)`);
    } else if (step.type === 'rotate-pdf') {
      current = await rotatePdf(current, {}, step.angle);
      logs.push(`ROTATE PDF: applied +${step.angle}°`);
    } else if (step.type === 'page-numbers') {
      current = await addPageNumbers(current, {
        position: step.position,
        startNumber: 1,
        format: step.format,
        fontSize: 11,
        margin: 24,
      });
      logs.push(`PAGE NUMBERS: stamped (${step.position})`);
    } else if (step.type === 'watermark-pdf') {
      current = await addWatermark(current, {
        kind: 'text',
        text: step.text,
        opacity: step.opacity,
        rotation: step.angle,
        layout: 'center',
        fontSize: 42,
      });
      logs.push(`WATERMARK: stamped "${step.text}"`);
    }
  }

  return { bytes: current, logs };
}
