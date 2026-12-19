import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  ArrowDown,
  ArrowUp,
  Check,
  Copy,
  CopyPlus,
  Download,
  FilePlus,
  Loader2,
  Play,
  RotateCw,
  Sparkles,
  Trash2,
  UploadCloud,
  X,
} from 'lucide-react';
import { PDFDocument } from 'pdf-lib';
import { createWorker } from 'tesseract.js';
import { getToolBySlug } from '../data/tools';
import { GeminiConfig, generateWithGemini } from '../lib/geminiClient';
import {
  NodeHealthStatus,
  getCachedNodeHealth,
  getNodeEndpoints,
  wakeNodeOnDemand,
} from '../lib/nodeEndpoints';
import {
  DeckImgFileItem,
  DeckImgFormat,
  DeckImgOperation,
  DeckImgResultItem,
  CropPreset,
  applyScanFilterToImage,
  inspectImageFile,
  processDeckImgBatch,
} from '../lib/deckImgEngine';
import {
  PdfThumbnail,
  downloadBytes,
  extractPdfTextPages,
  formatBytes,
  parsePageRange,
  renderPdfPageToCanvas,
  renderPdfThumbnails,
} from '../lib/pdfJsHelper';
import {
  AnnotationOverlay,
  CustomNewFormField,
  DetectedFormField,
  OrganizePlanItem,
  addPageNumbers,
  addWatermark,
  applyAnnotations,
  buildTranslatedPdf,
  cropPdf,
  extractPages,
  fillAndBuildPdfForm,
  imagesToPdf,
  inspectAcroFormFields,
  mergePdfs,
  organizePdf,
  pdfToJpg,
  removePages,
  rotatePdf,
  signPdfDeckSign,
  splitPdf,
} from '../lib/pdfLocalEngine';
import { CompareStageView } from '../components/tools/CompareStageView';
import { InteractiveStageCanvas, NormRect } from '../components/tools/InteractiveStageCanvas';
import { ScanCaptureView, ScanPageQueueItem } from '../components/tools/ScanCaptureView';
import { SignaturePadPanel } from '../components/tools/SignaturePadPanel';

interface WorkbenchPageProps {
  geminiConfig: GeminiConfig;
  onOpenAiModal: () => void;
}

interface ExecutionResult {
  label: string;
  filename: string;
  mimeType: string;
  bytes?: Uint8Array;
  textOutput?: string;
  stats?: string;
}

