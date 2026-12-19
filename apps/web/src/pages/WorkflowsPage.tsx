import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowDown, ArrowUp, Download, Play, Plus, Save, Trash2, UploadCloud } from 'lucide-react';
import { downloadBytes, formatBytes } from '../lib/pdfJsHelper';
import { WorkflowStep, runWorkflowPipeline } from '../lib/pdfLocalEngine';

interface SavedPreset {
  id: string;
  name: string;
  steps: WorkflowStep[];
}

const PRESETS_KEY = 'decktext_os_workflow_presets_v1';

const SEEDED_PRESETS: SavedPreset[] = [
  {
    id: 'submission-pack',
    name: 'Submission Pack',
    steps: [
      { id: 's1', type: 'page-numbers', position: 'bottom-center', format: 'of' },
      { id: 's2', type: 'watermark-pdf', text: 'SUBMITTED COPY', opacity: 0.16, angle: -45 },
    ],
  },
  {
    id: 'clean-lecture-notes',
    name: 'Clean Lecture Notes',
    steps: [
      { id: 'l1', type: 'remove-pages', pagesSpec: '1' },
      { id: 'l2', type: 'page-numbers', position: 'bottom-right', format: 'page' },
    ],
  },
  {
    id: 'client-watermark',
    name: 'Client Watermark',
    steps: [
      { id: 'c1', type: 'watermark-pdf', text: 'CONFIDENTIAL // CLIENT', opacity: 0.24, angle: -45 },
      { id: 'c2', type: 'page-numbers', position: 'bottom-right', format: 'simple' },
    ],
  },
];

function loadPresets(): SavedPreset[] {
  try {
    const raw = window.localStorage.getItem(PRESETS_KEY);
    if (!raw) return SEEDED_PRESETS;
    const parsed = JSON.parse(raw) as SavedPreset[];
    return Array.isArray(parsed) && parsed.length ? parsed : SEEDED_PRESETS;
  } catch {
    return SEEDED_PRESETS;
  }
}

