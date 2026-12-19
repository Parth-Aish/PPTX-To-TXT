"""Legacy redirect FastAPI app for https://decktext.onrender.com -> DeckText OS."""

from __future__ import annotations

import os

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, RedirectResponse

TARGET_URL = os.getenv("REDIRECT_TARGET_URL", "https://decktext-os.vercel.app").rstrip("/")

app = FastAPI(title="DeckText Legacy Redirect", docs_url=None, redoc_url=None)


@app.get("/health")
async def health() -> JSONResponse:
    return JSONResponse({"status": "nominal", "service": "decktext-legacy-redirect"})


@app.api_route("/{full_path:path}", methods=["GET", "HEAD"])
async def redirect_all(full_path: str, request: Request) -> RedirectResponse:
    suffix = f"/{full_path}" if full_path else "/"
    query = f"?{request.url.query}" if request.url.query else ""
    return RedirectResponse(
        url=f"{TARGET_URL}{suffix}{query}",
        status_code=302,
        headers={"Cache-Control": "no-store"},
    )
