import JSZip from 'jszip';

export type DeckImgOperation = 'compress' | 'resize' | 'crop' | 'convert';
export type DeckImgFormat = 'image/jpeg' | 'image/png' | 'image/webp';
export type CropPreset = 'free' | '1:1' | '16:9' | '4:5';

export interface DeckImgFileItem {
  id: string;
  file: File;
  name: string;
  originalBytes: number;
  width: number;
  height: number;
  previewUrl: string;
}

export interface DeckImgResultItem {
  id: string;
  outputName: string;
  mime: DeckImgFormat;
  originalBytes: number;
  processedBytes: number;
  width: number;
  height: number;
  bytes: Uint8Array;
  previewUrl: string;
}

export interface DeckImgOptions {
  operation: DeckImgOperation;
  quality: number; // 0.1..1.0
  format: DeckImgFormat;
  resizeMode: 'dimensions' | 'percent';
  targetWidth: number;
  targetHeight: number;
  lockAspect: boolean;
  scalePercent: number;
  cropPreset: CropPreset;
  customCropNorm: { x: number; y: number; w: number; h: number };
}

function getExtForMime(mime: DeckImgFormat): string {
  if (mime === 'image/png') return 'png';
  if (mime === 'image/webp') return 'webp';
  return 'jpg';
}

export async function inspectImageFile(file: File): Promise<DeckImgFileItem> {
  const url = URL.createObjectURL(file);
  const bitmap = await createImageBitmap(file);
  const width = bitmap.width;
  const height = bitmap.height;
  bitmap.close();
  return {
    id: `${file.name}-${file.size}-${Math.random().toString(36).slice(2, 7)}`,
    file,
    name: file.name,
    originalBytes: file.size,
    width,
    height,
    previewUrl: url,
  };
}

export async function processDeckImgBatch(
  items: DeckImgFileItem[],
  opts: DeckImgOptions
): Promise<{
  results: DeckImgResultItem[];
  zipBytes: Uint8Array | null;
}> {
  const results: DeckImgResultItem[] = [];

  for (const item of items) {
    const bitmap = await createImageBitmap(item.file);
    let sx = 0;
    let sy = 0;
    let sw = bitmap.width;
    let sh = bitmap.height;

    if (opts.operation === 'crop') {
      if (opts.cropPreset === 'free') {
        sx = Math.round(opts.customCropNorm.x * bitmap.width);
        sy = Math.round(opts.customCropNorm.y * bitmap.height);
        sw = Math.max(1, Math.round(opts.customCropNorm.w * bitmap.width));
        sh = Math.max(1, Math.round(opts.customCropNorm.h * bitmap.height));
      } else {
        const [arW, arH] =
          opts.cropPreset === '1:1'
            ? [1, 1]
            : opts.cropPreset === '16:9'
            ? [16, 9]
            : [4, 5];
        const targetRatio = arW / arH;
        const currRatio = bitmap.width / bitmap.height;
        if (currRatio > targetRatio) {
          sw = Math.round(bitmap.height * targetRatio);
          sx = Math.round((bitmap.width - sw) / 2);
        } else {
          sh = Math.round(bitmap.width / targetRatio);
          sy = Math.round((bitmap.height - sh) / 2);
        }
      }
    }

    let dw = sw;
    let dh = sh;
    if (opts.operation === 'resize') {
      if (opts.resizeMode === 'percent') {
        const factor = Math.max(0.05, Math.min(4, opts.scalePercent / 100));
        dw = Math.max(1, Math.round(bitmap.width * factor));
        dh = Math.max(1, Math.round(bitmap.height * factor));
      } else {
        dw = Math.max(1, opts.targetWidth || bitmap.width);
        dh = opts.lockAspect
          ? Math.max(1, Math.round((dw * bitmap.height) / Math.max(1, bitmap.width)))
          : Math.max(1, opts.targetHeight || bitmap.height);
      }
    }

    const canvas = document.createElement('canvas');
    canvas.width = dw;
    canvas.height = dh;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      bitmap.close();
      throw new Error('Canvas 2D unavailable.');
    }

    const outMime = opts.operation === 'compress' ? (item.file.type === 'image/png' ? 'image/jpeg' : opts.format) : opts.format;
    if (outMime === 'image/jpeg') {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, dw, dh);
    }

    ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, dw, dh);
    bitmap.close();

    const blob = await new Promise<Blob | null>((r) =>
      canvas.toBlob(r, outMime, Math.max(0.1, Math.min(1, opts.quality)))
    );
    if (!blob) throw new Error(`Failed encoding ${item.name}`);
    const outBytes = new Uint8Array(await blob.arrayBuffer());
    const baseName = item.name.replace(/\.[^.]+$/, '');
    const outputName = `${baseName}_deckimg.${getExtForMime(outMime)}`;

    results.push({
      id: item.id,
      outputName,
      mime: outMime,
      originalBytes: item.originalBytes,
      processedBytes: outBytes.byteLength,
      width: dw,
      height: dh,
      bytes: outBytes,
      previewUrl: URL.createObjectURL(blob),
    });
  }

  let zipBytes: Uint8Array | null = null;
  if (results.length > 1) {
    const zip = new JSZip();
    for (const res of results) {
      zip.file(res.outputName, res.bytes);
    }
    zipBytes = await zip.generateAsync({ type: 'uint8array' });
  }

  return { results, zipBytes };
}