export const WorkflowsPage: React.FC = () => {
  const [presets, setPresets] = useState<SavedPreset[]>(() => loadPresets());
  const [activePresetId, setActivePresetId] = useState<string>(presets[0].id);
  const [presetName, setPresetName] = useState<string>(presets[0].name);
  const [steps, setSteps] = useState<WorkflowStep[]>(presets[0].steps);
  const [files, setFiles] = useState<File[]>([]);
  const [running, setRunning] = useState(false);
  const [logs, setLogs] = useState<string[]>([]);
  const [outputBytes, setOutputBytes] = useState<Uint8Array | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    window.localStorage.setItem(PRESETS_KEY, JSON.stringify(presets));
  }, [presets]);

  const selectPreset = (preset: SavedPreset) => {
    setActivePresetId(preset.id);
    setPresetName(preset.name);
    setSteps(JSON.parse(JSON.stringify(preset.steps)) as WorkflowStep[]);
    setOutputBytes(null);
    setLogs([]);
    setErrorMsg(null);
  };

  const addStep = (type: WorkflowStep['type']) => {
    const id = `step-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
    if (type === 'remove-pages') {
      setSteps((prev) => [...prev, { id, type, pagesSpec: '1' }]);
    } else if (type === 'extract-pages') {
      setSteps((prev) => [...prev, { id, type, pagesSpec: '1-2' }]);
    } else if (type === 'rotate-pdf') {
      setSteps((prev) => [...prev, { id, type, angle: 90 }]);
    } else if (type === 'page-numbers') {
      setSteps((prev) => [...prev, { id, type, position: 'bottom-right', format: 'of' }]);
    } else {
      setSteps((prev) => [...prev, { id, type: 'watermark-pdf', text: 'DRAFT', opacity: 0.22, angle: -45 }]);
    }
  };

  const moveStep = (index: number, delta: -1 | 1) => {
    setSteps((prev) => {
      const target = index + delta;
      if (target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      const [item] = copy.splice(index, 1);
      copy.splice(target, 0, item);
      return copy;
    });
  };

  const saveCurrentPreset = () => {
    const cleanName = presetName.trim() || 'Custom Workflow';
    setPresets((prev) => {
      const existing = prev.find((p) => p.id === activePresetId);
      if (existing) {
        return prev.map((p) =>
          p.id === activePresetId ? { ...p, name: cleanName, steps } : p
        );
      }
      const next: SavedPreset = { id: `preset-${Date.now()}`, name: cleanName, steps };
      setActivePresetId(next.id);
      return [...prev, next];
    });
  };

  const handleRun = async () => {
    setErrorMsg(null);
    setOutputBytes(null);
    if (!files.length) {
      setErrorMsg('Upload one or more PDF files in the left input deck first.');
      return;
    }
    setRunning(true);
    try {
      const buffers = await Promise.all(files.map(async (f) => new Uint8Array(await f.arrayBuffer())));
      const result = await runWorkflowPipeline(buffers, steps);
      setOutputBytes(result.bytes);
      setLogs(result.logs);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Pipeline execution failed.');
    } finally {
      setRunning(false);
    }
  };

  return (
    <main className="os-container" style={{ paddingTop: 24, paddingBottom: 64 }}>
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          marginBottom: 18,
        }}
      >
        <div>
          <Link to="/" className="font-mono" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
            ← BACK TO COMMAND HUB
          </Link>
          <h1 className="font-display" style={{ margin: '6px 0 0', fontSize: 34, fontWeight: 700 }}>
            CUSTOM WORKFLOW PIPELINES
          </h1>
        </div>
        <span className="status-pill is-nominal">
          <span className="status-dot status-dot--nominal" />
          <span>IN-MEMORY UINT8ARRAY CHAIN // ZERO UPLOAD</span>
        </span>
      </div>

      <div className="workbench-grid">
        {/* LEFT: Input Deck */}
        <section className="workbench-zone">
          <div className="zone-heading">
            <span>01 // INPUT PAYLOADS</span>
            <span>{files.length} FILE(S)</span>
          </div>

          <label className="os-dropzone">
            <input
              type="file"
              accept=".pdf,application/pdf"
              multiple
              style={{ display: 'none' }}
              onChange={(e) => {
                if (e.target.files) {
                  setFiles(Array.from(e.target.files));
                  setOutputBytes(null);
                }
              }}
            />
            <UploadCloud size={20} style={{ margin: '0 auto 8px' }} />
            <div className="font-mono" style={{ fontSize: 11 }}>
              UPLOAD 1+ PDF FILES
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 4 }}>
              Multiple PDFs auto-merge before Step 1 executes
            </div>
          </label>

          {files.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {files.map((f, idx) => (
                <div
                  key={`${f.name}-${idx}`}
                  className="font-mono"
                  style={{
                    border: '1px solid var(--border-hairline)',
                    backgroundColor: '#000',
                    padding: '8px 10px',
                    fontSize: 11,
                    display: 'flex',
                    justifyContent: 'space-between',
                    gap: 8,
                  }}
                >
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {idx + 1}. {f.name}
                  </span>
                  <span style={{ color: 'var(--text-secondary)' }}>{formatBytes(f.size)}</span>
                </div>
              ))}
            </div>
          )}

          <div className="zone-heading" style={{ marginTop: 8 }}>
            <span>SAVED PRESETS</span>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {presets.map((p) => (
              <button
                key={p.id}
                type="button"
                className={`os-nav-btn ${activePresetId === p.id ? 'is-active' : ''}`}
                style={{ justifyContent: 'space-between' }}
                onClick={() => selectPreset(p)}
              >
                <span>{p.name}</span>
                <span>{p.steps.length} STEPS</span>
              </button>
            ))}
          </div>
        </section>

        {/* CENTER: Visual Pipeline Sequence */}
        <section className="workbench-zone">
          <div className="zone-heading">
            <span>02 // PIPELINE SEQUENCE</span>
            <span>{steps.length} STAGE(S)</span>
          </div>

          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <input
              type="text"
              className="os-input font-mono"
              value={presetName}
              onChange={(e) => setPresetName(e.target.value)}
              placeholder="Preset name"
            />
            <button type="button" className="os-nav-btn" onClick={saveCurrentPreset}>
              <Save size={13} />
              <span>SAVE PRESET</span>
            </button>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {steps.map((step, idx) => (
              <div
                key={step.id}
                style={{
                  border: '1px solid var(--border-hairline)',
                  backgroundColor: '#000000',
                  padding: 12,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <span className="font-mono" style={{ fontSize: 11, fontWeight: 700 }}>
                    STAGE 0{idx + 1} // {step.type.toUpperCase()}
                  </span>
                  <div style={{ display: 'flex', gap: 4 }}>
                    <button type="button" className="os-nav-btn" onClick={() => moveStep(idx, -1)}>
                      <ArrowUp size={12} />
                    </button>
                    <button type="button" className="os-nav-btn" onClick={() => moveStep(idx, 1)}>
                      <ArrowDown size={12} />
                    </button>
                    <button
                      type="button"
                      className="os-nav-btn"
                      onClick={() => setSteps((prev) => prev.filter((s) => s.id !== step.id))}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>

                {(step.type === 'remove-pages' || step.type === 'extract-pages') && (
                  <div>
                    <label className="os-label">PAGE RANGE (E.G. 1-3, 5)</label>
                    <input
                      type="text"
                      className="os-input font-mono"
                      value={step.pagesSpec}
                      onChange={(e) => {
                        const val = e.target.value;
                        setSteps((prev) =>
                          prev.map((s) => (s.id === step.id ? { ...step, pagesSpec: val } : s))
                        );
                      }}
                    />
                  </div>
                )}

                {step.type === 'rotate-pdf' && (
                  <div>
                    <label className="os-label">ROTATION ANGLE</label>
                    <select
                      className="os-select font-mono"
                      value={step.angle}
                      onChange={(e) => {
                        const angle = Number(e.target.value) as 90 | 180 | 270;
                        setSteps((prev) =>
                          prev.map((s) => (s.id === step.id ? { ...step, angle } : s))
                        );
                      }}
                    >
                      <option value={90}>90° Clockwise</option>
                      <option value={180}>180° Invert</option>
                      <option value={270}>270° Counter-Clockwise</option>
                    </select>
                  </div>
                )}

                {step.type === 'page-numbers' && (
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                    <div>
                      <label className="os-label">POSITION</label>
                      <select
                        className="os-select font-mono"
                        value={step.position}
                        onChange={(e) => {
                          const pos = e.target.value as 'bottom-right' | 'bottom-center' | 'bottom-left';
                          setSteps((prev) =>
                            prev.map((s) => (s.id === step.id ? { ...s, position: pos } : s))
                          );
                        }}
                      >
                        <option value="bottom-left">Bottom Left</option>
                        <option value="bottom-center">Bottom Center</option>
                        <option value="bottom-right">Bottom Right</option>
                      </select>
                    </div>
                    <div>
                      <label className="os-label">FORMAT</label>
                      <select
                        className="os-select font-mono"
                        value={step.format}
                        onChange={(e) => {
                          const fmt = e.target.value as 'simple' | 'of' | 'page';
                          setSteps((prev) =>
                            prev.map((s) => (s.id === step.id ? { ...s, format: fmt } : s))
                          );
                        }}
                      >
                        <option value="simple">1</option>
                        <option value="of">1 / N</option>
                        <option value="page">Page 1</option>
                      </select>
                    </div>
                  </div>
                )}

                {step.type === 'watermark-pdf' && (
                  <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 8 }}>
                    <div>
                      <label className="os-label">WATERMARK TEXT</label>
                      <input
                        type="text"
                        className="os-input font-mono"
                        value={step.text}
                        onChange={(e) => {
                          const text = e.target.value;
                          setSteps((prev) =>
                            prev.map((s) => (s.id === step.id ? { ...s, text } : s))
                          );
                        }}
                      />
                    </div>
                    <div>
                      <label className="os-label">OPACITY</label>
                      <input
                        type="number"
                        step="0.05"
                        min="0.05"
                        max="0.9"
                        className="os-input font-mono"
                        value={step.opacity}
                        onChange={(e) => {
                          const opacity = Number(e.target.value);
                          setSteps((prev) =>
                            prev.map((s) => (s.id === step.id ? { ...s, opacity } : s))
                          );
                        }}
                      />
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            <button type="button" className="os-nav-btn" onClick={() => addStep('remove-pages')}>
              <Plus size={12} /> REMOVE PAGES
            </button>
            <button type="button" className="os-nav-btn" onClick={() => addStep('extract-pages')}>
              <Plus size={12} /> EXTRACT PAGES
            </button>
            <button type="button" className="os-nav-btn" onClick={() => addStep('rotate-pdf')}>
              <Plus size={12} /> ROTATE
            </button>
            <button type="button" className="os-nav-btn" onClick={() => addStep('page-numbers')}>
              <Plus size={12} /> PAGE NUMBERS
            </button>
            <button type="button" className="os-nav-btn" onClick={() => addStep('watermark-pdf')}>
              <Plus size={12} /> WATERMARK
            </button>
          </div>
        </section>

        {/* RIGHT: Execution & Telemetry */}
        <section className="workbench-zone">
          <div className="zone-heading">
            <span>03 // EXECUTE &amp; DOWNLOAD</span>
            <span>LOCAL WASM</span>
          </div>

          <button
            type="button"
            className="btn-spacex"
            style={{ width: '100%' }}
            onClick={() => void handleRun()}
            disabled={running}
          >
            <Play size={14} />
            <span>{running ? 'EXECUTING PIPELINE...' : 'EXECUTE PIPELINE'}</span>
          </button>

          {errorMsg && (
            <div className="status-pill is-alert">
              <span className="status-dot status-dot--alert" />
              <span>{errorMsg}</span>
            </div>
          )}

          {logs.length > 0 && (
            <div
              className="font-mono"
              style={{
                border: '1px solid var(--border-hairline)',
                backgroundColor: '#000',
                padding: 12,
                fontSize: 11,
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              {logs.map((l, i) => (
                <div key={i} style={{ color: '#D4D4D4' }}>
                  {i + 1}. {l}
                </div>
              ))}
            </div>
          )}

          {outputBytes && (
            <button
              type="button"
              className="btn-spacex"
              style={{ width: '100%' }}
              onClick={() => downloadBytes(outputBytes, 'decktext-workflow-output.pdf')}
            >
              <Download size={14} />
              <span>DOWNLOAD OUTPUT ({formatBytes(outputBytes.byteLength)})</span>
            </button>
          )}
        </section>
      </div>
    </main>
  );
};
