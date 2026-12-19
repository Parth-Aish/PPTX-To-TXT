import React, { useState } from 'react';
import { RefreshCw, Server, X } from 'lucide-react';
import {
  NodeEndpoints,
  NodeHealthStatus,
  getDefaultNodeEndpoints,
  getNodeEndpoints,
  resetNodeEndpoints,
  saveNodeEndpoints,
  wakeNodeOnDemand,
} from '../lib/nodeEndpoints';

interface NodeSettingsModalProps {
  open: boolean;
  onClose: () => void;
}

export const NodeSettingsModal: React.FC<NodeSettingsModalProps> = ({ open, onClose }) => {
  const [eps, setEps] = useState<NodeEndpoints>(getNodeEndpoints());
  const [savedFlag, setSavedFlag] = useState(false);
  const [statuses, setStatuses] = useState<Record<'core' | 'office' | 'ocr', NodeHealthStatus>>({
    core: { state: 'standby' },
    office: { state: 'standby' },
    ocr: { state: 'standby' },
  });

  if (!open) return null;

  const handleSave = () => {
    saveNodeEndpoints(eps);
    setSavedFlag(true);
    window.setTimeout(() => setSavedFlag(false), 1800);
  };

  const handleReset = () => {
    const def = resetNodeEndpoints();
    setEps(def);
    setSavedFlag(true);
    window.setTimeout(() => setSavedFlag(false), 1800);
  };

  const handlePing = async (node: 'core' | 'office' | 'ocr') => {
    saveNodeEndpoints(eps);
    await wakeNodeOnDemand(node, (st) =>
      setStatuses((prev) => ({
        ...prev,
        [node]: st,
      }))
    );
  };

  const rows: Array<{
    key: 'core' | 'office' | 'ocr';
    title: string;
    subtitle: string;
  }> = [
    { key: 'core', title: 'NODE 01 // CORE-API', subtitle: 'DeckText, Compress, Repair, Protect, Redact, Conversions (~120 MB RAM)' },
    { key: 'office', title: 'NODE 02 // OFFICE-API', subtitle: 'LibreOffice & WeasyPrint HTML/Office -> PDF (512 MB Guarded)' },
    { key: 'ocr', title: 'NODE 03 // OCR-API', subtitle: 'OCRmyPDF + Tesseract English/Hindi (512 MB Guarded)' },
  ];

  const envDefaults = getDefaultNodeEndpoints();

  return (
    <div
      className="os-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Node Endpoint Configuration"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="os-modal">
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '16px 20px',
            borderBottom: '1px solid var(--border-hairline)',
            backgroundColor: '#000000',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <Server size={16} />
            <h2 className="font-display" style={{ margin: 0, fontSize: 20, fontWeight: 700 }}>
              RENDER NODE ENDPOINTS
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="os-nav-btn"
            aria-label="Close node settings"
          >
            <X size={14} />
          </button>
        </div>

        <div style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 16 }}>
          <p style={{ margin: 0, fontSize: 13, color: 'var(--text-secondary)' }}>
            Point each Render microservice to local ports (<code className="font-mono">127.0.0.1:8001–8003</code>) or your deployed <code className="font-mono">.onrender.com</code> URLs without rebuilding. Homepage never wakes nodes automatically; pings trigger only on hover/tool open.
          </p>

          {rows.map((r) => {
            const st = statuses[r.key];
            return (
              <div key={r.key} className="os-panel" style={{ padding: 14, backgroundColor: '#000000' }}>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    marginBottom: 8,
                    gap: 8,
                  }}
                >
                  <div>
                    <div className="font-mono" style={{ fontSize: 11, fontWeight: 700 }}>
                      {r.title}
                    </div>
                    <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>{r.subtitle}</div>
                  </div>
                  <button
                    type="button"
                    className="os-nav-btn"
                    onClick={() => void handlePing(r.key)}
                  >
                    <RefreshCw size={12} />
                    <span>PING /HEALTH</span>
                  </button>
                </div>

                <input
                  type="url"
                  className="os-input font-mono"
                  value={eps[r.key]}
                  placeholder={envDefaults[r.key]}
                  onChange={(e) => setEps((prev) => ({ ...prev, [r.key]: e.target.value }))}
                />

                <div style={{ marginTop: 8 }}>
                  <span
                    className={`status-pill ${
                      st.state === 'nominal'
                        ? 'is-nominal'
                        : st.state === 'waking'
                        ? 'is-waking'
                        : st.state === 'error'
                        ? 'is-alert'
                        : ''
                    }`}
                  >
                    <span
                      className={`status-dot ${
                        st.state === 'nominal'
                          ? 'status-dot--nominal'
                          : st.state === 'waking'
                          ? 'status-dot--waking'
                          : st.state === 'error'
                          ? 'status-dot--alert'
                          : ''
                      }`}
                    />
                    <span>
                      {st.state === 'nominal'
                        ? `NODE NOMINAL${st.ramMb ? ` (${st.ramMb} MB RAM)` : ''}`
                        : st.state === 'waking'
                        ? 'IGNITING CONTAINER (~30s)...'
                        : st.state === 'error'
                        ? `UNREACHABLE: ${st.detail || 'OFFLINE'}`
                        : 'NODE STANDBY'}
                    </span>
                  </span>
                </div>
              </div>
            );
          })}

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, justifyContent: 'space-between' }}>
            <button type="button" className="btn-spacex" onClick={handleSave}>
              <span>{savedFlag ? 'SAVED TO LOCALSTORAGE' : 'SAVE ENDPOINTS'}</span>
            </button>
            <button type="button" className="btn-spacex btn-spacex--ghost" onClick={handleReset}>
              <span>RESET TO ENV DEFAULTS</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
