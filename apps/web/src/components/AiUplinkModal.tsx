import React, { useState } from 'react';
import { ExternalLink, KeyRound, ShieldAlert, Trash2, X } from 'lucide-react';
import {
  GeminiConfig,
  GeminiModelId,
  KeyStorageMode,
  saveGeminiConfig,
  verifyGeminiUplink,
  wipeGeminiConfig,
} from '../lib/geminiClient';

interface AiUplinkModalProps {
  open: boolean;
  config: GeminiConfig;
  onClose: () => void;
  onConfigUpdated: (cfg: GeminiConfig) => void;
}

export const AiUplinkModal: React.FC<AiUplinkModalProps> = ({
  open,
  config,
  onClose,
  onConfigUpdated,
}) => {
  const [apiKey, setApiKey] = useState(config.apiKey);
  const [model, setModel] = useState<GeminiModelId>(config.model);
  const [storageMode, setStorageMode] = useState<KeyStorageMode>(config.storageMode);
  const [verifying, setVerifying] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  if (!open) return null;

  const isActive = Boolean(config.apiKey && config.verified);

  const handleVerify = async () => {
    setErrorMsg(null);
    setStatusMsg(null);
    if (!apiKey.trim()) {
      setErrorMsg('Paste your Google AI Studio key (AIza...) before verifying.');
      return;
    }
    setVerifying(true);
    try {
      const reply = await verifyGeminiUplink(apiKey.trim(), model);
      const nextCfg: GeminiConfig = {
        apiKey: apiKey.trim(),
        model,
        storageMode,
        verified: true,
      };
      saveGeminiConfig(nextCfg);
      onConfigUpdated(nextCfg);
      setStatusMsg(`GEMINI UPLINK ACTIVE (${reply.slice(0, 24)})`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Verification failed.');
    } finally {
      setVerifying(false);
    }
  };

  const handleWipe = () => {
    wipeGeminiConfig();
    const empty: GeminiConfig = {
      apiKey: '',
      model: 'gemini-2.5-flash',
      storageMode: 'session',
      verified: false,
    };
    setApiKey('');
    setModel('gemini-2.5-flash');
    setStatusMsg(null);
    setErrorMsg(null);
    onConfigUpdated(empty);
  };

  return (
    <div
      className="os-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="BYOK Gemini AI Uplink"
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
            <KeyRound size={16} />
            <h2 className="font-display" style={{ margin: 0, fontSize: 20, fontWeight: 700 }}>
              BYOK GEMINI AI UPLINK
            </h2>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span className={`status-pill ${isActive ? 'is-nominal' : ''}`}>
              <span
                className={`status-dot ${isActive ? 'status-dot--nominal' : ''}`}
                aria-hidden="true"
              />
              <span>{isActive ? 'GEMINI UPLINK ACTIVE' : 'STANDBY'}</span>
            </span>
            <button
              type="button"
              onClick={onClose}
              className="os-nav-btn"
              aria-label="Close AI Uplink Modal"
            >
              <X size={14} />
            </button>
          </div>
        </div>

        <div style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 16 }}>
          {/* 4-Step Guided Onboarding Checklist */}
          <div className="os-panel" style={{ padding: 14, backgroundColor: '#000000' }}>
            <div className="os-label" style={{ marginBottom: 10 }}>
              4-STEP FREE GEMINI SETUP ($0 SERVER COST // ZERO KEY EXPOSURE)
            </div>
            <ol
              style={{
                margin: 0,
                paddingLeft: 18,
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
                fontSize: 13,
                color: '#E5E5E5',
              }}
            >
              <li>
                Click{' '}
                <a
                  href="https://aistudio.google.com/apikey"
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{
                    color: '#FFFFFF',
                    textDecoration: 'underline',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    fontWeight: 600,
                  }}
                >
                  OPEN GOOGLE AI STUDIO <ExternalLink size={12} />
                </a>{' '}
                and sign in with any Google account (no credit card required for free tier).
              </li>
              <li>
                Click <strong>Create API Key</strong> and copy your key (<code className="font-mono">AIza...</code>).
              </li>
              <li>Paste your key below and choose whether to persist or isolate it to this tab session.</li>
              <li>
                Choose a model (<code className="font-mono">gemini-2.5-flash</code> default) and click{' '}
                <strong>VERIFY UPLINK</strong>.
              </li>
            </ol>
          </div>

          {/* Step 3 Controls */}
          <div>
            <label className="os-label" htmlFor="gemini-key-input">
              GOOGLE AI STUDIO API KEY (AIza...)
            </label>
            <input
              id="gemini-key-input"
              type="password"
              className="os-input font-mono"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder="AIzaSy..."
              autoComplete="off"
            />
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
              gap: 12,
            }}
          >
            <div>
              <label className="os-label" htmlFor="gemini-storage-select">
                KEY STORAGE MODE
              </label>
              <select
                id="gemini-storage-select"
                className="os-select font-mono"
                value={storageMode}
                onChange={(e) => setStorageMode(e.target.value as KeyStorageMode)}
              >
                <option value="session">This session only (sessionStorage)</option>
                <option value="local">Remember in this browser (localStorage)</option>
              </select>
            </div>

            <div>
              <label className="os-label" htmlFor="gemini-model-select">
                MODEL SELECTION
              </label>
              <select
                id="gemini-model-select"
                className="os-select font-mono"
                value={model}
                onChange={(e) => setModel(e.target.value as GeminiModelId)}
              >
                <option value="gemini-2.5-flash">gemini-2.5-flash (Recommended)</option>
                <option value="gemini-2.5-flash-lite">
                  gemini-2.5-flash-lite (Higher free quota)
                </option>
              </select>
            </div>
          </div>

          <div
            style={{
              display: 'flex',
              alignItems: 'flex-start',
              gap: 8,
              padding: 12,
              border: '1px solid var(--border-subtle)',
              backgroundColor: '#040404',
              fontSize: 12,
              color: 'var(--text-secondary)',
            }}
          >
            <ShieldAlert size={15} style={{ flexShrink: 0, marginTop: 2 }} />
            <span>
              Your key stays strictly in your browser and talks directly to Google&apos;s API —
              DeckText servers never see or log it.
            </span>
          </div>

          {statusMsg && (
            <div className="status-pill is-nominal">
              <span className="status-dot status-dot--nominal" />
              <span>{statusMsg}</span>
            </div>
          )}

          {errorMsg && (
            <div className="status-pill is-alert">
              <span className="status-dot status-dot--alert" />
              <span>{errorMsg}</span>
            </div>
          )}

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, justifyContent: 'space-between' }}>
            <button
              type="button"
              id="verify-gemini-uplink-btn"
              className="btn-spacex"
              onClick={handleVerify}
              disabled={verifying}
            >
              <span>{verifying ? 'VERIFYING UPLINK...' : 'VERIFY UPLINK'}</span>
            </button>

            <button
              type="button"
              id="wipe-gemini-key-btn"
              className="btn-spacex btn-spacex--ghost"
              onClick={handleWipe}
            >
              <Trash2 size={14} />
              <span>DISCONNECT / WIPE KEY</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