export const WorkbenchPage: React.FC<WorkbenchPageProps> = ({
  geminiConfig,
  onOpenAiModal,
}) => {
  const { slug = 'merge-pdf' } = useParams<{ slug: string }>();
  const tool = getToolBySlug(slug);

  // Common input & preview state
  const [files, setFiles] = useState<File[]>([]);
  const [primaryPdfBytes, setPrimaryPdfBytes] = useState<Uint8Array | null>(null);
  const [secondaryPdfBytes, setSecondaryPdfBytes] = useState<Uint8Array | null>(null);
  const [totalPages, setTotalPages] = useState<number>(0);
  const [thumbnails, setThumbnails] = useState<PdfThumbnail[]>([]);
  const [activePage, setActivePage] = useState<number>(1);
  const [dragOver, setDragOver] = useState<boolean>(false);

  // Node status pill state
  const [nodeHealth, setNodeHealth] = useState<NodeHealthStatus>({ state: 'standby' });

  // Execution state
  const [executing, setExecuting] = useState<boolean>(false);
  const [progressNote, setProgressNote] = useState<string>('');
  const [progressPct, setProgressPct] = useState<number | null>(null);
  const [elapsedSec, setElapsedSec] = useState<number>(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [result, setResult] = useState<ExecutionResult | null>(null);
  const [copiedText, setCopiedText] = useState<boolean>(false);
  const [copiedFallback, setCopiedFallback] = useState<boolean>(false);
  const ocrWorkerRef = useRef<Awaited<ReturnType<typeof createWorker>> | null>(null);
  const ocrAbortRef = useRef<AbortController | null>(null);
  const ocrCancelledRef = useRef<boolean>(false);
  const ocrCancelRejectRef = useRef<((err: Error) => void) | null>(null);

  // Organize / Split / Remove / Extract / Rotate states
  const [pagesSpec, setPagesSpec] = useState<string>('1');
  const [splitMode, setSplitMode] = useState<'ranges' | 'everyN' | 'all'>('ranges');
  const [splitEveryN, setSplitEveryN] = useState<number>(2);
  const [organizePlan, setOrganizePlan] = useState<OrganizePlanItem[]>([]);
  const [selectedPages, setSelectedPages] = useState<number[]>([]);
  const [rotationsMap, setRotationsMap] = useState<Record<number, number>>({});
  const [globalRotation, setGlobalRotation] = useState<number>(90);

  // Images to PDF / Scan / PDF to JPG
  const [imgPageSize, setImgPageSize] = useState<'A4' | 'Letter' | 'Fit'>('A4');
  const [imgOrientation, setImgOrientation] = useState<'portrait' | 'landscape'>('portrait');
  const [imgMargin, setImgMargin] = useState<'none' | 'small' | 'normal'>('small');
  const [scanQueue, setScanQueue] = useState<ScanPageQueueItem[]>([]);
  const [scanFilter, setScanFilter] = useState<'bw' | 'contrast' | 'original'>('contrast');
  const [jpgDpi, setJpgDpi] = useState<150 | 220 | 300>(220);

  // Page Numbers & Watermark
  const [numPosition, setNumPosition] = useState<
    'top-left' | 'top-center' | 'top-right' | 'bottom-left' | 'bottom-center' | 'bottom-right'
  >('bottom-right');
  const [numStart, setNumStart] = useState<number>(1);
  const [numFormat, setNumFormat] = useState<'simple' | 'of' | 'page'>('of');
  const [numFontSize, setNumFontSize] = useState<number>(11);
  const [numMargin, setNumMargin] = useState<number>(24);

  const [wmKind, setWmKind] = useState<'text' | 'image'>('text');
  const [wmText, setWmText] = useState<string>('CONFIDENTIAL');
  const [wmOpacity, setWmOpacity] = useState<number>(0.25);
  const [wmAngle, setWmAngle] = useState<number>(-45);
  const [wmLayout, setWmLayout] = useState<'center' | 'tile'>('center');
  const [wmFontSize, setWmFontSize] = useState<number>(42);
  const [wmLogo, setWmLogo] = useState<{ bytes: Uint8Array; mime: string; name: string } | null>(
    null
  );

  // Crop / Annotate / Forms / Sign / Redact
  const [cropBox, setCropBox] = useState<{ x: number; y: number; w: number; h: number }>({
    x: 0.08,
    y: 0.08,
    w: 0.84,
    h: 0.84,
  });
  const [cropScope, setCropScope] = useState<'current' | 'all'>('all');

  const [annotTool, setAnnotTool] = useState<AnnotationOverlay['type']>('highlight');
  const [annotColor, setAnnotColor] = useState<string>('#F59E0B');
  const [annotText, setAnnotText] = useState<string>('APPROVED');
  const [annotImage, setAnnotImage] = useState<{ bytes: Uint8Array; mime: string } | null>(null);
  const [annotations, setAnnotations] = useState<AnnotationOverlay[]>([]);

  const [formTab, setFormTab] = useState<'fill' | 'create'>('fill');
  const [detectedFields, setDetectedFields] = useState<DetectedFormField[]>([]);
  const [formValues, setFormValues] = useState<Record<string, string | boolean>>({});
  const [flattenForm, setFlattenForm] = useState<boolean>(false);
  const [customFormFields, setCustomFormFields] = useState<CustomNewFormField[]>([]);
  const [newFormKind, setNewFormKind] = useState<'text' | 'checkbox'>('text');
  const [newFormName, setNewFormName] = useState<string>('SignatureField');

  const [signerName, setSignerName] = useState<string>('Parth Aishpunani');
  const [sigPngBytes, setSigPngBytes] = useState<Uint8Array | null>(null);
  const [sigPreviewUrl, setSigPreviewUrl] = useState<string | null>(null);
  const [sigNormBox, setSigNormBox] = useState<{ x: number; y: number; w: number; h: number }>({
    x: 0.62,
    y: 0.78,
    w: 0.26,
    h: 0.08,
  });
  const [appendCert, setAppendCert] = useState<boolean>(true);

  const [redactKeywords, setRedactKeywords] = useState<string>('');
  const [redactEmails, setRedactEmails] = useState<boolean>(true);
  const [redactPhones, setRedactPhones] = useState<boolean>(true);
  const [redactBoxes, setRedactBoxes] = useState<NormRect[]>([]);

  // DeckIMG state
  const [deckImgItems, setDeckImgItems] = useState<DeckImgFileItem[]>([]);
  const [deckImgResults, setDeckImgResults] = useState<DeckImgResultItem[]>([]);
  const [imgOp, setImgOp] = useState<DeckImgOperation>('compress');
  const [imgQuality, setImgQuality] = useState<number>(0.78);
  const [imgOutFormat, setImgOutFormat] = useState<DeckImgFormat>('image/jpeg');
  const [imgResizeMode, setImgResizeMode] = useState<'dimensions' | 'percent'>('percent');
  const [imgWidth, setImgWidth] = useState<number>(1280);
  const [imgHeight, setImgHeight] = useState<number>(720);
  const [imgLockAspect, setImgLockAspect] = useState<boolean>(true);
  const [imgPercent, setImgPercent] = useState<number>(75);
  const [imgCropPreset, setImgCropPreset] = useState<CropPreset>('1:1');

  // Node 1/2/3 parameters
  const [decktextPages, setDecktextPages] = useState<string>('all');
  const [decktextWmMode, setDecktextWmMode] = useState<'off' | 'balanced' | 'aggressive'>('balanced');
  const [decktextCustomWm, setDecktextCustomWm] = useState<string>('');
  const [compressLevel, setCompressLevel] = useState<'low' | 'medium' | 'high'>('medium');
  const [pdfPassword, setPdfPassword] = useState<string>('');
  const [pdfOwnerPassword, setPdfOwnerPassword] = useState<string>('');
  const [htmlUrl, setHtmlUrl] = useState<string>('https://example.com');
  const [ocrEngine, setOcrEngine] = useState<'browser' | 'cloud'>('browser');
  const [ocrLang, setOcrLang] = useState<'eng' | 'eng+hin'>('eng');

  // AI Tool parameters
  const [aiSummaryMode, setAiSummaryMode] = useState<
    'Executive Bullets' | 'Key Takeaways + Action Items' | 'Study Notes / Q&A'
  >('Executive Bullets');
  const [smartSplitRanges, setSmartSplitRanges] = useState<string>('');
  const [smartSplitNotes, setSmartSplitNotes] = useState<string>('');
  const [translateLang, setTranslateLang] = useState<string>('Hindi');
  const [translateMode, setTranslateMode] = useState<'local' | 'layout'>('local');

  // Track live elapsed seconds while any tool executes
  useEffect(() => {
    if (!executing) {
      setElapsedSec(0);
      return;
    }
    const started = Date.now();
    const timer = window.setInterval(() => {
      setElapsedSec(Math.floor((Date.now() - started) / 1000));
    }, 500);
    return () => window.clearInterval(timer);
  }, [executing]);

  const cancelActiveOcr = useCallback(() => {
    ocrCancelledRef.current = true;
    ocrAbortRef.current?.abort();
    ocrAbortRef.current = null;
    if (ocrWorkerRef.current) {
      void ocrWorkerRef.current.terminate();
      ocrWorkerRef.current = null;
    }
    ocrCancelRejectRef.current?.(new Error('OCR cancelled. Switch to Cloud OCRmyPDF (Node 03) for faster scans.'));
    ocrCancelRejectRef.current = null;
  }, []);

  // Reset tool workspace cleanly on slug change + wake target Render node on open
  useEffect(() => {
    cancelActiveOcr();
    setFiles([]);
    setPrimaryPdfBytes(null);
    setSecondaryPdfBytes(null);
    setTotalPages(0);
    setThumbnails([]);
    setActivePage(1);
    setResult(null);
    setErrorMsg(null);
    setProgressNote('');
    setProgressPct(null);
    setOrganizePlan([]);
    setSelectedPages([]);
    setRotationsMap({});
    setAnnotations([]);
    setRedactBoxes([]);
    setCustomFormFields([]);
    setDetectedFields([]);
    setFormValues({});
    setDeckImgItems([]);
    setDeckImgResults([]);
    setScanQueue([]);
    setSmartSplitRanges('');
    setSmartSplitNotes('');

    if (tool && (tool.node === 'core' || tool.node === 'office' || tool.node === 'ocr')) {
      setNodeHealth(getCachedNodeHealth(tool.node));
      void wakeNodeOnDemand(tool.node, setNodeHealth);
    }
    return () => {
      cancelActiveOcr();
    };
  }, [slug, tool, cancelActiveOcr]);

  const ingestFiles = useCallback(
    async (incoming: File[]) => {
      if (!incoming.length || !tool) return;
      setErrorMsg(null);
      setResult(null);

      const nextFiles = tool.multiple ? [...files, ...incoming] : [incoming[0]];
      setFiles(nextFiles);

      // Handle DeckIMG
      if (slug === 'deckimg') {
        const inspected = await Promise.all(nextFiles.map((f) => inspectImageFile(f)));
        setDeckImgItems(inspected);
        setDeckImgResults([]);
        return;
      }

      // Handle Scan to PDF photo ingestion
      if (slug === 'scan-to-pdf') {
        const added: ScanPageQueueItem[] = [];
        for (const f of incoming) {
          const res = await applyScanFilterToImage(f, scanFilter);
          added.push({
            id: `scan-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
            name: f.name,
            bytes: res.bytes,
            previewUrl: res.previewUrl,
          });
        }
        setScanQueue((prev) => [...prev, ...added]);
        return;
      }

      // Handle Compare PDF
      if (slug === 'compare-pdf') {
        if (nextFiles[0]) {
          setPrimaryPdfBytes(new Uint8Array(await nextFiles[0].arrayBuffer()));
        }
        if (nextFiles[1]) {
          setSecondaryPdfBytes(new Uint8Array(await nextFiles[1].arrayBuffer()));
        }
        return;
      }

      // Generic PDF thumbnail ingestion for PDF tools
      const primary = nextFiles[0];
      const isPdf =
        primary.type === 'application/pdf' || primary.name.toLowerCase().endsWith('.pdf');
      if (isPdf) {
        try {
          const buf = new Uint8Array(await primary.arrayBuffer());
          setPrimaryPdfBytes(buf);
          const rendered = await renderPdfThumbnails(buf, 40, 200);
          setTotalPages(rendered.totalPages);
          setThumbnails(rendered.thumbnails);
          setActivePage(1);
          setOrganizePlan(
            Array.from({ length: rendered.totalPages }, (_, idx) => ({
              id: `org-${idx + 1}-${Date.now()}`,
              sourcePageNumber: idx + 1,
              rotationDelta: 0,
            }))
          );
          if (slug === 'pdf-forms') {
            const fields = await inspectAcroFormFields(buf);
            setDetectedFields(fields);
            const initVals: Record<string, string | boolean> = {};
            fields.forEach((f) => {
              initVals[f.name] = f.value;
            });
            setFormValues(initVals);
          }
        } catch (err) {
          setErrorMsg(
            err instanceof Error ? err.message : 'Unable to parse PDF thumbnails locally.'
          );
        }
      }
    },
    [files, scanFilter, slug, tool]
  );

  const nodePill = useMemo(() => {
    if (!tool) return null;
    if (tool.node === 'local') {
      return {
        cls: 'is-nominal',
        dotCls: 'status-dot--nominal',
        text: 'LOCAL // ZERO UPLOAD',
      };
    }
    if (tool.node === 'gemini') {
      const ok = Boolean(geminiConfig.apiKey && geminiConfig.verified);
      return {
        cls: ok ? 'is-nominal' : 'is-waking',
        dotCls: ok ? 'status-dot--nominal' : 'status-dot--waking',
        text: ok ? `BYOK // ${geminiConfig.model}` : 'BYOK // KEY NEEDED (OR USE FALLBACK)',
      };
    }
    if (nodeHealth.state === 'nominal') {
      return {
        cls: 'is-nominal',
        dotCls: 'status-dot--nominal',
        text: `NODE NOMINAL${nodeHealth.ramMb ? ` (${nodeHealth.ramMb} MB)` : ''}`,
      };
    }
    if (nodeHealth.state === 'waking') {
      return {
        cls: 'is-waking',
        dotCls: 'status-dot--waking',
        text: 'IGNITING CONTAINER (~30s)...',
      };
    }
    if (nodeHealth.state === 'error') {
      return {
        cls: 'is-alert',
        dotCls: 'status-dot--alert',
        text: `NODE STANDBY (${nodeHealth.detail || 'OFFLINE'})`,
      };
    }
    return {
      cls: 'is-waking',
      dotCls: 'status-dot--waking',
      text: 'NODE STANDBY',
    };
  }, [geminiConfig, nodeHealth, tool]);

  const handleCopyFallbackLlmText = async () => {
    if (!primaryPdfBytes) {
      setErrorMsg('Upload a PDF first to extract LLM-ready text.');
      return;
    }
    try {
      const pages = await extractPdfTextPages(primaryPdfBytes);
      const formatted = pages
        .map((p) => `## PAGE ${p.pageNumber}\n${p.text}`)
        .join('\n\n');
      await navigator.clipboard.writeText(formatted);
      setCopiedFallback(true);
      window.setTimeout(() => setCopiedFallback(false), 2000);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Local text extraction failed.');
    }
  };

  const handleExecute = async () => {
    if (!tool) return;
    setErrorMsg(null);
    setResult(null);
    setExecuting(true);
    setProgressNote('PROCESSING...');
    setProgressPct(null);

    try {
      const eps = getNodeEndpoints();

      // ─── TIER 0: LOCAL CLIENT-SIDE TOOLS ─────────────────────────────────
      if (slug === 'merge-pdf') {
        const bufs = await Promise.all(files.map(async (f) => new Uint8Array(await f.arrayBuffer())));
        const out = await mergePdfs(bufs);
        setResult({
          label: `MERGED ${files.length} PDF(S)`,
          filename: 'decktext-merged.pdf',
          mimeType: 'application/pdf',
          bytes: out,
          stats: `Output size: ${formatBytes(out.byteLength)}`,
        });
      } else if (slug === 'split-pdf') {
        if (!primaryPdfBytes) throw new Error('Upload a PDF first.');
        const res = await splitPdf(primaryPdfBytes, splitMode, pagesSpec, splitEveryN);
        setResult({
          label: `SPLIT INTO ${res.partCount} PART(S)`,
          filename: res.filename,
          mimeType: res.isZip ? 'application/zip' : 'application/pdf',
          bytes: res.bytes,
          stats: `${res.partCount} document(s) · ${formatBytes(res.bytes.byteLength)}`,
        });
      } else if (slug === 'organize-pdf') {
        if (!primaryPdfBytes) throw new Error('Upload a PDF first.');
        const out = await organizePdf(primaryPdfBytes, organizePlan);
        setResult({
          label: `ORGANIZED ${organizePlan.length} PAGE(S)`,
          filename: 'decktext-organized.pdf',
          mimeType: 'application/pdf',
          bytes: out,
          stats: `Output size: ${formatBytes(out.byteLength)}`,
        });
      } else if (slug === 'remove-pages') {
        if (!primaryPdfBytes) throw new Error('Upload a PDF first.');
        const targetPages =
          selectedPages.length > 0 ? selectedPages : parsePageRange(pagesSpec, totalPages);
        const out = await removePages(primaryPdfBytes, targetPages);
        setResult({
          label: `REMOVED ${targetPages.length} PAGE(S)`,
          filename: 'decktext-trimmed.pdf',
          mimeType: 'application/pdf',
          bytes: out,
          stats: `Remaining: ${Math.max(0, totalPages - targetPages.length)} pages · ${formatBytes(out.byteLength)}`,
        });
      } else if (slug === 'extract-pages') {
        if (!primaryPdfBytes) throw new Error('Upload a PDF first.');
        const targetPages =
          selectedPages.length > 0 ? selectedPages : parsePageRange(pagesSpec, totalPages);
        const out = await extractPages(primaryPdfBytes, targetPages);
        setResult({
          label: `EXTRACTED ${targetPages.length} PAGE(S)`,
          filename: 'decktext-extracted.pdf',
          mimeType: 'application/pdf',
          bytes: out,
          stats: `Size: ${formatBytes(out.byteLength)}`,
        });
      } else if (slug === 'images-to-pdf') {
        const items = await Promise.all(
          files.map(async (f) => ({
            bytes: new Uint8Array(await f.arrayBuffer()),
            mime: f.type || 'image/png',
          }))
        );
        const out = await imagesToPdf(items, {
          pageSize: imgPageSize,
          orientation: imgOrientation,
          margin: imgMargin,
        });
        setResult({
          label: `ASSEMBLED ${items.length} IMAGE(S) INTO PDF`,
          filename: 'decktext-images.pdf',
          mimeType: 'application/pdf',
          bytes: out,
          stats: `${items.length} page(s) · ${formatBytes(out.byteLength)}`,
        });
      } else if (slug === 'scan-to-pdf') {
        const items = scanQueue.map((q) => ({ bytes: q.bytes, mime: 'image/jpeg' }));
        const out = await imagesToPdf(items, {
          pageSize: 'A4',
          orientation: 'portrait',
          margin: 'small',
        });
        setResult({
          label: `BUILT ${items.length}-PAGE SCAN PDF`,
          filename: 'decktext-scan.pdf',
          mimeType: 'application/pdf',
          bytes: out,
          stats: `${items.length} page(s) · ${formatBytes(out.byteLength)}`,
        });
      } else if (slug === 'pdf-to-jpg') {
        if (!primaryPdfBytes) throw new Error('Upload a PDF first.');
        const out = await pdfToJpg(primaryPdfBytes, pagesSpec || 'all', jpgDpi);
        setResult({
          label: `RENDERED ${out.count} JPG IMAGE(S) @ ${jpgDpi} DPI`,
          filename: out.filename,
          mimeType: out.isZip ? 'application/zip' : 'image/jpeg',
          bytes: out.bytes,
          stats: `${out.count} file(s) · ${formatBytes(out.bytes.byteLength)}`,
        });
      } else if (slug === 'rotate-pdf') {
        if (!primaryPdfBytes) throw new Error('Upload a PDF first.');
        const hasPerPage = Object.values(rotationsMap).some((v) => v !== 0);
        const out = await rotatePdf(primaryPdfBytes, rotationsMap, hasPerPage ? 0 : globalRotation);
        setResult({
          label: 'PDF ROTATED',
          filename: 'decktext-rotated.pdf',
          mimeType: 'application/pdf',
          bytes: out,
          stats: `Output size: ${formatBytes(out.byteLength)}`,
        });
      } else if (slug === 'page-numbers') {
        if (!primaryPdfBytes) throw new Error('Upload a PDF first.');
        const out = await addPageNumbers(primaryPdfBytes, {
          position: numPosition,
          startNumber: numStart,
          format: numFormat,
          fontSize: numFontSize,
          margin: numMargin,
        });
        setResult({
          label: 'PAGE NUMBERS APPLIED',
          filename: 'decktext-numbered.pdf',
          mimeType: 'application/pdf',
          bytes: out,
          stats: `${totalPages} pages stamped · ${formatBytes(out.byteLength)}`,
        });
      } else if (slug === 'watermark-pdf') {
        if (!primaryPdfBytes) throw new Error('Upload a PDF first.');
        const out = await addWatermark(primaryPdfBytes, {
          kind: wmKind,
          text: wmText,
          imageBytes: wmLogo?.bytes,
          imageMime: wmLogo?.mime,
          opacity: wmOpacity,
          rotation: wmAngle,
          layout: wmLayout,
          fontSize: wmFontSize,
        });
        setResult({
          label: 'WATERMARK EMBEDDED',
          filename: 'decktext-watermarked.pdf',
          mimeType: 'application/pdf',
          bytes: out,
          stats: `${totalPages} page(s) · ${formatBytes(out.byteLength)}`,
        });
      } else if (slug === 'crop-pdf') {
        if (!primaryPdfBytes) throw new Error('Upload a PDF first.');
        const out = await cropPdf(primaryPdfBytes, cropBox, cropScope, activePage);
        setResult({
          label: `CROPPED (${cropScope.toUpperCase()})`,
          filename: 'decktext-cropped.pdf',
          mimeType: 'application/pdf',
          bytes: out,
          stats: `Output size: ${formatBytes(out.byteLength)}`,
        });
      } else if (slug === 'edit-pdf') {
        if (!primaryPdfBytes) throw new Error('Upload a PDF first.');
        const out = await applyAnnotations(primaryPdfBytes, annotations);
        setResult({
          label: `BAKED ${annotations.length} ANNOTATION(S)`,
          filename: 'decktext-annotated.pdf',
          mimeType: 'application/pdf',
          bytes: out,
          stats: `Output size: ${formatBytes(out.byteLength)}`,
        });
      } else if (slug === 'pdf-forms') {
        const out = await fillAndBuildPdfForm(
          primaryPdfBytes,
          formValues,
          flattenForm,
          customFormFields
        );
        setResult({
          label: flattenForm ? 'FORM FILLED & FLATTENED' : 'PDF FORM UPDATED',
          filename: 'decktext-form.pdf',
          mimeType: 'application/pdf',
          bytes: out,
          stats: `Fields built: ${customFormFields.length} · Existing: ${detectedFields.length}`,
        });
      } else if (slug === 'sign-pdf') {
        if (!primaryPdfBytes) throw new Error('Upload a PDF first.');
        if (!sigPngBytes) throw new Error('Draw, type, or upload a signature first.');
        const signed = await signPdfDeckSign(primaryPdfBytes, {
          sigPngBytes,
          pageNumber: activePage,
          normBox: sigNormBox,
          appendCertificate: appendCert,
          signerName,
        });
        setResult({
          label: 'ELECTRONICALLY SIGNED',
          filename: 'decktext-signed.pdf',
          mimeType: 'application/pdf',
          bytes: signed.pdfBytes,
          stats: `SHA-256: ${signed.sha256.slice(0, 18)}...`,
        });
      } else if (slug === 'deckimg') {
        if (!deckImgItems.length) throw new Error('Upload at least one JPG, PNG, or WebP image.');
        const batch = await processDeckImgBatch(deckImgItems, {
          operation: imgOp,
          quality: imgQuality,
          format: imgOutFormat,
          resizeMode: imgResizeMode,
          targetWidth: imgWidth,
          targetHeight: imgHeight,
          lockAspect: imgLockAspect,
          scalePercent: imgPercent,
          cropPreset: imgCropPreset,
          customCropNorm: { x: 0.1, y: 0.1, w: 0.8, h: 0.8 },
        });
        setDeckImgResults(batch.results);
        const origSum = batch.results.reduce((a, r) => a + r.originalBytes, 0);
        const nextSum = batch.results.reduce((a, r) => a + r.processedBytes, 0);
        if (batch.results.length === 1) {
          const single = batch.results[0];
          setResult({
            label: `PROCESSED ${single.outputName}`,
            filename: single.outputName,
            mimeType: single.mime,
            bytes: single.bytes,
            stats: `${formatBytes(origSum)} -> ${formatBytes(nextSum)}`,
          });
        } else if (batch.zipBytes) {
          setResult({
            label: `PROCESSED ${batch.results.length} IMAGES`,
            filename: 'deckimg-batch.zip',
            mimeType: 'application/zip',
            bytes: batch.zipBytes,
            stats: `${formatBytes(origSum)} -> ${formatBytes(nextSum)}`,
          });
        }
      }

      // ─── OCR PDF (HYBRID BROWSER TESSERACT.JS OR NODE 03 OCRMYPDF) ──────
      else if (slug === 'ocr-pdf') {
        if (!primaryPdfBytes) throw new Error('Upload a scanned PDF first.');
        ocrCancelledRef.current = false;

        if (ocrEngine === 'browser') {
          if (totalPages > 5) {
            throw new Error(
              'Quick Browser OCR is capped at 5 pages. Switch to Cloud OCRmyPDF (Node 03) for up to 20 pages.'
            );
          }

          let activePageIdx = 0;
          let rejectWorkerFailure: ((err: Error) => void) | null = null;
          const workerFailurePromise = new Promise<never>((_, reject) => {
            rejectWorkerFailure = reject;
          });
          const cancelPromise = new Promise<never>((_, reject) => {
            ocrCancelRejectRef.current = reject;
          });
          // Avoid unhandled rejection if no failure/cancel occurs
          workerFailurePromise.catch(() => {});
          cancelPromise.catch(() => {});

          const formatOcrStatus = (status: string): string => {
            if (/loading tesseract core/i.test(status)) return 'LOADING WASM CORE';
            if (/loading language traineddata/i.test(status)) return 'LOADING ENG MODEL';
            if (/initializing api/i.test(status)) return 'INITIALIZING OCR ENGINE';
            if (/recognizing text/i.test(status)) {
              return `OCR SCANNING PAGE ${Math.max(1, activePageIdx)}/${totalPages}`;
            }
            return activePageIdx > 0
              ? `OCR SCANNING PAGE ${activePageIdx}/${totalPages}`
              : 'BOOTING OCR ENGINE';
          };

          setProgressNote('BOOTING OCR ENGINE...');
          setProgressPct(2);

          const workerPromise = createWorker('eng', undefined, {
            logger: (msg) => {
              if (ocrCancelledRef.current) return;
              const pct = Math.max(0, Math.min(100, Math.round((msg.progress || 0) * 100)));
              const label = formatOcrStatus(msg.status || '');
              setProgressNote(`${label}... ${pct}%`);
              if (activePageIdx > 0 && /recognizing text/i.test(msg.status || '')) {
                const overall = Math.round((((activePageIdx - 1) + (msg.progress || 0)) / Math.max(totalPages, 1)) * 100);
                setProgressPct(Math.max(5, Math.min(99, overall)));
              } else {
                setProgressPct(Math.max(2, Math.min(25, Math.round(pct * 0.25))));
              }
            },
            errorHandler: (err) => {
              const message = err instanceof Error ? err.message : String(err || 'Tesseract worker failed.');
              rejectWorkerFailure?.(
                new Error(`Browser OCR worker error: ${message}. Try Cloud OCRmyPDF (Node 03).`)
              );
            },
          }).then((w) => {
            if (ocrCancelledRef.current) {
              void w.terminate();
              throw new Error('OCR cancelled.');
            }
            return w;
          });

          const worker = await Promise.race([
            withTimeout(
              workerPromise,
              60000,
              'Browser OCR engine took too long to boot (60s). Check network/adblockers for cdn.jsdelivr.net or switch to Cloud OCRmyPDF (Node 03).'
            ),
            workerFailurePromise,
            cancelPromise,
          ]);
          ocrWorkerRef.current = worker;

          const ocrPdfBuffers: Uint8Array[] = [];
          const texts: string[] = [];
          try {
            for (let p = 1; p <= totalPages; p++) {
              if (ocrCancelledRef.current) {
                throw new Error('OCR cancelled.');
              }
              activePageIdx = p;
              setProgressNote(`RENDERING PAGE ${p}/${totalPages}...`);
              const { canvas } = await renderPdfPageToCanvas(primaryPdfBytes, p, 1200);
              const pngBlob = await canvasToPngBlob(canvas);

              setProgressNote(`OCR SCANNING PAGE ${p}/${totalPages}...`);
              const recognizePromise = worker.recognize(
                pngBlob,
                { pdfTitle: 'DeckText Browser OCR' },
                { text: true, pdf: true }
              );
              const res = await Promise.race([
                withTimeout(
                  recognizePromise,
                  90000,
                  `Browser OCR timed out on page ${p} (90s). Switch to Cloud OCRmyPDF (Node 03) for faster processing.`
                ),
                workerFailurePromise,
                cancelPromise,
              ]);
              texts.push(`--- PAGE ${p} ---\n${res.data.text.trim()}`);
              if (res.data.pdf && res.data.pdf.length > 0) {
                ocrPdfBuffers.push(new Uint8Array(res.data.pdf));
              }
            }
          } finally {
            ocrCancelRejectRef.current = null;
            ocrWorkerRef.current = null;
            await worker.terminate();
          }
          setProgressPct(100);
          const finalPdf = ocrPdfBuffers.length ? await mergePdfs(ocrPdfBuffers) : primaryPdfBytes;
          setResult({
            label: `LOCAL OCR COMPLETE (${totalPages} PAGE(S))`,
            filename: 'decktext-ocr-searchable.pdf',
            mimeType: 'application/pdf',
            bytes: finalPdf,
            textOutput: texts.join('\n\n'),
            stats: `Engine: Tesseract.js WASM · ${formatBytes(finalPdf.byteLength)}`,
          });
        } else {
          const controller = new AbortController();
          ocrAbortRef.current = controller;
          setProgressNote('RUNNING CLOUD OCRMYPDF (NODE 03)...');
          const fd = new FormData();
          fd.append('file', files[0]);
          fd.append('language', ocrLang);
          try {
            const res = await fetch(`${eps.ocr}/api/pdf/ocr`, {
              method: 'POST',
              body: fd,
              signal: controller.signal,
            });
            if (!res.ok) throw new Error(await extractError(res));
            const outBytes = new Uint8Array(await res.arrayBuffer());
            setResult({
              label: 'CLOUD OCRMYPDF COMPLETE',
              filename: 'decktext-ocr.pdf',
              mimeType: 'application/pdf',
              bytes: outBytes,
              stats: `Engine: OCRmyPDF Node 03 · ${formatBytes(outBytes.byteLength)}`,
            });
          } catch (err) {
            if (err instanceof DOMException && err.name === 'AbortError') {
              throw new Error('Cloud OCR cancelled.');
            }
            throw err;
          } finally {
            ocrAbortRef.current = null;
          }
        }
      }

      // ─── PHASE 2: BYOK GEMINI AI TOOLS ───────────────────────────────────
      else if (slug === 'ai-summarizer') {
        if (!primaryPdfBytes) throw new Error('Upload a PDF first.');
        const pages = await extractPdfTextPages(primaryPdfBytes);
        const fullText = pages.map((p) => `[Page ${p.pageNumber}]\n${p.text}`).join('\n\n');
        const chunks: string[] = [];
        for (let i = 0; i < fullText.length; i += 24000) {
          chunks.push(fullText.slice(i, i + 24000));
        }

        const outputs: string[] = [];
        for (let i = 0; i < Math.min(chunks.length, 3); i++) {
          setProgressNote(`GEMINI SUMMARIZING CHUNK ${i + 1}/${Math.min(chunks.length, 3)}...`);
          const prompt = `Summarize this document section using strict format "${aiSummaryMode}". Use crisp GitHub-flavored Markdown headers and bullet points. Do not invent facts.\n\nDOCUMENT TEXT:\n${chunks[i]}`;
          outputs.push(await generateWithGemini(geminiConfig.apiKey, geminiConfig.model, prompt, 2048));
        }
        const combined = outputs.join('\n\n---\n\n');
        const mdBytes = new TextEncoder().encode(combined);
        setResult({
          label: `SUMMARY GENERATED (${aiSummaryMode.toUpperCase()})`,
          filename: 'decktext-summary.md',
          mimeType: 'text/markdown',
          bytes: mdBytes,
          textOutput: combined,
          stats: `${pages.length} page(s) analyzed · Model: ${geminiConfig.model}`,
        });
      } else if (slug === 'ai-smart-split') {
        if (!primaryPdfBytes) throw new Error('Upload a PDF first.');
        if (smartSplitRanges.trim()) {
          const splitRes = await splitPdf(primaryPdfBytes, 'ranges', smartSplitRanges);
          setResult({
            label: `SMART SPLIT EXECUTED (${splitRes.partCount} SECTIONS)`,
            filename: splitRes.filename,
            mimeType: splitRes.isZip ? 'application/zip' : 'application/pdf',
            bytes: splitRes.bytes,
            textOutput: smartSplitNotes || `Ranges applied: ${smartSplitRanges}`,
            stats: `${splitRes.partCount} section files · ${formatBytes(splitRes.bytes.byteLength)}`,
          });
        } else {
          const pages = await extractPdfTextPages(primaryPdfBytes);
          const catalog = pages
            .map((p) => `PAGE ${p.pageNumber}: ${p.text.slice(0, 260).replace(/\s+/g, ' ')}`)
            .join('\n');
          setProgressNote('GEMINI DETECTING CHAPTER BOUNDARIES...');
          const prompt = `Analyze these PDF page previews (${pages.length} total pages) and identify logical chapter/section split page ranges.\nReturn strictly TWO lines at the end starting with:\nRANGES: <comma separated ranges like 1-3, 4-6>\nNOTES: <brief 1-line summary of each section>\n\nPAGES:\n${catalog}`;
          const aiReply = await generateWithGemini(
            geminiConfig.apiKey,
            geminiConfig.model,
            prompt,
            600
          );
          const match = aiReply.match(/RANGES:\s*([^\n]+)/i);
          const detected = match ? match[1].trim() : `1-${pages.length}`;
          setSmartSplitRanges(detected);
          setSmartSplitNotes(aiReply);
          const splitRes = await splitPdf(primaryPdfBytes, 'ranges', detected);
          setResult({
            label: `AI DETECTED ${splitRes.partCount} CHAPTER(S)`,
            filename: splitRes.filename,
            mimeType: splitRes.isZip ? 'application/zip' : 'application/pdf',
            bytes: splitRes.bytes,
            textOutput: `Detected Ranges: ${detected}\n\n${aiReply}\n\n(Edit the range string on the right and re-run EXECUTE anytime.)`,
            stats: `Ranges: ${detected}`,
          });
        }
      } else if (slug === 'translate-pdf') {
        if (!primaryPdfBytes) throw new Error('Upload a PDF first.');
        if (translateMode === 'layout') {
          setProgressNote('EXTRACTING BLOCK GEOMETRY FROM NODE 01...');
          const fd = new FormData();
          fd.append('file', files[0]);
          const exRes = await fetch(`${eps.core}/api/translate/extract-blocks`, {
            method: 'POST',
            body: fd,
          });
          if (!exRes.ok) throw new Error(await extractError(exRes));
          const exJson = (await exRes.json()) as {
            blocks: Array<{ id: string; page: number; bbox: number[]; text: string; size: number }>;
          };
          const compact = exJson.blocks.slice(0, 60).map((b) => `${b.id}|||${b.text}`).join('\n');
          setProgressNote(`TRANSLATING ${exJson.blocks.slice(0, 60).length} LAYOUT BLOCKS VIA GEMINI...`);
          const trPrompt = `Translate every line after "|||" into ${translateLang}. Keep the exact "ID|||" prefix untouched on every line.\n\n${compact}`;
          const trText = await generateWithGemini(geminiConfig.apiKey, geminiConfig.model, trPrompt, 4096);
          const transMap = new Map<string, string>();
          trText.split(/\r?\n/).forEach((line) => {
            const sep = line.indexOf('|||');
            if (sep > 0) {
              transMap.set(line.slice(0, sep).trim(), line.slice(sep + 3).trim());
            }
          });
          const translatedBlocks = exJson.blocks.slice(0, 60).map((b) => ({
            ...b,
            text: transMap.get(b.id) || b.text,
          }));

          setProgressNote('RECONSTRUCTING PDF ON NODE 01...');
          const reconFd = new FormData();
          reconFd.append('file', files[0]);
          reconFd.append('blocks_json', JSON.stringify(translatedBlocks));
          const recRes = await fetch(`${eps.core}/api/translate/reconstruct`, {
            method: 'POST',
            body: reconFd,
          });
          if (!recRes.ok) throw new Error(await extractError(recRes));
          const pdfOut = new Uint8Array(await recRes.arrayBuffer());
          setResult({
            label: `LAYOUT-PRESERVING TRANSLATION -> ${translateLang.toUpperCase()}`,
            filename: `decktext-${translateLang.toLowerCase()}-layout.pdf`,
            mimeType: 'application/pdf',
            bytes: pdfOut,
            stats: `${translatedBlocks.length} blocks overlaid · ${formatBytes(pdfOut.byteLength)}`,
          });
        } else {
          const pages = await extractPdfTextPages(primaryPdfBytes);
          const trPages: string[] = [];
          for (const pg of pages.slice(0, 8)) {
            setProgressNote(`TRANSLATING PAGE ${pg.pageNumber}/${Math.min(pages.length, 8)} TO ${translateLang.toUpperCase()}...`);
            const pPrompt = `Translate the following PDF page cleanly into ${translateLang}. Preserve formatting and paragraphs only.\n\n${pg.text.slice(0, 12000)}`;
            trPages.push(
              await generateWithGemini(geminiConfig.apiKey, geminiConfig.model, pPrompt, 2048)
            );
          }
          const outPdf = await buildTranslatedPdf(`TRANSLATED (${translateLang.toUpperCase()})`, trPages);
          setResult({
            label: `TRANSLATED TO ${translateLang.toUpperCase()}`,
            filename: `decktext-${translateLang.toLowerCase()}.pdf`,
            mimeType: 'application/pdf',
            bytes: outPdf,
            textOutput: trPages.map((t, i) => `--- PAGE ${i + 1} ---\n${t}`).join('\n\n'),
            stats: `${trPages.length} page(s) · Zero key sent to server`,
          });
        }
      }

      // ─── PHASE 3: CLOUD RENDER MICROSERVICES (CORE / OFFICE) ──────────────
      else if (tool.endpointPath) {
        const base =
          tool.node === 'office' ? eps.office : tool.node === 'ocr' ? eps.ocr : eps.core;
        const fd = new FormData();

        if (slug === 'html-to-pdf') {
          if (files[0]) fd.append('file', files[0]);
          else fd.append('url', htmlUrl.trim());
          fd.append('page_size', imgPageSize === 'Fit' ? 'A4' : imgPageSize);
        } else {
          if (!files[0]) throw new Error('Upload an input file first.');
          fd.append('file', files[0]);
        }

        if (slug === 'decktext') {
          fd.append('pages', decktextPages || 'all');
          fd.append('watermark_mode', decktextWmMode);
          fd.append('custom_watermarks', decktextCustomWm);
          fd.append('output', 'json');
        } else if (slug === 'compress-pdf') {
          fd.append('level', compressLevel);
        } else if (slug === 'protect-pdf' || slug === 'unlock-pdf') {
          fd.append('password', pdfPassword);
          if (slug === 'protect-pdf' && pdfOwnerPassword) {
            fd.append('owner_password', pdfOwnerPassword);
          }
        } else if (slug === 'redact-pdf') {
          fd.append('redact_emails', String(redactEmails));
          fd.append('redact_phones', String(redactPhones));
          fd.append('keywords', redactKeywords);
          fd.append('boxes_json', JSON.stringify(redactBoxes));
        }

        setProgressNote(`TRANSMITTING TO ${tool.badge}...`);
        const res = await fetch(`${base}${tool.endpointPath}`, { method: 'POST', body: fd });
        if (!res.ok) throw new Error(await extractError(res));

        const contentType = res.headers.get('content-type') || '';
        if (contentType.includes('application/json')) {
          const data = (await res.json()) as {
            text?: string;
            markdown?: string;
            watermark_removed_count?: number;
            char_count?: number;
          };
          const bodyStr = data.text ?? data.markdown ?? JSON.stringify(data, null, 2);
          const textBytes = new TextEncoder().encode(bodyStr);
          setResult({
            label: `${tool.name} COMPLETE`,
            filename: slug === 'pdf-to-markdown' ? 'decktext-output.md' : 'decktext-extracted.txt',
            mimeType: 'text/plain',
            bytes: textBytes,
            textOutput: bodyStr,
            stats:
              data.watermark_removed_count != null
                ? `Watermarks stripped: ${data.watermark_removed_count} · ${bodyStr.length} chars`
                : `${bodyStr.length} chars extracted`,
          });
        } else {
          const blobBytes = new Uint8Array(await res.arrayBuffer());
          const extMap: Record<string, { ext: string; mime: string }> = {
            'pdf-to-word': {
              ext: 'docx',
              mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            },
            'pdf-to-excel': {
              ext: 'xlsx',
              mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            },
            'pdf-to-pptx': {
              ext: 'pptx',
              mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
            },
          };
          const meta = extMap[slug] || { ext: 'pdf', mime: 'application/pdf' };
          const origHdr = res.headers.get('X-Original-Bytes');
          const compHdr = res.headers.get('X-Compressed-Bytes');
          setResult({
            label: `${tool.name} COMPLETE`,
            filename: `decktext-${slug}.${meta.ext}`,
            mimeType: meta.mime,
            bytes: blobBytes,
            stats:
              origHdr && compHdr
                ? `${formatBytes(Number(origHdr))} -> ${formatBytes(Number(compHdr))}`
                : `Output: ${formatBytes(blobBytes.byteLength)}`,
          });
        }
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Operation failed.');
    } finally {
      setExecuting(false);
      setProgressNote('');
      setProgressPct(null);
      ocrCancelRejectRef.current = null;
    }
  };

  if (!tool) {
    return (
      <main className="os-container" style={{ paddingTop: 48 }}>
        <h1 className="font-display">TOOL NOT FOUND</h1>
        <Link to="/" className="btn-spacex btn-spacex--sm">
          RETURN TO COMMAND HUB
        </Link>
      </main>
    );
  }

  return (
    <main className="os-container" style={{ paddingTop: 24, paddingBottom: 64 }}>
      {/* Header Bar */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          marginBottom: 18,
        }}
      >
        <div>
          <Link to="/" className="font-mono" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
            ← COMMAND HUB // {tool.category}
          </Link>
          <h1 className="font-display" style={{ margin: '6px 0 0', fontSize: 34, fontWeight: 700 }}>
            {tool.name}
          </h1>
        </div>
        {nodePill && (
          <span className={`status-pill ${nodePill.cls}`} id="workbench-node-pill">
            <span className={`status-dot ${nodePill.dotCls}`} aria-hidden="true" />
            <span>{nodePill.text}</span>
          </span>
        )}
      </div>

      {/* UNIFIED 3-ZONE WORKBENCH */}
      <div className="workbench-grid">
        {/* ── ZONE 1 (LEFT PANEL): Input Dropzone & Thumbnail Strip ────────── */}
        <section className="workbench-zone">
          <div className="zone-heading">
            <span>01 // INPUT DECK</span>
            <span>{files.length} FILE(S)</span>
          </div>

          <label
            className={`os-dropzone ${dragOver ? 'is-dragover' : ''}`}
            id="workbench-dropzone"
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              void ingestFiles(Array.from(e.dataTransfer.files));
            }}
          >
            <input
              type="file"
              accept={tool.accept}
              multiple={Boolean(tool.multiple)}
              style={{ display: 'none' }}
              onChange={(e) => {
                if (e.target.files) {
                  void ingestFiles(Array.from(e.target.files));
                }
              }}
            />
            <UploadCloud size={22} style={{ margin: '0 auto 8px' }} />
            <div className="font-mono" style={{ fontSize: 11, fontWeight: 600 }}>
              {tool.multiple ? 'DROP MULTIPLE FILES OR BROWSE' : 'DROP FILE OR BROWSE'}
            </div>
            <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 4 }}>
              Accepts {tool.accept.split(',')[0]}
            </div>
          </label>

          {files.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {files.map((f, idx) => (
                <div
                  key={`${f.name}-${idx}`}
                  style={{
                    border: '1px solid var(--border-hairline)',
                    backgroundColor: '#000',
                    padding: '8px 10px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div
                      className="font-mono"
                      style={{
                        fontSize: 11,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {slug === 'compare-pdf' ? `${idx === 0 ? 'A' : 'B'}: ` : ''}
                      {f.name}
                    </div>
                    <div className="font-mono" style={{ fontSize: 10, color: 'var(--text-secondary)' }}>
                      {formatBytes(f.size)} {totalPages > 0 && idx === 0 ? `· ${totalPages}P` : ''}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
                    {tool.multiple && slug !== 'compare-pdf' && (
                      <>
                        <button
                          type="button"
                          className="os-nav-btn"
                          style={{ padding: '3px 5px' }}
                          onClick={() => {
                            if (idx === 0) return;
                            const next = [...files];
                            const [moved] = next.splice(idx, 1);
                            next.splice(idx - 1, 0, moved);
                            setFiles(next);
                          }}
                        >
                          <ArrowUp size={11} />
                        </button>
                        <button
                          type="button"
                          className="os-nav-btn"
                          style={{ padding: '3px 5px' }}
                          onClick={() => {
                            if (idx === files.length - 1) return;
                            const next = [...files];
                            const [moved] = next.splice(idx, 1);
                            next.splice(idx + 1, 0, moved);
                            setFiles(next);
                          }}
                        >
                          <ArrowDown size={11} />
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      className="os-nav-btn"
                      style={{ padding: '3px 5px' }}
                      onClick={() => setFiles((prev) => prev.filter((_, k) => k !== idx))}
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Live PDF Thumbnail Strip */}
          {thumbnails.length > 0 && (
            <>
              <div className="zone-heading">
                <span>PAGE THUMBNAILS</span>
                <span>{totalPages} TOTAL</span>
              </div>
              <div
                className="os-scroll"
                style={{
                  maxHeight: 280,
                  display: 'grid',
                  gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                  gap: 8,
                }}
              >
                {thumbnails.map((th) => (
                  <button
                    key={th.pageNumber}
                    type="button"
                    onClick={() => setActivePage(th.pageNumber)}
                    style={{
                      padding: 4,
                      border: `1.5px solid ${
                        activePage === th.pageNumber ? '#FFFFFF' : 'var(--border-hairline)'
                      }`,
                      backgroundColor: '#000',
                      cursor: 'pointer',
                    }}
                  >
                    <img src={th.dataUrl} alt={`P${th.pageNumber}`} style={{ width: '100%' }} />
                    <span className="font-mono" style={{ fontSize: 10, color: 'var(--text-secondary)' }}>
                      P{th.pageNumber}
                    </span>
                  </button>
                ))}
              </div>
            </>
          )}
        </section>

        {/* ── ZONE 2 (CENTER STAGE): Visual Canvas / Interactive Grid / Diff ─── */}
        <section className="workbench-zone">
          <div className="zone-heading">
            <span>02 // VISUAL STAGE &amp; PREVIEW</span>
            <span>{tool.badge}</span>
          </div>

          {/* Scan to PDF live camera/filter stage */}
          {slug === 'scan-to-pdf' && (
            <ScanCaptureView
              queue={scanQueue}
              onQueueChange={setScanQueue}
              filterMode={scanFilter}
              onFilterModeChange={setScanFilter}
            />
          )}

          {/* Compare PDF Dual View */}
          {slug === 'compare-pdf' && (
            primaryPdfBytes && secondaryPdfBytes ? (
              <CompareStageView
                bytesA={primaryPdfBytes}
                bytesB={secondaryPdfBytes}
                nameA={files[0]?.name || 'PDF A'}
                nameB={files[1]?.name || 'PDF B'}
              />
            ) : (
              <StageEmptyNotice message="UPLOAD TWO PDFS (A & B) IN THE LEFT DECK TO COMPARE TEXT AND PIXELS." />
            )
          )}

          {/* Interactive Organize PDF Visual Page Grid */}
          {slug === 'organize-pdf' && (
            primaryPdfBytes ? (
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fill, minmax(145px, 1fr))',
                  gap: 10,
                }}
              >
                {organizePlan.map((item, idx) => {
                  const thumb = thumbnails.find((t) => t.pageNumber === item.sourcePageNumber);
                  return (
                    <div
                      key={item.id}
                      style={{
                        border: '1px solid var(--border-hairline)',
                        backgroundColor: '#000',
                        padding: 8,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 6,
                      }}
                    >
                      <div
                        style={{
                          aspectRatio: '3/4',
                          backgroundColor: item.sourcePageNumber === null ? '#FFFFFF' : '#111',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          overflow: 'hidden',
                        }}
                      >
                        {thumb ? (
                          <img
                            src={thumb.dataUrl}
                            alt={`Page ${idx + 1}`}
                            style={{
                              width: '100%',
                              height: '100%',
                              objectFit: 'contain',
                              transform: `rotate(${item.rotationDelta}deg)`,
                            }}
                          />
                        ) : (
                          <span className="font-mono" style={{ fontSize: 10, color: '#000' }}>
                            BLANK PAGE
                          </span>
                        )}
                      </div>
                      <div className="font-mono" style={{ fontSize: 10 }}>
                        POS {idx + 1} ·{' '}
                        {item.sourcePageNumber ? `SRC P${item.sourcePageNumber}` : 'BLANK'} ({item.rotationDelta}°)
                      </div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                        <button
                          type="button"
                          className="os-nav-btn"
                          style={{ padding: '3px 6px' }}
                          title="Move earlier"
                          onClick={() => {
                            if (idx === 0) return;
                            const next = [...organizePlan];
                            const [m] = next.splice(idx, 1);
                            next.splice(idx - 1, 0, m);
                            setOrganizePlan(next);
                          }}
                        >
                          ←
                        </button>
                        <button
                          type="button"
                          className="os-nav-btn"
                          style={{ padding: '3px 6px' }}
                          title="Rotate +90°"
                          onClick={() =>
                            setOrganizePlan((prev) =>
                              prev.map((x) =>
                                x.id === item.id
                                  ? { ...x, rotationDelta: (x.rotationDelta + 90) % 360 }
                                  : x
                              )
                            )
                          }
                        >
                          <RotateCw size={10} />
                        </button>
                        <button
                          type="button"
                          className="os-nav-btn"
                          style={{ padding: '3px 6px' }}
                          title="Duplicate"
                          onClick={() => {
                            const copy: OrganizePlanItem = {
                              ...item,
                              id: `dup-${Date.now()}-${Math.random()}`,
                            };
                            const next = [...organizePlan];
                            next.splice(idx + 1, 0, copy);
                            setOrganizePlan(next);
                          }}
                        >
                          <CopyPlus size={10} />
                        </button>
                        <button
                          type="button"
                          className="os-nav-btn"
                          style={{ padding: '3px 6px' }}
                          title="Insert blank after"
                          onClick={() => {
                            const next = [...organizePlan];
                            next.splice(idx + 1, 0, {
                              id: `blank-${Date.now()}`,
                              sourcePageNumber: null,
                              rotationDelta: 0,
                            });
                            setOrganizePlan(next);
                          }}
                        >
                          <FilePlus size={10} />
                        </button>
                        <button
                          type="button"
                          className="os-nav-btn"
                          style={{ padding: '3px 6px' }}
                          title="Delete page"
                          onClick={() =>
                            setOrganizePlan((prev) => prev.filter((x) => x.id !== item.id))
                          }
                        >
                          <Trash2 size={10} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <StageEmptyNotice message="UPLOAD A PDF TO REORDER, ROTATE, DUPLICATE, OR INSERT BLANK PAGES." />
            )
          )}

          {/* Visual Click-to-Select / Per-Page Rotate Grid */}
          {(slug === 'remove-pages' || slug === 'extract-pages' || slug === 'rotate-pdf') && (
            primaryPdfBytes ? (
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fill, minmax(140px, 1fr))',
                  gap: 10,
                }}
              >
                {thumbnails.map((th) => {
                  const picked = selectedPages.includes(th.pageNumber);
                  const rot = rotationsMap[th.pageNumber] ?? 0;
                  return (
                    <button
                      key={th.pageNumber}
                      type="button"
                      onClick={() => {
                        if (slug === 'rotate-pdf') {
                          setRotationsMap((prev) => ({
                            ...prev,
                            [th.pageNumber]: ((prev[th.pageNumber] ?? 0) + 90) % 360,
                          }));
                        } else {
                          setSelectedPages((prev) =>
                            picked
                              ? prev.filter((p) => p !== th.pageNumber)
                              : [...prev, th.pageNumber].sort((a, b) => a - b)
                          );
                        }
                      }}
                      style={{
                        border: `1.5px solid ${
                          picked
                            ? slug === 'remove-pages'
                              ? '#EF4444'
                              : '#22C55E'
                            : 'var(--border-hairline)'
                        }`,
                        backgroundColor: '#000',
                        padding: 8,
                        cursor: 'pointer',
                        textAlign: 'left',
                      }}
                    >
                      <div style={{ overflow: 'hidden' }}>
                        <img
                          src={th.dataUrl}
                          alt={`P${th.pageNumber}`}
                          style={{
                            width: '100%',
                            transform: `rotate(${rot}deg)`,
                            opacity: slug === 'remove-pages' && picked ? 0.35 : 1,
                          }}
                        />
                      </div>
                      <div
                        className="font-mono"
                        style={{
                          fontSize: 10,
                          marginTop: 6,
                          display: 'flex',
                          justifyContent: 'space-between',
                        }}
                      >
                        <span>PAGE {th.pageNumber}</span>
                        {slug === 'rotate-pdf' ? (
                          <span>+{rot}°</span>
                        ) : (
                          <span>{picked ? (slug === 'remove-pages' ? 'DROP' : 'KEEP') : '—'}</span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            ) : (
              <StageEmptyNotice message="UPLOAD A PDF IN THE LEFT PANEL TO SELECT OR ROTATE PAGES." />
            )
          )}

          {/* Interactive Canvas Overlay Stage: Crop / Annotate / Sign / Form Create / Redact */}
          {(slug === 'crop-pdf' ||
            slug === 'edit-pdf' ||
            slug === 'sign-pdf' ||
            slug === 'redact-pdf' ||
            (slug === 'pdf-forms' && formTab === 'create')) && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              {slug === 'sign-pdf' && (
                <SignaturePadPanel
                  signerName={signerName}
                  onSignerNameChange={setSignerName}
                  onSignatureReady={(bytes, url) => {
                    setSigPngBytes(bytes);
                    setSigPreviewUrl(url);
                  }}
                />
              )}

              {primaryPdfBytes ? (
                <InteractiveStageCanvas
                  pdfBytes={primaryPdfBytes}
                  pageNumber={activePage}
                  totalPages={Math.max(1, totalPages)}
                  onPageChange={setActivePage}
                  mode={
                    slug === 'crop-pdf'
                      ? 'crop'
                      : slug === 'edit-pdf'
                      ? 'annotate'
                      : slug === 'sign-pdf'
                      ? 'sign'
                      : slug === 'redact-pdf'
                      ? 'redact'
                      : 'form-create'
                  }
                  cropBox={cropBox}
                  onCropChange={setCropBox}
                  annotations={annotations}
                  activeAnnotTool={annotTool}
                  activeAnnotColor={annotColor}
                  activeAnnotText={annotText}
                  pendingImage={annotImage}
                  onAddAnnotation={(ann) => setAnnotations((prev) => [...prev, ann])}
                  sigPreviewUrl={sigPreviewUrl}
                  sigNormBox={sigNormBox}
                  onSigBoxChange={setSigNormBox}
                  newFormFields={customFormFields}
                  activeFormKind={newFormKind}
                  activeFormName={newFormName}
                  onAddFormField={(f) => setCustomFormFields((prev) => [...prev, f])}
                  redactBoxes={redactBoxes}
                  onAddRedactBox={(b) => setRedactBoxes((prev) => [...prev, b])}
                />
              ) : (
                <StageEmptyNotice message="UPLOAD A PDF IN THE LEFT PANEL TO INTERACT WITH THE PAGE STAGE." />
              )}
            </div>
          )}

          {/* PDF Forms Fill UI */}
          {slug === 'pdf-forms' && formTab === 'fill' && (
            detectedFields.length > 0 ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                {detectedFields.map((field) => (
                  <div key={field.name}>
                    <label className="os-label">
                      {field.name} ({field.kind.toUpperCase()})
                    </label>
                    {field.kind === 'checkbox' ? (
                      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                        <input
                          type="checkbox"
                          checked={Boolean(formValues[field.name])}
                          onChange={(e) =>
                            setFormValues((prev) => ({ ...prev, [field.name]: e.target.checked }))
                          }
                        />
                        <span>Checked</span>
                      </label>
                    ) : field.kind === 'dropdown' || field.kind === 'radio' ? (
                      <select
                        className="os-select"
                        value={String(formValues[field.name] || '')}
                        onChange={(e) =>
                          setFormValues((prev) => ({ ...prev, [field.name]: e.target.value }))
                        }
                      >
                        {(field.options || []).map((opt) => (
                          <option key={opt} value={opt}>
                            {opt}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        type="text"
                        className="os-input"
                        value={String(formValues[field.name] || '')}
                        onChange={(e) =>
                          setFormValues((prev) => ({ ...prev, [field.name]: e.target.value }))
                        }
                      />
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <StageEmptyNotice message="UPLOAD A FILLABLE ACROFORM PDF TO FILL EXISTING FIELDS, OR SWITCH TO 'CREATE FORM' IN CONTROLS." />
            )
          )}

          {/* DeckIMG Bulk Staging & KB Comparison Stage */}
          {slug === 'deckimg' && (
            deckImgResults.length > 0 ? (
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))',
                  gap: 12,
                }}
              >
                {deckImgResults.map((r) => {
                  const pct = Math.round(
                    ((r.originalBytes - r.processedBytes) / Math.max(1, r.originalBytes)) * 100
                  );
                  return (
                    <div
                      key={r.id}
                      style={{
                        border: '1px solid var(--border-hairline)',
                        backgroundColor: '#000',
                        padding: 10,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                      }}
                    >
                      <img
                        src={r.previewUrl}
                        alt={r.outputName}
                        style={{ width: '100%', aspectRatio: '16/10', objectFit: 'contain' }}
                      />
                      <div className="font-mono" style={{ fontSize: 10.5 }}>
                        {r.outputName}
                      </div>
                      <div className="font-mono" style={{ fontSize: 10, color: '#22C55E' }}>
                        {formatBytes(r.originalBytes)} → {formatBytes(r.processedBytes)} ({pct >= 0 ? `-${pct}%` : `+${Math.abs(pct)}%`})
                      </div>
                      <button
                        type="button"
                        className="os-nav-btn"
                        onClick={() => downloadBytes(r.bytes, r.outputName, r.mime)}
                      >
                        <Download size={11} />
                        <span>SAVE</span>
                      </button>
                    </div>
                  );
                })}
              </div>
            ) : deckImgItems.length > 0 ? (
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fill, minmax(160px, 1fr))',
                  gap: 10,
                }}
              >
                {deckImgItems.map((it) => (
                  <div
                    key={it.id}
                    style={{ border: '1px solid var(--border-hairline)', backgroundColor: '#000', padding: 8 }}
                  >
                    <img
                      src={it.previewUrl}
                      alt={it.name}
                      style={{ width: '100%', aspectRatio: '16/10', objectFit: 'contain', marginBottom: 6 }}
                    />
                    <div className="font-mono" style={{ fontSize: 10, color: 'var(--text-secondary)' }}>
                      {it.width}×{it.height} · {formatBytes(it.originalBytes)}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <StageEmptyNotice message="DROP JPG, PNG, OR WEBP IMAGES IN THE LEFT PANEL FOR BULK COMPRESSION, RESIZE, CROP, OR CONVERSION." />
            )
          )}

          {/* Text / Markdown / AI Output Viewer OR Standard File Telemetry Stage */}
          {slug !== 'scan-to-pdf' &&
            slug !== 'compare-pdf' &&
            slug !== 'organize-pdf' &&
            slug !== 'remove-pages' &&
            slug !== 'extract-pages' &&
            slug !== 'rotate-pdf' &&
            slug !== 'crop-pdf' &&
            slug !== 'edit-pdf' &&
            slug !== 'sign-pdf' &&
            slug !== 'redact-pdf' &&
            slug !== 'pdf-forms' &&
            slug !== 'deckimg' && (
              result?.textOutput ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span className="font-mono" style={{ fontSize: 11, color: '#22C55E' }}>
                      OUTPUT TEXT / MARKDOWN PREVIEW
                    </span>
                    <button
                      type="button"
                      className="os-nav-btn"
                      onClick={() => {
                        void navigator.clipboard.writeText(result.textOutput || '');
                        setCopiedText(true);
                        window.setTimeout(() => setCopiedText(false), 1800);
                      }}
                    >
                      {copiedText ? <Check size={12} /> : <Copy size={12} />}
                      <span>{copiedText ? 'COPIED' : 'COPY OUTPUT'}</span>
                    </button>
                  </div>
                  <pre
                    className="os-scroll font-mono"
                    style={{
                      margin: 0,
                      padding: 16,
                      backgroundColor: '#000',
                      border: '1px solid var(--border-hairline)',
                      maxHeight: 480,
                      fontSize: 12,
                      lineHeight: 1.65,
                      whiteSpace: 'pre-wrap',
                      color: '#E5E5E5',
                    }}
                  >
                    {result.textOutput}
                  </pre>
                </div>
              ) : thumbnails.length > 0 ? (
                <div style={{ textAlign: 'center' }}>
                  <img
                    src={thumbnails[Math.max(0, activePage - 1)]?.dataUrl || thumbnails[0].dataUrl}
                    alt="Document page preview"
                    style={{
                      maxWidth: '100%',
                      maxHeight: 500,
                      margin: '0 auto',
                      border: '1px solid var(--border-hairline)',
                    }}
                  />
                </div>
              ) : (
                <StageEmptyNotice
                  message={
                    slug === 'html-to-pdf'
                      ? 'ENTER A PUBLIC HTTPS:// URL OR UPLOAD AN HTML DOCUMENT IN CONTROLS TO RENDER VIA WEASYPRINT.'
                      : `STAGE YOUR INPUT IN THE LEFT DECK, CONFIGURE CONTROLS ON THE RIGHT, AND EXECUTE ${tool.name}.`
                  }
                />
              )
            )}
        </section>

        {/* ── ZONE 3 (RIGHT PANEL): Controls & Execute ────────────────────── */}
        <section className="workbench-zone">
          <div className="zone-heading">
            <span>03 // CONTROLS &amp; EXECUTE</span>
            <span>READY</span>
          </div>

          {/* Per-tool minimal controls */}
          {slug === 'split-pdf' && (
            <>
              <div>
                <label className="os-label">SPLIT STRATEGY</label>
                <select
                  className="os-select font-mono"
                  value={splitMode}
                  onChange={(e) => setSplitMode(e.target.value as 'ranges' | 'everyN' | 'all')}
                >
                  <option value="ranges">Custom Ranges (1-3, 5, 7-9)</option>
                  <option value="everyN">Split Every N Pages</option>
                  <option value="all">Explode Every Page (.ZIP)</option>
                </select>
              </div>
              {splitMode === 'ranges' && (
                <div>
                  <label className="os-label">PAGE RANGES</label>
                  <input
                    type="text"
                    className="os-input font-mono"
                    value={pagesSpec}
                    onChange={(e) => setPagesSpec(e.target.value)}
                    placeholder="1-3, 5, 7-9"
                  />
                </div>
              )}
              {splitMode === 'everyN' && (
                <div>
                  <label className="os-label">PAGES PER CHUNK</label>
                  <input
                    type="number"
                    min={1}
                    className="os-input font-mono"
                    value={splitEveryN}
                    onChange={(e) => setSplitEveryN(Number(e.target.value))}
                  />
                </div>
              )}
            </>
          )}

          {(slug === 'remove-pages' || slug === 'extract-pages' || slug === 'pdf-to-jpg') && (
            <div>
              <label className="os-label">
                {slug === 'pdf-to-jpg' ? 'PAGES TO RENDER (OR ALL)' : 'OR TYPE PAGE RANGE'}
              </label>
              <input
                type="text"
                className="os-input font-mono"
                value={pagesSpec}
                onChange={(e) => setPagesSpec(e.target.value)}
                placeholder="1-3, 5"
              />
            </div>
          )}

          {slug === 'pdf-to-jpg' && (
            <div>
              <label className="os-label">OUTPUT DPI</label>
              <select
                className="os-select font-mono"
                value={jpgDpi}
                onChange={(e) => setJpgDpi(Number(e.target.value) as 150 | 220 | 300)}
              >
                <option value={150}>150 DPI (Fast)</option>
                <option value={220}>220 DPI (Balanced)</option>
                <option value={300}>300 DPI (Print Sharp)</option>
              </select>
            </div>
          )}

          {slug === 'images-to-pdf' && (
            <>
              <div>
                <label className="os-label">PAGE SIZE</label>
                <select
                  className="os-select font-mono"
                  value={imgPageSize}
                  onChange={(e) => setImgPageSize(e.target.value as 'A4' | 'Letter' | 'Fit')}
                >
                  <option value="A4">A4</option>
                  <option value="Letter">US Letter</option>
                  <option value="Fit">Fit to Image</option>
                </select>
              </div>
              <div>
                <label className="os-label">ORIENTATION</label>
                <select
                  className="os-select font-mono"
                  value={imgOrientation}
                  onChange={(e) => setImgOrientation(e.target.value as 'portrait' | 'landscape')}
                >
                  <option value="portrait">Portrait</option>
                  <option value="landscape">Landscape</option>
                </select>
              </div>
              <div>
                <label className="os-label">MARGINS</label>
                <select
                  className="os-select font-mono"
                  value={imgMargin}
                  onChange={(e) => setImgMargin(e.target.value as 'none' | 'small' | 'normal')}
                >
                  <option value="none">None (0 px)</option>
                  <option value="small">Small</option>
                  <option value="normal">Normal</option>
                </select>
              </div>
            </>
          )}

          {slug === 'rotate-pdf' && (
            <div>
              <label className="os-label">GLOBAL FALLBACK ANGLE (OR CLICK THUMBNAILS)</label>
              <select
                className="os-select font-mono"
                value={globalRotation}
                onChange={(e) => setGlobalRotation(Number(e.target.value))}
              >
                <option value={90}>+90° Clockwise</option>
                <option value={180}>180° Invert</option>
                <option value={270}>270° Counter-Clockwise</option>
              </select>
            </div>
          )}

          {slug === 'page-numbers' && (
            <>
              <div>
                <label className="os-label">POSITION GRID</label>
                <select
                  className="os-select font-mono"
                  value={numPosition}
                  onChange={(e) =>
                    setNumPosition(
                      e.target.value as
                        | 'top-left'
                        | 'top-center'
                        | 'top-right'
                        | 'bottom-left'
                        | 'bottom-center'
                        | 'bottom-right'
                    )
                  }
                >
                  <option value="top-left">Top Left</option>
                  <option value="top-center">Top Center</option>
                  <option value="top-right">Top Right</option>
                  <option value="bottom-left">Bottom Left</option>
                  <option value="bottom-center">Bottom Center</option>
                  <option value="bottom-right">Bottom Right</option>
                </select>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <div>
                  <label className="os-label">FORMAT</label>
                  <select
                    className="os-select font-mono"
                    value={numFormat}
                    onChange={(e) => setNumFormat(e.target.value as 'simple' | 'of' | 'page')}
                  >
                    <option value="simple">1</option>
                    <option value="of">1 / N</option>
                    <option value="page">Page 1</option>
                  </select>
                </div>
                <div>
                  <label className="os-label">START NUMBER</label>
                  <input
                    type="number"
                    className="os-input font-mono"
                    value={numStart}
                    onChange={(e) => setNumStart(Number(e.target.value))}
                  />
                </div>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <div>
                  <label className="os-label">FONT SIZE</label>
                  <input
                    type="number"
                    className="os-input font-mono"
                    value={numFontSize}
                    onChange={(e) => setNumFontSize(Number(e.target.value))}
                  />
                </div>
                <div>
                  <label className="os-label">MARGIN PT</label>
                  <input
                    type="number"
                    className="os-input font-mono"
                    value={numMargin}
                    onChange={(e) => setNumMargin(Number(e.target.value))}
                  />
                </div>
              </div>
            </>
          )}

          {slug === 'watermark-pdf' && (
            <>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="button"
                  className={`os-tab ${wmKind === 'text' ? 'is-active' : ''}`}
                  onClick={() => setWmKind('text')}
                >
                  TEXT STAMP
                </button>
                <button
                  type="button"
                  className={`os-tab ${wmKind === 'image' ? 'is-active' : ''}`}
                  onClick={() => setWmKind('image')}
                >
                  LOGO IMAGE
                </button>
              </div>
              {wmKind === 'text' ? (
                <div>
                  <label className="os-label">WATERMARK TEXT</label>
                  <input
                    type="text"
                    className="os-input font-mono"
                    value={wmText}
                    onChange={(e) => setWmText(e.target.value)}
                  />
                </div>
              ) : (
                <label className="os-dropzone" style={{ padding: 12 }}>
                  <input
                    type="file"
                    accept="image/png,image/jpeg"
                    style={{ display: 'none' }}
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (!f) return;
                      void f.arrayBuffer().then((ab) =>
                        setWmLogo({ bytes: new Uint8Array(ab), mime: f.type, name: f.name })
                      );
                    }}
                  />
                  <span className="font-mono" style={{ fontSize: 10.5 }}>
                    {wmLogo ? wmLogo.name : 'UPLOAD PNG / JPG LOGO'}
                  </span>
                </label>
              )}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <div>
                  <label className="os-label">OPACITY ({wmOpacity})</label>
                  <input
                    type="range"
                    min={0.05}
                    max={0.9}
                    step={0.05}
                    value={wmOpacity}
                    onChange={(e) => setWmOpacity(Number(e.target.value))}
                    style={{ width: '100%' }}
                  />
                </div>
                <div>
                  <label className="os-label">ANGLE DEG</label>
                  <input
                    type="number"
                    className="os-input font-mono"
                    value={wmAngle}
                    onChange={(e) => setWmAngle(Number(e.target.value))}
                  />
                </div>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <div>
                  <label className="os-label">LAYOUT</label>
                  <select
                    className="os-select font-mono"
                    value={wmLayout}
                    onChange={(e) => setWmLayout(e.target.value as 'center' | 'tile')}
                  >
                    <option value="center">Center</option>
                    <option value="tile">Tile Grid</option>
                  </select>
                </div>
                <div>
                  <label className="os-label">FONT SIZE</label>
                  <input
                    type="number"
                    className="os-input font-mono"
                    value={wmFontSize}
                    onChange={(e) => setWmFontSize(Number(e.target.value))}
                  />
                </div>
              </div>
            </>
          )}

          {slug === 'crop-pdf' && (
            <div>
              <label className="os-label">CROP SCOPE</label>
              <select
                className="os-select font-mono"
                value={cropScope}
                onChange={(e) => setCropScope(e.target.value as 'current' | 'all')}
              >
                <option value="all">Apply to All Pages</option>
                <option value="current">Current Page Only (P{activePage})</option>
              </select>
            </div>
          )}

          {slug === 'edit-pdf' && (
            <>
              <div>
                <label className="os-label">ANNOTATION TOOL</label>
                <select
                  className="os-select font-mono"
                  value={annotTool}
                  onChange={(e) => setAnnotTool(e.target.value as AnnotationOverlay['type'])}
                >
                  <option value="highlight">Highlight Rectangle</option>
                  <option value="text">Text Label</option>
                  <option value="rect">Border Box</option>
                  <option value="line">Straight Line</option>
                  <option value="ink">Freehand Ink</option>
                  <option value="image">Embed PNG/JPG Image</option>
                </select>
              </div>
              {annotTool === 'text' && (
                <div>
                  <label className="os-label">LABEL TEXT</label>
                  <input
                    type="text"
                    className="os-input font-mono"
                    value={annotText}
                    onChange={(e) => setAnnotText(e.target.value)}
                  />
                </div>
              )}
              {annotTool === 'image' && (
                <input
                  type="file"
                  accept="image/png,image/jpeg"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (!f) return;
                    void f.arrayBuffer().then((ab) =>
                      setAnnotImage({ bytes: new Uint8Array(ab), mime: f.type })
                    );
                  }}
                />
              )}
              <div>
                <label className="os-label">ACCENT COLOR</label>
                <input
                  type="color"
                  value={annotColor}
                  onChange={(e) => setAnnotColor(e.target.value)}
                  style={{ width: '100%', height: 36, background: '#000', border: '1px solid var(--border-hairline)' }}
                />
              </div>
              <button
                type="button"
                className="os-nav-btn"
                onClick={() => setAnnotations([])}
              >
                CLEAR {annotations.length} ANNOTATION(S)
              </button>
            </>
          )}

          {slug === 'pdf-forms' && (
            <>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="button"
                  className={`os-tab ${formTab === 'fill' ? 'is-active' : ''}`}
                  onClick={() => setFormTab('fill')}
                >
                  FILL EXISTING
                </button>
                <button
                  type="button"
                  className={`os-tab ${formTab === 'create' ? 'is-active' : ''}`}
                  onClick={() => setFormTab('create')}
                >
                  CREATE FORM
                </button>
              </div>
              {formTab === 'create' && (
                <>
                  {!primaryPdfBytes && (
                    <button
                      type="button"
                      className="os-nav-btn"
                      style={{ width: '100%', justifyContent: 'center' }}
                      onClick={() => {
                        void (async () => {
                          const doc = await PDFDocument.create();
                          doc.addPage([595.28, 841.89]);
                          const blank = await doc.save();
                          setPrimaryPdfBytes(blank);
                          setTotalPages(1);
                          const rendered = await renderPdfThumbnails(blank, 1, 200);
                          setThumbnails(rendered.thumbnails);
                          setActivePage(1);
                        })();
                      }}
                    >
                      LOAD BLANK A4 FORM SHEET
                    </button>
                  )}
                  <div>
                    <label className="os-label">NEW FIELD TYPE</label>
                    <select
                      className="os-select font-mono"
                      value={newFormKind}
                      onChange={(e) => setNewFormKind(e.target.value as 'text' | 'checkbox')}
                    >
                      <option value="text">Text Input Field</option>
                      <option value="checkbox">Checkbox</option>
                    </select>
                  </div>
                  <div>
                    <label className="os-label">FIELD NAME PREFIX</label>
                    <input
                      type="text"
                      className="os-input font-mono"
                      value={newFormName}
                      onChange={(e) => setNewFormName(e.target.value)}
                    />
                  </div>
                </>
              )}
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5 }}>
                <input
                  type="checkbox"
                  checked={flattenForm}
                  onChange={(e) => setFlattenForm(e.target.checked)}
                />
                <span>Flatten Form on Export (Lock Inputs)</span>
              </label>
            </>
          )}

          {slug === 'sign-pdf' && (
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5 }}>
              <input
                type="checkbox"
                checked={appendCert}
                onChange={(e) => setAppendCert(e.target.checked)}
              />
              <span>Append Electronic Signature + SHA-256 Integrity Certificate</span>
            </label>
          )}

          {slug === 'deckimg' && (
            <>
              <div>
                <label className="os-label">OPERATION</label>
                <select
                  className="os-select font-mono"
                  value={imgOp}
                  onChange={(e) => setImgOp(e.target.value as DeckImgOperation)}
                >
                  <option value="compress">Compress (Size Optimization)</option>
                  <option value="resize">Resize (Dimensions or %)</option>
                  <option value="crop">Crop (Aspect Preset)</option>
                  <option value="convert">Convert Format</option>
                </select>
              </div>
              {imgOp === 'crop' && (
                <div>
                  <label className="os-label">ASPECT PRESET</label>
                  <select
                    className="os-select font-mono"
                    value={imgCropPreset}
                    onChange={(e) => setImgCropPreset(e.target.value as CropPreset)}
                  >
                    <option value="1:1">1:1 Square</option>
                    <option value="16:9">16:9 Widescreen</option>
                    <option value="4:5">4:5 Portrait</option>
                    <option value="free">Centered 80% Crop</option>
                  </select>
                </div>
              )}
              {imgOp === 'resize' && (
                <>
                  <div>
                    <label className="os-label">RESIZE MODE</label>
                    <select
                      className="os-select font-mono"
                      value={imgResizeMode}
                      onChange={(e) => setImgResizeMode(e.target.value as 'dimensions' | 'percent')}
                    >
                      <option value="percent">Percentage Scale</option>
                      <option value="dimensions">Exact Width / Height</option>
                    </select>
                  </div>
                  {imgResizeMode === 'percent' ? (
                    <div>
                      <label className="os-label">SCALE ({imgPercent}%)</label>
                      <input
                        type="range"
                        min={10}
                        max={200}
                        step={5}
                        value={imgPercent}
                        onChange={(e) => setImgPercent(Number(e.target.value))}
                        style={{ width: '100%' }}
                      />
                    </div>
                  ) : (
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                      <div>
                        <label className="os-label">WIDTH PX</label>
                        <input
                          type="number"
                          className="os-input font-mono"
                          value={imgWidth}
                          onChange={(e) => setImgWidth(Number(e.target.value))}
                        />
                      </div>
                      <div>
                        <label className="os-label">HEIGHT PX</label>
                        <input
                          type="number"
                          className="os-input font-mono"
                          value={imgHeight}
                          disabled={imgLockAspect}
                          onChange={(e) => setImgHeight(Number(e.target.value))}
                        />
                      </div>
                    </div>
                  )}
                  <label style={{ display: 'flex', gap: 8, fontSize: 12 }}>
                    <input
                      type="checkbox"
                      checked={imgLockAspect}
                      onChange={(e) => setImgLockAspect(e.target.checked)}
                    />
                    <span>Lock Aspect Ratio</span>
                  </label>
                </>
              )}
              <div>
                <label className="os-label">OUTPUT FORMAT</label>
                <select
                  className="os-select font-mono"
                  value={imgOutFormat}
                  onChange={(e) => setImgOutFormat(e.target.value as DeckImgFormat)}
                >
                  <option value="image/jpeg">JPG</option>
                  <option value="image/webp">WebP</option>
                  <option value="image/png">PNG</option>
                </select>
              </div>
              <div>
                <label className="os-label">QUALITY ({Math.round(imgQuality * 100)}%)</label>
                <input
                  type="range"
                  min={0.15}
                  max={1}
                  step={0.05}
                  value={imgQuality}
                  onChange={(e) => setImgQuality(Number(e.target.value))}
                  style={{ width: '100%' }}
                />
              </div>
            </>
          )}

          {/* Node 1/2/3 Cloud Tool Controls */}
          {slug === 'decktext' && (
            <>
              <div>
                <label className="os-label">PAGE RANGE</label>
                <input
                  type="text"
                  className="os-input font-mono"
                  value={decktextPages}
                  onChange={(e) => setDecktextPages(e.target.value)}
                  placeholder="all or 1-3, 7"
                />
              </div>
              <div>
                <label className="os-label">WATERMARK PURGE</label>
                <select
                  className="os-select font-mono"
                  value={decktextWmMode}
                  onChange={(e) =>
                    setDecktextWmMode(e.target.value as 'off' | 'balanced' | 'aggressive')
                  }
                >
                  <option value="balanced">Balanced (Recommended)</option>
                  <option value="aggressive">Aggressive Header/Watermark Purge</option>
                  <option value="off">Off (Raw)</option>
                </select>
              </div>
              <div>
                <label className="os-label">CUSTOM WATERMARK STRINGS</label>
                <input
                  type="text"
                  className="os-input font-mono"
                  value={decktextCustomWm}
                  onChange={(e) => setDecktextCustomWm(e.target.value)}
                  placeholder="DRAFT, CONFIDENTIAL"
                />
              </div>
            </>
          )}

          {slug === 'compress-pdf' && (
            <div>
              <label className="os-label">COMPRESSION PROFILE</label>
              <select
                className="os-select font-mono"
                value={compressLevel}
                onChange={(e) => setCompressLevel(e.target.value as 'low' | 'medium' | 'high')}
              >
                <option value="low">Low Size (/screen 72 DPI)</option>
                <option value="medium">Balanced (/ebook 150 DPI)</option>
                <option value="high">High Quality (/printer 300 DPI)</option>
              </select>
            </div>
          )}

          {(slug === 'protect-pdf' || slug === 'unlock-pdf') && (
            <>
              <div>
                <label className="os-label">DOCUMENT PASSWORD</label>
                <input
                  type="password"
                  className="os-input font-mono"
                  value={pdfPassword}
                  onChange={(e) => setPdfPassword(e.target.value)}
                  placeholder="Enter AES-256 password"
                />
              </div>
              {slug === 'protect-pdf' && (
                <div>
                  <label className="os-label">OWNER PASSWORD (OPTIONAL)</label>
                  <input
                    type="password"
                    className="os-input font-mono"
                    value={pdfOwnerPassword}
                    onChange={(e) => setPdfOwnerPassword(e.target.value)}
                  />
                </div>
              )}
            </>
          )}

          {slug === 'redact-pdf' && (
            <>
              <label style={{ display: 'flex', gap: 8, fontSize: 12.5 }}>
                <input
                  type="checkbox"
                  checked={redactEmails}
                  onChange={(e) => setRedactEmails(e.target.checked)}
                />
                <span>Auto-Redact Email Addresses</span>
              </label>
              <label style={{ display: 'flex', gap: 8, fontSize: 12.5 }}>
                <input
                  type="checkbox"
                  checked={redactPhones}
                  onChange={(e) => setRedactPhones(e.target.checked)}
                />
                <span>Auto-Redact Phone Numbers</span>
              </label>
              <div>
                <label className="os-label">CUSTOM KEYWORDS (COMMA-SEPARATED)</label>
                <input
                  type="text"
                  className="os-input font-mono"
                  value={redactKeywords}
                  onChange={(e) => setRedactKeywords(e.target.value)}
                  placeholder="CONFIDENTIAL, SSN"
                />
              </div>
              <div className="font-mono" style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>
                VISUAL BOXES DRAWN: {redactBoxes.length}{' '}
                {redactBoxes.length > 0 && (
                  <button
                    type="button"
                    className="os-nav-btn"
                    style={{ marginLeft: 8, padding: '2px 6px' }}
                    onClick={() => setRedactBoxes([])}
                  >
                    CLEAR
                  </button>
                )}
              </div>
            </>
          )}

          {slug === 'html-to-pdf' && (
            <>
              <div>
                <label className="os-label">PUBLIC HTTPS URL (SSRF GUARDED)</label>
                <input
                  type="url"
                  className="os-input font-mono"
                  value={htmlUrl}
                  onChange={(e) => setHtmlUrl(e.target.value)}
                />
              </div>
              <div>
                <label className="os-label">PAGE SIZE</label>
                <select
                  className="os-select font-mono"
                  value={imgPageSize}
                  onChange={(e) => setImgPageSize(e.target.value as 'A4' | 'Letter' | 'Fit')}
                >
                  <option value="A4">A4</option>
                  <option value="Letter">US Letter</option>
                </select>
              </div>
            </>
          )}

          {slug === 'ocr-pdf' && (
            <>
              <div>
                <label className="os-label">OCR EXECUTION MODE</label>
                <select
                  className="os-select font-mono"
                  value={ocrEngine}
                  onChange={(e) => setOcrEngine(e.target.value as 'browser' | 'cloud')}
                >
                  <option value="browser">Browser OCR (≤5p · Local WASM)</option>
                  <option value="cloud">Cloud OCRmyPDF (≤20p · Node 03)</option>
                </select>
              </div>
              {ocrEngine === 'browser' && (
                <div
                  className="font-mono"
                  style={{ fontSize: 10.5, lineHeight: 1.5, color: 'var(--text-secondary)' }}
                >
                  Runs locally in WASM (first load fetches the engine; dense pages take ~10–30s).
                  For faster scans or digital PDFs, switch to Cloud OCRmyPDF (Node 03).
                </div>
              )}
              {ocrEngine === 'cloud' && (
                <div>
                  <label className="os-label">LANGUAGE PACK</label>
                  <select
                    className="os-select font-mono"
                    value={ocrLang}
                    onChange={(e) => setOcrLang(e.target.value as 'eng' | 'eng+hin')}
                  >
                    <option value="eng">English (eng)</option>
                    <option value="eng+hin">English + Hindi (eng+hin)</option>
                  </select>
                </div>
              )}
            </>
          )}

          {/* Phase 2 AI Controls */}
          {slug === 'ai-summarizer' && (
            <div>
              <label className="os-label">SUMMARY OUTPUT FORMAT</label>
              <select
                className="os-select font-mono"
                value={aiSummaryMode}
                onChange={(e) =>
                  setAiSummaryMode(
                    e.target.value as
                      | 'Executive Bullets'
                      | 'Key Takeaways + Action Items'
                      | 'Study Notes / Q&A'
                  )
                }
              >
                <option value="Executive Bullets">Executive Bullets</option>
                <option value="Key Takeaways + Action Items">Key Takeaways + Action Items</option>
                <option value="Study Notes / Q&A">Study Notes / Q&A</option>
              </select>
            </div>
          )}

          {slug === 'ai-smart-split' && (
            <div>
              <label className="os-label">CHAPTER SPLIT RANGES (AUTO-FILLED BY GEMINI OR EDIT)</label>
              <input
                type="text"
                className="os-input font-mono"
                value={smartSplitRanges}
                onChange={(e) => setSmartSplitRanges(e.target.value)}
                placeholder="Leave blank to auto-detect with Gemini"
              />
            </div>
          )}

          {slug === 'translate-pdf' && (
            <>
              <div>
                <label className="os-label">TARGET LANGUAGE</label>
                <select
                  className="os-select font-mono"
                  value={translateLang}
                  onChange={(e) => setTranslateLang(e.target.value)}
                >
                  <option value="Hindi">Hindi (हिन्दी)</option>
                  <option value="Spanish">Spanish</option>
                  <option value="French">French</option>
                  <option value="German">German</option>
                  <option value="Japanese">Japanese</option>
                  <option value="Chinese">Chinese</option>
                  <option value="Arabic">Arabic</option>
                </select>
              </div>
              <div>
                <label className="os-label">TRANSLATION MODE</label>
                <select
                  className="os-select font-mono"
                  value={translateMode}
                  onChange={(e) => setTranslateMode(e.target.value as 'local' | 'layout')}
                >
                  <option value="local">Fast Clean Export (Local Zero-Server)</option>
                  <option value="layout">Layout-Preserving (Node 01 + BYOK)</option>
                </select>
              </div>
            </>
          )}

          {tool.node === 'gemini' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <button
                type="button"
                className="os-nav-btn"
                style={{ width: '100%', justifyContent: 'center' }}
                onClick={onOpenAiModal}
              >
                <Sparkles size={13} />
                <span>
                  {geminiConfig.verified ? 'CONFIGURE GEMINI KEY' : 'CONNECT FREE AI KEY'}
                </span>
              </button>
              <button
                type="button"
                id="copy-llm-fallback-btn"
                className="os-nav-btn"
                style={{ width: '100%', justifyContent: 'center' }}
                onClick={() => void handleCopyFallbackLlmText()}
              >
                {copiedFallback ? <Check size={13} /> : <Copy size={13} />}
                <span>
                  {copiedFallback ? 'COPIED LLM TEXT' : 'COPY LLM-READY TEXT (NO KEY NEEDED)'}
                </span>
              </button>
            </div>
          )}

          {/* EXECUTE CTA */}
          {slug !== 'compare-pdf' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 4 }}>
              <button
                type="button"
                id="execute-tool-btn"
                className="btn-spacex"
                style={{ width: '100%' }}
                onClick={() => void handleExecute()}
                disabled={executing}
              >
                {executing ? <Loader2 size={14} className="os-spin" /> : <Play size={14} />}
                <span>
                  {executing
                    ? `${progressNote || 'EXECUTING...'}${elapsedSec > 0 ? ` (${elapsedSec}s)` : ''}`
                    : `EXECUTE ${tool.name}`}
                </span>
              </button>
              {executing && (
                <div className="os-progress-track" aria-label="Processing progress">
                  {progressPct !== null ? (
                    <div className="os-progress-fill" style={{ width: `${progressPct}%` }} />
                  ) : (
                    <div className="os-progress-indeterminate" />
                  )}
                </div>
              )}
              {executing && slug === 'ocr-pdf' && (
                <button
                  type="button"
                  id="cancel-ocr-btn"
                  className="os-nav-btn"
                  style={{ width: '100%', justifyContent: 'center' }}
                  onClick={cancelActiveOcr}
                >
                  <X size={12} />
                  <span>CANCEL OCR</span>
                </button>
              )}
            </div>
          )}

          {errorMsg && (
            <div className="status-pill is-alert" id="workbench-error-pill">
              <span className="status-dot status-dot--alert" />
              <span>{errorMsg}</span>
            </div>
          )}

          {result && (
            <div
              id="workbench-result-box"
              style={{
                border: '1px solid rgba(34, 197, 94, 0.55)',
                backgroundColor: '#000',
                padding: 14,
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              }}
            >
              <div className="font-mono" style={{ fontSize: 11, color: '#22C55E', fontWeight: 700 }}>
                {result.label}
              </div>
              {result.stats && (
                <div className="font-mono" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                  {result.stats}
                </div>
              )}
              {result.bytes && (
                <button
                  type="button"
                  id="download-result-btn"
                  className="btn-spacex btn-spacex--sm"
                  style={{ width: '100%' }}
                  onClick={() => downloadBytes(result.bytes!, result.filename, result.mimeType)}
                >
                  <Download size={13} />
                  <span>DOWNLOAD {result.filename}</span>
                </button>
              )}
            </div>
          )}
        </section>
      </div>
    </main>
  );
};

const StageEmptyNotice: React.FC<{ message: string }> = ({ message }) => (
  <div
    className="font-mono"
    style={{
      border: '1px solid var(--border-subtle)',
      backgroundColor: '#000',
      padding: '48px 20px',
      textAlign: 'center',
      fontSize: 11.5,
      letterSpacing: '0.1em',
      color: 'var(--text-secondary)',
    }}
  >
    {message}
  </div>
);

async function extractError(res: Response): Promise<string> {
  try {
    const json = (await res.json()) as { detail?: string };
    if (json?.detail) return json.detail;
  } catch {
    // ignore JSON error
  }
  return `HTTP ${res.status} (${res.statusText})`;
}

async function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  const blob = await new Promise<Blob | null>((resolve) => {
    try {
      canvas.toBlob((b) => resolve(b), 'image/png');
    } catch {
      resolve(null);
    }
  });
  if (blob) return blob;
  const dataUrl = canvas.toDataURL('image/png');
  const base64 = dataUrl.split(',')[1] || '';
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes.buffer], { type: 'image/png' });
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (val) => {
        window.clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        window.clearTimeout(timer);
        reject(err);
      }
    );
  });
}
