import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  TOOL_CATEGORIES,
  TOOLS_CATALOG,
  ToolCategory,
  ToolDefinition,
} from '../data/tools';
import { wakeNodeOnDemand } from '../lib/nodeEndpoints';
import { ToolIcon } from '../components/ToolIcon';

export const HubPage: React.FC = () => {
  const [activeCat, setActiveCat] = useState<'ALL' | ToolCategory>('ALL');

  const filteredTools = useMemo(() => {
    if (activeCat === 'ALL') return TOOLS_CATALOG;
    return TOOLS_CATALOG.filter((t) => t.category === activeCat);
  }, [activeCat]);

  const handleCardHover = (tool: ToolDefinition) => {
    if (tool.node === 'core' || tool.node === 'office' || tool.node === 'ocr') {
      void wakeNodeOnDemand(tool.node);
    }
  };

  return (
    <main className="os-container" style={{ paddingTop: 28, paddingBottom: 64 }}>
      {/* Calm Aerospace Strip */}
      <section
        className="os-panel"
        style={{
          padding: '24px 26px',
          marginBottom: 24,
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 18,
          backgroundColor: '#040404',
        }}
      >
        <div>
          <div
            className="font-mono"
            style={{
              fontSize: 10.5,
              letterSpacing: '0.16em',
              color: 'var(--text-secondary)',
              marginBottom: 8,
              display: 'flex',
              alignItems: 'center',
              gap: 8,
            }}
          >
            <span className="status-dot status-dot--nominal" />
            <span>DECKTEXT OS // ZERO-BLOAT DOCUMENT &amp; IMAGE OPERATING SUITE</span>
          </div>
          <h1 className="font-display" style={{ margin: 0, fontSize: 'clamp(30px, 4vw, 46px)', fontWeight: 700 }}>
            COMMAND HUB
          </h1>
          <p style={{ margin: '6px 0 0', fontSize: 14, color: 'var(--text-secondary)', maxWidth: '64ch' }}>
            20+ zero-upload browser tools run instantly in WASM/Canvas; heavy Office, OCR, and redaction workloads wake isolated Render containers strictly on demand.
          </p>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
          <Link to="/workflows" className="btn-spacex btn-spacex--sm">
            <span>WORKFLOW PIPELINES →</span>
          </Link>
          <Link to="/tool/decktext" className="btn-spacex btn-spacex--sm btn-spacex--ghost">
            <span>LAUNCH DECKTEXT</span>
          </Link>
        </div>
      </section>

      {/* Clean Category Filter Tabs */}
      <section aria-label="Tool categories" style={{ marginBottom: 20 }}>
        <div className="os-tabs" role="tablist">
          {TOOL_CATEGORIES.map((cat) => (
            <button
              key={cat}
              type="button"
              role="tab"
              aria-selected={activeCat === cat}
              onClick={() => setActiveCat(cat)}
              className={`os-tab ${activeCat === cat ? 'is-active' : ''}`}
            >
              {cat}
            </button>
          ))}
        </div>
      </section>

      {/* Minimalist Tool Grid */}
      <section aria-label="Available tools">
        <div className="os-tool-grid">
          {filteredTools.map((tool) => (
            <Link
              key={tool.slug}
              to={`/tool/${tool.slug}`}
              className="os-card"
              onMouseEnter={() => handleCardHover(tool)}
              onFocus={() => handleCardHover(tool)}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                }}
              >
                <span
                  style={{
                    width: 34,
                    height: 34,
                    border: '1px solid var(--border-hairline)',
                    backgroundColor: '#000000',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <ToolIcon name={tool.iconName} size={17} />
                </span>
                <span className="os-card-badge">
                  <span
                    className={`status-dot ${
                      tool.node === 'local'
                        ? 'status-dot--nominal'
                        : tool.node === 'gemini'
                        ? 'status-dot--waking'
                        : ''
                    }`}
                  />
                  <span>{tool.badge}</span>
                </span>
              </div>

              <div>
                <h2
                  className="font-display"
                  style={{ margin: '0 0 6px', fontSize: 20, fontWeight: 700, letterSpacing: '0.1em' }}
                >
                  {tool.name}
                </h2>
                <p style={{ margin: 0, fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                  {tool.description}
                </p>
              </div>
            </Link>
          ))}
        </div>
      </section>
    </main>
  );
};
