"""Zero-dependency HTTP redirect server preserving legacy https://decktext.onrender.com.

Redirects every incoming visitor cleanly to DeckText OS on Vercel while keeping
Render's /health check green at minimal RAM (~15 MB, stdlib only).
"""

from __future__ import annotations

import os
from http.server import BaseHTTPRequestHandler, HTTPServer

TARGET_URL = os.getenv("REDIRECT_TARGET_URL", "https://decktext-os.vercel.app").rstrip("/")
PORT = int(os.getenv("PORT", "10000"))


class RedirectHandler(BaseHTTPRequestHandler):
    def _send_redirect(self, include_body: bool = True) -> None:
        if self.path.split("?", 1)[0] == "/health":
            payload = b'{"status":"nominal","service":"decktext-legacy-redirect"}'
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            if include_body:
                self.wfile.write(payload)
            return

        dest = f"{TARGET_URL}/" if self.path in ("", "/") else f"{TARGET_URL}{self.path}"
        html = (
            f'<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">'
            f'<meta http-equiv="refresh" content="0;url={dest}">'
            f'<title>Redirecting to DeckText OS</title></head>'
            f'<body style="background:#000;color:#fff;font-family:monospace;padding:32px">'
            f'Redirecting to <a style="color:#22c55e" href="{dest}">{dest}</a>...'
            f'</body></html>'
        ).encode("utf-8")
        self.send_response(302)
        self.send_header("Location", dest)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(html)))
        self.end_headers()
        if include_body:
            self.wfile.write(html)

    def do_GET(self) -> None:  # noqa: N802
        self._send_redirect(include_body=True)

    def do_HEAD(self) -> None:  # noqa: N802
        self._send_redirect(include_body=False)

    def log_message(self, format: str, *args: object) -> None:  # noqa: A002
        return


if __name__ == "__main__":
    server = HTTPServer(("0.0.0.0", PORT), RedirectHandler)
    print(f"DeckText legacy redirect listening on :{PORT} -> {TARGET_URL}", flush=True)
    server.serve_forever()
