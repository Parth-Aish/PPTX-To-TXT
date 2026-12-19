import React, { useEffect, useState } from 'react';
import { BrowserRouter, Link, Route, Routes } from 'react-router-dom';
import { Header } from './components/Header';
import { CommandModal } from './components/CommandModal';
import { AiUplinkModal } from './components/AiUplinkModal';
import { NodeSettingsModal } from './components/NodeSettingsModal';
import { HubPage } from './pages/HubPage';
import { WorkbenchPage } from './pages/WorkbenchPage';
import { WorkflowsPage } from './pages/WorkflowsPage';
import { ApiDocsPage } from './pages/ApiDocsPage';
import { GeminiConfig, loadGeminiConfig } from './lib/geminiClient';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export const App: React.FC = () => {
  const [cmdOpen, setCmdOpen] = useState(false);
  const [aiModalOpen, setAiModalOpen] = useState(false);
  const [nodeModalOpen, setNodeModalOpen] = useState(false);
  const [pwaNotice, setPwaNotice] = useState<string | null>(null);
  const [geminiConfig, setGeminiConfig] = useState<GeminiConfig>(() => loadGeminiConfig());
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);

    const onGeminiChanged = () => setGeminiConfig(loadGeminiConfig());
    window.addEventListener('decktext-gemini-changed', onGeminiChanged);

    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as BeforeInstallPromptEvent);
    };
    window.addEventListener('beforeinstallprompt', onBeforeInstall);

    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('decktext-gemini-changed', onGeminiChanged);
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
    };
  }, []);

  const handleInstallPwa = async () => {
    if (installPrompt) {
      await installPrompt.prompt();
      const choice = await installPrompt.userChoice;
      if (choice.outcome === 'accepted') {
        setInstallPrompt(null);
      }
      return;
    }
    setPwaNotice(
      'Install DeckText OS: Click browser menu -> "Install DeckText OS" or "Add to Home Screen" (offline Service Worker active).'
    );
    window.setTimeout(() => setPwaNotice(null), 5000);
  };

  return (
    <BrowserRouter>
      <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column', backgroundColor: '#000000' }}>
        <Header
          geminiConfig={geminiConfig}
          canInstallPwa={Boolean(installPrompt)}
          onOpenCommand={() => setCmdOpen(true)}
          onOpenAiModal={() => setAiModalOpen(true)}
          onOpenNodeSettings={() => setNodeModalOpen(true)}
          onInstallPwa={() => void handleInstallPwa()}
        />

        {pwaNotice && (
          <div
            className="os-container"
            style={{ paddingTop: 10 }}
          >
            <div className="status-pill is-nominal" style={{ width: '100%', justifyContent: 'space-between' }}>
              <span>{pwaNotice}</span>
              <button
                type="button"
                onClick={() => setPwaNotice(null)}
                style={{ background: 'transparent', border: 0, cursor: 'pointer', color: '#FFFFFF' }}
              >
                DISMISS
              </button>
            </div>
          </div>
        )}

        <div style={{ flex: 1 }}>
          <Routes>
            <Route path="/" element={<HubPage />} />
            <Route
              path="/tool/:slug"
              element={
                <WorkbenchPage
                  geminiConfig={geminiConfig}
                  onOpenAiModal={() => setAiModalOpen(true)}
                />
              }
            />
            <Route path="/workflows" element={<WorkflowsPage />} />
            <Route path="/api-docs" element={<ApiDocsPage />} />
            <Route path="*" element={<HubPage />} />
          </Routes>
        </div>

        <footer
          style={{
            borderTop: '1px solid var(--border-hairline)',
            padding: '18px 0',
            backgroundColor: '#000000',
          }}
        >
          <div
            className="os-container font-mono"
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              fontSize: 11,
              color: 'var(--text-secondary)',
            }}
          >
            <span>DECKTEXT OS // ZERO-BLOAT AEROSPACE DOCUMENT SUITE</span>
            <div style={{ display: 'flex', gap: 16 }}>
              <Link to="/workflows">WORKFLOWS</Link>
              <Link to="/api-docs">API DOCS</Link>
              <a
                href="https://github.com/Parth-Aish/PPTX-To-TXT"
                target="_blank"
                rel="noopener noreferrer"
              >
                GITHUB
              </a>
              <button
                type="button"
                onClick={() => setNodeModalOpen(true)}
                style={{ background: 'transparent', border: 0, cursor: 'pointer', padding: 0 }}
              >
                NODE CONFIG
              </button>
            </div>
          </div>
        </footer>

        <CommandModal open={cmdOpen} onClose={() => setCmdOpen(false)} />
        <AiUplinkModal
          open={aiModalOpen}
          config={geminiConfig}
          onClose={() => setAiModalOpen(false)}
          onConfigUpdated={setGeminiConfig}
        />
        <NodeSettingsModal open={nodeModalOpen} onClose={() => setNodeModalOpen(false)} />
      </div>
    </BrowserRouter>
  );
};
export default App;
