import React, { useEffect, useMemo, useState } from 'react';
import DiffMatchPatch from 'diff-match-patch';
import { extractPdfTextPages, renderPdfPageToCanvas } from '../../lib/pdfJsHelper';
import { buildPixelDiffCanvas } from '../../lib/deckImgEngine';

interface CompareStageViewProps {
  bytesA: Uint8Array;
  bytesB: Uint8Array;
  nameA: string;
  nameB: string;
}

export const CompareStageView: React.FC<CompareStageViewProps> = ({
  bytesA,
  bytesB,
  nameA,
  nameB,
}) => {
  const [viewMode, setViewMode] = useState<'text' | 'visual'>('text');
  const [showOverlayDiff, setShowOverlayDiff] = useState(true);
  const [pageNumber, setPageNumber] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [textA, setTextA] = useState('');
  const [textB, setTextB] = useState('');
  const [imgA, setImgA] = useState<string>('');
  const [imgB, setImgB] = useState<string>('');
  const [imgDiff, setImgDiff] = useState<string>('');

  useEffect(() => {
    let active = true;
    void (async () => {
      const [pagesA, pagesB] = await Promise.all([
        extractPdfTextPages(bytesA),
        extractPdfTextPages(bytesB),
      ]);
      if (!active) return;
      setTotalPages(Math.max(pagesA.length, pagesB.length, 1));
      setTextA(pagesA.map((p) => `--- PAGE ${p.pageNumber} ---\n${p.text}`).join('\n\n'));
      setTextB(pagesB.map((p) => `--- PAGE ${p.pageNumber} ---\n${p.text}`).join('\n\n'));
    })();
    return () => {
      active = false;
    };
  }, [bytesA, bytesB]);

  useEffect(() => {
    if (viewMode !== 'visual') return;
    let active = true;
    void (async () => {
      const [resA, resB] = await Promise.all([
        renderPdfPageToCanvas(bytesA, pageNumber, 460),
        renderPdfPageToCanvas(bytesB, pageNumber, 460),
      ]);
      if (!active) return;
      setImgA(resA.canvas.toDataURL('image/png'));
      setImgB(resB.canvas.toDataURL('image/png'));
      const diffCanvas = buildPixelDiffCanvas(resA.canvas, resB.canvas);
      setImgDiff(diffCanvas.toDataURL('image/png'));
    })();
    return () => {
      active = false;
    };
  }, [bytesA, bytesB, pageNumber, viewMode]);

  const diffs = useMemo(() => {
    const dmp = new DiffMatchPatch();
    const d = dmp.diff_main(textA, textB);
    dmp.diff_cleanupSemantic(d);
    return d;
  }, [textA, textB]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
        }}
      >
        <div style={{ display: 'flex', gap: 6 }}>
          <button
            type="button"
            className={`os-tab ${viewMode === 'text' ? 'is-active' : ''}`}
            onClick={() => setViewMode('text')}
          >
            TEXT DIFF
          </button>
          <button
            type="button"
            className={`os-tab ${viewMode === 'visual' ? 'is-active' : ''}`}
            onClick={() => setViewMode('visual')}
          >
            VISUAL OVERLAY DIFF
          </button>
        </div>

        {viewMode === 'visual' && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button
              type="button"
              className="os-nav-btn"
              onClick={() => setShowOverlayDiff((v) => !v)}
            >
              PIXEL DIFF: {showOverlayDiff ? 'ON' : 'SIDE-BY-SIDE'}
            </button>
            <button
              type="button"
              className="os-nav-btn"
              disabled={pageNumber <= 1}
              onClick={() => setPageNumber((p) => Math.max(1, p - 1))}
            >
              PREV
            </button>
            <span className="font-mono" style={{ fontSize: 11 }}>
              P{pageNumber}/{totalPages}
            </span>
            <button
              type="button"
              className="os-nav-btn"
              disabled={pageNumber >= totalPages}
              onClick={() => setPageNumber((p) => Math.min(totalPages, p + 1))}
            >
              NEXT
            </button>
          </div>
        )}
      </div>

      {viewMode === 'text' ? (
        <div
          className="os-scroll font-mono"
          style={{
            border: '1px solid var(--border-hairline)',
            backgroundColor: '#000000',
            padding: 16,
            maxHeight: 500,
            fontSize: 12,
            lineHeight: 1.65,
            whiteSpace: 'pre-wrap',
          }}
        >
          {diffs.map(([op, chunk], idx) => (
            <span
              key={idx}
              style={{
                backgroundColor:
                  op === 1
                    ? 'rgba(34, 197, 94, 0.22)'
                    : op === -1
                    ? 'rgba(239, 68, 68, 0.25)'
                    : 'transparent',
                color:
                  op === 1 ? '#86EFAC' : op === -1 ? '#FCA5A5' : '#D4D4D4',
                textDecoration: op === -1 ? 'line-through' : 'none',
              }}
            >
              {chunk}
            </span>
          ))}
        </div>
      ) : (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: showOverlayDiff
              ? 'minmax(0, 1fr)'
              : 'repeat(2, minmax(0, 1fr))',
            gap: 12,
          }}
        >
          {showOverlayDiff ? (
            <div style={{ border: '1px solid var(--border-hairline)', backgroundColor: '#000' }}>
              <div className="os-label" style={{ padding: '8px 12px', margin: 0 }}>
                PIXEL DIFFERENCE MAP ({nameA} vs {nameB}) — RED = CHANGED PIXELS
              </div>
              {imgDiff && <img src={imgDiff} alt="Pixel diff map" style={{ width: '100%' }} />}
            </div>
          ) : (
            <>
              <div style={{ border: '1px solid var(--border-hairline)', backgroundColor: '#000' }}>
                <div className="os-label" style={{ padding: '8px 10px', margin: 0 }}>
                  A // {nameA}
                </div>
                {imgA && <img src={imgA} alt="Document A" style={{ width: '100%' }} />}
              </div>
              <div style={{ border: '1px solid var(--border-hairline)', backgroundColor: '#000' }}>
                <div className="os-label" style={{ padding: '8px 10px', margin: 0 }}>
                  B // {nameB}
                </div>
                {imgB && <img src={imgB} alt="Document B" style={{ width: '100%' }} />}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
};
