import React from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Download, Search, Server, Sparkles, Workflow, Code2 } from 'lucide-react';
import type { GeminiConfig } from '../lib/geminiClient';

interface HeaderProps {
  geminiConfig: GeminiConfig;
  canInstallPwa: boolean;
  onOpenCommand: () => void;
  onOpenAiModal: () => void;
  onOpenNodeSettings: () => void;
  onInstallPwa: () => void;
}

export const Header: React.FC<HeaderProps> = ({
  geminiConfig,
  canInstallPwa,
  onOpenCommand,
  onOpenAiModal,
  onOpenNodeSettings,
  onInstallPwa,
}) => {
  const location = useLocation();
  const isGeminiReady = Boolean(geminiConfig.apiKey && geminiConfig.verified);

  return (
    <header className="os-header">
      <div className="os-container os-header-inner">
        <Link to="/" className="os-brand" aria-label="DeckText OS Home">
          <svg width="26" height="26" viewBox="0 0 64 64" fill="none" aria-hidden="true">
            <rect x="4" y="4" width="56" height="56" stroke="#FFFFFF" strokeWidth="2.5" />
            <rect x="14" y="12" width="36" height="15" stroke="#FFFFFF" strokeWidth="2" />
            <rect x="29" y="30" width="6" height="6" fill="#22C55E" />
            <line x1="14" y1="41" x2="50" y2="41" stroke="#FFFFFF" strokeWidth="2.5" />
            <line x1="14" y1="48" x2="40" y2="48" stroke="#9A9A9A" strokeWidth="2" />
          </svg>
          <span className="os-brand-title">DECKTEXT OS</span>
        </Link>

        <button
          type="button"
          className="os-cmd-trigger"
          id="open-command-search-btn"
          onClick={onOpenCommand}
          aria-label="Open command search (Ctrl+K)"
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <Search size={13} />
            <span className="os-cmd-text">SEARCH 34 TOOLS...</span>
          </span>
          <span className="os-kbd">⌘K</span>
        </button>

        <nav className="os-header-actions" aria-label="Primary actions">
          <button
            type="button"
            id="open-ai-uplink-btn"
            onClick={onOpenAiModal}
            className={`os-nav-btn ${isGeminiReady ? 'is-active' : ''}`}
          >
            <span
              className={`status-dot ${isGeminiReady ? 'status-dot--nominal' : ''}`}
              aria-hidden="true"
            />
            <Sparkles size={13} />
            <span className="os-ai-full">{isGeminiReady ? 'GEMINI READY' : 'CONNECT FREE AI'}</span>
            <span className="os-ai-short">{isGeminiReady ? 'AI OK' : 'AI'}</span>
          </button>

          <Link
            to="/workflows"
            className={`os-nav-btn os-hide-mobile ${
              location.pathname === '/workflows' ? 'is-active' : ''
            }`}
          >
            <Workflow size={13} />
            <span>WORKFLOWS</span>
          </Link>

          <Link
            to="/api-docs"
            className={`os-nav-btn os-hide-mobile ${
              location.pathname === '/api-docs' ? 'is-active' : ''
            }`}
          >
            <Code2 size={13} />
            <span>API DOCS</span>
          </Link>

          <button
            type="button"
            id="open-node-settings-btn"
            onClick={onOpenNodeSettings}
            className="os-nav-btn os-hide-xs"
            title="Configure Render Microservice Endpoints"
          >
            <Server size={13} />
            <span className="os-hide-mobile">NODES</span>
          </button>

          <button
            type="button"
            id="install-pwa-btn"
            onClick={onInstallPwa}
            className="os-nav-btn os-hide-mobile"
            title={canInstallPwa ? 'Install DeckText OS as offline app' : 'PWA Install Info'}
          >
            <Download size={13} />
            <span>INSTALL APP</span>
          </button>
        </nav>
      </div>
    </header>
  );
};
