import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, Copy, ExternalLink } from 'lucide-react';
import { getNodeEndpoints } from '../lib/nodeEndpoints';

export const ApiDocsPage: React.FC = () => {
  const eps = getNodeEndpoints();
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const copySnippet = (id: string, text: string) => {
    void navigator.clipboard.writeText(text);
    setCopiedId(id);
    window.setTimeout(() => setCopiedId(null), 1800);
  };

  const curlDecktext = `curl -X POST "${eps.core}/api/decktext/extract" \\
  -F "file=@./slides.pptx" \\
  -F "pages=1-3, 7" \\
  -F "watermark_mode=balanced" \\
  -F "output=json"`;

  const pythonCompress = `import requests

with open("report.pdf", "rb") as f:
    res = requests.post(
        "${eps.core}/api/pdf/compress",
        files={"file": ("report.pdf", f, "application/pdf")},
        data={"level": "medium"},
        timeout=60,
    )
res.raise_for_status()
open("compressed.pdf", "wb").write(res.content)
print("Saved bytes:", res.headers.get("X-Compressed-Bytes"))`;

  const jsOffice = `const form = new FormData();
form.append("file", docxFile);

const res = await fetch("${eps.office}/api/convert/office-to-pdf", {
  method: "POST",
  body: form,
});
const pdfBlob = await res.blob();`;

  const zapierTemplate = `{
  "method": "POST",
  "url": "${eps.core}/api/pdf/redact",
  "content_type": "multipart/form-data",
  "fields": {
    "file": "{{trigger_binary_pdf}}",
    "redact_emails": "true",
    "redact_phones": "true",
    "keywords": "CONFIDENTIAL,SSN"
  }
}`;

  const blocks = [
    { id: 'curl-dt', title: 'CURL // DECKTEXT PPTX/PDF EXTRACTION (NODE 01)', code: curlDecktext },
    { id: 'py-cmp', title: 'PYTHON // COMPRESS PDF WITH BYTE TELEMETRY (NODE 01)', code: pythonCompress },
    { id: 'js-off', title: 'JAVASCRIPT // LIBREOFFICE TO PDF (NODE 02)', code: jsOffice },
    { id: 'zapier', title: 'ZAPIER / MAKE WEBHOOK ACTION SPEC (NODE 01 REDACT)', code: zapierTemplate },
  ];

  return (
    <main className="os-container" style={{ paddingTop: 28, paddingBottom: 64 }}>
      <div style={{ marginBottom: 22 }}>
        <Link to="/" className="font-mono" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
          ← BACK TO COMMAND HUB
        </Link>
        <h1 className="font-display" style={{ margin: '6px 0 8px', fontSize: 36, fontWeight: 700 }}>
          DECKTEXT DEVELOPER API
        </h1>
        <p style={{ margin: 0, fontSize: 14, color: 'var(--text-secondary)', maxWidth: '64ch' }}>
          All 3 Render microservices expose OpenAPI Swagger schemas at <code className="font-mono">/docs</code> and strict health probes at <code className="font-mono">/health</code>.
        </p>
      </div>

      {/* Live Swagger Links */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
          gap: 14,
          marginBottom: 28,
        }}
      >
        {[
          { title: 'NODE 01 // CORE-API', url: eps.core, desc: 'DeckText, Compress, Repair, Protect, Unlock, Redact, Conversions, Layout Blocks' },
          { title: 'NODE 02 // OFFICE-API', url: eps.office, desc: 'LibreOffice Headless + WeasyPrint HTML/URL-to-PDF (SSRF Guarded)' },
          { title: 'NODE 03 // OCR-API', url: eps.ocr, desc: 'OCRmyPDF + Tesseract Eng/Hin Searchable PDFs (512 MB RAM Guarded)' },
        ].map((n) => (
          <div key={n.title} className="os-panel" style={{ padding: 18 }}>
            <div className="font-mono" style={{ fontSize: 11, fontWeight: 700, marginBottom: 6 }}>
              {n.title}
            </div>
            <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginBottom: 12 }}>
              {n.desc}
            </div>
            <div className="font-mono" style={{ fontSize: 11, color: '#FFFFFF', marginBottom: 12, wordBreak: 'break-all' }}>
              {n.url}
            </div>
            <a
              href={`${n.url}/docs`}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-spacex btn-spacex--sm"
            >
              <span>OPEN SWAGGER /DOCS</span>
              <ExternalLink size={12} />
            </a>
          </div>
        ))}
      </div>

      {/* Code Examples */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        {blocks.map((blk) => (
          <div key={blk.id} className="os-panel" style={{ overflow: 'hidden' }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '10px 16px',
                borderBottom: '1px solid var(--border-subtle)',
                backgroundColor: '#000',
              }}
            >
              <span className="font-mono" style={{ fontSize: 11, letterSpacing: '0.1em' }}>
                {blk.title}
              </span>
              <button
                type="button"
                className="os-nav-btn"
                onClick={() => copySnippet(blk.id, blk.code)}
              >
                {copiedId === blk.id ? <Check size={12} /> : <Copy size={12} />}
                <span>{copiedId === blk.id ? 'COPIED' : 'COPY'}</span>
              </button>
            </div>
            <pre
              className="font-mono"
              style={{
                margin: 0,
                padding: 16,
                fontSize: 12,
                lineHeight: 1.6,
                color: '#E5E5E5',
                overflowX: 'auto',
                backgroundColor: '#050505',
              }}
            >
              <code>{blk.code}</code>
            </pre>
          </div>
        ))}
      </div>
    </main>
  );
};
