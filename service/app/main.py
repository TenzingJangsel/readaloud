"""Read-Aloud Assessment analysis service.

POST /analyze  (multipart: audio file + passage_id)  -> features + result
GET  /passages                                       -> passage list with word counts
GET  /health
"""
from __future__ import annotations

import json
import os
import tempfile

import subprocess

from fastapi import FastAPI, File, Form, Header, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response

from .extract import extract_from_file
from .scoring import score

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PASSAGES = json.load(open(os.path.join(ROOT, "passages.json"), encoding="utf-8"))
for p in PASSAGES:
    p["word_count"] = sum(len(par.split()) for par in p["paragraphs"])
PASSAGE_BY_ID = {p["id"]: p for p in PASSAGES}

MAX_BYTES = 15 * 1024 * 1024
# Set FIREBASE_PROJECT_ID to require a signed-in Firebase user on /analyze.
FIREBASE_PROJECT_ID = os.environ.get("FIREBASE_PROJECT_ID", "").strip()
ALLOWED_ORIGINS = [o.strip() for o in os.environ.get("ALLOWED_ORIGINS", "*").split(",") if o.strip()]

app = FastAPI(title="Read-Aloud Assessment")
app.add_middleware(CORSMiddleware, allow_origins=ALLOWED_ORIGINS,
                   allow_methods=["GET", "POST"], allow_headers=["*"])


def _check_user(authorization: str | None) -> None:
    if not FIREBASE_PROJECT_ID:
        return
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(401, "Sign in first.")
    from google.auth.transport import requests as g_requests
    from google.oauth2 import id_token
    try:
        claims = id_token.verify_firebase_token(
            authorization[7:], g_requests.Request(), audience=FIREBASE_PROJECT_ID)
    except Exception:
        raise HTTPException(401, "Sign-in expired. Please sign in again.")
    if not claims:
        raise HTTPException(401, "Sign in first.")


@app.get("/health")
def health():
    return {"ok": True}


@app.get("/passages")
def passages():
    return PASSAGES


@app.post("/analyze")
async def analyze(audio: UploadFile = File(...), passage_id: str = Form(...),
                  authorization: str | None = Header(default=None)):
    _check_user(authorization)
    passage = PASSAGE_BY_ID.get(passage_id)
    if not passage:
        raise HTTPException(400, "Unknown passage.")
    data = await audio.read()
    if len(data) > MAX_BYTES:
        raise HTTPException(413, "Recording is too large (15 MB max).")
    if not data:
        raise HTTPException(400, "Empty recording.")

    suffix = os.path.splitext(audio.filename or "")[1] or ".webm"
    with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as tmp:
        tmp.write(data)
        path = tmp.name
    try:
        features = extract_from_file(path, passage["word_count"])
    except ValueError as e:
        raise HTTPException(422, str(e))
    except Exception:
        raise HTTPException(422, "Could not read this audio file.")
    finally:
        os.remove(path)

    return {"passage_id": passage_id, "features": features, "result": score(features)}


@app.post("/compress")
async def compress(audio: UploadFile = File(...), authorization: str | None = Header(default=None)):
    """Shrink a recording (mono Opus, 24 kbps) so it fits in a database document."""
    _check_user(authorization)
    data = await audio.read()
    if not data or len(data) > MAX_BYTES:
        raise HTTPException(400, "Empty or too large recording.")
    suffix = os.path.splitext(audio.filename or "")[1] or ".webm"
    with tempfile.TemporaryDirectory() as d:
        src, dst = os.path.join(d, "in" + suffix), os.path.join(d, "out.webm")
        open(src, "wb").write(data)
        try:
            subprocess.run(["ffmpeg", "-nostdin", "-loglevel", "error", "-y", "-i", src,
                            "-ac", "1", "-c:a", "libopus", "-b:a", "24k", dst], check=True)
        except subprocess.CalledProcessError:
            raise HTTPException(422, "Could not read this audio file.")
        return Response(open(dst, "rb").read(), media_type="audio/webm")
