import React, { useEffect, useRef, useState } from 'react';
import { UploadCloud } from 'lucide-react';

interface SignaturePadPanelProps {
  signerName: string;
  onSignerNameChange: (name: string) => void;
  onSignatureReady: (pngBytes: Uint8Array, previewUrl: string) => void;
}

export const SignaturePadPanel: React.FC<SignaturePadPanelProps> = ({
  signerName,
  onSignerNameChange,
  onSignatureReady,
}) => {
  const [tab, setTab] = useState<'draw' | 'type' | 'upload'>('type');
  const [typedText, setTypedText] = useState(signerName || 'Parth Aishpunani');
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawingRef = useRef(false);

  const exportCanvas = (canvas: HTMLCanvasElement) => {
    canvas.toBlob((blob) => {
      if (!blob) return;
      void blob.arrayBuffer().then((ab) => {
        const bytes = new Uint8Array(ab);
        const url = URL.createObjectURL(blob);
        onSignatureReady(bytes, url);
      });
    }, 'image/png');
  };

  useEffect(() => {
    if (tab !== 'type') return;
    const c = document.createElement('canvas');
    c.width = 480;
    c.height = 140;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.fillStyle = '#000000';
    ctx.font = 'italic 48px Georgia, "Times New Roman", serif';
    ctx.textBaseline = 'middle';
    ctx.fillText(typedText.trim() || 'Signature', 22, 68);
    ctx.strokeStyle = '#000000';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(22, 108);
    ctx.lineTo(440, 108);
    ctx.stroke();
    exportCanvas(c);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, typedText]);

  const clearDraw = () => {
    const c = canvasRef.current;
    if (!c) return;
    const ctx = c.getContext('2d');
    ctx?.clearRect(0, 0, c.width, c.height);
  };

  return (
    <div className="os-panel" style={{ padding: 14, backgroundColor: '#000000' }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 12 }}>
        {(['type', 'draw', 'upload'] as const).map((mode) => (
          <button
            key={mode}
            type="button"
            className={`os-tab ${tab === mode ? 'is-active' : ''}`}
            onClick={() => setTab(mode)}
          >
            {mode === 'type' ? 'TYPE SIGNATURE' : mode === 'draw' ? 'DRAW SIGNATURE' : 'UPLOAD PNG'}
          </button>
        ))}
      </div>

      <div style={{ marginBottom: 10 }}>
        <label className="os-label">SIGNER IDENTITY (FOR INTEGRITY CERTIFICATE)</label>
        <input
          type="text"
          className="os-input font-mono"
          value={signerName}
          onChange={(e) => onSignerNameChange(e.target.value)}
        />
      </div>

      {tab === 'type' && (
        <div>
          <label className="os-label">SIGNATURE SCRIPT</label>
          <input
            type="text"
            className="os-input"
            value={typedText}
            onChange={(e) => setTypedText(e.target.value)}
            style={{ fontStyle: 'italic', fontFamily: 'Georgia, serif', fontSize: 18 }}
          />
        </div>
      )}

      {tab === 'draw' && (
        <div>
          <canvas
            ref={canvasRef}
            width={460}
            height={130}
            style={{
              width: '100%',
              backgroundColor: '#FFFFFF',
              border: '1px solid var(--border-hairline)',
              touchAction: 'none',
              cursor: 'crosshair',
            }}
            onPointerDown={(e) => {
              const c = canvasRef.current;
              if (!c) return;
              const rect = c.getBoundingClientRect();
              const x = ((e.clientX - rect.left) * c.width) / rect.width;
              const y = ((e.clientY - rect.top) * c.height) / rect.height;
              const ctx = c.getContext('2d');
              if (!ctx) return;
              ctx.strokeStyle = '#000000';
              ctx.lineWidth = 3;
              ctx.lineCap = 'round';
              ctx.beginPath();
              ctx.moveTo(x, y);
              drawingRef.current = true;
            }}
            onPointerMove={(e) => {
              if (!drawingRef.current || !canvasRef.current) return;
              const c = canvasRef.current;
              const rect = c.getBoundingClientRect();
              const x = ((e.clientX - rect.left) * c.width) / rect.width;
              const y = ((e.clientY - rect.top) * c.height) / rect.height;
              const ctx = c.getContext('2d');
              if (!ctx) return;
              ctx.lineTo(x, y);
              ctx.stroke();
            }}
            onPointerUp={() => {
              if (!drawingRef.current || !canvasRef.current) return;
              drawingRef.current = false;
              exportCanvas(canvasRef.current);
            }}
          />
          <button
            type="button"
            className="os-nav-btn"
            style={{ marginTop: 8 }}
            onClick={clearDraw}
          >
            CLEAR PAD
          </button>
        </div>
      )}

      {tab === 'upload' && (
        <label className="os-dropzone" style={{ display: 'block' }}>
          <input
            type="file"
            accept="image/png"
            style={{ display: 'none' }}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              void file.arrayBuffer().then((ab) => {
                onSignatureReady(new Uint8Array(ab), URL.createObjectURL(file));
              });
            }}
          />
          <UploadCloud size={18} style={{ margin: '0 auto 6px' }} />
          <div className="font-mono" style={{ fontSize: 11 }}>
            SELECT TRANSPARENT .PNG SIGNATURE
          </div>
        </label>
      )}
    </div>
  );
};