export async function applyScanFilterToImage(
  file: Blob,
  mode: 'bw' | 'contrast' | 'original'
): Promise<{ bytes: Uint8Array; previewUrl: string }> {
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    bitmap.close();
    throw new Error('Canvas unavailable');
  }
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();

  if (mode !== 'original') {
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const d = imgData.data;
    for (let i = 0; i < d.length; i += 4) {
      const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      if (mode === 'bw') {
        const val = lum > 142 ? 255 : 0;
        d[i] = d[i + 1] = d[i + 2] = val;
      } else {
        const c = Math.max(0, Math.min(255, (lum - 128) * 1.45 + 138));
        d[i] = d[i + 1] = d[i + 2] = c;
      }
    }
    ctx.putImageData(imgData, 0, 0);
  }

  const outBlob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.9));
  if (!outBlob) throw new Error('Scan render failed');
  return {
    bytes: new Uint8Array(await outBlob.arrayBuffer()),
    previewUrl: URL.createObjectURL(outBlob),
  };
}

export function buildPixelDiffCanvas(
  canvasA: HTMLCanvasElement,
  canvasB: HTMLCanvasElement
): HTMLCanvasElement {
  const w = Math.max(canvasA.width, canvasB.width);
  const h = Math.max(canvasA.height, canvasB.height);
  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;

  const ctxA = canvasA.getContext('2d', { willReadFrequently: true });
  const ctxB = canvasB.getContext('2d', { willReadFrequently: true });
  const outCtx = out.getContext('2d');
  if (!ctxA || !ctxB || !outCtx) return out;

  const dataA = ctxA.getImageData(0, 0, canvasA.width, canvasA.height);
  const dataB = ctxB.getImageData(0, 0, canvasB.width, canvasB.height);
  const diffImg = outCtx.createImageData(w, h);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const oIdx = (y * w + x) * 4;
      const inA = x < canvasA.width && y < canvasA.height;
      const inB = x < canvasB.width && y < canvasB.height;
      const aIdx = (y * canvasA.width + x) * 4;
      const bIdx = (y * canvasB.width + x) * 4;

      const r1 = inA ? dataA.data[aIdx] : 255;
      const g1 = inA ? dataA.data[aIdx + 1] : 255;
      const b1 = inA ? dataA.data[aIdx + 2] : 255;

      const r2 = inB ? dataB.data[bIdx] : 255;
      const g2 = inB ? dataB.data[bIdx + 1] : 255;
      const b2 = inB ? dataB.data[bIdx + 2] : 255;

      const delta = Math.abs(r1 - r2) + Math.abs(g1 - g2) + Math.abs(b1 - b2);
      if (delta > 42) {
        diffImg.data[oIdx] = 239;
        diffImg.data[oIdx + 1] = 68;
        diffImg.data[oIdx + 2] = 68;
        diffImg.data[oIdx + 3] = 255;
      } else {
        const gray = Math.round((r1 + g1 + b1) / 3);
        diffImg.data[oIdx] = gray;
        diffImg.data[oIdx + 1] = gray;
        diffImg.data[oIdx + 2] = gray;
        diffImg.data[oIdx + 3] = 165;
      }
    }
  }
  outCtx.putImageData(diffImg, 0, 0);
  return out;
}
