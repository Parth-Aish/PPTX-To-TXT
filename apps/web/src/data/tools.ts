export type ToolCategory =
  | 'ORGANIZE'
  | 'OPTIMIZE'
  | 'CONVERT TO PDF'
  | 'CONVERT FROM PDF'
  | 'EDIT'
  | 'SECURITY'
  | 'AI TOOLS'
  | 'DECKIMG';

export type NodeTarget = 'local' | 'core' | 'office' | 'ocr' | 'gemini';

export interface ToolDefinition {
  slug: string;
  name: string;
  category: ToolCategory;
  description: string;
  node: NodeTarget;
  badge:
    | 'LOCAL // ZERO UPLOAD'
    | 'NODE 01 · CORE'
    | 'NODE 02 · OFFICE'
    | 'NODE 03 · OCR'
    | 'BYOK · GEMINI';
  accept: string;
  multiple?: boolean;
  iconName: string;
  endpointPath?: string;
}

export const TOOL_CATEGORIES: Array<'ALL' | ToolCategory> = [
  'ALL',
  'ORGANIZE',
  'OPTIMIZE',
  'CONVERT TO PDF',
  'CONVERT FROM PDF',
  'EDIT',
  'SECURITY',
  'AI TOOLS',
  'DECKIMG',
];

export const TOOLS_CATALOG: ToolDefinition[] = [
  // Core DeckText Extractor (Preserved DNA)
  {
    slug: 'decktext',
    name: 'DECKTEXT EXTRACTOR',
    category: 'CONVERT FROM PDF',
    description: 'Strip PPTX slides and PDFs to clean plain text — watermarks and noise purged.',
    node: 'core',
    badge: 'NODE 01 · CORE',
    accept: '.pptx,.pdf,application/pdf,application/vnd.openxmlformats-officedocument.presentationml.presentation',
    multiple: false,
    iconName: 'FileText',
    endpointPath: '/api/decktext/extract',
  },

  // Organize PDF (LOCAL)
  {
    slug: 'merge-pdf',
    name: 'MERGE PDF',
    category: 'ORGANIZE',
    description: 'Combine multiple PDFs in any drag-and-drop sequence into one clean document.',
    node: 'local',
    badge: 'LOCAL // ZERO UPLOAD',
    accept: '.pdf,application/pdf',
    multiple: true,
    iconName: 'Layers',
  },
  {
    slug: 'split-pdf',
    name: 'SPLIT PDF',
    category: 'ORGANIZE',
    description: 'Extract custom ranges, split every N pages, or explode all pages into a .zip.',
    node: 'local',
    badge: 'LOCAL // ZERO UPLOAD',
    accept: '.pdf,application/pdf',
    iconName: 'Scissors',
  },
  {
    slug: 'organize-pdf',
    name: 'ORGANIZE PDF',
    category: 'ORGANIZE',
    description: 'Reorder thumbnails visually, rotate, duplicate, insert blanks, or delete pages.',
    node: 'local',
    badge: 'LOCAL // ZERO UPLOAD',
    accept: '.pdf,application/pdf',
    iconName: 'LayoutGrid',
  },
  {
    slug: 'remove-pages',
    name: 'REMOVE PAGES',
    category: 'ORGANIZE',
    description: 'Click page thumbnails or enter range expressions to strip unwanted pages.',
    node: 'local',
    badge: 'LOCAL // ZERO UPLOAD',
    accept: '.pdf,application/pdf',
    iconName: 'FileMinus',
  },
  {
    slug: 'extract-pages',
    name: 'EXTRACT PAGES',
    category: 'ORGANIZE',
    description: 'Pick exact pages visually or via range strings to assemble a focused PDF.',
    node: 'local',
    badge: 'LOCAL // ZERO UPLOAD',
    accept: '.pdf,application/pdf',
    iconName: 'FileOutput',
  },

  // Optimize
  {
    slug: 'compress-pdf',
    name: 'COMPRESS PDF',
    category: 'OPTIMIZE',
    description: 'Shrink PDF payload with preset profiles and exact before/after telemetry.',
    node: 'core',
    badge: 'NODE 01 · CORE',
    accept: '.pdf,application/pdf',
    iconName: 'Minimize2',
    endpointPath: '/api/pdf/compress',
  },
  {
    slug: 'repair-pdf',
    name: 'REPAIR PDF',
    category: 'OPTIMIZE',
    description: 'Rebuild damaged cross-reference tables and recover corrupted PDF streams.',
    node: 'core',
    badge: 'NODE 01 · CORE',
    accept: '.pdf,application/pdf',
    iconName: 'Wrench',
    endpointPath: '/api/pdf/repair',
  },
  {
    slug: 'ocr-pdf',
    name: 'OCR PDF',
    category: 'OPTIMIZE',
    description: 'Quick local Tesseract OCR (<=5 pages) or deep Cloud OCRmyPDF up to 20 pages.',
    node: 'ocr',
    badge: 'NODE 03 · OCR',
    accept: '.pdf,application/pdf',
    iconName: 'ScanText',
    endpointPath: '/api/pdf/ocr',
  },
  {
    slug: 'pdf-to-pdfa',
    name: 'PDF TO PDF/A',
    category: 'OPTIMIZE',
    description: 'Convert documents into ISO archival PDF/A-2b compliant payloads via Ghostscript.',
    node: 'core',
    badge: 'NODE 01 · CORE',
    accept: '.pdf,application/pdf',
    iconName: 'Archive',
    endpointPath: '/api/convert/pdf-to-pdfa',
  },

  // Convert TO PDF
  {
    slug: 'scan-to-pdf',
    name: 'SCAN TO PDF',
    category: 'CONVERT TO PDF',
    description: 'Capture documents from camera or files with B&W contrast filters into a clean PDF.',
    node: 'local',
    badge: 'LOCAL // ZERO UPLOAD',
    accept: 'image/*',
    multiple: true,
    iconName: 'Camera',
  },
  {
    slug: 'images-to-pdf',
    name: 'IMAGES TO PDF',
    category: 'CONVERT TO PDF',
    description: 'Arrange JPG/PNG/WebP assets with custom paper size, orientation, and margins.',
    node: 'local',
    badge: 'LOCAL // ZERO UPLOAD',
    accept: 'image/jpeg,image/png,image/webp',
    multiple: true,
    iconName: 'ImagePlus',
  },
  {
    slug: 'office-to-pdf',
    name: 'OFFICE TO PDF',
    category: 'CONVERT TO PDF',
    description: 'Convert .doc/.docx, .ppt/.pptx, and .xls/.xlsx via headless LibreOffice.',
    node: 'office',
    badge: 'NODE 02 · OFFICE',
    accept: '.doc,.docx,.ppt,.pptx,.xls,.xlsx',
    iconName: 'FileSpreadsheet',
    endpointPath: '/api/convert/office-to-pdf',
  },
  {
    slug: 'html-to-pdf',
    name: 'HTML / URL TO PDF',
    category: 'CONVERT TO PDF',
    description: 'Render raw HTML files or public HTTPS pages via WeasyPrint with SSRF guards.',
    node: 'office',
    badge: 'NODE 02 · OFFICE',
    accept: '.html,.htm,text/html',
    iconName: 'Globe',
    endpointPath: '/api/convert/html-to-pdf',
  },

  // Convert FROM PDF
  {
    slug: 'pdf-to-jpg',
    name: 'PDF TO JPG',
    category: 'CONVERT FROM PDF',
    description: 'Render PDF pages in-browser at 150/220/300 DPI as JPG or bundled .zip.',
    node: 'local',
    badge: 'LOCAL // ZERO UPLOAD',
    accept: '.pdf,application/pdf',
    iconName: 'Image',
  },
  {
    slug: 'pdf-to-markdown',
    name: 'PDF TO MARKDOWN',
    category: 'CONVERT FROM PDF',
    description: 'Extract LLM-ready Markdown preserving headings, tables, and structured lists.',
    node: 'core',
    badge: 'NODE 01 · CORE',
    accept: '.pdf,application/pdf',
    iconName: 'Code2',
    endpointPath: '/api/convert/pdf-to-markdown',
  },
  {
    slug: 'pdf-to-word',
    name: 'PDF TO WORD',
    category: 'CONVERT FROM PDF',
    description: 'Reconstruct editable .docx documents cleanly from PDF layouts.',
    node: 'core',
    badge: 'NODE 01 · CORE',
    accept: '.pdf,application/pdf',
    iconName: 'FileType2',
    endpointPath: '/api/convert/pdf-to-word',
  },
  {
    slug: 'pdf-to-excel',
    name: 'PDF TO EXCEL',
    category: 'CONVERT FROM PDF',
    description: 'Detect PDF tables via pdfplumber into styled multi-sheet .xlsx workbooks.',
    node: 'core',
    badge: 'NODE 01 · CORE',
    accept: '.pdf,application/pdf',
    iconName: 'Table2',
    endpointPath: '/api/convert/pdf-to-excel',
  },
  {
    slug: 'pdf-to-pptx',
    name: 'PDF TO POWERPOINT',
    category: 'CONVERT FROM PDF',
    description: 'Convert PDF pages cleanly into crisp widescreen .pptx slide decks.',
    node: 'core',
    badge: 'NODE 01 · CORE',
    accept: '.pdf,application/pdf',
    iconName: 'Presentation',
    endpointPath: '/api/convert/pdf-to-pptx',
  },

  // Edit PDF (LOCAL)
  {
    slug: 'rotate-pdf',
    name: 'ROTATE PDF',
    category: 'EDIT',
    description: 'Apply 90°, 180°, or 270° rotation globally or selectively per page.',
    node: 'local',
    badge: 'LOCAL // ZERO UPLOAD',
    accept: '.pdf,application/pdf',
    iconName: 'RotateCw',
  },
  {
    slug: 'page-numbers',
    name: 'ADD PAGE NUMBERS',
    category: 'EDIT',
    description: 'Stamp customizable 6-grid pagination labels with configurable start & format.',
    node: 'local',
    badge: 'LOCAL // ZERO UPLOAD',
    accept: '.pdf,application/pdf',
    iconName: 'Hash',
  },
  {
    slug: 'watermark-pdf',
    name: 'ADD WATERMARK',
    category: 'EDIT',
    description: 'Overlay diagonal text or logo marks across centered or tiled page grids.',
    node: 'local',
    badge: 'LOCAL // ZERO UPLOAD',
    accept: '.pdf,application/pdf',
    iconName: 'Stamp',
  },
  {
    slug: 'crop-pdf',
    name: 'CROP PDF',
    category: 'EDIT',
    description: 'Drag visual crop bounds directly on canvas preview and apply across pages.',
    node: 'local',
    badge: 'LOCAL // ZERO UPLOAD',
    accept: '.pdf,application/pdf',
    iconName: 'Crop',
  },
  {
    slug: 'edit-pdf',
    name: 'EDIT / ANNOTATE PDF',
    category: 'EDIT',
    description: 'Place text labels, highlight bands, boxes, lines, images, and freehand ink.',
    node: 'local',
    badge: 'LOCAL // ZERO UPLOAD',
    accept: '.pdf,application/pdf',
    iconName: 'PenTool',
  },
  {
    slug: 'pdf-forms',
    name: 'PDF FORMS (FILL & BUILD)',
    category: 'EDIT',
    description: 'Detect AcroForm inputs to fill & flatten, or stamp new text fields & checkboxes.',
    node: 'local',
    badge: 'LOCAL // ZERO UPLOAD',
    accept: '.pdf,application/pdf',
    iconName: 'ClipboardCheck',
  },

  // Security
  {
    slug: 'sign-pdf',
    name: 'SIGN PDF (DECKSIGN)',
    category: 'SECURITY',
    description: 'Draw, type, or upload PNG signatures + optional SHA-256 integrity certificate.',
    node: 'local',
    badge: 'LOCAL // ZERO UPLOAD',
    accept: '.pdf,application/pdf',
    iconName: 'Signature',
  },
  {
    slug: 'compare-pdf',
    name: 'COMPARE PDF',
    category: 'SECURITY',
    description: 'Line-by-line text diff + synchronized side-by-side canvas & pixel diff.',
    node: 'local',
    badge: 'LOCAL // ZERO UPLOAD',
    accept: '.pdf,application/pdf',
    multiple: true,
    iconName: 'GitCompareArrows',
  },
  {
    slug: 'protect-pdf',
    name: 'PROTECT PDF',
    category: 'SECURITY',
    description: 'Encrypt documents with AES-256 user & owner passwords and permission locks.',
    node: 'core',
    badge: 'NODE 01 · CORE',
    accept: '.pdf,application/pdf',
    iconName: 'Lock',
    endpointPath: '/api/pdf/protect',
  },
  {
    slug: 'unlock-pdf',
    name: 'UNLOCK PDF',
    category: 'SECURITY',
    description: 'Remove password protection from authorized PDF documents cleanly.',
    node: 'core',
    badge: 'NODE 01 · CORE',
    accept: '.pdf,application/pdf',
    iconName: 'Unlock',
    endpointPath: '/api/pdf/unlock',
  },
  {
    slug: 'redact-pdf',
    name: 'REDACT PDF',
    category: 'SECURITY',
    description: 'Permanently purge text & coordinate regions from PDF content streams.',
    node: 'core',
    badge: 'NODE 01 · CORE',
    accept: '.pdf,application/pdf',
    iconName: 'EyeOff',
    endpointPath: '/api/pdf/redact',
  },

  // BYOK Gemini AI Tools
  {
    slug: 'ai-summarizer',
    name: 'AI SUMMARIZER',
    category: 'AI TOOLS',
    description: 'Turn long PDFs into Executive Bullets, Action Items, or Q&A study notes via BYOK Gemini.',
    node: 'gemini',
    badge: 'BYOK · GEMINI',
    accept: '.pdf,application/pdf',
    iconName: 'Sparkles',
  },
  {
    slug: 'ai-smart-split',
    name: 'AI SMART SPLIT',
    category: 'AI TOOLS',
    description: 'Detect logical chapter boundaries with Gemini and split locally via pdf-lib into .zip.',
    node: 'gemini',
    badge: 'BYOK · GEMINI',
    accept: '.pdf,application/pdf',
    iconName: 'Split',
  },
  {
    slug: 'translate-pdf',
    name: 'AI TRANSLATE PDF',
    category: 'AI TOOLS',
    description: 'Fast client export or layout-preserving translation via Node 01 block geometry.',
    node: 'gemini',
    badge: 'BYOK · GEMINI',
    accept: '.pdf,application/pdf',
    iconName: 'Languages',
  },

  // DeckIMG Companion Bulk Image Suite
  {
    slug: 'deckimg',
    name: 'DECKIMG SUITE',
    category: 'DECKIMG',
    description: 'Bulk compress, resize, crop (1:1, 16:9, 4:5), and convert images to JPG/PNG/WebP.',
    node: 'local',
    badge: 'LOCAL // ZERO UPLOAD',
    accept: 'image/jpeg,image/png,image/webp',
    multiple: true,
    iconName: 'Images',
  },
];

export function getToolBySlug(slug: string): ToolDefinition | undefined {
  return TOOLS_CATALOG.find((t) => t.slug === slug);
}
