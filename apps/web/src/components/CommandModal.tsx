import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Search, X } from 'lucide-react';
import { TOOLS_CATALOG } from '../data/tools';

interface CommandModalProps {
  open: boolean;
  onClose: () => void;
}

export const CommandModal: React.FC<CommandModalProps> = ({ open, onClose }) => {
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const navigate = useNavigate();

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    const extra = [
      {
        slug: '__workflows',
        name: 'CUSTOM WORKFLOW PIPELINES',
        category: 'PIPELINE BUILDER',
        badge: 'LOCAL // ZERO UPLOAD',
        route: '/workflows',
        description: 'Chain Merge, Remove Pages, Rotate, Watermark, and Numbering in-memory.',
      },
      {
        slug: '__api',
        name: 'DEVELOPER API & WEBHOOK DOCS',
        category: 'API REFERENCE',
        badge: '3 RENDER NODES',
        route: '/api-docs',
        description: 'Copy curl, Python, JS, and Zapier snippets for core, office, and ocr APIs.',
      },
    ];

    const list = [
      ...TOOLS_CATALOG.map((t) => ({
        slug: t.slug,
        name: t.name,
        category: t.category,
        badge: t.badge,
        route: `/tool/${t.slug}`,
        description: t.description,
      })),
      ...extra,
    ];

    if (!q) return list.slice(0, 12);
    return list
      .filter(
        (item) =>
          item.name.toLowerCase().includes(q) ||
          item.category.toLowerCase().includes(q) ||
          item.description.toLowerCase().includes(q) ||
          item.slug.toLowerCase().includes(q)
      )
      .slice(0, 14);
  }, [query]);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIdx(0);
      window.setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [open]);

  if (!open) return null;

  const go = (route: string) => {
    onClose();
    navigate(route);
  };

  return (
    <div
      className="os-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Command Search"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="os-modal" style={{ padding: 0 }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            padding: '12px 16px',
            borderBottom: '1px solid var(--border-hairline)',
            backgroundColor: '#000000',
          }}
        >
          <Search size={15} color="#9A9A9A" />
          <input
            ref={inputRef}
            id="command-search-input"
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIdx(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') onClose();
              else if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActiveIdx((prev) => Math.min(matches.length - 1, prev + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActiveIdx((prev) => Math.max(0, prev - 1));
              } else if (e.key === 'Enter' && matches[activeIdx]) {
                e.preventDefault();
                go(matches[activeIdx].route);
              }
            }}
            placeholder="TYPE TOOL NAME, PDF ACTION, IMAGE TASK, OR AI COMMAND..."
            style={{
              flex: 1,
              background: 'transparent',
              border: 0,
              outline: 'none',
              fontFamily: 'var(--font-mono)',
              fontSize: 12.5,
              letterSpacing: '0.06em',
              color: '#FFFFFF',
            }}
          />
          <button
            type="button"
            onClick={onClose}
            className="os-nav-btn"
            style={{ padding: '4px 8px' }}
            aria-label="Close command search"
          >
            <X size={13} />
          </button>
        </div>

        <div className="os-scroll" style={{ maxHeight: 420 }}>
          {matches.length === 0 ? (
            <div
              className="font-mono"
              style={{ padding: 24, fontSize: 12, color: 'var(--text-secondary)' }}
            >
              NO MATCHING COMMANDS FOUND FOR &ldquo;{query}&rdquo;.
            </div>
          ) : (
            matches.map((item, idx) => (
              <button
                key={item.slug}
                type="button"
                onClick={() => go(item.route)}
                style={{
                  width: '100%',
                  textAlign: 'left',
                  padding: '12px 16px',
                  border: 0,
                  borderBottom: '1px solid var(--border-subtle)',
                  backgroundColor:
                    idx === activeIdx ? 'var(--bg-elevated)' : 'var(--bg-surface)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                  cursor: 'pointer',
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div
                    className="font-display"
                    style={{ fontSize: 16, fontWeight: 700, color: '#FFFFFF' }}
                  >
                    {item.name}
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
                    {item.description}
                  </div>
                </div>
                <span className="os-card-badge" style={{ flexShrink: 0 }}>
                  {item.badge}
                </span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
