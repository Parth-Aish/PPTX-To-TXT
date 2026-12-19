import React, { useEffect, useRef, useState } from 'react';
import { AnnotationOverlay, CustomNewFormField } from '../../lib/pdfLocalEngine';
import { renderPdfPageToCanvas } from '../../lib/pdfJsHelper';

export interface NormRect {
  pageNumber: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

interface InteractiveStageCanvasProps {
  pdfBytes: Uint8Array;
  pageNumber: number;
  totalPages: number;
  onPageChange: (p: number) => void;
  mode: 'crop' | 'annotate' | 'sign' | 'form-create' | 'redact';
  cropBox?: { x: number; y: number; w: number; h: number };
  onCropChange?: (box: { x: number; y: number; w: number; h: number }) => void;
  annotations?: AnnotationOverlay[];
  activeAnnotTool?: AnnotationOverlay['type'];
  activeAnnotColor?: string;
  activeAnnotText?: string;
  pendingImage?: { bytes: Uint8Array; mime: string } | null;
  onAddAnnotation?: (ann: AnnotationOverlay) => void;
  sigPreviewUrl?: string | null;
  sigNormBox?: { x: number; y: number; w: number; h: number };
  onSigBoxChange?: (box: { x: number; y: number; w: number; h: number }) => void;
  newFormFields?: CustomNewFormField[];
  activeFormKind?: 'text' | 'checkbox';
  activeFormName?: string;
  onAddFormField?: (field: CustomNewFormField) => void;
  redactBoxes?: NormRect[];
  onAddRedactBox?: (box: NormRect) => void;
}

export const InteractiveStageCanvas: React.FC<InteractiveStageCanvasProps> = ({
  pdfBytes,
  pageNumber,
  totalPages,
  onPageChange,
  mode,
  cropBox,
  onCropChange,
  annotations = [],
  activeAnnotTool = 'highlight',
  activeAnnotColor = '#EF4444',
  activeAnnotText = 'REVIEWED',
  pendingImage = null,
  onAddAnnotation,
  sigPreviewUrl,
  sigNormBox,
  onSigBoxChange,
  newFormFields = [],
  activeFormKind = 'text',
  activeFormName = 'Field_1',
  onAddFormField,
  redactBoxes = [],
  onAddRedactBox,
}) => {
  const [pageDataUrl, setPageDataUrl] = useState<string | null>(null);
  const [aspect, setAspect] = useState<number>(595 / 842);
  const [dragStart, setDragStart] = useState<{ x: number; y: number } | null>(null);
  const [dragCurr, setDragCurr] = useState<{ x: number; y: number } | null>(null);
  const [inkPoints, setInkPoints] = useState<Array<{ x: number; y: number }>>([]);
  const stageRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const res = await renderPdfPageToCanvas(pdfBytes, pageNumber, 720);
        if (!active) return;
        setPageDataUrl(res.canvas.toDataURL('image/png'));
        setAspect(res.canvas.width / Math.max(1, res.canvas.height));
      } catch {
        // ignore transient errors
      }
    })();
    return () => {
      active = false;
    };
  }, [pdfBytes, pageNumber]);

  const toNorm = (clientX: number, clientY: number) => {
    const el = stageRef.current;
    if (!el) return { x: 0, y: 0 };
    const rect = el.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width))),
      y: Math.max(0, Math.min(1, (clientY - rect.top) / Math.max(1, rect.height))),
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const pt = toNorm(e.clientX, e.clientY);
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragStart(pt);
    setDragCurr(pt);
    if (mode === 'annotate' && activeAnnotTool === 'ink') {
      setInkPoints([pt]);
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragStart) return;
    const pt = toNorm(e.clientX, e.clientY);
    setDragCurr(pt);
    if (mode === 'annotate' && activeAnnotTool === 'ink') {
      setInkPoints((prev) => [...prev, pt]);
    }
  };

  const handlePointerUp = () => {
    if (!dragStart || !dragCurr) return;
    const x = Math.min(dragStart.x, dragCurr.x);
    const y = Math.min(dragStart.y, dragCurr.y);
    const w = Math.abs(dragCurr.x - dragStart.x);
    const h = Math.abs(dragCurr.y - dragStart.y);

    if (mode === 'crop' && onCropChange) {
      if (w > 0.03 && h > 0.03) {
        onCropChange({ x, y, w, h });
      }
    } else if (mode === 'sign' && onSigBoxChange) {
      onSigBoxChange({
        x: Math.min(0.8, dragCurr.x - (sigNormBox?.w ?? 0.24) * 0.5),
        y: Math.min(0.88, dragCurr.y - (sigNormBox?.h ?? 0.08) * 0.5),
        w: w > 0.06 ? w : sigNormBox?.w ?? 0.24,
        h: h > 0.04 ? h : sigNormBox?.h ?? 0.08,
      });
    } else if (mode === 'redact' && onAddRedactBox) {
      onAddRedactBox({
        pageNumber,
        x,
        y,
        w: Math.max(0.06, w),
        h: Math.max(0.03, h),
      });
    } else if (mode === 'form-create' && onAddFormField) {
      onAddFormField({
        id: `cf-${Date.now()}`,
        pageNumber,
        kind: activeFormKind,
        name: `${activeFormName || 'Field'}_${newFormFields.length + 1}`,
        x: dragStart.x,
        y: dragStart.y,
        w: activeFormKind === 'checkbox' ? 0.04 : Math.max(0.18, w),
        h: activeFormKind === 'checkbox' ? 0.035 : Math.max(0.04, h),
      });
    } else if (mode === 'annotate' && onAddAnnotation) {
      const id = `ann-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      if (activeAnnotTool === 'text') {
        onAddAnnotation({
          id,
          pageNumber,
          type: 'text',
          x: dragStart.x,
          y: dragStart.y,
          text: activeAnnotText || 'NOTE',
          colorHex: activeAnnotColor,
          fontSize: 16,
        });
      } else if (activeAnnotTool === 'line') {
        onAddAnnotation({
          id,
          pageNumber,
          type: 'line',
          x: dragStart.x,
          y: dragStart.y,
          x2: dragCurr.x,
          y2: dragCurr.y,
          colorHex: activeAnnotColor,
        });
      } else if (activeAnnotTool === 'ink' && inkPoints.length > 1) {
        onAddAnnotation({
          id,
          pageNumber,
          type: 'ink',
          x: dragStart.x,
          y: dragStart.y,
          points: inkPoints,
          colorHex: activeAnnotColor,
        });
      } else if (activeAnnotTool === 'image' && pendingImage) {
        onAddAnnotation({
          id,
          pageNumber,
          type: 'image',
          x,
          y,
          w: Math.max(0.16, w),
          imageBytes: pendingImage.bytes,
          imageMime: pendingImage.mime,
        });
      } else if (activeAnnotTool === 'highlight' || activeAnnotTool === 'rect') {
        onAddAnnotation({
          id,
          pageNumber,
          type: activeAnnotTool,
          x,
          y,
          w: Math.max(0.08, w),
          h: Math.max(0.03, h),
          colorHex: activeAnnotColor,
        });
      }
    }

    setDragStart(null);
    setDragCurr(null);
    setInkPoints([]);
  };

  const pageAnns = annotations.filter((a) => a.pageNumber === pageNumber);
  const pageForms = newFormFields.filter((f) => f.pageNumber === pageNumber);
  const pageRedacts = redactBoxes.filter((r) => r.pageNumber === pageNumber);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          borderBottom: '1px solid var(--border-subtle)',
          paddingBottom: 8,
        }}
      >
        <span className="font-mono" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
          {mode === 'crop' && 'DRAG OVER PAGE TO DEFINE CROP BOX'}
          {mode === 'annotate' && `CLICK OR DRAG TO PLACE ${activeAnnotTool.toUpperCase()}`}
          {mode === 'sign' && 'CLICK OR DRAG ON PAGE TO POSITION SIGNATURE'}
          {mode === 'form-create' && `CLICK / DRAG TO PLACE ${activeFormKind.toUpperCase()} FIELD`}
          {mode === 'redact' && 'DRAG BOXES OVER SENSITIVE AREAS FOR PERMANENT REDACTION'}
        </span>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button
            type="button"
            className="os-nav-btn"
            disabled={pageNumber <= 1}
            onClick={() => onPageChange(Math.max(1, pageNumber - 1))}
          >
            PREV
          </button>
          <span className="font-mono" style={{ fontSize: 11 }}>
            PAGE {pageNumber} / {totalPages}
          </span>
          <button
            type="button"
            className="os-nav-btn"
            disabled={pageNumber >= totalPages}
            onClick={() => onPageChange(Math.min(totalPages, pageNumber + 1))}
          >
            NEXT
          </button>
        </div>
      </div>

      <div
        ref={stageRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        style={{
          position: 'relative',
          width: '100%',
          maxWidth: 640,
          margin: '0 auto',
          aspectRatio: String(aspect),
          border: '1px solid var(--border-hairline)',
          backgroundColor: '#111111',
          cursor: 'crosshair',
          userSelect: 'none',
          touchAction: 'none',
          overflow: 'hidden',
        }}
      >
        {pageDataUrl && (
          <img
            src={pageDataUrl}
            alt={`Page ${pageNumber} preview`}
            draggable={false}
            style={{ width: '100%', height: '100%', objectFit: 'contain' }}
          />
        )}

        {/* Active Drag Preview */}
        {dragStart && dragCurr && (
          <div
            style={{
              position: 'absolute',
              left: `${Math.min(dragStart.x, dragCurr.x) * 100}%`,
              top: `${Math.min(dragStart.y, dragCurr.y) * 100}%`,
              width: `${Math.abs(dragCurr.x - dragStart.x) * 100}%`,
              height: `${Math.abs(dragCurr.y - dragStart.y) * 100}%`,
              border: `2px dashed ${mode === 'redact' ? '#EF4444' : '#22C55E'}`,
              backgroundColor:
                mode === 'redact' ? 'rgba(239,68,68,0.22)' : 'rgba(34,197,94,0.12)',
              pointerEvents: 'none',
            }}
          />
        )}

        {/* Committed Crop Box */}
        {mode === 'crop' && cropBox && (
          <div
            style={{
              position: 'absolute',
              left: `${cropBox.x * 100}%`,
              top: `${cropBox.y * 100}%`,
              width: `${cropBox.w * 100}%`,
              height: `${cropBox.h * 100}%`,
              border: '2px solid #22C55E',
              boxShadow: '0 0 0 9999px rgba(0, 0, 0, 0.55)',
              pointerEvents: 'none',
            }}
          />
        )}

        {/* Signature Box */}
        {mode === 'sign' && sigNormBox && (
          <div
            style={{
              position: 'absolute',
              left: `${sigNormBox.x * 100}%`,
              top: `${sigNormBox.y * 100}%`,
              width: `${sigNormBox.w * 100}%`,
              height: `${sigNormBox.h * 100}%`,
              border: '1.5px solid #22C55E',
              backgroundColor: 'rgba(255,255,255,0.85)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              pointerEvents: 'none',
            }}
          >
            {sigPreviewUrl ? (
              <img
                src={sigPreviewUrl}
                alt="Signature"
                style={{ maxWidth: '94%', maxHeight: '90%', objectFit: 'contain' }}
              />
            ) : (
              <span className="font-mono" style={{ fontSize: 10, color: '#000' }}>
                SIGNATURE BOX
              </span>
            )}
          </div>
        )}

        {/* Placed Redaction Boxes */}
        {mode === 'redact' &&
          pageRedacts.map((box, i) => (
            <div
              key={i}
              style={{
                position: 'absolute',
                left: `${box.x * 100}%`,
                top: `${box.y * 100}%`,
                width: `${box.w * 100}%`,
                height: `${box.h * 100}%`,
                backgroundColor: 'rgba(239, 68, 68, 0.8)',
                border: '1px solid #EF4444',
                pointerEvents: 'none',
              }}
            />
          ))}

        {/* New Form Fields Preview */}
        {mode === 'form-create' &&
          pageForms.map((f) => (
            <div
              key={f.id}
              className="font-mono"
              style={{
                position: 'absolute',
                left: `${f.x * 100}%`,
                top: `${f.y * 100}%`,
                width: `${f.w * 100}%`,
                height: `${f.h * 100}%`,
                border: '1.5px solid #22C55E',
                backgroundColor: 'rgba(34, 197, 94, 0.14)',
                color: '#000000',
                fontSize: 10,
                padding: '2px 4px',
                pointerEvents: 'none',
              }}
            >
              {f.kind === 'checkbox' ? '[x]' : f.name}
            </div>
          ))}

        {/* Placed Annotations */}
        {mode === 'annotate' &&
          pageAnns.map((ann) => {
            if (ann.type === 'text') {
              return (
                <div
                  key={ann.id}
                  style={{
                    position: 'absolute',
                    left: `${ann.x * 100}%`,
                    top: `${ann.y * 100}%`,
                    color: ann.colorHex || '#111111',
                    fontWeight: 700,
                    fontSize: 13,
                    pointerEvents: 'none',
                  }}
                >
                  {ann.text}
                </div>
              );
            }
            if (ann.type === 'highlight' || ann.type === 'rect') {
              return (
                <div
                  key={ann.id}
                  style={{
                    position: 'absolute',
                    left: `${ann.x * 100}%`,
                    top: `${ann.y * 100}%`,
                    width: `${(ann.w ?? 0.16) * 100}%`,
                    height: `${(ann.h ?? 0.04) * 100}%`,
                    backgroundColor:
                      ann.type === 'highlight' ? `${ann.colorHex || '#f59e0b'}55` : 'transparent',
                    border:
                      ann.type === 'rect' ? `2px solid ${ann.colorHex || '#111111'}` : 'none',
                    pointerEvents: 'none',
                  }}
                />
              );
            }
            return null;
          })}
      </div>
    </div>
  );
};
