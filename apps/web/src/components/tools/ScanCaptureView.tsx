import React, { useEffect, useRef, useState } from 'react';
import { Camera, CameraOff, Trash2 } from 'lucide-react';
import { applyScanFilterToImage } from '../../lib/deckImgEngine';

export interface ScanPageQueueItem {
  id: string;
  name: string;
  bytes: Uint8Array;
  previewUrl: string;
}

interface ScanCaptureViewProps {
  queue: ScanPageQueueItem[];
  onQueueChange: (next: ScanPageQueueItem[]) => void;
  filterMode: 'bw' | 'contrast' | 'original';
  onFilterModeChange: (m: 'bw' | 'contrast' | 'original') => void;
}

export const ScanCaptureView: React.FC<ScanCaptureViewProps> = ({
  queue,
  onQueueChange,
  filterMode,
  onFilterModeChange,
}) => {
  const [camActive, setCamActive] = useState(false);
  const [camError, setCamError] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const stopCamera = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setCamActive(false);
  };

  useEffect(() => {
    return () => stopCamera();
  }, []);

  const startCamera = async () => {
    setCamError(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setCamError('Camera API unavailable in this browser. Upload photos using the left dropzone.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment', width: { ideal: 1280 } },
        audio: false,
      });
      streamRef.current = stream;
      setCamActive(true);
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => {});
      }
    } catch (err) {
      setCamError(err instanceof Error ? err.message : 'Camera permission denied.');
    }
  };

  const captureSnapshot = async () => {
    const vid = videoRef.current;
    if (!vid || vid.readyState < 2) return;
    const c = document.createElement('canvas');
    c.width = vid.videoWidth || 1280;
    c.height = vid.videoHeight || 720;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(vid, 0, 0, c.width, c.height);
    const blob = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/jpeg', 0.92));
    if (!blob) return;
    const filtered = await applyScanFilterToImage(blob, filterMode);
    onQueueChange([
      ...queue,
      {
        id: `scan-${Date.now()}`,
        name: `Scan_Page_${queue.length + 1}.jpg`,
        bytes: filtered.bytes,
        previewUrl: filtered.previewUrl,
      },
    ]);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', gap: 6 }}>
          {(['bw', 'contrast', 'original'] as const).map((m) => (
            <button
              key={m}
              type="button"
              className={`os-tab ${filterMode === m ? 'is-active' : ''}`}
              onClick={() => onFilterModeChange(m)}
            >
              {m === 'bw' ? 'B&W SCAN' : m === 'contrast' ? 'HIGH CONTRAST' : 'ORIGINAL'}
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', gap: 6 }}>
          <button
            type="button"
            className="os-nav-btn"
            onClick={() => (camActive ? stopCamera() : void startCamera())}
          >
            {camActive ? <CameraOff size={13} /> : <Camera size={13} />}
            <span>{camActive ? 'STOP CAMERA' : 'OPEN CAMERA'}</span>
          </button>
          {camActive && (
            <button
              type="button"
              className="btn-spacex btn-spacex--sm"
              onClick={() => void captureSnapshot()}
            >
              <span>CAPTURE PAGE</span>
            </button>
          )}
        </div>
      </div>

      {camError && (
        <div className="status-pill is-alert">
          <span className="status-dot status-dot--alert" />
          <span>{camError}</span>
        </div>
      )}

      {camActive && (
        <div style={{ border: '1px solid var(--border-hairline)', backgroundColor: '#000' }}>
          <video ref={videoRef} playsInline muted style={{ width: '100%', maxHeight: 320, objectFit: 'contain' }} />
        </div>
      )}

      {queue.length === 0 ? (
        <div
          className="font-mono"
          style={{
            border: '1px solid var(--border-subtle)',
            backgroundColor: '#000',
            padding: 28,
            textAlign: 'center',
            fontSize: 12,
            color: 'var(--text-secondary)',
          }}
        >
          CAPTURE CAMERA SNAPSHOTS OR UPLOAD PAGE PHOTOS IN THE LEFT PANEL.
        </div>
      ) : (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(140px, 1fr))',
            gap: 10,
          }}
        >
          {queue.map((item, idx) => (
            <div
              key={item.id}
              style={{
                border: '1px solid var(--border-hairline)',
                backgroundColor: '#000',
                padding: 8,
              }}
            >
              <img
                src={item.previewUrl}
                alt={item.name}
                style={{ width: '100%', aspectRatio: '3/4', objectFit: 'cover', marginBottom: 6 }}
              />
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span className="font-mono" style={{ fontSize: 10 }}>
                  P{idx + 1}
                </span>
                <button
                  type="button"
                  className="os-nav-btn"
                  style={{ padding: '3px 6px' }}
                  onClick={() => onQueueChange(queue.filter((q) => q.id !== item.id))}
                >
                  <Trash2 size={11} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
